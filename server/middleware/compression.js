const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const COMPRESSIBLE_EXT_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8'
};

// Cached compressed static assets keyed by absolute file path + mtimeMs
const staticAssetCache = new Map();

function acceptsGzip(req) {
  return String(req.headers['accept-encoding'] || '').includes('gzip');
}

/**
 * Send a pre-serialized/pre-gzipped JSON buffer entry with ETag + 304 support.
 */
function sendCachedJson(req, res, entry) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');
  if ((req.query && req.query.refresh === '1') || (res.locals && res.locals.noStore)) {
    res.setHeader('Cache-Control', 'no-store');
  } else {
    res.setHeader('Cache-Control', 'private, max-age=30, stale-while-revalidate=120');
  }
  if (entry.etag && !(res.locals && res.locals.noStore)) {
    res.setHeader('ETag', entry.etag);
    if (req.headers['if-none-match'] === entry.etag && !(req.query && req.query.refresh === '1')) {
      return res.status(304).end();
    }
  }
  if (entry.gzipBuf && acceptsGzip(req)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', entry.gzipBuf.length);
    return res.end(entry.gzipBuf);
  }
  res.setHeader('Content-Length', entry.jsonBuf.length);
  return res.end(entry.jsonBuf);
}

/**
 * Express middleware adding gzip compression for JSON API payloads (>= 1KB)
 * and attaching res.sendCachedJson(entry).
 */
function jsonCompressionMiddleware(req, res, next) {
  res.sendCachedJson = (entry) => sendCachedJson(req, res, entry);

  if (!acceptsGzip(req)) return next();

  const origJson = res.json.bind(res);
  res.json = (body) => {
    const jsonStr = JSON.stringify(body);
    if (jsonStr.length < 1024) {
      return origJson(body);
    }
    const buf = Buffer.from(jsonStr, 'utf8');
    zlib.gzip(buf, { level: 6 }, (err, compressed) => {
      if (err) return origJson(body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', compressed.length);
      res.end(compressed);
    });
    return res;
  };
  next();
}

function loadStaticAsset(absPath) {
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) return null;

  const existing = staticAssetCache.get(absPath);
  if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
    return existing;
  }

  const ext = path.extname(absPath).toLowerCase();
  const contentType = COMPRESSIBLE_EXT_MIME[ext];
  if (!contentType) return null;

  const rawBuf = fs.readFileSync(absPath);
  const gzipBuf = rawBuf.length >= 512 ? zlib.gzipSync(rawBuf, { level: 6 }) : null;
  const etag = `"s-${stat.size}-${Math.floor(stat.mtimeMs)}"`;

  const entry = { mtimeMs: stat.mtimeMs, size: stat.size, contentType, rawBuf, gzipBuf, etag, ext };
  staticAssetCache.set(absPath, entry);
  return entry;
}

/**
 * Send a single HTML/text file using the in-memory gzip + ETag cache.
 */
function sendCompressedFile(req, res, absPath) {
  try {
    const entry = loadStaticAsset(absPath);
    if (!entry) return res.sendFile(absPath);

    res.setHeader('Content-Type', entry.contentType);
    res.setHeader('ETag', entry.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (entry.ext === '.html') {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (req.url.includes('?v=')) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }

    if (req.headers['if-none-match'] === entry.etag) {
      return res.status(304).end();
    }

    if (entry.gzipBuf && acceptsGzip(req)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', entry.gzipBuf.length);
      return res.end(entry.gzipBuf);
    }
    res.setHeader('Content-Length', entry.rawBuf.length);
    return res.end(entry.rawBuf);
  } catch {
    return res.sendFile(absPath);
  }
}

/**
 * Express middleware that intercepts GET/HEAD requests for static text files
 * under publicDir and serves cached gzip + ETag responses in <1ms.
 */
function createCompressedStaticMiddleware(publicDir) {
  const rootResolved = path.resolve(publicDir);

  return function compressedStaticMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api')) return next();

    let relPath = req.path === '/' ? '/index.html' : req.path;
    try {
      relPath = decodeURIComponent(relPath);
    } catch {
      return next();
    }

    const ext = path.extname(relPath).toLowerCase();
    if (!COMPRESSIBLE_EXT_MIME[ext]) return next();

    const absPath = path.resolve(rootResolved, `.${relPath}`);
    if (!absPath.startsWith(rootResolved + path.sep) && absPath !== path.join(rootResolved, 'index.html')) {
      return next();
    }

    if (!fs.existsSync(absPath)) return next();
    return sendCompressedFile(req, res, absPath);
  };
}

module.exports = {
  jsonCompressionMiddleware,
  createCompressedStaticMiddleware,
  sendCompressedFile,
  sendCachedJson
};
