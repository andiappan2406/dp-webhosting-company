/* ==========================================================================
   DP HOSTING & DOMAINS - MAIL-BASED AUTH & RENDER KEEP-ALIVE ENGINE
   Handles Email OTP Sign-In, Session Persistence, Render Free-Tier Wake/Ping
   ========================================================================== */

const AuthEngine = (() => {
  const TOKEN_KEY = 'dp_auth_token';
  const USER_KEY = 'dp_auth_user';
  const API_BASE_KEY = 'dp_api_base';
  const KEEP_ALIVE_MS = 10 * 60 * 1000; // 10 min active-tab heartbeat (Render sleeps at 15 min)

  let currentUser = null;
  let currentOrders = [];
  let currentDomains = [];
  let currentInvoices = [];
  let currentBills = [];
  let currentServices = [];
  let currentDnsZones = [];
  let currentDatabases = [];
  let currentMailboxes = [];
  let currentBackups = [];
  let currentTickets = [];
  let serverConfig = null;
  let selectedDnsDomain = '';
  let selectedTicketId = '';
  let fileSearchFilter = '';
  let authTab = 'password'; // 'password' | 'otp'
  let consoleTab = 'overview'; // 'overview' | 'servers' | 'domains' | 'databases' | 'files' | 'support'
  let selectedFileName = 'index.html';
  let clientFiles = [];
  let clientFilesRoot = '';
  let clientFilesLoaded = false;
  let clientFilesLoading = false;
  let pendingEmail = '';
  let resendTimer = null;
  let keepAliveInterval = null;
  let serverState = {
    status: 'checking', // 'checking' | 'waking' | 'awake' | 'offline'
    latencyMs: null,
    uptimeSeconds: null,
    totalPings: null,
    mailProvider: null,
    lastCheckedAt: null
  };

  function getApiBase() {
    if (typeof window.DP_API_BASE === 'string' && window.DP_API_BASE.trim()) {
      return window.DP_API_BASE.trim().replace(/\/+$/, '');
    }
    const meta = document.querySelector('meta[name="dp-api-base"]');
    if (meta && meta.content && meta.content.trim()) {
      return meta.content.trim().replace(/\/+$/, '');
    }
    const stored = localStorage.getItem(API_BASE_KEY);
    if (stored && stored.trim()) {
      return stored.trim().replace(/\/+$/, '');
    }
    return '';
  }

  function setCustomApiBase(url) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(API_BASE_KEY, clean);
    } else {
      localStorage.removeItem(API_BASE_KEY);
    }
    wakeServer({ manual: true });
  }

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  function setSession(token, user) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    if (user) {
      currentUser = user;
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    }
    updatePortalButtonUI();
  }

  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    currentUser = null;
    currentOrders = [];
    currentDomains = [];
    currentInvoices = [];
    currentBills = [];
    clientFiles = [];
    clientFilesRoot = '';
    clientFilesLoaded = false;
    updatePortalButtonUI();
  }

  function getCurrentUser() {
    return currentUser;
  }

  /**
   * Fetch wrapper with cold-start retry/backoff for Render Free Tier (which takes ~25-50s to wake from sleep).
   */
  async function apiFetch(endpoint, options = {}, { retries = 2, onWakeStatus } = {}) {
    const base = getApiBase();
    const url = `${base}${endpoint}`;
    const token = getToken();

    const headers = Object.assign(
      { 'Content-Type': 'application/json' },
      options.headers || {}
    );
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const fetchOpts = {
      method: options.method || 'GET',
      headers,
      credentials: 'include',
      body: options.body
    };

    const retryDelays = [3500, 7000, 12000];

    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timeoutMs = attempt === 0 ? 15000 : 25000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const resp = await fetch(url, { ...fetchOpts, signal: controller.signal });
        clearTimeout(timer);

        // Render cold-start / proxy sleeping responses
        if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt < retries) {
          setServerStatus('waking');
          if (onWakeStatus) onWakeStatus(attempt + 1);
          await wait(retryDelays[attempt] || 5000);
          continue;
        }

        const contentType = resp.headers.get('content-type') || '';
        const data = contentType.includes('application/json') ? await resp.json() : {};
        return { ok: resp.ok, status: resp.status, data };
      } catch (err) {
        clearTimeout(timer);
        if (attempt < retries) {
          setServerStatus('waking');
          if (onWakeStatus) onWakeStatus(attempt + 1);
          await wait(retryDelays[attempt] || 4000);
          continue;
        }
        throw err;
      }
    }
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /* --- RENDER KEEP-ALIVE & WAKE ENGINE --- */
  async function wakeServer({ manual = false } = {}) {
    const start = performance.now();
    if (manual) {
      setServerStatus('waking');
    }

    try {
      const { ok, data } = await apiFetch('/api/health', {}, {
        retries: 3,
        onWakeStatus: () => setServerStatus('waking')
      });

      if (ok && data && data.ok) {
        const latencyMs = Math.round(performance.now() - start);
        serverState = {
          status: 'awake',
          latencyMs,
          uptimeSeconds: data.uptimeSeconds ?? 0,
          totalPings: data.totalPings ?? 1,
          mailProvider: data.mailProvider || 'preview',
          lastCheckedAt: new Date().toLocaleTimeString()
        };
        renderServerStatusUI();
        if (manual) {
          CartEngine.showToast(`Render server awake (${latencyMs}ms)`, 'success');
        }
        return true;
      }
    } catch {
      serverState.status = 'offline';
      renderServerStatusUI();
      if (manual) {
        CartEngine.showToast('Server unreachable. Check Render URL or start Node backend.', 'warning');
      }
    }
    return false;
  }

  async function sendHeartbeatPing() {
    if (document.visibilityState !== 'visible') return;
    try {
      const start = performance.now();
      const { ok, data } = await apiFetch('/api/ping', {}, { retries: 1 });
      if (ok && data && data.pong) {
        serverState.status = 'awake';
        serverState.latencyMs = Math.round(performance.now() - start);
        serverState.uptimeSeconds = data.uptimeSeconds ?? serverState.uptimeSeconds;
        serverState.totalPings = data.totalPings ?? serverState.totalPings;
        serverState.lastCheckedAt = new Date().toLocaleTimeString();
        renderServerStatusUI();
      }
    } catch {
      // Quietly handle transient sleep; next user action will auto-wake
    }
  }

  function setServerStatus(status) {
    serverState.status = status;
    renderServerStatusUI();
  }

  function formatUptime(sec) {
    if (sec === null || sec === undefined) return '—';
    if (sec < 60) return `${sec}s`;
    const mins = Math.floor(sec / 60);
    if (mins < 60) return `${mins}m ${sec % 60}s`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }

  function renderServerStatusUI() {
    const footerPill = document.getElementById('render-server-pill');
    const portalStatusEl = document.getElementById('portal-server-telemetry');

    const map = {
      checking: { dot: '#f59e0b', label: 'Checking Render Cloud...' },
      waking: { dot: '#f59e0b', label: 'Waking Free Server...' },
      awake: {
        dot: '#10b981',
        label: `Render Server Awake (${serverState.latencyMs ?? 0}ms)`
      },
      offline: { dot: '#9ca3af', label: 'Static Mode (Connect Render API)' }
    };
    const info = map[serverState.status] || map.checking;

    if (footerPill) {
      footerPill.innerHTML = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${info.dot};"></span> <span>${info.label}</span>`;
    }

    if (portalStatusEl) {
      portalStatusEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <div style="font-size:0.76rem;color:var(--text-muted);text-transform:uppercase;font-weight:700;">Render Free-Plan Server</div>
            <div style="font-weight:700;font-size:0.9rem;display:flex;align-items:center;gap:6px;margin-top:2px;">
              <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${info.dot};"></span>
              <span>${info.label}</span>
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
              Uptime: <strong>${formatUptime(serverState.uptimeSeconds)}</strong> • Pings: <strong>${serverState.totalPings ?? '—'}</strong> • Mail: <strong>${serverState.mailProvider || '—'}</strong>
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="portal-ping-now-btn">Ping Server</button>
        </div>
      `;
      const pingBtn = document.getElementById('portal-ping-now-btn');
      if (pingBtn) {
        pingBtn.addEventListener('click', () => wakeServer({ manual: true }));
      }
    }

    const homeTelemetryEl = document.getElementById('home-server-telemetry');
    if (homeTelemetryEl) {
      homeTelemetryEl.innerHTML = `
        <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${info.dot};"></span>
        <span>${info.label}</span>
        <span style="opacity:0.75;">• Uptime ${formatUptime(serverState.uptimeSeconds)}</span>
      `;
    }
  }

  /* --- AUTHENTICATION LIFECYCLE --- */
  async function restoreSession() {
    const cachedUser = localStorage.getItem(USER_KEY);
    if (cachedUser) {
      try {
        currentUser = JSON.parse(cachedUser);
        updatePortalButtonUI();
        renderHomeConsole();
      } catch {
        clearSession();
      }
    }

    try {
      const { ok, data } = await apiFetch('/api/auth/me', {}, { retries: 1 });
      if (ok && data && data.authenticated && data.user) {
        currentUser = data.user;
        currentOrders = Array.isArray(data.orders) ? data.orders : [];
        currentDomains = Array.isArray(data.domains) ? data.domains : [];
        currentInvoices = Array.isArray(data.invoices) ? data.invoices : [];
        currentBills = Array.isArray(data.bills) ? data.bills : [];
        localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
        updatePortalButtonUI();
        renderHomeConsole();
        refreshOrders();
      } else if (data && data.authenticated === false) {
        clearSession();
        renderHomeConsole();
      }
    } catch {
      // Keep cached display until server wakes
    }
  }

  function updatePortalButtonUI() {
    const btn = document.getElementById('open-login-btn');
    if (!btn) return;

    if (currentUser && currentUser.email) {
      const shortName = currentUser.name || currentUser.email.split('@')[0];
      btn.innerHTML = `<span style="color:var(--color-emerald);">●</span> <span>${escapeHtml(shortName.slice(0, 14))}</span>`;
      btn.title = `Signed in as ${currentUser.email}`;
    } else {
      btn.innerHTML = '<span>Client Portal</span>';
      btn.title = 'Sign in with Email';
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* --- PORTAL MODAL & HOME CONSOLE RENDERING --- */
  function openPortalModal() {
    if (currentUser) {
      const modal = document.getElementById('login-modal');
      if (modal && modal.open) modal.close();
      renderHomeConsole();
      const section = document.getElementById('client-console-section');
      if (section) {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      refreshOrders();
      return;
    }

    const modal = document.getElementById('login-modal');
    if (!modal) return;
    renderPortalModalBody();
    modal.showModal();
  }

  async function refreshOrders() {
    try {
      const { ok, data } = await apiFetch('/api/orders', {}, { retries: 1 });
      if (ok && data && Array.isArray(data.orders)) {
        currentOrders = data.orders;
        if (Array.isArray(data.domains)) currentDomains = data.domains;
        if (Array.isArray(data.invoices)) currentInvoices = data.invoices;
        if (Array.isArray(data.bills)) currentBills = data.bills;
        if (Array.isArray(data.services)) currentServices = data.services;
        if (Array.isArray(data.dnsZones)) {
          currentDnsZones = data.dnsZones;
          if (!selectedDnsDomain && currentDnsZones[0]) {
            selectedDnsDomain = currentDnsZones[0].domain;
          }
        }
        if (Array.isArray(data.databases)) currentDatabases = data.databases;
        if (Array.isArray(data.mailboxes)) currentMailboxes = data.mailboxes;
        if (Array.isArray(data.backups)) currentBackups = data.backups;
        if (Array.isArray(data.tickets)) {
          currentTickets = data.tickets;
          if (!selectedTicketId && currentTickets[0]) {
            selectedTicketId = currentTickets[0].ticketId;
          }
        }
        if (data.config) serverConfig = data.config;
        renderHomeConsole();
        renderPortalModalBody();
      }
    } catch {
      // Ignore if offline
    }
  }

  function renderPortalModalBody() {
    const container = document.getElementById('portal-modal-body');
    const titleEl = document.getElementById('login-title');
    if (!container) return;

    if (currentUser) {
      if (titleEl) titleEl.textContent = 'Executive Client Console';
      const domainsHtml = currentDomains.length
        ? currentDomains
            .map(
              (d) => `
            <div style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:0.65rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                <strong style="font-size:0.95rem;color:var(--color-primary);">🌐 ${escapeHtml(d.domain)}</strong>
                <span class="badge badge-success">${escapeHtml(d.status || 'Active')}</span>
              </div>
            </div>`
            )
            .join('')
        : '';

      const billsHtml = currentBills.length
        ? currentBills
            .map((b) => {
              const isPaid = b.status === 'Paid';
              const cur = b.currency || 'INR';
              const amtFormatted = new Intl.NumberFormat(cur === 'INR' ? 'en-IN' : 'en-US', {
                style: 'currency',
                currency: cur,
                minimumFractionDigits: cur === 'JPY' || cur === 'KRW' ? 0 : 2
              }).format(Number(isPaid ? b.totalAmount : b.balanceDue ?? b.totalAmount));
              return `
            <div style="background:${isPaid ? 'var(--bg-surface)' : '#fef9eb'};border:1px solid ${isPaid ? 'var(--border-subtle)' : '#ebd089'};border-radius:var(--radius-sm);padding:0.8rem;margin-bottom:0.55rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.84rem;">${escapeHtml(b.billId)}</strong>
                <div style="display:flex;align-items:center;gap:0.4rem;">
                  <span style="font-size:0.74rem;color:var(--text-muted);">Due: ${escapeHtml(b.dueDate)}</span>
                  <span class="badge ${isPaid ? 'badge-success' : b.status === 'Overdue' ? 'badge-primary' : 'badge-grey'}" style="font-size:0.68rem;">${escapeHtml(b.status)}</span>
                </div>
              </div>
              <div style="font-size:0.84rem;color:var(--text-primary);margin-top:4px;font-weight:600;">
                ${escapeHtml(b.description)}
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;gap:0.5rem;flex-wrap:wrap;">
                <strong style="color:var(--color-primary);font-size:0.9rem;">${escapeHtml(amtFormatted)}</strong>
                ${!isPaid
                  ? `<button type="button" class="btn btn-primary btn-sm portal-pay-bill-btn" data-bill-id="${escapeHtml(b.billId)}" data-token="${escapeHtml(b.paymentToken || '')}">Pay Now &rarr;</button>`
                  : `<button type="button" class="btn btn-secondary btn-sm portal-email-inv-btn" data-inv-id="${escapeHtml(b.billId)}">Email Receipt</button>`}
              </div>
            </div>`;
            })
            .join('')
        : '';

      const invoicesTotal = currentInvoices.reduce((sum, inv) => sum + Number(inv.totalINR || 0), 0);
      const invoicesHtml = currentInvoices.length
        ? currentInvoices
            .map(
              (inv) => `
            <div style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.8rem;margin-bottom:0.55rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.84rem;">${escapeHtml(inv.invoiceId)}</strong>
                <div style="display:flex;align-items:center;gap:0.4rem;">
                  <span style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(inv.date)}</span>
                  <span class="badge badge-success" style="font-size:0.68rem;">✓ ${escapeHtml(inv.status || 'Paid')}</span>
                </div>
              </div>
              <div style="font-size:0.84rem;color:var(--text-primary);margin-top:4px;font-weight:600;">
                ${escapeHtml(inv.description)} <span style="font-weight:500;color:var(--text-muted);">(${escapeHtml(inv.duration)})</span>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.76rem;color:var(--text-muted);margin-top:4px;flex-wrap:wrap;gap:0.35rem;">
                <span>${escapeHtml(inv.paymentMethod)} • Taxable ₹${Number(inv.taxableINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })} + GST ₹${Number(inv.taxINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                <div style="display:flex;align-items:center;gap:0.45rem;">
                  <strong style="color:var(--text-primary);font-size:0.85rem;">₹${Number(inv.totalINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>
                  <button type="button" class="btn btn-secondary btn-sm portal-email-inv-btn" data-inv-id="${escapeHtml(inv.invoiceId)}" style="padding:0.2rem 0.5rem;font-size:0.7rem;">Email Copy</button>
                </div>
              </div>
            </div>`
            )
            .join('')
        : '';

      const ordersHtml = currentOrders.length
        ? currentOrders
            .slice(0, 5)
            .map(
              (o) => `
            <div style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:0.65rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.88rem;">#${escapeHtml(o.orderId)}</strong>
                <span class="badge badge-success">${escapeHtml(o.status || 'Active')}</span>
              </div>
              <div style="font-size:0.84rem;color:var(--text-primary);margin-top:4px;font-weight:600;">
                ${(o.items || []).map((i) => escapeHtml(i.name)).join(', ')}
              </div>
              <div style="display:flex;justify-content:space-between;font-size:0.78rem;color:var(--text-muted);margin-top:4px;">
                <span>Region: ${escapeHtml(o.datacenter || 'us-east')}</span>
                <strong>${CartEngine.formatPrice(Number(o.totals?.totalUSD || 0))}</strong>
              </div>
            </div>`
            )
            .join('')
        : `<div style="padding:1rem;background:var(--bg-surface);border:1px dashed var(--border-strong);border-radius:var(--radius-sm);font-size:0.85rem;color:var(--text-muted);text-align:center;">
            No active provisioned orders yet. Add a domain or cloud plan to provision!
          </div>`;

      container.innerHTML = `
        <div style="background:var(--color-rose-50);border:1px solid var(--color-rose-200);border-radius:var(--radius-md);padding:1rem;margin-bottom:1.15rem;display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <div style="font-weight:800;font-size:1rem;color:var(--text-primary);">${escapeHtml(currentUser.name || 'Executive Client')}</div>
            <div style="font-size:0.84rem;color:var(--text-secondary);">
              ${currentUser.username ? `ID: <strong>${escapeHtml(currentUser.username)}</strong> • ` : ''}${escapeHtml(currentUser.email || '')}
            </div>
            ${currentUser.phone ? `<div style="font-size:0.76rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(currentUser.phone)}${currentUser.address ? ` • ${escapeHtml(currentUser.address)}` : ''}</div>` : ''}
          </div>
          <span class="badge badge-success">✓ Authenticated</span>
        </div>

        ${billsHtml ? `
        <div style="margin-bottom:1.15rem;">
          <div style="font-size:0.8rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.5rem;">
            Billing Notices &amp; Due Collection (${currentBills.length})
          </div>
          <div style="max-height:195px;overflow-y:auto;">${billsHtml}</div>
        </div>` : ''}

        ${domainsHtml ? `
        <div style="margin-bottom:1.15rem;">
          <div style="font-size:0.8rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.5rem;">
            Registered Client Domains (${currentDomains.length})
          </div>
          <div style="max-height:175px;overflow-y:auto;">${domainsHtml}</div>
        </div>` : ''}

        ${invoicesHtml ? `
        <div style="margin-bottom:1.15rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
            <span style="font-size:0.8rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);">
              Invoice History (${currentInvoices.length})
            </span>
            <span style="font-size:0.78rem;font-weight:700;color:var(--color-emerald);">
              Total Settled: ₹${invoicesTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })} (Due ₹0.00)
            </span>
          </div>
          <div style="max-height:210px;overflow-y:auto;">${invoicesHtml}</div>
        </div>` : ''}

        <div style="margin-bottom:1.15rem;">
          <div style="font-size:0.8rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.5rem;">
            New Portal Orders (${currentOrders.length})
          </div>
          <div style="max-height:160px;overflow-y:auto;">${ordersHtml}</div>
        </div>

        <div id="portal-server-telemetry" style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:1.15rem;"></div>

        <div style="display:flex;gap:0.75rem;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary" id="portal-signout-btn" style="flex:1;">Sign Out</button>
          <button type="button" class="btn btn-primary" onclick="document.getElementById('login-modal').close()" style="flex:1;">Continue Browsing</button>
        </div>
      `;

      renderServerStatusUI();
      const signoutBtn = document.getElementById('portal-signout-btn');
      if (signoutBtn) {
        signoutBtn.addEventListener('click', handleSignOut);
      }
      container.querySelectorAll('.portal-pay-bill-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (typeof BillingEngine !== 'undefined') {
            document.getElementById('login-modal')?.close();
            BillingEngine.openPayBillModal(btn.dataset.billId, btn.dataset.token);
          }
        });
      });
      container.querySelectorAll('.portal-email-inv-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (typeof BillingEngine !== 'undefined') {
            BillingEngine.emailInvoiceCopy(btn.dataset.invId);
          }
        });
      });
      return;
    }

    // Signed-out: Dual Client ID/Password + Mail OTP Flow
    if (titleEl) titleEl.textContent = 'Client Portal Sign In';
    const isPasswordTab = authTab === 'password';
    container.innerHTML = `
      <div style="display:flex;gap:0.4rem;background:var(--bg-surface-alt);padding:0.3rem;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);margin-bottom:1.15rem;">
        <button type="button" id="tab-auth-password" class="btn btn-sm ${isPasswordTab ? 'btn-primary' : 'btn-ghost'}" style="flex:1;border:none;">
          Client ID / Password
        </button>
        <button type="button" id="tab-auth-otp" class="btn btn-sm ${!isPasswordTab ? 'btn-primary' : 'btn-ghost'}" style="flex:1;border:none;">
          Email Code (OTP)
        </button>
      </div>

      <!-- TAB 1: Client ID / Password Login -->
      <div id="pane-auth-password" style="display:${isPasswordTab ? 'block' : 'none'};">
        <p style="font-size:0.86rem;color:var(--text-secondary);margin-bottom:1rem;">
          Sign in with your assigned dpweb Client ID or corporate email and password.
        </p>
        <form id="auth-password-form">
          <div style="margin-bottom:0.9rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">Client ID or Email</label>
            <input type="text" class="form-control" id="auth-login-id" placeholder="Enter Client ID or Email" autocomplete="username" required>
          </div>
          <div style="margin-bottom:1.1rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">Password</label>
            <input type="password" class="form-control" id="auth-login-password" placeholder="••••••••••••" autocomplete="current-password" required>
          </div>
          <button type="submit" class="btn btn-primary" id="auth-password-submit-btn" style="width:100%;padding:0.85rem;">
            Sign In to Client Portal
          </button>
        </form>
      </div>

      <!-- TAB 2: Mail-Based OTP Login -->
      <div id="pane-auth-otp" style="display:${!isPasswordTab ? 'block' : 'none'};">
        <p style="font-size:0.86rem;color:var(--text-secondary);margin-bottom:1rem;">
          Enter your email address to receive an instant 6-digit verification code from our Render authentication server.
        </p>

        <!-- Step 1: Request Email Code -->
        <form id="auth-email-form">
          <div style="margin-bottom:0.9rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">Full Name (Optional)</label>
            <input type="text" class="form-control" id="auth-name-input" placeholder="Alex Vance" autocomplete="name">
          </div>
          <div style="margin-bottom:1rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">Email Address</label>
            <input type="email" class="form-control" id="auth-email-input" placeholder="cto@enterprise.com" value="${escapeHtml(pendingEmail)}" autocomplete="email" inputmode="email" required>
          </div>
          <button type="submit" class="btn btn-primary" id="auth-send-code-btn" style="width:100%;padding:0.85rem;">
            Send Verification Code
          </button>
        </form>

        <!-- Step 2: Enter 6-Digit Code -->
        <form id="auth-otp-form" style="display:none;">
          <div style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:1rem;font-size:0.84rem;">
            Code dispatched to <strong id="auth-sent-email-label"></strong>
            <button type="button" id="auth-change-email-btn" style="background:transparent;color:var(--color-primary);font-weight:700;cursor:pointer;margin-left:6px;text-decoration:underline;">Change</button>
          </div>

          <div id="auth-preview-banner" style="display:none;background:var(--color-rose-50);border:1px solid var(--color-rose-200);border-radius:var(--radius-sm);padding:0.8rem;margin-bottom:1rem;font-size:0.83rem;color:#08241a;"></div>

          <div style="margin-bottom:1rem;">
            <label style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:4px;">6-Digit Email Code</label>
            <input type="text" class="form-control" id="auth-otp-input" placeholder="123456" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" style="font-family:var(--font-mono);font-size:1.25rem;letter-spacing:0.3em;text-align:center;font-weight:700;" required>
          </div>

          <button type="submit" class="btn btn-primary" id="auth-verify-btn" style="width:100%;padding:0.85rem;">
            Verify &amp; Sign In
          </button>

          <div style="text-align:center;margin-top:0.85rem;">
            <button type="button" id="auth-resend-btn" style="background:transparent;color:var(--color-primary);font-weight:600;font-size:0.82rem;cursor:pointer;">
              Resend verification code
            </button>
          </div>
        </form>
      </div>

      <div id="portal-server-telemetry" style="background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.85rem;margin-top:1.25rem;"></div>

      <details style="margin-top:0.85rem;font-size:0.8rem;color:var(--text-muted);">
        <summary style="cursor:pointer;font-weight:600;">Connecting a separate Render Backend URL?</summary>
        <div style="margin-top:0.6rem;display:flex;gap:0.4rem;">
          <input type="url" class="form-control" id="custom-render-url-input" placeholder="https://your-app.onrender.com" value="${escapeHtml(getApiBase())}" style="font-size:0.8rem;padding:0.45rem 0.7rem;">
          <button type="button" class="btn btn-secondary btn-sm" id="save-render-url-btn">Save</button>
        </div>
      </details>
    `;

    renderServerStatusUI();
    bindAuthFormHandlers();
  }

  function bindAuthFormHandlers() {
    const tabPwd = document.getElementById('tab-auth-password');
    const tabOtp = document.getElementById('tab-auth-otp');
    const pwdForm = document.getElementById('auth-password-form');
    const emailForm = document.getElementById('auth-email-form');
    const otpForm = document.getElementById('auth-otp-form');
    const changeEmailBtn = document.getElementById('auth-change-email-btn');
    const resendBtn = document.getElementById('auth-resend-btn');
    const saveUrlBtn = document.getElementById('save-render-url-btn');

    if (tabPwd) {
      tabPwd.addEventListener('click', () => {
        authTab = 'password';
        renderPortalModalBody();
      });
    }

    if (tabOtp) {
      tabOtp.addEventListener('click', () => {
        authTab = 'otp';
        renderPortalModalBody();
      });
    }

    if (pwdForm) {
      pwdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await loginWithPassword();
      });
    }

    if (emailForm) {
      emailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await requestOtp();
      });
    }

    if (otpForm) {
      otpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await verifyOtp();
      });
    }

    if (changeEmailBtn) {
      changeEmailBtn.addEventListener('click', () => {
        if (otpForm) otpForm.style.display = 'none';
        if (emailForm) emailForm.style.display = 'block';
      });
    }

    if (resendBtn) {
      resendBtn.addEventListener('click', () => requestOtp(true));
    }

    if (saveUrlBtn) {
      saveUrlBtn.addEventListener('click', () => {
        const input = document.getElementById('custom-render-url-input');
        setCustomApiBase(input ? input.value : '');
        CartEngine.showToast('Render backend URL updated. Waking server...', 'info');
      });
    }
  }

  async function loginWithPassword() {
    const idInput = document.getElementById('auth-login-id');
    const pwdInput = document.getElementById('auth-login-password');
    const submitBtn = document.getElementById('auth-password-submit-btn');

    const identifier = idInput ? idInput.value.trim() : '';
    const password = pwdInput ? pwdInput.value : '';
    if (!identifier || !password) return;

    const originalText = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing In...';
    }

    try {
      const { ok, data } = await apiFetch(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ identifier, password })
        },
        {
          retries: 3,
          onWakeStatus: () => {
            if (submitBtn) submitBtn.textContent = 'Waking Render Server...';
          }
        }
      );

      if (!ok || !data.ok) {
        CartEngine.showToast(data?.error || 'Invalid Client ID or password.', 'error');
        return;
      }

      setSession(data.token, data.user);
      currentOrders = Array.isArray(data.orders) ? data.orders : [];
      currentDomains = Array.isArray(data.domains) ? data.domains : [];
      currentInvoices = Array.isArray(data.invoices) ? data.invoices : [];
      currentBills = Array.isArray(data.bills) ? data.bills : [];
      CartEngine.showToast(`Welcome back, ${data.user.name || data.user.username}!`, 'success');
      document.getElementById('login-modal')?.close();
      renderHomeConsole();
      refreshOrders();
      document.getElementById('client-console-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      CartEngine.showToast('Unable to reach authentication server.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
      }
    }
  }

  async function requestOtp(isResend = false) {
    const emailInput = document.getElementById('auth-email-input');
    const nameInput = document.getElementById('auth-name-input');
    const sendBtn = document.getElementById('auth-send-code-btn');
    const resendBtn = document.getElementById('auth-resend-btn');
    const emailForm = document.getElementById('auth-email-form');
    const otpForm = document.getElementById('auth-otp-form');
    const sentLabel = document.getElementById('auth-sent-email-label');
    const previewBanner = document.getElementById('auth-preview-banner');
    const otpInput = document.getElementById('auth-otp-input');

    const email = (emailInput ? emailInput.value : pendingEmail).trim().toLowerCase();
    const name = nameInput ? nameInput.value.trim() : '';
    if (!email) return;

    pendingEmail = email;
    const activeBtn = isResend ? resendBtn : sendBtn;
    const originalText = activeBtn ? activeBtn.textContent : '';

    if (activeBtn) {
      activeBtn.disabled = true;
      activeBtn.textContent = 'Sending via Render Server...';
    }

    try {
      const { ok, data } = await apiFetch(
        '/api/auth/request-otp',
        {
          method: 'POST',
          body: JSON.stringify({ email, name })
        },
        {
          retries: 3,
          onWakeStatus: () => {
            if (activeBtn) activeBtn.textContent = 'Waking Render Free Server...';
          }
        }
      );

      if (!ok) {
        CartEngine.showToast(data?.error || 'Could not send verification code.', 'error');
        return;
      }

      if (emailForm) emailForm.style.display = 'none';
      if (otpForm) otpForm.style.display = 'block';
      if (sentLabel) sentLabel.textContent = email;

      if (previewBanner) {
        if (data.devPreviewCode) {
          previewBanner.style.display = 'block';
          previewBanner.innerHTML = `
            <strong>Mail Preview Mode:</strong> Use code <strong style="font-family:var(--font-mono);font-size:1rem;">${escapeHtml(data.devPreviewCode)}</strong>.
            <div style="font-size:0.74rem;margin-top:3px;opacity:0.9;">Add <code>RESEND_API_KEY</code> or <code>BREVO_API_KEY</code> in Render Env Vars to send live inbox emails.</div>
          `;
        } else {
          previewBanner.style.display = 'none';
        }
      }

      if (otpInput) {
        otpInput.value = '';
        otpInput.focus();
      }
      startResendCooldown(45);
      CartEngine.showToast(data.message || 'Verification code ready!', 'success');
    } catch {
      CartEngine.showToast('Unable to reach Render server. Please verify the backend is running.', 'error');
    } finally {
      if (activeBtn) {
        activeBtn.disabled = false;
        activeBtn.textContent = originalText;
      }
    }
  }

  function startResendCooldown(seconds) {
    const resendBtn = document.getElementById('auth-resend-btn');
    if (!resendBtn) return;
    if (resendTimer) clearInterval(resendTimer);

    let remaining = seconds;
    resendBtn.disabled = true;
    resendBtn.textContent = `Resend code in ${remaining}s`;

    resendTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(resendTimer);
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend verification code';
      } else {
        resendBtn.textContent = `Resend code in ${remaining}s`;
      }
    }, 1000);
  }

  async function verifyOtp() {
    const otpInput = document.getElementById('auth-otp-input');
    const verifyBtn = document.getElementById('auth-verify-btn');
    const code = otpInput ? otpInput.value.trim() : '';

    if (!/^\d{6}$/.test(code)) {
      CartEngine.showToast('Enter the 6-digit verification code.', 'warning');
      return;
    }

    if (verifyBtn) {
      verifyBtn.disabled = true;
      verifyBtn.textContent = 'Verifying...';
    }

    try {
      const { ok, data } = await apiFetch(
        '/api/auth/verify-otp',
        {
          method: 'POST',
          body: JSON.stringify({ email: pendingEmail, code })
        },
        { retries: 2 }
      );

      if (!ok || !data.ok) {
        CartEngine.showToast(data?.error || 'Invalid verification code.', 'error');
        return;
      }

      if (resendTimer) clearInterval(resendTimer);
      setSession(data.token, data.user);
      currentOrders = Array.isArray(data.orders) ? data.orders : [];
      currentDomains = Array.isArray(data.domains) ? data.domains : [];
      currentInvoices = Array.isArray(data.invoices) ? data.invoices : [];
      currentBills = Array.isArray(data.bills) ? data.bills : [];
      CartEngine.showToast(`Signed in as ${data.user.email}`, 'success');
      document.getElementById('login-modal')?.close();
      renderHomeConsole();
      refreshOrders();
      document.getElementById('client-console-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      CartEngine.showToast('Verification failed — server unreachable.', 'error');
    } finally {
      if (verifyBtn) {
        verifyBtn.disabled = false;
        verifyBtn.textContent = 'Verify & Sign In';
      }
    }
  }

  async function handleSignOut() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' }, { retries: 0 });
    } catch {
      // Clear local session regardless
    }
    clearSession();
    CartEngine.showToast('Signed out of Client Portal.', 'info');
    renderHomeConsole();
    renderPortalModalBody();
  }

  /* --- PER-CLIENT REAL DISK FILE MANAGER & CONFIGURATION --- */
  function getClientKeySuffix() {
    return (currentUser && (currentUser.username || currentUser.email || 'default')).toLowerCase();
  }

  async function loadClientFiles(force = false) {
    if (!currentUser || clientFilesLoading) return;
    if (clientFilesLoaded && !force) return;
    clientFilesLoading = true;
    try {
      const { ok, data } = await apiFetch('/api/client/files', {}, { retries: 1 });
      if (ok && data && Array.isArray(data.files)) {
        clientFiles = data.files;
        clientFilesRoot = data.rootPath || '';
        clientFilesLoaded = true;
        if (!clientFiles.some((f) => f.name === selectedFileName)) {
          selectedFileName = clientFiles[0]?.name || '';
        }
        renderHomeConsole();
      }
    } catch {
      CartEngine.showToast('Unable to load server files.', 'error');
    } finally {
      clientFilesLoading = false;
    }
  }

  async function saveServerFile(filename, content) {
    try {
      const { ok, data } = await apiFetch(
        '/api/client/files',
        {
          method: 'POST',
          body: JSON.stringify({ filename, content })
        },
        { retries: 1 }
      );
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Could not save file.', 'error');
        return false;
      }
      clientFiles = Array.isArray(data.files) ? data.files : clientFiles;
      clientFilesLoaded = true;
      selectedFileName = filename;
      renderHomeConsole();
      CartEngine.showToast(`Saved ${filename} to server`, 'success');
      return true;
    } catch {
      CartEngine.showToast('Failed to save file to server.', 'error');
      return false;
    }
  }

  async function deleteServerFile(filename) {
    try {
      const { ok, data } = await apiFetch(
        `/api/client/files/${encodeURIComponent(filename)}`,
        { method: 'DELETE' },
        { retries: 1 }
      );
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Could not delete file.', 'error');
        return false;
      }
      clientFiles = Array.isArray(data.files) ? data.files : [];
      clientFilesLoaded = true;
      selectedFileName = clientFiles[0]?.name || '';
      renderHomeConsole();
      CartEngine.showToast(`Deleted ${filename}`, 'info');
      return true;
    } catch {
      CartEngine.showToast('Failed to delete file from server.', 'error');
      return false;
    }
  }

  function getDefaultConfig() {
    const d0 = currentDomains[0] || {};
    return {
      phpVersion: '8.3',
      nodeRuntime: 'Node.js 22 LTS',
      litespeedCache: true,
      http3Brotli: true,
      forceHttps: true,
      backupSchedule: 'Daily (02:00 UTC)',
      whoisPrivacy: d0.whoisPrivacy !== false,
      registrarLock: d0.registrarLock !== false,
      autoRenew: true,
      sshAccess: true,
      ns1: (d0.nameservers && d0.nameservers[0]) || 'ns1.dphost.com',
      ns2: (d0.nameservers && d0.nameservers[1]) || 'ns2.dphost.com'
    };
  }

  function getClientConfig() {
    if (serverConfig) return Object.assign(getDefaultConfig(), serverConfig);
    const key = `dp_client_config_${getClientKeySuffix()}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) return Object.assign(getDefaultConfig(), JSON.parse(raw));
    } catch {}
    return getDefaultConfig();
  }

  function saveClientConfig(cfg) {
    serverConfig = cfg;
    const key = `dp_client_config_${getClientKeySuffix()}`;
    localStorage.setItem(key, JSON.stringify(cfg));
  }

  async function saveServerConfigToBackend(cfg) {
    saveClientConfig(cfg);
    try {
      const { ok, data } = await apiFetch('/api/client/config', {
        method: 'PUT',
        body: JSON.stringify(cfg)
      }, { retries: 1 });
      if (ok && data?.config) {
        serverConfig = data.config;
      }
      CartEngine.showToast('Server & domain configuration saved to cloud!', 'success');
    } catch {
      CartEngine.showToast('Saved locally (server offline).', 'info');
    }
  }

  async function handleServiceAction(serviceId, action) {
    try {
      const { ok, data } = await apiFetch(`/api/client/services/${encodeURIComponent(serviceId)}/action`, {
        method: 'POST',
        body: JSON.stringify({ action })
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Action failed.', 'error');
        return;
      }
      currentServices = currentServices.map((s) => (s.serviceId === serviceId ? data.service : s));
      CartEngine.showToast(data.message || 'Service updated.', 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Unable to reach server.', 'error');
    }
  }

  async function createBackupSnapshot(serviceName) {
    try {
      const { ok, data } = await apiFetch('/api/client/backups', {
        method: 'POST',
        body: JSON.stringify({ serviceName })
      }, { retries: 1 });
      if (!ok || !data?.backup) {
        CartEngine.showToast(data?.error || 'Could not create backup.', 'error');
        return;
      }
      currentBackups = [data.backup, ...currentBackups];
      CartEngine.showToast(`Snapshot ${data.backup.backupId} created!`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Backup request failed.', 'error');
    }
  }

  async function restoreBackupSnapshot(backupId) {
    try {
      const { ok, data } = await apiFetch(`/api/client/backups/${encodeURIComponent(backupId)}/restore`, {
        method: 'POST'
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Restore failed.', 'error');
        return;
      }
      CartEngine.showToast(data.message || 'Snapshot restored!', 'success');
    } catch {
      CartEngine.showToast('Restore request failed.', 'error');
    }
  }

  async function addDnsRecord(payload) {
    try {
      const { ok, data } = await apiFetch('/api/client/dns/records', {
        method: 'POST',
        body: JSON.stringify(payload)
      }, { retries: 1 });
      if (!ok || !data?.zone) {
        CartEngine.showToast(data?.error || 'Could not add DNS record.', 'error');
        return;
      }
      const idx = currentDnsZones.findIndex((z) => z.domain === data.zone.domain);
      if (idx !== -1) currentDnsZones[idx] = data.zone;
      else currentDnsZones.push(data.zone);
      CartEngine.showToast(`Added ${payload.type} record to ${payload.domain}`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to add DNS record.', 'error');
    }
  }

  async function deleteDnsRecord(recordId) {
    try {
      const { ok, data } = await apiFetch(`/api/client/dns/records/${encodeURIComponent(recordId)}`, {
        method: 'DELETE'
      }, { retries: 1 });
      if (!ok || !data?.zone) {
        CartEngine.showToast(data?.error || 'Could not delete DNS record.', 'error');
        return;
      }
      const idx = currentDnsZones.findIndex((z) => z.domain === data.zone.domain);
      if (idx !== -1) currentDnsZones[idx] = data.zone;
      CartEngine.showToast('DNS record deleted.', 'info');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to delete DNS record.', 'error');
    }
  }

  async function createDatabase(name, engine) {
    try {
      const { ok, data } = await apiFetch('/api/client/databases', {
        method: 'POST',
        body: JSON.stringify({ name, engine })
      }, { retries: 1 });
      if (!ok || !data?.database) {
        CartEngine.showToast(data?.error || 'Could not create database.', 'error');
        return;
      }
      currentDatabases = [data.database, ...currentDatabases];
      CartEngine.showToast(`Database ${data.database.name} provisioned!`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Database creation failed.', 'error');
    }
  }

  async function deleteDatabase(dbId) {
    try {
      const { ok, data } = await apiFetch(`/api/client/databases/${encodeURIComponent(dbId)}`, {
        method: 'DELETE'
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Could not delete database.', 'error');
        return;
      }
      currentDatabases = currentDatabases.filter((d) => d.dbId !== dbId);
      CartEngine.showToast('Database deleted.', 'info');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to delete database.', 'error');
    }
  }

  async function createMailbox(localPart, domain, quotaMB) {
    try {
      const { ok, data } = await apiFetch('/api/client/mailboxes', {
        method: 'POST',
        body: JSON.stringify({ localPart, domain, quotaMB })
      }, { retries: 1 });
      if (!ok || !data?.mailbox) {
        CartEngine.showToast(data?.error || 'Could not create mailbox.', 'error');
        return;
      }
      currentMailboxes = [data.mailbox, ...currentMailboxes];
      CartEngine.showToast(`Mailbox ${data.mailbox.email} created!`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Mailbox creation failed.', 'error');
    }
  }

  async function deleteMailbox(mailId) {
    try {
      const { ok, data } = await apiFetch(`/api/client/mailboxes/${encodeURIComponent(mailId)}`, {
        method: 'DELETE'
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Could not delete mailbox.', 'error');
        return;
      }
      currentMailboxes = currentMailboxes.filter((m) => m.mailId !== mailId);
      CartEngine.showToast('Mailbox deleted.', 'info');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to delete mailbox.', 'error');
    }
  }

  async function createTicket(payload) {
    try {
      const { ok, data } = await apiFetch('/api/client/tickets', {
        method: 'POST',
        body: JSON.stringify(payload)
      }, { retries: 1 });
      if (!ok || !data?.ticket) {
        CartEngine.showToast(data?.error || 'Could not submit ticket.', 'error');
        return;
      }
      currentTickets = [data.ticket, ...currentTickets];
      selectedTicketId = data.ticket.ticketId;
      CartEngine.showToast(`Ticket ${data.ticket.ticketId} opened with NOC!`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Ticket submission failed.', 'error');
    }
  }

  async function replyTicket(ticketId, message) {
    try {
      const { ok, data } = await apiFetch(`/api/client/tickets/${encodeURIComponent(ticketId)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ message })
      }, { retries: 1 });
      if (!ok || !data?.ticket) {
        CartEngine.showToast(data?.error || 'Could not send reply.', 'error');
        return;
      }
      currentTickets = currentTickets.map((t) => (t.ticketId === ticketId ? data.ticket : t));
      CartEngine.showToast('Reply sent to NOC engineer.', 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to send reply.', 'error');
    }
  }

  async function saveClientProfile(payload) {
    try {
      const { ok, data } = await apiFetch('/api/client/profile', {
        method: 'PUT',
        body: JSON.stringify(payload)
      }, { retries: 1 });
      if (!ok || !data?.profile) {
        CartEngine.showToast(data?.error || 'Could not update profile.', 'error');
        return;
      }
      currentUser = Object.assign({}, currentUser, data.profile);
      localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
      CartEngine.showToast('Account profile updated!', 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Profile update failed.', 'error');
    }
  }

  function copyToClipboard(text, label = 'Copied to clipboard') {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text || '')).then(() => {
        CartEngine.showToast(label, 'success');
      }).catch(() => {
        CartEngine.showToast(String(text || ''), 'info');
      });
    } else {
      CartEngine.showToast(String(text || ''), 'info');
    }
  }

  async function toggleDomainSetting(domain, patch) {
    try {
      const { ok, data } = await apiFetch(`/api/client/domains/${encodeURIComponent(domain)}/settings`, {
        method: 'POST',
        body: JSON.stringify(patch)
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Could not update domain setting.', 'error');
        return;
      }
      if (Array.isArray(data.domains)) currentDomains = data.domains;
      CartEngine.showToast(`Updated ${domain} registrar settings.`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Domain setting update failed.', 'error');
    }
  }

  async function applyDnsPreset(domain, preset, extra = {}) {
    try {
      const { ok, data } = await apiFetch('/api/client/dns/preset', {
        method: 'POST',
        body: JSON.stringify(Object.assign({ domain, preset }, extra))
      }, { retries: 1 });
      if (!ok || !data?.zone) {
        CartEngine.showToast(data?.error || 'Could not apply DNS preset.', 'error');
        return;
      }
      const idx = currentDnsZones.findIndex((z) => z.domain === data.zone.domain);
      if (idx !== -1) currentDnsZones[idx] = data.zone;
      else currentDnsZones.push(data.zone);
      CartEngine.showToast(`Applied DNS preset to ${domain}!`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to apply DNS preset.', 'error');
    }
  }

  async function installAppTemplate(app) {
    try {
      const { ok, data } = await apiFetch('/api/client/apps/install', {
        method: 'POST',
        body: JSON.stringify({ app })
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'App installation failed.', 'error');
        return;
      }
      if (Array.isArray(data.files)) {
        clientFiles = data.files;
        clientFilesLoaded = true;
        selectedFileName = 'index.html';
      }
      CartEngine.showToast(data.message || 'Stack deployed to public_html!', 'success');
      consoleTab = 'files';
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to deploy stack.', 'error');
    }
  }

  async function renameServerFile(from, to) {
    try {
      const { ok, data } = await apiFetch('/api/client/files/rename', {
        method: 'POST',
        body: JSON.stringify({ from, to })
      }, { retries: 1 });
      if (!ok || !data?.ok) {
        CartEngine.showToast(data?.error || 'Rename failed.', 'error');
        return;
      }
      clientFiles = Array.isArray(data.files) ? data.files : clientFiles;
      selectedFileName = data.filename || to;
      CartEngine.showToast(`Renamed ${from} to ${selectedFileName}`, 'success');
      renderHomeConsole();
    } catch {
      CartEngine.showToast('Failed to rename file.', 'error');
    }
  }

  function openBillReceiptModal(billId) {
    const b = currentBills.find((x) => x.billId === billId);
    const modal = document.getElementById('invoice-view-modal');
    const body = document.getElementById('invoice-view-body');
    if (!b || !modal || !body) return;
    const cur = b.currency || 'INR';
    const fmt = (val) => new Intl.NumberFormat(cur === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency: cur }).format(Number(val || 0));

    body.innerHTML = `
      <div id="printable-invoice-sheet" style="border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:1.5rem;background:#ffffff;color:#111827;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:1rem;border-bottom:2px solid #0f3d2e;padding-bottom:1rem;margin-bottom:1rem;">
          <div>
            <div style="font-size:1.35rem;font-weight:800;color:#0f3d2e;">dpweb Cloud Infrastructure</div>
            <div style="font-size:0.8rem;color:#4b5563;">${escapeHtml(b.issuer || 'DP Web Hosting & Domains')}</div>
            <div style="font-size:0.78rem;color:#6b7280;">Official Billing Receipt</div>
          </div>
          <div style="text-align:right;">
            <div style="font-family:var(--font-mono);font-size:1.05rem;font-weight:800;color:#0f3d2e;">${escapeHtml(b.billId)}</div>
            <div style="font-size:0.82rem;color:#4b5563;">Due: ${escapeHtml(b.dueDate)}</div>
            <span class="status-indicator is-paid" style="margin-top:4px;display:inline-block;">${escapeHtml(b.status)}</span>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem;margin-bottom:1rem;font-size:0.84rem;">
          <div>
            <div style="font-size:0.72rem;text-transform:uppercase;color:#6b7280;font-weight:700;">Billed To</div>
            <div style="font-weight:700;">${escapeHtml(b.clientName || currentUser?.name || 'Client')}</div>
            <div>${escapeHtml(b.email)}</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.72rem;text-transform:uppercase;color:#6b7280;font-weight:700;">Payment</div>
            <div>Method: <strong>${escapeHtml(b.paymentMethod || 'Recorded')}</strong></div>
            <div>Ref: <code>${escapeHtml(b.paymentReference || 'Confirmed')}</code></div>
          </div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;margin-bottom:1rem;">
          <thead><tr style="background:#f3f4f6;text-align:left;"><th style="padding:0.6rem;">Description</th><th style="padding:0.6rem;">Period</th><th style="padding:0.6rem;text-align:right;">Total</th></tr></thead>
          <tbody><tr><td style="padding:0.7rem 0.6rem;">${escapeHtml(b.description)}</td><td style="padding:0.7rem 0.6rem;">${escapeHtml(b.billingPeriod || 'Service Cycle')}</td><td style="padding:0.7rem 0.6rem;text-align:right;">${escapeHtml(fmt(b.totalAmount))}</td></tr></tbody>
        </table>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:0.65rem;margin-top:1rem;">
        <button type="button" class="btn btn-primary btn-sm" id="modal-print-inv-btn">🖨️ Print / Save PDF</button>
      </div>
    `;
    document.getElementById('modal-print-inv-btn')?.addEventListener('click', () => window.print());
    modal.showModal();
  }

  function openTaxInvoiceModal(invoiceId) {
    const inv = currentInvoices.find((i) => i.invoiceId === invoiceId);
    const modal = document.getElementById('invoice-view-modal');
    const body = document.getElementById('invoice-view-body');
    if (!inv || !modal || !body) return;

    const taxable = Number(inv.taxableINR || 0);
    const tax = Number(inv.taxINR || 0);
    const total = Number(inv.totalINR || 0);

    body.innerHTML = `
      <div id="printable-invoice-sheet" style="border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:1.5rem;background:#ffffff;color:#111827;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:1rem;border-bottom:2px solid #0f3d2e;padding-bottom:1rem;margin-bottom:1rem;">
          <div>
            <div style="font-size:1.35rem;font-weight:800;color:#0f3d2e;">dpweb Cloud Infrastructure</div>
            <div style="font-size:0.8rem;color:#4b5563;">${escapeHtml(inv.issuer || 'DP Web Hosting & Domain Registrar Company')}</div>
            <div style="font-size:0.78rem;color:#6b7280;">ICANN ID: 89410 &middot; GST/Tax Invoice</div>
          </div>
          <div style="text-align:right;">
            <div style="font-family:var(--font-mono);font-size:1.05rem;font-weight:800;color:#0f3d2e;">${escapeHtml(inv.invoiceId)}</div>
            <div style="font-size:0.82rem;color:#4b5563;">Date: ${escapeHtml(inv.date)}</div>
            <span class="status-indicator is-paid" style="margin-top:4px;display:inline-block;">${escapeHtml(inv.status || 'Paid')}</span>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem;margin-bottom:1.25rem;font-size:0.84rem;">
          <div>
            <div style="font-size:0.72rem;text-transform:uppercase;color:#6b7280;font-weight:700;">Billed To</div>
            <div style="font-weight:700;margin-top:2px;">${escapeHtml(currentUser?.name || 'Client')}</div>
            <div>${escapeHtml(currentUser?.email || '')}</div>
            ${currentUser?.phone ? `<div>${escapeHtml(currentUser.phone)}</div>` : ''}
            ${currentUser?.address ? `<div style="color:#4b5563;">${escapeHtml(currentUser.address)}</div>` : ''}
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.72rem;text-transform:uppercase;color:#6b7280;font-weight:700;">Settlement Details</div>
            <div style="margin-top:2px;">Method: <strong>${escapeHtml(inv.paymentMethod || 'Online')}</strong></div>
            <div>Paid On: ${escapeHtml(inv.paidDate || inv.date)}</div>
            <div>Balance Due: <strong>₹${Number(inv.balanceDueINR || 0).toFixed(2)}</strong></div>
          </div>
        </div>

        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;margin-bottom:1rem;">
          <thead>
            <tr style="background:#f3f4f6;text-align:left;">
              <th style="padding:0.6rem;border-bottom:1px solid #d1d5db;">Description</th>
              <th style="padding:0.6rem;border-bottom:1px solid #d1d5db;">Term</th>
              <th style="padding:0.6rem;border-bottom:1px solid #d1d5db;text-align:right;">Amount (INR)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style="padding:0.75rem 0.6rem;border-bottom:1px solid #e5e7eb;">${escapeHtml(inv.description || 'Cloud Infrastructure')}</td>
              <td style="padding:0.75rem 0.6rem;border-bottom:1px solid #e5e7eb;">${escapeHtml(inv.duration || '1 Year')}</td>
              <td style="padding:0.75rem 0.6rem;border-bottom:1px solid #e5e7eb;text-align:right;">₹${taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
            </tr>
          </tbody>
        </table>

        <div style="display:flex;justify-content:flex-end;">
          <div style="min-width:240px;font-size:0.86rem;">
            <div style="display:flex;justify-content:space-between;padding:0.25rem 0;"><span>Taxable Value:</span><span>₹${taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
            <div style="display:flex;justify-content:space-between;padding:0.25rem 0;"><span>GST (18%):</span><span>₹${tax.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
            <div style="display:flex;justify-content:space-between;padding:0.45rem 0;border-top:2px solid #0f3d2e;font-weight:800;font-size:1rem;color:#0f3d2e;">
              <span>Total Settled:</span><span>₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
          </div>
        </div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:0.65rem;margin-top:1rem;">
        <button type="button" class="btn btn-secondary btn-sm" id="modal-email-inv-btn">Email Invoice Copy</button>
        <button type="button" class="btn btn-primary btn-sm" id="modal-print-inv-btn">🖨️ Print / Save PDF</button>
      </div>
    `;

    document.getElementById('modal-print-inv-btn')?.addEventListener('click', () => window.print());
    document.getElementById('modal-email-inv-btn')?.addEventListener('click', () => {
      if (typeof BillingEngine !== 'undefined') BillingEngine.emailInvoiceCopy(inv.invoiceId);
    });
    modal.showModal();
  }

  /* --- WIDE HOME-PAGE EXECUTIVE CLIENT CONSOLE --- */
  function renderHomeConsole() {
    const section = document.getElementById('client-console-section');
    const guestSections = document.querySelectorAll('.guest-only-section');
    guestSections.forEach((el) => {
      el.style.display = currentUser ? 'none' : '';
    });

    if (!section) return;

    if (!currentUser) {
      section.style.display = 'none';
      section.innerHTML = '';
      return;
    }

    section.style.display = 'block';
    const initials = String(currentUser.name || currentUser.username || currentUser.email || 'DP')
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0] || '')
      .join('')
      .toUpperCase() || 'DP';

    if (consoleTab === 'files' && !clientFilesLoaded && !clientFilesLoading) {
      loadClientFiles();
    }
    const activeFile = clientFiles.find((f) => f.name === selectedFileName) || clientFiles[0] || { name: '', perms: '0644', modified: '—', size: 0, content: '' };
    if (activeFile.name && activeFile.name !== selectedFileName) {
      selectedFileName = activeFile.name;
    }
    const cfg = getClientConfig();
    const userSlug = (currentUser.username || currentUser.email?.split('@')[0] || 'client').toLowerCase();

    const domainsHtml = currentDomains.length
      ? `<div class="domain-list">${currentDomains
          .map(
            (d) => `
          <div class="domain-row">
            <strong style="font-size:0.92rem;color:var(--text-primary);">${escapeHtml(d.domain)}</strong>
            <span class="status-indicator is-active">${escapeHtml(d.status || 'Active')}</span>
          </div>`
          )
          .join('')}</div>`
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.84rem;text-align:center;">No domains registered yet.</div>`;

    const totalDueINR = currentBills
      .filter((b) => b.status !== 'Paid')
      .reduce((sum, b) => sum + Number(b.balanceDue ?? b.totalAmount ?? 0), 0);

    const billsHtml = currentBills.length
      ? `<div class="console-data-table-wrap">
          <table class="console-data-table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Cycle</th>
                <th>Due Date</th>
                <th>Status</th>
                <th class="num-col">Amount</th>
                <th class="act-col">Action</th>
              </tr>
            </thead>
            <tbody>
              ${currentBills
                .map((b) => {
                  const isPaid = b.status === 'Paid';
                  const isOverdue = b.status === 'Overdue';
                  const cur = b.currency || 'INR';
                  const amtFormatted = new Intl.NumberFormat(cur === 'INR' ? 'en-IN' : 'en-US', {
                    style: 'currency',
                    currency: cur,
                    minimumFractionDigits: cur === 'JPY' || cur === 'KRW' ? 0 : 2
                  }).format(Number(isPaid ? b.totalAmount : b.balanceDue ?? b.totalAmount));
                  const statusClass = isPaid ? 'is-paid' : isOverdue ? 'is-overdue' : 'is-pending';
                  return `
                <tr>
                  <td>
                    <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(b.description)}</div>
                    <div style="font-size:0.74rem;color:var(--text-muted);font-family:var(--font-mono);margin-top:2px;">${escapeHtml(b.billId)} &middot; ${escapeHtml(b.serviceCategory || 'Cloud Services')}</div>
                  </td>
                  <td>
                    <div style="font-size:0.82rem;color:var(--text-secondary);">${escapeHtml(b.billingPeriod || 'One-time')}</div>
                    ${b.lastPaidDate ? `<div style="font-size:0.72rem;color:var(--text-muted);">Paid ${escapeHtml(b.lastPaidDate)}</div>` : ''}
                  </td>
                  <td style="font-size:0.82rem;white-space:nowrap;font-variant-numeric:tabular-nums;">${escapeHtml(b.dueDate)}</td>
                  <td><span class="status-indicator ${statusClass}">${escapeHtml(b.status)}</span></td>
                  <td class="num-col"><strong>${escapeHtml(amtFormatted)}</strong></td>
                  <td class="act-col" style="white-space:nowrap;">
                    ${!isPaid
                      ? `<button type="button" class="btn btn-primary btn-sm home-pay-bill-btn" data-bill-id="${escapeHtml(b.billId)}" data-token="${escapeHtml(b.paymentToken || '')}">Pay Now</button>`
                      : `<button type="button" class="btn btn-secondary btn-sm home-view-bill-btn" data-bill-id="${escapeHtml(b.billId)}">View</button>
                         <button type="button" class="btn btn-secondary btn-sm home-email-inv-btn" data-inv-id="${escapeHtml(b.billId)}">Email</button>`}
                  </td>
                </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.84rem;text-align:center;">No pending service bill dues at this time.</div>`;

    const invoicesTotal = currentInvoices.reduce((sum, inv) => sum + Number(inv.totalINR || 0), 0);
    const invoicesHtml = currentInvoices.length
      ? `<div class="console-data-table-wrap" style="max-height:360px;overflow-y:auto;">
          <table class="console-data-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Service</th>
                <th>Date</th>
                <th class="num-col">Total</th>
                <th class="act-col">Copy</th>
              </tr>
            </thead>
            <tbody>
              ${currentInvoices
                .map(
                  (inv) => `
                <tr>
                  <td>
                    <div style="font-family:var(--font-mono);font-size:0.8rem;font-weight:600;color:var(--text-primary);">${escapeHtml(inv.invoiceId)}</div>
                    <div style="font-size:0.72rem;color:var(--text-muted);">${escapeHtml(inv.paymentMethod || 'Paid')}</div>
                  </td>
                  <td>
                    <div style="font-weight:600;">${escapeHtml(inv.description || inv.service || 'Cloud Service')}</div>
                    ${inv.duration ? `<div style="font-size:0.72rem;color:var(--text-muted);">${escapeHtml(inv.duration)}</div>` : ''}
                  </td>
                  <td style="font-size:0.8rem;color:var(--text-secondary);white-space:nowrap;">${escapeHtml(inv.date)}</td>
                  <td class="num-col"><strong>₹${Number(inv.totalINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong></td>
                  <td class="act-col" style="white-space:nowrap;">
                    <button type="button" class="btn btn-secondary btn-sm home-view-inv-btn" data-inv-id="${escapeHtml(inv.invoiceId)}">View</button>
                    <button type="button" class="btn btn-secondary btn-sm home-email-inv-btn" data-inv-id="${escapeHtml(inv.invoiceId)}">Email</button>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.84rem;text-align:center;">No invoices recorded yet.</div>`;

    const ordersHtml = currentOrders.length
      ? `<div class="domain-list">${currentOrders
          .map(
            (o) => `
          <div class="domain-row">
            <div>
              <strong style="font-family:var(--font-mono);font-size:0.84rem;color:var(--text-primary);">#${escapeHtml(o.orderId)}</strong>
              <div style="font-size:0.76rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(o.datacenter || 'global')} &middot; ${escapeHtml((o.items || []).map((i) => i.name).join(', ') || 'Cloud Services')}</div>
            </div>
            <span class="status-indicator is-active">${escapeHtml(o.status || 'Active')}</span>
          </div>`
          )
          .join('')}</div>`
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.84rem;text-align:center;">No active provisioned orders yet.</div>`;

    const primaryDomainName = currentDomains[0]?.domain || 'Primary Domain';
    const activeServicesHtml = `
      <div class="service-grid">
        <div class="service-item">
          <div class="service-item-head">
            <span class="service-item-name">Domains &amp; DNS</span>
            <span class="status-indicator is-active">Active</span>
          </div>
          <div class="service-item-meta">${escapeHtml(primaryDomainName)} &middot; DNS &amp; Registry</div>
        </div>
        <div class="service-item">
          <div class="service-item-head">
            <span class="service-item-name">Cloud Server &amp; DB</span>
            <span class="status-indicator is-active">Running</span>
          </div>
          <div class="service-item-meta">NVMe Gen4 &middot; LiteSpeed &middot; Managed DB</div>
        </div>
        <div class="service-item">
          <div class="service-item-head">
            <span class="service-item-name">SEO &amp; Search</span>
            <span class="status-indicator is-active">Monitored</span>
          </div>
          <div class="service-item-meta">Google Indexing &amp; Core Web Vitals</div>
        </div>
        <div class="service-item">
          <div class="service-item-head">
            <span class="service-item-name">SSL &amp; Backups</span>
            <span class="status-indicator is-active">Protected</span>
          </div>
          <div class="service-item-meta">TLS 1.3 Auto-SSL &middot; Daily Snapshots</div>
        </div>
      </div>
    `;

    const openTicketsCount = currentTickets.filter((t) => t.status !== 'Resolved' && t.status !== 'Closed').length;
    let tabBodyHtml = '';
    if (consoleTab === 'overview') {
      tabBodyHtml = `
        <div class="console-kpi-strip">
          <div class="console-kpi-cell">
            <div class="console-kpi-label">Active Servers</div>
            <div class="console-kpi-value">${currentServices.length}</div>
          </div>
          <div class="console-kpi-cell">
            <div class="console-kpi-label">Registered Domains</div>
            <div class="console-kpi-value">${currentDomains.length}</div>
          </div>
          <div class="console-kpi-cell">
            <div class="console-kpi-label">Open Tickets</div>
            <div class="console-kpi-value">${openTicketsCount}</div>
          </div>
          <div class="console-kpi-cell">
            <div class="console-kpi-label">Outstanding Due</div>
            <div class="console-kpi-value ${totalDueINR > 0 ? 'is-due' : 'is-settled'}">₹${totalDueINR.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
          </div>
          <div class="console-kpi-cell">
            <div class="console-kpi-label">Total Settled</div>
            <div class="console-kpi-value is-settled">₹${invoicesTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
          </div>
        </div>
        <div class="console-grid-2">
          <div style="display:flex;flex-direction:column;gap:1.5rem;">
            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Active Services (Domains, Server, SEO, SSL)</span>
                <button type="button" class="btn btn-secondary btn-sm" id="console-goto-config-btn">Manage Servers</button>
              </div>
              ${activeServicesHtml}
            </div>

            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Registered Client Domains (${currentDomains.length})</span>
                <button type="button" class="btn btn-secondary btn-sm" id="console-goto-dns-btn">DNS Zone</button>
              </div>
              ${domainsHtml}
            </div>

            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">New Portal Orders (${currentOrders.length})</span>
                <a href="#hosting-plans" class="btn btn-secondary btn-sm">+ Add Service</a>
              </div>
              ${ordersHtml}
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:1.5rem;">
            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Bill Dues &amp; Upcoming Payments (${currentBills.length})</span>
                <span style="font-size:0.82rem;font-weight:800;color:${totalDueINR > 0 ? '#dc2626' : 'var(--color-emerald)'};">
                  ${totalDueINR > 0 ? `Total Due: ₹${totalDueINR.toLocaleString('en-IN', { minimumFractionDigits: 2 })}` : 'All Dues Settled (₹0.00)'}
                </span>
              </div>
              ${billsHtml}
            </div>

            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Invoice History (${currentInvoices.length})</span>
                <span style="font-size:0.82rem;font-weight:800;color:var(--color-emerald);">
                  Total Settled: ₹${invoicesTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>
              <div style="max-height:360px;overflow-y:auto;padding-right:4px;">${invoicesHtml}</div>
            </div>
          </div>
        </div>
      `;
    } else if (consoleTab === 'servers') {
      const servicesCards = currentServices.length
        ? currentServices.map((s) => {
            const isRunning = s.status === 'Active';
            const badgeClass = isRunning ? 'is-active' : s.status === 'Stopped' ? 'is-overdue' : 'is-pending';
            const tel = s.telemetry || { cpuUsagePct: isRunning ? 18 : 0, ramUsagePct: isRunning ? 36 : 0, diskUsageGB: 24, bandwidthUsedGB: 142 };
            const diskPct = Math.min(100, Math.round((Number(tel.diskUsageGB || 0) / Math.max(1, Number(s.storageNVMeGB || 100))) * 100));
            const sshCmd = `ssh root@${s.ipAddress}`;
            return `
              <div class="console-panel" style="margin-bottom:1rem;">
                <div class="console-panel-head">
                  <div>
                    <div style="font-weight:800;font-size:1.02rem;color:var(--text-primary);">${escapeHtml(s.name)}</div>
                    <div style="font-size:0.78rem;color:var(--text-muted);font-family:var(--font-mono);margin-top:2px;">
                      ${escapeHtml(s.serviceId)} &middot; ${escapeHtml(s.planType)} &middot; ${escapeHtml(s.datacenterLabel || s.datacenter)}
                    </div>
                  </div>
                  <span class="status-indicator ${badgeClass}">${escapeHtml(s.status)}</span>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.75rem;margin:0.85rem 0;font-size:0.82rem;">
                  <div><span style="color:var(--text-muted);display:block;font-size:0.72rem;">IPv4 / IPv6</span><strong style="font-family:var(--font-mono);">${escapeHtml(s.ipAddress)}</strong></div>
                  <div><span style="color:var(--text-muted);display:block;font-size:0.72rem;">Compute Specs</span><strong>${Number(s.vcpu)} vCPU / ${Number(s.ramGB)} GB RAM / ${Number(s.storageNVMeGB)} GB NVMe</strong></div>
                  <div><span style="color:var(--text-muted);display:block;font-size:0.72rem;">OS &amp; Stack</span><strong>${escapeHtml(s.os)}</strong></div>
                  <div><span style="color:var(--text-muted);display:block;font-size:0.72rem;">SSL / Auto-SSL</span><strong style="color:var(--color-emerald);">${escapeHtml(s.sslStatus)}</strong> <span style="font-size:0.72rem;color:var(--text-muted);">(Exp: ${escapeHtml(s.sslExpiry)})</span></div>
                </div>

                <div class="telemetry-metrics-grid">
                  <div>
                    <div class="telemetry-metric-head"><span>vCPU Load</span><strong>${Number(tel.cpuUsagePct || 0)}%</strong></div>
                    <div class="telemetry-bar"><div class="telemetry-bar-fill" style="width:${Number(tel.cpuUsagePct || 0)}%;"></div></div>
                  </div>
                  <div>
                    <div class="telemetry-metric-head"><span>Memory RAM</span><strong>${Number(tel.ramUsagePct || 0)}%</strong></div>
                    <div class="telemetry-bar"><div class="telemetry-bar-fill" style="width:${Number(tel.ramUsagePct || 0)}%;"></div></div>
                  </div>
                  <div>
                    <div class="telemetry-metric-head"><span>NVMe Storage</span><strong>${Number(tel.diskUsageGB || 0)} / ${Number(s.storageNVMeGB || 100)} GB</strong></div>
                    <div class="telemetry-bar"><div class="telemetry-bar-fill" style="width:${diskPct}%;"></div></div>
                  </div>
                  <div>
                    <div class="telemetry-metric-head"><span>Bandwidth (30d)</span><strong>${Number(tel.bandwidthUsedGB || 0)} GB / 10 TB</strong></div>
                    <div class="telemetry-bar"><div class="telemetry-bar-fill" style="width:${Math.min(100, Math.max(2, Math.round(Number(tel.bandwidthUsedGB || 0) / 100)))}%;"></div></div>
                  </div>
                </div>

                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.65rem;flex-wrap:wrap;padding-top:0.75rem;border-top:1px solid var(--border-subtle);">
                  <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
                    <button type="button" class="btn btn-secondary btn-sm svc-action-btn" data-svc-id="${escapeHtml(s.serviceId)}" data-action="restart">↻ Reboot Server</button>
                    <button type="button" class="btn btn-secondary btn-sm svc-action-btn" data-svc-id="${escapeHtml(s.serviceId)}" data-action="${isRunning ? 'stop' : 'start'}">${isRunning ? '⏹ Stop' : '▶ Start'}</button>
                    <button type="button" class="btn btn-secondary btn-sm svc-action-btn" data-svc-id="${escapeHtml(s.serviceId)}" data-action="flush-cache">⚡ Purge LSCache</button>
                    <button type="button" class="btn btn-primary btn-sm svc-action-btn" data-svc-id="${escapeHtml(s.serviceId)}" data-action="reissue-ssl">🔒 Re-issue SSL</button>
                  </div>
                  <button type="button" class="btn btn-secondary btn-sm copy-text-btn" data-copy="${escapeHtml(sshCmd)}" data-label="Copied SSH command: ${escapeHtml(sshCmd)}">📋 Copy SSH</button>
                </div>
              </div>
            `;
          }).join('')
        : `<div class="console-panel" style="text-align:center;padding:2rem;color:var(--text-muted);">No active servers provisioned yet. <a href="#hosting-plans">Browse Cloud Plans &rarr;</a></div>`;

      const backupsRows = currentBackups.length
        ? currentBackups.map((b) => `
            <tr>
              <td style="font-family:var(--font-mono);font-size:0.8rem;">${escapeHtml(b.backupId)}</td>
              <td><strong>${escapeHtml(b.serviceName)}</strong></td>
              <td>${escapeHtml(b.type)}</td>
              <td style="font-family:var(--font-mono);">${Number(b.sizeGB || 0).toFixed(2)} GB</td>
              <td style="font-size:0.8rem;color:var(--text-muted);">${escapeHtml(String(b.createdAt || '').slice(0, 16).replace('T', ' '))}</td>
              <td><span class="status-indicator is-paid">${escapeHtml(b.status)}</span></td>
              <td><button type="button" class="btn btn-secondary btn-sm restore-backup-btn" data-backup-id="${escapeHtml(b.backupId)}">Restore</button></td>
            </tr>
          `).join('')
        : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:1rem;">No backup snapshots yet.</td></tr>`;

      tabBodyHtml = `
        <div style="margin-bottom:1.5rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.85rem;flex-wrap:wrap;gap:0.5rem;">
            <h3 style="margin:0;font-size:1.1rem;">Cloud Servers, VPS &amp; SSL Certificates (${currentServices.length})</h3>
            <a href="#hosting-plans" class="btn btn-primary btn-sm">+ Deploy New Server</a>
          </div>
          ${servicesCards}
        </div>

        <div class="console-panel" style="margin-bottom:1.5rem;">
          <div class="console-panel-head">
            <span class="console-panel-title">🚀 1-Click Application &amp; Stack Installer (Writes to public_html)</span>
          </div>
          <div class="app-installer-grid">
            <div class="app-card">
              <div><strong>WordPress 6.7 + LSCache</strong><div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">Pre-configured wp-config &amp; LiteSpeed cache rules.</div></div>
              <button type="button" class="btn btn-secondary btn-sm install-app-btn" data-app="wordpress">Install WordPress</button>
            </div>
            <div class="app-card">
              <div><strong>Node.js 22 Express API</strong><div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">Starter REST API with /health endpoint &amp; package.json.</div></div>
              <button type="button" class="btn btn-secondary btn-sm install-app-btn" data-app="nodejs-api">Deploy Node API</button>
            </div>
            <div class="app-card">
              <div><strong>Enterprise Landing Page</strong><div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">Fast, responsive production index.html starter.</div></div>
              <button type="button" class="btn btn-secondary btn-sm install-app-btn" data-app="landing-pro">Deploy Static Site</button>
            </div>
            <div class="app-card">
              <div><strong>Under Construction Page</strong><div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">Clean coming-soon holding page while migrating.</div></div>
              <button type="button" class="btn btn-secondary btn-sm install-app-btn" data-app="maintenance-page">Deploy Holding Page</button>
            </div>
          </div>
        </div>

        <div class="console-panel">
          <div class="console-panel-head">
            <span class="console-panel-title">Automated &amp; On-Demand Backup Vault (${currentBackups.length})</span>
            <button type="button" class="btn btn-primary btn-sm" id="create-snapshot-btn">+ Create Snapshot Now</button>
          </div>
          <div class="console-data-table-wrap">
            <table class="console-data-table">
              <thead><tr><th>Snapshot ID</th><th>Service</th><th>Type</th><th>Size</th><th>Created</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>${backupsRows}</tbody>
            </table>
          </div>
        </div>
      `;
    } else if (consoleTab === 'domains') {
      const zoneDomains = currentDnsZones.map((z) => z.domain);
      const activeZone = currentDnsZones.find((z) => z.domain === selectedDnsDomain) || currentDnsZones[0] || null;
      const dnsRows = activeZone && activeZone.records.length
        ? activeZone.records.map((r) => `
            <tr>
              <td><span class="badge" style="font-family:var(--font-mono);">${escapeHtml(r.type)}</span></td>
              <td style="font-family:var(--font-mono);font-size:0.82rem;">${escapeHtml(r.name)}</td>
              <td style="font-family:var(--font-mono);font-size:0.82rem;word-break:break-all;">${escapeHtml(r.value)}${r.priority != null ? ` (Pri: ${r.priority})` : ''}</td>
              <td style="font-family:var(--font-mono);font-size:0.8rem;">${Number(r.ttl || 3600)}s</td>
              <td><button type="button" class="btn btn-secondary btn-sm delete-dns-btn" data-rec-id="${escapeHtml(r.id)}">Delete</button></td>
            </tr>
          `).join('')
        : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:1rem;">No DNS zone selected or no records found.</td></tr>`;

      const domainControlCards = currentDomains.length
        ? currentDomains.map((d) => `
            <div style="padding:0.85rem;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-surface-alt);margin-bottom:0.75rem;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                <div>
                  <strong style="font-size:0.95rem;">${escapeHtml(d.domain)}</strong>
                  <div style="font-size:0.74rem;color:var(--text-muted);">Expires: ${escapeHtml(d.expiresAt || 'Auto')}</div>
                </div>
                <span class="status-indicator is-active">${escapeHtml(d.status || 'Active')}</span>
              </div>
              <div style="display:flex;gap:0.45rem;flex-wrap:wrap;margin-top:0.65rem;">
                <button type="button" class="btn btn-secondary btn-sm domain-toggle-btn" data-domain="${escapeHtml(d.domain)}" data-field="registrarLock" data-val="${d.registrarLock === false ? 'true' : 'false'}">
                  ${d.registrarLock === false ? '🔓 Lock: OFF' : '🔒 Lock: ON'}
                </button>
                <button type="button" class="btn btn-secondary btn-sm domain-toggle-btn" data-domain="${escapeHtml(d.domain)}" data-field="whoisPrivacy" data-val="${d.whoisPrivacy === false ? 'true' : 'false'}">
                  ${d.whoisPrivacy === false ? '👁️ WHOIS Public' : '🛡️ WHOIS Private'}
                </button>
                <button type="button" class="btn btn-secondary btn-sm domain-toggle-btn" data-domain="${escapeHtml(d.domain)}" data-field="autoRenew" data-val="${d.autoRenew === false ? 'true' : 'false'}">
                  ${d.autoRenew === false ? 'Auto-Renew: OFF' : '↻ Auto-Renew: ON'}
                </button>
                <button type="button" class="btn btn-secondary btn-sm copy-text-btn" data-copy="${escapeHtml(d.eppCode || 'DPW-AUTH-LOCKED')}" data-label="Copied EPP Auth Code for ${escapeHtml(d.domain)}">🔑 EPP Code</button>
              </div>
            </div>
          `).join('')
        : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.84rem;text-align:center;">No domains registered yet.</div>`;

      tabBodyHtml = `
        <div class="console-grid-2">
          <div class="console-panel">
            <div class="console-panel-head">
              <span class="console-panel-title">Registered Domains &amp; Registrar Security (${currentDomains.length})</span>
              <a href="#domains-section" class="btn btn-secondary btn-sm">+ Register Domain</a>
            </div>
            ${domainControlCards}
            <div style="margin-top:1rem;padding:0.85rem;background:var(--bg-surface-alt);border-radius:var(--radius-sm);font-size:0.82rem;color:var(--text-secondary);">
              <strong>Default Anycast Nameservers:</strong><br>
              <code style="font-family:var(--font-mono);">ns1.dphost.com</code> &middot; <code style="font-family:var(--font-mono);">ns2.dphost.com</code>
            </div>
          </div>

          <div class="console-panel">
            <div class="console-panel-head">
              <span class="console-panel-title">DNS Zone Editor</span>
              ${zoneDomains.length ? `
                <select id="dns-zone-select" class="form-control" style="max-width:220px;padding:0.35rem 0.6rem;font-size:0.82rem;">
                  ${zoneDomains.map((d) => `<option value="${escapeHtml(d)}" ${activeZone && activeZone.domain === d ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
                </select>
              ` : ''}
            </div>

            ${activeZone ? `
              <div class="dns-preset-bar">
                <span style="font-size:0.74rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;">1-Click Presets:</span>
                <button type="button" class="btn btn-secondary btn-sm dns-preset-btn" data-preset="connect-server">Point to Server IP</button>
                <button type="button" class="btn btn-secondary btn-sm dns-preset-btn" data-preset="cpanel-subdomain">cPanel Subdomain (panel)</button>
                <button type="button" class="btn btn-secondary btn-sm dns-preset-btn" data-preset="dpweb-mail">DPWeb Mail (MX+SPF)</button>
                <button type="button" class="btn btn-secondary btn-sm dns-preset-btn" data-preset="google-workspace">Google Workspace MX</button>
              </div>
              <form id="add-dns-record-form" class="console-dns-form" style="display:grid;grid-template-columns:90px 1fr 1.4fr 80px auto;gap:0.45rem;margin-bottom:1rem;align-items:center;">
                <select id="dns-type" class="form-control" style="padding:0.45rem;font-size:0.82rem;">
                  <option value="A">A</option>
                  <option value="AAAA">AAAA</option>
                  <option value="CNAME">CNAME</option>
                  <option value="MX">MX</option>
                  <option value="TXT">TXT</option>
                </select>
                <input type="text" id="dns-name" class="form-control" placeholder="@ or sub" style="padding:0.45rem 0.6rem;font-size:0.82rem;" required>
                <input type="text" id="dns-value" class="form-control" placeholder="IP / Target / TXT" style="padding:0.45rem 0.6rem;font-size:0.82rem;" required>
                <input type="number" id="dns-ttl" class="form-control" value="3600" min="60" max="86400" style="padding:0.45rem 0.6rem;font-size:0.82rem;">
                <button type="submit" class="btn btn-primary btn-sm">+ Add</button>
              </form>
            ` : ''}

            <div class="console-data-table-wrap">
              <table class="console-data-table">
                <thead><tr><th>Type</th><th>Host</th><th>Value</th><th>TTL</th><th>Action</th></tr></thead>
                <tbody>${dnsRows}</tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else if (consoleTab === 'databases') {
      const dbRows = currentDatabases.length
        ? currentDatabases.map((db) => {
            const proto = db.engine.startsWith('PostgreSQL') ? 'postgresql' : db.engine.startsWith('Redis') ? 'redis' : 'mysql';
            const connStr = `${proto}://${db.username}:YOUR_PASSWORD@${db.host}:${db.port}/${db.name}`;
            return `
            <tr>
              <td><strong>${escapeHtml(db.name)}</strong><div style="font-size:0.74rem;color:var(--text-muted);font-family:var(--font-mono);">${escapeHtml(db.dbId)} &middot; User: ${escapeHtml(db.username)}</div></td>
              <td>${escapeHtml(db.engine)}</td>
              <td style="font-family:var(--font-mono);font-size:0.78rem;">${escapeHtml(db.host)}:${Number(db.port)}</td>
              <td style="font-family:var(--font-mono);font-size:0.8rem;">${Number(db.sizeMB || 16)} MB</td>
              <td><span class="status-indicator is-active">${escapeHtml(db.status)}</span></td>
              <td style="white-space:nowrap;">
                <button type="button" class="btn btn-secondary btn-sm copy-text-btn" data-copy="${escapeHtml(connStr)}" data-label="Copied connection URI for ${escapeHtml(db.name)}">Copy URI</button>
                <button type="button" class="btn btn-secondary btn-sm delete-db-btn" data-db-id="${escapeHtml(db.dbId)}">Drop</button>
              </td>
            </tr>
          `;
          }).join('')
        : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1rem;">No managed databases yet.</td></tr>`;

      const mailRows = currentMailboxes.length
        ? currentMailboxes.map((m) => `
            <tr>
              <td><strong>${escapeHtml(m.email)}</strong><div style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(m.mailId)}</div></td>
              <td style="font-family:var(--font-mono);font-size:0.8rem;">${Number(m.usedMB || 0)} MB / ${Math.round(Number(m.quotaMB || 10240) / 1024)} GB</td>
              <td><span class="status-indicator is-active">${escapeHtml(m.status)}</span></td>
              <td style="white-space:nowrap;">
                <button type="button" class="btn btn-secondary btn-sm copy-text-btn" data-copy="IMAP: mail.dphost.com:993 (SSL) | SMTP: mail.dphost.com:587 (TLS) | User: ${escapeHtml(m.email)}" data-label="Copied IMAP/SMTP details">Config</button>
                <button type="button" class="btn btn-secondary btn-sm delete-mail-btn" data-mail-id="${escapeHtml(m.mailId)}">Remove</button>
              </td>
            </tr>
          `).join('')
        : `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:1rem;">No business mailboxes created yet.</td></tr>`;

      const defaultMailDomain = currentDomains[0]?.domain || 'yourdomain.com';

      tabBodyHtml = `
        <div class="console-grid-2">
          <div class="console-panel">
            <div class="console-panel-head">
              <span class="console-panel-title">Managed Databases (${currentDatabases.length})</span>
            </div>
            <form id="create-db-form" style="display:flex;gap:0.5rem;margin-bottom:1rem;flex-wrap:wrap;">
              <input type="text" id="new-db-name" class="form-control" placeholder="db_name (e.g. app_prod)" style="flex:1;min-width:150px;padding:0.45rem 0.65rem;font-size:0.84rem;" required>
              <select id="new-db-engine" class="form-control" style="max-width:160px;padding:0.45rem 0.65rem;font-size:0.84rem;">
                <option value="MySQL 8.0">MySQL 8.0</option>
                <option value="PostgreSQL 16">PostgreSQL 16</option>
                <option value="Redis 7">Redis 7</option>
              </select>
              <button type="submit" class="btn btn-primary btn-sm">+ Create DB</button>
            </form>
            <div class="console-data-table-wrap">
              <table class="console-data-table">
                <thead><tr><th>Database</th><th>Engine</th><th>Host:Port</th><th>Size</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>${dbRows}</tbody>
              </table>
            </div>
          </div>

          <div class="console-panel">
            <div class="console-panel-head">
              <span class="console-panel-title">Business Email Hosting (${currentMailboxes.length})</span>
            </div>
            <form id="create-mail-form" style="display:flex;gap:0.5rem;margin-bottom:1rem;flex-wrap:wrap;">
              <input type="text" id="new-mail-local" class="form-control" placeholder="support" style="flex:1;min-width:110px;padding:0.45rem 0.65rem;font-size:0.84rem;" required>
              <input type="text" id="new-mail-domain" class="form-control" value="${escapeHtml(defaultMailDomain)}" style="flex:1.2;min-width:140px;padding:0.45rem 0.65rem;font-size:0.84rem;" required>
              <button type="submit" class="btn btn-primary btn-sm">+ Add Mailbox</button>
            </form>
            <div class="console-data-table-wrap">
              <table class="console-data-table">
                <thead><tr><th>Mailbox</th><th>Storage</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>${mailRows}</tbody>
              </table>
            </div>
            <div style="margin-top:0.85rem;padding:0.75rem;background:var(--bg-surface-alt);border-radius:var(--radius-sm);font-size:0.78rem;color:var(--text-secondary);">
              <strong>Webmail &amp; IMAP/SMTP:</strong> Host <code style="font-family:var(--font-mono);">mail.dphost.com</code> &middot; IMAP SSL: 993 &middot; SMTP TLS: 587
            </div>
          </div>
        </div>
      `;
    } else if (consoleTab === 'files') {
      const visibleFiles = clientFiles.filter((f) =>
        !fileSearchFilter || f.name.toLowerCase().includes(fileSearchFilter.toLowerCase())
      );
      const fileRowsHtml = visibleFiles.length
        ? visibleFiles
            .map((fdata) => {
              const isActive = fdata.name === selectedFileName;
              return `
                <tr class="file-row ${isActive ? 'active' : ''}" data-filename="${escapeHtml(fdata.name)}">
                  <td><strong>📄 ${escapeHtml(fdata.name)}</strong></td>
                  <td style="font-family:var(--font-mono);font-size:0.78rem;color:var(--text-muted);">${Number(fdata.size || 0)} B</td>
                  <td style="font-family:var(--font-mono);font-size:0.78rem;">${escapeHtml(fdata.perms || '0644')}</td>
                  <td style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(fdata.modified || '—')}</td>
                </tr>
              `;
            })
            .join('')
        : `<tr><td colspan="4" style="text-align:center;padding:1.25rem;color:var(--text-muted);">${clientFilesLoading ? 'Loading server files...' : 'No matching files in directory.'}</td></tr>`;

      const isHtmlSelected = /\.html?$/i.test(selectedFileName || '');

      tabBodyHtml = `
        <div class="file-manager-layout">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;gap:0.5rem;flex-wrap:wrap;">
              <div style="font-family:var(--font-mono);font-size:0.82rem;color:var(--text-secondary);">
                📁 ${escapeHtml(clientFilesRoot || `/home/${userSlug}/public_html`)}
              </div>
              <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                <input type="search" id="console-file-search" class="form-control" value="${escapeHtml(fileSearchFilter)}" placeholder="Filter files..." style="max-width:140px;padding:0.3rem 0.6rem;font-size:0.8rem;">
                <button type="button" class="btn btn-secondary btn-sm" id="console-reload-files-btn">↻ Reload</button>
                <button type="button" class="btn btn-secondary btn-sm" id="console-new-file-btn">+ New File</button>
              </div>
            </div>
            <div class="file-table-wrap">
              <table class="file-table">
                <thead>
                  <tr>
                    <th>File Name</th>
                    <th>Size</th>
                    <th>Perms</th>
                    <th>Modified</th>
                  </tr>
                </thead>
                <tbody>${fileRowsHtml}</tbody>
              </table>
            </div>
          </div>

          <div class="file-editor-box">
            <div class="file-editor-header">
              <div>
                <strong style="font-family:var(--font-mono);font-size:0.88rem;color:var(--color-primary);">${escapeHtml(selectedFileName || 'No file selected')}</strong>
                <span style="font-size:0.74rem;color:var(--text-muted);margin-left:0.5rem;">(${escapeHtml(activeFile.perms || '0644')})</span>
              </div>
              <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
                ${isHtmlSelected ? `<button type="button" class="btn btn-secondary btn-sm" id="console-preview-file-btn">👁️ Preview</button>` : ''}
                <button type="button" class="btn btn-secondary btn-sm" id="console-rename-file-btn" ${!selectedFileName ? 'disabled' : ''}>Rename</button>
                <button type="button" class="btn btn-secondary btn-sm" id="console-delete-file-btn" ${!selectedFileName ? 'disabled' : ''}>Delete</button>
                <button type="button" class="btn btn-secondary btn-sm" id="console-download-file-btn" ${!selectedFileName ? 'disabled' : ''}>Download</button>
                <button type="button" class="btn btn-primary btn-sm" id="console-save-file-btn" ${!selectedFileName ? 'disabled' : ''}>Save File</button>
              </div>
            </div>
            <textarea id="console-file-editor" class="file-editor-textarea" spellcheck="false">${escapeHtml(activeFile.content || '')}</textarea>
          </div>
        </div>
      `;
    } else {
      const activeTicket = currentTickets.find((t) => t.ticketId === selectedTicketId) || currentTickets[0] || null;
      const ticketListHtml = currentTickets.length
        ? currentTickets.map((t) => `
            <div class="domain-row ticket-select-row" data-ticket-id="${escapeHtml(t.ticketId)}" style="cursor:pointer;${activeTicket && activeTicket.ticketId === t.ticketId ? 'background:var(--bg-surface);border-left:3px solid var(--color-primary);padding-left:0.65rem;' : ''}">
              <div>
                <strong style="font-size:0.86rem;">${escapeHtml(t.subject)}</strong>
                <div style="font-size:0.74rem;color:var(--text-muted);font-family:var(--font-mono);">${escapeHtml(t.ticketId)} &middot; ${escapeHtml(t.category)} &middot; ${escapeHtml(t.priority)}</div>
              </div>
              <span class="status-indicator ${t.status === 'Resolved' || t.status === 'Closed' ? 'is-paid' : t.status === 'Awaiting Client' ? 'is-pending' : 'is-active'}">${escapeHtml(t.status)}</span>
            </div>
          `).join('')
        : `<div style="padding:1rem;color:var(--text-muted);font-size:0.84rem;text-align:center;">No support tickets opened yet.</div>`;

      const ticketThreadHtml = activeTicket
        ? `
          <div style="margin-top:1rem;padding-top:1rem;border-top:1px solid var(--border-subtle);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;flex-wrap:wrap;gap:0.5rem;">
              <div>
                <strong style="font-size:0.95rem;">${escapeHtml(activeTicket.subject)}</strong>
                <div style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(activeTicket.ticketId)} &middot; ${escapeHtml(activeTicket.category)}</div>
              </div>
              <span class="status-indicator is-active">${escapeHtml(activeTicket.status)}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:0.65rem;max-height:240px;overflow-y:auto;margin-bottom:0.85rem;">
              ${(activeTicket.messages || []).map((m) => `
                <div class="ticket-msg ${m.senderRole === 'admin' ? 'is-staff' : 'is-client'}">
                  <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--text-muted);margin-bottom:4px;">
                    <strong>${escapeHtml(m.senderName)} (${m.senderRole === 'admin' ? 'NOC Engineer' : 'You'})</strong>
                    <span>${escapeHtml(String(m.createdAt || '').slice(0, 16).replace('T', ' '))}</span>
                  </div>
                  <div style="font-size:0.85rem;white-space:pre-wrap;">${escapeHtml(m.body)}</div>
                </div>
              `).join('')}
            </div>
            <form id="client-ticket-reply-form" style="display:flex;gap:0.5rem;">
              <input type="text" id="client-ticket-reply-input" class="form-control" placeholder="Reply to NOC engineer..." style="flex:1;padding:0.5rem 0.75rem;font-size:0.84rem;" required>
              <button type="submit" class="btn btn-primary btn-sm">Send Reply</button>
            </form>
          </div>
        `
        : '';

      tabBodyHtml = `
        <div class="console-grid-2" style="margin-bottom:1.5rem;">
          <div class="console-panel">
            <div class="console-panel-head">
              <span class="console-panel-title">🎫 Open NOC Support Ticket</span>
            </div>
            <form id="create-ticket-form" style="display:flex;flex-direction:column;gap:0.75rem;">
              <input type="text" id="ticket-subject" class="form-control" placeholder="Subject (e.g. Need SSL or DNS migration help)" required>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;">
                <select id="ticket-category" class="form-control">
                  <option value="Technical / Server">Technical / Server</option>
                  <option value="DNS & Domain">DNS &amp; Domain</option>
                  <option value="Billing & Invoice">Billing &amp; Invoice</option>
                  <option value="Migration Request">Migration Request</option>
                  <option value="Security / Abuse">Security / Abuse</option>
                </select>
                <select id="ticket-priority" class="form-control">
                  <option value="Normal">Normal Priority</option>
                  <option value="High">High Priority</option>
                  <option value="Critical">Critical (Server Down)</option>
                  <option value="Low">Low Priority</option>
                </select>
              </div>
              <textarea id="ticket-message" class="form-control" rows="3" placeholder="Describe the issue, domain, or server ID..." required></textarea>
              <button type="submit" class="btn btn-primary btn-sm" style="align-self:flex-start;">Submit Ticket to 24/7 NOC</button>
            </form>
          </div>

          <div class="console-panel">
            <div class="console-panel-head">
              <span class="console-panel-title">Your Support Tickets (${currentTickets.length})</span>
            </div>
            <div class="domain-list" style="max-height:190px;overflow-y:auto;">${ticketListHtml}</div>
            ${ticketThreadHtml}
          </div>
        </div>

        <div class="console-panel" style="margin-bottom:1.5rem;">
          <div class="console-panel-head">
            <span class="console-panel-title">👤 Account Profile &amp; Tax Billing Details</span>
          </div>
          <form id="client-profile-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.75rem;align-items:end;">
            <div>
              <label style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Full Name</label>
              <input type="text" id="prof-name" class="form-control" value="${escapeHtml(currentUser.name || '')}">
            </div>
            <div>
              <label style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Phone</label>
              <input type="text" id="prof-phone" class="form-control" value="${escapeHtml(currentUser.phone || '')}">
            </div>
            <div>
              <label style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Company / GSTIN (Optional)</label>
              <input type="text" id="prof-gstin" class="form-control" value="${escapeHtml(currentUser.gstin || currentUser.company || '')}" placeholder="GSTIN / Org Name">
            </div>
            <div>
              <label style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Billing Address</label>
              <input type="text" id="prof-address" class="form-control" value="${escapeHtml(currentUser.address || '')}">
            </div>
            <div>
              <button type="submit" class="btn btn-secondary" style="width:100%;">Save Profile</button>
            </div>
          </form>
        </div>

        <form id="console-config-form">
          <div class="config-grid">
            <div class="config-card">
              <h3>⚙️ Server &amp; Runtime Configuration</h3>
              <p style="font-size:0.82rem;color:var(--text-muted);margin-bottom:0.85rem;">Tune your cloud container PHP/Node runtime, caching, and automated backups.</p>

              <div class="config-row">
                <div>
                  <div class="config-label">PHP Engine Version</div>
                  <div class="config-desc">Used for WordPress &amp; PHP apps</div>
                </div>
                <select class="form-control" id="cfg-php-version" style="max-width:170px;padding:0.45rem 0.7rem;font-size:0.85rem;">
                  <option value="8.3" ${cfg.phpVersion === '8.3' ? 'selected' : ''}>PHP 8.3 (Latest)</option>
                  <option value="8.2" ${cfg.phpVersion === '8.2' ? 'selected' : ''}>PHP 8.2 LTS</option>
                  <option value="8.1" ${cfg.phpVersion === '8.1' ? 'selected' : ''}>PHP 8.1</option>
                </select>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">App Runtime Environment</div>
                  <div class="config-desc">Managed container runtime</div>
                </div>
                <select class="form-control" id="cfg-node-runtime" style="max-width:170px;padding:0.45rem 0.7rem;font-size:0.85rem;">
                  <option value="Node.js 22 LTS" ${cfg.nodeRuntime === 'Node.js 22 LTS' ? 'selected' : ''}>Node.js 22 LTS</option>
                  <option value="Node.js 20 LTS" ${cfg.nodeRuntime === 'Node.js 20 LTS' ? 'selected' : ''}>Node.js 20 LTS</option>
                  <option value="Python 3.12" ${cfg.nodeRuntime === 'Python 3.12' ? 'selected' : ''}>Python 3.12</option>
                </select>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">LiteSpeed Enterprise Cache</div>
                  <div class="config-desc">Server-level LSCache acceleration</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-litespeed" ${cfg.litespeedCache ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">HTTP/3 (QUIC) &amp; Brotli</div>
                  <div class="config-desc">Low-latency edge compression</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-http3" ${cfg.http3Brotli ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">Force HTTPS / Auto-SSL</div>
                  <div class="config-desc">Redirect all HTTP traffic to TLS 1.3</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-https" ${cfg.forceHttps ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">Automated Cloud Backups</div>
                  <div class="config-desc">Off-site 30-day snapshot vault</div>
                </div>
                <select class="form-control" id="cfg-backup-schedule" style="max-width:170px;padding:0.45rem 0.7rem;font-size:0.85rem;">
                  <option value="Daily (02:00 UTC)" ${cfg.backupSchedule === 'Daily (02:00 UTC)' ? 'selected' : ''}>Daily (02:00 UTC)</option>
                  <option value="Every 12 Hours" ${cfg.backupSchedule === 'Every 12 Hours' ? 'selected' : ''}>Every 12 Hours</option>
                  <option value="Weekly (Sunday)" ${cfg.backupSchedule === 'Weekly (Sunday)' ? 'selected' : ''}>Weekly (Sunday)</option>
                </select>
              </div>
            </div>

            <div class="config-card">
              <h3>🔐 Domain, DNS &amp; Access Security</h3>
              <p style="font-size:0.82rem;color:var(--text-muted);margin-bottom:0.85rem;">Manage WHOIS privacy, registrar transfer lock, nameservers, and SFTP/SSH access.</p>

              <div class="config-row">
                <div>
                  <div class="config-label">WHOIS Privacy Guard</div>
                  <div class="config-desc">Mask personal contact details publicly</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-whois" ${cfg.whoisPrivacy ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">Registrar Transfer Lock</div>
                  <div class="config-desc">Prevent unauthorized domain transfers</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-lock" ${cfg.registrarLock ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">Auto-Renew Domain</div>
                  <div class="config-desc">Automatically renew 14 days before expiry</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-autorenew" ${cfg.autoRenew ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="config-row">
                <div>
                  <div class="config-label">SSH / SFTP Terminal Access</div>
                  <div class="config-desc">Host: <code style="font-family:var(--font-mono);">sftp.dphost.com:22</code></div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="cfg-ssh" ${cfg.sshAccess ? 'checked' : ''}>
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div class="console-2col-grid" style="margin-top:1rem;display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">
                <div>
                  <label style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Primary Nameserver</label>
                  <input type="text" class="form-control" id="cfg-ns1" value="${escapeHtml(cfg.ns1)}" style="padding:0.5rem 0.75rem;font-size:0.84rem;font-family:var(--font-mono);">
                </div>
                <div>
                  <label style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">Secondary Nameserver</label>
                  <input type="text" class="form-control" id="cfg-ns2" value="${escapeHtml(cfg.ns2)}" style="padding:0.5rem 0.75rem;font-size:0.84rem;font-family:var(--font-mono);">
                </div>
              </div>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:0.75rem;margin-top:1.5rem;flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary" id="console-reset-cfg-btn">Reset Defaults</button>
            <button type="submit" class="btn btn-primary">Save Configuration Settings</button>
          </div>
        </form>
      `;
    }

    section.innerHTML = `
      <div class="container">
        <div class="console-shell">
          <div class="console-topbar">
            <div class="console-user-meta">
              <div class="console-avatar">${escapeHtml(initials)}</div>
              <div>
                <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
                  <h2>${escapeHtml(currentUser.name || 'Executive Client')}</h2>
                  <span class="badge badge-success" style="background:rgba(16,185,129,0.2);color:#6ee7b7;border-color:rgba(16,185,129,0.4);">✓ Authenticated</span>
                </div>
                <div class="console-topbar-sub">
                  ${currentUser.username ? `ID: <strong>${escapeHtml(currentUser.username)}</strong> • ` : ''}${escapeHtml(currentUser.email || '')}
                  ${currentUser.phone ? ` • ${escapeHtml(currentUser.phone)}` : ''}
                  ${currentUser.address ? ` • ${escapeHtml(currentUser.address)}` : ''}
                </div>
              </div>
            </div>

            <div class="console-topbar-actions">
              <div class="console-telemetry-pill" id="home-server-telemetry"></div>
              <button type="button" class="btn btn-sm btn-outline-light" id="home-ping-btn">Ping Server</button>
              <button type="button" class="btn btn-sm btn-gold" id="home-signout-btn">Sign Out</button>
            </div>
          </div>

          <div class="console-tabs-bar">
            <div class="console-tabs">
              <button type="button" class="console-tab-btn ${consoleTab === 'overview' ? 'active' : ''}" data-console-tab="overview">
                📊 Overview
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'servers' ? 'active' : ''}" data-console-tab="servers">
                🖥️ Servers &amp; Backups
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'domains' ? 'active' : ''}" data-console-tab="domains">
                🌐 Domains &amp; DNS
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'databases' ? 'active' : ''}" data-console-tab="databases">
                🗄️ Databases &amp; Email
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'files' ? 'active' : ''}" data-console-tab="files">
                📁 File Manager
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'support' ? 'active' : ''}" data-console-tab="support">
                🎫 Support &amp; Settings${openTicketsCount ? ` (${openTicketsCount})` : ''}
              </button>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="home-refresh-btn">↻ Refresh</button>
          </div>

          <div class="console-body">
            ${tabBodyHtml}
          </div>
        </div>
      </div>
    `;

    renderServerStatusUI();

    // Wire topbar & tab controls
    section.querySelectorAll('[data-console-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        consoleTab = btn.dataset.consoleTab;
        renderHomeConsole();
      });
    });

    document.getElementById('home-ping-btn')?.addEventListener('click', () => wakeServer({ manual: true }));
    document.getElementById('home-signout-btn')?.addEventListener('click', handleSignOut);
    document.getElementById('home-refresh-btn')?.addEventListener('click', () => {
      refreshOrders();
      CartEngine.showToast('Console data refreshed.', 'info');
    });
    document.getElementById('console-goto-config-btn')?.addEventListener('click', () => {
      consoleTab = 'servers';
      renderHomeConsole();
    });
    document.getElementById('console-goto-dns-btn')?.addEventListener('click', () => {
      consoleTab = 'domains';
      renderHomeConsole();
    });

    // Overview billing/invoice buttons
    section.querySelectorAll('.home-pay-bill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof BillingEngine !== 'undefined') {
          BillingEngine.openPayBillModal(btn.dataset.billId, btn.dataset.token);
        }
      });
    });
    section.querySelectorAll('.home-view-bill-btn').forEach((btn) => {
      btn.addEventListener('click', () => openBillReceiptModal(btn.dataset.billId));
    });
    section.querySelectorAll('.home-view-inv-btn').forEach((btn) => {
      btn.addEventListener('click', () => openTaxInvoiceModal(btn.dataset.invId));
    });
    section.querySelectorAll('.home-email-inv-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof BillingEngine !== 'undefined') {
          BillingEngine.emailInvoiceCopy(btn.dataset.invId);
        }
      });
    });

    // Copy helper buttons
    section.querySelectorAll('.copy-text-btn').forEach((btn) => {
      btn.addEventListener('click', () => copyToClipboard(btn.dataset.copy, btn.dataset.label || 'Copied!'));
    });

    // Servers, App Installer & Backups interactions
    section.querySelectorAll('.svc-action-btn').forEach((btn) => {
      btn.addEventListener('click', () => handleServiceAction(btn.dataset.svcId, btn.dataset.action));
    });
    section.querySelectorAll('.install-app-btn').forEach((btn) => {
      btn.addEventListener('click', () => installAppTemplate(btn.dataset.app));
    });
    document.getElementById('create-snapshot-btn')?.addEventListener('click', () => {
      const svcName = currentServices[0]?.name || currentDomains[0]?.domain || 'Primary Cloud Node';
      createBackupSnapshot(svcName);
    });
    section.querySelectorAll('.restore-backup-btn').forEach((btn) => {
      btn.addEventListener('click', () => restoreBackupSnapshot(btn.dataset.backupId));
    });

    // Domains & DNS Zone interactions
    section.querySelectorAll('.domain-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const patch = {};
        patch[btn.dataset.field] = btn.dataset.val === 'true';
        toggleDomainSetting(btn.dataset.domain, patch);
      });
    });
    section.querySelectorAll('.dns-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const domain = document.getElementById('dns-zone-select')?.value || selectedDnsDomain || currentDnsZones[0]?.domain;
        if (!domain) return;
        const preset = btn.dataset.preset;
        if (preset === 'cpanel-subdomain') {
          const ip = window.prompt(`Enter HostingRaja / cPanel Server IPv4 address for panel.${domain} (e.g. 103.xx.xx.xx):`);
          if (!ip || !ip.trim()) return;
          applyDnsPreset(domain, preset, { ip: ip.trim(), host: 'panel' });
          return;
        }
        applyDnsPreset(domain, preset);
      });
    });
    document.getElementById('dns-zone-select')?.addEventListener('change', (e) => {
      selectedDnsDomain = e.target.value;
      renderHomeConsole();
    });
    document.getElementById('add-dns-record-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const domain = document.getElementById('dns-zone-select')?.value || selectedDnsDomain || currentDnsZones[0]?.domain;
      addDnsRecord({
        domain,
        type: document.getElementById('dns-type')?.value || 'A',
        name: document.getElementById('dns-name')?.value || '@',
        value: document.getElementById('dns-value')?.value || '',
        ttl: Number(document.getElementById('dns-ttl')?.value || 3600)
      });
    });
    section.querySelectorAll('.delete-dns-btn').forEach((btn) => {
      btn.addEventListener('click', () => deleteDnsRecord(btn.dataset.recId));
    });

    // Databases & Email interactions
    document.getElementById('create-db-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      createDatabase(
        document.getElementById('new-db-name')?.value || '',
        document.getElementById('new-db-engine')?.value || 'MySQL 8.0'
      );
    });
    section.querySelectorAll('.delete-db-btn').forEach((btn) => {
      btn.addEventListener('click', () => deleteDatabase(btn.dataset.dbId));
    });
    document.getElementById('create-mail-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      createMailbox(
        document.getElementById('new-mail-local')?.value || '',
        document.getElementById('new-mail-domain')?.value || '',
        10240
      );
    });
    section.querySelectorAll('.delete-mail-btn').forEach((btn) => {
      btn.addEventListener('click', () => deleteMailbox(btn.dataset.mailId));
    });

    // Support Tickets & Profile interactions
    section.querySelectorAll('.ticket-select-row').forEach((row) => {
      row.addEventListener('click', () => {
        selectedTicketId = row.dataset.ticketId;
        renderHomeConsole();
      });
    });
    document.getElementById('create-ticket-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      createTicket({
        subject: document.getElementById('ticket-subject')?.value || '',
        category: document.getElementById('ticket-category')?.value || 'Technical / Server',
        priority: document.getElementById('ticket-priority')?.value || 'Normal',
        message: document.getElementById('ticket-message')?.value || ''
      });
    });
    document.getElementById('client-ticket-reply-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('client-ticket-reply-input');
      const activeTicket = currentTickets.find((t) => t.ticketId === selectedTicketId) || currentTickets[0];
      if (activeTicket && input && input.value.trim()) {
        replyTicket(activeTicket.ticketId, input.value.trim());
      }
    });
    document.getElementById('client-profile-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      saveClientProfile({
        name: document.getElementById('prof-name')?.value || '',
        phone: document.getElementById('prof-phone')?.value || '',
        gstin: document.getElementById('prof-gstin')?.value || '',
        address: document.getElementById('prof-address')?.value || ''
      });
    });

    // File Manager interactions
    section.querySelectorAll('.file-row').forEach((row) => {
      row.addEventListener('click', () => {
        selectedFileName = row.dataset.filename;
        renderHomeConsole();
      });
    });

    document.getElementById('console-save-file-btn')?.addEventListener('click', async () => {
      const editor = document.getElementById('console-file-editor');
      if (!editor || !selectedFileName) return;
      await saveServerFile(selectedFileName, editor.value);
    });

    document.getElementById('console-delete-file-btn')?.addEventListener('click', async () => {
      if (!selectedFileName) return;
      if (!window.confirm(`Delete ${selectedFileName} from server?`)) return;
      await deleteServerFile(selectedFileName);
    });

    document.getElementById('console-reload-files-btn')?.addEventListener('click', () => {
      loadClientFiles(true);
    });

    document.getElementById('console-download-file-btn')?.addEventListener('click', () => {
      if (!selectedFileName) return;
      const editor = document.getElementById('console-file-editor');
      const blob = new Blob([editor ? editor.value : ''], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = selectedFileName;
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById('console-file-search')?.addEventListener('input', (e) => {
      fileSearchFilter = e.target.value || '';
      renderHomeConsole();
      const input = document.getElementById('console-file-search');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });

    document.getElementById('console-preview-file-btn')?.addEventListener('click', () => {
      const editor = document.getElementById('console-file-editor');
      const modal = document.getElementById('html-preview-modal');
      const frame = document.getElementById('html-preview-frame');
      const title = document.getElementById('html-preview-title');
      if (modal && frame && editor) {
        if (title) title.textContent = `Preview: ${selectedFileName}`;
        frame.srcdoc = editor.value;
        modal.showModal();
      }
    });

    document.getElementById('console-rename-file-btn')?.addEventListener('click', async () => {
      if (!selectedFileName) return;
      const nextName = window.prompt(`Rename ${selectedFileName} to:`, selectedFileName);
      if (!nextName || !nextName.trim() || nextName.trim() === selectedFileName) return;
      await renameServerFile(selectedFileName, nextName.trim());
    });

    document.getElementById('console-new-file-btn')?.addEventListener('click', async () => {
      const rawName = window.prompt('Enter new file name (e.g. about.html, style.css, php.ini):');
      if (!rawName || !rawName.trim()) return;
      const cleanName = rawName.trim().replace(/[^a-zA-Z0-9._-]/g, '');
      if (!cleanName) return;
      await saveServerFile(cleanName, `# ${cleanName}\n`);
    });

    // Configuration form interactions
    document.getElementById('console-config-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nextCfg = {
        phpVersion: document.getElementById('cfg-php-version')?.value || '8.3',
        nodeRuntime: document.getElementById('cfg-node-runtime')?.value || 'Node.js 22 LTS',
        litespeedCache: !!document.getElementById('cfg-litespeed')?.checked,
        http3Brotli: !!document.getElementById('cfg-http3')?.checked,
        forceHttps: !!document.getElementById('cfg-https')?.checked,
        backupSchedule: document.getElementById('cfg-backup-schedule')?.value || 'Daily (02:00 UTC)',
        whoisPrivacy: !!document.getElementById('cfg-whois')?.checked,
        registrarLock: !!document.getElementById('cfg-lock')?.checked,
        autoRenew: !!document.getElementById('cfg-autorenew')?.checked,
        sshAccess: !!document.getElementById('cfg-ssh')?.checked,
        ns1: (document.getElementById('cfg-ns1')?.value || 'ns1.dphost.com').trim(),
        ns2: (document.getElementById('cfg-ns2')?.value || 'ns2.dphost.com').trim()
      };
      saveServerConfigToBackend(nextCfg);
    });

    document.getElementById('console-reset-cfg-btn')?.addEventListener('click', () => {
      saveServerConfigToBackend(getDefaultConfig());
      renderHomeConsole();
    });
  }

  function init() {
    // Immediate wake ping on load + 10-minute active-tab heartbeat
    wakeServer({ manual: false });
    if (keepAliveInterval) clearInterval(keepAliveInterval);
    keepAliveInterval = setInterval(sendHeartbeatPing, KEEP_ALIVE_MS);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeatPing();
      }
    });

    restoreSession();
  }

  return {
    init,
    apiFetch,
    wakeServer,
    openPortalModal,
    refreshPortal: refreshOrders,
    getCurrentUser,
    setCustomApiBase
  };
})();
