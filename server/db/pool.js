'use strict';
// PostgreSQL access. Every query is parameterized ($1, $2...): never build SQL from user input.
const { Pool, types } = require('pg');
const cfg = require('../config');
const log = require('../lib/logger');

// BIGINT (ids, ms timestamps) -> JS number. Safe: our values stay far below 2^53.
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v)); // NUMERIC (COUNT(*) etc.)
types.setTypeParser(1016, types.getTypeParser(1007)); // BIGINT[] -> number[]

const pool = new Pool({ connectionString: cfg.DATABASE_URL, max: cfg.PG_POOL_MAX, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000 });
pool.on('error', (err) => log.error({ err }, 'postgres pool error'));

const q = {
  /** first row or undefined */
  get: async (sql, params = []) => (await pool.query(sql, params)).rows[0],
  all: async (sql, params = []) => (await pool.query(sql, params)).rows,
  run: async (sql, params = []) => pool.query(sql, params), // -> { rowCount, rows }
};

/** Run fn(client) inside a transaction. The client has the same get/all/run helpers. */
async function tx(fn) {
  const client = await pool.connect();
  const c = {
    get: async (sql, p = []) => (await client.query(sql, p)).rows[0],
    all: async (sql, p = []) => (await client.query(sql, p)).rows,
    run: (sql, p = []) => client.query(sql, p),
  };
  try {
    await client.query('BEGIN');
    const out = await fn(c);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const isUnique = (e) => e && e.code === '23505';

module.exports = { pool, q, tx, isUnique, close: () => pool.end() };
