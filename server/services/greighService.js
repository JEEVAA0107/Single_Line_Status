const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe, getCached } = require('../utils/cache');
const GREIGH_AGG_FRESH_MS = 3 * 60 * 1000;
const GREIGH_AGG_STALE_MS = 30 * 60 * 1000;

function indexRowsByKey(rows, keyField) {
  const m = new Map();
  for (const r of rows) {
    const k = cleanStr(r[keyField]);
    if (!k) continue;
    let arr = m.get(k);
    if (!arr) { arr = []; m.set(k, arr); }
    arr.push(r);
  }
  return m;
}

async function loadGreighAggSnapshot(forceRefresh = false) {
  return fetchWithDedupe('greigh:aggSnapshot:all', GREIGH_AGG_FRESH_MS, GREIGH_AGG_STALE_MS, async () => {
    const [inwRows, inspRows, outRows, salesRows, trfRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))) AS inwType,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT refno) AS dcs,
          COUNT(*) AS pcs,
          MAX(Inwdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))), LTRIM(RTRIM(ISNULL(yname, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          ISNULL(SUM(mtr), 0) AS inspMtr,
          ISNULL(SUM(Chkmtr), 0) AS checkedMtr,
          ISNULL(SUM(Okmtr), 0) AS okMtr,
          ISNULL(SUM(Rtn_Mtr), 0) AS rtnMtr,
          ISNULL(SUM(Bitmtr), 0) AS bitMtr,
          ISNULL(SUM(Sh_ex), 0) AS shExMtr
        FROM Dinesh_Weaving_ERP.dbo.Grey_Inspection
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))) AS dcType,
          LTRIM(RTRIM(ISNULL(Process_type, ''))) AS procType,
          LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT Dcno) AS dcs,
          COUNT(*) AS pcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))), LTRIM(RTRIM(ISNULL(Process_type, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(Designno)) AS DN,
          LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT GRANo) AS dcs,
          ISNULL(SUM(Tobale), 0) AS bales,
          MAX(GRADt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_GRA
        WHERE Designno IS NOT NULL
        GROUP BY LTRIM(RTRIM(Designno)), LTRIM(RTRIM(ISNULL(Party_Name, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(inward_Designno)) AS fromDesign,
          LTRIM(RTRIM(DesignNo)) AS toDesign,
          LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT Dcno) AS dcs,
          COUNT(*) AS pcs
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE ISNULL(LTRIM(RTRIM(inward_Designno)), '') <> ''
          AND ISNULL(LTRIM(RTRIM(DesignNo)), '') <> ''
          AND LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))
        GROUP BY LTRIM(RTRIM(inward_Designno)), LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Dc_type, '')))
      `)
    ]);
    return {
      inwMap: indexRowsByKey(inwRows, 'DN'),
      inspMap: new Map(inspRows.map(r => [cleanStr(r.DN), r])),
      outMap: indexRowsByKey(outRows, 'DN'),
      salesMap: indexRowsByKey(salesRows, 'DN'),
      trfInMap: indexRowsByKey(trfRows, 'toDesign'),
      trfOutMap: indexRowsByKey(trfRows, 'fromDesign')
    };
  }, forceRefresh);
}
const {
  fetchMatchedBaseRows,
  loadAllBpOrdersSnapshot,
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

function aggregatePartyMap(partyMap) {
  if (!partyMap || partyMap.size === 0) return [];
  return Array.from(partyMap.entries())
    .map(([name, info]) => ({
      name,
      mtr: round2(info.mtr),
      dcCount: info.dcCount,
      pcs: info.pcs || 0
    }))
    .sort((a, b) => b.mtr - a.mtr);
}

function buildSourceList(map, labelFn) {
  if (!map || map.size === 0) return [];
  return Array.from(map.entries())
    .map(([type, entry]) => ({
      type,
      label: labelFn ? labelFn(type) : type,
      mtr: round2(entry.mtr),
      dcCount: entry.dcCount,
      pcs: entry.pcs || 0,
      processTypes: entry.processTypes ? Array.from(entry.processTypes).slice(0, 5) : [],
      parties: aggregatePartyMap(entry.parties)
    }))
    .sort((a, b) => b.mtr - a.mtr);
}

function inwTypeLabel(t) {
  const s = cleanStr(t);
  if (s === 'Vendor') return 'Weaving (Vendor)';
  if (s === 'Process_Return') return 'Process Return';
  return s || 'Other';
}

function outTypeLabel(t) {
  const s = cleanStr(t);
  if (s === 'Process Delivery') return 'Processing Mill';
  if (s === 'Grey Sales (GRA)') return 'Grey Sales (GRA)';
  return s || 'Other';
}

function classifyGreighFlow(rec) {
  const hasInw = rec.totalInwardMtr > 0.01;
  const hasOut = rec.totalOutwardMtr > 0.01;
  const hasProc = rec.processDeliveryMtr > 0.01;
  const hasSales = rec.greySalesMtr > 0.01;

  if (!hasInw && !hasOut) {
    return { flowStage: 'NO_GREIGH', flowLabel: 'No Greigh Yet' };
  }
  if (hasInw && !hasOut) {
    return { flowStage: 'IN_STORE_WAITING', flowLabel: 'Greigh In Store' };
  }
  if (hasSales && !hasProc) {
    return { flowStage: 'GREY_SOLD', flowLabel: 'Grey Sales (GRA)' };
  }
  if (hasInw && hasOut && rec.greighBalanceMtr > 5) {
    return { flowStage: 'OUT_PARTIAL', flowLabel: 'Partial Outward' };
  }
  if (hasProc) {
    return { flowStage: 'SENT_TO_PROCESS', flowLabel: 'Sent to Processing' };
  }
  return { flowStage: 'TRANSFERRED_OUT', flowLabel: 'Transfer / Return' };
}

function addGroupedDest(destMap, typeKey, partyName, mtr, dcs, pcs, procType = '') {
  if (!destMap.has(typeKey)) {
    destMap.set(typeKey, { mtr: 0, dcCount: 0, pcs: 0, processTypes: new Set(), parties: new Map() });
  }
  const entry = destMap.get(typeKey);
  entry.mtr += mtr;
  entry.dcCount += dcs;
  entry.pcs += pcs;
  if (procType) entry.processTypes.add(procType);
  if (partyName) {
    const p = entry.parties.get(partyName) || { mtr: 0, dcCount: 0, pcs: 0 };
    p.mtr += mtr;
    p.dcCount += dcs;
    p.pcs += pcs;
    entry.parties.set(partyName, p);
  }
}

/**
 * Fetch BuyOrd_Posting metadata for DesignNos active in Greigh tables during [fromDate, toDate]
 */
async function fetchOrdersByGreighMovement(filters = {}) {
  const params = {};
  if (filters.fromDate) params.gFrom = filters.fromDate;
  if (filters.toDate) params.gTo = `${filters.toDate} 23:59:59`;

  const makeDateFilter = (col) => {
    const parts = ["ISNULL(DesignNo, '') <> ''"];
    if (filters.fromDate) parts.push(`${col} >= @gFrom`);
    if (filters.toDate) parts.push(`${col} <= @gTo`);
    if (!filters.fromDate && !filters.toDate) parts.push(`${col} >= DATEADD(DAY, -30, GETDATE())`);
    return parts.join(' AND ');
  };

  const makeTrfDateFilter = (col) => {
    const parts = ["ISNULL(LTRIM(RTRIM(inward_Designno)), '') <> ''", 'LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))'];
    if (filters.fromDate) parts.push(`${col} >= @gFrom`);
    if (filters.toDate) parts.push(`${col} <= @gTo`);
    if (!filters.fromDate && !filters.toDate) parts.push(`${col} >= DATEADD(DAY, -30, GETDATE())`);
    return parts.join(' AND ');
  };

  const dnRows = await executeReadOnlyQuery(`
    SELECT DISTINCT LTRIM(RTRIM(DesignNo)) AS DN FROM (
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw WHERE ${makeDateFilter('Inwdt')}
      UNION ALL
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery WHERE ${makeDateFilter('Dcdt')}
      UNION ALL
      SELECT inward_Designno AS DesignNo FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery WHERE ${makeTrfDateFilter('Dcdt')}
      UNION ALL
      SELECT Designno AS DesignNo FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_GRA WHERE ${makeDateFilter('GRADt').replace(/DesignNo/g, 'Designno')}
    ) U
  `, params);

  let dns = dnRows.map(r => cleanStr(r.DN)).filter(Boolean);
  if (dns.length === 0) return [];

  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    dns = dns.filter(d => d.toUpperCase().startsWith(cat));
  }
  if (filters.designQuery && cleanStr(filters.designQuery)) {
    const tokens = cleanStr(filters.designQuery).toLowerCase().split(/[\s,;]+/).filter(Boolean);
    dns = dns.filter(d => tokens.some(tok => d.toLowerCase().includes(tok)));
  }
  if (dns.length === 0) return [];

  const bpSnap = (await loadAllBpOrdersSnapshot(false)).data;
  const bpRows = [];
  for (const d of dns) {
    const arr = bpSnap.byDesign.get(d);
    if (arr) bpRows.push(...arr);
  }
  bpRows.sort((a, b) => (Number(b.refno) || 0) - (Number(a.refno) || 0));

  const hasOrderFilter = Boolean(
    (filters.merchandiser && filters.merchandiser !== 'All') ||
    (filters.partyName && filters.partyName !== 'All') ||
    (filters.fabricType && filters.fabricType !== 'All') ||
    (filters.orderTakenBy && filters.orderTakenBy !== 'All') ||
    (filters.orderSize && filters.orderSize !== 'ALL')
  );

  const bpMap = new Map();
  for (const r of bpRows) {
    const dn = cleanStr(r.Designno);
    if (!dn || bpMap.has(dn)) continue;

    if (filters.merchandiser && filters.merchandiser !== 'All' && cleanStr(r.Merchandiser) !== cleanStr(filters.merchandiser)) continue;
    if (filters.partyName && filters.partyName !== 'All' && cleanStr(r.pnam) !== cleanStr(filters.partyName)) continue;
    if (filters.fabricType && filters.fabricType !== 'All' && cleanStr(r.Fabric_type) !== cleanStr(filters.fabricType)) continue;
    if (filters.orderTakenBy && filters.orderTakenBy !== 'All') {
      const otb = cleanStr(r.orderTakenBy).toUpperCase();
      const target = cleanStr(filters.orderTakenBy).toUpperCase();
      if (target === 'RAGU') {
        if (!['RAGU', 'RADHAKRISHNAN', 'RANGANATHAN'].includes(otb)) continue;
      } else if (otb !== target) continue;
    }
    if (filters.orderSize && filters.orderSize !== 'ALL') {
      const m = Number(r.orderMtrs) || 0;
      const sz = cleanStr(filters.orderSize).toUpperCase();
      if (sz === 'BULK' && !(m > 500)) continue;
      if (sz === 'SAMPLE1' && !(m >= 0 && m <= 100)) continue;
      if (sz === 'SAMPLE2' && !(m > 100 && m <= 500)) continue;
    }
    bpMap.set(dn, r);
  }

  // Include direct stock/opening DesignNos active in Greigh tables even if absent from BuyOrd_Posting (unless order-specific filter applied)
  const out = Array.from(bpMap.values());
  if (!hasOrderFilter) {
    for (const dn of dns) {
      if (!bpMap.has(dn)) {
        out.push({
          refno: 0,
          refdt: null,
          Pcom_dt: null,
          pnam: 'Direct / Stock',
          Qlty: '',
          Designno: dn,
          qty: 0,
          orderMtrs: 0,
          Fabric_type: 'Grey',
          Merchandiser: '-',
          orderTakenBy: '-',
          Com: 0
        });
      }
    }
  }
  return out;
}

async function fetchSearchFallbackGreighOrders(filters = {}) {
  const q = cleanStr(filters.designQuery || filters.orderNo);
  if (!q) return [];
  const tokens = q.split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length === 0) return [];
  const params = {};
  const orClauses = tokens.map((tok, idx) => {
    const k = `gq${idx}`;
    params[k] = `%${tok}%`;
    return `(BP.Designno LIKE @${k} OR CAST(BP.refno AS VARCHAR(50)) LIKE @${k})`;
  });
  const rows = await executeReadOnlyQuery(`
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

  if (rows.length > 0) return rows;

  // Fallback directly on Vendor_Cloth_Inw / Cloth_Delivery DesignNo if not in BuyOrd_Posting
  const dnClauses = tokens.map((tok, idx) => `LTRIM(RTRIM(DesignNo)) LIKE @gq${idx}`).join(' OR ');
  const directDns = await executeReadOnlyQuery(`
    SELECT DISTINCT TOP 100 LTRIM(RTRIM(DesignNo)) AS DN FROM (
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw WHERE ${dnClauses}
      UNION ALL
      SELECT DesignNo FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery WHERE ${dnClauses}
    ) X
  `, params);
  return directDns.map(d => ({
    refno: 0,
    refdt: null,
    Pcom_dt: null,
    pnam: 'Direct / Stock',
    Qlty: '',
    Designno: cleanStr(d.DN),
    qty: 0,
    orderMtrs: 0,
    Fabric_type: 'Grey',
    Merchandiser: '-',
    orderTakenBy: '-',
    Com: 0
  }));
}

/**
 * Design-Wise Greigh Section Summary (Inward, Inspection, Outward, Grey Sales, Store Balance)
 */
async function getGreighSectionSummary({
  filters = {},
  dateScope = 'movement',
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const hasSearch = Boolean(cleanStr(filters.designQuery) || (filters.orderNo && filters.orderNo !== 'All' && filters.orderNo !== 'ALL'));

  let baseRows = [];
  if (dateScope === 'movement' && !hasSearch) {
    baseRows = await fetchOrdersByGreighMovement(filters);
  } else {
    const matched = await fetchMatchedBaseRows(filters, forceRefresh);
    baseRows = matched?.rows || [];
    if (hasSearch && baseRows.length === 0) {
      baseRows = await fetchSearchFallbackGreighOrders(filters);
    }
  }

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
      targetDate: formatDate(r.Pcom_dt),
      merchandiser: cleanStr(r.Merchandiser) || '-',
      orderTakenBy: cleanStr(r.orderTakenBy) || '-',
      // Greigh Inward (dbo.Vendor_Cloth_Inw)
      totalInwardMtr: 0,
      vendorInwMtr: 0,
      purchaseInwMtr: 0,
      processReturnMtr: 0,
      otherInwMtr: 0,
      inwDcCount: 0,
      inwPcsCount: 0,
      lastInwardDt: null,
      // Grey Checking (dbo.Grey_Inspection)
      inspMtr: 0,
      checkedMtr: 0,
      okMtr: 0,
      bitMtr: 0,
      inspRtnMtr: 0,
      shExMtr: 0,
      // Greigh Outward (dbo.Cloth_Delivery + dbo.Gry_Cloth_GRA)
      clothOutwardMtr: 0,
      processDeliveryMtr: 0,
      transferOutMtr: 0,
      returnOutMtr: 0,
      greySalesMtr: 0,
      totalOutwardMtr: 0,
      outDcCount: 0,
      outPcsCount: 0,
      lastOutwardDt: null,
      greighBalanceMtr: 0,
      designTransferInMtr: 0,
      designTransferOutMtr: 0,
      designTransfersIn: [],
      designTransfersOut: [],
      _inwSources: new Map(),
      _outTargets: new Map()
    });
  }

  const uniqueDns = Array.from(designMap.keys());
  let inwRows = [], inspRows = [], outRows = [], salesRows = [], trfInRows = [], trfOutRows = [];
  if (uniqueDns.length > 0 && (getCached('greigh:aggSnapshot:all', GREIGH_AGG_STALE_MS) || uniqueDns.length > 120)) {
    const snap = (await loadGreighAggSnapshot(false)).data;
    for (const dn of uniqueDns) {
      const iw = snap.inwMap.get(dn); if (iw) inwRows.push(...iw);
      const ip = snap.inspMap.get(dn); if (ip) inspRows.push(ip);
      const ot = snap.outMap.get(dn); if (ot) outRows.push(...ot);
      const sl = snap.salesMap.get(dn); if (sl) salesRows.push(...sl);
      const ti = snap.trfInMap.get(dn); if (ti) trfInRows.push(...ti);
      const to = snap.trfOutMap.get(dn); if (to) trfOutRows.push(...to);
    }
  } else if (uniqueDns.length > 0) {
    const tasks = [
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))) AS inwType,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT refno) AS dcs,
          COUNT(*) AS pcs,
          MAX(Inwdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
        WHERE DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))), LTRIM(RTRIM(ISNULL(yname, '')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          ISNULL(SUM(mtr), 0) AS inspMtr,
          ISNULL(SUM(Chkmtr), 0) AS checkedMtr,
          ISNULL(SUM(Okmtr), 0) AS okMtr,
          ISNULL(SUM(Rtn_Mtr), 0) AS rtnMtr,
          ISNULL(SUM(Bitmtr), 0) AS bitMtr,
          ISNULL(SUM(Sh_ex), 0) AS shExMtr
        FROM Dinesh_Weaving_ERP.dbo.Grey_Inspection
        WHERE DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS DN,
          LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))) AS dcType,
          LTRIM(RTRIM(ISNULL(Process_type, ''))) AS procType,
          LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT Dcno) AS dcs,
          COUNT(*) AS pcs,
          MAX(Dcdt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE DesignNo IN (${ph})
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))), LTRIM(RTRIM(ISNULL(Process_type, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, '')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(Designno)) AS DN,
          LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT GRANo) AS dcs,
          ISNULL(SUM(Tobale), 0) AS bales,
          MAX(GRADt) AS maxDt
        FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_GRA
        WHERE Designno IN (${ph})
        GROUP BY LTRIM(RTRIM(Designno)), LTRIM(RTRIM(ISNULL(Party_Name, '')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(DesignNo)) AS toDesign,
          LTRIM(RTRIM(inward_Designno)) AS fromDesign,
          LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT Dcno) AS dcs,
          COUNT(*) AS pcs
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE DesignNo IN (${ph})
          AND ISNULL(LTRIM(RTRIM(inward_Designno)), '') <> ''
          AND LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))
        GROUP BY LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(inward_Designno)), LTRIM(RTRIM(ISNULL(Dc_type, '')))
      `),
      () => queryByDesignChunks(uniqueDns, ph => `
        SELECT
          LTRIM(RTRIM(inward_Designno)) AS fromDesign,
          LTRIM(RTRIM(DesignNo)) AS toDesign,
          LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
          ISNULL(SUM(Mtr), 0) AS mtr,
          COUNT(DISTINCT Dcno) AS dcs,
          COUNT(*) AS pcs
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE inward_Designno IN (${ph})
          AND ISNULL(LTRIM(RTRIM(DesignNo)), '') <> ''
          AND LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))
        GROUP BY LTRIM(RTRIM(inward_Designno)), LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Dc_type, '')))
      `)
    ];
    [inwRows, inspRows, outRows, salesRows, trfInRows, trfOutRows] = await runWithConcurrency(tasks, 3);
  }

  for (const r of inwRows) {
    const rec = designMap.get(cleanStr(r.DN));
    if (!rec) continue;
    const t = cleanStr(r.inwType) || 'Vendor';
    const tl = t.toLowerCase();
    const mtr = Number(r.mtr) || 0;
    const dcs = Number(r.dcs) || 0;
    const pcs = Number(r.pcs) || 0;

    rec.totalInwardMtr += mtr;
    rec.inwDcCount += dcs;
    rec.inwPcsCount += pcs;
    if (r.maxDt && (!rec.lastInwardDt || new Date(r.maxDt) > new Date(rec.lastInwardDt))) {
      rec.lastInwardDt = r.maxDt;
    }

    if (tl === 'vendor') rec.vendorInwMtr += mtr;
    else if (tl === 'purchase') rec.purchaseInwMtr += mtr;
    else if (tl === 'process_return') rec.processReturnMtr += mtr;
    else rec.otherInwMtr += mtr;

    addGroupedDest(rec._inwSources, t, cleanStr(r.partyName), mtr, dcs, pcs);
  }

  for (const r of inspRows) {
    const rec = designMap.get(cleanStr(r.DN));
    if (!rec) continue;
    rec.inspMtr = round2(r.inspMtr);
    rec.checkedMtr = round2(r.checkedMtr);
    rec.okMtr = round2(r.okMtr);
    rec.inspRtnMtr = round2(r.rtnMtr);
    rec.bitMtr = round2(r.bitMtr);
    rec.shExMtr = round2(r.shExMtr);
  }

  for (const r of outRows) {
    const rec = designMap.get(cleanStr(r.DN));
    if (!rec) continue;
    const dcType = cleanStr(r.dcType) || 'Process Delivery';
    const dl = dcType.toLowerCase();
    const procType = cleanStr(r.procType);
    const mtr = Number(r.mtr) || 0;
    const dcs = Number(r.dcs) || 0;
    const pcs = Number(r.pcs) || 0;

    rec.clothOutwardMtr += mtr;
    rec.outDcCount += dcs;
    rec.outPcsCount += pcs;
    if (r.maxDt && (!rec.lastOutwardDt || new Date(r.maxDt) > new Date(rec.lastOutwardDt))) {
      rec.lastOutwardDt = r.maxDt;
    }

    if (dl === 'process delivery') rec.processDeliveryMtr += mtr;
    else if (dl.includes('transfer')) rec.transferOutMtr += mtr;
    else rec.returnOutMtr += mtr;

    addGroupedDest(rec._outTargets, dcType, cleanStr(r.partyName), mtr, dcs, pcs, procType);
  }

  for (const r of salesRows) {
    const rec = designMap.get(cleanStr(r.DN));
    if (!rec) continue;
    const mtr = Number(r.mtr) || 0;
    const dcs = Number(r.dcs) || 0;
    const bales = Number(r.bales) || 0;
    rec.greySalesMtr += mtr;
    rec.outDcCount += dcs;
    if (r.maxDt && (!rec.lastOutwardDt || new Date(r.maxDt) > new Date(rec.lastOutwardDt))) {
      rec.lastOutwardDt = r.maxDt;
    }
    addGroupedDest(rec._outTargets, 'Grey Sales (GRA)', cleanStr(r.partyName), mtr, dcs, bales);
  }

  for (const r of trfInRows) {
    const rec = designMap.get(cleanStr(r.toDesign));
    if (!rec) continue;
    const mtr = round2(r.mtr);
    rec.designTransferInMtr = round2(rec.designTransferInMtr + mtr);
    rec.designTransfersIn.push({
      fromDesign: cleanStr(r.fromDesign),
      dcType: cleanStr(r.dcType),
      mtr,
      dcCount: Number(r.dcs) || 0,
      pcs: Number(r.pcs) || 0
    });
  }

  for (const r of trfOutRows) {
    const rec = designMap.get(cleanStr(r.fromDesign));
    if (!rec) continue;
    const mtr = round2(r.mtr);
    rec.designTransferOutMtr = round2(rec.designTransferOutMtr + mtr);
    rec.designTransfersOut.push({
      toDesign: cleanStr(r.toDesign),
      dcType: cleanStr(r.dcType),
      mtr,
      dcCount: Number(r.dcs) || 0,
      pcs: Number(r.pcs) || 0
    });
  }

  const kpis = {
    totalDesigns: 0,
    totalOrderMtr: 0,
    totalInwardMtr: 0,
    vendorInwMtr: 0,
    purchaseInwMtr: 0,
    processReturnMtr: 0,
    otherInwMtr: 0,
    totalCheckedMtr: 0,
    totalOkMtr: 0,
    totalBitMtr: 0,
    totalInspRtnMtr: 0,
    totalOutwardMtr: 0,
    processDeliveryMtr: 0,
    transferOutMtr: 0,
    returnOutMtr: 0,
    greySalesMtr: 0,
    positiveBalanceMtr: 0,
    designTransferInMtr: 0,
    designTransferOutMtr: 0
  };

  const counts = {
    ALL: 0,
    VENDOR_INW: 0,
    PURCHASE_INW: 0,
    IN_STORE_WAITING: 0,
    PROCESS_DELIVERY: 0,
    GREY_SALES: 0,
    HAS_BALANCE: 0,
    HAS_RETURNS: 0,
    HAS_DESIGN_TRANSFER: 0,
    NO_GREIGH: 0
  };

  const items = [];
  for (const rec of designMap.values()) {
    rec.totalInwardMtr = round2(rec.totalInwardMtr);
    rec.vendorInwMtr = round2(rec.vendorInwMtr);
    rec.purchaseInwMtr = round2(rec.purchaseInwMtr);
    rec.processReturnMtr = round2(rec.processReturnMtr);
    rec.otherInwMtr = round2(rec.otherInwMtr);

    rec.clothOutwardMtr = round2(rec.clothOutwardMtr);
    rec.processDeliveryMtr = round2(rec.processDeliveryMtr);
    rec.transferOutMtr = round2(rec.transferOutMtr);
    rec.returnOutMtr = round2(rec.returnOutMtr);
    rec.greySalesMtr = round2(rec.greySalesMtr);
    rec.totalOutwardMtr = round2(rec.clothOutwardMtr + rec.greySalesMtr);
    rec.greighBalanceMtr = round2(rec.totalInwardMtr - rec.totalOutwardMtr);

    rec.inwardSources = buildSourceList(rec._inwSources, inwTypeLabel);
    rec.outwardTargets = buildSourceList(rec._outTargets, outTypeLabel);
    rec.lastInwardDate = formatDate(rec.lastInwardDt);
    rec.lastOutwardDate = formatDate(rec.lastOutwardDt);
    delete rec._inwSources;
    delete rec._outTargets;
    delete rec.lastInwardDt;
    delete rec.lastOutwardDt;

    const { flowStage, flowLabel } = classifyGreighFlow(rec);
    rec.flowStage = flowStage;
    rec.flowLabel = flowLabel;

    rec.designTransfersIn.sort((a, b) => b.mtr - a.mtr);
    rec.designTransfersOut.sort((a, b) => b.mtr - a.mtr);

    kpis.totalDesigns += 1;
    kpis.totalOrderMtr += rec.orderMtrs;
    kpis.totalInwardMtr += rec.totalInwardMtr;
    kpis.vendorInwMtr += rec.vendorInwMtr;
    kpis.purchaseInwMtr += rec.purchaseInwMtr;
    kpis.processReturnMtr += rec.processReturnMtr;
    kpis.otherInwMtr += rec.otherInwMtr;
    kpis.totalCheckedMtr += rec.checkedMtr;
    kpis.totalOkMtr += rec.okMtr;
    kpis.totalBitMtr += rec.bitMtr;
    kpis.totalInspRtnMtr += rec.inspRtnMtr;
    kpis.totalOutwardMtr += rec.totalOutwardMtr;
    kpis.processDeliveryMtr += rec.processDeliveryMtr;
    kpis.transferOutMtr += rec.transferOutMtr;
    kpis.returnOutMtr += rec.returnOutMtr;
    kpis.greySalesMtr += rec.greySalesMtr;
    if (rec.greighBalanceMtr > 0) kpis.positiveBalanceMtr += rec.greighBalanceMtr;
    kpis.designTransferInMtr += rec.designTransferInMtr;
    kpis.designTransferOutMtr += rec.designTransferOutMtr;

    counts.ALL += 1;
    if (rec.vendorInwMtr > 0) counts.VENDOR_INW += 1;
    if (rec.purchaseInwMtr > 0) counts.PURCHASE_INW += 1;
    if (rec.flowStage === 'IN_STORE_WAITING') counts.IN_STORE_WAITING += 1;
    if (rec.processDeliveryMtr > 0) counts.PROCESS_DELIVERY += 1;
    if (rec.greySalesMtr > 0) counts.GREY_SALES += 1;
    if (rec.greighBalanceMtr > 5) counts.HAS_BALANCE += 1;
    if (rec.processReturnMtr > 0 || rec.returnOutMtr > 0 || rec.inspRtnMtr > 0) counts.HAS_RETURNS += 1;
    if (rec.designTransfersIn.length > 0 || rec.designTransfersOut.length > 0) counts.HAS_DESIGN_TRANSFER += 1;
    if (rec.flowStage === 'NO_GREIGH') counts.NO_GREIGH += 1;

    items.push(rec);
  }

  for (const k of Object.keys(kpis)) {
    if (k !== 'totalDesigns') kpis[k] = round2(kpis[k]);
  }

  return {
    queryTimeMs: Date.now() - t0,
    totalMatched: items.length,
    kpis,
    counts,
    orders: items
  };
}

function orderMatchesMill(o, millName) {
  const m = cleanStr(millName).toUpperCase();
  if (!m || m === 'ALL') return true;
  const hitList = (arr) => (arr || []).some(s => (s.parties || []).some(p => cleanStr(p.name).toUpperCase() === m));
  return hitList(o.inwardSources) || hitList(o.outwardTargets);
}

async function getGreighMillOptions(forceRefresh = false) {
  const snapRes = await loadGreighAggSnapshot(forceRefresh);
  const snap = snapRes.data || {};
  const set = new Set();
  const addFromMap = (mp) => {
    if (!mp) return;
    for (const list of mp.values()) {
      for (const r of list) {
        const nm = cleanStr(r.partyName);
        if (nm && nm !== '-' && nm !== '0') set.add(nm);
      }
    }
  };
  addFromMap(snap.inwMap);
  addFromMap(snap.outMap);
  addFromMap(snap.salesMap);
  return { mills: Array.from(set).sort((a, b) => a.localeCompare(b)) };
}

function filterAndSortGreighOrders(payload, { greighFilter = 'ALL', millName = 'All', sortBy = 'activity_desc', limit = 300 } = {}) {
  const allRaw = payload?.orders || [];
  const hasMill = cleanStr(millName) && cleanStr(millName).toUpperCase() !== 'ALL';
  const all = hasMill ? allRaw.filter(o => orderMatchesMill(o, millName)) : allRaw;
  const f = cleanStr(greighFilter).toUpperCase();
  let filtered;

  if (f === 'VENDOR_INW') filtered = all.filter(o => o.vendorInwMtr > 0);
  else if (f === 'PURCHASE_INW') filtered = all.filter(o => o.purchaseInwMtr > 0);
  else if (f === 'IN_STORE_WAITING') filtered = all.filter(o => o.flowStage === 'IN_STORE_WAITING');
  else if (f === 'PROCESS_DELIVERY') filtered = all.filter(o => o.processDeliveryMtr > 0);
  else if (f === 'GREY_SALES') filtered = all.filter(o => o.greySalesMtr > 0);
  else if (f === 'HAS_BALANCE') filtered = all.filter(o => o.greighBalanceMtr > 5);
  else if (f === 'HAS_RETURNS') filtered = all.filter(o => o.processReturnMtr > 0 || o.returnOutMtr > 0 || o.inspRtnMtr > 0);
  else if (f === 'HAS_DESIGN_TRANSFER') filtered = all.filter(o => (o.designTransfersIn?.length || 0) > 0 || (o.designTransfersOut?.length || 0) > 0);
  else if (f === 'NO_GREIGH') filtered = all.filter(o => o.flowStage === 'NO_GREIGH');
  else filtered = all.slice();

  const sortMode = cleanStr(sortBy).toLowerCase();
  filtered.sort((a, b) => {
    if (sortMode === 'inward_desc') {
      return (b.totalInwardMtr - a.totalInwardMtr) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'outward_desc') {
      return (b.totalOutwardMtr - a.totalOutwardMtr) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'balance_desc') {
      return (b.greighBalanceMtr - a.greighBalanceMtr) || (b.totalInwardMtr - a.totalInwardMtr) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'latest_po') {
      return (b.orderNo - a.orderNo);
    }
    const aHas = (a.totalInwardMtr + a.totalOutwardMtr) > 0 ? 1 : 0;
    const bHas = (b.totalInwardMtr + b.totalOutwardMtr) > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    return ((b.totalInwardMtr + b.totalOutwardMtr) - (a.totalInwardMtr + a.totalOutwardMtr)) || (b.orderNo - a.orderNo);
  });

  const maxRows = Math.min(Number(limit) || 300, 1000);
  return {
    queryTimeMs: payload?.queryTimeMs || 0,
    totalMatched: filtered.length,
    returnedCount: Math.min(filtered.length, maxRows),
    kpis: payload?.kpis || {},
    counts: payload?.counts || {},
    orders: filtered.slice(0, maxRows)
  };
}

/**
 * Raw Cloth Reports Registers (Inward DCs from Vendor_Cloth_Inw / Outward DCs from Cloth_Delivery + Gry_Cloth_GRA)
 */
async function getGreighClothRegisters({
  direction = 'inward',
  fromDate = '',
  toDate = '',
  designQuery = '',
  partyName = '',
  subType = 'ALL',
  orderCategory = 'ALL',
  limit = 400
} = {}) {
  const t0 = Date.now();
  const maxRows = Math.min(Number(limit) || 400, 1000);
  const params = {};
  const tokens = cleanStr(designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);

  if (direction === 'outward') {
    const cConds = ["ISNULL(DesignNo, '') <> ''"];
    const gConds = ["ISNULL(Designno, '') <> ''"];
    if (tokens.length > 0) {
      const cOr = tokens.map((tok, i) => { params[`dq${i}`] = `%${tok}%`; return `(DesignNo LIKE @dq${i} OR Dcno_Yearid LIKE @dq${i} OR Lotno LIKE @dq${i})`; }).join(' OR ');
      const gOr = tokens.map((tok, i) => `(Designno LIKE @dq${i} OR CAST(GRANo AS VARCHAR(30)) LIKE @dq${i})`).join(' OR ');
      cConds.push(`(${cOr})`);
      gConds.push(`(${gOr})`);
    } else {
      if (fromDate) { params.fromDt = fromDate; cConds.push('Dcdt >= @fromDt'); gConds.push('GRADt >= @fromDt'); }
      if (toDate) { params.toDt = `${toDate} 23:59:59`; cConds.push('Dcdt <= @toDt'); gConds.push('GRADt <= @toDt'); }
      if (!fromDate && !toDate) { cConds.push('Dcdt >= DATEADD(DAY, -30, GETDATE())'); gConds.push('GRADt >= DATEADD(DAY, -30, GETDATE())'); }
    }
    if (orderCategory && orderCategory !== 'ALL') {
      const cat = cleanStr(orderCategory).toUpperCase();
      params.catPrefix = `${cat}%`;
      cConds.push('LTRIM(RTRIM(DesignNo)) LIKE @catPrefix');
      gConds.push('LTRIM(RTRIM(Designno)) LIKE @catPrefix');
    }
    if (partyName && partyName !== 'All') {
      params.pName = cleanStr(partyName);
      cConds.push('LTRIM(RTRIM(Vendor_Name)) = @pName');
      gConds.push('LTRIM(RTRIM(Party_Name)) = @pName');
    }

    const st = cleanStr(subType);
    const includeClothDly = st === 'ALL' || st !== 'Grey Sales (GRA)';
    const includeGra = st === 'ALL' || st === 'Grey Sales (GRA)';
    if (includeClothDly && st !== 'ALL') {
      params.dcType = st;
      cConds.push('LTRIM(RTRIM(ISNULL(Dc_type, \'\'))) = @dcType');
    }

    const [dlyRows, graRows] = await Promise.all([
      includeClothDly
        ? executeReadOnlyQuery(`
            SELECT TOP ${maxRows}
              Dcno,
              LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
              CONVERT(varchar(10), Dcdt, 120) AS outDate,
              Dcdt AS sortDt,
              LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))) AS dcType,
              LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
              LTRIM(RTRIM(ISNULL(V_Order, ''))) AS vOrder,
              LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
              LTRIM(RTRIM(DesignNo)) AS designNo,
              LTRIM(RTRIM(ISNULL(inward_Designno, ''))) AS fromDesign,
              LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
              LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
              MAX(ISNULL(Fwidth, 0)) AS width,
              COUNT(*) AS pcs,
              ISNULL(SUM(Mtr), 0) AS outMtr,
              MAX(LTRIM(RTRIM(ISNULL(Vehicle_No, '')))) AS vehicleNo,
              MAX(LTRIM(RTRIM(ISNULL(Tnam, '')))) AS transporter,
              MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
              MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName
            FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
            WHERE ${cConds.join(' AND ')}
            GROUP BY Dcno, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120), Dcdt,
                     LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))), LTRIM(RTRIM(ISNULL(Process_type, ''))),
                     LTRIM(RTRIM(ISNULL(V_Order, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, ''))),
                     LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(inward_Designno, ''))),
                     LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Fabric_Name, '')))
            ORDER BY Dcdt DESC, Dcno DESC
          `, params)
        : Promise.resolve([]),
      includeGra
        ? executeReadOnlyQuery(`
            SELECT TOP ${maxRows}
              GRANo AS Dcno,
              'GRA-' + CAST(GRANo AS VARCHAR(30)) AS dcNoFull,
              CONVERT(varchar(10), GRADt, 120) AS outDate,
              GRADt AS sortDt,
              'Grey Sales (GRA)' AS dcType,
              LTRIM(RTRIM(ISNULL(Bale_Type, 'Regular'))) AS processType,
              LTRIM(RTRIM(ISNULL(IBPO, ''))) AS vOrder,
              LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
              LTRIM(RTRIM(Designno)) AS designNo,
              '' AS fromDesign,
              LTRIM(RTRIM(ISNULL(Baleno, ''))) AS lotNo,
              LTRIM(RTRIM(ISNULL(Fabric_Qlty, ''))) AS fabricName,
              0 AS width,
              ISNULL(SUM(Tobale), 0) AS pcs,
              ISNULL(SUM(Mtr), 0) AS outMtr,
              MAX(LTRIM(RTRIM(ISNULL(Truck_no, '')))) AS vehicleNo,
              MAX(LTRIM(RTRIM(ISNULL(Tname, '')))) AS transporter,
              MAX(LTRIM(RTRIM(ISNULL(Remarks, '')))) AS remarks,
              '' AS userName
            FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_GRA
            WHERE ${gConds.join(' AND ')}
            GROUP BY GRANo, CONVERT(varchar(10), GRADt, 120), GRADt, LTRIM(RTRIM(ISNULL(Bale_Type, 'Regular'))),
                     LTRIM(RTRIM(ISNULL(IBPO, ''))), LTRIM(RTRIM(ISNULL(Party_Name, ''))),
                     LTRIM(RTRIM(Designno)), LTRIM(RTRIM(ISNULL(Baleno, ''))), LTRIM(RTRIM(ISNULL(Fabric_Qlty, '')))
            ORDER BY GRADt DESC, GRANo DESC
          `, params)
        : Promise.resolve([])
    ]);

    const merged = [...dlyRows, ...graRows]
      .sort((a, b) => (new Date(b.sortDt) - new Date(a.sortDt)) || (Number(b.Dcno) - Number(a.Dcno)))
      .slice(0, maxRows)
      .map(r => ({
        dcNo: r.Dcno,
        dcNoFull: r.dcNoFull || String(r.Dcno),
        outDate: r.outDate,
        dcType: r.dcType,
        processType: r.processType || '-',
        vOrder: r.vOrder || '-',
        partyName: r.partyName || '-',
        designNo: r.designNo,
        fromDesign: (r.fromDesign && r.fromDesign !== r.designNo) ? r.fromDesign : '',
        lotNo: r.lotNo || '-',
        fabricName: r.fabricName || '-',
        width: r.width || 0,
        pcs: Number(r.pcs) || 0,
        outMtr: round2(r.outMtr),
        vehicleNo: r.vehicleNo || '',
        transporter: r.transporter || '',
        remarks: r.remarks || '',
        userName: r.userName || ''
      }));

    return {
      queryTimeMs: Date.now() - t0,
      direction: 'outward',
      totalRows: merged.length,
      totalMtr: round2(merged.reduce((s, r) => s + r.outMtr, 0)),
      rows: merged
    };
  }

  // Default: Inward Register from dbo.Vendor_Cloth_Inw
  const conds = ["ISNULL(DesignNo, '') <> ''"];
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      params[`iq${i}`] = `%${tok}%`;
      return `(DesignNo LIKE @iq${i} OR CAST(refno AS VARCHAR(30)) LIKE @iq${i} OR Lotno LIKE @iq${i} OR DCNo LIKE @iq${i})`;
    });
    conds.push(`(${orClauses.join(' OR ')})`);
  } else {
    if (fromDate) { params.fromDt = fromDate; conds.push('Inwdt >= @fromDt'); }
    if (toDate) { params.toDt = `${toDate} 23:59:59`; conds.push('Inwdt <= @toDt'); }
    if (!fromDate && !toDate) conds.push('Inwdt >= DATEADD(DAY, -30, GETDATE())');
  }
  if (orderCategory && orderCategory !== 'ALL') {
    const cat = cleanStr(orderCategory).toUpperCase();
    params.catPrefix = `${cat}%`;
    conds.push('LTRIM(RTRIM(DesignNo)) LIKE @catPrefix');
  }
  if (partyName && partyName !== 'All') {
    params.pName = cleanStr(partyName);
    conds.push('LTRIM(RTRIM(yname)) = @pName');
  }
  if (subType && subType !== 'ALL') {
    params.inwType = cleanStr(subType);
    conds.push('LTRIM(RTRIM(ISNULL(Inw_type, \'Vendor\'))) = @inwType');
  }

  const rows = await executeReadOnlyQuery(`
    SELECT TOP ${maxRows}
      refno,
      LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
      CONVERT(varchar(10), Inwdt, 120) AS inwDate,
      LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))) AS inwType,
      LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
      LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
      LTRIM(RTRIM(ISNULL(DCNo, ''))) AS partyDcNo,
      CONVERT(varchar(10), Dcdt, 120) AS partyDcDate,
      LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
      LTRIM(RTRIM(DesignNo)) AS designNo,
      LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
      MAX(ISNULL(reed, 0)) AS reed,
      MAX(ISNULL(pick, 0)) AS pick,
      MAX(ISNULL(wid, 0)) AS width,
      MAX(LTRIM(RTRIM(ISNULL(Loom, '')))) AS loom,
      MAX(LTRIM(RTRIM(ISNULL(Shed, '')))) AS shed,
      MAX(ISNULL(Ord_Mtr, 0)) AS ordMtr,
      COUNT(*) AS pcs,
      ISNULL(SUM(Mtr), 0) AS inwMtr,
      MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
      MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName
    FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
    WHERE ${conds.join(' AND ')}
    GROUP BY refno, LTRIM(RTRIM(ISNULL(year_id, ''))), CONVERT(varchar(10), Inwdt, 120), Inwdt,
             LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))), LTRIM(RTRIM(ISNULL(V_order, ''))),
             LTRIM(RTRIM(ISNULL(yname, ''))), LTRIM(RTRIM(ISNULL(DCNo, ''))),
             CONVERT(varchar(10), Dcdt, 120), LTRIM(RTRIM(ISNULL(Lotno, ''))),
             LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Fabric_Name, '')))
    ORDER BY Inwdt DESC, refno DESC
  `, params);

  const mapped = rows.map(r => ({
    refno: r.refno,
    yearId: r.yearId || '',
    inwDate: r.inwDate,
    inwType: r.inwType,
    inwLabel: inwTypeLabel(r.inwType),
    vOrder: r.vOrder || '-',
    partyName: r.partyName || '-',
    partyDcNo: r.partyDcNo || '-',
    partyDcDate: r.partyDcDate || '-',
    lotNo: r.lotNo || '-',
    designNo: r.designNo,
    fromDesign: '',
    fabricName: r.fabricName || '-',
    reed: r.reed || 0,
    pick: r.pick || 0,
    width: r.width || 0,
    loom: r.loom || '',
    shed: r.shed || '',
    ordMtr: round2(r.ordMtr),
    pcs: Number(r.pcs) || 0,
    inwMtr: round2(r.inwMtr),
    remarks: r.remarks || '',
    userName: r.userName || ''
  }));

  // Resolve From Design No for Stock Transfer inward DCs from Cloth_Delivery (inward_Designno -> DesignNo)
  const trfRows = mapped.filter(r => r.inwType === 'Stock Transfer' && /^\d+$/.test(String(r.partyDcNo || '').trim()));
  if (trfRows.length > 0) {
    const dcNums = [...new Set(trfRows.map(r => Number(r.partyDcNo)))].slice(0, 150);
    const dcParams = {};
    const dcPh = dcNums.map((n, i) => { dcParams[`tdc${i}`] = n; return `@tdc${i}`; }).join(', ');
    const srcMatches = await executeReadOnlyQuery(`
      SELECT DISTINCT
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
        Dcno,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        LTRIM(RTRIM(ISNULL(inward_Designno, ''))) AS fromDesign
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE Dcno IN (${dcPh})
        AND ISNULL(LTRIM(RTRIM(inward_Designno)), '') <> ''
        AND LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))
    `, dcParams);
    // Key by (year_id, Dcno, toDesign) — NOT Org_sh, because 279/280 stock transfers are cross-company (DEPL <-> MTM)
    const srcByKey = new Map();
    for (const m of srcMatches) {
      srcByKey.set(`${cleanStr(m.yearId)}|${Number(m.Dcno)}|${cleanStr(m.toDesign)}`, cleanStr(m.fromDesign));
    }
    for (const r of trfRows) {
      const hit = srcByKey.get(`${cleanStr(r.yearId)}|${Number(r.partyDcNo)}|${cleanStr(r.designNo)}`);
      if (hit) r.fromDesign = hit;
    }
  }

  await enrichPurchaseRates(mapped);

  return {
    queryTimeMs: Date.now() - t0,
    direction: 'inward',
    totalRows: mapped.length,
    totalMtr: round2(mapped.reduce((s, r) => s + r.inwMtr, 0)),
    rows: mapped
  };
}

/**
 * Enrich Purchase inward rows with Rate from dbo.Cloth_Purch_Bill (priority: exact bill/lot/PO)
 * falling back to dbo.Purchase_order_status (PO rate) for unbilled DCs. Strictly read-only.
 */
async function enrichPurchaseRates(rows, fallbackDesignNo = '') {
  const purRows = (rows || []).filter(r => cleanStr(r.inwType).toLowerCase() === 'purchase');
  if (purRows.length === 0) return;

  const designSet = new Set();
  for (const r of purRows) {
    const dn = cleanStr(r.designNo || fallbackDesignNo);
    if (dn) designSet.add(dn);
  }
  const designs = Array.from(designSet);
  if (designs.length === 0) return;

  const billExact = new Map();
  const billLot = new Map();
  const billPo = new Map();
  const poRates = new Map();
  const CHUNK = 150;

  for (let i = 0; i < designs.length; i += CHUNK) {
    const slice = designs.slice(i, i + CHUNK);
    const params = {};
    const ph = slice.map((dn, idx) => { params[`pdn${idx}`] = dn; return `@pdn${idx}`; }).join(', ');

    const [bills, pos] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(BillNo, ''))) AS billNo,
          MAX(ISNULL(NULLIF(Rate, 0), ISNULL(BillRate, 0))) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Purch_Bill
        WHERE LTRIM(RTRIM(Designno)) IN (${ph})
        GROUP BY LTRIM(RTRIM(ISNULL(pono, ''))), LTRIM(RTRIM(ISNULL(Designno, ''))),
                 LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(BillNo, '')))
      `, params),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          MAX(ISNULL(Rate, 0)) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Purchase_order_status
        WHERE LTRIM(RTRIM(Designno)) IN (${ph})
        GROUP BY LTRIM(RTRIM(ISNULL(pono, ''))), LTRIM(RTRIM(ISNULL(Designno, '')))
      `, params)
    ]);

    for (const b of bills) {
      const rate = round2(b.rate);
      if (rate <= 0) continue;
      const po = cleanStr(b.pono).toUpperCase();
      const dn = cleanStr(b.dn).toUpperCase();
      const lot = cleanStr(b.lotNo).toUpperCase();
      const billNo = cleanStr(b.billNo).toUpperCase();
      if (billNo) billExact.set(`${po}|${dn}|${billNo}`, rate);
      if (lot) billLot.set(`${po}|${dn}|${lot}`, rate);
      if (po) billPo.set(`${po}|${dn}`, rate);
    }

    for (const p of pos) {
      const rate = round2(p.rate);
      if (rate <= 0) continue;
      const po = cleanStr(p.pono).toUpperCase();
      const dn = cleanStr(p.dn).toUpperCase();
      if (po) poRates.set(`${po}|${dn}`, rate);
    }
  }

  for (const r of purRows) {
    const po = cleanStr(r.vOrder === '-' ? '' : r.vOrder).toUpperCase();
    const dn = cleanStr(r.designNo || fallbackDesignNo).toUpperCase();
    const lot = cleanStr(r.lotNo === '-' ? '' : r.lotNo).toUpperCase();
    const dc = cleanStr(r.partyDcNo === '-' ? '' : r.partyDcNo).toUpperCase();

    const billHit = (dc && billExact.get(`${po}|${dn}|${dc}`))
      || (lot && billLot.get(`${po}|${dn}|${lot}`))
      || (po && billPo.get(`${po}|${dn}`))
      || 0;
    if (billHit > 0) {
      r.rate = billHit;
      r.rateSource = 'Bill';
      continue;
    }
    const poHit = (po && poRates.get(`${po}|${dn}`)) || 0;
    if (poHit > 0) {
      r.rate = poHit;
      r.rateSource = 'PO';
    } else {
      r.rate = 0;
      r.rateSource = '';
    }
  }
}

/**
 * Design-to-Design Cloth Transfers / PO Change Register (Cloth_Delivery where inward_Designno <> DesignNo)
 */
async function getGreighClothTransfers({
  fromDate = '',
  toDate = '',
  designQuery = '',
  partyName = '',
  subType = 'ALL',
  orderCategory = 'ALL',
  limit = 400
} = {}) {
  const t0 = Date.now();
  const maxRows = Math.min(Number(limit) || 400, 1000);
  const params = {};
  const conds = [
    "ISNULL(LTRIM(RTRIM(inward_Designno)), '') <> ''",
    "ISNULL(LTRIM(RTRIM(DesignNo)), '') <> ''",
    "LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))"
  ];

  const tokens = cleanStr(designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      params[`tq${i}`] = `%${tok}%`;
      return `(inward_Designno LIKE @tq${i} OR DesignNo LIKE @tq${i} OR Dcno_Yearid LIKE @tq${i} OR Lotno LIKE @tq${i})`;
    });
    conds.push(`(${orClauses.join(' OR ')})`);
  } else {
    if (fromDate) { params.fromDt = fromDate; conds.push('Dcdt >= @fromDt'); }
    if (toDate) { params.toDt = `${toDate} 23:59:59`; conds.push('Dcdt <= @toDt'); }
    if (!fromDate && !toDate) conds.push('Dcdt >= DATEADD(DAY, -30, GETDATE())');
  }

  if (orderCategory && orderCategory !== 'ALL') {
    const cat = cleanStr(orderCategory).toUpperCase();
    params.catPrefix = `${cat}%`;
    conds.push('(LTRIM(RTRIM(inward_Designno)) LIKE @catPrefix OR LTRIM(RTRIM(DesignNo)) LIKE @catPrefix)');
  }

  const st = cleanStr(subType);
  if (st && st !== 'ALL') {
    params.dcType = st;
    conds.push("LTRIM(RTRIM(ISNULL(Dc_type, ''))) = @dcType");
  }

  if (partyName && partyName !== 'All' && partyName !== 'ALL') {
    params.trfParty = cleanStr(partyName);
    conds.push("LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) = @trfParty");
  }

  const rows = await executeReadOnlyQuery(`
    SELECT TOP ${maxRows}
      Dcno AS dcNo,
      LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
      CONVERT(varchar(10), Dcdt, 120) AS trfDate,
      LTRIM(RTRIM(ISNULL(Dc_type, 'Stock Transfer'))) AS dcType,
      LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
      LTRIM(RTRIM(ISNULL(inward_Designno, ''))) AS fromDesign,
      LTRIM(RTRIM(DesignNo)) AS toDesign,
      LTRIM(RTRIM(ISNULL(V_Order, ''))) AS vOrder,
      LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
      LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
      LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
      MAX(ISNULL(Fwidth, 0)) AS width,
      COUNT(*) AS pcs,
      ISNULL(SUM(Mtr), 0) AS mtr,
      MAX(LTRIM(RTRIM(ISNULL(Vehicle_No, '')))) AS vehicleNo,
      MAX(LTRIM(RTRIM(ISNULL(Tnam, '')))) AS transporter,
      MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
      MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName
    FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
    WHERE ${conds.join(' AND ')}
    GROUP BY Dcno, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120), Dcdt,
             LTRIM(RTRIM(ISNULL(Dc_type, 'Stock Transfer'))), LTRIM(RTRIM(ISNULL(Process_type, ''))),
             LTRIM(RTRIM(ISNULL(inward_Designno, ''))), LTRIM(RTRIM(DesignNo)),
             LTRIM(RTRIM(ISNULL(V_Order, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, ''))),
             LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Fabric_Name, '')))
    ORDER BY Dcdt DESC, Dcno DESC
  `, params);

  const lowerTokens = tokens.map(t => t.toLowerCase());
  const mapped = rows.map(r => {
    const fromDesign = cleanStr(r.fromDesign);
    const toDesign = cleanStr(r.toDesign);
    let deliveryType = 'Transfer';
    if (lowerTokens.length > 0) {
      const fromHit = lowerTokens.some(tok => fromDesign.toLowerCase().includes(tok));
      const toHit = lowerTokens.some(tok => toDesign.toLowerCase().includes(tok));
      if (toHit && !fromHit) deliveryType = 'Inward';
      else if (fromHit && !toHit) deliveryType = 'Outward';
      else if (fromHit && toHit) deliveryType = 'In / Out';
    }
    return {
      dcNo: r.dcNo,
      dcNoFull: r.dcNoFull || String(r.dcNo),
      trfDate: r.trfDate,
      deliveryType,
      dcType: r.dcType,
      processType: r.processType || '-',
      fromDesign,
      toDesign,
      vOrder: r.vOrder || '-',
      partyName: r.partyName || '-',
      lotNo: r.lotNo || '-',
      fabricName: r.fabricName || '-',
      width: r.width || 0,
      pcs: Number(r.pcs) || 0,
      mtr: round2(r.mtr),
      vehicleNo: r.vehicleNo || '',
      transporter: r.transporter || '',
      remarks: r.remarks || '',
      userName: r.userName || ''
    };
  });

  return {
    queryTimeMs: Date.now() - t0,
    totalRows: mapped.length,
    totalMtr: round2(mapped.reduce((s, r) => s + r.mtr, 0)),
    inwardMtr: round2(mapped.filter(r => r.deliveryType === 'Inward').reduce((s, r) => s + r.mtr, 0)),
    outwardMtr: round2(mapped.filter(r => r.deliveryType === 'Outward').reduce((s, r) => s + r.mtr, 0)),
    stockTransferMtr: round2(mapped.filter(r => r.dcType === 'Stock Transfer').reduce((s, r) => s + r.mtr, 0)),
    processChangeMtr: round2(mapped.filter(r => r.dcType !== 'Stock Transfer').reduce((s, r) => s + r.mtr, 0)),
    rows: mapped
  };
}

/**
 * Full Design-No Greigh Cloth Reports Drill-Down (Inward + Checking + Outward + Grey Sales)
 */
async function getDesignGreighDetail(designNoOrOrderNo) {
  const key = cleanStr(designNoOrOrderNo);
  if (!key) return null;

  const num = Number(key);
  const isInt = !isNaN(num) && Number.isInteger(num);
  const orderRows = await executeReadOnlyQuery(`
    SELECT TOP 1
      BP.refno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, BP.pnam, BP.Qlty, BP.Designno, BP.qty,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Fabric_type, BP.Merchandiser,
      LTRIM(RTRIM(ISNULL(BP.Order_by, ''))) AS orderTakenBy
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
    WHERE LTRIM(RTRIM(BP.Designno)) = @dnKey
       ${isInt ? 'OR BP.refno = @ordNum' : ''}
    ORDER BY BP.refno DESC
  `, isInt ? { dnKey: key, ordNum: num } : { dnKey: key });

  const order = orderRows[0] || null;
  const designNo = cleanStr(order?.Designno) || key;

  const [inwardDcs, inspectionLots, outwardDcs, greySalesDcs, designTransfersOut] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        refno,
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))) AS inwType,
        LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DCNo, ''))) AS partyDcNo,
        CONVERT(varchar(10), Dcdt, 120) AS partyDcDate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        MAX(ISNULL(reed, 0)) AS reed,
        MAX(ISNULL(pick, 0)) AS pick,
        MAX(ISNULL(wid, 0)) AS width,
        MAX(LTRIM(RTRIM(ISNULL(Loom, '')))) AS loom,
        MAX(LTRIM(RTRIM(ISNULL(Shed, '')))) AS shed,
        MAX(ISNULL(Ord_Mtr, 0)) AS ordMtr,
        COUNT(*) AS pcs,
        ISNULL(SUM(Mtr), 0) AS inwMtr,
        MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
        MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
      WHERE LTRIM(RTRIM(DesignNo)) = @dn
      GROUP BY refno, LTRIM(RTRIM(ISNULL(year_id, ''))), CONVERT(varchar(10), Inwdt, 120), Inwdt,
               LTRIM(RTRIM(ISNULL(Inw_type, 'Vendor'))), LTRIM(RTRIM(ISNULL(V_order, ''))),
               LTRIM(RTRIM(ISNULL(yname, ''))), LTRIM(RTRIM(ISNULL(DCNo, ''))),
               CONVERT(varchar(10), Dcdt, 120), LTRIM(RTRIM(ISNULL(Lotno, ''))),
               LTRIM(RTRIM(ISNULL(Fabric_Name, '')))
      ORDER BY Inwdt ASC, refno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(lotno, ''))) AS lotNo,
        ISNULL(mtr, 0) AS inspMtr,
        ISNULL(Chkmtr, 0) AS checkedMtr,
        ISNULL(Okmtr, 0) AS okMtr,
        ISNULL(Rtn_Mtr, 0) AS rtnMtr,
        ISNULL(Bitmtr, 0) AS bitMtr,
        ISNULL(Sh_ex, 0) AS shExMtr,
        ISNULL(Dly, 0) AS dlyMtr
      FROM Dinesh_Weaving_ERP.dbo.Grey_Inspection
      WHERE LTRIM(RTRIM(DesignNo)) = @dn
      ORDER BY Inwdt ASC, lotno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        Dcno AS dcNo,
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS outDate,
        LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))) AS dcType,
        LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
        LTRIM(RTRIM(ISNULL(inward_Designno, ''))) AS fromDesign,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        LTRIM(RTRIM(ISNULL(V_Order, ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        MAX(ISNULL(Fwidth, 0)) AS width,
        COUNT(*) AS pcs,
        ISNULL(SUM(Mtr), 0) AS outMtr,
        MAX(LTRIM(RTRIM(ISNULL(Vehicle_No, '')))) AS vehicleNo,
        MAX(LTRIM(RTRIM(ISNULL(Tnam, '')))) AS transporter,
        MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
        MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE LTRIM(RTRIM(DesignNo)) = @dn
      GROUP BY Dcno, LTRIM(RTRIM(ISNULL(year_id, ''))), LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120), Dcdt,
               LTRIM(RTRIM(ISNULL(Dc_type, 'Process Delivery'))), LTRIM(RTRIM(ISNULL(Process_type, ''))),
               LTRIM(RTRIM(ISNULL(inward_Designno, ''))), LTRIM(RTRIM(DesignNo)),
               LTRIM(RTRIM(ISNULL(V_Order, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, ''))),
               LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Fabric_Name, '')))
      ORDER BY Dcdt ASC, Dcno ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        GRANo AS graNo,
        CONVERT(varchar(10), GRADt, 120) AS graDate,
        LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Fabric_Qlty, ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(Baleno, ''))) AS baleNo,
        ISNULL(Tobale, 0) AS bales,
        ISNULL(Mtr, 0) AS mtr,
        ISNULL(Rate, 0) AS rate,
        ISNULL(NetAmt, 0) AS netAmt,
        LTRIM(RTRIM(ISNULL(Remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_GRA
      WHERE LTRIM(RTRIM(Designno)) = @dn
      ORDER BY GRADt ASC, GRANo ASC
    `, { dn: designNo }),
    executeReadOnlyQuery(`
      SELECT
        Dcno AS dcNo,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS trfDate,
        LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
        LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
        LTRIM(RTRIM(inward_Designno)) AS fromDesign,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        COUNT(*) AS pcs,
        ISNULL(SUM(Mtr), 0) AS mtr,
        MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE LTRIM(RTRIM(inward_Designno)) = @dn
        AND ISNULL(LTRIM(RTRIM(DesignNo)), '') <> ''
        AND LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))
      GROUP BY Dcno, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120), Dcdt,
               LTRIM(RTRIM(ISNULL(Dc_type, ''))), LTRIM(RTRIM(ISNULL(Process_type, ''))),
               LTRIM(RTRIM(inward_Designno)), LTRIM(RTRIM(DesignNo)),
               LTRIM(RTRIM(ISNULL(Vendor_Name, ''))), LTRIM(RTRIM(ISNULL(Lotno, '')))
      ORDER BY Dcdt ASC, Dcno ASC
    `, { dn: designNo })
  ]);

  if (!order && inwardDcs.length === 0 && inspectionLots.length === 0 && outwardDcs.length === 0 && greySalesDcs.length === 0 && designTransfersOut.length === 0) {
    return null;
  }

  const inwSourcesMap = new Map();
  let totalInwardMtr = 0;
  let vendorInwMtr = 0;
  let purchaseInwMtr = 0;
  let processReturnMtr = 0;
  for (const r of inwardDcs) {
    const m = round2(r.inwMtr);
    r.inwMtr = m;
    r.ordMtr = round2(r.ordMtr);
    r.inwLabel = inwTypeLabel(r.inwType);
    totalInwardMtr += m;
    const tl = cleanStr(r.inwType).toLowerCase();
    if (tl === 'vendor') vendorInwMtr += m;
    else if (tl === 'purchase') purchaseInwMtr += m;
    else if (tl === 'process_return') processReturnMtr += m;
    addGroupedDest(inwSourcesMap, r.inwType, r.partyName, m, 1, Number(r.pcs) || 0);
  }

  const outTargetsMap = new Map();
  const designTransfersIn = [];
  let clothOutwardMtr = 0;
  let processDeliveryMtr = 0;
  for (const r of outwardDcs) {
    const m = round2(r.outMtr);
    r.outMtr = m;
    r.fromDesign = (r.fromDesign && r.fromDesign !== r.toDesign) ? cleanStr(r.fromDesign) : '';
    clothOutwardMtr += m;
    if (cleanStr(r.dcType).toLowerCase() === 'process delivery') processDeliveryMtr += m;
    addGroupedDest(outTargetsMap, r.dcType, r.partyName, m, 1, Number(r.pcs) || 0, r.processType);
    if (r.fromDesign) {
      designTransfersIn.push({
        dcNo: r.dcNo,
        yearId: r.yearId || '',
        dcNoFull: r.dcNoFull,
        trfDate: r.outDate,
        deliveryType: 'Inward',
        dcType: r.dcType,
        processType: r.processType || '-',
        fromDesign: r.fromDesign,
        toDesign: r.toDesign || designNo,
        partyName: r.partyName,
        lotNo: r.lotNo,
        pcs: Number(r.pcs) || 0,
        mtr: m,
        remarks: r.remarks || ''
      });
    }
  }

  for (const r of designTransfersOut) {
    r.deliveryType = 'Outward';
    r.processType = r.processType || '-';
    r.mtr = round2(r.mtr);
    r.pcs = Number(r.pcs) || 0;
  }

  // Also tag Stock Transfer Inward DCs with their From Design No keyed by (year_id, Dcno)
  const inwFromMap = new Map();
  for (const t of designTransfersIn) {
    if (t.dcNo) inwFromMap.set(`${cleanStr(t.yearId)}|${Number(t.dcNo)}`, t.fromDesign);
  }
  for (const r of inwardDcs) {
    if (r.inwType === 'Stock Transfer' && /^\d+$/.test(String(r.partyDcNo || '').trim())) {
      const k = `${cleanStr(r.yearId)}|${Number(r.partyDcNo)}`;
      if (inwFromMap.has(k)) r.fromDesign = inwFromMap.get(k);
    }
  }

  await enrichPurchaseRates(inwardDcs, designNo);

  let greySalesMtr = 0;
  for (const r of greySalesDcs) {
    const m = round2(r.mtr);
    r.mtr = m;
    r.rate = round2(r.rate);
    r.netAmt = round2(r.netAmt);
    greySalesMtr += m;
    addGroupedDest(outTargetsMap, 'Grey Sales (GRA)', r.partyName, m, 1, Number(r.bales) || 0);
  }

  const totalOutwardMtr = round2(clothOutwardMtr + greySalesMtr);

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
    } : { designNo, partyName: 'Direct / Stock', orderMtrs: 0 },
    summary: {
      totalInwardMtr: round2(totalInwardMtr),
      vendorInwMtr: round2(vendorInwMtr),
      purchaseInwMtr: round2(purchaseInwMtr),
      processReturnMtr: round2(processReturnMtr),
      checkedMtr: round2(inspectionLots.reduce((s, r) => s + (Number(r.checkedMtr) || 0), 0)),
      okMtr: round2(inspectionLots.reduce((s, r) => s + (Number(r.okMtr) || 0), 0)),
      bitMtr: round2(inspectionLots.reduce((s, r) => s + (Number(r.bitMtr) || 0), 0)),
      inspRtnMtr: round2(inspectionLots.reduce((s, r) => s + (Number(r.rtnMtr) || 0), 0)),
      clothOutwardMtr: round2(clothOutwardMtr),
      processDeliveryMtr: round2(processDeliveryMtr),
      greySalesMtr: round2(greySalesMtr),
      totalOutwardMtr,
      greighBalanceMtr: round2(totalInwardMtr - totalOutwardMtr),
      designTransferInMtr: round2(designTransfersIn.reduce((s, r) => s + r.mtr, 0)),
      designTransferOutMtr: round2(designTransfersOut.reduce((s, r) => s + r.mtr, 0))
    },
    inwardSources: buildSourceList(inwSourcesMap, inwTypeLabel),
    outwardTargets: buildSourceList(outTargetsMap, outTypeLabel),
    inwardDcs,
    inspectionLots: inspectionLots.map(r => ({
      inwDate: r.inwDate,
      lotNo: r.lotNo,
      inspMtr: round2(r.inspMtr),
      checkedMtr: round2(r.checkedMtr),
      okMtr: round2(r.okMtr),
      rtnMtr: round2(r.rtnMtr),
      bitMtr: round2(r.bitMtr),
      shExMtr: round2(r.shExMtr),
      dlyMtr: round2(r.dlyMtr)
    })),
    outwardDcs,
    greySalesDcs,
    designTransfersIn,
    designTransfersOut
  };
}

module.exports = {
  getGreighSectionSummary,
  getGreighMillOptions,
  loadGreighAggSnapshot,
  filterAndSortGreighOrders,
  getGreighClothRegisters,
  getGreighClothTransfers,
  getDesignGreighDetail
};
