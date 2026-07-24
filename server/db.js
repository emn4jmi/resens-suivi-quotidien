const sql = require('mssql');

let pool = null;
let db = null;

function envBool(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  return String(raw).toLowerCase() === 'true';
}

function getSqlConfig(overrides = {}) {
  const configuredPort = Number(process.env.DB_PORT || 0);
  const config = {
    server: process.env.DB_SERVER || 'localhost',
    database: process.env.DB_NAME || 'RESENS_TimeTracker',
    user: process.env.DB_USER || 'resens_app',
    password: process.env.DB_PASSWORD,
    connectionTimeout: Number(process.env.DB_CONNECTION_TIMEOUT_MS || 15000),
    requestTimeout: Number(process.env.DB_REQUEST_TIMEOUT_MS || 30000),
    pool: {
      min: Number(process.env.DB_POOL_MIN || 0),
      max: Number(process.env.DB_POOL_MAX || 10),
      idleTimeoutMillis: Number(process.env.DB_POOL_IDLE_MS || 30000)
    },
    options: {
      encrypt: envBool('DB_ENCRYPT', false),
      trustServerCertificate: envBool('DB_TRUST_SERVER_CERTIFICATE', true),
      enableArithAbort: true
    },
    ...overrides
  };

  if (configuredPort) {
    config.port = configuredPort;
  } else {
    config.options.instanceName = process.env.DB_INSTANCE || 'SQLEXPRESS';
  }

  if (!config.user || !config.password) {
    throw new Error('DB_USER and DB_PASSWORD must be configured in server/.env');
  }
  return config;
}

function bindQuery(request, query, params = []) {
  let index = 0;
  const text = query.replace(/\?/g, () => {
    const name = `p${index}`;
    const value = params[index];
    if (value === null || value === undefined) {
      request.input(name, sql.NVarChar, null);
    } else if (typeof value === 'boolean') {
      request.input(name, sql.Bit, value);
    } else if (typeof value === 'number') {
      request.input(name, Number.isInteger(value) ? sql.Int : sql.Decimal(18, 4), value);
    } else {
      request.input(name, sql.NVarChar, String(value));
    }
    index += 1;
    return `@${name}`;
  });

  if (index !== params.length) {
    throw new Error(`SQL parameter mismatch: query uses ${index}, received ${params.length}`);
  }
  return text;
}

function normalizeRow(row) {
  if (!row) return row;
  const normalized = { ...row };
  for (const key of ['is_admin', 'active']) {
    if (typeof normalized[key] === 'boolean') normalized[key] = normalized[key] ? 1 : 0;
  }
  for (const key of ['heures']) {
    if (normalized[key] !== null && normalized[key] !== undefined) {
      normalized[key] = Number(normalized[key]);
    }
  }
  return normalized;
}

function createDb(executor) {
  const requestFor = () => new sql.Request(executor);
  return {
    async all(query, params = []) {
      const request = requestFor();
      const result = await request.query(bindQuery(request, query, params));
      return (result.recordset || []).map(normalizeRow);
    },
    async get(query, params = []) {
      const rows = await this.all(query, params);
      return rows[0];
    },
    async run(query, params = []) {
      const request = requestFor();
      const result = await request.query(bindQuery(request, query, params));
      return {
        changes: (result.rowsAffected || []).reduce((sum, value) => sum + value, 0),
        recordset: (result.recordset || []).map(normalizeRow)
      };
    },
    async transaction(work) {
      const transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
      try {
        const result = await work(createDb(transaction));
        await transaction.commit();
        return result;
      } catch (err) {
        await transaction.rollback().catch(() => {});
        throw err;
      }
    }
  };
}

async function getDb() {
  if (db) return db;
  pool = await new sql.ConnectionPool(getSqlConfig()).connect();
  pool.on('error', err => console.error('SQL Server pool error:', err));
  db = createDb(pool);
  await db.get('SELECT 1 AS connected');
  return db;
}

async function closeDb() {
  db = null;
  if (pool) {
    await pool.close();
    pool = null;
  }
}

module.exports = { getDb, closeDb, getSqlConfig, sql };
