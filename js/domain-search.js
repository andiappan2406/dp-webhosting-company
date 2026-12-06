/* ==========================================================================
   DP HOSTING & DOMAINS - DOMAIN SEARCH & REGISTRATION ENGINE
   Interactive search, simulated DNS lookups, smart suggestions & TLD table
   ========================================================================== */

const DomainSearchEngine = (() => {
  // Comprehensive TLD Database with White-Glove Concierge Registry & Hardware Lock Pricing
  const TLD_DATA = {
    '.com': { reg: 79.00, renew: 99.00, tag: 'Executive Flagship', category: 'popular' },
    '.ai': { reg: 349.00, renew: 429.00, tag: 'Enterprise AI', category: 'tech' },
    '.io': { reg: 189.00, renew: 229.00, tag: 'SaaS Standard', category: 'tech' },
    '.inc': { reg: 2499.00, renew: 2499.00, tag: 'Corporate Prestige', category: 'business' },
    '.luxury': { reg: 999.00, renew: 999.00, tag: 'Signature Luxury', category: 'business' },
    '.vip': { reg: 299.00, renew: 349.00, tag: 'Private Tier', category: 'business' },
    '.net': { reg: 89.00, renew: 109.00, tag: 'Global Backbone', category: 'popular' },
    '.org': { reg: 89.00, renew: 109.00, tag: 'Institution Grade', category: 'popular' },
    '.cloud': { reg: 129.00, renew: 169.00, tag: 'Managed Cloud', category: 'tech' },
    '.tech': { reg: 149.00, renew: 199.00, tag: 'Enterprise Tech', category: 'tech' },
    '.dev': { reg: 119.00, renew: 149.00, tag: 'HSTS Security Built-in', category: 'tech' },
    '.app': { reg: 129.00, renew: 159.00, tag: 'HTTPS Enforced', category: 'tech' },
    '.store': { reg: 149.00, renew: 199.00, tag: 'Luxury Retail', category: 'ecommerce' },
    '.shop': { reg: 149.00, renew: 199.00, tag: 'Flagship Commerce', category: 'ecommerce' },
    '.co': { reg: 149.00, renew: 189.00, tag: 'Venture Capital', category: 'business' },
    '.agency': { reg: 199.00, renew: 249.00, tag: 'Elite Agencies', category: 'business' },
    '.studio': { reg: 159.00, renew: 199.00, tag: 'Boutique Studios', category: 'business' },
    '.digital': { reg: 149.00, renew: 189.00, tag: 'Digital Advisory', category: 'tech' },
    '.online': { reg: 99.00, renew: 129.00, tag: 'Global Presence', category: 'popular' },
    '.in': { reg: 49.00, renew: 69.00, tag: 'India Flagship', category: 'popular' },
    '.eu': { reg: 99.00, renew: 129.00, tag: 'European Sovereign', category: 'business' }
  };

  // Known reserved & global trademarks for realistic registry query simulation
  const RESERVED_NAMES = [
    'google', 'apple', 'facebook', 'amazon', 'microsoft', 'netflix', 'twitter', 
    'meta', 'uber', 'airbnb', 'stripe', 'openai', 'github', 'dp', 'dphost', 'dpweb',
    'hosting', 'youtube', 'instagram', 'tiktok', 'shopify', 'wordpress', 'wix', 
    'squarespace', 'godaddy', 'namecheap', 'cloudflare', 'vercel', 'netlify',
    'hrmaslas', 'hrmasalas'
  ];

  let lastSearch = null;

  function init() {
    const searchForm = document.getElementById('domain-search-form');
    const searchInput = document.getElementById('domain-input');
    const tldSelect = document.getElementById('domain-tld-select');
    const quickTldPills = document.querySelectorAll('.tld-pill');

    updateTldSelectLabels();

    if (searchForm) {
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        performSearch();
      });
    }

    if (quickTldPills) {
      quickTldPills.forEach(pill => {
        pill.addEventListener('click', () => {
          const tld = pill.getAttribute('data-tld');
          if (tldSelect) tldSelect.value = tld;
          quickTldPills.forEach(p => p.classList.remove('active'));
          pill.classList.add('active');
          if (searchInput && searchInput.value.trim()) {
            performSearch();
          } else if (searchInput) {
            searchInput.focus();
          }
        });
      });
    }

    // Render TLD Table
    renderTldTable('all');

    // Filter tabs for TLD table
    const tldFilterBtns = document.querySelectorAll('.tld-filter-btn');
    tldFilterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        tldFilterBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        renderTldTable(btn.getAttribute('data-category'));
      });
    });

    // Domain Transfer Checker
    const transferForm = document.getElementById('transfer-check-form');
    if (transferForm) {
      transferForm.addEventListener('submit', (e) => {
        e.preventDefault();
        handleTransferCheck();
      });
    }
  }

  function cleanDomainInput(raw) {
    let clean = raw.trim().toLowerCase();
    // Remove protocol, www, slashes and unwanted characters
    clean = clean.replace(/^(https?:\/\/)?(www\.)?/, '');
    clean = clean.replace(/[^a-z0-9\-\.]/g, '');
    return clean;
  }

  function performSearch() {
    const input = document.getElementById('domain-input');
    const tldSelect = document.getElementById('domain-tld-select');
    const resultsPanel = document.getElementById('domain-results-panel');
    const submitBtn = document.querySelector('.search-submit-btn');

    if (!input || !input.value.trim()) {
      CartEngine.showToast('Please enter a domain name to search', 'warning');
      if (input) input.focus();
      return;
    }

    let query = cleanDomainInput(input.value);
    let selectedTld = tldSelect ? tldSelect.value : '.com';

    // Check if user entered an explicit extension like 'mysite.io'
    let namePart = query;
    let extPart = selectedTld;

    if (query.includes('.')) {
      const parts = query.split('.');
      namePart = parts[0];
      const parsedExt = '.' + parts.slice(1).join('.');
      if (TLD_DATA[parsedExt]) {
        extPart = parsedExt;
        if (tldSelect) tldSelect.value = extPart;
      }
    }

    if (!namePart) {
      CartEngine.showToast('Please enter a valid domain name label', 'warning');
      return;
    }

    // Show loading state
    if (submitBtn) {
      submitBtn.innerHTML = `
        <svg class="animate-spin" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-linecap="round"></circle>
        </svg>
        <span>Checking Registry...</span>
      `;
      submitBtn.disabled = true;
    }

    // Simulated DNS Anycast check latency (360ms)
    setTimeout(() => {
      if (submitBtn) {
        submitBtn.innerHTML = `
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <circle cx="11" cy="11" r="8"></circle>
            <path d="m21 21-4.35-4.35"></path>
          </svg>
          <span>Search Domain</span>
        `;
        submitBtn.disabled = false;
      }

      displaySearchResults(namePart, extPart);
      if (resultsPanel) {
        resultsPanel.classList.add('active');
        resultsPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 360);
  }

  function updateTldSelectLabels() {
    const tldSelect = document.getElementById('domain-tld-select');
    if (!tldSelect) return;
    Array.from(tldSelect.options).forEach((opt) => {
      const tld = opt.value;
      const info = TLD_DATA[tld];
      if (info) {
        opt.textContent = `${tld} (${CartEngine.formatPrice(info.reg)})`;
      }
    });
  }

  function refreshCurrencyViews() {
    updateTldSelectLabels();
    const activeCat = document.querySelector('.tld-filter-btn.active')?.getAttribute('data-category') || 'all';
    renderTldTable(activeCat);
    if (lastSearch) {
      displaySearchResults(lastSearch.namePart, lastSearch.extPart);
    }
  }

  function displaySearchResults(namePart, extPart) {
    lastSearch = { namePart, extPart };
    const fullDomain = namePart + extPart;
    const isTaken = RESERVED_NAMES.includes(namePart) && (extPart === '.com' || extPart === '.net' || extPart === '.org' || extPart === '.ai' || extPart === '.in');
    const tldInfo = TLD_DATA[extPart] || { reg: 79.00, renew: 99.00 };

    const mainResultEl = document.getElementById('main-search-result');
    const suggestionsGrid = document.getElementById('suggestions-grid');

    if (!mainResultEl) return;

    if (isTaken) {
      mainResultEl.className = 'main-result-card taken';
      mainResultEl.innerHTML = `
        <div>
          <div class="result-domain-name">
            <span>❌</span> <span>${fullDomain}</span>
            <span class="badge badge-hot">Unavailable / Taken</span>
          </div>
          <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 4px;">
            This domain is currently owned. You can submit an anonymous broker acquisition request or grab an alternative below.
          </p>
        </div>
        <div class="result-pricing-box">
          <button class="btn btn-secondary btn-sm" onclick="DomainSearchEngine.openBrokerInquiry('${fullDomain}')">
            Broker Acquisition
          </button>
        </div>
      `;
    } else {
      mainResultEl.className = 'main-result-card';
      mainResultEl.innerHTML = `
        <div>
          <div class="result-domain-name">
            <span>🎉</span> <span>${fullDomain}</span>
            <span class="badge badge-success">Available for Instant Registration</span>
          </div>
          <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 4px;">
            Includes Lifetime Free WHOIS Privacy Guard, Tier IV Anycast DNS, and DNSSEC protection.
          </p>
        </div>
        <div class="result-pricing-box">
          <div>
            <span class="price-strike">${CartEngine.formatPrice(tldInfo.renew)}</span>
            <span class="price-regular">${CartEngine.formatPrice(tldInfo.reg)}</span>
            <span style="font-size:0.8rem; color:var(--text-muted);">/1st yr</span>
          </div>
          <button class="btn btn-primary" onclick="DomainSearchEngine.addDomainToCart('${fullDomain}', ${tldInfo.reg}, this)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="9" cy="21" r="1"></circle>
              <circle cx="20" cy="21" r="1"></circle>
              <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path>
            </svg>
            Add to Cart
          </button>
        </div>
      `;
    }

    // Generate intelligent alternatives
    if (suggestionsGrid) {
      const candidates = [
        { name: `${namePart}.ai`, tld: '.ai', tag: 'Enterprise AI' },
        { name: `${namePart}.io`, tld: '.io', tag: 'SaaS Standard' },
        { name: `${namePart}.inc`, tld: '.inc', tag: 'Corporate Prestige' },
        { name: `${namePart}.luxury`, tld: '.luxury', tag: 'Signature Brand' },
        { name: `${namePart}.cloud`, tld: '.cloud', tag: 'Managed Cloud' },
        { name: `${namePart}.vip`, tld: '.vip', tag: 'Private Tier' },
        { name: `${namePart}hq.com`, tld: '.com', tag: 'Corporate HQ' },
        { name: `${namePart}.co`, tld: '.co', tag: 'Venture Capital' }
      ].filter(item => item.name !== fullDomain);

      suggestionsGrid.innerHTML = candidates.map(alt => {
        const info = TLD_DATA[alt.tld] || { reg: 79.00, renew: 99.00 };
        return `
          <div class="suggestion-card">
            <div>
              <div class="sugg-domain">${alt.name}</div>
              <span class="badge badge-primary" style="font-size:0.68rem; margin-top:2px;">${alt.tag}</span>
            </div>
            <div style="display:flex; align-items:center; gap:0.75rem;">
              <span class="sugg-price">${CartEngine.formatPrice(info.reg)}</span>
              <button class="btn btn-secondary btn-sm" onclick="DomainSearchEngine.addDomainToCart('${alt.name}', ${info.reg}, this)">
                + Add
              </button>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  function addDomainToCart(domainName, priceUSD, buttonEl) {
    CartEngine.addItem({
      type: 'domain',
      name: domainName,
      billing: '1 Year Registration',
      basePriceUSD: priceUSD,
      whoisPrivacy: true
    });

    if (buttonEl) {
      const originalText = buttonEl.innerHTML;
      buttonEl.innerHTML = '✓ Added!';
      buttonEl.classList.add('btn-success');
      setTimeout(() => {
        buttonEl.innerHTML = originalText;
        buttonEl.classList.remove('btn-success');
      }, 1500);
    }
  }

  function openBrokerInquiry(domain) {
    CartEngine.showToast(`Broker inquiry initiated for ${domain}. Our senior acquisition team will reach out.`, 'info');
  }

  function renderTldTable(category = 'all') {
    const tableBody = document.getElementById('tld-table-body');
    if (!tableBody) return;

    let entries = Object.entries(TLD_DATA);
    if (category !== 'all') {
      entries = entries.filter(([_, data]) => data.category === category);
    }

    tableBody.innerHTML = entries.map(([tld, data]) => `
      <tr>
        <td>
          <div class="tld-ext-badge">${tld}</div>
          <div style="font-size:0.8rem; color:var(--text-muted);">${data.tag}</div>
        </td>
        <td>
          <span style="font-weight:700; color:var(--text-primary);" data-usd="${data.reg}">
            ${CartEngine.formatPrice(data.reg)}
          </span>
          <span style="font-size:0.75rem; color:var(--text-muted);">/1st yr</span>
        </td>
        <td>
          <span style="color:var(--text-secondary);" data-usd="${data.renew}">
            ${CartEngine.formatPrice(data.renew)}
          </span>
          <span style="font-size:0.75rem; color:var(--text-muted);">/yr</span>
        </td>
        <td>
          <span class="badge badge-success">Free Guard Included</span>
        </td>
        <td>
          <button class="btn btn-primary btn-sm" onclick="DomainSearchEngine.quickRegisterTld('${tld}', ${data.reg})">
            Register ${tld}
          </button>
        </td>
      </tr>
    `).join('');
  }

  function quickRegisterTld(tld, regPrice) {
    const searchInput = document.getElementById('domain-input');
    const tldSelect = document.getElementById('domain-tld-select');

    if (tldSelect) tldSelect.value = tld;
    if (searchInput && !searchInput.value.trim()) {
      searchInput.value = 'cloudventures';
    }
    performSearch();
    window.scrollTo({ top: 120, behavior: 'smooth' });
  }

  function handleTransferCheck() {
    const transferInput = document.getElementById('transfer-domain-input');
    const statusBox = document.getElementById('transfer-status-result');
    const submitBtn = document.querySelector('#transfer-check-form button[type="submit"]');

    if (!transferInput || !transferInput.value.trim()) {
      CartEngine.showToast('Please enter a domain name to transfer', 'warning');
      return;
    }

    const domain = cleanDomainInput(transferInput.value);
    if (!domain.includes('.')) {
      CartEngine.showToast('Please include extension (e.g. yoursite.com)', 'warning');
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Checking Registry...';
    }

    setTimeout(() => {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Check Transfer Eligibility';
      }

      if (statusBox) {
        statusBox.style.display = 'block';
        statusBox.innerHTML = `
          <div style="padding:1.25rem; background:var(--color-rose-50); border:1px solid var(--color-rose-200); border-radius:var(--radius-sm); margin-top:1.25rem;">
            <div style="font-weight:700; color:var(--color-primary-dark); font-size:1.05rem; margin-bottom:6px;">
              ✓ <strong>${domain}</strong> is eligible for immediate White-Glove Transfer to DP Host!
            </div>
            <p style="font-size:0.88rem; color:var(--text-secondary); margin-bottom:12px; line-height:1.5;">
              Zero downtime concierge migration guaranteed. Includes +1 complimentary extension year, Hardware Registry Lock, and permanent WHOIS vault protection.
            </p>
            <div style="display:flex; gap:0.6rem; align-items:center; flex-wrap:wrap;">
              <input type="text" class="form-control" placeholder="EPP / Authorization Code (optional now)" style="max-width:260px; font-size:0.85rem; padding:0.5rem 0.75rem;">
              <button class="btn btn-primary btn-sm" onclick="DomainSearchEngine.addTransferToCart('${domain}')">
                Concierge Transfer for ${CartEngine.formatPrice(79.00)}
              </button>
            </div>
          </div>
        `;
      }
    }, 450);
  }

  function addTransferToCart(domain) {
    CartEngine.addItem({
      type: 'domain',
      name: `${domain} (Concierge Transfer)`,
      billing: 'White-Glove Transfer + 1 Year Extension',
      basePriceUSD: 79.00,
      whoisPrivacy: true
    });
  }

  return {
    init,
    performSearch,
    addDomainToCart,
    quickRegisterTld,
    openBrokerInquiry,
    renderTldTable,
    refreshCurrencyViews,
    addTransferToCart
  };
})();
