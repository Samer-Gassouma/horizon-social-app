'use strict';
// All settings come from environment variables (see .env.example). Nothing secret is hard-coded.
const path = require('node:path');

const env = process.env;
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : d; };
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const PROD = env.NODE_ENV === 'production';

const cfg = {
  PROD,
  TEST: env.NODE_ENV === 'test',
  PORT: num(env.PORT, 3001), // 0 = random port (tests)
  HOST: env.HOST || '127.0.0.1',
  APP_URL: (env.APP_URL || 'http://localhost:5173').replace(/\/$/, ''), // used in e-mail links
  // Origins allowed to call the API from a browser (CORS + CSRF origin check). APP_URL is always allowed.
  CORS_ORIGINS: [...new Set([...list(env.CORS_ORIGINS), (env.APP_URL || 'http://localhost:5173').replace(/\/$/, '')])],
  TRUST_PROXY: env.TRUST_PROXY === '1',
  LOG_LEVEL: env.LOG_LEVEL || (env.NODE_ENV === 'test' ? 'silent' : 'info'),

  DATABASE_URL: env.DATABASE_URL || 'postgres://horizon:horizon@127.0.0.1:5432/horizon',
  PG_POOL_MAX: num(env.PG_POOL_MAX, 10),
  REDIS_URL: env.REDIS_URL || '', // empty = in-memory fallback (single instance, dev only)
  REDIS_PREFIX: env.REDIS_PREFIX || 'hz:',

  // Tokens
  JWT_SECRET: env.JWT_SECRET || '',
  ACCESS_TTL_SEC: num(env.ACCESS_TTL_MIN, 15) * 60,
  REFRESH_TTL_MS: num(env.REFRESH_TTL_DAYS, 30) * 86400000,
  COOKIE_SECURE: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : PROD,
  VERIFY_TTL_MS: num(env.VERIFY_TTL_HOURS, 24) * 3600000,

  // Rate limits
  RATE_MAX: num(env.RATE_MAX, 600),               // any API call, per IP per minute
  AUTH_RATE_MAX: num(env.AUTH_RATE_MAX, 10),      // sign-in / sign-up / verify, per IP per minute
  LOGIN_MAX_FAILS: num(env.LOGIN_MAX_FAILS, 5),   // wrong passwords in a row for one e-mail...
  LOGIN_LOCK_MIN: num(env.LOGIN_LOCK_MIN, 15),    // ...locks sign-in for that e-mail this long

  // Bodies and uploads
  MAX_BODY_MB: num(env.MAX_BODY_MB, 32),          // JSON bodies that carry media (base64)
  UPLOAD_DIR: path.resolve(env.UPLOAD_DIR || path.join(__dirname, '..', 'storage', 'uploads')),
  S3: {
    bucket: env.S3_BUCKET || '',
    region: env.S3_REGION || 'auto',
    endpoint: env.S3_ENDPOINT || '', // R2: https://<account>.r2.cloudflarestorage.com
    publicUrl: (env.S3_PUBLIC_URL || '').replace(/\/$/, ''),
    accessKeyId: env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: env.S3_SECRET_ACCESS_KEY || '',
  },
  // Where uploads go: 'local' (disk), 's3' (S3 / R2, default when S3_BUCKET is set) or 'db' (PostgreSQL, for free hosts without a disk)
  STORAGE: env.STORAGE || (env.S3_BUCKET ? 's3' : 'local'),
  MODERATION_PROVIDER: env.MODERATION_PROVIDER || 'none', // none | nsfwjs

  // Mail
  RESEND_API_KEY: env.RESEND_API_KEY || '',
  MAIL_FROM: env.MAIL_FROM || 'Horizon <no-reply@example.com>',

  DIST_DIR: path.resolve(__dirname, '..', 'dist'),
  SERVE_STATIC: env.SERVE_STATIC !== '0', // nginx serves the build in docker-compose
  SEED_DEMO: env.SEED_DEMO === '1',
  // DEMO_MODE=1: no e-mail is sent; the verification link is returned to the browser and shown on screen.
  // For classroom demos only. Never turn it on for real users.
  DEMO_MODE: env.DEMO_MODE === '1',

  // Sign-up rule: the e-mail domain decides the role (granted after the e-mail is verified).
  //   @horizon-university.tn -> student;  @horizon-tech.tn -> teacher or staff (their choice).
  // OPEN_DOMAINS = extra domains where any role is accepted (e.g. the demo domain horizon.edu).
  DOMAIN_ROLES: { 'horizon-university.tn': ['student'], 'horizon-tech.tn': ['teacher', 'staff'] },
  OPEN_DOMAINS: list(env.OPEN_DOMAINS === undefined ? (env.SEED_DEMO === '1' ? 'horizon.edu' : '') : env.OPEN_DOMAINS).map((d) => d.toLowerCase()),
  ADMIN_EMAILS: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()), // become admin once verified
};

if (!cfg.JWT_SECRET) {
  if (PROD) throw new Error('JWT_SECRET must be set in production (long random string, same on every instance).');
  // dev / test only: random per process, so tokens die on restart
  cfg.JWT_SECRET = require('node:crypto').randomBytes(32).toString('hex');
}

module.exports = cfg;
