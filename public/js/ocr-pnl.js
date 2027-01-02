/**
 * OCR Profit & Loss Controller (BuyerOrder_AllExpAbs.rpt -> dbo.BuyOrd_AllExpAmtAbs & dbo.BuyOrd_AllExpDetails)
 * STRICTLY READ-ONLY reporting with per-meter spend breakdown, overall P&L charts, rich filters & bill ledger modal.
 */
const OcrPnl = {
  viewMode: 'orders',       // 'orders' | 'buyer' | 'merch' | 'monthly'
  basis: 'des',             // 'des' (per Dispatched Mtr) | 'ord' (per Ordered Mtr)
  chartGroup: 'buyers',     // 'buyers' | 'merch' | 'divisions' | 'monthly'
  orderScope: 'ALL',        // 'ALL' | 'REAL_BUYER' | 'BULK_ONLY' | 'NON_BUYER'
  resultFilter: 'ALL',
  page: 1,
  totalPages: 1,
  rows: [],
  lastData: null,
  optionsPopulated: false,
  expChart: null,
  pnlChart: null,
  modalLedger: [],
  modalTypeFilter: 'ALL',
  selectedDesign: null,
  selectedSummary: null,
  _seq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  fmtMoney(v, short = true) {
    const n = Number(v) || 0;
    const sign = n < 0 ? '−' : '';
    const abs = Math.abs(n);
    if (short) {
      if (abs >= 10000000) return `${sign}₹${(abs / 10000000).toFixed(2)} Cr`;
      if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(2)} L`;
    }
    return `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`;
  },

  fmtRate(v) {
    const n = Number(v) || 0;
    if (Math.abs(n) < 0.005) return '—';
    const sign = n < 0 ? '−' : '';
    return `${sign}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}`;
  },

  fmtM(v) {
    const n = Number(v) || 0;
    return `${n.toLocaleString('en-IN', { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 1 })} m`;
  },

  fmtNum(v) {
    return (Number(v) || 0).toLocaleString('en-IN');
  },

  setLoading(flag) {
    const bar = document.getElementById('ocr-loading-bar');
    if (bar) bar.classList.toggle('hidden', !flag);
  },

  goBack(e) {
    if (e) e.preventDefault();
    window.location.href = '/';
  },

  toggleInfo() {
    document.getElementById('ocr-info-panel')?.classList.toggle('hidden');
  },

  async init() {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('search') || params.get('designNo') || '';
    const searchEl = document.getElementById('ocr-search');
    if (q && searchEl) searchEl.value = q;
    const rf = params.get('resultFilter');
    if (rf) this.resultFilter = rf.toUpperCase();

    window.addEventListener('scroll', () => {
      const btn = document.getElementById('ocr-scroll-top');
      if (btn) btn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeModal();
    });
    this.initTooltip();

    await this.checkAuthAndStart();
  },

  async checkAuthAndStart() {
    try {
      const res = await fetch('/api/ocr-auth/status', { cache: 'no-store' });
      const json = await res.json();
      if (json && json.authenticated) {
        this.unlockUi(json.username);
        return;
      }
    } catch {}
    this.showLoginGate('');
  },

  showLoginGate(msg = '') {
    try { sessionStorage.removeItem('ocr_pnl_last_v5'); } catch {}
    this.lastData = null;
    this.rows = [];
    this.selectedDesign = null;
    this.selectedSummary = null;
    this.closeModal();
    const tbody = document.getElementById('ocr-tbody');
    if (tbody) tbody.innerHTML = '';

    document.getElementById('ocr-header')?.classList.add('hidden');
    document.getElementById('ocr-main')?.classList.add('hidden');
    document.getElementById('ocr-footer')?.classList.add('hidden');
    document.getElementById('ocr-scroll-top')?.classList.add('hidden');
    document.getElementById('ocr-auth-gate')?.classList.remove('hidden');

    const errEl = document.getElementById('ocr-login-error');
    if (errEl) {
      if (msg) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      } else {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }
    }
    const passEl = document.getElementById('ocr-login-pass');
    if (passEl) passEl.value = '';
    setTimeout(() => document.getElementById('ocr-login-user')?.focus(), 40);
  },

  unlockUi() {
    document.getElementById('ocr-auth-gate')?.classList.add('hidden');
    document.getElementById('ocr-header')?.classList.remove('hidden');
    document.getElementById('ocr-main')?.classList.remove('hidden');
    document.getElementById('ocr-footer')?.classList.remove('hidden');

    const q = (document.getElementById('ocr-search')?.value || '').trim();
    try {
      const cached = sessionStorage.getItem('ocr_pnl_last_v5');
      if (cached && !q && this.resultFilter === 'ALL' && this.orderScope === 'ALL') {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.success && parsed.kpis) {
          this.renderAll(parsed);
        }
      }
    } catch {}
    this.loadReport(1, false);
  },

  toggleLoginPass() {
    const inp = document.getElementById('ocr-login-pass');
    const btn = document.getElementById('ocr-login-eye');
    if (!inp) return;
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    if (btn) btn.textContent = show ? 'Hide' : 'Show';
  },

  async submitLogin(e) {
    if (e) e.preventDefault();
    const userEl = document.getElementById('ocr-login-user');
    const passEl = document.getElementById('ocr-login-pass');
    const btn = document.getElementById('ocr-login-btn');
    const errEl = document.getElementById('ocr-login-error');
    const username = (userEl?.value || '').trim();
    const password = passEl?.value || '';

    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }
    try {
      const res = await fetch('/api/ocr-auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        if (errEl) {
          errEl.textContent = json.message || 'Invalid username or password.';
          errEl.classList.remove('hidden');
        }
        if (passEl) { passEl.value = ''; passEl.focus(); }
        return;
      }
      this.unlockUi(json.username);
    } catch (err) {
      if (errEl) {
        errEl.textContent = 'Unable to reach server. Please try again.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Unlock OCR Page'; }
    }
  },

  async lockPage(reason = '') {
    try { await fetch('/api/ocr-auth/logout', { method: 'POST' }); } catch {}
    this.showLoginGate(reason);
  },

  handleUnauthorized() {
    this.showLoginGate('Session expired or locked. Please sign in again.');
  },

  setViewMode(mode) {
    this.viewMode = ['orders', 'buyer', 'merch', 'monthly'].includes(mode) ? mode : 'orders';
    document.querySelectorAll('[data-ocr-view]').forEach(btn => {
      const act = btn.getAttribute('data-ocr-view') === this.viewMode;
      btn.className = act
        ? 'px-2.5 py-1 rounded-md bg-indigo-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
        : 'px-2.5 py-1 rounded-md text-indigo-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
    });
    this.loadReport(1, false);
  },

  setBasis(basis) {
    this.basis = basis === 'ord' ? 'ord' : 'des';
    document.getElementById('ocr-basis-des').className = this.basis === 'des'
      ? 'px-2 py-1 rounded-md bg-white text-indigo-700 shadow-2xs cursor-pointer whitespace-nowrap'
      : 'px-2 py-1 rounded-md text-slate-600 cursor-pointer whitespace-nowrap';
    document.getElementById('ocr-basis-ord').className = this.basis === 'ord'
      ? 'px-2 py-1 rounded-md bg-white text-indigo-700 shadow-2xs cursor-pointer whitespace-nowrap'
      : 'px-2 py-1 rounded-md text-slate-600 cursor-pointer whitespace-nowrap';
    if (this.lastData) this.renderAll(this.lastData);
  },

  setChartGroup(grp) {
    this.chartGroup = ['buyers', 'merch', 'divisions', 'monthly'].includes(grp) ? grp : 'buyers';
    document.querySelectorAll('[data-ocr-chart]').forEach(btn => {
      const act = btn.getAttribute('data-ocr-chart') === this.chartGroup;
      btn.className = act
        ? 'px-2 py-0.5 rounded bg-white text-indigo-700 shadow-2xs cursor-pointer'
        : 'px-2 py-0.5 rounded text-slate-600 cursor-pointer';
    });
    if (this.lastData) this.renderPnlChart(this.lastData.charts || {});
  },

  setOrderScope(scope) {
    this.orderScope = ['ALL', 'REAL_BUYER', 'BULK_ONLY', 'NON_BUYER'].includes(scope) ? scope : 'ALL';
    this.selectedDesign = null;
    this.selectedSummary = null;
    this.loadReport(1, false);
  },

  setResultFilter(rf) {
    this.resultFilter = rf || 'ALL';
    const sel = document.getElementById('ocr-filter-result');
    if (sel) sel.value = this.resultFilter;
    this.loadReport(1, false);
  },

  applyPreset(preset) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = fmt(now);
    let from = '', to = '';
    if (preset === 'month') { from = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`; to = today; }
    else if (preset === '90d') { from = fmt(new Date(now.getTime() - 90 * 86400000)); to = today; }
    else if (preset === 'year') { from = `${now.getFullYear()}-01-01`; to = today; }
    document.getElementById('ocr-from-date').value = from;
    document.getElementById('ocr-to-date').value = to;
    this.loadReport(1, false);
  },

  onDateChange() {
    document.getElementById('ocr-preset').value = 'all';
    this.loadReport(1, false);
  },

  onSearch(e) {
    if (e) e.preventDefault();
    this.selectedDesign = null;
    this.selectedSummary = null;
    this.loadReport(1, false);
  },

  clearSelection() {
    this.selectedDesign = null;
    this.selectedSummary = null;
    const inp = document.getElementById('ocr-search');
    if (inp) inp.value = '';
    this.loadReport(1, false);
  },

  resetFilters() {
    this.selectedDesign = null;
    this.selectedSummary = null;
    document.getElementById('ocr-search').value = '';
    document.getElementById('ocr-filter-result').value = 'ALL';
    document.getElementById('ocr-filter-status').value = 'ALL';
    document.getElementById('ocr-filter-div').value = 'ALL';
    document.getElementById('ocr-filter-market').value = 'ALL';
    document.getElementById('ocr-filter-year').value = 'ALL';
    document.getElementById('ocr-filter-ordtype').value = 'ALL';
    document.getElementById('ocr-filter-fabric').value = 'ALL';
    document.getElementById('ocr-filter-buyer').value = 'ALL';
    document.getElementById('ocr-filter-merch').value = 'ALL';
    document.getElementById('ocr-preset').value = 'all';
    document.getElementById('ocr-from-date').value = '';
    document.getElementById('ocr-to-date').value = '';
    document.getElementById('ocr-min-spend').value = '';
    document.getElementById('ocr-sort').value = 'loss_asc';
    this.orderScope = 'ALL';
    this.resultFilter = 'ALL';
    this.loadReport(1, false);
  },

  refreshAll() {
    this.loadReport(this.page, true);
  },

  prevPage() {
    if (this.page > 1) this.loadReport(this.page - 1, false);
  },

  nextPage() {
    if (this.page < this.totalPages) this.loadReport(this.page + 1, false);
  },

  buildParams(page = 1, force = false, limitOverride = null) {
    const qs = new URLSearchParams({
      viewMode: this.viewMode,
      orderScope: this.orderScope || 'ALL',
      resultFilter: document.getElementById('ocr-filter-result').value || 'ALL',
      ostStatus: document.getElementById('ocr-filter-status').value || 'ALL',
      division: document.getElementById('ocr-filter-div').value || 'ALL',
      countryType: document.getElementById('ocr-filter-market').value || 'ALL',
      yearId: document.getElementById('ocr-filter-year').value || 'ALL',
      orderType: document.getElementById('ocr-filter-ordtype').value || 'ALL',
      fabricType: document.getElementById('ocr-filter-fabric').value || 'ALL',
      buyer: document.getElementById('ocr-filter-buyer').value || 'ALL',
      merchandiser: document.getElementById('ocr-filter-merch').value || 'ALL',
      fromDate: document.getElementById('ocr-from-date').value || '',
      toDate: document.getElementById('ocr-to-date').value || '',
      minSpend: document.getElementById('ocr-min-spend').value || '',
      search: (document.getElementById('ocr-search').value || '').trim(),
      sortBy: document.getElementById('ocr-sort').value || 'loss_asc',
      page: String(page),
      limit: String(limitOverride || document.getElementById('ocr-limit').value || 100)
    });
    if (force) qs.set('refresh', '1');
    return qs;
  },

  async loadReport(page = 1, force = false) {
    const seq = ++this._seq;
    if (this._abortCtrl) { try { this._abortCtrl.abort(); } catch {} }
    this._abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.setLoading(true);
    try {
      const qs = this.buildParams(page, force);
      const res = await fetch(`/api/ocr-pnl?${qs.toString()}`, this._abortCtrl ? { signal: this._abortCtrl.signal, cache: 'no-store' } : { cache: 'no-store' });
      if (res.status === 401) { this.handleUnauthorized(); return; }
      const json = await res.json();
      if (seq !== this._seq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load OCR Profit & Loss');

      this.lastData = json;
      this.page = json.page || 1;
      this.totalPages = json.totalPages || 1;
      this.rows = json.rows || [];

      if (page === 1 && !force && !(document.getElementById('ocr-search').value || '').trim() && json.viewMode === 'orders' && json.orderScope === 'ALL') {
        try { sessionStorage.setItem('ocr_pnl_last_v5', JSON.stringify(json)); } catch {}
      }
      this.renderAll(json);
    } catch (err) {
      if ((err && err.name === 'AbortError') || seq !== this._seq) return;
      document.getElementById('ocr-tbody').innerHTML = `<tr><td colspan="13" class="px-4 py-10 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
      document.getElementById('ocr-showing-info').textContent = 'Error loading OCR P&L';
    } finally {
      if (seq === this._seq) this.setLoading(false);
    }
  },

  populateOptions(opts = {}) {
    if (this.optionsPopulated) return;
    const fill = (id, label, list) => {
      const el = document.getElementById(id);
      if (!el || !list) return;
      const prev = el.value;
      el.innerHTML = `<option value="ALL">${label} (${list.length})</option>` +
        list.map(v => `<option value="${this.esc(v)}">${this.esc(v)}</option>`).join('');
      if (list.includes(prev)) el.value = prev;
    };
    fill('ocr-filter-div', 'Div', opts.divisions);
    fill('ocr-filter-year', 'Years', opts.years);
    fill('ocr-filter-ordtype', 'Ord Type', opts.orderTypes);
    fill('ocr-filter-fabric', 'Fabric', opts.fabricTypes);
    fill('ocr-filter-buyer', 'Buyers', opts.buyers);
    fill('ocr-filter-merch', 'Merch', opts.merchandisers);
    this.optionsPopulated = true;
  },

  renderAll(data) {
    this.populateOptions(data.filterOptions || {});
    this.populateDesignDatalist(data.rows || []);
    this.renderKpis(this.selectedSummary ? this.buildSingleDesignKpis(this.selectedSummary) : (data.kpis || {}), data);
    this.renderScopeBadge(data);
    this.renderScopeTabs(data.scopeCounts || {});
    this.renderResultPills(data.pillCounts || {});
    this.renderExpenseChart(data.expenseBreakdown || [], data.kpis || {});
    this.renderPnlChart(data.charts || {});
    this.renderTable(data);
  },

  populateDesignDatalist(rows) {
    const dl = document.getElementById('ocr-design-datalist');
    if (!dl || !rows.length) return;
    const seen = new Set();
    const opts = [];
    for (const r of rows) {
      if (!r.designNo || seen.has(r.designNo)) continue;
      seen.add(r.designNo);
      opts.push(`<option value="${this.esc(r.designNo)}">${this.esc(r.buyerName || '')}</option>`);
    }
    dl.innerHTML = opts.join('');
  },

  buildSingleDesignKpis(s) {
    const spend = Number(s.adjNetExpen ?? s.netExpen) || 0;
    const pnl = Number(s.adjProfitLoss ?? s.profitLoss) || 0;
    const sales = Number(s.salesValue) || 0;
    const desMtr = Number(s.desMtr) || 0;
    const orMtr = Number(s.orMtr) || 0;
    const gross = Number(s.adjGrossExpen ?? ((Number(s.expen) || 0) + (Number(s.trfInAmt) || 0) + (Number(s.lotWashInAmt) || 0) + (Number(s.salesOtherChgAmt) || 0))) || 0;
    const less = Number(s.totalLess ?? ((Number(s.ynRtnAmt) || 0) + (Number(s.debtAmt) || 0) + (Number(s.trfOutAmt) || 0) + (Number(s.lotWashOutAmt) || 0))) || 0;
    const isDesp = desMtr > 0.01;
    const hasSales = sales > 0.01;
    const st = (!hasSales && Math.abs(spend) <= 0.01)
      ? 'ZERO'
      : (!isDesp && !hasSales && spend > 0.01)
        ? 'PENDING_SALES'
        : (!hasSales && spend < -0.01)
          ? 'CREDIT_ONLY'
          : (pnl > 0.01 ? 'PROFIT' : (pnl < -0.01 ? 'LOSS' : 'BREAKEVEN'));
    const marginPct = hasSales ? (pnl / sales) * 100 : (spend > 0.01 ? -100 : (spend < -0.01 ? 100 : 0));
    return {
      totalOrders: 1,
      dispatchedOrders: isDesp ? 1 : 0,
      profitOrders: st === 'PROFIT' ? 1 : 0,
      lossOrders: st === 'LOSS' ? 1 : 0,
      breakevenOrders: st === 'BREAKEVEN' ? 1 : 0,
      pendingSalesOrders: st === 'PENDING_SALES' ? 1 : 0,
      creditOnlyOrders: st === 'CREDIT_ONLY' ? 1 : 0,
      zeroOrders: st === 'ZERO' ? 1 : 0,
      orMtr,
      desMtr,
      ordAmt: Number(s.ordAmt) || 0,
      salesValue: sales,
      expen: gross,
      totalLess: less,
      netExpen: spend,
      profitLoss: pnl,
      realizedSales: isDesp ? sales : 0,
      realizedPnl: isDesp ? pnl : 0,
      ynRtnAmt: Number(s.ynRtnAmt) || 0,
      debtAmt: Number(s.debtAmt) || 0,
      trfOutAmt: Number(s.trfOutAmt) || 0,
      lotWashOutAmt: Number(s.lotWashOutAmt) || 0,
      totalProfitAmt: st === 'PROFIT' ? pnl : 0,
      totalLossRealizedAmt: st === 'LOSS' ? pnl : 0,
      totalPendingSpendAmt: st === 'PENDING_SALES' ? spend : 0,
      totalCreditOnlyAmt: st === 'CREDIT_ONLY' ? spend : 0,
      totalCreditOnlyPnlAmt: st === 'CREDIT_ONLY' ? pnl : 0,
      marginPct,
      realizedMarginPct: isDesp ? marginPct : 0,
      avgCostPerDesMtr: isDesp ? spend / desMtr : 0,
      avgCostPerOrdMtr: orMtr > 0.01 ? spend / orMtr : 0,
      avgSalesPerDesMtr: isDesp ? sales / desMtr : 0,
      avgPnlPerDesMtr: isDesp ? pnl / desMtr : 0
    };
  },

  renderScopeBadge(data) {
    const badge = document.getElementById('ocr-scope-badge');
    const lbl = document.getElementById('ocr-scope-label');
    if (!badge || !lbl) return;
    const q = (document.getElementById('ocr-search')?.value || '').trim();
    const activeDn = this.selectedDesign || (data.totalMatched === 1 && data.rows?.[0]?.designNo ? data.rows[0].designNo : '');
    if (activeDn && (this.selectedDesign || q)) {
      lbl.textContent = `Design: ${activeDn}`;
      badge.classList.remove('hidden');
    } else if (q) {
      lbl.textContent = `Filtered: ${q} (${this.fmtNum(data.totalMatched)})`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  },

  renderKpis(k, data) {
    const isDes = this.basis === 'des';
    const costMtr = isDes ? k.avgCostPerDesMtr : k.avgCostPerOrdMtr;
    const pnlMtr = isDes ? (k.desMtr > 0 ? k.avgPnlPerDesMtr : 0) : (k.orMtr > 0 ? k.profitLoss / k.orMtr : 0);

    document.getElementById('ocr-meta-time').textContent = `${this.fmtNum(data.totalDatasetRows)} orders • ${data.minDate || '-'} → ${data.maxDate || '-'} • ${data.queryTimeMs}ms`;
    document.getElementById('kpi-ocr-des-cnt').textContent = `${this.fmtNum(k.dispatchedOrders)} desp`;
    document.getElementById('kpi-ocr-sales').textContent = this.fmtMoney(k.salesValue);
    document.getElementById('kpi-ocr-sales-sub').textContent = `Avg ${this.fmtRate(k.avgSalesPerDesMtr)} /m • Ord: ${this.fmtMoney(k.ordAmt)}`;

    document.getElementById('kpi-ocr-cost-mtr').textContent = `${this.fmtRate(costMtr)} /${isDes ? 'des' : 'ord'} m`;
    document.getElementById('kpi-ocr-spend').textContent = this.fmtMoney(k.netExpen);
    const totalLessVal = k.totalLess ?? ((k.ynRtnAmt || 0) + (k.debtAmt || 0) + (k.trfOutAmt || 0) + (k.lotWashOutAmt || 0));
    document.getElementById('kpi-ocr-spend-sub').textContent = `Gross: ${this.fmtMoney(k.expen)} • Ret/DN/TrfOut: ${this.fmtMoney(totalLessVal)}`;

    const pnlEl = document.getElementById('kpi-ocr-pnl');
    const pnlCard = document.getElementById('kpi-ocr-pnl-card');
    const marginEl = document.getElementById('kpi-ocr-margin');
    const isPos = (k.profitLoss || 0) >= 0;
    pnlEl.textContent = this.fmtMoney(k.profitLoss);
    pnlEl.className = `mt-1 text-xl font-black tabular-nums ${isPos ? 'text-emerald-700' : 'text-rose-700'}`;
    pnlCard.className = `bg-white rounded-xl border border-slate-200 border-t-[3px] ${isPos ? 'border-t-emerald-600' : 'border-t-rose-600'} p-3 shadow-2xs`;
    marginEl.textContent = `${k.marginPct >= 0 ? '+' : ''}${(k.marginPct || 0).toFixed(1)}%`;
    marginEl.className = `px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums ${isPos ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`;
    document.getElementById('kpi-ocr-pnl-sub').textContent = `${this.fmtRate(pnlMtr)} /m • Realized: ${this.fmtMoney(k.realizedPnl)} (${(k.realizedMarginPct || 0).toFixed(1)}%)`;

    document.getElementById('kpi-ocr-profit-cnt').textContent = `${this.fmtNum(k.profitOrders)} ord`;
    document.getElementById('kpi-ocr-profit-amt').textContent = this.fmtMoney(k.totalProfitAmt);
    const pctProfit = k.dispatchedOrders > 0 ? ((k.profitOrders / k.dispatchedOrders) * 100).toFixed(0) : 0;
    document.getElementById('kpi-ocr-profit-sub').textContent = `${pctProfit}% of dispatched${k.breakevenOrders > 0 ? ` • Even: ${this.fmtNum(k.breakevenOrders)}` : ''}`;

    document.getElementById('kpi-ocr-loss-cnt').textContent = `${this.fmtNum(k.lossOrders)} ord`;
    document.getElementById('kpi-ocr-loss-amt').textContent = this.fmtMoney(k.totalLossRealizedAmt);
    const creditNote = k.creditOnlyOrders > 0 ? ` • TrfOut Credit: ${this.fmtNum(k.creditOnlyOrders)} (+${this.fmtMoney(k.totalCreditOnlyPnlAmt)})` : '';
    document.getElementById('kpi-ocr-loss-sub').textContent = `No Sales Yet: ${this.fmtNum(k.pendingSalesOrders)} (${this.fmtMoney(k.totalPendingSpendAmt)})${creditNote}`;
  },

  renderScopeTabs(sc = {}) {
    const el = document.getElementById('ocr-scope-tabs');
    if (!el) return;
    const cur = this.orderScope || 'ALL';
    const defs = [
      ['ALL', 'All Orders', sc.ALL, 'bg-slate-900 text-white border border-slate-900', 'bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200'],
      ['REAL_BUYER', 'Real Buyer Orders', sc.REAL_BUYER, 'bg-indigo-700 text-white border border-indigo-700', 'bg-indigo-50 text-indigo-800 border border-indigo-200 hover:bg-indigo-100'],
      ['BULK_ONLY', 'Bulk Orders Only', sc.BULK_ONLY, 'bg-emerald-700 text-white border border-emerald-700', 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'],
      ['NON_BUYER', 'Sample / Mgmt / Internal', sc.NON_BUYER, 'bg-amber-700 text-white border border-amber-700', 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100']
    ];
    el.innerHTML = defs.map(([key, lbl, cnt, actCls, idleCls]) => `
      <button type="button" data-ocr-scope="${key}" onclick="OcrPnl.setOrderScope('${key}')"
        class="px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${cur === key ? actCls : idleCls}">
        ${lbl}${cnt !== undefined ? ` (${this.fmtNum(cnt)})` : ''}
      </button>`).join('');
  },

  renderResultPills(c) {
    const cur = document.getElementById('ocr-filter-result').value || 'ALL';
    const defs = [
      ['ALL', 'All Results', c.ALL, 'bg-slate-900 text-white', 'bg-slate-100 text-slate-700 hover:bg-slate-200'],
      ['PROFIT', 'Profit', c.PROFIT, 'bg-emerald-700 text-white', 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'],
      ['LOSS_REALIZED', 'True Loss (Desp)', c.LOSS_REALIZED, 'bg-rose-700 text-white', 'bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100'],
      ['HEAVY_LOSS', 'Heavy Loss ≤−10%', c.HEAVY_LOSS, 'bg-red-800 text-white', 'bg-red-50 text-red-800 border border-red-200 hover:bg-red-100'],
      ['HIGH_MARGIN', 'High Margin ≥20%', c.HIGH_MARGIN, 'bg-teal-700 text-white', 'bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100'],
      ['PENDING_SALES', 'No Sales Yet (0 Desp)', c.PENDING_SALES, 'bg-amber-600 text-white', 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'],
      ['CREDIT_ONLY', 'Trf Out Credit', c.CREDIT_ONLY, 'bg-cyan-700 text-white', 'bg-cyan-50 text-cyan-800 border border-cyan-200 hover:bg-cyan-100'],
      ['DISPATCHED', 'Dispatched', c.DISPATCHED, 'bg-indigo-700 text-white', 'bg-indigo-50 text-indigo-800 border border-indigo-200 hover:bg-indigo-100'],
      ['TRF_IN', '← Grey Trf In', c.TRF_IN, 'bg-fuchsia-700 text-white', 'bg-fuchsia-50 text-fuchsia-800 border border-fuchsia-200 hover:bg-fuchsia-100'],
      ['TRF_OUT', '→ Grey Trf Out', c.TRF_OUT, 'bg-purple-700 text-white', 'bg-purple-50 text-purple-800 border border-purple-200 hover:bg-purple-100'],
      ['LOT_WASH', '⇄ LOT Transfer', c.LOT_WASH, 'bg-teal-700 text-white', 'bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100'],
      ['ZERO', 'No Activity', c.ZERO, 'bg-slate-600 text-white', 'bg-white text-slate-500 border border-slate-200 hover:bg-slate-100']
    ];
    document.getElementById('ocr-result-pills').innerHTML = defs.map(([key, label, cnt, actCls, idleCls]) => `
      <button type="button" onclick="OcrPnl.setResultFilter('${key}')"
        class="px-2.5 py-0.5 rounded-md font-bold cursor-pointer transition-colors ${cur === key ? actCls : idleCls}">
        ${label} (${this.fmtNum(cnt)})
      </button>`).join('');
  },

  renderExpenseChart(items, k) {
    document.getElementById('ocr-exp-total-badge').textContent = `Gross ${this.fmtMoney(k.expen)}`;
    const isDes = this.basis === 'des';
    const ctx = document.getElementById('ocr-exp-chart');
    if (!ctx || typeof Chart === 'undefined') return;
    if (this.expChart) this.expChart.destroy();

    const nonZero = items.filter(i => i.amt > 0);
    this.expChart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: nonZero.map(i => i.label),
        datasets: [{
          data: nonZero.map(i => i.amt),
          backgroundColor: nonZero.map(i => i.color),
          borderWidth: 2,
          borderColor: '#ffffff'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (c) => {
                const it = nonZero[c.dataIndex];
                const pm = isDes ? it.perDesMtr : it.perOrdMtr;
                return ` ${it.label}: ${this.fmtMoney(it.amt)} (${it.pct}% • ${this.fmtRate(pm)}/m)`;
              }
            }
          }
        }
      }
    });

    document.getElementById('ocr-exp-legend').innerHTML = items.map(i => `
      <div class="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-slate-50 border border-slate-100">
        <span class="flex items-center gap-1 min-w-0 truncate">
          <span class="w-2 h-2 rounded-full shrink-0" style="background:${i.color}"></span>
          <span class="truncate font-semibold text-slate-700">${this.esc(i.label)}</span>
        </span>
        <span class="font-bold text-slate-900 tabular-nums shrink-0">${i.pct}%</span>
      </div>`).join('');
  },

  renderPnlChart(charts) {
    const map = {
      buyers: { title: 'Profit vs Loss Comparison • Top Buyers', list: charts.buyers || [] },
      merch: { title: 'Profit vs Loss Comparison • Top Merchandisers', list: charts.merch || [] },
      divisions: { title: 'Profit vs Loss Comparison • By Division', list: charts.divisions || [] },
      monthly: { title: 'Profit vs Loss Trend • Monthly (Order Date)', list: charts.monthly || [] }
    };
    const cfg = map[this.chartGroup] || map.buyers;
    document.getElementById('ocr-bar-title').textContent = cfg.title;

    const ctx = document.getElementById('ocr-pnl-chart');
    if (!ctx || typeof Chart === 'undefined') return;
    if (this.pnlChart) this.pnlChart.destroy();

    const list = cfg.list;
    this.pnlChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: list.map(i => i.label.length > 18 ? `${i.label.slice(0, 16)}…` : i.label),
        datasets: [
          { label: 'Sales Value', data: list.map(i => i.salesValue), backgroundColor: '#6366f1', borderRadius: 4 },
          { label: 'Net Spend', data: list.map(i => i.netExpen), backgroundColor: '#f59e0b', borderRadius: 4 },
          { label: 'Profit / Loss', data: list.map(i => i.profitLoss), backgroundColor: list.map(i => i.profitLoss >= 0 ? '#10b981' : '#e11d48'), borderRadius: 4 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 10, font: { size: 10, weight: 'bold' } } },
          tooltip: {
            callbacks: {
              label: (c) => ` ${c.dataset.label}: ${this.fmtMoney(c.parsed.y)}`
            }
          }
        },
        scales: {
          x: { ticks: { font: { size: 9.5 } }, grid: { display: false } },
          y: {
            ticks: {
              font: { size: 9.5 },
              callback: (v) => this.fmtMoney(v)
            }
          }
        }
      }
    });
  },

  initTooltip() {
    if (document.getElementById('ocr-float-tip')) return;
    const tip = document.createElement('div');
    tip.id = 'ocr-float-tip';
    document.body.appendChild(tip);

    let activeEl = null;
    const position = (e) => {
      const pad = 12;
      const w = tip.offsetWidth || 220;
      const h = tip.offsetHeight || 36;
      let left = e.clientX + 12;
      let top = e.clientY + 16;
      if (left + w + pad > window.innerWidth) left = Math.max(pad, e.clientX - w - 12);
      if (top + h + pad > window.innerHeight) top = Math.max(pad, e.clientY - h - 12);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };

    document.addEventListener('mouseover', (e) => {
      const el = e.target.closest('[data-tip]');
      if (!el) return;
      const txt = el.getAttribute('data-tip');
      if (!txt) return;
      activeEl = el;
      tip.textContent = txt;
      tip.classList.add('is-visible');
      position(e);
    });
    document.addEventListener('mousemove', (e) => {
      if (activeEl && tip.classList.contains('is-visible')) position(e);
    });
    document.addEventListener('mouseout', (e) => {
      if (!activeEl) return;
      const related = e.relatedTarget?.closest?.('[data-tip]');
      if (related !== activeEl) {
        activeEl = null;
        tip.classList.remove('is-visible');
      }
    });
    window.addEventListener('scroll', () => {
      activeEl = null;
      tip.classList.remove('is-visible');
    }, { passive: true });
  },

  resultBadge(r) {
    if (r.resultStatus === 'PROFIT') return `<span class="inline-flex px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10.5px] font-bold">Profit</span>`;
    if (r.resultStatus === 'LOSS') {
      const noSalesTag = r.salesValue <= 0.01 ? ` • 0 Sales` : '';
      const tip = r.salesValue <= 0.01 ? `Dispatched ${this.fmtM(r.desMtr)}, but ₹0 sales invoice in ERP (all spend shows as loss)` : 'Dispatched & invoiced sales < Net Spend';
      return `<span class="inline-flex px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 text-[10.5px] font-bold" data-tip="${this.esc(tip)}">Loss${noSalesTag}</span>`;
    }
    if (r.resultStatus === 'PENDING_SALES') return `<span class="inline-flex px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10.5px] font-bold" data-tip="Spend booked, 0 m dispatched / billed in ERP yet">No Sales Yet</span>`;
    if (r.resultStatus === 'CREDIT_ONLY') return `<span class="inline-flex px-1.5 py-0.5 rounded-full bg-cyan-50 text-cyan-800 border border-cyan-200 text-[10.5px] font-bold" data-tip="0 sales; net credit from Cloth Transfer Out / Returns">Trf Out Credit</span>`;
    if (r.resultStatus === 'BREAKEVEN') return `<span class="inline-flex px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10.5px] font-bold">Even (₹0)</span>`;
    return `<span class="inline-flex px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-400 text-[10.5px] font-bold">No Activity</span>`;
  },

  fabricBadge(ft) {
    const val = String(ft ?? '').trim();
    if (!val || val === '-') return `<span class="text-slate-400 text-[11px]">—</span>`;
    const key = val.toLowerCase();
    let cls = 'bg-slate-100 text-slate-700 border border-slate-200';
    if (key === 'solid') cls = 'bg-indigo-50 text-indigo-800 border border-indigo-200';
    else if (key === 'yarn dyed') cls = 'bg-purple-50 text-purple-800 border border-purple-200';
    else if (key === 'print') cls = 'bg-amber-50 text-amber-800 border border-amber-200';
    else if (key.includes('yarn dyed') && key.includes('print')) cls = 'bg-fuchsia-50 text-fuchsia-800 border border-fuchsia-200';
    else if (key === 'grey') cls = 'bg-slate-100 text-slate-700 border border-slate-200';
    return `<span class="ocr-pill-trunc px-1.5 py-0.5 rounded-full text-[10.5px] font-bold ${cls}" data-tip="${this.esc(val)}">${this.esc(val)}</span>`;
  },

  renderTable(data) {
    const startIdx = (this.page - 1) * (data.limit || 100);
    const endIdx = Math.min(data.totalMatched || 0, startIdx + (data.rows?.length || 0));
    document.getElementById('ocr-showing-info').textContent = data.totalMatched > 0
      ? `Showing ${this.fmtNum(startIdx + 1)} – ${this.fmtNum(endIdx)} of ${this.fmtNum(data.totalMatched)} ${data.viewMode === 'orders' ? 'orders' : 'groups'}`
      : 'No matching records';
    document.getElementById('ocr-page-info').textContent = `Page ${this.page} / ${this.totalPages}`;
    document.getElementById('ocr-prev-btn').disabled = this.page <= 1;
    document.getElementById('ocr-next-btn').disabled = this.page >= this.totalPages;

    const colgroup = document.getElementById('ocr-colgroup');
    const thead = document.getElementById('ocr-thead');
    const tbody = document.getElementById('ocr-tbody');
    const tfoot = document.getElementById('ocr-tfoot');
    const isDes = this.basis === 'des';
    const k = data.kpis || {};

    if (data.viewMode !== 'orders') {
      const labelTitle = data.viewMode === 'buyer' ? 'Buyer' : (data.viewMode === 'merch' ? 'Merchandiser' : 'Month');
      if (colgroup) {
        const gw = ['15%', '5%', '8%', '8%', '6.8%', '6.5%', '7%', '7.5%', '6.2%', '8%', '8%', '8%', '6%'];
        colgroup.innerHTML = gw.map(w => `<col style="width:${w}">`).join('');
      }
      thead.innerHTML = `
        <tr>
          <th>${labelTitle}</th>
          <th class="text-right">Ord</th>
          <th class="text-right" data-tip="Profit / Loss / Pending Sales Orders">P / L / Pend</th>
          <th class="text-right" data-tip="Order Mtr / Dispatched Mtr">Ord / Desp</th>
          <th class="text-right">Grey Yarn</th>
          <th class="text-right">Dyeing</th>
          <th class="text-right" data-tip="Sizing + Weaving">Size+Wve</th>
          <th class="text-right" data-tip="Washing + Finished LOT Transfer In + Cloth Purchase + Grey Transfer In + Sales Charges + Other Expenses">Wash/Pur+</th>
          <th class="text-right" data-tip="Less: Yarn Return + Debit Note + Grey Transfer Out + Finished LOT Transfer Out">Less</th>
          <th class="text-right">Net Spend</th>
          <th class="text-right">Sales</th>
          <th class="text-right">P&amp;L</th>
          <th class="text-right">Margin</th>
        </tr>`;
      if (!data.rows || data.rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="13" class="px-4 py-10 text-center text-slate-400">No matching groups.</td></tr>`;
        if (tfoot) tfoot.innerHTML = '';
        return;
      }
      const gSum = data.rows.reduce((a, g) => {
        a.orders += Number(g.orders) || 0;
        a.p += Number(g.profitOrders) || 0;
        a.l += Number(g.lossOrders) || 0;
        a.pend += Number(g.pendingOrders) || 0;
        a.orMtr += Number(g.orMtr) || 0;
        a.desMtr += Number(g.desMtr) || 0;
        a.gry += Number(g.gryYnAmt) || 0;
        a.dye += Number(g.dyeingAmt) || 0;
        a.sw += (Number(g.sizingAmt) || 0) + (Number(g.weavingAmt) || 0);
        a.wp += (Number(g.washingAmt) || 0) + (Number(g.lotWashInAmt) || 0) + (Number(g.clothPurOnlyAmt) || 0) + (Number(g.trfInAmt) || 0) + (Number(g.salesOtherChgAmt) || 0) + (Number(g.othAmt) || 0);
        a.less += Number(g.totalLess ?? ((g.ynRtnAmt || 0) + (g.debtAmt || 0) + (g.trfOutAmt || 0) + (g.lotWashOutAmt || 0))) || 0;
        a.net += Number(g.netExpen) || 0;
        a.sales += Number(g.salesValue) || 0;
        a.pnl += Number(g.profitLoss) || 0;
        return a;
      }, { orders: 0, p: 0, l: 0, pend: 0, orMtr: 0, desMtr: 0, gry: 0, dye: 0, sw: 0, wp: 0, less: 0, net: 0, sales: 0, pnl: 0 });
      const gMargin = gSum.sales > 0.01 ? (gSum.pnl / gSum.sales) * 100 : 0;
      const gDenom = isDes ? gSum.desMtr : gSum.orMtr;
      if (tfoot) {
        const showGrand = (data.totalMatched || 0) > data.rows.length && k.salesValue !== undefined;
        const pageRow = `
          <tr class="bg-slate-100/95 text-[11px] font-black">
            <td class="px-2 py-2 text-slate-900">${showGrand ? `PAGE TOTAL (${data.rows.length})` : `TOTAL (${data.rows.length} groups)`}</td>
            <td class="px-1.5 py-2 text-right tabular-nums">${this.fmtNum(gSum.orders)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ocr-sub"><span class="text-emerald-700">${gSum.p}</span>/<span class="text-rose-700">${gSum.l}</span>/<span class="text-amber-700">${gSum.pend}</span></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap"><div>${this.fmtM(gSum.orMtr)}</div><div class="ocr-sub text-indigo-700">${this.fmtM(gSum.desMtr)}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(gSum.gry)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(gSum.dye)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(gSum.sw)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(gSum.wp)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-emerald-700">${gSum.less > 0 ? `−${this.fmtMoney(gSum.less)}` : '—'}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap bg-amber-50/70 text-amber-950"><div>${this.fmtMoney(gSum.net)}</div><div class="ocr-sub text-amber-800">${gDenom > 0 ? `${this.fmtRate(gSum.net / gDenom)}/m` : '—'}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap bg-indigo-50/70 text-indigo-950"><div>${this.fmtMoney(gSum.sales)}</div><div class="ocr-sub text-indigo-700">${gSum.desMtr > 0 ? `${this.fmtRate(gSum.sales / gSum.desMtr)}/m` : '—'}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${gSum.pnl >= 0 ? 'bg-emerald-50/70 text-emerald-800' : 'bg-rose-50/70 text-rose-800'}"><div>${this.fmtMoney(gSum.pnl)}</div><div class="ocr-sub">${gSum.desMtr > 0 ? `${this.fmtRate(gSum.pnl / gSum.desMtr)}/m` : '—'}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${gSum.pnl >= 0 ? 'text-emerald-800' : 'text-rose-800'}">${gSum.sales > 0 ? `${gMargin >= 0 ? '+' : ''}${gMargin.toFixed(1)}%` : '—'}</td>
          </tr>`;
        const grandRow = showGrand ? (() => {
          const gd = isDes ? (k.desMtr || 0) : (k.orMtr || 0);
          const gWp = (k.washingAmt || 0) + (k.lotWashInAmt || 0) + (k.clothPurOnlyAmt || 0) + (k.trfInAmt || 0) + (k.salesOtherChgAmt || 0) + (k.othAmt || 0);
          const gLess = k.totalLess ?? ((k.ynRtnAmt || 0) + (k.debtAmt || 0) + (k.trfOutAmt || 0) + (k.lotWashOutAmt || 0));
          const gm = (k.salesValue || 0) > 0.01 ? ((k.profitLoss || 0) / k.salesValue) * 100 : 0;
          return `
            <tr class="bg-indigo-950 text-white text-[11px] font-black border-t border-indigo-800">
              <td class="px-2 py-2">GRAND TOTAL (${this.fmtNum(data.totalMatched)})</td>
              <td class="px-1.5 py-2 text-right tabular-nums">${this.fmtNum(k.totalOrders || 0)}</td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-[9.5px]"><span class="text-emerald-300">${k.profitOrders || 0}</span>/<span class="text-rose-300">${k.lossOrders || 0}</span>/<span class="text-amber-300">${k.pendingSalesOrders || 0}</span></td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap"><div>${this.fmtM(k.orMtr)}</div><div class="text-[9.5px] text-indigo-200">${this.fmtM(k.desMtr)}</div></td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(k.gryYnAmt)}</td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(k.dyeingAmt)}</td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney((k.sizingAmt || 0) + (k.weavingAmt || 0))}</td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(gWp)}</td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-emerald-300">${gLess > 0 ? `−${this.fmtMoney(gLess)}` : '—'}</td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-amber-200"><div>${this.fmtMoney(k.netExpen)}</div><div class="text-[9.5px]">${gd > 0 ? `${this.fmtRate(k.netExpen / gd)}/m` : '—'}</div></td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-indigo-100"><div>${this.fmtMoney(k.salesValue)}</div><div class="text-[9.5px]">${k.desMtr > 0 ? `${this.fmtRate(k.salesValue / k.desMtr)}/m` : '—'}</div></td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${k.profitLoss >= 0 ? 'text-emerald-300' : 'text-rose-300'}"><div>${this.fmtMoney(k.profitLoss)}</div><div class="text-[9.5px]">${k.desMtr > 0 ? `${this.fmtRate(k.profitLoss / k.desMtr)}/m` : '—'}</div></td>
              <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${k.profitLoss >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${k.salesValue > 0 ? `${gm >= 0 ? '+' : ''}${gm.toFixed(1)}%` : '—'}</td>
            </tr>`;
        })() : '';
        tfoot.innerHTML = pageRow + grandRow;
      }
      tbody.innerHTML = data.rows.map(g => {
        const isPos = g.profitLoss >= 0;
        const costPm = isDes ? g.costPerDesMtr : g.costPerOrdMtr;
        const washPurPlus = (g.washingAmt || 0) + (g.lotWashInAmt || 0) + (g.clothPurOnlyAmt || 0) + (g.trfInAmt || 0) + (g.salesOtherChgAmt || 0) + (g.othAmt || 0);
        const lessAmt = g.totalLess ?? ((g.ynRtnAmt || 0) + (g.debtAmt || 0) + (g.trfOutAmt || 0) + (g.lotWashOutAmt || 0));
        const clickAttr = data.viewMode === 'buyer'
          ? `onclick="OcrPnl.filterByBuyer('${this.esc(g.key).replace(/'/g, "\\'")}')"`
          : (data.viewMode === 'merch' ? `onclick="OcrPnl.filterByMerch('${this.esc(g.key).replace(/'/g, "\\'")}')"` : '');
        return `
          <tr ${clickAttr} class="${clickAttr ? 'cursor-pointer hover:bg-slate-50' : ''}">
            <td class="font-black text-slate-900"><span class="ocr-trunc ocr-main" data-tip="${this.esc(g.label)}">${this.esc(g.label)}</span></td>
            <td class="text-right font-bold tabular-nums ocr-main">${this.fmtNum(g.orders)}</td>
            <td class="text-right tabular-nums whitespace-nowrap ocr-sub">
              <span class="text-emerald-700 font-bold">${g.profitOrders}</span>/<span class="text-rose-700 font-bold">${g.lossOrders}</span>/<span class="text-amber-700 font-bold">${g.pendingOrders}</span>
            </td>
            <td class="text-right tabular-nums whitespace-nowrap">
              <div class="font-semibold text-slate-800 ocr-main">${this.fmtM(g.orMtr)}</div>
              <div class="ocr-sub text-indigo-700 font-bold">${this.fmtM(g.desMtr)}</div>
            </td>
            <td class="text-right tabular-nums whitespace-nowrap font-semibold">${this.fmtMoney(g.gryYnAmt)}</td>
            <td class="text-right tabular-nums whitespace-nowrap font-semibold">${this.fmtMoney(g.dyeingAmt)}</td>
            <td class="text-right tabular-nums whitespace-nowrap font-semibold">${this.fmtMoney(g.sizingAmt + g.weavingAmt)}</td>
            <td class="text-right tabular-nums whitespace-nowrap font-semibold">${this.fmtMoney(washPurPlus)}</td>
            <td class="text-right tabular-nums whitespace-nowrap ${lessAmt > 0 ? 'text-emerald-700 font-semibold' : 'text-slate-400'}">${lessAmt > 0 ? `−${this.fmtMoney(lessAmt)}` : '—'}</td>
            <td class="text-right tabular-nums whitespace-nowrap bg-amber-50/30">
              <div class="font-black text-amber-950 ocr-main">${this.fmtMoney(g.netExpen)}</div>
              <div class="ocr-sub text-amber-800 font-semibold">${this.fmtRate(costPm)}/m</div>
            </td>
            <td class="text-right tabular-nums whitespace-nowrap bg-indigo-50/30">
              <div class="font-black text-indigo-950 ocr-main">${this.fmtMoney(g.salesValue)}</div>
              <div class="ocr-sub text-indigo-700 font-semibold">${this.fmtRate(g.salesPerDesMtr)}/m</div>
            </td>
            <td class="text-right font-black tabular-nums whitespace-nowrap ${isPos ? 'text-emerald-700 bg-emerald-50/30' : 'text-rose-700 bg-rose-50/30'}">
              <div class="ocr-main">${this.fmtMoney(g.profitLoss)}</div>
              <div class="ocr-sub font-semibold">${this.fmtRate(g.pnlPerDesMtr)}/m</div>
            </td>
            <td class="text-right font-black tabular-nums whitespace-nowrap ocr-main ${isPos ? 'text-emerald-700' : 'text-rose-700'}">
              ${g.salesValue > 0 ? `${g.marginPct >= 0 ? '+' : ''}${g.marginPct.toFixed(1)}%` : '—'}
            </td>
          </tr>`;
      }).join('');
      return;
    }

    if (colgroup) {
      const ow = ['15.5%', '9.5%', '8.5%', '7%', '6.2%', '6%', '6.5%', '7%', '6%', '7.3%', '6.7%', '7.8%', '6%'];
      colgroup.innerHTML = ow.map(w => `<col style="width:${w}">`).join('');
    }
    thead.innerHTML = `
      <tr>
        <th data-tip="Order / Design No, Buyer, Merchandiser & Cloth Transfers">Design / Buyer</th>
        <th data-tip="Fabric Type & Quality">Fabric</th>
        <th data-tip="Result Status, Running/Completed, Market & Order Type">Status</th>
        <th class="text-right" data-tip="Order Mtr (top) / Dispatched Mtr (bottom)">Ord/Desp</th>
        <th class="text-right" data-tip="Grey Yarn Cost">Grey Yarn</th>
        <th class="text-right" data-tip="Dyeing Cost">Dyeing</th>
        <th class="text-right" data-tip="Warping/Sizing + Weaving (Vendor + DL Bulk)">Size+Wve</th>
        <th class="text-right" data-tip="Washing + Finished LOT Transfer In + Cloth Purchase + Grey Transfer In + Sales Charges + Other Expenses">Wash/Pur+</th>
        <th class="text-right" data-tip="Less: Yarn Return + Debit Note + Grey Transfer Out + Finished LOT Transfer Out">Less</th>
        <th class="text-right" data-tip="Total Net Spend (${isDes ? '₹ per Dispatched Mtr' : '₹ per Ordered Mtr'})">Spend</th>
        <th class="text-right" data-tip="Realized Sales Value & Rate/m">Sales</th>
        <th class="text-right" data-tip="Profit / Loss & Rate/m">P&amp;L</th>
        <th class="text-right" data-tip="Profit / Loss Margin %">Margin</th>
      </tr>`;

    if (!data.rows || data.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="13" class="px-4 py-10 text-center text-slate-400">No orders match the current filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      return;
    }

    if (tfoot) {
      const oSum = data.rows.reduce((a, r) => {
        a.orMtr += Number(r.orMtr) || 0;
        a.desMtr += Number(r.desMtr) || 0;
        a.gry += Number(r.gryYnAmt) || 0;
        a.dye += Number(r.dyeingAmt) || 0;
        a.sw += (Number(r.sizingAmt) || 0) + (Number(r.weavingAmt) || 0);
        a.wp += (Number(r.washingAmt) || 0) + (Number(r.lotWashInAmt) || 0) + (Number(r.clothPurOnlyAmt) || 0) + (Number(r.trfInAmt) || 0) + (Number(r.othAmt) || 0) + (Number(r.salesOtherChgAmt) || 0);
        a.less += (Number(r.ynRtnAmt) || 0) + (Number(r.debtAmt) || 0) + (Number(r.trfOutAmt) || 0) + (Number(r.lotWashOutAmt) || 0);
        a.net += Number(r.adjNetExpen) || 0;
        a.sales += Number(r.salesValue) || 0;
        a.pnl += Number(r.adjProfitLoss) || 0;
        return a;
      }, { orMtr: 0, desMtr: 0, gry: 0, dye: 0, sw: 0, wp: 0, less: 0, net: 0, sales: 0, pnl: 0 });
      const oDenom = isDes ? oSum.desMtr : oSum.orMtr;
      const oMargin = oSum.sales > 0.01 ? (oSum.pnl / oSum.sales) * 100 : 0;
      const showGrand = (data.totalMatched || 0) > data.rows.length && k.salesValue !== undefined;
      const pRow = `
        <tr class="bg-slate-100/95 text-[11px] font-black">
          <td colspan="3" class="px-2 py-2 text-slate-900">${showGrand ? `PAGE TOTAL (${data.rows.length} orders)` : `TOTAL (${data.rows.length} orders)`}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap"><div>${this.fmtM(oSum.orMtr)}</div><div class="ocr-sub text-indigo-700">${this.fmtM(oSum.desMtr)}</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(oSum.gry)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(oSum.dye)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(oSum.sw)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(oSum.wp)}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-emerald-700">${oSum.less > 0 ? `−${this.fmtMoney(oSum.less)}` : '—'}</td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap bg-amber-50/70 text-amber-950"><div>${this.fmtMoney(oSum.net)}</div><div class="ocr-sub text-amber-800">${oDenom > 0 ? `${this.fmtRate(oSum.net / oDenom)}/m` : '—'}</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap bg-indigo-50/70 text-indigo-950"><div>${this.fmtMoney(oSum.sales)}</div><div class="ocr-sub text-indigo-700">${oSum.desMtr > 0 ? `${this.fmtRate(oSum.sales / oSum.desMtr)}/m` : '—'}</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${oSum.pnl >= 0 ? 'bg-emerald-50/70 text-emerald-800' : 'bg-rose-50/70 text-rose-800'}"><div>${this.fmtMoney(oSum.pnl)}</div><div class="ocr-sub">${oSum.desMtr > 0 ? `${this.fmtRate(oSum.pnl / oSum.desMtr)}/m` : '—'}</div></td>
          <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${oSum.pnl >= 0 ? 'text-emerald-800' : 'text-rose-800'}">${oSum.sales > 0 ? `${oMargin >= 0 ? '+' : ''}${oMargin.toFixed(1)}%` : '—'}</td>
        </tr>`;
      const gRow = showGrand ? (() => {
        const gd = isDes ? (k.desMtr || 0) : (k.orMtr || 0);
        const gWp = (k.washingAmt || 0) + (k.lotWashInAmt || 0) + (k.clothPurOnlyAmt || 0) + (k.trfInAmt || 0) + (k.salesOtherChgAmt || 0) + (k.othAmt || 0);
        const gLess = k.totalLess ?? ((k.ynRtnAmt || 0) + (k.debtAmt || 0) + (k.trfOutAmt || 0) + (k.lotWashOutAmt || 0));
        const gm = (k.salesValue || 0) > 0.01 ? ((k.profitLoss || 0) / k.salesValue) * 100 : 0;
        return `
          <tr class="bg-indigo-950 text-white text-[11px] font-black border-t border-indigo-800">
            <td colspan="3" class="px-2 py-2">GRAND TOTAL (${this.fmtNum(data.totalMatched)} orders)</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap"><div>${this.fmtM(k.orMtr)}</div><div class="text-[9.5px] text-indigo-200">${this.fmtM(k.desMtr)}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(k.gryYnAmt)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(k.dyeingAmt)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney((k.sizingAmt || 0) + (k.weavingAmt || 0))}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtMoney(gWp)}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-emerald-300">${gLess > 0 ? `−${this.fmtMoney(gLess)}` : '—'}</td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-amber-200"><div>${this.fmtMoney(k.netExpen)}</div><div class="text-[9.5px]">${gd > 0 ? `${this.fmtRate(k.netExpen / gd)}/m` : '—'}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap text-indigo-100"><div>${this.fmtMoney(k.salesValue)}</div><div class="text-[9.5px]">${k.desMtr > 0 ? `${this.fmtRate(k.salesValue / k.desMtr)}/m` : '—'}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${k.profitLoss >= 0 ? 'text-emerald-300' : 'text-rose-300'}"><div>${this.fmtMoney(k.profitLoss)}</div><div class="text-[9.5px]">${k.desMtr > 0 ? `${this.fmtRate(k.profitLoss / k.desMtr)}/m` : '—'}</div></td>
            <td class="px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${k.profitLoss >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${k.salesValue > 0 ? `${gm >= 0 ? '+' : ''}${gm.toFixed(1)}%` : '—'}</td>
          </tr>`;
      })() : '';
      tfoot.innerHTML = pRow + gRow;
    }

    tbody.innerHTML = data.rows.map(r => {
      const denom = isDes ? (r.desMtr > 0.01 ? r.desMtr : 0) : (r.orMtr > 0.01 ? r.orMtr : 0);
      const pm = (amt) => denom > 0 && Math.abs(amt) > 0.01 ? `<div class="ocr-sub text-slate-500">${this.fmtRate(amt / denom)}/m</div>` : '';
      const sizeWeave = r.sizingAmt + r.weavingAmt;
      const washPurOth = r.washingAmt + (r.lotWashInAmt || 0) + r.clothPurOnlyAmt + r.trfInAmt + r.othAmt + (r.salesOtherChgAmt || 0);
      const lessAmt = r.ynRtnAmt + r.debtAmt + r.trfOutAmt + (r.lotWashOutAmt || 0);
      const dispSpend = r.adjNetExpen;
      const dispPnl = r.adjProfitLoss;
      const dispPos = dispPnl >= 0;
      const dispSpendPm = denom > 0 ? dispSpend / denom : 0;
      const dispPnlPm = denom > 0 ? dispPnl / denom : 0;
      const dispMargin = r.adjMarginPct;
      const trfInText = r.trfInMtr > 0 ? `← Trf: ${this.fmtM(r.trfInMtr)}${r.trfInRate > 0 ? ` @${this.fmtRate(r.trfInRate)}` : ''}` : '';
      const trfInTip = r.trfInMtr > 0 ? `Cloth Transfer In: ${this.fmtM(r.trfInMtr)}${r.trfInRate > 0 ? ` @ ${this.fmtRate(r.trfInRate)}/m` : ''} = ${this.fmtMoney(r.trfInAmt, false)}${(r.trfInDesigns || []).length ? ` • From ${r.trfInDesigns.join(', ')}` : ''}` : '';
      const trfOutText = r.trfOutMtr > 0 ? `→ Out: ${this.fmtM(r.trfOutMtr)}${r.trfOutRate > 0 ? ` @${this.fmtRate(r.trfOutRate)}` : ''}` : '';
      const trfOutTip = r.trfOutMtr > 0 ? `Cloth Transfer Out: ${this.fmtM(r.trfOutMtr)}${r.trfOutRate > 0 ? ` @ ${this.fmtRate(r.trfOutRate)}/m` : ''} = ${this.fmtMoney(r.trfOutAmt, false)}${(r.trfOutDesigns || []).length ? ` • To ${r.trfOutDesigns.join(', ')}` : ''}` : '';
      const lotInText = r.lotTrfInMtr > 0 ? `← LOT: ${this.fmtM(r.lotTrfInMtr)}${r.lotWashInRate > 0 ? ` @${this.fmtRate(r.lotWashInRate)}` : ''}` : '';
      const lotInTip = r.lotTrfInMtr > 0 ? `Finished LOT Transfer In (All Process): ${this.fmtM(r.lotTrfInMtr)}${r.lotWashInRate > 0 ? ` @ ${this.fmtRate(r.lotWashInRate)}/m` : ''} = ${this.fmtMoney(r.lotWashInAmt, false)}${(r.lotInProdRate > 0 || r.lotInWashRate > 0) ? ` (Prod ${this.fmtRate(r.lotInProdRate)} + Wash ${this.fmtRate(r.lotInWashRate)})` : ''}${(r.lotTrfInDesigns || []).length ? ` • From ${r.lotTrfInDesigns.join(', ')}` : ''}` : '';
      const lotOutText = r.lotTrfOutMtr > 0 ? `→ LOT: ${this.fmtM(r.lotTrfOutMtr)}${r.lotWashOutRate > 0 ? ` @${this.fmtRate(r.lotWashOutRate)}` : ''}` : '';
      const lotOutTip = r.lotTrfOutMtr > 0 ? `Finished LOT Transfer Out (All Process Credit): ${this.fmtM(r.lotTrfOutMtr)}${r.lotWashOutRate > 0 ? ` @ ${this.fmtRate(r.lotWashOutRate)}/m` : ''} = ${this.fmtMoney(r.lotWashOutAmt, false)}${(r.lotOutProdRate > 0 || r.lotOutWashRate > 0) ? ` (Prod ${this.fmtRate(r.lotOutProdRate)} + Wash ${this.fmtRate(r.lotOutWashRate)})` : ''}${(r.lotTrfOutDesigns || []).length ? ` • To ${r.lotTrfOutDesigns.join(', ')}` : ''}` : '';
      const erpFlag = r.ostStatus === 'Completed' ? 'ERP: Closed' : 'ERP: Open';
      const statusMeta = `${erpFlag} • ${r.countryType === 'Export' ? 'Exp' : 'Dom'}`;
      const statusTip = r.ostStatus === 'Completed'
        ? `ERP Order Close flag (Com=1) — manually closed in ERP; may still have 0 sales. • ${r.countryType}${r.orderType && r.orderType !== '-' ? ` • ${r.orderType}` : ''}`
        : `ERP Order Open flag (Com=0) • ${r.countryType}${r.orderType && r.orderType !== '-' ? ` • ${r.orderType}` : ''}`;
      const isLowDesp = r.desMtr > 0.01 && r.orMtr > 0.01 && (r.desMtr / r.orMtr) < 0.1;
      const despPct = r.orMtr > 0.01 ? ((r.desMtr / r.orMtr) * 100) : 0;
      const lowDespTip = isLowDesp
        ? `Only ${despPct.toFixed(2)}% dispatched (${this.fmtM(r.desMtr)} of ${this.fmtM(r.orMtr)}). Full spend ÷ dispatched m looks high (${this.fmtRate(dispSpend / r.desMtr)}/m); per ordered m = ${this.fmtRate(dispSpend / r.orMtr)}/m.`
        : '';
      const marginText = r.salesValue > 0.01
        ? `${dispMargin >= 0 ? '+' : ''}${dispMargin.toFixed(1)}%`
        : (r.resultStatus === 'CREDIT_ONLY' ? 'Credit' : (dispSpend > 0.01 ? (r.desMtr > 0.01 ? '0 Sales' : 'No Sales') : '—'));

      return `
        <tr onclick="OcrPnl.openDetail('${this.esc(r.designNo)}')" class="cursor-pointer hover:bg-indigo-50/40 transition-colors">
          <td>
            <div class="flex items-center gap-1 min-w-0">
              <span class="px-1 rounded bg-slate-100 text-slate-700 text-[9.5px] font-bold shrink-0">${this.esc(r.orgSh)}</span>
              <span class="ocr-main text-slate-900 hover:text-indigo-700 ocr-trunc">${this.esc(r.designNo)}</span>
              ${r.isInternalBuyer ? `<span class="px-1 rounded bg-slate-200/80 text-slate-700 text-[9px] font-bold shrink-0" data-tip="Internal house order (Dinesh Exports)">Internal</span>` : ''}
            </div>
            <div class="ocr-sub text-slate-700 font-medium ocr-trunc" data-tip="${this.esc(r.buyerName)}">${this.esc(r.buyerName)}</div>
            <div class="ocr-sub text-slate-400 ocr-trunc" data-tip="${this.esc(`${r.merchandiser} • ${r.orderDate}`)}">${this.esc(r.merchandiser)} • ${this.esc(r.orderDate)}</div>
            ${trfInText ? `<div class="mt-0.5"><span class="ocr-pill-trunc px-1 rounded bg-fuchsia-50 text-fuchsia-800 border border-fuchsia-200 text-[10px] font-bold" data-tip="${this.esc(trfInTip)}">${this.esc(trfInText)}</span></div>` : ''}
            ${trfOutText ? `<div class="mt-0.5"><span class="ocr-pill-trunc px-1 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold" data-tip="${this.esc(trfOutTip)}">${this.esc(trfOutText)}</span></div>` : ''}
            ${lotInText ? `<div class="mt-0.5"><span class="ocr-pill-trunc px-1 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-bold" data-tip="${this.esc(lotInTip)}">${this.esc(lotInText)}</span></div>` : ''}
            ${lotOutText ? `<div class="mt-0.5"><span class="ocr-pill-trunc px-1 rounded bg-orange-50 text-orange-800 border border-orange-200 text-[10px] font-bold" data-tip="${this.esc(lotOutTip)}">${this.esc(lotOutText)}</span></div>` : ''}
          </td>
          <td>
            <div>${this.fabricBadge(r.fabricType)}</div>
            ${r.quality ? `<div class="ocr-sub text-slate-500 ocr-trunc mt-0.5" data-tip="${this.esc(r.quality)}">${this.esc(r.quality)}</div>` : ''}
          </td>
          <td>
            <div>${this.resultBadge(r)}</div>
            <div class="ocr-sub text-slate-500 ocr-trunc mt-0.5" data-tip="${this.esc(statusTip)}">${this.esc(statusMeta)}</div>
            <div class="ocr-sub text-indigo-700 ocr-trunc" data-tip="${this.esc(r.orderType)}">${this.esc(r.orderType)}</div>
          </td>
          <td class="text-right tabular-nums whitespace-nowrap">
            <div class="ocr-main text-slate-800">${this.fmtM(r.orMtr)}</div>
            <div class="ocr-sub font-bold ${isLowDesp ? 'text-amber-700' : (r.desMtr > 0 ? 'text-indigo-700' : 'text-slate-400')}" ${isLowDesp ? `data-tip="${this.esc(lowDespTip)}"` : ''}>${this.fmtM(r.desMtr)}${isLowDesp ? ` (${despPct < 1 ? despPct.toFixed(2) : despPct.toFixed(1)}%)` : ''}</div>
          </td>
          <td class="text-right tabular-nums whitespace-nowrap">
            <div class="text-slate-800 font-semibold ocr-main">${r.gryYnAmt > 0 ? this.fmtMoney(r.gryYnAmt) : '—'}</div>
            ${pm(r.gryYnAmt)}
          </td>
          <td class="text-right tabular-nums whitespace-nowrap">
            <div class="text-slate-800 font-semibold ocr-main">${r.dyeingAmt > 0 ? this.fmtMoney(r.dyeingAmt) : '—'}</div>
            ${pm(r.dyeingAmt)}
          </td>
          <td class="text-right tabular-nums whitespace-nowrap">
            <div class="text-slate-800 font-semibold ocr-main">${sizeWeave > 0 ? this.fmtMoney(sizeWeave) : '—'}</div>
            ${pm(sizeWeave)}
          </td>
          <td class="text-right tabular-nums whitespace-nowrap">
            <div class="text-slate-800 font-semibold ocr-main">${washPurOth > 0 ? this.fmtMoney(washPurOth) : '—'}</div>
            ${pm(washPurOth)}
          </td>
          <td class="text-right tabular-nums whitespace-nowrap">
            <div class="ocr-main ${lessAmt > 0 ? 'text-emerald-700 font-semibold' : 'text-slate-400'}">${lessAmt > 0 ? `−${this.fmtMoney(lessAmt)}` : '—'}</div>
          </td>
          <td class="text-right tabular-nums whitespace-nowrap bg-amber-50/30">
            <div class="font-black text-amber-950 ocr-main">${this.fmtMoney(dispSpend)}</div>
            <div class="ocr-sub font-bold text-amber-800" ${isLowDesp ? `data-tip="${this.esc(lowDespTip)}"` : ''}>${isDes && isLowDesp ? `ord ${this.fmtRate(dispSpend / r.orMtr)}/m` : (dispSpendPm > 0 ? `${this.fmtRate(dispSpendPm)}/m` : '—')}</div>
          </td>
          <td class="text-right tabular-nums whitespace-nowrap bg-indigo-50/30">
            <div class="font-black text-indigo-950 ocr-main">${r.salesValue > 0 ? this.fmtMoney(r.salesValue) : '—'}</div>
            <div class="ocr-sub font-bold text-indigo-700">${r.salesPerDesMtr > 0 ? `${this.fmtRate(r.salesPerDesMtr)}/m` : (r.rate > 0 ? `Ord ${this.fmtRate(r.rate)}` : '—')}</div>
          </td>
          <td class="text-right tabular-nums whitespace-nowrap ${dispPos ? 'bg-emerald-50/30' : 'bg-rose-50/30'}">
            <div class="font-black ocr-main ${dispPos ? 'text-emerald-700' : 'text-rose-700'}">${this.fmtMoney(dispPnl)}</div>
            <div class="ocr-sub font-bold ${dispPos ? 'text-emerald-600' : 'text-rose-600'}" ${isLowDesp ? `data-tip="${this.esc(lowDespTip)}"` : ''}>${isDes && isLowDesp ? `ord ${this.fmtRate(dispPnl / r.orMtr)}/m` : (dispPnlPm !== 0 ? `${this.fmtRate(dispPnlPm)}/m` : '—')}</div>
          </td>
          <td class="text-right font-black tabular-nums whitespace-nowrap ocr-main ${dispPos ? 'text-emerald-700' : 'text-rose-700'}">
            ${marginText}
          </td>
        </tr>`;
    }).join('');
  },

  filterByBuyer(buyer) {
    document.getElementById('ocr-filter-buyer').value = buyer;
    this.setViewMode('orders');
  },

  filterByMerch(merch) {
    document.getElementById('ocr-filter-merch').value = merch;
    this.setViewMode('orders');
  },

  async openDetail(designNo) {
    const modal = document.getElementById('ocr-detail-modal');
    const body = document.getElementById('ocr-modal-body');
    document.getElementById('ocr-modal-title').textContent = `${designNo} • OCR Profit & Loss Breakdown`;
    document.getElementById('ocr-modal-sub').textContent = 'Loading full per-meter costing & voucher ledger...';
    document.getElementById('ocr-modal-journey-link').href = `/order/${encodeURIComponent(designNo)}`;
    body.innerHTML = `<div class="py-10 text-center text-slate-400">Loading voucher &amp; bill details...</div>`;
    modal.classList.remove('hidden');

    try {
      const res = await fetch(`/api/ocr-pnl/detail/${encodeURIComponent(designNo)}`, { cache: 'no-store' });
      if (res.status === 401) { this.handleUnauthorized(); return; }
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed to load order detail');

      const s = json.summary;
      if (s && s.designNo) {
        this.selectedDesign = s.designNo;
        this.selectedSummary = s;
        this.renderKpis(this.buildSingleDesignKpis(s), this.lastData || { totalDatasetRows: 1, minDate: s.orderDate, maxDate: s.orderDate, queryTimeMs: json.queryTimeMs });
        this.renderScopeBadge(this.lastData || { totalMatched: 1, rows: [s] });
      }
      const trfIn = json.transfersIn || [];
      const trfOut = json.transfersOut || [];
      const lotTrfIn = json.lotTransfersIn || [];
      const lotTrfOut = json.lotTransfersOut || [];
      const hasTrf = trfIn.length > 0 || trfOut.length > 0;
      this.modalLedger = json.ledger || [];
      this.modalTypeFilter = 'ALL';
      document.getElementById('ocr-modal-sub').textContent = s
        ? `${s.buyerName} • Fabric: ${s.fabricType || '—'} • Merch: ${s.merchandiser} • ${s.ostStatus} • ${s.countryType} • ${json.ledger.length} entries (${json.queryTimeMs}ms)`
        : `${json.ledger.length} ledger entries`;

      const trfInNote = trfIn.length > 0
        ? `From ${Array.from(new Set(trfIn.map(t => t.fromDesign))).join(', ')} • ${this.fmtM(s.trfInMtr)} @ ${this.fmtRate(s.trfInRate)}/m`
        : '';
      const lotInBreak = s && (s.lotInProdRate > 0 || s.lotInWashRate > 0)
        ? ` [Prod ${this.fmtRate(s.lotInProdRate)} + Wash ${this.fmtRate(s.lotInWashRate)}]`
        : '';
      const lotInNote = lotTrfIn.length > 0
        ? `From ${Array.from(new Set(lotTrfIn.map(t => t.fromDesign))).join(', ')} • ${this.fmtM(s.lotTrfInMtr)} @ ${this.fmtRate(s.lotWashInRate)}/m${lotInBreak}`
        : '';
      const salesChgRows = (json.ledger || []).filter(x => x.stype === 'Sales Other Charges');
      const salesChgNote = salesChgRows.length > 0
        ? salesChgRows.slice(0, 4).map(x => `${x.itemDesc} (${this.fmtMoney(x.amt, false)})`).join(' • ')
          + (salesChgRows.length > 4 ? ` • +${salesChgRows.length - 4} more in ledger below` : '')
        : '';
      const salesChgAmt = s ? (s.salesOtherChgAmt || 0) : 0;
      const lotWashInAmt = s ? (s.lotWashInAmt || 0) : 0;
      const lotWashOutAmt = s ? (s.lotWashOutAmt || 0) : 0;
      const grossInclTrf = s ? (s.expen + (s.trfInAmt || 0) + lotWashInAmt + salesChgAmt) : 0;
      const netSpendFinal = s ? s.adjNetExpen : 0;
      const pnlFinal = s ? s.adjProfitLoss : 0;
      const marginFinal = s ? s.adjMarginPct : 0;
      const estOrdPnlFinal = s ? (s.ordAmt - netSpendFinal) : 0;
      const totalLess = s ? ((s.ynRtnAmt || 0) + (s.debtAmt || 0) + (s.trfOutAmt || 0) + lotWashOutAmt) : 0;

      const exclOthAmt = s ? (s.excludedOthFabricAmt || 0) : 0;
      const exclOthReason = (s && s.excludedOthReason) || 'Cloth Transfer / Cloth Purchase';
      const exclOthNote = exclOthAmt > 0
        ? `Excluded ${this.fmtMoney(exclOthAmt, false)} manual Grey Stock / FABRIC COST (${exclOthReason} used instead)`
        : '';

      const heads = s ? [
        ['Grey Yarn', s.gryYnAmt, '#0891b2', ''],
        ['Cloth Purchase', s.clothPurOnlyAmt, '#6366f1', ''],
        ['Cloth Transfer', s.trfInAmt || 0, '#c026d3', trfInNote],
        ['Dyeing', s.dyeingAmt, '#ec4899', ''],
        ['Warping / Sizing', s.sizingAmt, '#d97706', ''],
        ['Weaving', s.vendorWeaveAmt, '#059669', ''],
        ['DL Bulk Dev', s.dlBulkAmt, '#10b981', ''],
        ['Washing / Process', s.washingAmt, '#ea580c', ''],
        ['LOT / Process Transfer (All Cost)', lotWashInAmt, '#0d9488', lotInNote],
        ['Sales Other Charges (GRA)', salesChgAmt, '#0284c7', salesChgNote],
        ['Other Expenses', s.othAmt, '#64748b', exclOthNote]
      ] : [];

      const grossRows = heads.map(([lbl, amt, color, subNote]) => {
        const pct = grossInclTrf > 0 ? (amt / grossInclTrf) * 100 : 0;
        const pDes = s.desMtr > 0 ? amt / s.desMtr : 0;
        const pOrd = s.orMtr > 0 ? amt / s.orMtr : 0;
        const isTrfHighlight = lbl === 'Cloth Transfer' && amt > 0;
        const isLotHighlight = lbl === 'LOT / Process Transfer (All Cost)' && (amt > 0 || Boolean(subNote));
        const isChgHighlight = lbl === 'Sales Other Charges (GRA)' && amt > 0;
        const isExclNote = lbl === 'Other Expenses' && Boolean(subNote);
        const rowBg = isTrfHighlight ? 'bg-fuchsia-50/60' : (isLotHighlight ? 'bg-teal-50' : (isChgHighlight ? 'bg-sky-50/60' : ''));
        const labelCls = isTrfHighlight ? 'text-fuchsia-950 font-bold' : (isLotHighlight ? 'text-teal-950 font-bold' : (isChgHighlight ? 'text-sky-950 font-bold' : 'text-slate-800'));
        const noteCls = isChgHighlight ? 'text-sky-700' : (isLotHighlight ? 'text-teal-700' : (isExclNote ? 'text-amber-700' : 'text-fuchsia-700'));
        return `
          <tr class="${rowBg}">
            <td class="px-2.5 py-1.5 font-semibold ${labelCls}">
              <div class="flex items-center gap-1.5">
                <span class="w-2 h-2 rounded-full shrink-0" style="background:${color}"></span>
                <span>${this.esc(lbl)}</span>
              </div>
              ${subNote ? `<div class="pl-3.5 text-[10px] font-semibold ${noteCls}">${this.esc(subNote)}</div>` : ''}
            </td>
            <td class="px-2.5 py-1.5 text-right font-bold tabular-nums">${this.fmtMoney(amt, false)}</td>
            <td class="px-2.5 py-1.5 text-right font-semibold text-indigo-800 tabular-nums">${s.desMtr > 0 ? this.fmtRate(pDes) : '—'}</td>
            <td class="px-2.5 py-1.5 text-right font-semibold text-slate-700 tabular-nums">${s.orMtr > 0 ? this.fmtRate(pOrd) : '—'}</td>
            <td class="px-2.5 py-1.5 text-right tabular-nums w-32">
              <div class="flex items-center justify-end gap-1.5">
                <div class="w-16 h-1.5 rounded-full bg-slate-100 overflow-hidden"><div class="h-full" style="width:${Math.min(100, pct)}%;background:${color}"></div></div>
                <span class="text-[10px] font-bold text-slate-600 w-9">${pct.toFixed(1)}%</span>
              </div>
            </td>
          </tr>`;
      }).join('');

      const lessLabelParts = [
        `Yarn Return (${this.fmtMoney(s?.ynRtnAmt || 0, false)})`,
        `Debit Note (${this.fmtMoney(s?.debtAmt || 0, false)})`
      ];
      if (s && s.trfOutAmt > 0) {
        lessLabelParts.push(`Cloth Transfer Out (${this.fmtM(s.trfOutMtr)} @ ${this.fmtRate(s.trfOutRate)}/m = ${this.fmtMoney(s.trfOutAmt, false)})`);
      }
      if (s && lotWashOutAmt > 0) {
        const lotOutBreak = (s.lotOutProdRate > 0 || s.lotOutWashRate > 0)
          ? ` [Prod ${this.fmtRate(s.lotOutProdRate)} + Wash ${this.fmtRate(s.lotOutWashRate)}]`
          : '';
        lessLabelParts.push(`LOT / Process Transfer Out (${this.fmtM(s.lotTrfOutMtr)} @ ${this.fmtRate(s.lotWashOutRate)}/m${lotOutBreak} = ${this.fmtMoney(lotWashOutAmt, false)})`);
      }

      const summaryHtml = s ? `
        <div class="grid grid-cols-2 md:grid-cols-6 gap-2">
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div class="text-[9.5px] font-bold uppercase text-slate-500">Order / Desp Mtr</div>
            <div class="font-black text-slate-900 mt-0.5 tabular-nums">${this.fmtM(s.orMtr)}</div>
            <div class="text-[10px] text-indigo-700 font-bold tabular-nums">Desp: ${this.fmtM(s.desMtr)}</div>
          </div>
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div class="text-[9.5px] font-bold uppercase text-slate-500">Order Rate / Value</div>
            <div class="font-black text-slate-900 mt-0.5 tabular-nums">${this.fmtRate(s.rate)} /m</div>
            <div class="text-[10px] text-slate-600 tabular-nums">${this.fmtMoney(s.ordAmt, false)}</div>
          </div>
          <div class="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200">
            <div class="text-[9.5px] font-bold uppercase text-indigo-700">Realized Sales</div>
            <div class="font-black text-indigo-950 mt-0.5 tabular-nums">${this.fmtMoney(s.salesValue, false)}</div>
            <div class="text-[10px] text-indigo-700 font-bold tabular-nums">${s.desMtr > 0 ? `${this.fmtRate(s.salesPerDesMtr)} /m` : 'No dispatch yet'}</div>
          </div>
          <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
            <div class="text-[9.5px] font-bold uppercase text-amber-800">Net Spend (Cost)</div>
            <div class="font-black text-amber-950 mt-0.5 tabular-nums">${this.fmtMoney(netSpendFinal, false)}</div>
            <div class="text-[10px] text-amber-800 font-bold tabular-nums">${s.desMtr > 0 ? `${this.fmtRate(netSpendFinal / s.desMtr)} /des m` : `${this.fmtRate(s.orMtr > 0 ? netSpendFinal / s.orMtr : 0)} /ord m`}</div>
          </div>
          <div class="p-2.5 rounded-xl ${pnlFinal >= 0 ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'} border">
            <div class="text-[9.5px] font-bold uppercase ${pnlFinal >= 0 ? 'text-emerald-700' : 'text-rose-700'}">Actual P&amp;L</div>
            <div class="font-black ${pnlFinal >= 0 ? 'text-emerald-800' : 'text-rose-800'} mt-0.5 tabular-nums">${this.fmtMoney(pnlFinal, false)}</div>
            <div class="text-[10px] font-bold ${pnlFinal >= 0 ? 'text-emerald-700' : 'text-rose-700'} tabular-nums">${s.salesValue > 0 ? `${marginFinal >= 0 ? '+' : ''}${marginFinal.toFixed(1)}%` : 'Pending sales'}</div>
          </div>
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div class="text-[9.5px] font-bold uppercase text-slate-500">Est. vs Order Val</div>
            <div class="font-black ${estOrdPnlFinal >= 0 ? 'text-emerald-700' : 'text-rose-700'} mt-0.5 tabular-nums">${this.fmtMoney(estOrdPnlFinal, false)}</div>
            <div class="text-[10px] text-slate-500 tabular-nums">Stk: ${this.fmtM(s.prsStkMtr)}</div>
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 font-black text-slate-800 text-[11px] flex flex-wrap items-center justify-between gap-2">
            <span>Per-Meter Expense Breakdown</span>
            <div class="flex items-center gap-1.5 min-w-0">
              ${this.fabricBadge(s.fabricType)}
              <span class="text-[10px] font-semibold text-slate-500 truncate">${this.esc(s.quality || '')}</span>
            </div>
          </div>
          <table class="w-full text-[11px]">
            <thead class="bg-slate-50/70 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>
                <th class="px-2.5 py-1.5 text-left">Expense Head</th>
                <th class="px-2.5 py-1.5 text-right">Amount (₹)</th>
                <th class="px-2.5 py-1.5 text-right">₹ / Desp Mtr</th>
                <th class="px-2.5 py-1.5 text-right">₹ / Ord Mtr</th>
                <th class="px-2.5 py-1.5 text-right">Share</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">${grossRows}</tbody>
            <tfoot class="bg-slate-50 border-t border-slate-200 font-bold">
              <tr>
                <td class="px-2.5 py-1.5">Gross Expense (Expen)</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums">${this.fmtMoney(grossInclTrf, false)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums">${s.desMtr > 0 ? this.fmtRate(grossInclTrf / s.desMtr) : '—'}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums">${s.orMtr > 0 ? this.fmtRate(grossInclTrf / s.orMtr) : '—'}</td>
                <td class="px-2.5 py-1.5 text-right">100%</td>
              </tr>
              <tr class="text-emerald-700">
                <td class="px-2.5 py-1">Less: ${lessLabelParts.join(' + ')}</td>
                <td class="px-2.5 py-1 text-right tabular-nums">${totalLess > 0 ? `−${this.fmtMoney(totalLess, false)}` : '—'}</td>
                <td class="px-2.5 py-1 text-right tabular-nums">${totalLess > 0 && s.desMtr > 0 ? `−${this.fmtRate(totalLess / s.desMtr)}` : '—'}</td>
                <td class="px-2.5 py-1 text-right tabular-nums">${totalLess > 0 && s.orMtr > 0 ? `−${this.fmtRate(totalLess / s.orMtr)}` : '—'}</td>
                <td></td>
              </tr>
              <tr class="bg-amber-50/70 text-amber-950 font-black">
                <td class="px-2.5 py-1.5">Net Spend Total</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums">${this.fmtMoney(netSpendFinal, false)}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums">${s.desMtr > 0 ? this.fmtRate(netSpendFinal / s.desMtr) : '—'}</td>
                <td class="px-2.5 py-1.5 text-right tabular-nums">${s.orMtr > 0 ? this.fmtRate(netSpendFinal / s.orMtr) : '—'}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>` : '';

      const transferHtml = '';

      const typePills = `<div id="ocr-modal-pills" class="flex flex-wrap gap-1"></div>`;
      const ledgerHtml = `
        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <span class="font-black text-slate-800 text-[11px]">Voucher &amp; Bill Ledger (${json.ledger.length})</span>
            ${typePills}
          </div>
          <div class="overflow-x-auto max-h-80">
            <table class="w-full text-[10.5px]">
              <thead class="bg-slate-50 sticky top-0 border-b border-slate-200 text-[9.5px] uppercase text-slate-500">
                <tr>
                  <th class="px-2 py-1.5 text-left">Type</th>
                  <th class="px-2 py-1.5 text-left">Date</th>
                  <th class="px-2 py-1.5 text-left">Doc / Bill #</th>
                  <th class="px-2 py-1.5 text-left">Party / Vendor</th>
                  <th class="px-2 py-1.5 text-left">Item / Info</th>
                  <th class="px-2 py-1.5 text-right">Qty</th>
                  <th class="px-2 py-1.5 text-right">Rate</th>
                  <th class="px-2 py-1.5 text-right">Amount (₹)</th>
                </tr>
              </thead>
              <tbody id="ocr-modal-ledger-tbody" class="divide-y divide-slate-100"></tbody>
              <tfoot id="ocr-modal-ledger-tfoot" class="bg-slate-100 border-t-2 border-slate-300 font-black text-slate-900 text-[11px] sticky bottom-0"></tfoot>
            </table>
          </div>
        </div>`;

      body.innerHTML = summaryHtml + transferHtml + ledgerHtml;
      this._modalTypes = json.typeSummary || [];
      this.renderModalLedger();
    } catch (err) {
      body.innerHTML = `<div class="py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  setModalType(t) {
    this.modalTypeFilter = t;
    this.renderModalLedger();
  },

  renderModalLedger() {
    const pills = document.getElementById('ocr-modal-pills');
    const tbody = document.getElementById('ocr-modal-ledger-tbody');
    if (pills) {
      const list = [{ type: 'ALL', count: this.modalLedger.length }, ...(this._modalTypes || [])];
      pills.innerHTML = list.map(t => `
        <button type="button" onclick="OcrPnl.setModalType('${this.esc(t.type).replace(/'/g, "\\'")}')"
          class="px-2 py-0.5 rounded text-[9.5px] font-bold cursor-pointer ${this.modalTypeFilter === t.type ? 'bg-indigo-700 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'}">
          ${this.esc(t.type)} (${t.count})
        </button>`).join('');
    }
    if (tbody) {
      const rows = this.modalTypeFilter === 'ALL' ? this.modalLedger : this.modalLedger.filter(r => r.stype === this.modalTypeFilter);
      tbody.innerHTML = rows.map(r => {
        const isTrf = r.stype === 'Cloth Transfer';
        const isTrfOut = r.stype === 'Cloth Transfer Out';
        const isLotIn = r.stype === 'LOT Transfer In' || r.stype === 'Process Transfer In';
        const isLotOut = r.stype === 'LOT Transfer Out' || r.stype === 'Process Transfer Out';
        const isSalesChg = r.stype === 'Sales Other Charges';
        const isOth = r.stype === 'Oth/Gen Bills';
        const partyCell = r.linkDesign
          ? `<button type="button" onclick="OcrPnl.openDetail('${this.esc(r.linkDesign).replace(/'/g, "\\'")}')" class="font-bold underline decoration-dotted hover:text-indigo-700 cursor-pointer ${isTrf ? 'text-fuchsia-800' : (isLotIn ? 'text-teal-800' : (isLotOut ? 'text-orange-800' : 'text-amber-800'))}">${this.esc(r.partyName)}</button>`
          : this.esc(r.partyName);
        const typeCls = isTrf ? 'text-fuchsia-800' : (isTrfOut ? 'text-amber-800' : (isLotIn ? 'text-teal-800' : (isLotOut ? 'text-orange-800' : (isSalesChg ? 'text-sky-800' : (isOth ? 'text-slate-800' : 'text-indigo-800')))));
        const rowBg = isTrf ? 'bg-fuchsia-50/50' : (isTrfOut ? 'bg-amber-50/40' : (isLotIn ? 'bg-teal-50' : (isLotOut ? 'bg-orange-50/50' : (isSalesChg ? 'bg-sky-50/50' : ''))));
        const qtyDisp = Number(r.qty || r.qty1 || 0);
        return `
        <tr class="${rowBg} text-[11.5px]">
          <td class="px-2 py-1.5 font-bold whitespace-nowrap ${typeCls}">${this.esc(r.stype)}</td>
          <td class="px-2 py-1.5 whitespace-nowrap text-slate-500">${this.esc(r.docDate)}</td>
          <td class="px-2 py-1.5 whitespace-nowrap font-mono">${this.esc(r.docNo || r.refNo)}</td>
          <td class="px-2 py-1.5 max-w-[190px]"><span class="ocr-trunc" data-tip="${this.esc(r.partyName)}">${partyCell}</span></td>
          <td class="px-2 py-1.5 max-w-[230px] ${isOth || isSalesChg || isLotIn || isLotOut ? 'text-slate-800 font-semibold' : 'text-slate-600'}"><span class="ocr-trunc" data-tip="${this.esc(r.itemDesc && r.info && r.itemDesc !== r.info ? `${r.itemDesc} • ${r.info}` : (r.itemDesc || r.info || '-'))}">${this.esc(r.itemDesc || r.info || '-')}</span></td>
          <td class="px-2 py-1.5 text-right tabular-nums">${qtyDisp ? qtyDisp.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—'}</td>
          <td class="px-2 py-1.5 text-right tabular-nums">${r.rate ? this.fmtRate(r.rate) : '—'}</td>
          <td class="px-2 py-1.5 text-right font-bold tabular-nums ${isTrfOut ? 'text-amber-900' : (isTrf ? 'text-fuchsia-900' : (isLotIn ? 'text-teal-900' : (isLotOut ? 'text-orange-900' : (isSalesChg ? 'text-sky-900' : ''))))}">${this.fmtMoney(r.amt, false)}</td>
        </tr>`;
      }).join('') || `<tr><td colspan="8" class="px-3 py-6 text-center text-slate-400">No entries.</td></tr>`;

      const ltfoot = document.getElementById('ocr-modal-ledger-tfoot');
      if (ltfoot) {
        if (!rows.length) {
          ltfoot.innerHTML = '';
        } else {
          const skipQtyTypes = new Set(['Debit Note', 'Sales Other Charges', 'Oth/Gen Bills']);
          const totalQty = rows.reduce((s, r) => s + (this.modalTypeFilter === 'ALL' && skipQtyTypes.has(r.stype) ? 0 : (Number(r.qty || r.qty1) || 0)), 0);
          const totalAmt = rows.reduce((s, r) => s + (Number(r.amt) || 0), 0);
          const avgRate = totalQty > 0.01 ? Math.abs(totalAmt) / totalQty : 0;
          const lbl = this.modalTypeFilter === 'ALL' ? `TOTAL (${rows.length} entries)` : `${this.esc(this.modalTypeFilter)} TOTAL (${rows.length})`;
          const qtySuffix = this.modalTypeFilter === 'ALL' ? ' m/qty' : (/(Yarn|Return)/i.test(this.modalTypeFilter) ? '' : ' m');
          ltfoot.innerHTML = `
            <tr>
              <td colspan="5" class="px-2 py-2 text-slate-900">${lbl}</td>
              <td class="px-2 py-2 text-right tabular-nums text-indigo-900 whitespace-nowrap">${totalQty > 0.001 ? `${totalQty.toLocaleString('en-IN', { maximumFractionDigits: 2 })}${qtySuffix}` : '—'}</td>
              <td class="px-2 py-2 text-right tabular-nums text-slate-600 whitespace-nowrap">${avgRate > 0 ? this.fmtRate(avgRate) : '—'}</td>
              <td class="px-2 py-2 text-right tabular-nums ${totalAmt < 0 ? 'text-orange-900' : 'text-slate-900'} whitespace-nowrap">${this.fmtMoney(totalAmt, false)}</td>
            </tr>`;
        }
      }
    }
  },

  closeModal() {
    document.getElementById('ocr-detail-modal')?.classList.add('hidden');
  },

  async exportCsv() {
    try {
      const qs = this.buildParams(1, false, 'all');
      const res = await fetch(`/api/ocr-pnl?${qs.toString()}`, { cache: 'no-store' });
      if (res.status === 401) { this.handleUnauthorized(); return; }
      const json = await res.json();
      if (!json.success || !json.rows?.length) return;
      const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      let headers, lines;
      if (this.viewMode === 'orders') {
        headers = ['DesignNo', 'Division', 'OrderDate', 'Buyer', 'Merchandiser', 'Status', 'Market', 'OrderType', 'FabricType', 'OrdMtr', 'DespMtr', 'OrderRate', 'OrdAmt', 'SalesValue', 'GreyYarn', 'ClothPurchase', 'TrfInMtr', 'ClothTransferIn', 'Dyeing', 'Sizing', 'Weaving', 'Washing', 'LotTrfInMtr', 'LotWashSplitIn', 'SalesOtherCharges', 'OtherExp', 'GrossSpendAdj', 'YarnReturn', 'DebitNote', 'TrfOutMtr', 'ClothTransferOut', 'LotTrfOutMtr', 'LotWashSplitOut', 'TotalLess', 'NetSpendAdj', 'ProfitLossAdj', 'CostPerDesMtrAdj', 'CostPerOrdMtrAdj', 'SalesPerDesMtr', 'MarginPctAdj', 'ResultAdj', 'ErpNetSpend', 'ErpProfitLoss', 'ErpResult'];
        lines = [headers.map(esc).join(',')];
        json.rows.forEach(r => lines.push([
          r.designNo, r.orgSh, r.orderDate, r.buyerName, r.merchandiser, r.ostStatus, r.countryType, r.orderType, r.fabricType,
          r.orMtr, r.desMtr, r.rate, r.ordAmt, r.salesValue, r.gryYnAmt, r.clothPurOnlyAmt, r.trfInMtr, r.trfInAmt, r.dyeingAmt, r.sizingAmt, r.weavingAmt,
          r.washingAmt, r.lotTrfInMtr || 0, r.lotWashInAmt || 0, r.salesOtherChgAmt, r.othAmt, r.adjGrossExpen, r.ynRtnAmt, r.debtAmt, r.trfOutMtr, r.trfOutAmt, r.lotTrfOutMtr || 0, r.lotWashOutAmt || 0, r.totalLess,
          r.adjNetExpen, r.adjProfitLoss, r.adjCostPerDesMtr, r.adjCostPerOrdMtr, r.salesPerDesMtr, r.adjMarginPct, r.resultStatus,
          r.netExpen, r.profitLoss, r.erpResultStatus
        ].map(esc).join(',')));
      } else {
        headers = ['Group', 'Orders', 'ProfitOrders', 'LossOrders', 'BreakevenOrders', 'PendingOrders', 'CreditOnlyOrders', 'ZeroOrders', 'OrdMtr', 'DespMtr', 'GreyYarn', 'ClothPurchase', 'ClothTransferIn', 'Dyeing', 'Sizing', 'Weaving', 'Washing', 'LotWashSplitIn', 'SalesOtherCharges', 'OtherExp', 'GrossSpendAdj', 'YarnReturn', 'DebitNote', 'ClothTransferOut', 'LotWashSplitOut', 'TotalLess', 'NetSpendAdj', 'SalesValue', 'ProfitLossAdj', 'CostPerDesMtr', 'SalesPerDesMtr', 'MarginPct'];
        lines = [headers.map(esc).join(',')];
        json.rows.forEach(g => lines.push([
          g.label, g.orders, g.profitOrders, g.lossOrders, g.breakevenOrders || 0, g.pendingOrders, g.creditOrders || 0, g.zeroOrders || 0,
          g.orMtr, g.desMtr, g.gryYnAmt, g.clothPurOnlyAmt, g.trfInAmt || 0, g.dyeingAmt, g.sizingAmt, g.weavingAmt,
          g.washingAmt, g.lotWashInAmt || 0, g.salesOtherChgAmt || 0, g.othAmt, g.expen, g.ynRtnAmt || 0, g.debtAmt || 0, g.trfOutAmt || 0, g.lotWashOutAmt || 0, g.totalLess || 0,
          g.netExpen, g.salesValue, g.profitLoss, g.costPerDesMtr, g.salesPerDesMtr, g.marginPct
        ].map(esc).join(',')));
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ocr_profit_loss_${this.viewMode}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`CSV export failed: ${err.message}`);
    }
  }
};

document.addEventListener('DOMContentLoaded', () => OcrPnl.init());
