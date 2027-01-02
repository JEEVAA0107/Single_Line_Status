/**
 * Grey Stock Report (IBPO) — Simple, easy-to-understand dashboard over dbo.Stock_Report_IBPO
 * Defaults to Grey Stock (Unchecked + Unpacked + Unbilled) with instant switch to All / Finished / Buyer / Merch.
 * STRICTLY READ-ONLY.
 */
const GreyStock = {
  stockMode: 'grey',     // 'grey' | 'all' | 'finished'
  viewMode: 'detail',    // 'detail' | 'party' | 'merch'
  greyBucket: 'ALL',     // 'ALL' | 'UNCHK' | 'UNPACK' | 'UNBILLED'
  chartGroup: 'party',   // 'party' | 'merch'
  rows: [],
  page: 1,
  totalPages: 1,
  lastData: null,
  optionsPopulated: false,
  splitChart: null,
  topChart: null,
  _seq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  fmtM(v) {
    const n = Number(v) || 0;
    return `${n.toLocaleString('en-IN', { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 1 })} m`;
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
    const bar = document.getElementById('gs-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  goBack(e) {
    if (e) e.preventDefault();
    window.location.href = '/';
  },

  init() {
    const defMode = (document.body?.dataset?.defaultMode || '').toLowerCase();
    if (['grey', 'all', 'finished'].includes(defMode)) {
      this.stockMode = defMode;
    }
    this.updateTabStyles();
    this.updateBucketHighlight();
    window.addEventListener('scroll', () => {
      const btn = document.getElementById('gs-scroll-top');
      if (btn) btn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeModal();
    });
    this.loadReport(1, false);
  },

  setTab(stockMode, viewMode) {
    this.stockMode = ['grey', 'all', 'finished'].includes(stockMode) ? stockMode : 'grey';
    this.viewMode = ['detail', 'party', 'merch'].includes(viewMode) ? viewMode : 'detail';
    this.updateTabStyles();
    this.loadReport(1, false);
  },

  updateTabStyles() {
    const activeKey = this.viewMode === 'party' ? 'party' : (this.viewMode === 'merch' ? 'merch' : this.stockMode);
    document.querySelectorAll('[data-gs-tab]').forEach(btn => {
      const k = btn.getAttribute('data-gs-tab');
      btn.className = k === activeKey
        ? 'px-2.5 py-1 rounded-md bg-slate-900 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2.5 py-1 rounded-md text-slate-700 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    });
  },

  setBucket(bucket) {
    this.greyBucket = this.greyBucket === bucket ? 'ALL' : bucket;
    this.updateBucketHighlight();
    this.loadReport(1, false);
  },

  updateBucketHighlight() {
    const map = { ALL: 'gs-card-all', UNCHK: 'gs-card-unchk', UNPACK: 'gs-card-unpack', UNBILLED: 'gs-card-unbilled' };
    Object.entries(map).forEach(([k, id]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle('shadow-md', k === this.greyBucket);
    });
  },

  setChartGroup(grp) {
    this.chartGroup = grp === 'merch' ? 'merch' : 'party';
    document.getElementById('gs-chart-party-btn').className = this.chartGroup === 'party'
      ? 'px-2 py-0.5 rounded bg-white text-indigo-700 shadow-2xs cursor-pointer'
      : 'px-2 py-0.5 rounded text-slate-600 cursor-pointer';
    document.getElementById('gs-chart-merch-btn').className = this.chartGroup === 'merch'
      ? 'px-2 py-0.5 rounded bg-white text-indigo-700 shadow-2xs cursor-pointer'
      : 'px-2 py-0.5 rounded text-slate-600 cursor-pointer';
    if (this.lastData) this.renderTopChart(this.lastData);
  },

  onSearch(e) {
    if (e) e.preventDefault();
    this.loadReport(1, false);
  },

  clearSearch() {
    document.getElementById('gs-search').value = '';
    this.loadReport(1, false);
  },

  resetFilters() {
    document.getElementById('gs-search').value = '';
    document.getElementById('gs-party').value = 'ALL';
    document.getElementById('gs-merch').value = 'ALL';
    document.getElementById('gs-fabric').value = 'ALL';
    document.getElementById('gs-division').value = 'ALL';
    document.getElementById('gs-from').value = '';
    document.getElementById('gs-to').value = '';
    document.getElementById('gs-sort-by').value = 'grey_desc';
    this.greyBucket = 'ALL';
    this.updateBucketHighlight();
    if (window.HeaderNav) window.HeaderNav.refreshAll();
    const defMode = (document.body?.dataset?.defaultMode || 'grey').toLowerCase();
    this.setTab(['grey', 'all', 'finished'].includes(defMode) ? defMode : 'grey', 'detail');
  },

  populateSelects(opts) {
    if (!opts || this.optionsPopulated) return;
    const fill = (id, list, allLbl) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = `<option value="ALL">${allLbl} (${list.length})</option>` +
        list.map(v => `<option value="${this.esc(v)}">${this.esc(v)}</option>`).join('');
    };
    fill('gs-party', opts.parties || [], 'All Buyers');
    fill('gs-merch', opts.merchandisers || [], 'All Merch');
    fill('gs-fabric', opts.fabricTypes || [], 'All Fabric');
    this.optionsPopulated = true;
  },

  async loadReport(page = 1, forceRefresh = false) {
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      const qs = new URLSearchParams({
        stockMode: this.stockMode,
        viewMode: this.viewMode,
        greyBucket: this.greyBucket,
        partyName: document.getElementById('gs-party').value || 'ALL',
        merchandiser: document.getElementById('gs-merch').value || 'ALL',
        fabricType: document.getElementById('gs-fabric').value || 'ALL',
        division: document.getElementById('gs-division').value || 'ALL',
        fromDate: document.getElementById('gs-from').value || '',
        toDate: document.getElementById('gs-to').value || '',
        search: (document.getElementById('gs-search').value || '').trim(),
        sortBy: document.getElementById('gs-sort-by').value || 'grey_desc',
        page: String(Math.max(1, page)),
        limit: String(document.getElementById('gs-limit').value || 100)
      });
      if (forceRefresh) qs.set('refresh', '1');

      const res = await fetch(`/api/grey-stock?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Grey Stock Report');

      this.lastData = json;
      this.rows = json.rows || [];
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;

      this.populateSelects(json.filterOptions);
      this.renderKpis(json);
      this.renderSplitChart(json);
      this.renderTopChart(json);
      this.renderTable();

      const start = json.totalMatched === 0 ? 0 : ((this.page - 1) * json.limit) + 1;
      const end = Math.min(json.totalMatched, this.page * json.limit);
      document.getElementById('gs-page-range').textContent = `Showing ${start.toLocaleString('en-IN')} – ${end.toLocaleString('en-IN')} of ${(json.totalMatched || 0).toLocaleString('en-IN')} rows`;
      document.getElementById('gs-page-ind').textContent = `Page ${this.page} / ${this.totalPages}`;
      document.getElementById('gs-btn-prev').disabled = this.page <= 1;
      document.getElementById('gs-btn-next').disabled = this.page >= this.totalPages;
      document.getElementById('gs-result-meta').textContent = `${(json.totalMatched || 0).toLocaleString('en-IN')} rows • ${json.queryTimeMs || 0}ms`;
      document.getElementById('gs-date-range').textContent = `PO Dates: ${json.dateRange?.minDt || '-'} → ${json.dateRange?.maxDt || '-'}`;
      document.getElementById('gs-source-note').textContent = this.stockMode === 'finished' ? 'Source: IBPO Final Stock Report (Read-Only)' : 'Source: IBPO Grey Stock Report (Read-Only)';
    } catch (err) {
      if (seq !== this._seq) return;
      document.getElementById('gs-tbody').innerHTML = `<tr><td colspan="10" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(data) {
    const s = data.summary || {};
    const isFin = this.stockMode === 'finished';
    const isAll = this.stockMode === 'all';

    document.getElementById('kpi-gs-main-lbl').textContent = isFin ? 'Total Finished Stock' : (isAll ? 'Total Stock (Grey+Fin)' : 'Total Grey Stock');
    document.getElementById('kpi-gs-orders').textContent = `${(isFin ? s.finOrders : (isAll ? s.totalOrders : s.greyOrders) || 0).toLocaleString('en-IN')} ord`;
    document.getElementById('kpi-gs-total').textContent = this.fmtM(isFin ? s.finTotalMtr : (isAll ? s.totalMtr : s.greyTotalMtr));
    document.getElementById('kpi-gs-val').textContent = `Value: ${this.fmtMoney(isFin ? s.finValueRs : (isAll ? s.totalValueRs : s.greyValueRs))}`;

    const unchk = isFin ? s.finUnchkMtr : (isAll ? s.greyUnchkMtr + s.finUnchkMtr : s.greyUnchkMtr);
    const unpack = isFin ? s.finUnpackMtr : (isAll ? s.greyUnpackMtr + s.finUnpackMtr : s.greyUnpackMtr);
    const unbilled = isFin ? s.finUnbilledMtr : (isAll ? s.greyUnbilledMtr + s.finUnbilledMtr : s.greyUnbilledMtr);

    document.getElementById('kpi-gs-unchk').textContent = this.fmtM(unchk);
    document.getElementById('kpi-gs-unchk-cnt').textContent = isAll ? 'Grey+Fin' : (isFin ? 'Fin' : `${(s.greyUnchkOrders || 0).toLocaleString('en-IN')} ord`);
    document.getElementById('kpi-gs-unpack').textContent = this.fmtM(unpack);
    document.getElementById('kpi-gs-unpack-cnt').textContent = isAll ? 'Grey+Fin' : (isFin ? 'Fin' : `${(s.greyUnpackOrders || 0).toLocaleString('en-IN')} ord`);
    document.getElementById('kpi-gs-unbilled').textContent = this.fmtM(unbilled);
    document.getElementById('kpi-gs-unbilled-cnt').textContent = isAll ? 'Grey+Fin' : (isFin ? 'Fin' : `${(s.greyUnbilledOrders || 0).toLocaleString('en-IN')} ord`);

    if (isFin) {
      document.getElementById('kpi-gs-alt-lbl').textContent = 'Grey Stock (IBPO)';
      document.getElementById('kpi-gs-alt-cnt').textContent = `${(s.greyOrders || 0).toLocaleString('en-IN')} ord`;
      document.getElementById('kpi-gs-alt').textContent = this.fmtM(s.greyTotalMtr);
      document.getElementById('kpi-gs-alt-sub').textContent = `Value: ${this.fmtMoney(s.greyValueRs)}`;
    } else {
      document.getElementById('kpi-gs-alt-lbl').textContent = 'Finished Stock';
      document.getElementById('kpi-gs-alt-cnt').textContent = `${(s.finOrders || 0).toLocaleString('en-IN')} ord`;
      document.getElementById('kpi-gs-alt').textContent = this.fmtM(s.finTotalMtr);
      document.getElementById('kpi-gs-alt-sub').textContent = `Order: ${this.fmtM(s.orderMtr)} • Des: ${this.fmtM(s.desMtr)}`;
    }
    document.getElementById('kpi-gs-alt-foot').textContent = `${s.uniqueParties || 0} buyers • ${s.uniqueMerchs || 0} merch`;
  },

  renderSplitChart(data) {
    const canvas = document.getElementById('chart-gs-split');
    if (!canvas || typeof Chart === 'undefined') return;
    const s = data.summary || {};
    const isFin = this.stockMode === 'finished';
    const isAll = this.stockMode === 'all';
    document.getElementById('gs-split-title').textContent = isFin ? 'Finished Stock Split' : (isAll ? 'Grey vs Finished Split' : 'Grey Stock Split');

    const labels = isAll ? ['Grey Total', 'Finished Total'] : ['1. Unchecked', '2. Unpacked', '3. Unbilled'];
    const vals = isAll
      ? [s.greyTotalMtr || 0, s.finTotalMtr || 0]
      : (isFin ? [s.finUnchkMtr || 0, s.finUnpackMtr || 0, s.finUnbilledMtr || 0] : [s.greyUnchkMtr || 0, s.greyUnpackMtr || 0, s.greyUnbilledMtr || 0]);
    const colors = isAll ? ['#334155', '#059669'] : ['#f59e0b', '#0284c7', '#4f46e5'];
    const keys = isAll ? [] : ['UNCHK', 'UNPACK', 'UNBILLED'];

    if (this.splitChart) this.splitChart.destroy();
    this.splitChart = new Chart(canvas, {
      type: 'doughnut',
      data: { labels, datasets: [{ data: vals, backgroundColor: colors, borderWidth: 2, borderColor: '#ffffff' }] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        onClick: (_e, elems) => {
          if (elems && elems.length > 0 && keys[elems[0].index]) {
            this.setBucket(keys[elems[0].index]);
          }
        },
        plugins: {
          legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10, weight: 'bold' } } },
          tooltip: {
            callbacks: {
              label: ctx => `${ctx.label}: ${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })} m`
            }
          }
        }
      }
    });
  },

  renderTopChart(data) {
    const canvas = document.getElementById('chart-gs-top');
    if (!canvas || typeof Chart === 'undefined') return;
    const isMerch = this.chartGroup === 'merch';
    const list = isMerch ? (data.topMerchs || []) : (data.topParties || []);
    const modeLbl = this.stockMode === 'finished' ? 'Finished' : (this.stockMode === 'all' ? 'Grey + Fin' : 'Grey');
    document.getElementById('gs-top-title').textContent = `Top 10 ${isMerch ? 'Merchandisers' : 'Buyers'} Holding ${modeLbl} Stock`;

    const field = this.stockMode === 'finished' ? 'finTotalMtr' : (this.stockMode === 'all' ? 'totalMtr' : 'greyTotalMtr');
    if (this.topChart) this.topChart.destroy();
    this.topChart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: list.map(x => x.name.length > 26 ? `${x.name.slice(0, 26)}…` : x.name),
        datasets: [{
          label: `${modeLbl} Stock (m)`,
          data: list.map(x => x[field] || 0),
          backgroundColor: this.stockMode === 'finished' ? '#059669' : '#334155',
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
            const selId = isMerch ? 'gs-merch' : 'gs-party';
            document.getElementById(selId).value = list[elems[0].index].name;
            this.loadReport(1, false);
          }
        },
        scales: {
          x: { ticks: { font: { size: 10 }, callback: v => `${(Number(v) / 1000).toFixed(0)}k m` }, grid: { color: '#f1f5f9' } },
          y: { ticks: { font: { size: 10, weight: '600' } }, grid: { display: false } }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: ctx => `${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })} m (${list[ctx.dataIndex]?.orderCount || 0} orders)`
            }
          }
        }
      }
    });
  },

  stageBadge(stage) {
    if (!stage || stage === 'No Grey') return `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9.5px] font-bold">No Grey</span>`;
    if (stage === 'Unchecked') return `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[9.5px] font-bold">Unchecked</span>`;
    if (stage === 'Unpacked') return `<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[9.5px] font-bold">Unpacked</span>`;
    if (stage === 'Unbilled') return `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[9.5px] font-bold">Unbilled</span>`;
    return `<span class="px-1.5 py-0.5 rounded bg-violet-50 text-violet-800 border border-violet-200 text-[9.5px] font-bold">${this.esc(stage)}</span>`;
  },

  renderTable() {
    const thead = document.getElementById('gs-thead');
    const tbody = document.getElementById('gs-tbody');
    const tfoot = document.getElementById('gs-tfoot');
    const mobile = document.getElementById('gs-mobile-cards');

    if (this.viewMode === 'party' || this.viewMode === 'merch') {
      const label = this.viewMode === 'party' ? 'Buyer / Party' : 'Merchandiser';
      thead.innerHTML = `<tr>
        <th class="px-2.5 py-2" style="width:26%">${label}</th>
        <th class="px-2 py-2 text-right" style="width:9%">Orders</th>
        <th class="px-2 py-2 text-right" style="width:11%">Grey Unchk</th>
        <th class="px-2 py-2 text-right" style="width:11%">Grey Unpack</th>
        <th class="px-2 py-2 text-right" style="width:9%">Grey Unbill</th>
        <th class="px-2 py-2 text-right" style="width:12%">Grey Total</th>
        <th class="px-2 py-2 text-right" style="width:11%">Finished Total</th>
        <th class="px-2 py-2 text-right" style="width:11%">Value ₹</th>
      </tr>`;

      if (tfoot) {
        if (!this.rows.length) tfoot.innerHTML = '';
        else {
          const s = this.rows.reduce((a, r) => {
            a.gOrd += Number(r.greyOrderCount) || 0;
            a.ord += Number(r.orderCount) || 0;
            a.u1 += Number(r.greyUnchkMtr) || 0;
            a.u2 += Number(r.greyUnpackMtr) || 0;
            a.u3 += Number(r.greyUnbilledMtr) || 0;
            a.gt += Number(r.greyTotalMtr) || 0;
            a.ft += Number(r.finTotalMtr) || 0;
            a.val += Number(this.stockMode === 'grey' ? r.greyValueRs : r.totalValueRs) || 0;
            return a;
          }, { gOrd: 0, ord: 0, u1: 0, u2: 0, u3: 0, gt: 0, ft: 0, val: 0 });
          tfoot.innerHTML = `<tr>
            <td class="px-2.5 py-2">TOTAL (${this.rows.length} groups)</td>
            <td class="px-2 py-2 text-right tabular-nums">${s.gOrd} / ${s.ord}</td>
            <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.u1, 0)}</td>
            <td class="px-2 py-2 text-right tabular-nums text-sky-800">${this.fmtNum(s.u2, 0)}</td>
            <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtNum(s.u3, 0)}</td>
            <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.gt, 0)} m</td>
            <td class="px-2 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.ft, 0)} m</td>
            <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtMoney(s.val)}</td>
          </tr>`;
        }
      }

      tbody.innerHTML = this.rows.map((r, i) => `
        <tr data-grp-idx="${i}" class="cursor-pointer hover:bg-indigo-50/40">
          <td class="px-2.5 py-2 font-bold text-slate-900 truncate" title="${this.esc(r.name)}">${this.esc(r.name)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-600">${r.greyOrderCount} / ${r.orderCount}</td>
          <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(r.greyUnchkMtr, 0)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-sky-800">${this.fmtNum(r.greyUnpackMtr, 0)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtNum(r.greyUnbilledMtr, 0)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-black text-slate-900">${this.fmtNum(r.greyTotalMtr, 0)} m</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-emerald-700">${this.fmtNum(r.finTotalMtr, 0)} m</td>
          <td class="px-2 py-2 text-right tabular-nums font-semibold text-indigo-700">${this.fmtMoney(this.stockMode === 'grey' ? r.greyValueRs : r.totalValueRs)}</td>
        </tr>`).join('') || `<tr><td colspan="8" class="p-8 text-center text-slate-400">No matching groups.</td></tr>`;

      tbody.querySelectorAll('tr[data-grp-idx]').forEach(tr => {
        tr.addEventListener('click', () => {
          const item = this.rows[Number(tr.getAttribute('data-grp-idx'))];
          if (!item) return;
          document.getElementById(this.viewMode === 'party' ? 'gs-party' : 'gs-merch').value = item.name;
          this.setTab(this.stockMode, 'detail');
        });
      });

      mobile.innerHTML = this.rows.map((r, i) => `
        <div data-grp-idx="${i}" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1 cursor-pointer">
          <div class="flex justify-between gap-2"><span class="font-bold text-xs text-slate-900 truncate">${this.esc(r.name)}</span><span class="font-black text-xs text-slate-900">${this.fmtM(r.greyTotalMtr)}</span></div>
          <div class="text-[10px] text-slate-500 flex justify-between"><span>Unchk: ${this.fmtNum(r.greyUnchkMtr, 0)} • Unpack: ${this.fmtNum(r.greyUnpackMtr, 0)}</span><span>Fin: ${this.fmtM(r.finTotalMtr)}</span></div>
        </div>`).join('');
      mobile.querySelectorAll('div[data-grp-idx]').forEach(el => {
        el.addEventListener('click', () => {
          const item = this.rows[Number(el.getAttribute('data-grp-idx'))];
          if (!item) return;
          document.getElementById(this.viewMode === 'party' ? 'gs-party' : 'gs-merch').value = item.name;
          this.setTab(this.stockMode, 'detail');
        });
      });
      return;
    }

    const isFin = this.stockMode === 'finished';
    const isAll = this.stockMode === 'all';
    if (isAll) {
      thead.innerHTML = `<tr>
        <th class="px-2 py-2" style="width:14%">Order / Design</th>
        <th class="px-2 py-2" style="width:18%">Buyer &amp; Merch</th>
        <th class="px-2 py-2" style="width:12%">Fabric / PO</th>
        <th class="px-1.5 py-2 text-right" style="width:9%">Order / Bal</th>
        <th class="px-1.5 py-2 text-right" style="width:8%">Grey Unchk</th>
        <th class="px-1.5 py-2 text-right" style="width:8%">Grey Unpack</th>
        <th class="px-1.5 py-2 text-right" style="width:8%">Fin Unchk</th>
        <th class="px-1.5 py-2 text-right" style="width:8%">Fin Unpack</th>
        <th class="px-1.5 py-2 text-right" style="width:8%">Total (m)</th>
        <th class="px-2 py-2 text-right" style="width:7%">Value ₹</th>
      </tr>`;
    } else {
      thead.innerHTML = `<tr>
        <th class="px-2 py-2" style="width:14%">Order / Design</th>
        <th class="px-2 py-2" style="width:19%">Buyer &amp; Merch</th>
        <th class="px-2 py-2" style="width:13%">Quality / Fabric</th>
        <th class="px-1.5 py-2 text-right" style="width:9%">Order / Des</th>
        <th class="px-1.5 py-2 text-right" style="width:9%">1. Unchecked</th>
        <th class="px-1.5 py-2 text-right" style="width:9%">2. Unpacked</th>
        <th class="px-1.5 py-2 text-right" style="width:8%">3. Unbilled</th>
        <th class="px-2 py-2 text-right" style="width:9%">${isFin ? 'Fin Total' : 'Grey Total'}</th>
        <th class="px-1.5 py-2 text-right" style="width:6%">Value</th>
        <th class="px-2 py-2" style="width:4%">Div</th>
      </tr>`;
    }

    if (!this.rows.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-slate-400 text-xs">No stock orders match your filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400 text-xs">No matching orders.</div>`;
      return;
    }

    if (tfoot) {
      if (isAll) {
        const s = this.rows.reduce((a, r) => {
          a.ord += Number(r.orderMtr) || 0;
          a.bal += Number(r.balMtr) || 0;
          a.gu += Number(r.greyUnchkMtr) || 0;
          a.gp += Number(r.greyUnpackMtr) || 0;
          a.fu += Number(r.finUnchkMtr) || 0;
          a.fp += Number(r.finUnpackMtr) || 0;
          a.tot += Number(r.totalMtr) || 0;
          a.val += Number(r.valueRs) || 0;
          return a;
        }, { ord: 0, bal: 0, gu: 0, gp: 0, fu: 0, fp: 0, tot: 0, val: 0 });
        tfoot.innerHTML = `<tr>
          <td colspan="3" class="px-2 py-2">PAGE TOTAL (${this.rows.length} orders)</td>
          <td class="px-1.5 py-2 text-right tabular-nums"><div>${this.fmtNum(s.ord, 0)}</div><div class="text-[8.5px] text-slate-600">Bal ${this.fmtNum(s.bal, 0)}</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.gu, 0)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-sky-800">${this.fmtNum(s.gp, 0)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-amber-700">${this.fmtNum(s.fu, 0)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.fp, 0)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums">${this.fmtNum(s.tot, 0)} m</td>
          <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtMoney(s.val)}</td>
        </tr>`;
      } else {
        const s = this.rows.reduce((a, r) => {
          a.ord += Number(r.orderMtr) || 0;
          a.des += Number(r.desMtr) || 0;
          a.u1 += Number(isFin ? r.finUnchkMtr : r.greyUnchkMtr) || 0;
          a.u2 += Number(isFin ? r.finUnpackMtr : r.greyUnpackMtr) || 0;
          a.u3 += Number(isFin ? r.finUnbilledMtr : r.greyUnbilledMtr) || 0;
          a.tot += Number(isFin ? r.finTotalMtr : r.greyTotalMtr) || 0;
          a.val += Number(isFin ? r.finValueRs : r.greyValueRs) || 0;
          return a;
        }, { ord: 0, des: 0, u1: 0, u2: 0, u3: 0, tot: 0, val: 0 });
        tfoot.innerHTML = `<tr>
          <td colspan="3" class="px-2 py-2">PAGE TOTAL (${this.rows.length} orders)</td>
          <td class="px-1.5 py-2 text-right tabular-nums"><div>${this.fmtNum(s.ord, 0)}</div><div class="text-[8.5px] text-emerald-700">Des ${this.fmtNum(s.des, 0)}</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.u1, 1)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-sky-800">${this.fmtNum(s.u2, 1)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-indigo-800">${this.fmtNum(s.u3, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtNum(s.tot, 1)} m</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-indigo-800 whitespace-nowrap">${this.fmtMoney(s.val)}</td>
          <td></td>
        </tr>`;
      }
    }

    tbody.innerHTML = this.rows.map((r, i) => {
      if (isAll) {
        return `<tr onclick="GreyStock.openDetail(${i})" class="cursor-pointer hover:bg-indigo-50/40">
          <td class="px-2 py-1.5"><div class="font-mono font-bold text-slate-900 truncate">${this.esc(r.designNo)}</div><div class="text-[9.5px] text-slate-500">#${r.orderNo} • ${this.esc(r.poDate)}</div></td>
          <td class="px-2 py-1.5"><div class="font-semibold text-slate-800 truncate" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div><div class="text-[9.5px] text-indigo-700 font-semibold truncate">${this.esc(r.merchandiser)}</div></td>
          <td class="px-2 py-1.5"><div class="truncate text-slate-700" title="${this.esc(r.quality)}">${this.esc(r.fabricType)}</div><div class="text-[9.5px] text-slate-400 truncate">${this.esc(r.pattern)}</div></td>
          <td class="px-1.5 py-1.5 text-right tabular-nums"><div class="font-semibold">${this.fmtNum(r.orderMtr, 0)}</div><div class="text-[9.5px] text-slate-500">Bal ${this.fmtNum(r.balMtr, 0)}</div></td>
          <td class="px-1.5 py-1.5 text-right tabular-nums text-amber-800">${r.greyUnchkMtr > 0 ? this.fmtNum(r.greyUnchkMtr, 0) : '—'}</td>
          <td class="px-1.5 py-1.5 text-right tabular-nums text-sky-800 font-semibold">${r.greyUnpackMtr > 0 ? this.fmtNum(r.greyUnpackMtr, 0) : '—'}</td>
          <td class="px-1.5 py-1.5 text-right tabular-nums text-amber-700">${r.finUnchkMtr > 0 ? this.fmtNum(r.finUnchkMtr, 0) : '—'}</td>
          <td class="px-1.5 py-1.5 text-right tabular-nums text-emerald-700 font-semibold">${r.finUnpackMtr > 0 ? this.fmtNum(r.finUnpackMtr, 0) : '—'}</td>
          <td class="px-1.5 py-1.5 text-right tabular-nums font-black text-slate-900">${this.fmtNum(r.totalMtr, 0)}</td>
          <td class="px-2 py-1.5 text-right tabular-nums font-semibold text-indigo-700">${this.fmtMoney(r.valueRs)}</td>
        </tr>`;
      }
      const u1 = isFin ? r.finUnchkMtr : r.greyUnchkMtr;
      const u2 = isFin ? r.finUnpackMtr : r.greyUnpackMtr;
      const u3 = isFin ? r.finUnbilledMtr : r.greyUnbilledMtr;
      const tot = isFin ? r.finTotalMtr : r.greyTotalMtr;
      const val = isFin ? r.finValueRs : r.greyValueRs;
      return `<tr onclick="GreyStock.openDetail(${i})" class="cursor-pointer hover:bg-indigo-50/40">
        <td class="px-2 py-1.5"><div class="font-mono font-bold text-slate-900 truncate">${this.esc(r.designNo)}</div><div class="text-[9.5px] text-slate-500">#${r.orderNo} • ${this.esc(r.poDate)}</div></td>
        <td class="px-2 py-1.5"><div class="font-semibold text-slate-800 truncate" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div><div class="text-[9.5px] text-indigo-700 font-semibold truncate">${this.esc(r.merchandiser)}</div></td>
        <td class="px-2 py-1.5"><div class="truncate text-slate-700 font-medium" title="${this.esc(r.quality)}">${this.esc(r.quality)}</div><div class="text-[9.5px] text-slate-400 truncate">${this.esc(r.fabricType)} • ${this.esc(r.pattern)}</div></td>
        <td class="px-1.5 py-1.5 text-right tabular-nums"><div class="font-semibold text-slate-800">${this.fmtNum(r.orderMtr, 0)}</div><div class="text-[9.5px] text-emerald-700">Des ${this.fmtNum(r.desMtr, 0)}</div></td>
        <td class="px-1.5 py-1.5 text-right tabular-nums ${u1 > 0.5 ? 'font-bold text-amber-800' : 'text-slate-300'}">${u1 > 0.5 ? this.fmtNum(u1, 1) : '—'}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums ${u2 > 0.5 ? 'font-bold text-sky-800' : 'text-slate-300'}">${u2 > 0.5 ? this.fmtNum(u2, 1) : '—'}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums ${u3 > 0.5 ? 'font-bold text-indigo-800' : 'text-slate-300'}">${u3 > 0.5 ? this.fmtNum(u3, 1) : '—'}</td>
        <td class="px-2 py-1.5 text-right tabular-nums font-black ${isFin ? 'text-emerald-900' : 'text-slate-900'}">${this.fmtNum(tot, 1)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums text-[10px] font-semibold text-indigo-700">${this.fmtMoney(val)}</td>
        <td class="px-2 py-1.5 text-[9.5px] font-bold ${r.orgSh === 'MTM' ? 'text-fuchsia-700' : 'text-cyan-700'}">${this.esc(r.orgSh)}</td>
      </tr>`;
    }).join('');

    mobile.innerHTML = this.rows.map((r, i) => `
      <div onclick="GreyStock.openDetail(${i})" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="font-mono font-black text-xs text-slate-900">${this.esc(r.designNo)} <span class="text-slate-400 font-semibold">#${r.orderNo}</span></div>
            <div class="text-[10.5px] text-slate-600 truncate">${this.esc(r.partyName)} • ${this.esc(r.merchandiser)}</div>
          </div>
          ${this.stageBadge(r.greyStage)}
        </div>
        <div class="grid grid-cols-4 gap-1 text-center text-[10px] bg-slate-50 rounded-lg p-1.5">
          <div><div class="text-[8.5px] text-slate-400 font-bold">Unchk</div><div class="font-bold text-amber-800">${this.fmtNum(isFin ? r.finUnchkMtr : r.greyUnchkMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Unpack</div><div class="font-bold text-sky-800">${this.fmtNum(isFin ? r.finUnpackMtr : r.greyUnpackMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Unbill</div><div class="font-bold text-indigo-800">${this.fmtNum(isFin ? r.finUnbilledMtr : r.greyUnbilledMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Total</div><div class="font-black text-slate-900">${this.fmtNum(isFin ? r.finTotalMtr : r.greyTotalMtr, 0)}m</div></div>
        </div>
      </div>`).join('');
  },

  openDetail(idx) {
    const r = this.rows[idx];
    if (!r) return;
    document.getElementById('gs-modal-title').textContent = `${r.designNo} • #${r.orderNo}`;
    document.getElementById('gs-modal-sub').textContent = `${r.partyName} • Merch: ${r.merchandiser} • PO: ${r.poDate} • Rate: ₹${this.fmtNum(r.rate, 2)}`;
    document.getElementById('gs-modal-journey').href = `/order/${encodeURIComponent(r.orderNo || r.designNo)}`;

    const tile = (label, val, sub, cls) => `
      <div class="rounded-xl border p-2.5 ${cls}">
        <div class="text-[9.5px] font-extrabold uppercase tracking-wider opacity-75">${label}</div>
        <div class="text-base font-black tabular-nums mt-0.5">${val}</div>
        <div class="text-[10px] opacity-80">${sub}</div>
      </div>`;

    document.getElementById('gs-modal-body').innerHTML = `
      <div class="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] flex flex-wrap gap-x-4 gap-y-1">
        <span><b>Quality:</b> ${this.esc(r.quality)}</span>
        <span><b>Pattern:</b> ${this.esc(r.pattern)}</span>
        <span><b>Fabric:</b> ${this.esc(r.fabricType)}</span>
        <span><b>Division:</b> ${this.esc(r.orgSh)}</span>
      </div>
      <div>
        <div class="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Order &amp; Weaving Flow</div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          ${tile('Order Qty', this.fmtM(r.orderMtr), `Bal: ${this.fmtM(r.balMtr)}`, 'bg-slate-50 border-slate-200 text-slate-900')}
          ${tile('Weaving Inward', this.fmtM(r.weavingMtr), 'Excl. process return', 'bg-emerald-50 border-emerald-200 text-emerald-900')}
          ${tile('Grey Sent to Process', this.fmtM(r.gryDlyMtr), `Return: ${this.fmtM(r.prtnMtr)}`, 'bg-violet-50 border-violet-200 text-violet-900')}
          ${tile('Dispatched', this.fmtM(r.desMtr), `Finished Inw: ${this.fmtM(r.inwMtr)}`, 'bg-indigo-50 border-indigo-200 text-indigo-900')}
        </div>
      </div>
      <div>
        <div class="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Grey Stock Sitting Right Now — Total: ${this.fmtM(r.greyTotalMtr)} (${this.fmtMoney(r.greyValueRs)})</div>
        <div class="grid grid-cols-3 gap-2">
          ${tile('1. Grey Unchecked', this.fmtM(r.greyUnchkMtr), 'Waiting QC check', 'bg-amber-50 border-amber-200 text-amber-900')}
          ${tile('2. Grey Unpacked', this.fmtM(r.greyUnpackMtr), 'QC OK, waiting pack', 'bg-sky-50 border-sky-200 text-sky-900')}
          ${tile('3. Grey Unbilled', this.fmtM(r.greyUnbilledMtr), 'Packed, waiting bill', 'bg-indigo-50 border-indigo-200 text-indigo-900')}
        </div>
      </div>
      <div>
        <div class="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Finished Stock Sitting Right Now — Total: ${this.fmtM(r.finTotalMtr)} (${this.fmtMoney(r.finValueRs)})</div>
        <div class="grid grid-cols-3 gap-2">
          ${tile('1. Fin Unchecked', this.fmtM(r.finUnchkMtr), 'Waiting QC check', 'bg-amber-50/70 border-amber-200 text-amber-900')}
          ${tile('2. Fin Unpacked', this.fmtM(r.finUnpackMtr), 'QC OK, waiting pack', 'bg-emerald-50 border-emerald-200 text-emerald-900')}
          ${tile('3. Fin Unbilled', this.fmtM(r.finUnbilledMtr), 'Packed, waiting bill', 'bg-indigo-50/70 border-indigo-200 text-indigo-900')}
        </div>
      </div>`;

    document.getElementById('gs-modal').classList.remove('hidden');
  },

  closeModal() {
    document.getElementById('gs-modal').classList.add('hidden');
  },

  exportCsv() {
    if (!this.rows.length) return;
    const ce = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [];
    if (this.viewMode === 'party' || this.viewMode === 'merch') {
      lines.push([this.viewMode === 'party' ? 'Buyer' : 'Merchandiser', 'GreyOrders', 'TotalOrders', 'GreyUnchkMtr', 'GreyUnpackMtr', 'GreyUnbilledMtr', 'GreyTotalMtr', 'FinTotalMtr', 'TotalValueRs'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.name, r.greyOrderCount, r.orderCount, r.greyUnchkMtr, r.greyUnpackMtr, r.greyUnbilledMtr, r.greyTotalMtr, r.finTotalMtr, r.totalValueRs].map(ce).join(',')));
    } else {
      lines.push(['OrderNo', 'PODate', 'Division', 'DesignNo', 'Buyer', 'Merchandiser', 'FabricType', 'Quality', 'Pattern', 'OrderMtr', 'DesMtr', 'BalMtr', 'GreyUnchkMtr', 'GreyUnpackMtr', 'GreyUnbilledMtr', 'GreyTotalMtr', 'FinUnchkMtr', 'FinUnpackMtr', 'FinUnbilledMtr', 'FinTotalMtr', 'TotalMtr', 'Rate', 'ValueRs'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.orderNo, r.poDate, r.orgSh, r.designNo, r.partyName, r.merchandiser, r.fabricType, r.quality, r.pattern, r.orderMtr, r.desMtr, r.balMtr, r.greyUnchkMtr, r.greyUnpackMtr, r.greyUnbilledMtr, r.greyTotalMtr, r.finUnchkMtr, r.finUnpackMtr, r.finUnbilledMtr, r.finTotalMtr, r.totalMtr, r.rate, r.valueRs].map(ce).join(',')));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `grey_stock_ibpo_${this.stockMode}_${this.viewMode}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

document.addEventListener('DOMContentLoaded', () => GreyStock.init());
