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
const { fetchWithDedupe, getOrBuildResponsePayload } = require('../utils/cache');
const { buildDashboardKey, extractFilterParams } = require('../utils/queryParams');

const FILTERS_FRESH_MS = 10 * 60 * 1000;
const FILTERS_STALE_MS = 60 * 60 * 1000;
const DATA_FRESH_MS = 2 * 60 * 1000;
const DATA_STALE_MS = 20 * 60 * 1000;

// 1. Filter dropdown options
router.get('/filters', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const result = await fetchWithDedupe('filters_all', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFilterOptions(), force);
    const entry = getOrBuildResponsePayload('resp:filters_all', result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching filter options:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Search Designs
router.get('/designs', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const cacheKey = `designs:${q.toLowerCase()}`;
    const result = await fetchWithDedupe(cacheKey, FILTERS_FRESH_MS, FILTERS_STALE_MS, () => searchDesigns(q));
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error searching designs:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3A. Dashboard Summary KPIs, Charts & Distributions
router.get('/dashboard/summary', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const keySuffix = buildDashboardKey(queryParams);
    const cacheKey = `summary:${keySuffix}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, async () => {
      const t0 = Date.now();
      const data = await getDashboardSummary(queryParams, force);
      return { queryTimeMs: Date.now() - t0, appliedFilters: queryParams, ...data };
    }, force);

    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error generating dashboard summary:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3B. Dashboard Stage-Wise Delay Analysis & Upcoming Pending
router.get('/dashboard/stages', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const keySuffix = buildDashboardKey(queryParams);
    const cacheKey = `stages:${keySuffix}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, async () => {
      const t0 = Date.now();
      const data = await getDashboardStages(queryParams, force);
      return { queryTimeMs: Date.now() - t0, appliedFilters: queryParams, ...data };
    }, force);

    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error generating dashboard stages:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3C. Full Dashboard Endpoint (backwards compatible)
router.get('/dashboard', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const queryParams = extractFilterParams(req.query);
    const keySuffix = buildDashboardKey(queryParams);
    const cacheKey = `dash:${keySuffix}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, async () => {
      const t0 = Date.now();
      const data = await getDashboardData(queryParams, force);
      return { queryTimeMs: Date.now() - t0, appliedFilters: queryParams, ...data };
    }, force);

    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      ...result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error generating dashboard data:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3D. Single-Line Order Status & Timeline Board (pre-compressed response cache per status+sort)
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
    const keySuffix = buildDashboardKey(queryParams);
    const cacheKey = `statusBoard:${keySuffix}:${parsedLimit}`;

    const result = await fetchWithDedupe(cacheKey, DATA_FRESH_MS, DATA_STALE_MS, () =>
      getOrdersStatusBoard({
        filters: queryParams,
        designQuery,
        status: 'ALL',
        sortByDays: 'overdue_desc',
        limit: parsedLimit,
        forceRefresh: force
      }), force);

    const respKey = `resp:${cacheKey}:${String(status).toUpperCase()}:${String(sortByDays)}`;
    const entry = getOrBuildResponsePayload(respKey, result.timestamp, () => {
      const viewPayload = filterAndSortStatusBoard(result.data, status, sortByDays);
      return { success: true, cached: true, ...viewPayload };
    });
    res.sendCachedJson(entry);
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

    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      success: true,
      cached: true,
      data: result.data
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching order journey:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Orders List filtered by status, search, and page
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

    const force = req.query.refresh === '1';
    const filters = {
      ...extractFilterParams(req.query),
      sortBy,
      sortDir
    };
    const parsedPage = parseInt(page, 10) || 1;
    const parsedLimit = limit === 'all' ? 'all' : (parseInt(limit, 10) || 100);
    const cacheKey = `ordersList:${buildDashboardKey(filters)}:${String(status).toUpperCase()}:${String(search).toLowerCase()}:${sortBy}:${sortDir}:${parsedPage}:${parsedLimit}`;
    const result = await fetchWithDedupe(
      cacheKey,
      DATA_FRESH_MS,
      DATA_STALE_MS,
      () => getFilteredOrders({
        filters,
        status,
        search,
        page: parsedPage,
        limit: parsedLimit
      }),
      force
    );
    const entry = getOrBuildResponsePayload(`resp:${cacheKey}`, result.timestamp, () => ({
      ...result.data,
      cached: true
    }));
    res.sendCachedJson(entry);
  } catch (err) {
    console.error('Error fetching filtered orders:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Google Calendar Events (Read-only proxy)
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

module.exports = router;
