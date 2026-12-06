const crypto = require('node:crypto');
const config = require('./config');

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function hashOtp(email, code) {
  return crypto
    .createHmac('sha256', config.authSecret)
    .update(`${email.toLowerCase()}:${String(code).trim()}`)
    .digest('hex');
}

function generateSixDigitOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const expected = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(password, salt, 64);
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

function createSessionToken({ email, username, name, role, scope }) {
  const subject = email || username;
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: subject,
      username: username || '',
      email: email || '',
      role: role || 'client',
      scope: scope || 'client',
      name: name || username || (email ? email.split('@')[0] : 'Client'),
      iat: Date.now(),
      exp: Date.now() + config.sessionTtlMs
    })
  );
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', config.authSecret).update(`${header}.${payload}`).digest()
  );
  return `${header}.${payload}.${sig}`;
}

function createAdminSessionToken({ username, email, name }) {
  return createSessionToken({
    username: username || 'dpadmin',
    email: email || 'admin@dpweb.in',
    name: name || 'DPWeb Executive Admin',
    role: 'admin',
    scope: 'admin'
  });
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [header, payload, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', config.authSecret).update(`${header}.${payload}`).digest()
  );

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const decoded = JSON.parse(base64UrlDecode(payload));
    if (!decoded.exp || decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function extractRequestUser(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = verifySessionToken(token);
    if (user) return user;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (cookies.dp_session) {
    return verifySessionToken(cookies.dp_session);
  }
  return null;
}

function extractAdminRequestUser(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = verifySessionToken(token);
    if (user && user.role === 'admin') return user;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (cookies.dp_admin_session) {
    const admin = verifySessionToken(cookies.dp_admin_session);
    if (admin && admin.role === 'admin') return admin;
  }
  return null;
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) && email.length <= 254;
}

module.exports = {
  hashOtp,
  generateSixDigitOtp,
  hashPassword,
  verifyPassword,
  createSessionToken,
  createAdminSessionToken,
  verifySessionToken,
  extractRequestUser,
  extractAdminRequestUser,
  isValidEmail
};
