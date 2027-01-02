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
    { href: '/design-process-status.html', label: 'Process Design Status', shortLabel: 'Design Status', desc: 'Design-wise grey sent, process inward, OK/rtn & buyer delivery', dot: 'bg-violet-700', match: (p) => p.includes('design-process-status') },
    { href: '/vendor-inspection.html', label: 'Cloth Inspection', shortLabel: 'Inspection', desc: 'Grey, Unwash & Finished inspection', dot: 'bg-teal-600', match: (p) => p.includes('vendor-inspection') || p.includes('grey-inspection') || p.includes('gray-inspection') }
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
    '/': ['/js/charts.js?v=5.6', '/js/app.js?v=7.5'],
    '/orders-status.html': ['/js/orders-status.js?v=3.4'],
    '/yarn.html': ['/js/yarn.js?v=1.34'],
    '/greigh.html': ['/js/greigh.js?v=1.15'],
    '/dyeing.html': ['/js/dyeing.js?v=1.12', '/js/dyeing-speed.js?v=1.3'],
    '/finished.html': ['/js/finished.js?v=1.15', '/js/finished-outward.js?v=1.3', '/js/finished-sales.js?v=1.2', '/js/finished-transfers.js?v=1.13'],
    '/stock.html': ['/js/stock.js?v=1.7'],
    '/cloth-process-stock.html': ['/js/cloth-process-stock.js?v=1.3'],
    '/grey-stock.html': ['/js/grey-stock.js?v=1.4'],
    '/final-stock.html': ['/js/grey-stock.js?v=1.4'],
    '/dyed-color-stock.html': ['/js/dyed-color-stock.js?v=1.2'],
    '/ocr-pnl.html': ['/js/ocr-pnl.js?v=1.20'],
    '/design-process-status.html': ['/js/design-process-status.js?v=1.6'],
    '/vendor-inspection.html': ['/js/vendor-inspection.js?v=1.3']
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
    if (window.ExcelTableFilter && typeof window.ExcelTableFilter.close === 'function') {
      window.ExcelTableFilter.close();
    }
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
      if (!e.target.closest('.dd') && !e.target.closest('.ef-pop') && !e.target.closest('.ef-btn')) {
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

  /* ---- Global Searchable Select Dropdown Enhancer (all 15 pages) ---- */
  const SEARCH_SELECT_RE = /party|mill|vendor|buyer|merch|checker|fabric|defect|godown|taker|tbl-select/i;
  let ssActivePanel = null;
  let ssActiveSelect = null;
  let ssActiveTrigger = null;
  let ssHighlightIdx = -1;
  let ssScanTimer = null;

  function injectSearchSelectStyles() {
    if (document.getElementById('ss-global-styles')) return;
    const style = document.createElement('style');
    style.id = 'ss-global-styles';
    style.textContent = `
      .ss-native-hidden {
        position: absolute !important;
        width: 1px !important;
        height: 1px !important;
        opacity: 0 !important;
        pointer-events: none !important;
        overflow: hidden !important;
        clip: rect(0, 0, 0, 0) !important;
      }
      .ss-trigger {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        height: 32px;
        min-width: 120px;
        max-width: 100%;
        padding: 0 26px 0 10px;
        border: 1px solid #cbd5e1;
        border-radius: 9px;
        background: #f8fafc;
        color: #0f172a;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        text-align: left;
        white-space: nowrap;
        overflow: hidden;
        transition: border-color .14s ease, box-shadow .14s ease, background .14s ease;
        vertical-align: middle;
      }
      .ss-trigger:hover { background: #fff; border-color: #94a3b8; }
      .ss-trigger:focus, .ss-trigger.is-open {
        outline: none;
        background: #fff;
        border-color: #0d9488;
        box-shadow: 0 0 0 3px rgba(13, 148, 136, 0.14);
      }
      .ss-trigger.is-filtered {
        background: #f0fdfa;
        border-color: #0d9488;
        color: #0f766e;
        font-weight: 700;
      }
      .ss-trigger-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1 1 auto;
      }
      .ss-trigger-chev {
        position: absolute;
        right: 8px;
        top: 50%;
        transform: translateY(-50%);
        width: 13px;
        height: 13px;
        color: #334155;
        pointer-events: none;
        transition: transform .14s ease;
      }
      .ss-trigger.is-open .ss-trigger-chev { transform: translateY(-50%) rotate(180deg); }
      .ss-panel {
        position: fixed;
        z-index: 120;
        min-width: 240px;
        max-width: min(380px, calc(100vw - 16px));
        background: #fff;
        border: 1px solid #cbd5e1;
        border-radius: 12px;
        box-shadow: 0 18px 42px rgba(15, 23, 42, 0.2);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .ss-search-wrap {
        position: relative;
        padding: 8px 8px 6px 8px;
        border-bottom: 1px solid #e2e8f0;
        background: #f8fafc;
      }
      .ss-search-input {
        width: 100%;
        height: 32px;
        padding: 0 28px 0 30px;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        background: #fff;
        color: #0f172a;
        font-size: 12px;
        font-weight: 600;
        outline: none;
      }
      .ss-search-input:focus {
        border-color: #0d9488;
        box-shadow: 0 0 0 3px rgba(13, 148, 136, 0.14);
      }
      .ss-search-ico {
        position: absolute;
        left: 17px;
        top: 50%;
        transform: translateY(-44%);
        width: 14px;
        height: 14px;
        color: #64748b;
        pointer-events: none;
      }
      .ss-search-clr {
        position: absolute;
        right: 14px;
        top: 50%;
        transform: translateY(-44%);
        border: 0;
        background: transparent;
        color: #64748b;
        font-size: 15px;
        font-weight: 700;
        cursor: pointer;
        padding: 0 3px;
        display: none;
      }
      .ss-search-clr.is-vis { display: inline-block; }
      .ss-meta {
        padding: 4px 10px;
        font-size: 10px;
        font-weight: 700;
        color: #64748b;
        background: #f8fafc;
        border-bottom: 1px solid #f1f5f9;
      }
      .ss-list {
        max-height: 270px;
        overflow-y: auto;
        padding: 4px;
      }
      .ss-opt {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border: 0;
        background: transparent;
        color: #0f172a;
        font-size: 12px;
        font-weight: 600;
        padding: 6px 9px;
        border-radius: 7px;
        cursor: pointer;
        text-align: left;
      }
      .ss-opt:hover, .ss-opt.is-hl { background: #f1f5f9; }
      .ss-opt.is-selected { background: #f0fdfa; color: #0f766e; font-weight: 800; }
      .ss-opt-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ss-empty { padding: 14px 10px; text-align: center; font-size: 11.5px; color: #64748b; font-weight: 600; }
    `;
    document.head.appendChild(style);
  }

  function closeSearchSelectPanel() {
    if (ssActivePanel) { ssActivePanel.remove(); ssActivePanel = null; }
    if (ssActiveTrigger) { ssActiveTrigger.classList.remove('is-open'); ssActiveTrigger = null; }
    ssActiveSelect = null;
    ssHighlightIdx = -1;
  }

  function syncSearchSelectLabel(sel) {
    const trig = sel && sel._ssTrigger;
    if (!trig) return;
    const lbl = trig.querySelector('.ss-trigger-label');
    const opt = sel.options[sel.selectedIndex] || sel.options[0];
    const txt = opt ? opt.textContent.trim() : '';
    if (lbl) lbl.textContent = txt || 'Select...';
    trig.title = txt;
    const isDef = !opt || sel.selectedIndex === 0 || /^(all|ALL|All)$/.test(opt.value);
    trig.classList.toggle('is-filtered', !isDef);
    trig.disabled = Boolean(sel.disabled);
    trig.style.display = sel.classList.contains('hidden') ? 'none' : '';
  }

  function syncAllSearchSelectLabels() {
    document.querySelectorAll('select[data-ss-enhanced="1"]').forEach(syncSearchSelectLabel);
  }

  function positionSearchPanel(panel, trigger) {
    const r = trigger.getBoundingClientRect();
    const pw = Math.max(240, Math.min(380, Math.max(r.width + 40, 260)));
    panel.style.width = `${pw}px`;
    const spaceBelow = window.innerHeight - r.bottom - 10;
    const estH = 340;
    if (spaceBelow < 220 && r.top > 240) {
      panel.style.bottom = `${window.innerHeight - r.top + 4}px`;
      panel.style.top = 'auto';
    } else {
      panel.style.top = `${r.bottom + 4}px`;
      panel.style.bottom = 'auto';
    }
    let left = r.left;
    if (left + pw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pw - 8);
    panel.style.left = `${Math.max(8, left)}px`;
  }

  function openSearchSelectPanel(sel, trigger) {
    if (ssActiveSelect === sel) { closeSearchSelectPanel(); return; }
    closeSearchSelectPanel();
    closeAll();

    const panel = document.createElement('div');
    panel.className = 'ss-panel';
    panel.setAttribute('role', 'listbox');
    panel.innerHTML = `
      <div class="ss-search-wrap">
        <svg class="ss-search-ico" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/>
        </svg>
        <input type="text" class="ss-search-input" placeholder="Search options..." autocomplete="off">
        <button type="button" class="ss-search-clr" title="Clear search">×</button>
      </div>
      <div class="ss-meta"></div>
      <div class="ss-list"></div>
    `;
    document.body.appendChild(panel);
    positionSearchPanel(panel, trigger);

    ssActivePanel = panel;
    ssActiveSelect = sel;
    ssActiveTrigger = trigger;
    trigger.classList.add('is-open');

    const input = panel.querySelector('.ss-search-input');
    const clrBtn = panel.querySelector('.ss-search-clr');
    const metaEl = panel.querySelector('.ss-meta');
    const listEl = panel.querySelector('.ss-list');

    const allOpts = Array.from(sel.options).map((o, idx) => ({
      idx,
      value: o.value,
      text: o.textContent.trim(),
      hay: `${o.textContent.trim()} ${o.value}`.toLowerCase(),
      disabled: o.disabled
    }));

    let visibleOpts = allOpts;

    const commit = (item) => {
      if (!item || item.disabled) return;
      sel.value = item.value;
      syncSearchSelectLabel(sel);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      closeSearchSelectPanel();
      trigger.focus();
    };

    const renderList = () => {
      const q = input.value.trim().toLowerCase();
      clrBtn.classList.toggle('is-vis', q.length > 0);
      const toks = q ? q.split(/\s+/).filter(Boolean) : [];
      visibleOpts = toks.length
        ? allOpts.filter(o => toks.every(t => o.hay.includes(t)))
        : allOpts;
      const cap = 250;
      const shown = visibleOpts.slice(0, cap);
      metaEl.textContent = visibleOpts.length > cap
        ? `Showing top ${cap} of ${visibleOpts.length} matches (${allOpts.length} total) — keep typing`
        : `${visibleOpts.length} of ${allOpts.length} options`;

      if (!shown.length) {
        listEl.innerHTML = `<div class="ss-empty">No matches for "${input.value.trim().replace(/</g, '&lt;')}"</div>`;
        ssHighlightIdx = -1;
        return;
      }

      const curVal = sel.value;
      listEl.innerHTML = shown.map((o, i) => {
        const isSel = o.value === curVal;
        const safeText = o.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `<button type="button" class="ss-opt ${isSel ? 'is-selected' : ''} ${i === ssHighlightIdx ? 'is-hl' : ''}" data-ss-i="${i}">
          <span class="ss-opt-text" title="${safeText.replace(/"/g, '&quot;')}">${safeText}</span>
          ${isSel ? '<span style="font-size:11px;font-weight:900">✓</span>' : ''}
        </button>`;
      }).join('');

      listEl.querySelectorAll('[data-ss-i]').forEach(btn => {
        btn.addEventListener('click', () => commit(shown[Number(btn.getAttribute('data-ss-i'))]));
      });
    };

    input.addEventListener('input', () => { ssHighlightIdx = 0; renderList(); });
    clrBtn.addEventListener('click', () => { input.value = ''; ssHighlightIdx = -1; renderList(); input.focus(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeSearchSelectPanel(); trigger.focus(); }
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (visibleOpts.length) {
          ssHighlightIdx = Math.min(Math.min(visibleOpts.length, 250) - 1, ssHighlightIdx + 1);
          renderList();
          listEl.querySelector(`[data-ss-i="${ssHighlightIdx}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (visibleOpts.length) {
          ssHighlightIdx = Math.max(0, ssHighlightIdx - 1);
          renderList();
          listEl.querySelector(`[data-ss-i="${ssHighlightIdx}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (ssHighlightIdx >= 0 && visibleOpts[ssHighlightIdx]) commit(visibleOpts[ssHighlightIdx]);
        else if (visibleOpts.length === 1) commit(visibleOpts[0]);
      }
    });

    renderList();
    setTimeout(() => input.focus(), 0);
  }

  function enhanceSelect(sel) {
    if (!sel || sel.dataset.ssEnhanced === '1') {
      if (sel && sel._ssTrigger) syncSearchSelectLabel(sel);
      return;
    }
    if (sel.multiple || sel.size > 1 || sel.hasAttribute('data-no-search')) return;
    if (sel.classList.contains('sr-only') || sel.closest('[data-dd-select]')) return;
    const isTargetName = SEARCH_SELECT_RE.test(sel.id || '') || SEARCH_SELECT_RE.test(sel.name || '');
    const optCount = sel.options ? sel.options.length : 0;
    if (optCount < 8 && !(isTargetName && optCount >= 1)) return;

    injectSearchSelectStyles();
    sel.dataset.ssEnhanced = '1';

    const trig = document.createElement('button');
    trig.type = 'button';
    trig.className = 'ss-trigger';
    // Match parent container width smoothly
    if (sel.classList.contains('w-full') && !sel.classList.contains('lg:w-auto')) trig.style.width = '100%';
    if (sel.classList.contains('vi-select')) trig.style.width = '100%';
    const maxWMatch = (sel.className || '').match(/lg:max-w-\[(\d+px)\]/);
    if (maxWMatch) trig.style.maxWidth = maxWMatch[1];

    trig.innerHTML = `<span class="ss-trigger-label"></span><svg class="ss-trigger-chev" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.3" d="M19 9l-7 7-7-7"/></svg>`;
    sel.classList.add('ss-native-hidden');
    sel.setAttribute('tabindex', '-1');
    sel.parentNode.insertBefore(trig, sel.nextSibling);
    sel._ssTrigger = trig;

    syncSearchSelectLabel(sel);
    trig.addEventListener('click', (e) => {
      e.stopPropagation();
      openSearchSelectPanel(sel, trig);
    });
    sel.addEventListener('change', () => syncSearchSelectLabel(sel));
  }

  function scanSearchSelects() {
    ssScanTimer = null;
    document.querySelectorAll('select').forEach(enhanceSelect);
    syncAllSearchSelectLabels();
  }

  function scheduleSearchSelectScan() {
    if (ssScanTimer) return;
    ssScanTimer = setTimeout(scanSearchSelects, 60);
  }

  function initSearchableSelects() {
    scanSearchSelects();
    document.addEventListener('click', (e) => {
      if (ssActivePanel && !ssActivePanel.contains(e.target) && e.target !== ssActiveTrigger && !ssActiveTrigger?.contains(e.target)) {
        closeSearchSelectPanel();
      }
      // Re-sync labels right after any reset/tab button mutates select.value directly
      if (e.target && (e.target.tagName === 'BUTTON' || e.target.closest('button'))) {
        setTimeout(syncAllSearchSelectLabels, 20);
      }
    }, true);
    window.addEventListener('resize', () => {
      if (ssActivePanel && ssActiveTrigger) positionSearchPanel(ssActivePanel, ssActiveTrigger);
    }, { passive: true });
    window.addEventListener('scroll', (e) => {
      if (ssActivePanel && !ssActivePanel.contains(e.target)) closeSearchSelectPanel();
    }, true);
    if (typeof MutationObserver === 'function' && document.body) {
      const mo = new MutationObserver((muts) => {
        for (let i = 0; i < muts.length; i++) {
          const t = muts[i].target;
          if (ssActivePanel && (t === ssActivePanel || ssActivePanel.contains(t))) continue;
          if (t && t.tagName === 'SELECT') { scheduleSearchSelectScan(); return; }
          if (muts[i].addedNodes && muts[i].addedNodes.length) { scheduleSearchSelectScan(); return; }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  /* =====================================================================
   * Auto Table Total Footer (for simple modal / sub-tables without tfoot)
   * Strictly skips any table that already has a <tfoot> (manual or empty).
   * Only sums clean single-value numeric Amount / Mtr / Kg / Pcs / Qty cols.
   * ===================================================================== */
  let atScanTimer = null;

  function classifySumCol(headerText) {
    const h = String(headerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!h) return null;
    if (/rate|\/m|per\s*m|%|margin|share|date|time|ref|doc|bill\s*#|bill\s*no|dc\s*#|dc\s*no|inv\s*#|po\s*#|lot|bale\s*no|order\s*#|order\s*no|design|phone|mobile|age|days|width|reed|pick|pin|code|sno|sr\.?\s*no|status|type|party|mill|vendor|buyer|merch|user|remark|info|desc|fabric|color|shade|count|quality|process|year|table|machine|checker|stage|action|open|link|from|to\b/.test(h)) {
      return null;
    }
    if (/₹|rs\.?|amt|amount|value|tax\s*val|spend|cost|sales|debit|credit|total\s*pay|nett|grs\s*amt|gross\s*amt|charge/.test(h)) {
      return 'amt';
    }
    if (/\bmtr|\bmeter|ok\s*m|bit\s*m|rtn\s*m|sh\s*m|roll\s*m|uncheck|fold\s*m|chk\s*m|inw\s*m|out\s*m|dly\s*m|bal\s*m|trf\s*m|ord\s*m/.test(h)) {
      return 'mtr';
    }
    if (/\bkg\b|weight|\bwt\b|taken|recd|consumed|issued|delivered|balance|return/.test(h)) {
      return 'qty_unit';
    }
    if (/\bpcs\b|pieces|bales|\bqty\b|sets|beams/.test(h)) {
      return 'qty';
    }
    return null;
  }

  function parseCleanNum(cell) {
    if (!cell) return null;
    // Skip multi-line stacked cells so we never concatenate two numbers
    if (cell.querySelector('div, br')) return null;
    const raw = (cell.textContent || '').trim();
    if (!raw || raw === '-' || raw === '—' || raw === '–') return 0;
    if (/[a-z]{4,}/i.test(raw.replace(/\b(?:mtr|mtrs|kg|kgs|pcs|inr|bal|ok)\b/gi, ''))) return null;
    const cleaned = raw
      .replace(/−/g, '-')
      .replace(/[₹,\s]/g, '')
      .replace(/(?:mtrs?|kgs?|pcs|m|p)$/i, '')
      .replace(/^\+/, '');
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }

  function buildAutoFooterForTable(table) {
    if (!table || table.hasAttribute('data-no-autototal')) return;
    const existingFoot = table.querySelector(':scope > tfoot');
    if (existingFoot && !existingFoot.hasAttribute('data-auto-total')) return;

    const thead = table.querySelector(':scope > thead');
    const tbody = table.querySelector(':scope > tbody');
    if (!thead || !tbody) return;
    const headerRow = thead.rows[thead.rows.length - 1];
    if (!headerRow || headerRow.cells.length < 3) return;
    const bodyRows = Array.from(tbody.rows).filter(r =>
      !r.querySelector('td[colspan]') &&
      r.cells.length === headerRow.cells.length &&
      !r.hasAttribute('data-ef-hidden')
    );
    if (bodyRows.length < 2) {
      if (existingFoot && existingFoot.hasAttribute('data-auto-total')) existingFoot.remove();
      return;
    }

    const colCount = headerRow.cells.length;
    const totalRows = tbody.rows.length;
    const sig = `${bodyRows.length}/${totalRows}:${colCount}:${tbody.textContent.length}`;
    if (existingFoot && existingFoot.dataset.autoSig === sig) return;

    const colMeta = [];
    let hasAny = false;
    for (let c = 0; c < colCount; c++) {
      const thText = headerRow.cells[c].textContent || '';
      const kind = classifySumCol(thText);
      if (!kind) { colMeta.push(null); continue; }
      let sum = 0;
      let validCount = 0;
      let nonZero = 0;
      let ok = true;
      for (let r = 0; r < bodyRows.length; r++) {
        const val = parseCleanNum(bodyRows[r].cells[c]);
        if (val === null) { ok = false; break; }
        sum += val;
        validCount++;
        if (Math.abs(val) > 0.0001) nonZero++;
      }
      if (ok && validCount === bodyRows.length && nonZero > 0) {
        colMeta.push({ kind, sum, thText });
        hasAny = true;
      } else {
        colMeta.push(null);
      }
    }

    if (!hasAny) {
      if (existingFoot && existingFoot.hasAttribute('data-auto-total')) existingFoot.remove();
      return;
    }

    const firstSumIdx = colMeta.findIndex(Boolean);
    if (firstSumIdx < 1) {
      if (existingFoot && existingFoot.hasAttribute('data-auto-total')) existingFoot.remove();
      return;
    }

    const tfoot = existingFoot || document.createElement('tfoot');
    tfoot.setAttribute('data-auto-total', '1');
    tfoot.dataset.autoSig = sig;
    tfoot.className = 'bg-slate-100 border-t-2 border-slate-300 font-black text-slate-900 text-[10.5px]';

    const cells = [`<td colspan="${firstSumIdx}" class="px-2 py-1.5 text-slate-800 whitespace-nowrap">TOTAL (${bodyRows.length})</td>`];
    for (let c = firstSumIdx; c < colCount; c++) {
      const m = colMeta[c];
      if (!m) { cells.push('<td></td>'); continue; }
      let txt;
      if (m.kind === 'amt') {
        txt = (m.sum < 0 ? '−₹' : '₹') + Math.abs(m.sum).toLocaleString('en-IN', { maximumFractionDigits: 2 });
      } else if (m.kind === 'mtr') {
        txt = m.sum.toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' m';
      } else if (m.kind === 'qty_unit') {
        const isKg = /\bkg\b/i.test(m.thText);
        const isMtr = /\bmtr|\bmeter/i.test(m.thText);
        txt = m.sum.toLocaleString('en-IN', { maximumFractionDigits: 2 }) + (isKg ? ' kg' : (isMtr ? ' m' : ''));
      } else {
        txt = m.sum.toLocaleString('en-IN', { maximumFractionDigits: 2 });
      }
      cells.push(`<td class="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">${txt}</td>`);
    }
    tfoot.innerHTML = `<tr>${cells.join('')}</tr>`;
    if (!existingFoot) table.appendChild(tfoot);
  }

  function scanAutoTableTotals() {
    atScanTimer = null;
    document.querySelectorAll('table').forEach(buildAutoFooterForTable);
  }

  function scheduleAutoTableTotalsScan() {
    if (atScanTimer) return;
    atScanTimer = setTimeout(scanAutoTableTotals, 120);
  }

  function initAutoTableTotals() {
    scanAutoTableTotals();
    if (typeof MutationObserver === 'function' && document.body) {
      const mo = new MutationObserver((muts) => {
        for (let i = 0; i < muts.length; i++) {
          const t = muts[i].target;
          if (t && (t.tagName === 'TFOOT' || t.closest?.('tfoot[data-auto-total="1"]'))) continue;
          if (muts[i].addedNodes && muts[i].addedNodes.length) {
            scheduleAutoTableTotalsScan();
            return;
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  function loadExcelTableFilter() {
    if (window.__excelTableFilterLoaded || document.getElementById('ef-script-tag')) return;
    const s = document.createElement('script');
    s.id = 'ef-script-tag';
    s.src = '/js/components/excel-table-filter.js?v=1.4';
    s.defer = true;
    document.head.appendChild(s);
  }

  function init() {
    renderPageNavs();
    bindSelectMenus();
    syncPresetDropdowns();
    syncScopeDropdowns();
    syncOverviewDropdowns();
    bindClickToggles();
    initDatalistCloseFix();
    initSearchableSelects();
    initAutoTableTotals();
    initDualHScrolls();
    loadExcelTableFilter();
    scheduleIdlePrefetch();
  }

  window.HeaderNav = { init, refreshAll, refreshSearchSelects: scanSearchSelects, refreshAutoTotals: scanAutoTableTotals, refreshHScrolls: scheduleDualHScrollScan, navigate, closeAll, prefetchPage };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
