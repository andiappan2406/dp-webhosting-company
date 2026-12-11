const nodemailer = require('nodemailer');
const config = require('./config');

function getConfiguredProvider() {
  if (config.mailjetApiKey && config.mailjetSecretKey) return 'mailjet';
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

async function sendViaMailjet({ to, subject, html, text }) {
  const fromMatch = config.mailFrom.match(/^(.*)<([^>]+)>$/);
  const fromEmail = fromMatch ? fromMatch[2].trim() : config.mailFrom.trim();
  const fromName = fromMatch ? fromMatch[1].trim() : 'DP Host Concierge';
  const auth = Buffer.from(`${config.mailjetApiKey}:${config.mailjetSecretKey}`).toString('base64');

  const resp = await fetch('https://api.mailjet.com/v3.1/send', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      Messages: [
        {
          From: { Email: fromEmail, Name: fromName },
          To: [{ Email: to }],
          Subject: subject,
          TextPart: text,
          HTMLPart: html
        }
      ]
    })
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Mailjet API error (${resp.status}): ${body}`);
  }
  return resp.json();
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

  if (provider === 'mailjet') {
    await sendViaMailjet({ to, subject, html, text });
    return { deliveredVia: 'mailjet' };
  }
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

function formatMoney(amount, currency = 'INR') {
  const cur = String(currency || 'INR').toUpperCase();
  const num = Number(amount || 0);
  const locale = cur === 'INR' ? 'en-IN' : 'en-US';
  const zeroDec = cur === 'JPY' || cur === 'KRW';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: cur,
      minimumFractionDigits: zeroDec ? 0 : 2,
      maximumFractionDigits: zeroDec ? 0 : 2
    }).format(num);
  } catch {
    return `${cur} ${num.toFixed(2)}`;
  }
}

function buildBillingEmailHtml({ bill, paymentUrl, reminderType = 'initial', upiId = '', upiPayeeName = 'DP Web Hosting' }) {
  const isOverdue = reminderType === 'overdue' || bill.status === 'Overdue';
  const isReminder = reminderType === 'reminder';
  const badgeText = isOverdue
    ? 'Overdue Collection Notice'
    : isReminder
      ? 'Payment Reminder'
      : 'Invoice & Payment Request';
  const badgeBg = isOverdue ? '#fee2e2' : '#fef3c7';
  const badgeColor = isOverdue ? '#991b1b' : '#92400e';
  const amountDueStr = formatMoney(bill.balanceDue ?? bill.totalAmount, bill.currency);
  const subtotalStr = formatMoney(bill.subtotal, bill.currency);
  const taxStr = formatMoney(bill.taxAmount, bill.currency);
  const totalStr = formatMoney(bill.totalAmount, bill.currency);

  const upiUri =
    upiId && String(bill.currency || 'INR').toUpperCase() === 'INR'
      ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(upiPayeeName)}&am=${Number(bill.balanceDue ?? bill.totalAmount).toFixed(2)}&cu=INR&tn=${encodeURIComponent(`Bill ${bill.billId}`)}`
      : '';

  return `
  <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;background:#f8f6f0;padding:32px 16px;color:#111827;">
    <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;box-shadow:0 12px 28px rgba(15,61,46,0.08);">
      <div style="background:linear-gradient(135deg,#0f3d2e,#071e16);padding:24px 28px;color:#ffffff;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <div style="font-size:20px;font-weight:800;letter-spacing:-0.02em;">dp<span style="color:#f3c44d;">web</span></div>
          <span style="background:${badgeBg};color:${badgeColor};padding:4px 10px;border-radius:999px;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;">${escapeHtml(badgeText)}</span>
        </div>
        <div style="font-size:12px;color:#ebd089;margin-top:6px;">Billing &amp; Accounts Receivable • ${escapeHtml(bill.billId)}</div>
      </div>

      <div style="padding:28px;">
        <p style="margin:0 0 10px;font-size:15px;color:#1f2937;">Hello <strong>${escapeHtml(bill.clientName || bill.email)}</strong>,</p>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4b5563;">
          ${isOverdue
            ? `This is an urgent notice that payment for <strong>${escapeHtml(bill.description)}</strong> is past due (${escapeHtml(bill.dueDate)}). Please complete settlement promptly to keep services uninterrupted.`
            : `Please review your billing statement below and complete settlement by <strong>${escapeHtml(bill.dueDate)}</strong>.`}
        </p>

        <div style="background:#fef9eb;border:1px solid #ebd089;border-radius:12px;padding:18px;text-align:center;margin-bottom:20px;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;color:#08241a;">Amount Due</div>
          <div style="font-size:32px;font-weight:800;color:#0f3d2e;margin-top:4px;">${escapeHtml(amountDueStr)}</div>
          <div style="font-size:12px;color:#6b7280;margin-top:4px;">Due Date: <strong>${escapeHtml(bill.dueDate)}</strong> • Status: <strong>${escapeHtml(bill.status)}</strong></div>
        </div>

        <table style="width:100%;border-collapse:collapse;margin-bottom:22px;font-size:14px;">
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;">Description</td>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:700;color:#111827;">${escapeHtml(bill.description)}</td>
          </tr>
          ${bill.billingPeriod ? `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;">Billing Period</td>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;text-align:right;color:#111827;">${escapeHtml(bill.billingPeriod)}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;">Subtotal</td>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;text-align:right;color:#111827;">${escapeHtml(subtotalStr)}</td>
          </tr>
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;">Tax / GST (${Number(bill.taxRate || 0)}%)</td>
            <td style="padding:8px 0;border-bottom:1px solid #f3f4f6;text-align:right;color:#111827;">${escapeHtml(taxStr)}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;font-weight:800;color:#0f3d2e;">Total Payable</td>
            <td style="padding:10px 0;text-align:right;font-weight:800;color:#0f3d2e;">${escapeHtml(totalStr)}</td>
          </tr>
        </table>

        <div style="text-align:center;margin-bottom:20px;">
          <a href="${escapeHtml(paymentUrl)}" style="display:inline-block;background:linear-gradient(135deg,#f3c44d,#d9a326);color:#08241a;text-decoration:none;font-weight:800;font-size:15px;padding:14px 28px;border-radius:10px;box-shadow:0 6px 16px rgba(217,163,38,0.28);">
            Pay ${escapeHtml(amountDueStr)} Now &rarr;
          </a>
        </div>

        ${upiUri ? `
        <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;font-size:13px;color:#374151;margin-bottom:16px;">
          <strong>Instant UPI Settlement:</strong> Pay to UPI ID <code style="font-weight:700;">${escapeHtml(upiId)}</code> with remark <code>${escapeHtml(bill.billId)}</code>, then submit your UTR on the payment link above.
        </div>` : ''}

        <p style="margin:0;font-size:12px;color:#6b7280;line-height:1.5;word-break:break-all;">
          Direct payment link: <a href="${escapeHtml(paymentUrl)}" style="color:#0f3d2e;">${escapeHtml(paymentUrl)}</a>
        </p>
      </div>

      <div style="background:#f9fafb;border-top:1px solid #e5e7eb;padding:14px 28px;font-size:12px;color:#6b7280;">
        ${escapeHtml(bill.issuer || 'DP Web Hosting & Domain Registrar Company')} • Automated Billing Desk
      </div>
    </div>
  </div>`;
}

function buildPaymentReceiptEmailHtml({ bill }) {
  const paidStr = formatMoney(bill.amountPaid || bill.totalAmount, bill.currency);
  return `
  <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;background:#f8f6f0;padding:32px 16px;color:#111827;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;">
      <div style="background:linear-gradient(135deg,#0f3d2e,#071e16);padding:22px 28px;color:#ffffff;">
        <div style="font-size:18px;font-weight:800;">Payment Receipt • ${escapeHtml(bill.billId)}</div>
        <div style="font-size:12px;color:#34d399;margin-top:4px;">✓ Payment Received &amp; Confirmed</div>
      </div>
      <div style="padding:28px;">
        <p style="margin:0 0 14px;font-size:15px;color:#374151;">
          Thank you, <strong>${escapeHtml(bill.clientName || bill.email)}</strong>. We have received your payment for <strong>${escapeHtml(bill.description)}</strong>.
        </p>
        <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:16px;margin-bottom:18px;">
          <div style="font-size:12px;color:#065f46;font-weight:700;text-transform:uppercase;">Amount Settled</div>
          <div style="font-size:28px;font-weight:800;color:#065f46;margin-top:2px;">${escapeHtml(paidStr)}</div>
          <div style="font-size:12px;color:#047857;margin-top:4px;">Balance Due: 0.00 • Method: ${escapeHtml(bill.paymentMethod || 'Online')} • Ref: ${escapeHtml(bill.paymentReference || 'Recorded')}</div>
        </div>
        <div style="font-size:12px;color:#6b7280;">
          Settled At: ${escapeHtml(bill.paidAt || new Date().toISOString())}
        </div>
      </div>
    </div>
  </div>`;
}

function buildInvoiceCopyEmailHtml({ invoice, email, name }) {
  const totalStr = formatMoney(invoice.totalINR || invoice.totalAmount || 0, invoice.currency || 'INR');
  const taxableStr = formatMoney(invoice.taxableINR ?? invoice.subtotal ?? 0, invoice.currency || 'INR');
  const taxStr = formatMoney(invoice.taxINR ?? invoice.taxAmount ?? 0, invoice.currency || 'INR');
  return `
  <div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;background:#f8f6f0;padding:32px 16px;color:#111827;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;">
      <div style="background:linear-gradient(135deg,#0f3d2e,#071e16);padding:22px 28px;color:#ffffff;">
        <div style="font-size:18px;font-weight:800;">Invoice Statement • ${escapeHtml(invoice.invoiceId || invoice.billId)}</div>
        <div style="font-size:12px;color:#f3c44d;margin-top:4px;">${escapeHtml(invoice.issuer || 'DP Web Hosting')}</div>
      </div>
      <div style="padding:28px;">
        <p style="margin:0 0 14px;font-size:14px;color:#374151;">
          Requested statement copy for <strong>${escapeHtml(name || email)}</strong> (${escapeHtml(email)}).
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:16px;">
          <tr><td style="padding:7px 0;color:#6b7280;">Item</td><td style="padding:7px 0;text-align:right;font-weight:700;">${escapeHtml(invoice.description)}</td></tr>
          <tr><td style="padding:7px 0;color:#6b7280;">Date / Term</td><td style="padding:7px 0;text-align:right;">${escapeHtml(invoice.date || invoice.dueDate)} (${escapeHtml(invoice.duration || invoice.billingPeriod || 'Standard')})</td></tr>
          <tr><td style="padding:7px 0;color:#6b7280;">Taxable Amount</td><td style="padding:7px 0;text-align:right;">${escapeHtml(taxableStr)}</td></tr>
          <tr><td style="padding:7px 0;color:#6b7280;">GST / Tax</td><td style="padding:7px 0;text-align:right;">${escapeHtml(taxStr)}</td></tr>
          <tr><td style="padding:9px 0;font-weight:800;color:#0f3d2e;">Total (${escapeHtml(invoice.status || 'Paid')})</td><td style="padding:9px 0;text-align:right;font-weight:800;color:#0f3d2e;">${escapeHtml(totalStr)}</td></tr>
        </table>
        <div style="font-size:12px;color:#6b7280;">
          Payment Method: ${escapeHtml(invoice.paymentMethod || 'Recorded')} • Balance Due: ${formatMoney(invoice.balanceDueINR ?? invoice.balanceDue ?? 0, invoice.currency || 'INR')}
        </div>
      </div>
    </div>
  </div>`;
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

async function sendBillingRequestEmail({ bill, paymentUrl, reminderType = 'initial', upiId = '', upiPayeeName = 'DP Web Hosting' }) {
  const amountDueStr = formatMoney(bill.balanceDue ?? bill.totalAmount, bill.currency);
  const prefix =
    reminderType === 'overdue' || bill.status === 'Overdue'
      ? 'OVERDUE NOTICE'
      : reminderType === 'reminder'
        ? 'Payment Reminder'
        : 'Invoice Due';
  const subject = `[${prefix}] ${bill.billId}: ${amountDueStr} for ${bill.description}`;
  const text =
    `Hello ${bill.clientName || bill.email},\n\n` +
    `Bill ID: ${bill.billId}\n` +
    `Service: ${bill.description}\n` +
    `Amount Due: ${amountDueStr}\n` +
    `Due Date: ${bill.dueDate}\n\n` +
    `Pay online here: ${paymentUrl}\n\n` +
    `${upiId && String(bill.currency || 'INR').toUpperCase() === 'INR' ? `Or pay via UPI ID: ${upiId} (Reference: ${bill.billId})\n\n` : ''}` +
    `Thank you,\nDP Web Hosting Billing Desk`;
  const html = buildBillingEmailHtml({ bill, paymentUrl, reminderType, upiId, upiPayeeName });

  const result = await sendMail({ to: bill.email, subject, html, text });
  if (result.deliveredVia === 'preview') {
    console.log(`[mailer:preview] Billing request ${bill.billId} (${amountDueStr}) -> ${bill.email} | Pay URL: ${paymentUrl}`);
  }
  return { ...result, subject };
}

async function sendPaymentReceiptEmail({ bill }) {
  const paidStr = formatMoney(bill.amountPaid || bill.totalAmount, bill.currency);
  const subject = `Payment Receipt Confirmed • ${bill.billId} (${paidStr})`;
  const text =
    `Thank you ${bill.clientName || bill.email},\n\n` +
    `Your payment of ${paidStr} for ${bill.description} (Bill ${bill.billId}) has been received.\n` +
    `Method: ${bill.paymentMethod || 'Online'} | Reference: ${bill.paymentReference || 'Recorded'}\n` +
    `Balance Due: 0.00\n`;
  const html = buildPaymentReceiptEmailHtml({ bill });

  const result = await sendMail({ to: bill.email, subject, html, text });
  if (result.deliveredVia === 'preview') {
    console.log(`[mailer:preview] Payment receipt ${bill.billId} (${paidStr}) -> ${bill.email}`);
  }
  return { ...result, subject };
}

async function sendInvoiceCopyEmail({ invoice, email, name }) {
  const id = invoice.invoiceId || invoice.billId;
  const totalStr = formatMoney(invoice.totalINR || invoice.totalAmount || 0, invoice.currency || 'INR');
  const subject = `DP Web Invoice Statement • ${id} (${totalStr})`;
  const text =
    `Invoice ${id} (${invoice.status || 'Paid'})\n` +
    `Description: ${invoice.description}\n` +
    `Total: ${totalStr}\n` +
    `Issuer: ${invoice.issuer || 'DP Web Hosting'}`;
  const html = buildInvoiceCopyEmailHtml({ invoice, email, name });

  const result = await sendMail({ to: email, subject, html, text });
  if (result.deliveredVia === 'preview') {
    console.log(`[mailer:preview] Invoice copy ${id} (${totalStr}) -> ${email}`);
  }
  return { ...result, subject };
}

module.exports = {
  getConfiguredProvider,
  formatMoney,
  sendOtpEmail,
  sendOrderConfirmationEmail,
  sendBillingRequestEmail,
  sendPaymentReceiptEmail,
  sendInvoiceCopyEmail
};
