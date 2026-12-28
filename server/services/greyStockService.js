const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const GS_FRESH_MS = 2 * 60 * 1000;
const GS_STALE_MS = 20 * 60 * 1000;

function round2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function cleanStr(v) {
  return String(v ?? '').trim();
}

function fmtDate(d) {
  if (!d) return '-';
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? '-' : dt.toISOString().slice(0, 10);
}

function greyStageLabel(unchk, unpack, unbilled) {
  const active = [];
  if (unchk > 0.5) active.push('Unchecked');
  if (unpack > 0.5) active.push('Unpacked');
  if (unbilled > 0.5) active.push('Unbilled');
  if (active.length === 0) return 'No Grey';
  if (active.length === 1) return active[0];
  return active.join(' + ');
}

function summarize(rows) {
  let orderMtr = 0;
  let desMtr = 0;
  let balMtr = 0;
  let greyUnchkMtr = 0;
  let greyUnpackMtr = 0;
  let greyUnbilledMtr = 0;
  let greyTotalMtr = 0;
  let greyValueRs = 0;
  let finUnchkMtr = 0;
  let finUnpackMtr = 0;
  let finUnbilledMtr = 0;
  let finTotalMtr = 0;
  let finValueRs = 0;
  let totalMtr = 0;
  let totalValueRs = 0;
  let weavingMtr = 0;
  let gryDlyMtr = 0;
  let inwMtr = 0;
  let prtnMtr = 0;
  let greyOrders = 0;
  let greyUnchkOrders = 0;
  let greyUnpackOrders = 0;
  let greyUnbilledOrders = 0;
  let finOrders = 0;
  const partySet = new Set();
  const merchSet = new Set();

  for (const r of rows) {
    orderMtr += r.orderMtr;
    desMtr += r.desMtr;
    balMtr += r.balMtr;
    if (r.greyUnchkMtr > 0) greyUnchkMtr += r.greyUnchkMtr;
    if (r.greyUnpackMtr > 0) greyUnpackMtr += r.greyUnpackMtr;
    if (r.greyUnbilledMtr > 0) greyUnbilledMtr += r.greyUnbilledMtr;
    if (r.greyTotalMtr > 0) greyTotalMtr += r.greyTotalMtr;
    if (r.greyValueRs > 0) greyValueRs += r.greyValueRs;
    if (r.finUnchkMtr > 0) finUnchkMtr += r.finUnchkMtr;
    if (r.finUnpackMtr > 0) finUnpackMtr += r.finUnpackMtr;
    if (r.finUnbilledMtr > 0) finUnbilledMtr += r.finUnbilledMtr;
    if (r.finTotalMtr > 0) finTotalMtr += r.finTotalMtr;
    if (r.finValueRs > 0) finValueRs += r.finValueRs;
    if (r.totalMtr > 0) totalMtr += r.totalMtr;
    if (r.valueRs > 0) totalValueRs += r.valueRs;
    weavingMtr += r.weavingMtr;
    gryDlyMtr += r.gryDlyMtr;
    inwMtr += r.inwMtr;
    prtnMtr += r.prtnMtr;

    if (r.greyTotalMtr > 0.5) greyOrders += 1;
    if (r.greyUnchkMtr > 0.5) greyUnchkOrders += 1;
    if (r.greyUnpackMtr > 0.5) greyUnpackOrders += 1;
    if (r.greyUnbilledMtr > 0.5) greyUnbilledOrders += 1;
    if (r.finTotalMtr > 0.5) finOrders += 1;
    if (r.partyName && r.partyName !== '-') partySet.add(r.partyName);
    if (r.merchandiser && r.merchandiser !== '-') merchSet.add(r.merchandiser);
  }

  return {
    totalOrders: rows.length,
    greyOrders,
    greyUnchkOrders,
    greyUnpackOrders,
    greyUnbilledOrders,
    finOrders,
    uniqueParties: partySet.size,
    uniqueMerchs: merchSet.size,
    orderMtr: round2(orderMtr),
    desMtr: round2(desMtr),
    balMtr: round2(balMtr),
    greyUnchkMtr: round2(greyUnchkMtr),
    greyUnpackMtr: round2(greyUnpackMtr),
    greyUnbilledMtr: round2(greyUnbilledMtr),
    greyTotalMtr: round2(greyTotalMtr),
    greyValueRs: Math.round(greyValueRs),
    finUnchkMtr: round2(finUnchkMtr),
    finUnpackMtr: round2(finUnpackMtr),
    finUnbilledMtr: round2(finUnbilledMtr),
    finTotalMtr: round2(finTotalMtr),
    finValueRs: Math.round(finValueRs),
    totalMtr: round2(totalMtr),
    totalValueRs: Math.round(totalValueRs),
    weavingMtr: round2(weavingMtr),
    gryDlyMtr: round2(gryDlyMtr),
    inwMtr: round2(inwMtr),
    prtnMtr: round2(prtnMtr)
  };
}

function buildGroups(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const name = keyFn(r) || 'Unknown';
    if (!map.has(name)) {
      map.set(name, {
        name,
        orderCount: 0,
        greyOrderCount: 0,
        orderMtr: 0,
        desMtr: 0,
        greyUnchkMtr: 0,
        greyUnpackMtr: 0,
        greyUnbilledMtr: 0,
        greyTotalMtr: 0,
        greyValueRs: 0,
        finTotalMtr: 0,
        totalMtr: 0,
        totalValueRs: 0
      });
    }
    const g = map.get(name);
    g.orderCount += 1;
    if (r.greyTotalMtr > 0.5) g.greyOrderCount += 1;
    g.orderMtr = round2(g.orderMtr + r.orderMtr);
    g.desMtr = round2(g.desMtr + r.desMtr);
    if (r.greyUnchkMtr > 0) g.greyUnchkMtr = round2(g.greyUnchkMtr + r.greyUnchkMtr);
    if (r.greyUnpackMtr > 0) g.greyUnpackMtr = round2(g.greyUnpackMtr + r.greyUnpackMtr);
    if (r.greyUnbilledMtr > 0) g.greyUnbilledMtr = round2(g.greyUnbilledMtr + r.greyUnbilledMtr);
    if (r.greyTotalMtr > 0) g.greyTotalMtr = round2(g.greyTotalMtr + r.greyTotalMtr);
    if (r.greyValueRs > 0) g.greyValueRs = Math.round(g.greyValueRs + r.greyValueRs);
    if (r.finTotalMtr > 0) g.finTotalMtr = round2(g.finTotalMtr + r.finTotalMtr);
    if (r.totalMtr > 0) g.totalMtr = round2(g.totalMtr + r.totalMtr);
    if (r.valueRs > 0) g.totalValueRs = Math.round(g.totalValueRs + r.valueRs);
  }
  return Array.from(map.values()).sort((a, b) => (b.greyTotalMtr - a.greyTotalMtr) || (b.totalMtr - a.totalMtr) || a.name.localeCompare(b.name));
}

/**
 * Loads Dinesh_Weaving_ERP.dbo.Stock_Report_IBPO (the exact live view supplying IBPO Grey + Finished stock)
 * Note: No separate object named Stock_Report_IBPO_Gry exists on SQL Server — Stock_Report_IBPO contains all Gry_* columns.
 * STRICTLY READ-ONLY
 */
async function loadIbpoStock(forceRefresh = false) {
  const res = await fetchWithDedupe('greyStock:raw', GS_FRESH_MS, GS_STALE_MS, async () => {
    const raw = await executeReadOnlyQuery(`
      SELECT refno, refdt, pnam, Merchandiser, Designno, Print_name, Patten, Fabric_type,
             Order_Mtr, Des_Mtr, Bal, Gry_Unchk_Mtr, Gry_Unpack_Mtr, Gry_Unbilled_Mtr,
             Unchked_Mtr, Unpacked_Mtr, Unbilled_Mtr, Rate, Total_Mtr, Value,
             Weaving_Mtr, Gry_Dly_mtr, Inw_mtr, Rdly_mtr, PRTN_Mtr, Org_sh
      FROM Dinesh_Weaving_ERP.dbo.Stock_Report_IBPO
    `);
    let minDt = '';
    let maxDt = '';
    const rows = raw.map(r => {
      const poDate = fmtDate(r.refdt);
      if (poDate !== '-') {
        if (!minDt || poDate < minDt) minDt = poDate;
        if (!maxDt || poDate > maxDt) maxDt = poDate;
      }
      const greyUnchkMtr = round2(r.Gry_Unchk_Mtr);
      const greyUnpackMtr = round2(r.Gry_Unpack_Mtr);
      const greyUnbilledMtr = round2(r.Gry_Unbilled_Mtr);
      const greyTotalMtr = round2(Math.max(0, greyUnchkMtr) + Math.max(0, greyUnpackMtr) + Math.max(0, greyUnbilledMtr));
      const finUnchkMtr = round2(r.Unchked_Mtr);
      const finUnpackMtr = round2(r.Unpacked_Mtr);
      const finUnbilledMtr = round2(r.Unbilled_Mtr);
      const finTotalMtr = round2(Math.max(0, finUnchkMtr) + Math.max(0, finUnpackMtr) + Math.max(0, finUnbilledMtr));
      const rate = round2(r.Rate);
      const totalMtr = round2(r.Total_Mtr);
      const greyValueRs = rate > 0 && greyTotalMtr > 0 ? Math.round(greyTotalMtr * rate) : 0;
      const finValueRs = rate > 0 && finTotalMtr > 0 ? Math.round(finTotalMtr * rate) : 0;
      const valueRs = Math.round(Number(r.Value) || 0);
      const designNo = cleanStr(r.Designno) || '-';
      const orgSh = cleanStr(r.Org_sh) || (designNo.toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL');

      return {
        orderNo: Number(r.refno) || 0,
        poDate,
        partyName: cleanStr(r.pnam) || '-',
        merchandiser: cleanStr(r.Merchandiser) || '-',
        designNo,
        quality: cleanStr(r.Print_name) || '-',
        pattern: cleanStr(r.Patten) || '-',
        fabricType: cleanStr(r.Fabric_type) || '-',
        orgSh,
        orderMtr: round2(r.Order_Mtr),
        desMtr: round2(r.Des_Mtr),
        balMtr: round2(r.Bal),
        greyUnchkMtr,
        greyUnpackMtr,
        greyUnbilledMtr,
        greyTotalMtr,
        greyValueRs,
        greyStage: greyStageLabel(greyUnchkMtr, greyUnpackMtr, greyUnbilledMtr),
        finUnchkMtr,
        finUnpackMtr,
        finUnbilledMtr,
        finTotalMtr,
        finValueRs,
        totalMtr,
        rate,
        valueRs,
        weavingMtr: round2(r.Weaving_Mtr),
        gryDlyMtr: round2(r.Gry_Dly_mtr),
        inwMtr: round2(r.Inw_mtr),
        rdlyMtr: round2(r.Rdly_mtr),
        prtnMtr: round2(r.PRTN_Mtr)
      };
    });

    return {
      source: 'Dinesh_Weaving_ERP.dbo.Stock_Report_IBPO (VIEW • Grey + Finished columns)',
      dateRange: { minDt: minDt || '-', maxDt: maxDt || '-' },
      rows
    };
  }, forceRefresh);
  return res.data;
}

async function getGreyStockReport({
  stockMode = 'grey',     // 'grey' | 'all' | 'finished'
  viewMode = 'detail',    // 'detail' | 'party' | 'merch'
  greyBucket = 'ALL',     // 'ALL' | 'UNCHK' | 'UNPACK' | 'UNBILLED'
  partyName = 'ALL',
  merchandiser = 'ALL',
  fabricType = 'ALL',
  division = 'ALL',
  fromDate = '',
  toDate = '',
  search = '',
  sortBy = 'grey_desc',
  page = 1,
  limit = 100,
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const dataset = await loadIbpoStock(forceRefresh);
  const mode = ['grey', 'all', 'finished'].includes(stockMode) ? stockMode : 'grey';

  // Dropdown options computed across entire dataset before local filters
  const allParties = Array.from(new Set(dataset.rows.map(r => r.partyName).filter(v => v && v !== '-'))).sort((a, b) => a.localeCompare(b));
  const allMerchs = Array.from(new Set(dataset.rows.map(r => r.merchandiser).filter(v => v && v !== '-'))).sort((a, b) => a.localeCompare(b));
  const allFabrics = Array.from(new Set(dataset.rows.map(r => r.fabricType).filter(v => v && v !== '-'))).sort((a, b) => a.localeCompare(b));

  let scoped = dataset.rows;
  const f = cleanStr(fromDate);
  const t = cleanStr(toDate);
  if (f || t) {
    scoped = scoped.filter(r => {
      if (!r.poDate || r.poDate === '-') return false;
      if (f && r.poDate < f) return false;
      if (t && r.poDate > t) return false;
      return true;
    });
  }

  const div = cleanStr(division).toUpperCase();
  if (div === 'DEPL' || div === 'MTM') scoped = scoped.filter(r => r.orgSh.toUpperCase() === div);
  const p = cleanStr(partyName);
  if (p && p.toUpperCase() !== 'ALL') scoped = scoped.filter(r => r.partyName.toLowerCase() === p.toLowerCase());
  const m = cleanStr(merchandiser);
  if (m && m.toUpperCase() !== 'ALL') scoped = scoped.filter(r => r.merchandiser.toLowerCase() === m.toLowerCase());
  const fab = cleanStr(fabricType);
  if (fab && fab.toUpperCase() !== 'ALL') scoped = scoped.filter(r => r.fabricType.toLowerCase() === fab.toLowerCase());

  const tokens = cleanStr(search).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 12);
  if (tokens.length > 0) {
    scoped = scoped.filter(r => {
      const hay = `${r.orderNo} ${r.designNo} ${r.partyName} ${r.merchandiser} ${r.quality} ${r.pattern} ${r.fabricType}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
  }

  const summary = summarize(scoped);

  let modeRows = scoped;
  if (mode === 'grey') modeRows = scoped.filter(r => r.greyTotalMtr > 0.5);
  else if (mode === 'finished') modeRows = scoped.filter(r => r.finTotalMtr > 0.5);

  const bk = cleanStr(greyBucket).toUpperCase();
  if (bk === 'UNCHK') modeRows = modeRows.filter(r => (mode === 'finished' ? r.finUnchkMtr : r.greyUnchkMtr) > 0.5);
  else if (bk === 'UNPACK') modeRows = modeRows.filter(r => (mode === 'finished' ? r.finUnpackMtr : r.greyUnpackMtr) > 0.5);
  else if (bk === 'UNBILLED') modeRows = modeRows.filter(r => (mode === 'finished' ? r.finUnbilledMtr : r.greyUnbilledMtr) > 0.5);

  const partyGroups = buildGroups(modeRows, r => r.partyName);
  const merchGroups = buildGroups(modeRows, r => r.merchandiser);
  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);

  if (viewMode === 'party' || viewMode === 'merch') {
    const groups = (viewMode === 'party' ? partyGroups : merchGroups).slice().sort((a, b) => {
      if (sortBy === 'val_desc') return (mode === 'grey' ? b.greyValueRs - a.greyValueRs : b.totalValueRs - a.totalValueRs);
      if (sortBy === 'total_desc') return b.totalMtr - a.totalMtr;
      if (sortBy === 'unchk_desc') return b.greyUnchkMtr - a.greyUnchkMtr;
      if (sortBy === 'unpack_desc') return b.greyUnpackMtr - a.greyUnpackMtr;
      if (sortBy === 'unbilled_desc') return b.greyUnbilledMtr - a.greyUnbilledMtr;
      if (sortBy === 'party_asc') return a.name.localeCompare(b.name);
      return (mode === 'finished' ? b.finTotalMtr - a.finTotalMtr : (mode === 'all' ? b.totalMtr - a.totalMtr : b.greyTotalMtr - a.greyTotalMtr)) || a.name.localeCompare(b.name);
    });
    const totalPages = Math.max(1, Math.ceil(groups.length / safeLimit));
    const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    return {
      queryTimeMs: Date.now() - t0,
      source: dataset.source,
      dateRange: dataset.dateRange,
      stockMode: mode,
      viewMode,
      summary,
      filterOptions: { parties: allParties, merchandisers: allMerchs, fabricTypes: allFabrics },
      topParties: partyGroups.slice(0, 10),
      topMerchs: merchGroups.slice(0, 10),
      page: safePage,
      limit: safeLimit,
      totalPages,
      totalMatched: groups.length,
      rows: groups.slice((safePage - 1) * safeLimit, safePage * safeLimit)
    };
  }

  const sorted = modeRows.slice().sort((a, b) => {
    if (sortBy === 'total_desc') return b.totalMtr - a.totalMtr;
    if (sortBy === 'val_desc') return (mode === 'grey' ? b.greyValueRs - a.greyValueRs : b.valueRs - a.valueRs);
    if (sortBy === 'unchk_desc') return (mode === 'finished' ? b.finUnchkMtr - a.finUnchkMtr : b.greyUnchkMtr - a.greyUnchkMtr);
    if (sortBy === 'unpack_desc') return (mode === 'finished' ? b.finUnpackMtr - a.finUnpackMtr : b.greyUnpackMtr - a.greyUnpackMtr);
    if (sortBy === 'unbilled_desc') return (mode === 'finished' ? b.finUnbilledMtr - a.finUnbilledMtr : b.greyUnbilledMtr - a.greyUnbilledMtr);
    if (sortBy === 'bal_desc') return b.balMtr - a.balMtr;
    if (sortBy === 'date_desc') return (b.poDate || '').localeCompare(a.poDate || '') || (b.orderNo - a.orderNo);
    if (sortBy === 'party_asc') return a.partyName.localeCompare(b.partyName) || (b.greyTotalMtr - a.greyTotalMtr);
    return (mode === 'finished' ? b.finTotalMtr - a.finTotalMtr : (mode === 'all' ? b.totalMtr - a.totalMtr : b.greyTotalMtr - a.greyTotalMtr)) || (b.orderNo - a.orderNo);
  });

  const totalPages = Math.max(1, Math.ceil(sorted.length / safeLimit));
  const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
  return {
    queryTimeMs: Date.now() - t0,
    source: dataset.source,
    dateRange: dataset.dateRange,
    stockMode: mode,
    viewMode: 'detail',
    summary,
    filterOptions: { parties: allParties, merchandisers: allMerchs, fabricTypes: allFabrics },
    topParties: partyGroups.slice(0, 10),
    topMerchs: merchGroups.slice(0, 10),
    page: safePage,
    limit: safeLimit,
    totalPages,
    totalMatched: sorted.length,
    rows: sorted.slice((safePage - 1) * safeLimit, safePage * safeLimit)
  };
}

module.exports = {
  getGreyStockReport
};
