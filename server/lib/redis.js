'use strict';
// Redis: shared state so any API instance can serve any request (stateless API).
//   - pub/sub fan-out for real-time events (SSE)
//   - one-time SSE tickets, rate-limit counters, small caches
// Without REDIS_URL an in-memory stand-in is used: fine for one dev process, NOT for 2+ replicas.
const { EventEmitter } = require('node:events');
const cfg = require('../config');
const log = require('./logger');

const P = cfg.REDIS_PREFIX;
let cmd, sub, memory = false;

if (cfg.REDIS_URL) {
  const Redis = require('ioredis');
  const opts = { maxRetriesPerRequest: 2, enableOfflineQueue: true, lazyConnect: false };
  cmd = new Redis(cfg.REDIS_URL, opts);
  sub = new Redis(cfg.REDIS_URL, opts);
  for (const c of [cmd, sub]) c.on('error', (err) => log.warn({ err: err.message }, 'redis error'));
} else {
  memory = true;
  if (!cfg.TEST) log.warn('REDIS_URL not set: using in-memory store (single instance only)');
  const store = new Map(); // key -> { v, exp }
  const live = (k) => { const e = store.get(k); if (!e) return null; if (e.exp && e.exp < Date.now()) { store.delete(k); return null; } return e; };
  const bus = new EventEmitter();
  cmd = {
    async get(k) { const e = live(k); return e ? e.v : null; },
    async set(k, v, ex, sec) { store.set(k, { v: String(v), exp: ex === 'EX' ? Date.now() + sec * 1000 : 0 }); return 'OK'; },
    async getdel(k) { const e = live(k); store.delete(k); return e ? e.v : null; },
    async del(...ks) { let n = 0; for (const k of ks.flat()) n += store.delete(k) ? 1 : 0; return n; },
    async publish(ch, msg) { setImmediate(() => bus.emit('message', ch, msg)); return 1; },
    async ping() { return 'PONG'; },
    async quit() { store.clear(); },
    status: 'ready',
  };
  sub = Object.assign(new EventEmitter(), {
    async subscribe() { bus.on('message', (ch, m) => sub.emit('message', ch, m)); },
    async quit() {},
  });
}

const kv = {
  get: (k) => cmd.get(P + k),
  set: (k, v, ttlSec) => (ttlSec ? cmd.set(P + k, v, 'EX', ttlSec) : cmd.set(P + k, v)),
  take: (k) => cmd.getdel(P + k), // read once (single-use tickets)
  del: (...ks) => cmd.del(...ks.map((k) => P + k)),
};

/** JSON cache with a TTL. Failures never break a request: the cache is only a shortcut. */
const cache = {
  async get(k) { try { const v = await kv.get('c:' + k); return v ? JSON.parse(v) : undefined; } catch { return undefined; } },
  async set(k, v, ttlSec = 30) { try { await kv.set('c:' + k, JSON.stringify(v), ttlSec); } catch { /* ignore */ } },
  async del(k) { try { await kv.del('c:' + k); } catch { /* ignore */ } },
};

async function ping() { return (await cmd.ping()) === 'PONG'; }
async function close() { await Promise.allSettled([cmd.quit(), sub.quit()]); }

module.exports = { cmd, sub, kv, cache, ping, close, memory, P };
