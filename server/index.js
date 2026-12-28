const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const { createApp } = require('./app');
const { getPool } = require('./config/db');

const PORT = Number(process.env.PORT) || 5050;
const WARM_INTERVAL_MS = 3 * 60 * 1000; // Gentle 3-min refresh (SWR keeps hits instant without hammering SQL)

const app = createApp();
let warmTimer = null;

const server = app.listen(PORT, async () => {
  console.log('================================================================');
  console.log(' Dinesh Exports Pvt Ltd • (The House Of Textiles)');
  console.log(' Single-Line Order Status & Department Performance Dashboard');
  console.log(' Mode: STRICT READ-ONLY');
  console.log(` Local URL: http://localhost:${PORT}`);
  console.log(` Database:  ${process.env.DB_NAME || 'Dinesh_Weaving_ERP'} @ ${process.env.DB_SERVER || '192.168.0.150'}`);
  console.log('================================================================');

  try {
    await getPool();
    console.log('[Startup] Verified read-only connection to production ERP.');
    if (typeof app.warmLandingCaches === 'function') {
      const tWarm = Date.now();
      await app.warmLandingCaches();
      console.log(`[Startup] Pre-warmed landing & status board caches in ${Date.now() - tWarm}ms.`);
      let isWarming = false;
      warmTimer = setInterval(() => {
        if (isWarming) return;
        isWarming = true;
        app.warmLandingCaches()
          .catch(err => console.error('[Cache Refresh Error]:', err.message))
          .finally(() => { isWarming = false; });
      }, WARM_INTERVAL_MS);
    }
  } catch (err) {
    console.error('[Startup Warning] Initial DB connection check:', err.message);
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.on('error', (err) => {
  console.error('[Server Listen Error]:', err.message);
});

function shutdown(signal) {
  console.log(`[Shutdown] Received ${signal}, closing HTTP server gracefully...`);
  if (warmTimer) clearInterval(warmTimer);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));


