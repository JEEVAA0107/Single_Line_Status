const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const SHARED_FRESH_MS = 2 * 60 * 1000;
const SHARED_STALE_MS = 20 * 60 * 1000;

function round2(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function cleanStr(v) {
  return String(v ?? '').trim();
}

function toIsoDate(v) {
  if (!v) return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

function todayIso() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function classifyOrderStatus({ ordQty, sentQty, rcvQty, retQty, balQty, isOverdue }) {
  const effectiveQty = Math.max(ordQty, sentQty);
  if (effectiveQty > 0.01 && balQty <= Math.max(1, effectiveQty * 0.02)) {
    return { status: 'COMPLETED', label: 'Completed' };
  }
  if (sentQty <= 0.01 && rcvQty <= 0.01 && retQty <= 0.01) {
    return { status: 'NOT_SENT', label: isOverdue ? 'Yarn not sent (Delayed)' : 'Yarn not sent' };
  }
  if (rcvQty > 0.01 && balQty > 0.01) {
    return { status: 'PARTIAL', label: isOverdue ? 'Partially dyed (Delayed)' : 'Partially dyed' };
  }
  if (sentQty > 0.01 && rcvQty <= 0.01) {
    return { status: 'AT_VENDOR', label: isOverdue ? 'Under dyeing (Delayed)' : 'Under dyeing' };
  }
  if (retQty > 0.01 && rcvQty <= 0.01 && balQty <= 0.01) {
    return { status: 'COMPLETED', label: 'Completed' };
  }
  return { status: 'AT_VENDOR', label: 'Under dyeing' };
}

function buildOrderDateWhere(col, fromDate, toDate, params, prefix = 'd') {
  const conds = [];
  if (fromDate) {
    params[`${prefix}From`] = fromDate;
    conds.push(`${col} >= @${prefix}From`);
  }
  if (toDate) {
    params[`${prefix}To`] = `${toDate} 23:59:59`;
    conds.push(`${col} <= @${prefix}To`);
  }
  return conds;
}

/**
 * Helper: load all BuyOrd_Posting metadata once and cache via SWR (avoids non-sargable chunked IN scans)
 */
async function fetchBuyerMetaAll(forceRefresh = false) {
  const result = await fetchWithDedupe('dyeing:buyerMetaAll', SHARED_FRESH_MS, SHARED_STALE_MS, async () => {
    const rows = await executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
        MAX(LTRIM(RTRIM(ISNULL(pnam, '')))) AS buyerName,
        MAX(LTRIM(RTRIM(ISNULL(Merchandiser, '')))) AS merchandiser,
        MAX(LTRIM(RTRIM(ISNULL(Order_by, '')))) AS orderTakenBy,
        MAX(LTRIM(RTRIM(ISNULL(Fabric_type, '')))) AS fabricType,
        MAX(LTRIM(RTRIM(ISNULL(ord_type, '')))) AS orderType,
        MAX(ISNULL(Order_Mtr, 0)) AS orderMtr,
        CONVERT(varchar(10), MIN(refdt), 120) AS buyerOrdDate,
        CONVERT(varchar(10), MAX(DelyDate), 120) AS buyerDueDate
      FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
      WHERE NULLIF(LTRIM(RTRIM(ISNULL(Designno, ''))), '') IS NOT NULL
      GROUP BY LTRIM(RTRIM(ISNULL(Designno, '')))
    `);

    const map = new Map();
    for (const r of rows) {
      const key = cleanStr(r.designNo);
      if (key) {
        map.set(key.toUpperCase(), {
          buyerName: cleanStr(r.buyerName),
          merchandiser: cleanStr(r.merchandiser),
          orderTakenBy: cleanStr(r.orderTakenBy),
          fabricType: cleanStr(r.fabricType),
          orderType: cleanStr(r.orderType),
          orderMtr: round2(r.orderMtr),
          buyerOrdDate: r.buyerOrdDate || '',
          buyerDueDate: r.buyerDueDate || ''
        });
      }
    }
    return map;
  }, forceRefresh);
  return result.data;
}

function groupAggByPo(rows) {
  const map = new Map();
  for (const r of rows) {
    const poKey = cleanStr(r.poNo).toUpperCase();
    if (!poKey) continue;
    const entry = {
      ...r,
      designKey: cleanStr(r.designNo).toUpperCase(),
      orgKey: cleanStr(r.orgSh).toUpperCase()
    };
    const arr = map.get(poKey);
    if (arr) arr.push(entry);
    else map.set(poKey, [entry]);
  }
  return map;
}

/**
 * Resolve movement/bill aggregates for a PO without breaking:
 *  - cross-year carry-over POs (year_id intentionally excluded)
 *  - single-design ERP org-typo bills (designKey matches)
 *  - single-design prefix-renamed designs (orgKey matches)
 * While strictly blocking:
 *  - multi-design PO bleed (e.g. DECDO26-27/3897 -> exact designKey match)
 *  - cross-company + cross-design PO collisions (e.g. MTYDO26-27/1, MTCDO24-25/107, DECDO24-25/149)
 */
function resolvePoAgg(map, poNo, designNo, orgSh, multiDesignPoSet, sumFields, dateFields = []) {
  const poKey = cleanStr(poNo).toUpperCase();
  if (!poKey) return null;
  const candidates = map.get(poKey);
  if (!candidates || candidates.length === 0) return null;

  const dKey = cleanStr(designNo).toUpperCase();
  const oKey = cleanStr(orgSh).toUpperCase();
  const isMulti = Boolean(multiDesignPoSet && multiDesignPoSet.has(poKey));

  let matched;
  if (isMulti) {
    matched = candidates.filter(c => c.designKey === dKey);
  } else {
    matched = candidates.filter(c => {
      if (c.orgKey && oKey && c.orgKey !== oKey && c.designKey && dKey && c.designKey !== dKey) {
        return false;
      }
      return true;
    });
  }
  if (matched.length === 0) return null;

  const out = {};
  for (const f of sumFields) out[f] = 0;
  for (const f of dateFields) out[f] = null;
  for (const c of matched) {
    for (const f of sumFields) out[f] += Number(c[f]) || 0;
    for (const f of dateFields) {
      if (c[f] && (!out[f] || c[f] > out[f])) out[f] = c[f];
    }
  }
  return out;
}

/**
 * Helper: load Yarn Dyeing movement/bill aggregates in parallel (avoids SQL Server CTE nested-loop timeouts)
 */
async function fetchYarnAggMaps(forceRefresh = false) {
  const result = await fetchWithDedupe('dyeing:yarnAggs:v2', SHARED_FRESH_MS, SHARED_STALE_MS, async () => {
    const [delRows, rcvRows, retRows, billRows, multiRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(y.OrdNo)) AS poNo,
          LTRIM(RTRIM(ISNULL(y.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(y.Org_sh, ''))) AS orgSh,
          SUM(ISNULL(y.qty, 0)) AS sentKg,
          COUNT(DISTINCT y.Dcno) AS sentDcs,
          CONVERT(varchar(10), MAX(y.Dcdt), 120) AS lastSentDate
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery y
        WHERE y.Delivery_Type = 'Dyeing'
        GROUP BY LTRIM(RTRIM(y.OrdNo)), LTRIM(RTRIM(ISNULL(y.DesignNo, ''))), LTRIM(RTRIM(ISNULL(y.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(r.OrdNo)) AS poNo,
          LTRIM(RTRIM(ISNULL(r.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(r.Org_sh, ''))) AS orgSh,
          SUM(ISNULL(r.qty, 0)) AS rcvDyedKg,
          SUM(ISNULL(r.OrdQty, 0)) AS rcvGreyKg,
          SUM(ISNULL(r.ShortQty, 0)) AS shortKg,
          COUNT(DISTINCT r.Dcno) AS rcvDcs,
          CONVERT(varchar(10), MAX(r.Dcdt), 120) AS lastRcvDate
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Received r
        WHERE r.Received_Type = 'Dyeing'
        GROUP BY LTRIM(RTRIM(r.OrdNo)), LTRIM(RTRIM(ISNULL(r.DesignNo, ''))), LTRIM(RTRIM(ISNULL(r.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(i.Pono)) AS poNo,
          LTRIM(RTRIM(ISNULL(i.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(i.Org_sh, ''))) AS orgSh,
          SUM(ISNULL(i.Qty, 0)) AS retKg,
          COUNT(DISTINCT i.refno) AS retDcs
        FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard i
        WHERE i.rec_Type = 'Dyeing'
        GROUP BY LTRIM(RTRIM(i.Pono)), LTRIM(RTRIM(ISNULL(i.DesignNo, ''))), LTRIM(RTRIM(ISNULL(i.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(b.OrdNo)) AS poNo,
          LTRIM(RTRIM(ISNULL(b.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(b.Org_sh, ''))) AS orgSh,
          COUNT(DISTINCT b.BillNo) AS billCount,
          SUM(ISNULL(b.Amt, 0)) AS billAmt
        FROM Dinesh_Weaving_ERP.dbo.Dyeing_Bill b
        GROUP BY LTRIM(RTRIM(b.OrdNo)), LTRIM(RTRIM(ISNULL(b.DesignNo, ''))), LTRIM(RTRIM(ISNULL(b.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo
        FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order
        WHERE LTRIM(RTRIM(ISNULL(OrdNo, ''))) <> ''
        GROUP BY LTRIM(RTRIM(ISNULL(OrdNo, '')))
        HAVING COUNT(DISTINCT LTRIM(RTRIM(ISNULL(DesignNo, '')))) > 1
      `)
    ]);
    return {
      delMap: groupAggByPo(delRows),
      rcvMap: groupAggByPo(rcvRows),
      retMap: groupAggByPo(retRows),
      billMap: groupAggByPo(billRows),
      multiDesignPoSet: new Set(multiRows.map(m => cleanStr(m.poNo).toUpperCase()).filter(Boolean))
    };
  }, forceRefresh);
  return result.data;
}

/**
 * Helper: load Cloth Dyeing movement/bill aggregates in parallel (avoids SQL Server CTE nested-loop timeouts)
 */
async function fetchClothAggMaps(forceRefresh = false) {
  const result = await fetchWithDedupe('dyeing:clothAggs:v2', SHARED_FRESH_MS, SHARED_STALE_MS, async () => {
    const [delRows, rcvRows, billRows, multiRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(cd.V_Order)) AS poNo,
          LTRIM(RTRIM(ISNULL(cd.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(cd.Org_sh, ''))) AS orgSh,
          SUM(ISNULL(cd.Mtr, 0)) AS sentMtr,
          COUNT(DISTINCT cd.Dcno) AS sentDcs,
          CONVERT(varchar(10), MAX(cd.Dcdt), 120) AS lastSentDate
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery cd
        GROUP BY LTRIM(RTRIM(cd.V_Order)), LTRIM(RTRIM(ISNULL(cd.DesignNo, ''))), LTRIM(RTRIM(ISNULL(cd.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(pi.V_order)) AS poNo,
          LTRIM(RTRIM(ISNULL(pi.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(pi.Org_sh, ''))) AS orgSh,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(pi.Inw_type, ''))) = 'Process Return' THEN 0 ELSE ISNULL(pi.TMtr, 0) END) AS rcvMtr,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(pi.Inw_type, ''))) = 'Process Return' THEN ISNULL(pi.TMtr, 0) ELSE 0 END) AS retMtr,
          COUNT(DISTINCT pi.refno) AS rcvDcs,
          CONVERT(varchar(10), MAX(pi.Inwdt), 120) AS lastRcvDate
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw pi
        GROUP BY LTRIM(RTRIM(pi.V_order)), LTRIM(RTRIM(ISNULL(pi.DesignNo, ''))), LTRIM(RTRIM(ISNULL(pi.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(wb.OrdNo)) AS poNo,
          LTRIM(RTRIM(ISNULL(wb.DesignNo, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(wb.Org_sh, ''))) AS orgSh,
          COUNT(DISTINCT wb.BillNo) AS billCount,
          SUM(ISNULL(wb.Amt, 0)) AS billAmt
        FROM Dinesh_Weaving_ERP.dbo.Washing_Bill wb
        GROUP BY LTRIM(RTRIM(wb.OrdNo)), LTRIM(RTRIM(ISNULL(wb.DesignNo, ''))), LTRIM(RTRIM(ISNULL(wb.Org_sh, '')))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(ISNULL(pono, ''))) AS poNo
        FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
        WHERE LTRIM(RTRIM(ISNULL(pono, ''))) <> ''
        GROUP BY LTRIM(RTRIM(ISNULL(pono, '')))
        HAVING COUNT(DISTINCT LTRIM(RTRIM(ISNULL(Designno, '')))) > 1
      `)
    ]);
    return {
      delMap: groupAggByPo(delRows),
      rcvMap: groupAggByPo(rcvRows),
      billMap: groupAggByPo(billRows),
      multiDesignPoSet: new Set(multiRows.map(m => cleanStr(m.poNo).toUpperCase()).filter(Boolean))
    };
  }, forceRefresh);
  return result.data;
}

/**
 * Core aggregator for Yarn Dyeing (dbo.Dyeing_Order + Yarn_Delivery + Yarn_Received + Yarn_InWard + Dyeing_Bill)
 */
async function getYarnDyeingSummary({ fromDate = '', toDate = '', orderCategory = 'ALL', forceRefresh = false } = {}) {
  const t0 = Date.now();
  const params = {};
  const conds = [
    "NULLIF(LTRIM(RTRIM(ISNULL(d.DesignNo, ''))), '') IS NOT NULL",
    "LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) NOT IN ('-', '0')",
    ...buildOrderDateWhere('d.podt', fromDate, toDate, params, 'yd')
  ];
  if (orderCategory && orderCategory !== 'ALL') {
    params.catPref = `${cleanStr(orderCategory).toUpperCase()}%`;
    conds.push("LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) LIKE @catPref");
  }
  const whereSql = conds.join(' AND ');

  const [baseRows, aggs, buyerMetaMap] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(d.DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(d.OrdNo, ''))) AS poNo,
        LTRIM(RTRIM(ISNULL(d.pnam, ''))) AS vendorName,
        LTRIM(RTRIM(ISNULL(d.Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(d.buyername, ''))) AS buyerName,
        LTRIM(RTRIM(ISNULL(d.Org_sh, ''))) AS orgSh,
        CONVERT(varchar(10), MIN(d.podt), 120) AS poDate,
        CONVERT(varchar(10), MAX(d.acdt), 120) AS targetDate,
        COUNT(*) AS lineCount,
        COUNT(DISTINCT NULLIF(LTRIM(RTRIM(ISNULL(d.col, ''))), '')) AS colorCount,
        COUNT(DISTINCT NULLIF(LTRIM(RTRIM(ISNULL(d.ycnt, ''))), '')) AS countCount,
        SUM(ISNULL(d.WrpOrdQty, 0) + ISNULL(d.WftOrdQty, 0)) AS ordKg,
        SUM(ISNULL(d.TotQty, 0)) AS baseKg,
        MAX(ISNULL(d.Tole, 0)) AS maxTole,
        MIN(LTRIM(RTRIM(ISNULL(d.col, '')))) AS sampleColor1,
        MAX(LTRIM(RTRIM(ISNULL(d.col, '')))) AS sampleColor2,
        MIN(LTRIM(RTRIM(ISNULL(d.ycnt, '')))) AS sampleCount
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order d
      WHERE ${whereSql}
      GROUP BY
        LTRIM(RTRIM(ISNULL(d.DesignNo, ''))),
        LTRIM(RTRIM(ISNULL(d.OrdNo, ''))),
        LTRIM(RTRIM(ISNULL(d.pnam, ''))),
        LTRIM(RTRIM(ISNULL(d.Merchandiser, ''))),
        LTRIM(RTRIM(ISNULL(d.buyername, ''))),
        LTRIM(RTRIM(ISNULL(d.Org_sh, '')))
      ORDER BY poDate DESC, designNo, poNo
    `, params),
    fetchYarnAggMaps(forceRefresh),
    fetchBuyerMetaAll(forceRefresh)
  ]);

  const rows = baseRows.map(o => {
    const dl = resolvePoAgg(aggs.delMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['sentKg', 'sentDcs'], ['lastSentDate']);
    const rc = resolvePoAgg(aggs.rcvMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['rcvDyedKg', 'rcvGreyKg', 'shortKg', 'rcvDcs'], ['lastRcvDate']);
    const rt = resolvePoAgg(aggs.retMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['retKg', 'retDcs']);
    const bl = resolvePoAgg(aggs.billMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['billCount', 'billAmt']);
    return {
      ...o,
      sentKg: dl ? dl.sentKg : 0,
      sentDcs: dl ? dl.sentDcs : 0,
      lastSentDate: dl ? dl.lastSentDate : null,
      rcvDyedKg: rc ? rc.rcvDyedKg : 0,
      rcvGreyKg: rc ? rc.rcvGreyKg : 0,
      shortKg: rc ? rc.shortKg : 0,
      rcvDcs: rc ? rc.rcvDcs : 0,
      lastRcvDate: rc ? rc.lastRcvDate : null,
      retKg: rt ? rt.retKg : 0,
      retDcs: rt ? rt.retDcs : 0,
      billCount: bl ? bl.billCount : 0,
      billAmt: bl ? bl.billAmt : 0
    };
  });

  const today = todayIso();

  // Aggregate into DesignNo -> Vendors[] -> POs[]
  const designMap = new Map();
  let minDate = '';
  let maxDate = '';

  for (const r of rows) {
    const designNo = cleanStr(r.designNo);
    const vendorName = cleanStr(r.vendorName) || 'Unknown Vendor';
    const poNo = cleanStr(r.poNo);
    const poDate = r.poDate || '';
    const targetDate = r.targetDate || '';

    if (poDate && (!minDate || poDate < minDate)) minDate = poDate;
    if (poDate && (!maxDate || poDate > maxDate)) maxDate = poDate;

    const ordQty = round2(r.ordKg);
    const sentQty = round2(r.sentKg);
    const rcvDyed = round2(r.rcvDyedKg);
    const rcvGrey = round2(r.rcvGreyKg > 0 ? r.rcvGreyKg : r.rcvDyedKg);
    const retQty = round2(r.retKg);
    const shortQty = round2(r.shortKg);
    const rawBal = Math.max(ordQty, sentQty) - rcvGrey - retQty;
    const balQty = round2(Math.max(0, rawBal));
    const isOverdue = Boolean(targetDate && targetDate < today && balQty > Math.max(1, Math.max(ordQty, sentQty) * 0.02));
    const poStatus = classifyOrderStatus({ ordQty, sentQty, rcvQty: rcvGrey, retQty, balQty, isOverdue });

    if (!designMap.has(designNo)) {
      const bm = buyerMetaMap.get(designNo.toUpperCase()) || {};
      const cleanBuyer = (cleanStr(r.buyerName) && cleanStr(r.buyerName) !== '-') ? cleanStr(r.buyerName) : (bm.buyerName || '');
      const cleanMerch = (cleanStr(r.merchandiser) && cleanStr(r.merchandiser) !== '-') ? cleanStr(r.merchandiser) : (bm.merchandiser || '');
      designMap.set(designNo, {
        designNo,
        mode: 'yarn',
        unit: 'Kg',
        orgSh: cleanStr(r.orgSh) || (designNo.toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL'),
        buyerName: cleanBuyer || '-',
        merchandiser: cleanMerch || '-',
        orderTakenBy: bm.orderTakenBy || '',
        fabricType: bm.fabricType || '',
        orderType: bm.orderType || '',
        buyerOrdDate: bm.buyerOrdDate || '',
        buyerDueDate: bm.buyerDueDate || '',
        buyerOrdMtr: bm.orderMtr || 0,
        earliestPoDate: poDate,
        latestPoDate: poDate,
        earliestTargetDate: targetDate,
        latestTargetDate: targetDate,
        lastSentDate: r.lastSentDate || '',
        lastRcvDate: r.lastRcvDate || '',
        lineCount: 0,
        poSet: new Set(),
        poCount: 0,
        ordQty: 0,
        baseQty: 0,
        sentQty: 0,
        rcvQty: 0,
        rcvProcessedQty: 0,
        retQty: 0,
        shortQty: 0,
        balQty: 0,
        billCount: 0,
        billAmt: 0,
        colorCountMax: 0,
        overduePoCount: 0,
        pendingPoCount: 0,
        completedPoCount: 0,
        stages: new Set(),
        vendorsMap: new Map()
      });
    }

    const d = designMap.get(designNo);
    if (poDate && (!d.earliestPoDate || poDate < d.earliestPoDate)) d.earliestPoDate = poDate;
    if (poDate && (!d.latestPoDate || poDate > d.latestPoDate)) d.latestPoDate = poDate;
    if (targetDate && (!d.earliestTargetDate || targetDate < d.earliestTargetDate)) d.earliestTargetDate = targetDate;
    if (targetDate && (!d.latestTargetDate || targetDate > d.latestTargetDate)) d.latestTargetDate = targetDate;
    if (r.lastSentDate && (!d.lastSentDate || r.lastSentDate > d.lastSentDate)) d.lastSentDate = r.lastSentDate;
    if (r.lastRcvDate && (!d.lastRcvDate || r.lastRcvDate > d.lastRcvDate)) d.lastRcvDate = r.lastRcvDate;

    d.lineCount += Number(r.lineCount) || 0;
    if (poNo) d.poSet.add(poNo);
    d.ordQty = round2(d.ordQty + ordQty);
    d.baseQty = round2(d.baseQty + round2(r.baseKg));
    d.sentQty = round2(d.sentQty + sentQty);
    d.rcvQty = round2(d.rcvQty + rcvDyed);
    d.rcvProcessedQty = round2(d.rcvProcessedQty + rcvGrey);
    d.retQty = round2(d.retQty + retQty);
    d.shortQty = round2(d.shortQty + shortQty);
    d.balQty = round2(d.balQty + balQty);
    d.billCount += Number(r.billCount) || 0;
    d.billAmt = round2(d.billAmt + round2(r.billAmt));
    d.colorCountMax += Number(r.colorCount) || 0;
    if (poStatus.status === 'COMPLETED') d.completedPoCount += 1;
    else d.pendingPoCount += 1;
    if (isOverdue) d.overduePoCount += 1;

    if (!d.vendorsMap.has(vendorName)) {
      d.vendorsMap.set(vendorName, {
        vendorName,
        pos: [],
        poCount: 0,
        lineCount: 0,
        colorCount: 0,
        countHint: cleanStr(r.sampleCount),
        colorHint: cleanStr(r.sampleColor1),
        ordQty: 0,
        sentQty: 0,
        rcvQty: 0,
        rcvProcessedQty: 0,
        retQty: 0,
        shortQty: 0,
        balQty: 0,
        billCount: 0,
        billAmt: 0,
        earliestPoDate: poDate,
        latestPoDate: poDate,
        targetDate,
        lastSentDate: r.lastSentDate || '',
        lastRcvDate: r.lastRcvDate || '',
        isOverdue: false,
        stages: new Set()
      });
    }

    const v = d.vendorsMap.get(vendorName);
    v.pos.push(poNo);
    v.poCount += 1;
    v.lineCount += Number(r.lineCount) || 0;
    v.colorCount += Number(r.colorCount) || 0;
    v.ordQty = round2(v.ordQty + ordQty);
    v.sentQty = round2(v.sentQty + sentQty);
    v.rcvQty = round2(v.rcvQty + rcvDyed);
    v.rcvProcessedQty = round2(v.rcvProcessedQty + rcvGrey);
    v.retQty = round2(v.retQty + retQty);
    v.shortQty = round2(v.shortQty + shortQty);
    v.balQty = round2(v.balQty + balQty);
    v.billCount += Number(r.billCount) || 0;
    v.billAmt = round2(v.billAmt + round2(r.billAmt));
    if (poDate && (!v.earliestPoDate || poDate < v.earliestPoDate)) v.earliestPoDate = poDate;
    if (poDate && (!v.latestPoDate || poDate > v.latestPoDate)) v.latestPoDate = poDate;
    if (targetDate && (!v.targetDate || targetDate < v.targetDate)) v.targetDate = targetDate;
    if (r.lastSentDate && (!v.lastSentDate || r.lastSentDate > v.lastSentDate)) v.lastSentDate = r.lastSentDate;
    if (r.lastRcvDate && (!v.lastRcvDate || r.lastRcvDate > v.lastRcvDate)) v.lastRcvDate = r.lastRcvDate;
    if (isOverdue) v.isOverdue = true;
  }

  return finalizeDyeingSummary({
    mode: 'yarn',
    unit: 'Kg',
    designMap,
    minDate,
    maxDate,
    queryTimeMs: Date.now() - t0
  });
}

/**
 * Core aggregator for Cloth Dyeing / Processing (dbo.Cloth_DyeingOrder + Cloth_Delivery + Cloth_Pur_Inw + Washing_Bill)
 */
async function getClothDyeingSummary({ fromDate = '', toDate = '', orderCategory = 'ALL', clothStage = 'ALL', forceRefresh = false } = {}) {
  const t0 = Date.now();
  const params = {};
  const conds = [
    "NULLIF(LTRIM(RTRIM(ISNULL(c.Designno, ''))), '') IS NOT NULL",
    "LTRIM(RTRIM(ISNULL(c.Designno, ''))) NOT IN ('-', '0')",
    ...buildOrderDateWhere('c.podt', fromDate, toDate, params, 'cd')
  ];
  if (orderCategory && orderCategory !== 'ALL') {
    params.catPref = `${cleanStr(orderCategory).toUpperCase()}%`;
    conds.push("LTRIM(RTRIM(ISNULL(c.Designno, ''))) LIKE @catPref");
  }
  if (clothStage && clothStage !== 'ALL') {
    params.stageVal = cleanStr(clothStage);
    conds.push("LTRIM(RTRIM(ISNULL(c.remark4, ''))) = @stageVal");
  }
  const whereSql = conds.join(' AND ');

  const [baseRows, aggs, buyerMetaMap] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(c.Designno, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(c.pono, ''))) AS poNo,
        LTRIM(RTRIM(ISNULL(c.pnam, ''))) AS vendorName,
        LTRIM(RTRIM(ISNULL(c.ReqName, ''))) AS reqName,
        LTRIM(RTRIM(ISNULL(c.OrdTyp, ''))) AS procType,
        LTRIM(RTRIM(ISNULL(c.remark4, ''))) AS stageName,
        LTRIM(RTRIM(ISNULL(c.Color, ''))) AS colorName,
        LTRIM(RTRIM(ISNULL(c.Org_sh, ''))) AS orgSh,
        CONVERT(varchar(10), MIN(c.podt), 120) AS poDate,
        COUNT(*) AS lineCount,
        SUM(ISNULL(c.ord_qty, 0)) AS ordMtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder c
      WHERE ${whereSql}
      GROUP BY
        LTRIM(RTRIM(ISNULL(c.Designno, ''))),
        LTRIM(RTRIM(ISNULL(c.pono, ''))),
        LTRIM(RTRIM(ISNULL(c.pnam, ''))),
        LTRIM(RTRIM(ISNULL(c.ReqName, ''))),
        LTRIM(RTRIM(ISNULL(c.OrdTyp, ''))),
        LTRIM(RTRIM(ISNULL(c.remark4, ''))),
        LTRIM(RTRIM(ISNULL(c.Color, ''))),
        LTRIM(RTRIM(ISNULL(c.Org_sh, '')))
      ORDER BY poDate DESC, designNo, poNo
    `, params),
    fetchClothAggMaps(forceRefresh),
    fetchBuyerMetaAll(forceRefresh)
  ]);

  const rows = baseRows.map(o => {
    const dl = resolvePoAgg(aggs.delMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['sentMtr', 'sentDcs'], ['lastSentDate']);
    const rc = resolvePoAgg(aggs.rcvMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['rcvMtr', 'retMtr', 'rcvDcs'], ['lastRcvDate']);
    const bl = resolvePoAgg(aggs.billMap, o.poNo, o.designNo, o.orgSh, aggs.multiDesignPoSet, ['billCount', 'billAmt']);
    return {
      ...o,
      sentMtr: dl ? dl.sentMtr : 0,
      sentDcs: dl ? dl.sentDcs : 0,
      lastSentDate: dl ? dl.lastSentDate : null,
      rcvMtr: rc ? rc.rcvMtr : 0,
      retMtr: rc ? rc.retMtr : 0,
      rcvDcs: rc ? rc.rcvDcs : 0,
      lastRcvDate: rc ? rc.lastRcvDate : null,
      billCount: bl ? bl.billCount : 0,
      billAmt: bl ? bl.billAmt : 0
    };
  });

  const today = todayIso();

  // Deduplicate PO-level sent/rcv/bill metrics when one PO has multiple OrdTyp/Color lines
  const poAggSeen = new Set();
  const designMap = new Map();
  let minDate = '';
  let maxDate = '';

  for (const r of rows) {
    const designNo = cleanStr(r.designNo);
    const vendorName = cleanStr(r.vendorName) || 'Unknown Vendor';
    const poNo = cleanStr(r.poNo);
    const poKey = poNo.toUpperCase();
    const poDate = r.poDate || '';
    const stageName = (cleanStr(r.stageName) && cleanStr(r.stageName) !== '-') ? cleanStr(r.stageName) : 'Unspecified';
    const procType = cleanStr(r.procType) || '-';

    if (poDate && (!minDate || poDate < minDate)) minDate = poDate;
    if (poDate && (!maxDate || poDate > maxDate)) maxDate = poDate;

    const bm = buyerMetaMap.get(designNo.toUpperCase()) || {};
    const buyerDueDate = bm.buyerDueDate || '';

    const ordQty = round2(r.ordMtr);
    const poDesignKey = poKey ? `${poKey}|${designNo.toUpperCase()}` : '';
    const isFirstForPo = !poDesignKey || !poAggSeen.has(poDesignKey);
    if (poDesignKey) poAggSeen.add(poDesignKey);

    const sentQty = isFirstForPo ? round2(r.sentMtr) : 0;
    const rcvQty = isFirstForPo ? round2(r.rcvMtr) : 0;
    const retQty = isFirstForPo ? round2(r.retMtr) : 0;
    const billCount = isFirstForPo ? (Number(r.billCount) || 0) : 0;
    const billAmt = isFirstForPo ? round2(r.billAmt) : 0;

    if (!designMap.has(designNo)) {
      designMap.set(designNo, {
        designNo,
        mode: 'cloth',
        unit: 'Mtr',
        orgSh: cleanStr(r.orgSh) || (designNo.toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL'),
        buyerName: bm.buyerName || '-',
        merchandiser: (cleanStr(r.reqName) && cleanStr(r.reqName) !== '-') ? cleanStr(r.reqName) : (bm.merchandiser || '-'),
        orderTakenBy: bm.orderTakenBy || '',
        fabricType: bm.fabricType || '',
        orderType: bm.orderType || '',
        buyerOrdDate: bm.buyerOrdDate || '',
        buyerDueDate,
        buyerOrdMtr: bm.orderMtr || 0,
        earliestPoDate: poDate,
        latestPoDate: poDate,
        earliestTargetDate: buyerDueDate,
        latestTargetDate: buyerDueDate,
        lastSentDate: r.lastSentDate || '',
        lastRcvDate: r.lastRcvDate || '',
        lineCount: 0,
        poSet: new Set(),
        poCount: 0,
        ordQty: 0,
        baseQty: 0,
        sentQty: 0,
        rcvQty: 0,
        rcvProcessedQty: 0,
        retQty: 0,
        shortQty: 0,
        balQty: 0,
        billCount: 0,
        billAmt: 0,
        colorCountMax: 0,
        overduePoCount: 0,
        pendingPoCount: 0,
        completedPoCount: 0,
        stages: new Set(),
        vendorsMap: new Map(),
        poStatsMap: new Map()
      });
    }

    const d = designMap.get(designNo);
    if (poDate && (!d.earliestPoDate || poDate < d.earliestPoDate)) d.earliestPoDate = poDate;
    if (poDate && (!d.latestPoDate || poDate > d.latestPoDate)) d.latestPoDate = poDate;
    if (r.lastSentDate && (!d.lastSentDate || r.lastSentDate > d.lastSentDate)) d.lastSentDate = r.lastSentDate;
    if (r.lastRcvDate && (!d.lastRcvDate || r.lastRcvDate > d.lastRcvDate)) d.lastRcvDate = r.lastRcvDate;
    d.stages.add(stageName);

    d.lineCount += Number(r.lineCount) || 0;
    if (poNo) d.poSet.add(poNo);
    d.ordQty = round2(d.ordQty + ordQty);
    d.baseQty = round2(d.baseQty + ordQty);
    d.sentQty = round2(d.sentQty + sentQty);
    d.rcvQty = round2(d.rcvQty + rcvQty);
    d.rcvProcessedQty = round2(d.rcvProcessedQty + rcvQty);
    d.retQty = round2(d.retQty + retQty);
    d.billCount += billCount;
    d.billAmt = round2(d.billAmt + billAmt);

    if (!d.vendorsMap.has(vendorName)) {
      d.vendorsMap.set(vendorName, {
        vendorName,
        pos: [],
        poSet: new Set(),
        poCount: 0,
        lineCount: 0,
        colorCount: 0,
        countHint: procType,
        colorHint: cleanStr(r.colorName),
        ordQty: 0,
        sentQty: 0,
        rcvQty: 0,
        rcvProcessedQty: 0,
        retQty: 0,
        shortQty: 0,
        balQty: 0,
        billCount: 0,
        billAmt: 0,
        earliestPoDate: poDate,
        latestPoDate: poDate,
        targetDate: buyerDueDate,
        lastSentDate: r.lastSentDate || '',
        lastRcvDate: r.lastRcvDate || '',
        isOverdue: false,
        stages: new Set(),
        procTypes: new Set()
      });
    }

    const v = d.vendorsMap.get(vendorName);
    if (poNo && !v.poSet.has(poNo)) {
      v.poSet.add(poNo);
      v.pos.push(poNo);
      v.poCount += 1;
    }
    v.lineCount += Number(r.lineCount) || 0;
    v.ordQty = round2(v.ordQty + ordQty);
    v.sentQty = round2(v.sentQty + sentQty);
    v.rcvQty = round2(v.rcvQty + rcvQty);
    v.rcvProcessedQty = round2(v.rcvProcessedQty + rcvQty);
    v.retQty = round2(v.retQty + retQty);
    v.billCount += billCount;
    v.billAmt = round2(v.billAmt + billAmt);
    v.stages.add(stageName);
    if (procType && procType !== '-') v.procTypes.add(procType);
    if (poDate && (!v.earliestPoDate || poDate < v.earliestPoDate)) v.earliestPoDate = poDate;
    if (poDate && (!v.latestPoDate || poDate > v.latestPoDate)) v.latestPoDate = poDate;
    if (r.lastSentDate && (!v.lastSentDate || r.lastSentDate > v.lastSentDate)) v.lastSentDate = r.lastSentDate;
    if (r.lastRcvDate && (!v.lastRcvDate || r.lastRcvDate > v.lastRcvDate)) v.lastRcvDate = r.lastRcvDate;

    // Track per-PO totals to compute accurate overdue/pending/balance counts
    const pk = poNo || `${vendorName}:${designNo}`;
    if (!d.poStatsMap.has(pk)) {
      d.poStatsMap.set(pk, { ordQty: 0, sentQty: 0, rcvQty: 0, retQty: 0, targetDate: buyerDueDate, vendorName });
    }
    const ps = d.poStatsMap.get(pk);
    ps.ordQty += ordQty;
    ps.sentQty += sentQty;
    ps.rcvQty += rcvQty;
    ps.retQty += retQty;
  }

  // Finalize PO-level pending/overdue balances for Cloth Dyeing
  for (const d of designMap.values()) {
    let totalBal = 0;
    for (const ps of d.poStatsMap.values()) {
      const eff = Math.max(ps.ordQty, ps.sentQty);
      const bal = round2(Math.max(0, eff - ps.rcvQty - ps.retQty));
      totalBal = round2(totalBal + bal);
      const overdue = Boolean(ps.targetDate && ps.targetDate < today && bal > Math.max(1, eff * 0.02));
      const st = classifyOrderStatus({ ordQty: ps.ordQty, sentQty: ps.sentQty, rcvQty: ps.rcvQty, retQty: ps.retQty, balQty: bal, isOverdue: overdue });
      if (st.status === 'COMPLETED') d.completedPoCount += 1;
      else d.pendingPoCount += 1;
      if (overdue) {
        d.overduePoCount += 1;
        const vRef = d.vendorsMap.get(ps.vendorName);
        if (vRef) vRef.isOverdue = true;
      }
    }
    d.balQty = totalBal;
    for (const v of d.vendorsMap.values()) {
      const eff = Math.max(v.ordQty, v.sentQty);
      v.balQty = round2(Math.max(0, eff - v.rcvQty - v.retQty));
    }
    delete d.poStatsMap;
  }

  return finalizeDyeingSummary({
    mode: 'cloth',
    unit: 'Mtr',
    designMap,
    minDate,
    maxDate,
    queryTimeMs: Date.now() - t0
  });
}

function finalizeDyeingSummary({ mode, unit, designMap, minDate, maxDate, queryTimeMs }) {
  const today = todayIso();
  const orders = [];
  const vendorAggMap = new Map();
  const merchAggMap = new Map();
  const splitBucketsMap = new Map([
    [1, { bucket: 1, label: '1 Vendor', designs: 0, pos: 0, ordQty: 0, pendingQty: 0 }],
    [2, { bucket: 2, label: '2 Vendors', designs: 0, pos: 0, ordQty: 0, pendingQty: 0 }],
    [3, { bucket: 3, label: '3 Vendors', designs: 0, pos: 0, ordQty: 0, pendingQty: 0 }],
    [4, { bucket: 4, label: '4 Vendors', designs: 0, pos: 0, ordQty: 0, pendingQty: 0 }],
    [5, { bucket: 5, label: '5+ Vendors', designs: 0, pos: 0, ordQty: 0, pendingQty: 0 }]
  ]);

  let totalPOs = 0;
  let splitDesigns = 0;
  let maxVendorsInOrder = 0;
  let totalOrdQty = 0;
  let totalSentQty = 0;
  let totalRcvQty = 0;
  let totalRcvProcessedQty = 0;
  let totalRetQty = 0;
  let totalShortQty = 0;
  let totalBalQty = 0;
  let totalBills = 0;
  let totalBillAmt = 0;
  let pendingDesigns = 0;
  let overdueDesigns = 0;
  let completedDesigns = 0;

  for (const d of designMap.values()) {
    const vendors = Array.from(d.vendorsMap.values()).map(v => {
      const eff = Math.max(v.ordQty, v.sentQty);
      const pct = eff > 0 ? round2(Math.min(100, ((v.rcvProcessedQty + v.retQty) / eff) * 100)) : 0;
      const lossPct = v.rcvProcessedQty > 0 ? round2((v.shortQty / v.rcvProcessedQty) * 100) : 0;
      const st = classifyOrderStatus({
        ordQty: v.ordQty,
        sentQty: v.sentQty,
        rcvQty: v.rcvProcessedQty,
        retQty: v.retQty,
        balQty: v.balQty,
        isOverdue: v.isOverdue
      });
      return {
        vendorName: v.vendorName,
        poCount: v.poCount,
        pos: v.pos,
        lineCount: v.lineCount,
        colorCount: v.colorCount,
        countHint: v.countHint,
        colorHint: v.colorHint,
        stages: Array.from(v.stages || []),
        procTypes: v.procTypes ? Array.from(v.procTypes).slice(0, 4) : [],
        ordQty: round2(v.ordQty),
        sentQty: round2(v.sentQty),
        rcvQty: round2(v.rcvQty),
        rcvProcessedQty: round2(v.rcvProcessedQty),
        retQty: round2(v.retQty),
        shortQty: round2(v.shortQty),
        balQty: round2(v.balQty),
        progressPct: pct,
        lossPct,
        billCount: v.billCount,
        billAmt: round2(v.billAmt),
        earliestPoDate: v.earliestPoDate,
        latestPoDate: v.latestPoDate,
        targetDate: v.targetDate,
        lastSentDate: v.lastSentDate,
        lastRcvDate: v.lastRcvDate,
        isOverdue: v.isOverdue,
        status: st.status,
        statusLabel: st.label
      };
    }).sort((a, b) => b.balQty - a.balQty || b.ordQty - a.ordQty);

    const vendorCount = vendors.length;
    const poCount = d.poSet.size;
    const effQty = Math.max(d.ordQty, d.sentQty);
    const progressPct = effQty > 0 ? round2(Math.min(100, ((d.rcvProcessedQty + d.retQty) / effQty) * 100)) : 0;
    const lossPct = d.rcvProcessedQty > 0 ? round2((d.shortQty / d.rcvProcessedQty) * 100) : 0;
    const prelimSt = classifyOrderStatus({
      ordQty: d.ordQty,
      sentQty: d.sentQty,
      rcvQty: d.rcvProcessedQty,
      retQty: d.retQty,
      balQty: d.balQty,
      isOverdue: false
    });
    const isOverdue = prelimSt.status !== 'COMPLETED' && d.overduePoCount > 0;
    const st = isOverdue
      ? classifyOrderStatus({
        ordQty: d.ordQty,
        sentQty: d.sentQty,
        rcvQty: d.rcvProcessedQty,
        retQty: d.retQty,
        balQty: d.balQty,
        isOverdue: true
      })
      : prelimSt;
    const isSplit = vendorCount >= 2;
    const ageDays = daysBetween(d.earliestPoDate, today);

    const orderObj = {
      designNo: d.designNo,
      mode,
      unit,
      orgSh: d.orgSh,
      buyerName: d.buyerName,
      merchandiser: d.merchandiser,
      orderTakenBy: d.orderTakenBy,
      fabricType: d.fabricType,
      orderType: d.orderType,
      buyerOrdDate: d.buyerOrdDate,
      buyerDueDate: d.buyerDueDate,
      buyerOrdMtr: d.buyerOrdMtr,
      earliestPoDate: d.earliestPoDate,
      latestPoDate: d.latestPoDate,
      earliestTargetDate: d.earliestTargetDate,
      latestTargetDate: d.latestTargetDate,
      lastSentDate: d.lastSentDate,
      lastRcvDate: d.lastRcvDate,
      ageDays: ageDays !== null && ageDays >= 0 ? ageDays : 0,
      vendorCount,
      isSplit,
      poCount,
      lineCount: d.lineCount,
      colorCount: d.colorCountMax,
      stages: Array.from(d.stages || []),
      ordQty: round2(d.ordQty),
      sentQty: round2(d.sentQty),
      rcvQty: round2(d.rcvQty),
      rcvProcessedQty: round2(d.rcvProcessedQty),
      retQty: round2(d.retQty),
      shortQty: round2(d.shortQty),
      balQty: round2(d.balQty),
      progressPct,
      lossPct,
      billCount: d.billCount,
      billAmt: round2(d.billAmt),
      overduePoCount: d.overduePoCount,
      pendingPoCount: d.pendingPoCount,
      completedPoCount: d.completedPoCount,
      isOverdue,
      status: st.status,
      statusLabel: st.label,
      vendors
    };
    orders.push(orderObj);

    // Overall KPIs
    totalPOs += poCount;
    if (isSplit) splitDesigns += 1;
    if (vendorCount > maxVendorsInOrder) maxVendorsInOrder = vendorCount;
    totalOrdQty = round2(totalOrdQty + d.ordQty);
    totalSentQty = round2(totalSentQty + d.sentQty);
    totalRcvQty = round2(totalRcvQty + d.rcvQty);
    totalRcvProcessedQty = round2(totalRcvProcessedQty + d.rcvProcessedQty);
    totalRetQty = round2(totalRetQty + d.retQty);
    totalShortQty = round2(totalShortQty + d.shortQty);
    totalBalQty = round2(totalBalQty + d.balQty);
    totalBills += d.billCount;
    totalBillAmt = round2(totalBillAmt + d.billAmt);
    if (st.status === 'COMPLETED') completedDesigns += 1;
    else pendingDesigns += 1;
    if (isOverdue) overdueDesigns += 1;

    // Split bucket stats
    const bKey = vendorCount >= 5 ? 5 : Math.max(1, vendorCount);
    const bk = splitBucketsMap.get(bKey);
    bk.designs += 1;
    bk.pos += poCount;
    bk.ordQty = round2(bk.ordQty + d.ordQty);
    bk.pendingQty = round2(bk.pendingQty + d.balQty);

    // Vendor-wise aggregation
    for (const v of vendors) {
      if (!vendorAggMap.has(v.vendorName)) {
        vendorAggMap.set(v.vendorName, {
          vendorName: v.vendorName,
          designCount: 0,
          splitDesignCount: 0,
          soloDesignCount: 0,
          poCount: 0,
          pendingPoCount: 0,
          overdueDesignCount: 0,
          ordQty: 0,
          sentQty: 0,
          rcvQty: 0,
          rcvProcessedQty: 0,
          retQty: 0,
          shortQty: 0,
          balQty: 0,
          billCount: 0,
          billAmt: 0,
          latestPoDate: '',
          lastSentDate: '',
          lastRcvDate: ''
        });
      }
      const va = vendorAggMap.get(v.vendorName);
      va.designCount += 1;
      if (isSplit) va.splitDesignCount += 1;
      else va.soloDesignCount += 1;
      va.poCount += v.poCount;
      if (v.status !== 'COMPLETED') va.pendingPoCount += v.poCount;
      if (v.isOverdue) va.overdueDesignCount += 1;
      va.ordQty = round2(va.ordQty + v.ordQty);
      va.sentQty = round2(va.sentQty + v.sentQty);
      va.rcvQty = round2(va.rcvQty + v.rcvQty);
      va.rcvProcessedQty = round2(va.rcvProcessedQty + v.rcvProcessedQty);
      va.retQty = round2(va.retQty + v.retQty);
      va.shortQty = round2(va.shortQty + v.shortQty);
      va.balQty = round2(va.balQty + v.balQty);
      va.billCount += v.billCount;
      va.billAmt = round2(va.billAmt + v.billAmt);
      if (v.latestPoDate && (!va.latestPoDate || v.latestPoDate > va.latestPoDate)) va.latestPoDate = v.latestPoDate;
      if (v.lastSentDate && (!va.lastSentDate || v.lastSentDate > va.lastSentDate)) va.lastSentDate = v.lastSentDate;
      if (v.lastRcvDate && (!va.lastRcvDate || v.lastRcvDate > va.lastRcvDate)) va.lastRcvDate = v.lastRcvDate;
    }

    // Merchandiser-wise aggregation
    const mName = cleanStr(d.merchandiser) || 'Unassigned';
    if (!merchAggMap.has(mName)) {
      merchAggMap.set(mName, {
        merchandiser: mName,
        designCount: 0,
        splitDesignCount: 0,
        pendingDesignCount: 0,
        overdueDesignCount: 0,
        poCount: 0,
        ordQty: 0,
        balQty: 0,
        vendorSet: new Set()
      });
    }
    const ma = merchAggMap.get(mName);
    ma.designCount += 1;
    if (isSplit) ma.splitDesignCount += 1;
    if (st.status !== 'COMPLETED') ma.pendingDesignCount += 1;
    if (isOverdue) ma.overdueDesignCount += 1;
    ma.poCount += poCount;
    ma.ordQty = round2(ma.ordQty + d.ordQty);
    ma.balQty = round2(ma.balQty + d.balQty);
    for (const v of vendors) ma.vendorSet.add(v.vendorName);
  }

  const vendorStats = Array.from(vendorAggMap.values()).map(va => {
    const eff = Math.max(va.ordQty, va.sentQty);
    return {
      ...va,
      progressPct: eff > 0 ? round2(Math.min(100, ((va.rcvProcessedQty + va.retQty) / eff) * 100)) : 0,
      lossPct: va.rcvProcessedQty > 0 ? round2((va.shortQty / va.rcvProcessedQty) * 100) : 0
    };
  }).sort((a, b) => b.balQty - a.balQty || b.designCount - a.designCount);

  const merchandiserStats = Array.from(merchAggMap.values()).map(ma => ({
    merchandiser: ma.merchandiser,
    designCount: ma.designCount,
    splitDesignCount: ma.splitDesignCount,
    pendingDesignCount: ma.pendingDesignCount,
    overdueDesignCount: ma.overdueDesignCount,
    poCount: ma.poCount,
    vendorCount: ma.vendorSet.size,
    ordQty: ma.ordQty,
    balQty: ma.balQty
  })).sort((a, b) => b.splitDesignCount - a.splitDesignCount || b.balQty - a.balQty);

  const totalDesigns = orders.length;

  return {
    mode,
    unit,
    queryTimeMs,
    kpis: {
      totalDesigns,
      totalPOs,
      totalVendors: vendorStats.length,
      splitDesigns,
      singleVendorDesigns: totalDesigns - splitDesigns,
      splitPct: totalDesigns > 0 ? round2((splitDesigns / totalDesigns) * 100) : 0,
      maxVendorsInOrder,
      ordQty: totalOrdQty,
      sentQty: totalSentQty,
      sentPct: totalOrdQty > 0 ? round2(Math.min(100, (totalSentQty / totalOrdQty) * 100)) : 0,
      rcvQty: totalRcvQty,
      rcvProcessedQty: totalRcvProcessedQty,
      retQty: totalRetQty,
      shortQty: totalShortQty,
      lossPct: totalRcvProcessedQty > 0 ? round2((totalShortQty / totalRcvProcessedQty) * 100) : 0,
      balQty: totalBalQty,
      pendingDesigns,
      overdueDesigns,
      completedDesigns,
      totalBills,
      totalBillAmt,
      minDate: minDate || '-',
      maxDate: maxDate || '-'
    },
    splitDistribution: Array.from(splitBucketsMap.values()),
    filterOptions: {
      vendors: vendorStats.map(v => v.vendorName).sort((a, b) => a.localeCompare(b)),
      merchandisers: merchandiserStats.map(m => m.merchandiser).sort((a, b) => a.localeCompare(b))
    },
    vendorStats,
    merchandiserStats,
    orders
  };
}

/**
 * Dispatcher for getDyeingSummary
 */
async function getDyeingSummary(params = {}) {
  const mode = String(params.mode || 'yarn').toLowerCase() === 'cloth' ? 'cloth' : 'yarn';
  if (mode === 'cloth') {
    return getClothDyeingSummary(params);
  }
  return getYarnDyeingSummary(params);
}

/**
 * Instant in-memory filtering & sorting over cached dyeing summary
 */
function filterAndSortDyeingSummary(summary, {
  splitFilter = 'ALL',
  statusFilter = 'ALL',
  vendorName = 'All',
  merchandiser = 'All',
  designQuery = '',
  sortBy = 'split_desc',
  limit = 400
} = {}) {
  if (!summary) return null;
  let list = summary.orders || [];

  const vFilter = cleanStr(vendorName);
  if (vFilter && vFilter.toUpperCase() !== 'ALL') {
    list = list.filter(o => o.vendors.some(v => v.vendorName === vFilter));
  }

  const mFilter = cleanStr(merchandiser);
  if (mFilter && mFilter.toUpperCase() !== 'ALL') {
    list = list.filter(o => o.merchandiser === mFilter);
  }

  const sf = cleanStr(splitFilter).toUpperCase();
  if (sf === 'SPLIT_2PLUS') list = list.filter(o => o.vendorCount >= 2);
  else if (sf === '1') list = list.filter(o => o.vendorCount === 1);
  else if (sf === '2') list = list.filter(o => o.vendorCount === 2);
  else if (sf === '3') list = list.filter(o => o.vendorCount === 3);
  else if (sf === '4') list = list.filter(o => o.vendorCount === 4);
  else if (sf === '5PLUS') list = list.filter(o => o.vendorCount >= 5);

  const stf = cleanStr(statusFilter).toUpperCase();
  if (stf === 'PENDING') list = list.filter(o => o.status !== 'COMPLETED');
  else if (stf === 'OVERDUE') list = list.filter(o => o.isOverdue);
  else if (stf === 'NOT_SENT') list = list.filter(o => o.status === 'NOT_SENT');
  else if (stf === 'AT_VENDOR') list = list.filter(o => o.status === 'AT_VENDOR');
  else if (stf === 'PARTIAL') list = list.filter(o => o.status === 'PARTIAL');
  else if (stf === 'COMPLETED') list = list.filter(o => o.status === 'COMPLETED');

  const tokens = cleanStr(designQuery).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 12);
  if (tokens.length > 0) {
    list = list.filter(o => {
      const hay = [
        o.designNo,
        o.buyerName,
        o.merchandiser,
        ...o.vendors.flatMap(v => [v.vendorName, ...(v.pos || [])])
      ].join(' ').toLowerCase();
      return tokens.some(tok => hay.includes(tok));
    });
  }

  const sorted = [...list];
  switch (sortBy) {
    case 'pending_desc':
      sorted.sort((a, b) => b.balQty - a.balQty || b.vendorCount - a.vendorCount);
      break;
    case 'latest_po':
      sorted.sort((a, b) => (b.latestPoDate || '').localeCompare(a.latestPoDate || '') || b.vendorCount - a.vendorCount);
      break;
    case 'oldest_po':
      sorted.sort((a, b) => (a.earliestPoDate || '9999').localeCompare(b.earliestPoDate || '9999') || b.balQty - a.balQty);
      break;
    case 'ord_desc':
      sorted.sort((a, b) => b.ordQty - a.ordQty || b.vendorCount - a.vendorCount);
      break;
    case 'design_asc':
      sorted.sort((a, b) => a.designNo.localeCompare(b.designNo));
      break;
    case 'split_desc':
    default:
      sorted.sort((a, b) => b.vendorCount - a.vendorCount || b.balQty - a.balQty || (b.latestPoDate || '').localeCompare(a.latestPoDate || ''));
      break;
  }

  const safeLimit = limit === 'all' ? sorted.length : Math.min(Math.max(1, parseInt(limit, 10) || 400), 5000);
  const filteredTotalQty = round2(sorted.reduce((s, o) => s + o.ordQty, 0));
  const filteredPendingQty = round2(sorted.reduce((s, o) => s + o.balQty, 0));

  return {
    mode: summary.mode,
    unit: summary.unit,
    queryTimeMs: summary.queryTimeMs,
    kpis: summary.kpis,
    splitDistribution: summary.splitDistribution,
    filterOptions: summary.filterOptions,
    vendorStats: summary.vendorStats,
    merchandiserStats: summary.merchandiserStats,
    totalMatched: sorted.length,
    filteredTotalQty,
    filteredPendingQty,
    orders: sorted.slice(0, safeLimit)
  };
}

/**
 * Full Order Split Drill-Down for a DesignNo across BOTH Yarn Dyeing and Cloth Dyeing tables
 */
async function getDyeingOrderDetail(designNo) {
  const dn = cleanStr(designNo);
  if (!dn) return null;

  const [
    yarnOrders,
    yarnDeliveries,
    yarnReceived,
    yarnReturns,
    yarnBills,
    clothOrders,
    clothDeliveries,
    clothInwards,
    clothBills,
    labReports,
    buyerRows
  ] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT OrdNo, CONVERT(varchar(10), podt, 120) AS poDate, CONVERT(varchar(10), acdt, 120) AS targetDate,
             LTRIM(RTRIM(ISNULL(pnam,''))) AS vendorName, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(col,''))) AS color, LTRIM(RTRIM(ISNULL(Unit,''))) AS unit,
             ISNULL(WrpOrdQty,0) AS wrpOrdQty, ISNULL(WftOrdQty,0) AS wftOrdQty,
             ISNULL(TotQty,0) AS totQty, ISNULL(Tole,0) AS tole, ISNULL(Rate,0) AS rate,
             ISNULL(Amt,0) AS amt, LTRIM(RTRIM(ISNULL(Merchandiser,''))) AS merchandiser,
             LTRIM(RTRIM(ISNULL(Remark,''))) AS remark, LTRIM(RTRIM(ISNULL(UserName,''))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order
      WHERE LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY pnam, OrdNo, ycnt, col
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT Dcno, CONVERT(varchar(10), Dcdt, 120) AS dcDate, LTRIM(RTRIM(ISNULL(OrdNo,''))) AS poNo,
             LTRIM(RTRIM(ISNULL(name,''))) AS vendorName, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(Color,''))) AS color, LTRIM(RTRIM(ISNULL(our_Lotno,''))) AS lotNo,
             ISNULL(qty,0) AS qty, ISNULL(bag,0) AS bags, LTRIM(RTRIM(ISNULL(rem,''))) AS remark
      FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
      WHERE Delivery_Type = 'Dyeing' AND LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY Dcdt DESC, Dcno DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT Dcno, CONVERT(varchar(10), Dcdt, 120) AS dcDate, LTRIM(RTRIM(ISNULL(OrdNo,''))) AS poNo,
             LTRIM(RTRIM(ISNULL(Pty_Dcno,''))) AS partyDcNo, LTRIM(RTRIM(ISNULL(name,''))) AS vendorName,
             LTRIM(RTRIM(ISNULL(Ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(Color,''))) AS color,
             ISNULL(OrdQty,0) AS greyTakenKg, ISNULL(qty,0) AS dyedRcvKg,
             ISNULL(ShortQty,0) AS shortKg, ISNULL(ShortPer,0) AS shortPer,
             LTRIM(RTRIM(ISNULL(PtyLotno,''))) AS lotNo
      FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
      WHERE Received_Type = 'Dyeing' AND LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY Dcdt DESC, Dcno DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT refno, CONVERT(varchar(10), inw_dat, 120) AS dcDate, LTRIM(RTRIM(ISNULL(Pono,''))) AS poNo,
             LTRIM(RTRIM(ISNULL(ynam,''))) AS vendorName, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount,
             ISNULL(Qty,0) AS qty, LTRIM(RTRIM(ISNULL(our_Lotno,''))) AS lotNo
      FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
      WHERE rec_Type = 'Dyeing' AND LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY inw_dat DESC, refno DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT BillNo, CONVERT(varchar(10), BillDt, 120) AS billDate, LTRIM(RTRIM(ISNULL(OrdNo,''))) AS poNo,
             LTRIM(RTRIM(ISNULL(pnam,''))) AS vendorName, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount,
             LTRIM(RTRIM(ISNULL(Color,''))) AS color, ISNULL(tqty,0) AS qty, ISNULL(rate,0) AS rate,
             ISNULL(Amt,0) AS amt, ISNULL(NettAmt,0) AS nettAmt, LTRIM(RTRIM(ISNULL(Very_by,''))) AS verifyBy
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Bill
      WHERE LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY BillDt DESC, BillNo DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT pono AS poNo, CONVERT(varchar(10), podt, 120) AS poDate, LTRIM(RTRIM(ISNULL(DespDate,''))) AS despDate,
             LTRIM(RTRIM(ISNULL(pnam,''))) AS vendorName, LTRIM(RTRIM(ISNULL(OrdTyp,''))) AS procType,
             LTRIM(RTRIM(ISNULL(remark4,''))) AS stageName, LTRIM(RTRIM(ISNULL(Color,''))) AS color,
             LTRIM(RTRIM(ISNULL(Fabric,''))) AS fabric, ISNULL(ord_qty,0) AS ordMtr,
             ISNULL(Rate,0) AS rate, ISNULL(Amt,0) AS amt, ISNULL(Gsm,0) AS gsm,
             LTRIM(RTRIM(ISNULL(ReqName,''))) AS reqName, LTRIM(RTRIM(ISNULL(remark1,''))) AS remark,
             LTRIM(RTRIM(ISNULL(UserName,''))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
      WHERE LTRIM(RTRIM(ISNULL(Designno,''))) = @dn
      ORDER BY pnam, podt DESC, pono
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT Dcno, CONVERT(varchar(10), Dcdt, 120) AS dcDate, LTRIM(RTRIM(ISNULL(V_Order,''))) AS poNo,
             LTRIM(RTRIM(ISNULL(Vendor_Name,''))) AS vendorName, LTRIM(RTRIM(ISNULL(Process_type,''))) AS procType,
             COUNT(*) AS pcs, ROUND(SUM(ISNULL(Mtr,0)),2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn AND ISNULL(LTRIM(RTRIM(V_Order)),'') <> ''
      GROUP BY Dcno, CONVERT(varchar(10), Dcdt, 120), LTRIM(RTRIM(ISNULL(V_Order,''))),
               LTRIM(RTRIM(ISNULL(Vendor_Name,''))), LTRIM(RTRIM(ISNULL(Process_type,'')))
      ORDER BY dcDate DESC, Dcno DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT refno, CONVERT(varchar(10), Inwdt, 120) AS inwDate, LTRIM(RTRIM(ISNULL(Inw_type,''))) AS inwType,
             LTRIM(RTRIM(ISNULL(V_order,''))) AS poNo, LTRIM(RTRIM(ISNULL(yname,''))) AS vendorName,
             LTRIM(RTRIM(ISNULL(DCNo,''))) AS partyDcNo, LTRIM(RTRIM(ISNULL(Lotno,''))) AS lotNo,
             ISNULL(Pcno,0) AS pcs, ROUND(ISNULL(TMtr,0),2) AS mtr
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw
      WHERE LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY Inwdt DESC, refno DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT BillNo, CONVERT(varchar(10), BillDt, 120) AS billDate, LTRIM(RTRIM(ISNULL(OrdNo,''))) AS poNo,
             LTRIM(RTRIM(ISNULL(pnam,''))) AS vendorName, LTRIM(RTRIM(ISNULL(Process_type,''))) AS procType,
             ISNULL(BillMtr,0) AS billMtr, ISNULL(RcvdMtr,0) AS rcvdMtr, ISNULL(rate,0) AS rate,
             ISNULL(Amt,0) AS amt, ISNULL(NettAmt,0) AS nettAmt, LTRIM(RTRIM(ISNULL(Very_by,''))) AS verifyBy
      FROM Dinesh_Weaving_ERP.dbo.Washing_Bill
      WHERE LTRIM(RTRIM(ISNULL(DesignNo,''))) = @dn
      ORDER BY BillDt DESC, BillNo DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT TOP 100 Year_refno, CONVERT(varchar(10), RDate, 120) AS rDate, LTRIM(RTRIM(ISNULL(Mill,''))) AS mill,
             LTRIM(RTRIM(ISNULL(Count,''))) AS count, LTRIM(RTRIM(ISNULL(Colour,''))) AS color,
             LTRIM(RTRIM(ISNULL(Finish_Stage,''))) AS finishStage, LTRIM(RTRIM(ISNULL(Sample,''))) AS sample,
             LTRIM(RTRIM(ISNULL(Rubbing,''))) AS rubbing, LTRIM(RTRIM(ISNULL(Washing,''))) AS washing,
             LTRIM(RTRIM(ISNULL(Staining,''))) AS staining, LTRIM(RTRIM(ISNULL(Strength,''))) AS strength
      FROM Dinesh_Weaving_ERP.dbo.Lab_Report_dye
      WHERE LTRIM(RTRIM(ISNULL(Designno,''))) = @dn
         OR LTRIM(RTRIM(ISNULL(Designno,''))) = RIGHT(@dn, CHARINDEX('-', REVERSE(@dn) + '-') - 1)
      ORDER BY RDate DESC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT TOP 1 LTRIM(RTRIM(ISNULL(pnam,''))) AS buyerName, LTRIM(RTRIM(ISNULL(Merchandiser,''))) AS merchandiser,
             LTRIM(RTRIM(ISNULL(Order_by,''))) AS orderTakenBy, LTRIM(RTRIM(ISNULL(Fabric_type,''))) AS fabricType,
             LTRIM(RTRIM(ISNULL(ord_type,''))) AS orderType, LTRIM(RTRIM(ISNULL(Qlty,''))) AS quality,
             ISNULL(Order_Mtr,0) AS orderMtr, CONVERT(varchar(10), refdt, 120) AS buyerOrdDate,
             CONVERT(varchar(10), DelyDate, 120) AS buyerDueDate
      FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
      WHERE LTRIM(RTRIM(ISNULL(Designno,''))) = @dn
    `, { dn })
  ]);

  if (yarnOrders.length === 0 && clothOrders.length === 0) return null;

  return {
    designNo: dn,
    buyer: buyerRows[0] || null,
    yarn: {
      orders: yarnOrders,
      deliveries: yarnDeliveries,
      received: yarnReceived,
      returns: yarnReturns,
      bills: yarnBills
    },
    cloth: {
      orders: clothOrders,
      deliveries: clothDeliveries,
      inwards: clothInwards,
      bills: clothBills
    },
    labReports
  };
}

/**
 * Strict allow-list registry of Dyeing-related tables/views for read-only browsing
 */
const DYEING_TABLE_REGISTRY = {
  dyeing_order: {
    key: 'dyeing_order',
    name: 'dbo.Dyeing_Order',
    label: 'Yarn Dyeing Orders',
    category: 'Orders',
    dateCol: 'podt',
    orderSql: 'podt DESC, Refno DESC',
    searchCols: ['OrdNo', 'DesignNo', 'pnam', 'ycnt', 'col', 'Merchandiser', 'buyername'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(year_id,''))) AS YearId,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS OrdNo,
        CONVERT(varchar(10), podt, 120) AS PoDate,
        CONVERT(varchar(10), acdt, 120) AS TargetDate,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(pnam,''))) AS Vendor,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(col,''))) AS Color,
        ROUND(ISNULL(WrpOrdQty,0)+ISNULL(WftOrdQty,0),2) AS OrdKg,
        ROUND(ISNULL(TotQty,0),2) AS BaseKg,
        ISNULL(Tole,0) AS TolePct,
        ROUND(ISNULL(Rate,0),2) AS Rate,
        ROUND(ISNULL(Amt,0),2) AS Amt,
        LTRIM(RTRIM(ISNULL(Merchandiser,''))) AS Merchandiser,
        LTRIM(RTRIM(ISNULL(UserName,''))) AS UserName
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order`
  },
  cloth_dyeing_order: {
    key: 'cloth_dyeing_order',
    name: 'dbo.Cloth_DyeingOrder',
    label: 'Cloth Dyeing / Process Orders',
    category: 'Orders',
    dateCol: 'podt',
    orderSql: 'podt DESC, Refno DESC',
    searchCols: ['pono', 'Designno', 'pnam', 'OrdTyp', 'remark4', 'Color', 'ReqName', 'Fabric'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(year_id,''))) AS YearId,
        LTRIM(RTRIM(ISNULL(pono,''))) AS PoNo,
        CONVERT(varchar(10), podt, 120) AS PoDate,
        LTRIM(RTRIM(ISNULL(Designno,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(pnam,''))) AS Vendor,
        LTRIM(RTRIM(ISNULL(OrdTyp,''))) AS ProcessType,
        LTRIM(RTRIM(ISNULL(remark4,''))) AS Stage,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        ROUND(ISNULL(ord_qty,0),2) AS OrdMtr,
        ROUND(ISNULL(Rate,0),2) AS Rate,
        ROUND(ISNULL(Amt,0),2) AS Amt,
        LTRIM(RTRIM(ISNULL(ReqName,''))) AS Merchandiser,
        LTRIM(RTRIM(ISNULL(DespDate,''))) AS DespDate,
        LTRIM(RTRIM(ISNULL(UserName,''))) AS UserName
      FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder`
  },
  yarn_delivery_dye: {
    key: 'yarn_delivery_dye',
    name: 'dbo.Yarn_Delivery (Dyeing)',
    label: 'Grey Yarn Sent to Dyeing',
    category: 'Movement',
    baseWhere: "Delivery_Type = 'Dyeing'",
    dateCol: 'Dcdt',
    orderSql: 'Dcdt DESC, Dcno DESC',
    searchCols: ['OrdNo', 'DesignNo', 'name', 'ycnt', 'Color', 'our_Lotno', 'Dly_Dcno'],
    selectSql: `
      SELECT
        Dcno,
        CONVERT(varchar(10), Dcdt, 120) AS DcDate,
        LTRIM(RTRIM(ISNULL(Dly_Dcno,''))) AS DlyDcNo,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS OrdNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(name,''))) AS DyeingVendor,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        LTRIM(RTRIM(ISNULL(our_Lotno,''))) AS LotNo,
        ROUND(ISNULL(qty,0),2) AS QtyKg,
        ISNULL(bag,0) AS Bags,
        LTRIM(RTRIM(ISNULL(rem,''))) AS Remark
      FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery`
  },
  yarn_received_dye: {
    key: 'yarn_received_dye',
    name: 'dbo.Yarn_Received (Dyeing)',
    label: 'Dyed Yarn Received',
    category: 'Movement',
    baseWhere: "Received_Type = 'Dyeing'",
    dateCol: 'Dcdt',
    orderSql: 'Dcdt DESC, Dcno DESC',
    searchCols: ['OrdNo', 'DesignNo', 'name', 'Ycnt', 'Color', 'Pty_Dcno', 'PtyLotno'],
    selectSql: `
      SELECT
        Dcno,
        CONVERT(varchar(10), Dcdt, 120) AS DcDate,
        LTRIM(RTRIM(ISNULL(Pty_Dcno,''))) AS PartyDcNo,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS OrdNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(name,''))) AS DyeingVendor,
        LTRIM(RTRIM(ISNULL(Ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        ROUND(ISNULL(OrdQty,0),2) AS GreyTakenKg,
        ROUND(ISNULL(qty,0),2) AS DyedRcvKg,
        ROUND(ISNULL(ShortQty,0),2) AS ShortKg,
        ROUND(ISNULL(ShortPer,0),2) AS LossPct,
        LTRIM(RTRIM(ISNULL(PtyLotno,''))) AS PartyLot
      FROM Dinesh_Weaving_ERP.dbo.Yarn_Received`
  },
  yarn_return_dye: {
    key: 'yarn_return_dye',
    name: 'dbo.Yarn_InWard (Dyeing Return)',
    label: 'Grey Yarn Returned from Dyeing',
    category: 'Movement',
    baseWhere: "rec_Type = 'Dyeing'",
    dateCol: 'inw_dat',
    orderSql: 'inw_dat DESC, refno DESC',
    searchCols: ['Pono', 'DesignNo', 'ynam', 'ycnt', 'our_Lotno'],
    selectSql: `
      SELECT
        refno AS RefNo,
        CONVERT(varchar(10), inw_dat, 120) AS ReturnDate,
        LTRIM(RTRIM(ISNULL(Pono,''))) AS OrdNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(ynam,''))) AS DyeingVendor,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(our_Lotno,''))) AS LotNo,
        ROUND(ISNULL(Qty,0),2) AS ReturnKg
      FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard`
  },
  dyed_yarn_delivery: {
    key: 'dyed_yarn_delivery',
    name: 'dbo.DyedYarn_Delivery',
    label: 'Dyed Yarn Outward DCs',
    category: 'Dyed Yarn',
    dateCol: 'Dcdt',
    orderSql: 'Dcdt DESC, Dcno DESC',
    searchCols: ['Dly_Dcno', 'OrdNo', 'DesignNo', 'name', 'Delivery_Type', 'ycnt', 'Color', 'PtyLotno'],
    selectSql: `
      SELECT
        Dcno,
        CONVERT(varchar(10), Dcdt, 120) AS DcDate,
        LTRIM(RTRIM(ISNULL(Dly_Dcno,''))) AS DlyDcNo,
        LTRIM(RTRIM(ISNULL(Delivery_Type,''))) AS DeliveryType,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS OrdNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(name,''))) AS IssuedTo,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        LTRIM(RTRIM(ISNULL(PtyLotno,''))) AS LotNo,
        ROUND(ISNULL(qty,0),2) AS QtyKg,
        LTRIM(RTRIM(ISNULL(rem,''))) AS Remark
      FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Delivery`
  },
  dyed_yarn_packing: {
    key: 'dyed_yarn_packing',
    name: 'dbo.DyedYarn_Packing',
    label: 'Dyed Yarn Packing',
    category: 'Dyed Yarn',
    dateCol: 'Dcdt',
    orderSql: 'Dcdt DESC, Dcno DESC, DcSno ASC',
    searchCols: ['Dly_Dcno', 'ycnt', 'Color', 'our_Lotno', 'BagNo', 'UserID'],
    selectSql: `
      SELECT
        Dcno,
        CONVERT(varchar(10), Dcdt, 120) AS DcDate,
        LTRIM(RTRIM(ISNULL(Dly_Dcno,''))) AS DlyDcNo,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        LTRIM(RTRIM(ISNULL(our_Lotno,''))) AS LotNo,
        LTRIM(RTRIM(ISNULL(BagNo,''))) AS BagNo,
        ISNULL(Cones,0) AS Cones,
        ROUND(ISNULL(GrsWgt,0),2) AS GrsKg,
        ROUND(ISNULL(NetWgt,0),2) AS NetKg,
        LTRIM(RTRIM(ISNULL(UserID,''))) AS UserId
      FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Packing`
  },
  dyed_yarn_transfer: {
    key: 'dyed_yarn_transfer',
    name: 'dbo.DyedYarn_StockTransfer',
    label: 'Dyed Yarn Stock Transfers',
    category: 'Dyed Yarn',
    dateCol: 'Refdt',
    orderSql: 'Refdt DESC, Refno DESC, GdSno ASC',
    searchCols: ['DesignNo', 'ycnt', 'Color', 'Lotno', 'AType', 'Reason'],
    selectSql: `
      SELECT
        Refno,
        CONVERT(varchar(10), Refdt, 120) AS TransferDate,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(AType,''))) AS AdjustType,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        LTRIM(RTRIM(ISNULL(Lotno,''))) AS LotNo,
        ROUND(ISNULL(StkKgs,0),2) AS StockKg,
        ROUND(ISNULL(AdjKgs,0),2) AS AdjustKg,
        LTRIM(RTRIM(ISNULL(Reason,''))) AS Reason,
        LTRIM(RTRIM(ISNULL(UserID,''))) AS UserId
      FROM Dinesh_Weaving_ERP.dbo.DyedYarn_StockTransfer`
  },
  dyeing_bill: {
    key: 'dyeing_bill',
    name: 'dbo.Dyeing_Bill',
    label: 'Yarn Dyeing Bills',
    category: 'Bills',
    dateCol: 'BillDt',
    orderSql: 'BillDt DESC, Refno DESC',
    searchCols: ['BillNo', 'OrdNo', 'DesignNo', 'pnam', 'ycnt', 'Color', 'Pty_Dcno'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(BillNo,''))) AS BillNo,
        CONVERT(varchar(10), BillDt, 120) AS BillDate,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS OrdNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(pnam,''))) AS Vendor,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        LTRIM(RTRIM(ISNULL(Pty_Dcno,''))) AS PartyDcNo,
        ROUND(ISNULL(tqty,0),2) AS QtyKg,
        ROUND(ISNULL(rate,0),2) AS Rate,
        ROUND(ISNULL(Amt,0),2) AS Amt,
        ROUND(ISNULL(NettAmt,0),2) AS NettAmt,
        LTRIM(RTRIM(ISNULL(Very_by,''))) AS VerifyBy
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_Bill`
  },
  hank_dyed_bills: {
    key: 'hank_dyed_bills',
    name: 'dbo.HankYarn_DyedBills',
    label: 'Hank Yarn Dyeing Bills',
    category: 'Bills',
    dateCol: 'BillDt',
    orderSql: 'BillDt DESC, RefNo DESC',
    searchCols: ['BillNo', 'DesignNo', 'name', 'ycnt', 'Color', 'mill'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(BillNo,''))) AS BillNo,
        CONVERT(varchar(10), BillDt, 120) AS BillDate,
        LTRIM(RTRIM(ISNULL(name,''))) AS Vendor,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(mill,''))) AS Mill,
        LTRIM(RTRIM(ISNULL(Color,''))) AS Color,
        ISNULL(bag,0) AS Bags,
        ROUND(ISNULL(qty,0),2) AS Qty,
        ROUND(ISNULL(rate,0),2) AS Rate,
        ROUND(ISNULL(Amt,0),2) AS Amt,
        ROUND(ISNULL(NettAmt,0),2) AS NettAmt,
        LTRIM(RTRIM(ISNULL(Very_by,''))) AS VerifyBy
      FROM Dinesh_Weaving_ERP.dbo.HankYarn_DyedBills`
  },
  washing_bill: {
    key: 'washing_bill',
    name: 'dbo.Washing_Bill',
    label: 'Cloth Dyeing / Processing Bills',
    category: 'Bills',
    dateCol: 'BillDt',
    orderSql: 'BillDt DESC, Refno DESC',
    searchCols: ['BillNo', 'OrdNo', 'DesignNo', 'pnam', 'Process_type', 'PtyDcno'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(BillNo,''))) AS BillNo,
        CONVERT(varchar(10), BillDt, 120) AS BillDate,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS PoNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(pnam,''))) AS Vendor,
        LTRIM(RTRIM(ISNULL(Process_type,''))) AS ProcessType,
        ROUND(ISNULL(DlyMtr,0),2) AS DlyMtr,
        ROUND(ISNULL(BillMtr,0),2) AS BillMtr,
        ROUND(ISNULL(RcvdMtr,0),2) AS RcvdMtr,
        ROUND(ISNULL(rate,0),2) AS Rate,
        ROUND(ISNULL(Amt,0),2) AS Amt,
        ROUND(ISNULL(NettAmt,0),2) AS NettAmt,
        LTRIM(RTRIM(ISNULL(Very_by,''))) AS VerifyBy
      FROM Dinesh_Weaving_ERP.dbo.Washing_Bill`
  },
  lab_report_dye: {
    key: 'lab_report_dye',
    name: 'dbo.Lab_Report_dye',
    label: 'Dyeing Lab Reports',
    category: 'Quality',
    dateCol: 'RDate',
    orderSql: 'RDate DESC, Report_No DESC',
    searchCols: ['Year_refno', 'Designno', 'Mill', 'Count', 'Colour', 'Finish_Stage'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(Year_refno,''))) AS ReportRef,
        CONVERT(varchar(10), RDate, 120) AS ReportDate,
        LTRIM(RTRIM(ISNULL(Designno,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(Mill,''))) AS Mill,
        LTRIM(RTRIM(ISNULL(Count,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(Colour,''))) AS Color,
        LTRIM(RTRIM(ISNULL(Finish_Stage,''))) AS FinishStage,
        LTRIM(RTRIM(ISNULL(Sample,''))) AS Sample,
        LTRIM(RTRIM(ISNULL(Rubbing,''))) AS Rubbing,
        LTRIM(RTRIM(ISNULL(Washing,''))) AS Washing,
        LTRIM(RTRIM(ISNULL(Staining,''))) AS Staining,
        LTRIM(RTRIM(ISNULL(Strength,''))) AS Strength
      FROM Dinesh_Weaving_ERP.dbo.Lab_Report_dye`
  },
  dyeing_order_status_view: {
    key: 'dyeing_order_status_view',
    name: 'dbo.Dyeing_OrderStatus_GreyDelyRcvd',
    label: 'ERP View: Dyeing Order Status',
    category: 'ERP Views',
    isView: true,
    maxPreview: 200,
    dateCol: 'podt',
    orderSql: 'podt DESC, OrdNo DESC',
    searchCols: ['OrdNo', 'DesignNo', 'pnam', 'ycnt', 'col'],
    selectSql: `
      SELECT
        LTRIM(RTRIM(ISNULL(Stype,''))) AS Stype,
        LTRIM(RTRIM(ISNULL(OrdNo,''))) AS OrdNo,
        CONVERT(varchar(10), podt, 120) AS PoDate,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(pnam,''))) AS Vendor,
        LTRIM(RTRIM(ISNULL(ycnt,''))) AS YarnCount,
        LTRIM(RTRIM(ISNULL(col,''))) AS Color,
        ROUND(ISNULL(OrdKgs,0),2) AS OrdKg,
        ROUND(ISNULL(DelyKgs,0),2) AS DelyKg,
        ROUND(ISNULL(TaknKgs,0),2) AS TakenKg,
        ROUND(ISNULL(RetnKgs,0),2) AS ReturnKg,
        ROUND(ISNULL(RcvdKgs,0),2) AS RcvdKg,
        ROUND(ISNULL(OrdBalKgs,0),2) AS OrdBalKg
      FROM Dinesh_Weaving_ERP.dbo.Dyeing_OrderStatus_GreyDelyRcvd`
  },
  unchk_dy_view: {
    key: 'unchk_dy_view',
    name: 'dbo.Unchk_Dy',
    label: 'ERP View: Unchecked Dyed Fabric',
    category: 'ERP Views',
    isView: true,
    maxPreview: 200,
    dateCol: 'Inwdt',
    orderSql: 'Inwdt DESC',
    searchCols: ['DesignNo', 'Lotno', 'Fabric_Name', 'Dcolor', 'Fabric_Type'],
    selectSql: `
      SELECT
        CONVERT(varchar(10), Inwdt, 120) AS InwDate,
        LTRIM(RTRIM(ISNULL(Lotno,''))) AS LotNo,
        LTRIM(RTRIM(ISNULL(DesignNo,''))) AS DesignNo,
        LTRIM(RTRIM(ISNULL(Fabric_Name,''))) AS FabricName,
        LTRIM(RTRIM(ISNULL(Dcolor,''))) AS Color,
        LTRIM(RTRIM(ISNULL(Fabric_Type,''))) AS FabricType,
        ROUND(ISNULL(TMtr,0),2) AS InwMtr,
        ROUND(ISNULL(Chkmtr,0),2) AS ChkMtr,
        ROUND(ISNULL(OKmtr,0),2) AS OkMtr,
        ROUND(ISNULL(Rtn_mtr,0),2) AS RtnMtr,
        ROUND(ISNULL(Rpro_mtr,0),2) AS ReproMtr,
        ROUND(ISNULL(ShEx,0),2) AS ShortExcess
      FROM Dinesh_Weaving_ERP.dbo.Unchk_Dy`
  }
};

/**
 * Live inventory of ALL dyeing-related tables & views found in Dinesh_Weaving_ERP
 */
async function getDyeingTableInventory() {
  const rows = await executeReadOnlyQuery(`
    SELECT
      t.TABLE_SCHEMA AS schemaName,
      t.TABLE_NAME AS tableName,
      t.TABLE_TYPE AS tableType,
      ISNULL(p.row_cnt, 0) AS RowCnt
    FROM Dinesh_Weaving_ERP.INFORMATION_SCHEMA.TABLES t
    LEFT JOIN (
      SELECT o.name, s.name AS sch, SUM(p.rows) AS row_cnt
      FROM Dinesh_Weaving_ERP.sys.objects o
      JOIN Dinesh_Weaving_ERP.sys.schemas s ON o.schema_id = s.schema_id
      JOIN Dinesh_Weaving_ERP.sys.partitions p ON o.object_id = p.object_id
      WHERE p.index_id IN (0, 1)
      GROUP BY o.name, s.name
    ) p ON p.name = t.TABLE_NAME AND p.sch = t.TABLE_SCHEMA
    WHERE t.TABLE_NAME LIKE '%Dye%'
       OR t.TABLE_NAME LIKE '%Dyed%'
       OR t.TABLE_NAME LIKE '%dye%'
       OR t.TABLE_NAME LIKE '%Unchk_Dy%'
       OR t.TABLE_NAME LIKE '%Washing_Bill%'
       OR t.TABLE_NAME LIKE '%Process_Order_Status%'
       OR t.TABLE_NAME LIKE '%Process_Status%'
       OR t.TABLE_NAME LIKE '%DesignNo_YnReq_Dyed%'
       OR t.TABLE_NAME LIKE '%DesignReg_Dyed%'
    ORDER BY t.TABLE_TYPE, t.TABLE_NAME
  `);

  const registryByName = {};
  for (const cfg of Object.values(DYEING_TABLE_REGISTRY)) {
    const clean = cfg.name.replace(/^dbo\./i, '').replace(/\s*\(.*\)$/, '').toLowerCase();
    registryByName[clean] = cfg.key;
  }

  const browseable = Object.values(DYEING_TABLE_REGISTRY).map(c => ({
    key: c.key,
    name: c.name,
    label: c.label,
    category: c.category,
    isView: Boolean(c.isView)
  }));

  return {
    browseable,
    discovered: rows.map(r => ({
      schemaName: r.schemaName,
      tableName: r.tableName,
      tableType: r.tableType,
      rowCount: Number(r.RowCnt) || 0,
      browseKey: registryByName[String(r.tableName).toLowerCase()] || null
    }))
  };
}

/**
 * Strictly allow-listed read-only table browser with search, date filters & pagination
 */
async function getDyeingTableRows({
  tableKey = 'dyeing_order',
  search = '',
  fromDate = '',
  toDate = '',
  page = 1,
  limit = 100
} = {}) {
  const t0 = Date.now();
  const cfg = DYEING_TABLE_REGISTRY[cleanStr(tableKey)];
  if (!cfg) {
    throw new Error(`Invalid or unsupported table key: ${tableKey}`);
  }

  const maxLim = cfg.maxPreview || 500;
  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), maxLim);
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const offset = (safePage - 1) * safeLimit;

  const conds = ['1=1'];
  const params = {};
  if (cfg.baseWhere) conds.push(cfg.baseWhere);

  if (cfg.dateCol && fromDate) {
    params.tFrom = fromDate;
    conds.push(`${cfg.dateCol} >= @tFrom`);
  }
  if (cfg.dateCol && toDate) {
    params.tTo = `${toDate} 23:59:59`;
    conds.push(`${cfg.dateCol} <= @tTo`);
  }

  const tokens = cleanStr(search).split(/[\s,;]+/).filter(Boolean).slice(0, 10);
  if (tokens.length > 0 && cfg.searchCols && cfg.searchCols.length > 0) {
    const orParts = tokens.map((tok, i) => {
      const k = `tq${i}`;
      params[k] = `%${tok}%`;
      return `(${cfg.searchCols.map(c => `ISNULL(CAST(${c} AS NVARCHAR(250)), '') LIKE @${k}`).join(' OR ')})`;
    });
    conds.push(`(${orParts.join(' OR ')})`);
  }

  const whereSql = conds.join(' AND ');
  const fromMatch = cfg.selectSql.match(/FROM\s+(Dinesh_Weaving_ERP\.dbo\.[A-Za-z0-9_]+)/i);
  const fullTableName = fromMatch ? fromMatch[1] : null;
  if (!fullTableName) {
    throw new Error('Table registry configuration error.');
  }

  let totalMatched = 0;
  let rows = [];

  if (cfg.isView) {
    // Keep SQL Server views super responsive by limiting preview fetch
    rows = await executeReadOnlyQuery(`
      ${cfg.selectSql.replace(/^\s*SELECT/i, `SELECT TOP ${safeLimit}`)}
      WHERE ${whereSql}
      ORDER BY ${cfg.orderSql}
    `, params);
    totalMatched = rows.length;
  } else {
    const [countRes, dataRes] = await Promise.all([
      executeReadOnlyQuery(`SELECT COUNT(*) AS cnt FROM ${fullTableName} WHERE ${whereSql}`, params),
      executeReadOnlyQuery(`
        ${cfg.selectSql}
        WHERE ${whereSql}
        ORDER BY ${cfg.orderSql}
        OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY
      `, { ...params, off: offset, lim: safeLimit })
    ]);
    totalMatched = Number((countRes[0] && countRes[0].cnt) || 0);
    rows = dataRes;
  }

  const totalPages = cfg.isView ? 1 : Math.max(1, Math.ceil(totalMatched / safeLimit));
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  return {
    tableKey: cfg.key,
    tableName: cfg.name,
    label: cfg.label,
    category: cfg.category,
    isView: Boolean(cfg.isView),
    queryTimeMs: Date.now() - t0,
    page: Math.min(safePage, totalPages),
    limit: safeLimit,
    totalPages,
    totalMatched,
    columns,
    rows
  };
}

/**
 * Dyeing Speed / Turnaround Leaderboard (Strict Read-Only)
 * Measures exact days from first dyeing delivery DC -> first & latest inward receipt,
 * grouped by Team (BuyOrd_Posting.Order_by) & Merchandiser across 2-2-2 month buckets
 * covering any 6-month window (default: last 6 full months, e.g. Jul-Dec 2026).
 */
function buildTwoMonthBuckets(windowKey = 'last6full') {
  const mk = (year, monthIdx0, label) => {
    const pad = (n) => String(n).padStart(2, '0');
    const sDate = new Date(Date.UTC(year, monthIdx0, 1));
    const eDate = new Date(Date.UTC(year, monthIdx0 + 2, 0));
    const from = `${sDate.getUTCFullYear()}-${pad(sDate.getUTCMonth() + 1)}-01`;
    const to = `${eDate.getUTCFullYear()}-${pad(eDate.getUTCMonth() + 1)}-${pad(eDate.getUTCDate())}`;
    return { key: `${from}_${to}`, label, from, to };
  };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const labelFor = (y, m0) => {
    const d1 = new Date(Date.UTC(y, m0, 1));
    const d2 = new Date(Date.UTC(y, m0 + 1, 1));
    const y1 = d1.getUTCFullYear();
    const y2 = d2.getUTCFullYear();
    return y1 === y2
      ? `${MONTHS[d1.getUTCMonth()]}–${MONTHS[d2.getUTCMonth()]} ${y2}`
      : `${MONTHS[d1.getUTCMonth()]} '${String(y1).slice(2)}–${MONTHS[d2.getUTCMonth()]} '${String(y2).slice(2)}`;
  };

  const now = new Date();
  let endYear = now.getFullYear();
  let endMonth0 = now.getMonth(); // 0-indexed current month
  if (windowKey === 'last6full') {
    endMonth0 -= 1; // end at previous full month (e.g. Dec 2026 when today is Jan 2027)
  } else if (windowKey === 'prev6full') {
    endMonth0 -= 7; // 6 months before last6full (e.g. Jan-Jun 2026)
  }
  const endDt = new Date(Date.UTC(endYear, endMonth0, 1));
  const ey = endDt.getUTCFullYear();
  const em = endDt.getUTCMonth();

  // 3 consecutive 2-month buckets ending at (ey, em)
  return [
    mk(ey, em - 5, labelFor(ey, em - 5)),
    mk(ey, em - 3, labelFor(ey, em - 3)),
    mk(ey, em - 1, labelFor(ey, em - 1))
  ];
}

function medianOf(nums) {
  if (!nums || nums.length === 0) return null;
  const s = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : round2((s[mid - 1] + s[mid]) / 2);
}

const CORE_TEAMS = ['RANJITH', 'RAGU', 'MANOJ', 'JASWANTH'];

function normalizeCoreTeam(raw) {
  const s = cleanStr(raw).toUpperCase();
  if (s === 'RANJIT' || s === 'RANJITH') return 'RANJITH';
  if (s === 'RAGU') return 'RAGU';
  if (s === 'MANOJ') return 'MANOJ';
  if (s === 'JASWANTH' || s === 'JASWATH') return 'JASWANTH';
  return '';
}

async function fetchDyeingTurnaroundDataset(forceRefresh = false) {
  const result = await fetchWithDedupe('dyeing:turnaround:v3', SHARED_FRESH_MS, SHARED_STALE_MS, async () => {
    const t0 = Date.now();
    const [yarnDel, yarnRcv, clothDel, clothRcv, buyerMetaMap] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Dly_Dcno, ''))) AS outDc,
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          CONVERT(varchar(10), MIN(Dcdt), 120) AS outDt,
          SUM(ISNULL(qty, 0)) AS sentQty,
          MAX(LTRIM(RTRIM(ISNULL(VechNo, '')))) AS vehNo,
          MAX(LTRIM(RTRIM(ISNULL(rem, '')))) AS rem,
          MAX(LTRIM(RTRIM(ISNULL(name, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE Delivery_Type = 'Dyeing'
          AND Dcdt >= '2025-07-01'
          AND NULLIF(LTRIM(RTRIM(ISNULL(OrdNo, ''))), '') IS NOT NULL
          AND NULLIF(LTRIM(RTRIM(ISNULL(DesignNo, ''))), '') IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(Dly_Dcno, ''))), LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Dly_Dcno, ''))) AS outDc,
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS poNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          CONVERT(varchar(10), Dcdt, 120) AS inwDt,
          SUM(ISNULL(qty, 0)) AS rcvQty,
          COUNT(DISTINCT Dcno) AS rcvDcs,
          MAX(LTRIM(RTRIM(ISNULL(name, '')))) AS vendorName
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
        WHERE Received_Type = 'Dyeing'
          AND Dcdt >= '2025-10-01'
          AND NULLIF(LTRIM(RTRIM(ISNULL(OrdNo, ''))), '') IS NOT NULL
          AND NULLIF(LTRIM(RTRIM(ISNULL(DesignNo, ''))), '') IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(Dly_Dcno, ''))), LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), Dcdt
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS outDc,
          LTRIM(RTRIM(ISNULL(V_Order, ''))) AS poNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          CONVERT(varchar(10), MIN(Dcdt), 120) AS outDt,
          SUM(ISNULL(Mtr, 0)) AS sentQty,
          MAX(LTRIM(RTRIM(ISNULL(Vehicle_No, '')))) AS vehNo,
          MAX(LTRIM(RTRIM(ISNULL(Driver_name, '')))) AS drvName,
          MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS rem,
          MAX(LTRIM(RTRIM(ISNULL(Vendor_Name, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh,
          MAX(LTRIM(RTRIM(ISNULL(Process_type, '')))) AS processType
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE Dc_type = 'Process Delivery'
          AND Dcdt >= '2025-07-01'
          AND NULLIF(LTRIM(RTRIM(ISNULL(V_Order, ''))), '') IS NOT NULL
          AND NULLIF(LTRIM(RTRIM(ISNULL(DesignNo, ''))), '') IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), LTRIM(RTRIM(ISNULL(V_Order, ''))), LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Dlyno, ''))) AS outDc,
          LTRIM(RTRIM(ISNULL(V_order, ''))) AS poNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          CONVERT(varchar(10), Inwdt, 120) AS inwDt,
          SUM(ISNULL(TMtr, 0)) AS rcvQty,
          COUNT(DISTINCT refno) AS rcvDcs,
          MAX(LTRIM(RTRIM(ISNULL(yname, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(remarks, '')))) AS rem
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Pur_Inw
        WHERE Inw_type = 'Process Inward'
          AND Inwdt >= '2025-10-01'
          AND NULLIF(LTRIM(RTRIM(ISNULL(V_order, ''))), '') IS NOT NULL
          AND NULLIF(LTRIM(RTRIM(ISNULL(DesignNo, ''))), '') IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(Dlyno, ''))), LTRIM(RTRIM(ISNULL(V_order, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), Inwdt
      `),
      fetchBuyerMetaAll(false)
    ]);

    // Build dynamic Merchandiser -> Core Team map strictly from orders taken under the 4 team leads
    const merchTeamCounts = new Map();
    for (const meta of buyerMetaMap.values()) {
      const m = cleanStr(meta.merchandiser).toUpperCase();
      const t = normalizeCoreTeam(meta.orderTakenBy);
      if (!m || !t) continue;
      if (!merchTeamCounts.has(m)) merchTeamCounts.set(m, new Map());
      const tm = merchTeamCounts.get(m);
      tm.set(t, (tm.get(t) || 0) + 1);
    }
    const merchToTeam = new Map();
    for (const [m, tm] of merchTeamCounts.entries()) {
      let best = '';
      let bestCnt = -1;
      for (const [t, c] of tm.entries()) {
        if (c > bestCnt) { best = t; bestCnt = c; }
      }
      if (best) merchToTeam.set(m, best);
    }

    const isInvalidYarnOut = (d) => {
      const veh = cleanStr(d.vehNo);
      if (!veh || veh === '-') return true;
      if (/MILL TO MILL|MILL TO BUYER|USED THIS ORDER|DEL DATE/i.test(cleanStr(d.rem))) return true;
      return false;
    };
    const isInvalidClothOut = (d) => {
      const veh = cleanStr(d.vehNo);
      if (!veh || veh === '-') return true;
      if (/MILL TO MILL|MILL TO BUYER/i.test(`${cleanStr(d.drvName)} ${cleanStr(d.rem)}`)) return true;
      return false;
    };

    const buildOutwardNextInward = (delRows, rcvRows, stream) => {
      const delByDc = new Map();
      const delByPo = new Map();
      for (const d of delRows) {
        if (stream === 'yarn' ? isInvalidYarnOut(d) : isInvalidClothOut(d)) continue;
        const outDc = cleanStr(d.outDc).toUpperCase();
        const poKey = cleanStr(d.poNo).toUpperCase();
        const dsKey = cleanStr(d.designNo).toUpperCase();
        if (!poKey || !dsKey || !d.outDt) continue;
        if (outDc && outDc !== '-') delByDc.set(`${outDc}|${poKey}|${dsKey}`, d);
        const pk = `${poKey}|${dsKey}`;
        if (!delByPo.has(pk)) delByPo.set(pk, []);
        delByPo.get(pk).push(d);
      }
      for (const list of delByPo.values()) list.sort((a, b) => a.outDt.localeCompare(b.outDt));

      // Aggregate matched inwards per Outward DC so partial lots don't double-count an outward DC
      const agg = new Map();
      for (const r of rcvRows) {
        const poNo = cleanStr(r.poNo);
        const designNo = cleanStr(r.designNo);
        if (!poNo || !designNo || designNo === '-' || designNo === '0' || !r.inwDt) continue;
        if (stream === 'cloth' && /MILL TO MILL|MILL TO BUYER/i.test(cleanStr(r.rem))) continue;

        const rDc = cleanStr(r.outDc).toUpperCase();
        const poKey = poNo.toUpperCase();
        const dsKey = designNo.toUpperCase();
        let d = (rDc && rDc !== '-') ? delByDc.get(`${rDc}|${poKey}|${dsKey}`) : null;
        let matchVia = 'dc';
        if (!d && stream === 'cloth') {
          // Fallback for inward entries missing DC reference: pair with latest real outward strictly before inward date
          const list = delByPo.get(`${poKey}|${dsKey}`);
          if (list) {
            for (let i = list.length - 1; i >= 0; i--) {
              if (list[i].outDt < r.inwDt) { d = list[i]; matchVia = 'next'; break; }
            }
          }
        }
        if (!d || !d.outDt) continue;
        const diffDays = daysBetween(d.outDt, r.inwDt);
        // Strictly next inward after outward (days >= 1; excludes same-day / backdated entries)
        if (diffDays === null || diffDays < 1 || diffDays > 365) continue;

        const aggKey = `${cleanStr(d.outDc).toUpperCase() || d.outDt}|${poKey}|${dsKey}`;
        if (!agg.has(aggKey)) {
          agg.set(aggKey, {
            d,
            poNo,
            designNo,
            outDc: cleanStr(d.outDc) || '-',
            matchVia,
            firstInwDt: r.inwDt,
            lastInwDt: r.inwDt,
            rcvQty: 0,
            rcvDcs: 0,
            vendorName: cleanStr(r.vendorName || d.vendorName) || '-'
          });
        }
        const g = agg.get(aggKey);
        if (r.inwDt < g.firstInwDt) g.firstInwDt = r.inwDt;
        if (r.inwDt > g.lastInwDt) g.lastInwDt = r.inwDt;
        g.rcvQty = round2(g.rcvQty + (Number(r.rcvQty) || 0));
        g.rcvDcs += Number(r.rcvDcs) || 0;
        if (g.matchVia !== 'dc' && matchVia === 'dc') g.matchVia = 'dc';
      }

      const out = [];
      for (const g of agg.values()) {
        const meta = buyerMetaMap.get(g.designNo.toUpperCase()) || {};
        const merchandiser = cleanStr(meta.merchandiser).toUpperCase() || 'UNASSIGNED';
        const directTeam = normalizeCoreTeam(meta.orderTakenBy);
        const team = directTeam || merchToTeam.get(merchandiser) || '';
        if (!team) continue; // Strictly ONLY the 4 teams: RANJITH, RAGU, MANOJ, JASWANTH

        const pTypeRaw = stream === 'yarn' ? 'Yarn Dyeing' : (cleanStr(g.d.processType) || 'Cloth Processing');
        const kind = stream === 'yarn' ? 'yarn' : (/DYE/i.test(pTypeRaw) ? 'cloth' : 'finish');
        const firstDays = daysBetween(g.d.outDt, g.firstInwDt);
        const fullDays = daysBetween(g.d.outDt, g.lastInwDt);
        const orgSh = cleanStr(g.d.orgSh).toUpperCase() || (g.designNo.toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL');

        out.push({
          kind, // 'yarn' | 'cloth' (true cloth dyeing) | 'finish' (washing/finishing/singeing)
          poNo: g.poNo,
          outDc: g.outDc,
          matchVia: g.matchVia,
          designNo: g.designNo,
          orgSh,
          team,
          merchandiser,
          buyerName: cleanStr(meta.buyerName) || '-',
          vendorName: g.vendorName,
          processType: pTypeRaw,
          firstSentDt: g.d.outDt,
          firstInwDt: g.firstInwDt,
          lastInwDt: g.lastInwDt,
          firstDays,
          fullDays: (fullDays !== null && fullDays >= firstDays) ? fullDays : firstDays,
          sentQty: round2(g.d.sentQty),
          rcvQty: round2(g.rcvQty),
          rcvDcs: g.rcvDcs,
          unit: stream === 'yarn' ? 'kg' : 'm'
        });
      }
      return out;
    };

    const records = [
      ...buildOutwardNextInward(yarnDel, yarnRcv, 'yarn'),
      ...buildOutwardNextInward(clothDel, clothRcv, 'cloth')
    ];

    const merchs = Array.from(new Set(records.map(r => r.merchandiser))).sort();

    return {
      records,
      teams: CORE_TEAMS,
      merchs,
      sqlTimeMs: Date.now() - t0
    };
  }, forceRefresh);
  return result.data;
}

function summarizeBucket(list, daysField, fastThreshold) {
  if (!list || list.length === 0) {
    return { count: 0, avgDays: null, medianDays: null, fastPct: 0, fastCount: 0, minDays: null, maxDays: null };
  }
  let sum = 0;
  let fastCnt = 0;
  let minD = Infinity;
  let maxD = -Infinity;
  const vals = [];
  for (let i = 0; i < list.length; i++) {
    const v = Number(list[i][daysField]) || 0;
    sum += v;
    vals.push(v);
    if (v <= fastThreshold) fastCnt++;
    if (v < minD) minD = v;
    if (v > maxD) maxD = v;
  }
  return {
    count: list.length,
    avgDays: round2(sum / list.length),
    medianDays: medianOf(vals),
    fastCount: fastCnt,
    fastPct: round2((fastCnt / list.length) * 100),
    minDays: minD,
    maxDays: maxD
  };
}

function buildLeaderboard(records, groupKeyFn, extraMetaFn, buckets, daysField, fastThreshold, minOrders) {
  const groups = new Map();
  for (const r of records) {
    const bIdx = buckets.findIndex(b => r.firstInwDt >= b.from && r.firstInwDt <= b.to);
    if (bIdx === -1) continue;
    const key = groupKeyFn(r);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        ...extraMetaFn(r),
        all: [],
        byBucket: buckets.map(() => []),
        yarnCount: 0,
        clothCount: 0,
        merchSet: new Set()
      });
    }
    const g = groups.get(key);
    g.all.push(r);
    g.byBucket[bIdx].push(r);
    if (r.kind === 'yarn') g.yarnCount++;
    else g.clothCount++;
    g.merchSet.add(r.merchandiser);
  }

  const rows = [];
  for (const g of groups.values()) {
    if (g.all.length < minOrders) continue;
    const overall = summarizeBucket(g.all, daysField, fastThreshold);
    const bStats = g.byBucket.map((list, idx) => ({
      bucketKey: buckets[idx].key,
      label: buckets[idx].label,
      ...summarizeBucket(list, daysField, fastThreshold)
    }));
    const firstNonEmpty = bStats.find(b => b.avgDays !== null);
    const lastNonEmpty = [...bStats].reverse().find(b => b.avgDays !== null);
    const trendDelta = (firstNonEmpty && lastNonEmpty && firstNonEmpty.bucketKey !== lastNonEmpty.bucketKey)
      ? round2(lastNonEmpty.avgDays - firstNonEmpty.avgDays)
      : null;

    rows.push({
      key: g.key,
      name: g.name,
      team: g.team || g.name,
      merchCount: g.merchSet.size,
      yarnCount: g.yarnCount,
      clothCount: g.clothCount,
      ...overall,
      buckets: bStats,
      trendDelta
    });
  }

  rows.sort((a, b) => (a.avgDays ?? 9999) - (b.avgDays ?? 9999) || b.count - a.count || a.name.localeCompare(b.name));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

async function getDyeingTurnaroundReport({
  processMode = 'all',    // 'all' | 'yarn' | 'cloth'
  orderCategory = 'ALL',  // 'ALL' | 'DEPL' | 'MTM'
  team = 'ALL',
  windowKey = 'last6full', // 'last6full' | 'rolling6' | 'prev6full'
  metric = 'first',       // 'first' | 'full'
  fastDays = 7,
  minOrders = 1,
  search = '',
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const ds = await fetchDyeingTurnaroundDataset(forceRefresh);
  const buckets = buildTwoMonthBuckets(windowKey);
  const winFrom = buckets[0].from;
  const winTo = buckets[buckets.length - 1].to;
  const daysField = metric === 'full' ? 'fullDays' : 'firstDays';
  const fastThreshold = Math.max(1, Math.min(60, Number(fastDays) || 7));
  const minOrd = Math.max(1, Number(minOrders) || 1);
  const q = cleanStr(search).toLowerCase();
  const teamUpper = cleanStr(team).toUpperCase();
  const catUpper = cleanStr(orderCategory).toUpperCase();

  const matched = ds.records.filter(r => {
    if (r.firstInwDt < winFrom || r.firstInwDt > winTo) return false;
    if (processMode === 'yarn' && r.kind !== 'yarn') return false;
    else if (processMode === 'cloth' && r.kind !== 'cloth') return false;
    else if (processMode === 'finish' && r.kind !== 'finish') return false;
    else if (processMode === 'all' && r.kind === 'finish') return false; // Pure dyeing only (Yarn + Cloth Dyeing)
    if (catUpper && catUpper !== 'ALL' && r.orgSh !== catUpper) return false;
    if (teamUpper && teamUpper !== 'ALL' && r.team !== teamUpper) return false;
    if (q) {
      const hay = `${r.designNo} ${r.poNo} ${r.outDc || ''} ${r.team} ${r.merchandiser} ${r.vendorName} ${r.buyerName} ${r.processType || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Hide UNASSIGNED from fastest leaderboard podium unless explicitly searched
  const teamBoard = buildLeaderboard(
    matched,
    r => r.team,
    r => ({ name: r.team, team: r.team }),
    buckets,
    daysField,
    fastThreshold,
    minOrd
  );

  // Track primary team per merchandiser (most frequent team in window)
  const merchTeamCounts = new Map();
  for (const r of matched) {
    if (!merchTeamCounts.has(r.merchandiser)) merchTeamCounts.set(r.merchandiser, new Map());
    const tm = merchTeamCounts.get(r.merchandiser);
    tm.set(r.team, (tm.get(r.team) || 0) + 1);
  }
  const primaryTeam = (m) => {
    const tm = merchTeamCounts.get(m);
    if (!tm) return 'UNASSIGNED';
    let best = 'UNASSIGNED', maxC = -1;
    for (const [k, v] of tm.entries()) {
      if (v > maxC) { best = k; maxC = v; }
    }
    return best;
  };

  const merchBoard = buildLeaderboard(
    matched,
    r => r.merchandiser,
    r => ({ name: r.merchandiser, team: primaryTeam(r.merchandiser) }),
    buckets,
    daysField,
    fastThreshold,
    minOrd
  );

  const overall = summarizeBucket(matched, daysField, fastThreshold);
  const bucketTotals = buckets.map(b => {
    const sub = matched.filter(r => r.firstInwDt >= b.from && r.firstInwDt <= b.to);
    return { bucketKey: b.key, label: b.label, from: b.from, to: b.to, ...summarizeBucket(sub, daysField, fastThreshold) };
  });

  const vendorBoard = buildLeaderboard(
    matched.filter(r => r.vendorName && r.vendorName !== '-'),
    r => r.vendorName.toUpperCase(),
    r => ({ name: r.vendorName, team: '' }),
    buckets,
    daysField,
    fastThreshold,
    minOrd
  );

  // Attach primary team & order count per vendor for quick context
  const vTeamMap = new Map();
  for (const r of matched) {
    const vk = (r.vendorName || '').toUpperCase();
    if (!vk || vk === '-') continue;
    if (!vTeamMap.has(vk)) vTeamMap.set(vk, new Map());
    const tm = vTeamMap.get(vk);
    tm.set(r.team, (tm.get(r.team) || 0) + 1);
  }
  for (const v of vendorBoard) {
    const tm = vTeamMap.get(v.key);
    if (tm) {
      let best = '', maxC = -1;
      for (const [k, c] of tm.entries()) {
        if (c > maxC) { best = k; maxC = c; }
      }
      v.team = best;
    }
  }

  const rankedVendors = vendorBoard.filter(v => v.count >= 10);
  const rankedVendorsFb = rankedVendors.length ? rankedVendors : vendorBoard.filter(v => v.count >= 5);
  const fastestVendor = rankedVendorsFb[0] || vendorBoard[0] || null;
  const slowestVendor = rankedVendorsFb.length > 1 ? rankedVendorsFb[rankedVendorsFb.length - 1] : null;

  const rankedTeams = teamBoard.filter(t => t.name !== 'UNASSIGNED' && t.count >= 20);
  const rankedTeamsFb = rankedTeams.length ? rankedTeams : teamBoard.filter(t => t.name !== 'UNASSIGNED' && t.count >= 5);
  const rankedMerchs = merchBoard.filter(m => m.name !== 'UNASSIGNED' && m.count >= 10);
  const rankedMerchsFb = rankedMerchs.length ? rankedMerchs : merchBoard.filter(m => m.name !== 'UNASSIGNED' && m.count >= 5);
  const fastestTeam = rankedTeamsFb[0] || teamBoard[0] || null;
  const fastestMerch = rankedMerchsFb[0] || merchBoard[0] || null;
  const slowestMerch = rankedMerchsFb.length > 1 ? rankedMerchsFb[rankedMerchsFb.length - 1] : null;
  const fastestBucket = [...bucketTotals].filter(b => b.avgDays !== null).sort((a, b) => a.avgDays - b.avgDays)[0] || null;

  return {
    windowKey,
    winFrom,
    winTo,
    processMode,
    metric,
    fastDays: fastThreshold,
    minOrders: minOrd,
    buckets,
    bucketTotals,
    overall: {
      ...overall,
      yarnCount: matched.filter(r => r.kind === 'yarn').length,
      clothCount: matched.filter(r => r.kind === 'cloth').length,
      finishCount: matched.filter(r => r.kind === 'finish').length,
      vendorCount: vendorBoard.length,
      teamCount: teamBoard.length,
      merchCount: merchBoard.length
    },
    highlights: {
      fastestVendor,
      slowestVendor,
      fastestTeam,
      fastestMerch,
      slowestMerch,
      fastestBucket
    },
    vendorBoard,
    teamBoard,
    merchBoard,
    filterOptions: {
      teams: ds.teams,
      merchs: ds.merchs
    },
    queryTimeMs: Date.now() - t0,
    sqlTimeMs: ds.sqlTimeMs
  };
}

async function getDyeingTurnaroundDetail({
  groupType = 'team', // 'team' | 'merch'
  groupName = '',
  processMode = 'all',
  orderCategory = 'ALL',
  windowKey = 'last6full',
  metric = 'first',
  bucketKey = 'ALL',
  forceRefresh = false
} = {}) {
  const ds = await fetchDyeingTurnaroundDataset(forceRefresh);
  const buckets = buildTwoMonthBuckets(windowKey);
  const winFrom = buckets[0].from;
  const winTo = buckets[buckets.length - 1].to;
  const target = cleanStr(groupName).toUpperCase();
  const catUpper = cleanStr(orderCategory).toUpperCase();
  const daysField = metric === 'full' ? 'fullDays' : 'firstDays';

  const rows = ds.records.filter(r => {
    if (r.firstInwDt < winFrom || r.firstInwDt > winTo) return false;
    if (processMode === 'yarn' && r.kind !== 'yarn') return false;
    else if (processMode === 'cloth' && r.kind !== 'cloth') return false;
    else if (processMode === 'finish' && r.kind !== 'finish') return false;
    else if (processMode === 'all' && r.kind === 'finish') return false;
    if (catUpper && catUpper !== 'ALL' && r.orgSh !== catUpper) return false;
    if (groupType === 'vendor' ? (r.vendorName || '').toUpperCase() !== target : (groupType === 'merch' ? r.merchandiser !== target : r.team !== target)) return false;
    if (bucketKey && bucketKey !== 'ALL') {
      const b = buckets.find(x => x.key === bucketKey);
      if (b && (r.firstInwDt < b.from || r.firstInwDt > b.to)) return false;
    }
    return true;
  }).map(r => {
    const b = buckets.find(x => r.firstInwDt >= x.from && r.firstInwDt <= x.to);
    return { ...r, bucketLabel: b ? b.label : '', bucketKey: b ? b.key : '', turnDays: r[daysField] };
  }).sort((a, b) => a.turnDays - b.turnDays || b.firstInwDt.localeCompare(a.firstInwDt));

  return {
    groupType,
    groupName: target,
    buckets,
    totalOrders: rows.length,
    rows: rows.slice(0, 500)
  };
}

module.exports = {
  getDyeingSummary,
  filterAndSortDyeingSummary,
  getDyeingOrderDetail,
  getDyeingTableInventory,
  getDyeingTableRows,
  getDyeingTurnaroundReport,
  getDyeingTurnaroundDetail
};
