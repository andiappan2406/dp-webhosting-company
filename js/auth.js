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
  let authTab = 'password'; // 'password' | 'otp'
  let consoleTab = 'overview'; // 'overview' | 'files' | 'config'
  let selectedFileName = '.htaccess';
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
              <div style="display:flex;gap:0.45rem;flex-wrap:wrap;margin-top:6px;">
                ${d.whoisPrivacy ? '<span class="badge badge-primary" style="font-size:0.68rem;">WHOIS Privacy</span>' : ''}
                ${d.registrarLock ? '<span class="badge badge-grey" style="font-size:0.68rem;">Registry Lock</span>' : ''}
                ${d.duration ? `<span class="badge badge-grey" style="font-size:0.68rem;">Term: ${escapeHtml(d.duration)}</span>` : ''}
              </div>
              ${d.registeredAt ? `<div style="font-size:0.75rem;color:var(--text-secondary);margin-top:5px;">Registered: <strong>${escapeHtml(d.registeredAt)}</strong>${d.expiresAt ? ` • Renews: <strong>${escapeHtml(d.expiresAt)}</strong>` : ''}</div>` : ''}
              ${d.nameservers?.length ? `<div style="font-size:0.74rem;color:var(--text-muted);margin-top:3px;">NS: ${d.nameservers.map(escapeHtml).join(' / ')}</div>` : ''}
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

  /* --- PER-CLIENT FILES & CONFIGURATION STORAGE --- */
  function getClientKeySuffix() {
    return (currentUser && (currentUser.username || currentUser.email || 'default')).toLowerCase();
  }

  function getDefaultFiles() {
    const primaryDomain = currentDomains[0]?.domain || 'yourapp.dpweb.in';
    const userSlug = (currentUser?.username || 'client').toLowerCase();
    return {
      '.htaccess': {
        perms: '0644',
        updated: '2026-12-06',
        content: `# dpweb LiteSpeed Enterprise & Security Rules (${primaryDomain})\nRewriteEngine On\nRewriteCond %{HTTPS} !=on\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]\n\n<IfModule LiteSpeed>\n  CacheLookup on\n  CacheEnable public /\n</IfModule>\n\nHeader set X-Frame-Options "SAMEORIGIN"\nHeader set X-Content-Type-Options "nosniff"\n`
      },
      '.env.production': {
        perms: '0600',
        updated: '2026-12-06',
        content: `# Production Environment Configuration\nAPP_ENV=production\nAPP_URL=https://${primaryDomain}\nNODE_ENV=production\nPORT=3000\nCACHE_DRIVER=redis\nSESSION_DRIVER=secure_cookie\nSSL_ENFORCED=true\n`
      },
      'litespeed-vhost.conf': {
        perms: '0644',
        updated: '2026-12-05',
        content: `virtualHost ${primaryDomain} {\n  vhRoot                  /home/${userSlug}/public_html/\n  enableGzip              1\n  enableBr                1\n  enableIpGeo             1\n  phpHandler              lsphp83\n  http3                   1\n}\n`
      },
      'wp-config.php': {
        perms: '0600',
        updated: '2026-12-04',
        content: `<?php\ndefine('DB_NAME', '${userSlug}_prod');\ndefine('DB_USER', '${userSlug}_admin');\ndefine('DB_HOST', '127.0.0.1');\ndefine('WP_CACHE', true);\ndefine('FORCE_SSL_ADMIN', true);\n`
      },
      'robots.txt': {
        perms: '0644',
        updated: '2026-12-01',
        content: `User-agent: *\nAllow: /\nSitemap: https://${primaryDomain}/sitemap.xml\n`
      }
    };
  }

  function getClientFiles() {
    const key = `dp_client_files_${getClientKeySuffix()}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length) return parsed;
      }
    } catch {}
    return getDefaultFiles();
  }

  function saveClientFiles(filesObj) {
    const key = `dp_client_files_${getClientKeySuffix()}`;
    localStorage.setItem(key, JSON.stringify(filesObj));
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
    const key = `dp_client_config_${getClientKeySuffix()}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) return Object.assign(getDefaultConfig(), JSON.parse(raw));
    } catch {}
    return getDefaultConfig();
  }

  function saveClientConfig(cfg) {
    const key = `dp_client_config_${getClientKeySuffix()}`;
    localStorage.setItem(key, JSON.stringify(cfg));
  }

  /* --- WIDE HOME-PAGE EXECUTIVE CLIENT CONSOLE --- */
  function renderHomeConsole() {
    const section = document.getElementById('client-console-section');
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

    const filesMap = getClientFiles();
    if (!filesMap[selectedFileName]) {
      selectedFileName = Object.keys(filesMap)[0] || '.htaccess';
    }
    const activeFile = filesMap[selectedFileName] || { perms: '0644', updated: '2026-12-06', content: '' };
    const cfg = getClientConfig();
    const userSlug = (currentUser.username || currentUser.email?.split('@')[0] || 'client').toLowerCase();

    const domainsHtml = currentDomains.length
      ? currentDomains
          .map(
            (d) => `
          <div style="background:var(--bg-surface-alt);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.95rem;margin-bottom:0.7rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
              <strong style="font-size:1rem;color:var(--color-primary);">🌐 ${escapeHtml(d.domain)}</strong>
              <span class="badge badge-success">${escapeHtml(d.status || 'Active')}</span>
            </div>
            <div style="display:flex;gap:0.45rem;flex-wrap:wrap;margin-top:6px;">
              ${d.whoisPrivacy ? '<span class="badge badge-primary" style="font-size:0.68rem;">WHOIS Privacy</span>' : ''}
              ${d.registrarLock ? '<span class="badge badge-grey" style="font-size:0.68rem;">Registry Lock</span>' : ''}
              ${d.duration ? `<span class="badge badge-grey" style="font-size:0.68rem;">Term: ${escapeHtml(d.duration)}</span>` : ''}
            </div>
            ${d.registeredAt ? `<div style="font-size:0.78rem;color:var(--text-secondary);margin-top:6px;">Registered: <strong>${escapeHtml(d.registeredAt)}</strong>${d.expiresAt ? ` • Renews: <strong>${escapeHtml(d.expiresAt)}</strong>` : ''}</div>` : ''}
            ${d.nameservers?.length ? `<div style="font-size:0.76rem;color:var(--text-muted);margin-top:3px;">NS: ${d.nameservers.map(escapeHtml).join(' / ')}</div>` : ''}
          </div>`
          )
          .join('')
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.86rem;text-align:center;">No domains registered yet. Search above to register your domain.</div>`;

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
          <div style="background:${isPaid ? 'var(--bg-surface-alt)' : '#fef9eb'};border:1px solid ${isPaid ? 'var(--border-subtle)' : '#ebd089'};border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:0.6rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
              <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.84rem;">${escapeHtml(b.billId)}</strong>
              <div style="display:flex;align-items:center;gap:0.4rem;">
                <span style="font-size:0.74rem;color:var(--text-muted);">Due: ${escapeHtml(b.dueDate)}</span>
                <span class="badge ${isPaid ? 'badge-success' : 'badge-primary'}" style="font-size:0.68rem;">${escapeHtml(b.status)}</span>
              </div>
            </div>
            <div style="font-size:0.86rem;color:var(--text-primary);margin-top:4px;font-weight:600;">${escapeHtml(b.description)}</div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;gap:0.5rem;flex-wrap:wrap;">
              <strong style="color:var(--color-primary);font-size:0.92rem;">${escapeHtml(amtFormatted)}</strong>
              ${!isPaid
                ? `<button type="button" class="btn btn-primary btn-sm home-pay-bill-btn" data-bill-id="${escapeHtml(b.billId)}" data-token="${escapeHtml(b.paymentToken || '')}">Pay Now &rarr;</button>`
                : `<button type="button" class="btn btn-secondary btn-sm home-email-inv-btn" data-inv-id="${escapeHtml(b.billId)}">Email Receipt</button>`}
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
          <div style="background:var(--bg-surface-alt);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.85rem;margin-bottom:0.6rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
              <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.84rem;">${escapeHtml(inv.invoiceId)}</strong>
              <div style="display:flex;align-items:center;gap:0.4rem;">
                <span style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(inv.date)}</span>
                <span class="badge badge-success" style="font-size:0.68rem;">✓ ${escapeHtml(inv.status || 'Paid')}</span>
              </div>
            </div>
            <div style="font-size:0.86rem;color:var(--text-primary);margin-top:4px;font-weight:600;">
              ${escapeHtml(inv.service)} ${inv.duration ? `<span style="font-weight:400;color:var(--text-muted);">(${escapeHtml(inv.duration)})</span>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.76rem;color:var(--text-muted);margin-top:4px;flex-wrap:wrap;gap:0.35rem;">
              <span>${escapeHtml(inv.paymentMethod)} • Taxable ₹${Number(inv.taxableINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })} + GST ₹${Number(inv.taxINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              <div style="display:flex;align-items:center;gap:0.45rem;">
                <strong style="color:var(--text-primary);font-size:0.88rem;">₹${Number(inv.totalINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>
                <button type="button" class="btn btn-secondary btn-sm home-email-inv-btn" data-inv-id="${escapeHtml(inv.invoiceId)}" style="padding:0.22rem 0.55rem;font-size:0.72rem;">Email Copy</button>
              </div>
            </div>
          </div>`
          )
          .join('')
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.86rem;text-align:center;">No invoices recorded yet.</div>`;

    const ordersHtml = currentOrders.length
      ? currentOrders
          .map(
            (o) => `
          <div style="background:var(--bg-surface-alt);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.8rem;margin-bottom:0.55rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong style="font-family:var(--font-mono);color:var(--color-primary);font-size:0.85rem;">#${escapeHtml(o.orderId)}</strong>
              <span class="badge badge-success">${escapeHtml(o.status || 'Active')}</span>
            </div>
            <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px;">
              ${escapeHtml(o.datacenter || 'global')} • ${escapeHtml((o.items || []).map((i) => i.name).join(', ') || 'Cloud Services')}
            </div>
          </div>`
          )
          .join('')
      : `<div style="padding:1rem;border:1px dashed var(--border-subtle);border-radius:var(--radius-sm);color:var(--text-muted);font-size:0.86rem;text-align:center;">No active provisioned orders yet. Add a domain or cloud plan to provision!</div>`;

    let tabBodyHtml = '';
    if (consoleTab === 'overview') {
      tabBodyHtml = `
        <div class="console-grid-2">
          <div style="display:flex;flex-direction:column;gap:1.5rem;">
            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Registered Client Domains (${currentDomains.length})</span>
                <button type="button" class="btn btn-secondary btn-sm" id="console-goto-config-btn">Manage DNS &amp; Lock</button>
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
            ${billsHtml ? `
            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Billing Notices &amp; Due Collection (${currentBills.length})</span>
              </div>
              ${billsHtml}
            </div>` : ''}

            <div class="console-panel">
              <div class="console-panel-head">
                <span class="console-panel-title">Invoice History (${currentInvoices.length})</span>
                <span style="font-size:0.82rem;font-weight:800;color:var(--color-emerald);">
                  Total Settled: ₹${invoicesTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })} (Due ₹0.00)
                </span>
              </div>
              <div style="max-height:380px;overflow-y:auto;padding-right:4px;">${invoicesHtml}</div>
            </div>
          </div>
        </div>
      `;
    } else if (consoleTab === 'files') {
      const fileRowsHtml = Object.entries(filesMap)
        .map(([fname, fdata]) => {
          const isActive = fname === selectedFileName;
          const byteLen = new Blob([fdata.content || '']).size;
          return `
            <tr class="file-row ${isActive ? 'active' : ''}" data-filename="${escapeHtml(fname)}">
              <td><strong>📄 ${escapeHtml(fname)}</strong></td>
              <td style="font-family:var(--font-mono);font-size:0.78rem;color:var(--text-muted);">${byteLen} B</td>
              <td style="font-family:var(--font-mono);font-size:0.78rem;">${escapeHtml(fdata.perms || '0644')}</td>
              <td style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(fdata.updated || '2026-12-06')}</td>
            </tr>
          `;
        })
        .join('');

      tabBodyHtml = `
        <div class="file-manager-layout">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;gap:0.5rem;flex-wrap:wrap;">
              <div style="font-family:var(--font-mono);font-size:0.82rem;color:var(--text-secondary);">
                📁 /home/${escapeHtml(userSlug)}/public_html
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="console-new-file-btn">+ New Config File</button>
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
                <strong style="font-family:var(--font-mono);font-size:0.88rem;color:var(--color-primary);">${escapeHtml(selectedFileName)}</strong>
                <span style="font-size:0.74rem;color:var(--text-muted);margin-left:0.5rem;">(${escapeHtml(activeFile.perms || '0644')})</span>
              </div>
              <div style="display:flex;gap:0.5rem;">
                <button type="button" class="btn btn-secondary btn-sm" id="console-download-file-btn">Download</button>
                <button type="button" class="btn btn-primary btn-sm" id="console-save-file-btn">Save File</button>
              </div>
            </div>
            <textarea id="console-file-editor" class="file-editor-textarea" spellcheck="false">${escapeHtml(activeFile.content || '')}</textarea>
          </div>
        </div>
      `;
    } else {
      tabBodyHtml = `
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

              <div style="margin-top:1rem;display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">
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
                📊 Overview &amp; Domains
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'files' ? 'active' : ''}" data-console-tab="files">
                📁 Files &amp; File Manager
              </button>
              <button type="button" class="console-tab-btn ${consoleTab === 'config' ? 'active' : ''}" data-console-tab="config">
                ⚙️ Configuration &amp; Settings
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
      consoleTab = 'config';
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
    section.querySelectorAll('.home-email-inv-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof BillingEngine !== 'undefined') {
          BillingEngine.emailInvoiceCopy(btn.dataset.invId);
        }
      });
    });

    // File Manager interactions
    section.querySelectorAll('.file-row').forEach((row) => {
      row.addEventListener('click', () => {
        selectedFileName = row.dataset.filename;
        renderHomeConsole();
      });
    });

    document.getElementById('console-save-file-btn')?.addEventListener('click', () => {
      const editor = document.getElementById('console-file-editor');
      if (!editor) return;
      const updatedFiles = getClientFiles();
      updatedFiles[selectedFileName] = {
        perms: updatedFiles[selectedFileName]?.perms || '0644',
        updated: new Date().toISOString().slice(0, 10),
        content: editor.value
      };
      saveClientFiles(updatedFiles);
      CartEngine.showToast(`Saved ${selectedFileName}`, 'success');
      renderHomeConsole();
    });

    document.getElementById('console-download-file-btn')?.addEventListener('click', () => {
      const editor = document.getElementById('console-file-editor');
      const blob = new Blob([editor ? editor.value : ''], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = selectedFileName;
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById('console-new-file-btn')?.addEventListener('click', () => {
      const rawName = window.prompt('Enter new configuration file name (e.g. nginx.conf, php.ini):');
      if (!rawName || !rawName.trim()) return;
      const cleanName = rawName.trim().replace(/[^a-zA-Z0-9._-]/g, '');
      if (!cleanName) return;
      const updatedFiles = getClientFiles();
      if (!updatedFiles[cleanName]) {
        updatedFiles[cleanName] = {
          perms: '0644',
          updated: new Date().toISOString().slice(0, 10),
          content: `# ${cleanName}\n`
        };
        saveClientFiles(updatedFiles);
      }
      selectedFileName = cleanName;
      renderHomeConsole();
      CartEngine.showToast(`Opened ${cleanName}`, 'info');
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
      saveClientConfig(nextCfg);
      CartEngine.showToast('Server & domain configuration saved!', 'success');
    });

    document.getElementById('console-reset-cfg-btn')?.addEventListener('click', () => {
      saveClientConfig(getDefaultConfig());
      renderHomeConsole();
      CartEngine.showToast('Configuration reset to recommended defaults.', 'info');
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
