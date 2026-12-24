const express = require('express');
const router = express.Router();
const { getPool } = require('../config/db');
const { getCacheStats, fetchWithDedupe, getOrBuildResponsePayload } = require('../utils/cache');
const { buildDashboardKey, extractFilterParams } = require('../utils/queryParams');
const {
  getFilterOptions,
  getDashboardSummary,
  getDashboardStages,
  getOrdersStatusBoard,
  filterAndSortStatusBoard
} = require('../services/otdService');
const { getYarnDepartmentSummary } = require('../services/yarnService');
const { getGreighSectionSummary } = require('../services/greighService');
const {
  getFinishedInwardFilterOptions,
  getFinishedInwardData,
  getFinishedClothTransfers
} = require('../services/finishedClothService');
const { getDyeingSummary, getDyeingTableInventory } = require('../services/dyeingService');
const { getStockOverview, getStockReport } = require('../services/stockService');
const { getClothProcessStock } = require('../services/clothProcessStockService');
const { getGreyStockReport } = require('../services/greyStockService');
const { getDyedColorStock } = require('../services/dyedColorStockService');

const otdRoutes = require('./otdRoutes');
const departmentRoutes = require('./departmentRoutes');

const FILTERS_FRESH_MS = 10 * 60 * 1000;
const FILTERS_STALE_MS = 60 * 60 * 1000;
const DATA_FRESH_MS = 2 * 60 * 1000;
const DATA_STALE_MS = 20 * 60 * 1000;

// Health Check (strict read-only status + cache telemetry)
router.get('/health', async (req, res) => {
  try {
    await getPool();
    res.json({
      status: 'healthy',
      database: 'connected',
      mode: 'STRICT_READ_ONLY',
      cache: getCacheStats(),
      serverTime: new Date().toISOString()
    });
  } catch (err) {
    res.status(503).json({
      status: 'unhealthy',
      database: 'disconnected',
      mode: 'STRICT_READ_ONLY',
      error: err.message
    });
  }
});

router.use('/', otdRoutes);
router.use('/', departmentRoutes);

let warmPromise = null;

async function warmPresetBundle(params, { includeBoard = true, includeStages = true } = {}) {
  const keySuffix = buildDashboardKey(params);
  const summaryRes = await fetchWithDedupe(`summary:${keySuffix}`, DATA_FRESH_MS, DATA_STALE_MS, async () => {
    const t0 = Date.now();
    const data = await getDashboardSummary(params, true);
    return { queryTimeMs: Date.now() - t0, appliedFilters: params, ...data };
  }, true);

  // Pre-build compressed response buffer so first user hit takes <3ms
  getOrBuildResponsePayload(`resp:summary:${keySuffix}`, summaryRes.timestamp, () => ({
    success: true,
    cached: true,
    ...summaryRes.data
  }));

  const followups = [];
  if (includeStages) {
    followups.push(
      fetchWithDedupe(`stages:${keySuffix}`, DATA_FRESH_MS, DATA_STALE_MS, async () => {
        const t0 = Date.now();
        const data = await getDashboardStages(params, false);
        return { queryTimeMs: Date.now() - t0, appliedFilters: params, ...data };
      }, true).then(stRes => {
        getOrBuildResponsePayload(`resp:stages:${keySuffix}`, stRes.timestamp, () => ({
          success: true,
          cached: true,
          ...stRes.data
        }));
      })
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
        }), true).then(bdRes => {
        for (const sortMode of ['urgent_first', 'overdue_desc']) {
          getOrBuildResponsePayload(`resp:statusBoard:${keySuffix}:250:ALL:${sortMode}`, bdRes.timestamp, () => ({
            success: true,
            cached: true,
            ...filterAndSortStatusBoard(bdRes.data, 'ALL', sortMode)
          }));
        }
      })
    );
  }
  if (followups.length > 0) {
    await Promise.all(followups);
  }
}

function yieldTick() {
  return new Promise(resolve => setImmediate(resolve));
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

    // Critical path: Filters + Default Month Dashboard & Status Board
    const [filtersRes] = await Promise.all([
      fetchWithDedupe('filters_all', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFilterOptions(), true),
      warmPresetBundle(monthParams, { includeBoard: true, includeStages: true })
    ]);
    getOrBuildResponsePayload('resp:filters_all', filtersRes.timestamp, () => ({
      success: true,
      cached: true,
      data: filtersRes.data
    }));

    // Secondary presets warmed sequentially with event-loop yields so active users stay responsive
    setImmediate(async () => {
      try {
        const jobs = [
          () => fetchWithDedupe(
            `yarn:${buildDashboardKey(monthParams)}:orders`,
            DATA_FRESH_MS,
            DATA_STALE_MS,
            () => getYarnDepartmentSummary({ filters: monthParams, dateScope: 'orders', forceRefresh: false }),
            true
          ),
          () => fetchWithDedupe(
            `greigh:${buildDashboardKey(monthParams)}:movement`,
            DATA_FRESH_MS,
            DATA_STALE_MS,
            () => getGreighSectionSummary({ filters: monthParams, dateScope: 'movement', forceRefresh: false }),
            true
          ),
          () => fetchWithDedupe('finishedFiltersAll', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFinishedInwardFilterOptions(), true),
          () => {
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
            return fetchWithDedupe(`finishedInw:${JSON.stringify(defaultFinParams)}`, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedInwardData(defaultFinParams), true);
          },
          () => {
            const defaultTrfParams = {
              fromDate: '',
              toDate: '',
              designQuery: '',
              dcType: 'ALL',
              salesStatus: 'ALL',
              orderCategory: 'ALL',
              sortBy: 'date_desc',
              page: 1,
              limit: 100
            };
            return fetchWithDedupe(`finishedTrf:${JSON.stringify(defaultTrfParams)}`, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedClothTransfers(defaultTrfParams), true);
          },
          () => fetchWithDedupe(
            `dyeing:yarn:${monthStartStr}:${todayStr}:ALL:ALL`,
            DATA_FRESH_MS,
            DATA_STALE_MS,
            () => getDyeingSummary({ mode: 'yarn', fromDate: monthStartStr, toDate: todayStr, orderCategory: 'ALL' }),
            true
          ),
          () => fetchWithDedupe(
            `dyeing:cloth:${monthStartStr}:${todayStr}:ALL:ALL`,
            DATA_FRESH_MS,
            DATA_STALE_MS,
            () => getDyeingSummary({ mode: 'cloth', fromDate: monthStartStr, toDate: todayStr, orderCategory: 'ALL', clothStage: 'ALL' }),
            true
          ),
          () => fetchWithDedupe('dyeingTableInventory', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getDyeingTableInventory(), true),
          () => fetchWithDedupe('stock:overview', DATA_FRESH_MS, DATA_STALE_MS, () => getStockOverview({ forceRefresh: false }), true).then(stOv => {
            getOrBuildResponsePayload('resp:stock:overview', stOv.timestamp, () => ({ success: true, cached: true, ...stOv.data }));
          }),
          () => {
            const p = { type: 'inhouse', fromDate: '', toDate: '', greyOnly: true, balanceFilter: 'POSITIVE', godown: 'ALL', orgSh: 'ALL', yarnCount: 'ALL', search: '', sortBy: 'bal_desc', viewMode: 'detail', page: 1, limit: 100, forceRefresh: false };
            const k = `stock:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getStockReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { partyName: 'ALL', division: 'ALL', balanceFilter: 'POSITIVE', search: '', sortBy: 'bal_desc', viewMode: 'detail', page: 1, limit: 100, forceRefresh: false };
            const k = `cps:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getClothProcessStock(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { stockMode: 'grey', viewMode: 'detail', greyBucket: 'ALL', partyName: 'ALL', merchandiser: 'ALL', fabricType: 'ALL', division: 'ALL', fromDate: '', toDate: '', search: '', sortBy: 'grey_desc', page: 1, limit: 100, forceRefresh: false };
            const k = `greyStock:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getGreyStockReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { viewMode: 'color', color: 'ALL', yarnCount: 'ALL', division: 'ALL', balanceFilter: 'POSITIVE', fromDate: '', toDate: '', search: '', sortBy: 'bal_desc', page: 1, limit: 100, forceRefresh: false };
            const k = `dcs:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getDyedColorStock(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => warmPresetBundle(todayParams, { includeBoard: true, includeStages: true }),
          () => fetchWithDedupe(`statusBoard:${buildDashboardKey(d90Params)}:250`, DATA_FRESH_MS, DATA_STALE_MS, () =>
            getOrdersStatusBoard({
              filters: d90Params,
              designQuery: '',
              status: 'ALL',
              sortByDays: 'overdue_desc',
              limit: 250,
              forceRefresh: true
            }), true),
          () => warmPresetBundle(yearParams, { includeBoard: false, includeStages: true })
        ];

        for (const runJob of jobs) {
          await runJob();
          await yieldTick();
        }
      } catch (err) {
        console.error('[Secondary Warm Error]:', err.message);
      }
    });
  })().finally(() => {
    warmPromise = null;
  });
  return warmPromise;
}

router.warmLandingCaches = warmLandingCaches;

module.exports = router;
