const SharedFilters = {
  detectPageScope(explicitScope) {
    if (explicitScope) return explicitScope;
    if (typeof window === 'undefined' || !window.location) return 'dashboard';
    const path = String(window.location.pathname || '/').toLowerCase();
    if (path.includes('stock')) return 'stock';
    if (path.includes('dyeing') || path.includes('dying')) return 'dyeing';
    if (path.includes('finished') || path.includes('cloth-pur-inw')) return 'finished';
    if (path.includes('greigh')) return 'greigh';
    if (path.includes('yarn')) return 'yarn';
    if (path.includes('orders-status') || path.includes('orders-timeline')) return 'status_board';
    if (path.includes('/order')) {
      try {
        const last = String(sessionStorage.getItem('otd_last_list_page') || '').toLowerCase();
        if (last.includes('dyeing') || last.includes('dying')) return 'dyeing';
        if (last.includes('finished') || last.includes('cloth-pur-inw')) return 'finished';
        if (last.includes('greigh')) return 'greigh';
        if (last.includes('yarn')) return 'yarn';
        if (last.includes('orders-status') || last.includes('orders-timeline')) return 'status_board';
      } catch {}
      return 'dashboard';
    }
    return 'dashboard';
  },

  keyForPage(explicitScope) {
    const scope = this.detectPageScope(explicitScope);
    if (scope === 'stock') return 'otd_filters_stock_v3';
    if (scope === 'dyeing') return 'otd_filters_dyeing_v3';
    if (scope === 'finished') return 'otd_filters_finished_v3';
    if (scope === 'greigh') return 'otd_filters_greigh_v3';
    if (scope === 'yarn') return 'otd_filters_yarn_dept_v3';
    if (scope === 'status_board') return 'otd_filters_status_board_v3';
    return 'otd_filters_dashboard_v3';
  },

  get KEY() {
    return this.keyForPage();
  },

  defaults() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmt(now);
    const monthStartStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
    return {
      orderNo: 'All',
      merchandiser: 'All',
      orderTakenBy: 'All',
      partyName: 'All',
      fabricType: 'All',
      designNo: 'All',
      orderCategory: 'ALL',
      orderSize: 'ALL',
      dateType: 'both',
      fromDate: monthStartStr,
      toDate: todayStr
    };
  },

  hasSaved(explicitScope) {
    try {
      return Boolean(sessionStorage.getItem(this.keyForPage(explicitScope)));
    } catch {
      return false;
    }
  },

  load(explicitScope) {
    const base = this.defaults();
    try {
      const raw = sessionStorage.getItem(this.keyForPage(explicitScope));
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      return { ...base, ...parsed };
    } catch {
      return base;
    }
  },

  save(filters, explicitScope) {
    if (!filters) return;
    try {
      const clean = {
        orderNo: filters.orderNo || 'All',
        merchandiser: filters.merchandiser || 'All',
        orderTakenBy: filters.orderTakenBy || 'All',
        partyName: filters.partyName || 'All',
        fabricType: filters.fabricType || 'All',
        designNo: filters.designNo || 'All',
        orderCategory: filters.orderCategory || 'ALL',
        orderSize: filters.orderSize || 'ALL',
        dateType: filters.dateType || 'both',
        fromDate: filters.fromDate || '',
        toDate: filters.toDate || ''
      };
      sessionStorage.setItem(this.keyForPage(explicitScope), JSON.stringify(clean));
    } catch {}
  },

  reset(explicitScope) {
    const d = this.defaults();
    this.save(d, explicitScope);
    return d;
  },

  appendParams(params, f) {
    if (!f) return params;
    if (f.orderNo && f.orderNo !== 'All') params.set('orderNo', f.orderNo);
    if (f.merchandiser && f.merchandiser !== 'All') params.set('merchandiser', f.merchandiser);
    if (f.orderTakenBy && f.orderTakenBy !== 'All') params.set('orderTakenBy', f.orderTakenBy);
    if (f.partyName && f.partyName !== 'All') params.set('partyName', f.partyName);
    if (f.fabricType && f.fabricType !== 'All') params.set('fabricType', f.fabricType);
    if (f.designNo && f.designNo !== 'All') params.set('designNo', f.designNo);
    if (f.orderCategory && f.orderCategory !== 'ALL') params.set('orderCategory', f.orderCategory);
    if (f.orderSize && f.orderSize !== 'ALL') params.set('orderSize', f.orderSize);
    if (f.dateType) params.set('dateType', f.dateType);
    if (f.fromDate) params.set('fromDate', f.fromDate);
    if (f.toDate) params.set('toDate', f.toDate);
    return params;
  },

  activeTags(f) {
    if (!f) return [];
    const tags = [];
    if (f.orderCategory && f.orderCategory !== 'ALL') tags.push(f.orderCategory);
    if (f.orderSize && f.orderSize !== 'ALL') {
      const m = { BULK: 'Bulk >500m', SAMPLE1: 'S1 0-100m', SAMPLE2: 'S2 101-500m', SAMPLE: 'Sample <=500m' };
      tags.push(m[f.orderSize] || f.orderSize);
    }
    if (f.orderNo && f.orderNo !== 'All') tags.push(`#${f.orderNo}`);
    if (f.designNo && f.designNo !== 'All') tags.push(f.designNo);
    if (f.orderTakenBy && f.orderTakenBy !== 'All') tags.push(f.orderTakenBy);
    if (f.merchandiser && f.merchandiser !== 'All') tags.push(f.merchandiser);
    if (f.partyName && f.partyName !== 'All') tags.push(f.partyName);
    if (f.fabricType && f.fabricType !== 'All') tags.push(f.fabricType);
    if (f.fromDate && f.toDate) tags.push(`${f.fromDate} → ${f.toDate}`);
    return tags;
  }
};

// One-time cleanup of legacy persistent localStorage filter keys so old filters never stick across browser sessions
try {
  [
    'otd_filters_dashboard_v2',
    'otd_filters_status_board_v2',
    'otd_filters_yarn_dept_v2',
    'otd_filters_greigh_v2',
    'otd_filters_finished_v1',
    'otd_filters_dyeing_v1',
    'otd_filters_stock_v1'
  ].forEach(k => localStorage.removeItem(k));
} catch {}
