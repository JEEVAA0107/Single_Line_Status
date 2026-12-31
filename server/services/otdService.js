const { executeReadOnlyQuery } = require('../config/db');
const { fetchWithDedupe, getCached } = require('../utils/cache');

// Exact non-subquery replacement for slow dbo.Cloth_Pur_Inw view (3,378ms -> 309ms, 0 diffs across 12,522 designs)
const CLOTH_PUR_INW_FAST_SQL = `(
  SELECT DISTINCT year_id, refno, lotid, DesignNo, Lotno, Inw_type, Inwdt, DCNo, Dcdt, V_order, S_order, ycod, yname, Fabric_Name, reed, pick, wid, pin, TPCNO, TMtr, Pcs_detail, remarks, UserId, UserName, Ord_Mtr, Pcty, At, InwSkg, Dlyno, YSt_Mode, YSt, Org_sh, Inw_Designno
  FROM Dinesh_Weaving_ERP.dbo.Cloth_Final_Inw
)`;

// Exact 8 Stages matching the ERP "On-Time Delivery Report IBPO Wise"
const STAGE_CONFIG = [
  {
    id: 'greige_yarn',
    name: 'GREIGE YARN in Kg',
    shortName: 'Greige Yarn',
    planDateField: 'Yarn_Rec',
    planDaysField: 'Yarn_Rec_D',
    actualDateField: 'YDLDt',
    actualQtyField: 'YDLQ',
    planQtyField: 'YNREQ',
    hasBalance: true
  },
  {
    id: 'dyed_yarn',
    name: 'YARN DYEING in Kg',
    shortName: 'Yarn Dyeing',
    planDateField: 'Dyed_Yarn',
    planDaysField: 'Dyed_Yarn_D',
    actualDateField: 'YRCDt',
    actualQtyField: 'YRCQ',
    planQtyField: 'YNREQ',
    hasBalance: true
  },
  {
    id: 'warp',
    name: 'WARP',
    shortName: 'Warp',
    planDateField: 'Warp_Rec',
    planDaysField: 'Warp_Recround_D',
    actualDateField: 'WRDt',
    actualQtyField: 'WRC',
    planQtyField: 'Warp_Mtr',
    hasBalance: true
  },
  {
    id: 'weaving',
    name: 'WEAVING',
    shortName: 'Weaving',
    planDateField: 'Weaving_Rec',
    planDaysField: 'Weaving_Rec_D',
    actualDateField: 'VRDT',
    actualQtyField: 'VRC',
    planQtyField: 'V_ord',
    hasBalance: true
  },
  {
    id: 'processing_issue',
    name: 'PROCESSING - ISSUE',
    shortName: 'Processing',
    planDateField: 'Grige_insp',
    planDaysField: 'Grige_insp_D',
    actualDateField: 'PDT',
    actualQtyField: 'PDL',
    planQtyField: null,
    hasBalance: false
  },
  {
    id: 'finished_inward',
    name: 'FINISHED INWARD',
    shortName: 'Finished Inw',
    planDateField: 'Process_Rec',
    planDaysField: 'Process_Rec_D',
    actualDateField: 'FDT',
    actualQtyField: 'FRC',
    planQtyField: null,
    hasBalance: false
  },
  {
    id: 'inspection',
    name: 'INSPECTION',
    shortName: 'Inspection',
    planDateField: 'Final_Insp',
    planDaysField: 'Final_Insp_D',
    actualDateField: 'Chkdt',
    actualQtyField: 'PAMtr',
    planQtyField: null,
    hasBalance: false
  },
  {
    id: 'dispatch',
    name: 'DISPATCH',
    shortName: 'Dispatch',
    planDateField: 'Dispatch_Plan',
    planDaysField: 'Dispatch_D',
    actualDateField: 'GRADT',
    actualQtyField: 'GRAQt',
    planQtyField: 'qty',
    hasBalance: true
  }
];

// Helper to normalize dates (remove time component for pure date comparison)
function toDateOnly(d) {
  if (!d) return null;
  const date = new Date(d);
  if (isNaN(date.getTime())) return null;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

// Difference in calendar days between two dates (d1 - d2)
function diffDays(d1, d2) {
  if (!d1 || !d2) return 0;
  const t1 = toDateOnly(d1).getTime();
  const t2 = toDateOnly(d2).getTime();
  return Math.round((t1 - t2) / (1000 * 60 * 60 * 24));
}

// Format date as DD-MMM-YYYY
function formatDate(d) {
  if (!d) return '-';
  const date = new Date(d);
  if (isNaN(date.getTime())) return '-';
  const day = String(date.getDate()).padStart(2, '0');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[date.getMonth()];
  const year = date.getFullYear();
  return `${day}-${month}-${year}`;
}

function getOrderSizeCategory(qty) {
  const q = Number(qty) || 0;
  if (q > 500) return 'BULK';
  if (q > 100) return 'SAMPLE2';
  return 'SAMPLE1';
}

function appendOrderSizeCondition(conditions, qtyExpr, orderSize) {
  if (!orderSize || orderSize === 'All' || orderSize === 'ALL') return;
  const sz = String(orderSize).trim().toUpperCase();
  if (sz === 'BULK') {
    conditions.push(`${qtyExpr} > 500`);
  } else if (sz === 'SAMPLE1') {
    conditions.push(`${qtyExpr} <= 100`);
  } else if (sz === 'SAMPLE2') {
    conditions.push(`(${qtyExpr} > 100 AND ${qtyExpr} <= 500)`);
  } else if (sz === 'SAMPLE') {
    conditions.push(`${qtyExpr} <= 500`);
  }
}

const DISPATCH_COMPLETE_RATIO = 0.90; // >= 90% dispatched completes order (allows up to 10% textile shortage)

function getDispatchCompletion(orderQty, deliveredQty, hasGraDate) {
  const ord = Number(orderQty) || 0;
  const del = Number(deliveredQty) || 0;
  const pct = ord > 0 ? Math.min(100, Math.round((del / ord) * 100)) : (hasGraDate ? 100 : 0);
  const ratio = ord > 0 ? (del / ord) : (hasGraDate ? 1 : 0);
  const isPartialDispatch = Boolean(hasGraDate) && ord > 0 && ratio < DISPATCH_COMPLETE_RATIO;
  const isFullyDispatched = Boolean(hasGraDate) && !isPartialDispatch;
  return { dispatchPct: pct, isPartialDispatch, isFullyDispatched };
}

/**
 * Evaluate all 8 production stages for a single order row
 */
function processOrderRow(row, asOfDate = new Date()) {
  const poDate = toDateOnly(row.refdt);
  const partyDeliveryPlan = toDateOnly(row.Pcom_dt);
  const finalActualDate = toDateOnly(row.GRADT);
  const orderQtyVal = Number(row.orderMtrs != null && Number(row.orderMtrs) > 0 ? row.orderMtrs : row.qty) || 0;
  const deliveredQtyVal = Number(row.GRAQt) || 0;
  const { dispatchPct, isPartialDispatch, isFullyDispatched } = getDispatchCompletion(orderQtyVal, deliveredQtyVal, Boolean(finalActualDate));

  const fabricLower = (row.Fabric_type || '').trim().toLowerCase();
  const orderHasSchedule = STAGE_CONFIG.some(c => {
    const dt = toDateOnly(row[c.planDateField]);
    const days = Number(row[c.planDaysField]) || 0;
    return (dt && poDate && dt > poDate) || days > 0;
  });

  // Evaluate all 8 stages with stage-to-stage distance tracking
  const stages = [];
  let completedStagesCount = 0;
  let delayedStagesCount = 0;
  let earlyStagesCount = 0;
  let onTimeStagesCount = 0;
  let pendingStagesCount = 0;
  let totalDelayDays = 0;

  let prevPlanAnchorDate = poDate;
  let prevPlanAnchorDay = 0;
  let prevActualAnchorDate = poDate;
  let prevActualAnchorDay = 0;
  let prevActualIsCompleted = !!poDate;
  let prevStageName = 'PO Date';

  for (const cfg of STAGE_CONFIG) {
    const rawPlanDate = toDateOnly(row[cfg.planDateField]);
    const actualDate = toDateOnly(row[cfg.actualDateField]);
    const actualQty = Number(row[cfg.actualQtyField]) || 0;
    
    // Cumulative days from PO Date
    const elapsedDaysFromStart = (rawPlanDate && poDate)
      ? diffDays(rawPlanDate, poDate)
      : (Number(row[cfg.planDaysField]) || 0);

    // If explicit plan date is missing in DB, calculate it from poDate + allocated days
    const planDate = rawPlanDate || (poDate && elapsedDaysFromStart ? new Date(poDate.getTime() + elapsedDaysFromStart * 86400000) : null);
    
    // Evaluate Plan Qty without improper cross-stage fallback
    let planQty = null;
    if (cfg.planQtyField) {
      if (cfg.id === 'greige_yarn' || cfg.id === 'dyed_yarn') {
        planQty = Number(row.YNREQ) || Number(row.Yarn_Kg) || 0;
      } else if (cfg.id === 'warp') {
        planQty = Number(row.Warp_Mtr) || 0;
      } else if (cfg.id === 'weaving') {
        planQty = Number(row.V_ord) || 0;
      } else if (cfg.id === 'dispatch') {
        planQty = Number(row.orderMtrs != null && Number(row.orderMtrs) > 0 ? row.orderMtrs : row.qty) || 0;
      } else {
        planQty = Number(row[cfg.planQtyField]) || 0;
      }
    }

    const balanceQty = (cfg.hasBalance && planQty !== null) ? Number((planQty - actualQty).toFixed(2)) : null;

    // Some fabric types (e.g. Grey) have 0% allocated in Despatch_on_Time for intermediate stages like Finished Inw / Inspection,
    // which makes rawPlanDate equal PO Date. Use forward-only prevPlanAnchorDate so subsequent stages (Dispatch) keep exact distance!
    const effectivePlanDate = (planDate && prevPlanAnchorDate && planDate < prevPlanAnchorDate)
      ? prevPlanAnchorDate
      : planDate;

    const candidateStagePlanDays = (effectivePlanDate && prevPlanAnchorDate)
      ? Math.max(0, diffDays(effectivePlanDate, prevPlanAnchorDate))
      : Math.max(0, elapsedDaysFromStart - prevPlanAnchorDay);

    // Order-based dynamic stage applicability (split workflow stages per order & fabric schedule)
    const noActualActivity = !actualDate && actualQty === 0;
    let isNotApplicable = false;
    if (cfg.id === 'dyed_yarn') {
      isNotApplicable = noActualActivity && (
        (elapsedDaysFromStart === 0 && fabricLower !== 'yarn dyed') ||
        (orderHasSchedule && candidateStagePlanDays === 0)
      );
    } else if (cfg.id === 'greige_yarn') {
      isNotApplicable = noActualActivity && orderHasSchedule && elapsedDaysFromStart === 0;
    } else if (cfg.id === 'warp' || cfg.id === 'weaving') {
      isNotApplicable = noActualActivity && orderHasSchedule && candidateStagePlanDays === 0 && !(planQty > 0);
    } else if (cfg.id !== 'dispatch') {
      isNotApplicable = noActualActivity && orderHasSchedule && candidateStagePlanDays === 0;
    }

    // Stage-to-stage distance Plan Days (from previous applicable stage's plan date)
    let stagePlanDays = 0;
    let planStartDay = prevPlanAnchorDay;
    let planEndDay = prevPlanAnchorDay;
    const stageFromName = prevStageName;

    if (!isNotApplicable) {
      stagePlanDays = candidateStagePlanDays;
      planEndDay = planStartDay + stagePlanDays;
    }

    let status = 'PENDING';
    let varianceDays = 0;
    let delayDays = 0;
    let earlyDays = 0;
    let overdueDays = 0;
    let daysRemaining = 0;
    let performanceNumber = ''; // Formatted as shown on report
    let performanceColor = '';

    const isStagePartial = cfg.id === 'dispatch' && isPartialDispatch;

    if (isNotApplicable) {
      status = 'N/A';
      performanceNumber = 'N/A';
      performanceColor = 'text-slate-400';
    } else if (actualDate && !isStagePartial) {
      completedStagesCount++;
      // Compare against effectivePlanDate so 0%-allocated Grey intermediate stages don't compare against PO Date
      varianceDays = effectivePlanDate ? diffDays(actualDate, effectivePlanDate) : 0;

      if (varianceDays < 0) {
        status = 'EARLY';
        earlyStagesCount++;
        earlyDays = Math.abs(varianceDays);
        performanceNumber = `${earlyDays}`;
        performanceColor = 'text-emerald-600 font-extrabold';
      } else if (varianceDays === 0) {
        status = 'ON TIME';
        onTimeStagesCount++;
        performanceNumber = '0';
        performanceColor = 'text-sky-600 font-extrabold';
      } else {
        status = 'DELAYED';
        delayedStagesCount++;
        delayDays = varianceDays;
        totalDelayDays += delayDays;
        performanceNumber = `(${delayDays})`;
        performanceColor = 'text-red-600 font-extrabold';
      }
    } else {
      pendingStagesCount++;
      const refPlanDate = effectivePlanDate || planDate;
      if (refPlanDate && toDateOnly(asOfDate) > refPlanDate) {
        overdueDays = diffDays(asOfDate, refPlanDate);
        delayDays = overdueDays;
        status = 'OVERDUE';
        performanceNumber = `(${overdueDays})`;
        performanceColor = 'text-red-600 font-extrabold';
      } else if (refPlanDate) {
        daysRemaining = diffDays(refPlanDate, asOfDate);
        status = 'PENDING';
        performanceNumber = '-';
        performanceColor = 'text-slate-400';
      }
    }

    const isExcess = status === 'DELAYED' || status === 'OVERDUE';
    const excessDays = isExcess ? delayDays : 0;

    // Total cumulative actual days taken from PO Date
    let actualDaysTaken = null;
    if (actualDate) {
      actualDaysTaken = poDate ? diffDays(actualDate, poDate) : (elapsedDaysFromStart + varianceDays);
    } else if (status === 'OVERDUE') {
      actualDaysTaken = elapsedDaysFromStart + overdueDays;
    }

    // Stage-to-stage Actual Days & Stage Variance (Distance from previous stage)
    let stageActualDays = null;
    let stageVarianceDays = 0;
    let stageExcessDays = 0;
    let stageEarlyDays = 0;
    let stageIsExcess = false;
    let stageActualStartDay = prevActualAnchorDay;
    let stageActualEndDay = prevActualAnchorDay;

    if (!isNotApplicable) {
      if (actualDate && !isStagePartial) {
        // Keep saved/early days from a previous stage out of the next stage's window:
        // if previous stage finished early, anchor at prevPlanAnchorDate unless this stage also finished earlier.
        const floorAnchor = prevActualIsCompleted ? prevActualAnchorDate : (prevPlanAnchorDate || poDate);
        let anchorDate = floorAnchor;
        if (prevActualIsCompleted && prevPlanAnchorDate && prevActualAnchorDate && prevActualAnchorDate < prevPlanAnchorDate) {
          anchorDate = actualDate >= prevPlanAnchorDate ? prevPlanAnchorDate : prevActualAnchorDate;
        }
        stageActualDays = anchorDate
          ? Math.max(0, diffDays(actualDate, anchorDate))
          : Math.max(0, stagePlanDays + varianceDays);

        if (effectivePlanDate && actualDate <= effectivePlanDate) {
          // Stage met or beat its own Plan Date: never penalize with fake excess days
          stageVarianceDays = Math.min(0, stageActualDays - stagePlanDays);
        } else {
          stageVarianceDays = (stagePlanDays === 0 && (status === 'EARLY' || status === 'ON TIME'))
            ? 0
            : (stageActualDays - stagePlanDays);
        }
        stageExcessDays = stageVarianceDays > 0 ? stageVarianceDays : 0;
        stageEarlyDays = stageVarianceDays < 0 ? Math.abs(stageVarianceDays) : 0;
        stageIsExcess = stageVarianceDays > 0;
        stageActualEndDay = poDate ? Math.max(stageActualStartDay, diffDays(actualDate, poDate)) : (stageActualStartDay + stageActualDays);

        prevActualAnchorDate = actualDate;
        prevActualAnchorDay = stageActualEndDay;
        prevActualIsCompleted = true;
      } else if (status === 'OVERDUE') {
        const todayOnly = toDateOnly(asOfDate);
        if (prevActualIsCompleted && prevActualAnchorDate && todayOnly > prevActualAnchorDate) {
          stageActualDays = Math.max(overdueDays, diffDays(todayOnly, prevActualAnchorDate));
          stageVarianceDays = Math.max(overdueDays, stageActualDays - stagePlanDays);
        } else {
          stageActualDays = stagePlanDays + overdueDays;
          stageVarianceDays = overdueDays;
        }
        stageExcessDays = stageVarianceDays;
        stageIsExcess = stageExcessDays > 0;
        stageActualEndDay = stageActualStartDay + stageActualDays;

        prevActualAnchorDate = planDate || todayOnly;
        prevActualAnchorDay = Math.max(planEndDay, stageActualEndDay);
        prevActualIsCompleted = false;
      } else {
        // Pending within plan
        prevActualAnchorDate = planDate || prevActualAnchorDate;
        prevActualAnchorDay = planEndDay;
        prevActualIsCompleted = false;
      }

      if (effectivePlanDate && (!prevPlanAnchorDate || effectivePlanDate >= prevPlanAnchorDate)) {
        prevPlanAnchorDate = effectivePlanDate;
        if (stagePlanDays > 0 || cfg.id === 'greige_yarn') {
          prevStageName = cfg.shortName;
        }
      }
      prevPlanAnchorDay = planEndDay;
    }

    stages.push({
      stageId: cfg.id,
      stageName: cfg.name,
      shortName: cfg.shortName,
      prevStageName: stageFromName,
      hasBalance: cfg.hasBalance,
      planDate: formatDate(effectivePlanDate),
      planDateRaw: effectivePlanDate ? effectivePlanDate.toISOString() : null,
      actualDate: formatDate(actualDate),
      actualDateRaw: actualDate ? actualDate.toISOString() : null,
      elapsedDaysFromStart,
      allocatedDays: elapsedDaysFromStart,
      stagePlanDays,
      planStartDay,
      planEndDay,
      actualDaysTaken,
      stageActualDays,
      stageActualStartDay,
      stageActualEndDay,
      actualQty,
      planQty,
      balanceQty,
      varianceDays,
      stageVarianceDays,
      stageExcessDays,
      stageEarlyDays,
      stageIsExcess,
      delayDays,
      excessDays,
      isExcess,
      earlyDays,
      overdueDays,
      daysRemaining,
      performanceNumber,
      performanceColor,
      isNotApplicable,
      isBypassed: false,
      isPartialDispatch: isStagePartial,
      dispatchPct: cfg.id === 'dispatch' ? dispatchPct : undefined,
      status
    });
  }

  // Mark earlier un-logged stages as Bypassed / Skipped ONLY when order is NOT in partial/sample dispatch
  // (so bulk orders with a small sample dispatch keep un-logged stages like Warp active for follow-up!)
  if (!isPartialDispatch) {
    let lastCompletedStageIdx = -1;
    stages.forEach((s, idx) => {
      if (s.actualDateRaw && !s.isPartialDispatch) lastCompletedStageIdx = idx;
    });
    if (isFullyDispatched) {
      lastCompletedStageIdx = stages.length - 1;
    }

    if (lastCompletedStageIdx > 0) {
      for (let i = 0; i < lastCompletedStageIdx; i++) {
        const stg = stages[i];
        if (!stg.isNotApplicable && !stg.actualDateRaw) {
          if (stg.status === 'OVERDUE' || stg.status === 'PENDING') {
            pendingStagesCount = Math.max(0, pendingStagesCount - 1);
          }
          stg.isBypassed = true;
          stg.status = 'SKIPPED';
          stg.overdueDays = 0;
          stg.delayDays = 0;
          stg.excessDays = 0;
          stg.isExcess = false;
          stg.actualDaysTaken = null;
          stg.stageActualDays = null;
          stg.stageVarianceDays = 0;
          stg.stageExcessDays = 0;
          stg.stageEarlyDays = 0;
          stg.stageIsExcess = false;
          stg.performanceNumber = '-';
          stg.performanceColor = 'text-slate-400';
        }
      }
    }
  }

  // Order Overall Delivery Status + Overdue / Early Saved Total Days Tracking
  let orderStatus = 'PENDING';
  let orderVarianceDays = 0;
  let orderDelayDays = 0;
  let orderDaysRemaining = 0;
  let isAtRisk = false;
  let riskDelayDays = 0;
  let projectedDeliveryDate = formatDate(partyDeliveryPlan);
  const poTargetDays = (partyDeliveryPlan && poDate) ? Math.max(0, diffDays(partyDeliveryPlan, poDate)) : 0;
  const actualPlanDays = (row.WF_DESIGNNO && Number(row.Total_Days) > 0) ? Number(row.Total_Days) : 0;
  const totalAllocatedDays = actualPlanDays > 0 ? actualPlanDays : poTargetDays;

  const trackedOrderStages = stages.filter(s => !s.isNotApplicable && !s.isBypassed);
  const completedOrderStages = trackedOrderStages.filter(s => !!s.actualDateRaw && !s.isPartialDispatch);
  const latestCompletedStage = completedOrderStages.length > 0 ? completedOrderStages[completedOrderStages.length - 1] : null;
  const maxPendingOverdueDays = Math.max(
    0,
    ...trackedOrderStages.filter(s => (!s.actualDateRaw || s.isPartialDispatch) && s.status === 'OVERDUE').map(s => s.overdueDays || 0)
  );
  const latestCompletedLagDays = (latestCompletedStage && latestCompletedStage.varianceDays > 0)
    ? latestCompletedStage.varianceDays
    : 0;

  let overdueAddedDays = 0;
  let earlyRemainingDays = 0;
  let effectiveTotalDays = totalAllocatedDays;

  if (isFullyDispatched) {
    orderVarianceDays = partyDeliveryPlan ? diffDays(finalActualDate, partyDeliveryPlan) : 0;
    projectedDeliveryDate = formatDate(finalActualDate);
    effectiveTotalDays = (poDate && finalActualDate) ? Math.max(0, diffDays(finalActualDate, poDate)) : totalAllocatedDays;
    if (orderVarianceDays < 0) {
      orderStatus = 'EARLY';
      earlyRemainingDays = Math.abs(orderVarianceDays);
    } else if (orderVarianceDays === 0) {
      orderStatus = 'ON TIME';
    } else {
      orderStatus = 'DELAYED';
      orderDelayDays = orderVarianceDays;
      overdueAddedDays = orderVarianceDays;
    }
  } else {
    const rawOrderOverdue = (partyDeliveryPlan && toDateOnly(asOfDate) > partyDeliveryPlan)
      ? diffDays(asOfDate, partyDeliveryPlan)
      : 0;
    overdueAddedDays = Math.max(rawOrderOverdue, maxPendingOverdueDays, latestCompletedLagDays);

    if (rawOrderOverdue > 0) {
      orderStatus = 'OVERDUE';
      orderDelayDays = rawOrderOverdue;
      isAtRisk = true;
      riskDelayDays = overdueAddedDays;
      projectedDeliveryDate = formatDate(toDateOnly(asOfDate));
    } else {
      orderStatus = 'PENDING';
      if (partyDeliveryPlan) {
        orderDaysRemaining = Math.max(0, diffDays(partyDeliveryPlan, asOfDate));
        if (overdueAddedDays > 0) {
          isAtRisk = true;
          riskDelayDays = overdueAddedDays;
          projectedDeliveryDate = formatDate(new Date(partyDeliveryPlan.getTime() + riskDelayDays * 86400000));
        }
      }
    }

    effectiveTotalDays = totalAllocatedDays + overdueAddedDays;
    if (overdueAddedDays === 0) {
      const sumStageEarly = completedOrderStages.reduce((sum, s) => sum + (s.stageEarlyDays || 0), 0);
      const sumStageExcess = completedOrderStages.reduce((sum, s) => sum + (s.stageExcessDays || 0), 0);
      earlyRemainingDays = Math.max(0, sumStageEarly - sumStageExcess, latestCompletedStage?.earlyDays || 0);
    }
  }

  const projectedAfterEarlyDays = Math.max(0, effectiveTotalDays - earlyRemainingDays);

  return {
    orderNo: row.refno,
    poDate: formatDate(poDate),
    poDateRaw: poDate ? poDate.toISOString() : null,
    partyDeliveryPlan: formatDate(partyDeliveryPlan),
    partyDeliveryPlanRaw: partyDeliveryPlan ? partyDeliveryPlan.toISOString() : null,
    partyName: (row.pnam || '').trim(),
    quality: (row.Qlty || '').trim(),
    pattern: (row.Patten || '').trim(),
    partyStyle: (row.Party_Style || '').trim(),
    designNo: (row.Designno || '').trim(),
    fabricType: (row.Fabric_type || '').trim(),
    merchandiser: (row.Merchandiser || '').trim(),
    orderQty: Number(row.orderMtrs != null && Number(row.orderMtrs) > 0 ? row.orderMtrs : row.qty) || 0,
    orderSize: getOrderSizeCategory(row.orderMtrs != null && Number(row.orderMtrs) > 0 ? row.orderMtrs : row.qty),
    qtyWithTolerance: Number(row.qty) || 0,
    tolerance: Number(row.tolerance) || 0,
    deliveredQty: deliveredQtyVal,
    dispatchPct,
    isPartialDispatch,
    deliveryActualDate: formatDate(finalActualDate),
    deliveryActualDateRaw: finalActualDate ? finalActualDate.toISOString() : null,
    orderCategory: (row.Designno || '').trim().startsWith('MTM') ? 'MTM' : ((row.Designno || '').trim().startsWith('DEPL') ? 'DEPL' : 'OTHER'),
    orderTakenBy: (row.orderTakenBy || row.Order_by || '').trim() || 'Unassigned',
    orderStatus,
    orderVarianceDays,
    orderDelayDays,
    orderDaysRemaining,
    isAtRisk,
    riskDelayDays,
    projectedDeliveryDate,
    poTargetDays,
    actualPlanDays,
    totalAllocatedDays,
    overdueAddedDays,
    earlyRemainingDays,
    effectiveTotalDays,
    projectedAfterEarlyDays,
    completedStagesCount,
    delayedStagesCount,
    earlyStagesCount,
    onTimeStagesCount,
    pendingStagesCount,
    totalDelayDays,
    stages
  };
}

/**
 * Lightweight summary evaluation for KPIs, distribution charts, Party/Merch/Fabric, and Master Orders table
 * (Runs directly on BuyOrd_Posting + Cloth_GRA without waiting on intermediate stage tables)
 */
function processSummaryRow(row, asOfDate = new Date()) {
  const poDate = toDateOnly(row.refdt);
  const partyDeliveryPlan = toDateOnly(row.Pcom_dt);
  const finalActualDate = toDateOnly(row.GRADT);
  const orderQty = Number(row.orderMtrs != null && Number(row.orderMtrs) > 0 ? row.orderMtrs : row.qty) || 0;
  const deliveredQty = Number(row.GRAQt) || 0;
  const { dispatchPct, isPartialDispatch, isFullyDispatched } = getDispatchCompletion(orderQty, deliveredQty, Boolean(finalActualDate));

  let orderStatus = 'PENDING';
  let orderVarianceDays = 0;
  let orderDelayDays = 0;
  let orderDaysRemaining = 0;

  if (isFullyDispatched) {
    orderVarianceDays = partyDeliveryPlan ? diffDays(finalActualDate, partyDeliveryPlan) : 0;
    if (orderVarianceDays < 0) orderStatus = 'EARLY';
    else if (orderVarianceDays === 0) orderStatus = 'ON TIME';
    else {
      orderStatus = 'DELAYED';
      orderDelayDays = orderVarianceDays;
    }
  } else if (partyDeliveryPlan && toDateOnly(asOfDate) > partyDeliveryPlan) {
    orderStatus = 'OVERDUE';
    orderDelayDays = diffDays(asOfDate, partyDeliveryPlan);
  } else if (partyDeliveryPlan) {
    orderDaysRemaining = Math.max(0, diffDays(partyDeliveryPlan, asOfDate));
  }

  const dNo = (row.Designno || '').trim();

  return {
    orderNo: row.refno,
    poDate: formatDate(poDate),
    poDateRaw: poDate ? poDate.toISOString() : null,
    partyDeliveryPlan: formatDate(partyDeliveryPlan),
    partyDeliveryPlanRaw: partyDeliveryPlan ? partyDeliveryPlan.toISOString() : null,
    partyName: (row.pnam || '').trim(),
    quality: (row.Qlty || '').trim(),
    pattern: (row.Patten || '').trim(),
    partyStyle: (row.Party_Style || '').trim(),
    designNo: dNo,
    fabricType: (row.Fabric_type || '').trim(),
    merchandiser: (row.Merchandiser || '').trim(),
    orderQty,
    orderSize: getOrderSizeCategory(orderQty),
    qtyWithTolerance: Number(row.qty) || 0,
    tolerance: Number(row.tolerance) || 0,
    deliveredQty,
    dispatchPct,
    isPartialDispatch,
    deliveryActualDate: formatDate(finalActualDate),
    deliveryActualDateRaw: finalActualDate ? finalActualDate.toISOString() : null,
    orderCategory: dNo.startsWith('MTM') ? 'MTM' : (dNo.startsWith('DEPL') ? 'DEPL' : 'OTHER'),
    orderTakenBy: (row.orderTakenBy || row.Order_by || '').trim() || 'Unassigned',
    orderStatus,
    orderVarianceDays,
    orderDelayDays,
    orderDaysRemaining
  };
}

/**
 * Build dynamic WHERE clause based on filters
 */
function buildFilterClause(filters) {
  const conditions = [];
  const params = {};

  const isOrderNoSearch = filters.orderNo && filters.orderNo !== 'All' && filters.orderNo !== 'ALL' && String(filters.orderNo).trim().length > 0;
  const designNoTokens = (filters.designNo && filters.designNo !== 'All' && filters.designNo !== 'ALL' && String(filters.designNo).trim().length > 0)
    ? String(filters.designNo).trim().split(/[\s,;]+/).filter(Boolean).slice(0, 25)
    : [];
  const isDesignNoSearch = designNoTokens.length > 0;

  if (isOrderNoSearch) {
    const cleanOrderNo = String(filters.orderNo).trim();
    const num = Number(cleanOrderNo);
    if (!isNaN(num) && Number.isInteger(num)) {
      // Prioritize exact order number match or exact prefix match for lightning speed
      conditions.push("(OTD.refno = @orderNoNum OR CAST(OTD.refno AS VARCHAR(50)) = @cleanOrderNo)");
      params.orderNoNum = num;
      params.cleanOrderNo = cleanOrderNo;
    } else {
      conditions.push("CAST(OTD.refno AS VARCHAR(50)) LIKE @orderNoPattern");
      params.orderNoPattern = `%${cleanOrderNo}%`;
    }
  }

  // Only apply default/broad date range if NOT searching for a specific orderNo or designNo
  if (!isOrderNoSearch && !isDesignNoSearch && (filters.fromDate || filters.toDate)) {
    const hasFrom = Boolean(filters.fromDate);
    const hasTo = Boolean(filters.toDate);
    if (hasFrom) params.fromDate = filters.fromDate;
    if (hasTo) params.toDate = filters.toDate + " 23:59:59";

    const buildRange = (col) => {
      if (hasFrom && hasTo) return `(${col} >= @fromDate AND ${col} <= @toDate)`;
      if (hasFrom) return `(${col} >= @fromDate)`;
      return `(${col} <= @toDate)`;
    };

    const dateType = String(filters.dateType || 'both').trim().toLowerCase();
    if (dateType === 'po') {
      conditions.push(buildRange('OTD.refdt'));
    } else if (dateType === 'dispatch') {
      conditions.push(buildRange('OTD.GRADT'));
    } else if (dateType === 'target') {
      conditions.push(buildRange('OTD.Pcom_dt'));
    } else {
      // 'both': orders booked (PO Date) OR actually dispatched (GRADT) in range
      conditions.push(`(${buildRange('OTD.refdt')} OR ${buildRange('OTD.GRADT')})`);
    }
  }

  if (filters.merchandiser && filters.merchandiser !== 'All' && filters.merchandiser !== 'ALL') {
    conditions.push("OTD.Merchandiser = @merchandiser");
    params.merchandiser = filters.merchandiser;
  }

  if (filters.orderTakenBy && filters.orderTakenBy !== 'All' && filters.orderTakenBy !== 'ALL') {
    const otbVal = String(filters.orderTakenBy).trim().toUpperCase();
    if (otbVal === 'RAGU') {
      conditions.push("LTRIM(RTRIM(BP.Order_by)) IN ('RAGU', 'RADHAKRISHNAN', 'RANGANATHAN')");
    } else {
      conditions.push("BP.Order_by = @orderTakenBy");
      params.orderTakenBy = filters.orderTakenBy;
    }
  }

  if (filters.partyName && filters.partyName !== 'All' && filters.partyName !== 'ALL') {
    conditions.push("OTD.pnam = @partyName");
    params.partyName = filters.partyName;
  }

  if (isDesignNoSearch) {
    const orClauses = designNoTokens.map((tok, idx) => {
      const k = `dn${idx}`;
      params[k] = `%${tok}%`;
      return `OTD.Designno LIKE @${k}`;
    });
    conditions.push(`(${orClauses.join(' OR ')})`);
  }

  if (filters.fabricType && filters.fabricType !== 'All' && filters.fabricType !== 'ALL') {
    conditions.push("OTD.Fabric_type = @fabricType");
    params.fabricType = filters.fabricType;
  }

  // MTM vs DEPL Order Category filter
  if (filters.orderCategory && filters.orderCategory !== 'All' && filters.orderCategory !== 'ALL') {
    const cat = String(filters.orderCategory).trim().toUpperCase();
    if (cat === 'MTM') {
      conditions.push("OTD.Designno LIKE 'MTM%'");
    } else if (cat === 'DEPL') {
      conditions.push("OTD.Designno LIKE 'DEPL%'");
    }
  }

  // Bulk (> 500m) vs Sample 1 (0-100m) vs Sample 2 (101-500m) filter
  appendOrderSizeCondition(conditions, 'ISNULL(NULLIF(BP.Order_Mtr, 0), OTD.qty)', filters.orderSize);

  const whereClause = conditions.length > 0 ? "WHERE " + conditions.join(" AND ") : "";
  return { whereClause, params };
}

/**
 * Fetch distinct filter values for the dropdowns
 */
async function getFilterOptions() {
  const merchandisersQuery = `
    SELECT DISTINCT LTRIM(RTRIM(Merchandiser)) AS Merchandiser
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting
    WHERE Com = 0 AND Merchandiser IS NOT NULL AND LTRIM(RTRIM(Merchandiser)) <> ''
    ORDER BY Merchandiser ASC;
  `;
  const partiesQuery = `
    SELECT DISTINCT LTRIM(RTRIM(pnam)) AS pnam
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting
    WHERE Com = 0 AND pnam IS NOT NULL AND LTRIM(RTRIM(pnam)) <> ''
    ORDER BY pnam ASC;
  `;
  const fabricTypesQuery = `
    SELECT DISTINCT LTRIM(RTRIM(Fabric_type)) AS Fabric_type
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting
    WHERE Com = 0 AND Fabric_type IS NOT NULL AND LTRIM(RTRIM(Fabric_type)) <> ''
    ORDER BY Fabric_type ASC;
  `;
  const statsQuery = `
    SELECT 
      MIN(refdt) as minDate,
      MAX(refdt) as maxDate,
      COUNT(*) as totalRecords,
      SUM(CASE WHEN Designno LIKE 'MTM%' THEN 1 ELSE 0 END) as mtmCount,
      SUM(CASE WHEN Designno LIKE 'DEPL%' THEN 1 ELSE 0 END) as deplCount
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting
    WHERE Com = 0;
  `;
  const orderByQuery = `
    SELECT DISTINCT LTRIM(RTRIM(Order_by)) as Order_by 
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting 
    WHERE Com = 0 AND Order_by IS NOT NULL AND LTRIM(RTRIM(Order_by)) <> '' 
    ORDER BY Order_by ASC;
  `;

  const [merchandisers, parties, fabricTypes, stats, orderBys] = await Promise.all([
    executeReadOnlyQuery(merchandisersQuery),
    executeReadOnlyQuery(partiesQuery),
    executeReadOnlyQuery(fabricTypesQuery),
    executeReadOnlyQuery(statsQuery),
    executeReadOnlyQuery(orderByQuery)
  ]);

  const statRow = stats[0] || {};
  return {
    merchandisers: merchandisers.map(r => r.Merchandiser),
    orderTakenBy: orderBys.map(r => r.Order_by),
    parties: parties.map(r => r.pnam),
    fabricTypes: fabricTypes.map(r => r.Fabric_type),
    minDate: statRow.minDate ? statRow.minDate.toISOString().split('T')[0] : '2024-08-01',
    maxDate: statRow.maxDate ? statRow.maxDate.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
    totalRecords: statRow.totalRecords || 0,
    categoryCounts: {
      all: statRow.totalRecords || 0,
      mtm: statRow.mtmCount || 0,
      depl: statRow.deplCount || 0
    }
  };
}

/**
 * Search designs matching keyword
 */
async function searchDesigns(query = '', limit = 50) {
  const cleanQ = String(query || '').trim();
  const sql = `
    SELECT TOP (@limit)
      LTRIM(RTRIM(Designno)) AS Designno,
      MAX(pnam) AS pnam,
      MAX(Fabric_type) AS Fabric_type,
      MAX(Merchandiser) AS Merchandiser,
      MAX(refdt) AS latestDate
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting
    WHERE Com = 0 AND Designno LIKE @search
    GROUP BY LTRIM(RTRIM(Designno))
    ORDER BY
      CASE
        WHEN LTRIM(RTRIM(Designno)) = @exact THEN 0
        WHEN LTRIM(RTRIM(Designno)) LIKE @prefix THEN 1
        ELSE 2
      END,
      MAX(refdt) DESC,
      LTRIM(RTRIM(Designno)) DESC;
  `;
  return executeReadOnlyQuery(sql, {
    search: `%${cleanQ}%`,
    exact: cleanQ,
    prefix: `${cleanQ}%`,
    limit: limit
  });
}

// Group RADHAKRISHNAN (and RANGANATHAN if any) under RAGU for the Order Taken By chart & filter
const RAGU_SUB_TAKERS = new Set(['RAGU', 'RADHAKRISHNAN', 'RANGANATHAN']);
function getOrderTakenByGroup(name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return 'Unassigned';
  if (RAGU_SUB_TAKERS.has(trimmed.toUpperCase())) return 'RAGU';
  return trimmed;
}

/**
 * Build parameterized non-date WHERE filters directly on Dinesh_Weaving_Master.dbo.BuyOrd_Posting (alias BP)
 */
function buildBaseConditions(filters = {}, includeDateOnBP = null) {
  const conditions = ["BP.Com = 0"];
  const params = {};

  const isOrderNoSearch = filters.orderNo && filters.orderNo !== 'All' && filters.orderNo !== 'ALL' && String(filters.orderNo).trim().length > 0;
  const designTokens = (filters.designQuery && String(filters.designQuery).trim())
    ? String(filters.designQuery).trim().split(/[\s,;]+/).filter(Boolean).slice(0, 25)
    : [];
  const isDesignQuery = designTokens.length > 0;
  const designNoTokens = (filters.designNo && filters.designNo !== 'All' && filters.designNo !== 'ALL' && String(filters.designNo).trim().length > 0)
    ? String(filters.designNo).trim().split(/[\s,;]+/).filter(Boolean).slice(0, 25)
    : [];
  const isDesignNoSearch = designNoTokens.length > 0;

  if (isOrderNoSearch) {
    const cleanOrderNo = String(filters.orderNo).trim();
    const num = Number(cleanOrderNo);
    if (!isNaN(num) && Number.isInteger(num)) {
      conditions.push("(BP.refno = @orderNoNum OR CAST(BP.refno AS VARCHAR(50)) = @cleanOrderNo)");
      params.orderNoNum = num;
      params.cleanOrderNo = cleanOrderNo;
    } else {
      conditions.push("CAST(BP.refno AS VARCHAR(50)) LIKE @orderNoPattern");
      params.orderNoPattern = `%${cleanOrderNo}%`;
    }
  }

  if (isDesignQuery) {
    const orClauses = designTokens.map((tok, idx) => {
      const k = `dq${idx}`;
      params[k] = `%${tok}%`;
      return `(BP.Designno LIKE @${k} OR CAST(BP.refno AS VARCHAR(50)) LIKE @${k})`;
    });
    conditions.push(`(${orClauses.join(' OR ')})`);
  }

  if (includeDateOnBP && !isOrderNoSearch && !isDesignQuery && !isDesignNoSearch && (filters.fromDate || filters.toDate)) {
    const hasFrom = Boolean(filters.fromDate);
    const hasTo = Boolean(filters.toDate);
    if (hasFrom) params.fromDate = filters.fromDate;
    if (hasTo) params.toDate = filters.toDate + " 23:59:59";
    if (hasFrom && hasTo) conditions.push(`(${includeDateOnBP} >= @fromDate AND ${includeDateOnBP} <= @toDate)`);
    else if (hasFrom) conditions.push(`(${includeDateOnBP} >= @fromDate)`);
    else conditions.push(`(${includeDateOnBP} <= @toDate)`);
  }

  if (filters.merchandiser && filters.merchandiser !== 'All' && filters.merchandiser !== 'ALL') {
    conditions.push("BP.Merchandiser = @merchandiser");
    params.merchandiser = filters.merchandiser;
  }

  if (filters.orderTakenBy && filters.orderTakenBy !== 'All' && filters.orderTakenBy !== 'ALL') {
    const otbVal = String(filters.orderTakenBy).trim().toUpperCase();
    if (otbVal === 'RAGU') {
      conditions.push("LTRIM(RTRIM(BP.Order_by)) IN ('RAGU', 'RADHAKRISHNAN', 'RANGANATHAN')");
    } else {
      conditions.push("LTRIM(RTRIM(BP.Order_by)) = @orderTakenBy");
      params.orderTakenBy = String(filters.orderTakenBy).trim();
    }
  }

  if (filters.partyName && filters.partyName !== 'All' && filters.partyName !== 'ALL') {
    conditions.push("BP.pnam = @partyName");
    params.partyName = filters.partyName;
  }

  if (isDesignNoSearch) {
    const orClauses = designNoTokens.map((tok, idx) => {
      const k = `dn${idx}`;
      params[k] = `%${tok}%`;
      return `BP.Designno LIKE @${k}`;
    });
    conditions.push(`(${orClauses.join(' OR ')})`);
  }

  if (filters.fabricType && filters.fabricType !== 'All' && filters.fabricType !== 'ALL') {
    conditions.push("BP.Fabric_type = @fabricType");
    params.fabricType = filters.fabricType;
  }

  if (filters.orderCategory && filters.orderCategory !== 'All' && filters.orderCategory !== 'ALL') {
    const cat = String(filters.orderCategory).trim().toUpperCase();
    if (cat === 'MTM') conditions.push("BP.Designno LIKE 'MTM%'");
    else if (cat === 'DEPL') conditions.push("BP.Designno LIKE 'DEPL%'");
  }

  appendOrderSizeCondition(conditions, 'ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty)', filters.orderSize);

  return { conditions, params, isOrderNoSearch, isDesignQuery, isDesignNoSearch };
}

/**
 * Execute parameterized chunked DesignNo IN (...) lookup (max 900 params per call, well below MSSQL 2100 limit)
 */
async function queryByDesignChunks(designNos, makeSqlAndMapRow, extraParams = {}) {
  const unique = Array.from(new Set(designNos.filter(Boolean)));
  if (unique.length === 0) return [];

  const CHUNK = 900;
  const results = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const params = { ...extraParams };
    const placeholders = slice.map((val, idx) => {
      const k = `d${idx}`;
      params[k] = val;
      return `@${k}`;
    }).join(',');
    const sql = makeSqlAndMapRow(placeholders);
    const rows = await executeReadOnlyQuery(sql, params);
    results.push(...rows);
  }
  return results;
}

/**
 * Run promises with bounded concurrency (avoids SQL Server I/O contention)
 */
async function runWithConcurrency(tasks, limit = 3) {
  const out = new Array(tasks.length);
  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      out[idx] = await tasks[idx]();
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, tasks.length); i++) workers.push(worker());
  await Promise.all(workers);
  return out;
}

// Micro-cache + inflight sharing between /summary, /stages & /status-board (60s TTL)
const baseRowsCache = new Map();
const baseRowsInflight = new Map();
const BASE_CACHE_TTL_MS = 180000;
const STAGE_MAPS_FRESH_MS = 3 * 60 * 1000;
const STAGE_MAPS_STALE_MS = 30 * 60 * 1000;

/**
 * Apply stage-by-stage plan days from Dinesh_Weaving_Master.dbo.cloth_wf
 * (cumulative days from PO date) without altering Target Delivery (Pcom_dt).
 */
function applyClothWfPlanDays(r) {
  const span = (r.refdt && r.Pcom_dt) ? diffDays(r.Pcom_dt, r.refdt) : 0;
  r.Prty_comp_dt = span;

  const dGrey = Number(r.WF_GREYYARN) || 0;
  const dDyed = Number(r.WF_DYEDYARN) || 0;
  const dWarp = Number(r.WF_WARPINGANDSIZING) || 0;
  const dWeav = Number(r.WF_WEAVING) || 0;
  const dGinsp = Number(r.WF_GINSPECTION) || 0;
  const dProc = (Number(r.WF_PROCESSING) || 0) + (Number(r.WF_FINISHING) || 0);
  const dInsp = Number(r.WF_INSPECTION) || 0;
  const dDisp = Number(r.WF_DISPATCH) || 0;

  r.Yarn_Rec_D = dGrey;
  r.Dyed_Yarn_D = r.Yarn_Rec_D + dDyed;
  r.Warp_Recround_D = r.Dyed_Yarn_D + dWarp;
  r.Weaving_Rec_D = r.Warp_Recround_D + dWeav;
  r.Grige_insp_D = r.Weaving_Rec_D + dGinsp;
  r.Process_Rec_D = r.Grige_insp_D + dProc;
  r.Final_Insp_D = r.Process_Rec_D + dInsp;
  const totalWfDays = r.Final_Insp_D + dDisp;
  r.Total_Days = r.WF_DESIGNNO ? totalWfDays : span;
  r.Dispatch_D = (r.WF_DESIGNNO && totalWfDays > 0) ? totalWfDays : span;
  r.Dispatch_Plan = (r.WF_DESIGNNO && totalWfDays > 0) ? null : r.Pcom_dt;
}

function mergeStageMapsIntoRow(r, maps) {
  const dn = (r.Designno || '').trim();
  const ynrc = maps.ynrc.get(dn);
  const yndl = maps.yndl.get(dn);
  const wrrc = maps.wrrc.get(dn);
  const vinw = maps.vinw.get(dn);
  const pdly = maps.pdly.get(dn);
  const finw = maps.finw.get(dn);
  const inpw = maps.inpw.get(dn);
  const vord = maps.vord.get(dn);
  const warp = maps.warp.get(dn);
  const dsrq = maps.dsrq.get(dn);

  return {
    ...r,
    V_ord: vord ? vord.V_Ord : 0,
    Warp_Mtr: warp ? warp.Warp_Mtr : 0,
    YNREQ: dsrq ? dsrq.Yarn_Kg : 0,
    YDLQ: yndl ? yndl.YDLQ : 0,
    YDLDt: yndl ? yndl.YDLDt : null,
    YRCQ: ynrc ? ynrc.YRCQ : 0,
    YRCDt: ynrc ? ynrc.YRCDt : null,
    WRC: wrrc ? wrrc.WRC : 0,
    WRDt: wrrc ? wrrc.WRDT : null,
    VRC: vinw ? vinw.VRC : 0,
    VRDT: vinw ? vinw.VRDT : null,
    PDL: pdly ? pdly.PDL : 0,
    PDT: pdly ? pdly.PDT : null,
    FRC: finw ? finw.FRC : 0,
    FDT: finw ? finw.Fdt : null,
    PAMtr: inpw ? inpw.PAMtr : null,
    Chkdt: inpw ? inpw.Chkdt : null
  };
}

/**
 * Fetch matching orders from BuyOrd_Posting + Cloth_GRA + cloth_wf (NO 11-table view scan!)
 */
async function fetchMatchedBaseRows(filters = {}, forceRefresh = false) {
  const cacheKey = getOrdersCacheKey(filters);
  const forceKey = `force:${cacheKey}`;
  if (!forceRefresh) {
    const hit = baseRowsCache.get(cacheKey);
    if (hit && (Date.now() - hit.ts <= BASE_CACHE_TTL_MS)) {
      return hit.rows;
    }
    if (baseRowsInflight.has(cacheKey)) {
      return baseRowsInflight.get(cacheKey);
    }
  } else if (baseRowsInflight.has(forceKey)) {
    return baseRowsInflight.get(forceKey);
  }

  const run = async () => {
    const t0 = Date.now();
    const { isOrderNoSearch, isDesignQuery, isDesignNoSearch } = buildBaseConditions(filters, null);
    const dateType = String(filters.dateType || 'both').trim().toLowerCase();
    const hasDates = !isOrderNoSearch && !isDesignQuery && !isDesignNoSearch && (filters.fromDate || filters.toDate);

    let spanDays = Infinity;
    if (hasDates && filters.fromDate && filters.toDate) {
      spanDays = Math.abs(diffDays(new Date(filters.toDate), new Date(filters.fromDate)));
    }

    const baseSelectCols = `
      BP.refno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, BP.pnam, BP.Qlty, BP.Patten, BP.Party_Style, BP.Designno, BP.qty,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Tolerance AS tolerance,
      BP.Fabric_type, BP.Merchandiser,
      LTRIM(RTRIM(ISNULL(BP.Order_by, ''))) AS orderTakenBy,
      WF.DESIGNNO AS WF_DESIGNNO,
      WF.GREYYARN AS WF_GREYYARN,
      WF.DYEDYARN AS WF_DYEDYARN,
      WF.WARPINGANDSIZING AS WF_WARPINGANDSIZING,
      WF.WEAVING AS WF_WEAVING,
      WF.GINSPECTION AS WF_GINSPECTION,
      WF.PROCESSING AS WF_PROCESSING,
      WF.FINISHING AS WF_FINISHING,
      WF.INSPECTION AS WF_INSPECTION,
      WF.DISPATCH AS WF_DISPATCH
    `;

    let rows = [];

    if (!hasDates || dateType === 'po' || dateType === 'target') {
      const dateCol = !hasDates ? null : (dateType === 'target' ? 'BP.Prty_comp_dt' : 'BP.refdt');
      const { conditions, params } = buildBaseConditions(filters, dateCol);
      const bpSql = `
        SELECT ${baseSelectCols}
        FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
        LEFT OUTER JOIN Dinesh_Weaving_Master.dbo.cloth_wf WF ON LTRIM(RTRIM(WF.DESIGNNO)) = LTRIM(RTRIM(BP.Designno))
        WHERE ${conditions.join(' AND ')}
        ORDER BY BP.refno DESC;
      `;
      rows = await executeReadOnlyQuery(bpSql, params);

      // Attach GRA totals ONLY for the matched DesignNos (parameterized chunks)
      const uniqueDns = Array.from(new Set(rows.map(r => (r.Designno || '').trim()).filter(Boolean)));
      if (uniqueDns.length > 0 && uniqueDns.length <= 1200) {
        const graRows = await queryByDesignChunks(
          uniqueDns,
          ph => `SELECT Designno AS DN, SUM(Mtr) AS GRAQt, MAX(GRADt) AS GRADT FROM dbo.Cloth_GRA WHERE Designno IN (${ph}) GROUP BY Designno`
        );
        const graMap = new Map(graRows.map(g => [(g.DN || '').trim(), g]));
        rows.forEach(r => {
          const g = graMap.get((r.Designno || '').trim());
          r.GRAQt = g ? Number(g.GRAQt) || 0 : 0;
          r.GRADT = g ? g.GRADT : null;
        });
      } else if (uniqueDns.length > 1200) {
        const graAll = await executeReadOnlyQuery('SELECT Designno AS DN, SUM(Mtr) AS GRAQt, MAX(GRADt) AS GRADT FROM dbo.Cloth_GRA GROUP BY Designno');
        const graMap = new Map(graAll.map(g => [(g.DN || '').trim(), g]));
        rows.forEach(r => {
          const g = graMap.get((r.Designno || '').trim());
          r.GRAQt = g ? Number(g.GRAQt) || 0 : 0;
          r.GRADT = g ? g.GRADT : null;
        });
      }
    } else if (spanDays <= 62) {
      // Fast 2-step pre-filter for Today / Week / Month (both or dispatch)
      const { conditions: nonDateConds, params: baseParams } = buildBaseConditions(filters, null);
      const hasFrom = Boolean(filters.fromDate);
      const hasTo = Boolean(filters.toDate);
      const graWhere = [];
      const graParams = {};
      if (hasFrom) { graWhere.push('GRADt >= @gf'); graParams.gf = filters.fromDate; }
      if (hasTo) { graWhere.push('GRADt <= @gt'); graParams.gt = filters.toDate + ' 23:59:59'; }

      const poTask = (dateType === 'both')
        ? (() => {
            const { conditions: poConds, params: poParams } = buildBaseConditions(filters, 'BP.refdt');
            return executeReadOnlyQuery(`
              SELECT ${baseSelectCols}
              FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
              LEFT OUTER JOIN Dinesh_Weaving_Master.dbo.cloth_wf WF ON LTRIM(RTRIM(WF.DESIGNNO)) = LTRIM(RTRIM(BP.Designno))
              WHERE ${poConds.join(' AND ')}
              ORDER BY BP.refno DESC;
            `, poParams);
          })()
        : Promise.resolve([]);

      const graCandTask = executeReadOnlyQuery(
        `SELECT DISTINCT Designno FROM dbo.Cloth_GRA WHERE ${graWhere.join(' AND ')}`,
        graParams
      );

      const [poRows, graCands] = await Promise.all([poTask, graCandTask]);
      const seenKeys = new Set(poRows.map(r => `${r.refno}|${(r.Designno || '').trim()}`));
      const poDesignSet = new Set(poRows.map(r => (r.Designno || '').trim()).filter(Boolean));
      const extraDns = graCands.map(g => (g.Designno || '').trim()).filter(dn => dn && !poDesignSet.has(dn));

      let extraRows = [];
      if (extraDns.length > 0 && extraDns.length <= 1200) {
        extraRows = await queryByDesignChunks(extraDns, (ph) => `
          SELECT ${baseSelectCols}
          FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
          LEFT OUTER JOIN Dinesh_Weaving_Master.dbo.cloth_wf WF ON LTRIM(RTRIM(WF.DESIGNNO)) = LTRIM(RTRIM(BP.Designno))
          WHERE ${nonDateConds.join(' AND ')} AND BP.Designno IN (${ph})
        `, baseParams);
      } else if (extraDns.length > 1200) {
        const allCandBp = await executeReadOnlyQuery(`
          SELECT ${baseSelectCols}
          FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
          LEFT OUTER JOIN Dinesh_Weaving_Master.dbo.cloth_wf WF ON LTRIM(RTRIM(WF.DESIGNNO)) = LTRIM(RTRIM(BP.Designno))
          WHERE ${nonDateConds.join(' AND ')}
        `, baseParams);
        const extraSet = new Set(extraDns);
        extraRows = allCandBp.filter(r => extraSet.has((r.Designno || '').trim()));
      }

      const merged = [...poRows];
      for (const er of extraRows) {
        const k = `${er.refno}|${(er.Designno || '').trim()}`;
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          merged.push(er);
        }
      }

      const allDns = Array.from(new Set(merged.map(r => (r.Designno || '').trim()).filter(Boolean)));
      const graRows = allDns.length > 0 && allDns.length <= 1200
        ? await queryByDesignChunks(allDns, ph => `SELECT Designno AS DN, SUM(Mtr) AS GRAQt, MAX(GRADt) AS GRADT FROM dbo.Cloth_GRA WHERE Designno IN (${ph}) GROUP BY Designno`)
        : (allDns.length > 1200 ? await executeReadOnlyQuery('SELECT Designno AS DN, SUM(Mtr) AS GRAQt, MAX(GRADt) AS GRADT FROM dbo.Cloth_GRA GROUP BY Designno') : []);
      const graMap = new Map(graRows.map(g => [(g.DN || '').trim(), g]));

      const fBound = hasFrom ? toDateOnly(filters.fromDate) : null;
      const tBound = hasTo ? toDateOnly(filters.toDate) : null;
      rows = merged.filter(r => {
        const dn = (r.Designno || '').trim();
        const g = graMap.get(dn);
        r.GRAQt = g ? Number(g.GRAQt) || 0 : 0;
        r.GRADT = g ? g.GRADT : null;

        const poDt = toDateOnly(r.refdt);
        const gradtDt = toDateOnly(r.GRADT);
        const matchPo = dateType === 'both' && poDt && (!fBound || poDt >= fBound) && (!tBound || poDt <= tBound);
        const matchDisp = gradtDt && (!fBound || gradtDt >= fBound) && (!tBound || gradtDt <= tBound);
        return matchPo || matchDisp;
      }).sort((a, b) => (Number(b.refno) || 0) - (Number(a.refno) || 0));
    } else {
      // Wide range (> 62 days, e.g. Year) with dispatch/both filter
      const { conditions, params } = buildBaseConditions(filters, null);
      const hasFrom = Boolean(filters.fromDate);
      const hasTo = Boolean(filters.toDate);
      if (hasFrom) params.fromDate = filters.fromDate;
      if (hasTo) params.toDate = filters.toDate + ' 23:59:59';
      const range = (col) => hasFrom && hasTo ? `(${col} >= @fromDate AND ${col} <= @toDate)` : (hasFrom ? `(${col} >= @fromDate)` : `(${col} <= @toDate)`);
      const dateCond = dateType === 'dispatch' ? range('GRA.GRADT') : `(${range('BP.refdt')} OR ${range('GRA.GRADT')})`;
      conditions.push(dateCond);

      rows = await executeReadOnlyQuery(`
        SELECT ${baseSelectCols}, ISNULL(GRA.GRAQt, 0) AS GRAQt, GRA.GRADT
        FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
        LEFT OUTER JOIN (
          SELECT Designno, SUM(Mtr) AS GRAQt, MAX(GRADt) AS GRADT
          FROM dbo.Cloth_GRA
          GROUP BY Designno
        ) GRA ON GRA.Designno = BP.Designno
        LEFT OUTER JOIN Dinesh_Weaving_Master.dbo.cloth_wf WF ON LTRIM(RTRIM(WF.DESIGNNO)) = LTRIM(RTRIM(BP.Designno))
        WHERE ${conditions.join(' AND ')}
        ORDER BY BP.refno DESC;
      `, params);
    }

    // Compute cumulative plan days from Dinesh_Weaving_Master.dbo.cloth_wf
    for (const r of rows) {
      applyClothWfPlanDays(r);
    }

    const dbMs = Date.now() - t0;
    if (baseRowsCache.size > 40) baseRowsCache.delete(baseRowsCache.keys().next().value);
    const payload = { rows, dbMs };
    baseRowsCache.set(cacheKey, { rows: payload, ts: Date.now() });
    return payload;
  };

  const p = run().finally(() => {
    if (baseRowsInflight.get(cacheKey) === p) baseRowsInflight.delete(cacheKey);
    if (forceRefresh && baseRowsInflight.get(forceKey) === p) baseRowsInflight.delete(forceKey);
  });
  baseRowsInflight.set(cacheKey, p);
  if (forceRefresh) baseRowsInflight.set(forceKey, p);
  return p;
}

/**
 * Fetch intermediate stage tables ONLY for matched DesignNos (concurrency-bounded to avoid contention)
 */
async function loadGlobalStageMapsSnapshot(forceRefresh = false) {
  return fetchWithDedupe('otd:stageMaps:all', STAGE_MAPS_FRESH_MS, STAGE_MAPS_STALE_MS, async () => {
    const maps = {
      ynrc: new Map(), yndl: new Map(), wrrc: new Map(), vinw: new Map(), pdly: new Map(),
      finw: new Map(), inpw: new Map(), vord: new Map(), warp: new Map(), dsrq: new Map()
    };
    const tasks = [
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, SUM(qty) AS YRCQ, MAX(Dcdt) AS YRCDt FROM dbo.Yarn_Received GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.ynrc.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, SUM(qty) AS YDLQ, MAX(Dcdt) AS YDLDt FROM dbo.Yarn_Delivery WHERE Delivery_Type = 'Dyeing' GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.yndl.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT SPNo AS DN, SUM(TotSizMtr) AS WRC, MAX(SetDt) AS WRDT FROM dbo.Sizing_SetRepHead GROUP BY SPNo`)
        .then(rs => rs.forEach(r => maps.wrrc.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, SUM(Mtr) AS VRC, MAX(Inwdt) AS VRDT FROM dbo.Vendor_Cloth_Inw GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.vinw.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, SUM(Mtr) AS PDL, MAX(Dcdt) AS PDT FROM dbo.Cloth_Delivery GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.pdly.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, SUM(TMtr) AS FRC, MAX(Dcdt) AS Fdt FROM ${CLOTH_PUR_INW_FAST_SQL} cfi GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.finw.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, SUM(okmtr) AS PAMtr, MAX(chkdt) AS Chkdt FROM dbo.Cloth_Inw_Chk GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.inpw.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT DesignNo AS DN, ISNULL(SUM(Order_Mtr), 0) AS V_Ord FROM dbo.Vendor_Order GROUP BY DesignNo`)
        .then(rs => rs.forEach(r => maps.vord.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT Designno AS DN, MAX(Warp_Mtr) AS Warp_Mtr FROM dbo.Cloth_Design GROUP BY Designno`)
        .then(rs => rs.forEach(r => maps.warp.set((r.DN || '').trim(), r))),
      () => executeReadOnlyQuery(`SELECT Designno AS DN, SUM(Req_kg) AS Yarn_Kg FROM Dinesh_Weaving_Master.dbo.Design_Req GROUP BY Designno`)
        .then(rs => rs.forEach(r => maps.dsrq.set((r.DN || '').trim(), r)))
    ];
    await runWithConcurrency(tasks, 5);
    return maps;
  }, forceRefresh);
}

async function fetchStageMapsForDesigns(designNos) {
  const uniqueDns = Array.from(new Set(designNos.filter(Boolean)));
  const emptyMaps = {
    ynrc: new Map(), yndl: new Map(), wrrc: new Map(), vinw: new Map(), pdly: new Map(),
    finw: new Map(), inpw: new Map(), vord: new Map(), warp: new Map(), dsrq: new Map()
  };
  if (uniqueDns.length === 0) return emptyMaps;

  // Fast path: reuse shared global snapshot for 0ms lookup across ANY filter combo
  if (getCached('otd:stageMaps:all', STAGE_MAPS_STALE_MS) || uniqueDns.length > 200) {
    const snap = await loadGlobalStageMapsSnapshot(false);
    return snap.data;
  }

  const maps = emptyMaps;
  const tasks = [
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, SUM(qty) AS YRCQ, MAX(Dcdt) AS YRCDt FROM dbo.Yarn_Received WHERE DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.ynrc.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, SUM(qty) AS YDLQ, MAX(Dcdt) AS YDLDt FROM dbo.Yarn_Delivery WHERE Delivery_Type = 'Dyeing' AND DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.yndl.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT SPNo AS DN, SUM(TotSizMtr) AS WRC, MAX(SetDt) AS WRDT FROM dbo.Sizing_SetRepHead WHERE SPNo IN (${ph}) GROUP BY SPNo`)
      .then(rs => rs.forEach(r => maps.wrrc.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, SUM(Mtr) AS VRC, MAX(Inwdt) AS VRDT FROM dbo.Vendor_Cloth_Inw WHERE DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.vinw.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, SUM(Mtr) AS PDL, MAX(Dcdt) AS PDT FROM dbo.Cloth_Delivery WHERE DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.pdly.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, SUM(TMtr) AS FRC, MAX(Dcdt) AS Fdt FROM ${CLOTH_PUR_INW_FAST_SQL} cfi WHERE DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.finw.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, SUM(okmtr) AS PAMtr, MAX(chkdt) AS Chkdt FROM dbo.Cloth_Inw_Chk WHERE DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.inpw.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT DesignNo AS DN, ISNULL(SUM(Order_Mtr), 0) AS V_Ord FROM dbo.Vendor_Order WHERE DesignNo IN (${ph}) GROUP BY DesignNo`)
      .then(rs => rs.forEach(r => maps.vord.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT Designno AS DN, MAX(Warp_Mtr) AS Warp_Mtr FROM dbo.Cloth_Design WHERE Designno IN (${ph}) GROUP BY Designno`)
      .then(rs => rs.forEach(r => maps.warp.set((r.DN || '').trim(), r))),
    () => queryByDesignChunks(uniqueDns, ph => `SELECT Designno AS DN, SUM(Req_kg) AS Yarn_Kg FROM Dinesh_Weaving_Master.dbo.Design_Req WHERE Designno IN (${ph}) GROUP BY Designno`)
      .then(rs => rs.forEach(r => maps.dsrq.set((r.DN || '').trim(), r)))
  ];

  await runWithConcurrency(tasks, 5);
  return maps;
}

const STAGE_DC_SOURCES = [
  { stageId: 'greige_yarn',      table: 'dbo.Yarn_Delivery',     dnCol: 'DesignNo', qtyCol: 'qty',       dtCol: 'Dcdt',  extraWhere: "Delivery_Type = 'Dyeing' AND " },
  { stageId: 'dyed_yarn',        table: 'dbo.Yarn_Received',     dnCol: 'DesignNo', qtyCol: 'qty',       dtCol: 'Dcdt',  extraWhere: '' },
  { stageId: 'warp',             table: 'dbo.Sizing_SetRepHead', dnCol: 'SPNo',     qtyCol: 'TotSizMtr', dtCol: 'SetDt', extraWhere: '' },
  { stageId: 'weaving',          table: 'dbo.Vendor_Cloth_Inw',  dnCol: 'DesignNo', qtyCol: 'Mtr',       dtCol: 'Inwdt', extraWhere: '' },
  { stageId: 'processing_issue', table: 'dbo.Cloth_Delivery',    dnCol: 'DesignNo', qtyCol: 'Mtr',       dtCol: 'Dcdt',  extraWhere: '' },
  { stageId: 'finished_inward',  table: 'dbo.Cloth_Pur_Inw',     dnCol: 'DesignNo', qtyCol: 'TMtr',      dtCol: 'Dcdt',  extraWhere: '' },
  { stageId: 'inspection',       table: 'dbo.Cloth_Inw_Chk',     dnCol: 'DesignNo', qtyCol: 'okmtr',     dtCol: 'chkdt', extraWhere: '' },
  { stageId: 'dispatch',         table: 'dbo.Cloth_GRA',         dnCol: 'Designno', qtyCol: 'Mtr',       dtCol: 'GRADt', extraWhere: '' }
];

/**
 * Fetch per-day DC/inward entries for matched DesignNos (STRICT READ-ONLY)
 * Returns Map<designNo, Map<stageId, Array<{ dateMs: number, qty: number }>>>
 */
async function fetchStageDcTimelineForDesigns(designNos) {
  const uniqueDns = Array.from(new Set(designNos.filter(Boolean)));
  const dcByDesign = new Map();
  if (uniqueDns.length === 0) return dcByDesign;

  const ensureStageList = (dn, stageId) => {
    let stgMap = dcByDesign.get(dn);
    if (!stgMap) {
      stgMap = new Map();
      dcByDesign.set(dn, stgMap);
    }
    let arr = stgMap.get(stageId);
    if (!arr) {
      arr = [];
      stgMap.set(stageId, arr);
    }
    return arr;
  };

  const useFilteredIn = uniqueDns.length <= 900;
  const tasks = STAGE_DC_SOURCES.map(src => async () => {
    const rows = useFilteredIn
      ? await queryByDesignChunks(
          uniqueDns,
          ph => `SELECT ${src.dnCol} AS DN, CAST(${src.dtCol} AS DATE) AS dcDate, SUM(${src.qtyCol}) AS dcQty FROM ${src.table} WHERE ${src.extraWhere}${src.dnCol} IN (${ph}) AND ${src.dtCol} IS NOT NULL GROUP BY ${src.dnCol}, CAST(${src.dtCol} AS DATE) ORDER BY CAST(${src.dtCol} AS DATE) ASC`
        )
      : await executeReadOnlyQuery(
          `SELECT ${src.dnCol} AS DN, CAST(${src.dtCol} AS DATE) AS dcDate, SUM(${src.qtyCol}) AS dcQty FROM ${src.table} WHERE ${src.extraWhere}${src.dtCol} IS NOT NULL GROUP BY ${src.dnCol}, CAST(${src.dtCol} AS DATE)`
        );

    for (const r of rows) {
      const dn = (r.DN || '').trim();
      const dt = toDateOnly(r.dcDate);
      if (!dn || !dt) continue;
      ensureStageList(dn, src.stageId).push({
        dateMs: dt.getTime(),
        qty: Number(r.dcQty) || 0
      });
    }
  });

  await runWithConcurrency(tasks, 4);
  for (const stgMap of dcByDesign.values()) {
    for (const arr of stgMap.values()) {
      arr.sort((a, b) => a.dateMs - b.dateMs);
    }
  }
  return dcByDesign;
}

const MILESTONE_PCTS = [50, 100];

/**
 * Evaluate 50% / 100% time & DC checkpoints for each stage of an order
 */
function attachStageMilestones(order, dcStageMap = null, asOfDate = new Date()) {
  if (!order || !Array.isArray(order.stages)) return order;
  const asOfMs = toDateOnly(asOfDate).getTime();

  for (const stg of order.stages) {
    const dcEvents = (dcStageMap && dcStageMap.get(stg.stageId)) || [];
    const stagePlanDays = Number(stg.stagePlanDays) || 0;
    const stageEndDt = toDateOnly(stg.planDateRaw);
    const stageEndMs = stageEndDt ? stageEndDt.getTime() : null;
    const stageStartMs = stageEndMs !== null ? (stageEndMs - stagePlanDays * 86400000) : null;
    const stageActDt = toDateOnly(stg.actualDateRaw);
    const stageActMs = stageActDt ? stageActDt.getTime() : null;

    const dcUnit = (stg.stageId === 'greige_yarn' || stg.stageId === 'dyed_yarn') ? 'kg' : 'm';
    let effectiveTargetQty = 0;
    if (dcUnit === 'kg') {
      effectiveTargetQty = (stg.planQty !== null && Number(stg.planQty) > 0) ? Number(stg.planQty) : 0;
    } else if (stg.stageId === 'warp' || stg.stageId === 'weaving') {
      effectiveTargetQty = (stg.planQty !== null && Number(stg.planQty) > 0)
        ? Number(stg.planQty)
        : (Number(order.orderQty) > 0 ? Number(order.orderQty) : 0);
    } else {
      effectiveTargetQty = Number(order.orderQty) > 0
        ? Number(order.orderQty)
        : (stg.planQty !== null && Number(stg.planQty) > 0 ? Number(stg.planQty) : 0);
    }

    const totalDcQty = dcEvents.length > 0
      ? dcEvents.reduce((sum, e) => sum + e.qty, 0)
      : (Number(stg.actualQty) || 0);

    const dcProgressPct = effectiveTargetQty > 0
      ? Math.min(100, Math.floor((totalDcQty / effectiveTargetQty) * 100))
      : (stg.actualDateRaw ? 100 : 0);

    const milestones = MILESTONE_PCTS.map((pct) => {
      if (stg.isNotApplicable) {
        return { pct, dayOffset: 0, dueDate: '-', dueDateRaw: null, unit: dcUnit, expectedQty: 0, actualQtyAtPoint: 0, actualPctAtPoint: 0, status: 'NA' };
      }
      if (stg.isBypassed) {
        return { pct, dayOffset: 0, dueDate: '-', dueDateRaw: null, unit: dcUnit, expectedQty: 0, actualQtyAtPoint: 0, actualPctAtPoint: 0, status: 'SKIPPED' };
      }

      const dayOffset = Number(((stagePlanDays * pct) / 100).toFixed(1));
      const dueExactMs = stageStartMs !== null ? (stageStartMs + dayOffset * 86400000) : null;
      const dueDtOnly = dueExactMs !== null ? toDateOnly(new Date(dueExactMs)) : null;
      const dueDtMs = dueDtOnly ? dueDtOnly.getTime() : null;
      const expectedQty = effectiveTargetQty > 0 ? Number(((effectiveTargetQty * pct) / 100).toFixed(2)) : 0;

      let cumQty = 0;
      if (dcEvents.length > 0 && dueExactMs !== null) {
        for (const ev of dcEvents) {
          if (ev.dateMs <= dueExactMs) cumQty += ev.qty;
          else break;
        }
      } else if (dcEvents.length === 0 && stageActMs !== null && dueDtMs !== null && stageActMs <= dueDtMs) {
        cumQty = Number(stg.actualQty) || 0;
      }

      const actualQtyAtPoint = Number(cumQty.toFixed(2));
      // Floor percentage so 2499/5000 never rounds up to 50% — green only when exact split qty reached
      const actualPctAtPoint = effectiveTargetQty > 0
        ? Math.min(100, Math.floor((cumQty / effectiveTargetQty) * 100))
        : (stageActMs !== null && dueDtMs !== null && stageActMs <= dueDtMs ? 100 : 0);

      const isMet = effectiveTargetQty > 0
        ? (cumQty + 1e-6 >= expectedQty)
        : (stageActMs !== null && dueDtMs !== null && stageActMs <= dueDtMs);

      let mStatus = 'PENDING';
      if (isMet) {
        mStatus = 'GREEN';
      } else if (
        (stageActMs !== null && effectiveTargetQty > 0) ||
        (dueDtMs !== null && (asOfMs > dueDtMs || (stageActMs !== null && stageActMs > dueDtMs)))
      ) {
        mStatus = 'RED';
      }

      return {
        pct,
        dayOffset,
        dueDate: formatDate(dueDtOnly),
        dueDateRaw: dueDtOnly ? dueDtOnly.toISOString() : null,
        unit: dcUnit,
        expectedQty,
        actualQtyAtPoint,
        actualPctAtPoint,
        status: mStatus
      };
    });

    stg.dcUnit = dcUnit;
    stg.dcTargetQty = Number(effectiveTargetQty.toFixed(2));
    stg.dcTotalQty = Number(totalDcQty.toFixed(2));
    stg.dcProgressPct = dcProgressPct;
    stg.stagePlanStartDate = stageStartMs !== null ? formatDate(toDateOnly(new Date(stageStartMs))) : '-';
    stg.milestones = milestones;
  }

  return order;
}

/**
 * Aggregate KPIs, Delivery Distribution, Order Taken By, Monthly Trend, Party, Merch, Fabric from order list
 */
function buildSummaryAggregates(orders, filters) {
  const lightOrders = setCachedProcessedOrders(getOrdersCacheKey(filters), orders);

  const totalOrders = orders.length;
  let earlyCompleted = 0;
  let onTimeCompleted = 0;
  let delayedCompleted = 0;
  let pendingOrders = 0;
  let overdueOrders = 0;

  const monthlyTrendMap = {};
  const partyMap = {};
  const merchandiserMap = {};
  const orderTakenByMap = {};
  const orderSizeStats = {
    bulkCount: 0, sample1Count: 0, sample2Count: 0, sampleCount: 0,
    bulkMeters: 0, sample1Meters: 0, sample2Meters: 0, sampleMeters: 0
  };
  const fabricMap = {};

  for (const order of orders) {
    if (order.orderStatus === 'EARLY') earlyCompleted++;
    else if (order.orderStatus === 'ON TIME') onTimeCompleted++;
    else if (order.orderStatus === 'DELAYED') delayedCompleted++;
    else if (order.orderStatus === 'OVERDUE') { overdueOrders++; pendingOrders++; }
    else pendingOrders++;

    const monthKey = order.poDateRaw ? order.poDateRaw.substring(0, 7) : 'Unknown';
    if (!monthlyTrendMap[monthKey]) {
      monthlyTrendMap[monthKey] = { month: monthKey, total: 0, early: 0, onTime: 0, delayed: 0, pending: 0 };
    }
    monthlyTrendMap[monthKey].total++;
    if (order.orderStatus === 'EARLY') monthlyTrendMap[monthKey].early++;
    else if (order.orderStatus === 'ON TIME') monthlyTrendMap[monthKey].onTime++;
    else if (order.orderStatus === 'DELAYED') monthlyTrendMap[monthKey].delayed++;
    else monthlyTrendMap[monthKey].pending++;

    const accumulate = (mapObj, key, keyProp) => {
      if (!mapObj[key]) {
        mapObj[key] = { [keyProp]: key, totalOrders: 0, completed: 0, early: 0, onTime: 0, delayed: 0, pending: 0, totalDelayDays: 0, delayedCount: 0 };
      }
      const item = mapObj[key];
      item.totalOrders++;
      if (order.orderStatus === 'EARLY') { item.early++; item.completed++; }
      else if (order.orderStatus === 'ON TIME') { item.onTime++; item.completed++; }
      else if (order.orderStatus === 'DELAYED') {
        item.delayed++; item.completed++;
        item.totalDelayDays += order.orderDelayDays;
        item.delayedCount++;
      } else {
        item.pending++;
      }
    };

    accumulate(partyMap, order.partyName || 'Unspecified', 'partyName');
    accumulate(merchandiserMap, order.merchandiser || 'Unassigned', 'merchandiser');
    accumulate(fabricMap, order.fabricType || 'Standard', 'fabricType');

    const sizeCat = getOrderSizeCategory(order.orderQty);
    if (sizeCat === 'BULK') {
      orderSizeStats.bulkCount++;
      orderSizeStats.bulkMeters += order.orderQty;
    } else if (sizeCat === 'SAMPLE2') {
      orderSizeStats.sample2Count++;
      orderSizeStats.sample2Meters += order.orderQty;
      orderSizeStats.sampleCount++;
      orderSizeStats.sampleMeters += order.orderQty;
    } else {
      orderSizeStats.sample1Count++;
      orderSizeStats.sample1Meters += order.orderQty;
      orderSizeStats.sampleCount++;
      orderSizeStats.sampleMeters += order.orderQty;
    }

    const otbName = getOrderTakenByGroup(order.orderTakenBy);
    if (!orderTakenByMap[otbName]) {
      orderTakenByMap[otbName] = {
        name: otbName, orderTakenBy: otbName, totalOrders: 0, totalQty: 0,
        bulkCount: 0, sample1Count: 0, sample2Count: 0, sampleCount: 0,
        bulkQty: 0, sample1Qty: 0, sample2Qty: 0, sampleQty: 0,
        completed: 0, early: 0, onTime: 0, delayed: 0, pending: 0, totalDelayDays: 0, delayedCount: 0
      };
    }
    const otb = orderTakenByMap[otbName];
    otb.totalOrders++;
    otb.totalQty += order.orderQty;
    if (sizeCat === 'BULK') {
      otb.bulkCount++; otb.bulkQty += order.orderQty;
    } else if (sizeCat === 'SAMPLE2') {
      otb.sample2Count++; otb.sample2Qty += order.orderQty;
      otb.sampleCount++; otb.sampleQty += order.orderQty;
    } else {
      otb.sample1Count++; otb.sample1Qty += order.orderQty;
      otb.sampleCount++; otb.sampleQty += order.orderQty;
    }
    if (order.orderStatus === 'EARLY') { otb.early++; otb.completed++; }
    else if (order.orderStatus === 'ON TIME') { otb.onTime++; otb.completed++; }
    else if (order.orderStatus === 'DELAYED') { otb.delayed++; otb.completed++; otb.totalDelayDays += order.orderDelayDays; otb.delayedCount++; }
    else otb.pending++;
  }

  const finalizePerf = (list, pctKey = 'delayPct') => list.map(item => ({
    ...item,
    onTimePct: item.completed > 0 ? Number(((item.onTime + item.early) / item.completed * 100).toFixed(1)) : 0,
    [pctKey]: item.completed > 0 ? Number((item.delayed / item.completed * 100).toFixed(1)) : 0,
    avgDelay: item.delayedCount > 0 ? Number((item.totalDelayDays / item.delayedCount).toFixed(1)) : 0
  })).sort((a, b) => b.totalOrders - a.totalOrders);

  const totalCompleted = earlyCompleted + onTimeCompleted + delayedCompleted;
  return {
    kpis: {
      totalOrders,
      totalCompleted,
      earlyCompleted,
      onTimeCompleted,
      delayedCompleted,
      pendingOrders,
      overdueOrders,
      onTimePct: totalCompleted > 0 ? Number(((onTimeCompleted + earlyCompleted) / totalCompleted * 100).toFixed(1)) : 0,
      strictOnTimePct: totalCompleted > 0 ? Number((onTimeCompleted / totalCompleted * 100).toFixed(1)) : 0,
      earlyPct: totalCompleted > 0 ? Number((earlyCompleted / totalCompleted * 100).toFixed(1)) : 0,
      delayPct: totalCompleted > 0 ? Number((delayedCompleted / totalCompleted * 100).toFixed(1)) : 0
    },
    deliveryDistribution: { early: earlyCompleted, onTime: onTimeCompleted, delayed: delayedCompleted, pending: pendingOrders, overdue: overdueOrders },
    monthlyTrend: Object.values(monthlyTrendMap).sort((a, b) => a.month.localeCompare(b.month)),
    orderTakenByDistribution: finalizePerf(Object.values(orderTakenByMap)).map(o => ({
      ...o,
      orderSharePct: totalOrders > 0 ? Number((o.totalOrders / totalOrders * 100).toFixed(1)) : 0
    })),
    orderSizeDistribution: {
      bulkCount: orderSizeStats.bulkCount,
      sample1Count: orderSizeStats.sample1Count,
      sample2Count: orderSizeStats.sample2Count,
      sampleCount: orderSizeStats.sampleCount,
      bulkMeters: Math.round(orderSizeStats.bulkMeters),
      sample1Meters: Math.round(orderSizeStats.sample1Meters),
      sample2Meters: Math.round(orderSizeStats.sample2Meters),
      sampleMeters: Math.round(orderSizeStats.sampleMeters),
      bulkPct: totalOrders > 0 ? Number((orderSizeStats.bulkCount / totalOrders * 100).toFixed(1)) : 0,
      sample1Pct: totalOrders > 0 ? Number((orderSizeStats.sample1Count / totalOrders * 100).toFixed(1)) : 0,
      sample2Pct: totalOrders > 0 ? Number((orderSizeStats.sample2Count / totalOrders * 100).toFixed(1)) : 0,
      samplePct: totalOrders > 0 ? Number((orderSizeStats.sampleCount / totalOrders * 100).toFixed(1)) : 0
    },
    partyPerformance: finalizePerf(Object.values(partyMap)).slice(0, 30),
    merchandiserPerformance: finalizePerf(Object.values(merchandiserMap)),
    fabricPerformance: finalizePerf(Object.values(fabricMap), 'delayedPct'),
    ordersList: lightOrders.slice(0, 150),
    initialOrders: {
      success: true,
      statusFilter: 'ALL',
      total: lightOrders.length,
      page: 1,
      limit: 100,
      totalPages: Math.ceil(lightOrders.length / 100) || 1,
      orders: lightOrders.slice(0, 100)
    }
  };
}

/**
 * Aggregate Stage Performance, Critical Delays, and Upcoming Pending Stages
 */
function buildStageAggregates(processedOrders) {
  const stageStatsMap = {};
  for (const cfg of STAGE_CONFIG) {
    stageStatsMap[cfg.id] = {
      stageId: cfg.id, stageName: cfg.name, shortName: cfg.shortName,
      totalApplicable: 0, completed: 0, early: 0, onTime: 0, delayed: 0,
      pending: 0, overdue: 0, totalDelayDays: 0, delayedCount: 0, avgDelayDays: 0
    };
  }
  const criticalDelays = [];
  const upcomingPending = [];

  for (const order of processedOrders) {
    for (const stg of order.stages) {
      if (stg.isNotApplicable || stg.isBypassed) continue;
      const sStat = stageStatsMap[stg.stageId];
      if (!sStat) continue;

      sStat.totalApplicable++;
      if (stg.actualDateRaw && !stg.isPartialDispatch) {
        sStat.completed++;
        if (stg.status === 'EARLY') sStat.early++;
        else if (stg.status === 'ON TIME') sStat.onTime++;
        else if (stg.status === 'DELAYED') {
          sStat.delayed++;
          sStat.totalDelayDays += stg.delayDays;
          sStat.delayedCount++;
        }
      } else {
        sStat.pending++;
        if (stg.status === 'OVERDUE') sStat.overdue++;
      }

      if (stg.delayDays > 0) {
        criticalDelays.push({
          orderNo: order.orderNo, designNo: order.designNo, partyName: order.partyName,
          merchandiser: order.merchandiser, orderTakenBy: order.orderTakenBy, fabricType: order.fabricType,
          stageName: stg.stageName, planDate: stg.planDate, actualDate: stg.actualDate,
          delayDays: stg.delayDays, status: stg.status, isOrderLevel: false
        });
      }

      if (!stg.actualDateRaw) {
        const stageOrder = STAGE_CONFIG.findIndex(s => s.id === stg.stageId);
        upcomingPending.push({
          orderNo: order.orderNo, designNo: order.designNo, partyName: order.partyName,
          merchandiser: order.merchandiser, orderTakenBy: order.orderTakenBy, fabricType: order.fabricType,
          stageId: stg.stageId, stageName: stg.stageName, shortName: stg.shortName,
          stageOrder: stageOrder >= 0 ? stageOrder : 99,
          planDate: stg.planDate, overdueDays: stg.overdueDays, daysRemaining: stg.daysRemaining, status: stg.status
        });
      }
    }

    if (order.orderDelayDays > 0) {
      criticalDelays.push({
        orderNo: order.orderNo, designNo: order.designNo, partyName: order.partyName,
        merchandiser: order.merchandiser, orderTakenBy: order.orderTakenBy, fabricType: order.fabricType,
        stageName: 'DISPATCH', planDate: order.partyDeliveryPlan, actualDate: order.deliveryActualDate,
        delayDays: order.orderDelayDays, status: order.orderStatus, isOrderLevel: true
      });
    }
  }

  criticalDelays.sort((a, b) => b.delayDays - a.delayDays);
  upcomingPending.sort((a, b) => {
    if (a.status === 'OVERDUE' && b.status !== 'OVERDUE') return -1;
    if (a.status !== 'OVERDUE' && b.status === 'OVERDUE') return 1;
    if (a.status === 'OVERDUE' && b.status === 'OVERDUE') return b.overdueDays - a.overdueDays;
    return a.daysRemaining - b.daysRemaining;
  });

  return {
    stagePerformance: Object.values(stageStatsMap).map(s => ({
      ...s,
      avgDelayDays: s.delayedCount > 0 ? Number((s.totalDelayDays / s.delayedCount).toFixed(1)) : 0
    })),
    criticalDelays: criticalDelays.slice(0, 100),
    upcomingPending: upcomingPending.slice(0, 500)
  };
}

/**
 * Progressive Endpoint 1: Fast Summary KPIs, Charts, Party/Merch/Fabric & Master Orders
 */
async function getDashboardSummary(filters = {}, forceRefresh = false) {
  const { rows, dbMs } = await fetchMatchedBaseRows(filters, forceRefresh);
  const asOfDate = new Date();
  const summaryOrders = rows.map(r => processSummaryRow(r, asOfDate));
  return {
    dbMs,
    ...buildSummaryAggregates(summaryOrders, filters)
  };
}

/**
 * Progressive Endpoint 2: Stage-Wise Breakdown, Critical Delays & Upcoming Pending
 */
async function getDashboardStages(filters = {}, forceRefresh = false) {
  const { rows } = await fetchMatchedBaseRows(filters, forceRefresh);
  const t0 = Date.now();
  const maps = await fetchStageMapsForDesigns(rows.map(r => (r.Designno || '').trim()));
  const stageDbMs = Date.now() - t0;
  const asOfDate = new Date();

  const stageOrders = rows.map(r => {
    const dn = (r.Designno || '').trim();
    const ynrc = maps.ynrc.get(dn);
    const yndl = maps.yndl.get(dn);
    const wrrc = maps.wrrc.get(dn);
    const vinw = maps.vinw.get(dn);
    const pdly = maps.pdly.get(dn);
    const finw = maps.finw.get(dn);
    const inpw = maps.inpw.get(dn);
    const vord = maps.vord.get(dn);
    const warp = maps.warp.get(dn);
    const dsrq = maps.dsrq.get(dn);

    return processOrderRow({
      ...r,
      V_ord: vord ? vord.V_Ord : 0,
      Warp_Mtr: warp ? warp.Warp_Mtr : 0,
      YNREQ: dsrq ? dsrq.Yarn_Kg : 0,
      YDLQ: yndl ? yndl.YDLQ : 0,
      YDLDt: yndl ? yndl.YDLDt : null,
      YRCQ: ynrc ? ynrc.YRCQ : 0,
      YRCDt: ynrc ? ynrc.YRCDt : null,
      WRC: wrrc ? wrrc.WRC : 0,
      WRDt: wrrc ? wrrc.WRDT : null,
      VRC: vinw ? vinw.VRC : 0,
      VRDT: vinw ? vinw.VRDT : null,
      PDL: pdly ? pdly.PDL : 0,
      PDT: pdly ? pdly.PDT : null,
      FRC: finw ? finw.FRC : 0,
      FDT: finw ? finw.Fdt : null,
      PAMtr: inpw ? inpw.PAMtr : null,
      Chkdt: inpw ? inpw.Chkdt : null
    }, asOfDate);
  });

  return {
    stageDbMs,
    ...buildStageAggregates(stageOrders)
  };
}

/**
 * Full unified dashboard payload (uses optimized 2-step base + stage queries)
 */
async function getDashboardData(filters = {}, forceRefresh = false) {
  const { rows } = await fetchMatchedBaseRows(filters, forceRefresh);
  const maps = await fetchStageMapsForDesigns(rows.map(r => (r.Designno || '').trim()));
  const asOfDate = new Date();

  const processedOrders = rows.map(r => processOrderRow(mergeStageMapsIntoRow(r, maps), asOfDate));

  return {
    ...buildSummaryAggregates(processedOrders, filters),
    ...buildStageAggregates(processedOrders)
  };
}

/**
 * Get full journey for a specific order by orderNo or designNo
 */
async function getOrderJourney(identifier) {
  const cleanId = String(identifier).trim();
  const isNum = !isNaN(Number(cleanId));

  const query = `
    SELECT TOP 1
      BP.refno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, BP.pnam, BP.Qlty, BP.Patten, BP.Party_Style, BP.Designno, BP.qty,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Tolerance AS tolerance,
      LTRIM(RTRIM(ISNULL(BP.PtyPono, ''))) AS buyerPoNo,
      BP.PtyPodt AS buyerPoDate,
      LTRIM(RTRIM(ISNULL(BP.Followup, ''))) AS followup,
      LTRIM(RTRIM(ISNULL(BP.Country, ''))) AS country,
      LTRIM(RTRIM(ISNULL(BP.Packing_type, ''))) AS packingType,
      BP.GSM AS gsm,
      BP.width AS fabricWidth,
      LTRIM(RTRIM(ISNULL(BP.Loomtype, ''))) AS loomType,
      BP.DelyDate AS factoryPlanDate,
      LTRIM(RTRIM(ISNULL(BP.SpclIns, ''))) AS specialInstructions,
      LTRIM(RTRIM(ISNULL(BP.Produ_SpclIns, ''))) AS prodInstructions,
      LTRIM(RTRIM(ISNULL(BP.Delovery_SpclIns, ''))) AS deliveryInstructions,
      BP.Fabric_type, BP.Merchandiser,
      LTRIM(RTRIM(ISNULL(BP.Order_by, ''))) AS orderTakenBy,
      WF.DESIGNNO AS WF_DESIGNNO,
      WF.GREYYARN AS WF_GREYYARN,
      WF.DYEDYARN AS WF_DYEDYARN,
      WF.WARPINGANDSIZING AS WF_WARPINGANDSIZING,
      WF.WEAVING AS WF_WEAVING,
      WF.GINSPECTION AS WF_GINSPECTION,
      WF.PROCESSING AS WF_PROCESSING,
      WF.FINISHING AS WF_FINISHING,
      WF.INSPECTION AS WF_INSPECTION,
      WF.DISPATCH AS WF_DISPATCH,
      ISNULL(GRA.GRAQt, 0) AS GRAQt,
      GRA.GRADT AS GRADT
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
    LEFT OUTER JOIN Dinesh_Weaving_Master.dbo.cloth_wf WF ON WF.DESIGNNO = BP.Designno
    OUTER APPLY (
      SELECT SUM(Mtr) AS GRAQt, MAX(GRADt) AS GRADT
      FROM dbo.Cloth_GRA
      WHERE Designno = BP.Designno
    ) GRA
    WHERE BP.Com = 0 AND ${isNum ? '(BP.refno = @numId OR BP.Designno = @id)' : 'BP.Designno = @id'}
    ORDER BY BP.refno DESC;
  `;

  const params = { id: cleanId };
  if (isNum) {
    params.numId = Number(cleanId);
  }

  const rows = await executeReadOnlyQuery(query, params);
  if (rows.length === 0) {
    return null;
  }

  const r = rows[0];
  applyClothWfPlanDays(r);
  const dn = (r.Designno || '').trim();
  const partyVal = (r.pnam || '').trim();

  const relatedQuery = `
    SELECT TOP 8
      BP.refno, BP.Designno, BP.refdt, BP.Prty_comp_dt AS Pcom_dt, GRA.GRADT,
      ISNULL(NULLIF(BP.Order_Mtr, 0), BP.qty) AS orderMtrs,
      BP.Fabric_type
    FROM Dinesh_Weaving_Master.dbo.BuyOrd_Posting BP
    OUTER APPLY (
      SELECT MAX(GRADt) AS GRADT
      FROM dbo.Cloth_GRA
      WHERE Designno = BP.Designno
    ) GRA
    WHERE BP.Com = 0 AND BP.pnam = @partyName AND BP.Designno <> @currentDesign
    ORDER BY BP.refno DESC;
  `;

  const [maps, relatedRows, dcTimelineMap] = await Promise.all([
    fetchStageMapsForDesigns(dn ? [dn] : []),
    partyVal
      ? executeReadOnlyQuery(relatedQuery, { partyName: partyVal, currentDesign: dn })
      : Promise.resolve([]),
    fetchStageDcTimelineForDesigns(dn ? [dn] : [])
  ]);

  const asOfNow = new Date();
  const processed = attachStageMilestones(
    processOrderRow(mergeStageMapsIntoRow(r, maps), asOfNow),
    dcTimelineMap.get(dn) || null,
    asOfNow
  );

  // Attach additional ERP technical specs from BuyOrd_Posting
  processed.specs = {
    buyerPoNo: (r.buyerPoNo || '').trim() || '-',
    buyerPoDate: formatDate(toDateOnly(r.buyerPoDate)),
    followup: (r.followup || '').trim() || '-',
    country: (r.country || '').trim() || '-',
    packingType: (r.packingType || '').trim() || '-',
    gsm: Number(r.gsm) > 0 ? Number(r.gsm) : null,
    fabricWidth: Number(r.fabricWidth) > 0 ? Number(r.fabricWidth) : null,
    loomType: (r.loomType || '').trim() || '-',
    factoryPlanDate: formatDate(toDateOnly(r.factoryPlanDate)),
    specialInstructions: (r.specialInstructions || '').trim(),
    prodInstructions: (r.prodInstructions || '').trim(),
    deliveryInstructions: (r.deliveryInstructions || '').trim()
  };

  if (relatedRows.length > 0) {
    const todayOnly = toDateOnly(new Date());
    processed.relatedOrders = relatedRows.map(rel => {
      const pPlan = toDateOnly(rel.Pcom_dt);
      const pAct = toDateOnly(rel.GRADT);
      let relStatus = 'PENDING';
      if (pAct) {
        const diff = pPlan ? diffDays(pAct, pPlan) : 0;
        relStatus = diff < 0 ? 'EARLY' : (diff === 0 ? 'ON TIME' : 'DELAYED');
      } else if (pPlan && todayOnly > pPlan) {
        relStatus = 'OVERDUE';
      }
      return {
        orderNo: rel.refno,
        designNo: (rel.Designno || '').trim(),
        poDate: formatDate(toDateOnly(rel.refdt)),
        targetDate: formatDate(pPlan),
        orderQty: Number(rel.orderMtrs) || 0,
        fabricType: (rel.Fabric_type || '').trim(),
        status: relStatus
      };
    });
  } else {
    processed.relatedOrders = [];
  }

  return processed;
}

// Lightweight in-memory cache for processed order summaries
const ordersCache = new Map();
const ORDERS_CACHE_TTL = 15 * 60 * 1000; // 15 minutes (synced with SWR)

function getOrdersCacheKey(filters = {}) {
  const norm = (v) => {
    if (!v) return '';
    const s = String(v).trim();
    return (s.toUpperCase() === 'ALL') ? '' : s;
  };
  return JSON.stringify({
    orderNo: norm(filters.orderNo),
    fromDate: norm(filters.fromDate),
    toDate: norm(filters.toDate),
    dateType: String(filters.dateType || 'both').trim().toLowerCase(),
    merchandiser: norm(filters.merchandiser),
    orderTakenBy: norm(filters.orderTakenBy),
    partyName: norm(filters.partyName),
    designNo: norm(filters.designNo),
    designQuery: norm(filters.designQuery),
    fabricType: norm(filters.fabricType),
    orderCategory: norm(filters.orderCategory).toUpperCase(),
    orderSize: norm(filters.orderSize).toUpperCase()
  });
}

function getCachedProcessedOrders(filterKey) {
  const item = ordersCache.get(filterKey);
  if (!item) return null;
  if (Date.now() - item.timestamp > ORDERS_CACHE_TTL) {
    ordersCache.delete(filterKey);
    return null;
  }
  return item.orders;
}

function setCachedProcessedOrders(filterKey, orders) {
  if (ordersCache.size > 50) {
    const firstKey = ordersCache.keys().next().value;
    ordersCache.delete(firstKey);
  }
  const lightOrders = orders.map(o => ({
    orderNo: o.orderNo,
    designNo: o.designNo,
    partyName: o.partyName,
    merchandiser: o.merchandiser,
    orderTakenBy: o.orderTakenBy,
    fabricType: o.fabricType,
    poDate: o.poDate,
    poDateRaw: o.poDateRaw,
    partyDeliveryPlan: o.partyDeliveryPlan,
    partyDeliveryPlanRaw: o.partyDeliveryPlanRaw,
    deliveryActualDate: o.deliveryActualDate,
    deliveryActualDateRaw: o.deliveryActualDateRaw,
    orderQty: o.orderQty,
    tolerance: o.tolerance,
    qtyWithTolerance: o.qtyWithTolerance,
    orderCategory: o.orderCategory,
    orderStatus: o.orderStatus,
    orderDelayDays: o.orderDelayDays
  }));
  ordersCache.set(filterKey, { orders: lightOrders, timestamp: Date.now() });
  return lightOrders;
}

/**
 * Filter orders by status, keyword search, and pagination
 */
async function getFilteredOrders({ filters = {}, status = 'ALL', search = '', page = 1, limit = 50 }) {
  const filterKey = getOrdersCacheKey(filters);
  let allOrders = getCachedProcessedOrders(filterKey);

  if (!allOrders) {
    // If not in cache, fetch and generate dashboard data to populate cache
    await getDashboardData(filters);
    allOrders = getCachedProcessedOrders(filterKey) || [];
  }

  let filtered = allOrders;
  const st = (status || 'ALL').toUpperCase();

  if (st === 'EARLY') {
    filtered = filtered.filter(o => o.orderStatus === 'EARLY');
  } else if (st === 'ON TIME' || st === 'ON_TIME' || st === 'ONTIME') {
    filtered = filtered.filter(o => o.orderStatus === 'ON TIME');
  } else if (st === 'DELAYED') {
    filtered = filtered.filter(o => o.orderStatus === 'DELAYED');
  } else if (st === 'PENDING') {
    filtered = filtered.filter(o => o.orderStatus === 'PENDING' || o.orderStatus === 'OVERDUE');
  } else if (st === 'OVERDUE') {
    filtered = filtered.filter(o => o.orderStatus === 'OVERDUE');
  } else if (st === 'ON_TIME_OR_EARLY' || st === 'EARLY_OR_ON_TIME' || st === 'RATE') {
    filtered = filtered.filter(o => o.orderStatus === 'EARLY' || o.orderStatus === 'ON TIME');
  }

  if (filters.orderTakenBy && filters.orderTakenBy !== 'All' && filters.orderTakenBy !== 'ALL') {
    const otb = filters.orderTakenBy.trim().toLowerCase();
    filtered = filtered.filter(o => {
      const val = (o.orderTakenBy || '').toLowerCase();
      if (otb === 'ragu') return RAGU_SUB_TAKERS.has(val.toUpperCase());
      return val === otb;
    });
  }

  if (filters.orderNo && filters.orderNo !== 'All' && filters.orderNo !== 'ALL') {
    const on = String(filters.orderNo).trim().toLowerCase();
    filtered = filtered.filter(o => String(o.orderNo).toLowerCase() === on || String(o.orderNo).toLowerCase().includes(on));
  }

  if (search && search.trim()) {
    const q = search.trim().toLowerCase();
    filtered = filtered.filter(o => 
      String(o.orderNo).toLowerCase().includes(q) ||
      (o.designNo && o.designNo.toLowerCase().includes(q)) ||
      (o.partyName && o.partyName.toLowerCase().includes(q)) ||
      (o.merchandiser && o.merchandiser.toLowerCase().includes(q)) ||
      (o.orderTakenBy && o.orderTakenBy.toLowerCase().includes(q)) ||
      (o.fabricType && o.fabricType.toLowerCase().includes(q))
    );
  }

  // Sort orders sequentially (e.g. orderNo, poDate, partyName, orderQty, orderStatus)
  const sortBy = filters.sortBy || 'orderNo';
  const sortDir = (filters.sortDir || 'desc').toLowerCase();

  filtered.sort((a, b) => {
    let valA = a[sortBy];
    let valB = b[sortBy];

    if (sortBy === 'orderNo') {
      valA = Number(valA) || 0;
      valB = Number(valB) || 0;
    } else if (sortBy === 'poDate' || sortBy === 'partyDeliveryPlan' || sortBy === 'deliveryActualDate') {
      valA = a[sortBy + 'Raw'] || valA || '';
      valB = b[sortBy + 'Raw'] || valB || '';
    } else if (sortBy === 'orderQty') {
      valA = Number(valA) || 0;
      valB = Number(valB) || 0;
    } else {
      valA = String(valA || '').toLowerCase();
      valB = String(valB || '').toLowerCase();
    }

    if (valA < valB) return sortDir === 'asc' ? -1 : 1;
    if (valA > valB) return sortDir === 'asc' ? 1 : -1;
    return 0;
  });

  const total = filtered.length;
  const p = Math.max(1, parseInt(page, 10) || 1);
  const lim = limit === 'all' ? total : Math.max(1, parseInt(limit, 10) || 50);
  const totalPages = Math.ceil(total / lim) || 1;
  const startIndex = (p - 1) * lim;
  const pagedOrders = limit === 'all' ? filtered : filtered.slice(startIndex, startIndex + lim);

  return {
    success: true,
    statusFilter: st,
    total,
    page: p,
    limit: lim,
    totalPages,
    orders: pagedOrders
  };
}

/**
 * Single-Line Order Status & Timeline Board sorted by days with multi-design search
 */
async function getOrdersStatusBoard({
  filters = {},
  designQuery = '',
  status = 'ALL',
  sortByDays = 'overdue_desc',
  limit = 250,
  forceRefresh = false
} = {}) {
  const effectiveFilters = { ...filters };
  if (designQuery && String(designQuery).trim()) {
    effectiveFilters.designQuery = String(designQuery).trim();
  }

  const { rows } = await fetchMatchedBaseRows(effectiveFilters, forceRefresh);
  const maxFetch = effectiveFilters.designQuery ? Math.min(rows.length, 400) : Math.min(rows.length, Number(limit) || 250);
  const targetRows = rows.slice(0, maxFetch);
  const targetDns = targetRows.map(r => (r.Designno || '').trim());
  const [maps, dcTimelineMap] = await Promise.all([
    fetchStageMapsForDesigns(targetDns),
    fetchStageDcTimelineForDesigns(targetDns)
  ]);
  const asOfDate = new Date();
  const todayOnly = toDateOnly(asOfDate);

  const items = targetRows.map(r => {
    const dn = (r.Designno || '').trim();
    const o = attachStageMilestones(
      processOrderRow(mergeStageMapsIntoRow(r, maps), asOfDate),
      dcTimelineMap.get(dn) || null,
      asOfDate
    );
    const poDt = toDateOnly(o.poDateRaw);
    const poAgeDays = poDt ? Math.max(0, diffDays(todayOnly, poDt)) : 0;
    const trackedStages = o.stages.filter(s => !s.isNotApplicable && !s.isBypassed);
    const isCompleted = !o.isPartialDispatch && ['EARLY', 'ON TIME', 'DELAYED'].includes(o.orderStatus);
    let lastDoneIdx = -1;
    o.stages.forEach((s, idx) => { if (s.actualDateRaw && !s.isPartialDispatch) lastDoneIdx = idx; });
    const activeStage = isCompleted
      ? null
      : (o.stages.find((s, idx) => (o.isPartialDispatch || idx > lastDoneIdx) && !s.isNotApplicable && !s.isBypassed && (!s.actualDateRaw || s.isPartialDispatch)) || null);

    return {
      orderNo: o.orderNo,
      designNo: o.designNo,
      orderCategory: o.orderCategory,
      partyName: o.partyName,
      fabricType: o.fabricType,
      merchandiser: o.merchandiser,
      orderTakenBy: o.orderTakenBy,
      orderQty: o.orderQty,
      orderSize: o.orderSize,
      deliveredQty: o.deliveredQty,
      dispatchPct: o.dispatchPct,
      isPartialDispatch: o.isPartialDispatch,
      poDate: o.poDate,
      poDateRaw: o.poDateRaw,
      partyDeliveryPlan: o.partyDeliveryPlan,
      partyDeliveryPlanRaw: o.partyDeliveryPlanRaw,
      deliveryActualDate: o.deliveryActualDate,
      projectedDeliveryDate: o.projectedDeliveryDate,
      orderStatus: o.orderStatus,
      orderDelayDays: o.orderDelayDays,
      orderVarianceDays: o.orderVarianceDays,
      orderDaysRemaining: o.orderDaysRemaining,
      poTargetDays: o.poTargetDays,
      actualPlanDays: o.actualPlanDays,
      totalAllocatedDays: o.totalAllocatedDays,
      effectiveTotalDays: o.effectiveTotalDays,
      overdueAddedDays: o.overdueAddedDays,
      earlyRemainingDays: o.earlyRemainingDays,
      projectedAfterEarlyDays: o.projectedAfterEarlyDays,
      poAgeDays,
      completedStagesCount: trackedStages.filter(s => !!s.actualDateRaw && !s.isPartialDispatch).length,
      trackedStagesCount: trackedStages.length,
      currentStageName: activeStage ? activeStage.shortName : (isCompleted ? 'Delivered' : 'In Progress'),
      currentStageStatus: activeStage ? activeStage.status : o.orderStatus,
      stages: o.stages.map(s => ({
        stageId: s.stageId,
        shortName: s.shortName,
        stagePlanDays: s.stagePlanDays,
        stageActualDays: s.stageActualDays,
        stageExcessDays: s.stageExcessDays,
        stageEarlyDays: s.stageEarlyDays,
        overdueDays: s.overdueDays,
        daysRemaining: s.daysRemaining,
        planDate: s.planDate,
        actualDate: s.actualDate,
        status: s.status,
        isNotApplicable: s.isNotApplicable,
        isBypassed: s.isBypassed,
        isPartialDispatch: Boolean(s.isPartialDispatch),
        dispatchPct: s.dispatchPct,
        dcProgressPct: s.dcProgressPct || 0,
        dcTargetQty: s.dcTargetQty || 0,
        dcTotalQty: s.dcTotalQty || 0,
        dcUnit: s.dcUnit || ((s.stageId === 'greige_yarn' || s.stageId === 'dyed_yarn') ? 'kg' : 'm'),
        milestones: s.milestones || []
      }))
    };
  });

  const statusCounts = { ALL: items.length, OVERDUE: 0, PENDING: 0, EARLY: 0, ON_TIME: 0, DELAYED: 0 };
  for (const it of items) {
    if (it.orderStatus === 'OVERDUE') statusCounts.OVERDUE++;
    else if (it.orderStatus === 'PENDING') statusCounts.PENDING++;
    else if (it.orderStatus === 'EARLY') statusCounts.EARLY++;
    else if (it.orderStatus === 'ON TIME') statusCounts.ON_TIME++;
    else if (it.orderStatus === 'DELAYED') statusCounts.DELAYED++;
  }

  return filterAndSortStatusBoard({
    totalMatched: rows.length,
    returnedCount: items.length,
    statusCounts,
    orders: items
  }, status, sortByDays);
}

/**
 * Instant in-memory filter & sort on cached Status Board payload (avoids redundant SQL queries on pill/sort clicks)
 */
function filterAndSortStatusBoard(boardData, status = 'ALL', sortByDays = 'urgent_first') {
  const items = Array.isArray(boardData?.orders) ? boardData.orders : [];
  const st = String(status || 'ALL').trim().toUpperCase();
  let filtered = items;
  if (st === 'OVERDUE') filtered = items.filter(o => o.orderStatus === 'OVERDUE');
  else if (st === 'PENDING') filtered = items.filter(o => o.orderStatus === 'PENDING' || o.orderStatus === 'OVERDUE');
  else if (st === 'EARLY') filtered = items.filter(o => o.orderStatus === 'EARLY');
  else if (st === 'ON TIME' || st === 'ON_TIME') filtered = items.filter(o => o.orderStatus === 'ON TIME');
  else if (st === 'DELAYED') filtered = items.filter(o => o.orderStatus === 'DELAYED');
  else filtered = items.slice();

  const isDone = (o) => o.orderStatus === 'EARLY' || o.orderStatus === 'ON TIME' || o.orderStatus === 'DELAYED';
  const sortMode = String(sortByDays || 'urgent_first').toLowerCase();

  filtered.sort((a, b) => {
    if (sortMode === 'urgent_first' || sortMode === 'remaining_asc') {
      const aDone = isDone(a);
      const bDone = isDone(b);
      if (aDone !== bDone) return aDone ? 1 : -1;
      if (aDone && bDone) return (b.orderNo - a.orderNo);
      const aUrg = a.overdueAddedDays > 0 ? -a.overdueAddedDays : (a.orderDaysRemaining ?? 9999);
      const bUrg = b.overdueAddedDays > 0 ? -b.overdueAddedDays : (b.orderDaysRemaining ?? 9999);
      const aSpan = a.totalAllocatedDays || a.effectiveTotalDays || 9999;
      const bSpan = b.totalAllocatedDays || b.effectiveTotalDays || 9999;
      return (aUrg - bUrg) || (aSpan - bSpan) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'latest_first') {
      const aPo = a.poDateRaw ? Date.parse(a.poDateRaw) : 0;
      const bPo = b.poDateRaw ? Date.parse(b.poDateRaw) : 0;
      return (bPo - aPo) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'days_asc' || sortMode === 'total_days_asc') {
      const aSpan = a.effectiveTotalDays || a.totalAllocatedDays || 9999;
      const bSpan = b.effectiveTotalDays || b.totalAllocatedDays || 9999;
      return (aSpan - bSpan) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'days_desc' || sortMode === 'total_days_desc') {
      return (b.effectiveTotalDays - a.effectiveTotalDays) || (b.overdueAddedDays - a.overdueAddedDays) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'early_saved_desc') {
      return (b.earlyRemainingDays - a.earlyRemainingDays) || (a.overdueAddedDays - b.overdueAddedDays) || (b.orderNo - a.orderNo);
    }
    if (sortMode === 'oldest_po' || sortMode === 'po_age_desc') {
      const aDone = isDone(a);
      const bDone = isDone(b);
      if (aDone !== bDone) return aDone ? 1 : -1;
      return (b.poAgeDays - a.poAgeDays) || (b.orderNo - a.orderNo);
    }
    // overdue_desc: Most Overdue / Delayed First
    return (b.overdueAddedDays - a.overdueAddedDays)
      || (b.orderDelayDays - a.orderDelayDays)
      || (b.effectiveTotalDays - a.effectiveTotalDays)
      || (b.orderNo - a.orderNo);
  });

  return {
    totalMatched: boardData?.totalMatched ?? items.length,
    returnedCount: filtered.length,
    statusCounts: boardData?.statusCounts || { ALL: items.length, OVERDUE: 0, PENDING: 0, EARLY: 0, ON_TIME: 0, DELAYED: 0 },
    orders: filtered
  };
}

module.exports = {
  STAGE_CONFIG,
  getFilterOptions,
  searchDesigns,
  getDashboardSummary,
  getDashboardStages,
  getDashboardData,
  getOrderJourney,
  getFilteredOrders,
  getOrdersStatusBoard,
  filterAndSortStatusBoard,
  attachStageMilestones,
  fetchMatchedBaseRows,
  loadGlobalStageMapsSnapshot,
  queryByDesignChunks,
  runWithConcurrency,
  diffDays,
  formatDate
};
