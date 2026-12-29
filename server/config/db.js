const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
const sql = require('mssql');

const config = {
  server: process.env.DB_SERVER || '192.168.0.150',
  port: parseInt(process.env.DB_PORT || '1433', 10),
  database: process.env.DB_NAME || 'Dinesh_Weaving_ERP',
  user: process.env.DB_USER || 'sa',
  password: process.env.DB_PASSWORD || '',
  connectionTimeout: 15000,
  requestTimeout: 30000,
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true,
    connectTimeout: 15000,
    requestTimeout: 30000
  },
  pool: {
    max: 25,
    min: 5,
    idleTimeoutMillis: 60000,
    acquireTimeoutMillis: 25000
  }
};

let pool = null;
let poolPromise = null;

function isTransientDbError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '');
  if (['ETIMEOUT', 'ESOCKET', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EHOSTUNREACH', 'ENOTFOUND'].includes(code)) {
    return true;
  }
  return /Failed to connect|Connection lost|ConnectionError|Timeout|socket hang up|ResourceRequest timed out|pool is draining|closed/i.test(msg);
}

function resetPool() {
  const old = pool;
  pool = null;
  poolPromise = null;
  if (old && typeof old.close === 'function') {
    old.close().catch(() => {});
  }
}

async function getPool() {
  if (pool && pool.connected) return pool;
  if (pool && !pool.connected) resetPool();
  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(config).connect()
      .then((connectedPool) => {
        pool = connectedPool;
        connectedPool.on('error', (err) => {
          console.error('[Database] Pool error (resetting):', err.message);
          resetPool();
        });
        console.log(`[Database] Connected successfully to SQL Server [${config.database}] in STRICT READ-ONLY mode.`);
        return pool;
      })
      .catch((err) => {
        console.error('[Database] Connection failed:', err.message);
        pool = null;
        poolPromise = null;
        throw err;
      });
  }
  return poolPromise;
}

/**
 * Defensive check ensuring only SELECT / READ operations are executed
 */
const BLOCKED_SQL_PATTERNS = [
  /\bINSERT\s+INTO\b/i,
  /\bUPDATE\b/i,
  /\bDELETE\s+FROM\b/i,
  /\bDROP\s+TABLE\b/i,
  /\bDROP\s+VIEW\b/i,
  /\bDROP\s+PROCEDURE\b/i,
  /\bALTER\s+TABLE\b/i,
  /\bCREATE\s+TABLE\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bEXEC\s+/i,
  /\bEXECUTE\s+/i
];

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function executeReadOnlyQuery(queryText, params = {}, attempt = 0) {
  for (const pattern of BLOCKED_SQL_PATTERNS) {
    if (pattern.test(queryText)) {
      throw new Error(`CRITICAL SECURITY VIOLATION: Query blocked by read-only guard. Pattern matched: ${pattern}`);
    }
  }

  try {
    const p = await getPool();
    const request = p.request();

    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        request.input(key, value);
      }
    }

    const result = await request.query(queryText);
    return result.recordset;
  } catch (err) {
    if (attempt < 2 && isTransientDbError(err)) {
      const waitMs = attempt === 0 ? 350 : 900;
      console.warn(`[Database] Transient error (retry ${attempt + 1}/2 in ${waitMs}ms):`, err.message);
      if (/Failed to connect|Connection lost|closed|socket hang up/i.test(String(err.message || ''))) {
        resetPool();
      }
      await delay(waitMs);
      return executeReadOnlyQuery(queryText, params, attempt + 1);
    }
    throw err;
  }
}

module.exports = {
  getPool,
  executeReadOnlyQuery,
  sql
};
