const FinishedSales = {
  rows: [],
  summary: {},
  totalMatched: 0,
  filteredTotalMtr: 0,
  filteredTotalInvs: 0,
  page: 1,
  limit: 100,
  totalPages: 1,
  invMode: 'ALL',
  viewMode: 'lines', // 'lines' | 'design'
  sortBy: 'date_desc',
  optionsLoaded: false,
  loaded: false,
  _lastQuery: null,
  _seq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  escAttr(v) {
    return String(v ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/"/g, '&quot;');
  },

  fmtN(v) {
    return (Number(v) || 0).toLocaleString('en-IN');
  },

  fmtM(v) {
    return (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  },

  fmtInr(v) {
    const n = Number(v) || 0;
    if (n <= 0) return '₹0';
    if (n >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`;
    if (n >= 100000) return `₹${(n / 100000).toFixed(2)} L`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
  },

  fmtAmt(v) {
    return (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  },

  setLoading(flag) {
    const bar = document.getElementById('fin-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  shortYear(y) {
    const s = String(y || '').trim();
    const m = s.match(/^(\d{4})-(\d{4})$/);
    return m ? `${m[1].slice(2)}-${m[2].slice(2)}` : s;
  },

  init() {
    this.prefetchCount();
  },

  async prefetchCount() {
    try {
      const res = await fetch('/api/finished/sales?page=1&limit=100');
      const json = await res.json();
      if (json.success && json.summary) {
        const pill = document.getElementById('fin-sal-count-pill');
        if (pill) pill.textContent = `${this.fmtN(json.summary.totalInvoices)}`;
      }
    } catch {}
  },

  async loadFilterOptions() {
    if (this.optionsLoaded) return;
    try {
      const res = await fetch('/api/finished/sales/filters');
      const json = await res.json();
      if (!json.success || !json.data) return;
      const d = json.data;
      this.populateSelect('sal-filter-year', d.yearIds || [], 'All Years', 'ALL');
      this.populateSelect('sal-filter-party', d.parties || [], 'All Buyers / Parties', 'All');
      this.populateSelect('sal-filter-merch', d.merchandisers || [], 'All Merch', 'All');
      this.optionsLoaded = true;
    } catch (err) {
      console.error('Finished sales filter options error:', err);
    }
  },

  populateSelect(id, items, defaultLabel, defaultVal = 'All') {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = `<option value="${this.escAttr(defaultVal)}">${this.esc(defaultLabel)}</option>`;
    for (const v of items) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      el.appendChild(opt);
    }
    el.value = items.includes(prev) ? prev : defaultVal;
  },

  setViewMode(mode) {
    this.viewMode = mode === 'design' ? 'design' : 'lines';
    const bLines = document.getElementById('sal-mode-lines');
    const bDesign = document.getElementById('sal-mode-design');
    if (bLines) {
      bLines.className = this.viewMode === 'lines'
        ? 'px-2.5 py-1 rounded-md bg-sky-700 text-white font-bold cursor-pointer'
        : 'px-2.5 py-1 rounded-md text-slate-700 font-semibold hover:bg-white cursor-pointer';
    }
    if (bDesign) {
      bDesign.className = this.viewMode === 'design'
        ? 'px-2.5 py-1 rounded-md bg-sky-700 text-white font-bold cursor-pointer'
        : 'px-2.5 py-1 rounded-md text-slate-700 font-semibold hover:bg-white cursor-pointer';
    }
    this.loadData(1);
  },

  setInvMode(mode) {
    const next = mode || 'ALL';
    this.invMode = (this.invMode === next && next !== 'ALL') ? 'ALL' : next;
    const sel = document.getElementById('sal-filter-mode');
    if (sel) sel.value = this.invMode;
    this.loadData(1);
  },

  onSortChange() {
    const sel = document.getElementById('sal-sort-by');
    this.sortBy = sel ? sel.value : 'date_desc';
    this.loadData(1);
  },

  onLimitChange() {
    const sel = document.getElementById('sal-page-limit');
    this.limit = sel ? Number(sel.value) || 100 : 100;
    this.loadData(1);
  },

  resetAll() {
    if (typeof FinishedSection !== 'undefined' && FinishedSection.syncSearchQuery) FinishedSection.syncSearchQuery('');
    else { const s = document.getElementById('fin-design-search'); if (s) s.value = ''; }
    const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setV('sal-filter-cat', 'ALL');
    setV('sal-filter-year', 'ALL');
    setV('sal-filter-party', 'All');
    setV('sal-filter-merch', 'All');
    setV('sal-filter-mode', 'ALL');
    setV('sal-sort-by', 'date_desc');
    setV('sal-from-date', '');
    setV('sal-to-date', '');
    this.invMode = 'ALL';
    this.sortBy = 'date_desc';
    this.loadData(1);
  },

  buildParams({ page = 1, limit = 100, forceRefresh = false, exportCsv = false } = {}) {
    const q = (document.getElementById('fin-design-search')?.value || (typeof FinishedSection !== 'undefined' ? FinishedSection.designQuery : '') || '').trim();
    const p = new URLSearchParams({
      fromDate: document.getElementById('sal-from-date')?.value || '',
      toDate: document.getElementById('sal-to-date')?.value || '',
      designQuery: q,
      orderCategory: document.getElementById('sal-filter-cat')?.value || 'ALL',
      yearId: document.getElementById('sal-filter-year')?.value || 'ALL',
      partyName: document.getElementById('sal-filter-party')?.value || 'All',
      merchandiser: document.getElementById('sal-filter-merch')?.value || 'All',
      invMode: this.invMode || 'ALL',
      viewMode: this.viewMode || 'lines',
      sortBy: this.sortBy || 'date_desc',
      page: String(Math.max(1, page)),
      limit: String(limit)
    });
    if (forceRefresh) p.set('refresh', '1');
    if (exportCsv) p.set('export', '1');
    return p;
  },

  async loadData(page = 1, forceRefresh = false) {
    const liveQ = (document.getElementById('fin-design-search')?.value || (typeof FinishedSection !== 'undefined' ? FinishedSection.designQuery : '') || '').trim();
    if (typeof FinishedSection !== 'undefined' && FinishedSection.syncSearchQuery) FinishedSection.syncSearchQuery(liveQ);
    this._lastQuery = liveQ;
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      if (!this.optionsLoaded) this.loadFilterOptions();
      const lim = Number(document.getElementById('sal-page-limit')?.value || this.limit || 100);
      const qs = this.buildParams({ page, limit: lim, forceRefresh });
      const res = await fetch(`/api/finished/sales?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load sales delivery data');

      this.loaded = true;
      this.rows = json.rows || [];
      this.summary = json.summary || {};
      this.totalMatched = json.totalMatched || 0;
      this.filteredTotalMtr = json.filteredTotalMtr || 0;
      this.filteredTotalInvs = json.filteredTotalInvs || 0;
      this.page = json.page || 1;
      this.limit = json.limit || lim;
      this.totalPages = json.totalPages || 1;

      const pill = document.getElementById('fin-sal-count-pill');
      if (pill) pill.textContent = `${this.fmtN(this.summary.totalInvoices)}`;

      this.renderKpis(this.summary);
      this.renderBanner(this.summary, liveQ);
      this.renderPills(this.summary);
      this.renderPagination(json);
      this.renderTable();
    } catch (err) {
      if (seq !== this._seq) return;
      const msg = 'Unable to load Sales Delivery records. Please try again.';
      const tb = document.getElementById('sal-tbody');
      if (tb) tb.innerHTML = `<tr><td colspan="10" class="px-4 py-8 text-center text-rose-700 font-semibold">${msg} <button type="button" onclick="FinishedSales.loadData(${page}, true)" class="ml-2 underline cursor-pointer">Retry</button></td></tr>`;
      const mob = document.getElementById('sal-mobile-cards');
      if (mob) mob.innerHTML = `<div class="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-rose-800 text-xs font-semibold">${msg}</div>`;
      console.error('Finished sales load error:', err);
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(s) {
    const setText = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setText('kpi-sal-all-invs', `${this.fmtN(s.totalInvoices)} invs`);
    setText('kpi-sal-all-mtr', `${this.fmtM(s.totalMtr)} m`);
    setText('kpi-sal-all-bales', `${this.fmtN(s.totalBales)} bales`);
    setText('kpi-sal-date-range', s.minDate && s.minDate !== '-' ? `Sales Delivery • ${s.minDate} → ${s.maxDate}` : 'Sales Delivery');

    const dom = s.domestic || {};
    setText('kpi-sal-dom-invs', `${this.fmtN(dom.invoices)} invs`);
    setText('kpi-sal-dom-mtr', `${this.fmtM(dom.mtr)} m`);
    setText('kpi-sal-dom-amt', this.fmtInr(dom.amt));

    const exp = s.export || {};
    setText('kpi-sal-exp-invs', `${this.fmtN(exp.invoices)} invs`);
    setText('kpi-sal-exp-mtr', `${this.fmtM(exp.mtr)} m`);
    setText('kpi-sal-exp-amt', exp.inrEstAmt > 0 ? `~${this.fmtInr(exp.inrEstAmt)}` : '₹0');

    setText('kpi-sal-designs', `${this.fmtN(s.totalDesigns)}`);
    const avgPerDes = (s.totalDesigns || 0) > 0 ? (s.totalMtr || 0) / s.totalDesigns : 0;
    setText('kpi-sal-designs-sub', `Avg ${this.fmtM(avgPerDes)} m / design`);

    setText('kpi-sal-avg-rate', dom.avgRate > 0 ? `₹${this.fmtAmt(dom.avgRate)} / m` : '—');
    setText('kpi-sal-tot-est', `Total Est: ${this.fmtInr(s.combinedAmtEst)}`);
  },

  renderBanner(s, liveQ) {
    const el = document.getElementById('sal-search-banner');
    if (!el) return;
    if (!liveQ || !(s.totalDesigns > 0)) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    const dom = s.domestic || {};
    const exp = s.export || {};
    const ordQty = s.singleDesignOrderQty;
    const isSingle = s.totalDesigns === 1 && this.rows.length > 0;
    const dnLabel = isSingle ? this.esc(this.rows[0].designNo) : `${this.fmtN(s.totalDesigns)} designs matched`;
    const pct = (isSingle && ordQty && ordQty > 0) ? Math.round(((s.totalMtr || 0) / ordQty) * 1000) / 10 : null;

    el.classList.remove('hidden');
    el.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-sky-50 border border-sky-200 text-xs">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="font-black text-sky-900">${dnLabel}</span>
          <span class="text-slate-700">Total Sold: <strong class="text-slate-900 text-sm tabular-nums">${this.fmtM(s.totalMtr)} m</strong> (${this.fmtN(s.totalInvoices)} invoices)</span>
          <span class="px-1.5 py-0.5 rounded bg-white border border-sky-200 text-emerald-800 font-bold text-[10.5px]">Domestic: ${this.fmtM(dom.mtr)} m (${this.fmtInr(dom.amt)})</span>
          ${exp.mtr > 0 ? `<span class="px-1.5 py-0.5 rounded bg-white border border-sky-200 text-violet-800 font-bold text-[10.5px]">Export: ${this.fmtM(exp.mtr)} m (FX ${this.fmtAmt(exp.fxAmt)})</span>` : ''}
          ${ordQty ? `<span class="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-bold text-[10.5px]">Order: ${this.fmtM(ordQty)} m${pct !== null ? ` • <b>${pct}% sold</b>` : ''}</span>` : ''}
        </div>
        ${this.viewMode === 'lines' && s.totalDesigns > 1
          ? `<button type="button" onclick="FinishedSales.setViewMode('design')" class="px-2 py-1 rounded-md bg-sky-700 text-white text-[10.5px] font-bold cursor-pointer">View Design-wise →</button>`
          : ''}
      </div>
    `;
  },

  renderPills(s) {
    const wrap = document.getElementById('sal-mode-pills');
    if (wrap) {
      const dom = s.domestic || {};
      const exp = s.export || {};
      const pills = [
        { k: 'ALL', label: `All (${this.fmtN(s.totalInvoices)} invs)`, actCls: 'bg-slate-900 text-white border-slate-900' },
        { k: 'DOMESTIC', label: `Domestic / Tax Inv (${this.fmtN(dom.invoices)})`, actCls: 'bg-emerald-700 text-white border-emerald-700' },
        { k: 'EXPORT', label: `Export / Comm Inv (${this.fmtN(exp.invoices)})`, actCls: 'bg-violet-700 text-white border-violet-700' }
      ];
      wrap.innerHTML = pills.map(p => {
        const act = this.invMode === p.k;
        return `<button type="button" onclick="FinishedSales.setInvMode('${p.k}')"
          class="px-2.5 py-1 rounded-full text-[10.5px] font-bold border transition-colors cursor-pointer whitespace-nowrap ${act ? p.actCls : 'bg-white text-slate-700 border-slate-200 hover:border-sky-400'}">${this.esc(p.label)}</button>`;
      }).join('');
    }
    const mtrEl = document.getElementById('sal-filtered-mtr');
    if (mtrEl) mtrEl.textContent = `Total Sold: ${this.fmtM(this.filteredTotalMtr)} m`;
    const metaEl = document.getElementById('sal-result-meta');
    if (metaEl) {
      metaEl.textContent = this.viewMode === 'design'
        ? `${this.fmtN(this.totalMatched)} designs • ${this.fmtN(this.filteredTotalInvs)} invs`
        : `${this.fmtN(this.totalMatched)} lines • ${this.fmtN(this.filteredTotalInvs)} invs`;
    }
  },

  renderPagination(json) {
    const p = json.page || 1;
    const tp = json.totalPages || 1;
    const lim = json.limit || this.limit;
    const tot = json.totalMatched || 0;
    const start = tot === 0 ? 0 : (p - 1) * lim + 1;
    const end = Math.min(tot, p * lim);
    const label = this.viewMode === 'design' ? 'designs' : 'sales invoice lines';
    const rangeEl = document.getElementById('sal-page-range');
    if (rangeEl) rangeEl.textContent = `Showing ${this.fmtN(start)} – ${this.fmtN(end)} of ${this.fmtN(tot)} ${label}`;
    const ind = document.getElementById('sal-page-ind'); if (ind) ind.textContent = `Page ${p} / ${tp}`;
    const indB = document.getElementById('sal-page-ind-bot'); if (indB) indB.textContent = `Page ${p} / ${tp}`;

    const dis = (id, flag) => { const el = document.getElementById(id); if (el) el.disabled = flag; };
    dis('sal-btn-first', p <= 1);
    dis('sal-btn-prev', p <= 1);
    dis('sal-btn-prev-bot', p <= 1);
    dis('sal-btn-next', p >= tp);
    dis('sal-btn-next-bot', p >= tp);
    dis('sal-btn-last', p >= tp);
  },

  renderTable() {
    const colgroup = document.getElementById('sal-colgroup');
    const thead = document.getElementById('sal-thead');
    const tbody = document.getElementById('sal-tbody');
    const tfoot = document.getElementById('sal-tfoot');
    const mob = document.getElementById('sal-mobile-cards');

    if (this.viewMode === 'design') {
      if (colgroup) {
        colgroup.innerHTML = `
          <col style="width:14%">
          <col style="width:7%">
          <col style="width:16%">
          <col style="width:15%">
          <col style="width:7%">
          <col style="width:9.5%">
          <col style="width:8.5%">
          <col style="width:8.5%">
          <col style="width:7.5%">
          <col style="width:7%">
        `;
      }
      if (thead) {
        thead.innerHTML = `
          <tr>
            <th>Design No / Merch</th>
            <th>Order #</th>
            <th>Buyer(s)</th>
            <th>Quality</th>
            <th class="text-right">Invs</th>
            <th class="text-right">Total Sold (m)</th>
            <th class="text-right">Domestic (m)</th>
            <th class="text-right">Export (m)</th>
            <th class="text-right">Value (₹)</th>
            <th class="text-right">Last Sale</th>
          </tr>
        `;
      }
      if (!this.rows.length) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-slate-400 text-xs">No sales records found for the current filters.</td></tr>`;
        if (tfoot) tfoot.innerHTML = '';
        if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">No sales records found.</div>`;
        return;
      }
      if (tfoot) {
        const s = this.rows.reduce((a, r) => {
          a.invs += Number(r.invCount) || 0;
          a.tot += Number(r.totalMtr) || 0;
          a.dom += Number(r.domMtr) || 0;
          a.exp += Number(r.expMtr) || 0;
          a.val += (Number(r.domAmt) || 0) + (Number(r.expInrEstAmt) || 0);
          return a;
        }, { invs: 0, tot: 0, dom: 0, exp: 0, val: 0 });
        tfoot.innerHTML = `
          <tr>
            <td colspan="4" class="px-2 py-2 text-sky-950">PAGE TOTAL (${this.rows.length} designs)</td>
            <td class="px-1.5 py-2 text-right tabular-nums">${this.fmtN(s.invs)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(s.tot)} m</td>
            <td class="px-1.5 py-2 text-right tabular-nums text-emerald-800 whitespace-nowrap">${s.dom > 0 ? `${this.fmtM(s.dom)} m` : '—'}</td>
            <td class="px-1.5 py-2 text-right tabular-nums text-violet-800 whitespace-nowrap">${s.exp > 0 ? `${this.fmtM(s.exp)} m` : '—'}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtInr(s.val)}</td>
            <td></td>
          </tr>`;
      }
      if (tbody) {
        tbody.innerHTML = this.rows.map(r => `
          <tr onclick="FinishedSales.openDetail('', '${this.escAttr(r.designNo)}')" class="hover:bg-indigo-50/50 cursor-pointer transition-colors">
            <td>
              <div class="font-mono font-black text-sky-900 fin-trunc" title="${this.escAttr(r.designNo)}">${this.esc(r.designNo)}</div>
              ${r.merchandiser ? `<div class="text-[9.5px] font-semibold text-slate-500 fin-trunc">${this.esc(r.merchandiser)}</div>` : ''}
            </td>
            <td class="font-mono text-slate-700 fin-trunc" title="${this.escAttr(r.porefno)}">${this.esc(r.porefno)}</td>
            <td>
              <div class="font-semibold text-slate-800 fin-trunc" title="${this.escAttr(r.topBuyer)}">${this.esc(r.topBuyer)}</div>
              ${r.buyerCount > 1 ? `<div class="text-[9.5px] text-slate-500">+${r.buyerCount - 1} more buyers</div>` : ''}
            </td>
            <td class="text-slate-600 fin-trunc" title="${this.escAttr(r.fabricQlty)}">${this.esc(r.fabricQlty)}</td>
            <td class="text-right font-bold text-slate-800 tabular-nums">${this.fmtN(r.invCount)}</td>
            <td class="text-right font-black text-slate-900 tabular-nums">${this.fmtM(r.totalMtr)}</td>
            <td class="text-right font-semibold text-emerald-800 tabular-nums">${r.domMtr > 0 ? this.fmtM(r.domMtr) : '—'}</td>
            <td class="text-right font-semibold text-violet-800 tabular-nums">${r.expMtr > 0 ? this.fmtM(r.expMtr) : '—'}</td>
            <td class="text-right font-bold text-slate-800 tabular-nums" title="Dom: ${this.fmtInr(r.domAmt)}${r.expFxAmt > 0 ? ` | Exp FX: ${this.fmtAmt(r.expFxAmt)}` : ''}">${this.fmtInr(r.domAmt + r.expInrEstAmt)}</td>
            <td class="text-right text-[10.5px] font-semibold text-slate-600 tabular-nums">${this.esc(r.lastSaleDate)}</td>
          </tr>
        `).join('');
      }
      if (mob) {
        mob.innerHTML = this.rows.map(r => `
          <div onclick="FinishedSales.openDetail('', '${this.escAttr(r.designNo)}')" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer hover:bg-slate-50">
            <div class="flex items-center justify-between gap-2">
              <span class="font-mono font-black text-sky-900 text-xs">${this.esc(r.designNo)}</span>
              <span class="font-black text-slate-900 text-sm tabular-nums">${this.fmtM(r.totalMtr)} m</span>
            </div>
            <div class="text-[11px] font-semibold text-slate-700 truncate">${this.esc(r.topBuyer)}${r.buyerCount > 1 ? ` (+${r.buyerCount - 1})` : ''}</div>
            <div class="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
              <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">${this.fmtN(r.invCount)} invs</span>
              ${r.domMtr > 0 ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">Dom ${this.fmtM(r.domMtr)} m</span>` : ''}
              ${r.expMtr > 0 ? `<span class="px-1.5 py-0.5 rounded bg-violet-50 text-violet-800 border border-violet-200">Exp ${this.fmtM(r.expMtr)} m</span>` : ''}
              <span class="ml-auto text-slate-500">${this.esc(r.lastSaleDate)}</span>
            </div>
          </div>
        `).join('');
      }
      return;
    }

    // Invoice Lines view
    if (colgroup) {
      colgroup.innerHTML = `
        <col style="width:11%">
        <col style="width:7.5%">
        <col style="width:6.2%">
        <col style="width:12%">
        <col style="width:15.5%">
        <col style="width:13%">
        <col style="width:8%">
        <col style="width:8%">
        <col style="width:6.8%">
        <col style="width:12%">
      `;
    }
    if (thead) {
      thead.innerHTML = `
        <tr>
          <th>Invoice #</th>
          <th>Date</th>
          <th>Mode</th>
          <th>Design No / Merch</th>
          <th>Buyer / Party</th>
          <th>Quality / Color</th>
          <th>GRA / Bales</th>
          <th class="text-right">Sold (m)</th>
          <th class="text-right">Rate</th>
          <th class="text-right">Line Amount</th>
        </tr>
      `;
    }
    if (!this.rows.length) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-slate-400 text-xs">No sales invoices found for the current filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">No sales invoices found.</div>`;
      return;
    }

    if (tfoot) {
      const s = this.rows.reduce((a, r) => {
        a.mtr += Number(r.mtr) || 0;
        a.inr += r.invMode === 'Export' ? (Number(r.amtInrEst) || 0) : (Number(r.amount) || 0);
        return a;
      }, { mtr: 0, inr: 0 });
      const avgRate = s.mtr > 0.01 ? s.inr / s.mtr : 0;
      const grandNote = this.filteredTotalMtr > s.mtr + 0.5 ? ` • Filtered: ${this.fmtM(this.filteredTotalMtr)} m` : '';
      tfoot.innerHTML = `
        <tr>
          <td colspan="7" class="px-2 py-2 text-sky-950">PAGE TOTAL (${this.rows.length} lines)${grandNote}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(s.mtr)} m</td>
          <td class="px-1.5 py-2 text-right tabular-nums text-slate-600 whitespace-nowrap">${avgRate > 0 ? `₹${this.fmtAmt(avgRate)}` : '—'}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtInr(s.inr)}</td>
        </tr>`;
    }

    if (tbody) {
      tbody.innerHTML = this.rows.map(r => {
        const isExp = r.invMode === 'Export';
        const modeBadge = isExp
          ? 'bg-violet-50 text-violet-800 border-violet-200'
          : 'bg-emerald-50 text-emerald-800 border-emerald-200';
        const rateTxt = isExp ? `FX ${this.fmtAmt(r.rate)}` : `₹${this.fmtAmt(r.rate)}`;
        const amtTxt = isExp
          ? `FX ${this.fmtAmt(r.amount)}<div class="text-[9px] text-slate-500 font-semibold">~${this.fmtInr(r.amtInrEst)}</div>`
          : `₹${this.fmtAmt(r.amount)}`;
        const graTxt = r.graNo > 0 ? `GRA ${r.graNo}` : '—';
        return `
          <tr onclick="FinishedSales.openDetail('${this.escAttr(r.invNoFull)}', '')" class="hover:bg-indigo-50/50 cursor-pointer transition-colors">
            <td>
              <div class="font-mono font-bold text-slate-900 fin-trunc" title="${this.escAttr(r.invNoFull)}">${this.esc(r.invNoFull)}</div>
              ${r.porefno && r.porefno !== '-' ? `<div class="text-[9.5px] text-slate-500 font-mono">PO #${this.esc(r.porefno)}</div>` : ''}
            </td>
            <td class="text-[10.5px] font-semibold text-slate-700 tabular-nums">${this.esc(r.invDate)}</td>
            <td><span class="inline-block px-1.5 py-0.5 rounded border text-[9.5px] font-extrabold ${modeBadge}">${isExp ? 'EXP' : 'DOM'}</span></td>
            <td>
              <div class="font-mono font-black text-sky-900 fin-trunc" title="${this.escAttr(r.designNo)}">${this.esc(r.designNo)}</div>
              ${r.merchandiser ? `<div class="text-[9.5px] font-semibold text-slate-500 fin-trunc">${this.esc(r.merchandiser)}</div>` : ''}
            </td>
            <td>
              <div class="font-semibold text-slate-800 fin-trunc" title="${this.escAttr(r.partyName)}">${this.esc(r.partyName)}</div>
              ${r.state ? `<div class="text-[9.5px] text-slate-500 fin-trunc">${this.esc(r.dlyCity && r.dlyCity !== '-' ? `${r.dlyCity}, ${r.state}` : r.state)}</div>` : ''}
            </td>
            <td>
              <div class="text-slate-700 fin-trunc" title="${this.escAttr(r.fabricQlty)}">${this.esc(r.fabricQlty)}</div>
              ${r.color ? `<div class="text-[9.5px] text-slate-500 fin-trunc" title="${this.escAttr(r.color)}">${this.esc(r.color)}</div>` : ''}
            </td>
            <td>
              <div class="font-mono text-[10px] font-bold text-slate-700 fin-trunc">${graTxt}</div>
              <div class="text-[9.5px] text-slate-500 fin-trunc" title="${this.escAttr(r.baleNo)}">${r.toBale > 0 ? `${r.toBale} bales` : (r.baleNo || '—')}</div>
            </td>
            <td class="text-right font-black text-slate-900 tabular-nums">${this.fmtM(r.mtr)}</td>
            <td class="text-right text-[10.5px] font-semibold text-slate-700 tabular-nums">${rateTxt}</td>
            <td class="text-right font-bold text-slate-900 tabular-nums">${amtTxt}</td>
          </tr>
        `;
      }).join('');
    }
    if (mob) {
      mob.innerHTML = this.rows.map(r => {
        const isExp = r.invMode === 'Export';
        return `
          <div onclick="FinishedSales.openDetail('${this.escAttr(r.invNoFull)}', '')" class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer hover:bg-slate-50">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="px-1.5 py-0.5 rounded border text-[9px] font-extrabold ${isExp ? 'bg-violet-50 text-violet-800 border-violet-200' : 'bg-emerald-50 text-emerald-800 border-emerald-200'}">${isExp ? 'EXP' : 'DOM'}</span>
                <span class="font-mono font-bold text-slate-900 text-[11px] truncate">${this.esc(r.invNoFull)}</span>
              </div>
              <span class="text-[10.5px] font-semibold text-slate-500 shrink-0">${this.esc(r.invDate)}</span>
            </div>
            <div class="flex items-baseline justify-between gap-2">
              <span class="font-mono font-black text-sky-900 text-xs">${this.esc(r.designNo)}</span>
              <span class="font-black text-slate-900 text-sm tabular-nums">${this.fmtM(r.mtr)} m</span>
            </div>
            <div class="text-[11px] font-semibold text-slate-700 truncate">${this.esc(r.partyName)}</div>
            <div class="flex items-center justify-between text-[10.5px] text-slate-600">
              <span>${r.graNo > 0 ? `GRA ${r.graNo}` : ''}${r.toBale > 0 ? ` • ${r.toBale} bales` : ''}</span>
              <span class="font-bold text-slate-900">${isExp ? `FX ${this.fmtAmt(r.amount)} (~${this.fmtInr(r.amtInrEst)})` : `₹${this.fmtAmt(r.amount)}`}</span>
            </div>
          </div>
        `;
      }).join('');
    }
  },

  async openDetail(invNoFull, designNo) {
    const modal = document.getElementById('fin-detail-modal');
    const title = document.getElementById('fin-modal-title');
    const sub = document.getElementById('fin-modal-sub');
    const body = document.getElementById('fin-modal-body');
    const jLink = document.getElementById('fin-modal-journey-link');
    if (!modal || !body) return;

    title.textContent = invNoFull ? `Sales Invoice — ${invNoFull}` : `Sales History — ${designNo}`;
    sub.textContent = invNoFull ? 'Tax / Commercial Invoice' : 'All active sales invoices';
    if (jLink) jLink.href = designNo ? `/order.html?id=${encodeURIComponent(designNo)}` : '/';
    body.innerHTML = `<div class="py-10 text-center text-slate-400 font-semibold">Loading sales delivery details...</div>`;
    modal.classList.remove('hidden');

    try {
      const qs = new URLSearchParams();
      if (invNoFull) qs.set('invNoFull', invNoFull);
      if (designNo) qs.set('designNo', designNo);
      const res = await fetch(`/api/finished/sales/detail?${qs.toString()}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'Record not found');
      const d = json.data;

      if (d.kind === 'invoice') {
        const h = d.header;
        const isExp = h.invMode === 'Export';
        if (jLink && d.lines[0]?.designNo) jLink.href = `/order.html?id=${encodeURIComponent(d.lines[0].designNo)}`;
        sub.textContent = `${h.invoiceCap} • ${h.invDate}`;
        body.innerHTML = `
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="p-2.5 rounded-lg bg-sky-50 border border-sky-200"><div class="text-[9.5px] font-bold uppercase text-sky-800">Total Sold</div><div class="text-base font-black text-slate-900 tabular-nums">${this.fmtM(h.totalMtr)} m</div></div>
            <div class="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200"><div class="text-[9.5px] font-bold uppercase text-emerald-800">Invoice Net</div><div class="text-base font-black text-emerald-900 tabular-nums">${isExp ? `FX ${this.fmtAmt(h.netAmt)}` : `₹${this.fmtAmt(h.netAmt)}`}</div></div>
            <div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[9.5px] font-bold uppercase text-slate-500">GRA # / Date</div><div class="text-xs font-black text-slate-900">${h.graNo > 0 ? `#${h.graNo}` : '—'} • ${this.esc(h.graDate)}</div></div>
            <div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[9.5px] font-bold uppercase text-slate-500">Bales / E-Way</div><div class="text-xs font-black text-slate-900">${h.toBale || 0} bales • ${this.esc(h.ewayBill || '—')}</div></div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2.5">
            <div><span class="font-bold text-slate-500">Buyer:</span> <span class="font-bold text-slate-900">${this.esc(h.partyName)}</span></div>
            <div><span class="font-bold text-slate-500">State / City:</span> <span class="text-slate-800">${this.esc([h.dlyCity, h.state].filter(x => x && x !== '-').join(', ') || '—')}</span></div>
            <div><span class="font-bold text-slate-500">Transport / LR:</span> <span class="text-slate-800">${this.esc([h.transport, h.lrNo, h.truckNo].filter(Boolean).join(' • ') || '—')}</span></div>
            <div><span class="font-bold text-slate-500">PO / Order:</span> <span class="font-mono font-bold text-slate-800">${this.esc(h.porefno)}</span></div>
            ${!isExp ? `<div class="sm:col-span-2 flex flex-wrap gap-3 text-[10.5px] font-semibold text-slate-700 pt-1 border-t border-slate-200">
              <span>Taxable: ₹${this.fmtAmt(h.totalAmt)}</span>
              ${h.cgstAmt > 0 ? `<span>CGST: ₹${this.fmtAmt(h.cgstAmt)}</span>` : ''}
              ${h.sgstAmt > 0 ? `<span>SGST: ₹${this.fmtAmt(h.sgstAmt)}</span>` : ''}
              ${h.igstAmt > 0 ? `<span>IGST: ₹${this.fmtAmt(h.igstAmt)}</span>` : ''}
              ${h.roundOff ? `<span>Round: ₹${this.fmtAmt(h.roundOff)}</span>` : ''}
              <span class="font-black text-slate-900">Net Invoice: ₹${this.fmtAmt(h.netAmt)}</span>
            </div>` : (h.inrRate > 0 ? `<div class="sm:col-span-2 text-[10.5px] font-semibold text-violet-800 pt-1 border-t border-slate-200">FX Rate: ₹${this.fmtAmt(h.inrRate)} • Est. INR: ${this.fmtInr(h.totalAmt * h.inrRate)}</div>` : '')}
          </div>
          <div class="rounded-xl border border-slate-200 overflow-x-auto">
            <table class="w-full text-left text-[11px] erp-table">
              <thead><tr><th class="px-2 py-1.5">#</th><th class="px-2 py-1.5">Design No</th><th class="px-2 py-1.5">Quality / Color</th><th class="px-2 py-1.5">Bale No(s)</th><th class="px-2 py-1.5 text-right">Mtr</th><th class="px-2 py-1.5 text-right">Rate</th><th class="px-2 py-1.5 text-right">Amount</th></tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${d.lines.map(l => `<tr>
                  <td class="px-2 py-1.5 text-slate-500">${l.sno}</td>
                  <td class="px-2 py-1.5 font-mono font-bold text-sky-900">${this.esc(l.designNo)}</td>
                  <td class="px-2 py-1.5">${this.esc(l.fabricQlty)}${l.color ? ` <span class="text-slate-500">• ${this.esc(l.color)}</span>` : ''}</td>
                  <td class="px-2 py-1.5 font-mono text-[10px] max-w-[200px] truncate" title="${this.escAttr(l.baleNo)}">${this.esc(l.baleNo)}</td>
                  <td class="px-2 py-1.5 text-right font-black tabular-nums">${this.fmtM(l.mtr)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${isExp ? `FX ${this.fmtAmt(l.rate)}` : `₹${this.fmtAmt(l.rate)}`}</td>
                  <td class="px-2 py-1.5 text-right font-bold tabular-nums">${isExp ? `FX ${this.fmtAmt(l.amount)}` : `₹${this.fmtAmt(l.amount)}`}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        `;
      } else {
        const t = d.totals;
        const pct = d.ordQty > 0 ? Math.round((t.totalMtr / d.ordQty) * 1000) / 10 : null;
        sub.textContent = `${t.invCount} invoices • ${t.buyerCount} buyers${d.merchandiser ? ` • Merch: ${d.merchandiser}` : ''}`;
        body.innerHTML = `
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="p-2.5 rounded-lg bg-sky-50 border border-sky-200"><div class="text-[9.5px] font-bold uppercase text-sky-800">Total Sold</div><div class="text-base font-black text-slate-900 tabular-nums">${this.fmtM(t.totalMtr)} m</div></div>
            <div class="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200"><div class="text-[9.5px] font-bold uppercase text-emerald-800">Domestic</div><div class="text-base font-black text-emerald-900 tabular-nums">${this.fmtM(t.domMtr)} m</div><div class="text-[10px] text-emerald-800">${this.fmtInr(t.domAmt)}</div></div>
            <div class="p-2.5 rounded-lg bg-violet-50 border border-violet-200"><div class="text-[9.5px] font-bold uppercase text-violet-800">Export</div><div class="text-base font-black text-violet-900 tabular-nums">${this.fmtM(t.expMtr)} m</div><div class="text-[10px] text-violet-800">${t.expFxAmt > 0 ? `FX ${this.fmtAmt(t.expFxAmt)}` : '—'}</div></div>
            <div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[9.5px] font-bold uppercase text-slate-500">Order Qty</div><div class="text-base font-black text-slate-900 tabular-nums">${d.ordQty > 0 ? `${this.fmtM(d.ordQty)} m` : '—'}</div><div class="text-[10px] text-slate-600">${pct !== null ? `${pct}% sold` : ''}</div></div>
          </div>
          <div class="rounded-xl border border-slate-200 overflow-x-auto max-h-[55vh]">
            <table class="w-full text-left text-[11px] erp-table">
              <thead><tr><th class="px-2 py-1.5">Invoice #</th><th class="px-2 py-1.5">Date</th><th class="px-2 py-1.5">Mode</th><th class="px-2 py-1.5">Buyer</th><th class="px-2 py-1.5">GRA</th><th class="px-2 py-1.5 text-right">Mtr</th><th class="px-2 py-1.5 text-right">Rate</th><th class="px-2 py-1.5 text-right">Amount</th></tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${d.lines.map(l => {
                  const isExp = l.invMode === 'Export';
                  return `<tr onclick="FinishedSales.openDetail('${this.escAttr(l.invNoFull)}', '')" class="hover:bg-indigo-50/50 cursor-pointer">
                    <td class="px-2 py-1.5 font-mono font-bold text-slate-900">${this.esc(l.invNoFull)}</td>
                    <td class="px-2 py-1.5 tabular-nums">${this.esc(l.invDate)}</td>
                    <td class="px-2 py-1.5"><span class="px-1.5 py-0.5 rounded border text-[9px] font-bold ${isExp ? 'bg-violet-50 text-violet-800 border-violet-200' : 'bg-emerald-50 text-emerald-800 border-emerald-200'}">${isExp ? 'EXP' : 'DOM'}</span></td>
                    <td class="px-2 py-1.5">${this.esc(l.partyName)}</td>
                    <td class="px-2 py-1.5 font-mono text-[10px]">${l.graNo > 0 ? l.graNo : '—'}</td>
                    <td class="px-2 py-1.5 text-right font-black tabular-nums">${this.fmtM(l.mtr)}</td>
                    <td class="px-2 py-1.5 text-right tabular-nums">${isExp ? `FX ${this.fmtAmt(l.rate)}` : `₹${this.fmtAmt(l.rate)}`}</td>
                    <td class="px-2 py-1.5 text-right font-bold tabular-nums">${isExp ? `FX ${this.fmtAmt(l.amount)}` : `₹${this.fmtAmt(l.amount)}`}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    } catch (err) {
      body.innerHTML = `<div class="py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  async exportCsv() {
    const btn = document.getElementById('fin-trf-export-btn');
    const prev = btn ? btn.textContent : 'CSV';
    if (btn) { btn.disabled = true; btn.textContent = 'CSV…'; }
    try {
      const qs = this.buildParams({ page: 1, limit: 50000, exportCsv: true });
      const res = await fetch(`/api/finished/sales?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'CSV export failed');
      const rows = json.rows || [];
      if (!rows.length) {
        alert('No Sales Delivery rows to export for the current filters.');
        return;
      }
      const ce = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      let lines;
      if (this.viewMode === 'design') {
        lines = [['DesignNo', 'Merchandiser', 'OrderNo', 'TopBuyer', 'BuyerCount', 'Quality', 'Invoices', 'TotalSoldMtr', 'DomesticMtr', 'ExportMtr', 'DomesticAmtINR', 'ExportAmtFX', 'ExportAmtInrEst', 'AvgDomRate', 'FirstSaleDate', 'LastSaleDate'].map(ce).join(',')];
        rows.forEach(r => lines.push([r.designNo, r.merchandiser, r.porefno, r.topBuyer, r.buyerCount, r.fabricQlty, r.invCount, r.totalMtr, r.domMtr, r.expMtr, r.domAmt, r.expFxAmt, r.expInrEstAmt, r.avgDomRate, r.firstSaleDate, r.lastSaleDate].map(ce).join(',')));
      } else {
        lines = [['InvoiceNo', 'InvoiceDate', 'Year', 'Mode', 'InvoiceType', 'DesignNo', 'Merchandiser', 'OrderNo', 'Buyer', 'City', 'State', 'Quality', 'Color', 'GRANo', 'BaleCount', 'BaleNos', 'SoldMtr', 'Rate', 'LineAmount', 'FXToINR', 'LineAmtInrEst', 'InvoiceNetAmt', 'EWayBill', 'Transport', 'Remarks'].map(ce).join(',')];
        rows.forEach(r => lines.push([r.invNoFull, r.invDate, r.year_id, r.invMode, r.invoiceCap, r.designNo, r.merchandiser, r.porefno, r.partyName, r.dlyCity, r.state, r.fabricQlty, r.color, r.graNo, r.toBale, r.baleNo, r.mtr, r.rate, r.amount, r.inrRate, r.amtInrEst, r.invNetAmt, r.ewayBill, r.transport, r.remarks].map(ce).join(',')));
      }
      const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `finished_sales_delivery_${this.viewMode}_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`CSV export failed: ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = prev; }
    }
  }
};

document.addEventListener('DOMContentLoaded', () => FinishedSales.init());
