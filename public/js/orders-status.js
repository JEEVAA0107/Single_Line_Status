const StatusBoard = {
  orders: [],
  statusCounts: {},
  activeStatus: 'ALL',
  sortByDays: 'overdue_desc',
  designQuery: '',
  filters: {},
  optionsLoaded: false,
  expandedOrderKey: null,
  suggestTimer: null,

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
        this.sortByDays = s.sortByDays;
        const sel = document.getElementById('sort-by-days');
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

  openOrder(evt, identifier) {
    if (evt) evt.preventDefault();
    if (!identifier) return;
    this.saveBoardState();
    window.location.href = `/order.html?id=${encodeURIComponent(identifier)}`;
  },

  async loadFilterOptions() {
    try {
      const res = await fetch('/api/filters');
      const json = await res.json();
      if (!json.success || !json.data) return;
      const d = json.data;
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
        ? 'px-2.5 py-1 rounded-md bg-indigo-600 text-white font-semibold cursor-pointer text-[11px]'
        : 'px-2.5 py-1 rounded-md hover:text-slate-900 cursor-pointer text-[11px]';
    });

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
        .map(d => `<option value="${this.esc(d.Designno)}">${this.esc(d.pnam || '')} (${this.esc(d.Fabric_type || '')})</option>`)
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

  setStatus(status) {
    this.activeStatus = status || 'ALL';
    this.updateStatusPills();
    this.loadBoard();
  },

  onSortChange() {
    const sel = document.getElementById('sort-by-days');
    this.sortByDays = sel ? sel.value : 'overdue_desc';
    this.loadBoard();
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

  async loadBoard({ forceRefresh = false } = {}) {
    this.setLoading(true);
    try {
      const sortEl = document.getElementById('sort-by-days');
      const searchEl = document.getElementById('design-search-input');

      this.sortByDays = sortEl ? sortEl.value : this.sortByDays;
      this.designQuery = searchEl ? searchEl.value.trim() : this.designQuery;

      const params = new URLSearchParams({
        status: this.activeStatus,
        sortByDays: this.sortByDays,
        limit: '250'
      });
      if (typeof SharedFilters !== 'undefined') {
        SharedFilters.appendParams(params, this.filters);
      }
      if (this.designQuery) {
        params.set('designQuery', this.designQuery);
      }
      if (forceRefresh) params.set('refresh', '1');

      const res = await fetch(`/api/orders/status-board?${params.toString()}`);
      const json = await res.json();

      if (!json.success) {
        throw new Error(json.error || 'Failed to load orders status board');
      }

      this.orders = json.orders || [];
      this.statusCounts = json.statusCounts || {};
      this.updateStatusPills();
      this.renderTable(json);
      this.saveBoardState();
      if (this._pendingScrollY) {
        const y = this._pendingScrollY;
        this._pendingScrollY = 0;
        setTimeout(() => window.scrollTo(0, y), 60);
      }
    } catch (err) {
      const tbody = document.getElementById('status-board-tbody');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="4" class="px-4 py-10 text-center text-rose-600 text-xs font-semibold">${this.esc(err.message)}</td></tr>`;
      }
    } finally {
      this.setLoading(false);
    }
  },

  toggleInspect(orderKey) {
    this.expandedOrderKey = (this.expandedOrderKey === orderKey) ? null : orderKey;
    this.renderTable({ totalMatched: this.statusCounts?.ALL || this.orders.length });
  },

  hasStageActual(s) {
    return Boolean(s && (s.actualDateRaw || (s.actualDate && s.actualDate !== '-')));
  },

  getStageCardHtml(s, idx, isCurrent) {
    const stepNo = idx + 1;
    const baseBox = 'w-full h-[46px] box-border rounded-lg px-2 py-1 flex flex-col justify-between overflow-hidden transition-all';
    const shortLabels = {
      greige_yarn: 'Greige',
      dyed_yarn: 'Dyed',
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
        <div class="${baseBox} border border-dashed border-slate-200 bg-slate-50/70 text-slate-400 opacity-70" title="${this.esc(s.shortName)}: ${s.isBypassed ? 'Skipped' : 'N/A'}">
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
    } else if (isCurrent && s.status === 'OVERDUE') {
      cardCls = 'border-2 border-rose-600 bg-rose-50 text-rose-950 ring-2 ring-rose-200';
      topTag = '<span class="px-1 rounded bg-rose-600 text-white text-[7.5px] font-extrabold leading-tight">NOW</span>';
      bottomTxt = `${s.stagePlanDays}d +${s.overdueDays}`;
    } else if (isCurrent) {
      cardCls = 'border-2 border-indigo-600 bg-indigo-50 text-indigo-950 ring-2 ring-indigo-200';
      topTag = '<span class="px-1 rounded bg-indigo-600 text-white text-[7.5px] font-extrabold leading-tight">NOW</span>';
      bottomTxt = `${s.stagePlanDays}d`;
    } else if (s.status === 'OVERDUE') {
      cardCls = 'border border-red-300 bg-red-50/60 text-red-800';
      topTag = '<span class="text-[8.5px] font-extrabold text-red-600">!</span>';
      bottomTxt = `${s.stagePlanDays}d +${s.overdueDays}`;
    }

    const tip = `${s.shortName} | Plan: ${s.planDate} (${s.stagePlanDays}d) | Actual: ${hasAct ? s.actualDate : 'Pending'}${s.stageActualDays != null ? ` (${s.stageActualDays}d)` : ''} | ${s.status}`;
    return `
      <div class="${baseBox} ${cardCls}" title="${this.esc(tip)}">
        <div class="flex items-center justify-between gap-1 text-[8.5px] leading-none">
          <span class="font-bold opacity-70">${stepNo}</span>
          ${topTag}
        </div>
        <div class="text-[10px] font-extrabold truncate leading-tight">${this.esc(label)}</div>
        <div class="text-[9.5px] font-mono font-bold truncate leading-none opacity-90">${this.esc(bottomTxt)}</div>
      </div>
    `;
  },

  renderTable(meta) {
    const tbody = document.getElementById('status-board-tbody');
    const metaEl = document.getElementById('board-result-meta');
    if (!tbody) return;

    if (metaEl) {
      metaEl.textContent = `${this.orders.length} / ${meta.totalMatched || this.orders.length}`;
    }

    if (this.orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="px-4 py-10 text-center text-slate-400 text-xs">No orders</td></tr>`;
      return;
    }

    tbody.innerHTML = this.orders.map(o => {
      const orderKey = `${o.orderNo}|${o.designNo}`;
      const isExpanded = this.expandedOrderKey === orderKey;
      const detailUrl = `/order.html?id=${encodeURIComponent(o.designNo || o.orderNo)}`;

      let lastDoneIdx = -1;
      (o.stages || []).forEach((s, i) => { if (this.hasStageActual(s)) lastDoneIdx = i; });
      const activeIdx = ['EARLY', 'ON TIME', 'DELAYED'].includes(o.orderStatus) || (o.deliveryActualDate && o.deliveryActualDate !== '-')
        ? -1
        : (o.stages || []).findIndex((s, i) => i > lastDoneIdx && !s.isNotApplicable && !s.isBypassed && !this.hasStageActual(s));
      const activeStg = activeIdx >= 0 ? o.stages[activeIdx] : null;

      const cardsHtml = (o.stages || []).map((s, idx) => this.getStageCardHtml(s, idx, idx === activeIdx)).join('');

      const hoverSummary = `${o.partyName} | ${o.fabricType || '-'} | ${(Number(o.orderQty) || 0).toLocaleString()} m | PO: ${o.poDate} -> Target: ${o.partyDeliveryPlan} | Total: ${o.effectiveTotalDays}d`;

      const inspectDrawer = isExpanded ? `
        <tr class="bg-slate-50/90 border-b border-indigo-200">
          <td colspan="4" class="px-4 py-2">
            <div class="flex flex-wrap items-center justify-between gap-3 text-[11px] bg-white rounded-lg border border-slate-200 px-3 py-2 shadow-2xs">
              <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Order</span><strong class="text-slate-900">#${this.esc(String(o.orderNo))}</strong></div>
              <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Party</span><strong class="text-slate-900">${this.esc(o.partyName || '-')}</strong></div>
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
              <div><span class="text-slate-400 text-[9px] uppercase font-bold block">Status</span><strong class="text-slate-900">${this.esc(o.orderStatus)}</strong></div>
            </div>
          </td>
        </tr>
      ` : '';

      return `
        <tr class="hover:bg-slate-50/80 transition-colors text-[11px] ${isExpanded ? 'bg-indigo-50/40' : ''}">
          <td class="px-3 py-1.5 whitespace-nowrap">
            <a href="${detailUrl}" onclick="StatusBoard.openOrder(event, '${this.esc(o.designNo || String(o.orderNo)).replace(/'/g, "\\'")}')" class="font-mono text-xs font-extrabold text-indigo-700 hover:underline" title="${this.esc(hoverSummary)}">${this.esc(o.designNo)}</a>
          </td>
          <td class="px-3 py-1.5 whitespace-nowrap w-full">
            <div class="grid grid-cols-8 gap-2 w-full min-w-[680px]">${cardsHtml}</div>
          </td>
          <td class="px-2.5 py-1.5 whitespace-nowrap text-center">
            <button type="button" onclick="StatusBoard.toggleInspect('${this.esc(orderKey).replace(/'/g, "\\'")}')" title="${this.esc(hoverSummary)}"
              class="px-2.5 py-1 rounded-md text-[10.5px] font-bold border cursor-pointer transition-colors ${isExpanded ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'}">
              ${isExpanded ? 'Hide ▴' : 'Info ▾'}
            </button>
          </td>
          <td class="px-3 py-1.5 whitespace-nowrap text-right">
            <a href="${detailUrl}" onclick="StatusBoard.openOrder(event, '${this.esc(o.designNo || String(o.orderNo)).replace(/'/g, "\\'")}')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 font-bold text-[10.5px] transition-colors">
              <span>View</span>
              <span>→</span>
            </a>
          </td>
        </tr>
        ${inspectDrawer}
      `;
    }).join('');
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
