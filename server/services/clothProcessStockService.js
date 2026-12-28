const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const CPS_FRESH_MS = 2 * 60 * 1000;
const CPS_STALE_MS = 20 * 60 * 1000;

function round2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function cleanStr(v) {
  return String(v ?? '').trim();
}

const COLUMN_DESCRIPTIONS = {
  Vendor_Name: 'Processing Mill / Party Name',
  DesignNo: 'Design Number',
  yname: 'Party Name (alias of Vendor_Name)',
  Vorder_No: 'Cloth Dyeing / Process PO No (Cloth_DyeingOrder.pono)',
  Dely_Mtr: 'Greigh Cloth Delivered to Process (SUM Cloth_Delivery.Mtr)',
  Inw_mtr: 'Finished Cloth Received Back (SUM Cloth_Pur_Inw.TMtr)',
  Rdly_mtr: 'Re-Process Delivered (SUM Cloth_Bale_Delivery.t_mtr)',
  Rinw: 'Process Return Inward (SUM Vendor_Cloth_Inw.TMtr)'
};

function summarizeRows(rows) {
  let totalDelyMtr = 0;
  let totalRdlyMtr = 0;
  let totalInwMtr = 0;
  let totalRinwMtr = 0;
  let positiveBalMtr = 0;
  let negativeBalMtr = 0;
  let netBalMtr = 0;
  let positiveRows = 0;
  let negativeRows = 0;
  let clearedRows = 0;
  const partySet = new Set();

  for (const r of rows) {
    totalDelyMtr += Number(r.delyMtr) || 0;
    totalRdlyMtr += Number(r.rdlyMtr) || 0;
    totalInwMtr += Number(r.inwMtr) || 0;
    totalRinwMtr += Number(r.rinwMtr) || 0;
    const b = Number(r.balanceMtr) || 0;
    netBalMtr += b;
    if (b > 0.5) {
      positiveBalMtr += b;
      positiveRows += 1;
    } else if (b < -0.5) {
      negativeBalMtr += b;
      negativeRows += 1;
    } else {
      clearedRows += 1;
    }
    if (r.vendorName) partySet.add(r.vendorName);
  }

  const totalOut = totalDelyMtr + totalRdlyMtr;
  const shrinkPct = totalOut > 0 ? round2((netBalMtr / totalOut) * 100) : 0;

  return {
    totalRows: rows.length,
    positiveRows,
    negativeRows,
    clearedRows,
    uniqueParties: partySet.size,
    totalDelyMtr: round2(totalDelyMtr),
    totalRdlyMtr: round2(totalRdlyMtr),
    totalInwMtr: round2(totalInwMtr),
    totalRinwMtr: round2(totalRinwMtr),
    positiveBalMtr: round2(positiveBalMtr),
    negativeBalMtr: round2(negativeBalMtr),
    netBalMtr: round2(netBalMtr),
    shrinkPct
  };
}

function buildPartyGroups(rows) {
  const map = new Map();
  for (const r of rows) {
    const name = r.vendorName || 'Unknown';
    if (!map.has(name)) {
      map.set(name, {
        name,
        rowCount: 0,
        posCount: 0,
        negCount: 0,
        clearedCount: 0,
        delyMtr: 0,
        rdlyMtr: 0,
        inwMtr: 0,
        rinwMtr: 0,
        balanceMtr: 0,
        netMtr: 0
      });
    }
    const g = map.get(name);
    const b = Number(r.balanceMtr) || 0;
    g.rowCount += 1;
    g.delyMtr = round2(g.delyMtr + (Number(r.delyMtr) || 0));
    g.rdlyMtr = round2(g.rdlyMtr + (Number(r.rdlyMtr) || 0));
    g.inwMtr = round2(g.inwMtr + (Number(r.inwMtr) || 0));
    g.rinwMtr = round2(g.rinwMtr + (Number(r.rinwMtr) || 0));
    g.netMtr = round2(g.netMtr + b);
    if (b > 0.5) {
      g.balanceMtr = round2(g.balanceMtr + b);
      g.posCount += 1;
    } else if (b < -0.5) {
      g.negCount += 1;
    } else {
      g.clearedCount += 1;
    }
  }
  return Array.from(map.values())
    .map(g => {
      const totalOut = g.delyMtr + g.rdlyMtr;
      return { ...g, shrinkPct: totalOut > 0 ? round2((g.netMtr / totalOut) * 100) : 0 };
    })
    .sort((a, b) => (b.balanceMtr - a.balanceMtr) || a.name.localeCompare(b.name));
}

/**
 * Loads all rows & live column metadata from Dinesh_Weaving_ERP.dbo.Cloth_Process_Stock
 * STRICTLY READ-ONLY
 */
async function loadClothProcessStock(forceRefresh = false) {
  const res = await fetchWithDedupe('cps:raw', CPS_FRESH_MS, CPS_STALE_MS, async () => {
    const [rawRows, colRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT Vendor_Name, DesignNo, yname, Vorder_No, Dely_Mtr, Inw_mtr, Rdly_mtr, Rinw
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Process_Stock
      `),
      executeReadOnlyQuery(`
        SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE, ORDINAL_POSITION
        FROM Dinesh_Weaving_ERP.INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'Cloth_Process_Stock'
        ORDER BY ORDINAL_POSITION
      `)
    ]);

    const rows = rawRows.map(r => {
      const vendorName = cleanStr(r.Vendor_Name) || '-';
      const designNo = cleanStr(r.DesignNo) || '-';
      const yname = cleanStr(r.yname) || vendorName;
      const vorderNo = cleanStr(r.Vorder_No) || '0';
      const delyMtr = round2(r.Dely_Mtr);
      const inwMtr = round2(r.Inw_mtr);
      const rdlyMtr = round2(r.Rdly_mtr);
      const rinwMtr = round2(r.Rinw);
      const totalOutMtr = round2(delyMtr + rdlyMtr);
      const totalRecMtr = round2(inwMtr + rinwMtr);
      const balanceMtr = round2(totalOutMtr - totalRecMtr);
      const shrinkPct = totalOutMtr > 0 ? round2((balanceMtr / totalOutMtr) * 100) : 0;
      const division = designNo.toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL';
      const status = balanceMtr > 0.5 ? 'IN_PROCESS' : (balanceMtr < -0.5 ? 'NEGATIVE' : 'CLEARED');
      return {
        vendorName,
        designNo,
        yname,
        vorderNo,
        delyMtr,
        inwMtr,
        rdlyMtr,
        rinwMtr,
        totalOutMtr,
        totalRecMtr,
        balanceMtr,
        shrinkPct,
        division,
        status
      };
    });

    const columns = colRows.map(c => ({
      position: Number(c.ORDINAL_POSITION) || 0,
      name: c.COLUMN_NAME,
      type: c.CHARACTER_MAXIMUM_LENGTH ? `${c.DATA_TYPE}(${c.CHARACTER_MAXIMUM_LENGTH})` : c.DATA_TYPE,
      nullable: c.IS_NULLABLE === 'YES',
      description: COLUMN_DESCRIPTIONS[c.COLUMN_NAME] || ''
    }));

    return {
      source: 'Dinesh_Weaving_ERP.dbo.Cloth_Process_Stock (VIEW)',
      formula: 'Balance (m) = (Dely_Mtr + Rdly_mtr) − (Inw_mtr + Rinw) • Shin% = Balance ÷ (Dely_Mtr + Rdly_mtr) × 100',
      columns,
      rows
    };
  }, forceRefresh);
  return res.data;
}

/**
 * Filtered, sorted, paginated Cloth Processing Stock (detail or party-wise summary)
 */
async function getClothProcessStock({
  partyName = 'ALL',
  division = 'ALL',
  balanceFilter = 'POSITIVE',
  search = '',
  sortBy = 'bal_desc',
  viewMode = 'detail',
  page = 1,
  limit = 100,
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const dataset = await loadClothProcessStock(forceRefresh);

  let divScoped = dataset.rows;
  const div = cleanStr(division).toUpperCase();
  if (div === 'DEPL' || div === 'MTM') {
    divScoped = divScoped.filter(r => r.division === div);
  }

  // Always compute full party dropdown list BEFORE applying partyName / search filter
  const parties = buildPartyGroups(divScoped);

  let scoped = divScoped;
  const party = cleanStr(partyName);
  if (party && party.toUpperCase() !== 'ALL') {
    const pLower = party.toLowerCase();
    scoped = scoped.filter(r => r.vendorName.toLowerCase() === pLower);
  }

  const tokens = cleanStr(search).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 12);
  if (tokens.length > 0) {
    scoped = scoped.filter(r => {
      const hay = `${r.vendorName} ${r.designNo} ${r.vorderNo} ${r.yname}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
  }

  const summary = summarizeRows(scoped);
  const bf = cleanStr(balanceFilter).toUpperCase();
  const scopedPartyGroups = buildPartyGroups(scoped);
  const topParties = scopedPartyGroups.slice(0, 10);

  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);

  if (viewMode === 'party') {
    let gp = scopedPartyGroups;
    if (bf === 'POSITIVE') gp = gp.filter(p => p.balanceMtr > 0.5);
    else if (bf === 'NEGATIVE') gp = gp.filter(p => p.netMtr < -0.5);
    else if (bf === 'CLEARED') gp = gp.filter(p => p.balanceMtr <= 0.5 && Math.abs(p.netMtr) <= 0.5);

    gp = gp.slice().sort((a, b) => {
      if (sortBy === 'bal_asc') return a.netMtr - b.netMtr;
      if (sortBy === 'dely_desc') return b.delyMtr - a.delyMtr;
      if (sortBy === 'inw_desc') return b.inwMtr - a.inwMtr;
      if (sortBy === 'shrink_desc') return b.shrinkPct - a.shrinkPct;
      if (sortBy === 'shrink_asc') return a.shrinkPct - b.shrinkPct;
      if (sortBy === 'rows_desc') return b.rowCount - a.rowCount;
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name);
      return (b.balanceMtr - a.balanceMtr) || a.name.localeCompare(b.name);
    });

    const totalPages = Math.max(1, Math.ceil(gp.length / safeLimit));
    const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    return {
      queryTimeMs: Date.now() - t0,
      source: dataset.source,
      formula: dataset.formula,
      columns: dataset.columns,
      viewMode: 'party',
      partyName: party && party.toUpperCase() !== 'ALL' ? party : '',
      division: div || 'ALL',
      balanceFilter: bf || 'ALL',
      summary,
      parties,
      topParties,
      page: safePage,
      limit: safeLimit,
      totalPages,
      totalMatched: gp.length,
      rows: gp.slice((safePage - 1) * safeLimit, safePage * safeLimit)
    };
  }

  let filtered = scoped;
  if (bf === 'POSITIVE') filtered = filtered.filter(r => r.balanceMtr > 0.5);
  else if (bf === 'NEGATIVE') filtered = filtered.filter(r => r.balanceMtr < -0.5);
  else if (bf === 'CLEARED') filtered = filtered.filter(r => Math.abs(r.balanceMtr) <= 0.5);

  filtered = filtered.slice().sort((a, b) => {
    if (sortBy === 'bal_asc') return a.balanceMtr - b.balanceMtr;
    if (sortBy === 'dely_desc') return b.delyMtr - a.delyMtr;
    if (sortBy === 'inw_desc') return b.inwMtr - a.inwMtr;
    if (sortBy === 'shrink_desc') return b.shrinkPct - a.shrinkPct;
    if (sortBy === 'shrink_asc') return a.shrinkPct - b.shrinkPct;
    if (sortBy === 'design_asc') return a.designNo.localeCompare(b.designNo);
    if (sortBy === 'name_asc') return a.vendorName.localeCompare(b.vendorName) || (b.balanceMtr - a.balanceMtr);
    return (b.balanceMtr - a.balanceMtr) || a.vendorName.localeCompare(b.vendorName);
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / safeLimit));
  const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);

  return {
    queryTimeMs: Date.now() - t0,
    source: dataset.source,
    formula: dataset.formula,
    columns: dataset.columns,
    viewMode: 'detail',
    partyName: party && party.toUpperCase() !== 'ALL' ? party : '',
    division: div || 'ALL',
    balanceFilter: bf || 'ALL',
    summary,
    parties,
    topParties,
    page: safePage,
    limit: safeLimit,
    totalPages,
    totalMatched: filtered.length,
    rows: filtered.slice((safePage - 1) * safeLimit, safePage * safeLimit)
  };
}

/**
 * Exact movement ledger drill-down for a (Vendor_Name, DesignNo) pair
 * Queries the 4 source tables referenced by dbo.Cloth_Process_Stock
 * STRICTLY READ-ONLY
 */
async function getClothProcessStockDetail({ vendorName = '', designNo = '' } = {}) {
  const vn = cleanStr(vendorName);
  const dn = cleanStr(designNo);
  if (!vn || !dn) return null;

  const params = { vn, dn };
  const [deliveries, finishedInward, reProcessDeliveries, processReturns] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT TOP 200
        CONVERT(varchar(10), Dcdt, 120) AS dt,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, CAST(Dcno AS VARCHAR(30))))) AS dcNo,
        LTRIM(RTRIM(ISNULL(Dc_type, '-'))) AS dcType,
        LTRIM(RTRIM(ISNULL(Process_type, '-'))) AS processType,
        LTRIM(RTRIM(ISNULL(Lotno, '-'))) AS lotNo,
        ROUND(ISNULL(Mtr, 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) = @vn
        AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
      ORDER BY Dcdt ASC, Dcno ASC
    `, params),
    executeReadOnlyQuery(`
      SELECT TOP 200
        CONVERT(varchar(10), Inwdt, 120) AS dt,
        LTRIM(RTRIM(CAST(refno AS VARCHAR(30)))) AS refNo,
        LTRIM(RTRIM(ISNULL(Inw_type, '-'))) AS inwType,
        LTRIM(RTRIM(ISNULL(Lotno, '-'))) AS lotNo,
        ROUND(ISNULL(TMtr, 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw
      WHERE LTRIM(RTRIM(ISNULL(yname, ''))) = @vn
        AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
      ORDER BY Inwdt ASC, refno ASC
    `, params),
    executeReadOnlyQuery(`
      SELECT TOP 100
        CONVERT(varchar(10), Dcdt, 120) AS dt,
        LTRIM(RTRIM(CAST(Dcno AS VARCHAR(30)))) AS dcNo,
        LTRIM(RTRIM(ISNULL(Baleno, '-'))) AS baleNo,
        ROUND(ISNULL(t_mtr, 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Bale_Delivery
      WHERE Inw_type = 'Re-Process' AND Sno = 1
        AND LTRIM(RTRIM(ISNULL(wnam, ''))) = @vn
        AND LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      ORDER BY Dcdt ASC
    `, params),
    executeReadOnlyQuery(`
      SELECT TOP 100
        CONVERT(varchar(10), Inwdt, 120) AS dt,
        LTRIM(RTRIM(CAST(refno AS VARCHAR(30)))) AS refNo,
        LTRIM(RTRIM(ISNULL(Lotno, '-'))) AS lotNo,
        ROUND(ISNULL(TMtr, 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
      WHERE Sno = 1 AND Inw_type = 'Process_Return'
        AND LTRIM(RTRIM(ISNULL(yname, ''))) = @vn
        AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
      ORDER BY Inwdt ASC
    `, params)
  ]);

  return {
    vendorName: vn,
    designNo: dn,
    deliveries,
    finishedInward,
    reProcessDeliveries,
    processReturns
  };
}

module.exports = {
  getClothProcessStock,
  getClothProcessStockDetail
};
