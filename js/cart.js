/* ==========================================================================
   DP HOSTING & DOMAINS - SHOPPING CART & COMMERCE ENGINE
   Handles Cart state, currency conversion, checkout modal, coupons
   ========================================================================== */

const CartEngine = (() => {
  // Exchange rates baseline (USD 1.0) with thousand-separator formatting
  const formatNum = (num, decimals = 2) => num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });

  const CURRENCIES = {
    USD: { symbol: '$', rate: 1.0, format: (val) => `$${formatNum(val)}` },
    EUR: { symbol: '€', rate: 0.92, format: (val) => `€${formatNum(val * 0.92)}` },
    GBP: { symbol: '£', rate: 0.79, format: (val) => `£${formatNum(val * 0.79)}` },
    INR: { symbol: '₹', rate: 83.5, format: (val) => `₹${Math.round(val * 83.5).toLocaleString('en-IN')}` },
    CAD: { symbol: 'CA$', rate: 1.36, format: (val) => `CA$${formatNum(val * 1.36)}` },
    AUD: { symbol: 'A$', rate: 1.53, format: (val) => `A$${formatNum(val * 1.53)}` },
    AED: { symbol: 'AED ', rate: 3.67, format: (val) => `AED ${formatNum(val * 3.67)}` }
  };

  let currentCurrency = localStorage.getItem('dp_currency') || 'USD';
  let cartItems = JSON.parse(localStorage.getItem('dp_cart') || '[]');
  let appliedCoupon = null;

  function saveCart() {
    localStorage.setItem('dp_cart', JSON.stringify(cartItems));
  }

  function formatPrice(usdAmount) {
    const cur = CURRENCIES[currentCurrency] || CURRENCIES.USD;
    return cur.format(usdAmount);
  }

  function setCurrency(code) {
    if (CURRENCIES[code]) {
      currentCurrency = code;
      localStorage.setItem('dp_currency', code);
      renderCart();
      updateAllPricesOnPage();
    }
  }

  function getCurrency() {
    return currentCurrency;
  }

  function addItem(item) {
    // Check if already in cart
    const existing = cartItems.find(i => i.name.toLowerCase() === item.name.toLowerCase());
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
    cartItems = cartItems.filter(i => i.id !== id);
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
      appliedCoupon = { code: 'FREEDOMAIN', discountPercent: 0, fixedOffUSD: 79.00, label: 'Free .com Concierge Domain (-$79.00)' };
      renderCart();
      showToast('Coupon FREEDOMAIN applied! ($79.00 off)', 'success');
      return true;
    } else if (code === 'SAVE30') {
      appliedCoupon = { code: code, discountPercent: 30, fixedOffUSD: 0, label: 'Executive 30% OFF Privilege' };
      renderCart();
      showToast('Coupon SAVE30 applied: 30% executive discount!', 'success');
      return true;
    } else if (code === 'CONCIERGE500' || code === 'NEWCLIENT') {
      appliedCoupon = { code: code, discountPercent: 0, fixedOffUSD: 500.00, label: 'Private Cloud Concierge Credit (-$500.00)' };
      renderCart();
      showToast(`Coupon ${code} applied: $500.00 concierge credit!`, 'success');
      return true;
    } else if (code === 'DPHOST10') {
      appliedCoupon = { code: code, discountPercent: 10, fixedOffUSD: 0, label: 'VIP 10% Privilege' };
      renderCart();
      showToast('Coupon DPHOST10 applied: 10% discount!', 'success');
      return true;
    } else if (code === 'VIP20' || code === 'LAUNCH2026') {
      appliedCoupon = { code: code, discountPercent: 20, fixedOffUSD: 0, label: 'Executive Launch Privilege (20% OFF)' };
      renderCart();
      showToast('Promo code applied: 20% off!', 'success');
      return true;
    } else {
      showToast('Invalid promo code. Try "CONCIERGE500", "VIP20", or "SAVE30"', 'error');
      return false;
    }
  }

  function calculateTotals() {
    let subtotalUSD = cartItems.reduce((acc, item) => acc + item.basePriceUSD, 0);
    let discountUSD = 0;

    if (appliedCoupon) {
      if (appliedCoupon.fixedOffUSD) {
        discountUSD = Math.min(subtotalUSD, appliedCoupon.fixedOffUSD);
      } else if (appliedCoupon.discountPercent) {
        discountUSD = (subtotalUSD * appliedCoupon.discountPercent) / 100;
      }
    }

    const taxableUSD = Math.max(0, subtotalUSD - discountUSD);
    const taxUSD = taxableUSD * 0.05; // 5% cloud regulatory infrastructure tax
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
    badges.forEach(b => {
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

    cartList.innerHTML = cartItems.map(item => `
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
    `).join('');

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
    priceElements.forEach(el => {
      const usd = parseFloat(el.getAttribute('data-usd'));
      if (!isNaN(usd)) {
        el.textContent = formatPrice(usd);
      }
    });

    const currSelects = document.querySelectorAll('.currency-select');
    currSelects.forEach(sel => {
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

  // Toast System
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
    renderCart,
    updateAllPricesOnPage,
    openDrawer,
    closeDrawer,
    showToast
  };
})();
