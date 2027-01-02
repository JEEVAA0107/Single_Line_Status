/**
 * Color-Wise Dyed Yarn Inhouse Stock Controller
 * Mirrors CrReport\Yarn_Reports\DyedYarn_Stock_ColorWise.rpt (dbo.Dyed_Yn_Stock key)
 * STRICTLY READ-ONLY
 */
const DyedColorStock = {
  viewMode: 'color',    // 'color' | 'count' | 'detail'
  selectedColor: 'ALL',
  selectedCount: 'ALL',
  colors: [],
  counts: [],
  openMenu: null,       // 'color' | 'count' | null
  rows: [],
  page: 1,
  totalPages: 1,
  donutChart: null,
  barChart: null,
  _seq: 0,

  COLOR_HEX: {
    white: '#f8fafc', 'h.white': '#f1f5f9', 'o.white': '#f5f5f4', ivory: '#fffff0',
    cream: '#fef3c7', ecru: '#f5f0dc', natural: '#e7e5e4', greige: '#d6d3d1',
    beige: '#d6c4a8', khaki: '#b5a26d', sand: '#d6be96', biscuit: '#d9b99b',
    black: '#18181b', charcoal: '#374151', grey: '#6b7280', gray: '#6b7280',
    'd.grey': '#4b5563', 'l.grey': '#9ca3af', silver: '#cbd5e1', slate: '#64748b',
    navy: '#1e3a8a', 'd.navy': '#172554', 'm.navy': '#1e40af', royal: '#2563eb',
    blue: '#3b82f6', 'd.blue': '#1d4ed8', 'l.blue': '#93c5fd', sky: '#38bdf8',
    indigo: '#4338ca', teal: '#0d9488', turquoise: '#14b8a6', aqua: '#22d3ee',
    green: '#16a34a', 'd.green': '#166534', 'l.green': '#86efac', olive: '#65a30d',
    mint: '#6ee7b7', bottle: '#14532d', sage: '#84a98c',
    yellow: '#eab308', mustard: '#ca8a04', gold: '#d97706', lemon: '#fde047',
    orange: '#f97316', 'l.orange': '#fdba74', peach: '#fb923c', coral: '#f87171',
    rust: '#b45309', copper: '#b87333',
    red: '#dc2626', 'd.red': '#991b1b', maroon: '#7f1d1d', wine: '#701a75',
    burgundy: '#881337', brick: '#b91c1c', crimson: '#be123c',
    pink: '#ec4899', 'l.pink': '#f9a8d4', 'd.pink': '#be185d', rose: '#f43f5e',
    'l.rose': '#fda4af', 'd.rose': '#be123c', magenta: '#db2777', fuchsia: '#c026d3',
    purple: '#9333ea', violet: '#7c3aed', lavender: '#c4b5fd', lilac: '#d8b4fe',
    plum: '#6b21a8', mauve: '#a855f7',
    brown: '#78350f', 'd.brown': '#451a03', 'l.brown': '#b45309', tan: '#a16207',
    coffee: '#5c4033', choco: '#4e342e', chocolate: '#4e342e', camel: '#c19a6b'
  },

  swatchHex(name) {
    const raw = String(name || '').trim().toLowerCase();
    if (this.COLOR_HEX[raw]) return this.COLOR_HEX[raw];
    for (const [k, hex] of Object.entries(this.COLOR_HEX)) {
      if (k.length >= 3 && raw.includes(k)) return hex;
    }
    let h = 0;
    for (let i = 0; i < raw.length; i++) h = (h * 31 + raw.charCodeAt(i)) % 360;
    return `hsl(${h}, 55%, 52%)`;
  },

  swatchDot(name, size = 'w-2.5 h-2.5') {
    const hex = this.swatchHex(name);
    const isLight = ['#f8fafc', '#f1f5f9', '#f5f5f4', '#fffff0', '#fef3c7', '#f5f0dc', '#e7e5e4'].includes(hex);
    return `<span class="inline-block ${size} rounded-full shrink-0 ${isLight ? 'border border-slate-400' : 'border border-black/15'}" style="background:${hex}"></span>`;
  },

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  fmtKg(v) {
    const n = Number(v) || 0;
    return `${n.toLocaleString('en-IN', { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 1 })} kg`;
  },

  fmtNum(v, dec = 1) {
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
    const bar = document.getElementById('dcs-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  goBack(e) {
    if (e) e.preventDefault();
    window.location.href = '/';
  },

  init() {
    this.updateViewTabs();
    window.addEventListener('scroll', () => {
      const btn = document.getElementById('dcs-scroll-top');
      if (btn) btn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeModal();
        this.closeMenus();
      }
    });
    document.addEventListener('click', (e) => {
      if (!this.openMenu) return;
      const wrap = document.getElementById(`dcs-${this.openMenu}-wrap`);
      if (wrap && !wrap.contains(e.target)) this.closeMenus();
    });
    this.loadReport(1, false);
  },

  setViewMode(mode) {
    this.viewMode = ['color', 'count', 'detail'].includes(mode) ? mode : 'color';
    this.updateViewTabs();
    this.loadReport(1, false);
  },

  updateViewTabs() {
    document.querySelectorAll('[data-dcs-view]').forEach(btn => {
      const act = btn.getAttribute('data-dcs-view') === this.viewMode;
      btn.className = act
        ? 'px-3 py-1 rounded-md bg-pink-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-3 py-1 rounded-md text-pink-950 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    });
  },

  toggleMenu(kind) {
    const willOpen = this.openMenu !== kind;
    this.closeMenus();
    if (!willOpen) return;
    this.openMenu = kind;
    document.getElementById(`dcs-${kind}-menu`)?.classList.remove('hidden');
    const inp = document.getElementById(`dcs-${kind}-search`);
    if (inp) {
      inp.value = '';
      setTimeout(() => inp.focus(), 20);
    }
    this.renderMenu(kind, '');
  },

  closeMenus() {
    this.openMenu = null;
    ['color', 'count'].forEach(k => document.getElementById(`dcs-${k}-menu`)?.classList.add('hidden'));
  },

  renderMenu(kind, query) {
    const listEl = document.getElementById(`dcs-${kind}-list`);
    if (!listEl) return;
    const isCol = kind === 'color';
    const src = isCol ? this.colors : this.counts;
    const cur = isCol ? this.selectedColor : this.selectedCount;
    const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = tokens.length ? src.filter(x => tokens.every(t => x.name.toLowerCase().includes(t))) : src;

    const allAct = !cur || cur === 'ALL';
    const items = [
      `<button type="button" data-val="ALL" class="w-full px-3 py-2 text-left flex justify-between cursor-pointer ${allAct ? (isCol ? 'bg-pink-700 text-white font-bold' : 'bg-indigo-600 text-white font-bold') : 'hover:bg-slate-50 font-semibold'}">
        <span>All ${isCol ? 'Colors' : 'Counts'}</span><span class="text-[10px] opacity-80">${src.length}</span>
      </button>`
    ];
    for (const x of filtered) {
      const act = !allAct && x.name.toLowerCase() === cur.toLowerCase();
      items.push(`<button type="button" data-val="${this.esc(x.name)}"
        class="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer ${act ? (isCol ? 'bg-pink-700 text-white font-bold' : 'bg-indigo-600 text-white font-bold') : 'hover:bg-pink-50/50 text-slate-800'}">
        <span class="flex items-center gap-1.5 min-w-0">${isCol ? this.swatchDot(x.name) : ''}<span class="truncate font-semibold">${this.esc(x.name)}</span></span>
        <span class="text-[10px] font-bold tabular-nums shrink-0 ${act ? 'text-white' : (x.balanceKg > 0.05 ? 'text-slate-700' : 'text-slate-400')}">${this.fmtNum(x.balanceKg, 0)} kg</span>
      </button>`);
    }
    listEl.innerHTML = items.join('');
    listEl.querySelectorAll('button[data-val]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isCol) this.selectColor(btn.getAttribute('data-val'));
        else this.selectCount(btn.getAttribute('data-val'));
      });
    });
  },

  selectColor(name, switchToDetail = false) {
    this.selectedColor = (!name || name === 'ALL') ? 'ALL' : String(name);
    this.closeMenus();
    this.updateFilterButtons();
    if (switchToDetail && this.viewMode !== 'detail') this.setViewMode('detail');
    else this.loadReport(1, false);
  },

  selectCount(name, switchToDetail = false) {
    this.selectedCount = (!name || name === 'ALL') ? 'ALL' : String(name);
    this.closeMenus();
    this.updateFilterButtons();
    if (switchToDetail && this.viewMode !== 'detail') this.setViewMode('detail');
    else this.loadReport(1, false);
  },

  updateFilterButtons() {
    const sync = (kind, val, total, baseCls, actCls) => {
      const btn = document.getElementById(`dcs-${kind}-btn`);
      const lbl = document.getElementById(`dcs-${kind}-label`);
      const clr = document.getElementById(`dcs-${kind}-clear`);
      const tot = document.getElementById(`dcs-${kind}-total`);
      const isAct = val && val !== 'ALL';
      if (tot) tot.textContent = `${total}`;
      if (lbl) lbl.textContent = isAct ? val : `All ${kind === 'color' ? 'Colors' : 'Counts'} (${total})`;
      if (clr) { clr.classList.toggle('hidden', !isAct); clr.classList.toggle('inline-flex', isAct); }
      if (btn) btn.className = isAct ? actCls : baseCls;
    };
    sync('color', this.selectedColor, this.colors.length,
      'h-8 px-2.5 rounded-lg bg-pink-50 hover:bg-pink-100 text-pink-950 border border-pink-200 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[210px]',
      'h-8 px-2.5 rounded-lg bg-pink-700 hover:bg-pink-800 text-white border border-pink-800 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[210px]');
    sync('count', this.selectedCount, this.counts.length,
      'h-8 px-2.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-950 border border-indigo-200 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[210px]',
      'h-8 px-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-700 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[210px]');

    const chip = document.getElementById('dcs-active-chip');
    if (!chip) return;
    const parts = [];
    if (this.selectedColor !== 'ALL') {
      parts.push(`<span class="px-2 py-0.5 rounded-full bg-pink-700 text-white font-bold inline-flex items-center gap-1">${this.swatchDot(this.selectedColor, 'w-2 h-2')}${this.esc(this.selectedColor)} <button type="button" onclick="DyedColorStock.selectColor('ALL')" class="cursor-pointer">×</button></span>`);
    }
    if (this.selectedCount !== 'ALL') {
      parts.push(`<span class="px-2 py-0.5 rounded-full bg-indigo-600 text-white font-bold inline-flex items-center gap-1">${this.esc(this.selectedCount)} <button type="button" onclick="DyedColorStock.selectCount('ALL')" class="cursor-pointer">×</button></span>`);
    }
    chip.classList.toggle('hidden', parts.length === 0);
    chip.innerHTML = parts.length ? `<span class="font-bold text-slate-500 uppercase text-[9.5px]">Active Filter:</span> ${parts.join(' ')}` : '';
  },

  onSearch(e) {
    if (e) e.preventDefault();
    this.loadReport(1, false);
  },

  clearSearch() {
    document.getElementById('dcs-search').value = '';
    this.loadReport(1, false);
  },

  resetFilters() {
    document.getElementById('dcs-search').value = '';
    document.getElementById('dcs-division').value = 'ALL';
    document.getElementById('dcs-balance').value = 'POSITIVE';
    document.getElementById('dcs-from').value = '';
    document.getElementById('dcs-to').value = '';
    document.getElementById('dcs-sort-by').value = 'bal_desc';
    this.selectedColor = 'ALL';
    this.selectedCount = 'ALL';
    this.updateFilterButtons();
    if (window.HeaderNav) window.HeaderNav.refreshAll();
    this.setViewMode('color');
  },

  async loadReport(page = 1, forceRefresh = false) {
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      const qs = new URLSearchParams({
        viewMode: this.viewMode,
        color: this.selectedColor || 'ALL',
        yarnCount: this.selectedCount || 'ALL',
        division: document.getElementById('dcs-division').value || 'ALL',
        balanceFilter: document.getElementById('dcs-balance').value || 'POSITIVE',
        fromDate: document.getElementById('dcs-from').value || '',
        toDate: document.getElementById('dcs-to').value || '',
        search: (document.getElementById('dcs-search').value || '').trim(),
        sortBy: document.getElementById('dcs-sort-by').value || 'bal_desc',
        page: String(Math.max(1, page)),
        limit: String(document.getElementById('dcs-limit').value || 100)
      });
      if (forceRefresh) qs.set('refresh', '1');

      const res = await fetch(`/api/dyed-color-stock?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Dyed Color Stock');

      this.colors = json.colors || [];
      this.counts = json.counts || [];
      this.rows = json.rows || [];
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;

      this.updateFilterButtons();
      this.renderKpis(json);
      this.renderCharts(json);
      this.renderTable();

      const start = json.totalMatched === 0 ? 0 : ((this.page - 1) * json.limit) + 1;
      const end = Math.min(json.totalMatched, this.page * json.limit);
      document.getElementById('dcs-page-range').textContent = `Showing ${start.toLocaleString('en-IN')} – ${end.toLocaleString('en-IN')} of ${(json.totalMatched || 0).toLocaleString('en-IN')} rows`;
      document.getElementById('dcs-page-ind').textContent = `Page ${this.page} / ${this.totalPages}`;
      document.getElementById('dcs-btn-prev').disabled = this.page <= 1;
      document.getElementById('dcs-btn-next').disabled = this.page >= this.totalPages;
      document.getElementById('dcs-result-meta').textContent = `${(json.totalMatched || 0).toLocaleString('en-IN')} rows • ${json.queryTimeMs || 0}ms`;
      document.getElementById('dcs-date-range').textContent = json.dateRange?.isAllRecords
        ? `ALL Records (${json.dateRange.minDt} → ${json.dateRange.maxDt})`
        : `Filtered: ${json.dateRange.fromDate || 'Start'} → ${json.dateRange.toDate || 'Today'}`;
      document.getElementById('dcs-source-note').textContent = 'Source: Color-Wise Inhouse Dyed Yarn Stock (Read-Only)';
    } catch (err) {
      if (seq !== this._seq) return;
      document.getElementById('dcs-tbody').innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(json) {
    const s = json.summary || {};
    document.getElementById('kpi-dcs-pos-rows').textContent = `${(s.positiveRows || 0).toLocaleString('en-IN')} lots`;
    document.getElementById('kpi-dcs-pos-kg').textContent = this.fmtKg(s.positiveBalKg);
    document.getElementById('kpi-dcs-val').textContent = `Est. Value: ${this.fmtMoney(s.positiveValueRs)}`;
    document.getElementById('kpi-dcs-net').textContent = `Net: ${this.fmtKg(s.netBalKg)} (Neg: ${this.fmtKg(s.negativeBalKg)})`;
    document.getElementById('kpi-dcs-colors').textContent = (s.activeColors || 0).toLocaleString('en-IN');
    document.getElementById('kpi-dcs-counts').textContent = (s.activeCounts || 0).toLocaleString('en-IN');
    document.getElementById('kpi-dcs-rcvd').textContent = this.fmtKg(s.rcvdKg);
    document.getElementById('kpi-dcs-del').textContent = this.fmtKg(s.delKg);
    document.getElementById('kpi-dcs-clr').textContent = `${(s.clearedRows || 0).toLocaleString('en-IN')} cleared`;
    document.getElementById('kpi-dcs-neg').textContent = `Neg/Check: ${(s.negativeRows || 0).toLocaleString('en-IN')} rows`;
  },

  renderCharts(json) {
    if (typeof Chart === 'undefined') return;
    const list = json.topColors || [];

    const donutEl = document.getElementById('chart-dcs-donut');
    if (donutEl) {
      const top8 = list.slice(0, 8);
      if (this.donutChart) this.donutChart.destroy();
      this.donutChart = new Chart(donutEl, {
        type: 'doughnut',
        data: {
          labels: top8.map(x => x.name),
          datasets: [{
            data: top8.map(x => x.balanceKg),
            backgroundColor: top8.map(x => this.swatchHex(x.name)),
            borderWidth: 2,
            borderColor: '#cbd5e1'
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '60%',
          onClick: (_e, elems) => {
            if (elems && elems.length > 0 && top8[elems[0].index]) {
              this.selectColor(top8[elems[0].index].name, false);
            }
          },
          plugins: {
            legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10, weight: 'bold' } } },
            tooltip: { callbacks: { label: ctx => `${ctx.label}: ${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })} kg` } }
          }
        }
      });
    }

    const barEl = document.getElementById('chart-dcs-bar');
    if (barEl) {
      if (this.barChart) this.barChart.destroy();
      this.barChart = new Chart(barEl, {
        type: 'bar',
        data: {
          labels: list.map(x => x.name.length > 20 ? `${x.name.slice(0, 20)}…` : x.name),
          datasets: [{
            label: 'Stock (kg)',
            data: list.map(x => x.balanceKg),
            backgroundColor: list.map(x => this.swatchHex(x.name)),
            borderColor: '#64748b',
            borderWidth: 1,
            borderRadius: 4,
            barThickness: 14
          }]
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          onClick: (_e, elems) => {
            if (elems && elems.length > 0 && list[elems[0].index]) {
              this.selectColor(list[elems[0].index].name, true);
            }
          },
          scales: {
            x: { ticks: { font: { size: 10 }, callback: v => `${Number(v).toLocaleString('en-IN')} kg` }, grid: { color: '#f1f5f9' } },
            y: { ticks: { font: { size: 10, weight: '600' } }, grid: { display: false } }
          },
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: ctx => `${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })} kg (${list[ctx.dataIndex]?.posCount || 0} lots)` } }
          }
        }
      });
    }
  },

  statusBadge(bal) {
    if (bal > 0.05) return `<span class="px-1.5 py-0.5 rounded bg-pink-50 text-pink-800 border border-pink-200 text-[9.5px] font-bold">In Stock</span>`;
    if (bal < -0.05) return `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[9.5px] font-bold">Check (−)</span>`;
    return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9.5px] font-bold">Cleared</span>`;
  },

  renderTable() {
    const thead = document.getElementById('dcs-thead');
    const tbody = document.getElementById('dcs-tbody');
    const tfoot = document.getElementById('dcs-tfoot');
    const mobile = document.getElementById('dcs-mobile-cards');

    if (this.viewMode === 'color' || this.viewMode === 'count') {
      const isCol = this.viewMode === 'color';
      thead.innerHTML = `<tr>
        <th class="px-2.5 py-2" style="width:27%">${isCol ? 'Color / Shade' : 'Yarn Count'}</th>
        <th class="px-2 py-2 text-right" style="width:10%">Active / Total</th>
        <th class="px-2 py-2 text-right" style="width:10%">${isCol ? 'Counts' : 'Unique'}</th>
        <th class="px-2 py-2 text-right" style="width:14%">Received (+)</th>
        <th class="px-2 py-2 text-right" style="width:14%">Issued Out (−)</th>
        <th class="px-2 py-2 text-right" style="width:13%">Balance (kg)</th>
        <th class="px-2 py-2 text-right" style="width:12%">Est. Value ₹</th>
      </tr>`;

      if (tfoot) {
        if (!this.rows.length) tfoot.innerHTML = '';
        else {
          const s = this.rows.reduce((a, r) => {
            a.pos += Number(r.posCount) || 0;
            a.cnt += Number(r.rowCount) || 0;
            a.inKg += Number(r.rcvdKg) || 0;
            a.outKg += Number(r.delKg) || 0;
            a.bal += Number(r.balanceKg > 0.05 ? r.balanceKg : r.netKg) || 0;
            a.val += Number(r.valueRs) || 0;
            return a;
          }, { pos: 0, cnt: 0, inKg: 0, outKg: 0, bal: 0, val: 0 });
          tfoot.innerHTML = `<tr>
            <td class="px-2.5 py-2">TOTAL (${this.rows.length} groups)</td>
            <td class="px-2 py-2 text-right tabular-nums">${s.pos} / ${s.cnt}</td>
            <td></td>
            <td class="px-2 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.inKg, 1)} kg</td>
            <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.outKg, 1)} kg</td>
            <td class="px-2 py-2 text-right tabular-nums text-pink-950">${this.fmtNum(s.bal, 1)} kg</td>
            <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtMoney(s.val)}</td>
          </tr>`;
        }
      }

      tbody.innerHTML = this.rows.map((r, i) => `
        <tr data-grp-idx="${i}" class="cursor-pointer hover:bg-pink-50/40" title="Click to drill into ${this.esc(r.name)} lots">
          <td class="px-2.5 py-2 font-bold text-slate-900">
            <div class="flex items-center gap-2 min-w-0">${isCol ? this.swatchDot(r.name, 'w-3 h-3') : ''}<span class="truncate">${this.esc(r.name)}</span></div>
          </td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-600">${r.posCount} / ${r.rowCount}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-500">${r.subCount || 0}</td>
          <td class="px-2 py-2 text-right tabular-nums text-emerald-700 font-semibold">${this.fmtNum(r.rcvdKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-700">${this.fmtNum(r.delKg, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-black ${r.balanceKg > 0.05 ? 'text-pink-900' : (r.netKg < -0.05 ? 'text-rose-700' : 'text-emerald-700')}">${this.fmtNum(r.balanceKg > 0.05 ? r.balanceKg : r.netKg, 1)} kg</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-indigo-700">${this.fmtMoney(r.valueRs)}</td>
        </tr>`).join('') || `<tr><td colspan="7" class="p-8 text-center text-slate-400">No records match filters.</td></tr>`;

      tbody.querySelectorAll('tr[data-grp-idx]').forEach(tr => {
        tr.addEventListener('click', () => {
          const item = this.rows[Number(tr.getAttribute('data-grp-idx'))];
          if (!item) return;
          if (isCol) this.selectColor(item.name, true);
          else this.selectCount(item.name, true);
        });
      });

      mobile.innerHTML = this.rows.map((r, i) => `
        <div data-grp-idx="${i}" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1 cursor-pointer">
          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-2 font-bold text-xs text-slate-900 truncate">${isCol ? this.swatchDot(r.name, 'w-3 h-3') : ''}${this.esc(r.name)}</span>
            <span class="font-black text-xs text-pink-900 shrink-0">${this.fmtKg(r.balanceKg > 0.05 ? r.balanceKg : r.netKg)}</span>
          </div>
          <div class="text-[10px] text-slate-500 flex justify-between"><span>${r.posCount}/${r.rowCount} lots • In: ${this.fmtNum(r.rcvdKg, 0)} • Out: ${this.fmtNum(r.delKg, 0)}</span><span class="font-bold text-indigo-700">${this.fmtMoney(r.valueRs)}</span></div>
        </div>`).join('');
      mobile.querySelectorAll('div[data-grp-idx]').forEach(el => {
        el.addEventListener('click', () => {
          const item = this.rows[Number(el.getAttribute('data-grp-idx'))];
          if (!item) return;
          if (isCol) this.selectColor(item.name, true);
          else this.selectCount(item.name, true);
        });
      });
      return;
    }

    thead.innerHTML = `<tr>
      <th class="px-2 py-2" style="width:15%">Color / Shade</th>
      <th class="px-2 py-2" style="width:16%">Yarn Count</th>
      <th class="px-2 py-2" style="width:13%">Design # / Div</th>
      <th class="px-2 py-2" style="width:14%">Party Lot #</th>
      <th class="px-1.5 py-2 text-right" style="width:9%">Received (+)</th>
      <th class="px-1.5 py-2 text-right" style="width:9%">Issued (−)</th>
      <th class="px-2 py-2 text-right" style="width:9%">Balance (kg)</th>
      <th class="px-1.5 py-2 text-right" style="width:8%">Value ₹</th>
      <th class="px-2 py-2" style="width:7%">Status</th>
    </tr>`;

    if (!this.rows.length) {
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-10 text-center text-slate-400 text-xs">No dyed yarn lots match filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400 text-xs">No matching lots.</div>`;
      return;
    }

    if (tfoot) {
      const s = this.rows.reduce((a, r) => {
        a.inKg += Number(r.rcvdKg) || 0;
        a.outKg += Number(r.delKg) || 0;
        a.bal += Number(r.balanceKg) || 0;
        a.val += Number(r.valueRs) || 0;
        return a;
      }, { inKg: 0, outKg: 0, bal: 0, val: 0 });
      tfoot.innerHTML = `<tr>
        <td colspan="4" class="px-2 py-2">PAGE TOTAL (${this.rows.length} lots)</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-emerald-800 whitespace-nowrap">${this.fmtNum(s.inKg, 1)} kg</td>
        <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtNum(s.outKg, 1)} kg</td>
        <td class="px-2 py-2 text-right tabular-nums text-pink-950 whitespace-nowrap">${this.fmtNum(s.bal, 1)} kg</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-indigo-800 whitespace-nowrap">${this.fmtMoney(s.val)}</td>
        <td></td>
      </tr>`;
    }

    tbody.innerHTML = this.rows.map((r, i) => `
      <tr onclick="DyedColorStock.openDetail(${i})" class="cursor-pointer hover:bg-pink-50/40">
        <td class="px-2 py-1.5"><div class="flex items-center gap-1.5 min-w-0 font-bold text-slate-900">${this.swatchDot(r.color)}<span class="truncate" title="${this.esc(r.color)}">${this.esc(r.color)}</span></div></td>
        <td class="px-2 py-1.5 font-semibold text-slate-800 truncate" title="${this.esc(r.yarnCount)}">${this.esc(r.yarnCount)}</td>
        <td class="px-2 py-1.5"><div class="font-mono font-bold text-indigo-800 truncate">${this.esc(r.designNo)}</div><div class="text-[9.5px] text-slate-500">${this.esc(r.orgSh)}${r.ageDays ? ` • ${r.ageDays}d` : ''}</div></td>
        <td class="px-2 py-1.5 font-mono text-[10px] text-slate-600 truncate" title="${this.esc(r.ptyLotNo)}">${this.esc(r.ptyLotNo)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums text-emerald-700 font-semibold">${this.fmtNum(r.rcvdKg, 1)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums text-slate-700">${this.fmtNum(r.delKg, 1)}</td>
        <td class="px-2 py-1.5 text-right tabular-nums font-black ${r.balanceKg > 0.05 ? 'text-pink-900' : (r.balanceKg < -0.05 ? 'text-rose-700' : 'text-emerald-700')}">${this.fmtNum(r.balanceKg, 1)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums text-[10px] font-semibold text-indigo-700">${this.fmtMoney(r.valueRs)}</td>
        <td class="px-2 py-1.5">${this.statusBadge(r.balanceKg)}</td>
      </tr>`).join('');

    mobile.innerHTML = this.rows.map((r, i) => `
      <div onclick="DyedColorStock.openDetail(${i})" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 font-bold text-xs text-slate-900">${this.swatchDot(r.color)}<span class="truncate">${this.esc(r.color)} • ${this.esc(r.yarnCount)}</span></div>
            <div class="text-[10px] font-mono text-indigo-800 truncate">${this.esc(r.designNo)} • Lot: ${this.esc(r.ptyLotNo)}</div>
          </div>
          ${this.statusBadge(r.balanceKg)}
        </div>
        <div class="grid grid-cols-3 gap-1 text-center text-[10px] bg-slate-50 rounded-lg p-1.5">
          <div><div class="text-[8.5px] text-slate-400 font-bold">Rcvd (+)</div><div class="font-bold text-emerald-700">${this.fmtNum(r.rcvdKg, 1)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Issued (−)</div><div class="font-bold text-slate-700">${this.fmtNum(r.delKg, 1)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Balance</div><div class="font-black text-pink-900">${this.fmtKg(r.balanceKg)}</div></div>
        </div>
      </div>`).join('');
  },

  async openDetail(idx) {
    const r = this.rows[idx];
    if (!r) return;
    const modal = document.getElementById('dcs-modal');
    const body = document.getElementById('dcs-modal-body');
    document.getElementById('dcs-modal-title').textContent = `${r.color} • ${r.yarnCount} (${r.designNo})`;
    document.getElementById('dcs-modal-sub').textContent = `Lot: ${r.ptyLotNo} • Div: ${r.orgSh} • Balance: ${this.fmtKg(r.balanceKg)}`;
    body.innerHTML = `<div class="py-10 text-center text-slate-400">Loading movement ledger (Read-Only)...</div>`;
    modal.classList.remove('hidden');

    try {
      const qs = new URLSearchParams({ orgSh: r.orgSh, yarnCount: r.yarnCount, ptyLotNo: r.ptyLotNo, color: r.color, designNo: r.designNo });
      const res = await fetch(`/api/dyed-color-stock/detail?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed to load ledger');
      const txns = json.data?.txns || [];
      body.innerHTML = `
        <div class="rounded-xl border border-pink-200 overflow-hidden">
          <div class="px-3 py-2 bg-pink-50 font-extrabold text-pink-950 flex justify-between"><span>Dyed Yarn Transactions</span><span>${txns.length} moves</span></div>
          <div class="overflow-x-auto max-h-80"><table class="w-full text-left text-[11px] erp-table">
            <thead><tr><th class="px-2 py-1.5">Date</th><th class="px-2 py-1.5">Type</th><th class="px-2 py-1.5">Godown</th><th class="px-2 py-1.5">Our Lot ID</th><th class="px-2 py-1.5 text-right">Qty (kg)</th><th class="px-2 py-1.5 text-right">Dye Rate</th><th class="px-2 py-1.5 text-right">Grey Rate</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${txns.map(x => `<tr>
              <td class="px-2 py-1">${this.esc(x.dt)}</td>
              <td class="px-2 py-1 font-bold ${x.dir === 'Rcvd' ? 'text-emerald-700' : 'text-rose-700'}">${x.dir === 'Rcvd' ? '+ Received' : '− Issued Out'}</td>
              <td class="px-2 py-1">${this.esc(x.godown)}</td>
              <td class="px-2 py-1 font-mono text-[10px]">${this.esc(x.ourLotId)}</td>
              <td class="px-2 py-1 text-right font-bold tabular-nums">${this.fmtNum(x.qtyKg, 2)}</td>
              <td class="px-2 py-1 text-right tabular-nums">₹${this.fmtNum(x.dyeRate, 2)}</td>
              <td class="px-2 py-1 text-right tabular-nums">₹${this.fmtNum(x.gryRate, 2)}</td>
            </tr>`).join('') || '<tr><td colspan="7" class="p-4 text-center text-slate-400">No ledger rows.</td></tr>'}</tbody>
          </table></div>
        </div>`;
    } catch (err) {
      body.innerHTML = `<div class="p-6 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  closeModal() {
    document.getElementById('dcs-modal').classList.add('hidden');
  },

  exportCsv() {
    if (!this.rows.length) return;
    const ce = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [];
    if (this.viewMode === 'color' || this.viewMode === 'count') {
      lines.push([this.viewMode === 'color' ? 'Color' : 'YarnCount', 'ActiveLots', 'TotalLots', 'ReceivedKg', 'IssuedKg', 'PosBalanceKg', 'NetBalanceKg', 'EstValueRs'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.name, r.posCount, r.rowCount, r.rcvdKg, r.delKg, r.balanceKg, r.netKg, r.valueRs].map(ce).join(',')));
    } else {
      lines.push(['Division', 'Color', 'YarnCount', 'DesignNo', 'PartyLotNo', 'ReceivedKg', 'IssuedKg', 'BalanceKg', 'Rate', 'EstValueRs', 'AgeDays', 'LastDate'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.orgSh, r.color, r.yarnCount, r.designNo, r.ptyLotNo, r.rcvdKg, r.delKg, r.balanceKg, r.rate, r.valueRs, r.ageDays, r.lastDate].map(ce).join(',')));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dyed_yarn_color_stock_${this.viewMode}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

document.addEventListener('DOMContentLoaded', () => DyedColorStock.init());
