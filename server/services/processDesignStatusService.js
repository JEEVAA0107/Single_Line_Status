const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const PDS_FRESH_MS = 2 * 60 * 1000;
const PDS_STALE_MS = 20 * 60 * 1000;

function round2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function cleanStr(v) {
  return String(v ?? '').trim();
}

function deriveStatus(r) {
  const ord = r.ordMtr;
  const buyDely = r.buyDelyMtr;
  const pass = r.passMtr;
  const inw = r.prosInwd;
  const greyNet = r.greyNetDely;
  if (ord > 0 && buyDely >= ord * 0.95) return { code: 'DELIVERED', label: 'Delivered' };
  if (buyDely > 0.5) return { code: 'PART_DELIVERED', label: 'Part Delivered' };
  if (pass > 0.5 || r.rtnMtr > 0.5 || r.bitMtr > 0.5) return { code: 'INSPECTED', label: 'Inspected' };
  if (inw > 0.5) return { code: 'RECEIVED', label: 'Proc Received' };
  if (greyNet > 0.5) return { code: 'GREY_SENT', label: 'Grey Sent' };
  if (r.totalPoCount > 0) return { code: 'PO_RAISED', label: 'Process PO' };
  return { code: 'PENDING', label: 'Pending' };
}

/**
 * Loads exact Design-No Process Status across ALL BuyOrd_Posting designs (strictly READ-ONLY):
 * - Fixes ERP's broken ungrouped TOP 1 Pro_ord/ProsInwd bug
 * - Links Cloth_Inw_Chk by (Designno, Lotno) instead of v_order (recovers 17.35M+ blank v_order OK mtrs)
 * - Uses row-level Short (<0) and Excess (>0) instead of hiding shortages inside net SUM(Sh_Ex)
 * - Separates Process/Finishing Inward from Opening, Sales Return, Purchase, Process Return & Reprocess
 * - Includes ALL Process POs (Final + Semi + Unassigned) and live Stock_Report_IBPO balance
 */
async function loadAllProcessDesignStatus(forceRefresh = false) {
  return fetchWithDedupe('procDesignStatus:all:v2', PDS_FRESH_MS, PDS_STALE_MS, async () => {
    const t0 = Date.now();

    // Batch 1 (4 light independent scans — zero cross-table LTRIM/RTRIM SQL joins!)
    const [bpRows, cdoRows, greyOutRows, greyRetRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          refno,
          LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
          CONVERT(varchar(10), refdt, 120) AS refdt,
          LTRIM(RTRIM(ISNULL(ord_type, ''))) AS ordType,
          LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(Fabric_type, ''))) AS fabricType,
          LTRIM(RTRIM(ISNULL(Order_by, ''))) AS orderBy,
          LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
          LTRIM(RTRIM(ISNULL(Qlty, ''))) AS qlty,
          LTRIM(RTRIM(ISNULL(Patten, ''))) AS pattern,
          ROUND(ISNULL(Order_Mtr, 0) + ISNULL(AMD_Mtr, 0), 2) AS ordMtr,
          ROUND((ISNULL(Des_Mtr, 0) + ISNULL(gry_Des_Mtr, 0)) - ISNULL(rtn, 0), 2) AS buyDelyMtr
        FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
        WHERE (ISNULL(Order_Mtr, 0) + ISNULL(AMD_Mtr, 0)) <> 0
          AND Designno IS NOT NULL
        ORDER BY refdt DESC, refno DESC
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
          LTRIM(RTRIM(ISNULL(remark4, ''))) AS stage,
          LTRIM(RTRIM(ISNULL(pnam, ''))) AS mill
        FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
        WHERE ISNULL(LTRIM(RTRIM(Designno)), '') <> ''
          AND ISNULL(LTRIM(RTRIM(pono)), '') <> ''
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS greyDely
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE LTRIM(RTRIM(ISNULL(Dc_type, ''))) = 'Process Delivery'
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS greyRtn
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
        WHERE LTRIM(RTRIM(ISNULL(Inw_type, ''))) = 'Process_Return'
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `)
    ]);

    // Batch 2 (4 independent scans — gentle on SQL Server pool)
    const [finDlyRows, finInwRows, chkLotRows, stkRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS finalDely
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
          LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
        WHERE LTRIM(RTRIM(ISNULL(Inw_type, ''))) IN ('Process Inward', 'Finishing Inward', 'Reprocess Inward', 'MIll to Mill')
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, ''))), LTRIM(RTRIM(ISNULL(Inw_type, ''))), LTRIM(RTRIM(ISNULL(V_order, ''))), LTRIM(RTRIM(ISNULL(Lotno, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          ISNULL(SUM(ISNULL(Chk_Mtr, 0)), 0) AS chkMtr,
          ISNULL(SUM(ISNULL(okmtr, 0)), 0) AS passMtr,
          ISNULL(SUM(ISNULL(Rtn_mtr, 0)), 0) AS rtnMtr,
          ISNULL(SUM(ISNULL(BitMtr, 0)), 0) AS bitMtr,
          ISNULL(SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN Sh_Ex ELSE 0 END), 0) AS shortMtr,
          ISNULL(SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN Sh_Ex ELSE 0 END), 0) AS excesMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE LTRIM(RTRIM(ISNULL(Lotno, ''))) NOT IN ('', '-')
          AND LTRIM(RTRIM(ISNULL(Designno, ''))) <> ''
        GROUP BY LTRIM(RTRIM(ISNULL(Designno, ''))), LTRIM(RTRIM(ISNULL(Lotno, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          ROUND(SUM(ISNULL(Gry_Unchk_Mtr, 0) + ISNULL(Gry_Unpack_Mtr, 0) + ISNULL(Gry_Unbilled_Mtr, 0)), 2) AS greyStockMtr,
          ROUND(SUM(ISNULL(Unchked_Mtr, 0) + ISNULL(Unpacked_Mtr, 0) + ISNULL(Unbilled_Mtr, 0)), 2) AS finStockMtr,
          ROUND(SUM(ISNULL(Total_Mtr, 0)), 2) AS totalStockMtr
        FROM Dinesh_Weaving_ERP.dbo.Stock_Report_IBPO
        WHERE ISNULL(LTRIM(RTRIM(Designno)), '') <> ''
        GROUP BY LTRIM(RTRIM(ISNULL(Designno, '')))
      `).catch(() => [])
    ]);

    // Build fast in-memory Maps
    const cdoMap = new Map();
    const poStageMap = new Map();
    for (const r of cdoRows) {
      const dn = cleanStr(r.dn).toUpperCase();
      const po = cleanStr(r.pono);
      const poUp = po.toUpperCase();
      const st = cleanStr(r.stage);
      const mill = cleanStr(r.mill);
      if (!dn || !po) continue;
      poStageMap.set(`${dn}|${poUp}`, st);
      let c = cdoMap.get(dn);
      if (!c) {
        c = { poSet: new Set(), finSet: new Set(), semiSet: new Set(), lastFinalPo: '', lastAnyPo: '', lastFinalMill: '', lastAnyMill: '' };
        cdoMap.set(dn, c);
      }
      c.poSet.add(poUp);
      if (po > c.lastAnyPo) { c.lastAnyPo = po; c.lastAnyMill = mill; }
      if (st === 'Final Processing') {
        c.finSet.add(poUp);
        if (po > c.lastFinalPo) { c.lastFinalPo = po; c.lastFinalMill = mill; }
      } else if (st === 'Semi Processing') {
        c.semiSet.add(poUp);
      }
    }

    const greyOutMap = new Map(greyOutRows.map(r => [cleanStr(r.dn).toUpperCase(), Number(r.greyDely) || 0]));
    const greyRetMap = new Map(greyRetRows.map(r => [cleanStr(r.dn).toUpperCase(), Number(r.greyRtn) || 0]));
    const finDlyMap = new Map(finDlyRows.map(r => [cleanStr(r.dn).toUpperCase(), Number(r.finalDely) || 0]));
    const stkMap = new Map(stkRows.map(r => [cleanStr(r.dn).toUpperCase(), r]));

    // Aggregate Cloth_Final_Inw per design + collect pure processed Lotno keys
    const finInwMap = new Map();
    const procLotSet = new Set();
    for (const r of finInwRows) {
      const dn = cleanStr(r.dn).toUpperCase();
      const tLow = cleanStr(r.inwType).toLowerCase();
      const poUp = cleanStr(r.vOrder).toUpperCase();
      const lnUp = cleanStr(r.lotNo).toUpperCase();
      const m = Number(r.mtr) || 0;
      if (!dn) continue;
      if (lnUp && lnUp !== '-') procLotSet.add(`${dn}|${lnUp}`);

      let agg = finInwMap.get(dn);
      if (!agg) {
        agg = { prosInwd: 0, finalPoInwd: 0, semiPoInwd: 0, reprocInwd: 0, m2mInwd: 0 };
        finInwMap.set(dn, agg);
      }
      if (tLow === 'process inward' || tLow === 'finishing inward') {
        agg.prosInwd += m;
        const st = poStageMap.get(`${dn}|${poUp}`);
        if (st === 'Final Processing') agg.finalPoInwd += m;
        else if (st === 'Semi Processing') agg.semiPoInwd += m;
      } else if (tLow === 'reprocess inward') {
        agg.reprocInwd += m;
      } else if (tLow === 'mill to mill') {
        agg.m2mInwd += m;
      }
    }

    // Aggregate Cloth_Inw_Chk joined in memory by (DesignNo, Lotno) against ProcLots (recovers 17.35M+ blank v_order!)
    const chkMap = new Map();
    for (const c of chkLotRows) {
      const dn = cleanStr(c.dn).toUpperCase();
      const ln = cleanStr(c.lotNo).toUpperCase();
      if (!procLotSet.has(`${dn}|${ln}`)) continue;
      let agg = chkMap.get(dn);
      if (!agg) {
        agg = { chkMtr: 0, passMtr: 0, rtnMtr: 0, bitMtr: 0, shortMtr: 0, excesMtr: 0 };
        chkMap.set(dn, agg);
      }
      agg.chkMtr += Number(c.chkMtr) || 0;
      agg.passMtr += Number(c.passMtr) || 0;
      agg.rtnMtr += Number(c.rtnMtr) || 0;
      agg.bitMtr += Number(c.bitMtr) || 0;
      agg.shortMtr += Number(c.shortMtr) || 0;
      agg.excesMtr += Number(c.excesMtr) || 0;
    }

    const yearSet = new Set();
    const ordTypeSet = new Set();
    const fabricSet = new Set();
    const merchSet = new Set();
    const partySet = new Set();

    const mapped = bpRows.map(r => {
      const dnKey = cleanStr(r.designNo).toUpperCase();
      const cdo = cdoMap.get(dnKey);
      const fi = finInwMap.get(dnKey);
      const ck = chkMap.get(dnKey);
      const stObj = stkMap.get(dnKey);

      const ordMtr = round2(r.ordMtr);
      const greyDely = round2(greyOutMap.get(dnKey) || 0);
      const greyRtn = round2(greyRetMap.get(dnKey) || 0);
      const greyNetDely = round2(Math.max(0, greyDely - greyRtn));
      const finalDely = round2(finDlyMap.get(dnKey) || 0);
      const prosInwd = round2(fi ? fi.prosInwd : 0);
      const finalPoInwd = round2(fi ? fi.finalPoInwd : 0);
      const semiPoInwd = round2(fi ? fi.semiPoInwd : 0);
      const reprocInwd = round2(fi ? fi.reprocInwd : 0);
      const m2mInwd = round2(fi ? fi.m2mInwd : 0);
      const totalPoCount = cdo ? cdo.poSet.size : 0;
      const finalPoCount = cdo ? cdo.finSet.size : 0;
      const semiPoCount = cdo ? cdo.semiSet.size : 0;
      const passMtr = round2(ck ? ck.passMtr : 0);
      const rtnMtr = round2(ck ? ck.rtnMtr : 0);
      const bitMtr = round2(ck ? ck.bitMtr : 0);
      const shortMtr = round2(ck ? ck.shortMtr : 0);
      const excesMtr = round2(ck ? ck.excesMtr : 0);
      const buyDelyMtr = round2(r.buyDelyMtr);
      const ordBal = round2(ordMtr - buyDelyMtr);
      const stockMtr = round2(stObj ? stObj.totalStockMtr : 0);
      const greyStockMtr = round2(stObj ? stObj.greyStockMtr : 0);
      const finStockMtr = round2(stObj ? stObj.finStockMtr : 0);

      // Loss / Shrinkage basis: prefer Final Processing PO inward when Final POs exist (avoids multi-stage double count).
      const inwBasis = finalPoInwd > 0 ? finalPoInwd : prosInwd;
      const isMultiStageSemiOnly = finalPoCount === 0 && semiPoCount > 1 && greyNetDely > 0 && prosInwd > greyNetDely * 1.15;
      const inwBal = greyNetDely > 0 ? round2(Math.max(0, greyNetDely - inwBasis)) : 0;
      const processLoss = (greyNetDely > 0 && !isMultiStageSemiOnly) ? round2(inwBasis - greyNetDely) : null;
      const shrinkInwPct = (greyNetDely > 0 && inwBasis > 0 && !isMultiStageSemiOnly)
        ? round2((1 - (inwBasis / greyNetDely)) * 100)
        : null;
      const shrinkPassPct = (greyNetDely > 0 && passMtr > 0 && passMtr <= greyNetDely * 1.15)
        ? round2((1 - (passMtr / greyNetDely)) * 100)
        : null;

      const obj = {
        yearId: cleanStr(r.yearId) || '-',
        orgSh: cleanStr(r.orgSh) || '-',
        refno: r.refno,
        pono: cleanStr(r.pono) || '-',
        refdt: r.refdt || '-',
        ordType: cleanStr(r.ordType) || '-',
        partyName: cleanStr(r.partyName) || '-',
        designNo: cleanStr(r.designNo) || '-',
        fabricType: cleanStr(r.fabricType) || '-',
        orderBy: cleanStr(r.orderBy) || '-',
        merchandiser: cleanStr(r.merchandiser) || '-',
        qlty: cleanStr(r.qlty) || '-',
        pattern: cleanStr(r.pattern) || '-',
        ordMtr,
        greyDely,
        greyRtn,
        greyNetDely,
        finalDely,
        prosInwd,
        finalPoInwd,
        semiPoInwd,
        reprocInwd,
        m2mInwd,
        inwBasis,
        inwBal,
        processLoss,
        shrinkInwPct,
        shrinkPassPct,
        isMultiStageSemiOnly,
        totalPoCount,
        finalPoCount,
        semiPoCount,
        proOrdCount: totalPoCount,
        proOrd: cdo ? (cdo.lastFinalPo || cdo.lastAnyPo || '') : '',
        processMill: cdo ? (cdo.lastFinalMill || cdo.lastAnyMill || '') : '',
        chkMtr: round2(ck ? ck.chkMtr : 0),
        passMtr,
        rtnMtr,
        bitMtr,
        shortMtr,
        excesMtr,
        buyDelyMtr,
        ordBal,
        stockMtr,
        greyStockMtr,
        finStockMtr
      };
      const st = deriveStatus(obj);
      obj.status = st.code;
      obj.statusLabel = st.label;

      if (obj.yearId !== '-') yearSet.add(obj.yearId);
      if (obj.ordType !== '-') ordTypeSet.add(obj.ordType);
      if (obj.fabricType !== '-') fabricSet.add(obj.fabricType);
      if (obj.merchandiser !== '-') merchSet.add(obj.merchandiser);
      if (obj.partyName !== '-') partySet.add(obj.partyName);
      return obj;
    });

    return {
      loadMs: Date.now() - t0,
      rows: mapped,
      filters: {
        yearIds: Array.from(yearSet).sort((a, b) => b.localeCompare(a)),
        ordTypes: Array.from(ordTypeSet).sort((a, b) => a.localeCompare(b)),
        fabricTypes: Array.from(fabricSet).sort((a, b) => a.localeCompare(b)),
        merchandisers: Array.from(merchSet).sort((a, b) => a.localeCompare(b)),
        parties: Array.from(partySet).sort((a, b) => a.localeCompare(b))
      }
    };
  }, forceRefresh);
}

function summarize(rows) {
  let ordMtr = 0;
  let greyDely = 0;
  let greyRtn = 0;
  let greyNetDely = 0;
  let finalDely = 0;
  let prosInwd = 0;
  let inwBal = 0;
  let passMtr = 0;
  let rtnMtr = 0;
  let bitMtr = 0;
  let shortMtr = 0;
  let excesMtr = 0;
  let buyDelyMtr = 0;
  let ordBal = 0;
  let stockMtr = 0;
  let withPo = 0;
  let withGrey = 0;
  let withInw = 0;
  let withInsp = 0;
  const statusCounts = {
    ALL: rows.length,
    DELIVERED: 0,
    PART_DELIVERED: 0,
    INSPECTED: 0,
    RECEIVED: 0,
    GREY_SENT: 0,
    PO_RAISED: 0,
    PENDING: 0
  };
  let minDate = '';
  let maxDate = '';

  for (const r of rows) {
    ordMtr += r.ordMtr;
    greyDely += r.greyDely;
    greyRtn += r.greyRtn;
    greyNetDely += r.greyNetDely;
    finalDely += r.finalDely;
    prosInwd += r.prosInwd;
    inwBal += r.inwBal;
    passMtr += r.passMtr;
    rtnMtr += r.rtnMtr;
    bitMtr += r.bitMtr;
    shortMtr += r.shortMtr;
    excesMtr += r.excesMtr;
    buyDelyMtr += r.buyDelyMtr;
    stockMtr += r.stockMtr;
    if (r.ordBal > 0) ordBal += r.ordBal;
    if (r.totalPoCount > 0) withPo += 1;
    if (r.greyDely > 0) withGrey += 1;
    if (r.prosInwd > 0) withInw += 1;
    if (r.passMtr > 0 || r.rtnMtr > 0 || r.bitMtr > 0) withInsp += 1;
    if (statusCounts[r.status] !== undefined) statusCounts[r.status] += 1;
    if (r.refdt && r.refdt !== '-') {
      if (!minDate || r.refdt < minDate) minDate = r.refdt;
      if (!maxDate || r.refdt > maxDate) maxDate = r.refdt;
    }
  }

  return {
    totalOrders: rows.length,
    withPo,
    withGrey,
    withInw,
    withInsp,
    ordMtr: round2(ordMtr),
    greyDely: round2(greyDely),
    greyRtn: round2(greyRtn),
    greyNetDely: round2(greyNetDely),
    finalDely: round2(finalDely),
    prosInwd: round2(prosInwd),
    inwBal: round2(inwBal),
    passMtr: round2(passMtr),
    rtnMtr: round2(rtnMtr),
    bitMtr: round2(bitMtr),
    shortMtr: round2(shortMtr),
    excesMtr: round2(excesMtr),
    buyDelyMtr: round2(buyDelyMtr),
    ordBal: round2(ordBal),
    stockMtr: round2(stockMtr),
    statusCounts,
    minDate: minDate || '-',
    maxDate: maxDate || '-'
  };
}

function groupRows(rows, keyField, label) {
  const map = new Map();
  for (const r of rows) {
    const k = cleanStr(r[keyField]) || 'Unassigned';
    let g = map.get(k);
    if (!g) {
      g = {
        key: k,
        groupBy: label,
        orders: 0,
        withPo: 0,
        delivered: 0,
        ordMtr: 0,
        greyDely: 0,
        greyRtn: 0,
        greyNetDely: 0,
        finalDely: 0,
        prosInwd: 0,
        inwBal: 0,
        passMtr: 0,
        rtnMtr: 0,
        bitMtr: 0,
        shortMtr: 0,
        excesMtr: 0,
        buyDelyMtr: 0,
        ordBal: 0,
        stockMtr: 0
      };
      map.set(k, g);
    }
    g.orders += 1;
    if (r.totalPoCount > 0) g.withPo += 1;
    if (r.status === 'DELIVERED') g.delivered += 1;
    g.ordMtr += r.ordMtr;
    g.greyDely += r.greyDely;
    g.greyRtn += r.greyRtn;
    g.greyNetDely += r.greyNetDely;
    g.finalDely += r.finalDely;
    g.prosInwd += r.prosInwd;
    g.inwBal += r.inwBal;
    g.passMtr += r.passMtr;
    g.rtnMtr += r.rtnMtr;
    g.bitMtr += r.bitMtr;
    g.shortMtr += r.shortMtr;
    g.excesMtr += r.excesMtr;
    g.buyDelyMtr += r.buyDelyMtr;
    g.stockMtr += r.stockMtr;
    if (r.ordBal > 0) g.ordBal += r.ordBal;
  }

  return Array.from(map.values()).map(g => ({
    ...g,
    ordMtr: round2(g.ordMtr),
    greyDely: round2(g.greyDely),
    greyRtn: round2(g.greyRtn),
    greyNetDely: round2(g.greyNetDely),
    finalDely: round2(g.finalDely),
    prosInwd: round2(g.prosInwd),
    inwBal: round2(g.inwBal),
    passMtr: round2(g.passMtr),
    rtnMtr: round2(g.rtnMtr),
    bitMtr: round2(g.bitMtr),
    shortMtr: round2(g.shortMtr),
    excesMtr: round2(g.excesMtr),
    buyDelyMtr: round2(g.buyDelyMtr),
    ordBal: round2(g.ordBal),
    stockMtr: round2(g.stockMtr)
  })).sort((a, b) => b.ordMtr - a.ordMtr);
}

async function getProcessDesignStatus({
  tab = 'detail',
  orgSh = 'ALL',
  yearId = 'ALL',
  ordType = 'ALL',
  fabricType = 'ALL',
  merchandiser = 'ALL',
  partyName = 'ALL',
  status = 'ALL',
  q = '',
  fromDate = '',
  toDate = '',
  sortBy = 'date_desc',
  page = 1,
  limit = 100,
  exportCsv = false,
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const snap = await loadAllProcessDesignStatus(forceRefresh);
  const allRows = snap.data.rows || [];

  const orgUp = cleanStr(orgSh).toUpperCase();
  const yr = cleanStr(yearId);
  const ot = cleanStr(ordType);
  const ft = cleanStr(fabricType);
  const mc = cleanStr(merchandiser);
  const pn = cleanStr(partyName);
  const st = cleanStr(status).toUpperCase();
  const tokens = cleanStr(q).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 15);

  const baseFiltered = allRows.filter(r => {
    if (orgUp && orgUp !== 'ALL' && r.orgSh.toUpperCase() !== orgUp) return false;
    if (yr && yr !== 'ALL' && r.yearId !== yr) return false;
    if (ot && ot !== 'ALL' && r.ordType !== ot) return false;
    if (ft && ft !== 'ALL' && r.fabricType !== ft) return false;
    if (mc && mc !== 'ALL' && r.merchandiser !== mc) return false;
    if (pn && pn !== 'ALL' && r.partyName !== pn) return false;
    if (fromDate && r.refdt !== '-' && r.refdt < fromDate) return false;
    if (toDate && r.refdt !== '-' && r.refdt > toDate) return false;
    if (tokens.length > 0) {
      const hay = `${r.designNo} ${r.pono} ${r.proOrd} ${r.partyName} ${r.merchandiser} ${r.orderBy} ${r.qlty} ${r.pattern} ${r.processMill}`.toLowerCase();
      if (!tokens.some(tok => hay.includes(tok))) return false;
    }
    return true;
  });

  const summary = summarize(baseFiltered);
  const filtered = (st && st !== 'ALL')
    ? baseFiltered.filter(r => r.status === st)
    : baseFiltered;

  const safeTab = (tab === 'buyer' || tab === 'merch') ? tab : 'detail';
  if (safeTab === 'buyer' || safeTab === 'merch') {
    const groups = groupRows(filtered, safeTab === 'buyer' ? 'partyName' : 'merchandiser', safeTab);
    return {
      queryTimeMs: Date.now() - t0,
      tab: safeTab,
      summary,
      filters: snap.data.filters,
      totalMatched: groups.length,
      page: 1,
      totalPages: 1,
      limit: groups.length,
      groups,
      rows: []
    };
  }

  const sorted = filtered.slice();
  switch (cleanStr(sortBy)) {
    case 'date_asc':
      sorted.sort((a, b) => a.refdt.localeCompare(b.refdt) || (a.refno - b.refno));
      break;
    case 'ord_desc':
      sorted.sort((a, b) => b.ordMtr - a.ordMtr || b.refdt.localeCompare(a.refdt));
      break;
    case 'grey_desc':
      sorted.sort((a, b) => b.greyDely - a.greyDely || b.ordMtr - a.ordMtr);
      break;
    case 'inw_desc':
      sorted.sort((a, b) => b.prosInwd - a.prosInwd || b.greyDely - a.greyDely);
      break;
    case 'bal_desc':
      sorted.sort((a, b) => b.inwBal - a.inwBal || b.ordBal - a.ordBal);
      break;
    case 'pass_desc':
      sorted.sort((a, b) => b.passMtr - a.passMtr || b.prosInwd - a.prosInwd);
      break;
    case 'dely_desc':
      sorted.sort((a, b) => b.buyDelyMtr - a.buyDelyMtr || b.ordMtr - a.ordMtr);
      break;
    case 'design_asc':
      sorted.sort((a, b) => a.designNo.localeCompare(b.designNo));
      break;
    case 'date_desc':
    default:
      sorted.sort((a, b) => b.refdt.localeCompare(a.refdt) || (b.refno - a.refno));
      break;
  }

  const safeLimit = exportCsv
    ? Math.min(sorted.length || 1, 50000)
    : Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const totalPages = Math.max(1, Math.ceil(sorted.length / safeLimit));
  const safePage = exportCsv ? 1 : Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
  const offset = (safePage - 1) * safeLimit;

  return {
    queryTimeMs: Date.now() - t0,
    tab: 'detail',
    summary,
    filters: snap.data.filters,
    totalMatched: sorted.length,
    page: safePage,
    totalPages,
    limit: safeLimit,
    rows: sorted.slice(offset, offset + safeLimit),
    groups: []
  };
}

/**
 * Exact Reports51 (Report_Master.aspx) parity for DESIGN No. wise Status Report:
 * - Buyer Order row reads dbo.Process_Status_DesignNoWise verbatim
 * - Each Process Order block shows design-level Grey Dely, Un-Pross GreyRtn, PO Process Inward,
 *   Lot-linked Pass/Rtn/Bit/Short/Excess, Process Loss, and Shrinkage % (InwdMtr / PassMtr).
 * Strictly READ-ONLY.
 */
async function getProcessDesignStatusDetail(designNo) {
  const dn = cleanStr(designNo);
  if (!dn) return { designNo: '', buyerOrder: null, processOrders: [], pos: [] };

  const [rawViewRows, pos, greyDelyRows, greyRetRows, finInwLotRows, chkLotRows, lifecycleRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT TOP 1
        year_id AS yearId,
        Org_sh AS orgSh,
        refno,
        LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
        CONVERT(varchar(10), refdt, 120) AS refdt,
        LTRIM(RTRIM(ISNULL(ord_type, ''))) AS ordType,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(Fabric_type, ''))) AS fabricType,
        LTRIM(RTRIM(ISNULL(Order_by, ''))) AS orderBy,
        LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(Qlty, ''))) AS qlty,
        LTRIM(RTRIM(ISNULL(Patten, ''))) AS pattern,
        OrdMtr AS ordMtr,
        GreyDely AS greyDely,
        GreyRtn AS greyRtn,
        FinalDely AS finalDely,
        ProsInwd AS prosInwd,
        PassMtr AS passMtr,
        RtnMtr AS rtnMtr,
        BitMtr AS bitMtr,
        ShortMtr AS shortMtr,
        ExcesMtr AS excesMtr,
        BuyDelyMtr AS buyDelyMtr
      FROM Dinesh_Weaving_ERP.dbo.Process_Status_DesignNoWise
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
        Refno AS refno,
        LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
        CONVERT(varchar(10), podt, 120) AS podt,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(remark4, ''))) AS stage,
        LTRIM(RTRIM(ISNULL(OrdTyp, ''))) AS processSteps,
        LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
        LTRIM(RTRIM(ISNULL(Fabric, ''))) AS fabric,
        ISNULL(ord_qty, 0) AS ordQty,
        ISNULL(Rate, 0) AS rate,
        ISNULL(GryRate, 0) AS gryRate,
        ISNULL(nett, 0) AS nett
      FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      ORDER BY podt ASC, Refno ASC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT ROUND(ISNULL(SUM(ISNULL(Mtr, 0)), 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE LTRIM(RTRIM(ISNULL(Dc_type, ''))) = 'Process Delivery'
        AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT ROUND(ISNULL(SUM(ISNULL(Mtr, 0)), 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
      WHERE LTRIM(RTRIM(ISNULL(Inw_type, ''))) = 'Process_Return'
        AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        COUNT(*) AS pcs,
        ROUND(ISNULL(SUM(ISNULL(Mtr, 0)), 0), 2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
      WHERE LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
        AND LTRIM(RTRIM(ISNULL(Inw_type, ''))) IN ('Process Inward', 'Finishing Inward')
      GROUP BY LTRIM(RTRIM(ISNULL(V_order, ''))), LTRIM(RTRIM(ISNULL(Lotno, '')))
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(v_order, ''))) AS vOrder,
        ROUND(ISNULL(SUM(ISNULL(Chk_Mtr, 0)), 0), 2) AS chkMtr,
        ROUND(ISNULL(SUM(ISNULL(okmtr, 0)), 0), 2) AS passMtr,
        ROUND(ISNULL(SUM(ISNULL(Rtn_mtr, 0)), 0), 2) AS rtnMtr,
        ROUND(ISNULL(SUM(ISNULL(BitMtr, 0)), 0), 2) AS bitMtr,
        ROUND(ISNULL(SUM(ISNULL(Sh_Ex, 0)), 0), 2) AS shEx
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(v_order, '')))
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT
        Sord AS sord,
        LTRIM(RTRIM(ISNULL(Stype, ''))) AS stype,
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(Year_id, ''))) AS yearId,
        Refno AS refno,
        LTRIM(RTRIM(ISNULL(Pono, ''))) AS pono,
        CONVERT(varchar(10), Podt, 120) AS podt,
        LTRIM(RTRIM(ISNULL(Pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(Fabric, ''))) AS fabric,
        LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
        ISNULL(GryRate, 0) AS gryRate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        ISNULL(TPcs, 0) AS pcs,
        ISNULL(TMtrs, 0) AS mtrs,
        ISNULL(Rate, 0) AS rate,
        ISNULL(nett, 0) AS nett,
        ISNULL(BitMtr, 0) AS bitMtr,
        ISNULL(ShortMtr, 0) AS shortMtr,
        ISNULL(ExcesMtr, 0) AS excesMtr,
        LTRIM(RTRIM(ISNULL(Remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Process_order_DelyRcvdBills_Detail
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      ORDER BY Pono ASC, Sord ASC, Podt ASC, Refno ASC
    `, { dn })
  ]);

  const rv = rawViewRows[0] || {};
  const designGreyDely = round2(rv.greyDely !== undefined && rv.greyDely !== null ? rv.greyDely : (greyDelyRows[0] && greyDelyRows[0].mtr) || 0);
  const designGreyRtn = round2(rv.greyRtn !== undefined && rv.greyRtn !== null ? rv.greyRtn : (greyRetRows[0] && greyRetRows[0].mtr) || 0);
  const netGreyDely = round2(designGreyDely - designGreyRtn);

  // Build Lotno -> Checking map (handles Cloth_Inw_Chk rows where v_order is '-')
  const chkByLot = new Map();
  const chkByPoDirect = new Map();
  const emptyChk = () => ({ chkMtr: 0, passMtr: 0, rtnMtr: 0, bitMtr: 0, shEx: 0 });
  const addChk = (target, c) => {
    target.chkMtr = round2(target.chkMtr + (Number(c.chkMtr) || 0));
    target.passMtr = round2(target.passMtr + (Number(c.passMtr) || 0));
    target.rtnMtr = round2(target.rtnMtr + (Number(c.rtnMtr) || 0));
    target.bitMtr = round2(target.bitMtr + (Number(c.bitMtr) || 0));
    target.shEx = round2(target.shEx + (Number(c.shEx) || 0));
  };

  for (const c of chkLotRows) {
    const lk = cleanStr(c.lotNo).toUpperCase();
    if (lk && lk !== '-') {
      let agg = chkByLot.get(lk);
      if (!agg) { agg = emptyChk(); chkByLot.set(lk, agg); }
      addChk(agg, c);
    }
    const pk = cleanStr(c.vOrder).toUpperCase();
    if (pk && pk !== '-') {
      let agg = chkByPoDirect.get(pk);
      if (!agg) { agg = emptyChk(); chkByPoDirect.set(pk, agg); }
      addChk(agg, c);
    }
  }

  const inwByPo = new Map();
  for (const r of finInwLotRows) {
    const pk = cleanStr(r.vOrder).toUpperCase();
    if (!pk || pk === '-') continue;
    let cur = inwByPo.get(pk);
    if (!cur) { cur = { mtr: 0, pcs: 0, lots: [] }; inwByPo.set(pk, cur); }
    cur.mtr = round2(cur.mtr + (Number(r.mtr) || 0));
    cur.pcs += Number(r.pcs) || 0;
    const ln = cleanStr(r.lotNo);
    if (ln && ln !== '-' && !cur.lots.includes(ln)) cur.lots.push(ln);
  }

  const fabricType = cleanStr(rv.fabricType) || '-';

  // Aggregate exact PO-wise figures from dbo.Process_order_DelyRcvdBills_Detail (same source as ERP Process_order_DelyRcvdBills_Summary & Reports56/51)
  const lcByPo = new Map();
  for (const r of lifecycleRows) {
    const pk = cleanStr(r.pono).toUpperCase();
    if (!pk || pk === '-') continue;
    let agg = lcByPo.get(pk);
    if (!agg) {
      agg = { delyMtr: 0, inwMtr: 0, inwPcs: 0, passMtr: 0, rtnMtr: 0, bitMtr: 0, shortMtr: 0, excesMtr: 0, lots: [] };
      lcByPo.set(pk, agg);
    }
    const sord = Number(r.sord);
    if (sord === 2) {
      agg.delyMtr = round2(agg.delyMtr + (Number(r.mtrs) || 0));
    } else if (sord === 3) {
      const m = Number(r.mtrs) || 0;
      if (cleanStr(r.stype).toLowerCase() === 'sales return') {
        agg.delyMtr = round2(agg.delyMtr - m);
      }
      agg.inwMtr = round2(agg.inwMtr + m);
      agg.inwPcs += Number(r.pcs) || 0;
      agg.passMtr = round2(agg.passMtr + (Number(r.rate) || 0));
      agg.rtnMtr = round2(agg.rtnMtr + (Number(r.nett) || 0));
      agg.bitMtr = round2(agg.bitMtr + (Number(r.bitMtr) || 0));
      agg.shortMtr = round2(agg.shortMtr + (Number(r.shortMtr) || 0));
      agg.excesMtr = round2(agg.excesMtr + (Number(r.excesMtr) || 0));
      const ln = cleanStr(r.lotNo);
      if (ln && ln !== '-' && !agg.lots.includes(ln)) agg.lots.push(ln);
    }
  }

  // Exact ERP Process Order rows: PO-specific Grey Dely (Sord=2), Process Inward (Sord=3 TMtr), Checking (Sord=3 Pass/Rtn/Bit/Short/Excess)
  const processOrders = pos.map(p => {
    const k = cleanStr(p.pono).toUpperCase();
    const lc = lcByPo.get(k) || { delyMtr: 0, inwMtr: 0, inwPcs: 0, passMtr: 0, rtnMtr: 0, bitMtr: 0, shortMtr: 0, excesMtr: 0, lots: [] };
    const poGreyDely = round2(lc.delyMtr);
    const poGreyRtn = 0;
    const poNetGrey = round2(poGreyDely - poGreyRtn);
    const shortMtr = lc.shortMtr !== 0 ? round2(lc.shortMtr) : null;
    const excesMtr = round2(lc.excesMtr);
    const processLoss = poNetGrey > 0 ? round2(lc.inwMtr - poNetGrey) : round2(lc.inwMtr);
    const shrinkInwPct = poNetGrey > 0 ? round2((1 - (lc.inwMtr / poNetGrey)) * 100) : null;
    const shrinkPassPct = poNetGrey > 0 ? round2((1 - (lc.passMtr / poNetGrey)) * 100) : null;

    return {
      ...p,
      fabricType,
      ordQty: round2(p.ordQty),
      rate: round2(p.rate),
      gryRate: round2(p.gryRate),
      nett: round2(p.nett),
      greyDely: poGreyDely,
      greyRtn: poGreyRtn,
      greyNetDely: poNetGrey,
      inwMtr: lc.inwMtr,
      inwPcs: lc.inwPcs,
      lots: lc.lots,
      passMtr: lc.passMtr,
      rtnMtr: lc.rtnMtr,
      bitMtr: lc.bitMtr,
      shortMtr,
      excesMtr,
      processLoss,
      shrinkInwPct,
      shrinkPassPct
    };
  });

  // Exact Report_Master.aspx Buyer Order row (from dbo.Process_Status_DesignNoWise verbatim)
  const rawInw = round2(rv.prosInwd || 0);
  const rawPass = rv.passMtr === null || rv.passMtr === undefined ? null : round2(rv.passMtr);
  const rawRtn = rv.rtnMtr === null || rv.rtnMtr === undefined ? null : round2(rv.rtnMtr);
  const rawBit = rv.bitMtr === null || rv.bitMtr === undefined ? null : round2(rv.bitMtr);
  const rawShort = rv.shortMtr === null || rv.shortMtr === undefined ? null : round2(rv.shortMtr);
  const rawExcess = rv.excesMtr === null || rv.excesMtr === undefined ? null : round2(rv.excesMtr);
  const buyOrdMtr = round2(rv.ordMtr || 0);
  const buyDelyMtr = round2(rv.buyDelyMtr || 0);
  const buyDelyBal = round2(buyOrdMtr - buyDelyMtr);
  const buyLoss = netGreyDely > 0 ? round2(rawInw - netGreyDely) : round2(rawInw);
  const buyShrinkInw = netGreyDely > 0 ? round2((1 - (rawInw / netGreyDely)) * 100) : null;
  const buyShrinkPass = (netGreyDely > 0 && rawPass !== null) ? round2((1 - (rawPass / netGreyDely)) * 100) : null;

  const buyerOrder = {
    yearId: cleanStr(rv.yearId) || '-',
    orgSh: cleanStr(rv.orgSh) || '-',
    refno: rv.refno ?? '-',
    pono: cleanStr(rv.pono) || '-',
    refdt: rv.refdt || '-',
    partyName: cleanStr(rv.partyName) || '-',
    designNo: cleanStr(rv.designNo) || dn,
    qlty: cleanStr(rv.qlty) || '-',
    pattern: cleanStr(rv.pattern) || '-',
    ordType: cleanStr(rv.ordType) || '-',
    fabricType,
    merchandiser: cleanStr(rv.merchandiser) || '-',
    orderBy: cleanStr(rv.orderBy) || '-',
    ordMtr: buyOrdMtr,
    greyDely: designGreyDely,
    greyRtn: designGreyRtn,
    greyNetDely: netGreyDely,
    prosInwd: rawInw,
    passMtr: rawPass,
    rtnMtr: rawRtn,
    bitMtr: rawBit,
    shortMtr: rawShort,
    excesMtr: rawExcess,
    processLoss: buyLoss,
    shrinkInwPct: buyShrinkInw,
    shrinkPassPct: buyShrinkPass,
    buyDelyMtr,
    buyDelyBal,
    stockMtr: null
  };

  return {
    designNo: dn,
    buyerOrder,
    processOrders,
    pos: processOrders,
    lifecycleRows: lifecycleRows.map(normalizeLifecycleRow)
  };
}

function normalizeLifecycleRow(r) {
  const sord = Number(r.sord) || 0;
  const base = {
    sord,
    stype: cleanStr(r.stype),
    orgSh: cleanStr(r.orgSh) || '-',
    yearId: cleanStr(r.yearId) || '-',
    refno: r.refno,
    pono: cleanStr(r.pono) || '-',
    podt: r.podt || '-',
    partyName: cleanStr(r.partyName) || '-',
    designNo: cleanStr(r.designNo) || '-',
    fabric: cleanStr(r.fabric) || '-',
    color: cleanStr(r.color) || '-',
    gryRate: round2(r.gryRate),
    lotNo: cleanStr(r.lotNo) || '-',
    pcs: Number(r.pcs) || 0,
    mtrs: round2(r.mtrs),
    remarks: cleanStr(r.remarks),
    // Normalized meaning (translating ERP's overloaded Rate/nett/BitMtr/ShortMtr/ExcesMtr per Sord!)
    rate: 0,
    nettAmt: 0,
    billAmt: 0,
    otherAmt: 0,
    billNo: '',
    passMtr: 0,
    rtnMtr: 0,
    bitMtr: 0,
    shortMtr: 0,
    excesMtr: 0
  };
  if (sord === 1) {
    // Order Details
    base.rate = round2(r.rate);
    base.nettAmt = round2(r.nett);
  } else if (sord === 2) {
    // Delivery Details
    base.rate = round2(r.rate);
  } else if (sord === 3) {
    // Process Inward (in view: Rate=Pass/OK, nett=Rtn, BitMtr=Bit, ShortMtr=Exces(+), ExcesMtr=Short(-))
    base.passMtr = round2(r.rate);
    base.rtnMtr = round2(r.nett);
    base.bitMtr = round2(r.bitMtr);
    base.excesMtr = round2(r.shortMtr);
    base.shortMtr = round2(r.excesMtr);
  } else if (sord === 4) {
    // Bills Received (in view: Color=BillNo, Lotno=PtyDcno, Rate=Rate, nett=Oth, BitMtr=Amt, ShortMtr=NettAmt)
    base.billNo = cleanStr(r.color);
    base.rate = round2(r.rate);
    base.otherAmt = round2(r.nett);
    base.billAmt = round2(r.bitMtr);
    base.nettAmt = round2(r.shortMtr);
  }
  return base;
}

/**
 * Direct paginated query over dbo.Process_order_DelyRcvdBills_Detail (128k+ rows)
 * Strictly READ-ONLY.
 */
async function getProcessPoLifecycle({
  orgSh = 'ALL',
  yearId = 'ALL',
  sord = 'ALL',
  partyName = 'ALL',
  q = '',
  fromDate = '',
  toDate = '',
  page = 1,
  limit = 100,
  exportCsv = false,
  forceRefresh = false
} = {}) {
  const safePage = exportCsv ? 1 : Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = exportCsv
    ? Math.min(Math.max(1, parseInt(limit, 10) || 50000), 50000)
    : Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const offset = (safePage - 1) * safeLimit;

  const params = { off: offset, lim: safeLimit };
  const baseConds = ['1=1'];
  if (orgSh && orgSh !== 'ALL') { params.orgSh = cleanStr(orgSh).toUpperCase(); baseConds.push("LTRIM(RTRIM(ISNULL(Org_sh, ''))) = @orgSh"); }
  if (yearId && yearId !== 'ALL') { params.yearId = cleanStr(yearId); baseConds.push("LTRIM(RTRIM(ISNULL(Year_id, ''))) = @yearId"); }
  if (partyName && partyName !== 'ALL' && partyName !== 'All') { params.party = cleanStr(partyName); baseConds.push("LTRIM(RTRIM(ISNULL(Pnam, ''))) = @party"); }
  if (fromDate) { params.fromDt = fromDate; baseConds.push('Podt >= @fromDt'); }
  if (toDate) { params.toDt = `${toDate} 23:59:59`; baseConds.push('Podt <= @toDt'); }

  const tokens = cleanStr(q).split(/[\s,;]+/).filter(Boolean).slice(0, 12);
  if (tokens.length > 0) {
    const ors = tokens.map((tok, i) => {
      params[`lq${i}`] = `%${tok}%`;
      return `(Designno LIKE @lq${i} OR Pono LIKE @lq${i} OR Pnam LIKE @lq${i} OR Lotno LIKE @lq${i} OR Color LIKE @lq${i} OR Fabric LIKE @lq${i} OR Remarks LIKE @lq${i} OR CAST(Refno AS VARCHAR(30)) LIKE @lq${i})`;
    });
    baseConds.push(`(${ors.join(' OR ')})`);
  }

  const baseWhere = baseConds.join(' AND ');
  const fullConds = [...baseConds];
  if (sord && sord !== 'ALL' && ['1', '2', '3', '4'].includes(String(sord))) {
    params.sord = Number(sord);
    fullConds.push('Sord = @sord');
  }
  const fullWhere = fullConds.join(' AND ');

  const cacheKey = `procLifecycle:${JSON.stringify({ orgSh, yearId, sord, partyName, q, fromDate, toDate, safePage, safeLimit, exportCsv })}`;
  const res = await fetchWithDedupe(cacheKey, PDS_FRESH_MS, PDS_STALE_MS, async () => {
    const t0 = Date.now();
    const [breakdownRows, rows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT Sord AS sord, COUNT(*) AS rows, ROUND(ISNULL(SUM(ISNULL(TMtrs, 0)), 0), 2) AS mtrs
        FROM Dinesh_Weaving_ERP.dbo.Process_order_DelyRcvdBills_Detail
        WHERE ${baseWhere}
        GROUP BY Sord
        ORDER BY Sord
      `, params),
      executeReadOnlyQuery(`
        SELECT
          Sord AS sord,
          LTRIM(RTRIM(ISNULL(Stype, ''))) AS stype,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(Year_id, ''))) AS yearId,
          Refno AS refno,
          LTRIM(RTRIM(ISNULL(Pono, ''))) AS pono,
          CONVERT(varchar(10), Podt, 120) AS podt,
          LTRIM(RTRIM(ISNULL(Pnam, ''))) AS partyName,
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(Fabric, ''))) AS fabric,
          LTRIM(RTRIM(ISNULL(Color, ''))) AS color,
          ISNULL(GryRate, 0) AS gryRate,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          ISNULL(TPcs, 0) AS pcs,
          ISNULL(TMtrs, 0) AS mtrs,
          ISNULL(Rate, 0) AS rate,
          ISNULL(nett, 0) AS nett,
          ISNULL(BitMtr, 0) AS bitMtr,
          ISNULL(ShortMtr, 0) AS shortMtr,
          ISNULL(ExcesMtr, 0) AS excesMtr,
          LTRIM(RTRIM(ISNULL(Remarks, ''))) AS remarks
        FROM Dinesh_Weaving_ERP.dbo.Process_order_DelyRcvdBills_Detail
        WHERE ${fullWhere}
        ORDER BY Podt DESC, Pono DESC, Sord ASC, Refno DESC
        OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
      `, params)
    ]);

    const bySord = { ALL: { rows: 0, mtrs: 0 }, 1: { rows: 0, mtrs: 0 }, 2: { rows: 0, mtrs: 0 }, 3: { rows: 0, mtrs: 0 }, 4: { rows: 0, mtrs: 0 } };
    for (const b of breakdownRows) {
      const k = Number(b.sord);
      const cnt = Number(b.rows) || 0;
      const m = round2(b.mtrs);
      bySord.ALL.rows += cnt;
      bySord.ALL.mtrs = round2(bySord.ALL.mtrs + m);
      if (bySord[k]) { bySord[k].rows = cnt; bySord[k].mtrs = m; }
    }
    const activeKey = (sord && ['1', '2', '3', '4'].includes(String(sord))) ? Number(sord) : 'ALL';
    const totalMatched = bySord[activeKey].rows;
    const totalPages = Math.max(1, Math.ceil(totalMatched / safeLimit));

    return {
      queryTimeMs: Date.now() - t0,
      page: Math.min(safePage, totalPages),
      limit: safeLimit,
      totalPages,
      totalMatched,
      bySord,
      rows: rows.map(normalizeLifecycleRow)
    };
  }, forceRefresh);
  return res.data;
}

module.exports = {
  getProcessDesignStatus,
  getProcessDesignStatusDetail,
  getProcessPoLifecycle
};
