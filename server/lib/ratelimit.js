'use strict';
// Rate limits, shared by all instances through Redis (memory fallback in dev).
//   all:   RATE_MAX requests per IP per minute on the API
//   auth:  AUTH_RATE_MAX sign-in / sign-up / verify / refresh calls per IP per minute
//   login: LOGIN_MAX_FAILS wrong passwords for one e-mail -> sign-in locked LOGIN_LOCK_MIN minutes
const { RateLimiterRedis, RateLimiterMemory } = require('rate-limiter-flexible');
const cfg = require('../config');
const redis = require('./redis');
const { HttpError } = require('./errors');

let L = {};
let gen = 0; // a new configuration starts with fresh counters
function configure(over = {}) {
  gen += 1;
  const o = { all: cfg.RATE_MAX, auth: cfg.AUTH_RATE_MAX, fails: cfg.LOGIN_MAX_FAILS, lockMin: cfg.LOGIN_LOCK_MIN, ...over };
  const make = (name, points, duration, blockDuration = 0) => {
    const keyPrefix = `${name}${gen > 1 ? gen : ''}`;
    return redis.memory
    ? new RateLimiterMemory({ keyPrefix, points, duration, blockDuration })
    : new RateLimiterRedis({ storeClient: redis.cmd, keyPrefix: redis.P + keyPrefix, points, duration, blockDuration, insuranceLimiter: new RateLimiterMemory({ keyPrefix, points, duration }) });
  };
  L = {
    all: make('rl_all', o.all, 60),
    auth: make('rl_auth', o.auth, 60),
    // counts failures over a lock window; reaching the max blocks the key for lockMin minutes
    login: make('rl_login', o.fails, o.lockMin * 60, o.lockMin * 60),
  };
}
configure();

const tooMany = (rej, msg) => {
  const e = new HttpError(429, msg);
  e.retryAfter = Math.ceil(((rej && rej.msBeforeNext) || 60000) / 1000);
  return e;
};

/** Express middleware for a bucket keyed by client IP. */
const byIp = (bucket, msg) => async (req, _res, next) => {
  try { await L[bucket].consume(req.ip); next(); }
  catch (rej) { next(rej instanceof Error ? rej : tooMany(rej, msg)); }
};

const login = {
  async check(email) {
    const r = await L.login.get(email);
    if (r && (r.consumedPoints >= L.login.points)) throw tooMany(r, 'Too many failed sign-ins. Try again later.');
  },
  async fail(email) { try { await L.login.consume(email); } catch { /* now locked */ } },
  async reset(email) { await L.login.delete(email); },
};

module.exports = {
  configure,
  all: byIp('all', 'Too many requests. Slow down.'),
  auth: byIp('auth', 'Too many attempts. Try again in a minute.'),
  login,
};
