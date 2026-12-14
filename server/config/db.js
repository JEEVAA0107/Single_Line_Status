const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
const sql = require('mssql');

const config = {
  server: process.env.DB_SERVER || '192.168.0.150',
  port: parseInt(process.env.DB_PORT || '1433', 10),
  database: process.env.DB_NAME || 'Dinesh_Weaving_ERP',
  user: process.env.DB_USER || 'sa',
  password: process.env.DB_PASSWORD || '',
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true,
    connectTimeout: 8000,
    requestTimeout: 20000
  },
  pool: {
    max: 15,
    min: 2,
    idleTimeoutMillis: 30000
  }
};

let pool = null;
let poolPromise = null;

async function getPool() {
  if (pool) return pool;
  if (!poolPromise) {
    poolPromise = sql.connect(config)
      .then((connectedPool) => {
        pool = connectedPool;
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

async function executeReadOnlyQuery(queryText, params = {}) {
  for (const pattern of BLOCKED_SQL_PATTERNS) {
    if (pattern.test(queryText)) {
      throw new Error(`CRITICAL SECURITY VIOLATION: Query blocked by read-only guard. Pattern matched: ${pattern}`);
    }
  }

  const p = await getPool();
  const request = p.request();

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      request.input(key, value);
    }
  }

  const result = await request.query(queryText);
  return result.recordset;
}

module.exports = {
  getPool,
  executeReadOnlyQuery,
  sql
};
