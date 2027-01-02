const FinishedTransfers = {
  view: 'inward', // 'inward' | 'transfers'
  rows: [],
  summary: {},
  page: 1,
  totalPages: 1,
  dcType: 'ALL',
  salesStatus: 'ALL',
  loaded: false,
  _lastQuery: null,
  _seq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  fmtNum(v, dec = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  },

  fmtMtr(v) {
    const n = Number(v) || 0;
    const dec = n >= 1000 ? 0 : (n % 1 === 0 ? 0 : 1);
    return `${this.fmtNum(n, dec)} m`;
  },

  fmtMoney(v) {
    const n = Number(v) || 0;
    if (n <= 0) return '₹0';
    if (n >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`;
    if (n >= 100000) return `₹${(n / 100000).toFixed(2)} L`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
  },

  setLoading(flag) {
    const bar = document.getElementById('fin-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  init() {
    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('view');
    if (viewParam === 'transfers') {
      this.switchView('transfers');
    } else if (viewParam === 'sales') {
      this.switchView('sales');
      this.prefetchCount();
    } else if (viewParam === 'outward') {
      this.switchView('outward');
      this.prefetchCount();
    } else {
      this.prefetchCount();
    }
  },

  async prefetchCount() {
    try {
      // Reuse the pre-warmed page=1&limit=100 cache entry instead of triggering a cold limit=1 SQL scan
      const res = await fetch('/api/finished/transfers?page=1&limit=100');
      const json = await res.json();
      if (json.success && json.summary) {
        const pill = document.getElementById('fin-trf-count-pill');
        if (pill) pill.textContent = `${this.fmtNum(json.summary.totalRows)}`;
      }
    } catch {}
  },

  switchView(view) {
    this.view = (view === 'transfers' || view === 'outward' || view === 'sales') ? view : 'inward';
    const isInw = this.view === 'inward';
    const isOut = this.view === 'outward';
    const isSal = this.view === 'sales';
    const isTrf = this.view === 'transfers';

    // Carry the current Design No across ALL sub-tabs (Inward | Outward | Sales | Transfers)
    const activeQ = (
      document.getElementById('fin-design-search')?.value ||
      (typeof FinishedSection !== 'undefined' ? FinishedSection.designQuery : '') ||
      ''
    ).trim();
    if (typeof FinishedSection !== 'undefined' && FinishedSection.syncSearchQuery) {
      FinishedSection.syncSearchQuery(activeQ);
    }

    document.getElementById('fin-inward-section')?.classList.toggle('hidden', !isInw);
    document.getElementById('fin-outward-section')?.classList.toggle('hidden', !isOut);
    document.getElementById('fin-sales-section')?.classList.toggle('hidden', !isSal);
    document.getElementById('fin-transfers-section')?.classList.toggle('hidden', !isTrf);
    const expBtn = document.getElementById('fin-trf-export-btn');
    if (expBtn) expBtn.classList.remove('hidden');

    const bInw = document.getElementById('fin-view-inward');
    const bOut = document.getElementById('fin-view-outward');
    const bSal = document.getElementById('fin-view-sales');
    const bTrf = document.getElementById('fin-view-transfers');
    if (bInw) {
      bInw.className = isInw
        ? 'px-2 py-1 rounded-md bg-teal-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2 py-1 rounded-md text-teal-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    }
    if (bOut) {
      bOut.className = isOut
        ? 'px-2 py-1 rounded-md bg-amber-600 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2 py-1 rounded-md text-amber-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    }
    if (bSal) {
      bSal.className = isSal
        ? 'px-2 py-1 rounded-md bg-sky-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2 py-1 rounded-md text-sky-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    }
    if (bTrf) {
      bTrf.className = isTrf
        ? 'px-2 py-1 rounded-md bg-teal-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2 py-1 rounded-md text-teal-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    }

    if (isInw && typeof FinishedSection !== 'undefined' && FinishedSection._lastQuery !== null && FinishedSection._lastQuery !== activeQ) {
      FinishedSection.page = 1;
      FinishedSection.loadData();
    }
    if (isOut && typeof FinishedOutward !== 'undefined' && (!FinishedOutward.loaded || FinishedOutward._lastQuery !== activeQ)) {
      FinishedOutward.loadData(1);
    }
    if (isSal && typeof FinishedSales !== 'undefined' && (!FinishedSales.loaded || FinishedSales._lastQuery !== activeQ)) {
      FinishedSales.loadData(1);
    }
    if (isTrf && (!this.loaded || this._lastQuery !== activeQ)) {
      this.loadData(1);
    }
  },

  setDcType(val) {
    this.dcType = val || 'ALL';
    const sel = document.getElementById('trf-dctype');
    if (sel) sel.value = this.dcType;
    this.loadData(1);
  },

  setSalesStatus(val) {
    this.salesStatus = (this.salesStatus === val && val !== 'ALL') ? 'ALL' : val;
    this.loadData(1);
  },

  onSearch(e) {
    if (e) e.preventDefault();
    if (typeof FinishedSection !== 'undefined' && FinishedSection.onSearchSubmit) {
      return FinishedSection.onSearchSubmit(e);
    }
    return this.loadData(1);
  },

  clearSearch() {
    if (typeof FinishedSection !== 'undefined' && FinishedSection.clearSearch) {
      return FinishedSection.clearSearch();
    }
    return this.loadData(1);
  },

  resetAll() {
    if (typeof FinishedSection !== 'undefined' && FinishedSection.syncSearchQuery) FinishedSection.syncSearchQuery('');
    else { const s = document.getElementById('fin-design-search'); if (s) s.value = ''; }
    document.getElementById('trf-cat').value = 'ALL';
    document.getElementById('trf-dctype').value = 'ALL';
    document.getElementById('trf-sort').value = 'date_desc';
    document.getElementById('trf-from').value = '';
    document.getElementById('trf-to').value = '';
    this.dcType = 'ALL';
    this.salesStatus = 'ALL';
    this.loadData(1);
  },

  async loadData(page = 1, forceRefresh = false) {
    const liveQ = (document.getElementById('fin-design-search')?.value || (typeof FinishedSection !== 'undefined' ? FinishedSection.designQuery : '') || '').trim();
    if (typeof FinishedSection !== 'undefined' && FinishedSection.syncSearchQuery) FinishedSection.syncSearchQuery(liveQ);
    this._lastQuery = liveQ;
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      const qs = new URLSearchParams({
        fromDate: document.getElementById('trf-from').value || '',
        toDate: document.getElementById('trf-to').value || '',
        designQuery: liveQ,
        orderCategory: document.getElementById('trf-cat').value || 'ALL',
        dcType: this.dcType || 'ALL',
        salesStatus: this.salesStatus || 'ALL',
        sortBy: document.getElementById('trf-sort').value || 'date_desc',
        page: String(Math.max(1, page)),
        limit: String(document.getElementById('trf-limit').value || 100)
      });
      if (forceRefresh) qs.set('refresh', '1');

      const res = await fetch(`/api/finished/transfers?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load transfers');

      this.loaded = true;
      this.rows = json.rows || [];
      this.summary = json.summary || {};
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;

      const pill = document.getElementById('fin-trf-count-pill');
      if (pill) pill.textContent = `${this.fmtNum(this.summary.totalRows)}`;

      this.renderKpis(this.summary);
      this.renderSalesPills(this.summary);
      this.renderPagination(json);
      this.renderTable();
    } catch (err) {
      if (seq !== this._seq) return;
      document.getElementById('trf-tbody').innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
      document.getElementById('trf-mobile-cards').innerHTML = `<div class="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-rose-800 text-xs font-semibold">${this.esc(err.message)}</div>`;
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(s) {
    document.getElementById('kpi-trf-all-dcs').textContent = `${this.fmtNum(s.totalDcs)} DCs`;
    document.getElementById('kpi-trf-all-mtr').textContent = this.fmtMtr(s.totalTrfMtr);
    document.getElementById('kpi-trf-all-rows').textContent = `${this.fmtNum(s.totalRows)} rows`;
    document.getElementById('kpi-trf-date-range').textContent = `Design Transfers • ${s.minDate || '-'} → ${s.maxDate || '-'}`;

    const lot = s.lotTransfer || {};
    document.getElementById('kpi-trf-lot-dcs').textContent = `${this.fmtNum(lot.dcs)} DCs`;
    document.getElementById('kpi-trf-lot-mtr').textContent = this.fmtMtr(lot.mtr);
    document.getElementById('kpi-trf-lot-pcs').textContent = `${this.fmtNum(lot.pcs)} pcs`;

    const proc = s.processDelivery || {};
    document.getElementById('kpi-trf-proc-dcs').textContent = `${this.fmtNum(proc.dcs)} DCs`;
    document.getElementById('kpi-trf-proc-mtr').textContent = this.fmtMtr(proc.mtr);
    document.getElementById('kpi-trf-proc-pcs').textContent = `${this.fmtNum(proc.pcs)} pcs`;

    document.getElementById('kpi-trf-sold-rows').textContent = `${this.fmtNum(s.soldRows)} sold`;
    document.getElementById('kpi-trf-sold-mtr').textContent = this.fmtMtr(s.soldDesignTrfMtr);
    document.getElementById('kpi-trf-partial-rows').textContent = `${this.fmtNum(s.partialRows)} partial`;

    document.getElementById('kpi-trf-unsold-rows').textContent = `${this.fmtNum(s.unsoldRows)} rows`;
    document.getElementById('kpi-trf-unsold-mtr').textContent = this.fmtMtr(s.unsoldDesignTrfMtr);
    document.getElementById('kpi-trf-targets').textContent = `${this.fmtNum(s.uniqueToDesigns)} designs`;
  },

  renderSalesPills(s) {
    const defs = [
      ['ALL', 'All Transfers', s.totalRows || 0, 'bg-slate-900 text-white', 'bg-slate-100 text-slate-700 hover:bg-slate-200'],
      ['SOLD', 'Sold', s.soldRows || 0, 'bg-emerald-700 text-white', 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'],
      ['PARTIAL', 'Partial Sale', s.partialRows || 0, 'bg-sky-700 text-white', 'bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100'],
      ['UNSOLD', 'Unsold', s.unsoldRows || 0, 'bg-rose-700 text-white', 'bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100']
    ];
    document.getElementById('trf-sales-pills').innerHTML = defs.map(([k, label, cnt, act, idle]) => `
      <button type="button" onclick="FinishedTransfers.setSalesStatus('${k}')"
        class="px-2.5 py-0.5 rounded-md font-bold cursor-pointer transition-colors ${this.salesStatus === k ? act : idle}">
        ${label} (${this.fmtNum(cnt)})
      </button>`).join('');
  },

  renderPagination(json) {
    const total = Number(json.totalMatched) || 0;
    const lim = Number(json.limit) || 100;
    const start = total === 0 ? 0 : ((this.page - 1) * lim) + 1;
    const end = Math.min(total, this.page * lim);
    document.getElementById('trf-page-range').textContent = `Showing ${this.fmtNum(start)} – ${this.fmtNum(end)} of ${this.fmtNum(total)} rows`;
    document.getElementById('trf-page-ind').textContent = `Page ${this.page} / ${this.totalPages}`;
    document.getElementById('trf-btn-prev').disabled = this.page <= 1;
    document.getElementById('trf-btn-next').disabled = this.page >= this.totalPages;
    document.getElementById('trf-filtered-mtr').textContent = `Total: ${this.fmtMtr(json.filteredTotalMtr)}`;
    document.getElementById('trf-result-meta').textContent = `${this.fmtNum(total)} rows • ${json.queryTimeMs || 0}ms`;
  },

  saleBadge(status, label) {
    if (status === 'SOLD') return `<span class="px-2 py-0.5 rounded-full badge-early text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
    if (status === 'PARTIAL') return `<span class="px-2 py-0.5 rounded-full badge-ontime text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
    return `<span class="px-2 py-0.5 rounded-full badge-delayed text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
  },

  typeBadge(dcType) {
    if (dcType === 'LOT Transfer') return `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[9.5px] font-extrabold whitespace-nowrap">${this.esc(dcType)}</span>`;
    if (dcType === 'Process Delivery') return `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[9.5px] font-extrabold whitespace-nowrap">${this.esc(dcType)}</span>`;
    return `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[9.5px] font-bold whitespace-nowrap">${this.esc(dcType)}</span>`;
  },

  fmtLotsShort(lotStr) {
    const parts = String(lotStr || '').split(',').map(s => s.trim()).filter(Boolean);
    if (parts.length <= 2) return parts.join(', ') || '-';
    return `${parts.slice(0, 2).join(', ')} +${parts.length - 2}`;
  },

  renderBalanceCell(r) {
    if (r.hasExactTrace) {
      const balPcs = Number(r.balancePcs) || 0;
      const balMtr = Number(r.balanceMtr) || 0;
      const unrecv = Number(r.unreceivedPcs) || 0;
      if (balPcs <= 0 && unrecv <= 0) {
        return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9.5px] font-bold">0 (Nil)</span>`;
      }
      const parts = [];
      if (r.notPackedPcs > 0) parts.push(`${r.notPackedPcs} unpk`);
      if (r.notBilledPcs > 0) parts.push(`${r.notBilledPcs} unbill`);
      if (unrecv > 0) parts.push(`${unrecv} no inw`);
      const mainPcs = balPcs + unrecv;
      const mainMtr = balMtr + (unrecv > 0 ? (Number(r.unreceivedMtr) || 0) : 0);
      const fullTip = [
        r.notPackedPcs > 0 ? `${r.notPackedPcs} pcs (${this.fmtNum(r.notPackedMtr, 2)} m) not packed yet` : '',
        r.notBilledPcs > 0 ? `${r.notBilledPcs} pcs (${this.fmtNum(r.notBilledMtr, 2)} m) packed, not billed yet` : '',
        unrecv > 0 ? `${unrecv} pcs (${this.fmtNum(r.unreceivedMtr, 2)} m) no inward yet` : ''
      ].filter(Boolean).join(' • ');
      return `<div class="font-black text-rose-700 tabular-nums text-[10.5px] leading-tight" title="${this.esc(fullTip)}">${this.fmtNum(mainMtr, 2)} m</div>
              <div class="text-[9px] font-bold text-rose-600 leading-tight mt-0.5 truncate" title="${this.esc(fullTip)}">${mainPcs}p • ${parts.join(', ')}</div>`;
    }
    if (r.balancePcs !== null && r.balancePcs !== undefined && Number(r.balanceMtr) > 0) {
      return `<div class="font-black text-rose-700 tabular-nums text-[10.5px] leading-tight">${this.fmtNum(r.balanceMtr, 2)} m</div>
              <div class="text-[9px] font-semibold text-rose-500 leading-tight mt-0.5">${r.balancePcs}p • Not yet</div>`;
    }
    return `<span class="text-slate-300">—</span>`;
  },

  renderTable() {
    const tbody = document.getElementById('trf-tbody');
    const tfoot = document.getElementById('trf-tfoot');
    const mobile = document.getElementById('trf-mobile-cards');
    if (this.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-10 text-center text-slate-400 text-xs">No design-to-design transfers match your filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">No design-to-design transfers match your filters.</div>`;
      return;
    }

    if (tfoot) {
      const s = this.rows.reduce((a, r) => {
        a.trfMtr += Number(r.trfMtr) || 0;
        a.pcs += Number(r.pcs) || 0;
        a.inwMtr += Number(r.inwMtr) || 0;
        a.invMtr += Number(r.exactInvoices ? r.exactInvTotalMtr : r.soldMtr) || 0;
        a.balMtr += r.hasExactTrace
          ? ((Number(r.balanceMtr) || 0) + (Number(r.unreceivedMtr) || 0))
          : (Number(r.balanceMtr) || 0);
        return a;
      }, { trfMtr: 0, pcs: 0, inwMtr: 0, invMtr: 0, balMtr: 0 });
      tfoot.innerHTML = `
        <tr>
          <td colspan="3" class="px-2 py-2 text-teal-950">PAGE TOTAL (${this.rows.length} transfers)</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap"><div>${this.fmtMtr(s.trfMtr)}</div><div class="text-[9px] text-teal-800">${this.fmtNum(s.pcs)} pcs</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${s.inwMtr > 0 ? this.fmtMtr(s.inwMtr) : '—'}</td>
          <td></td>
          <td class="px-1.5 py-2 text-right tabular-nums text-emerald-800 whitespace-nowrap">${this.fmtNum(s.invMtr, 2)} m</td>
          <td class="px-2 py-2 text-right tabular-nums text-rose-800 whitespace-nowrap">${this.fmtNum(s.balMtr, 2)} m</td>
          <td></td>
        </tr>`;
    }

    tbody.innerHTML = this.rows.map((r, i) => {
      const invList = String(r.exactInvoices || '').split(',').map(s => s.trim()).filter(Boolean);
      const invBadges = invList.length > 0
        ? `<div class="flex flex-wrap justify-end gap-0.5">${invList.slice(0, 2).map(iv => `<span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-mono text-[9.5px] font-black leading-none">${this.esc(iv)}</span>`).join('')}${invList.length > 2 ? `<span class="px-1 py-0.5 rounded bg-emerald-100 text-emerald-900 font-bold text-[9px] leading-none" title="${this.esc(r.exactInvoices)}">+${invList.length - 2}</span>` : ''}</div>`
        : '';
      const rowTip = [r.remarks, r.userName ? `User: ${r.userName}` : ''].filter(Boolean).join(' • ');
      const buyerTxt = r.exactInvoices ? (r.exactBuyerName || r.buyerName) : (r.soldMtr > 0 ? r.buyerName : '');
      const saleDtTxt = r.exactInvoices ? r.exactInvDate : (r.soldMtr > 0 ? r.lastSaleDate : '');

      return `
      <tr onclick="FinishedTransfers.openDetail(${i})" class="cursor-pointer hover:bg-teal-50/40" title="${this.esc(rowTip)}">
        <td class="px-2 py-1.5 align-top">
          <div class="font-mono font-bold text-[10.5px] text-slate-900 leading-tight truncate" title="${this.esc(r.dcNoFull)}">${this.esc(r.dcNoFull)}</div>
          <div class="text-[9.5px] text-slate-500 mt-0.5 leading-tight">${this.esc(r.trfDate)}</div>
          <div class="mt-0.5">${this.typeBadge(r.dcType)}</div>
        </td>
        <td class="px-2 py-1.5 align-top">
          <div class="flex flex-wrap items-center gap-1 font-bold leading-tight">
            <span class="px-1 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[9.5px]">${this.esc(r.fromDesign)}</span>
            <span class="text-teal-700 font-black text-[10px]">→</span>
            <span class="px-1 py-0.5 rounded bg-teal-50 text-teal-900 border border-teal-200 font-mono text-[9.5px]">${this.esc(r.toDesign)}</span>
          </div>
          <div class="text-[9.5px] font-mono text-slate-600 mt-0.5 truncate" title="Source Lots: ${this.esc(r.lotNo)}">Lot: ${this.esc(this.fmtLotsShort(r.lotNo))}</div>
          ${r.processType && r.processType !== '-' ? `<div class="text-[9px] text-slate-400 truncate" title="${this.esc(r.processType)}">${this.esc(r.processType)}</div>` : ''}
        </td>
        <td class="px-2 py-1.5 align-top">
          <div class="font-semibold text-[10px] text-slate-800 leading-tight line-clamp-2 break-words" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div>
          ${r.vOrder && r.vOrder !== '-' ? `<div class="text-[9px] text-slate-400 font-mono truncate">${this.esc(r.vOrder)}</div>` : ''}
        </td>
        <td class="px-1.5 py-1.5 align-top text-right tabular-nums">
          <div class="font-black text-[10.5px] text-teal-900 leading-tight">${this.fmtMtr(r.trfMtr)}</div>
          <div class="text-[9.5px] text-slate-500 font-semibold leading-tight mt-0.5">${this.fmtNum(r.pcs)} pcs</div>
        </td>
        <td class="px-1.5 py-1.5 align-top text-right tabular-nums text-slate-700">
          ${r.inwMtr > 0 ? `<div class="text-[10px] font-semibold leading-tight">${this.fmtMtr(r.inwMtr)}</div><div class="text-[9px] text-slate-400 leading-tight mt-0.5">${r.inwCount} inw</div>` : '<span class="text-slate-300">—</span>'}
        </td>
        <td class="px-2 py-1.5 align-top text-right tabular-nums">
          ${r.exactInvoices
            ? `${invBadges}
               <div class="text-[9px] text-emerald-800 font-bold mt-0.5 truncate" title="${this.esc(`Lot ${r.newLots} • ${this.fmtMtr(r.exactInvMtr)} (${r.exactInvPcs} pcs)`)}">${r.newLots ? `${this.esc(this.fmtLotsShort(r.newLots))} • ` : ''}${this.fmtMtr(r.exactInvMtr)} (${r.exactInvPcs}p)</div>
               ${(r.exactBales || []).length ? `<div class="text-[8.5px] font-mono text-indigo-800 font-semibold truncate" title="${this.esc(r.exactBales.map(b => `${b.baleNo} (${this.fmtNum(b.totalMtr, 1)}m)`).join(', '))}">${r.exactBales.slice(0, 1).map(b => `Bale ${this.esc(b.baleNo.split('/').pop())} (${this.fmtNum(b.totalMtr, 1)}m)`).join('')}${r.exactBales.length > 1 ? ` +${r.exactBales.length - 1}` : ''}</div>` : ''}`
            : (r.newLots && r.exactPackedMtr > 0
              ? `<div class="text-[9.5px] font-bold text-amber-800 leading-tight">Packed (${this.fmtMtr(r.exactPackedMtr)})</div><div class="text-[9px] text-slate-500 truncate">${this.esc(this.fmtLotsShort(r.newLots))} • Not billed</div>`
              : (r.newLots
                ? `<div class="text-[9.5px] font-bold text-slate-600 leading-tight truncate">${this.esc(this.fmtLotsShort(r.newLots))}</div><div class="text-[9px] text-rose-500 font-semibold">Not packed yet</div>`
                : (r.soldMtr > 0
                  ? `<div class="text-[9.5px] font-bold text-slate-600">${r.invCount} inv (design)</div>`
                  : `<span class="text-rose-400 font-semibold">—</span>`)))}
        </td>
        <td class="px-1.5 py-1.5 align-top text-right tabular-nums">
          ${r.exactInvoices
            ? `<div class="font-black text-[10.5px] text-emerald-800 leading-tight">${this.fmtNum(r.exactInvTotalMtr, 2)}</div>
               <div class="text-[8.5px] text-slate-500 leading-tight mt-0.5">inv mtr</div>`
            : (r.soldMtr > 0
              ? `<div class="font-black text-[10.5px] text-emerald-800 leading-tight">${this.fmtNum(r.soldMtr, 2)}</div>
                 <div class="text-[8.5px] text-slate-400 leading-tight mt-0.5">design</div>`
              : `<span class="text-rose-400 font-semibold text-[10px]">0.00</span>`)}
        </td>
        <td class="px-2 py-1.5 align-top text-right tabular-nums">${this.renderBalanceCell(r)}</td>
        <td class="px-2 py-1.5 align-top">
          <div>${this.saleBadge(r.saleStatus, r.saleLabel)}</div>
          ${buyerTxt ? `<div class="text-[9px] font-semibold text-slate-700 truncate mt-0.5" title="${this.esc(buyerTxt)}">${this.esc(buyerTxt)}</div>` : ''}
          ${saleDtTxt ? `<div class="text-[8.5px] text-emerald-700 font-bold leading-tight">${this.esc(saleDtTxt)}</div>` : ''}
        </td>
      </tr>`;
    }).join('');

    mobile.innerHTML = this.rows.map((r, i) => `
      <div onclick="FinishedTransfers.openDetail(${i})"
        class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2 cursor-pointer">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="font-mono font-bold text-xs text-slate-900">${this.esc(r.dcNoFull)} • ${this.esc(r.trfDate)}</div>
            <div class="mt-0.5 flex items-center gap-1 flex-wrap">${this.typeBadge(r.dcType)} <span class="text-[10px] text-slate-500 font-mono">Lot: ${this.esc(r.lotNo)}</span></div>
          </div>
          ${this.saleBadge(r.saleStatus, r.saleLabel)}
        </div>
        <div class="flex items-center gap-1.5 flex-wrap font-mono text-[11px] font-bold">
          <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">${this.esc(r.fromDesign)}</span>
          <span class="text-teal-700">→</span>
          <span class="px-1.5 py-0.5 rounded bg-teal-50 text-teal-900 border border-teal-200">${this.esc(r.toDesign)}</span>
        </div>
        <div class="grid grid-cols-4 gap-1 text-center text-[10px] bg-slate-50 rounded-lg p-1.5">
          <div><div class="text-[8.5px] text-slate-400 uppercase font-bold">Trf Mtr</div><div class="font-black text-teal-900">${this.fmtMtr(r.trfMtr)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 uppercase font-bold">Inward</div><div class="font-bold text-slate-700">${this.fmtMtr(r.inwMtr)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 uppercase font-bold">Inv Mtr</div><div class="font-black ${r.exactInvoices || r.soldMtr > 0 ? 'text-emerald-800' : 'text-rose-600'}">${this.fmtNum(r.exactInvoices ? r.exactInvTotalMtr : r.soldMtr, 2)}</div></div>
          <div><div class="text-[8.5px] text-slate-400 uppercase font-bold">Balance</div><div class="font-black ${r.hasExactTrace && (r.balancePcs > 0 || r.unreceivedPcs > 0) ? 'text-rose-700' : 'text-emerald-700'}">${r.hasExactTrace ? `${this.fmtNum((Number(r.balanceMtr) || 0) + (Number(r.unreceivedMtr) || 0), 1)}m (${(Number(r.balancePcs) || 0) + (Number(r.unreceivedPcs) || 0)}p)` : (r.balanceMtr ? `${this.fmtNum(r.balanceMtr, 1)}m` : '—')}</div></div>
        </div>
        ${r.exactInvoices
          ? `<div class="px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-[10.5px] text-emerald-900 font-bold flex items-center justify-between gap-2">
               <span class="font-mono">INV: ${this.esc(r.exactInvoices)}</span>
               <span>${this.esc(r.exactInvDate)}</span>
             </div>`
          : (r.soldMtr > 0 ? `<div class="text-[10px] text-slate-600 font-semibold truncate">${this.esc(r.buyerName)} • ${this.esc(r.lastSaleDate)} (design)</div>` : '')}
      </div>`).join('');
  },

  async openDetail(idx) {
    const r = this.rows[idx];
    if (!r) return;
    const modal = document.getElementById('fin-detail-modal');
    const body = document.getElementById('fin-modal-body');
    document.getElementById('fin-modal-title').textContent = `${r.dcNoFull}: ${r.fromDesign} → ${r.toDesign}`;
    document.getElementById('fin-modal-sub').textContent = `${r.dcType} • ${r.trfDate} • ${this.fmtMtr(r.trfMtr)}`;
    document.getElementById('fin-modal-journey-link').href = `/order/${encodeURIComponent(r.toDesign)}`;
    body.innerHTML = `<div class="py-10 text-center text-slate-400">Loading transfer pieces, inward &amp; sales invoices (Read-Only)...</div>`;
    modal.classList.remove('hidden');

    try {
      const qs = new URLSearchParams({ dcNoFull: r.dcNoFull, fromDesign: r.fromDesign, toDesign: r.toDesign });
      const res = await fetch(`/api/finished/transfer-detail?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed to load detail');
      const d = json.data;

      const totalPiecesMtr = d.pieces.reduce((s, p) => s + (Number(p.mtr) || 0), 0);
      const totalSoldMtr = d.sales.reduce((s, x) => s + (Number(x.mtr) || 0), 0);
      const exactInvs = d.exactInvoices || [];
      const exactMatchedMtr = exactInvs.reduce((s, e) => s + (Number(e.matchedMtr) || 0), 0);
      const exactMatchedPcs = exactInvs.reduce((s, e) => s + (Number(e.matchedPcs) || 0), 0);
      const exactInvNums = new Set(exactInvs.map(e => e.invNoFull));
      const pieceTrace = d.pieceTrace || [];
      const baleDetails = d.baleDetails || [];
      const bal = d.balanceSummary || { balancePcs: 0, balanceMtr: 0, notPackedPcs: 0, notPackedMtr: 0, notBilledPcs: 0, notBilledMtr: 0 };
      const balBannerText = bal.balancePcs > 0
        ? `Balance (Not Yet): ${bal.balancePcs} pcs • ${this.fmtNum(bal.balanceMtr, 2)} m` +
          (bal.notPackedPcs && bal.notBilledPcs ? ` (${bal.notPackedPcs} not packed, ${bal.notBilledPcs} not billed)` : (bal.notPackedPcs ? ` (Not packed yet)` : ` (Not billed yet)`))
        : 'Balance: 0 (All billed)';

      const baleCompositionHtml = baleDetails.length > 0
        ? `
          <div class="border-t border-emerald-200 bg-indigo-50/40 p-2.5 space-y-2">
            <div class="text-[11px] font-extrabold text-indigo-950 uppercase tracking-wide">Bale Composition (Which Bale &amp; Total Mtr Each Transferred Piece Went Into)</div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
              ${baleDetails.map(b => `
                <div class="rounded-lg border border-indigo-200 bg-white overflow-hidden">
                  <div class="px-2.5 py-1.5 bg-indigo-50 flex items-center justify-between gap-2 text-[11px]">
                    <span class="font-mono font-black text-indigo-950">${this.esc(b.baleNo)}</span>
                    <span class="font-extrabold text-emerald-800 tabular-nums">Bale Total: ${this.fmtNum(b.baleTotalMtr, 2)} m (${b.baleTotalPcs} pcs)</span>
                  </div>
                  <div class="p-2 flex flex-wrap gap-1 text-[10px]">
                    ${b.pieces.map(pc => `
                      <span class="px-1.5 py-0.5 rounded border font-mono ${pc.isFromThisTransfer ? 'bg-emerald-100 border-emerald-400 text-emerald-950 font-black' : 'bg-slate-50 border-slate-200 text-slate-600'}"
                        title="${pc.isFromThisTransfer ? 'From this transfer DC' : 'Other piece combined in same bale'}">
                        ${this.esc(pc.pcNo)}: ${this.fmtNum(pc.pcMtr, 2)}m${pc.isFromThisTransfer ? ' ★' : ''}
                      </span>`).join('')}
                  </div>
                </div>`).join('')}
            </div>
          </div>`
        : '';

      const exactInvSummary = exactInvs.length > 0
        ? `
        <div class="rounded-xl border-2 border-emerald-500 bg-emerald-50/60 overflow-hidden shadow-sm">
          <div class="px-3 py-2 bg-emerald-600 text-white font-black flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>✓ EXACT SALES INVOICE FOR THESE ${d.pieces.length} PCS (${this.fmtMtr(totalPiecesMtr)})</span>
            <div class="flex items-center gap-2 flex-wrap">
              <span>Matched: ${exactMatchedPcs} pcs • ${this.fmtMtr(exactMatchedMtr)}</span>
              <span class="px-2 py-0.5 rounded-full text-[10.5px] font-extrabold ${bal.balancePcs > 0 ? 'bg-rose-600 text-white' : 'bg-emerald-800/70 text-emerald-100'}">${this.esc(balBannerText)}</span>
            </div>
          </div>
          <div class="p-3 space-y-2">
            ${exactInvs.map(inv => `
              <div class="rounded-lg bg-white border border-emerald-200 p-2.5 flex flex-wrap items-center justify-between gap-2">
                <div class="space-y-0.5 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="px-2 py-0.5 rounded bg-emerald-700 text-white font-mono text-sm font-black">${this.esc(inv.invNoFull)}</span>
                    <span class="text-xs font-bold text-slate-800">${this.esc(inv.invDate)}</span>
                    <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">${this.esc(inv.invMode)}</span>
                    ${inv.graNo ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">GRA #${inv.graNo}</span>` : ''}
                  </div>
                  <div class="text-xs font-extrabold text-slate-900">${this.esc(inv.buyerName)}</div>
                  <div class="text-[10.5px] text-slate-600">
                    New Lot: <span class="font-mono font-bold text-teal-800">${this.esc(inv.newLots.join(', '))}</span>
                    ${inv.bales.length ? ` • Bales: <span class="font-mono font-bold text-slate-800">${this.esc(inv.bales.join(', '))}</span>` : ''}
                    ${inv.truckNo ? ` • Truck: <span class="font-mono">${this.esc(inv.truckNo)}</span>` : ''}
                  </div>
                </div>
                <div class="text-right shrink-0">
                  <div class="text-sm font-black text-emerald-800 tabular-nums">${inv.matchedPcs} pcs • ${this.fmtMtr(inv.matchedMtr)}</div>
                  <div class="text-[10px] text-slate-500 tabular-nums">Rate: ₹${this.fmtNum(inv.rate, 2)} • Inv Total: ${this.fmtMtr(inv.invTotalMtr)} (${this.fmtMoney(inv.invNetAmt)})</div>
                </div>
              </div>`).join('')}
          </div>
          ${baleCompositionHtml}
          ${pieceTrace.length > 0 ? `
          <div class="border-t border-emerald-200 bg-white overflow-x-auto">
            <table class="w-full text-left text-[11px] erp-table">
              <thead><tr>
                <th class="px-2 py-1.5">Original Piece (From ${this.esc(r.fromDesign)})</th>
                <th class="px-2 py-1.5 text-right">Mtr</th>
                <th class="px-2 py-1.5">→ New Lot / Piece</th>
                <th class="px-2 py-1.5">Bale # (Bale Total Mtr)</th>
                <th class="px-2 py-1.5">GRA #</th>
                <th class="px-2 py-1.5">Exact Invoice #</th>
                <th class="px-2 py-1.5">Sale Date &amp; Buyer</th>
              </tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${pieceTrace.map(pt => `<tr>
                  <td class="px-2 py-1.5 font-mono font-bold text-slate-800">${this.esc(pt.oldPcNo)}</td>
                  <td class="px-2 py-1.5 text-right font-bold tabular-nums">${this.fmtNum(pt.mtr, 2)}</td>
                  <td class="px-2 py-1.5 font-mono font-semibold text-teal-800">${pt.newPcNo ? `${this.esc(pt.newPcNo)}` : '<span class="text-slate-400">—</span>'}</td>
                  <td class="px-2 py-1.5 font-mono">${pt.baleNo ? `<b>${this.esc(pt.baleNo)}</b> <span class="text-[10px] text-indigo-700 font-bold">(${this.fmtNum(pt.baleTotalMtr, 2)}m • ${pt.baleTotalPcs}p)</span>` : '<span class="text-rose-500 font-semibold">Not packed yet</span>'}</td>
                  <td class="px-2 py-1.5 font-mono">${pt.graNo ? `#${pt.graNo}` : '—'}</td>
                  <td class="px-2 py-1.5">${pt.invNoFull ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300 font-mono font-black">${this.esc(pt.invNoFull)}</span>` : '<span class="text-rose-600 font-semibold">Not billed yet</span>'}</td>
                  <td class="px-2 py-1.5">${pt.invDate ? `${this.esc(pt.invDate)} • ${this.esc(pt.buyerName)}` : '—'}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>` : ''}
        </div>`
        : (pieceTrace.some(pt => pt.newPcNo) ? `
        <div class="rounded-xl border border-amber-300 bg-amber-50/70 overflow-hidden">
          <div class="px-3 py-2 bg-amber-100 text-amber-950 font-extrabold text-xs">
            Transferred Piece Tracked (${pieceTrace.filter(p => p.newPcNo).map(p => p.newPcNo).join(', ')}) — Not Packed / Billed Into Any Sales Invoice Yet
          </div>
          <div class="overflow-x-auto bg-white"><table class="w-full text-left text-[11px] erp-table">
            <thead><tr>
              <th class="px-2 py-1.5">Original Piece</th><th class="px-2 py-1.5 text-right">Mtr</th>
              <th class="px-2 py-1.5">→ New Lot / Piece</th><th class="px-2 py-1.5">Bale # (Total Mtr)</th><th class="px-2 py-1.5">Invoice Status</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${pieceTrace.map(pt => `<tr>
                <td class="px-2 py-1.5 font-mono font-bold">${this.esc(pt.oldPcNo)}</td>
                <td class="px-2 py-1.5 text-right font-bold tabular-nums">${this.fmtNum(pt.mtr, 2)}</td>
                <td class="px-2 py-1.5 font-mono font-semibold text-teal-800">${this.esc(pt.newPcNo || '—')}</td>
                <td class="px-2 py-1.5 font-mono">${pt.baleNo ? `<b>${this.esc(pt.baleNo)}</b> (${this.fmtNum(pt.baleTotalMtr, 2)}m • ${pt.baleTotalPcs}p)` : '<span class="text-rose-600 font-semibold">Not packed yet</span>'}</td>
                <td class="px-2 py-1.5 text-rose-700 font-bold">Not billed yet</td>
              </tr>`).join('')}
            </tbody>
          </table></div>
        </div>` : '');

      const bannerDest = exactInvs.length > 0
        ? `INV: ${exactInvs.map(e => e.invNoFull).join(', ')} (${exactMatchedPcs} pcs • ${this.fmtMtr(exactMatchedMtr)})`
        : (totalSoldMtr > 0 ? `DESIGN SALES ${this.fmtMtr(totalSoldMtr)} (${d.sales.length} inv)` : 'UNSOLD YET');

      const otherSales = d.sales.filter(s => !exactInvNums.has(s.invNoFull));
      const allSalesTable = `
        <div class="rounded-xl border ${exactInvs.length > 0 ? 'border-slate-200' : 'border-emerald-200'} overflow-hidden">
          <div class="px-3 py-2 ${exactInvs.length > 0 ? 'bg-slate-100 text-slate-800' : 'bg-emerald-50 text-emerald-950'} font-extrabold flex items-center justify-between">
            <span>${exactInvs.length > 0 ? `Other Sales Invoices for ${this.esc(r.toDesign)}` : `Sales Invoices for ${this.esc(r.toDesign)} (Domestic + Export)`}</span>
            <span>${exactInvs.length > 0 ? `${otherSales.length} more` : `${d.sales.length} invoices • ${this.fmtMtr(totalSoldMtr)}`}</span>
          </div>
          <div class="overflow-x-auto max-h-56"><table class="w-full text-left text-[11px] erp-table">
            <thead><tr>
              <th class="px-2 py-1.5">Invoice #</th><th class="px-2 py-1.5">Date</th><th class="px-2 py-1.5">Mode</th>
              <th class="px-2 py-1.5">Buyer</th><th class="px-2 py-1.5 text-right">Bales</th><th class="px-2 py-1.5 text-right">Mtr</th>
              <th class="px-2 py-1.5 text-right">Rate</th><th class="px-2 py-1.5 text-right">Net Amt</th><th class="px-2 py-1.5">Truck</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${(exactInvs.length > 0 ? otherSales : d.sales).map(s => `<tr>
                <td class="px-2 py-1.5 font-mono font-bold">${this.esc(s.invNoFull)}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${this.esc(s.invDate)}</td>
                <td class="px-2 py-1.5">${this.esc(s.invMode)}</td>
                <td class="px-2 py-1.5 font-semibold">${this.esc(s.buyerName)}</td>
                <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtNum(s.bales)}</td>
                <td class="px-2 py-1.5 text-right font-black text-emerald-800 tabular-nums">${this.fmtNum(s.mtr, 2)}</td>
                <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtNum(s.rate, 2)}</td>
                <td class="px-2 py-1.5 text-right font-bold tabular-nums">${this.fmtMoney(s.netAmt)}</td>
                <td class="px-2 py-1.5 font-mono text-[10px]">${this.esc(s.truckNo || '-')}</td>
              </tr>`).join('') || '<tr><td colspan="9" class="p-4 text-center text-slate-400">No sales invoices found.</td></tr>'}
            </tbody>
          </table></div>
        </div>`;

      body.innerHTML = `
        <div class="rounded-xl border border-teal-200 bg-gradient-to-r from-slate-50 via-teal-50/70 to-emerald-50/70 p-3 flex flex-wrap items-center justify-center gap-2 text-xs font-bold">
          <span class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-mono">${this.esc(r.fromDesign)}</span>
          <span class="text-teal-700 font-black">→ ${this.esc(r.dcNoFull)} (${this.fmtMtr(totalPiecesMtr)}) →</span>
          <span class="px-2.5 py-1 rounded-lg bg-teal-700 text-white font-mono">${this.esc(r.toDesign)}</span>
          <span class="text-emerald-700 font-black">→</span>
          <span class="px-2.5 py-1 rounded-lg ${exactInvs.length > 0 || totalSoldMtr > 0 ? 'bg-emerald-600 text-white' : 'bg-rose-100 text-rose-800 border border-rose-200'} font-mono">
            ${this.esc(bannerDest)}
          </span>
        </div>

        ${exactInvSummary}

        ${exactInvs.length > 0 ? (otherSales.length > 0 ? `<details class="rounded-xl"><summary class="cursor-pointer text-[11px] font-bold text-slate-600 hover:text-teal-800 px-1 py-1">Show all other invoices for ${this.esc(r.toDesign)} (${otherSales.length} more • design total ${this.fmtMtr(totalSoldMtr)})</summary><div class="mt-2">${allSalesTable}</div></details>` : '') : allSalesTable}

        <div class="rounded-xl border border-teal-200 overflow-hidden">
          <div class="px-3 py-2 bg-teal-50 font-extrabold text-teal-950 flex items-center justify-between">
            <span>Transfer Piece Details</span>
            <span>${d.pieces.length} pcs • ${this.fmtMtr(totalPiecesMtr)}</span>
          </div>
          <div class="overflow-x-auto max-h-60"><table class="w-full text-left text-[10.5px] erp-table">
            <thead><tr>
              <th class="px-2 py-1">Sno</th><th class="px-2 py-1">Piece #</th><th class="px-2 py-1">Lot #</th>
              <th class="px-2 py-1 text-right">Mtr</th><th class="px-2 py-1 text-right">Fold Mtr</th>
              <th class="px-2 py-1">Party / Mill</th><th class="px-2 py-1">Remarks</th><th class="px-2 py-1">User</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${d.pieces.map(p => `<tr>
                <td class="px-2 py-1">${p.Sno}</td><td class="px-2 py-1 font-mono font-bold">${this.esc(p.pcNo)}</td>
                <td class="px-2 py-1 font-mono">${this.esc(p.lotNo)}</td>
                <td class="px-2 py-1 text-right font-bold tabular-nums">${this.fmtNum(p.mtr, 2)}</td>
                <td class="px-2 py-1 text-right tabular-nums">${this.fmtNum(p.foldMtr, 2)}</td>
                <td class="px-2 py-1">${this.esc(p.partyName)}</td>
                <td class="px-2 py-1">${this.esc(p.remarks || '-')}</td>
                <td class="px-2 py-1">${this.esc(p.userName)}</td>
              </tr>`).join('')}
            </tbody>
          </table></div>
        </div>

        ${d.inwards.length > 0 ? `
        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-slate-100 font-extrabold text-slate-800">Finished Inward for ${this.esc(r.toDesign)} • ${d.inwards.length}</div>
          <div class="overflow-x-auto max-h-44"><table class="w-full text-left text-[10.5px] erp-table">
            <thead><tr><th class="px-2 py-1">Ref #</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Type</th><th class="px-2 py-1">Party</th><th class="px-2 py-1">Lot</th><th class="px-2 py-1 text-right">Mtr</th></tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${d.inwards.map(x => `<tr>
                <td class="px-2 py-1 font-mono">${x.refno}</td><td class="px-2 py-1">${this.esc(x.inwDate)}</td>
                <td class="px-2 py-1">${this.esc(x.inwType)}</td><td class="px-2 py-1">${this.esc(x.partyName)}</td>
                <td class="px-2 py-1 font-mono">${this.esc(x.lotNo)}</td>
                <td class="px-2 py-1 text-right font-bold tabular-nums">${this.fmtNum(x.mtr, 2)}</td>
              </tr>`).join('')}
            </tbody>
          </table></div>
        </div>` : ''}

        ${d.otherTransfers.length > 1 ? `
        <div class="rounded-xl border border-indigo-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-indigo-50 font-extrabold text-indigo-900">Related Transfer Chain (${d.otherTransfers.length})</div>
          <div class="overflow-x-auto max-h-40"><table class="w-full text-left text-[10.5px] erp-table">
            <thead><tr><th class="px-2 py-1">DC #</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Type</th><th class="px-2 py-1">From → To</th><th class="px-2 py-1 text-right">Pcs</th><th class="px-2 py-1 text-right">Mtr</th></tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${d.otherTransfers.map(t => `<tr>
                <td class="px-2 py-1 font-mono">${this.esc(t.dcNoFull)}</td><td class="px-2 py-1">${this.esc(t.trfDate)}</td>
                <td class="px-2 py-1">${this.esc(t.dcType)}</td>
                <td class="px-2 py-1 font-mono">${this.esc(t.fromDesign)} → <b>${this.esc(t.toDesign)}</b></td>
                <td class="px-2 py-1 text-right">${t.pcs}</td>
                <td class="px-2 py-1 text-right font-bold">${this.fmtNum(t.trfMtr, 2)}</td>
              </tr>`).join('')}
            </tbody>
          </table></div>
        </div>` : ''}
      `;
    } catch (err) {
      body.innerHTML = `<div class="p-6 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  exportCsv() {
    if (!this.rows.length) return;
    const ce = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['DCNo', 'Date', 'DCType', 'FromDesign', 'ToDesign', 'LotNo', 'NewTransferLot', 'ExactInvoice', 'ExactInvDate', 'ExactBuyer', 'ExactInvMatchedMtr', 'ExactInvTotalMtr', 'BalanceNotYetPcs', 'BalanceNotYetMtr', 'NotPackedPcs', 'NotPackedMtr', 'NotBilledPcs', 'NotBilledMtr', 'Party', 'VOrder', 'Pcs', 'TransferMtr', 'ToDesignInwardMtr', 'DesignSoldMtr', 'Invoices', 'LastSaleDate', 'Buyer', 'SaleNetAmt', 'SalesStatus', 'Remarks', 'User'];
    const lines = [headers.map(ce).join(',')];
    this.rows.forEach(r => lines.push([
      r.dcNoFull, r.trfDate, r.dcType, r.fromDesign, r.toDesign, r.lotNo, r.newLots, r.exactInvoices,
      r.exactInvDate, r.exactBuyerName, r.exactInvMtr, r.exactInvTotalMtr,
      r.balancePcs ?? '', r.balanceMtr ?? '', r.notPackedPcs || 0, r.notPackedMtr || 0, r.notBilledPcs || 0, r.notBilledMtr || 0,
      r.partyName, r.vOrder, r.pcs, r.trfMtr, r.inwMtr, r.soldMtr, r.invCount, r.lastSaleDate, r.buyerName, r.saleNetAmt,
      r.saleLabel, r.remarks, r.userName
    ].map(ce).join(',')));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'finished_cloth_design_transfers_sales.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

document.addEventListener('DOMContentLoaded', () => FinishedTransfers.init());
