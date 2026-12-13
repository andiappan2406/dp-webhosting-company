const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const config = require('./config');
const { state, otpChallenges, saveStore, initRemoteStore, getConvexStatus } = require('./store');
const {
  getConfiguredProvider,
  sendOtpEmail,
  sendOrderConfirmationEmail,
  sendInvoiceCopyEmail
} = require('./mailer');
const {
  hashOtp,
  generateSixDigitOtp,
  verifyPassword,
  createSessionToken,
  createAdminSessionToken,
  extractRequestUser,
  extractAdminRequestUser,
  isValidEmail
} = require('./auth');
const {
  verifyAdminCredentials,
  findClientByIdentifier,
  getClientDomains,
  getClientInvoices,
  getClientDirectory
} = require('./clients');
const {
  isValidAdminKey,
  isBillingAdminRequest,
  resolveBaseUrl,
  verifyPaymentToken,
  refreshOverdueStatuses,
  sanitizeBill,
  recordEmailLog,
  createBill,
  dispatchBillEmail,
  settleBill,
  collectDueBills,
  getUserBills,
  getBillingSummary,
  ensureSeededBills,
  startAutoBillReminderLoop
} = require('./billing');
const {
  getOwnerKey,
  matchesOwner,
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
} = require('./hosting');

const loginAttempts = new Map(); // identifier -> { count, lockedUntil }

const app = express();
const ROOT_DIR = path.resolve(__dirname, '..');

app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

// CORS middleware (supports both same-origin Render & cross-origin Vercel -> Render)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const allowedList = config.corsOrigin.split(',').map((s) => s.trim()).filter(Boolean);
    if (config.corsOrigin === '*' || allowedList.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

function getMaintenanceMode() {
  if (typeof state.settings?.maintenanceMode === 'boolean') {
    return state.settings.maintenanceMode;
  }
  return Boolean(config.maintenanceMode);
}

// Temporary Maintenance Mode gate for public API endpoints (keeps health, ping, status & admin portal active)
app.use('/api', (req, res, next) => {
  if (!getMaintenanceMode()) return next();
  if (
    req.path === '/health' ||
    req.path === '/ping' ||
    req.path === '/status' ||
    req.path === '/admin' ||
    req.path.startsWith('/admin/') ||
    req.path.startsWith('/billing/admin/')
  ) {
    return next();
  }
  return res.status(503).json({
    ok: false,
    maintenance: true,
    error: state.settings?.maintenanceMessage || 'Server is under maintenance. Please try after some time.'
  });
});

function setSessionCookie(res, token, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const sameSite = isHttps ? 'None; Secure' : 'Lax';
  const maxAgeSec = Math.floor(config.sessionTtlMs / 1000);
  res.setHeader(
    'Set-Cookie',
    `dp_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=${maxAgeSec}; SameSite=${sameSite}`
  );
}

function clearSessionCookie(res, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const sameSite = isHttps ? 'None; Secure' : 'Lax';
  res.setHeader(
    'Set-Cookie',
    `dp_session=; Path=/; HttpOnly; Max-Age=0; SameSite=${sameSite}`
  );
}

function setAdminSessionCookie(res, token, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const sameSite = isHttps ? 'None; Secure' : 'Lax';
  const maxAgeSec = Math.floor(config.sessionTtlMs / 1000);
  res.setHeader(
    'Set-Cookie',
    `dp_admin_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=${maxAgeSec}; SameSite=${sameSite}`
  );
}

function clearAdminSessionCookie(res, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const sameSite = isHttps ? 'None; Secure' : 'Lax';
  res.setHeader(
    'Set-Cookie',
    `dp_admin_session=; Path=/; HttpOnly; Max-Age=0; SameSite=${sameSite}`
  );
}

/* ==========================================================================
   HEALTH & ANTI-SLEEP PING ENDPOINTS (Render Free Plan Optimized)
   ========================================================================== */
app.get('/api/health', (req, res) => {
  state.pingStats.lastPingAt = new Date().toISOString();
  state.pingStats.totalPings += 1;
  res.json({
    ok: true,
    status: 'awake',
    service: 'dp-host-render-api',
    uptimeSeconds: Math.floor(process.uptime()),
    startedAt: state.pingStats.startedAt,
    lastPingAt: state.pingStats.lastPingAt,
    totalPings: state.pingStats.totalPings,
    mailProvider: getConfiguredProvider(),
    convex: getConvexStatus(),
    timestamp: new Date().toISOString()
  });
});

app.get('/api/ping', (req, res) => {
  state.pingStats.lastPingAt = new Date().toISOString();
  state.pingStats.totalPings += 1;
  res.json({
    pong: true,
    uptimeSeconds: Math.floor(process.uptime()),
    totalPings: state.pingStats.totalPings,
    ts: Date.now()
  });
});

app.get('/api/status', (req, res) => {
  res.json({
    ok: true,
    maintenanceMode: getMaintenanceMode(),
    ...getNetworkStatus()
  });
});

/* ==========================================================================
   DYNAMIC EXCHANGE RATES (Cached 6h for Major Global Currencies)
   ========================================================================== */
const BASELINE_RATES = {
  USD: 1.0,
  INR: 85.0,
  EUR: 0.93,
  GBP: 0.79,
  AED: 3.67,
  SAR: 3.75,
  SGD: 1.34,
  AUD: 1.55,
  CAD: 1.40,
  JPY: 152.0,
  CNY: 7.25,
  KRW: 1410.0,
  CHF: 0.89,
  BRL: 6.0,
  MXN: 20.2,
  ZAR: 18.1
};

let cachedFx = {
  rates: { ...BASELINE_RATES },
  source: 'baseline',
  fetchedAt: 0
};

app.get('/api/rates', async (req, res) => {
  const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
  if (Date.now() - cachedFx.fetchedAt < SIX_HOURS_MS && cachedFx.fetchedAt > 0) {
    return res.json({ ok: true, base: 'USD', ...cachedFx });
  }

  try {
    const fxResp = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(4500)
    });
    if (fxResp.ok) {
      const fxJson = await fxResp.json();
      if (fxJson?.result === 'success' && fxJson.rates) {
        const merged = { ...BASELINE_RATES };
        for (const code of Object.keys(BASELINE_RATES)) {
          if (typeof fxJson.rates[code] === 'number' && fxJson.rates[code] > 0) {
            merged[code] = fxJson.rates[code];
          }
        }
        cachedFx = {
          rates: merged,
          source: 'live',
          fetchedAt: Date.now()
        };
      }
    }
  } catch {
    // Keep baseline fallback cleanly if upstream FX feed is unreachable
  }

  res.json({ ok: true, base: 'USD', ...cachedFx });
});

/* ==========================================================================
   MAIL-BASED SIGN IN (6-Digit Email OTP + Signed Session Token)
   ========================================================================== */
app.post('/api/auth/request-otp', async (req, res) => {
  try {
    const rawEmail = req.body?.email;
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';

    if (!isValidEmail(rawEmail)) {
      return res.status(400).json({ error: 'Please enter a valid corporate or personal email address.' });
    }

    const email = rawEmail.trim().toLowerCase();
    const existing = otpChallenges.get(email);
    const now = Date.now();

    if (existing && now - existing.lastSentAt < config.otpCooldownMs) {
      const waitSec = Math.ceil((config.otpCooldownMs - (now - existing.lastSentAt)) / 1000);
      return res.status(429).json({
        error: `Please wait ${waitSec}s before requesting another verification code.`,
        retryAfterSeconds: waitSec
      });
    }

    const code = generateSixDigitOtp();
    const codeHash = hashOtp(email, code);

    otpChallenges.set(email, {
      codeHash,
      expiresAt: now + config.otpTtlMs,
      attempts: 0,
      lastSentAt: now,
      name: rawName || state.users[email]?.name || ''
    });

    const mailResult = await sendOtpEmail({
      email,
      code,
      name: rawName || state.users[email]?.name || ''
    });

    const responsePayload = {
      ok: true,
      email,
      deliveredVia: mailResult.deliveredVia,
      expiresInSeconds: Math.floor(config.otpTtlMs / 1000),
      message:
        mailResult.deliveredVia === 'preview'
          ? 'Mail provider not configured yet — preview verification code generated.'
          : `Verification code sent to ${email}.`
    };

    if (mailResult.deliveredVia === 'preview' && config.allowDevOtpPreview) {
      responsePayload.devPreviewCode = code;
    }

    return res.json(responsePayload);
  } catch (err) {
    console.error('[auth/request-otp] Error:', err);
    return res.status(502).json({
      error: 'Unable to dispatch verification email. Check your mail provider API key or try again.'
    });
  }
});

app.post('/api/auth/verify-otp', (req, res) => {
  const rawEmail = req.body?.email;
  const rawCode = String(req.body?.code || '').trim();

  if (!isValidEmail(rawEmail)) {
    return res.status(400).json({ error: 'Valid email is required.' });
  }
  if (!/^\d{6}$/.test(rawCode)) {
    return res.status(400).json({ error: 'Please enter the 6-digit verification code.' });
  }

  const email = rawEmail.trim().toLowerCase();
  const challenge = otpChallenges.get(email);

  if (!challenge) {
    return res.status(400).json({ error: 'No active code found for this email. Request a new code.' });
  }

  if (Date.now() > challenge.expiresAt) {
    otpChallenges.delete(email);
    return res.status(400).json({ error: 'Verification code expired. Please request a fresh code.' });
  }

  if (challenge.attempts >= config.otpMaxAttempts) {
    otpChallenges.delete(email);
    return res.status(429).json({ error: 'Too many invalid attempts. Please request a new code.' });
  }

  const candidateHash = hashOtp(email, rawCode);
  const a = Buffer.from(candidateHash, 'hex');
  const b = Buffer.from(challenge.codeHash, 'hex');
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);

  if (!match) {
    challenge.attempts += 1;
    const remaining = Math.max(0, config.otpMaxAttempts - challenge.attempts);
    return res.status(401).json({
      error: remaining > 0 ? `Invalid code. ${remaining} attempt(s) remaining.` : 'Too many invalid attempts. Request a new code.'
    });
  }

  otpChallenges.delete(email);

  const nowIso = new Date().toISOString();
  const existingUser = state.users[email];
  const displayName = challenge.name || existingUser?.name || email.split('@')[0];
  const isAdmin = config.billingAdminEmails.includes(email);

  state.users[email] = {
    email,
    name: displayName,
    role: isAdmin ? 'admin' : existingUser?.role || 'client',
    createdAt: existingUser?.createdAt || nowIso,
    lastLoginAt: nowIso
  };
  saveStore();

  const token = createSessionToken({ email, name: displayName, role: state.users[email].role });
  setSessionCookie(res, token, req);

  const userOrders = state.orders.filter((o) => o.email === email).reverse();
  const domains = getClientDomains(email);
  const invoices = getClientInvoices(email);
  const baseUrl = resolveBaseUrl(req);
  const bills = getUserBills(email).map((b) => sanitizeBill(b, { includeToken: true, baseUrl }));

  return res.json({
    ok: true,
    token,
    user: state.users[email],
    orders: userOrders,
    domains,
    invoices,
    bills
  });
});

/* ==========================================================================
   CLIENT ID / PASSWORD SIGN IN (Dedicated Client Credentials)
   ========================================================================== */
app.post('/api/auth/login', (req, res) => {
  const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '')
    .trim()
    .toLowerCase();
  const password = String(req.body?.password || '');

  if (!identifier || !password) {
    return res.status(400).json({ error: 'Client ID / Email and password are required.' });
  }

  const now = Date.now();
  const attempt = loginAttempts.get(identifier);
  if (attempt && attempt.lockedUntil > now) {
    const waitMin = Math.ceil((attempt.lockedUntil - now) / 60000);
    return res.status(429).json({
      error: `Too many failed attempts. Please retry in ${waitMin} minute(s).`
    });
  }

  const client = findClientByIdentifier(identifier);
  const valid = client && verifyPassword(password, client.passwordHash);

  if (!valid) {
    const nextCount = (attempt?.count || 0) + 1;
    loginAttempts.set(identifier, {
      count: nextCount,
      lockedUntil: nextCount >= 5 ? now + 5 * 60 * 1000 : 0
    });
    return res.status(401).json({ error: 'Invalid Client ID or password.' });
  }

  loginAttempts.delete(identifier);

  const nowIso = new Date().toISOString();
  const userKey = (client.email || client.username).toLowerCase();
  const existing = state.users[userKey];

  const publicUser = {
    username: client.username,
    email: client.email,
    name: client.name,
    phone: client.phone || '',
    address: client.address || '',
    role: client.role || 'client',
    createdAt: existing?.createdAt || nowIso,
    lastLoginAt: nowIso
  };
  state.users[userKey] = publicUser;
  saveStore();

  const token = createSessionToken({
    email: client.email,
    username: client.username,
    name: client.name,
    role: client.role || 'client'
  });
  setSessionCookie(res, token, req);

  const userOrders = state.orders
    .filter((o) => o.email === userKey || (o.username && o.username === client.username))
    .reverse();
  const baseUrl = resolveBaseUrl(req);
  const bills = getUserBills(userKey, client.username).map((b) =>
    sanitizeBill(b, { includeToken: true, baseUrl })
  );

  return res.json({
    ok: true,
    token,
    user: publicUser,
    orders: userOrders,
    domains: client.domains || [],
    invoices: client.invoices || [],
    bills
  });
});

app.get('/api/auth/me', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) {
    return res.status(401).json({ authenticated: false });
  }

  const userKey = String(session.sub || '').toLowerCase();
  const seeded = findClientByIdentifier(session.username || userKey);
  const user = state.users[userKey] || {
    username: seeded?.username || session.username || '',
    email: seeded?.email || userKey,
    name: seeded?.name || session.name || userKey.split('@')[0],
    phone: seeded?.phone || '',
    address: seeded?.address || '',
    role: session.role || seeded?.role || 'client',
    lastLoginAt: new Date().toISOString()
  };
  const userOrders = state.orders
    .filter(
      (o) =>
        o.email === userKey ||
        (session.username && o.username === session.username)
    )
    .reverse();
  const domains = getMergedClientDomains(session.username || userKey);
  const invoices = getClientInvoices(session.username || userKey);
  const baseUrl = resolveBaseUrl(req);
  const bills = getUserBills(user.email || userKey, user.username || session.username).map((b) =>
    sanitizeBill(b, { includeToken: true, baseUrl })
  );

  return res.json({
    authenticated: true,
    user,
    orders: userOrders,
    domains,
    invoices,
    bills,
    server: {
      uptimeSeconds: Math.floor(process.uptime()),
      totalPings: state.pingStats.totalPings,
      mailProvider: getConfiguredProvider()
    }
  });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

/* ==========================================================================
   ORDERS, NEWSLETTER & CONCIERGE APIs (Utilizing the Render Server)
   ========================================================================== */
app.post('/api/orders', async (req, res) => {
  try {
    const session = extractRequestUser(req);
    const { firstName, lastName, email: bodyEmail, datacenter, paymentMethod, items, totals } = req.body || {};

    const email = (session?.sub || bodyEmail || '').trim().toLowerCase();
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Valid email is required to provision infrastructure.' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Order cart cannot be empty.' });
    }

    const orderId = 'DP-' + crypto.randomInt(100000, 999999);
    const order = {
      orderId,
      email,
      username: session?.username || '',
      firstName: String(firstName || '').trim().slice(0, 60),
      lastName: String(lastName || '').trim().slice(0, 60),
      datacenter: String(datacenter || 'us-east').slice(0, 40),
      paymentMethod: String(paymentMethod || 'card').slice(0, 30),
      items: items.slice(0, 25).map((it) => ({
        type: String(it.type || 'service'),
        name: String(it.name || 'DP Host Service').slice(0, 120),
        billing: String(it.billing || '').slice(0, 80),
        basePriceUSD: Number(it.basePriceUSD || 0)
      })),
      totals: {
        subtotalUSD: Number(totals?.subtotalUSD || 0),
        discountUSD: Number(totals?.discountUSD || 0),
        taxUSD: Number(totals?.taxUSD || 0),
        totalUSD: Number(totals?.totalUSD || 0)
      },
      status: 'Active & Online (99.999% SLA)',
      nameservers: ['ns1.dphost.com', 'ns2.dphost.com'],
      createdAt: new Date().toISOString()
    };

    state.orders.push(order);
    provisionOrderResources(order);
    saveStore();

    sendOrderConfirmationEmail({ order }).catch((err) => {
      console.warn('[orders] Confirmation email skipped/failed:', err.message);
    });

    return res.status(201).json({ ok: true, order });
  } catch (err) {
    console.error('[orders] Error:', err);
    return res.status(500).json({ error: 'Failed to provision order on server.' });
  }
});

app.get('/api/orders', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) {
    return res.status(401).json({ error: 'Please sign in to view orders.' });
  }
  ensureClientHostingSeeded(session);
  const email = String(session.sub).toLowerCase();
  const ownerKey = getOwnerKey(session);
  const orders = state.orders
    .filter((o) => o.email === email || (session.username && o.username === session.username))
    .reverse();
  const domains = getMergedClientDomains(session);
  const invoices = getClientInvoices(session.username || email);
  const baseUrl = resolveBaseUrl(req);
  const bills = getUserBills(email, session.username).map((b) =>
    sanitizeBill(b, { includeToken: true, baseUrl })
  );
  const services = state.services
    .filter((s) => matchesOwner(s, session))
    .map((s) => ({ ...s, telemetry: buildServiceTelemetry(s) }))
    .reverse();
  const dnsZones = state.dnsZones.filter((z) => z.ownerKey === ownerKey);
  const databases = state.databases.filter((d) => d.ownerKey === ownerKey).reverse();
  const mailboxes = state.mailboxes.filter((m) => m.ownerKey === ownerKey).reverse();
  const backups = state.backups.filter((b) => b.ownerKey === ownerKey).reverse();
  const tickets = state.tickets.filter((t) => matchesOwner(t, session)).reverse();
  const clientConfig = getClientConfig(session);
  res.json({
    ok: true,
    orders,
    domains,
    invoices,
    bills,
    services,
    dnsZones,
    databases,
    mailboxes,
    backups,
    tickets,
    config: clientConfig
  });
});

/* ==========================================================================
   REAL CLIENT FILE MANAGER API (Disk-Backed per Client)
   ========================================================================== */
function getClientPublicHtmlDir(session) {
  const fs = require('node:fs');
  const rawSlug = String(session.username || session.email || session.sub || 'client')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_');
  const dir = path.join(ROOT_DIR, 'server', 'data', 'clients', rawSlug, 'public_html');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    const domains = getClientDomains(session.username || session.sub);
    const primaryDomain = domains[0]?.domain || `${rawSlug}.dpweb.in`;
    const starterFiles = {
      'index.html': `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${primaryDomain}</title>\n</head>\n<body>\n  <h1>Welcome to ${primaryDomain}</h1>\n  <p>Hosted on dpweb Cloud Infrastructure.</p>\n</body>\n</html>\n`,
      '.htaccess': `RewriteEngine On\nRewriteCond %{HTTPS} !=on\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]\n`,
      'robots.txt': `User-agent: *\nAllow: /\nSitemap: https://${primaryDomain}/sitemap.xml\n`,
      'sitemap.xml': `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://${primaryDomain}/</loc>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`,
      'config.json': JSON.stringify(
        {
          domain: primaryDomain,
          phpVersion: '8.3',
          litespeedCache: true,
          forceHttps: true
        },
        null,
        2
      ) + '\n'
    };
    for (const [fname, content] of Object.entries(starterFiles)) {
      fs.writeFileSync(path.join(dir, fname), content, 'utf8');
    }
  }
  return { dir, slug: rawSlug };
}

function sanitizeClientFilename(raw) {
  const clean = String(raw || '').trim();
  if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..') || clean.includes('\0')) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(clean)) return null;
  return clean;
}

function readClientFileList(dir) {
  const fs = require('node:fs');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const fullPath = path.join(dir, ent.name);
    const stat = fs.statSync(fullPath);
    const perms = '0' + (stat.mode & 0o777).toString(8);
    const content = fs.readFileSync(fullPath, 'utf8');
    files.push({
      name: ent.name,
      size: stat.size,
      perms,
      modified: stat.mtime.toISOString().slice(0, 10),
      content
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

app.get('/api/client/files', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) {
    return res.status(401).json({ error: 'Please sign in to access files.' });
  }
  try {
    const { dir, slug } = getClientPublicHtmlDir(session);
    const files = readClientFileList(dir);
    return res.json({
      ok: true,
      rootPath: `/home/${slug}/public_html`,
      files
    });
  } catch (err) {
    console.error('[files:list] Error:', err);
    return res.status(500).json({ error: 'Unable to read server directory.' });
  }
});

app.post('/api/client/files', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) {
    return res.status(401).json({ error: 'Please sign in to save files.' });
  }
  const filename = sanitizeClientFilename(req.body?.filename);
  if (!filename) {
    return res.status(400).json({ error: 'Invalid file name. Use letters, numbers, dots, hyphens, or underscores.' });
  }
  const content = String(req.body?.content ?? '');
  if (Buffer.byteLength(content, 'utf8') > 512 * 1024) {
    return res.status(400).json({ error: 'File exceeds 512 KB limit.' });
  }
  try {
    const fs = require('node:fs');
    const { dir } = getClientPublicHtmlDir(session);
    fs.writeFileSync(path.join(dir, filename), content, 'utf8');
    const files = readClientFileList(dir);
    return res.json({ ok: true, filename, files });
  } catch (err) {
    console.error('[files:save] Error:', err);
    return res.status(500).json({ error: 'Failed to write file to server.' });
  }
});

app.delete('/api/client/files/:filename', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) {
    return res.status(401).json({ error: 'Please sign in to delete files.' });
  }
  const filename = sanitizeClientFilename(req.params.filename);
  if (!filename) {
    return res.status(400).json({ error: 'Invalid file name.' });
  }
  try {
    const fs = require('node:fs');
    const { dir } = getClientPublicHtmlDir(session);
    const target = path.join(dir, filename);
    if (!fs.existsSync(target)) {
      return res.status(404).json({ error: 'File not found.' });
    }
    fs.unlinkSync(target);
    const files = readClientFileList(dir);
    return res.json({ ok: true, filename, files });
  } catch (err) {
    console.error('[files:delete] Error:', err);
    return res.status(500).json({ error: 'Failed to delete file from server.' });
  }
});

/* ==========================================================================
   CLIENT HOSTING, SERVERS, DNS, DATABASES, MAILBOXES, BACKUPS, CONFIG & TICKETS
   ========================================================================== */
app.get('/api/client/services', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  ensureClientHostingSeeded(session);
  const services = state.services.filter((s) => matchesOwner(s, session)).reverse();
  res.json({ ok: true, services });
});

app.post('/api/client/services/:serviceId/action', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const svc = state.services.find((s) => s.serviceId === req.params.serviceId && matchesOwner(s, session));
  if (!svc) return res.status(404).json({ error: 'Service not found.' });

  const action = String(req.body?.action || '').toLowerCase();
  const now = new Date().toISOString();
  let message = 'Action completed.';
  if (action === 'restart') {
    svc.status = 'Active';
    svc.lastActionAt = now;
    message = `${svc.name} rebooted cleanly. All containers online.`;
  } else if (action === 'stop') {
    svc.status = 'Stopped';
    svc.lastActionAt = now;
    message = `${svc.name} powered off.`;
  } else if (action === 'start') {
    svc.status = 'Active';
    svc.lastActionAt = now;
    message = `${svc.name} powered on and serving traffic.`;
  } else if (action === 'flush-cache') {
    svc.lastActionAt = now;
    message = `LiteSpeed Enterprise & Edge OPcache purged for ${svc.name}.`;
  } else if (action === 'reissue-ssl') {
    svc.sslStatus = 'Valid (TLS 1.3 Auto-SSL)';
    svc.sslExpiry = addDaysIso(90);
    svc.lastActionAt = now;
    message = `TLS 1.3 SSL certificate re-issued (valid until ${svc.sslExpiry}).`;
  } else {
    return res.status(400).json({ error: 'Unsupported service action.' });
  }
  saveStore();
  res.json({ ok: true, message, service: svc });
});

app.get('/api/client/dns', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  ensureClientHostingSeeded(session);
  const ownerKey = getOwnerKey(session);
  const zones = state.dnsZones.filter((z) => z.ownerKey === ownerKey);
  res.json({ ok: true, zones });
});

app.post('/api/client/dns/records', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const domain = String(req.body?.domain || '').trim().toLowerCase();
  const type = String(req.body?.type || 'A').trim().toUpperCase();
  const name = String(req.body?.name || '@').trim() || '@';
  const value = String(req.body?.value || '').trim();
  const ttl = Math.max(60, Math.min(86400, parseInt(req.body?.ttl || '3600', 10) || 3600));
  const priority = type === 'MX' ? parseInt(req.body?.priority || '10', 10) || 10 : null;

  if (!domain || !value) {
    return res.status(400).json({ error: 'Domain and record value are required.' });
  }
  if (!['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'].includes(type)) {
    return res.status(400).json({ error: 'Unsupported DNS record type.' });
  }

  let zone = state.dnsZones.find((z) => z.domain === domain && z.ownerKey === ownerKey);
  if (!zone) {
    zone = ensureDomainDnsZone(domain, ownerKey);
  }
  const record = {
    id: 'dns_' + crypto.randomBytes(4).toString('hex'),
    type,
    name: name.slice(0, 120),
    value: value.slice(0, 255),
    ttl,
    priority
  };
  zone.records.push(record);
  saveStore();
  res.status(201).json({ ok: true, record, zone });
});

app.delete('/api/client/dns/records/:recordId', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const zones = state.dnsZones.filter((z) => z.ownerKey === ownerKey);
  for (const zone of zones) {
    const idx = zone.records.findIndex((r) => r.id === req.params.recordId);
    if (idx !== -1) {
      zone.records.splice(idx, 1);
      saveStore();
      return res.json({ ok: true, zone });
    }
  }
  return res.status(404).json({ error: 'DNS record not found.' });
});

app.get('/api/client/databases', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  ensureClientHostingSeeded(session);
  const ownerKey = getOwnerKey(session);
  const databases = state.databases.filter((d) => d.ownerKey === ownerKey).reverse();
  res.json({ ok: true, databases });
});

app.post('/api/client/databases', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const rawName = String(req.body?.name || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const engine = ['MySQL 8.0', 'PostgreSQL 16', 'Redis 7'].includes(req.body?.engine)
    ? req.body.engine
    : 'MySQL 8.0';
  if (!rawName || rawName.length < 2) {
    return res.status(400).json({ error: 'Valid database name (min 2 chars) is required.' });
  }
  const db = {
    dbId: 'DB-' + crypto.randomInt(1000, 9999),
    ownerKey,
    name: rawName.slice(0, 48),
    engine,
    host: engine.startsWith('PostgreSQL')
      ? 'pg-cluster-01.internal.dphost.com'
      : engine.startsWith('Redis')
      ? 'redis-cache-01.internal.dphost.com'
      : 'db-in-01.internal.dphost.com',
    port: engine.startsWith('PostgreSQL') ? 5432 : engine.startsWith('Redis') ? 6379 : 3306,
    username: `${rawName.slice(0, 14)}_usr`,
    sizeMB: 16,
    status: 'Online',
    createdAt: new Date().toISOString()
  };
  state.databases.push(db);
  saveStore();
  res.status(201).json({ ok: true, database: db });
});

app.delete('/api/client/databases/:dbId', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const idx = state.databases.findIndex((d) => d.dbId === req.params.dbId && d.ownerKey === ownerKey);
  if (idx === -1) return res.status(404).json({ error: 'Database not found.' });
  state.databases.splice(idx, 1);
  saveStore();
  res.json({ ok: true });
});

app.get('/api/client/mailboxes', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  ensureClientHostingSeeded(session);
  const ownerKey = getOwnerKey(session);
  const mailboxes = state.mailboxes.filter((m) => m.ownerKey === ownerKey).reverse();
  res.json({ ok: true, mailboxes });
});

app.post('/api/client/mailboxes', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const localPart = String(req.body?.localPart || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const domain = String(req.body?.domain || '').trim().toLowerCase();
  const quotaMB = Math.max(1024, Math.min(102400, parseInt(req.body?.quotaMB || '10240', 10) || 10240));
  if (!localPart || !domain || !domain.includes('.')) {
    return res.status(400).json({ error: 'Valid mailbox name and domain are required.' });
  }
  const emailAddr = `${localPart}@${domain}`;
  if (state.mailboxes.some((m) => m.email === emailAddr && m.ownerKey === ownerKey)) {
    return res.status(409).json({ error: 'Mailbox already exists.' });
  }
  const mailbox = {
    mailId: 'MAIL-' + crypto.randomInt(1000, 9999),
    ownerKey,
    email: emailAddr,
    domain,
    quotaMB,
    usedMB: 12,
    status: 'Active',
    createdAt: new Date().toISOString()
  };
  state.mailboxes.push(mailbox);
  saveStore();
  res.status(201).json({ ok: true, mailbox });
});

app.delete('/api/client/mailboxes/:mailId', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const idx = state.mailboxes.findIndex((m) => m.mailId === req.params.mailId && m.ownerKey === ownerKey);
  if (idx === -1) return res.status(404).json({ error: 'Mailbox not found.' });
  state.mailboxes.splice(idx, 1);
  saveStore();
  res.json({ ok: true });
});

app.get('/api/client/backups', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  ensureClientHostingSeeded(session);
  const ownerKey = getOwnerKey(session);
  const backups = state.backups.filter((b) => b.ownerKey === ownerKey).reverse();
  res.json({ ok: true, backups });
});

app.post('/api/client/backups', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const serviceName = String(req.body?.serviceName || 'Primary Cloud Node').trim().slice(0, 100);
  const backup = {
    backupId: 'BKP-' + crypto.randomInt(10000, 99999),
    ownerKey,
    serviceName,
    type: 'Manual Snapshot',
    sizeGB: Number((3.5 + Math.random() * 2.5).toFixed(2)),
    status: 'Verified',
    createdAt: new Date().toISOString()
  };
  state.backups.push(backup);
  saveStore();
  res.status(201).json({ ok: true, backup });
});

app.post('/api/client/backups/:backupId/restore', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const backup = state.backups.find((b) => b.backupId === req.params.backupId && b.ownerKey === ownerKey);
  if (!backup) return res.status(404).json({ error: 'Backup snapshot not found.' });
  res.json({ ok: true, message: `Snapshot ${backup.backupId} (${backup.serviceName}) restored to active volume.` });
});

app.get('/api/client/config', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  res.json({ ok: true, config: getClientConfig(session) });
});

app.put('/api/client/config', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const updated = updateClientConfig(session, req.body || {});
  res.json({ ok: true, config: updated });
});

app.get('/api/client/tickets', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const tickets = state.tickets.filter((t) => matchesOwner(t, session)).reverse();
  res.json({ ok: true, tickets });
});

app.post('/api/client/tickets', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.message || '').trim();
  const category = String(req.body?.category || 'Technical / Server').trim().slice(0, 60);
  const priority = ['Low', 'Normal', 'High', 'Critical'].includes(req.body?.priority)
    ? req.body.priority
    : 'Normal';
  const relatedService = String(req.body?.relatedService || '').trim().slice(0, 80);

  if (!subject || !body) {
    return res.status(400).json({ error: 'Ticket subject and description are required.' });
  }

  const now = new Date().toISOString();
  const ticket = {
    ticketId: 'TKT-' + crypto.randomInt(10000, 99999),
    ownerKey: getOwnerKey(session),
    email: String(session.email || session.sub || '').toLowerCase(),
    username: session.username || '',
    clientName: session.name || session.username || 'Client',
    subject: subject.slice(0, 140),
    category,
    priority,
    status: 'Open',
    relatedService,
    messages: [
      {
        id: 'msg_' + crypto.randomBytes(4).toString('hex'),
        senderRole: 'client',
        senderName: session.name || session.username || 'Client',
        body: body.slice(0, 4000),
        createdAt: now
      }
    ],
    createdAt: now,
    updatedAt: now
  };
  state.tickets.push(ticket);
  saveStore();
  res.status(201).json({ ok: true, ticket });
});

app.post('/api/client/tickets/:ticketId/reply', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ticket = state.tickets.find((t) => t.ticketId === req.params.ticketId && matchesOwner(t, session));
  if (!ticket) return res.status(404).json({ error: 'Support ticket not found.' });
  const body = String(req.body?.message || '').trim();
  if (!body) return res.status(400).json({ error: 'Reply message cannot be empty.' });

  const now = new Date().toISOString();
  ticket.messages.push({
    id: 'msg_' + crypto.randomBytes(4).toString('hex'),
    senderRole: 'client',
    senderName: session.name || session.username || 'Client',
    body: body.slice(0, 4000),
    createdAt: now
  });
  ticket.status = 'Open';
  ticket.updatedAt = now;
  saveStore();
  res.json({ ok: true, ticket });
});

app.put('/api/client/profile', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const email = String(session.email || session.sub || '').toLowerCase();
  const existing = state.users[email] || { email, name: session.name || '', createdAt: new Date().toISOString() };
  if (req.body?.name) existing.name = String(req.body.name).trim().slice(0, 80);
  if (req.body?.phone !== undefined) existing.phone = String(req.body.phone).trim().slice(0, 40);
  if (req.body?.address !== undefined) existing.address = String(req.body.address).trim().slice(0, 200);
  if (req.body?.company !== undefined) existing.company = String(req.body.company).trim().slice(0, 100);
  if (req.body?.gstin !== undefined) existing.gstin = String(req.body.gstin).trim().slice(0, 40);
  state.users[email] = existing;
  recordAuditLog({
    actor: email,
    actorRole: 'client',
    action: 'profile.updated',
    target: email,
    details: 'Updated billing & contact profile'
  });
  saveStore();
  res.json({ ok: true, profile: existing });
});

app.post('/api/client/domains/:domain/settings', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const domainName = String(req.params.domain || '').trim().toLowerCase();
  const owned = getMergedClientDomains(session).find((d) => d.domain.toLowerCase() === domainName);
  if (!owned) return res.status(404).json({ error: 'Domain not found on this account.' });

  const ownerKey = getOwnerKey(session);
  const entry = ensureDomainEntry({
    domain: domainName,
    ownerKey,
    email: session.email || session.sub || '',
    username: session.username || '',
    duration: owned.duration || '1 Year'
  });

  if (typeof req.body?.whoisPrivacy === 'boolean') entry.whoisPrivacy = req.body.whoisPrivacy;
  if (typeof req.body?.registrarLock === 'boolean') entry.registrarLock = req.body.registrarLock;
  if (typeof req.body?.autoRenew === 'boolean') entry.autoRenew = req.body.autoRenew;
  if (Array.isArray(req.body?.nameservers) && req.body.nameservers.length >= 2) {
    entry.nameservers = req.body.nameservers.slice(0, 4).map((ns) => String(ns).trim()).filter(Boolean);
  }

  recordAuditLog({
    actor: session.email || ownerKey,
    actorRole: 'client',
    action: 'domain.settings_updated',
    target: domainName,
    details: `Lock:${entry.registrarLock} Privacy:${entry.whoisPrivacy} AutoRenew:${entry.autoRenew}`
  });
  saveStore();
  res.json({ ok: true, domain: entry, domains: getMergedClientDomains(session) });
});

app.post('/api/client/dns/preset', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const ownerKey = getOwnerKey(session);
  const domain = String(req.body?.domain || '').trim().toLowerCase();
  const preset = String(req.body?.preset || '').trim();
  if (!domain) return res.status(400).json({ error: 'Domain is required.' });

  const zone = ensureDomainDnsZone(domain, ownerKey);
  if (preset === 'connect-server') {
    const clientSvc = state.services.find((s) => matchesOwner(s, session));
    const targetIp = clientSvc?.ipAddress || '103.112.44.18';
    zone.records = zone.records.filter((r) => !(r.type === 'A' && r.name === '@') && !(r.type === 'CNAME' && r.name === 'www'));
    zone.records.unshift(
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'A', name: '@', value: targetIp, ttl: 3600, priority: null },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'CNAME', name: 'www', value: domain, ttl: 3600, priority: null }
    );
  } else if (preset === 'dpweb-mail') {
    zone.records = zone.records.filter((r) => r.type !== 'MX' && !(r.type === 'TXT' && String(r.value).startsWith('v=spf1')));
    zone.records.push(
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'MX', name: '@', value: `mail.${domain}`, ttl: 3600, priority: 10 },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'TXT', name: '@', value: 'v=spf1 a mx include:spf.dphost.com ~all', ttl: 3600, priority: null },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'TXT', name: '_dmarc', value: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}`, ttl: 3600, priority: null }
    );
  } else if (preset === 'google-workspace') {
    zone.records = zone.records.filter((r) => r.type !== 'MX');
    zone.records.push(
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'MX', name: '@', value: 'smtp.google.com', ttl: 3600, priority: 1 },
      { id: 'dns_' + crypto.randomBytes(4).toString('hex'), type: 'TXT', name: '@', value: 'v=spf1 include:_spf.google.com ~all', ttl: 3600, priority: null }
    );
  } else if (preset === 'cpanel-subdomain') {
    const ip = String(req.body?.ip || '').trim();
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
      return res.status(400).json({ error: 'Valid IPv4 address (e.g. 103.xx.xx.xx) is required for panel subdomain.' });
    }
    const sub = String(req.body?.host || 'panel').trim().toLowerCase().replace(/[^a-z0-9-]/g, '') || 'panel';
    zone.records = zone.records.filter((r) => !(r.type === 'A' && r.name === sub));
    zone.records.push({
      id: 'dns_' + crypto.randomBytes(4).toString('hex'),
      type: 'A',
      name: sub,
      value: ip,
      ttl: 3600,
      priority: null
    });
  } else {
    return res.status(400).json({ error: 'Unknown DNS preset.' });
  }

  saveStore();
  res.json({ ok: true, zone });
});

app.post('/api/client/apps/install', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const appId = String(req.body?.app || '').toLowerCase();
  const fs = require('node:fs');
  const { dir } = getClientPublicHtmlDir(session);
  const domains = getMergedClientDomains(session);
  const domain = domains[0]?.domain || 'your-site.dphost.in';

  const templates = {
    wordpress: {
      'wp-config.php': `<?php\ndefine( 'DB_NAME', 'wp_prod' );\ndefine( 'DB_USER', 'wp_admin' );\ndefine( 'DB_HOST', 'db-in-01.internal.dphost.com' );\ndefine( 'WP_CACHE', true );\n`,
      'index.html': `<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="UTF-8"><title>${domain} — WordPress on dpweb</title></head>\n<body style="font-family:system-ui;max-width:720px;margin:4rem auto;padding:1.5rem;"><h1>WordPress 6.7 Ready on ${domain}</h1><p>LiteSpeed Enterprise LSCache &amp; Redis Object Cache enabled.</p></body>\n</html>\n`
    },
    'nodejs-api': {
      'package.json': JSON.stringify({ name: domain.replace(/[^a-z0-9-]/g, '-'), version: '1.0.0', main: 'server.js', dependencies: { express: '^4.21.2' } }, null, 2) + '\n',
      'server.js': `const express = require('express');\nconst app = express();\napp.get('/health', (_req, res) => res.json({ ok: true, site: '${domain}' }));\napp.listen(process.env.PORT || 3000);\n`
    },
    'landing-pro': {
      'index.html': `<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${domain}</title><style>body{font-family:system-ui;background:#071e16;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}h1{font-size:2.5rem;color:#f3c44d}</style></head>\n<body><div><h1>${domain}</h1><p>Powered by dpweb NVMe Cloud Infrastructure (99.999% SLA)</p></div></body>\n</html>\n`
    },
    'maintenance-page': {
      'index.html': `<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="UTF-8"><title>${domain} — Updating</title></head>\n<body style="font-family:system-ui;text-align:center;padding:5rem 1rem;"><h1>${domain} is upgrading</h1><p>We will be back online shortly.</p></body>\n</html>\n`
    }
  };

  const chosen = templates[appId];
  if (!chosen) return res.status(400).json({ error: 'Unknown stack template.' });
  for (const [fname, content] of Object.entries(chosen)) {
    fs.writeFileSync(path.join(dir, fname), content, 'utf8');
  }
  const files = readClientFileList(dir);
  recordAuditLog({
    actor: session.email || session.username || 'client',
    actorRole: 'client',
    action: 'app.installed',
    target: appId,
    details: `Installed ${appId} starter stack into public_html`
  });
  saveStore();
  res.json({ ok: true, app: appId, files, message: `Deployed ${appId} files into public_html.` });
});

app.post('/api/client/files/rename', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) return res.status(401).json({ error: 'Authentication required.' });
  const fromName = sanitizeClientFilename(req.body?.from);
  const toName = sanitizeClientFilename(req.body?.to);
  if (!fromName || !toName) return res.status(400).json({ error: 'Valid source and target filenames are required.' });
  const fs = require('node:fs');
  const { dir } = getClientPublicHtmlDir(session);
  const srcPath = path.join(dir, fromName);
  const dstPath = path.join(dir, toName);
  if (!fs.existsSync(srcPath)) return res.status(404).json({ error: 'Source file not found.' });
  if (fs.existsSync(dstPath)) return res.status(409).json({ error: 'Target filename already exists.' });
  fs.renameSync(srcPath, dstPath);
  const files = readClientFileList(dir);
  res.json({ ok: true, filename: toName, files });
});

/* ==========================================================================
   BILLING COLLECTION MAILING SYSTEM APIs
   ========================================================================== */
function requireBillingAdmin(req, res, next) {
  const adminSession = extractAdminRequestUser(req) || extractRequestUser(req);
  if (isBillingAdminRequest(req, adminSession)) {
    req.billingSession = adminSession;
    return next();
  }
  return res.status(401).json({ error: 'Administrator sign-in required.' });
}

/* ==========================================================================
   DEDICATED ADMIN AUTHENTICATION & EXECUTIVE OVERVIEW (/admin)
   ========================================================================== */
const adminLoginAttempts = new Map();

app.post('/api/admin/login', (req, res) => {
  const identifier = String(req.body?.identifier || req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const adminKey = String(req.body?.adminKey || '');

  const rateKey = identifier || 'passkey';
  const now = Date.now();
  const attempt = adminLoginAttempts.get(rateKey);
  if (attempt && attempt.lockedUntil > now) {
    const waitMin = Math.ceil((attempt.lockedUntil - now) / 60000);
    return res.status(429).json({
      error: `Too many failed admin attempts. Retry in ${waitMin} minute(s).`
    });
  }

  let adminUser = null;
  if (adminKey && isValidAdminKey(adminKey)) {
    adminUser = {
      username: config.adminUsername || 'dpadmin',
      email: config.adminEmail || 'admin@dpweb.in',
      name: 'DPWeb Executive Admin (Key)',
      role: 'admin'
    };
  } else if (identifier && password) {
    adminUser = verifyAdminCredentials(identifier, password);
  }

  if (!adminUser) {
    const nextCount = (attempt?.count || 0) + 1;
    adminLoginAttempts.set(rateKey, {
      count: nextCount,
      lockedUntil: nextCount >= 5 ? now + 5 * 60 * 1000 : 0
    });
    return res.status(401).json({ error: 'Invalid admin credentials or passkey.' });
  }

  adminLoginAttempts.delete(rateKey);
  const token = createAdminSessionToken(adminUser);
  setAdminSessionCookie(res, token, req);

  return res.json({
    ok: true,
    token,
    admin: adminUser,
    mailProvider: getConfiguredProvider()
  });
});

app.get('/api/admin/me', (req, res) => {
  const admin = extractAdminRequestUser(req);
  if (!admin && !isValidAdminKey(String(req.headers['x-admin-key'] || ''))) {
    return res.status(401).json({ authenticated: false });
  }
  return res.json({
    authenticated: true,
    admin: admin || {
      username: config.adminUsername || 'dpadmin',
      email: config.adminEmail || 'admin@dpweb.in',
      name: 'DPWeb Executive Admin',
      role: 'admin'
    },
    server: {
      uptimeSeconds: Math.floor(process.uptime()),
      totalPings: state.pingStats.totalPings,
      mailProvider: getConfiguredProvider(),
      autoBillReminders: config.autoBillReminders
    }
  });
});

app.post('/api/admin/logout', (req, res) => {
  clearAdminSessionCookie(res, req);
  res.json({ ok: true });
});

app.get('/api/admin/overview', requireBillingAdmin, (req, res) => {
  refreshOverdueStatuses();
  const baseUrl = resolveBaseUrl(req);
  const openTicketsCount = state.tickets.filter((t) => t.status !== 'Resolved' && t.status !== 'Closed').length;
  const activeServicesCount = state.services.filter((s) => s.status === 'Active').length;
  res.json({
    ok: true,
    bills: state.bills.map((b) => sanitizeBill(b, { includeToken: true, baseUrl })),
    summary: {
      ...getBillingSummary(),
      openTicketsCount,
      activeServicesCount,
      totalServicesCount: state.services.length,
      totalTicketsCount: state.tickets.length
    },
    emailLogs: state.emailLogs.slice(0, 100),
    clients: getClientDirectory(),
    orders: state.orders.slice().reverse().slice(0, 100),
    subscribers: state.subscribers.slice().reverse().slice(0, 200),
    users: Object.values(state.users).slice(0, 200),
    services: state.services.slice().reverse().slice(0, 200),
    tickets: state.tickets.slice().reverse().slice(0, 200),
    domains: state.domains.slice().reverse().slice(0, 200),
    auditLogs: state.auditLogs.slice(0, 120),
    server: {
      mailProvider: getConfiguredProvider(),
      upiId: config.upiId,
      autoBillReminders: config.autoBillReminders,
      maintenanceMode: getMaintenanceMode(),
      maintenanceMessage: state.settings?.maintenanceMessage || '',
      uptimeSeconds: Math.floor(process.uptime()),
      totalPings: state.pingStats.totalPings,
      convex: getConvexStatus()
    }
  });
});

app.post('/api/admin/maintenance', requireBillingAdmin, (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const message = String(req.body?.message || '').trim().slice(0, 280);
  state.settings.maintenanceMode = enabled;
  state.settings.maintenanceMessage = message;
  recordAuditLog({
    actor: req.billingSession?.email || 'dpadmin',
    actorRole: 'admin',
    action: 'system.maintenance_toggled',
    target: enabled ? 'ON' : 'OFF',
    details: message || `Maintenance mode set to ${enabled}`
  });
  saveStore();
  res.json({ ok: true, maintenanceMode: enabled, maintenanceMessage: message });
});

app.post('/api/admin/services', requireBillingAdmin, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const username = String(req.body?.username || '').trim();
  const name = String(req.body?.name || '').trim();
  const planType = String(req.body?.planType || 'Managed Cloud VPS').trim();
  const datacenter = String(req.body?.datacenter || 'in-bom').trim();
  const domain = String(req.body?.domain || '').trim().toLowerCase();
  const vcpu = parseInt(req.body?.vcpu || '4', 10) || 4;
  const ramGB = parseInt(req.body?.ramGB || '16', 10) || 16;
  const storageNVMeGB = parseInt(req.body?.storageNVMeGB || '200', 10) || 200;

  if (!email || !name) {
    return res.status(400).json({ error: 'Client email and server/plan name are required.' });
  }
  const ownerKey = getOwnerKey({ username, email });
  const svc = createServiceInstance({
    ownerKey,
    email,
    username,
    name,
    planType,
    datacenter,
    vcpu,
    ramGB,
    storageNVMeGB,
    domain
  });
  if (domain && domain.includes('.')) {
    ensureDomainEntry({
      domain,
      ownerKey,
      email,
      username,
      ipAddress: svc.ipAddress
    });
  }
  recordAuditLog({
    actor: req.billingSession?.email || 'dpadmin',
    actorRole: 'admin',
    action: 'service.provisioned',
    target: svc.serviceId,
    details: `Provisioned ${name} (${vcpu}vCPU/${ramGB}GB) for ${email}`
  });
  saveStore();
  res.status(201).json({ ok: true, service: svc });
});

app.post('/api/admin/services/:serviceId/status', requireBillingAdmin, (req, res) => {
  const svc = state.services.find((s) => s.serviceId === req.params.serviceId);
  if (!svc) return res.status(404).json({ error: 'Service not found.' });
  const allowed = ['Active', 'Stopped', 'Maintenance', 'Suspended', 'Provisioning'];
  const nextStatus = String(req.body?.status || '');
  if (!allowed.includes(nextStatus)) {
    return res.status(400).json({ error: 'Invalid service status.' });
  }
  svc.status = nextStatus;
  svc.lastActionAt = new Date().toISOString();
  recordAuditLog({
    actor: req.billingSession?.email || 'dpadmin',
    actorRole: 'admin',
    action: 'service.status_changed',
    target: svc.serviceId,
    details: `${svc.name} -> ${nextStatus}`
  });
  saveStore();
  res.json({ ok: true, service: svc });
});

app.post('/api/admin/orders/:orderId/status', requireBillingAdmin, (req, res) => {
  const order = state.orders.find((o) => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const nextStatus = String(req.body?.status || '').trim().slice(0, 60);
  if (!nextStatus) return res.status(400).json({ error: 'Status is required.' });
  order.status = nextStatus;
  saveStore();
  res.json({ ok: true, order });
});

app.post('/api/admin/tickets/:ticketId/reply', requireBillingAdmin, (req, res) => {
  const ticket = state.tickets.find((t) => t.ticketId === req.params.ticketId);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const body = String(req.body?.message || '').trim();
  if (!body) return res.status(400).json({ error: 'Reply message is required.' });
  const now = new Date().toISOString();
  ticket.messages.push({
    id: 'msg_' + crypto.randomBytes(4).toString('hex'),
    senderRole: 'admin',
    senderName: req.billingSession?.name || 'NOC Senior Engineer',
    body: body.slice(0, 4000),
    createdAt: now
  });
  if (req.body?.status && ['Open', 'In Progress', 'Awaiting Client', 'Resolved', 'Closed'].includes(req.body.status)) {
    ticket.status = req.body.status;
  } else {
    ticket.status = 'Awaiting Client';
  }
  ticket.updatedAt = now;
  saveStore();
  res.json({ ok: true, ticket });
});

app.post('/api/admin/tickets/:ticketId/status', requireBillingAdmin, (req, res) => {
  const ticket = state.tickets.find((t) => t.ticketId === req.params.ticketId);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const nextStatus = String(req.body?.status || '');
  if (!['Open', 'In Progress', 'Awaiting Client', 'Resolved', 'Closed'].includes(nextStatus)) {
    return res.status(400).json({ error: 'Invalid ticket status.' });
  }
  ticket.status = nextStatus;
  ticket.updatedAt = new Date().toISOString();
  saveStore();
  res.json({ ok: true, ticket });
});

app.post('/api/billing/admin/verify', (req, res) => {
  const session = extractRequestUser(req);
  const bodyKey = typeof req.body?.adminKey === 'string' ? req.body.adminKey : '';
  const headerKey = typeof req.headers['x-admin-key'] === 'string' ? req.headers['x-admin-key'] : '';
  const candidate = bodyKey || headerKey;

  if (!config.billingAdminKey && config.billingAdminEmails.length === 0) {
    return res.status(503).json({
      ok: false,
      configured: false,
      error: 'BILLING_ADMIN_KEY is not set on server. Configure BILLING_ADMIN_KEY in environment variables.'
    });
  }

  if ((session && session.role === 'admin') || isValidAdminKey(candidate)) {
    return res.json({ ok: true, configured: true, mailProvider: getConfiguredProvider() });
  }

  return res.status(401).json({ ok: false, configured: true, error: 'Invalid Billing Admin passkey.' });
});

app.get('/api/billing/admin/bills', requireBillingAdmin, (req, res) => {
  refreshOverdueStatuses();
  const baseUrl = resolveBaseUrl(req);
  res.json({
    ok: true,
    bills: state.bills.map((b) => sanitizeBill(b, { includeToken: true, baseUrl })),
    summary: getBillingSummary(),
    emailLogs: state.emailLogs.slice(0, 60),
    mailProvider: getConfiguredProvider(),
    upiId: config.upiId,
    clients: getClientDirectory()
  });
});

app.post('/api/billing/admin/bills', requireBillingAdmin, async (req, res) => {
  try {
    const bill = createBill(req.body || {});
    const sendNow = req.body?.sendNow !== false;
    let emailDispatch = null;

    if (sendNow) {
      emailDispatch = await dispatchBillEmail({
        bill,
        baseUrl: resolveBaseUrl(req),
        reminderType: bill.status === 'Overdue' ? 'overdue' : 'initial'
      });
    }

    return res.status(201).json({
      ok: true,
      bill: sanitizeBill(bill, { includeToken: true, baseUrl: resolveBaseUrl(req) }),
      emailDispatch
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Could not create billing request.' });
  }
});

app.post('/api/billing/admin/bills/:billId/remind', requireBillingAdmin, async (req, res) => {
  const bill = state.bills.find((b) => b.billId === req.params.billId);
  if (!bill) {
    return res.status(404).json({ error: 'Bill not found.' });
  }
  if (bill.status === 'Paid') {
    return res.status(400).json({ error: 'This bill is already settled.' });
  }

  try {
    const reminderType = req.body?.reminderType || (bill.status === 'Overdue' ? 'overdue' : 'reminder');
    const emailDispatch = await dispatchBillEmail({
      bill,
      baseUrl: resolveBaseUrl(req),
      reminderType
    });
    return res.json({
      ok: true,
      bill: sanitizeBill(bill, { includeToken: true, baseUrl: resolveBaseUrl(req) }),
      emailDispatch
    });
  } catch (err) {
    return res.status(502).json({ error: `Failed to dispatch billing email: ${err.message}` });
  }
});

app.post('/api/billing/admin/bills/:billId/mark-paid', requireBillingAdmin, async (req, res) => {
  const bill = state.bills.find((b) => b.billId === req.params.billId);
  if (!bill) {
    return res.status(404).json({ error: 'Bill not found.' });
  }
  try {
    const { paymentMethod, paymentReference } = req.body || {};
    const { nextBill, receiptResult } = await settleBill({
      bill,
      paymentMethod: paymentMethod || 'Admin Confirmed',
      paymentReference: paymentReference || `ADM-${Date.now()}`
    });
    const baseUrl = resolveBaseUrl(req);
    return res.json({
      ok: true,
      bill: sanitizeBill(bill, { includeToken: true, baseUrl }),
      nextBill: nextBill ? sanitizeBill(nextBill, { includeToken: true, baseUrl }) : null,
      receiptDeliveredVia: receiptResult.deliveredVia
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/billing/admin/collect-due', requireBillingAdmin, async (req, res) => {
  try {
    const forceAll = Boolean(req.body?.forceAll);
    const result = await collectDueBills({
      baseUrl: resolveBaseUrl(req),
      forceAll
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Bulk collection run failed.' });
  }
});

app.get('/api/billing/my-bills', (req, res) => {
  const session = extractRequestUser(req);
  if (!session) {
    return res.status(401).json({ error: 'Please sign in to view your bills.' });
  }
  const email = String(session.sub || '').toLowerCase();
  const baseUrl = resolveBaseUrl(req);
  const bills = getUserBills(email, session.username).map((b) =>
    sanitizeBill(b, { includeToken: true, baseUrl })
  );
  return res.json({ ok: true, bills });
});

app.post('/api/billing/email-invoice/:id', async (req, res) => {
  const session = extractRequestUser(req);
  const isAdmin = isBillingAdminRequest(req, session);
  if (!session && !isAdmin) {
    return res.status(401).json({ error: 'Please sign in to email an invoice statement.' });
  }

  const targetId = String(req.params.id || '').trim();
  const email = String(session?.email || session?.sub || req.body?.email || '').trim().toLowerCase();
  const seededInvoices = session ? getClientInvoices(session.username || email) : [];
  const seededMatch = seededInvoices.find((inv) => inv.invoiceId === targetId);
  const billMatch = state.bills.find(
    (b) =>
      b.billId === targetId &&
      (isAdmin ||
        b.email.toLowerCase() === email ||
        (session?.username && b.clientUsername.toLowerCase() === session.username.toLowerCase()))
  );

  const invoiceObj = seededMatch || billMatch;
  if (!invoiceObj) {
    return res.status(404).json({ error: 'Invoice or bill not found for this account.' });
  }

  const recipient = isAdmin && req.body?.email ? req.body.email : email || billMatch?.email;
  try {
    const result = await sendInvoiceCopyEmail({
      invoice: invoiceObj,
      email: recipient,
      name: session?.name || billMatch?.clientName || recipient
    });
    recordEmailLog({
      kind: 'invoice-copy',
      billId: targetId,
      to: recipient,
      subject: result.subject,
      reminderType: 'statement',
      deliveredVia: result.deliveredVia,
      previewUrl: ''
    });
    return res.json({ ok: true, deliveredVia: result.deliveredVia, email: recipient });
  } catch (err) {
    return res.status(502).json({ error: `Unable to email statement: ${err.message}` });
  }
});

app.get('/api/billing/pay/:billId', (req, res) => {
  refreshOverdueStatuses();
  const bill = state.bills.find((b) => b.billId === req.params.billId);
  if (!bill) {
    return res.status(404).json({ error: 'Bill not found.' });
  }

  const session = extractRequestUser(req);
  const ownsViaSession =
    session &&
    (bill.email.toLowerCase() === String(session.sub || '').toLowerCase() ||
      (session.username && bill.clientUsername.toLowerCase() === session.username.toLowerCase()));
  const tokenOk = verifyPaymentToken(bill, String(req.query.token || ''));

  if (!tokenOk && !ownsViaSession && !isBillingAdminRequest(req, session)) {
    return res.status(403).json({ error: 'Invalid or missing payment authorization token.' });
  }

  return res.json({
    ok: true,
    bill: sanitizeBill(bill, { includeToken: false })
  });
});

app.post('/api/billing/pay/:billId', async (req, res) => {
  refreshOverdueStatuses();
  const bill = state.bills.find((b) => b.billId === req.params.billId);
  if (!bill) {
    return res.status(404).json({ error: 'Bill not found.' });
  }

  const session = extractRequestUser(req);
  const ownsViaSession =
    session &&
    (bill.email.toLowerCase() === String(session.sub || '').toLowerCase() ||
      (session.username && bill.clientUsername.toLowerCase() === session.username.toLowerCase()));
  const tokenOk = verifyPaymentToken(bill, String(req.body?.token || req.query.token || ''));

  if (!tokenOk && !ownsViaSession && !isBillingAdminRequest(req, session)) {
    return res.status(403).json({ error: 'Invalid payment link token.' });
  }

  try {
    const { paymentMethod, paymentReference } = req.body || {};
    const { nextBill, receiptResult } = await settleBill({ bill, paymentMethod, paymentReference });
    return res.json({
      ok: true,
      bill: sanitizeBill(bill, { includeToken: false }),
      nextBill: nextBill ? sanitizeBill(nextBill, { includeToken: false }) : null,
      receiptDeliveredVia: receiptResult.deliveredVia,
      message: `Payment confirmed for ${bill.billId}. Receipt sent to ${bill.email}.${nextBill ? ` Next cycle (${nextBill.billId}) scheduled for ${nextBill.dueDate}.` : ''}`
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Payment settlement failed.' });
  }
});

app.post('/api/newsletter', (req, res) => {
  const rawEmail = req.body?.email;
  if (!isValidEmail(rawEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  const email = rawEmail.trim().toLowerCase();
  const already = state.subscribers.some((s) => s.email === email);
  if (!already) {
    state.subscribers.push({ email, subscribedAt: new Date().toISOString() });
    saveStore();
  }
  res.json({
    ok: true,
    alreadySubscribed: already,
    message: already
      ? 'You are already subscribed to DP Host Executive Briefings.'
      : 'Subscribed to DP Host Executive Briefings!'
  });
});

app.post('/api/support/chat', (req, res) => {
  const q = String(req.body?.message || '').toLowerCase();
  let reply =
    'Welcome to DP Host Concierge! Our senior cloud architects are available 24/7/365. Would you like help sizing a private cloud cluster or acquiring a signature domain?';

  if (q.includes('domain') || q.includes('tld')) {
    reply =
      'You can instantly register executive extensions like .com ($79/yr), .io ($189/yr), .ai ($349/yr), or .inc ($2,499/yr) with Hardware Registry Lock and permanent WHOIS Vault privacy.';
  } else if (q.includes('wordpress') || q.includes('wp')) {
    reply =
      'Our Concierge Managed WordPress and Boutique Cloud plans ($149/mo+) include dedicated NVMe nodes, staging sandboxes, Redis edge caching, and 24/7 senior engineer care.';
  } else if (q.includes('transfer') || q.includes('migrate')) {
    reply =
      'We provide 100% white-glove concierge migrations with zero downtime. Our senior systems architects handle DNS cutover, databases, and SSL seamlessly.';
  } else if (q.includes('refund') || q.includes('money')) {
    reply =
      'Every private cloud hosting plan includes a 30-day unconditional satisfaction guarantee and a financially backed 99.999% uptime SLA.';
  } else if (q.includes('speed') || q.includes('litespeed') || q.includes('server')) {
    reply =
      'Our sovereign clusters run PCIe 5.0 NVMe RAID-10 storage, dedicated AMD EPYC 9004 CPUs, LiteSpeed Enterprise, and 150+ Anycast edge PoPs worldwide.';
  } else if (q.includes('vps') || q.includes('root') || q.includes('dedicated') || q.includes('price')) {
    reply =
      'Our Dedicated Hyper-VPS starts at $899/mo and Sovereign Enterprise Clusters at $2,499/mo, including dedicated Slack engineering channels and 15-minute SLA response.';
  } else if (q.includes('ssl') || q.includes('https') || q.includes('tls') || q.includes('cert')) {
    reply =
      'Every hosting plan and domain includes automated TLS 1.3 SSL certificates with zero-downtime renewal. You can also re-issue Auto-SSL anytime inside Servers & Backups in your Client Console.';
  } else if (q.includes('dns') || q.includes('nameserver') || q.includes('ns1')) {
    reply =
      'Our Global Anycast DNS uses ns1.dphost.com and ns2.dphost.com across 42 PoPs. Signed-in clients can manage A, AAAA, CNAME, MX, and TXT records or apply 1-click Mail/Server presets in Domains & DNS.';
  } else if (q.includes('backup') || q.includes('snapshot') || q.includes('restore')) {
    reply =
      'Off-site 30-day encrypted backups run automatically every 24 hours. You can also create manual snapshots and 1-click restore inside the Servers & Backups tab.';
  } else if (q.includes('bill') || q.includes('invoice') || q.includes('pay') || q.includes('upi')) {
    reply =
      'All pending dues, downloadable GST/Tax invoices, and instant UPI/Card payment links are available under Client Console → Overview. Need a billing copy emailed? Click Email right next to any invoice.';
  } else if (q.includes('status') || q.includes('uptime') || q.includes('down') || q.includes('ticket')) {
    reply =
      'All 8 global Tier IV datacenter regions are currently Operational (99.999% SLA). Click "Status" in the top bar for live latency, or open a Support Ticket inside Client Console → Support & Settings.';
  } else if (q.includes('login') || q.includes('sign') || q.includes('mail') || q.includes('email')) {
    reply =
      'Click Client Portal in the top bar and enter your email or Client ID — you can sign in via password or a 6-digit email verification code.';
  }

  res.json({ ok: true, reply, servedBy: 'render-node', uptimeSeconds: Math.floor(process.uptime()) });
});

/* ==========================================================================
   STATIC FRONTEND HOSTING (Safe Explicit Mounts)
   ========================================================================== */
app.use('/css', express.static(path.join(ROOT_DIR, 'css'), { maxAge: '1d' }));
app.use('/js', express.static(path.join(ROOT_DIR, 'js'), { maxAge: '1d' }));
app.use('/assets', express.static(path.join(ROOT_DIR, 'assets'), { maxAge: '7d' }));

app.get('/favicon.ico', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'assets', 'images', 'favicon.png'));
});

app.get('/59648df9fbacfdf7bca0ec64eee27c53.txt', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, '59648df9fbacfdf7bca0ec64eee27c53.txt'));
});

function serveHtmlFile(res, filename) {
  const filePath = path.join(ROOT_DIR, filename);
  const fs = require('node:fs');
  let html = fs.readFileSync(filePath, 'utf8');
  if (getMaintenanceMode() && filename === 'index.html') {
    html = html.replace(
      '</head>',
      '<style>#maintenance-screen{display:flex!important;}body{overflow:hidden!important;}</style></head>'
    );
  }
  res.type('html').send(html);
}

app.get(['/admin', '/admin.html'], (req, res) => {
  serveHtmlFile(res, 'admin.html');
});

app.get('/', (req, res) => {
  serveHtmlFile(res, 'index.html');
});

/* ==========================================================================
   RENDER FREE-PLAN SELF-PINGER (Keeps active instance warm between requests)
   ========================================================================== */
function startKeepAliveLoop() {
  if (config.disableSelfPing || !config.keepAliveUrl) return;
  const target = `${config.keepAliveUrl.replace(/\/+$/, '')}/api/ping`;
  console.log(`[keep-alive] Self-ping loop enabled every ${Math.round(config.keepAliveIntervalMs / 1000)}s -> ${target}`);

  setInterval(async () => {
    try {
      const resp = await fetch(target, { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) {
        console.warn(`[keep-alive] Ping returned HTTP ${resp.status}`);
      }
    } catch (err) {
      console.warn('[keep-alive] Self-ping warning:', err.message);
    }
  }, config.keepAliveIntervalMs).unref();
}

async function boot() {
  const hydrated = await initRemoteStore();
  if (hydrated) {
    console.log(`[convex] Hydrated persistent cloud state from ${config.convexUrl}`);
  }
  if (ensureSeededBills()) {
    console.log('[billing] Seeded initial service bill dues (Domains, Server, SEO).');
  }
  app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[dp-host] Server listening on http://0.0.0.0:${config.port} (env=${config.nodeEnv}, mail=${getConfiguredProvider()}, convex=${getConvexStatus().connected ? 'connected' : 'local'})`
    );
    if (config.authSecretEphemeral) {
      console.warn('[dp-host] AUTH_SECRET not set; generated ephemeral secret for this boot.');
    }
    startKeepAliveLoop();
    startAutoBillReminderLoop();
  });
}

boot();
