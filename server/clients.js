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

module.exports = {
  findClientByIdentifier,
  getClientDomains,
  getClientInvoices
};
