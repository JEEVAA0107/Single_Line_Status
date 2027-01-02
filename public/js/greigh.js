const GreighSection = {
  viewTab: 'design', // 'design' | 'inward' | 'outward' | 'transfers'
  orders: [],
  totalMatched: 0,
  kpis: {},
  counts: {},
  registerRows: [],
  registerTotalMtr: 0,
  transferRows: [],
  transferSummary: { totalMtr: 0, stockTransferMtr: 0, processChangeMtr: 0 },
  modalTransfers: [],
  modalTransferFilter: 'ALL',
  activeFlow: 'ALL',
  inwSubType: 'ALL',
  outSubType: 'ALL',
  trfSubType: 'ALL',
  trfDeliveryDir: 'ALL',
  sortBy: 'activity_desc',
  dateScope: 'movement', // default 'movement' = Greigh DC Dates
  designQuery: '',
  millName: 'All',
  filters: {},
  optionsLoaded: false,
  suggestTimer: null,
  spotlightDesign: '',
  _orderInfoCache: {},
  _spotlightSeq: 0,
  _loadSeq: 0,
  _regSeq: 0,
  _pendingLoads: 0,

  setLoadingBar(delta) {
    this._pendingLoads = Math.max(0, (this._pendingLoads || 0) + delta);
    const bar = document.getElementById('greigh-loading-bar');
    if (bar) bar.classList.toggle('hidden', this._pendingLoads === 0);
  },

  async init() {
    this.filters = typeof SharedFilters !== 'undefined'
      ? SharedFilters.load('greigh')
      : { orderCategory: 'ALL', orderSize: 'ALL', merchandiser: 'All', orderTakenBy: 'All', partyName: 'All', fabricType: 'All', dateType: 'both', fromDate: '', toDate: '' };

    this.syncControlsFromFilters();

    const searchInput = document.getElementById('greigh-design-search');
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
          this.refreshCurrentView();
        }
      });

      searchInput.addEventListener('change', () => {
        const val = searchInput.value.trim();
        if (val !== this.designQuery) {
          this.designQuery = val;
          this.refreshCurrentView();
        }
      });
    }

    document.querySelectorAll('[data-greigh-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setPreset(btn.dataset.greighPreset, true);
      });
    });

    window.addEventListener('scroll', () => {
      const topBtn = document.getElementById('greigh-scroll-top');
      if (topBtn) topBtn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });

    window.addEventListener('resize', () => {
      this.updateViewVisibility();
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (e.key === 'Escape') {
        this.closeDetailModal();
      } else if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        searchInput?.focus();
      }
    });

    const urlParams = new URLSearchParams(window.location.search);
    const qParam = urlParams.get('q') || urlParams.get('design');
    const tabParam = urlParams.get('tab');
    if (qParam) {
      this.designQuery = qParam.trim();
      if (searchInput) searchInput.value = this.designQuery;
    } else {
      this.restoreState();
    }
    if (tabParam && ['design', 'inward', 'outward', 'transfers'].includes(tabParam)) {
      this.viewTab = tabParam;
    }

    this.updateViewTabButtons();
    this.updateDateScopeButtons();
    this.updateViewVisibility();

    const initJobs = [this.loadFilterOptions(), this.loadSummary()];
    if (this.viewTab === 'transfers') {
      initJobs.push(this.loadTransfers());
    } else if (this.viewTab !== 'design') {
      initJobs.push(this.loadRegister(this.viewTab));
    }
    await Promise.all(initJobs);
  },

  saveNavState() {
    try {
      const navIds = (this.orders || []).filter(o => o.orderNo > 0).map(o => o.designNo || String(o.orderNo));
      sessionStorage.setItem('otd_orders_nav_list', JSON.stringify(navIds));
      sessionStorage.setItem('otd_last_list_page', '/greigh.html');
      sessionStorage.setItem('otd_greigh_state', JSON.stringify({
        viewTab: this.viewTab,
        designQuery: this.designQuery,
        activeFlow: this.activeFlow,
        inwSubType: this.inwSubType,
        outSubType: this.outSubType,
        trfSubType: this.trfSubType,
        trfDeliveryDir: this.trfDeliveryDir,
        sortBy: this.sortBy,
        dateScope: this.dateScope
      }));
      if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'greigh');
    } catch {}
  },

  restoreState() {
    try {
      const raw = sessionStorage.getItem('otd_greigh_state');
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.viewTab && ['design', 'inward', 'outward', 'transfers'].includes(s.viewTab)) this.viewTab = s.viewTab;
      if (s.designQuery !== undefined) {
        this.designQuery = s.designQuery || '';
        const searchEl = document.getElementById('greigh-design-search');
        if (searchEl) searchEl.value = this.designQuery;
      }
      if (s.activeFlow) this.activeFlow = s.activeFlow;
      if (s.inwSubType) this.inwSubType = s.inwSubType;
      if (s.outSubType) this.outSubType = s.outSubType;
      if (s.trfSubType) this.trfSubType = s.trfSubType;
      if (s.trfDeliveryDir && ['ALL', 'Inward', 'Outward'].includes(s.trfDeliveryDir)) this.trfDeliveryDir = s.trfDeliveryDir;
      if (s.sortBy) {
        this.sortBy = s.sortBy;
        const sortEl = document.getElementById('greigh-sort-by');
        if (sortEl) sortEl.value = this.sortBy;
      }
      if (s.dateScope) this.dateScope = s.dateScope;
    } catch {}
  },

  goBack(event) {
    if (event) event.preventDefault();
    this.saveNavState();
    window.location.href = '/';
  },

  async loadFilterOptions() {
    try {
      const [res, mRes] = await Promise.all([
        fetch('/api/filters'),
        fetch('/api/greigh/mills').catch(() => null)
      ]);
      const json = await res.json();
      if (json.success && json.data) {
        const data = json.data;
        this.populateSelect('greigh-filter-merch', data.merchandisers || [], 'All Merch', this.filters.merchandiser);
        this.populateSelect('greigh-filter-party', data.parties || [], 'All Buyers', this.filters.partyName);
        this.populateSelect('greigh-filter-fabric', data.fabricTypes || [], 'All Fabric', this.filters.fabricType);
      }
      if (mRes && mRes.ok) {
        const mj = await mRes.json();
        if (mj.success && mj.data?.mills) {
          this.populateSelect('greigh-filter-mill', mj.data.mills, 'All Parties / Mills', this.millName);
        }
      }
      this.optionsLoaded = true;
      if (window.HeaderNav?.refreshSearchSelects) window.HeaderNav.refreshSearchSelects();
    } catch (err) {
      console.error('Greigh filter options error:', err);
    }
  },

  populateSelect(elId, items, defaultLabel, selectedVal) {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = `<option value="All">${this.esc(defaultLabel)}</option>`;
    for (const v of items) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      el.appendChild(opt);
    }
    if (selectedVal && selectedVal !== 'All') el.value = selectedVal;
  },

  async fetchDesignSuggestions(q) {
    try {
      const res = await fetch(`/api/designs?q=${encodeURIComponent(q)}`);
      const json = await res.json();
      const dl = document.getElementById('greigh-design-datalist');
      if (!dl || !json.success) return;
      dl.innerHTML = (json.data || []).slice(0, 20).map(item => {
        const dn = item.Designno || item.designNo || '';
        const party = item.pnam || item.partyName || '';
        return `<option value="${this.esc(dn)}">${this.esc(dn)}${party ? ` • ${this.esc(party)}` : ''}</option>`;
      }).join('');
    } catch {}
  },

  syncControlsFromFilters() {
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined && v !== null) el.value = v;
    };
    setVal('greigh-filter-cat', this.filters.orderCategory || 'ALL');
    setVal('greigh-filter-size', this.filters.orderSize || 'ALL');
    setVal('greigh-filter-merch', this.filters.merchandiser || 'All');
    setVal('greigh-filter-party', this.filters.partyName || 'All');
    setVal('greigh-filter-fabric', this.filters.fabricType || 'All');
    setVal('greigh-from-date', this.filters.fromDate || '');
    setVal('greigh-to-date', this.filters.toDate || '');
    this.updatePresetButtons();
  },

  detectPreset() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmt(now);
    const monthStart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
    const yearStart = `${now.getFullYear()}-01-01`;
    const d90Start = fmt(new Date(now.getTime() - 90 * 86400000));

    if (this.filters.fromDate === todayStr && this.filters.toDate === todayStr) return 'today';
    if (this.filters.fromDate === monthStart && this.filters.toDate === todayStr) return 'month';
    if (this.filters.fromDate === d90Start && this.filters.toDate === todayStr) return '90d';
    if (this.filters.fromDate === yearStart && this.filters.toDate === todayStr) return 'year';
    return null;
  },

  updatePresetButtons() {
    const active = this.detectPreset();
    document.querySelectorAll('[data-greigh-preset]').forEach(btn => {
      const isAct = btn.dataset.greighPreset === active;
      btn.className = isAct
        ? 'dd-item bg-indigo-600 text-white font-semibold'
        : 'dd-item';
    });
    if (window.HeaderNav) window.HeaderNav.refreshAll();
  },

  updateDateScopeButtons() {
    document.querySelectorAll('[data-greigh-scope]').forEach(btn => {
      const isAct = btn.dataset.greighScope === this.dateScope;
      btn.className = isAct
        ? 'dd-item bg-amber-600 text-white font-semibold'
        : 'dd-item';
    });
  },

  setDateScope(scope) {
    if (!['orders', 'movement'].includes(scope) || this.dateScope === scope) return;
    this.dateScope = scope;
    this.updateDateScopeButtons();
    this.saveNavState();
    this.refreshCurrentView(false);
  },

  setPreset(preset, reload = true) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmt(now);

    if (preset === 'today') {
      this.filters.fromDate = todayStr;
      this.filters.toDate = todayStr;
    } else if (preset === 'month') {
      this.filters.fromDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
      this.filters.toDate = todayStr;
    } else if (preset === '90d') {
      this.filters.fromDate = fmt(new Date(now.getTime() - 90 * 86400000));
      this.filters.toDate = todayStr;
    } else if (preset === 'year') {
      this.filters.fromDate = `${now.getFullYear()}-01-01`;
      this.filters.toDate = todayStr;
    }

    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'greigh');
    this.syncControlsFromFilters();
    if (reload) this.refreshCurrentView();
  },

  onFilterChange() {
    this.filters.orderCategory = document.getElementById('greigh-filter-cat')?.value || 'ALL';
    this.filters.orderSize = document.getElementById('greigh-filter-size')?.value || 'ALL';
    this.filters.merchandiser = document.getElementById('greigh-filter-merch')?.value || 'All';
    this.filters.partyName = document.getElementById('greigh-filter-party')?.value || 'All';
    this.filters.fabricType = document.getElementById('greigh-filter-fabric')?.value || 'All';
    this.filters.fromDate = document.getElementById('greigh-from-date')?.value || '';
    this.filters.toDate = document.getElementById('greigh-to-date')?.value || '';
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'greigh');
    this.updatePresetButtons();
    this.refreshCurrentView();
  },

  onMillChange() {
    this.millName = document.getElementById('greigh-filter-mill')?.value || 'All';
    this.refreshCurrentView(false);
  },

  onSearchSubmit(e) {
    if (e) e.preventDefault();
    this.designQuery = (document.getElementById('greigh-design-search')?.value || '').trim();
    this.refreshCurrentView();
  },

  clearSearch() {
    this.designQuery = '';
    this.spotlightDesign = '';
    this.trfDeliveryDir = 'ALL';
    const el = document.getElementById('greigh-design-search');
    if (el) el.value = '';
    this.renderOrderSpotlight();
    this.refreshCurrentView();
  },

  resetAllFilters() {
    this.designQuery = '';
    this.spotlightDesign = '';
    this.millName = 'All';
    const millEl = document.getElementById('greigh-filter-mill');
    if (millEl) millEl.value = 'All';
    this.activeFlow = 'ALL';
    this.inwSubType = 'ALL';
    this.outSubType = 'ALL';
    this.trfSubType = 'ALL';
    this.trfDeliveryDir = 'ALL';
    const el = document.getElementById('greigh-design-search');
    if (el) el.value = '';
    this.filters = typeof SharedFilters !== 'undefined'
      ? SharedFilters.reset('greigh')
      : { orderCategory: 'ALL', orderSize: 'ALL', merchandiser: 'All', orderTakenBy: 'All', partyName: 'All', fabricType: 'All', dateType: 'both', fromDate: '', toDate: '' };
    this.syncControlsFromFilters();
    this.refreshCurrentView();
  },

  setViewTab(tab) {
    if (!['design', 'inward', 'outward', 'transfers'].includes(tab)) return Promise.resolve();
    const inputEl = document.getElementById('greigh-design-search');
    const liveQuery = inputEl ? inputEl.value.trim() : this.designQuery;
    const queryChanged = liveQuery !== this.designQuery;
    this.designQuery = liveQuery;

    this.viewTab = tab;
    this.saveNavState();
    this.updateViewTabButtons();
    this.updateViewVisibility();
    if (tab === 'design') {
      if (queryChanged) return this.loadSummary();
      this.renderDesignView();
      return Promise.resolve();
    }
    const jobs = [tab === 'transfers' ? this.loadTransfers() : this.loadRegister(tab)];
    if (queryChanged) jobs.push(this.loadSummary());
    return Promise.all(jobs);
  },

  updateViewTabButtons() {
    document.querySelectorAll('[data-greigh-tab]').forEach(btn => {
      const t = btn.dataset.greighTab;
      const isAct = t === this.viewTab;
      if (!isAct) {
        btn.className = 'px-3 py-1.5 rounded-lg text-slate-700 hover:text-slate-900 cursor-pointer transition-colors whitespace-nowrap';
      } else if (t === 'inward') {
        btn.className = 'px-3 py-1.5 rounded-lg bg-emerald-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap';
      } else if (t === 'outward') {
        btn.className = 'px-3 py-1.5 rounded-lg bg-indigo-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap';
      } else if (t === 'transfers') {
        btn.className = 'px-3 py-1.5 rounded-lg bg-fuchsia-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap';
      } else {
        btn.className = 'px-3 py-1.5 rounded-lg bg-slate-900 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap';
      }
    });

    document.getElementById('greigh-flow-pills')?.classList.toggle('hidden', this.viewTab !== 'design');
    document.getElementById('greigh-inw-subtype-pills')?.classList.toggle('hidden', this.viewTab !== 'inward');
    document.getElementById('greigh-out-subtype-pills')?.classList.toggle('hidden', this.viewTab !== 'outward');
    document.getElementById('greigh-trf-subtype-pills')?.classList.toggle('hidden', this.viewTab !== 'transfers');
    document.getElementById('greigh-sort-wrap')?.classList.toggle('hidden', this.viewTab !== 'design');
    document.getElementById('greigh-reg-total-badge')?.classList.toggle('hidden', this.viewTab === 'design');
    this.updateSubTypePillButtons();
  },

  updateSubTypePillButtons() {
    document.querySelectorAll('[data-inw-sub]').forEach(btn => {
      const act = btn.dataset.inwSub === this.inwSubType;
      btn.className = act
        ? 'px-2.5 py-0.5 rounded-md font-bold bg-emerald-700 text-white cursor-pointer'
        : 'px-2.5 py-0.5 rounded-md font-semibold bg-slate-50 text-slate-700 border border-slate-200 cursor-pointer';
    });
    document.querySelectorAll('[data-out-sub]').forEach(btn => {
      const act = btn.dataset.outSub === this.outSubType;
      btn.className = act
        ? 'px-2.5 py-0.5 rounded-md font-bold bg-indigo-700 text-white cursor-pointer'
        : 'px-2.5 py-0.5 rounded-md font-semibold bg-slate-50 text-slate-700 border border-slate-200 cursor-pointer';
    });
    document.querySelectorAll('[data-trf-sub]').forEach(btn => {
      const act = btn.dataset.trfSub === this.trfSubType;
      btn.className = act
        ? 'px-2.5 py-0.5 rounded-md font-bold bg-fuchsia-700 text-white cursor-pointer'
        : 'px-2.5 py-0.5 rounded-md font-semibold bg-slate-50 text-slate-700 border border-slate-200 cursor-pointer';
    });
  },

  updateViewVisibility() {
    const designWrap = document.getElementById('greigh-design-table-wrap');
    const inwWrap = document.getElementById('greigh-inward-table-wrap');
    const outWrap = document.getElementById('greigh-outward-table-wrap');
    const trfWrap = document.getElementById('greigh-transfers-table-wrap');
    if (designWrap) designWrap.classList.toggle('hidden', this.viewTab !== 'design');
    if (inwWrap) inwWrap.classList.toggle('hidden', this.viewTab !== 'inward');
    if (outWrap) outWrap.classList.toggle('hidden', this.viewTab !== 'outward');
    if (trfWrap) trfWrap.classList.toggle('hidden', this.viewTab !== 'transfers');
  },

  quickFlowFilter(flowKey, sortMode) {
    this.viewTab = 'design';
    this.updateViewTabButtons();
    this.updateViewVisibility();
    this.activeFlow = flowKey || 'ALL';
    if (sortMode) {
      this.sortBy = sortMode;
      const sortEl = document.getElementById('greigh-sort-by');
      if (sortEl) sortEl.value = this.sortBy;
    }
    this.loadSummary();
    document.getElementById('greigh-results-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },

  setFlowFilter(flowKey) {
    this.activeFlow = flowKey || 'ALL';
    this.loadSummary();
  },

  setSubTypeFilter(subType) {
    if (this.viewTab === 'inward') {
      this.inwSubType = subType || 'ALL';
      this.updateSubTypePillButtons();
      return this.loadRegister('inward');
    } else if (this.viewTab === 'outward') {
      this.outSubType = subType || 'ALL';
      this.updateSubTypePillButtons();
      return this.loadRegister('outward');
    } else if (this.viewTab === 'transfers') {
      this.trfSubType = subType || 'ALL';
      this.updateSubTypePillButtons();
      return this.loadTransfers();
    }
    return Promise.resolve();
  },

  onSortChange() {
    this.sortBy = document.getElementById('greigh-sort-by')?.value || 'activity_desc';
    this.loadSummary();
  },

  async refreshCurrentView(forceRefresh = true) {
    const jobs = [this.loadSummary({ forceRefresh })];
    if (this.viewTab === 'transfers') {
      jobs.push(this.loadTransfers({ forceRefresh }));
    } else if (this.viewTab !== 'design') {
      jobs.push(this.loadRegister(this.viewTab, { forceRefresh }));
    }
    await Promise.all(jobs);
  },

  buildCommonQueryParams({ forceRefresh = false } = {}) {
    const p = new URLSearchParams();
    if (this.filters.fromDate) p.set('fromDate', this.filters.fromDate);
    if (this.filters.toDate) p.set('toDate', this.filters.toDate);
    p.set('dateType', this.filters.dateType || 'both');
    p.set('dateScope', this.dateScope || 'movement');
    if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') p.set('orderCategory', this.filters.orderCategory);
    if (this.filters.orderSize && this.filters.orderSize !== 'ALL') p.set('orderSize', this.filters.orderSize);
    if (this.filters.merchandiser && this.filters.merchandiser !== 'All') p.set('merchandiser', this.filters.merchandiser);
    if (this.filters.partyName && this.filters.partyName !== 'All') p.set('partyName', this.filters.partyName);
    if (this.millName && this.millName !== 'All') p.set('millName', this.millName);
    if (this.filters.fabricType && this.filters.fabricType !== 'All') p.set('fabricType', this.filters.fabricType);
    if (this.designQuery) p.set('designQuery', this.designQuery);
    p.set('greighFilter', this.activeFlow);
    p.set('sortBy', this.sortBy);
    p.set('limit', '350');
    if (forceRefresh) p.set('refresh', '1');
    return p;
  },

  async loadSummary({ forceRefresh = false } = {}) {
    const inputEl = document.getElementById('greigh-design-search');
    if (inputEl) this.designQuery = inputEl.value.trim();
    const seq = ++this._loadSeq;
    this.setLoadingBar(1);

    try {
      const p = this.buildCommonQueryParams({ forceRefresh });
      const res = await fetch(`/api/greigh/summary?${p.toString()}`);
      const json = await res.json();
      if (seq !== this._loadSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Greigh Section');

      this.orders = json.orders || [];
      this.totalMatched = json.totalMatched || 0;
      this.kpis = json.kpis || {};
      this.counts = json.counts || {};

      this.renderKpis();
      this.renderFlowPills();
      this.renderOrderSpotlight();
      if (this.viewTab === 'design') {
        this.renderDesignView();
      }
      this.saveNavState();
    } catch (err) {
      if (seq !== this._loadSeq) return;
      console.error('Greigh loadSummary error:', err);
      this.kpis = {};
      this.counts = {};
      this.renderOrderSpotlight();
      const tbody = document.getElementById('greigh-design-tbody');
      if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-rose-600 font-semibold">${this.esc(err.message)}</td></tr>`;
      const mob = document.getElementById('greigh-mobile-cards');
      if (mob && this.viewTab === 'design') {
        mob.innerHTML = `<div class="bg-white rounded-xl border border-rose-200 px-4 py-8 text-center text-rose-600 font-semibold">${this.esc(err.message)}</div>`;
      }
    } finally {
      this.setLoadingBar(-1);
    }
  },

  async loadRegister(direction, { forceRefresh = false } = {}) {
    const inputEl = document.getElementById('greigh-design-search');
    if (inputEl) this.designQuery = inputEl.value.trim();
    const seq = ++this._regSeq;
    this.setLoadingBar(1);

    try {
      const p = new URLSearchParams();
      p.set('direction', direction);
      if (this.filters.fromDate) p.set('fromDate', this.filters.fromDate);
      if (this.filters.toDate) p.set('toDate', this.filters.toDate);
      if (this.designQuery) p.set('designQuery', this.designQuery);
      if (this.millName && this.millName !== 'All') p.set('partyName', this.millName);
      if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') p.set('orderCategory', this.filters.orderCategory);
      p.set('subType', direction === 'outward' ? this.outSubType : this.inwSubType);
      p.set('limit', '500');
      if (forceRefresh) p.set('refresh', '1');

      const res = await fetch(`/api/greigh/registers?${p.toString()}`);
      const json = await res.json();
      if (seq !== this._regSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Cloth Reports register');

      this.registerRows = json.rows || [];
      this.registerTotalMtr = json.totalMtr || 0;

      if (direction === 'inward') this.renderInwardRegister();
      else this.renderOutwardRegister();
    } catch (err) {
      if (seq !== this._regSeq) return;
      console.error('Greigh register error:', err);
      const tbodyId = direction === 'outward' ? 'greigh-outward-tbody' : 'greigh-inward-tbody';
      const tbody = document.getElementById(tbodyId);
      if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-8 text-center text-rose-600 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      this.setLoadingBar(-1);
    }
  },

  async loadTransfers({ forceRefresh = false } = {}) {
    const inputEl = document.getElementById('greigh-design-search');
    if (inputEl) this.designQuery = inputEl.value.trim();
    const seq = ++this._regSeq;
    this.setLoadingBar(1);

    try {
      const p = new URLSearchParams();
      if (this.filters.fromDate) p.set('fromDate', this.filters.fromDate);
      if (this.filters.toDate) p.set('toDate', this.filters.toDate);
      if (this.designQuery) p.set('designQuery', this.designQuery);
      if (this.millName && this.millName !== 'All') p.set('partyName', this.millName);
      if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') p.set('orderCategory', this.filters.orderCategory);
      p.set('subType', this.trfSubType);
      p.set('limit', '500');
      if (forceRefresh) p.set('refresh', '1');

      const res = await fetch(`/api/greigh/transfers?${p.toString()}`);
      const json = await res.json();
      if (seq !== this._regSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Design Transfers');

      this.transferRows = json.rows || [];
      this.transferSummary = {
        totalMtr: json.totalMtr || 0,
        stockTransferMtr: json.stockTransferMtr || 0,
        processChangeMtr: json.processChangeMtr || 0
      };
      this.renderTransfersRegister();
    } catch (err) {
      if (seq !== this._regSeq) return;
      console.error('Greigh transfers error:', err);
      const tbody = document.getElementById('greigh-transfers-tbody');
      if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-8 text-center text-rose-600 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      this.setLoadingBar(-1);
    }
  },

  renderKpis() {
    const k = this.kpis || {};
    const c = this.counts || {};
    const setText = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    setText('kpi-greigh-inw-mtr', `${this.fmtM(k.totalInwardMtr)} m`);
    setText('kpi-greigh-inw-designs', `${(c.VENDOR_INW || 0) + (c.PURCHASE_INW || 0)} DCs grp`);

    const inwSplit = document.getElementById('kpi-greigh-inw-split');
    if (inwSplit) {
      inwSplit.innerHTML = `
        <button type="button" onclick="event.stopPropagation(); GreighSection.quickFlowFilter('VENDOR_INW', 'inward_desc')"
          class="px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-pointer">Vendor: ${this.fmtM(k.vendorInwMtr)}</button>
        <button type="button" onclick="event.stopPropagation(); GreighSection.quickFlowFilter('PURCHASE_INW', 'inward_desc')"
          class="px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 cursor-pointer">Purch: ${this.fmtM(k.purchaseInwMtr)}</button>
        <button type="button" onclick="event.stopPropagation(); GreighSection.quickFlowFilter('HAS_RETURNS', 'activity_desc')"
          class="px-1.5 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 cursor-pointer">Proc Ret: ${this.fmtM(k.processReturnMtr)}</button>
      `;
    }

    setText('kpi-greigh-chk-mtr', `Chk: ${this.fmtM(k.totalCheckedMtr)} m`);
    setText('kpi-greigh-ok-mtr', `${this.fmtM(k.totalOkMtr)} m`);
    setText('kpi-greigh-bit-mtr', `Bit: ${this.fmtM(k.totalBitMtr)} m`);
    setText('kpi-greigh-insp-rtn', `Rtn: ${this.fmtM(k.totalInspRtnMtr)} m`);

    setText('kpi-greigh-out-mtr', `${this.fmtM(k.totalOutwardMtr)} m`);
    const outSplit = document.getElementById('kpi-greigh-out-split');
    if (outSplit) {
      outSplit.innerHTML = `
        <button type="button" onclick="event.stopPropagation(); GreighSection.quickFlowFilter('PROCESS_DELIVERY', 'outward_desc')"
          class="px-1.5 py-0.5 rounded bg-violet-50 hover:bg-violet-100 text-violet-700 border border-violet-200 cursor-pointer">Process: ${this.fmtM(k.processDeliveryMtr)}</button>
        <button type="button" onclick="event.stopPropagation(); GreighSection.quickFlowFilter('GREY_SALES', 'outward_desc')"
          class="px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 cursor-pointer">Sales: ${this.fmtM(k.greySalesMtr)}</button>
        <button type="button" onclick="event.stopPropagation(); GreighSection.setViewTab('transfers')"
          class="px-1.5 py-0.5 rounded bg-fuchsia-50 hover:bg-fuchsia-100 text-fuchsia-800 border border-fuchsia-200 cursor-pointer" title="View From Design → To Design Cloth Transfers">From→To: ${c.HAS_DESIGN_TRANSFER || 0} des</button>
      `;
    }

    setText('kpi-greigh-bal-mtr', `${this.fmtM(k.positiveBalanceMtr)} m`);
    setText('kpi-greigh-waiting-badge', `Waiting: ${c.IN_STORE_WAITING || 0}`);

    setText('kpi-greigh-design-count', `${k.totalDesigns || 0} Designs`);
    setText('kpi-greigh-order-mtr', `${this.fmtM(k.totalOrderMtr)} m`);
  },

  renderFlowPills() {
    const c = this.counts || {};
    const defs = [
      { key: 'ALL', label: `All (${c.ALL || 0})`, base: 'bg-slate-900 text-white', idle: 'bg-slate-100 text-slate-700 border border-slate-200' },
      { key: 'VENDOR_INW', label: `Weaving Inward (${c.VENDOR_INW || 0})`, base: 'bg-emerald-700 text-white', idle: 'bg-emerald-50 text-emerald-800 border border-emerald-200' },
      { key: 'PURCHASE_INW', label: `Grey Purchase (${c.PURCHASE_INW || 0})`, base: 'bg-sky-700 text-white', idle: 'bg-sky-50 text-sky-800 border border-sky-200' },
      { key: 'IN_STORE_WAITING', label: `In Store Only (${c.IN_STORE_WAITING || 0})`, base: 'bg-amber-600 text-white', idle: 'bg-amber-50 text-amber-900 border border-amber-200' },
      { key: 'PROCESS_DELIVERY', label: `Sent to Process (${c.PROCESS_DELIVERY || 0})`, base: 'bg-violet-700 text-white', idle: 'bg-violet-50 text-violet-700 border border-violet-200' },
      { key: 'GREY_SALES', label: `Grey Sales GRA (${c.GREY_SALES || 0})`, base: 'bg-orange-600 text-white', idle: 'bg-orange-50 text-orange-800 border border-orange-200' },
      { key: 'HAS_BALANCE', label: `Has Store Bal (${c.HAS_BALANCE || 0})`, base: 'bg-teal-700 text-white', idle: 'bg-teal-50 text-teal-800 border border-teal-200' },
      { key: 'HAS_RETURNS', label: `Has Returns (${c.HAS_RETURNS || 0})`, base: 'bg-rose-600 text-white', idle: 'bg-rose-50 text-rose-700 border border-rose-200' },
      { key: 'HAS_DESIGN_TRANSFER', label: `Design Transfer (${c.HAS_DESIGN_TRANSFER || 0})`, base: 'bg-fuchsia-700 text-white', idle: 'bg-fuchsia-50 text-fuchsia-800 border border-fuchsia-200' },
      { key: 'NO_GREIGH', label: `No Greigh Yet (${c.NO_GREIGH || 0})`, base: 'bg-slate-700 text-white', idle: 'bg-slate-100 text-slate-600 border border-slate-200' }
    ];

    const wrap = document.getElementById('greigh-flow-pills');
    if (wrap) {
      wrap.innerHTML = defs.map(d => {
        const isAct = d.key === this.activeFlow;
        return `<button type="button" data-greigh-pill="${d.key}" onclick="GreighSection.setFlowFilter('${d.key}')" class="px-2.5 py-0.5 rounded-md font-${isAct ? 'bold' : 'semibold'} ${isAct ? d.base : d.idle} cursor-pointer transition-colors">${d.label}</button>`;
      }).join('');
    }

    const tag = document.getElementById('greigh-active-tag');
    if (tag) {
      if (this.activeFlow && this.activeFlow !== 'ALL') {
        const found = defs.find(d => d.key === this.activeFlow);
        tag.textContent = `Filter: ${found ? found.label : this.activeFlow} ✕`;
        tag.classList.remove('hidden');
      } else {
        tag.classList.add('hidden');
      }
    }
  },

  renderDestChips(list, palette = 'inward') {
    if (!list || list.length === 0) {
      return `<span class="text-slate-400 italic">—</span>`;
    }
    return list.map(src => {
      let badgeCls = 'bg-slate-100 text-slate-700 border-slate-200';
      if (palette === 'inward') {
        if (src.type === 'Vendor') badgeCls = 'bg-emerald-50 text-emerald-800 border-emerald-200';
        else if (src.type === 'Purchase') badgeCls = 'bg-sky-50 text-sky-800 border-sky-200';
        else if (src.type === 'Process_Return') badgeCls = 'bg-rose-50 text-rose-700 border-rose-200';
      } else {
        if (src.type === 'Process Delivery') badgeCls = 'bg-violet-50 text-violet-800 border-violet-200';
        else if (src.type === 'Grey Sales (GRA)') badgeCls = 'bg-orange-50 text-orange-800 border-orange-200';
        else if (src.type && src.type.includes('Return')) badgeCls = 'bg-rose-50 text-rose-700 border-rose-200';
      }
      const procTag = src.processTypes && src.processTypes.length > 0
        ? `<span class="text-[9.5px] font-bold text-indigo-700 bg-indigo-50 px-1 rounded border border-indigo-200">${this.esc(src.processTypes.slice(0, 2).join(', '))}</span>`
        : '';
      const partiesTxt = (src.parties || []).slice(0, 2).map(p => `${p.name} (${this.fmtM(p.mtr)}m)`).join(', ');
      const moreParties = (src.parties || []).length > 2 ? ` +${src.parties.length - 2}` : '';
      return `
        <div class="mb-1 last:mb-0">
          <div class="flex items-center flex-wrap gap-1">
            <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${badgeCls}">
              <span>${this.esc(src.label)}</span>
              <span class="tabular-nums">${this.fmtM(src.mtr)} m</span>
              <span class="opacity-70">(${src.dcCount} DC)</span>
            </span>
            ${procTag}
          </div>
          ${partiesTxt ? `<div class="text-[10px] text-slate-600 truncate max-w-[260px]" title="${this.esc(partiesTxt + moreParties)}">${this.esc(partiesTxt + moreParties)}</div>` : ''}
        </div>
      `;
    }).join('');
  },

  flowBadgeHtml(o) {
    const map = {
      SENT_TO_PROCESS: 'bg-violet-50 text-violet-800 border-violet-200',
      OUT_PARTIAL: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      GREY_SOLD: 'bg-orange-50 text-orange-800 border-orange-200',
      IN_STORE_WAITING: 'bg-amber-50 text-amber-900 border-amber-200',
      TRANSFERRED_OUT: 'bg-sky-50 text-sky-800 border-sky-200',
      NO_GREIGH: 'bg-slate-100 text-slate-500 border-slate-200'
    };
    const cls = map[o.flowStage] || map.NO_GREIGH;
    return `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${cls}">${this.esc(o.flowLabel || o.flowStage)}</span>`;
  },

  renderDesignTransferBadges(o) {
    const ins = (o.designTransfersIn || []).slice(0, 2).map(t =>
      `<button type="button" onclick="event.stopPropagation(); GreighSection.openDesignModal('${this.escAttr(t.fromDesign)}')"
        class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-fuchsia-50 hover:bg-fuchsia-100 text-fuchsia-800 border border-fuchsia-200 text-[9.5px] font-bold cursor-pointer" title="Cloth came from ${this.esc(t.fromDesign)} (${this.esc(t.dcType)})">
        ← From ${this.esc(t.fromDesign)} (${this.fmtM(t.mtr)}m)
      </button>`
    ).join(' ');
    const outs = (o.designTransfersOut || []).slice(0, 2).map(t =>
      `<button type="button" onclick="event.stopPropagation(); GreighSection.openDesignModal('${this.escAttr(t.toDesign)}')"
        class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-[9.5px] font-bold cursor-pointer" title="Cloth transferred to ${this.esc(t.toDesign)} (${this.esc(t.dcType)})">
        → To ${this.esc(t.toDesign)} (${this.fmtM(t.mtr)}m)
      </button>`
    ).join(' ');
    const combined = [ins, outs].filter(Boolean).join(' ');
    return combined ? `<div class="flex flex-wrap gap-1 mt-1">${combined}</div>` : '';
  },

  pickSpotlightOrder(designNo) {
    this.spotlightDesign = String(designNo || '');
    this.renderOrderSpotlight();
  },

  findDefaultSpotlightOrder() {
    if (!this.orders || this.orders.length === 0) return null;
    const q = (this.designQuery || '').trim().toLowerCase();
    if (this.spotlightDesign) {
      const chosen = this.orders.find(o => o.designNo === this.spotlightDesign);
      if (chosen) return chosen;
    }
    if (q) {
      const exact = this.orders.find(o => String(o.orderNo) === q || (o.designNo || '').toLowerCase() === q);
      if (exact) return exact;
      const numericOnly = q.replace(/[^\d]/g, '');
      if (numericOnly) {
        const numExact = this.orders.find(o => String(o.orderNo) === numericOnly);
        if (numExact) return numExact;
      }
    }
    return this.orders[0];
  },

  renderOtdBadge(info) {
    if (!info || !info.orderStatus) return '';
    const st = String(info.orderStatus).toUpperCase();
    if (st === 'EARLY') return `<span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-black uppercase">Early${info.orderVarianceDays ? ` (${Math.abs(info.orderVarianceDays)}d)` : ''}</span>`;
    if (st === 'ON_TIME' || st === 'ON TIME') return `<span class="px-2 py-0.5 rounded-md bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-black uppercase">On Time</span>`;
    if (st === 'DELAYED') return `<span class="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-200 text-[10px] font-black uppercase">Delayed${info.orderDelayDays ? ` +${info.orderDelayDays}d` : ''}</span>`;
    if (st === 'PENDING') {
      const rem = Number(info.orderDaysRemaining) || 0;
      const over = info.orderDelayDays > 0;
      return `<span class="px-2 py-0.5 rounded-md ${over ? 'bg-rose-100 text-rose-800 border-rose-200' : 'bg-amber-100 text-amber-900 border-amber-200'} border text-[10px] font-black uppercase">${over ? `Overdue +${info.orderDelayDays}d` : `Pending${rem > 0 ? ` (${rem}d left)` : ''}`}</span>`;
    }
    return `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-black uppercase">${this.esc(info.orderStatus)}</span>`;
  },

  buildSpotlightHtml(o, info) {
    const div = info?.orderCategory || (String(o.designNo || '').toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL');
    const divCls = div === 'MTM' ? 'bg-fuchsia-700 text-white' : 'bg-cyan-700 text-white';
    const orderMtrs = Number(info?.orderQty || o.orderMtrs) || 0;
    const sizeLbl = info?.orderSize || (orderMtrs > 500 ? 'BULK' : (orderMtrs > 100 ? 'SAMPLE 2' : (orderMtrs > 0 ? 'SAMPLE 1' : '')));
    const merch = info?.merchandiser || o.merchandiser || '-';
    const takenBy = info?.orderTakenBy || o.orderTakenBy || '-';
    const party = info?.partyName || o.partyName || '-';
    const quality = info?.quality || o.quality || '';
    const fabricType = info?.fabricType || o.fabricType || 'Grey';
    const poDate = info?.poDate || o.poDate || '-';
    const dueDate = info?.partyDeliveryPlan || o.targetDate || '-';
    const delDate = info?.deliveryActualDate && info.deliveryActualDate !== '-' ? info.deliveryActualDate : '';
    const delQty = Number(info?.deliveredQty) || 0;
    const tolTxt = info?.tolerance > 0 && info?.qtyWithTolerance > 0 ? `±${info.tolerance}% (${this.fmtM(info.qtyWithTolerance)}m)` : '';
    const patternStyle = [info?.pattern, info?.partyStyle].filter(x => x && x !== '-').join(' • ');
    const stageTxt = info && Number.isFinite(Number(info.completedStagesCount))
      ? `${info.completedStagesCount} done${info.pendingStagesCount > 0 ? ` • ${info.pendingStagesCount} pending` : ''}${info.delayedStagesCount > 0 ? ` • ${info.delayedStagesCount} delayed` : ''}`
      : '';

    const balCls = o.greighBalanceMtr > 5 ? 'text-amber-700' : (o.greighBalanceMtr < -5 ? 'text-rose-700' : 'text-emerald-700');
    const inSrc = (o.inwardSources || []).map(s => `${s.label} ${this.fmtM(s.mtr)}m`).join(' · ');
    const outSrc = (o.outwardTargets || []).map(s => `${s.label} ${this.fmtM(s.mtr)}m${s.processTypes?.length ? ` (${s.processTypes[0]})` : ''}`).join(' · ');
    const inParty = (o.inwardSources?.[0]?.parties?.[0]?.name) || '';
    const outParty = (o.outwardTargets?.[0]?.parties?.[0]?.name) || '';
    const journeyId = o.orderNo > 0 ? o.orderNo : o.designNo;

    const multiPicker = this.orders.length > 1
      ? `<div class="px-3 py-1.5 bg-slate-50/90 border-t border-amber-200/70 flex items-center gap-1.5 overflow-x-auto text-[10.5px]">
          <span class="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500 shrink-0">${this.orders.length} Matched:</span>
          ${this.orders.slice(0, 12).map(m => {
            const act = m.designNo === o.designNo;
            return `<button type="button" onclick="GreighSection.pickSpotlightOrder('${this.escAttr(m.designNo)}')"
              class="px-2 py-0.5 rounded-md border font-bold whitespace-nowrap cursor-pointer transition-colors ${act ? 'bg-slate-900 text-white border-slate-900' : 'bg-white hover:bg-amber-50 text-slate-700 border-slate-200'}">
              ${m.orderNo > 0 ? `#${m.orderNo} • ` : ''}${this.esc(m.designNo)}${m.merchandiser && m.merchandiser !== '-' ? ` (${this.esc(m.merchandiser)})` : ''}
            </button>`;
          }).join('')}
          ${this.orders.length > 12 ? `<span class="text-[10px] text-slate-400 shrink-0">+${this.orders.length - 12} more</span>` : ''}
        </div>`
      : '';

    return `
      <div class="bg-white rounded-xl border border-amber-300 shadow-sm overflow-hidden">
        <!-- Spotlight Header -->
        <div class="px-3.5 py-2 bg-gradient-to-r from-amber-50 via-white to-indigo-50/70 border-b border-amber-200/80 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center flex-wrap gap-1.5 min-w-0">
            <span class="px-1.5 py-0.5 rounded text-[9.5px] font-black uppercase tracking-wider ${divCls}">${this.esc(div)}</span>
            ${o.orderNo > 0 ? `<span class="px-2 py-0.5 rounded-md bg-slate-900 text-white text-xs font-black tabular-nums">#${o.orderNo}</span>` : ''}
            <span class="text-sm sm:text-base font-black text-slate-900 tracking-tight">${this.esc(o.designNo)}</span>
            ${sizeLbl ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[9.5px] font-extrabold uppercase">${this.esc(sizeLbl)}</span>` : ''}
            ${this.flowBadgeHtml(o)}
            ${this.renderOtdBadge(info)}
            ${stageTxt ? `<span class="hidden md:inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[9.5px] font-bold">${this.esc(stageTxt)}</span>` : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(o.designNo)}')"
              class="h-7 px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer">
              All DCs (${o.inwDcCount + o.outDcCount})
            </button>
            ${o.orderNo > 0 ? `<a href="/order/${encodeURIComponent(journeyId)}" onclick="GreighSection.saveNavState()"
              class="h-7 px-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold inline-flex items-center">
              Order Journey →
            </a>` : ''}
            <button type="button" onclick="GreighSection.clearSearch()"
              class="h-7 px-2 rounded-lg bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-bold cursor-pointer" title="Clear order search">✕</button>
          </div>
        </div>

        <!-- Key Order Details Grid -->
        <div class="p-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-[11px]">
          <div class="rounded-lg bg-indigo-50/80 border border-indigo-200 px-2.5 py-2">
            <div class="text-[9.5px] font-extrabold uppercase tracking-wider text-indigo-600">Merchandiser</div>
            <div class="text-[13px] font-black text-indigo-950 truncate mt-0.5" title="${this.esc(merch)}">${this.esc(merch)}</div>
            <div class="text-[10px] text-indigo-800/80 font-semibold truncate">Order By: <b class="text-indigo-950">${this.esc(takenBy)}</b></div>
          </div>

          <div class="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-2">
            <div class="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500">Buyer / Party</div>
            <div class="text-xs font-black text-slate-900 truncate mt-0.5" title="${this.esc(party)}">${this.esc(party)}</div>
            <div class="text-[10px] text-slate-600 font-semibold truncate">${this.esc(fabricType)}${patternStyle ? ` • ${this.esc(patternStyle)}` : ''}</div>
          </div>

          <div class="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-2">
            <div class="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500">Order Qty &amp; Dispatch</div>
            <div class="text-[13px] font-black text-slate-900 tabular-nums mt-0.5">${this.fmtM(orderMtrs)} m</div>
            <div class="text-[10px] text-slate-600 truncate" title="${this.esc(tolTxt)}">
              ${delQty > 0 ? `Dispatched: <b class="text-emerald-800">${this.fmtM(delQty)} m</b>` : (tolTxt || 'Not dispatched yet')}
            </div>
          </div>

          <div class="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-2">
            <div class="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500">PO → Due Dates</div>
            <div class="text-[11px] font-bold text-slate-900 mt-0.5 truncate">PO: ${this.esc(poDate)}</div>
            <div class="text-[10px] font-semibold ${delDate ? 'text-emerald-800' : 'text-amber-800'} truncate">
              Due: ${this.esc(dueDate)}${delDate ? ` • Del: ${this.esc(delDate)}` : ''}
            </div>
          </div>

          <div class="rounded-lg bg-emerald-50/70 border border-emerald-200 px-2.5 py-2">
            <div class="text-[9.5px] font-extrabold uppercase tracking-wider text-emerald-700">Greigh Inward &amp; OK</div>
            <div class="text-[13px] font-black text-emerald-900 tabular-nums mt-0.5">${this.fmtM(o.totalInwardMtr)} m <span class="text-[10px] font-bold text-cyan-800">(${o.inwDcCount} DC)</span></div>
            <div class="text-[10px] text-emerald-800 truncate" title="${this.esc([inSrc, inParty].filter(Boolean).join(' • '))}">
              OK: <b>${this.fmtM(o.okMtr)} m</b>${o.lastInwardDate && o.lastInwardDate !== '-' ? ` • ${this.esc(o.lastInwardDate)}` : ''}
            </div>
          </div>

          <div class="rounded-lg bg-violet-50/70 border border-violet-200 px-2.5 py-2">
            <div class="text-[9.5px] font-extrabold uppercase tracking-wider text-violet-700">Outward &amp; Balance</div>
            <div class="text-[13px] font-black text-indigo-900 tabular-nums mt-0.5">${this.fmtM(o.totalOutwardMtr)} m <span class="text-[10px] font-bold ${balCls}">(Bal ${this.fmtM(o.greighBalanceMtr)})</span></div>
            <div class="text-[10px] text-violet-800 truncate" title="${this.esc([outSrc, outParty].filter(Boolean).join(' • '))}">
              ${outParty ? this.esc(outParty) : (o.lastOutwardDate && o.lastOutwardDate !== '-' ? `Last: ${this.esc(o.lastOutwardDate)}` : 'No outward yet')}
            </div>
          </div>
        </div>

        ${(quality || inParty || outParty || (o.designTransfersIn?.length || 0) > 0 || (o.designTransfersOut?.length || 0) > 0) ? `
          <div class="px-3.5 py-1.5 bg-slate-50/70 border-t border-slate-100 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-slate-600">
            ${quality ? `<span><b class="text-slate-800">Quality:</b> ${this.esc(quality)}</span>` : ''}
            ${inParty ? `<span><b class="text-emerald-800">From:</b> ${this.esc(inParty)}</span>` : ''}
            ${outParty ? `<span><b class="text-indigo-800">To Mill:</b> ${this.esc(outParty)}</span>` : ''}
            ${o.outwardTargets?.[0]?.processTypes?.length ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 font-bold text-[9.5px]">${this.esc(o.outwardTargets[0].processTypes.join(', '))}</span>` : ''}
            ${this.renderDesignTransferBadges(o)}
          </div>
        ` : ''}
        ${multiPicker}
      </div>`;
  },

  async renderOrderSpotlight() {
    const el = document.getElementById('greigh-order-spotlight');
    if (!el) return;
    const hasSearch = Boolean((this.designQuery || '').trim());
    if (!hasSearch || !this.orders || this.orders.length === 0) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    const ord = this.findDefaultSpotlightOrder();
    if (!ord) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    const seq = ++this._spotlightSeq;
    const cached = ord.orderNo > 0 ? this._orderInfoCache[ord.orderNo] : null;
    el.classList.remove('hidden');
    el.innerHTML = this.buildSpotlightHtml(ord, cached || null);

    if (ord.orderNo > 0 && !cached) {
      try {
        const res = await fetch(`/api/order/${encodeURIComponent(ord.orderNo)}`);
        const json = await res.json();
        if (seq !== this._spotlightSeq) return;
        if (json.success && json.data) {
          this._orderInfoCache[ord.orderNo] = json.data;
          el.innerHTML = this.buildSpotlightHtml(ord, json.data);
        }
      } catch {}
    }
  },

  renderDesignView() {
    const meta = document.getElementById('greigh-result-meta');
    if (meta) meta.textContent = `${this.orders.length} / ${this.totalMatched} designs`;

    const tbody = document.getElementById('greigh-design-tbody');
    const tfoot = document.getElementById('greigh-design-tfoot');
    const mob = document.getElementById('greigh-mobile-cards');

    if (!this.orders || this.orders.length === 0) {
      const empty = 'No greigh fabric records found for the selected filters.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tfoot) {
      const s = this.orders.reduce((a, o) => {
        a.ord += Number(o.orderMtrs) || 0;
        a.inw += Number(o.totalInwardMtr) || 0;
        a.ok += Number(o.okMtr) || 0;
        a.chk += Number(o.checkedMtr) || 0;
        a.out += Number(o.totalOutwardMtr) || 0;
        a.bal += Number(o.greighBalanceMtr) || 0;
        return a;
      }, { ord: 0, inw: 0, ok: 0, chk: 0, out: 0, bal: 0 });
      tfoot.innerHTML = `<tr>
        <td class="px-3 py-2">PAGE TOTAL (${this.orders.length} designs)</td>
        <td class="px-3 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(s.ord)} m</td>
        <td class="px-3 py-2 tabular-nums text-emerald-900 whitespace-nowrap">Inward: ${this.fmtM(s.inw)} m</td>
        <td class="px-3 py-2 text-right tabular-nums text-cyan-900 whitespace-nowrap">OK: ${this.fmtM(s.ok)} m</td>
        <td class="px-3 py-2 tabular-nums text-indigo-900 whitespace-nowrap">Outward: ${this.fmtM(s.out)} m</td>
        <td class="px-3 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(s.bal)} m</td>
        <td></td>
      </tr>`;
    }

    if (tbody) {
      tbody.innerHTML = this.orders.map(o => {
        const balCls = o.greighBalanceMtr > 5 ? 'text-amber-700' : (o.greighBalanceMtr < -5 ? 'text-rose-700' : 'text-emerald-700');
        const journeyId = o.orderNo > 0 ? o.orderNo : o.designNo;
        const datesHint = [o.lastInwardDate ? `In:${o.lastInwardDate}` : '', o.lastOutwardDate ? `Out:${o.lastOutwardDate}` : ''].filter(Boolean).join(' • ');
        return `
          <tr class="hover:bg-amber-50/40 transition-colors cursor-pointer" onclick="GreighSection.openDesignModal('${this.escAttr(o.designNo)}')">
            <td class="px-3 py-2 align-top">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-extrabold text-slate-900">${this.esc(o.designNo)}</span>
                ${this.flowBadgeHtml(o)}
              </div>
              <div class="text-[10.5px] text-slate-500 mt-0.5 truncate max-w-[230px]" title="${this.esc(o.partyName)}">
                ${o.orderNo > 0 ? `#${o.orderNo} • ` : ''}${this.esc(o.partyName)}
              </div>
              <div class="text-[10px] text-slate-400">${this.esc(o.fabricType)}${datesHint ? ` • ${this.esc(datesHint)}` : ''}</div>
              ${this.renderDesignTransferBadges(o)}
            </td>
            <td class="px-3 py-2 align-top text-right tabular-nums">
              <div class="font-bold text-slate-800">${this.fmtM(o.orderMtrs)} m</div>
              ${o.poDate && o.poDate !== '-' ? `<div class="text-[10px] text-slate-400">PO: ${this.esc(o.poDate)}</div>` : ''}
              ${o.targetDate && o.targetDate !== '-' ? `<div class="text-[9.5px] text-amber-700 font-semibold">Due: ${this.esc(o.targetDate)}</div>` : ''}
            </td>
            <td class="px-3 py-2 align-top">
              ${o.totalInwardMtr > 0 ? `<div class="font-extrabold text-emerald-800 mb-1 tabular-nums">${this.fmtM(o.totalInwardMtr)} m <span class="text-[10px] font-semibold text-slate-500">(${o.inwDcCount} DC • ${o.inwPcsCount} pcs)</span></div>` : ''}
              ${this.renderDestChips(o.inwardSources, 'inward')}
            </td>
            <td class="px-3 py-2 align-top text-right tabular-nums">
              ${o.checkedMtr > 0 ? `
                <div class="font-bold text-cyan-800">OK: ${this.fmtM(o.okMtr)} m</div>
                <div class="text-[10px] text-slate-500">Chk: ${this.fmtM(o.checkedMtr)} m</div>
                ${o.bitMtr > 0 || o.inspRtnMtr > 0 ? `<div class="text-[10px] text-rose-600">Bit:${this.fmtM(o.bitMtr)} Rtn:${this.fmtM(o.inspRtnMtr)}</div>` : ''}
              ` : '<span class="text-slate-400">—</span>'}
            </td>
            <td class="px-3 py-2 align-top">
              ${o.totalOutwardMtr > 0 ? `<div class="font-extrabold text-indigo-800 mb-1 tabular-nums">${this.fmtM(o.totalOutwardMtr)} m <span class="text-[10px] font-semibold text-slate-500">(${o.outDcCount} DC)</span></div>` : ''}
              ${this.renderDestChips(o.outwardTargets, 'outward')}
            </td>
            <td class="px-3 py-2 align-top text-right tabular-nums">
              <div class="font-black ${balCls}">${this.fmtM(o.greighBalanceMtr)} m</div>
              <div class="text-[10px] text-slate-400">In − Out</div>
            </td>
            <td class="px-3 py-2 align-top text-right whitespace-nowrap">
              <div class="flex flex-col items-end gap-1">
                <button type="button" onclick="event.stopPropagation(); GreighSection.openDesignModal('${this.escAttr(o.designNo)}')"
                  class="px-2 py-1 rounded-md bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-[10.5px] font-bold cursor-pointer">
                  All DCs (${o.inwDcCount + o.outDcCount})
                </button>
                ${o.orderNo > 0 ? `<a href="/order/${encodeURIComponent(journeyId)}" onclick="event.stopPropagation(); GreighSection.saveNavState()"
                  class="text-[10px] font-bold text-indigo-600 hover:underline">Journey →</a>` : ''}
              </div>
            </td>
          </tr>
        `;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = this.orders.map(o => {
        const balCls = o.greighBalanceMtr > 5 ? 'text-amber-700' : 'text-emerald-700';
        return `
          <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2 cursor-pointer" onclick="GreighSection.openDesignModal('${this.escAttr(o.designNo)}')">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-sm font-black text-slate-900">${this.esc(o.designNo)}</span>
                  ${this.flowBadgeHtml(o)}
                </div>
                <div class="text-[11px] text-slate-500 truncate">${o.orderNo > 0 ? `#${o.orderNo} • ` : ''}${this.esc(o.partyName)}</div>
              </div>
              <span class="text-xs font-extrabold ${balCls} tabular-nums shrink-0">Bal: ${this.fmtM(o.greighBalanceMtr)} m</span>
            </div>
            <div class="grid grid-cols-3 gap-1.5 text-center bg-slate-50 rounded-lg p-1.5 border border-slate-100 text-[10.5px]">
              <div><div class="text-slate-400">Order</div><div class="font-bold">${this.fmtM(o.orderMtrs)} m</div></div>
              <div><div class="text-emerald-700">Inward</div><div class="font-extrabold text-emerald-800">${this.fmtM(o.totalInwardMtr)} m</div></div>
              <div><div class="text-indigo-700">Outward</div><div class="font-extrabold text-indigo-800">${this.fmtM(o.totalOutwardMtr)} m</div></div>
            </div>
            <div class="space-y-1 text-[11px]">
              ${o.totalInwardMtr > 0 ? `<div><span class="font-bold text-slate-500">From:</span> ${this.renderDestChips(o.inwardSources, 'inward')}</div>` : ''}
              ${o.totalOutwardMtr > 0 ? `<div><span class="font-bold text-slate-500">To:</span> ${this.renderDestChips(o.outwardTargets, 'outward')}</div>` : ''}
              ${this.renderDesignTransferBadges(o)}
            </div>
          </div>
        `;
      }).join('');
    }
  },

  renderInwardRegister() {
    const meta = document.getElementById('greigh-result-meta');
    if (meta) meta.textContent = `${this.registerRows.length} Inward DCs`;
    const totBadge = document.getElementById('greigh-reg-total-badge');
    if (totBadge) totBadge.textContent = `Total Inward: ${this.fmtM(this.registerTotalMtr)} m`;

    const tbody = document.getElementById('greigh-inward-tbody');
    const tfoot = document.getElementById('greigh-inward-tfoot');
    const mob = document.getElementById('greigh-mobile-cards');

    if (!this.registerRows || this.registerRows.length === 0) {
      const empty = 'No Cloth Reports Inward entries found for this filter.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="12" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tfoot) {
      const s = this.registerRows.reduce((a, r) => {
        a.pcs += Number(r.pcs) || 0;
        a.ord += Number(r.ordMtr) || 0;
        a.inw += Number(r.inwMtr) || 0;
        if (Number(r.rate) > 0) a.amt += (Number(r.inwMtr) || 0) * (Number(r.rate) || 0);
        return a;
      }, { pcs: 0, ord: 0, inw: 0, amt: 0 });
      tfoot.innerHTML = `<tr>
        <td colspan="7" class="px-2.5 py-2">TOTAL (${this.registerRows.length} DCs)</td>
        <td class="px-2.5 py-2 text-right tabular-nums">${s.pcs.toLocaleString('en-IN')}</td>
        <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(s.ord)} m</td>
        <td class="px-2.5 py-2 text-right tabular-nums text-emerald-950 whitespace-nowrap">${this.fmtM(s.inw)} m</td>
        <td class="px-2.5 py-2 text-right tabular-nums text-sky-900 whitespace-nowrap">${s.amt > 0 ? `₹${Math.round(s.amt).toLocaleString('en-IN')}` : '—'}</td>
        <td></td>
      </tr>`;
    }

    if (tbody) {
      tbody.innerHTML = this.registerRows.map(r => {
        const spec = [r.reed, r.pick, r.width].some(x => Number(x) > 0)
          ? `${r.reed || '-'} × ${r.pick || '-'} × ${r.width || '-'}"`
          : '';
        const loomTxt = [r.loom, r.shed].filter(Boolean).join(' / ');
        const typeCls = r.inwType === 'Vendor'
          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
          : (r.inwType === 'Purchase' ? 'bg-sky-50 text-sky-800 border-sky-200' : 'bg-rose-50 text-rose-700 border-rose-200');

        return `
          <tr class="hover:bg-emerald-50/40 transition-colors cursor-pointer" onclick="GreighSection.openDesignModal('${this.escAttr(r.designNo)}')">
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-extrabold text-slate-900">#${this.esc(r.refno)}</div>
              <div class="text-[10px] text-slate-500">${this.esc(r.inwDate)}</div>
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-semibold text-slate-800">${this.esc(r.partyDcNo)}</div>
              <div class="text-[10px] text-slate-400">${this.esc(r.partyDcDate)}</div>
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${typeCls}">${this.esc(r.inwLabel || r.inwType)}</span>
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-extrabold text-indigo-700 hover:underline">${this.esc(r.designNo)}</div>
              ${r.fromDesign ? `<div class="text-[10px] font-bold text-fuchsia-700">← From: ${this.esc(r.fromDesign)}</div>` : ''}
            </td>
            <td class="px-2.5 py-2 max-w-[190px] truncate" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="text-slate-700 font-semibold">${this.esc(r.vOrder)}</div>
              <div class="text-[10px] text-slate-400">Lot: ${this.esc(r.lotNo)}</div>
            </td>
            <td class="px-2.5 py-2 max-w-[190px]">
              <div class="truncate font-medium text-slate-800" title="${this.esc(r.fabricName)}">${this.esc(r.fabricName)}</div>
              ${spec || loomTxt ? `<div class="text-[10px] text-slate-400 truncate">${this.esc([spec, loomTxt].filter(Boolean).join(' • '))}</div>` : ''}
            </td>
            <td class="px-2.5 py-2 text-right tabular-nums font-semibold">${r.pcs}</td>
            <td class="px-2.5 py-2 text-right tabular-nums text-slate-500">${r.ordMtr > 0 ? this.fmtM(r.ordMtr) : '—'}</td>
            <td class="px-2.5 py-2 text-right tabular-nums font-extrabold text-emerald-800">${this.fmtM(r.inwMtr)} m</td>
            <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.renderInwRate(r)}</td>
            <td class="px-2.5 py-2 max-w-[170px]">
              ${r.remarks ? `<div class="truncate text-slate-700" title="${this.esc(r.remarks)}">${this.esc(r.remarks)}</div>` : ''}
              ${r.userName ? `<div class="text-[10px] text-slate-400">${this.esc(r.userName)}</div>` : ''}
            </td>
          </tr>
        `;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = this.registerRows.map(r => `
        <div class="bg-white rounded-xl border border-emerald-200/80 p-3 shadow-2xs space-y-1.5 cursor-pointer" onclick="GreighSection.openDesignModal('${this.escAttr(r.designNo)}')">
          <div class="flex items-center justify-between gap-2">
            <span class="font-black text-slate-900 text-xs">#${this.esc(r.refno)} • ${this.esc(r.inwDate)}</span>
            <span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">${this.esc(r.inwLabel || r.inwType)}</span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="font-extrabold text-indigo-700 text-xs">${this.esc(r.designNo)}${r.fromDesign ? ` <span class="text-fuchsia-700 font-bold">(← From ${this.esc(r.fromDesign)})</span>` : ''}</span>
            <span class="font-black text-emerald-800 text-sm tabular-nums">${this.fmtM(r.inwMtr)} m (${r.pcs} pcs)</span>
          </div>
          <div class="text-[11px] text-slate-600 truncate">${this.esc(r.partyName)}</div>
          <div class="text-[10px] text-slate-400 flex flex-wrap gap-2">
            <span>DC: ${this.esc(r.partyDcNo)}</span>
            <span>Lot: ${this.esc(r.lotNo)}</span>
            ${r.inwType === 'Purchase' && Number(r.rate) > 0 ? `<span class="font-bold text-sky-800">Rate: ₹${Number(r.rate).toLocaleString('en-IN', { maximumFractionDigits: 2 })}/m${r.rateSource === 'PO' ? ' (PO)' : ''}</span>` : ''}
            <span>${this.esc(r.fabricName)}</span>
          </div>
        </div>
      `).join('');
    }
  },

  renderOutwardRegister() {
    const meta = document.getElementById('greigh-result-meta');
    if (meta) meta.textContent = `${this.registerRows.length} Outward DCs`;
    const totBadge = document.getElementById('greigh-reg-total-badge');
    if (totBadge) totBadge.textContent = `Total Outward: ${this.fmtM(this.registerTotalMtr)} m`;

    const tbody = document.getElementById('greigh-outward-tbody');
    const tfoot = document.getElementById('greigh-outward-tfoot');
    const mob = document.getElementById('greigh-mobile-cards');

    if (!this.registerRows || this.registerRows.length === 0) {
      const empty = 'No Cloth Reports Outward entries found for this filter.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tfoot) {
      const s = this.registerRows.reduce((a, r) => {
        a.pcs += Number(r.pcs) || 0;
        a.out += Number(r.outMtr) || 0;
        return a;
      }, { pcs: 0, out: 0 });
      tfoot.innerHTML = `<tr>
        <td colspan="6" class="px-2 py-2">TOTAL (${this.registerRows.length} DCs)</td>
        <td class="px-1.5 py-2 text-right tabular-nums">${s.pcs.toLocaleString('en-IN')}</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-indigo-950 whitespace-nowrap">${this.fmtM(s.out)} m</td>
        <td colspan="2"></td>
      </tr>`;
    }

    if (tbody) {
      const dcShortLabel = (dt) => {
        const k = String(dt || '').trim().toLowerCase();
        if (k === 'process delivery') return 'Proc Dly';
        if (k === 'grey sales (gra)') return 'Grey Sales';
        if (k === 'ho transfer') return 'HO Trf';
        if (k === 'stock transfer') return 'Stk Trf';
        if (k === 'purchase return') return 'Pur Ret';
        if (k === 'weaver return') return 'Wvr Ret';
        return dt || '-';
      };
      const formatProcessCompact = (pt) => {
        const raw = String(pt || '').trim();
        if (!raw || raw === '-') return '';
        const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
        const fullTip = parts.length > 1
          ? parts.map((s, idx) => `${idx + 1}. ${s}`).join('\n')
          : raw;
        if (parts.length > 1) {
          return `<div class="flex items-center gap-1 min-w-0 mt-0.5" title="${this.esc(fullTip)}">
            <span class="truncate text-[10px] font-bold text-indigo-700">${this.esc(parts[0])}</span>
            <span class="px-1 py-0 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-[9px] font-extrabold shrink-0">+${parts.length - 1}</span>
          </div>`;
        }
        return `<div class="gr-trunc text-[10px] font-bold text-indigo-700 mt-0.5" title="${this.esc(fullTip)}">${this.esc(raw)}</div>`;
      };
      tbody.innerHTML = this.registerRows.map(r => {
        const typeCls = r.dcType === 'Process Delivery'
          ? 'bg-violet-50 text-violet-800 border-violet-200'
          : (r.dcType === 'Grey Sales (GRA)' ? 'bg-orange-50 text-orange-800 border-orange-200' : 'bg-sky-50 text-sky-800 border-sky-200');
        const trpt = [r.vehicleNo, r.transporter].filter(Boolean).join(' • ');
        return `
          <tr class="hover:bg-indigo-50/40 transition-colors cursor-pointer" onclick="GreighSection.openDesignModal('${this.escAttr(r.designNo)}')">
            <td>
              <div class="gr-trunc font-extrabold text-slate-900" title="${this.esc(r.dcNoFull || r.dcNo)}">${this.esc(r.dcNoFull || r.dcNo)}</div>
              <div class="gr-trunc text-[9.5px] text-slate-500">${this.esc(r.outDate)}</div>
            </td>
            <td title="${this.esc(r.dcType + (r.processType && r.processType !== '-' ? `\n${r.processType}` : ''))}">
              <div><span class="inline-block px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${typeCls}">${this.esc(dcShortLabel(r.dcType))}</span></div>
              ${formatProcessCompact(r.processType)}
            </td>
            <td>
              <div class="gr-trunc font-extrabold text-indigo-700 hover:underline" title="${this.esc(r.designNo)}">${this.esc(r.designNo)}</div>
              ${r.fromDesign ? `<div class="gr-trunc text-[9.5px] font-bold text-fuchsia-700" title="From: ${this.esc(r.fromDesign)}">← ${this.esc(r.fromDesign)}</div>` : ''}
            </td>
            <td>
              <span class="gr-trunc font-medium text-slate-800" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</span>
            </td>
            <td>
              <div class="gr-trunc text-slate-700 font-semibold" title="${this.esc(r.vOrder)}">${this.esc(r.vOrder)}</div>
              <div class="gr-trunc text-[9.5px] text-slate-400" title="Lot/Bale: ${this.esc(r.lotNo)}">Lot: ${this.esc(r.lotNo)}</div>
            </td>
            <td>
              <div class="gr-trunc text-slate-800" title="${this.esc(r.fabricName)}">${this.esc(r.fabricName)}</div>
              ${Number(r.width) > 0 ? `<div class="gr-trunc text-[9.5px] text-slate-400">W: ${r.width}"</div>` : ''}
            </td>
            <td class="text-right tabular-nums font-semibold whitespace-nowrap">${r.pcs}</td>
            <td class="text-right tabular-nums font-extrabold text-indigo-800 whitespace-nowrap" title="${this.fmtM(r.outMtr)} m">${this.fmtM(r.outMtr)} m</td>
            <td>
              <span class="gr-trunc text-[10px] text-slate-600" title="${this.esc(trpt)}">${this.esc(trpt || '—')}</span>
            </td>
            <td>
              ${r.remarks ? `<div class="gr-trunc text-slate-700" title="${this.esc(r.remarks)}">${this.esc(r.remarks)}</div>` : ''}
              ${r.userName ? `<div class="gr-trunc text-[9.5px] text-slate-400" title="${this.esc(r.userName)}">${this.esc(r.userName)}</div>` : (!r.remarks ? '<span class="text-slate-300">—</span>' : '')}
            </td>
          </tr>
        `;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = this.registerRows.map(r => `
        <div class="bg-white rounded-xl border border-indigo-200/80 p-3 shadow-2xs space-y-1.5 cursor-pointer" onclick="GreighSection.openDesignModal('${this.escAttr(r.designNo)}')">
          <div class="flex items-center justify-between gap-2">
            <span class="font-black text-slate-900 text-xs">${this.esc(r.dcNoFull || r.dcNo)} • ${this.esc(r.outDate)}</span>
            <span class="px-1.5 py-0.5 rounded bg-violet-50 text-violet-800 border border-violet-200 text-[10px] font-bold">${this.esc(r.processType !== '-' ? r.processType : r.dcType)}</span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="font-extrabold text-indigo-700 text-xs">${r.fromDesign ? `<span class="text-fuchsia-700">${this.esc(r.fromDesign)} → </span>` : ''}${this.esc(r.designNo)}</span>
            <span class="font-black text-indigo-800 text-sm tabular-nums">${this.fmtM(r.outMtr)} m (${r.pcs})</span>
          </div>
          <div class="text-[11px] text-slate-600 truncate">${this.esc(r.partyName)}</div>
          <div class="text-[10px] text-slate-400 flex flex-wrap gap-2">
            <span>Type: ${this.esc(r.dcType)}</span>
            <span>Lot: ${this.esc(r.lotNo)}</span>
          </div>
        </div>
      `).join('');
    }
  },

  /** Render badge HTML for transfer Delivery Type ('Inward' | 'Outward' | 'In / Out' | 'Transfer'). */
  deliveryTypeBadgeHtml(dir) {
    if (dir === 'Inward') {
      return '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold bg-emerald-50 text-emerald-800 border-emerald-200 whitespace-nowrap">↙ Inward</span>';
    }
    if (dir === 'Outward') {
      return '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold bg-indigo-50 text-indigo-800 border-indigo-200 whitespace-nowrap">↗ Outward</span>';
    }
    if (dir === 'In / Out') {
      return '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200 whitespace-nowrap">⇄ In / Out</span>';
    }
    return '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold bg-slate-50 text-slate-600 border-slate-200 whitespace-nowrap" title="Search a Design # to classify as Inward or Outward">From → To</span>';
  },

  /** Classify a transfer row as Inward / Outward relative to the active design search query. */
  classifyTransferDirection(r) {
    if (r.deliveryType && ['Inward', 'Outward', 'In / Out'].includes(r.deliveryType) && this.designQuery) {
      return r.deliveryType;
    }
    const tokens = String(this.designQuery || '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
    if (tokens.length === 0) return 'Transfer';
    const fromL = String(r.fromDesign || '').toLowerCase();
    const toL = String(r.toDesign || '').toLowerCase();
    const fromHit = tokens.some(tok => fromL.includes(tok));
    const toHit = tokens.some(tok => toL.includes(tok));
    if (toHit && !fromHit) return 'Inward';
    if (fromHit && !toHit) return 'Outward';
    if (fromHit && toHit) return 'In / Out';
    return 'Transfer';
  },

  /** Filter Design Transfers tab rows by Delivery Type ('ALL' | 'Inward' | 'Outward'). */
  setTransferDeliveryDir(dir) {
    this.trfDeliveryDir = ['Inward', 'Outward'].includes(dir) ? dir : 'ALL';
    this.saveNavState();
    this.renderTransfersRegister();
  },

  /** Render Delivery Type filter pills for the Design Transfers tab. */
  renderTransferDirPills(annotatedRows) {
    const wrap = document.getElementById('greigh-trf-dir-pills');
    if (!wrap) return;
    const inRows = annotatedRows.filter(r => r._dir === 'Inward');
    const outRows = annotatedRows.filter(r => r._dir === 'Outward');
    const hasDir = inRows.length > 0 || outRows.length > 0;
    if (!hasDir) {
      wrap.innerHTML = `<span class="text-[10.5px] text-slate-400 italic px-1">Delivery Type: Search a Design # (e.g. 10746) to filter Inward / Outward</span>`;
      return;
    }
    const inMtr = inRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
    const outMtr = outRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
    const allCls = this.trfDeliveryDir === 'ALL'
      ? 'px-2.5 py-0.5 rounded-md font-bold bg-slate-900 text-white cursor-pointer'
      : 'px-2.5 py-0.5 rounded-md font-semibold bg-slate-100 text-slate-700 border border-slate-200 cursor-pointer';
    const inCls = this.trfDeliveryDir === 'Inward'
      ? 'px-2.5 py-0.5 rounded-md font-bold bg-emerald-700 text-white cursor-pointer'
      : 'px-2.5 py-0.5 rounded-md font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-pointer';
    const outCls = this.trfDeliveryDir === 'Outward'
      ? 'px-2.5 py-0.5 rounded-md font-bold bg-indigo-700 text-white cursor-pointer'
      : 'px-2.5 py-0.5 rounded-md font-semibold bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 cursor-pointer';

    wrap.innerHTML = `
      <span class="text-[10px] font-extrabold uppercase text-slate-500">Delivery:</span>
      <button type="button" data-trf-dir="ALL" onclick="GreighSection.setTransferDeliveryDir('ALL')" class="${allCls}">All (${annotatedRows.length})</button>
      <button type="button" data-trf-dir="Inward" onclick="GreighSection.setTransferDeliveryDir('Inward')" class="${inCls}">↙ Inward (${inRows.length} • ${this.fmtM(inMtr)} m)</button>
      <button type="button" data-trf-dir="Outward" onclick="GreighSection.setTransferDeliveryDir('Outward')" class="${outCls}">↗ Outward (${outRows.length} • ${this.fmtM(outMtr)} m)</button>
    `;
  },

  renderTransfersRegister() {
    const annotated = (this.transferRows || []).map(r => ({ ...r, _dir: this.classifyTransferDirection(r) }));
    const inRows = annotated.filter(r => r._dir === 'Inward');
    const outRows = annotated.filter(r => r._dir === 'Outward');
    const hasDir = inRows.length > 0 || outRows.length > 0;
    if (!hasDir && this.trfDeliveryDir !== 'ALL') {
      this.trfDeliveryDir = 'ALL';
    }
    this.renderTransferDirPills(annotated);

    const visibleRows = this.trfDeliveryDir === 'ALL'
      ? annotated
      : annotated.filter(r => r._dir === this.trfDeliveryDir);

    const meta = document.getElementById('greigh-result-meta');
    if (meta) {
      meta.textContent = this.trfDeliveryDir === 'ALL'
        ? `${visibleRows.length} Transfer DCs`
        : `${visibleRows.length} / ${annotated.length} Transfer DCs (${this.trfDeliveryDir})`;
    }
    const totBadge = document.getElementById('greigh-reg-total-badge');
    if (totBadge) {
      if (hasDir) {
        const inMtr = inRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
        const outMtr = outRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
        const visMtr = visibleRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
        totBadge.textContent = this.trfDeliveryDir === 'ALL'
          ? `Total: ${this.fmtM(this.transferSummary.totalMtr)} m (Inward: ${this.fmtM(inMtr)} m • Outward: ${this.fmtM(outMtr)} m)`
          : `${this.trfDeliveryDir}: ${this.fmtM(visMtr)} m (${visibleRows.length} ${visibleRows.length === 1 ? 'DC' : 'DCs'})`;
      } else {
        totBadge.textContent = `Total: ${this.fmtM(this.transferSummary.totalMtr)} m (Stock Trf: ${this.fmtM(this.transferSummary.stockTransferMtr)} • PO Change: ${this.fmtM(this.transferSummary.processChangeMtr)})`;
      }
    }

    const tbody = document.getElementById('greigh-transfers-tbody');
    const tfoot = document.getElementById('greigh-transfers-tfoot');
    const mob = document.getElementById('greigh-mobile-cards');

    if (visibleRows.length === 0) {
      const empty = this.trfDeliveryDir !== 'ALL'
        ? `No ${this.esc(this.trfDeliveryDir)} Design Cloth Transfers found for this filter.`
        : 'No From → To Design Cloth Transfers found for this filter.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tfoot) {
      const s = visibleRows.reduce((a, r) => {
        a.pcs += Number(r.pcs) || 0;
        a.mtr += Number(r.mtr) || 0;
        return a;
      }, { pcs: 0, mtr: 0 });
      tfoot.innerHTML = `<tr>
        <td colspan="8" class="px-2.5 py-2">TOTAL (${visibleRows.length} transfers)</td>
        <td class="px-2.5 py-2 text-right tabular-nums">${s.pcs.toLocaleString('en-IN')}</td>
        <td class="px-2.5 py-2 text-right tabular-nums text-fuchsia-950 whitespace-nowrap">${this.fmtM(s.mtr)} m</td>
        <td></td>
      </tr>`;
    }

    if (tbody) {
      tbody.innerHTML = visibleRows.map(r => {
        const isStk = r.dcType === 'Stock Transfer';
        const typeCls = isStk
          ? 'bg-amber-50 text-amber-900 border-amber-200'
          : 'bg-violet-50 text-violet-800 border-violet-200';
        return `
          <tr class="hover:bg-fuchsia-50/35 transition-colors">
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-extrabold text-slate-900">${this.esc(r.dcNoFull || r.dcNo)}</div>
              <div class="text-[10px] text-slate-500">${this.esc(r.trfDate)}</div>
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">${this.deliveryTypeBadgeHtml(r._dir)}</td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${typeCls}">${this.esc(r.dcType)}</span>
              ${r.processType && r.processType !== '-' ? `<div class="text-[10px] font-bold text-indigo-700 mt-0.5">${this.esc(r.processType)}</div>` : ''}
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(r.fromDesign)}')"
                class="px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-extrabold text-[11px] cursor-pointer" title="View From Design ledger">
                ${this.esc(r.fromDesign)}
              </button>
            </td>
            <td class="px-1 py-2 text-center font-black text-fuchsia-600 text-sm">→</td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(r.toDesign)}')"
                class="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-extrabold text-[11px] cursor-pointer" title="View To Design ledger">
                ${this.esc(r.toDesign)}
              </button>
            </td>
            <td class="px-2.5 py-2 max-w-[190px] truncate font-medium text-slate-800" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</td>
            <td class="px-2.5 py-2 max-w-[190px]">
              <div class="truncate text-slate-800 font-medium" title="${this.esc(r.fabricName)}">${this.esc(r.fabricName)}</div>
              <div class="text-[10px] text-slate-400">Lot: ${this.esc(r.lotNo)}${Number(r.width) > 0 ? ` • ${r.width}"` : ''}</div>
            </td>
            <td class="px-2.5 py-2 text-right tabular-nums font-semibold">${r.pcs}</td>
            <td class="px-2.5 py-2 text-right tabular-nums font-extrabold text-fuchsia-900 whitespace-nowrap">${this.fmtM(r.mtr)} m</td>
            <td class="px-2.5 py-2 max-w-[170px]">
              ${r.remarks ? `<div class="truncate text-slate-700" title="${this.esc(r.remarks)}">${this.esc(r.remarks)}</div>` : ''}
              ${r.userName ? `<div class="text-[10px] text-slate-400">${this.esc(r.userName)}</div>` : ''}
            </td>
          </tr>
        `;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = visibleRows.map(r => `
        <div class="bg-white rounded-xl border border-fuchsia-200/80 p-3 shadow-2xs space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="font-black text-slate-900 text-xs">${this.esc(r.dcNoFull || r.dcNo)} • ${this.esc(r.trfDate)}</span>
            <div class="flex items-center gap-1">
              ${this.deliveryTypeBadgeHtml(r._dir)}
              <span class="px-1.5 py-0.5 rounded bg-fuchsia-50 text-fuchsia-800 border border-fuchsia-200 text-[10px] font-bold">${this.esc(r.dcType)}</span>
            </div>
          </div>
          <div class="flex items-center justify-between gap-2 bg-slate-50 rounded-lg p-2 border border-slate-100">
            <div class="flex items-center gap-1.5 flex-wrap">
              <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(r.fromDesign)}')"
                class="px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 font-extrabold text-[11px] cursor-pointer">${this.esc(r.fromDesign)}</button>
              <span class="font-black text-fuchsia-600">→</span>
              <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(r.toDesign)}')"
                class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-extrabold text-[11px] cursor-pointer">${this.esc(r.toDesign)}</button>
            </div>
            <span class="font-black text-fuchsia-900 text-sm tabular-nums shrink-0">${this.fmtM(r.mtr)} m</span>
          </div>
          <div class="text-[11px] text-slate-600 truncate">${this.esc(r.partyName)}</div>
          <div class="text-[10px] text-slate-400 flex flex-wrap gap-2">
            <span>Lot: ${this.esc(r.lotNo)}</span>
            <span>Pcs: ${r.pcs}</span>
            ${r.remarks ? `<span class="truncate">${this.esc(r.remarks)}</span>` : ''}
          </div>
        </div>
      `).join('');
    }
  },

  /** Render table rows for the modal Design-to-Design transfers table. */
  renderModalTransferRows(rows) {
    if (!rows || rows.length === 0) {
      const label = this.modalTransferFilter && this.modalTransferFilter !== 'ALL'
        ? `${this.esc(this.modalTransferFilter)} `
        : '';
      return `<tr><td colspan="12" class="px-3 py-4 text-center text-slate-400">No ${label}design transfers recorded.</td></tr>`;
    }
    return rows.map(r => {
      const dirBadge = this.deliveryTypeBadgeHtml(r.deliveryType);
      return `
        <tr class="hover:bg-fuchsia-50/35">
          <td class="px-2.5 py-1.5 font-bold whitespace-nowrap">${this.esc(r.dcNoFull || r.dcNo)}</td>
          <td class="px-2.5 py-1.5 whitespace-nowrap">${this.esc(r.trfDate)}</td>
          <td class="px-2.5 py-1.5 whitespace-nowrap">${dirBadge}</td>
          <td class="px-2.5 py-1.5">${this.esc(r.dcType)}${r.processType && r.processType !== '-' ? ` (${this.esc(r.processType)})` : ''}</td>
          <td class="px-2.5 py-1.5 whitespace-nowrap">
            <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(r.fromDesign)}')"
              class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 font-bold cursor-pointer">${this.esc(r.fromDesign)}</button>
          </td>
          <td class="px-1 py-1.5 text-center font-black text-fuchsia-600">→</td>
          <td class="px-2.5 py-1.5 whitespace-nowrap">
            <button type="button" onclick="GreighSection.openDesignModal('${this.escAttr(r.toDesign)}')"
              class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold cursor-pointer">${this.esc(r.toDesign)}</button>
          </td>
          <td class="px-2.5 py-1.5">${this.esc(r.partyName || '-')}</td>
          <td class="px-2.5 py-1.5">${this.esc(r.lotNo || '-')}</td>
          <td class="px-2.5 py-1.5 text-right tabular-nums">${r.pcs}</td>
          <td class="px-2.5 py-1.5 text-right font-bold text-fuchsia-900 tabular-nums whitespace-nowrap">${this.fmtM(r.mtr)} m</td>
          <td class="px-2.5 py-1.5 text-slate-500 max-w-[150px] truncate" title="${this.esc(r.remarks)}">${this.esc(r.remarks || '-')}</td>
        </tr>
      `;
    }).join('');
  },

  /** Render footer totals for the modal Design-to-Design transfers table. */
  renderModalTransferFooter(rows) {
    if (!rows || rows.length === 0) return '';
    const dcLbl = n => (n === 1 ? 'DC' : 'DCs');
    const totPcs = rows.reduce((s, r) => s + (Number(r.pcs) || 0), 0);
    const totMtr = rows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
    if (this.modalTransferFilter === 'ALL') {
      const inRows = rows.filter(r => r.deliveryType === 'Inward');
      const outRows = rows.filter(r => r.deliveryType === 'Outward');
      const inMtr = inRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
      const outMtr = outRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
      return `
        <tr class="bg-slate-50 border-t border-slate-200 text-[10.5px] font-bold text-slate-700">
          <td colspan="9" class="px-2.5 py-1.5">
            <span class="text-emerald-800">↙ Inward: ${inRows.length} ${dcLbl(inRows.length)} (${this.fmtM(inMtr)} m)</span>
            <span class="mx-2 text-slate-300">|</span>
            <span class="text-indigo-800">↗ Outward: ${outRows.length} ${dcLbl(outRows.length)} (${this.fmtM(outMtr)} m)</span>
          </td>
          <td class="px-2.5 py-1.5 text-right tabular-nums">${totPcs}</td>
          <td class="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap text-fuchsia-950">${this.fmtM(totMtr)} m</td>
          <td class="px-2.5 py-1.5"></td>
        </tr>
      `;
    }
    const cls = this.modalTransferFilter === 'Inward' ? 'text-emerald-800' : 'text-indigo-800';
    return `
      <tr class="bg-slate-50 border-t border-slate-200 text-[10.5px] font-bold text-slate-700">
        <td colspan="9" class="px-2.5 py-1.5 ${cls}">Total ${this.esc(this.modalTransferFilter)} (${rows.length} ${dcLbl(rows.length)})</td>
        <td class="px-2.5 py-1.5 text-right tabular-nums">${totPcs}</td>
        <td class="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap ${cls}">${this.fmtM(totMtr)} m</td>
        <td class="px-2.5 py-1.5"></td>
      </tr>
    `;
  },

  /** Filter modal Design-to-Design transfers by Delivery Type ('ALL' | 'Inward' | 'Outward'). */
  setModalTransferFilter(dir) {
    this.modalTransferFilter = ['Inward', 'Outward'].includes(dir) ? dir : 'ALL';
    const filtered = this.modalTransferFilter === 'ALL'
      ? this.modalTransfers
      : this.modalTransfers.filter(r => r.deliveryType === this.modalTransferFilter);

    const tbody = document.getElementById('greigh-modal-transfers-tbody');
    if (tbody) tbody.innerHTML = this.renderModalTransferRows(filtered);
    const tfoot = document.getElementById('greigh-modal-transfers-tfoot');
    if (tfoot) tfoot.innerHTML = this.renderModalTransferFooter(filtered);

    document.querySelectorAll('[data-modal-trf-dir]').forEach(btn => {
      const k = btn.dataset.modalTrfDir;
      const act = k === this.modalTransferFilter;
      if (k === 'Inward') {
        btn.className = act
          ? 'px-2 py-0.5 rounded-md font-bold bg-emerald-700 text-white cursor-pointer'
          : 'px-2 py-0.5 rounded-md font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-pointer';
      } else if (k === 'Outward') {
        btn.className = act
          ? 'px-2 py-0.5 rounded-md font-bold bg-indigo-700 text-white cursor-pointer'
          : 'px-2 py-0.5 rounded-md font-semibold bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 cursor-pointer';
      } else {
        btn.className = act
          ? 'px-2 py-0.5 rounded-md font-bold bg-fuchsia-700 text-white cursor-pointer'
          : 'px-2 py-0.5 rounded-md font-semibold bg-white hover:bg-fuchsia-100 text-fuchsia-900 border border-fuchsia-200 cursor-pointer';
      }
    });
  },

  async openDesignModal(designNo) {
    if (!designNo) return;
    const modal = document.getElementById('greigh-detail-modal');
    const title = document.getElementById('greigh-modal-title');
    const sub = document.getElementById('greigh-modal-sub');
    const jLink = document.getElementById('greigh-modal-journey-link');
    const body = document.getElementById('greigh-modal-body');

    modal?.classList.remove('hidden');
    if (title) title.textContent = `${designNo} • Greigh Cloth Reports`;
    if (sub) sub.textContent = 'Loading...';
    if (body) body.innerHTML = '<div class="text-center py-10 text-slate-400">Loading Inward, Inspection & Outward DCs...</div>';

    try {
      const res = await fetch(`/api/greigh/design/${encodeURIComponent(designNo)}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'No records found');

      const d = json.data;
      const ord = d.order || {};
      const s = d.summary || {};
      const trfIn = (d.designTransfersIn || []).map(r => ({ ...r, deliveryType: r.deliveryType || 'Inward' }));
      const trfOut = (d.designTransfersOut || []).map(r => ({ ...r, deliveryType: r.deliveryType || 'Outward' }));
      const trfInMtr = trfIn.reduce((acc, r) => acc + (Number(r.mtr) || 0), 0);
      const trfOutMtr = trfOut.reduce((acc, r) => acc + (Number(r.mtr) || 0), 0);
      this.modalTransferFilter = 'ALL';
      this.modalTransfers = [...trfIn, ...trfOut];

      if (sub) {
        sub.textContent = `${ord.orderNo ? `#${ord.orderNo} • ` : ''}${ord.partyName || ''} • ${ord.fabricType || ''} (${this.fmtM(ord.orderMtrs)} m)`;
      }
      if (jLink) {
        const targetId = ord.orderNo > 0 ? ord.orderNo : designNo;
        jLink.href = `/order/${encodeURIComponent(targetId)}`;
        jLink.onclick = () => this.saveNavState();
        jLink.classList.toggle('hidden', !(ord.orderNo > 0));
      }

      if (body) {
        body.innerHTML = `
          <!-- Order & Merchandiser Info Strip -->
          <div class="rounded-xl border border-indigo-200 bg-indigo-50/50 px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
            <span><b class="text-indigo-700 uppercase text-[9.5px]">Merchandiser:</b> <b class="text-indigo-950">${this.esc(ord.merchandiser || '-')}</b></span>
            <span><b class="text-slate-500 uppercase text-[9.5px]">Order By:</b> <b class="text-slate-800">${this.esc(ord.orderTakenBy || '-')}</b></span>
            ${ord.poDate && ord.poDate !== '-' ? `<span><b class="text-slate-500 uppercase text-[9.5px]">PO Date:</b> <b class="text-slate-800">${this.esc(ord.poDate)}</b></span>` : ''}
            ${ord.targetDate && ord.targetDate !== '-' ? `<span><b class="text-amber-700 uppercase text-[9.5px]">Due Date:</b> <b class="text-amber-900">${this.esc(ord.targetDate)}</b></span>` : ''}
            ${ord.quality ? `<span class="truncate max-w-full"><b class="text-slate-500 uppercase text-[9.5px]">Quality:</b> <b class="text-slate-800">${this.esc(ord.quality)}</b></span>` : ''}
          </div>

          <!-- 6 Summary Tiles -->
          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <div class="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <div class="text-[10px] font-bold uppercase text-slate-500">Order Qty</div>
              <div class="text-sm font-black text-slate-900 tabular-nums">${this.fmtM(ord.orderMtrs)} m</div>
            </div>
            <div class="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
              <div class="text-[10px] font-bold uppercase text-emerald-700">Total Inward</div>
              <div class="text-sm font-black text-emerald-900 tabular-nums">${this.fmtM(s.totalInwardMtr)} m</div>
            </div>
            <div class="rounded-xl border border-cyan-200 bg-cyan-50/70 p-2.5">
              <div class="text-[10px] font-bold uppercase text-cyan-800">Checking OK</div>
              <div class="text-sm font-black text-cyan-900 tabular-nums">${this.fmtM(s.okMtr)} m</div>
            </div>
            <div class="rounded-xl border border-indigo-200 bg-indigo-50/70 p-2.5">
              <div class="text-[10px] font-bold uppercase text-indigo-700">Total Outward</div>
              <div class="text-sm font-black text-indigo-900 tabular-nums">${this.fmtM(s.totalOutwardMtr)} m</div>
            </div>
            <div class="rounded-xl border border-orange-200 bg-orange-50/70 p-2.5">
              <div class="text-[10px] font-bold uppercase text-orange-800">Grey Sales (GRA)</div>
              <div class="text-sm font-black text-orange-900 tabular-nums">${this.fmtM(s.greySalesMtr)} m</div>
            </div>
            <div class="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5">
              <div class="text-[10px] font-bold uppercase text-amber-800">Greigh Store Bal</div>
              <div class="text-sm font-black ${s.greighBalanceMtr > 0 ? 'text-amber-800' : 'text-emerald-800'} tabular-nums">${this.fmtM(s.greighBalanceMtr)} m</div>
            </div>
          </div>

          <!-- Source & Destination Breakdown -->
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div class="rounded-xl border border-emerald-200 bg-emerald-50/30 p-3">
              <div class="text-[10.5px] font-extrabold uppercase tracking-wider text-emerald-800 mb-2">Greigh Inward Sources (Where It Came From)</div>
              ${this.renderDestChips(d.inwardSources, 'inward')}
            </div>
            <div class="rounded-xl border border-indigo-200 bg-indigo-50/30 p-3">
              <div class="text-[10.5px] font-extrabold uppercase tracking-wider text-indigo-800 mb-2">Greigh Outward Destinations (Where It Went)</div>
              ${this.renderDestChips(d.outwardTargets, 'outward')}
            </div>
          </div>

          ${this.modalTransfers.length > 0 ? `
          <!-- Design-to-Design Cloth Transfers (From -> To) -->
          <div class="rounded-xl border border-fuchsia-200 overflow-hidden">
            <div class="px-3 py-2 bg-fuchsia-50 border-b border-fuchsia-200 flex flex-wrap items-center justify-between gap-2">
              <span class="font-bold text-fuchsia-950">
                Design-to-Design Cloth Transfers / PO Change (${this.modalTransfers.length}) — From Design No → To Design No
              </span>
              <div class="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                <button type="button" data-modal-trf-dir="ALL" onclick="GreighSection.setModalTransferFilter('ALL')"
                  class="px-2 py-0.5 rounded-md font-bold bg-fuchsia-700 text-white cursor-pointer">
                  All (${this.modalTransfers.length})
                </button>
                <button type="button" data-modal-trf-dir="Inward" onclick="GreighSection.setModalTransferFilter('Inward')"
                  class="px-2 py-0.5 rounded-md font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-pointer">
                  ↙ Inward (${trfIn.length} • ${this.fmtM(trfInMtr)} m)
                </button>
                <button type="button" data-modal-trf-dir="Outward" onclick="GreighSection.setModalTransferFilter('Outward')"
                  class="px-2 py-0.5 rounded-md font-semibold bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 cursor-pointer">
                  ↗ Outward (${trfOut.length} • ${this.fmtM(trfOutMtr)} m)
                </button>
              </div>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[11px]">
                <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th class="px-2.5 py-1.5">DC #</th>
                    <th class="px-2.5 py-1.5">Date</th>
                    <th class="px-2.5 py-1.5">Delivery Type</th>
                    <th class="px-2.5 py-1.5">Type / Process</th>
                    <th class="px-2.5 py-1.5">From Design No</th>
                    <th class="px-1 py-1.5 text-center">→</th>
                    <th class="px-2.5 py-1.5">To Design No</th>
                    <th class="px-2.5 py-1.5">Mill / Party</th>
                    <th class="px-2.5 py-1.5">Lot #</th>
                    <th class="px-2.5 py-1.5 text-right">Pcs</th>
                    <th class="px-2.5 py-1.5 text-right">Mtr</th>
                    <th class="px-2.5 py-1.5">Remarks</th>
                  </tr>
                </thead>
                <tbody id="greigh-modal-transfers-tbody" class="divide-y divide-slate-100">
                  ${this.renderModalTransferRows(this.modalTransfers)}
                </tbody>
                <tfoot id="greigh-modal-transfers-tfoot">
                  ${this.renderModalTransferFooter(this.modalTransfers)}
                </tfoot>
              </table>
            </div>
          </div>
          ` : ''}

          <!-- 1. Greigh Inward DCs -->
          <div class="rounded-xl border border-emerald-200 overflow-hidden">
            <div class="px-3 py-2 bg-emerald-50 border-b border-emerald-200 font-bold text-emerald-900">
              1. Greigh Fabric Inward DCs (${(d.inwardDcs || []).length}) — Cloth Reports
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[11px]">
                <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th class="px-2.5 py-1.5">Ref #</th>
                    <th class="px-2.5 py-1.5">Inw Date</th>
                    <th class="px-2.5 py-1.5">Type</th>
                    <th class="px-2.5 py-1.5">Party DC#</th>
                    <th class="px-2.5 py-1.5">Weaver / Party</th>
                    <th class="px-2.5 py-1.5">Lot #</th>
                    <th class="px-2.5 py-1.5">Spec</th>
                    <th class="px-2.5 py-1.5 text-right">Pcs</th>
                    <th class="px-2.5 py-1.5 text-right">Inw Mtr</th>
                    <th class="px-2.5 py-1.5 text-right">Rate</th>
                    <th class="px-2.5 py-1.5">Remarks</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${(d.inwardDcs || []).length === 0
                    ? '<tr><td colspan="11" class="px-3 py-4 text-center text-slate-400">No Inward DCs recorded.</td></tr>'
                    : d.inwardDcs.map(r => `
                      <tr class="hover:bg-slate-50">
                        <td class="px-2.5 py-1.5 font-bold">#${this.esc(r.refno)}</td>
                        <td class="px-2.5 py-1.5 whitespace-nowrap">${this.esc(r.inwDate)}</td>
                        <td class="px-2.5 py-1.5">${this.esc(r.inwLabel || r.inwType)}${r.fromDesign ? ` <span class="text-fuchsia-700 font-bold">(← ${this.esc(r.fromDesign)})</span>` : ''}</td>
                        <td class="px-2.5 py-1.5">${this.esc(r.partyDcNo || '-')}</td>
                        <td class="px-2.5 py-1.5 font-medium">${this.esc(r.partyName || '-')}</td>
                        <td class="px-2.5 py-1.5">${this.esc(r.lotNo || '-')}</td>
                        <td class="px-2.5 py-1.5 text-slate-500">${r.reed || '-'}/${r.pick || '-'}/${r.width || '-'}"</td>
                        <td class="px-2.5 py-1.5 text-right tabular-nums">${r.pcs}</td>
                        <td class="px-2.5 py-1.5 text-right font-bold text-emerald-800 tabular-nums">${this.fmtM(r.inwMtr)} m</td>
                        <td class="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap">${this.renderInwRate(r)}</td>
                        <td class="px-2.5 py-1.5 text-slate-500 max-w-[160px] truncate" title="${this.esc(r.remarks)}">${this.esc(r.remarks || '-')}</td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <!-- 2. Grey Checking Lots -->
          <div class="rounded-xl border border-cyan-200 overflow-hidden">
            <div class="px-3 py-2 bg-cyan-50 border-b border-cyan-200 font-bold text-cyan-900">
              2. Grey Checking / Inspection Lots (${(d.inspectionLots || []).length})
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[11px]">
                <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th class="px-2.5 py-1.5">Date</th>
                    <th class="px-2.5 py-1.5">Lot #</th>
                    <th class="px-2.5 py-1.5 text-right">Inw Mtr</th>
                    <th class="px-2.5 py-1.5 text-right">Checked</th>
                    <th class="px-2.5 py-1.5 text-right">OK Mtr</th>
                    <th class="px-2.5 py-1.5 text-right">Bit Mtr</th>
                    <th class="px-2.5 py-1.5 text-right">Return</th>
                    <th class="px-2.5 py-1.5 text-right">Sh/Ex</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${(d.inspectionLots || []).length === 0
                    ? '<tr><td colspan="8" class="px-3 py-4 text-center text-slate-400">No Grey Inspection lots recorded.</td></tr>'
                    : d.inspectionLots.map(r => `
                      <tr class="hover:bg-slate-50">
                        <td class="px-2.5 py-1.5 whitespace-nowrap">${this.esc(r.inwDate)}</td>
                        <td class="px-2.5 py-1.5 font-bold">${this.esc(r.lotNo || '-')}</td>
                        <td class="px-2.5 py-1.5 text-right tabular-nums">${this.fmtM(r.inspMtr)}</td>
                        <td class="px-2.5 py-1.5 text-right tabular-nums">${this.fmtM(r.checkedMtr)}</td>
                        <td class="px-2.5 py-1.5 text-right font-bold text-cyan-800 tabular-nums">${this.fmtM(r.okMtr)}</td>
                        <td class="px-2.5 py-1.5 text-right text-amber-700 tabular-nums">${this.fmtM(r.bitMtr)}</td>
                        <td class="px-2.5 py-1.5 text-right text-rose-700 tabular-nums">${this.fmtM(r.rtnMtr)}</td>
                        <td class="px-2.5 py-1.5 text-right tabular-nums">${this.fmtM(r.shExMtr)}</td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <!-- 3. Greigh Outward DCs -->
          <div class="rounded-xl border border-indigo-200 overflow-hidden">
            <div class="px-3 py-2 bg-indigo-50 border-b border-indigo-200 font-bold text-indigo-900">
              3. Greigh Fabric Outward DCs (${(d.outwardDcs || []).length}) — Processing Mill / Transfers / Returns
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[11px]">
                <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th class="px-2.5 py-1.5">DC #</th>
                    <th class="px-2.5 py-1.5">Out Date</th>
                    <th class="px-2.5 py-1.5">DC Type</th>
                    <th class="px-2.5 py-1.5">Process Type</th>
                    <th class="px-2.5 py-1.5">Processing Mill / Party</th>
                    <th class="px-2.5 py-1.5">Lot #</th>
                    <th class="px-2.5 py-1.5 text-right">Pcs</th>
                    <th class="px-2.5 py-1.5 text-right">Out Mtr</th>
                    <th class="px-2.5 py-1.5">Vehicle / Remarks</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${(d.outwardDcs || []).length === 0
                    ? '<tr><td colspan="9" class="px-3 py-4 text-center text-slate-400">No Outward DCs recorded.</td></tr>'
                    : d.outwardDcs.map(r => `
                      <tr class="hover:bg-slate-50">
                        <td class="px-2.5 py-1.5 font-bold whitespace-nowrap">${this.esc(r.dcNoFull || r.dcNo)}</td>
                        <td class="px-2.5 py-1.5 whitespace-nowrap">${this.esc(r.outDate)}</td>
                        <td class="px-2.5 py-1.5">${this.esc(r.dcType || '-')}${r.fromDesign ? ` <span class="text-fuchsia-700 font-bold">(← ${this.esc(r.fromDesign)})</span>` : ''}</td>
                        <td class="px-2.5 py-1.5 font-bold text-indigo-700">${this.esc(r.processType || '-')}</td>
                        <td class="px-2.5 py-1.5 font-medium">${this.esc(r.partyName || '-')}</td>
                        <td class="px-2.5 py-1.5">${this.esc(r.lotNo || '-')}</td>
                        <td class="px-2.5 py-1.5 text-right tabular-nums">${r.pcs}</td>
                        <td class="px-2.5 py-1.5 text-right font-bold text-indigo-800 tabular-nums">${this.fmtM(r.outMtr)} m</td>
                        <td class="px-2.5 py-1.5 text-slate-500 max-w-[170px] truncate">${this.esc([r.vehicleNo, r.remarks].filter(Boolean).join(' • ') || '-')}</td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          ${(d.greySalesDcs || []).length > 0 ? `
          <!-- 4. Direct Grey Sales (GRA) -->
          <div class="rounded-xl border border-orange-200 overflow-hidden">
            <div class="px-3 py-2 bg-orange-50 border-b border-orange-200 font-bold text-orange-900">
              4. Direct Grey Cloth Sales / GRA (${d.greySalesDcs.length})
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[11px]">
                <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th class="px-2.5 py-1.5">GRA #</th>
                    <th class="px-2.5 py-1.5">Date</th>
                    <th class="px-2.5 py-1.5">Buyer Party</th>
                    <th class="px-2.5 py-1.5">Bale #</th>
                    <th class="px-2.5 py-1.5 text-right">Bales</th>
                    <th class="px-2.5 py-1.5 text-right">Mtr</th>
                    <th class="px-2.5 py-1.5 text-right">Rate</th>
                    <th class="px-2.5 py-1.5">Remarks</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${d.greySalesDcs.map(r => `
                    <tr class="hover:bg-slate-50">
                      <td class="px-2.5 py-1.5 font-bold">GRA-${this.esc(r.graNo)}</td>
                      <td class="px-2.5 py-1.5 whitespace-nowrap">${this.esc(r.graDate)}</td>
                      <td class="px-2.5 py-1.5 font-medium">${this.esc(r.partyName || '-')}</td>
                      <td class="px-2.5 py-1.5">${this.esc(r.baleNo || '-')}</td>
                      <td class="px-2.5 py-1.5 text-right tabular-nums">${r.bales}</td>
                      <td class="px-2.5 py-1.5 text-right font-bold text-orange-800 tabular-nums">${this.fmtM(r.mtr)} m</td>
                      <td class="px-2.5 py-1.5 text-right tabular-nums">${r.rate}</td>
                      <td class="px-2.5 py-1.5 text-slate-500">${this.esc(r.remarks || '-')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
          ` : ''}
        `;
      }
    } catch (err) {
      if (body) body.innerHTML = `<div class="text-center py-10 text-rose-600 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  closeDetailModal() {
    document.getElementById('greigh-detail-modal')?.classList.add('hidden');
  },

  exportCsv() {
    const ce = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const dateTag = new Date().toISOString().slice(0, 10);
    let headers = [];
    let dataRows = [];
    let filename = `greigh_${this.viewTab}_${dateTag}.csv`;

    if (this.viewTab === 'inward') {
      if (!this.registerRows?.length) {
        alert('No Greigh Inward rows to export for the current filters.');
        return;
      }
      filename = `greigh_inward_${dateTag}.csv`;
      headers = ['RefNo', 'InwardDate', 'PartyDCNo', 'PartyDCDate', 'InwType', 'DesignNo', 'FromDesign', 'PartyName', 'VOrder', 'LotNo', 'FabricName', 'Reed', 'Pick', 'Width', 'Pcs', 'OrderMtr', 'InwardMtr', 'Rate', 'RateSource', 'Remarks', 'UserName'];
      dataRows = this.registerRows.map(r => [
        r.refno, r.inwDate, r.partyDcNo, r.partyDcDate, r.inwLabel || r.inwType, r.designNo, r.fromDesign || '',
        r.partyName, r.vOrder, r.lotNo, r.fabricName, r.reed, r.pick, r.width, r.pcs, r.ordMtr, r.inwMtr,
        r.inwType === 'Purchase' ? (r.rate || '') : '', r.inwType === 'Purchase' ? (r.rateSource || '') : '', r.remarks || '', r.userName || ''
      ]);
    } else if (this.viewTab === 'outward') {
      if (!this.registerRows?.length) {
        alert('No Greigh Outward rows to export for the current filters.');
        return;
      }
      filename = `greigh_outward_${dateTag}.csv`;
      headers = ['DCNo', 'OutwardDate', 'DCType', 'ProcessType', 'DesignNo', 'FromDesign', 'PartyName', 'VOrder', 'LotNo', 'FabricName', 'Width', 'Pcs', 'OutwardMtr', 'VehicleNo', 'Transporter', 'Remarks', 'UserName'];
      dataRows = this.registerRows.map(r => [
        r.dcNoFull || r.dcNo, r.outDate, r.dcType, r.processType && r.processType !== '-' ? r.processType : '',
        r.designNo, r.fromDesign || '', r.partyName, r.vOrder, r.lotNo, r.fabricName, r.width, r.pcs, r.outMtr,
        r.vehicleNo || '', r.transporter || '', r.remarks || '', r.userName || ''
      ]);
    } else if (this.viewTab === 'transfers') {
      const annotated = (this.transferRows || []).map(r => ({ ...r, _dir: this.classifyTransferDirection(r) }));
      const vis = this.trfDeliveryDir === 'ALL' ? annotated : annotated.filter(r => r._dir === this.trfDeliveryDir);
      if (!vis.length) {
        alert('No Greigh Design Transfer rows to export for the current filters.');
        return;
      }
      filename = `greigh_transfers_${dateTag}.csv`;
      headers = ['DCNo', 'TransferDate', 'DeliveryType', 'TransferType', 'ProcessType', 'FromDesign', 'ToDesign', 'PartyName', 'LotNo', 'FabricName', 'Pcs', 'TransferredMtr', 'Remarks', 'UserName'];
      dataRows = vis.map(r => [
        r.dcNoFull || r.dcNo, r.trfDate, r._dir, r.dcType, r.processType && r.processType !== '-' ? r.processType : '',
        r.fromDesign, r.toDesign, r.partyName, r.lotNo, r.fabricName, r.pcs, r.mtr, r.remarks || '', r.userName || ''
      ]);
    } else {
      if (!this.orders?.length) {
        alert('No Greigh design rows to export for the current filters.');
        return;
      }
      filename = `greigh_design_summary_${dateTag}.csv`;
      headers = ['DesignNo', 'OrderNo', 'Buyer', 'Merchandiser', 'FabricType', 'OrderMtr', 'PODate', 'DueDate', 'InwardDCs', 'InwardPcs', 'TotalInwardMtr', 'CheckedMtr', 'OkMtr', 'BitMtr', 'InspRtnMtr', 'OutwardDCs', 'TotalOutwardMtr', 'StoreBalanceMtr', 'FlowStage', 'LastInwardDate', 'LastOutwardDate'];
      dataRows = this.orders.map(o => [
        o.designNo, o.orderNo || '', o.partyName, o.merchandiser || '', o.fabricType, o.orderMtrs, o.poDate || '', o.targetDate || '',
        o.inwDcCount, o.inwPcsCount, o.totalInwardMtr, o.checkedMtr, o.okMtr, o.bitMtr, o.inspRtnMtr,
        o.outDcCount, o.totalOutwardMtr, o.greighBalanceMtr, o.flowLabel || o.flowStage, o.lastInwardDate || '', o.lastOutwardDate || ''
      ]);
    }

    const lines = [headers.map(ce).join(','), ...dataRows.map(row => row.map(ce).join(','))];
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  renderInwRate(r) {
    if (String(r?.inwType || '').toLowerCase() !== 'purchase') return '<span class="text-slate-300">—</span>';
    const rate = Number(r?.rate) || 0;
    if (rate <= 0) return '<span class="text-slate-400 text-[10px]">N/A</span>';
    const srcBadge = r.rateSource === 'PO'
      ? ` <span class="ml-0.5 px-1 py-0.2 rounded text-[9px] font-bold bg-amber-50 text-amber-800 border border-amber-200">PO</span>`
      : '';
    return `<span class="font-bold text-sky-900">₹${rate.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</span>${srcBadge}`;
  },

  fmtM(v) {
    const n = Number(v) || 0;
    return n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  },

  esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  escAttr(str) {
    return String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/"/g, '&quot;');
  }
};

document.addEventListener('DOMContentLoaded', () => {
  GreighSection.init();
});
