/* ==========================================================================
   DP HOSTING & DOMAINS - CORE APPLICATION LOGIC
   Theme switcher, Billing Toggle, Ping Simulator, Modals, Support Chat,
   Scroll-To-Top, Stat Counters, Intersection Observer
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  // Initialize Domain Search Engine
  DomainSearchEngine.init();

  // Initialize Cart & Live Global Currency Sync
  CartEngine.renderCart();
  CartEngine.updateAllPricesOnPage();

  // Initialize Mail Auth & Render Wake/Ping Engine
  if (typeof AuthEngine !== 'undefined') {
    AuthEngine.init();
  }

  // Initialize Billing Collection Mailing & Payment Settlement Engine
  if (typeof BillingEngine !== 'undefined') {
    BillingEngine.init();
  }

  // Initialize Interactive Components
  initThemeToggle();
  initCurrencySelector();
  initBillingCycleSwitcher();
  CartEngine.syncLiveRates();
  initLatencySimulator();
  initCartDrawerControls();
  initModals();
  initNewsletterForm();
  initSupportChat();
  initMobileNav();
  initCouponForm();

  // Modern UI & Performance Enhancements
  initScrollEffects();
  initScrollTopButton();
  initIntersectionAnimations();
  initCounterAnimations();
});

/* --- THEME TOGGLE (Light Rose/White Default & Charcoal Dark) --- */
function initThemeToggle() {
  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const themeIcon = document.getElementById('theme-toggle-icon');

  // Default to crisp White / Grey / Light Rose theme
  const savedTheme = localStorage.getItem('dp_theme_v2') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  updateThemeIcon(savedTheme);

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const nextTheme = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', nextTheme);
      localStorage.setItem('dp_theme_v2', nextTheme);
      updateThemeIcon(nextTheme);
      CartEngine.showToast(`Switched to ${nextTheme === 'light' ? 'Emerald & Ivory' : 'Dark Forest'} theme`, 'info');
    });
  }

  function updateThemeIcon(theme) {
    if (!themeIcon) return;
    if (theme === 'light') {
      themeIcon.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="5"></circle>
          <line x1="12" y1="1" x2="12" y2="3"></line>
          <line x1="12" y1="21" x2="12" y2="23"></line>
          <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>
          <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>
          <line x1="1" y1="12" x2="3" y2="12"></line>
          <line x1="21" y1="12" x2="23" y2="12"></line>
          <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>
          <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>
        </svg>
      `;
    } else {
      themeIcon.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
        </svg>
      `;
    }
  }
}

/* --- DYNAMIC CURRENCY & COUNTRY SELECTOR --- */
function initCurrencySelector() {
  const currencies = CartEngine.getCurrencies();
  const currencySelects = document.querySelectorAll('.currency-select');

  const optionsHtml = Object.entries(currencies)
    .map(([code, meta]) => `<option value="${code}">${meta.flag} ${code} (${meta.symbol})</option>`)
    .join('');

  currencySelects.forEach((select) => {
    select.innerHTML = optionsHtml;
    select.value = CartEngine.getCurrency();
    select.addEventListener('change', (e) => {
      const next = e.target.value;
      CartEngine.setCurrency(next);
      const info = currencies[next];
      CartEngine.showToast(
        `Prices converted to ${info ? `${info.flag} ${info.name} (${next})` : next}`,
        'info'
      );
    });
  });

  function updateCurrencyBadge() {
    const badge = document.getElementById('fx-rate-status');
    if (!badge) return;
    const code = CartEngine.getCurrency();
    const cur = currencies[code];
    if (!cur) return;
    const srcLabel = CartEngine.getRateSource() === 'live' ? 'Live FX' : 'Standard FX';
    badge.textContent =
      code === 'USD'
        ? `${cur.flag} USD Base Pricing`
        : `${cur.flag} 1 USD = ${cur.rate.toFixed(cur.decimals === 0 ? 1 : 2)} ${code} (${srcLabel})`;
  }

  CartEngine.onCurrencyChange(() => {
    updatePlanPricesUI();
    DomainSearchEngine.refreshCurrencyViews();
    updateCurrencyBadge();
  });

  updateCurrencyBadge();
}

/* --- BILLING CYCLE SWITCHER (Monthly vs Annually) --- */
let activeBillingCycle = 'annual'; // 'monthly' | 'annual'

const PLAN_PRICES = {
  basic4k: {
    monthly: 47.06,
    annual: 47.06,
    oldPrice: 58.82,
    fixedINRMonthly: 4000,
    fixedINRAnnual: 4000,
    fixedINROld: 5000,
    saveAnnual: 'Save 20%',
    saveMonthly: 'Save 20%',
    name: 'Basic Server & Database'
  },
  domain7k: {
    monthly: 9.40,
    annual: 83.29,
    oldPrice: 116.47,
    fixedINRMonthly: 799,
    fixedINRAnnual: 7080,
    fixedINROld: 9900,
    isFlatAnnual: true,
    saveAnnual: 'Save 28%',
    saveMonthly: 'Starter Pack',
    name: 'Domain & Starter 7K'
  },
  starter: {
    monthly: 189.00,
    annual: 149.00,
    oldPrice: 249.00,
    saveAnnual: 'Save 40%',
    saveMonthly: 'Save 24%',
    name: 'Boutique Cloud'
  },
  business: {
    monthly: 499.00,
    annual: 399.00,
    oldPrice: 649.00,
    saveAnnual: 'Save 38%',
    saveMonthly: 'Save 23%',
    name: 'Executive Cloud Pro'
  },
  vps: {
    monthly: 1099.00,
    annual: 899.00,
    oldPrice: 1399.00,
    saveAnnual: 'Save 36%',
    saveMonthly: 'Save 21%',
    name: 'Dedicated Hyper-VPS'
  },
  enterprise: {
    monthly: 2999.00,
    annual: 2499.00,
    oldPrice: 3799.00,
    saveAnnual: 'Save 34%',
    saveMonthly: 'Save 21%',
    name: 'Sovereign Enterprise'
  }
};

function initBillingCycleSwitcher() {
  const options = document.querySelectorAll('.billing-option');
  options.forEach(opt => {
    opt.addEventListener('click', () => {
      options.forEach(o => o.classList.remove('active'));
      opt.classList.add('active');
      activeBillingCycle = opt.getAttribute('data-cycle');
      updatePlanPricesUI();
    });
  });
  updatePlanPricesUI();
}

function updatePlanPricesUI() {
  Object.keys(PLAN_PRICES).forEach(key => {
    const el = document.getElementById(`price-${key}`);
    const oldEl = document.getElementById(`old-price-${key}`);
    const saveEl = document.getElementById(`save-chip-${key}`);
    const badgeEl = document.getElementById(`badge-${key}`);
    const cycleEl = document.getElementById(`cycle-${key}`);
    const renewEl = document.getElementById(`renew-${key}`);
    const priceData = PLAN_PRICES[key];
    const isAnnual = activeBillingCycle === 'annual';
    const amount = isAnnual ? priceData.annual : priceData.monthly;
    const fixedINR = isAnnual ? (priceData.fixedINRAnnual ?? null) : (priceData.fixedINRMonthly ?? null);

    if (el) {
      el.setAttribute('data-usd', amount);
      if (fixedINR !== null) el.setAttribute('data-inr', fixedINR);
      el.textContent = CartEngine.formatPrice(amount, { fixedINR });
    }
    if (oldEl) {
      oldEl.setAttribute('data-usd', priceData.oldPrice);
      if (priceData.fixedINROld) oldEl.setAttribute('data-inr', priceData.fixedINROld);
      oldEl.textContent = CartEngine.formatPrice(priceData.oldPrice, { fixedINR: priceData.fixedINROld ?? null });
    }
    if (saveEl) {
      saveEl.textContent = isAnnual ? priceData.saveAnnual : priceData.saveMonthly;
    }
    if (cycleEl) {
      if (priceData.isFlatAnnual && isAnnual) {
        cycleEl.textContent =
          CartEngine.getCurrency() === 'INR'
            ? '/yr (₹6,000 + 18% GST)'
            : '/yr (billed annually)';
      } else {
        cycleEl.textContent = isAnnual ? '/mo (billed annually)' : '/mo (billed monthly)';
      }
    }
    if (renewEl) {
      if (key === 'basic4k') {
        renewEl.textContent = 'Includes Cloud Server + Managed Database';
      } else if (priceData.isFlatAnnual) {
        renewEl.textContent = isAnnual
          ? (CartEngine.getCurrency() === 'INR'
            ? 'Includes ₹6,000 base + ₹1,080 GST (18%)'
            : 'Includes 1st Yr Domain + NVMe Starter')
          : 'Flexible month-to-month starter plan';
      } else {
        renewEl.textContent = isAnnual
          ? `Renews at ${CartEngine.formatPrice(priceData.monthly)}/mo`
          : 'Flexible month-to-month concierge retainer';
      }
    }
    if (badgeEl) {
      if (key === 'basic4k') {
        badgeEl.textContent = 'Server + Database';
      } else if (key === 'business') {
        badgeEl.textContent = isAnnual ? 'Free .COM + Dedicated Engineer' : 'Priority Concierge';
      } else if (key === 'domain7k') {
        badgeEl.textContent = isAnnual
          ? (CartEngine.getCurrency() === 'INR' ? 'Domain + 18% GST Pack' : 'Annual Starter + Domain')
          : 'Entry Starter Plan';
      } else {
        badgeEl.textContent = isAnnual ? 'Annual Privilege + Free Domain' : 'Monthly Retainer';
      }
    }
  });
}

function selectHostingPlan(planKey) {
  const plan = PLAN_PRICES[planKey];
  if (!plan) return;

  const isAnnual = activeBillingCycle === 'annual';
  const inrRate = CartEngine.getCurrencies().INR?.rate || 85.0;
  let totalChargeUSD;
  if (plan.isFlatAnnual) {
    const fixedINR = isAnnual ? plan.fixedINRAnnual : plan.fixedINRMonthly;
    totalChargeUSD =
      CartEngine.getCurrency() === 'INR' && fixedINR
        ? fixedINR / inrRate
        : (isAnnual ? plan.annual : plan.monthly);
  } else {
    const fixedINRMonthly = isAnnual ? plan.fixedINRAnnual : plan.fixedINRMonthly;
    const monthlyRate =
      CartEngine.getCurrency() === 'INR' && fixedINRMonthly
        ? fixedINRMonthly / inrRate
        : (isAnnual ? plan.annual : plan.monthly);
    totalChargeUSD = isAnnual ? monthlyRate * 12 : monthlyRate;
  }

  CartEngine.addItem({
    type: 'hosting',
    name: `${plan.name} Hosting`,
    billing: plan.isFlatAnnual
      ? (isAnnual ? 'Annual Bundle (₹6,000 + 18% GST • 1 Yr Domain)' : '1 Month Starter Subscription')
      : (isAnnual ? 'Annual Subscription (12 Mos)' : '1 Month Subscription'),
    basePriceUSD: parseFloat(totalChargeUSD.toFixed(2)),
    includesDomain: isAnnual
  });

  if (isAnnual) {
    CartEngine.showToast(
      plan.isFlatAnnual
        ? 'Domain & Starter 7K (₹7,080 incl. GST) added with 1 Year Free Domain!'
        : 'Annual plan includes 1 Year Free .com Domain! Claim by searching above.',
      'success'
    );
  }
}

/* --- INFRASTRUCTURE & LATENCY SIMULATOR --- */
const DATACENTERS = {
  nyc: { name: 'New York, USA', region: 'US East', basePing: 12, ip: '198.51.100.12', uptime: '99.998%', tier: 'Tier IV Certified' },
  sfo: { name: 'Silicon Valley, USA', region: 'US West', basePing: 18, ip: '198.51.100.45', uptime: '99.999%', tier: 'Tier IV Certified' },
  fra: { name: 'Frankfurt, Germany', region: 'EU Central', basePing: 22, ip: '185.199.108.15', uptime: '99.999%', tier: 'Tier IV Certified' },
  lon: { name: 'London, UK', region: 'EU West', basePing: 24, ip: '185.199.109.80', uptime: '99.997%', tier: 'Tier IV Certified' },
  sin: { name: 'Singapore', region: 'APAC Central', basePing: 34, ip: '103.21.244.0', uptime: '99.999%', tier: 'Tier IV Certified' },
  tky: { name: 'Tokyo, Japan', region: 'Asia East', basePing: 39, ip: '103.22.200.11', uptime: '99.998%', tier: 'Tier IV Certified' }
};

let pingInterval = null;

function initLatencySimulator() {
  const locationBtns = document.querySelectorAll('.location-btn');
  const activeDcName = document.getElementById('active-dc-name');
  const activeDcRegion = document.getElementById('active-dc-region');
  const activeDcTier = document.getElementById('active-dc-tier');
  const activeDcUptime = document.getElementById('active-dc-uptime');
  const livePingVal = document.getElementById('live-ping-val');

  locationBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      locationBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const dcKey = btn.getAttribute('data-dc');
      const dc = DATACENTERS[dcKey];

      if (dc) {
        if (activeDcName) activeDcName.textContent = dc.name;
        if (activeDcRegion) activeDcRegion.textContent = dc.region;
        if (activeDcTier) activeDcTier.textContent = dc.tier;
        if (activeDcUptime) activeDcUptime.textContent = dc.uptime;

        simulateLivePing(dc.basePing, livePingVal);
      }
    });
  });

  // Start with default NYC
  simulateLivePing(12, livePingVal);
}

function simulateLivePing(basePing, el) {
  if (pingInterval) clearInterval(pingInterval);
  updatePing();

  function updatePing() {
    if (!el) return;
    const jitter = Math.floor(Math.random() * 5) - 2;
    const current = Math.max(8, basePing + jitter);
    el.textContent = `${current} ms`;
  }

  pingInterval = setInterval(updatePing, 2000);
}

/* --- CART DRAWER CONTROLS --- */
function initCartDrawerControls() {
  const openCartBtn = document.getElementById('open-cart-btn');
  const closeCartBtn = document.getElementById('close-cart-btn');
  const overlay = document.getElementById('cart-overlay');
  const checkoutBtn = document.getElementById('cart-checkout-btn');

  if (openCartBtn) {
    openCartBtn.addEventListener('click', () => CartEngine.openDrawer());
  }

  if (closeCartBtn) {
    closeCartBtn.addEventListener('click', () => CartEngine.closeDrawer());
  }

  if (overlay) {
    overlay.addEventListener('click', () => CartEngine.closeDrawer());
  }

  if (checkoutBtn) {
    checkoutBtn.addEventListener('click', () => {
      CartEngine.closeDrawer();
      openCheckoutModal();
    });
  }
}

/* --- COUPON FORM --- */
function initCouponForm() {
  const couponForm = document.getElementById('cart-coupon-form');
  const couponInput = document.getElementById('coupon-input');

  if (couponForm && couponInput) {
    couponForm.addEventListener('submit', (e) => {
      e.preventDefault();
      CartEngine.applyCoupon(couponInput.value);
    });
  }
}

/* --- NATIVE MODAL DIALOGS --- */
function initModals() {
  const loginModal = document.getElementById('login-modal');
  const openLoginBtn = document.getElementById('open-login-btn');
  const closeLoginBtn = document.getElementById('close-login-btn');

  if (openLoginBtn && loginModal) {
    openLoginBtn.addEventListener('click', () => {
      if (typeof AuthEngine !== 'undefined') {
        AuthEngine.openPortalModal();
      } else {
        loginModal.showModal();
      }
    });
  }

  if (closeLoginBtn && loginModal) {
    closeLoginBtn.addEventListener('click', () => loginModal.close());
  }

  const checkoutModal = document.getElementById('checkout-modal');
  const closeCheckoutBtn = document.getElementById('close-checkout-btn');

  if (closeCheckoutBtn && checkoutModal) {
    closeCheckoutBtn.addEventListener('click', () => checkoutModal.close());
  }

  const checkoutForm = document.getElementById('checkout-form');
  if (checkoutForm) {
    checkoutForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleCheckoutSubmission();
    });
  }
}

function openCheckoutModal() {
  const checkoutModal = document.getElementById('checkout-modal');
  const summaryBox = document.getElementById('checkout-modal-summary');
  if (!checkoutModal) return;

  const totals = CartEngine.getCartTotals();
  if (totals.count === 0) {
    CartEngine.showToast('Your cart is empty. Please add a domain or hosting plan first.', 'warning');
    return;
  }

  if (summaryBox) {
    summaryBox.innerHTML = `
      <div style="background:var(--bg-input); padding:1rem; border-radius:var(--radius-sm); border:1px solid var(--border-subtle); margin-bottom:1.5rem;">
        <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
          <span>Items in Order:</span>
          <strong>${totals.count} service${totals.count > 1 ? 's' : ''}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
          <span>Subtotal:</span>
          <strong>${CartEngine.formatPrice(totals.subtotalUSD)}</strong>
        </div>
        ${totals.discountUSD > 0 ? `
          <div style="display:flex; justify-content:space-between; color:var(--color-emerald); margin-bottom:4px;">
            <span>Discount:</span>
            <strong>-${CartEngine.formatPrice(totals.discountUSD)}</strong>
          </div>
        ` : ''}
        <div style="display:flex; justify-content:space-between; font-size:1.15rem; font-weight:800; border-top:1px solid var(--border-subtle); padding-top:6px; margin-top:6px;">
          <span>Total Due:</span>
          <span style="color:var(--color-primary);">${CartEngine.formatPrice(totals.totalUSD)}</span>
        </div>
      </div>
    `;
  }

  const emailInput = document.getElementById('checkout-email');
  const signedUser = typeof AuthEngine !== 'undefined' ? AuthEngine.getCurrentUser() : null;
  if (emailInput && signedUser && signedUser.email && !emailInput.value) {
    emailInput.value = signedUser.email;
  }

  checkoutModal.showModal();
}

async function handleCheckoutSubmission() {
  const submitBtn = document.getElementById('checkout-pay-btn');
  const checkoutModal = document.getElementById('checkout-modal');
  const firstName = document.getElementById('checkout-first-name')?.value?.trim() || '';
  const lastName = document.getElementById('checkout-last-name')?.value?.trim() || '';
  const email = document.getElementById('checkout-email')?.value?.trim() || '';
  const datacenter = document.getElementById('checkout-datacenter')?.value || 'us-east';
  const paymentMethod = document.querySelector('input[name="payment"]:checked')?.value || 'card';
  const items = CartEngine.getItems();
  const totals = CartEngine.getCartTotals();

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `
      <svg class="animate-spin" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-linecap="round"></circle>
      </svg>
      Provisioning via Render Cloud...
    `;
  }

  let orderId = 'DP-' + Math.floor(100000 + Math.random() * 900000);
  try {
    if (typeof AuthEngine !== 'undefined') {
      const { ok, data } = await AuthEngine.apiFetch(
        '/api/orders',
        {
          method: 'POST',
          body: JSON.stringify({ firstName, lastName, email, datacenter, paymentMethod, items, totals })
        },
        { retries: 2 }
      );
      if (ok && data?.order?.orderId) {
        orderId = data.order.orderId;
      }
    }
  } catch {
    // Graceful fallback if static-only without backend
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = 'Authorize &amp; Provision Private Infrastructure';
    }
    if (checkoutModal) checkoutModal.close();
    showSuccessOrderModal(orderId);
    CartEngine.clearCart();
  }
}

/* --- FOOTER NEWSLETTER FORM --- */
function initNewsletterForm() {
  const form = document.getElementById('newsletter-form');
  const emailInput = document.getElementById('newsletter-email');
  if (!form || !emailInput) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    if (!email) return;

    try {
      if (typeof AuthEngine !== 'undefined') {
        const { ok, data } = await AuthEngine.apiFetch('/api/newsletter', {
          method: 'POST',
          body: JSON.stringify({ email })
        });
        if (ok) {
          CartEngine.showToast(data.message || 'Subscribed to DP Host Executive Briefings!', 'success');
          form.reset();
          return;
        }
        CartEngine.showToast(data?.error || 'Could not subscribe right now.', 'error');
        return;
      }
    } catch {
      // Fallback
    }
    CartEngine.showToast('Subscribed to DP Host Executive Briefings.', 'success');
    form.reset();
  });
}

function showSuccessOrderModal(orderId) {
  let modal = document.getElementById('order-success-modal');
  if (!modal) {
    modal = document.createElement('dialog');
    modal.id = 'order-success-modal';
    document.body.appendChild(modal);
  }

  modal.innerHTML = `
    <div style="text-align:center; padding:1.25rem 0;">
      <div style="font-size:3.5rem; margin-bottom:0.75rem;">🎉</div>
      <h2 style="font-size:1.8rem; margin-bottom:0.5rem;">Infrastructure Provisioned!</h2>
      <p style="color:var(--text-secondary); margin-bottom:1.5rem; font-size:0.95rem;">
        Your high-performance services have been automatically activated across the DP global edge cloud.
      </p>
      <div style="background:var(--bg-input); padding:1.25rem; border-radius:var(--radius-sm); border:1px solid var(--border-subtle); margin-bottom:1.75rem; text-align:left; font-size:0.9rem; line-height:1.7;">
        <div><strong>Order Reference:</strong> <span style="font-family:var(--font-mono); color:var(--color-primary);">#${orderId}</span></div>
        <div><strong>Status:</strong> <span style="color:var(--color-emerald); font-weight:700;">Active & Online (99.99% SLA)</span></div>
        <div><strong>Global Nameservers:</strong> <code style="font-size:0.8rem; background:var(--bg-surface-alt); border:1px solid var(--border-subtle); padding:2px 6px; border-radius:4px;">ns1.dphost.com</code> / <code style="font-size:0.8rem; background:var(--bg-surface-alt); border:1px solid var(--border-subtle); padding:2px 6px; border-radius:4px;">ns2.dphost.com</code></div>
        <div><strong>Control Panel URL:</strong> <a href="#" style="color:var(--color-primary); text-decoration:underline;">https://cpanel.dphost.com</a></div>
      </div>
      <button class="btn btn-primary" onclick="document.getElementById('order-success-modal').close()">
        Access Client Control Panel
      </button>
    </div>
  `;

  modal.showModal();
}

/* --- FLOATING LIVE SUPPORT CHAT ENGINE --- */
function initSupportChat() {
  const fab = document.getElementById('chat-fab');
  const chatWindow = document.getElementById('chat-window');
  const closeBtn = document.getElementById('chat-close');
  const form = document.getElementById('chat-form');
  const input = document.getElementById('chat-input');
  const messagesBox = document.getElementById('chat-messages');

  if (fab && chatWindow) {
    fab.addEventListener('click', () => {
      chatWindow.classList.toggle('active');
      if (chatWindow.classList.contains('active') && input) {
        input.focus();
      }
    });
  }

  if (closeBtn && chatWindow) {
    closeBtn.addEventListener('click', () => chatWindow.classList.remove('active'));
  }

  if (form && input && messagesBox) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;

      appendChatMessage(text, 'user');
      input.value = '';

      try {
        if (typeof AuthEngine !== 'undefined') {
          const { ok, data } = await AuthEngine.apiFetch(
            '/api/support/chat',
            {
              method: 'POST',
              body: JSON.stringify({ message: text })
            },
            { retries: 1 }
          );
          if (ok && data?.reply) {
            appendChatMessage(data.reply, 'bot');
            return;
          }
        }
      } catch {
        // Fallback to local response
      }

      setTimeout(() => {
        const reply = generateSupportBotReply(text);
        appendChatMessage(reply, 'bot');
      }, 300);
    });
  }

  function appendChatMessage(text, sender) {
    const msg = document.createElement('div');
    msg.className = `chat-msg ${sender}`;
    msg.textContent = text;
    messagesBox.appendChild(msg);
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  function generateSupportBotReply(userMsg) {
    const q = userMsg.toLowerCase();
    if (q.includes('domain') || q.includes('tld')) {
      return `You can instantly register executive extensions like .com (${CartEngine.formatPrice(79)}/yr), .io (${CartEngine.formatPrice(189)}/yr), .ai (${CartEngine.formatPrice(349)}/yr), or .inc (${CartEngine.formatPrice(2499)}/yr) with Hardware Registry Lock and permanent WHOIS Vault privacy.`;
    }
    if (q.includes('wordpress') || q.includes('wp')) {
      return `Our Concierge Managed WordPress and Boutique Cloud plans (${CartEngine.formatPrice(149)}/mo+) include dedicated NVMe nodes, staging sandboxes, Redis edge caching, and 24/7 senior engineer care.`;
    }
    if (q.includes('transfer') || q.includes('migrate')) {
      return "We provide 100% white-glove concierge migrations with zero downtime. Our senior systems architects handle DNS cutover, databases, and SSL seamlessly.";
    }
    if (q.includes('refund') || q.includes('money')) {
      return "Every private cloud hosting plan includes a 30-day unconditional satisfaction guarantee and a financially backed 99.999% uptime SLA.";
    }
    if (q.includes('speed') || q.includes('litespeed') || q.includes('server')) {
      return "Our sovereign clusters run PCIe 5.0 NVMe RAID-10 storage, dedicated AMD EPYC 9004 CPUs, LiteSpeed Enterprise, and 150+ Anycast edge PoPs worldwide.";
    }
    if (q.includes('vps') || q.includes('root') || q.includes('dedicated') || q.includes('price')) {
      return `Our Dedicated Hyper-VPS starts at ${CartEngine.formatPrice(899)}/mo and Sovereign Enterprise Clusters at ${CartEngine.formatPrice(2499)}/mo, including dedicated Slack engineering channels and 15-minute SLA response.`;
    }
    return "Welcome to dpweb Concierge! Our senior cloud architects are available 24/7/365. Would you like help sizing a private cloud cluster or acquiring a premium domain?";
  }
}

/* --- MOBILE NAVIGATION --- */
function initMobileNav() {
  const toggleBtn = document.getElementById('mobile-menu-toggle');
  const navLinks = document.getElementById('nav-links');

  if (toggleBtn && navLinks) {
    toggleBtn.addEventListener('click', () => {
      navLinks.classList.toggle('active');
    });

    const links = navLinks.querySelectorAll('a');
    links.forEach(l => {
      l.addEventListener('click', () => navLinks.classList.remove('active'));
    });
  }
}

/* --- NAVBAR SCROLL STATE & ACTIVE LINK SPY --- */
function initScrollEffects() {
  const navbar = document.getElementById('site-navbar');
  const navLinks = document.querySelectorAll('.nav-link');
  const sections = document.querySelectorAll('section[id]');

  window.addEventListener('scroll', () => {
    const scrollPos = window.scrollY;

    // Navbar shrink & enhanced shadow
    if (navbar) {
      if (scrollPos > 60) {
        navbar.classList.add('scrolled');
      } else {
        navbar.classList.remove('scrolled');
      }
    }

    // Scrollspy active nav link
    sections.forEach(section => {
      const top = section.offsetTop - 120;
      const height = section.offsetHeight;
      const id = section.getAttribute('id');

      if (scrollPos >= top && scrollPos < top + height) {
        navLinks.forEach(link => {
          if (link.getAttribute('href') === `#${id}`) {
            link.classList.add('active');
          } else {
            link.classList.remove('active');
          }
        });
      }
    });
  }, { passive: true });
}

/* --- SCROLL TO TOP BUTTON --- */
function initScrollTopButton() {
  const btn = document.getElementById('scroll-top-btn');
  if (!btn) return;

  window.addEventListener('scroll', () => {
    if (window.scrollY > 400) {
      btn.classList.add('visible');
    } else {
      btn.classList.remove('visible');
    }
  }, { passive: true });

  btn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

/* --- INTERSECTION OBSERVER ANIMATIONS --- */
function initIntersectionAnimations() {
  const animatedElements = document.querySelectorAll('.animate-on-scroll');
  if (!animatedElements.length) return;

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries, obs) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible');
          obs.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });

    animatedElements.forEach(el => observer.observe(el));
  } else {
    // Fallback if IntersectionObserver not supported
    animatedElements.forEach(el => el.classList.add('visible'));
  }
}

/* --- STATS COUNTER ANIMATION --- */
function initCounterAnimations() {
  const counterElements = document.querySelectorAll('.stat-counter');
  if (!counterElements.length) return;

  let hasAnimated = false;

  const runCounter = () => {
    if (hasAnimated) return;
    hasAnimated = true;

    counterElements.forEach(counter => {
      const target = parseFloat(counter.getAttribute('data-target'));
      const format = counter.getAttribute('data-format') || 'number';
      const duration = 1800; // ms
      const startTime = performance.now();

      function update(now) {
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / duration, 1);
        // Ease out quad
        const ease = 1 - (1 - progress) * (1 - progress);
        const current = target * ease;

        if (format === 'uptime') {
          // e.g. 99.99%
          counter.textContent = current.toFixed(2) + '%';
        } else if (format === 'millions') {
          // e.g. 3.2M+
          counter.textContent = current.toFixed(1) + 'M+';
        } else if (format === 'k') {
          // e.g. 45,000+
          counter.textContent = Math.floor(current).toLocaleString() + '+';
        } else {
          counter.textContent = Math.floor(current).toLocaleString() + '+';
        }

        if (progress < 1) {
          requestAnimationFrame(update);
        } else {
          // Final value snap
          if (format === 'uptime') counter.textContent = '99.99%';
          else if (format === 'millions') counter.textContent = '3.2M+';
          else if (format === 'k') counter.textContent = '45,000+';
          else counter.textContent = Math.floor(target).toLocaleString() + '+';
        }
      }

      requestAnimationFrame(update);
    });
  };

  if ('IntersectionObserver' in window) {
    const section = document.querySelector('.counter-section') || counterElements[0];
    if (section) {
      const observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting) {
          runCounter();
          observer.disconnect();
        }
      }, { threshold: 0.25 });
      observer.observe(section);
    }
  } else {
    runCounter();
  }
}

/* ==========================================================================
   LIVE NETWORK STATUS & MANDATORY LEGAL/COMPLIANCE MODALS
   ========================================================================== */
(() => {
  const LEGAL_DOCS = {
    privacy: {
      title: 'Privacy Policy & Data Protection (GDPR / DPDP)',
      html: `
        <p><strong>Effective Date:</strong> January 1, 2026 &middot; <strong>Entity:</strong> DP Web Hosting &amp; Domain Registrar Company</p>
        <h4>1. Information We Collect</h4>
        <p>We collect only the information required to provision cloud infrastructure, register ICANN domains, issue tax invoices, and deliver 24/7 NOC support: account name, corporate email, billing address, tax/GST identifiers, and technical telemetry (IP logs for security/DDoS mitigation).</p>
        <h4>2. Data Sovereignty &amp; Encryption</h4>
        <p>Customer workloads remain pinned to your chosen Tier IV datacenter region (US, EU Frankfurt, UK London, Mumbai, Singapore, or Tokyo). All data in transit uses TLS 1.3 and storage volumes use AES-256 encryption at rest.</p>
        <h4>3. WHOIS Privacy &amp; Third Parties</h4>
        <p>We never sell customer data. WHOIS Privacy Guard masks registrant contact details on public RDAP/WHOIS lookups by default for eligible TLDs.</p>
      `
    },
    msa: {
      title: 'Enterprise Master Services Agreement (MSA) & Terms of Service',
      html: `
        <p><strong>Scope:</strong> Governs all Shared Cloud, Managed VPS, Dedicated Bare-Metal, and Domain Registration services provided by dpweb.</p>
        <h4>1. Provisioning &amp; Billing Cycles</h4>
        <p>Services are billed in advance on monthly, semi-annual, or annual terms. Invoices are generated 14 days prior to renewal. Unpaid balances beyond 7 days past due may result in temporary service suspension until settled.</p>
        <h4>2. Backups &amp; Customer Responsibility</h4>
        <p>While dpweb performs automated daily off-site snapshots, clients remain responsible for maintaining independent backups of mission-critical databases and application code.</p>
        <h4>3. 30-Day Money-Back Guarantee</h4>
        <p>New cloud hosting plans are eligible for a full refund within 30 days of initial activation. Domain registrations, SSL certificates, and custom dedicated hardware setups are non-refundable once provisioned with the registry.</p>
      `
    },
    aup: {
      title: 'Acceptable Use Policy (AUP)',
      html: `
        <p>To protect network integrity and IP reputation across all 42 edge PoPs, the following activities are strictly prohibited:</p>
        <ul>
          <li>Unsolicited bulk email (SPAM), phishing kits, credential harvesting, or malware distribution.</li>
          <li>DDoS amplification, port scanning, unauthorized vulnerability probing, or crypto-mining on shared/VPS nodes.</li>
          <li>Hosting copyright-infringing material, CSAM, or content violating local sovereign law in the selected datacenter jurisdiction.</li>
        </ul>
        <p>Violations may result in immediate null-routing or suspension by our 24/7 Abuse &amp; Trust Desk.</p>
      `
    },
    icann: {
      title: 'ICANN Registrant Rights, Renewals & Transfer Policy',
      html: `
        <p><strong>ICANN Accredited Registrar ID:</strong> 89410</p>
        <h4>1. Domain Lifecycle &amp; Grace Periods</h4>
        <p>Domains renew automatically when Auto-Renew is enabled. Expired domains enter a 30-day Renewal Grace Period, followed by a 30-day Redemption Grace Period (subject to registry redemption fees) prior to public release.</p>
        <h4>2. Registrar Lock &amp; EPP Auth Codes</h4>
        <p>Transfer Lock is enabled by default to prevent unauthorized hijacking. Clients may unlock domains and request EPP/Auth codes at any time via the Client Console.</p>
        <h4>3. Registrant Verification</h4>
        <p>Per ICANN rules, new registrations and registrant email changes require email verification within 15 days to avoid temporary DNS hold.</p>
      `
    },
    sla: {
      title: '99.999% Network & Infrastructure Uptime SLA',
      html: `
        <p>dpweb guarantees <strong>99.999% network availability</strong>, redundant Tier IV power delivery, and Anycast DNS resolution.</p>
        <h4>SLA Service Credit Schedule</h4>
        <ul>
          <li><strong>99.90% – 99.998% Uptime:</strong> 10% monthly service credit</li>
          <li><strong>99.00% – 99.89% Uptime:</strong> 25% monthly service credit</li>
          <li><strong>Below 99.00% Uptime:</strong> 100% monthly service credit</li>
        </ul>
        <p>Scheduled maintenance windows announced at least 72 hours in advance and customer-initiated reboots are excluded from downtime calculations.</p>
      `
    },
    security: {
      title: 'Security, Compliance & Responsible Disclosure',
      html: `
        <p><strong>Certifications &amp; Controls:</strong> SOC 2 Type II audited processes, ISO 27001 aligned physical security, PCI-DSS compliant payment tokenization, and HIPAA-ready private clusters.</p>
        <h4>Abuse &amp; Vulnerability Reporting</h4>
        <p>To report network abuse, DMCA notices, or security vulnerabilities, open a Critical ticket in the Client Console or contact <strong>security@dpweb.in</strong>. Validated responsible disclosures are acknowledged within 4 hours.</p>
      `
    }
  };

  async function openNetworkStatusModal() {
    const modal = document.getElementById('network-status-modal');
    const body = document.getElementById('network-status-body');
    if (!modal || !body) return;
    body.innerHTML = '<p style="color:var(--text-muted);font-size:0.88rem;">Querying global NOC telemetry...</p>';
    modal.showModal();

    try {
      const apiBase = localStorage.getItem('dp_api_base') || '';
      const resp = await fetch(`${apiBase.replace(/\/+$/, '')}/api/status`);
      const data = await resp.json();
      if (!resp.ok || !data?.nodes) throw new Error('Failed');

      const rows = data.nodes.map((n) => `
        <tr>
          <td><strong>${n.region}</strong></td>
          <td style="font-family:var(--font-mono);font-size:0.82rem;">${n.latencyMs} ms</td>
          <td style="font-family:var(--font-mono);font-size:0.82rem;">${n.loadPct}%</td>
          <td style="font-family:var(--font-mono);font-size:0.82rem;">${n.uptime}</td>
          <td><span class="status-indicator is-active">${n.status}</span></td>
        </tr>
      `).join('');

      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.75rem;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;padding:0.85rem 1rem;border-radius:var(--radius-sm);margin-bottom:1rem;">
          <div><strong>● ${data.overall}</strong> &middot; SLA Target: ${data.sla}</div>
          <div style="font-size:0.78rem;font-family:var(--font-mono);">Server Uptime: ${Math.floor((data.uptimeSeconds || 0) / 60)}m</div>
        </div>
        <div class="console-data-table-wrap">
          <table class="console-data-table">
            <thead>
              <tr><th>Datacenter / Service</th><th>Latency</th><th>Load</th><th>30d Uptime</th><th>Status</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      `;
    } catch {
      body.innerHTML = '<p style="color:#dc2626;font-size:0.88rem;">Unable to reach telemetry API right now. Please try again in a moment.</p>';
    }
  }

  function openLegalDocModal(key) {
    const doc = LEGAL_DOCS[key] || LEGAL_DOCS.msa;
    const modal = document.getElementById('legal-doc-modal');
    const title = document.getElementById('legal-doc-title');
    const body = document.getElementById('legal-doc-body');
    if (!modal || !title || !body) return;
    title.textContent = doc.title;
    body.innerHTML = doc.html;
    modal.showModal();
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-open-status]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        openNetworkStatusModal();
      });
    });
    document.querySelectorAll('[data-legal-doc]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        openLegalDocModal(el.getAttribute('data-legal-doc'));
      });
    });
    document.getElementById('close-network-status-btn')?.addEventListener('click', () => {
      document.getElementById('network-status-modal')?.close();
    });
    document.getElementById('close-legal-doc-btn')?.addEventListener('click', () => {
      document.getElementById('legal-doc-modal')?.close();
    });
    document.getElementById('close-invoice-view-btn')?.addEventListener('click', () => {
      document.getElementById('invoice-view-modal')?.close();
    });
    document.getElementById('close-html-preview-btn')?.addEventListener('click', () => {
      document.getElementById('html-preview-modal')?.close();
    });
    document.querySelectorAll('.chat-quick-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const input = document.getElementById('chat-input');
        const form = document.getElementById('chat-form');
        if (input && form) {
          input.value = chip.getAttribute('data-chat-q') || '';
          form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        }
      });
    });
  });
})();
