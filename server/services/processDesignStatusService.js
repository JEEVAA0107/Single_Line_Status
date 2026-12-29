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
  if (r.proOrdCount > 0) return { code: 'PO_RAISED', label: 'Process PO' };
  return { code: 'PENDING', label: 'Pending' };
}

/**
 * Loads all Design-No Process Status rows (mirrors dbo.Process_Status_DesignNoWise
 * with fixed per-design Final Processing PO aggregation, strictly READ-ONLY).
 */
async function loadAllProcessDesignStatus(forceRefresh = false) {
  return fetchWithDedupe('procDesignStatus:all', PDS_FRESH_MS, PDS_STALE_MS, async () => {
    const t0 = Date.now();
    const rows = await executeReadOnlyQuery(`
      WITH CdoFin AS (
        SELECT
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          COUNT(DISTINCT LTRIM(RTRIM(ISNULL(pono, '')))) AS poCount,
          MAX(LTRIM(RTRIM(ISNULL(pono, '')))) AS lastPo,
          MAX(LTRIM(RTRIM(ISNULL(pnam, '')))) AS lastMill
        FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
        WHERE LTRIM(RTRIM(ISNULL(remark4, ''))) = 'Final Processing'
          AND ISNULL(LTRIM(RTRIM(Designno)), '') <> ''
        GROUP BY LTRIM(RTRIM(ISNULL(Designno, '')))
      ),
      GreyOut AS (
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS greyDely
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE LTRIM(RTRIM(ISNULL(Dc_type, ''))) = 'Process Delivery'
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      ),
      GreyRet AS (
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS greyRtn
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
        WHERE LTRIM(RTRIM(ISNULL(Inw_type, ''))) = 'Process_Return'
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      ),
      FinDly AS (
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          ISNULL(SUM(ISNULL(Mtr, 0)), 0) AS finalDely
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      ),
      FinInw AS (
        SELECT
          cdo.dn,
          ISNULL(SUM(ISNULL(fi.Mtr, 0)), 0) AS prosInwd
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw fi
        INNER JOIN (
          SELECT DISTINCT
            LTRIM(RTRIM(ISNULL(pono, ''))) AS pono,
            LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn
          FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
          WHERE LTRIM(RTRIM(ISNULL(remark4, ''))) = 'Final Processing'
            AND ISNULL(LTRIM(RTRIM(Designno)), '') <> ''
            AND ISNULL(LTRIM(RTRIM(pono)), '') <> ''
        ) cdo
          ON LTRIM(RTRIM(ISNULL(fi.V_order, ''))) = cdo.pono
         AND LTRIM(RTRIM(ISNULL(fi.DesignNo, ''))) = cdo.dn
        GROUP BY cdo.dn
      ),
      Chk AS (
        SELECT
          LTRIM(RTRIM(ISNULL(chk.Designno, ''))) AS dn,
          ISNULL(SUM(ISNULL(chk.Chk_Mtr, 0)), 0) AS chkMtr,
          ISNULL(SUM(ISNULL(chk.okmtr, 0)), 0) AS passMtr,
          ISNULL(SUM(ISNULL(chk.Rtn_mtr, 0)), 0) AS rtnMtr,
          ISNULL(SUM(ISNULL(chk.BitMtr, 0)), 0) AS bitMtr,
          CASE WHEN SUM(ISNULL(chk.Sh_Ex, 0)) > 0 THEN 0 ELSE ROUND(SUM(ISNULL(chk.Sh_Ex, 0)), 2) END AS shortMtr,
          CASE WHEN SUM(ISNULL(chk.Sh_Ex, 0)) < 0 THEN 0 ELSE ROUND(SUM(ISNULL(chk.Sh_Ex, 0)), 2) END AS excesMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk chk
        INNER JOIN (
          SELECT DISTINCT LTRIM(RTRIM(ISNULL(pono, ''))) AS pono
          FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
          WHERE LTRIM(RTRIM(ISNULL(remark4, ''))) = 'Final Processing'
            AND ISNULL(LTRIM(RTRIM(pono)), '') <> ''
        ) cdo ON LTRIM(RTRIM(ISNULL(chk.v_order, ''))) = cdo.pono
        GROUP BY LTRIM(RTRIM(ISNULL(chk.Designno, '')))
      )
      SELECT
        LTRIM(RTRIM(ISNULL(bp.year_id, ''))) AS yearId,
        LTRIM(RTRIM(ISNULL(bp.Org_sh, ''))) AS orgSh,
        bp.refno,
        LTRIM(RTRIM(ISNULL(bp.pono, ''))) AS pono,
        CONVERT(varchar(10), bp.refdt, 120) AS refdt,
        LTRIM(RTRIM(ISNULL(bp.ord_type, ''))) AS ordType,
        LTRIM(RTRIM(ISNULL(bp.pnam, ''))) AS partyName,
        LTRIM(RTRIM(ISNULL(bp.Designno, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(bp.Fabric_type, ''))) AS fabricType,
        LTRIM(RTRIM(ISNULL(bp.Order_by, ''))) AS orderBy,
        LTRIM(RTRIM(ISNULL(bp.Merchandiser, ''))) AS merchandiser,
        LTRIM(RTRIM(ISNULL(bp.Qlty, ''))) AS qlty,
        LTRIM(RTRIM(ISNULL(bp.Patten, ''))) AS pattern,
        ROUND(ISNULL(bp.Order_Mtr, 0) + ISNULL(bp.AMD_Mtr, 0), 2) AS ordMtr,
        ROUND(ISNULL(go.greyDely, 0), 2) AS greyDely,
        ROUND(ISNULL(gr.greyRtn, 0), 2) AS greyRtn,
        ROUND(ISNULL(fd.finalDely, 0), 2) AS finalDely,
        ROUND(ISNULL(fi.prosInwd, 0), 2) AS prosInwd,
        ISNULL(cdo.poCount, 0) AS proOrdCount,
        ISNULL(cdo.lastPo, '') AS proOrd,
        ISNULL(cdo.lastMill, '') AS processMill,
        ROUND(ISNULL(ck.chkMtr, 0), 2) AS chkMtr,
        ROUND(ISNULL(ck.passMtr, 0), 2) AS passMtr,
        ROUND(ISNULL(ck.rtnMtr, 0), 2) AS rtnMtr,
        ROUND(ISNULL(ck.bitMtr, 0), 2) AS bitMtr,
        ROUND(ISNULL(ck.shortMtr, 0), 2) AS shortMtr,
        ROUND(ISNULL(ck.excesMtr, 0), 2) AS excesMtr,
        ROUND((ISNULL(bp.Des_Mtr, 0) + ISNULL(bp.gry_Des_Mtr, 0)) - ISNULL(bp.rtn, 0), 2) AS buyDelyMtr
      FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting bp
      LEFT JOIN CdoFin cdo ON cdo.dn = LTRIM(RTRIM(ISNULL(bp.Designno, '')))
      LEFT JOIN GreyOut go ON go.dn = LTRIM(RTRIM(ISNULL(bp.Designno, '')))
      LEFT JOIN GreyRet gr ON gr.dn = LTRIM(RTRIM(ISNULL(bp.Designno, '')))
      LEFT JOIN FinDly fd ON fd.dn = LTRIM(RTRIM(ISNULL(bp.Designno, '')))
      LEFT JOIN FinInw fi ON fi.dn = LTRIM(RTRIM(ISNULL(bp.Designno, '')))
      LEFT JOIN Chk ck ON ck.dn = LTRIM(RTRIM(ISNULL(bp.Designno, '')))
      WHERE (ISNULL(bp.Order_Mtr, 0) + ISNULL(bp.AMD_Mtr, 0)) <> 0
        AND bp.Designno IS NOT NULL
      ORDER BY bp.refdt DESC, bp.refno DESC
    `);

    const yearSet = new Set();
    const ordTypeSet = new Set();
    const fabricSet = new Set();
    const merchSet = new Set();
    const partySet = new Set();

    const mapped = rows.map(r => {
      const ordMtr = round2(r.ordMtr);
      const greyDely = round2(r.greyDely);
      const greyRtn = round2(r.greyRtn);
      const greyNetDely = round2(Math.max(0, greyDely - greyRtn));
      const finalDely = round2(r.finalDely);
      const prosInwd = round2(r.prosInwd);
      const inwBal = round2(Math.max(0, greyNetDely - prosInwd));
      const passMtr = round2(r.passMtr);
      const rtnMtr = round2(r.rtnMtr);
      const bitMtr = round2(r.bitMtr);
      const shortMtr = round2(r.shortMtr);
      const excesMtr = round2(r.excesMtr);
      const buyDelyMtr = round2(r.buyDelyMtr);
      const ordBal = round2(ordMtr - buyDelyMtr);
      const processLoss = greyNetDely > 0 ? round2(prosInwd - greyNetDely) : 0;
      const shrinkInwPct = greyNetDely > 0 ? round2((1 - (prosInwd / greyNetDely)) * 100) : null;
      const shrinkPassPct = greyNetDely > 0 ? round2((1 - (passMtr / greyNetDely)) * 100) : null;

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
        inwBal,
        processLoss,
        shrinkInwPct,
        shrinkPassPct,
        proOrdCount: Number(r.proOrdCount) || 0,
        proOrd: cleanStr(r.proOrd) || '',
        processMill: cleanStr(r.processMill) || '',
        chkMtr: round2(r.chkMtr),
        passMtr,
        rtnMtr,
        bitMtr,
        shortMtr,
        excesMtr,
        buyDelyMtr,
        ordBal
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
    if (r.ordBal > 0) ordBal += r.ordBal;
    if (r.proOrdCount > 0) withPo += 1;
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
        ordBal: 0
      };
      map.set(k, g);
    }
    g.orders += 1;
    if (r.proOrdCount > 0) g.withPo += 1;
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
    ordBal: round2(g.ordBal)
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
 * Full DESIGN No. wise Status Report for Cloth Dyeing / Processing:
 * - Buyer Order summary block (with Process Loss, Shrinkage % Inwd/Pass, Buyer Dly, Balance & Stock Mtr)
 * - Every Process Order block (Semi + Final Processing) linked by Lotno to Checking (Pass/Rtn/Bit/Short/Excess)
 * Strictly READ-ONLY.
 */
async function getProcessDesignStatusDetail(designNo) {
  const dn = cleanStr(designNo);
  if (!dn) return { designNo: '', buyerOrder: null, processOrders: [], pos: [] };

  const [bpRows, pos, greyDelyRows, greyRetRows, finInwLotRows, chkLotRows, stockRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT TOP 1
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
        ISNULL(nett, 0) AS nett,
        LTRIM(RTRIM(ISNULL(DespDate, ''))) AS despDate,
        LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName
      FROM Dinesh_Weaving_ERP.dbo.Cloth_DyeingOrder
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
      ORDER BY podt ASC, Refno ASC
    `, { dn }),
    executeReadOnlyQuery(`
      SELECT
        LTRIM(RTRIM(ISNULL(V_Order, ''))) AS vOrder,
        ROUND(ISNULL(SUM(ISNULL(Mtr, 0)), 0), 2) AS mtr,
        COUNT(*) AS pcs
      FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
      WHERE LTRIM(RTRIM(ISNULL(Dc_type, ''))) = 'Process Delivery'
        AND LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn
      GROUP BY LTRIM(RTRIM(ISNULL(V_Order, '')))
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
      SELECT TOP 1
        ROUND(ISNULL(Gry_Unchk_Mtr, 0) + ISNULL(Gry_Unpack_Mtr, 0) + ISNULL(Gry_Unbilled_Mtr, 0), 2) AS greyStockMtr,
        ROUND(ISNULL(Unchked_Mtr, 0) + ISNULL(Unpacked_Mtr, 0) + ISNULL(Unbilled_Mtr, 0), 2) AS finStockMtr,
        ROUND(ISNULL(Total_Mtr, 0), 2) AS totalStockMtr
      FROM Dinesh_Weaving_ERP.dbo.Stock_Report_IBPO
      WHERE LTRIM(RTRIM(ISNULL(Designno, ''))) = @dn
    `, { dn }).catch(() => [])
  ]);

  const designGreyDely = round2(greyDelyRows.reduce((s, r) => s + (Number(r.mtr) || 0), 0));
  const greyByPo = new Map(greyDelyRows.map(r => [cleanStr(r.vOrder).toUpperCase(), round2(r.mtr)]));
  const designGreyRtn = round2((greyRetRows[0] && greyRetRows[0].mtr) || 0);
  const netGreyDely = round2(Math.max(0, designGreyDely - designGreyRtn));

  // Map Lotno -> inspection aggregates (solves Cloth_Inw_Chk rows where v_order is '-')
  const chkByLot = new Map();
  const chkByPoDirect = new Map();
  for (const c of chkLotRows) {
    const lk = cleanStr(c.lotNo).toUpperCase();
    if (lk && lk !== '-') {
      let agg = chkByLot.get(lk);
      if (!agg) { agg = { chkMtr: 0, passMtr: 0, rtnMtr: 0, bitMtr: 0, shEx: 0 }; chkByLot.set(lk, agg); }
      agg.chkMtr = round2(agg.chkMtr + (Number(c.chkMtr) || 0));
      agg.passMtr = round2(agg.passMtr + (Number(c.passMtr) || 0));
      agg.rtnMtr = round2(agg.rtnMtr + (Number(c.rtnMtr) || 0));
      agg.bitMtr = round2(agg.bitMtr + (Number(c.bitMtr) || 0));
      agg.shEx = round2(agg.shEx + (Number(c.shEx) || 0));
    }
    const pk = cleanStr(c.vOrder).toUpperCase();
    if (pk && pk !== '-') {
      let agg = chkByPoDirect.get(pk);
      if (!agg) { agg = { chkMtr: 0, passMtr: 0, rtnMtr: 0, bitMtr: 0, shEx: 0 }; chkByPoDirect.set(pk, agg); }
      agg.chkMtr = round2(agg.chkMtr + (Number(c.chkMtr) || 0));
      agg.passMtr = round2(agg.passMtr + (Number(c.passMtr) || 0));
      agg.rtnMtr = round2(agg.rtnMtr + (Number(c.rtnMtr) || 0));
      agg.bitMtr = round2(agg.bitMtr + (Number(c.bitMtr) || 0));
      agg.shEx = round2(agg.shEx + (Number(c.shEx) || 0));
    }
  }

  // Group Cloth_Final_Inw lots by PO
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

  const calcMetrics = (inwMtr, passMtr) => {
    const loss = netGreyDely > 0 ? round2(inwMtr - netGreyDely) : 0;
    const shrinkInwPct = netGreyDely > 0 ? round2((1 - (inwMtr / netGreyDely)) * 100) : null;
    const shrinkPassPct = netGreyDely > 0 ? round2((1 - (passMtr / netGreyDely)) * 100) : null;
    return { processLoss: loss, shrinkInwPct, shrinkPassPct };
  };

  const bp = bpRows[0] || {};
  const stk = stockRows[0] || {};
  const fabricType = cleanStr(bp.fabricType) || '-';

  const processOrders = pos.map(p => {
    const k = cleanStr(p.pono).toUpperCase();
    const iw = inwByPo.get(k) || { mtr: 0, pcs: 0, lots: [] };
    let chkMtr = 0, passMtr = 0, rtnMtr = 0, bitMtr = 0, shEx = 0;
    if (iw.lots.length > 0) {
      for (const ln of iw.lots) {
        const hit = chkByLot.get(ln.toUpperCase());
        if (hit) {
          chkMtr = round2(chkMtr + hit.chkMtr);
          passMtr = round2(passMtr + hit.passMtr);
          rtnMtr = round2(rtnMtr + hit.rtnMtr);
          bitMtr = round2(bitMtr + hit.bitMtr);
          shEx = round2(shEx + hit.shEx);
        }
      }
    } else if (chkByPoDirect.has(k)) {
      const hit = chkByPoDirect.get(k);
      chkMtr = hit.chkMtr; passMtr = hit.passMtr; rtnMtr = hit.rtnMtr; bitMtr = hit.bitMtr; shEx = hit.shEx;
    }
    const shortMtr = shEx < 0 ? round2(shEx) : 0;
    const excesMtr = shEx > 0 ? round2(shEx) : 0;
    const met = calcMetrics(iw.mtr, passMtr);

    return {
      ...p,
      fabricType,
      ordQty: round2(p.ordQty),
      rate: round2(p.rate),
      gryRate: round2(p.gryRate),
      nett: round2(p.nett),
      greyDely: designGreyDely,
      poGreyDely: greyByPo.get(k) || 0,
      greyRtn: designGreyRtn,
      greyNetDely: netGreyDely,
      inwMtr: iw.mtr,
      inwPcs: iw.pcs,
      lots: iw.lots,
      chkMtr,
      passMtr,
      rtnMtr,
      bitMtr,
      shortMtr,
      excesMtr,
      shEx,
      ...met
    };
  });

  // Buyer Order row (mirrors Crystal Report: Final Processing totals if any exist, else 0 like the screenshot)
  const finalPos = processOrders.filter(p => /final/i.test(p.stage));
  const sumF = (field) => round2(finalPos.reduce((s, p) => s + (Number(p[field]) || 0), 0));
  const buyInwMtr = finalPos.length > 0 ? sumF('inwMtr') : 0;
  const buyPassMtr = finalPos.length > 0 ? sumF('passMtr') : 0;
  const buyRtnMtr = finalPos.length > 0 ? sumF('rtnMtr') : 0;
  const buyBitMtr = finalPos.length > 0 ? sumF('bitMtr') : 0;
  const buyShortMtr = finalPos.length > 0 ? sumF('shortMtr') : 0;
  const buyExcesMtr = finalPos.length > 0 ? sumF('excesMtr') : 0;
  const buyOrdMtr = round2(bp.ordMtr);
  const buyDelyMtr = round2(bp.buyDelyMtr);
  const buyDelyBal = round2(buyOrdMtr - buyDelyMtr);
  const buyMet = calcMetrics(buyInwMtr, buyPassMtr);

  const buyerOrder = {
    yearId: cleanStr(bp.yearId) || '-',
    orgSh: cleanStr(bp.orgSh) || '-',
    refno: bp.refno ?? '-',
    pono: cleanStr(bp.pono) || '-',
    refdt: bp.refdt || '-',
    partyName: cleanStr(bp.partyName) || '-',
    designNo: cleanStr(bp.designNo) || dn,
    qlty: cleanStr(bp.qlty) || '-',
    pattern: cleanStr(bp.pattern) || '-',
    ordType: cleanStr(bp.ordType) || '-',
    fabricType,
    merchandiser: cleanStr(bp.merchandiser) || '-',
    orderBy: cleanStr(bp.orderBy) || '-',
    ordMtr: buyOrdMtr,
    greyDely: designGreyDely,
    greyRtn: designGreyRtn,
    greyNetDely: netGreyDely,
    prosInwd: buyInwMtr,
    passMtr: buyPassMtr,
    rtnMtr: buyRtnMtr,
    bitMtr: buyBitMtr,
    shortMtr: buyShortMtr,
    excesMtr: buyExcesMtr,
    ...buyMet,
    buyDelyMtr,
    buyDelyBal,
    stockMtr: round2(stk.totalStockMtr),
    greyStockMtr: round2(stk.greyStockMtr),
    finStockMtr: round2(stk.finStockMtr),
    hasFinalPo: finalPos.length > 0
  };

  return {
    designNo: dn,
    buyerOrder,
    processOrders,
    pos: processOrders
  };
}

module.exports = {
  getProcessDesignStatus,
  getProcessDesignStatusDetail
};
