/**
 * Shared Hover-Open Dropdown & Navigation Helper
 * - Desktop: opens smoothly on hover (zero-click) with hover-bridge gap.
 * - Mobile / Touch: toggles cleanly on click/tap; closes on outside click or Escape.
 * - Prefetches target HTML on page-menu hover so page switches feel instant.
 */
(function () {
  const prefetched = new Set();

  const PAGES = [
    { href: '/', label: 'Overview', desc: 'Delivery KPIs, trends & stage delays', dot: 'bg-indigo-600', match: (p) => p === '/' || p === '/index.html' },
    { href: '/orders-status.html', label: 'Order Board', desc: 'Single-line tracking sorted by days', dot: 'bg-emerald-600', match: (p) => p.includes('orders-status') || p.includes('orders-timeline') },
    { href: '/yarn.html', label: 'Yarn Dept', desc: 'Purchase inward, BOM & dyeing balance', dot: 'bg-violet-600', match: (p) => p.includes('yarn') && !p.includes('dyed-yarn-stock') },
    { href: '/greigh.html', label: 'Greigh Cloth', desc: 'Inward, checking, outward & transfers', dot: 'bg-amber-600', match: (p) => p.includes('greigh') },
    { href: '/dyeing.html', label: 'Dyeing', desc: 'Vendor splits & follow-up status', dot: 'bg-fuchsia-600', match: (p) => (p.includes('dyeing') || p.includes('dying')) && !p.includes('dyed-color') },
    { href: '/finished.html', label: 'Finished Cloth', desc: 'Inward & transfers traced to sales', dot: 'bg-teal-600', match: (p) => p.includes('finished') || p.includes('cloth-pur-inw') }
  ];

  const REPORT_PAGES = [
    { href: '/stock.html', label: 'Greigh Yarn Stock', shortLabel: 'Yarn Stock', desc: 'Inhouse, Dyeing, Warping & Weaving yarn stock', dot: 'bg-cyan-600', match: (p) => p.includes('stock') && !p.includes('process-stock') && !p.includes('cloth-process') && !p.includes('grey-stock') && !p.includes('final-stock') && !p.includes('dyed-color') && !p.includes('dyed-yarn-stock') && !p.includes('color-stock') },
    { href: '/cloth-process-stock.html', label: 'Process Stock', desc: 'Cloth processing stock & party-wise balance', dot: 'bg-orange-600', match: (p) => p.includes('cloth-process') || p.includes('process-stock') },
    { href: '/grey-stock.html', label: 'Grey Stock', desc: 'IBPO grey fabric stock balance', dot: 'bg-slate-700', match: (p) => p.includes('grey-stock') || p.includes('ibpo-grey') },
    { href: '/final-stock.html', label: 'Final Stock', desc: 'IBPO finished fabric stock balance', dot: 'bg-emerald-600', match: (p) => p.includes('final-stock') || p.includes('ibpo-final') },
    { href: '/dyed-color-stock.html', label: 'Dyed Color Stock', shortLabel: 'Color Stock', desc: 'Color-wise inhouse dyed yarn stock', dot: 'bg-pink-600', match: (p) => p.includes('dyed-color') || p.includes('dyed-yarn-stock') || p.includes('color-stock') },
    { href: '/ocr-pnl.html', label: 'OCR Profit & Loss', shortLabel: 'OCR P&L', locked: true, desc: 'Order-wise spend/mtr & P&L analysis', dot: 'bg-indigo-700', match: (p) => p.includes('ocr-pnl') || p.includes('/ocr') || p.includes('profit-loss') || p.includes('buyer-order-exp') },
    { href: '/design-process-status.html', label: 'Process Design Status', shortLabel: 'Design Status', desc: 'Design-wise grey sent, process inward, OK/rtn & buyer delivery', dot: 'bg-violet-700', match: (p) => p.includes('design-process-status') }
  ];

  const RIGHT_CHEV_SVG = '<svg class="dd-sub-chev" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M9 5l7 7-7 7"/></svg>';

  const CHEV_SVG = '<svg class="dd-chev" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M19 9l-7 7-7-7"/></svg>';

  const PRESET_LABELS = {
    today: 'Today',
    month: 'This Month',
    '90d': 'Last 90 Days',
    year: 'This Year',
    all: 'All Dates'
  };

  const PAGE_ASSETS = {
    '/': ['/js/charts.js?v=5.6', '/js/app.js?v=7.4'],
    '/orders-status.html': ['/js/orders-status.js?v=3.3'],
    '/yarn.html': ['/js/yarn.js?v=1.33'],
    '/greigh.html': ['/js/greigh.js?v=1.13'],
    '/dyeing.html': ['/js/dyeing.js?v=1.10'],
    '/finished.html': ['/js/finished.js?v=1.14', '/js/finished-outward.js?v=1.2', '/js/finished-sales.js?v=1.1', '/js/finished-transfers.js?v=1.12'],
    '/stock.html': ['/js/stock.js?v=1.6'],
    '/cloth-process-stock.html': ['/js/cloth-process-stock.js?v=1.2'],
    '/grey-stock.html': ['/js/grey-stock.js?v=1.3'],
    '/final-stock.html': ['/js/grey-stock.js?v=1.3'],
    '/dyed-color-stock.html': ['/js/dyed-color-stock.js?v=1.1'],
    '/ocr-pnl.html': ['/js/ocr-pnl.js?v=1.18'],
    '/design-process-status.html': ['/js/design-process-status.js?v=1.5']
  };

  function prefetchUrl(url, asType) {
    if (!url || prefetched.has(url)) return;
    prefetched.add(url);
    const link = document.createElement('link');
    link.rel = 'prefetch';
    if (asType) link.as = asType;
    link.href = url;
    document.head.appendChild(link);
  }

  function prefetchPage(href) {
    if (!href) return;
    prefetchUrl(href, 'document');
    const assets = PAGE_ASSETS[href];
    if (assets) {
      assets.forEach(a => prefetchUrl(a, 'script'));
    }
  }

  function scheduleIdlePrefetch() {
    const conn = navigator.connection;
    if (conn && (conn.saveData || /2g/.test(conn.effectiveType || ''))) return;
    const cur = (window.location.pathname || '/').toLowerCase();
    const run = () => {
      PAGES.forEach(p => {
        if (p.href.toLowerCase() !== cur) prefetchUrl(p.href, 'document');
      });
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 1800);
    }
  }

  function closeDdTemporarily(ddEl) {
    if (!ddEl) return;
    ddEl.classList.remove('is-open');
    ddEl.querySelectorAll('.dd-sub').forEach(s => s.classList.remove('is-sub-open', 'is-pinned'));
    ddEl.classList.add('dd-closing');
    setTimeout(() => ddEl.classList.remove('dd-closing'), 220);
  }

  function closeAll(exceptEl = null) {
    document.querySelectorAll('.dd.is-open').forEach(el => {
      if (el !== exceptEl) {
        el.classList.remove('is-open');
        el.querySelectorAll('.dd-sub').forEach(s => s.classList.remove('is-sub-open', 'is-pinned'));
      }
    });
  }

  function navigate(href, evt) {
    if (evt) evt.preventDefault();
    const curPath = (window.location.pathname || '/').toLowerCase();
    if (href === '/orders-status.html' && typeof App !== 'undefined' && App.openStatusBoard) {
      App.openStatusBoard({ preventDefault: () => {} });
      return;
    }
    if (href === '/' && typeof StatusBoard !== 'undefined' && StatusBoard.goDashboard) {
      StatusBoard.goDashboard({ preventDefault: () => {} });
      return;
    }
    if (href === '/' && typeof OrderPage !== 'undefined' && OrderPage.goDashboard) {
      OrderPage.goDashboard({ preventDefault: () => {} });
      return;
    }
    if (href === '/orders-status.html' && typeof OrderPage !== 'undefined' && OrderPage.goStatusBoard) {
      OrderPage.goStatusBoard({ preventDefault: () => {} });
      return;
    }
    if (typeof StatusBoard !== 'undefined' && StatusBoard.saveBoardState && curPath.includes('orders-status')) StatusBoard.saveBoardState();
    if (typeof YarnDept !== 'undefined' && YarnDept.saveNavState && curPath.includes('yarn')) YarnDept.saveNavState();
    if (typeof GreighSection !== 'undefined' && GreighSection.saveNavState && curPath.includes('greigh')) GreighSection.saveNavState();
    if (typeof DyeingDept !== 'undefined' && DyeingDept.saveNavState && (curPath.includes('dyeing') || curPath.includes('dying'))) DyeingDept.saveNavState();
    if (typeof FinishedSection !== 'undefined' && FinishedSection.saveNavState && curPath.includes('finished')) FinishedSection.saveNavState();
    if (typeof ClothProcessStock !== 'undefined' && ClothProcessStock.saveNavState && curPath.includes('cloth-process')) ClothProcessStock.saveNavState();
    window.location.href = href;
  }

  function renderPageNavs() {
    const path = (window.location.pathname || '/').toLowerCase();
    const renderLink = (p, activePage) => {
      const isCurrent = activePage && activePage.href === p.href;
      return `
          <a href="${p.href}" class="dd-item dd-page-link ${isCurrent ? 'is-active' : ''}" data-nav-href="${p.href}">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-2 h-2 rounded-full ${p.dot} shrink-0"></span>
              <span class="min-w-0 block leading-tight">${p.label}${p.locked ? ' <span class="text-[10px]" title="Password protected">🔒</span>' : ''}</span>
            </div>
            ${isCurrent ? '<span class="text-[10px] font-extrabold text-indigo-600 shrink-0">●</span>' : ''}
          </a>`;
    };

    document.querySelectorAll('[data-dd-page-nav]').forEach(host => {
      const accent = host.getAttribute('data-accent') || 'indigo';
      const activeReport = REPORT_PAGES.find(p => p.match(path)) || null;
      const activeTop = PAGES.find(p => p.match(path)) || null;
      const activePage = activeReport || activeTop;
      const btnLabel = activePage ? (activePage.shortLabel || activePage.label) : 'Go to Page';
      const btnTitle = activePage ? activePage.label : 'Switch Page';
      const btnClass = `dd-btn dd-btn-${accent}`;

      const itemsHtml = PAGES.map(p => renderLink(p, activePage)).join('');
      const reportItemsHtml = REPORT_PAGES.map(p => renderLink(p, activePage)).join('');

      const reportsGroupHtml = `
        <div class="mt-1 pt-1 border-t border-slate-100 dd-sub" data-dd-sub="reports">
          <button type="button" class="dd-item dd-sub-trigger ${activeReport ? 'is-active' : ''}" data-dd-sub-toggle aria-haspopup="menu">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-2 h-2 rounded-full bg-rose-600 shrink-0"></span>
              <span class="min-w-0 block leading-tight">Reports</span>
            </div>
            ${RIGHT_CHEV_SVG}
          </button>
          <div class="dd-sub-panel" role="menu">
            <div class="dd-card">
              <div class="dd-section-label">Reports</div>
              ${reportItemsHtml}
            </div>
          </div>
        </div>`;

      host.classList.add('dd');
      host.setAttribute('aria-label', 'Page navigation');
      host.innerHTML = `
        <button type="button" class="${btnClass}" data-dd-toggle aria-haspopup="menu" title="${btnTitle}">
          <svg class="w-3.5 h-3.5 opacity-80 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h10"/>
          </svg>
          <span class="dd-nav-label">${btnLabel}</span>
          ${CHEV_SVG}
        </button>
        <div class="dd-panel dd-nav" role="menu">
          <div class="dd-card">
            <div class="dd-section-label">Switch Page</div>
            ${itemsHtml}
            ${reportsGroupHtml}
          </div>
        </div>`;

      host.querySelectorAll('.dd-sub').forEach(sub => {
        const trigger = sub.querySelector('[data-dd-sub-toggle]');
        const panel = sub.querySelector('.dd-sub-panel');
        const parentCard = sub.closest('.dd-card');
        if (!trigger || !panel) return;

        let closeTimer = null;
        let lastX = null;
        const isDesktop = () => window.matchMedia && window.matchMedia('(min-width: 768px)').matches;
        const cancelClose = () => {
          if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
        };
        const openSub = () => {
          cancelClose();
          sub.classList.add('is-sub-open');
        };
        const scheduleClose = (delayMs = 450) => {
          cancelClose();
          closeTimer = setTimeout(() => {
            sub.classList.remove('is-sub-open');
            closeTimer = null;
            lastX = null;
          }, delayMs);
        };

        trigger.addEventListener('click', (e) => {
          e.stopPropagation();
          if (isDesktop()) {
            // Desktop click pins open (or closes only if user wasn't just hovering)
            if (sub.classList.contains('is-pinned')) {
              sub.classList.remove('is-pinned', 'is-sub-open');
            } else {
              sub.classList.add('is-pinned');
              openSub();
            }
          } else {
            sub.classList.toggle('is-sub-open');
          }
        });

        trigger.addEventListener('mouseenter', () => {
          if (isDesktop()) openSub();
        });
        trigger.addEventListener('mouseleave', () => {
          if (isDesktop() && !sub.classList.contains('is-pinned')) scheduleClose(450);
        });
        panel.addEventListener('mouseenter', () => {
          if (isDesktop()) openSub();
        });
        panel.addEventListener('mouseleave', () => {
          if (isDesktop() && !sub.classList.contains('is-pinned')) scheduleClose(220);
        });

        // Keep Reports open while cursor glides diagonally rightward across sibling items
        if (parentCard) {
          parentCard.addEventListener('mousemove', (e) => {
            if (!isDesktop() || !sub.classList.contains('is-sub-open')) return;
            if (lastX !== null && e.clientX > lastX + 1) {
              scheduleClose(450);
            }
            lastX = e.clientX;
          });
        }

        host.addEventListener('mouseleave', () => {
          if (!isDesktop()) return;
          sub.classList.remove('is-pinned');
          scheduleClose(180);
        });
        host.addEventListener('mouseenter', () => {
          if (isDesktop() && sub.classList.contains('is-sub-open')) cancelClose();
        });
      });

      host.querySelectorAll('.dd-page-link').forEach(a => {
        a.addEventListener('mouseenter', () => prefetchPage(a.getAttribute('data-nav-href')));
        a.addEventListener('click', (e) => {
          host.querySelectorAll('.dd-sub').forEach(s => s.classList.remove('is-sub-open', 'is-pinned'));
          closeDdTemporarily(host);
          navigate(a.getAttribute('data-nav-href'), e);
        });
      });
    });
  }

  function bindSelectMenus() {
    document.querySelectorAll('[data-dd-select]').forEach(dd => {
      const selId = dd.getAttribute('data-dd-select');
      const sel = document.getElementById(selId);
      const labelEl = dd.querySelector('[data-dd-label]');
      const menuHost = dd.querySelector('[data-dd-menu]');
      if (!sel || !menuHost) return;

      const rebuild = () => {
        const curVal = sel.value;
        const opts = Array.from(sel.options);
        menuHost.innerHTML = opts.map(opt => {
          const shortLbl = opt.getAttribute('data-short') || opt.textContent.trim();
          const isAct = opt.value === curVal;
          return `<button type="button" class="dd-item ${isAct ? 'is-active' : ''}" data-dd-opt-val="${opt.value.replace(/"/g, '&quot;')}">${opt.textContent.trim()}${isAct ? '<span class="text-indigo-600 text-[10px]">✓</span>' : ''}</button>`;
        }).join('');
        const activeOpt = opts.find(o => o.value === curVal) || opts[0];
        if (labelEl && activeOpt) {
          labelEl.textContent = activeOpt.getAttribute('data-short') || activeOpt.textContent.trim();
        }
        menuHost.querySelectorAll('[data-dd-opt-val]').forEach(btn => {
          btn.addEventListener('click', () => {
            sel.value = btn.getAttribute('data-dd-opt-val');
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            rebuild();
            closeDdTemporarily(dd);
          });
        });
      };

      sel.addEventListener('change', rebuild);
      dd._rebuildSelect = rebuild;
      rebuild();
    });
  }

  function syncPresetLabel(presetKey, labelEl) {
    if (!labelEl) return;
    labelEl.textContent = PRESET_LABELS[presetKey] || 'Custom';
  }

  function syncPresetDropdowns() {
    document.querySelectorAll('[data-dd-preset-group]').forEach(dd => {
      const attr = dd.getAttribute('data-dd-preset-group');
      const labelEl = dd.querySelector('[data-dd-label]');
      const activeClass = dd.getAttribute('data-active-class') || 'bg-indigo-600';

      const refresh = () => {
        let activeKey = '';
        dd.querySelectorAll(`[${attr}]`).forEach(btn => {
          const k = btn.getAttribute(attr);
          const isActive = btn.classList.contains('bg-indigo-600')
            || btn.classList.contains('bg-fuchsia-700')
            || btn.classList.contains('bg-teal-700')
            || btn.classList.contains('is-active')
            || btn.classList.contains('dd-preset-active-indigo')
            || btn.classList.contains('dd-preset-active-fuchsia')
            || btn.classList.contains('dd-preset-active-teal');
          if (isActive) activeKey = k;
        });
        syncPresetLabel(activeKey, labelEl);
      };

      dd.querySelectorAll(`[${attr}]`).forEach(btn => {
        btn.addEventListener('click', () => {
          syncPresetLabel(btn.getAttribute(attr), labelEl);
          closeDdTemporarily(dd);
          setTimeout(refresh, 40);
        });
      });

      const obs = new MutationObserver(refresh);
      dd.querySelectorAll(`[${attr}]`).forEach(btn => {
        obs.observe(btn, { attributes: true, attributeFilter: ['class'] });
      });
      refresh();
    });
  }

  function syncScopeDropdowns() {
    document.querySelectorAll('[data-dd-scope-group]').forEach(dd => {
      const attr = dd.getAttribute('data-dd-scope-group');
      const labelEl = dd.querySelector('[data-dd-label]');
      const refresh = () => {
        let lbl = '';
        dd.querySelectorAll(`[${attr}]`).forEach(btn => {
          const isActive = btn.classList.contains('bg-violet-600')
            || btn.classList.contains('bg-amber-600')
            || btn.classList.contains('is-active');
          if (isActive) lbl = btn.getAttribute('data-short') || btn.textContent.trim();
        });
        if (labelEl && lbl) labelEl.textContent = lbl;
      };
      dd.querySelectorAll(`[${attr}]`).forEach(btn => {
        btn.addEventListener('click', () => {
          closeDdTemporarily(dd);
          setTimeout(refresh, 30);
        });
      });
      const obs = new MutationObserver(refresh);
      dd.querySelectorAll(`[${attr}]`).forEach(btn => {
        obs.observe(btn, { attributes: true, attributeFilter: ['class'] });
      });
      refresh();
    });
  }

  function syncOverviewDropdowns() {
    // Sync Division (All Divisions / DEPL / MTM) label
    const divLabel = document.getElementById('dd-label-division');
    const divPrefix = document.getElementById('dd-prefix-division');
    const divDd = divLabel?.closest('.dd');
    const refreshDiv = () => {
      if (!divLabel) return;
      const map = { 'cat-btn-all': 'All Divisions', 'cat-btn-depl': 'DEPL', 'cat-btn-mtm': 'MTM' };
      for (const [id, text] of Object.entries(map)) {
        const el = document.getElementById(id);
        if (el && (el.classList.contains('active') || el.classList.contains('is-active'))) {
          divLabel.textContent = text;
          if (divPrefix) divPrefix.classList.toggle('hidden', id === 'cat-btn-all');
          break;
        }
      }
    };
    if (divDd) {
      divDd.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        closeDdTemporarily(divDd);
        setTimeout(refreshDiv, 30);
      }));
      const obs = new MutationObserver(refreshDiv);
      ['cat-btn-all', 'cat-btn-depl', 'cat-btn-mtm'].forEach(id => {
        const el = document.getElementById(id);
        if (el) obs.observe(el, { attributes: true, attributeFilter: ['class'] });
      });
      refreshDiv();
    }

    // Sync Order Size label
    const sizeLabel = document.getElementById('dd-label-size');
    const sizePrefix = document.getElementById('dd-prefix-size');
    const sizeDd = sizeLabel?.closest('.dd');
    const refreshSize = () => {
      if (!sizeLabel) return;
      const map = { 'size-btn-all': 'All Sizes', 'size-btn-bulk': 'Bulk', 'size-btn-sample1': 'Sample 1', 'size-btn-sample2': 'Sample 2' };
      for (const [id, text] of Object.entries(map)) {
        const el = document.getElementById(id);
        if (el && (el.classList.contains('bg-white') || el.classList.contains('bg-indigo-600') || el.classList.contains('bg-amber-500') || el.classList.contains('bg-emerald-600') || el.classList.contains('is-active'))) {
          sizeLabel.textContent = text;
          if (sizePrefix) sizePrefix.classList.toggle('hidden', id === 'size-btn-all');
          break;
        }
      }
    };
    if (sizeDd) {
      sizeDd.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        closeDdTemporarily(sizeDd);
        setTimeout(refreshSize, 30);
      }));
      const obs = new MutationObserver(refreshSize);
      ['size-btn-all', 'size-btn-bulk', 'size-btn-sample1', 'size-btn-sample2'].forEach(id => {
        const el = document.getElementById(id);
        if (el) obs.observe(el, { attributes: true, attributeFilter: ['class'] });
      });
      refreshSize();
    }

    // Count active fields inside "More Filters" hover panel
    const countBadge = document.getElementById('dd-more-filters-count');
    const watchIds = ['filter-order-taken-by', 'filter-merchandiser', 'filter-party', 'filter-fabric'];
    const updateCount = () => {
      if (!countBadge) return;
      let n = 0;
      watchIds.forEach(id => {
        const el = document.getElementById(id);
        if (el && el.value && el.value !== 'All') n++;
      });
      countBadge.textContent = String(n);
      countBadge.classList.toggle('hidden', n === 0);
    };
    watchIds.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateCount);
    });
    const resetBtn = document.getElementById('btn-reset-filters');
    if (resetBtn) resetBtn.addEventListener('click', () => setTimeout(() => {
      updateCount();
      refreshDiv();
      refreshSize();
    }, 60));
    updateCount();
    window._refreshOverviewDdBadges = updateCount;
  }

  function bindClickToggles() {
    document.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-dd-toggle]');
      if (toggleBtn) {
        const dd = toggleBtn.closest('.dd');
        if (!dd) return;
        const willOpen = !dd.classList.contains('is-open');
        closeAll(dd);
        dd.classList.toggle('is-open', willOpen);
        return;
      }
      if (!e.target.closest('.dd')) {
        closeAll();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAll();
    });
  }

  /* =========================================================
     Dual (Top + Bottom) Synced Horizontal Scrollbar Controller
     Automatically attaches a synced top horizontal scrollbar
     above any .overflow-x-auto wrapper containing a <table>
     whenever the table overflows its container width.
     ========================================================= */
  const hscrollState = new WeakMap();
  const hscrollTracked = new Set();
  let hscrollResizeObs = null;
  let hscrollRaf = 0;

  function syncDualHScroll(wrap) {
    const st = hscrollState.get(wrap);
    if (!st || !st.topBar || !st.topBar.isConnected || !wrap.isConnected) {
      if (st && st.topBar && st.topBar.parentNode && !wrap.isConnected) {
        st.topBar.parentNode.removeChild(st.topBar);
      }
      if (!wrap.isConnected) hscrollTracked.delete(wrap);
      return;
    }
    const visible = wrap.offsetParent !== null;
    const sw = wrap.scrollWidth;
    const cw = wrap.clientWidth;
    const overflows = visible && cw > 0 && sw > cw + 2;
    st.topBar.classList.toggle('is-hidden', !overflows);
    if (overflows) {
      const wPx = `${sw}px`;
      if (st.inner.style.width !== wPx) st.inner.style.width = wPx;
      if (Math.abs(st.topBar.scrollLeft - wrap.scrollLeft) > 1) {
        st.syncing = true;
        st.topBar.scrollLeft = wrap.scrollLeft;
        st.syncing = false;
      }
    }
  }

  function attachDualHScroll(wrap) {
    if (!wrap || hscrollState.has(wrap)) return;
    if (wrap.classList.contains('no-top-hscroll')) return;
    if (!wrap.querySelector('table')) return;
    const parent = wrap.parentNode;
    if (!parent || parent.nodeType !== 1) return;
    if (wrap.previousElementSibling && wrap.previousElementSibling.classList.contains('table-hscroll-top')) return;
    try {
      const ps = window.getComputedStyle(parent);
      if (ps.display === 'flex' && (!ps.flexDirection || ps.flexDirection.startsWith('row'))) return;
    } catch {}

    const topBar = document.createElement('div');
    topBar.className = 'table-hscroll-top is-hidden';
    topBar.setAttribute('aria-hidden', 'true');
    const inner = document.createElement('div');
    inner.className = 'table-hscroll-top-inner';
    topBar.appendChild(inner);
    parent.insertBefore(topBar, wrap);
    wrap.classList.add('has-top-hscroll');

    const st = { topBar, inner, syncing: false };
    hscrollState.set(wrap, st);
    hscrollTracked.add(wrap);

    topBar.addEventListener('scroll', () => {
      if (st.syncing) return;
      st.syncing = true;
      wrap.scrollLeft = topBar.scrollLeft;
      st.syncing = false;
    }, { passive: true });

    wrap.addEventListener('scroll', () => {
      if (st.syncing) return;
      st.syncing = true;
      topBar.scrollLeft = wrap.scrollLeft;
      st.syncing = false;
    }, { passive: true });

    if (hscrollResizeObs) {
      hscrollResizeObs.observe(wrap);
      const tbl = wrap.querySelector('table');
      if (tbl) hscrollResizeObs.observe(tbl);
    }
    syncDualHScroll(wrap);
  }

  function scanDualHScrolls() {
    hscrollRaf = 0;
    document.querySelectorAll('.overflow-x-auto').forEach(wrap => {
      if (hscrollState.has(wrap)) {
        if (hscrollResizeObs) {
          const tbl = wrap.querySelector('table');
          if (tbl) hscrollResizeObs.observe(tbl);
        }
        syncDualHScroll(wrap);
      } else {
        attachDualHScroll(wrap);
      }
    });
    hscrollTracked.forEach(wrap => syncDualHScroll(wrap));
  }

  function scheduleDualHScrollScan() {
    if (hscrollRaf) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn => setTimeout(fn, 16));
    hscrollRaf = raf(scanDualHScrolls);
  }

  function initDualHScrolls() {
    if (typeof ResizeObserver === 'function') {
      hscrollResizeObs = new ResizeObserver(() => scheduleDualHScrollScan());
    }
    scanDualHScrolls();
    window.addEventListener('resize', scheduleDualHScrollScan, { passive: true });
    if (typeof MutationObserver === 'function' && document.body) {
      const mo = new MutationObserver((muts) => {
        for (let i = 0; i < muts.length; i++) {
          const t = muts[i].target;
          if (t && t.classList && t.classList.contains('table-hscroll-top')) continue;
          if (t && t.classList && t.classList.contains('table-hscroll-top-inner')) continue;
          scheduleDualHScrollScan();
          break;
        }
      });
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    }
  }

  function refreshAll() {
    document.querySelectorAll('[data-dd-select]').forEach(dd => {
      if (typeof dd._rebuildSelect === 'function') dd._rebuildSelect();
    });
    if (typeof window._refreshOverviewDdBadges === 'function') {
      window._refreshOverviewDdBadges();
    }
    scheduleDualHScrollScan();
  }

  function initDatalistCloseFix() {
    const inputs = Array.from(document.querySelectorAll('input[list]'));
    inputs.forEach(input => {
      if (input.dataset.dlFixBound === '1') return;
      const dlId = input.getAttribute('list');
      if (!dlId) return;
      const dl = document.getElementById(dlId);
      if (!dl) return;
      input.dataset.dlFixBound = '1';

      const closeList = (shouldBlur) => {
        dl.innerHTML = '';
        input.removeAttribute('list');
        if (shouldBlur) {
          setTimeout(() => {
            if (document.activeElement === input) input.blur();
          }, 0);
        }
      };

      const matchesOption = (val) => {
        const v = String(val || '').trim().toLowerCase();
        if (!v) return false;
        return Array.from(dl.options || []).some(opt => String(opt.value || '').trim().toLowerCase() === v);
      };

      const restoreList = () => {
        if (!input.hasAttribute('list')) {
          dl.innerHTML = '';
          input.setAttribute('list', dlId);
        }
      };

      input.addEventListener('input', (e) => {
        const t = e && e.inputType;
        const isPickEvent = !t || t === 'insertReplacementText';
        if (isPickEvent && matchesOption(input.value)) {
          closeList(true);
          return;
        }
        if (t && t !== 'insertReplacementText') {
          restoreList();
        }
      }, true);

      input.addEventListener('change', () => {
        if (input.value.trim()) closeList(true);
      }, true);

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' || e.key === 'Enter') {
          closeList(e.key === 'Enter');
        }
      }, true);

      const form = input.form || input.closest('form');
      if (form) {
        form.addEventListener('submit', () => closeList(true), true);
      }
    });
  }

  function init() {
    renderPageNavs();
    bindSelectMenus();
    syncPresetDropdowns();
    syncScopeDropdowns();
    syncOverviewDropdowns();
    bindClickToggles();
    initDatalistCloseFix();
    initDualHScrolls();
    scheduleIdlePrefetch();
  }

  window.HeaderNav = { init, refreshAll, refreshHScrolls: scheduleDualHScrollScan, navigate, closeAll, prefetchPage };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
