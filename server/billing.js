const crypto = require('node:crypto');
const config = require('./config');
const { state, saveStore } = require('./store');
const { isValidEmail } = require('./auth');
const { findClientByIdentifier } = require('./clients');
const {
  getConfiguredProvider,
  sendBillingRequestEmail,
  sendPaymentReceiptEmail
} = require('./mailer');

const SUPPORTED_BILL_CURRENCIES = new Set([
  'INR', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'SGD',
  'AUD', 'CAD', 'JPY', 'CNY', 'KRW', 'CHF', 'BRL', 'MXN', 'ZAR'
]);

const AUTO_REMINDER_COOLDOWN_MS = 48 * 60 * 60 * 1000;

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function defaultDueDate() {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

const MONTH_MAP = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
  apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
};

function parseFlexibleDate(str) {
  const raw = String(str || '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10);
  }
  // e.g. "26 Jun, 2026" or "Apr 21, 2026"
  const clean = raw.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = clean.split(' ');
  if (parts.length === 3) {
    let day, monIdx, year;
    if (/^\d+$/.test(parts[0]) && MONTH_MAP[parts[1].toLowerCase()] !== undefined) {
      day = parseInt(parts[0], 10);
      monIdx = MONTH_MAP[parts[1].toLowerCase()];
      year = parseInt(parts[2], 10);
    } else if (MONTH_MAP[parts[0].toLowerCase()] !== undefined && /^\d+$/.test(parts[1])) {
      monIdx = MONTH_MAP[parts[0].toLowerCase()];
      day = parseInt(parts[1], 10);
      year = parseInt(parts[2], 10);
    }
    if (year && monIdx !== undefined && day) {
      const d = new Date(Date.UTC(year, monIdx, day));
      return d.toISOString().slice(0, 10);
    }
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function addDurationToDate(isoDate, durationStr) {
  const base = parseFlexibleDate(isoDate) || todayIsoDate();
  const [y, m, d] = base.split('-').map(Number);
  const dur = String(durationStr || '').toLowerCase();

  let addMonths = 1;
  const yearMatch = dur.match(/(\d+)\s*year/);
  const monthMatch = dur.match(/(\d+)\s*month/);
  if (yearMatch) {
    addMonths = parseInt(yearMatch[1], 10) * 12;
  } else if (monthMatch) {
    addMonths = parseInt(monthMatch[1], 10);
  } else if (dur.includes('annual') || dur.includes('yearly')) {
    addMonths = 12;
  } else if (dur.includes('quarter')) {
    addMonths = 3;
  }

  const next = new Date(Date.UTC(y, m - 1 + addMonths, d));
  return next.toISOString().slice(0, 10);
}

function inferCategoryFromDescription(desc) {
  const s = String(desc || '').toLowerCase();
  if (s.includes('domain') || s.includes('.in') || s.includes('.com')) return 'Domains';
  if (s.includes('seo') || s.includes('search engine') || s.includes('optimisation')) return 'SEO';
  if (s.includes('server') || s.includes('database') || s.includes('vps')) return 'Server';
  if (s.includes('ssl') || s.includes('security')) return 'SSL & Security';
  return 'Cloud Services';
}

function isValidAdminKey(candidate) {
  if (!config.billingAdminKey || typeof candidate !== 'string') return false;
  const a = Buffer.from(candidate.trim());
  const b = Buffer.from(config.billingAdminKey);
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isBillingAdminRequest(req, session) {
  if (session && session.role === 'admin') return true;
  const headerKey = req.headers['x-admin-key'];
  if (typeof headerKey === 'string' && isValidAdminKey(headerKey)) return true;
  return false;
}

function resolveBaseUrl(req) {
  if (config.appBaseUrl) {
    return config.appBaseUrl.replace(/\/+$/, '');
  }
  if (req) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.get('host') || `localhost:${config.port}`;
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  return `http://localhost:${config.port}`;
}

function buildPaymentUrl(bill, baseUrl) {
  const root = (baseUrl || resolveBaseUrl(null)).replace(/\/+$/, '');
  return `${root}/?payBill=${encodeURIComponent(bill.billId)}&token=${encodeURIComponent(bill.paymentToken)}`;
}

function verifyPaymentToken(bill, token) {
  if (!bill || !bill.paymentToken || typeof token !== 'string') return false;
  const a = Buffer.from(token.trim());
  const b = Buffer.from(bill.paymentToken);
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function refreshOverdueStatuses() {
  const today = todayIsoDate();
  let changed = false;
  for (const bill of state.bills) {
    if (bill.status !== 'Paid' && bill.dueDate && bill.dueDate < today && bill.status !== 'Overdue') {
      bill.status = 'Overdue';
      changed = true;
    }
  }
  if (changed) saveStore();
  return changed;
}

function buildUpiUri(bill) {
  if (!config.upiId || String(bill.currency || 'INR').toUpperCase() !== 'INR') return '';
  return `upi://pay?pa=${encodeURIComponent(config.upiId)}&pn=${encodeURIComponent(config.upiPayeeName)}&am=${Number(bill.balanceDue ?? bill.totalAmount).toFixed(2)}&cu=INR&tn=${encodeURIComponent(`Bill ${bill.billId}`)}`;
}

function sanitizeBill(bill, { includeToken = false, baseUrl = '' } = {}) {
  const out = {
    billId: bill.billId,
    clientUsername: bill.clientUsername || '',
    clientName: bill.clientName || '',
    email: bill.email,
    phone: bill.phone || '',
    serviceCategory: bill.serviceCategory || 'Cloud Services',
    description: bill.description,
    billingPeriod: bill.billingPeriod || '',
    currency: bill.currency,
    subtotal: bill.subtotal,
    taxRate: bill.taxRate,
    taxAmount: bill.taxAmount,
    totalAmount: bill.totalAmount,
    amountPaid: bill.amountPaid,
    balanceDue: bill.balanceDue,
    dueDate: bill.dueDate,
    lastPaidDate: bill.lastPaidDate || '',
    sourceInvoiceId: bill.sourceInvoiceId || '',
    nextBillId: bill.nextBillId || '',
    status: bill.status,
    issuer: bill.issuer || 'DP Web Hosting & Domains',
    reminderCount: bill.reminderCount || 0,
    lastReminderAt: bill.lastReminderAt || null,
    paymentMethod: bill.paymentMethod || '',
    paymentReference: bill.paymentReference || '',
    paidAt: bill.paidAt || null,
    createdAt: bill.createdAt,
    upiUri: bill.status !== 'Paid' ? buildUpiUri(bill) : '',
    upiId: bill.status !== 'Paid' ? config.upiId : ''
  };
  if (includeToken) {
    out.paymentToken = bill.paymentToken;
    if (baseUrl) {
      out.paymentUrl = buildPaymentUrl(bill, baseUrl);
    }
  }
  return out;
}

function recordEmailLog(entry) {
  state.emailLogs.unshift({
    id: 'MAIL-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    sentAt: new Date().toISOString(),
    ...entry
  });
  if (state.emailLogs.length > 300) {
    state.emailLogs.length = 300;
  }
  saveStore();
}

function createBill(input = {}) {
  const linked = input.clientUsername ? findClientByIdentifier(input.clientUsername) : null;
  const email = String(input.email || linked?.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) {
    throw new Error('A valid recipient email address is required.');
  }

  const description = String(input.description || '').trim().slice(0, 180);
  if (!description) {
    throw new Error('Bill description is required.');
  }

  const subtotal = roundMoney(input.subtotal ?? input.amount);
  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    throw new Error('Bill amount must be greater than zero.');
  }

  const rawCurrency = String(input.currency || 'INR').trim().toUpperCase();
  const currency = SUPPORTED_BILL_CURRENCIES.has(rawCurrency) ? rawCurrency : 'INR';
  const taxRate = Math.min(50, Math.max(0, Number(input.taxRate ?? (currency === 'INR' ? 18 : 0))));
  const taxAmount = roundMoney((subtotal * taxRate) / 100);
  const totalAmount = roundMoney(subtotal + taxAmount);

  const dueDateRaw = String(input.dueDate || '').trim();
  const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDateRaw) ? dueDateRaw : defaultDueDate();
  const status = dueDate < todayIsoDate() ? 'Overdue' : 'Pending';

  const ym = todayIsoDate().replace(/-/g, '').slice(0, 6);
  const billId = `BILL-${ym}-${crypto.randomInt(1000, 9999)}`;

  const bill = {
    billId,
    clientUsername: String(input.clientUsername || linked?.username || '').trim(),
    clientName: String(input.clientName || linked?.name || email.split('@')[0]).trim().slice(0, 100),
    email,
    phone: String(input.phone || linked?.phone || '').trim().slice(0, 30),
    serviceCategory: String(input.serviceCategory || 'Cloud Services').trim().slice(0, 40),
    description,
    billingPeriod: String(input.billingPeriod || '').trim().slice(0, 60),
    currency,
    subtotal,
    taxRate,
    taxAmount,
    totalAmount,
    amountPaid: 0,
    balanceDue: totalAmount,
    dueDate,
    lastPaidDate: String(input.lastPaidDate || '').trim(),
    sourceInvoiceId: String(input.sourceInvoiceId || '').trim(),
    nextBillId: '',
    status,
    issuer: String(input.issuer || 'DP Web Hosting & Domains').trim().slice(0, 100),
    paymentToken: crypto.randomBytes(24).toString('hex'),
    reminderCount: 0,
    lastReminderAt: null,
    paymentMethod: '',
    paymentReference: '',
    paidAt: null,
    createdAt: new Date().toISOString()
  };

  state.bills.unshift(bill);
  saveStore();
  return bill;
}

async function dispatchBillEmail({ bill, baseUrl, reminderType }) {
  refreshOverdueStatuses();
  const effectiveType = reminderType || (bill.status === 'Overdue' ? 'overdue' : 'initial');
  const paymentUrl = buildPaymentUrl(bill, baseUrl);

  try {
    const result = await sendBillingRequestEmail({
      bill,
      paymentUrl,
      reminderType: effectiveType,
      upiId: config.upiId,
      upiPayeeName: config.upiPayeeName
    });

    bill.reminderCount = (bill.reminderCount || 0) + 1;
    bill.lastReminderAt = new Date().toISOString();
    saveStore();

    const logEntry = {
      kind: 'bill-collection',
      billId: bill.billId,
      to: bill.email,
      subject: result.subject,
      reminderType: effectiveType,
      deliveredVia: result.deliveredVia,
      previewUrl: result.deliveredVia === 'preview' ? paymentUrl : ''
    };
    recordEmailLog(logEntry);

    return { ok: true, ...logEntry, paymentUrl };
  } catch (err) {
    recordEmailLog({
      kind: 'bill-collection',
      billId: bill.billId,
      to: bill.email,
      subject: `Failed notice for ${bill.billId}`,
      reminderType: effectiveType,
      deliveredVia: 'error',
      error: err.message
    });
    throw err;
  }
}

async function settleBill({ bill, paymentMethod, paymentReference }) {
  if (bill.status === 'Paid') {
    throw new Error('This bill has already been paid.');
  }

  const ref = String(paymentReference || '').trim().slice(0, 120);
  if (!ref) {
    throw new Error('Payment / UTR reference is required to verify settlement.');
  }

  bill.status = 'Paid';
  bill.amountPaid = bill.totalAmount;
  bill.balanceDue = 0;
  bill.paymentMethod = String(paymentMethod || 'UPI').trim().slice(0, 40);
  bill.paymentReference = ref;
  bill.paidAt = new Date().toISOString();

  // Automatically schedule the next recurring bill from the date of bill paid + billing period
  let nextBill = null;
  if (bill.billingPeriod) {
    const paidIso = bill.paidAt.slice(0, 10);
    const baseDate = bill.dueDate && bill.dueDate > paidIso ? bill.dueDate : paidIso;
    const nextDue = addDurationToDate(baseDate, bill.billingPeriod);
    const alreadyScheduled = state.bills.some(
      (b) =>
        b.billId !== bill.billId &&
        b.status !== 'Paid' &&
        b.email === bill.email &&
        b.description === bill.description &&
        b.dueDate === nextDue
    );
    if (!alreadyScheduled) {
      nextBill = createBill({
        clientUsername: bill.clientUsername,
        clientName: bill.clientName,
        email: bill.email,
        phone: bill.phone,
        serviceCategory: bill.serviceCategory,
        description: bill.description,
        billingPeriod: bill.billingPeriod,
        currency: bill.currency,
        subtotal: bill.subtotal,
        taxRate: bill.taxRate,
        dueDate: nextDue,
        lastPaidDate: paidIso,
        sourceInvoiceId: bill.billId,
        issuer: bill.issuer
      });
      bill.nextBillId = nextBill.billId;
    }
  }
  saveStore();

  let receiptResult = { deliveredVia: 'skipped', subject: '' };
  try {
    receiptResult = await sendPaymentReceiptEmail({ bill });
    recordEmailLog({
      kind: 'payment-receipt',
      billId: bill.billId,
      to: bill.email,
      subject: receiptResult.subject,
      reminderType: 'receipt',
      deliveredVia: receiptResult.deliveredVia,
      previewUrl: ''
    });
  } catch (err) {
    recordEmailLog({
      kind: 'payment-receipt',
      billId: bill.billId,
      to: bill.email,
      subject: `Receipt failed for ${bill.billId}`,
      reminderType: 'receipt',
      deliveredVia: 'error',
      error: err.message
    });
  }

  return { bill, nextBill, receiptResult };
}

async function collectDueBills({ baseUrl, forceAll = false } = {}) {
  refreshOverdueStatuses();
  const now = Date.now();
  const threeDaysAhead = new Date(now + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const candidates = state.bills.filter((b) => {
    if (b.status === 'Paid') return false;
    if (forceAll) return true;
    const isDueSoonOrOverdue = !b.dueDate || b.dueDate <= threeDaysAhead;
    const lastSentMs = b.lastReminderAt ? new Date(b.lastReminderAt).getTime() : 0;
    const cooledDown = !lastSentMs || now - lastSentMs >= AUTO_REMINDER_COOLDOWN_MS;
    return isDueSoonOrOverdue && cooledDown;
  });

  const results = [];
  for (const bill of candidates) {
    try {
      const reminderType = bill.status === 'Overdue' ? 'overdue' : 'reminder';
      const dispatch = await dispatchBillEmail({ bill, baseUrl, reminderType });
      results.push({ billId: bill.billId, email: bill.email, ok: true, deliveredVia: dispatch.deliveredVia });
    } catch (err) {
      results.push({ billId: bill.billId, email: bill.email, ok: false, error: err.message });
    }
  }

  return {
    scanned: state.bills.filter((b) => b.status !== 'Paid').length,
    dispatched: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results
  };
}

function getUserBills(email, username) {
  refreshOverdueStatuses();
  const emailLow = String(email || '').trim().toLowerCase();
  const userLow = String(username || '').trim().toLowerCase();
  return state.bills.filter(
    (b) =>
      (emailLow && b.email.toLowerCase() === emailLow) ||
      (userLow && b.clientUsername && b.clientUsername.toLowerCase() === userLow)
  );
}

function getBillingSummary() {
  refreshOverdueStatuses();
  const totals = {
    totalBills: state.bills.length,
    pendingCount: 0,
    overdueCount: 0,
    paidCount: 0,
    outstandingByCurrency: {},
    collectedByCurrency: {}
  };

  for (const b of state.bills) {
    const cur = b.currency || 'INR';
    if (b.status === 'Paid') {
      totals.paidCount += 1;
      totals.collectedByCurrency[cur] = roundMoney((totals.collectedByCurrency[cur] || 0) + Number(b.amountPaid || b.totalAmount || 0));
    } else {
      if (b.status === 'Overdue') totals.overdueCount += 1;
      else totals.pendingCount += 1;
      totals.outstandingByCurrency[cur] = roundMoney((totals.outstandingByCurrency[cur] || 0) + Number(b.balanceDue ?? b.totalAmount ?? 0));
    }
  }
  return totals;
}

function normalizeServiceKey(desc) {
  return String(desc || '')
    .toLowerCase()
    .replace(/development server/g, 'developer server')
    .trim();
}

function ensureSeededBills() {
  const client = findClientByIdentifier('hrmasalas2406');
  if (!client || !Array.isArray(client.invoices)) return false;

  const beforeCount = state.bills.length;
  let changed = 0;

  // 1. Remove old generic placeholder bills if unpaid
  const legacyPlaceholderDescs = new Set([
    'domain renewal & whois privacy — hrmasalas.in',
    'cloud server + managed database (nvme 4 vcpu)',
    'search engine optimisation (google & local seo)'
  ]);
  state.bills = state.bills.filter((b) => {
    if (b.status === 'Paid') return true;
    return !legacyPlaceholderDescs.has(String(b.description || '').toLowerCase().trim());
  });

  // 2. Compute latest paid invoice per distinct service
  const latestByService = new Map();
  for (const inv of client.invoices) {
    const normKey = normalizeServiceKey(inv.description);
    const paidIso = parseFlexibleDate(inv.paidDate || inv.date);
    if (!paidIso) continue;
    const prev = latestByService.get(normKey);
    if (!prev || paidIso > prev.paidIso) {
      latestByService.set(normKey, { inv, paidIso });
    }
  }

  // 3. Remove any superseded unpaid bills for the same service (e.g. older due dates)
  for (const [normKey, { inv, paidIso }] of latestByService.entries()) {
    const expectedDue = addDurationToDate(paidIso, inv.duration || '1 month');
    state.bills = state.bills.filter((b) => {
      if (b.status === 'Paid') return true;
      if (b.email !== client.email) return true;
      if (normalizeServiceKey(b.description) !== normKey) return true;
      return b.dueDate === expectedDue;
    });
  }

  // 4. Deduplicate unpaid bills by (email + normKey + dueDate), keeping the cleanest 1
  const seenUnpaid = new Map();
  const deduped = [];
  for (const b of state.bills) {
    if (b.status === 'Paid') {
      deduped.push(b);
      continue;
    }
    const key = `${String(b.email || '').toLowerCase()}::${normalizeServiceKey(b.description)}::${b.dueDate || ''}`;
    const existing = seenUnpaid.get(key);
    if (!existing) {
      seenUnpaid.set(key, b);
      deduped.push(b);
    } else {
      // Prefer keeping the entry that has specific category or lastPaidDate
      if (
        (existing.serviceCategory === 'Cloud Services' && b.serviceCategory && b.serviceCategory !== 'Cloud Services') ||
        (!existing.lastPaidDate && b.lastPaidDate)
      ) {
        const idx = deduped.indexOf(existing);
        if (idx !== -1) deduped[idx] = b;
        seenUnpaid.set(key, b);
      }
      changed += 1;
    }
  }
  state.bills = deduped;

  // 5. Ensure each latest service has exactly 1 bill (enrich in-place if already present)
  for (const [normKey, { inv, paidIso }] of latestByService.entries()) {
    const nextDue = addDurationToDate(paidIso, inv.duration || '1 month');
    const existing = state.bills.find(
      (b) =>
        b.email === client.email &&
        normalizeServiceKey(b.description) === normKey &&
        b.dueDate === nextDue
    );

    if (existing) {
      const targetCat = inferCategoryFromDescription(inv.description);
      if (existing.serviceCategory !== targetCat || existing.lastPaidDate !== paidIso || existing.sourceInvoiceId !== inv.invoiceId) {
        existing.serviceCategory = targetCat;
        existing.lastPaidDate = paidIso;
        existing.sourceInvoiceId = inv.invoiceId;
        changed += 1;
      }
      continue;
    }

    createBill({
      clientUsername: client.username,
      clientName: client.name,
      email: client.email,
      phone: client.phone,
      serviceCategory: inferCategoryFromDescription(inv.description),
      description: inv.description,
      billingPeriod: inv.duration || '1 month',
      currency: 'INR',
      subtotal: inv.taxableINR,
      taxRate: 18,
      dueDate: nextDue,
      lastPaidDate: paidIso,
      sourceInvoiceId: inv.invoiceId,
      issuer: inv.issuer || 'DP Web Hosting & Domains'
    });
    changed += 1;
  }

  if (changed > 0 || state.bills.length !== beforeCount) {
    saveStore();
    return true;
  }
  return false;
}

function startAutoBillReminderLoop() {
  if (!config.autoBillReminders) return;
  setInterval(async () => {
    try {
      refreshOverdueStatuses();
      if (getConfiguredProvider() === 'preview') return;
      const summary = await collectDueBills({ baseUrl: resolveBaseUrl(null), forceAll: false });
      if (summary.dispatched > 0) {
        console.log(`[billing:auto] Dispatched ${summary.dispatched} due/overdue collection email(s).`);
      }
    } catch (err) {
      console.warn('[billing:auto] Reminder cycle warning:', err.message);
    }
  }, config.billReminderIntervalMs).unref();
}

module.exports = {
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
};
