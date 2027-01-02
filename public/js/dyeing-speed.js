/**
 * Dyeing Speed Report — Ultra-Simple 3-Answer View (Last 6 Months • 2-2-2 Combined Months)
 * 1. Which Dyeing Factory finishes fastest?
 * 2. Which Team gets dyeing inward fastest? (Strictly 4 teams: RANJITH, RAGU, MANOJ, JASWANTH)
 * 3. Which Merchandiser finishes orders fastest? (Split team-wise + All Ranked)
 */
const DyeingSpeed = {
  processMode: 'all',
  chartGroup: 'team',
  merchView: 'grouped', // 'grouped' | 'flat'
  showAllVendors: false,
  data: null,
  chart: null,
  _seq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },
  escAttr(v) {
    return String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
  },
  fmtN(v) { return (Number(v) || 0).toLocaleString('en-IN'); },
  fmtDays(v) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
    return `${Number(v).toFixed(1)} days`;
  },

  teamBadgeCls(team) {
    if (team === 'RANJITH') return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    if (team === 'RAGU') return 'bg-amber-50 text-amber-900 border-amber-200';
    if (team === 'MANOJ') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    if (team === 'JASWANTH') return 'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  },
  teamHdrCls(team) {
    if (team === 'RANJITH') return 'bg-indigo-50 border-indigo-200 text-indigo-950';
    if (team === 'RAGU') return 'bg-amber-50 border-amber-200 text-amber-950';
    if (team === 'MANOJ') return 'bg-emerald-50 border-emerald-200 text-emerald-950';
    if (team === 'JASWANTH') return 'bg-fuchsia-50 border-fuchsia-200 text-fuchsia-950';
    return 'bg-slate-100 border-slate-200 text-slate-900';
  },

  // Dynamic speed thresholds: true dyeing (15/22/30d) vs wash/finish (5/10/15d)
  thresholds() {
    return this.processMode === 'finish'
      ? { fast: 5, good: 10, mod: 15, fastRef: 7 }
      : { fast: 15, good: 22, mod: 30, fastRef: 15 };
  },
  speedTextCls(days) {
    if (days === null || days === undefined) return 'text-slate-400';
    const th = this.thresholds();
    if (days <= th.fast) return 'text-emerald-700';
    if (days <= th.good) return 'text-sky-700';
    if (days <= th.mod) return 'text-amber-700';
    return 'text-rose-700';
  },
  speedBarColor(days) {
    if (days === null || days === undefined) return '#cbd5e1';
    const th = this.thresholds();
    if (days <= th.fast) return '#10b981';
    if (days <= th.good) return '#0284c7';
    if (days <= th.mod) return '#f59e0b';
    return '#e11d48';
  },
  speedPill(days) {
    if (days === null || days === undefined) return '';
    const th = this.thresholds();
    if (days <= th.fast) return '<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[9.5px] font-bold">Fast</span>';
    if (days <= th.good) return '<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[9.5px] font-bold">Good</span>';
    if (days <= th.mod) return '<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[9.5px] font-bold">Moderate</span>';
    return '<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[9.5px] font-bold">Slow</span>';
  },
  updateLegend() {
    const el = document.getElementById('spd-legend-tags');
    if (!el) return;
    const th = this.thresholds();
    el.innerHTML = `
      <span class="text-slate-600">Outward → Next Inward: <b class="text-slate-900">Lower days = Faster!</b></span>
      <span class="inline-flex items-center gap-1 text-emerald-700"><span class="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span>Fast (≤ ${th.fast} days)</span>
      <span class="inline-flex items-center gap-1 text-sky-700"><span class="w-2.5 h-2.5 rounded-full bg-sky-500 inline-block"></span>Good (${th.fast}–${th.good} days)</span>
      <span class="inline-flex items-center gap-1 text-amber-700"><span class="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block"></span>Moderate (${th.good}–${th.mod} days)</span>
      <span class="inline-flex items-center gap-1 text-rose-700"><span class="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block"></span>Slow (&gt; ${th.mod} days)</span>`;
  },
  rankBadge(rank) {
    if (rank === 1) return '<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-400 text-amber-950 font-black text-[11px] shadow-2xs">#1</span>';
    if (rank === 2) return '<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-300 text-slate-900 font-black text-[11px]">#2</span>';
    if (rank === 3) return '<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-orange-300 text-orange-950 font-black text-[11px]">#3</span>';
    return `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-100 text-slate-600 font-bold text-[10px]">${rank}</span>`;
  },
  trendBadge(delta) {
    if (delta === null || delta === undefined) return '<span class="text-slate-300">—</span>';
    if (delta < -0.5) return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold whitespace-nowrap">Faster (−${Math.abs(delta).toFixed(1)}d)</span>`;
    if (delta > 0.5) return `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold whitespace-nowrap">Slower (+${delta.toFixed(1)}d)</span>`;
    return '<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold whitespace-nowrap">Same</span>';
  },

  setProcessMode(pm) {
    this.processMode = pm || 'all';
    document.querySelectorAll('[data-spd-proc]').forEach(btn => {
      const act = btn.getAttribute('data-spd-proc') === this.processMode;
      btn.className = act
        ? 'px-2.5 py-1 rounded-md bg-emerald-700 text-white cursor-pointer'
        : 'px-2.5 py-1 rounded-md text-emerald-900 hover:bg-white cursor-pointer';
    });
    this.load(false);
  },

  setMerchView(v) {
    this.merchView = v === 'flat' ? 'flat' : 'grouped';
    document.querySelectorAll('[data-spd-mv]').forEach(btn => {
      const act = btn.getAttribute('data-spd-mv') === this.merchView;
      btn.className = act
        ? 'px-2.5 py-0.5 rounded bg-indigo-700 text-white cursor-pointer'
        : 'px-2.5 py-0.5 rounded text-indigo-900 hover:bg-white cursor-pointer';
    });
    if (this.data) this.renderMerchTable(this.data);
  },

  toggleAllVendors() {
    this.showAllVendors = !this.showAllVendors;
    if (this.data) this.renderVendorTable(this.data);
  },

  setChartGroup(g) {
    this.chartGroup = g;
    document.querySelectorAll('[data-spd-cg]').forEach(btn => {
      const act = btn.getAttribute('data-spd-cg') === this.chartGroup;
      btn.className = act
        ? 'px-2.5 py-0.5 rounded bg-slate-900 text-white cursor-pointer'
        : 'px-2.5 py-0.5 rounded text-slate-700 hover:bg-white cursor-pointer';
    });
    if (this.data) this.renderChart(this.data);
  },

  getParams(forceRefresh = false) {
    const th = this.thresholds();
    const qs = new URLSearchParams({
      processMode: this.processMode,
      windowKey: document.getElementById('spd-window')?.value || 'last6full',
      orderCategory: document.getElementById('spd-cat')?.value || 'ALL',
      team: document.getElementById('spd-team')?.value || 'ALL',
      metric: document.getElementById('spd-metric')?.value || 'first',
      fastDays: String(th.fastRef),
      search: (document.getElementById('dye-search')?.value || '').trim()
    });
    if (forceRefresh) qs.set('refresh', '1');
    return qs;
  },

  async load(forceRefresh = false) {
    const seq = ++this._seq;
    const bar = document.getElementById('dye-loading-bar');
    if (bar) bar.classList.remove('hidden');
    try {
      const res = await fetch(`/api/dyeing/speed-report?${this.getParams(forceRefresh).toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load speed report');
      this.data = json;

      this.updateLegend();
      this.syncTeamDropdown(json.filterOptions?.teams || []);
      this.renderHighlights(json);
      this.renderVendorTable(json);
      this.renderTeamCards(json);
      this.renderTeamTable(json);
      this.renderMerchTable(json);
      this.renderChart(json);

      document.getElementById('spd-meta-range').textContent = `${json.winFrom} → ${json.winTo}`;
      const ov = json.overall || {};
      const brk = this.processMode === 'finish'
        ? `${this.fmtN(ov.finishCount || 0)} Wash/Finish`
        : `${this.fmtN(ov.yarnCount || 0)} Yarn • ${this.fmtN(ov.clothCount || 0)} Cloth Dye`;
      document.getElementById('spd-meta-time').textContent = `${this.fmtN(ov.count || 0)} outward DCs (${brk}) • Avg ${this.fmtDays(ov.avgDays)} • Excl. 0-day & M2M`;
    } catch (err) {
      if (seq !== this._seq) return;
      const msg = `<tr><td colspan="9" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
      ['spd-vendor-tbody', 'spd-team-tbody', 'spd-merch-tbody'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = msg;
      });
    } finally {
      if (seq === this._seq && bar) bar.classList.add('hidden');
    }
  },

  syncTeamDropdown(teams) {
    const sel = document.getElementById('spd-team');
    if (!sel || sel.options.length > 1) return;
    const prev = sel.value || 'ALL';
    sel.innerHTML = `<option value="ALL">All 4 Teams</option>` +
      teams.map(t => `<option value="${this.escAttr(t)}">${this.esc(t)}</option>`).join('');
    sel.value = teams.includes(prev) ? prev : 'ALL';
    if (window.HeaderNav && window.HeaderNav.refreshSearchSelects) window.HeaderNav.refreshSearchSelects();
  },

  renderHighlights(d) {
    const hi = d.highlights || {};
    const fastLbl = `within ${d.fastDays || this.thresholds().fastRef} days`;
    const fv = hi.fastestVendor;
    document.getElementById('spd-hi-vendor').textContent = fv ? fv.name : '—';
    document.getElementById('spd-hi-vendor-days').textContent = fv ? this.fmtDays(fv.avgDays) : '—';
    document.getElementById('spd-hi-vendor-cnt').textContent = fv ? `${this.fmtN(fv.count)} DCs` : '';
    const vType = this.processMode === 'finish' ? 'Wash / Finish' : (fv && fv.yarnCount && fv.clothCount ? 'Yarn & Cloth Dye' : (fv && fv.yarnCount ? 'Yarn Dyeing' : 'Cloth Dyeing'));
    document.getElementById('spd-hi-vendor-sub').textContent = fv
      ? `${vType}${fv.minDays != null ? ` • Fastest: ${fv.minDays} ${fv.minDays === 1 ? 'day' : 'days'}` : ''}`
      : 'No data';

    const ft = hi.fastestTeam;
    document.getElementById('spd-hi-team').textContent = ft ? `Team ${ft.name}` : '—';
    document.getElementById('spd-hi-team-days').textContent = ft ? this.fmtDays(ft.avgDays) : '—';
    document.getElementById('spd-hi-team-cnt').textContent = ft ? `${this.fmtN(ft.count)} DCs` : '';
    document.getElementById('spd-hi-team-sub').textContent = ft
      ? `${ft.merchCount} merchandisers • ${ft.fastPct.toFixed(0)}% ${fastLbl}`
      : 'No data';

    const fm = hi.fastestMerch;
    document.getElementById('spd-hi-merch').textContent = fm ? fm.name : '—';
    document.getElementById('spd-hi-merch-days').textContent = fm ? this.fmtDays(fm.avgDays) : '—';
    document.getElementById('spd-hi-merch-cnt').textContent = fm ? `${this.fmtN(fm.count)} DCs` : '';
    document.getElementById('spd-hi-merch-sub').textContent = fm
      ? `Team: ${fm.team} • ${fm.fastPct.toFixed(0)}% ${fastLbl}`
      : 'No data';
  },

  bucketCells(buckets, kind, name) {
    return (buckets || []).map(b => {
      if (!b || b.count === 0) return '<td class="px-2.5 py-2 text-right text-slate-300">—</td>';
      return `
        <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap cursor-pointer hover:bg-slate-100/80"
          onclick="event.stopPropagation(); DyeingSpeed.openDetail('${kind}', '${this.escAttr(name)}', '${this.escAttr(b.bucketKey)}', '${this.escAttr(b.label)}')"
          title="Click to see ${b.count} orders in ${this.esc(b.label)}">
          <div class="font-extrabold text-[12px] ${this.speedTextCls(b.avgDays)}">${b.avgDays.toFixed(1)} days</div>
          <div class="text-[10px] text-slate-500">${this.fmtN(b.count)} orders</div>
        </td>`;
    }).join('');
  },

  avgBarCell(avgDays, maxScale) {
    const w = maxScale > 0 && avgDays != null ? Math.min(100, Math.max(8, (avgDays / maxScale) * 100)) : 0;
    return `
      <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap min-w-[140px]">
        <div class="flex items-center justify-end gap-1.5">
          <span class="font-black text-[13px] ${this.speedTextCls(avgDays)}">${this.fmtDays(avgDays)}</span>
          ${this.speedPill(avgDays)}
        </div>
        <div class="mt-1 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
          <div class="h-full rounded-full" style="width:${w}%;background:${this.speedBarColor(avgDays)}"></div>
        </div>
      </td>`;
  },

  buildSimpleHead(col2Label, col3Label, buckets) {
    return `
      <tr>
        <th class="px-2.5 py-2 text-center w-12">Rank</th>
        <th class="px-3 py-2">${col2Label}</th>
        <th class="px-2 py-2">${col3Label}</th>
        ${buckets.map(b => `<th class="px-2.5 py-2 text-right whitespace-nowrap">${this.esc(b.label)}</th>`).join('')}
        <th class="px-2.5 py-2 text-right whitespace-nowrap">6-Mo Avg Speed</th>
        <th class="px-2 py-2 text-right whitespace-nowrap">Orders</th>
        <th class="px-2 py-2 text-center whitespace-nowrap">Trend</th>
      </tr>`;
  },

  buildFooter(label, ov, bt, colSpan = 3) {
    return `
      <tr>
        <td colspan="${colSpan}" class="px-3 py-2">${label}</td>
        ${(bt || []).map(b => `<td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${b.count > 0 ? `<div>${b.avgDays.toFixed(1)} days</div><div class="text-[9.5px] opacity-75">${this.fmtN(b.count)} orders</div>` : '—'}</td>`).join('')}
        <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtDays(ov.avgDays)}</td>
        <td class="px-2 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtN(ov.count || 0)}</td>
        <td></td>
      </tr>`;
  },

  renderVendorTable(d) {
    const all = d.vendorBoard || [];
    const qualified = all.filter(v => v.count >= 5);
    const pool = this.showAllVendors ? all : (qualified.length ? qualified : all).slice(0, 20);
    const buckets = d.buckets || [];
    const maxScale = Math.max(25, ...pool.map(x => Number(x.avgDays) || 0));

    document.getElementById('spd-vendor-count').textContent = this.showAllVendors
      ? `${all.length} factories`
      : `Top ${pool.length} of ${all.length} factories (5+ orders)`;
    const btn = document.getElementById('spd-vendor-toggle-btn');
    if (btn) btn.textContent = this.showAllVendors ? 'Show Top 20 Only' : `Show All ${all.length} Factories`;

    document.getElementById('spd-vendor-thead').innerHTML = this.buildSimpleHead('Dyeing Factory / Mill', 'Work Type', buckets);
    const tb = document.getElementById('spd-vendor-tbody');
    if (!pool.length) {
      tb.innerHTML = '<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">No dyeing factory data found.</td></tr>';
      document.getElementById('spd-vendor-tfoot').innerHTML = '';
      return;
    }

    tb.innerHTML = pool.map((v, i) => {
      const workType = this.processMode === 'finish'
        ? 'Wash / Finish'
        : (v.yarnCount && v.clothCount ? 'Yarn & Cloth' : (v.yarnCount ? 'Yarn Dye' : 'Cloth Dye'));
      const badgeCls = this.processMode === 'finish'
        ? 'bg-cyan-50 text-cyan-800 border-cyan-200'
        : (v.yarnCount && v.clothCount
          ? 'bg-slate-100 text-slate-700 border-slate-200'
          : (v.yarnCount ? 'bg-violet-50 text-violet-800 border-violet-200' : 'bg-amber-50 text-amber-800 border-amber-200'));
      return `
        <tr class="hover:bg-sky-50/40 cursor-pointer" onclick="DyeingSpeed.openDetail('vendor', '${this.escAttr(v.name)}', 'ALL', 'All 6 Months')">
          <td class="px-2.5 py-2 text-center">${this.rankBadge(i + 1)}</td>
          <td class="px-3 py-2 font-bold text-slate-900 max-w-[260px] truncate" title="${this.esc(v.name)}">${this.esc(v.name)}</td>
          <td class="px-2 py-2 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${badgeCls}">${workType}</span></td>
          ${this.bucketCells(v.buckets, 'vendor', v.name)}
          ${this.avgBarCell(v.avgDays, maxScale)}
          <td class="px-2 py-2 text-right tabular-nums font-bold text-slate-800 whitespace-nowrap">${this.fmtN(v.count)}</td>
          <td class="px-2 py-2 text-center">${this.trendBadge(v.trendDelta)}</td>
        </tr>`;
    }).join('');
    document.getElementById('spd-vendor-tfoot').innerHTML = this.buildFooter(`OVERALL AVG (${all.length} factories)`, d.overall || {}, d.bucketTotals || []);
  },

  renderTeamCards(d) {
    const teams = d.teamBoard || [];
    const maxD = Math.max(20, ...teams.map(t => Number(t.avgDays) || 0));
    document.getElementById('spd-team-cards').innerHTML = teams.map(t => {
      const w = maxD > 0 ? Math.min(100, Math.max(12, (t.avgDays / maxD) * 100)) : 0;
      const border = t.rank === 1 ? 'border-emerald-400 ring-2 ring-emerald-200/70' : 'border-slate-200';
      return `
        <div onclick="DyeingSpeed.openDetail('team', '${this.escAttr(t.name)}', 'ALL', 'All 6 Months')"
          class="bg-white rounded-xl border ${border} p-3 shadow-2xs cursor-pointer hover:shadow-md transition-all">
          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-1.5">${this.rankBadge(t.rank)}<span class="font-black text-sm text-slate-900">${this.esc(t.name)}</span></span>
            ${this.speedPill(t.avgDays)}
          </div>
          <div class="mt-2 flex items-baseline justify-between gap-2">
            <span class="text-xl font-black tabular-nums ${this.speedTextCls(t.avgDays)}">${this.fmtDays(t.avgDays)}</span>
            <span class="text-[11px] font-bold text-slate-500">${this.fmtN(t.count)} orders</span>
          </div>
          <div class="mt-1.5 h-2 rounded-full bg-slate-100 overflow-hidden">
            <div class="h-full rounded-full" style="width:${w}%;background:${this.speedBarColor(t.avgDays)}"></div>
          </div>
          <div class="mt-1.5 text-[10px] font-semibold text-slate-500 flex items-center justify-between">
            <span>${t.merchCount} merchandisers</span>
            <span>${this.trendBadge(t.trendDelta)}</span>
          </div>
        </div>`;
    }).join('') || '<div class="col-span-4 text-center text-slate-400 py-4 text-xs">No team data.</div>';
  },

  renderTeamTable(d) {
    const rows = d.teamBoard || [];
    const buckets = d.buckets || [];
    const maxScale = Math.max(22, ...rows.map(x => Number(x.avgDays) || 0));
    document.getElementById('spd-team-count').textContent = `${rows.length} teams`;
    document.getElementById('spd-team-thead').innerHTML = this.buildSimpleHead('Team', 'Merchandisers', buckets);
    const tb = document.getElementById('spd-team-tbody');
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">No team data found.</td></tr>';
      document.getElementById('spd-team-tfoot').innerHTML = '';
      return;
    }
    tb.innerHTML = rows.map(t => `
      <tr class="hover:bg-emerald-50/40 cursor-pointer" onclick="DyeingSpeed.openDetail('team', '${this.escAttr(t.name)}', 'ALL', 'All 6 Months')">
        <td class="px-2.5 py-2 text-center">${this.rankBadge(t.rank)}</td>
        <td class="px-3 py-2 font-black text-slate-900 whitespace-nowrap"><span class="px-2 py-0.5 rounded border text-[11px] font-black ${this.teamBadgeCls(t.name)}">${this.esc(t.name)}</span></td>
        <td class="px-2 py-2 text-slate-600 font-semibold whitespace-nowrap">${t.merchCount} members</td>
        ${this.bucketCells(t.buckets, 'team', t.name)}
        ${this.avgBarCell(t.avgDays, maxScale)}
        <td class="px-2 py-2 text-right tabular-nums font-bold text-slate-800 whitespace-nowrap">${this.fmtN(t.count)}</td>
        <td class="px-2 py-2 text-center">${this.trendBadge(t.trendDelta)}</td>
      </tr>`).join('');
    document.getElementById('spd-team-tfoot').innerHTML = this.buildFooter('ALL 4 TEAMS TOTAL', d.overall || {}, d.bucketTotals || []);
  },

  renderMerchTable(d) {
    const rows = d.merchBoard || [];
    const buckets = d.buckets || [];
    const maxScale = Math.max(25, ...rows.map(x => Number(x.avgDays) || 0));
    document.getElementById('spd-merch-count').textContent = `${rows.length} merchandisers`;
    document.getElementById('spd-merch-thead').innerHTML = this.buildSimpleHead('Merchandiser', 'Team', buckets);
    const tb = document.getElementById('spd-merch-tbody');
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">No merchandiser data found.</td></tr>';
      document.getElementById('spd-merch-tfoot').innerHTML = '';
      return;
    }

    const rowHtml = (m, rankNum) => `
      <tr class="hover:bg-indigo-50/40 cursor-pointer" onclick="DyeingSpeed.openDetail('merch', '${this.escAttr(m.name)}', 'ALL', 'All 6 Months')">
        <td class="px-2.5 py-2 text-center">${this.rankBadge(rankNum)}</td>
        <td class="px-3 py-2 font-black text-slate-900 whitespace-nowrap">${this.esc(m.name)}</td>
        <td class="px-2 py-2 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded border text-[10px] font-extrabold ${this.teamBadgeCls(m.team)}">${this.esc(m.team)}</span></td>
        ${this.bucketCells(m.buckets, 'merch', m.name)}
        ${this.avgBarCell(m.avgDays, maxScale)}
        <td class="px-2 py-2 text-right tabular-nums font-bold text-slate-800 whitespace-nowrap">${this.fmtN(m.count)}</td>
        <td class="px-2 py-2 text-center">${this.trendBadge(m.trendDelta)}</td>
      </tr>`;

    if (this.merchView === 'grouped') {
      const teamOrder = (d.teamBoard || []).map(t => t.name);
      const tByName = new Map((d.teamBoard || []).map(t => [t.name, t]));
      const html = [];
      for (const tName of teamOrder) {
        const members = rows.filter(m => m.team === tName).sort((a, b) => (a.avgDays ?? 9999) - (b.avgDays ?? 9999) || b.count - a.count);
        if (!members.length) continue;
        const ti = tByName.get(tName);
        html.push(`
          <tr class="border-y ${this.teamHdrCls(tName)}">
            <td colspan="9" class="px-3.5 py-2">
              <div class="flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-black">
                <span>TEAM #${ti?.rank || ''} — ${this.esc(tName)} (${members.length} merchandisers)</span>
                <span class="tabular-nums">${ti ? `Avg: ${this.fmtDays(ti.avgDays)} • ${this.fmtN(ti.count)} orders` : ''}</span>
              </div>
            </td>
          </tr>`);
        members.forEach((m, idx) => html.push(rowHtml(m, idx + 1)));
      }
      tb.innerHTML = html.join('');
    } else {
      tb.innerHTML = rows.map(m => rowHtml(m, m.rank)).join('');
    }
    document.getElementById('spd-merch-tfoot').innerHTML = this.buildFooter('OVERALL MERCHANDISERS AVG', d.overall || {}, d.bucketTotals || []);
  },

  renderChart(d) {
    const canvas = document.getElementById('spd-chart');
    if (!canvas || typeof Chart === 'undefined') return;
    if (this.chart) this.chart.destroy();
    const list = this.chartGroup === 'vendor'
      ? (d.vendorBoard || []).filter(x => x.count >= 5).slice(0, 10)
      : (this.chartGroup === 'merch' ? (d.merchBoard || []).filter(x => x.count >= 5).slice(0, 12) : (d.teamBoard || []));
    const buckets = d.buckets || [];
    const colors = ['#94a3b8', '#0284c7', '#059669'];
    const labelMap = { vendor: 'Top 10 Fastest Factories', team: 'All 4 Teams', merch: 'Top 12 Fastest Merchandisers' };
    document.getElementById('spd-chart-title').textContent = `2-2-2 Months Visual Chart — ${labelMap[this.chartGroup] || '4 Teams'} (Lower Bar = Faster)`;

    this.chart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: list.map(x => x.name.length > 18 ? `${x.name.slice(0, 17)}…` : x.name),
        datasets: buckets.map((b, idx) => ({
          label: b.label,
          data: list.map(x => x.buckets?.[idx]?.avgDays ?? null),
          backgroundColor: colors[idx % colors.length],
          borderRadius: 4
        }))
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 11, font: { size: 10.5, weight: 'bold' } } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const it = list[ctx.dataIndex]?.buckets?.[ctx.datasetIndex];
                if (!it || it.avgDays === null) return ` ${ctx.dataset.label}: —`;
                return ` ${ctx.dataset.label}: ${it.avgDays.toFixed(1)} days (${it.count} orders)`;
              }
            }
          }
        },
        scales: {
          x: { ticks: { font: { size: 10, weight: '600' } }, grid: { display: false } },
          y: { beginAtZero: true, title: { display: true, text: 'Avg Days (Lower = Faster)', font: { size: 10, weight: 'bold' } }, ticks: { font: { size: 10 }, callback: v => `${v}d` }, grid: { color: '#f1f5f9' } }
        }
      }
    });
  },

  async openDetail(groupType, groupName, bucketKey, bucketLabel) {
    const modal = document.getElementById('dye-detail-modal');
    const body = document.getElementById('dye-modal-body');
    const typeLbl = groupType === 'vendor' ? 'Dyeing Factory' : (groupType === 'merch' ? 'Merchandiser' : 'Team');
    document.getElementById('dye-modal-title').textContent = `${typeLbl}: ${groupName} • ${bucketLabel}`;
    document.getElementById('dye-modal-sub').textContent = 'Loading exact orders...';
    document.getElementById('dye-modal-journey-link').classList.add('hidden');
    body.innerHTML = '<div class="py-10 text-center text-slate-400">Loading orders...</div>';
    modal.classList.remove('hidden');

    try {
      const qs = new URLSearchParams({
        groupType,
        groupName,
        processMode: this.processMode,
        windowKey: document.getElementById('spd-window')?.value || 'last6full',
        orderCategory: document.getElementById('spd-cat')?.value || 'ALL',
        metric: document.getElementById('spd-metric')?.value || 'first',
        bucketKey: bucketKey || 'ALL'
      });
      const res = await fetch(`/api/dyeing/speed-detail?${qs.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed to load orders');
      const rows = json.rows || [];
      document.getElementById('dye-modal-sub').textContent = `${rows.length} of ${json.totalOrders} orders • Fastest → Slowest`;

      body.innerHTML = `
        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="overflow-x-auto max-h-[68vh]">
            <table class="w-full text-left text-[11px] erp-table">
              <thead class="bg-slate-50 sticky top-0 border-b border-slate-200 text-[9.5px] uppercase text-slate-500">
                <tr>
                  <th class="px-2 py-1.5">Design / PO / Outward DC</th>
                  <th class="px-2 py-1.5">Type</th>
                  <th class="px-2 py-1.5">Period</th>
                  <th class="px-2 py-1.5">Dyeing Factory</th>
                  <th class="px-2 py-1.5">Merchandiser / Team</th>
                  <th class="px-2 py-1.5 text-center">Outward Date</th>
                  <th class="px-2 py-1.5 text-center">Next Inward</th>
                  <th class="px-2 py-1.5 text-right">Days Taken</th>
                  <th class="px-2 py-1.5 text-right">Inward Qty</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${rows.map(r => {
                  const typeCls = r.kind === 'yarn'
                    ? 'bg-violet-50 text-violet-800 border border-violet-200'
                    : (r.kind === 'finish' ? 'bg-cyan-50 text-cyan-800 border border-cyan-200' : 'bg-amber-50 text-amber-800 border border-amber-200');
                  const typeLbl = r.kind === 'yarn' ? 'Yarn Dye' : (r.kind === 'finish' ? 'Wash/Fin' : 'Cloth Dye');
                  const dayLbl = `${r.turnDays} ${r.turnDays === 1 ? 'day' : 'days'}`;
                  return `
                  <tr class="hover:bg-slate-50">
                    <td class="px-2 py-1.5 whitespace-nowrap">
                      <a href="/order/${encodeURIComponent(r.designNo)}" class="font-mono font-bold text-indigo-700 hover:underline">${this.esc(r.designNo)}</a>
                      <div class="text-[9.5px] text-slate-500">${this.esc(r.poNo)}${r.outDc && r.outDc !== '-' ? ` • <span class="text-slate-700 font-semibold">${this.esc(r.outDc)}</span>` : ''}</div>
                    </td>
                    <td class="px-2 py-1.5 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold ${typeCls}">${typeLbl}</span></td>
                    <td class="px-2 py-1.5 text-[10px] font-semibold text-slate-600 whitespace-nowrap">${this.esc(r.bucketLabel)}</td>
                    <td class="px-2 py-1.5 max-w-[190px] truncate" title="${this.esc(r.vendorName)}">${this.esc(r.vendorName)}</td>
                    <td class="px-2 py-1.5 whitespace-nowrap"><div class="font-semibold text-slate-800">${this.esc(r.merchandiser)}</div><div class="text-[9.5px] text-slate-400">${this.esc(r.team)}</div></td>
                    <td class="px-2 py-1.5 text-center whitespace-nowrap tabular-nums">${this.esc(r.firstSentDt)}</td>
                    <td class="px-2 py-1.5 text-center whitespace-nowrap tabular-nums font-semibold text-emerald-800">${this.esc(r.firstInwDt)}</td>
                    <td class="px-2 py-1.5 text-right whitespace-nowrap tabular-nums font-black ${this.speedTextCls(r.turnDays)}">${dayLbl}</td>
                    <td class="px-2 py-1.5 text-right whitespace-nowrap tabular-nums">${this.fmtN(r.rcvQty)} ${r.unit}</td>
                  </tr>`;
                }).join('') || '<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">No orders found.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>`;
    } catch (err) {
      body.innerHTML = `<div class="py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  exportCsv() {
    if (!this.data) return;
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const b = this.data.buckets || [];
    const headers = ['Section', 'Rank', 'Name', 'Team/Type', 'Orders', 'AvgDays6Mo', 'TrendDelta',
      ...b.flatMap(x => [`${x.label} Avg Days`, `${x.label} Orders`])];
    const lines = [headers.map(csvEsc).join(',')];
    const push = (sec, list) => list.forEach((r, i) => lines.push([
      sec, i + 1, r.name, sec === 'FACTORY' ? (this.processMode === 'finish' ? 'Wash / Finish' : (r.yarnCount && r.clothCount ? 'Yarn & Cloth' : (r.yarnCount ? 'Yarn Dye' : 'Cloth Dye'))) : r.team,
      r.count, r.avgDays, r.trendDelta ?? '',
      ...r.buckets.flatMap(x => [x.avgDays ?? '', x.count])
    ].map(csvEsc).join(',')));
    push('FACTORY', this.data.vendorBoard || []);
    push('TEAM', this.data.teamBoard || []);
    push('MERCHANDISER', this.data.merchBoard || []);
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dyeing_speed_report_${this.processMode}_${this.data.windowKey}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

window.DyeingSpeed = DyeingSpeed;
