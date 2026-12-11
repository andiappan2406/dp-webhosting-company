const fs = require('node:fs');
const path = require('node:path');
const { hydrateFromConvex, scheduleConvexSync, getConvexStatus } = require('./convexSync');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

const state = {
  users: {},       // email -> { email, name, phone, address, company, gstin, createdAt, lastLoginAt }
  orders: [],      // [{ orderId, email, firstName, lastName, datacenter, paymentMethod, items, totals, status, createdAt }]
  bills: [],       // [{ billId, clientUsername, clientName, email, phone, description, currency, subtotal, taxRate, taxAmount, totalAmount, amountPaid, balanceDue, dueDate, status, paymentToken, reminderCount, lastReminderAt, paymentMethod, paymentReference, paidAt, createdAt }]
  emailLogs: [],   // [{ id, kind, billId, to, subject, reminderType, deliveredVia, previewUrl, error, sentAt }]
  subscribers: [], // [{ email, subscribedAt }]
  domains: [],     // [{ domain, ownerKey, email, username, status, registeredAt, expiresAt, duration, whoisPrivacy, registrarLock, autoRenew, eppCode, nameservers }]
  services: [],    // [{ serviceId, ownerKey, email, username, name, planType, datacenter, ipAddress, ipv6Address, vcpu, ramGB, storageNVMeGB, os, status, sslStatus, sslExpiry, lastActionAt, createdAt, nextDueDate }]
  dnsZones: [],    // [{ domain, ownerKey, records: [{ id, type, name, value, ttl, priority }] }]
  databases: [],   // [{ dbId, ownerKey, name, engine, host, port, username, sizeMB, status, createdAt }]
  mailboxes: [],   // [{ mailId, ownerKey, email, domain, quotaMB, usedMB, status, createdAt }]
  backups: [],     // [{ backupId, ownerKey, serviceName, type, sizeGB, status, createdAt }]
  tickets: [],     // [{ ticketId, ownerKey, email, username, clientName, subject, category, priority, status, relatedService, messages: [{ id, senderRole, senderName, body, createdAt }], createdAt, updatedAt }]
  auditLogs: [],   // [{ id, actor, actorRole, action, target, details, createdAt }]
  clientConfigs: {}, // ownerKey -> { phpVersion, nodeRuntime, litespeedCache, ... }
  settings: {
    maintenanceMode: null,
    maintenanceMessage: ''
  },
  pingStats: {
    startedAt: new Date().toISOString(),
    lastPingAt: null,
    totalPings: 0
  }
};

// Ephemeral in-memory OTP challenge map (email -> { codeHash, expiresAt, attempts, lastSentAt, name })
const otpChallenges = new Map();

function loadStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
      if (raw.users && typeof raw.users === 'object') state.users = raw.users;
      if (Array.isArray(raw.orders)) state.orders = raw.orders;
      if (Array.isArray(raw.bills)) state.bills = raw.bills;
      if (Array.isArray(raw.emailLogs)) state.emailLogs = raw.emailLogs;
      if (Array.isArray(raw.subscribers)) state.subscribers = raw.subscribers;
      if (Array.isArray(raw.domains)) state.domains = raw.domains;
      if (Array.isArray(raw.services)) state.services = raw.services;
      if (Array.isArray(raw.dnsZones)) state.dnsZones = raw.dnsZones;
      if (Array.isArray(raw.databases)) state.databases = raw.databases;
      if (Array.isArray(raw.mailboxes)) state.mailboxes = raw.mailboxes;
      if (Array.isArray(raw.backups)) state.backups = raw.backups;
      if (Array.isArray(raw.tickets)) state.tickets = raw.tickets;
      if (Array.isArray(raw.auditLogs)) state.auditLogs = raw.auditLogs;
      if (raw.clientConfigs && typeof raw.clientConfigs === 'object') state.clientConfigs = raw.clientConfigs;
      if (raw.settings && typeof raw.settings === 'object') state.settings = Object.assign(state.settings, raw.settings);
    }
  } catch (err) {
    console.warn('[store] Could not load persisted store, starting fresh in memory:', err.message);
  }
}

function saveStore({ skipConvex = false } = {}) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload = {
      users: state.users,
      orders: state.orders.slice(-500),
      bills: state.bills.slice(-500),
      emailLogs: state.emailLogs.slice(-300),
      subscribers: state.subscribers.slice(-1000),
      domains: state.domains.slice(-500),
      services: state.services.slice(-500),
      dnsZones: state.dnsZones.slice(-500),
      databases: state.databases.slice(-500),
      mailboxes: state.mailboxes.slice(-500),
      backups: state.backups.slice(-500),
      tickets: state.tickets.slice(-500),
      auditLogs: state.auditLogs.slice(-300),
      clientConfigs: state.clientConfigs,
      settings: state.settings
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    // On read-only or restricted ephemeral filesystems, keep running in-memory safely
    console.warn('[store] Could not persist store to disk:', err.message);
  }

  if (!skipConvex) {
    scheduleConvexSync(state);
  }
}

async function initRemoteStore() {
  const hydrated = await hydrateFromConvex(state);
  if (hydrated) {
    saveStore({ skipConvex: true });
  }
  return hydrated;
}

function cleanupExpiredOtps() {
  const now = Date.now();
  for (const [email, challenge] of otpChallenges.entries()) {
    if (challenge.expiresAt < now) {
      otpChallenges.delete(email);
    }
  }
}

loadStore();
setInterval(cleanupExpiredOtps, 5 * 60 * 1000).unref();

module.exports = {
  state,
  otpChallenges,
  saveStore,
  initRemoteStore,
  getConvexStatus
};
