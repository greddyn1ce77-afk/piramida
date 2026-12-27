// Postgres storage for the wallet: a users table (balance + the rest of the profile as JSONB)
// and an append-only ledger of every balance change. All SQL lives here so tests can swap in a fake store.
'use strict';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id         text PRIMARY KEY,
  balance    double precision NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ledger (
  id            bigserial PRIMARY KEY,
  ts            timestamptz NOT NULL DEFAULT now(),
  user_id       text NOT NULL,
  delta         double precision NOT NULL,
  balance_after double precision NOT NULL,
  reason        text NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user_idx ON ledger (user_id, id);
`;

class PgStore {
  constructor(url, opts = {}) {
    const { Pool } = require('pg');
    this.pool = new Pool({
      connectionString: url,
      max: 4,
      connectionTimeoutMillis: 5000,
      ssl: opts.ssl ? { rejectUnauthorized: false } : undefined,
    });
    this.pool.on('error', (e) => console.error('pg pool error', e.message));
  }

  async init() {
    await this.pool.query(SCHEMA);
  }

  // → [{ id, balance, data }]
  async loadUsers() {
    const { rows } = await this.pool.query('SELECT id, balance, data FROM users');
    return rows;
  }

  // one transaction: upsert the changed users, append the ledger rows
  async commit(users, ledger) {
    if (!users.length && !ledger.length) return;
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (users.length) {
        await c.query(
          `INSERT INTO users (id, balance, data, updated_at)
           SELECT * FROM unnest($1::text[], $2::float8[], $3::jsonb[]) AS t(id, balance, data), now()
           ON CONFLICT (id) DO UPDATE SET balance = EXCLUDED.balance, data = EXCLUDED.data, updated_at = now()`,
          [users.map((u) => u.id), users.map((u) => u.balance), users.map((u) => u.data)],
        );
      }
      if (ledger.length) {
        await c.query(
          `INSERT INTO ledger (ts, user_id, delta, balance_after, reason)
           SELECT to_timestamp(ts / 1000.0), user_id, delta, balance_after, reason
           FROM unnest($1::float8[], $2::text[], $3::float8[], $4::float8[], $5::text[]) AS t(ts, user_id, delta, balance_after, reason)`,
          [ledger.map((l) => l.ts), ledger.map((l) => l.id), ledger.map((l) => l.delta), ledger.map((l) => l.after), ledger.map((l) => l.reason)],
        );
      }
      await c.query('COMMIT');
    } catch (e) {
      try { await c.query('ROLLBACK'); } catch { /* connection already gone */ }
      throw e;
    } finally {
      c.release();
    }
  }

  async close() { await this.pool.end(); }
}

module.exports = { PgStore, SCHEMA };
