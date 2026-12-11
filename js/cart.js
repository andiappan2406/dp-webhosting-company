/* ==========================================================================
   DPWEB HOSTING & DOMAINS - DYNAMIC MONEY MODIFIER & COMMERCE ENGINE
   Supports 16+ Major Country Currencies (INR, USD, EUR, GBP, AED, JPY, etc.),
   Locale Auto-Detection, Live FX Rate Sync, Cart State & Promo Codes
   ========================================================================== */

const CartEngine = (() => {
  const CURRENCIES = {
    USD: { flag: '🇺🇸', name: 'United States', symbol: '$', locale: 'en-US', decimals: 2, rate: 1.0 },
    INR: { flag: '🇮🇳', name: 'India', symbol: '₹', locale: 'en-IN', decimals: 0, rate: 85.0 },
    EUR: { flag: '🇪🇺', name: 'Eurozone', symbol: '€', locale: 'en-IE', decimals: 2, rate: 0.93 },
    GBP: { flag: '🇬🇧', name: 'United Kingdom', symbol: '£', locale: 'en-GB', decimals: 2, rate: 0.79 },
    AED: { flag: '🇦🇪', name: 'UAE', symbol: 'AED', locale: 'en-AE', decimals: 2, rate: 3.67 },
    SAR: { flag: '🇸🇦', name: 'Saudi Arabia', symbol: 'SAR', locale: 'en-SA', decimals: 2, rate: 3.75 },
    SGD: { flag: '🇸🇬', name: 'Singapore', symbol: 'S$', locale: 'en-SG', decimals: 2, rate: 1.34 },
    AUD: { flag: '🇦🇺', name: 'Australia', symbol: 'A$', locale: 'en-AU', decimals: 2, rate: 1.55 },
    CAD: { flag: '🇨🇦', name: 'Canada', symbol: 'CA$', locale: 'en-CA', decimals: 2, rate: 1.40 },
    JPY: { flag: '🇯🇵', name: 'Japan', symbol: '¥', locale: 'ja-JP', decimals: 0, rate: 152.0 },
    CNY: { flag: '🇨🇳', name: 'China', symbol: '¥', locale: 'zh-CN', decimals: 2, rate: 7.25 },
    KRW: { flag: '🇰🇷', name: 'South Korea', symbol: '₩', locale: 'ko-KR', decimals: 0, rate: 1410.0 },
    CHF: { flag: '🇨🇭', name: 'Switzerland', symbol: 'CHF', locale: 'de-CH', decimals: 2, rate: 0.89 },
    BRL: { flag: '🇧🇷', name: 'Brazil', symbol: 'R$', locale: 'pt-BR', decimals: 2, rate: 6.0 },
    MXN: { flag: '🇲🇽', name: 'Mexico', symbol: 'MX$', locale: 'es-MX', decimals: 2, rate: 20.2 },
    ZAR: { flag: '🇿🇦', name: 'South Africa', symbol: 'R', locale: 'en-ZA', decimals: 2, rate: 18.1 }
  };

  function detectDefaultCurrency() {
    const saved = localStorage.getItem('dp_currency');
    if (saved && CURRENCIES[saved]) return saved;

    try {
      const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').toLowerCase();
      const lang = (navigator.language || '').toLowerCase();

      if (tz.includes('kolkata') || tz.includes('calcutta') || lang.endsWith('-in')) return 'INR';
      if (tz.includes('london') || lang === 'en-gb') return 'GBP';
      if (tz.includes('dubai') || tz.includes('abu_dhabi')) return 'AED';
      if (tz.includes('riyadh')) return 'SAR';
      if (tz.includes('singapore') || lang === 'en-sg') return 'SGD';
      if (tz.includes('tokyo') || lang.startsWith('ja')) return 'JPY';
      if (tz.includes('seoul') || lang.startsWith('ko')) return 'KRW';
      if (tz.includes('shanghai') || tz.includes('beijing') || lang.startsWith('zh-cn')) return 'CNY';
      if (tz.includes('zurich')) return 'CHF';
      if (tz.includes('sydney') || tz.includes('melbourne') || lang === 'en-au') return 'AUD';
      if (tz.includes('toronto') || tz.includes('vancouver') || lang === 'en-ca') return 'CAD';
      if (tz.includes('sao_paulo') || lang === 'pt-br') return 'BRL';
      if (tz.includes('mexico') || lang === 'es-mx') return 'MXN';
      if (tz.includes('johannesburg') || lang === 'en-za') return 'ZAR';
      if (tz.startsWith('europe/')) return 'EUR';
    } catch {
      // Fallback to USD
    }
    return 'USD';
  }

  let currentCurrency = detectDefaultCurrency();
  let cartItems = JSON.parse(localStorage.getItem('dp_cart') || '[]');
  let appliedCoupon = null;
  let rateSource = 'baseline';
  const changeListeners = [];

  function notifyCurrencyChange() {
    changeListeners.forEach((cb) => {
      try {
        cb(currentCurrency, CURRENCIES[currentCurrency], rateSource);
      } catch {
        // Ignore listener error
      }
    });
  }

  function onCurrencyChange(cb) {
    if (typeof cb === 'function') {
      changeListeners.push(cb);
    }
  }

  function saveCart() {
    localStorage.setItem('dp_cart', JSON.stringify(cartItems));
  }

  function formatNumber(val, locale, decimals) {
    return val.toLocaleString(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  function formatPrice(usdAmount, { round = false, fixedINR = null } = {}) {
    const cur = CURRENCIES[currentCurrency] || CURRENCIES.USD;
    const converted =
      currentCurrency === 'INR' && fixedINR !== null && !isNaN(fixedINR)
        ? Number(fixedINR)
        : Number(usdAmount || 0) * cur.rate;
    const decimals = round || cur.decimals === 0 ? 0 : cur.decimals;
    const valueToFormat = decimals === 0 ? Math.round(converted) : converted;

    if (cur.symbol === 'AED' || cur.symbol === 'SAR' || cur.symbol === 'CHF') {
      return `${cur.symbol} ${formatNumber(valueToFormat, cur.locale, decimals)}`;
    }
    return `${cur.symbol}${formatNumber(valueToFormat, cur.locale, decimals)}`;
  }

  function setCurrency(code) {
    if (CURRENCIES[code]) {
      currentCurrency = code;
      localStorage.setItem('dp_currency', code);
      renderCart();
      updateAllPricesOnPage();
      notifyCurrencyChange();
    }
  }

  function getCurrency() {
    return currentCurrency;
  }

  function getCurrencies() {
    return CURRENCIES;
  }

  function getRateSource() {
    return rateSource;
  }

  async function syncLiveRates() {
    try {
      let data = null;
      if (typeof AuthEngine !== 'undefined' && AuthEngine.apiFetch) {
        const res = await AuthEngine.apiFetch('/api/rates', {}, { retries: 0 });
        if (res?.ok && res.data?.rates) data = res.data;
      } else {
        const resp = await fetch('/api/rates', { signal: AbortSignal.timeout(4000) });
        if (resp.ok) data = await resp.json();
      }

      if (data && data.rates) {
        Object.keys(CURRENCIES).forEach((code) => {
          if (typeof data.rates[code] === 'number' && data.rates[code] > 0) {
            CURRENCIES[code].rate = data.rates[code];
          }
        });
        rateSource = data.source || 'live';
        renderCart();
        updateAllPricesOnPage();
        notifyCurrencyChange();
      }
    } catch {
      // Keep reliable baseline rates silently
    }
  }

  function addItem(item) {
    const existing = cartItems.find((i) => i.name.toLowerCase() === item.name.toLowerCase());
    if (existing) {
      showToast(`"${item.name}" is already in your cart.`, 'info');
      openDrawer();
      return;
    }

    item.id = 'item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6);
    cartItems.push(item);
    saveCart();
    renderCart();
    updateCartBadge();
    openDrawer();
    showToast(`Added "${item.name}" to cart!`, 'success');
  }

  function removeItem(id) {
    cartItems = cartItems.filter((i) => i.id !== id);
    saveCart();
    renderCart();
    updateCartBadge();
    showToast('Item removed from cart', 'info');
  }

  function clearCart() {
    cartItems = [];
    appliedCoupon = null;
    saveCart();
    renderCart();
    updateCartBadge();
  }

  function applyCoupon(code) {
    code = code.trim().toUpperCase();
    if (!code) {
      showToast('Please enter a coupon code.', 'warning');
      return false;
    }

    if (code === 'FREEDOMAIN') {
      appliedCoupon = { code: 'FREEDOMAIN', discountPercent: 0, fixedOffUSD: 79.0, label: 'Free .com Concierge Domain' };
      renderCart();
      showToast(`Coupon FREEDOMAIN applied! (${formatPrice(79.0)} off)`, 'success');
      return true;
    } else if (code === 'SAVE30') {
      appliedCoupon = { code, discountPercent: 30, fixedOffUSD: 0, label: 'Executive 30% OFF Privilege' };
      renderCart();
      showToast('Coupon SAVE30 applied: 30% executive discount!', 'success');
      return true;
    } else if (code === 'CONCIERGE500' || code === 'NEWCLIENT') {
      appliedCoupon = { code, discountPercent: 0, fixedOffUSD: 500.0, label: 'Private Cloud Concierge Credit' };
      renderCart();
      showToast(`Coupon ${code} applied: ${formatPrice(500.0)} concierge credit!`, 'success');
      return true;
    } else if (code === 'DPHOST10') {
      appliedCoupon = { code, discountPercent: 10, fixedOffUSD: 0, label: 'VIP 10% Privilege' };
      renderCart();
      showToast('Coupon DPHOST10 applied: 10% discount!', 'success');
      return true;
    } else if (code === 'VIP20' || code === 'LAUNCH2026') {
      appliedCoupon = { code, discountPercent: 20, fixedOffUSD: 0, label: 'Executive Launch Privilege (20% OFF)' };
      renderCart();
      showToast('Promo code applied: 20% off!', 'success');
      return true;
    } else {
      showToast('Invalid promo code. Try "CONCIERGE500", "VIP20", or "SAVE30"', 'error');
      return false;
    }
  }

  function calculateTotals() {
    const subtotalUSD = cartItems.reduce((acc, item) => acc + item.basePriceUSD, 0);
    let discountUSD = 0;

    if (appliedCoupon) {
      if (appliedCoupon.fixedOffUSD) {
        discountUSD = Math.min(subtotalUSD, appliedCoupon.fixedOffUSD);
      } else if (appliedCoupon.discountPercent) {
        discountUSD = (subtotalUSD * appliedCoupon.discountPercent) / 100;
      }
    }

    const taxableUSD = Math.max(0, subtotalUSD - discountUSD);
    const taxUSD = taxableUSD * 0.05;
    const totalUSD = taxableUSD + taxUSD;

    return {
      subtotalUSD,
      discountUSD,
      taxUSD,
      totalUSD,
      count: cartItems.length
    };
  }

  function updateCartBadge() {
    const badges = document.querySelectorAll('.cart-badge');
    badges.forEach((b) => {
      b.textContent = cartItems.length;
      b.style.display = cartItems.length > 0 ? 'flex' : 'none';
    });
  }

  function renderCart() {
    const cartList = document.getElementById('cart-items-list');
    const emptyState = document.getElementById('cart-empty-state');
    const footer = document.getElementById('cart-footer-section');
    const subtotalEl = document.getElementById('cart-subtotal');
    const discountRow = document.getElementById('cart-discount-row');
    const discountEl = document.getElementById('cart-discount');
    const taxEl = document.getElementById('cart-tax');
    const totalEl = document.getElementById('cart-total');

    if (!cartList) return;

    if (cartItems.length === 0) {
      cartList.innerHTML = '';
      if (emptyState) emptyState.style.display = 'block';
      if (footer) footer.style.display = 'none';
      updateCartBadge();
      return;
    }

    if (emptyState) emptyState.style.display = 'none';
    if (footer) footer.style.display = 'block';

    cartList.innerHTML = cartItems
      .map(
        (item) => `
      <div class="cart-item" data-id="${item.id}">
        <div class="cart-item-info">
          <h4>${item.type === 'domain' ? '🌐 ' : '⚡ '}${item.name}</h4>
          <span class="cart-item-cycle">${item.billing}</span>
          ${item.type === 'domain' ? '<div style="font-size:0.75rem; color:var(--color-emerald); margin-top:2px;">✓ Free WHOIS Privacy Guard included</div>' : ''}
          ${item.type === 'hosting' ? '<div style="font-size:0.75rem; color:var(--color-primary); margin-top:2px;">✓ LiteSpeed LSCache & Anycast DNS</div>' : ''}
        </div>
        <div class="cart-item-price">
          <div class="cart-item-cost">${formatPrice(item.basePriceUSD)}</div>
          <button class="cart-item-remove" onclick="CartEngine.removeItem('${item.id}')">Remove</button>
        </div>
      </div>
    `
      )
      .join('');

    const totals = calculateTotals();
    if (subtotalEl) subtotalEl.textContent = formatPrice(totals.subtotalUSD);
    if (taxEl) taxEl.textContent = formatPrice(totals.taxUSD);
    if (totalEl) totalEl.textContent = formatPrice(totals.totalUSD);

    if (discountRow && discountEl) {
      if (totals.discountUSD > 0) {
        discountRow.style.display = 'flex';
        discountEl.textContent = `-${formatPrice(totals.discountUSD)}`;
      } else {
        discountRow.style.display = 'none';
      }
    }

    updateCartBadge();
  }

  function updateAllPricesOnPage() {
    const priceElements = document.querySelectorAll('[data-usd]');
    priceElements.forEach((el) => {
      const usd = parseFloat(el.getAttribute('data-usd'));
      const inrAttr = el.getAttribute('data-inr');
      const fixedINR = inrAttr !== null ? parseFloat(inrAttr) : null;
      const round = el.getAttribute('data-round') === 'true';
      if (!isNaN(usd)) {
        el.textContent = formatPrice(usd, { round, fixedINR });
      }
    });

    const currSelects = document.querySelectorAll('.currency-select');
    currSelects.forEach((sel) => {
      sel.value = currentCurrency;
    });
  }

  function openDrawer() {
    const drawer = document.getElementById('cart-drawer');
    const overlay = document.getElementById('cart-overlay');
    if (drawer && overlay) {
      drawer.classList.add('active');
      overlay.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeDrawer() {
    const drawer = document.getElementById('cart-drawer');
    const overlay = document.getElementById('cart-overlay');
    if (drawer && overlay) {
      drawer.classList.remove('active');
      overlay.classList.remove('active');
      document.body.style.overflow = '';
    }
  }

  function showToast(message, type = 'info') {
    let container = document.querySelector('.toast-container');
    if (!container) {
      container = document.createElement('div');
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const icon = type === 'success' ? '✅' : type === 'warning' ? '⚠️' : type === 'error' ? '❌' : 'ℹ️';
    toast.innerHTML = `<span>${icon}</span> <span>${message}</span>`;

    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      toast.style.transition = 'all 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3400);
  }

  return {
    addItem,
    removeItem,
    clearCart,
    applyCoupon,
    getItems: () => [...cartItems],
    getCartTotals: calculateTotals,
    formatPrice,
    setCurrency,
    getCurrency,
    getCurrencies,
    getRateSource,
    syncLiveRates,
    onCurrencyChange,
    renderCart,
    updateAllPricesOnPage,
    openDrawer,
    closeDrawer,
    showToast
  };
})();
