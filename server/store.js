const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

const state = {
  users: {},       // email -> { email, name, createdAt, lastLoginAt }
  orders: [],      // [{ orderId, email, firstName, lastName, datacenter, paymentMethod, items, totals, status, createdAt }]
  subscribers: [], // [{ email, subscribedAt }]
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
      if (Array.isArray(raw.subscribers)) state.subscribers = raw.subscribers;
    }
  } catch (err) {
    console.warn('[store] Could not load persisted store, starting fresh in memory:', err.message);
  }
}

function saveStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload = {
      users: state.users,
      orders: state.orders.slice(-500),
      subscribers: state.subscribers.slice(-1000)
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    // On read-only or restricted ephemeral filesystems, keep running in-memory safely
    console.warn('[store] Could not persist store to disk:', err.message);
  }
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
  saveStore
};
