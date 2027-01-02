const express = require('express');
const router = express.Router();
const {
  getYarnDepartmentSummary,
  filterAndSortYarnOrders,
  getDesignYarnDetail,
  getPoDetail,
  getStorePurchaseInwardDcs
} = require('../services/yarnService');
const {
  getGreighSectionSummary,
  getGreighMillOptions,
  filterAndSortGreighOrders,
  getGreighClothRegisters,
  getGreighClothTransfers,
  getDesignGreighDetail
} = require('../services/greighService');
const {
  getFinishedInwardFilterOptions,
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
} = require('../services/finishedClothService');
const {
  getProcessDesignStatus,
  getProcessDesignStatusDetail,
  getProcessPoLifecycle
} = require('../services/processDesignStatusService');
const {
  getDyeingSummary,
  filterAndSortDyeingSummary,
  getDyeingOrderDetail,
  getDyeingTableInventory,
  getDyeingTableRows,
  getDyeingTurnaroundReport,
  getDyeingTurnaroundDetail
} = require('../services/dyeingService');
const {
  getStockOverview,
  getStockReport,
  getStockMovementDetail
} = require('../services/stockService');
const {
  getClothProcessStock,
  getClothProcessStockDetail
} = require('../services/clothProcessStockService');
const { getGreyStockReport } = require('../services/greyStockService');
const { getDyedColorStock, getDyedColorStockDetail } = require('../services/dyedColorStockService');
const { getOcrPnlReport, getOcrOrderDetail } = require('../services/ocrPnlService');
const {
  getVendorInspectionReport,
  getCheckerDetail,
  buildInspectionExcelWorkbook,
  getVendorInspectionDetail
} = require('../services/vendorInspectionService');
const {
  requireOcrAuth,
  handleOcrAuthStatus,
  handleOcrLogin,
  handleOcrLogout
} = require('../middleware/ocrAuth');
const { fetchWithDedupe, getOrBuildResponsePayload } = require('../utils/cache');
const { buildDashboardKey, extractFilterParams } = require('../utils/queryParams');

const FILTERS_FRESH_MS = 10 * 60 * 1000;
const FILTERS_STALE_MS = 60 * 60 * 1000;
const DATA_FRESH_MS = 2 * 60 * 1000;
const DATA_STALE_MS = 20 * 60 * 1000;

// ---- Yarn Department ----
router.get('/yarn/summary', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const {
      yarnFilter = 'ALL',
      sortBy = 'activity_desc',
      dateScope = 'orders',
      limit = 300
    } = req.query;
    const scope = String(dateScope).toLowerCase() === 'movement' ? 'movement' : 'orders';
    const cacheKey = `yarn:${buildDashboardKey(queryParams)}:${scope}`;

    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getYarnDepartmentSummary({ filters: queryParams, dateScope: scope, forceRefresh: force }),
      force
    );

    const respKey = `resp:${cacheKey}:${yarnFilter}:${sortBy}:${limit}`;
    const entry = getOrBuildResponsePayload(respKey, result.timestamp, () => {
      const viewPayload = filterAndSortYarnOrders(result.data, { yarnFilter, sortBy, limit });
      return { success: true, cached: true, dateScope: scope, ...viewPayload };
    });
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching yarn summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/yarn/design/:designNo', async (req, res) => {
  try {
    const id = req.params.designNo;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Design No or Order No is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `yarnDesign:${String(id).trim().toLowerCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getDesignYarnDetail(id), force);
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No yarn records found for ${id}.` });
    }
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching yarn detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/yarn/po', async (req, res) => {
  try {
    const type = String(req.query.type || '').trim();
    const poNo = String(req.query.poNo || '').trim();
    const designNo = String(req.query.designNo || '').trim();
    if (!type || !poNo) {
      return res.status(400).json({ success: false, error: 'PO type and poNo are required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `yarnPo:${type.toLowerCase()}:${poNo.toLowerCase()}:${designNo.toLowerCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getPoDetail(type, poNo, designNo), force);
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No ${type} PO details found for ${poNo}.` });
    }
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching yarn PO detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/yarn/purchase-inward', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const fromDate = req.query.fromDate || '';
    const toDate = req.query.toDate || '';
    const cacheKey = `yarnPurchaseInward:${fromDate}:${toDate}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getStorePurchaseInwardDcs(fromDate, toDate), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching purchase inward DCs:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Greigh Section ----
router.get('/greigh/mills', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('greigh:mills', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getGreighMillOptions(force), force);
    const entry = getOrBuildResponsePayload('resp:greigh:mills', result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching greigh mills:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/greigh/summary', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const {
      greighFilter = 'ALL',
      millName = 'All',
      sortBy = 'activity_desc',
      dateScope = 'movement',
      limit = 300
    } = req.query;
    const scope = String(dateScope).toLowerCase() === 'orders' ? 'orders' : 'movement';
    const cacheKey = `greigh:${buildDashboardKey(queryParams)}:${scope}`;

    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getGreighSectionSummary({ filters: queryParams, dateScope: scope, forceRefresh: force }),
      force
    );

    const respKey = `resp:${cacheKey}:${greighFilter}:${millName}:${sortBy}:${limit}`;
    const entry = getOrBuildResponsePayload(respKey, result.timestamp, () => {
      const viewPayload = filterAndSortGreighOrders(result.data, { greighFilter, millName, sortBy, limit });
      return { success: true, cached: true, dateScope: scope, ...viewPayload };
    });
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching greigh summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/greigh/registers', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const direction = String(req.query.direction || 'inward').toLowerCase() === 'outward' ? 'outward' : 'inward';
    const fromDate = String(req.query.fromDate || '').trim();
    const toDate = String(req.query.toDate || '').trim();
    const designQuery = String(req.query.designQuery || req.query.designNo || req.query.orderNo || '').trim();
    const partyName = String(req.query.partyName || '').trim();
    const subType = String(req.query.subType || 'ALL').trim();
    const orderCategory = String(req.query.orderCategory || 'ALL').trim();
    const limit = Number(req.query.limit || 400);

    const cacheKey = `greighReg:${JSON.stringify({ direction, fromDate, toDate, designQuery, partyName, subType, orderCategory, limit })}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getGreighClothRegisters({ direction, fromDate, toDate, designQuery, partyName, subType, orderCategory, limit }),
      force
    );
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching greigh registers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/greigh/transfers', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const fromDate = String(req.query.fromDate || '').trim();
    const toDate = String(req.query.toDate || '').trim();
    const designQuery = String(req.query.designQuery || req.query.designNo || req.query.orderNo || '').trim();
    const partyName = String(req.query.partyName || '').trim();
    const subType = String(req.query.subType || 'ALL').trim();
    const orderCategory = String(req.query.orderCategory || 'ALL').trim();
    const limit = Number(req.query.limit || 400);

    const cacheKey = `greighTrf:${JSON.stringify({ fromDate, toDate, designQuery, partyName, subType, orderCategory, limit })}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getGreighClothTransfers({ fromDate, toDate, designQuery, partyName, subType, orderCategory, limit }),
      force
    );
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching greigh design transfers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/greigh/design/:designNo', async (req, res) => {
  try {
    const id = req.params.designNo;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Design No or Order No is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `greighDesign:${String(id).trim().toLowerCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getDesignGreighDetail(id), force);
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No greigh fabric records found for ${id}.` });
    }
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching greigh design detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Finished Cloth & Design Transfers -> Sales ----
router.get('/finished/filters', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('finishedFiltersAll', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFinishedInwardFilterOptions(), force);
    const entry = getOrBuildResponsePayload('resp:finishedFiltersAll', result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished cloth filters:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/inward', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      designQuery: String(req.query.designQuery || req.query.designNo || '').trim(),
      partyName: String(req.query.partyName || 'All').trim(),
      fabricType: String(req.query.fabricType || 'All').trim(),
      merchandiser: String(req.query.merchandiser || 'All').trim(),
      yearId: String(req.query.yearId || 'ALL').trim(),
      orderCategory: String(req.query.orderCategory || 'ALL').trim(),
      inwType: String(req.query.inwType || 'ALL').trim(),
      sortBy: String(req.query.sortBy || 'date_desc').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      exportCsv: req.query.export === '1'
    };
    const cacheKey = `finishedInw:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedInwardData(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished cloth inward:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/outward/filters', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('finishedOutFiltersAll', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFinishedOutwardFilterOptions(), force);
    const entry = getOrBuildResponsePayload('resp:finishedOutFiltersAll', result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished cloth outward filters:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/outward', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      fromDate: req.query.fromDate || '',
      toDate: req.query.toDate || '',
      designQuery: req.query.designQuery || '',
      partyName: req.query.partyName || 'All',
      merchandiser: req.query.merchandiser || 'All',
      yearId: req.query.yearId || 'ALL',
      orderCategory: req.query.orderCategory || 'ALL',
      dcType: req.query.dcType || 'ALL',
      sortBy: req.query.sortBy || 'date_desc',
      page: parseInt(req.query.page, 10) || 1,
      limit: parseInt(req.query.limit, 10) || 100,
      exportCsv: req.query.export === '1'
    };
    const cacheKey = `finishedOut:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedOutwardData(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished cloth outward:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/outward/detail', async (req, res) => {
  try {
    const dcNoFull = String(req.query.dcNoFull || '').trim();
    const designNo = String(req.query.designNo || '').trim();
    const lotNo = String(req.query.lotNo || '').trim();
    if (!dcNoFull) return res.status(400).json({ success: false, error: 'dcNoFull is required' });
    const force = req.query.refresh === '1';
    const cacheKey = `finishedOutDtl:${dcNoFull.toUpperCase()}:${designNo.toUpperCase()}:${lotNo.toUpperCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedOutwardDetail({ dcNoFull, designNo, lotNo }), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished cloth outward detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/sales/filters', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('finishedSalesFiltersAll', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFinishedSalesFilterOptions(), force);
    const entry = getOrBuildResponsePayload('resp:finishedSalesFiltersAll', result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished sales filters:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/sales', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      designQuery: String(req.query.designQuery || req.query.designNo || '').trim(),
      partyName: String(req.query.partyName || 'All').trim(),
      merchandiser: String(req.query.merchandiser || 'All').trim(),
      yearId: String(req.query.yearId || 'ALL').trim(),
      orderCategory: String(req.query.orderCategory || 'ALL').trim(),
      invMode: String(req.query.invMode || 'ALL').trim(),
      viewMode: String(req.query.viewMode || 'lines').trim(),
      sortBy: String(req.query.sortBy || 'date_desc').trim(),
      page: parseInt(req.query.page, 10) || 1,
      limit: parseInt(req.query.limit, 10) || 100,
      exportCsv: req.query.export === '1'
    };
    const cacheKey = `finishedSales:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedSalesData(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished sales delivery:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/sales/detail', async (req, res) => {
  try {
    const invNoFull = String(req.query.invNoFull || '').trim();
    const designNo = String(req.query.designNo || '').trim();
    if (!invNoFull && !designNo) return res.status(400).json({ success: false, error: 'invNoFull or designNo is required' });
    const force = req.query.refresh === '1';
    const cacheKey = `finishedSalesDtl:${invNoFull.toUpperCase()}:${designNo.toUpperCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedSalesDetail({ invNoFull, designNo }), force);
    if (!result.data) return res.status(404).json({ success: false, error: 'Sales record not found' });
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished sales detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/transfers', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      designQuery: String(req.query.designQuery || req.query.designNo || '').trim(),
      dcType: String(req.query.dcType || 'ALL').trim(),
      salesStatus: String(req.query.salesStatus || 'ALL').trim(),
      orderCategory: String(req.query.orderCategory || 'ALL').trim(),
      sortBy: String(req.query.sortBy || 'date_desc').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      exportCsv: req.query.export === '1'
    };
    const isBareSummaryProbe = params.limit === 1 && params.page === 1 && !params.fromDate && !params.toDate
      && !params.designQuery && params.dcType === 'ALL' && params.salesStatus === 'ALL'
      && params.orderCategory === 'ALL' && params.sortBy === 'date_desc';
    const effectiveParams = isBareSummaryProbe ? { ...params, limit: 100 } : params;
    const cacheKey = `finishedTrf:${JSON.stringify(effectiveParams)}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedClothTransfers(effectiveParams), force);
    const respKey = isBareSummaryProbe ? `resp:${cacheKey}:lim1` : `resp:${cacheKey}`;
    const entry = getOrBuildResponsePayload(respKey, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data,
      rows: isBareSummaryProbe ? (result.data.rows || []).slice(0, 1) : result.data.rows
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished cloth transfers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/inspection', async (req, res) => {
  try {
    const designNo = String(req.query.designNo || '').trim();
    const lotNo = String(req.query.lotNo || '').trim();
    if (!designNo) {
      return res.status(400).json({ success: false, error: 'designNo is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `finishedInsp:${designNo.toUpperCase()}:${lotNo.toUpperCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedInspectionDetail({ designNo, lotNo }), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished inspection detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/finished/transfer-detail', async (req, res) => {
  try {
    const dcNoFull = String(req.query.dcNoFull || '').trim();
    const fromDesign = String(req.query.fromDesign || '').trim();
    const toDesign = String(req.query.toDesign || '').trim();
    if (!toDesign) {
      return res.status(400).json({ success: false, error: 'toDesign is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `finishedTrfDtl:${dcNoFull}:${fromDesign}:${toDesign}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedTransferDetail({ dcNoFull, fromDesign, toDesign }), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching finished transfer detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Dyeing Department ----
router.get('/dyeing/summary', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const mode = String(req.query.mode || 'yarn').toLowerCase() === 'cloth' ? 'cloth' : 'yarn';
    const fromDate = String(req.query.fromDate || '').trim();
    const toDate = String(req.query.toDate || '').trim();
    const orderCategory = String(req.query.orderCategory || 'ALL').trim().toUpperCase();
    const clothStage = String(req.query.clothStage || 'ALL').trim();

    const cacheKey = `dyeing:${mode}:${fromDate}:${toDate}:${orderCategory}:${clothStage}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getDyeingSummary({ mode, fromDate, toDate, orderCategory, clothStage, forceRefresh: force }),
      force
    );

    const viewOpts = {
      splitFilter: req.query.splitFilter || 'ALL',
      statusFilter: req.query.statusFilter || 'ALL',
      vendorName: req.query.vendorName || 'All',
      merchandiser: req.query.merchandiser || 'All',
      designQuery: req.query.designQuery || '',
      sortBy: req.query.sortBy || 'split_desc',
      limit: req.query.limit || 400
    };
    const respKey = `resp:${cacheKey}:${JSON.stringify(viewOpts)}`;
    const entry = getOrBuildResponsePayload(respKey, result.timestamp, () => {
      const viewPayload = filterAndSortDyeingSummary(result.data, viewOpts);
      return { success: true, cached: true, ...viewPayload };
    });
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching dyeing summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dyeing/order/:designNo', async (req, res) => {
  try {
    const designNo = String(req.params.designNo || '').trim();
    if (!designNo) {
      return res.status(400).json({ success: false, error: 'Design No is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `dyeingOrder:${designNo.toLowerCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getDyeingOrderDetail(designNo), force);
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No dyeing records found for ${designNo}.` });
    }
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching dyeing order detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dyeing/tables', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('dyeingTableInventory', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getDyeingTableInventory(), force);
    const entry = getOrBuildResponsePayload('resp:dyeingTableInventory', result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching dyeing table inventory:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dyeing/speed-report', async (req, res) => {
  try {
    const opts = {
      processMode: String(req.query.processMode || 'all').toLowerCase(),
      orderCategory: String(req.query.orderCategory || 'ALL').trim(),
      team: String(req.query.team || 'ALL').trim(),
      windowKey: String(req.query.windowKey || 'last6full').trim(),
      metric: String(req.query.metric || 'first').toLowerCase(),
      fastDays: Number(req.query.fastDays || 7),
      minOrders: Number(req.query.minOrders || 1),
      search: String(req.query.search || '').trim(),
      forceRefresh: req.query.refresh === '1'
    };
    const data = await getDyeingTurnaroundReport(opts);
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('Error fetching dyeing speed report:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dyeing/speed-detail', async (req, res) => {
  try {
    const opts = {
      groupType: String(req.query.groupType || 'team').toLowerCase(),
      groupName: String(req.query.groupName || '').trim(),
      processMode: String(req.query.processMode || 'all').toLowerCase(),
      orderCategory: String(req.query.orderCategory || 'ALL').trim(),
      windowKey: String(req.query.windowKey || 'last6full').trim(),
      metric: String(req.query.metric || 'first').toLowerCase(),
      bucketKey: String(req.query.bucketKey || 'ALL').trim(),
      forceRefresh: req.query.refresh === '1'
    };
    const data = await getDyeingTurnaroundDetail(opts);
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('Error fetching dyeing speed detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dyeing/table/:tableKey', async (req, res) => {
  try {
    const tableKey = String(req.params.tableKey || '').trim();
    const params = {
      tableKey,
      search: String(req.query.search || '').trim(),
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100)
    };
    const force = req.query.refresh === '1';
    const cacheKey = `dyeingTbl:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getDyeingTableRows(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching dyeing table rows:', err);
    const status = /Invalid or unsupported/i.test(err.message) ? 400 : 500;
    res.status(status).json({ success: false, error: err.message });
  }
});

// ---- Stock Reports (Strict Read-Only: Inhouse, Dyeing, Warping/Sizing, Weaving) ----
router.get('/stock/overview', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const fromDate = String(req.query.fromDate || '').trim();
    const toDate = String(req.query.toDate || '').trim();
    const rawYc = String(req.query.yarnCount || '').trim();
    const yarnCount = rawYc.toUpperCase() === 'ALL' ? '' : rawYc;
    const cacheKey = (fromDate || toDate || yarnCount)
      ? `stock:overview:${fromDate}:${toDate}:${yarnCount.toLowerCase()}`
      : 'stock:overview';
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getStockOverview({ fromDate, toDate, yarnCount, forceRefresh: force }),
      force
    );
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching stock overview:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/stock/report/:type', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      type: String(req.params.type || 'inhouse').toLowerCase(),
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      greyOnly: String(req.query.greyOnly ?? '1') !== '0',
      balanceFilter: String(req.query.balanceFilter || 'POSITIVE').toUpperCase(),
      godown: String(req.query.godown || 'ALL'),
      orgSh: String(req.query.orgSh || 'ALL'),
      yarnCount: String(req.query.yarnCount || 'ALL').trim() || 'ALL',
      search: String(req.query.search || '').trim(),
      sortBy: String(req.query.sortBy || 'bal_desc'),
      viewMode: String(req.query.viewMode || 'detail'),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      forceRefresh: force
    };
    const cacheKey = `stock:rep:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getStockReport(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching stock report:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/stock/detail', async (req, res) => {
  try {
    const type = String(req.query.type || 'inhouse').toLowerCase();
    const key = String(req.query.key || '').trim();
    const yarnCount = String(req.query.yarnCount || '').trim();
    const godown = String(req.query.godown || '').trim();
    const orgSh = String(req.query.orgSh || '').trim().toUpperCase();
    if (!key) {
      return res.status(400).json({ success: false, error: 'key (lotNo or ordNo) is required.' });
    }
    const cacheKey = `stock:dtl:${type}:${key}:${yarnCount}:${godown}:${orgSh}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getStockMovementDetail({ type, key, yarnCount, godown, orgSh }), req.query.refresh === '1');
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching stock movement detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Cloth Processing Stock (dbo.Cloth_Process_Stock • Strict Read-Only) ----
router.get('/cloth-process-stock', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      partyName: String(req.query.partyName || 'ALL').trim() || 'ALL',
      division: String(req.query.division || 'ALL').trim().toUpperCase() || 'ALL',
      balanceFilter: String(req.query.balanceFilter || 'POSITIVE').trim().toUpperCase() || 'POSITIVE',
      search: String(req.query.search || '').trim(),
      sortBy: String(req.query.sortBy || 'bal_desc').trim(),
      viewMode: String(req.query.viewMode || 'detail').trim().toLowerCase() === 'party' ? 'party' : 'detail',
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      forceRefresh: force
    };
    const cacheKey = `cps:rep:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getClothProcessStock(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching cloth process stock:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/cloth-process-stock/detail', async (req, res) => {
  try {
    const vendorName = String(req.query.vendorName || '').trim();
    const designNo = String(req.query.designNo || '').trim();
    if (!vendorName || !designNo) {
      return res.status(400).json({ success: false, error: 'vendorName and designNo are required.' });
    }
    const cacheKey = `cps:dtl:${vendorName.toLowerCase()}:${designNo.toLowerCase()}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getClothProcessStockDetail({ vendorName, designNo }),
      req.query.refresh === '1'
    );
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching cloth process stock detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Process Design-No Status Report (strictly read-only) ----
router.get('/process-design-status', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const data = await getProcessDesignStatus({
      tab: String(req.query.tab || 'detail').trim(),
      orgSh: String(req.query.orgSh || 'ALL').trim(),
      yearId: String(req.query.yearId || 'ALL').trim(),
      ordType: String(req.query.ordType || 'ALL').trim(),
      fabricType: String(req.query.fabricType || 'ALL').trim(),
      merchandiser: String(req.query.merchandiser || 'ALL').trim(),
      partyName: String(req.query.partyName || 'ALL').trim(),
      status: String(req.query.status || 'ALL').trim(),
      q: String(req.query.q || '').trim(),
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      sortBy: String(req.query.sortBy || 'date_desc').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      exportCsv: req.query.export === '1',
      forceRefresh: force
    });
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('Error fetching process design status:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/process-design-status/lifecycle', async (req, res) => {
  try {
    const data = await getProcessPoLifecycle({
      orgSh: String(req.query.orgSh || 'ALL').trim(),
      yearId: String(req.query.yearId || 'ALL').trim(),
      sord: String(req.query.sord || 'ALL').trim(),
      partyName: String(req.query.partyName || 'ALL').trim(),
      q: String(req.query.q || '').trim(),
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      exportCsv: req.query.export === '1',
      forceRefresh: req.query.refresh === '1'
    });
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('Error fetching process PO lifecycle:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/process-design-status/detail', async (req, res) => {
  try {
    const designNo = String(req.query.designNo || '').trim();
    if (!designNo) return res.status(400).json({ success: false, error: 'designNo is required' });
    const data = await getProcessDesignStatusDetail(designNo);
    res.json({ success: true, data });
  } catch (err) {
    console.error('Error fetching process design detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Grey Stock Report (dbo.Stock_Report_IBPO • Grey + Finished • Strict Read-Only) ----
router.get('/grey-stock', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      stockMode: String(req.query.stockMode || 'grey').toLowerCase(),
      viewMode: String(req.query.viewMode || 'detail').toLowerCase(),
      greyBucket: String(req.query.greyBucket || 'ALL').toUpperCase(),
      partyName: String(req.query.partyName || 'ALL').trim() || 'ALL',
      merchandiser: String(req.query.merchandiser || 'ALL').trim() || 'ALL',
      fabricType: String(req.query.fabricType || 'ALL').trim() || 'ALL',
      division: String(req.query.division || 'ALL').toUpperCase() || 'ALL',
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      search: String(req.query.search || '').trim(),
      sortBy: String(req.query.sortBy || 'grey_desc').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      forceRefresh: force
    };
    const cacheKey = `greyStock:rep:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getGreyStockReport(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching grey stock report:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Color-Wise Dyed Yarn Inhouse Stock (DyedYarn_Stock_ColorWise.rpt • Strict Read-Only) ----
router.get('/dyed-color-stock', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      viewMode: String(req.query.viewMode || 'color').toLowerCase(),
      color: String(req.query.color || 'ALL').trim() || 'ALL',
      yarnCount: String(req.query.yarnCount || 'ALL').trim() || 'ALL',
      division: String(req.query.division || 'ALL').toUpperCase() || 'ALL',
      balanceFilter: String(req.query.balanceFilter || 'POSITIVE').toUpperCase() || 'POSITIVE',
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      search: String(req.query.search || '').trim(),
      sortBy: String(req.query.sortBy || 'bal_desc').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100),
      forceRefresh: force
    };
    const cacheKey = `dcs:rep:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getDyedColorStock(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching dyed color stock:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dyed-color-stock/detail', async (req, res) => {
  try {
    const params = {
      orgSh: String(req.query.orgSh || '').trim(),
      yarnCount: String(req.query.yarnCount || '').trim(),
      ptyLotNo: String(req.query.ptyLotNo || '').trim(),
      color: String(req.query.color || '').trim(),
      designNo: String(req.query.designNo || '').trim()
    };
    const cacheKey = `dcs:dtl:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getDyedColorStockDetail(params), req.query.refresh === '1');
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching dyed color stock detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- OCR Profit & Loss Auth (Session Cookie Gate • Zero DB Writes) ----
router.get('/ocr-auth/status', handleOcrAuthStatus);
router.post('/ocr-auth/login', handleOcrLogin);
router.post('/ocr-auth/logout', handleOcrLogout);

// ---- OCR Profit & Loss (BuyerOrder_AllExpAbs.rpt • Strict Read-Only + Auth Locked) ----
router.get('/ocr-pnl', requireOcrAuth, async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      viewMode: String(req.query.viewMode || 'orders').toLowerCase(),
      orderScope: String(req.query.orderScope || 'ALL').toUpperCase(),
      resultFilter: String(req.query.resultFilter || 'ALL').toUpperCase(),
      ostStatus: String(req.query.ostStatus || 'ALL').trim(),
      division: String(req.query.division || 'ALL').trim(),
      buyer: String(req.query.buyer || 'ALL').trim(),
      merchandiser: String(req.query.merchandiser || 'ALL').trim(),
      countryType: String(req.query.countryType || 'ALL').trim(),
      orderType: String(req.query.orderType || 'ALL').trim(),
      fabricType: String(req.query.fabricType || 'ALL').trim(),
      yearId: String(req.query.yearId || 'ALL').trim(),
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      minSpend: Number(req.query.minSpend || 0),
      search: String(req.query.search || '').trim(),
      sortBy: String(req.query.sortBy || 'loss_asc').trim(),
      page: Number(req.query.page || 1),
      limit: req.query.limit === 'all' ? 'all' : Number(req.query.limit || 100),
      forceRefresh: force
    };
    const cacheKey = `ocrPnl:rep:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getOcrPnlReport(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching OCR P&L:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ocr-pnl/detail/:designNo', requireOcrAuth, async (req, res) => {
  try {
    const designNo = String(req.params.designNo || '').trim();
    if (!designNo) return res.status(400).json({ success: false, error: 'Design No is required.' });
    const force = req.query.refresh === '1';
    const cacheKey = `ocrPnl:detailResp:${designNo.toUpperCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getOcrOrderDetail(designNo, force), force);
    if (!result.data) return res.status(404).json({ success: false, error: `No OCR P&L records found for ${designNo}.` });
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching OCR P&L detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---- Cloth Inspection Report (Grey / Unwash / Finished • Table / Roll Machine • Hourly • Checker) ----
function extractInspectionParams(query) {
  const exportCsv = query.export === '1';
  return {
    viewMode: String(query.viewMode || 'grouped').trim().toLowerCase(),
    group: String(query.group || 'ALL').trim().toUpperCase(),
    machineType: String(query.machineType || 'ALL').trim().toUpperCase(),
    stationGroup: String(query.stationGroup || 'ALL').trim().toUpperCase(),
    checkerScope: String(query.checkerScope || 'ALL').trim().toUpperCase(),
    statusFilter: String(query.statusFilter || 'ALL').trim().toUpperCase(),
    division: String(query.division || 'ALL').trim().toUpperCase(),
    yearId: String(query.yearId || 'ALL').trim(),
    inwType: String(query.inwType || 'ALL').trim(),
    vendor: String(query.vendor || 'ALL').trim(),
    checker: String(query.checker || 'ALL').trim(),
    defect: String(query.defect || 'ALL').trim(),
    buyer: String(query.buyer || 'ALL').trim(),
    merchandiser: String(query.merchandiser || 'ALL').trim(),
    dateBasis: String(query.dateBasis || 'chk').trim().toLowerCase(),
    preset: String(query.preset || '').trim().toLowerCase(),
    fromDate: String(query.fromDate || '').trim(),
    toDate: String(query.toDate || '').trim(),
    fromTime: String(query.fromTime || '').trim(),
    toTime: String(query.toTime || '').trim(),
    chkHour: String(query.chkHour ?? '').trim(),
    search: String(query.search || '').trim(),
    sortBy: String(query.sortBy || 'chk_desc').trim(),
    page: Number(query.page || 1),
    limit: exportCsv ? 50000 : Number(query.limit || 150),
    exportCsv,
    forceRefresh: query.refresh === '1'
  };
}

router.get('/vendor-inspection', async (req, res) => {
  try {
    const params = extractInspectionParams(req.query);
    const force = params.forceRefresh;
    const isToday = params.preset === 'today' || (!params.preset && !params.fromDate && !params.toDate);
    const freshMs = isToday ? 60 * 1000 : DATA_FRESH_MS;
    const staleMs = isToday ? 10 * 60 * 1000 : DATA_STALE_MS;
    const cacheKey = `vendorInsp:rep:v3:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, freshMs, staleMs, () => getVendorInspectionReport(params), force);
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching inspection report:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/vendor-inspection/checker-detail', async (req, res) => {
  try {
    const checker = String(req.query.checker || '').trim();
    if (!checker) return res.status(400).json({ success: false, error: 'checker is required.' });
    const params = {
      checker,
      preset: String(req.query.preset || '').trim().toLowerCase(),
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      fromTime: String(req.query.fromTime || '').trim(),
      toTime: String(req.query.toTime || '').trim(),
      group: String(req.query.group || 'ALL').trim().toUpperCase(),
      machineType: String(req.query.machineType || 'ALL').trim().toUpperCase(),
      stationGroup: String(req.query.stationGroup || 'ALL').trim().toUpperCase(),
      forceRefresh: req.query.refresh === '1'
    };
    const cacheKey = `vendorInsp:chkDtl:v3:${JSON.stringify({ ...params, forceRefresh: false })}`;
    const result = await fetchWithDedupe(cacheKey, 60 * 1000, 10 * 60 * 1000, () => getCheckerDetail(params), params.forceRefresh);
    if (!result.data) return res.status(404).json({ success: false, error: 'No checker records found.' });
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching checker detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/vendor-inspection/export-xlsx', async (req, res) => {
  try {
    const params = extractInspectionParams(req.query);
    const { buffer, filename } = await buildInspectionExcelWorkbook(params);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (err) {
    console.error('Error exporting inspection Excel workbook:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/vendor-inspection/detail', async (req, res) => {
  try {
    const lotNo = String(req.query.lotNo || '').trim();
    const designNo = String(req.query.designNo || '').trim();
    const src = String(req.query.src || '').trim().toUpperCase();
    const group = String(req.query.group || '').trim().toUpperCase();
    if (!lotNo && !designNo) return res.status(400).json({ success: false, error: 'lotNo or designNo is required.' });
    const force = req.query.refresh === '1';
    const cacheKey = `vendorInsp:dtl:v2:${src}|${lotNo.toUpperCase()}|${designNo.toUpperCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getVendorInspectionDetail({ lotNo, designNo, src, group }), force);
    if (!result.data) return res.status(404).json({ success: false, error: 'No inspection records found.' });
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching inspection detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
