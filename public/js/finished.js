const FinishedSection = {
  rows: [],
  summary: {},
  totalMatched: 0,
  filteredTotalMtr: 0,
  filteredTotalPcs: 0,
  page: 1,
  limit: 100,
  totalPages: 1,
  inwType: 'ALL',
  sortBy: 'date_desc',
  designQuery: '',
  filters: {
    orderCategory: 'ALL',
    yearId: 'ALL',
    partyName: 'All',
    fabricType: 'All',
    merchandiser: 'All',
    fromDate: '',
    toDate: ''
  },
  optionsLoaded: false,
  suggestTimer: null,
  _loadSeq: 0,
  _pendingLoads: 0,
  _lastQuery: null,

  setLoadingBar(delta) {
    this._pendingLoads = Math.max(0, (this._pendingLoads || 0) + delta);
    const bar = document.getElementById('fin-loading-bar');
    if (bar) bar.classList.toggle('hidden', this._pendingLoads === 0);
  },

  async init() {
    // Default to All dates so the user can immediately browse the entire Cloth_Pur_Inw table (40k+ rows)
    this.filters = typeof SharedFilters !== 'undefined'
      ? SharedFilters.load('finished')
      : { orderCategory: 'ALL', yearId: 'ALL', partyName: 'All', fabricType: 'All', fromDate: '', toDate: '' };

    // If first visit on finished page in this tab, start with All Dates unless user explicitly saved a custom date range
    if (typeof SharedFilters === 'undefined' || !SharedFilters.hasSaved('finished')) {
      this.filters.fromDate = '';
      this.filters.toDate = '';
    }
    if (!this.filters.yearId) this.filters.yearId = 'ALL';
    if (!this.filters.merchandiser) this.filters.merchandiser = 'All';

    this.syncControlsFromFilters();

    const searchInput = document.getElementById('fin-design-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        const prevQ = this.designQuery;
        clearTimeout(this.suggestTimer);
        const lastToken = val.split(/[\s,;]+/).pop() || '';
        if (lastToken.length >= 2) {
          this.suggestTimer = setTimeout(() => this.fetchDesignSuggestions(lastToken), 220);
        }
        this.syncSearchQuery(val, 'fin-design-search');
        if (val === '' && prevQ !== '') {
          this.reloadActiveView(true);
        }
      });

      searchInput.addEventListener('change', () => {
        const val = searchInput.value.trim();
        if (val !== this._lastQuery) {
          this.syncSearchQuery(val, 'fin-design-search');
          this.reloadActiveView(true);
        }
      });
    }

    document.querySelectorAll('[data-fin-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setPreset(btn.dataset.finPreset, true);
      });
    });

    window.addEventListener('scroll', () => {
      const topBtn = document.getElementById('fin-scroll-top');
      if (topBtn) topBtn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });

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
    if (qParam) {
      this.syncSearchQuery(qParam.trim());
    } else {
      this.restoreState();
    }

    await Promise.all([this.loadFilterOptions(), this.loadData()]);
  },

  saveNavState() {
    try {
      const navIds = Array.from(new Set((this.rows || []).map(r => r.designNo).filter(Boolean)));
      sessionStorage.setItem('otd_orders_nav_list', JSON.stringify(navIds));
      sessionStorage.setItem('otd_last_list_page', '/finished.html');
      sessionStorage.setItem('otd_finished_state', JSON.stringify({
        designQuery: this.designQuery,
        inwType: this.inwType,
        sortBy: this.sortBy,
        page: this.page,
        limit: this.limit,
        yearId: this.filters.yearId || 'ALL'
      }));
      if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'finished');
    } catch {}
  },

  restoreState() {
    try {
      const raw = sessionStorage.getItem('otd_finished_state');
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.designQuery !== undefined) {
        this.syncSearchQuery(s.designQuery || '');
      }
      if (s.inwType) this.inwType = s.inwType;
      if (s.sortBy) {
        this.sortBy = s.sortBy;
        const sortEl = document.getElementById('fin-sort-by');
        if (sortEl) sortEl.value = this.sortBy;
      }
      if (s.limit && [100, 250, 500].includes(Number(s.limit))) {
        this.limit = Number(s.limit);
        const limEl = document.getElementById('fin-page-limit');
        if (limEl) limEl.value = String(this.limit);
      }
      if (s.page && Number(s.page) >= 1) this.page = Number(s.page);
      if (s.yearId) {
        this.filters.yearId = s.yearId;
        const yrEl = document.getElementById('fin-filter-year');
        if (yrEl) yrEl.value = this.filters.yearId;
      }
    } catch {}
  },

  goBack(event) {
    if (event) event.preventDefault();
    this.saveNavState();
    window.location.href = '/';
  },

  async loadFilterOptions() {
    if (this.optionsLoaded) return;
    try {
      const res = await fetch('/api/finished/filters');
      const json = await res.json();
      if (!json.success || !json.data) return;
      const d = json.data;
      this.populateSelect('fin-filter-year', d.yearIds || [], 'All Years', this.filters.yearId || 'ALL', 'ALL');
      this.populateSelect('fin-filter-party', d.parties || [], 'All Parties / Mills', this.filters.partyName || 'All', 'All');
      this.populateSelect('fin-filter-fabric', d.fabricTypes || [], 'All Fabric', this.filters.fabricType || 'All', 'All');
      this.populateSelect('fin-filter-merch', d.merchandisers || [], 'All Merch', this.filters.merchandiser || 'All', 'All');
      this.optionsLoaded = true;
    } catch (err) {
      console.error('Finished filter options error:', err);
    }
  },

  populateSelect(elId, items, defaultLabel, selectedVal, defaultVal = 'All') {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = `<option value="${this.escAttr(defaultVal)}">${this.esc(defaultLabel)}</option>`;
    for (const v of items) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      el.appendChild(opt);
    }
    if (selectedVal && items.includes(selectedVal)) el.value = selectedVal;
    else el.value = defaultVal;
  },

  async fetchDesignSuggestions(q) {
    try {
      const res = await fetch(`/api/designs?q=${encodeURIComponent(q)}`);
      const json = await res.json();
      const dl = document.getElementById('fin-design-datalist');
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
    setVal('fin-filter-cat', this.filters.orderCategory || 'ALL');
    setVal('fin-filter-year', this.filters.yearId || 'ALL');
    setVal('fin-filter-party', this.filters.partyName || 'All');
    setVal('fin-filter-fabric', this.filters.fabricType || 'All');
    setVal('fin-filter-merch', this.filters.merchandiser || 'All');
    setVal('fin-from-date', this.filters.fromDate || '');
    setVal('fin-to-date', this.filters.toDate || '');
    this.updatePresetButtons();
  },

  detectPreset() {
    if (!this.filters.fromDate && !this.filters.toDate) return 'all';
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
    document.querySelectorAll('[data-fin-preset]').forEach(btn => {
      const isAct = btn.dataset.finPreset === active;
      btn.className = isAct
        ? 'dd-item bg-teal-700 text-white font-semibold'
        : 'dd-item';
    });
    if (window.HeaderNav) window.HeaderNav.refreshAll();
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
    } else if (preset === 'all') {
      this.filters.fromDate = '';
      this.filters.toDate = '';
    }

    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'finished');
    this.syncControlsFromFilters();
    this.page = 1;
    if (reload) this.loadData();
  },

  onFilterChange() {
    this.filters.orderCategory = document.getElementById('fin-filter-cat')?.value || 'ALL';
    this.filters.yearId = document.getElementById('fin-filter-year')?.value || 'ALL';
    this.filters.partyName = document.getElementById('fin-filter-party')?.value || 'All';
    this.filters.fabricType = document.getElementById('fin-filter-fabric')?.value || 'All';
    this.filters.merchandiser = document.getElementById('fin-filter-merch')?.value || 'All';
    this.filters.fromDate = document.getElementById('fin-from-date')?.value || '';
    this.filters.toDate = document.getElementById('fin-to-date')?.value || '';
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'finished');
    this.updatePresetButtons();
    this.page = 1;
    this.loadData();
  },

  syncSearchQuery(val, sourceId = '') {
    const q = String(val ?? '').trim();
    this.designQuery = q;
    if (sourceId !== 'fin-design-search') {
      const el = document.getElementById('fin-design-search');
      if (el && el.value !== q) el.value = q;
    }
    return q;
  },

  reloadActiveView(resetPage = true) {
    if (typeof FinishedTransfers !== 'undefined') {
      if (FinishedTransfers.view === 'outward' && typeof FinishedOutward !== 'undefined') {
        return FinishedOutward.loadData(resetPage ? 1 : (FinishedOutward.page || 1));
      }
      if (FinishedTransfers.view === 'sales' && typeof FinishedSales !== 'undefined') {
        return FinishedSales.loadData(resetPage ? 1 : (FinishedSales.page || 1));
      }
      if (FinishedTransfers.view === 'transfers') {
        return FinishedTransfers.loadData(resetPage ? 1 : (FinishedTransfers.page || 1));
      }
    }
    if (resetPage) this.page = 1;
    return this.loadData();
  },

  onSearchSubmit(e) {
    if (e) e.preventDefault();
    const val = (document.getElementById('fin-design-search')?.value || '').trim();
    this.syncSearchQuery(val);
    this.reloadActiveView(true);
  },

  clearSearch() {
    this.syncSearchQuery('');
    this.reloadActiveView(true);
  },

  resetAllFilters() {
    this.syncSearchQuery('');
    this.inwType = 'ALL';
    this.sortBy = 'date_desc';
    this.page = 1;
    const sortEl = document.getElementById('fin-sort-by');
    if (sortEl) sortEl.value = 'date_desc';
    this.filters = {
      orderCategory: 'ALL',
      yearId: 'ALL',
      partyName: 'All',
      fabricType: 'All',
      merchandiser: 'All',
      fromDate: '',
      toDate: ''
    };
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'finished');
    this.syncControlsFromFilters();
    this.loadData();
  },

  setInwType(type) {
    this.inwType = type || 'ALL';
    this.page = 1;
    this.loadData();
  },

  onSortChange() {
    this.sortBy = document.getElementById('fin-sort-by')?.value || 'date_desc';
    this.page = 1;
    this.loadData();
  },

  onLimitChange() {
    const val = Number(document.getElementById('fin-page-limit')?.value) || 100;
    this.limit = [100, 250, 500].includes(val) ? val : 100;
    this.page = 1;
    this.loadData();
  },

  goToPage(p) {
    const target = Math.max(1, Math.min(Number(p) || 1, this.totalPages || 1));
    if (target === this.page) return;
    this.page = target;
    this.loadData();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  async loadData({ forceRefresh = false, _retry = 0 } = {}) {
    this._lastQuery = this.designQuery || '';
    const seq = ++this._loadSeq;
    this.setLoadingBar(1);

    try {
      const p = new URLSearchParams();
      if (this.filters.fromDate) p.set('fromDate', this.filters.fromDate);
      if (this.filters.toDate) p.set('toDate', this.filters.toDate);
      if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') p.set('orderCategory', this.filters.orderCategory);
      if (this.filters.yearId && this.filters.yearId !== 'ALL') p.set('yearId', this.filters.yearId);
      if (this.filters.partyName && this.filters.partyName !== 'All') p.set('partyName', this.filters.partyName);
      if (this.filters.fabricType && this.filters.fabricType !== 'All') p.set('fabricType', this.filters.fabricType);
      if (this.filters.merchandiser && this.filters.merchandiser !== 'All') p.set('merchandiser', this.filters.merchandiser);
      if (this.designQuery) p.set('designQuery', this.designQuery);
      p.set('inwType', this.inwType || 'ALL');
      p.set('sortBy', this.sortBy || 'date_desc');
      p.set('page', String(this.page || 1));
      p.set('limit', String(this.limit || 100));
      if (forceRefresh) p.set('refresh', '1');

      const res = await fetch(`/api/finished/inward?${p.toString()}`);
      const json = await res.json();
      if (seq !== this._loadSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load finished cloth inward');

      this.rows = json.rows || [];
      this.summary = json.summary || {};
      this.totalMatched = Number(json.totalMatched) || 0;
      this.filteredTotalMtr = Number(json.filteredTotalMtr) || 0;
      this.filteredTotalPcs = Number(json.filteredTotalPcs) || 0;
      this.page = Number(json.page) || 1;
      this.totalPages = Number(json.totalPages) || 1;

      this.renderKpis();
      this.renderInwTypePills();
      this.renderPagination();
      this.renderTable();
      this.saveNavState();
    } catch (err) {
      if (seq !== this._loadSeq) return;
      const msg = String(err.message || '');
      const isTransient = /connect|timeout|socket|network|failed to fetch|503/i.test(msg);
      if (_retry < 1 && isTransient) {
        await new Promise(r => setTimeout(r, 700));
        if (seq !== this._loadSeq) return;
        return this.loadData({ forceRefresh: false, _retry: _retry + 1 });
      }
      console.error('Finished loadData error:', err);
      const safeMsg = isTransient
        ? 'Temporary delay connecting to ERP server. Please retry.'
        : msg;
      const retryHtml = `<div class="flex flex-col items-center gap-2"><span>${this.esc(safeMsg)}</span><button type="button" onclick="FinishedSection.loadData({ forceRefresh: true })" class="px-3 py-1 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-bold cursor-pointer">Retry</button></div>`;
      const tbody = document.getElementById('fin-tbody');
      if (tbody) tbody.innerHTML = `<tr><td colspan="13" class="px-4 py-8 text-center text-rose-600 font-semibold">${retryHtml}</td></tr>`;
      const mob = document.getElementById('fin-mobile-cards');
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-rose-200 px-4 py-8 text-center text-rose-600 font-semibold">${retryHtml}</div>`;
    } finally {
      this.setLoadingBar(-1);
    }
  },

  renderKpis() {
    const s = this.summary || {};
    const setText = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    setText('kpi-fin-all-rows', `${this.fmtN(s.totalRows)} rows`);
    setText('kpi-fin-all-mtr', `${this.fmtM(s.totalMtr)} m`);
    setText('kpi-fin-all-pcs', `${this.fmtN(s.totalPcs)} pcs`);
    setText('kpi-fin-date-range', s.minDate && s.minDate !== '-' ? `Finished Inward • ${s.minDate} → ${s.maxDate}` : 'Finished Inward');

    const proc = s.processInward || {};
    setText('kpi-fin-proc-rows', `${this.fmtN(proc.rows)} rows`);
    setText('kpi-fin-proc-mtr', `${this.fmtM(proc.mtr)} m`);
    setText('kpi-fin-proc-pcs', `${this.fmtN(proc.pcs)} pcs`);

    const pur = s.purchaseOpening || {};
    setText('kpi-fin-pur-rows', `${this.fmtN(pur.rows)} rows`);
    setText('kpi-fin-pur-mtr', `${this.fmtM(pur.mtr)} m`);
    setText('kpi-fin-pur-pcs', `${this.fmtN(pur.pcs)} pcs`);

    const trf = s.transfers || {};
    setText('kpi-fin-trf-rows', `${this.fmtN(trf.rows)} rows`);
    setText('kpi-fin-trf-mtr', `${this.fmtM(trf.mtr)} m`);
    setText('kpi-fin-trf-pcs', `${this.fmtN(trf.pcs)} pcs`);

    const rtn = s.returnsReprocess || {};
    setText('kpi-fin-rtn-rows', `${this.fmtN(rtn.rows)} rows`);
    setText('kpi-fin-rtn-mtr', `${this.fmtM(rtn.mtr)} m`);
    setText('kpi-fin-rtn-pcs', `${this.fmtN(rtn.pcs)} pcs`);
  },

  inspStatusBadgeCls(st) {
    const k = String(st || '').toLowerCase();
    if (k === 'sold') return 'bg-emerald-100 text-emerald-900 border-emerald-300';
    if (k === 'part sold') return 'bg-teal-50 text-teal-900 border-teal-200';
    if (k === 'packed stk') return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    if (k === 'in stock' || k === 'stock') return 'bg-sky-50 text-sky-800 border-sky-200';
    if (k === 'reprocess') return 'bg-rose-50 text-rose-800 border-rose-200';
    if (k === 'bit stock') return 'bg-amber-50 text-amber-900 border-amber-200';
    if (k === 'unchecked') return 'bg-amber-100 text-amber-900 border-amber-300';
    if (k === 'mill dly' || k === 'lot trf' || k === 'process dly') return 'bg-violet-50 text-violet-800 border-violet-200';
    if (k === 'moved' || k === 'checked') return 'bg-slate-100 text-slate-700 border-slate-300';
    return 'bg-slate-50 text-slate-400 border-slate-200';
  },

  renderInspSummaryCell(r) {
    const hasChk = (Number(r.chkMtr) || 0) > 0 || (Number(r.okMtr) || 0) > 0 || (Number(r.rtnMtr) || 0) > 0 || (Number(r.bitMtr) || 0) > 0;
    const nums = [];
    if (hasChk) {
      nums.push(`<span class="text-emerald-700 font-bold">OK ${this.fmtM(r.okMtr)}</span>`);
      if ((Number(r.rtnMtr) || 0) > 0) nums.push(`<span class="text-rose-700 font-bold">R ${this.fmtM(r.rtnMtr)}</span>`);
      if ((Number(r.bitMtr) || 0) > 0) nums.push(`<span class="text-amber-700 font-bold">B ${this.fmtM(r.bitMtr)}</span>`);
      if (Math.abs(Number(r.shEx) || 0) > 0.005) nums.push(`<span class="text-slate-600 font-bold">Sh ${this.fmtM(r.shEx)}</span>`);
    }
    const st = r.inspStatus || 'Unchecked';
    const remStk = (Number(r.checkStockMtr) || 0) + (Number(r.packedStockMtr) || 0);
    const soldBadgeTxt = (Number(r.soldMtr) || 0) > 0 ? `${st} ${this.fmtM(r.soldMtr)}m` : st;
    const tipParts = [
      `Status: ${st}`,
      hasChk ? `OK: ${this.fmtM(r.okMtr)}m • Rtn: ${this.fmtM(r.rtnMtr)}m • Bit: ${this.fmtM(r.bitMtr)}m • Sh/Ex: ${this.fmtM(r.shEx)}m` : 'No checking entry yet',
      (Number(r.soldMtr) || 0) > 0 ? `Sold: ${this.fmtM(r.soldMtr)}m` : '',
      (Number(r.packedStockMtr) || 0) > 0 ? `Packed Stock: ${this.fmtM(r.packedStockMtr)}m` : '',
      (Number(r.checkStockMtr) || 0) > 0 ? `Check Stock: ${this.fmtM(r.checkStockMtr)}m` : '',
      r.inspDlyInfo ? `Delivery: ${r.inspDlyInfo}` : ''
    ].filter(Boolean).join('\n');
    return `
      <div class="leading-tight" title="${this.esc(tipParts)}">
        <div class="fin-trunc text-[9.5px] tabular-nums">${nums.length ? nums.join(' · ') : '<span class="text-slate-400">No chk</span>'}</div>
        <div class="flex items-center gap-1 mt-0.5 flex-nowrap overflow-hidden">
          <span class="inline-block px-1 py-0 rounded border text-[9px] font-extrabold whitespace-nowrap ${this.inspStatusBadgeCls(st)}">${this.esc(soldBadgeTxt)}</span>
          ${(Number(r.soldMtr) || 0) > 0 && remStk > 0.01 ? `<span class="text-[9px] font-bold text-sky-700 whitespace-nowrap">Stk ${this.fmtM(remStk)}</span>` : ''}
        </div>
      </div>`;
  },

  inwTypeShort(t) {
    const k = String(t || '').trim().toLowerCase();
    if (k === 'process inward') return 'PI';
    if (k === 'purchase') return 'PUR';
    if (k === 'opening') return 'OPN';
    if (k.includes('mill to mill')) return 'M2M';
    if (k === 'lot transfer') return 'LOT';
    if (k === 'finishing inward') return 'FI';
    if (k === 'sales return') return 'SR';
    if (k === 'process return') return 'PR';
    if (k === 'reprocess inward') return 'RPI';
    if (k === 'vendor') return 'VND';
    return String(t || '-').slice(0, 4).toUpperCase();
  },

  shortYear(y) {
    const s = String(y || '').trim();
    const m = s.match(/^(\d{4})-(\d{4})$/);
    return m ? `${m[1].slice(2)}-${m[2].slice(2)}` : s;
  },

  inwTypeBadgeCls(t) {
    const k = String(t || '').toLowerCase();
    if (k === 'process inward') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    if (k === 'purchase') return 'bg-sky-50 text-sky-800 border-sky-200';
    if (k === 'opening') return 'bg-slate-100 text-slate-700 border-slate-300';
    if (k.includes('mill') || k.includes('transfer') || k === 'finishing inward') return 'bg-violet-50 text-violet-800 border-violet-200';
    if (k.includes('return') || k.includes('reprocess')) return 'bg-rose-50 text-rose-700 border-rose-200';
    return 'bg-amber-50 text-amber-800 border-amber-200';
  },

  renderInwTypePills() {
    const wrap = document.getElementById('fin-inw-type-pills');
    const s = this.summary || {};
    const list = s.byInwType || [];
    if (wrap) {
      const allAct = this.inwType === 'ALL';
      const pills = [
        `<button type="button" onclick="FinishedSection.setInwType('ALL')" class="px-2.5 py-0.5 rounded-md ${allAct ? 'font-bold bg-slate-900 text-white' : 'font-semibold bg-slate-100 text-slate-700 border border-slate-200'} cursor-pointer">All (${this.fmtN(s.totalRows)})</button>`,
        ...list.map(it => {
          const isAct = this.inwType === it.inwType;
          const cls = isAct
            ? 'font-bold bg-teal-700 text-white'
            : `font-semibold ${this.inwTypeBadgeCls(it.inwType)} border`;
          return `<button type="button" onclick="FinishedSection.setInwType('${this.escAttr(it.inwType)}')" class="px-2.5 py-0.5 rounded-md ${cls} cursor-pointer" title="${this.fmtM(it.mtr)} m">${this.esc(it.inwType)} (${this.fmtN(it.rows)})</button>`;
        })
      ];
      wrap.innerHTML = pills.join('');
    }

    const mtrBadge = document.getElementById('fin-filtered-mtr-badge');
    if (mtrBadge) mtrBadge.textContent = `Total: ${this.fmtM(this.filteredTotalMtr)} m • ${this.fmtN(this.filteredTotalPcs)} pcs`;
    const meta = document.getElementById('fin-result-meta');
    if (meta) meta.textContent = `${this.fmtN(this.totalMatched)} rows`;
  },

  renderPagination() {
    const startIdx = this.totalMatched === 0 ? 0 : ((this.page - 1) * this.limit) + 1;
    const endIdx = Math.min(this.page * this.limit, this.totalMatched);

    const rangeEl = document.getElementById('fin-page-range-info');
    if (rangeEl) rangeEl.textContent = `Showing ${this.fmtN(startIdx)} – ${this.fmtN(endIdx)} of ${this.fmtN(this.totalMatched)} rows`;

    const pageTxt = `Page ${this.fmtN(this.page)} / ${this.fmtN(this.totalPages)}`;
    const indTop = document.getElementById('fin-page-indicator');
    if (indTop) indTop.textContent = pageTxt;
    const indBot = document.getElementById('fin-page-indicator-bot');
    if (indBot) indBot.textContent = pageTxt;

    const disablePrev = this.page <= 1;
    const disableNext = this.page >= this.totalPages;
    ['fin-btn-first', 'fin-btn-prev', 'fin-btn-prev-bot'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.disabled = disablePrev;
    });
    ['fin-btn-next', 'fin-btn-last', 'fin-btn-next-bot'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.disabled = disableNext;
    });
  },

  renderTable() {
    const tbody = document.getElementById('fin-tbody');
    const tfoot = document.getElementById('fin-tfoot');
    const mob = document.getElementById('fin-mobile-cards');

    if (!this.rows || this.rows.length === 0) {
      const empty = 'No finished cloth inward records found for the selected filters.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="13" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tfoot) {
      const s = this.rows.reduce((a, r) => {
        a.pcs += Number(r.pcs) || 0;
        a.mtr += Number(r.mtr) || 0;
        a.ok += Number(r.okMtr) || 0;
        a.rtn += Number(r.rtnMtr) || 0;
        a.bit += Number(r.bitMtr) || 0;
        a.ord += Number(r.ordMtr) || 0;
        if (Number(r.rate) > 0) a.amt += (Number(r.mtr) || 0) * (Number(r.rate) || 0);
        return a;
      }, { pcs: 0, mtr: 0, ok: 0, rtn: 0, bit: 0, ord: 0, amt: 0 });
      tfoot.innerHTML = `<tr>
        <td colspan="7" class="px-2 py-2 text-teal-950">PAGE TOTAL (${this.rows.length} rows)${this.filteredTotalMtr > s.mtr + 0.5 ? ` • Filtered: ${this.fmtM(this.filteredTotalMtr)} m` : ''}</td>
        <td class="px-1 py-2 text-right tabular-nums">${this.fmtN(s.pcs)}</td>
        <td class="px-1 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(s.mtr)} m</td>
        <td class="px-1 py-2 text-[9px] tabular-nums leading-tight"><span class="text-emerald-800">OK ${this.fmtM(s.ok)}</span>${s.rtn > 0 ? ` · <span class="text-rose-700">R ${this.fmtM(s.rtn)}</span>` : ''}${s.bit > 0 ? ` · <span class="text-amber-800">B ${this.fmtM(s.bit)}</span>` : ''}</td>
        <td class="px-1 py-2 text-right tabular-nums whitespace-nowrap">${s.ord > 0 ? this.fmtM(s.ord) : '—'}</td>
        <td class="px-1 py-2 text-right tabular-nums text-sky-900 whitespace-nowrap">${s.amt > 0 ? `₹${Math.round(s.amt).toLocaleString('en-IN')}` : '—'}</td>
        <td></td>
      </tr>`;
    }

    if (tbody) {
      tbody.innerHTML = this.rows.map((r, idx) => {
        const spec = [r.reed, r.pick, r.wid].some(x => Number(x) > 0)
          ? `${r.reed || '-'}×${r.pick || '-'}×${r.wid || '-'}"`
          : '';
        const orderMeta = `${r.vOrder || '-'}${r.fabricType ? ` • ${r.fabricType}` : ''}`;
        const dcLine = `DC: ${r.dcNo || '-'}${r.dcDate && r.dcDate !== '-' ? ` (${r.dcDate.slice(5)})` : ''}`;
        const dlyLine = r.dlyNo && r.dlyNo !== '-' ? `Dly: ${r.dlyNo}` : '—';
        const lotLine = `Lot: ${r.lotNo || '-'}${spec ? ` • ${spec}` : ''}`;
        const inwShort = this.inwTypeShort(r.inwType);
        const yrShort = this.shortYear(r.year_id);
        return `
          <tr class="hover:bg-teal-50/40 transition-colors cursor-pointer" onclick="FinishedSection.openRowModal(${idx})">
            <td>
              <div class="fin-trunc font-extrabold text-slate-900" title="#${this.esc(r.refno)}">#${this.esc(r.refno)}</div>
              <div class="fin-trunc text-[9.5px] text-slate-500" title="${this.esc(r.inwDate)}">${this.esc(r.inwDate)}</div>
            </td>
            <td title="${this.esc(r.inwType || '-')} • ${this.esc(r.year_id || '-')}">
              <div><span class="inline-block px-1.5 py-0.5 rounded border text-[9.5px] font-extrabold tracking-wide ${this.inwTypeBadgeCls(r.inwType)}">${this.esc(inwShort)}</span></div>
              <div class="fin-trunc text-[9.5px] text-slate-400 mt-0.5">${this.esc(yrShort)}</div>
            </td>
            <td>
              <div class="fin-trunc font-extrabold text-indigo-700" title="${this.esc(r.designNo || '-')}">${this.esc(r.designNo || '-')}</div>
              <div class="fin-trunc text-[9.5px] text-slate-500" title="${this.esc(orderMeta)}">${this.esc(orderMeta)}</div>
            </td>
            <td>
              ${r.merchandiser ? `<span class="fin-trunc font-bold text-slate-800" title="${this.esc(r.merchandiser)}">${this.esc(r.merchandiser)}</span>` : '<span class="text-slate-300">—</span>'}
            </td>
            <td>
              <span class="fin-trunc font-medium text-slate-800" title="${this.esc(r.partyName || '-')}">${this.esc(r.partyName || '-')}</span>
            </td>
            <td>
              <div class="fin-trunc font-semibold text-slate-800" title="${this.esc(`DC: ${r.dcNo || '-'} (${r.dcDate || '-'})`)}">${this.esc(dcLine)}</div>
              ${r.outMatched
                ? `<button type="button" onclick="event.stopPropagation(); FinishedOutward.openDetailByDc('${this.escAttr(r.dlyNo)}', '${this.escAttr(r.designNo || '')}', '')" class="fin-trunc text-left text-[9.5px] font-bold text-amber-800 hover:underline cursor-pointer" title="Sent Out: ${this.esc(r.outDcType || 'Delivery')} • ${this.esc(r.outDcDate || '-')} • ${this.fmtM(r.outMtr)} m (${this.fmtN(r.outPcs)} pcs)${r.outProcType ? ` • ${this.esc(r.outProcType)}` : ''} — Click to view Outward DC">↗ ${this.esc(r.dlyNo)} (${this.fmtM(r.outMtr)}m)</button>`
                : (String(r.inwType || '').toLowerCase() === 'reprocess inward' && (!r.dlyNo || r.dlyNo === '-')
                    ? `<div class="fin-trunc text-[9.5px] text-rose-600 font-semibold" title="No outgoing DC reference recorded">No out DC ref</div>`
                    : `<div class="fin-trunc text-[9.5px] ${r.dlyNo && r.dlyNo !== '-' ? 'font-semibold text-teal-700' : 'text-slate-400'}" title="${this.esc(dlyLine)}">${this.esc(dlyLine)}</div>`)}
            </td>
            <td>
              <div class="fin-trunc font-medium text-slate-800" title="${this.esc(r.fabricName || '-')}">${this.esc(r.fabricName || '-')}</div>
              <div class="fin-trunc text-[9.5px] text-slate-400" title="${this.esc(lotLine)}">${this.esc(lotLine)}</div>
            </td>
            <td class="text-right tabular-nums font-semibold whitespace-nowrap">${this.fmtN(r.pcs)}</td>
            <td class="text-right tabular-nums font-extrabold text-teal-800 whitespace-nowrap" title="${this.fmtM(r.mtr)} m">${this.fmtM(r.mtr)}</td>
            <td>${this.renderInspSummaryCell(r)}</td>
            <td class="text-right tabular-nums text-slate-500 whitespace-nowrap" title="${r.ordMtr > 0 ? `${this.fmtM(r.ordMtr)} m` : ''}">${r.ordMtr > 0 ? this.fmtM(r.ordMtr) : '—'}</td>
            <td class="text-right tabular-nums text-slate-700 whitespace-nowrap">${r.rate > 0 ? this.fmtM(r.rate) : '—'}</td>
            <td>
              ${r.remarks ? `<div class="fin-trunc text-slate-700" title="${this.esc(r.remarks)}">${this.esc(r.remarks)}</div>` : ''}
              ${r.userName ? `<div class="fin-trunc text-[9.5px] text-slate-400" title="${this.esc(r.userName)}">${this.esc(r.userName)}</div>` : (!r.remarks ? '<span class="text-slate-300">—</span>' : '')}
            </td>
          </tr>
        `;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = this.rows.map((r, idx) => `
        <div class="bg-white rounded-xl border border-teal-200/80 p-3 shadow-2xs space-y-1.5 cursor-pointer" onclick="FinishedSection.openRowModal(${idx})">
          <div class="flex items-center justify-between gap-2">
            <span class="font-black text-slate-900 text-xs">#${this.esc(r.refno)} • ${this.esc(r.inwDate)}</span>
            <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.inwTypeBadgeCls(r.inwType)}">${this.esc(r.inwType)}</span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="font-extrabold text-indigo-700 text-xs">${this.esc(r.designNo || '-')}</span>
            <span class="font-black text-teal-800 text-sm tabular-nums">${this.fmtM(r.mtr)} m (${this.fmtN(r.pcs)} pcs)</span>
          </div>
          <div class="text-[11px] text-slate-700 font-medium truncate">${this.esc(r.partyName || '-')}</div>
          <div class="text-[10px] text-slate-400 flex flex-wrap gap-2">
            ${r.merchandiser ? `<span class="font-bold text-slate-700">Merch: ${this.esc(r.merchandiser)}</span>` : ''}
            <span>DC: ${this.esc(r.dcNo || '-')}</span>
            <span>Lot: ${this.esc(r.lotNo || '-')}</span>
            <span class="truncate">${this.esc(r.fabricName || '-')}</span>
          </div>
          <div class="pt-1 border-t border-slate-100">${this.renderInspSummaryCell(r)}</div>
        </div>
      `).join('');
    }
  },

  openRowModal(idx) {
    const r = this.rows[idx];
    if (!r) return;

    const modal = document.getElementById('fin-detail-modal');
    const title = document.getElementById('fin-modal-title');
    const sub = document.getElementById('fin-modal-sub');
    const jLink = document.getElementById('fin-modal-journey-link');
    const body = document.getElementById('fin-modal-body');

    modal?.classList.remove('hidden');
    if (title) title.textContent = `Ref #${r.refno} • ${r.inwType || 'Finished Inward'}`;
    if (sub) sub.textContent = `${r.designNo || '-'} • ${r.partyName || '-'} • ${r.inwDate}`;
    if (jLink) {
      const hasDn = Boolean(r.designNo && r.designNo !== '-');
      jLink.href = `/order/${encodeURIComponent(r.designNo || '')}`;
      jLink.onclick = () => this.saveNavState();
      jLink.classList.toggle('hidden', !hasDn);
    }

    const fields = [
      ['year_id', r.year_id],
      ['refno', r.refno],
      ['Inwdt', r.inwDate],
      ['Inw_type', r.inwType],
      ['V_order', r.vOrder],
      ['S_order', r.sOrder],
      ['ycod', r.ycod],
      ['yname (Party)', r.partyName],
      ['DCNo', r.dcNo],
      ['Dcdt', r.dcDate],
      ['Lotno', r.lotNo],
      ['DesignNo', r.designNo],
      ['Merchandiser', r.merchandiser],
      ['Inw_Designno', r.inwDesignNo],
      ['Fabric_Name', r.fabricName],
      ['Fabric_type', r.fabricType],
      ['reed', r.reed],
      ['pick', r.pick],
      ['wid', r.wid],
      ['pin', r.pin],
      ['Pcno', r.pcs],
      ['TMtr', `${this.fmtM(r.mtr)} m`],
      ['Pcs_detail', r.pcsDetail],
      ['Ord_Mtr', `${this.fmtM(r.ordMtr)} m`],
      ['Delivery_Mtr', r.deliveryMtr],
      ['rate', r.rate],
      ['oth', r.oth],
      ['InwSkg', r.inwSkg],
      ['Dlyno', r.dlyNo],
      ['lotid', r.lotId],
      ['MaxPcNo', r.maxPcNo],
      ['PCID', r.pcid],
      ['desn', r.desn],
      ['Pcty', r.pcty],
      ['At', r.atVal],
      ['chk', r.chk],
      ['YSt_Mode', r.ystMode],
      ['YSt', r.yst],
      ['Org_sh', r.orgSh],
      ['UserId', r.userId],
      ['UserName', r.userName],
      ['remarks', r.remarks]
    ];

    if (body) {
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="rounded-xl border border-teal-200 bg-teal-50/70 p-2.5">
            <div class="text-[10px] font-bold uppercase text-teal-800">Inward Mtr (TMtr)</div>
            <div class="text-sm font-black text-teal-950 tabular-nums">${this.fmtM(r.mtr)} m</div>
          </div>
          <div class="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
            <div class="text-[10px] font-bold uppercase text-slate-500">Order Mtr (Ord_Mtr)</div>
            <div class="text-sm font-black text-slate-900 tabular-nums">${this.fmtM(r.ordMtr)} m</div>
          </div>
          <div class="rounded-xl border border-indigo-200 bg-indigo-50/70 p-2.5">
            <div class="text-[10px] font-bold uppercase text-indigo-800">Pieces (Pcno)</div>
            <div class="text-sm font-black text-indigo-950 tabular-nums">${this.fmtN(r.pcs)}</div>
          </div>
          <div class="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5">
            <div class="text-[10px] font-bold uppercase text-amber-800">Rate</div>
            <div class="text-sm font-black text-amber-950 tabular-nums">${this.fmtM(r.rate)}</div>
          </div>
        </div>

        <div id="fin-modal-outlink-wrap" class="${(r.outMatched || String(r.inwType || '').toLowerCase() === 'reprocess inward') ? '' : 'hidden'} rounded-xl border ${r.outMatched ? 'border-amber-300 bg-amber-50/70' : 'border-rose-200 bg-rose-50/50'} px-3 py-2.5">
          ${r.outMatched
            ? `<div class="flex flex-wrap items-center justify-between gap-2">
                 <div class="text-[11.5px] text-amber-950">
                   <span class="font-extrabold uppercase text-[10px] tracking-wider text-amber-800 mr-1.5">Outgoing Delivery DC Link:</span>
                   <b>${this.esc(r.dlyNo)}</b> • ${this.esc(r.outDcType || 'Process Delivery')} • ${this.esc(r.outDcDate || '-')} • <b>${this.fmtM(r.outMtr)} m</b> (${this.fmtN(r.outPcs)} pcs)${r.outMill ? ` • ${this.esc(r.outMill)}` : ''}
                   ${r.outProcType ? `<div class="text-[10.5px] text-amber-900 mt-0.5">${this.esc(r.outProcType)}</div>` : ''}
                 </div>
                 <button type="button" onclick="FinishedOutward.openDetailByDc('${this.escAttr(r.dlyNo)}', '${this.escAttr(r.designNo || '')}', '')" class="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap">View Outward DC →</button>
               </div>`
            : `<div class="text-[11px] font-semibold text-rose-800">Reprocess Inward — no outgoing delivery DC reference was recorded on this entry.</div>`}
        </div>

        <div id="fin-modal-insp-wrap" class="rounded-xl border border-indigo-200 overflow-hidden bg-white">
          <div class="px-3 py-2 bg-indigo-50 border-b border-indigo-200 flex items-center justify-between gap-2">
            <span class="font-bold text-indigo-950">Inspection &amp; Status Report (OK / Rtn / Bit / Sh-Ex)</span>
            <span class="text-[10.5px] font-semibold text-indigo-700">Lot: ${this.esc(r.lotNo || 'All')}</span>
          </div>
          <div class="px-3 py-4 text-center text-slate-400 text-[11px]">Loading piece-wise inspection &amp; lifecycle status...</div>
        </div>

        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 font-bold text-slate-800">
            Record Details (All Fields)
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 sm:gap-px bg-slate-200">
            ${fields.map(([k, v]) => `
              <div class="bg-white px-3 py-2">
                <div class="text-[10px] font-bold uppercase text-slate-400">${this.esc(k)}</div>
                <div class="text-[11.5px] font-semibold text-slate-800 break-words mt-0.5">${v !== null && v !== undefined && String(v) !== '' ? this.esc(v) : '<span class="text-slate-300">—</span>'}</div>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    if (r.designNo && r.designNo !== '-') {
      this.loadModalInspection(r.designNo, r.lotNo || '');
    }
  },

  async loadModalInspection(designNo, lotNo) {
    const wrap = document.getElementById('fin-modal-insp-wrap');
    if (!wrap) return;
    try {
      const p = new URLSearchParams({ designNo });
      if (lotNo && lotNo !== '-') p.set('lotNo', lotNo);
      const res = await fetch(`/api/finished/inspection?${p.toString()}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'Failed to load inspection');
      const d = json.data;
      const t = d.totals || {};
      const pieces = d.pieces || [];
      const curWrap = document.getElementById('fin-modal-insp-wrap');
      if (!curWrap) return;

      const kpiBox = (lbl, val, cls) => `
        <div class="rounded-lg border px-2 py-1.5 ${cls}">
          <div class="text-[9px] font-bold uppercase opacity-75">${lbl}</div>
          <div class="text-xs font-black tabular-nums mt-0.5">${val}</div>
        </div>`;

      curWrap.innerHTML = `
        <div class="px-3 py-2 bg-indigo-50 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2">
          <span class="font-bold text-indigo-950">Inspection &amp; Status Report — ${this.esc(d.designNo)}${d.lotNo ? ` • Lot ${this.esc(d.lotNo)}` : ''}</span>
          <span class="text-[10.5px] font-bold text-indigo-800">${t.checkedRollCount || 0} checked roll${(t.checkedRollCount || 0) === 1 ? '' : 's'} (${t.checkedPcs ?? pieces.filter(p => !p.isUnchecked).length} pcs) • ${t.uncheckedRollCount || 0} unchecked roll${(t.uncheckedRollCount || 0) === 1 ? '' : 's'}</span>
        </div>
        <div class="p-2.5 space-y-2.5">
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
            ${kpiBox('Roll Mtr (Inward)', `${this.fmtM(t.rollMtr)} m`, 'border-slate-300 bg-slate-100 text-slate-900')}
            ${kpiBox('Checked Mtr', `${this.fmtM(t.chkMtr)} m`, 'border-indigo-200 bg-indigo-50 text-indigo-900')}
            ${kpiBox('Uncheck Mtr', `${this.fmtM(t.unchkMtr)} m`, (Number(t.unchkMtr) || 0) > 0.01 ? 'border-amber-300 bg-amber-100 text-amber-950' : 'border-emerald-200 bg-emerald-50 text-emerald-900')}
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5">
            ${kpiBox('OK Mtrs', `${this.fmtM(t.okMtr)} m`, 'border-emerald-200 bg-emerald-50 text-emerald-900')}
            ${kpiBox('Rtn / Repro', `${this.fmtM(t.rtnMtr)} m`, 'border-rose-200 bg-rose-50 text-rose-900')}
            ${kpiBox('Bit Mtrs', `${this.fmtM(t.bitMtr)} m`, 'border-amber-200 bg-amber-50 text-amber-900')}
            ${kpiBox('Sh / Ex', `${this.fmtM(t.shEx)} m`, 'border-slate-200 bg-slate-50 text-slate-800')}
            ${kpiBox('Sold (GRA)', `${this.fmtM(t.soldMtr)} m`, 'border-emerald-300 bg-emerald-100 text-emerald-950')}
            ${kpiBox('Packed Stk', `${this.fmtM(t.packedStockMtr)} m`, 'border-indigo-200 bg-indigo-50 text-indigo-900')}
            ${kpiBox('Check Stk', `${this.fmtM(t.checkStockMtr)} m`, 'border-sky-200 bg-sky-50 text-sky-900')}
            ${kpiBox('Mill / Trf', `${this.fmtM(t.millDlyMtr)} m`, 'border-violet-200 bg-violet-50 text-violet-900')}
          </div>
          ${pieces.length === 0 ? `<div class="py-4 text-center text-slate-400 text-[11px]">Unchecked lot — no rolls recorded yet (Roll Mtr: ${this.fmtM(t.rollMtr)} m • Uncheck: ${this.fmtM(t.unchkMtr)} m pending).</div>` : `
          <div class="flex flex-wrap items-center gap-1.5 text-[10.5px] font-bold">
            <button type="button" data-insp-flt="all" onclick="FinishedSection.filterInspRows('all')"
              class="px-2.5 py-0.5 rounded-full bg-slate-900 text-white border border-slate-900 cursor-pointer">All (${t.totalRollCount || 0} rolls • ${this.fmtM(t.rollMtr)} m)</button>
            <button type="button" data-insp-flt="checked" onclick="FinishedSection.filterInspRows('checked')"
              class="px-2.5 py-0.5 rounded-full bg-white text-slate-700 border border-slate-300 hover:border-indigo-400 cursor-pointer">Checked (${t.checkedRollCount || 0} rolls / ${t.checkedPcs ?? 0} pcs • ${this.fmtM(t.chkMtr)} m)</button>
            <button type="button" data-insp-flt="unchecked" onclick="FinishedSection.filterInspRows('unchecked')"
              class="px-2.5 py-0.5 rounded-full bg-white text-amber-900 border border-amber-300 hover:bg-amber-50 cursor-pointer">Unchecked Pending (${t.uncheckedRollCount || 0} rolls • ${this.fmtM(t.unchkMtr)} m)</button>
          </div>
          <div class="overflow-x-auto max-h-72 border border-slate-200 rounded-lg">
            <table id="fin-insp-table" class="w-full text-left text-[10.5px]">
              <thead class="bg-slate-50 sticky top-0 border-b border-slate-200 text-[9.5px] uppercase text-slate-500">
                <tr>
                  <th class="px-2 py-1.5 whitespace-nowrap">Inw Date</th>
                  <th class="px-2 py-1.5 whitespace-nowrap">Chk Date</th>
                  <th class="px-2 py-1.5 whitespace-nowrap">Inw Pcno</th>
                  <th class="px-2 py-1.5 whitespace-nowrap">Check Pcno</th>
                  <th class="px-2 py-1.5 text-right whitespace-nowrap">Roll Mtr</th>
                  <th class="px-2 py-1.5 text-right whitespace-nowrap">Chk Mtr</th>
                  <th class="px-2 py-1.5 text-right whitespace-nowrap">OK Mtrs</th>
                  <th class="px-2 py-1.5 text-right whitespace-nowrap">Rtn Mtrs</th>
                  <th class="px-2 py-1.5 text-right whitespace-nowrap">Bit Mtrs</th>
                  <th class="px-2 py-1.5 text-right whitespace-nowrap">Sh/Ex</th>
                  <th class="px-2 py-1.5 whitespace-nowrap">Status</th>
                  <th class="px-2 py-1.5 whitespace-nowrap">Bale / Invoice / Remarks</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${(() => {
                  const seenRolls = new Set();
                  return pieces.map(pc => {
                    const rollKey = `${pc.lotNo || ''}|${pc.apcNo || ''}`;
                    const isFirstRoll = !pc.apcNo || pc.apcNo === '-' || !seenRolls.has(rollKey);
                    if (pc.apcNo && pc.apcNo !== '-') seenRolls.add(rollKey);
                    const rollCell = isFirstRoll
                      ? (Number(pc.inwMtr) > 0 ? this.fmtM(pc.inwMtr) : '—')
                      : `<span class="text-slate-300" title="Split from same roll (${this.fmtM(pc.inwMtr)} m)">↳</span>`;
                    const isUnchk = Boolean(pc.isUnchecked);
                    return `
                  <tr data-insp-state="${isUnchk ? 'unchecked' : 'checked'}" class="${isUnchk ? 'bg-amber-50 hover:bg-amber-100' : 'hover:bg-slate-50'}">
                    <td class="px-2 py-1 whitespace-nowrap text-slate-500">${this.esc(pc.inwDate)}</td>
                    <td class="px-2 py-1 whitespace-nowrap text-slate-500">${this.esc(pc.chkDate || '—')}</td>
                    <td class="px-2 py-1 whitespace-nowrap font-semibold text-slate-700">${this.esc(pc.apcNo)}</td>
                    <td class="px-2 py-1 whitespace-nowrap font-bold ${isUnchk ? 'text-slate-400' : 'text-slate-900'}">${this.esc(pc.pcNo)}</td>
                    <td class="px-2 py-1 text-right tabular-nums font-semibold ${isUnchk ? 'text-amber-900' : 'text-slate-700'}">${rollCell}</td>
                    <td class="px-2 py-1 text-right tabular-nums">${isUnchk ? '—' : this.fmtM(pc.chkMtr)}</td>
                    <td class="px-2 py-1 text-right tabular-nums font-bold text-emerald-700">${pc.okMtr > 0 ? this.fmtM(pc.okMtr) : '—'}</td>
                    <td class="px-2 py-1 text-right tabular-nums font-bold ${pc.rtnMtr > 0 ? 'text-rose-700' : 'text-slate-300'}">${pc.rtnMtr > 0 ? this.fmtM(pc.rtnMtr) : '—'}</td>
                    <td class="px-2 py-1 text-right tabular-nums font-bold ${pc.bitMtr > 0 ? 'text-amber-700' : 'text-slate-300'}">${pc.bitMtr > 0 ? this.fmtM(pc.bitMtr) : '—'}</td>
                    <td class="px-2 py-1 text-right tabular-nums ${Math.abs(pc.shEx) > 0.005 ? 'text-slate-800 font-bold' : 'text-slate-300'}">${Math.abs(pc.shEx) > 0.005 ? this.fmtM(pc.shEx) : '—'}</td>
                    <td class="px-2 py-1 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded border text-[9.5px] font-extrabold ${this.inspStatusBadgeCls(pc.status)}">${this.esc(pc.status)}</span></td>
                    <td class="px-2 py-1 max-w-[240px] truncate text-slate-600" title="${this.esc(pc.refInfo)}">${this.esc(pc.refInfo)}</td>
                  </tr>`;
                  }).join('');
                })()}
              </tbody>
              <tfoot class="bg-slate-50 border-t border-slate-200 font-black">
                <tr>
                  <td colspan="4" class="px-2 py-1.5 uppercase text-[9.5px] text-slate-600">Total (${t.totalRollCount || 0} rolls • ${t.checkedPcs ?? 0} chk + ${t.uncheckedRollCount || 0} pend)</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-slate-900">${this.fmtM(t.rollMtr)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtM(t.chkMtr)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-emerald-800">${this.fmtM(t.okMtr)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-rose-700">${this.fmtM(t.rtnMtr)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-amber-800">${this.fmtM(t.bitMtr)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtM(t.shEx)}</td>
                  <td colspan="2" class="px-2 py-1.5 text-[10px] font-bold ${(Number(t.unchkMtr) || 0) > 0.01 ? 'text-amber-800' : 'text-emerald-800'}">Uncheck Mtr: ${this.fmtM(t.unchkMtr)} m</td>
                </tr>
              </tfoot>
            </table>
          </div>`}
        </div>`;
    } catch (err) {
      const curWrap = document.getElementById('fin-modal-insp-wrap');
      if (curWrap) curWrap.innerHTML = `<div class="px-3 py-3 text-rose-600 text-[11px] font-semibold">Unable to load inspection details right now.</div>`;
    }
  },

  filterInspRows(mode) {
    const tbl = document.getElementById('fin-insp-table');
    if (tbl) {
      tbl.querySelectorAll('tbody tr[data-insp-state]').forEach(tr => {
        const st = tr.getAttribute('data-insp-state');
        tr.classList.toggle('hidden', mode !== 'all' && st !== mode);
      });
    }
    document.querySelectorAll('[data-insp-flt]').forEach(btn => {
      const k = btn.getAttribute('data-insp-flt');
      const act = k === mode;
      btn.className = act
        ? (k === 'unchecked'
          ? 'px-2.5 py-0.5 rounded-full bg-amber-600 text-white border border-amber-600 cursor-pointer'
          : (k === 'checked'
            ? 'px-2.5 py-0.5 rounded-full bg-indigo-700 text-white border border-indigo-700 cursor-pointer'
            : 'px-2.5 py-0.5 rounded-full bg-slate-900 text-white border border-slate-900 cursor-pointer'))
        : (k === 'unchecked'
          ? 'px-2.5 py-0.5 rounded-full bg-white text-amber-900 border border-amber-300 hover:bg-amber-50 cursor-pointer'
          : 'px-2.5 py-0.5 rounded-full bg-white text-slate-700 border border-slate-300 hover:border-indigo-400 cursor-pointer');
    });
  },

  closeDetailModal() {
    document.getElementById('fin-detail-modal')?.classList.add('hidden');
  },

  refreshActiveTab() {
    if (typeof FinishedTransfers !== 'undefined') {
      if (FinishedTransfers.view === 'outward' && typeof FinishedOutward !== 'undefined') {
        return FinishedOutward.loadData(FinishedOutward.page || 1, true);
      }
      if (FinishedTransfers.view === 'sales' && typeof FinishedSales !== 'undefined') {
        return FinishedSales.loadData(FinishedSales.page || 1, true);
      }
      if (FinishedTransfers.view === 'transfers') {
        return FinishedTransfers.loadData(FinishedTransfers.page || 1, true);
      }
    }
    return this.loadData({ forceRefresh: true });
  },

  exportCurrentCsv() {
    if (typeof FinishedTransfers !== 'undefined') {
      if (FinishedTransfers.view === 'outward' && typeof FinishedOutward !== 'undefined') {
        return FinishedOutward.exportCsv();
      }
      if (FinishedTransfers.view === 'sales' && typeof FinishedSales !== 'undefined') {
        return FinishedSales.exportCsv();
      }
      if (FinishedTransfers.view === 'transfers') {
        return FinishedTransfers.exportCsv();
      }
    }
    return this.exportCsv();
  },

  async exportCsv() {
    const btn = document.getElementById('fin-trf-export-btn');
    const prevTxt = btn ? btn.textContent : 'CSV';
    if (btn) { btn.disabled = true; btn.textContent = 'CSV…'; }
    try {
      const p = new URLSearchParams();
      if (this.filters.fromDate) p.set('fromDate', this.filters.fromDate);
      if (this.filters.toDate) p.set('toDate', this.filters.toDate);
      if (this.filters.orderCategory && this.filters.orderCategory !== 'ALL') p.set('orderCategory', this.filters.orderCategory);
      if (this.filters.yearId && this.filters.yearId !== 'ALL') p.set('yearId', this.filters.yearId);
      if (this.filters.partyName && this.filters.partyName !== 'All') p.set('partyName', this.filters.partyName);
      if (this.filters.fabricType && this.filters.fabricType !== 'All') p.set('fabricType', this.filters.fabricType);
      if (this.filters.merchandiser && this.filters.merchandiser !== 'All') p.set('merchandiser', this.filters.merchandiser);
      if (this.designQuery) p.set('designQuery', this.designQuery);
      p.set('inwType', this.inwType || 'ALL');
      p.set('sortBy', this.sortBy || 'date_desc');
      p.set('page', '1');
      p.set('limit', '50000');
      p.set('export', '1');

      const res = await fetch(`/api/finished/inward?${p.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'CSV export failed');
      const rows = json.rows || [];
      if (!rows.length) {
        alert('No Finished Cloth Inward rows to export for the current filters.');
        return;
      }
      const ce = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const headers = [
        'RefNo', 'InwardDate', 'Year', 'InwType', 'DesignNo', 'Merchandiser', 'VOrder', 'SOrder',
        'PartyName', 'DCNo', 'DCDate', 'DlyNo', 'LotNo', 'InwDesignNo', 'FabricName', 'FabricType',
        'Reed', 'Pick', 'Width', 'Pcs', 'InwardMtr', 'ChkMtr', 'OkMtr', 'RtnMtr', 'BitMtr', 'ShEx',
        'SoldMtr', 'PackedStockMtr', 'CheckStockMtr', 'InspStatus', 'OrderMtr', 'Rate', 'Remarks', 'UserName'
      ];
      const lines = [headers.map(ce).join(',')];
      for (const r of rows) {
        lines.push([
          r.refno, r.inwDate, r.year_id, r.inwType, r.designNo, r.merchandiser || '', r.vOrder, r.sOrder,
          r.partyName, r.dcNo, r.dcDate, r.dlyNo, r.lotNo, r.inwDesignNo, r.fabricName, r.fabricType,
          r.reed, r.pick, r.wid, r.pcs, r.mtr, r.chkMtr || 0, r.okMtr || 0, r.rtnMtr || 0, r.bitMtr || 0, r.shEx || 0,
          r.soldMtr || 0, r.packedStockMtr || 0, r.checkStockMtr || 0, r.inspStatus || '', r.ordMtr, r.rate, r.remarks, r.userName
        ].map(ce).join(','));
      }
      const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `finished_cloth_inward_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`CSV export failed: ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = prevTxt; }
    }
  },

  fmtN(v) {
    return (Number(v) || 0).toLocaleString('en-IN');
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
  FinishedSection.init();
});
