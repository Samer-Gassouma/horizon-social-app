'use strict';
// Shared test setup: a fresh PostgreSQL schema, a random port, a cookie-aware fetch helper.
// Needs PostgreSQL (TEST_DATABASE_URL). Redis is used when REDIS_URL is set (CI does), else memory.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://horizon:horizon@127.0.0.1:5432/horizon_test';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-test-'));
process.env.OPEN_DOMAINS = 'horizon.edu'; // the tests sign up with any role on this domain
process.env.APP_URL = 'http://localhost:5173';
process.env.AUTH_RATE_MAX = '1000';      // the rate-limit tests lower it again
process.env.REDIS_PREFIX = `hzt${process.pid}:`;
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.ADMIN_EMAILS = 'boss@horizon.edu';
process.env.SERVE_STATIC = '0';

const http = require('node:http');
const assert = require('node:assert/strict');
const { createApp } = require('../app');
const { pool } = require('../db/pool');
const { migrate } = require('../db/migrate');
const redis = require('../lib/redis');
const events = require('../lib/events');
const mailer = require('../lib/mailer');

const ORIGIN = 'http://localhost:5173';
const ctx = { base: '', server: null };

async function setup() {
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await events.start();
  ctx.server = http.createServer(createApp());
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  ctx.base = `http://127.0.0.1:${ctx.server.address().port}`;
}
async function teardown() {
  events.closeAll();
  ctx.server.closeAllConnections();
  await new Promise((r) => ctx.server.close(r));
  await pool.end();
  await redis.close();
  fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
}

/** fetch wrapper. opts: token, body, cookie, origin, headers, raw (string body) */
async function call(method, url, { token, body, cookie, origin, headers = {}, raw } = {}) {
  const res = await fetch(ctx.base + '/api' + url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(origin ? { Origin: origin } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  const set = res.headers.getSetCookie().find((c) => c.startsWith('hz_rt='));
  return { status: res.status, body: json, headers: res.headers, cookie: set ? set.split(';')[0] : null, setCookie: set || null };
}

/** The verification link the console mailer "sent" to this address. */
function lastVerifyToken(email) {
  const m = [...mailer.outbox].reverse().find((x) => x.to === email);
  return m && /verify=([A-Za-z0-9_-]{43})/.exec(m.text)[1];
}
async function verify(email) {
  const r = await call('POST', '/auth/verify', { body: { token: lastVerifyToken(email) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.user;
}
/** Sign up + confirm the e-mail. Returns { token, id, cookie }. */
async function signup(name, email, extra = {}) {
  const r = await call('POST', '/auth/signup', { body: { name, email, password: 'secret123', role: 'student', detail: 'CS', ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await verify(email);
  return { token: r.body.token, id: r.body.user.id, cookie: r.cookie };
}

// 1x1 JPEG / a fake "JPEG" that is really a script
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
const FAKE = 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');

module.exports = { ctx, setup, teardown, call, signup, verify, lastVerifyToken, JPEG, FAKE, ORIGIN };
