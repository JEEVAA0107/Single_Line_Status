/**
 * OCR Profit & Loss Service (BuyerOrder_AllExpAbs.rpt -> dbo.BuyOrd_AllExpAmtAbs & dbo.BuyOrd_AllExpDetails)
 *
 * STRICTLY READ-ONLY.
 * Performance optimization: dbo.BuyOrd_AllExpAmtAbs uses 13 correlated scalar subqueries per row
 * (~18.6s for TOP 3 rows!). This service runs the exact same 16 underlying GROUP BY aggregations
 * in parallel (~1.2s total for all 16,222 orders), joins in JS via uppercase-keyed Maps
 * (matching SQL Server CI collation), and caches via SWR (2 min fresh / 20 min stale).
 *
 * Exact ERP view formulas preserved:
 *   ClPurAmt  = GryYnAmt + PureClothPurAmt
 *   Expen     = ClPurAmt + SizingAmt + WeavingAmt + WashingAmt + DyeingAmt + OthAmt
 *   NetExpen  = Expen - YnRtnAmt - DebtAmt
 *   profit_loss = Des_Value - NetExpen
 */
const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe } = require('../utils/cache');

const DATASET_FRESH_MS = 2 * 60 * 1000;
const DATASET_STALE_MS = 20 * 60 * 1000;

function round2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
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

function buildMap(rows, valFn) {
  const m = new Map();
  for (const r of rows) {
    const k = cleanStr(r.dn).toUpperCase();
    if (k) m.set(k, valFn(r));
  }
  return m;
}

async function loadOcrDataset(forceRefresh = false) {
  const result = await fetchWithDedupe('ocrPnl:dataset', DATASET_FRESH_MS, DATASET_STALE_MS, async () => {
    const t0 = Date.now();
    const [
      baseRows,
      graRows,
      clothSalesRows,
      grySalesRows,
      yarnDelRows,
      clothPurRows,
      sizingRows,
      vendorBillRows,
      dlBulkRows,
      washingRows,
      dyeingRows,
      inwChkRows,
      packRows,
      yarnRetRows,
      debitRows,
      othRows,
      trfRows,
      lotTrfRows,
      lotBillRows,
      poRateRows,
      vciInwRows,
      salesChgRows,
      grySalesChgRows,
      washingLotRows
    ] = await Promise.all([
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          LTRIM(RTRIM(ISNULL(Year_id, ''))) AS yearId,
          refno,
          CONVERT(varchar(10), refdt, 120) AS orderDate,
          LTRIM(RTRIM(ISNULL(ord_type, ''))) AS orderType,
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS designNo,
          LTRIM(RTRIM(ISNULL(pnam, ''))) AS buyerName,
          LTRIM(RTRIM(ISNULL(pnamaly, ''))) AS buyerAlias,
          LTRIM(RTRIM(ISNULL(Certifed, ''))) AS certified,
          LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS merchandiser,
          LTRIM(RTRIM(ISNULL(anam, ''))) AS agentName,
          ISNULL(Order_Mtr, 0) AS orderMtr,
          ISNULL(AMD_Mtr, 0) AS amdMtr,
          LTRIM(RTRIM(ISNULL(Fabric_type, ''))) AS fabricType,
          ISNULL(Price, 0) AS nPrice,
          LTRIM(RTRIM(ISNULL(Uom, 'MTR'))) AS uom,
          LTRIM(RTRIM(ISNULL(Print_name, ''))) AS quality,
          CONVERT(varchar(10), comp_dt, 120) AS dueDate,
          LTRIM(RTRIM(ISNULL(Combo, ''))) AS combo,
          ISNULL(Com, 0) AS com,
          LTRIM(RTRIM(ISNULL(Party_Style, ''))) AS partyStyle,
          ISNULL(Statecode, 0) AS stateCode,
          ISNULL(INR, 0) AS inr,
          LTRIM(RTRIM(ISNULL(Country, ''))) AS country,
          LTRIM(RTRIM(ISNULL(Currency, ''))) AS currency,
          ISNULL(Des_Mtr, 0) AS bpDesMtr,
          ISNULL(gry_Des_Mtr, 0) AS bpGryDesMtr
        FROM Dinesh_Weaving_ERP.dbo.BuyOrd_Posting
        WHERE ISNULL(Order_Mtr, 0) + ISNULL(AMD_Mtr, 0) <> 0
          AND Designno IS NOT NULL
          AND LTRIM(RTRIM(Designno)) <> ''
        ORDER BY refdt DESC, refno DESC
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(mtr, 0)) AS mtr, SUM(ISNULL(Taxvalue, 0)) AS taxVal
        FROM Dinesh_Weaving_ERP.dbo.Cloth_GRA_ALL
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Mtr, 0) * ISNULL(Rate, 0) * ISNULL(INR, 0)) AS val
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Mtr, 0) * ISNULL(Rate, 0)) AS val
        FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_Sales
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_Delivery
        WHERE Delivery_Type IN ('Dyeing', 'Warping/Sizing') AND DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Purch_Bill
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(Mill)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.WarpSizing_Bill
        WHERE EntType = 'Without Set Entry' AND Mill IS NOT NULL
        GROUP BY LTRIM(RTRIM(Mill))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.Vendor_bill
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.DLBulkDevelopment_Entry
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT
          dn,
          SUM(stageAmt) AS amt,
          SUM(stageRcvdMtr) AS rcvdMtr,
          MAX(stageBillMtr) AS billMtr,
          MAX(stageRcvdMtr) AS maxRcvdMtr
        FROM (
          SELECT
            LTRIM(RTRIM(DesignNo)) AS dn,
            LTRIM(RTRIM(ISNULL(NULLIF(LTRIM(RTRIM(OrdNo)), ''), '-'))) AS ordKey,
            LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyKey,
            SUM(ISNULL(Amt, 0)) AS stageAmt,
            SUM(ISNULL(RcvdMtr, 0)) AS stageRcvdMtr,
            SUM(ISNULL(BillMtr, 0)) AS stageBillMtr
          FROM Dinesh_Weaving_ERP.dbo.Washing_Bill
          WHERE DesignNo IS NOT NULL
          GROUP BY
            LTRIM(RTRIM(DesignNo)),
            LTRIM(RTRIM(ISNULL(NULLIF(LTRIM(RTRIM(OrdNo)), ''), '-'))),
            LTRIM(RTRIM(ISNULL(pnam, '')))
        ) w
        GROUP BY dn
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.Dyeing_Bill
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(okmtr, 0)) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Inw_Chk
        WHERE delivery = 0 AND DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(PC_Mtr, 0)) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Packing
        WHERE Billed = 0 AND DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.Yarn_InWard
        WHERE Intyp = 'Return' AND DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT LTRIM(RTRIM(DesignNo)) AS dn, SUM(ISNULL(Amt, 0)) AS amt
        FROM Dinesh_Weaving_ERP.dbo.DebitNote
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(DesignNo)) AS dn,
          SUM(ISNULL(Amt, 0)) AS amt,
          SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(Exp_Head, '')))) = 'FABRIC COST' THEN ISNULL(Amt, 0) ELSE 0 END) AS fabCostAmt
        FROM Dinesh_Weaving_ERP.dbo.OtherGeneral_IBPOExpenses
        WHERE DesignNo IS NOT NULL
        GROUP BY LTRIM(RTRIM(DesignNo))
      `),
      executeReadOnlyQuery(`
        SELECT
          Dcno AS dcNo,
          LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
          CONVERT(varchar(10), Dcdt, 120) AS trfDate,
          LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
          LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
          LTRIM(RTRIM(inward_Designno)) AS fromDesign,
          LTRIM(RTRIM(DesignNo)) AS toDesign,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
          COUNT(*) AS pcs,
          SUM(ISNULL(Mtr, 0)) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Delivery
        WHERE ISNULL(LTRIM(RTRIM(inward_Designno)), '') <> ''
          AND ISNULL(LTRIM(RTRIM(DesignNo)), '') <> ''
          AND LTRIM(RTRIM(inward_Designno)) <> LTRIM(RTRIM(DesignNo))
        GROUP BY Dcno, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120),
                 LTRIM(RTRIM(ISNULL(Dc_type, ''))), LTRIM(RTRIM(ISNULL(Process_type, ''))),
                 LTRIM(RTRIM(inward_Designno)), LTRIM(RTRIM(DesignNo)),
                 LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          Dcno AS dcNo,
          LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))) AS dcNoFull,
          CONVERT(varchar(10), Dcdt, 120) AS trfDate,
          LTRIM(RTRIM(ISNULL(Dc_type, ''))) AS dcType,
          LTRIM(RTRIM(ISNULL(Process_type, ''))) AS processType,
          LTRIM(RTRIM(inw_Designno)) AS fromDesign,
          LTRIM(RTRIM(DesignNo)) AS toDesign,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          LTRIM(RTRIM(ISNULL(Vendor_Name, ''))) AS partyName,
          COUNT(*) AS pcs,
          SUM(ISNULL(Mtr, 0)) AS mtr
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Dly
        WHERE LTRIM(RTRIM(ISNULL(Dc_type, ''))) IN ('LOT Transfer', 'Process Delivery')
          AND ISNULL(LTRIM(RTRIM(inw_Designno)), '') NOT IN ('', '-', '0')
          AND ISNULL(LTRIM(RTRIM(DesignNo)), '') NOT IN ('', '-', '0')
          AND LTRIM(RTRIM(inw_Designno)) <> LTRIM(RTRIM(DesignNo))
          AND LTRIM(RTRIM(inw_Designno)) NOT LIKE '%/%'
        GROUP BY Dcno, LTRIM(RTRIM(ISNULL(Dcno_Yearid, ''))), CONVERT(varchar(10), Dcdt, 120),
                 LTRIM(RTRIM(ISNULL(Dc_type, ''))), LTRIM(RTRIM(ISNULL(Process_type, ''))),
                 LTRIM(RTRIM(inw_Designno)), LTRIM(RTRIM(DesignNo)),
                 LTRIM(RTRIM(ISNULL(Lotno, ''))), LTRIM(RTRIM(ISNULL(Vendor_Name, '')))
        ORDER BY trfDate ASC, dcNo ASC
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          LTRIM(RTRIM(ISNULL(Lotno, ''))) AS lotNo,
          SUM(ISNULL(BillMtr, 0)) AS billMtr,
          SUM(ISNULL(Amt, 0)) AS amt,
          MAX(ISNULL(NULLIF(Rate, 0), ISNULL(BillRate, 0))) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Cloth_Purch_Bill
        WHERE Designno IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(Designno, ''))), LTRIM(RTRIM(ISNULL(Lotno, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
          MAX(ISNULL(Rate, 0)) AS rate
        FROM Dinesh_Weaving_ERP.dbo.Purchase_order_status
        WHERE Designno IS NOT NULL
        GROUP BY LTRIM(RTRIM(ISNULL(Designno, '')))
      `),
      executeReadOnlyQuery(`
        SELECT
          LTRIM(RTRIM(ISNULL(DesignNo, ''))) AS dn,
          SUM(ISNULL(Mtr, 0)) AS inwMtr
        FROM Dinesh_Weaving_ERP.dbo.Vendor_Cloth_Inw
        WHERE DesignNo IS NOT NULL
          AND LTRIM(RTRIM(ISNULL(Inw_type, ''))) IN ('Vendor', 'Purchase')
        GROUP BY LTRIM(RTRIM(ISNULL(DesignNo, '')))
      `),
      executeReadOnlyQuery(`
        SELECT dn, SUM(totChg) AS amt FROM (
          SELECT
            LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
            LTRIM(RTRIM(ISNULL(Year_id, ''))) AS yr,
            LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS org,
            GRANo,
            INVNo,
            MAX(ISNULL(Insur_Chr,0)+ISNULL(Packing_Chr,0)+ISNULL(Tranch_Chr,0)+ISNULL(Courier_Chr,0)+ISNULL(Others,0)
                +ISNULL(other1_amt,0)+ISNULL(other2_amt,0)+ISNULL(other3_amt,0)+ISNULL(other4_amt,0)+ISNULL(other5_amt,0)+ISNULL(other6_amt,0)) AS totChg
          FROM Dinesh_Weaving_ERP.dbo.Cloth_Sales
          WHERE ISNULL(cancel, 0) = 0 AND Designno IS NOT NULL
          GROUP BY LTRIM(RTRIM(ISNULL(Designno, ''))), LTRIM(RTRIM(ISNULL(Year_id, ''))), LTRIM(RTRIM(ISNULL(Org_sh, ''))), GRANo, INVNo
        ) x
        WHERE totChg <> 0
        GROUP BY dn
      `),
      executeReadOnlyQuery(`
        SELECT dn, SUM(totChg) AS amt FROM (
          SELECT
            LTRIM(RTRIM(ISNULL(Designno, ''))) AS dn,
            LTRIM(RTRIM(ISNULL(Year_id, ''))) AS yr,
            LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS org,
            GRANo,
            INVNo,
            MAX(ISNULL(Insur_Chr,0)+ISNULL(Packing_Chr,0)+ISNULL(Tranch_Chr,0)+ISNULL(Courier_Chr,0)+ISNULL(Others,0)
                +ISNULL(other1_amt,0)+ISNULL(other2_amt,0)+ISNULL(other3_amt,0)+ISNULL(other4_amt,0)+ISNULL(other5_amt,0)+ISNULL(other6_amt,0)) AS totChg
          FROM Dinesh_Weaving_ERP.dbo.Gry_Cloth_Sales
          WHERE ISNULL(cancel, 0) = 0 AND Designno IS NOT NULL
          GROUP BY LTRIM(RTRIM(ISNULL(Designno, ''))), LTRIM(RTRIM(ISNULL(Year_id, ''))), LTRIM(RTRIM(ISNULL(Org_sh, ''))), GRANo, INVNo
        ) x
        WHERE totChg <> 0
        GROUP BY dn
      `),
      executeReadOnlyQuery(`
        SELECT
          dn,
          lotNo,
          SUM(stageAmt) AS amt,
          MAX(stageBillMtr) AS billMtr,
          MAX(stageRcvdMtr) AS maxRcvdMtr,
          MAX(stageRate) AS maxRate
        FROM (
          SELECT
            LTRIM(RTRIM(DesignNo)) AS dn,
            LTRIM(RTRIM(ISNULL(PtyDcno, ''))) AS lotNo,
            LTRIM(RTRIM(ISNULL(NULLIF(LTRIM(RTRIM(OrdNo)), ''), '-'))) AS ordKey,
            LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyKey,
            SUM(ISNULL(Amt, 0)) AS stageAmt,
            SUM(ISNULL(BillMtr, 0)) AS stageBillMtr,
            SUM(ISNULL(RcvdMtr, 0)) AS stageRcvdMtr,
            MAX(ISNULL(rate, 0)) AS stageRate
          FROM Dinesh_Weaving_ERP.dbo.Washing_Bill
          WHERE DesignNo IS NOT NULL
            AND ISNULL(LTRIM(RTRIM(PtyDcno)), '') NOT IN ('', '-', '0')
          GROUP BY
            LTRIM(RTRIM(DesignNo)),
            LTRIM(RTRIM(ISNULL(PtyDcno, ''))),
            LTRIM(RTRIM(ISNULL(NULLIF(LTRIM(RTRIM(OrdNo)), ''), '-'))),
            LTRIM(RTRIM(ISNULL(pnam, '')))
        ) wl
        GROUP BY dn, lotNo
      `)
    ]);

    const graMap = buildMap(graRows, r => ({ mtr: Number(r.mtr) || 0, taxVal: Number(r.taxVal) || 0 }));
    const clothSalesMap = buildMap(clothSalesRows, r => Number(r.val) || 0);
    const grySalesMap = buildMap(grySalesRows, r => Number(r.val) || 0);
    const yarnDelMap = buildMap(yarnDelRows, r => Number(r.amt) || 0);
    const clothPurMap = buildMap(clothPurRows, r => Number(r.amt) || 0);
    const sizingMap = buildMap(sizingRows, r => Number(r.amt) || 0);
    const vendorBillMap = buildMap(vendorBillRows, r => Number(r.amt) || 0);
    const dlBulkMap = buildMap(dlBulkRows, r => Number(r.amt) || 0);
    const washingInfoMap = buildMap(washingRows, r => ({
      amt: Number(r.amt) || 0,
      rcvdMtr: Number(r.rcvdMtr) || 0,
      billMtr: Number(r.billMtr) || 0,
      maxRcvdMtr: Number(r.maxRcvdMtr) || 0
    }));
    const washLotRateMap = new Map();
    for (const r of washingLotRows) {
      const dn = cleanStr(r.dn).toUpperCase();
      const lot = cleanStr(r.lotNo).toUpperCase();
      if (!dn || !lot || lot === '-' || lot === '0') continue;
      const denom = (Number(r.billMtr) || 0) > 0.01 ? Number(r.billMtr) : (Number(r.maxRcvdMtr) || 0);
      const amt = Number(r.amt) || 0;
      const wRate = amt > 0.01 && denom > 0.01 ? (amt / denom) : (Number(r.maxRate) || 0);
      if (wRate > 0.001) washLotRateMap.set(`${dn}|${lot}`, wRate);
    }
    const washingMap = buildMap(washingRows, r => Number(r.amt) || 0);
    const dyeingMap = buildMap(dyeingRows, r => Number(r.amt) || 0);
    const inwChkMap = buildMap(inwChkRows, r => Number(r.mtr) || 0);
    const packMap = buildMap(packRows, r => Number(r.mtr) || 0);
    const yarnRetMap = buildMap(yarnRetRows, r => Number(r.amt) || 0);
    const debitMap = buildMap(debitRows, r => Number(r.amt) || 0);
    const othMap = buildMap(othRows, r => ({ amt: Number(r.amt) || 0, fabCostAmt: Number(r.fabCostAmt) || 0 }));
    const vciInwMap = buildMap(vciInwRows, r => Number(r.inwMtr) || 0);
    const salesChgMap = new Map();
    for (const r of [...salesChgRows, ...grySalesChgRows]) {
      const k = cleanStr(r.dn).toUpperCase();
      if (!k) continue;
      salesChgMap.set(k, (salesChgMap.get(k) || 0) + (Number(r.amt) || 0));
    }

    // Build source-design grey fabric rate lookups (Cloth_Purch_Bill lot/design -> PO -> In-house grey cost/m)
    const lotBillRateMap = new Map();
    const designBillAggMap = new Map();
    for (const r of lotBillRows) {
      const dn = cleanStr(r.dn).toUpperCase();
      if (!dn) continue;
      const lot = cleanStr(r.lotNo).toUpperCase();
      const bm = Number(r.billMtr) || 0;
      const amt = Number(r.amt) || 0;
      const rVal = bm > 0.01 && amt > 0 ? (amt / bm) : (Number(r.rate) || 0);
      if (lot && rVal > 0) lotBillRateMap.set(`${dn}|${lot}`, rVal);
      if (!designBillAggMap.has(dn)) designBillAggMap.set(dn, { mtr: 0, amt: 0, maxRate: 0 });
      const agg = designBillAggMap.get(dn);
      agg.mtr += bm;
      agg.amt += amt;
      if ((Number(r.rate) || 0) > agg.maxRate) agg.maxRate = Number(r.rate) || 0;
    }
    const poRateMap = buildMap(poRateRows, r => Number(r.rate) || 0);

    // Also map Order_Mtr by DesignNo for fallback denominator on in-house grey cost
    const orMtrMap = new Map();
    for (const b of baseRows) {
      const dn = cleanStr(b.designNo).toUpperCase();
      if (dn) orMtrMap.set(dn, (Number(b.orderMtr) || 0) + (Number(b.amdMtr) || 0));
    }

    const resolveGreyRate = (fromDesign, lotNo) => {
      const dn = cleanStr(fromDesign).toUpperCase();
      const lot = cleanStr(lotNo).toUpperCase();
      if (lot && lotBillRateMap.has(`${dn}|${lot}`)) {
        return { rate: round2(lotBillRateMap.get(`${dn}|${lot}`)), source: 'Purch' };
      }
      const billAgg = designBillAggMap.get(dn);
      if (billAgg) {
        const br = billAgg.mtr > 0.01 && billAgg.amt > 0 ? (billAgg.amt / billAgg.mtr) : billAgg.maxRate;
        if (br > 0) return { rate: round2(br), source: 'Purch' };
      }
      const poR = poRateMap.get(dn) || 0;
      if (poR > 0) return { rate: round2(poR), source: 'PO' };

      const greyCost = (yarnDelMap.get(dn) || 0) + (dyeingMap.get(dn) || 0) + (sizingMap.get(dn) || 0)
        + (vendorBillMap.get(dn) || 0) + (dlBulkMap.get(dn) || 0) + (clothPurMap.get(dn) || 0) - (yarnRetMap.get(dn) || 0);
      const denom = vciInwMap.get(dn) || orMtrMap.get(dn) || 0;
      if (greyCost > 0.01 && denom > 0.01) {
        return { rate: round2(greyCost / denom), source: 'Avg Cost' };
      }
      return { rate: 0, source: 'No Rate' };
    };

    const trfInByDesign = new Map();
    const trfOutByDesign = new Map();
    for (const t of trfRows) {
      const fromDesign = cleanStr(t.fromDesign);
      const toDesign = cleanStr(t.toDesign);
      const mtr = round2(t.mtr);
      if (!fromDesign || !toDesign || mtr <= 0) continue;
      const { rate, source } = resolveGreyRate(fromDesign, t.lotNo);
      const totalAmt = round2(mtr * rate);
      const item = {
        dcNo: Number(t.dcNo) || 0,
        dcNoFull: cleanStr(t.dcNoFull) || String(t.dcNo),
        trfDate: t.trfDate || '',
        dcType: cleanStr(t.dcType) || 'Transfer',
        processType: cleanStr(t.processType) || '-',
        fromDesign,
        toDesign,
        lotNo: cleanStr(t.lotNo) || '-',
        partyName: cleanStr(t.partyName) || '-',
        pcs: Number(t.pcs) || 0,
        mtr,
        rate,
        rateSource: source,
        totalAmt
      };
      const toKey = toDesign.toUpperCase();
      const fromKey = fromDesign.toUpperCase();
      if (!trfInByDesign.has(toKey)) trfInByDesign.set(toKey, []);
      if (!trfOutByDesign.has(fromKey)) trfOutByDesign.set(fromKey, []);
      trfInByDesign.get(toKey).push(item);
      trfOutByDesign.get(fromKey).push(item);
    }

    // Pre-compute each design's base manufacturing cost (before LOT Transfer) so LOT Transfer
    // splits ALL processes done on the source order (Grey Yarn + Cloth Purchase + Grey Trf In +
    // Dyeing + Sizing + Weaving + Washing/Process + Other - Yarn Return - Debit Note - Grey Trf Out)
    // as ONE combined per-meter rate (actual pre-shrinkage billMtr for washed orders).
    const computeBaseCosts = (key) => {
      const gryYnAmt = yarnDelMap.get(key) || 0;
      const clothPurOnlyAmt = clothPurMap.get(key) || 0;
      const clPurAmt = gryYnAmt + clothPurOnlyAmt;
      const sizingAmt = sizingMap.get(key) || 0;
      const vendorWeaveAmt = vendorBillMap.get(key) || 0;
      const dlBulkAmt = dlBulkMap.get(key) || 0;
      const weavingAmt = vendorWeaveAmt + dlBulkAmt;
      const washingAmt = washingMap.get(key) || 0;
      const dyeingAmt = dyeingMap.get(key) || 0;
      const tInList = trfInByDesign.get(key) || [];
      const tOutList = trfOutByDesign.get(key) || [];
      const trfInMtr = round2(tInList.reduce((s, x) => s + x.mtr, 0));
      const trfInAmt = round2(tInList.reduce((s, x) => s + x.totalAmt, 0));
      const trfOutMtr = round2(tOutList.reduce((s, x) => s + x.mtr, 0));
      const trfOutAmt = round2(tOutList.reduce((s, x) => s + x.totalAmt, 0));

      const othInfo = othMap.get(key) || { amt: 0, fabCostAmt: 0 };
      const rawOthAmt = round2(othInfo.amt);
      const hasValuedTrfIn = trfInMtr > 0.01 && trfInAmt > 0.01;
      const hasClothPurchase = clothPurOnlyAmt > 0.01;
      const hasProduction = gryYnAmt > 0.01 || dyeingAmt > 0.01 || sizingAmt > 0.01 || weavingAmt > 0.01;
      const exclReasons = [];
      if (hasValuedTrfIn) exclReasons.push('Cloth Transfer');
      if (hasClothPurchase) exclReasons.push('Cloth Purchase');
      if (hasProduction) exclReasons.push('Production');
      const excludedOthFabricAmt = exclReasons.length > 0 ? round2(othInfo.fabCostAmt) : 0;
      const excludedOthReason = excludedOthFabricAmt > 0 ? exclReasons.join(' & ') : '';
      const othAmt = round2(rawOthAmt - excludedOthFabricAmt);

      const ynRtnR = round2(yarnRetMap.get(key) || 0);
      const debtR = round2(debitMap.get(key) || 0);
      const grossExpen = round2(clPurAmt + sizingAmt + weavingAmt + washingAmt + dyeingAmt + othAmt);
      const prodOnlyAmt = Math.max(0, round2(
        clPurAmt + trfInAmt + sizingAmt + weavingAmt + dyeingAmt + othAmt - ynRtnR - debtR - trfOutAmt
      ));
      return {
        gryYnAmt, clothPurOnlyAmt, clPurAmt, sizingAmt, vendorWeaveAmt, dlBulkAmt, weavingAmt,
        washingAmt, dyeingAmt, tInList, tOutList, trfInMtr, trfInAmt, trfOutMtr, trfOutAmt,
        rawOthAmt, excludedOthFabricAmt, excludedOthReason, othAmt, ynRtnR, debtR, grossExpen,
        prodOnlyAmt
      };
    };

    // Finished / Process Fabric Cross-Design Transfers (Cloth_Final_Dly Dc_type IN ('LOT Transfer', 'Process Delivery')):
    // Combine ALL source order processes (Prod: Yarn/Dye/Size/Wve/Pur/TrfIn/Oth - Ret/DN/TrfOut)
    // + Washing/Process into ONE fixed rate per meter (using actual pre-shrinkage billMtr).
    // Pass 1 splits direct washed orders; Pass 2 propagates chained orders (A -> B -> C) with
    // no own washing bill; Pass 3 splits unchained no-wash orders using their order/inward meters.
    // Strict conservation: SUM(lotWashInAmt) === SUM(lotWashOutAmt) globally (₹0.00 diff).
    const lotOutRowsByFrom = new Map();
    const lotOutMtrByFrom = new Map();
    for (const t of lotTrfRows) {
      const fromDesign = cleanStr(t.fromDesign);
      const toDesign = cleanStr(t.toDesign);
      const mtr = round2(t.mtr);
      if (!fromDesign || !toDesign || mtr <= 0) continue;
      const fromKey = fromDesign.toUpperCase();
      if (!lotOutRowsByFrom.has(fromKey)) lotOutRowsByFrom.set(fromKey, []);
      lotOutRowsByFrom.get(fromKey).push({
        dcNo: Number(t.dcNo) || 0,
        dcNoFull: cleanStr(t.dcNoFull) || String(t.dcNo),
        trfDate: t.trfDate || '',
        dcType: cleanStr(t.dcType) || 'LOT Transfer',
        processType: cleanStr(t.processType) || '-',
        fromDesign,
        toDesign,
        lotNo: cleanStr(t.lotNo) || '-',
        partyName: cleanStr(t.partyName) || '-',
        pcs: Number(t.pcs) || 0,
        mtr,
        prodRate: 0,
        washRate: 0,
        rate: 0,
        prodAmt: 0,
        washOnlyAmt: 0,
        rateSource: 'No Cost',
        totalAmt: 0
      });
      lotOutMtrByFrom.set(fromKey, round2((lotOutMtrByFrom.get(fromKey) || 0) + mtr));
    }

    const lotTrfInByDesign = new Map();
    const lotTrfOutByDesign = new Map();
    const lotInProdPool = new Map();
    const lotInWashPool = new Map();
    const lotInMtrPool = new Map();
    const propagatedFrom = new Set();

    const applyLotSplitFrom = (fromKey, poolProdAmt, poolWashAmt, prodBaseMtr, washBaseMtr, sourceLabel, allowLotWash = false) => {
      const outList = lotOutRowsByFrom.get(fromKey) || [];
      const totalOutMtr = lotOutMtrByFrom.get(fromKey) || 0;
      const prodDenomMtr = Math.max(prodBaseMtr, totalOutMtr);
      const washDenomMtr = Math.max(washBaseMtr, totalOutMtr);
      const prodRate = poolProdAmt > 0.01 && prodDenomMtr > 0.01 ? (poolProdAmt / prodDenomMtr) : 0;
      const orderWashRate = poolWashAmt > 0.01 && washDenomMtr > 0.01 ? (poolWashAmt / washDenomMtr) : 0;
      let remProd = round2(poolProdAmt);
      let remWash = round2(poolWashAmt);
      for (let i = 0; i < outList.length; i++) {
        const it = outList[i];
        const lotKey = cleanStr(it.lotNo).toUpperCase();
        const exactLotWashRate = (allowLotWash && lotKey && lotKey !== '-' && lotKey !== '0')
          ? (washLotRateMap.get(`${fromKey}|${lotKey}`) || 0)
          : 0;
        const itemWashRate = exactLotWashRate > 0.001 ? exactLotWashRate : orderWashRate;
        const itemTotalRate = prodRate + itemWashRate;
        let pAmt = 0;
        let wAmt = 0;
        if (prodRate > 0) {
          pAmt = round2(it.mtr * prodRate);
          if (pAmt > remProd) pAmt = remProd;
          remProd = round2(Math.max(0, remProd - pAmt));
        }
        if (itemWashRate > 0) {
          wAmt = round2(it.mtr * itemWashRate);
          if (wAmt > remWash) wAmt = remWash;
          remWash = round2(Math.max(0, remWash - wAmt));
        }
        const totAmt = round2(pAmt + wAmt);
        const entry = {
          ...it,
          prodRate: prodRate > 0 ? round2(prodRate) : 0,
          washRate: itemWashRate > 0 ? round2(itemWashRate) : 0,
          rate: itemTotalRate > 0 ? round2(itemTotalRate) : 0,
          prodAmt: pAmt,
          washOnlyAmt: wAmt,
          rateSource: itemTotalRate > 0 ? (exactLotWashRate > 0.001 ? `${sourceLabel} (Lot)` : sourceLabel) : 'No Cost',
          totalAmt: totAmt
        };
        const toKey = it.toDesign.toUpperCase();
        if (!lotTrfInByDesign.has(toKey)) lotTrfInByDesign.set(toKey, []);
        if (!lotTrfOutByDesign.has(fromKey)) lotTrfOutByDesign.set(fromKey, []);
        lotTrfInByDesign.get(toKey).push(entry);
        lotTrfOutByDesign.get(fromKey).push(entry);
        if (pAmt > 0.01) lotInProdPool.set(toKey, round2((lotInProdPool.get(toKey) || 0) + pAmt));
        if (wAmt > 0.01) lotInWashPool.set(toKey, round2((lotInWashPool.get(toKey) || 0) + wAmt));
        lotInMtrPool.set(toKey, round2((lotInMtrPool.get(toKey) || 0) + it.mtr));
      }
      propagatedFrom.add(fromKey);
    };

    // Pass 1: Direct washed orders — split Prod by netGreyInMtr directly (never diluted
    // by a larger washing meter from LOT Transfer In cloth) and match exact lot-wise
    // Washing_Bill rates (PtyDcno === Lotno) before falling back to max single-stage BillMtr.
    for (const fromKey of lotOutRowsByFrom.keys()) {
      const wInfo = washingInfoMap.get(fromKey);
      if (wInfo && wInfo.amt > 0.01) {
        const bc = computeBaseCosts(fromKey);
        const ownWashMtr = wInfo.billMtr > 0.01 ? wInfo.billMtr : (wInfo.maxRcvdMtr > 0.01 ? wInfo.maxRcvdMtr : wInfo.rcvdMtr);
        const netGreyInMtr = Math.max(0, round2((vciInwMap.get(fromKey) || 0) + bc.trfInMtr - bc.trfOutMtr));
        const prodBaseMtr = netGreyInMtr > 0.01 ? netGreyInMtr : ownWashMtr;
        applyLotSplitFrom(fromKey, bc.prodOnlyAmt, round2(wInfo.amt), prodBaseMtr, ownWashMtr, 'All Process', true);
      }
    }

    // Pass 2: Chained pass-through (up to 5 hops) for designs with no own washing bill
    for (let hop = 0; hop < 5; hop++) {
      let progressed = false;
      for (const fromKey of lotOutRowsByFrom.keys()) {
        if (propagatedFrom.has(fromKey)) continue;
        const inProd = lotInProdPool.get(fromKey) || 0;
        const inWash = lotInWashPool.get(fromKey) || 0;
        const inMtr = lotInMtrPool.get(fromKey) || 0;
        if ((inProd + inWash) > 0.01 && inMtr > 0.01) {
          applyLotSplitFrom(fromKey, inProd, inWash, inMtr, inMtr, 'Chain Split');
          progressed = true;
        }
      }
      if (!progressed) break;
    }

    // Pass 3: Unchained no-wash LOT sources — use actual net grey input meters
    // (Vendor/Purchase inward + Grey Transfer In − Grey Transfer Out) so shrinkage/shortage
    // never inflates the per-meter transfer rate (stays on the source order instead).
    for (const fromKey of lotOutRowsByFrom.keys()) {
      if (propagatedFrom.has(fromKey)) continue;
      const bc = computeBaseCosts(fromKey);
      const outMtr = lotOutMtrByFrom.get(fromKey) || 0;
      const netGreyInMtr = Math.max(0, round2((vciInwMap.get(fromKey) || 0) + bc.trfInMtr - bc.trfOutMtr));
      const baseMtr = netGreyInMtr > 0.01
        ? Math.max(netGreyInMtr, outMtr)
        : Math.max(orMtrMap.get(fromKey) || 0, (graMap.get(fromKey)?.mtr || 0) + outMtr, outMtr);
      applyLotSplitFrom(fromKey, bc.prodOnlyAmt, 0, baseMtr, 0, bc.prodOnlyAmt > 0.01 ? 'Prod Only' : 'No Cost');
    }

    const buyersSet = new Set();
    const merchSet = new Set();
    const divSet = new Set();
    const yearSet = new Set();
    const orderTypeSet = new Set();
    const fabricTypeSet = new Set();
    let minDate = '';
    let maxDate = '';

    const rows = baseRows.map(b => {
      const dn = cleanStr(b.designNo);
      const key = dn.toUpperCase();
      const orderMtr = Number(b.orderMtr) || 0;
      const amdMtr = Number(b.amdMtr) || 0;
      const orMtr = orderMtr + amdMtr;
      const isExport = Number(b.stateCode) === 96;
      const nPrice = Number(b.nPrice) || 0;
      const inr = Number(b.inr) || 0;
      const rate = isExport ? (nPrice * inr) : nPrice;
      const ordAmt = isExport ? (orMtr * nPrice * inr) : (orMtr * nPrice);

      const gra = graMap.get(key) || { mtr: 0, taxVal: 0 };
      const desMtr = gra.mtr;
      const desValue = isExport
        ? ((clothSalesMap.get(key) || 0) + (grySalesMap.get(key) || 0))
        : gra.taxVal;

      const {
        gryYnAmt, clothPurOnlyAmt, clPurAmt, sizingAmt, vendorWeaveAmt, dlBulkAmt, weavingAmt,
        washingAmt, dyeingAmt, tInList, tOutList, trfInMtr, trfInAmt, trfOutMtr, trfOutAmt,
        rawOthAmt, excludedOthFabricAmt, excludedOthReason, othAmt, ynRtnR, debtR, grossExpen
      } = computeBaseCosts(key);

      const ltInList = lotTrfInByDesign.get(key) || [];
      const ltOutList = lotTrfOutByDesign.get(key) || [];
      const lotTrfInMtr = round2(ltInList.reduce((s, x) => s + x.mtr, 0));
      const lotWashInAmt = round2(ltInList.reduce((s, x) => s + x.totalAmt, 0));
      const lotInProdAmt = round2(ltInList.reduce((s, x) => s + (x.prodAmt || 0), 0));
      const lotInWashOnlyAmt = round2(ltInList.reduce((s, x) => s + (x.washOnlyAmt || 0), 0));
      const lotTrfOutMtr = round2(ltOutList.reduce((s, x) => s + x.mtr, 0));
      const lotWashOutAmt = round2(ltOutList.reduce((s, x) => s + x.totalAmt, 0));
      const lotOutProdAmt = round2(ltOutList.reduce((s, x) => s + (x.prodAmt || 0), 0));
      const lotOutWashOnlyAmt = round2(ltOutList.reduce((s, x) => s + (x.washOnlyAmt || 0), 0));
      const adjWashingAmt = round2(washingAmt + lotInWashOnlyAmt - lotOutWashOnlyAmt);

      const netExpen = round2(grossExpen - ynRtnR - debtR);
      const salesValue = round2(desValue);
      const profitLoss = round2(salesValue - netExpen);
      const estOrdPnl = round2(ordAmt - netExpen);
      const prsStkMtr = (inwChkMap.get(key) || 0) + (packMap.get(key) || 0);
      const bpDesTot = (Number(b.bpDesMtr) || 0) + (Number(b.bpGryDesMtr) || 0);
      const balMtr = orMtr - bpDesTot;
      const disper = orMtr > 0 ? round2((balMtr / orMtr) * 100) : 0;

      const costPerDesMtr = desMtr > 0.01 ? netExpen / desMtr : 0;
      const salesPerDesMtr = desMtr > 0.01 ? salesValue / desMtr : 0;
      const pnlPerDesMtr = desMtr > 0.01 ? profitLoss / desMtr : 0;
      const costPerOrdMtr = orMtr > 0.01 ? netExpen / orMtr : 0;
      const pnlPerOrdMtr = orMtr > 0.01 ? profitLoss / orMtr : 0;
      const marginPct = salesValue > 0.01 ? (profitLoss / salesValue) * 100 : (netExpen > 0.01 ? -100 : (netExpen < -0.01 ? 100 : 0));

      const salesOtherChgAmt = round2(salesChgMap.get(key) || 0);
      const adjGrossExpen = round2(grossExpen + trfInAmt + lotWashInAmt + salesOtherChgAmt);
      const totalLess = round2(ynRtnR + debtR + trfOutAmt + lotWashOutAmt);
      const adjNetExpen = round2(adjGrossExpen - totalLess);
      const adjProfitLoss = round2(salesValue - adjNetExpen);
      const adjCostPerDesMtr = desMtr > 0.01 ? adjNetExpen / desMtr : 0;
      const adjCostPerOrdMtr = orMtr > 0.01 ? adjNetExpen / orMtr : 0;
      const adjPnlPerDesMtr = desMtr > 0.01 ? adjProfitLoss / desMtr : 0;
      const adjPnlPerOrdMtr = orMtr > 0.01 ? adjProfitLoss / orMtr : 0;
      const adjMarginPct = salesValue > 0.01 ? (adjProfitLoss / salesValue) * 100 : (adjNetExpen > 0.01 ? -100 : (adjNetExpen < -0.01 ? 100 : 0));

      const hasDesp = desMtr > 0.01;
      const hasSales = salesValue > 0.01;
      const classifyStatus = (spendVal, pnlVal) => {
        if (!hasSales && Math.abs(spendVal) <= 0.01) return 'ZERO';
        if (!hasDesp && !hasSales && spendVal > 0.01) return 'PENDING_SALES';
        if (!hasSales && spendVal < -0.01) return 'CREDIT_ONLY';
        if (pnlVal > 0.01) return 'PROFIT';
        if (pnlVal < -0.01) return 'LOSS';
        return 'BREAKEVEN';
      };
      const erpResultStatus = classifyStatus(netExpen, profitLoss);
      const resultStatus = classifyStatus(adjNetExpen, adjProfitLoss);

      const orgSh = cleanStr(b.orgSh) || (key.startsWith('MTM') ? 'MTM' : 'DEPL');
      const yearId = cleanStr(b.yearId) || '-';
      const buyerName = cleanStr(b.buyerName) || '-';
      const merchandiser = cleanStr(b.merchandiser) || '-';
      const orderType = cleanStr(b.orderType) || '-';
      const fabricType = cleanStr(b.fabricType) || '-';
      const orderDate = b.orderDate || '';
      const monthKey = orderDate ? orderDate.slice(0, 7) : '';
      const isInternalBuyer = buyerName.toUpperCase().startsWith('DINESH EXPORTS');
      const NON_BUYER_TYPES = ['SAMPLE', 'EXPORT SAMPLE', 'DESK LOOM', 'MANAGEMENT ORDER', 'OPENING', 'JOB-WORK'];
      const otUpper = orderType.toUpperCase();
      const isNonBuyerType = NON_BUYER_TYPES.includes(otUpper);
      const isBulkOrder = otUpper === 'BULK ORDER' || otUpper === 'EXPORT BULK';
      const orderScope = (isInternalBuyer || isNonBuyerType) ? 'NON_BUYER' : 'REAL_BUYER';

      if (buyerName && buyerName !== '-') buyersSet.add(buyerName);
      if (merchandiser && merchandiser !== '-') merchSet.add(merchandiser);
      if (orgSh) divSet.add(orgSh);
      if (yearId && yearId !== '-') yearSet.add(yearId);
      if (orderType && orderType !== '-') orderTypeSet.add(orderType);
      if (fabricType && fabricType !== '-') fabricTypeSet.add(fabricType);
      if (orderDate) {
        if (!minDate || orderDate < minDate) minDate = orderDate;
        if (!maxDate || orderDate > maxDate) maxDate = orderDate;
      }

      return {
        designNo: dn,
        refNo: Number(b.refno) || 0,
        orderDate,
        monthKey,
        dueDate: b.dueDate || '',
        orgSh,
        yearId,
        orderType,
        fabricType,
        buyerName,
        isInternalBuyer,
        isBulkOrder,
        orderScope,
        merchandiser,
        agentName: cleanStr(b.agentName),
        certified: cleanStr(b.certified),
        quality: cleanStr(b.quality),
        combo: cleanStr(b.combo),
        partyStyle: cleanStr(b.partyStyle),
        uom: cleanStr(b.uom) || 'MTR',
        ostStatus: Number(b.com) === 0 ? 'Running' : 'Completed',
        countryType: isExport ? 'Export' : 'Domestic',
        country: cleanStr(b.country),
        currency: cleanStr(b.currency) || 'INR',
        inr: round2(inr),
        nPrice: round2(nPrice),
        rate: round2(rate),
        orderMtr: round2(orderMtr),
        amdMtr: round2(amdMtr),
        orMtr: round2(orMtr),
        ordAmt: round2(ordAmt),
        desMtr: round2(desMtr),
        salesValue,
        balMtr: round2(balMtr),
        disper,
        prsStkMtr: round2(prsStkMtr),
        gryYnAmt: round2(gryYnAmt),
        clothPurOnlyAmt: round2(clothPurOnlyAmt),
        clPurAmt: round2(clPurAmt),
        sizingAmt: round2(sizingAmt),
        vendorWeaveAmt: round2(vendorWeaveAmt),
        dlBulkAmt: round2(dlBulkAmt),
        weavingAmt: round2(weavingAmt),
        washingAmt: round2(washingAmt),
        dyeingAmt: round2(dyeingAmt),
        othAmt: round2(othAmt),
        rawOthAmt,
        excludedOthFabricAmt,
        excludedOthReason,
        ynRtnAmt: ynRtnR,
        debtAmt: debtR,
        expen: grossExpen,
        netExpen,
        profitLoss,
        estOrdPnl,
        costPerDesMtr: round2(costPerDesMtr),
        salesPerDesMtr: round2(salesPerDesMtr),
        pnlPerDesMtr: round2(pnlPerDesMtr),
        costPerOrdMtr: round2(costPerOrdMtr),
        pnlPerOrdMtr: round2(pnlPerOrdMtr),
        marginPct: round2(marginPct),
        erpResultStatus,
        resultStatus,
        trfInCount: tInList.length,
        trfInMtr,
        trfInAmt,
        trfInRate: trfInMtr > 0.01 ? round2(trfInAmt / trfInMtr) : 0,
        trfInDesigns: Array.from(new Set(tInList.map(x => x.fromDesign))),
        trfOutCount: tOutList.length,
        trfOutMtr,
        trfOutAmt,
        trfOutRate: trfOutMtr > 0.01 ? round2(trfOutAmt / trfOutMtr) : 0,
        trfOutDesigns: Array.from(new Set(tOutList.map(x => x.toDesign))),
        lotTrfInCount: ltInList.length,
        lotTrfInMtr,
        lotWashInAmt,
        lotInProdAmt,
        lotInWashOnlyAmt,
        lotWashInRate: lotTrfInMtr > 0.01 ? round2(lotWashInAmt / lotTrfInMtr) : 0,
        lotInProdRate: lotTrfInMtr > 0.01 ? round2(lotInProdAmt / lotTrfInMtr) : 0,
        lotInWashRate: lotTrfInMtr > 0.01 ? round2(lotInWashOnlyAmt / lotTrfInMtr) : 0,
        lotTrfInDesigns: Array.from(new Set(ltInList.map(x => x.fromDesign))),
        lotTrfOutCount: ltOutList.length,
        lotTrfOutMtr,
        lotWashOutAmt,
        lotOutProdAmt,
        lotOutWashOnlyAmt,
        lotWashOutRate: lotTrfOutMtr > 0.01 ? round2(lotWashOutAmt / lotTrfOutMtr) : 0,
        lotOutProdRate: lotTrfOutMtr > 0.01 ? round2(lotOutProdAmt / lotTrfOutMtr) : 0,
        lotOutWashRate: lotTrfOutMtr > 0.01 ? round2(lotOutWashOnlyAmt / lotTrfOutMtr) : 0,
        lotTrfOutDesigns: Array.from(new Set(ltOutList.map(x => x.toDesign))),
        adjWashingAmt,
        salesOtherChgAmt,
        adjGrossExpen,
        totalLess,
        adjNetExpen,
        adjProfitLoss,
        adjCostPerDesMtr: round2(adjCostPerDesMtr),
        adjCostPerOrdMtr: round2(adjCostPerOrdMtr),
        adjPnlPerDesMtr: round2(adjPnlPerDesMtr),
        adjPnlPerOrdMtr: round2(adjPnlPerOrdMtr),
        adjMarginPct: round2(adjMarginPct)
      };
    });

    return {
      rows,
      trfInByDesign,
      trfOutByDesign,
      lotTrfInByDesign,
      lotTrfOutByDesign,
      sqlTimeMs: Date.now() - t0,
      minDate,
      maxDate,
      options: {
        buyers: Array.from(buyersSet).sort((a, b) => a.localeCompare(b)),
        merchandisers: Array.from(merchSet).sort((a, b) => a.localeCompare(b)),
        divisions: Array.from(divSet).sort((a, b) => a.localeCompare(b)),
        years: Array.from(yearSet).sort((a, b) => b.localeCompare(a)),
        orderTypes: Array.from(orderTypeSet).sort((a, b) => a.localeCompare(b)),
        fabricTypes: Array.from(fabricTypeSet).sort((a, b) => a.localeCompare(b))
      }
    };
  }, forceRefresh);

  return result;
}

function aggregateGroup(rows, keyFn, labelFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r) || 'Unassigned';
    if (!m.has(k)) {
      m.set(k, {
        key: k,
        label: labelFn ? labelFn(r) : k,
        orders: 0,
        profitOrders: 0,
        lossOrders: 0,
        breakevenOrders: 0,
        pendingOrders: 0,
        creditOrders: 0,
        zeroOrders: 0,
        orMtr: 0,
        desMtr: 0,
        ordAmt: 0,
        salesValue: 0,
        netExpen: 0,
        expen: 0,
        totalLess: 0,
        profitLoss: 0,
        gryYnAmt: 0,
        clothPurOnlyAmt: 0,
        trfInAmt: 0,
        trfOutAmt: 0,
        lotWashInAmt: 0,
        lotWashOutAmt: 0,
        salesOtherChgAmt: 0,
        dyeingAmt: 0,
        sizingAmt: 0,
        weavingAmt: 0,
        washingAmt: 0,
        othAmt: 0,
        ynRtnAmt: 0,
        debtAmt: 0,
        realizedSales: 0,
        realizedExpen: 0,
        realizedPnl: 0
      });
    }
    const g = m.get(k);
    g.orders += 1;
    if (r.resultStatus === 'PROFIT') g.profitOrders += 1;
    else if (r.resultStatus === 'LOSS') g.lossOrders += 1;
    else if (r.resultStatus === 'BREAKEVEN') g.breakevenOrders += 1;
    else if (r.resultStatus === 'PENDING_SALES') g.pendingOrders += 1;
    else if (r.resultStatus === 'CREDIT_ONLY') g.creditOrders += 1;
    else if (r.resultStatus === 'ZERO') g.zeroOrders += 1;
    g.orMtr += r.orMtr;
    g.desMtr += r.desMtr;
    g.ordAmt += r.ordAmt;
    g.salesValue += r.salesValue;
    g.netExpen += r.adjNetExpen;
    g.expen += r.adjGrossExpen;
    g.totalLess += r.totalLess;
    g.profitLoss += r.adjProfitLoss;
    g.gryYnAmt += r.gryYnAmt;
    g.clothPurOnlyAmt += r.clothPurOnlyAmt;
    g.trfInAmt += r.trfInAmt;
    g.trfOutAmt += r.trfOutAmt;
    g.lotWashInAmt += r.lotWashInAmt;
    g.lotWashOutAmt += r.lotWashOutAmt;
    g.salesOtherChgAmt += r.salesOtherChgAmt;
    g.dyeingAmt += r.dyeingAmt;
    g.sizingAmt += r.sizingAmt;
    g.weavingAmt += r.weavingAmt;
    g.washingAmt += r.washingAmt;
    g.othAmt += r.othAmt;
    g.ynRtnAmt += r.ynRtnAmt;
    g.debtAmt += r.debtAmt;
    if (r.desMtr > 0.01) {
      g.realizedSales += r.salesValue;
      g.realizedExpen += r.adjNetExpen;
      g.realizedPnl += r.adjProfitLoss;
    }
  }
  return Array.from(m.values()).map(g => {
    const salesValue = round2(g.salesValue);
    const netExpen = round2(g.netExpen);
    const profitLoss = round2(salesValue - netExpen);
    const realizedSales = round2(g.realizedSales);
    const realizedExpen = round2(g.realizedExpen);
    const realizedPnl = round2(realizedSales - realizedExpen);
    return {
      ...g,
      orMtr: round2(g.orMtr),
      desMtr: round2(g.desMtr),
      ordAmt: round2(g.ordAmt),
      salesValue,
      netExpen,
      expen: round2(g.expen),
      totalLess: round2(g.totalLess),
      profitLoss,
      gryYnAmt: round2(g.gryYnAmt),
      clothPurOnlyAmt: round2(g.clothPurOnlyAmt),
      trfInAmt: round2(g.trfInAmt),
      trfOutAmt: round2(g.trfOutAmt),
      lotWashInAmt: round2(g.lotWashInAmt),
      lotWashOutAmt: round2(g.lotWashOutAmt),
      salesOtherChgAmt: round2(g.salesOtherChgAmt),
      dyeingAmt: round2(g.dyeingAmt),
      sizingAmt: round2(g.sizingAmt),
      weavingAmt: round2(g.weavingAmt),
      washingAmt: round2(g.washingAmt),
      othAmt: round2(g.othAmt),
      ynRtnAmt: round2(g.ynRtnAmt),
      debtAmt: round2(g.debtAmt),
      realizedSales,
      realizedExpen,
      realizedPnl,
      costPerDesMtr: g.desMtr > 0.01 ? round2(netExpen / g.desMtr) : 0,
      costPerOrdMtr: g.orMtr > 0.01 ? round2(netExpen / g.orMtr) : 0,
      salesPerDesMtr: g.desMtr > 0.01 ? round2(salesValue / g.desMtr) : 0,
      pnlPerDesMtr: g.desMtr > 0.01 ? round2(profitLoss / g.desMtr) : 0,
      marginPct: salesValue > 0.01 ? round2((profitLoss / salesValue) * 100) : 0,
      realizedMarginPct: realizedSales > 0.01 ? round2((realizedPnl / realizedSales) * 100) : 0
    };
  });
}

async function getOcrPnlReport(params = {}) {
  const t0 = Date.now();
  const forceRefresh = Boolean(params.forceRefresh);
  const { data: ds } = await loadOcrDataset(forceRefresh);

  const viewMode = ['orders', 'buyer', 'merch', 'monthly'].includes(params.viewMode) ? params.viewMode : 'orders';
  const orderScope = ['ALL', 'REAL_BUYER', 'BULK_ONLY', 'NON_BUYER'].includes(cleanStr(params.orderScope || 'ALL').toUpperCase())
    ? cleanStr(params.orderScope || 'ALL').toUpperCase()
    : 'ALL';
  const resultFilter = cleanStr(params.resultFilter || 'ALL').toUpperCase();
  const ostStatus = cleanStr(params.ostStatus || 'ALL');
  const division = cleanStr(params.division || 'ALL');
  const buyer = cleanStr(params.buyer || 'ALL');
  const merchandiser = cleanStr(params.merchandiser || 'ALL');
  const countryType = cleanStr(params.countryType || 'ALL');
  const orderType = cleanStr(params.orderType || 'ALL');
  const fabricType = cleanStr(params.fabricType || 'ALL');
  const yearId = cleanStr(params.yearId || 'ALL');
  const fromDate = toIsoDate(params.fromDate);
  const toDate = toIsoDate(params.toDate);
  const minSpend = Number(params.minSpend) || 0;
  const search = cleanStr(params.search).toLowerCase();
  const sortBy = cleanStr(params.sortBy || 'loss_asc');
  const limitRaw = params.limit;
  const page = Math.max(1, parseInt(params.page, 10) || 1);
  const limit = limitRaw === 'all' ? 20000 : Math.min(Math.max(1, parseInt(limitRaw, 10) || 100), 500);

  // Filter everything EXCEPT orderScope & resultFilter first so scope counts remain accurate!
  const tokens = search ? search.split(/[\s,;]+/).filter(Boolean).slice(0, 12) : [];
  const preScope = ds.rows.filter(r => {
    if (ostStatus !== 'ALL' && r.ostStatus.toUpperCase() !== ostStatus.toUpperCase()) return false;
    if (division !== 'ALL' && r.orgSh.toUpperCase() !== division.toUpperCase()) return false;
    if (buyer !== 'ALL' && r.buyerName !== buyer) return false;
    if (merchandiser !== 'ALL' && r.merchandiser !== merchandiser) return false;
    if (countryType !== 'ALL' && r.countryType.toUpperCase() !== countryType.toUpperCase()) return false;
    if (orderType !== 'ALL' && r.orderType !== orderType) return false;
    if (fabricType !== 'ALL' && r.fabricType !== fabricType) return false;
    if (yearId !== 'ALL' && r.yearId !== yearId) return false;
    if (fromDate && (!r.orderDate || r.orderDate < fromDate)) return false;
    if (toDate && (!r.orderDate || r.orderDate > toDate)) return false;
    if (minSpend > 0 && r.adjNetExpen < minSpend) return false;
    if (tokens.length > 0) {
      const hay = `${r.designNo} ${r.refNo} ${r.buyerName} ${r.merchandiser}`.toLowerCase();
      if (!tokens.some(tok => hay.includes(tok))) return false;
    }
    return true;
  });

  const scopeCounts = { ALL: preScope.length, REAL_BUYER: 0, BULK_ONLY: 0, NON_BUYER: 0 };
  for (const r of preScope) {
    if (r.orderScope === 'REAL_BUYER') scopeCounts.REAL_BUYER += 1;
    else scopeCounts.NON_BUYER += 1;
    if (r.isBulkOrder && !r.isInternalBuyer) scopeCounts.BULK_ONLY += 1;
  }

  const preResult = preScope.filter(r => {
    if (orderScope === 'REAL_BUYER') return r.orderScope === 'REAL_BUYER';
    if (orderScope === 'BULK_ONLY') return r.isBulkOrder && !r.isInternalBuyer;
    if (orderScope === 'NON_BUYER') return r.orderScope === 'NON_BUYER';
    return true;
  });

  const pillCounts = {
    ALL: preResult.length,
    PROFIT: 0,
    LOSS_REALIZED: 0,
    BREAKEVEN: 0,
    LOSS_ALL: 0,
    PENDING_SALES: 0,
    CREDIT_ONLY: 0,
    HIGH_MARGIN: 0,
    HEAVY_LOSS: 0,
    DISPATCHED: 0,
    TRF_IN: 0,
    TRF_OUT: 0,
    LOT_WASH: 0,
    HAS_TRF: 0,
    ZERO: 0
  };
  for (const r of preResult) {
    if (r.resultStatus === 'PROFIT') pillCounts.PROFIT += 1;
    if (r.resultStatus === 'LOSS') pillCounts.LOSS_REALIZED += 1;
    if (r.resultStatus === 'BREAKEVEN') pillCounts.BREAKEVEN += 1;
    if (r.adjProfitLoss < -0.01) pillCounts.LOSS_ALL += 1;
    if (r.resultStatus === 'PENDING_SALES') pillCounts.PENDING_SALES += 1;
    if (r.resultStatus === 'CREDIT_ONLY') pillCounts.CREDIT_ONLY += 1;
    if (r.desMtr > 0.01 && r.adjMarginPct >= 20) pillCounts.HIGH_MARGIN += 1;
    if (r.desMtr > 0.01 && r.adjMarginPct <= -10) pillCounts.HEAVY_LOSS += 1;
    if (r.desMtr > 0.01) pillCounts.DISPATCHED += 1;
    if (r.trfInMtr > 0.01) pillCounts.TRF_IN += 1;
    if (r.trfOutMtr > 0.01) pillCounts.TRF_OUT += 1;
    if (r.lotTrfInMtr > 0.01 || r.lotTrfOutMtr > 0.01) pillCounts.LOT_WASH += 1;
    if (r.trfInMtr > 0.01 || r.trfOutMtr > 0.01) pillCounts.HAS_TRF += 1;
    if (r.resultStatus === 'ZERO') pillCounts.ZERO += 1;
  }

  const matched = preResult.filter(r => {
    switch (resultFilter) {
      case 'PROFIT': return r.resultStatus === 'PROFIT';
      case 'LOSS_REALIZED': return r.resultStatus === 'LOSS';
      case 'BREAKEVEN': return r.resultStatus === 'BREAKEVEN';
      case 'LOSS_ALL': return r.adjProfitLoss < -0.01;
      case 'PENDING_SALES': return r.resultStatus === 'PENDING_SALES';
      case 'CREDIT_ONLY': return r.resultStatus === 'CREDIT_ONLY';
      case 'HIGH_MARGIN': return r.desMtr > 0.01 && r.adjMarginPct >= 20;
      case 'HEAVY_LOSS': return r.desMtr > 0.01 && r.adjMarginPct <= -10;
      case 'DISPATCHED': return r.desMtr > 0.01;
      case 'TRF_IN': return r.trfInMtr > 0.01;
      case 'TRF_OUT': return r.trfOutMtr > 0.01;
      case 'LOT_WASH': return r.lotTrfInMtr > 0.01 || r.lotTrfOutMtr > 0.01;
      case 'HAS_TRF': return r.trfInMtr > 0.01 || r.trfOutMtr > 0.01;
      case 'ACTIVE': return r.resultStatus !== 'ZERO';
      case 'ZERO': return r.resultStatus === 'ZERO';
      default: return true;
    }
  });

  // KPIs & Expense Breakdown across matched orders (single source of truth: r.resultStatus & adjusted values)
  const kpis = {
    totalOrders: matched.length,
    dispatchedOrders: 0,
    profitOrders: 0,
    lossOrders: 0,
    breakevenOrders: 0,
    pendingSalesOrders: 0,
    creditOnlyOrders: 0,
    zeroOrders: 0,
    totalProfitAmt: 0,
    totalLossRealizedAmt: 0,
    totalPendingSpendAmt: 0,
    totalCreditOnlyAmt: 0,
    totalCreditOnlyPnlAmt: 0,
    orMtr: 0,
    desMtr: 0,
    ordAmt: 0,
    salesValue: 0,
    expen: 0,
    totalLess: 0,
    netExpen: 0,
    profitLoss: 0,
    realizedSales: 0,
    realizedExpen: 0,
    realizedPnl: 0,
    gryYnAmt: 0,
    clothPurOnlyAmt: 0,
    trfInAmt: 0,
    trfOutAmt: 0,
    lotWashInAmt: 0,
    lotWashOutAmt: 0,
    salesOtherChgAmt: 0,
    clPurAmt: 0,
    sizingAmt: 0,
    weavingAmt: 0,
    washingAmt: 0,
    dyeingAmt: 0,
    othAmt: 0,
    ynRtnAmt: 0,
    debtAmt: 0,
    erpNetExpen: 0,
    erpProfitLoss: 0
  };
  for (const r of matched) {
    if (r.desMtr > 0.01) {
      kpis.dispatchedOrders += 1;
      kpis.realizedSales += r.salesValue;
      kpis.realizedExpen += r.adjNetExpen;
      kpis.realizedPnl += r.adjProfitLoss;
    }
    if (r.resultStatus === 'PROFIT') { kpis.profitOrders += 1; kpis.totalProfitAmt += r.adjProfitLoss; }
    else if (r.resultStatus === 'LOSS') { kpis.lossOrders += 1; kpis.totalLossRealizedAmt += r.adjProfitLoss; }
    else if (r.resultStatus === 'BREAKEVEN') { kpis.breakevenOrders += 1; }
    else if (r.resultStatus === 'PENDING_SALES') { kpis.pendingSalesOrders += 1; kpis.totalPendingSpendAmt += r.adjNetExpen; }
    else if (r.resultStatus === 'CREDIT_ONLY') { kpis.creditOnlyOrders += 1; kpis.totalCreditOnlyAmt += r.adjNetExpen; kpis.totalCreditOnlyPnlAmt += r.adjProfitLoss; }
    else if (r.resultStatus === 'ZERO') kpis.zeroOrders += 1;

    kpis.orMtr += r.orMtr;
    kpis.desMtr += r.desMtr;
    kpis.ordAmt += r.ordAmt;
    kpis.salesValue += r.salesValue;
    kpis.expen += r.adjGrossExpen;
    kpis.totalLess += r.totalLess;
    kpis.netExpen += r.adjNetExpen;
    kpis.profitLoss += r.adjProfitLoss;
    kpis.erpNetExpen += r.netExpen;
    kpis.erpProfitLoss += r.profitLoss;
    kpis.gryYnAmt += r.gryYnAmt;
    kpis.clothPurOnlyAmt += r.clothPurOnlyAmt;
    kpis.trfInAmt += r.trfInAmt;
    kpis.trfOutAmt += r.trfOutAmt;
    kpis.lotWashInAmt += r.lotWashInAmt;
    kpis.lotWashOutAmt += r.lotWashOutAmt;
    kpis.salesOtherChgAmt += r.salesOtherChgAmt;
    kpis.clPurAmt += r.clPurAmt;
    kpis.sizingAmt += r.sizingAmt;
    kpis.weavingAmt += r.weavingAmt;
    kpis.washingAmt += r.washingAmt;
    kpis.dyeingAmt += r.dyeingAmt;
    kpis.othAmt += r.othAmt;
    kpis.ynRtnAmt += r.ynRtnAmt;
    kpis.debtAmt += r.debtAmt;
  }

  for (const k of Object.keys(kpis)) {
    if (typeof kpis[k] === 'number' && !k.endsWith('Orders')) kpis[k] = round2(kpis[k]);
  }
  kpis.marginPct = kpis.salesValue > 0.01 ? round2((kpis.profitLoss / kpis.salesValue) * 100) : 0;
  kpis.realizedMarginPct = kpis.realizedSales > 0.01 ? round2((kpis.realizedPnl / kpis.realizedSales) * 100) : 0;
  kpis.avgCostPerDesMtr = kpis.desMtr > 0.01 ? round2(kpis.netExpen / kpis.desMtr) : 0;
  kpis.avgSalesPerDesMtr = kpis.desMtr > 0.01 ? round2(kpis.salesValue / kpis.desMtr) : 0;
  kpis.avgPnlPerDesMtr = kpis.desMtr > 0.01 ? round2(kpis.profitLoss / kpis.desMtr) : 0;
  kpis.avgCostPerOrdMtr = kpis.orMtr > 0.01 ? round2(kpis.netExpen / kpis.orMtr) : 0;
  kpis.avgRealizedCostPerDesMtr = kpis.desMtr > 0.01 ? round2(kpis.realizedExpen / kpis.desMtr) : 0;
  kpis.avgRealizedPnlPerDesMtr = kpis.desMtr > 0.01 ? round2(kpis.realizedPnl / kpis.desMtr) : 0;

  const expenseBreakdown = [
    { key: 'gryYnAmt', label: 'Grey Yarn', color: '#0891b2', amt: kpis.gryYnAmt },
    { key: 'clothPurOnlyAmt', label: 'Cloth Purchase', color: '#6366f1', amt: kpis.clothPurOnlyAmt },
    { key: 'trfInAmt', label: 'Cloth Transfer', color: '#a21caf', amt: kpis.trfInAmt },
    { key: 'dyeingAmt', label: 'Dyeing', color: '#c026d3', amt: kpis.dyeingAmt },
    { key: 'sizingAmt', label: 'Warping / Sizing', color: '#d97706', amt: kpis.sizingAmt },
    { key: 'weavingAmt', label: 'Weaving', color: '#059669', amt: kpis.weavingAmt },
    { key: 'washingAmt', label: 'Washing / Process', color: '#ea580c', amt: kpis.washingAmt },
    { key: 'lotWashInAmt', label: 'LOT Transfer (Fin)', color: '#0d9488', amt: kpis.lotWashInAmt },
    { key: 'salesOtherChgAmt', label: 'Sales Charges', color: '#0284c7', amt: kpis.salesOtherChgAmt },
    { key: 'othAmt', label: 'Other Expenses', color: '#64748b', amt: kpis.othAmt }
  ].map(e => ({
    ...e,
    pct: kpis.expen > 0.01 ? round2((e.amt / kpis.expen) * 100) : 0,
    perDesMtr: kpis.desMtr > 0.01 ? round2(e.amt / kpis.desMtr) : 0,
    perOrdMtr: kpis.orMtr > 0.01 ? round2(e.amt / kpis.orMtr) : 0
  }));

  const topBuyers = aggregateGroup(matched, r => r.buyerName)
    .filter(g => g.key !== '-')
    .sort((a, b) => Math.abs(b.salesValue + b.netExpen) - Math.abs(a.salesValue + a.netExpen))
    .slice(0, 12);
  const topMerch = aggregateGroup(matched, r => r.merchandiser)
    .filter(g => g.key !== '-')
    .sort((a, b) => Math.abs(b.salesValue + b.netExpen) - Math.abs(a.salesValue + a.netExpen))
    .slice(0, 12);
  const byDivision = aggregateGroup(matched, r => r.orgSh)
    .sort((a, b) => b.salesValue - a.salesValue);
  const byMonth = aggregateGroup(matched.filter(r => r.monthKey), r => r.monthKey)
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(-18);

  let rowsOut = [];
  let totalMatched = 0;

  if (viewMode === 'buyer') {
    const grp = aggregateGroup(matched, r => r.buyerName);
    grp.sort((a, b) => (sortBy === 'profit_desc' ? b.profitLoss - a.profitLoss : sortBy === 'loss_asc' ? a.profitLoss - b.profitLoss : sortBy === 'spend_desc' ? b.netExpen - a.netExpen : b.salesValue - a.salesValue));
    totalMatched = grp.length;
    rowsOut = grp;
  } else if (viewMode === 'merch') {
    const grp = aggregateGroup(matched, r => r.merchandiser);
    grp.sort((a, b) => (sortBy === 'profit_desc' ? b.profitLoss - a.profitLoss : sortBy === 'loss_asc' ? a.profitLoss - b.profitLoss : sortBy === 'spend_desc' ? b.netExpen - a.netExpen : b.salesValue - a.salesValue));
    totalMatched = grp.length;
    rowsOut = grp;
  } else if (viewMode === 'monthly') {
    const grp = aggregateGroup(matched.filter(r => r.monthKey), r => r.monthKey);
    grp.sort((a, b) => b.key.localeCompare(a.key));
    totalMatched = grp.length;
    rowsOut = grp;
  } else {
    const sorted = [...matched];
    switch (sortBy) {
      case 'profit_desc': sorted.sort((a, b) => b.adjProfitLoss - a.adjProfitLoss); break;
      case 'spend_desc': sorted.sort((a, b) => b.adjNetExpen - a.adjNetExpen); break;
      case 'sales_desc': sorted.sort((a, b) => b.salesValue - a.salesValue); break;
      case 'cost_mtr_desc': sorted.sort((a, b) => (b.adjCostPerDesMtr || b.adjCostPerOrdMtr) - (a.adjCostPerDesMtr || a.adjCostPerOrdMtr)); break;
      case 'margin_desc': sorted.sort((a, b) => (b.desMtr > 0 ? b.adjMarginPct : -9999) - (a.desMtr > 0 ? a.adjMarginPct : -9999)); break;
      case 'margin_asc': sorted.sort((a, b) => (a.desMtr > 0 ? a.adjMarginPct : 9999) - (b.desMtr > 0 ? b.adjMarginPct : 9999)); break;
      case 'date_desc': sorted.sort((a, b) => (b.orderDate || '').localeCompare(a.orderDate || '') || b.refNo - a.refNo); break;
      case 'design_asc': sorted.sort((a, b) => a.designNo.localeCompare(b.designNo)); break;
      case 'loss_asc':
      default:
        sorted.sort((a, b) => a.adjProfitLoss - b.adjProfitLoss);
        break;
    }
    totalMatched = sorted.length;
    rowsOut = sorted;
  }

  const totalPages = Math.max(1, Math.ceil(totalMatched / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;

  return {
    sourceView: 'Dinesh_Weaving_ERP.dbo.BuyOrd_AllExpAmtAbs (BuyerOrder_AllExpAbs.rpt)',
    detailView: 'Dinesh_Weaving_ERP.dbo.BuyOrd_AllExpDetails',
    mode: 'STRICT_READ_ONLY',
    viewMode,
    queryTimeMs: Date.now() - t0,
    datasetSqlMs: ds.sqlTimeMs,
    minDate: ds.minDate,
    maxDate: ds.maxDate,
    totalDatasetRows: ds.rows.length,
    totalMatched,
    page: safePage,
    limit,
    totalPages,
    orderScope,
    scopeCounts,
    pillCounts,
    kpis,
    expenseBreakdown,
    charts: {
      buyers: topBuyers,
      merch: topMerch,
      divisions: byDivision,
      monthly: byMonth
    },
    filterOptions: ds.options,
    rows: rowsOut.slice(start, start + limit)
  };
}

async function getOcrOrderDetail(designNo, forceRefresh = false) {
  const dn = cleanStr(designNo);
  if (!dn) return null;
  const t0 = Date.now();
  const [{ data: ds }, ledgerRows, othDetailRows] = await Promise.all([
    loadOcrDataset(false),
    fetchWithDedupe(`ocrPnl:dtl:${dn.toUpperCase()}`, DATASET_FRESH_MS, DATASET_STALE_MS, () =>
      executeReadOnlyQuery(`
        SELECT
          Stype,
          Sid,
          LTRIM(RTRIM(ISNULL(year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(Org_sh, ''))) AS orgSh,
          refno AS refNo,
          CONVERT(varchar(10), refdt, 120) AS docDate,
          CONVERT(varchar(10), comp_dt, 120) AS billDate,
          LTRIM(RTRIM(ISNULL(pnam, ''))) AS partyName,
          LTRIM(RTRIM(ISNULL(Merchandiser, ''))) AS docNo,
          LTRIM(RTRIM(ISNULL(anam, ''))) AS info,
          LTRIM(RTRIM(ISNULL(Print_name, ''))) AS itemDesc,
          ISNULL(Order_Mtr, 0) AS qty1,
          ISNULL(TotMtr, 0) AS qty,
          ISNULL(Rate, 0) AS rate,
          ISNULL(OrdAmt, 0) AS amt
        FROM Dinesh_Weaving_ERP.dbo.BuyOrd_AllExpDetails
        WHERE Designno = @dn
        ORDER BY Sid ASC, refdt DESC, refno DESC
      `, { dn }),
    forceRefresh),
    fetchWithDedupe(`ocrPnl:oth:${dn.toUpperCase()}`, DATASET_FRESH_MS, DATASET_STALE_MS, () =>
      executeReadOnlyQuery(`
        SELECT
          Refno AS refNo,
          GdSNo AS gdSno,
          CONVERT(varchar(10), Refdt, 120) AS docDate,
          LTRIM(RTRIM(ISNULL(Exp_Head, ''))) AS expHead,
          LTRIM(RTRIM(ISNULL(Exp_Type, ''))) AS expType,
          LTRIM(RTRIM(ISNULL(Remarks, ''))) AS remarks,
          LTRIM(RTRIM(ISNULL(UserName, ''))) AS userName,
          ISNULL(Amt, 0) AS amt
        FROM Dinesh_Weaving_ERP.dbo.OtherGeneral_IBPOExpenses
        WHERE DesignNo = @dn
      `, { dn }),
    forceRefresh)
  ]);

  // Retrieve Sales Invoice Other Charges for this Designno (matches loadOcrDataset 1-to-1; displays GRA # & Year)
  let salesOtherCharges = [];
  if (dn) {
    const chgRes = await fetchWithDedupe(`ocrPnl:schg_v3:${dn.toUpperCase()}`, DATASET_FRESH_MS, DATASET_STALE_MS, async () => {
      const buildSalesChgQuery = (tbl) => `
        SELECT DISTINCT
          s.GRANo AS graNo,
          LTRIM(RTRIM(ISNULL(s.Year_id, ''))) AS yearId,
          LTRIM(RTRIM(ISNULL(s.Org_sh, ''))) AS orgSh,
          s.INVNo AS invNo,
          LTRIM(RTRIM(ISNULL(s.invid, ''))) AS invId,
          CONVERT(varchar(10), s.INVDt, 120) AS docDate,
          LTRIM(RTRIM(ISNULL(s.Party_Name, ''))) AS partyName,
          ISNULL(s.Insur_Chr, 0) AS insurChr,
          ISNULL(s.Packing_Chr, 0) AS packingChr,
          ISNULL(s.Tranch_Chr, 0) AS tranchChr,
          ISNULL(s.Courier_Chr, 0) AS courierChr,
          ISNULL(s.Others, 0) AS othersAmt,
          LTRIM(RTRIM(ISNULL(s.other1, ''))) AS other1, ISNULL(s.other1_amt, 0) AS other1Amt,
          LTRIM(RTRIM(ISNULL(s.other2, ''))) AS other2, ISNULL(s.other2_amt, 0) AS other2Amt,
          LTRIM(RTRIM(ISNULL(s.other3, ''))) AS other3, ISNULL(s.other3_amt, 0) AS other3Amt,
          LTRIM(RTRIM(ISNULL(s.other4, ''))) AS other4, ISNULL(s.other4_amt, 0) AS other4Amt,
          LTRIM(RTRIM(ISNULL(s.other5, ''))) AS other5, ISNULL(s.other5_amt, 0) AS other5Amt,
          LTRIM(RTRIM(ISNULL(s.other6, ''))) AS other6, ISNULL(s.other6_amt, 0) AS other6Amt
        FROM Dinesh_Weaving_ERP.dbo.${tbl} s
        WHERE ISNULL(s.cancel, 0) = 0
          AND s.Designno = @dn
      `;
      const [finSales, grySales] = await Promise.all([
        executeReadOnlyQuery(buildSalesChgQuery('Cloth_Sales'), { dn }),
        executeReadOnlyQuery(buildSalesChgQuery('Gry_Cloth_Sales'), { dn })
      ]);
      const items = [];
      const seen = new Set();
      const pushChg = (r, srcLabel, label, amt) => {
        const a = Number(amt) || 0;
        if (Math.abs(a) < 0.01) return;
        const cleanLbl = cleanStr(label).replace(/^-$/, '').trim() || srcLabel;
        const invStr = `${cleanStr(r.invId)}${r.invNo ?? ''}`;
        const key = `${r.yearId}|${r.orgSh}|${r.graNo}|${invStr}|${cleanLbl}|${round2(a)}`;
        if (seen.has(key)) return;
        seen.add(key);
        items.push({
          stype: 'Sales Other Charges',
          sid: 8.5,
          docDate: r.docDate || '',
          billDate: r.docDate || '',
          refNo: Number(r.graNo) || 0,
          docNo: invStr || `GRA-${r.graNo}`,
          partyName: cleanStr(r.partyName),
          info: `${cleanLbl} • GRA ${r.graNo} (${r.yearId})`,
          itemDesc: `${cleanLbl} • GRA ${r.graNo}`,
          qty1: 1,
          qty: 1,
          rate: round2(a),
          amt: round2(a),
          linkDesign: ''
        });
      };
      for (const r of [...finSales, ...grySales]) {
        pushChg(r, 'Insurance', 'Insurance', r.insurChr);
        pushChg(r, 'Packing', 'Packing Charges', r.packingChr);
        pushChg(r, 'Transport', 'Transport Charges', r.tranchChr);
        pushChg(r, 'Courier', 'Courier Charges', r.courierChr);
        pushChg(r, 'Others', 'Other Charges', r.othersAmt);
        for (let k = 1; k <= 6; k++) {
          pushChg(r, `Other ${k}`, r[`other${k}`], r[`other${k}Amt`]);
        }
      }
      return items;
    }, forceRefresh);
    salesOtherCharges = chgRes.data || [];
  }

  // Index OtherGeneral_IBPOExpenses by Refno + Amt for exact Exp_Head & Remarks description
  const othByRefAmt = new Map();
  const othByRef = new Map();
  for (const o of othDetailRows.data || []) {
    const ref = Number(o.refNo) || 0;
    const expHeadClean = cleanStr(o.expHead).replace(/^-$/, '').trim();
    const parts = [
      expHeadClean,
      cleanStr(o.remarks).replace(/^-$/, '').trim()
    ].filter(Boolean);
    const expType = cleanStr(o.expType).replace(/^-$/, '').trim();
    if (expType) parts.splice(1, 0, expType);
    const desc = parts.join(' • ');
    const isFabCost = expHeadClean.toUpperCase() === 'FABRIC COST';
    const rec = { desc, userName: cleanStr(o.userName), expHead: expHeadClean, remarks: cleanStr(o.remarks), isFabCost };
    const kRefAmt = `${ref}|${round2(o.amt)}`;
    if (!othByRefAmt.has(kRefAmt) || (!isFabCost && othByRefAmt.get(kRefAmt).isFabCost)) {
      othByRefAmt.set(kRefAmt, rec);
    }
    if (!othByRef.has(ref) || (!isFabCost && othByRef.get(ref).isFabCost)) {
      othByRef.set(ref, rec);
    }
  }

  const summaryRaw = ds.rows.find(r => r.designNo.toUpperCase() === dn.toUpperCase()) || null;
  if (!summaryRaw && ledgerRows.data.length === 0) return null;

  // Keep summary salesOtherChgAmt & totals synced to exact salesOtherCharges rows using identical rounding & status rules
  const exactSalesOtherChgAmt = round2(salesOtherCharges.reduce((s, c) => s + (Number(c.amt) || 0), 0));
  const summary = summaryRaw ? (() => {
    const adjGross = round2(summaryRaw.expen + summaryRaw.trfInAmt + (summaryRaw.lotWashInAmt || 0) + exactSalesOtherChgAmt);
    const totalLess = round2(summaryRaw.ynRtnAmt + summaryRaw.debtAmt + summaryRaw.trfOutAmt + (summaryRaw.lotWashOutAmt || 0));
    const adjNet = round2(adjGross - totalLess);
    const adjPnl = round2(summaryRaw.salesValue - adjNet);
    const hasDesp = summaryRaw.desMtr > 0.01;
    const hasSales = summaryRaw.salesValue > 0.01;
    const resultStatus = (!hasSales && Math.abs(adjNet) <= 0.01)
      ? 'ZERO'
      : (!hasDesp && !hasSales && adjNet > 0.01)
        ? 'PENDING_SALES'
        : (!hasSales && adjNet < -0.01)
          ? 'CREDIT_ONLY'
          : (adjPnl > 0.01 ? 'PROFIT' : (adjPnl < -0.01 ? 'LOSS' : 'BREAKEVEN'));
    return {
      ...summaryRaw,
      salesOtherChgAmt: exactSalesOtherChgAmt,
      adjGrossExpen: adjGross,
      totalLess,
      adjNetExpen: adjNet,
      adjProfitLoss: adjPnl,
      adjCostPerDesMtr: summaryRaw.desMtr > 0.01 ? round2(adjNet / summaryRaw.desMtr) : 0,
      adjCostPerOrdMtr: summaryRaw.orMtr > 0.01 ? round2(adjNet / summaryRaw.orMtr) : 0,
      adjPnlPerDesMtr: summaryRaw.desMtr > 0.01 ? round2(adjPnl / summaryRaw.desMtr) : 0,
      adjPnlPerOrdMtr: summaryRaw.orMtr > 0.01 ? round2(adjPnl / summaryRaw.orMtr) : 0,
      adjMarginPct: summaryRaw.salesValue > 0.01 ? round2((adjPnl / summaryRaw.salesValue) * 100) : (adjNet > 0.01 ? -100 : (adjNet < -0.01 ? 100 : 0)),
      resultStatus
    };
  })() : null;

  const byTypeMap = new Map();
  for (const row of ledgerRows.data) {
    const t = cleanStr(row.Stype) || 'Other';
    if (!byTypeMap.has(t)) byTypeMap.set(t, { type: t, sid: Number(row.Sid) || 99, count: 0, qty: 0, amt: 0 });
    const g = byTypeMap.get(t);
    g.count += 1;
    g.qty += Number(row.qty) || 0;
    g.amt += Number(row.amt) || 0;
  }

  const keyUpper = dn.toUpperCase();
  const transfersIn = (ds.trfInByDesign && ds.trfInByDesign.get(keyUpper)) || [];
  const transfersOut = (ds.trfOutByDesign && ds.trfOutByDesign.get(keyUpper)) || [];
  const lotTransfersIn = (ds.lotTrfInByDesign && ds.lotTrfInByDesign.get(keyUpper)) || [];
  const lotTransfersOut = (ds.lotTrfOutByDesign && ds.lotTrfOutByDesign.get(keyUpper)) || [];
  const shouldExcludeOthFabCost = Boolean(
    summary && (
      (summary.trfInMtr > 0.01 && summary.trfInAmt > 0.01) ||
      summary.clothPurOnlyAmt > 0.01 ||
      summary.gryYnAmt > 0.01 ||
      summary.dyeingAmt > 0.01 ||
      summary.sizingAmt > 0.01 ||
      summary.weavingAmt > 0.01
    )
  );
  const excludedOthRows = [];

  const mergedLedger = [
    ...ledgerRows.data.flatMap(r => {
      const stype = cleanStr(r.Stype);
      const rawInfo = cleanStr(r.info).replace(/&nbsp;/gi, '').trim();
      const rawDesc = cleanStr(r.itemDesc).replace(/&nbsp;/gi, '').trim();
      let itemDesc = rawDesc;
      let docNo = cleanStr(r.docNo);
      let info = rawInfo;

      if (stype === 'Oth/Gen Bills') {
        const ref = Number(r.refNo) || 0;
        const hit = othByRefAmt.get(`${ref}|${round2(r.amt)}`) || othByRef.get(ref);
        if (hit && hit.desc) {
          itemDesc = hit.desc;
          info = hit.desc;
        } else if (rawInfo && rawInfo !== '-') {
          itemDesc = rawDesc ? `${rawInfo} • ${rawDesc}` : rawInfo;
        }
        if (hit && hit.userName && !docNo) docNo = hit.userName;
        // Skip duplicate manual Grey Stock / FABRIC COST rows when Cloth Transfer In or Cloth Purchase is used
        if (shouldExcludeOthFabCost && hit && hit.isFabCost) {
          excludedOthRows.push({ docDate: r.docDate || '', refNo: r.refNo, itemDesc, amt: round2(r.amt) });
          return [];
        }
      }

      let qtyVal = round2(r.qty);
      if (stype === 'Sales Bills' && Number(r.qty1) > 0.001) {
        qtyVal = round2(r.qty1);
      } else if (stype === 'Debit Note' && Math.abs(Number(r.qty) - Number(r.amt)) < 0.01) {
        qtyVal = 0;
      }

      return [{
        stype,
        sid: Number(r.Sid) || 0,
        docDate: r.docDate || '',
        billDate: r.billDate || '',
        refNo: r.refNo,
        docNo,
        partyName: cleanStr(r.partyName),
        info,
        itemDesc,
        qty1: round2(r.qty1),
        qty: qtyVal,
        rate: round2(r.rate),
        amt: round2(r.amt),
        linkDesign: ''
      }];
    }),
    ...salesOtherCharges,
    ...transfersIn.map(t => ({
      stype: 'Cloth Transfer',
      sid: 1.5,
      docDate: t.trfDate || '',
      billDate: t.trfDate || '',
      refNo: t.dcNo,
      docNo: t.dcNoFull,
      partyName: `From ${t.fromDesign}${t.partyName && t.partyName !== '-' ? ` (${t.partyName})` : ''}`,
      info: `${t.processType && t.processType !== '-' ? t.processType : t.dcType} • Lot ${t.lotNo}`,
      itemDesc: `${t.processType && t.processType !== '-' ? t.processType : t.dcType} • Lot ${t.lotNo}${t.rateSource && t.rateSource !== 'Purch' && t.rateSource !== 'No Rate' ? ` (${t.rateSource})` : ''}`,
      qty1: round2(t.pcs),
      qty: round2(t.mtr),
      rate: round2(t.rate),
      amt: round2(t.totalAmt),
      linkDesign: t.fromDesign
    })),
    ...transfersOut.map(t => ({
      stype: 'Cloth Transfer Out',
      sid: 7.5,
      docDate: t.trfDate || '',
      billDate: t.trfDate || '',
      refNo: t.dcNo,
      docNo: t.dcNoFull,
      partyName: `To ${t.toDesign}${t.partyName && t.partyName !== '-' ? ` (${t.partyName})` : ''}`,
      info: `${t.processType && t.processType !== '-' ? t.processType : t.dcType} • Lot ${t.lotNo}`,
      itemDesc: `${t.processType && t.processType !== '-' ? t.processType : t.dcType} • Lot ${t.lotNo}${t.rateSource && t.rateSource !== 'Purch' && t.rateSource !== 'No Rate' ? ` (${t.rateSource})` : ''}`,
      qty1: round2(t.pcs),
      qty: round2(t.mtr),
      rate: round2(t.rate),
      amt: round2(-t.totalAmt),
      linkDesign: t.toDesign
    })),
    ...lotTransfersIn.map(t => {
      const dtLbl = t.dcType || 'LOT Transfer';
      return {
        stype: dtLbl === 'Process Delivery' ? 'Process Transfer In' : 'LOT Transfer In',
        sid: 6.5,
        docDate: t.trfDate || '',
        billDate: t.trfDate || '',
        refNo: t.dcNo,
        docNo: t.dcNoFull,
        partyName: `From ${t.fromDesign}`,
        info: `${dtLbl} • Lot ${t.lotNo}${t.processType && t.processType !== '-' ? ` • ${t.processType}` : ''}`,
        itemDesc: `Finished ${dtLbl} • Lot ${t.lotNo} (Prod ₹${t.prodRate || 0} + Wash ₹${t.washRate || 0}/m)`,
        qty1: round2(t.pcs),
        qty: round2(t.mtr),
        rate: round2(t.rate),
        amt: round2(t.totalAmt),
        linkDesign: t.fromDesign
      };
    }),
    ...lotTransfersOut.map(t => {
      const dtLbl = t.dcType || 'LOT Transfer';
      return {
        stype: dtLbl === 'Process Delivery' ? 'Process Transfer Out' : 'LOT Transfer Out',
        sid: 7.6,
        docDate: t.trfDate || '',
        billDate: t.trfDate || '',
        refNo: t.dcNo,
        docNo: t.dcNoFull,
        partyName: `To ${t.toDesign}`,
        info: `${dtLbl} • Lot ${t.lotNo}${t.processType && t.processType !== '-' ? ` • ${t.processType}` : ''}`,
        itemDesc: `Finished ${dtLbl} • Lot ${t.lotNo} (Prod ₹${t.prodRate || 0} + Wash ₹${t.washRate || 0}/m)`,
        qty1: round2(t.pcs),
        qty: round2(t.mtr),
        rate: round2(t.rate),
        amt: round2(-t.totalAmt),
        linkDesign: t.toDesign
      };
    })
  ].sort((a, b) => (a.sid - b.sid) || (b.docDate || '').localeCompare(a.docDate || '') || (Number(b.refNo) - Number(a.refNo)));

  const mergedTypeMap = new Map();
  for (const row of mergedLedger) {
    const t = row.stype || 'Other';
    if (!mergedTypeMap.has(t)) mergedTypeMap.set(t, { type: t, sid: row.sid || 99, count: 0, qty: 0, amt: 0 });
    const g = mergedTypeMap.get(t);
    g.count += 1;
    g.qty += Number(row.qty) || 0;
    g.amt += Number(row.amt) || 0;
  }

  return {
    queryTimeMs: Date.now() - t0,
    designNo: summary ? summary.designNo : dn,
    summary,
    transfersIn,
    transfersOut,
    lotTransfersIn,
    lotTransfersOut,
    excludedOthRows,
    typeSummary: Array.from(mergedTypeMap.values())
      .map(g => ({ ...g, qty: round2(g.qty), amt: round2(g.amt) }))
      .sort((a, b) => a.sid - b.sid),
    ledger: mergedLedger
  };
}

module.exports = {
  loadOcrDataset,
  getOcrPnlReport,
  getOcrOrderDetail
};
