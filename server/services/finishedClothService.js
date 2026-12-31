const { executeReadOnlyQuery } = require('../config/db');
const { formatDate } = require('./otdService');
const { fetchWithDedupe } = require('../utils/cache');

const FIN_SNAP_FRESH_MS = 3 * 60 * 1000;
const FIN_SNAP_STALE_MS = 30 * 60 * 1000;

// Exact non-subquery replacement for slow dbo.Cloth_Pur_Inw view (3,378ms -> 309ms, 0 diffs across 12,522 designs)
const CLOTH_PUR_INW_FAST_SQL = `(
  SELECT DISTINCT
    year_id, refno, Inwdt, Inw_type, V_order, S_order, ycod, yname, DCNo, Dcdt, Lotno, DesignNo,
    Fabric_Name, reed, pick, wid, pin, TPCNO AS Pcno, TMtr, Pcs_detail, remarks, UserId, UserName,
    Ord_Mtr, Pcty, At, InwSkg, Dlyno, lotid, YSt_Mode, YSt, Org_sh, Inw_Designno
  FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
)`;

function round2(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function cleanStr(v) {
  return String(v ?? '').trim();
}

const GROUP_INW_TYPES = {
  GROUP_PURCHASE_OPENING: ['Purchase', 'Opening'],
  GROUP_TRANSFERS: ['MIll to Mill', 'LOT Transfer', 'Finishing Inward'],
  GROUP_RETURNS: ['Sales Return', 'Process Return', 'Reprocess Inward']
};

const SORT_SQL_MAP = {
  date_desc: 'c.Inwdt DESC, c.refno DESC, c.year_id DESC, c.lotid DESC',
  date_asc: 'c.Inwdt ASC, c.refno ASC, c.year_id ASC, c.lotid ASC',
  mtr_desc: 'ISNULL(c.TMtr, 0) DESC, c.Inwdt DESC, c.refno DESC',
  refno_desc: 'c.refno DESC, c.Inwdt DESC, c.year_id DESC',
  design_asc: "LTRIM(RTRIM(ISNULL(c.DesignNo, ''))) ASC, c.Inwdt DESC, c.refno DESC"
};

function buildFinishedWhere(filters = {}, { includeInwType = true } = {}) {
  const conds = ['1=1'];
  const params = {};

  if (filters.fromDate) {
    params.fromDt = filters.fromDate;
    conds.push('c.Inwdt >= @fromDt');
  }
  if (filters.toDate) {
    params.toDt = `${filters.toDate} 23:59:59`;
    conds.push('c.Inwdt <= @toDt');
  }
  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    params.catPrefix = `${cat}%`;
    conds.push("LTRIM(RTRIM(ISNULL(c.DesignNo, ''))) LIKE @catPrefix");
  }
  if (filters.yearId && filters.yearId !== 'ALL' && filters.yearId !== 'All') {
    params.yearId = cleanStr(filters.yearId);
    conds.push("LTRIM(RTRIM(ISNULL(c.year_id, ''))) = @yearId");
  }
  if (filters.partyName && filters.partyName !== 'All' && filters.partyName !== 'ALL') {
    params.partyName = cleanStr(filters.partyName);
    conds.push("LTRIM(RTRIM(ISNULL(c.yname, ''))) = @partyName");
  }
  if (filters.fabricType && filters.fabricType !== 'All' && filters.fabricType !== 'ALL') {
    params.fabricType = cleanStr(filters.fabricType);
    conds.push("LTRIM(RTRIM(ISNULL(c.Fabric_type, ''))) = @fabricType");
  }
  const hasMerchFilter = Boolean(filters.merchandiser && filters.merchandiser !== 'All' && filters.merchandiser !== 'ALL');
  if (hasMerchFilter) {
    params.merchName = cleanStr(filters.merchandiser);
    conds.push("EXISTS (SELECT 1 FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting bp WHERE bp.Designno = c.DesignNo AND LTRIM(RTRIM(ISNULL(bp.Merchandiser, ''))) = @merchName)");
  }

  const tokens = cleanStr(filters.designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      const k = `fq${i}`;
      params[k] = `%${tok}%`;
      return `(c.DesignNo LIKE @${k} OR CAST(c.refno AS VARCHAR(30)) LIKE @${k} OR c.Lotno LIKE @${k} OR c.DCNo LIKE @${k} OR c.V_order LIKE @${k})`;
    });
    conds.push(`(${orClauses.join(' OR ')})`);
  }

  if (includeInwType && filters.inwType && filters.inwType !== 'ALL') {
    const key = cleanStr(filters.inwType);
    const grp = GROUP_INW_TYPES[key];
    if (grp) {
      const ph = grp.map((t, idx) => {
        params[`gt${idx}`] = t;
        return `@gt${idx}`;
      }).join(', ');
      conds.push(`LTRIM(RTRIM(ISNULL(c.Inw_type, ''))) IN (${ph})`);
    } else {
      params.inwType = key;
      conds.push("LTRIM(RTRIM(ISNULL(c.Inw_type, ''))) = @inwType");
    }
  }

  return { whereSql: conds.join(' AND '), params, hasMerchFilter };
}

/**
 * Cached rate/fabricType lookups + full deduplicated Cloth_Final_Inw snapshot (309ms vs 3,378ms view scan!)
 * All filter combos, KPIs, type breakdowns, sorting & pagination execute in pure JS in ~10-25ms.
 */
async function loadFinishedInwardSnapshot(forceRefresh = false) {
  return fetchWithDedupe('finished:inwardSnap:all', FIN_SNAP_FRESH_MS, FIN_SNAP_STALE_MS, async () => {
    const [rawRows, boRows, cdoRows, merchMap] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT DISTINCT
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS year_id,
          refno,
          CONVERT(varchar(10), Inwdt, 120) AS inwDate,
          LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
          LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
          LTRIM(RTRIM(ISNULL(S_order, ''))) AS sOrder,
          ycod,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
          LTRIM(RTRIM(ISNULL(DCNo, ''))) AS dcNo,
          CONVERT(varchar(10), Dcdt, 120) AS dcDate,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
          ISNULL(reed, 0) AS reed,
          ISNULL(pick, 0) AS pick,
          ISNULL(wid, 0) AS wid,
          ISNULL(pin, 0) AS pin,
          ISNULL(TPCNO, 0) AS pcs,
          ISNULL(TMtr, 0) AS mtr,
          LTRIM(RTRIM(ISNULL(Pcs_detail, ''))) AS pcsDetail,
          LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks,
          LTRIM(RTRIM(ISNULL(UserId, ''))) AS userId,
          LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
          ISNULL(Ord_Mtr, 0) AS ordMtr,
          LTRIM(RTRIM(ISNULL(Pcty, ''))) AS pcty,
          LTRIM(RTRIM(ISNULL(At, ''))) AS atVal,
          ISNULL(InwSkg, 0) AS inwSkg,
          LTRIM(RTRIM(ISNULL(Dlyno, ''))) AS dlyNo,
          lotid,
          YSt_Mode AS ystMode,
          LTRIM(RTRIM(ISNULL(YSt, ''))) AS yst,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(Inw_Designno, ''))) AS inwDesignNo
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn, LTRIM(RTRIM(ISNULL(Fabric_Type, ''))) AS ft
        FROM Dinesh_Weaving_ERP.dbo.Buyer_Order
        WHERE DesignNo IS NOT NULL AND LTRIM(RTRIM(DesignNo)) <> ''
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(ISNULL(designno, ''))) AS dn, LTRIM(RTRIM(ISNULL(pono, ''))) AS po, ISNULL(rate, 0) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
        WHERE designno IS NOT NULL
      `),
      loadMerchByDesignMap()
    ]);

    const boFabricMap = new Map();
    for (const b of boRows) {
      const k = cleanStr(b.dn).toUpperCase();
      if (k && !boFabricMap.has(k)) boFabricMap.set(k, cleanStr(b.ft) || '-');
    }
    const cdoRateMap = new Map();
    for (const c of cdoRows) {
      const k = `${cleanStr(c.dn).toUpperCase()}|${cleanStr(c.po).toUpperCase()}`;
      if (!cdoRateMap.has(k)) cdoRateMap.set(k, Number(c.rate) || 0);
    }

    const parties = new Set();
    const yearIds = new Set();
    const fabricTypes = new Set();
    const merchSet = new Set();
    const inwTypeCounts = new Map();

    const rows = rawRows.map(r => {
      const dn = cleanStr(r.designNo);
      const dnUp = dn.toUpperCase();
      const voUp = cleanStr(r.vOrder).toUpperCase();
      const ft = boFabricMap.get(dnUp) || '-';
      const rate = cdoRateMap.get(`${dnUp}|${voUp}`) || 0;
      const merch = merchMap.get(dnUp) || '';
      const inwDt = r.inwDate || '';
      if (r.partyName) parties.add(r.partyName);
      if (r.year_id) yearIds.add(r.year_id);
      if (ft) fabricTypes.add(ft);
      if (merch) merchSet.add(merch);
      if (r.inwType) inwTypeCounts.set(r.inwType, (inwTypeCounts.get(r.inwType) || 0) + 1);
      return {
        ...r,
        desn: '-',
        rate,
        oth: 0,
        maxPcNo: 0,
        pcid: '',
        chk: 0,
        deliveryMtr: 0,
        fabricType: ft,
        merchandiser: merch,
        _dnUp: dnUp,
        _inwDt: inwDt,
        _searchHay: `${dn} ${r.refno} ${r.lotNo} ${r.dcNo} ${r.vOrder}`.toLowerCase()
      };
    });

    // Default sort (date_desc) pre-applied so unfiltered hits skip sorting 41k rows!
    rows.sort((a, b) => {
      if (a._inwDt !== b._inwDt) return b._inwDt.localeCompare(a._inwDt);
      if ((b.refno || 0) !== (a.refno || 0)) return (Number(b.refno) || 0) - (Number(a.refno) || 0);
      if (a.year_id !== b.year_id) return b.year_id.localeCompare(a.year_id);
      return (Number(b.lotid) || 0) - (Number(a.lotid) || 0);
    });

    return {
      rows,
      cdoRateMap,
      options: {
        parties: Array.from(parties).sort((a, b) => a.localeCompare(b)),
        yearIds: Array.from(yearIds).sort((a, b) => b.localeCompare(a)),
        fabricTypes: Array.from(fabricTypes).sort((a, b) => a.localeCompare(b)),
        merchandisers: Array.from(merchSet).sort((a, b) => a.localeCompare(b)),
        inwTypes: Array.from(inwTypeCounts.entries()).sort((a, b) => b[1] - a[1]).map(([k]) => k)
      }
    };
  }, forceRefresh);
}

/**
 * Distinct dropdown filter options derived instantly from cached Cloth_Final_Inw snapshot
 */
async function getFinishedInwardFilterOptions() {
  const snap = await loadFinishedInwardSnapshot(false);
  return snap.data.options;
}

async function loadMerchByDesignMap() {
  const res = await fetchWithDedupe('finished:merchByDesign', 2 * 60 * 1000, 20 * 60 * 1000, async () => {
    const rows = await executeReadOnlyQuery(`
      SELECT LTRIM(RTRIM(Designno)) AS dn, LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merch
      FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
      WHERE Designno IS NOT NULL AND LTRIM(RTRIM(Designno)) <> ''
        AND LTRIM(RTRIM(ISNULL(Merchandiser, ''))) <> ''
    `);
    const m = new Map();
    for (const r of rows) {
      const k = cleanStr(r.dn).toUpperCase();
      if (k) m.set(k, cleanStr(r.merch));
    }
    return m;
  }, false);
  return res.data || new Map();
}

/**
 * Paginated Finished Cloth Inward Register & Summary from dbo.Cloth_Pur_Inw
 */
async function getFinishedInwardData({
  fromDate = '',
  toDate = '',
  designQuery = '',
  partyName = 'All',
  fabricType = 'All',
  merchandiser = 'All',
  yearId = 'ALL',
  orderCategory = 'ALL',
  inwType = 'ALL',
  sortBy = 'date_desc',
  page = 1,
  limit = 100,
  exportCsv = false
} = {}) {
  const t0 = Date.now();
  const safePage = exportCsv ? 1 : Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = exportCsv
    ? Math.min(Math.max(1, parseInt(limit, 10) || 50000), 50000)
    : Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const offset = (safePage - 1) * safeLimit;

  const snap = await loadFinishedInwardSnapshot(false);
  const allSnapRows = snap.data.rows;

  const fDt = cleanStr(fromDate);
  const tDt = cleanStr(toDate);
  const cat = (orderCategory && orderCategory !== 'ALL') ? cleanStr(orderCategory).toUpperCase() : '';
  const yr = (yearId && yearId !== 'ALL' && yearId !== 'All') ? cleanStr(yearId) : '';
  const pName = (partyName && partyName !== 'All' && partyName !== 'ALL') ? cleanStr(partyName) : '';
  const fType = (fabricType && fabricType !== 'All' && fabricType !== 'ALL') ? cleanStr(fabricType) : '';
  const mName = (merchandiser && merchandiser !== 'All' && merchandiser !== 'ALL') ? cleanStr(merchandiser) : '';
  const tokens = cleanStr(designQuery).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  const hasAnyBaseFilter = Boolean(fDt || tDt || cat || yr || pName || fType || mName || tokens.length > 0);

  const baseMatched = hasAnyBaseFilter
    ? allSnapRows.filter(r => {
        if (fDt && (!r._inwDt || r._inwDt < fDt)) return false;
        if (tDt && (!r._inwDt || r._inwDt > tDt)) return false;
        if (cat && !r._dnUp.startsWith(cat)) return false;
        if (yr && r.year_id !== yr) return false;
        if (pName && r.partyName !== pName) return false;
        if (fType && r.fabricType !== fType) return false;
        if (mName && r.merchandiser !== mName) return false;
        if (tokens.length > 0 && !tokens.some(tok => r._searchHay.includes(tok))) return false;
        return true;
      })
    : allSnapRows;

  let allRows = 0;
  let allPcs = 0;
  let allMtr = 0;
  let minDt = '';
  let maxDt = '';
  const byInwType = {};

  for (const r of baseMatched) {
    const t = r.inwType || 'Other';
    let e = byInwType[t];
    if (!e) { e = { inwType: t, rows: 0, pcs: 0, mtr: 0 }; byInwType[t] = e; }
    const pcs = Number(r.pcs) || 0;
    const mtr = Number(r.mtr) || 0;
    e.rows += 1;
    e.pcs += pcs;
    e.mtr += mtr;
    allRows += 1;
    allPcs += pcs;
    allMtr += mtr;
    if (r._inwDt) {
      if (!minDt || r._inwDt < minDt) minDt = r._inwDt;
      if (!maxDt || r._inwDt > maxDt) maxDt = r._inwDt;
    }
  }
  for (const k of Object.keys(byInwType)) {
    byInwType[k].mtr = round2(byInwType[k].mtr);
  }

  let matched = baseMatched;
  if (inwType && inwType !== 'ALL') {
    const key = cleanStr(inwType);
    const grp = GROUP_INW_TYPES[key];
    if (grp) {
      const gSet = new Set(grp);
      matched = baseMatched.filter(r => gSet.has(r.inwType));
    } else {
      matched = baseMatched.filter(r => r.inwType === key);
    }
  }

  const sortKey = cleanStr(sortBy) || 'date_desc';
  if (sortKey !== 'date_desc') {
    matched = [...matched];
    if (sortKey === 'date_asc') {
      matched.sort((a, b) => a._inwDt.localeCompare(b._inwDt) || (Number(a.refno) || 0) - (Number(b.refno) || 0));
    } else if (sortKey === 'mtr_desc') {
      matched.sort((a, b) => (Number(b.mtr) || 0) - (Number(a.mtr) || 0) || b._inwDt.localeCompare(a._inwDt));
    } else if (sortKey === 'refno_desc') {
      matched.sort((a, b) => (Number(b.refno) || 0) - (Number(a.refno) || 0) || b._inwDt.localeCompare(a._inwDt));
    } else if (sortKey === 'design_asc') {
      matched.sort((a, b) => a._dnUp.localeCompare(b._dnUp) || b._inwDt.localeCompare(a._inwDt));
    }
  }

  const sumGroup = (types) => types.reduce(
    (acc, t) => {
      const e = byInwType[t];
      if (e) { acc.rows += e.rows; acc.pcs += e.pcs; acc.mtr = round2(acc.mtr + e.mtr); }
      return acc;
    },
    { rows: 0, pcs: 0, mtr: 0 }
  );

  let filteredStats;
  if (inwType && inwType !== 'ALL') {
    const key = cleanStr(inwType);
    const grp = GROUP_INW_TYPES[key];
    const hit = grp ? sumGroup(grp) : (byInwType[key] || { rows: 0, pcs: 0, mtr: 0 });
    filteredStats = { totalRows: hit.rows, totalMtr: hit.mtr, totalPcs: hit.pcs };
  } else {
    filteredStats = { totalRows: allRows, totalMtr: round2(allMtr), totalPcs: allPcs };
  }

  const totalPages = Math.max(1, Math.ceil(filteredStats.totalRows / safeLimit));
  const pageSlice = matched.slice(offset, offset + safeLimit);
  const rowRecords = pageSlice.map(({ _dnUp, _inwDt, _searchHay, ...rest }) => rest);
  const [inspMap, outLinkMap] = await Promise.all([
    loadInspectionSummariesForRows(rowRecords),
    loadOutwardLinksForInwardRows(rowRecords)
  ]);

  return {
    queryTimeMs: Date.now() - t0,
    page: Math.min(safePage, totalPages),
    limit: safeLimit,
    totalPages,
    totalMatched: filteredStats.totalRows,
    filteredTotalMtr: filteredStats.totalMtr,
    filteredTotalPcs: filteredStats.totalPcs,
    summary: {
      totalRows: allRows,
      totalPcs: allPcs,
      totalMtr: round2(allMtr),
      minDate: minDt || '-',
      maxDate: maxDt || '-',
      processInward: byInwType['Process Inward'] || { rows: 0, pcs: 0, mtr: 0 },
      purchaseOpening: sumGroup(GROUP_INW_TYPES.GROUP_PURCHASE_OPENING),
      transfers: sumGroup(GROUP_INW_TYPES.GROUP_TRANSFERS),
      returnsReprocess: sumGroup(GROUP_INW_TYPES.GROUP_RETURNS),
      byInwType: Object.values(byInwType)
    },
    rows: rowRecords.map(r => {
      const ik = `${cleanStr(r.designNo).toUpperCase()}|${cleanStr(r.lotNo).toUpperCase()}`;
      const insp = inspMap.get(ik) || null;
      const dlyKey = cleanStr(r.dlyNo).toUpperCase();
      const outLink = (dlyKey && dlyKey !== '-') ? (outLinkMap.get(dlyKey) || null) : null;
      const dlyTypes = insp && insp.dlyMap ? Array.from(insp.dlyMap.entries()).map(([t, m]) => `${t} (${m}m)`).join(', ') : '';
      return {
        ...r,
        reed: round2(r.reed),
        pick: round2(r.pick),
        wid: round2(r.wid),
        mtr: round2(r.mtr),
        ordMtr: round2(r.ordMtr),
        rate: round2(r.rate),
        inwSkg: round2(r.inwSkg),
        inwDate: r.inwDate || '-',
        dcDate: r.dcDate || '-',
        chkMtr: insp ? insp.chkMtr : 0,
        okMtr: insp ? insp.okMtr : 0,
        rtnMtr: insp ? insp.rtnMtr : 0,
        bitMtr: insp ? insp.bitMtr : 0,
        shEx: insp ? insp.shEx : 0,
        soldMtr: insp ? insp.billedMtr : 0,
        packedStockMtr: insp ? insp.packedStockMtr : 0,
        checkStockMtr: insp ? insp.checkStockMtr : 0,
        inspStatus: deriveLotInspStatus(insp, r.inwType),
        inspDlyInfo: dlyTypes,
        outMatched: Boolean(outLink),
        outDcDate: outLink ? outLink.dcDate : '',
        outDcType: outLink ? outLink.dcType : '',
        outMtr: outLink ? outLink.outMtr : 0,
        outPcs: outLink ? outLink.outPcs : 0,
        outMill: outLink ? outLink.mill : '',
        outProcType: outLink ? outLink.procType : ''
      };
    })
  };
}

const TRANSFER_SORT_SQL_MAP = {
  date_desc: 't.Dcdt DESC, t.Dcno DESC',
  date_asc: 't.Dcdt ASC, t.Dcno ASC',
  mtr_desc: 't.trfMtr DESC, t.Dcdt DESC',
  sold_desc: 'ISNULL(s.soldMtr, 0) DESC, t.Dcdt DESC',
  unsold_first: 'CASE WHEN ISNULL(s.soldMtr, 0) <= 0 THEN 0 WHEN ISNULL(s.soldMtr, 0) < t.trfMtr * 0.98 THEN 1 ELSE 2 END ASC, t.Dcdt DESC',
  design_asc: 't.toDesign ASC, t.Dcdt DESC'
};

function buildFinalTransferWhere(filters = {}, { includeDcType = true } = {}) {
  const conds = [
    "LTRIM(RTRIM(ISNULL(Dc_type, ''))) <> 'Mill Delivery'",
    "ISNULL(LTRIM(RTRIM(inw_Designno)), '') <> ''",
    "ISNULL(LTRIM(RTRIM(DesignNo)), '') <> ''",
    "LTRIM(RTRIM(inw_Designno)) <> LTRIM(RTRIM(DesignNo))",
    "LTRIM(RTRIM(inw_Designno)) NOT LIKE '%CDO%'"
  ];
  const params = {};

  if (filters.fromDate) {
    params.tFrom = filters.fromDate;
    conds.push('Dcdt >= @tFrom');
  }
  if (filters.toDate) {
    params.tTo = `${filters.toDate} 23:59:59`;
    conds.push('Dcdt <= @tTo');
  }
  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    params.tCat = `${cat}%`;
    conds.push('(LTRIM(RTRIM(inw_Designno)) LIKE @tCat OR LTRIM(RTRIM(DesignNo)) LIKE @tCat)');
  }
  if (includeDcType && filters.dcType && filters.dcType !== 'ALL') {
    params.tDcType = cleanStr(filters.dcType);
    conds.push("LTRIM(RTRIM(ISNULL(Dc_type, ''))) = @tDcType");
  }

  const tokens = cleanStr(filters.designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      const k = `tq${i}`;
      params[k] = `%${tok}%`;
      return `(inw_Designno LIKE @${k} OR DesignNo LIKE @${k} OR Dcno_Yearid LIKE @${k} OR Lotno LIKE @${k} OR V_Order LIKE @${k})`;
    });
    conds.push(`(${orClauses.join(' OR ')})`);
  }

  return { whereSql: conds.join(' AND '), params };
}

/**
 * Design-to-Design transfers from dbo.Cloth_Final_Dly tracked through dbo.Cloth_Sales (Domestic + Export)
 * STRICTLY READ-ONLY
 */
async function getFinishedClothTransfers({
  fromDate = '',
  toDate = '',
  designQuery = '',
  dcType = 'ALL',
  salesStatus = 'ALL',
  orderCategory = 'ALL',
  sortBy = 'date_desc',
  page = 1,
  limit = 100,
  exportCsv = false
} = {}) {
  const t0 = Date.now();
  const safePage = exportCsv ? 1 : Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = exportCsv
    ? Math.min(Math.max(1, parseInt(limit, 10) || 50000), 50000)
    : Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const offset = (safePage - 1) * safeLimit;
  const orderSql = TRANSFER_SORT_SQL_MAP[cleanStr(sortBy)] || TRANSFER_SORT_SQL_MAP.date_desc;

  const baseFilter = { fromDate, toDate, designQuery, dcType, orderCategory };
  const baseWhere = buildFinalTransferWhere(baseFilter, { includeDcType: false });
  const fullWhere = buildFinalTransferWhere(baseFilter, { includeDcType: true });

  let salesCond = '1=1';
  const ss = cleanStr(salesStatus).toUpperCase();
  if (ss === 'SOLD') {
    salesCond = 'ISNULL(s.soldMtr, 0) > 0 AND (ISNULL(s.soldMtr, 0) >= t.trfMtr * 0.98 OR (t.trfMtr - ISNULL(s.soldMtr, 0)) <= 1)';
  } else if (ss === 'PARTIAL') {
    salesCond = 'ISNULL(s.soldMtr, 0) > 0 AND ISNULL(s.soldMtr, 0) < t.trfMtr * 0.98 AND (t.trfMtr - ISNULL(s.soldMtr, 0)) > 1';
  } else if (ss === 'UNSOLD') {
    salesCond = 'ISNULL(s.soldMtr, 0) <= 0';
  }

  const baseCteSql = `
    WITH Trf AS (
      SELECT
        Dcno,
        Dcdt,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS trfDate,
        LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
        MAX(LTRIM(RTRIM(ISNULL(Process_type, '')))) AS processType,
        LTRIM(RTRIM(inw_Designno)) AS fromDesign,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        MAX(LTRIM(RTRIM(ISNULL(V_Order, '')))) AS vOrder,
        MAX(LTRIM(RTRIM(ISNULL(Vendor_Name, '')))) AS partyName,
        MIN(LTRIM(RTRIM(ISNULL(Lotno, '')))) AS lotNo,
        COUNT(DISTINCT NULLIF(LTRIM(RTRIM(ISNULL(Lotno, ''))), '')) AS lotCount,
        MAX(LTRIM(RTRIM(ISNULL(Fabric_Name, '')))) AS fabricName,
        COUNT(*) AS pcs,
        SUM(ISNULL(Mtr, 0)) AS trfMtr,
        MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
        MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName,
        MAX(LTRIM(RTRIM(ISNULL(Vehicle_No, '')))) AS vehicleNo
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE ${baseWhere.whereSql}
      GROUP BY Dcno, Dcdt, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120),
               LTRIM(RTRIM(ISNULL(Dc_type, ''))), LTRIM(RTRIM(inw_Designno)), LTRIM(RTRIM(DesignNo))
    ),
    ScopedTargets AS (
      SELECT DISTINCT toDesign FROM Trf
    ),
    Sal AS (
      SELECT
        LTRIM(RTRIM(cs.Designno)) AS designNo,
        SUM(ISNULL(cs.Mtr, 0)) AS soldMtr,
        COUNT(DISTINCT CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20)))) AS invCount,
        CONVERT(varchar(10), MIN(cs.INVDt), 120) AS firstSaleDate,
        CONVERT(varchar(10), MAX(cs.INVDt), 120) AS lastSaleDate,
        SUM(ISNULL(cs.Amount, 0)) AS saleAmt,
        SUM(ISNULL(cs.NetAmt, 0)) AS saleNetAmt,
        MAX(LTRIM(RTRIM(ISNULL(cs.Party_Name, '')))) AS buyerName,
        MAX(LTRIM(RTRIM(ISNULL(cs.Inv_Mode, '')))) AS invMode
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      INNER JOIN ScopedTargets st ON st.toDesign = LTRIM(RTRIM(cs.Designno))
      WHERE ISNULL(cs.cancel, 0) = 0
      GROUP BY LTRIM(RTRIM(cs.Designno))
    )
  `;

  const fullCteSql = `
    WITH Trf AS (
      SELECT
        Dcno,
        Dcdt,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS trfDate,
        LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
        MAX(LTRIM(RTRIM(ISNULL(Process_type, '')))) AS processType,
        LTRIM(RTRIM(inw_Designno)) AS fromDesign,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        MAX(LTRIM(RTRIM(ISNULL(V_Order, '')))) AS vOrder,
        MAX(LTRIM(RTRIM(ISNULL(Vendor_Name, '')))) AS partyName,
        MIN(LTRIM(RTRIM(ISNULL(Lotno, '')))) AS lotNo,
        COUNT(DISTINCT NULLIF(LTRIM(RTRIM(ISNULL(Lotno, ''))), '')) AS lotCount,
        MAX(LTRIM(RTRIM(ISNULL(Fabric_Name, '')))) AS fabricName,
        COUNT(*) AS pcs,
        SUM(ISNULL(Mtr, 0)) AS trfMtr,
        MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS remarks,
        MAX(LTRIM(RTRIM(ISNULL(UserName, '')))) AS userName,
        MAX(LTRIM(RTRIM(ISNULL(Vehicle_No, '')))) AS vehicleNo
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE ${fullWhere.whereSql}
      GROUP BY Dcno, Dcdt, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120),
               LTRIM(RTRIM(ISNULL(Dc_type, ''))), LTRIM(RTRIM(inw_Designno)), LTRIM(RTRIM(DesignNo))
    ),
    ScopedTargets AS (
      SELECT DISTINCT toDesign FROM Trf
    ),
    Sal AS (
      SELECT
        LTRIM(RTRIM(cs.Designno)) AS designNo,
        SUM(ISNULL(cs.Mtr, 0)) AS soldMtr,
        COUNT(DISTINCT CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20)))) AS invCount,
        CONVERT(varchar(10), MIN(cs.INVDt), 120) AS firstSaleDate,
        CONVERT(varchar(10), MAX(cs.INVDt), 120) AS lastSaleDate,
        SUM(ISNULL(cs.Amount, 0)) AS saleAmt,
        SUM(ISNULL(cs.NetAmt, 0)) AS saleNetAmt,
        MAX(LTRIM(RTRIM(ISNULL(cs.Party_Name, '')))) AS buyerName,
        MAX(LTRIM(RTRIM(ISNULL(cs.Inv_Mode, '')))) AS invMode
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      INNER JOIN ScopedTargets st ON st.toDesign = LTRIM(RTRIM(cs.Designno))
      WHERE ISNULL(cs.cancel, 0) = 0
      GROUP BY LTRIM(RTRIM(cs.Designno))
    ),
    Inw AS (
      SELECT
        LTRIM(RTRIM(pi.DesignNo)) AS designNo,
        SUM(ISNULL(pi.TMtr, 0)) AS inwMtr,
        COUNT(DISTINCT pi.refno) AS inwCount
      FROM ${CLOTH_PUR_INW_FAST_SQL} pi
      INNER JOIN ScopedTargets st ON st.toDesign = LTRIM(RTRIM(pi.DesignNo))
      GROUP BY LTRIM(RTRIM(pi.DesignNo))
    )
  `;

  // Cache summary & DC type breakdown independently so pagination/sort/status switches skip 2 full CTE scans
  const baseCacheKey = `finTrfBase:${JSON.stringify({ fromDate, toDate, designQuery, orderCategory })}`;
  const basePromise = fetchWithDedupe(baseCacheKey, 2 * 60 * 1000, 20 * 60 * 1000, async () => {
    const [sRows, tRows] = await Promise.all([
      executeReadOnlyQuery(`
        ${baseCteSql}
        SELECT
          COUNT(*) AS totalRows,
          COUNT(DISTINCT t.dcNoFull) AS totalDcs,
          COUNT(DISTINCT t.fromDesign) AS uniqueFromDesigns,
          COUNT(DISTINCT t.toDesign) AS uniqueToDesigns,
          ISNULL(SUM(t.pcs), 0) AS totalPcs,
          ISNULL(SUM(t.trfMtr), 0) AS totalTrfMtr,
          MIN(t.trfDate) AS minDate,
          MAX(t.trfDate) AS maxDate,
          SUM(CASE WHEN ISNULL(s.soldMtr, 0) > 0 AND (ISNULL(s.soldMtr, 0) >= t.trfMtr * 0.98 OR (t.trfMtr - ISNULL(s.soldMtr, 0)) <= 1) THEN 1 ELSE 0 END) AS soldRows,
          SUM(CASE WHEN ISNULL(s.soldMtr, 0) > 0 AND ISNULL(s.soldMtr, 0) < t.trfMtr * 0.98 AND (t.trfMtr - ISNULL(s.soldMtr, 0)) > 1 THEN 1 ELSE 0 END) AS partialRows,
          SUM(CASE WHEN ISNULL(s.soldMtr, 0) <= 0 THEN 1 ELSE 0 END) AS unsoldRows,
          ISNULL(SUM(CASE WHEN ISNULL(s.soldMtr, 0) > 0 THEN t.trfMtr ELSE 0 END), 0) AS soldDesignTrfMtr,
          ISNULL(SUM(CASE WHEN ISNULL(s.soldMtr, 0) <= 0 THEN t.trfMtr ELSE 0 END), 0) AS unsoldDesignTrfMtr
        FROM Trf t
        LEFT JOIN Sal s ON s.designNo = t.toDesign
      `, baseWhere.params),
      executeReadOnlyQuery(`
        ${baseCteSql}
        SELECT
          t.dcType,
          COUNT(*) AS rows,
          COUNT(DISTINCT t.dcNoFull) AS dcs,
          ISNULL(SUM(t.pcs), 0) AS pcs,
          ISNULL(SUM(t.trfMtr), 0) AS mtr
        FROM Trf t
        GROUP BY t.dcType
        ORDER BY rows DESC
      `, baseWhere.params)
    ]);
    return { summaryRows: sRows, typeRows: tRows };
  });

  // Single paginated query using window aggregates eliminates the separate count full-table scan
  const pagePromise = executeReadOnlyQuery(`
    ${fullCteSql}
    SELECT
      t.Dcno AS dcNo,
      t.dcNoFull,
      t.trfDate,
      t.dcType,
      t.processType,
      t.fromDesign,
      t.toDesign,
      t.vOrder,
      t.partyName,
      t.lotNo,
      t.fabricName,
      t.pcs,
      t.trfMtr,
      t.remarks,
      t.userName,
      t.vehicleNo,
      ISNULL(i.inwMtr, 0) AS inwMtr,
      ISNULL(i.inwCount, 0) AS inwCount,
      ISNULL(s.soldMtr, 0) AS soldMtr,
      ISNULL(s.invCount, 0) AS invCount,
      s.firstSaleDate,
      s.lastSaleDate,
      ISNULL(s.saleAmt, 0) AS saleAmt,
      ISNULL(s.saleNetAmt, 0) AS saleNetAmt,
      s.buyerName,
      s.invMode,
      COUNT(*) OVER() AS _totalMatched,
      ISNULL(SUM(t.trfMtr) OVER(), 0) AS _totalMatchedMtr,
      ISNULL(SUM(t.pcs) OVER(), 0) AS _totalMatchedPcs
    FROM Trf t
    LEFT JOIN Sal s ON s.designNo = t.toDesign
    LEFT JOIN Inw i ON i.designNo = t.toDesign
    WHERE ${salesCond}
    ORDER BY ${orderSql}
    OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
  `, { ...fullWhere.params, off: offset, lim: safeLimit });

  const [baseRes, pageRows] = await Promise.all([basePromise, pagePromise]);
  const { summaryRows, typeRows } = baseRes.data;
  const countRows = pageRows.length > 0
    ? [{ cnt: pageRows[0]._totalMatched, mtr: pageRows[0]._totalMatchedMtr, pcs: pageRows[0]._totalMatchedPcs }]
    : [{ cnt: 0, mtr: 0, pcs: 0 }];

  // Enrich ONLY the current page's DCs with exact source Lots + full DC pcs/mtr + Transfer DC -> New Lot -> Bale -> Invoice
  // Fallback matches DCNo + year_id when Dlyno is blank (20/127 LOT Transfer lots have blank Dlyno).
  const exactByKey = new Map();
  const srcLotsByKey = new Map();
  const pageDcEntries = [];
  const seenDcKey = new Set();
  for (const r of pageRows) {
    const dcFull = cleanStr(r.dcNoFull);
    const toD = cleanStr(r.toDesign);
    const key = `${dcFull}|${toD}`;
    if (!dcFull || !toD || seenDcKey.has(key)) continue;
    seenDcKey.add(key);
    pageDcEntries.push({ dcFull, dcNoStr: String(r.dcNo), toD, trfDate: r.trfDate });
  }

  if (pageDcEntries.length > 0) {
    const CHUNK = 80;
    for (let idx = 0; idx < pageDcEntries.length; idx += CHUNK) {
      const slice = pageDcEntries.slice(idx, idx + CHUNK);
      const ep = {};
      const dlyList = Array.from(new Set(slice.map(x => x.dcFull)));
      const numList = Array.from(new Set(slice.map(x => x.dcNoStr)));
      const tdList = Array.from(new Set(slice.map(x => x.toD)));
      const phDly = dlyList.map((d, j) => { ep[`ed${j}`] = d; return `@ed${j}`; }).join(',');
      const phNum = numList.map((n, j) => { ep[`en${j}`] = n; return `@en${j}`; }).join(',');
      const phTd = tdList.map((t, j) => { ep[`et${j}`] = t; return `@et${j}`; }).join(',');

      const [traceRows, srcRows] = await Promise.all([
        executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(fi.Dlyno, ''))) AS dlyNo,
          LTRIM(RTRIM(ISNULL(fi.DCNo, ''))) AS fiDcNo,
          LTRIM(RTRIM(ISNULL(fi.year_id, ''))) AS fiYearId,
          LTRIM(RTRIM(ISNULL(fi.Inw_type, ''))) AS fiType,
          LTRIM(RTRIM(ISNULL(fi.DesignNo, ''))) AS toDesign,
          LTRIM(RTRIM(ISNULL(fi.Lotno, ''))) AS newLot,
          LTRIM(RTRIM(ISNULL(fi.inwpcno, ''))) AS newPcNo,
          ISNULL(fi.Mtr, 0) AS inwMtr,
          LTRIM(RTRIM(ISNULL(cp.BaleNo, ''))) AS baleNo,
          ISNULL(cp.Total_Mtr, 0) AS baleTotalMtr,
          ISNULL(cp.TPcno, 0) AS baleTotalPcs,
          cp.GRANo,
          CASE WHEN cs.INVNo IS NOT NULL THEN CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20))) ELSE '' END AS invNoFull,
          CONVERT(varchar(10), cs.INVDt, 120) AS invDate,
          ISNULL(cs.Mtr, 0) AS invTotalMtr,
          LTRIM(RTRIM(ISNULL(cs.Party_Name, ''))) AS buyerName,
          LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) AS invMode
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw fi
        LEFT JOIN Dinesh_Weaving_ERP.dbo.Cloth_Packing cp
          ON LTRIM(RTRIM(cp.DesignNo)) = LTRIM(RTRIM(fi.DesignNo))
         AND LTRIM(RTRIM(ISNULL(cp.lotno, ''))) = LTRIM(RTRIM(ISNULL(fi.Lotno, '')))
         AND LTRIM(RTRIM(ISNULL(cp.Pcno, ''))) = LTRIM(RTRIM(ISNULL(fi.inwpcno, '')))
        LEFT JOIN Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
          ON cs.GRANo = cp.GRANo
         AND cs.Year_id = cp.year_id
         AND LTRIM(RTRIM(cs.Designno)) = LTRIM(RTRIM(fi.DesignNo))
         AND ISNULL(cs.cancel, 0) = 0
        WHERE LTRIM(RTRIM(ISNULL(fi.DesignNo, ''))) IN (${phTd})
          AND ISNULL(LTRIM(RTRIM(fi.Lotno)), '') <> ''
          AND (
            LTRIM(RTRIM(ISNULL(fi.Dlyno, ''))) IN (${phDly})
            OR (ISNULL(LTRIM(RTRIM(fi.Dlyno)), '') = '' AND fi.Inw_type = 'LOT Transfer' AND LTRIM(RTRIM(ISNULL(fi.DCNo, ''))) IN (${phNum}))
          )
      `, ep),
        executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
          LTRIM(RTRIM(DesignNo)) AS toDesign,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          COUNT(*) AS lotPcs,
          SUM(ISNULL(Mtr, 0)) AS lotMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
        WHERE LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) IN (${phDly})
          AND LTRIM(RTRIM(DesignNo)) IN (${phTd})
          AND LTRIM(RTRIM(ISNULL(Dc_type, ''))) <> 'Mill Delivery'
        GROUP BY LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), LTRIM(RTRIM(DesignNo)), LTRIM(RTRIM(ISNULL(Lotno, '')))
      `, ep)
      ]);

      for (const sr of srcRows) {
        const sk = `${cleanStr(sr.dcNoFull)}|${cleanStr(sr.toDesign)}`;
        if (!srcLotsByKey.has(sk)) {
          srcLotsByKey.set(sk, { lots: new Set(), totalPcs: 0, totalMtr: 0 });
        }
        const se = srcLotsByKey.get(sk);
        if (sr.lotNo) se.lots.add(cleanStr(sr.lotNo));
        se.totalPcs += Number(sr.lotPcs) || 0;
        se.totalMtr = round2(se.totalMtr + (Number(sr.lotMtr) || 0));
      }

      // Map rows back to slice entries (prefer exact Dlyno match, else DCNo fallback when Dlyno blank)
      for (const tr of traceRows) {
        const trDly = cleanStr(tr.dlyNo);
        const trDc = cleanStr(tr.fiDcNo);
        const trTd = cleanStr(tr.toDesign);
        let matchedKey = '';
        if (trDly) {
          matchedKey = `${trDly}|${trTd}`;
        } else {
          const hit = slice.find(s => s.toD === trTd && s.dcNoStr === trDc);
          if (hit) matchedKey = `${hit.dcFull}|${hit.toD}`;
        }
        if (!matchedKey) continue;

        if (!exactByKey.has(matchedKey)) {
          exactByKey.set(matchedKey, {
            seenPcs: new Set(),
            newLots: new Set(),
            invoices: new Set(),
            invoiceMtrs: new Map(),
            baleMtrs: new Map(),
            trackedInwPcs: 0,
            trackedInwMtr: 0,
            notPackedPcs: 0,
            notPackedMtr: 0,
            notBilledPcs: 0,
            notBilledMtr: 0,
            exactInvMtr: 0,
            exactInvPcs: 0,
            exactPackedMtr: 0,
            exactPackedPcs: 0,
            exactInvDate: '',
            exactBuyerName: '',
            exactInvMode: ''
          });
        }
        const entry = exactByKey.get(matchedKey);
        const pcKey = `${cleanStr(tr.newLot)}|${cleanStr(tr.newPcNo)}`;
        const isFirstPcVisit = !tr.newPcNo || !entry.seenPcs.has(pcKey);
        if (tr.newPcNo) entry.seenPcs.add(pcKey);
        const pcMtrVal = Number(tr.inwMtr) || 0;

        if (tr.newLot) entry.newLots.add(tr.newLot);
        if (isFirstPcVisit) {
          entry.trackedInwPcs += 1;
          entry.trackedInwMtr = round2(entry.trackedInwMtr + pcMtrVal);
          if (!tr.baleNo && !tr.invNoFull) {
            entry.notPackedPcs += 1;
            entry.notPackedMtr = round2(entry.notPackedMtr + pcMtrVal);
          } else if (tr.baleNo && !tr.invNoFull) {
            entry.notBilledPcs += 1;
            entry.notBilledMtr = round2(entry.notBilledMtr + pcMtrVal);
          }
        }
        if (tr.baleNo) {
          if (!entry.baleMtrs.has(tr.baleNo)) {
            entry.baleMtrs.set(tr.baleNo, { baleNo: tr.baleNo, totalMtr: round2(tr.baleTotalMtr), totalPcs: Number(tr.baleTotalPcs) || 0 });
          }
          if (isFirstPcVisit) {
            entry.exactPackedPcs += 1;
            entry.exactPackedMtr = round2(entry.exactPackedMtr + pcMtrVal);
          }
        }
        if (tr.invNoFull) {
          entry.invoices.add(tr.invNoFull);
          if (!entry.invoiceMtrs.has(tr.invNoFull)) {
            entry.invoiceMtrs.set(tr.invNoFull, round2(tr.invTotalMtr));
          }
          if (isFirstPcVisit) {
            entry.exactInvPcs += 1;
            entry.exactInvMtr = round2(entry.exactInvMtr + pcMtrVal);
          }
          if (tr.invDate && (!entry.exactInvDate || tr.invDate > entry.exactInvDate)) entry.exactInvDate = tr.invDate;
          if (tr.buyerName) entry.exactBuyerName = tr.buyerName;
          if (tr.invMode) entry.exactInvMode = tr.invMode;
        }
      }
    }
  }

  const sm = summaryRows[0] || {};
  const cnt = countRows[0] || {};
  const totalMatched = Number(cnt.cnt) || 0;
  const totalPages = Math.max(1, Math.ceil(totalMatched / safeLimit));

  const byDcType = {};
  for (const r of typeRows) {
    byDcType[r.dcType || 'Other'] = {
      dcType: r.dcType || 'Other',
      rows: Number(r.rows) || 0,
      dcs: Number(r.dcs) || 0,
      pcs: Number(r.pcs) || 0,
      mtr: round2(r.mtr)
    };
  }

  return {
    queryTimeMs: Date.now() - t0,
    page: Math.min(safePage, totalPages),
    limit: safeLimit,
    totalPages,
    totalMatched,
    filteredTotalMtr: round2(cnt.mtr),
    filteredTotalPcs: Number(cnt.pcs) || 0,
    summary: {
      totalRows: Number(sm.totalRows) || 0,
      totalDcs: Number(sm.totalDcs) || 0,
      uniqueFromDesigns: Number(sm.uniqueFromDesigns) || 0,
      uniqueToDesigns: Number(sm.uniqueToDesigns) || 0,
      totalPcs: Number(sm.totalPcs) || 0,
      totalTrfMtr: round2(sm.totalTrfMtr),
      minDate: sm.minDate || '-',
      maxDate: sm.maxDate || '-',
      soldRows: Number(sm.soldRows) || 0,
      partialRows: Number(sm.partialRows) || 0,
      unsoldRows: Number(sm.unsoldRows) || 0,
      soldDesignTrfMtr: round2(sm.soldDesignTrfMtr),
      unsoldDesignTrfMtr: round2(sm.unsoldDesignTrfMtr),
      lotTransfer: byDcType['LOT Transfer'] || { rows: 0, dcs: 0, pcs: 0, mtr: 0 },
      processDelivery: byDcType['Process Delivery'] || { rows: 0, dcs: 0, pcs: 0, mtr: 0 },
      byDcType: Object.values(byDcType)
    },
    rows: pageRows.map(r => {
      const trfMtr = round2(r.trfMtr);
      const soldMtr = round2(r.soldMtr);
      let saleStatus = 'UNSOLD';
      let saleLabel = 'Unsold';
      if (soldMtr > 0 && (soldMtr >= trfMtr * 0.98 || (trfMtr - soldMtr) <= 1)) {
        saleStatus = 'SOLD';
        saleLabel = 'Sold';
      } else if (soldMtr > 0) {
        saleStatus = 'PARTIAL';
        saleLabel = 'Partial Sale';
      }
      const dcKey = `${r.dcNoFull || String(r.dcNo)}|${r.toDesign}`;
      const ex = exactByKey.get(dcKey) || null;
      const sl = srcLotsByKey.get(dcKey) || null;
      const exInvs = ex ? Array.from(ex.invoices) : [];
      const exInvTotalMtr = ex ? round2(Array.from(ex.invoiceMtrs.values()).reduce((a, b) => a + b, 0)) : 0;
      const exLots = ex ? Array.from(ex.newLots) : [];
      const exBales = ex ? Array.from(ex.baleMtrs.values()) : [];
      const exBaleTotalMtr = round2(exBales.reduce((a, b) => a + b.totalMtr, 0));
      const trfPcs = sl && sl.totalPcs > (Number(r.pcs) || 0) ? sl.totalPcs : (Number(r.pcs) || 0);
      const mergedTrfMtr = sl && sl.totalMtr > trfMtr ? sl.totalMtr : trfMtr;
      const lotNoDisplay = sl && sl.lots.size > 0 ? Array.from(sl.lots).sort().join(', ') : (r.lotNo || '-');
      const hasExactTrace = Boolean(ex && ex.trackedInwPcs > 0);
      const notPackedPcs = ex ? ex.notPackedPcs : 0;
      const notPackedMtr = ex ? ex.notPackedMtr : 0;
      const notBilledPcs = ex ? ex.notBilledPcs : 0;
      const notBilledMtr = ex ? ex.notBilledMtr : 0;
      const trackedInwPcs = ex ? ex.trackedInwPcs : 0;
      const trackedInwMtr = ex ? ex.trackedInwMtr : 0;
      const unreceivedPcs = hasExactTrace ? Math.max(0, trfPcs - trackedInwPcs) : 0;
      const unreceivedMtr = hasExactTrace ? round2(Math.max(0, mergedTrfMtr - trackedInwMtr)) : 0;
      const balancePcs = hasExactTrace ? (notPackedPcs + notBilledPcs) : (soldMtr > 0 ? null : trfPcs);
      const balanceMtr = hasExactTrace ? round2(notPackedMtr + notBilledMtr) : (soldMtr > 0 ? null : mergedTrfMtr);
      return {
        dcNo: r.dcNo,
        dcNoFull: r.dcNoFull || String(r.dcNo),
        trfDate: r.trfDate || '-',
        dcType: r.dcType || '-',
        processType: r.processType || '-',
        fromDesign: r.fromDesign,
        toDesign: r.toDesign,
        vOrder: r.vOrder || '-',
        partyName: r.partyName || '-',
        lotNo: lotNoDisplay,
        lotCount: sl ? sl.lots.size : (Number(r.lotCount) || 1),
        fabricName: r.fabricName || '-',
        pcs: trfPcs,
        trfMtr: mergedTrfMtr,
        remarks: r.remarks || '',
        userName: r.userName || '-',
        vehicleNo: r.vehicleNo || '',
        inwMtr: round2(r.inwMtr),
        inwCount: Number(r.inwCount) || 0,
        soldMtr,
        invCount: Number(r.invCount) || 0,
        firstSaleDate: r.firstSaleDate || '',
        lastSaleDate: r.lastSaleDate || '',
        saleAmt: round2(r.saleAmt),
        saleNetAmt: round2(r.saleNetAmt),
        buyerName: cleanStr(r.buyerName) || '-',
        invMode: cleanStr(r.invMode) || '',
        newLots: exLots.join(', '),
        exactInvoices: exInvs.join(', '),
        exactInvCount: exInvs.length,
        exactInvMtr: ex ? ex.exactInvMtr : 0,
        exactInvTotalMtr: exInvTotalMtr,
        exactInvPcs: ex ? ex.exactInvPcs : 0,
        exactPackedMtr: ex ? ex.exactPackedMtr : 0,
        exactPackedPcs: ex ? ex.exactPackedPcs : 0,
        exactInvDate: ex ? ex.exactInvDate : '',
        exactBuyerName: ex ? ex.exactBuyerName : '',
        exactInvMode: ex ? ex.exactInvMode : '',
        sampleBale: exBales[0]?.baleNo || '',
        exactBales: exBales,
        exactBaleTotalMtr: exBaleTotalMtr,
        exactBaleCount: exBales.length,
        hasExactTrace,
        trackedInwPcs,
        trackedInwMtr,
        notPackedPcs,
        notPackedMtr,
        notBilledPcs,
        notBilledMtr,
        unreceivedPcs,
        unreceivedMtr,
        balancePcs,
        balanceMtr,
        saleStatus,
        saleLabel
      };
    })
  };
}

/**
 * Full Transfer -> Inward -> Sales drill-down for one Cloth_Final_Dly transfer DC
 * STRICTLY READ-ONLY
 */
async function getFinishedTransferDetail({ dcNoFull = '', fromDesign = '', toDesign = '' } = {}) {
  const dc = cleanStr(dcNoFull);
  const fd = cleanStr(fromDesign);
  const td = cleanStr(toDesign);
  if (!td) return null;

  const pieceConds = ["LTRIM(RTRIM(DesignNo)) = @td", "LTRIM(RTRIM(ISNULL(Dc_type,''))) <> 'Mill Delivery'"];
  const pieceParams = { td };
  if (dc) { pieceConds.push("LTRIM(RTRIM(ISNULL(Dcno_Yearid,''))) = @dc"); pieceParams.dc = dc; }
  if (fd) { pieceConds.push("LTRIM(RTRIM(ISNULL(inw_Designno,''))) = @fd"); pieceParams.fd = fd; }

  const [pieces, inwards, sales, otherTransfers, exactTrace] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        Sno,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid,''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS trfDate,
        LTRIM(RTRIM(ISNULL(Dc_type,''))) AS dcType,
        LTRIM(RTRIM(ISNULL(Process_type,''))) AS processType,
        LTRIM(RTRIM(ISNULL(inw_Designno,''))) AS fromDesign,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        LTRIM(RTRIM(ISNULL(Lotno,''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Pcno,''))) AS pcNo,
        ISNULL(Mtr, 0) AS mtr,
        ISNULL(Fold_Mtr, 0) AS foldMtr,
        LTRIM(RTRIM(ISNULL(Vendor_Name,''))) AS partyName,
        LTRIM(RTRIM(ISNULL(V_Order,''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(Vehicle_No,''))) AS vehicleNo,
        LTRIM(RTRIM(ISNULL(E_Way,''))) AS eWay,
        LTRIM(RTRIM(ISNULL(remarks,''))) AS remarks,
        LTRIM(RTRIM(ISNULL(UserName,''))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE ${pieceConds.join(' AND ')}
      ORDER BY Sno ASC, Pcno ASC
    `, pieceParams),
    executeReadOnlyQuery(`
      SELECT TOP 50
        refno,
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Inw_type,''))) AS inwType,
        LTRIM(RTRIM(ISNULL(yname,''))) AS partyName,
        LTRIM(RTRIM(ISNULL(DCNo,''))) AS partyDcNo,
        LTRIM(RTRIM(ISNULL(Lotno,''))) AS lotNo,
        ISNULL(Pcno, 0) AS pcs,
        ROUND(ISNULL(TMtr, 0), 2) AS mtr
      FROM ${CLOTH_PUR_INW_FAST_SQL} cfi_t
      WHERE LTRIM(RTRIM(ISNULL(DesignNo,''))) = @td
      ORDER BY Inwdt DESC, refno DESC
    `, { td }),
    executeReadOnlyQuery(`
      SELECT
        CONCAT(ISNULL(invid,''), CAST(INVNo AS VARCHAR(20))) AS invNoFull,
        INVNo AS invNo,
        CONVERT(varchar(10), INVDt, 120) AS invDate,
        LTRIM(RTRIM(ISNULL(Inv_Mode,''))) AS invMode,
        LTRIM(RTRIM(ISNULL(Party_Name,''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Baleno,''))) AS baleNo,
        ISNULL(Tobale, 0) AS bales,
        ROUND(ISNULL(Mtr, 0), 2) AS mtr,
        ROUND(ISNULL(Rate, 0), 2) AS rate,
        ROUND(ISNULL(Amount, 0), 2) AS amt,
        ROUND(ISNULL(NetAmt, 0), 2) AS netAmt,
        LTRIM(RTRIM(ISNULL(LCPI,''))) AS lcpi,
        LTRIM(RTRIM(ISNULL(Truck_No,''))) AS truckNo
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
      WHERE LTRIM(RTRIM(ISNULL(Designno,''))) = @td
        AND ISNULL(cancel, 0) = 0
      ORDER BY INVDt DESC, INVNo DESC
    `, { td }),
    executeReadOnlyQuery(`
      SELECT TOP 30
        LTRIM(RTRIM(ISNULL(Dcno_Yearid,''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS trfDate,
        LTRIM(RTRIM(ISNULL(Dc_type,''))) AS dcType,
        LTRIM(RTRIM(ISNULL(inw_Designno,''))) AS fromDesign,
        LTRIM(RTRIM(DesignNo)) AS toDesign,
        COUNT(*) AS pcs,
        ROUND(SUM(ISNULL(Mtr,0)),2) AS trfMtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE LTRIM(RTRIM(ISNULL(Dc_type,''))) <> 'Mill Delivery'
        AND LTRIM(RTRIM(ISNULL(inw_Designno,''))) <> LTRIM(RTRIM(ISNULL(DesignNo,'')))
        AND LTRIM(RTRIM(ISNULL(inw_Designno,''))) NOT LIKE '%CDO%'
        AND (LTRIM(RTRIM(DesignNo)) = @td OR LTRIM(RTRIM(inw_Designno)) = @td OR (@fd <> '' AND LTRIM(RTRIM(DesignNo)) = @fd))
      GROUP BY LTRIM(RTRIM(ISNULL(Dcno_Yearid,''))), CONVERT(varchar(10), Dcdt, 120),
               LTRIM(RTRIM(ISNULL(Dc_type,''))), LTRIM(RTRIM(ISNULL(inw_Designno,''))), LTRIM(RTRIM(DesignNo))
      ORDER BY trfDate DESC
    `, { td, fd }),
    dc ? executeReadOnlyQuery(`
      SELECT
        fi.refno AS inwRefNo,
        CONVERT(varchar(10), fi.Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(fi.Inw_type,''))) AS inwType,
        LTRIM(RTRIM(ISNULL(fi.Lotno,''))) AS newLot,
        LTRIM(RTRIM(ISNULL(fi.inwpcno,''))) AS newPcNo,
        fi.Pcno AS newSno,
        ROUND(ISNULL(fi.Mtr, 0), 2) AS inwMtr,
        LTRIM(RTRIM(ISNULL(cp.BaleNo,''))) AS baleNo,
        CONVERT(varchar(10), cp.BaleDt, 120) AS baleDate,
        ROUND(ISNULL(cp.Total_Mtr, 0), 2) AS baleTotalMtr,
        ISNULL(cp.TPcno, 0) AS baleTotalPcs,
        cp.GRANo AS graNo,
        CONVERT(varchar(10), cp.GRADt, 120) AS graDate,
        ISNULL(cp.Billed, 0) AS isBilled,
        CASE WHEN cs.INVNo IS NOT NULL THEN CONCAT(ISNULL(cs.invid,''), CAST(cs.INVNo AS VARCHAR(20))) ELSE '' END AS invNoFull,
        CONVERT(varchar(10), cs.INVDt, 120) AS invDate,
        LTRIM(RTRIM(ISNULL(cs.Inv_Mode,''))) AS invMode,
        LTRIM(RTRIM(ISNULL(cs.Party_Name,''))) AS buyerName,
        ROUND(ISNULL(cs.Mtr, 0), 2) AS invTotalMtr,
        ROUND(ISNULL(cs.Rate, 0), 2) AS rate,
        ROUND(ISNULL(cs.NetAmt, 0), 2) AS invNetAmt,
        LTRIM(RTRIM(ISNULL(cs.Truck_No,''))) AS truckNo
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw fi
      LEFT JOIN Dinesh_Weaving_ERP.dbo.Cloth_Packing cp
        ON LTRIM(RTRIM(cp.DesignNo)) = LTRIM(RTRIM(fi.DesignNo))
       AND LTRIM(RTRIM(ISNULL(cp.lotno,''))) = LTRIM(RTRIM(ISNULL(fi.Lotno,'')))
       AND LTRIM(RTRIM(ISNULL(cp.Pcno,''))) = LTRIM(RTRIM(ISNULL(fi.inwpcno,'')))
      LEFT JOIN Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
        ON cs.GRANo = cp.GRANo
       AND cs.Year_id = cp.year_id
       AND LTRIM(RTRIM(cs.Designno)) = LTRIM(RTRIM(fi.DesignNo))
       AND ISNULL(cs.cancel, 0) = 0
      WHERE LTRIM(RTRIM(fi.DesignNo)) = @td
        AND (
          LTRIM(RTRIM(ISNULL(fi.Dlyno,''))) = @dc
          OR (
            ISNULL(LTRIM(RTRIM(fi.Dlyno)),'') = ''
            AND fi.Inw_type = 'LOT Transfer'
            AND LTRIM(RTRIM(ISNULL(fi.DCNo,''))) = @dcNum
          )
        )
      ORDER BY fi.Lotno ASC, fi.Pcno ASC
    `, { td, dc, dcNum: dc.match(/(\d+)\//)?.[1] || '' }) : Promise.resolve([])
  ]);

  // Fetch ALL peer pieces combined inside each matched BaleNo so user sees exact Bale composition & Total Bale Mtr!
  const matchedBaleNos = Array.from(new Set(exactTrace.map(t => cleanStr(t.baleNo)).filter(Boolean)));
  const baleDetailsMap = new Map();
  if (matchedBaleNos.length > 0) {
    const bp = { td };
    const bph = matchedBaleNos.slice(0, 60).map((b, i) => { bp[`bn${i}`] = b; return `@bn${i}`; }).join(',');
    const peerRows = await executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(BaleNo,''))) AS baleNo,
        Sno,
        LTRIM(RTRIM(ISNULL(lotno,''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Pcno,''))) AS pcNo,
        ROUND(ISNULL(PC_Mtr, 0), 2) AS pcMtr,
        ROUND(ISNULL(Total_Mtr, 0), 2) AS baleTotalMtr,
        ISNULL(TPcno, 0) AS baleTotalPcs,
        GRANo AS graNo,
        ISNULL(Billed, 0) AS isBilled
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Packing
      WHERE LTRIM(RTRIM(DesignNo)) = @td
        AND LTRIM(RTRIM(ISNULL(BaleNo,''))) IN (${bph})
      ORDER BY BaleNo ASC, Sno ASC, Pcno ASC
    `, bp);

    const trfNewPcSet = new Set(exactTrace.map(t => cleanStr(t.newPcNo)).filter(Boolean));
    for (const pr of peerRows) {
      if (!baleDetailsMap.has(pr.baleNo)) {
        baleDetailsMap.set(pr.baleNo, {
          baleNo: pr.baleNo,
          baleTotalMtr: round2(pr.baleTotalMtr),
          baleTotalPcs: Number(pr.baleTotalPcs) || 0,
          graNo: pr.graNo || null,
          isBilled: Boolean(pr.isBilled),
          pieces: []
        });
      }
      baleDetailsMap.get(pr.baleNo).pieces.push({
        sno: pr.Sno,
        lotNo: pr.lotNo,
        pcNo: pr.pcNo,
        pcMtr: round2(pr.pcMtr),
        isFromThisTransfer: trfNewPcSet.has(pr.pcNo)
      });
    }
  }

  // Summarize exact matched invoices for front-and-center display
  const invMap = new Map();
  for (const row of exactTrace) {
    if (!row.invNoFull) continue;
    if (!invMap.has(row.invNoFull)) {
      invMap.set(row.invNoFull, {
        invNoFull: row.invNoFull,
        invDate: row.invDate || '-',
        invMode: row.invMode || '',
        buyerName: row.buyerName || '-',
        graNo: row.graNo || null,
        rate: round2(row.rate),
        invTotalMtr: round2(row.invTotalMtr),
        invNetAmt: round2(row.invNetAmt),
        truckNo: row.truckNo || '',
        matchedPcs: 0,
        matchedMtr: 0,
        newLots: new Set(),
        bales: new Set(),
        newPieces: []
      });
    }
    const e = invMap.get(row.invNoFull);
    e.matchedPcs += 1;
    e.matchedMtr = round2(e.matchedMtr + (Number(row.inwMtr) || 0));
    if (row.newLot) e.newLots.add(row.newLot);
    if (row.baleNo) e.bales.add(row.baleNo);
    if (row.newPcNo) e.newPieces.push(row.newPcNo);
  }
  const exactInvoices = Array.from(invMap.values()).map(e => ({
    ...e,
    newLots: Array.from(e.newLots),
    bales: Array.from(e.bales)
  }));

  // Pair old transfer pieces (Cloth_Final_Dly) with new lot/bale/invoice rows by exact meter (then fallback order)
  const usedTrace = new Set();
  const pieceTrace = pieces.map(p => {
    let idx = exactTrace.findIndex((t, i) => !usedTrace.has(i) && Math.abs((Number(t.inwMtr) || 0) - (Number(p.mtr) || 0)) <= 0.05);
    if (idx === -1 && exactTrace.length === pieces.length) {
      idx = exactTrace.findIndex((_, i) => !usedTrace.has(i));
    }
    const match = idx >= 0 ? exactTrace[idx] : null;
    if (idx >= 0) usedTrace.add(idx);
    return {
      oldPcNo: p.pcNo,
      oldLotNo: p.lotNo,
      mtr: round2(p.mtr),
      newLot: match?.newLot || '',
      newPcNo: match?.newPcNo || '',
      baleNo: match?.baleNo || '',
      baleDate: match?.baleDate || '',
      baleTotalMtr: match ? round2(match.baleTotalMtr) : 0,
      baleTotalPcs: match ? (Number(match.baleTotalPcs) || 0) : 0,
      graNo: match?.graNo || null,
      isBilled: Boolean(match?.isBilled),
      invNoFull: match?.invNoFull || '',
      invDate: match?.invDate || '',
      buyerName: match?.buyerName || ''
    };
  });

  const balanceSummary = pieceTrace.reduce((acc, pt) => {
    const m = Number(pt.mtr) || 0;
    if (pt.invNoFull) {
      acc.billedPcs += 1;
      acc.billedMtr = round2(acc.billedMtr + m);
    } else if (pt.baleNo) {
      acc.notBilledPcs += 1;
      acc.notBilledMtr = round2(acc.notBilledMtr + m);
    } else {
      acc.notPackedPcs += 1;
      acc.notPackedMtr = round2(acc.notPackedMtr + m);
    }
    return acc;
  }, { billedPcs: 0, billedMtr: 0, notPackedPcs: 0, notPackedMtr: 0, notBilledPcs: 0, notBilledMtr: 0 });
  balanceSummary.balancePcs = balanceSummary.notPackedPcs + balanceSummary.notBilledPcs;
  balanceSummary.balanceMtr = round2(balanceSummary.notPackedMtr + balanceSummary.notBilledMtr);

  return {
    dcNoFull: dc || (pieces[0]?.dcNoFull || ''),
    fromDesign: fd || (pieces[0]?.fromDesign || ''),
    toDesign: td,
    pieces: pieces.map(p => ({ ...p, mtr: round2(p.mtr), foldMtr: round2(p.foldMtr) })),
    exactInvoices,
    baleDetails: Array.from(baleDetailsMap.values()),
    balanceSummary,
    pieceTrace,
    exactTraceRows: exactTrace,
    inwards,
    sales,
    otherTransfers
  };
}

async function loadInspectionSummariesForRows(rowRecords) {
  const map = new Map();
  if (!Array.isArray(rowRecords) || rowRecords.length === 0 || rowRecords.length > 5000) {
    return map;
  }

  const chunkSize = 400;
  for (let start = 0; start < rowRecords.length; start += chunkSize) {
    const slice = rowRecords.slice(start, start + chunkSize);
    const dns = [...new Set(slice.map(r => cleanStr(r.designNo)).filter(Boolean))];
    const lots = [...new Set(slice.map(r => cleanStr(r.lotNo)).filter(Boolean))];
    if (!dns.length || !lots.length) continue;

    const p = {};
    const dIn = dns.map((d, i) => { p[`d${i}`] = d; return `@d${i}`; }).join(',');
    const lIn = lots.map((l, i) => { p[`l${i}`] = l; return `@l${i}`; }).join(',');

    const [chkRows, packRows, dlyRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          COUNT(*) AS chkPcs,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shEx,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 AND ISNULL(okmtr, 0) > 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS checkStockMtr,
          MAX(CAST(ISNULL(delivery, 0) AS INT)) AS anyMoved
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE DesignNo IN (${dIn}) AND Lotno IN (${lIn})
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, ''))), LTRIM(RTRIM(ISNULL(Lotno, '')))
      `, p),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(lotno, ''))) AS lotNo,
          SUM(CASE WHEN ISNULL(Billed, 0) = 1 THEN ISNULL(PC_Mtr, 0) ELSE 0 END) AS billedMtr,
          SUM(CASE WHEN ISNULL(Billed, 0) = 0 THEN ISNULL(PC_Mtr, 0) ELSE 0 END) AS packedStockMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Packing
        WHERE DesignNo IN (${dIn}) AND lotno IN (${lIn})
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, ''))), LTRIM(RTRIM(ISNULL(lotno, '')))
      `, p),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(inw_Designno, ''))) AS inwDn,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
          SUM(ISNULL(Mtr, 0)) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
        WHERE (DesignNo IN (${dIn}) OR inw_Designno IN (${dIn})) AND Lotno IN (${lIn})
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, ''))), LTRIM(RTRIM(ISNULL(inw_Designno, ''))),
                 LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Dc_type, '')))
      `, p)
    ]);

    const ensure = (dn, lot) => {
      const k = `${cleanStr(dn).toUpperCase()}|${cleanStr(lot).toUpperCase()}`;
      if (!map.has(k)) {
        map.set(k, {
          chkPcs: 0, chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0, shEx: 0,
          checkStockMtr: 0, anyMoved: false, billedMtr: 0, packedStockMtr: 0,
          dlyMap: new Map()
        });
      }
      return map.get(k);
    };

    for (const r of chkRows) {
      const e = ensure(r.dn, r.lotNo);
      e.chkPcs = Number(r.chkPcs) || 0;
      e.chkMtr = round2(r.chkMtr);
      e.okMtr = round2(r.okMtr);
      e.rtnMtr = round2(r.rtnMtr);
      e.bitMtr = round2(r.bitMtr);
      e.shEx = round2(r.shEx);
      e.checkStockMtr = round2(r.checkStockMtr);
      e.anyMoved = Boolean(r.anyMoved);
    }
    for (const r of packRows) {
      const e = ensure(r.dn, r.lotNo);
      e.billedMtr = round2(r.billedMtr);
      e.packedStockMtr = round2(r.packedStockMtr);
    }
    for (const r of dlyRows) {
      const t = cleanStr(r.dcType);
      const m = round2(r.mtr);
      if (!t || m <= 0) continue;
      // Attach to DesignNo and (if different) inw_Designno
      const keys = new Set([cleanStr(r.dn).toUpperCase(), cleanStr(r.inwDn).toUpperCase()].filter(Boolean));
      for (const dk of keys) {
        const k = `${dk}|${cleanStr(r.lotNo).toUpperCase()}`;
        if (map.has(k) || slice.some(sr => cleanStr(sr.designNo).toUpperCase() === dk && cleanStr(sr.lotNo).toUpperCase() === cleanStr(r.lotNo).toUpperCase())) {
          const e = ensure(dk, r.lotNo);
          e.dlyMap.set(t, round2((e.dlyMap.get(t) || 0) + m));
        }
      }
    }
  }

  return map;
}

function deriveLotInspStatus(insp, inwType) {
  const it = cleanStr(inwType).toLowerCase();
  const dlyTypes = insp && insp.dlyMap ? Array.from(insp.dlyMap.keys()) : [];
  const hasDly = (kw) => dlyTypes.some(t => t.toLowerCase().includes(kw));
  const billed = insp ? insp.billedMtr : 0;
  const packStk = insp ? insp.packedStockMtr : 0;
  const chkStk = insp ? insp.checkStockMtr : 0;
  const ok = insp ? insp.okMtr : 0;
  const rtn = insp ? insp.rtnMtr : 0;
  const chk = insp ? insp.chkMtr : 0;
  const anyMoved = insp ? insp.anyMoved : false;

  if (billed > 0.01) {
    return (packStk > 0.01 || chkStk > 0.01) ? 'Part Sold' : 'Sold';
  }
  if (packStk > 0.01) return 'Packed Stk';
  if (hasDly('mill delivery')) return 'Mill Dly';
  if (hasDly('lot transfer')) return 'LOT Trf';
  if (hasDly('process return') || hasDly('reprocess')) return 'Reprocess';
  if (hasDly('process delivery')) return 'Process Dly';
  if (it === 'reprocess inward') return 'Reprocess';
  if (rtn > 0.01 && ok <= 0.01) return 'Reprocess';
  if (chkStk > 0.01) return 'In Stock';
  if (chk > 0.01 && anyMoved) return 'Moved';
  if (chk > 0.01) return 'Checked';
  return 'Unchecked';
}

/**
 * Piece-level Inspection & Lifecycle Detail (matches ERP Final Inspection report + Sales/Stock/Reprocess status)
 */
async function getFinishedInspectionDetail({ designNo = '', lotNo = '' } = {}) {
  const dn = cleanStr(designNo);
  const ln = cleanStr(lotNo);
  if (!dn) return { designNo: '', lotNo: ln, totals: {}, pieces: [] };

  const params = { dn };
  const lotFilterChk = ln ? 'AND Lotno = @ln' : '';
  const lotFilterPack = ln ? 'AND lotno = @ln' : '';
  const lotFilterDly = ln ? 'AND Lotno = @ln' : '';
  if (ln) params.ln = ln;

  const [inwRows, finInwRollRows, chkRows, packRows, salesRows, dlyRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
        SUM(ISNULL(TMtr, 0)) AS rollMtr
      FROM ${CLOTH_PUR_INW_FAST_SQL} cfi_i
      WHERE DesignNo = @dn ${lotFilterChk}
      GROUP BY CONVERT(varchar(10), Inwdt, 120), LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Inw_type, '')))
    `, params),
    executeReadOnlyQuery(`
      SELECT
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(inwpcno, ''))) AS apcNo,
        ISNULL(Mtr, 0) AS mtr,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
      WHERE DesignNo = @dn ${lotFilterChk}
      ORDER BY Lotno, inwpcno
    `, params),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        CONVERT(varchar(10), inw_dt, 120) AS inwDate,
        CONVERT(varchar(10), chkdt, 120) AS chkDate,
        LTRIM(RTRIM(ISNULL(APcno, ''))) AS apcNo,
        LTRIM(RTRIM(ISNULL(Pcno, ''))) AS pcNo,
        ISNULL(inw_mtr, 0) AS inwMtr,
        ISNULL(Chk_Mtr, 0) AS chkMtr,
        ISNULL(okmtr, 0) AS okMtr,
        ISNULL(Rtn_mtr, 0) AS rtnMtr,
        ISNULL(BitMtr, 0) AS bitMtr,
        ISNULL(Sh_Ex, 0) AS shEx,
        CAST(ISNULL(delivery, 0) AS INT) AS delivery,
        ISNULL(Packed, 0) AS packed,
        LTRIM(RTRIM(ISNULL(Dly_DCNO, ''))) AS dlyDc,
        LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
      WHERE DesignNo = @dn ${lotFilterChk}
      ORDER BY Lotno, APcno, Sno, Pcno
    `, params),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Pcno, ''))) AS pcNo,
        LTRIM(RTRIM(ISNULL(BaleNo, ''))) AS baleNo,
        CAST(ISNULL(Billed, 0) AS INT) AS billed,
        ISNULL(GRANo, 0) AS graNo,
        ISNULL(PC_Mtr, 0) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Packing
      WHERE DesignNo = @dn ${lotFilterPack}
    `, params),
    executeReadOnlyQuery(`
      SELECT
        GRANo AS graNo,
        INVNo AS invNo,
        CONVERT(varchar(10), INVDt, 120) AS invDate,
        LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS buyerName
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
      WHERE ISNULL(cancel, 0) = 0 AND Designno = @dn
      GROUP BY GRANo, INVNo, CONVERT(varchar(10), INVDt, 120), LTRIM(RTRIM(ISNULL(Party_Name, '')))
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Pcno, ''))) AS pcNo,
        LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS vendorName,
        ISNULL(Mtr, 0) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE (DesignNo = @dn OR inw_Designno = @dn) ${lotFilterDly}
    `, params)
  ]);

  const saleByGra = new Map();
  for (const s of salesRows) {
    if (s.graNo) saleByGra.set(Number(s.graNo), s);
  }
  const packByPc = new Map();
  for (const pk of packRows) {
    const k = `${cleanStr(pk.lotNo).toUpperCase()}|${cleanStr(pk.pcNo).toUpperCase()}`;
    packByPc.set(k, pk);
  }
  const dlyByPc = new Map();
  const dlyByLot = new Map();
  for (const d of dlyRows) {
    const lk = cleanStr(d.lotNo).toUpperCase();
    const pk = `${lk}|${cleanStr(d.pcNo).toUpperCase()}`;
    if (cleanStr(d.pcNo)) dlyByPc.set(pk, d);
    if (!dlyByLot.has(lk)) dlyByLot.set(lk, d);
  }

  const inwRollMtr = round2(inwRows.reduce((s, r) => s + (Number(r.rollMtr) || 0), 0));
  const totals = {
    rollMtr: inwRollMtr,
    chkMtr: 0,
    unchkMtr: 0,
    okMtr: 0,
    rtnMtr: 0,
    bitMtr: 0,
    shEx: 0,
    soldMtr: 0,
    packedStockMtr: 0,
    checkStockMtr: 0,
    millDlyMtr: 0,
    pcs: chkRows.length
  };

  const pieces = chkRows.map(r => {
    const lk = cleanStr(r.lotNo).toUpperCase();
    const pkKey = `${lk}|${cleanStr(r.pcNo).toUpperCase()}`;
    const pack = packByPc.get(pkKey) || null;
    const dly = dlyByPc.get(pkKey) || dlyByPc.get(`${lk}|${cleanStr(r.apcNo).toUpperCase()}`) || dlyByLot.get(lk) || null;
    const sale = pack && pack.billed && pack.graNo ? (saleByGra.get(Number(pack.graNo)) || null) : null;

    const chkM = round2(r.chkMtr);
    const okM = round2(r.okMtr);
    const rtnM = round2(r.rtnMtr);
    const bitM = round2(r.bitMtr);
    const shM = round2(r.shEx);

    let status = 'Stock';
    let refInfo = r.remarks || '';
    if (rtnM > 0.01 && okM <= 0.01) {
      status = 'Reprocess';
      refInfo = refInfo || 'Return / Reprocess';
    } else if (bitM > 0.01 && okM <= 0.01) {
      status = 'Bit Stock';
    } else if (pack && pack.billed) {
      status = 'Sold';
      const invTxt = sale ? `GRA ${sale.graNo} / INV ${sale.invNo}` : (pack.graNo ? `GRA ${pack.graNo}` : 'Billed');
      const buyerTxt = sale && sale.buyerName ? ` • ${sale.buyerName}` : '';
      refInfo = `${pack.baleNo ? `${pack.baleNo} • ` : ''}${invTxt}${buyerTxt}`;
      totals.soldMtr = round2(totals.soldMtr + (Number(pack.mtr) || okM));
    } else if (pack && !pack.billed) {
      status = 'Packed Stk';
      refInfo = pack.baleNo ? `Bale: ${pack.baleNo}` : 'Packed (Unbilled)';
      totals.packedStockMtr = round2(totals.packedStockMtr + (Number(pack.mtr) || okM));
    } else if (dly && /mill delivery/i.test(dly.dcType)) {
      status = 'Mill Dly';
      refInfo = `${dly.dcNoFull || dly.dcType}${dly.vendorName ? ` • ${dly.vendorName}` : ''}`;
      totals.millDlyMtr = round2(totals.millDlyMtr + okM);
    } else if (dly && /lot transfer/i.test(dly.dcType)) {
      status = 'LOT Trf';
      refInfo = dly.dcNoFull || 'LOT Transfer';
      totals.millDlyMtr = round2(totals.millDlyMtr + okM);
    } else if (dly && /return|reprocess/i.test(dly.dcType)) {
      status = 'Reprocess';
      refInfo = dly.dcNoFull || dly.dcType;
    } else if (r.delivery && okM > 0.01) {
      status = 'Moved';
      refInfo = r.dlyDc && r.dlyDc !== '-' ? r.dlyDc : refInfo;
    } else if (okM > 0.01) {
      status = 'Stock';
      totals.checkStockMtr = round2(totals.checkStockMtr + okM);
    } else if (cleanStr(r.inwType).toLowerCase() === 'reprocess inward') {
      status = 'Reprocess';
    }

    totals.chkMtr = round2(totals.chkMtr + chkM);
    totals.okMtr = round2(totals.okMtr + okM);
    totals.rtnMtr = round2(totals.rtnMtr + rtnM);
    totals.bitMtr = round2(totals.bitMtr + bitM);
    totals.shEx = round2(totals.shEx + shM);

    return {
      lotNo: r.lotNo,
      inwDate: r.inwDate || '-',
      chkDate: r.chkDate || '-',
      apcNo: r.apcNo || '-',
      pcNo: r.pcNo || '-',
      inwMtr: round2(r.inwMtr),
      chkMtr: chkM,
      okMtr: okM,
      rtnMtr: rtnM,
      bitMtr: bitM,
      shEx: shM,
      status,
      refInfo: refInfo || '—'
    };
  });

  const checkedRollKeys = new Set();
  for (const pc of pieces) {
    const k = `${cleanStr(pc.lotNo).toUpperCase()}|${cleanStr(pc.apcNo).toUpperCase()}`;
    if (cleanStr(pc.apcNo) && pc.apcNo !== '-') checkedRollKeys.add(k);
  }
  const uncheckedRolls = [];
  let uncheckedRollMtr = 0;
  for (const fi of finInwRollRows) {
    const apc = cleanStr(fi.apcNo);
    const k = `${cleanStr(fi.lotNo).toUpperCase()}|${apc.toUpperCase()}`;
    if (apc && checkedRollKeys.has(k)) continue;
    const m = round2(fi.mtr);
    uncheckedRollMtr = round2(uncheckedRollMtr + m);
    uncheckedRolls.push({
      lotNo: fi.lotNo,
      inwDate: fi.inwDate || '-',
      chkDate: '—',
      apcNo: apc || '-',
      pcNo: '—',
      inwMtr: m,
      chkMtr: 0,
      okMtr: 0,
      rtnMtr: 0,
      bitMtr: 0,
      shEx: 0,
      status: 'Unchecked',
      isUnchecked: true,
      refInfo: fi.remarks ? `Pending • ${fi.remarks}` : 'Pending checking'
    });
  }

  const allPieces = [...pieces, ...uncheckedRolls];
  const finRollTotal = round2(finInwRollRows.reduce((s, fi) => s + (Number(fi.mtr) || 0), 0));
  if (totals.rollMtr <= 0) totals.rollMtr = finRollTotal > 0 ? finRollTotal : totals.chkMtr;
  totals.unchkMtr = round2(uncheckedRolls.length > 0 ? uncheckedRollMtr : Math.max(0, totals.rollMtr - totals.chkMtr));
  totals.checkedRollCount = checkedRollKeys.size;
  totals.uncheckedRollCount = uncheckedRolls.length;
  totals.totalRollCount = checkedRollKeys.size + uncheckedRolls.length;
  totals.checkedPcs = pieces.length;

  return {
    designNo: dn,
    lotNo: ln,
    totals,
    pieces: allPieces
  };
}

const OUTWARD_GROUP_TYPES = {
  GROUP_TRANSFERS: ['HO Transfer', 'LOT Transfer'],
  GROUP_RETURNS: ['Process Return', 'Weaver Return', 'Purchase Return']
};

const OUTWARD_SORT_SQL_MAP = {
  date_desc: 'MAX(d.Dcdt) DESC, d.Dcno DESC, LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, \'\'))) DESC',
  date_asc: 'MIN(d.Dcdt) ASC, d.Dcno ASC, LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, \'\'))) ASC',
  mtr_desc: 'SUM(ISNULL(d.Mtr, 0)) DESC, MAX(d.Dcdt) DESC, d.Dcno DESC',
  dcno_desc: 'd.Dcno DESC, MAX(d.Dcdt) DESC',
  design_asc: "LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) ASC, MAX(d.Dcdt) DESC"
};

/**
 * Cached map of outgoing DC -> linked Reprocess Inward return entries (from dbo.Cloth_Pur_Inw)
 */
async function loadReprocessByDlyMap() {
  const res = await fetchWithDedupe('finished:reprocByDly', 2 * 60 * 1000, 20 * 60 * 1000, async () => {
    const rows = await executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Dlyno, ''))) AS dlyNo,
        refno,
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        ISNULL(Pcno, 0) AS pcs,
        ISNULL(TMtr, 0) AS mtr,
        LTRIM(RTRIM(ISNULL(yname, ''))) AS mill,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM ${CLOTH_PUR_INW_FAST_SQL} cfi_r
      WHERE LTRIM(RTRIM(ISNULL(Inw_type, ''))) = 'Reprocess Inward'
        AND LTRIM(RTRIM(ISNULL(Dlyno, ''))) NOT IN ('', '-')
      ORDER BY Inwdt DESC, refno DESC
    `);
    const map = new Map();
    for (const r of rows) {
      const k = cleanStr(r.dlyNo).toUpperCase();
      if (!k) continue;
      let cur = map.get(k);
      if (!cur) {
        cur = { count: 0, mtr: 0, pcs: 0, latestDate: '', entries: [] };
        map.set(k, cur);
      }
      cur.count += 1;
      cur.mtr = round2(cur.mtr + (Number(r.mtr) || 0));
      cur.pcs += Number(r.pcs) || 0;
      if (!cur.latestDate || (r.inwDate && r.inwDate > cur.latestDate)) cur.latestDate = r.inwDate || '';
      cur.entries.push({
        refno: r.refno,
        inwDate: r.inwDate || '-',
        lotNo: cleanStr(r.lotNo),
        designNo: cleanStr(r.designNo),
        pcs: Number(r.pcs) || 0,
        mtr: round2(r.mtr),
        rate: round2(r.rate),
        mill: cleanStr(r.mill),
        remarks: cleanStr(r.remarks)
      });
    }
    return map;
  }, false);
  return res.data || new Map();
}

/**
 * Batched outgoing DC summary lookup for Inward rows (skips CSV > 5,000 rows to stay fast)
 */
async function loadOutwardLinksForInwardRows(rows) {
  const map = new Map();
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 5000) return map;
  const dlySet = new Set();
  for (const r of rows) {
    const d = cleanStr(r.dlyNo);
    if (d && d !== '-') dlySet.add(d);
  }
  const dlyList = Array.from(dlySet);
  if (dlyList.length === 0) return map;

  const CHUNK = 350;
  const chunks = [];
  for (let i = 0; i < dlyList.length; i += CHUNK) chunks.push(dlyList.slice(i, i + CHUNK));

  const results = await Promise.all(chunks.map(chunk => {
    const params = {};
    const ph = chunk.map((val, idx) => {
      params[`dl${idx}`] = val;
      return `@dl${idx}`;
    }).join(', ');
    return executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), MIN(Dcdt), 120) AS dcDate,
        LTRIM(RTRIM(ISNULL(MAX(Dc_type), ''))) AS dcType,
        LTRIM(RTRIM(ISNULL(MAX(Vendor_Name), ''))) AS mill,
        LTRIM(RTRIM(ISNULL(MAX(Process_type), ''))) AS procType,
        COUNT(*) AS outPcs,
        ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS outMtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) IN (${ph})
      GROUP BY LTRIM(RTRIM(ISNULL(Dcno_Yearid, '')))
    `, params);
  }));

  for (const resRows of results) {
    for (const r of resRows) {
      const k = cleanStr(r.dcNoFull).toUpperCase();
      if (!k) continue;
      map.set(k, {
        dcNoFull: cleanStr(r.dcNoFull),
        dcDate: r.dcDate || '-',
        dcType: cleanStr(r.dcType),
        mill: cleanStr(r.mill),
        procType: cleanStr(r.procType),
        outPcs: Number(r.outPcs) || 0,
        outMtr: round2(r.outMtr)
      });
    }
  }
  return map;
}

function buildFinishedOutwardWhere(filters = {}, { includeDcType = true } = {}) {
  const conds = ['1=1'];
  const params = {};

  if (filters.fromDate) {
    params.oFrom = filters.fromDate;
    conds.push('d.Dcdt >= @oFrom');
  }
  if (filters.toDate) {
    params.oTo = `${filters.toDate} 23:59:59`;
    conds.push('d.Dcdt <= @oTo');
  }
  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    params.oCat = `${cat}%`;
    conds.push("LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) LIKE @oCat");
  }
  if (filters.yearId && filters.yearId !== 'ALL' && filters.yearId !== 'All') {
    params.oYear = cleanStr(filters.yearId);
    conds.push("LTRIM(RTRIM(ISNULL(d.year_id, ''))) = @oYear");
  }
  if (filters.partyName && filters.partyName !== 'All' && filters.partyName !== 'ALL') {
    params.oParty = cleanStr(filters.partyName);
    conds.push("LTRIM(RTRIM(ISNULL(d.Vendor_Name, ''))) = @oParty");
  }
  if (filters.merchandiser && filters.merchandiser !== 'All' && filters.merchandiser !== 'ALL') {
    params.oMerch = cleanStr(filters.merchandiser);
    conds.push("EXISTS (SELECT 1 FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting bp WHERE bp.Designno = d.DesignNo AND LTRIM(RTRIM(ISNULL(bp.Merchandiser, ''))) = @oMerch)");
  }

  const tokens = cleanStr(filters.designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      const k = `oq${i}`;
      params[k] = `%${tok}%`;
      return `(d.DesignNo LIKE @${k} OR d.inw_Designno LIKE @${k} OR d.Dcno_Yearid LIKE @${k} OR d.Lotno LIKE @${k} OR d.V_Order LIKE @${k} OR CAST(d.Dcno AS VARCHAR(30)) LIKE @${k})`;
    });
    conds.push(`(${orClauses.join(' OR ')})`);
  }

  if (includeDcType && filters.dcType && filters.dcType !== 'ALL') {
    const key = cleanStr(filters.dcType);
    if (key === 'REPROCESS_LINKED') {
      conds.push(`EXISTS (
        SELECT 1 FROM ${CLOTH_PUR_INW_FAST_SQL} ci
        WHERE LTRIM(RTRIM(ISNULL(ci.Inw_type, ''))) = 'Reprocess Inward'
          AND LTRIM(RTRIM(ISNULL(ci.Dlyno, ''))) = LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, '')))
      )`);
    } else if (OUTWARD_GROUP_TYPES[key]) {
      const ph = OUTWARD_GROUP_TYPES[key].map((t, idx) => {
        params[`ogt${idx}`] = t;
        return `@ogt${idx}`;
      }).join(', ');
      conds.push(`LTRIM(RTRIM(ISNULL(d.Dc_type, ''))) IN (${ph})`);
    } else {
      params.oDcType = key;
      conds.push("LTRIM(RTRIM(ISNULL(d.Dc_type, ''))) = @oDcType");
    }
  }

  return { whereSql: conds.join(' AND '), params };
}

/**
 * Distinct dropdown filter options for Finished Cloth Outward (dbo.Cloth_Final_Dly)
 */
async function getFinishedOutwardFilterOptions() {
  const [rows, merchMap] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT DISTINCT
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
        LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
    `),
    loadMerchByDesignMap()
  ]);

  const parties = new Set();
  const yearIds = new Set();
  const dcTypes = new Set();
  for (const r of rows) {
    if (r.partyName) parties.add(r.partyName);
    if (r.yearId) yearIds.add(r.yearId);
    if (r.dcType) dcTypes.add(r.dcType);
  }
  const merchSet = new Set(Array.from(merchMap.values()).filter(Boolean));

  return {
    parties: Array.from(parties).sort((a, b) => a.localeCompare(b)),
    yearIds: Array.from(yearIds).sort((a, b) => b.localeCompare(a)),
    dcTypes: Array.from(dcTypes).sort((a, b) => a.localeCompare(b)),
    merchandisers: Array.from(merchSet).sort((a, b) => a.localeCompare(b))
  };
}

/**
 * Paginated Finished Cloth Outward Register grouped by DC + Design + Lot (dbo.Cloth_Final_Dly)
 * Sums piece-wise Mtr (NOT repeated totalMtr) and links Reprocess Inward returns.
 */
async function getFinishedOutwardData({
  fromDate = '',
  toDate = '',
  designQuery = '',
  partyName = 'All',
  merchandiser = 'All',
  yearId = 'ALL',
  orderCategory = 'ALL',
  dcType = 'ALL',
  sortBy = 'date_desc',
  page = 1,
  limit = 100,
  exportCsv = false
} = {}) {
  const t0 = Date.now();
  const safePage = exportCsv ? 1 : Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = exportCsv
    ? Math.min(Math.max(1, parseInt(limit, 10) || 50000), 50000)
    : Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const offset = (safePage - 1) * safeLimit;
  const orderSql = OUTWARD_SORT_SQL_MAP[cleanStr(sortBy)] || OUTWARD_SORT_SQL_MAP.date_desc;

  const baseFilter = { fromDate, toDate, designQuery, partyName, merchandiser, yearId, orderCategory, dcType };
  const baseWhere = buildFinishedOutwardWhere(baseFilter, { includeDcType: false });
  const fullWhere = buildFinishedOutwardWhere(baseFilter, { includeDcType: true });

  const [merchMap, reprocMap, typeBreakdownRows, countRow, groupedRows] = await Promise.all([
    loadMerchByDesignMap(),
    loadReprocessByDlyMap(),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(d.Dc_type, ''))) AS dcType,
        COUNT(*) AS pcs,
        COUNT(DISTINCT LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, '')))) AS dcs,
        ISNULL(SUM(ISNULL(d.Mtr, 0)), 0) AS mtr,
        MIN(d.Dcdt) AS minDt,
        MAX(d.Dcdt) AS maxDt
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly d
      WHERE ${baseWhere.whereSql}
      GROUP BY LTRIM(RTRIM(ISNULL(d.Dc_type, '')))
      ORDER BY mtr DESC
    `, baseWhere.params),
    executeReadOnlyQuery(`
      SELECT
        COUNT(*) AS groupedRows,
        ISNULL(SUM(x.pcs), 0) AS totalPcs,
        ISNULL(SUM(x.mtr), 0) AS totalMtr,
        COUNT(DISTINCT x.dcNoFull) AS totalDcs
      FROM (
        SELECT
          LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, ''))) AS dcNoFull,
          d.Dcno,
          LTRIM(RTRIM(ISNULL(d.year_id, ''))) AS year_id,
          LTRIM(RTRIM(ISNULL(d.Dc_type, ''))) AS dcType,
          LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(d.inw_Designno, ''))) AS inwDesignNo,
          LTRIM(RTRIM(ISNULL(d.Lotno, ''))) AS lotNo,
          COUNT(*) AS pcs,
          ISNULL(SUM(ISNULL(d.Mtr, 0)), 0) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly d
        WHERE ${fullWhere.whereSql}
        GROUP BY
          LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, ''))),
          d.Dcno,
          LTRIM(RTRIM(ISNULL(d.year_id, ''))),
          LTRIM(RTRIM(ISNULL(d.Dc_type, ''))),
          LTRIM(RTRIM(ISNULL(d.DesignNo, ''))),
          LTRIM(RTRIM(ISNULL(d.inw_Designno, ''))),
          LTRIM(RTRIM(ISNULL(d.Lotno, '')))
      ) x
    `, fullWhere.params),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(d.year_id, ''))) AS year_id,
        d.Dcno AS dcNo,
        LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), MAX(d.Dcdt), 120) AS dcDate,
        LTRIM(RTRIM(ISNULL(d.Dc_type, ''))) AS dcType,
        LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(d.inw_Designno, ''))) AS inwDesignNo,
        LTRIM(RTRIM(ISNULL(d.Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(MAX(d.Vendor_Name), ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(MAX(d.V_Order), ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(MAX(d.Fabric_Name), ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(MAX(d.Process_type), ''))) AS processType,
        LTRIM(RTRIM(ISNULL(MAX(d.Process_detail), ''))) AS processDetail,
        LTRIM(RTRIM(ISNULL(MAX(d.Vehicle_No), ''))) AS vehicleNo,
        ISNULL(MAX(d.Rate), 0) AS rate,
        ISNULL(MAX(d.Rate_Mtr), 0) AS rateMtr,
        LTRIM(RTRIM(ISNULL(MAX(d.remarks), ''))) AS remarks,
        LTRIM(RTRIM(ISNULL(MAX(d.UserName), ''))) AS userName,
        COUNT(*) AS pcs,
        ISNULL(SUM(ISNULL(d.Mtr, 0)), 0) AS mtr,
        ISNULL(SUM(ISNULL(d.Fold_Mtr, 0)), 0) AS foldMtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly d
      WHERE ${fullWhere.whereSql}
      GROUP BY
        LTRIM(RTRIM(ISNULL(d.year_id, ''))),
        d.Dcno,
        LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, ''))),
        LTRIM(RTRIM(ISNULL(d.Dc_type, ''))),
        LTRIM(RTRIM(ISNULL(d.DesignNo, ''))),
        LTRIM(RTRIM(ISNULL(d.inw_Designno, ''))),
        LTRIM(RTRIM(ISNULL(d.Lotno, '')))
      ORDER BY ${orderSql}
      OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
    `, { ...fullWhere.params, off: offset, lim: safeLimit })
  ]);

  let totalDcs = 0;
  let totalPcs = 0;
  let totalMtr = 0;
  let minDt = null;
  let maxDt = null;
  const byDcType = {};

  for (const r of typeBreakdownRows) {
    const t = cleanStr(r.dcType) || 'Other';
    const dcs = Number(r.dcs) || 0;
    const pcs = Number(r.pcs) || 0;
    const mtr = round2(r.mtr);
    byDcType[t] = { dcType: t, dcs, pcs, mtr };
    totalDcs += dcs;
    totalPcs += pcs;
    totalMtr += mtr;
    if (r.minDt && (!minDt || new Date(r.minDt) < new Date(minDt))) minDt = r.minDt;
    if (r.maxDt && (!maxDt || new Date(r.maxDt) > new Date(maxDt))) maxDt = r.maxDt;
  }

  // Reprocess linked count (filtered to current baseWhere when filtered, else overall cached map)
  let reprocDcCount = 0;
  let reprocInwEntries = 0;
  let reprocInwMtr = 0;
  const hasNarrowFilter = Boolean(fromDate || toDate || designQuery || (partyName && partyName !== 'All') || (merchandiser && merchandiser !== 'All') || (yearId && yearId !== 'ALL') || (orderCategory && orderCategory !== 'ALL'));
  if (!hasNarrowFilter) {
    reprocDcCount = reprocMap.size;
    for (const v of reprocMap.values()) {
      reprocInwEntries += v.count;
      reprocInwMtr = round2(reprocInwMtr + v.mtr);
    }
  } else {
    const rpRows = await executeReadOnlyQuery(`
      SELECT DISTINCT LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, ''))) AS dcNoFull
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly d
      WHERE ${baseWhere.whereSql}
        AND EXISTS (
          SELECT 1 FROM ${CLOTH_PUR_INW_FAST_SQL} ci
          WHERE LTRIM(RTRIM(ISNULL(ci.Inw_type, ''))) = 'Reprocess Inward'
            AND LTRIM(RTRIM(ISNULL(ci.Dlyno, ''))) = LTRIM(RTRIM(ISNULL(d.Dcno_Yearid, '')))
        )
    `, baseWhere.params);
    reprocDcCount = rpRows.length;
    for (const rr of rpRows) {
      const hit = reprocMap.get(cleanStr(rr.dcNoFull).toUpperCase());
      if (hit) {
        reprocInwEntries += hit.count;
        reprocInwMtr = round2(reprocInwMtr + hit.mtr);
      }
    }
  }

  const sumGrp = (types) => types.reduce(
    (acc, t) => {
      const e = byDcType[t];
      if (e) { acc.dcs += e.dcs; acc.pcs += e.pcs; acc.mtr = round2(acc.mtr + e.mtr); }
      return acc;
    },
    { dcs: 0, pcs: 0, mtr: 0 }
  );

  const cr = countRow[0] || {};
  const totalMatched = Number(cr.groupedRows) || 0;
  const totalPages = Math.max(1, Math.ceil(totalMatched / safeLimit));

  return {
    queryTimeMs: Date.now() - t0,
    page: Math.min(safePage, totalPages),
    limit: safeLimit,
    totalPages,
    totalMatched,
    filteredTotalDcs: Number(cr.totalDcs) || 0,
    filteredTotalPcs: Number(cr.totalPcs) || 0,
    filteredTotalMtr: round2(cr.totalMtr),
    summary: {
      totalDcs,
      totalPcs,
      totalMtr: round2(totalMtr),
      minDate: formatDate(minDt),
      maxDate: formatDate(maxDt),
      processDelivery: byDcType['Process Delivery'] || { dcs: 0, pcs: 0, mtr: 0 },
      millDelivery: byDcType['Mill Delivery'] || { dcs: 0, pcs: 0, mtr: 0 },
      transfers: sumGrp(OUTWARD_GROUP_TYPES.GROUP_TRANSFERS),
      returns: sumGrp(OUTWARD_GROUP_TYPES.GROUP_RETURNS),
      reprocessLinked: { dcs: reprocDcCount, entries: reprocInwEntries, mtr: reprocInwMtr },
      byDcType: Object.values(byDcType)
    },
    rows: groupedRows.map(r => {
      const key = cleanStr(r.dcNoFull).toUpperCase();
      const rp = reprocMap.get(key) || null;
      return {
        ...r,
        merchandiser: merchMap.get(cleanStr(r.designNo).toUpperCase()) || '',
        pcs: Number(r.pcs) || 0,
        mtr: round2(r.mtr),
        foldMtr: round2(r.foldMtr),
        rate: round2(r.rate),
        rateMtr: round2(r.rateMtr),
        dcDate: r.dcDate || '-',
        isReprocessOut: Boolean(rp),
        reprocCount: rp ? rp.count : 0,
        reprocMtr: rp ? rp.mtr : 0,
        reprocLatestDate: rp ? rp.latestDate : '',
        reprocRefText: rp ? rp.entries.slice(0, 2).map(e => `#${e.refno} (${e.mtr}m)`).join(', ') + (rp.entries.length > 2 ? ` +${rp.entries.length - 2}` : '') : ''
      };
    })
  };
}

/**
 * Full piece-wise detail for a Finished Cloth Outward DC + linked Inward / Reprocess Inward returns
 */
async function getFinishedOutwardDetail({ dcNoFull = '', designNo = '', lotNo = '' } = {}) {
  const dc = cleanStr(dcNoFull);
  if (!dc) return { dcNoFull: '', pieces: [], linkedInwards: [], header: null, totals: { pcs: 0, mtr: 0, foldMtr: 0 } };

  const params = { dcNoFull: dc };
  let extra = '';
  if (cleanStr(designNo)) {
    params.dn = cleanStr(designNo);
    extra += " AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn";
  }
  if (cleanStr(lotNo)) {
    params.ln = cleanStr(lotNo);
    extra += " AND LTRIM(RTRIM(ISNULL(Lotno, ''))) = @ln";
  }

  const [pieceRows, linkedRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(year_id, ''))) AS year_id,
        Dcno AS dcNo,
        LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
        CONVERT(varchar(10), Dcdt, 120) AS dcDate,
        LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(inw_Designno, ''))) AS inwDesignNo,
        LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(V_Order, ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
        LTRIM(RTRIM(ISNULL(Process_detail, ''))) AS processDetail,
        LTRIM(RTRIM(ISNULL(Vehicle_No, ''))) AS vehicleNo,
        LTRIM(RTRIM(ISNULL(Driver_name, ''))) AS driverName,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        Sno AS sno,
        LTRIM(RTRIM(ISNULL(Pcno, ''))) AS pcNo,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        ISNULL(Mtr, 0) AS mtr,
        ISNULL(Fold_Mtr, 0) AS foldMtr,
        LTRIM(RTRIM(ISNULL(Shringage, ''))) AS shrinkage,
        ISNULL(Rate, 0) AS rate,
        ISNULL(Rate_Mtr, 0) AS rateMtr,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
      WHERE LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) = @dcNoFull${extra}
      ORDER BY Sno ASC, Pcno ASC
    `, params),
    executeReadOnlyQuery(`
      SELECT
        refno,
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(DCNo, ''))) AS partyDcNo,
        LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
        ISNULL(Pcno, 0) AS pcs,
        ISNULL(TMtr, 0) AS mtr,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM ${CLOTH_PUR_INW_FAST_SQL} cfi_o
      WHERE LTRIM(RTRIM(ISNULL(Dlyno, ''))) = @dcNoFull
      ORDER BY Inwdt DESC, refno DESC
    `, { dcNoFull: dc })
  ]);

  let totMtr = 0;
  let totFold = 0;
  const pieces = pieceRows.map(p => {
    const m = round2(p.mtr);
    const fm = round2(p.foldMtr);
    totMtr = round2(totMtr + m);
    totFold = round2(totFold + fm);
    return {
      sno: p.sno,
      pcNo: p.pcNo || '-',
      lotNo: p.lotNo || '-',
      mtr: m,
      foldMtr: fm,
      shrinkage: p.shrinkage || '-',
      rate: round2(p.rate),
      rateMtr: round2(p.rateMtr),
      remarks: p.remarks || ''
    };
  });

  const first = pieceRows[0] || null;
  return {
    dcNoFull: dc,
    header: first ? {
      year_id: first.year_id,
      dcNo: first.dcNo,
      dcNoFull: first.dcNoFull,
      dcDate: first.dcDate || '-',
      dcType: first.dcType || '-',
      designNo: first.designNo || '-',
      inwDesignNo: first.inwDesignNo || '-',
      partyName: first.partyName || '-',
      vOrder: first.vOrder || '-',
      fabricName: first.fabricName || '-',
      processType: first.processType || '-',
      processDetail: first.processDetail || '',
      vehicleNo: first.vehicleNo || '',
      driverName: first.driverName || '',
      userName: first.userName || ''
    } : null,
    totals: {
      pcs: pieces.length,
      mtr: totMtr,
      foldMtr: totFold
    },
    pieces,
    linkedInwards: linkedRows.map(r => ({
      refno: r.refno,
      inwDate: r.inwDate || '-',
      inwType: r.inwType || '-',
      designNo: r.designNo || '-',
      lotNo: r.lotNo || '-',
      partyDcNo: r.partyDcNo || '-',
      partyName: r.partyName || '-',
      pcs: Number(r.pcs) || 0,
      mtr: round2(r.mtr),
      rate: round2(r.rate),
      remarks: r.remarks || ''
    }))
  };
}

const SALES_LINE_SORT_MAP = {
  date_desc: 'cs.INVDt DESC, cs.INVNo DESC, cs.Sno ASC',
  date_asc: 'cs.INVDt ASC, cs.INVNo ASC, cs.Sno ASC',
  mtr_desc: 'ISNULL(cs.Mtr, 0) DESC, cs.INVDt DESC, cs.INVNo DESC',
  invno_desc: 'cs.INVNo DESC, cs.INVDt DESC, cs.Sno ASC',
  design_asc: "LTRIM(RTRIM(ISNULL(cs.Designno, ''))) ASC, cs.INVDt DESC, cs.INVNo DESC"
};

const SALES_DESIGN_SORT_MAP = {
  date_desc: 'MAX(cs.INVDt) DESC, SUM(ISNULL(cs.Mtr, 0)) DESC',
  date_asc: 'MIN(cs.INVDt) ASC, SUM(ISNULL(cs.Mtr, 0)) DESC',
  mtr_desc: 'SUM(ISNULL(cs.Mtr, 0)) DESC, MAX(cs.INVDt) DESC',
  invno_desc: "COUNT(DISTINCT CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20)))) DESC, SUM(ISNULL(cs.Mtr, 0)) DESC",
  design_asc: "LTRIM(RTRIM(ISNULL(cs.Designno, ''))) ASC"
};

function buildFinishedSalesWhere(filters = {}, { includeMode = true } = {}) {
  const conds = ['ISNULL(cs.cancel, 0) = 0'];
  const params = {};

  if (filters.fromDate) {
    params.sFrom = filters.fromDate;
    conds.push('cs.INVDt >= @sFrom');
  }
  if (filters.toDate) {
    params.sTo = `${filters.toDate} 23:59:59`;
    conds.push('cs.INVDt <= @sTo');
  }
  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    params.sCat = `${cat}%`;
    conds.push("LTRIM(RTRIM(ISNULL(cs.Designno, ''))) LIKE @sCat");
  }
  if (filters.yearId && filters.yearId !== 'ALL' && filters.yearId !== 'All') {
    params.sYear = cleanStr(filters.yearId);
    conds.push("LTRIM(RTRIM(ISNULL(cs.Year_id, ''))) = @sYear");
  }
  if (filters.partyName && filters.partyName !== 'All' && filters.partyName !== 'ALL') {
    params.sParty = cleanStr(filters.partyName);
    conds.push("LTRIM(RTRIM(ISNULL(cs.Party_Name, ''))) = @sParty");
  }
  if (filters.merchandiser && filters.merchandiser !== 'All' && filters.merchandiser !== 'ALL') {
    params.sMerch = cleanStr(filters.merchandiser);
    conds.push("EXISTS (SELECT 1 FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting bp WHERE bp.Designno = cs.Designno AND LTRIM(RTRIM(ISNULL(bp.Merchandiser, ''))) = @sMerch)");
  }

  const tokens = cleanStr(filters.designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      const k = `sq${i}`;
      params[k] = `%${tok}%`;
      return `(cs.Designno LIKE @${k} OR CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20))) LIKE @${k} OR CAST(cs.INVNo AS VARCHAR(20)) LIKE @${k} OR CAST(cs.GRANo AS VARCHAR(20)) LIKE @${k} OR cs.Porefno LIKE @${k})`;
    });
    conds.push(`(${orClauses.join(' OR ')})`);
  }

  if (includeMode && filters.invMode && filters.invMode !== 'ALL') {
    const m = cleanStr(filters.invMode).toUpperCase();
    if (m === 'EXPORT') {
      conds.push("LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export'");
    } else if (m === 'DOMESTIC' || m === 'REGULARE') {
      conds.push("LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) <> 'Export'");
    }
  }

  return { whereSql: conds.join(' AND '), params };
}

/**
 * Distinct dropdown filter options for Sales Delivery (dbo.Cloth_Sales)
 * STRICTLY READ-ONLY
 */
async function getFinishedSalesFilterOptions() {
  const [rows, merchRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT DISTINCT
        LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Year_id, ''))) AS yearId
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
      WHERE ISNULL(cancel, 0) = 0
    `),
    executeReadOnlyQuery(`
      SELECT DISTINCT LTRIM(RTRIM(ISNULL(bp.Merchandiser, ''))) AS merchandiser
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      INNER JOIN Dinesh_Weaving_ERP.dbo.BuyOrd_Posting bp
        ON LTRIM(RTRIM(bp.Designno)) = LTRIM(RTRIM(cs.Designno))
      WHERE ISNULL(cs.cancel, 0) = 0
        AND LTRIM(RTRIM(ISNULL(bp.Merchandiser, ''))) <> ''
      ORDER BY merchandiser
    `)
  ]);

  const parties = new Set();
  const yearIds = new Set();
  for (const r of rows) {
    if (r.partyName) parties.add(r.partyName);
    if (r.yearId) yearIds.add(r.yearId);
  }

  return {
    parties: Array.from(parties).sort((a, b) => a.localeCompare(b)),
    yearIds: Array.from(yearIds).sort((a, b) => b.localeCompare(a)),
    merchandisers: merchRows.map(r => cleanStr(r.merchandiser)).filter(Boolean)
  };
}

/**
 * Paginated Sales Delivery (Invoice Lines or Design-wise Summary) from dbo.Cloth_Sales
 * STRICTLY READ-ONLY
 */
async function getFinishedSalesData({
  fromDate = '',
  toDate = '',
  designQuery = '',
  partyName = 'All',
  merchandiser = 'All',
  yearId = 'ALL',
  orderCategory = 'ALL',
  invMode = 'ALL',
  viewMode = 'lines',
  sortBy = 'date_desc',
  page = 1,
  limit = 100,
  exportCsv = false
} = {}) {
  const t0 = Date.now();
  const isDesignView = cleanStr(viewMode).toLowerCase() === 'design';
  const safePage = exportCsv ? 1 : Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = exportCsv
    ? Math.min(Math.max(1, parseInt(limit, 10) || 50000), 50000)
    : Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const offset = (safePage - 1) * safeLimit;

  const baseFilter = { fromDate, toDate, designQuery, partyName, merchandiser, yearId, orderCategory, invMode };
  const baseWhere = buildFinishedSalesWhere(baseFilter, { includeMode: false });
  const fullWhere = buildFinishedSalesWhere(baseFilter, { includeMode: true });

  const lineOrderSql = SALES_LINE_SORT_MAP[cleanStr(sortBy)] || SALES_LINE_SORT_MAP.date_desc;
  const designOrderSql = SALES_DESIGN_SORT_MAP[cleanStr(sortBy)] || SALES_DESIGN_SORT_MAP.date_desc;

  const rowsSql = isDesignView
    ? `
      SELECT
        LTRIM(RTRIM(ISNULL(cs.Designno, ''))) AS designNo,
        MAX(LTRIM(RTRIM(ISNULL(cs.Porefno, '')))) AS porefno,
        MAX(LTRIM(RTRIM(ISNULL(cs.Fabric_Qlty, '')))) AS fabricQlty,
        COUNT(*) AS lineCount,
        COUNT(DISTINCT CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20)))) AS invCount,
        COUNT(DISTINCT LTRIM(RTRIM(ISNULL(cs.Party_Name, '')))) AS buyerCount,
        MAX(LTRIM(RTRIM(ISNULL(cs.Party_Name, '')))) AS topBuyer,
        SUM(ISNULL(cs.Mtr, 0)) AS totalMtr,
        SUM(CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) <> 'Export' THEN ISNULL(cs.Mtr, 0) ELSE 0 END) AS domMtr,
        SUM(CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export' THEN ISNULL(cs.Mtr, 0) ELSE 0 END) AS expMtr,
        SUM(CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) <> 'Export' THEN ISNULL(cs.Amount, 0) ELSE 0 END) AS domAmt,
        SUM(CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export' THEN ISNULL(cs.Amount, 0) ELSE 0 END) AS expFxAmt,
        SUM(CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export' THEN ISNULL(cs.Amount, 0) * (CASE WHEN ISNULL(cs.INR, 0) > 0 THEN cs.INR ELSE 1 END) ELSE 0 END) AS expInrEstAmt,
        CONVERT(varchar(10), MIN(cs.INVDt), 120) AS firstSaleDate,
        CONVERT(varchar(10), MAX(cs.INVDt), 120) AS lastSaleDate,
        COUNT(*) OVER() AS _totalMatched,
        ISNULL(SUM(SUM(ISNULL(cs.Mtr, 0))) OVER(), 0) AS _totalMatchedMtr,
        ISNULL(SUM(COUNT(DISTINCT CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20))))) OVER(), 0) AS _totalMatchedInvs
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      WHERE ${fullWhere.whereSql}
      GROUP BY LTRIM(RTRIM(ISNULL(cs.Designno, '')))
      ORDER BY ${designOrderSql}
      OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
    `
    : `
      SELECT
        CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20))) AS invNoFull,
        cs.INVNo AS invNo,
        CONVERT(varchar(10), cs.INVDt, 120) AS invDate,
        LTRIM(RTRIM(ISNULL(cs.Year_id, ''))) AS year_id,
        LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) AS invModeRaw,
        LTRIM(RTRIM(ISNULL(cs.invoice_Cap, ''))) AS invoiceCap,
        LTRIM(RTRIM(ISNULL(cs.Designno, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(cs.Designcolor, ''))) AS color,
        LTRIM(RTRIM(ISNULL(cs.Fabric_Qlty, ''))) AS fabricQlty,
        LTRIM(RTRIM(ISNULL(cs.Party_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(cs.Delivery_City, ''))) AS dlyCity,
        LTRIM(RTRIM(ISNULL(cs.State, ''))) AS state,
        LTRIM(RTRIM(ISNULL(cs.Porefno, ''))) AS porefno,
        ISNULL(cs.GRANo, 0) AS graNo,
        LTRIM(RTRIM(ISNULL(cs.Baleno, ''))) AS baleNo,
        ISNULL(cs.Tobale, 0) AS toBale,
        ISNULL(cs.Mtr, 0) AS mtr,
        ISNULL(cs.Rate, 0) AS rate,
        ISNULL(cs.Amount, 0) AS amount,
        ISNULL(cs.INR, 0) AS inrRate,
        ISNULL(cs.NetAmt, 0) AS invNetAmt,
        LTRIM(RTRIM(ISNULL(cs.Ewaybill, ''))) AS ewayBill,
        LTRIM(RTRIM(ISNULL(cs.Tname, ''))) AS transport,
        LTRIM(RTRIM(ISNULL(cs.Remarks, ''))) AS remarks,
        COUNT(*) OVER() AS _totalMatched,
        ISNULL(SUM(ISNULL(cs.Mtr, 0)) OVER(), 0) AS _totalMatchedMtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      WHERE ${fullWhere.whereSql}
      ORDER BY ${lineOrderSql}
      OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
    `;

  const [merchMap, modeBreakdown, invBaleRow, designCountRow, rows] = await Promise.all([
    loadMerchByDesignMap(),
    executeReadOnlyQuery(`
      SELECT
        CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export' THEN 'Export' ELSE 'Domestic' END AS modeGrp,
        COUNT(*) AS rows,
        COUNT(DISTINCT CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20)))) AS invoices,
        COUNT(DISTINCT LTRIM(RTRIM(ISNULL(cs.Designno, '')))) AS designs,
        ISNULL(SUM(ISNULL(cs.Mtr, 0)), 0) AS mtr,
        ISNULL(SUM(ISNULL(cs.Amount, 0)), 0) AS amt,
        ISNULL(SUM(CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export' THEN ISNULL(cs.Amount, 0) * (CASE WHEN ISNULL(cs.INR, 0) > 0 THEN cs.INR ELSE 1 END) ELSE ISNULL(cs.Amount, 0) END), 0) AS amtInrEst,
        MIN(cs.INVDt) AS minDt,
        MAX(cs.INVDt) AS maxDt
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      WHERE ${baseWhere.whereSql}
      GROUP BY CASE WHEN LTRIM(RTRIM(ISNULL(cs.Inv_Mode, ''))) = 'Export' THEN 'Export' ELSE 'Domestic' END
    `, baseWhere.params),
    executeReadOnlyQuery(`
      SELECT
        COUNT(*) AS invCount,
        ISNULL(SUM(x.maxBales), 0) AS totalBales
      FROM (
        SELECT
          CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20))) AS invKey,
          MAX(ISNULL(cs.Tobale, 0)) AS maxBales
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
        WHERE ${baseWhere.whereSql}
        GROUP BY CONCAT(ISNULL(cs.invid, ''), CAST(cs.INVNo AS VARCHAR(20)))
      ) x
    `, baseWhere.params),
    executeReadOnlyQuery(`
      SELECT COUNT(DISTINCT LTRIM(RTRIM(ISNULL(cs.Designno, '')))) AS uniqueDesigns
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales cs
      WHERE ${baseWhere.whereSql}
    `, baseWhere.params),
    executeReadOnlyQuery(rowsSql, { ...fullWhere.params, off: offset, lim: safeLimit })
  ]);

  let totalRows = 0;
  let totalInvoices = 0;
  let totalMtr = 0;
  let minDt = null;
  let maxDt = null;
  const domestic = { rows: 0, invoices: 0, designs: 0, mtr: 0, amt: 0, avgRate: 0 };
  const exportBlk = { rows: 0, invoices: 0, designs: 0, mtr: 0, fxAmt: 0, inrEstAmt: 0 };

  for (const r of modeBreakdown) {
    const cnt = Number(r.rows) || 0;
    const invs = Number(r.invoices) || 0;
    const mtr = round2(r.mtr);
    const amt = round2(r.amt);
    const amtInr = round2(r.amtInrEst);
    totalRows += cnt;
    totalMtr = round2(totalMtr + mtr);
    if (r.minDt && (!minDt || new Date(r.minDt) < new Date(minDt))) minDt = r.minDt;
    if (r.maxDt && (!maxDt || new Date(r.maxDt) > new Date(maxDt))) maxDt = r.maxDt;

    if (r.modeGrp === 'Export') {
      exportBlk.rows = cnt;
      exportBlk.invoices = invs;
      exportBlk.designs = Number(r.designs) || 0;
      exportBlk.mtr = mtr;
      exportBlk.fxAmt = amt;
      exportBlk.inrEstAmt = amtInr;
    } else {
      domestic.rows = cnt;
      domestic.invoices = invs;
      domestic.designs = Number(r.designs) || 0;
      domestic.mtr = mtr;
      domestic.amt = amt;
      domestic.avgRate = mtr > 0 ? round2(amt / mtr) : 0;
    }
  }

  const invMeta = invBaleRow[0] || {};
  totalInvoices = Number(invMeta.invCount) || (domestic.invoices + exportBlk.invoices);
  const totalBales = Number(invMeta.totalBales) || 0;
  const totalDesigns = Number(designCountRow[0]?.uniqueDesigns) || 0;

  let filteredTotalMtr = totalMtr;
  let filteredTotalInvs = totalInvoices;
  const modeKey = cleanStr(invMode).toUpperCase();
  if (modeKey === 'EXPORT') {
    filteredTotalMtr = exportBlk.mtr;
    filteredTotalInvs = exportBlk.invoices;
  } else if (modeKey === 'DOMESTIC' || modeKey === 'REGULARE') {
    filteredTotalMtr = domestic.mtr;
    filteredTotalInvs = domestic.invoices;
  }

  const totalMatched = rows.length > 0 ? Number(rows[0]._totalMatched) || 0 : 0;
  if (rows.length > 0) {
    filteredTotalMtr = round2(rows[0]._totalMatchedMtr);
    if (isDesignView && rows[0]._totalMatchedInvs !== undefined) {
      filteredTotalInvs = Number(rows[0]._totalMatchedInvs) || filteredTotalInvs;
    }
  }
  const totalPages = Math.max(1, Math.ceil(totalMatched / safeLimit));

  // If searching and there's an exact single-design match, enrich with Order Qty for instant clarity
  let singleDesignOrderQty = null;
  if (totalDesigns === 1 && designQuery) {
    const targetDn = isDesignView ? cleanStr(rows[0]?.designNo) : cleanStr(rows[0]?.designNo);
    if (targetDn) {
      const ordRows = await executeReadOnlyQuery(`
        SELECT TOP 1
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(pnam, ''))) AS buyerName,
          ISNULL(Order_Mtr, 0) AS ordQty
        FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
        WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      `, { dn: targetDn });
      if (ordRows[0]) singleDesignOrderQty = round2(ordRows[0].ordQty);
    }
  }

  return {
    queryTimeMs: Date.now() - t0,
    viewMode: isDesignView ? 'design' : 'lines',
    page: Math.min(safePage, totalPages),
    limit: safeLimit,
    totalPages,
    totalMatched,
    filteredTotalMtr,
    filteredTotalInvs,
    summary: {
      totalRows,
      totalInvoices,
      totalDesigns,
      totalBales,
      totalMtr: round2(totalMtr),
      minDate: formatDate(minDt),
      maxDate: formatDate(maxDt),
      domestic,
      export: exportBlk,
      combinedAmtEst: round2(domestic.amt + exportBlk.inrEstAmt),
      singleDesignOrderQty
    },
    rows: isDesignView
      ? rows.map(r => {
          const domMtr = round2(r.domMtr);
          const expMtr = round2(r.expMtr);
          const totMtr = round2(r.totalMtr);
          const domAmt = round2(r.domAmt);
          return {
            designNo: r.designNo || '-',
            merchandiser: merchMap.get(cleanStr(r.designNo).toUpperCase()) || '',
            porefno: r.porefno || '-',
            fabricQlty: r.fabricQlty || '-',
            lineCount: Number(r.lineCount) || 0,
            invCount: Number(r.invCount) || 0,
            buyerCount: Number(r.buyerCount) || 0,
            topBuyer: r.topBuyer || '-',
            domMtr,
            expMtr,
            totalMtr: totMtr,
            domAmt,
            expFxAmt: round2(r.expFxAmt),
            expInrEstAmt: round2(r.expInrEstAmt),
            avgDomRate: domMtr > 0 ? round2(domAmt / domMtr) : 0,
            firstSaleDate: r.firstSaleDate || '-',
            lastSaleDate: r.lastSaleDate || '-'
          };
        })
      : rows.map(r => {
          const isExp = cleanStr(r.invModeRaw) === 'Export';
          const amt = round2(r.amount);
          const inrRate = round2(r.inrRate);
          return {
            invNoFull: cleanStr(r.invNoFull) || String(r.invNo),
            invNo: r.invNo,
            invDate: r.invDate || '-',
            year_id: r.year_id || '',
            invMode: isExp ? 'Export' : 'Domestic',
            invoiceCap: r.invoiceCap || (isExp ? 'Commercial Invoice' : 'Tax Invoice'),
            designNo: r.designNo || '-',
            merchandiser: merchMap.get(cleanStr(r.designNo).toUpperCase()) || '',
            color: r.color || '',
            fabricQlty: r.fabricQlty || '-',
            partyName: r.partyName || '-',
            dlyCity: r.dlyCity || '',
            state: r.state || '',
            porefno: r.porefno || '-',
            graNo: Number(r.graNo) || 0,
            baleNo: r.baleNo || '',
            toBale: Number(r.toBale) || 0,
            mtr: round2(r.mtr),
            rate: round2(r.rate),
            amount: amt,
            inrRate,
            amtInrEst: isExp ? round2(amt * (inrRate > 0 ? inrRate : 1)) : amt,
            invNetAmt: round2(r.invNetAmt),
            ewayBill: r.ewayBill || '',
            transport: r.transport || '',
            remarks: r.remarks || ''
          };
        })
  };
}

/**
 * Full Sales Invoice or Design-wise Sales drill-down from dbo.Cloth_Sales
 * STRICTLY READ-ONLY
 */
async function getFinishedSalesDetail({ invNoFull = '', designNo = '' } = {}) {
  const inv = cleanStr(invNoFull);
  const dn = cleanStr(designNo);
  if (!inv && !dn) return null;

  if (inv) {
    const lines = await executeReadOnlyQuery(`
      SELECT
        CONCAT(ISNULL(invid, ''), CAST(INVNo AS VARCHAR(20))) AS invNoFull,
        INVNo AS invNo,
        CONVERT(varchar(10), INVDt, 120) AS invDate,
        CONVERT(varchar(10), GRADt, 120) AS graDate,
        LTRIM(RTRIM(ISNULL(Year_id, ''))) AS year_id,
        LTRIM(RTRIM(ISNULL(Inv_Mode, ''))) AS invModeRaw,
        LTRIM(RTRIM(ISNULL(invoice_Cap, ''))) AS invoiceCap,
        LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(Dnam, ''))) AS dlyParty,
        LTRIM(RTRIM(ISNULL(Delivery_City, ''))) AS dlyCity,
        LTRIM(RTRIM(ISNULL(State, ''))) AS state,
        LTRIM(RTRIM(ISNULL(Porefno, ''))) AS porefno,
        ISNULL(GRANo, 0) AS graNo,
        LTRIM(RTRIM(ISNULL(Ewaybill, ''))) AS ewayBill,
        LTRIM(RTRIM(ISNULL(Tname, ''))) AS transport,
        LTRIM(RTRIM(ISNULL(Lrno, ''))) AS lrNo,
        LTRIM(RTRIM(ISNULL(Truck_No, ''))) AS truckNo,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        ISNULL(Sno, 0) AS sno,
        LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(Designcolor, ''))) AS color,
        LTRIM(RTRIM(ISNULL(Fabric_Qlty, ''))) AS fabricQlty,
        LTRIM(RTRIM(ISNULL(Baleno, ''))) AS baleNo,
        ISNULL(Tobale, 0) AS toBale,
        ISNULL(Mtr, 0) AS mtr,
        ISNULL(Rate, 0) AS rate,
        ISNULL(Amount, 0) AS amount,
        ISNULL(INR, 0) AS inrRate,
        ISNULL(Gross_Amt, 0) AS grossAmt,
        ISNULL(CGSTamt, 0) AS cgstAmt,
        ISNULL(SGSTamt, 0) AS sgstAmt,
        ISNULL(IGSTamt, 0) AS igstAmt,
        ISNULL(GSTValue, 0) AS gstValue,
        ISNULL(Roundoff, 0) AS roundOff,
        ISNULL(NetAmt, 0) AS netAmt,
        LTRIM(RTRIM(ISNULL(Remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
      WHERE ISNULL(cancel, 0) = 0
        AND CONCAT(ISNULL(invid, ''), CAST(INVNo AS VARCHAR(20))) = @inv
      ORDER BY Sno ASC
    `, { inv });

    if (!lines.length) return null;
    const h = lines[0];
    const isExp = cleanStr(h.invModeRaw) === 'Export';
    const totalMtr = round2(lines.reduce((s, x) => s + (Number(x.mtr) || 0), 0));
    const totalAmt = round2(lines.reduce((s, x) => s + (Number(x.amount) || 0), 0));
    return {
      kind: 'invoice',
      header: {
        invNoFull: h.invNoFull,
        invNo: h.invNo,
        invDate: h.invDate || '-',
        graNo: Number(h.graNo) || 0,
        graDate: h.graDate || '-',
        year_id: h.year_id || '',
        invMode: isExp ? 'Export' : 'Domestic',
        invoiceCap: h.invoiceCap || (isExp ? 'Commercial Invoice' : 'Tax Invoice'),
        partyName: h.partyName || '-',
        dlyParty: h.dlyParty || '',
        dlyCity: h.dlyCity || '',
        state: h.state || '',
        porefno: h.porefno || '-',
        ewayBill: h.ewayBill || '',
        transport: h.transport || '',
        lrNo: h.lrNo || '',
        truckNo: h.truckNo || '',
        userName: h.userName || '-',
        toBale: Number(h.toBale) || 0,
        inrRate: round2(h.inrRate),
        grossAmt: round2(h.grossAmt),
        cgstAmt: round2(h.cgstAmt),
        sgstAmt: round2(h.sgstAmt),
        igstAmt: round2(h.igstAmt),
        gstValue: round2(h.gstValue),
        roundOff: round2(h.roundOff),
        netAmt: round2(h.netAmt),
        totalMtr,
        totalAmt
      },
      lines: lines.map(l => ({
        sno: l.sno,
        designNo: l.designNo || '-',
        color: l.color || '',
        fabricQlty: l.fabricQlty || '-',
        baleNo: l.baleNo || '-',
        mtr: round2(l.mtr),
        rate: round2(l.rate),
        amount: round2(l.amount),
        remarks: l.remarks || ''
      }))
    };
  }

  // Design-wise drill-down: all active invoices for this Design No
  const [lines, ordRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        CONCAT(ISNULL(invid, ''), CAST(INVNo AS VARCHAR(20))) AS invNoFull,
        INVNo AS invNo,
        CONVERT(varchar(10), INVDt, 120) AS invDate,
        LTRIM(RTRIM(ISNULL(Inv_Mode, ''))) AS invModeRaw,
        LTRIM(RTRIM(ISNULL(Party_Name, ''))) AS partyName,
        ISNULL(GRANo, 0) AS graNo,
        LTRIM(RTRIM(ISNULL(Baleno, ''))) AS baleNo,
        LTRIM(RTRIM(ISNULL(Designcolor, ''))) AS color,
        ISNULL(Mtr, 0) AS mtr,
        ISNULL(Rate, 0) AS rate,
        ISNULL(Amount, 0) AS amount,
        ISNULL(INR, 0) AS inrRate,
        LTRIM(RTRIM(ISNULL(Remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
      WHERE ISNULL(cancel, 0) = 0
        AND LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      ORDER BY INVDt DESC, INVNo DESC, Sno ASC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT TOP 1
        ISNULL(Order_Mtr, 0) AS ordQty,
        LTRIM(RTRIM(ISNULL(pnam, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser
      FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
    `, { dn })
  ]);

  let domMtr = 0;
  let expMtr = 0;
  let domAmt = 0;
  let expFxAmt = 0;
  let expInrEstAmt = 0;
  const invSet = new Set();
  const buyers = new Set();
  const mappedLines = lines.map(l => {
    const isExp = cleanStr(l.invModeRaw) === 'Export';
    const m = round2(l.mtr);
    const a = round2(l.amount);
    const ir = round2(l.inrRate);
    invSet.add(l.invNoFull);
    if (l.partyName) buyers.add(l.partyName);
    if (isExp) {
      expMtr = round2(expMtr + m);
      expFxAmt = round2(expFxAmt + a);
      expInrEstAmt = round2(expInrEstAmt + a * (ir > 0 ? ir : 1));
    } else {
      domMtr = round2(domMtr + m);
      domAmt = round2(domAmt + a);
    }
    return {
      invNoFull: l.invNoFull,
      invDate: l.invDate || '-',
      invMode: isExp ? 'Export' : 'Domestic',
      partyName: l.partyName || '-',
      graNo: Number(l.graNo) || 0,
      baleNo: l.baleNo || '-',
      color: l.color || '',
      mtr: m,
      rate: round2(l.rate),
      amount: a,
      inrRate: ir,
      remarks: l.remarks || ''
    };
  });

  const ord = ordRows[0] || {};
  return {
    kind: 'design',
    designNo: dn,
    ordQty: round2(ord.ordQty),
    buyerName: ord.buyerName || '',
    merchandiser: ord.merchandiser || '',
    totals: {
      invCount: invSet.size,
      lineCount: mappedLines.length,
      buyerCount: buyers.size,
      totalMtr: round2(domMtr + expMtr),
      domMtr,
      expMtr,
      domAmt,
      expFxAmt,
      expInrEstAmt
    },
    lines: mappedLines
  };
}

module.exports = {
  getFinishedInwardFilterOptions,
  loadFinishedInwardSnapshot,
  getFinishedInwardData,
  getFinishedOutwardFilterOptions,
  getFinishedOutwardData,
  getFinishedOutwardDetail,
  getFinishedSalesFilterOptions,
  getFinishedSalesData,
  getFinishedSalesDetail,
  getFinishedInspectionDetail,
  getFinishedClothTransfers,
  getFinishedTransferDetail
};
