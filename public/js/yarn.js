const YarnDept = {
  orders: [],
  totalMatched: 0,
  kpis: {},
  counts: {},
  purchaseInward: {},
  activeFlow: 'ALL',
  sortBy: 'activity_desc',
  dateScope: 'orders',
  designQuery: '',
  filters: {},
  optionsLoaded: false,
  suggestTimer: null,
  currentDetail: null,
  _poPrintMeta: {},
  _loadSeq: 0,

  async init() {
    this.filters = typeof SharedFilters !== 'undefined' ? SharedFilters.load() : {
      orderCategory: 'ALL', orderSize: 'ALL', merchandiser: 'All', orderTakenBy: 'All', partyName: 'All', fabricType: 'All', dateType: 'both', fromDate: '', toDate: ''
    };
    this.syncControlsFromFilters();

    const searchInput = document.getElementById('yarn-design-search');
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
          this.loadData();
        }
      });

      searchInput.addEventListener('change', () => {
        const val = searchInput.value.trim();
        if (val && val !== this.designQuery) {
          this.designQuery = val;
          this.loadData();
        }
      });
    }

    document.querySelectorAll('[data-yarn-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setPreset(btn.dataset.yarnPreset, true);
      });
    });

    window.addEventListener('scroll', () => {
      const topBtn = document.getElementById('yarn-scroll-top');
      if (topBtn) topBtn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (e.key === 'Escape') {
        const poModal = document.getElementById('yarn-po-modal');
        if (poModal && !poModal.classList.contains('hidden')) {
          this.closePoModal();
        } else {
          this.closeDetailModal();
        }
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
      const navIds = (this.orders || []).map(o => o.designNo || String(o.orderNo));
      sessionStorage.setItem('otd_orders_nav_list', JSON.stringify(navIds));
      sessionStorage.setItem('otd_last_list_page', '/yarn.html');
      sessionStorage.setItem('otd_yarn_dept_state', JSON.stringify({
        designQuery: this.designQuery,
        activeFlow: this.activeFlow,
        sortBy: this.sortBy,
        dateScope: this.dateScope
      }));
      if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
    } catch {}
  },

  restoreState() {
    try {
      const raw = sessionStorage.getItem('otd_yarn_dept_state');
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.designQuery !== undefined) {
        this.designQuery = s.designQuery || '';
        const inp = document.getElementById('yarn-design-search');
        if (inp) inp.value = this.designQuery;
      }
      if (s.activeFlow) this.activeFlow = s.activeFlow;
      if (s.sortBy) {
        this.sortBy = s.sortBy;
        const sortSel = document.getElementById('yarn-sort-by');
        if (sortSel) sortSel.value = s.sortBy;
      }
      if (s.dateScope) {
        this.dateScope = s.dateScope;
        this.updateDateScopeButtons();
      }
    } catch {}
  },

  goBack(evt) {
    if (evt) evt.preventDefault();
    this.saveNavState();
    window.location.href = '/';
  },

  setDateScope(scope) {
    if (this.dateScope === scope) return;
    this.dateScope = scope;
    this.updateDateScopeButtons();
    this.loadData();
  },

  updateDateScopeButtons() {
    document.querySelectorAll('[data-date-scope]').forEach(btn => {
      const active = btn.dataset.dateScope === this.dateScope;
      btn.className = active
        ? 'dd-item bg-violet-600 text-white font-semibold'
        : 'dd-item';
    });
  },

  syncControlsFromFilters() {
    const f = this.filters || {};
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined && v !== null) el.value = v;
    };
    setVal('yarn-filter-cat', f.orderCategory || 'ALL');
    setVal('yarn-filter-size', f.orderSize || 'ALL');
    setVal('yarn-from-date', f.fromDate || '');
    setVal('yarn-to-date', f.toDate || '');
    this.highlightActivePreset();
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

    this.syncControlsFromFilters();
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
    if (reload) this.loadData();
  },

  highlightActivePreset() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmt(now);
    const monthStart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
    const yearStart = `${now.getFullYear()}-01-01`;
    const d90Start = fmt(new Date(now.getTime() - 90 * 86400000));

    let active = null;
    if (this.filters.fromDate === todayStr && this.filters.toDate === todayStr) active = 'today';
    else if (this.filters.fromDate === monthStart && this.filters.toDate === todayStr) active = 'month';
    else if (this.filters.fromDate === d90Start && this.filters.toDate === todayStr) active = '90d';
    else if (this.filters.fromDate === yearStart && this.filters.toDate === todayStr) active = 'year';

    document.querySelectorAll('[data-yarn-preset]').forEach(btn => {
      const isAct = btn.dataset.yarnPreset === active;
      btn.className = isAct
        ? 'dd-item bg-indigo-600 text-white font-semibold'
        : 'dd-item';
    });
    if (window.HeaderNav) window.HeaderNav.refreshAll();
  },

  async loadFilterOptions() {
    if (this.optionsLoaded) return;
    try {
      const res = await fetch('/api/filters');
      const json = await res.json();
      if (!json.success || !json.data) return;
      const d = json.data;
      this.populateSelect('yarn-filter-merch', d.merchandisers || [], 'All Merch', this.filters.merchandiser);
      this.populateSelect('yarn-filter-party', d.parties || [], 'All Parties', this.filters.partyName);
      this.populateSelect('yarn-filter-fabric', d.fabricTypes || [], 'All Fabric', this.filters.fabricType);
      this.optionsLoaded = true;
    } catch (err) {
      console.error('Error loading filter options:', err);
    }
  },

  populateSelect(id, items, defaultLabel, currentVal) {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = `<option value="All">${defaultLabel}</option>` +
      items.map(v => `<option value="${this.escHtml(v)}">${this.escHtml(v)}</option>`).join('');
    el.value = currentVal && items.includes(currentVal) ? currentVal : 'All';
  },

  async fetchDesignSuggestions(q) {
    try {
      const res = await fetch(`/api/designs?q=${encodeURIComponent(q)}`);
      const json = await res.json();
      if (!json.success) return;
      const dl = document.getElementById('yarn-design-datalist');
      if (!dl) return;
      dl.innerHTML = (json.data || []).slice(0, 20).map(item => {
        const dn = item.Designno || item.designNo || '';
        const party = item.pnam || item.partyName || '';
        return `<option value="${this.escHtml(dn)}">${this.escHtml(dn)}${party ? ` • ${this.escHtml(party)}` : ''}</option>`;
      }).join('');
    } catch {}
  },

  onFilterChange() {
    this.filters.orderCategory = document.getElementById('yarn-filter-cat')?.value || 'ALL';
    this.filters.orderSize = document.getElementById('yarn-filter-size')?.value || 'ALL';
    this.filters.merchandiser = document.getElementById('yarn-filter-merch')?.value || 'All';
    this.filters.partyName = document.getElementById('yarn-filter-party')?.value || 'All';
    this.filters.fabricType = document.getElementById('yarn-filter-fabric')?.value || 'All';
    this.filters.fromDate = document.getElementById('yarn-from-date')?.value || '';
    this.filters.toDate = document.getElementById('yarn-to-date')?.value || '';
    this.highlightActivePreset();
    if (typeof SharedFilters !== 'undefined') SharedFilters.save(this.filters);
    this.loadData();
  },

  onSearchSubmit(evt) {
    if (evt) evt.preventDefault();
    const inp = document.getElementById('yarn-design-search');
    this.designQuery = (inp?.value || '').trim();
    this.loadData();
  },

  clearSearch() {
    this.designQuery = '';
    const inp = document.getElementById('yarn-design-search');
    if (inp) inp.value = '';
    this.loadData();
  },

  resetAllFilters() {
    this.designQuery = '';
    this.activeFlow = 'ALL';
    this.dateScope = 'orders';
    const inp = document.getElementById('yarn-design-search');
    if (inp) inp.value = '';
    this.filters = typeof SharedFilters !== 'undefined' ? SharedFilters.reset() : {
      orderCategory: 'ALL', orderSize: 'ALL', merchandiser: 'All', orderTakenBy: 'All', partyName: 'All', fabricType: 'All', dateType: 'both', fromDate: '', toDate: ''
    };
    this.syncControlsFromFilters();
    this.updateDateScopeButtons();
    const setSel = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setSel('yarn-filter-merch', 'All');
    setSel('yarn-filter-party', 'All');
    setSel('yarn-filter-fabric', 'All');
    this.loadData();
  },

  setFlowFilter(flow) {
    this.activeFlow = flow || 'ALL';
    this.loadData();
  },

  onSortChange() {
    const sel = document.getElementById('yarn-sort-by');
    this.sortBy = sel?.value || 'activity_desc';
    this.loadData();
  },

  setLoading(loading) {
    const bar = document.getElementById('yarn-loading-bar');
    if (bar) bar.classList.toggle('hidden', !loading);
  },

  async loadData({ forceRefresh = false } = {}) {
    const seq = ++this._loadSeq;
    if (this._abortCtrl) { try { this._abortCtrl.abort(); } catch {} }
    this._abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.setLoading(true);
    try {
      const params = new URLSearchParams();
      if (typeof SharedFilters !== 'undefined') {
        SharedFilters.appendParams(params, this.filters);
      }
      if (this.designQuery) params.set('designQuery', this.designQuery);
      params.set('yarnFilter', this.activeFlow);
      params.set('sortBy', this.sortBy);
      params.set('dateScope', this.dateScope);
      params.set('limit', '350');
      if (forceRefresh) params.set('refresh', '1');

      const res = await fetch(`/api/yarn/summary?${params.toString()}`, this._abortCtrl ? { signal: this._abortCtrl.signal } : undefined);
      const json = await res.json();
      if (seq !== this._loadSeq) return;

      if (!json.success) {
        throw new Error(json.error || 'Failed to load Yarn Department data');
      }

      this.orders = json.orders || [];
      this.totalMatched = json.totalMatched ?? this.orders.length;
      this.kpis = json.kpis || {};
      this.counts = json.counts || {};
      this.purchaseInward = json.purchaseInward || {};

      this.saveNavState();
      this.renderKpis();
      this.renderFlowPills();
      this.renderViews();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (seq !== this._loadSeq) return;
      console.error('YarnDept load error:', err);
      const tbody = document.getElementById('yarn-table-tbody');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-rose-600 text-xs font-semibold">Error: ${this.escHtml(err.message)}</td></tr>`;
      }
    } finally {
      if (seq === this._loadSeq) this.setLoading(false);
    }
  },

  fmtKg(n) {
    const v = Number(n) || 0;
    return v === 0 ? '0' : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  },

  renderKpis() {
    const k = this.kpis || {};
    const pi = this.purchaseInward || {};
    const setText = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };

    setText('kpi-purchase-kg', `${this.fmtKg(pi.totalKg)} kg`);
    setText('kpi-purchase-dcs', `${pi.dcCount || 0} DCs ↗`);
    setText('kpi-grey-return-kg', `Ret: ${this.fmtKg(k.totalGreyReturnKg)} kg`);
    const topStr = (pi.topCounts || []).slice(0, 3).map(c => `${c.ycnt}: ${this.fmtKg(c.kg)}kg`).join(' • ');
    setText('kpi-purchase-top-counts', topStr || 'Store Mill Purchase Inward (Lot-wise)');

    setText('kpi-design-count', `${k.totalDesigns || 0} Designs`);
    setText('kpi-req-kg', `${this.fmtKg(k.totalRequiredKg)} kg`);

    setText('kpi-grey-out-kg', `${this.fmtKg(k.totalGreyOutwardKg)} kg`);
    const greyPills = document.getElementById('kpi-grey-dest-pills');
    if (greyPills) {
      greyPills.innerHTML = [
        `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('GREY_TO_DYEING', 'grey_out_desc')" class="px-1.5 py-0.5 rounded bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 cursor-pointer transition-colors" title="Filter Grey → Dyeing">Dyeing: ${this.fmtKg(k.greyToDyeingKg)}</button>`,
        `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('GREY_TO_WEAVER', 'grey_out_desc')" class="px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 cursor-pointer transition-colors" title="Filter Grey → Weaver">Weaver: ${this.fmtKg(k.greyToWeaverKg)}</button>`,
        `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('GREY_TO_WARPING', 'grey_out_desc')" class="px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 cursor-pointer transition-colors" title="Filter Grey → Warping">Warp: ${this.fmtKg(k.greyToWarpingKg)}</button>`,
        k.greyToOtherKg > 0 ? `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('GREY_TO_OTHER', 'grey_out_desc')" class="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer transition-colors">Other: ${this.fmtKg(k.greyToOtherKg)}</button>` : ''
      ].filter(Boolean).join('');
    }

    setText('kpi-dyed-in-kg', `${this.fmtKg(k.totalDyedInwardKg)} kg`);
    setText('kpi-dyeing-pending', `At Dyeing: ${this.fmtKg(k.dyeingPendingKg)} kg`);
    setText('kpi-dyed-short-kg', `Short: ${this.fmtKg(k.totalDyedShortKg)} kg`);

    setText('kpi-dyed-out-kg', `${this.fmtKg(k.totalDyedOutwardKg)} kg`);
    setText('kpi-dyed-bal-kg', `Store Bal: ${this.fmtKg(k.dyedStoreBalanceKg)} kg`);
    const dyedPills = document.getElementById('kpi-dyed-dest-pills');
    if (dyedPills) {
      dyedPills.innerHTML = [
        `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('DYED_TO_WEAVER', 'dyed_out_desc')" class="px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 cursor-pointer transition-colors" title="Filter Dyed → Weaver">Weaver: ${this.fmtKg(k.dyedToWeaverKg)}</button>`,
        `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('DYED_TO_WARPING', 'dyed_out_desc')" class="px-1.5 py-0.5 rounded bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200 cursor-pointer transition-colors" title="Filter Dyed → Warping">Warp: ${this.fmtKg(k.dyedToWarpingKg)}</button>`,
        k.dyedToOtherKg > 0 ? `<button type="button" onclick="event.stopPropagation(); YarnDept.navigateFromKpi('DYED_TO_OTHER', 'dyed_out_desc')" class="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer transition-colors">Other: ${this.fmtKg(k.dyedToOtherKg)}</button>` : ''
      ].filter(Boolean).join('');
    }
    this.highlightActiveKpiCard();
  },

  highlightActiveKpiCard() {
    const f = this.activeFlow || 'ALL';
    const map = {
      'yarn-kpi-card-purchase': f === 'HAS_RETURNS',
      'yarn-kpi-card-req': f === 'ALL' && this.sortBy === 'req_desc',
      'yarn-kpi-card-grey': ['HAS_GREY_OUT', 'GREY_TO_DYEING', 'GREY_TO_WEAVER', 'GREY_TO_WARPING', 'GREY_TO_OTHER'].includes(f),
      'yarn-kpi-card-dyedin': ['HAS_DYED_INWARD', 'AT_DYEING'].includes(f),
      'yarn-kpi-card-dyedout': ['DYED_OUTWARD', 'DYED_TO_WEAVER', 'DYED_TO_WARPING', 'DYED_TO_OTHER', 'HAS_DYED_BAL'].includes(f)
    };
    Object.entries(map).forEach(([id, active]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle('shadow-md', active);
      el.classList.toggle('bg-slate-50/70', active);
    });
  },

  async navigateFromKpi(flowFilter, sortMode) {
    this.activeFlow = flowFilter || 'ALL';
    if (sortMode) {
      this.sortBy = sortMode;
      const sortSel = document.getElementById('yarn-sort-by');
      if (sortSel) sortSel.value = sortMode;
    }
    await this.loadData();
    const anchor = document.getElementById('yarn-results-anchor');
    if (anchor) {
      const y = anchor.getBoundingClientRect().top + window.scrollY - 125;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  },

  async openPurchaseInwardModal() {
    const modal = document.getElementById('yarn-detail-modal');
    const title = document.getElementById('yarn-modal-title');
    const sub = document.getElementById('yarn-modal-sub');
    const body = document.getElementById('yarn-modal-body');
    const jLink = document.getElementById('yarn-modal-journey-link');

    if (!modal || !body) return;
    modal.classList.remove('hidden');
    if (title) title.textContent = 'Store Mill Purchase Inward Register';
    if (sub) sub.textContent = `${this.filters.fromDate || 'Last 30d'} → ${this.filters.toDate || 'Today'}`;
    if (jLink) jLink.classList.add('hidden');
    body.innerHTML = `<div class="py-12 text-center text-slate-400 font-medium">Loading Store Purchase Inward DCs...</div>`;

    try {
      const params = new URLSearchParams();
      if (this.filters.fromDate) params.set('fromDate', this.filters.fromDate);
      if (this.filters.toDate) params.set('toDate', this.filters.toDate);
      const res = await fetch(`/api/yarn/purchase-inward?${params.toString()}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'Failed to load Store Purchase Inward');

      const dcs = json.data.dcs || [];
      if (sub) sub.textContent = `${dcs.length} DCs • Total ${this.fmtKg(json.data.totalKg)} kg (${this.filters.fromDate || 'Last 30d'} → ${this.filters.toDate || 'Today'})`;

      if (dcs.length === 0) {
        body.innerHTML = `<div class="py-12 text-center text-slate-400">No mill purchase inward DCs found in this date range.</div>`;
        return;
      }

      // Group purchase inward DCs by Yarn Count so managers see stock per count at the top
      const countMap = new Map();
      for (const r of dcs) {
        const key = r.yarnCount || 'Other';
        if (!countMap.has(key)) countMap.set(key, { count: key, kg: 0, n: 0 });
        const g = countMap.get(key);
        g.kg += Number(r.qtyKg) || 0;
        g.n += 1;
      }
      const countGroups = Array.from(countMap.values()).sort((a, b) => b.kg - a.kg);

      body.innerHTML = `
        <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <div class="text-[10.5px] font-extrabold uppercase text-slate-600">Top Yarn Counts Purchased (${countGroups.length} Counts)</div>
          <div class="flex flex-wrap gap-1.5">
            ${countGroups.slice(0, 14).map(c => `
              <span class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[10.5px] font-bold text-slate-800">
                ${this.escHtml(c.count)} <span class="text-indigo-700 font-black">${this.fmtKg(Math.round(c.kg * 100) / 100)} kg</span> <span class="text-slate-400">(${c.n})</span>
              </span>
            `).join('')}
          </div>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-hidden bg-white">
          <div class="overflow-x-auto">
            <table class="w-full text-left text-[11px]">
              <thead class="bg-slate-100 border-b border-slate-200 text-[10px] uppercase text-slate-600">
                <tr>
                  <th class="px-2.5 py-2 whitespace-nowrap">Ref No</th>
                  <th class="px-2.5 py-2 whitespace-nowrap">Date</th>
                  <th class="px-2.5 py-2 whitespace-nowrap">Yarn Count</th>
                  <th class="px-2.5 py-2 whitespace-nowrap">Supplier / Party</th>
                  <th class="px-2.5 py-2 whitespace-nowrap">Spinning Mill</th>
                  <th class="px-2.5 py-2 whitespace-nowrap">Lot #</th>
                  <th class="px-2.5 py-2 whitespace-nowrap">Remarks</th>
                  <th class="px-2.5 py-2 whitespace-nowrap text-right">Qty (kg)</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${dcs.map(r => `
                  <tr class="hover:bg-slate-50">
                    <td class="px-2.5 py-1.5 font-bold text-slate-900 whitespace-nowrap">${this.escHtml(r.refno)}</td>
                    <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.dcDate)}</td>
                    <td class="px-2.5 py-1.5 font-semibold text-indigo-800 whitespace-nowrap">${this.escHtml(r.yarnCount)}</td>
                    <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.supplierName || '-')}</td>
                    <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.millName || '-')}</td>
                    <td class="px-2.5 py-1.5 whitespace-nowrap text-slate-500">${this.escHtml(r.lotNo || '-')}</td>
                    <td class="px-2.5 py-1.5 whitespace-nowrap text-slate-600"><span class="inline-block max-w-[180px] truncate" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks && r.remarks !== '-' ? r.remarks : '—')}</span></td>
                    <td class="px-2.5 py-1.5 whitespace-nowrap text-right font-black tabular-nums">${this.fmtKg(r.qtyKg)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<div class="py-10 text-center text-rose-600 font-semibold">${this.escHtml(err.message)}</div>`;
    }
  },

  renderFlowPills() {
    const c = this.counts || {};
    const map = {
      ALL: c.ALL ?? 0,
      GREY_TO_DYEING: c.GREY_TO_DYEING ?? 0,
      GREY_TO_WEAVER: c.GREY_TO_WEAVER ?? 0,
      GREY_TO_WARPING: c.GREY_TO_WARPING ?? 0,
      AT_DYEING: c.AT_DYEING ?? 0,
      DYED_IN_STORE: c.DYED_IN_STORE ?? 0,
      DYED_TO_WEAVER: c.DYED_TO_WEAVER ?? 0,
      DYED_TO_WARPING: c.DYED_TO_WARPING ?? 0,
      PENDING_ISSUE: c.PENDING_ISSUE ?? 0
    };
    const labels = {
      ALL: 'All',
      GREY_TO_DYEING: 'Grey → Dyeing',
      GREY_TO_WEAVER: 'Grey → Weaver',
      GREY_TO_WARPING: 'Grey → Warping',
      AT_DYEING: 'Pending Dyeing',
      DYED_IN_STORE: 'Dyed In Store',
      DYED_TO_WEAVER: 'Dyed → Weaver',
      DYED_TO_WARPING: 'Dyed → Warping',
      PENDING_ISSUE: 'No Yarn Yet'
    };

    document.querySelectorAll('[data-yarn-pill]').forEach(btn => {
      const key = btn.dataset.yarnPill;
      btn.textContent = `${labels[key] || key} (${map[key] ?? 0})`;
      const isAct = key === this.activeFlow;
      if (isAct) {
        btn.className = 'px-2.5 py-0.5 rounded-md font-bold bg-slate-900 text-white cursor-pointer shadow-2xs';
      } else {
        const clsMap = {
          GREY_TO_DYEING: 'bg-purple-50 text-purple-700 border border-purple-200',
          GREY_TO_WEAVER: 'bg-sky-50 text-sky-700 border border-sky-200',
          GREY_TO_WARPING: 'bg-amber-50 text-amber-800 border border-amber-200',
          AT_DYEING: 'bg-rose-50 text-rose-700 border border-rose-200',
          DYED_IN_STORE: 'bg-fuchsia-50 text-fuchsia-700 border border-fuchsia-200',
          DYED_TO_WEAVER: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
          DYED_TO_WARPING: 'bg-cyan-50 text-cyan-800 border border-cyan-200',
          PENDING_ISSUE: 'bg-slate-100 text-slate-600 border border-slate-200'
        };
        btn.className = `px-2.5 py-0.5 rounded-md font-semibold cursor-pointer hover:opacity-90 ${clsMap[key] || 'bg-slate-100 text-slate-700 border border-slate-200'}`;
      }
    });

    const meta = document.getElementById('yarn-result-meta');
    if (meta) meta.textContent = `${this.orders.length} / ${this.totalMatched}`;

    const activeTag = document.getElementById('yarn-kpi-active-tag');
    if (activeTag) {
      const subNames = {
        HAS_GREY_OUT: 'All Greige Outward',
        GREY_TO_OTHER: 'Grey → Other',
        HAS_DYED_INWARD: 'Has Dyed Inward',
        DYED_TO_OTHER: 'Dyed → Other',
        HAS_DYED_BAL: 'Has Dyed Store Balance',
        HAS_RETURNS: 'Has Yarn Returns'
      };
      if (subNames[this.activeFlow]) {
        activeTag.textContent = `${subNames[this.activeFlow]} ✕`;
        activeTag.classList.remove('hidden');
      } else {
        activeTag.classList.add('hidden');
      }
    }
  },

  flowBadgeHtml(stageOrOrder, labelArg) {
    const o = (stageOrOrder && typeof stageOrOrder === 'object') ? stageOrOrder : null;
    const stage = o ? o.flowStage : stageOrOrder;
    let label = o ? o.flowLabel : labelArg;
    let tip = '';

    if (o) {
      if (stage === 'DYED_OUTWARD') {
        const hasW = (o.dyedToWeaverKg || 0) > 0.01;
        const hasS = (o.dyedToWarpingKg || 0) > 0.01;
        if (hasW && hasS) label = 'At Warping & Weaving';
        else if (hasW) label = 'At Weaving';
        else if (hasS) label = 'At Warping';
        else label = 'Dyed Issued';
        tip = `Dyed Yarn issued out (${this.fmtKg(o.dyedOutwardKg)} kg)`;
      } else if (stage === 'DYED_IN_STORE') {
        label = 'Dyed Ready (Store)';
        tip = `Dyed Yarn received from dyeing (${this.fmtKg(o.dyedInwardKg)} kg), waiting to issue`;
      } else if (stage === 'DYEING_PARTIAL') {
        label = 'Dyeing Partial';
        tip = `Part received (${this.fmtKg(o.dyedInwardKg)} kg), ${this.fmtKg(o.dyeingPendingKg)} kg still at Dyeing`;
      } else if (stage === 'AT_DYEING') {
        label = 'At Dyeing Mill';
        tip = `Greige sent to Dyeing (${this.fmtKg(o.greyToDyeingKg)} kg), awaiting dyed receipt`;
      } else if (stage === 'GREY_DIRECT') {
        const hasW = (o.greyToWeaverKg || 0) > 0.01;
        const hasS = (o.greyToWarpingKg || 0) > 0.01;
        if (hasW && hasS) label = 'Grey → Warp & Weaving';
        else if (hasW) label = 'Grey → Weaving';
        else if (hasS) label = 'Grey → Warping';
        else label = 'Grey Issued';
        tip = `Greige Yarn issued directly (${this.fmtKg(o.greyOutwardKg)} kg)`;
      } else {
        label = 'Not Issued Yet';
        tip = 'No Greige or Dyed yarn issued yet';
      }
    }

    const map = {
      DYED_OUTWARD: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      DYED_IN_STORE: 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200',
      DYEING_PARTIAL: 'bg-amber-50 text-amber-800 border-amber-200',
      AT_DYEING: 'bg-rose-50 text-rose-700 border-rose-200',
      GREY_DIRECT: 'bg-sky-50 text-sky-700 border-sky-200',
      PENDING_ISSUE: 'bg-slate-100 text-slate-600 border-slate-200'
    };
    return `<span class="inline-flex items-center px-1.5 py-0.5 rounded border text-[9.5px] font-extrabold uppercase tracking-wide ${map[stage] || map.PENDING_ISSUE}"${tip ? ` title="${this.escHtml(tip)}"` : ''}>${this.escHtml(label)}</span>`;
  },

  destBadgeStyle(type) {
    const t = String(type || '').toLowerCase();
    if (t === 'dyeing') return 'bg-purple-50 text-purple-800 border-purple-200';
    if (t === 'weaver') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    if (t === 'warping/sizing') return 'bg-sky-50 text-sky-800 border-sky-200';
    if (t === 'doubling') return 'bg-amber-50 text-amber-800 border-amber-200';
    if (t === 'processor') return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  },

  poTypeForDest(destType) {
    const t = String(destType || '').toLowerCase();
    if (t.includes('dye')) return 'dyeing';
    if (t.includes('warp') || t.includes('siz')) return 'warping';
    if (t.includes('weav')) return 'weaving';
    return '';
  },

  fmtInr(val) {
    const n = Number(val) || 0;
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  },

  renderPoBadge(poNo, destType) {
    if (!poNo || poNo === '-') return '<span class="text-slate-300">—</span>';
    const poType = this.poTypeForDest(destType);
    if (!poType) {
      return `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold font-mono">${this.escHtml(poNo)}</span>`;
    }
    return `<button type="button" onclick="event.stopPropagation(); YarnDept.openPoModal('${poType}', '${this.escHtml(poNo)}')" class="px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-600 text-indigo-800 hover:text-white border border-indigo-200 hover:border-indigo-600 text-[10px] font-bold font-mono cursor-pointer transition-colors" title="Click to view full ${poType} PO details">${this.escHtml(poNo)}</button>`;
  },

  renderDestinationsHtml(dests, showPo = false) {
    if (!dests || dests.length === 0) {
      return `<span class="text-[11px] text-slate-400">—</span>`;
    }
    return dests.map(d => {
      const topParties = (d.parties || []).slice(0, 2).map(p => `${p.name} (${this.fmtKg(p.kg)}kg)`).join(', ');
      const moreCount = (d.parties || []).length > 2 ? ` +${d.parties.length - 2}` : '';
      const poList = showPo && Array.isArray(d.poNos) ? d.poNos.filter(p => p && p !== '-') : [];
      const poHtml = poList.length
        ? `<div class="flex flex-wrap items-center gap-1 mb-0.5">
            <span class="text-[9.5px] font-bold uppercase tracking-wide text-slate-500">PO:</span>
            ${poList.map(po => this.renderPoBadge(po, d.type)).join('')}
          </div>`
        : '';
      return `
        <div class="${showPo ? 'mb-2' : 'mb-1'} last:mb-0">
          ${poHtml}
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-bold ${this.destBadgeStyle(d.type)}">
            <span>${this.escHtml(d.label)}</span>
            <span class="font-black">${this.fmtKg(d.kg)} kg</span>
            <span class="opacity-70 text-[9.5px]">(${d.dcCount} DC)</span>
          </span>
          ${topParties ? `<div class="text-[10px] text-slate-500 mt-0.5 ${showPo ? '' : 'truncate max-w-[260px]'}" title="${this.escHtml(topParties + moreCount)}">${this.escHtml(topParties + moreCount)}</div>` : ''}
        </div>
      `;
    }).join('');
  },

  renderViews() {
    this.renderDesktopTable();
    this.renderMobileCards();
  },

  renderDesktopTable() {
    const tbody = document.getElementById('yarn-table-tbody');
    const tfoot = document.getElementById('yarn-table-tfoot');
    if (!tbody) return;

    if (this.orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-12 text-center text-slate-400 text-xs">No designs found for current filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      return;
    }

    if (tfoot) {
      const s = this.orders.reduce((a, o) => {
        a.ordMtr += Number(o.orderMtrs) || 0;
        a.req += Number(o.requiredKg) || 0;
        a.gOut += Number(o.greyOutwardKg) || 0;
        a.dIn += Number(o.dyedInwardKg) || 0;
        a.dOut += Number(o.dyedOutwardKg) || 0;
        a.bal += Number(o.dyedStoreBalanceKg) || 0;
        a.ret += (Number(o.greyReturnKg) || 0) + (Number(o.dyedReturnTotalKg) || 0);
        return a;
      }, { ordMtr: 0, req: 0, gOut: 0, dIn: 0, dOut: 0, bal: 0, ret: 0 });
      tfoot.innerHTML = `<tr>
        <td class="px-3 py-2">TOTAL (${this.orders.length} designs) • ${this.fmtKg(s.ordMtr)} m</td>
        <td class="px-3 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtKg(s.req)} kg</td>
        <td class="px-3 py-2 tabular-nums whitespace-nowrap">Grey Out: ${this.fmtKg(s.gOut)} kg</td>
        <td class="px-3 py-2 text-right tabular-nums text-purple-900 whitespace-nowrap">${this.fmtKg(s.dIn)} kg</td>
        <td class="px-3 py-2 tabular-nums whitespace-nowrap">Dyed Out: ${this.fmtKg(s.dOut)} kg</td>
        <td class="px-3 py-2 text-right tabular-nums whitespace-nowrap"><div>Bal: ${this.fmtKg(s.bal)} kg</div><div class="text-[9.5px] text-amber-800">Ret: ${this.fmtKg(s.ret)} kg</div></td>
        <td></td>
      </tr>`;
    }

    tbody.innerHTML = this.orders.map(o => {
      const balClass = o.dyedStoreBalanceKg > 0.5 ? 'text-emerald-700 font-bold' : (o.dyedStoreBalanceKg < -0.5 ? 'text-rose-600 font-bold' : 'text-slate-500');
      const totalReturns = Math.round((o.greyReturnKg + o.dyedReturnTotalKg) * 100) / 100;
      return `
        <tr class="hover:bg-indigo-50/35 transition-colors align-top">
          <td class="px-3 py-2.5 whitespace-nowrap">
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="YarnDept.openDetailModal('${this.escHtml(o.designNo)}')" class="text-xs font-black text-indigo-700 hover:text-indigo-900 hover:underline cursor-pointer">${this.escHtml(o.designNo)}</button>
              ${this.flowBadgeHtml(o)}
            </div>
            <div class="text-[10.5px] text-slate-500 mt-0.5 truncate max-w-[210px]" title="${this.escHtml(o.partyName)}">#${o.orderNo} • ${this.escHtml(o.partyName)}</div>
            <div class="text-[10px] text-slate-400">${this.escHtml(o.fabricType)} • ${this.fmtKg(o.orderMtrs)} m • PO ${this.escHtml(o.poDate)}</div>
          </td>

          <td class="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
            <div class="text-xs font-extrabold text-slate-900">${this.fmtKg(o.requiredKg)} <span class="text-[10px] font-normal text-slate-400">kg</span></div>
            ${(o.warpReqKg > 0 || o.weftReqKg > 0)
              ? `<div class="text-[9.5px] text-slate-500 mt-0.5">W:${this.fmtKg(o.warpReqKg)} / F:${this.fmtKg(o.weftReqKg)}</div>`
              : ''}
          </td>

          <td class="px-3 py-2.5">
            <div class="flex items-center gap-2 mb-1">
              <span class="text-xs font-black text-slate-900 tabular-nums">${this.fmtKg(o.greyOutwardKg)} kg</span>
              ${o.lastGreyOutDate ? `<span class="text-[9.5px] text-slate-400">(${this.escHtml(o.lastGreyOutDate)})</span>` : ''}
            </div>
            ${this.renderDestinationsHtml(o.greyDestinations)}
          </td>

          <td class="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
            <div class="text-xs font-black ${o.dyedInwardKg > 0 ? 'text-purple-700' : 'text-slate-400'}">${this.fmtKg(o.dyedInwardKg)} kg</div>
            ${o.dyeingPendingKg > 0.5
              ? `<div class="text-[10px] font-bold text-rose-600 mt-0.5">Pending Dye: ${this.fmtKg(o.dyeingPendingKg)} kg</div>`
              : ''}
            ${o.dyedShortKg > 0.1
              ? `<div class="text-[9.5px] text-slate-500">Short: ${this.fmtKg(o.dyedShortKg)} kg</div>`
              : ''}
          </td>

          <td class="px-3 py-2.5">
            <div class="flex items-center gap-2 mb-1">
              <span class="text-xs font-black text-slate-900 tabular-nums">${this.fmtKg(o.dyedOutwardKg)} kg</span>
              ${o.lastDyedOutDate ? `<span class="text-[9.5px] text-slate-400">(${this.escHtml(o.lastDyedOutDate)})</span>` : ''}
            </div>
            ${this.renderDestinationsHtml(o.dyedDestinations)}
          </td>

          <td class="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
            <div class="text-[11px] ${balClass}">Dyed Bal: ${this.fmtKg(o.dyedStoreBalanceKg)} kg</div>
            ${totalReturns > 0
              ? `<div class="text-[10px] font-semibold text-amber-700 mt-0.5">Ret: ${this.fmtKg(totalReturns)} kg</div>`
              : `<div class="text-[10px] text-slate-400 mt-0.5">Ret: 0</div>`}
          </td>

          <td class="px-3 py-2.5 text-right whitespace-nowrap">
            <div class="inline-flex items-center gap-1">
              <button type="button" onclick="YarnDept.openDetailModal('${this.escHtml(o.designNo)}')" class="px-2 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[10.5px] font-bold cursor-pointer transition-colors">DCs</button>
              <a href="/order/${encodeURIComponent(o.designNo || o.orderNo)}" onclick="YarnDept.saveNavState()" class="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10.5px] font-bold border border-slate-200 transition-colors">→</a>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  },

  renderMobileCards() {
    const box = document.getElementById('yarn-mobile-cards');
    if (!box) return;

    if (this.orders.length === 0) {
      box.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">No designs found for current filters.</div>`;
      return;
    }

    box.innerHTML = this.orders.map(o => `
      <article class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <button type="button" onclick="YarnDept.openDetailModal('${this.escHtml(o.designNo)}')" class="text-sm font-black text-indigo-700 cursor-pointer">${this.escHtml(o.designNo)}</button>
              ${this.flowBadgeHtml(o)}
            </div>
            <p class="text-[11px] text-slate-500 truncate mt-0.5">#${o.orderNo} • ${this.escHtml(o.partyName)} • ${this.escHtml(o.fabricType)} (${this.fmtKg(o.orderMtrs)}m)</p>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" onclick="YarnDept.openDetailModal('${this.escHtml(o.designNo)}')" class="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold cursor-pointer">DCs</button>
            <a href="/order/${encodeURIComponent(o.designNo || o.orderNo)}" onclick="YarnDept.saveNavState()" class="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-bold border border-slate-200">→</a>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2 text-[11px]">
          <div class="rounded-lg bg-slate-50 border border-slate-200 p-2">
            <div class="text-[9.5px] font-bold uppercase text-slate-500">Req / Greige Out</div>
            <div class="font-black text-slate-900 mt-0.5">${this.fmtKg(o.requiredKg)} / ${this.fmtKg(o.greyOutwardKg)} kg</div>
            <div class="mt-1">${this.renderDestinationsHtml(o.greyDestinations)}</div>
          </div>

          <div class="rounded-lg bg-purple-50/40 border border-purple-200/70 p-2">
            <div class="text-[9.5px] font-bold uppercase text-purple-800">Dyed In / Out</div>
            <div class="font-black text-purple-900 mt-0.5">${this.fmtKg(o.dyedInwardKg)} / ${this.fmtKg(o.dyedOutwardKg)} kg</div>
            <div class="mt-1">${this.renderDestinationsHtml(o.dyedDestinations)}</div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100 text-[10.5px]">
          <span class="font-semibold text-rose-600">At Dyeing: ${this.fmtKg(o.dyeingPendingKg)} kg</span>
          <span class="font-semibold text-emerald-700">Dyed Bal: ${this.fmtKg(o.dyedStoreBalanceKg)} kg</span>
          <span class="font-semibold text-amber-700">Returns: ${this.fmtKg(o.greyReturnKg + o.dyedReturnTotalKg)} kg</span>
        </div>
      </article>
    `).join('');
  },

  async openDetailModal(designNo) {
    const modal = document.getElementById('yarn-detail-modal');
    const title = document.getElementById('yarn-modal-title');
    const sub = document.getElementById('yarn-modal-sub');
    const body = document.getElementById('yarn-modal-body');
    const jLink = document.getElementById('yarn-modal-journey-link');

    if (!modal || !body) return;
    modal.classList.remove('hidden');
    if (title) title.textContent = `${designNo} • Yarn Flow & DCs`;
    if (sub) sub.textContent = 'Loading...';
    if (jLink) {
      jLink.classList.remove('hidden');
      jLink.href = `/order/${encodeURIComponent(designNo)}`;
    }
    body.innerHTML = `<div class="py-12 text-center text-slate-400 font-medium">Loading Greige & Dyed Yarn DCs...</div>`;

    try {
      const res = await fetch(`/api/yarn/design/${encodeURIComponent(designNo)}`);
      const json = await res.json();
      if (!json.success || !json.data) {
        throw new Error(json.error || 'No yarn records found');
      }
      this.currentDetail = json.data;
      this.renderDetailModalContent(json.data);
    } catch (err) {
      body.innerHTML = `<div class="py-10 text-center text-rose-600 font-semibold">${this.escHtml(err.message)}</div>`;
    }
  },

  closeDetailModal() {
    const modal = document.getElementById('yarn-detail-modal');
    if (modal) modal.classList.add('hidden');
  },

  renderDetailModalContent(data) {
    const o = data.order || {};
    const s = data.summary || {};
    const sub = document.getElementById('yarn-modal-sub');
    const body = document.getElementById('yarn-modal-body');
    if (sub) {
      sub.textContent = `#${o.orderNo || '-'} • ${o.partyName || ''} • ${o.fabricType || ''} (${this.fmtKg(o.orderMtrs)} m)`;
    }
    if (!body) return;

    const dcTable = (rows, cols) => {
      if (!rows || rows.length === 0) {
        return `<div class="px-3 py-4 text-center text-slate-400 text-[11px]">No DC entries found</div>`;
      }
      return `
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>${cols.map(c => `<th class="px-2.5 py-1.5 whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''}">${c.label}</th>`).join('')}</tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${rows.map(r => `<tr class="hover:bg-slate-50">${cols.map(c => `<td class="px-2.5 py-1.5 whitespace-nowrap ${c.align === 'right' ? 'text-right tabular-nums font-bold' : ''}">${c.render(r)}</td>`).join('')}</tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
    };

    const greyTakenTotal = (data.dyedInwardDcs || []).reduce((sum, r) => sum + (Number(r.ordQtyKg) || 0), 0);
    const greyToDyeTotal = Number(s.greyToDyeingKg) || 0;
    const greyBalTotal = greyToDyeTotal > 0 ? Math.round((greyToDyeTotal - greyTakenTotal) * 100) / 100 : 0;
    const dyedShortTotal = Number(s.dyedShortKg) || 0;

    body.innerHTML = `
      <!-- Top Summary Tiles -->
      <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        <div class="rounded-lg bg-slate-50 border border-slate-200 p-2">
          <div class="text-[9.5px] font-bold text-slate-500 uppercase">Required (BOM)</div>
          <div class="text-sm font-black text-slate-900 mt-0.5">${this.fmtKg(s.requiredKg)} kg</div>
        </div>
        <div class="rounded-lg bg-amber-50 border border-amber-200 p-2">
          <div class="text-[9.5px] font-bold text-amber-800 uppercase">Greige Outward</div>
          <div class="text-sm font-black text-slate-900 mt-0.5">${this.fmtKg(s.greyOutwardKg)} kg</div>
        </div>
        <div class="rounded-lg bg-purple-50 border border-purple-200 p-2">
          <div class="text-[9.5px] font-bold text-purple-800 uppercase">Grey → Dyeing</div>
          <div class="text-sm font-black text-purple-900 mt-0.5">${this.fmtKg(s.greyToDyeingKg)} kg</div>
        </div>
        <div class="rounded-lg bg-fuchsia-50 border border-fuchsia-200 p-2">
          <div class="text-[9.5px] font-bold text-fuchsia-800 uppercase">Dyed Inward</div>
          <div class="text-sm font-black text-fuchsia-900 mt-0.5">${this.fmtKg(s.dyedInwardKg)} kg</div>
          ${greyTakenTotal > 0 ? `<div class="text-[9.5px] font-semibold text-fuchsia-700 tabular-nums mt-0.5">Taken: ${this.fmtKg(greyTakenTotal)} kg</div>` : ''}
        </div>
        <div class="rounded-lg bg-rose-50 border border-rose-200 p-2">
          <div class="text-[9.5px] font-bold text-rose-700 uppercase">Grey Bal @ Dyeing</div>
          <div class="text-sm font-black text-rose-800 mt-0.5">${this.fmtKg(greyTakenTotal > 0 ? greyBalTotal : s.dyeingPendingKg)} kg</div>
          ${dyedShortTotal > 0 ? `<div class="text-[9.5px] font-semibold text-rose-600 tabular-nums mt-0.5">Loss: ${this.fmtKg(dyedShortTotal)} kg</div>` : ''}
        </div>
        <div class="rounded-lg bg-emerald-50 border border-emerald-200 p-2">
          <div class="text-[9.5px] font-bold text-emerald-800 uppercase">Dyed Outward</div>
          <div class="text-sm font-black text-emerald-900 mt-0.5">${this.fmtKg(s.dyedOutwardKg)} kg</div>
        </div>
        <div class="rounded-lg bg-indigo-50 border border-indigo-200 p-2">
          <div class="text-[9.5px] font-bold text-indigo-800 uppercase">Dyed Store Bal</div>
          <div class="text-sm font-black text-indigo-900 mt-0.5">${this.fmtKg(s.dyedStoreBalanceKg)} kg</div>
        </div>
      </div>

      <!-- Full PO Summary Section (Dyeing / Warping-Sizing / Weaving) with nested DC rows -->
      ${this.renderPoSummarySection(data)}

      <!-- Beam Received Entries (design-wide summary across Warping/Sizing & Weaving) -->
      ${this.renderBeamReceivedSection(data)}

      ${(() => {
        const pd = data.poDetails || {};
        const hasPos = ((pd.dyeing || []).length + (pd.warping || []).length + (pd.weaving || []).length) > 0;
        if (hasPos) return '';
        return `
      <!-- Fallback flat DC tables when no POs exist for this design -->
      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-2 bg-amber-50 border-b border-amber-200 font-extrabold text-amber-900 text-xs">
          Greige Yarn Outward DCs (${(data.greyOutwardDcs || []).length}) — Dyeing / Weaver / Warping / Other
        </div>
        ${dcTable(data.greyOutwardDcs, [
          { label: 'DC No', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</span>` },
          { label: 'Date', render: r => this.escHtml(r.dcDate) },
          { label: 'Went To', render: r => `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.destBadgeStyle(r.deliveryType)}">${this.escHtml(r.deliveryType)}</span>` },
          { label: 'PO No', render: r => this.renderPoBadge(r.poNo, r.deliveryType) },
          { label: 'Party / Mill / Weaver', render: r => `<span class="inline-block max-w-[175px] truncate align-bottom" title="${this.escHtml(r.partyName)}">${this.escHtml(r.partyName)}</span>` },
          { label: 'Count', render: r => this.escHtml(r.yarnCount) },
          { label: 'Color', render: r => this.escHtml(r.color) },
          { label: 'Lot #', render: r => this.escHtml(r.lotNo) },
          { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[150px] truncate text-slate-600 align-bottom" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
          { label: 'Qty (kg)', align: 'right', render: r => this.fmtKg(r.qtyKg) }
        ])}
      </div>

      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-2 bg-purple-50 border-b border-purple-200 font-extrabold text-purple-900 text-xs">
          Dyed Yarn Inward DCs (${(data.dyedInwardDcs || []).length}) — Received from Dyeing
        </div>
        ${this.renderDyeingLossSummary(data.dyedInwardDcs || [], (data.greyOutwardDcs || []).filter(r => String(r.deliveryType || '').toLowerCase().includes('dye')))}
        ${dcTable(data.dyedInwardDcs, [
          { label: 'Ref / Out DC', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</span>` },
          { label: 'Date', render: r => this.escHtml(r.dcDate) },
          { label: 'PO No', render: r => this.renderPoBadge(r.poNo, 'dyeing') },
          { label: 'Dyeing Mill', render: r => `<span class="inline-block max-w-[175px] truncate align-bottom" title="${this.escHtml(r.partyName)}">${this.escHtml(r.partyName)}</span>` },
          { label: 'Count', render: r => this.escHtml(r.yarnCount) },
          { label: 'Shade / Color', render: r => this.escHtml(r.color) },
          { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[150px] truncate text-slate-600 align-bottom" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
          { label: 'Grey Taken', align: 'right', render: r => this.fmtKg(r.ordQtyKg) },
          { label: 'Recd (kg)', align: 'right', render: r => `<span class="text-purple-700">${this.fmtKg(r.qtyKg)}</span>` },
          { label: 'Short (kg)', align: 'right', render: r => r.shortKg > 0 ? `<span class="text-rose-600">${this.fmtKg(r.shortKg)}</span>` : '0' },
          { label: 'Loss %', align: 'right', render: r => this.lossPctBadge(r.shortKg, r.ordQtyKg) }
        ])}
      </div>

      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-2 bg-emerald-50 border-b border-emerald-200 font-extrabold text-emerald-900 text-xs">
          Dyed Yarn Outward DCs (${(data.dyedOutwardDcs || []).length}) — Issued to Weaver / Warping / Other
        </div>
        ${dcTable(data.dyedOutwardDcs, [
          { label: 'DC No', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</span>` },
          { label: 'Date', render: r => this.escHtml(r.dcDate) },
          { label: 'Went To', render: r => `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.destBadgeStyle(r.deliveryType)}">${this.escHtml(r.deliveryType)}</span>` },
          { label: 'PO No', render: r => this.renderPoBadge(r.poNo, r.deliveryType) },
          { label: 'Weaver / Warper Name', render: r => `<span class="inline-block max-w-[185px] truncate align-bottom" title="${this.escHtml(r.partyName)}">${this.escHtml(r.partyName)}</span>` },
          { label: 'Count', render: r => this.escHtml(r.yarnCount) },
          { label: 'Shade / Color', render: r => this.escHtml(r.color) },
          { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[150px] truncate text-slate-600 align-bottom" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
          { label: 'Qty (kg)', align: 'right', render: r => `<span class="text-emerald-700">${this.fmtKg(r.qtyKg)}</span>` }
        ])}
      </div>`;
      })()}

      <!-- BOM Requirements & Returns (full-width so Count, Color & Qty stay visible without horizontal clip) -->
      <div class="space-y-3">
        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-2 bg-slate-100 border-b border-slate-200 font-extrabold text-slate-800 text-xs">
            BOM Requirement (${(data.requirements || []).length})
          </div>
          ${dcTable(data.requirements, [
            { label: 'Type', render: r => this.escHtml(r.yarnType) },
            { label: 'Count / Yarn', render: r => this.escHtml(r.yarnName) },
            { label: 'Color', render: r => this.escHtml(r.color) },
            { label: 'Req (kg)', align: 'right', render: r => this.fmtKg(r.reqKg) }
          ])}
        </div>

        ${(() => {
          const pd = data.poDetails || {};
          const hasPos = ((pd.dyeing || []).length + (pd.warping || []).length + (pd.weaving || []).length) > 0;
          if (hasPos) return '';
          const allRet = data.returns || [];
          if (!allRet.length) return '';
          const procOrder = ['Dyeing', 'Warping/Sizing', 'Weaver', 'Doubling', 'Processor'];
          const buckets = new Map();
          for (const r of allRet) {
            const k = (r.returnFrom || 'Other').trim() || 'Other';
            if (!buckets.has(k)) buckets.set(k, []);
            buckets.get(k).push(r);
          }
          const keys = Array.from(buckets.keys()).sort((a, b) => {
            const ia = procOrder.indexOf(a), ib = procOrder.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
          });
          return keys.map(k => {
            const rows = buckets.get(k);
            return `<div class="rounded-xl border border-rose-200 overflow-hidden bg-white">
              <div class="px-3 py-2 bg-rose-50 border-b border-rose-200 font-extrabold text-rose-800 text-xs">${this.escHtml(k)} Returns (${rows.length})</div>
              ${this.buildReturnTable(rows)}
            </div>`;
          }).join('');
        })()}
      </div>
    `;
  },

  renderPoSummarySection(data) {
    const pd = (data && data.poDetails) || {};
    const dyeing = pd.dyeing || [];
    const warping = pd.warping || [];
    const weaving = pd.weaving || [];
    const total = dyeing.length + warping.length + weaving.length;
    if (!total) return '';

    const normPo = (v) => String(v || '').trim().toLowerCase();
    const greyOut = data.greyOutwardDcs || [];
    const dyedIn = data.dyedInwardDcs || [];
    const dyedOut = data.dyedOutwardDcs || [];
    const pb = data.poBills || {};
    const dyeBills = pb.dyeing || [];
    const warpBills = pb.warping || [];
    const weaveBills = pb.weaving || [];
    const allBeams = data.beamReceived || [];
    const allReturns = data.returns || [];

    const sumKg = (arr) => arr.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0);
    this._poPrintMeta = {};

    const buildBeamRows = (beams, scopeId) => this.buildBeamReceivedTable(beams, scopeId || 'po');
    const buildReturnRows = (rets) => this.buildReturnTable(rets);

    const buildBillRows = (bills, billType) => {
      if (!bills || !bills.length) {
        return `<div class="px-3 py-2.5 text-[11px] text-slate-400">No bills entered against this PO yet.</div>`;
      }
      const totQty = bills.reduce((s, b) => s + (Number(b.qty) || 0), 0);
      const totLineAmt = bills.reduce((s, b) => s + (Number(b.lineAmt) || 0), 0);
      const totGst = bills.reduce((s, b) => s + (Number(b.gstAmt) || 0), 0);
      const totTds = bills.reduce((s, b) => s + (Number(b.tdsAmt) || 0), 0);
      const totNet = bills.reduce((s, b) => s + (Number(b.nettAmt) || 0), 0);
      const totPay = bills.reduce((s, b) => s + (Number(b.totPayAmt) || 0), 0);
      const qtyUnit = billType === 'dyeing' ? 'kg' : 'm';
      const qtyLabel = billType === 'dyeing' ? 'Qty (kg)' : (billType === 'warping' ? 'Siz Mtr' : 'OK Mtr');
      const refLabel = billType === 'dyeing' ? 'Party DC' : (billType === 'warping' ? 'DC Nos' : 'Lot #');
      const showItemCol = billType !== 'weaving';

      return `
        <div class="px-3 py-1.5 bg-indigo-50/40 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
          <span class="font-extrabold text-indigo-950">${bills.length} Bill${bills.length === 1 ? '' : 's'} • ${this.fmtKg(totQty)} ${qtyUnit}</span>
          <div class="flex flex-wrap items-center gap-2 font-bold tabular-nums text-slate-700">
            <span>Taxable: <b class="text-slate-900">${this.fmtInr(totLineAmt)}</b></span>
            <span>GST: <b class="text-slate-900">${this.fmtInr(totGst)}</b></span>
            <span>TDS: <b class="text-rose-700">${this.fmtInr(totTds)}</b></span>
            <span>Net: <b class="text-indigo-800">${this.fmtInr(totNet)}</b></span>
            <span>Payable: <b class="text-emerald-800">${this.fmtInr(totPay)}</b></span>
          </div>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Bill No</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Bill Date</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">${refLabel}</th>
                ${showItemCol ? '<th class="px-2.5 py-1.5 whitespace-nowrap">Count / Color</th>' : ''}
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">${qtyLabel}</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Rate</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Amt (Order)</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">GST</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">TDS</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Net Amt</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Payable</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-center">Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${bills.map(b => {
                const itemsTxt = [
                  ...(b.counts || []),
                  ...(b.colors || [])
                ].join(' • ');
                const rateTxt = (b.rates && b.rates.length)
                  ? `₹${b.rates.map(r => this.fmtKg(r)).join('/')}`
                  : '—';
                const statusBadge = b.billPass
                  ? '<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[9.5px] font-bold">Passed</span>'
                  : '<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[9.5px] font-bold">Pending</span>';
                return `<tr class="hover:bg-slate-50">
                  <td class="px-2.5 py-1.5 whitespace-nowrap font-bold text-slate-900 font-mono">${this.escHtml(b.billNo)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(b.billDate)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap"><span class="inline-block max-w-[140px] truncate align-bottom text-slate-600" title="${this.escHtml(b.refSub || '')}">${this.escHtml(b.refSub || '—')}</span></td>
                  ${showItemCol ? `<td class="px-2.5 py-1.5 whitespace-nowrap"><span class="inline-block max-w-[170px] truncate align-bottom" title="${this.escHtml(itemsTxt)}">${this.escHtml(itemsTxt || '—')}</span></td>` : ''}
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-semibold">${this.fmtKg(b.qty)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums text-slate-600">${rateTxt}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-semibold text-slate-900">${this.fmtInr(b.lineAmt)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums text-slate-600">${this.fmtInr(b.gstAmt)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums text-rose-600">${this.fmtInr(b.tdsAmt)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-bold text-indigo-800">${this.fmtInr(b.nettAmt)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-bold text-emerald-800">${this.fmtInr(b.totPayAmt)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-center">${statusBadge}</td>
                </tr>`;
              }).join('')}
            </tbody>
            <tfoot class="bg-slate-50 border-t border-slate-200">
              <tr>
                <td colspan="${showItemCol ? 4 : 3}" class="px-2.5 py-1.5 text-[10px] font-bold uppercase text-slate-500">Total (${bills.length} bill${bills.length === 1 ? '' : 's'})</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-slate-900">${this.fmtKg(totQty)} ${qtyUnit}</td>
                <td class="px-2.5 py-1.5"></td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-slate-900">${this.fmtInr(totLineAmt)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-bold text-slate-700">${this.fmtInr(totGst)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-bold text-rose-700">${this.fmtInr(totTds)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-indigo-900">${this.fmtInr(totNet)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-emerald-900">${this.fmtInr(totPay)}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>`;
    };

    const buildOutCountSummary = (rows, totalKg, isGreige) => {
      if (!rows.length || (!isGreige && rows.length < 2)) return '';
      const m = new Map();
      for (const r of rows) {
        const cnt = String(r.yarnCount || '').trim() || '—';
        if (!m.has(cnt)) m.set(cnt, { count: cnt, colors: new Set(), dcs: new Set(), rows: 0, qtyKg: 0 });
        const e = m.get(cnt);
        if (r.color && r.color !== '-') e.colors.add(String(r.color).trim());
        if (r.Dly_Dcno) e.dcs.add(String(r.Dly_Dcno).trim());
        e.rows += 1;
        e.qtyKg += Number(r.qtyKg) || 0;
      }
      const list = Array.from(m.values()).sort((a, b) => b.qtyKg - a.qtyKg);
      const uniqueAllDcs = new Set(rows.map(r => String(r.Dly_Dcno || '').trim()).filter(Boolean)).size;
      const titleLabel = isGreige ? 'Count-Wise Greige Sent Summary' : 'Count-Wise Sent Summary';
      return `
        <div class="p-2.5 bg-amber-50/35 border-b border-slate-200">
          <div class="bg-white rounded-lg border border-amber-200 overflow-hidden">
            <div class="px-2.5 py-1 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-[10px]">
              <span class="font-extrabold uppercase tracking-wide text-amber-900">${titleLabel} (${list.length} count${list.length === 1 ? '' : 's'})</span>
              <span class="font-bold text-amber-800 tabular-nums">${uniqueAllDcs} DC${uniqueAllDcs === 1 ? '' : 's'} • ${rows.length} split row${rows.length === 1 ? '' : 's'} • ${this.fmtKg(totalKg)} kg</span>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[10.5px]">
                <thead class="text-[9.5px] uppercase text-slate-400 border-b border-slate-100">
                  <tr>
                    <th class="px-2.5 py-1">Count</th>
                    <th class="px-2.5 py-1">Color</th>
                    <th class="px-2.5 py-1 text-center">DC Splits</th>
                    <th class="px-2.5 py-1 text-right">Total Qty (kg)</th>
                    <th class="px-2.5 py-1 text-right">Share %</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${list.map(it => {
                    const dcCnt = it.dcs.size;
                    const splitTxt = it.rows > dcCnt
                      ? `${dcCnt} DC${dcCnt === 1 ? '' : 's'} (${it.rows} rows)`
                      : `${dcCnt} DC${dcCnt === 1 ? '' : 's'}`;
                    const pct = totalKg > 0 ? ((it.qtyKg / totalKg) * 100).toFixed(1) + '%' : '—';
                    const colTxt = Array.from(it.colors).join(', ') || '—';
                    return `<tr class="hover:bg-amber-50/30">
                      <td class="px-2.5 py-1 font-bold text-slate-900 whitespace-nowrap">${this.escHtml(it.count)}</td>
                      <td class="px-2.5 py-1 text-slate-600 whitespace-nowrap">${this.escHtml(colTxt)}</td>
                      <td class="px-2.5 py-1 text-center whitespace-nowrap"><span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9.5px] font-bold tabular-nums">${splitTxt}</span></td>
                      <td class="px-2.5 py-1 text-right tabular-nums font-extrabold text-slate-900">${this.fmtKg(it.qtyKg)}</td>
                      <td class="px-2.5 py-1 text-right tabular-nums font-semibold text-slate-500">${pct}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
                <tfoot class="bg-slate-50 border-t border-slate-200">
                  <tr>
                    <td colspan="2" class="px-2.5 py-1 text-[9.5px] font-bold uppercase text-slate-500">Total</td>
                    <td class="px-2.5 py-1 text-center text-[10px] font-bold text-slate-700 tabular-nums">${uniqueAllDcs} DC${uniqueAllDcs === 1 ? '' : 's'} (${rows.length} rows)</td>
                    <td class="px-2.5 py-1 text-right tabular-nums font-black text-slate-900">${this.fmtKg(totalKg)} kg</td>
                    <td class="px-2.5 py-1 text-right tabular-nums font-bold text-slate-600">100.0%</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>`;
    };

    const buildOutRows = (rows, showLot = true) => {
      if (!rows.length) {
        return `<div class="px-3 py-2.5 text-[11px] text-slate-400">No DC entries linked to this PO yet.</div>`;
      }
      const totalKg = sumKg(rows);
      return `
        ${buildOutCountSummary(rows, totalKg, showLot)}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>
                <th class="px-2.5 py-1.5 whitespace-nowrap">DC No</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Date</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Party / Mill / Weaver</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Count</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Color</th>
                ${showLot ? '<th class="px-2.5 py-1.5 whitespace-nowrap">Lot #</th>' : ''}
                <th class="px-2.5 py-1.5 whitespace-nowrap">Remarks</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Qty (kg)</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${rows.map(r => `<tr class="hover:bg-slate-50">
                <td class="px-2.5 py-1.5 whitespace-nowrap font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.dcDate)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap"><span class="inline-block max-w-[200px] truncate align-bottom" title="${this.escHtml(r.partyName)}">${this.escHtml(r.partyName)}</span></td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.yarnCount)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.color)}</td>
                ${showLot ? `<td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.lotNo || '-')}</td>` : ''}
                <td class="px-2.5 py-1.5 whitespace-nowrap">${(r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[180px] truncate text-slate-600 align-bottom" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>'}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-bold text-slate-900">${this.fmtKg(r.qtyKg)}</td>
              </tr>`).join('')}
            </tbody>
            <tfoot class="bg-slate-50 border-t border-slate-200">
              <tr>
                <td colspan="${showLot ? 7 : 6}" class="px-2.5 py-1.5 text-[10px] font-bold uppercase text-slate-500">Total (${rows.length} DC row${rows.length === 1 ? '' : 's'})</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-slate-900">${this.fmtKg(totalKg)} kg</td>
              </tr>
            </tfoot>
          </table>
        </div>`;
    };

    const buildInRows = (rows, sentRows = []) => {
      const sentArr = Array.isArray(sentRows) ? sentRows : [];
      if (!rows.length) {
        const sentTot = sumKg(sentArr);
        return `
          ${sentTot > 0 ? `<div class="px-3 py-2 bg-amber-50/40 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-bold tabular-nums">
            <span class="text-amber-900">Sent: ${this.fmtKg(sentTot)} kg</span>
            <span class="text-slate-700">Grey Taken: 0 kg</span>
            <span class="text-rose-700">Grey Balance: ${this.fmtKg(sentTot)} kg</span>
            <span class="text-purple-800">Recd: 0 kg</span>
          </div>` : ''}
          <div class="px-3 py-2.5 text-[11px] text-slate-400">No dyed yarn received against this PO yet.</div>`;
      }
      const totOrd = rows.reduce((s, r) => s + (Number(r.ordQtyKg) || 0), 0);
      const totRec = sumKg(rows);
      const totShort = rows.reduce((s, r) => s + (Number(r.shortKg) || 0), 0);
      return `
        ${this.renderDyeingLossSummary(rows, sentArr)}
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Ref / Out DC</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Date</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Dyeing Mill</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Count</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Shade / Color</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap">Remarks</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Grey Taken</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Recd (kg)</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Short</th>
                <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Loss %</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${rows.map(r => `<tr class="hover:bg-slate-50">
                <td class="px-2.5 py-1.5 whitespace-nowrap font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.dcDate)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap"><span class="inline-block max-w-[190px] truncate align-bottom" title="${this.escHtml(r.partyName)}">${this.escHtml(r.partyName)}</span></td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.yarnCount)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${this.escHtml(r.color)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap">${(r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[160px] truncate text-slate-600 align-bottom" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>'}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums">${this.fmtKg(r.ordQtyKg)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-bold text-purple-700">${this.fmtKg(r.qtyKg)}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums font-bold ${r.shortKg > 0 ? 'text-rose-600' : 'text-slate-400'}">${r.shortKg > 0 ? this.fmtKg(r.shortKg) : '0'}</td>
                <td class="px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums">${this.lossPctBadge(r.shortKg, r.ordQtyKg)}</td>
              </tr>`).join('')}
            </tbody>
            <tfoot class="bg-slate-50 border-t border-slate-200">
              <tr>
                <td colspan="6" class="px-2.5 py-1.5 text-[10px] font-bold uppercase text-slate-500">Total (${rows.length} inward row${rows.length === 1 ? '' : 's'})</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-slate-900">${this.fmtKg(totOrd)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-purple-800">${this.fmtKg(totRec)} kg</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black text-rose-600">${this.fmtKg(totShort)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums font-black">${this.lossPctBadge(totShort, totOrd)}</td>
              </tr>
            </tfoot>
          </table>
        </div>`;
    };

    const renderPoCard = (po, idx, typeLabel, badgeCls, headBg, metricLine, subLine, sentRows, recdRows = null, billRows = [], ratePill = '', rateLinesHtml = '', beamRows = null, returnRows = []) => {
      const cardKey = `${po.poType}-${idx}`;
      const sentKg = sumKg(sentRows);
      const recdKg = recdRows ? sumKg(recdRows) : 0;
      const retKg = sumKg(returnRows || []);
      const beamMtrs = beamRows ? beamRows.reduce((s, b) => s + (Number(b.mtrs) || 0), 0) : 0;
      const recdOrdKg = recdRows ? recdRows.reduce((s, r) => s + (Number(r.ordQtyKg) || 0), 0) : 0;
      const greyBalKg = recdRows ? Math.round((sentKg - recdOrdKg) * 100) / 100 : 0;
      const recdShortKg = recdRows ? recdRows.reduce((s, r) => s + (Number(r.shortKg) || 0), 0) : 0;
      const lossPctVal = recdOrdKg > 0 ? ((recdShortKg / recdOrdKg) * 100) : null;
      const lossPillCls = lossPctVal === null
        ? ''
        : (lossPctVal >= 5 ? 'bg-rose-100 text-rose-800 border border-rose-200'
          : (lossPctVal >= 4 ? 'bg-amber-100 text-amber-900 border border-amber-200'
            : 'bg-emerald-100 text-emerald-900 border border-emerald-200'));
      const billAmt = (billRows || []).reduce((s, b) => s + (Number(b.lineAmt) || 0), 0);
      const billPillHtml = billRows.length
        ? `<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-bold tabular-nums">Bills: ${billRows.length} • ${this.fmtInr(billAmt)}</span>`
        : `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-semibold">Bills: 0</span>`;
      const retPillHtml = (returnRows && returnRows.length)
        ? `<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200 text-[10px] font-bold tabular-nums">Ret: ${this.fmtKg(retKg)} kg (${returnRows.length})</span>`
        : '';
      const beamPillHtml = beamRows !== null
        ? (beamRows.length
          ? `<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 border border-sky-200 text-[10px] font-bold tabular-nums">Beams: ${beamRows.length} • ${this.fmtKg(beamMtrs)} m</span>`
          : `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-semibold">Beams: 0</span>`)
        : '';

      const pillsHtml = recdRows
        ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold tabular-nums">Sent: ${this.fmtKg(sentKg)} kg (${sentRows.length})</span>
           <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[10px] font-bold tabular-nums">Grey Taken: ${this.fmtKg(recdOrdKg)} kg</span>
           <span class="px-1.5 py-0.5 rounded ${greyBalKg > 0 ? 'bg-rose-100 text-rose-800 border border-rose-200' : 'bg-emerald-100 text-emerald-900 border border-emerald-200'} text-[10px] font-bold tabular-nums">Grey Bal: ${this.fmtKg(greyBalKg)} kg</span>
           <span class="px-1.5 py-0.5 rounded bg-purple-100 text-purple-900 text-[10px] font-bold tabular-nums">Recd: ${this.fmtKg(recdKg)} kg (${recdRows.length})</span>
           ${lossPctVal !== null ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-extrabold tabular-nums ${lossPillCls}">Loss: ${lossPctVal.toFixed(2)}%</span>` : ''}
           ${retPillHtml}
           ${billPillHtml}`
        : `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold tabular-nums">DCs: ${sentRows.length} • ${this.fmtKg(sentKg)} kg</span>
           ${beamPillHtml}
           ${retPillHtml}
           ${billPillHtml}`;

      const printTitle = recdRows
        ? 'Print (B&W Continuous A4): 1. Dyeing PO Rate → 2. Dyed Received → 3. Greige Sent → Returns → Bills'
        : (beamRows !== null
          ? 'Print (B&W Continuous A4): 1. PO Rate → 2. Sent DCs → 3. Beam Received → Returns → Bills'
          : 'Print (B&W Continuous A4): 1. PO Rate → 2. Sent DCs → Returns → Bills');
      const tabsHtml = `<div class="px-2.5 py-1.5 bg-white border-b border-slate-200 flex flex-wrap items-center gap-1.5">
        <button type="button" data-po-tab-btn="${cardKey}:sent" onclick="YarnDept.switchPoCardTab('${cardKey}', 'sent')"
          class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-600 text-white cursor-pointer transition-colors">
          ${recdRows ? `Greige Sent DCs (${sentRows.length})` : `Sent DCs (${sentRows.length})`}
        </button>
        ${recdRows ? `<button type="button" data-po-tab-btn="${cardKey}:recd" onclick="YarnDept.switchPoCardTab('${cardKey}', 'recd')"
          class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-purple-50 hover:text-purple-800 cursor-pointer transition-colors">
          Dyed Received DCs (${recdRows.length})
        </button>` : ''}
        ${beamRows !== null ? `<button type="button" data-po-tab-btn="${cardKey}:beams" onclick="YarnDept.switchPoCardTab('${cardKey}', 'beams')"
          class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors">
          Beam Received (${beamRows.length})
        </button>` : ''}
        <button type="button" data-po-tab-btn="${cardKey}:returns" onclick="YarnDept.switchPoCardTab('${cardKey}', 'returns')"
          class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors">
          Returns (${(returnRows || []).length})
        </button>
        <button type="button" data-po-tab-btn="${cardKey}:bills" onclick="YarnDept.switchPoCardTab('${cardKey}', 'bills')"
          class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-800 cursor-pointer transition-colors">
          Bills (${billRows.length})
        </button>
        <button type="button" onclick="YarnDept.printPoCard('${cardKey}')"
          class="ml-auto inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-bold bg-slate-900 hover:bg-indigo-700 text-white cursor-pointer transition-colors shadow-2xs"
          title="${printTitle}">
          <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6v-8z"/>
          </svg>
          <span>Print</span>
        </button>
      </div>`;

      this._poPrintMeta[cardKey] = {
        typeLabel,
        poNo: po.poNo,
        poDate: po.poDate,
        partyName: po.partyName,
        ratePill,
        metricLine,
        hasRecd: Boolean(recdRows),
        hasBeams: beamRows !== null,
        returnCount: (returnRows || []).length,
        po
      };

      return `
        <div class="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div class="px-3 py-2 ${headBg} border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-1.5 py-0.5 rounded text-[9.5px] font-extrabold uppercase border ${badgeCls}">${typeLabel}</span>
                <span class="font-mono font-black text-slate-900 text-[12px]">${this.escHtml(po.poNo)}</span>
                <span class="text-[10.5px] font-semibold text-slate-500">${this.escHtml(po.poDate)}</span>
                <span class="text-[11px] font-bold text-slate-800">• ${this.escHtml(po.partyName)}</span>
                ${ratePill ? `<span class="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-extrabold tabular-nums">Rate: ${this.escHtml(ratePill)}</span>` : ''}
              </div>
              <div class="flex items-center gap-1.5 flex-wrap mt-1">
                <span class="text-[10.5px] font-semibold text-slate-700">${metricLine}</span>
                ${subLine ? `<span class="text-[10px] text-slate-500 truncate max-w-[460px]" title="${this.escHtml(subLine)}">— ${subLine}</span>` : ''}
              </div>
              ${rateLinesHtml}
            </div>
            <div class="flex items-center gap-1.5 flex-wrap shrink-0">
              ${pillsHtml}
              <button type="button" onclick="YarnDept.togglePoCardBody('${cardKey}')" data-po-toggle="${cardKey}"
                class="px-2 py-1 rounded-md bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-bold cursor-pointer">
                Hide
              </button>
            </div>
          </div>
          <div id="po-card-body-${cardKey}">
            ${tabsHtml}
            <div id="po-tab-pane-${cardKey}-sent">
              ${buildOutRows(sentRows, !recdRows ? false : true)}
            </div>
            ${recdRows ? `<div id="po-tab-pane-${cardKey}-recd" class="hidden">${buildInRows(recdRows, sentRows)}</div>` : ''}
            ${beamRows !== null ? `<div id="po-tab-pane-${cardKey}-beams" class="hidden">${buildBeamRows(beamRows, `po-${cardKey}`)}</div>` : ''}
            <div id="po-tab-pane-${cardKey}-returns" class="hidden">${buildReturnRows(returnRows)}</div>
            <div id="po-tab-pane-${cardKey}-bills" class="hidden">${buildBillRows(billRows, po.poType)}</div>
          </div>
        </div>`;
    };

    const rateUnit = (rp) => {
      const s = String(rp || '').toLowerCase();
      if (s.includes('mtr') || s.includes('meter')) return '/mtr';
      if (s.includes('kg')) return '/kg';
      if (s.includes('pick')) return '/pick';
      if (s.includes('beam')) return '/beam';
      return rp ? ` ${rp}` : '';
    };
    const rateSummary = (vals, unit) => {
      const uniq = Array.from(new Set((vals || []).map(v => Number(v) || 0).filter(v => v > 0))).sort((a, b) => a - b);
      if (!uniq.length) return '';
      return uniq.length === 1
        ? `₹${this.fmtKg(uniq[0])}${unit}`
        : `₹${this.fmtKg(uniq[0])}–${this.fmtKg(uniq[uniq.length - 1])}${unit}`;
    };

    const cards = [
      ...dyeing.map((p, i) => {
        const k = normPo(p.poNo);
        const sentRows = greyOut.filter(r => normPo(r.poNo) === k);
        const recdRows = dyedIn.filter(r => normPo(r.poNo) === k);
        const billRows = dyeBills.filter(b => normPo(b.poNo) === k);
        const returnRows = allReturns.filter(r => normPo(r.poNo) === k);
        const rPill = rateSummary(p.items.map(it => it.rate), '/kg');
        const rateChips = p.items.map(it =>
          `<span class="px-1.5 py-0.5 rounded bg-white border border-fuchsia-200 text-[10px] font-semibold text-slate-700 whitespace-nowrap">${this.escHtml(it.yarnCount)} <span class="text-fuchsia-800">(${this.escHtml(it.color)})</span> • <b class="text-slate-900 tabular-nums">₹${this.fmtKg(it.rate)}/kg</b> <span class="text-slate-400">(${this.fmtKg(it.totQty)} kg)</span></span>`
        ).join('');
        const rateLinesHtml = rateChips ? `<div class="flex flex-wrap gap-1 mt-1.5">${rateChips}</div>` : '';
        return renderPoCard(
          p, i, 'Dyeing PO',
          'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200',
          'bg-fuchsia-50/45',
          `${this.fmtKg(p.totalQtyKg)} kg • ${p.items.length} line${p.items.length === 1 ? '' : 's'} • Net ${this.fmtInr(p.nettAmt)}`,
          '',
          sentRows, recdRows, billRows, rPill, rateLinesHtml, null, returnRows
        );
      }),
      ...warping.map((p, i) => {
        const k = normPo(p.poNo);
        const sentRows = [
          ...greyOut.filter(r => normPo(r.poNo) === k),
          ...dyedOut.filter(r => normPo(r.poNo) === k)
        ];
        const billRows = warpBills.filter(b => normPo(b.poNo) === k);
        const beamRows = allBeams.filter(b => normPo(b.ordNo) === k);
        const returnRows = allReturns.filter(r => normPo(r.poNo) === k);
        const firstUnit = rateUnit(p.items[0]?.ratePer);
        const rPill = rateSummary(p.items.map(it => it.rate), firstUnit);
        const rateChips = p.items.map(it =>
          `<span class="px-1.5 py-0.5 rounded bg-white border border-sky-200 text-[10px] font-semibold text-slate-700 whitespace-nowrap">${this.escHtml(it.yarnCount || it.yType || 'Warp')} • <b class="text-slate-900 tabular-nums">₹${this.fmtKg(it.rate)}${this.escHtml(rateUnit(it.ratePer))}</b>${it.weaverName && it.weaverName !== '-' ? ` <span class="text-slate-400">→ ${this.escHtml(it.weaverName)}</span>` : ''}</span>`
        ).join('');
        const rateLinesHtml = rateChips ? `<div class="flex flex-wrap gap-1 mt-1.5">${rateChips}</div>` : '';
        return renderPoCard(
          p, i, 'Warping PO',
          'bg-sky-50 text-sky-800 border-sky-200',
          'bg-sky-50/45',
          `PO: ${this.fmtKg(p.warpMtrs || p.weftMtrs)} m • ${p.items.length} line${p.items.length === 1 ? '' : 's'} • ${p.loomType || '—'}`,
          `Reed ${p.reed} × Pick ${p.pick} • Ends ${p.warpEnds}`,
          sentRows, null, billRows, rPill, rateLinesHtml, beamRows, returnRows
        );
      }),
      ...weaving.map((p, i) => {
        const k = normPo(p.poNo);
        const rateVal = p.coolyType === 'Per Pick' ? (p.coolyPick || p.coolyMtr) : (p.coolyMtr || p.coolyPick);
        const rateTxt = p.coolyType === 'Per Pick' ? `₹${this.fmtKg(rateVal)}/pick` : `₹${this.fmtKg(rateVal)}/mtr`;
        const sentRows = [
          ...greyOut.filter(r => normPo(r.poNo) === k),
          ...dyedOut.filter(r => normPo(r.poNo) === k)
        ];
        const billRows = weaveBills.filter(b => normPo(b.poNo) === k);
        const beamRows = allBeams.filter(b => normPo(b.weaOrdNo) === k);
        const returnRows = allReturns.filter(r => normPo(r.poNo) === k);
        return renderPoCard(
          p, i, 'Weaving PO',
          'bg-emerald-50 text-emerald-800 border-emerald-200',
          'bg-emerald-50/45',
          `${this.fmtKg(p.orderMtr)} m • ${this.fmtKg(p.totalTkg)} kg`,
          `${p.items.map(it => `${it.yarnCount} (${it.color})`).slice(0, 3).join(', ')}${p.items.length > 3 ? ` +${p.items.length - 3}` : ''}`,
          sentRows, null, billRows, rateTxt, '', beamRows, returnRows
        );
      })
    ].join('');

    const knownPos = new Set([...dyeing, ...warping, ...weaving].map(p => normPo(p.poNo)));
    const unlinkedOut = [...greyOut, ...dyedOut].filter(r => !r.poNo || r.poNo === '-' || !knownPos.has(normPo(r.poNo)));
    const unlinkedIn = dyedIn.filter(r => !r.poNo || r.poNo === '-' || !knownPos.has(normPo(r.poNo)));
    const unlinkedReturns = allReturns.filter(r => !r.poNo || r.poNo === '-' || !knownPos.has(normPo(r.poNo)));
    const unlinkedBeams = allBeams.filter(b =>
      (!b.ordNo || b.ordNo === '-' || !knownPos.has(normPo(b.ordNo))) &&
      (!b.weaOrdNo || b.weaOrdNo === '-' || !knownPos.has(normPo(b.weaOrdNo)))
    );
    const unlinkedDyeBills = dyeBills.filter(b => !b.poNo || b.poNo === '-' || !knownPos.has(normPo(b.poNo)));
    const unlinkedWarpBills = warpBills.filter(b => !b.poNo || b.poNo === '-' || !knownPos.has(normPo(b.poNo)));
    const unlinkedWeaveBills = weaveBills.filter(b => !b.poNo || b.poNo === '-' || !knownPos.has(normPo(b.poNo)));
    const unlinkedBillCnt = unlinkedDyeBills.length + unlinkedWarpBills.length + unlinkedWeaveBills.length;
    const unlinkedCard = (unlinkedOut.length || unlinkedIn.length || unlinkedReturns.length || unlinkedBeams.length || unlinkedBillCnt)
      ? `<div class="rounded-lg border border-amber-200 bg-white overflow-hidden">
           <div class="px-3 py-2 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
             <div class="flex items-center gap-1.5 flex-wrap">
               <span class="px-1.5 py-0.5 rounded text-[9.5px] font-extrabold uppercase border bg-amber-100 text-amber-900 border-amber-300">No PO Linked</span>
               <span class="text-[11px] font-bold text-slate-800">Other / Unlinked DCs, Beams, Returns &amp; Bills (${unlinkedOut.length + unlinkedIn.length + unlinkedReturns.length + unlinkedBeams.length + unlinkedBillCnt})</span>
             </div>
             <span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold tabular-nums">
               ${unlinkedOut.length ? `Out: ${this.fmtKg(sumKg(unlinkedOut))} kg` : ''}${unlinkedOut.length && unlinkedIn.length ? ' • ' : ''}${unlinkedIn.length ? `In: ${this.fmtKg(sumKg(unlinkedIn))} kg` : ''}${unlinkedBeams.length ? ` • Beams: ${unlinkedBeams.length}` : ''}${unlinkedReturns.length ? ` • Ret: ${this.fmtKg(sumKg(unlinkedReturns))} kg` : ''}${unlinkedBillCnt ? ` • Bills: ${unlinkedBillCnt}` : ''}
             </span>
           </div>
           ${unlinkedOut.length ? buildOutRows(unlinkedOut, true) : ''}
           ${unlinkedIn.length ? buildInRows(unlinkedIn, unlinkedOut.filter(r => String(r.deliveryType || '').toLowerCase().includes('dye'))) : ''}
           ${unlinkedBeams.length ? buildBeamRows(unlinkedBeams, 'unlinked-beams') : ''}
           ${unlinkedReturns.length ? buildReturnRows(unlinkedReturns) : ''}
           ${unlinkedDyeBills.length ? buildBillRows(unlinkedDyeBills, 'dyeing') : ''}
           ${unlinkedWarpBills.length ? buildBillRows(unlinkedWarpBills, 'warping') : ''}
           ${unlinkedWeaveBills.length ? buildBillRows(unlinkedWeaveBills, 'weaving') : ''}
         </div>`
      : '';

    return `
      <div class="rounded-xl border border-indigo-200 bg-indigo-50/35 overflow-hidden">
        <div class="px-3 py-2 bg-indigo-50 border-b border-indigo-200 flex items-center justify-between gap-2 flex-wrap">
          <span class="font-extrabold text-indigo-950 text-xs">Purchase Orders Entered (${total}) — Dyeing (${dyeing.length}) • Warping/Sizing (${warping.length}) • Weaving (${weaving.length})${allBeams.length ? ` • Beams Received (${allBeams.length})` : ''}</span>
          <span class="text-[10px] font-semibold text-indigo-700">Matching DC details shown under each PO</span>
        </div>
        <div class="p-2.5 space-y-2.5">
          ${cards}
          ${unlinkedCard}
        </div>
      </div>`;
  },

  lossPctBadge(shortKg, ordKg) {
    const ord = Number(ordKg) || 0;
    if (ord <= 0) return '<span class="text-slate-300">—</span>';
    const pct = ((Number(shortKg) || 0) / ord) * 100;
    const cls = pct >= 5
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : (pct >= 4 ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200');
    return `<span class="inline-block px-1.5 py-0.5 rounded border text-[10px] font-bold tabular-nums ${cls}">${pct.toFixed(2)}%</span>`;
  },

  renderDyeingLossSummary(rows, sentRows = []) {
    if (!rows || !rows.length) return '';
    const sentArr = Array.isArray(sentRows) ? sentRows : [];
    const hasSent = sentArr.length > 0;
    const normCnt = (v) => String(v || '').trim().toLowerCase() || '—';

    const sentByCount = new Map();
    for (const sr of sentArr) {
      const label = String(sr.yarnCount || '').trim() || '—';
      const k = normCnt(label);
      if (!sentByCount.has(k)) sentByCount.set(k, { label, sent: 0 });
      sentByCount.get(k).sent += Number(sr.qtyKg) || 0;
    }

    const aggColorWithCounts = () => {
      const m = new Map();
      for (const r of rows) {
        const col = String(r.color || '').trim() || '—';
        const cnt = String(r.yarnCount || '').trim() || '—';
        if (!m.has(col)) m.set(col, { label: col, taken: 0, recd: 0, short: 0, counts: new Map() });
        const g = m.get(col);
        const ord = Number(r.ordQtyKg) || 0;
        const rec = Number(r.qtyKg) || 0;
        const sh = Number(r.shortKg) || 0;
        g.taken += ord;
        g.recd += rec;
        g.short += sh;
        if (!g.counts.has(cnt)) g.counts.set(cnt, { label: cnt, taken: 0, recd: 0, short: 0 });
        const c = g.counts.get(cnt);
        c.taken += ord;
        c.recd += rec;
        c.short += sh;
      }
      return Array.from(m.values())
        .map(g => ({
          label: g.label,
          taken: g.taken,
          recd: g.recd,
          short: g.short,
          lossPct: g.taken > 0 ? (g.short / g.taken) * 100 : 0,
          subCounts: Array.from(g.counts.values())
            .map(c => ({ ...c, lossPct: c.taken > 0 ? (c.short / c.taken) * 100 : 0 }))
            .sort((a, b) => b.lossPct - a.lossPct)
        }))
        .sort((a, b) => b.lossPct - a.lossPct);
    };

    const aggCountFlow = () => {
      const m = new Map();
      for (const [k, sEntry] of sentByCount.entries()) {
        m.set(k, { label: sEntry.label, sent: sEntry.sent, taken: 0, recd: 0, short: 0 });
      }
      for (const r of rows) {
        const label = String(r.yarnCount || '').trim() || '—';
        const k = normCnt(label);
        if (!m.has(k)) m.set(k, { label, sent: 0, taken: 0, recd: 0, short: 0 });
        const e = m.get(k);
        e.taken += Number(r.ordQtyKg) || 0;
        e.recd += Number(r.qtyKg) || 0;
        e.short += Number(r.shortKg) || 0;
      }
      return Array.from(m.values())
        .map(e => ({
          ...e,
          greyBal: hasSent ? Math.round((e.sent - e.taken) * 100) / 100 : 0,
          lossPct: e.taken > 0 ? (e.short / e.taken) * 100 : -1
        }))
        .sort((a, b) => {
          if (hasSent) return b.sent - a.sent || b.taken - a.taken;
          return b.lossPct - a.lossPct;
        });
    };

    const totSent = hasSent ? sentArr.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0) : 0;
    const totTaken = rows.reduce((s, r) => s + (Number(r.ordQtyKg) || 0), 0);
    const totGreyBal = hasSent ? Math.round((totSent - totTaken) * 100) / 100 : 0;
    const totRecd = rows.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0);
    const totShort = rows.reduce((s, r) => s + (Number(r.shortKg) || 0), 0);
    const overallPct = totTaken > 0 ? (totShort / totTaken) * 100 : 0;
    const byColor = aggColorWithCounts();
    const byCount = aggCountFlow();

    const balToneCls = (bal) => bal > 0.005 ? 'text-rose-700' : (bal < -0.005 ? 'text-amber-700' : 'text-emerald-700');

    const colorBreakdownTable = `
      <div class="bg-white rounded-lg border border-slate-200 overflow-hidden lg:col-span-5">
        <div class="px-2.5 py-1 bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wide text-slate-700">Color-Wise Loss (${byColor.length}) • Count Breakdown</div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[10.5px]">
            <thead class="text-[9.5px] uppercase text-slate-400 border-b border-slate-100">
              <tr>
                <th class="px-2 py-1">Color / Count</th>
                <th class="px-2 py-1 text-right whitespace-nowrap">Grey Taken</th>
                <th class="px-2 py-1 text-right whitespace-nowrap">Recd</th>
                <th class="px-2 py-1 text-right whitespace-nowrap">Short</th>
                <th class="px-2 py-1 text-right whitespace-nowrap">Loss %</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${byColor.map(it => {
                const cntBadge = `<span class="ml-1 px-1 py-0 rounded bg-purple-100 text-purple-800 text-[9px] font-bold">${it.subCounts.length} count${it.subCounts.length === 1 ? '' : 's'}</span>`;
                const parentRow = `<tr class="bg-purple-50/40">
                  <td class="px-2 py-1 font-extrabold text-slate-900 whitespace-nowrap" title="${this.escHtml(it.label)}">${this.escHtml(it.label)}${cntBadge}</td>
                  <td class="px-2 py-1 text-right tabular-nums font-bold text-slate-700">${this.fmtKg(it.taken)}</td>
                  <td class="px-2 py-1 text-right tabular-nums font-bold text-purple-800">${this.fmtKg(it.recd)}</td>
                  <td class="px-2 py-1 text-right tabular-nums font-bold text-rose-700">${this.fmtKg(it.short)}</td>
                  <td class="px-2 py-1 text-right tabular-nums">${this.lossPctBadge(it.short, it.taken)}</td>
                </tr>`;
                const childRows = it.subCounts.map(sc => `<tr class="bg-white hover:bg-slate-50">
                  <td class="pl-5 pr-2 py-0.5 text-[10px] font-semibold text-slate-600 whitespace-nowrap max-w-[170px] truncate border-l-2 border-purple-200" title="${this.escHtml(sc.label)}">↳ ${this.escHtml(sc.label)}</td>
                  <td class="px-2 py-0.5 text-[10px] text-right tabular-nums text-slate-500">${this.fmtKg(sc.taken)}</td>
                  <td class="px-2 py-0.5 text-[10px] text-right tabular-nums text-purple-700">${this.fmtKg(sc.recd)}</td>
                  <td class="px-2 py-0.5 text-[10px] text-right tabular-nums text-rose-600">${this.fmtKg(sc.short)}</td>
                  <td class="px-2 py-0.5 text-right tabular-nums">${this.lossPctBadge(sc.short, sc.taken)}</td>
                </tr>`).join('');
                return parentRow + childRows;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    const countFlowTable = `
      <div class="bg-white rounded-lg border border-slate-200 overflow-hidden lg:col-span-7">
        <div class="px-2.5 py-1 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-[10px] font-extrabold uppercase tracking-wide text-slate-700">
          <span>Count-Wise Sent, Taken, Balance &amp; Loss (${byCount.length})</span>
          ${hasSent ? `<span class="text-[9.5px] font-bold text-slate-500 normal-case tracking-normal">Grey Bal = Sent − Grey Taken</span>` : ''}
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[10.5px]">
            <thead class="text-[9.5px] uppercase text-slate-400 border-b border-slate-100">
              <tr>
                <th class="px-2 py-1 whitespace-nowrap">Count</th>
                ${hasSent ? '<th class="px-2 py-1 text-right whitespace-nowrap">Sent</th>' : ''}
                <th class="px-2 py-1 text-right whitespace-nowrap">Grey Taken</th>
                ${hasSent ? '<th class="px-2 py-1 text-right whitespace-nowrap">Grey Bal</th>' : ''}
                <th class="px-2 py-1 text-right whitespace-nowrap">Recd</th>
                <th class="px-2 py-1 text-right whitespace-nowrap">Short</th>
                <th class="px-2 py-1 text-right whitespace-nowrap">Loss %</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${byCount.map(it => `<tr class="hover:bg-slate-50">
                <td class="px-2 py-1 font-bold text-slate-800 whitespace-nowrap max-w-[160px] truncate" title="${this.escHtml(it.label)}">${this.escHtml(it.label)}</td>
                ${hasSent ? `<td class="px-2 py-1 text-right tabular-nums font-semibold text-amber-900 whitespace-nowrap">${this.fmtKg(it.sent)}</td>` : ''}
                <td class="px-2 py-1 text-right tabular-nums text-slate-700 font-semibold whitespace-nowrap">${this.fmtKg(it.taken)}</td>
                ${hasSent ? `<td class="px-2 py-1 text-right tabular-nums font-extrabold whitespace-nowrap ${balToneCls(it.greyBal)}">${this.fmtKg(it.greyBal)}</td>` : ''}
                <td class="px-2 py-1 text-right tabular-nums text-purple-700 font-semibold whitespace-nowrap">${this.fmtKg(it.recd)}</td>
                <td class="px-2 py-1 text-right tabular-nums text-rose-600 font-semibold whitespace-nowrap">${this.fmtKg(it.short)}</td>
                <td class="px-2 py-1 text-right tabular-nums whitespace-nowrap">${this.lossPctBadge(it.short, it.taken)}</td>
              </tr>`).join('')}
            </tbody>
            <tfoot class="bg-slate-50 border-t border-slate-200 text-[10.5px]">
              <tr>
                <td class="px-2 py-1 text-[9.5px] font-bold uppercase text-slate-500">Total</td>
                ${hasSent ? `<td class="px-2 py-1 text-right tabular-nums font-black text-amber-900 whitespace-nowrap">${this.fmtKg(totSent)}</td>` : ''}
                <td class="px-2 py-1 text-right tabular-nums font-black text-slate-900 whitespace-nowrap">${this.fmtKg(totTaken)}</td>
                ${hasSent ? `<td class="px-2 py-1 text-right tabular-nums font-black whitespace-nowrap ${balToneCls(totGreyBal)}">${this.fmtKg(totGreyBal)}</td>` : ''}
                <td class="px-2 py-1 text-right tabular-nums font-black text-purple-800 whitespace-nowrap">${this.fmtKg(totRecd)}</td>
                <td class="px-2 py-1 text-right tabular-nums font-black text-rose-600 whitespace-nowrap">${this.fmtKg(totShort)}</td>
                <td class="px-2 py-1 text-right tabular-nums font-black whitespace-nowrap">${this.lossPctBadge(totShort, totTaken)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>`;

    const overallTone = overallPct >= 5
      ? 'border-rose-300 bg-rose-50 text-rose-900'
      : (overallPct >= 4 ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-emerald-300 bg-emerald-50 text-emerald-900');

    return `
      <div class="p-2.5 bg-purple-50/35 border-b border-slate-200 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg border ${overallTone}">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-[10px] font-extrabold uppercase tracking-wider">Overall Dyeing Loss</span>
            <span class="text-sm font-black tabular-nums">${totTaken > 0 ? overallPct.toFixed(2) + '%' : '—'}</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 text-[10.5px] font-bold tabular-nums">
            ${hasSent ? `<span class="px-1.5 py-0.5 rounded bg-white border border-amber-300 text-amber-950">Sent: ${this.fmtKg(totSent)} kg</span>` : ''}
            <span class="px-1.5 py-0.5 rounded bg-white border border-slate-300 text-slate-900">Grey Taken: ${this.fmtKg(totTaken)} kg</span>
            ${hasSent ? `<span class="px-1.5 py-0.5 rounded bg-white border ${totGreyBal > 0.005 ? 'border-rose-300 text-rose-800' : 'border-emerald-300 text-emerald-800'} font-extrabold">Grey Bal: ${this.fmtKg(totGreyBal)} kg</span>` : ''}
            <span class="px-1.5 py-0.5 rounded bg-white border border-purple-300 text-purple-900">Recd: ${this.fmtKg(totRecd)} kg</span>
            <span class="px-1.5 py-0.5 rounded bg-white border border-rose-200 text-rose-700">Short: ${this.fmtKg(totShort)} kg</span>
          </div>
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-2">
          ${colorBreakdownTable}
          ${countFlowTable}
        </div>
      </div>`;
  },

  printPoCard(cardKey) {
    const meta = (this._poPrintMeta || {})[cardKey];
    const order = (this.currentDetail && this.currentDetail.order) || {};
    if (!meta) return;

    const po = meta.po || {};
    const recdEl = document.getElementById(`po-tab-pane-${cardKey}-recd`);
    const sentEl = document.getElementById(`po-tab-pane-${cardKey}-sent`);
    const beamsEl = document.getElementById(`po-tab-pane-${cardKey}-beams`);
    const returnsEl = document.getElementById(`po-tab-pane-${cardKey}-returns`);
    const billsEl = document.getElementById(`po-tab-pane-${cardKey}-bills`);

    const buildPoRateHtml = () => {
      const items = po.items || [];
      if (po.poType === 'dyeing') {
        const totWrp = items.reduce((s, i) => s + (Number(i.wrpQty) || 0), 0);
        const totWft = items.reduce((s, i) => s + (Number(i.wftQty) || 0), 0);
        const totQty = items.reduce((s, i) => s + (Number(i.totQty) || 0), 0);
        const totAmt = items.reduce((s, i) => s + (Number(i.amt) || 0), 0);
        const gst = (Number(po.cgstAmt) || 0) + (Number(po.sgstAmt) || 0) + (Number(po.igstAmt) || 0);
        return `
          <div class="print-meta-line">
            Order Against: <b>${this.escHtml(po.ordAgainst || '—')}</b> &nbsp;|&nbsp;
            Pay Terms: <b>${this.escHtml(po.payTerms || '—')}</b> &nbsp;|&nbsp;
            Merchandiser: <b>${this.escHtml(po.merchandiser || '—')}</b> &nbsp;|&nbsp;
            Net Amt: <b>${this.fmtInr(po.nettAmt)}</b> (Taxable: ${this.fmtInr(totAmt)}, GST: ${this.fmtInr(gst)})
          </div>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Count</th>
                <th>Color</th>
                <th>Unit</th>
                <th class="num">Warp Kg</th>
                <th class="num">Weft Kg</th>
                <th class="num">Total Kg</th>
                <th class="num">Rate (₹/kg)</th>
                <th class="num">Amount (₹)</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((it, idx) => `<tr>
                <td>${idx + 1}</td>
                <td><b>${this.escHtml(it.yarnCount)}</b></td>
                <td><b>${this.escHtml(it.color)}</b></td>
                <td>${this.escHtml(it.unit || '—')}</td>
                <td class="num">${this.fmtKg(it.wrpQty)}</td>
                <td class="num">${this.fmtKg(it.wftQty)}</td>
                <td class="num"><b>${this.fmtKg(it.totQty)}</b></td>
                <td class="num"><b>₹${this.fmtKg(it.rate)}</b></td>
                <td class="num"><b>${this.fmtInr(it.amt)}</b></td>
              </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="4"><b>TOTAL (${items.length} line${items.length === 1 ? '' : 's'})</b></td>
                <td class="num"><b>${this.fmtKg(totWrp)}</b></td>
                <td class="num"><b>${this.fmtKg(totWft)}</b></td>
                <td class="num"><b>${this.fmtKg(totQty)} kg</b></td>
                <td></td>
                <td class="num"><b>${this.fmtInr(totAmt)}</b></td>
              </tr>
            </tfoot>
          </table>`;
      }
      if (po.poType === 'warping') {
        const totAmt = items.reduce((s, i) => s + (Number(i.amt) || 0), 0);
        return `
          <div class="print-meta-line">
            Loom: <b>${this.escHtml(po.loomType || '—')}</b> &nbsp;|&nbsp;
            Reed × Pick: <b>${po.reed || 0} × ${po.pick || 0}</b> &nbsp;|&nbsp;
            Ends: <b>${po.warpEnds || 0}</b> &nbsp;|&nbsp;
            PO Mtrs: <b>${this.fmtKg(po.warpMtrs || po.weftMtrs)} m</b> &nbsp;|&nbsp;
            Pay Terms: <b>${this.escHtml(po.payTerms || '—')}</b>
          </div>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Type</th>
                <th>Count</th>
                <th>Weaver</th>
                <th class="num">Beam</th>
                <th class="num">Tot Beam</th>
                <th class="num">Tot Kg</th>
                <th class="num">Rate</th>
                <th>Rate Per</th>
                <th class="num">Amount (₹)</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((it, idx) => `<tr>
                <td>${idx + 1}</td>
                <td>${this.escHtml(it.yType || '—')}</td>
                <td><b>${this.escHtml(it.yarnCount || '—')}</b></td>
                <td>${this.escHtml(it.weaverName || '—')}</td>
                <td class="num">${it.beam || 0}</td>
                <td class="num">${it.totBeam || 0}</td>
                <td class="num">${this.fmtKg(it.totKgs)}</td>
                <td class="num"><b>₹${this.fmtKg(it.rate)}</b></td>
                <td>${this.escHtml(it.ratePer || '—')}</td>
                <td class="num"><b>${this.fmtInr(it.amt)}</b></td>
              </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="9"><b>TOTAL (${items.length} line${items.length === 1 ? '' : 's'})</b></td>
                <td class="num"><b>${this.fmtInr(totAmt)}</b></td>
              </tr>
            </tfoot>
          </table>`;
      }
      const rateVal = po.coolyType === 'Per Pick' ? (po.coolyPick || po.coolyMtr) : (po.coolyMtr || po.coolyPick);
      const rateTxt = po.coolyType === 'Per Pick' ? `₹${this.fmtKg(rateVal)} / pick` : `₹${this.fmtKg(rateVal)} / mtr`;
      return `
        <div class="print-meta-line">
          Cooly: <b>${this.escHtml(po.coolyType || '—')} (${rateTxt})</b> &nbsp;|&nbsp;
          Order Mtrs: <b>${this.fmtKg(po.orderMtr)} m</b> &nbsp;|&nbsp;
          Warp Ends: <b>${po.warpEnds || 0}</b> &nbsp;|&nbsp;
          Reed/Pick: <b>${po.onLoomReed || 0}/${po.pickOnTable || 0}</b> &nbsp;|&nbsp;
          Crimp/Shrink: <b>${po.crimp || 0}% / ${po.shrinkage || 0}%</b>
        </div>
        <table>
          <thead>
            <tr>
              <th>Sno</th>
              <th>Type</th>
              <th>Count</th>
              <th>Color</th>
              <th class="num">Ends</th>
              <th>Form</th>
              <th class="num">Total Kg</th>
              <th class="num">Req Kg</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(it => `<tr>
              <td>${it.sno}</td>
              <td>${this.escHtml(it.yType || '—')}</td>
              <td><b>${this.escHtml(it.yarnCount || '—')}</b></td>
              <td><b>${this.escHtml(it.color || '—')}</b></td>
              <td class="num">${it.ends || 0}</td>
              <td>${this.escHtml(it.yarnForm || '—')}</td>
              <td class="num"><b>${this.fmtKg(it.tkg)}</b></td>
              <td class="num">${this.fmtKg(it.rkg)}</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
    };

    // Exact print order requested (continuous, no forced page gaps, B&W, larger A4 fonts):
    // Dyeing PO: 1. Dyeing PO Rate -> 2. Dyed Received DCs -> 3. Greige Sent DCs -> 4. Bills
    const sections = [
      { heading: meta.hasRecd ? '1. Dyeing PO Rate' : `1. ${meta.typeLabel} Rate`, html: buildPoRateHtml() }
    ];
    if (meta.hasRecd && recdEl) {
      sections.push({ heading: '2. Dyed Received DCs & Dyeing Loss %', html: recdEl.innerHTML });
      if (sentEl) sections.push({ heading: '3. Greige Sent DCs & Count-Wise Summary', html: sentEl.innerHTML });
      if (meta.returnCount > 0 && returnsEl) sections.push({ heading: `${sections.length + 1}. Returns`, html: returnsEl.innerHTML });
      if (billsEl) sections.push({ heading: `${sections.length + 1}. Bills`, html: billsEl.innerHTML });
    } else {
      if (sentEl) sections.push({ heading: '2. Sent DCs', html: sentEl.innerHTML });
      if (beamsEl) sections.push({ heading: `${sections.length + 1}. Beam Received Entries`, html: beamsEl.innerHTML });
      if (meta.returnCount > 0 && returnsEl) sections.push({ heading: `${sections.length + 1}. Returns`, html: returnsEl.innerHTML });
      if (billsEl) sections.push({ heading: `${sections.length + 1}. Bills`, html: billsEl.innerHTML });
    }

    const printedAt = new Date().toLocaleString('en-IN', { hour12: true });
    const printTitle = `${meta.poNo} • ${order.designNo || 'PO'} Print (B&W)`;
    const topBanner = `
      <div class="doc-header">
        <div>
          <div class="doc-title">DINESH EXPORTS PVT LTD &mdash; ${this.escHtml(meta.typeLabel).toUpperCase()}</div>
          <div class="doc-sub">
            PO: <b>${this.escHtml(meta.poNo)}</b> (${this.escHtml(meta.poDate)}) &nbsp;|&nbsp;
            Party: <b>${this.escHtml(meta.partyName)}</b>
            ${meta.ratePill ? ` &nbsp;|&nbsp; Rate: <b>${this.escHtml(meta.ratePill)}</b>` : ''}
          </div>
          <div class="doc-sub">
            Design: <b>${this.escHtml(order.designNo || '-')}</b>
            ${order.orderNo ? ` &nbsp;|&nbsp; Order #<b>${this.escHtml(order.orderNo)}</b>` : ''}
            ${order.partyName ? ` &nbsp;|&nbsp; Buyer: <b>${this.escHtml(order.partyName)}</b>` : ''}
          </div>
        </div>
        <div class="doc-right">
          <div>Printed: ${this.escHtml(printedAt)}</div>
          <div>${this.escHtml(meta.metricLine || '')}</div>
        </div>
      </div>`;

    const sectionsHtml = sections.map(sec => `
      <section class="print-section">
        <h2 class="sec-title">${this.escHtml(sec.heading)}</h2>
        <div class="print-body">${sec.html}</div>
      </section>`).join('');

    const printHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${this.escHtml(printTitle)}</title>
  <style>
    @page { size: A4 landscape; margin: 8mm; }
    * { box-sizing: border-box; color: #000 !important; background: #fff !important; box-shadow: none !important; text-shadow: none !important; }
    html, body { margin: 0; padding: 0; font-family: Arial, "Segoe UI", sans-serif; font-size: 12px; line-height: 1.3; }
    body { padding: 0; }
    .doc-header { border-bottom: 2.5px solid #000; padding-bottom: 6px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    .doc-title { font-size: 18px; font-weight: 900; letter-spacing: 0.02em; }
    .doc-sub { font-size: 12px; margin-top: 2px; }
    .doc-right { text-align: right; font-size: 11px; flex-shrink: 0; }
    .print-section { margin-top: 12px; }
    .print-section:first-of-type { margin-top: 6px; }
    .sec-title { margin: 0 0 5px 0; padding: 3px 0 3px 0; font-size: 14px; font-weight: 900; text-transform: uppercase; border-bottom: 2px solid #000; break-after: avoid; page-break-after: avoid; }
    .print-meta-line { font-size: 11.5px; margin-bottom: 5px; padding: 4px 6px; border: 1px solid #000; }
    .print-body .hidden { display: none !important; }
    .print-body .overflow-x-auto { overflow: visible !important; }
    .print-body .truncate { max-width: none !important; white-space: normal !important; overflow: visible !important; text-overflow: clip !important; }
    .print-body .grid { display: block !important; }
    .print-body .grid > * { margin-bottom: 6px !important; }
    .print-body .flex { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .print-body span[class*="rounded"], .print-body div[class*="rounded-lg"], .print-body div[class*="rounded-xl"] { border-radius: 0 !important; }
    .print-body span[class*="border"] { border: 1px solid #000 !important; padding: 1px 4px !important; font-size: 10.5px !important; font-weight: 700 !important; }
    .print-body > div[class*="border-b"], .print-body > div > div[class*="border-b"] { border: 1px solid #000; padding: 4px 6px; margin-bottom: 5px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 4px; }
    thead { display: table-header-group; }
    tfoot { display: table-row-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th, td { border: 1px solid #000 !important; padding: 4px 6px !important; vertical-align: top; text-align: left; }
    th { font-size: 10.5px !important; font-weight: 900 !important; text-transform: uppercase; border-bottom: 2px solid #000 !important; }
    tfoot td { font-weight: 900 !important; border-top: 2px solid #000 !important; font-size: 11.5px !important; }
    .num, .text-right { text-align: right !important; white-space: nowrap !important; font-variant-numeric: tabular-nums; }
    .text-center { text-align: center !important; }
    .font-mono { font-family: Arial, "Segoe UI", sans-serif !important; }
    .print-body .pl-5 { padding-left: 18px !important; }
  </style>
</head>
<body>
  ${topBanner}
  ${sectionsHtml}
</body>
</html>`;

    // Print via a hidden in-page iframe so only Chrome's Print Preview opens (no extra about:blank popup/tab)
    const oldFrame = document.getElementById('yarn-print-frame');
    if (oldFrame && oldFrame.parentNode) oldFrame.parentNode.removeChild(oldFrame);

    const iframe = document.createElement('iframe');
    iframe.id = 'yarn-print-frame';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
    const cw = iframe.contentWindow;
    if (!doc || !cw) {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      return;
    }

    const prevTitle = document.title;
    let printed = false;
    let cleaned = false;
    let fallbackTimer = null;
    let cleanupTimer = null;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (cleanupTimer) clearTimeout(cleanupTimer);
      try { window.removeEventListener('afterprint', cleanup); } catch (_) {}
      try { cw.removeEventListener('afterprint', cleanup); } catch (_) {}
      document.title = prevTitle;
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };

    const triggerPrint = () => {
      if (printed || cleaned) return;
      printed = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      setTimeout(() => {
        if (cleaned) return;
        try {
          document.title = printTitle;
          cw.addEventListener('afterprint', cleanup, { once: true });
          window.addEventListener('afterprint', cleanup, { once: true });
          cw.focus();
          cw.print();
          cleanupTimer = setTimeout(cleanup, 120000);
        } catch (err) {
          console.error('Print failed:', err);
          cleanup();
        }
      }, 80);
    };

    iframe.onload = triggerPrint;
    doc.open();
    doc.write(printHtml);
    doc.close();
    fallbackTimer = setTimeout(triggerPrint, 250);
  },

  togglePoCardBody(cardKey) {
    const body = document.getElementById(`po-card-body-${cardKey}`);
    const btn = document.querySelector(`[data-po-toggle="${cardKey}"]`);
    if (!body) return;
    const isHidden = body.classList.toggle('hidden');
    if (btn) btn.textContent = isHidden ? 'Show DCs' : 'Hide';
  },

  filterBeamMill(scopeId, millIdx) {
    const root = document.getElementById(`beam-grp-root-${scopeId}`);
    if (!root) return;
    const isAll = millIdx === 'all';
    root.querySelectorAll('[data-beam-mill-card]').forEach(card => {
      const idx = card.getAttribute('data-beam-mill-card');
      card.classList.toggle('hidden', !isAll && idx !== String(millIdx));
    });
    root.querySelectorAll('[data-beam-mill-pill]').forEach(btn => {
      const act = btn.getAttribute('data-beam-mill-pill') === String(millIdx);
      btn.className = act
        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-700 text-white border border-sky-700 cursor-pointer whitespace-nowrap tabular-nums'
        : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-white text-slate-700 border border-slate-300 hover:border-sky-400 cursor-pointer whitespace-nowrap tabular-nums';
    });
  },

  buildBeamSingleTable(beams, { hideMillCol = false } = {}) {
    const totMtrs = beams.reduce((s, b) => s + (Number(b.mtrs) || 0), 0);
    const statusCls = (st) => st === 'Delivered'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : (st === 'Allotted'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-slate-100 text-slate-700 border-slate-200');
    const colSpan = hideMillCol ? 8 : 9;
    return `
      <div class="overflow-x-auto">
        <table class="w-full text-left text-[11px]">
          <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
            <tr>
              <th class="px-2 py-1.5 whitespace-nowrap">Ref #</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Date</th>
              ${hideMillCol ? '' : '<th class="px-2 py-1.5 whitespace-nowrap">Sizing Mill</th>'}
              <th class="px-2 py-1.5 whitespace-nowrap">Siz DC</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Warping PO</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Beam #</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Side</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Count</th>
              <th class="px-2 py-1.5 whitespace-nowrap text-right">Ends</th>
              <th class="px-2 py-1.5 whitespace-nowrap text-right">Mtrs</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Weaver / PO</th>
              <th class="px-2 py-1.5 whitespace-nowrap text-center">Status</th>
              <th class="px-2 py-1.5 whitespace-nowrap">Loom / Rem</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${beams.map(b => `
              <tr class="hover:bg-slate-50">
                <td class="px-2 py-1 font-mono font-bold text-slate-800 whitespace-nowrap">#${this.escHtml(b.refno)}</td>
                <td class="px-2 py-1 text-slate-600 whitespace-nowrap">${this.escHtml(b.refDate)}</td>
                ${hideMillCol ? '' : `<td class="px-2 py-1 max-w-[155px] truncate font-semibold text-slate-800" title="${this.escHtml(b.sizingParty)}">${this.escHtml(b.sizingParty)}</td>`}
                <td class="px-2 py-1 font-mono text-slate-700 whitespace-nowrap">${this.escHtml(b.sizDc)}</td>
                <td class="px-2 py-1 font-mono text-[10px] text-sky-800 font-bold whitespace-nowrap">${this.escHtml(b.ordNo)}</td>
                <td class="px-2 py-1 font-mono font-black text-slate-900 whitespace-nowrap">${this.escHtml(b.beamNo)}</td>
                <td class="px-2 py-1 text-[10px] font-semibold text-slate-600 whitespace-nowrap">${this.escHtml(b.btype)}</td>
                <td class="px-2 py-1 max-w-[130px] truncate text-slate-700" title="${this.escHtml(b.yarnCount)}">${this.escHtml(b.yarnCount)}</td>
                <td class="px-2 py-1 text-right tabular-nums text-slate-700">${b.warpEnds ? b.warpEnds.toLocaleString('en-IN') : '—'}</td>
                <td class="px-2 py-1 text-right tabular-nums font-black text-slate-900 whitespace-nowrap">${this.fmtKg(b.mtrs)}</td>
                <td class="px-2 py-1 max-w-[175px] truncate" title="${this.escHtml(b.weaver || '—')}${b.weaOrdNo !== '-' ? ` (PO #${this.escHtml(b.weaOrdNo)})` : ''}">
                  ${b.weaver ? `<span class="font-semibold text-slate-800">${this.escHtml(b.weaver)}</span>` : '<span class="text-slate-400">—</span>'}
                  ${b.weaOrdNo !== '-' ? `<div class="text-[9.5px] font-mono text-emerald-800 font-bold">PO #${this.escHtml(b.weaOrdNo)}</div>` : ''}
                </td>
                <td class="px-2 py-1 text-center whitespace-nowrap"><span class="px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${statusCls(b.status)}">${this.escHtml(b.status)}</span></td>
                <td class="px-2 py-1 max-w-[130px] truncate text-[10px] text-slate-600" title="${this.escHtml([b.loomNo ? `Loom ${b.loomNo}` : '', b.remark].filter(Boolean).join(' • '))}">${this.escHtml([b.loomNo ? `Loom ${b.loomNo}` : '', b.remark].filter(Boolean).join(' • ') || '—')}</td>
              </tr>`).join('')}
          </tbody>
          <tfoot class="bg-slate-50 border-t border-slate-200 font-black text-[11px]">
            <tr>
              <td colspan="${colSpan}" class="px-2 py-1.5 uppercase text-[10px] text-slate-600">Total (${beams.length} beam${beams.length === 1 ? '' : 's'})</td>
              <td class="px-2 py-1.5 text-right tabular-nums text-slate-900">${this.fmtKg(totMtrs)} m</td>
              <td colspan="3"></td>
            </tr>
          </tfoot>
        </table>
      </div>`;
  },

  buildBeamReceivedTable(beams, scopeId = 'beam-sec') {
    if (!beams || !beams.length) {
      return `<div class="px-3 py-2.5 text-[11px] text-slate-400">No beam received entries found.</div>`;
    }

    // Group beams by Sizing Mill name (sorted by total meters descending)
    const millMap = new Map();
    for (const b of beams) {
      const mill = (b.sizingParty && b.sizingParty !== '-') ? b.sizingParty : 'Unknown Sizing Mill';
      let g = millMap.get(mill);
      if (!g) {
        g = { mill, rows: [], entries: new Set(), pos: new Set(), mtrs: 0, deliv: 0, allotted: 0, inStore: 0 };
        millMap.set(mill, g);
      }
      g.rows.push(b);
      g.entries.add(`${b.year_id || ''}|${b.refno}`);
      if (b.ordNo && b.ordNo !== '-') g.pos.add(b.ordNo);
      g.mtrs += Number(b.mtrs) || 0;
      if (b.dely) g.deliv += 1;
      else if (b.weaOrdNo && b.weaOrdNo !== '-') g.allotted += 1;
      else g.inStore += 1;
    }

    const groups = Array.from(millMap.values()).sort((a, b) => b.mtrs - a.mtrs);
    const totMtrs = beams.reduce((s, b) => s + (Number(b.mtrs) || 0), 0);
    const totDeliv = beams.filter(b => b.dely).length;
    const totAllot = beams.filter(b => !b.dely && b.weaOrdNo && b.weaOrdNo !== '-').length;
    const totStore = beams.length - totDeliv - totAllot;

    const pillStrip = groups.length > 1
      ? `<div class="px-3 py-1.5 bg-sky-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[10px] font-extrabold uppercase text-sky-900">Sizing Mills (${groups.length}):</span>
            <button type="button" data-beam-mill-pill="all" onclick="YarnDept.filterBeamMill('${scopeId}', 'all')"
              class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-700 text-white border border-sky-700 cursor-pointer whitespace-nowrap tabular-nums">
              All (${beams.length} • ${this.fmtKg(totMtrs)} m)
            </button>
            ${groups.map((g, i) => `
              <button type="button" data-beam-mill-pill="${i}" onclick="YarnDept.filterBeamMill('${scopeId}', '${i}')"
                class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white text-slate-700 border border-slate-300 hover:border-sky-400 cursor-pointer whitespace-nowrap tabular-nums">
                ${this.escHtml(g.mill)} (${g.rows.length} • ${this.fmtKg(g.mtrs)} m)
              </button>`).join('')}
          </div>
          <div class="flex flex-wrap items-center gap-1 font-bold shrink-0">
            <span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px]">Delivered: ${totDeliv}</span>
            <span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px]">Allotted: ${totAllot}</span>
            <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px]">In Store: ${totStore}</span>
          </div>
        </div>`
      : '';

    const millCardsHtml = groups.map((g, i) => {
      const cardBodyId = `beam-mill-body-${scopeId}-${i}`;
      const poBadges = Array.from(g.pos).map(po =>
        `<span class="px-1.5 py-0.5 rounded bg-white border border-sky-200 font-mono text-[9.5px] font-bold text-sky-900">${this.escHtml(po)}</span>`
      ).join('');
      return `
        <div data-beam-mill-card="${i}" class="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div class="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 flex-wrap min-w-0">
              <span class="px-1.5 py-0.5 rounded bg-sky-700 text-white text-[9.5px] font-extrabold uppercase">Mill ${i + 1}</span>
              <span class="text-[11.5px] font-black text-slate-900">${this.escHtml(g.mill)}</span>
              ${poBadges}
            </div>
            <div class="flex items-center gap-1.5 flex-wrap shrink-0 text-[10px] font-bold tabular-nums">
              <span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 border border-sky-200">${g.rows.length} beam${g.rows.length === 1 ? '' : 's'} • ${g.entries.size} entr${g.entries.size === 1 ? 'y' : 'ies'} • ${this.fmtKg(g.mtrs)} m</span>
              ${g.deliv ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">Deliv: ${g.deliv}</span>` : ''}
              ${g.allotted ? `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">Allot: ${g.allotted}</span>` : ''}
              ${g.inStore ? `<span class="px-1.5 py-0.5 rounded bg-white text-slate-700 border border-slate-300">Store: ${g.inStore}</span>` : ''}
              <button type="button" onclick="const el=document.getElementById('${cardBodyId}'); if(el){const h=el.classList.toggle('hidden'); this.textContent=h?'Show':'Hide';}"
                class="px-2 py-0.5 rounded bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-[10px] font-bold cursor-pointer">Hide</button>
            </div>
          </div>
          <div id="${cardBodyId}">
            ${this.buildBeamSingleTable(g.rows, { hideMillCol: true })}
          </div>
        </div>`;
    }).join('');

    const grandFooter = groups.length > 1
      ? `<div class="px-3 py-1.5 bg-slate-900 text-white rounded-lg flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold tabular-nums">
          <span>Grand Total (${groups.length} Sizing Mills • ${beams.length} beams)</span>
          <span>${this.fmtKg(totMtrs)} m</span>
        </div>`
      : '';

    return `
      <div id="beam-grp-root-${scopeId}">
        ${pillStrip}
        <div class="p-2.5 space-y-2.5 bg-slate-50">
          ${millCardsHtml}
          ${grandFooter}
        </div>
      </div>`;
  },

  renderBeamReceivedSection(data) {
    const pd = (data && data.poDetails) || {};
    const hasPos = ((pd.dyeing || []).length + (pd.warping || []).length + (pd.weaving || []).length) > 0;
    if (hasPos) return '';
    const beams = (data && data.beamReceived) || [];
    if (!beams.length) return '';
    const bs = (data && data.beamSummary) || {};
    return `
      <div class="rounded-xl border border-sky-200 bg-white overflow-hidden">
        <div class="px-3 py-2 bg-sky-50 border-b border-sky-200 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-extrabold text-sky-900 text-xs">Beam Received Entries (${beams.length} beams • ${bs.totalEntries || 0} entries)</span>
            <span class="px-1.5 py-0.5 rounded bg-white border border-sky-200 text-sky-900 text-[10px] font-black tabular-nums">${this.fmtKg(bs.totalMtrs || 0)} m</span>
          </div>
          <button type="button" onclick="const b=document.getElementById('beam-sec-body'); if(b){const h=b.classList.toggle('hidden'); this.textContent=h?'Show Beams':'Hide';}"
            class="px-2 py-0.5 rounded bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-bold cursor-pointer">
            Hide
          </button>
        </div>
        <div id="beam-sec-body">${this.buildBeamReceivedTable(beams, 'beam-sec')}</div>
      </div>`;
  },

  buildReturnTable(returns) {
    if (!returns || !returns.length) {
      return `<div class="px-3 py-2.5 text-[11px] text-slate-400">No returns entered against this PO.</div>`;
    }
    const totKg = returns.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0);
    return `
      <div class="px-3 py-1.5 bg-rose-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
        <span class="font-extrabold text-rose-800">${returns.length} Return${returns.length === 1 ? '' : 's'} • ${this.fmtKg(totKg)} kg</span>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-[11px]">
          <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
            <tr>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Type</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Ref / DC</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Date</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">From</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Vendor / Party (Mill)</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Count / Lot</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Color</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap">Remarks</th>
              <th class="px-2.5 py-1.5 whitespace-nowrap text-right">Qty (kg)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${returns.map(r => {
              const party = r.partyName && r.partyName !== '-' ? r.partyName : '';
              const mill = r.millName && r.millName !== '-' ? r.millName : '';
              const cnt = r.yarnCount && r.yarnCount !== '-' ? r.yarnCount : '';
              const lot = r.lotNo && r.lotNo !== '-' ? r.lotNo : '';
              const col = r.color && r.color !== '-' ? r.color : '';
              const isGrey = col.toLowerCase() === 'greige' || col.toLowerCase() === 'grey';
              const colCls = isGrey ? 'bg-slate-100 text-slate-700 border-slate-200' : 'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200';
              return `
                <tr class="hover:bg-slate-50">
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-slate-700">${this.escHtml(r.category)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap font-bold text-slate-900">${this.escHtml(r.refno)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-slate-600">${this.escHtml(r.dcDate)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.destBadgeStyle(r.returnFrom)}">${this.escHtml(r.returnFrom)}</span></td>
                  <td class="px-2.5 py-1.5 max-w-[180px] truncate" title="${this.escHtml(party || mill)}">
                    ${party || mill ? `<span class="font-semibold text-slate-900">${this.escHtml(party || mill)}</span>${(party && mill && mill !== party) ? `<div class="text-[9.5px] text-slate-400 truncate">Mill: ${this.escHtml(mill)}</div>` : ''}` : '<span class="text-slate-400">—</span>'}
                  </td>
                  <td class="px-2.5 py-1.5">
                    ${cnt || lot ? `<div class="leading-tight"><span class="font-semibold text-slate-900">${this.escHtml(cnt || '—')}</span>${lot ? `<div class="text-[9.5px] text-slate-400 max-w-[140px] truncate" title="Lot: ${this.escHtml(lot)}">Lot: ${this.escHtml(lot)}</div>` : ''}</div>` : '<span class="text-slate-300">—</span>'}
                  </td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap">${col ? `<span class="inline-block max-w-[130px] truncate px-1.5 py-0.5 rounded border text-[10px] font-bold ${colCls}" title="${this.escHtml(col)}">${this.escHtml(col)}</span>` : '<span class="text-slate-300">—</span>'}</td>
                  <td class="px-2.5 py-1.5 max-w-[180px] truncate text-slate-600" title="${this.escHtml(r.remarks || '')}">${(r.remarks && r.remarks !== '-') ? this.escHtml(r.remarks) : '<span class="text-slate-300">—</span>'}</td>
                  <td class="px-2.5 py-1.5 text-right font-bold tabular-nums text-rose-700 whitespace-nowrap">${this.fmtKg(r.qtyKg)}</td>
                </tr>`;
            }).join('')}
          </tbody>
          <tfoot class="bg-slate-50 border-t border-slate-200 font-black text-[11px]">
            <tr>
              <td colspan="8" class="px-2.5 py-1.5 uppercase text-[10px] text-slate-600">Total Returns (${returns.length})</td>
              <td class="px-2.5 py-1.5 text-right tabular-nums text-rose-700">${this.fmtKg(totKg)} kg</td>
            </tr>
          </tfoot>
        </table>
      </div>`;
  },

  switchPoCardTab(cardKey, tab) {
    const sentPane = document.getElementById(`po-tab-pane-${cardKey}-sent`);
    const recdPane = document.getElementById(`po-tab-pane-${cardKey}-recd`);
    const beamsPane = document.getElementById(`po-tab-pane-${cardKey}-beams`);
    const returnsPane = document.getElementById(`po-tab-pane-${cardKey}-returns`);
    const billsPane = document.getElementById(`po-tab-pane-${cardKey}-bills`);
    const sentBtn = document.querySelector(`[data-po-tab-btn="${cardKey}:sent"]`);
    const recdBtn = document.querySelector(`[data-po-tab-btn="${cardKey}:recd"]`);
    const beamsBtn = document.querySelector(`[data-po-tab-btn="${cardKey}:beams"]`);
    const returnsBtn = document.querySelector(`[data-po-tab-btn="${cardKey}:returns"]`);
    const billsBtn = document.querySelector(`[data-po-tab-btn="${cardKey}:bills"]`);
    if (sentPane) sentPane.classList.toggle('hidden', tab !== 'sent');
    if (recdPane) recdPane.classList.toggle('hidden', tab !== 'recd');
    if (beamsPane) beamsPane.classList.toggle('hidden', tab !== 'beams');
    if (returnsPane) returnsPane.classList.toggle('hidden', tab !== 'returns');
    if (billsPane) billsPane.classList.toggle('hidden', tab !== 'bills');
    if (sentBtn) {
      sentBtn.className = tab === 'sent'
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-600 text-white cursor-pointer transition-colors'
        : 'px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-amber-50 hover:text-amber-800 cursor-pointer transition-colors';
    }
    if (recdBtn) {
      recdBtn.className = tab === 'recd'
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-purple-700 text-white cursor-pointer transition-colors'
        : 'px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-purple-50 hover:text-purple-800 cursor-pointer transition-colors';
    }
    if (beamsBtn) {
      beamsBtn.className = tab === 'beams'
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-sky-700 text-white cursor-pointer transition-colors'
        : 'px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors';
    }
    if (returnsBtn) {
      returnsBtn.className = tab === 'returns'
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white cursor-pointer transition-colors'
        : 'px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors';
    }
    if (billsBtn) {
      billsBtn.className = tab === 'bills'
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-600 text-white cursor-pointer transition-colors'
        : 'px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-800 cursor-pointer transition-colors';
    }
  },

  async openPoModal(poType, poNo) {
    const modal = document.getElementById('yarn-po-modal');
    const badge = document.getElementById('yarn-po-badge');
    const title = document.getElementById('yarn-po-title');
    const sub = document.getElementById('yarn-po-sub');
    const body = document.getElementById('yarn-po-body');
    if (!modal || !body) return;

    const labelMap = {
      dyeing: { text: 'Dyeing PO', cls: 'bg-fuchsia-100 text-fuchsia-900 border-fuchsia-200' },
      warping: { text: 'Warping / Sizing PO', cls: 'bg-sky-100 text-sky-900 border-sky-200' },
      weaving: { text: 'Weaving PO', cls: 'bg-emerald-100 text-emerald-900 border-emerald-200' }
    };
    const meta = labelMap[poType] || { text: 'PO', cls: 'bg-indigo-100 text-indigo-900 border-indigo-200' };
    if (badge) {
      badge.textContent = meta.text;
      badge.className = `px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase border ${meta.cls}`;
    }
    if (title) title.textContent = poNo;
    if (sub) sub.textContent = 'Loading...';
    body.innerHTML = `<div class="py-10 text-center text-slate-400 font-medium">Loading full PO details...</div>`;
    modal.classList.remove('hidden');

    // Use already-loaded PO inside currentDetail for instant display
    const cachedList = this.currentDetail?.poDetails?.[poType] || [];
    const hit = cachedList.find(p => String(p.poNo) === String(poNo));
    if (hit) {
      this.renderPoModalContent(hit);
      return;
    }

    try {
      const dn = this.currentDetail?.order?.designNo || '';
      const res = await fetch(`/api/yarn/po?type=${encodeURIComponent(poType)}&poNo=${encodeURIComponent(poNo)}&designNo=${encodeURIComponent(dn)}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'PO details not found');
      this.renderPoModalContent(json.data);
    } catch (err) {
      if (sub) sub.textContent = '';
      body.innerHTML = `<div class="py-10 text-center text-rose-600 font-semibold">${this.escHtml(err.message)}</div>`;
    }
  },

  closePoModal() {
    const modal = document.getElementById('yarn-po-modal');
    if (modal) modal.classList.add('hidden');
  },

  renderPoModalContent(po) {
    const sub = document.getElementById('yarn-po-sub');
    const body = document.getElementById('yarn-po-body');
    if (!body) return;
    if (sub) sub.textContent = `${po.poDate || '-'} • ${po.partyName || ''} • Design ${po.designNo || ''}`;

    const kv = (label, val) => {
      const s = (val === null || val === undefined || val === '' || val === '-' || val === '--') ? '—' : String(val);
      return `<div class="bg-slate-50 rounded-lg border border-slate-200/80 px-2.5 py-1.5 min-w-0">
        <div class="text-[9.5px] font-bold uppercase tracking-wide text-slate-500">${this.escHtml(label)}</div>
        <div class="text-[11.5px] font-bold text-slate-900 break-words mt-0.5">${this.escHtml(s)}</div>
      </div>`;
    };

    const statusBadges = `
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${po.approved ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}">
          ${po.approved ? `Approved${po.approvedBy && po.approvedBy !== '-' && po.approvedBy !== '--' ? ` by ${this.escHtml(po.approvedBy)}` : ''}` : 'Not Approved'}
        </span>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${po.completed || po.orderCom ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-slate-100 text-slate-700 border-slate-200'}">
          ${po.completed || po.orderCom ? 'Completed' : 'Open / Running'}
        </span>
        ${po.userName ? `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-semibold">Entered by: ${this.escHtml(po.userName)}</span>` : ''}
        ${po.orgSh ? `<span class="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">${this.escHtml(po.orgSh)} • ${this.escHtml(po.yearId || '')}</span>` : ''}
      </div>`;

    const taxSummary = () => `
      <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        ${kv('Gross Amt', this.fmtInr(po.grsAmt))}
        ${kv('Less / Disc', this.fmtInr(po.lessAmt))}
        ${kv('Other Chg', this.fmtInr(po.othAmt))}
        ${kv('Taxable Val', this.fmtInr(po.taxVal))}
        ${kv(`CGST (${po.cgstPct}%)`, this.fmtInr(po.cgstAmt))}
        ${kv(`SGST (${po.sgstPct}%)`, this.fmtInr(po.sgstAmt))}
        <div class="bg-indigo-600 text-white rounded-lg px-2.5 py-1.5">
          <div class="text-[9.5px] font-bold uppercase opacity-85">Net Amount</div>
          <div class="text-sm font-black tabular-nums mt-0.5">${this.fmtInr(po.nettAmt)}</div>
        </div>
      </div>`;

    if (po.poType === 'dyeing') {
      body.innerHTML = `
        ${statusBadges}
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          ${kv('Vendor (Dyeing Mill)', po.partyName)}
          ${kv('PO Date / Act Date', `${po.poDate} / ${po.actDate}`)}
          ${kv('Order Against', po.ordAgainst)}
          ${kv('Payment Terms', po.payTerms)}
          ${kv('Merchandiser', po.merchandiser)}
          ${kv('Buyer / Fabric', `${po.buyerName || '—'} / ${po.fabricName || '—'}`)}
          ${kv('Certification', po.certiType)}
          ${kv('Tax / Duty', po.dutyName)}
          ${kv('Total Qty / Ord Qty', `${this.fmtKg(po.totalQtyKg)} kg / ${this.fmtKg(po.totalOrdQtyKg)} kg`)}
          ${kv('Ref No', po.refno)}
        </div>
        <div class="rounded-xl border border-fuchsia-200 bg-fuchsia-50/30 p-2.5">
          <div class="text-[10px] font-extrabold uppercase text-fuchsia-900 mb-1.5">Lab &amp; Quality Fastness Specs</div>
          <div class="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-1.5">
            ${kv('Azo Free', po.azoFree)}
            ${kv('Dry', po.dry)}
            ${kv('Wet', po.wet)}
            ${kv('Fastness', po.fastness)}
            ${kv('APE / NPE', po.apeNpe)}
            ${kv('Shade Chg', po.shadeChg)}
            ${kv('Staining', po.staining)}
            ${kv('Decharge', po.decharge)}
            ${kv('PCP Free', po.pcpFree)}
          </div>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-fuchsia-50 border-b border-fuchsia-200 font-extrabold text-fuchsia-900 text-xs">Line Items (${po.items.length})</div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-[11px]">
              <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                <tr>
                  <th class="px-2 py-1.5">#</th>
                  <th class="px-2 py-1.5">Count</th>
                  <th class="px-2 py-1.5">Actual Count</th>
                  <th class="px-2 py-1.5">Color</th>
                  <th class="px-2 py-1.5">Unit</th>
                  <th class="px-2 py-1.5 text-right">Warp Kg</th>
                  <th class="px-2 py-1.5 text-right">Weft Kg</th>
                  <th class="px-2 py-1.5 text-right">Total Kg</th>
                  <th class="px-2 py-1.5 text-right">Ord Kg</th>
                  <th class="px-2 py-1.5 text-right">Tol %</th>
                  <th class="px-2 py-1.5 text-right">Rate</th>
                  <th class="px-2 py-1.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${po.items.map((i, idx) => `<tr class="hover:bg-slate-50">
                  <td class="px-2 py-1.5 text-slate-500">${idx + 1}</td>
                  <td class="px-2 py-1.5 font-bold text-slate-900 whitespace-nowrap">${this.escHtml(i.yarnCount)}</td>
                  <td class="px-2 py-1.5 text-slate-600 whitespace-nowrap">${this.escHtml(i.actYarnCount)}</td>
                  <td class="px-2 py-1.5 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded bg-fuchsia-50 text-fuchsia-800 border border-fuchsia-200 text-[10px] font-bold">${this.escHtml(i.color)}</span></td>
                  <td class="px-2 py-1.5">${this.escHtml(i.unit || '—')}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtKg(i.wrpQty)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtKg(i.wftQty)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums font-bold">${this.fmtKg(i.totQty)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtKg((i.wrpOrdQty || 0) + (i.wftOrdQty || 0))}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${i.tolPct}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums font-semibold">₹${this.fmtKg(i.rate)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums font-bold text-indigo-800">${this.fmtInr(i.amt)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
        ${taxSummary()}
        ${po.igstAmt > 0 ? `<div class="text-[11px] text-slate-600 font-semibold">IGST (${po.igstPct}%): ${this.fmtInr(po.igstAmt)}</div>` : ''}
        ${po.remark ? `<div class="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[11px]"><b class="text-amber-900">Remarks:</b> ${this.escHtml(po.remark)}</div>` : ''}`;
      return;
    }

    if (po.poType === 'warping') {
      body.innerHTML = `
        ${statusBadges}
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          ${kv('Warper / Sizer', po.partyName)}
          ${kv('PO Date / Comp Date', `${po.poDate} / ${po.cmpDate}`)}
          ${kv('Order Type / Against', `${po.ordType || '—'} / ${po.ordAgainst || '—'}`)}
          ${kv('Payment Terms', po.payTerms)}
          ${kv('Merchandiser', po.merchandiser)}
          ${kv('Fabric / Construction', po.fabricName)}
          ${kv('Loom Type', po.loomType)}
          ${kv('Certification', po.certiType)}
          ${kv('IBPO No', po.ibpoNo)}
          ${kv('Tax / Duty', po.dutyName)}
        </div>
        <div class="rounded-xl border border-sky-200 bg-sky-50/30 p-2.5">
          <div class="text-[10px] font-extrabold uppercase text-sky-900 mb-1.5">Beam &amp; Technical Specs</div>
          <div class="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-1.5">
            ${kv('Reed', po.reed)}
            ${kv('Pick', po.pick)}
            ${kv('Width', po.width)}
            ${kv('Fab Width', po.fabWidth)}
            ${kv('Weft Width', po.weftWidth)}
            ${kv('Warp Ends', po.warpEnds)}
            ${kv('Weft Ends', po.weftEnds)}
            ${kv('Warp Mtrs', this.fmtKg(po.warpMtrs))}
            ${kv('Weft Mtrs', this.fmtKg(po.weftMtrs))}
          </div>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-sky-50 border-b border-sky-200 font-extrabold text-sky-900 text-xs">Line Items (${po.items.length})</div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-[11px]">
              <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                <tr>
                  <th class="px-2 py-1.5">#</th>
                  <th class="px-2 py-1.5">Type</th>
                  <th class="px-2 py-1.5">Count</th>
                  <th class="px-2 py-1.5">Weaver</th>
                  <th class="px-2 py-1.5 text-right">Beam</th>
                  <th class="px-2 py-1.5 text-right">Tot Beam</th>
                  <th class="px-2 py-1.5 text-right">Tot Kg</th>
                  <th class="px-2 py-1.5 text-right">Rate</th>
                  <th class="px-2 py-1.5">Rate Per</th>
                  <th class="px-2 py-1.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${po.items.map((i, idx) => `<tr class="hover:bg-slate-50">
                  <td class="px-2 py-1.5 text-slate-500">${idx + 1}</td>
                  <td class="px-2 py-1.5 font-semibold whitespace-nowrap">${this.escHtml(i.yType)}</td>
                  <td class="px-2 py-1.5 font-bold text-slate-900 whitespace-nowrap">${this.escHtml(i.yarnCount)}</td>
                  <td class="px-2 py-1.5">${this.escHtml(i.weaverName || '—')}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${i.beam}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${i.totBeam}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums font-bold">${this.fmtKg(i.totKgs)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums font-semibold">₹${this.fmtKg(i.rate)}</td>
                  <td class="px-2 py-1.5 whitespace-nowrap">${this.escHtml(i.ratePer || '—')}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums font-bold text-indigo-800">${this.fmtInr(i.amt)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
        ${taxSummary()}
        ${po.igstAmt > 0 ? `<div class="text-[11px] text-slate-600 font-semibold">IGST (${po.igstPct}%): ${this.fmtInr(po.igstAmt)}</div>` : ''}
        ${po.remark ? `<div class="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[11px]"><b class="text-amber-900">Remarks:</b> ${this.escHtml(po.remark)}</div>` : ''}`;
      return;
    }

    // Weaving PO (Vendor_Order)
    const coolyVal = po.coolyType === 'Per Pick' ? (po.coolyPick || po.coolyMtr) : (po.coolyMtr || po.coolyPick);
    const coolyRate = po.coolyType === 'Per Pick' ? `₹${coolyVal} / pick` : `₹${coolyVal} / mtr`;
    body.innerHTML = `
      ${statusBadges}
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        ${kv('Weaver (Vendor)', po.partyName)}
        ${kv('PO Date', po.poDate)}
        ${kv('Buyer', po.buyerName)}
        ${kv('Buyer PO / Date', `${po.buyerPo || '—'} / ${po.buyerPoDate}`)}
        ${kv('Loom Type / Agent', `${po.loomType || '—'} / ${po.agentName || '—'}`)}
        <div class="col-span-2 sm:col-span-3 lg:col-span-3">${kv('Construction', po.construction)}</div>
        ${kv('Cooly Type & Rate', `${po.coolyType || '—'} • ${coolyRate}`)}
        ${kv('Order Mtrs', `${this.fmtKg(po.orderMtr)} m`)}
      </div>
      <div class="rounded-xl border border-emerald-200 bg-emerald-50/30 p-2.5">
        <div class="text-[10px] font-extrabold uppercase text-emerald-900 mb-1.5">Loom, Width &amp; Yarn Specs</div>
        <div class="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-10 gap-1.5">
          ${kv('Warp Mtr', this.fmtKg(po.warpMtr))}
          ${kv('Warp Issue', this.fmtKg(po.warpIssue))}
          ${kv('Warp Ends', po.warpEnds)}
          ${kv('Crimp %', po.crimp)}
          ${kv('Shrink %', po.shrinkage)}
          ${kv('On-Loom Reed', po.onLoomReed)}
          ${kv('Pick Table', po.pickOnTable)}
          ${kv('Warp Wid', po.warpWidth)}
          ${kv('Weft Wid', po.weftWidth)}
          ${kv('Fab / Cloth Wid', `${po.fabWidth} / ${po.onClothWidth}`)}
        </div>
      </div>
      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-1.5 bg-emerald-50 border-b border-emerald-200 font-extrabold text-emerald-900 text-xs">
          Yarn Allocation (${po.items.length}) — Total: ${this.fmtKg(po.totalTkg)} kg • Req: ${this.fmtKg(po.totalRkg)} kg • Hank: ${this.fmtKg(po.totalHanKg)} kg
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>
                <th class="px-2 py-1.5">Sno</th>
                <th class="px-2 py-1.5">Type</th>
                <th class="px-2 py-1.5">Count</th>
                <th class="px-2 py-1.5">Color</th>
                <th class="px-2 py-1.5 text-right">Ends</th>
                <th class="px-2 py-1.5">Form</th>
                <th class="px-2 py-1.5 text-right">Total Kg</th>
                <th class="px-2 py-1.5 text-right">Hank Kg</th>
                <th class="px-2 py-1.5 text-right">Req Kg</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${po.items.map(i => `<tr class="hover:bg-slate-50">
                <td class="px-2 py-1.5 text-slate-500">${i.sno}</td>
                <td class="px-2 py-1.5 font-semibold whitespace-nowrap">${this.escHtml(i.yType)}</td>
                <td class="px-2 py-1.5 font-bold text-slate-900 whitespace-nowrap">${this.escHtml(i.yarnCount)}</td>
                <td class="px-2 py-1.5 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">${this.escHtml(i.color)}</span></td>
                <td class="px-2 py-1.5 text-right tabular-nums">${i.ends}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${this.escHtml(i.yarnForm || '—')}</td>
                <td class="px-2 py-1.5 text-right tabular-nums font-bold">${this.fmtKg(i.tkg)}</td>
                <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtKg(i.hanKg)}</td>
                <td class="px-2 py-1.5 text-right tabular-nums font-bold text-indigo-800">${this.fmtKg(i.rkg)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      ${(po.note || (po.orderComRemarks && po.orderComRemarks !== '-')) ? `<div class="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[11px] space-y-1">
        ${po.note ? `<div><b class="text-amber-900">Note:</b> ${this.escHtml(po.note)}</div>` : ''}
        ${(po.orderComRemarks && po.orderComRemarks !== '-') ? `<div><b class="text-amber-900">Completion Remarks (${this.escHtml(po.orderComBy || '')}):</b> ${this.escHtml(po.orderComRemarks)}</div>` : ''}
      </div>` : ''}`;
  },

  escHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
};

document.addEventListener('DOMContentLoaded', () => {
  YarnDept.init();
});
