/**
 * Cloth Processing Stock Controller (Dinesh_Weaving_ERP.dbo.Cloth_Process_Stock)
 * STRICTLY READ-ONLY reporting with searchable Party-Wise filter, exact 8-column schema drawer,
 * interactive Chart.js visuals & 4-table movement ledger modal.
 */
const ClothProcessStock = {
  viewMode: 'detail',     // 'detail' | 'party'
  partyName: 'ALL',
  parties: [],
  partyMenuOpen: false,
  partySearch: '',
  columns: [],
  rows: [],
  page: 1,
  totalPages: 1,
  splitChart: null,
  partiesChart: null,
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

  setLoading(flag) {
    const bar = document.getElementById('cps-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  goBack(e) {
    if (e) e.preventDefault();
    window.location.href = '/';
  },

  saveNavState() {
    try {
      sessionStorage.setItem('cps_state', JSON.stringify({
        viewMode: this.viewMode,
        partyName: this.partyName
      }));
    } catch {}
  },

  init() {
    const params = new URLSearchParams(window.location.search);
    const p = params.get('party');
    const v = (params.get('view') || '').toLowerCase();
    if (p) this.partyName = p.trim();
    if (v === 'party') this.viewMode = 'party';

    this.updateViewTabs();
    window.addEventListener('scroll', () => {
      const btn = document.getElementById('cps-scroll-top');
      if (btn) btn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeModal();
        this.closePartyMenu();
      }
    });
    document.addEventListener('click', (e) => {
      const wrap = document.getElementById('cps-party-wrap');
      if (this.partyMenuOpen && wrap && !wrap.contains(e.target)) {
        this.closePartyMenu();
      }
    });

    this.loadReport(1, false);
  },

  toggleSchema() {
    const el = document.getElementById('cps-schema-panel');
    if (el) el.classList.toggle('hidden');
  },

  renderSchema() {
    const grid = document.getElementById('cps-schema-grid');
    if (!grid || !this.columns.length) return;
    grid.innerHTML = this.columns.map(c => `
      <div class="rounded-lg border border-orange-200/80 bg-orange-50/40 px-2.5 py-2">
        <div class="flex items-center justify-between gap-1">
          <span class="font-mono font-black text-slate-900">${c.position}. ${this.esc(c.name)}</span>
          <span class="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-white border border-orange-200 text-orange-800">${this.esc(c.type)}</span>
        </div>
        <div class="text-[10px] text-slate-600 mt-0.5">${this.esc(c.description || '')} ${c.nullable ? '<span class="text-slate-400">• NULL</span>' : '<span class="text-slate-500 font-semibold">• NOT NULL</span>'}</div>
      </div>`).join('');
  },

  setViewMode(mode) {
    this.viewMode = mode === 'party' ? 'party' : 'detail';
    this.updateViewTabs();
    this.saveNavState();
    this.loadReport(1, false);
  },

  updateViewTabs() {
    document.querySelectorAll('[data-cps-view]').forEach(btn => {
      const act = btn.getAttribute('data-cps-view') === this.viewMode;
      btn.className = act
        ? 'px-3 py-1 rounded-md bg-orange-600 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-3 py-1 rounded-md text-orange-950 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    });
  },

  onSearch(e) {
    if (e) e.preventDefault();
    this.loadReport(1, false);
  },

  clearSearch() {
    document.getElementById('cps-search').value = '';
    this.loadReport(1, false);
  },

  resetFilters() {
    document.getElementById('cps-search').value = '';
    document.getElementById('cps-division').value = 'ALL';
    document.getElementById('cps-balance').value = 'POSITIVE';
    document.getElementById('cps-sort-by').value = 'bal_desc';
    this.partyName = 'ALL';
    this.updatePartyButton();
    if (window.HeaderNav) window.HeaderNav.refreshAll();
    this.setViewMode('detail');
  },

  togglePartyMenu() {
    this.partyMenuOpen = !this.partyMenuOpen;
    const menu = document.getElementById('cps-party-menu');
    const btn = document.getElementById('cps-party-btn');
    if (menu) menu.classList.toggle('hidden', !this.partyMenuOpen);
    if (btn) btn.setAttribute('aria-expanded', String(this.partyMenuOpen));
    if (this.partyMenuOpen) {
      this.partySearch = '';
      const inp = document.getElementById('cps-party-search');
      if (inp) {
        inp.value = '';
        setTimeout(() => inp.focus(), 20);
      }
      this.renderPartyMenu();
    }
  },

  closePartyMenu() {
    this.partyMenuOpen = false;
    const menu = document.getElementById('cps-party-menu');
    const btn = document.getElementById('cps-party-btn');
    if (menu) menu.classList.add('hidden');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  },

  filterPartyMenu(q) {
    this.partySearch = String(q || '').trim().toLowerCase();
    this.renderPartyMenu();
  },

  updatePartyButton() {
    const btn = document.getElementById('cps-party-btn');
    const lbl = document.getElementById('cps-party-label');
    const clr = document.getElementById('cps-party-clear');
    const badge = document.getElementById('cps-party-total-badge');
    const count = this.parties.length;
    if (badge) badge.textContent = `${count.toLocaleString('en-IN')} parties`;
    const isAct = this.partyName && this.partyName !== 'ALL';
    if (lbl) lbl.textContent = isAct ? this.partyName : `All Parties (${count})`;
    if (clr) {
      clr.classList.toggle('hidden', !isAct);
      clr.classList.toggle('inline-flex', isAct);
    }
    if (btn) {
      btn.className = isAct
        ? 'h-8 px-2.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white border border-orange-700 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[270px]'
        : 'h-8 px-2.5 rounded-lg bg-orange-50 hover:bg-orange-100 text-orange-950 border border-orange-200 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[270px]';
    }
    this.renderPartyChip();
  },

  renderPartyChip() {
    const chip = document.getElementById('cps-party-chip');
    if (!chip) return;
    if (!this.partyName || this.partyName === 'ALL') {
      chip.classList.add('hidden');
      chip.innerHTML = '';
      return;
    }
    const info = this.parties.find(p => p.name.toLowerCase() === this.partyName.toLowerCase());
    chip.classList.remove('hidden');
    chip.innerHTML = `
      <span class="font-bold text-slate-500 uppercase text-[9.5px]">Selected Party:</span>
      <span class="px-2 py-0.5 rounded-full bg-orange-600 text-white font-bold inline-flex items-center gap-1">
        ${this.esc(this.partyName)}
        <button type="button" onclick="ClothProcessStock.clearParty()" class="ml-0.5 hover:text-orange-200 cursor-pointer">×</button>
      </span>
      ${info ? `
        <span class="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 font-semibold">Delivered: <b>${this.fmtM(info.delyMtr)}</b></span>
        <span class="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold">Finished Recd: <b>${this.fmtM(info.inwMtr)}</b></span>
        <span class="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 font-semibold">Returned: <b>${this.fmtM(info.rinwMtr)}</b></span>
        <span class="px-2 py-0.5 rounded bg-orange-50 border border-orange-200 text-orange-950 font-semibold">Pending Bal: <b>${this.fmtM(info.balanceMtr)}</b> (${info.posCount}/${info.rowCount} designs)</span>
        <span class="px-2 py-0.5 rounded bg-cyan-50 border border-cyan-200 text-cyan-900 font-semibold">Shin%: <b>${this.fmtNum(info.shrinkPct, 2)}%</b></span>
      ` : ''}
      <button type="button" onclick="ClothProcessStock.clearParty()" class="ml-auto text-orange-700 hover:text-orange-900 font-bold underline cursor-pointer">Show All Parties</button>`;
  },

  renderPartyMenu() {
    const listEl = document.getElementById('cps-party-list');
    if (!listEl) return;
    const tokens = this.partySearch ? this.partySearch.split(/\s+/).filter(Boolean) : [];
    const filtered = tokens.length > 0
      ? this.parties.filter(p => tokens.every(tok => p.name.toLowerCase().includes(tok)))
      : this.parties;

    const allActive = !this.partyName || this.partyName === 'ALL';
    const items = [
      `<button type="button" data-party-val="ALL"
        class="w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${allActive ? 'bg-orange-600 text-white font-bold' : 'hover:bg-orange-50 text-slate-800 font-semibold'}">
        <span>All Parties</span>
        <span class="text-[10px] ${allActive ? 'text-orange-100' : 'text-slate-500'}">${this.parties.length} parties</span>
      </button>`
    ];

    if (filtered.length === 0) {
      items.push(`<div class="px-3 py-4 text-center text-slate-400 text-[11px]">No parties match "${this.esc(this.partySearch)}".</div>`);
    } else {
      for (const p of filtered) {
        const active = !allActive && p.name.toLowerCase() === this.partyName.toLowerCase();
        items.push(`
          <button type="button" data-party-val="${this.esc(p.name)}"
            class="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${active ? 'bg-orange-600 text-white font-bold' : 'hover:bg-orange-50 text-slate-800'}">
            <div class="min-w-0">
              <div class="font-semibold truncate">${this.esc(p.name)}</div>
              <div class="text-[9.5px] ${active ? 'text-orange-100' : 'text-slate-500'} truncate">
                ${p.posCount}/${p.rowCount} designs • Del: ${this.fmtNum(p.delyMtr, 0)}m • Recd: ${this.fmtNum(p.inwMtr, 0)}m
              </div>
            </div>
            <span class="text-[10px] font-bold tabular-nums shrink-0 ${active ? 'text-white' : (p.balanceMtr > 0.5 ? 'text-orange-800' : 'text-slate-400')}">${this.fmtNum(p.balanceMtr, 0)} m</span>
          </button>`);
      }
    }

    listEl.innerHTML = items.join('');
    listEl.querySelectorAll('button[data-party-val]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.selectParty(btn.getAttribute('data-party-val'));
      });
    });
  },

  selectParty(name, switchToDetail = false) {
    this.partyName = (!name || name === 'ALL') ? 'ALL' : String(name);
    this.closePartyMenu();
    this.updatePartyButton();
    this.saveNavState();
    if (switchToDetail && this.viewMode !== 'detail') {
      this.setViewMode('detail');
    } else {
      this.loadReport(1, false);
    }
  },

  clearParty() {
    this.selectParty('ALL', false);
  },

  async loadReport(page = 1, forceRefresh = false) {
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      const qs = new URLSearchParams({
        partyName: this.partyName || 'ALL',
        division: document.getElementById('cps-division').value || 'ALL',
        balanceFilter: document.getElementById('cps-balance').value || 'POSITIVE',
        search: (document.getElementById('cps-search').value || '').trim(),
        sortBy: document.getElementById('cps-sort-by').value || 'bal_desc',
        viewMode: this.viewMode,
        page: String(Math.max(1, page)),
        limit: String(document.getElementById('cps-limit').value || 100)
      });
      if (forceRefresh) qs.set('refresh', '1');

      const res = await fetch(`/api/cloth-process-stock?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load Cloth Processing Stock');

      this.columns = json.columns || [];
      this.parties = json.parties || [];
      this.rows = json.rows || [];
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;

      this.renderSchema();
      this.updatePartyButton();
      this.renderKpis(json);
      this.renderCharts(json);
      this.renderTable();

      const start = json.totalMatched === 0 ? 0 : ((this.page - 1) * json.limit) + 1;
      const end = Math.min(json.totalMatched, this.page * json.limit);
      document.getElementById('cps-page-range').textContent = `Showing ${start.toLocaleString('en-IN')} – ${end.toLocaleString('en-IN')} of ${(json.totalMatched || 0).toLocaleString('en-IN')} rows`;
      document.getElementById('cps-page-ind').textContent = `Page ${this.page} / ${this.totalPages}`;
      document.getElementById('cps-btn-prev').disabled = this.page <= 1;
      document.getElementById('cps-btn-next').disabled = this.page >= this.totalPages;
      document.getElementById('cps-bal-pill').textContent = `Pos Bal: ${this.fmtM(json.summary?.positiveBalMtr)} • Net: ${this.fmtM(json.summary?.netBalMtr)}`;
      document.getElementById('cps-result-meta').textContent = `${(json.totalMatched || 0).toLocaleString('en-IN')} rows • ${json.queryTimeMs || 0}ms`;
      document.getElementById('cps-source-note').textContent = 'Source: Cloth Processing Stock (Read-Only)';
    } catch (err) {
      if (seq !== this._seq) return;
      document.getElementById('cps-tbody').innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(json) {
    const s = json.summary || {};
    const pct = s.totalDelyMtr > 0 ? Math.min(100, ((s.totalInwMtr + s.totalRinwMtr) / (s.totalDelyMtr + s.totalRdlyMtr)) * 100) : 0;
    document.getElementById('kpi-cps-pos-rows').textContent = `${(s.positiveRows || 0).toLocaleString('en-IN')} pending`;
    document.getElementById('kpi-cps-pos-bal').textContent = this.fmtM(s.positiveBalMtr);
    document.getElementById('kpi-cps-net-bal').textContent = `Net: ${this.fmtM(s.netBalMtr)} (Neg: ${this.fmtM(s.negativeBalMtr)})`;
    document.getElementById('kpi-cps-dely').textContent = this.fmtM(s.totalDelyMtr);
    document.getElementById('kpi-cps-rdly').textContent = `Re-Process (Rdly_mtr): ${this.fmtM(s.totalRdlyMtr)}`;
    document.getElementById('kpi-cps-inw').textContent = this.fmtM(s.totalInwMtr);
    document.getElementById('kpi-cps-pct').textContent = `${pct.toFixed(1)}% returned / received`;
    document.getElementById('kpi-cps-rinw').textContent = this.fmtM(s.totalRinwMtr);
    document.getElementById('kpi-cps-neg').textContent = `Neg/Check: ${(s.negativeRows || 0).toLocaleString('en-IN')} rows`;
    document.getElementById('kpi-cps-clr').textContent = `${(s.clearedRows || 0).toLocaleString('en-IN')} cleared`;
    document.getElementById('kpi-cps-parties').textContent = `${(s.uniqueParties || 0).toLocaleString('en-IN')} ${s.uniqueParties === 1 ? 'Party' : 'Parties'}`;
    document.getElementById('kpi-cps-rows').textContent = `${(s.totalRows || 0).toLocaleString('en-IN')} total records`;
    document.getElementById('kpi-cps-scope').textContent = json.partyName ? `Filtered: ${json.partyName}` : 'All Processing Parties';
  },

  renderCharts(json) {
    if (typeof Chart === 'undefined') return;
    const s = json.summary || {};

    const splitCanvas = document.getElementById('chart-cps-split');
    if (splitCanvas) {
      if (this.splitChart) this.splitChart.destroy();
      this.splitChart = new Chart(splitCanvas, {
        type: 'doughnut',
        data: {
          labels: ['Pending Balance', 'Finished Received', 'Process Return'],
          datasets: [{
            data: [s.positiveBalMtr || 0, s.totalInwMtr || 0, s.totalRinwMtr || 0],
            backgroundColor: ['#ea580c', '#059669', '#d97706'],
            borderWidth: 2,
            borderColor: '#ffffff'
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '62%',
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
    }

    const partyCanvas = document.getElementById('chart-cps-parties');
    if (partyCanvas) {
      const list = json.topParties || [];
      if (this.partiesChart) this.partiesChart.destroy();
      this.partiesChart = new Chart(partyCanvas, {
        type: 'bar',
        data: {
          labels: list.map(x => x.name.length > 28 ? `${x.name.slice(0, 28)}…` : x.name),
          datasets: [{
            label: 'Pending Balance (m)',
            data: list.map(x => x.balanceMtr),
            backgroundColor: '#ea580c',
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
              this.selectParty(list[elems[0].index].name, false);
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
                label: ctx => `${Number(ctx.raw || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })} m (${list[ctx.dataIndex]?.posCount || 0} pending designs)`
              }
            }
          }
        }
      });
    }
  },

  statusBadge(bal) {
    if (bal > 0.5) return `<span class="px-1.5 py-0.5 rounded bg-orange-50 text-orange-800 border border-orange-200 text-[9.5px] font-bold">In Process</span>`;
    if (bal < -0.5) return `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[9.5px] font-bold">Check (−)</span>`;
    return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9.5px] font-bold">Cleared</span>`;
  },

  shinBadge(pct) {
    const n = Number(pct) || 0;
    const txt = `${n.toFixed(1)}%`;
    if (n < -0.05) return `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold tabular-nums">${txt}</span>`;
    if (Math.abs(n) <= 0.05) return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold tabular-nums">${txt}</span>`;
    if (n <= 10) return `<span class="px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-800 border border-cyan-200 text-[10px] font-bold tabular-nums">${txt}</span>`;
    if (n < 99.5) return `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-bold tabular-nums">${txt}</span>`;
    return `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-bold tabular-nums">${txt}</span>`;
  },

  renderTable() {
    const thead = document.getElementById('cps-thead');
    const tbody = document.getElementById('cps-tbody');
    const tfoot = document.getElementById('cps-tfoot');
    const mobile = document.getElementById('cps-mobile-cards');

    if (this.viewMode === 'party') {
      thead.innerHTML = `<tr>
        <th class="px-2.5 py-2" style="width:26%">Party / Mill</th>
        <th class="px-2 py-2 text-right" style="width:9%">Pending / Total</th>
        <th class="px-2 py-2 text-right" style="width:12%">Delivered (+)</th>
        <th class="px-2 py-2 text-right" style="width:9%">Re-Process (+)</th>
        <th class="px-2 py-2 text-right" style="width:12%">Finished Recd (−)</th>
        <th class="px-2 py-2 text-right" style="width:9%">Return (−)</th>
        <th class="px-2 py-2 text-right" style="width:14%">Pending Balance (m)</th>
        <th class="px-2 py-2 text-right" style="width:9%">Shin %</th>
      </tr>`;

      if (tfoot) {
        if (!this.rows.length) tfoot.innerHTML = '';
        else {
          const s = this.rows.reduce((a, r) => {
            a.pos += Number(r.posCount) || 0;
            a.cnt += Number(r.rowCount) || 0;
            a.dely += Number(r.delyMtr) || 0;
            a.rdly += Number(r.rdlyMtr) || 0;
            a.inw += Number(r.inwMtr) || 0;
            a.rinw += Number(r.rinwMtr) || 0;
            a.bal += Number(r.balanceMtr > 0.5 ? r.balanceMtr : r.netMtr) || 0;
            return a;
          }, { pos: 0, cnt: 0, dely: 0, rdly: 0, inw: 0, rinw: 0, bal: 0 });
          const shin = s.dely > 0.01 ? (((s.dely - s.inw - s.rinw) / s.dely) * 100) : 0;
          tfoot.innerHTML = `<tr>
            <td class="px-2.5 py-2">TOTAL (${this.rows.length} parties)</td>
            <td class="px-2 py-2 text-right tabular-nums">${s.pos} / ${s.cnt}</td>
            <td class="px-2 py-2 text-right tabular-nums text-indigo-800">${this.fmtNum(s.dely, 1)} m</td>
            <td class="px-2 py-2 text-right tabular-nums">${this.fmtNum(s.rdly, 1)} m</td>
            <td class="px-2 py-2 text-right tabular-nums text-emerald-800">${this.fmtNum(s.inw, 1)} m</td>
            <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(s.rinw, 1)} m</td>
            <td class="px-2 py-2 text-right tabular-nums text-orange-950">${this.fmtNum(s.bal, 1)} m</td>
            <td class="px-2 py-2 text-right tabular-nums">${shin.toFixed(1)}%</td>
          </tr>`;
        }
      }

      tbody.innerHTML = this.rows.map((r, i) => `
        <tr data-party-row="${i}" class="cursor-pointer hover:bg-orange-50/45" title="Click to view design-wise stock for ${this.esc(r.name)}">
          <td class="px-2.5 py-2 font-bold text-slate-900 truncate" title="${this.esc(r.name)}">${this.esc(r.name)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-600">${r.posCount} / ${r.rowCount}</td>
          <td class="px-2 py-2 text-right tabular-nums text-indigo-800 font-semibold">${this.fmtNum(r.delyMtr, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-slate-500">${this.fmtNum(r.rdlyMtr, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-emerald-700 font-semibold">${this.fmtNum(r.inwMtr, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtNum(r.rinwMtr, 1)}</td>
          <td class="px-2 py-2 text-right tabular-nums font-black ${r.balanceMtr > 0.5 ? 'text-orange-900' : (r.netMtr < -0.5 ? 'text-rose-700' : 'text-emerald-700')}">${this.fmtNum(r.balanceMtr > 0.5 ? r.balanceMtr : r.netMtr, 1)} m</td>
          <td class="px-2 py-2 text-right">${this.shinBadge(r.shrinkPct)}</td>
        </tr>`).join('') || `<tr><td colspan="8" class="p-8 text-center text-slate-400">No parties match filters.</td></tr>`;

      tbody.querySelectorAll('tr[data-party-row]').forEach(tr => {
        tr.addEventListener('click', () => {
          const item = this.rows[Number(tr.getAttribute('data-party-row'))];
          if (item) this.selectParty(item.name, true);
        });
      });

      mobile.innerHTML = this.rows.map((r, i) => `
        <div data-party-row="${i}" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-xs text-slate-900 truncate">${this.esc(r.name)}</span>
            <span class="font-black text-xs text-orange-900 shrink-0">${this.fmtM(r.balanceMtr > 0.5 ? r.balanceMtr : r.netMtr)}</span>
          </div>
          <div class="text-[10px] text-slate-500 flex items-center justify-between gap-2">
            <span>${r.posCount}/${r.rowCount} designs • Dely: ${this.fmtNum(r.delyMtr, 0)}m • Inw: ${this.fmtNum(r.inwMtr, 0)}m</span>
            ${this.shinBadge(r.shrinkPct)}
          </div>
        </div>`).join('');
      mobile.querySelectorAll('div[data-party-row]').forEach(el => {
        el.addEventListener('click', () => {
          const item = this.rows[Number(el.getAttribute('data-party-row'))];
          if (item) this.selectParty(item.name, true);
        });
      });
      return;
    }

    thead.innerHTML = `<tr>
      <th class="px-2 py-2" style="width:20%">Party / Mill</th>
      <th class="px-2 py-2" style="width:12%">Design No</th>
      <th class="px-2 py-2" style="width:11%">PO #</th>
      <th class="px-1.5 py-2 text-right" style="width:9%">Delivered (+)</th>
      <th class="px-1.5 py-2 text-right" style="width:7%">Re-Process (+)</th>
      <th class="px-1.5 py-2 text-right" style="width:9%">Finished Recd (−)</th>
      <th class="px-1.5 py-2 text-right" style="width:7%">Return (−)</th>
      <th class="px-2 py-2 text-right" style="width:10%">Balance (m)</th>
      <th class="px-1.5 py-2 text-right" style="width:8%">Shin %</th>
      <th class="px-2 py-2" style="width:7%">Status</th>
    </tr>`;

    if (!this.rows.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-slate-400 text-xs">No Cloth Processing Stock rows match your filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400 text-xs">No matching records.</div>`;
      return;
    }

    if (tfoot) {
      const s = this.rows.reduce((a, r) => {
        a.dely += Number(r.delyMtr) || 0;
        a.rdly += Number(r.rdlyMtr) || 0;
        a.inw += Number(r.inwMtr) || 0;
        a.rinw += Number(r.rinwMtr) || 0;
        a.bal += Number(r.balanceMtr) || 0;
        return a;
      }, { dely: 0, rdly: 0, inw: 0, rinw: 0, bal: 0 });
      const shin = s.dely > 0.01 ? (((s.dely - s.inw - s.rinw) / s.dely) * 100) : 0;
      tfoot.innerHTML = `<tr>
        <td colspan="3" class="px-2 py-2">PAGE TOTAL (${this.rows.length} rows)</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-indigo-800 whitespace-nowrap">${this.fmtNum(s.dely, 1)} m</td>
        <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtNum(s.rdly, 1)} m</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-emerald-800 whitespace-nowrap">${this.fmtNum(s.inw, 1)} m</td>
        <td class="px-1.5 py-2 text-right tabular-nums text-amber-800 whitespace-nowrap">${this.fmtNum(s.rinw, 1)} m</td>
        <td class="px-2 py-2 text-right tabular-nums text-orange-950 whitespace-nowrap">${this.fmtNum(s.bal, 1)} m</td>
        <td class="px-1.5 py-2 text-right tabular-nums">${shin.toFixed(1)}%</td>
        <td></td>
      </tr>`;
    }

    tbody.innerHTML = this.rows.map((r, i) => `
      <tr onclick="ClothProcessStock.openDetail(${i})" class="cursor-pointer hover:bg-orange-50/40">
        <td class="px-2 py-1.5 font-semibold text-slate-900 truncate" title="${this.esc(r.vendorName)}">${this.esc(r.vendorName)}</td>
        <td class="px-2 py-1.5 font-mono font-bold text-indigo-800 truncate" title="${this.esc(r.designNo)}">${this.esc(r.designNo)}</td>
        <td class="px-2 py-1.5 font-mono text-[10px] text-slate-600 truncate" title="${this.esc(r.vorderNo)}">${this.esc(r.vorderNo !== '0' ? r.vorderNo : '—')}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums font-semibold text-indigo-800">${this.fmtNum(r.delyMtr, 1)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums text-slate-500">${this.fmtNum(r.rdlyMtr, 1)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums font-semibold text-emerald-700">${this.fmtNum(r.inwMtr, 1)}</td>
        <td class="px-1.5 py-1.5 text-right tabular-nums text-amber-800">${this.fmtNum(r.rinwMtr, 1)}</td>
        <td class="px-2 py-1.5 text-right tabular-nums font-black ${r.balanceMtr > 0.5 ? 'text-orange-900' : (r.balanceMtr < -0.5 ? 'text-rose-700' : 'text-emerald-700')}">${this.fmtNum(r.balanceMtr, 1)}</td>
        <td class="px-1.5 py-1.5 text-right">${this.shinBadge(r.shrinkPct)}</td>
        <td class="px-2 py-1.5">${this.statusBadge(r.balanceMtr)}</td>
      </tr>`).join('');

    mobile.innerHTML = this.rows.map((r, i) => `
      <div onclick="ClothProcessStock.openDetail(${i})" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="font-bold text-xs text-slate-900 truncate">${this.esc(r.vendorName)}</div>
            <div class="text-[10.5px] font-mono text-indigo-800 font-bold truncate">${this.esc(r.designNo)}${r.vorderNo !== '0' ? ` • ${this.esc(r.vorderNo)}` : ''}</div>
          </div>
          ${this.statusBadge(r.balanceMtr)}
        </div>
        <div class="grid grid-cols-5 gap-1 text-center text-[10px] bg-slate-50 rounded-lg p-1.5">
          <div><div class="text-[8.5px] text-slate-400 font-bold">Dely</div><div class="font-bold text-indigo-800">${this.fmtNum(r.delyMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Inw</div><div class="font-bold text-emerald-700">${this.fmtNum(r.inwMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Ret</div><div class="font-bold text-amber-800">${this.fmtNum(r.rinwMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Bal</div><div class="font-black text-orange-900">${this.fmtNum(r.balanceMtr, 0)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 font-bold">Shin%</div><div class="font-bold text-cyan-800">${this.fmtNum(r.shrinkPct, 1)}%</div></div>
        </div>
      </div>`).join('');
  },

  async openDetail(idx) {
    const r = this.rows[idx];
    if (!r) return;
    const modal = document.getElementById('cps-modal');
    const body = document.getElementById('cps-modal-body');
    document.getElementById('cps-modal-title').textContent = `${r.designNo} • ${r.vendorName}`;
    document.getElementById('cps-modal-sub').textContent = `PO: ${r.vorderNo !== '0' ? r.vorderNo : '—'} • Balance: ${this.fmtM(r.balanceMtr)} • Shin%: ${this.fmtNum(r.shrinkPct, 2)}% ((${this.fmtNum(r.delyMtr, 1)} + ${this.fmtNum(r.rdlyMtr, 1)}) − (${this.fmtNum(r.inwMtr, 1)} + ${this.fmtNum(r.rinwMtr, 1)}))`;
    body.innerHTML = `<div class="py-10 text-center text-slate-400">Loading movement ledger (Read-Only)...</div>`;
    modal.classList.remove('hidden');

    try {
      const qs = new URLSearchParams({ vendorName: r.vendorName, designNo: r.designNo });
      const res = await fetch(`/api/cloth-process-stock/detail?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed to load detail');
      const d = json.data || {};
      const tbl = (title, color, cols, rowsHtml, count) => `
        <div class="rounded-xl border border-${color}-200 overflow-hidden">
          <div class="px-3 py-2 bg-${color}-50 font-extrabold text-${color}-950 flex justify-between"><span>${title}</span><span>${count}</span></div>
          <div class="overflow-x-auto max-h-52"><table class="w-full text-left text-[11px] erp-table">
            <thead><tr>${cols.map(c => `<th class="px-2 py-1.5 ${c.cls || ''}">${c.lbl}</th>`).join('')}</tr></thead>
            <tbody class="divide-y divide-slate-100">${rowsHtml || `<tr><td colspan="${cols.length}" class="p-3 text-center text-slate-400">None</td></tr>`}</tbody>
          </table></div>
        </div>`;

      body.innerHTML =
        tbl('1. Greigh Cloth Delivered (+)', 'indigo',
          [{ lbl: 'Date' }, { lbl: 'DC #' }, { lbl: 'Type' }, { lbl: 'Process' }, { lbl: 'Lot #' }, { lbl: 'Mtr (+)', cls: 'text-right' }],
          (d.deliveries || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1">${this.esc(x.dcType)}</td><td class="px-2 py-1">${this.esc(x.processType)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold text-indigo-800">+${this.fmtNum(x.mtr, 2)}</td></tr>`).join(''),
          `${(d.deliveries || []).length} rows`
        ) +
        tbl('2. Finished Cloth Received (−)', 'emerald',
          [{ lbl: 'Date' }, { lbl: 'Ref #' }, { lbl: 'Inw Type' }, { lbl: 'Lot #' }, { lbl: 'TMtr (−)', cls: 'text-right' }],
          (d.finishedInward || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.refNo)}</td><td class="px-2 py-1">${this.esc(x.inwType)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold text-emerald-700">−${this.fmtNum(x.mtr, 2)}</td></tr>`).join(''),
          `${(d.finishedInward || []).length} rows`
        ) +
        tbl('3. Re-Process Delivered (+)', 'orange',
          [{ lbl: 'Date' }, { lbl: 'DC #' }, { lbl: 'Bale #' }, { lbl: 'Mtr (+)', cls: 'text-right' }],
          (d.reProcessDeliveries || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.dcNo)}</td><td class="px-2 py-1 font-mono">${this.esc(x.baleNo)}</td><td class="px-2 py-1 text-right font-bold text-orange-800">+${this.fmtNum(x.mtr, 2)}</td></tr>`).join(''),
          `${(d.reProcessDeliveries || []).length} rows`
        ) +
        tbl('4. Process Return Inward (−)', 'amber',
          [{ lbl: 'Date' }, { lbl: 'Ref #' }, { lbl: 'Lot #' }, { lbl: 'TMtr (−)', cls: 'text-right' }],
          (d.processReturns || []).map(x => `<tr><td class="px-2 py-1">${this.esc(x.dt)}</td><td class="px-2 py-1 font-mono">${this.esc(x.refNo)}</td><td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td><td class="px-2 py-1 text-right font-bold text-amber-800">−${this.fmtNum(x.mtr, 2)}</td></tr>`).join(''),
          `${(d.processReturns || []).length} rows`
        );
    } catch (err) {
      body.innerHTML = `<div class="p-6 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  closeModal() {
    document.getElementById('cps-modal').classList.add('hidden');
  },

  exportCsv() {
    if (!this.rows.length) return;
    const ce = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [];
    if (this.viewMode === 'party') {
      lines.push(['Vendor_Name', 'PendingDesigns', 'TotalDesigns', 'Dely_Mtr', 'Rdly_mtr', 'Inw_mtr', 'Rinw', 'PosBalanceMtr', 'NetBalanceMtr', 'ShinPct'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.name, r.posCount, r.rowCount, r.delyMtr, r.rdlyMtr, r.inwMtr, r.rinwMtr, r.balanceMtr, r.netMtr, r.shrinkPct].map(ce).join(',')));
    } else {
      lines.push(['Vendor_Name', 'DesignNo', 'yname', 'Vorder_No', 'Dely_Mtr', 'Inw_mtr', 'Rdly_mtr', 'Rinw', 'BalanceMtr', 'ShinPct', 'Status'].map(ce).join(','));
      this.rows.forEach(r => lines.push([r.vendorName, r.designNo, r.yname, r.vorderNo, r.delyMtr, r.inwMtr, r.rdlyMtr, r.rinwMtr, r.balanceMtr, r.shrinkPct, r.status].map(ce).join(',')));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cloth_process_stock_${this.viewMode}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

document.addEventListener('DOMContentLoaded', () => ClothProcessStock.init());
