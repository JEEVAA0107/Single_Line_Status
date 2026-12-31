const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe, getCached } = require('../utils/cache');
const YARN_AGG_FRESH_MS = 3 * 60 * 1000;
const YARN_AGG_STALE_MS = 30 * 60 * 1000;

function indexByDesign(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = cleanStr(r.DN);
    if (!k) continue;
    let arr = m.get(k);
    if (!arr) { arr = []; m.set(k, arr); }
    arr.push(r);
  }
  return m;
}

async function loadYarnAggSnapshot(forceRefresh = false) {
  return fetchWithDedupe('yarn:aggSnapshot:all', YARN_AGG_FRESH_MS, YARN_AGG_STALE_MS, async () => {
    const [reqRows, greyOutRows, rcvdRows, dyedOutRows, greyReturnRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(Designno)) AS DN,
          ISNULL(SUM(Req_kg), 0) AS reqKg,
          ISNULL(SUM(CASE WHEN LOWER(ISNULL(Ytype, '')) LIKE '%warp%' THEN Req_kg ELSE 0 END), 0) AS warpKg,
          ISNULL(SUM(CASE WHEN LOWER(ISNULL(Ytype, '')) LIKE '%weft%' THEN Req_kg ELSE 0 END), 0) AS weftKg
        FROM Dinesh_Weaving_Master.dbo.Design_Req
        WHERE Designno IS NOT NULL
        GROUP BY LTRIM(RTRIM(Designno))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))) AS dType,
          LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
          ISNULL(SUM(qty), 0) AS kg,
          COUNT(DISTINCT Dly_Dcno) AS dcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))), LTRIM(RTRIM(ISNULL(name, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Received_Type, 'Other'))) AS rType,
          ISNULL(SUM(OrdQty), 0) AS ordKg,
          ISNULL(SUM(qty), 0) AS kg,
          ISNULL(SUM(ShortQty), 0) AS shortKg,
          COUNT(DISTINCT Dly_Dcno) AS dcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Received_Type, 'Other')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))) AS dType,
          LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
          ISNULL(SUM(qty), 0) AS kg,
          COUNT(DISTINCT Dly_Dcno) AS dcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Delivery
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))), LTRIM(RTRIM(ISNULL(name, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          ISNULL(SUM(Tot_kg), 0) AS kg
        FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
        WHERE Intyp = 'Return' AND DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `)
    ]);
    return {
      reqMap: new Map(reqRows.map(r => [cleanStr(r.DN), r])),
      greyOutMap: indexByDesign(greyOutRows),
      rcvdMap: indexByDesign(rcvdRows),
      dyedOutMap: indexByDesign(dyedOutRows),
      greyReturnMap: new Map(greyReturnRows.map(r => [cleanStr(r.DN), r]))
    };
  }, forceRefresh);
}
const {
  fetchMatchedBaseRows,
  queryByDesignChunks,
  runWithConcurrency,
  formatDate
} = require('./otdService');

function round2(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function cleanStr(v) {
  return String(v || '').trim();
}

function destLabel(type) {
  const t = cleanStr(type);
  if (!t) return 'Other';
  if (t.toLowerCase() === 'warping/sizing') return 'Warping / Sizing';
  if (t.toLowerCase() === 'weaver') return 'Weaving';
  return t;
}

function aggregatePartyMap(partyTotalsMap) {
  if (!partyTotalsMap || partyTotalsMap.size === 0) return [];
  return Array.from(partyTotalsMap.entries())
    .map(([name, info]) => ({
      name,
      kg: round2(info.kg),
      dcCount: info.dcCount
    }))
    .sort((a, b) => b.kg - a.kg);
}

function buildDestList(destMap) {
  if (!destMap || destMap.size === 0) return [];
  return Array.from(destMap.entries())
    .map(([type, entry]) => ({
      type,
      label: destLabel(type),
      kg: round2(entry.kg),
      dcCount: entry.dcCount,
      parties: aggregatePartyMap(entry.parties)
    }))
    .sort((a, b) => b.kg - a.kg);
}

function classifyYarnFlow(rec) {
  const hasGreyDyeing = rec.greyToDyeingKg > 0.01;
  const hasGreyDirect = (rec.greyToWeaverKg + rec.greyToWarpingKg + rec.greyToDoublingKg + rec.greyToProcessorKg + rec.greyToSalesKg) > 0.01;
  const hasGreyOut = rec.greyOutwardKg > 0.01;
  const hasDyedIn = rec.dyedInwardKg > 0.01;
  const hasDyedOut = rec.dyedOutwardKg > 0.01;

  if (!hasGreyOut && !hasDyedIn && !hasDyedOut) {
    return { flowStage: 'PENDING_ISSUE', flowLabel: 'Not Issued Yet' };
  }
  if (hasDyedOut) {
    const hasW = rec.dyedToWeaverKg > 0.01;
    const hasS = rec.dyedToWarpingKg > 0.01;
    let flowLabel = 'Dyed Issued';
    if (hasW && hasS) flowLabel = 'At Warping & Weaving';
    else if (hasW) flowLabel = 'At Weaving';
    else if (hasS) flowLabel = 'At Warping';
    return { flowStage: 'DYED_OUTWARD', flowLabel };
  }
  if (hasDyedIn) {
    if (hasGreyDyeing && rec.dyeingPendingKg > 1) {
      return { flowStage: 'DYEING_PARTIAL', flowLabel: 'Dyeing Partial' };
    }
    return { flowStage: 'DYED_IN_STORE', flowLabel: 'Dyed Ready (Store)' };
  }
  if (hasGreyDyeing) {
    return { flowStage: 'AT_DYEING', flowLabel: 'At Dyeing Mill' };
  }
  if (hasGreyDirect) {
    const hasW = rec.greyToWeaverKg > 0.01;
    const hasS = rec.greyToWarpingKg > 0.01;
    let flowLabel = 'Grey Issued';
    if (hasW && hasS) flowLabel = 'Grey → Warp & Weaving';
    else if (hasW) flowLabel = 'Grey → Weaving';
    else if (hasS) flowLabel = 'Grey → Warping';
    return { flowStage: 'GREY_DIRECT', flowLabel };
  }
  return { flowStage: 'PENDING_ISSUE', flowLabel: 'Not Issued Yet' };
}

function buildPurchaseInwardWhere(fromDate, toDate) {
  const conds = ["Intyp = 'Inward'"];
  const params = {};
  if (fromDate) {
    conds.push('inw_dat >= @pFrom');
    params.pFrom = fromDate;
  }
  if (toDate) {
    conds.push('inw_dat <= @pTo');
    params.pTo = `${toDate} 23:59:59`;
  }
  if (!fromDate && !toDate) {
    conds.push('inw_dat >= DATEADD(DAY, -30, GETDATE())');
  }
  return { where: conds.join(' AND '), params };
}

/**
 * Overall Store Greige Yarn Purchase Inward in the date range.
 * Note: ERP dbo.Yarn_InWard WHERE Intyp = 'Inward' stores mill receipts by count/lot (without DesignNo).
 */
async function getStorePurchaseInwardSummary(fromDate, toDate) {
  const { where, params } = buildPurchaseInwardWhere(fromDate, toDate);
  const [totalsRows, topCountRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        ISNULL(SUM(Tot_kg), 0) AS totalKg,
        COUNT(DISTINCT refno) AS dcCount,
        COUNT(DISTINCT our_Lotno) AS lotCount
      FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
      WHERE ${where}
    `, params),
    executeReadOnlyQuery(`
      SELECT TOP 6
        LTRIM(RTRIM(ISNULL(ycnt, 'Unknown'))) AS ycnt,
        ISNULL(SUM(Tot_kg), 0) AS kg,
        COUNT(DISTINCT refno) AS dcs
      FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
      WHERE ${where}
      GROUP BY LTRIM(RTRIM(ISNULL(ycnt, 'Unknown')))
      ORDER BY SUM(Tot_kg) DESC
    `, params)
  ]);

  const t = totalsRows[0] || {};
  return {
    totalKg: round2(t.totalKg),
    dcCount: Number(t.dcCount) || 0,
    lotCount: Number(t.lotCount) || 0,
    topCounts: (topCountRows || []).map(r => ({
      ycnt: r.ycnt,
      kg: round2(r.kg),
      dcs: Number(r.dcs) || 0
    }))
  };
}

/**
 * Detailed Mill Purchase Inward DCs for the Store Purchase Inward card drill-down
 */
async function getStorePurchaseInwardDcs(fromDate, toDate) {
  const { where, params } = buildPurchaseInwardWhere(fromDate, toDate);
  const rows = await executeReadOnlyQuery(`
    SELECT TOP 500
      refno,
      CONVERT(varchar(10), inw_dat, 120) AS dcDate,
      LTRIM(RTRIM(ISNULL(ynam, ''))) AS supplierName,
      LTRIM(RTRIM(ISNULL(mill, ''))) AS millName,
      LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
      LTRIM(RTRIM(ISNULL(our_Lotno, ''))) AS lotNo,
      LTRIM(RTRIM(ISNULL(Gdn_Name, ''))) AS godown,
      ISNULL(bag, 0) AS bag,
      ISNULL(Tot_kg, 0) AS qtyKg,
      LTRIM(RTRIM(ISNULL(rem, ''))) AS remarks
    FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
    WHERE ${where}
    ORDER BY inw_dat DESC, refno DESC
  `, params);

  const totalKg = round2(rows.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));
  return {
    totalKg,
    dcCount: rows.length,
    dcs: rows.map(r => ({ ...r, qtyKg: round2(r.qtyKg) }))
  };
}

/**
 * Fetch BuyOrd_Posting rows for designs active in Yarn tables during [fromDate, toDate].
 * Used when dateScope === 'movement' ("Yarn Movement Dates" mode).
 */
async function fetchOrdersByYarnMovement(filters = {}) {
  const conds = ['ISNULL(DesignNo, \'\') <> \'\''];
  const params = {};
  if (filters.fromDate) {
    params.mFrom = filters.fromDate;
  }
  if (filters.toDate) {
    params.mTo = `${filters.toDate} 23:59:59`;
  }

  const makeDateFilter = (col) => {
    const parts = ["ISNULL(DesignNo, '') <> ''"];
    if (filters.fromDate) parts.push(`${col} >= @mFrom`);
    if (filters.toDate) parts.push(`${col} <= @mTo`);
    if (!filters.fromDate && !filters.toDate) parts.push(`${col} >= DATEADD(DAY, -30, GETDATE())`);
    return parts.join(' AND ');
  };

  const dnRows = await executeReadOnlyQuery(`
    SELECT DISTINCT LTRIM(RTRIM(DesignNo)) AS DN FROM (
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery WHERE ${makeDateFilter('Dcdt')}
      UNION ALL
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Yarn_Received WHERE ${makeDateFilter('Dcdt')}
      UNION ALL
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Delivery WHERE ${makeDateFilter('Dcdt')}
      UNION ALL
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard WHERE Intyp = 'Return' AND ${makeDateFilter('inw_dat')}
    ) U
  `, params);

  let dns = dnRows.map(r => cleanStr(r.DN)).filter(Boolean);
  if (dns.length === 0) return [];

  // Apply quick Design/Category filters before querying BuyOrd_Posting
  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    dns = dns.filter(d => d.toUpperCase().startsWith(cat));
  }
  if (filters.designQuery && cleanStr(filters.designQuery)) {
    const tokens = cleanStr(filters.designQuery).toLowerCase().split(/[\s,;]+/).filter(Boolean);
    dns = dns.filter(d => tokens.some(tok => d.toLowerCase().includes(tok)));
  }
  if (dns.length === 0) return [];

  const rows = await queryByDesignChunks(dns, (ph) => `
    SELECT
      BP.refno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, BP.pnam, BP.Qlty, BP.Designno, BP.qty,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Fabric_type, BP.Merchandiser,
      LTRIM(RTRIM(ISNULL(BP.Order_by, ''))) AS orderTakenBy,
      BP.Com
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
    WHERE BP.Designno IN (${ph})
    ORDER BY BP.refno DESC
  `);

  // Apply non-date filters (partyName, merchandiser, orderTakenBy, fabricType, orderSize)
  const filtered = rows.filter(r => {
    if (filters.merchandiser && filters.merchandiser !== 'All' && cleanStr(r.Merchandiser) !== cleanStr(filters.merchandiser)) return false;
    if (filters.partyName && filters.partyName !== 'All' && cleanStr(r.pnam) !== cleanStr(filters.partyName)) return false;
    if (filters.fabricType && filters.fabricType !== 'All' && cleanStr(r.Fabric_type) !== cleanStr(filters.fabricType)) return false;
    if (filters.orderTakenBy && filters.orderTakenBy !== 'All') {
      const otb = cleanStr(r.orderTakenBy).toUpperCase();
      const target = cleanStr(filters.orderTakenBy).toUpperCase();
      if (target === 'RAGU') {
        if (!['RAGU', 'RADHAKRISHNAN', 'RANGANATHAN'].includes(otb)) return false;
      } else if (otb !== target) return false;
    }
    if (filters.orderSize && filters.orderSize !== 'ALL') {
      const m = Number(r.orderMtrs) || 0;
      const sz = cleanStr(filters.orderSize).toUpperCase();
      if (sz === 'BULK' && !(m > 500)) return false;
      if (sz === 'SAMPLE1' && !(m >= 0 && m <= 100)) return false;
      if (sz === 'SAMPLE2' && !(m > 100 && m <= 500)) return false;
    }
    return true;
  });

  // Deduplicate by DesignNo (latest refno first) and include any yarn-active DesignNo missing from BuyOrd_Posting
  const seenDn = new Set();
  const deduped = [];
  for (const r of filtered) {
    const dn = cleanStr(r.Designno);
    if (!dn || seenDn.has(dn)) continue;
    seenDn.add(dn);
    deduped.push(r);
  }
  return deduped;
}

/**
 * Fallback direct lookup when searching a specific DesignNo / OrderNo that might be Com = 1 (archived)
 */
async function fetchSearchFallbackOrders(filters = {}) {
  const q = cleanStr(filters.designQuery || filters.orderNo);
  if (!q) return [];
  const tokens = q.split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length === 0) return [];
  const params = {};
  const orClauses = tokens.map((tok, idx) => {
    const k = `sq${idx}`;
    params[k] = `%${tok}%`;
    return `(BP.Designno LIKE @${k} OR CAST(BP.refno AS VARCHAR(50)) LIKE @${k})`;
  });
  return executeReadOnlyQuery(`
    SELECT TOP 200
      BP.refno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, BP.pnam, BP.Qlty, BP.Designno, BP.qty,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Fabric_type, BP.Merchandiser,
      LTRIM(RTRIM(ISNULL(BP.Order_by, ''))) AS orderTakenBy,
      BP.Com
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
    WHERE ${orClauses.join(' OR ')}
    ORDER BY BP.refno DESC
  `, params);
}

/**
 * Main Design-No-based Yarn Department Summary
 */
async function getYarnDepartmentSummary({
  filters = {},
  dateScope = 'orders',
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const hasSearch = Boolean(cleanStr(filters.designQuery) || (filters.orderNo && filters.orderNo !== 'All' && filters.orderNo !== 'ALL'));

  let baseRows = [];
  if (dateScope === 'movement' && !hasSearch) {
    baseRows = await fetchOrdersByYarnMovement(filters);
  } else {
    const matched = await fetchMatchedBaseRows(filters, forceRefresh);
    baseRows = matched?.rows || [];
    if (hasSearch && baseRows.length === 0) {
      baseRows = await fetchSearchFallbackOrders(filters);
    }
  }

  // Deduplicate orders by DesignNo (keeping latest order entry first)
  const designMap = new Map();
  for (const r of baseRows) {
    const dn = cleanStr(r.Designno);
    if (!dn || designMap.has(dn)) continue;
    designMap.set(dn, {
      orderNo: Number(r.refno) || 0,
      designNo: dn,
      partyName: cleanStr(r.pnam) || '-',
      fabricType: cleanStr(r.Fabric_type) || 'Grey',
      quality: cleanStr(r.Qlty) || '',
      orderMtrs: round2(r.orderMtrs || r.qty),
      poDate: formatDate(r.refdt),
      poDateRaw: r.refdt ? new Date(r.refdt).toISOString() : null,
      targetDate: formatDate(r.Pcom_dt),
      merchandiser: cleanStr(r.Merchandiser) || '-',
      orderTakenBy: cleanStr(r.orderTakenBy) || '-',
      isClosed: Boolean(r.Com),
      // Requirement
      requiredKg: 0,
      warpReqKg: 0,
      weftReqKg: 0,
      // Greige flow
      greyReturnKg: 0,
      greyOutwardKg: 0,
      greyToDyeingKg: 0,
      greyToWeaverKg: 0,
      greyToWarpingKg: 0,
      greyToDoublingKg: 0,
      greyToProcessorKg: 0,
      greyToSalesKg: 0,
      greyOtherKg: 0,
      greyNetIssuedKg: 0,
      greyDcCount: 0,
      lastGreyOutDt: null,
      // Dyed flow
      dyedInwardKg: 0,
      dyedOrdQtyKg: 0,
      dyedShortKg: 0,
      dyedInwardDcCount: 0,
      lastDyedInDt: null,
      dyeingPendingKg: 0,
      dyedOutwardKg: 0,
      dyedToWeaverKg: 0,
      dyedToWarpingKg: 0,
      dyedToDoublingKg: 0,
      dyedToDyeingKg: 0,
      dyedToSalesKg: 0,
      dyedOtherKg: 0,
      dyedOutwardDcCount: 0,
      lastDyedOutDt: null,
      dyedReturnWeaverKg: 0,
      dyedReturnWarpingKg: 0,
      dyedReturnTotalKg: 0,
      dyedStoreBalanceKg: 0,
      // Internal accumulators
      _greyDests: new Map(),
      _dyedDests: new Map()
    });
  }

  const uniqueDns = Array.from(designMap.keys());
  const purInwKey = `yarn:purInwSum:${filters.fromDate || ''}:${filters.toDate || ''}`;
  const purInwPromise = fetchWithDedupe(purInwKey, YARN_AGG_FRESH_MS, YARN_AGG_STALE_MS, () => getStorePurchaseInwardSummary(filters.fromDate, filters.toDate), forceRefresh).then(r => r.data);

  let purchaseInward, reqRows, greyOutRows, rcvdRows, dyedOutRows, greyReturnRows;
  if (uniqueDns.length === 0) {
    purchaseInward = await purInwPromise;
    reqRows = []; greyOutRows = []; rcvdRows = []; dyedOutRows = []; greyReturnRows = [];
  } else if (getCached('yarn:aggSnapshot:all', YARN_AGG_STALE_MS) || uniqueDns.length > 120) {
    const [pi, snapRes] = await Promise.all([purInwPromise, loadYarnAggSnapshot(false)]);
    purchaseInward = pi;
    const snap = snapRes.data;
    reqRows = []; greyOutRows = []; rcvdRows = []; dyedOutRows = []; greyReturnRows = [];
    for (const dn of uniqueDns) {
      const rq = snap.reqMap.get(dn);
      if (rq) reqRows.push(rq);
      const go = snap.greyOutMap.get(dn);
      if (go) greyOutRows.push(...go);
      const rc = snap.rcvdMap.get(dn);
      if (rc) rcvdRows.push(...rc);
      const dy = snap.dyedOutMap.get(dn);
      if (dy) dyedOutRows.push(...dy);
      const gr = snap.greyReturnMap.get(dn);
      if (gr) greyReturnRows.push(gr);
    }
  } else {
    const yarnTasks = [
      () => purInwPromise,
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(Designno)) AS DN,
          ISNULL(SUM(Req_kg), 0) AS reqKg,
          ISNULL(SUM(CASE WHEN LOWER(ISNULL(Ytype, '')) LIKE '%warp%' THEN Req_kg ELSE 0 END), 0) AS warpKg,
          ISNULL(SUM(CASE WHEN LOWER(ISNULL(Ytype, '')) LIKE '%weft%' THEN Req_kg ELSE 0 END), 0) AS weftKg
        FROM Dinesh_Weaving_Master.dbo.Design_Req
        WHERE Designno IN (${ph})
        GROUP BY LTRIM(RTRIM(Designno))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))) AS dType,
          LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
          ISNULL(SUM(qty), 0) AS kg,
          COUNT(DISTINCT Dly_Dcno) AS dcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))), LTRIM(RTRIM(ISNULL(name, '')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Received_Type, 'Other'))) AS rType,
          ISNULL(SUM(OrdQty), 0) AS ordKg,
          ISNULL(SUM(qty), 0) AS kg,
          ISNULL(SUM(ShortQty), 0) AS shortKg,
          COUNT(DISTINCT Dly_Dcno) AS dcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
        WHERE DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Received_Type, 'Other')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))) AS dType,
          LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
          ISNULL(SUM(qty), 0) AS kg,
          COUNT(DISTINCT Dly_Dcno) AS dcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Delivery
        WHERE DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))), LTRIM(RTRIM(ISNULL(name, '')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          ISNULL(SUM(Tot_kg), 0) AS kg
        FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
        WHERE Intyp = 'Return' AND DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo))
      `)
    ];
    [purchaseInward, reqRows, greyOutRows, rcvdRows, dyedOutRows, greyReturnRows] = await runWithConcurrency(yarnTasks, 3);
  }

  // Populate Requirement
  for (const row of reqRows) {
    const rec = designMap.get(cleanStr(row.DN));
    if (!rec) continue;
    rec.requiredKg = round2(row.reqKg);
    rec.warpReqKg = round2(row.warpKg);
    rec.weftReqKg = round2(row.weftKg);
  }

  // Populate Greige Returns (from Yarn_InWard Intyp='Return')
  for (const row of greyReturnRows) {
    const rec = designMap.get(cleanStr(row.DN));
    if (!rec) continue;
    rec.greyReturnKg = round2(row.kg);
  }

  const addDestEntry = (destMap, dType, partyName, kg, dcs) => {
    if (!destMap.has(dType)) {
      destMap.set(dType, { kg: 0, dcCount: 0, parties: new Map() });
    }
    const entry = destMap.get(dType);
    entry.kg += kg;
    entry.dcCount += dcs;
    if (partyName) {
      const prev = entry.parties.get(partyName) || { kg: 0, dcCount: 0 };
      prev.kg += kg;
      prev.dcCount += dcs;
      entry.parties.set(partyName, prev);
    }
  };

  // Populate Greige Outward (dbo.Yarn_Delivery)
  for (const row of greyOutRows) {
    const rec = designMap.get(cleanStr(row.DN));
    if (!rec) continue;
    const dType = cleanStr(row.dType) || 'Other';
    const tl = dType.toLowerCase();
    const kg = Number(row.kg) || 0;
    const dcs = Number(row.dcs) || 0;

    rec.greyOutwardKg += kg;
    rec.greyDcCount += dcs;
    if (row.maxDt && (!rec.lastGreyOutDt || new Date(row.maxDt) > new Date(rec.lastGreyOutDt))) {
      rec.lastGreyOutDt = row.maxDt;
    }

    if (tl === 'dyeing') rec.greyToDyeingKg += kg;
    else if (tl === 'weaver') rec.greyToWeaverKg += kg;
    else if (tl === 'warping/sizing') rec.greyToWarpingKg += kg;
    else if (tl === 'doubling') rec.greyToDoublingKg += kg;
    else if (tl === 'processor') rec.greyToProcessorKg += kg;
    else if (tl === 'for sales') rec.greyToSalesKg += kg;
    else rec.greyOtherKg += kg;

    addDestEntry(rec._greyDests, dType, cleanStr(row.partyName), kg, dcs);
  }

  // Populate Yarn_Received (Dyed Yarn Inward from Dyeing vs Process Returns from Weaver/Warping/Doubling)
  for (const row of rcvdRows) {
    const rec = designMap.get(cleanStr(row.DN));
    if (!rec) continue;
    const rType = cleanStr(row.rType).toLowerCase();
    const kg = Number(row.kg) || 0;
    const ordKg = Number(row.ordKg) || 0;
    const shortKg = Number(row.shortKg) || 0;
    const dcs = Number(row.dcs) || 0;

    if (rType === 'dyeing') {
      rec.dyedInwardKg += kg;
      rec.dyedOrdQtyKg += ordKg;
      rec.dyedShortKg += shortKg;
      rec.dyedInwardDcCount += dcs;
      if (row.maxDt && (!rec.lastDyedInDt || new Date(row.maxDt) > new Date(rec.lastDyedInDt))) {
        rec.lastDyedInDt = row.maxDt;
      }
    } else if (rType === 'weaver') {
      rec.dyedReturnWeaverKg += kg;
      rec.dyedReturnTotalKg += kg;
    } else if (rType === 'warping/sizing') {
      rec.dyedReturnWarpingKg += kg;
      rec.dyedReturnTotalKg += kg;
    } else {
      rec.dyedReturnTotalKg += kg;
    }
  }

  // Populate Dyed Outward (dbo.DyedYarn_Delivery)
  for (const row of dyedOutRows) {
    const rec = designMap.get(cleanStr(row.DN));
    if (!rec) continue;
    const dType = cleanStr(row.dType) || 'Other';
    const tl = dType.toLowerCase();
    const kg = Number(row.kg) || 0;
    const dcs = Number(row.dcs) || 0;

    rec.dyedOutwardKg += kg;
    rec.dyedOutwardDcCount += dcs;
    if (row.maxDt && (!rec.lastDyedOutDt || new Date(row.maxDt) > new Date(rec.lastDyedOutDt))) {
      rec.lastDyedOutDt = row.maxDt;
    }

    if (tl === 'weaver') rec.dyedToWeaverKg += kg;
    else if (tl === 'warping/sizing') rec.dyedToWarpingKg += kg;
    else if (tl === 'doubling') rec.dyedToDoublingKg += kg;
    else if (tl === 'dyeing') rec.dyedToDyeingKg += kg;
    else if (tl === 'for sales') rec.dyedToSalesKg += kg;
    else rec.dyedOtherKg += kg;

    addDestEntry(rec._dyedDests, dType, cleanStr(row.partyName), kg, dcs);
  }

  // Finalize numbers, build summary KPIs & serialize
  const kpis = {
    totalDesigns: 0,
    totalRequiredKg: 0,
    totalGreyReturnKg: 0,
    totalGreyOutwardKg: 0,
    greyToDyeingKg: 0,
    greyToWeaverKg: 0,
    greyToWarpingKg: 0,
    greyToOtherKg: 0,
    totalDyedInwardKg: 0,
    totalDyedShortKg: 0,
    dyeingPendingKg: 0,
    totalDyedOutwardKg: 0,
    dyedToWeaverKg: 0,
    dyedToWarpingKg: 0,
    dyedToOtherKg: 0,
    totalDyedReturnKg: 0,
    dyedStoreBalanceKg: 0
  };

  const counts = {
    ALL: 0,
    AT_DYEING: 0,
    DYED_IN_STORE: 0,
    DYED_OUTWARD: 0,
    GREY_DIRECT: 0,
    PENDING_ISSUE: 0,
    GREY_TO_DYEING: 0,
    GREY_TO_WEAVER: 0,
    GREY_TO_WARPING: 0,
    DYED_TO_WEAVER: 0,
    DYED_TO_WARPING: 0
  };

  const items = [];
  for (const rec of designMap.values()) {
    rec.greyOutwardKg = round2(rec.greyOutwardKg);
    rec.greyToDyeingKg = round2(rec.greyToDyeingKg);
    rec.greyToWeaverKg = round2(rec.greyToWeaverKg);
    rec.greyToWarpingKg = round2(rec.greyToWarpingKg);
    rec.greyToDoublingKg = round2(rec.greyToDoublingKg);
    rec.greyToProcessorKg = round2(rec.greyToProcessorKg);
    rec.greyToSalesKg = round2(rec.greyToSalesKg);
    rec.greyOtherKg = round2(rec.greyOtherKg + rec.greyToDoublingKg + rec.greyToProcessorKg + rec.greyToSalesKg);
    rec.greyNetIssuedKg = round2(rec.greyOutwardKg - rec.greyReturnKg);

    rec.dyedInwardKg = round2(rec.dyedInwardKg);
    rec.dyedOrdQtyKg = round2(rec.dyedOrdQtyKg);
    rec.dyedShortKg = round2(rec.dyedShortKg);
    rec.dyeingPendingKg = rec.greyToDyeingKg > 0 ? Math.max(0, round2(rec.greyToDyeingKg - rec.dyedInwardKg)) : 0;

    rec.dyedOutwardKg = round2(rec.dyedOutwardKg);
    rec.dyedToWeaverKg = round2(rec.dyedToWeaverKg);
    rec.dyedToWarpingKg = round2(rec.dyedToWarpingKg);
    rec.dyedToDoublingKg = round2(rec.dyedToDoublingKg);
    rec.dyedToDyeingKg = round2(rec.dyedToDyeingKg);
    rec.dyedToSalesKg = round2(rec.dyedToSalesKg);
    rec.dyedOtherKg = round2(rec.dyedOtherKg + rec.dyedToDoublingKg + rec.dyedToDyeingKg + rec.dyedToSalesKg);
    rec.dyedReturnWeaverKg = round2(rec.dyedReturnWeaverKg);
    rec.dyedReturnWarpingKg = round2(rec.dyedReturnWarpingKg);
    rec.dyedReturnTotalKg = round2(rec.dyedReturnTotalKg);
    rec.dyedStoreBalanceKg = rec.dyedInwardKg > 0 || rec.dyedOutwardKg > 0
      ? round2(rec.dyedInwardKg - rec.dyedOutwardKg + rec.dyedReturnTotalKg)
      : 0;

    rec.greyDestinations = buildDestList(rec._greyDests);
    rec.dyedDestinations = buildDestList(rec._dyedDests);
    rec.lastGreyOutDate = formatDate(rec.lastGreyOutDt);
    rec.lastDyedInDate = formatDate(rec.lastDyedInDt);
    rec.lastDyedOutDate = formatDate(rec.lastDyedOutDt);
    delete rec._greyDests;
    delete rec._dyedDests;
    delete rec.lastGreyOutDt;
    delete rec.lastDyedInDt;
    delete rec.lastDyedOutDt;

    const { flowStage, flowLabel } = classifyYarnFlow(rec);
    rec.flowStage = flowStage;
    rec.flowLabel = flowLabel;

    // Accumulate KPIs
    kpis.totalDesigns += 1;
    kpis.totalRequiredKg += rec.requiredKg;
    kpis.totalGreyReturnKg += rec.greyReturnKg;
    kpis.totalGreyOutwardKg += rec.greyOutwardKg;
    kpis.greyToDyeingKg += rec.greyToDyeingKg;
    kpis.greyToWeaverKg += rec.greyToWeaverKg;
    kpis.greyToWarpingKg += rec.greyToWarpingKg;
    kpis.greyToOtherKg += rec.greyOtherKg;
    kpis.totalDyedInwardKg += rec.dyedInwardKg;
    kpis.totalDyedShortKg += rec.dyedShortKg;
    kpis.dyeingPendingKg += rec.dyeingPendingKg;
    kpis.totalDyedOutwardKg += rec.dyedOutwardKg;
    kpis.dyedToWeaverKg += rec.dyedToWeaverKg;
    kpis.dyedToWarpingKg += rec.dyedToWarpingKg;
    kpis.dyedToOtherKg += rec.dyedOtherKg;
    kpis.totalDyedReturnKg += rec.dyedReturnTotalKg;
    kpis.dyedStoreBalanceKg += Math.max(0, rec.dyedStoreBalanceKg);

    // Accumulate filter pill counts
    counts.ALL += 1;
    if (flowStage === 'AT_DYEING' || flowStage === 'DYEING_PARTIAL') counts.AT_DYEING += 1;
    else if (flowStage === 'DYED_IN_STORE') counts.DYED_IN_STORE += 1;
    else if (flowStage === 'DYED_OUTWARD') counts.DYED_OUTWARD += 1;
    else if (flowStage === 'GREY_DIRECT') counts.GREY_DIRECT += 1;
    else counts.PENDING_ISSUE += 1;

    if (rec.greyToDyeingKg > 0) counts.GREY_TO_DYEING += 1;
    if (rec.greyToWeaverKg > 0) counts.GREY_TO_WEAVER += 1;
    if (rec.greyToWarpingKg > 0) counts.GREY_TO_WARPING += 1;
    if (rec.dyedToWeaverKg > 0) counts.DYED_TO_WEAVER += 1;
    if (rec.dyedToWarpingKg > 0) counts.DYED_TO_WARPING += 1;

    items.push(rec);
  }

  for (const key of Object.keys(kpis)) {
    if (key !== 'totalDesigns') kpis[key] = round2(kpis[key]);
  }

  return {
    queryTimeMs: Date.now() - t0,
    totalMatched: items.length,
    kpis,
    counts,
    purchaseInward,
    orders: items
  };
}

/**
 * Filter & Sort pre-computed Yarn Department items in-memory (0ms switching)
 */
function filterAndSortYarnOrders(payload, { yarnFilter = 'ALL', sortBy = 'activity_desc', limit = 300 } = {}) {
  const all = payload?.orders || [];
  const f = cleanStr(yarnFilter).toUpperCase();
  let filtered;

  if (f === 'AT_DYEING') filtered = all.filter(o => o.flowStage === 'AT_DYEING' || o.flowStage === 'DYEING_PARTIAL');
  else if (f === 'DYED_IN_STORE') filtered = all.filter(o => o.flowStage === 'DYED_IN_STORE');
  else if (f === 'DYED_OUTWARD') filtered = all.filter(o => o.flowStage === 'DYED_OUTWARD');
  else if (f === 'GREY_DIRECT') filtered = all.filter(o => o.flowStage === 'GREY_DIRECT');
  else if (f === 'PENDING_ISSUE') filtered = all.filter(o => o.flowStage === 'PENDING_ISSUE');
  else if (f === 'GREY_TO_DYEING') filtered = all.filter(o => o.greyToDyeingKg > 0);
  else if (f === 'GREY_TO_WEAVER') filtered = all.filter(o => o.greyToWeaverKg > 0);
  else if (f === 'GREY_TO_WARPING') filtered = all.filter(o => o.greyToWarpingKg > 0);
  else if (f === 'GREY_TO_OTHER') filtered = all.filter(o => o.greyOtherKg > 0);
  else if (f === 'HAS_GREY_OUT') filtered = all.filter(o => o.greyOutwardKg > 0);
  else if (f === 'HAS_DYED_INWARD') filtered = all.filter(o => o.dyedInwardKg > 0);
  else if (f === 'DYED_TO_WEAVER') filtered = all.filter(o => o.dyedToWeaverKg > 0);
  else if (f === 'DYED_TO_WARPING') filtered = all.filter(o => o.dyedToWarpingKg > 0);
  else if (f === 'DYED_TO_OTHER') filtered = all.filter(o => o.dyedOtherKg > 0);
  else if (f === 'HAS_DYED_BAL') filtered = all.filter(o => o.dyedStoreBalanceKg > 0.5);
  else if (f === 'HAS_RETURNS') filtered = all.filter(o => (o.greyReturnKg + o.dyedReturnTotalKg) > 0);
  else filtered = all.slice();

  const sortMode = cleanStr(sortBy).toLowerCase();
  filtered.sort((a, b) => {
    if (sortMode === 'dyeing_pending_desc') {
      return (b.dyeingPendingKg - a.dyeingPendingKg) || (b.greyToDyeingKg - a.greyToDyeingKg) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'grey_out_desc') {
      return (b.greyOutwardKg - a.greyOutwardKg) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'dyed_out_desc') {
      return (b.dyedOutwardKg - a.dyedOutwardKg) || (b.dyedInwardKg - a.dyedInwardKg) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'dyed_bal_desc') {
      return (b.dyedStoreBalanceKg - a.dyedStoreBalanceKg) || (b.dyedInwardKg - a.dyedInwardKg) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'req_desc') {
      return (b.requiredKg - a.requiredKg) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'latest_po') {
      return (b.orderNo - a.orderNo);
    }
    // activity_desc: Designs with active yarn / dyeing first, then latest PO
    const aHas = (a.greyOutwardKg + a.dyedInwardKg + a.dyedOutwardKg) > 0 ? 1 : 0;
    const bHas = (b.greyOutwardKg + b.dyedInwardKg + b.dyedOutwardKg) > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    return (b.dyeingPendingKg - a.dyeingPendingKg)
      || ((b.greyOutwardKg + b.dyedOutwardKg) - (a.greyOutwardKg + a.dyedOutwardKg))
      || (b.orderNo - a.orderNo);
  });

  const maxRows = Math.min(Number(limit) || 300, 1000);
  return {
    queryTimeMs: payload?.queryTimeMs || 0,
    totalMatched: filtered.length,
    returnedCount: Math.min(filtered.length, maxRows),
    kpis: payload?.kpis || {},
    counts: payload?.counts || {},
    purchaseInward: payload?.purchaseInward || { totalKg: 0, dcCount: 0, lotCount: 0, topCounts: [] },
    orders: filtered.slice(0, maxRows)
  };
}

/**
 * Full Design-No Yarn Drill-Down:
 * - Requirement breakdown (Warp / Weft / Count / Shade from Design_Req)
 * - Every Greige Outward DC (Yarn_Delivery -> Dyeing / Weaver / Warping / Doubling / Processor / For Sales)
 * - Every Dyed Yarn Inward & Process Return DC (Yarn_Received)
 * - Every Dyed Yarn Outward DC (DyedYarn_Delivery -> Weaver / Warping / Doubling / Dyeing / For Sales)
 * - Every Greige Return DC (Yarn_InWard WHERE Intyp = 'Return')
 */
async function getDesignYarnDetail(designNoOrOrderNo) {
  const key = cleanStr(designNoOrOrderNo);
  if (!key) return null;

  const num = Number(key);
  const isInt = !isNaN(num) && Number.isInteger(num);
  const orderRows = await executeReadOnlyQuery(`
    SELECT TOP 1
      BP.refno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, BP.pnam, BP.Qlty, BP.Patten, BP.Designno, BP.qty,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Fabric_type, BP.Merchandiser,
      LTRIM(RTRIM(ISNULL(BP.Order_by, ''))) AS orderTakenBy
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
    WHERE BP.Designno = @dnKey
       ${isInt ? 'OR BP.refno = @ordNum' : ''}
    ORDER BY BP.refno DESC
  `, isInt ? { dnKey: key, ordNum: num } : { dnKey: key });

  const order = orderRows[0] || null;
  const designNo = cleanStr(order?.Designno) || key;

  const [reqRows, greyOutDcs, dyedRcvdDcs, dyedOutDcs, greyReturnDcs, dyeingPoRows, warpingPoRows, weavingPoRows, dyeingBillRows, warpingBillRows, weavingBillRows, beamReceivedRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT Sno, LTRIM(RTRIM(ISNULL(Ytype, ''))) AS Ytype, LTRIM(RTRIM(ISNULL(Ynam, ''))) AS Ynam,
             LTRIM(RTRIM(ISNULL(DSColor, ''))) AS DSColor, Order_Mtr, Req_kg
      FROM Dinesh_Weaving_Master.dbo.Design_Req
      WHERE Designno = @dn
      ORDER BY Sno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT Dly_Dcno, CONVERT(varchar(10), Dcdt, 120) AS dcDate,
             LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))) AS deliveryType,
             LTRIM(RTRIM(ISNULL(Delivery_Mode, ''))) AS deliveryMode,
             LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
             LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
             LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
             LTRIM(RTRIM(ISNULL(our_Lotno, ''))) AS lotNo,
             ISNULL(qty, 0) AS qtyKg,
             ISNULL(bag, 0) AS bag,
             LTRIM(RTRIM(ISNULL(Gdn_Name, ''))) AS godown,
             LTRIM(RTRIM(ISNULL(rem, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
      WHERE DesignNo = @dn
      ORDER BY Dcdt ASC, Dly_Dcno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT Dly_Dcno, CONVERT(varchar(10), Dcdt, 120) AS dcDate,
             LTRIM(RTRIM(ISNULL(Received_Type, 'Other'))) AS receivedType,
             LTRIM(RTRIM(ISNULL(Received_Mode, ''))) AS receivedMode,
             LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
             LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
             LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
             LTRIM(RTRIM(ISNULL(our_Lotno, ''))) AS lotNo,
             ISNULL(OrdQty, 0) AS ordQtyKg,
             ISNULL(qty, 0) AS qtyKg,
             ISNULL(ShortQty, 0) AS shortKg,
             LTRIM(RTRIM(ISNULL(rem, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
      WHERE DesignNo = @dn
      ORDER BY Dcdt ASC, Dly_Dcno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT Dly_Dcno, CONVERT(varchar(10), Dcdt, 120) AS dcDate,
             LTRIM(RTRIM(ISNULL(Delivery_Type, 'Other'))) AS deliveryType,
             LTRIM(RTRIM(ISNULL(Delivery_Mode, ''))) AS deliveryMode,
             LTRIM(RTRIM(ISNULL(name, ''))) AS partyName,
             LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
             LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
             LTRIM(RTRIM(ISNULL(our_Lotno, ''))) AS lotNo,
             ISNULL(qty, 0) AS qtyKg,
             LTRIM(RTRIM(ISNULL(rem, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Delivery
      WHERE DesignNo = @dn
      ORDER BY Dcdt ASC, Dly_Dcno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT refno, CONVERT(varchar(10), inw_dat, 120) AS dcDate,
             LTRIM(RTRIM(ISNULL(rec_Type, ''))) AS returnFrom,
             LTRIM(RTRIM(ISNULL(Anam, ''))) AS mode,
             LTRIM(RTRIM(ISNULL(ynam, ''))) AS partyName,
             LTRIM(RTRIM(ISNULL(mill, ''))) AS millName,
             LTRIM(RTRIM(ISNULL(pono, ''))) AS poNo,
             LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
             LTRIM(RTRIM(ISNULL(our_Lotno, ''))) AS lotNo,
             ISNULL(Tot_kg, 0) AS qtyKg,
             LTRIM(RTRIM(ISNULL(rem, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
      WHERE Intyp = 'Return' AND DesignNo = @dn
      ORDER BY inw_dat ASC, refno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        year_id, Refno, LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
        LTRIM(RTRIM(ISNULL(OrdAga, ''))) AS ordAgainst,
        CONVERT(varchar(10), podt, 120) AS poDate,
        CONVERT(varchar(10), acdt, 120) AS actDate,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(buyername, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(PayTerms, ''))) AS payTerms,
        LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(Certi_type, ''))) AS certiType,
        LTRIM(RTRIM(ISNULL(AzoFree, ''))) AS azoFree,
        LTRIM(RTRIM(ISNULL(Dry, ''))) AS dry,
        LTRIM(RTRIM(ISNULL(Wet, ''))) AS wet,
        LTRIM(RTRIM(ISNULL(Fastness, ''))) AS fastness,
        LTRIM(RTRIM(ISNULL(ApeNpe, ''))) AS apeNpe,
        LTRIM(RTRIM(ISNULL(ShadeChg, ''))) AS shadeChg,
        LTRIM(RTRIM(ISNULL(Decharge, ''))) AS decharge,
        LTRIM(RTRIM(ISNULL(PcpFree, ''))) AS pcpFree,
        LTRIM(RTRIM(ISNULL(Staining, ''))) AS staining,
        LTRIM(RTRIM(ISNULL(YnType, ''))) AS ynType,
        LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(ActYcnt, ''))) AS actYarnCount,
        LTRIM(RTRIM(ISNULL(col, ''))) AS color,
        LTRIM(RTRIM(ISNULL(Mill, ''))) AS mill,
        LTRIM(RTRIM(ISNULL(Unit, ''))) AS unit,
        ISNULL(WrpQty, 0) AS wrpQty, ISNULL(WftQty, 0) AS wftQty, ISNULL(TotQty, 0) AS totQty,
        ISNULL(Tole, 0) AS tolPct,
        ISNULL(WrpOrdQty, 0) AS wrpOrdQty, ISNULL(WftOrdQty, 0) AS wftOrdQty,
        ISNULL(Rate, 0) AS rate, ISNULL(Amt, 0) AS amt,
        LTRIM(RTRIM(ISNULL(Duty_Nam, ''))) AS dutyName,
        ISNULL(GrsAmt, 0) AS grsAmt, ISNULL(oth, 0) AS othAmt, ISNULL(Less, 0) AS lessAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(cgst, 0) AS cgstPct, ISNULL(sgst, 0) AS sgstPct, ISNULL(igst, 0) AS igstPct,
        ISNULL(cgst_amt, 0) AS cgstAmt, ISNULL(sgst_amt, 0) AS sgstAmt, ISNULL(igst_amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark,
        ISNULL(com, 0) AS completed,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        ISNULL(Approved, 0) AS approved,
        LTRIM(RTRIM(ISNULL(Approved_By, ''))) AS approvedBy,
        CONVERT(varchar(10), Approved_On, 120) AS approvedOn
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order
      WHERE DesignNo = @dn
      ORDER BY podt DESC, OrdNo DESC, ycnt ASC, col ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        year_id, refno, LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
        CONVERT(varchar(10), podt, 120) AS poDate,
        CONVERT(varchar(10), CmpDt, 120) AS cmpDate,
        CONVERT(varchar(10), acdt, 120) AS actDate,
        LTRIM(RTRIM(ISNULL(OrdAga, ''))) AS ordAgainst,
        LTRIM(RTRIM(ISNULL(OrdType, ''))) AS ordType,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(IBPONo, ''))) AS ibpoNo,
        LTRIM(RTRIM(ISNULL(buyername, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(PayTerms, ''))) AS payTerms,
        LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(Certi_type, ''))) AS certiType,
        ISNULL(Reed, 0) AS reed, ISNULL(Pick, 0) AS pick,
        ISNULL(Wid, 0) AS width, ISNULL(FabWid, 0) AS fabWidth, ISNULL(WeftWid, 0) AS weftWidth,
        ISNULL(WarpEnds, 0) AS warpEnds, ISNULL(WeftEnds, 0) AS weftEnds,
        ISNULL(WarpMtrs, 0) AS warpMtrs, ISNULL(WeftMtrs, 0) AS weftMtrs,
        LTRIM(RTRIM(ISNULL(LoomType, ''))) AS loomType,
        LTRIM(RTRIM(ISNULL(Ytype, ''))) AS yType,
        LTRIM(RTRIM(ISNULL(Ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(Wnam, ''))) AS weaverName,
        ISNULL(Beam, 0) AS beam, ISNULL(TotBeam, 0) AS totBeam, ISNULL(TotKgs, 0) AS totKgs,
        ISNULL(Rate, 0) AS rate,
        LTRIM(RTRIM(ISNULL(Rate_Per, ''))) AS ratePer,
        ISNULL(Amt, 0) AS amt,
        LTRIM(RTRIM(ISNULL(Duty_Nam, ''))) AS dutyName,
        ISNULL(GrsAmt, 0) AS grsAmt, ISNULL(oth, 0) AS othAmt, ISNULL(Less, 0) AS lessAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(cgst, 0) AS cgstPct, ISNULL(sgst, 0) AS sgstPct, ISNULL(igst, 0) AS igstPct,
        ISNULL(cgst_amt, 0) AS cgstAmt, ISNULL(sgst_amt, 0) AS sgstAmt, ISNULL(igst_amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark,
        ISNULL(com, 0) AS completed,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        ISNULL(Approved, 0) AS approved,
        LTRIM(RTRIM(ISNULL(Approved_By, ''))) AS approvedBy,
        CONVERT(varchar(10), Approved_On, 120) AS approvedOn
      FROM Dinesh_Weaving_ERP.dbo.WarpSizing_Order
      WHERE DesignNo = @dn
      ORDER BY podt DESC, OrdNo DESC, GrdSno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        Year_id AS year_id, CNo AS cNo,
        CONVERT(varchar(10), OrDt, 120) AS poDate,
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(Buyer_Name, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Buyer_po, ''))) AS buyerPo,
        CONVERT(varchar(10), Buyer_POdt, 120) AS buyerPoDate,
        LTRIM(RTRIM(ISNULL(Construction, ''))) AS construction,
        LTRIM(RTRIM(ISNULL(Agent_Name, ''))) AS agentName,
        ISNULL(Warp_Mtr, 0) AS warpMtr, ISNULL(Warp_Issu, 0) AS warpIssue,
        ISNULL(Crimp, 0) AS crimp, ISNULL(Shrinkage, 0) AS shrinkage,
        ISNULL(Order_Mtr, 0) AS orderMtr,
        ISNULL(Warp_Width, 0) AS warpWidth, ISNULL(Weft_Width, 0) AS weftWidth,
        ISNULL(Fabwidth, 0) AS fabWidth, ISNULL(on_cloth_with, 0) AS onClothWidth,
        ISNULL(onloomread, 0) AS onLoomReed, ISNULL(pickontable, 0) AS pickOnTable,
        ISNULL(wrpend, 0) AS warpEnds,
        LTRIM(RTRIM(ISNULL(CoolyType, ''))) AS coolyType,
        ISNULL(Cooly_Mtr, 0) AS coolyMtr, ISNULL(Cooly_Pick, 0) AS coolyPick,
        LTRIM(RTRIM(ISNULL(Loomtype, ''))) AS loomType,
        LTRIM(RTRIM(ISNULL(Note, ''))) AS note,
        ISNULL(Sno, 0) AS sno,
        LTRIM(RTRIM(ISNULL(YType, ''))) AS yType,
        LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(Ycolor, ''))) AS color,
        ISNULL(Ends, 0) AS ends,
        LTRIM(RTRIM(ISNULL(Yntyp, ''))) AS yarnForm,
        ISNULL(Tkg, 0) AS tkg, ISNULL(Hankg, 0) AS hanKg, ISNULL(Rkg, 0) AS rkg,
        ISNULL(Com, 0) AS completed,
        LTRIM(RTRIM(ISNULL(username, ''))) AS userName,
        ISNULL(Approved, 0) AS approved,
        LTRIM(RTRIM(ISNULL(Approved_By, ''))) AS approvedBy,
        CONVERT(varchar(10), Approved_On, 120) AS approvedOn,
        ISNULL(Order_Com, 0) AS orderCom,
        LTRIM(RTRIM(ISNULL(Order_Com_By, ''))) AS orderComBy,
        LTRIM(RTRIM(ISNULL(Order_Com_Remarks, ''))) AS orderComRemarks,
        CONVERT(varchar(10), Order_Com_On, 120) AS orderComOn
      FROM Dinesh_Weaving_ERP.dbo.Vendor_Order
      WHERE DesignNo = @dn
      ORDER BY OrDt DESC, CNo DESC, Sno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        year_id, Refno,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
        LTRIM(RTRIM(ISNULL(BillNo, ''))) AS billNo,
        CONVERT(varchar(10), BillDt, 120) AS billDate,
        LTRIM(RTRIM(ISNULL(Pty_Dcno, ''))) AS partyDcNo,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
        ISNULL(tqty, 0) AS qtyKg,
        ISNULL(rate, 0) AS rate,
        ISNULL(Amt, 0) AS amt,
        ISNULL(GrsAmt, 0) AS grsAmt,
        ISNULL(Less, 0) AS lessAmt,
        ISNULL(oth, 0) AS othAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(cgst_amt, 0) AS cgstAmt,
        ISNULL(sgst_amt, 0) AS sgstAmt,
        ISNULL(igst_amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        ISNULL(TDS_Amt, 0) AS tdsAmt,
        ISNULL(TotPayAmt, 0) AS totPayAmt,
        ISNULL(BillPass, 0) AS billPass,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Bill
      WHERE DesignNo = @dn
      ORDER BY BillDt DESC, Refno DESC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        year_id, Refno,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
        LTRIM(RTRIM(ISNULL(BillNo, ''))) AS billNo,
        CONVERT(varchar(10), BillDt, 120) AS billDate,
        LTRIM(RTRIM(ISNULL(Dcnos, ''))) AS dcNos,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Ycnt, ''))) AS yarnCount,
        ISNULL(SizMtrs, 0) AS sizMtrs,
        ISNULL(Tkn_kgs, 0) AS tknKgs,
        ISNULL(Con_kgs, 0) AS conKgs,
        ISNULL(TotBeam, 0) AS totBeam,
        ISNULL(Rate, 0) AS rate,
        LTRIM(RTRIM(ISNULL(RatePer, ''))) AS ratePer,
        ISNULL(Amt, 0) AS amt,
        ISNULL(GrsAmt, 0) AS grsAmt,
        ISNULL(Less, 0) AS lessAmt,
        ISNULL(oth, 0) AS othAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(cgst_amt, 0) AS cgstAmt,
        ISNULL(sgst_amt, 0) AS sgstAmt,
        ISNULL(igst_amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        ISNULL(TDS_Amt, 0) AS tdsAmt,
        ISNULL(TotPayAmt, 0) AS totPayAmt,
        ISNULL(BillPass, 0) AS billPass,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark
      FROM Dinesh_Weaving_ERP.dbo.WarpSizing_Bill
      WHERE OrdNo IN (
        SELECT DISTINCT OrdNo
        FROM Dinesh_Weaving_ERP.dbo.WarpSizing_Order
        WHERE DesignNo = @dn AND OrdNo IS NOT NULL AND OrdNo <> ''
      )
      ORDER BY BillDt DESC, Refno DESC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        year_id, Rno AS Refno,
        CAST(ISNULL(Ven_OrdNo, '') AS nvarchar(50)) AS poNo,
        LTRIM(RTRIM(ISNULL(Billno, ''))) AS billNo,
        CONVERT(varchar(10), Billdt, 120) AS billDate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(wnam, ''))) AS partyName,
        ISNULL(BillMtr, 0) AS billMtr,
        ISNULL(okmtr, 0) AS okMtr,
        ISNULL(Rate, 0) AS rate,
        ISNULL(Amt, 0) AS amt,
        ISNULL(GrsAmt, 0) AS grsAmt,
        ISNULL(Less, 0) AS lessAmt,
        ISNULL(Oth, 0) AS othAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(BillCGST_Amt, 0) AS cgstAmt,
        ISNULL(BillSGST_Amt, 0) AS sgstAmt,
        ISNULL(BillIGST_Amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        ISNULL(TDS_Amt, 0) AS tdsAmt,
        ISNULL(TotPayAmt, 0) AS totPayAmt,
        ISNULL(BillPass, 0) AS billPass,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark
      FROM Dinesh_Weaving_ERP.dbo.Vendor_bill
      WHERE DesignNo = @dn
      ORDER BY Billdt DESC, Rno DESC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS year_id,
        Refno AS refno,
        CONVERT(varchar(10), Refdt, 120) AS refDate,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
        LTRIM(RTRIM(ISNULL(WeaOrdNo, ''))) AS weaOrdNo,
        LTRIM(RTRIM(ISNULL(BeamType, ''))) AS beamType,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS sizingParty,
        LTRIM(RTRIM(ISNULL(SetNo, ''))) AS setNo,
        LTRIM(RTRIM(ISNULL(SizDC, ''))) AS sizDc,
        CONVERT(varchar(10), SizDcDt, 120) AS sizDcDate,
        LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
        ISNULL(WarpEnds, 0) AS warpEnds,
        ISNULL(WarpMtrs, 0) AS warpMtrs,
        LTRIM(RTRIM(ISNULL(BeamNo, ''))) AS beamNo,
        ISNULL(Mtrs, 0) AS mtrs,
        LTRIM(RTRIM(ISNULL(Btype, ''))) AS btype,
        ISNULL(Dely, 0) AS dely,
        LTRIM(RTRIM(ISNULL(Wnam, ''))) AS weaver,
        ISNULL(WeaDcNo, 0) AS weaDcNo,
        CONVERT(varchar(10), WeaDcdt, 120) AS weaDcDate,
        LTRIM(RTRIM(ISNULL(LoomNo, ''))) AS loomNo,
        CONVERT(varchar(10), LoadDt, 120) AS loadDate,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Warp_Received
      WHERE LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
      ORDER BY Refdt DESC, Refno DESC, GrdSno ASC
    `, { dn: designNo })
  ]);

  if (!order && reqRows.length === 0 && greyOutDcs.length === 0 && dyedRcvdDcs.length === 0 && dyedOutDcs.length === 0 && beamReceivedRows.length === 0) {
    return null;
  }

  const groupByType = (rows, typeField) => {
    const map = new Map();
    for (const r of rows) {
      const k = r[typeField] || 'Other';
      if (!map.has(k)) map.set(k, { type: k, label: destLabel(k), kg: 0, dcs: 0, parties: new Map(), pos: new Set() });
      const e = map.get(k);
      e.kg += Number(r.qtyKg) || 0;
      e.dcs += 1;
      const po = cleanStr(r.poNo);
      if (po && po !== '-') e.pos.add(po);
      if (r.partyName) {
        const p = e.parties.get(r.partyName) || { kg: 0, dcCount: 0 };
        p.kg += Number(r.qtyKg) || 0;
        p.dcCount += 1;
        e.parties.set(r.partyName, p);
      }
    }
    return Array.from(map.values())
      .map(e => ({
        type: e.type,
        label: e.label,
        kg: round2(e.kg),
        dcCount: e.dcs,
        poNos: Array.from(e.pos).sort(),
        parties: aggregatePartyMap(e.parties)
      }))
      .sort((a, b) => b.kg - a.kg);
  };

  const dyedInwardDcs = dyedRcvdDcs.filter(r => r.receivedType.toLowerCase() === 'dyeing');
  const processReturnDcs = dyedRcvdDcs.filter(r => r.receivedType.toLowerCase() !== 'dyeing');

  const reqTotalKg = round2(reqRows.reduce((s, r) => s + (Number(r.Req_kg) || 0), 0));
  const greyOutTotalKg = round2(greyOutDcs.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));
  const greyToDyeingKg = round2(greyOutDcs.filter(r => r.deliveryType.toLowerCase() === 'dyeing').reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));
  const dyedInTotalKg = round2(dyedInwardDcs.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));
  const dyedShortTotalKg = round2(dyedInwardDcs.reduce((s, r) => s + (Number(r.shortKg) || 0), 0));
  const dyedOutTotalKg = round2(dyedOutDcs.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));
  const greyReturnTotalKg = round2(greyReturnDcs.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));
  const processReturnTotalKg = round2(processReturnDcs.reduce((s, r) => s + (Number(r.qtyKg) || 0), 0));

  return {
    order: order ? {
      orderNo: Number(order.refno) || 0,
      designNo,
      partyName: cleanStr(order.pnam) || '-',
      fabricType: cleanStr(order.Fabric_type) || 'Grey',
      quality: cleanStr(order.Qlty) || '',
      orderMtrs: round2(order.orderMtrs || order.qty),
      poDate: formatDate(order.refdt),
      targetDate: formatDate(order.Pcom_dt),
      merchandiser: cleanStr(order.Merchandiser) || '-',
      orderTakenBy: cleanStr(order.orderTakenBy) || '-'
    } : { designNo },
    summary: {
      requiredKg: reqTotalKg,
      greyOutwardKg: greyOutTotalKg,
      greyReturnKg: greyReturnTotalKg,
      greyToDyeingKg,
      dyedInwardKg: dyedInTotalKg,
      dyedShortKg: dyedShortTotalKg,
      dyeingPendingKg: greyToDyeingKg > 0 ? Math.max(0, round2(greyToDyeingKg - dyedInTotalKg)) : 0,
      dyedOutwardKg: dyedOutTotalKg,
      dyedReturnKg: processReturnTotalKg,
      dyedStoreBalanceKg: (dyedInTotalKg > 0 || dyedOutTotalKg > 0)
        ? round2(dyedInTotalKg - dyedOutTotalKg + processReturnTotalKg)
        : 0
    },
    greyDestinations: groupByType(greyOutDcs, 'deliveryType'),
    dyedDestinations: groupByType(dyedOutDcs, 'deliveryType'),
    requirements: reqRows.map(r => ({
      sno: r.Sno,
      yarnType: r.Ytype,
      yarnName: r.Ynam,
      color: r.DSColor || 'Greige',
      orderMtr: round2(r.Order_Mtr),
      reqKg: round2(r.Req_kg)
    })),
    greyOutwardDcs: greyOutDcs,
    dyedInwardDcs: dyedInwardDcs,
    dyedOutwardDcs: dyedOutDcs,
    returns: [
      ...greyReturnDcs.map(r => ({ ...r, poNo: cleanStr(r.poNo) || '-', category: 'Greige Return' })),
      ...processReturnDcs.map(r => ({
        refno: r.Dly_Dcno,
        dcDate: r.dcDate,
        returnFrom: r.receivedType,
        mode: r.receivedMode,
        partyName: r.partyName,
        poNo: cleanStr(r.poNo) || '-',
        yarnCount: r.yarnCount,
        color: r.color,
        lotNo: r.lotNo,
        qtyKg: r.qtyKg,
        remarks: r.remarks,
        category: 'Dyed Return'
      }))
    ],
    poDetails: {
      dyeing: groupDyeingPos(dyeingPoRows),
      warping: groupWarpingPos(warpingPoRows),
      weaving: groupWeavingPos(weavingPoRows)
    },
    poBills: {
      dyeing: groupDeptBills(dyeingBillRows, 'dyeing'),
      warping: groupDeptBills(warpingBillRows, 'warping'),
      weaving: groupDeptBills(weavingBillRows, 'weaving')
    },
    ...(() => {
      const cleanLoom = (v) => {
        let s = String(v ?? '');
        for (let i = 0; i < 4; i++) {
          const next = s.replace(/&amp;/gi, '&').replace(/&nbsp;/gi, ' ');
          if (next === s) break;
          s = next;
        }
        s = s.trim();
        return s && s !== '-' ? s : '';
      };
      const entrySet = new Set();
      let totalMtrs = 0;
      let deliveredBeams = 0;
      let allottedBeams = 0;
      let unallottedBeams = 0;
      const beamReceived = (beamReceivedRows || []).map(b => {
        const entryKey = `${cleanStr(b.year_id)}|${b.refno}`;
        entrySet.add(entryKey);
        const mtrs = round2(b.mtrs);
        totalMtrs = round2(totalMtrs + mtrs);
        const dely = Number(b.dely) ? 1 : 0;
        const weaOrdNo = cleanStr(b.weaOrdNo);
        const hasWeaver = Boolean(weaOrdNo && weaOrdNo !== '-');
        if (dely) deliveredBeams += 1;
        else if (hasWeaver) allottedBeams += 1;
        else unallottedBeams += 1;
        return {
          year_id: cleanStr(b.year_id),
          refno: b.refno,
          refDate: b.refDate || '-',
          ordNo: cleanStr(b.ordNo) || '-',
          weaOrdNo: hasWeaver ? weaOrdNo : '-',
          beamType: cleanStr(b.beamType) === '-' ? '' : cleanStr(b.beamType),
          sizingParty: cleanStr(b.sizingParty) || '-',
          setNo: cleanStr(b.setNo),
          sizDc: cleanStr(b.sizDc) || '-',
          sizDcDate: b.sizDcDate || '-',
          yarnCount: cleanStr(b.yarnCount) || '-',
          warpEnds: Number(b.warpEnds) || 0,
          warpMtrs: round2(b.warpMtrs),
          beamNo: cleanStr(b.beamNo) || '-',
          mtrs,
          btype: cleanStr(b.btype) || '-',
          dely,
          status: dely ? 'Delivered' : (hasWeaver ? 'Allotted' : 'In Store'),
          weaver: cleanStr(b.weaver) === '-' ? '' : cleanStr(b.weaver),
          weaDcNo: Number(b.weaDcNo) || 0,
          weaDcDate: b.weaDcDate || '',
          loomNo: cleanLoom(b.loomNo),
          loadDate: b.loadDate || '',
          remark: cleanStr(b.remark),
          userName: cleanStr(b.userName)
        };
      });
      return {
        beamReceived,
        beamSummary: {
          totalBeams: beamReceived.length,
          totalEntries: entrySet.size,
          totalMtrs,
          deliveredBeams,
          allottedBeams,
          unallottedBeams
        }
      };
    })()
  };
}

function groupDeptBills(rows, billType) {
  const map = new Map();
  for (const r of rows || []) {
    const key = `${cleanStr(r.year_id)}|${r.Refno}`;
    if (!map.has(key)) {
      const gst = round2((Number(r.cgstAmt) || 0) + (Number(r.sgstAmt) || 0) + (Number(r.igstAmt) || 0));
      map.set(key, {
        billType,
        refno: r.Refno,
        yearId: cleanStr(r.year_id),
        poNo: cleanStr(r.poNo),
        billNo: cleanStr(r.billNo) || `REF-${r.Refno}`,
        billDate: r.billDate || '-',
        partyName: cleanStr(r.partyName) || '-',
        partyDcNo: cleanStr(r.partyDcNo || r.dcNos || r.lotNo),
        ratePer: cleanStr(r.ratePer),
        counts: new Set(),
        colors: new Set(),
        rates: new Set(),
        qty: 0,
        okMtr: 0,
        billMtr: Number(r.billMtr) || 0,
        lineAmt: 0,
        grsAmt: round2(r.grsAmt),
        lessAmt: round2(r.lessAmt),
        othAmt: round2(r.othAmt),
        taxVal: round2(r.taxVal),
        gstAmt: gst,
        tdsAmt: round2(r.tdsAmt),
        nettAmt: round2(r.nettAmt),
        totPayAmt: round2(r.totPayAmt),
        billPass: Boolean(r.billPass),
        remark: cleanStr(r.remark),
        lineCount: 0
      });
    }
    const g = map.get(key);
    g.lineCount += 1;
    g.lineAmt = round2(g.lineAmt + (Number(r.amt) || 0));
    if (Number(r.rate) > 0) g.rates.add(round2(r.rate));
    if (billType === 'dyeing') {
      g.qty = round2(g.qty + (Number(r.qtyKg) || 0));
      if (cleanStr(r.yarnCount)) g.counts.add(cleanStr(r.yarnCount));
      if (cleanStr(r.color)) g.colors.add(cleanStr(r.color));
    } else if (billType === 'warping') {
      g.qty = round2(g.qty + (Number(r.sizMtrs) || 0));
      if (cleanStr(r.yarnCount)) g.counts.add(cleanStr(r.yarnCount));
    } else {
      g.okMtr = round2(g.okMtr + (Number(r.okMtr) || 0));
      g.qty = round2(g.okMtr);
    }
  }
  return Array.from(map.values()).map(g => ({
    billType: g.billType,
    refno: g.refno,
    yearId: g.yearId,
    poNo: g.poNo,
    billNo: g.billNo,
    billDate: g.billDate,
    partyName: g.partyName,
    refSub: g.partyDcNo,
    ratePer: g.ratePer,
    counts: Array.from(g.counts),
    colors: Array.from(g.colors),
    rates: Array.from(g.rates),
    qty: g.qty,
    billMtr: round2(g.billMtr),
    lineAmt: g.lineAmt,
    grsAmt: g.grsAmt,
    lessAmt: g.lessAmt,
    othAmt: g.othAmt,
    taxVal: g.taxVal,
    gstAmt: g.gstAmt,
    tdsAmt: g.tdsAmt,
    nettAmt: g.nettAmt,
    totPayAmt: g.totPayAmt,
    billPass: g.billPass,
    remark: g.remark,
    lineCount: g.lineCount
  }));
}

function cleanQuoted(v) {
  return cleanStr(v).replace(/^'+|'+$/g, '');
}

function groupDyeingPos(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const key = cleanStr(r.poNo) || `REF-${r.Refno}`;
    if (!map.has(key)) {
      map.set(key, {
        poType: 'dyeing',
        poNo: key,
        yearId: cleanStr(r.year_id),
        refno: r.Refno,
        orgSh: r.orgSh,
        poDate: r.poDate || '-',
        actDate: r.actDate || '-',
        ordAgainst: r.ordAgainst,
        partyName: r.partyName || '-',
        designNo: r.designNo,
        buyerName: r.buyerName,
        fabricName: r.fabricName,
        payTerms: r.payTerms,
        merchandiser: r.merchandiser,
        certiType: r.certiType,
        azoFree: r.azoFree,
        dry: r.dry,
        wet: r.wet,
        fastness: r.fastness,
        apeNpe: r.apeNpe,
        shadeChg: r.shadeChg,
        decharge: r.decharge,
        pcpFree: r.pcpFree,
        staining: r.staining,
        dutyName: r.dutyName,
        grsAmt: round2(r.grsAmt),
        othAmt: round2(r.othAmt),
        lessAmt: round2(r.lessAmt),
        taxVal: round2(r.taxVal),
        cgstPct: Number(r.cgstPct) || 0,
        sgstPct: Number(r.sgstPct) || 0,
        igstPct: Number(r.igstPct) || 0,
        cgstAmt: round2(r.cgstAmt),
        sgstAmt: round2(r.sgstAmt),
        igstAmt: round2(r.igstAmt),
        nettAmt: round2(r.nettAmt),
        remark: r.remark,
        completed: Boolean(r.completed),
        approved: Boolean(r.approved),
        approvedBy: r.approvedBy,
        approvedOn: r.approvedOn || '',
        userName: r.userName,
        totalQtyKg: 0,
        totalOrdQtyKg: 0,
        items: []
      });
    }
    const g = map.get(key);
    g.totalQtyKg = round2(g.totalQtyKg + (Number(r.totQty) || 0));
    g.totalOrdQtyKg = round2(g.totalOrdQtyKg + (Number(r.wrpOrdQty) || 0) + (Number(r.wftOrdQty) || 0));
    g.items.push({
      ynType: r.ynType,
      yarnCount: r.yarnCount,
      actYarnCount: r.actYarnCount,
      color: r.color,
      mill: r.mill,
      unit: r.unit,
      wrpQty: round2(r.wrpQty),
      wftQty: round2(r.wftQty),
      totQty: round2(r.totQty),
      wrpOrdQty: round2(r.wrpOrdQty),
      wftOrdQty: round2(r.wftOrdQty),
      tolPct: Number(r.tolPct) || 0,
      rate: round2(r.rate),
      amt: round2(r.amt)
    });
  }
  return Array.from(map.values());
}

function groupWarpingPos(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const key = cleanStr(r.poNo) || `REF-${r.refno}`;
    if (!map.has(key)) {
      map.set(key, {
        poType: 'warping',
        poNo: key,
        yearId: cleanStr(r.year_id),
        refno: r.refno,
        orgSh: r.orgSh,
        poDate: r.poDate || '-',
        cmpDate: r.cmpDate || '-',
        actDate: r.actDate || '-',
        ordAgainst: r.ordAgainst,
        ordType: r.ordType,
        partyName: r.partyName || '-',
        designNo: r.designNo,
        ibpoNo: cleanQuoted(r.ibpoNo),
        buyerName: r.buyerName,
        fabricName: r.fabricName,
        payTerms: r.payTerms,
        merchandiser: r.merchandiser,
        certiType: r.certiType,
        reed: Number(r.reed) || 0,
        pick: Number(r.pick) || 0,
        width: Number(r.width) || 0,
        fabWidth: Number(r.fabWidth) || 0,
        weftWidth: Number(r.weftWidth) || 0,
        warpEnds: Number(r.warpEnds) || 0,
        weftEnds: Number(r.weftEnds) || 0,
        warpMtrs: round2(r.warpMtrs),
        weftMtrs: round2(r.weftMtrs),
        loomType: r.loomType,
        dutyName: r.dutyName,
        grsAmt: round2(r.grsAmt),
        othAmt: round2(r.othAmt),
        lessAmt: round2(r.lessAmt),
        taxVal: round2(r.taxVal),
        cgstPct: Number(r.cgstPct) || 0,
        sgstPct: Number(r.sgstPct) || 0,
        igstPct: Number(r.igstPct) || 0,
        cgstAmt: round2(r.cgstAmt),
        sgstAmt: round2(r.sgstAmt),
        igstAmt: round2(r.igstAmt),
        nettAmt: round2(r.nettAmt),
        remark: r.remark,
        completed: Boolean(r.completed),
        approved: Boolean(r.approved),
        approvedBy: r.approvedBy,
        approvedOn: r.approvedOn || '',
        userName: r.userName,
        totalKg: 0,
        totalBeams: 0,
        items: []
      });
    }
    const g = map.get(key);
    g.totalKg = round2(g.totalKg + (Number(r.totKgs) || 0));
    g.totalBeams += Number(r.totBeam) || 0;
    g.items.push({
      yType: r.yType,
      yarnCount: r.yarnCount,
      weaverName: r.weaverName,
      beam: Number(r.beam) || 0,
      totBeam: Number(r.totBeam) || 0,
      totKgs: round2(r.totKgs),
      rate: round2(r.rate),
      ratePer: r.ratePer,
      amt: round2(r.amt)
    });
  }
  return Array.from(map.values());
}

function groupWeavingPos(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const key = `${r.cNo}`;
    const mapKey = `${cleanStr(r.year_id)}|${key}|${cleanStr(r.designNo)}`;
    if (!map.has(mapKey)) {
      map.set(mapKey, {
        poType: 'weaving',
        poNo: key,
        yearId: cleanStr(r.year_id),
        orgSh: r.orgSh,
        poDate: r.poDate || '-',
        partyName: r.partyName || '-',
        designNo: r.designNo,
        buyerName: r.buyerName,
        buyerPo: r.buyerPo,
        buyerPoDate: r.buyerPoDate || '-',
        construction: r.construction,
        agentName: r.agentName,
        warpMtr: round2(r.warpMtr),
        warpIssue: round2(r.warpIssue),
        crimp: Number(r.crimp) || 0,
        shrinkage: Number(r.shrinkage) || 0,
        orderMtr: round2(r.orderMtr),
        warpWidth: Number(r.warpWidth) || 0,
        weftWidth: Number(r.weftWidth) || 0,
        fabWidth: Number(r.fabWidth) || 0,
        onClothWidth: Number(r.onClothWidth) || 0,
        onLoomReed: Number(r.onLoomReed) || 0,
        pickOnTable: Number(r.pickOnTable) || 0,
        warpEnds: Number(r.warpEnds) || 0,
        coolyType: r.coolyType,
        coolyMtr: round2(r.coolyMtr),
        coolyPick: round2(r.coolyPick),
        loomType: r.loomType,
        note: r.note,
        completed: Boolean(r.completed),
        approved: Boolean(r.approved),
        approvedBy: r.approvedBy,
        approvedOn: r.approvedOn || '',
        orderCom: Boolean(r.orderCom),
        orderComBy: r.orderComBy,
        orderComRemarks: r.orderComRemarks,
        orderComOn: r.orderComOn || '',
        userName: r.userName,
        totalTkg: 0,
        totalRkg: 0,
        totalHanKg: 0,
        items: []
      });
    }
    const g = map.get(mapKey);
    g.totalTkg = round2(g.totalTkg + (Number(r.tkg) || 0));
    g.totalRkg = round2(g.totalRkg + (Number(r.rkg) || 0));
    g.totalHanKg = round2(g.totalHanKg + (Number(r.hanKg) || 0));
    g.items.push({
      sno: r.sno,
      yType: r.yType,
      yarnCount: r.yarnCount,
      color: r.color,
      ends: Number(r.ends) || 0,
      yarnForm: r.yarnForm,
      tkg: round2(r.tkg),
      hanKg: round2(r.hanKg),
      rkg: round2(r.rkg)
    });
  }
  return Array.from(map.values());
}

/**
 * Fallback single-PO lookup (strictly read-only) when a DC references a PO outside the current design.
 */
async function getPoDetail(poType, poNo, designNo = '') {
  const type = cleanStr(poType).toLowerCase();
  const po = cleanStr(poNo);
  const dn = cleanStr(designNo);
  if (!po || po === '-') return null;

  if (type === 'dyeing') {
    const rows = await executeReadOnlyQuery(`
      SELECT
        year_id, Refno, LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
        LTRIM(RTRIM(ISNULL(OrdAga, ''))) AS ordAgainst,
        CONVERT(varchar(10), podt, 120) AS poDate,
        CONVERT(varchar(10), acdt, 120) AS actDate,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(buyername, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(PayTerms, ''))) AS payTerms,
        LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(Certi_type, ''))) AS certiType,
        LTRIM(RTRIM(ISNULL(AzoFree, ''))) AS azoFree,
        LTRIM(RTRIM(ISNULL(Dry, ''))) AS dry,
        LTRIM(RTRIM(ISNULL(Wet, ''))) AS wet,
        LTRIM(RTRIM(ISNULL(Fastness, ''))) AS fastness,
        LTRIM(RTRIM(ISNULL(ApeNpe, ''))) AS apeNpe,
        LTRIM(RTRIM(ISNULL(ShadeChg, ''))) AS shadeChg,
        LTRIM(RTRIM(ISNULL(Decharge, ''))) AS decharge,
        LTRIM(RTRIM(ISNULL(PcpFree, ''))) AS pcpFree,
        LTRIM(RTRIM(ISNULL(Staining, ''))) AS staining,
        LTRIM(RTRIM(ISNULL(YnType, ''))) AS ynType,
        LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(ActYcnt, ''))) AS actYarnCount,
        LTRIM(RTRIM(ISNULL(col, ''))) AS color,
        LTRIM(RTRIM(ISNULL(Mill, ''))) AS mill,
        LTRIM(RTRIM(ISNULL(Unit, ''))) AS unit,
        ISNULL(WrpQty, 0) AS wrpQty, ISNULL(WftQty, 0) AS wftQty, ISNULL(TotQty, 0) AS totQty,
        ISNULL(Tole, 0) AS tolPct,
        ISNULL(WrpOrdQty, 0) AS wrpOrdQty, ISNULL(WftOrdQty, 0) AS wftOrdQty,
        ISNULL(Rate, 0) AS rate, ISNULL(Amt, 0) AS amt,
        LTRIM(RTRIM(ISNULL(Duty_Nam, ''))) AS dutyName,
        ISNULL(GrsAmt, 0) AS grsAmt, ISNULL(oth, 0) AS othAmt, ISNULL(Less, 0) AS lessAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(cgst, 0) AS cgstPct, ISNULL(sgst, 0) AS sgstPct, ISNULL(igst, 0) AS igstPct,
        ISNULL(cgst_amt, 0) AS cgstAmt, ISNULL(sgst_amt, 0) AS sgstAmt, ISNULL(igst_amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark,
        ISNULL(com, 0) AS completed,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        ISNULL(Approved, 0) AS approved,
        LTRIM(RTRIM(ISNULL(Approved_By, ''))) AS approvedBy,
        CONVERT(varchar(10), Approved_On, 120) AS approvedOn
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order
      WHERE OrdNo = @po
      ORDER BY ycnt ASC, col ASC
    `, { po });
    return groupDyeingPos(rows)[0] || null;
  }

  if (type === 'warping' || type === 'sizing' || type === 'warping/sizing') {
    const rows = await executeReadOnlyQuery(`
      SELECT
        year_id, refno, LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
        CONVERT(varchar(10), podt, 120) AS poDate,
        CONVERT(varchar(10), CmpDt, 120) AS cmpDate,
        CONVERT(varchar(10), acdt, 120) AS actDate,
        LTRIM(RTRIM(ISNULL(OrdAga, ''))) AS ordAgainst,
        LTRIM(RTRIM(ISNULL(OrdType, ''))) AS ordType,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(IBPONo, ''))) AS ibpoNo,
        LTRIM(RTRIM(ISNULL(buyername, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(PayTerms, ''))) AS payTerms,
        LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(Certi_type, ''))) AS certiType,
        ISNULL(Reed, 0) AS reed, ISNULL(Pick, 0) AS pick,
        ISNULL(Wid, 0) AS width, ISNULL(FabWid, 0) AS fabWidth, ISNULL(WeftWid, 0) AS weftWidth,
        ISNULL(WarpEnds, 0) AS warpEnds, ISNULL(WeftEnds, 0) AS weftEnds,
        ISNULL(WarpMtrs, 0) AS warpMtrs, ISNULL(WeftMtrs, 0) AS weftMtrs,
        LTRIM(RTRIM(ISNULL(LoomType, ''))) AS loomType,
        LTRIM(RTRIM(ISNULL(Ytype, ''))) AS yType,
        LTRIM(RTRIM(ISNULL(Ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(Wnam, ''))) AS weaverName,
        ISNULL(Beam, 0) AS beam, ISNULL(TotBeam, 0) AS totBeam, ISNULL(TotKgs, 0) AS totKgs,
        ISNULL(Rate, 0) AS rate,
        LTRIM(RTRIM(ISNULL(Rate_Per, ''))) AS ratePer,
        ISNULL(Amt, 0) AS amt,
        LTRIM(RTRIM(ISNULL(Duty_Nam, ''))) AS dutyName,
        ISNULL(GrsAmt, 0) AS grsAmt, ISNULL(oth, 0) AS othAmt, ISNULL(Less, 0) AS lessAmt,
        ISNULL(Tax_Val, 0) AS taxVal,
        ISNULL(cgst, 0) AS cgstPct, ISNULL(sgst, 0) AS sgstPct, ISNULL(igst, 0) AS igstPct,
        ISNULL(cgst_amt, 0) AS cgstAmt, ISNULL(sgst_amt, 0) AS sgstAmt, ISNULL(igst_amt, 0) AS igstAmt,
        ISNULL(NettAmt, 0) AS nettAmt,
        LTRIM(RTRIM(ISNULL(Remark, ''))) AS remark,
        ISNULL(com, 0) AS completed,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        ISNULL(Approved, 0) AS approved,
        LTRIM(RTRIM(ISNULL(Approved_By, ''))) AS approvedBy,
        CONVERT(varchar(10), Approved_On, 120) AS approvedOn
      FROM Dinesh_Weaving_ERP.dbo.WarpSizing_Order
      WHERE OrdNo = @po
      ORDER BY GrdSno ASC
    `, { po });
    return groupWarpingPos(rows)[0] || null;
  }

  if (type === 'weaving' || type === 'weaver') {
    const cno = Number(po);
    if (!Number.isInteger(cno)) return null;
    const rows = await executeReadOnlyQuery(`
      SELECT
        Year_id AS year_id, CNo AS cNo,
        CONVERT(varchar(10), OrDt, 120) AS poDate,
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(Buyer_Name, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Buyer_po, ''))) AS buyerPo,
        CONVERT(varchar(10), Buyer_POdt, 120) AS buyerPoDate,
        LTRIM(RTRIM(ISNULL(Construction, ''))) AS construction,
        LTRIM(RTRIM(ISNULL(Agent_Name, ''))) AS agentName,
        ISNULL(Warp_Mtr, 0) AS warpMtr, ISNULL(Warp_Issu, 0) AS warpIssue,
        ISNULL(Crimp, 0) AS crimp, ISNULL(Shrinkage, 0) AS shrinkage,
        ISNULL(Order_Mtr, 0) AS orderMtr,
        ISNULL(Warp_Width, 0) AS warpWidth, ISNULL(Weft_Width, 0) AS weftWidth,
        ISNULL(Fabwidth, 0) AS fabWidth, ISNULL(on_cloth_with, 0) AS onClothWidth,
        ISNULL(onloomread, 0) AS onLoomReed, ISNULL(pickontable, 0) AS pickOnTable,
        ISNULL(wrpend, 0) AS warpEnds,
        LTRIM(RTRIM(ISNULL(CoolyType, ''))) AS coolyType,
        ISNULL(Cooly_Mtr, 0) AS coolyMtr, ISNULL(Cooly_Pick, 0) AS coolyPick,
        LTRIM(RTRIM(ISNULL(Loomtype, ''))) AS loomType,
        LTRIM(RTRIM(ISNULL(Note, ''))) AS note,
        ISNULL(Sno, 0) AS sno,
        LTRIM(RTRIM(ISNULL(YType, ''))) AS yType,
        LTRIM(RTRIM(ISNULL(ycnt, ''))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(Ycolor, ''))) AS color,
        ISNULL(Ends, 0) AS ends,
        LTRIM(RTRIM(ISNULL(Yntyp, ''))) AS yarnForm,
        ISNULL(Tkg, 0) AS tkg, ISNULL(Hankg, 0) AS hanKg, ISNULL(Rkg, 0) AS rkg,
        ISNULL(Com, 0) AS completed,
        LTRIM(RTRIM(ISNULL(username, ''))) AS userName,
        ISNULL(Approved, 0) AS approved,
        LTRIM(RTRIM(ISNULL(Approved_By, ''))) AS approvedBy,
        CONVERT(varchar(10), Approved_On, 120) AS approvedOn,
        ISNULL(Order_Com, 0) AS orderCom,
        LTRIM(RTRIM(ISNULL(Order_Com_By, ''))) AS orderComBy,
        LTRIM(RTRIM(ISNULL(Order_Com_Remarks, ''))) AS orderComRemarks,
        CONVERT(varchar(10), Order_Com_On, 120) AS orderComOn
      FROM Dinesh_Weaving_ERP.dbo.Vendor_Order
      WHERE CNo = @cno
        ${dn ? 'AND DesignNo = @dn' : ''}
      ORDER BY OrDt DESC, Sno ASC
    `, dn ? { cno, dn } : { cno });
    return groupWeavingPos(rows)[0] || null;
  }

  return null;
}

module.exports = {
  getYarnDepartmentSummary,
  loadYarnAggSnapshot,
  filterAndSortYarnOrders,
  getDesignYarnDetail,
  getPoDetail,
  getStorePurchaseInwardDcs
};
