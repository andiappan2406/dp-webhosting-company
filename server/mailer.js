const nodemailer = require('nodemailer');
const config = require('./config');

function getConfiguredProvider() {
  if (config.resendApiKey) return 'resend';
  if (config.brevoApiKey) return 'brevo';
  if (config.smtpHost && config.smtpUser && config.smtpPass) return 'smtp';
  return 'preview';
}

function buildOtpEmailHtml({ code, email, name }) {
  const greeting = name ? `Hello ${escapeHtml(name)},` : 'Hello,';
  return `
  <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;background:#f8f9fb;padding:32px 16px;color:#111827;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;box-shadow:0 10px 25px rgba(17,24,39,0.06);">
      <div style="background:linear-gradient(135deg,#0f3d2e,#071e16);padding:22px 28px;color:#ffffff;">
        <div style="font-size:18px;font-weight:800;letter-spacing:-0.02em;">dp<span style="color:#f3c44d;">web</span></div>
        <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#f3c44d;margin-top:2px;">Private Cloud &amp; Executive Domains</div>
      </div>
      <div style="padding:28px;">
        <p style="margin:0 0 12px;font-size:15px;color:#374151;">${greeting}</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#4b5563;">
          Use the one-time verification code below to sign in to the <strong>dpweb Executive Client Portal</strong> for <strong>${escapeHtml(email)}</strong>:
        </p>
        <div style="background:#fef9eb;border:1px solid #ebd089;border-radius:12px;padding:18px;text-align:center;margin-bottom:20px;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;color:#08241a;margin-bottom:6px;">One-Time Sign-In Code</div>
          <div style="font-family:'JetBrains Mono',monospace;font-size:34px;font-weight:800;letter-spacing:8px;color:#111827;">${escapeHtml(code)}</div>
        </div>
        <p style="margin:0;font-size:13px;color:#6b7280;line-height:1.5;">
          This code expires in <strong>10 minutes</strong>. If you did not request this sign-in, you can safely ignore this email.
        </p>
      </div>
      <div style="background:#f9fafb;border-top:1px solid #e5e7eb;padding:14px 28px;font-size:12px;color:#6b7280;">
        DP Web Hosting &amp; Domain Registrar Company • 99.999% Enterprise SLA
      </div>
    </div>
  </div>`;
}

function buildOrderEmailHtml({ order }) {
  const itemRows = (order.items || [])
    .map(
      (it) =>
        `<tr><td style="padding:8px 0;border-bottom:1px solid #f3f4f6;font-size:14px;color:#111827;">${escapeHtml(it.name)} <span style="color:#6b7280;font-size:12px;">(${escapeHtml(it.billing || '')})</span></td><td style="padding:8px 0;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:700;">$${Number(it.basePriceUSD || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>`
    )
    .join('');

  return `
  <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;background:#f8f9fb;padding:32px 16px;color:#111827;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;">
      <div style="background:linear-gradient(135deg,#0f3d2e,#071e16);padding:22px 28px;color:#ffffff;">
        <div style="font-size:18px;font-weight:800;">Infrastructure Provisioned • #${escapeHtml(order.orderId)}</div>
        <div style="font-size:12px;color:#f3c44d;margin-top:4px;">dpweb Private Cloud &amp; Executive Domains</div>
      </div>
      <div style="padding:28px;">
        <p style="margin:0 0 16px;font-size:15px;color:#374151;">
          Your services are active in region <strong>${escapeHtml(order.datacenter || 'us-east')}</strong> with global nameservers <code>ns1.dphost.com</code> / <code>ns2.dphost.com</code>.
        </p>
        <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">${itemRows}</table>
        <div style="display:flex;justify-content:space-between;font-size:16px;font-weight:800;color:#0f3d2e;padding-top:8px;">
          <span>Total Settled (USD):</span>
          <span>$${Number(order.totals?.totalUSD || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        </div>
      </div>
    </div>
  </div>`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendViaResend({ to, subject, html, text }) {
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: config.mailFrom,
      to: [to],
      subject,
      html,
      text
    })
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Resend API error (${resp.status}): ${body}`);
  }
  return resp.json();
}

async function sendViaBrevo({ to, subject, html, text }) {
  const fromMatch = config.mailFrom.match(/^(.*)<([^>]+)>$/);
  const sender = fromMatch
    ? { name: fromMatch[1].trim(), email: fromMatch[2].trim() }
    : { name: 'DP Host Concierge', email: config.mailFrom };

  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.brevoApiKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      sender,
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text
    })
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Brevo API error (${resp.status}): ${body}`);
  }
  return resp.json();
}

async function sendViaSmtp({ to, subject, html, text }) {
  const transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass
    }
  });
  return transporter.sendMail({
    from: config.mailFrom,
    to,
    subject,
    html,
    text
  });
}

async function sendMail({ to, subject, html, text }) {
  const provider = getConfiguredProvider();

  if (provider === 'resend') {
    await sendViaResend({ to, subject, html, text });
    return { deliveredVia: 'resend' };
  }
  if (provider === 'brevo') {
    await sendViaBrevo({ to, subject, html, text });
    return { deliveredVia: 'brevo' };
  }
  if (provider === 'smtp') {
    await sendViaSmtp({ to, subject, html, text });
    return { deliveredVia: 'smtp' };
  }

  return { deliveredVia: 'preview' };
}

async function sendOtpEmail({ email, code, name }) {
  const subject = `${code} is your DP Host Client Portal verification code`;
  const text = `Your DP Host verification code is ${code}. It expires in 10 minutes.`;
  const html = buildOtpEmailHtml({ code, email, name });

  const result = await sendMail({ to: email, subject, html, text });
  if (result.deliveredVia === 'preview') {
    console.log(`[mailer:preview] OTP for ${email}: ${code} (Configure RESEND_API_KEY, BREVO_API_KEY, or SMTP_* for live email delivery)`);
  }
  return result;
}

async function sendOrderConfirmationEmail({ order }) {
  if (!order?.email) return { deliveredVia: 'skipped' };
  const provider = getConfiguredProvider();
  if (provider === 'preview') return { deliveredVia: 'preview' };

  const subject = `DP Host Provisioning Confirmed (#${order.orderId})`;
  const text = `Your DP Host order #${order.orderId} is active in region ${order.datacenter}.`;
  const html = buildOrderEmailHtml({ order });
  return sendMail({ to: order.email, subject, html, text });
}

module.exports = {
  getConfiguredProvider,
  sendOtpEmail,
  sendOrderConfirmationEmail
};
