'use strict';
// Express app: security headers, CORS allowlist, rate limits, API, uploads, built frontend, error handler.
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const pinoHttp = require('pino-http');
const cfg = require('./config');
const log = require('./lib/logger');
const rate = require('./lib/ratelimit');
const redis = require('./lib/redis');
const { pool } = require('./db/pool');
const { NAME_RE, storage } = require('./lib/storage');
const { HttpError } = require('./lib/errors');
const { buildRouter } = require('./routes');

const state = { shuttingDown: false };
const s3Origin = (() => { try { return cfg.S3.publicUrl ? new URL(cfg.S3.publicUrl).origin : null; } catch { return null; } })();

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.TRUST_PROXY ? 1 : false); // behind nginx: real client IP from X-Forwarded-For

  app.use(pinoHttp({ logger: log, autoLogging: { ignore: (req) => req.url === '/healthz' || req.url === '/readyz' } }));

  const media = ["'self'", 'data:', 'blob:', ...(s3Origin ? [s3Origin] : [])];
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], imgSrc: media, mediaSrc: media, scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        connectSrc: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'self'"], objectSrc: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: cfg.PROD,
  }));

  /* ---------- health (for docker / load balancers) ---------- */
  app.get('/healthz', (_req, res) => res.json({ ok: true, uptimeSec: Math.round(process.uptime()) })); // the process is alive
  app.get('/readyz', async (_req, res) => { // ready to take traffic
    if (state.shuttingDown) return res.status(503).json({ ok: false, reason: 'shutting down' });
    try {
      await pool.query('SELECT 1');
      if (!(await redis.ping())) throw new Error('redis');
      res.json({ ok: true, db: 'up', redis: redis.memory ? 'in-memory' : 'up', storage: storage.kind, demoMode: cfg.DEMO_MODE });
    } catch { res.status(503).json({ ok: false }); }
  });

  /* ---------- API ---------- */
  const api = express.Router();
  api.use(cors({
    origin: (origin, cb) => cb(null, !origin || cfg.CORS_ORIGINS.includes(origin)), // strict allowlist from env
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    exposedHeaders: ['X-Next-Cursor', 'Retry-After'],
    maxAge: 600,
  }));
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use(rate.all);
  api.use(cookieParser());
  api.use(buildRouter());
  app.use('/api', api);

  /* ---------- uploaded files (local storage; nginx serves them in docker-compose) ---------- */
  app.use('/uploads', (req, res, next) => {
    if (!NAME_RE.test(req.path.slice(1))) return res.status(404).type('text').send('Not found');
    res.set({ 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin' });
    next();
  }, async (req, res, next) => {
    if (storage.kind !== 'db') return next();
    try {
      const f = await storage.get(req.path.slice(1));
      if (!f) return res.status(404).type('text').send('Not found');
      res.set({ 'Content-Type': f.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
      res.send(f.data);
    } catch (e) { next(e); }
  }, express.static(cfg.UPLOAD_DIR, { index: false, dotfiles: 'deny', immutable: true, maxAge: '365d', fallthrough: false }));

  /* ---------- built frontend (when not behind nginx) ---------- */
  if (cfg.SERVE_STATIC) {
    app.use('/assets', express.static(path.join(cfg.DIST_DIR, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
    app.use(express.static(cfg.DIST_DIR, { index: false, maxAge: 0 }));
    app.get(/^[^.]*$/, (_req, res) => { // SPA routes (no file extension) -> index.html
      const index = path.join(cfg.DIST_DIR, 'index.html');
      if (!fs.existsSync(index)) return res.status(404).type('text').send('Horizon API is running. Frontend not built: use "npm run dev" or "npm run build".');
      res.set('Cache-Control', 'no-cache').sendFile(index);
    });
  }
  app.use((_req, res) => res.status(404).type('text').send('Not found'));

  /* ---------- central error handler: clean JSON, never a stack trace ---------- */
  app.use((err, req, res, _next) => {
    if (res.headersSent) return res.end();
    let status = 500, message = 'Something went wrong.', extra;
    if (err instanceof HttpError) { status = err.status; message = err.message; extra = err.extra; if (err.retryAfter) res.set('Retry-After', String(err.retryAfter)); }
    else if (err.type === 'entity.too.large') { status = 413; message = 'Request too large.'; }
    else if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON.'; }
    else if (err.status === 404 || err.statusCode === 404) { status = 404; message = 'Not found.'; }
    else if (err.status === 400 || err.statusCode === 400 || err instanceof URIError) { status = 400; message = 'Bad request.'; }
    else if (err.status === 403 || err.statusCode === 403) { status = 403; message = 'Forbidden.'; }
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    if (status === 413) res.set('Connection', 'close');
    res.status(status).json({ error: message, ...(extra || {}) });
  });

  return app;
}

module.exports = { createApp, state };
