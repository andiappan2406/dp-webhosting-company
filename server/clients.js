const crypto = require('node:crypto');
const config = require('./config');
const { verifyPassword } = require('./auth');

const DEFAULT_ADMIN = {
  username: 'dpadmin',
  email: 'admin@dpweb.in',
  name: 'DPWeb Executive Admin',
  // Salted scrypt hash for seeded admin credential (plaintext never stored in source)
  passwordHash:
    '7beb01d2c0eb5f34cf836ab99549d824:993869c375eba98cb0741eb64fd46112f653bd23e582a193b046e0db540e6dc1d452c3707c6095b4b055c03f18ea00083ff1fa0fb3c115aa3606d7537cfd07e0',
  role: 'admin'
};

function verifyAdminCredentials(identifier, password) {
  const cleanId = String(identifier || '').trim().toLowerCase();
  const pwd = String(password || '');
  if (!cleanId || !pwd) return null;

  const expectedUsername = String(config.adminUsername || DEFAULT_ADMIN.username).trim().toLowerCase();
  const expectedEmail = String(config.adminEmail || DEFAULT_ADMIN.email).trim().toLowerCase();
  const idMatches = cleanId === expectedUsername || cleanId === expectedEmail;
  if (!idMatches) return null;

  if (config.adminPassword) {
    const a = Buffer.from(pwd);
    const b = Buffer.from(config.adminPassword);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return {
        username: expectedUsername,
        email: expectedEmail,
        name: DEFAULT_ADMIN.name,
        role: 'admin'
      };
    }
    return null;
  }

  const hashToCheck = config.adminPasswordHash || DEFAULT_ADMIN.passwordHash;
  if (verifyPassword(pwd, hashToCheck)) {
    return {
      username: expectedUsername,
      email: expectedEmail,
      name: DEFAULT_ADMIN.name,
      role: 'admin'
    };
  }
  return null;
}

const SEEDED_CLIENTS = [
  {
    username: 'hrmasalas2406',
    name: 'Karuppiah Vijay (HR Masalas)',
    email: 'karuppiah15.k@gmail.com',
    phone: '+91 8300022145',
    address: '531/4-3, Iddithangi Street, Sivaganga, Tamil Nadu - 630212',
    // Salted scrypt hash (plaintext never stored in source)
    passwordHash:
      '795ee8ec4bc03b5c72ec98e018df1fb5:5af7b5a2c2d23f0dce4e57446bcb5eca07ee974d44b378dec45e22dd4e4c038634acd123864e8ac2643083d7c0cb2b2cad5a499f9bd138b0c6597d3bebd3c35a',
    role: 'client',
    domains: [
      {
        domain: 'hrmasalas.in',
        status: 'Active',
        registeredAt: '2026-06-26',
        expiresAt: '2027-06-26',
        duration: '1 Year',
        whoisPrivacy: true,
        registrarLock: true,
        nameservers: ['ns1.dphost.com', 'ns2.dphost.com'],
        invoiceRef: 'INV26062605234',
        notes: 'Billed via Foreview Technologies Pvt Ltd'
      }
    ],
    invoices: [
      {
        invoiceId: 'INV29112605302',
        date: 'Nov 29, 2026',
        description: 'Professional server + database',
        duration: '1 Year',
        taxableINR: 32016.95,
        taxINR: 5763.05,
        totalINR: 37780.0,
        paymentMethod: 'Mobile Payment By UPI',
        paidDate: 'Nov 29, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      },
      {
        invoiceId: 'INV29112605301',
        date: 'Nov 29, 2026',
        description: 'Domain : hrmasalas.in',
        duration: '1 Year',
        taxableINR: 6000.0,
        taxINR: 1080.0,
        totalINR: 7080.0,
        paymentMethod: 'Mobile Payment By UPI',
        paidDate: 'Nov 29, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      },
      {
        invoiceId: 'INV26062605234',
        date: 'Jun 26, 2026',
        description: 'Domain : hrmasalas.in',
        duration: '1 Year',
        taxableINR: 6000.0,
        taxINR: 1080.0,
        totalINR: 7080.0,
        paymentMethod: 'Mobile Payment By UPI',
        paidDate: '26 Jun, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      },
      {
        invoiceId: 'INV21042605171',
        date: 'Apr 21, 2026',
        description: 'Professional server + database',
        duration: '6 months',
        taxableINR: 16008.47,
        taxINR: 2881.53,
        totalINR: 18890.0,
        paymentMethod: 'Mobile Payment App',
        paidDate: 'Apr 21, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      },
      {
        invoiceId: 'INV19042605108',
        date: 'Apr 19, 2026',
        description: 'Development Server + Database',
        duration: '1 month',
        taxableINR: 4890.0,
        taxINR: 880.2,
        totalINR: 5771.2,
        paymentMethod: 'Mobile Payment By UPI',
        paidDate: 'Apr 19, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      },
      {
        invoiceId: 'INV12065605004',
        date: 'Apr 12, 2026',
        description: 'Search Engine Optimisation (Google)',
        duration: '1 Year',
        taxableINR: 4000.0,
        taxINR: 720.0,
        totalINR: 4720.0,
        paymentMethod: 'Mobile Payment By UPI',
        paidDate: '12 Apr, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      },
      {
        invoiceId: 'INV07042605095',
        date: 'Apr 7, 2026',
        description: 'Developer server + database',
        duration: '1 month',
        taxableINR: 4237.29,
        taxINR: 762.71,
        totalINR: 5000.0,
        paymentMethod: 'Mobile Payment App',
        paidDate: 'Oct 13, 2026',
        balanceDueINR: 0,
        status: 'Paid',
        issuer: 'Foreview Technologies Pvt Ltd'
      }
    ]
  }
];

function getAllClients() {
  const extraRaw = process.env.CLIENT_CREDENTIALS_JSON;
  if (!extraRaw) return SEEDED_CLIENTS;
  try {
    const parsed = JSON.parse(extraRaw);
    if (Array.isArray(parsed)) {
      return [...SEEDED_CLIENTS, ...parsed];
    }
  } catch {
    // Ignore malformed optional env JSON
  }
  return SEEDED_CLIENTS;
}

function findClientByIdentifier(identifier) {
  const clean = String(identifier || '').trim().toLowerCase();
  if (!clean) return null;
  return (
    getAllClients().find(
      (c) =>
        c.username.toLowerCase() === clean ||
        (c.email && c.email.toLowerCase() === clean)
    ) || null
  );
}

function getClientDomains(identifier) {
  const client = findClientByIdentifier(identifier);
  return client && Array.isArray(client.domains) ? client.domains : [];
}

function getClientInvoices(identifier) {
  const client = findClientByIdentifier(identifier);
  return client && Array.isArray(client.invoices) ? client.invoices : [];
}

function getClientDirectory() {
  return getAllClients().map((c) => {
    const invoices = Array.isArray(c.invoices) ? c.invoices : [];
    const totalInvoicedINR = invoices.reduce((sum, inv) => sum + Number(inv.totalINR || 0), 0);
    return {
      username: c.username,
      name: c.name,
      email: c.email,
      phone: c.phone || '',
      address: c.address || '',
      domains: (c.domains || []).map((d) => ({
        domain: d.domain,
        status: d.status,
        expiresAt: d.expiresAt
      })),
      invoiceCount: invoices.length,
      totalInvoicedINR,
      invoices
    };
  });
}

module.exports = {
  verifyAdminCredentials,
  findClientByIdentifier,
  getClientDomains,
  getClientInvoices,
  getClientDirectory
};
