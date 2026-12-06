const { ConvexHttpClient } = require('convex/browser');
const config = require('./config');

let client = null;
let syncChain = Promise.resolve();
let syncPending = false;
const status = {
  enabled: false,
  connected: false,
  url: '',
  lastSyncedAt: null,
  lastHydratedAt: null,
  lastError: null
};

function getClient() {
  if (config.disableConvex || !config.convexUrl) {
    status.enabled = false;
    return null;
  }
  if (!client) {
    client = new ConvexHttpClient(config.convexUrl);
    status.enabled = true;
    status.url = config.convexUrl;
  }
  return client;
}

function mapUserForConvex(u) {
  const doc = {
    email: String(u.email || '').toLowerCase(),
    name: String(u.name || ''),
    createdAt: String(u.createdAt || new Date().toISOString()),
    lastLoginAt: String(u.lastLoginAt || new Date().toISOString())
  };
  if (u.username) doc.username = String(u.username);
  if (u.phone) doc.phone = String(u.phone);
  if (u.address) doc.address = String(u.address);
  if (u.role) doc.role = String(u.role);
  return doc;
}

function mapOrderForConvex(o) {
  const doc = {
    orderId: String(o.orderId),
    email: String(o.email || '').toLowerCase(),
    datacenter: String(o.datacenter || 'us-east'),
    paymentMethod: String(o.paymentMethod || 'card'),
    items: (o.items || []).map((it) => ({
      type: String(it.type || 'service'),
      name: String(it.name || 'DP Host Service'),
      billing: String(it.billing || ''),
      basePriceUSD: Number(it.basePriceUSD || 0)
    })),
    totals: {
      subtotalUSD: Number(o.totals?.subtotalUSD || 0),
      discountUSD: Number(o.totals?.discountUSD || 0),
      taxUSD: Number(o.totals?.taxUSD || 0),
      totalUSD: Number(o.totals?.totalUSD || 0)
    },
    status: String(o.status || 'Active'),
    createdAt: String(o.createdAt || new Date().toISOString())
  };
  if (o.username) doc.username = String(o.username);
  if (o.firstName) doc.firstName = String(o.firstName);
  if (o.lastName) doc.lastName = String(o.lastName);
  if (Array.isArray(o.nameservers)) doc.nameservers = o.nameservers.map(String);
  return doc;
}

function mapBillForConvex(b) {
  const doc = {
    billId: String(b.billId),
    clientName: String(b.clientName || b.email || ''),
    email: String(b.email || '').toLowerCase(),
    description: String(b.description || ''),
    currency: String(b.currency || 'INR'),
    subtotal: Number(b.subtotal || 0),
    taxRate: Number(b.taxRate || 0),
    taxAmount: Number(b.taxAmount || 0),
    totalAmount: Number(b.totalAmount || 0),
    amountPaid: Number(b.amountPaid || 0),
    balanceDue: Number(b.balanceDue ?? b.totalAmount ?? 0),
    dueDate: String(b.dueDate || ''),
    status: String(b.status || 'Pending'),
    paymentToken: String(b.paymentToken || ''),
    reminderCount: Number(b.reminderCount || 0),
    lastReminderAt: b.lastReminderAt || null,
    paidAt: b.paidAt || null,
    createdAt: String(b.createdAt || new Date().toISOString())
  };
  if (b.clientUsername) doc.clientUsername = String(b.clientUsername);
  if (b.phone) doc.phone = String(b.phone);
  if (b.billingPeriod) doc.billingPeriod = String(b.billingPeriod);
  if (b.issuer) doc.issuer = String(b.issuer);
  if (b.paymentMethod) doc.paymentMethod = String(b.paymentMethod);
  if (b.paymentReference) doc.paymentReference = String(b.paymentReference);
  return doc;
}

function mapEmailLogForConvex(l) {
  const doc = {
    logId: String(l.id || l.logId || ''),
    kind: String(l.kind || 'bill-collection'),
    billId: String(l.billId || ''),
    to: String(l.to || ''),
    subject: String(l.subject || ''),
    deliveredVia: String(l.deliveredVia || 'preview'),
    sentAt: String(l.sentAt || new Date().toISOString())
  };
  if (l.reminderType) doc.reminderType = String(l.reminderType);
  if (l.previewUrl) doc.previewUrl = String(l.previewUrl);
  if (l.error) doc.error = String(l.error);
  return doc;
}

function mapSubscriberForConvex(s) {
  return {
    email: String(s.email || '').toLowerCase(),
    subscribedAt: String(s.subscribedAt || new Date().toISOString())
  };
}

function mergeByKey(localArr, remoteArr, keyFn) {
  const map = new Map();
  for (const item of remoteArr || []) {
    const k = keyFn(item);
    if (k) map.set(k, item);
  }
  for (const item of localArr || []) {
    const k = keyFn(item);
    if (k && !map.has(k)) map.set(k, item);
  }
  return Array.from(map.values());
}

async function hydrateFromConvex(state) {
  const convex = getClient();
  if (!convex) return false;

  try {
    const args = config.convexSyncSecret ? { syncSecret: config.convexSyncSecret } : {};
    const remote = await convex.query('platform:getFullState', args);
    if (!remote) return false;

    if (remote.users && typeof remote.users === 'object') {
      state.users = { ...remote.users, ...state.users };
    }
    if (Array.isArray(remote.orders)) {
      state.orders = mergeByKey(state.orders, remote.orders, (o) => o.orderId);
    }
    if (Array.isArray(remote.bills)) {
      state.bills = mergeByKey(state.bills, remote.bills, (b) => b.billId);
    }
    if (Array.isArray(remote.emailLogs)) {
      state.emailLogs = mergeByKey(state.emailLogs, remote.emailLogs, (l) => l.id || l.logId);
    }
    if (Array.isArray(remote.subscribers)) {
      state.subscribers = mergeByKey(state.subscribers, remote.subscribers, (s) => s.email);
    }

    status.connected = true;
    status.lastHydratedAt = new Date().toISOString();
    status.lastError = null;
    return true;
  } catch (err) {
    status.connected = false;
    status.lastError = err.message;
    console.warn('[convex] Hydration skipped/failed:', err.message);
    return false;
  }
}

async function pushSnapshot(state) {
  const convex = getClient();
  if (!convex) return false;

  const payload = {
    users: Object.values(state.users || {}).filter((u) => u && u.email).map(mapUserForConvex),
    orders: (state.orders || []).slice(-200).map(mapOrderForConvex),
    bills: (state.bills || []).slice(0, 200).map(mapBillForConvex),
    emailLogs: (state.emailLogs || []).slice(0, 150).map(mapEmailLogForConvex),
    subscribers: (state.subscribers || []).slice(-300).map(mapSubscriberForConvex)
  };
  if (config.convexSyncSecret) {
    payload.syncSecret = config.convexSyncSecret;
  }

  await convex.mutation('platform:syncSnapshot', payload);
  status.connected = true;
  status.lastSyncedAt = new Date().toISOString();
  status.lastError = null;
  return true;
}

function scheduleConvexSync(state) {
  const convex = getClient();
  if (!convex) return Promise.resolve(false);
  if (syncPending) return syncChain;

  syncPending = true;
  syncChain = syncChain
    .then(async () => {
      syncPending = false;
      return pushSnapshot(state);
    })
    .catch((err) => {
      syncPending = false;
      status.connected = false;
      status.lastError = err.message;
      console.warn('[convex] Sync error:', err.message);
      return false;
    });
  return syncChain;
}

function getConvexStatus() {
  getClient();
  return { ...status };
}

module.exports = {
  hydrateFromConvex,
  scheduleConvexSync,
  getConvexStatus
};
