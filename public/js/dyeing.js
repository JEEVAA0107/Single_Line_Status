const DyeingDept = {
  mode: 'yarn',        // 'yarn' | 'cloth' | 'tables'
  lastDataMode: 'yarn',
  subTab: 'orders',    // 'orders' | 'vendors' | 'merch'
  preset: 'month',
  splitFilter: 'ALL',
  statusFilter: 'ALL',
  sortBy: 'split_desc',
  summaryData: null,   // Full payload from /api/dyeing/summary (orders, vendorStats, etc.)
  filteredOrders: [],  // Client-filtered list for instant rendering & CSV export
  inventory: null,     // /api/dyeing/tables payload
  activeTableKey: 'dyeing_order',
  tblPage: 1,
  tblTotalPages: 1,
  tblLimit: 100,
  tblRows: [],
  fetchSeq: 0,
  tblSeq: 0,

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  },

  fmtNum(v, decimals = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  },

  fmtQty(v, unit) {
    const n = Number(v) || 0;
    const dec = n >= 1000 ? 0 : (n % 1 === 0 ? 0 : 1);
    return `${this.fmtNum(n, dec)} ${unit || (this.mode === 'cloth' ? 'm' : 'kg')}`;
  },

  fmtMoney(v) {
    const n = Number(v) || 0;
    if (n <= 0) return '₹0';
    if (n >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`;
    if (n >= 100000) return `₹${(n / 100000).toFixed(2)} L`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
  },

  shortVendor(name) {
    const s = String(name || '').trim();
    return s.length > 26 ? `${s.slice(0, 24)}…` : s;
  },

  unitShort() {
    return (this.summaryData?.unit || (this.lastDataMode === 'cloth' ? 'Mtr' : 'Kg')) === 'Mtr' ? 'm' : 'kg';
  },

  saveNavState() {
    try {
      sessionStorage.setItem('otd_last_list_page', '/dyeing.html');
    } catch {}
  },

  goBack(e) {
    if (e) e.preventDefault();
    this.saveNavState();
    window.location.href = '/';
  },

  setLoading(flag) {
    const el = document.getElementById('dye-loading-bar');
    if (el) el.classList.toggle('hidden', !flag);
  },

  datesForPreset(preset) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = fmt(now);
    if (preset === 'today') return { from: today, to: today };
    if (preset === 'month') return { from: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`, to: today };
    if (preset === '90d') return { from: fmt(new Date(now.getTime() - 90 * 86400000)), to: today };
    if (preset === 'year') return { from: `${now.getFullYear()}-01-01`, to: today };
    return { from: '', to: '' }; // 'all'
  },

  highlightPresetButtons() {
    document.querySelectorAll('[data-dye-preset]').forEach(btn => {
      const active = btn.dataset.dyePreset === this.preset;
      btn.className = active
        ? 'dd-item bg-fuchsia-700 text-white font-semibold'
        : 'dd-item';
    });
    if (window.HeaderNav) window.HeaderNav.refreshAll();
  },

  init() {
    this.saveNavState();
    const { from, to } = this.datesForPreset('month');
    const fromEl = document.getElementById('dye-from-date');
    const toEl = document.getElementById('dye-to-date');
    if (fromEl) fromEl.value = from;
    if (toEl) toEl.value = to;

    document.querySelectorAll('[data-dye-preset]').forEach(btn => {
      btn.addEventListener('click', () => this.applyPreset(btn.dataset.dyePreset));
    });

    window.addEventListener('scroll', () => {
      const st = document.getElementById('dye-scroll-top');
      if (st) st.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeDetailModal();
        this.closeRowModal();
      }
    });

    this.loadInventoryCount();
    this.loadSummary(false);
  },

  applyPreset(preset) {
    this.preset = preset;
    this.highlightPresetButtons();
    const { from, to } = this.datesForPreset(preset);
    if (this.mode === 'speed' && window.DyeingSpeed) {
      window.DyeingSpeed.exportCsv();
      return;
    }
    if (this.mode === 'tables') {
      document.getElementById('dye-tbl-from').value = from;
      document.getElementById('dye-tbl-to').value = to;
      this.loadTableData(1);
      return;
    }
    document.getElementById('dye-from-date').value = from;
    document.getElementById('dye-to-date').value = to;
    this.loadSummary(false);
  },

  setMode(newMode) {
    this.mode = newMode;
    const isTables = newMode === 'tables';
    const isSpeed = newMode === 'speed';
    if (!isTables && !isSpeed) this.lastDataMode = newMode;

    const btnStyles = (id, active, isEmerald = false) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (isEmerald) {
        el.className = active
          ? 'px-2.5 py-1 rounded-md bg-emerald-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
          : 'px-2.5 py-1 rounded-md text-emerald-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
      } else {
        el.className = active
          ? 'px-2.5 py-1 rounded-md bg-fuchsia-700 text-white shadow-2xs cursor-pointer transition-colors whitespace-nowrap'
          : 'px-2.5 py-1 rounded-md text-fuchsia-900 hover:bg-white cursor-pointer transition-colors whitespace-nowrap';
      }
    };
    btnStyles('dye-mode-yarn', newMode === 'yarn');
    btnStyles('dye-mode-cloth', newMode === 'cloth');
    btnStyles('dye-mode-speed', isSpeed, true);
    btnStyles('dye-mode-tables', isTables);

    document.getElementById('dye-analytics-section').classList.toggle('hidden', isTables || isSpeed);
    document.getElementById('dye-speed-section')?.classList.toggle('hidden', !isSpeed);
    document.getElementById('dye-tables-section').classList.toggle('hidden', !isTables);
    document.getElementById('dye-split-only-btn').classList.toggle('hidden', isTables || isSpeed);
    document.getElementById('dye-sort-wrap').classList.toggle('hidden', isTables || isSpeed);
    document.getElementById('dye-filter-stage').classList.toggle('hidden', newMode !== 'cloth');

    if (isSpeed) {
      if (window.DyeingSpeed) window.DyeingSpeed.load(false);
    } else if (isTables) {
      this.ensureInventoryLoaded().then(() => this.loadTableData(1));
    } else {
      // Reset vendor dropdown when switching between yarn and cloth vendors
      const vEl = document.getElementById('dye-filter-vendor');
      if (vEl) vEl.value = 'All';
      const mEl = document.getElementById('dye-filter-merch');
      if (mEl) mEl.value = 'All';
      this.loadSummary(false);
    }
  },

  setSubTab(tab) {
    this.subTab = tab;
    const tabs = ['orders', 'vendors', 'merch'];
    tabs.forEach(t => {
      const btn = document.getElementById(`dye-tab-${t}`);
      const panel = document.getElementById(`dye-panel-${t}`);
      if (btn) {
        btn.className = t === tab
          ? 'px-2.5 py-1 rounded-lg bg-slate-900 text-white cursor-pointer'
          : 'px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer';
      }
      if (panel) panel.classList.toggle('hidden', t !== tab);
    });
    this.renderActivePanel();
  },

  refreshCurrent() {
    if (this.mode === 'speed' && window.DyeingSpeed) {
      window.DyeingSpeed.load(true);
      return;
    }
    if (this.mode === 'tables') {
      this.ensureInventoryLoaded(true).then(() => this.loadTableData(this.tblPage, true));
    } else {
      this.loadSummary(true);
    }
  },

  async loadSummary(forceRefresh = false) {
    const seq = ++this.fetchSeq;
    if (this._abortCtrl) { try { this._abortCtrl.abort(); } catch {} }
    this._abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.setLoading(true);
    try {
      const mode = this.lastDataMode || 'yarn';
      const fromDate = document.getElementById('dye-from-date').value || '';
      const toDate = document.getElementById('dye-to-date').value || '';
      const orderCategory = document.getElementById('dye-filter-cat').value || 'ALL';
      const clothStage = mode === 'cloth' ? (document.getElementById('dye-filter-stage').value || 'ALL') : 'ALL';

      const qs = new URLSearchParams({
        mode,
        fromDate,
        toDate,
        orderCategory,
        clothStage,
        limit: '5000'
      });
      if (forceRefresh) qs.set('refresh', '1');

      const res = await fetch(`/api/dyeing/summary?${qs.toString()}`, this._abortCtrl ? { signal: this._abortCtrl.signal } : undefined);
      const json = await res.json();
      if (seq !== this.fetchSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load dyeing summary');

      this.summaryData = json;
      this.populateFilterDropdowns(json.filterOptions || {});
      this.renderKpis(json.kpis || {});
      this.renderSplitDistribution(json.splitDistribution || [], json.kpis || {});
      this.applyLocalFiltersAndRender();
    } catch (err) {
      if ((err && err.name === 'AbortError') || seq !== this.fetchSeq) return;
      const errHtml = `<div class="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-rose-800 text-xs font-semibold">Failed to load dyeing data: ${this.esc(err.message)}</div>`;
      document.getElementById('dye-orders-mobile').innerHTML = errHtml;
      document.getElementById('dye-orders-tbody').innerHTML = `<tr><td colspan="10" class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
      const statusPills = document.getElementById('dye-status-pills');
      if (statusPills) statusPills.innerHTML = `<span class="px-2.5 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-semibold">Failed to refresh status counts</span>`;
      const shownInfo = document.getElementById('dye-orders-shown-info');
      if (shownInfo) shownInfo.textContent = 'Request failed — click Refresh to retry';
    } finally {
      if (seq === this.fetchSeq) this.setLoading(false);
    }
  },

  populateFilterDropdowns(opts) {
    const vEl = document.getElementById('dye-filter-vendor');
    const prevV = vEl.value || 'All';
    const vendors = opts.vendors || [];
    vEl.innerHTML = `<option value="All">All Vendors (${vendors.length})</option>` +
      vendors.map(v => `<option value="${this.esc(v)}">${this.esc(v)}</option>`).join('');
    if (vendors.includes(prevV)) vEl.value = prevV;

    const mEl = document.getElementById('dye-filter-merch');
    const prevM = mEl.value || 'All';
    const merchs = opts.merchandisers || [];
    mEl.innerHTML = `<option value="All">All Merch (${merchs.length})</option>` +
      merchs.map(m => `<option value="${this.esc(m)}">${this.esc(m)}</option>`).join('');
    if (merchs.includes(prevM)) mEl.value = prevM;
  },

  renderKpis(k) {
    const u = this.unitShort();
    document.getElementById('kpi-dye-designs').textContent = this.fmtNum(k.totalDesigns);
    document.getElementById('kpi-dye-pos').textContent = `${this.fmtNum(k.totalPOs)} POs`;
    document.getElementById('kpi-dye-vendors').textContent = `${this.fmtNum(k.totalVendors)} vendors`;
    document.getElementById('kpi-dye-date-range').textContent = `${this.lastDataMode === 'cloth' ? 'Cloth Dyeing' : 'Yarn Dyeing'} • ${k.minDate || '-'} → ${k.maxDate || '-'}`;

    document.getElementById('kpi-dye-split-cnt').textContent = this.fmtNum(k.splitDesigns);
    document.getElementById('kpi-dye-split-pct').textContent = `${k.splitPct || 0}%`;
    document.getElementById('kpi-dye-max-split').textContent = `Max: ${k.maxVendorsInOrder || 0} vendors`;
    document.getElementById('kpi-dye-solo-sub').textContent = `Single-vendor orders: ${this.fmtNum(k.singleVendorDesigns)}`;

    document.getElementById('kpi-dye-ord-qty').textContent = this.fmtQty(k.ordQty, u);
    document.getElementById('kpi-dye-sent-qty').textContent = `Sent: ${this.fmtQty(k.sentQty, u)}`;
    document.getElementById('kpi-dye-sent-pct').textContent = `${k.sentPct || 0}% sent`;

    document.getElementById('kpi-dye-rcv-title').textContent = this.lastDataMode === 'cloth' ? 'Processed Inward' : 'Dyed Received';
    document.getElementById('kpi-dye-rcv-qty').textContent = this.fmtQty(k.rcvQty, u);
    document.getElementById('kpi-dye-ret-qty').textContent = `Ret: ${this.fmtQty(k.retQty, u)}`;
    document.getElementById('kpi-dye-loss-badge').textContent = this.lastDataMode === 'cloth'
      ? `${this.fmtNum(k.completedDesigns)} done`
      : `${k.lossPct || 0}% loss`;
    document.getElementById('kpi-dye-done-sub').textContent = `Completed orders: ${this.fmtNum(k.completedDesigns)}`;

    document.getElementById('kpi-dye-bal-qty').textContent = this.fmtQty(k.balQty, u);
    document.getElementById('kpi-dye-pending-orders').textContent = `${this.fmtNum(k.pendingDesigns)} orders`;
    document.getElementById('kpi-dye-overdue-badge').textContent = `${this.fmtNum(k.overdueDesigns)} overdue`;
    document.getElementById('kpi-dye-bill-sub').textContent = `Bills: ${this.fmtNum(k.totalBills)} (${this.fmtMoney(k.totalBillAmt)})`;
  },

  renderSplitDistribution(buckets, kpis) {
    const u = this.unitShort();
    const total = Math.max(1, Number(kpis.totalDesigns) || 0);
    const palette = {
      1: { filter: '1', bar: 'bg-slate-400', card: 'border-slate-200 bg-slate-50/60', active: 'border-slate-400 bg-slate-100 shadow-sm', text: 'text-slate-800', badge: 'bg-slate-200 text-slate-800' },
      2: { filter: '2', bar: 'bg-amber-400', card: 'border-amber-200 bg-amber-50/50', active: 'border-amber-300 bg-amber-100/80 shadow-sm', text: 'text-amber-900', badge: 'bg-amber-200 text-amber-950' },
      3: { filter: '3', bar: 'bg-orange-500', card: 'border-orange-200 bg-orange-50/50', active: 'border-orange-300 bg-orange-100/80 shadow-sm', text: 'text-orange-900', badge: 'bg-orange-200 text-orange-950' },
      4: { filter: '4', bar: 'bg-rose-500', card: 'border-rose-200 bg-rose-50/50', active: 'border-rose-300 bg-rose-100/80 shadow-sm', text: 'text-rose-900', badge: 'bg-rose-200 text-rose-950' },
      5: { filter: '5PLUS', bar: 'bg-fuchsia-600', card: 'border-fuchsia-200 bg-fuchsia-50/60', active: 'border-fuchsia-300 bg-fuchsia-100/80 shadow-sm', text: 'text-fuchsia-950', badge: 'bg-fuchsia-200 text-fuchsia-950' }
    };

    const barEl = document.getElementById('dye-split-bar');
    barEl.innerHTML = buckets.map(b => {
      const pct = kpis.totalDesigns > 0 ? (b.designs / total) * 100 : 0;
      if (pct <= 0) return '';
      const p = palette[b.bucket] || palette[1];
      return `<div class="${p.bar} h-full transition-all duration-300 cursor-pointer hover:opacity-85"
        style="width:${pct.toFixed(2)}%"
        onclick="DyeingDept.setSplitFilter('${p.filter}')"
        title="${this.esc(b.label)}: ${b.designs} orders (${pct.toFixed(1)}%)"></div>`;
    }).join('');

    const cardsEl = document.getElementById('dye-split-cards');
    cardsEl.innerHTML = buckets.map(b => {
      const p = palette[b.bucket] || palette[1];
      const pct = kpis.totalDesigns > 0 ? ((b.designs / total) * 100).toFixed(1) : '0.0';
      const isAct = this.splitFilter === p.filter;
      return `
        <button type="button" onclick="DyeingDept.setSplitFilter('${p.filter}')"
          class="text-left rounded-lg border p-2.5 cursor-pointer transition-all hover:shadow-sm ${isAct ? p.active : p.card}">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[11px] font-extrabold ${p.text}">${this.esc(b.label)}</span>
            <span class="px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${p.badge}">${pct}%</span>
          </div>
          <div class="mt-1 flex items-baseline justify-between gap-1">
            <span class="text-lg font-black ${p.text} tabular-nums">${this.fmtNum(b.designs)}</span>
            <span class="text-[10px] font-bold text-slate-500">${this.fmtNum(b.pos)} POs</span>
          </div>
          <div class="mt-1 text-[10px] text-slate-600 flex items-center justify-between gap-1 tabular-nums">
            <span>Ord: ${this.fmtQty(b.ordQty, u)}</span>
            <span class="text-rose-700 font-bold">Bal: ${this.fmtQty(b.pendingQty, u)}</span>
          </div>
        </button>`;
    }).join('');

    // Sync top split buttons
    document.querySelectorAll('[data-split-btn]').forEach(btn => {
      const active = btn.dataset.splitBtn === this.splitFilter;
      btn.className = active
        ? 'px-2.5 py-1 rounded-md bg-slate-900 text-white cursor-pointer'
        : (btn.dataset.splitBtn === 'SPLIT_2PLUS'
          ? 'px-2.5 py-1 rounded-md bg-amber-100 text-amber-900 hover:bg-amber-200 cursor-pointer'
          : 'px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer');
    });

    const toggleBtn = document.getElementById('dye-split-only-btn');
    if (toggleBtn) {
      const isOn = this.splitFilter === 'SPLIT_2PLUS';
      toggleBtn.className = isOn
        ? 'px-2.5 py-1.5 rounded-lg bg-amber-500 text-white border border-amber-600 text-[11px] font-bold cursor-pointer shadow-2xs whitespace-nowrap'
        : 'px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold cursor-pointer whitespace-nowrap';
      toggleBtn.textContent = isOn ? '✓ Split Only (2+ Vendors)' : 'Split Only (2+ Vendors)';
    }
  },

  setSplitFilter(val) {
    this.splitFilter = (this.splitFilter === val && val !== 'ALL') ? 'ALL' : val;
    if (this.subTab !== 'orders') this.setSubTab('orders');
    if (this.summaryData) {
      this.renderSplitDistribution(this.summaryData.splitDistribution || [], this.summaryData.kpis || {});
    }
    this.applyLocalFiltersAndRender();
  },

  toggleSplitOnly() {
    this.setSplitFilter(this.splitFilter === 'SPLIT_2PLUS' ? 'ALL' : 'SPLIT_2PLUS');
  },

  setStatusFilter(val) {
    this.statusFilter = (this.statusFilter === val && val !== 'ALL') ? 'ALL' : val;
    if (this.subTab !== 'orders') this.setSubTab('orders');
    this.applyLocalFiltersAndRender();
  },

  quickResetSplitStatus() {
    this.splitFilter = 'ALL';
    this.statusFilter = 'ALL';
    if (this.summaryData) {
      this.renderSplitDistribution(this.summaryData.splitDistribution || [], this.summaryData.kpis || {});
    }
    this.applyLocalFiltersAndRender();
  },

  onSortChange() {
    this.sortBy = document.getElementById('dye-sort-by').value || 'split_desc';
    this.applyLocalFiltersAndRender();
  },

  onServerFilterChange() {
    this.loadSummary(false);
  },

  onLocalFilterChange() {
    this.applyLocalFiltersAndRender();
  },

  onSearchSubmit(e) {
    if (e) e.preventDefault();
    if (this.mode === 'speed' && window.DyeingSpeed) {
      window.DyeingSpeed.load(false);
      return;
    }
    this.applyLocalFiltersAndRender();
  },

  clearSearch() {
    document.getElementById('dye-search').value = '';
    if (this.mode === 'speed' && window.DyeingSpeed) {
      window.DyeingSpeed.load(false);
      return;
    }
    this.applyLocalFiltersAndRender();
  },

  resetAllFilters() {
    this.preset = 'month';
    this.highlightPresetButtons();
    const { from, to } = this.datesForPreset('month');
    document.getElementById('dye-from-date').value = from;
    document.getElementById('dye-to-date').value = to;
    document.getElementById('dye-search').value = '';
    document.getElementById('dye-filter-cat').value = 'ALL';
    document.getElementById('dye-filter-stage').value = 'ALL';
    document.getElementById('dye-filter-vendor').value = 'All';
    document.getElementById('dye-filter-merch').value = 'All';
    this.splitFilter = 'ALL';
    this.statusFilter = 'ALL';
    this.sortBy = 'split_desc';
    document.getElementById('dye-sort-by').value = 'split_desc';
    if (window.HeaderNav) window.HeaderNav.refreshAll();
    this.loadSummary(false);
  },

  applyLocalFiltersAndRender() {
    if (!this.summaryData) return;
    const all = this.summaryData.orders || [];
    const vendor = document.getElementById('dye-filter-vendor').value || 'All';
    const merch = document.getElementById('dye-filter-merch').value || 'All';
    const query = (document.getElementById('dye-search').value || '').trim().toLowerCase();
    const tokens = query ? query.split(/[\s,;]+/).filter(Boolean).slice(0, 12) : [];

    // Status counts before status filter (so pills show accurate counts)
    const preStatus = all.filter(o => {
      if (vendor !== 'All' && !o.vendors.some(v => v.vendorName === vendor)) return false;
      if (merch !== 'All' && o.merchandiser !== merch) return false;
      if (this.splitFilter === 'SPLIT_2PLUS' && o.vendorCount < 2) return false;
      if (this.splitFilter === '1' && o.vendorCount !== 1) return false;
      if (this.splitFilter === '2' && o.vendorCount !== 2) return false;
      if (this.splitFilter === '3' && o.vendorCount !== 3) return false;
      if (this.splitFilter === '4' && o.vendorCount !== 4) return false;
      if (this.splitFilter === '5PLUS' && o.vendorCount < 5) return false;
      if (tokens.length > 0) {
        const hay = [
          o.designNo, o.buyerName, o.merchandiser,
          ...o.vendors.flatMap(v => [v.vendorName, ...(v.pos || [])])
        ].join(' ').toLowerCase();
        if (!tokens.some(t => hay.includes(t))) return false;
      }
      return true;
    });

    this.renderStatusPills(preStatus);

    let list = preStatus.filter(o => {
      if (this.statusFilter === 'PENDING') return o.status !== 'COMPLETED';
      if (this.statusFilter === 'OVERDUE') return o.isOverdue;
      if (this.statusFilter === 'NOT_SENT') return o.status === 'NOT_SENT';
      if (this.statusFilter === 'AT_VENDOR') return o.status === 'AT_VENDOR';
      if (this.statusFilter === 'PARTIAL') return o.status === 'PARTIAL';
      if (this.statusFilter === 'COMPLETED') return o.status === 'COMPLETED';
      return true;
    });

    list = [...list];
    switch (this.sortBy) {
      case 'pending_desc': list.sort((a, b) => b.balQty - a.balQty || b.vendorCount - a.vendorCount); break;
      case 'latest_po': list.sort((a, b) => (b.latestPoDate || '').localeCompare(a.latestPoDate || '') || b.vendorCount - a.vendorCount); break;
      case 'oldest_po': list.sort((a, b) => (a.earliestPoDate || '9999').localeCompare(b.earliestPoDate || '9999') || b.balQty - a.balQty); break;
      case 'ord_desc': list.sort((a, b) => b.ordQty - a.ordQty || b.vendorCount - a.vendorCount); break;
      case 'design_asc': list.sort((a, b) => a.designNo.localeCompare(b.designNo)); break;
      default: list.sort((a, b) => b.vendorCount - a.vendorCount || b.balQty - a.balQty || (b.latestPoDate || '').localeCompare(a.latestPoDate || ''));
    }

    this.filteredOrders = list;
    const u = this.unitShort();
    const totalOrd = list.reduce((s, o) => s + o.ordQty, 0);
    const totalBal = list.reduce((s, o) => s + o.balQty, 0);
    document.getElementById('dye-filtered-qty-badge').textContent = `Ord: ${this.fmtQty(totalOrd, u)}`;
    document.getElementById('dye-filtered-bal-badge').textContent = `Pending: ${this.fmtQty(totalBal, u)}`;
    document.getElementById('dye-result-meta').textContent = `${this.fmtNum(list.length)} orders`;

    this.renderActivePanel();
  },

  renderStatusPills(preStatus) {
    const counts = {
      ALL: preStatus.length,
      PENDING: preStatus.filter(o => o.status !== 'COMPLETED').length,
      NOT_SENT: preStatus.filter(o => o.status === 'NOT_SENT').length,
      AT_VENDOR: preStatus.filter(o => o.status === 'AT_VENDOR').length,
      PARTIAL: preStatus.filter(o => o.status === 'PARTIAL').length,
      OVERDUE: preStatus.filter(o => o.isOverdue).length,
      COMPLETED: preStatus.filter(o => o.status === 'COMPLETED').length
    };
    const defs = [
      ['ALL', 'All Status', 'bg-slate-900 text-white', 'bg-slate-100 text-slate-700 hover:bg-slate-200'],
      ['NOT_SENT', 'Yarn not sent', 'bg-slate-700 text-white', 'bg-slate-50 text-slate-700 border border-slate-200 hover:bg-slate-100'],
      ['AT_VENDOR', 'Under dyeing', 'bg-amber-600 text-white', 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'],
      ['PARTIAL', 'Partially dyed', 'bg-sky-700 text-white', 'bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100'],
      ['OVERDUE', 'Delayed dyeing', 'bg-red-700 text-white', 'bg-red-50 text-red-800 border border-red-200 hover:bg-red-100'],
      ['COMPLETED', 'Completed', 'bg-emerald-700 text-white', 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100']
    ];
    document.getElementById('dye-status-pills').innerHTML = defs.map(([k, label, actCls, idleCls]) => `
      <button type="button" onclick="DyeingDept.setStatusFilter('${k}')"
        class="px-2.5 py-0.5 rounded-md font-bold cursor-pointer transition-colors ${this.statusFilter === k ? actCls : idleCls}">
        ${label} (${this.fmtNum(counts[k])})
      </button>`).join('');
  },

  renderActivePanel() {
    if (this.subTab === 'vendors') this.renderVendorsTable();
    else if (this.subTab === 'merch') this.renderMerchTable();
    else this.renderOrdersList();
  },

  splitBadge(count) {
    if (count >= 5) return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-fuchsia-100 text-fuchsia-950 border border-fuchsia-300 font-black text-[10.5px] whitespace-nowrap">${count} Vendors</span>`;
    if (count === 4) return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-100 text-rose-900 border border-rose-300 font-black text-[10.5px] whitespace-nowrap">4 Vendors</span>`;
    if (count === 3) return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-orange-100 text-orange-900 border border-orange-300 font-extrabold text-[10.5px] whitespace-nowrap">3 Vendors</span>`;
    if (count === 2) return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 border border-amber-300 font-extrabold text-[10.5px] whitespace-nowrap">2 Vendors</span>`;
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 font-bold text-[10.5px] whitespace-nowrap">1 Vendor</span>`;
  },

  statusBadge(status, label, isOverdue) {
    if (status === 'COMPLETED') return `<span class="px-2 py-0.5 rounded-full badge-early text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
    if (isOverdue) return `<span class="px-2 py-0.5 rounded-full badge-overdue text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
    if (status === 'PARTIAL') return `<span class="px-2 py-0.5 rounded-full badge-ontime text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
    if (status === 'AT_VENDOR') return `<span class="px-2 py-0.5 rounded-full badge-pending text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
    return `<span class="px-2 py-0.5 rounded-full badge-na text-[10px] font-bold whitespace-nowrap">${this.esc(label)}</span>`;
  },

  vendorChipDot(status, isOverdue) {
    if (status === 'COMPLETED') return 'bg-emerald-500';
    if (isOverdue) return 'bg-rose-600';
    if (status === 'PARTIAL') return 'bg-sky-500';
    if (status === 'AT_VENDOR') return 'bg-amber-500';
    return 'bg-slate-400';
  },

  renderOrdersList() {
    const u = this.unitShort();
    const maxRender = 350;
    const rows = this.filteredOrders.slice(0, maxRender);
    const tbody = document.getElementById('dye-orders-tbody');
    const tfoot = document.getElementById('dye-orders-tfoot');
    const mobile = document.getElementById('dye-orders-mobile');
    document.getElementById('dye-orders-shown-info').textContent = this.filteredOrders.length > maxRender
      ? `Showing top ${maxRender} of ${this.fmtNum(this.filteredOrders.length)} orders (use filters or Export CSV for all)`
      : `Showing ${this.fmtNum(this.filteredOrders.length)} orders`;

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-slate-400 text-xs">No dyeing orders match your filters. Try clicking "All" date preset or resetting filters.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      mobile.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-slate-400 text-xs">No dyeing orders match your filters.</div>`;
      return;
    }

    if (tfoot) {
      const s = this.filteredOrders.reduce((a, o) => {
        a.ord += Number(o.ordQty) || 0;
        a.sent += Number(o.sentQty) || 0;
        a.rcv += Number(o.rcvQty) || 0;
        a.bal += Number(o.balQty) || 0;
        return a;
      }, { ord: 0, sent: 0, rcv: 0, bal: 0 });
      const pct = s.ord > 0 ? Math.min(100, (s.rcv / s.ord) * 100) : 0;
      tfoot.innerHTML = `
        <tr>
          <td colspan="3" class="px-2.5 py-2">TOTAL (${this.fmtNum(this.filteredOrders.length)} orders)</td>
          <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtQty(s.ord, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-sky-900 whitespace-nowrap">${this.fmtQty(s.sent, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-emerald-900 whitespace-nowrap">${this.fmtQty(s.rcv, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-rose-800 whitespace-nowrap">${this.fmtQty(s.bal, u)}</td>
          <td class="px-2.5 py-2 tabular-nums">${pct.toFixed(1)}%</td>
          <td colspan="2"></td>
        </tr>`;
    }

    tbody.innerHTML = rows.map(o => {
      const vendorChips = o.vendors.map(v => {
        const dot = this.vendorChipDot(v.status, v.isOverdue);
        const poText = v.pos.length > 0 ? v.pos[0] + (v.pos.length > 1 ? ` +${v.pos.length - 1}` : '') : '';
        return `
          <div class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${v.isOverdue ? 'border-rose-200 bg-rose-50/70' : v.status === 'COMPLETED' ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200 bg-slate-50'} text-[10px]">
            <span class="w-1.5 h-1.5 rounded-full ${dot} shrink-0"></span>
            <span class="font-bold text-slate-800 truncate max-w-[140px]" title="${this.esc(v.vendorName)}">${this.esc(this.shortVendor(v.vendorName))}</span>
            <span class="text-slate-400 font-mono">${this.esc(poText)}</span>
            <span class="font-bold tabular-nums text-slate-700">${this.fmtQty(v.ordQty, u)}</span>
            ${v.balQty > 0.5 ? `<span class="font-extrabold tabular-nums text-rose-700">bal ${this.fmtQty(v.balQty, u)}</span>` : `<span class="font-bold text-emerald-700">✓</span>`}
          </div>`;
      }).join('');

      const stageTag = (o.stages && o.stages.length > 0)
        ? `<div class="mt-0.5 flex flex-wrap gap-1">${o.stages.slice(0, 2).map(s => `<span class="px-1 py-0.2 rounded bg-violet-50 text-violet-800 text-[9px] font-bold">${this.esc(s)}</span>`).join('')}</div>`
        : '';

      const pct = Math.min(100, Math.max(0, Number(o.progressPct) || 0));
      const barCol = pct >= 98 ? 'bg-emerald-500' : (o.isOverdue ? 'bg-rose-500' : 'bg-fuchsia-600');

      return `
        <tr onclick="DyeingDept.openDetail('${this.esc(o.designNo)}')" class="cursor-pointer transition-colors">
          <td class="px-2.5 py-2 align-top whitespace-nowrap">
            <div class="font-black text-slate-900 hover:text-fuchsia-700">${this.esc(o.designNo)}</div>
            <div class="text-[10px] text-slate-500 truncate max-w-[165px]" title="${this.esc(o.buyerName)}">${this.esc(o.buyerName)}</div>
            <div class="text-[10px] font-semibold text-fuchsia-800">${this.esc(o.merchandiser)} • ${o.poCount} PO${o.poCount > 1 ? 's' : ''}</div>
            ${stageTag}
          </td>
          <td class="px-2.5 py-2 align-top text-center">${this.splitBadge(o.vendorCount)}</td>
          <td class="px-2.5 py-2 align-top">
            <div class="flex flex-wrap gap-1 max-w-[440px]">${vendorChips}</div>
          </td>
          <td class="px-2.5 py-2 align-top text-right font-bold text-slate-800 tabular-nums whitespace-nowrap">${this.fmtQty(o.ordQty, u)}</td>
          <td class="px-2.5 py-2 align-top text-right font-semibold text-sky-800 tabular-nums whitespace-nowrap">${this.fmtQty(o.sentQty, u)}</td>
          <td class="px-2.5 py-2 align-top text-right font-semibold text-emerald-800 tabular-nums whitespace-nowrap">
            ${this.fmtQty(o.rcvQty, u)}
            ${o.mode === 'yarn' && o.lossPct > 0 ? `<div class="text-[9.5px] text-slate-500">${o.lossPct}% loss</div>` : ''}
          </td>
          <td class="px-2.5 py-2 align-top text-right font-black tabular-nums whitespace-nowrap ${o.balQty > 1 ? 'text-rose-700' : 'text-emerald-700'}">${this.fmtQty(o.balQty, u)}</td>
          <td class="px-2.5 py-2 align-top whitespace-nowrap">
            <div class="w-20">
              <div class="text-[10px] font-bold text-slate-700 tabular-nums mb-0.5">${pct.toFixed(0)}%</div>
              <div class="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                <div class="${barCol} h-full" style="width:${pct}%"></div>
              </div>
            </div>
          </td>
          <td class="px-2.5 py-2 align-top whitespace-nowrap text-[10.5px]">
            <div class="font-semibold text-slate-700">PO: ${this.esc(o.earliestPoDate || '-')}</div>
            ${o.earliestTargetDate ? `<div class="${o.isOverdue ? 'text-rose-700 font-bold' : 'text-slate-500'}">Due: ${this.esc(o.earliestTargetDate)}</div>` : ''}
            <div class="text-[9.5px] text-slate-400">${o.ageDays}d since PO</div>
          </td>
          <td class="px-2.5 py-2 align-top whitespace-nowrap">${this.statusBadge(o.status, o.statusLabel, o.isOverdue)}</td>
        </tr>`;
    }).join('');

    // Mobile cards
    mobile.innerHTML = rows.slice(0, 120).map(o => `
      <div onclick="DyeingDept.openDetail('${this.esc(o.designNo)}')"
        class="bg-white rounded-xl border ${o.vendorCount >= 2 ? 'border-amber-300' : 'border-slate-200'} p-3 shadow-2xs space-y-2 cursor-pointer active:scale-[0.99]">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="font-black text-sm text-slate-900">${this.esc(o.designNo)}</div>
            <div class="text-[10.5px] text-slate-500 truncate">${this.esc(o.buyerName)} • ${this.esc(o.merchandiser)}</div>
          </div>
          <div class="flex flex-col items-end gap-1 shrink-0">
            ${this.splitBadge(o.vendorCount)}
            ${this.statusBadge(o.status, o.statusLabel, o.isOverdue)}
          </div>
        </div>
        <div class="grid grid-cols-4 gap-1 text-center text-[10.5px] bg-slate-50 rounded-lg p-1.5 border border-slate-100">
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Ord</div><div class="font-bold tabular-nums">${this.fmtQty(o.ordQty, u)}</div></div>
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Sent</div><div class="font-bold text-sky-800 tabular-nums">${this.fmtQty(o.sentQty, u)}</div></div>
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Recv</div><div class="font-bold text-emerald-800 tabular-nums">${this.fmtQty(o.rcvQty, u)}</div></div>
          <div><div class="text-[9px] text-slate-400 uppercase font-bold">Bal</div><div class="font-black text-rose-700 tabular-nums">${this.fmtQty(o.balQty, u)}</div></div>
        </div>
        <div class="flex flex-wrap gap-1">
          ${o.vendors.map(v => `
            <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-semibold">
              <span class="w-1.5 h-1.5 rounded-full ${this.vendorChipDot(v.status, v.isOverdue)}"></span>
              ${this.esc(this.shortVendor(v.vendorName))} (${this.fmtQty(v.balQty, u)} bal)
            </span>`).join('')}
        </div>
      </div>`).join('');
  },

  renderVendorsTable() {
    const u = this.unitShort();
    const list = this.summaryData?.vendorStats || [];
    const tbody = document.getElementById('dye-vendors-tbody');
    const tfoot = document.getElementById('dye-vendors-tfoot');
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="13" class="px-4 py-8 text-center text-slate-400 text-xs">No vendors found.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      return;
    }
    if (tfoot) {
      const s = list.reduce((a, v) => {
        a.des += Number(v.designCount) || 0;
        a.spl += Number(v.splitDesignCount) || 0;
        a.po += Number(v.poCount) || 0;
        a.ppo += Number(v.pendingPoCount) || 0;
        a.ovd += Number(v.overdueDesignCount) || 0;
        a.ord += Number(v.ordQty) || 0;
        a.sent += Number(v.sentQty) || 0;
        a.rcv += Number(v.rcvQty) || 0;
        a.ret += Number(v.retQty) || 0;
        a.bal += Number(v.balQty) || 0;
        return a;
      }, { des: 0, spl: 0, po: 0, ppo: 0, ovd: 0, ord: 0, sent: 0, rcv: 0, ret: 0, bal: 0 });
      const pct = s.ord > 0 ? Math.min(100, (s.rcv / s.ord) * 100) : 0;
      tfoot.innerHTML = `
        <tr>
          <td class="px-3 py-2">TOTAL (${list.length} vendors)</td>
          <td class="px-2.5 py-2 text-right tabular-nums">${this.fmtNum(s.des)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums">${this.fmtNum(s.spl)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums">${this.fmtNum(s.po)} / <span class="text-rose-800">${this.fmtNum(s.ppo)}</span></td>
          <td class="px-2.5 py-2 text-right tabular-nums text-red-800">${this.fmtNum(s.ovd)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtQty(s.ord, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-sky-900 whitespace-nowrap">${this.fmtQty(s.sent, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-emerald-900 whitespace-nowrap">${this.fmtQty(s.rcv, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtQty(s.ret, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-rose-800 whitespace-nowrap">${this.fmtQty(s.bal, u)}</td>
          <td class="px-2.5 py-2 tabular-nums">${pct.toFixed(1)}%</td>
          <td colspan="2"></td>
        </tr>`;
    }
    tbody.innerHTML = list.map(v => {
      const pct = Math.min(100, Math.max(0, v.progressPct || 0));
      return `
        <tr class="hover:bg-slate-50">
          <td class="px-3 py-2 font-bold text-slate-900 whitespace-nowrap">${this.esc(v.vendorName)}</td>
          <td class="px-2.5 py-2 text-right font-bold tabular-nums">${this.fmtNum(v.designCount)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums">
            <span class="px-1.5 py-0.5 rounded ${v.splitDesignCount > 0 ? 'bg-amber-100 text-amber-950 font-extrabold' : 'text-slate-400'}">${this.fmtNum(v.splitDesignCount)}</span>
          </td>
          <td class="px-2.5 py-2 text-right tabular-nums">${this.fmtNum(v.poCount)} / <span class="text-rose-700 font-bold">${this.fmtNum(v.pendingPoCount)}</span></td>
          <td class="px-2.5 py-2 text-right tabular-nums ${v.overdueDesignCount > 0 ? 'text-red-700 font-black' : 'text-slate-400'}">${this.fmtNum(v.overdueDesignCount)}</td>
          <td class="px-2.5 py-2 text-right font-semibold tabular-nums whitespace-nowrap">${this.fmtQty(v.ordQty, u)}</td>
          <td class="px-2.5 py-2 text-right text-sky-800 font-semibold tabular-nums whitespace-nowrap">${this.fmtQty(v.sentQty, u)}</td>
          <td class="px-2.5 py-2 text-right text-emerald-800 font-semibold tabular-nums whitespace-nowrap">${this.fmtQty(v.rcvQty, u)}</td>
          <td class="px-2.5 py-2 text-right text-slate-600 tabular-nums whitespace-nowrap">${this.fmtQty(v.retQty, u)}</td>
          <td class="px-2.5 py-2 text-right font-black tabular-nums whitespace-nowrap ${v.balQty > 1 ? 'text-rose-700' : 'text-emerald-700'}">${this.fmtQty(v.balQty, u)}</td>
          <td class="px-2.5 py-2">
            <div class="w-20">
              <div class="text-[10px] font-bold tabular-nums">${pct.toFixed(0)}%</div>
              <div class="h-1.5 bg-slate-200 rounded-full overflow-hidden"><div class="h-full ${pct >= 95 ? 'bg-emerald-500' : 'bg-fuchsia-600'}" style="width:${pct}%"></div></div>
            </div>
          </td>
          <td class="px-2.5 py-2 text-[10px] text-slate-600 whitespace-nowrap">PO: ${this.esc(v.latestPoDate || '-')}<br>Recv: ${this.esc(v.lastRcvDate || '-')}</td>
          <td class="px-2.5 py-2 text-center">
            <button type="button" onclick="DyeingDept.filterByVendor('${this.esc(v.vendorName.replace(/'/g, "\\'"))}')"
              class="px-2 py-1 rounded bg-fuchsia-50 hover:bg-fuchsia-700 text-fuchsia-800 hover:text-white border border-fuchsia-200 text-[10px] font-bold cursor-pointer whitespace-nowrap">View Orders</button>
          </td>
        </tr>`;
    }).join('');
  },

  filterByVendor(name) {
    document.getElementById('dye-filter-vendor').value = name;
    this.setSubTab('orders');
    this.applyLocalFiltersAndRender();
  },

  renderMerchTable() {
    const u = this.unitShort();
    const list = this.summaryData?.merchandiserStats || [];
    const tbody = document.getElementById('dye-merch-tbody');
    const tfoot = document.getElementById('dye-merch-tfoot');
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-8 text-center text-slate-400 text-xs">No merchandisers found.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      return;
    }
    if (tfoot) {
      const s = list.reduce((a, m) => {
        a.des += Number(m.designCount) || 0;
        a.spl += Number(m.splitDesignCount) || 0;
        a.pend += Number(m.pendingDesignCount) || 0;
        a.ovd += Number(m.overdueDesignCount) || 0;
        a.ord += Number(m.ordQty) || 0;
        a.bal += Number(m.balQty) || 0;
        return a;
      }, { des: 0, spl: 0, pend: 0, ovd: 0, ord: 0, bal: 0 });
      const pct = s.des > 0 ? ((s.spl / s.des) * 100).toFixed(1) : '0.0';
      tfoot.innerHTML = `
        <tr>
          <td class="px-3 py-2">TOTAL (${list.length} merch)</td>
          <td class="px-2.5 py-2 text-right tabular-nums">${this.fmtNum(s.des)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums">${this.fmtNum(s.spl)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums">${pct}%</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-rose-800">${this.fmtNum(s.pend)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-red-800">${this.fmtNum(s.ovd)}</td>
          <td></td>
          <td class="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">${this.fmtQty(s.ord, u)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-rose-800 whitespace-nowrap">${this.fmtQty(s.bal, u)}</td>
          <td></td>
        </tr>`;
    }
    tbody.innerHTML = list.map(m => {
      const pct = m.designCount > 0 ? ((m.splitDesignCount / m.designCount) * 100).toFixed(1) : '0.0';
      return `
        <tr class="hover:bg-slate-50">
          <td class="px-3 py-2 font-bold text-slate-900 whitespace-nowrap">${this.esc(m.merchandiser)}</td>
          <td class="px-2.5 py-2 text-right font-bold tabular-nums">${this.fmtNum(m.designCount)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums"><span class="px-1.5 py-0.5 rounded ${m.splitDesignCount > 0 ? 'bg-amber-100 text-amber-950 font-extrabold' : 'text-slate-400'}">${this.fmtNum(m.splitDesignCount)}</span></td>
          <td class="px-2.5 py-2 text-right font-semibold tabular-nums">${pct}%</td>
          <td class="px-2.5 py-2 text-right font-bold text-rose-700 tabular-nums">${this.fmtNum(m.pendingDesignCount)}</td>
          <td class="px-2.5 py-2 text-right font-black tabular-nums ${m.overdueDesignCount > 0 ? 'text-red-700' : 'text-slate-400'}">${this.fmtNum(m.overdueDesignCount)}</td>
          <td class="px-2.5 py-2 text-right font-semibold tabular-nums">${this.fmtNum(m.vendorCount)}</td>
          <td class="px-2.5 py-2 text-right font-semibold tabular-nums whitespace-nowrap">${this.fmtQty(m.ordQty, u)}</td>
          <td class="px-2.5 py-2 text-right font-black tabular-nums whitespace-nowrap ${m.balQty > 1 ? 'text-rose-700' : 'text-emerald-700'}">${this.fmtQty(m.balQty, u)}</td>
          <td class="px-2.5 py-2 text-center">
            <button type="button" onclick="DyeingDept.filterByMerch('${this.esc(m.merchandiser.replace(/'/g, "\\'"))}')"
              class="px-2 py-1 rounded bg-fuchsia-50 hover:bg-fuchsia-700 text-fuchsia-800 hover:text-white border border-fuchsia-200 text-[10px] font-bold cursor-pointer whitespace-nowrap">Follow Up</button>
          </td>
        </tr>`;
    }).join('');
  },

  filterByMerch(name) {
    document.getElementById('dye-filter-merch').value = name;
    this.setSubTab('orders');
    this.applyLocalFiltersAndRender();
  },

  async openDetail(designNo) {
    const modal = document.getElementById('dye-detail-modal');
    const body = document.getElementById('dye-modal-body');
    document.getElementById('dye-modal-title').textContent = `Design: ${designNo}`;
    document.getElementById('dye-modal-sub').textContent = 'Loading full split details...';
    document.getElementById('dye-modal-journey-link').href = `/order/${encodeURIComponent(designNo)}`;
    document.getElementById('dye-modal-journey-link').classList.remove('hidden');
    body.innerHTML = `<div class="py-12 text-center text-slate-400">Querying Yarn Dyeing, Cloth Dyeing, DCs, Bills &amp; Lab Reports (Read-Only)...</div>`;
    modal.classList.remove('hidden');

    try {
      const res = await fetch(`/api/dyeing/order/${encodeURIComponent(designNo)}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Not found');
      const d = json.data;
      const b = d.buyer;
      document.getElementById('dye-modal-sub').textContent = b
        ? `${b.buyerName} • Merch: ${b.merchandiser} • Due: ${b.buyerDueDate || '-'}`
        : `Yarn lines: ${d.yarn.orders.length} • Cloth lines: ${d.cloth.orders.length}`;

      const parts = [];
      if (d.yarn.orders.length > 0) {
        const yVendors = new Set(d.yarn.orders.map(r => r.vendorName).filter(Boolean));
        const totWrp = d.yarn.orders.reduce((s, r) => s + (Number(r.wrpOrdQty) || 0), 0);
        const totWft = d.yarn.orders.reduce((s, r) => s + (Number(r.wftOrdQty) || 0), 0);
        const totOrd = totWrp + totWft;
        parts.push(`
          <div class="rounded-xl border border-fuchsia-200 overflow-hidden">
            <div class="px-3 py-2 bg-fuchsia-50 font-extrabold text-fuchsia-950 flex flex-wrap items-center justify-between gap-2">
              <span>Yarn Dyeing Orders</span>
              <span class="flex items-center flex-wrap gap-1.5 text-[10.5px]">
                <span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 font-bold">Warp: ${this.fmtNum(totWrp, 2)} kg</span>
                <span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-bold">Weft: ${this.fmtNum(totWft, 2)} kg</span>
                <span>${yVendors.size} Vendor${yVendors.size > 1 ? 's' : ''} • ${d.yarn.orders.length} line${d.yarn.orders.length > 1 ? 's' : ''}</span>
              </span>
            </div>
            <div class="overflow-x-auto"><table class="w-full text-left text-[11px] erp-table">
              <thead><tr>
                <th class="px-2 py-1.5">Vendor</th><th class="px-2 py-1.5">PO #</th><th class="px-2 py-1.5">PO Date</th><th class="px-2 py-1.5">Target</th>
                <th class="px-2 py-1.5">Count</th><th class="px-2 py-1.5">Color</th>
                <th class="px-2 py-1.5 text-right text-indigo-800">Warp Kg</th>
                <th class="px-2 py-1.5 text-right text-amber-800">Weft Kg</th>
                <th class="px-2 py-1.5 text-right">Ord Kg</th>
                <th class="px-2 py-1.5 text-right">Rate</th>
              </tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${d.yarn.orders.map(r => {
                  const wrp = Number(r.wrpOrdQty) || 0;
                  const wft = Number(r.wftOrdQty) || 0;
                  return `<tr>
                    <td class="px-2 py-1.5 font-bold">${this.esc(r.vendorName)}</td>
                    <td class="px-2 py-1.5 font-mono">${this.esc(r.OrdNo)}</td>
                    <td class="px-2 py-1.5">${this.esc(r.poDate)}</td>
                    <td class="px-2 py-1.5">${this.esc(r.targetDate || '-')}</td>
                    <td class="px-2 py-1.5">${this.esc(r.yarnCount)}</td>
                    <td class="px-2 py-1.5 font-semibold">${this.esc(r.color)}</td>
                    <td class="px-2 py-1.5 text-right font-semibold tabular-nums ${wrp > 0 ? 'text-indigo-800' : 'text-slate-300'}">${wrp > 0 ? this.fmtNum(wrp, 2) : '—'}</td>
                    <td class="px-2 py-1.5 text-right font-semibold tabular-nums ${wft > 0 ? 'text-amber-800' : 'text-slate-300'}">${wft > 0 ? this.fmtNum(wft, 2) : '—'}</td>
                    <td class="px-2 py-1.5 text-right font-black tabular-nums text-slate-900">${this.fmtNum(wrp + wft, 2)}</td>
                    <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtNum(r.rate, 2)}</td>
                  </tr>`;
                }).join('')}
              </tbody>
              <tfoot class="bg-fuchsia-50/70 border-t border-fuchsia-200 font-black text-[11px]">
                <tr>
                  <td colspan="6" class="px-2 py-1.5 text-right text-fuchsia-950 uppercase text-[10px]">Total (${d.yarn.orders.length} lines)</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-indigo-900">${this.fmtNum(totWrp, 2)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-amber-900">${this.fmtNum(totWft, 2)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums text-slate-900">${this.fmtNum(totOrd, 2)}</td>
                  <td class="px-2 py-1.5"></td>
                </tr>
              </tfoot>
            </table></div>
          </div>`);
      }

      if (d.yarn.deliveries.length > 0 || d.yarn.received.length > 0) {
        parts.push(`<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div class="rounded-xl border border-sky-200 overflow-hidden">
            <div class="px-3 py-1.5 bg-sky-50 font-extrabold text-sky-900">Grey Yarn Sent • ${d.yarn.deliveries.length}</div>
            <div class="overflow-x-auto max-h-56"><table class="w-full text-left text-[10.5px] erp-table">
              <thead><tr><th class="px-2 py-1">DC</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Vendor</th><th class="px-2 py-1">Count/Color</th><th class="px-2 py-1 text-right">Kg</th></tr></thead>
              <tbody class="divide-y divide-slate-100">${d.yarn.deliveries.map(r => `<tr>
                <td class="px-2 py-1 font-mono">${r.Dcno}</td><td class="px-2 py-1">${this.esc(r.dcDate)}</td>
                <td class="px-2 py-1 font-semibold">${this.esc(this.shortVendor(r.vendorName))}</td>
                <td class="px-2 py-1">${this.esc(r.yarnCount)} / ${this.esc(r.color)}</td>
                <td class="px-2 py-1 text-right font-bold tabular-nums">${this.fmtNum(r.qty, 2)}</td>
              </tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody>
            </table></div>
          </div>
          <div class="rounded-xl border border-emerald-200 overflow-hidden">
            <div class="px-3 py-1.5 bg-emerald-50 font-extrabold text-emerald-900">Dyed Yarn Received • ${d.yarn.received.length}</div>
            <div class="overflow-x-auto max-h-56"><table class="w-full text-left text-[10.5px] erp-table">
              <thead><tr><th class="px-2 py-1">DC</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Vendor</th><th class="px-2 py-1 text-right">Grey</th><th class="px-2 py-1 text-right">Dyed</th><th class="px-2 py-1 text-right">Loss%</th></tr></thead>
              <tbody class="divide-y divide-slate-100">${d.yarn.received.map(r => `<tr>
                <td class="px-2 py-1 font-mono">${r.Dcno}</td><td class="px-2 py-1">${this.esc(r.dcDate)}</td>
                <td class="px-2 py-1 font-semibold">${this.esc(this.shortVendor(r.vendorName))}</td>
                <td class="px-2 py-1 text-right tabular-nums">${this.fmtNum(r.greyTakenKg, 2)}</td>
                <td class="px-2 py-1 text-right font-bold text-emerald-800 tabular-nums">${this.fmtNum(r.dyedRcvKg, 2)}</td>
                <td class="px-2 py-1 text-right tabular-nums">${this.fmtNum(r.shortPer, 1)}%</td>
              </tr>`).join('') || '<tr><td colspan="6" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody>
            </table></div>
          </div>
        </div>`);
      }

      if (d.cloth.orders.length > 0) {
        const cVendors = new Set(d.cloth.orders.map(r => r.vendorName).filter(Boolean));
        parts.push(`
          <div class="rounded-xl border border-violet-200 overflow-hidden">
            <div class="px-3 py-2 bg-violet-50 font-extrabold text-violet-950 flex items-center justify-between">
              <span>Cloth Dyeing / Processing Orders</span>
              <span>${cVendors.size} Vendor${cVendors.size > 1 ? 's' : ''} • ${d.cloth.orders.length} PO${d.cloth.orders.length > 1 ? 's' : ''}</span>
            </div>
            <div class="overflow-x-auto"><table class="w-full text-left text-[11px] erp-table">
              <thead><tr>
                <th class="px-2 py-1.5">Vendor</th><th class="px-2 py-1.5">PO #</th><th class="px-2 py-1.5">Date</th>
                <th class="px-2 py-1.5">Process Type</th><th class="px-2 py-1.5">Stage</th><th class="px-2 py-1.5">Color</th>
                <th class="px-2 py-1.5 text-right">Ord Mtr</th><th class="px-2 py-1.5 text-right">Rate</th>
              </tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${d.cloth.orders.map(r => `<tr>
                  <td class="px-2 py-1.5 font-bold">${this.esc(r.vendorName)}</td>
                  <td class="px-2 py-1.5 font-mono">${this.esc(r.poNo)}</td>
                  <td class="px-2 py-1.5">${this.esc(r.poDate)}</td>
                  <td class="px-2 py-1.5 max-w-[200px] truncate" title="${this.esc(r.procType)}">${this.esc(r.procType)}</td>
                  <td class="px-2 py-1.5">${this.esc(r.stageName)}</td>
                  <td class="px-2 py-1.5">${this.esc(r.color)}</td>
                  <td class="px-2 py-1.5 text-right font-bold tabular-nums">${this.fmtNum(r.ordMtr, 2)}</td>
                  <td class="px-2 py-1.5 text-right tabular-nums">${this.fmtNum(r.rate, 2)}</td>
                </tr>`).join('')}
              </tbody>
            </table></div>
          </div>`);
      }

      if (d.cloth.deliveries.length > 0 || d.cloth.inwards.length > 0) {
        parts.push(`<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div class="rounded-xl border border-sky-200 overflow-hidden">
            <div class="px-3 py-1.5 bg-sky-50 font-extrabold text-sky-900">Cloth Sent • ${d.cloth.deliveries.length} DCs</div>
            <div class="overflow-x-auto max-h-56"><table class="w-full text-left text-[10.5px] erp-table">
              <thead><tr><th class="px-2 py-1">DC</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">PO</th><th class="px-2 py-1">Vendor</th><th class="px-2 py-1 text-right">Mtr</th></tr></thead>
              <tbody class="divide-y divide-slate-100">${d.cloth.deliveries.map(r => `<tr>
                <td class="px-2 py-1 font-mono">${r.Dcno}</td><td class="px-2 py-1">${this.esc(r.dcDate)}</td>
                <td class="px-2 py-1 font-mono">${this.esc(r.poNo)}</td>
                <td class="px-2 py-1 font-semibold">${this.esc(this.shortVendor(r.vendorName))}</td>
                <td class="px-2 py-1 text-right font-bold tabular-nums">${this.fmtNum(r.mtr, 2)}</td>
              </tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody>
            </table></div>
          </div>
          <div class="rounded-xl border border-emerald-200 overflow-hidden">
            <div class="px-3 py-1.5 bg-emerald-50 font-extrabold text-emerald-900">Processed Inward • ${d.cloth.inwards.length}</div>
            <div class="overflow-x-auto max-h-56"><table class="w-full text-left text-[10.5px] erp-table">
              <thead><tr><th class="px-2 py-1">Ref</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Type</th><th class="px-2 py-1">Vendor</th><th class="px-2 py-1 text-right">Mtr</th></tr></thead>
              <tbody class="divide-y divide-slate-100">${d.cloth.inwards.map(r => `<tr>
                <td class="px-2 py-1 font-mono">${r.refno}</td><td class="px-2 py-1">${this.esc(r.inwDate)}</td>
                <td class="px-2 py-1">${this.esc(r.inwType)}</td>
                <td class="px-2 py-1 font-semibold">${this.esc(this.shortVendor(r.vendorName))}</td>
                <td class="px-2 py-1 text-right font-bold text-emerald-800 tabular-nums">${this.fmtNum(r.mtr, 2)}</td>
              </tr>`).join('') || '<tr><td colspan="5" class="p-3 text-center text-slate-400">None</td></tr>'}</tbody>
            </table></div>
          </div>
        </div>`);
      }

      if (d.yarn.bills.length > 0 || d.cloth.bills.length > 0) {
        parts.push(`<div class="rounded-xl border border-slate-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-slate-100 font-extrabold text-slate-800">Bills (Yarn Dyeing: ${d.yarn.bills.length} • Cloth / Washing: ${d.cloth.bills.length})</div>
          <div class="overflow-x-auto max-h-48"><table class="w-full text-left text-[10.5px] erp-table">
            <thead><tr><th class="px-2 py-1">Source</th><th class="px-2 py-1">Bill #</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Vendor</th><th class="px-2 py-1">PO</th><th class="px-2 py-1 text-right">Amt</th></tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${d.yarn.bills.slice(0, 40).map(r => `<tr><td class="px-2 py-1">Yarn Bill</td><td class="px-2 py-1 font-mono">${this.esc(r.BillNo)}</td><td class="px-2 py-1">${this.esc(r.billDate)}</td><td class="px-2 py-1">${this.esc(this.shortVendor(r.vendorName))}</td><td class="px-2 py-1 font-mono">${this.esc(r.poNo)}</td><td class="px-2 py-1 text-right font-bold">${this.fmtMoney(r.amt)}</td></tr>`).join('')}
              ${d.cloth.bills.slice(0, 40).map(r => `<tr><td class="px-2 py-1">Cloth Bill</td><td class="px-2 py-1 font-mono">${this.esc(r.BillNo)}</td><td class="px-2 py-1">${this.esc(r.billDate)}</td><td class="px-2 py-1">${this.esc(this.shortVendor(r.vendorName))}</td><td class="px-2 py-1 font-mono">${this.esc(r.poNo)}</td><td class="px-2 py-1 text-right font-bold">${this.fmtMoney(r.amt)}</td></tr>`).join('')}
            </tbody>
          </table></div>
        </div>`);
      }

      if (d.labReports.length > 0) {
        parts.push(`<div class="rounded-xl border border-indigo-200 overflow-hidden">
          <div class="px-3 py-1.5 bg-indigo-50 font-extrabold text-indigo-900">Dyeing Lab Reports • ${d.labReports.length}</div>
          <div class="overflow-x-auto max-h-48"><table class="w-full text-left text-[10.5px] erp-table">
            <thead><tr><th class="px-2 py-1">Ref</th><th class="px-2 py-1">Date</th><th class="px-2 py-1">Mill</th><th class="px-2 py-1">Color</th><th class="px-2 py-1">Rub</th><th class="px-2 py-1">Wash</th><th class="px-2 py-1">Stain</th></tr></thead>
            <tbody class="divide-y divide-slate-100">${d.labReports.slice(0, 30).map(r => `<tr>
              <td class="px-2 py-1 font-mono">${this.esc(r.Year_refno)}</td><td class="px-2 py-1">${this.esc(r.rDate)}</td>
              <td class="px-2 py-1">${this.esc(r.mill)}</td><td class="px-2 py-1">${this.esc(r.color)}</td>
              <td class="px-2 py-1">${this.esc(r.rubbing)}</td><td class="px-2 py-1">${this.esc(r.washing)}</td><td class="px-2 py-1">${this.esc(r.staining)}</td>
            </tr>`).join('')}</tbody>
          </table></div>
        </div>`);
      }

      body.innerHTML = parts.join('');
    } catch (err) {
      body.innerHTML = `<div class="p-6 text-center text-rose-700 font-semibold">${this.esc(err.message)}</div>`;
    }
  },

  closeDetailModal() {
    document.getElementById('dye-detail-modal').classList.add('hidden');
  },

  async loadInventoryCount() {
    try {
      const res = await fetch('/api/dyeing/tables');
      const json = await res.json();
      if (json.success && json.data) {
        this.inventory = json.data;
        const el = document.getElementById('dye-tbl-count-pill');
        if (el) el.textContent = `${json.data.discovered.length}`;
      }
    } catch {}
  },

  async ensureInventoryLoaded(force = false) {
    if (this.inventory && !force) {
      this.renderInventory();
      return;
    }
    try {
      const res = await fetch(`/api/dyeing/tables${force ? '?refresh=1' : ''}`);
      const json = await res.json();
      if (json.success && json.data) {
        this.inventory = json.data;
        const el = document.getElementById('dye-tbl-count-pill');
        if (el) el.textContent = `${json.data.discovered.length}`;
        this.renderInventory();
      }
    } catch (err) {
      document.getElementById('dye-inv-summary').textContent = 'Error loading inventory';
    }
  },

  renderInventory() {
    if (!this.inventory) return;
    const { browseable, discovered } = this.inventory;
    const countMap = {};
    discovered.forEach(d => { countMap[d.tableName.toLowerCase()] = d.rowCount; });

    document.getElementById('dye-inv-summary').textContent = `${browseable.length} registers`;

    const sel = document.getElementById('dye-tbl-select');
    sel.innerHTML = browseable.map(b => `<option value="${this.esc(b.key)}" ${b.key === this.activeTableKey ? 'selected' : ''}>${this.esc(b.label)}</option>`).join('');

    document.getElementById('dye-inv-browseable').innerHTML = browseable.map(b => {
      const rawName = b.name.replace(/^dbo\./i, '').replace(/\s*\(.*\)$/, '').toLowerCase();
      const cnt = countMap[rawName];
      const act = b.key === this.activeTableKey;
      return `
        <button type="button" onclick="DyeingDept.selectTable('${this.esc(b.key)}')"
          class="text-left rounded-lg border p-2.5 cursor-pointer transition-all hover:border-fuchsia-400 hover:shadow-xs ${act ? 'border-fuchsia-600 bg-fuchsia-50 ring-1 ring-fuchsia-500' : 'border-slate-200 bg-slate-50/60'}">
          <div class="flex items-center justify-between gap-1">
            <span class="px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase ${b.isView ? 'bg-violet-100 text-violet-800' : 'bg-fuchsia-100 text-fuchsia-800'}">${this.esc(b.category)}</span>
            ${cnt > 0 ? `<span class="text-[10px] font-bold text-slate-500 tabular-nums">${this.fmtNum(cnt)} rows</span>` : ''}
          </div>
          <div class="mt-1 text-[11px] font-extrabold text-slate-900 truncate">${this.esc(b.label)}</div>
        </button>`;
    }).join('');

    const allListEl = document.getElementById('dye-inv-all-list');
    if (allListEl) allListEl.innerHTML = '';
  },

  selectTable(key) {
    this.activeTableKey = key;
    const sel = document.getElementById('dye-tbl-select');
    if (sel) sel.value = key;
    this.renderInventory();
    this.loadTableData(1);
  },

  onTableSearch(e) {
    if (e) e.preventDefault();
    this.loadTableData(1);
  },

  clearTableFilters() {
    document.getElementById('dye-tbl-search').value = '';
    document.getElementById('dye-tbl-from').value = '';
    document.getElementById('dye-tbl-to').value = '';
    this.loadTableData(1);
  },

  async loadTableData(page = 1, force = false) {
    const seq = ++this.tblSeq;
    this.setLoading(true);
    try {
      const search = document.getElementById('dye-tbl-search').value || '';
      const fromDate = document.getElementById('dye-tbl-from').value || '';
      const toDate = document.getElementById('dye-tbl-to').value || '';
      const qs = new URLSearchParams({
        search, fromDate, toDate,
        page: String(Math.max(1, page)),
        limit: String(this.tblLimit)
      });
      if (force) qs.set('refresh', '1');

      const res = await fetch(`/api/dyeing/table/${encodeURIComponent(this.activeTableKey)}?${qs.toString()}`);
      const json = await res.json();
      if (seq !== this.tblSeq) return;
      if (!json.success) throw new Error(json.error || 'Failed to load table');

      this.tblPage = json.page || 1;
      this.tblTotalPages = json.totalPages || 1;
      this.tblRows = json.rows || [];

      document.getElementById('dye-tbl-meta').textContent = `${this.fmtNum(json.totalMatched)} rows • ${json.queryTimeMs}ms`;
      document.getElementById('dye-tbl-page-info').textContent = `${this.tblPage} / ${this.tblTotalPages}`;
      document.getElementById('dye-tbl-prev').disabled = this.tblPage <= 1;
      document.getElementById('dye-tbl-next').disabled = this.tblPage >= this.tblTotalPages;

      const cols = json.columns || [];
      const thead = document.getElementById('dye-tbl-thead');
      const tbody = document.getElementById('dye-tbl-tbody');
      if (cols.length === 0 || this.tblRows.length === 0) {
        thead.innerHTML = '';
        tbody.innerHTML = `<tr><td class="px-4 py-10 text-center text-slate-400 text-xs">No rows found in ${this.esc(json.tableName)} for current filters.</td></tr>`;
        return;
      }

      thead.innerHTML = `<tr>${cols.map(c => `<th class="px-2.5 py-2 whitespace-nowrap">${this.esc(c)}</th>`).join('')}</tr>`;
      tbody.innerHTML = this.tblRows.map((row, idx) => `
        <tr onclick="DyeingDept.openRowModal(${idx})" class="cursor-pointer hover:bg-fuchsia-50/40">
          ${cols.map(c => {
            const v = row[c];
            const isNum = typeof v === 'number';
            return `<td class="px-2.5 py-1.5 whitespace-nowrap ${isNum ? 'text-right tabular-nums font-semibold' : 'max-w-[220px] truncate'}" title="${this.esc(v)}">${this.esc(v ?? '-')}</td>`;
          }).join('')}
        </tr>`).join('');
    } catch (err) {
      if (seq !== this.tblSeq) return;
      document.getElementById('dye-tbl-tbody').innerHTML = `<tr><td class="px-4 py-8 text-center text-rose-700 font-semibold">${this.esc(err.message)}</td></tr>`;
    } finally {
      if (seq === this.tblSeq) this.setLoading(false);
    }
  },

  openRowModal(idx) {
    const row = this.tblRows[idx];
    if (!row) return;
    document.getElementById('dye-row-modal-title').textContent = `${this.activeTableKey} • Row Details (Read-Only)`;
    document.getElementById('dye-row-modal-body').innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        ${Object.entries(row).map(([k, v]) => `
          <div class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <div class="text-[10px] font-bold uppercase text-slate-400">${this.esc(k)}</div>
            <div class="text-xs font-semibold text-slate-900 break-words mt-0.5">${this.esc(v ?? '-')}</div>
          </div>`).join('')}
      </div>`;
    document.getElementById('dye-row-modal').classList.remove('hidden');
  },

  closeRowModal() {
    document.getElementById('dye-row-modal').classList.add('hidden');
  },

  exportCsv() {
    const csvEsc = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    if (this.mode === 'speed' && window.DyeingSpeed) {
      window.DyeingSpeed.exportCsv();
      return;
    }
    if (this.mode === 'tables') {
      if (!this.tblRows.length) return;
      const cols = Object.keys(this.tblRows[0]);
      const lines = [cols.map(csvEsc).join(',')];
      this.tblRows.forEach(r => lines.push(cols.map(c => csvEsc(r[c])).join(',')));
      this.downloadCsv(lines.join('\n'), `${this.activeTableKey}.csv`);
      return;
    }

    if (!this.filteredOrders.length) return;
    const headers = ['DesignNo', 'Buyer', 'Merchandiser', 'VendorsSplit', 'POCount', 'OrderedQty', 'SentQty', 'ReceivedQty', 'ReturnedQty', 'PendingBal', 'ProgressPct', 'Status', 'EarliestPO', 'TargetDate', 'AgeDays', 'VendorsBreakdown'];
    const lines = [headers.map(csvEsc).join(',')];
    this.filteredOrders.forEach(o => {
      const breakdown = o.vendors.map(v => `${v.vendorName} [${v.pos.join('/')}] Ord:${v.ordQty} Sent:${v.sentQty} Recv:${v.rcvQty} Bal:${v.balQty}`).join(' | ');
      lines.push([
        o.designNo, o.buyerName, o.merchandiser, o.vendorCount, o.poCount,
        o.ordQty, o.sentQty, o.rcvQty, o.retQty, o.balQty, o.progressPct,
        o.statusLabel, o.earliestPoDate, o.earliestTargetDate, o.ageDays, breakdown
      ].map(csvEsc).join(','));
    });
    this.downloadCsv(lines.join('\n'), `dyeing_${this.lastDataMode}_vendor_split.csv`);
  },

  downloadCsv(content, filename) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

document.addEventListener('DOMContentLoaded', () => DyeingDept.init());
