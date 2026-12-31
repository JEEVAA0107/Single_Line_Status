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
  filterAndSortStatusBoard,
  loadGlobalBaseRowsSnapshot,
  loadAllBpOrdersSnapshot,
  loadGlobalStageMapsSnapshot
} = require('../services/otdService');
const { getYarnDepartmentSummary, loadYarnAggSnapshot, filterAndSortYarnOrders, getStorePurchaseInwardDcs } = require('../services/yarnService');
const {
  getGreighSectionSummary,
  loadGreighAggSnapshot,
  filterAndSortGreighOrders,
  getGreighClothRegisters,
  getGreighClothTransfers
} = require('../services/greighService');
const {
  getFinishedInwardFilterOptions,
  loadFinishedInwardSnapshot,
  getFinishedInwardData,
  getFinishedClothTransfers
} = require('../services/finishedClothService');
const { getDyeingSummary, filterAndSortDyeingSummary, getDyeingTableInventory } = require('../services/dyeingService');
const { getStockOverview, getStockReport } = require('../services/stockService');
const { getClothProcessStock } = require('../services/clothProcessStockService');
const { getGreyStockReport } = require('../services/greyStockService');
const { getDyedColorStock } = require('../services/dyedColorStockService');
const { getOcrPnlReport } = require('../services/ocrPnlService');
const { getProcessDesignStatus, getProcessPoLifecycle } = require('../services/processDesignStatusService');
const { loadVendorInspectionSnapshot, getVendorInspectionReport } = require('../services/vendorInspectionService');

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
          () => loadGlobalBaseRowsSnapshot(false),
          () => loadAllBpOrdersSnapshot(false),
          () => loadGlobalStageMapsSnapshot(false),
          () => loadYarnAggSnapshot(false),
          () => loadGreighAggSnapshot(false),
          () => loadFinishedInwardSnapshot(false),
          () => getProcessDesignStatus({ limit: 100, page: 1 }),
          () => getProcessPoLifecycle({ limit: 100, page: 1 }),
          () => loadVendorInspectionSnapshot(false).then(() => {
            const p = { viewMode: 'grouped', group: 'ALL', machineType: 'ALL', stationGroup: 'ALL', checkerScope: 'ALL', statusFilter: 'ALL', division: 'ALL', yearId: 'ALL', inwType: 'ALL', vendor: 'ALL', checker: 'ALL', defect: 'ALL', buyer: 'ALL', merchandiser: 'ALL', dateBasis: 'chk', preset: 'today', fromDate: '', toDate: '', fromTime: '', toTime: '', chkHour: '', search: '', sortBy: 'chk_desc', page: 1, limit: 150, exportCsv: false, forceRefresh: false };
            const k = `vendorInsp:rep:v3:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, 60 * 1000, 10 * 60 * 1000, () => getVendorInspectionReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          }),
          () => fetchWithDedupe(
            `yarn:${buildDashboardKey(monthParams)}:orders`,
            DATA_FRESH_MS,
            DATA_STALE_MS,
            () => getYarnDepartmentSummary({ filters: monthParams, dateScope: 'orders', forceRefresh: false }),
            true
          ).then(r => {
            const viewOpts = { yarnFilter: 'ALL', sortBy: 'activity_desc', limit: 300 };
            getOrBuildResponsePayload(`resp:yarn:${buildDashboardKey(monthParams)}:orders:ALL:activity_desc:300`, r.timestamp, () => ({
              success: true, cached: true, dateScope: 'orders', ...filterAndSortYarnOrders(r.data, viewOpts)
            }));
          }),
          () => fetchWithDedupe(
            `greigh:${buildDashboardKey(monthParams)}:movement`,
            DATA_FRESH_MS,
            DATA_STALE_MS,
            () => getGreighSectionSummary({ filters: monthParams, dateScope: 'movement', forceRefresh: false }),
            true
          ).then(r => {
            const viewOpts = { greighFilter: 'ALL', millName: 'All', sortBy: 'activity_desc', limit: 300 };
            getOrBuildResponsePayload(`resp:greigh:${buildDashboardKey(monthParams)}:movement:ALL:All:activity_desc:300`, r.timestamp, () => ({
              success: true, cached: true, dateScope: 'movement', ...filterAndSortGreighOrders(r.data, viewOpts)
            }));
          }),
          () => fetchWithDedupe('finishedFiltersAll', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getFinishedInwardFilterOptions(), true).then(r => {
            getOrBuildResponsePayload('resp:finishedFiltersAll', r.timestamp, () => ({ success: true, cached: true, data: r.data }));
          }),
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
            const k = `finishedInw:${JSON.stringify(defaultFinParams)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedInwardData(defaultFinParams), true).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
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
            const k = `finishedTrf:${JSON.stringify(defaultTrfParams)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getFinishedClothTransfers(defaultTrfParams), true).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const ck = `dyeing:yarn:${monthStartStr}:${todayStr}:ALL:ALL`;
            return fetchWithDedupe(ck, DATA_FRESH_MS, DATA_STALE_MS, () => getDyeingSummary({ mode: 'yarn', fromDate: monthStartStr, toDate: todayStr, orderCategory: 'ALL' }), true).then(r => {
              const vo = { splitFilter: 'ALL', statusFilter: 'ALL', vendorName: 'All', merchandiser: 'All', designQuery: '', sortBy: 'split_desc', limit: '5000' };
              getOrBuildResponsePayload(`resp:${ck}:${JSON.stringify(vo)}`, r.timestamp, () => ({ success: true, cached: true, ...filterAndSortDyeingSummary(r.data, vo) }));
            });
          },
          () => {
            const ck = `dyeing:cloth:${monthStartStr}:${todayStr}:ALL:ALL`;
            return fetchWithDedupe(ck, DATA_FRESH_MS, DATA_STALE_MS, () => getDyeingSummary({ mode: 'cloth', fromDate: monthStartStr, toDate: todayStr, orderCategory: 'ALL', clothStage: 'ALL' }), true).then(r => {
              const vo = { splitFilter: 'ALL', statusFilter: 'ALL', vendorName: 'All', merchandiser: 'All', designQuery: '', sortBy: 'split_desc', limit: '5000' };
              getOrBuildResponsePayload(`resp:${ck}:${JSON.stringify(vo)}`, r.timestamp, () => ({ success: true, cached: true, ...filterAndSortDyeingSummary(r.data, vo) }));
            });
          },
          () => fetchWithDedupe('dyeingTableInventory', FILTERS_FRESH_MS, FILTERS_STALE_MS, () => getDyeingTableInventory(), true).then(r => {
            getOrBuildResponsePayload('resp:dyeingTableInventory', r.timestamp, () => ({ success: true, cached: true, data: r.data }));
          }),
          () => {
            const p = { viewMode: 'orders', resultFilter: 'ALL', ostStatus: 'ALL', division: 'ALL', buyer: 'ALL', merchandiser: 'ALL', countryType: 'ALL', orderType: 'ALL', fabricType: 'ALL', yearId: 'ALL', fromDate: '', toDate: '', minSpend: 0, search: '', sortBy: 'loss_asc', page: 1, limit: 100, forceRefresh: false };
            const k = `ocrPnl:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getOcrPnlReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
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
            const p = { stockMode: 'finished', viewMode: 'detail', greyBucket: 'ALL', partyName: 'ALL', merchandiser: 'ALL', fabricType: 'ALL', division: 'ALL', fromDate: '', toDate: '', search: '', sortBy: 'grey_desc', page: 1, limit: 100, forceRefresh: false };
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
          () => warmPresetBundle(d90Params, { includeBoard: true, includeStages: true }),
          () => warmPresetBundle(yearParams, { includeBoard: false, includeStages: true }),
          () => {
            const k = `yarnPurchaseInward:${monthStartStr}:${todayStr}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getStorePurchaseInwardDcs(monthStartStr, todayStr), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, data: r.data }));
            });
          },
          () => {
            const p = { direction: 'inward', fromDate: monthStartStr, toDate: todayStr, designQuery: '', partyName: '', subType: 'ALL', orderCategory: 'ALL', limit: 500 };
            const k = `greighReg:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getGreighClothRegisters(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { direction: 'outward', fromDate: monthStartStr, toDate: todayStr, designQuery: '', partyName: '', subType: 'ALL', orderCategory: 'ALL', limit: 500 };
            const k = `greighReg:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getGreighClothRegisters(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { fromDate: monthStartStr, toDate: todayStr, designQuery: '', subType: 'ALL', orderCategory: 'ALL', limit: 500 };
            const k = `greighTrf:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getGreighClothTransfers(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { viewMode: 'buyer', resultFilter: 'ALL', ostStatus: 'ALL', division: 'ALL', buyer: 'ALL', merchandiser: 'ALL', countryType: 'ALL', orderType: 'ALL', fabricType: 'ALL', yearId: 'ALL', fromDate: '', toDate: '', minSpend: 0, search: '', sortBy: 'loss_asc', page: 1, limit: 100, forceRefresh: false };
            const k = `ocrPnl:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getOcrPnlReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { viewMode: 'merch', resultFilter: 'ALL', ostStatus: 'ALL', division: 'ALL', buyer: 'ALL', merchandiser: 'ALL', countryType: 'ALL', orderType: 'ALL', fabricType: 'ALL', yearId: 'ALL', fromDate: '', toDate: '', minSpend: 0, search: '', sortBy: 'loss_asc', page: 1, limit: 100, forceRefresh: false };
            const k = `ocrPnl:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getOcrPnlReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const p = { viewMode: 'monthly', resultFilter: 'ALL', ostStatus: 'ALL', division: 'ALL', buyer: 'ALL', merchandiser: 'ALL', countryType: 'ALL', orderType: 'ALL', fabricType: 'ALL', yearId: 'ALL', fromDate: '', toDate: '', minSpend: 0, search: '', sortBy: 'loss_asc', page: 1, limit: 100, forceRefresh: false };
            const k = `ocrPnl:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getOcrPnlReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          },
          () => {
            const jobsStock = ['dyeing', 'warping', 'weaving'].map(type => {
              const p = { type, fromDate: '', toDate: '', greyOnly: true, balanceFilter: 'POSITIVE', godown: 'ALL', orgSh: 'ALL', yarnCount: 'ALL', search: '', sortBy: 'bal_desc', viewMode: 'detail', page: 1, limit: 100, forceRefresh: false };
              const k = `stock:rep:${JSON.stringify(p)}`;
              return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getStockReport(p), false).then(r => {
                getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
              });
            });
            return Promise.all(jobsStock);
          },
          () => {
            const p = { stockMode: 'all', viewMode: 'detail', greyBucket: 'ALL', partyName: 'ALL', merchandiser: 'ALL', fabricType: 'ALL', division: 'ALL', fromDate: '', toDate: '', search: '', sortBy: 'grey_desc', page: 1, limit: 100, forceRefresh: false };
            const k = `greyStock:rep:${JSON.stringify(p)}`;
            return fetchWithDedupe(k, DATA_FRESH_MS, DATA_STALE_MS, () => getGreyStockReport(p), false).then(r => {
              getOrBuildResponsePayload(`resp:${k}`, r.timestamp, () => ({ success: true, cached: true, ...r.data }));
            });
          }
        ];

        // Serialized background warming (1 job at a time + short pause) so live user requests always have free SQL connections
        for (const runJob of jobs) {
          try { await runJob(); } catch (e) { console.error('[Warm Job Error]:', e.message); }
          await new Promise(resolve => setTimeout(resolve, 150));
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
