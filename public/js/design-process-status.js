const ProcessDesignStatus = {
  tab: 'detail',
  status: 'ALL',
  page: 1,
  totalPages: 1,
  rows: [],
  groups: [],
  currentDetail: null,
  filtersPopulated: false,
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

  shortYear(y) {
    const m = String(y || '').trim().match(/^(\d{4})-(\d{4})$/);
    return m ? `${m[1].slice(2)}-${m[2].slice(2)}` : String(y || '-');
  },

  setLoading(flag) {
    const bar = document.getElementById('pds-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  init() {
    window.addEventListener('scroll', () => {
      document.getElementById('pds-scroll-top')?.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeModal();
    });
    const params = new URLSearchParams(window.location.search);
    const q = params.get('q') || params.get('design');
    if (q) {
      const el = document.getElementById('pds-search');
      if (el) el.value = q;
    }
    this.loadReport(1);
  },

  setTab(tab) {
    this.tab = (tab === 'buyer' || tab === 'merch') ? tab : 'detail';
    document.querySelectorAll('[data-pds-tab]').forEach(btn => {
      const act = btn.dataset.pdsTab === this.tab;
      btn.className = act
        ? 'px-2.5 py-1 rounded-md bg-slate-900 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2.5 py-1 rounded-md text-slate-700 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    });
    this.loadReport(1);
  },

  setStatus(st) {
    const next = st || 'ALL';
    this.status = (this.status === next && next !== 'ALL') ? 'ALL' : next;
    this.loadReport(1);
  },

  onSearch(e) {
    if (e) e.preventDefault();
    this.loadReport(1);
  },

  clearSearch() {
    const el = document.getElementById('pds-search');
    if (el) el.value = '';
    this.loadReport(1);
  },

  resetAll() {
    const ids = ['pds-search', 'pds-from-date', 'pds-to-date'];
    ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    ['pds-filter-org', 'pds-filter-year', 'pds-filter-ordtype', 'pds-filter-fabric', 'pds-filter-merch', 'pds-filter-party'].forEach(id => {
      const el = document.getElementById(id); if (el) el.value = 'ALL';
    });
    const sb = document.getElementById('pds-sort-by'); if (sb) sb.value = 'date_desc';
    this.status = 'ALL';
    this.loadReport(1);
  },

  buildParams({ page = 1, limit = 100, exportCsv = false, refresh = false } = {}) {
    const p = new URLSearchParams({
      tab: exportCsv ? 'detail' : this.tab,
      orgSh: document.getElementById('pds-filter-org')?.value || 'ALL',
      yearId: document.getElementById('pds-filter-year')?.value || 'ALL',
      ordType: document.getElementById('pds-filter-ordtype')?.value || 'ALL',
      fabricType: document.getElementById('pds-filter-fabric')?.value || 'ALL',
      merchandiser: document.getElementById('pds-filter-merch')?.value || 'ALL',
      partyName: document.getElementById('pds-filter-party')?.value || 'ALL',
      status: this.status || 'ALL',
      q: (document.getElementById('pds-search')?.value || '').trim(),
      fromDate: document.getElementById('pds-from-date')?.value || '',
      toDate: document.getElementById('pds-to-date')?.value || '',
      sortBy: document.getElementById('pds-sort-by')?.value || 'date_desc',
      page: String(Math.max(1, page)),
      limit: String(limit)
    });
    if (exportCsv) p.set('export', '1');
    if (refresh) p.set('refresh', '1');
    return p;
  },

  populateFilters(f) {
    if (this.filtersPopulated || !f) return;
    const fill = (id, list, label) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = `<option value="ALL">${label}</option>` + (list || []).map(v => `<option value="${this.escAttr(v)}">${this.esc(v)}</option>`).join('');
    };
    fill('pds-filter-year', f.yearIds, 'All Years');
    fill('pds-filter-ordtype', f.ordTypes, 'All Order Types');
    fill('pds-filter-fabric', f.fabricTypes, 'All Fabric');
    fill('pds-filter-merch', f.merchandisers, 'All Merch');
    fill('pds-filter-party', f.parties, 'All Buyers');
    this.filtersPopulated = true;
  },

  async loadReport(page = 1, forceRefresh = false) {
    const seq = ++this._seq;
    this.setLoading(true);
    try {
      const lim = Number(document.getElementById('pds-page-limit')?.value || 100);
      const qs = this.buildParams({ page, limit: lim, refresh: forceRefresh });
      const res = await fetch(`/api/process-design-status?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load process design status');

      this.populateFilters(json.filters);
      this.rows = json.rows || [];
      this.groups = json.groups || [];
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;

      this.renderKpis(json.summary || {});
      this.renderStatusPills(json.summary || {}, json.totalMatched || 0, json.queryTimeMs || 0);
      this.renderView(json);
    } catch (err) {
      if (seq !== this._seq) return;
      const tb = document.getElementById('pds-tbody');
      if (tb) tb.innerHTML = `<tr><td colspan="12" class="px-4 py-8 text-center text-rose-700 font-semibold">Unable to load Process Design Status. <button type="button" onclick="ProcessDesignStatus.loadReport(${page}, true)" class="ml-2 underline">Retry</button></td></tr>`;
      console.error('ProcessDesignStatus error:', err);
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  renderKpis(s) {
    document.getElementById('kpi-pds-orders').textContent = `${this.fmtN(s.totalOrders)} ord`;
    document.getElementById('kpi-pds-ord-mtr').textContent = `${this.fmtM(s.ordMtr)} m`;
    document.getElementById('kpi-pds-po-cnt').textContent = `${this.fmtN(s.withPo)} w/ PO`;
    document.getElementById('kpi-pds-date-range').textContent = `Process Status • ${s.minDate || '—'} → ${s.maxDate || '—'}`;

    document.getElementById('kpi-pds-grey-cnt').textContent = `${this.fmtN(s.withGrey)} ord`;
    document.getElementById('kpi-pds-grey-net').textContent = `${this.fmtM(s.greyNetDely)} m`;
    document.getElementById('kpi-pds-grey-rtn').textContent = `Rtn ${this.fmtM(s.greyRtn)} m`;
    document.getElementById('kpi-pds-grey-gross').textContent = `Gross sent: ${this.fmtM(s.greyDely)} m`;

    document.getElementById('kpi-pds-inw-cnt').textContent = `${this.fmtN(s.withInw)} ord`;
    document.getElementById('kpi-pds-inw-mtr').textContent = `${this.fmtM(s.prosInwd)} m`;
    document.getElementById('kpi-pds-inw-bal').textContent = `Bal ${this.fmtM(s.inwBal)} m`;
    document.getElementById('kpi-pds-final-dly').textContent = `Final Dly: ${this.fmtM(s.finalDely)} m`;

    document.getElementById('kpi-pds-insp-cnt').textContent = `${this.fmtN(s.withInsp)} ord`;
    document.getElementById('kpi-pds-pass-mtr').textContent = `${this.fmtM(s.passMtr)} m`;
    document.getElementById('kpi-pds-rtn-bit').textContent = `Rtn ${this.fmtM(s.rtnMtr)}`;
    document.getElementById('kpi-pds-sh-ex').textContent = `Bit: ${this.fmtM(s.bitMtr)} m • Sh: ${this.fmtM(s.shortMtr)} • Ex: ${this.fmtM(s.excesMtr)}`;

    const delCnt = (s.statusCounts && s.statusCounts.DELIVERED) || 0;
    document.getElementById('kpi-pds-del-cnt').textContent = `${this.fmtN(delCnt)} ord`;
    document.getElementById('kpi-pds-del-mtr').textContent = `${this.fmtM(s.buyDelyMtr)} m`;
    document.getElementById('kpi-pds-ord-bal').textContent = `Bal ${this.fmtM(s.ordBal)} m`;
  },

  statusBadgeCls(code) {
    if (code === 'DELIVERED') return 'bg-emerald-100 text-emerald-900 border-emerald-300';
    if (code === 'PART_DELIVERED') return 'bg-teal-50 text-teal-900 border-teal-200';
    if (code === 'INSPECTED') return 'bg-sky-50 text-sky-800 border-sky-200';
    if (code === 'RECEIVED') return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    if (code === 'GREY_SENT') return 'bg-amber-50 text-amber-900 border-amber-200';
    if (code === 'PO_RAISED') return 'bg-violet-50 text-violet-800 border-violet-200';
    return 'bg-slate-100 text-slate-600 border-slate-200';
  },

  renderStatusPills(s, totalMatched, ms) {
    const sc = s.statusCounts || {};
    const defs = [
      ['ALL', 'All', sc.ALL || 0, 'bg-slate-900 text-white'],
      ['DELIVERED', 'Delivered', sc.DELIVERED || 0, 'bg-emerald-700 text-white'],
      ['PART_DELIVERED', 'Part Delivered', sc.PART_DELIVERED || 0, 'bg-teal-700 text-white'],
      ['INSPECTED', 'Inspected', sc.INSPECTED || 0, 'bg-sky-700 text-white'],
      ['RECEIVED', 'Proc Received', sc.RECEIVED || 0, 'bg-indigo-700 text-white'],
      ['GREY_SENT', 'Grey Sent', sc.GREY_SENT || 0, 'bg-amber-600 text-white'],
      ['PO_RAISED', 'Process PO', sc.PO_RAISED || 0, 'bg-violet-700 text-white'],
      ['PENDING', 'Pending', sc.PENDING || 0, 'bg-slate-700 text-white']
    ];
    document.getElementById('pds-status-pills').innerHTML = defs.map(([k, lbl, cnt, act]) => `
      <button type="button" onclick="ProcessDesignStatus.setStatus('${k}')"
        class="px-2.5 py-0.5 rounded-md cursor-pointer transition-colors ${this.status === k ? `font-bold ${act}` : `font-semibold border ${this.statusBadgeCls(k)}`}">
        ${lbl} (${this.fmtN(cnt)})
      </button>`).join('');
    document.getElementById('pds-result-meta').textContent = `${this.fmtN(totalMatched)} ${this.tab === 'detail' ? 'designs' : 'groups'} • ${ms}ms`;
  },

  renderView(json) {
    const isDetail = this.tab === 'detail';
    document.getElementById('pds-pager-wrap')?.classList.toggle('hidden', !isDetail);
    document.getElementById('pds-group-wrap')?.classList.toggle('hidden', isDetail);
    const dw = document.getElementById('pds-detail-wrap');
    const mob = document.getElementById('pds-mobile-cards');
    if (dw) dw.className = isDetail ? 'hidden lg:block bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden' : 'hidden';
    if (mob) mob.className = isDetail ? 'lg:hidden space-y-2.5' : 'hidden';

    if (!isDetail) {
      this.renderGroupTable();
      return;
    }

    const total = Number(json.totalMatched) || 0;
    const lim = Number(json.limit) || 100;
    const start = total === 0 ? 0 : ((this.page - 1) * lim) + 1;
    const end = Math.min(total, this.page * lim);
    document.getElementById('pds-page-range').textContent = `Showing ${this.fmtN(start)} – ${this.fmtN(end)} of ${this.fmtN(total)} designs`;
    document.getElementById('pds-page-ind').textContent = `Page ${this.fmtN(this.page)} / ${this.fmtN(this.totalPages)}`;
    ['pds-btn-first', 'pds-btn-prev'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = this.page <= 1; });
    ['pds-btn-next', 'pds-btn-last'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = this.page >= this.totalPages; });

    this.renderDetailTable();
  },

  renderDetailTable() {
    const tbody = document.getElementById('pds-tbody');
    const mob = document.getElementById('pds-mobile-cards');
    if (!this.rows.length) {
      const empty = 'No design process status records match the selected filters.';
      if (tbody) tbody.innerHTML = `<tr><td colspan="12" class="px-4 py-10 text-center text-slate-400 text-xs">${empty}</td></tr>`;
      if (mob) mob.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">${empty}</div>`;
      return;
    }

    if (tbody) {
      tbody.innerHTML = this.rows.map((r, idx) => {
        const inspParts = [];
        if (r.passMtr > 0) inspParts.push(`<span class="text-emerald-700 font-bold">OK ${this.fmtM(r.passMtr)}</span>`);
        if (r.rtnMtr > 0) inspParts.push(`<span class="text-rose-700 font-bold">R ${this.fmtM(r.rtnMtr)}</span>`);
        if (r.bitMtr > 0) inspParts.push(`<span class="text-amber-700 font-bold">B ${this.fmtM(r.bitMtr)}</span>`);
        const shExTxt = (Math.abs(r.shortMtr) > 0.01 || Math.abs(r.excesMtr) > 0.01)
          ? `Sh ${this.fmtM(r.shortMtr)} · Ex ${this.fmtM(r.excesMtr)}`
          : '';
        return `
          <tr class="hover:bg-indigo-50/40 transition-colors cursor-pointer" onclick="ProcessDesignStatus.openDetail(${idx})">
            <td>
              <div class="pds-trunc font-extrabold text-indigo-700" title="${this.esc(r.designNo)}">${this.esc(r.designNo)}</div>
              <div class="pds-trunc text-[9.5px] text-slate-500" title="PO: ${this.esc(r.pono)} • ${this.esc(r.ordType)}">${this.esc(r.pono)} • ${this.esc(r.ordType)}</div>
            </td>
            <td>
              <div class="pds-trunc font-semibold text-slate-700">${this.esc(r.refdt)}</div>
              <div class="pds-trunc text-[9.5px] text-slate-400">${this.esc(this.shortYear(r.yearId))} • ${this.esc(r.orgSh)}</div>
            </td>
            <td>
              <div class="pds-trunc font-medium text-slate-800" title="${this.esc(r.partyName)}">${this.esc(r.partyName)}</div>
              <div class="pds-trunc text-[9.5px] text-slate-500" title="Merch: ${this.esc(r.merchandiser)} • By: ${this.esc(r.orderBy)}">${this.esc(r.merchandiser)}</div>
            </td>
            <td>
              <div class="pds-trunc font-medium text-slate-800" title="${this.esc(r.qlty)}">${this.esc(r.qlty)}</div>
              <div class="pds-trunc text-[9.5px] text-slate-400" title="${this.esc(r.fabricType)} • ${this.esc(r.pattern)}">${this.esc(r.fabricType)} • ${this.esc(r.pattern)}</div>
            </td>
            <td class="text-right tabular-nums font-extrabold text-slate-900 whitespace-nowrap">${this.fmtM(r.ordMtr)}</td>
            <td class="text-right tabular-nums" title="Gross: ${this.fmtM(r.greyDely)} m • Rtn: ${this.fmtM(r.greyRtn)} m">
              <div class="font-bold text-amber-800">${r.greyNetDely > 0 ? this.fmtM(r.greyNetDely) : '—'}</div>
              ${r.greyRtn > 0 ? `<div class="text-[9px] text-rose-600 font-semibold">Rtn ${this.fmtM(r.greyRtn)}</div>` : ''}
            </td>
            <td class="text-right tabular-nums font-semibold text-slate-700 whitespace-nowrap">${r.finalDely > 0 ? this.fmtM(r.finalDely) : '—'}</td>
            <td class="text-right tabular-nums" title="Process Loss: ${this.fmtM(r.processLoss)} m${r.shrinkInwPct !== null ? ` • Inwd Shrink: ${r.shrinkInwPct.toFixed(2)}%` : ''}${r.shrinkPassPct !== null ? ` • Pass Shrink: ${r.shrinkPassPct.toFixed(2)}%` : ''}">
              <div class="font-extrabold text-teal-800">${r.prosInwd > 0 ? this.fmtM(r.prosInwd) : '—'}</div>
              ${r.shrinkInwPct !== null && r.greyNetDely > 0 ? `<div class="text-[9px] text-rose-600 font-bold">Sh ${r.shrinkInwPct.toFixed(1)}%</div>` : (r.inwBal > 0.5 ? `<div class="text-[9px] text-rose-600 font-semibold">Bal ${this.fmtM(r.inwBal)}</div>` : '')}
            </td>
            <td title="${this.esc(r.proOrd ? `${r.proOrd} (${r.proOrdCount} Final PO${r.proOrdCount === 1 ? '' : 's'}) • ${r.processMill}` : 'No Final Processing PO')}">
              ${r.proOrd ? `<div class="pds-trunc font-semibold text-violet-800">${this.esc(r.proOrd)}</div><div class="pds-trunc text-[9px] text-slate-400">${r.proOrdCount} PO${r.proOrdCount === 1 ? '' : 's'}${r.processMill ? ` • ${this.esc(r.processMill)}` : ''}</div>` : '<span class="text-slate-300">—</span>'}
            </td>
            <td title="Pass: ${this.fmtM(r.passMtr)}m • Rtn: ${this.fmtM(r.rtnMtr)}m • Bit: ${this.fmtM(r.bitMtr)}m • Short: ${this.fmtM(r.shortMtr)}m • Excess: ${this.fmtM(r.excesMtr)}m">
              <div class="pds-trunc text-[9.5px] tabular-nums">${inspParts.length ? inspParts.join(' · ') : '<span class="text-slate-300">—</span>'}</div>
              ${shExTxt ? `<div class="pds-trunc text-[9px] text-slate-500 tabular-nums">${shExTxt}</div>` : ''}
            </td>
            <td class="text-right tabular-nums">
              <div class="font-bold text-emerald-800">${r.buyDelyMtr > 0 ? this.fmtM(r.buyDelyMtr) : '—'}</div>
              ${r.ordBal > 0.5 ? `<div class="text-[9px] text-amber-800 font-semibold">Bal ${this.fmtM(r.ordBal)}</div>` : ''}
            </td>
            <td>
              <span class="inline-block px-1.5 py-0.5 rounded border text-[9px] font-extrabold whitespace-nowrap ${this.statusBadgeCls(r.status)}">${this.esc(r.statusLabel)}</span>
            </td>
          </tr>`;
      }).join('');
    }

    if (mob) {
      mob.innerHTML = this.rows.map((r, idx) => `
        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-1.5 cursor-pointer" onclick="ProcessDesignStatus.openDetail(${idx})">
          <div class="flex items-center justify-between gap-2">
            <span class="font-black text-indigo-700 text-xs">${this.esc(r.designNo)}</span>
            <span class="px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${this.statusBadgeCls(r.status)}">${this.esc(r.statusLabel)}</span>
          </div>
          <div class="text-[11px] font-semibold text-slate-800 truncate">${this.esc(r.partyName)}</div>
          <div class="flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] tabular-nums">
            <span>Ord: <b>${this.fmtM(r.ordMtr)}m</b></span>
            <span class="text-amber-800">Grey: <b>${this.fmtM(r.greyNetDely)}m</b></span>
            <span class="text-teal-800">Inw: <b>${this.fmtM(r.prosInwd)}m</b></span>
            <span class="text-emerald-800">Dly: <b>${this.fmtM(r.buyDelyMtr)}m</b></span>
          </div>
          <div class="text-[10px] text-slate-500 flex flex-wrap gap-2">
            <span>${this.esc(r.refdt)}</span>
            <span>Merch: ${this.esc(r.merchandiser)}</span>
            ${r.proOrd ? `<span class="text-violet-700 font-semibold">${this.esc(r.proOrd)}</span>` : ''}
          </div>
        </div>`).join('');
    }
  },

  renderGroupTable() {
    document.getElementById('pds-group-col-name').textContent = this.tab === 'buyer' ? 'Buyer' : 'Merchandiser';
    const tb = document.getElementById('pds-group-tbody');
    if (!tb) return;
    if (!this.groups.length) {
      tb.innerHTML = '<tr><td colspan="14" class="px-4 py-10 text-center text-slate-400">No groups found.</td></tr>';
      return;
    }
    tb.innerHTML = this.groups.map(g => `
      <tr class="hover:bg-indigo-50/40 cursor-pointer" onclick="ProcessDesignStatus.drillGroup('${this.escAttr(g.key)}')">
        <td class="px-3 py-2 font-bold text-slate-900">${this.esc(g.key)}</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtN(g.orders)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-violet-700">${this.fmtN(g.withPo)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-emerald-700 font-bold">${this.fmtN(g.delivered)}</td>
        <td class="px-2 py-2 text-right tabular-nums font-bold">${this.fmtM(g.ordMtr)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtM(g.greyDely)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-rose-700">${this.fmtM(g.greyRtn)}</td>
        <td class="px-2 py-2 text-right tabular-nums">${this.fmtM(g.finalDely)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-teal-800 font-bold">${this.fmtM(g.prosInwd)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-rose-700">${this.fmtM(g.inwBal)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-sky-800 font-bold">${this.fmtM(g.passMtr)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-amber-800">${this.fmtM(g.rtnMtr + g.bitMtr)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-emerald-800 font-bold">${this.fmtM(g.buyDelyMtr)}</td>
        <td class="px-2 py-2 text-right tabular-nums text-amber-900 font-semibold">${this.fmtM(g.ordBal)}</td>
      </tr>`).join('');
  },

  drillGroup(key) {
    const id = this.tab === 'buyer' ? 'pds-filter-party' : 'pds-filter-merch';
    const el = document.getElementById(id);
    if (el && key !== 'Unassigned') el.value = key;
    this.setTab('detail');
  },

  fmtOptM(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '-';
    return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  },

  fmtOptPct(v) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '-';
    return `${Number(v).toFixed(2)}%`;
  },

  renderStatusCardHtml({ badgeText, isBuyer, hdr, metrics, lots }) {
    const m = metrics;
    const cellCls = 'px-2 py-2 border-r border-slate-200 text-right tabular-nums font-semibold text-xs whitespace-nowrap';
    const thCls = 'px-2 py-1.5 border-r border-slate-200 text-[9.5px] font-extrabold text-slate-700 text-center whitespace-nowrap';
    return `
      <div class="border border-slate-300 rounded-xl bg-white overflow-hidden shadow-2xs"${isBuyer ? '' : ' style="border-top:2.5px solid #ef4444;"'}>
        <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 space-y-1.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="px-3 py-0.5 rounded border text-[11px] font-extrabold ${isBuyer ? 'bg-indigo-50 text-indigo-900 border-indigo-300' : 'bg-amber-50 text-amber-900 border-amber-300'}">${this.esc(badgeText)}</span>
            <div class="text-[11px] font-bold text-slate-700">
              Order Mtr: <span class="text-indigo-700 font-black tabular-nums">${this.fmtOptM(hdr.ordMtr)}</span>
              ${!isBuyer && hdr.rate > 0 ? `<span class="ml-3 text-slate-500">Rate: <b class="text-slate-900">₹${this.fmtOptM(hdr.rate)}</b></span>` : ''}
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-[11px]">
            <div><span class="text-slate-500 font-semibold">Ref No:</span> <b class="text-slate-900">${this.esc(hdr.refno)}</b> <span class="ml-2 text-slate-500 font-semibold">Date:</span> <b class="text-slate-800">${this.esc(hdr.date)}</b></div>
            <div><span class="text-slate-500 font-semibold">PO No:</span> <span class="px-1.5 py-0 rounded border border-rose-400 text-slate-900 font-black">${this.esc(hdr.pono)}</span></div>
            <div><span class="text-slate-500 font-semibold">Design No:</span> <b class="text-indigo-700">${this.esc(hdr.designNo)}</b></div>
            <div class="truncate" title="${this.esc(hdr.partyName)}"><span class="text-slate-500 font-semibold">Party:</span> <b class="text-slate-900">${this.esc(hdr.partyName)}</b></div>
            <div class="truncate" title="${this.esc(hdr.quality)}"><span class="text-slate-500 font-semibold">Quality:</span> <b class="text-slate-800">${this.esc(hdr.quality)}</b></div>
            <div><span class="text-slate-500 font-semibold">Order Type:</span> <b class="text-slate-900">${this.esc(hdr.orderType)}</b> <span class="ml-2 text-slate-500 font-semibold">Fabric:</span> <b class="text-slate-800">${this.esc(hdr.fabricType)}</b></div>
            <div class="sm:col-span-2 lg:col-span-3">
              <span class="text-slate-500 font-semibold">${isBuyer ? 'Colour:' : 'Process:'}</span>
              <b class="text-slate-900">${this.esc(isBuyer ? hdr.colour : (hdr.processSteps || '—'))}</b>
              ${Array.isArray(lots) && lots.length ? `<span class="ml-2 text-[10px] text-slate-500 font-semibold">(Lots: ${this.esc(lots.join(', '))})</span>` : ''}
            </div>
          </div>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-xs">
            <thead class="bg-slate-100 border-b border-slate-300">
              <tr>
                <th class="${thCls}" rowspan="2">Grey Dely</th>
                <th class="${thCls}" rowspan="2">Un-Pross<br>GreyRtn</th>
                <th class="${thCls}" rowspan="2">Process<br>Inward</th>
                <th class="${thCls}" rowspan="2">Pass<br>Mtr</th>
                <th class="${thCls}" rowspan="2">Rtn<br>Mtr</th>
                <th class="${thCls}" rowspan="2">Bit<br>Mtr</th>
                <th class="${thCls}" rowspan="2">Short<br>Mtr</th>
                <th class="${thCls}" rowspan="2">Excess<br>Mtr</th>
                <th class="${thCls}" rowspan="2">Process<br>Loss</th>
                <th class="px-2 py-1 border-r border-b border-slate-200 text-[9.5px] font-extrabold text-rose-700 text-center" colspan="2">Shrinkage %</th>
                ${isBuyer ? `
                  <th class="${thCls}" rowspan="2">Buyer<br>DelyMtr</th>
                  <th class="${thCls}" rowspan="2">Buyer Dely<br>Balance</th>
                  <th class="px-2 py-1.5 text-[9.5px] font-extrabold text-slate-700 text-center whitespace-nowrap" rowspan="2">Stock<br>Mtr</th>
                ` : ''}
              </tr>
              <tr>
                <th class="px-2 py-1 border-r border-slate-200 text-[9px] font-extrabold text-rose-700 text-center whitespace-nowrap">InwdMtr</th>
                <th class="px-2 py-1 border-r border-slate-200 text-[9px] font-extrabold text-rose-700 text-center whitespace-nowrap">PassMtr</th>
              </tr>
            </thead>
            <tbody>
              <tr class="bg-white">
                <td class="${cellCls} text-slate-900">${this.fmtOptM(m.greyDely)}</td>
                <td class="${cellCls} text-slate-700">${this.fmtOptM(m.greyRtn)}</td>
                <td class="${cellCls} text-teal-800">${this.fmtOptM(m.inwMtr)}</td>
                <td class="${cellCls} text-emerald-800">${this.fmtOptM(m.passMtr)}</td>
                <td class="${cellCls} text-rose-700">${this.fmtOptM(m.rtnMtr)}</td>
                <td class="${cellCls} text-amber-800">${this.fmtOptM(m.bitMtr)}</td>
                <td class="${cellCls} text-slate-700">${this.fmtOptM(m.shortMtr)}</td>
                <td class="${cellCls} text-slate-700">${this.fmtOptM(m.excesMtr)}</td>
                <td class="${cellCls} font-extrabold ${m.processLoss < 0 ? 'text-rose-700' : 'text-emerald-800'}">${m.greyNetDely > 0 ? this.fmtOptM(m.processLoss) : '-'}</td>
                <td class="${cellCls} font-extrabold text-rose-700">${this.fmtOptPct(m.shrinkInwPct)}</td>
                <td class="${cellCls} font-extrabold text-rose-700">${this.fmtOptPct(m.shrinkPassPct)}</td>
                ${isBuyer ? `
                  <td class="${cellCls} text-emerald-900 font-extrabold">${this.fmtOptM(m.buyDelyMtr)}</td>
                  <td class="${cellCls} text-amber-900 font-extrabold">${this.fmtOptM(m.buyDelyBal)}</td>
                  <td class="px-2 py-2 text-right tabular-nums font-bold text-indigo-800 whitespace-nowrap" title="Grey Stock: ${this.fmtOptM(m.greyStockMtr)} m • Finished Stock: ${this.fmtOptM(m.finStockMtr)} m">${this.fmtOptM(m.stockMtr)}</td>
                ` : ''}
              </tr>
            </tbody>
          </table>
        </div>
      </div>`;
  },

  async openDetail(idx) {
    const r = this.rows[idx];
    if (!r) return;
    const modal = document.getElementById('pds-detail-modal');
    const title = document.getElementById('pds-modal-title');
    const sub = document.getElementById('pds-modal-sub');
    const jLink = document.getElementById('pds-modal-journey');
    const printBtn = document.getElementById('pds-modal-print-btn');
    const body = document.getElementById('pds-modal-body');

    this.currentDetail = null;
    if (printBtn) printBtn.classList.add('hidden');
    modal?.classList.remove('hidden');
    if (title) title.textContent = `DESIGN No. wise Status Report — ${r.designNo}`;
    if (sub) sub.textContent = `${r.partyName} • Order #${r.pono} • Merch: ${r.merchandiser} • ${r.refdt}`;
    if (jLink) jLink.href = `/order/${encodeURIComponent(r.designNo)}`;
    if (body) body.innerHTML = '<div class="py-8 text-center text-slate-400">Loading Buyer Order &amp; Process Orders...</div>';

    try {
      const res = await fetch(`/api/process-design-status/detail?designNo=${encodeURIComponent(r.designNo)}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'Failed to load detail');
      const d = json.data;
      const b = d.buyerOrder || {};
      const pos = d.processOrders || d.pos || [];
      this.currentDetail = d;
      if (printBtn) printBtn.classList.remove('hidden');

      const buyerHtml = this.renderStatusCardHtml({
        badgeText: 'Buyer Order',
        isBuyer: true,
        hdr: {
          refno: b.refno ?? r.refno,
          date: b.refdt || r.refdt,
          pono: b.pono || r.pono,
          designNo: b.designNo || r.designNo,
          partyName: b.partyName || r.partyName,
          quality: b.qlty || r.qlty,
          orderType: b.ordType || r.ordType,
          fabricType: b.fabricType || r.fabricType,
          colour: b.pattern || r.pattern,
          ordMtr: b.ordMtr ?? r.ordMtr,
          rate: 0
        },
        metrics: {
          greyDely: b.greyDely || 0,
          greyRtn: b.greyRtn || 0,
          greyNetDely: b.greyNetDely || 0,
          inwMtr: b.prosInwd || 0,
          passMtr: b.passMtr || 0,
          rtnMtr: b.rtnMtr || 0,
          bitMtr: b.bitMtr || 0,
          shortMtr: b.shortMtr || 0,
          excesMtr: b.excesMtr || 0,
          processLoss: b.processLoss || 0,
          shrinkInwPct: b.shrinkInwPct,
          shrinkPassPct: b.shrinkPassPct,
          buyDelyMtr: b.buyDelyMtr || 0,
          buyDelyBal: b.buyDelyBal || 0,
          stockMtr: b.stockMtr || 0,
          greyStockMtr: b.greyStockMtr || 0,
          finStockMtr: b.finStockMtr || 0
        }
      });

      const poCardsHtml = pos.length === 0
        ? '<div class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-slate-400">No Cloth Dyeing / Process Orders raised for this design yet.</div>'
        : pos.map(po => this.renderStatusCardHtml({
            badgeText: 'Process Order',
            isBuyer: false,
            hdr: {
              refno: po.refno,
              date: po.podt || '-',
              pono: po.pono || '-',
              designNo: b.designNo || r.designNo,
              partyName: po.partyName || '-',
              quality: po.fabric || b.qlty || '-',
              orderType: po.stage || '-',
              fabricType: po.fabricType || b.fabricType || '-',
              processSteps: po.processSteps || po.color || '—',
              ordMtr: po.ordQty || 0,
              rate: po.rate || 0
            },
            metrics: {
              greyDely: po.greyDely || 0,
              greyRtn: po.greyRtn || 0,
              greyNetDely: po.greyNetDely || 0,
              inwMtr: po.inwMtr || 0,
              passMtr: po.passMtr || 0,
              rtnMtr: po.rtnMtr || 0,
              bitMtr: po.bitMtr || 0,
              shortMtr: po.shortMtr || 0,
              excesMtr: po.excesMtr || 0,
              processLoss: po.processLoss || 0,
              shrinkInwPct: po.shrinkInwPct,
              shrinkPassPct: po.shrinkPassPct
            },
            lots: po.lots || []
          })).join('');

      if (body) {
        body.innerHTML = `<div class="space-y-3">${buyerHtml}${poCardsHtml}</div>`;
      }
    } catch (err) {
      if (body) body.innerHTML = '<div class="py-8 text-center text-rose-700 font-semibold">Unable to load process order details.</div>';
      console.error(err);
    }
  },

  printCurrentDetail() {
    const d = this.currentDetail;
    const bodyEl = document.getElementById('pds-modal-body');
    if (!d || !bodyEl) return;
    const dn = (d.buyerOrder && d.buyerOrder.designNo) || d.designNo || 'Design';
    const printTitle = `${dn} — Process Design Status (B&W)`;
    const printedAt = new Date().toLocaleString('en-IN', { hour12: true });
    const printHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${this.esc(printTitle)}</title>
  <style>
    @page { size: A4 landscape; margin: 8mm; }
    * { box-sizing: border-box; color: #000 !important; background: #fff !important; box-shadow: none !important; }
    body { margin: 0; font-family: Arial, "Segoe UI", sans-serif; font-size: 11px; line-height: 1.3; }
    .hdr { text-align: center; border-bottom: 2px solid #000; padding-bottom: 6px; margin-bottom: 8px; }
    .hdr h1 { margin: 0; font-size: 16px; font-weight: 900; }
    .hdr p { margin: 2px 0 0; font-size: 12px; font-weight: 700; }
    .sub { display: flex; justify-content: space-between; font-size: 10.5px; font-weight: 700; margin-bottom: 8px; }
    .space-y-3 > * { margin-bottom: 10px; break-inside: avoid; page-break-inside: avoid; }
    .rounded-xl { border: 1.5px solid #000 !important; border-radius: 0 !important; }
    .border-t-2 { border-top: 2.5px solid #000 !important; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px 12px; padding: 4px 6px; font-size: 10.5px; }
    .flex { display: flex; justify-content: space-between; align-items: center; padding: 4px 6px; border-bottom: 1px solid #000; }
    table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
    th, td { border: 1px solid #000 !important; padding: 4px 5px !important; text-align: right; white-space: nowrap; }
    th { text-align: center !important; font-weight: 900; font-size: 9.5px; }
    .truncate { white-space: normal !important; }
  </style>
</head>
<body>
  <div class="hdr">
    <h1>Dinesh Exports Private Limited</h1>
    <p>DESIGN No. wise Status Report for - Cloth Dyeing / Processing</p>
  </div>
  <div class="sub">
    <span>Filter By Design No: ${this.esc(dn)}</span>
    <span>Printed: ${this.esc(printedAt)}</span>
  </div>
  ${bodyEl.innerHTML}
</body>
</html>`;

    // Hidden in-page iframe so only Chrome Print Preview opens (no extra about:blank tab)
    const oldFrame = document.getElementById('pds-print-frame');
    if (oldFrame && oldFrame.parentNode) oldFrame.parentNode.removeChild(oldFrame);
    const iframe = document.createElement('iframe');
    iframe.id = 'pds-print-frame';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
    const cw = iframe.contentWindow;
    if (!doc || !cw) { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); return; }

    const prevTitle = document.title;
    let printed = false;
    let cleaned = false;
    let fallbackTimer = null;
    let cleanupTimer = null;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (cleanupTimer) clearTimeout(cleanupTimer);
      try { window.removeEventListener('afterprint', cleanup); } catch (_) {}
      try { cw.removeEventListener('afterprint', cleanup); } catch (_) {}
      document.title = prevTitle;
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };
    const triggerPrint = () => {
      if (printed || cleaned) return;
      printed = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      setTimeout(() => {
        if (cleaned) return;
        try {
          document.title = printTitle;
          cw.addEventListener('afterprint', cleanup, { once: true });
          window.addEventListener('afterprint', cleanup, { once: true });
          cw.focus();
          cw.print();
          cleanupTimer = setTimeout(cleanup, 120000);
        } catch (err) {
          console.error('Print failed:', err);
          cleanup();
        }
      }, 80);
    };
    iframe.onload = triggerPrint;
    doc.open();
    doc.write(printHtml);
    doc.close();
    fallbackTimer = setTimeout(triggerPrint, 250);
  },

  closeModal() {
    document.getElementById('pds-detail-modal')?.classList.add('hidden');
  },

  async exportCsv() {
    const btn = document.getElementById('pds-csv-btn');
    const prev = btn ? btn.textContent : 'CSV';
    if (btn) { btn.disabled = true; btn.textContent = 'CSV…'; }
    try {
      const qs = this.buildParams({ page: 1, limit: 50000, exportCsv: true });
      const res = await fetch(`/api/process-design-status?${qs.toString()}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'CSV export failed');
      const rows = json.rows || [];
      if (!rows.length) return;
      const ce = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const headers = [
        'Year', 'Division', 'RefNo', 'OrderNo', 'OrderDate', 'OrderType', 'Buyer', 'DesignNo',
        'FabricType', 'OrderBy', 'Merchandiser', 'Quality', 'Pattern', 'OrderMtr',
        'GreySentMtr', 'GreyReturnMtr', 'GreyNetSentMtr', 'FinalDlyMtr', 'ProcessInwardMtr', 'InwardBalMtr',
        'ProcessLossMtr', 'ShrinkageInwdPct', 'ShrinkagePassPct',
        'FinalPOCount', 'LatestFinalPO', 'ProcessMill', 'CheckedMtr', 'PassOKMtr', 'ReturnMtr',
        'BitMtr', 'ShortMtr', 'ExcessMtr', 'BuyerDeliveredMtr', 'OrderBalMtr', 'Status'
      ];
      const lines = [headers.map(ce).join(',')];
      rows.forEach(r => lines.push([
        r.yearId, r.orgSh, r.refno, r.pono, r.refdt, r.ordType, r.partyName, r.designNo,
        r.fabricType, r.orderBy, r.merchandiser, r.qlty, r.pattern, r.ordMtr,
        r.greyDely, r.greyRtn, r.greyNetDely, r.finalDely, r.prosInwd, r.inwBal,
        r.processLoss, r.shrinkInwPct ?? '', r.shrinkPassPct ?? '',
        r.proOrdCount, r.proOrd, r.processMill, r.chkMtr, r.passMtr, r.rtnMtr,
        r.bitMtr, r.shortMtr, r.excesMtr, r.buyDelyMtr, r.ordBal, r.statusLabel
      ].map(ce).join(',')));
      const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `process_design_status_${new Date().toISOString().slice(0, 10)}.csv`;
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

document.addEventListener('DOMContentLoaded', () => ProcessDesignStatus.init());
