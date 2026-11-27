'use strict';
// Tiny migration runner: applies db/migrations/NNN_name.sql in order, once each.
// Safe with several API instances starting together (advisory lock).
//   npm run migrate
const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('./pool');
const log = require('../lib/logger');

const DIR = path.join(__dirname, 'migrations');
const LOCK = 727274; // any constant

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const done = new Set((await client.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    const files = fs.readdirSync(DIR).filter((f) => /^\d{3}_[\w-]+\.sql$/.test(f)).sort();
    const applied = [];
    for (const f of files) {
      if (done.has(f)) continue;
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(path.join(DIR, f), 'utf8'));
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [f]);
        await client.query('COMMIT');
        applied.push(f);
        log.info({ migration: f }, 'migration applied');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${f} failed: ${e.message}`);
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK]).catch(() => {});
    client.release();
  }
}

if (require.main === module) {
  migrate()
    .then((a) => { log.info(a.length ? `applied ${a.length} migration(s)` : 'database is up to date'); return pool.end(); })
    .catch((e) => { log.error(e.message); process.exit(1); });
}
module.exports = { migrate };
