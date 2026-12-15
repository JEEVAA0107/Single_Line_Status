/**
 * Dedicated Order Journey & Stage Timeline Page Controller
 */
const OrderPage = {
  activeOrder: null,
  viewMode: 'tracking', // 'tracking' | 'matrix' | 'gantt' | 'erp'
  focusedStageId: null,
  selectedMilestone: null, // { stageId, pct }
  jumpSuggestTimer: null,
  showSpecs: false,
  showRelated: false,
  navList: [],

  async init() {
    this.loadNavList();
    this.bindEvents();

    const params = new URLSearchParams(window.location.search);
    const stageParam = params.get('stage');
    if (stageParam && stageParam.trim()) {
      this.focusedStageId = stageParam.trim();
    }

    const identifier = this.getOrderIdFromUrl();
    if (!identifier) {
      this.renderError('No Order Number or Design Number specified in URL.');
      return;
    }

    await this.loadOrder(identifier, false);
    if (this.focusedStageId) {
      const el = document.getElementById(`journey-stage-${this.focusedStageId}`);
      if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
    }
  },

  getOrderIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const qId = params.get('id');
    if (qId && qId.trim()) return qId.trim();

    const match = window.location.pathname.match(/^\/order\/(.+)$/);
    if (match && match[1]) return decodeURIComponent(match[1]).trim();
    return null;
  },

  loadNavList() {
    try {
      const raw = sessionStorage.getItem('otd_orders_nav_list');
      this.navList = raw ? JSON.parse(raw) : [];
    } catch {
      this.navList = [];
    }
  },

  bindEvents() {
    const jumpInput = document.getElementById('quick-order-jump');
    if (jumpInput) {
      jumpInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.jumpToOrder();
        }
      });
      jumpInput.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        clearTimeout(this.jumpSuggestTimer);
        if (val.length >= 2) {
          this.jumpSuggestTimer = setTimeout(() => this.fetchJumpSuggestions(val), 200);
        }
      });
    }

    window.addEventListener('scroll', () => {
      const topBtn = document.getElementById('btn-scroll-top');
      if (topBtn) topBtn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.navigateOrder(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.navigateOrder(1); }
    });

    window.addEventListener('popstate', () => {
      const id = this.getOrderIdFromUrl();
      if (id) this.loadOrder(id, false);
    });
  },

  goBack() {
    let target = '/';
    try {
      sessionStorage.setItem('otd_restore_flag', '1');
      const lastList = sessionStorage.getItem('otd_last_list_page');
      if (lastList) {
        target = lastList;
      } else if (document.referrer && document.referrer.includes('orders-status')) {
        target = '/orders-status.html';
      }
    } catch {}
    window.location.href = target;
  },

  goDashboard(evt) {
    if (evt) evt.preventDefault();
    try { sessionStorage.setItem('otd_restore_flag', '1'); } catch {}
    window.location.href = '/';
  },

  goStatusBoard(evt) {
    if (evt) evt.preventDefault();
    try { sessionStorage.setItem('otd_last_list_page', '/orders-status.html'); } catch {}
    window.location.href = '/orders-status.html';
  },

  async fetchJumpSuggestions(term) {
    try {
      const res = await fetch(`/api/designs?q=${encodeURIComponent(term)}`);
      const json = await res.json();
      const dl = document.getElementById('jump-design-datalist');
      if (!dl || !json.success || !Array.isArray(json.data)) return;
      dl.innerHTML = json.data
        .slice(0, 20)
        .map(d => `<option value="${d.Designno}">${d.pnam || ''} (${d.Fabric_type || ''})</option>`)
        .join('');
    } catch {}
  },

  jumpToOrder() {
    const input = document.getElementById('quick-order-jump');
    const val = input ? input.value.trim() : '';
    if (!val) return;
    this.loadOrder(val, true);
  },

  selectMilestone(evt, stageId, pct) {
    if (evt) evt.stopPropagation();
    const same = this.selectedMilestone && this.selectedMilestone.stageId === stageId && this.selectedMilestone.pct === pct;
    this.selectedMilestone = same ? null : { stageId, pct };
    if (this.activeOrder) this.renderOrderJourney(this.activeOrder);
  },

  getCachedOrder(identifier) {
    try {
      const raw = sessionStorage.getItem('otd_order_journey_swr_v2');
      if (!raw) return null;
      const map = JSON.parse(raw);
      const entry = map[String(identifier).trim().toLowerCase()];
      if (!entry || (Date.now() - (entry.ts || 0) > 5 * 60 * 1000)) return null;
      return entry.data || null;
    } catch {
      return null;
    }
  },

  saveCachedOrder(identifier, rawData) {
    try {
      const raw = sessionStorage.getItem('otd_order_journey_swr_v2');
      const map = raw ? JSON.parse(raw) : {};
      const keys = Object.keys(map);
      if (keys.length >= 15) {
        delete map[keys[0]];
      }
      const key = String(identifier).trim().toLowerCase();
      map[key] = { ts: Date.now(), data: rawData };
      if (rawData?.designNo) map[String(rawData.designNo).trim().toLowerCase()] = { ts: Date.now(), data: rawData };
      sessionStorage.setItem('otd_order_journey_swr_v2', JSON.stringify(map));
    } catch {}
  },

  applyLoadedOrder(rawData, identifier, pushUrl) {
    this.activeOrder = this.normalizeOrder(rawData);
    if (pushUrl) {
      const nextUrl = `/order.html?id=${encodeURIComponent(this.activeOrder.designNo || this.activeOrder.orderNo)}`;
      window.history.pushState({ id: identifier }, '', nextUrl);
    }
    document.title = `Order #${this.activeOrder.orderNo} (${this.activeOrder.designNo}) • Order Journey`;
    const subEl = document.getElementById('page-subtitle');
    if (subEl) {
      subEl.textContent = `Order #${this.activeOrder.orderNo} • ${this.activeOrder.designNo} • ${this.activeOrder.partyName}`;
    }
    this.renderOrderJourney(this.activeOrder);
    this.updateNavButtons();
  },

  async loadOrder(identifier, pushUrl = true) {
    if (pushUrl) this.focusedStageId = null;
    this.selectedMilestone = null;
    this.showRelated = false;

    const cachedRaw = this.getCachedOrder(identifier);
    if (cachedRaw) {
      this.applyLoadedOrder(cachedRaw, identifier, pushUrl);
      pushUrl = false; // URL already updated if needed
    } else {
      const container = document.getElementById('order-journey-page-content');
      if (container) {
        container.innerHTML = `
          <div class="flex items-center justify-center p-16 text-slate-500 text-sm">
            <svg class="animate-spin -ml-1 mr-3 h-6 w-6 text-indigo-600" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
            </svg>
            Loading Order Journey for ${identifier}...
          </div>
        `;
      }
    }

    try {
      const res = await fetch(`/api/order/${encodeURIComponent(identifier)}`);
      const json = await res.json();

      if (json.success && json.data) {
        this.saveCachedOrder(identifier, json.data);
        this.applyLoadedOrder(json.data, identifier, pushUrl);
      } else if (!cachedRaw) {
        this.renderError(json.error || `Order "${identifier}" not found.`);
      }
    } catch (err) {
      if (!cachedRaw) {
        this.renderError(`Failed to load order journey: ${err.message}`);
      }
    }
  },

  /**
   * Ensure safe numeric fallbacks so stale payloads never display "undefined"
   */
  normalizeOrder(raw) {
    const stages = Array.isArray(raw.stages) ? raw.stages.map(s => {
      const stagePlanDays = s.stagePlanDays != null ? Number(s.stagePlanDays) : (Number(s.planDays) || 0);
      const stageActualDays = s.stageActualDays != null ? Number(s.stageActualDays) : (s.actualDaysTaken != null ? Number(s.actualDaysTaken) : null);
      const stageExcessDays = s.stageExcessDays != null ? Number(s.stageExcessDays) : (Number(s.excessDays) || 0);
      const stageEarlyDays = s.stageEarlyDays != null ? Number(s.stageEarlyDays) : (Number(s.earlyDays) || 0);
      const stageVarianceDays = s.stageVarianceDays != null ? Number(s.stageVarianceDays) : (Number(s.varianceDays) || 0);
      const stageIsExcess = s.stageIsExcess != null ? Boolean(s.stageIsExcess) : Boolean(s.isExcess);
      const dcUnit = s.dcUnit || ((s.stageId === 'greige_yarn' || s.stageId === 'dyed_yarn') ? 'kg' : 'm');
      const fallbackTarget = dcUnit === 'kg'
        ? (Number(s.planQty) || 0)
        : (Number(s.planQty) > 0 ? Number(s.planQty) : (Number(raw.orderQty) || 0));
      const fallbackAct = Number(s.actualQty) || 0;
      const fallbackPct = fallbackTarget > 0 ? Math.min(100, Math.floor((fallbackAct / fallbackTarget) * 100)) : (s.actualDateRaw ? 100 : 0);
      const milestones = (Array.isArray(s.milestones) && s.milestones.length === 4)
        ? s.milestones.map(m => ({ ...m, unit: m.unit || dcUnit }))
        : [25, 50, 75, 100].map(pct => {
            if (s.isNotApplicable) return { pct, dayOffset: 0, dueDate: '-', unit: dcUnit, expectedQty: 0, actualQtyAtPoint: 0, actualPctAtPoint: 0, status: 'NA' };
            if (s.isBypassed) return { pct, dayOffset: 0, dueDate: '-', unit: dcUnit, expectedQty: 0, actualQtyAtPoint: 0, actualPctAtPoint: 0, status: 'SKIPPED' };
            const expectedQty = fallbackTarget > 0 ? Number(((fallbackTarget * pct) / 100).toFixed(2)) : 0;
            const isMet = fallbackTarget > 0 ? (fallbackAct + 1e-6 >= expectedQty) : (s.actualDateRaw && !stageIsExcess);
            const mStatus = isMet ? 'GREEN' : ((s.status === 'OVERDUE' || (s.actualDateRaw && fallbackTarget > 0)) ? 'RED' : 'PENDING');
            return {
              pct,
              dayOffset: Number(((stagePlanDays * pct) / 100).toFixed(1)),
              dueDate: s.planDate || '-',
              unit: dcUnit,
              expectedQty,
              actualQtyAtPoint: Number(fallbackAct.toFixed(2)),
              actualPctAtPoint: fallbackPct,
              status: mStatus
            };
          });
      return {
        ...s,
        stagePlanDays,
        stageActualDays,
        stageExcessDays,
        stageEarlyDays,
        stageVarianceDays,
        stageIsExcess,
        dcUnit,
        dcProgressPct: s.dcProgressPct != null ? Number(s.dcProgressPct) : fallbackPct,
        dcTargetQty: Number(s.dcTargetQty || fallbackTarget) || 0,
        dcTotalQty: Number(s.dcTotalQty != null ? s.dcTotalQty : fallbackAct) || 0,
        milestones,
        prevStageName: s.prevStageName || 'Previous Stage',
        daysRemaining: Number(s.daysRemaining) || 0,
        overdueDays: Number(s.overdueDays) || 0,
        excessDays: Number(s.excessDays) || 0,
        earlyDays: Number(s.earlyDays) || 0
      };
    }) : [];

    const totalAllocatedDays = raw.totalAllocatedDays != null ? Number(raw.totalAllocatedDays) : (Number(raw.totalDays) || stages.reduce((sum, s) => sum + (s.isNotApplicable ? 0 : s.stagePlanDays), 0));
    const overdueAddedDays = raw.overdueAddedDays != null ? Number(raw.overdueAddedDays) : Math.max(Number(raw.orderDelayDays) || 0, Number(raw.riskDelayDays) || 0);
    const earlyRemainingDays = Number(raw.earlyRemainingDays) || 0;
    const effectiveTotalDays = raw.effectiveTotalDays != null ? Number(raw.effectiveTotalDays) : (totalAllocatedDays + overdueAddedDays);
    const projectedAfterEarlyDays = raw.projectedAfterEarlyDays != null ? Number(raw.projectedAfterEarlyDays) : Math.max(0, effectiveTotalDays - earlyRemainingDays);

    return {
      ...raw,
      stages,
      totalAllocatedDays,
      overdueAddedDays,
      earlyRemainingDays,
      effectiveTotalDays,
      projectedAfterEarlyDays,
      orderDelayDays: Number(raw.orderDelayDays) || 0,
      orderVarianceDays: Number(raw.orderVarianceDays) || 0,
      orderDaysRemaining: Number(raw.orderDaysRemaining) || 0,
      riskDelayDays: Number(raw.riskDelayDays) || 0
    };
  },

  renderError(msg) {
    const container = document.getElementById('order-journey-page-content');
    if (!container) return;
    container.innerHTML = `
      <div class="bg-white rounded-xl border border-red-200 p-8 text-center shadow-2xs max-w-lg mx-auto mt-8">
        <h2 class="text-sm font-bold text-red-700 mb-2">Unable to Load Order</h2>
        <p class="text-xs text-slate-600 mb-4">${msg}</p>
        <button type="button" onclick="OrderPage.goBack()" class="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer">
          ← Back to Dashboard
        </button>
      </div>
    `;
  },

  findCurrentNavIndex() {
    const cur = this.activeOrder;
    if (!cur || !this.navList.length) return -1;
    const dNo = (cur.designNo || '').trim();
    const oNo = String(cur.orderNo || '').trim();
    return this.navList.findIndex(item => item === dNo || item === oNo);
  },

  updateNavButtons() {
    const prevBtn = document.getElementById('btn-prev-order');
    const nextBtn = document.getElementById('btn-next-order');
    const posEl = document.getElementById('order-nav-pos');
    const idx = this.findCurrentNavIndex();

    if (posEl) posEl.textContent = idx >= 0 ? `${idx + 1} / ${this.navList.length}` : '-';
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx < 0 || idx >= this.navList.length - 1;
  },

  navigateOrder(delta) {
    const idx = this.findCurrentNavIndex();
    const targetIdx = idx + delta;
    if (idx >= 0 && targetIdx >= 0 && targetIdx < this.navList.length) {
      this.loadOrder(this.navList[targetIdx], true);
    }
  },

  switchTab(mode) {
    this.viewMode = mode;
    if (this.activeOrder) this.renderOrderJourney(this.activeOrder);
  },

  focusStage(stageId) {
    this.focusedStageId = this.focusedStageId === stageId ? null : stageId;
    if (this.activeOrder) {
      this.renderOrderJourney(this.activeOrder);
      if (this.focusedStageId) {
        const el = document.getElementById(`journey-stage-${this.focusedStageId}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  },

  toggleSpecs() {
    this.showSpecs = !this.showSpecs;
    if (this.activeOrder) this.renderOrderJourney(this.activeOrder);
  },

  toggleRelated() {
    this.showRelated = !this.showRelated;
    if (this.activeOrder) this.renderOrderJourney(this.activeOrder);
  },

  async copySummary() {
    const o = this.activeOrder;
    if (!o) return;

    const isDone = !!o.deliveryActualDateRaw || ['EARLY', 'ON TIME', 'DELAYED'].includes(o.orderStatus);
    let lastDoneIdx = -1;
    o.stages.forEach((s, idx) => { if (s.actualDateRaw) lastDoneIdx = idx; });
    const activeStage = isDone ? null : (o.stages.find((s, idx) => idx > lastDoneIdx && !s.isNotApplicable && !s.isBypassed && !s.actualDateRaw) || null);
    const lines = [
      `*ORDER #${o.orderNo}* (${o.designNo})`,
      `Party: ${o.partyName}`,
      `Fabric: ${o.fabricType || '-'} | Order Qty: ${(Number(o.orderQty) || 0).toLocaleString()} m | Dispatched: ${(Number(o.deliveredQty) || 0).toLocaleString()} m`,
      `PO Date: ${o.poDate} | Target Del: ${o.partyDeliveryPlan} | Total Days: ${o.effectiveTotalDays}d (Plan ${o.totalAllocatedDays}d${o.overdueAddedDays > 0 ? ` + ${o.overdueAddedDays}d Overdue` : (o.earlyRemainingDays > 0 ? ` | ${o.earlyRemainingDays}d Early Saved` : '')}) | Status: ${o.orderStatus}${o.orderDelayDays > 0 ? ` (+${o.orderDelayDays}d)` : ''}`,
      isDone ? `Current Stage: Order Completed & Dispatched (${o.deliveryActualDate})` : (activeStage ? `Current Stage: ${activeStage.shortName} (${activeStage.isExcess ? `+${activeStage.excessDays}d Overdue` : `Plan ${activeStage.planDate}`})` : `Current Stage: In Progress`),
      '',
      '*Stage Breakdown:*',
      ...o.stages.map(s => {
        if (s.isNotApplicable) return `- ${s.shortName}: N/A`;
        if (s.isBypassed) return `- ${s.shortName}: SKIPPED (Direct / Not Logged)`;
        const varTxt = s.stageExcessDays > 0
          ? `+${s.stageExcessDays}d Excess`
          : (s.stageEarlyDays > 0 ? `-${s.stageEarlyDays}d Faster` : (s.actualDateRaw ? '0d On Pace' : (s.status === 'OVERDUE' ? `+${s.stageExcessDays}d Overdue` : 'Pending')));
        return `- ${s.shortName}: Plan ${s.planDate} (${s.stagePlanDays}d stage) | Act ${s.actualDate || '-'}${s.stageActualDays !== null ? ` (${s.stageActualDays}d taken)` : ''} [${varTxt}]`;
      })
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      const btn = document.getElementById('btn-copy-order-summary');
      if (btn) {
        const orig = btn.innerHTML;
        btn.innerHTML = '<span class="text-emerald-700 font-bold">✓ Copied!</span>';
        setTimeout(() => { btn.innerHTML = orig; }, 1800);
      }
    } catch {
      alert('Summary:\n\n' + lines.join('\n'));
    }
  },

  printPage() {
    window.print();
  },

  addToGoogleCalendar() {
    const o = this.activeOrder;
    if (!o) return;
    const rawTarget = o.partyDeliveryPlanRaw || o.poDateRaw || new Date().toISOString();
    const dt = new Date(rawTarget);
    const pad = n => String(n).padStart(2, '0');
    const startStr = `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
    const nextDt = new Date(dt.getTime() + 86400000);
    const endStr = `${nextDt.getUTCFullYear()}${pad(nextDt.getUTCMonth() + 1)}${pad(nextDt.getUTCDate())}`;

    const title = `Delivery Due: Order #${o.orderNo} (${o.designNo}) - ${o.partyName}`;
    const details = [
      `Order #: ${o.orderNo} (${o.designNo})`,
      `Party: ${o.partyName}`,
      `Quality: ${o.quality || '-'} | Fabric: ${o.fabricType || '-'}`,
      `Order Qty: ${(Number(o.orderQty) || 0).toLocaleString()} m | Dispatched: ${(Number(o.deliveredQty) || 0).toLocaleString()} m`,
      `PO Date: ${o.poDate} | Target Delivery: ${o.partyDeliveryPlan} | Status: ${o.orderStatus}`,
      `Merchandiser: ${o.merchandiser || '-'} | Taken By: ${o.orderTakenBy || '-'}`,
      `Order Journey: ${window.location.href}`
    ].join('\n');

    const gcalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${startStr}/${endStr}&details=${encodeURIComponent(details)}`;
    window.open(gcalUrl, '_blank', 'noopener,noreferrer');
  },

  getStageVisualMeta(stg) {
    if (stg.isNotApplicable || stg.status === 'N/A') {
      return {
        label: 'N/A',
        badgeClass: 'badge-na',
        dotClass: 'bg-slate-100 text-slate-400 border-2 border-slate-200',
        dotIcon: '—',
        stepBg: 'bg-slate-50 border-slate-200 text-slate-400 opacity-75',
        barBg: 'bg-slate-300',
        textClass: 'text-slate-400'
      };
    }
    if (stg.isBypassed || stg.status === 'SKIPPED') {
      return {
        label: 'SKIPPED',
        badgeClass: 'badge-na',
        dotClass: 'bg-slate-100 text-slate-500 border-2 border-slate-300',
        dotIcon: '↷',
        stepBg: 'bg-slate-50/90 border-slate-200 text-slate-500 opacity-85',
        barBg: 'bg-slate-300',
        textClass: 'text-slate-500'
      };
    }
    const map = {
      'EARLY': {
        label: `EARLY (-${stg.earlyDays}d)`,
        badgeClass: 'badge-early',
        dotClass: 'dot-early',
        dotIcon: '✓',
        stepBg: 'bg-emerald-50/70 border-emerald-300 text-emerald-900',
        barBg: 'bg-emerald-500',
        textClass: 'text-emerald-700'
      },
      'ON TIME': {
        label: 'ON TIME (0d)',
        badgeClass: 'badge-ontime',
        dotClass: 'dot-ontime',
        dotIcon: '✓',
        stepBg: 'bg-sky-50/70 border-sky-300 text-sky-900',
        barBg: 'bg-sky-500',
        textClass: 'text-sky-700'
      },
      'DELAYED': {
        label: `DELAYED (+${stg.excessDays}d)`,
        badgeClass: 'badge-delayed',
        dotClass: 'dot-delayed',
        dotIcon: '!',
        stepBg: 'bg-red-50/80 border-red-300 text-red-900',
        barBg: 'bg-red-500',
        textClass: 'text-red-600'
      },
      'OVERDUE': {
        label: `OVERDUE (+${stg.excessDays}d)`,
        badgeClass: 'badge-overdue',
        dotClass: 'dot-overdue',
        dotIcon: '!',
        stepBg: 'bg-rose-50 border-rose-400 text-rose-900',
        barBg: 'bg-rose-500',
        textClass: 'text-rose-700'
      }
    };
    return map[stg.status] || {
      label: 'PENDING',
      badgeClass: 'badge-pending',
      dotClass: 'dot-pending',
      dotIcon: '○',
      stepBg: 'bg-white border-slate-200 text-slate-700',
      barBg: 'bg-amber-400',
      textClass: 'text-amber-700'
    };
  },

  /**
   * Build circular SVG ring gauge
   */
  buildRingSvg(pct, colorStroke, labelText) {
    const safePct = Math.max(0, Math.min(100, Number(pct) || 0));
    const r = 20;
    const c = 2 * Math.PI * r;
    const dashOffset = c - (safePct / 100) * c;
    return `
      <div class="relative w-12 h-12 shrink-0 flex items-center justify-center">
        <svg class="w-12 h-12 -rotate-90" viewBox="0 0 48 48">
          <circle cx="24" cy="24" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="4.5"></circle>
          <circle cx="24" cy="24" r="${r}" fill="none" stroke="${colorStroke}" stroke-width="4.5" stroke-linecap="round"
            stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"></circle>
        </svg>
        <span class="absolute text-[10px] font-black text-slate-800">${labelText}</span>
      </div>
    `;
  },

  /**
   * Build 3-line human-readable Story & Recovery Verdict Banner
   */
  buildStoryAndRecoveryHtml(order, context) {
    const { isOrderCompleted, activeStage, worstStage, pctStagesDone, remQty, ordQty, delQty } = context;
    const trackedStages = order.stages.filter(s => !s.isNotApplicable && !s.isBypassed);
    const remainingStages = trackedStages.filter(s => !s.actualDateRaw);
    const remainingPlanDays = remainingStages.reduce((sum, s) => sum + (s.stagePlanDays || 0), 0);

    // 1. Where it is
    let whereHtml = '';
    if (isOrderCompleted) {
      whereHtml = `Completed & dispatched <strong>${delQty.toLocaleString()} m</strong> (${ordQty > 0 ? Math.round((delQty / ordQty) * 100) : 100}% of order) on <strong>${order.deliveryActualDate}</strong>.`;
    } else if (activeStage) {
      const activeExtra = activeStage.status === 'OVERDUE'
        ? `<span class="text-rose-700 font-bold">overdue by +${activeStage.overdueDays}d</span> (Plan was ${activeStage.planDate})`
        : `target due <strong>${activeStage.planDate}</strong> (${activeStage.daysRemaining}d left)`;
      whereHtml = `Currently at <strong>${activeStage.stageName}</strong> (${pctStagesDone}% journey done) — ${activeExtra}.`;
    } else {
      whereHtml = `Order is <strong>${pctStagesDone}%</strong> complete with <strong>${remQty.toLocaleString()} m</strong> pending dispatch.`;
    }

    // 2. Why / Schedule Impact
    let impactHtml = '';
    if (isOrderCompleted) {
      if (order.orderDelayDays > 0) {
        impactHtml = `Delivered <strong class="text-rose-700">+${order.orderDelayDays}d late</strong> (Target ${order.partyDeliveryPlan} → Actual ${order.deliveryActualDate}).${worstStage ? ` Biggest hold-up: <strong>${worstStage.shortName} (+${worstStage.stageExcessDays}d)</strong>.` : ''}`;
      } else if (order.orderVarianceDays < 0) {
        impactHtml = `Delivered <strong class="text-emerald-700">${Math.abs(order.orderVarianceDays)}d ahead of schedule</strong> (Target ${order.partyDeliveryPlan}).`;
      } else {
        impactHtml = `Delivered <strong>right on time</strong> matching target date <strong>${order.partyDeliveryPlan}</strong>.`;
      }
    } else if (order.orderStatus === 'OVERDUE') {
      impactHtml = `Target delivery date (<strong>${order.partyDeliveryPlan}</strong>) already crossed by <strong class="text-rose-700">+${order.orderDelayDays}d</strong>.${worstStage ? ` Main bottleneck: <strong>${worstStage.shortName} (+${worstStage.stageExcessDays}d excess)</strong>.` : ''}`;
    } else if (order.isAtRisk && order.riskDelayDays > 0) {
      impactHtml = `Upstream lag in <strong>${worstStage ? worstStage.shortName : 'previous stage'}</strong> pushes projected delivery from <strong>${order.partyDeliveryPlan}</strong> to <strong class="text-amber-700">${order.projectedDeliveryDate} (+${order.riskDelayDays}d risk)</strong>.`;
    } else {
      impactHtml = `All completed steps are keeping pace for <strong>${order.partyDeliveryPlan}</strong> delivery (${order.orderDaysRemaining}d window remaining).`;
    }

    // 3. Action / Recovery Plan
    let actionHtml = '';
    let toneClass = 'bg-slate-50 border-slate-200';
    let titleBadge = '<span class="px-2 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-extrabold uppercase">Order Summary</span>';

    if (isOrderCompleted) {
      toneClass = order.orderDelayDays > 0
        ? 'bg-rose-50/50 border-rose-200'
        : 'bg-emerald-50/60 border-emerald-200';
      titleBadge = order.orderDelayDays > 0
        ? '<span class="px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-extrabold uppercase">Post-Delivery Review</span>'
        : '<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-extrabold uppercase">Delivered Successfully</span>';
      actionHtml = remQty > 0 && delQty < ordQty
        ? `Check final dispatch meter balance: <strong>${remQty.toLocaleString()} m</strong> difference vs booked quantity.`
        : `No pending floor action — full journey closed cleanly.`;
    } else if (order.orderStatus === 'OVERDUE') {
      toneClass = 'bg-rose-50/70 border-rose-300';
      titleBadge = '<span class="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-extrabold uppercase">Urgent Recovery</span>';
      const nextNames = remainingStages.slice(0, 3).map(s => s.shortName).join(' → ');
      actionHtml = `Expedite <strong>${activeStage ? activeStage.shortName : 'floor clearance'}</strong> immediately (${remainingStages.length} steps left: <strong>${nextNames}</strong>) & inform buyer if revised date is needed.`;
    } else if (order.isAtRisk && order.riskDelayDays > 0) {
      toneClass = 'bg-amber-50/70 border-amber-300';
      titleBadge = '<span class="px-2 py-0.5 rounded bg-amber-500 text-white text-[10px] font-extrabold uppercase">Recovery Plan Needed</span>';
      const targetWindow = Math.max(1, order.orderDaysRemaining);
      const compressDays = Math.max(order.riskDelayDays, Math.max(0, remainingPlanDays - targetWindow));
      const laterNames = remainingStages.filter(s => !activeStage || s.stageId !== activeStage.stageId).slice(0, 2).map(s => s.shortName).join(' & ');
      actionHtml = `Only <strong>${targetWindow}d</strong> left vs <strong>${remainingPlanDays}d</strong> planned work — compress <strong>${compressDays}d</strong>${laterNames ? ` across <strong>${laterNames}</strong>` : ''} to catch <strong>${order.partyDeliveryPlan}</strong>.`;
    } else {
      toneClass = 'bg-sky-50/50 border-sky-200';
      titleBadge = '<span class="px-2 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-extrabold uppercase">On Track</span>';
      actionHtml = activeStage
        ? `Follow up <strong>${activeStage.shortName}</strong> closure by <strong>${activeStage.planDate}</strong> to keep downstream stages on schedule.`
        : `Maintain normal dispatch schedule for <strong>${order.partyDeliveryPlan}</strong>.`;
    }

    return `
      <div class="rounded-xl border px-3.5 py-2 mb-3 shadow-2xs flex flex-wrap items-center justify-between gap-2 text-xs ${toneClass}">
        <div class="flex flex-wrap items-center gap-2">
          ${titleBadge}
          <span class="font-bold text-slate-800">${activeStage ? `${activeStage.shortName}: ${activeStage.status === 'OVERDUE' ? `+${activeStage.overdueDays}d late` : `${activeStage.daysRemaining}d left`}` : (isOrderCompleted ? `Delivered ${order.deliveryActualDate}` : 'Completed')}</span>
          <span class="text-slate-400">•</span>
          <span class="text-slate-600">${order.overdueAddedDays > 0 ? `+${order.overdueAddedDays}d overdue` : (order.earlyRemainingDays > 0 ? `-${order.earlyRemainingDays}d saved` : 'On pace')}</span>
        </div>
        <span class="text-[11px] font-semibold text-slate-500">Taker: <strong class="text-slate-800">${order.orderTakenBy || '-'}</strong> • Merch: <strong class="text-slate-800">${order.merchandiser || '-'}</strong></span>
      </div>
    `;
  },

  /**
   * Build Promise vs Reality Two-Track Split + 4-Team Department Scorecard
   */
  buildPromiseVsRealityAndTeamsHtml(order, activeStage) {
    const tracked = order.stages.filter(s => !s.isNotApplicable && !s.isBypassed);
    const totalPlan = tracked.reduce((s, x) => s + Math.max(1, x.stagePlanDays || 0), 0) || 1;

    const planSegments = tracked.map(s => {
      const w = Math.max(6, Math.round((Math.max(1, s.stagePlanDays || 0) / totalPlan) * 100));
      return `
        <button type="button" onclick="OrderPage.focusStage('${s.stageId}')" style="width:${w}%" title="${s.shortName}: ${s.stagePlanDays}d planned (due ${s.planDate})"
          class="h-7 px-1 border-r border-white/60 last:border-r-0 bg-indigo-500/85 hover:bg-indigo-600 text-white text-[9.5px] font-bold flex items-center justify-center truncate transition-colors cursor-pointer">
          <span class="truncate">${s.shortName} (${s.stagePlanDays}d)</span>
        </button>
      `;
    }).join('');

    const totalActualWeight = tracked.reduce((sum, s) => {
      const actW = s.stageActualDays != null ? Math.max(1, s.stageActualDays) : Math.max(1, s.stagePlanDays || 1);
      return sum + actW;
    }, 0) || 1;

    const realitySegments = tracked.map(s => {
      const isActive = activeStage && activeStage.stageId === s.stageId;
      const daysVal = s.stageActualDays != null ? s.stageActualDays : s.stagePlanDays;
      const w = Math.max(6, Math.round((Math.max(1, daysVal || 1) / totalActualWeight) * 100));
      let bgCls = 'bg-slate-200 text-slate-600';
      let tag = 'Queued';
      if (s.actualDateRaw) {
        if (s.stageExcessDays > 0) {
          bgCls = 'bg-rose-500 text-white';
          tag = `${s.stageActualDays}d (+${s.stageExcessDays}d)`;
        } else if (s.stageEarlyDays > 0) {
          bgCls = 'bg-emerald-500 text-white';
          tag = `${s.stageActualDays}d (-${s.stageEarlyDays}d)`;
        } else {
          bgCls = 'bg-sky-500 text-white';
          tag = `${s.stageActualDays}d`;
        }
      } else if (s.status === 'OVERDUE') {
        bgCls = 'bg-red-600 text-white';
        tag = `+${s.overdueDays}d late`;
      } else if (isActive) {
        bgCls = 'bg-amber-400 text-amber-950';
        tag = `Now (${s.daysRemaining}d left)`;
      }

      return `
        <button type="button" onclick="OrderPage.focusStage('${s.stageId}')" style="width:${w}%" title="${s.shortName}: ${tag}"
          class="h-7 px-1 border-r border-white/70 last:border-r-0 ${bgCls} hover:opacity-90 text-[9.5px] font-bold flex items-center justify-center truncate transition-opacity cursor-pointer">
          <span class="truncate">${s.shortName} · ${tag}</span>
        </button>
      `;
    }).join('');

    // 4-Team Department Scorecard
    const teamDefs = [
      { id: 'yarn', title: '1. Yarn Store', subtitle: 'Greige & Dyed Yarn', stageIds: ['greige_yarn', 'dyed_yarn'] },
      { id: 'loom', title: '2. Loom Floor', subtitle: 'Warping & Weaving', stageIds: ['warp', 'weaving'] },
      { id: 'process', title: '3. Process & QC', subtitle: 'Processing, Fin Inw, Insp', stageIds: ['processing_issue', 'finished_inward', 'inspection'] },
      { id: 'dispatch', title: '4. Dispatch Team', subtitle: 'Final Shipment', stageIds: ['dispatch'] }
    ];

    const teamCardsHtml = teamDefs.map(td => {
      const stages = order.stages.filter(s => td.stageIds.includes(s.stageId) && !s.isNotApplicable && !s.isBypassed);
      if (stages.length === 0) {
        return `
          <div class="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 opacity-70">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-bold text-slate-600">${td.title}</span>
              <span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-500">N/A</span>
            </div>
            <div class="text-[10px] text-slate-400 mt-1">${td.subtitle}</div>
          </div>
        `;
      }

      const planSum = stages.reduce((acc, s) => acc + (s.stagePlanDays || 0), 0);
      const actStages = stages.filter(s => s.stageActualDays != null);
      const actSum = actStages.reduce((acc, s) => acc + (s.stageActualDays || 0), 0);
      const doneCount = stages.filter(s => !!s.actualDateRaw).length;
      const excessSum = stages.reduce((acc, s) => acc + (s.stageExcessDays || 0), 0);
      const earlySum = stages.reduce((acc, s) => acc + (s.stageEarlyDays || 0), 0);
      const hasOverdue = stages.some(s => s.status === 'OVERDUE');
      const hasActive = stages.some(s => activeStage && activeStage.stageId === s.stageId);

      let statusPill = '<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-slate-100 text-slate-600">Queued</span>';
      let cardBorder = 'border-slate-200 bg-white';
      if (hasOverdue || excessSum > 0) {
        statusPill = `<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-rose-100 text-rose-800">+${excessSum}d Late</span>`;
        cardBorder = 'border-rose-200 bg-rose-50/30';
      } else if (doneCount === stages.length) {
        statusPill = earlySum > 0
          ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-emerald-100 text-emerald-800">-${earlySum}d Fast</span>`
          : '<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-sky-100 text-sky-800">On Pace</span>';
        cardBorder = 'border-emerald-200 bg-emerald-50/20';
      } else if (hasActive) {
        statusPill = '<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-amber-100 text-amber-800">Active Now</span>';
        cardBorder = 'border-amber-300 bg-amber-50/30';
      }

      return `
        <div class="rounded-lg border p-2.5 ${cardBorder}">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[11px] font-extrabold text-slate-900 truncate">${td.title}</span>
            ${statusPill}
          </div>
          <div class="text-[10px] text-slate-500 mt-0.5 truncate">${td.subtitle}</div>
          <div class="mt-2 pt-1.5 border-t border-slate-200/70 flex items-center justify-between text-[10.5px]">
            <span class="text-slate-600">Plan: <strong>${planSum}d</strong></span>
            <span class="${excessSum > 0 ? 'text-rose-700 font-extrabold' : 'text-slate-800 font-bold'}">
              ${actStages.length > 0 ? `Taken: ${actSum}d` : `${doneCount}/${stages.length} done`}
            </span>
          </div>
        </div>
      `;
    }).join('');

    const totalRealityDays = tracked.filter(s => s.stageActualDays != null).reduce((a, s) => a + s.stageActualDays, 0);

    return `
      <div class="bg-white rounded-xl border border-slate-200 p-3.5 mb-3 shadow-2xs space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-extrabold text-slate-900">Plan vs Reality</h3>
          <div class="flex items-center gap-3 text-[10px] font-bold">
            <span class="flex items-center gap-1 text-indigo-700"><span class="w-2.5 h-2.5 rounded bg-indigo-500"></span> Plan</span>
            <span class="flex items-center gap-1 text-emerald-700"><span class="w-2.5 h-2.5 rounded bg-emerald-500"></span> Faster</span>
            <span class="flex items-center gap-1 text-sky-700"><span class="w-2.5 h-2.5 rounded bg-sky-500"></span> On Pace</span>
            <span class="flex items-center gap-1 text-amber-700"><span class="w-2.5 h-2.5 rounded bg-amber-400"></span> Active</span>
            <span class="flex items-center gap-1 text-rose-700"><span class="w-2.5 h-2.5 rounded bg-rose-500"></span> Late/Overdue</span>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center gap-2">
            <span class="w-20 sm:w-28 text-[10px] font-extrabold uppercase text-indigo-700 shrink-0">Promise (${order.totalAllocatedDays}d)</span>
            <div class="flex-1 flex rounded-lg overflow-hidden border border-indigo-200 bg-slate-100">${planSegments}</div>
          </div>
          <div class="flex items-center gap-2">
            <span class="w-20 sm:w-28 text-[10px] font-extrabold uppercase ${order.overdueAddedDays > 0 ? 'text-rose-700' : (order.earlyRemainingDays > 0 ? 'text-emerald-700' : 'text-slate-700')} shrink-0">Total (${order.effectiveTotalDays}d${order.overdueAddedDays > 0 ? ` +${order.overdueAddedDays}d` : (order.earlyRemainingDays > 0 ? ` -${order.earlyRemainingDays}d` : '')})</span>
            <div class="flex-1 flex rounded-lg overflow-hidden border border-slate-200 bg-slate-100">${realitySegments}</div>
          </div>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
          ${teamCardsHtml}
        </div>
      </div>
    `;
  },

  buildFinalScheduleSummaryHtml(order) {
    const base = order.totalAllocatedDays || 0;
    const overdue = order.overdueAddedDays || 0;
    const earlySaved = order.earlyRemainingDays || 0;
    const effTotal = order.effectiveTotalDays != null ? order.effectiveTotalDays : (base + overdue);
    const projNet = order.projectedAfterEarlyDays != null ? order.projectedAfterEarlyDays : Math.max(0, effTotal - earlySaved);

    if (overdue > 0) {
      return `
        <div class="mt-3 rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded bg-rose-600 text-white text-[9.5px] font-extrabold uppercase">Total Days Extended</span>
            <span class="font-bold text-rose-900">Target ${base}d + ${overdue}d Overdue/Excess = <strong class="text-rose-700">${effTotal}d Total</strong></span>
          </div>
          <span class="text-[11px] font-semibold text-rose-700">Projected Delivery: <strong>${order.projectedDeliveryDate}</strong></span>
        </div>
      `;
    }
    if (earlySaved > 0) {
      return `
        <div class="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded bg-emerald-600 text-white text-[9.5px] font-extrabold uppercase">Remaining Days Saved (At End)</span>
            <span class="font-bold text-emerald-900">Early Finish Buffer: <strong>-${earlySaved}d Remaining</strong> (Next stage plans unchanged)</span>
          </div>
          <span class="text-[11px] font-semibold text-emerald-800">Plan: <strong>${base}d</strong> • Net Projected: <strong>${projNet}d</strong></span>
        </div>
      `;
    }
    return `
      <div class="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="font-bold text-slate-700">Final Schedule Summary: Plan ${base}d • Total ${effTotal}d</span>
        <span class="text-[11px] text-slate-500">Target Delivery: <strong>${order.partyDeliveryPlan}</strong></span>
      </div>
    `;
  },

  /**
   * New Default View: Live Courier / Checkpoint Tracking + Visual Delay & Qty Funnel
   */
  buildStageMilestoneLineHtml(stg, compact = false) {
    const ms = Array.isArray(stg.milestones) ? stg.milestones : [];
    if (stg.isNotApplicable || stg.isBypassed || ms.length === 0) return '';

    const nodesHtml = ms.map((m) => {
      const barCls = m.status === 'GREEN'
        ? 'bg-emerald-500'
        : (m.status === 'RED' ? 'bg-rose-500' : 'bg-slate-200');
      const nodeCls = m.status === 'GREEN'
        ? 'bg-emerald-500 text-white border-emerald-600'
        : (m.status === 'RED' ? 'bg-rose-500 text-white border-rose-600' : 'bg-white text-slate-500 border-slate-300');
      const txtCls = m.status === 'GREEN'
        ? 'text-emerald-700 font-extrabold'
        : (m.status === 'RED' ? 'text-rose-700 font-extrabold' : 'text-slate-400 font-semibold');
      const mark = m.status === 'GREEN' ? '✓' : (m.status === 'RED' ? '!' : '');
      const unitLbl = m.unit || stg.dcUnit || ((stg.stageId === 'greige_yarn' || stg.stageId === 'dyed_yarn') ? 'kg' : 'm');
      const tip = `${stg.shortName} @ ${m.pct}% (${m.dayOffset}d • ${m.dueDate}): DC ${m.actualQtyAtPoint.toLocaleString()} / ${m.expectedQty.toLocaleString()} ${unitLbl} (${m.actualPctAtPoint}%) — ${m.status === 'GREEN' ? 'Exact / On Pace' : (m.status === 'RED' ? 'Short / Lagging' : 'Upcoming')}`;

      if (compact) {
        return `
          <div class="flex-1 flex flex-col items-center min-w-0" title="${tip}">
            <div class="w-full flex items-center">
              <div class="h-1.5 flex-1 rounded-l-full ${barCls}"></div>
              <span class="w-4 h-4 rounded-full border text-[8px] font-black flex items-center justify-center shrink-0 ${nodeCls}">${mark || m.pct}</span>
            </div>
            <div class="w-full flex items-center justify-end pr-0.5 text-[8.5px] leading-tight mt-0.5 ${txtCls}">
              <span>${m.pct}% (${m.dayOffset}d)</span>
            </div>
          </div>
        `;
      }

      return `
        <button type="button" onclick="OrderPage.selectMilestone(event, '${stg.stageId}', ${m.pct})" class="flex-1 flex flex-col min-w-0 text-left cursor-pointer group" title="${tip}">
          <div class="flex items-center w-full">
            <div class="h-2 flex-1 rounded-l-full transition-all ${barCls}"></div>
            <span class="px-1.5 py-0.5 rounded-full border text-[9px] sm:text-[9.5px] font-black leading-none shrink-0 shadow-2xs group-hover:scale-105 transition-transform ${nodeCls} ${(this.selectedMilestone && this.selectedMilestone.stageId === stg.stageId && this.selectedMilestone.pct === m.pct) ? 'ring-2 ring-slate-900 ring-offset-1' : ''}">
              ${mark ? `${mark} ` : ''}${m.pct}%
            </span>
          </div>
          <div class="flex items-center justify-between gap-1 text-[9px] mt-1 px-0.5 ${txtCls}">
            <span>${m.dayOffset}d</span>
            <span class="font-mono">${m.actualPctAtPoint}%</span>
          </div>
        </button>
      `;
    }).join('');

    return `<div class="flex items-start gap-0.5 w-full">${nodesHtml}</div>`;
  },

  buildLiveTrackingTabHtml(order, activeStage, isOrderCompleted) {
    const tracked = order.stages.filter(s => !s.isNotApplicable && !s.isBypassed);
    const maxDaysBar = Math.max(
      1,
      ...tracked.map(s => Math.max(s.stagePlanDays || 0, s.stageActualDays || 0, s.overdueDays || 0))
    );

    const checkpointCards = order.stages.map((stg, idx) => {
      const meta = this.getStageVisualMeta(stg);
      const isActive = activeStage && activeStage.stageId === stg.stageId;
      const isFocused = this.focusedStageId === stg.stageId;

      if (stg.isNotApplicable || stg.isBypassed) {
        return `
          <div id="journey-stage-${stg.stageId}" class="relative flex items-center gap-3 pb-2.5 last:pb-0 opacity-65">
            <div class="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-extrabold shrink-0 z-10 ${meta.dotClass}">${meta.dotIcon}</div>
            <div class="flex-1 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-1.5 flex items-center justify-between text-xs">
              <span class="font-semibold text-slate-500">${idx + 1}. ${stg.shortName}</span>
              <span class="text-[10px] font-bold text-slate-400 uppercase">${stg.isBypassed ? 'Skipped' : 'N/A'}</span>
            </div>
          </div>
        `;
      }

      let cardRing = 'border-slate-200 bg-white';
      let deltaTag = '';

      if (stg.actualDateRaw) {
        if (stg.stageExcessDays > 0) {
          cardRing = 'border-rose-200 bg-rose-50/25';
          deltaTag = `<span class="text-[10px] font-extrabold text-rose-600">+${stg.stageExcessDays}d</span>`;
        } else if (stg.stageEarlyDays > 0) {
          cardRing = 'border-emerald-200 bg-emerald-50/25';
          deltaTag = `<span class="text-[10px] font-extrabold text-emerald-600">-${stg.stageEarlyDays}d</span>`;
        } else {
          cardRing = 'border-sky-200 bg-sky-50/20';
          deltaTag = `<span class="text-[10px] font-bold text-sky-600">0d</span>`;
        }
      } else if (isActive) {
        cardRing = stg.status === 'OVERDUE' ? 'border-rose-400 bg-rose-50/40 ring-2 ring-rose-200' : 'border-indigo-400 bg-indigo-50/40 ring-2 ring-indigo-200';
        deltaTag = stg.status === 'OVERDUE'
          ? `<span class="text-[10px] font-extrabold text-rose-600">+${stg.overdueDays}d</span>`
          : `<span class="text-[10px] font-extrabold text-indigo-600">${stg.daysRemaining}d left</span>`;
      } else if (stg.status === 'OVERDUE') {
        cardRing = 'border-rose-200 bg-rose-50/20';
        deltaTag = `<span class="text-[10px] font-extrabold text-rose-600">+${stg.overdueDays}d</span>`;
      }

      if (isFocused) cardRing += ' ring-2 ring-slate-900';

      const actQ = Number(stg.actualQty) || 0;
      const plnQ = stg.planQty != null ? Number(stg.planQty) : null;
      const qtyLine = (plnQ > 0 || actQ > 0)
        ? `<div class="mt-1 text-[10.5px] text-slate-600 flex flex-wrap items-center gap-3">
             <span>Qty: <strong class="text-slate-900">${actQ.toLocaleString()}</strong>${plnQ != null ? ` / ${plnQ.toLocaleString()}` : ''}</span>
             ${stg.hasBalance && stg.balanceQty != null ? `<span>Bal: <strong class="${stg.balanceQty > 0 ? 'text-amber-700' : 'text-emerald-700'}">${Number(stg.balanceQty).toLocaleString()}</strong></span>` : ''}
           </div>`
        : '';

      return `
        <div id="journey-stage-${stg.stageId}" class="relative flex items-start gap-3 pb-2.5 last:pb-0">
          <div class="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-extrabold shrink-0 z-10 ${isActive ? 'bg-indigo-600 text-white ring-4 ring-indigo-100' : meta.dotClass}">
            ${isActive ? '●' : meta.dotIcon}
          </div>
          <div class="flex-1 rounded-xl border px-3 py-2 transition-all ${cardRing}">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-xs font-extrabold text-slate-900">${idx + 1}. ${stg.shortName}</span>
                ${isActive ? '<span class="px-1.5 py-0 rounded bg-indigo-600 text-white text-[9px] font-extrabold uppercase">NOW</span>' : ''}
                ${deltaTag}
              </div>
              <span class="px-2 py-0.5 rounded text-[10px] font-extrabold ${meta.badgeClass}">${stg.status}</span>
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-3 text-[10.5px] text-slate-500">
              <span>Plan: <strong class="text-slate-700">${stg.planDate}</strong> (${stg.stagePlanDays}d)</span>
              <span>Act: <strong class="text-slate-700">${stg.actualDateRaw ? stg.actualDate : '—'}</strong>${stg.stageActualDays != null ? ` (${stg.stageActualDays}d)` : ''}</span>
            </div>
            ${qtyLine}
            ${(stg.milestones && stg.milestones.length > 0) ? `<div class="mt-2 pt-1.5 border-t border-slate-100">${this.buildStageMilestoneLineHtml(stg, true)}</div>` : ''}
          </div>
        </div>
      `;
    }).join('');

    // Right Column: Visual Plan vs Actual Stage Bars + Material Yield Funnel
    const durationBarsHtml = tracked.map(s => {
      const planW = Math.max(4, Math.round(((s.stagePlanDays || 0) / maxDaysBar) * 100));
      const actDays = s.stageActualDays != null ? s.stageActualDays : (s.status === 'OVERDUE' ? (s.stagePlanDays + s.overdueDays) : 0);
      const actW = actDays > 0 ? Math.max(4, Math.round((actDays / maxDaysBar) * 100)) : 0;
      const actBarCls = s.stageExcessDays > 0 || s.status === 'OVERDUE' ? 'bg-rose-500' : (s.stageEarlyDays > 0 ? 'bg-emerald-500' : 'bg-sky-500');
      return `
        <div class="space-y-1">
          <div class="flex items-center justify-between text-[10.5px]">
            <span class="font-bold text-slate-700">${s.shortName}</span>
            <span class="font-mono text-[10px] ${s.stageExcessDays > 0 || s.status === 'OVERDUE' ? 'text-rose-700 font-bold' : 'text-slate-500'}">
              Plan ${s.stagePlanDays}d ${s.stageActualDays != null ? `vs ${s.stageActualDays}d` : (s.status === 'OVERDUE' ? `(+${s.overdueDays}d late)` : '— Pending')}
            </span>
          </div>
          <div class="space-y-1">
            <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div class="h-full bg-indigo-400 rounded-full" style="width:${planW}%"></div>
            </div>
            <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
              ${actW > 0 ? `<div class="h-full ${actBarCls} rounded-full" style="width:${actW}%"></div>` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');

    const ordQty = Number(order.orderQty) || 0;
    const warpStg = order.stages.find(s => s.stageId === 'warp');
    const weavStg = order.stages.find(s => s.stageId === 'weaving');
    const finStg = order.stages.find(s => s.stageId === 'finished_inward');
    const dispStg = order.stages.find(s => s.stageId === 'dispatch');
    const funnelSteps = [
      { label: 'Order Target', val: ordQty, color: 'bg-slate-700' },
      { label: 'Warp Actual', val: Number(warpStg?.actualQty) || 0, color: 'bg-indigo-500' },
      { label: 'Weaving Output', val: Number(weavStg?.actualQty) || 0, color: 'bg-sky-500' },
      { label: 'Finished Inward', val: Number(finStg?.actualQty) || 0, color: 'bg-amber-500' },
      { label: 'Dispatched', val: Number(dispStg?.actualQty) || Number(order.deliveredQty) || 0, color: 'bg-emerald-500' }
    ];
    const maxFunnel = Math.max(1, ...funnelSteps.map(f => f.val));
    const funnelHtml = funnelSteps.map(f => {
      const pctOfOrder = ordQty > 0 ? Math.round((f.val / ordQty) * 100) : 0;
      const barW = f.val > 0 ? Math.max(4, Math.round((f.val / maxFunnel) * 100)) : 0;
      return `
        <div>
          <div class="flex items-center justify-between text-[10.5px] mb-0.5">
            <span class="font-semibold text-slate-700">${f.label}</span>
            <span class="font-mono font-bold text-slate-800">${f.val.toLocaleString()} m <span class="text-slate-400 font-normal">(${pctOfOrder}%)</span></span>
          </div>
          <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
            <div class="h-full ${f.color} rounded-full" style="width:${barW}%"></div>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <!-- Left: Live Courier / Checkpoint Route -->
        <div class="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <div class="flex items-center justify-between mb-3 pb-2 border-b border-slate-100">
            <h4 class="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Stage Route</h4>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isOrderCompleted ? 'bg-emerald-100 text-emerald-800' : 'bg-indigo-100 text-indigo-800'}">
              ${isOrderCompleted ? 'Done' : 'Active'}
            </span>
          </div>
          <div class="relative">
            <div class="absolute left-3.5 top-3 bottom-3 w-0.5 bg-slate-200"></div>
            ${checkpointCards}
          </div>
          ${this.buildFinalScheduleSummaryHtml(order)}
        </div>

        <!-- Right: Stage Duration Visual Bars + Material Flow Funnel -->
        <div class="lg:col-span-5 space-y-4">
          <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
            <div class="flex items-center justify-between mb-2.5 pb-2 border-b border-slate-100">
              <h4 class="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Stage Days</h4>
              <div class="flex items-center gap-2 text-[9.5px] font-bold">
                <span class="text-indigo-600">■ Plan</span>
                <span class="text-rose-600">■ Excess</span>
              </div>
            </div>
            <div class="space-y-2.5">${durationBarsHtml}</div>
          </div>

          <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
            <div class="flex items-center justify-between mb-2.5 pb-2 border-b border-slate-100">
              <h4 class="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Meter Funnel</h4>
              ${order.tolerance > 0 ? `<span class="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">+${order.tolerance}% Tol</span>` : ''}
            </div>
            <div class="space-y-2.5">${funnelHtml}</div>
          </div>
        </div>
      </div>
    `;
  },

  renderOrderJourney(order) {
    const content = document.getElementById('order-journey-page-content');
    if (!content) return;

    const mode = this.viewMode || 'tracking';
    const isOrderCompleted = !!order.deliveryActualDateRaw || ['EARLY', 'ON TIME', 'DELAYED'].includes(order.orderStatus);
    const trackedStages = order.stages.filter(s => !s.isNotApplicable && !s.isBypassed);
    const doneStages = trackedStages.filter(s => !!s.actualDateRaw);
    const bypassedCount = order.stages.filter(s => s.isBypassed).length;

    let lastDoneIdx = -1;
    order.stages.forEach((s, idx) => {
      if (s.actualDateRaw) lastDoneIdx = idx;
    });

    const activeStage = isOrderCompleted
      ? null
      : (order.stages.find((s, idx) => idx > lastDoneIdx && !s.isNotApplicable && !s.isBypassed && !s.actualDateRaw) || null);
    const pctStagesDone = isOrderCompleted
      ? 100
      : (trackedStages.length > 0 ? Math.round((doneStages.length / trackedStages.length) * 100) : 0);

    const delayedStages = trackedStages.filter(s => (s.stageExcessDays || 0) > 0).sort((a, b) => b.stageExcessDays - a.stageExcessDays);
    const worstStage = delayedStages.length > 0 ? delayedStages[0] : null;

    let overallBadge = '';
    if (order.orderStatus === 'EARLY') overallBadge = '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold badge-early">EARLY COMPLETED</span>';
    else if (order.orderStatus === 'ON TIME') overallBadge = '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold badge-ontime">ON TIME</span>';
    else if (order.orderStatus === 'DELAYED') overallBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold badge-delayed">DELAYED (+${order.orderDelayDays}d)</span>`;
    else if (order.orderStatus === 'OVERDUE') overallBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold badge-overdue">OVERDUE (+${order.orderDelayDays}d)</span>`;
    else overallBadge = '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold badge-pending">IN PROGRESS</span>';

    let schedStatusText = 'On Time (0d)';
    let schedStatusColor = 'text-sky-300';
    let schedSubText = '';
    if (order.orderDelayDays > 0) {
      schedStatusText = `+${order.orderDelayDays}d Excess`;
      schedStatusColor = 'text-red-400';
    } else if (order.orderVarianceDays < 0) {
      schedStatusText = `-${Math.abs(order.orderVarianceDays)}d Early`;
      schedStatusColor = 'text-emerald-400';
    } else if (!order.deliveryActualDateRaw) {
      if (order.isAtRisk && order.riskDelayDays > 0) {
        schedStatusText = `At Risk (+${order.riskDelayDays}d lag)`;
        schedStatusColor = 'text-amber-300';
        schedSubText = `Proj: ${order.projectedDeliveryDate}`;
      } else {
        schedStatusText = `On Track (${order.orderDaysRemaining || 0}d left)`;
        schedStatusColor = 'text-emerald-300';
      }
    }

    const ordQty = Number(order.orderQty) || 0;
    const delQty = Number(order.deliveredQty) || 0;
    const remQty = Math.max(0, Number((ordQty - delQty).toFixed(2)));
    const delPct = ordQty > 0 ? Math.min(100, Math.round((delQty / ordQty) * 100)) : 0;

    // Connected Horizontal Pipeline Stepper
    const pipelineStepperHtml = order.stages.map((stg, idx) => {
      const meta = this.getStageVisualMeta(stg);
      const isActive = activeStage && activeStage.stageId === stg.stageId;
      const isFocused = this.focusedStageId === stg.stageId;
      const activeRing = isFocused
        ? 'ring-2 ring-slate-900 ring-offset-1 shadow-md border-slate-900'
        : (isActive ? 'ring-2 ring-indigo-500 ring-offset-1 shadow-sm border-indigo-400 bg-indigo-50/70' : '');

      let shortStat = 'Queued';
      if (stg.isNotApplicable) shortStat = 'N/A';
      else if (stg.isBypassed) shortStat = 'Skipped';
      else if (stg.stageExcessDays > 0) shortStat = `+${stg.stageExcessDays}d`;
      else if (stg.stageEarlyDays > 0) shortStat = `-${stg.stageEarlyDays}d`;
      else if (stg.actualDateRaw) shortStat = '0d';
      else if (isActive) shortStat = `${stg.daysRemaining}d left`;

      return `
        <div onclick="OrderPage.focusStage('${stg.stageId}')" role="button" tabindex="0" class="h-full min-h-[76px] text-left relative rounded-lg border p-2 flex flex-col justify-between transition-all cursor-pointer hover:shadow-xs ${meta.stepBg} ${activeRing}" title="${stg.stageName} (${stg.stagePlanDays}d)">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[9px] font-bold text-slate-400">#${idx + 1}</span>
            <div class="flex items-center gap-1">
              ${!stg.isNotApplicable && !stg.isBypassed ? `<span class="text-[8.5px] font-extrabold text-slate-600">${stg.dcProgressPct || 0}%</span>` : ''}
              <span class="w-4 h-4 rounded-full text-[9px] font-extrabold flex items-center justify-center ${meta.dotClass}">${meta.dotIcon}</span>
            </div>
          </div>
          <div class="text-[10.5px] font-bold leading-tight truncate text-slate-800 w-full mt-0.5">${stg.shortName}</div>
          <div class="flex items-center justify-between text-[9.5px] w-full mt-0.5">
            <span class="text-slate-500 font-medium">${stg.isNotApplicable ? '-' : `${stg.stagePlanDays}d`}</span>
            <span class="font-extrabold ${isActive && !stg.stageIsExcess ? 'text-indigo-700' : (stg.stageExcessDays > 0 ? 'text-red-600' : (stg.stageEarlyDays > 0 ? 'text-emerald-700' : 'text-slate-500'))}">${shortStat}</span>
          </div>
          ${(!stg.isNotApplicable && !stg.isBypassed && stg.milestones && stg.milestones.length === 4) ? `
            <div class="grid grid-cols-4 gap-0.5 w-full mt-1 pt-1 border-t border-slate-200/70">
              ${stg.milestones.map(m => {
                const barC = m.status === 'GREEN' ? 'bg-emerald-500' : (m.status === 'RED' ? 'bg-rose-500' : 'bg-slate-200');
                const txtC = m.status === 'GREEN' ? 'text-emerald-700' : (m.status === 'RED' ? 'text-rose-700' : 'text-slate-400');
                const isSel = this.selectedMilestone && this.selectedMilestone.stageId === stg.stageId && this.selectedMilestone.pct === m.pct;
                const unitLbl = m.unit || stg.dcUnit || 'm';
                const tip = `${stg.shortName} @ ${m.pct}% (${m.dayOffset}d • ${m.dueDate}): ${m.actualQtyAtPoint.toLocaleString()} / ${m.expectedQty.toLocaleString()} ${unitLbl} (${m.actualPctAtPoint}%)`;
                return `
                  <button type="button" onclick="OrderPage.selectMilestone(event, '${stg.stageId}', ${m.pct})" title="${tip}"
                    class="flex flex-col items-center leading-none py-0.5 rounded cursor-pointer hover:bg-white/70 ${isSel ? 'ring-1 ring-slate-900 bg-white' : ''}">
                    <span class="w-full h-1 rounded-full ${barC}"></span>
                    <span class="text-[7.5px] font-extrabold mt-0.5 ${txtC}">${m.pct}</span>
                  </button>
                `;
              }).join('')}
            </div>` : '<div class="mt-1 pt-1 border-t border-slate-200/50 text-[8px] text-slate-400 text-center">—</div>'}
          ${isActive ? `<span class="absolute -top-1.5 right-1 px-1.5 py-0 text-[7.5px] font-extrabold uppercase bg-indigo-600 text-white rounded-full shadow-2xs">Now</span>` : ''}
        </div>
      `;
    }).join('');

    // Selected milestone compact 1-line detail strip (when user taps any 25/50/75/100%)
    let selectedMilestoneStrip = '';
    if (this.selectedMilestone) {
      const selStg = order.stages.find(s => s.stageId === this.selectedMilestone.stageId);
      const selM = selStg && (selStg.milestones || []).find(m => m.pct === this.selectedMilestone.pct);
      if (selStg && selM) {
        const cls = selM.status === 'GREEN'
          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
          : (selM.status === 'RED' ? 'bg-rose-50 border-rose-200 text-rose-900' : 'bg-slate-50 border-slate-200 text-slate-700');
        const unitLbl = selM.unit || selStg.dcUnit || 'm';
        selectedMilestoneStrip = `
          <div class="mt-2 px-2.5 py-1.5 rounded-lg border text-[11px] flex flex-wrap items-center justify-between gap-2 ${cls}">
            <span><strong>${selStg.shortName} @ ${selM.pct}%</strong> (${selM.dayOffset}d • Due ${selM.dueDate})</span>
            <div class="flex items-center gap-2">
              <span class="font-mono font-bold">DC: ${selM.actualQtyAtPoint.toLocaleString()} / ${selM.expectedQty.toLocaleString()} ${unitLbl} (${selM.actualPctAtPoint}%) — ${selM.status === 'GREEN' ? 'Exact / On Pace' : (selM.status === 'RED' ? 'Short / Lagging' : 'Upcoming')}</span>
              <button type="button" onclick="OrderPage.selectMilestone(event, '${selStg.stageId}', ${selM.pct})" class="font-extrabold opacity-70 hover:opacity-100 cursor-pointer">✕</button>
            </div>
          </div>
        `;
      }
    }

    // Active Tab Body
    let tabBodyHtml = '';

    if (mode === 'tracking') {
      tabBodyHtml = this.buildLiveTrackingTabHtml(order, activeStage, isOrderCompleted);
    } else if (mode === 'matrix') {
      const matrixRows = order.stages.map((stg, idx) => {
        const meta = this.getStageVisualMeta(stg);
        const isActive = activeStage && activeStage.stageId === stg.stageId;
        const isFocused = this.focusedStageId === stg.stageId;
        const rowHighlight = isFocused
          ? 'bg-indigo-50/90 ring-2 ring-inset ring-indigo-500'
          : ((stg.isNotApplicable || stg.isBypassed) ? 'bg-slate-50/70 text-slate-400' : (isActive ? 'bg-amber-50/40' : 'hover:bg-slate-50/80'));

        let qtyHtml = '<span class="text-slate-400 text-[11px]">—</span>';
        const actQ = Number(stg.actualQty) || 0;
        const plnQ = stg.planQty !== null && stg.planQty !== undefined ? Number(stg.planQty) : null;
        if (!stg.isNotApplicable && !stg.isBypassed && (plnQ > 0 || actQ > 0)) {
          const pctQ = plnQ > 0 ? Math.min(100, Math.round((actQ / plnQ) * 100)) : 100;
          qtyHtml = `
            <div class="min-w-[125px]">
              <div class="flex items-center justify-between text-[11px] font-mono">
                <span class="font-bold text-slate-800">${actQ.toLocaleString()}</span>
                <span class="text-slate-400 text-[10px]">${plnQ !== null ? `/ ${plnQ.toLocaleString()}` : ''}</span>
              </div>
              ${plnQ > 0 ? `
                <div class="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden mt-1">
                  <div class="h-full ${pctQ >= 100 ? 'bg-emerald-500' : 'bg-indigo-500'} rounded-full" style="width:${pctQ}%"></div>
                </div>` : ''}
            </div>
          `;
        }

        let balHtml = '<span class="text-slate-400">—</span>';
        if (!stg.isNotApplicable && !stg.isBypassed && stg.hasBalance && stg.balanceQty !== null) {
          const nb = Number(stg.balanceQty) || 0;
          balHtml = nb < 0
            ? `<span class="font-mono font-bold text-sky-600">(${Math.abs(nb).toLocaleString()})</span>`
            : `<span class="font-mono font-semibold ${nb === 0 ? 'text-emerald-600' : 'text-slate-700'}">${nb.toLocaleString()}</span>`;
        }

        let varHtml = '<span class="text-slate-400">—</span>';
        if (stg.isNotApplicable) {
          varHtml = `<span class="text-[10px] text-slate-400 italic">Not Required</span>`;
        } else if (stg.isBypassed) {
          varHtml = `<span class="text-[10px] text-slate-400 italic">Direct / Not Logged</span>`;
        } else if (stg.stageExcessDays > 0) {
          varHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 border border-red-200 text-red-700 font-extrabold text-[11px]" title="Took ${stg.stageActualDays}d vs ${stg.stagePlanDays}d stage plan">+${stg.stageExcessDays}d Excess</span>`;
        } else if (stg.stageEarlyDays > 0) {
          varHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 font-extrabold text-[11px]" title="Took ${stg.stageActualDays}d vs ${stg.stagePlanDays}d stage plan">-${stg.stageEarlyDays}d Faster</span>`;
        } else if (stg.actualDateRaw) {
          varHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700 font-bold text-[11px]">0d On Pace</span>`;
        } else if (stg.status === 'OVERDUE') {
          varHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 font-extrabold text-[11px]">+${stg.stageExcessDays}d Overdue</span>`;
        } else if (isActive) {
          varHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-[11px]">${stg.daysRemaining}d left</span>`;
        } else {
          varHtml = `<span class="text-[11px] font-medium text-slate-500" title="Scheduled ${stg.stagePlanDays} days after ${stg.prevStageName}">+${stg.stagePlanDays}d gap <span class="text-[9.5px] text-slate-400">(${stg.prevStageName})</span></span>`;
        }

        return `
          <tr id="journey-stage-${stg.stageId}" class="border-b border-slate-100 transition-colors ${rowHighlight}">
            <td class="px-3 py-2.5">
              <div class="flex items-center gap-2">
                <span class="w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${meta.dotClass}">${meta.dotIcon}</span>
                <div class="font-bold text-xs ${stg.isNotApplicable ? 'text-slate-400' : 'text-slate-900'} flex items-center gap-1.5">
                  <span>${idx + 1}. ${stg.stageName}</span>
                  ${isActive ? `<span class="px-1.5 py-0 rounded text-[9px] font-extrabold bg-indigo-600 text-white uppercase">Current</span>` : ''}
                </div>
              </div>
            </td>
            <td class="px-3 py-2.5 whitespace-nowrap">
              ${stg.isNotApplicable
                ? '<span class="text-slate-400 text-[11px]">—</span>'
                : `<div class="font-semibold text-xs text-slate-800">${stg.planDate}</div>
                   <div class="text-[10px] text-indigo-600 font-bold" title="Distance from ${stg.prevStageName}">Stage Plan: ${stg.stagePlanDays}d</div>`}
            </td>
            <td class="px-3 py-2.5 whitespace-nowrap">
              ${(stg.isNotApplicable || stg.isBypassed)
                ? `<span class="text-slate-400 text-[11px]">${stg.isBypassed ? 'Bypassed' : '—'}</span>`
                : `<div class="font-bold text-xs ${stg.stageIsExcess ? 'text-red-600' : (stg.actualDateRaw ? 'text-slate-900' : 'text-slate-400')}">${stg.actualDateRaw ? stg.actualDate : (stg.status === 'OVERDUE' ? 'Not Done' : 'Pending')}</div>
                   ${stg.stageActualDays != null ? `<div class="text-[10px] font-extrabold ${stg.stageIsExcess ? 'text-red-600' : 'text-emerald-700'}">${stg.stageActualDays}d taken ${stg.stageExcessDays > 0 ? `(${stg.stagePlanDays}d + ${stg.stageExcessDays}d)` : ''}</div>` : ''}`}
            </td>
            <td class="px-3 py-2.5 whitespace-nowrap">${varHtml}</td>
            <td class="px-3 py-2.5">${qtyHtml}</td>
            <td class="px-3 py-2.5 text-right whitespace-nowrap text-xs">${balHtml}</td>
            <td class="px-3 py-2.5 text-center whitespace-nowrap">
              <span class="px-2 py-0.5 rounded text-[10px] font-extrabold ${meta.badgeClass}">${stg.status}</span>
            </td>
          </tr>
        `;
      }).join('');

      tabBodyHtml = `
        <div class="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div class="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs font-bold text-slate-800">All 8 Production & Delivery Stages (Plan vs Actual Breakdown)</span>
            <span class="text-[11px] text-slate-500">PO Date: <strong>${order.poDate}</strong> • Plan: <strong>${order.totalAllocatedDays || 0}d</strong> • Total Days: <strong class="${order.overdueAddedDays > 0 ? 'text-rose-600' : (order.earlyRemainingDays > 0 ? 'text-emerald-700' : 'text-slate-900')}">${order.effectiveTotalDays || order.totalAllocatedDays || 0}d${order.overdueAddedDays > 0 ? ` (+${order.overdueAddedDays}d overdue)` : (order.earlyRemainingDays > 0 ? ` (-${order.earlyRemainingDays}d saved)` : '')}</strong></span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs erp-table">
              <thead>
                <tr class="border-b border-slate-200">
                  <th class="px-3 py-2">Stage</th>
                  <th class="px-3 py-2">Plan (Date / Days)</th>
                  <th class="px-3 py-2">Actual (Date / Taken)</th>
                  <th class="px-3 py-2">Schedule Variance</th>
                  <th class="px-3 py-2">Qty (Actual / Plan)</th>
                  <th class="px-3 py-2 text-right">Balance</th>
                  <th class="px-3 py-2 text-center">Status</th>
                </tr>
              </thead>
              <tbody>${matrixRows}</tbody>
              <tfoot>
                <tr class="${order.overdueAddedDays > 0 ? 'bg-rose-50/80 border-t-2 border-rose-200' : (order.earlyRemainingDays > 0 ? 'bg-emerald-50/80 border-t-2 border-emerald-200' : 'bg-slate-50 border-t border-slate-200')}">
                  <td class="px-3 py-2.5 font-extrabold text-xs ${order.overdueAddedDays > 0 ? 'text-rose-900' : (order.earlyRemainingDays > 0 ? 'text-emerald-900' : 'text-slate-800')}">
                    ${order.earlyRemainingDays > 0 ? 'Final Remaining Days Saved (Early)' : (order.overdueAddedDays > 0 ? 'Total Days With Overdue' : 'Total Order Duration')}
                  </td>
                  <td class="px-3 py-2.5 font-bold text-xs text-slate-700 whitespace-nowrap">
                    ${order.partyDeliveryPlan} <span class="text-[10px] text-slate-500">(${order.totalAllocatedDays || 0}d Plan)</span>
                  </td>
                  <td class="px-3 py-2.5 font-extrabold text-xs whitespace-nowrap ${order.overdueAddedDays > 0 ? 'text-rose-700' : (order.earlyRemainingDays > 0 ? 'text-emerald-700' : 'text-slate-800')}">
                    ${order.effectiveTotalDays || order.totalAllocatedDays || 0}d Total
                    ${order.earlyRemainingDays > 0 ? `<div class="text-[10px] font-bold text-emerald-700">Net: ${order.projectedAfterEarlyDays}d (after -${order.earlyRemainingDays}d)</div>` : ''}
                  </td>
                  <td class="px-3 py-2.5 whitespace-nowrap">
                    ${order.overdueAddedDays > 0
                      ? `<span class="inline-flex items-center px-2 py-0.5 rounded bg-rose-100 border border-rose-300 text-rose-800 font-extrabold text-[11px]">+${order.overdueAddedDays}d Added (${order.totalAllocatedDays}d → ${order.effectiveTotalDays}d)</span>`
                      : (order.earlyRemainingDays > 0
                        ? `<span class="inline-flex items-center px-2 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-emerald-800 font-extrabold text-[11px]">-${order.earlyRemainingDays}d Remaining Saved</span>`
                        : `<span class="inline-flex items-center px-2 py-0.5 rounded bg-sky-100 border border-sky-200 text-sky-800 font-bold text-[11px]">0d On Plan</span>`)}
                  </td>
                  <td colspan="3" class="px-3 py-2.5 text-right text-[11px] text-slate-600">
                    ${order.earlyRemainingDays > 0
                      ? 'Saved early days shown at end — next stage plan dates unchanged'
                      : (order.overdueAddedDays > 0
                        ? `Overdue/excess days added to total • Proj: <strong>${order.projectedDeliveryDate}</strong>`
                        : `Target Delivery: <strong>${order.partyDeliveryPlan}</strong>`)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      `;
    } else if (mode === 'gantt') {
      const maxScaleDays = Math.max(
        order.effectiveTotalDays || order.totalAllocatedDays || 10,
        ...order.stages.map(s => Math.max(s.planEndDay || 0, s.stageActualEndDay || 0)),
        10
      );

      const ganttRows = order.stages.map(stg => {
        const meta = this.getStageVisualMeta(stg);
        if (stg.isNotApplicable || stg.isBypassed) {
          return `
            <div id="journey-stage-${stg.stageId}" class="grid grid-cols-12 items-center gap-2 sm:gap-3 py-2 border-b border-slate-100 opacity-60">
              <div class="col-span-5 sm:col-span-3 text-xs font-semibold text-slate-500 truncate">${stg.shortName}</div>
              <div class="col-span-4 sm:col-span-7 text-[10.5px] sm:text-[11px] text-slate-400 italic truncate">${stg.isBypassed ? 'Bypassed (Later stage / Dispatch completed)' : `Not applicable for ${order.fabricType || 'this fabric'}`}</div>
              <div class="col-span-3 sm:col-span-2 text-right"><span class="px-2 py-0.5 rounded text-[10px] font-bold badge-na">${stg.status}</span></div>
            </div>
          `;
        }

        const planLeftPct = Math.min(96, Math.round(((stg.planStartDay || 0) / maxScaleDays) * 100));
        const planWidthPct = Math.max(3, Math.min(100 - planLeftPct, Math.round(((stg.stagePlanDays || 0) / maxScaleDays) * 100)));
        const actLeftPct = stg.stageActualDays != null ? Math.min(96, Math.round(((stg.stageActualStartDay || 0) / maxScaleDays) * 100)) : 0;
        const actWidthPct = stg.stageActualDays != null
          ? Math.max(3, Math.min(100 - actLeftPct, Math.round(((stg.stageActualDays || 0) / maxScaleDays) * 100)))
          : 0;

        return `
          <div id="journey-stage-${stg.stageId}" class="grid grid-cols-12 items-center gap-2 sm:gap-3 py-2.5 sm:py-2 border-b border-slate-100 transition-colors ${this.focusedStageId === stg.stageId ? 'bg-indigo-50/90 ring-2 ring-indigo-500 rounded px-2' : 'hover:bg-slate-50/60'}">
            <div class="col-span-12 sm:col-span-3 flex sm:block items-center justify-between gap-2">
              <div class="text-xs font-bold text-slate-800 truncate">${stg.shortName}</div>
              <div class="text-[10px] text-slate-400">Plan: ${stg.planDate} (${stg.stagePlanDays}d step)</div>
            </div>
            <div class="col-span-9 sm:col-span-7 space-y-1">
              <div class="flex items-center gap-2">
                <div class="w-full bg-slate-100 rounded-full h-2 overflow-hidden relative">
                  <div class="bg-indigo-400 h-full rounded-full" style="margin-left: ${planLeftPct}%; width: ${planWidthPct}%"></div>
                </div>
                <span class="text-[10px] font-bold text-indigo-700 w-9 text-right shrink-0">${stg.stagePlanDays}d</span>
              </div>
              <div class="flex items-center gap-2">
                <div class="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden relative">
                  ${stg.stageActualDays != null
                    ? `<div class="${stg.stageIsExcess ? 'bg-red-500' : 'bg-emerald-500'} h-full rounded-full transition-all" style="margin-left: ${actLeftPct}%; width: ${actWidthPct}%"></div>`
                    : `<div class="h-full"></div>`}
                </div>
                <span class="text-[10px] font-extrabold ${stg.stageActualDays != null ? (stg.stageIsExcess ? 'text-red-600' : 'text-emerald-700') : 'text-slate-400'} w-9 text-right shrink-0">
                  ${stg.stageActualDays != null ? `${stg.stageActualDays}d` : '-'}
                </span>
              </div>
            </div>
            <div class="col-span-3 sm:col-span-2 text-right">
              <span class="px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${stg.stageExcessDays > 0 ? 'badge-delayed' : (stg.stageEarlyDays > 0 ? 'badge-early' : meta.badgeClass)}">
                ${stg.stageExcessDays > 0 ? `+${stg.stageExcessDays}d` : (stg.stageEarlyDays > 0 ? `-${stg.stageEarlyDays}d` : stg.status)}
              </span>
            </div>
          </div>
        `;
      }).join('');

      tabBodyHtml = `
        <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-3 pb-2 border-b border-slate-100">
            <div>
              <h4 class="text-xs font-bold text-slate-900 uppercase tracking-wider">Schedule Gantt Waterfall (Stage-by-Stage Timeline)</h4>
              <p class="text-[11px] text-slate-500">Top bar = Planned Stage Window • Bottom bar = Actual Days Taken</p>
            </div>
            <div class="flex items-center gap-3 text-[10px] font-bold">
              <span class="flex items-center gap-1 text-indigo-700"><span class="w-2.5 h-2 bg-indigo-400 rounded inline-block"></span> Plan</span>
              <span class="flex items-center gap-1 text-emerald-700"><span class="w-2.5 h-2 bg-emerald-500 rounded inline-block"></span> On Pace / Faster</span>
              <span class="flex items-center gap-1 text-red-600"><span class="w-2.5 h-2 bg-red-500 rounded inline-block"></span> Excess / Delay</span>
            </div>
          </div>
          ${ganttRows}
        </div>
      `;
    } else {
      const erpColumnsHtml = order.stages.map(stg => {
        const meta = this.getStageVisualMeta(stg);
        if (stg.isNotApplicable || stg.isBypassed) {
          return `
            <div id="journey-stage-${stg.stageId}" class="border border-slate-200 rounded-lg bg-slate-50/70 flex flex-col justify-between text-center overflow-hidden opacity-75">
              <div class="bg-slate-200/70 py-1.5 px-1 border-b border-slate-200 text-[10px] font-extrabold text-slate-600 uppercase truncate" title="${stg.stageName}">${stg.shortName}</div>
              <div class="p-3 flex-1 flex flex-col items-center justify-center text-[10px] text-slate-400">
                <span class="font-bold text-slate-500">${stg.status}</span>
                <span class="text-[9px] mt-0.5 leading-tight">${stg.isBypassed ? 'Bypassed' : 'Not Req.'}</span>
              </div>
              <div class="py-1 px-1 text-[9px] font-bold uppercase border-t border-slate-200 bg-slate-100 text-slate-500">${stg.status}</div>
            </div>
          `;
        }

        const planQtyText = stg.hasBalance ? (stg.planQty !== null ? (Number(stg.planQty) || 0).toFixed(1) : '0.0') : '';
        const actQtyText = stg.hasBalance ? (stg.actualDateRaw ? (Number(stg.actualQty) || 0).toFixed(1) : '0.0') : (stg.actualDateRaw ? (Number(stg.actualQty) || 0).toFixed(1) : '');
        let balText = '';
        if (stg.hasBalance && stg.balanceQty !== null) {
          const nb = Number(stg.balanceQty) || 0;
          balText = nb < 0 ? `(${Math.abs(nb).toFixed(1)})` : nb.toFixed(1);
        }

        return `
          <div id="journey-stage-${stg.stageId}" class="border ${this.focusedStageId === stg.stageId ? 'border-indigo-600 ring-2 ring-indigo-500' : 'border-slate-300'} rounded-lg bg-white flex flex-col justify-between text-center overflow-hidden">
            <div class="bg-slate-200/90 py-1.5 px-1 border-b border-slate-300 text-[10px] font-black text-slate-800 uppercase truncate" title="${stg.stageName}">${stg.shortName}</div>
            <div class="grid grid-cols-2 bg-slate-100 border-b border-slate-200 text-[8.5px] font-bold text-slate-600">
              <div class="py-0.5 border-r border-slate-200">PLAN</div>
              <div class="py-0.5">ACTUAL</div>
            </div>
            <div class="grid grid-cols-2 border-b border-slate-200 py-1 bg-white items-center">
              <div class="border-r border-slate-200 px-0.5" title="Stage distance after ${stg.prevStageName}">
                <span class="text-[7.5px] uppercase text-slate-400 block">Plan</span>
                <span class="font-black text-xs text-slate-900">${stg.stagePlanDays}d</span>
              </div>
              <div class="px-0.5">
                <span class="text-[7.5px] uppercase text-slate-400 block">Actual</span>
                ${stg.stageActualDays != null
                  ? `<span class="text-xs font-black ${stg.stageIsExcess ? 'text-red-600' : (stg.stageEarlyDays > 0 ? 'text-emerald-700' : 'text-slate-900')}">${stg.stageActualDays}d</span>
                     ${stg.stageExcessDays > 0 ? `<span class="text-[8px] font-extrabold text-red-600 block">(+${stg.stageExcessDays}d)</span>` : ''}`
                  : `<span class="text-xs text-slate-400">-</span>`}
              </div>
            </div>
            <div class="grid grid-cols-2 border-b border-slate-200 py-1 text-[9px] items-center bg-slate-50/60">
              <div class="border-r border-slate-200 px-0.5 font-semibold text-slate-700">${stg.planDate}</div>
              <div class="px-0.5 font-bold ${stg.isExcess ? 'text-red-600' : 'text-slate-600'}">${stg.actualDateRaw ? stg.actualDate : '-'}</div>
            </div>
            <div class="grid grid-cols-2 border-b border-slate-200 py-1 text-[9.5px] items-center bg-white min-h-[24px]">
              <div class="border-r border-slate-200 text-slate-600 truncate px-0.5">${planQtyText}</div>
              <div class="font-bold text-slate-900 truncate px-0.5">${actQtyText}</div>
            </div>
            <div class="grid grid-cols-2 py-1 text-[9.5px] items-center bg-slate-50 min-h-[24px]">
              <div class="border-r border-slate-200 text-slate-500">${stg.hasBalance ? 'Bal' : ''}</div>
              <div class="font-bold text-slate-800 truncate px-0.5">${balText}</div>
            </div>
            <div class="py-1 px-1 text-[8.5px] font-extrabold uppercase border-t border-slate-200 ${meta.badgeClass}">${stg.status}</div>
          </div>
        `;
      }).join('');

      tabBodyHtml = `
        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div class="flex items-center justify-between mb-2">
            <span class="text-xs font-bold text-slate-800">ERP 8-Column Sheet (All 8 Stages Visible)</span>
            <span class="text-[11px] text-slate-500">Starting Plan Date: <strong>${order.poDate}</strong></span>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5">
            ${erpColumnsHtml}
          </div>
          ${this.buildFinalScheduleSummaryHtml(order)}
        </div>
      `;
    }

    const sp = order.specs || {};
    const relOrders = order.relatedOrders || [];

    const specsDrawerHtml = this.showSpecs ? `
      <div class="mt-2.5 pt-2.5 border-t border-indigo-800/60 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-[11px] bg-indigo-950/50 rounded-lg p-2.5">
        <div><span class="text-slate-400 block text-[9.5px] uppercase font-bold">Buyer PO #</span><span class="font-semibold text-white">${sp.buyerPoNo || '-'}</span></div>
        <div><span class="text-slate-400 block text-[9.5px] uppercase font-bold">Buyer PO Date</span><span class="font-semibold text-white">${sp.buyerPoDate || '-'}</span></div>
        <div><span class="text-slate-400 block text-[9.5px] uppercase font-bold">Country</span><span class="font-semibold text-white">${sp.country || '-'}</span></div>
        <div><span class="text-slate-400 block text-[9.5px] uppercase font-bold">Packing Type</span><span class="font-semibold text-white">${sp.packingType || '-'}</span></div>
        <div><span class="text-slate-400 block text-[9.5px] uppercase font-bold">GSM / Width</span><span class="font-semibold text-white">${sp.gsm ? `${sp.gsm} GSM` : '-'} ${sp.fabricWidth ? `/ ${sp.fabricWidth}"` : ''}</span></div>
        <div><span class="text-slate-400 block text-[9.5px] uppercase font-bold">Follow-up</span><span class="font-semibold text-white truncate block" title="${sp.followup || ''}">${sp.followup || '-'}</span></div>
        ${(sp.specialInstructions || sp.prodInstructions || sp.deliveryInstructions) ? `
          <div class="col-span-2 sm:col-span-4 lg:col-span-6 text-[11px] text-amber-200 border-t border-indigo-800/50 pt-1.5">
            <span class="text-slate-400 uppercase text-[9.5px] font-bold mr-1.5">Instructions:</span>
            ${[sp.prodInstructions, sp.specialInstructions, sp.deliveryInstructions].filter(Boolean).join(' • ')}
          </div>` : ''}
      </div>
    ` : '';

    const relatedDrawerHtml = (this.showRelated && relOrders.length > 0) ? `
      <div class="mt-2.5 pt-2.5 border-t border-indigo-800/60 bg-indigo-950/60 rounded-lg p-2.5">
        <div class="flex items-center justify-between mb-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-200">
          <span>Recent Orders for ${order.partyName} (Click to switch)</span>
          <button type="button" onclick="OrderPage.toggleRelated()" class="text-slate-300 hover:text-white cursor-pointer">Close ✕</button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5 max-h-40 overflow-y-auto">
          ${relOrders.map(rel => `
            <button type="button" onclick="OrderPage.loadOrder('${rel.designNo || rel.orderNo}', true)" class="text-left px-2.5 py-1.5 rounded bg-white/10 hover:bg-white/20 transition-colors cursor-pointer flex items-center justify-between gap-2 text-[10.5px]">
              <div class="min-w-0">
                <div class="font-bold text-white truncate">#${rel.orderNo} • ${rel.designNo}</div>
                <div class="text-[9.5px] text-indigo-200 truncate">${rel.fabricType || '-'} • ${rel.orderQty.toLocaleString()} m</div>
              </div>
              <span class="px-1.5 py-0.5 rounded text-[8.5px] font-bold shrink-0 ${
                rel.status === 'EARLY' ? 'bg-emerald-500/25 text-emerald-200' :
                (rel.status === 'DELAYED' || rel.status === 'OVERDUE' ? 'bg-red-500/30 text-red-200' : 'bg-amber-500/25 text-amber-200')
              }">${rel.status}</span>
            </button>
          `).join('')}
        </div>
      </div>
    ` : '';

    const storyBannerHtml = this.buildStoryAndRecoveryHtml(order, {
      isOrderCompleted,
      activeStage,
      worstStage,
      pctStagesDone,
      remQty,
      ordQty,
      delQty
    });

    const splitAndTeamsHtml = this.buildPromiseVsRealityAndTeamsHtml(order, activeStage);

    const stageRingSvg = this.buildRingSvg(pctStagesDone, pctStagesDone >= 100 ? '#10b981' : '#4f46e5', `${pctStagesDone}%`);
    const dispatchRingSvg = this.buildRingSvg(delPct, delPct >= 100 ? '#10b981' : '#0284c7', `${delPct}%`);

    const sharedTags = (typeof SharedFilters !== 'undefined') ? SharedFilters.activeTags(SharedFilters.load()) : [];
    const staticFilterBarHtml = sharedTags.length > 0
      ? `<div class="no-print lg:sticky lg:top-[50px] lg:z-20 mb-2.5 bg-white/95 backdrop-blur border border-slate-200 rounded-xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] shadow-2xs">
           <div class="flex flex-wrap items-center gap-1.5">
             <span class="text-[10px] font-extrabold text-slate-400 uppercase">Filters:</span>
             ${sharedTags.map(t => `<span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">${t}</span>`).join('')}
           </div>
           <button type="button" onclick="OrderPage.goBack()" class="text-indigo-700 font-bold hover:underline cursor-pointer shrink-0">Edit</button>
         </div>`
      : '';

    content.innerHTML = `
      ${staticFilterBarHtml}
      <!-- 1. Executive Order Header Card -->
      <div class="bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-xl p-4 sm:p-5 mb-3 shadow-md">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-lg sm:text-xl font-extrabold tracking-tight">ORDER #${order.orderNo}</span>
              <span class="font-mono text-xs sm:text-sm px-2.5 py-0.5 rounded bg-indigo-800 text-indigo-100 border border-indigo-700 font-semibold">${order.designNo}</span>
              ${overallBadge}
              ${!isOrderCompleted && order.isAtRisk ? `<span class="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/40">Risk +${order.riskDelayDays}d</span>` : ''}
            </div>
            <div class="flex flex-wrap items-center gap-2 text-indigo-200 text-xs mt-1.5">
              <span>Party: <strong class="text-white">${order.partyName}</strong></span>
              ${relOrders.length > 0 ? `
                <button type="button" onclick="OrderPage.toggleRelated()" class="no-print px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-indigo-100 text-[10.5px] font-semibold transition-colors cursor-pointer">
                  Other Orders (${relOrders.length}) ${this.showRelated ? '▴' : '▾'}
                </button>` : ''}
              <button type="button" onclick="OrderPage.toggleSpecs()" class="no-print px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-indigo-100 text-[10.5px] font-semibold transition-colors cursor-pointer">
                Order Specs ${this.showSpecs ? '▴' : '▾'}
              </button>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:flex items-center gap-2.5 text-xs shrink-0">
            <div class="bg-white/10 px-3 py-1.5 rounded-lg backdrop-blur">
              <span class="text-slate-300 block text-[10px]">PO Date</span>
              <span class="font-bold text-white">${order.poDate}</span>
            </div>
            <div class="bg-white/10 px-3 py-1.5 rounded-lg backdrop-blur">
              <span class="text-slate-300 block text-[10px]">Target Delivery</span>
              <span class="font-bold text-white">${order.partyDeliveryPlan}</span>
              ${order.poTargetDays != null ? `<span class="text-[9px] text-indigo-200 block font-medium leading-none mt-0.5">${order.poTargetDays}d PO Target</span>` : ''}
            </div>
            <div class="bg-white/10 px-3 py-1.5 rounded-lg backdrop-blur ${order.overdueAddedDays > 0 ? 'border border-red-400/60' : (order.earlyRemainingDays > 0 ? 'border border-emerald-400/60' : '')}">
              <span class="text-slate-300 block text-[10px]">Actual Plan Days</span>
              <span class="font-bold ${order.overdueAddedDays > 0 ? 'text-red-300' : (order.earlyRemainingDays > 0 ? 'text-emerald-300' : 'text-white')}">${order.actualPlanDays > 0 ? `${order.actualPlanDays + order.overdueAddedDays}d` : `${order.effectiveTotalDays}d`}</span>
              ${order.actualPlanDays > 0
                ? (order.overdueAddedDays > 0
                  ? `<span class="text-[9px] text-red-200 block font-medium leading-none mt-0.5">${order.actualPlanDays}d + ${order.overdueAddedDays}d overdue</span>`
                  : (order.earlyRemainingDays > 0 ? `<span class="text-[9px] text-emerald-200 block font-medium leading-none mt-0.5">-${order.earlyRemainingDays}d saved (${Math.max(0, order.actualPlanDays - order.earlyRemainingDays)}d)</span>` : ''))
                : (order.overdueAddedDays > 0 ? `<span class="text-[9px] text-red-200 block font-medium leading-none mt-0.5">${order.totalAllocatedDays}d + ${order.overdueAddedDays}d overdue</span>` : '')}
            </div>
            <div class="bg-white/10 px-3 py-1.5 rounded-lg backdrop-blur">
              <span class="text-slate-300 block text-[10px]">Order Qty</span>
              <span class="font-bold text-emerald-400">${ordQty.toLocaleString()} m</span>
              ${order.tolerance > 0 ? `<span class="text-[9px] text-indigo-200 block font-medium leading-none mt-0.5" title="Tolerance +${order.tolerance}% = ${(Number(order.qtyWithTolerance) || 0).toLocaleString()} m">(+${order.tolerance}% tol)</span>` : ''}
            </div>
            <div class="bg-white/10 px-3 py-1.5 rounded-lg backdrop-blur ${order.orderDelayDays > 0 ? 'border border-red-500/60' : (order.isAtRisk ? 'border border-amber-400/60' : '')}">
              <span class="text-slate-300 block text-[10px]">Schedule Status</span>
              <span class="font-bold ${schedStatusColor}">${schedStatusText}</span>
              ${schedSubText ? `<span class="text-[9px] text-amber-200 block font-medium leading-none mt-0.5">${schedSubText}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-3 mt-3 pt-3 border-t border-indigo-800/60 text-xs">
          <div class="col-span-2 sm:col-span-3 lg:col-span-4 min-w-0">
            <span class="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Quality</span>
            <span class="font-semibold block text-white break-words">${order.quality || '-'}</span>
          </div>
          <div class="col-span-1 sm:col-span-3 lg:col-span-2 min-w-0">
            <span class="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Pattern / Style</span>
            <span class="font-semibold block text-white break-words">${order.pattern || order.partyStyle || '-'}</span>
          </div>
          <div class="col-span-1 sm:col-span-2 lg:col-span-2 min-w-0">
            <span class="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Fabric Type</span>
            <span class="font-semibold block text-white truncate">${order.fabricType || '-'}</span>
          </div>
          <div class="col-span-1 sm:col-span-2 lg:col-span-2 min-w-0">
            <span class="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Order Taken By</span>
            <span class="font-bold block text-amber-300 truncate">${order.orderTakenBy || 'Unassigned'}</span>
          </div>
          <div class="col-span-1 sm:col-span-2 lg:col-span-2 min-w-0">
            <span class="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Merchandiser</span>
            <span class="font-semibold block text-white truncate">${order.merchandiser || 'Unassigned'}</span>
          </div>
        </div>

        ${specsDrawerHtml}
        ${relatedDrawerHtml}
      </div>

      <!-- 2. 4-Box Visual Spotlight with Radial Ring Gauges -->
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 mb-3">
        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs flex items-center gap-3">
          ${stageRingSvg}
          <div class="min-w-0">
            <span class="text-[10px] uppercase font-bold text-slate-400 block">Journey Progress</span>
            <span class="text-xs font-extrabold text-slate-900 block mt-0.5">${doneStages.length} of ${trackedStages.length} Stages Done</span>
            <span class="text-[11px] text-slate-500">${bypassedCount > 0 ? `${bypassedCount} skipped • ` : ''}Total: <strong class="${order.overdueAddedDays > 0 ? 'text-rose-600' : (order.earlyRemainingDays > 0 ? 'text-emerald-700' : 'text-slate-700')}">${order.effectiveTotalDays}d</strong>${order.overdueAddedDays > 0 ? ` (${order.totalAllocatedDays}d + ${order.overdueAddedDays}d)` : (order.earlyRemainingDays > 0 ? ` (-${order.earlyRemainingDays}d saved)` : '')}</span>
          </div>
        </div>

        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs flex items-center justify-between gap-2">
          <div class="min-w-0">
            <span class="text-[10px] uppercase font-bold text-slate-400 block">Current Stage</span>
            <span class="text-xs font-extrabold text-slate-900 truncate block mt-0.5">${activeStage ? activeStage.shortName : 'All Stages Completed'}</span>
            <span class="text-[11px] ${activeStage && activeStage.isExcess ? 'text-red-600 font-bold' : 'text-slate-500'}">
              ${activeStage ? (activeStage.isExcess ? `Overdue by +${activeStage.excessDays}d` : `Target: ${activeStage.planDate}`) : `Dispatched ${order.deliveryActualDate}`}
            </span>
          </div>
          <span class="w-3 h-3 rounded-full shrink-0 ${activeStage ? (activeStage.isExcess ? 'bg-red-500' : 'bg-indigo-500') : 'bg-emerald-500'}"></span>
        </div>

        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs flex items-center justify-between gap-2">
          <div class="min-w-0">
            <span class="text-[10px] uppercase font-bold text-slate-400 block">Biggest Bottleneck</span>
            <span class="text-xs font-extrabold ${worstStage ? 'text-red-700' : 'text-emerald-700'} truncate block mt-0.5">
              ${worstStage ? worstStage.shortName : 'Zero Stage Delays'}
            </span>
            <span class="text-[11px] ${worstStage ? 'text-red-600 font-bold' : 'text-slate-500'}">
              ${worstStage ? `+${worstStage.stageExcessDays}d Excess (${worstStage.stageActualDays}d vs ${worstStage.stagePlanDays}d)` : 'All completed stages on pace'}
            </span>
          </div>
          <span class="w-3 h-3 rounded-full shrink-0 ${worstStage ? 'bg-red-500' : 'bg-emerald-500'}"></span>
        </div>

        <div class="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs flex items-center gap-3">
          ${dispatchRingSvg}
          <div class="min-w-0">
            <span class="text-[10px] uppercase font-bold text-slate-400 block">Dispatch Progress</span>
            <span class="text-xs font-extrabold text-slate-900 block mt-0.5">${delQty.toLocaleString()} / ${ordQty.toLocaleString()} m</span>
            <span class="text-[11px] font-semibold text-slate-500">Balance: ${remQty.toLocaleString()} m</span>
          </div>
        </div>
      </div>

      <!-- 3. Summary Cards -->
      ${storyBannerHtml}

      <!-- 4. Plan vs Reality & Teams -->
      ${splitAndTeamsHtml}

      <!-- 5. Compact 8-Stage Horizontal Strip (with 25/50/75/100% DC Pace Line) -->
      <div class="bg-white rounded-xl border border-slate-200 p-2.5 sm:p-3 mb-3 shadow-2xs">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div class="flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-indigo-600"></span>
            <span class="text-xs font-bold text-slate-800">8 Stages • 25 / 50 / 75 / 100%</span>
          </div>
          <div class="flex flex-wrap items-center gap-2.5 text-[10px] font-bold">
            <span class="flex items-center gap-1 text-emerald-700"><span class="w-2 h-2 rounded-full bg-emerald-500 inline-block"></span>DC OK</span>
            <span class="flex items-center gap-1 text-rose-700"><span class="w-2 h-2 rounded-full bg-rose-500 inline-block"></span>Lagging</span>
            <span class="text-slate-500">${doneStages.length}/${trackedStages.length} Done</span>
          </div>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          ${pipelineStepperHtml}
        </div>
        ${selectedMilestoneStrip}
      </div>

      <!-- 6. View Switcher Tabs -->
      <div class="no-print flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div class="w-full sm:w-auto grid grid-cols-2 sm:inline-flex bg-slate-200/70 p-1 rounded-xl gap-1">
          <button type="button" onclick="OrderPage.switchTab('tracking')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${mode === 'tracking' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}">
            Live Tracking & Charts
          </button>
          <button type="button" onclick="OrderPage.switchTab('matrix')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${mode === 'matrix' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}">
            Stage Matrix Table
          </button>
          <button type="button" onclick="OrderPage.switchTab('gantt')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${mode === 'gantt' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}">
            Gantt Waterfall
          </button>
          <button type="button" onclick="OrderPage.switchTab('erp')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${mode === 'erp' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}">
            ERP 8-Col Sheet
          </button>
        </div>
        ${this.focusedStageId ? `
          <button type="button" onclick="OrderPage.focusStage('${this.focusedStageId}')" class="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer">
            Clear stage highlight ✕
          </button>` : ''}
      </div>

      <!-- 7. Active Tab Content -->
      ${tabBodyHtml}
    `;
  }
};

document.addEventListener('DOMContentLoaded', () => {
  OrderPage.init();
});
