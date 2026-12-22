const express = require('express');
const router = express.Router();
const {
  getFilterOptions,
  searchDesigns,
  getDashboardSummary,
  getDashboardStages,
  getDashboardData,
  getOrderJourney,
  getFilteredOrders,
  getOrdersStatusBoard,
  filterAndSortStatusBoard
} = require('../services/otdService');
const { getCalendarEvents } = require('../services/calendarService');
const {
  getYarnDepartmentSummary,
  filterAndSortYarnOrders,
  getDesignYarnDetail,
  getStorePurchaseInwardDcs
} = require('../services/yarnService');
const {
  getGreighSectionSummary,
  filterAndSortGreighOrders,
  getGreighClothRegisters,
  getGreighClothTransfers,
  getDesignGreighDetail
} = require('../services/greighService');
const {
  getFinishedInwardFilterOptions,
  getFinishedInwardData,
  getFinishedClothTransfers,
  getFinishedTransferDetail
} = require('../services/finishedClothService');
const {
  getDyeingSummary,
  filterAndSortDyeingSummary,
  getDyeingOrderDetail,
  getDyeingTableInventory,
  getDyeingTableRows
} = require('../services/dyeingService');

// Longer SWR cache (60s fresh, 10m stale-while-revalidate, 60s background warmer) + inflight deduplication
const cache = new Map();
const inflight = new Map();

const FILTERS_FRESH_MS = 5 * 60 * 1000;
const FILTERS_STALE_MS = 30 * 60 * 1000;
const DATA_FRESH_MS = 60 * 1000;
const DATA_STALE_MS = 10 * 60 * 1000;

function setCached(key, data) {
  if (cache.size > 250) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, { data, timestamp: Date.now() });
}

async function fetchWithDedupe(key, freshMs, staleMs, loaderFn, forceRefresh = false) {
  if (!forceRefresh) {
    const entry = cache.get(key);
    const age = entry ? (Date.now() - entry.timestamp) : Infinity;
    if (entry && age <= staleMs) {
      if (age > freshMs && !inflight.has(key)) {
        const bg = (async () => {
          try {
            const d = await loaderFn();
            setCached(key, d);
            return d;
          } finally {
            inflight.delete(key);
          }
        })();
        inflight.set(key, bg);
        bg.catch(() => { });
      }
      return { cached: true, data: entry.data };
    }
    if (inflight.has(key)) {
      const data = await inflight.get(key);
      return { cached: true, data };
    }
  }

  const p = (async () => {
    try {
      const data = await loaderFn();
      setCached(key, data);
      return data;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  const data = await p;
  return { cached: false, data };
}

let warmPromise = null;

async function warmPresetBundle(params, { includeBoard = true, includeStages = true } = {}) {
  const keySuffix = buildDashboardKey(params);
  // Step 1: Summary populates baseRowsCache so stages & statusBoard reuse matched rows with zero duplicate SQL
  await fetchWithDedupe(`summary:${keySuffix}`, DATA_FRESH_MS, DATA_STALE_MS, async () => {
    const t0 = Date.now();
    const data = await getDashboardSummary(params, true);
    return { queryTimeMs: Date.now() - t0, appliedFilters: params, ...data };
  }, true);

  const followups = [];
  if (includeStages) {
    followups.push(
      fetchWithDedupe(`stages:${keySuffix}`, DATA_FRESH_MS, DATA_STALE_MS, async () => {
        const t0 = Date.now();
        const data = await getDashboardStages(params, false);
        return { queryTimeMs: Date.now() - t0, appliedFilters: params, ...data };
      }, true)
    );
  }
  if (includeBoard) {
    followups.push(
      fetchWithDedupe(`statusBoard:${keySuffix}:250`, DATA_FRESH_MS, DATA_STALE_MS, () =>
        getOrdersStatusBoard({
          filters: params,
          designQuery: '',
          status: 'ALL',
          sortByDays: 'overdue_desc',
          limit: 250,
          forceRefresh: false
        }), true)
    );
  }
  if (followups.length > 0) {
    await Promise.all(followups);
  }
}

async function warmLandingCaches() {
  if (warmPromise) return warmPromise;
  warmPromise = (async () => {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmt(now);
    const monthStartStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
    const yearStartStr = `${now.getFullYear()}-01-01`;
    const d90Str = fmt(new Date(now.getTime() - 90 * 86400000));

    const monthParams = extractFilterParams({ fromDate: monthStartStr, toDate: todayStr, dateType: 'both' });
    const todayParams = extractFilterParams({ fromDate: todayStr, toDate: todayStr, dateType: 'both' });
    const d90Params = extractFilterParams({ fromDate: d90Str, toDate: todayStr, dateType: 'both' });
    const yearParams = extractFilterParams({ fromDate: yearStartStr, toDate: todayStr, dateType: 'both' });

    // Critical path: Filters + Default Month (Dashboard & Status Board) ready right away
    await Promise.all([
      fetchWithDedupe('filters_all', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFilterOptions(), true),
      warmPresetBundle(monthParams, { includeBoard: true, includeStages: true })
    ]);

    // Secondary presets warmed sequentially in background so switching Today / 90d / Year is instant
    setImmediate(async () => {
      try {
        await fetchWithDedupe(
          `yarn:${buildDashboardKey(monthParams)}:orders`,
          DATA_FRESH_MS,
          DATA_STALE_MS,
          () => getYarnDepartmentSummary({ filters: monthParams, dateScope: 'orders', forceRefresh: false }),
          true
        );
        await fetchWithDedupe(
          `greigh:${buildDashboardKey(monthParams)}:movement`,
          DATA_FRESH_MS,
          DATA_STALE_MS,
          () => getGreighSectionSummary({ filters: monthParams, dateScope: 'movement', forceRefresh: false }),
          true
        );
        await fetchWithDedupe(
          'finishedFiltersAll',
          FILTERS_FRESH_MS,
          FILTERS_STALE_MS,
          () => getFinishedInwardFilterOptions(),
          true
        );
        const defaultFinParams = {
          fromDate: '',
          toDate: '',
          designQuery: '',
          partyName: 'All',
          fabricType: 'All',
          yearId: 'ALL',
          orderCategory: 'ALL',
          inwType: 'ALL',
          sortBy: 'date_desc',
          page: 1,
          limit: 100
        };
        await fetchWithDedupe(
          `finishedInw:${JSON.stringify(defaultFinParams)}`,
          DATA_FRESH_MS,
          DATA_STALE_MS,
          () => getFinishedInwardData(defaultFinParams),
          true
        );
        await fetchWithDedupe(
          `dyeing:yarn:${monthStartStr}:${todayStr}:ALL:ALL`,
          DATA_FRESH_MS,
          DATA_STALE_MS,
          () => getDyeingSummary({ mode: 'yarn', fromDate: monthStartStr, toDate: todayStr, orderCategory: 'ALL' }),
          true
        );
        await fetchWithDedupe(
          `dyeing:cloth:${monthStartStr}:${todayStr}:ALL:ALL`,
          DATA_FRESH_MS,
          DATA_STALE_MS,
          () => getDyeingSummary({ mode: 'cloth', fromDate: monthStartStr, toDate: todayStr, orderCategory: 'ALL', clothStage: 'ALL' }),
          true
        );
        await warmPresetBundle(todayParams, { includeBoard: true, includeStages: true });
        await fetchWithDedupe(`statusBoard:${buildDashboardKey(d90Params)}:250`, DATA_FRESH_MS, DATA_STALE_MS, () =>
          getOrdersStatusBoard({
            filters: d90Params,
            designQuery: '',
            status: 'ALL',
            sortByDays: 'overdue_desc',
            limit: 250,
            forceRefresh: true
          }), true);
        await warmPresetBundle(yearParams, { includeBoard: false, includeStages: true });
      } catch (err) {
        console.error('[Secondary Warm Error]:', err.message);
      }
    });
  })().finally(() => {
    warmPromise = null;
  });
  return warmPromise;
}

function buildDashboardKey(params) {
  const norm = (v) => {
    if (!v) return '';
    const s = String(v).trim();
    return (s.toUpperCase() === 'ALL') ? '' : s;
  };
  return JSON.stringify({
    orderNo: norm(params.orderNo),
    fromDate: norm(params.fromDate),
    toDate: norm(params.toDate),
    dateType: String(params.dateType || 'both').trim().toLowerCase(),
    merchandiser: norm(params.merchandiser),
    orderTakenBy: norm(params.orderTakenBy),
    partyName: norm(params.partyName),
    designNo: norm(params.designNo),
    designQuery: norm(params.designQuery),
    fabricType: norm(params.fabricType),
    orderCategory: norm(params.orderCategory).toUpperCase(),
    orderSize: norm(params.orderSize).toUpperCase()
  });
}

function extractFilterParams(q) {
  return {
    orderNo: q.orderNo,
    fromDate: q.fromDate,
    toDate: q.toDate,
    dateType: q.dateType || 'both',
    merchandiser: q.merchandiser,
    orderTakenBy: q.orderTakenBy,
    partyName: q.partyName,
    designNo: q.designNo,
    designQuery: q.designQuery,
    fabricType: q.fabricType,
    orderCategory: q.orderCategory || 'ALL',
    orderSize: q.orderSize || 'ALL'
  };
}

// 1. Filter dropdown options
router.get('/filters', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('filters_all', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFilterOptions(), force);
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching filter options:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Search Designs
router.get('/designs', async (req, res) => {
  try {
    const q = req.query.q || '';
    const results = await searchDesigns(q);
    res.json({ success: true, data: results });
  } catch (err) {
    console.error('Error searching designs:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3A. Progressive Endpoint: Fast Summary KPIs, Charts, Party/Merch/Fabric & Master Orders
router.get('/dashboard/summary', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const cacheKey = `summary:${buildDashboardKey(queryParams)}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, async () => {
      const t0 = Date.now();
      const data = await getDashboardSummary(queryParams, force);
      return { queryTimeMs: Date.now() - t0, appliedFilters: queryParams, ...data };
    }, force);

    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error generating dashboard summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3B. Progressive Endpoint: Stage-Wise Delay Analysis, Critical Delays & Upcoming Pending
router.get('/dashboard/stages', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const cacheKey = `stages:${buildDashboardKey(queryParams)}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, async () => {
      const t0 = Date.now();
      const data = await getDashboardStages(queryParams, force);
      return { queryTimeMs: Date.now() - t0, appliedFilters: queryParams, ...data };
    }, force);

    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error generating dashboard stages:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Full Dashboard Endpoint (backwards compatible)
router.get('/dashboard', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const cacheKey = `dash:${buildDashboardKey(queryParams)}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, async () => {
      const t0 = Date.now();
      const data = await getDashboardData(queryParams, force);
      return { queryTimeMs: Date.now() - t0, appliedFilters: queryParams, ...data };
    }, force);

    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error generating dashboard data:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3C. Single-Line Order Status & Timeline Board (sorted by days + multi-design search)
router.get('/orders/status-board', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const {
      designQuery = '',
      status = 'ALL',
      sortByDays = 'urgent_first',
      limit = 250
    } = req.query;
    const parsedLimit = parseInt(limit, 10) || 250;
    const cacheKey = `statusBoard:${buildDashboardKey(queryParams)}:${parsedLimit}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () =>
      getOrdersStatusBoard({
        filters: queryParams,
        designQuery,
        status: 'ALL',
        sortByDays: 'overdue_desc',
        limit: parsedLimit,
        forceRefresh: force
      }), force);
    const viewPayload = filterAndSortStatusBoard(result.data, status, sortByDays);
    res.json({ success: true, cached: result.cached, ...viewPayload });
  } catch (err) {
    console.error('Error fetching orders status board:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Order Journey / Timeline for a specific order
router.get('/order/:id', async (req, res) => {
  try {
    const id = req.params.id;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Order No or Design No is required.' });
    }

    const cacheKey = `order:${String(id).trim().toLowerCase()}`;
    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () => getOrderJourney(id), req.query.refresh === '1');
    if (!result.data) {
      return res.status(404).json({ success: false, error: `Order or Design ${id} not found.` });
    }

    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching order journey:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Orders List filtered by status, search, and page (for interactive KPI cards)
router.get('/orders', async (req, res) => {
  try {
    const {
      status = 'ALL',
      search = '',
      page = 1,
      limit = 100,
      sortBy = 'orderNo',
      sortDir = 'desc'
    } = req.query;

    const filters = {
      ...extractFilterParams(req.query),
      sortBy,
      sortDir
    };
    const result = await getFilteredOrders({
      filters,
      status,
      search,
      page: parseInt(page, 10) || 1,
      limit: limit === 'all' ? 'all' : (parseInt(limit, 10) || 100)
    });

    res.json(result);
  } catch (err) {
    console.error('Error fetching filtered orders:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Google Calendar Events (Read-only proxy using backend GOOGLE_CALENDAR_API_KEY & GOOGLE_CALENDAR_ID)
router.get('/calendar/events', async (req, res) => {
  try {
    const { from, to, refresh } = req.query;
    const timeMin = from ? new Date(`${from}T00:00:00.000Z`).toISOString() : undefined;
    const timeMax = to ? new Date(`${to}T23:59:59.999Z`).toISOString() : undefined;
    const data = await getCalendarEvents({
      timeMin,
      timeMax,
      forceRefresh: refresh === '1'
    });
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('Error fetching Google Calendar events:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7A. Yarn Department Summary (Design-No based Inward / Outward / Destination Tracking)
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

    const viewPayload = filterAndSortYarnOrders(result.data, { yarnFilter, sortBy, limit });
    res.json({ success: true, cached: result.cached, dateScope: scope, ...viewPayload });
  } catch (err) {
    console.error('Error fetching yarn summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7B. Yarn Department Design Drill-Down (Requirements, Greige Outward DCs, Dyed Inward & Outward DCs, Returns)
router.get('/yarn/design/:designNo', async (req, res) => {
  try {
    const id = req.params.designNo;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Design No or Order No is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `yarnDesign:${String(id).trim().toLowerCase()}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getDesignYarnDetail(id),
      force
    );
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No yarn records found for ${id}.` });
    }
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching yarn detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.warmLandingCaches = warmLandingCaches;
// 7C. Yarn Department Store Mill Purchase Inward DCs (for Store Purchase Inward card click)
router.get('/yarn/purchase-inward', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const fromDate = req.query.fromDate || '';
    const toDate = req.query.toDate || '';
    const cacheKey = `yarnPurchaseInward:${fromDate}:${toDate}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getStorePurchaseInwardDcs(fromDate, toDate),
      force
    );
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching purchase inward DCs:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8A. Greigh Section Summary (Cloth Reports: Design-Wise Inward, Grey Checking, Outward & Grey Sales)
router.get('/greigh/summary', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const {
      greighFilter = 'ALL',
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

    const viewPayload = filterAndSortGreighOrders(result.data, { greighFilter, sortBy, limit });
    res.json({ success: true, cached: result.cached, dateScope: scope, ...viewPayload });
  } catch (err) {
    console.error('Error fetching greigh summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8B. Greigh Section Cloth Reports Registers (Direct Inward DCs & Outward DCs)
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
    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error fetching greigh registers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8B-2. Greigh Section Design-to-Design Cloth Transfers (From Design No -> To Design No)
router.get('/greigh/transfers', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const fromDate = String(req.query.fromDate || '').trim();
    const toDate = String(req.query.toDate || '').trim();
    const designQuery = String(req.query.designQuery || req.query.designNo || req.query.orderNo || '').trim();
    const subType = String(req.query.subType || 'ALL').trim();
    const orderCategory = String(req.query.orderCategory || 'ALL').trim();
    const limit = Number(req.query.limit || 400);

    const cacheKey = `greighTrf:${JSON.stringify({ fromDate, toDate, designQuery, subType, orderCategory, limit })}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getGreighClothTransfers({ fromDate, toDate, designQuery, subType, orderCategory, limit }),
      force
    );
    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error fetching greigh design transfers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8C. Greigh Section Design Drill-Down (Inward DCs, Grey Checking Lots, Outward DCs, Direct Grey Sales)
router.get('/greigh/design/:designNo', async (req, res) => {
  try {
    const id = req.params.designNo;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Design No or Order No is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `greighDesign:${String(id).trim().toLowerCase()}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getDesignGreighDetail(id),
      force
    );
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No greigh fabric records found for ${id}.` });
    }
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching greigh design detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9A. Finished Cloth Inward Filter Options (Cloth_Pur_Inw)
router.get('/finished/filters', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe(
      'finishedFiltersAll',
      FILTERS_FRESH_MS,
      FILTERS_STALE_MS,
      () => getFinishedInwardFilterOptions(),
      force
    );
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching finished cloth filters:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9B. Finished Cloth Inward Register (Cloth_Pur_Inw)
router.get('/finished/inward', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const params = {
      fromDate: String(req.query.fromDate || '').trim(),
      toDate: String(req.query.toDate || '').trim(),
      designQuery: String(req.query.designQuery || req.query.designNo || '').trim(),
      partyName: String(req.query.partyName || 'All').trim(),
      fabricType: String(req.query.fabricType || 'All').trim(),
      yearId: String(req.query.yearId || 'ALL').trim(),
      orderCategory: String(req.query.orderCategory || 'ALL').trim(),
      inwType: String(req.query.inwType || 'ALL').trim(),
      sortBy: String(req.query.sortBy || 'date_desc').trim(),
      page: Number(req.query.page || 1),
      limit: Number(req.query.limit || 100)
    };
    const cacheKey = `finishedInw:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getFinishedInwardData(params),
      force
    );
    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error fetching finished cloth inward:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9C. Finished Cloth Design-to-Design Transfers -> Sales (Cloth_Final_Dly -> Cloth_Sales)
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
      limit: Number(req.query.limit || 100)
    };
    const cacheKey = `finishedTrf:${JSON.stringify(params)}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getFinishedClothTransfers(params),
      force
    );
    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error fetching finished cloth transfers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9D. Finished Cloth Transfer Drill-Down (Pieces -> Inward -> Sales Invoices)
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
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getFinishedTransferDetail({ dcNoFull, fromDesign, toDesign }),
      force
    );
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching finished transfer detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10A. Dyeing Department Summary (Orders split across vendors — Yarn & Cloth Dyeing)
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
      () => getDyeingSummary({ mode, fromDate, toDate, orderCategory, clothStage }),
      force
    );

    const viewPayload = filterAndSortDyeingSummary(result.data, {
      splitFilter: req.query.splitFilter || 'ALL',
      statusFilter: req.query.statusFilter || 'ALL',
      vendorName: req.query.vendorName || 'All',
      merchandiser: req.query.merchandiser || 'All',
      designQuery: req.query.designQuery || '',
      sortBy: req.query.sortBy || 'split_desc',
      limit: req.query.limit || 400
    });
    res.json({ success: true, cached: result.cached, ...viewPayload });
  } catch (err) {
    console.error('Error fetching dyeing summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10B. Dyeing Order Split Drill-Down (across Yarn + Cloth Dyeing, DCs, Bills & Lab Reports)
router.get('/dyeing/order/:designNo', async (req, res) => {
  try {
    const designNo = String(req.params.designNo || '').trim();
    if (!designNo) {
      return res.status(400).json({ success: false, error: 'Design No is required.' });
    }
    const force = req.query.refresh === '1';
    const cacheKey = `dyeingOrder:${designNo.toLowerCase()}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getDyeingOrderDetail(designNo),
      force
    );
    if (!result.data) {
      return res.status(404).json({ success: false, error: `No dyeing records found for ${designNo}.` });
    }
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching dyeing order detail:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10C. Dyeing Database Tables & Views Inventory (strictly read-only metadata)
router.get('/dyeing/tables', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe(
      'dyeingTableInventory',
      FILTERS_FRESH_MS,
      FILTERS_STALE_MS,
      () => getDyeingTableInventory(),
      force
    );
    res.json({ success: true, cached: result.cached, data: result.data });
  } catch (err) {
    console.error('Error fetching dyeing table inventory:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10D. Dyeing Allow-Listed Read-Only Table Data Explorer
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
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getDyeingTableRows(params),
      force
    );
    res.json({ success: true, cached: result.cached, ...result.data });
  } catch (err) {
    console.error('Error fetching dyeing table rows:', err);
    const status = /Invalid or unsupported/i.test(err.message) ? 400 : 500;
    res.status(status).json({ success: false, error: err.message });
  }
});

module.exports = router;
