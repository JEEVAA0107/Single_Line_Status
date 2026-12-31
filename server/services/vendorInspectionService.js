const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');
const { loadAllBpOrdersSnapshot } = require('./otdService');
const { buildXlsxBuffer, colIndexToLetter, STYLE } = require('../utils/xlsxBuilder');

const VI_FRESH_MS = 3 * 60 * 1000;
const VI_STALE_MS = 30 * 60 * 1000;
const VI_TODAY_FRESH_MS = 60 * 1000;
const VI_TODAY_STALE_MS = 10 * 60 * 1000;

const GROUP_ORDER = ['GREY', 'UNWASH', 'FINISHED'];
const MACHINE_ORDER = ['TABLE', 'ROLL', 'UNASSIGNED'];

const STATION_ORDER = [
  'FFI_ROLL', 'FFI_TABLE',
  'YDW_ROLL', 'YDW_TABLE',
  'YDUW_ROLL', 'YDUW_TABLE',
  'GR_ROLL', 'GR_TABLE',
  'FLOOR_TABLE', 'UNASSIGNED'
];

const STATION_META = {
  FFI_ROLL:    { key: 'FFI_ROLL',    label: 'FFI Roll Machines',    short: 'FFI Roll MC' },
  FFI_TABLE:   { key: 'FFI_TABLE',   label: 'FFI Tables',           short: 'FFI Tables' },
  YDW_ROLL:    { key: 'YDW_ROLL',    label: 'Y/D-W Roll Machines',  short: 'Y/D-W Roll' },
  YDW_TABLE:   { key: 'YDW_TABLE',   label: 'Y/D-W Tables',         short: 'Y/D-W Tables' },
  YDUW_ROLL:   { key: 'YDUW_ROLL',   label: 'Y/D-UW Roll Machines', short: 'Y/D-UW Roll' },
  YDUW_TABLE:  { key: 'YDUW_TABLE',  label: 'Y/D-UW Tables',        short: 'Y/D-UW Tables' },
  GR_ROLL:     { key: 'GR_ROLL',     label: 'GR Roll Machines',     short: 'GR Roll MC' },
  GR_TABLE:    { key: 'GR_TABLE',    label: 'GR Tables',            short: 'GR Tables' },
  FLOOR_TABLE: { key: 'FLOOR_TABLE', label: 'Floor Tables',         short: 'Floor Tables' },
  UNASSIGNED:  { key: 'UNASSIGNED',  label: 'Not Assigned',         short: 'Not Assigned' }
};

function classifyStationGroupJs(tableNo) {
  const t = cleanStr(tableNo).replace(/^\s+/, '').toUpperCase();
  if (!t || t === '-' || t === '1') return 'UNASSIGNED';
  const isRoll = t.includes('ROLL') || t.includes(' MC');
  if (t.startsWith('FFI')) return isRoll ? 'FFI_ROLL' : 'FFI_TABLE';
  if (t.startsWith('Y/D-UW') || t.startsWith('Y/D UW')) return isRoll ? 'YDUW_ROLL' : 'YDUW_TABLE';
  if (t.startsWith('Y/D-W') || t.startsWith('Y/D W')) return isRoll ? 'YDW_ROLL' : 'YDW_TABLE';
  if (t.startsWith('GR-') || t.startsWith('GR ')) return isRoll ? 'GR_ROLL' : 'GR_TABLE';
  if (t.includes('TABLE') || t.includes('TABEL')) return 'FLOOR_TABLE';
  return 'UNASSIGNED';
}

const GROUP_META = {
  GREY: { key: 'GREY', label: 'Grey', tabColor: '475569', secStyle: STYLE.SEC_GREY, hdrStyle: STYLE.HDR_GREY },
  UNWASH: { key: 'UNWASH', label: 'Unwash', tabColor: 'D97706', secStyle: STYLE.SEC_UNWASH, hdrStyle: STYLE.HDR_UNWASH },
  FINISHED: { key: 'FINISHED', label: 'Finished', tabColor: '059669', secStyle: STYLE.SEC_FINISHED, hdrStyle: STYLE.HDR_FINISHED }
};

const MACHINE_META = {
  TABLE: { key: 'TABLE', label: 'Table' },
  ROLL: { key: 'ROLL', label: 'Roll Machine' },
  UNASSIGNED: { key: 'UNASSIGNED', label: 'Not Assigned' }
};

function round2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function cleanStr(v) {
  return String(v ?? '').trim();
}

function cleanDash(v) {
  const s = cleanStr(v);
  return (!s || s === '-' || s === '0') ? '' : s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalIso(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function getServerTodayIso() {
  return formatLocalIso(new Date());
}

function addDaysIso(iso, deltaDays) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  return formatLocalIso(dt);
}

function daysBetweenIso(fromIso, toIso) {
  if (!fromIso || !toIso) return 9999;
  const [y1, m1, d1] = fromIso.split('-').map(Number);
  const [y2, m2, d2] = toIso.split('-').map(Number);
  return Math.abs(Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000));
}

function formatHumanDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [y, m, d] = iso.split('-').map(Number);
  return `${pad2(d)} ${months[(m - 1) || 0]} ${y}`;
}

function formatHourRange(hr) {
  const h = Number(hr);
  if (!Number.isInteger(h) || h < 0 || h > 23) return '-';
  return `${pad2(h)}:00 – ${pad2((h + 1) % 24)}:00`;
}

function sanitizeTimeHHMM(raw) {
  const s = cleanStr(raw);
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : '';
}

function resolveDateRange(presetRaw, fromRaw, toRaw) {
  const today = getServerTodayIso();
  const preset = cleanStr(presetRaw).toLowerCase();
  const f = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(fromRaw)) ? cleanStr(fromRaw) : '';
  const t = /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(toRaw)) ? cleanStr(toRaw) : '';

  if (preset === 'today') return { preset: 'today', fromDate: today, toDate: today, label: `${formatHumanDate(today)} (Today)` };
  if (preset === 'yesterday') {
    const y = addDaysIso(today, -1);
    return { preset: 'yesterday', fromDate: y, toDate: y, label: `${formatHumanDate(y)} (Yesterday)` };
  }
  if (preset === 'week') {
    const w = addDaysIso(today, -6);
    return { preset: 'week', fromDate: w, toDate: today, label: `${formatHumanDate(w)} – ${formatHumanDate(today)} (Last 7 Days)` };
  }
  if (preset === 'month') {
    const mStart = `${today.slice(0, 7)}-01`;
    return { preset: 'month', fromDate: mStart, toDate: today, label: `${formatHumanDate(mStart)} – ${formatHumanDate(today)} (This Month)` };
  }
  if (preset === 'year') {
    const yStart = `${today.slice(0, 4)}-01-01`;
    return { preset: 'year', fromDate: yStart, toDate: today, label: `${formatHumanDate(yStart)} – ${formatHumanDate(today)} (This Year)` };
  }
  if (preset === 'all') {
    return { preset: 'all', fromDate: '', toDate: '', label: 'All Dates' };
  }

  if (f || t) {
    const fromDate = f || '';
    const toDate = t || '';
    let label = '';
    if (fromDate && toDate && fromDate === toDate) {
      label = fromDate === today ? `${formatHumanDate(fromDate)} (Today)` : formatHumanDate(fromDate);
    } else if (fromDate && toDate) {
      label = `${formatHumanDate(fromDate)} – ${formatHumanDate(toDate)}`;
    } else if (fromDate) {
      label = `From ${formatHumanDate(fromDate)}`;
    } else {
      label = `Up to ${formatHumanDate(toDate)}`;
    }
    return { preset: 'custom', fromDate, toDate, label };
  }

  return { preset: 'today', fromDate: today, toDate: today, label: `${formatHumanDate(today)} (Today)` };
}

function parseDefectTags(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[,;/]+/)
    .map(t => t.replace(/^[-.\s]+/, '').trim())
    .filter(t => t && t !== '-' && t.length <= 60 && !/^\d+$/.test(t));
}

function classifyTableNoJs(tableNo, src) {
  const t = cleanStr(tableNo).replace(/^\s+/, '').toUpperCase();
  if (t.startsWith('Y/D-UW') || t.startsWith('Y/D UW')) return 'UNWASH';
  if (t.startsWith('FFI') || t.startsWith('Y/D-W') || t.startsWith('Y/D W')) return 'FINISHED';
  if (t.startsWith('GR-') || t.startsWith('GR ')) return 'GREY';
  return src === 'CIC' ? 'FINISHED' : 'GREY';
}

function classifyMachineTypeJs(tableNo) {
  const t = cleanStr(tableNo).toUpperCase();
  if (!t || t === '-' || t === '1') return 'UNASSIGNED';
  if (t.includes('ROLL') || t.includes(' MC')) return 'ROLL';
  if (t.includes('TABLE') || t.includes('TABEL')) return 'TABLE';
  return 'UNASSIGNED';
}

function isDirectChecker(checkerName, inwType) {
  if (cleanStr(inwType).toLowerCase() === 'direct checking') return true;
  return /\bchecker$/i.test(cleanStr(checkerName));
}

const PCC_GROUP_SQL = `CASE
  WHEN LTRIM(RTRIM(ISNULL(Tableno, ''))) LIKE 'Y/D-UW%' OR LTRIM(RTRIM(ISNULL(Tableno, ''))) LIKE 'Y/D UW%' THEN 'UNWASH'
  WHEN LTRIM(RTRIM(ISNULL(Tableno, ''))) LIKE 'FFI%' OR LTRIM(RTRIM(ISNULL(Tableno, ''))) LIKE 'Y/D-W%' OR LTRIM(RTRIM(ISNULL(Tableno, ''))) LIKE 'Y/D W%' THEN 'FINISHED'
  ELSE 'GREY'
END`;

const CIC_GROUP_SQL = `CASE
  WHEN LTRIM(RTRIM(ISNULL(Tabel_No, ''))) LIKE 'Y/D-UW%' OR LTRIM(RTRIM(ISNULL(Tabel_No, ''))) LIKE 'Y/D UW%' THEN 'UNWASH'
  WHEN LTRIM(RTRIM(ISNULL(Tabel_No, ''))) LIKE 'GR-%' OR LTRIM(RTRIM(ISNULL(Tabel_No, ''))) LIKE 'GR %' THEN 'GREY'
  ELSE 'FINISHED'
END`;

const PCC_MACHINE_SQL = `CASE
  WHEN UPPER(LTRIM(RTRIM(ISNULL(Tableno, '')))) LIKE '%ROLL%' OR UPPER(LTRIM(RTRIM(ISNULL(Tableno, '')))) LIKE '% MC%' THEN 'ROLL'
  WHEN UPPER(LTRIM(RTRIM(ISNULL(Tableno, '')))) LIKE '%TABLE%' OR UPPER(LTRIM(RTRIM(ISNULL(Tableno, '')))) LIKE '%TABEL%' THEN 'TABLE'
  ELSE 'UNASSIGNED'
END`;

const CIC_MACHINE_SQL = `CASE
  WHEN UPPER(LTRIM(RTRIM(ISNULL(Tabel_No, '')))) LIKE '%ROLL%' OR UPPER(LTRIM(RTRIM(ISNULL(Tabel_No, '')))) LIKE '% MC%' THEN 'ROLL'
  WHEN UPPER(LTRIM(RTRIM(ISNULL(Tabel_No, '')))) LIKE '%TABLE%' OR UPPER(LTRIM(RTRIM(ISNULL(Tabel_No, '')))) LIKE '%TABEL%' THEN 'TABLE'
  ELSE 'UNASSIGNED'
END`;

function deriveLotStatus(r) {
  const inw = r.inwMtr;
  const chkBase = r._lotChkBase !== undefined ? r._lotChkBase : r.chkMtr;
  if (chkBase <= 0.01) return { code: 'UNCHECKED', label: 'Unchecked' };
  if (inw > 0.01 && chkBase < inw * 0.98 && (inw - chkBase) > 2) return { code: 'PARTIAL', label: 'Partial Check' };
  return { code: 'CHECKED', label: 'Checked' };
}

function makeKey(lotNo, designNo) {
  return `${cleanStr(lotNo).toUpperCase()}|${cleanStr(designNo).toUpperCase()}`;
}

function normalizeLotRow({ src, grp, machineType, key, inw, chk, bpByDesign, defectMap, defectDetMap, lotTotalChkMap, isPeriodMode }) {
  const lotNo = cleanStr(chk?.lotNo || inw?.lotNo);
  const designNo = cleanStr(chk?.designNo || inw?.designNo);
  const dnUp = designNo.toUpperCase();
  const orgSh = cleanStr(inw?.orgSh || chk?.orgSh) || (dnUp.startsWith('MTM') ? 'MTM' : 'DEPL');
  const yearId = cleanStr(chk?.yearId || inw?.yearId);
  const rawInwType = cleanStr(inw?.inwType || chk?.inwType);
  const inwType = rawInwType || (src === 'CIC' ? 'Process Inward' : 'Vendor');
  const vendorName = cleanStr(inw?.vendorName || chk?.vendorName) || 'Unknown Vendor';
  const vOrder = cleanDash(inw?.vOrder || chk?.vOrder);
  const dcNo = cleanDash(inw?.dcNo);
  const inwDate = inw?.inwDate || '';
  const dcDate = inw?.dcDate || '';
  const firstChkDate = chk?.firstChkDate || '';
  const lastChkDate = chk?.lastChkDate || '';
  const checkerName = cleanDash(chk?.checkerName);
  const tableNo = cleanDash(chk?.tableNo);
  const effMachineType = MACHINE_ORDER.includes(machineType) ? machineType : classifyMachineTypeJs(tableNo);
  const fabricName = cleanDash(inw?.fabricName);
  const loomNo = cleanDash(inw?.loomNo);

  const bpList = bpByDesign.get(designNo) || bpByDesign.get(dnUp) || null;
  const bp = bpList && bpList[0] ? bpList[0] : null;
  const buyerName = bp ? cleanStr(bp.pnam) : '';
  const merchandiser = bp ? cleanStr(bp.Merchandiser) : '';
  const fabricType = bp ? cleanStr(bp.Fabric_type) : '';

  const inwPcs = Number(inw?.inwPcs) || 0;
  const inwMtr = round2(inw?.inwMtr);
  const chkPcs = Number(chk?.chkPcs) || 0;
  const chkRollCount = Number(chk?.chkRollCount) || 0;
  const chkMtr = round2(chk?.chkMtr);
  const okMtr = round2(chk?.okMtr);
  const rtnMtr = round2(chk?.rtnMtr);
  const bitMtr = round2(chk?.bitMtr);
  const shortMtr = round2(chk?.shortMtr);
  const excessMtr = round2(chk?.excessMtr);
  const shExNet = round2(chk?.shExNet);
  const dlyOkMtr = round2(chk?.dlyOkMtr);
  const stkOkMtr = round2(chk?.stkOkMtr);
  const totalPoints = round2(chk?.totalPoints);
  const warpPoints = round2(chk?.warpPoints);
  const weftPoints = round2(chk?.weftPoints);
  const defectPcs = Number(chk?.defectPcs) || 0;

  const totEntry = lotTotalChkMap ? lotTotalChkMap.get(`${src}|${key}`) : null;
  const lotCumChkBase = totEntry
    ? (totEntry.chkInwMtr > 0.01 ? totEntry.chkInwMtr : totEntry.chkMtr)
    : ((Number(chk?.chkInwMtr) || 0) > 0.01 ? (Number(chk.chkInwMtr) || 0) : chkMtr);
  const lotCumRolls = totEntry ? totEntry.chkRollCount : (chkRollCount || chkPcs);

  const unchkMtr = inwMtr > 0.01 ? round2(Math.max(0, inwMtr - lotCumChkBase)) : 0;
  const unchkPcs = inwPcs > 0 ? Math.max(0, inwPcs - lotCumRolls) : 0;

  const rejMtr = round2(rtnMtr + bitMtr);
  const passPct = chkMtr > 0.01 ? round2((okMtr / chkMtr) * 100) : 0;
  const rejPct = chkMtr > 0.01 ? round2((rejMtr / chkMtr) * 100) : 0;
  const chkCovPct = inwMtr > 0.01 ? round2(Math.min(100, (lotCumChkBase / inwMtr) * 100)) : (chkMtr > 0.01 ? 100 : 0);
  const ptsPer100 = chkMtr > 0.01 && totalPoints > 0 ? round2((totalPoints / chkMtr) * 100) : 0;

  const st = deriveLotStatus({ inwMtr, chkMtr, _lotChkBase: lotCumChkBase });
  const defectKey = `${src}|${grp}|${key}`;
  const defectTags = defectMap?.has(defectKey) ? Array.from(defectMap.get(defectKey)) : (defectMap?.has(`${src}|${key}`) ? Array.from(defectMap.get(`${src}|${key}`)) : []);
  const detSource = defectDetMap?.get(defectKey) || defectDetMap?.get(`${src}|${key}`) || null;
  const defectDetails = detSource
    ? Array.from(detSource.entries()).map(([tag, info]) => ({
        tag, pcs: info.pcs, badMtr: round2(info.badMtr), chkMtr: round2(info.chkMtr)
      }))
    : [];

  const groupMeta = GROUP_META[grp] || GROUP_META.GREY;
  const sortDate = lastChkDate || inwDate || '';
  const directFlag = isDirectChecker(checkerName, chk?.inwType || rawInwType);

  return {
    src,
    group: grp,
    groupLabel: groupMeta.label,
    machineType: effMachineType,
    machineTypeLabel: MACHINE_META[effMachineType]?.label || effMachineType,
    isDirect: directFlag,
    lotNo,
    designNo,
    orgSh,
    yearId,
    inwType,
    vendorName,
    vOrder,
    dcNo,
    inwDate,
    dcDate,
    firstChkDate,
    lastChkDate,
    checkerName,
    tableNo,
    fabricName,
    fabricType,
    loomNo,
    buyerName,
    merchandiser,
    ordMtr: round2(inw?.ordMtr),
    width: round2(chk?.width || inw?.width),
    reed: round2(chk?.reed || inw?.reed),
    pick: round2(chk?.pick || inw?.pick),
    inwPcs,
    inwMtr,
    chkPcs,
    chkMtr,
    unchkPcs,
    unchkMtr,
    chkCovPct,
    okMtr,
    rtnMtr,
    bitMtr,
    rejMtr,
    shortMtr,
    excessMtr,
    shExNet,
    dlyOkMtr,
    stkOkMtr,
    totalPoints,
    warpPoints,
    weftPoints,
    ptsPer100,
    defectPcs,
    passPct,
    rejPct,
    statusCode: st.code,
    statusLabel: st.label,
    defectTags,
    isPeriodSlice: Boolean(isPeriodMode),
    tableMtr: Number(chk?.tableMtr) || (effMachineType === 'TABLE' ? chkMtr : 0),
    rollMtr: Number(chk?.rollMtr) || (effMachineType === 'ROLL' ? chkMtr : 0),
    unassignedMtr: Number(chk?.unassignedMtr) || (effMachineType === 'UNASSIGNED' ? chkMtr : 0),
    _defectDetails: defectDetails,
    _sortDate: sortDate,
    _dnUp: dnUp,
    _lotChkBase: lotCumChkBase,
    _searchHay: `${designNo} ${lotNo} ${vOrder} ${dcNo} ${vendorName} ${checkerName} ${tableNo}`.toLowerCase()
  };
}

/**
 * Full 3-group inspection context snapshot (READ-ONLY).
 * Cached 3m fresh / 30m stale.
 */
async function loadVendorInspectionSnapshot(forceRefresh = false) {
  return fetchWithDedupe('vendorInsp:snap:v3', VI_FRESH_MS, VI_STALE_MS, async () => {
    const t0 = Date.now();
    const [pccChkRows, vciInwRows, cicChkRows, cfiInwRows, bpSnapRes, pccDmgRows, cicDmgRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${PCC_GROUP_SQL} AS grp,
          ${PCC_MACHINE_SQL} AS machineType,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh,
          MAX(LTRIM(RTRIM(ISNULL(year_id, '')))) AS yearId,
          MAX(LTRIM(RTRIM(ISNULL(Inw_type, '')))) AS inwType,
          MAX(LTRIM(RTRIM(ISNULL(yname, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(V_order, '')))) AS vOrder,
          MAX(LTRIM(RTRIM(ISNULL(checker, '')))) AS checkerName,
          MAX(LTRIM(RTRIM(ISNULL(Tableno, '')))) AS tableNo,
          MIN(CONVERT(varchar(10), chkdt, 120)) AS firstChkDate,
          MAX(CONVERT(varchar(10), chkdt, 120)) AS lastChkDate,
          COUNT(*) AS chkPcs,
          COUNT(DISTINCT NULLIF(LTRIM(RTRIM(ISNULL(APcno, ''))), '')) AS chkRollCount,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(inw_mtr, 0)) AS chkInwMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN ISNULL(Sh_Ex, 0) ELSE 0 END) AS shortMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN -ISNULL(Sh_Ex, 0) ELSE 0 END) AS excessMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shExNet,
          SUM(CASE WHEN ISNULL(delivery, 0) = 1 THEN ISNULL(okmtr, 0) ELSE 0 END) AS dlyOkMtr,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS stkOkMtr,
          SUM(ISNULL(Points, 0)) AS totalPoints,
          SUM(ISNULL(TwarpPoint, 0)) AS warpPoints,
          SUM(ISNULL(TweftPoint, 0)) AS weftPoints,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-') THEN 1 ELSE 0 END) AS defectPcs,
          MAX(ISNULL(Width, 0)) AS width,
          MAX(ISNULL(Reed, 0)) AS reed,
          MAX(ISNULL(Pick, 0)) AS pick
        FROM Dinesh_Weaving_ERP.dbo.Production_Cloth_Chk
        WHERE LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'
          AND LTRIM(RTRIM(ISNULL(Org_sh, ''))) <> 'Org_sh'
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), ${PCC_GROUP_SQL}, ${PCC_MACHINE_SQL}
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh,
          MAX(LTRIM(RTRIM(ISNULL(year_id, '')))) AS yearId,
          MAX(LTRIM(RTRIM(ISNULL(Inw_type, '')))) AS inwType,
          MAX(LTRIM(RTRIM(ISNULL(yname, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(V_order, '')))) AS vOrder,
          MAX(LTRIM(RTRIM(ISNULL(DCNo, '')))) AS dcNo,
          MAX(CONVERT(varchar(10), Inwdt, 120)) AS inwDate,
          MAX(CONVERT(varchar(10), Dcdt, 120)) AS dcDate,
          MAX(LTRIM(RTRIM(ISNULL(Fabric_Name, '')))) AS fabricName,
          MAX(LTRIM(RTRIM(ISNULL(Loom, '')))) AS loomNo,
          MAX(ISNULL(Ord_Mtr, 0)) AS ordMtr,
          MAX(ISNULL(wid, 0)) AS width,
          MAX(ISNULL(reed, 0)) AS reed,
          MAX(ISNULL(pick, 0)) AS pick,
          COUNT(*) AS inwPcs,
          SUM(ISNULL(Mtr, 0)) AS inwMtr
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
        WHERE LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'
          AND LTRIM(RTRIM(ISNULL(Org_sh, ''))) <> 'Org_sh'
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${CIC_GROUP_SQL} AS grp,
          ${CIC_MACHINE_SQL} AS machineType,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh,
          MAX(LTRIM(RTRIM(ISNULL(year_id, '')))) AS yearId,
          MAX(LTRIM(RTRIM(ISNULL(Inw_type, '')))) AS inwType,
          MAX(LTRIM(RTRIM(ISNULL(yname, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(V_order, '')))) AS vOrder,
          MAX(LTRIM(RTRIM(ISNULL(checker, '')))) AS checkerName,
          MAX(LTRIM(RTRIM(ISNULL(Tabel_No, '')))) AS tableNo,
          MIN(CONVERT(varchar(10), chkdt, 120)) AS firstChkDate,
          MAX(CONVERT(varchar(10), chkdt, 120)) AS lastChkDate,
          COUNT(*) AS chkPcs,
          COUNT(DISTINCT NULLIF(LTRIM(RTRIM(ISNULL(APcno, ''))), '')) AS chkRollCount,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(inw_mtr, 0)) AS chkInwMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN ISNULL(Sh_Ex, 0) ELSE 0 END) AS shortMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN -ISNULL(Sh_Ex, 0) ELSE 0 END) AS excessMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shExNet,
          SUM(CASE WHEN ISNULL(delivery, 0) = 1 THEN ISNULL(okmtr, 0) ELSE 0 END) AS dlyOkMtr,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS stkOkMtr,
          SUM(ISNULL(Points, 0)) AS totalPoints,
          SUM(ISNULL(TwarpPoint, 0)) AS warpPoints,
          SUM(ISNULL(TweftPoint, 0)) AS weftPoints,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-') THEN 1 ELSE 0 END) AS defectPcs,
          MAX(ISNULL(width, 0)) AS width,
          MAX(ISNULL(Reed, 0)) AS reed,
          MAX(ISNULL(Pick, 0)) AS pick
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'
          AND LTRIM(RTRIM(ISNULL(Org_sh, ''))) <> 'Org_sh'
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), ${CIC_GROUP_SQL}, ${CIC_MACHINE_SQL}
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          MAX(LTRIM(RTRIM(ISNULL(Org_sh, '')))) AS orgSh,
          MAX(LTRIM(RTRIM(ISNULL(year_id, '')))) AS yearId,
          MAX(LTRIM(RTRIM(ISNULL(Inw_type, '')))) AS inwType,
          MAX(LTRIM(RTRIM(ISNULL(yname, '')))) AS vendorName,
          MAX(LTRIM(RTRIM(ISNULL(V_order, '')))) AS vOrder,
          MAX(LTRIM(RTRIM(ISNULL(DCNo, '')))) AS dcNo,
          MAX(CONVERT(varchar(10), Inwdt, 120)) AS inwDate,
          MAX(CONVERT(varchar(10), Dcdt, 120)) AS dcDate,
          MAX(LTRIM(RTRIM(ISNULL(Fabric_Name, '')))) AS fabricName,
          MAX(LTRIM(RTRIM(ISNULL(Loom, '')))) AS loomNo,
          MAX(ISNULL(Ord_Mtr, 0)) AS ordMtr,
          MAX(ISNULL(wid, 0)) AS width,
          MAX(ISNULL(reed, 0)) AS reed,
          MAX(ISNULL(pick, 0)) AS pick,
          COUNT(*) AS inwPcs,
          SUM(ISNULL(Mtr, 0)) AS inwMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
        WHERE LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'
          AND LTRIM(RTRIM(ISNULL(Org_sh, ''))) <> 'Org_sh'
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      loadAllBpOrdersSnapshot(false),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${PCC_GROUP_SQL} AS grp,
          LTRIM(RTRIM(ISNULL(damage, ''))) AS damage,
          COUNT(*) AS pcs,
          SUM(ISNULL(Rtn_mtr, 0) + ISNULL(BitMtr, 0)) AS badMtr,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr
        FROM Dinesh_Weaving_ERP.dbo.Production_Cloth_Chk
        WHERE LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-')
          AND LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), ${PCC_GROUP_SQL}, LTRIM(RTRIM(ISNULL(damage, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${CIC_GROUP_SQL} AS grp,
          LTRIM(RTRIM(ISNULL(damage, ''))) AS damage,
          COUNT(*) AS pcs,
          SUM(ISNULL(Rtn_mtr, 0) + ISNULL(BitMtr, 0)) AS badMtr,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-')
          AND LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), ${CIC_GROUP_SQL}, LTRIM(RTRIM(ISNULL(damage, '')))
      `)
    ]);

    const bpByDesign = bpSnapRes.data?.byDesign || new Map();

    const defectMap = new Map();
    const defectDetMap = new Map();
    const ingestDefects = (src, list) => {
      for (const d of list) {
        const k = `${src}|${d.grp}|${makeKey(d.lotNo, d.designNo)}`;
        const tags = parseDefectTags(d.damage);
        if (!tags.length) continue;
        let ts = defectMap.get(k);
        if (!ts) { ts = new Set(); defectMap.set(k, ts); }
        let dm = defectDetMap.get(k);
        if (!dm) { dm = new Map(); defectDetMap.set(k, dm); }
        const pcs = Number(d.pcs) || 0;
        const badMtr = Number(d.badMtr) || 0;
        const chkMtr = Number(d.chkMtr) || 0;
        for (const tg of tags) {
          ts.add(tg);
          const cur = dm.get(tg) || { pcs: 0, badMtr: 0, chkMtr: 0 };
          cur.pcs += pcs; cur.badMtr += badMtr; cur.chkMtr += chkMtr;
          dm.set(tg, cur);
        }
      }
    };
    ingestDefects('PCC', pccDmgRows);
    ingestDefects('CIC', cicDmgRows);

    const pccInwMap = new Map();
    for (const iw of vciInwRows) pccInwMap.set(makeKey(iw.lotNo, iw.designNo), iw);
    const cicInwMap = new Map();
    for (const iw of cfiInwRows) cicInwMap.set(makeKey(iw.lotNo, iw.designNo), iw);

    const lotTotalChkMap = new Map();
    const addToLotCum = (src, list) => {
      for (const c of list) {
        const ck = `${src}|${makeKey(c.lotNo, c.designNo)}`;
        const cur = lotTotalChkMap.get(ck) || { chkMtr: 0, chkInwMtr: 0, chkRollCount: 0 };
        cur.chkMtr += Number(c.chkMtr) || 0;
        cur.chkInwMtr += Number(c.chkInwMtr) || 0;
        cur.chkRollCount += Number(c.chkRollCount) || 0;
        lotTotalChkMap.set(ck, cur);
      }
    };
    addToLotCum('PCC', pccChkRows);
    addToLotCum('CIC', cicChkRows);

    const rows = [];
    const seenPccInw = new Set();
    const seenCicInw = new Set();
    const orgSet = new Set(), yearSet = new Set(), inwTypeSet = new Set();
    const vendorSet = new Set(), checkerSet = new Set(), buyerSet = new Set(), merchSet = new Set();
    const defectTagCounts = new Map();

    const track = (r) => {
      if (r.orgSh) orgSet.add(r.orgSh);
      if (r.yearId) yearSet.add(r.yearId);
      if (r.inwType) inwTypeSet.add(r.inwType);
      if (r.vendorName) vendorSet.add(r.vendorName);
      if (r.checkerName) checkerSet.add(r.checkerName);
      if (r.buyerName) buyerSet.add(r.buyerName);
      if (r.merchandiser) merchSet.add(r.merchandiser);
      for (const tg of r.defectTags) defectTagCounts.set(tg, (defectTagCounts.get(tg) || 0) + 1);
    };

    for (const chk of pccChkRows) {
      const k = makeKey(chk.lotNo, chk.designNo);
      seenPccInw.add(k);
      const r = normalizeLotRow({
        src: 'PCC', grp: chk.grp, machineType: chk.machineType, key: k,
        inw: pccInwMap.get(k) || null, chk, bpByDesign, defectMap, defectDetMap, lotTotalChkMap, isPeriodMode: false
      });
      track(r); rows.push(r);
    }
    for (const inw of vciInwRows) {
      const k = makeKey(inw.lotNo, inw.designNo);
      if (seenPccInw.has(k)) continue;
      const r = normalizeLotRow({
        src: 'PCC', grp: 'GREY', machineType: 'UNASSIGNED', key: k,
        inw, chk: null, bpByDesign, defectMap, defectDetMap, lotTotalChkMap, isPeriodMode: false
      });
      track(r); rows.push(r);
    }
    for (const chk of cicChkRows) {
      const k = makeKey(chk.lotNo, chk.designNo);
      seenCicInw.add(k);
      const r = normalizeLotRow({
        src: 'CIC', grp: chk.grp, machineType: chk.machineType, key: k,
        inw: cicInwMap.get(k) || null, chk, bpByDesign, defectMap, defectDetMap, lotTotalChkMap, isPeriodMode: false
      });
      track(r); rows.push(r);
    }
    for (const inw of cfiInwRows) {
      const k = makeKey(inw.lotNo, inw.designNo);
      if (seenCicInw.has(k)) continue;
      const r = normalizeLotRow({
        src: 'CIC', grp: 'FINISHED', machineType: 'UNASSIGNED', key: k,
        inw, chk: null, bpByDesign, defectMap, defectDetMap, lotTotalChkMap, isPeriodMode: false
      });
      track(r); rows.push(r);
    }

    rows.sort((a, b) => (b._sortDate || '').localeCompare(a._sortDate || '') || b.chkMtr - a.chkMtr);

    return {
      rows,
      pccInwMap,
      cicInwMap,
      lotTotalChkMap,
      bpByDesign,
      loadMs: Date.now() - t0,
      options: {
        divisions: Array.from(orgSet).sort(),
        years: Array.from(yearSet).sort((a, b) => b.localeCompare(a)),
        inwTypes: Array.from(inwTypeSet).sort((a, b) => a.localeCompare(b)),
        vendors: Array.from(vendorSet).sort((a, b) => a.localeCompare(b)),
        checkers: Array.from(checkerSet).sort((a, b) => a.localeCompare(b)),
        buyers: Array.from(buyerSet).sort((a, b) => a.localeCompare(b)),
        merchandisers: Array.from(merchSet).sort((a, b) => a.localeCompare(b)),
        defects: Array.from(defectTagCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 60).map(([tag, count]) => ({ tag, count }))
      }
    };
  }, forceRefresh);
}

/**
 * Exact piece-grouped activity inside [fromDate, toDate] (+ optional fromTime/toTime HH:MM)
 * grouped by (Lotno, DesignNo, Group, MachineType, TableNo, Checker, InwType, ChkHour).
 * Powers EXACT:
 *  - Grey / Unwash / Finished split
 *  - Table vs Roll Machine vs Not Assigned split
 *  - Hour-by-hour output ("from time to time")
 *  - Per-checker exact meters & hourly breakdown
 */
async function loadActivitySlices(fromDate, toDate, snap, forceRefresh = false) {
  const today = getServerTodayIso();
  const isLive = !toDate || toDate >= today;
  const freshMs = isLive ? VI_TODAY_FRESH_MS : VI_FRESH_MS;
  const staleMs = isLive ? VI_TODAY_STALE_MS : VI_STALE_MS;
  const key = `vendorInsp:act:v3:${fromDate}:${toDate}`;

  return fetchWithDedupe(key, freshMs, staleMs, async () => {
    const t0 = Date.now();
    const params = { dtFrom: fromDate, dtToEx: addDaysIso(toDate, 1) };
    const whereClause = `LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id' AND LTRIM(RTRIM(ISNULL(Org_sh, ''))) <> 'Org_sh' AND chkdt >= @dtFrom AND chkdt < @dtToEx`;

    const [pccRows, cicRows, pccDmg, cicDmg] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${PCC_GROUP_SQL} AS grp,
          ${PCC_MACHINE_SQL} AS machineType,
          LTRIM(RTRIM(ISNULL(Tableno, ''))) AS tableNo,
          LTRIM(RTRIM(ISNULL(checker, ''))) AS checkerName,
          LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS vendorName,
          CONVERT(varchar(10), chkdt, 120) AS chkDate,
          DATEPART(HOUR, Sdate) AS chkHour,
          MIN(CONVERT(varchar(5), Sdate, 108)) AS minTime,
          MAX(CONVERT(varchar(5), Sdate, 108)) AS maxTime,
          COUNT(*) AS chkPcs,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(inw_mtr, 0)) AS chkInwMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN ISNULL(Sh_Ex, 0) ELSE 0 END) AS shortMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN -ISNULL(Sh_Ex, 0) ELSE 0 END) AS excessMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shExNet,
          SUM(CASE WHEN ISNULL(delivery, 0) = 1 THEN ISNULL(okmtr, 0) ELSE 0 END) AS dlyOkMtr,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS stkOkMtr,
          SUM(ISNULL(Points, 0)) AS totalPoints,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-') THEN 1 ELSE 0 END) AS defectPcs
        FROM Dinesh_Weaving_ERP.dbo.Production_Cloth_Chk
        WHERE ${whereClause}
        GROUP BY
          LTRIM(RTRIM(ISNULL(Lotno, ''))),
          LTRIM(RTRIM(ISNULL(DesignNo, ''))),
          ${PCC_GROUP_SQL},
          ${PCC_MACHINE_SQL},
          LTRIM(RTRIM(ISNULL(Tableno, ''))),
          LTRIM(RTRIM(ISNULL(checker, ''))),
          LTRIM(RTRIM(ISNULL(Inw_type, ''))),
          LTRIM(RTRIM(ISNULL(Org_sh, ''))),
          LTRIM(RTRIM(ISNULL(year_id, ''))),
          LTRIM(RTRIM(ISNULL(yname, ''))),
          CONVERT(varchar(10), chkdt, 120),
          DATEPART(HOUR, Sdate)
      `, params),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${CIC_GROUP_SQL} AS grp,
          ${CIC_MACHINE_SQL} AS machineType,
          LTRIM(RTRIM(ISNULL(Tabel_No, ''))) AS tableNo,
          LTRIM(RTRIM(ISNULL(checker, ''))) AS checkerName,
          LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS vendorName,
          CONVERT(varchar(10), chkdt, 120) AS chkDate,
          DATEPART(HOUR, Sdate) AS chkHour,
          MIN(CONVERT(varchar(5), Sdate, 108)) AS minTime,
          MAX(CONVERT(varchar(5), Sdate, 108)) AS maxTime,
          COUNT(*) AS chkPcs,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(inw_mtr, 0)) AS chkInwMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN ISNULL(Sh_Ex, 0) ELSE 0 END) AS shortMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN -ISNULL(Sh_Ex, 0) ELSE 0 END) AS excessMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shExNet,
          SUM(CASE WHEN ISNULL(delivery, 0) = 1 THEN ISNULL(okmtr, 0) ELSE 0 END) AS dlyOkMtr,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS stkOkMtr,
          SUM(ISNULL(Points, 0)) AS totalPoints,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-') THEN 1 ELSE 0 END) AS defectPcs
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE ${whereClause}
        GROUP BY
          LTRIM(RTRIM(ISNULL(Lotno, ''))),
          LTRIM(RTRIM(ISNULL(DesignNo, ''))),
          ${CIC_GROUP_SQL},
          ${CIC_MACHINE_SQL},
          LTRIM(RTRIM(ISNULL(Tabel_No, ''))),
          LTRIM(RTRIM(ISNULL(checker, ''))),
          LTRIM(RTRIM(ISNULL(Inw_type, ''))),
          LTRIM(RTRIM(ISNULL(Org_sh, ''))),
          LTRIM(RTRIM(ISNULL(year_id, ''))),
          LTRIM(RTRIM(ISNULL(yname, ''))),
          CONVERT(varchar(10), chkdt, 120),
          DATEPART(HOUR, Sdate)
      `, params),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${PCC_GROUP_SQL} AS grp,
          LTRIM(RTRIM(ISNULL(damage, ''))) AS damage,
          COUNT(*) AS pcs,
          SUM(ISNULL(Rtn_mtr, 0) + ISNULL(BitMtr, 0)) AS badMtr,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr
        FROM Dinesh_Weaving_ERP.dbo.Production_Cloth_Chk
        WHERE ${whereClause} AND LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-')
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), ${PCC_GROUP_SQL}, LTRIM(RTRIM(ISNULL(damage, '')))
      `, params),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${CIC_GROUP_SQL} AS grp,
          LTRIM(RTRIM(ISNULL(damage, ''))) AS damage,
          COUNT(*) AS pcs,
          SUM(ISNULL(Rtn_mtr, 0) + ISNULL(BitMtr, 0)) AS badMtr,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE ${whereClause} AND LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-')
        GROUP BY LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))), ${CIC_GROUP_SQL}, LTRIM(RTRIM(ISNULL(damage, '')))
      `, params)
    ]);

    const defectMap = new Map();
    const defectDetMap = new Map();
    const ingest = (src, list) => {
      for (const d of list) {
        const k = `${src}|${d.grp}|${makeKey(d.lotNo, d.designNo)}`;
        const tags = parseDefectTags(d.damage);
        if (!tags.length) continue;
        let ts = defectMap.get(k);
        if (!ts) { ts = new Set(); defectMap.set(k, ts); }
        let dm = defectDetMap.get(k);
        if (!dm) { dm = new Map(); defectDetMap.set(k, dm); }
        for (const tg of tags) {
          ts.add(tg);
          const cur = dm.get(tg) || { pcs: 0, badMtr: 0, chkMtr: 0 };
          cur.pcs += Number(d.pcs) || 0;
          cur.badMtr += Number(d.badMtr) || 0;
          cur.chkMtr += Number(d.chkMtr) || 0;
          dm.set(tg, cur);
        }
      }
    };
    ingest('PCC', pccDmg);
    ingest('CIC', cicDmg);

    const slices = [];
    const enrich = (src, r) => {
      const k = makeKey(r.lotNo, r.designNo);
      const inw = (src === 'CIC' ? snap.cicInwMap.get(k) : snap.pccInwMap.get(k)) || null;
      const dnUp = cleanStr(r.designNo).toUpperCase();
      const bpList = snap.bpByDesign.get(cleanStr(r.designNo)) || snap.bpByDesign.get(dnUp) || null;
      const bp = bpList && bpList[0] ? bpList[0] : null;
      const checkerName = cleanDash(r.checkerName);
      const tableNo = cleanDash(r.tableNo);
      const vendorName = cleanStr(inw?.vendorName || r.vendorName) || 'Unknown Vendor';
      const inwType = cleanStr(inw?.inwType || r.inwType) || (src === 'CIC' ? 'Process Inward' : 'Vendor');
      const orgSh = cleanStr(inw?.orgSh || r.orgSh) || (dnUp.startsWith('MTM') ? 'MTM' : 'DEPL');
      const dfKey = `${src}|${r.grp}|${k}`;
      const hr = Number(r.chkHour);
      return {
        src,
        group: r.grp,
        machineType: r.machineType,
        stationGroup: classifyStationGroupJs(tableNo),
        tableNo: tableNo || 'Not Assigned',
        rawTableNo: tableNo,
        checkerName: checkerName || 'Unassigned',
        rawChecker: checkerName,
        isDirect: isDirectChecker(checkerName, r.inwType),
        inwType,
        orgSh,
        yearId: cleanStr(r.yearId || inw?.yearId),
        lotNo: cleanStr(r.lotNo),
        designNo: cleanStr(r.designNo),
        vendorName,
        vOrder: cleanDash(inw?.vOrder),
        dcNo: cleanDash(inw?.dcNo),
        inwDate: inw?.inwDate || '',
        buyerName: bp ? cleanStr(bp.pnam) : '',
        merchandiser: bp ? cleanStr(bp.Merchandiser) : '',
        chkDate: r.chkDate || '',
        chkHour: Number.isInteger(hr) && hr >= 0 && hr <= 23 ? hr : 0,
        minTime: cleanStr(r.minTime),
        maxTime: cleanStr(r.maxTime),
        chkPcs: Number(r.chkPcs) || 0,
        chkMtr: Number(r.chkMtr) || 0,
        chkInwMtr: Number(r.chkInwMtr) || 0,
        okMtr: Number(r.okMtr) || 0,
        rtnMtr: Number(r.rtnMtr) || 0,
        bitMtr: Number(r.bitMtr) || 0,
        shortMtr: Number(r.shortMtr) || 0,
        excessMtr: Number(r.excessMtr) || 0,
        shExNet: Number(r.shExNet) || 0,
        dlyOkMtr: Number(r.dlyOkMtr) || 0,
        stkOkMtr: Number(r.stkOkMtr) || 0,
        totalPoints: Number(r.totalPoints) || 0,
        defectPcs: Number(r.defectPcs) || 0,
        defectTags: defectMap.has(dfKey) ? Array.from(defectMap.get(dfKey)) : [],
        _dnUp: dnUp,
        _key: k,
        _searchHay: `${r.designNo} ${r.lotNo} ${inw?.vOrder || ''} ${inw?.dcNo || ''} ${vendorName} ${checkerName} ${tableNo}`.toLowerCase()
      };
    };

    for (const r of pccRows) slices.push(enrich('PCC', r));
    for (const r of cicRows) slices.push(enrich('CIC', r));

    return { slices, defectDetMap, loadMs: Date.now() - t0 };
  }, forceRefresh);
}

/**
 * Exact minute-filtered slice loader when user specifies From Time / To Time (e.g. 09:30 to 12:30).
 */
async function loadExactTimeWindowSlices(fromDate, toDate, fromTime, toTime, snap, forceRefresh = false) {
  const key = `vendorInsp:tw:v3:${fromDate}:${toDate}:${fromTime || '00:00'}:${toTime || '23:59'}`;
  return fetchWithDedupe(key, VI_TODAY_FRESH_MS, VI_TODAY_STALE_MS, async () => {
    const t0 = Date.now();
    const params = { dtFrom: fromDate, dtToEx: addDaysIso(toDate, 1) };
    const conds = [
      "LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'",
      "LTRIM(RTRIM(ISNULL(Org_sh, ''))) <> 'Org_sh'",
      'chkdt >= @dtFrom',
      'chkdt < @dtToEx'
    ];
    if (fromTime) { params.ft = fromTime; conds.push('CONVERT(varchar(5), Sdate, 108) >= @ft'); }
    if (toTime) { params.tt = toTime; conds.push('CONVERT(varchar(5), Sdate, 108) <= @tt'); }
    const whereClause = conds.join(' AND ');

    const [pccRows, cicRows] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${PCC_GROUP_SQL} AS grp,
          ${PCC_MACHINE_SQL} AS machineType,
          LTRIM(RTRIM(ISNULL(Tableno, ''))) AS tableNo,
          LTRIM(RTRIM(ISNULL(checker, ''))) AS checkerName,
          LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS vendorName,
          CONVERT(varchar(10), chkdt, 120) AS chkDate,
          DATEPART(HOUR, Sdate) AS chkHour,
          MIN(CONVERT(varchar(5), Sdate, 108)) AS minTime,
          MAX(CONVERT(varchar(5), Sdate, 108)) AS maxTime,
          COUNT(*) AS chkPcs,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(inw_mtr, 0)) AS chkInwMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN ISNULL(Sh_Ex, 0) ELSE 0 END) AS shortMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN -ISNULL(Sh_Ex, 0) ELSE 0 END) AS excessMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shExNet,
          SUM(CASE WHEN ISNULL(delivery, 0) = 1 THEN ISNULL(okmtr, 0) ELSE 0 END) AS dlyOkMtr,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS stkOkMtr,
          SUM(ISNULL(Points, 0)) AS totalPoints,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-') THEN 1 ELSE 0 END) AS defectPcs
        FROM Dinesh_Weaving_ERP.dbo.Production_Cloth_Chk
        WHERE ${whereClause}
        GROUP BY
          LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))),
          ${PCC_GROUP_SQL}, ${PCC_MACHINE_SQL},
          LTRIM(RTRIM(ISNULL(Tableno, ''))), LTRIM(RTRIM(ISNULL(checker, ''))),
          LTRIM(RTRIM(ISNULL(Inw_type, ''))), LTRIM(RTRIM(ISNULL(Org_sh, ''))),
          LTRIM(RTRIM(ISNULL(year_id, ''))), LTRIM(RTRIM(ISNULL(yname, ''))),
          CONVERT(varchar(10), chkdt, 120), DATEPART(HOUR, Sdate)
      `, params),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
          ${CIC_GROUP_SQL} AS grp,
          ${CIC_MACHINE_SQL} AS machineType,
          LTRIM(RTRIM(ISNULL(Tabel_No, ''))) AS tableNo,
          LTRIM(RTRIM(ISNULL(checker, ''))) AS checkerName,
          LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(yname, ''))) AS vendorName,
          CONVERT(varchar(10), chkdt, 120) AS chkDate,
          DATEPART(HOUR, Sdate) AS chkHour,
          MIN(CONVERT(varchar(5), Sdate, 108)) AS minTime,
          MAX(CONVERT(varchar(5), Sdate, 108)) AS maxTime,
          COUNT(*) AS chkPcs,
          SUM(ISNULL(Chk_Mtr, 0)) AS chkMtr,
          SUM(ISNULL(inw_mtr, 0)) AS chkInwMtr,
          SUM(ISNULL(okmtr, 0)) AS okMtr,
          SUM(ISNULL(Rtn_mtr, 0)) AS rtnMtr,
          SUM(ISNULL(BitMtr, 0)) AS bitMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) > 0 THEN ISNULL(Sh_Ex, 0) ELSE 0 END) AS shortMtr,
          SUM(CASE WHEN ISNULL(Sh_Ex, 0) < 0 THEN -ISNULL(Sh_Ex, 0) ELSE 0 END) AS excessMtr,
          SUM(ISNULL(Sh_Ex, 0)) AS shExNet,
          SUM(CASE WHEN ISNULL(delivery, 0) = 1 THEN ISNULL(okmtr, 0) ELSE 0 END) AS dlyOkMtr,
          SUM(CASE WHEN ISNULL(delivery, 0) = 0 THEN ISNULL(okmtr, 0) ELSE 0 END) AS stkOkMtr,
          SUM(ISNULL(Points, 0)) AS totalPoints,
          SUM(CASE WHEN LTRIM(RTRIM(ISNULL(damage, ''))) NOT IN ('', '-') THEN 1 ELSE 0 END) AS defectPcs
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE ${whereClause}
        GROUP BY
          LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(DesignNo, ''))),
          ${CIC_GROUP_SQL}, ${CIC_MACHINE_SQL},
          LTRIM(RTRIM(ISNULL(Tabel_No, ''))), LTRIM(RTRIM(ISNULL(checker, ''))),
          LTRIM(RTRIM(ISNULL(Inw_type, ''))), LTRIM(RTRIM(ISNULL(Org_sh, ''))),
          LTRIM(RTRIM(ISNULL(year_id, ''))), LTRIM(RTRIM(ISNULL(yname, ''))),
          CONVERT(varchar(10), chkdt, 120), DATEPART(HOUR, Sdate)
      `, params)
    ]);

    const slices = [];
    const enrich = (src, r) => {
      const k = makeKey(r.lotNo, r.designNo);
      const inw = (src === 'CIC' ? snap.cicInwMap.get(k) : snap.pccInwMap.get(k)) || null;
      const dnUp = cleanStr(r.designNo).toUpperCase();
      const bpList = snap.bpByDesign.get(cleanStr(r.designNo)) || snap.bpByDesign.get(dnUp) || null;
      const bp = bpList && bpList[0] ? bpList[0] : null;
      const checkerName = cleanDash(r.checkerName);
      const tableNo = cleanDash(r.tableNo);
      const vendorName = cleanStr(inw?.vendorName || r.vendorName) || 'Unknown Vendor';
      const inwType = cleanStr(inw?.inwType || r.inwType) || (src === 'CIC' ? 'Process Inward' : 'Vendor');
      const orgSh = cleanStr(inw?.orgSh || r.orgSh) || (dnUp.startsWith('MTM') ? 'MTM' : 'DEPL');
      const hr = Number(r.chkHour);
      return {
        src,
        group: r.grp,
        machineType: r.machineType,
        stationGroup: classifyStationGroupJs(tableNo),
        tableNo: tableNo || 'Not Assigned',
        rawTableNo: tableNo,
        checkerName: checkerName || 'Unassigned',
        rawChecker: checkerName,
        isDirect: isDirectChecker(checkerName, r.inwType),
        inwType, orgSh,
        yearId: cleanStr(r.yearId || inw?.yearId),
        lotNo: cleanStr(r.lotNo),
        designNo: cleanStr(r.designNo),
        vendorName,
        vOrder: cleanDash(inw?.vOrder),
        dcNo: cleanDash(inw?.dcNo),
        inwDate: inw?.inwDate || '',
        buyerName: bp ? cleanStr(bp.pnam) : '',
        merchandiser: bp ? cleanStr(bp.Merchandiser) : '',
        chkDate: r.chkDate || '',
        chkHour: Number.isInteger(hr) && hr >= 0 && hr <= 23 ? hr : 0,
        minTime: cleanStr(r.minTime),
        maxTime: cleanStr(r.maxTime),
        chkPcs: Number(r.chkPcs) || 0,
        chkMtr: Number(r.chkMtr) || 0,
        chkInwMtr: Number(r.chkInwMtr) || 0,
        okMtr: Number(r.okMtr) || 0,
        rtnMtr: Number(r.rtnMtr) || 0,
        bitMtr: Number(r.bitMtr) || 0,
        shortMtr: Number(r.shortMtr) || 0,
        excessMtr: Number(r.excessMtr) || 0,
        shExNet: Number(r.shExNet) || 0,
        dlyOkMtr: Number(r.dlyOkMtr) || 0,
        stkOkMtr: Number(r.stkOkMtr) || 0,
        totalPoints: Number(r.totalPoints) || 0,
        defectPcs: Number(r.defectPcs) || 0,
        defectTags: [],
        _dnUp: dnUp,
        _key: k,
        _searchHay: `${r.designNo} ${r.lotNo} ${inw?.vOrder || ''} ${inw?.dcNo || ''} ${vendorName} ${checkerName} ${tableNo}`.toLowerCase()
      };
    };
    for (const r of pccRows) slices.push(enrich('PCC', r));
    for (const r of cicRows) slices.push(enrich('CIC', r));
    return { slices, defectDetMap: new Map(), loadMs: Date.now() - t0 };
  }, forceRefresh);
}

/**
 * Rolls up fine-grained activity slices into lot rows (keyed by src|group|lot|design)
 * keeping EXACT sums of tableMtr, rollMtr, unassignedMtr, pcs, ok, rtn, bit, short, excess.
 */
function rollupSlicesToLots(slices, snap) {
  const map = new Map();
  for (const s of slices) {
    const lk = `${s.src}|${s.group}|${s._key}`;
    let g = map.get(lk);
    if (!g) {
      g = {
        src: s.src,
        group: s.group,
        key: s._key,
        lotNo: s.lotNo,
        designNo: s.designNo,
        orgSh: s.orgSh,
        yearId: s.yearId,
        inwType: s.inwType,
        vendorName: s.vendorName,
        checkerSet: new Set(),
        tableSet: new Set(),
        machineSet: new Set(),
        firstChkDate: s.chkDate,
        lastChkDate: s.chkDate,
        chkPcs: 0, chkMtr: 0, chkInwMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0,
        shortMtr: 0, excessMtr: 0, shExNet: 0, dlyOkMtr: 0, stkOkMtr: 0,
        totalPoints: 0, defectPcs: 0,
        tableMtr: 0, rollMtr: 0, unassignedMtr: 0,
        minTime: s.minTime, maxTime: s.maxTime,
        defectSet: new Set(),
        hasDirect: false
      };
      map.set(lk, g);
    }
    if (s.rawChecker) g.checkerSet.add(s.rawChecker);
    if (s.rawTableNo) g.tableSet.add(s.rawTableNo);
    g.machineSet.add(s.machineType);
    if (s.isDirect) g.hasDirect = true;
    if (s.chkDate && (!g.firstChkDate || s.chkDate < g.firstChkDate)) g.firstChkDate = s.chkDate;
    if (s.chkDate && (!g.lastChkDate || s.chkDate > g.lastChkDate)) g.lastChkDate = s.chkDate;
    if (s.minTime && (!g.minTime || s.minTime < g.minTime)) g.minTime = s.minTime;
    if (s.maxTime && (!g.maxTime || s.maxTime > g.maxTime)) g.maxTime = s.maxTime;
    g.chkPcs += s.chkPcs;
    g.chkMtr += s.chkMtr;
    g.chkInwMtr += s.chkInwMtr;
    g.okMtr += s.okMtr;
    g.rtnMtr += s.rtnMtr;
    g.bitMtr += s.bitMtr;
    g.shortMtr += s.shortMtr;
    g.excessMtr += s.excessMtr;
    g.shExNet += s.shExNet;
    g.dlyOkMtr += s.dlyOkMtr;
    g.stkOkMtr += s.stkOkMtr;
    g.totalPoints += s.totalPoints;
    g.defectPcs += s.defectPcs;
    if (s.machineType === 'TABLE') g.tableMtr += s.chkMtr;
    else if (s.machineType === 'ROLL') g.rollMtr += s.chkMtr;
    else g.unassignedMtr += s.chkMtr;
    for (const tg of (s.defectTags || [])) g.defectSet.add(tg);
  }

  const out = [];
  for (const g of map.values()) {
    const inw = (g.src === 'CIC' ? snap.cicInwMap.get(g.key) : snap.pccInwMap.get(g.key)) || null;
    const dominantMachine = g.machineSet.size === 1
      ? Array.from(g.machineSet)[0]
      : (g.rollMtr >= g.tableMtr && g.rollMtr >= g.unassignedMtr ? 'ROLL' : (g.tableMtr >= g.unassignedMtr ? 'TABLE' : 'UNASSIGNED'));
    const tblList = Array.from(g.tableSet);
    const chkList = Array.from(g.checkerSet);
    const defectMap = new Map([[`${g.src}|${g.group}|${g.key}`, g.defectSet]]);
    const r = normalizeLotRow({
      src: g.src,
      grp: g.group,
      machineType: dominantMachine,
      key: g.key,
      inw,
      chk: {
        lotNo: g.lotNo, designNo: g.designNo, orgSh: g.orgSh, yearId: g.yearId,
        inwType: g.hasDirect ? 'Direct Checking' : g.inwType, vendorName: g.vendorName,
        checkerName: chkList.length > 2 ? `${chkList[0]} +${chkList.length - 1}` : chkList.join(', '),
        tableNo: tblList.length > 2 ? `${tblList[0]} +${tblList.length - 1}` : tblList.join(', '),
        firstChkDate: g.firstChkDate, lastChkDate: g.lastChkDate,
        chkPcs: g.chkPcs, chkRollCount: g.chkPcs,
        chkMtr: g.chkMtr, chkInwMtr: g.chkInwMtr, okMtr: g.okMtr,
        rtnMtr: g.rtnMtr, bitMtr: g.bitMtr, shortMtr: g.shortMtr, excessMtr: g.excessMtr,
        shExNet: g.shExNet, dlyOkMtr: g.dlyOkMtr, stkOkMtr: g.stkOkMtr,
        totalPoints: g.totalPoints, defectPcs: g.defectPcs,
        tableMtr: round2(g.tableMtr), rollMtr: round2(g.rollMtr), unassignedMtr: round2(g.unassignedMtr)
      },
      bpByDesign: snap.bpByDesign,
      defectMap,
      defectDetMap: null,
      lotTotalChkMap: snap.lotTotalChkMap,
      isPeriodMode: true
    });
    r.machineTypes = Array.from(g.machineSet);
    r.checkerList = chkList;
    r.tableList = tblList;
    r.timeSpan = (g.minTime && g.maxTime) ? (g.minTime === g.maxTime ? g.minTime : `${g.minTime}–${g.maxTime}`) : '';
    out.push(r);
  }
  return out;
}

function summarizeRows(rows) {
  const s = {
    lots: rows.length,
    checkedLots: 0, partialLots: 0, uncheckedLots: 0,
    inwPcs: 0, inwMtr: 0, chkPcs: 0, chkMtr: 0, unchkMtr: 0,
    okMtr: 0, rtnMtr: 0, bitMtr: 0, rejMtr: 0,
    shortMtr: 0, excessMtr: 0, dlyOkMtr: 0, stkOkMtr: 0,
    totalPoints: 0, defectPcs: 0,
    tableMtr: 0, rollMtr: 0, unassignedMtr: 0,
    uniqueDesigns: 0, uniqueVendors: 0
  };
  const dn = new Set(), vn = new Set(), seenInw = new Set();
  for (const r of rows) {
    if (r.statusCode === 'CHECKED') s.checkedLots += 1;
    else if (r.statusCode === 'PARTIAL') s.partialLots += 1;
    else s.uncheckedLots += 1;
    const ik = `${r.src}|${r.lotNo}|${r.designNo}`;
    if (!seenInw.has(ik)) {
      seenInw.add(ik);
      s.inwPcs += r.inwPcs;
      s.inwMtr += r.inwMtr;
      s.unchkMtr += r.unchkMtr;
    }
    s.chkPcs += r.chkPcs;
    s.chkMtr += r.chkMtr;
    s.okMtr += r.okMtr;
    s.rtnMtr += r.rtnMtr;
    s.bitMtr += r.bitMtr;
    s.rejMtr += r.rejMtr;
    s.shortMtr += r.shortMtr;
    s.excessMtr += r.excessMtr;
    s.dlyOkMtr += r.dlyOkMtr;
    s.stkOkMtr += r.stkOkMtr;
    s.totalPoints += r.totalPoints;
    s.defectPcs += r.defectPcs;
    s.tableMtr += Number(r.tableMtr) || 0;
    s.rollMtr += Number(r.rollMtr) || 0;
    s.unassignedMtr += Number(r.unassignedMtr) || 0;
    if (r.designNo && r.designNo !== '-') dn.add(r.designNo);
    if (r.vendorName) vn.add(r.vendorName);
  }
  for (const k of ['inwMtr', 'chkMtr', 'unchkMtr', 'okMtr', 'rtnMtr', 'bitMtr', 'rejMtr', 'shortMtr', 'excessMtr', 'dlyOkMtr', 'stkOkMtr', 'totalPoints', 'tableMtr', 'rollMtr', 'unassignedMtr']) {
    s[k] = round2(s[k]);
  }
  s.uniqueDesigns = dn.size;
  s.uniqueVendors = vn.size;
  s.passPct = s.chkMtr > 0.01 ? round2((s.okMtr / s.chkMtr) * 100) : 0;
  s.rejPct = s.chkMtr > 0.01 ? round2((s.rejMtr / s.chkMtr) * 100) : 0;
  s.chkCovPct = s.inwMtr > 0.01 ? round2(Math.min(100, (s.chkMtr / s.inwMtr) * 100)) : 0;
  s.ptsPer100 = s.chkMtr > 0.01 && s.totalPoints > 0 ? round2((s.totalPoints / s.chkMtr) * 100) : 0;
  return s;
}

function buildMachineSummaryFromSlices(slices) {
  const res = {};
  for (const m of MACHINE_ORDER) {
    res[m] = {
      key: m, label: MACHINE_META[m].label,
      pcs: 0, chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0, rejMtr: 0,
      lots: new Set(), machines: new Set(), checkers: new Set(),
      greyMtr: 0, unwashMtr: 0, finishedMtr: 0
    };
  }
  let totalMtr = 0;
  for (const s of slices) {
    const b = res[s.machineType] || res.UNASSIGNED;
    b.pcs += s.chkPcs;
    b.chkMtr += s.chkMtr;
    b.okMtr += s.okMtr;
    b.rtnMtr += s.rtnMtr;
    b.bitMtr += s.bitMtr;
    b.rejMtr += s.rtnMtr + s.bitMtr;
    b.lots.add(`${s.src}|${s._key}`);
    if (s.rawTableNo) b.machines.add(s.rawTableNo);
    if (s.rawChecker) b.checkers.add(s.rawChecker);
    if (s.group === 'GREY') b.greyMtr += s.chkMtr;
    else if (s.group === 'UNWASH') b.unwashMtr += s.chkMtr;
    else b.finishedMtr += s.chkMtr;
    totalMtr += s.chkMtr;
  }
  const out = {};
  for (const m of MACHINE_ORDER) {
    const b = res[m];
    const chkMtr = round2(b.chkMtr);
    out[m] = {
      key: m, label: b.label,
      lots: b.lots.size,
      pcs: b.pcs,
      chkMtr,
      okMtr: round2(b.okMtr),
      rtnMtr: round2(b.rtnMtr),
      bitMtr: round2(b.bitMtr),
      rejMtr: round2(b.rejMtr),
      passPct: chkMtr > 0.01 ? round2((b.okMtr / b.chkMtr) * 100) : 0,
      rejPct: chkMtr > 0.01 ? round2((b.rejMtr / b.chkMtr) * 100) : 0,
      sharePct: totalMtr > 0.01 ? round2((b.chkMtr / totalMtr) * 100) : 0,
      machinesCount: b.machines.size,
      checkersCount: b.checkers.size,
      greyMtr: round2(b.greyMtr),
      unwashMtr: round2(b.unwashMtr),
      finishedMtr: round2(b.finishedMtr)
    };
  }
  return out;
}

function buildHourlyBreakdown(slices) {
  const map = new Map();
  for (const s of slices) {
    const h = s.chkHour;
    let b = map.get(h);
    if (!b) {
      b = {
        hour: h,
        label: formatHourRange(h),
        pcs: 0, chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0, rejMtr: 0,
        tableMtr: 0, rollMtr: 0, unassignedMtr: 0,
        greyMtr: 0, unwashMtr: 0, finishedMtr: 0,
        lots: new Set(), checkers: new Set(), tables: new Set()
      };
      map.set(h, b);
    }
    b.pcs += s.chkPcs;
    b.chkMtr += s.chkMtr;
    b.okMtr += s.okMtr;
    b.rtnMtr += s.rtnMtr;
    b.bitMtr += s.bitMtr;
    b.rejMtr += s.rtnMtr + s.bitMtr;
    if (s.machineType === 'TABLE') b.tableMtr += s.chkMtr;
    else if (s.machineType === 'ROLL') b.rollMtr += s.chkMtr;
    else b.unassignedMtr += s.chkMtr;
    if (s.group === 'GREY') b.greyMtr += s.chkMtr;
    else if (s.group === 'UNWASH') b.unwashMtr += s.chkMtr;
    else b.finishedMtr += s.chkMtr;
    b.lots.add(`${s.src}|${s._key}`);
    if (s.rawChecker) b.checkers.add(s.rawChecker);
    if (s.rawTableNo) b.tables.add(s.rawTableNo);
  }
  return Array.from(map.values())
    .sort((a, b) => a.hour - b.hour)
    .map(b => ({
      hour: b.hour,
      label: b.label,
      pcs: b.pcs,
      chkMtr: round2(b.chkMtr),
      okMtr: round2(b.okMtr),
      rtnMtr: round2(b.rtnMtr),
      bitMtr: round2(b.bitMtr),
      rejMtr: round2(b.rejMtr),
      passPct: b.chkMtr > 0.01 ? round2((b.okMtr / b.chkMtr) * 100) : 0,
      tableMtr: round2(b.tableMtr),
      rollMtr: round2(b.rollMtr),
      unassignedMtr: round2(b.unassignedMtr),
      greyMtr: round2(b.greyMtr),
      unwashMtr: round2(b.unwashMtr),
      finishedMtr: round2(b.finishedMtr),
      lotsCount: b.lots.size,
      checkersCount: b.checkers.size,
      tablesCount: b.tables.size
    }));
}

function buildCheckerBreakdown(slices, sortBy = 'chk_desc') {
  const map = new Map();
  for (const s of slices) {
    const k = s.checkerName || 'Unassigned';
    let g = map.get(k);
    if (!g) {
      g = {
        key: k, label: k,
        isDirect: s.isDirect,
        groups: new Set(), machineTypes: new Set(), tables: new Set(),
        lots: new Set(), designs: new Set(), vendors: new Set(),
        activeHours: new Set(),
        firstTime: s.minTime, lastTime: s.maxTime,
        pcs: 0, chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0, rejMtr: 0,
        shortMtr: 0, excessMtr: 0, defectPcs: 0,
        tableMtr: 0, rollMtr: 0, unassignedMtr: 0,
        greyMtr: 0, unwashMtr: 0, finishedMtr: 0,
        hourlyMap: {},
        lastDate: s.chkDate
      };
      map.set(k, g);
    }
    if (!s.isDirect) g.isDirect = false;
    g.groups.add(s.group);
    g.machineTypes.add(s.machineType);
    if (s.rawTableNo) g.tables.add(s.rawTableNo);
    g.lots.add(`${s.src}|${s._key}`);
    if (s.designNo) g.designs.add(s.designNo);
    if (s.vendorName) g.vendors.add(s.vendorName);
    g.activeHours.add(`${s.chkDate}|${s.chkHour}`);
    if (s.minTime && (!g.firstTime || s.minTime < g.firstTime)) g.firstTime = s.minTime;
    if (s.maxTime && (!g.lastTime || s.maxTime > g.lastTime)) g.lastTime = s.maxTime;
    if (s.chkDate && (!g.lastDate || s.chkDate > g.lastDate)) g.lastDate = s.chkDate;
    g.pcs += s.chkPcs;
    g.chkMtr += s.chkMtr;
    g.okMtr += s.okMtr;
    g.rtnMtr += s.rtnMtr;
    g.bitMtr += s.bitMtr;
    g.rejMtr += s.rtnMtr + s.bitMtr;
    g.shortMtr += s.shortMtr;
    g.excessMtr += s.excessMtr;
    g.defectPcs += s.defectPcs;
    if (s.machineType === 'TABLE') g.tableMtr += s.chkMtr;
    else if (s.machineType === 'ROLL') g.rollMtr += s.chkMtr;
    else g.unassignedMtr += s.chkMtr;
    if (s.group === 'GREY') g.greyMtr += s.chkMtr;
    else if (s.group === 'UNWASH') g.unwashMtr += s.chkMtr;
    else g.finishedMtr += s.chkMtr;

    const hKey = String(s.chkHour);
    if (!g.hourlyMap[hKey]) g.hourlyMap[hKey] = { pcs: 0, chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0 };
    g.hourlyMap[hKey].pcs += s.chkPcs;
    g.hourlyMap[hKey].chkMtr = round2(g.hourlyMap[hKey].chkMtr + s.chkMtr);
    g.hourlyMap[hKey].okMtr = round2(g.hourlyMap[hKey].okMtr + s.okMtr);
    g.hourlyMap[hKey].rtnMtr = round2(g.hourlyMap[hKey].rtnMtr + s.rtnMtr);
    g.hourlyMap[hKey].bitMtr = round2(g.hourlyMap[hKey].bitMtr + s.bitMtr);
  }

  const out = Array.from(map.values()).map(g => {
    const hrs = g.activeHours.size || 1;
    const chkMtr = round2(g.chkMtr);
    return {
      key: g.key, label: g.label,
      isDirect: g.isDirect,
      groups: Array.from(g.groups).sort(),
      machineTypes: Array.from(g.machineTypes).sort(),
      tables: Array.from(g.tables).sort(),
      lots: g.lots.size,
      designCount: g.designs.size,
      vendorCount: g.vendors.size,
      chkPcs: g.pcs,
      chkMtr,
      okMtr: round2(g.okMtr),
      rtnMtr: round2(g.rtnMtr),
      bitMtr: round2(g.bitMtr),
      rejMtr: round2(g.rejMtr),
      shortMtr: round2(g.shortMtr),
      excessMtr: round2(g.excessMtr),
      defectPcs: g.defectPcs,
      tableMtr: round2(g.tableMtr),
      rollMtr: round2(g.rollMtr),
      unassignedMtr: round2(g.unassignedMtr),
      greyMtr: round2(g.greyMtr),
      unwashMtr: round2(g.unwashMtr),
      finishedMtr: round2(g.finishedMtr),
      passPct: chkMtr > 0.01 ? round2((g.okMtr / g.chkMtr) * 100) : 0,
      rejPct: chkMtr > 0.01 ? round2((g.rejMtr / g.chkMtr) * 100) : 0,
      activeHours: g.activeHours.size,
      avgMtrPerHr: round2(chkMtr / hrs),
      firstTime: g.firstTime || '-',
      lastTime: g.lastTime || '-',
      hourlyMap: g.hourlyMap,
      lastDate: g.lastDate || '-'
    };
  });

  if (sortBy === 'rtn_desc') out.sort((a, b) => b.rejMtr - a.rejMtr || b.chkMtr - a.chkMtr);
  else if (sortBy === 'rej_pct_desc') out.sort((a, b) => b.rejPct - a.rejPct || b.rejMtr - a.rejMtr);
  else if (sortBy === 'vendor_asc') out.sort((a, b) => a.label.localeCompare(b.label));
  else out.sort((a, b) => b.chkMtr - a.chkMtr);
  return out;
}

function buildMachineBreakdown(slices) {
  const map = new Map();
  for (const s of slices) {
    const k = `${s.machineType}|${s.tableNo}`;
    let g = map.get(k);
    if (!g) {
      g = {
        key: s.tableNo,
        label: s.tableNo,
        machineType: s.machineType,
        machineTypeLabel: MACHINE_META[s.machineType]?.label || s.machineType,
        groups: new Set(),
        checkers: new Set(),
        lots: new Set(),
        activeHours: new Set(),
        firstTime: s.minTime, lastTime: s.maxTime,
        pcs: 0, chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0, rejMtr: 0,
        defectPcs: 0, lastDate: s.chkDate
      };
      map.set(k, g);
    }
    g.groups.add(s.group);
    if (s.rawChecker) g.checkers.add(s.rawChecker);
    g.lots.add(`${s.src}|${s._key}`);
    g.activeHours.add(`${s.chkDate}|${s.chkHour}`);
    if (s.minTime && (!g.firstTime || s.minTime < g.firstTime)) g.firstTime = s.minTime;
    if (s.maxTime && (!g.lastTime || s.maxTime > g.lastTime)) g.lastTime = s.maxTime;
    if (s.chkDate && (!g.lastDate || s.chkDate > g.lastDate)) g.lastDate = s.chkDate;
    g.pcs += s.chkPcs;
    g.chkMtr += s.chkMtr;
    g.okMtr += s.okMtr;
    g.rtnMtr += s.rtnMtr;
    g.bitMtr += s.bitMtr;
    g.rejMtr += s.rtnMtr + s.bitMtr;
    g.defectPcs += s.defectPcs;
  }
  return Array.from(map.values())
    .map(g => ({
      key: g.key, label: g.label,
      machineType: g.machineType,
      machineTypeLabel: g.machineTypeLabel,
      groups: Array.from(g.groups).sort(),
      checkersCount: g.checkers.size,
      checkerList: Array.from(g.checkers).slice(0, 6),
      lots: g.lots.size,
      chkPcs: g.pcs,
      chkMtr: round2(g.chkMtr),
      okMtr: round2(g.okMtr),
      rtnMtr: round2(g.rtnMtr),
      bitMtr: round2(g.bitMtr),
      rejMtr: round2(g.rejMtr),
      passPct: g.chkMtr > 0.01 ? round2((g.okMtr / g.chkMtr) * 100) : 0,
      rejPct: g.chkMtr > 0.01 ? round2((g.rejMtr / g.chkMtr) * 100) : 0,
      defectPcs: g.defectPcs,
      activeHours: g.activeHours.size,
      avgMtrPerHr: round2(g.chkMtr / (g.activeHours.size || 1)),
      firstTime: g.firstTime || '-',
      lastTime: g.lastTime || '-',
      lastDate: g.lastDate || '-'
    }))
    .sort((a, b) => b.chkMtr - a.chkMtr);
}

function aggregateBy(rows, keyFn, labelFn) {
  const map = new Map();
  for (const r of rows) {
    const k = keyFn(r) || 'Unassigned';
    let g = map.get(k);
    if (!g) {
      g = {
        key: k, label: labelFn ? labelFn(r) : k,
        group: r.group, groupSet: new Set(), machineSet: new Set(),
        lots: 0, checkedLots: 0, partialLots: 0, uncheckedLots: 0,
        inwPcs: 0, inwMtr: 0, chkPcs: 0, chkMtr: 0, unchkMtr: 0,
        okMtr: 0, rtnMtr: 0, bitMtr: 0, rejMtr: 0, shortMtr: 0, excessMtr: 0,
        dlyOkMtr: 0, stkOkMtr: 0, totalPoints: 0, defectPcs: 0,
        tableMtr: 0, rollMtr: 0, unassignedMtr: 0,
        designs: new Set(), vendors: new Set(), lastDate: ''
      };
      map.set(k, g);
    }
    g.groupSet.add(r.group);
    if (r.machineTypes) r.machineTypes.forEach(m => g.machineSet.add(m));
    else if (r.machineType) g.machineSet.add(r.machineType);
    g.lots += 1;
    if (r.statusCode === 'CHECKED') g.checkedLots += 1;
    else if (r.statusCode === 'PARTIAL') g.partialLots += 1;
    else g.uncheckedLots += 1;
    g.inwPcs += r.inwPcs; g.inwMtr += r.inwMtr;
    g.chkPcs += r.chkPcs; g.chkMtr += r.chkMtr; g.unchkMtr += r.unchkMtr;
    g.okMtr += r.okMtr; g.rtnMtr += r.rtnMtr; g.bitMtr += r.bitMtr; g.rejMtr += r.rejMtr;
    g.shortMtr += r.shortMtr; g.excessMtr += r.excessMtr;
    g.dlyOkMtr += r.dlyOkMtr; g.stkOkMtr += r.stkOkMtr;
    g.totalPoints += r.totalPoints; g.defectPcs += r.defectPcs;
    g.tableMtr += Number(r.tableMtr) || 0;
    g.rollMtr += Number(r.rollMtr) || 0;
    g.unassignedMtr += Number(r.unassignedMtr) || 0;
    if (r.designNo && r.designNo !== '-') g.designs.add(r.designNo);
    if (r.vendorName) g.vendors.add(r.vendorName);
    if (r._sortDate && (!g.lastDate || r._sortDate > g.lastDate)) g.lastDate = r._sortDate;
  }
  return Array.from(map.values()).map(g => ({
    key: g.key, label: g.label,
    group: g.groupSet.size === 1 ? Array.from(g.groupSet)[0] : 'MIXED',
    groups: Array.from(g.groupSet).sort(),
    machineTypes: Array.from(g.machineSet).sort(),
    lots: g.lots, checkedLots: g.checkedLots, partialLots: g.partialLots, uncheckedLots: g.uncheckedLots,
    designCount: g.designs.size, vendorCount: g.vendors.size,
    inwPcs: g.inwPcs, inwMtr: round2(g.inwMtr),
    chkPcs: g.chkPcs, chkMtr: round2(g.chkMtr), unchkMtr: round2(g.unchkMtr),
    okMtr: round2(g.okMtr), rtnMtr: round2(g.rtnMtr), bitMtr: round2(g.bitMtr), rejMtr: round2(g.rejMtr),
    shortMtr: round2(g.shortMtr), excessMtr: round2(g.excessMtr),
    tableMtr: round2(g.tableMtr), rollMtr: round2(g.rollMtr), unassignedMtr: round2(g.unassignedMtr),
    dlyOkMtr: round2(g.dlyOkMtr), stkOkMtr: round2(g.stkOkMtr),
    totalPoints: round2(g.totalPoints), defectPcs: g.defectPcs,
    passPct: g.chkMtr > 0.01 ? round2((g.okMtr / g.chkMtr) * 100) : 0,
    rejPct: g.chkMtr > 0.01 ? round2((g.rejMtr / g.chkMtr) * 100) : 0,
    chkCovPct: g.inwMtr > 0.01 ? round2(Math.min(100, (g.chkMtr / g.inwMtr) * 100)) : 0,
    ptsPer100: g.chkMtr > 0.01 && g.totalPoints > 0 ? round2((g.totalPoints / g.chkMtr) * 100) : 0,
    lastDate: g.lastDate || '-'
  }));
}

function aggregateDefects(rows, defectDetMap) {
  const map = new Map();
  if (defectDetMap && defectDetMap.size > 0) {
    const allowed = new Set(rows.map(r => `${r.src}|${r.group}|${r.key || makeKey(r.lotNo, r.designNo)}`));
    const metaByKey = new Map(rows.map(r => [`${r.src}|${r.group}|${r.key || makeKey(r.lotNo, r.designNo)}`, r]));
    for (const [k, det] of defectDetMap.entries()) {
      if (!allowed.has(k)) continue;
      const r = metaByKey.get(k);
      for (const [tag, info] of det.entries()) {
        let g = map.get(tag);
        if (!g) {
          g = { tag, lots: 0, pcs: 0, badMtr: 0, chkMtr: 0, vendors: new Set(), designs: new Set(), groups: new Set() };
          map.set(tag, g);
        }
        g.lots += 1; g.pcs += info.pcs; g.badMtr += info.badMtr; g.chkMtr += info.chkMtr;
        if (r) { g.groups.add(r.group); if (r.vendorName) g.vendors.add(r.vendorName); if (r.designNo) g.designs.add(r.designNo); }
      }
    }
  } else {
    for (const r of rows) {
      for (const d of (r._defectDetails || [])) {
        let g = map.get(d.tag);
        if (!g) {
          g = { tag: d.tag, lots: 0, pcs: 0, badMtr: 0, chkMtr: 0, vendors: new Set(), designs: new Set(), groups: new Set() };
          map.set(d.tag, g);
        }
        g.lots += 1; g.pcs += d.pcs; g.badMtr += d.badMtr; g.chkMtr += d.chkMtr;
        g.groups.add(r.group);
        if (r.vendorName) g.vendors.add(r.vendorName);
        if (r.designNo && r.designNo !== '-') g.designs.add(r.designNo);
      }
    }
  }
  return Array.from(map.values())
    .map(g => ({
      key: g.tag, label: g.tag,
      groups: Array.from(g.groups).sort(),
      lots: g.lots, pcs: g.pcs, badMtr: round2(g.badMtr), chkMtr: round2(g.chkMtr),
      vendorCount: g.vendors.size, designCount: g.designs.size
    }))
    .sort((a, b) => b.pcs - a.pcs || b.badMtr - a.badMtr);
}

function sortLotRows(arr, sortBy) {
  const out = [...arr];
  if (sortBy === 'inw_desc') out.sort((a, b) => b.inwMtr - a.inwMtr);
  else if (sortBy === 'chk_desc') out.sort((a, b) => b.chkMtr - a.chkMtr);
  else if (sortBy === 'ok_desc') out.sort((a, b) => b.okMtr - a.okMtr);
  else if (sortBy === 'rtn_desc') out.sort((a, b) => b.rejMtr - a.rejMtr || b.rtnMtr - a.rtnMtr);
  else if (sortBy === 'short_desc') out.sort((a, b) => b.shortMtr - a.shortMtr);
  else if (sortBy === 'unchk_desc') out.sort((a, b) => b.unchkMtr - a.unchkMtr);
  else if (sortBy === 'rej_pct_desc') out.sort((a, b) => b.rejPct - a.rejPct || b.rejMtr - a.rejMtr);
  else if (sortBy === 'design_asc') out.sort((a, b) => a._dnUp.localeCompare(b._dnUp) || b._sortDate.localeCompare(a._sortDate));
  else if (sortBy === 'vendor_asc') out.sort((a, b) => a.vendorName.localeCompare(b.vendorName) || b.chkMtr - a.chkMtr);
  else out.sort((a, b) => (b._sortDate || '').localeCompare(a._sortDate || '') || b.chkMtr - a.chkMtr);
  return out;
}

function stripPrivate(r) {
  const { _defectDetails, _sortDate, _dnUp, _lotChkBase, _searchHay, ...clean } = r;
  return clean;
}

async function computeFilteredDataset(params = {}, snap) {
  const dateBasis = cleanStr(params.dateBasis || 'chk').toLowerCase() === 'inw' ? 'inw' : 'chk';
  const statusFilter = cleanStr(params.statusFilter || 'ALL').toUpperCase();
  const groupFilterRaw = cleanStr(params.group || 'ALL').toUpperCase();
  const groupFilter = GROUP_ORDER.includes(groupFilterRaw) ? groupFilterRaw : 'ALL';
  const machineFilterRaw = cleanStr(params.machineType || 'ALL').toUpperCase();
  const machineFilter = MACHINE_ORDER.includes(machineFilterRaw) ? machineFilterRaw : 'ALL';
  const stationFilterRaw = cleanStr(params.stationGroup || 'ALL').toUpperCase();
  const stationFilter = STATION_ORDER.includes(stationFilterRaw) ? stationFilterRaw : 'ALL';
  const checkerScopeRaw = cleanStr(params.checkerScope || 'ALL').toUpperCase();
  const checkerScope = ['INHOUSE', 'DIRECT'].includes(checkerScopeRaw) ? checkerScopeRaw : 'ALL';
  const division = cleanStr(params.division || 'ALL').toUpperCase();
  const yearId = cleanStr(params.yearId || 'ALL');
  const inwType = cleanStr(params.inwType || 'ALL');
  const vendor = cleanStr(params.vendor || 'ALL');
  const checker = cleanStr(params.checker || 'ALL');
  const defect = cleanStr(params.defect || 'ALL');
  const buyer = cleanStr(params.buyer || 'ALL');
  const merchandiser = cleanStr(params.merchandiser || 'ALL');
  const fromTime = sanitizeTimeHHMM(params.fromTime);
  const toTime = sanitizeTimeHHMM(params.toTime);
  const chkHourRaw = cleanStr(params.chkHour);
  const chkHourFilter = /^\d{1,2}$/.test(chkHourRaw) && Number(chkHourRaw) >= 0 && Number(chkHourRaw) <= 23 ? Number(chkHourRaw) : null;
  const search = cleanStr(params.search).toLowerCase();
  const tokens = search ? search.split(/[\s,;]+/).filter(Boolean).slice(0, 12) : [];
  const forceRefresh = params.forceRefresh === true;

  const range = resolveDateRange(params.preset, params.fromDate, params.toDate);
  const spanDays = (range.fromDate && range.toDate) ? daysBetweenIso(range.fromDate, range.toDate) : 9999;
  const hasHourlySupport = dateBasis === 'chk' && Boolean(range.fromDate && range.toDate) && spanDays <= 62 && statusFilter !== 'UNCHECKED';

  let timeLabel = '';
  if (chkHourFilter !== null) timeLabel = formatHourRange(chkHourFilter);
  else if (fromTime && toTime) timeLabel = `${fromTime} – ${toTime}`;
  else if (fromTime) timeLabel = `From ${fromTime}`;
  else if (toTime) timeLabel = `Up to ${toTime}`;

  // Use exact activity slices when period <= 62 days (Today, Yesterday, 7 Days, This Month, custom!)
  if (hasHourlySupport) {
    const sliceRes = (fromTime || toTime)
      ? await loadExactTimeWindowSlices(range.fromDate, range.toDate, fromTime, toTime, snap, forceRefresh)
      : await loadActivitySlices(range.fromDate, range.toDate, snap, forceRefresh);

    const defectDetMap = sliceRes.data.defectDetMap || new Map();

    // Base attribute filter (before group, machine, station, hour, checkerScope)
    const matchAttrs = (s) => {
      if (division !== 'ALL' && s.orgSh.toUpperCase() !== division) return false;
      if (yearId !== 'ALL' && s.yearId !== yearId) return false;
      if (inwType !== 'ALL' && s.inwType !== inwType) return false;
      if (vendor !== 'ALL' && s.vendorName !== vendor) return false;
      if (checker !== 'ALL' && s.rawChecker !== checker && s.checkerName !== checker) return false;
      if (defect !== 'ALL' && !(s.defectTags || []).includes(defect)) return false;
      if (buyer !== 'ALL' && s.buyerName !== buyer) return false;
      if (merchandiser !== 'ALL' && s.merchandiser !== merchandiser) return false;
      if (checkerScope === 'INHOUSE' && s.isDirect) return false;
      if (checkerScope === 'DIRECT' && !s.isDirect) return false;
      if (tokens.length > 0 && !tokens.some(tok => s._searchHay.includes(tok))) return false;
      return true;
    };

    const attrSlices = sliceRes.data.slices.filter(matchAttrs);

    // Apply hour click filter if selected
    const timeSlices = chkHourFilter === null ? attrSlices : attrSlices.filter(s => s.chkHour === chkHourFilter);

    // Group summary (respects machineFilter & stationFilter & time window so header counts stay exact!)
    const forGroupCards = timeSlices.filter(s =>
      (machineFilter === 'ALL' || s.machineType === machineFilter) &&
      (stationFilter === 'ALL' || s.stationGroup === stationFilter)
    );
    const groupSummary = {};
    for (const g of GROUP_ORDER) {
      const gs = forGroupCards.filter(s => s.group === g);
      const gl = rollupSlicesToLots(gs, snap);
      groupSummary[g] = summarizeRows(gl);
    }
    groupSummary.ALL = summarizeRows(rollupSlicesToLots(forGroupCards, snap));

    // Group-scoped slices for Station pills & Machine cards
    const forGroupScoped = groupFilter === 'ALL' ? timeSlices : timeSlices.filter(s => s.group === groupFilter);

    // Station Groups summary (exact unit count pills matching Screenshot 1!)
    const stMap = new Map();
    const allUnitsSet = new Set();
    let allStMtr = 0;
    for (const s of forGroupScoped) {
      const sk = s.stationGroup || 'UNASSIGNED';
      allUnitsSet.add(s.tableNo);
      allStMtr += s.chkMtr;
      let b = stMap.get(sk);
      if (!b) {
        const meta = STATION_META[sk] || STATION_META.UNASSIGNED;
        b = { key: sk, label: meta.label, short: meta.short, units: new Set(), pcs: 0, chkMtr: 0, okMtr: 0 };
        stMap.set(sk, b);
      }
      b.units.add(s.tableNo);
      b.pcs += s.chkPcs;
      b.chkMtr += s.chkMtr;
      b.okMtr += s.okMtr;
    }
    const stationSummary = STATION_ORDER
      .filter(k => stMap.has(k))
      .map(k => {
        const b = stMap.get(k);
        return {
          key: b.key, label: b.label, short: b.short,
          units: b.units.size, pcs: b.pcs,
          chkMtr: round2(b.chkMtr), okMtr: round2(b.okMtr),
          passPct: b.chkMtr > 0.01 ? round2((b.okMtr / b.chkMtr) * 100) : 0
        };
      });
    const totalStationUnits = allUnitsSet.size;

    // Hourly breakdown BEFORE chkHour filter (respects group, machine & station!)
    const hourlyBaseSlices = attrSlices.filter(s => {
      if (groupFilter !== 'ALL' && s.group !== groupFilter) return false;
      if (machineFilter !== 'ALL' && s.machineType !== machineFilter) return false;
      if (stationFilter !== 'ALL' && s.stationGroup !== stationFilter) return false;
      return true;
    });
    const hourlyBreakdown = buildHourlyBreakdown(hourlyBaseSlices);
    const activeHoursList = hourlyBreakdown.map(h => h.hour);

    // Machine summary (respects groupFilter & stationFilter)
    const forMachineCards = stationFilter === 'ALL' ? forGroupScoped : forGroupScoped.filter(s => s.stationGroup === stationFilter);
    const machineSummary = buildMachineSummaryFromSlices(forMachineCards);

    // Final active slices after group, station & machine filters
    const activeSlices = forMachineCards.filter(s => machineFilter === 'ALL' || s.machineType === machineFilter);
    const checkerBreakdown = buildCheckerBreakdown(activeSlices, params.sortBy || 'chk_desc');
    const machineBreakdown = buildMachineBreakdown(activeSlices);

    // Roll up into lots for Grouped / Lots / Designs / Vendors / Defects tabs
    const preStatus = rollupSlicesToLots(activeSlices, snap);
    const pillCounts = {
      ALL: preStatus.length, CHECKED: 0, PARTIAL: 0, UNCHECKED: 0,
      HAS_RETURN: 0, HAS_BIT: 0, HAS_SHORT: 0, HAS_EXCESS: 0,
      HAS_DEFECT: 0, IN_STOCK: 0, DELIVERED: 0
    };
    for (const r of preStatus) {
      if (r.statusCode === 'CHECKED') pillCounts.CHECKED += 1;
      else if (r.statusCode === 'PARTIAL') pillCounts.PARTIAL += 1;
      else pillCounts.UNCHECKED += 1;
      if (r.rtnMtr > 0.01) pillCounts.HAS_RETURN += 1;
      if (r.bitMtr > 0.01) pillCounts.HAS_BIT += 1;
      if (r.shortMtr > 0.01) pillCounts.HAS_SHORT += 1;
      if (r.excessMtr > 0.01) pillCounts.HAS_EXCESS += 1;
      if (r.defectPcs > 0 || r.totalPoints > 0) pillCounts.HAS_DEFECT += 1;
      if (r.stkOkMtr > 0.01) pillCounts.IN_STOCK += 1;
      if (r.dlyOkMtr > 0.01) pillCounts.DELIVERED += 1;
    }

    // Count true 0-checked inward lots in same date range
    let pendingInwUnchecked = 0;
    for (const r of snap.rows) {
      if (r.statusCode !== 'UNCHECKED') continue;
      if (groupFilter !== 'ALL' && r.group !== groupFilter) continue;
      if (division !== 'ALL' && r.orgSh.toUpperCase() !== division) continue;
      if (yearId !== 'ALL' && r.yearId !== yearId) continue;
      if (range.fromDate && (!r.inwDate || r.inwDate < range.fromDate)) continue;
      if (range.toDate && (!r.inwDate || r.inwDate > range.toDate)) continue;
      pendingInwUnchecked += 1;
    }
    pillCounts.UNCHECKED = pendingInwUnchecked;

    const matched = preStatus.filter(r => {
      switch (statusFilter) {
        case 'CHECKED': return r.statusCode === 'CHECKED';
        case 'PARTIAL': return r.statusCode === 'PARTIAL';
        case 'UNCHECKED': return r.statusCode === 'UNCHECKED';
        case 'HAS_RETURN': return r.rtnMtr > 0.01;
        case 'HAS_BIT': return r.bitMtr > 0.01;
        case 'HAS_SHORT': return r.shortMtr > 0.01;
        case 'HAS_EXCESS': return r.excessMtr > 0.01;
        case 'HAS_DEFECT': return r.defectPcs > 0 || r.totalPoints > 0;
        case 'IN_STOCK': return r.stkOkMtr > 0.01;
        case 'DELIVERED': return r.dlyOkMtr > 0.01;
        default: return true;
      }
    });

    // Dynamic options from period rows merged with snapshot (so today's exact checkers appear at the top!)
    const periodCheckers = Array.from(new Set(attrSlices.map(s => s.rawChecker).filter(Boolean))).sort();

    return {
      range, timeLabel, fromTime, toTime, chkHourFilter, checkerScope,
      dateBasis, isPeriodMode: true, hasHourlySupport: true,
      groupFilter, machineFilter, stationFilter, statusFilter,
      activeSlices, matched, groupSummary, machineSummary, stationSummary, totalStationUnits,
      hourlyBreakdown, activeHoursList, checkerBreakdown, machineBreakdown,
      pillCounts, defectDetMap, periodCheckers
    };
  }

  // Fallback for Year / All Dates / Inward Date / UNCHECKED (uses cached full snapshot)
  const preGroup = snap.rows.filter(r => {
    if (division !== 'ALL' && r.orgSh.toUpperCase() !== division) return false;
    if (yearId !== 'ALL' && r.yearId !== yearId) return false;
    if (inwType !== 'ALL' && r.inwType !== inwType) return false;
    if (vendor !== 'ALL' && r.vendorName !== vendor) return false;
    if (checker !== 'ALL' && r.checkerName !== checker) return false;
    if (defect !== 'ALL' && !r.defectTags.includes(defect)) return false;
    if (buyer !== 'ALL' && r.buyerName !== buyer) return false;
    if (merchandiser !== 'ALL' && r.merchandiser !== merchandiser) return false;
    if (checkerScope === 'INHOUSE' && r.isDirect) return false;
    if (checkerScope === 'DIRECT' && !r.isDirect) return false;
    if (range.fromDate || range.toDate) {
      const dt = dateBasis === 'inw' ? r.inwDate : (r.lastChkDate || r.inwDate);
      if (range.fromDate && (!dt || dt < range.fromDate)) return false;
      if (range.toDate && (!dt || dt > range.toDate)) return false;
    }
    if (tokens.length > 0 && !tokens.some(tok => r._searchHay.includes(tok))) return false;
    return true;
  });

  const forGroupCards = preGroup.filter(r =>
    (machineFilter === 'ALL' || r.machineType === machineFilter) &&
    (stationFilter === 'ALL' || classifyStationGroupJs(r.tableNo) === stationFilter)
  );
  const groupSummary = {};
  for (const g of GROUP_ORDER) groupSummary[g] = summarizeRows(forGroupCards.filter(r => r.group === g));
  groupSummary.ALL = summarizeRows(forGroupCards);

  const forGroupScoped = groupFilter === 'ALL' ? preGroup : preGroup.filter(r => r.group === groupFilter);
  const stMapFb = new Map();
  const allUnitsFb = new Set();
  for (const r of forGroupScoped) {
    const sk = classifyStationGroupJs(r.tableNo);
    const tn = r.tableNo || 'Not Assigned';
    allUnitsFb.add(tn);
    let b = stMapFb.get(sk);
    if (!b) {
      const meta = STATION_META[sk] || STATION_META.UNASSIGNED;
      b = { key: sk, label: meta.label, short: meta.short, units: new Set(), pcs: 0, chkMtr: 0, okMtr: 0 };
      stMapFb.set(sk, b);
    }
    b.units.add(tn); b.pcs += r.chkPcs; b.chkMtr += r.chkMtr; b.okMtr += r.okMtr;
  }
  const stationSummary = STATION_ORDER.filter(k => stMapFb.has(k)).map(k => {
    const b = stMapFb.get(k);
    return { key: b.key, label: b.label, short: b.short, units: b.units.size, pcs: b.pcs, chkMtr: round2(b.chkMtr), okMtr: round2(b.okMtr), passPct: b.chkMtr > 0.01 ? round2((b.okMtr / b.chkMtr) * 100) : 0 };
  });
  const totalStationUnits = allUnitsFb.size;

  const forMachineCards = stationFilter === 'ALL' ? forGroupScoped : forGroupScoped.filter(r => classifyStationGroupJs(r.tableNo) === stationFilter);
  const machineSummary = {};
  let totalM = 0;
  for (const m of MACHINE_ORDER) {
    const ml = forMachineCards.filter(r => r.machineType === m);
    const ms = summarizeRows(ml);
    totalM += ms.chkMtr;
    machineSummary[m] = {
      key: m, label: MACHINE_META[m].label, lots: ms.lots, pcs: ms.chkPcs, chkMtr: ms.chkMtr,
      okMtr: ms.okMtr, rtnMtr: ms.rtnMtr, bitMtr: ms.bitMtr, rejMtr: ms.rejMtr,
      passPct: ms.passPct, rejPct: ms.rejPct, sharePct: 0, machinesCount: 0, checkersCount: 0,
      greyMtr: 0, unwashMtr: 0, finishedMtr: 0
    };
  }
  for (const m of MACHINE_ORDER) {
    machineSummary[m].sharePct = totalM > 0.01 ? round2((machineSummary[m].chkMtr / totalM) * 100) : 0;
  }

  const preStatus = forMachineCards.filter(r => machineFilter === 'ALL' || r.machineType === machineFilter);
  const pillCounts = {
    ALL: preStatus.length, CHECKED: 0, PARTIAL: 0, UNCHECKED: 0,
    HAS_RETURN: 0, HAS_BIT: 0, HAS_SHORT: 0, HAS_EXCESS: 0,
    HAS_DEFECT: 0, IN_STOCK: 0, DELIVERED: 0
  };
  for (const r of preStatus) {
    if (r.statusCode === 'CHECKED') pillCounts.CHECKED += 1;
    else if (r.statusCode === 'PARTIAL') pillCounts.PARTIAL += 1;
    else pillCounts.UNCHECKED += 1;
    if (r.rtnMtr > 0.01) pillCounts.HAS_RETURN += 1;
    if (r.bitMtr > 0.01) pillCounts.HAS_BIT += 1;
    if (r.shortMtr > 0.01) pillCounts.HAS_SHORT += 1;
    if (r.excessMtr > 0.01) pillCounts.HAS_EXCESS += 1;
    if (r.defectPcs > 0 || r.totalPoints > 0) pillCounts.HAS_DEFECT += 1;
    if (r.stkOkMtr > 0.01) pillCounts.IN_STOCK += 1;
    if (r.dlyOkMtr > 0.01) pillCounts.DELIVERED += 1;
  }

  const matched = preStatus.filter(r => {
    switch (statusFilter) {
      case 'CHECKED': return r.statusCode === 'CHECKED';
      case 'PARTIAL': return r.statusCode === 'PARTIAL';
      case 'UNCHECKED': return r.statusCode === 'UNCHECKED';
      case 'HAS_RETURN': return r.rtnMtr > 0.01;
      case 'HAS_BIT': return r.bitMtr > 0.01;
      case 'HAS_SHORT': return r.shortMtr > 0.01;
      case 'HAS_EXCESS': return r.excessMtr > 0.01;
      case 'HAS_DEFECT': return r.defectPcs > 0 || r.totalPoints > 0;
      case 'IN_STOCK': return r.stkOkMtr > 0.01;
      case 'DELIVERED': return r.dlyOkMtr > 0.01;
      default: return true;
    }
  });

  const checkerFallback = aggregateBy(matched, r => r.checkerName || 'Unassigned')
    .sort((a, b) => b.chkMtr - a.chkMtr)
    .map(c => ({ ...c, isDirect: /\bchecker$/i.test(c.label), tables: [], activeHours: 0, avgMtrPerHr: 0, firstTime: '-', lastTime: '-', hourlyMap: {} }));

  const machineFallback = aggregateBy(matched, r => r.tableNo || 'Not Assigned')
    .sort((a, b) => b.chkMtr - a.chkMtr)
    .map(m => ({ ...m, machineType: classifyMachineTypeJs(m.label), machineTypeLabel: MACHINE_META[classifyMachineTypeJs(m.label)].label, checkersCount: 0, checkerList: [], activeHours: 0, avgMtrPerHr: 0, firstTime: '-', lastTime: '-' }));

  return {
    range, timeLabel: '', fromTime: '', toTime: '', chkHourFilter: null, checkerScope,
    dateBasis, isPeriodMode: false, hasHourlySupport: false,
    groupFilter, machineFilter, stationFilter, statusFilter,
    activeSlices: [], matched, groupSummary, machineSummary, stationSummary, totalStationUnits,
    hourlyBreakdown: [], activeHoursList: [], checkerBreakdown: checkerFallback, machineBreakdown: machineFallback,
    pillCounts, defectDetMap: null, periodCheckers: []
  };
}

async function getVendorInspectionReport(params = {}) {
  const t0 = Date.now();
  const snapRes = await loadVendorInspectionSnapshot(params.forceRefresh === true);
  const snap = snapRes.data;

  const validViews = ['grouped', 'lots', 'hourly', 'checker', 'machines', 'design', 'vendor', 'defect'];
  const viewMode = validViews.includes(params.viewMode) ? params.viewMode : 'grouped';
  const sortBy = cleanStr(params.sortBy || 'chk_desc');
  const exportCsv = params.exportCsv === true;
  const page = exportCsv ? 1 : Math.max(1, parseInt(params.page, 10) || 1);
  const limit = exportCsv ? 50000 : Math.min(Math.max(1, parseInt(params.limit, 10) || 150), 500);

  const ctx = await computeFilteredDataset(params, snap);
  const s = summarizeRows(ctx.matched);
  const kpis = {
    totalLots: s.lots, totalInwPcs: s.inwPcs, totalInwMtr: s.inwMtr,
    totalChkPcs: s.chkPcs, totalChkMtr: s.chkMtr, totalUnchkMtr: s.unchkMtr,
    totalOkMtr: s.okMtr, totalRtnMtr: s.rtnMtr, totalBitMtr: s.bitMtr, totalRejMtr: s.rejMtr,
    totalShortMtr: s.shortMtr, totalExcessMtr: s.excessMtr,
    totalDlyOkMtr: s.dlyOkMtr, totalStkOkMtr: s.stkOkMtr,
    totalPoints: s.totalPoints, totalDefectPcs: s.defectPcs,
    tableMtr: s.tableMtr, rollMtr: s.rollMtr, unassignedMtr: s.unassignedMtr,
    checkedLots: s.checkedLots, partialLots: s.partialLots, uncheckedLots: s.uncheckedLots,
    uniqueDesigns: s.uniqueDesigns, uniqueVendors: s.uniqueVendors,
    passPct: s.passPct, rejPct: s.rejPct, chkCovPct: s.chkCovPct, ptsPer100: s.ptsPer100
  };

  const topVendors = aggregateBy(ctx.matched, r => r.vendorName).sort((a, b) => b.chkMtr - a.chkMtr).slice(0, 10);

  let rowsOut = [];
  let groupedSections = null;

  if (viewMode === 'grouped') {
    const activeGroups = ctx.groupFilter === 'ALL' ? GROUP_ORDER : [ctx.groupFilter];
    const perGroupCap = exportCsv ? 50000 : Math.min(Math.max(20, limit), 500);
    groupedSections = activeGroups.map(g => {
      const gRowsAll = sortLotRows(ctx.matched.filter(r => r.group === g), sortBy);
      return {
        key: g, label: GROUP_META[g].label, totalRows: gRowsAll.length,
        summary: summarizeRows(gRowsAll),
        rows: gRowsAll.slice(0, perGroupCap).map(stripPrivate)
      };
    });
    rowsOut = groupedSections.flatMap(sec => sec.rows);
  } else if (viewMode === 'lots') {
    rowsOut = sortLotRows(ctx.matched, sortBy);
  } else if (viewMode === 'hourly') {
    rowsOut = ctx.hourlyBreakdown;
  } else if (viewMode === 'checker') {
    rowsOut = ctx.checkerBreakdown;
  } else if (viewMode === 'machines') {
    rowsOut = ctx.machineBreakdown;
  } else if (viewMode === 'design') {
    rowsOut = aggregateBy(ctx.matched, r => r.designNo || '-')
      .sort((a, b) => sortBy === 'rtn_desc' ? b.rejMtr - a.rejMtr : sortBy === 'unchk_desc' ? b.unchkMtr - a.unchkMtr : sortBy === 'rej_pct_desc' ? b.rejPct - a.rejPct : b.chkMtr - a.chkMtr);
  } else if (viewMode === 'vendor') {
    rowsOut = aggregateBy(ctx.matched, r => r.vendorName)
      .sort((a, b) => sortBy === 'rtn_desc' ? b.rejMtr - a.rejMtr : sortBy === 'unchk_desc' ? b.unchkMtr - a.unchkMtr : sortBy === 'rej_pct_desc' ? b.rejPct - a.rejPct : b.chkMtr - a.chkMtr);
  } else if (viewMode === 'defect') {
    rowsOut = aggregateDefects(ctx.matched, ctx.defectDetMap);
    if (sortBy === 'rtn_desc') rowsOut.sort((a, b) => b.badMtr - a.badMtr || b.pcs - a.pcs);
  }

  const noPaginate = ['grouped', 'hourly', 'machines'].includes(viewMode);
  const totalMatched = viewMode === 'grouped' ? ctx.matched.length : rowsOut.length;
  const totalPages = noPaginate ? 1 : Math.max(1, Math.ceil(totalMatched / limit));
  const safePage = noPaginate ? 1 : Math.min(page, totalPages);
  const sliced = noPaginate
    ? rowsOut
    : rowsOut.slice((safePage - 1) * limit, safePage * limit).map(r => (viewMode === 'lots' ? stripPrivate(r) : r));

  return {
    queryTimeMs: Date.now() - t0,
    serverToday: getServerTodayIso(),
    preset: ctx.range.preset,
    fromDate: ctx.range.fromDate,
    toDate: ctx.range.toDate,
    periodLabel: ctx.range.label,
    timeLabel: ctx.timeLabel,
    fromTime: ctx.fromTime,
    toTime: ctx.toTime,
    chkHour: ctx.chkHourFilter,
    checkerScope: ctx.checkerScope,
    isPeriodMode: ctx.isPeriodMode,
    hasHourlySupport: ctx.hasHourlySupport,
    groupFilter: ctx.groupFilter,
    machineFilter: ctx.machineFilter,
    stationFilter: ctx.stationFilter,
    totalDatasetRows: snap.rows.length,
    viewMode,
    page: safePage,
    limit,
    totalPages,
    totalMatched,
    groupSummary: ctx.groupSummary,
    machineSummary: ctx.machineSummary,
    stationSummary: ctx.stationSummary || [],
    totalStationUnits: ctx.totalStationUnits || 0,
    hourlyBreakdown: ctx.hourlyBreakdown,
    activeHoursList: ctx.activeHoursList,
    pillCounts: ctx.pillCounts,
    kpis,
    groupedSections,
    charts: { topVendors },
    filterOptions: {
      ...snap.options,
      periodCheckers: ctx.periodCheckers || []
    },
    rows: sliced
  };
}

/**
 * Exact hour-by-hour drill-down for a PARTICULAR CHECKER on selected date/time range!
 */
async function getCheckerDetail({ checker = '', preset = 'today', fromDate = '', toDate = '', fromTime = '', toTime = '', group = 'ALL', machineType = 'ALL', stationGroup = 'ALL', forceRefresh = false } = {}) {
  const chkName = cleanStr(checker);
  if (!chkName) return null;
  const snapRes = await loadVendorInspectionSnapshot(forceRefresh);
  const snap = snapRes.data;
  const range = resolveDateRange(preset, fromDate, toDate);
  if (!range.fromDate || !range.toDate) return { checker: chkName, error: 'Select a date range up to 62 days for hourly checker detail.' };

  const ft = sanitizeTimeHHMM(fromTime);
  const tt = sanitizeTimeHHMM(toTime);
  const sliceRes = (ft || tt)
    ? await loadExactTimeWindowSlices(range.fromDate, range.toDate, ft, tt, snap, forceRefresh)
    : await loadActivitySlices(range.fromDate, range.toDate, snap, forceRefresh);

  const wantUp = chkName.toUpperCase();
  const mine = sliceRes.data.slices.filter(s => {
    const nm = (s.rawChecker || s.checkerName || 'Unassigned').toUpperCase();
    if (nm !== wantUp) return false;
    if (group && group !== 'ALL' && s.group !== group) return false;
    if (machineType && machineType !== 'ALL' && s.machineType !== machineType) return false;
    if (stationGroup && stationGroup !== 'ALL' && s.stationGroup !== stationGroup) return false;
    return true;
  });

  const hourly = buildHourlyBreakdown(mine);
  const machines = buildMachineBreakdown(mine);
  const lots = sortLotRows(rollupSlicesToLots(mine, snap), 'chk_desc').map(stripPrivate);

  let totalPcs = 0, totalChk = 0, totalOk = 0, totalRtn = 0, totalBit = 0;
  let tableMtr = 0, rollMtr = 0, unassignedMtr = 0;
  let firstTime = '', lastTime = '';
  for (const s of mine) {
    totalPcs += s.chkPcs; totalChk += s.chkMtr; totalOk += s.okMtr;
    totalRtn += s.rtnMtr; totalBit += s.bitMtr;
    if (s.machineType === 'TABLE') tableMtr += s.chkMtr;
    else if (s.machineType === 'ROLL') rollMtr += s.chkMtr;
    else unassignedMtr += s.chkMtr;
    if (s.minTime && (!firstTime || s.minTime < firstTime)) firstTime = s.minTime;
    if (s.maxTime && (!lastTime || s.maxTime > lastTime)) lastTime = s.maxTime;
  }

  return {
    checker: chkName,
    periodLabel: range.label,
    timeLabel: ft || tt ? `${ft || '00:00'} – ${tt || '23:59'}` : 'Full Day',
    totals: {
      pcs: totalPcs,
      chkMtr: round2(totalChk),
      okMtr: round2(totalOk),
      rtnMtr: round2(totalRtn),
      bitMtr: round2(totalBit),
      passPct: totalChk > 0.01 ? round2((totalOk / totalChk) * 100) : 0,
      tableMtr: round2(tableMtr),
      rollMtr: round2(rollMtr),
      unassignedMtr: round2(unassignedMtr),
      activeHours: hourly.length,
      avgMtrPerHr: round2(totalChk / (hourly.length || 1)),
      lotsCount: lots.length,
      firstTime: firstTime || '-',
      lastTime: lastTime || '-'
    },
    hourly,
    machines,
    lots
  };
}

/**
 * Generates styled 7-sheet Excel Daily Inspection Report (`.xlsx`):
 *  1. Daily Summary (Group + Table/Roll Machine + Hourly summary)
 *  2. Hourly Report
 *  3. Checker Report
 *  4. Table & Roll Machine
 *  5. Grey
 *  6. Unwash
 *  7. Finished
 */
async function buildInspectionExcelWorkbook(params = {}) {
  const snapRes = await loadVendorInspectionSnapshot(params.forceRefresh === true);
  // Compute across all 3 groups (honoring date, time window, machineType, checkerScope, vendor, etc.)
  const ctx = await computeFilteredDataset({ ...params, group: 'ALL' }, snapRes.data);
  const { range, timeLabel, activeSlices, matched, machineSummary, hourlyBreakdown, checkerBreakdown, machineBreakdown, isPeriodMode } = ctx;
  const sortBy = cleanStr(params.sortBy || 'chk_desc');

  const byGroup = {
    GREY: sortLotRows(matched.filter(r => r.group === 'GREY'), sortBy),
    UNWASH: sortLotRows(matched.filter(r => r.group === 'UNWASH'), sortBy),
    FINISHED: sortLotRows(matched.filter(r => r.group === 'FINISHED'), sortBy)
  };

  const notes = [];
  if (timeLabel) notes.push(`Time: ${timeLabel}`);
  if (params.stationGroup && params.stationGroup !== 'ALL') notes.push(`Station: ${STATION_META[params.stationGroup]?.label || params.stationGroup}`);
  if (params.machineType && params.machineType !== 'ALL') notes.push(`Machine: ${MACHINE_META[params.machineType]?.label || params.machineType}`);
  if (params.checkerScope && params.checkerScope !== 'ALL') notes.push(`Scope: ${params.checkerScope}`);
  if (params.division && params.division !== 'ALL') notes.push(`Div: ${params.division}`);
  if (params.vendor && params.vendor !== 'ALL') notes.push(`Vendor: ${params.vendor}`);
  if (params.checker && params.checker !== 'ALL') notes.push(`Checker: ${params.checker}`);
  if (params.search) notes.push(`Search: ${params.search}`);
  const filterText = notes.length ? notes.join('  |  ') : 'None (Full period)';
  const generatedAt = new Date().toLocaleString('en-IN', { hour12: true });

  // ---- Sheet 1: Daily Summary ----
  const sumCols = 14;
  const lastSum = colIndexToLetter(sumCols - 1);
  const sumRows = [], sumMerges = [], sumHeights = { 1: 30, 2: 22, 4: 24, 5: 28 };
  sumRows.push([{ v: 'Dinesh Exports Pvt Ltd — Daily Cloth Inspection Report', s: STYLE.TITLE }, ...Array(sumCols - 1).fill({ v: '', s: STYLE.TITLE })]);
  sumMerges.push(`A1:${lastSum}1`);
  sumRows.push([{ v: `Period: ${range.label}   |   ${timeLabel ? `Time: ${timeLabel}   |   ` : ''}Filters: ${filterText}   |   Generated: ${generatedAt}`, s: STYLE.SUBTITLE }, ...Array(sumCols - 1).fill({ v: '', s: STYLE.SUBTITLE })]);
  sumMerges.push(`A2:${lastSum}2`);
  sumRows.push([]);

  // 1. Group-Wise Summary
  sumRows.push([{ v: '1. GROUP-WISE SUMMARY (Grey · Unwash · Finished)', s: STYLE.SEC_SUMMARY }, ...Array(sumCols - 1).fill({ v: '', s: STYLE.SEC_SUMMARY })]);
  sumMerges.push(`A4:${lastSum}4`);
  sumRows.push(['Group', 'Lots', 'Pcs', 'Checked Mtr', 'Table Mtr', 'Roll MC Mtr', 'Not Assigned', 'OK Mtr', 'Pass %', 'Return Mtr', 'Bit Mtr', 'Rej %', 'Short Mtr', 'Lot Pending Bal'].map(h => ({ v: h, s: STYLE.HDR_SLATE })));
  GROUP_ORDER.forEach((gKey, i) => {
    const s = summarizeRows(byGroup[gKey]);
    const z = i % 2 === 1;
    sumRows.push([
      { v: GROUP_META[gKey].label, s: STYLE.BOLD_LBL },
      { v: s.lots, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: s.chkPcs, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: s.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.tableMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.rollMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.unassignedMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.passPct, s: s.chkMtr > 0 ? (s.passPct >= 98 ? STYLE.GREEN_C : s.passPct >= 95 ? STYLE.AMBER_C : STYLE.RED_C) : STYLE.PCT },
      { v: s.rtnMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.bitMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.rejPct, s: s.rejPct > 2 ? STYLE.RED_C : (z ? STYLE.PCT_Z : STYLE.PCT) },
      { v: s.shortMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: s.unchkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC }
    ]);
  });
  const grand = summarizeRows(matched);
  sumRows.push([
    { v: 'GRAND TOTAL', s: STYLE.TOT_TXT }, { v: grand.lots, s: STYLE.TOT_INT }, { v: grand.chkPcs, s: STYLE.TOT_INT },
    { v: grand.chkMtr, s: STYLE.TOT_DEC }, { v: grand.tableMtr, s: STYLE.TOT_DEC }, { v: grand.rollMtr, s: STYLE.TOT_DEC },
    { v: grand.unassignedMtr, s: STYLE.TOT_DEC }, { v: grand.okMtr, s: STYLE.TOT_DEC }, { v: grand.passPct, s: STYLE.TOT_PCT },
    { v: grand.rtnMtr, s: STYLE.TOT_DEC }, { v: grand.bitMtr, s: STYLE.TOT_DEC }, { v: grand.rejPct, s: STYLE.TOT_PCT },
    { v: grand.shortMtr, s: STYLE.TOT_DEC }, { v: grand.unchkMtr, s: STYLE.TOT_DEC }
  ]);

  // 2. Table vs Roll Machine Summary
  sumRows.push([]);
  const mr = sumRows.length + 1;
  sumHeights[mr] = 24; sumHeights[mr + 1] = 26;
  sumRows.push([{ v: '2. TABLE vs ROLL MACHINE SPLIT', s: STYLE.SEC_SUMMARY }, ...Array(sumCols - 1).fill({ v: '', s: STYLE.SEC_SUMMARY })]);
  sumMerges.push(`A${mr}:${lastSum}${mr}`);
  sumRows.push(['Type', 'Machines', 'Checkers', 'Lots', 'Pcs', 'Checked Mtr', 'Share %', 'Grey Mtr', 'Unwash Mtr', 'Finished Mtr', 'OK Mtr', 'Pass %', 'Rtn Mtr', 'Bit Mtr'].map(h => ({ v: h, s: STYLE.HDR_SLATE })));
  MACHINE_ORDER.forEach((mKey, i) => {
    const m = machineSummary[mKey];
    const z = i % 2 === 1;
    sumRows.push([
      { v: m.label, s: STYLE.BOLD_LBL },
      { v: m.machinesCount, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.checkersCount, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.lots, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.pcs, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.sharePct, s: z ? STYLE.PCT_Z : STYLE.PCT },
      { v: m.greyMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.unwashMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.finishedMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.passPct, s: z ? STYLE.PCT_Z : STYLE.PCT },
      { v: m.rtnMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.bitMtr, s: z ? STYLE.DEC_Z : STYLE.DEC }
    ]);
  });

  // 3. Hourly Summary Snapshot
  if (hourlyBreakdown.length > 0) {
    sumRows.push([]);
    const hr = sumRows.length + 1;
    sumHeights[hr] = 24; sumHeights[hr + 1] = 26;
    sumRows.push([{ v: '3. HOUR-BY-HOUR OUTPUT SNAPSHOT', s: STYLE.SEC_SUMMARY }, ...Array(sumCols - 1).fill({ v: '', s: STYLE.SEC_SUMMARY })]);
    sumMerges.push(`A${hr}:${lastSum}${hr}`);
    sumRows.push(['Hour Slot', 'Lots', 'Checkers', 'Pcs', 'Total Mtr', 'Table Mtr', 'Roll MC Mtr', 'Not Assigned', 'Grey Mtr', 'Unwash Mtr', 'Finished Mtr', 'OK Mtr', 'Pass %', 'Rtn + Bit'].map(h => ({ v: h, s: STYLE.HDR_SLATE })));
    hourlyBreakdown.forEach((h, i) => {
      const z = i % 2 === 1;
      sumRows.push([
        { v: h.label, s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
        { v: h.lotsCount, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.checkersCount, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.pcs, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.tableMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.rollMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.unassignedMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.greyMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.unwashMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.finishedMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.passPct, s: z ? STYLE.PCT_Z : STYLE.PCT },
        { v: h.rejMtr, s: z ? STYLE.DEC_Z : STYLE.DEC }
      ]);
    });
  }

  const sheets = [{
    name: 'Daily Summary', tabColor: '3730A3',
    columns: [{ width: 20 }, { width: 10 }, { width: 10 }, { width: 14 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 11 }, { width: 12 }, { width: 12 }, { width: 11 }, { width: 12 }, { width: 15 }],
    rows: sumRows, merges: sumMerges, freezeRow: 5, rowHeights: sumHeights
  }];

  // ---- Sheet 2: Hourly Report ----
  if (hourlyBreakdown.length > 0) {
    const hHdr = ['Hour Slot', 'Lots', 'Checkers', 'Machines', 'Pcs', 'Checked Mtr', 'Table Mtr', 'Roll MC Mtr', 'Not Assigned', 'Grey Mtr', 'Unwash Mtr', 'Finished Mtr', 'OK Mtr', 'Pass %', 'Return Mtr', 'Bit Mtr'];
    const hLast = colIndexToLetter(hHdr.length - 1);
    const hRows = [
      [{ v: `HOUR-BY-HOUR INSPECTION OUTPUT — ${range.label}`, s: STYLE.SEC_SUMMARY }, ...Array(hHdr.length - 1).fill({ v: '', s: STYLE.SEC_SUMMARY })],
      [{ v: `Filters: ${filterText}`, s: STYLE.SUBTITLE }, ...Array(hHdr.length - 1).fill({ v: '', s: STYLE.SUBTITLE })],
      hHdr.map(h => ({ v: h, s: STYLE.HDR_SLATE }))
    ];
    let hTot = { pcs: 0, chk: 0, tbl: 0, rol: 0, una: 0, g: 0, u: 0, f: 0, ok: 0, rtn: 0, bit: 0 };
    hourlyBreakdown.forEach((h, i) => {
      const z = i % 2 === 1;
      hTot.pcs += h.pcs; hTot.chk += h.chkMtr; hTot.tbl += h.tableMtr; hTot.rol += h.rollMtr; hTot.una += h.unassignedMtr;
      hTot.g += h.greyMtr; hTot.u += h.unwashMtr; hTot.f += h.finishedMtr; hTot.ok += h.okMtr; hTot.rtn += h.rtnMtr; hTot.bit += h.bitMtr;
      hRows.push([
        { v: h.label, s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
        { v: h.lotsCount, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.checkersCount, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.tablesCount, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.pcs, s: z ? STYLE.INT_Z : STYLE.INT },
        { v: h.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.tableMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.rollMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.unassignedMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.greyMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.unwashMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.finishedMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.passPct, s: z ? STYLE.PCT_Z : STYLE.PCT },
        { v: h.rtnMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
        { v: h.bitMtr, s: z ? STYLE.DEC_Z : STYLE.DEC }
      ]);
    });
    hRows.push([
      { v: 'TOTAL', s: STYLE.TOT_TXT }, { v: '', s: STYLE.TOT_TXT }, { v: '', s: STYLE.TOT_TXT }, { v: '', s: STYLE.TOT_TXT },
      { v: hTot.pcs, s: STYLE.TOT_INT }, { v: round2(hTot.chk), s: STYLE.TOT_DEC },
      { v: round2(hTot.tbl), s: STYLE.TOT_DEC }, { v: round2(hTot.rol), s: STYLE.TOT_DEC }, { v: round2(hTot.una), s: STYLE.TOT_DEC },
      { v: round2(hTot.g), s: STYLE.TOT_DEC }, { v: round2(hTot.u), s: STYLE.TOT_DEC }, { v: round2(hTot.f), s: STYLE.TOT_DEC },
      { v: round2(hTot.ok), s: STYLE.TOT_DEC }, { v: hTot.chk > 0 ? round2((hTot.ok / hTot.chk) * 100) : 0, s: STYLE.TOT_PCT },
      { v: round2(hTot.rtn), s: STYLE.TOT_DEC }, { v: round2(hTot.bit), s: STYLE.TOT_DEC }
    ]);
    sheets.push({
      name: 'Hourly Report', tabColor: '0284C7',
      columns: [16, 9, 10, 10, 9, 14, 13, 13, 13, 12, 12, 13, 13, 10, 12, 11].map(width => ({ width })),
      rows: hRows, merges: [`A1:${hLast}1`, `A2:${hLast}2`], freezeRow: 3, autoFilter: `A3:${hLast}${3 + hourlyBreakdown.length}`, rowHeights: { 1: 28, 2: 20, 3: 28 }
    });
  }

  // ---- Sheet 3: Checker Report ----
  const cHdr = ['Checker', 'Type', 'Group(s)', 'Machine(s)', 'Tables / Roll MC', 'First Time', 'Last Time', 'Active Hrs', 'Lots', 'Pcs', 'Checked Mtr', 'Avg Mtr/Hr', 'Table Mtr', 'Roll MC Mtr', 'Grey Mtr', 'Unwash Mtr', 'Finished Mtr', 'OK Mtr', 'Pass %', 'Return Mtr', 'Bit Mtr'];
  const cLast = colIndexToLetter(cHdr.length - 1);
  const cRows = [
    [{ v: `CHECKER-WISE INSPECTION OUTPUT — ${range.label}`, s: STYLE.SEC_SUMMARY }, ...Array(cHdr.length - 1).fill({ v: '', s: STYLE.SEC_SUMMARY })],
    [{ v: `Checkers: ${checkerBreakdown.length}  |  Filters: ${filterText}`, s: STYLE.SUBTITLE }, ...Array(cHdr.length - 1).fill({ v: '', s: STYLE.SUBTITLE })],
    cHdr.map(h => ({ v: h, s: STYLE.HDR_SLATE }))
  ];
  checkerBreakdown.forEach((c, i) => {
    const z = i % 2 === 1;
    cRows.push([
      { v: c.label, t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
      { v: c.isDirect ? 'Direct Checking' : 'In-House', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: (c.groups || []).map(g => GROUP_META[g]?.label || g).join(', '), t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: (c.machineTypes || []).map(m => MACHINE_META[m]?.label || m).join(', '), t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: (c.tables || []).join(', '), t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
      { v: c.firstTime || '-', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: c.lastTime || '-', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: c.activeHours || 0, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: c.lots, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: c.chkPcs, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: c.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.avgMtrPerHr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.tableMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.rollMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.greyMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.unwashMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.finishedMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.passPct, s: c.chkMtr > 0 ? (c.passPct >= 98 ? STYLE.GREEN_C : c.passPct >= 95 ? STYLE.AMBER_C : STYLE.RED_C) : STYLE.PCT },
      { v: c.rtnMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: c.bitMtr, s: z ? STYLE.DEC_Z : STYLE.DEC }
    ]);
  });
  sheets.push({
    name: 'Checker Report', tabColor: '7C3AED',
    columns: [24, 14, 16, 16, 26, 10, 10, 10, 8, 9, 13, 12, 12, 12, 12, 12, 13, 13, 9, 11, 10].map(width => ({ width })),
    rows: cRows, merges: [`A1:${cLast}1`, `A2:${cLast}2`], freezeRow: 3,
    autoFilter: checkerBreakdown.length ? `A3:${cLast}${3 + checkerBreakdown.length}` : undefined, rowHeights: { 1: 28, 2: 20, 3: 28 }
  });

  // ---- Sheet 4: Table & Roll Machine ----
  const mHdr = ['Machine / Table Name', 'Type', 'Group(s)', 'Checkers', 'Lots', 'Active Hrs', 'First Time', 'Last Time', 'Pcs', 'Checked Mtr', 'Avg Mtr/Hr', 'OK Mtr', 'Pass %', 'Return Mtr', 'Bit Mtr'];
  const mLast = colIndexToLetter(mHdr.length - 1);
  const mRows = [
    [{ v: `TABLE & ROLL MACHINE OUTPUT — ${range.label}`, s: STYLE.SEC_SUMMARY }, ...Array(mHdr.length - 1).fill({ v: '', s: STYLE.SEC_SUMMARY })],
    [{ v: `Units: ${machineBreakdown.length}  |  Filters: ${filterText}`, s: STYLE.SUBTITLE }, ...Array(mHdr.length - 1).fill({ v: '', s: STYLE.SUBTITLE })],
    mHdr.map(h => ({ v: h, s: STYLE.HDR_SLATE }))
  ];
  machineBreakdown.forEach((m, i) => {
    const z = i % 2 === 1;
    mRows.push([
      { v: m.label, t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
      { v: m.machineTypeLabel, t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: (m.groups || []).map(g => GROUP_META[g]?.label || g).join(', '), t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: m.checkersCount || 0, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.lots, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.activeHours || 0, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.firstTime || '-', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: m.lastTime || '-', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
      { v: m.chkPcs, s: z ? STYLE.INT_Z : STYLE.INT },
      { v: m.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.avgMtrPerHr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.passPct, s: z ? STYLE.PCT_Z : STYLE.PCT },
      { v: m.rtnMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
      { v: m.bitMtr, s: z ? STYLE.DEC_Z : STYLE.DEC }
    ]);
  });
  sheets.push({
    name: 'Table & Roll Machine', tabColor: '0F766E',
    columns: [24, 14, 16, 10, 8, 10, 10, 10, 9, 13, 12, 13, 9, 11, 10].map(width => ({ width })),
    rows: mRows, merges: [`A1:${mLast}1`, `A2:${mLast}2`], freezeRow: 3,
    autoFilter: machineBreakdown.length ? `A3:${mLast}${3 + machineBreakdown.length}` : undefined, rowHeights: { 1: 28, 2: 20, 3: 28 }
  });

  // ---- Sheets 5, 6, 7: Grey / Unwash / Finished ----
  const dHdr = [
    'Check Date', 'Time', 'Group', 'Type', 'Lot No', 'Design No', 'Div', 'Vendor / Mill',
    'Table / Machine', 'Checker', 'PO / Order No', 'DC No', 'Inw Type', 'Lot Inw Mtr',
    'Pcs', 'Checked Mtr', 'Table Mtr', 'Roll MC Mtr', 'OK Mtr', 'Pass %',
    'Return Mtr', 'Bit Mtr', 'Rej %', 'Short Mtr', 'Excess Mtr', 'Lot Bal', 'Defects', 'Status'
  ];
  const dWidths = [11, 12, 9, 12, 11, 16, 6, 26, 20, 19, 17, 11, 14, 12, 8, 13, 12, 12, 13, 9, 11, 10, 9, 11, 11, 12, 22, 12];
  const dLast = colIndexToLetter(dHdr.length - 1);

  for (const gKey of GROUP_ORDER) {
    const meta = GROUP_META[gKey];
    const list = byGroup[gKey];
    const gSum = summarizeRows(list);
    const sRows = [
      [{ v: `${meta.label.toUpperCase()} INSPECTION — ${range.label}`, s: meta.secStyle }, ...Array(dHdr.length - 1).fill({ v: '', s: meta.secStyle })],
      [{ v: `Lots: ${gSum.lots}  |  Checked: ${gSum.chkMtr.toFixed(2)} m  |  Table: ${gSum.tableMtr.toFixed(2)} m  |  Roll MC: ${gSum.rollMtr.toFixed(2)} m  |  OK: ${gSum.okMtr.toFixed(2)} m (${gSum.passPct.toFixed(2)}%)`, s: STYLE.SUBTITLE }, ...Array(dHdr.length - 1).fill({ v: '', s: STYLE.SUBTITLE })],
      dHdr.map(h => ({ v: h, s: meta.hdrStyle }))
    ];
    if (!list.length) {
      sRows.push([{ v: `No ${meta.label} records for ${range.label}.`, s: STYLE.TXT_C }, ...Array(dHdr.length - 1).fill({ v: '', s: STYLE.TXT })]);
    } else {
      list.forEach((r, idx) => {
        const z = idx % 2 === 1;
        sRows.push([
          { v: r.lastChkDate || r.inwDate || '-', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
          { v: r.timeSpan || '-', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
          { v: meta.label, s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
          { v: r.machineTypeLabel || '-', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
          { v: r.lotNo || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.designNo || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.orgSh || '-', t: 's', s: z ? STYLE.TXT_CZ : STYLE.TXT_C },
          { v: r.vendorName || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.tableNo || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.checkerName || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.vOrder || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.dcNo || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.inwType || '-', t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.inwMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.chkPcs, s: z ? STYLE.INT_Z : STYLE.INT },
          { v: r.chkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.tableMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.rollMtr || 0, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.okMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.passPct, s: r.chkMtr > 0 ? (r.passPct >= 98 ? STYLE.GREEN_C : r.passPct >= 95 ? STYLE.AMBER_C : STYLE.RED_C) : STYLE.PCT },
          { v: r.rtnMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.bitMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.rejPct, s: r.rejPct > 2 ? STYLE.RED_C : (z ? STYLE.PCT_Z : STYLE.PCT) },
          { v: r.shortMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.excessMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: r.unchkMtr, s: z ? STYLE.DEC_Z : STYLE.DEC },
          { v: (r.defectTags || []).join(', '), t: 's', s: z ? STYLE.TXT_Z : STYLE.TXT },
          { v: r.statusLabel, t: 's', s: r.statusCode === 'CHECKED' ? STYLE.GREEN_C : r.statusCode === 'PARTIAL' ? STYLE.AMBER_C : STYLE.RED_C }
        ]);
      });
      sRows.push([
        { v: `TOTAL (${gSum.lots})`, s: STYLE.TOT_TXT }, ...Array(12).fill({ v: '', s: STYLE.TOT_TXT }),
        { v: gSum.inwMtr, s: STYLE.TOT_DEC }, { v: gSum.chkPcs, s: STYLE.TOT_INT }, { v: gSum.chkMtr, s: STYLE.TOT_DEC },
        { v: gSum.tableMtr, s: STYLE.TOT_DEC }, { v: gSum.rollMtr, s: STYLE.TOT_DEC }, { v: gSum.okMtr, s: STYLE.TOT_DEC },
        { v: gSum.passPct, s: STYLE.TOT_PCT }, { v: gSum.rtnMtr, s: STYLE.TOT_DEC }, { v: gSum.bitMtr, s: STYLE.TOT_DEC },
        { v: gSum.rejPct, s: STYLE.TOT_PCT }, { v: gSum.shortMtr, s: STYLE.TOT_DEC }, { v: gSum.excessMtr, s: STYLE.TOT_DEC },
        { v: gSum.unchkMtr, s: STYLE.TOT_DEC }, { v: '', s: STYLE.TOT_TXT }, { v: '', s: STYLE.TOT_TXT }
      ]);
    }
    sheets.push({
      name: meta.label, tabColor: meta.tabColor,
      columns: dWidths.map(width => ({ width })),
      rows: sRows, merges: [`A1:${dLast}1`, `A2:${dLast}2`], freezeRow: 3,
      autoFilter: list.length ? `A3:${dLast}${3 + list.length}` : undefined, rowHeights: { 1: 28, 2: 20, 3: 28 }
    });
  }

  const buffer = buildXlsxBuffer(sheets);
  const datePart = range.fromDate && range.toDate
    ? (range.fromDate === range.toDate ? range.fromDate : `${range.fromDate}_to_${range.toDate}`)
    : (range.preset === 'all' ? 'All_Dates' : getServerTodayIso());
  const timePart = timeLabel ? `_${timeLabel.replace(/[^0-9]+/g, '-')}` : '';
  return { buffer, filename: `Inspection_Daily_Report_${datePart}${timePart}.xlsx` };
}

/**
 * Piece-level drill-down for a specific Lot across EITHER PCC OR CIC.
 */
async function getVendorInspectionDetail({ lotNo = '', designNo = '', src = '', group = '' } = {}) {
  const ln = cleanStr(lotNo);
  const dn = cleanStr(designNo);
  if (!ln && !dn) return null;

  let effectiveSrc = cleanStr(src).toUpperCase();
  if (effectiveSrc !== 'PCC' && effectiveSrc !== 'CIC') {
    effectiveSrc = /^FI|^FP|^FSR/i.test(ln) ? 'CIC' : 'PCC';
  }
  const isCic = effectiveSrc === 'CIC';
  const chkTable = isCic ? 'Cloth_Inw_Chk' : 'Production_Cloth_Chk';
  const inwTable = isCic ? 'Cloth_Final_Inw' : 'Vendor_Cloth_Inw';
  const tblCol = isCic ? 'Tabel_No' : 'Tableno';

  const params = {};
  const chkConds = ["LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'"];
  const inwConds = ["LTRIM(RTRIM(ISNULL(year_id, ''))) <> 'year_id'"];
  if (ln) { params.ln = ln; chkConds.push("LTRIM(RTRIM(ISNULL(Lotno, ''))) = @ln"); inwConds.push("LTRIM(RTRIM(ISNULL(Lotno, ''))) = @ln"); }
  if (dn) { params.dn = dn; chkConds.push("LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn"); inwConds.push("LTRIM(RTRIM(ISNULL(DesignNo, ''))) = @dn"); }

  const [chkRows, inwRows] = await Promise.all([
    executeReadOnlyQuery(`
      SELECT
        CONVERT(varchar(10), chkdt, 120) AS chkDate,
        CONVERT(varchar(5), Sdate, 108) AS chkTime,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(yname, ''))) AS vendorName,
        LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
        LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(APcno, ''))) AS apcNo,
        LTRIM(RTRIM(ISNULL(Pcno, ''))) AS pcNo,
        ISNULL(inw_mtr, 0) AS rollMtr,
        ISNULL(Chk_Mtr, 0) AS chkMtr,
        ISNULL(okmtr, 0) AS okMtr,
        ISNULL(Rtn_mtr, 0) AS rtnMtr,
        ISNULL(BitMtr, 0) AS bitMtr,
        ISNULL(Sh_Ex, 0) AS shEx,
        ISNULL(delivery, 0) AS delivery,
        ISNULL(Points, 0) AS points,
        LTRIM(RTRIM(ISNULL(damage, ''))) AS damage,
        LTRIM(RTRIM(ISNULL(checker, ''))) AS checkerName,
        LTRIM(RTRIM(ISNULL(${tblCol}, ''))) AS tableNo,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.${chkTable}
      WHERE ${chkConds.join(' AND ')}
      ORDER BY chkdt DESC, Sdate DESC, APcno ASC, Pcno ASC
    `, params),
    executeReadOnlyQuery(`
      SELECT
        CONVERT(varchar(10), Inwdt, 120) AS inwDate,
        LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
        LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS designNo,
        LTRIM(RTRIM(ISNULL(yname, ''))) AS vendorName,
        LTRIM(RTRIM(ISNULL(Inw_type, ''))) AS inwType,
        LTRIM(RTRIM(ISNULL(V_order, ''))) AS vOrder,
        LTRIM(RTRIM(ISNULL(DCNo, ''))) AS dcNo,
        LTRIM(RTRIM(ISNULL(inwpcno, ''))) AS apcNo,
        LTRIM(RTRIM(ISNULL(Loom, ''))) AS loomNo,
        LTRIM(RTRIM(ISNULL(Fabric_Name, ''))) AS fabricName,
        ISNULL(Mtr, 0) AS rollMtr,
        LTRIM(RTRIM(ISNULL(remarks, ''))) AS remarks
      FROM Dinesh_Weaving_ERP.dbo.${inwTable}
      WHERE ${inwConds.join(' AND ')}
      ORDER BY Inwdt ASC, inwpcno ASC
    `, params)
  ]);

  const inwByApc = new Map();
  let totalInwMtr = 0;
  for (const iw of inwRows) {
    const key = cleanStr(iw.apcNo).toUpperCase();
    totalInwMtr += Number(iw.rollMtr) || 0;
    if (key) inwByApc.set(key, iw);
  }

  const seenApc = new Set(), checkedApc = new Set();
  let totalChkMtr = 0, totalOkMtr = 0, totalRtnMtr = 0, totalBitMtr = 0;
  let totalShortMtr = 0, totalExcessMtr = 0, totalPoints = 0, dlyOkMtr = 0, stkOkMtr = 0;
  const pieces = [];
  for (const c of chkRows) {
    const apcKey = cleanStr(c.apcNo).toUpperCase();
    const isSplit = apcKey && seenApc.has(apcKey);
    if (apcKey) { seenApc.add(apcKey); checkedApc.add(apcKey); }
    const iw = inwByApc.get(apcKey) || null;
    const shEx = round2(c.shEx);
    totalChkMtr += Number(c.chkMtr) || 0;
    totalOkMtr += Number(c.okMtr) || 0;
    totalRtnMtr += Number(c.rtnMtr) || 0;
    totalBitMtr += Number(c.bitMtr) || 0;
    if (shEx > 0) totalShortMtr += shEx; else if (shEx < 0) totalExcessMtr += -shEx;
    totalPoints += Number(c.points) || 0;
    if (c.delivery) dlyOkMtr += Number(c.okMtr) || 0; else stkOkMtr += Number(c.okMtr) || 0;

    const pGrp = classifyTableNoJs(c.tableNo, effectiveSrc);
    const mType = classifyMachineTypeJs(c.tableNo);
    pieces.push({
      isUnchecked: false, isSplit,
      group: pGrp, groupLabel: GROUP_META[pGrp]?.label || pGrp,
      machineType: mType, machineTypeLabel: MACHINE_META[mType]?.label || mType,
      inwDate: iw ? iw.inwDate : '', chkDate: c.chkDate || '', chkTime: cleanStr(c.chkTime),
      apcNo: c.apcNo, pcNo: c.pcNo,
      rollMtr: isSplit ? 0 : round2(iw ? iw.rollMtr : c.rollMtr),
      chkMtr: round2(c.chkMtr), okMtr: round2(c.okMtr), rtnMtr: round2(c.rtnMtr), bitMtr: round2(c.bitMtr),
      shEx, points: round2(c.points), damage: cleanDash(c.damage),
      checkerName: cleanDash(c.checkerName), tableNo: cleanDash(c.tableNo),
      status: c.rtnMtr > 0.01 ? 'Return' : (c.bitMtr > 0.01 ? 'Bit' : (c.delivery ? 'Delivered' : 'In Stock')),
      remarks: cleanDash(c.remarks)
    });
  }

  let unchkCount = 0, unchkMtr = 0;
  for (const iw of inwRows) {
    const key = cleanStr(iw.apcNo).toUpperCase();
    if (key && checkedApc.has(key)) continue;
    unchkCount += 1; unchkMtr += Number(iw.rollMtr) || 0;
    pieces.push({
      isUnchecked: true, isSplit: false,
      group: isCic ? 'FINISHED' : 'GREY', groupLabel: isCic ? 'Finished' : 'Grey',
      machineType: 'UNASSIGNED', machineTypeLabel: 'Not Assigned',
      inwDate: iw.inwDate || '', chkDate: '', chkTime: '',
      apcNo: iw.apcNo, pcNo: '', rollMtr: round2(iw.rollMtr),
      chkMtr: 0, okMtr: 0, rtnMtr: 0, bitMtr: 0, shEx: 0, points: 0,
      damage: '', checkerName: '', tableNo: '', status: 'Unchecked', remarks: cleanDash(iw.remarks)
    });
  }

  const head = inwRows[0] || chkRows[0] || {};
  const lotGrp = GROUP_ORDER.includes(cleanStr(group).toUpperCase()) ? cleanStr(group).toUpperCase() : (pieces[0]?.group || (isCic ? 'FINISHED' : 'GREY'));
  return {
    src: effectiveSrc, group: lotGrp, groupLabel: GROUP_META[lotGrp]?.label || lotGrp,
    lotNo: ln || cleanStr(head.lotNo), designNo: dn || cleanStr(head.designNo),
    vendorName: cleanStr(head.vendorName), inwType: cleanStr(head.inwType),
    vOrder: cleanDash(head.vOrder), dcNo: cleanDash(head.dcNo), fabricName: cleanDash(head.fabricName),
    totals: {
      totalRollCount: inwRows.length, checkedPieceCount: chkRows.length, uncheckedRollCount: unchkCount,
      inwMtr: round2(totalInwMtr), chkMtr: round2(totalChkMtr), unchkMtr: round2(unchkMtr),
      okMtr: round2(totalOkMtr), rtnMtr: round2(totalRtnMtr), bitMtr: round2(totalBitMtr),
      shortMtr: round2(totalShortMtr), excessMtr: round2(totalExcessMtr),
      dlyOkMtr: round2(dlyOkMtr), stkOkMtr: round2(stkOkMtr), totalPoints: round2(totalPoints)
    },
    pieces
  };
}

module.exports = {
  loadVendorInspectionSnapshot,
  getVendorInspectionReport,
  getCheckerDetail,
  buildInspectionExcelWorkbook,
  getVendorInspectionDetail,
  getServerTodayIso
};
