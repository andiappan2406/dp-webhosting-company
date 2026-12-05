const crypto = require('node:crypto');
const path = require('node:path');

// Load .env manually if present (zero extra dependency)
const fs = require('node:fs');
const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const config = {
  port: parseInt(process.env.PORT || '10000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  authSecret: process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex'),
  authSecretEphemeral: !process.env.AUTH_SECRET,
  corsOrigin: process.env.CORS_ORIGIN || '*',

  mailFrom: process.env.MAIL_FROM || 'DP Host Concierge <onboarding@resend.dev>',
  resendApiKey: process.env.RESEND_API_KEY || '',
  brevoApiKey: process.env.BREVO_API_KEY || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',

  // Allow returning preview OTP when no external mail provider is configured
  allowDevOtpPreview: process.env.ALLOW_DEV_OTP_PREVIEW !== 'false',

  // Render free-plan keep-alive settings
  keepAliveUrl: process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || '',
  keepAliveIntervalMs: Math.max(
    60 * 1000,
    parseInt(process.env.KEEP_ALIVE_INTERVAL_MS || String(10 * 60 * 1000), 10)
  ),
  disableSelfPing: process.env.DISABLE_SELF_PING === 'true',

  otpTtlMs: 10 * 60 * 1000,       // 10 minutes
  otpCooldownMs: 45 * 1000,       // 45 seconds between resends
  otpMaxAttempts: 5,
  sessionTtlMs: 7 * 24 * 60 * 60 * 1000 // 7 days
};

module.exports = config;
