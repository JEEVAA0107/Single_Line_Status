const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const zlib = require('zlib');
const express = require('express');
const cors = require('cors');
const readOnlyGuard = require('./middleware/readOnlyGuard');
const { getPool } = require('./config/db');
const otdRoutes = require('./routes/otdRoutes');

const app = express();
const PORT = process.env.PORT || 5050;

// Middleware
app.use(cors());
app.use(express.json());

// Lightweight built-in Gzip compression for JSON API payloads (>= 1KB)
app.use((req, res, next) => {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (!acceptEncoding.includes('gzip')) return next();

  const origJson = res.json.bind(res);
  res.json = (body) => {
    const jsonStr = JSON.stringify(body);
    if (jsonStr.length < 1024) {
      return origJson(body);
    }
    zlib.gzip(Buffer.from(jsonStr, 'utf8'), (err, compressed) => {
      if (err) return origJson(body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(compressed);
    });
    return res;
  };
  next();
});

// Strict Read-Only Guard
app.use(readOnlyGuard);

// API Health Check
app.get('/api/health', async (req, res) => {
  try {
    const pool = await getPool();
    res.json({
      status: 'healthy',
      database: 'connected',
      mode: 'STRICT_READ_ONLY',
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

// Mount OTD Routes
app.use('/api', otdRoutes);

// Serve static frontend assets (versioned via ?v=... in HTML)
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir, {
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// Clean URL route for dedicated Order Journey page (/order/:id)
app.get('/order/:id', (req, res) => {
  res.sendFile(path.join(publicDir, 'order.html'));
});

// Clean URL route for Single-Line Order Status Board (/orders-status)
app.get(['/orders-status', '/orders-timeline'], (req, res) => {
  res.sendFile(path.join(publicDir, 'orders-status.html'));
});

// Clean URL route for Yarn Department page (/yarn)
app.get(['/yarn', '/yarn-department'], (req, res) => {
  res.sendFile(path.join(publicDir, 'yarn.html'));
});

// Clean URL route for Greigh Section page (/greigh)
app.get(['/greigh', '/greigh-section'], (req, res) => {
  res.sendFile(path.join(publicDir, 'greigh.html'));
});

// Clean URL route for Finished Cloth Inward page (/finished)
app.get(['/finished', '/finished-cloth', '/cloth-pur-inw'], (req, res) => {
  res.sendFile(path.join(publicDir, 'finished.html'));
});

// Clean URL route for Dyeing Department page (/dyeing, /dying)
app.get(['/dyeing', '/dying', '/dyeing-department'], (req, res) => {
  res.sendFile(path.join(publicDir, 'dyeing.html'));
});

// SPA Fallback (compatible with Express 5)
app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'Endpoint not found' });
  }
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Start Server
const server = app.listen(PORT, async () => {
  console.log(`================================================================`);
  console.log(` Dinesh Exports Pvt Ltd • (The House Of Textiles)`);
  console.log(` On-Time Delivery & Order Stage Performance Dashboard`);
  console.log(` Mode: STRICT READ-ONLY`);
  console.log(` Local URL: http://localhost:${PORT}`);
  console.log(` Database:  ${process.env.DB_NAME || 'Dinesh_Weaving_ERP'} @ ${process.env.DB_SERVER || '192.168.0.150'}`);
  console.log(`================================================================`);

  try {
    await getPool();
    console.log('[Startup] Verified read-only connection to production ERP.');
    if (typeof otdRoutes.warmLandingCaches === 'function') {
      const tWarm = Date.now();
      await otdRoutes.warmLandingCaches();
      console.log(`[Startup] Pre-warmed landing & status board caches in ${Date.now() - tWarm}ms.`);
      let isWarming = false;
      setInterval(() => {
        if (isWarming) return;
        isWarming = true;
        otdRoutes.warmLandingCaches()
          .catch(err => console.error('[Cache Refresh Error]:', err.message))
          .finally(() => { isWarming = false; });
      }, 60 * 1000);
    }
  } catch (err) {
    console.error('[Startup Warning] Initial DB connection check:', err.message);
  }
});

server.on('error', (err) => {
  console.error('[Server Listen Error]:', err.message);
});
