/**
 * Stock Reports Controller (Inhouse, Dyeing, Warping/Sizing, Weaving)
 * STRICTLY READ-ONLY ERP reporting with interactive Chart.js visuals & movement ledger modals.
 */
const StockReports = {
  activeTab: 'inhouse',   // 'inhouse' | 'dyeing' | 'warping' | 'weaving'
  viewMode: 'detail',     // 'detail' | 'vendor' | 'count' | 'monthly'
  chartGroup: 'party',    // 'party' | 'count'
  greyOnly: true,
  fromDate: '',
  toDate: '',
  preset: 'all',
  yarnCount: 'ALL',
  availableCounts: [],
  countMenuOpen: false,
  countSearch: '',
  page: 1,
  totalPages: 1,
  rows: [],
  overview: null,
  lastReport: null,
  stageChart: null,
  topChart: null,
  _seq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  fmtKg(v) {
    const n = Number(v) || 0;
    return `${n.toLocaleString('en-IN', { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 1 })} kg`;
  },

  fmtNum(v, dec = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  },

  fmtMoney(v) {
    const n = Number(v) || 0;
    if (n <= 0) return '₹0';
    if (n >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`;
    if (n >= 100000) return `₹${(n / 100000).toFixed(2)} L`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
  },

  setLoading(flag) {
    const bar = document.getElementById('stk-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  goBack(e) {
    if (e) e.preventDefault();
    window.location.href = '/';
  },

  init() {
    const params = new URLSearchParams(window.location.search);
    const t = (params.get('tab') || '').toLowerCase();
    if (['inhouse', 'dyeing', 'warping', 'weaving'].includes(t)) {
      this.activeTab = t;
    }
    this.updateTabStyles();
    window.addEventListener('scroll', () => {
      const btn = document.getElementById('stk-scroll-top');
      if (btn) btn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeModal();
        this.closeCountMenu();
      }
    });
    document.addEventListener('click', (e) => {
      const wrap = document.getElementById('stk-count-wrap');
      if (this.countMenuOpen && wrap && !wrap.contains(e.target)) {
        this.closeCountMenu();
      }
    });

    this.loadOverview(false);
    this.loadReport(1, false);
  },

  refreshAll() {
    this.loadOverview(true);
    this.loadReport(1, true);
  },

  switchTab(tab) {
    if (!['inhouse', 'dyeing', 'warping', 'weaving'].includes(tab)) return;
    this.activeTab = tab;
    this.page = 1;
    this.updateTabStyles();
    if (this.countMenuOpen) this.renderCountMenu();
    this.loadReport(1, false);
  },

  updateTabStyles() {
    const colors = {
      inhouse: 'bg-cyan-700 text-white shadow-2xs',
      dyeing: 'bg-fuchsia-700 text-white shadow-2xs',
      warping: 'bg-amber-600 text-white shadow-2xs',
      weaving: 'bg-emerald-700 text-white shadow-2xs'
    };
    document.querySelectorAll('[data-stk-tab]').forEach(btn => {
      const t = btn.getAttribute('data-stk-tab');
      btn.className = t === this.activeTab
        ? `px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${colors[t]}`
        : 'px-2.5 py-1 rounded-md text-cyan-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    });

    ['inhouse', 'dyeing', 'warping', 'weaving'].forEach(t => {
      const card = document.getElementById(`stk-card-${t}`);
      if (!card) return;
      card.classList.toggle('shadow-md', t === this.activeTab);
    });

    const gdnSel = document.getElementById('stk-godown');
    if (gdnSel) gdnSel.classList.toggle('hidden', this.activeTab !== 'inhouse');

    const greyBtn = document.getElementById('stk-grey-toggle');
    if (greyBtn) {
      greyBtn.classList.toggle('hidden', !['warping', 'weaving'].includes(this.activeTab));
      greyBtn.textContent = this.greyOnly ? 'Grey Yarn Only ✓' : 'Grey + Dyed (All)';
      greyBtn.className = `${['warping', 'weaving'].includes(this.activeTab) ? '' : 'hidden '}px-2.5 py-1 rounded-lg font-bold cursor-pointer ${this.greyOnly ? 'bg-emerald-600 text-white' : 'bg-indigo-50 text-indigo-800 border border-indigo-200'}`;
    }
  },

  setViewMode(mode) {
    this.viewMode = ['vendor', 'count', 'monthly'].includes(mode) ? mode : 'detail';
    ['detail', 'vendor', 'count', 'monthly'].forEach(m => {
      const btn = document.getElementById(`stk-view-${m}`);
      if (!btn) return;
      btn.className = this.viewMode === m
        ? 'px-2.5 py-1 rounded-lg bg-slate-900 text-white font-bold cursor-pointer'
        : 'px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 font-bold cursor-pointer';
    });
    this.loadReport(1, false);
  },

  mergeAvailableCounts() {
    const map = new Map();
    const pipe = Array.isArray(this.overview?.availableCounts) ? this.overview.availableCounts : [];
    for (const c of pipe) {
      map.set(c.name, {
        name: c.name,
        totalKg: Number(c.totalKg) || 0,
        inhouseKg: Number(c.inhouseKg) || 0,
        dyeingKg: Number(c.dyeingKg) || 0,
        warpingKg: Number(c.warpingKg) || 0,
        weavingKg: Number(c.weavingKg) || 0,
        posRows: Number(c.posRows) || 0,
        totalRows: Number(c.totalRows) || 0,
        tabKg: 0
      });
    }
    const stageField = { inhouse: 'inhouseKg', dyeing: 'dyeingKg', warping: 'warpingKg', weaving: 'weavingKg' }[this.activeTab];
    for (const c of map.values()) {
      c.tabKg = stageField ? (c[stageField] || 0) : c.totalKg;
    }
    // Merge any extra counts from active tab (e.g. dyed yarn when Grey+Dyed is toggled on)
    const tabCounts = Array.isArray(this.lastReport?.availableCounts) ? this.lastReport.availableCounts : [];
    for (const tc of tabCounts) {
      if (!map.has(tc.name)) {
        map.set(tc.name, {
          name: tc.name,
          totalKg: Number(tc.balanceKg) || 0,
          inhouseKg: 0, dyeingKg: 0, warpingKg: 0, weavingKg: 0,
          posRows: Number(tc.posCount) || 0,
          totalRows: Number(tc.count) || 0,
          tabKg: Number(tc.balanceKg) || 0
        });
      } else {
        const cur = map.get(tc.name);
        if (this.activeTab === 'warping' || this.activeTab === 'weaving') {
          cur.tabKg = Number(tc.balanceKg) || 0;
        }
      }
    }
    this.availableCounts = Array.from(map.values()).sort((a, b) => (b.tabKg - a.tabKg) || (b.totalKg - a.totalKg) || a.name.localeCompare(b.name));
    this.updateCountButton();
  },

  updateCountButton() {
    const btn = document.getElementById('stk-count-btn');
    const lbl = document.getElementById('stk-count-label');
    const clr = document.getElementById('stk-count-clear');
    const badge = document.getElementById('stk-count-total-badge');
    const totalN = this.availableCounts.length;
    if (badge) badge.textContent = `${totalN.toLocaleString('en-IN')} counts`;
    const isActive = this.yarnCount && this.yarnCount !== 'ALL';
    if (lbl) lbl.textContent = isActive ? this.yarnCount : `All Counts (${totalN})`;
    if (clr) {
      clr.classList.toggle('hidden', !isActive);
      clr.classList.toggle('inline-flex', isActive);
    }
    if (btn) {
      btn.className = isActive
        ? 'h-8 px-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-700 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[230px]'
        : 'h-8 px-2.5 rounded-lg bg-indigo-50/80 hover:bg-indigo-100/80 text-indigo-900 border border-indigo-200 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[230px]';
    }
    this.renderCountChip();
  },

  renderCountChip() {
    const chip = document.getElementById('stk-count-chip');
    if (!chip) return;
    if (!this.yarnCount || this.yarnCount === 'ALL') {
      chip.classList.add('hidden');
      chip.innerHTML = '';
      return;
    }
    const st = this.overview?.stages || {};
    chip.classList.remove('hidden');
    chip.innerHTML = `
      <span class="font-bold text-slate-500 uppercase text-[9.5px]">Active Count:</span>
      <span class="px-2 py-0.5 rounded-full bg-indigo-600 text-white font-bold inline-flex items-center gap-1">
        ${this.esc(this.yarnCount)}
        <button type="button" onclick="StockReports.clearCount()" class="ml-0.5 hover:text-indigo-200 cursor-pointer" title="Clear count filter">×</button>
      </span>
      <span class="px-2 py-0.5 rounded bg-cyan-50 border border-cyan-200 text-cyan-900 font-semibold">Inhouse: <b>${this.fmtKg(st.inhouse?.summary?.positiveBalKg)}</b></span>
      <span class="px-2 py-0.5 rounded bg-fuchsia-50 border border-fuchsia-200 text-fuchsia-900 font-semibold">Dyeing: <b>${this.fmtKg(st.dyeing?.summary?.positiveBalKg)}</b></span>
      <span class="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 font-semibold">Warping: <b>${this.fmtKg(st.warping?.summary?.positiveBalKg)}</b></span>
      <span class="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold">Weaving: <b>${this.fmtKg(st.weaving?.summary?.positiveBalKg)}</b></span>
      <button type="button" onclick="StockReports.clearCount()" class="ml-auto text-indigo-700 hover:text-indigo-900 font-bold underline cursor-pointer">Show All Counts</button>`;
  },

  toggleCountMenu() {
    this.countMenuOpen = !this.countMenuOpen;
    const menu = document.getElementById('stk-count-menu');
    const btn = document.getElementById('stk-count-btn');
    if (menu) menu.classList.toggle('hidden', !this.countMenuOpen);
    if (btn) btn.setAttribute('aria-expanded', String(this.countMenuOpen));
    if (this.countMenuOpen) {
      this.countSearch = '';
      const inp = document.getElementById('stk-count-search');
      if (inp) {
        inp.value = '';
        setTimeout(() => inp.focus(), 20);
      }
      this.renderCountMenu();
    }
  },

  closeCountMenu() {
    this.countMenuOpen = false;
    const menu = document.getElementById('stk-count-menu');
    const btn = document.getElementById('stk-count-btn');
    if (menu) menu.classList.add('hidden');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  },

  filterCountMenu(q) {
    this.countSearch = String(q || '').trim().toLowerCase();
    this.renderCountMenu();
  },

  renderCountMenu() {
    const listEl = document.getElementById('stk-count-list');
    if (!listEl) return;
    const q = this.countSearch;
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const filtered = tokens.length > 0
      ? this.availableCounts.filter(c => tokens.every(tok => c.name.toLowerCase().includes(tok)))
      : this.availableCounts;

    const allActive = !this.yarnCount || this.yarnCount === 'ALL';
    const stageShort = { inhouse: 'Inhouse', dyeing: 'Dyeing', warping: 'Warping', weaving: 'Weaving' }[this.activeTab];
    const items = [
      `<button type="button" data-count-val="ALL"
        class="w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${allActive ? 'bg-indigo-600 text-white font-bold' : 'hover:bg-indigo-50 text-slate-800 font-semibold'}">
        <span>All Counts</span>
        <span class="text-[10px] ${allActive ? 'text-indigo-100' : 'text-slate-500'}">${this.availableCounts.length.toLocaleString('en-IN')} counts</span>
      </button>`
    ];

    if (filtered.length === 0) {
      items.push(`<div class="px-3 py-4 text-center text-slate-400 text-[11px]">No counts match "${this.esc(q)}".</div>`);
    } else {
      for (const c of filtered) {
        const active = !allActive && c.name.toLowerCase() === this.yarnCount.toLowerCase();
        const subParts = [];
        if (c.tabKg > 0.05) subParts.push(`${stageShort}: ${this.fmtNum(c.tabKg, 0)} kg`);
        if (c.totalKg > 0.05 && Math.abs(c.totalKg - c.tabKg) > 0.5) subParts.push(`All: ${this.fmtNum(c.totalKg, 0)} kg`);
        if (c.totalKg <= 0.05) subParts.push(`0 kg (${c.totalRows} cleared/neg)`);
        items.push(`
          <button type="button" data-count-val="${this.esc(c.name)}"
            class="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${active ? 'bg-indigo-600 text-white font-bold' : 'hover:bg-cyan-50 text-slate-800'}">
            <div class="min-w-0">
              <div class="font-semibold truncate">${this.esc(c.name)}</div>
              <div class="text-[9.5px] ${active ? 'text-indigo-100' : (c.tabKg > 0.05 ? 'text-cyan-800' : 'text-slate-400')} truncate">${this.esc(subParts.join(' • '))}</div>
            </div>
            <span class="text-[10px] font-bold tabular-nums shrink-0 ${active ? 'text-white' : (c.totalKg > 0.05 ? 'text-slate-700' : 'text-slate-400')}">${this.fmtNum(c.totalKg, 0)} kg</span>
          </button>`);
      }
    }

    listEl.innerHTML = items.join('');
    listEl.querySelectorAll('button[data-count-val]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.selectCount(btn.getAttribute('data-count-val'));
      });
    });
  },

  selectCount(name, switchToDetail = false) {
    const val = (!name || name === 'ALL') ? 'ALL' : String(name);
    this.yarnCount = val;
    this.closeCountMenu();
    this.updateCountButton();
    this.loadOverview(false);
    if (switchToDetail && this.viewMode !== 'detail') {
      this.setViewMode('detail');
    } else {
      this.loadReport(1, false);
    }
  },

  clearCount() {
    this.selectCount('ALL', false);
  },

  monthBounds(ym) {
    const [y, m] = String(ym || '').split('-').map(Number);
    if (!y || !m) return { from: '', to: '' };
    const lastDay = new Date(y, m, 0).getDate();
    const pad = n => String(n).padStart(2, '0');
    return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay)}` };
  },

  updatePresetUI(labelOverride = '') {
    const labels = {
      all: 'All Records',
      month: 'This Month',
      last_month: 'Last Month',
      '90d': 'Last 90 Days',
      year: 'This Year'
    };
    const lbl = document.getElementById('stk-period-label');
    if (lbl) lbl.textContent = labelOverride || labels[this.preset] || 'Custom';
    document.querySelectorAll('[data-stk-preset]').forEach(btn => {
      const act = btn.getAttribute('data-stk-preset') === this.preset;
      btn.className = act ? 'dd-item bg-indigo-600 text-white font-semibold' : 'dd-item';
    });
  },

  applyPreset(preset) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = fmt(now);
    let from = '';
    let to = '';
    let monthVal = '';

    if (preset === 'month') {
      from = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
      to = today;
      monthVal = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    } else if (preset === 'last_month') {
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      monthVal = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
      const b = this.monthBounds(monthVal);
      from = b.from;
      to = b.to;
    } else if (preset === '90d') {
      from = fmt(new Date(now.getTime() - 90 * 86400000));
      to = today;
    } else if (preset === 'year') {
      from = `${now.getFullYear()}-01-01`;
      to = today;
    }

    this.preset = preset;
    this.fromDate = from;
    this.toDate = to;
    document.getElementById('stk-from').value = from;
    document.getElementById('stk-to').value = to;
    document.getElementById('stk-month').value = monthVal;
    this.updatePresetUI();
    if (window.HeaderNav) window.HeaderNav.closeAll();
    this.loadOverview(false);
    this.loadReport(1, false);
  },

  onMonthPick(ym) {
    if (!ym) {
      this.applyPreset('all');
      return;
    }
    const b = this.monthBounds(ym);
    this.preset = 'custom';
    this.fromDate = b.from;
    this.toDate = b.to;
    document.getElementById('stk-from').value = b.from;
    document.getElementById('stk-to').value = b.to;
    this.updatePresetUI(ym);
    this.loadOverview(false);
    this.loadReport(1, false);
  },

  onDateRangeChange() {
    this.fromDate = document.getElementById('stk-from').value || '';
    this.toDate = document.getElementById('stk-to').value || '';
    document.getElementById('stk-month').value = '';
    this.preset = (!this.fromDate && !this.toDate) ? 'all' : 'custom';
    this.updatePresetUI((this.fromDate || this.toDate) ? `${this.fromDate || '…'} → ${this.toDate || '…'}` : 'All Records');
    this.loadOverview(false);
    this.loadReport(1, false);
  },

  drillToMonth(ym) {
    const b = this.monthBounds(ym);
    this.preset = 'custom';
    this.fromDate = b.from;
    this.toDate = b.to;
    document.getElementById('stk-month').value = ym;
    document.getElementById('stk-from').value = b.from;
    document.getElementById('stk-to').value = b.to;
    this.updatePresetUI(ym);
    this.loadOverview(false);
    this.setViewMode('detail');
  },

  toggleGreyOnly() {
    this.greyOnly = !this.greyOnly;
    this.updateTabStyles();
    this.loadReport(1, false);
  },

  setChartGroup(grp) {
    this.chartGroup = grp === 'count' ? 'count' : 'party';
    document.getElementById('stk-chart-party-btn').className = this.chartGroup === 'party'
      ? 'px-2 py-0.5 rounded bg-white text-indigo-700 shadow-2xs cursor-pointer'
      : 'px-2 py-0.5 rounded text-slate-600 cursor-pointer';
    document.getElementById('stk-chart-count-btn').className = this.chartGroup === 'count'
      ? 'px-2 py-0.5 rounded bg-white text-indigo-700 shadow-2xs cursor-pointer'
      : 'px-2 py-0.5 rounded text-slate-600 cursor-pointer';
    if (this.lastReport) this.renderTopChart(this.lastReport);
  },

  onFilterChange(page = 1) {
    this.loadReport(page, false);
  },

  onSearch(e) {
    if (e) e.preventDefault();
    this.loadReport(1, false);
  },

  clearSearch() {
    document.getElementById('stk-search').value = '';
    this.loadReport(1, false);
  },

  resetFilters() {
    document.getElementById('stk-search').value = '';
    document.getElementById('stk-godown').value = 'ALL';
    document.getElementById('stk-org').value = 'ALL';
    document.getElementById('stk-balance').value = 'POSITIVE';
    document.getElementById('stk-sort-by').value = 'bal_desc';
    document.getElementById('stk-month').value = '';
    document.getElementById('stk-from').value = '';
    document.getElementById('stk-to').value = '';
    this.fromDate = '';
    this.toDate = '';
    this.preset = 'all';
    this.yarnCount = 'ALL';
    this.greyOnly = true;
    this.updatePresetUI();
    this.updateCountButton();
    if (window.HeaderNav) window.HeaderNav.refreshAll();
    this.updateTabStyles();
    this.loadOverview(false);
    this.setViewMode('detail');
  },

  async loadOverview(forceRefresh = false) {
    try {
      const qs = new URLSearchParams();
      if (this.fromDate) qs.set('fromDate', this.fromDate);
      if (this.toDate) qs.set('toDate', this.toDate);
      if (this.yarnCount && this.yarnCount !== 'ALL') qs.set('yarnCount', this.yarnCount);
      if (forceRefresh) qs.set('refresh', '1');
      const res = await fetch(`/api/stock/overview${qs.toString() ? `?${qs.toString()}` : ''}`);
      const json = await res.json();
      if (!json.success) return;
      this.overview = json;
      this.mergeAvailableCounts();
      this.renderOverviewKpis(json);
      this.renderStageChart(json);
    } catch (err) {
      console.error('Stock overview error:', err);
    }
  },

  renderOverviewKpis(data) {
    const t = data.totals || {};
    const st = data.stages || {};
    const dr = data.dateRange || {};
    const cntLbl = data.yarnCount ? ` • Count: ${data.yarnCount}` : '';

    document.getElementById('kpi-stk-total-kg').textContent = this.fmtKg(t.pipelineGreyKg);
    document.getElementById('kpi-stk-total-val').textContent = `Est. Value: ${this.fmtMoney(t.pipelineValueRs)}`;
    const minInh = st.inhouse?.range?.minDt || '-';
    const maxInh = st.inhouse?.range?.maxDt || '-';
    document.getElementById('kpi-stk-date-range').textContent = (dr.isAllRecords
      ? `ALL Records (${minInh} → ${maxInh})`
      : `Filtered: ${dr.fromDate || 'Start'} → ${dr.toDate || 'Today'}`) + cntLbl;

    const setCard = (prefix, stage, unitLbl) => {
      if (!stage) return;
      const sm = stage.summary || {};
      document.getElementById(`kpi-${prefix}-cnt`).textContent = `${(sm.positiveRows || 0).toLocaleString('en-IN')} ${unitLbl}`;
      document.getElementById(`kpi-${prefix}-kg`).textContent = this.fmtKg(sm.positiveBalKg);
      document.getElementById(`kpi-${prefix}-val`).textContent = `Val: ${this.fmtMoney(sm.positiveValueRs)}`;
      document.getElementById(`kpi-${prefix}-sub`).textContent = `In: ${this.fmtKg(sm.totalInKg)} • Red: ${this.fmtKg(sm.totalReducedKg)}`;
    };
    setCard('inh', st.inhouse, 'lots');
    setCard('dye', st.dyeing, 'ord');
    setCard('wrp', st.warping, 'ord');
    setCard('wev', st.weaving, 'ord');
  },

  renderStageChart(data) {
    const canvas = document.getElementById('chart-stk-stage');
    if (!canvas || typeof Chart === 'undefined') return;
    const t = data.totals || {};
    const labels = ['Inhouse Godown', 'At Dyeing', 'At Warping/Sizing', 'At Weaving'];
    const keys = ['inhouse', 'dyeing', 'warping', 'weaving'];
    const vals = [t.inhouseKg || 0, t.dyeingKg || 0, t.warpingGreyKg || 0, t.weavingGreyKg || 0];

    if (this.stageChart) this.stageChart.destroy();
    this.stageChart = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data: vals,
          backgroundColor: ['#0e7490', '#a21caf', '#d97706', '#047857'],
          borderWidth: 2,
          borderColor: '#ffffff'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        onClick: (_e, elems) => {
          if (elems && elems.length > 0) this.switchTab(keys[elems[0].index]);
        },
        plugins: {
          legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10, weight: 'bold' } } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.label}: ${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })} kg`
            }
          }
        }
      }
    });
  },

  renderTopChart(rep) {
    const canvas = document.getElementById('chart-stk-top');
    if (!canvas || typeof Chart === 'undefined') return;
    const tabNames = {
      inhouse: 'Inhouse Godown',
      dyeing: 'Grey Yarn at Dyeing',
      warping: 'Warping / Sizing',
      weaving: 'Weaving'
    };

    if (this.viewMode === 'monthly') {
      const mList = (rep.monthly || []).slice(0, 14).reverse();
      document.getElementById('chart-stk-top-title').textContent = `Monthly Movement (In + vs Reduced −) • ${tabNames[this.activeTab]}`;
      if (this.topChart) this.topChart.destroy();
      this.topChart = new Chart(canvas, {
        type: 'bar',
        data: {
          labels: mList.map(x => x.ym),
          datasets: [
            { label: 'In / Delivered (+)', data: mList.map(x => x.inKg), backgroundColor: '#0e7490', borderRadius: 4 },
            { label: 'Issued / Consumed (−)', data: mList.map(x => x.reducedKg), backgroundColor: '#10b981', borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          onClick: (_e, elems) => {
            if (elems && elems.length > 0 && mList[elems[0].index]) {
              this.drillToMonth(mList[elems[0].index].ym);
            }
          },
          scales: {
            y: { ticks: { font: { size: 10 }, callback: v => `${(Number(v) / 1000).toFixed(0)}k` }, grid: { color: '#f1f5f9' } },
            x: { ticks: { font: { size: 9.5, weight: 'bold' } }, grid: { display: false } }
          },
          plugins: {
            legend: { position: 'top', labels: { boxWidth: 10, font: { size: 10, weight: 'bold' } } },
            tooltip: {
              callbacks: {
                label: ctx => `${ctx.dataset.label}: ${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })} kg`
              }
            }
          }
        }
      });
      return;
    }

    const barColors = { inhouse: '#0e7490', dyeing: '#a21caf', warping: '#d97706', weaving: '#047857' };
    const list = this.chartGroup === 'count' ? (rep.topCounts || []) : (rep.topParties || []);
    document.getElementById('chart-stk-top-title').textContent =
      `Top 10 ${this.chartGroup === 'count' ? 'Yarn Counts' : 'Mills / Vendors'} • ${tabNames[this.activeTab]}`;

    if (this.topChart) this.topChart.destroy();
    this.topChart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: list.map(x => x.name.length > 26 ? `${x.name.slice(0, 26)}…` : x.name),
        datasets: [{
          label: 'Balance Stock (kg)',
          data: list.map(x => x.balanceKg),
          backgroundColor: barColors[this.activeTab] || '#0e7490',
          borderRadius: 5,
          barThickness: 14
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        onClick: (_e, elems) => {
          if (elems && elems.length > 0 && list[elems[0].index]) {
            const picked = list[elems[0].index].name;
            if (this.chartGroup === 'count') {
              this.selectCount(picked, false);
            } else {
              document.getElementById('stk-search').value = picked;
              this.loadReport(1, false);
            }
          }
        },
        scales: {
          x: { ticks: { font: { size: 10 }, callback: v => `${Number(v).toLocaleString('en-IN')} kg` }, grid: { color: '#f1f5f9' } },
          y: { ticks: { font: { size: 10, weight: '600' } }, grid: { display: false } }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })} kg (${list[ctx.dataIndex]?.count || 0} rows)`
            }
          }
        }
      }
    });
  },

  async loadReport(page = 1, forceRefresh = false) {
    const seq = ++this._seq;
    if (this._abortCtrl) { try { this._abortCtrl.abort(); } catch {} }
    this._abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.setLoading(true);
    try {
      const qs = new URLSearchParams({
        fromDate: this.fromDate || '',
        toDate: this.toDate || '',
        greyOnly: this.greyOnly ? '1' : '0',
        balanceFilter: document.getElementById('stk-balance').value || 'POSITIVE',
        godown: document.getElementById('stk-godown').value || 'ALL',
        orgSh: document.getElementById('stk-org').value || 'ALL',
        yarnCount: this.yarnCount || 'ALL',
        search: (document.getElementById('stk-search').value || '').trim(),
        sortBy: document.getElementById('stk-sort-by').value || 'bal_desc',
        viewMode: this.viewMode,
        page: String(Math.max(1, page)),
        limit: String(document.getElementById('stk-limit').value || 100)
      });
      if (forceRefresh) qs.set('refresh', '1');

      const res = await fetch(`/api/stock/report/${this.activeTab}?${qs.toString()}`, this._abortCtrl ? { signal: this._abortCtrl.signal } : undefined);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load stock report');

      this.lastReport = json;
      this.rows = json.rows || [];
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;
      this.mergeAvailableCounts();

      if (this.activeTab === 'inhouse' && Array.isArray(json.godowns)) {
        const gSel = document.getElementById('stk-godown');
        const prev = gSel.value || 'ALL';
        if (gSel.options.length <= 1) {
          gSel.innerHTML = `<option value="ALL">All Godowns</option>` +
            json.godowns.map(g => `<option value="${this.esc(g)}">${this.esc(g)}</option>`).join('');
          gSel.value = prev;
        }
      }

      document.getElementById('stk-formula-note').textContent = json.formula || '—';
      document.getElementById('stk-source-note').textContent = `Source: ${json.source || '-'}`;
      document.getElementById('stk-filtered-bal').textContent = `Pos Bal: ${this.fmtKg(json.summary?.positiveBalKg)} • Net: ${this.fmtKg(json.summary?.netBalKg)}`;
      document.getElementById('stk-result-meta').textContent = `${(json.totalMatched || 0).toLocaleString('en-IN')} rows • ${json.queryTimeMs || 0}ms`;

      const start = json.totalMatched === 0 ? 0 : ((this.page - 1) * json.limit) + 1;
      const end = Math.min(json.totalMatched, this.page * json.limit);
      document.getElementById('stk-page-range').textContent = `Showing ${start.toLocaleString('en-IN')} – ${end.toLocaleString('en-IN')} of ${(json.totalMatched || 0).toLocaleString('en-IN')} rows`;
      document.getElementById('stk-page-ind').textContent = `Page ${this.page} / ${this.totalPages}`;
      document.getElementById('stk-btn-prev').disabled = this.page <= 1;
      document.getElementById('stk-btn-next').disabled = this.page >= this.totalPages;

      this.renderTopChart(json);
      this.renderTable();
    } catch (err) {
      if ((err && err.name === 'AbortError') || seq !== this._seq) return;
      document.getElementById('stk-tbody').innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  statusBadge(bal) {
    if (bal > 0.05) return `<span class="px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-800 border border-cyan-200 text-[9.5px] font-bold">In Stock</span>`;
    if (bal < -0.05) return `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[9.5px] font-bold">Check (−)</span>`;
    return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9.5px] font-bold">Cleared</span>`;
  },

  renderTable() {
    const thead = document.getElementById('stk-thead');
    const tbody = document.getElementById('stk-tbody');
    const tfoot = document.getElementById('stk-tfoot');
    const mobile = document.getElementById('stk-mobile-cards');

    const renderStockFoot = (cols, label, rows, useNet = false) => {
      if (!tfoot) return;
      if (!rows.length) { tfoot.innerHTML = ''; return; }
      const s = rows.reduce((a, r) => {
        a.cnt += Number(r.count) || 0;
        a.inKg += Number(r.inKg) || 0;
        a.redKg += Number(r.reducedKg) || 0;
        a.retKg += Number(r.returnedKg) || 0;
        a.bal += Number(useNet ? r.netKg : (r.balanceKg > 0.05 ? r.balanceKg : r.netKg ?? r.balanceKg)) || 0;
        a.val += Math.abs(Number(r.valueRs) || 0);
        return a;
      }, { cnt: 0, inKg: 0, redKg: 0, retKg: 0, bal: 0, val: 0 });
      tfoot.innerHTML = cols(s);
    };

    if (this.viewMode === 'monthly') {
      thead.innerHTML = `<tr>
        <th class="px-2.5 py-2" style="width:16%">Month</th>
        <th class="px-2 py-2 text-right" style="width:10%">Lots / Ord</th>
        <th class="px-2 py-2 text-right" style="width:16%">In / Delivered (+)</th>
        <th class="px-2 py-2 text-right" style="width:16%">Issued / Used (−)</th>
        <th class="px-2 py-2 text-right" style="width:12%">Returned (−)</th>
        <th class="px-2 py-2 text-right" style="width:16%">Net Balance (kg)</th>
        <th class="px-2 py-2 text-right" style="width:14%">Est. Value ₹</th>
      </tr>`;
      renderStockFoot(s => `<tr>
        <td class="px-2.5 py-2">TOTAL (${this.rows.length} mo)</td>
        <td class="px-2 py-2 text-right tabular-nums">${s.cnt.toLocaleString('en-IN')}</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.inKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.redKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.retKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums">${s.bal >= 0 ? '+' : ''}${this.fmtNum(s.bal, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtMoney(s.val)}</td>
      </tr>`, 'TOTAL', this.rows, true);
      tbody.innerHTML = this.rows.map(r => `
        <tr onclick="StockReports.drillToMonth('${this.esc(r.ym)}')" class="cursor-pointer hover:bg-cyan-50/40" title="Click to view ${this.esc(r.ym)} detail">
          <td class="px-2.5 py-2 font-mono font-black text-cyan-900">${this.esc(r.ym)}</td>
          <td class="px-2 py-2 text-right tabular-nums">${(r.count || 0).toLocaleString('en-IN')}</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-slate-800">${this.fmtNum(r.inKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-emerald-700">${this.fmtNum(r.reducedKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-amber-700">${this.fmtNum(r.returnedKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-black ${r.netKg >= 0 ? 'text-cyan-900' : 'text-rose-700'}">${r.netKg >= 0 ? '+' : ''}${this.fmtNum(r.netKg, 1)} kg</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-indigo-700">${this.fmtMoney(Math.abs(r.valueRs || 0))}</td>
        </tr>`).join('') || `<tr><td colspan="7" class="p-8 text-center text-slate-400">No monthly data.</td></tr>`;

      mobile.innerHTML = this.rows.map(r => `
        <div onclick="StockReports.drillToMonth('${this.esc(r.ym)}')" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
          <div class="flex items-center justify-between"><span class="font-mono font-black text-xs text-cyan-900">${this.esc(r.ym)}</span><span class="font-black text-xs ${r.netKg >= 0 ? 'text-cyan-900' : 'text-rose-700'}">${r.netKg >= 0 ? '+' : ''}${this.fmtKg(r.netKg)}</span></div>
          <div class="text-[10px] text-slate-500 flex justify-between"><span>In: ${this.fmtNum(r.inKg, 0)} • Red: ${this.fmtNum(r.reducedKg, 0)}</span><span>${r.count} rows</span></div>
        </div>`).join('');
      return;
    }

    if (this.viewMode === 'count') {
      thead.innerHTML = `<tr>
        <th class="px-2.5 py-2" style="width:26%">Yarn Count</th>
        <th class="px-2 py-2 text-right" style="width:10%">Active / Total</th>
        <th class="px-2 py-2 text-right" style="width:14%">In / Delivered (+)</th>
        <th class="px-2 py-2 text-right" style="width:14%">Used / Reduced (−)</th>
        <th class="px-2 py-2 text-right" style="width:11%">Returned (−)</th>
        <th class="px-2 py-2 text-right" style="width:13%">Pos Balance (kg)</th>
        <th class="px-2 py-2 text-right" style="width:12%">Est. Value ₹</th>
      </tr>`;
      renderStockFoot(s => `<tr>
        <td class="px-2.5 py-2">TOTAL (${this.rows.length} counts)</td>
        <td class="px-2 py-2 text-right tabular-nums">${s.cnt.toLocaleString('en-IN')}</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.inKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.redKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.retKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.bal, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtMoney(s.val)}</td>
      </tr>`, 'TOTAL', this.rows, false);
      tbody.innerHTML = this.rows.map((r, i) => `
        <tr data-cnt-idx="${i}" class="cursor-pointer hover:bg-indigo-50/50" title="Click to filter all stages &amp; drill into ${this.esc(r.name)}">
          <td class="px-2.5 py-2 font-bold text-indigo-950 truncate" title="${this.esc(r.name)}">${this.esc(r.name)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-600">${(r.posCount || 0).toLocaleString('en-IN')} / ${(r.count || 0).toLocaleString('en-IN')}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-700">${this.fmtNum(r.inKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-emerald-700">${this.fmtNum(r.reducedKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-amber-700">${this.fmtNum(r.returnedKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-black ${r.balanceKg > 0.05 ? 'text-cyan-900' : (r.netKg < -0.05 ? 'text-rose-700' : 'text-emerald-700')}">${this.fmtNum(r.balanceKg > 0.05 ? r.balanceKg : r.netKg, 1)} kg</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-indigo-700">${this.fmtMoney(r.valueRs)}</td>
        </tr>`).join('') || `<tr><td colspan="7" class="p-8 text-center text-slate-400">No yarn counts match.</td></tr>`;

      tbody.querySelectorAll('tr[data-cnt-idx]').forEach(tr => {
        tr.addEventListener('click', () => {
          const item = this.rows[Number(tr.getAttribute('data-cnt-idx'))];
          if (item) this.selectCount(item.name, true);
        });
      });

      mobile.innerHTML = this.rows.map((r, i) => `
        <div data-cnt-idx="${i}"
          class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-xs text-indigo-950 truncate">${this.esc(r.name)}</span>
            <span class="font-black text-xs text-cyan-900 shrink-0">${this.fmtKg(r.balanceKg > 0.05 ? r.balanceKg : r.netKg)}</span>
          </div>
          <div class="text-[10px] text-slate-500 flex items-center justify-between">
            <span>${r.posCount || 0}/${r.count || 0} rows • In: ${this.fmtNum(r.inKg, 0)} • Red: ${this.fmtNum(r.reducedKg, 0)}</span>
            <span class="font-bold text-indigo-700">${this.fmtMoney(r.valueRs)}</span>
          </div>
        </div>`).join('');
      mobile.querySelectorAll('div[data-cnt-idx]').forEach(el => {
        el.addEventListener('click', () => {
          const item = this.rows[Number(el.getAttribute('data-cnt-idx'))];
          if (item) this.selectCount(item.name, true);
        });
      });
      return;
    }

    if (this.viewMode === 'vendor') {
      thead.innerHTML = `<tr>
        <th class="px-2.5 py-2" style="width:28%">Mill / Vendor</th>
        <th class="px-2 py-2 text-right" style="width:9%">Rows</th>
        <th class="px-2 py-2 text-right" style="width:14%">In / Delivered (+)</th>
        <th class="px-2 py-2 text-right" style="width:14%">Used / Reduced (−)</th>
        <th class="px-2 py-2 text-right" style="width:11%">Returned (−)</th>
        <th class="px-2 py-2 text-right" style="width:13%">Balance Stock</th>
        <th class="px-2 py-2 text-right" style="width:11%">Est. Value</th>
      </tr>`;
      renderStockFoot(s => `<tr>
        <td class="px-2.5 py-2">TOTAL (${this.rows.length} vendors)</td>
        <td class="px-2 py-2 text-right tabular-nums">${s.cnt.toLocaleString('en-IN')}</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.inKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.redKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.retKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.bal, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtMoney(s.val)}</td>
      </tr>`, 'TOTAL', this.rows, false);
      tbody.innerHTML = this.rows.map(r => `
        <tr onclick="document.getElementById('stk-search').value='${this.esc(r.name).replace(/'/g, "\\'")}'; StockReports.setViewMode('detail');" class="cursor-pointer hover:bg-cyan-50/40">
          <td class="px-2.5 py-2 font-bold text-slate-900 truncate" title="${this.esc(r.name)}">${this.esc(r.name)}</td>
          <td class="px-2 py-2 text-right tabular-nums">${r.count}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-700">${this.fmtNum(r.inKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-emerald-700">${this.fmtNum(r.reducedKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-amber-700">${this.fmtNum(r.returnedKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-black text-cyan-900">${this.fmtNum(r.balanceKg, 1)} kg</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-indigo-700">${this.fmtMoney(r.valueRs)}</td>
        </tr>`).join('') || `<tr><td colspan="7" class="p-8 text-center text-slate-400">No vendor stock matches.</td></tr>`;

      mobile.innerHTML = this.rows.map(r => `
        <div onclick="document.getElementById('stk-search').value='${this.esc(r.name).replace(/'/g, "\\'")}'; StockReports.setViewMode('detail');"
          class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-xs text-slate-900 truncate">${this.esc(r.name)}</span>
            <span class="font-black text-xs text-cyan-900 shrink-0">${this.fmtKg(r.balanceKg)}</span>
          </div>
          <div class="text-[10px] text-slate-500 flex items-center justify-between">
            <span>${r.count} active • In: ${this.fmtNum(r.inKg, 0)} • Red: ${this.fmtNum(r.reducedKg, 0)}</span>
            <span class="font-bold text-indigo-700">${this.fmtMoney(r.valueRs)}</span>
          </div>
        </div>`).join('');
      return;
    }

    const isInh = this.activeTab === 'inhouse';
    thead.innerHTML = `<tr>
      <th class="px-2 py-2" style="width:${isInh ? '14%' : '14%'}">${isInh ? 'Godown / Div' : 'Order # / Date'}</th>
      <th class="px-2 py-2" style="width:18%">${isInh ? 'Mill & Lot #' : 'Vendor / Mill & Design'}</th>
      <th class="px-2 py-2" style="width:15%">Yarn Count &amp; Color</th>
      <th class="px-1.5 py-2 text-right" style="width:10%">${isInh ? 'Pur / In (+)' : 'Delivered (+)'}</th>
      <th class="px-1.5 py-2 text-right" style="width:11%">${isInh ? 'Issued (−)' : (this.activeTab === 'dyeing' ? 'Taken Dyed (−)' : (this.activeTab === 'warping' ? 'Beam Used (−)' : 'Fabric Cons (−)'))}</th>
      <th class="px-1.5 py-2 text-right" style="width:8%">${isInh ? 'Last Move' : 'Return (−)'}</th>
      <th class="px-2 py-2 text-right" style="width:10%">Balance (kg)</th>
      <th class="px-1.5 py-2 text-right" style="width:8%">Value ₹</th>
      <th class="px-2 py-2" style="width:6%">Status</th>
    </tr>`;

    if (this.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-10 text-center text-slate-400 text-xs">No stock rows match your filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400 text-xs">No stock rows match your filters.</div>`;
      return;
    }

    if (tfoot) {
      const s = this.rows.reduce((a, r) => {
        a.inKg += Number(r.inKg) || 0;
        a.redKg += Number(r.reducedKg) || 0;
        a.retKg += Number(r.returnedKg) || 0;
        a.clothMtr += Number(r.clothMtr) || 0;
        a.bal += Number(r.balanceKg) || 0;
        a.val += Number(r.valueRs) || 0;
        return a;
      }, { inKg: 0, redKg: 0, retKg: 0, clothMtr: 0, bal: 0, val: 0 });
      tfoot.innerHTML = `<tr>
        <td colspan="3" class="px-2 py-2">PAGE TOTAL (${this.rows.length} rows)</td>
        <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtNum(s.inKg, 1)} kg</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-emerald-800 whitespace-nowrap"><div>${this.fmtNum(s.redKg, 1)} kg</div>${s.clothMtr > 0 ? `<div class="text-[8.5px] text-slate-600">${this.fmtNum(s.clothMtr, 0)}m</div>` : ''}</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-amber-800 whitespace-nowrap">${!isInh ? `${this.fmtNum(s.retKg, 1)} kg` : '—'}</td>
        <td class="px-2 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtNum(s.bal, 1)} kg</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-indigo-800 whitespace-nowrap">${this.fmtMoney(s.val)}</td>
        <td></td>
      </tr>`;
    }

    tbody.innerHTML = this.rows.map((r, idx) => {
      const col1 = isInh
        ? `<div class="font-bold text-slate-900 truncate" title="${this.esc(r.godown)}">${this.esc(r.godown)}</div>
           <div class="text-[9.5px] font-semibold text-slate-500">${this.esc(r.orgSh)}${r.ageDays ? ` • ${r.ageDays}d` : ''}</div>`
        : `<div class="font-mono font-bold text-slate-900 truncate">${this.esc(r.ordNo)}</div>
           <div class="text-[9.5px] text-slate-500">${this.esc(r.firstDate)}${r.ageDays ? ` • ${r.ageDays}d` : ''}</div>`;

      const col2 = isInh
        ? `<div class="font-semibold text-slate-800 truncate" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div>
           <div class="text-[9.5px] font-mono text-cyan-800 truncate" title="${this.esc(r.lotNo)}">${this.esc(r.lotNo)}</div>`
        : `<div class="font-semibold text-slate-800 truncate" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div>
           <div class="text-[9.5px] font-mono text-indigo-700 truncate">${this.esc(r.designNo)}</div>`;

      const col6 = isInh
        ? `<span class="text-[9.5px] text-slate-500">${this.esc(r.lastDate)}</span>`
        : `<span class="tabular-nums text-amber-800">${r.returnedKg > 0 ? this.fmtNum(r.returnedKg, 1) : '0.0'}</span>`;

      const redExtra = this.activeTab === 'weaving' && r.clothMtr > 0
        ? `<div class="text-[8.5px] text-slate-400">${this.fmtNum(r.clothMtr, 0)}m cloth</div>`
        : (this.activeTab === 'dyeing' && r.rcvdDyedKg > 0
          ? `<div class="text-[8.5px] text-slate-400">${this.fmtNum(r.rcvdDyedKg, 0)}kg dyed</div>`
          : '');

      return `<tr onclick="StockReports.openDetail(${idx})" class="cursor-pointer hover:bg-cyan-50/40">
        <td class="px-2 py-1.5 align-top">${col1}</td>
        <td class="px-2 py-1.5 align-top">${col2}</td>
        <td class="px-2 py-1.5 align-top">
          <div class="font-semibold text-slate-900 truncate" title="${this.esc(r.yarnCount)}">${this.esc(r.yarnCount)}</div>
          <div class="text-[9.5px] text-slate-500 truncate">${this.esc(r.color)}</div>
        </td>
        <td class="px-1.5 py-1.5 align-top text-right tabular-nums text-slate-700 font-semibold">${this.fmtNum(r.inKg, 1)}</td>
        <td class="px-1.5 py-1.5 align-top text-right tabular-nums text-emerald-700 font-semibold">${this.fmtNum(r.reducedKg, 1)}${redExtra}</td>
        <td class="px-1.5 py-1.5 align-top text-right">${col6}</td>
        <td class="px-2 py-1.5 align-top text-right tabular-nums font-black ${r.balanceKg > 0.05 ? 'text-cyan-900' : (r.balanceKg < -0.05 ? 'text-rose-700' : 'text-emerald-700')}">${this.fmtNum(r.balanceKg, 1)}</td>
        <td class="px-1.5 py-1.5 align-top text-right tabular-nums text-[10px] font-semibold text-indigo-700">${this.fmtMoney(r.valueRs)}</td>
        <td class="px-2 py-1.5 align-top">${this.statusBadge(r.balanceKg)}</td>
      </tr>`;
    }).join('');

    mobile.innerHTML = this.rows.map((r, idx) => `
      <div onclick="StockReports.openDetail(${idx})" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="font-bold text-xs text-slate-900 truncate">${this.esc(r.partyName)}</div>
            <div class="text-[10px] text-slate-500 font-mono truncate">${isInh ? `${this.esc(r.godown)} • ${this.esc(r.lotNo)}` : `${this.esc(r.ordNo)} • ${this.esc(r.designNo)}`}</div>
          </div>
          ${this.statusBadge(r.balanceKg)}
        </div>
        <div class="text-[10.5px] font-semibold text-slate-700 truncate">${this.esc(r.yarnCount)} • ${this.esc(r.color)}</div>
        <div class="grid grid-cols-3 gap-1 text-center text-[10px] bg-slate-50 rounded-lg p-1.5">
          <div><div class="text-[8.5px] text-slate-400 font-bold uppercase">In (+)</div><div class="font-bold text-slate-800">${this.fmtNum(r.inKg, 1)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold uppercase">Reduced (−)</div><div class="font-bold text-emerald-700">${this.fmtNum(r.reducedKg, 1)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold uppercase">Balance</div><div class="font-black text-cyan-900">${this.fmtKg(r.balanceKg)}</div></div>
        </div>
      </div>`).join('');
  },

  async openDetail(idx) {
    const r = this.rows[idx];
    if (!r) return;
    const modal = document.getElementById('stk-modal');
    const body = document.getElementById('stk-modal-body');
    const key = this.activeTab === 'inhouse' ? r.lotNo : r.ordNo;
    document.getElementById('stk-modal-title').textContent = `${this.activeTab.toUpperCase()} Stock Ledger: ${key}`;
    document.getElementById('stk-modal-sub').textContent = `${r.partyName} • ${r.yarnCount} • Balance: ${this.fmtKg(r.balanceKg)}`;
    body.innerHTML = `<div class="py-10 text-center text-slate-400">Loading movement ledger (Read-Only)...</div>`;
    modal.classList.remove('hidden');

    try {
      const qs = new URLSearchParams({ type: this.activeTab, key, yarnCount: r.yarnCount || '', godown: r.godown || '', orgSh: r.orgSh || '' });
      const res = await fetch(`/api/stock/detail?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed to load ledger');
      const d = json.data || {};

      if (this.activeTab === 'inhouse') {
        body.innerHTML = `
          <div class="rounded-xl border border-cyan-200 overflow-hidden">
            <div class="px-3 py-2 bg-cyan-50 font-extrabold text-cyan-950 flex justify-between"><span>Inhouse Godown Ledger</span><span>${(d.txns || []).length} moves</span></div>
            <div class="overflow-x-auto max-h-60"><table class="w-full text-left text-[11px] erp-table">
              <thead><tr><th class="px-2 py-1.5">Date</th><th class="px-2 py-1.5">Type</th><th class="px-2 py-1.5">Godown</th><th class="px-2 py-1.5">Mill</th><th class="px-2 py-1.5 text-right">Qty (kg)</th><th class="px-2 py-1.5 text-right">Rate</th></tr></thead>
              <tbody class="divide-y divide-slate-100">${(d.txns || []).map(x => `<tr>
                <td class="px-2 py-1">${this.esc(x.dt)}</td>
                <td class="px-2 py-1 font-bold ${x.dir === 'Pur' ? 'text-emerald-700' : 'text-rose-700'}">${x.dir === 'Pur' ? '+ In / Pur' : '− Issued Out'}</td>
                <td class="px-2 py-1">${this.esc(x.godown)}</td><td class="px-2 py-1">${this.esc(x.party)}</td>
                <td class="px-2 py-1 text-right font-bold tabular-nums">${this.fmtNum(x.qtyKg, 2)}</td>
                <td class="px-2 py-1 text-right tabular-nums">₹${this.fmtNum(x.rate, 2)}</td>
              </tr>`).join('') || '<tr><td colspan="6" class="p-4 text-center text-slate-400">No ledger rows.</td></tr>'}</tbody>
            </table></div>
          </div>
          <div class="rounded-xl border border-indigo-200 overflow-hidden">
            <div class="px-3 py-2 bg-indigo-50 font-extrabold text-indigo-950 flex justify-between"><span>Issued To (Dyeing / Warping / Weaving DCs)</span><span>${(d.destinations || []).length} DCs</span></div>
            <div class="overflow-x-auto max-h-56"><table class="w-full text-left text-[11px] erp-table">
              <thead><tr><th class="px-2 py-1.5">Date</th><th class="px-2 py-1.5">DC #</th><th class="px-2 py-1.5">Process</th><th class="px-2 py-1.5">Vendor</th><th class="px-2 py-1.5">Order / Design</th><th class="px-2 py-1.5 text-right">Issued kg</th></tr></thead>
              <tbody class="divide-y divide-slate-100">${(d.destinations || []).map(x => `<tr>
                <td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td>
                <td class="px-2 py-1 font-bold text-indigo-800">${this.esc(x.procType)}</td><td class="px-2 py-1">${this.esc(x.vendor)}</td>
                <td class="px-2 py-1 font-mono text-[10px]">${this.esc(x.ordNo)} • ${this.esc(x.designNo)}</td>
                <td class="px-2 py-1 text-right font-bold text-rose-700 tabular-nums">−${this.fmtNum(x.qtyKg, 2)}</td>
              </tr>`).join('') || '<tr><td colspan="6" class="p-4 text-center text-slate-400">Not issued out yet.</td></tr>'}</tbody>
            </table></div>
          </div>`;
        return;
      }

      if (this.activeTab === 'dyeing') {
        body.innerHTML = `
          <div class="rounded-xl border border-fuchsia-200 overflow-hidden"><div class="px-3 py-2 bg-fuchsia-50 font-extrabold text-fuchsia-950">Grey Yarn Delivered (+) • ${(d.deliveries || []).length}</div>
            <div class="overflow-x-auto max-h-48"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">DC #</th><th class="px-2 py-1">Count</th><th class="px-2 py-1">Lot</th><th class="px-2 py-1 text-right">Qty kg</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${(d.deliveries || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1">${this.esc(x.yarnCount)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold">+${this.fmtNum(x.qtyKg, 2)}</td></tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>
          <div class="rounded-xl border border-emerald-200 overflow-hidden"><div class="px-3 py-2 bg-emerald-50 font-extrabold text-emerald-950">Dyed Yarn Received / Grey Taken (−) • ${(d.received || []).length}</div>
            <div class="overflow-x-auto max-h-48"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">DC #</th><th class="px-2 py-1">Color</th><th class="px-2 py-1">Lot</th><th class="px-2 py-1 text-right">Grey Taken (−)</th><th class="px-2 py-1 text-right">Dyed Recd</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${(d.received || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1">${this.esc(x.color)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold text-emerald-700">−${this.fmtNum(x.greyTakenKg, 2)}</td><td class="px-2 py-1 text-right">${this.fmtNum(x.dyedRcvdKg, 2)}</td></tr>`).join('') || '<tr><td colspan="6" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>
          <div class="rounded-xl border border-amber-200 overflow-hidden"><div class="px-3 py-2 bg-amber-50 font-extrabold text-amber-950">Grey Yarn Returned (−) • ${(d.returns || []).length}</div>
            <div class="overflow-x-auto max-h-40"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">Ref #</th><th class="px-2 py-1">Lot</th><th class="px-2 py-1 text-right">Return kg (−)</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${(d.returns || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.refNo)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold text-amber-800">−${this.fmtNum(x.qtyKg, 2)}</td></tr>`).join('') || '<tr><td colspan="4" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>`;
        return;
      }

      if (this.activeTab === 'warping') {
        body.innerHTML = `
          <div class="rounded-xl border border-amber-200 overflow-hidden"><div class="px-3 py-2 bg-amber-50 font-extrabold text-amber-950">Yarn Delivered to Warping / Sizing (+) • ${(d.deliveries || []).length}</div>
            <div class="overflow-x-auto max-h-44"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">DC #</th><th class="px-2 py-1">Type</th><th class="px-2 py-1">Count / Color</th><th class="px-2 py-1 text-right">Qty kg (+)</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${(d.deliveries || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1">${this.esc(x.Yntype)}</td><td class="px-2 py-1">${this.esc(x.yarnCount)} • ${this.esc(x.color)}</td><td class="px-2 py-1 text-right font-bold">+${this.fmtNum(x.qtyKg, 2)}</td></tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>
          <div class="rounded-xl border border-emerald-200 overflow-hidden"><div class="px-3 py-2 bg-emerald-50 font-extrabold text-emerald-950">Warp Beams Received / Consumed (−) • ${(d.beams || []).length}</div>
            <div class="overflow-x-auto max-h-44"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">DC #</th><th class="px-2 py-1">Count / Color</th><th class="px-2 py-1 text-right">Warp Mtr</th><th class="px-2 py-1 text-right">Consumed kg (−)</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${(d.beams || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1">${this.esc(x.yarnCount)} • ${this.esc(x.color)}</td><td class="px-2 py-1 text-right">${this.fmtNum(x.mtrs, 1)}</td><td class="px-2 py-1 text-right font-bold text-emerald-700">−${this.fmtNum(x.consumedKg, 2)}</td></tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>
          <div class="rounded-xl border border-slate-200 overflow-hidden"><div class="px-3 py-2 bg-slate-100 font-extrabold text-slate-800">Yarn Returned (−) • ${(d.returns || []).length}</div>
            <div class="overflow-x-auto max-h-40"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">Ref #</th><th class="px-2 py-1">Count / Color</th><th class="px-2 py-1 text-right">Return kg (−)</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${(d.returns || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.refNo)}</td><td class="px-2 py-1">${this.esc(x.yarnCount)} • ${this.esc(x.color)}</td><td class="px-2 py-1 text-right font-bold text-amber-800">−${this.fmtNum(x.qtyKg, 2)}</td></tr>`).join('') || '<tr><td colspan="4" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>`;
        return;
      }

      // weaving
      body.innerHTML = `
        <div class="rounded-xl border border-emerald-200 overflow-hidden"><div class="px-3 py-2 bg-emerald-50 font-extrabold text-emerald-950">Yarn Delivered to Weaver (+) • ${(d.deliveries || []).length}</div>
          <div class="overflow-x-auto max-h-44"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">DC #</th><th class="px-2 py-1">Type</th><th class="px-2 py-1">Count / Color</th><th class="px-2 py-1 text-right">Qty kg (+)</th></tr></thead>
          <tbody class="divide-y divide-slate-100">${(d.deliveries || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1">${this.esc(x.Yntype)}</td><td class="px-2 py-1">${this.esc(x.yarnCount)} • ${this.esc(x.color)}</td><td class="px-2 py-1 text-right font-bold">+${this.fmtNum(x.qtyKg, 2)}</td></tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>
        <div class="rounded-xl border border-indigo-200 overflow-hidden"><div class="px-3 py-2 bg-indigo-50 font-extrabold text-indigo-950">Finished Greigh Fabric Received (Reduces Weaver Yarn Stock) • ${(d.clothInsp || []).length}</div>
          <div class="overflow-x-auto max-h-48"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Inw Date</th><th class="px-2 py-1">Party DC</th><th class="px-2 py-1">Lot</th><th class="px-2 py-1 text-right">OK Mtr</th><th class="px-2 py-1 text-right">Bit Mtr</th><th class="px-2 py-1 text-right">Rtn Mtr</th></tr></thead>
          <tbody class="divide-y divide-slate-100">${(d.clothInsp || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold text-emerald-700">${this.fmtNum(x.passMtr, 1)}</td><td class="px-2 py-1 text-right">${this.fmtNum(x.bitMtr, 1)}</td><td class="px-2 py-1 text-right">${this.fmtNum(x.rtnMtr, 1)}</td></tr>`).join('') || '<tr><td colspan="6" class="p-3 text-center text-slate-400">No fabric received yet.</td></tr>'}</tbody></table></div></div>
        <div class="rounded-xl border border-amber-200 overflow-hidden"><div class="px-3 py-2 bg-amber-50 font-extrabold text-amber-950">Yarn Returned Back (−) • ${(d.returns || []).length}</div>
          <div class="overflow-x-auto max-h-40"><table class="w-full text-left text-[11px] erp-table"><thead><tr><th class="px-2 py-1">Date</th><th class="px-2 py-1">Ref #</th><th class="px-2 py-1">Count / Color</th><th class="px-2 py-1 text-right">Return kg (−)</th></tr></thead>
          <tbody class="divide-y divide-slate-100">${(d.returns || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.refNo)}</td><td class="px-2 py-1">${this.esc(x.yarnCount)} • ${this.esc(x.color)}</td><td class="px-2 py-1 text-right font-bold text-amber-800">−${this.fmtNum(x.qtyKg, 2)}</td></tr>`).join('') || '<tr><td colspan="4" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody></table></div></div>`;
    } catch (err) {
      body.innerHTML = `<div class="p-6 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  closeModal() {
    document.getElementById('stk-modal').classList.add('hidden');
  },

  exportCsv() {
    if (!this.rows.length) return;
    const ce = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [];
    if (this.viewMode === 'monthly') {
      lines.push(['Month', 'RowsOrLots', 'InDeliveredKg', 'ReducedKg', 'ReturnedKg', 'NetBalanceKg', 'EstValueRs'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.ym, r.count, r.inKg, r.reducedKg, r.returnedKg, r.netKg, r.valueRs].map(ce).join(',')));
    } else if (this.viewMode === 'count') {
      lines.push(['YarnCount', 'ActiveRows', 'TotalRows', 'InDeliveredKg', 'ReducedKg', 'ReturnedKg', 'PosBalanceKg', 'NetBalanceKg', 'EstValueRs'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.name, r.posCount, r.count, r.inKg, r.reducedKg, r.returnedKg, r.balanceKg, r.netKg, r.valueRs].map(ce).join(',')));
    } else if (this.viewMode === 'vendor') {
      lines.push(['PartyOrVendor', 'Rows', 'InDeliveredKg', 'ReducedKg', 'ReturnedKg', 'BalanceKg', 'EstValueRs'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.name, r.count, r.inKg, r.reducedKg, r.returnedKg, r.balanceKg, r.valueRs].map(ce).join(',')));
    } else {
      lines.push(['Report', 'Division', 'Godown', 'OrderNo', 'DesignNo', 'PartyMill', 'YarnCount', 'LotNo', 'Color', 'InDeliveredKg', 'ReducedKg', 'ReturnedKg', 'BalanceKg', 'Rate', 'EstValueRs', 'AgeDays', 'LastDate'].map(ce).join(','));
      this.rows.forEach(r => lines.push([
        r.reportType, r.orgSh, r.godown || '', r.ordNo || '', r.designNo || '', r.partyName, r.yarnCount,
        r.lotNo || '', r.color, r.inKg, r.reducedKg, r.returnedKg, r.balanceKg, r.rate, r.valueRs, r.ageDays, r.lastDate
      ].map(ce).join(',')));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock_report_${this.activeTab}_${this.viewMode}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

document.addEventListener('DOMContentLoaded', () => StockReports.init());
