const zlib = require('zlib');

/**
 * In-memory Stale-While-Revalidate (SWR) cache with inflight deduplication
 * and optional pre-serialized JSON + gzip payload buffering for instant API hits.
 */
const DEFAULT_MAX_ENTRIES = 300;
const cache = new Map();
const inflight = new Map();
const responseCache = new Map();

function setCached(key, data, maxEntries = DEFAULT_MAX_ENTRIES) {
  if (cache.size >= maxEntries) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, { data, timestamp: Date.now() });
}

function getCached(key, maxAgeMs) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (maxAgeMs !== undefined && (Date.now() - entry.timestamp) > maxAgeMs) return null;
  return entry;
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
        bg.catch(() => {});
      }
      return { cached: true, data: entry.data, timestamp: entry.timestamp };
    }
    if (inflight.has(key)) {
      const data = await inflight.get(key);
      const latest = cache.get(key);
      return { cached: true, data, timestamp: latest ? latest.timestamp : Date.now() };
    }
  }

  const staleFallback = cache.get(key);
  const p = (async () => {
    try {
      const data = await loaderFn();
      setCached(key, data);
      return data;
    } catch (err) {
      if (staleFallback) {
        console.warn(`[Cache Fallback] Serving last cached snapshot for ${key}:`, err.message);
        return staleFallback.data;
      }
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  const data = await p;
  const latest = cache.get(key);
  return { cached: false, data, timestamp: latest ? latest.timestamp : Date.now() };
}

/**
 * Cache pre-serialized JSON string + gzipped Buffer keyed by (cacheKey, versionTs)
 * so repeated hits on large payloads (e.g., 2 MB Status Board) bypass JSON.stringify & zlib.gzip.
 */
function getOrBuildResponsePayload(respKey, versionTs, payloadFactory) {
  const existing = responseCache.get(respKey);
  if (existing && existing.versionTs === versionTs) {
    return existing;
  }

  const obj = payloadFactory();
  const jsonBuf = Buffer.from(JSON.stringify(obj), 'utf8');
  const gzipBuf = jsonBuf.length >= 1024 ? zlib.gzipSync(jsonBuf, { level: 6 }) : null;
  const entry = { versionTs, jsonBuf, gzipBuf, etag: `"${versionTs}-${jsonBuf.length}"` };

  if (responseCache.size >= 180) {
    responseCache.delete(responseCache.keys().next().value);
  }
  responseCache.set(respKey, entry);
  return entry;
}

function getCacheStats() {
  return {
    dataEntries: cache.size,
    inflightCount: inflight.size,
    responseEntries: responseCache.size
  };
}

module.exports = {
  setCached,
  getCached,
  fetchWithDedupe,
  getOrBuildResponsePayload,
  getCacheStats
};
