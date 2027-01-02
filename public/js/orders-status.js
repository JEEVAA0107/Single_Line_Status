const StatusBoard = {
  allOrders: [],
  orders: [],
  totalMatched: 0,
  statusCounts: {},
  activeStatus: 'ALL',
  sortByDays: 'urgent_first',
  designQuery: '',
  filters: {},
  optionsLoaded: false,
  expandedOrderKey: null,
  suggestTimer: null,
  _loadSeq: 0,

  async init() {
    this.filters = typeof SharedFilters !== 'undefined' ? SharedFilters.load() : {
      orderCategory: 'ALL', orderSize: 'ALL', merchandiser: 'All', orderTakenBy: 'All', partyName: 'All', fabricType: 'All', dateType: 'both', fromDate: '', toDate: ''
    };
    this.syncControlsFromFilters();

    const searchInput = document.getElementById('design-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        clearTimeout(this.suggestTimer);
        const lastToken = val.split(/[\s,;]+/).pop() || '';
        if (lastToken.length >= 2) {
          this.suggestTimer = setTimeout(() => this.fetchDesignSuggestions(lastToken), 220);
        }
        if (val === '' && this.designQuery !== '') {
          this.designQuery = '';
          this.loadBoard();
        }
      });

      searchInput.addEventListener('change', () => {
        const val = searchInput.value.trim();
        if (val && val !== this.designQuery) {
          this.designQuery = val;
          this.loadBoard();
        }
      });
    }

    document.querySelectorAll('[data-board-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setPreset(btn.dataset.boardPreset, true);
      });
    });

    window.addEventListener('scroll', () => {
      const topBtn = document.getElementById('board-scroll-top');
      if (topBtn) topBtn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (e.key === 'Escape' && this.expandedOrderKey) {
        this.expandedOrderKey = null;
        this.renderTable({ totalMatched: this.totalMatched || this.orders.length });
      } else if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        searchInput?.focus();
      }
    });

    const urlParams = new URLSearchParams(window.location.search);
    const qParam = urlParams.get('q') || urlParams.get('design');
    if (qParam) {
      this.designQuery = qParam.trim();
      if (searchInput) searchInput.value = this.designQuery;
    } else {
      this.restoreBoardState();
    }

    await Promise.all([this.loadFilterOptions(), this.loadBoard()]);
  },

  saveBoardState() {
    try {
      const navIds = (this.orders || []).map(o => o.designNo || String(o.orderNo));
      sessionStorage.setItem('otd_orders_nav_list', JSON.stringify(navIds));
      sessionStorage.setItem('otd_last_list_page', '/orders-status.html');
      sessionStorage.setItem('otd_status_board_state', JSON.stringify({
        designQuery: this.designQuery,
        activeStatus: this.activeStatus,
        sortByDays: this.sortByDays,
        expandedOrderKey: this.expandedOrderKey,
        scrollY: window.scrollY || 0
      }));
      if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
    } catch {}
  },

  restoreBoardState() {
    try {
      const raw = sessionStorage.getItem('otd_status_board_state');
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.designQuery !== undefined) {
        this.designQuery = s.designQuery || '';
        const input = document.getElementById('design-search-input');
        if (input) input.value = this.designQuery;
      }
      if (s.activeStatus) this.activeStatus = s.activeStatus;
      if (s.sortByDays) {
        const legacyMap = {
          total_days_desc: 'days_desc',
          total_days_asc: 'days_asc',
          remaining_asc: 'urgent_first',
          po_age_desc: 'oldest_po'
        };
        const mapped = legacyMap[s.sortByDays] || s.sortByDays;
        const sel = document.getElementById('sort-by-days');
        const hasOpt = sel && Array.from(sel.options).some(o => o.value === mapped);
        this.sortByDays = hasOpt ? mapped : 'urgent_first';
        if (sel) sel.value = this.sortByDays;
      }
      if (s.expandedOrderKey) this.expandedOrderKey = s.expandedOrderKey;
      this._pendingScrollY = Number(s.scrollY) || 0;
    } catch {}
  },

  goDashboard(evt) {
    if (evt) evt.preventDefault();
    this.saveBoardState();
    try {
      sessionStorage.setItem('otd_restore_flag', '1');
    } catch {}
    window.location.href = '/';
  },

  openOrder(evt, identifier, stageId = '') {
    if (evt) evt.preventDefault();
    if (!identifier) return;
    this.saveBoardState();
    const stageQs = stageId ? `&stage=${encodeURIComponent(stageId)}` : '';
    window.location.href = `/order.html?id=${encodeURIComponent(identifier)}${stageQs}`;
  },

  applyFilterOptionsData(d) {
    if (!d) return;
    const fill = (id, items, defLabel, curVal) => {
      const sel = document.getElementById(id);
      if (!sel) return;
      sel.innerHTML = `<option value="All">${defLabel}</option>` +
        (items || []).map(v => `<option value="${this.esc(v)}">${this.esc(v)}</option>`).join('');
      if (curVal) sel.value = curVal;
    };
    fill('board-filter-merch', d.merchandisers, 'All Merch', this.filters.merchandiser);
    fill('board-filter-taker', d.orderTakenBy, 'All Takers', this.filters.orderTakenBy);
    fill('board-filter-party', d.parties, 'All Parties', this.filters.partyName);
    fill('board-filter-fabric', d.fabricTypes, 'All Fabric', this.filters.fabricType);
    this.optionsLoaded = true;
  },

  async loadFilterOptions() {
    try {
      const cachedRaw = localStorage.getItem('otd_filters_cache_v1');
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        if (parsed?.data && (Date.now() - (parsed.ts || 0) <= 30 * 60 * 1000)) {
          this.applyFilterOptionsData(parsed.data);
        }
      }
    } catch {}

    try {
      const res = await fetch('/api/filters');
      const json = await res.json();
      if (!json.success || !json.data) return;
      this.applyFilterOptionsData(json.data);
      try {
        localStorage.setItem('otd_filters_cache_v1', JSON.stringify({ ts: Date.now(), data: json.data }));
      } catch {}
    } catch {}
  },

  syncControlsFromFilters() {
    const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };
    setVal('board-filter-cat', this.filters.orderCategory || 'ALL');
    setVal('board-filter-size', this.filters.orderSize || 'ALL');
    setVal('board-filter-merch', this.filters.merchandiser || 'All');
    setVal('board-filter-taker', this.filters.orderTakenBy || 'All');
    setVal('board-filter-party', this.filters.partyName || 'All');
    setVal('board-filter-fabric', this.filters.fabricType || 'All');
    setVal('board-from-date', this.filters.fromDate || '');
    setVal('board-to-date', this.filters.toDate || '');
  },

  readFiltersFromUI() {
    const getVal = (id, fb) => { const el = document.getElementById(id); return el ? el.value : fb; };
    this.filters.orderCategory = getVal('board-filter-cat', this.filters.orderCategory || 'ALL');
    this.filters.orderSize = getVal('board-filter-size', this.filters.orderSize || 'ALL');
    if (this.optionsLoaded) {
      this.filters.merchandiser = getVal('board-filter-merch', this.filters.merchandiser || 'All');
      this.filters.orderTakenBy = getVal('board-filter-taker', this.filters.orderTakenBy || 'All');
      this.filters.partyName = getVal('board-filter-party', this.filters.partyName || 'All');
      this.filters.fabricType = getVal('board-filter-fabric', this.filters.fabricType || 'All');
    }
    this.filters.fromDate = getVal('board-from-date', this.filters.fromDate || '');
    this.filters.toDate = getVal('board-to-date', this.filters.toDate || '');
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
  },

  onFilterChange() {
    this.readFiltersFromUI();
    this.loadBoard();
  },

  resetAllFilters() {
    this.filters = typeof SharedFilters !== 'undefined' ? SharedFilters.reset() : {};
    this.designQuery = '';
    const input = document.getElementById('design-search-input');
    if (input) input.value = '';
    this.activeStatus = 'ALL';
    this.syncControlsFromFilters();
    this.loadBoard();
  },

  setPreset(preset, shouldFetch = true) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmt(now);

    if (preset === 'today') {
      this.filters.fromDate = todayStr;
      this.filters.toDate = todayStr;
    } else if (preset === '90d') {
      const d = new Date(now.getTime() - 90 * 86400000);
      this.filters.fromDate = fmt(d);
      this.filters.toDate = todayStr;
    } else if (preset === 'year') {
      this.filters.fromDate = `${now.getFullYear()}-01-01`;
      this.filters.toDate = todayStr;
    } else {
      this.filters.fromDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
      this.filters.toDate = todayStr;
    }

    this.syncControlsFromFilters();
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);

    document.querySelectorAll('[data-board-preset]').forEach(btn => {
      const isAct = btn.dataset.boardPreset === preset;
      btn.className = isAct
        ? 'dd-item bg-indigo-600 text-white font-semibold'
        : 'dd-item';
    });
    if (window.HeaderNav) window.HeaderNav.refreshAll();

    if (shouldFetch) {
      this.loadBoard();
    }
  },

  async fetchDesignSuggestions(term) {
    try {
      const res = await fetch(`/api/designs?q=${encodeURIComponent(term)}`);
      const json = await res.json();
      const dl = document.getElementById('design-datalist');
      if (!dl || !json.success || !Array.isArray(json.data)) return;
      dl.innerHTML = json.data
        .slice(0, 25)
        .map(d => `<option value="${this.esc(d.Designno)}"></option>`)
        .join('');
    } catch {
      // Ignore autocomplete errors quietly
    }
  },

  onSearchSubmit(evt) {
    if (evt) evt.preventDefault();
    const input = document.getElementById('design-search-input');
    this.designQuery = input ? input.value.trim() : '';
    this.loadBoard();
  },

  clearSearch() {
    const input = document.getElementById('design-search-input');
    if (input) input.value = '';
    this.designQuery = '';
    this.activeStatus = 'ALL';
    this.loadBoard();
  },

  applyStatusAndSort() {
    const items = Array.isArray(this.allOrders) ? this.allOrders : [];
    const st = String(this.activeStatus || 'ALL').trim().toUpperCase();
    let filtered = items;
    if (st === 'OVERDUE') filtered = items.filter(o => o.orderStatus === 'OVERDUE');
    else if (st === 'PENDING') filtered = items.filter(o => o.orderStatus === 'PENDING' || o.orderStatus === 'OVERDUE');
    else if (st === 'EARLY') filtered = items.filter(o => o.orderStatus === 'EARLY');
    else if (st === 'ON TIME' || st === 'ON_TIME') filtered = items.filter(o => o.orderStatus === 'ON TIME');
    else if (st === 'DELAYED') filtered = items.filter(o => o.orderStatus === 'DELAYED');
    else filtered = items.slice();

    const isDone = (o) => o.orderStatus === 'EARLY' || o.orderStatus === 'ON TIME' || o.orderStatus === 'DELAYED';
    const sortMode = String(this.sortByDays || 'urgent_first').toLowerCase();
    filtered.sort((a, b) => {
      if (sortMode === 'urgent_first' || sortMode === 'remaining_asc') {
        const aDone = isDone(a);
        const bDone = isDone(b);
        if (aDone !== bDone) return aDone ? 1 : -1;
        if (aDone && bDone) return (b.orderNo - a.orderNo);
        const aUrg = a.overdueAddedDays > 0 ? -a.overdueAddedDays : (a.orderDaysRemaining ?? 9999);
        const bUrg = b.overdueAddedDays > 0 ? -b.overdueAddedDays : (b.orderDaysRemaining ?? 9999);
        const aSpan = a.totalAllocatedDays || a.effectiveTotalDays || 9999;
        const bSpan = b.totalAllocatedDays || b.effectiveTotalDays || 9999;
        return (aUrg - bUrg) || (aSpan - bSpan) || (b.orderNo - a.orderNo);
      }
      if (sortMode === 'latest_first') {
        const aPo = a.poDateRaw ? Date.parse(a.poDateRaw) : 0;
        const bPo = b.poDateRaw ? Date.parse(b.poDateRaw) : 0;
        return (bPo - aPo) || (b.orderNo - a.orderNo);
      }
      if (sortMode === 'days_asc' || sortMode === 'total_days_asc') {
        const aSpan = a.effectiveTotalDays || a.totalAllocatedDays || 9999;
        const bSpan = b.effectiveTotalDays || b.totalAllocatedDays || 9999;
        return (aSpan - bSpan) || (b.orderNo - a.orderNo);
      }
      if (sortMode === 'days_desc' || sortMode === 'total_days_desc') {
        return (b.effectiveTotalDays - a.effectiveTotalDays) || (b.overdueAddedDays - a.overdueAddedDays) || (b.orderNo - a.orderNo);
      }
      if (sortMode === 'early_saved_desc') {
        return (b.earlyRemainingDays - a.earlyRemainingDays) || (a.overdueAddedDays - b.overdueAddedDays) || (b.orderNo - a.orderNo);
      }
      if (sortMode === 'oldest_po' || sortMode === 'po_age_desc') {
        const aDone = isDone(a);
        const bDone = isDone(b);
        if (aDone !== bDone) return aDone ? 1 : -1;
        return (b.poAgeDays - a.poAgeDays) || (b.orderNo - a.orderNo);
      }
      return (b.overdueAddedDays - a.overdueAddedDays)
        || (b.orderDelayDays - a.orderDelayDays)
        || (b.effectiveTotalDays - a.effectiveTotalDays)
        || (b.orderNo - a.orderNo);
    });

    this.orders = filtered;
  },

  setStatus(status) {
    this.activeStatus = status || 'ALL';
    this.updateStatusPills();
    if (this.allOrders.length > 0) {
      this.applyStatusAndSort();
      this.renderTable({ totalMatched: this.totalMatched });
      this.saveBoardState();
    } else {
      this.loadBoard();
    }
  },

  onSortChange() {
    const sel = document.getElementById('sort-by-days');
    this.sortByDays = sel ? sel.value : 'urgent_first';
    if (this.allOrders.length > 0) {
      this.applyStatusAndSort();
      this.renderTable({ totalMatched: this.totalMatched });
      this.saveBoardState();
    } else {
      this.loadBoard();
    }
  },

  updateStatusPills() {
    const c = this.statusCounts || {};
    const labelMap = {
      ALL: `All (${c.ALL || 0})`,
      OVERDUE: `Overdue (${c.OVERDUE || 0})`,
      PENDING: `Pending (${c.PENDING || 0})`,
      EARLY: `Early (${c.EARLY || 0})`,
      'ON TIME': `On Time (${c.ON_TIME || 0})`,
      DELAYED: `Delayed (${c.DELAYED || 0})`
    };

    document.querySelectorAll('[data-status-pill]').forEach(btn => {
      const st = btn.dataset.statusPill;
      if (labelMap[st]) btn.textContent = labelMap[st];
      const active = st === this.activeStatus;
      if (active) {
        btn.className = 'px-2.5 py-1 rounded-md font-bold bg-slate-900 text-white shadow-2xs cursor-pointer';
      } else {
        const tone = {
          ALL: 'bg-slate-100 text-slate-700 border-slate-200',
          OVERDUE: 'bg-rose-50 text-rose-700 border-rose-200',
          PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
          EARLY: 'bg-emerald-50 text-emerald-700 border-emerald-200',
          'ON TIME': 'bg-sky-50 text-sky-700 border-sky-200',
          DELAYED: 'bg-red-50 text-red-700 border-red-200'
        }[st] || 'bg-slate-100 text-slate-700 border-slate-200';
        btn.className = `px-2.5 py-1 rounded-md font-semibold border cursor-pointer hover:opacity-90 ${tone}`;
      }
    });
  },

  setLoading(show) {
    const bar = document.getElementById('status-loading-bar');
    if (bar) bar.classList.toggle('hidden', !show);
  },

  applyBoardPayload(json, isFromSwr = false) {
    this.allOrders = json.orders || [];
    this.totalMatched = json.totalMatched || this.allOrders.length;
    this.statusCounts = json.statusCounts || {};
    this.applyStatusAndSort();
    this.updateStatusPills();
    this.renderTable({ totalMatched: this.totalMatched });
    if (!isFromSwr) {
      this.saveBoardState();
    }
    if (this._pendingScrollY) {
      const y = this._pendingScrollY;
      this._pendingScrollY = 0;
      setTimeout(() => window.scrollTo(0, y), 60);
    }
  },

  async loadBoard({ forceRefresh = false } = {}) {
    const seq = ++this._loadSeq;
    const sortEl = document.getElementById('sort-by-days');
    const searchEl = document.getElementById('design-search-input');

    this.sortByDays = sortEl ? sortEl.value : this.sortByDays;
    this.designQuery = searchEl ? searchEl.value.trim() : this.designQuery;

    const baseParams = new URLSearchParams({
      status: 'ALL',
      sortByDays: 'overdue_desc',
      limit: '250'
    });
    if (typeof SharedFilters !== 'undefined') {
      SharedFilters.appendParams(baseParams, this.filters);
    }
    if (this.designQuery) {
      baseParams.set('designQuery', this.designQuery);
    }
    const swrKey = baseParams.toString();

    let paintedFromSwr = false;
    if (!forceRefresh) {
      try {
        const raw = sessionStorage.getItem('otd_status_board_swr_v3');
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached && cached.key === swrKey && (Date.now() - (cached.ts || 0) <= 5 * 60 * 1000) && cached.data) {
            this.applyBoardPayload(cached.data, true);
            paintedFromSwr = true;
          }
        }
      } catch {}
    }

    if (!paintedFromSwr) {
      this.setLoading(true);
    }

    try {
      const reqParams = new URLSearchParams(swrKey);
      if (forceRefresh) reqParams.set('refresh', '1');

      const res = await fetch(`/api/orders/status-board?${reqParams.toString()}`);
      const json = await res.json();
      if (seq !== this._loadSeq) return;

      if (!json.success) {
        throw new Error(json.error || 'Failed to load orders status board');
      }

      try {
        sessionStorage.setItem('otd_status_board_swr_v3', JSON.stringify({
          key: swrKey,
          ts: Date.now(),
          data: {
            orders: json.orders || [],
            totalMatched: json.totalMatched || 0,
            statusCounts: json.statusCounts || {}
          }
        }));
      } catch {}

      this.applyBoardPayload(json, false);
    } catch (err) {
      if (!paintedFromSwr) {
        const tbody = document.getElementById('status-board-tbody');
        if (tbody) {
          tbody.innerHTML = `<tr><td colspan="4" class="px-4 py-10 text-center text-rose-600 text-xs font-semibold">${this.esc(err.message)}</td></tr>`;
        }
        const cardsEl = document.getElementById('status-board-cards');
        if (cardsEl) {
          cardsEl.innerHTML = `<div class="bg-white rounded-xl border border-rose-200 px-4 py-8 text-center text-rose-600 text-xs font-semibold">${this.esc(err.message)}</div>`;
        }
      }
    } finally {
      if (seq === this._loadSeq) this.setLoading(false);
    }
  },

  toggleInspect(orderKey) {
    this.expandedOrderKey = (this.expandedOrderKey === orderKey) ? null : orderKey;
    this.renderTable({ totalMatched: this.statusCounts?.ALL || this.orders.length });
  },

  hasStageActual(s) {
    if (s && s.isPartialDispatch) return false;
    return Boolean(s && (s.actualDateRaw || (s.actualDate && s.actualDate !== '-')));
  },

  getStageCardHtml(s, idx, isCurrent, safeOrderId = '') {
    const stepNo = idx + 1;
    const baseBox = 'w-full h-[60px] box-border rounded-lg px-2 py-1 flex flex-col justify-between overflow-hidden transition-all';
    const clickAttr = safeOrderId ? ` onclick="StatusBoard.openOrder(event, '${safeOrderId}', '${this.esc(s.stageId)}')" style="cursor:pointer;"` : '';
    const shortLabels = {
      greige_yarn: 'Greige',
      dyed_yarn: 'Yarn Dyeing',
      warp: 'Warp',
      weaving: 'Weaving',
      processing_issue: 'Process',
      finished_inward: 'Fin Inw',
      inspection: 'Inspect',
      dispatch: 'Dispatch'
    };
    const label = shortLabels[s.stageId] || s.shortName;

    if (s.isNotApplicable || s.isBypassed) {
      return `
        <div${clickAttr} class="${baseBox} border border-dashed border-slate-200 bg-slate-50/70 text-slate-400 opacity-70 hover:opacity-100" title="${this.esc(s.shortName)}: ${s.isBypassed ? 'Skipped' : 'N/A'}">
          <div class="flex items-center justify-between text-[8.5px] font-bold leading-none">
            <span>${stepNo}</span>
            <span>${s.isBypassed ? 'SKIP' : 'N/A'}</span>
          </div>
          <div class="text-[10px] font-semibold truncate leading-tight">${this.esc(label)}</div>
          <div class="text-[9px] font-mono leading-none">—</div>
        </div>
      `;
    }

    const hasAct = this.hasStageActual(s);
    let cardCls = 'border border-slate-200 bg-white text-slate-600';
    let topTag = '<span class="text-[8.5px] font-semibold text-slate-300">•</span>';
    let bottomTxt = `${s.stagePlanDays}d`;

    if (hasAct) {
      if (s.stageExcessDays > 0) {
        cardCls = 'border border-rose-300 bg-rose-50/85 text-rose-900';
        topTag = '<span class="text-[8.5px] font-extrabold text-rose-600">LATE</span>';
        bottomTxt = `${s.stageActualDays}d +${s.stageExcessDays}`;
      } else if (s.stageEarlyDays > 0) {
        cardCls = 'border border-emerald-300 bg-emerald-50/85 text-emerald-900';
        topTag = '<span class="text-[8.5px] font-extrabold text-emerald-600">EARLY</span>';
        bottomTxt = `${s.stageActualDays}d -${s.stageEarlyDays}`;
      } else {
        cardCls = 'border border-sky-300 bg-sky-50/85 text-sky-900';
        topTag = '<span class="text-[9px] font-extrabold text-sky-600">✓</span>';
        bottomTxt = `${s.stageActualDays ?? s.stagePlanDays}d`;
      }
    } else if (s.isPartialDispatch) {
      const isLate = s.status === 'OVERDUE';
      cardCls = isLate ? 'border border-rose-400 bg-rose-50 text-rose-950 shadow-xs' : 'border border-amber-400 bg-amber-50/90 text-amber-950 shadow-xs';
      topTag = `<span class="px-1 rounded ${isLate ? 'bg-rose-600' : 'bg-amber-500'} text-white text-[7.5px] font-extrabold leading-tight">PART</span>`;
      bottomTxt = `${s.dcProgressPct || 0}%${isLate ? ` +${s.overdueDays}` : ''}`;
    } else if (isCurrent && s.status === 'OVERDUE') {
      cardCls = 'border border-rose-400 bg-rose-50 text-rose-950 shadow-xs';
      topTag = '<span class="px-1 rounded bg-rose-600 text-white text-[7.5px] font-extrabold leading-tight">NOW</span>';
      bottomTxt = `${s.stagePlanDays}d +${s.overdueDays}`;
    } else if (isCurrent) {
      cardCls = 'border border-indigo-400 bg-indigo-50 text-indigo-950 shadow-xs';
      topTag = '<span class="px-1 rounded bg-indigo-600 text-white text-[7.5px] font-extrabold leading-tight">NOW</span>';
      bottomTxt = `${s.stagePlanDays}d`;
    } else if (s.status === 'OVERDUE') {
      cardCls = 'border border-red-300 bg-red-50/60 text-red-800';
      topTag = '<span class="text-[8.5px] font-extrabold text-red-600">!</span>';
      bottomTxt = `${s.stagePlanDays}d +${s.overdueDays}`;
    }

    const msList = (Array.isArray(s.milestones) && s.milestones.length === 2)
      ? s.milestones
      : [50, 100].map(pct => {
          const isMet = hasAct && !(s.stageExcessDays > 0);
          const mStatus = isMet ? 'GREEN' : (s.status === 'OVERDUE' ? 'RED' : 'PENDING');
          return {
            pct,
            dayOffset: Number((((Number(s.stagePlanDays) || 0) * pct) / 100).toFixed(1)),
            expectedQty: 0,
            actualQtyAtPoint: 0,
            actualPctAtPoint: hasAct ? 100 : 0,
            status: mStatus
          };
        });
    const miniLineHtml = msList.length === 2
      ? `<div class="grid grid-cols-2 gap-1 w-full mt-0.5">
           ${msList.map(m => {
             const barC = m.status === 'GREEN' ? 'bg-emerald-500' : (m.status === 'RED' ? 'bg-rose-500' : 'bg-slate-200');
             const txtC = m.status === 'GREEN' ? 'text-emerald-700' : (m.status === 'RED' ? 'text-rose-700' : 'text-slate-400');
             return `<div class="flex flex-col items-center leading-none">
                       <span class="w-full h-1 rounded-full ${barC}"></span>
                       <span class="text-[7px] font-extrabold mt-0.5 ${txtC}">${m.pct}</span>
                     </div>`;
           }).join('')}
         </div>`
      : '';

    const unitLbl = s.dcUnit || ((s.stageId === 'greige_yarn' || s.stageId === 'dyed_yarn') ? 'kg' : 'm');
    const msTip = msList.length === 2
      ? ' | ' + msList.map(m => `${m.pct}% (${m.dayOffset}d): ${Number(m.actualQtyAtPoint || 0).toLocaleString()}/${Number(m.expectedQty || 0).toLocaleString()} ${m.unit || unitLbl} (${m.actualPctAtPoint}%) [${m.status}]`).join(' • ')
      : '';
    const tip = `${s.shortName} | Plan: ${s.planDate} (${s.stagePlanDays}d) | Actual: ${hasAct ? s.actualDate : 'Pending'}${s.stageActualDays != null ? ` (${s.stageActualDays}d)` : ''} | ${s.status}${msTip} (Click to inspect stage)`;
    return `
      <div${clickAttr} class="${baseBox} ${cardCls} hover:shadow-xs" title="${this.esc(tip)}">
        <div class="flex items-center justify-between gap-1 text-[8.5px] leading-none">
          <span class="font-bold opacity-70">${stepNo}</span>
          ${topTag}
        </div>
        <div class="flex items-center justify-between gap-1 leading-tight">
          <span class="text-[10px] font-extrabold truncate">${this.esc(label)}</span>
          <span class="text-[9px] font-mono font-bold shrink-0 opacity-90">${this.esc(bottomTxt)}</span>
        </div>
        ${miniLineHtml}
      </div>
    `;
  },

  renderTable(meta) {
    const tbody = document.getElementById('status-board-tbody');
    const cardsEl = document.getElementById('status-board-cards');
    const metaEl = document.getElementById('board-result-meta');

    if (metaEl) {
      metaEl.textContent = `${this.orders.length} / ${meta.totalMatched || this.orders.length}`;
    }

    if (this.orders.length === 0) {
      const emptyAction = `
        <div class="flex flex-col items-center justify-center gap-2 py-8 text-slate-500 text-xs">
          <span>No matching orders found for current filters.</span>
          <button type="button" onclick="StatusBoard.resetAllFilters()" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs cursor-pointer transition-colors">
            Clear Filters &amp; Show All
          </button>
        </div>
      `;
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="4" class="px-4">${emptyAction}</td></tr>`;
      }
      const emptyTf = document.getElementById('status-board-tfoot');
      if (emptyTf) emptyTf.innerHTML = '';
      if (cardsEl) {
        cardsEl.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4">${emptyAction}</div>`;
      }
      return;
    }

    const boardTf = document.getElementById('status-board-tfoot');
    if (boardTf) {
      const totOrdMtr = this.orders.reduce((s, o) => s + (Number(o.orderQty) || 0), 0);
      const totDelMtr = this.orders.reduce((s, o) => s + (Number(o.deliveredQty) || 0), 0);
      boardTf.innerHTML = `<tr>
        <td class="px-3 py-2 whitespace-nowrap">TOTAL (${this.orders.length})</td>
        <td class="px-2.5 py-2 tabular-nums">Order Qty: <span class="text-indigo-800">${totOrdMtr.toLocaleString('en-IN', { maximumFractionDigits: 2 })} m</span> &nbsp;•&nbsp; Delivered: <span class="text-emerald-800">${totDelMtr.toLocaleString('en-IN', { maximumFractionDigits: 2 })} m</span></td>
        <td colspan="2"></td>
      </tr>`;
    }

    const rowData = this.orders.map(o => {
      const orderKey = `${o.orderNo}|${o.designNo}`;
      const isExpanded = this.expandedOrderKey === orderKey;
      const safeId = this.esc(o.designNo || String(o.orderNo)).replace(/'/g, "\\'");
      const detailUrl = `/order.html?id=${encodeURIComponent(o.designNo || o.orderNo)}`;

      let lastDoneIdx = -1;
      (o.stages || []).forEach((s, i) => { if (this.hasStageActual(s)) lastDoneIdx = i; });
      const activeIdx = !o.isPartialDispatch && ['EARLY', 'ON TIME', 'DELAYED'].includes(o.orderStatus)
        ? -1
        : (o.stages || []).findIndex((s, i) => (o.isPartialDispatch || i > lastDoneIdx) && !s.isNotApplicable && !s.isBypassed && !this.hasStageActual(s));

      const cardsHtml = (o.stages || []).map((s, idx) => this.getStageCardHtml(s, idx, idx === activeIdx, safeId)).join('');
      const hoverSummary = `${o.partyName} | ${o.fabricType || '-'} | ${(Number(o.orderQty) || 0).toLocaleString()} m | PO: ${o.poDate} -> Target: ${o.partyDeliveryPlan} | Total: ${o.effectiveTotalDays}d`;

      const infoBodyHtml = `
        <div class="grid grid-cols-2 sm:grid-cols-4 lg:flex lg:flex-wrap items-center justify-between gap-2.5 text-[11px] bg-white rounded-lg border border-slate-200 px-3 py-2 shadow-2xs">
          <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Order</span><strong class="text-slate-900">#${this.esc(String(o.orderNo))}</strong></div>
          <div class="min-w-0"><span class="text-slate-400 text-[9px] uppercase font-bold block">Party</span><strong class="text-slate-900 truncate block">${this.esc(o.partyName || '-')}</strong></div>
          <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Fabric / Qty</span><strong class="text-slate-900">${this.esc(o.fabricType || '-')} • ${(Number(o.orderQty) || 0).toLocaleString()} m</strong></div>
          <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Merch / Taker</span><strong class="text-slate-800">${this.esc(o.merchandiser || '-')} / ${this.esc(o.orderTakenBy || '-')}</strong></div>
          <div><span class="text-slate-400 text-[9px] uppercase font-bold block">PO → Target</span><strong class="text-slate-900">${this.esc(o.poDate)} → ${this.esc(o.partyDeliveryPlan)}</strong></div>
          <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Target Delivery Days</span><strong class="text-slate-900">${o.poTargetDays != null ? o.poTargetDays : o.totalAllocatedDays}d</strong></div>
          <div>
            <span class="text-slate-400 text-[9px] uppercase font-bold block">Actual Plan Days</span>
            <strong class="${o.overdueAddedDays > 0 ? 'text-rose-700' : (o.earlyRemainingDays > 0 ? 'text-emerald-700' : 'text-indigo-700')}">
              ${o.actualPlanDays > 0
                ? `${o.actualPlanDays}d${o.overdueAddedDays > 0 ? ` → ${o.actualPlanDays + o.overdueAddedDays}d (+${o.overdueAddedDays}d)` : (o.earlyRemainingDays > 0 ? ` (-${o.earlyRemainingDays}d saved)` : '')}`
                : '—'}
            </strong>
          </div>
          <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Status</span><strong class="text-slate-900">${this.esc(o.isPartialDispatch ? `PARTIAL ${o.dispatchPct ?? 0}% (${o.orderStatus})` : o.orderStatus)}</strong></div>
        </div>
      `;

      return { o, orderKey, isExpanded, detailUrl, cardsHtml, hoverSummary, infoBodyHtml };
    });

    if (tbody) {
      tbody.innerHTML = rowData.map(({ o, orderKey, isExpanded, detailUrl, cardsHtml, hoverSummary, infoBodyHtml }) => {
        const safeKey = this.esc(orderKey).replace(/'/g, "\\'");
        const safeId = this.esc(o.designNo || String(o.orderNo)).replace(/'/g, "\\'");
        const inspectDrawer = isExpanded ? `
          <tr class="bg-slate-50/90 border-b border-indigo-200">
            <td colspan="4" class="px-4 py-2">${infoBodyHtml}</td>
          </tr>
        ` : '';

        return `
          <tr class="hover:bg-slate-50/80 transition-colors text-[11px] ${isExpanded ? 'bg-indigo-50/40' : ''}">
            <td class="px-3 py-1.5 whitespace-nowrap">
              <div class="flex items-center gap-1">
                <a href="${detailUrl}" onclick="StatusBoard.openOrder(event, '${safeId}')" class="font-mono text-xs font-extrabold text-indigo-700 hover:underline" title="${this.esc(hoverSummary)}">${this.esc(o.designNo)}</a>
                ${o.isPartialDispatch ? `<span class="px-1 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[8.5px] font-extrabold leading-none" title="Partial/sample dispatch (${o.deliveredQty}/${o.orderQty} m)">P ${o.dispatchPct ?? 0}%</span>` : ''}
              </div>
            </td>
            <td class="px-2.5 py-1.5 whitespace-nowrap w-full">
              <div class="grid grid-cols-8 gap-1.5 w-full">${cardsHtml}</div>
            </td>
            <td class="px-2.5 py-1.5 whitespace-nowrap text-center">
              <button type="button" onclick="StatusBoard.toggleInspect('${safeKey}')" title="${this.esc(hoverSummary)}"
                class="px-2.5 py-1 rounded-md text-[10.5px] font-bold border cursor-pointer transition-colors ${isExpanded ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'}">
                ${isExpanded ? 'Hide ▴' : 'Info ▾'}
              </button>
            </td>
            <td class="px-3 py-1.5 whitespace-nowrap text-right">
              <a href="${detailUrl}" onclick="StatusBoard.openOrder(event, '${safeId}')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 font-bold text-[10.5px] transition-colors">
                <span>View</span>
                <span>→</span>
              </a>
            </td>
          </tr>
          ${inspectDrawer}
        `;
      }).join('');
    }

    if (cardsEl) {
      cardsEl.innerHTML = rowData.map(({ o, orderKey, isExpanded, detailUrl, cardsHtml, infoBodyHtml }) => {
        const safeKey = this.esc(orderKey).replace(/'/g, "\\'");
        const safeId = this.esc(o.designNo || String(o.orderNo)).replace(/'/g, "\\'");
        const stCls = {
          OVERDUE: 'bg-rose-100 text-rose-700 border-rose-200',
          PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
          EARLY: 'bg-emerald-100 text-emerald-700 border-emerald-200',
          'ON TIME': 'bg-sky-100 text-sky-700 border-sky-200',
          DELAYED: 'bg-red-100 text-red-700 border-red-200'
        }[o.orderStatus] || 'bg-slate-100 text-slate-700 border-slate-200';

        return `
          <div class="bg-white rounded-xl border ${isExpanded ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-slate-200'} p-2.5 shadow-2xs space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <a href="${detailUrl}" onclick="StatusBoard.openOrder(event, '${safeId}')" class="font-mono text-xs sm:text-sm font-extrabold text-indigo-700 hover:underline truncate">${this.esc(o.designNo)}</a>
                <span class="px-1.5 py-0.5 rounded text-[9.5px] font-extrabold border shrink-0 ${stCls}">${this.esc(o.isPartialDispatch ? `PARTIAL ${o.dispatchPct ?? 0}%` : o.orderStatus)}</span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="StatusBoard.toggleInspect('${safeKey}')"
                  class="px-2.5 py-1 rounded-md text-[10.5px] font-bold border cursor-pointer transition-colors ${isExpanded ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'}">
                  ${isExpanded ? 'Hide ▴' : 'Info ▾'}
                </button>
                <a href="${detailUrl}" onclick="StatusBoard.openOrder(event, '${safeId}')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 font-bold text-[10.5px] transition-colors">
                  <span>View</span>
                  <span>→</span>
                </a>
              </div>
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              ${cardsHtml}
            </div>
            ${isExpanded ? `<div class="pt-1">${infoBodyHtml}</div>` : ''}
          </div>
        `;
      }).join('');
    }
  },

  esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
};

document.addEventListener('DOMContentLoaded', () => StatusBoard.init());
