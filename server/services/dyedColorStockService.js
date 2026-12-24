const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const DCS_FRESH_MS = 2 * 60 * 1000;
const DCS_STALE_MS = 20 * 60 * 1000;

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

function ageDaysFrom(dateStr) {
  if (!dateStr || dateStr === '-') return 0;
  const dt = new Date(dateStr);
  if (Number.isNaN(dt.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - dt.getTime()) / 86400000));
}

function summarize(rows) {
  let rcvdKg = 0;
  let delKg = 0;
  let positiveBalKg = 0;
  let negativeBalKg = 0;
  let netBalKg = 0;
  let positiveValueRs = 0;
  let positiveRows = 0;
  let negativeRows = 0;
  let clearedRows = 0;
  const activeColors = new Set();
  const activeCounts = new Set();

  for (const r of rows) {
    rcvdKg += r.rcvdKg;
    delKg += r.delKg;
    netBalKg += r.balanceKg;
    if (r.balanceKg > 0.05) {
      positiveBalKg += r.balanceKg;
      positiveValueRs += r.valueRs;
      positiveRows += 1;
      if (r.color && r.color !== '-') activeColors.add(r.color);
      if (r.yarnCount && r.yarnCount !== '-') activeCounts.add(r.yarnCount);
    } else if (r.balanceKg < -0.05) {
      negativeBalKg += r.balanceKg;
      negativeRows += 1;
    } else {
      clearedRows += 1;
    }
  }

  return {
    totalRows: rows.length,
    positiveRows,
    negativeRows,
    clearedRows,
    activeColors: activeColors.size,
    activeCounts: activeCounts.size,
    rcvdKg: round2(rcvdKg),
    delKg: round2(delKg),
    positiveBalKg: round2(positiveBalKg),
    negativeBalKg: round2(negativeBalKg),
    netBalKg: round2(netBalKg),
    positiveValueRs: Math.round(positiveValueRs)
  };
}

function buildGroups(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const name = keyFn(r) || 'Unknown';
    if (!map.has(name)) {
      map.set(name, {
        name,
        rowCount: 0,
        posCount: 0,
        rcvdKg: 0,
        delKg: 0,
        balanceKg: 0,
        netKg: 0,
        valueRs: 0,
        subSet: new Set()
      });
    }
    const g = map.get(name);
    g.rowCount += 1;
    g.rcvdKg = round2(g.rcvdKg + r.rcvdKg);
    g.delKg = round2(g.delKg + r.delKg);
    g.netKg = round2(g.netKg + r.balanceKg);
    if (r.balanceKg > 0.05) {
      g.balanceKg = round2(g.balanceKg + r.balanceKg);
      g.valueRs = Math.round(g.valueRs + r.valueRs);
      g.posCount += 1;
      if (r.yarnCount && r.yarnCount !== '-') g.subSet.add(r.yarnCount);
    }
  }
  return Array.from(map.values())
    .map(g => ({
      name: g.name,
      rowCount: g.rowCount,
      posCount: g.posCount,
      subCount: g.subSet.size,
      rcvdKg: g.rcvdKg,
      delKg: g.delKg,
      balanceKg: g.balanceKg,
      netKg: g.netKg,
      valueRs: g.valueRs
    }))
    .sort((a, b) => (b.balanceKg - a.balanceKg) || a.name.localeCompare(b.name));
}

/**
 * Loads Inhouse Dyed Yarn Stock using the exact grouping key of dbo.Dyed_Yn_Stock
 * (Org_Sh, ycnt, PtyLotno, Color, DesignNo) over dbo.DyedYarn_AllTranDateLotwise
 * Mirrors CrReport\Yarn_Reports\DyedYarn_Stock_ColorWise.rpt
 * STRICTLY READ-ONLY
 */
async function loadDyedColorStock({ fromDate = '', toDate = '', forceRefresh = false } = {}) {
  const f = cleanStr(fromDate);
  const t = cleanStr(toDate);
  const cacheKey = (f || t) ? `dcs:raw:${f}:${t}` : 'dcs:raw';
  const res = await fetchWithDedupe(cacheKey, DCS_FRESH_MS, DCS_STALE_MS, async () => {
    const conds = ['1=1'];
    const params = {};
    if (f) { conds.push('Idat >= @fromDt'); params.fromDt = f; }
    if (t) { conds.push('Idat <= @toDt'); params.toDt = `${t} 23:59:59`; }

    const raw = await executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(ycnt, '-'))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(PtyLotno, '-'))) AS ptyLotNo,
        LTRIM(RTRIM(ISNULL(Color, '-'))) AS color,
        LTRIM(RTRIM(ISNULL(DesignNo, '-'))) AS designNo,
        SUM(CASE WHEN Ytype = 'Rcvd' THEN ISNULL(TotKgs, 0) ELSE 0 END) AS rcvdKg,
        SUM(CASE WHEN Ytype = 'Del' THEN ISNULL(TotKgs, 0) ELSE 0 END) AS delKg,
        AVG(CASE WHEN Ytype = 'Rcvd' AND (ISNULL(rate, 0) + ISNULL(GryRate, 0)) > 0 THEN ISNULL(rate, 0) + ISNULL(GryRate, 0) ELSE NULL END) AS rcvRate,
        MAX(CASE WHEN (ISNULL(rate, 0) + ISNULL(GryRate, 0)) > 0 THEN ISNULL(rate, 0) + ISNULL(GryRate, 0) ELSE 0 END) AS anyRate,
        MIN(CASE WHEN Ytype = 'Rcvd' THEN Idat ELSE NULL END) AS firstRcvDt,
        MIN(Idat) AS firstDt,
        MAX(Idat) AS lastDt
      FROM Dinesh_Weaving_ERP.dbo.DyedYarn_AllTranDateLotwise
      WHERE ${conds.join(' AND ')}
      GROUP BY
        LTRIM(RTRIM(ISNULL(Org_sh, ''))),
        LTRIM(RTRIM(ISNULL(ycnt, '-'))),
        LTRIM(RTRIM(ISNULL(PtyLotno, '-'))),
        LTRIM(RTRIM(ISNULL(Color, '-'))),
        LTRIM(RTRIM(ISNULL(DesignNo, '-')))
    `, params);

    let minDt = '';
    let maxDt = '';
    const rows = raw.map(r => {
      const rcvdKg = round2(r.rcvdKg);
      const delKg = round2(r.delKg);
      const balanceKg = round2(rcvdKg - delKg);
      const rate = round2(r.rcvRate || r.anyRate || 0);
      const valueRs = balanceKg > 0 && rate > 0 ? Math.round(balanceKg * rate) : 0;
      const firstDate = fmtDate(r.firstRcvDt || r.firstDt);
      const lastDate = fmtDate(r.lastDt);
      if (firstDate !== '-' && (!minDt || firstDate < minDt)) minDt = firstDate;
      if (lastDate !== '-' && (!maxDt || lastDate > maxDt)) maxDt = lastDate;
      const orgSh = cleanStr(r.orgSh) || (cleanStr(r.designNo).toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL');
      return {
        orgSh,
        yarnCount: cleanStr(r.yarnCount) || '-',
        ptyLotNo: cleanStr(r.ptyLotNo) || '-',
        color: cleanStr(r.color) || '-',
        designNo: cleanStr(r.designNo) || '-',
        rcvdKg,
        delKg,
        balanceKg,
        rate,
        valueRs,
        firstDate,
        lastDate,
        ageDays: balanceKg > 0.05 ? ageDaysFrom(firstDate) : 0,
        status: balanceKg > 0.05 ? 'IN_STOCK' : (balanceKg < -0.05 ? 'NEGATIVE' : 'CLEARED')
      };
    });

    return {
      source: 'dbo.DyedYarn_AllTranDateLotwise (exact key of dbo.Dyed_Yn_Stock / DyedYarn_Stock_ColorWise.rpt)',
      formula: (f || t)
        ? `Period (${f || 'Start'} → ${t || 'Today'}): Dyed Received (+) − Issued Out (−)`
        : 'All Records Balance (kg) = Dyed Received (+) − Issued Out (−)',
      dateRange: { minDt: minDt || '-', maxDt: maxDt || '-', fromDate: f, toDate: t, isAllRecords: !f && !t },
      rows
    };
  }, forceRefresh);
  return res.data;
}

async function getDyedColorStock({
  viewMode = 'color',        // 'color' | 'count' | 'detail'
  color = 'ALL',
  yarnCount = 'ALL',
  division = 'ALL',
  balanceFilter = 'POSITIVE',
  fromDate = '',
  toDate = '',
  search = '',
  sortBy = 'bal_desc',
  page = 1,
  limit = 100,
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const dataset = await loadDyedColorStock({ fromDate, toDate, forceRefresh });

  let divScoped = dataset.rows;
  const div = cleanStr(division).toUpperCase();
  if (div === 'DEPL' || div === 'MTM') {
    divScoped = divScoped.filter(r => r.orgSh.toUpperCase() === div);
  }

  // Always compute full color & count lists BEFORE filtering so dropdowns stay complete
  const allColors = buildGroups(divScoped, r => r.color).filter(c => c.name && c.name !== '-' && c.name !== 'Unknown');
  const allCounts = buildGroups(divScoped, r => r.yarnCount).filter(c => c.name && c.name !== '-' && c.name !== 'Unknown');

  let scoped = divScoped;
  const col = cleanStr(color);
  if (col && col.toUpperCase() !== 'ALL') {
    const cl = col.toLowerCase();
    scoped = scoped.filter(r => r.color.toLowerCase() === cl);
  }
  const yc = cleanStr(yarnCount);
  if (yc && yc.toUpperCase() !== 'ALL') {
    const yl = yc.toLowerCase();
    scoped = scoped.filter(r => r.yarnCount.toLowerCase() === yl);
  }

  const tokens = cleanStr(search).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 12);
  if (tokens.length > 0) {
    scoped = scoped.filter(r => {
      const hay = `${r.color} ${r.yarnCount} ${r.designNo} ${r.ptyLotNo} ${r.orgSh}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
  }

  const summary = summarize(scoped);
  const bf = cleanStr(balanceFilter).toUpperCase();
  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const topColors = buildGroups(scoped, r => r.color).slice(0, 12);

  if (viewMode === 'color' || viewMode === 'count') {
    let groups = buildGroups(scoped, viewMode === 'color' ? (r => r.color) : (r => r.yarnCount));
    if (bf === 'POSITIVE') groups = groups.filter(g => g.balanceKg > 0.05);
    else if (bf === 'NEGATIVE') groups = groups.filter(g => g.netKg < -0.05);
    else if (bf === 'CLEARED') groups = groups.filter(g => g.balanceKg <= 0.05 && Math.abs(g.netKg) <= 0.05);

    groups.sort((a, b) => {
      if (sortBy === 'val_desc') return b.valueRs - a.valueRs;
      if (sortBy === 'rcvd_desc') return b.rcvdKg - a.rcvdKg;
      if (sortBy === 'bal_asc') return a.netKg - b.netKg;
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name);
      return (b.balanceKg - a.balanceKg) || a.name.localeCompare(b.name);
    });

    const totalPages = Math.max(1, Math.ceil(groups.length / safeLimit));
    const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    return {
      queryTimeMs: Date.now() - t0,
      source: dataset.source,
      formula: dataset.formula,
      dateRange: dataset.dateRange,
      viewMode,
      selectedColor: col && col.toUpperCase() !== 'ALL' ? col : '',
      selectedCount: yc && yc.toUpperCase() !== 'ALL' ? yc : '',
      summary,
      colors: allColors.map(c => ({ name: c.name, balanceKg: c.balanceKg, posCount: c.posCount, rowCount: c.rowCount })),
      counts: allCounts.map(c => ({ name: c.name, balanceKg: c.balanceKg, posCount: c.posCount, rowCount: c.rowCount })),
      topColors,
      page: safePage,
      limit: safeLimit,
      totalPages,
      totalMatched: groups.length,
      rows: groups.slice((safePage - 1) * safeLimit, safePage * safeLimit)
    };
  }

  let filtered = scoped;
  if (bf === 'POSITIVE') filtered = filtered.filter(r => r.balanceKg > 0.05);
  else if (bf === 'NEGATIVE') filtered = filtered.filter(r => r.balanceKg < -0.05);
  else if (bf === 'CLEARED') filtered = filtered.filter(r => Math.abs(r.balanceKg) <= 0.05);

  filtered = filtered.slice().sort((a, b) => {
    if (sortBy === 'val_desc') return b.valueRs - a.valueRs;
    if (sortBy === 'rcvd_desc') return b.rcvdKg - a.rcvdKg;
    if (sortBy === 'bal_asc') return a.balanceKg - b.balanceKg;
    if (sortBy === 'age_desc') return b.ageDays - a.ageDays;
    if (sortBy === 'name_asc') return a.color.localeCompare(b.color) || (b.balanceKg - a.balanceKg);
    return (b.balanceKg - a.balanceKg) || a.color.localeCompare(b.color);
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / safeLimit));
  const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
  return {
    queryTimeMs: Date.now() - t0,
    source: dataset.source,
    formula: dataset.formula,
    dateRange: dataset.dateRange,
    viewMode: 'detail',
    selectedColor: col && col.toUpperCase() !== 'ALL' ? col : '',
    selectedCount: yc && yc.toUpperCase() !== 'ALL' ? yc : '',
    summary,
    colors: allColors.map(c => ({ name: c.name, balanceKg: c.balanceKg, posCount: c.posCount, rowCount: c.rowCount })),
    counts: allCounts.map(c => ({ name: c.name, balanceKg: c.balanceKg, posCount: c.posCount, rowCount: c.rowCount })),
    topColors,
    page: safePage,
    limit: safeLimit,
    totalPages,
    totalMatched: filtered.length,
    rows: filtered.slice((safePage - 1) * safeLimit, safePage * safeLimit)
  };
}

/**
 * Full movement ledger for one (Org_Sh, ycnt, PtyLotno, Color, DesignNo) row
 * STRICTLY READ-ONLY
 */
async function getDyedColorStockDetail({ orgSh = '', yarnCount = '', ptyLotNo = '', color = '', designNo = '' } = {}) {
  const dn = cleanStr(designNo);
  const yc = cleanStr(yarnCount);
  const cl = cleanStr(color);
  if (!dn && !yc && !cl) return null;

  const conds = ['1=1'];
  const params = {};
  if (orgSh) { conds.push("LTRIM(RTRIM(ISNULL(Org_sh, ''))) = @org"); params.org = cleanStr(orgSh); }
  if (yc) { conds.push("LTRIM(RTRIM(ISNULL(ycnt, '-'))) = @yc"); params.yc = yc; }
  if (ptyLotNo) { conds.push("LTRIM(RTRIM(ISNULL(PtyLotno, '-'))) = @lot"); params.lot = cleanStr(ptyLotNo); }
  if (cl) { conds.push("LTRIM(RTRIM(ISNULL(Color, '-'))) = @col"); params.col = cl; }
  if (dn) { conds.push("LTRIM(RTRIM(ISNULL(DesignNo, '-'))) = @dn"); params.dn = dn; }

  const txns = await executeReadOnlyQuery(`
    SELECT TOP 250
      Ytype AS dir,
      CONVERT(varchar(10), Idat, 120) AS dt,
      LTRIM(RTRIM(ISNULL(Gdn_Name, '-'))) AS godown,
      LTRIM(RTRIM(ISNULL(OurLotid, '-'))) AS ourLotId,
      LTRIM(RTRIM(ISNULL(PtyLotno, '-'))) AS ptyLotNo,
      ROUND(ISNULL(TotKgs, 0), 2) AS qtyKg,
      ROUND(ISNULL(rate, 0), 2) AS dyeRate,
      ROUND(ISNULL(GryRate, 0), 2) AS gryRate
    FROM Dinesh_Weaving_ERP.dbo.DyedYarn_AllTranDateLotwise
    WHERE ${conds.join(' AND ')}
    ORDER BY Idat ASC, Ytype DESC
  `, params);

  return { orgSh, yarnCount: yc, ptyLotNo, color: cl, designNo: dn, txns };
}

module.exports = {
  getDyedColorStock,
  getDyedColorStockDetail
};
