const { executeReadOnlyQuery } = require('../config/db');
const { formatDate } = require('./otdService');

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
  date_desc: 'Inwdt DESC, refno DESC, year_id DESC, lotid DESC',
  date_asc: 'Inwdt ASC, refno ASC, year_id ASC, lotid ASC',
  mtr_desc: 'ISNULL(TMtr, 0) DESC, Inwdt DESC, refno DESC',
  refno_desc: 'refno DESC, Inwdt DESC, year_id DESC',
  design_asc: "LTRIM(RTRIM(ISNULL(DesignNo, ''))) ASC, Inwdt DESC, refno DESC"
};

function buildFinishedWhere(filters = {}, { includeInwType = true } = {}) {
  const conds = ['1=1'];
  const params = {};

  if (filters.fromDate) {
    params.fromDt = filters.fromDate;
    conds.push('Inwdt >= @fromDt');
  }
  if (filters.toDate) {
    params.toDt = `${filters.toDate} 23:59:59`;
    conds.push('Inwdt <= @toDt');
  }
  if (filters.orderCategory && filters.orderCategory !== 'ALL') {
    const cat = cleanStr(filters.orderCategory).toUpperCase();
    params.catPrefix = `${cat}%`;
    conds.push("LTRIM(RTRIM(ISNULL(DesignNo, ''))) LIKE @catPrefix");
  }
  if (filters.yearId && filters.yearId !== 'ALL' && filters.yearId !== 'All') {
    params.yearId = cleanStr(filters.yearId);
    conds.push("LTRIM(RTRIM(ISNULL(year_id, ''))) = @yearId");
  }
  if (filters.partyName && filters.partyName !== 'All' && filters.partyName !== 'ALL') {
    params.partyName = cleanStr(filters.partyName);
    conds.push("LTRIM(RTRIM(ISNULL(yname, ''))) = @partyName");
  }
  if (filters.fabricType && filters.fabricType !== 'All' && filters.fabricType !== 'ALL') {
    params.fabricType = cleanStr(filters.fabricType);
    conds.push("LTRIM(RTRIM(ISNULL(Fabric_type, ''))) = @fabricType");
  }

  const tokens = cleanStr(filters.designQuery).split(/[\s,;]+/).filter(Boolean).slice(0, 15);
  if (tokens.length > 0) {
    const orClauses = tokens.map((tok, i) => {
      const k = `fq${i}`;
      params[k] = `%${tok}%`;
      return `(DesignNo LIKE @${k} OR Lotno LIKE @${k} OR DCNo LIKE @${k} OR V_order LIKE @${k} OR Dlyno LIKE @${k} OR yname LIKE @${k} OR Fabric_Name LIKE @${k} OR remarks LIKE @${k} OR CAST(refno AS VARCHAR(30)) LIKE @${k})`;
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
      conds.push(`LTRIM(RTRIM(ISNULL(Inw_type, ''))) IN (${ph})`);
    } else {
      params.inwType = key;
      conds.push("LTRIM(RTRIM(ISNULL(Inw_type, ''))) = @inwType");
    }
  }

  return { whereSql: conds.join(' AND '), params };
}

/**
 * Distinct dropdown filter options for Cloth_Pur_Inw
 */
async function getFinishedInwardFilterOptions() {
  const rows = await executeReadOnlyQuery(`
    SELECT DISTINCT
      LTRIM(RTRIM(ISNULL(yname, ''))) AS partyName,
      LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
      LTRIM(RTRIM(ISNULL(Fabric_type, ''))) AS fabricType,
      LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType
    FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw
  `);

  const parties = new Set();
  const yearIds = new Set();
  const fabricTypes = new Set();
  const inwTypeCounts = new Map();

  for (const r of rows) {
    if (r.partyName) parties.add(r.partyName);
    if (r.yearId) yearIds.add(r.yearId);
    if (r.fabricType) fabricTypes.add(r.fabricType);
    if (r.inwType) inwTypeCounts.set(r.inwType, (inwTypeCounts.get(r.inwType) || 0) + 1);
  }

  return {
    parties: Array.from(parties).sort((a, b) => a.localeCompare(b)),
    yearIds: Array.from(yearIds).sort((a, b) => b.localeCompare(a)),
    fabricTypes: Array.from(fabricTypes).sort((a, b) => a.localeCompare(b)),
    inwTypes: Array.from(inwTypeCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k)
  };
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
  yearId = 'ALL',
  orderCategory = 'ALL',
  inwType = 'ALL',
  sortBy = 'date_desc',
  page = 1,
  limit = 100
} = {}) {
  const t0 = Date.now();
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const offset = (safePage - 1) * safeLimit;
  const orderSql = SORT_SQL_MAP[cleanStr(sortBy)] || SORT_SQL_MAP.date_desc;

  const baseFilter = { fromDate, toDate, designQuery, partyName, fabricType, yearId, orderCategory, inwType };
  const baseWhere = buildFinishedWhere(baseFilter, { includeInwType: false });
  const fullWhere = buildFinishedWhere(baseFilter, { includeInwType: true });

  const [typeBreakdownRows, rowRecords] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
        COUNT(*) AS rows,
        ISNULL(SUM(Pcno), 0) AS pcs,
        ISNULL(SUM(TMtr), 0) AS mtr,
        MIN(Inwdt) AS minDt,
        MAX(Inwdt) AS maxDt
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw
      WHERE ${baseWhere.whereSql}
      GROUP BY LTRIM(RTRIM(ISNULL(Inw_type, '')))
      ORDER BY rows DESC
    `, baseWhere.params),
    executeReadOnlyQuery(`
      SELECT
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
        ISNULL(Pcno, 0) AS pcs,
        ISNULL(TMtr, 0) AS mtr,
        LTRIM(RTRIM(ISNULL(Pcs_detail, ''))) AS pcsDetail,
        LTRIM(RTRIM(ISNULL(desn, ''))) AS desn,
        ISNULL(rate, 0) AS rate,
        ISNULL(oth, 0) AS oth,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks,
        LTRIM(RTRIM(ISNULL(UserId, ''))) AS userId,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
        ISNULL(Ord_Mtr, 0) AS ordMtr,
        LTRIM(RTRIM(ISNULL(Pcty, ''))) AS pcty,
        LTRIM(RTRIM(ISNULL(At, ''))) AS atVal,
        ISNULL(InwSkg, 0) AS inwSkg,
        LTRIM(RTRIM(ISNULL(Dlyno, ''))) AS dlyNo,
        lotid,
        ISNULL(MaxPcNo, 0) AS maxPcNo,
        LTRIM(RTRIM(ISNULL(PCID, ''))) AS pcid,
        ISNULL(chk, 0) AS chk,
        YSt_Mode AS ystMode,
        LTRIM(RTRIM(ISNULL(YSt, ''))) AS yst,
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        ISNULL(Delivery_Mtr, 0) AS deliveryMtr,
        LTRIM(RTRIM(ISNULL(Inw_Designno, ''))) AS inwDesignNo,
        LTRIM(RTRIM(ISNULL(Fabric_type, ''))) AS fabricType
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw
      WHERE ${fullWhere.whereSql}
      ORDER BY ${orderSql}
      OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
    `, { ...fullWhere.params, off: offset, lim: safeLimit })
  ]);

  let allRows = 0;
  let allPcs = 0;
  let allMtr = 0;
  let minDt = null;
  let maxDt = null;
  const byInwType = {};

  for (const r of typeBreakdownRows) {
    const t = cleanStr(r.inwType) || 'Other';
    const cnt = Number(r.rows) || 0;
    const pcs = Number(r.pcs) || 0;
    const mtr = round2(r.mtr);
    byInwType[t] = { inwType: t, rows: cnt, pcs, mtr };
    allRows += cnt;
    allPcs += pcs;
    allMtr += mtr;
    if (r.minDt && (!minDt || new Date(r.minDt) < new Date(minDt))) minDt = r.minDt;
    if (r.maxDt && (!maxDt || new Date(r.maxDt) > new Date(maxDt))) maxDt = r.maxDt;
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
      minDate: formatDate(minDt),
      maxDate: formatDate(maxDt),
      processInward: byInwType['Process Inward'] || { rows: 0, pcs: 0, mtr: 0 },
      purchaseOpening: sumGroup(GROUP_INW_TYPES.GROUP_PURCHASE_OPENING),
      transfers: sumGroup(GROUP_INW_TYPES.GROUP_TRANSFERS),
      returnsReprocess: sumGroup(GROUP_INW_TYPES.GROUP_RETURNS),
      byInwType: Object.values(byInwType)
    },
    rows: rowRecords.map(r => ({
      ...r,
      reed: round2(r.reed),
      pick: round2(r.pick),
      wid: round2(r.wid),
      mtr: round2(r.mtr),
      ordMtr: round2(r.ordMtr),
      rate: round2(r.rate),
      inwSkg: round2(r.inwSkg),
      inwDate: r.inwDate || '-',
      dcDate: r.dcDate || '-'
    }))
  };
}

module.exports = {
  getFinishedInwardFilterOptions,
  getFinishedInwardData
};
