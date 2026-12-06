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
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Temporary Maintenance Mode gate for API endpoints (keeps /api/health & /api/ping alive for Render)
app.use('/api', (req, res, next) => {
  if (!config.maintenanceMode) return next();
  if (req.path === '/health' || req.path === '/ping') return next();
  return res.status(503).json({
    ok: false,
    maintenance: true,
    error: 'Server is under maintenance. Please try after some time.'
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
  const domains = getClientDomains(session.username || userKey);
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
  const email = String(session.sub).toLowerCase();
  const orders = state.orders
    .filter((o) => o.email === email || (session.username && o.username === session.username))
    .reverse();
  const domains = getClientDomains(session.username || email);
  const invoices = getClientInvoices(session.username || email);
  const baseUrl = resolveBaseUrl(req);
  const bills = getUserBills(email, session.username).map((b) =>
    sanitizeBill(b, { includeToken: true, baseUrl })
  );
  res.json({ ok: true, orders, domains, invoices, bills });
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
  res.json({
    ok: true,
    bills: state.bills.map((b) => sanitizeBill(b, { includeToken: true, baseUrl })),
    summary: getBillingSummary(),
    emailLogs: state.emailLogs.slice(0, 100),
    clients: getClientDirectory(),
    orders: state.orders.slice().reverse().slice(0, 100),
    subscribers: state.subscribers.slice().reverse().slice(0, 200),
    users: Object.values(state.users).slice(0, 200),
    server: {
      mailProvider: getConfiguredProvider(),
      upiId: config.upiId,
      autoBillReminders: config.autoBillReminders,
      uptimeSeconds: Math.floor(process.uptime()),
      totalPings: state.pingStats.totalPings,
      convex: getConvexStatus()
    }
  });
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
    const { receiptResult } = await settleBill({
      bill,
      paymentMethod: paymentMethod || 'Admin Confirmed',
      paymentReference: paymentReference || `ADM-${Date.now()}`
    });
    return res.json({
      ok: true,
      bill: sanitizeBill(bill, { includeToken: true, baseUrl: resolveBaseUrl(req) }),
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
    const { receiptResult } = await settleBill({ bill, paymentMethod, paymentReference });
    return res.json({
      ok: true,
      bill: sanitizeBill(bill, { includeToken: false }),
      receiptDeliveredVia: receiptResult.deliveredVia,
      message: `Payment confirmed for ${bill.billId}. Receipt sent to ${bill.email}.`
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
  } else if (q.includes('login') || q.includes('sign') || q.includes('mail') || q.includes('email')) {
    reply =
      'Click Client Portal in the top bar and enter your email — our Render auth server will send a 6-digit verification code right to your inbox.';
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
  if (config.maintenanceMode) {
    return res.sendFile(filePath);
  }
  const fs = require('node:fs');
  let html = fs.readFileSync(filePath, 'utf8');
  html = html.replace(
    '</head>',
    '<style>#maintenance-screen{display:none!important;}body.maintenance-active{overflow:auto!important;}</style></head>'
  );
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
