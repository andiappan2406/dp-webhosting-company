const crypto = require('node:crypto');
const path = require('node:path');

// Load .env.local then .env manually if present (zero extra dependency)
const fs = require('node:fs');
for (const filename of ['.env.local', '.env']) {
  const envPath = path.resolve(__dirname, '..', filename);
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
}

const config = {
  maintenanceMode: process.env.MAINTENANCE_MODE === 'true',
  port: parseInt(process.env.PORT || '10000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  authSecret: process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex'),
  authSecretEphemeral: !process.env.AUTH_SECRET,
  corsOrigin: process.env.CORS_ORIGIN || '*',

  mailFrom: process.env.MAIL_FROM || 'DP Host Concierge <onboarding@resend.dev>',
  mailjetApiKey: process.env.MAILJET_API_KEY || '',
  mailjetSecretKey: process.env.MAILJET_SECRET_KEY || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  brevoApiKey: process.env.BREVO_API_KEY || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',

  // Billing collection & dedicated admin portal controls
  adminUsername: process.env.ADMIN_USERNAME || 'dpadmin',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@dpweb.in').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminPasswordHash: process.env.ADMIN_PASSWORD_HASH || '',
  billingAdminKey: process.env.BILLING_ADMIN_KEY || '',
  billingAdminEmails: (process.env.BILLING_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  appBaseUrl: process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || '',
  upiId: process.env.BILLING_UPI_ID || '',
  upiPayeeName: process.env.BILLING_UPI_PAYEE || 'DP Web Hosting',
  autoBillReminders: process.env.AUTO_BILL_REMINDERS !== 'false',
  billReminderIntervalMs: Math.max(
    15 * 60 * 1000,
    parseInt(process.env.BILL_REMINDER_INTERVAL_MS || String(6 * 60 * 60 * 1000), 10)
  ),

  // Convex cloud database persistence
  convexUrl: process.env.CONVEX_URL || 'https://gallant-bulldog-825.ap-southeast-2.convex.cloud',
  convexSiteUrl: process.env.CONVEX_SITE_URL || 'https://gallant-bulldog-825.ap-southeast-2.convex.site',
  convexSyncSecret: process.env.CONVEX_SYNC_SECRET || '',
  disableConvex: process.env.DISABLE_CONVEX === 'true',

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
