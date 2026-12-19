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
    fromDate: '',
    toDate: ''
  },
  optionsLoaded: false,
  suggestTimer: null,
  _loadSeq: 0,
  _pendingLoads: 0,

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

    // If first visit on finished page, start with All Dates unless user explicitly saved a custom date range
    if (!localStorage.getItem('otd_filters_finished_v1')) {
      this.filters.fromDate = '';
      this.filters.toDate = '';
    }
    if (!this.filters.yearId) this.filters.yearId = 'ALL';

    this.syncControlsFromFilters();

    const searchInput = document.getElementById('fin-design-search');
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
          this.page = 1;
          this.loadData();
        }
      });

      searchInput.addEventListener('change', () => {
        const val = searchInput.value.trim();
        if (val !== this.designQuery) {
          this.designQuery = val;
          this.page = 1;
          this.loadData();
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
      this.designQuery = qParam.trim();
      if (searchInput) searchInput.value = this.designQuery;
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
        this.designQuery = s.designQuery || '';
        const searchEl = document.getElementById('fin-design-search');
        if (searchEl) searchEl.value = this.designQuery;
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
        ? 'px-2 sm:px-2.5 py-1 rounded-md bg-teal-700 text-white font-semibold cursor-pointer text-[11px]'
        : 'px-2 sm:px-2.5 py-1 rounded-md hover:text-slate-900 cursor-pointer text-[11px]';
    });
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
    this.filters.fromDate = document.getElementById('fin-from-date')?.value || '';
    this.filters.toDate = document.getElementById('fin-to-date')?.value || '';
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters, 'finished');
    this.updatePresetButtons();
    this.page = 1;
    this.loadData();
  },

  onSearchSubmit(e) {
    if (e) e.preventDefault();
    this.designQuery = (document.getElementById('fin-design-search')?.value || '').trim();
    this.page = 1;
    this.loadData();
  },

  clearSearch() {
    this.designQuery = '';
    const el = document.getElementById('fin-design-search');
    if (el) el.value = '';
    this.page = 1;
    this.loadData();
  },

  resetAllFilters() {
    this.designQuery = '';
    this.inwType = 'ALL';
    this.sortBy = 'date_desc';
    this.page = 1;
    const el = document.getElementById('fin-design-search');
    if (el) el.value = '';
    const sortEl = document.getElementById('fin-sort-by');
    if (sortEl) sortEl.value = 'date_desc';
    this.filters = {
      orderCategory: 'ALL',
      yearId: 'ALL',
      partyName: 'All',
      fabricType: 'All',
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

  async loadData({ forceRefresh = false } = {}) {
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
      if (this.designQuery) p.set('designQuery', this.designQuery);
      p.set('inwType', this.inwType || 'ALL');
      p.set('sortBy', this.sortBy || 'date_desc');
      p.set('page', String(this.page || 1));
      p.set('limit', String(this.limit || 100));
      if (forceRefresh) p.set('refresh', '1');

      const res = await fetch(`/api/finished/inward?${p.toString()}`);
      const json = await res.json();
      if (seq !== this._loadSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Cloth_Pur_Inw');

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
      console.error('Finished loadData error:', err);
      const tbody = document.getElementById('fin-tbody');
      if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-8 text-center text-rose-600 font-semibold">${this.esc(err.message)}</td></tr>`;
      const mob = document.getElementById('fin-mobile-cards');
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-rose-200 px-4 py-8 text-center text-rose-600 font-semibold">${this.esc(err.message)}</div>`;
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
    setText('kpi-fin-date-range', s.minDate && s.minDate !== '-' ? `Cloth_Pur_Inw • ${s.minDate} → ${s.maxDate}` : 'Cloth_Pur_Inw');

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
    const mob = document.getElementById('fin-mobile-cards');

    if (!this.rows || this.rows.length === 0) {
      const empty = 'No Cloth_Pur_Inw records found for the selected filters.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tbody) {
      tbody.innerHTML = this.rows.map((r, idx) => {
        const spec = [r.reed, r.pick, r.wid].some(x => Number(x) > 0)
          ? `${r.reed || '-'} × ${r.pick || '-'} × ${r.wid || '-'}"`
          : '';
        return `
          <tr class="hover:bg-teal-50/40 transition-colors cursor-pointer" onclick="FinishedSection.openRowModal(${idx})">
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-extrabold text-slate-900">#${this.esc(r.refno)}</div>
              <div class="text-[10px] text-slate-500">${this.esc(r.inwDate)}</div>
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.inwTypeBadgeCls(r.inwType)}">${this.esc(r.inwType || '-')}</span>
              <div class="text-[10px] text-slate-400 mt-0.5">${this.esc(r.year_id)}</div>
            </td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-extrabold text-indigo-700">${this.esc(r.designNo || '-')}</div>
              <div class="text-[10px] text-slate-500">${this.esc(r.vOrder || '-')}${r.fabricType ? ` • ${this.esc(r.fabricType)}` : ''}</div>
            </td>
            <td class="px-2.5 py-2 max-w-[195px] truncate font-medium text-slate-800" title="${this.esc(r.partyName)}">${this.esc(r.partyName || '-')}</td>
            <td class="px-2.5 py-2 whitespace-nowrap">
              <div class="font-semibold text-slate-800">DC: ${this.esc(r.dcNo || '-')} <span class="text-[10px] text-slate-400">(${this.esc(r.dcDate)})</span></div>
              ${r.dlyNo && r.dlyNo !== '-' ? `<div class="text-[10px] font-semibold text-teal-700">Dly: ${this.esc(r.dlyNo)}</div>` : '<div class="text-[10px] text-slate-400">—</div>'}
            </td>
            <td class="px-2.5 py-2 max-w-[210px]">
              <div class="truncate font-medium text-slate-800" title="${this.esc(r.fabricName)}">${this.esc(r.fabricName || '-')}</div>
              <div class="text-[10px] text-slate-400 truncate">Lot: ${this.esc(r.lotNo || '-')}${spec ? ` • ${this.esc(spec)}` : ''}</div>
            </td>
            <td class="px-2.5 py-2 text-right tabular-nums font-semibold">${this.fmtN(r.pcs)}</td>
            <td class="px-2.5 py-2 text-right tabular-nums font-extrabold text-teal-800 whitespace-nowrap">${this.fmtM(r.mtr)} m</td>
            <td class="px-2.5 py-2 text-right tabular-nums text-slate-500 whitespace-nowrap">${r.ordMtr > 0 ? `${this.fmtM(r.ordMtr)} m` : '—'}</td>
            <td class="px-2.5 py-2 text-right tabular-nums text-slate-700">${r.rate > 0 ? this.fmtM(r.rate) : '—'}</td>
            <td class="px-2.5 py-2 max-w-[165px]">
              ${r.remarks ? `<div class="truncate text-slate-700" title="${this.esc(r.remarks)}">${this.esc(r.remarks)}</div>` : ''}
              ${r.userName ? `<div class="text-[10px] text-slate-400 truncate">${this.esc(r.userName)}</div>` : ''}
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
            <span>DC: ${this.esc(r.dcNo || '-')}</span>
            <span>Lot: ${this.esc(r.lotNo || '-')}</span>
            <span class="truncate">${this.esc(r.fabricName || '-')}</span>
          </div>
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
    if (title) title.textContent = `Ref #${r.refno} • ${r.inwType || 'Cloth_Pur_Inw'}`;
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

        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 font-bold text-slate-800">
            All 41 Columns — dbo.Cloth_Pur_Inw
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
  },

  closeDetailModal() {
    document.getElementById('fin-detail-modal')?.classList.add('hidden');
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
