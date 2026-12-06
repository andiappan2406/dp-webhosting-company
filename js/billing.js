/* ==========================================================================
   DP WEB HOSTING - CLIENT BILL SETTLEMENT & INVOICE STATEMENT ENGINE
   Handles 1-Click Tokenized Bill Payment (?payBill=...&token=...) and
   self-service invoice statement emails inside Client Portal.
   ========================================================================== */

const BillingEngine = (() => {
  let activePayBill = null;
  let activePayToken = '';

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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

  async function openPayBillModal(billId, token = '') {
    const modal = document.getElementById('bill-pay-modal');
    const body = document.getElementById('bill-pay-modal-body');
    const title = document.getElementById('bill-pay-title');
    if (!modal || !body) return;

    activePayToken = token || '';
    if (title) title.textContent = `Bill Settlement • ${billId}`;
    body.innerHTML = `<div style="padding:1.5rem;text-align:center;color:var(--text-muted);">Loading billing statement...</div>`;
    modal.showModal();

    try {
      const qs = token ? `?token=${encodeURIComponent(token)}` : '';
      const { ok, data } = await AuthEngine.apiFetch(`/api/billing/pay/${encodeURIComponent(billId)}${qs}`, {}, { retries: 2 });
      if (!ok || !data?.bill) {
        body.innerHTML = `
          <div style="padding:1rem;background:var(--color-rose-50);border:1px solid var(--color-rose-200);border-radius:var(--radius-sm);color:#991b1b;font-size:0.9rem;">
            ${escapeHtml(data?.error || 'Could not load this payment statement. The link may be invalid or expired.')}
          </div>`;
        return;
      }
      activePayBill = data.bill;
      renderPayBillModalBody();
    } catch {
      body.innerHTML = `
        <div style="padding:1rem;background:var(--color-rose-50);border:1px solid var(--color-rose-200);border-radius:var(--radius-sm);color:#991b1b;font-size:0.9rem;">
          Unable to reach billing server. Please try again in a moment.
        </div>`;
    }
  }

  function renderPayBillModalBody() {
    const body = document.getElementById('bill-pay-modal-body');
    const bill = activePayBill;
    if (!body || !bill) return;

    const isPaid = bill.status === 'Paid';
    const isOverdue = bill.status === 'Overdue';
    const badgeClass = isPaid ? 'badge-success' : isOverdue ? 'badge-primary' : 'badge-grey';
    const amountDueStr = formatMoney(bill.balanceDue ?? bill.totalAmount, bill.currency);

    body.innerHTML = `
      <div style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:1rem;margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
          <div>
            <div style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;font-weight:700;">Billed To</div>
            <div style="font-weight:800;font-size:0.98rem;color:var(--text-primary);">${escapeHtml(bill.clientName || bill.email)}</div>
            <div style="font-size:0.8rem;color:var(--text-secondary);">${escapeHtml(bill.email)}${bill.clientUsername ? ` • ID: ${escapeHtml(bill.clientUsername)}` : ''}</div>
          </div>
          <span class="badge ${badgeClass}">${escapeHtml(bill.status)}</span>
        </div>

        <div style="margin-top:0.9rem;padding-top:0.85rem;border-top:1px solid var(--border-subtle);font-size:0.86rem;">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <span style="color:var(--text-muted);">Service</span>
            <strong style="color:var(--text-primary);text-align:right;">${escapeHtml(bill.description)}</strong>
          </div>
          ${bill.billingPeriod ? `
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <span style="color:var(--text-muted);">Period</span>
            <span>${escapeHtml(bill.billingPeriod)}</span>
          </div>` : ''}
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <span style="color:var(--text-muted);">Due Date</span>
            <span>${escapeHtml(bill.dueDate)}</span>
          </div>
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <span style="color:var(--text-muted);">Subtotal + Tax (${Number(bill.taxRate || 0)}%)</span>
            <span>${escapeHtml(formatMoney(bill.subtotal, bill.currency))} + ${escapeHtml(formatMoney(bill.taxAmount, bill.currency))}</span>
          </div>
          <div style="display:flex;justify-content:space-between;padding-top:6px;border-top:1px dashed var(--border-strong);font-size:1rem;font-weight:800;color:var(--color-primary);">
            <span>${isPaid ? 'Amount Paid' : 'Balance Due'}</span>
            <span>${escapeHtml(isPaid ? formatMoney(bill.amountPaid || bill.totalAmount, bill.currency) : amountDueStr)}</span>
          </div>
        </div>
      </div>

      ${isPaid ? `
        <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:var(--radius-sm);padding:0.9rem;color:#065f46;font-size:0.86rem;margin-bottom:1rem;">
          <strong>✓ Payment Settled</strong><br>
          Method: ${escapeHtml(bill.paymentMethod || 'Recorded')} • Reference: <code>${escapeHtml(bill.paymentReference || 'Confirmed')}</code>
        </div>
        <button type="button" class="btn btn-primary" onclick="document.getElementById('bill-pay-modal').close()" style="width:100%;">
          Done
        </button>
      ` : `
        ${bill.upiUri ? `
          <div style="background:#fef9eb;border:1px solid #ebd089;border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:1rem;font-size:0.82rem;">
            <div style="font-weight:700;color:#08241a;margin-bottom:4px;">Instant UPI Payment</div>
            <div>Pay to <code>${escapeHtml(bill.upiId)}</code> (Bill ref: <code>${escapeHtml(bill.billId)}</code>), then confirm your 12-digit UTR below.</div>
            <a href="${escapeHtml(bill.upiUri)}" class="btn btn-secondary btn-sm" style="margin-top:8px;">Open UPI App</a>
          </div>` : ''}
        <form id="bill-pay-submit-form">
          <div style="margin-bottom:0.85rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">Payment Method</label>
            <select id="bill-pay-method" class="form-control">
              <option value="UPI">UPI / PhonePe / GPay</option>
              <option value="Bank Wire / NEFT">Bank Wire / NEFT / IMPS</option>
              <option value="Corporate Card">Corporate Card</option>
              <option value="PayPal">PayPal</option>
            </select>
          </div>
          <div style="margin-bottom:1rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">Transaction ID / UPI UTR Reference</label>
            <input type="text" id="bill-pay-ref" class="form-control" placeholder="e.g. UTR618392014829" required>
          </div>
          <button type="submit" id="bill-pay-confirm-btn" class="btn btn-primary" style="width:100%;padding:0.85rem;">
            Confirm Payment (${escapeHtml(amountDueStr)}) &amp; Send Receipt
          </button>
        </form>
      `}
    `;

    const form = document.getElementById('bill-pay-submit-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await submitBillPayment();
      });
    }
  }

  async function submitBillPayment() {
    if (!activePayBill) return;
    const method = document.getElementById('bill-pay-method')?.value || 'UPI';
    const ref = document.getElementById('bill-pay-ref')?.value?.trim() || '';
    const btn = document.getElementById('bill-pay-confirm-btn');
    if (!ref) return;

    const orig = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Confirming Payment & Dispatching Receipt...';
    }

    try {
      const { ok, data } = await AuthEngine.apiFetch(
        `/api/billing/pay/${encodeURIComponent(activePayBill.billId)}`,
        {
          method: 'POST',
          body: JSON.stringify({
            token: activePayToken,
            paymentMethod: method,
            paymentReference: ref
          })
        },
        { retries: 2 }
      );

      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Could not settle bill.', 'error');
        return;
      }

      activePayBill = data.bill;
      renderPayBillModalBody();
      CartEngine.showToast(data.message || 'Bill settled & receipt dispatched!', 'success');

      if (window.location.search.includes('payBill=')) {
        const cleanUrl = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
      }

      if (typeof AuthEngine.refreshPortal === 'function') {
        AuthEngine.refreshPortal();
      }
    } catch {
      CartEngine.showToast('Unable to reach billing server.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = orig;
      }
    }
  }

  async function emailInvoiceCopy(invoiceId) {
    try {
      const { ok, data } = await AuthEngine.apiFetch(
        `/api/billing/email-invoice/${encodeURIComponent(invoiceId)}`,
        { method: 'POST' },
        { retries: 2 }
      );
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Unable to email invoice statement.', 'error');
        return;
      }
      const modeNote =
        data.deliveredVia === 'preview'
          ? 'Statement generated in Mail Preview Mode (configure RESEND_API_KEY / SMTP for live delivery).'
          : `Invoice statement emailed to ${data.email}.`;
      CartEngine.showToast(modeNote, 'success');
    } catch {
      CartEngine.showToast('Unable to connect to mail server.', 'error');
    }
  }

  function init() {
    const closePayBtn = document.getElementById('close-bill-pay-btn');
    const payModal = document.getElementById('bill-pay-modal');
    if (closePayBtn && payModal) {
      closePayBtn.addEventListener('click', () => payModal.close());
    }

    const params = new URLSearchParams(window.location.search);
    const payBillId = params.get('payBill');
    const payToken = params.get('token') || '';
    if (payBillId) {
      openPayBillModal(payBillId, payToken);
    }
  }

  return {
    init,
    openPayBillModal,
    emailInvoiceCopy
  };
})();
