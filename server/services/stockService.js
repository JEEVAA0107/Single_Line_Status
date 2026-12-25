const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const STOCK_FRESH_MS = 2 * 60 * 1000;
const STOCK_STALE_MS = 20 * 60 * 1000;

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

function isGreyColor(color) {
  const c = cleanStr(color).toLowerCase();
  return c === '' || c === '-' || c === 'greige' || c === 'grey' || c === 'raw' || c === 'natural';
}

function ageDaysFrom(dateStr) {
  if (!dateStr || dateStr === '-') return 0;
  const dt = new Date(dateStr);
  if (Number.isNaN(dt.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - dt.getTime()) / 86400000));
}

function buildTopGroups(rows, keyFn, limit = 10) {
  const map = new Map();
  for (const r of rows) {
    const bal = Number(r.balanceKg) || 0;
    if (bal <= 0.05) continue;
    const key = keyFn(r) || 'Unknown';
    if (!map.has(key)) {
      map.set(key, { name: key, balanceKg: 0, valueRs: 0, inKg: 0, reducedKg: 0, returnedKg: 0, count: 0 });
    }
    const g = map.get(key);
    g.balanceKg = round2(g.balanceKg + bal);
    g.valueRs = Math.round(g.valueRs + (Number(r.valueRs) || 0));
    g.inKg = round2(g.inKg + (Number(r.inKg) || 0));
    g.reducedKg = round2(g.reducedKg + (Number(r.reducedKg) || 0));
    g.returnedKg = round2(g.returnedKg + (Number(r.returnedKg) || 0));
    g.count += 1;
  }
  const all = Array.from(map.values()).sort((a, b) => b.balanceKg - a.balanceKg);
  return { top: all.slice(0, limit), all };
}

function buildAllGroups(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const key = keyFn(r) || 'Unknown';
    if (!map.has(key)) {
      map.set(key, {
        name: key, balanceKg: 0, netKg: 0, valueRs: 0,
        inKg: 0, reducedKg: 0, returnedKg: 0, count: 0, posCount: 0
      });
    }
    const g = map.get(key);
    const bal = Number(r.balanceKg) || 0;
    g.inKg = round2(g.inKg + (Number(r.inKg) || 0));
    g.reducedKg = round2(g.reducedKg + (Number(r.reducedKg) || 0));
    g.returnedKg = round2(g.returnedKg + (Number(r.returnedKg) || 0));
    g.netKg = round2(g.netKg + bal);
    if (bal > 0.05) {
      g.balanceKg = round2(g.balanceKg + bal);
      g.valueRs = Math.round(g.valueRs + (Number(r.valueRs) || 0));
      g.posCount += 1;
    }
    g.count += 1;
  }
  return Array.from(map.values()).sort((a, b) => (b.balanceKg - a.balanceKg) || a.name.localeCompare(b.name));
}

function buildPipelineCounts(inhouseRows, dyeingRows, warpingGreyRows, weavingGreyRows) {
  const map = new Map();
  const addStage = (rows, field) => {
    for (const r of rows) {
      const name = cleanStr(r.yarnCount);
      if (!name || name === '-') continue;
      if (!map.has(name)) {
        map.set(name, {
          name, totalKg: 0, inhouseKg: 0, dyeingKg: 0, warpingKg: 0, weavingKg: 0, posRows: 0, totalRows: 0
        });
      }
      const c = map.get(name);
      const bal = Number(r.balanceKg) || 0;
      c.totalRows += 1;
      if (bal > 0.05) {
        c[field] = round2(c[field] + bal);
        c.totalKg = round2(c.totalKg + bal);
        c.posRows += 1;
      }
    }
  };
  addStage(inhouseRows, 'inhouseKg');
  addStage(dyeingRows, 'dyeingKg');
  addStage(warpingGreyRows, 'warpingKg');
  addStage(weavingGreyRows, 'weavingKg');
  return Array.from(map.values()).sort((a, b) => (b.totalKg - a.totalKg) || a.name.localeCompare(b.name));
}

function filterRowsByCount(rows, yarnCount = '') {
  const yc = cleanStr(yarnCount);
  if (!yc || yc.toUpperCase() === 'ALL') return rows;
  const target = yc.toLowerCase();
  return rows.filter(r => cleanStr(r.yarnCount).toLowerCase() === target);
}

function summarizeRows(rows) {
  let totalInKg = 0;
  let totalReducedKg = 0;
  let totalReturnedKg = 0;
  let positiveBalKg = 0;
  let positiveValueRs = 0;
  let positiveRows = 0;
  let negativeBalKg = 0;
  let negativeRows = 0;
  let zeroRows = 0;
  let netBalKg = 0;

  for (const r of rows) {
    totalInKg += Number(r.inKg) || 0;
    totalReducedKg += Number(r.reducedKg) || 0;
    totalReturnedKg += Number(r.returnedKg) || 0;
    const b = Number(r.balanceKg) || 0;
    netBalKg += b;
    if (b > 0.05) {
      positiveBalKg += b;
      positiveValueRs += Number(r.valueRs) || 0;
      positiveRows += 1;
    } else if (b < -0.05) {
      negativeBalKg += b;
      negativeRows += 1;
    } else {
      zeroRows += 1;
    }
  }

  return {
    totalRows: rows.length,
    positiveRows,
    negativeRows,
    zeroRows,
    totalInKg: round2(totalInKg),
    totalReducedKg: round2(totalReducedKg),
    totalReturnedKg: round2(totalReturnedKg),
    positiveBalKg: round2(positiveBalKg),
    negativeBalKg: round2(negativeBalKg),
    netBalKg: round2(netBalKg),
    positiveValueRs: Math.round(positiveValueRs)
  };
}

function buildMonthlyFromRows(rows) {
  const map = new Map();
  for (const r of rows) {
    const dt = cleanStr(r.firstDate);
    if (!/^\d{4}-\d{2}/.test(dt)) continue;
    const ym = dt.slice(0, 7);
    if (!map.has(ym)) {
      map.set(ym, { ym, inKg: 0, reducedKg: 0, returnedKg: 0, netKg: 0, posBalKg: 0, valueRs: 0, count: 0 });
    }
    const m = map.get(ym);
    m.inKg = round2(m.inKg + (Number(r.inKg) || 0));
    m.reducedKg = round2(m.reducedKg + (Number(r.reducedKg) || 0));
    m.returnedKg = round2(m.returnedKg + (Number(r.returnedKg) || 0));
    const bal = Number(r.balanceKg) || 0;
    m.netKg = round2(m.netKg + bal);
    if (bal > 0.05) {
      m.posBalKg = round2(m.posBalKg + bal);
      m.valueRs = Math.round(m.valueRs + (Number(r.valueRs) || 0));
    }
    m.count += 1;
  }
  return Array.from(map.values()).sort((a, b) => b.ym.localeCompare(a.ym));
}

function filterRowsByDateRange(rows, fromDate = '', toDate = '') {
  if (!fromDate && !toDate) return rows;
  return rows.filter(r => {
    const dt = cleanStr(r.firstDate);
    if (!dt || dt === '-') return false;
    if (fromDate && dt < fromDate) return false;
    if (toDate && dt > toDate) return false;
    return true;
  });
}

/**
 * 1. INHOUSE STOCK REPORT (Purchase Grey Yarn — Godown Stock)
 *    Exact source: dbo.Yarn_AllTranDateLotwise (Purchase + Opening + Transfer In - Delivery Out - Transfer Out)
 *    Supports optional fromDate/toDate (transaction date Idat) for exact month-wise activity!
 *    STRICTLY READ-ONLY
 */
async function loadInhouseStock(forceRefresh = false, { fromDate = '', toDate = '' } = {}) {
  const f = cleanStr(fromDate);
  const t = cleanStr(toDate);
  const cacheKey = (f || t) ? `stock:raw:inhouse:${f}:${t}` : 'stock:raw:inhouse';
  const res = await fetchWithDedupe(cacheKey, STOCK_FRESH_MS, STOCK_STALE_MS, async () => {
    const conds = ['1=1'];
    const params = {};
    if (f) { conds.push('Idat >= @fromDt'); params.fromDt = f; }
    if (t) { conds.push('Idat <= @toDt'); params.toDt = `${t} 23:59:59`; }

    const raw = await executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(Gdn_Name, '-'))) AS godown,
        LTRIM(RTRIM(ISNULL(ycnt, '-'))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(mill, '-'))) AS mill,
        LTRIM(RTRIM(ISNULL(our_Lotno, '-'))) AS lotNo,
        LTRIM(RTRIM(ISNULL(Color, 'Greige'))) AS color,
        SUM(CASE WHEN Ytype = 'Pur' THEN ISNULL(TotKgs, 0) ELSE 0 END) AS inKg,
        SUM(CASE WHEN Ytype = 'Del' THEN ISNULL(TotKgs, 0) ELSE 0 END) AS reducedKg,
        AVG(CASE WHEN Ytype = 'Pur' AND ISNULL(rate, 0) > 0 THEN rate ELSE NULL END) AS purRate,
        AVG(CASE WHEN ISNULL(rate, 0) > 0 THEN rate ELSE NULL END) AS anyRate,
        MIN(CASE WHEN Ytype = 'Pur' THEN Idat ELSE NULL END) AS firstInDt,
        MAX(Idat) AS lastTranDt
      FROM Dinesh_Weaving_ERP.dbo.Yarn_AllTranDateLotwise
      WHERE ${conds.join(' AND ')}
      GROUP BY
        LTRIM(RTRIM(ISNULL(Org_sh, ''))),
        LTRIM(RTRIM(ISNULL(Gdn_Name, '-'))),
        LTRIM(RTRIM(ISNULL(ycnt, '-'))),
        LTRIM(RTRIM(ISNULL(mill, '-'))),
        LTRIM(RTRIM(ISNULL(our_Lotno, '-'))),
        LTRIM(RTRIM(ISNULL(Color, 'Greige')))
    `, params);

    const rows = raw.map(r => {
      const inKg = round2(r.inKg);
      const reducedKg = round2(r.reducedKg);
      const balanceKg = round2(inKg - reducedKg);
      const rate = round2(r.purRate || r.anyRate || 0);
      const valueRs = balanceKg > 0 ? Math.round(balanceKg * rate) : 0;
      const firstInDate = fmtDate(r.firstInDt);
      const lastTranDate = fmtDate(r.lastTranDt);
      return {
        reportType: 'inhouse',
        orgSh: r.orgSh || 'DEPL',
        godown: r.godown || '-',
        partyName: r.mill || '-',
        yarnCount: r.yarnCount || '-',
        lotNo: r.lotNo || '-',
        color: r.color || 'Greige',
        isGrey: true,
        inKg,
        reducedKg,
        returnedKg: 0,
        balanceKg,
        rate,
        valueRs,
        firstDate: firstInDate !== '-' ? firstInDate : lastTranDate,
        lastDate: lastTranDate,
        ageDays: balanceKg > 0.05 ? ageDaysFrom(firstInDate !== '-' ? firstInDate : lastTranDate) : 0,
        status: balanceKg > 0.05 ? 'IN_STOCK' : (balanceKg < -0.05 ? 'NEGATIVE' : 'CLEARED')
      };
    });

    return {
      source: 'dbo.Yarn_AllTranDateLotwise',
      formula: (f || t)
        ? `Period (${f || 'Start'} → ${t || 'Today'}): Purchase/In (+) − Issued Out (−)`
        : 'All Records Balance = (Purchase + Opening + Transfer In) − (Issued Out + Transfer Out)',
      rows,
      godowns: Array.from(new Set(rows.map(r => r.godown).filter(Boolean))).sort()
    };
  }, forceRefresh);
  return res.data;
}

/**
 * Exact monthly movement breakdown for Inhouse Grey Yarn (by transaction date Idat)
 */
async function loadInhouseMonthly({ orgSh = 'ALL', godown = 'ALL', yarnCount = 'ALL', search = '', forceRefresh = false } = {}) {
  const conds = ['Idat IS NOT NULL'];
  const params = {};
  if (orgSh && orgSh !== 'ALL') {
    conds.push("UPPER(LTRIM(RTRIM(ISNULL(Org_sh, '')))) = @org");
    params.org = orgSh.toUpperCase();
  }
  if (godown && godown !== 'ALL') {
    conds.push("LTRIM(RTRIM(ISNULL(Gdn_Name, '-'))) = @gdn");
    params.gdn = godown;
  }
  const yc = cleanStr(yarnCount);
  if (yc && yc.toUpperCase() !== 'ALL') {
    conds.push("UPPER(LTRIM(RTRIM(ISNULL(ycnt, '-')))) = @yc");
    params.yc = yc.toUpperCase();
  }
  const tokens = cleanStr(search).split(/[\s,;]+/).filter(Boolean).slice(0, 8);
  for (let i = 0; i < tokens.length; i++) {
    params[`sq${i}`] = `%${tokens[i]}%`;
    conds.push(`(ISNULL(ycnt,'') LIKE @sq${i} OR ISNULL(mill,'') LIKE @sq${i} OR ISNULL(our_Lotno,'') LIKE @sq${i} OR ISNULL(Gdn_Name,'') LIKE @sq${i})`);
  }

  const cacheKey = `stock:inhMonthly:${JSON.stringify({ orgSh, godown, yarnCount: yc || 'ALL', search })}`;
  const res = await fetchWithDedupe(cacheKey, STOCK_FRESH_MS, STOCK_STALE_MS, async () => {
    const raw = await executeReadOnlyQuery(`
      SELECT
        CONVERT(varchar(7), Idat, 120) AS ym,
        COUNT(DISTINCT LTRIM(RTRIM(ISNULL(our_Lotno, '')))) AS cnt,
        SUM(CASE WHEN Ytype = 'Pur' THEN ISNULL(TotKgs, 0) ELSE 0 END) AS inKg,
        SUM(CASE WHEN Ytype = 'Del' THEN ISNULL(TotKgs, 0) ELSE 0 END) AS reducedKg,
        SUM(CASE WHEN Ytype = 'Pur' THEN ISNULL(TotKgs, 0) * ISNULL(rate, 0) ELSE -ISNULL(TotKgs, 0) * ISNULL(rate, 0) END) AS netVal
      FROM Dinesh_Weaving_ERP.dbo.Yarn_AllTranDateLotwise
      WHERE ${conds.join(' AND ')}
      GROUP BY CONVERT(varchar(7), Idat, 120)
      ORDER BY ym DESC
    `, params);
    return raw.map(r => {
      const inKg = round2(r.inKg);
      const reducedKg = round2(r.reducedKg);
      const netKg = round2(inKg - reducedKg);
      return {
        ym: r.ym,
        count: Number(r.cnt) || 0,
        inKg,
        reducedKg,
        returnedKg: 0,
        netKg,
        posBalKg: netKg > 0 ? netKg : 0,
        valueRs: Math.round(Number(r.netVal) || 0)
      };
    });
  }, forceRefresh);
  return res.data;
}

/**
 * 2. GREY YARN STOCK AT DYEING
 *    Exact ERP formula mirroring dbo.Dyeing_OrderStatus_GreyDelyRcvd (Stype='Grey') using set-based CTEs (zero duplicates!)
 *    CloKgs = DelyKgs - TaknKgs - RetnKgs
 *    STRICTLY READ-ONLY
 */
async function loadDyeingStock(forceRefresh = false) {
  const res = await fetchWithDedupe('stock:raw:dyeing', STOCK_FRESH_MS, STOCK_STALE_MS, async () => {
    const raw = await executeReadOnlyQuery(`
      WITH Ord AS (
        SELECT
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(ycnt, ''))) AS ordCnt,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh,
          MIN(podt) AS podt,
          MAX(LTRIM(RTRIM(ISNULL(pnam, '')))) AS vendor,
          MAX(Com) AS com,
          MAX(LTRIM(RTRIM(ISNULL(DesignNo, '')))) AS designNo,
          MAX(LTRIM(RTRIM(ISNULL(unit, 'Cone')))) AS unit,
          SUM(ISNULL(WrpOrdQty, 0) + ISNULL(WftOrdQty, 0)) AS ordKgs
        FROM Dinesh_Weaving_ERP.dbo.Dyeing_Order
        WHERE NULLIF(LTRIM(RTRIM(ISNULL(OrdNo, ''))), '') IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(ycnt, '')))
      ),
      Del AS (
        SELECT
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DsnCnt, ''))) AS ordCnt,
          SUM(ISNULL(qty, 0)) AS delyKgs,
          AVG(NULLIF(ISNULL(rate, 0), 0)) AS avgRate,
          MIN(dcdt) AS firstDelDt,
          MAX(dcdt) AS lastDelDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE Delivery_Type = 'Dyeing'
        GROUP BY LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DsnCnt, '')))
      ),
      Tkn AS (
        SELECT
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DsnCnt, ''))) AS ordCnt,
          SUM(ISNULL(Ordqty, 0)) AS taknKgs,
          SUM(ISNULL(qty, 0)) AS rcvdDyedKgs,
          MAX(dcdt) AS lastRcvDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
        WHERE ISNULL(ConeType, '') <> 'RE-Dyeing'
        GROUP BY LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DsnCnt, '')))
      ),
      Ret AS (
        SELECT
          LTRIM(RTRIM(ISNULL(Pono, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DlyCnt, ''))) AS ordCnt,
          SUM(ISNULL(Qty, 0)) AS retnKgs
        FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
        WHERE rec_Type = 'Dyeing'
        GROUP BY LTRIM(RTRIM(ISNULL(Pono, ''))), LTRIM(RTRIM(ISNULL(DlyCnt, '')))
      )
      SELECT
        o.ordNo, o.ordCnt AS yarnCount, o.orgSh, o.podt, o.vendor, o.com, o.designNo, o.unit, o.ordKgs,
        ISNULL(d.delyKgs, 0) AS delyKgs,
        ISNULL(d.avgRate, 0) AS avgRate,
        d.firstDelDt, d.lastDelDt,
        ISNULL(t.taknKgs, 0) AS taknKgs,
        ISNULL(t.rcvdDyedKgs, 0) AS rcvdDyedKgs,
        t.lastRcvDt,
        ISNULL(r.retnKgs, 0) AS retnKgs
      FROM Ord o
      LEFT JOIN Del d ON d.ordNo = o.ordNo AND d.ordCnt = o.ordCnt
      LEFT JOIN Tkn t ON t.ordNo = o.ordNo AND t.ordCnt = o.ordCnt
      LEFT JOIN Ret r ON r.ordNo = o.ordNo AND r.ordCnt = o.ordCnt
    `);

    const rows = raw.map(r => {
      const inKg = round2(r.delyKgs);
      const reducedKg = round2(r.taknKgs);
      const returnedKg = round2(r.retnKgs);
      const balanceKg = round2(inKg - reducedKg - returnedKg);
      const rate = round2(r.avgRate || 0);
      const valueRs = balanceKg > 0 ? Math.round(balanceKg * rate) : 0;
      const poDate = fmtDate(r.podt);
      const refAgeDate = r.firstDelDt ? fmtDate(r.firstDelDt) : poDate;
      return {
        reportType: 'dyeing',
        orgSh: r.orgSh || (cleanStr(r.designNo).toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL'),
        ordNo: r.ordNo,
        designNo: r.designNo || '-',
        partyName: r.vendor || '-',
        yarnCount: r.yarnCount || '-',
        color: 'Greige',
        isGrey: true,
        ordKg: round2(r.ordKgs),
        inKg,
        reducedKg,
        rcvdDyedKg: round2(r.rcvdDyedKgs),
        returnedKg,
        balanceKg,
        rate,
        valueRs,
        firstDate: poDate,
        lastDate: r.lastRcvDt ? fmtDate(r.lastRcvDt) : (r.lastDelDt ? fmtDate(r.lastDelDt) : poDate),
        ageDays: balanceKg > 0.05 ? ageDaysFrom(refAgeDate) : 0,
        status: balanceKg > 0.05 ? 'IN_STOCK' : (balanceKg < -0.05 ? 'NEGATIVE' : 'CLEARED')
      };
    });

    return {
      source: 'dbo.Dyeing_Order + Yarn_Delivery − Yarn_Received − Yarn_InWard (mirrors Dyeing_OrderStatus_GreyDelyRcvd)',
      formula: 'Balance = Grey Delivered − Taken into Dyed Received − Grey Returned',
      rows
    };
  }, forceRefresh);
  return res.data;
}

/**
 * 3. GREY YARN STOCK AT WARPING / SIZING
 *    Exact official view: dbo.SizingOrd_YnDelyRecWarpStk
 *    BalKgs = YnDely - YnRetn - WrpRec
 *    STRICTLY READ-ONLY
 */
async function loadWarpingStock(forceRefresh = false) {
  const res = await fetchWithDedupe('stock:raw:warping', STOCK_FRESH_MS, STOCK_STALE_MS, async () => {
    const raw = await executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
        LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
        podt,
        LTRIM(RTRIM(ISNULL(pnam, '-'))) AS mill,
        LTRIM(RTRIM(ISNULL(DesignNo, '-'))) AS designNo,
        LTRIM(RTRIM(ISNULL(Fabric_Type, '-'))) AS fabricType,
        LTRIM(RTRIM(ISNULL(Ycnt, '-'))) AS yarnCount,
        LTRIM(RTRIM(ISNULL(Color, 'Greige'))) AS color,
        ISNULL(Warp_Mtr, 0) AS warpMtr,
        ISNULL(TotWrpKg, 0) AS totWrpKg,
        ISNULL(YnDely, 0) AS ynDely,
        ISNULL(YnRetn, 0) AS ynRetn,
        ISNULL(WrpRec, 0) AS wrpRec,
        ISNULL(BalKgs, 0) AS balKgs,
        ISNULL(YnRate, 0) AS ynRate
      FROM Dinesh_Weaving_ERP.dbo.SizingOrd_YnDelyRecWarpStk
    `);

    const rows = raw.map(r => {
      const inKg = round2(r.ynDely);
      const reducedKg = round2(r.wrpRec);
      const returnedKg = round2(r.ynRetn);
      const balanceKg = round2(r.balKgs);
      const rate = round2(r.ynRate || 0);
      const valueRs = balanceKg > 0 ? Math.round(balanceKg * rate) : 0;
      const poDate = fmtDate(r.podt);
      const grey = isGreyColor(r.color);
      return {
        reportType: 'warping',
        orgSh: r.orgSh || (cleanStr(r.designNo).toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL'),
        ordNo: r.ordNo || '-',
        designNo: r.designNo || '-',
        fabricType: r.fabricType || '-',
        partyName: r.mill || '-',
        yarnCount: r.yarnCount || '-',
        color: r.color || 'Greige',
        isGrey: grey,
        ordKg: round2(r.totWrpKg),
        warpMtr: round2(r.warpMtr),
        inKg,
        reducedKg,
        returnedKg,
        balanceKg,
        rate,
        valueRs,
        firstDate: poDate,
        lastDate: poDate,
        ageDays: balanceKg > 0.05 ? ageDaysFrom(poDate) : 0,
        status: balanceKg > 0.05 ? 'IN_STOCK' : (balanceKg < -0.05 ? 'NEGATIVE' : 'CLEARED')
      };
    });

    return {
      source: 'dbo.SizingOrd_YnDelyRecWarpStk',
      formula: 'Balance = Yarn Delivered − Warp Beam Consumed (Mtrs × WrpGms) − Yarn Returned',
      rows
    };
  }, forceRefresh);
  return res.data;
}

/**
 * 4. GREY YARN STOCK AT WEAVING
 *    Fast parallel JS-joined exact mirror of dbo.Weaving_OrderStatus_GreyDelyRcvd
 *    ConsKgs = (PassMtr + BitMtr + RtnMtr) * Gms
 *    YnCloStk = (GryDelyKgs + DyeDelyKgs) - ConsKgs - (GryRtnKgs + DyeRtnKgs)
 *    STRICTLY READ-ONLY
 */
async function loadWeavingStock(forceRefresh = false) {
  const res = await fetchWithDedupe('stock:raw:weaving', STOCK_FRESH_MS, STOCK_STALE_MS, async () => {
    const [ordRows, prnRows, gDelRows, dDelRows, retRows, inspRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          CNo,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          OrDt AS podt,
          LTRIM(RTRIM(ISNULL(Vendor_Name, '-'))) AS vendor,
          LTRIM(RTRIM(ISNULL(ycnt, '-'))) AS ycnt,
          LTRIM(RTRIM(ISNULL(Aycnt, ''))) AS aycnt,
          LTRIM(RTRIM(ISNULL(Ycolor, 'Greige'))) AS ycolor,
          ISNULL(Order_Mtr, 0) AS orderMtr,
          ISNULL(Rkg, 0) AS ordKgs,
          Com
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Order_AMD
      `),
      executeReadOnlyQuery(`
        SELECT
          CONVERT(varchar(30), CNo) AS ordNo,
          LTRIM(RTRIM(ISNULL(ycnt, ''))) AS ycnt,
          LTRIM(RTRIM(ISNULL(Ycolor, ''))) AS ycolor,
          MAX(ISNULL(Weftwg, 0) / 1000.0) AS gms
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Order_Prn
        GROUP BY CONVERT(varchar(30), CNo), LTRIM(RTRIM(ISNULL(ycnt, ''))), LTRIM(RTRIM(ISNULL(Ycolor, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DsnCnt, ''))) AS ycnt,
          LTRIM(RTRIM(ISNULL(Color, ''))) AS ycolor,
          SUM(ISNULL(qty, 0)) AS kg,
          MAX(ISNULL(rate, 0)) AS maxRate,
          MAX(dcdt) AS lastDt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        GROUP BY LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DsnCnt, ''))), LTRIM(RTRIM(ISNULL(Color, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DsnCnt, ''))) AS ycnt,
          LTRIM(RTRIM(ISNULL(Color, ''))) AS ycolor,
          SUM(ISNULL(qty, 0)) AS kg,
          MAX(ISNULL(rate, 0)) AS maxRate,
          MAX(dcdt) AS lastDt
        FROM Dinesh_Weaving_ERP.dbo.DyedYarn_Delivery
        GROUP BY LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DsnCnt, ''))), LTRIM(RTRIM(ISNULL(Color, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          Yntype,
          LTRIM(RTRIM(ISNULL(OrdNo, ''))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DsnCnt, ''))) AS ycnt,
          LTRIM(RTRIM(ISNULL(Color, ''))) AS ycolor,
          SUM(ISNULL(qty, 0)) AS kg
        FROM Dinesh_Weaving_ERP.dbo.GreyDyed_YarnReceived
        WHERE Yntype IN ('Grey', 'Dyed')
        GROUP BY Yntype, LTRIM(RTRIM(ISNULL(OrdNo, ''))), LTRIM(RTRIM(ISNULL(DsnCnt, ''))), LTRIM(RTRIM(ISNULL(Color, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          CONVERT(varchar(30), V_Order) AS ordNo,
          SUM(ISNULL(OKmtr, 0)) AS passMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          MAX(chkdt) AS lastChkDt
        FROM Dinesh_Weaving_ERP.dbo.Gray_insp_Vendor
        GROUP BY CONVERT(varchar(30), V_Order)
      `)
    ]);

    const gmsMap = new Map();
    for (const p of prnRows) {
      gmsMap.set(`${p.ordNo}|${p.ycnt}|${p.ycolor}`, Number(p.gms) || 0);
    }
    const gDelMap = new Map();
    for (const d of gDelRows) {
      gDelMap.set(`${d.ordNo}|${d.ycnt}|${d.ycolor}`, d);
    }
    const dDelMap = new Map();
    for (const d of dDelRows) {
      dDelMap.set(`${d.ordNo}|${d.ycnt}|${d.ycolor}`, d);
    }
    const gRetMap = new Map();
    const dRetMap = new Map();
    for (const r of retRows) {
      const k = `${r.ordNo}|${r.ycnt}|${r.ycolor}`;
      if (r.Yntype === 'Grey') gRetMap.set(k, Number(r.kg) || 0);
      else dRetMap.set(k, Number(r.kg) || 0);
    }
    const inspMap = new Map();
    for (const i of inspRows) {
      inspMap.set(i.ordNo, i);
    }

    // Group matching rows by (CNo, DesignNo, ycnt, ycolor) just like Vendor_Order_AMD
    const grouped = new Map();
    for (const o of ordRows) {
      const ordNo = String(o.CNo);
      const gk = `${ordNo}|${o.designNo}|${o.ycnt}|${o.ycolor}`;
      if (!grouped.has(gk)) {
        grouped.set(gk, {
          ordNo,
          orgSh: o.orgSh || (cleanStr(o.designNo).toUpperCase().startsWith('MTM') ? 'MTM' : 'DEPL'),
          designNo: o.designNo || '-',
          podt: o.podt,
          vendor: o.vendor || '-',
          ycnt: o.ycnt || '-',
          aycnt: o.aycnt || '',
          ycolor: o.ycolor || 'Greige',
          orderMtr: Number(o.orderMtr) || 0,
          ordKgs: 0
        });
      }
      grouped.get(gk).ordKgs += Number(o.ordKgs) || 0;
    }

    const rows = Array.from(grouped.values()).map(o => {
      const k = `${o.ordNo}|${o.ycnt}|${o.ycolor}`;
      const kAlt = `${o.ordNo}|${o.aycnt}|${o.ycolor}`;
      const gd = gDelMap.get(k);
      const dd = dDelMap.get(k);
      const gryDelyKg = gd ? Number(gd.kg) || 0 : 0;
      const dyeDelyKg = dd ? Number(dd.kg) || 0 : 0;
      const inKg = round2(gryDelyKg + dyeDelyKg);
      const gryRtnKg = gRetMap.get(k) || 0;
      const dyeRtnKg = dRetMap.get(k) || 0;
      const returnedKg = round2(gryRtnKg + dyeRtnKg);

      const ip = inspMap.get(o.ordNo);
      const passMtr = ip ? Number(ip.passMtr) || 0 : 0;
      const bitMtr = ip ? Number(ip.bitMtr) || 0 : 0;
      const rtnMtr = ip ? Number(ip.rtnMtr) || 0 : 0;
      const clothMtr = round2(passMtr + bitMtr + rtnMtr);

      const gms = gmsMap.get(k) || gmsMap.get(kAlt) || 0;
      const consKg = round2(clothMtr * gms);
      const balanceKg = round2(inKg - consKg - returnedKg);

      const rate = round2(Math.max(Number(gd?.maxRate) || 0, Number(dd?.maxRate) || 0));
      const valueRs = balanceKg > 0 ? Math.round(balanceKg * rate) : 0;
      const poDate = fmtDate(o.podt);
      const lastDt = ip?.lastChkDt ? fmtDate(ip.lastChkDt) : (gd?.lastDt ? fmtDate(gd.lastDt) : (dd?.lastDt ? fmtDate(dd.lastDt) : poDate));

      return {
        reportType: 'weaving',
        orgSh: o.orgSh,
        ordNo: o.ordNo,
        designNo: o.designNo,
        partyName: o.vendor,
        yarnCount: o.ycnt,
        color: o.ycolor,
        isGrey: isGreyColor(o.ycolor),
        ordKg: round2(o.ordKgs),
        gryDelyKg: round2(gryDelyKg),
        dyeDelyKg: round2(dyeDelyKg),
        clothMtr,
        inKg,
        reducedKg: consKg,
        returnedKg,
        balanceKg,
        rate,
        valueRs,
        firstDate: poDate,
        lastDate: lastDt,
        ageDays: balanceKg > 0.05 ? ageDaysFrom(poDate) : 0,
        status: balanceKg > 0.05 ? 'IN_STOCK' : (balanceKg < -0.05 ? 'NEGATIVE' : 'CLEARED')
      };
    });

    return {
      source: 'dbo.Vendor_Order_AMD + Yarn_Delivery + DyedYarn_Delivery − Gray_insp_Vendor − GreyDyed_YarnReceived (mirrors Weaving_OrderStatus_GreyDelyRcvd)',
      formula: 'Balance = (Grey + Dyed Delivered) − Fabric Consumed ((Pass + Bit + Rtn Mtr) × Gms) − Yarn Returned',
      rows
    };
  }, forceRefresh);
  return res.data;
}

/**
 * Combined Stock Pipeline Overview (All 4 stock stages + date range / month support)
 */
async function getStockOverview({ fromDate = '', toDate = '', yarnCount = '', forceRefresh = false } = {}) {
  const t0 = Date.now();
  const f = cleanStr(fromDate);
  const t = cleanStr(toDate);
  const rawYc = cleanStr(yarnCount);
  const yc = rawYc.toUpperCase() === 'ALL' ? '' : rawYc;
  const [inhouse, dyeing, warping, weaving] = await Promise.all([
    loadInhouseStock(forceRefresh, { fromDate: f, toDate: t }),
    loadDyeingStock(forceRefresh),
    loadWarpingStock(forceRefresh),
    loadWeavingStock(forceRefresh)
  ]);

  const dyeDateScoped = filterRowsByDateRange(dyeing.rows, f, t);
  const wrpDateScoped = filterRowsByDateRange(warping.rows, f, t);
  const wevDateScoped = filterRowsByDateRange(weaving.rows, f, t);
  const wrpGreyDate = wrpDateScoped.filter(r => r.isGrey);
  const wevGreyDate = wevDateScoped.filter(r => r.isGrey);

  // Full list of ALL yarn counts across the 4 stages (before applying yarnCount filter)
  const availableCounts = buildPipelineCounts(inhouse.rows, dyeDateScoped, wrpGreyDate, wevGreyDate);

  const inhScoped = filterRowsByCount(inhouse.rows, yc);
  const dyeScoped = filterRowsByCount(dyeDateScoped, yc);
  const wrpScoped = filterRowsByCount(wrpDateScoped, yc);
  const wevScoped = filterRowsByCount(wevDateScoped, yc);

  const inhSum = summarizeRows(inhScoped);
  const dyeSum = summarizeRows(dyeScoped);
  const wrpGreyRows = wrpScoped.filter(r => r.isGrey);
  const wrpGreySum = summarizeRows(wrpGreyRows);
  const wrpAllSum = summarizeRows(wrpScoped);
  const wevGreyRows = wevScoped.filter(r => r.isGrey);
  const wevGreySum = summarizeRows(wevGreyRows);
  const wevAllSum = summarizeRows(wevScoped);

  const totalPipelineGreyKg = round2(
    inhSum.positiveBalKg + dyeSum.positiveBalKg + wrpGreySum.positiveBalKg + wevGreySum.positiveBalKg
  );
  const totalPipelineValueRs =
    inhSum.positiveValueRs + dyeSum.positiveValueRs + wrpGreySum.positiveValueRs + wevGreySum.positiveValueRs;

  const findMinMax = (arr) => {
    let minDt = '';
    let maxDt = '';
    for (const r of arr) {
      const d = r.firstDate;
      if (!d || d === '-') continue;
      if (!minDt || d < minDt) minDt = d;
      if (!maxDt || d > maxDt) maxDt = d;
    }
    return { minDt: minDt || '-', maxDt: maxDt || '-' };
  };

  return {
    queryTimeMs: Date.now() - t0,
    dateRange: { fromDate: f, toDate: t, isAllRecords: !f && !t },
    yarnCount: yc,
    availableCounts,
    totals: {
      pipelineGreyKg: totalPipelineGreyKg,
      pipelineValueRs: totalPipelineValueRs,
      inhouseKg: inhSum.positiveBalKg,
      dyeingKg: dyeSum.positiveBalKg,
      warpingGreyKg: wrpGreySum.positiveBalKg,
      warpingAllKg: wrpAllSum.positiveBalKg,
      weavingGreyKg: wevGreySum.positiveBalKg,
      weavingAllKg: wevAllSum.positiveBalKg
    },
    stages: {
      inhouse: {
        label: 'Inhouse Godown (Grey)',
        shortLabel: 'Inhouse Stock',
        source: inhouse.source,
        formula: inhouse.formula,
        range: findMinMax(inhScoped),
        godowns: inhouse.godowns,
        summary: inhSum,
        topCounts: buildTopGroups(inhScoped, r => r.yarnCount, 10).top,
        topParties: buildTopGroups(inhScoped, r => r.partyName, 10).top
      },
      dyeing: {
        label: 'Grey Yarn at Dyeing',
        shortLabel: 'At Dyeing',
        source: dyeing.source,
        formula: dyeing.formula,
        range: findMinMax(dyeScoped),
        summary: dyeSum,
        topParties: buildTopGroups(dyeScoped, r => r.partyName, 10).top
      },
      warping: {
        label: 'Grey Yarn at Warping / Sizing',
        shortLabel: 'At Warping',
        source: warping.source,
        formula: warping.formula,
        range: findMinMax(wrpGreyRows),
        summary: wrpGreySum,
        summaryAll: wrpAllSum,
        topParties: buildTopGroups(wrpGreyRows, r => r.partyName, 10).top
      },
      weaving: {
        label: 'Grey Yarn at Weaving',
        shortLabel: 'At Weaving',
        source: weaving.source,
        formula: weaving.formula,
        range: findMinMax(wevGreyRows),
        summary: wevGreySum,
        summaryAll: wevAllSum,
        topParties: buildTopGroups(wevGreyRows, r => r.partyName, 10).top
      }
    }
  };
}

/**
 * Filtered, sorted & paginated single stock report (supports detail, vendor summary, count summary & month-wise!)
 */
async function getStockReport({
  type = 'inhouse',
  fromDate = '',
  toDate = '',
  greyOnly = true,
  balanceFilter = 'POSITIVE',
  godown = 'ALL',
  orgSh = 'ALL',
  yarnCount = 'ALL',
  search = '',
  sortBy = 'bal_desc',
  viewMode = 'detail',
  page = 1,
  limit = 100,
  forceRefresh = false
} = {}) {
  const t0 = Date.now();
  const f = cleanStr(fromDate);
  const t = cleanStr(toDate);
  const rawYc = cleanStr(yarnCount);
  const yc = rawYc.toUpperCase() === 'ALL' ? '' : rawYc;
  const safeType = ['inhouse', 'dyeing', 'warping', 'weaving'].includes(type) ? type : 'inhouse';
  let dataset;
  if (safeType === 'inhouse') dataset = await loadInhouseStock(forceRefresh, { fromDate: f, toDate: t });
  else if (safeType === 'dyeing') dataset = await loadDyeingStock(forceRefresh);
  else if (safeType === 'warping') dataset = await loadWarpingStock(forceRefresh);
  else dataset = await loadWeavingStock(forceRefresh);

  let scoped = dataset.rows;
  if (safeType !== 'inhouse') {
    scoped = filterRowsByDateRange(scoped, f, t);
  }
  if ((safeType === 'warping' || safeType === 'weaving') && greyOnly) {
    scoped = scoped.filter(r => r.isGrey);
  }
  if (safeType === 'inhouse' && godown && godown !== 'ALL') {
    scoped = scoped.filter(r => r.godown === godown);
  }
  if (orgSh && orgSh !== 'ALL') {
    scoped = scoped.filter(r => r.orgSh.toUpperCase() === orgSh.toUpperCase());
  }

  // Compute all counts available in this tab/date/godown/division BEFORE yarnCount & search filters
  const availableCounts = buildAllGroups(scoped, r => cleanStr(r.yarnCount))
    .filter(c => c.name && c.name !== '-' && c.name !== 'Unknown')
    .map(c => ({ name: c.name, balanceKg: c.balanceKg, posCount: c.posCount, count: c.count }));

  if (yc) {
    scoped = filterRowsByCount(scoped, yc);
  }

  const tokens = cleanStr(search).toLowerCase().split(/[\s,;]+/).filter(Boolean).slice(0, 12);
  if (tokens.length > 0) {
    scoped = scoped.filter(r => {
      const hay = `${r.ordNo || ''} ${r.designNo || ''} ${r.partyName || ''} ${r.yarnCount || ''} ${r.lotNo || ''} ${r.godown || ''} ${r.color || ''}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
  }

  const summary = summarizeRows(scoped);

  let filtered = scoped;
  const bf = cleanStr(balanceFilter).toUpperCase();
  if (bf === 'POSITIVE') filtered = filtered.filter(r => r.balanceKg > 0.05);
  else if (bf === 'NEGATIVE') filtered = filtered.filter(r => r.balanceKg < -0.05);
  else if (bf === 'CLEARED') filtered = filtered.filter(r => Math.abs(r.balanceKg) <= 0.05);

  const vendorGroups = buildTopGroups(scoped, r => r.partyName, 200);
  const countGroups = buildTopGroups(scoped, r => r.yarnCount, 12).top;

  if (viewMode === 'monthly') {
    const monthly = safeType === 'inhouse'
      ? await loadInhouseMonthly({ orgSh, godown, yarnCount: yc || 'ALL', search, forceRefresh })
      : buildMonthlyFromRows(scoped);
    return {
      queryTimeMs: Date.now() - t0,
      type: safeType,
      viewMode: 'monthly',
      dateRange: { fromDate: f, toDate: t, isAllRecords: !f && !t },
      yarnCount: yc,
      availableCounts,
      source: dataset.source,
      formula: safeType === 'inhouse'
        ? 'Monthly transaction movement (Purchase/In + vs Issued Out − by Idat)'
        : 'Monthly order cohort (PO Date: Delivered + vs Used/Consumed − vs Returned −)',
      godowns: dataset.godowns || [],
      summary,
      monthly,
      topParties: vendorGroups.top.slice(0, 10),
      topCounts: countGroups,
      page: 1,
      limit: 500,
      totalPages: 1,
      totalMatched: monthly.length,
      rows: monthly
    };
  }

  if (viewMode === 'count') {
    let gc = buildAllGroups(scoped, r => cleanStr(r.yarnCount) || 'Unknown');
    if (bf === 'POSITIVE') gc = gc.filter(c => c.balanceKg > 0.05);
    else if (bf === 'NEGATIVE') gc = gc.filter(c => c.netKg < -0.05);
    else if (bf === 'CLEARED') gc = gc.filter(c => c.balanceKg <= 0.05 && Math.abs(c.netKg) <= 0.05);

    gc.sort((a, b) => {
      if (sortBy === 'bal_asc') return a.netKg - b.netKg;
      if (sortBy === 'in_desc') return b.inKg - a.inKg;
      if (sortBy === 'val_desc') return b.valueRs - a.valueRs;
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name);
      return (b.balanceKg - a.balanceKg) || a.name.localeCompare(b.name);
    });
    const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
    const totalPages = Math.max(1, Math.ceil(gc.length / safeLimit));
    const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    return {
      queryTimeMs: Date.now() - t0,
      type: safeType,
      viewMode: 'count',
      dateRange: { fromDate: f, toDate: t, isAllRecords: !f && !t },
      yarnCount: yc,
      availableCounts,
      source: dataset.source,
      formula: dataset.formula,
      godowns: dataset.godowns || [],
      summary,
      topParties: vendorGroups.top.slice(0, 10),
      topCounts: countGroups,
      page: safePage,
      limit: safeLimit,
      totalPages,
      totalMatched: gc.length,
      rows: gc.slice((safePage - 1) * safeLimit, safePage * safeLimit)
    };
  }

  if (viewMode === 'vendor') {
    const gv = vendorGroups.all.sort((a, b) => {
      if (sortBy === 'in_desc') return b.inKg - a.inKg;
      if (sortBy === 'val_desc') return b.valueRs - a.valueRs;
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name);
      return b.balanceKg - a.balanceKg;
    });
    const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
    const totalPages = Math.max(1, Math.ceil(gv.length / safeLimit));
    const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    return {
      queryTimeMs: Date.now() - t0,
      type: safeType,
      viewMode: 'vendor',
      dateRange: { fromDate: f, toDate: t, isAllRecords: !f && !t },
      yarnCount: yc,
      availableCounts,
      source: dataset.source,
      formula: dataset.formula,
      godowns: dataset.godowns || [],
      summary,
      topParties: vendorGroups.top.slice(0, 10),
      topCounts: countGroups,
      page: safePage,
      limit: safeLimit,
      totalPages,
      totalMatched: gv.length,
      rows: gv.slice((safePage - 1) * safeLimit, safePage * safeLimit)
    };
  }

  filtered = filtered.slice().sort((a, b) => {
    if (sortBy === 'bal_asc') return a.balanceKg - b.balanceKg;
    if (sortBy === 'in_desc') return b.inKg - a.inKg;
    if (sortBy === 'val_desc') return b.valueRs - a.valueRs;
    if (sortBy === 'age_desc') return b.ageDays - a.ageDays;
    if (sortBy === 'date_desc') return (b.lastDate || '').localeCompare(a.lastDate || '');
    if (sortBy === 'name_asc') return (a.partyName || '').localeCompare(b.partyName || '');
    return b.balanceKg - a.balanceKg;
  });

  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 100), 500);
  const totalPages = Math.max(1, Math.ceil(filtered.length / safeLimit));
  const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);

  return {
    queryTimeMs: Date.now() - t0,
    type: safeType,
    viewMode: 'detail',
    dateRange: { fromDate: f, toDate: t, isAllRecords: !f && !t },
    yarnCount: yc,
    availableCounts,
    source: dataset.source,
    formula: dataset.formula,
    godowns: dataset.godowns || [],
    summary,
    topParties: vendorGroups.top.slice(0, 10),
    topCounts: countGroups,
    page: safePage,
    limit: safeLimit,
    totalPages,
    totalMatched: filtered.length,
    rows: filtered.slice((safePage - 1) * safeLimit, safePage * safeLimit)
  };
}

/**
 * Movement Ledger Drill-Down proving HOW stock arrived (+), got issued/consumed (-), and reduced!
 * STRICTLY READ-ONLY
 */
async function getStockMovementDetail({ type = 'inhouse', key = '', yarnCount = '', godown = '', orgSh = '' } = {}) {
  const safeType = ['inhouse', 'dyeing', 'warping', 'weaving'].includes(type) ? type : 'inhouse';
  const k = cleanStr(key);
  const yc = cleanStr(yarnCount);
  const org = cleanStr(orgSh).toUpperCase();
  if (!k) return null;

  if (safeType === 'inhouse') {
    const conds = ["LTRIM(RTRIM(ISNULL(our_Lotno, ''))) = @lot"];
    const params = { lot: k };
    const destConds = ["LTRIM(RTRIM(ISNULL(ourLotid, ''))) = @lot", "our_Lotno = '-'"];
    const destParams = { lot: k };
    if (yc && yc !== '-') { conds.push("LTRIM(RTRIM(ISNULL(ycnt, ''))) = @yc"); params.yc = yc; }
    if (godown && godown !== '-') { conds.push("LTRIM(RTRIM(ISNULL(Gdn_Name, ''))) = @gd"); params.gd = godown; }
    if (org && org !== 'ALL' && org !== '-') {
      conds.push("UPPER(LTRIM(RTRIM(ISNULL(Org_sh, '')))) = @org");
      params.org = org;
      destConds.push("UPPER(LTRIM(RTRIM(ISNULL(Org_sh, '')))) = @org");
      destParams.org = org;
    }

    const [txns, dests] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT TOP 200
          Ytype AS dir,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          CONVERT(varchar(10), Idat, 120) AS dt,
          LTRIM(RTRIM(ISNULL(Gdn_Name, '-'))) AS godown,
          LTRIM(RTRIM(ISNULL(ycnt, '-'))) AS yarnCount,
          LTRIM(RTRIM(ISNULL(mill, '-'))) AS party,
          LTRIM(RTRIM(ISNULL(Color, 'Greige'))) AS color,
          ROUND(ISNULL(TotKgs, 0), 2) AS qtyKg,
          ROUND(ISNULL(rate, 0), 2) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Yarn_AllTranDateLotwise
        WHERE ${conds.join(' AND ')}
        ORDER BY Idat ASC, Ytype DESC
      `, params),
      executeReadOnlyQuery(`
        SELECT TOP 100
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          CONVERT(varchar(10), dcdt, 120) AS dt,
          LTRIM(RTRIM(ISNULL(Dly_Dcno, ''))) AS dcNo,
          LTRIM(RTRIM(ISNULL(Delivery_Type, '-'))) AS procType,
          LTRIM(RTRIM(ISNULL(name, '-'))) AS vendor,
          LTRIM(RTRIM(ISNULL(OrdNo, '-'))) AS ordNo,
          LTRIM(RTRIM(ISNULL(DesignNo, '-'))) AS designNo,
          ROUND(ISNULL(qty, 0), 2) AS qtyKg
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE ${destConds.join(' AND ')}
        ORDER BY dcdt ASC
      `, destParams)
    ]);
    return { type: safeType, key: k, yarnCount: yc, orgSh: org || 'ALL', txns, destinations: dests };
  }

  if (safeType === 'dyeing') {
    const [deliveries, received, returns] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT CONVERT(varchar(10), dcdt, 120) AS dt, LTRIM(RTRIM(ISNULL(Dly_Dcno,''))) AS dcNo,
               LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(ourLotid,''))) AS lotNo,
               LTRIM(RTRIM(ISNULL(name,''))) AS vendor, ROUND(ISNULL(qty,0),2) AS qtyKg, ROUND(ISNULL(rate,0),2) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE Delivery_Type = 'Dyeing' AND LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
        ORDER BY dcdt ASC
      `, { ord: k }),
      executeReadOnlyQuery(`
        SELECT CONVERT(varchar(10), dcdt, 120) AS dt, CAST(Dcno AS VARCHAR(20)) AS dcNo,
               LTRIM(RTRIM(ISNULL(Color,''))) AS color, LTRIM(RTRIM(ISNULL(PtyLotno,''))) AS lotNo,
               ROUND(ISNULL(Ordqty,0),2) AS greyTakenKg, ROUND(ISNULL(qty,0),2) AS dyedRcvdKg
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Received
        WHERE ISNULL(ConeType,'') <> 'RE-Dyeing' AND LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
        ORDER BY dcdt ASC
      `, { ord: k }),
      executeReadOnlyQuery(`
        SELECT CONVERT(varchar(10), rdt, 120) AS dt, CAST(refno AS VARCHAR(20)) AS refNo,
               LTRIM(RTRIM(ISNULL(Our_Lotno,''))) AS lotNo, ROUND(ISNULL(Qty,0),2) AS qtyKg
        FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
        WHERE rec_Type = 'Dyeing' AND LTRIM(RTRIM(ISNULL(Pono,''))) = @ord
        ORDER BY rdt ASC
      `, { ord: k })
    ]);
    return { type: safeType, key: k, deliveries, received, returns };
  }

  if (safeType === 'warping') {
    const [deliveries, returns, beams] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT CONVERT(varchar(10), dcdt, 120) AS dt, LTRIM(RTRIM(ISNULL(Dly_Dcno,''))) AS dcNo,
               Yntype, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(Color,''))) AS color,
               ROUND(ISNULL(qty,0),2) AS qtyKg
        FROM Dinesh_Weaving_ERP.dbo.GreyDyed_YarnDelivery
        WHERE Delivery_Type = 'Warping/Sizing' AND LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
        ORDER BY dcdt ASC
      `, { ord: k }),
      executeReadOnlyQuery(`
        SELECT CONVERT(varchar(10), rdt, 120) AS dt, CAST(refno AS VARCHAR(20)) AS refNo,
               Yntype, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(Color,''))) AS color,
               ROUND(ISNULL(qty,0),2) AS qtyKg
        FROM Dinesh_Weaving_ERP.dbo.GreyDyed_YarnReceived
        WHERE rec_Type = 'Warping/Sizing' AND LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
        ORDER BY rdt ASC
      `, { ord: k }),
      executeReadOnlyQuery(`
        SELECT CONVERT(varchar(10), dcdt, 120) AS dt, CAST(dcno AS VARCHAR(20)) AS dcNo,
               LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(DSColor,''))) AS color,
               ROUND(ISNULL(Mtrs,0),2) AS mtrs, ROUND(ISNULL(Mtrs * WrpGms,0),2) AS consumedKg
        FROM Dinesh_Weaving_ERP.dbo.WarpReceived_Ycnt_WrpGms
        WHERE LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
        ORDER BY dcdt ASC
      `, { ord: k })
    ]);
    return { type: safeType, key: k, deliveries, returns, beams };
  }

  // weaving
  const [deliveries, returns, clothInsp] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT CONVERT(varchar(10), dcdt, 120) AS dt, LTRIM(RTRIM(ISNULL(Dly_Dcno,''))) AS dcNo,
             Yntype, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(Color,''))) AS color,
             ROUND(ISNULL(qty,0),2) AS qtyKg, ROUND(ISNULL(rate,0),2) AS rate
      FROM Dinesh_Weaving_ERP.dbo.GreyDyed_YarnDelivery
      WHERE LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
      ORDER BY dcdt ASC
    `, { ord: k }),
    executeReadOnlyQuery(`
      SELECT CONVERT(varchar(10), rdt, 120) AS dt, CAST(refno AS VARCHAR(20)) AS refNo,
             Yntype, LTRIM(RTRIM(ISNULL(ycnt,''))) AS yarnCount, LTRIM(RTRIM(ISNULL(Color,''))) AS color,
             ROUND(ISNULL(qty,0),2) AS qtyKg
      FROM Dinesh_Weaving_ERP.dbo.GreyDyed_YarnReceived
      WHERE Yntype IN ('Grey','Dyed') AND LTRIM(RTRIM(ISNULL(OrdNo,''))) = @ord
      ORDER BY rdt ASC
    `, { ord: k }),
    executeReadOnlyQuery(`
      SELECT TOP 150
        CONVERT(varchar(10), Inwdt, 120) AS dt,
        CONVERT(varchar(10), chkdt, 120) AS chkDt,
        LTRIM(RTRIM(ISNULL(DCNo,''))) AS dcNo,
        LTRIM(RTRIM(ISNULL(Lotno,''))) AS lotNo,
        ROUND(ISNULL(okmtr,0),2) AS passMtr,
        ROUND(ISNULL(BitMtr,0),2) AS bitMtr,
        ROUND(ISNULL(Rtn_mtr,0),2) AS rtnMtr
      FROM Dinesh_Weaving_ERP.dbo.Gray_insp_Vendor
      WHERE CONVERT(varchar(30), V_Order) = @ord
      ORDER BY Inwdt ASC
    `, { ord: k })
  ]);
  return { type: safeType, key: k, deliveries, returns, clothInsp };
}

module.exports = {
  getStockOverview,
  getStockReport,
  getStockMovementDetail
};
