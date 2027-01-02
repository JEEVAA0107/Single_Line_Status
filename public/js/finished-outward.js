const FinishedOutward = {
  rows: [],
  summary: {},
  totalMatched: 0,
  filteredTotalDcs: 0,
  filteredTotalPcs: 0,
  filteredTotalMtr: 0,
  page: 1,
  limit: 100,
  totalPages: 1,
  dcType: 'ALL',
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
    const n = Number(v) || 0;
    return n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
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

  dcTypeShort(t) {
    const k = String(t || '').trim().toLowerCase();
    if (k === 'process delivery') return 'PD';
    if (k === 'mill delivery') return 'MD';
    if (k === 'ho transfer') return 'HO';
    if (k === 'lot transfer') return 'LOT';
    if (k === 'process return') return 'PR';
    if (k === 'weaver return') return 'WR';
    if (k === 'purchase return') return 'PURR';
    return String(t || '-').slice(0, 4).toUpperCase();
  },

  dcTypeBadgeCls(t) {
    const k = String(t || '').trim().toLowerCase();
    if (k === 'process delivery') return 'bg-amber-50 text-amber-900 border-amber-200';
    if (k === 'mill delivery') return 'bg-sky-50 text-sky-800 border-sky-200';
    if (k === 'ho transfer' || k === 'lot transfer') return 'bg-violet-50 text-violet-800 border-violet-200';
    if (k.includes('return')) return 'bg-rose-50 text-rose-800 border-rose-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  },

  init() {
    this.prefetchCount();
  },

  async prefetchCount() {
    try {
      const res = await fetch('/api/finished/outward?page=1&limit=100');
      const json = await res.json();
      if (json.success && json.summary) {
        const pill = document.getElementById('fin-out-count-pill');
        if (pill) pill.textContent = `${this.fmtN(json.summary.totalDcs)}`;
      }
    } catch {}
  },

  async loadFilterOptions() {
    if (this.optionsLoaded) return;
    try {
      const res = await fetch('/api/finished/outward/filters');
      const json = await res.json();
      if (!json.success || !json.data) return;
      const d = json.data;
      this.populateSelect('out-filter-year', d.yearIds || [], 'All Years', 'ALL');
      this.populateSelect('out-filter-party', d.parties || [], 'All Parties / Mills', 'All');
      this.populateSelect('out-filter-merch', d.merchandisers || [], 'All Merch', 'All');
      this.optionsLoaded = true;
    } catch (err) {
      console.error('Finished outward filter options error:', err);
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

  setDcType(val) {
    const next = val || 'ALL';
    this.dcType = (this.dcType === next && next !== 'ALL') ? 'ALL' : next;
    const sel = document.getElementById('out-filter-dctype');
    if (sel) sel.value = this.dcType;
    this.loadData(1);
  },

  onSortChange() {
    const sel = document.getElementById('out-sort-by');
    this.sortBy = sel ? sel.value : 'date_desc';
    this.loadData(1);
  },

  onLimitChange() {
    const sel = document.getElementById('out-page-limit');
    this.limit = sel ? Number(sel.value) || 100 : 100;
    this.loadData(1);
  },

  resetAll() {
    if (typeof FinishedSection !== 'undefined' && FinishedSection.syncSearchQuery) FinishedSection.syncSearchQuery('');
    else { const s = document.getElementById('fin-design-search'); if (s) s.value = ''; }
    const c = document.getElementById('out-filter-cat'); if (c) c.value = 'ALL';
    const y = document.getElementById('out-filter-year'); if (y) y.value = 'ALL';
    const p = document.getElementById('out-filter-party'); if (p) p.value = 'All';
    const m = document.getElementById('out-filter-merch'); if (m) m.value = 'All';
    const t = document.getElementById('out-filter-dctype'); if (t) t.value = 'ALL';
    const sb = document.getElementById('out-sort-by'); if (sb) sb.value = 'date_desc';
    const fd = document.getElementById('out-from-date'); if (fd) fd.value = '';
    const td = document.getElementById('out-to-date'); if (td) td.value = '';
    this.dcType = 'ALL';
    this.sortBy = 'date_desc';
    this.loadData(1);
  },

  buildParams({ page = 1, limit = 100, forceRefresh = false, exportCsv = false } = {}) {
    const q = (document.getElementById('fin-design-search')?.value || (typeof FinishedSection !== 'undefined' ? FinishedSection.designQuery : '') || '').trim();
    const p = new URLSearchParams({
      fromDate: document.getElementById('out-from-date')?.value || '',
      toDate: document.getElementById('out-to-date')?.value || '',
      designQuery: q,
      orderCategory: document.getElementById('out-filter-cat')?.value || 'ALL',
      yearId: document.getElementById('out-filter-year')?.value || 'ALL',
      partyName: document.getElementById('out-filter-party')?.value || 'All',
      merchandiser: document.getElementById('out-filter-merch')?.value || 'All',
      dcType: this.dcType || 'ALL',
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
      const lim = Number(document.getElementById('out-page-limit')?.value || this.limit || 100);
      const qs = this.buildParams({ page, limit: lim, forceRefresh });
      const res = await fetch(`/api/finished/outward?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load finished outward data');

      this.loaded = true;
      this.rows = json.rows || [];
      this.summary = json.summary || {};
      this.totalMatched = json.totalMatched || 0;
      this.filteredTotalDcs = json.filteredTotalDcs || 0;
      this.filteredTotalPcs = json.filteredTotalPcs || 0;
      this.filteredTotalMtr = json.filteredTotalMtr || 0;
      this.page = json.page || 1;
      this.limit = json.limit || lim;
      this.totalPages = json.totalPages || 1;

      const pill = document.getElementById('fin-out-count-pill');
      if (pill) pill.textContent = `${this.fmtN(this.summary.totalDcs)}`;

      this.renderKpis(this.summary);
      this.renderPills(this.summary);
      this.renderPagination(json);
      this.renderTable();
    } catch (err) {
      if (seq !== this._seq) return;
      const msg = 'Unable to load Finished Outward records. Please try again.';
      const tb = document.getElementById('out-tbody');
      if (tb) tb.innerHTML = `<tr><td colspan="11" class="px-4 py-8 text-center text-rose-700 font-semibold">${msg} <button type="button" onclick="FinishedOutward.loadData(${page}, true)" class="ml-2 underline">Retry</button></td></tr>`;
      const mob = document.getElementById('out-mobile-cards');
      if (mob) mob.innerHTML = `<div class="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-rose-800 text-xs font-semibold">${msg}</div>`;
      console.error('Finished outward load error:', err);
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(s) {
    document.getElementById('kpi-out-all-dcs').textContent = `${this.fmtN(s.totalDcs)} DCs`;
    document.getElementById('kpi-out-all-mtr').textContent = `${this.fmtM(s.totalMtr)} m`;
    document.getElementById('kpi-out-all-pcs').textContent = `${this.fmtN(s.totalPcs)} pcs`;
    document.getElementById('kpi-out-date-range').textContent = `Finished Outward • ${s.minDate || '—'} → ${s.maxDate || '—'}`;

    const pd = s.processDelivery || {};
    document.getElementById('kpi-out-pd-dcs').textContent = `${this.fmtN(pd.dcs)} DCs`;
    document.getElementById('kpi-out-pd-mtr').textContent = `${this.fmtM(pd.mtr)} m`;
    document.getElementById('kpi-out-pd-pcs').textContent = `${this.fmtN(pd.pcs)} pcs`;

    const md = s.millDelivery || {};
    document.getElementById('kpi-out-md-dcs').textContent = `${this.fmtN(md.dcs)} DCs`;
    document.getElementById('kpi-out-md-mtr').textContent = `${this.fmtM(md.mtr)} m`;
    document.getElementById('kpi-out-md-pcs').textContent = `${this.fmtN(md.pcs)} pcs`;

    const trf = s.transfers || {};
    document.getElementById('kpi-out-trf-dcs').textContent = `${this.fmtN(trf.dcs)} DCs`;
    document.getElementById('kpi-out-trf-mtr').textContent = `${this.fmtM(trf.mtr)} m`;
    document.getElementById('kpi-out-trf-pcs').textContent = `${this.fmtN(trf.pcs)} pcs`;

    const rp = s.reprocessLinked || {};
    document.getElementById('kpi-out-rp-dcs').textContent = `${this.fmtN(rp.dcs)} DCs`;
    document.getElementById('kpi-out-rp-mtr').textContent = `${this.fmtM(rp.mtr)} m`;
    document.getElementById('kpi-out-rp-entries').textContent = `${this.fmtN(rp.entries)} returns`;
  },

  renderPills(s) {
    const wrap = document.getElementById('out-dctype-pills');
    const list = s.byDcType || [];
    const rp = s.reprocessLinked || {};
    if (wrap) {
      const pills = [
        `<button type="button" onclick="FinishedOutward.setDcType('ALL')" class="px-2.5 py-0.5 rounded-md ${this.dcType === 'ALL' ? 'font-bold bg-slate-900 text-white' : 'font-semibold bg-slate-100 text-slate-700 border border-slate-200'} cursor-pointer">All (${this.fmtN(s.totalDcs)} DCs)</button>`,
        `<button type="button" onclick="FinishedOutward.setDcType('REPROCESS_LINKED')" class="px-2.5 py-0.5 rounded-md ${this.dcType === 'REPROCESS_LINKED' ? 'font-bold bg-rose-700 text-white' : 'font-semibold bg-rose-50 text-rose-800 border border-rose-300'} cursor-pointer" title="Outgoing DCs that came back as Reprocess Inward">⇄ Reprocess Linked (${this.fmtN(rp.dcs)})</button>`,
        ...list.map(it => {
          const isAct = this.dcType === it.dcType;
          const cls = isAct
            ? 'font-bold bg-amber-600 text-white'
            : `font-semibold ${this.dcTypeBadgeCls(it.dcType)} border`;
          return `<button type="button" onclick="FinishedOutward.setDcType('${this.escAttr(it.dcType)}')" class="px-2.5 py-0.5 rounded-md ${cls} cursor-pointer" title="${this.fmtM(it.mtr)} m • ${this.fmtN(it.pcs)} pcs">${this.esc(it.dcType)} (${this.fmtN(it.dcs)})</button>`;
        })
      ];
      wrap.innerHTML = pills.join('');
    }
    const mtrBadge = document.getElementById('out-filtered-mtr');
    if (mtrBadge) mtrBadge.textContent = `Total: ${this.fmtM(this.filteredTotalMtr)} m • ${this.fmtN(this.filteredTotalPcs)} pcs`;
    const meta = document.getElementById('out-result-meta');
    if (meta) meta.textContent = `${this.fmtN(this.filteredTotalDcs)} DCs • ${this.fmtN(this.totalMatched)} lots`;
  },

  renderPagination(json) {
    const total = Number(json.totalMatched) || 0;
    const lim = Number(json.limit) || 100;
    const start = total === 0 ? 0 : ((this.page - 1) * lim) + 1;
    const end = Math.min(total, this.page * lim);
    document.getElementById('out-page-range').textContent = `Showing ${this.fmtN(start)} – ${this.fmtN(end)} of ${this.fmtN(total)} DC-lot rows`;
    const txt = `Page ${this.fmtN(this.page)} / ${this.fmtN(this.totalPages)}`;
    document.getElementById('out-page-ind').textContent = txt;
    document.getElementById('out-page-ind-bot').textContent = txt;
    const disP = this.page <= 1;
    const disN = this.page >= this.totalPages;
    ['out-btn-first', 'out-btn-prev', 'out-btn-prev-bot'].forEach(id => { const el = document.getElementById(id); if (el) el.disabled = disP; });
    ['out-btn-next', 'out-btn-last', 'out-btn-next-bot'].forEach(id => { const el = document.getElementById(id); if (el) el.disabled = disN; });
  },

  renderTable() {
    const tbody = document.getElementById('out-tbody');
    const tfoot = document.getElementById('out-tfoot');
    const mob = document.getElementById('out-mobile-cards');
    if (!this.rows.length) {
      const empty = 'No finished cloth outward records found for the selected filters.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tfoot) {
      const totPcs = this.rows.reduce((s, r) => s + (Number(r.pcs) || 0), 0);
      const totMtr = this.rows.reduce((s, r) => s + (Number(r.mtr) || 0), 0);
      const totReproc = this.rows.reduce((s, r) => s + (r.isReprocessOut ? (Number(r.reprocMtr) || 0) : 0), 0);
      tfoot.innerHTML = `
        <tr>
          <td colspan="7" class="px-2 py-2 text-amber-950">PAGE TOTAL (${this.rows.length} DCs)${this.totalMatched > this.rows.length ? ` • Filtered: ${this.fmtN(this.totalMatched)} DCs` : ''}</td>
          <td class="px-1 py-2 text-right tabular-nums">${this.fmtN(totPcs)}</td>
          <td class="px-1 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtM(totMtr)} m</td>
          <td class="px-1.5 py-2 text-rose-800 whitespace-nowrap">${totReproc > 0 ? `⇄ ${this.fmtM(totReproc)} m` : '—'}</td>
          <td></td>
        </tr>`;
    }

    if (tbody) {
      tbody.innerHTML = this.rows.map((r, idx) => {
        const dcShort = this.dcTypeShort(r.dcType);
        const yrShort = this.shortYear(r.year_id);
        const designChanged = r.inwDesignNo && r.inwDesignNo !== '-' && r.designNo && r.inwDesignNo !== r.designNo;
        const procTxt = r.processType || r.processDetail || '';
        const rpHtml = r.isReprocessOut
          ? `<div class="leading-tight" title="Came back as Reprocess Inward: ${this.esc(r.reprocRefText)} (${this.esc(r.reprocLatestDate)})">
               <span class="inline-block px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-300 text-[9px] font-extrabold whitespace-nowrap">⇄ Returned ${this.fmtM(r.reprocMtr)}m</span>
               <div class="fin-trunc text-[9px] text-rose-700 font-semibold mt-0.5">${this.esc(r.reprocRefText)}</div>
             </div>`
          : '<span class="text-slate-300">—</span>';
        return `
          <tr class="hover:bg-amber-50/40 transition-colors cursor-pointer" onclick="FinishedOutward.openRowModal(${idx})">
            <td>
              <div class="fin-trunc font-extrabold text-slate-900" title="${this.esc(r.dcNoFull)}">${this.esc(r.dcNoFull)}</div>
              <div class="fin-trunc text-[9.5px] text-slate-500">${this.esc(r.dcDate)}</div>
            </td>
            <td title="${this.esc(r.dcType)} • ${this.esc(r.year_id)}">
              <div><span class="inline-block px-1.5 py-0.5 rounded border text-[9.5px] font-extrabold ${this.dcTypeBadgeCls(r.dcType)}">${this.esc(dcShort)}</span></div>
              <div class="fin-trunc text-[9.5px] text-slate-400 mt-0.5">${this.esc(yrShort)}</div>
            </td>
            <td>
              <div class="fin-trunc font-extrabold text-indigo-700" title="${this.esc(r.designNo || '-')}">${this.esc(r.designNo || '-')}</div>
              ${designChanged
                ? `<div class="fin-trunc text-[9px] font-bold text-violet-700" title="From: ${this.esc(r.inwDesignNo)}">← ${this.esc(r.inwDesignNo)}</div>`
                : `<div class="fin-trunc text-[9.5px] text-slate-500" title="${this.esc(r.vOrder || '-')}">${this.esc(r.vOrder || '-')}</div>`}
            </td>
            <td>
              ${r.merchandiser ? `<span class="fin-trunc font-bold text-slate-800" title="${this.esc(r.merchandiser)}">${this.esc(r.merchandiser)}</span>` : '<span class="text-slate-300">—</span>'}
            </td>
            <td>
              <span class="fin-trunc font-medium text-slate-800" title="${this.esc(r.partyName || '-')}">${this.esc(r.partyName || '-')}</span>
            </td>
            <td>
              <div class="fin-trunc font-medium text-slate-800" title="${this.esc(r.fabricName || '-')}">${this.esc(r.fabricName || '-')}</div>
              <div class="fin-trunc text-[9.5px] text-slate-400" title="Lot: ${this.esc(r.lotNo || '-')}">Lot: ${this.esc(r.lotNo || '-')}</div>
            </td>
            <td>
              ${procTxt ? `<span class="fin-trunc text-[10px] text-slate-700 font-medium" title="${this.esc(procTxt)}">${this.esc(procTxt)}</span>` : '<span class="text-slate-300">—</span>'}
            </td>
            <td class="text-right tabular-nums font-semibold whitespace-nowrap">${this.fmtN(r.pcs)}</td>
            <td class="text-right tabular-nums font-extrabold text-amber-800 whitespace-nowrap">${this.fmtM(r.mtr)}</td>
            <td>${rpHtml}</td>
            <td>
              ${r.remarks && r.remarks !== '/' ? `<div class="fin-trunc text-slate-700" title="${this.esc(r.remarks)}">${this.esc(r.remarks)}</div>` : ''}
              ${r.userName ? `<div class="fin-trunc text-[9.5px] text-slate-400" title="${this.esc(r.userName)}">${this.esc(r.userName)}</div>` : (!r.remarks || r.remarks === '/' ? '<span class="text-slate-300">—</span>' : '')}
            </td>
          </tr>`;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = this.rows.map((r, idx) => `
        <div class="bg-white rounded-xl border border-amber-200/80 p-3 shadow-2xs space-y-1.5 cursor-pointer" onclick="FinishedOutward.openRowModal(${idx})">
          <div class="flex items-center justify-between gap-2">
            <span class="font-black text-slate-900 text-xs">${this.esc(r.dcNoFull)} • ${this.esc(r.dcDate)}</span>
            <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${this.dcTypeBadgeCls(r.dcType)}">${this.esc(r.dcType)}</span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="font-extrabold text-indigo-700 text-xs">${this.esc(r.designNo || '-')}</span>
            <span class="font-black text-amber-800 text-sm tabular-nums">${this.fmtM(r.mtr)} m (${this.fmtN(r.pcs)} pcs)</span>
          </div>
          <div class="text-[11px] text-slate-700 font-medium truncate">${this.esc(r.partyName || '-')}</div>
          <div class="text-[10px] text-slate-500 flex flex-wrap gap-2">
            ${r.merchandiser ? `<span class="font-bold text-slate-700">Merch: ${this.esc(r.merchandiser)}</span>` : ''}
            <span>Lot: ${this.esc(r.lotNo || '-')}</span>
            ${r.isReprocessOut ? `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-300 font-bold">⇄ Returned ${this.fmtM(r.reprocMtr)}m</span>` : ''}
          </div>
        </div>`).join('');
    }
  },

  openRowModal(idx) {
    const r = this.rows[idx];
    if (!r) return;
    this.openDetailByDc(r.dcNoFull, r.designNo || '', r.lotNo || '');
  },

  async openDetailByDc(dcNoFull, designNo = '', lotNo = '') {
    if (!dcNoFull || dcNoFull === '-') return;
    const modal = document.getElementById('fin-detail-modal');
    const title = document.getElementById('fin-modal-title');
    const sub = document.getElementById('fin-modal-sub');
    const jLink = document.getElementById('fin-modal-journey-link');
    const body = document.getElementById('fin-modal-body');

    modal?.classList.remove('hidden');
    if (title) title.textContent = `Outward DC ${dcNoFull}`;
    if (sub) sub.textContent = 'Loading outward piece details & reprocess return trace...';
    if (jLink) {
      jLink.href = designNo ? `/order/${encodeURIComponent(designNo)}` : '/';
      jLink.classList.toggle('hidden', !designNo);
    }
    if (body) body.innerHTML = '<div class="py-10 text-center text-slate-400 text-xs">Loading outward delivery details...</div>';

    try {
      const qs = new URLSearchParams({ dcNoFull });
      if (designNo) qs.set('designNo', designNo);
      if (lotNo) qs.set('lotNo', lotNo);
      const res = await fetch(`/api/finished/outward/detail?${qs.toString()}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'Failed to load outward detail');
      const d = json.data;
      const h = d.header || {};
      const t = d.totals || {};
      const pieces = d.pieces || [];
      const linked = d.linkedInwards || [];
      const reprocMtr = linked.filter(x => /reprocess/i.test(x.inwType)).reduce((s, x) => s + (Number(x.mtr) || 0), 0);

      if (title) title.textContent = `Outward DC ${d.dcNoFull} • ${h.dcType || 'Delivery'}`;
      if (sub) sub.textContent = `${h.designNo || '-'} • ${h.partyName || '-'} • ${h.dcDate || '-'}`;
      if (jLink && h.designNo && h.designNo !== '-') {
        jLink.href = `/order/${encodeURIComponent(h.designNo)}`;
        jLink.classList.remove('hidden');
      }

      if (body) {
        body.innerHTML = `
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="rounded-xl border border-amber-200 bg-amber-50 p-2.5">
              <div class="text-[10px] font-bold uppercase text-amber-800">Outward Mtr</div>
              <div class="text-sm font-black text-amber-950 tabular-nums">${this.fmtM(t.mtr)} m</div>
            </div>
            <div class="rounded-xl border border-indigo-200 bg-indigo-50 p-2.5">
              <div class="text-[10px] font-bold uppercase text-indigo-800">Pieces</div>
              <div class="text-sm font-black text-indigo-950 tabular-nums">${this.fmtN(t.pcs)}</div>
            </div>
            <div class="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <div class="text-[10px] font-bold uppercase text-slate-500">DC Type</div>
              <div class="text-sm font-black text-slate-900 truncate">${this.esc(h.dcType || '-')}</div>
            </div>
            <div class="rounded-xl border ${linked.length ? 'border-rose-300 bg-rose-50' : 'border-slate-200 bg-slate-50'} p-2.5">
              <div class="text-[10px] font-bold uppercase ${linked.length ? 'text-rose-800' : 'text-slate-500'}">Linked Returns</div>
              <div class="text-sm font-black ${linked.length ? 'text-rose-800' : 'text-slate-700'} tabular-nums">${linked.length ? `${linked.length} (${this.fmtM(reprocMtr || linked.reduce((s, x) => s + x.mtr, 0))} m)` : 'None yet'}</div>
            </div>
          </div>

          <div class="rounded-xl border ${linked.length ? 'border-rose-200' : 'border-slate-200'} overflow-hidden bg-white">
            <div class="px-3 py-2 ${linked.length ? 'bg-rose-50 border-b border-rose-200' : 'bg-slate-50 border-b border-slate-200'} flex flex-wrap items-center justify-between gap-2">
              <span class="font-bold ${linked.length ? 'text-rose-900' : 'text-slate-800'}">Linked Inward / Reprocess Return Trace</span>
              <span class="text-[10.5px] font-bold ${linked.length ? 'text-rose-700' : 'text-slate-400'}">${linked.length} matching return${linked.length === 1 ? '' : 's'}</span>
            </div>
            ${linked.length === 0 ? `<div class="px-3 py-3 text-slate-400 text-[11px]">No inward or reprocess return entry linked to this outward DC yet.</div>` : `
            <div class="overflow-x-auto">
              <table class="w-full text-left text-[11px]">
                <thead class="bg-slate-50 border-b border-slate-200 text-[9.5px] uppercase text-slate-500">
                  <tr>
                    <th class="px-2.5 py-1.5">Ref #</th>
                    <th class="px-2.5 py-1.5">Inw Date</th>
                    <th class="px-2.5 py-1.5">Inw Type</th>
                    <th class="px-2.5 py-1.5">Design / Lot</th>
                    <th class="px-2.5 py-1.5">Party DC #</th>
                    <th class="px-2.5 py-1.5 text-right">Pcs</th>
                    <th class="px-2.5 py-1.5 text-right">Return Mtr</th>
                    <th class="px-2.5 py-1.5 text-right">Rate</th>
                    <th class="px-2.5 py-1.5">Remarks</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${linked.map(li => `
                    <tr class="hover:bg-rose-50/40">
                      <td class="px-2.5 py-1.5 font-extrabold text-slate-900">#${this.esc(li.refno)}</td>
                      <td class="px-2.5 py-1.5 text-slate-600 whitespace-nowrap">${this.esc(li.inwDate)}</td>
                      <td class="px-2.5 py-1.5"><span class="px-1.5 py-0.5 rounded border text-[9.5px] font-bold bg-rose-50 text-rose-800 border-rose-200">${this.esc(li.inwType)}</span></td>
                      <td class="px-2.5 py-1.5">${this.esc(li.designNo)} • <span class="text-slate-500">${this.esc(li.lotNo)}</span></td>
                      <td class="px-2.5 py-1.5 text-slate-700">${this.esc(li.partyDcNo)}</td>
                      <td class="px-2.5 py-1.5 text-right tabular-nums">${this.fmtN(li.pcs)}</td>
                      <td class="px-2.5 py-1.5 text-right tabular-nums font-bold text-rose-800">${this.fmtM(li.mtr)} m</td>
                      <td class="px-2.5 py-1.5 text-right tabular-nums">${li.rate > 0 ? this.fmtM(li.rate) : '—'}</td>
                      <td class="px-2.5 py-1.5 text-slate-600">${this.esc(li.remarks || '—')}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>`}
          </div>

          <div class="rounded-xl border border-slate-200 overflow-hidden bg-white">
            <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span class="font-bold text-slate-800">DC Header &amp; Process Instructions</span>
              <span class="text-[10.5px] text-slate-500">${this.esc(h.year_id || '')}${h.vehicleNo ? ` • Vehicle: ${this.esc(h.vehicleNo)}` : ''}${h.userName ? ` • By: ${this.esc(h.userName)}` : ''}</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px bg-slate-200 text-[11px]">
              <div class="bg-white px-3 py-2"><div class="text-[9.5px] font-bold uppercase text-slate-400">Party / Mill</div><div class="font-semibold text-slate-800 mt-0.5">${this.esc(h.partyName || '-')}</div></div>
              <div class="bg-white px-3 py-2"><div class="text-[9.5px] font-bold uppercase text-slate-400">Fabric</div><div class="font-semibold text-slate-800 mt-0.5">${this.esc(h.fabricName || '-')}</div></div>
              <div class="bg-white px-3 py-2"><div class="text-[9.5px] font-bold uppercase text-slate-400">Order / Source Design</div><div class="font-semibold text-slate-800 mt-0.5">${this.esc(h.vOrder || '-')} • From: ${this.esc(h.inwDesignNo || '-')}</div></div>
              <div class="bg-white px-3 py-2 sm:col-span-2 lg:col-span-3"><div class="text-[9.5px] font-bold uppercase text-slate-400">Process Instructions</div><div class="font-semibold text-slate-800 mt-0.5">${this.esc(h.processType || h.processDetail || '—')}</div></div>
            </div>
          </div>

          <div class="rounded-xl border border-slate-200 overflow-hidden bg-white">
            <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <span class="font-bold text-slate-800">Dispatched Pieces (${pieces.length})</span>
              <span class="text-[10.5px] font-bold text-amber-800 tabular-nums">Total: ${this.fmtM(t.mtr)} m</span>
            </div>
            <div class="overflow-x-auto max-h-72">
              <table class="w-full text-left text-[10.5px]">
                <thead class="bg-slate-50 sticky top-0 border-b border-slate-200 text-[9.5px] uppercase text-slate-500">
                  <tr>
                    <th class="px-2 py-1.5">Sno</th>
                    <th class="px-2 py-1.5">Piece #</th>
                    <th class="px-2 py-1.5">Lot #</th>
                    <th class="px-2 py-1.5 text-right">Mtr</th>
                    <th class="px-2 py-1.5 text-right">Fold Mtr</th>
                    <th class="px-2 py-1.5">Shrink</th>
                    <th class="px-2 py-1.5 text-right">Rate</th>
                    <th class="px-2 py-1.5">Remarks</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${pieces.map(pc => `
                    <tr class="hover:bg-slate-50">
                      <td class="px-2 py-1 text-slate-500">${this.esc(pc.sno)}</td>
                      <td class="px-2 py-1 font-bold text-slate-900">${this.esc(pc.pcNo)}</td>
                      <td class="px-2 py-1 text-slate-600">${this.esc(pc.lotNo)}</td>
                      <td class="px-2 py-1 text-right tabular-nums font-bold text-amber-800">${this.fmtM(pc.mtr)}</td>
                      <td class="px-2 py-1 text-right tabular-nums text-slate-600">${this.fmtM(pc.foldMtr)}</td>
                      <td class="px-2 py-1 text-slate-500">${this.esc(pc.shrinkage)}</td>
                      <td class="px-2 py-1 text-right tabular-nums">${pc.rate > 0 ? this.fmtM(pc.rate) : (pc.rateMtr > 0 ? this.fmtM(pc.rateMtr) : '—')}</td>
                      <td class="px-2 py-1 text-slate-600">${this.esc(pc.remarks || '—')}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>`;
      }
    } catch (err) {
      if (body) body.innerHTML = `<div class="py-8 text-center text-rose-700 text-xs font-semibold">Unable to load outward DC details.</div>`;
      console.error('Finished outward detail error:', err);
    }
  },

  async exportCsv() {
    const btn = document.getElementById('fin-trf-export-btn');
    const prevTxt = btn ? btn.textContent : 'CSV';
    if (btn) { btn.disabled = true; btn.textContent = 'CSV…'; }
    try {
      const qs = this.buildParams({ page: 1, limit: 50000, exportCsv: true });
      const res = await fetch(`/api/finished/outward?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'CSV export failed');
      const rows = json.rows || [];
      if (!rows.length) {
        alert('No Finished Cloth Outward rows to export for the current filters.');
        return;
      }
      const ce = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const headers = [
        'DCNo', 'Date', 'Year', 'DCType', 'DesignNo', 'FromDesignNo', 'Merchandiser', 'VOrder',
        'PartyName', 'LotNo', 'FabricName', 'ProcessType', 'Pcs', 'OutwardMtr', 'FoldMtr',
        'ReprocessLinked', 'ReprocessReturnCount', 'ReprocessReturnMtr', 'ReprocessRefs', 'VehicleNo', 'Remarks', 'UserName'
      ];
      const lines = [headers.map(ce).join(',')];
      for (const r of rows) {
        lines.push([
          r.dcNoFull, r.dcDate, r.year_id, r.dcType, r.designNo, r.inwDesignNo, r.merchandiser || '', r.vOrder,
          r.partyName, r.lotNo, r.fabricName, r.processType || r.processDetail || '', r.pcs, r.mtr, r.foldMtr,
          r.isReprocessOut ? 'Yes' : 'No', r.reprocCount || 0, r.reprocMtr || 0, r.reprocRefText || '',
          r.vehicleNo || '', r.remarks || '', r.userName || ''
        ].map(ce).join(','));
      }
      const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `finished_cloth_outward_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`CSV export failed: ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = prevTxt; }
    }
  }
};

document.addEventListener('DOMContentLoaded', () => FinishedOutward.init());
