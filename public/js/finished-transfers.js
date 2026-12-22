const FinishedTransfers = {
  view: 'inward', // 'inward' | 'transfers'
  rows: [],
  summary: {},
  page: 1,
  totalPages: 1,
  dcType: 'ALL',
  salesStatus: 'ALL',
  loaded: false,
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
    if (params.get('view') === 'transfers') {
      this.switchView('transfers');
    } else {
      this.prefetchCount();
    }
  },

  async prefetchCount() {
    try {
      const res = await fetch('/api/finished/transfers?page=1&limit=1');
      const json = await res.json();
      if (json.success && json.summary) {
        const pill = document.getElementById('fin-trf-count-pill');
        if (pill) pill.textContent = `${this.fmtNum(json.summary.totalRows)}`;
      }
    } catch {}
  },

  switchView(view) {
    this.view = view === 'transfers' ? 'transfers' : 'inward';
    const isTrf = this.view === 'transfers';

    document.getElementById('fin-inward-section').classList.toggle('hidden', isTrf);
    document.getElementById('fin-transfers-section').classList.toggle('hidden', !isTrf);
    document.getElementById('fin-trf-export-btn').classList.toggle('hidden', !isTrf);

    const bInw = document.getElementById('fin-view-inward');
    const bTrf = document.getElementById('fin-view-transfers');
    bInw.className = !isTrf
      ? 'px-3 py-1.5 rounded-md bg-teal-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
      : 'px-3 py-1.5 rounded-md text-teal-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    bTrf.className = isTrf
      ? 'px-3 py-1.5 rounded-md bg-teal-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
      : 'px-3 py-1.5 rounded-md text-teal-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';

    if (isTrf && !this.loaded) {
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
    this.loadData(1);
  },

  clearSearch() {
    document.getElementById('trf-search').value = '';
    this.loadData(1);
  },

  resetAll() {
    document.getElementById('trf-search').value = '';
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
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      const qs = new URLSearchParams({
        fromDate: document.getElementById('trf-from').value || '',
        toDate: document.getElementById('trf-to').value || '',
        designQuery: (document.getElementById('trf-search').value || '').trim(),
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
      document.getElementById('trf-tbody').innerHTML = `<tr><td colspan="11" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
      document.getElementById('trf-mobile-cards').innerHTML = `<div class="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-rose-800 text-xs font-semibold">${this.esc(err.message)}</div>`;
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(s) {
    document.getElementById('kpi-trf-all-dcs').textContent = `${this.fmtNum(s.totalDcs)} DCs`;
    document.getElementById('kpi-trf-all-mtr').textContent = this.fmtMtr(s.totalTrfMtr);
    document.getElementById('kpi-trf-all-rows').textContent = `${this.fmtNum(s.totalRows)} rows`;
    document.getElementById('kpi-trf-date-range').textContent = `Cloth_Final_Dly • ${s.minDate || '-'} → ${s.maxDate || '-'}`;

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

  renderTable() {
    const tbody = document.getElementById('trf-tbody');
    const mobile = document.getElementById('trf-mobile-cards');
    if (this.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-10 text-center text-slate-400 text-xs">No design-to-design transfers match your filters.</td></tr>`;
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">No design-to-design transfers match your filters.</div>`;
      return;
    }

    tbody.innerHTML = this.rows.map((r, i) => `
      <tr onclick="FinishedTransfers.openDetail(${i})" class="cursor-pointer hover:bg-teal-50/40">
        <td class="px-2.5 py-2 whitespace-nowrap">
          <div class="font-mono font-bold text-slate-900">${this.esc(r.dcNoFull)}</div>
          <div class="text-[10px] text-slate-500">${this.esc(r.trfDate)}</div>
        </td>
        <td class="px-2.5 py-2 whitespace-nowrap">
          ${this.typeBadge(r.dcType)}
          <div class="text-[10px] font-mono text-slate-500 mt-0.5">Lot: ${this.esc(r.lotNo)}</div>
        </td>
        <td class="px-2.5 py-2 whitespace-nowrap">
          <div class="inline-flex items-center gap-1.5 font-bold">
            <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10.5px]">${this.esc(r.fromDesign)}</span>
            <span class="text-teal-700 font-black">→</span>
            <span class="px-1.5 py-0.5 rounded bg-teal-50 text-teal-900 border border-teal-200 font-mono text-[10.5px]">${this.esc(r.toDesign)}</span>
          </div>
          ${r.processType && r.processType !== '-' ? `<div class="text-[9.5px] text-slate-500 truncate max-w-[230px] mt-0.5" title="${this.esc(r.processType)}">${this.esc(r.processType)}</div>` : ''}
        </td>
        <td class="px-2.5 py-2">
          <div class="font-semibold text-slate-800 max-w-[180px] truncate" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div>
          <div class="text-[10px] text-slate-400 font-mono">${this.esc(r.vOrder)}</div>
        </td>
        <td class="px-2.5 py-2 text-right tabular-nums font-semibold">${this.fmtNum(r.pcs)}</td>
        <td class="px-2.5 py-2 text-right tabular-nums font-black text-teal-900 whitespace-nowrap">${this.fmtMtr(r.trfMtr)}</td>
        <td class="px-2.5 py-2 text-right tabular-nums text-slate-700 whitespace-nowrap">
          ${r.inwMtr > 0 ? `${this.fmtMtr(r.inwMtr)}<div class="text-[9.5px] text-slate-400">${r.inwCount} inw</div>` : '<span class="text-slate-300">—</span>'}
        </td>
        <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
          ${r.soldMtr > 0
            ? `<div class="font-black text-emerald-800">${this.fmtMtr(r.soldMtr)}</div><div class="text-[9.5px] text-slate-500">${r.invCount} inv • ${this.fmtMoney(r.saleNetAmt)}</div>`
            : `<span class="text-rose-400 font-semibold">0 m</span>`}
        </td>
        <td class="px-2.5 py-2 whitespace-nowrap">
          ${r.soldMtr > 0
            ? `<div class="font-semibold text-slate-800 max-w-[160px] truncate" title="${this.esc(r.buyerName)}">${this.esc(r.buyerName)}</div><div class="text-[10px] text-emerald-700 font-semibold">${this.esc(r.lastSaleDate)} ${r.invMode ? `• ${this.esc(r.invMode)}` : ''}</div>`
            : '<span class="text-slate-300">—</span>'}
        </td>
        <td class="px-2.5 py-2 whitespace-nowrap">${this.saleBadge(r.saleStatus, r.saleLabel)}</td>
        <td class="px-2.5 py-2">
          <div class="text-[10px] text-slate-600 max-w-[150px] truncate" title="${this.esc(r.remarks)}">${this.esc(r.remarks || '-')}</div>
          <div class="text-[9.5px] text-slate-400">${this.esc(r.userName)}</div>
        </td>
      </tr>`).join('');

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
        <div class="grid grid-cols-3 gap-1 text-center text-[10.5px] bg-slate-50 rounded-lg p-1.5">
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Trf Mtr</div><div class="font-black text-teal-900">${this.fmtMtr(r.trfMtr)}</div></div>
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Inward</div><div class="font-bold text-slate-700">${this.fmtMtr(r.inwMtr)}</div></div>
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Sold</div><div class="font-black ${r.soldMtr > 0 ? 'text-emerald-800' : 'text-rose-600'}">${this.fmtMtr(r.soldMtr)}</div></div>
        </div>
        ${r.soldMtr > 0 ? `<div class="text-[10px] text-emerald-800 font-semibold truncate">${this.esc(r.buyerName)} • ${this.esc(r.lastSaleDate)}</div>` : ''}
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

      body.innerHTML = `
        <div class="rounded-xl border border-teal-200 bg-gradient-to-r from-slate-50 via-teal-50/70 to-emerald-50/70 p-3 flex flex-wrap items-center justify-center gap-2 text-xs font-bold">
          <span class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-mono">${this.esc(r.fromDesign)}</span>
          <span class="text-teal-700 font-black">→ ${this.esc(r.dcNoFull)} (${this.fmtMtr(totalPiecesMtr)}) →</span>
          <span class="px-2.5 py-1 rounded-lg bg-teal-700 text-white font-mono">${this.esc(r.toDesign)}</span>
          <span class="text-emerald-700 font-black">→</span>
          <span class="px-2.5 py-1 rounded-lg ${totalSoldMtr > 0 ? 'bg-emerald-600 text-white' : 'bg-rose-100 text-rose-800 border border-rose-200'}">
            ${totalSoldMtr > 0 ? `SOLD ${this.fmtMtr(totalSoldMtr)} (${d.sales.length} inv)` : 'UNSOLD YET'}
          </span>
        </div>

        <div class="rounded-xl border border-emerald-200 overflow-hidden">
          <div class="px-3 py-2 bg-emerald-50 font-extrabold text-emerald-950 flex items-center justify-between">
            <span>Sales Invoices for ${this.esc(r.toDesign)} (dbo.Cloth_Sales • Domestic + Export)</span>
            <span>${d.sales.length} invoices • ${this.fmtMtr(totalSoldMtr)}</span>
          </div>
          <div class="overflow-x-auto max-h-64"><table class="w-full text-left text-[11px] erp-table">
            <thead><tr>
              <th class="px-2 py-1.5">Invoice #</th><th class="px-2 py-1.5">Date</th><th class="px-2 py-1.5">Mode</th>
              <th class="px-2 py-1.5">Buyer</th><th class="px-2 py-1.5 text-right">Bales</th><th class="px-2 py-1.5 text-right">Mtr</th>
              <th class="px-2 py-1.5 text-right">Rate</th><th class="px-2 py-1.5 text-right">Net Amt</th><th class="px-2 py-1.5">Truck</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${d.sales.map(s => `<tr>
                <td class="px-2 py-1.5 font-mono font-bold">${this.esc(s.invNoFull)}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${this.esc(s.invDate)}</td>
                <td class="px-2 py-1.5">${this.esc(s.invMode)}</td>
                <td class="px-2 py-1.5 font-semibold">${this.esc(s.buyerName)}</td>
                <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtNum(s.bales)}</td>
                <td class="px-2 py-1.5 text-right font-black text-emerald-800 tabular-nums">${this.fmtNum(s.mtr, 2)}</td>
                <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtNum(s.rate, 2)}</td>
                <td class="px-2 py-1.5 text-right font-bold tabular-nums">${this.fmtMoney(s.netAmt)}</td>
                <td class="px-2 py-1.5 font-mono text-[10px]">${this.esc(s.truckNo || '-')}</td>
              </tr>`).join('') || '<tr><td colspan="9" class="p-4 text-center text-slate-400">No sales invoices found yet for this target design.</td></tr>'}
            </tbody>
          </table></div>
        </div>

        <div class="rounded-xl border border-teal-200 overflow-hidden">
          <div class="px-3 py-2 bg-teal-50 font-extrabold text-teal-950 flex items-center justify-between">
            <span>Transfer Piece Details (dbo.Cloth_Final_Dly)</span>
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
          <div class="px-3 py-1.5 bg-slate-100 font-extrabold text-slate-800">Finished Inward for ${this.esc(r.toDesign)} (dbo.Cloth_Pur_Inw) • ${d.inwards.length}</div>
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
    const headers = ['DCNo', 'Date', 'DCType', 'FromDesign', 'ToDesign', 'LotNo', 'Party', 'VOrder', 'Pcs', 'TransferMtr', 'ToDesignInwardMtr', 'DesignSoldMtr', 'Invoices', 'LastSaleDate', 'Buyer', 'SaleNetAmt', 'SalesStatus', 'Remarks', 'User'];
    const lines = [headers.map(ce).join(',')];
    this.rows.forEach(r => lines.push([
      r.dcNoFull, r.trfDate, r.dcType, r.fromDesign, r.toDesign, r.lotNo, r.partyName, r.vOrder,
      r.pcs, r.trfMtr, r.inwMtr, r.soldMtr, r.invCount, r.lastSaleDate, r.buyerName, r.saleNetAmt,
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
