const crypto = require('node:crypto');
const { state, saveStore } = require('./store');
const { getClientDomains } = require('./clients');

const DATACENTER_LABELS = {
  'us-east': 'US East (New York) — Tier IV Vault',
  'us-west': 'US West (Silicon Valley) — Tier IV Vault',
  'eu-central': 'EU Central (Frankfurt) — Sovereign EU',
  'eu-west': 'UK West (London) — Tier IV',
  apac: 'APAC (Singapore) — Tier IV',
  asia: 'Asia East (Tokyo) — Tier IV',
  'in-bom': 'India West (Mumbai) — Tier IV'
};

function getOwnerKey(sessionOrIdentifier) {
  if (!sessionOrIdentifier) return '';
  if (typeof sessionOrIdentifier === 'string') {
    return sessionOrIdentifier.trim().toLowerCase();
  }
  return String(
    sessionOrIdentifier.username || sessionOrIdentifier.email || sessionOrIdentifier.sub || ''
  )
    .trim()
    .toLowerCase();
}

function matchesOwner(item, session) {
  if (!item || !session) return false;
  const key = getOwnerKey(session);
  const email = String(session.email || session.sub || '').trim().toLowerCase();
  const username = String(session.username || '').trim().toLowerCase();
  return (
    (item.ownerKey && item.ownerKey === key) ||
    (email && item.email && item.email.toLowerCase() === email) ||
    (username && item.username && item.username.toLowerCase() === username)
  );
}

function generateIp(seedStr) {
  const hash = crypto.createHash('sha256').update(String(seedStr || Date.now())).digest();
  const b2 = 40 + (hash[0] % 180);
  const b3 = 10 + (hash[1] % 230);
  const b4 = 12 + (hash[2] % 220);
  return `103.${b2}.${b3}.${b4}`;
}

function generateIpv6(seedStr) {
  const hash = crypto.createHash('sha256').update(String(seedStr || Date.now())).digest('hex');
  return `2406:da14:${hash.slice(0, 4)}:${hash.slice(4, 8)}::1`;
}

function generateEppCode(domain) {
  const digest = crypto.createHash('sha256').update(`epp:${domain}:dpweb`).digest('hex').toUpperCase();
  return `DPW-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}`;
}

function addDaysIso(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function recordAuditLog({ actor = 'system', actorRole = 'system', action = 'event', target = '', details = '' }) {
  state.auditLogs.unshift({
    id: 'AUD-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    actor: String(actor).slice(0, 100),
    actorRole: String(actorRole).slice(0, 30),
    action: String(action).slice(0, 80),
    target: String(target).slice(0, 100),
    details: String(details).slice(0, 240),
    createdAt: new Date().toISOString()
  });
  if (state.auditLogs.length > 300) {
    state.auditLogs = state.auditLogs.slice(0, 300);
  }
}

function ensureDomainDnsZone(domain, ownerKey, ipAddress) {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!cleanDomain) return null;
  let zone = state.dnsZones.find((z) => z.domain === cleanDomain && z.ownerKey === ownerKey);
  if (zone) return zone;

  const ip = ipAddress || generateIp(cleanDomain);
  zone = {
    domain: cleanDomain,
    ownerKey,
    records: [
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'A', name: '@', value: ip, ttl: 3600, priority: null },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'CNAME', name: 'www', value: cleanDomain, ttl: 3600, priority: null },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'MX', name: '@', value: `mail.${cleanDomain}`, ttl: 3600, priority: 10 },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'TXT', name: '@', value: 'v=spf1 a mx include:spf.dphost.com ~all', ttl: 3600, priority: null },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'NS', name: '@', value: 'ns1.dphost.com', ttl: 86400, priority: null },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'NS', name: '@', value: 'ns2.dphost.com', ttl: 86400, priority: null }
    ]
  };
  state.dnsZones.push(zone);
  return zone;
}

function ensureDomainEntry({ domain, ownerKey, email = '', username = '', duration = '1 Year', ipAddress = '' }) {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!cleanDomain) return null;
  let existing = state.domains.find((d) => d.domain === cleanDomain && d.ownerKey === ownerKey);
  if (!existing) {
    existing = {
      domain: cleanDomain,
      ownerKey,
      email: String(email).toLowerCase(),
      username: String(username),
      status: 'Active',
      registeredAt: new Date().toISOString().slice(0, 10),
      expiresAt: addDaysIso(365),
      duration,
      whoisPrivacy: true,
      registrarLock: true,
      autoRenew: true,
      eppCode: generateEppCode(cleanDomain),
      nameservers: ['ns1.dphost.com', 'ns2.dphost.com']
    };
    state.domains.push(existing);
  }
  ensureDomainDnsZone(cleanDomain, ownerKey, ipAddress);
  return existing;
}

function getMergedClientDomains(sessionOrIdentifier) {
  const identifier =
    typeof sessionOrIdentifier === 'string'
      ? sessionOrIdentifier
      : sessionOrIdentifier?.username || sessionOrIdentifier?.sub || sessionOrIdentifier?.email || '';
  const seeded = getClientDomains(identifier);
  const ownerKey = getOwnerKey(sessionOrIdentifier);
  const email =
    typeof sessionOrIdentifier === 'object'
      ? String(sessionOrIdentifier?.email || sessionOrIdentifier?.sub || '').trim().toLowerCase()
      : '';
  const username =
    typeof sessionOrIdentifier === 'object'
      ? String(sessionOrIdentifier?.username || '').trim().toLowerCase()
      : '';

  const dynamic = state.domains.filter(
    (d) =>
      (ownerKey && d.ownerKey === ownerKey) ||
      (email && d.email === email) ||
      (username && d.username === username)
  );

  const map = new Map();
  for (const d of seeded) {
    const key = String(d.domain).toLowerCase();
    map.set(key, {
      ...d,
      domain: key,
      autoRenew: d.autoRenew !== false,
      whoisPrivacy: d.whoisPrivacy !== false,
      registrarLock: d.registrarLock !== false,
      eppCode: d.eppCode || generateEppCode(key),
      nameservers: d.nameservers || ['ns1.dphost.com', 'ns2.dphost.com']
    });
  }
  for (const d of dynamic) {
    const key = String(d.domain).toLowerCase();
    const prev = map.get(key) || {};
    map.set(key, {
      ...prev,
      ...d,
      domain: key,
      eppCode: d.eppCode || prev.eppCode || generateEppCode(key)
    });
  }
  return Array.from(map.values());
}

function buildServiceTelemetry(service) {
  const isStopped = service.status === 'Stopped' || service.status === 'Suspended';
  return {
    cpuUsagePct: isStopped ? 0 : service.cpuUsagePct ?? 18,
    ramUsagePct: isStopped ? 0 : service.ramUsagePct ?? 36,
    diskUsageGB: service.diskUsageGB ?? Math.round((service.storageNVMeGB || 100) * 0.14),
    bandwidthUsedGB: service.bandwidthUsedGB ?? 142
  };
}

function ensureClientHostingSeeded(session) {
  if (!session) return;
  const ownerKey = getOwnerKey(session);
  if (!ownerKey) return;

  const email = String(session.email || session.sub || '').trim().toLowerCase();
  const username = String(session.username || '').trim().toLowerCase();
  const domains = getMergedClientDomains(session);
  const primaryDomain = domains[0]?.domain || `${ownerKey.replace(/[^a-z0-9]/g, '') || 'client'}.dphost.in`;

  let changed = false;

  for (const d of domains) {
    if (!state.dnsZones.some((z) => z.domain === d.domain.toLowerCase() && z.ownerKey === ownerKey)) {
      ensureDomainDnsZone(d.domain, ownerKey, generateIp(d.domain));
      changed = true;
    }
  }

  const hasServices = state.services.some((s) => matchesOwner(s, session));
  if (!hasServices && (domains.length > 0 || username === 'hrmasalas2406')) {
    const ip = generateIp(primaryDomain);
    state.services.push({
      serviceId: 'SRV-' + crypto.randomInt(10000, 99999),
      ownerKey,
      email,
      username,
      name: username === 'hrmasalas2406' ? 'Professional Cloud Server + DB' : 'Enterprise NVMe Cloud Node',
      planType: 'Managed Cloud VPS',
      datacenter: 'in-bom',
      datacenterLabel: DATACENTER_LABELS['in-bom'],
      ipAddress: ip,
      ipv6Address: generateIpv6(primaryDomain),
      vcpu: 4,
      ramGB: 16,
      storageNVMeGB: 200,
      os: 'Ubuntu 24.04 LTS • LiteSpeed Enterprise',
      domain: primaryDomain,
      status: 'Active',
      sslStatus: 'Valid (TLS 1.3 Auto-SSL)',
      sslExpiry: addDaysIso(84),
      cpuUsagePct: 21,
      ramUsagePct: 38,
      diskUsageGB: 28,
      bandwidthUsedGB: 184,
      lastActionAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      nextDueDate: addDaysIso(180)
    });
    changed = true;
  }

  const hasDb = state.databases.some((db) => db.ownerKey === ownerKey);
  if (!hasDb && (domains.length > 0 || username === 'hrmasalas2406')) {
    const slug = ownerKey.replace(/[^a-z0-9]/g, '').slice(0, 10) || 'app';
    state.databases.push({
      dbId: 'DB-' + crypto.randomInt(1000, 9999),
      ownerKey,
      name: `${slug}_prod`,
      engine: 'MySQL 8.0',
      host: 'db-in-01.internal.dphost.com',
      port: 3306,
      username: `${slug}_admin`,
      sizeMB: 248,
      status: 'Online',
      createdAt: new Date().toISOString()
    });
    changed = true;
  }

  const hasMail = state.mailboxes.some((m) => m.ownerKey === ownerKey);
  if (!hasMail && domains.length > 0) {
    state.mailboxes.push({
      mailId: 'MAIL-' + crypto.randomInt(1000, 9999),
      ownerKey,
      email: `info@${primaryDomain}`,
      domain: primaryDomain,
      quotaMB: 10240,
      usedMB: 412,
      status: 'Active',
      createdAt: new Date().toISOString()
    });
    changed = true;
  }

  const hasBackup = state.backups.some((b) => b.ownerKey === ownerKey);
  if (!hasBackup && (domains.length > 0 || username === 'hrmasalas2406')) {
    state.backups.push({
      backupId: 'BKP-' + crypto.randomInt(10000, 99999),
      ownerKey,
      serviceName: primaryDomain,
      type: 'Automated Daily',
      sizeGB: 4.82,
      status: 'Verified',
      createdAt: new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString()
    });
    changed = true;
  }

  if (changed) {
    saveStore();
  }
}

function createServiceInstance({
  ownerKey,
  email,
  username = '',
  name,
  planType = 'Managed Cloud VPS',
  datacenter = 'us-east',
  vcpu = 4,
  ramGB = 16,
  storageNVMeGB = 200,
  os = 'Ubuntu 24.04 LTS • LiteSpeed Enterprise',
  domain = ''
}) {
  const seed = `${ownerKey}-${name}-${Date.now()}`;
  const svc = {
    serviceId: 'SRV-' + crypto.randomInt(10000, 99999),
    ownerKey,
    email: String(email || '').toLowerCase(),
    username: String(username || ''),
    name: String(name || 'Cloud Server').slice(0, 120),
    planType: String(planType || 'Managed Cloud VPS').slice(0, 80),
    datacenter,
    datacenterLabel: DATACENTER_LABELS[datacenter] || datacenter,
    ipAddress: generateIp(seed),
    ipv6Address: generateIpv6(seed),
    vcpu: Number(vcpu) || 4,
    ramGB: Number(ramGB) || 16,
    storageNVMeGB: Number(storageNVMeGB) || 200,
    os: String(os).slice(0, 100),
    domain: String(domain || '').trim().toLowerCase(),
    status: 'Active',
    sslStatus: 'Valid (TLS 1.3 Auto-SSL)',
    sslExpiry: addDaysIso(90),
    cpuUsagePct: 14,
    ramUsagePct: 26,
    diskUsageGB: 12,
    bandwidthUsedGB: 18,
    lastActionAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    nextDueDate: addDaysIso(30)
  };
  state.services.push(svc);
  return svc;
}

function provisionOrderResources(order) {
  if (!order || !Array.isArray(order.items)) return;
  const ownerKey = getOwnerKey({ username: order.username, email: order.email });
  const dc = order.datacenter || 'us-east';

  for (const item of order.items) {
    const itemName = String(item.name || 'Cloud Service');
    const itemType = String(item.type || 'service').toLowerCase();

    if (itemType === 'domain' || /\.[a-z]{2,}$/i.test(itemName)) {
      const domainMatch = itemName.match(/([a-z0-9-]+\.[a-z]{2,}(?:\.[a-z]{2,})?)/i);
      const domain = domainMatch ? domainMatch[1].toLowerCase() : itemName.toLowerCase();
      ensureDomainEntry({
        domain,
        ownerKey,
        email: order.email,
        username: order.username || '',
        duration: item.billing || '1 Year',
        ipAddress: generateIp(domain)
      });
    } else {
      const isCluster = /cluster|bare-metal|sovereign/i.test(itemName);
      const isVps = /vps|pro|developer|professional/i.test(itemName);
      createServiceInstance({
        ownerKey,
        email: order.email,
        username: order.username || '',
        name: itemName,
        planType: isCluster ? 'Dedicated Cluster' : isVps ? 'Hyper-VPS / Cloud' : 'Managed Cloud Hosting',
        datacenter: dc,
        vcpu: isCluster ? 16 : isVps ? 4 : 2,
        ramGB: isCluster ? 64 : isVps ? 16 : 4,
        storageNVMeGB: isCluster ? 1000 : isVps ? 200 : 80
      });
    }
  }

  // Record corresponding invoice/bill entry in state.bills
  const totalUSD = Number(order.totals?.totalUSD || 0);
  if (totalUSD > 0) {
    const isWire = String(order.paymentMethod || '').toLowerCase() === 'wire';
    const subtotalUSD = Number(order.totals?.subtotalUSD || totalUSD);
    const taxUSD = Number(order.totals?.taxUSD || 0);
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const billId = `BILL-${ym}-${crypto.randomInt(1000, 9999)}`;
    const clientName = [order.firstName, order.lastName].filter(Boolean).join(' ') || order.email.split('@')[0];
    state.bills.unshift({
      billId,
      clientUsername: order.username || '',
      clientName,
      email: order.email,
      phone: '',
      serviceCategory: 'Cloud & Domain Order',
      description: `Order #${order.orderId}: ${order.items.map((i) => i.name).join(', ')}`.slice(0, 180),
      billingPeriod: 'Initial Provisioning',
      currency: 'USD',
      subtotal: subtotalUSD,
      taxRate: subtotalUSD > 0 ? Number(((taxUSD / subtotalUSD) * 100).toFixed(2)) : 5,
      taxAmount: taxUSD,
      totalAmount: totalUSD,
      amountPaid: isWire ? 0 : totalUSD,
      balanceDue: isWire ? totalUSD : 0,
      dueDate: addDaysIso(isWire ? 7 : 0),
      lastPaidDate: isWire ? '' : new Date().toISOString().slice(0, 10),
      sourceInvoiceId: order.orderId,
      nextBillId: '',
      status: isWire ? 'Pending' : 'Paid',
      issuer: 'DP Web Hosting & Domains',
      paymentToken: crypto.randomBytes(24).toString('hex'),
      reminderCount: 0,
      lastReminderAt: null,
      paymentMethod: order.paymentMethod || 'card',
      paymentReference: isWire ? '' : `ORD-${order.orderId}`,
      paidAt: isWire ? null : new Date().toISOString(),
      createdAt: new Date().toISOString()
    });
  }

  recordAuditLog({
    actor: order.email,
    actorRole: 'client',
    action: 'order.provisioned',
    target: order.orderId,
    details: `${order.items.length} item(s) provisioned in ${dc}`
  });
  saveStore();
}

function getClientConfig(session) {
  const ownerKey = getOwnerKey(session);
  const domains = getMergedClientDomains(session);
  const d0 = domains[0] || {};
  const defaults = {
    phpVersion: '8.3',
    nodeRuntime: 'Node.js 22 LTS',
    litespeedCache: true,
    http3Brotli: true,
    forceHttps: true,
    backupSchedule: 'Daily (02:00 UTC)',
    whoisPrivacy: d0.whoisPrivacy !== false,
    registrarLock: d0.registrarLock !== false,
    autoRenew: true,
    sshAccess: true,
    ns1: (d0.nameservers && d0.nameservers[0]) || 'ns1.dphost.com',
    ns2: (d0.nameservers && d0.nameservers[1]) || 'ns2.dphost.com'
  };
  return Object.assign({}, defaults, state.clientConfigs[ownerKey] || {});
}

function updateClientConfig(session, payload) {
  const ownerKey = getOwnerKey(session);
  const current = getClientConfig(session);
  const next = {
    phpVersion: ['8.3', '8.2', '8.1'].includes(payload.phpVersion) ? payload.phpVersion : current.phpVersion,
    nodeRuntime: ['Node.js 22 LTS', 'Node.js 20 LTS', 'Python 3.12'].includes(payload.nodeRuntime)
      ? payload.nodeRuntime
      : current.nodeRuntime,
    litespeedCache: typeof payload.litespeedCache === 'boolean' ? payload.litespeedCache : current.litespeedCache,
    http3Brotli: typeof payload.http3Brotli === 'boolean' ? payload.http3Brotli : current.http3Brotli,
    forceHttps: typeof payload.forceHttps === 'boolean' ? payload.forceHttps : current.forceHttps,
    backupSchedule: String(payload.backupSchedule || current.backupSchedule).slice(0, 60),
    whoisPrivacy: typeof payload.whoisPrivacy === 'boolean' ? payload.whoisPrivacy : current.whoisPrivacy,
    registrarLock: typeof payload.registrarLock === 'boolean' ? payload.registrarLock : current.registrarLock,
    autoRenew: typeof payload.autoRenew === 'boolean' ? payload.autoRenew : current.autoRenew,
    sshAccess: typeof payload.sshAccess === 'boolean' ? payload.sshAccess : current.sshAccess,
    ns1: String(payload.ns1 || current.ns1).trim().slice(0, 80) || 'ns1.dphost.com',
    ns2: String(payload.ns2 || current.ns2).trim().slice(0, 80) || 'ns2.dphost.com'
  };
  state.clientConfigs[ownerKey] = next;
  saveStore();
  return next;
}

function getNetworkStatus() {
  const nodes = [
    { id: 'us-east', region: 'New York, US (Tier IV)', latencyMs: 18, loadPct: 24, status: 'Operational', uptime: '99.999%' },
    { id: 'us-west', region: 'Silicon Valley, US (Tier IV)', latencyMs: 26, loadPct: 31, status: 'Operational', uptime: '99.999%' },
    { id: 'eu-central', region: 'Frankfurt, DE (Sovereign EU)', latencyMs: 22, loadPct: 29, status: 'Operational', uptime: '99.999%' },
    { id: 'eu-west', region: 'London, UK (Tier IV)', latencyMs: 24, loadPct: 21, status: 'Operational', uptime: '99.998%' },
    { id: 'in-bom', region: 'Mumbai, IN (Tier IV)', latencyMs: 14, loadPct: 34, status: 'Operational', uptime: '99.999%' },
    { id: 'apac', region: 'Singapore, SG (Tier IV)', latencyMs: 29, loadPct: 27, status: 'Operational', uptime: '99.999%' },
    { id: 'dns', region: 'Global Anycast DNS (42 PoPs)', latencyMs: 7, loadPct: 16, status: 'Operational', uptime: '100.00%' },
    { id: 'mail', region: 'Transactional Mail & Billing API', latencyMs: 19, loadPct: 14, status: 'Operational', uptime: '99.999%' }
  ];
  return {
    overall: 'All Systems Operational',
    sla: '99.999%',
    uptimeSeconds: Math.floor(process.uptime()),
    checkedAt: new Date().toISOString(),
    nodes
  };
}

module.exports = {
  DATACENTER_LABELS,
  getOwnerKey,
  matchesOwner,
  generateEppCode,
  recordAuditLog,
  ensureDomainDnsZone,
  ensureDomainEntry,
  getMergedClientDomains,
  buildServiceTelemetry,
  ensureClientHostingSeeded,
  createServiceInstance,
  provisionOrderResources,
  getClientConfig,
  updateClientConfig,
  getNetworkStatus,
  addDaysIso
};
