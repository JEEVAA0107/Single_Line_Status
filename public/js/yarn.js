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
        ? 'px-2 py-1 rounded-md bg-violet-600 text-white cursor-pointer whitespace-nowrap'
        : 'px-2 py-1 rounded-md text-violet-800 hover:text-violet-950 cursor-pointer whitespace-nowrap';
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
        ? 'px-2 sm:px-2.5 py-1 rounded-md bg-indigo-600 text-white font-semibold cursor-pointer text-[11px]'
        : 'px-2 sm:px-2.5 py-1 rounded-md hover:text-slate-900 cursor-pointer text-[11px]';
    });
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

      const res = await fetch(`/api/yarn/summary?${params.toString()}`);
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
      el.classList.toggle('ring-2', active);
      el.classList.toggle('ring-indigo-600', active);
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

  renderDestinationsHtml(dests) {
    if (!dests || dests.length === 0) {
      return `<span class="text-[11px] text-slate-400">—</span>`;
    }
    return dests.map(d => {
      const topParties = (d.parties || []).slice(0, 2).map(p => `${p.name} (${this.fmtKg(p.kg)}kg)`).join(', ');
      const moreCount = (d.parties || []).length > 2 ? ` +${d.parties.length - 2}` : '';
      return `
        <div class="mb-1 last:mb-0">
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-bold ${this.destBadgeStyle(d.type)}">
            <span>${this.escHtml(d.label)}</span>
            <span class="font-black">${this.fmtKg(d.kg)} kg</span>
            <span class="opacity-70 text-[9.5px]">(${d.dcCount} DC)</span>
          </span>
          ${topParties ? `<div class="text-[10px] text-slate-500 mt-0.5 truncate max-w-[260px]" title="${this.escHtml(topParties + moreCount)}">${this.escHtml(topParties + moreCount)}</div>` : ''}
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
    if (!tbody) return;

    if (this.orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-12 text-center text-slate-400 text-xs">No designs found for current filters.</td></tr>`;
      return;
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
        </div>
        <div class="rounded-lg bg-rose-50 border border-rose-200 p-2">
          <div class="text-[9.5px] font-bold text-rose-700 uppercase">At Dyeing Bal</div>
          <div class="text-sm font-black text-rose-800 mt-0.5">${this.fmtKg(s.dyeingPendingKg)} kg</div>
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

      <!-- Where Yarn Went Breakdown -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div class="rounded-xl border border-amber-200 bg-amber-50/30 p-3">
          <div class="text-[11px] font-extrabold uppercase text-amber-900 mb-2">Greige Yarn Outward Destination Breakdown</div>
          ${this.renderDestinationsHtml(data.greyDestinations)}
        </div>
        <div class="rounded-xl border border-emerald-200 bg-emerald-50/30 p-3">
          <div class="text-[11px] font-extrabold uppercase text-emerald-900 mb-2">Dyed Yarn Outward Destination Breakdown</div>
          ${this.renderDestinationsHtml(data.dyedDestinations)}
        </div>
      </div>

      <!-- 1. Greige Yarn Outward DCs -->
      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-2 bg-amber-50 border-b border-amber-200 font-extrabold text-amber-900 text-xs">
          1. Greige Yarn Outward DCs (${(data.greyOutwardDcs || []).length}) — Dyeing / Weaver / Warping / Other
        </div>
        ${dcTable(data.greyOutwardDcs, [
          { label: 'DC No', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</span>` },
          { label: 'Date', render: r => this.escHtml(r.dcDate) },
          { label: 'Went To', render: r => `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.destBadgeStyle(r.deliveryType)}">${this.escHtml(r.deliveryType)}</span>` },
          { label: 'Party / Mill / Weaver', render: r => this.escHtml(r.partyName) },
          { label: 'Count', render: r => this.escHtml(r.yarnCount) },
          { label: 'Color', render: r => this.escHtml(r.color) },
          { label: 'Lot #', render: r => this.escHtml(r.lotNo) },
          { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[180px] truncate text-slate-600" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
          { label: 'Qty (kg)', align: 'right', render: r => this.fmtKg(r.qtyKg) }
        ])}
      </div>

      <!-- 2. Dyed Yarn Inward DCs -->
      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-2 bg-purple-50 border-b border-purple-200 font-extrabold text-purple-900 text-xs">
          2. Dyed Yarn Inward DCs (${(data.dyedInwardDcs || []).length}) — Received from Dyeing
        </div>
        ${dcTable(data.dyedInwardDcs, [
          { label: 'Ref / Out DC', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</span>` },
          { label: 'Date', render: r => this.escHtml(r.dcDate) },
          { label: 'Dyeing Mill', render: r => this.escHtml(r.partyName) },
          { label: 'Count', render: r => this.escHtml(r.yarnCount) },
          { label: 'Shade / Color', render: r => this.escHtml(r.color) },
          { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[180px] truncate text-slate-600" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
          { label: 'Sent (OrdKg)', align: 'right', render: r => this.fmtKg(r.ordQtyKg) },
          { label: 'Recd (kg)', align: 'right', render: r => `<span class="text-purple-700">${this.fmtKg(r.qtyKg)}</span>` },
          { label: 'Short (kg)', align: 'right', render: r => r.shortKg > 0 ? `<span class="text-rose-600">${this.fmtKg(r.shortKg)}</span>` : '0' }
        ])}
      </div>

      <!-- 3. Dyed Yarn Outward DCs -->
      <div class="rounded-xl border border-slate-200 overflow-hidden">
        <div class="px-3 py-2 bg-emerald-50 border-b border-emerald-200 font-extrabold text-emerald-900 text-xs">
          3. Dyed Yarn Outward DCs (${(data.dyedOutwardDcs || []).length}) — Issued to Weaver / Warping / Other
        </div>
        ${dcTable(data.dyedOutwardDcs, [
          { label: 'DC No', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.Dly_Dcno)}</span>` },
          { label: 'Date', render: r => this.escHtml(r.dcDate) },
          { label: 'Went To', render: r => `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.destBadgeStyle(r.deliveryType)}">${this.escHtml(r.deliveryType)}</span>` },
          { label: 'Weaver / Warper Name', render: r => this.escHtml(r.partyName) },
          { label: 'Count', render: r => this.escHtml(r.yarnCount) },
          { label: 'Shade / Color', render: r => this.escHtml(r.color) },
          { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[180px] truncate text-slate-600" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
          { label: 'Qty (kg)', align: 'right', render: r => `<span class="text-emerald-700">${this.fmtKg(r.qtyKg)}</span>` }
        ])}
      </div>

      <!-- 4. BOM Requirements & 5. Returns -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-3">
        <div class="xl:col-span-5 rounded-xl border border-slate-200 overflow-hidden">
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

        <div class="xl:col-span-7 rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-2 bg-slate-100 border-b border-slate-200 font-extrabold text-slate-800 text-xs">
            Yarn Returns / Process Receipts (${(data.returns || []).length})
          </div>
          ${dcTable(data.returns, [
            { label: 'Type', render: r => this.escHtml(r.category) },
            { label: 'Ref / DC', render: r => `<span class="font-bold text-slate-900">${this.escHtml(r.refno)}</span>` },
            { label: 'Date', render: r => this.escHtml(r.dcDate) },
            { label: 'From', render: r => `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.destBadgeStyle(r.returnFrom)}">${this.escHtml(r.returnFrom)}</span>` },
            {
              label: 'Vendor / Party (Mill)',
              render: r => {
                const party = r.partyName && r.partyName !== '-' ? r.partyName : '';
                const mill = r.millName && r.millName !== '-' ? r.millName : '';
                if (!party && !mill) return '<span class="text-slate-400">—</span>';
                return `<div class="max-w-[200px] truncate" title="${this.escHtml(party || mill)}"><span class="font-semibold text-slate-900">${this.escHtml(party || mill)}</span>${(party && mill && mill !== party) ? `<div class="text-[9.5px] text-slate-400 truncate">Mill: ${this.escHtml(mill)}</div>` : ''}</div>`;
              }
            },
            { label: 'Remarks', render: r => (r.remarks && r.remarks !== '-') ? `<span class="inline-block max-w-[160px] truncate text-slate-600" title="${this.escHtml(r.remarks)}">${this.escHtml(r.remarks)}</span>` : '<span class="text-slate-300">—</span>' },
            { label: 'Qty (kg)', align: 'right', render: r => this.fmtKg(r.qtyKg) }
          ])}
        </div>
      </div>
    `;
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
