/**
 * Application Core for Textile On-Time Delivery Dashboard
 */

const App = {
  // Current Filter State
  filters: {
    orderNo: 'All',
    merchandiser: 'All',
    orderTakenBy: 'All',
    partyName: 'All',
    designNo: 'All',
    fabricType: 'All',
    orderCategory: 'ALL', // 'ALL' | 'MTM' | 'DEPL'
    orderSize: 'ALL',     // 'ALL' | 'BULK' (>500m) | 'SAMPLE1' (0-100m) | 'SAMPLE2' (101-500m)
    dateType: 'both',     // 'both' (PO & Dispatch) | 'po' | 'dispatch' | 'target'
    fromDate: '',
    toDate: ''
  },

  // Cached Filter Options
  options: {
    merchandisers: [],
    orderTakenBy: [],
    parties: [],
    fabricTypes: [],
    minDate: '',
    maxDate: ''
  },

  // Active Data Payload
  dashboardData: null,
  currentOrdersList: [],

  // Current Status Filter from Top KPI cards ('ALL', 'EARLY', 'ON TIME', 'DELAYED', 'PENDING', 'ON_TIME_OR_EARLY')
  currentStatusFilter: 'ALL',

  // Pagination State for Master Orders Table
  ordersPagination: {
    page: 1,
    limit: 100,
    total: 0,
    totalPages: 1,
    search: '',
    sortBy: 'orderNo',
    sortDir: 'desc'
  },

  // UI State
  isLoading: false,
  _fetchSeq: 0,
  pieMode: 'taker', // 'taker' | 'size' | 'split'
  pendingStageFilter: 'ALL',
  collapsedPendingStages: {},
  calendarState: {
    year: new Date().getFullYear(),
    month: new Date().getMonth(), // 0-11
    selectedDate: (() => {
      const n = new Date();
      const p = x => String(x).padStart(2, '0');
      return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
    })(),
    viewMode: 'grid', // 'grid' | 'embed'
    gcalData: null
  },

  /**
   * Initialize Application — progressive non-blocking parallel loading
   */
  async init() {
    this.bindEvents();
    if (!this.restoreDashboardState()) {
      this.setDefaultDates('month'); // Default to current month
    }

    // Paint cached filter options immediately (0ms) while refreshing silently in background
    this.applyCachedFilterOptions();
    try {
      localStorage.removeItem('otd_dash_cache_v1');
    } catch {}

    // Fetch filter dropdowns, progressive dashboard endpoints & Google Calendar IN PARALLEL
    await Promise.all([
      this.loadFilterOptions(),
      this.fetchDashboardData(),
      this.fetchCalendarEvents(false)
    ]);
  },

  applyCachedFilterOptions() {
    try {
      const raw = localStorage.getItem('otd_filters_cache_v1');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed?.data && (Date.now() - (parsed.ts || 0) <= 30 * 60 * 1000)) {
        this.applyFilterOptions(parsed.data);
      }
    } catch {}
  },

  applyFilterOptions(data) {
    if (!data) return;
    this.options = data;
    const prevVals = {
      merch: this.filters.merchandiser && this.filters.merchandiser !== 'All' ? this.filters.merchandiser : (document.getElementById('filter-merchandiser')?.value || 'All'),
      taker: this.filters.orderTakenBy && this.filters.orderTakenBy !== 'All' ? this.filters.orderTakenBy : (document.getElementById('filter-order-taken-by')?.value || 'All'),
      party: this.filters.partyName && this.filters.partyName !== 'All' ? this.filters.partyName : (document.getElementById('filter-party')?.value || 'All'),
      fabric: this.filters.fabricType && this.filters.fabricType !== 'All' ? this.filters.fabricType : (document.getElementById('filter-fabric')?.value || 'All')
    };

    this.populateDropdown('filter-merchandiser', this.options.merchandisers || [], 'All Merchandisers');
    this.populateDropdown('filter-order-taken-by', this.options.orderTakenBy || [], 'All Order Takers');
    this.populateDropdown('filter-party', this.options.parties || [], 'All Parties');
    this.populateDropdown('filter-fabric', this.options.fabricTypes || [], 'All Fabric Types');

    const restoreSel = (id, v) => { const el = document.getElementById(id); if (el && v) el.value = v; };
    restoreSel('filter-merchandiser', prevVals.merch);
    restoreSel('filter-order-taken-by', prevVals.taker);
    restoreSel('filter-party', prevVals.party);
    restoreSel('filter-fabric', prevVals.fabric);

    if (this.options.categoryCounts) {
      const allEl = document.getElementById('cat-count-all');
      const mtmEl = document.getElementById('cat-count-mtm');
      const deplEl = document.getElementById('cat-count-depl');
      if (allEl && this.options.categoryCounts.all !== undefined) {
        allEl.textContent = `(${Number(this.options.categoryCounts.all).toLocaleString()})`;
      }
      if (mtmEl && this.options.categoryCounts.mtm !== undefined) {
        mtmEl.textContent = `(${Number(this.options.categoryCounts.mtm).toLocaleString()})`;
      }
      if (deplEl && this.options.categoryCounts.depl !== undefined) {
        deplEl.textContent = `(${Number(this.options.categoryCounts.depl).toLocaleString()})`;
      }
    }
  },

  /**
   * Save current filter & pagination state before navigating to /order.html
   */
  saveDashboardState() {
    try {
      const navIds = (this.currentOrdersList || []).map(o => o.designNo || String(o.orderNo));
      sessionStorage.setItem('otd_orders_nav_list', JSON.stringify(navIds));
      sessionStorage.setItem('otd_dashboard_state', JSON.stringify({
        filters: this.filters,
        pieMode: this.pieMode,
        currentStatusFilter: this.currentStatusFilter,
        ordersPagination: this.ordersPagination
      }));
      if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
    } catch {}
  },

  /**
   * Restore shared static filters across pages
   */
  restoreDashboardState() {
    try {
      let restored = false;
      if (typeof SharedFilters !== 'undefined' && localStorage.getItem(SharedFilters.KEY)) {
        Object.assign(this.filters, SharedFilters.load());
        restored = true;
      }

      const raw = sessionStorage.getItem('otd_dashboard_state');
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved.filters && !restored) {
          Object.assign(this.filters, saved.filters);
          restored = true;
        }
        if (saved.currentStatusFilter) this.currentStatusFilter = saved.currentStatusFilter;
        if (saved.ordersPagination) Object.assign(this.ordersPagination, saved.ordersPagination);
        if (saved.pieMode) this.pieMode = saved.pieMode;
      }
      sessionStorage.removeItem('otd_restore_flag');
      if (!restored) return false;

      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
      setVal('filter-order-no', this.filters.orderNo === 'All' ? '' : this.filters.orderNo);
      setVal('filter-merchandiser', this.filters.merchandiser || 'All');
      setVal('filter-order-taken-by', this.filters.orderTakenBy || 'All');
      setVal('filter-party', this.filters.partyName || 'All');
      setVal('filter-fabric', this.filters.fabricType || 'All');
      setVal('filter-design', this.filters.designNo === 'All' ? '' : this.filters.designNo);
      setVal('filter-from-date', this.filters.fromDate || '');
      setVal('filter-to-date', this.filters.toDate || '');
      setVal('filter-date-type', this.filters.dateType || 'both');
      this.updateOrderSizeButtons();
      this.updatePieModeButtons();

      const cat = this.filters.orderCategory || 'ALL';
      const catButtons = [
        { id: 'cat-btn-all', cat: 'ALL', activeBg: 'bg-white text-indigo-700 shadow-xs' },
        { id: 'cat-btn-mtm', cat: 'MTM', activeBg: 'bg-purple-600 text-white shadow-xs' },
        { id: 'cat-btn-depl', cat: 'DEPL', activeBg: 'bg-teal-600 text-white shadow-xs' }
      ];
      catButtons.forEach(b => {
        const el = document.getElementById(b.id);
        if (!el) return;
        el.className = (b.cat === cat)
          ? `cat-pill active dd-item font-bold ${b.activeBg}`
          : 'cat-pill dd-item';
      });

      this.syncDatePresetUI();
      if (window.HeaderNav) window.HeaderNav.refreshAll();

      return true;
    } catch {
      return false;
    }
  },

  syncDatePresetUI() {
    const today = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const toStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const monthStart = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`;
    const yearStart = `${today.getFullYear()}-01-01`;

    let activePreset = '';
    if (!this.filters.fromDate && !this.filters.toDate) activePreset = 'all';
    else if (this.filters.fromDate === toStr && this.filters.toDate === toStr) activePreset = 'today';
    else if (this.filters.fromDate === monthStart && this.filters.toDate === toStr) activePreset = 'month';
    else if (this.filters.fromDate === yearStart && this.filters.toDate === toStr) activePreset = 'year';

    document.querySelectorAll('[data-date-preset]').forEach(b => {
      b.classList.remove('bg-indigo-600', 'text-white', 'font-semibold');
      if (activePreset && b.getAttribute('data-date-preset') === activePreset) {
        b.classList.add('bg-indigo-600', 'text-white', 'font-semibold');
      }
    });
  },

  /**
   * Bind DOM Event Listeners
   */
  bindEvents() {
    // Quick Date Presets
    document.querySelectorAll('[data-date-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const preset = btn.getAttribute('data-date-preset');
        this.setDefaultDates(preset);
        this.syncDatePresetUI();
        this.fetchDashboardData();
      });
    });

    // Date Type selector immediate reload
    const dateTypeSel = document.getElementById('filter-date-type');
    if (dateTypeSel) {
      dateTypeSel.addEventListener('change', (e) => {
        this.filters.dateType = e.target.value || 'both';
        this.ordersPagination.page = 1;
        this.fetchDashboardData();
      });
    }

    // Apply Filter Button
    const applyBtn = document.getElementById('btn-apply-filters');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => {
        this.readFiltersFromUI();
        this.fetchDashboardData();
      });
    }

    // Reset Filter Button
    const resetBtn = document.getElementById('btn-reset-filters');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.resetFilters();
      });
    }

    // Order No Search Input Event with debounce & Enter
    const orderNoInput = document.getElementById('filter-order-no');
    if (orderNoInput) {
      let timeout = null;
      orderNoInput.addEventListener('input', (e) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          this.filters.orderNo = e.target.value.trim() || 'All';
          this.ordersPagination.page = 1;
          this.fetchDashboardData();
        }, 400);
      });
      orderNoInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          clearTimeout(timeout);
          this.filters.orderNo = e.target.value.trim() || 'All';
          this.ordersPagination.page = 1;
          this.fetchDashboardData();
        }
      });
    }

    // Design Search Input Event with debounce, Enter & live substring autocomplete
    const designInput = document.getElementById('filter-design');
    if (designInput) {
      let timeout = null;
      let suggestTimer = null;
      designInput.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        clearTimeout(timeout);
        clearTimeout(suggestTimer);
        const lastToken = val.split(/[\s,;]+/).pop() || '';
        if (lastToken.length >= 2) {
          suggestTimer = setTimeout(() => this.fetchDesignSuggestions(lastToken), 200);
        }
        timeout = setTimeout(() => {
          this.filters.designNo = val || 'All';
          this.ordersPagination.page = 1;
          this.fetchDashboardData();
        }, 450);
      });
      designInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          clearTimeout(timeout);
          this.filters.designNo = e.target.value.trim() || 'All';
          this.ordersPagination.page = 1;
          this.fetchDashboardData();
        }
      });
    }

    // Search in Orders Table with debounce
    const tableSearch = document.getElementById('table-search');
    if (tableSearch) {
      let searchTimeout = null;
      tableSearch.addEventListener('input', (e) => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => {
          this.ordersPagination.search = e.target.value.trim();
          this.ordersPagination.page = 1;
          this.fetchOrders();
        }, 300);
      });
    }

    window.addEventListener('scroll', () => {
      const topBtn = document.getElementById('dash-scroll-top');
      if (topBtn) topBtn.classList.toggle('hidden', window.scrollY < 350);
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        (document.getElementById('filter-design') || document.getElementById('filter-order-no'))?.focus();
      }
    });
  },

  /**
   * Set Date Range based on Presets
   */
  setDefaultDates(preset) {
    const today = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const toStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    let fromStr = toStr;

    if (preset === 'today') {
      fromStr = toStr;
    } else if (preset === 'month') {
      fromStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`;
    } else if (preset === 'year') {
      fromStr = `${today.getFullYear()}-01-01`;
    } else if (preset === 'all') {
      fromStr = '';
    }

    if (preset === 'all') {
      this.filters.fromDate = '';
      this.filters.toDate = '';
      const fromInput = document.getElementById('filter-from-date');
      const toInput = document.getElementById('filter-to-date');
      if (fromInput) fromInput.value = '';
      if (toInput) toInput.value = '';
    } else {
      this.filters.fromDate = fromStr;
      this.filters.toDate = toStr;
      const fromInput = document.getElementById('filter-from-date');
      const toInput = document.getElementById('filter-to-date');
      if (fromInput) fromInput.value = fromStr;
      if (toInput) toInput.value = toStr;
    }
  },

  /**
   * Load Filter Dropdown Options from Server
   */
  async loadFilterOptions() {
    try {
      const res = await fetch('/api/filters');
      const json = await res.json();
      if (json.success && json.data) {
        this.applyFilterOptions(json.data);
        try {
          localStorage.setItem('otd_filters_cache_v1', JSON.stringify({ ts: Date.now(), data: json.data }));
        } catch {}
      }
    } catch (err) {
      console.error('Failed to load filter options:', err);
    }
  },

  /**
   * Switch Order Category between ALL, MTM, and DEPL
   */
  setOrderCategory(cat) {
    const category = (cat || 'ALL').toUpperCase();
    if (this.filters.orderCategory === category) return;
    this.filters.orderCategory = category;

    // Update Category Switcher UI Buttons
    const buttons = [
      { id: 'cat-btn-all', cat: 'ALL', activeBg: 'bg-white text-indigo-700 shadow-xs' },
      { id: 'cat-btn-mtm', cat: 'MTM', activeBg: 'bg-purple-600 text-white shadow-xs' },
      { id: 'cat-btn-depl', cat: 'DEPL', activeBg: 'bg-teal-600 text-white shadow-xs' }
    ];

    buttons.forEach(b => {
      const el = document.getElementById(b.id);
      if (!el) return;
      if (category === b.cat) {
        el.className = `cat-pill active dd-item font-bold ${b.activeBg}`;
      } else {
        el.className = 'cat-pill dd-item';
      }
    });

    this.ordersPagination.page = 1;
    this.fetchDashboardData();
  },

  setOrderSize(size) {
    const next = (size || 'ALL').toUpperCase();
    if (this.filters.orderSize === next) return;
    this.filters.orderSize = next;
    this.updateOrderSizeButtons();
    this.ordersPagination.page = 1;
    this.fetchDashboardData();
  },

  toggleOrderSize(size) {
    const target = (size || 'ALL').toUpperCase();
    this.setOrderSize(this.filters.orderSize === target ? 'ALL' : target);
  },

  updateOrderSizeButtons() {
    const cur = (this.filters.orderSize || 'ALL').toUpperCase();
    const btns = [
      { id: 'size-btn-all', val: 'ALL', active: 'bg-white text-indigo-700 shadow-xs font-bold' },
      { id: 'size-btn-bulk', val: 'BULK', active: 'bg-indigo-600 text-white shadow-xs font-bold' },
      { id: 'size-btn-sample1', val: 'SAMPLE1', active: 'bg-amber-500 text-white shadow-xs font-bold' },
      { id: 'size-btn-sample2', val: 'SAMPLE2', active: 'bg-emerald-600 text-white shadow-xs font-bold' }
    ];
    btns.forEach(b => {
      const el = document.getElementById(b.id);
      if (!el) return;
      el.className = cur === b.val
        ? `dd-item font-bold ${b.active}`
        : 'dd-item';
    });
  },

  setPieMode(mode) {
    this.pieMode = mode || 'taker';
    this.updatePieModeButtons();
    this.renderOrderTakenByPieCard();
  },

  updatePieModeButtons() {
    const cur = this.pieMode || 'taker';
    const btns = [
      { id: 'pie-mode-taker', val: 'taker' },
      { id: 'pie-mode-size', val: 'size' },
      { id: 'pie-mode-split', val: 'split' }
    ];
    btns.forEach(b => {
      const el = document.getElementById(b.id);
      if (!el) return;
      el.className = cur === b.val
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-white text-indigo-700 shadow-2xs cursor-pointer transition-all'
        : 'px-2 py-0.5 rounded text-[10px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer transition-all';
    });
  },

  renderOrderTakenByPieCard() {
    if (!this.dashboardData) return;
    Charts.renderOrderTakenByPie(
      'chart-order-taken-by',
      this.dashboardData.orderTakenByDistribution,
      this.dashboardData.orderSizeDistribution,
      this.pieMode || 'taker'
    );

    const sDist = this.dashboardData.orderSizeDistribution || {
      bulkCount: 0, sample1Count: 0, sample2Count: 0,
      bulkPct: 0, sample1Pct: 0, sample2Pct: 0
    };
    const bulkPill = document.getElementById('pie-pill-bulk');
    const sample1Pill = document.getElementById('pie-pill-sample1');
    const sample2Pill = document.getElementById('pie-pill-sample2');
    const activeSize = (this.filters.orderSize || 'ALL').toUpperCase();

    if (bulkPill) {
      bulkPill.innerHTML = `Bulk (&gt;500m): ${(sDist.bulkCount || 0).toLocaleString()} (${sDist.bulkPct || 0}%)`;
      bulkPill.className = activeSize === 'BULK'
        ? 'px-2 py-0.5 rounded-md bg-indigo-600 text-white font-bold border border-indigo-700 cursor-pointer transition-colors shadow-2xs'
        : 'px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-bold border border-indigo-200/80 cursor-pointer transition-colors';
    }
    if (sample1Pill) {
      sample1Pill.innerHTML = `Sample 1 (0-100m): ${(sDist.sample1Count || 0).toLocaleString()} (${sDist.sample1Pct || 0}%)`;
      sample1Pill.className = activeSize === 'SAMPLE1'
        ? 'px-2 py-0.5 rounded-md bg-amber-500 text-white font-bold border border-amber-600 cursor-pointer transition-colors shadow-2xs'
        : 'px-2 py-0.5 rounded-md bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold border border-amber-200/80 cursor-pointer transition-colors';
    }
    if (sample2Pill) {
      sample2Pill.innerHTML = `Sample 2 (101-500m): ${(sDist.sample2Count || 0).toLocaleString()} (${sDist.sample2Pct || 0}%)`;
      sample2Pill.className = activeSize === 'SAMPLE2'
        ? 'px-2 py-0.5 rounded-md bg-emerald-600 text-white font-bold border border-emerald-700 cursor-pointer transition-colors shadow-2xs'
        : 'px-2 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold border border-emerald-200/80 cursor-pointer transition-colors';
    }
  },

  /**
   * Populate Select Element
   */
  populateDropdown(id, items, defaultLabel) {
    const select = document.getElementById(id);
    if (!select) return;

    select.innerHTML = `<option value="All">${defaultLabel}</option>`;
    items.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item;
      opt.textContent = item;
      select.appendChild(opt);
    });
  },

  /**
   * Read Current Filters from Form
   */
  readFiltersFromUI() {
    this.filters.orderNo = document.getElementById('filter-order-no')?.value.trim() || 'All';
    this.filters.merchandiser = document.getElementById('filter-merchandiser')?.value || 'All';
    this.filters.orderTakenBy = document.getElementById('filter-order-taken-by')?.value || 'All';
    this.filters.partyName = document.getElementById('filter-party')?.value || 'All';
    this.filters.fabricType = document.getElementById('filter-fabric')?.value || 'All';
    this.filters.fromDate = document.getElementById('filter-from-date')?.value || '';
    this.filters.toDate = document.getElementById('filter-to-date')?.value || '';
    this.filters.dateType = document.getElementById('filter-date-type')?.value || 'both';
    this.filters.designNo = document.getElementById('filter-design')?.value.trim() || 'All';
  },

  /**
   * Reset Filters to Default
   */
  resetFilters() {
    this.filters.orderNo = 'All';
    this.filters.merchandiser = 'All';
    this.filters.orderTakenBy = 'All';
    this.filters.partyName = 'All';
    this.filters.fabricType = 'All';
    this.filters.designNo = 'All';
    this.filters.orderCategory = 'ALL';
    this.filters.orderSize = 'ALL';
    this.filters.dateType = 'both';

    const orderNoInput = document.getElementById('filter-order-no');
    if (orderNoInput) orderNoInput.value = '';
    document.getElementById('filter-merchandiser').value = 'All';
    const takerSelect = document.getElementById('filter-order-taken-by');
    if (takerSelect) takerSelect.value = 'All';
    document.getElementById('filter-party').value = 'All';
    document.getElementById('filter-fabric').value = 'All';
    const designEl = document.getElementById('filter-design');
    if (designEl) designEl.value = '';
    const dtSel = document.getElementById('filter-date-type');
    if (dtSel) dtSel.value = 'both';
    this.updateOrderSizeButtons();

    // Reset Category buttons styling
    const buttons = [
      { id: 'cat-btn-all', cat: 'ALL', activeBg: 'bg-white text-indigo-700 shadow-xs' },
      { id: 'cat-btn-mtm', cat: 'MTM', activeBg: 'bg-purple-600 text-white shadow-xs' },
      { id: 'cat-btn-depl', cat: 'DEPL', activeBg: 'bg-teal-600 text-white shadow-xs' }
    ];
    buttons.forEach(b => {
      const el = document.getElementById(b.id);
      if (!el) return;
      if (b.cat === 'ALL') {
        el.className = `cat-pill active dd-item font-bold ${b.activeBg}`;
      } else {
        el.className = 'cat-pill dd-item';
      }
    });

    // Reset Date Presets button styling to 'month'
    document.querySelectorAll('[data-date-preset]').forEach(b => {
      b.classList.remove('bg-indigo-600', 'text-white', 'font-semibold');
      if (b.getAttribute('data-date-preset') === 'month') {
        b.classList.add('bg-indigo-600', 'text-white', 'font-semibold');
      }
    });

    this.setDefaultDates('month');
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
    if (window.HeaderNav) window.HeaderNav.refreshAll();
    this.fetchDashboardData();
  },

  /**
   * Build shared filter query parameters
   */
  buildFilterQueryParams(forceRefresh = false) {
    const params = new URLSearchParams();
    if (this.filters.orderNo && this.filters.orderNo !== 'All') params.append('orderNo', this.filters.orderNo);
    if (this.filters.merchandiser && this.filters.merchandiser !== 'All') params.append('merchandiser', this.filters.merchandiser);
    if (this.filters.orderTakenBy && this.filters.orderTakenBy !== 'All') params.append('orderTakenBy', this.filters.orderTakenBy);
    if (this.filters.partyName && this.filters.partyName !== 'All') params.append('partyName', this.filters.partyName);
    if (this.filters.fabricType && this.filters.fabricType !== 'All') params.append('fabricType', this.filters.fabricType);
    if (this.filters.designNo && this.filters.designNo !== 'All') params.append('designNo', this.filters.designNo);
    if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') params.append('orderCategory', this.filters.orderCategory);
    if (this.filters.orderSize && this.filters.orderSize !== 'ALL') params.append('orderSize', this.filters.orderSize);
    if (this.filters.dateType) params.append('dateType', this.filters.dateType);
    if (this.filters.fromDate) params.append('fromDate', this.filters.fromDate);
    if (this.filters.toDate) params.append('toDate', this.filters.toDate);
    if (forceRefresh) params.append('refresh', '1');
    return params;
  },

  saveDashboardSwr(filterKey, payload) {
    try {
      if (!filterKey || !payload) return;
      sessionStorage.setItem('otd_dash_swr_v2', JSON.stringify({
        key: filterKey,
        ts: Date.now(),
        data: payload
      }));
    } catch {}
  },

  loadDashboardSwr(filterKey) {
    try {
      const raw = sessionStorage.getItem('otd_dash_swr_v2');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.key !== filterKey) return null;
      if (Date.now() - (parsed.ts || 0) > 5 * 60 * 1000) return null;
      return parsed.data || null;
    } catch {
      return null;
    }
  },

  /**
   * Progressive Parallel Dashboard Data Loader:
   * 0) Instant paint from sessionStorage SWR cache (if matching filters & <5m old).
   * 1) /api/dashboard/summary renders KPIs, charts, Party/Merch/Fabric & Master Orders immediately.
   * 2) /api/dashboard/stages runs concurrently and renders stage analysis, critical delays & pending groups as soon as ready.
   */
  async fetchDashboardData(opts = {}) {
    this.saveDashboardState();
    const seq = ++this._fetchSeq;
    const baseKey = this.buildFilterQueryParams(false).toString();
    let paintedFromSwr = false;

    if (!opts.forceRefresh) {
      const cached = this.loadDashboardSwr(baseKey);
      if (cached) {
        this.dashboardData = cached;
        this.renderSummarySections();
        if (cached.stagePerformance) {
          this.renderStageSections();
        }
        const timerEl = document.getElementById('query-timer');
        if (timerEl) timerEl.textContent = '0ms (cached)';
        paintedFromSwr = true;
      }
    }

    if (!paintedFromSwr) {
      this.dashboardData = {};
      this.setLoading(true);
      this.setStagesLoading(true);
    }

    const qs = this.buildFilterQueryParams(Boolean(opts.forceRefresh)).toString();
    const sumPromise = fetch(`/api/dashboard/summary?${qs}`).then(r => r.json());
    const stgPromise = fetch(`/api/dashboard/stages?${qs}`).then(r => r.json());

    const handleSummary = sumPromise.then(json => {
      if (seq !== this._fetchSeq) return;
      if (json && json.success) {
        this.dashboardData = { ...(this.dashboardData || {}), ...json };
        this.renderSummarySections();
        this.saveDashboardSwr(baseKey, this.dashboardData);
        const timerEl = document.getElementById('query-timer');
        if (timerEl) timerEl.textContent = `${json.queryTimeMs || 15}ms`;
      } else {
        console.error('Summary error:', json?.error);
      }
      this.setLoading(false);
    }).catch(err => {
      if (seq === this._fetchSeq) this.setLoading(false);
      console.error('Fetch summary error:', err);
    });

    const handleStages = stgPromise.then(json => {
      if (seq !== this._fetchSeq) return;
      if (json && json.success) {
        this.dashboardData = { ...(this.dashboardData || {}), ...json };
        this.renderStageSections();
        this.saveDashboardSwr(baseKey, this.dashboardData);
      } else {
        console.error('Stages error:', json?.error);
      }
      this.setStagesLoading(false);
    }).catch(err => {
      if (seq === this._fetchSeq) this.setStagesLoading(false);
      console.error('Fetch stages error:', err);
    });

    await Promise.all([handleSummary, handleStages]);
  },

  setStagesLoading(loading) {
    ['stage-loading-badge', 'delays-loading-badge', 'pending-loading-badge'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', !loading);
    });
  },

  /**
   * Set Loading UI State
   */
  setLoading(loading) {
    this.isLoading = loading;
    const loader = document.getElementById('loading-bar');
    if (loader) {
      if (loading) loader.classList.remove('hidden');
      else loader.classList.add('hidden');
    }
  },

  /**
   * Render Critical Summary, Charts, Party/Merch/Fabric & Master Orders (Phase 1 Progressive Paint)
   */
  renderSummarySections() {
    if (!this.dashboardData) return;

    this.renderKPIs(this.dashboardData.kpis);
    this.renderActiveFilterTags();

    Charts.renderDeliveryDonut('chart-delivery-donut', this.dashboardData.deliveryDistribution);
    this.updateOrderSizeButtons();
    this.updatePieModeButtons();
    this.renderOrderTakenByPieCard();
    Charts.renderMonthlyTrend('chart-monthly-trend', this.dashboardData.monthlyTrend);
    Charts.renderPartyChart('chart-party-perf', this.dashboardData.partyPerformance);
    Charts.renderMerchandiserChart('chart-merch-perf', this.dashboardData.merchandiserPerformance);

    const topTakerBadge = document.getElementById('top-taker-badge');
    if (topTakerBadge && this.dashboardData.orderTakenByDistribution && this.dashboardData.orderTakenByDistribution.length > 0) {
      const topTaker = this.dashboardData.orderTakenByDistribution[0];
      topTakerBadge.textContent = `Top: ${topTaker.name || topTaker.orderTakenBy} (${(topTaker.totalOrders || 0).toLocaleString()} • ${topTaker.orderSharePct || 0}%)`;
      topTakerBadge.classList.remove('hidden');
    }

    this.renderPartyTable(this.dashboardData.partyPerformance);
    this.renderMerchandiserTable(this.dashboardData.merchandiserPerformance);
    this.renderFabricTable(this.dashboardData.fabricPerformance);
    this.renderCalendarGrid();

    this.updateKPICardActiveState();
    this.updateSortHeaderUI();

    const initOrd = this.dashboardData.initialOrders;
    const isDefaultOrdersView = (
      initOrd &&
      this.currentStatusFilter === 'ALL' &&
      (this.ordersPagination.page || 1) === 1 &&
      !this.ordersPagination.search &&
      (this.ordersPagination.sortBy || 'orderNo') === 'orderNo' &&
      (this.ordersPagination.sortDir || 'desc') === 'desc'
    );

    if (isDefaultOrdersView) {
      this.ordersPagination.total = initOrd.total;
      this.ordersPagination.totalPages = initOrd.totalPages;
      this.renderOrdersTable(initOrd.orders, initOrd);
      this.renderOrdersPagination(initOrd);
    } else {
      this.fetchOrders();
    }
  },

  /**
   * Render Stage-Dependent Sections independently once stage data arrives
   */
  renderStageSections() {
    if (!this.dashboardData) return;
    if (this.dashboardData.stagePerformance) {
      Charts.renderStageDelayBar('chart-stage-delays', this.dashboardData.stagePerformance);
      this.renderStagePerformanceTable(this.dashboardData.stagePerformance);
    }
    if (this.dashboardData.criticalDelays) {
      this.renderCriticalDelaysTable(this.dashboardData.criticalDelays);
    }
    if (this.dashboardData.upcomingPending) {
      this.renderUpcomingPendingTable(this.dashboardData.upcomingPending);
    }
  },

  renderAll() {
    this.renderSummarySections();
    this.renderStageSections();
  },

  /**
   * Render KPI Cards
   */
  renderKPIs(kpis) {
    document.getElementById('kpi-total-orders').textContent = (kpis.totalOrders || 0).toLocaleString();
    document.getElementById('kpi-total-completed').textContent = `Done: ${(kpis.totalCompleted || 0).toLocaleString()}`;
    
    document.getElementById('kpi-early').textContent = (kpis.earlyCompleted || 0).toLocaleString();
    document.getElementById('kpi-early-pct').textContent = `${kpis.earlyPct || 0}%`;

    document.getElementById('kpi-ontime').textContent = (kpis.onTimeCompleted || 0).toLocaleString();
    document.getElementById('kpi-ontime-pct').textContent = `${kpis.strictOnTimePct || 0}%`;

    document.getElementById('kpi-delayed').textContent = (kpis.delayedCompleted || 0).toLocaleString();
    document.getElementById('kpi-delayed-pct').textContent = `${kpis.delayPct || 0}%`;

    document.getElementById('kpi-pending').textContent = (kpis.pendingOrders || 0).toLocaleString();
    document.getElementById('kpi-overdue-count').textContent = `Overdue: ${(kpis.overdueOrders || 0).toLocaleString()}`;

    // Overall On-Time / Early Combined Rate
    const combinedRate = kpis.onTimePct || 0;
    document.getElementById('kpi-rate').textContent = `${combinedRate}%`;
    const rateBar = document.getElementById('kpi-rate-bar');
    if (rateBar) {
      rateBar.style.width = `${Math.min(100, combinedRate)}%`;
    }
  },

  async fetchDesignSuggestions(term) {
    try {
      const res = await fetch(`/api/designs?q=${encodeURIComponent(term)}`);
      const json = await res.json();
      const dl = document.getElementById('overview-design-datalist');
      if (!dl || !json.success || !Array.isArray(json.data)) return;
      dl.innerHTML = json.data
        .slice(0, 30)
        .map(d => {
          const dn = String(d.Designno || '').replace(/"/g, '&quot;');
          const info = [d.pnam, d.Fabric_type].filter(Boolean).join(' • ').replace(/</g, '&lt;');
          return `<option value="${dn}">${info}</option>`;
        })
        .join('');
    } catch {}
  },

  /**
   * Render Active Filter Tags
   */
  renderActiveFilterTags() {
    const container = document.getElementById('active-filters-container');
    if (!container) return;

    const tags = [];
    const hasDirectSearch = (this.filters.orderNo && this.filters.orderNo !== 'All') || (this.filters.designNo && this.filters.designNo !== 'All');
    if (this.filters.orderNo && this.filters.orderNo !== 'All') tags.push(`Order #: ${this.filters.orderNo}`);
    if (this.filters.merchandiser !== 'All') tags.push(`Merchandiser: ${this.filters.merchandiser}`);
    if (this.filters.orderTakenBy && this.filters.orderTakenBy !== 'All') tags.push(`Taken By: ${this.filters.orderTakenBy}`);
    if (this.filters.partyName !== 'All') tags.push(`Party: ${this.filters.partyName}`);
    if (this.filters.fabricType !== 'All') tags.push(`Fabric: ${this.filters.fabricType}`);
    if (this.filters.designNo !== 'All') tags.push(`Design: ${this.filters.designNo}`);
    if (this.filters.orderSize && this.filters.orderSize !== 'ALL') {
      const sizeLabels = {
        BULK: 'Size: Bulk (>500m)',
        SAMPLE1: 'Size: Sample 1 (0-100m)',
        SAMPLE2: 'Size: Sample 2 (101-500m)',
        SAMPLE: 'Size: Sample (<=500m)'
      };
      tags.push(sizeLabels[this.filters.orderSize] || `Size: ${this.filters.orderSize}`);
    }
    if (hasDirectSearch) {
      tags.push('Dates: All (Direct Search)');
    } else if (this.filters.fromDate && this.filters.toDate) {
      const dtLabel = { both: 'PO/Dispatch', po: 'PO Date', dispatch: 'Dispatch', target: 'Target Del' }[this.filters.dateType || 'both'] || 'PO/Dispatch';
      tags.push(`${dtLabel}: ${this.filters.fromDate} to ${this.filters.toDate}`);
    }

    if (tags.length === 0) {
      container.innerHTML = '<span class="text-xs text-slate-400">All</span>';
      return;
    }

    container.innerHTML = tags.map(t => `
      <span class="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
        ${t}
      </span>
    `).join('');
  },

  /**
   * Render Stage Performance Table
   */
  renderStagePerformanceTable(stages) {
    const tbody = document.getElementById('tbody-stage-performance');
    if (!tbody) return;

    tbody.innerHTML = stages.map((s, idx) => {
      const delayBadgeClass = s.avgDelayDays > 30 ? 'bg-red-100 text-red-800 border-red-200' :
                              (s.avgDelayDays > 10 ? 'bg-amber-100 text-amber-800 border-amber-200' : 'bg-emerald-100 text-emerald-800 border-emerald-200');

      return `
        <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors">
          <td class="px-4 py-3 text-xs font-semibold text-slate-900 flex items-center gap-2">
            <span class="w-5 h-5 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center text-[10px] font-bold">${idx + 1}</span>
            ${s.stageName}
          </td>
          <td class="px-4 py-3 text-xs text-center text-slate-600">${s.totalApplicable.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center font-medium text-slate-800">${s.completed.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center font-bold text-emerald-600">${s.early.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center font-bold text-sky-600">${s.onTime.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center font-bold text-red-600">${s.delayed.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center font-medium text-amber-600">${s.pending.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center font-bold text-rose-600">${s.overdue.toLocaleString()}</td>
          <td class="px-4 py-3 text-xs text-center">
            <span class="px-2 py-0.5 rounded text-xs font-bold border ${delayBadgeClass}">
              ${s.avgDelayDays > 0 ? `+${s.avgDelayDays} d` : 'On-Time'}
            </span>
          </td>
        </tr>
      `;
    }).join('');
  },

  /**
   * Render Critical Delays Table
   */
  renderCriticalDelaysTable(delays) {
    const tbody = document.getElementById('tbody-critical-delays');
    if (!tbody) return;

    if (delays.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-6 text-center text-xs text-slate-400">No critical delays recorded in the selected period.</td></tr>`;
      return;
    }

    tbody.innerHTML = delays.slice(0, 50).map(d => `
      <tr class="border-b border-slate-100 hover:bg-red-50/40 transition-colors cursor-pointer" onclick="App.openOrderJourney('${d.designNo}')">
        <td class="px-4 py-2.5 text-xs font-bold text-indigo-600 hover:underline">${d.orderNo}</td>
        <td class="px-4 py-2.5 text-xs font-mono font-medium text-slate-800">${d.designNo}</td>
        <td class="px-4 py-2.5 text-xs text-slate-700 max-w-[180px] truncate" title="${d.partyName}">${d.partyName}</td>
        <td class="px-4 py-2.5 text-xs text-slate-600">${d.merchandiser || '-'}</td>
        <td class="px-4 py-2.5 text-xs text-slate-600">${d.fabricType}</td>
        <td class="px-4 py-2.5 text-xs font-semibold text-slate-800">${d.stageName}</td>
        <td class="px-4 py-2.5 text-xs text-slate-500">${d.planDate}</td>
        <td class="px-4 py-2.5 text-xs text-slate-700 font-medium">${d.actualDate || '-'}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold text-red-600">+${d.delayDays} d</td>
        <td class="px-4 py-2.5 text-xs text-center">
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-800 border border-red-200">
            ${d.status}
          </span>
        </td>
      </tr>
    `).join('');
  },

  /**
   * Group pending items by stage in production sequence order
   */
  groupUpcomingPendingByStage(items) {
    const defaultOrder = {
      'GREIGE YARN in Kg': 0,
      'YARN DYEING in Kg': 1,
      'DYED YARN in Kg': 1,
      'WARP': 2,
      'WEAVING': 3,
      'PROCESSING - ISSUE': 4,
      'FINISHED INWARD': 5,
      'INSPECTION': 6,
      'DISPATCH': 7
    };

    const groupsMap = new Map();
    for (const item of items) {
      const key = item.stageName || 'OTHER';
      const order = typeof item.stageOrder === 'number'
        ? item.stageOrder
        : (defaultOrder[key] !== undefined ? defaultOrder[key] : 99);

      if (!groupsMap.has(key)) {
        groupsMap.set(key, {
          key,
          stageId: item.stageId || key.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
          stageName: key,
          shortName: item.shortName || key,
          stageOrder: order,
          items: [],
          overdueCount: 0,
          upcomingCount: 0
        });
      }
      const grp = groupsMap.get(key);
      grp.items.push(item);
      if (item.status === 'OVERDUE') grp.overdueCount++;
      else grp.upcomingCount++;
    }

    const groups = Array.from(groupsMap.values()).sort((a, b) => a.stageOrder - b.stageOrder);
    for (const grp of groups) {
      grp.items.sort((a, b) => {
        if (a.status === 'OVERDUE' && b.status !== 'OVERDUE') return -1;
        if (a.status !== 'OVERDUE' && b.status === 'OVERDUE') return 1;
        if (a.status === 'OVERDUE' && b.status === 'OVERDUE') return (b.overdueDays || 0) - (a.overdueDays || 0);
        return (a.daysRemaining || 0) - (b.daysRemaining || 0);
      });
    }
    return groups;
  },

  setPendingStageFilter(stageKey) {
    this.pendingStageFilter = stageKey || 'ALL';
    if (stageKey && stageKey !== 'ALL') {
      this.collapsedPendingStages[stageKey] = false;
    }
    this.renderUpcomingPendingTable(this.dashboardData ? this.dashboardData.upcomingPending : []);
  },

  togglePendingStageGroup(stageKey) {
    this.collapsedPendingStages[stageKey] = !this.collapsedPendingStages[stageKey];
    this.renderUpcomingPendingTable(this.dashboardData ? this.dashboardData.upcomingPending : []);
  },

  toggleAllPendingStageGroups() {
    const items = this.dashboardData ? (this.dashboardData.upcomingPending || []) : [];
    const groups = this.groupUpcomingPendingByStage(items);
    const visibleGroups = this.pendingStageFilter === 'ALL'
      ? groups
      : groups.filter(g => g.key === this.pendingStageFilter);

    const allCollapsed = visibleGroups.length > 0 && visibleGroups.every(g => this.collapsedPendingStages[g.key]);
    for (const g of visibleGroups) {
      this.collapsedPendingStages[g.key] = !allCollapsed;
    }
    this.renderUpcomingPendingTable(items);
  },

  /**
   * Render Upcoming / Pending Orders Table (Grouped by Pending Stage)
   */
  renderUpcomingPendingTable(items) {
    const tbody = document.getElementById('tbody-upcoming-pending');
    const pillsEl = document.getElementById('upcoming-pending-stage-pills');
    const summaryEl = document.getElementById('upcoming-pending-summary');
    const toggleAllBtn = document.getElementById('btn-toggle-all-pending');
    if (!tbody) return;

    const list = Array.isArray(items) ? items : [];
    const groups = this.groupUpcomingPendingByStage(list);

    if (this.pendingStageFilter !== 'ALL' && !groups.some(g => g.key === this.pendingStageFilter)) {
      this.pendingStageFilter = 'ALL';
    }

    if (summaryEl) {
      const totalOverdue = list.filter(i => i.status === 'OVERDUE').length;
      summaryEl.textContent = `${list.length} pending across ${groups.length} stages${totalOverdue > 0 ? ` (${totalOverdue} overdue)` : ''}`;
    }

    if (pillsEl) {
      if (groups.length === 0) {
        pillsEl.innerHTML = '';
      } else {
        const allActive = this.pendingStageFilter === 'ALL';
        const allBtn = `
          <button type="button" onclick="App.setPendingStageFilter('ALL')"
            class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${allActive ? 'bg-amber-600 text-white border-amber-600 shadow-2xs' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'}">
            All Stages (${list.length})
          </button>`;
        const stageBtns = groups.map(g => {
          const isActive = this.pendingStageFilter === g.key;
          const overdueTag = g.overdueCount > 0
            ? `<span class="ml-1 px-1.5 py-0.2 rounded-full text-[9px] font-bold ${isActive ? 'bg-rose-200 text-rose-900' : 'bg-rose-100 text-rose-700'}">${g.overdueCount} late</span>`
            : '';
          return `
            <button type="button" onclick="App.setPendingStageFilter('${g.key.replace(/'/g, "\\'")}')"
              class="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors flex items-center ${isActive ? 'bg-amber-600 text-white border-amber-600 shadow-2xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-50/50'}">
              <span>${g.stageOrder < 99 ? `${g.stageOrder + 1}. ` : ''}${g.shortName} (${g.items.length})</span>${overdueTag}
            </button>`;
        }).join('');
        pillsEl.innerHTML = allBtn + stageBtns;
      }
    }

    const visibleGroups = this.pendingStageFilter === 'ALL'
      ? groups
      : groups.filter(g => g.key === this.pendingStageFilter);

    if (toggleAllBtn) {
      const allCollapsed = visibleGroups.length > 0 && visibleGroups.every(g => this.collapsedPendingStages[g.key]);
      toggleAllBtn.textContent = allCollapsed ? 'Expand All' : 'Collapse All';
      toggleAllBtn.disabled = visibleGroups.length === 0;
    }

    if (visibleGroups.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-xs text-slate-400">No pending stages for the selected filters.</td></tr>`;
      return;
    }

    const rowsHtml = [];
    for (const grp of visibleGroups) {
      const isCollapsed = Boolean(this.collapsedPendingStages[grp.key]);
      const escapedKey = grp.key.replace(/'/g, "\\'");
      const chevronSvg = isCollapsed
        ? `<svg class="w-3.5 h-3.5 text-slate-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path></svg>`
        : `<svg class="w-3.5 h-3.5 text-slate-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>`;

      const stageBadge = grp.stageOrder < 99
        ? `<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">Stage ${grp.stageOrder + 1}</span>`
        : '';
      const overdueBadge = grp.overdueCount > 0
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">${grp.overdueCount} Overdue</span>`
        : '';
      const upcomingBadge = grp.upcomingCount > 0
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">${grp.upcomingCount} Due / Upcoming</span>`
        : '';

      rowsHtml.push(`
        <tr class="bg-slate-100/95 hover:bg-slate-200/70 transition-colors cursor-pointer border-y border-slate-200 select-none" onclick="App.togglePendingStageGroup('${escapedKey}')">
          <td colspan="7" class="px-3 py-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                ${chevronSvg}
                ${stageBadge}
                <span class="text-xs font-bold text-slate-800 tracking-wide">${grp.stageName}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">${grp.items.length} Orders</span>
                ${overdueBadge}
                ${upcomingBadge}
              </div>
              <span class="text-[10px] font-medium text-slate-500">${isCollapsed ? 'Click to expand' : 'Click to collapse'}</span>
            </div>
          </td>
        </tr>
      `);

      if (!isCollapsed) {
        for (const i of grp.items) {
          const isOverdue = i.status === 'OVERDUE';
          const statusBadge = isOverdue
            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">OVERDUE (+${i.overdueDays}d)</span>`
            : `<span class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-800 border border-amber-200">${i.daysRemaining}d left</span>`;

          rowsHtml.push(`
            <tr class="border-b border-slate-100 hover:bg-amber-50/30 transition-colors cursor-pointer" onclick="App.openOrderJourney('${i.designNo}')">
              <td class="px-4 py-2 text-xs font-bold text-indigo-600 hover:underline">${i.orderNo}</td>
              <td class="px-4 py-2 text-xs font-mono font-medium text-slate-800">${i.designNo}</td>
              <td class="px-4 py-2 text-xs text-slate-700 max-w-[180px] truncate" title="${i.partyName}">${i.partyName}</td>
              <td class="px-4 py-2 text-xs text-slate-600">${i.merchandiser || '-'}</td>
              <td class="px-4 py-2 text-xs font-medium text-slate-700">${i.stageName}</td>
              <td class="px-4 py-2 text-xs text-slate-500">${i.planDate}</td>
              <td class="px-4 py-2 text-xs text-center">${statusBadge}</td>
            </tr>
          `);
        }
      }
    }

    tbody.innerHTML = rowsHtml.join('');
  },

  /**
   * Render Party Performance Table
   */
  renderPartyTable(parties) {
    const tbody = document.getElementById('tbody-party-performance');
    if (!tbody) return;

    tbody.innerHTML = parties.slice(0, 15).map(p => `
      <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors cursor-pointer" onclick="App.filterByParty('${p.partyName}')" title="Click to filter by this Party">
        <td class="px-4 py-2.5 text-xs font-semibold text-slate-800 hover:text-indigo-600 max-w-[200px] truncate">${p.partyName}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold text-slate-700">${p.totalOrders}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-emerald-600">${p.early}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-sky-600">${p.onTime}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-red-600">${p.delayed}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-amber-600">${p.pending}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold ${p.onTimePct >= 60 ? 'text-emerald-600' : 'text-amber-600'}">${p.onTimePct}%</td>
        <td class="px-4 py-2.5 text-xs text-center text-slate-600 font-semibold">${p.avgDelay > 0 ? `+${p.avgDelay} d` : '-'}</td>
      </tr>
    `).join('');
  },

  /**
   * Render Merchandiser Performance Table
   */
  renderMerchandiserTable(merchandisers) {
    const tbody = document.getElementById('tbody-merch-performance');
    if (!tbody) return;

    tbody.innerHTML = merchandisers.map(m => `
      <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors cursor-pointer" onclick="App.filterByMerchandiser('${m.merchandiser}')" title="Click to filter by this Merchandiser">
        <td class="px-4 py-2.5 text-xs font-semibold text-slate-800 hover:text-indigo-600">${m.merchandiser}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold text-slate-700">${m.totalOrders}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-emerald-600">${m.early}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-sky-600">${m.onTime}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-red-600">${m.delayed}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-amber-600">${m.pending}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold ${m.onTimePct >= 60 ? 'text-emerald-600' : 'text-amber-600'}">${m.onTimePct}%</td>
        <td class="px-4 py-2.5 text-xs text-center text-slate-600 font-semibold">${m.avgDelay > 0 ? `+${m.avgDelay} d` : '-'}</td>
      </tr>
    `).join('');
  },

  /**
   * Render Fabric Type Performance Table
   */
  renderFabricTable(fabrics) {
    const tbody = document.getElementById('tbody-fabric-performance');
    if (!tbody) return;

    tbody.innerHTML = fabrics.map(f => `
      <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors cursor-pointer" onclick="App.filterByFabric('${f.fabricType}')" title="Click to filter by Fabric Type">
        <td class="px-4 py-2.5 text-xs font-semibold text-slate-800">${f.fabricType}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold text-slate-700">${f.totalOrders}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-emerald-600">${f.early}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-sky-600">${f.onTime}</td>
        <td class="px-4 py-2.5 text-xs text-center font-medium text-red-600">${f.delayed}</td>
        <td class="px-4 py-2.5 text-xs text-center font-bold text-indigo-600">${f.onTimePct}%</td>
        <td class="px-4 py-2.5 text-xs text-center text-slate-600 font-semibold">${f.avgDelay > 0 ? `+${f.avgDelay} d` : '-'}</td>
      </tr>
    `).join('');
  },

  /**
   * Handle user clicking/touching any of the 6 Top KPI cards
   * Filters the records table and navigates/scrolls smoothly to it.
   */
  async selectKPIStatus(status) {
    // If user clicked the same status that is already active, toggle it back to ALL
    if (this.currentStatusFilter === status && status !== 'ALL') {
      await this.clearStatusFilter();
      return;
    }

    this.currentStatusFilter = status;
    this.ordersPagination.page = 1;
    this.updateKPICardActiveState();

    // Fetch and render the matching orders
    await this.fetchOrders();

    // Scroll smoothly to the Master Orders Register table
    const tableSection = document.getElementById('master-orders-section');
    if (tableSection) {
      tableSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  },

  /**
   * Clear status filter back to ALL
   */
  async clearStatusFilter() {
    this.currentStatusFilter = 'ALL';
    this.ordersPagination.page = 1;
    this.updateKPICardActiveState();
    await this.fetchOrders();
  },

  /**
   * Update visual highlight on the 6 KPI cards
   */
  updateKPICardActiveState() {
    const cards = [
      { id: 'kpi-card-total', status: 'ALL', ringClasses: ['ring-3', 'ring-indigo-500', 'shadow-md', 'scale-[1.02]'] },
      { id: 'kpi-card-early', status: 'EARLY', ringClasses: ['ring-3', 'ring-emerald-500', 'shadow-md', 'scale-[1.02]'] },
      { id: 'kpi-card-ontime', status: 'ON TIME', ringClasses: ['ring-3', 'ring-sky-500', 'shadow-md', 'scale-[1.02]'] },
      { id: 'kpi-card-delayed', status: 'DELAYED', ringClasses: ['ring-3', 'ring-red-500', 'shadow-md', 'scale-[1.02]'] },
      { id: 'kpi-card-pending', status: 'PENDING', ringClasses: ['ring-3', 'ring-amber-500', 'shadow-md', 'scale-[1.02]'] },
      { id: 'kpi-card-rate', status: 'ON_TIME_OR_EARLY', ringClasses: ['ring-3', 'ring-purple-500', 'shadow-md', 'scale-[1.02]'] }
    ];

    const allRingClasses = [
      'ring-2', 'ring-3', 'ring-offset-2',
      'ring-indigo-500', 'ring-emerald-500', 'ring-sky-500',
      'ring-red-500', 'ring-amber-500', 'ring-purple-500', 'ring-emerald-400',
      'shadow-md', 'scale-[1.02]'
    ];

    cards.forEach(c => {
      const el = document.getElementById(c.id);
      if (!el) return;
      allRingClasses.forEach(cls => el.classList.remove(cls));

      if (this.currentStatusFilter === c.status && c.status !== 'ALL') {
        c.ringClasses.forEach(cls => el.classList.add(cls));
      }
    });

    // Update Filter Badge and Clear Button above table
    const badgeContainer = document.getElementById('status-filter-badge-container');
    const clearBtn = document.getElementById('btn-clear-status-filter');

    if (this.currentStatusFilter !== 'ALL') {
      let badgeColor = 'bg-indigo-50 text-indigo-700 border-indigo-200';
      let label = this.currentStatusFilter;

      if (this.currentStatusFilter === 'EARLY') {
        badgeColor = 'bg-emerald-50 text-emerald-800 border-emerald-300';
        label = 'Early Completed';
      } else if (this.currentStatusFilter === 'ON TIME') {
        badgeColor = 'bg-sky-50 text-sky-800 border-sky-300';
        label = 'On Time';
      } else if (this.currentStatusFilter === 'DELAYED') {
        badgeColor = 'bg-red-50 text-red-800 border-red-300';
        label = 'Delayed';
      } else if (this.currentStatusFilter === 'PENDING') {
        badgeColor = 'bg-amber-50 text-amber-800 border-amber-300';
        label = 'Pending & Overdue';
      } else if (this.currentStatusFilter === 'ON_TIME_OR_EARLY') {
        badgeColor = 'bg-purple-50 text-purple-800 border-purple-300';
        label = 'On-Time & Early';
      }

      if (badgeContainer) {
        badgeContainer.innerHTML = `
          <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border ${badgeColor} shadow-2xs">
            <span>${label}</span>
            <button onclick="App.clearStatusFilter()" class="hover:opacity-75 cursor-pointer ml-0.5 font-extrabold" title="Clear status filter">✕</button>
          </span>
        `;
      }
      if (clearBtn) clearBtn.classList.remove('hidden');
    } else {
      if (badgeContainer) badgeContainer.innerHTML = '';
      if (clearBtn) clearBtn.classList.add('hidden');
    }
  },

  /**
   * Fetch Orders matching current filters, status filter, and pagination
   */
  async fetchOrders() {
    try {
      const params = new URLSearchParams();
      if (this.filters.orderNo && this.filters.orderNo !== 'All') params.append('orderNo', this.filters.orderNo);
      if (this.filters.merchandiser && this.filters.merchandiser !== 'All') params.append('merchandiser', this.filters.merchandiser);
      if (this.filters.orderTakenBy && this.filters.orderTakenBy !== 'All') params.append('orderTakenBy', this.filters.orderTakenBy);
      if (this.filters.partyName && this.filters.partyName !== 'All') params.append('partyName', this.filters.partyName);
      if (this.filters.fabricType && this.filters.fabricType !== 'All') params.append('fabricType', this.filters.fabricType);
      if (this.filters.designNo && this.filters.designNo !== 'All') params.append('designNo', this.filters.designNo);
      if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') params.append('orderCategory', this.filters.orderCategory);
      if (this.filters.orderSize && this.filters.orderSize !== 'ALL') params.append('orderSize', this.filters.orderSize);
      if (this.filters.dateType) params.append('dateType', this.filters.dateType);
      if (this.filters.fromDate) params.append('fromDate', this.filters.fromDate);
      if (this.filters.toDate) params.append('toDate', this.filters.toDate);

      params.append('status', this.currentStatusFilter);
      params.append('page', this.ordersPagination.page);
      params.append('limit', this.ordersPagination.limit);
      params.append('sortBy', this.ordersPagination.sortBy || 'orderNo');
      params.append('sortDir', this.ordersPagination.sortDir || 'desc');
      if (this.ordersPagination.search) {
        params.append('search', this.ordersPagination.search);
      }

      const res = await fetch(`/api/orders?${params.toString()}`);
      const json = await res.json();

      if (json.success) {
        this.ordersPagination.total = json.total;
        this.ordersPagination.totalPages = json.totalPages;
        this.renderOrdersTable(json.orders, json);
        this.renderOrdersPagination(json);
      }
    } catch (err) {
      console.error('Failed to fetch filtered orders:', err);
    }
  },

  /**
   * Render Master Orders Detailed Table
   */
  renderOrdersTable(orders, meta = {}) {
    this.currentOrdersList = orders || [];
    const tbody = document.getElementById('tbody-all-orders');
    const cardsEl = document.getElementById('cards-all-orders');
    if (!tbody && !cardsEl) return;

    const countEl = document.getElementById('orders-table-count');
    const totalCount = meta.total !== undefined ? meta.total : (orders ? orders.length : 0);

    if (countEl) {
      const catLabel = this.filters.orderCategory !== 'ALL' ? ` (${this.filters.orderCategory})` : '';
      if (this.currentStatusFilter !== 'ALL') {
        countEl.innerHTML = `<span class="font-bold text-indigo-700">Filtered:</span> Showing <strong>${orders ? orders.length : 0}</strong> of <strong>${(totalCount || 0).toLocaleString()}</strong> ${this.currentStatusFilter.toLowerCase()} orders${catLabel} (Page ${this.ordersPagination.page} of ${this.ordersPagination.totalPages || 1})`;
      } else {
        countEl.textContent = `Showing ${orders ? orders.length : 0} of ${(totalCount || 0).toLocaleString()} orders${catLabel} (Page ${this.ordersPagination.page} of ${this.ordersPagination.totalPages || 1})`;
      }
    }

    if (!orders || orders.length === 0) {
      const emptyBox = `
        <div class="flex flex-col items-center gap-2 py-8 text-center text-xs text-slate-500">
          <span>No matching orders found for selected criteria.</span>
          <button type="button" onclick="App.resetFilters()" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs cursor-pointer transition-colors">
            Reset All Filters
          </button>
        </div>
      `;
      if (tbody) tbody.innerHTML = `<tr><td colspan="12" class="px-4">${emptyBox}</td></tr>`;
      if (cardsEl) cardsEl.innerHTML = `<div class="rounded-xl border border-slate-200 bg-slate-50/50">${emptyBox}</div>`;
      return;
    }

    const mapped = orders.map(o => {
      let statusBadge = '';
      if (o.orderStatus === 'EARLY') statusBadge = '<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold badge-early whitespace-nowrap">EARLY</span>';
      else if (o.orderStatus === 'ON TIME') statusBadge = '<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold badge-ontime whitespace-nowrap">ON TIME</span>';
      else if (o.orderStatus === 'DELAYED') statusBadge = `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold badge-delayed whitespace-nowrap">DELAYED (+${o.orderDelayDays}d)</span>`;
      else if (o.orderStatus === 'OVERDUE') statusBadge = `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold badge-overdue whitespace-nowrap">OVERDUE</span>`;
      else statusBadge = '<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold badge-pending whitespace-nowrap">PENDING</span>';

      const isMtm = (o.designNo || '').startsWith('MTM');
      const catBadge = isMtm
        ? '<span class="inline-block px-1 py-0 rounded text-[8.5px] font-extrabold bg-purple-50 text-purple-700 border border-purple-200 mr-1">MTM</span>'
        : '<span class="inline-block px-1 py-0 rounded text-[8.5px] font-extrabold bg-teal-50 text-teal-700 border border-teal-200 mr-1">DEPL</span>';

      return { o, statusBadge, catBadge };
    });

    if (tbody) {
      tbody.innerHTML = mapped.map(({ o, statusBadge, catBadge }) => `
        <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition-colors cursor-pointer text-[11px]" onclick="App.openOrderJourney('${o.designNo}')">
          <td class="px-2 py-1.5 font-bold text-indigo-600 hover:underline whitespace-nowrap" onclick="event.stopPropagation(); App.filterByOrderNo('${o.orderNo}')" title="Click to filter by Order #${o.orderNo}">${o.orderNo}</td>
          <td class="px-2 py-1.5 whitespace-nowrap">
            ${catBadge}<span class="font-mono font-medium text-slate-900">${o.designNo}</span>
          </td>
          <td class="px-2 py-1.5 text-slate-700 max-w-[140px] lg:max-w-[165px] truncate" title="${o.partyName}">${o.partyName}</td>
          <td class="px-2 py-1.5 font-semibold text-slate-800 max-w-[85px] truncate cursor-pointer hover:text-indigo-600" onclick="event.stopPropagation(); App.filterByOrderTakenBy('${(o.orderTakenBy || '').replace(/'/g, "\\'")}')" title="Filter by ${o.orderTakenBy || 'Unassigned'}">${o.orderTakenBy || '-'}</td>
          <td class="px-2 py-1.5 text-slate-600 max-w-[85px] truncate" title="${o.merchandiser || ''}">${o.merchandiser || '-'}</td>
          <td class="px-2 py-1.5 text-slate-600 max-w-[80px] truncate" title="${o.fabricType}">${o.fabricType}</td>
          <td class="px-2 py-1.5 text-slate-500 whitespace-nowrap text-center">${o.poDate}</td>
          <td class="px-2 py-1.5 text-slate-500 whitespace-nowrap text-center">${o.partyDeliveryPlan}</td>
          <td class="px-2 py-1.5 text-slate-700 font-medium whitespace-nowrap text-center">${o.deliveryActualDate || '-'}</td>
          <td class="px-2 py-1.5 text-right font-mono font-semibold text-slate-800 whitespace-nowrap" title="${o.tolerance > 0 ? `Order Mtr: ${(Number(o.orderQty) || 0).toLocaleString()} (Tol: +${o.tolerance}% = ${(Number(o.qtyWithTolerance) || 0).toLocaleString()})` : `Order Mtr: ${(Number(o.orderQty) || 0).toLocaleString()}`}">${(Number(o.orderQty) || 0).toLocaleString()}</td>
          <td class="px-2 py-1.5 text-center whitespace-nowrap">${statusBadge}</td>
          <td class="px-2 py-1.5 text-center whitespace-nowrap">
            <button class="px-2 py-0.5 text-[10.5px] font-bold text-indigo-600 hover:text-white bg-indigo-50 hover:bg-indigo-600 rounded border border-indigo-200 transition-all cursor-pointer whitespace-nowrap">
              Timeline →
            </button>
          </td>
        </tr>
      `).join('');
    }

    if (cardsEl) {
      cardsEl.innerHTML = mapped.map(({ o, statusBadge, catBadge }) => `
        <div onclick="App.openOrderJourney('${o.designNo}')" class="rounded-xl border border-slate-200 bg-white p-2.5 shadow-2xs space-y-1.5 cursor-pointer active:scale-[0.99] transition-transform">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1 min-w-0">
              <span class="text-xs font-extrabold text-indigo-700 shrink-0">#${o.orderNo}</span>
              ${catBadge}
              <span class="font-mono text-xs font-bold text-slate-900 truncate">${o.designNo}</span>
            </div>
            ${statusBadge}
          </div>
          <div class="text-[11px] font-semibold text-slate-700 truncate">${o.partyName}</div>
          <div class="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-500">
            <span>${o.fabricType || '-'} • <strong class="text-slate-800 font-mono">${(Number(o.orderQty) || 0).toLocaleString()} m</strong></span>
            <span>PO ${o.poDate} → <strong class="text-slate-700">${o.partyDeliveryPlan}</strong></span>
          </div>
          <div class="flex items-center justify-between pt-1 border-t border-slate-100 text-[10.5px]">
            <span class="text-slate-500 truncate">${o.orderTakenBy || '-'} / ${o.merchandiser || '-'}</span>
            <span class="font-bold text-indigo-600 shrink-0">Timeline →</span>
          </div>
        </div>
      `).join('');
    }
  },

  /**
   * Render Pagination Controls
   */
  renderOrdersPagination(meta) {
    const paginationEl = document.getElementById('orders-pagination');
    if (!paginationEl) return;

    const { total = 0, page = 1, limit = 100, totalPages = 1 } = meta;
    const start = total === 0 ? 0 : (page - 1) * limit + 1;
    const end = Math.min(page * limit, total);

    const infoEl = document.getElementById('pagination-info');
    if (infoEl) {
      infoEl.textContent = `Showing ${start.toLocaleString()} to ${end.toLocaleString()} of ${total.toLocaleString()} records`;
    }

    const prevBtn = document.getElementById('btn-prev-page');
    const nextBtn = document.getElementById('btn-next-page');
    if (prevBtn) prevBtn.disabled = page <= 1;
    if (nextBtn) nextBtn.disabled = page >= totalPages;

    const pagesEl = document.getElementById('pagination-pages');
    if (pagesEl) {
      let html = '';
      const maxButtons = 5;
      let startPage = Math.max(1, page - 2);
      let endPage = Math.min(totalPages, startPage + maxButtons - 1);
      if (endPage - startPage < maxButtons - 1) {
        startPage = Math.max(1, endPage - maxButtons + 1);
      }

      for (let p = startPage; p <= endPage; p++) {
        const isActive = p === page;
        html += `
          <button onclick="App.goToPage(${p})" class="px-2.5 py-1 rounded text-xs font-bold transition-colors cursor-pointer ${isActive ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}">
            ${p}
          </button>
        `;
      }
      pagesEl.innerHTML = html;
    }
  },

  prevPage() {
    if (this.ordersPagination.page > 1) {
      this.ordersPagination.page--;
      this.fetchOrders();
    }
  },

  nextPage() {
    if (this.ordersPagination.page < this.ordersPagination.totalPages) {
      this.ordersPagination.page++;
      this.fetchOrders();
    }
  },

  goToPage(p) {
    this.ordersPagination.page = p;
    this.fetchOrders();
  },

  /**
   * Sort Master Orders Table by clicked Column Header
   */
  sortByColumn(column) {
    if (this.ordersPagination.sortBy === column) {
      this.ordersPagination.sortDir = this.ordersPagination.sortDir === 'desc' ? 'asc' : 'desc';
    } else {
      this.ordersPagination.sortBy = column;
      this.ordersPagination.sortDir = (column === 'orderNo' || column === 'poDate') ? 'desc' : 'asc';
    }
    this.ordersPagination.page = 1;
    this.updateSortHeaderUI();
    this.fetchOrders();
  },

  /**
   * Update Sort indicators (▲ / ▼ / ↕) in table headers
   */
  updateSortHeaderUI() {
    const cols = ['orderNo', 'partyName', 'poDate', 'orderQty', 'orderStatus'];
    cols.forEach(c => {
      const el = document.getElementById(`sort-icon-${c}`);
      if (!el) return;
      if (this.ordersPagination.sortBy === c) {
        el.textContent = this.ordersPagination.sortDir === 'asc' ? '▲' : '▼';
        el.className = 'text-indigo-600 font-extrabold';
      } else {
        el.textContent = '↕';
        el.className = 'text-slate-400 font-normal';
      }
    });
  },

  /**
   * One-click drill-down shortcuts
   */
  filterByParty(party) {
    this.filters.partyName = party;
    const el = document.getElementById('filter-party');
    if (el) el.value = party;
    this.fetchDashboardData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  filterByMerchandiser(merch) {
    this.filters.merchandiser = merch;
    const el = document.getElementById('filter-merchandiser');
    if (el) el.value = merch;
    this.fetchDashboardData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  filterByFabric(fabric) {
    this.filters.fabricType = fabric;
    const el = document.getElementById('filter-fabric');
    if (el) el.value = fabric;
    this.fetchDashboardData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  filterByOrderTakenBy(taker) {
    if (!taker || taker === 'Unassigned' || taker === '-' || taker.startsWith('Others')) return;
    this.filters.orderTakenBy = taker;
    const el = document.getElementById('filter-order-taken-by');
    if (el) el.value = taker;
    this.ordersPagination.page = 1;
    this.fetchDashboardData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  filterByTakerAndSize(taker, size) {
    if (size) {
      this.filters.orderSize = (size || 'ALL').toUpperCase();
      this.updateOrderSizeButtons();
    }
    if (taker && taker !== 'Unassigned' && taker !== '-' && !taker.startsWith('Others')) {
      this.filters.orderTakenBy = taker;
      const el = document.getElementById('filter-order-taken-by');
      if (el) el.value = taker;
    }
    this.ordersPagination.page = 1;
    this.fetchDashboardData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  filterByOrderNo(no) {
    if (!no) return;
    this.filters.orderNo = String(no).trim();
    const el = document.getElementById('filter-order-no');
    if (el) el.value = this.filters.orderNo;
    this.ordersPagination.page = 1;
    this.fetchDashboardData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  /**
   * Open dedicated Order Journey & Stage Timeline page
   */
  openOrderJourney(identifier) {
    if (!identifier) return;
    this.saveDashboardState();
    try { sessionStorage.setItem('otd_last_list_page', '/'); } catch {}
    window.location.href = `/order.html?id=${encodeURIComponent(identifier)}`;
  },

  openStatusBoard(evt) {
    if (evt) evt.preventDefault();
    this.saveDashboardState();
    try { sessionStorage.setItem('otd_last_list_page', '/orders-status.html'); } catch {}
    window.location.href = '/orders-status.html';
  },

  /**
   * Export Critical Delays or Current View to CSV
   */
  exportCSV() {
    if (!this.dashboardData || !this.dashboardData.criticalDelays) {
      alert('No data available to export.');
      return;
    }

    const headers = ['Order No', 'Design No', 'Party Name', 'Order Taken By', 'Merchandiser', 'Fabric Type', 'Stage', 'Plan Date', 'Actual Date', 'Delay Days', 'Status'];
    const rows = this.dashboardData.criticalDelays.map(d => [
      d.orderNo,
      `"${d.designNo}"`,
      `"${d.partyName.replace(/"/g, '""')}"`,
      `"${(d.orderTakenBy || '').replace(/"/g, '""')}"`,
      `"${(d.merchandiser || '').replace(/"/g, '""')}"`,
      `"${d.fabricType}"`,
      `"${d.stageName}"`,
      d.planDate,
      d.actualDate || '',
      d.delayDays,
      d.status
    ]);

    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `OTD_Critical_Delays_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  /**
   * Google Calendar Integration Controls & Rendering
   */
  scrollToCalendar() {
    const el = document.getElementById('google-calendar-section');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },

  setCalendarViewMode(mode) {
    this.calendarState.viewMode = mode === 'embed' ? 'embed' : 'grid';
    const isEmbed = this.calendarState.viewMode === 'embed';

    const gridBtn = document.getElementById('gcal-mode-grid');
    const embedBtn = document.getElementById('gcal-mode-embed');
    const gridView = document.getElementById('gcal-grid-view');
    const embedView = document.getElementById('gcal-embed-view');
    const navCtrl = document.getElementById('gcal-nav-controls');

    if (gridBtn) gridBtn.className = !isEmbed ? 'px-2 py-1 rounded text-[10.5px] font-bold bg-white text-indigo-700 shadow-2xs cursor-pointer' : 'px-2 py-1 rounded text-[10.5px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer';
    if (embedBtn) embedBtn.className = isEmbed ? 'px-2 py-1 rounded text-[10.5px] font-bold bg-white text-indigo-700 shadow-2xs cursor-pointer' : 'px-2 py-1 rounded text-[10.5px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer';
    if (gridView) gridView.classList.toggle('hidden', isEmbed);
    if (embedView) embedView.classList.toggle('hidden', !isEmbed);
    if (navCtrl) navCtrl.classList.toggle('opacity-40', isEmbed);

    if (isEmbed) {
      const iframe = document.getElementById('gcal-embed-iframe');
      const embedUrl = this.calendarState.gcalData?.embedUrl;
      const gcalId = this.calendarState.gcalData?.calendarId;
      if (iframe && iframe.src === 'about:blank') {
        if (embedUrl) {
          iframe.src = `${embedUrl}&showTitle=0&showPrint=0&showTabs=1&showCalendars=1`;
        } else if (gcalId) {
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
          iframe.src = `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(gcalId)}&ctz=${encodeURIComponent(tz)}&showTitle=0&showPrint=0&showTabs=1&showCalendars=0`;
        }
      }
    }
  },

  shiftCalendarMonth(delta) {
    const dt = new Date(this.calendarState.year, this.calendarState.month + delta, 1);
    this.calendarState.year = dt.getFullYear();
    this.calendarState.month = dt.getMonth();
    const pad = n => String(n).padStart(2, '0');
    this.calendarState.selectedDate = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-01`;
    this.fetchCalendarEvents(false);
  },

  goCalendarToday() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    this.calendarState.year = now.getFullYear();
    this.calendarState.month = now.getMonth();
    this.calendarState.selectedDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    this.fetchCalendarEvents(false);
  },

  selectCalendarDate(dateStr) {
    this.calendarState.selectedDate = dateStr;
    this.renderCalendarGrid();
  },

  async fetchCalendarEvents(forceRefresh = false) {
    const y = this.calendarState.year;
    const m = this.calendarState.month;
    const pad = n => String(n).padStart(2, '0');
    const lastDay = new Date(y, m + 1, 0).getDate();
    const fromStr = `${y}-${pad(m + 1)}-01`;
    const toStr = `${y}-${pad(m + 1)}-${pad(lastDay)}`;

    try {
      const url = `/api/calendar/events?from=${fromStr}&to=${toStr}${forceRefresh ? '&refresh=1' : ''}`;
      const res = await fetch(url);
      const json = await res.json();
      this.calendarState.gcalData = json;
      this.updateCalendarStatusUI(json);
      this.renderCalendarGrid();
    } catch (err) {
      this.calendarState.gcalData = {
        configured: false,
        accessible: false,
        events: [],
        reason: `Failed to fetch calendar: ${err.message}`
      };
      this.updateCalendarStatusUI(this.calendarState.gcalData);
      this.renderCalendarGrid();
    }
  },

  updateCalendarStatusUI(gcal) {
    const badge = document.getElementById('gcal-status-badge');
    const banner = document.getElementById('gcal-notice-banner');
    const noticeText = document.getElementById('gcal-notice-text');
    const openDirect = document.getElementById('gcal-open-direct');

    if (openDirect && gcal?.openUrl) {
      openDirect.href = gcal.openUrl;
    }

    if (badge) {
      const evCount = (gcal?.events || []).length;
      if (gcal?.holidayAccessible && gcal?.personalAccessible) {
        badge.textContent = `Synced: Holidays + Google Calendar (${evCount} events)`;
        badge.className = 'ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200';
      } else if (gcal?.holidayAccessible) {
        badge.textContent = `India Festivals Synced (${evCount} holidays)`;
        badge.className = 'ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200';
      } else if (gcal?.accessible) {
        badge.textContent = `Google Calendar Synced (${evCount} events)`;
        badge.className = 'ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200';
      } else if (gcal?.configured) {
        badge.textContent = 'Google Calendar • Access Restricted';
        badge.className = 'ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200';
      } else {
        badge.textContent = 'Not Configured';
        badge.className = 'ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200';
      }
    }

    if (banner && noticeText) {
      if (gcal && !gcal.accessible && gcal.reason) {
        noticeText.textContent = gcal.reason;
        banner.classList.remove('hidden');
      } else if (gcal && gcal.accessible && !gcal.personalAccessible && gcal.reason) {
        noticeText.textContent = gcal.reason;
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }
  },

  buildOrderGcalReminderUrl(orderObj) {
    const dateKey = (orderObj.due || this.calendarState.selectedDate || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
    const dt = new Date(`${(orderObj.due || this.calendarState.selectedDate).slice(0, 10)}T00:00:00Z`);
    const nextDt = new Date(dt.getTime() + 86400000);
    const pad = n => String(n).padStart(2, '0');
    const endKey = `${nextDt.getUTCFullYear()}${pad(nextDt.getUTCMonth() + 1)}${pad(nextDt.getUTCDate())}`;
    const title = `Delivery Due: Order #${orderObj.o} (${orderObj.d}) - ${orderObj.p}`;
    const details = `Order #${orderObj.o} (${orderObj.d})\nParty: ${orderObj.p}\nQty: ${(Number(orderObj.q) || 0).toLocaleString()} m\nStatus: ${orderObj.st}`;
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${dateKey}/${endKey}&details=${encodeURIComponent(details)}`;
  },

  renderCalendarGrid() {
    const gridEl = document.getElementById('gcal-grid');
    const panelEl = document.getElementById('gcal-day-panel');
    const monthLbl = document.getElementById('gcal-month-label');
    if (!gridEl || !panelEl) return;

    const y = this.calendarState.year;
    const m = this.calendarState.month;
    const pad = n => String(n).padStart(2, '0');
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    if (monthLbl) monthLbl.textContent = `${monthNames[m]} ${y}`;

    const now = new Date();
    const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    // Map Google Calendar events by dateKey
    const gEventsByDay = {};
    const gEvents = this.calendarState.gcalData?.events || [];
    for (const ev of gEvents) {
      if (!ev.dateKey) continue;
      if (!gEventsByDay[ev.dateKey]) gEventsByDay[ev.dateKey] = [];
      gEventsByDay[ev.dateKey].push(ev);
    }

    // Map ERP Target Deliveries & Dispatches by dateKey
    const dueByDay = {};
    const dispByDay = {};
    const calOrders = (this.dashboardData && Array.isArray(this.dashboardData.calendarOrders)) ? this.dashboardData.calendarOrders : [];
    for (const ord of calOrders) {
      if (ord.due) {
        if (!dueByDay[ord.due]) dueByDay[ord.due] = [];
        dueByDay[ord.due].push(ord);
      }
      if (ord.disp) {
        if (!dispByDay[ord.disp]) dispByDay[ord.disp] = [];
        dispByDay[ord.disp].push(ord);
      }
    }

    const firstWeekday = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const cells = [];

    for (let b = 0; b < firstWeekday; b++) {
      cells.push('<div class="h-12 sm:h-20 rounded-lg bg-slate-50/60 border border-slate-100"></div>');
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${y}-${pad(m + 1)}-${pad(d)}`;
      const evList = gEventsByDay[key] || [];
      const dueList = dueByDay[key] || [];
      const dispList = dispByDay[key] || [];
      const isSelected = this.calendarState.selectedDate === key;
      const isToday = todayKey === key;
      const hasOverdue = dueList.some(x => x.st === 'OVERDUE');

      const cls = isSelected
        ? 'border-indigo-600 bg-indigo-50/50 ring-2 ring-indigo-200'
        : (isToday ? 'border-indigo-300 bg-sky-50/40 hover:bg-slate-50' : 'border-slate-200/80 bg-white hover:bg-slate-50');

      const badges = [];
      const dots = [];
      const holList = evList.filter(e => e.source === 'holiday');
      const perList = evList.filter(e => e.source !== 'holiday');
      if (holList.length > 0) {
        badges.push(`<div class="hidden sm:block px-1 py-0.2 rounded bg-purple-100 text-purple-800 text-[9px] font-bold truncate" title="${holList.map(h => h.summary).join(', ')}">${holList[0].summary}</div>`);
        dots.push(`<span class="w-1.5 h-1.5 rounded-full bg-purple-600"></span>`);
      }
      if (perList.length > 0) {
        badges.push(`<div class="hidden sm:block px-1 py-0.2 rounded bg-indigo-100 text-indigo-800 text-[9px] font-bold truncate" title="${perList[0].summary}">${perList.length} Event${perList.length > 1 ? 's' : ''}</div>`);
        dots.push(`<span class="w-1.5 h-1.5 rounded-full bg-indigo-500"></span>`);
      }
      if (dueList.length > 0) {
        badges.push(`<div class="hidden sm:block px-1 py-0.2 rounded ${hasOverdue ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'} text-[9px] font-bold truncate">${dueList.length} Due</div>`);
        dots.push(`<span class="w-1.5 h-1.5 rounded-full ${hasOverdue ? 'bg-rose-500' : 'bg-amber-500'}"></span>`);
      }
      if (dispList.length > 0) {
        badges.push(`<div class="hidden sm:block px-1 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold truncate">${dispList.length} Disp</div>`);
        dots.push(`<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>`);
      }

      cells.push(`
        <button type="button" onclick="App.selectCalendarDate('${key}')" class="h-12 sm:h-20 rounded-lg border p-1 flex flex-col justify-between text-left transition-all cursor-pointer overflow-hidden ${cls}">
          <div class="flex items-center justify-between w-full">
            <span class="text-[10.5px] sm:text-[11px] font-extrabold ${isToday ? 'px-1.5 py-0 rounded-full bg-indigo-600 text-white' : 'text-slate-700'}">${d}</span>
          </div>
          <div class="space-y-0.5 w-full overflow-hidden">
            ${badges.join('')}
            ${dots.length > 0 ? `<div class="flex sm:hidden items-center gap-0.5 flex-wrap pt-0.5">${dots.join('')}</div>` : ''}
          </div>
        </button>
      `);
    }

    gridEl.innerHTML = cells.join('');

    // Render Right-Side Day Agenda
    const selKey = this.calendarState.selectedDate;
    const selEvents = gEventsByDay[selKey] || [];
    const selDue = dueByDay[selKey] || [];
    const selDisp = dispByDay[selKey] || [];

    const addDayUrl = (() => {
      const ds = selKey.replace(/-/g, '');
      return `https://calendar.google.com/calendar/render?action=TEMPLATE&dates=${ds}/${ds}`;
    })();

    const evHtml = selEvents.length > 0
      ? selEvents.map(ev => {
          const isHol = ev.source === 'holiday';
          return `
            <div class="rounded-lg border ${isHol ? 'border-purple-200 bg-purple-50/50' : 'border-indigo-200 bg-white'} p-2 text-[11px]">
              <div class="flex items-center justify-between gap-2">
                <span class="font-bold ${isHol ? 'text-purple-900' : 'text-indigo-800'} truncate">${ev.summary}</span>
                <span class="px-1.5 py-0.2 rounded text-[9px] font-extrabold shrink-0 ${isHol ? 'bg-purple-100 text-purple-800' : 'bg-indigo-100 text-indigo-800'}">${isHol ? 'Holiday' : 'Event'}</span>
              </div>
              <div class="flex items-center justify-between text-[10px] text-slate-500 mt-0.5">
                <span>${ev.isAllDay ? 'All Day' : ev.start.slice(11, 16)}${ev.location ? ` • ${ev.location}` : ''}</span>
                ${ev.htmlLink ? `<a href="${ev.htmlLink}" target="_blank" rel="noopener noreferrer" class="text-[9.5px] font-bold text-indigo-600 hover:underline">Open</a>` : ''}
              </div>
            </div>
          `;
        }).join('')
      : '<div class="text-[10.5px] text-slate-400">No festivals or events on this exact date.</div>';

    const monthHolidays = gEvents.filter(e => e.source === 'holiday');
    const monthHolidaysHtml = monthHolidays.length > 0
      ? `<div class="pt-2 border-t border-slate-200">
           <div class="text-[10px] font-extrabold uppercase tracking-wider text-purple-800 mb-1">Festivals &amp; Holidays This Month (${monthHolidays.length})</div>
           <div class="space-y-1">
             ${monthHolidays.map(h => `
               <button type="button" onclick="App.selectCalendarDate('${h.dateKey}')" class="w-full text-left px-2 py-1 rounded-lg bg-white hover:bg-purple-50 border border-purple-100 flex items-center justify-between text-[10.5px] cursor-pointer transition-colors">
                 <span class="font-bold text-slate-800 truncate">${h.summary}</span>
                 <span class="font-mono text-[10px] text-purple-700 font-semibold shrink-0 ml-2">${h.dateKey}</span>
               </button>
             `).join('')}
           </div>
         </div>`
      : '';

    const dueHtml = selDue.length > 0
      ? selDue.slice(0, 15).map(ord => `
          <div class="rounded-lg border border-slate-200 bg-white p-2 text-[11px] flex items-center justify-between gap-2">
            <div class="min-w-0 cursor-pointer" onclick="App.openOrderJourney('${ord.d}')">
              <div class="font-bold text-slate-900 hover:text-indigo-700 truncate">#${ord.o} • ${ord.d}</div>
              <div class="text-[10px] text-slate-500 truncate">${ord.p} • ${(Number(ord.q) || 0).toLocaleString()} m</div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold ${
                ord.st === 'EARLY' ? 'bg-emerald-100 text-emerald-700' :
                (ord.st === 'DELAYED' || ord.st === 'OVERDUE' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700')
              }">${ord.st}</span>
              <a href="${this.buildOrderGcalReminderUrl(ord)}" target="_blank" rel="noopener noreferrer" class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[9px] font-bold hover:bg-indigo-100" title="Save to Google Calendar">+Cal</a>
            </div>
          </div>
        `).join('')
      : '<div class="text-[10.5px] text-slate-400">No target deliveries scheduled on this date.</div>';

    const dispHtml = selDisp.length > 0
      ? selDisp.slice(0, 10).map(ord => `
          <div class="rounded-lg border border-emerald-200 bg-emerald-50/40 p-2 text-[11px] flex items-center justify-between gap-2 cursor-pointer" onclick="App.openOrderJourney('${ord.d}')">
            <div class="min-w-0">
              <div class="font-bold text-emerald-900 truncate">#${ord.o} • ${ord.d}</div>
              <div class="text-[10px] text-emerald-700 truncate">${ord.p} • ${(Number(ord.q) || 0).toLocaleString()} m</div>
            </div>
            <span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-extrabold shrink-0">DISPATCHED</span>
          </div>
        `).join('')
      : '';

    panelEl.innerHTML = `
      <div class="flex items-center justify-between border-b border-slate-200 pb-2">
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Selected Day</span>
          <span class="text-xs font-extrabold text-slate-900">${selKey}</span>
        </div>
        <a href="${addDayUrl}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold">
          + Add on Date
        </a>
      </div>
      <div>
        <div class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 mb-1">Google Calendar Events (${selEvents.length})</div>
        <div class="space-y-1.5">${evHtml}</div>
      </div>
      <div>
        <div class="text-[10px] font-extrabold uppercase tracking-wider text-amber-800 mb-1">ERP Target Deliveries Due (${selDue.length})${selEvents.some(e => e.source === 'holiday') && selDue.length > 0 ? ' • <span class="text-rose-600">Holiday Alert</span>' : ''}</div>
        <div class="space-y-1.5">${dueHtml}</div>
      </div>
      ${selDisp.length > 0 ? `
        <div>
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-800 mb-1">ERP Dispatched (${selDisp.length})</div>
          <div class="space-y-1.5">${dispHtml}</div>
        </div>` : ''}
      ${monthHolidaysHtml}
    `;
  }
};

// Start application on DOM Ready
document.addEventListener('DOMContentLoaded', () => {
  App.init();
});
