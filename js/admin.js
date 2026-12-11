/* ==========================================================================
   DPWEB EXECUTIVE ADMIN & BILLING COLLECTION CONSOLE (js/admin.js)
   Completely separated from customer Client Portal auth.
   ========================================================================== */

(() => {
  const ADMIN_TOKEN_KEY = 'dp_admin_token';

  let currentAdmin = null;
  let overview = {
    bills: [],
    summary: {},
    emailLogs: [],
    clients: [],
    orders: [],
    subscribers: [],
    users: [],
    services: [],
    tickets: [],
    domains: [],
    auditLogs: [],
    server: {}
  };
  let activeTab = 'collection'; // 'collection' | 'services' | 'tickets' | 'orders' | 'clients' | 'logs' | 'audit'
  let billFilter = 'all'; // 'all' | 'unpaid' | 'paid'
  let billSearch = '';
  let clientSearch = '';
  let ticketFilter = 'all';
  let selectedAdminTicketId = '';
  let lastDispatch = null;
  let prefillClient = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(20px)';
      toast.style.transition = 'all 0.25s ease';
      setTimeout(() => toast.remove(), 250);
    }, 3600);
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

  function getApiBase() {
    const stored = localStorage.getItem('dp_api_base');
    return stored && stored.trim() ? stored.trim().replace(/\/+$/, '') : '';
  }

  async function adminApi(endpoint, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    const token = localStorage.getItem(ADMIN_TOKEN_KEY) || '';
    if (token) headers.Authorization = `Bearer ${token}`;

    const resp = await fetch(`${getApiBase()}${endpoint}`, {
      method: options.method || 'GET',
      headers,
      credentials: 'include',
      body: options.body
    });
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json() : {};
    return { ok: resp.ok, status: resp.status, data };
  }

  /* --- AUTHENTICATION LIFECYCLE --- */
  async function checkHealth() {
    const badge = document.getElementById('admin-server-badge');
    try {
      const start = performance.now();
      const { ok, data } = await adminApi('/api/health');
      if (ok && data?.ok && badge) {
        const ms = Math.round(performance.now() - start);
        badge.innerHTML = `<span style="color:#34d399;">●</span> Online (${ms}ms) • Mail: ${escapeHtml((data.mailProvider || 'preview').toUpperCase())}`;
      }
    } catch {
      if (badge) badge.textContent = 'Server Offline';
    }
  }

  async function restoreAdminSession() {
    try {
      const { ok, data } = await adminApi('/api/admin/me');
      if (ok && data?.authenticated && data.admin) {
        currentAdmin = data.admin;
        showDashboardView();
        await refreshOverview();
        return;
      }
    } catch {
      // Fall back to login view
    }
    showLoginView();
  }

  function showLoginView() {
    currentAdmin = null;
    document.getElementById('admin-login-section').style.display = 'block';
    document.getElementById('admin-dashboard-section').style.display = 'none';
    document.getElementById('admin-refresh-btn').style.display = 'none';
    document.getElementById('admin-signout-btn').style.display = 'none';
  }

  function showDashboardView() {
    document.getElementById('admin-login-section').style.display = 'none';
    document.getElementById('admin-dashboard-section').style.display = 'block';
    document.getElementById('admin-refresh-btn').style.display = 'inline-flex';
    document.getElementById('admin-signout-btn').style.display = 'inline-flex';

    const label = document.getElementById('admin-signed-in-label');
    if (label && currentAdmin) {
      label.textContent = `Signed in as ${currentAdmin.name} (${currentAdmin.username} • ${currentAdmin.email})`;
    }
  }

  async function handleAdminLogin(payload, btnEl) {
    const errBox = document.getElementById('admin-login-error');
    if (errBox) errBox.style.display = 'none';

    const orig = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Authenticating...';
    }

    try {
      const { ok, data } = await adminApi('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (!ok || !data?.ok) {
        if (errBox) {
          errBox.textContent = data?.error || 'Invalid administrator credentials.';
          errBox.style.display = 'block';
        }
        return;
      }

      if (data.token) localStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      currentAdmin = data.admin;
      showToast(`Signed in as ${data.admin.name}`, 'success');
      showDashboardView();
      await refreshOverview();
    } catch {
      if (errBox) {
        errBox.textContent = 'Unable to connect to authentication server.';
        errBox.style.display = 'block';
      }
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = orig;
      }
    }
  }

  async function handleAdminLogout() {
    try {
      await adminApi('/api/admin/logout', { method: 'POST' });
    } catch {
      // Clear locally regardless
    }
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    showToast('Signed out of Admin Console.', 'info');
    showLoginView();
  }

  /* --- DASHBOARD DATA & RENDERING --- */
  async function refreshOverview() {
    const { ok, status, data } = await adminApi('/api/admin/overview');
    if (!ok || !data?.ok) {
      if (status === 401) {
        localStorage.removeItem(ADMIN_TOKEN_KEY);
        showLoginView();
        return;
      }
      showToast(data?.error || 'Could not refresh admin data.', 'error');
      return;
    }
    overview = data;
    updateMaintenanceButtonUI();
    renderKpis();
    renderDispatchBanner();
    renderActiveTab();
  }

  function updateMaintenanceButtonUI() {
    const btn = document.getElementById('admin-maintenance-btn');
    if (!btn) return;
    const on = Boolean(overview.server?.maintenanceMode);
    btn.textContent = on ? '🛠️ Maintenance: ON' : 'Maintenance: OFF';
    btn.style.background = on ? '#fef2f2' : '';
    btn.style.color = on ? '#991b1b' : '';
    btn.style.borderColor = on ? '#fecaca' : '';
  }

  function formatCurrencyMap(map) {
    const entries = Object.entries(map || {});
    if (!entries.length) return formatMoney(0, 'INR');
    return entries.map(([cur, val]) => formatMoney(val, cur)).join(' • ');
  }

  function renderKpis() {
    const grid = document.getElementById('admin-kpi-grid');
    if (!grid) return;
    const sum = overview.summary || {};
    const srv = overview.server || {};

    grid.innerHTML = `
      <div class="admin-kpi-card">
        <div class="admin-kpi-label">Outstanding Bills</div>
        <div class="admin-kpi-value">${escapeHtml(formatCurrencyMap(sum.outstandingByCurrency))}</div>
        <div style="font-size:0.76rem;color:var(--text-muted);margin-top:4px;">${sum.pendingCount || 0} Pending • <strong style="color:#b91c1c;">${sum.overdueCount || 0} Overdue</strong></div>
      </div>
      <div class="admin-kpi-card">
        <div class="admin-kpi-label">Collected via Mail Portal</div>
        <div class="admin-kpi-value" style="color:var(--color-emerald);">${escapeHtml(formatCurrencyMap(sum.collectedByCurrency))}</div>
        <div style="font-size:0.76rem;color:var(--text-muted);margin-top:4px;">${sum.paidCount || 0} Paid Invoices • ${overview.emailLogs.length} Emails Logged</div>
      </div>
      <div class="admin-kpi-card">
        <div class="admin-kpi-label">Clients &amp; Store Orders</div>
        <div class="admin-kpi-value">${overview.clients.length} Clients</div>
        <div style="font-size:0.76rem;color:var(--text-muted);margin-top:4px;">${overview.orders.length} Store Orders • ${overview.subscribers.length} Subscribers</div>
      </div>
      <div class="admin-kpi-card">
        <div class="admin-kpi-label">Servers &amp; NOC Desk</div>
        <div class="admin-kpi-value">${sum.activeServicesCount || 0} Active Nodes</div>
        <div style="font-size:0.76rem;color:var(--text-muted);margin-top:4px;"><strong style="color:${(sum.openTicketsCount || 0) > 0 ? '#b91c1c' : 'var(--color-emerald)'};">${sum.openTicketsCount || 0} Open Tickets</strong> • ${sum.totalServicesCount || 0} Total Services</div>
      </div>
      <div class="admin-kpi-card">
        <div class="admin-kpi-label">Mail &amp; Cloud Sync</div>
        <div class="admin-kpi-value" style="font-size:1.1rem;">${escapeHtml((srv.mailProvider || 'preview').toUpperCase())} • ${srv.convex?.connected ? '<span style="color:var(--color-emerald);">CONVEX</span>' : 'LOCAL'}</div>
        <div style="font-size:0.76rem;color:var(--text-muted);margin-top:4px;">Auto-Reminders: <strong>${srv.autoBillReminders ? 'Enabled (6h)' : 'Manual'}</strong></div>
      </div>
    `;
  }

  function renderDispatchBanner() {
    const box = document.getElementById('admin-dispatch-banner');
    if (!box) return;
    if (!lastDispatch) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.innerHTML = `
      <strong>Last Email Dispatched (${escapeHtml(lastDispatch.deliveredVia)}):</strong>
      ${escapeHtml(lastDispatch.billId)} &rarr; <strong>${escapeHtml(lastDispatch.to)}</strong>
      <div style="margin-top:4px;word-break:break-all;">
        Customer Pay Link: <a href="${escapeHtml(lastDispatch.paymentUrl)}" target="_blank" rel="noopener" style="color:#065f46;font-weight:700;text-decoration:underline;">${escapeHtml(lastDispatch.paymentUrl)}</a>
      </div>
    `;
  }

  function renderActiveTab() {
    document.querySelectorAll('.admin-section-tab').forEach((btn) => {
      const active = btn.dataset.tab === activeTab;
      btn.className = `btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'} admin-section-tab`;
    });

    if (activeTab === 'collection') renderCollectionTab();
    else if (activeTab === 'services') renderServicesTab();
    else if (activeTab === 'tickets') renderTicketsTab();
    else if (activeTab === 'logs') renderLogsTab();
    else if (activeTab === 'clients') renderClientsTab();
    else if (activeTab === 'orders') renderOrdersTab();
    else if (activeTab === 'audit') renderAuditTab();
  }

  function renderCollectionTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;

    const defaultDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const clientOpts = overview.clients
      .map((c) => {
        const sel = prefillClient && prefillClient.username === c.username ? 'selected' : '';
        return `<option value="${escapeHtml(c.username)}" ${sel}>${escapeHtml(c.name)} (${escapeHtml(c.email)})</option>`;
      })
      .join('');

    const q = billSearch.toLowerCase();
    const filtered = overview.bills.filter((b) => {
      if (billFilter === 'unpaid' && b.status === 'Paid') return false;
      if (billFilter === 'paid' && b.status !== 'Paid') return false;
      if (q) {
        const hay = `${b.billId} ${b.clientName} ${b.email} ${b.description} ${b.serviceCategory || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const billCards = filtered.length
      ? filtered
          .map((b) => {
            const isPaid = b.status === 'Paid';
            const badge = isPaid ? 'badge-success' : b.status === 'Overdue' ? 'badge-primary' : 'badge-grey';
            const cat = b.serviceCategory || 'Cloud Services';
            return `
            <div style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.9rem;margin-bottom:0.65rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                <div>
                  <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.88rem;">${escapeHtml(b.billId)}</strong>
                  <span class="badge badge-primary" style="font-size:0.68rem;margin-left:6px;">${escapeHtml(cat)}</span>
                  <span style="font-weight:700;margin-left:6px;">${escapeHtml(b.clientName)}</span>
                  <span style="font-size:0.8rem;color:var(--text-muted);margin-left:4px;">(${escapeHtml(b.email)})</span>
                </div>
                <span class="badge ${badge}">${escapeHtml(b.status)}</span>
              </div>
              <div style="font-size:0.86rem;font-weight:600;margin-top:5px;">${escapeHtml(b.description)}${b.billingPeriod ? ` <span style="font-weight:400;color:var(--text-muted);">(${escapeHtml(b.billingPeriod)})</span>` : ''}</div>
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.78rem;color:var(--text-muted);margin-top:5px;flex-wrap:wrap;gap:0.5rem;">
                <span>Due: <strong>${escapeHtml(b.dueDate)}</strong>${b.lastPaidDate ? ` • Last Paid: <strong>${escapeHtml(b.lastPaidDate)}</strong>` : ''} • Emails Sent: ${b.reminderCount || 0}×${b.paymentReference ? ` • Ref: <code>${escapeHtml(b.paymentReference)}</code>` : ''}</span>
                <strong style="font-size:0.95rem;color:var(--text-primary);">${escapeHtml(formatMoney(b.totalAmount, b.currency))}</strong>
              </div>
              <div style="display:flex;gap:0.45rem;margin-top:8px;flex-wrap:wrap;">
                ${!isPaid ? `
                  <button type="button" class="btn btn-primary btn-sm adm-remind-btn" data-bill-id="${escapeHtml(b.billId)}">Send Email Reminder</button>
                  <button type="button" class="btn btn-secondary btn-sm adm-mark-paid-btn" data-bill-id="${escapeHtml(b.billId)}">Mark Paid</button>
                ` : ''}
                <button type="button" class="btn btn-secondary btn-sm adm-copy-link-btn" data-pay-url="${escapeHtml(b.paymentUrl || '')}">Copy Pay Link</button>
                <a href="${escapeHtml(b.paymentUrl || '#')}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">Open Pay Page &rarr;</a>
              </div>
            </div>`;
          })
          .join('')
      : `<div style="padding:1.5rem;text-align:center;color:var(--text-muted);border:1px dashed var(--border-strong);border-radius:var(--radius-sm);">No matching bills found. Create one on the left to mail a payment request.</div>`;

    container.innerHTML = `
      <div class="admin-grid-2">
        <div class="admin-panel-card">
          <h3 style="margin:0 0 0.35rem;font-size:1.1rem;">Create &amp; Email New Bill</h3>
          <p style="font-size:0.82rem;color:var(--text-muted);margin-bottom:1rem;">Generates a tokenized 1-click Pay Link and mails the user immediately.</p>
          <form id="adm-create-bill-form">
            <div style="margin-bottom:0.75rem;">
              <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Quick-Fill Registered Client</label>
              <select id="adm-cb-client" class="form-control">
                <option value="">— Custom User / Email —</option>
                ${clientOpts}
              </select>
            </div>
            <div style="margin-bottom:0.75rem;">
              <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Recipient Email *</label>
              <input type="email" id="adm-cb-email" class="form-control" value="${escapeHtml(prefillClient?.email || '')}" placeholder="client@domain.com" required>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-bottom:0.75rem;">
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Client / Company Name</label>
                <input type="text" id="adm-cb-name" class="form-control" value="${escapeHtml(prefillClient?.name || '')}" placeholder="Karuppiah Vijay">
              </div>
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Billing Period</label>
                <input type="text" id="adm-cb-period" class="form-control" placeholder="e.g. 1 Year / Dec 2026">
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1.6fr;gap:0.65rem;margin-bottom:0.75rem;">
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Service Category *</label>
                <select id="adm-cb-category" class="form-control">
                  <option value="Domains">Domains</option>
                  <option value="Server">Server &amp; DB</option>
                  <option value="SEO">SEO</option>
                  <option value="SSL & Security">SSL &amp; Security</option>
                  <option value="Cloud Services">Cloud Services</option>
                </select>
              </div>
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Service / Bill Description *</label>
                <input type="text" id="adm-cb-desc" class="form-control" placeholder="Domain Renewal / Cloud Server / SEO" required>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-bottom:0.75rem;">
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Currency</label>
                <select id="adm-cb-currency" class="form-control">
                  <option value="INR">INR (₹)</option>
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                  <option value="GBP">GBP (£)</option>
                  <option value="AED">AED</option>
                  <option value="SGD">SGD</option>
                </select>
              </div>
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Due Date *</label>
                <input type="date" id="adm-cb-due" class="form-control" value="${defaultDue}" required>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-bottom:1rem;">
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">Subtotal Amount *</label>
                <input type="number" step="0.01" min="1" id="adm-cb-amount" class="form-control" placeholder="6000" required>
              </div>
              <div>
                <label style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:3px;">GST / Tax %</label>
                <input type="number" step="0.1" min="0" max="50" id="adm-cb-tax" class="form-control" value="18">
              </div>
            </div>
            <button type="submit" id="adm-cb-submit" class="btn btn-primary" style="width:100%;padding:0.85rem;">
              Create Bill &amp; Email Collection Request
            </button>
          </form>
        </div>

        <div class="admin-panel-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.65rem;flex-wrap:wrap;margin-bottom:0.9rem;">
            <h3 style="margin:0;font-size:1.1rem;">Active Bills Ledger (${filtered.length})</h3>
            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm ${billFilter === 'all' ? 'btn-primary' : 'btn-secondary'} adm-filter-btn" data-filter="all">All</button>
              <button type="button" class="btn btn-sm ${billFilter === 'unpaid' ? 'btn-primary' : 'btn-secondary'} adm-filter-btn" data-filter="unpaid">Unpaid</button>
              <button type="button" class="btn btn-sm ${billFilter === 'paid' ? 'btn-primary' : 'btn-secondary'} adm-filter-btn" data-filter="paid">Paid</button>
            </div>
          </div>
          <input type="search" id="adm-bill-search" class="form-control" value="${escapeHtml(billSearch)}" placeholder="Search by Bill ID, client name, email, or description..." style="margin-bottom:0.85rem;font-size:0.85rem;">
          <div style="max-height:540px;overflow-y:auto;">${billCards}</div>
        </div>
      </div>
    `;

    prefillClient = null;
    bindCollectionTabHandlers();
  }

  function bindCollectionTabHandlers() {
    const clientSel = document.getElementById('adm-cb-client');
    if (clientSel) {
      clientSel.addEventListener('change', () => {
        const chosen = overview.clients.find((c) => c.username === clientSel.value);
        if (chosen) {
          document.getElementById('adm-cb-email').value = chosen.email || '';
          document.getElementById('adm-cb-name').value = chosen.name || '';
        }
      });
    }

    const catSel = document.getElementById('adm-cb-category');
    const descInp = document.getElementById('adm-cb-desc');
    if (catSel && descInp) {
      const defaults = {
        Domains: 'Domain Renewal & WHOIS Privacy',
        Server: 'Cloud Server + Managed Database (NVMe)',
        SEO: 'Search Engine Optimisation (Google & Local SEO)',
        'SSL & Security': 'Managed TLS 1.3 SSL & DDoS Protection',
        'Cloud Services': 'Managed Cloud Infrastructure Services'
      };
      catSel.addEventListener('change', () => {
        if (!descInp.value.trim() || Object.values(defaults).includes(descInp.value.trim())) {
          descInp.value = defaults[catSel.value] || '';
        }
      });
    }

    const curSel = document.getElementById('adm-cb-currency');
    const taxInp = document.getElementById('adm-cb-tax');
    if (curSel && taxInp) {
      curSel.addEventListener('change', () => {
        taxInp.value = curSel.value === 'INR' ? '18' : '0';
      });
    }

    const form = document.getElementById('adm-create-bill-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('adm-cb-submit');
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Dispatching Collection Email...';
        try {
          const payload = {
            clientUsername: document.getElementById('adm-cb-client').value,
            email: document.getElementById('adm-cb-email').value.trim(),
            clientName: document.getElementById('adm-cb-name').value.trim(),
            billingPeriod: document.getElementById('adm-cb-period').value.trim(),
            serviceCategory: document.getElementById('adm-cb-category')?.value || 'Cloud Services',
            description: document.getElementById('adm-cb-desc').value.trim(),
            currency: document.getElementById('adm-cb-currency').value,
            dueDate: document.getElementById('adm-cb-due').value,
            subtotal: Number(document.getElementById('adm-cb-amount').value || 0),
            taxRate: Number(document.getElementById('adm-cb-tax').value || 0),
            sendNow: true
          };
          const { ok, data } = await adminApi('/api/billing/admin/bills', {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          if (!ok || !data?.ok) {
            showToast(data?.error || 'Could not create bill.', 'error');
            return;
          }
          lastDispatch = data.emailDispatch || null;
          showToast(`Bill ${data.bill.billId} created & email dispatched!`, 'success');
          await refreshOverview();
        } finally {
          btn.disabled = false;
          btn.textContent = orig;
        }
      });
    }

    document.querySelectorAll('.adm-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        billFilter = btn.dataset.filter || 'all';
        renderCollectionTab();
      });
    });

    const searchEl = document.getElementById('adm-bill-search');
    if (searchEl) {
      searchEl.addEventListener('input', () => {
        billSearch = searchEl.value;
        renderCollectionTab();
        const nextSearch = document.getElementById('adm-bill-search');
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(billSearch.length, billSearch.length);
        }
      });
    }

    document.querySelectorAll('.adm-remind-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.billId;
        btn.disabled = true;
        btn.textContent = 'Sending...';
        const { ok, data } = await adminApi(`/api/billing/admin/bills/${encodeURIComponent(id)}/remind`, { method: 'POST' });
        if (!ok || !data?.ok) {
          showToast(data?.error || 'Failed to dispatch reminder.', 'error');
          btn.disabled = false;
          btn.textContent = 'Send Email Reminder';
          return;
        }
        lastDispatch = data.emailDispatch || null;
        showToast(`Reminder mailed for ${id}.`, 'success');
        await refreshOverview();
      });
    });

    document.querySelectorAll('.adm-mark-paid-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.billId;
        btn.disabled = true;
        const { ok, data } = await adminApi(`/api/billing/admin/bills/${encodeURIComponent(id)}/mark-paid`, {
          method: 'POST',
          body: JSON.stringify({ paymentMethod: 'Admin Verified', paymentReference: `ADM-${Date.now()}` })
        });
        if (!ok || !data?.ok) {
          showToast(data?.error || 'Could not settle bill.', 'error');
          btn.disabled = false;
          return;
        }
        const nextMsg = data.nextBill ? ` Next cycle (${data.nextBill.billId}) scheduled for ${data.nextBill.dueDate}.` : '';
        showToast(`${id} marked paid & receipt emailed.${nextMsg}`, 'success');
        await refreshOverview();
      });
    });

    document.querySelectorAll('.adm-copy-link-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!btn.dataset.payUrl) return;
        await navigator.clipboard.writeText(btn.dataset.payUrl);
        showToast('Tokenized payment link copied!', 'success');
      });
    });
  }

  function renderLogsTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;

    const rows = overview.emailLogs.length
      ? overview.emailLogs
          .map(
            (l) => `
          <tr>
            <td><span class="badge badge-grey">${escapeHtml(l.kind)}</span></td>
            <td style="font-family:var(--font-mono);font-weight:700;">${escapeHtml(l.billId)}</td>
            <td>${escapeHtml(l.to)}</td>
            <td>${escapeHtml(l.subject)}${l.previewUrl ? `<div><a href="${escapeHtml(l.previewUrl)}" target="_blank" rel="noopener" style="color:var(--color-primary);font-weight:700;text-decoration:underline;">Open Preview Pay Link &rarr;</a></div>` : ''}</td>
            <td><span class="badge ${l.deliveredVia === 'error' ? 'badge-primary' : 'badge-success'}">${escapeHtml(l.deliveredVia)}</span></td>
            <td style="white-space:nowrap;color:var(--text-muted);">${escapeHtml(new Date(l.sentAt).toLocaleString())}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1.5rem;">No billing emails have been dispatched yet.</td></tr>`;

    container.innerHTML = `
      <div class="admin-panel-card">
        <h3 style="margin:0 0 1rem;font-size:1.1rem;">Mail Dispatch &amp; Receipt Audit Log</h3>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr><th>Type</th><th>Reference</th><th>Recipient</th><th>Subject</th><th>Delivery</th><th>Timestamp</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function openClient360Modal(usernameOrEmail) {
    const modal = document.getElementById('admin-client-modal');
    const body = document.getElementById('admin-client-modal-body');
    const title = document.getElementById('admin-client-modal-title');
    if (!modal || !body) return;

    const c = overview.clients.find((x) => x.username === usernameOrEmail || x.email === usernameOrEmail);
    if (!c) return;
    if (title) title.textContent = `Client 360° — ${c.name}`;

    const cEmail = String(c.email || '').toLowerCase();
    const cUser = String(c.username || '').toLowerCase();
    const cServices = (overview.services || []).filter(
      (s) => (cEmail && String(s.email).toLowerCase() === cEmail) || (cUser && String(s.username).toLowerCase() === cUser)
    );
    const cBills = (overview.bills || []).filter(
      (b) => (cEmail && String(b.email).toLowerCase() === cEmail) || (cUser && String(b.clientUsername).toLowerCase() === cUser)
    );
    const cTickets = (overview.tickets || []).filter(
      (t) => (cEmail && String(t.email).toLowerCase() === cEmail) || (cUser && String(t.username).toLowerCase() === cUser)
    );

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.75rem;margin-bottom:1.1rem;padding:0.85rem;background:var(--bg-surface);border-radius:var(--radius-sm);border:1px solid var(--border-subtle);">
        <div><div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;">Client ID</div><strong>${escapeHtml(c.username || '—')}</strong></div>
        <div><div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;">Email</div><strong>${escapeHtml(c.email)}</strong></div>
        <div><div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;">Servers / Domains</div><strong>${cServices.length} Nodes / ${(c.domains || []).length} Domains</strong></div>
        <div><div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;">Bills / Tickets</div><strong>${cBills.length} Bills / ${cTickets.length} Tickets</strong></div>
      </div>

      <h4 style="margin:0 0 0.5rem;font-size:0.95rem;">Active Servers (${cServices.length})</h4>
      ${cServices.length ? `
        <div class="admin-table-wrap" style="margin-bottom:1rem;">
          <table class="admin-table">
            <thead><tr><th>ID</th><th>Plan</th><th>IPv4</th><th>Specs</th><th>Status</th></tr></thead>
            <tbody>
              ${cServices.map((s) => `
                <tr>
                  <td style="font-family:var(--font-mono);">${escapeHtml(s.serviceId)}</td>
                  <td>${escapeHtml(s.name)}</td>
                  <td style="font-family:var(--font-mono);">${escapeHtml(s.ipAddress)}</td>
                  <td>${s.vcpu}vCPU / ${s.ramGB}GB</td>
                  <td><span class="badge badge-success">${escapeHtml(s.status)}</span></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : `<p style="font-size:0.84rem;color:var(--text-muted);margin-bottom:1rem;">No servers assigned.</p>`}

      <h4 style="margin:0 0 0.5rem;font-size:0.95rem;">Billing Ledger (${cBills.length})</h4>
      ${cBills.length ? `
        <div class="admin-table-wrap" style="margin-bottom:1rem;">
          <table class="admin-table">
            <thead><tr><th>Bill ID</th><th>Description</th><th>Due Date</th><th>Total</th><th>Status</th></tr></thead>
            <tbody>
              ${cBills.map((b) => `
                <tr>
                  <td style="font-family:var(--font-mono);">${escapeHtml(b.billId)}</td>
                  <td>${escapeHtml(b.description)}</td>
                  <td>${escapeHtml(b.dueDate)}</td>
                  <td><strong>${escapeHtml(formatMoney(b.totalAmount, b.currency))}</strong></td>
                  <td><span class="badge ${b.status === 'Paid' ? 'badge-success' : 'badge-grey'}">${escapeHtml(b.status)}</span></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : `<p style="font-size:0.84rem;color:var(--text-muted);margin-bottom:1rem;">No active bills.</p>`}

      <div style="display:flex;gap:0.65rem;justify-content:flex-end;margin-top:1rem;">
        <button type="button" class="btn btn-secondary btn-sm" id="modal-360-provision-btn">🖥️ Provision Server</button>
        <button type="button" class="btn btn-primary btn-sm" id="modal-360-bill-btn">💳 Create Bill</button>
      </div>
    `;

    document.getElementById('modal-360-bill-btn')?.addEventListener('click', () => {
      modal.close();
      prefillClient = c;
      activeTab = 'collection';
      renderActiveTab();
    });
    document.getElementById('modal-360-provision-btn')?.addEventListener('click', () => {
      modal.close();
      prefillClient = c;
      activeTab = 'services';
      renderActiveTab();
    });
    modal.showModal();
  }

  function renderClientsTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;

    const q = clientSearch.toLowerCase();
    const filteredClients = overview.clients.filter((c) => {
      if (!q) return true;
      return (
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.username || '').toLowerCase().includes(q) ||
        String(c.email || '').toLowerCase().includes(q)
      );
    });

    const cards = filteredClients
      .map(
        (c) => `
      <div class="admin-panel-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;flex-wrap:wrap;">
          <div>
            <h3 style="margin:0;font-size:1.1rem;">${escapeHtml(c.name)}</h3>
            <div style="font-size:0.84rem;color:var(--text-secondary);margin-top:2px;">
              ID: <code>${escapeHtml(c.username)}</code> • ${escapeHtml(c.email)} • ${escapeHtml(c.phone)}
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(c.address)}</div>
          </div>
          <div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">
            <span class="badge badge-success">Settled: ₹${Number(c.totalInvoicedINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })} (${c.invoiceCount} Invoices)</span>
            <button type="button" class="btn btn-secondary btn-sm adm-inspect-client-btn" data-username="${escapeHtml(c.username)}">🔍 Inspect 360°</button>
            <button type="button" class="btn btn-primary btn-sm adm-bill-client-btn" data-username="${escapeHtml(c.username)}">+ Create Bill</button>
          </div>
        </div>

        ${(c.domains || []).length ? `
          <div style="margin-top:0.85rem;display:flex;gap:0.5rem;flex-wrap:wrap;">
            ${c.domains.map((d) => `<span class="badge badge-grey">🌐 ${escapeHtml(d.domain)} (Exp: ${escapeHtml(d.expiresAt)})</span>`).join('')}
          </div>` : ''}

        ${(c.invoices || []).length ? `
          <details style="margin-top:0.85rem;">
            <summary style="cursor:pointer;font-weight:700;font-size:0.84rem;color:var(--color-primary);">View ${c.invoices.length} Recorded Invoices</summary>
            <div class="admin-table-wrap" style="margin-top:0.6rem;">
              <table class="admin-table">
                <thead><tr><th>Invoice</th><th>Date</th><th>Description</th><th>Method</th><th>Total</th><th>Status</th></tr></thead>
                <tbody>
                  ${c.invoices.map((inv) => `
                    <tr>
                      <td style="font-family:var(--font-mono);font-weight:700;">${escapeHtml(inv.invoiceId)}</td>
                      <td>${escapeHtml(inv.date)}</td>
                      <td>${escapeHtml(inv.description)} (${escapeHtml(inv.duration)})</td>
                      <td>${escapeHtml(inv.paymentMethod)}</td>
                      <td><strong>₹${Number(inv.totalINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong></td>
                      <td><span class="badge badge-success">${escapeHtml(inv.status)}</span></td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </details>` : ''}
      </div>`
      )
      .join('');

    container.innerHTML = `
      <div class="admin-panel-card" style="padding:0.9rem 1.25rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:1.05rem;">Client Accounts Directory (${filteredClients.length})</h3>
          <input type="search" id="admin-client-search" class="form-control" value="${escapeHtml(clientSearch)}" placeholder="Search by name, Client ID, or email..." style="max-width:300px;padding:0.45rem 0.75rem;font-size:0.84rem;">
        </div>
      </div>
      ${cards || `<div class="admin-panel-card">No matching client accounts found.</div>`}
    `;

    document.getElementById('admin-client-search')?.addEventListener('input', (e) => {
      clientSearch = e.target.value || '';
      renderClientsTab();
      const inp = document.getElementById('admin-client-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    container.querySelectorAll('.adm-inspect-client-btn').forEach((btn) => {
      btn.addEventListener('click', () => openClient360Modal(btn.dataset.username));
    });
    container.querySelectorAll('.adm-bill-client-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefillClient = overview.clients.find((c) => c.username === btn.dataset.username) || null;
        activeTab = 'collection';
        renderActiveTab();
      });
    });
  }

  function renderServicesTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;
    const services = overview.services || [];
    const rows = services.length
      ? services.map((s) => `
          <tr>
            <td>
              <strong style="font-family:var(--font-mono);">${escapeHtml(s.serviceId)}</strong>
              <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(s.planType)}</div>
            </td>
            <td>
              <strong>${escapeHtml(s.name)}</strong>
              <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(s.email || s.username || '—')}${s.domain ? ` &middot; ${escapeHtml(s.domain)}` : ''}</div>
            </td>
            <td style="font-family:var(--font-mono);font-size:0.8rem;">${escapeHtml(s.ipAddress || '—')}</td>
            <td style="font-size:0.8rem;">${Number(s.vcpu || 0)} vCPU / ${Number(s.ramGB || 0)} GB / ${Number(s.storageNVMeGB || 0)} GB</td>
            <td style="font-size:0.8rem;">${escapeHtml(s.datacenter || 'us-east')}</td>
            <td>
              <select class="form-control admin-svc-status-sel" data-svc-id="${escapeHtml(s.serviceId)}" style="padding:0.3rem 0.5rem;font-size:0.8rem;min-width:130px;">
                ${['Active', 'Stopped', 'Maintenance', 'Suspended', 'Provisioning']
                  .map((st) => `<option value="${st}" ${s.status === st ? 'selected' : ''}>${st}</option>`)
                  .join('')}
              </select>
            </td>
          </tr>
        `).join('')
      : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1.5rem;">No provisioned servers or hosting instances yet.</td></tr>`;

    container.innerHTML = `
      <div class="admin-panel-card">
        <h3 style="margin:0 0 0.85rem;font-size:1.05rem;">🚀 Provision New Cloud Server / Assign Domain</h3>
        <form id="admin-provision-svc-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:0.75rem;align-items:end;">
          <div>
            <label style="font-size:0.75rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Client Email *</label>
            <input type="email" id="prov-email" class="form-control" value="${escapeHtml(prefillClient?.email || '')}" placeholder="client@company.com" required>
          </div>
          <div>
            <label style="font-size:0.75rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Client Username (Opt)</label>
            <input type="text" id="prov-username" class="form-control" value="${escapeHtml(prefillClient?.username || '')}" placeholder="hrmasalas2406">
          </div>
          <div>
            <label style="font-size:0.75rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Server / Plan Name *</label>
            <input type="text" id="prov-name" class="form-control" placeholder="Executive Pro Hyper-VPS" required>
          </div>
          <div>
            <label style="font-size:0.75rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Attach Domain (Opt)</label>
            <input type="text" id="prov-domain" class="form-control" placeholder="example.com">
          </div>
          <div>
            <label style="font-size:0.75rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Datacenter</label>
            <select id="prov-dc" class="form-control">
              <option value="in-bom">Mumbai (Tier IV)</option>
              <option value="us-east">New York (Tier IV)</option>
              <option value="eu-central">Frankfurt (Sovereign EU)</option>
              <option value="apac">Singapore (Tier IV)</option>
            </select>
          </div>
          <div>
            <label style="font-size:0.75rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Compute Tier</label>
            <select id="prov-tier" class="form-control">
              <option value="2,4,80">Starter (2 vCPU / 4 GB / 80 GB)</option>
              <option value="4,16,200" selected>Pro VPS (4 vCPU / 16 GB / 200 GB)</option>
              <option value="16,64,1000">Cluster (16 vCPU / 64 GB / 1 TB)</option>
            </select>
          </div>
          <div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Deploy Node</button>
          </div>
        </form>
      </div>

      <div class="admin-panel-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;flex-wrap:wrap;gap:0.5rem;">
          <h3 style="margin:0;font-size:1.1rem;">Provisioned Cloud Servers &amp; Hosting Nodes (${services.length})</h3>
          <span style="font-size:0.82rem;color:var(--text-muted);">Change node status (Active / Maintenance / Suspended) in real time.</span>
        </div>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Service ID</th><th>Plan &amp; Owner</th><th>IPv4 Address</th><th>Specs</th><th>Datacenter</th><th>Operational Status</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('admin-provision-svc-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const [vcpu, ramGB, storageNVMeGB] = (document.getElementById('prov-tier')?.value || '4,16,200').split(',').map(Number);
      const { ok, data } = await adminApi('/api/admin/services', {
        method: 'POST',
        body: JSON.stringify({
          email: document.getElementById('prov-email')?.value.trim(),
          username: document.getElementById('prov-username')?.value.trim(),
          name: document.getElementById('prov-name')?.value.trim(),
          domain: document.getElementById('prov-domain')?.value.trim(),
          datacenter: document.getElementById('prov-dc')?.value || 'in-bom',
          vcpu,
          ramGB,
          storageNVMeGB
        })
      });
      if (!ok || !data?.ok) {
        showToast(data?.error || 'Could not provision server.', 'error');
        return;
      }
      showToast(`Provisioned ${data.service.serviceId} (${data.service.ipAddress})`, 'success');
      await refreshOverview();
    });

    container.querySelectorAll('.admin-svc-status-sel').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const svcId = sel.dataset.svcId;
        const { ok, data } = await adminApi(`/api/admin/services/${encodeURIComponent(svcId)}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: sel.value })
        });
        if (!ok || !data?.ok) {
          showToast(data?.error || 'Could not update service status.', 'error');
          return;
        }
        showToast(`Service ${svcId} set to ${sel.value}`, 'success');
        await refreshOverview();
      });
    });
  }

  function renderTicketsTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;
    const allTickets = overview.tickets || [];
    const filtered = allTickets.filter((t) => {
      if (ticketFilter === 'open') return t.status !== 'Resolved' && t.status !== 'Closed';
      if (ticketFilter === 'resolved') return t.status === 'Resolved' || t.status === 'Closed';
      return true;
    });
    const activeTicket = filtered.find((t) => t.ticketId === selectedAdminTicketId) || filtered[0] || null;

    const listRows = filtered.length
      ? filtered.map((t) => `
          <div class="admin-ticket-row" data-ticket-id="${escapeHtml(t.ticketId)}" style="padding:0.75rem;border-bottom:1px solid var(--border-subtle);cursor:pointer;${activeTicket && activeTicket.ticketId === t.ticketId ? 'background:var(--bg-surface);border-left:3px solid var(--color-primary);' : ''}">
            <div style="display:flex;justify-content:space-between;gap:0.5rem;">
              <strong style="font-size:0.86rem;">${escapeHtml(t.subject)}</strong>
              <span class="badge ${t.priority === 'Critical' ? 'badge-warning' : 'badge-grey'}">${escapeHtml(t.priority)}</span>
            </div>
            <div style="font-size:0.75rem;color:var(--text-muted);margin-top:3px;">
              ${escapeHtml(t.ticketId)} &middot; ${escapeHtml(t.clientName || t.email)} &middot; <strong>${escapeHtml(t.status)}</strong>
            </div>
          </div>
        `).join('')
      : `<div style="padding:1.25rem;text-align:center;color:var(--text-muted);font-size:0.84rem;">No support tickets in this view.</div>`;

    const threadHtml = activeTicket
      ? `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;margin-bottom:0.85rem;">
          <div>
            <h3 style="margin:0;font-size:1.05rem;">${escapeHtml(activeTicket.subject)}</h3>
            <div style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(activeTicket.ticketId)} &middot; ${escapeHtml(activeTicket.email)} &middot; ${escapeHtml(activeTicket.category)}</div>
          </div>
          <select id="admin-ticket-status-sel" class="form-control" style="max-width:160px;padding:0.35rem 0.6rem;font-size:0.82rem;">
            ${['Open', 'In Progress', 'Awaiting Client', 'Resolved', 'Closed']
              .map((st) => `<option value="${st}" ${activeTicket.status === st ? 'selected' : ''}>${st}</option>`)
              .join('')}
          </select>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.65rem;max-height:300px;overflow-y:auto;margin-bottom:1rem;">
          ${(activeTicket.messages || []).map((m) => `
            <div class="admin-ticket-msg ${m.senderRole === 'admin' ? 'is-staff' : 'is-client'}">
              <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--text-muted);margin-bottom:4px;">
                <strong>${escapeHtml(m.senderName)} (${m.senderRole === 'admin' ? 'NOC Staff' : 'Client'})</strong>
                <span>${escapeHtml(String(m.createdAt || '').slice(0, 16).replace('T', ' '))}</span>
              </div>
              <div style="font-size:0.85rem;white-space:pre-wrap;">${escapeHtml(m.body)}</div>
            </div>
          `).join('')}
        </div>
        <form id="admin-ticket-reply-form" style="display:flex;flex-direction:column;gap:0.6rem;">
          <textarea id="admin-ticket-reply-msg" class="form-control" rows="3" placeholder="Write NOC engineering response..." required></textarea>
          <div style="display:flex;gap:0.5rem;justify-content:flex-end;">
            <button type="submit" class="btn btn-primary btn-sm">Send NOC Reply</button>
          </div>
        </form>
      `
      : `<div style="padding:2rem;text-align:center;color:var(--text-muted);">Select a ticket from the queue to inspect and reply.</div>`;

    container.innerHTML = `
      <div class="admin-grid-2">
        <div class="admin-panel-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.85rem;flex-wrap:wrap;gap:0.5rem;">
            <h3 style="margin:0;font-size:1.05rem;">NOC Ticket Queue (${filtered.length})</h3>
            <div style="display:flex;gap:0.35rem;">
              <button type="button" class="btn btn-sm ${ticketFilter === 'all' ? 'btn-primary' : 'btn-secondary'} admin-tkt-filter" data-tf="all">All</button>
              <button type="button" class="btn btn-sm ${ticketFilter === 'open' ? 'btn-primary' : 'btn-secondary'} admin-tkt-filter" data-tf="open">Open</button>
              <button type="button" class="btn btn-sm ${ticketFilter === 'resolved' ? 'btn-primary' : 'btn-secondary'} admin-tkt-filter" data-tf="resolved">Resolved</button>
            </div>
          </div>
          <div style="max-height:440px;overflow-y:auto;">${listRows}</div>
        </div>
        <div class="admin-panel-card">${threadHtml}</div>
      </div>
    `;

    container.querySelectorAll('.admin-tkt-filter').forEach((btn) => {
      btn.addEventListener('click', () => {
        ticketFilter = btn.dataset.tf || 'all';
        renderTicketsTab();
      });
    });
    container.querySelectorAll('.admin-ticket-row').forEach((row) => {
      row.addEventListener('click', () => {
        selectedAdminTicketId = row.dataset.ticketId;
        renderTicketsTab();
      });
    });
    document.getElementById('admin-ticket-status-sel')?.addEventListener('change', async (e) => {
      if (!activeTicket) return;
      const { ok, data } = await adminApi(`/api/admin/tickets/${encodeURIComponent(activeTicket.ticketId)}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: e.target.value })
      });
      if (ok && data?.ok) {
        showToast(`Ticket ${activeTicket.ticketId} marked ${e.target.value}`, 'success');
        await refreshOverview();
      }
    });
    document.getElementById('admin-ticket-reply-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeTicket) return;
      const msg = document.getElementById('admin-ticket-reply-msg')?.value.trim();
      if (!msg) return;
      const { ok, data } = await adminApi(`/api/admin/tickets/${encodeURIComponent(activeTicket.ticketId)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ message: msg, status: 'Awaiting Client' })
      });
      if (ok && data?.ok) {
        showToast('NOC reply dispatched to client.', 'success');
        await refreshOverview();
      } else {
        showToast(data?.error || 'Could not send reply.', 'error');
      }
    });
  }

  function renderOrdersTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;

    const orderRows = overview.orders.length
      ? overview.orders
          .map(
            (o) => `
          <tr>
            <td style="font-family:var(--font-mono);font-weight:700;">#${escapeHtml(o.orderId)}</td>
            <td>${escapeHtml(o.email)}</td>
            <td>${(o.items || []).map((i) => escapeHtml(i.name)).join(', ')}</td>
            <td>${escapeHtml(o.datacenter || 'us-east')}</td>
            <td><strong>$${Number(o.totals?.totalUSD || 0).toFixed(2)}</strong></td>
            <td>
              <select class="form-control admin-order-status-sel" data-order-id="${escapeHtml(o.orderId)}" style="padding:0.3rem 0.5rem;font-size:0.78rem;min-width:170px;">
                ${['Active & Online (99.999% SLA)', 'Provisioning', 'Pending Verification', 'Suspended', 'Cancelled']
                  .map((st) => `<option value="${st}" ${o.status === st ? 'selected' : ''}>${st}</option>`)
                  .join('')}
              </select>
            </td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1.25rem;">No storefront checkout orders recorded yet.</td></tr>`;

    const subList = overview.subscribers.length
      ? overview.subscribers
          .map((s) => `<span class="badge badge-grey">${escapeHtml(s.email)}</span>`)
          .join('')
      : `<span style="font-size:0.84rem;color:var(--text-muted);">No newsletter subscribers yet.</span>`;

    container.innerHTML = `
      <div class="admin-panel-card">
        <h3 style="margin:0 0 1rem;font-size:1.1rem;">Storefront Provisioned Orders (${overview.orders.length})</h3>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Order ID</th><th>Customer</th><th>Services</th><th>Datacenter</th><th>Total (USD)</th><th>Status</th></tr></thead>
            <tbody>${orderRows}</tbody>
          </table>
        </div>
      </div>

      <div class="admin-panel-card">
        <h3 style="margin:0 0 0.75rem;font-size:1.1rem;">Newsletter Subscribers (${overview.subscribers.length})</h3>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">${subList}</div>
      </div>
    `;

    container.querySelectorAll('.admin-order-status-sel').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const orderId = sel.dataset.orderId;
        const { ok, data } = await adminApi(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: sel.value })
        });
        if (ok && data?.ok) {
          showToast(`Order #${orderId} updated.`, 'success');
          await refreshOverview();
        } else {
          showToast(data?.error || 'Could not update order status.', 'error');
        }
      });
    });
  }

  function renderAuditTab() {
    const container = document.getElementById('admin-tab-content');
    if (!container) return;
    const srv = overview.server || {};
    const logs = overview.auditLogs || [];
    const logRows = logs.length
      ? logs.map((l) => `
          <tr>
            <td style="font-family:var(--font-mono);font-size:0.78rem;">${escapeHtml(l.id)}</td>
            <td><strong>${escapeHtml(l.actor)}</strong> <span class="badge badge-grey">${escapeHtml(l.actorRole)}</span></td>
            <td style="font-family:var(--font-mono);font-size:0.8rem;">${escapeHtml(l.action)}</td>
            <td style="font-family:var(--font-mono);font-size:0.8rem;">${escapeHtml(l.target)}</td>
            <td style="font-size:0.82rem;">${escapeHtml(l.details)}</td>
            <td style="white-space:nowrap;font-size:0.78rem;color:var(--text-muted);">${escapeHtml(new Date(l.createdAt).toLocaleString())}</td>
          </tr>
        `).join('')
      : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1.5rem;">No audit events logged yet.</td></tr>`;

    container.innerHTML = `
      <div class="admin-panel-card">
        <h3 style="margin:0 0 0.85rem;font-size:1.1rem;">⚙️ System Diagnostics &amp; Runtime Health</h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0.85rem;">
          <div style="padding:0.85rem;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-surface);">
            <div style="font-size:0.72rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Server Uptime</div>
            <div style="font-size:1.1rem;font-weight:800;margin-top:4px;">${Math.floor(Number(srv.uptimeSeconds || 0) / 60)} min (${Number(srv.totalPings || 0)} pings)</div>
          </div>
          <div style="padding:0.85rem;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-surface);">
            <div style="font-size:0.72rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Maintenance Gate</div>
            <div style="font-size:1.1rem;font-weight:800;margin-top:4px;color:${srv.maintenanceMode ? '#b91c1c' : 'var(--color-emerald)'};">${srv.maintenanceMode ? 'ACTIVE' : 'LIVE / PUBLIC'}</div>
          </div>
          <div style="padding:0.85rem;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-surface);">
            <div style="font-size:0.72rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Mail Transport</div>
            <div style="font-size:1.1rem;font-weight:800;margin-top:4px;">${escapeHtml((srv.mailProvider || 'preview').toUpperCase())}</div>
          </div>
          <div style="padding:0.85rem;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-surface);">
            <div style="font-size:0.72rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Cloud Persistence</div>
            <div style="font-size:1.1rem;font-weight:800;margin-top:4px;">${srv.convex?.connected ? 'Convex Connected' : 'Local Store Active'}</div>
          </div>
        </div>
      </div>

      <div class="admin-panel-card">
        <h3 style="margin:0 0 1rem;font-size:1.1rem;">🛡️ Security &amp; Operations Audit Log (${logs.length})</h3>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Event ID</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th><th>Timestamp</th></tr></thead>
            <tbody>${logRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  /* --- INIT --- */
  function init() {
    const tabCreds = document.getElementById('admin-tab-creds');
    const tabKey = document.getElementById('admin-tab-key');
    const credsForm = document.getElementById('admin-creds-form');
    const keyForm = document.getElementById('admin-key-form');

    if (tabCreds && tabKey && credsForm && keyForm) {
      tabCreds.addEventListener('click', () => {
        tabCreds.className = 'btn btn-sm btn-primary';
        tabKey.className = 'btn btn-sm btn-ghost';
        credsForm.style.display = 'block';
        keyForm.style.display = 'none';
      });
      tabKey.addEventListener('click', () => {
        tabKey.className = 'btn btn-sm btn-primary';
        tabCreds.className = 'btn btn-sm btn-ghost';
        keyForm.style.display = 'block';
        credsForm.style.display = 'none';
      });
    }

    if (credsForm) {
      credsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await handleAdminLogin(
          {
            identifier: document.getElementById('admin-id-input').value.trim(),
            password: document.getElementById('admin-pwd-input').value
          },
          document.getElementById('admin-creds-submit')
        );
      });
    }

    if (keyForm) {
      keyForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await handleAdminLogin(
          { adminKey: document.getElementById('admin-passkey-input').value.trim() },
          document.getElementById('admin-key-submit')
        );
      });
    }

    document.getElementById('admin-refresh-btn')?.addEventListener('click', refreshOverview);
    document.getElementById('admin-signout-btn')?.addEventListener('click', handleAdminLogout);
    document.getElementById('close-admin-client-modal')?.addEventListener('click', () => {
      document.getElementById('admin-client-modal')?.close();
    });

    document.getElementById('admin-maintenance-btn')?.addEventListener('click', async () => {
      const next = !Boolean(overview.server?.maintenanceMode);
      const msg = next
        ? 'Scheduled infrastructure upgrades are underway. Please check back shortly.'
        : '';
      const { ok, data } = await adminApi('/api/admin/maintenance', {
        method: 'POST',
        body: JSON.stringify({ enabled: next, message: msg })
      });
      if (ok && data?.ok) {
        showToast(`Maintenance Mode ${next ? 'ENABLED' : 'DISABLED'}.`, next ? 'info' : 'success');
        await refreshOverview();
      } else {
        showToast(data?.error || 'Could not toggle maintenance mode.', 'error');
      }
    });

    document.getElementById('admin-export-csv-btn')?.addEventListener('click', () => {
      const rows = [['BillId', 'Client', 'Email', 'Currency', 'Total', 'BalanceDue', 'DueDate', 'Status']];
      for (const b of overview.bills || []) {
        rows.push([b.billId, b.clientName, b.email, b.currency, b.totalAmount, b.balanceDue, b.dueDate, b.status]);
      }
      const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dpweb-billing-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Exported billing report CSV.', 'success');
    });

    document.getElementById('admin-collect-due-top-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Dispatching Reminders...';
      try {
        const { ok, data } = await adminApi('/api/billing/admin/collect-due', {
          method: 'POST',
          body: JSON.stringify({ forceAll: true })
        });
        if (!ok || !data?.ok) {
          showToast(data?.error || 'Collection run failed.', 'error');
          return;
        }
        showToast(`Sent ${data.dispatched} payment collection email(s).`, 'success');
        await refreshOverview();
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });

    document.querySelectorAll('.admin-section-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab || 'collection';
        renderActiveTab();
      });
    });

    checkHealth();
    restoreAdminSession();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
