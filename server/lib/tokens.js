'use strict';
// Access tokens: short JWT (15 min) sent as "Authorization: Bearer ...".
// Refresh tokens: random secret in an httpOnly cookie, stored hashed, rotated on every use.
// Re-using an already-rotated refresh token = theft signal -> the whole sign-in family is revoked.
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const cfg = require('../config');
const { q, tx } = require('../db/pool');
const { HttpError, now } = require('./errors');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const COOKIE = 'hz_rt';
const COOKIE_PATH = '/api/auth';

function signAccess(user) {
  return jwt.sign({ sub: String(user.id), tv: user.token_version }, cfg.JWT_SECRET, { algorithm: 'HS256', expiresIn: cfg.ACCESS_TTL_SEC });
}
/** -> { sub, tv } or null */
function readAccess(token) {
  try {
    const p = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] });
    return { sub: Number(p.sub), tv: p.tv };
  } catch { return null; }
}

async function createRefresh(db, userId, familyId, userAgent) {
  const id = crypto.randomUUID();
  const secret = crypto.randomBytes(32).toString('base64url');
  await db.run(
    'INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, expires_at, created_at, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, userId, familyId || crypto.randomUUID(), sha256(secret), now() + cfg.REFRESH_TTL_MS, now(), String(userAgent || '').slice(0, 200)],
  );
  return `${id}.${secret}`;
}

/** New sign-in: new family. */
const issueRefresh = (userId, userAgent) => createRefresh(q, userId, null, userAgent);

/**
 * Rotate a refresh token. Returns { userId, refresh } or throws 401.
 * Reuse of a token that was already rotated or revoked revokes the whole family.
 */
async function rotateRefresh(raw, userAgent) {
  const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(String(raw || ''));
  if (!m) throw new HttpError(401, 'Please sign in.');
  const [, id, secret] = m;
  const out = await tx(async (db) => {
    const row = await db.get('SELECT * FROM refresh_tokens WHERE id = $1 FOR UPDATE', [id]);
    const good = row && crypto.timingSafeEqual(Buffer.from(row.token_hash), Buffer.from(sha256(secret)));
    if (!good) throw new HttpError(401, 'Please sign in.');
    if (row.used_at || row.revoked_at) {
      // committed before we answer 401 (throwing here would roll the revocation back)
      await db.run('UPDATE refresh_tokens SET revoked_at = $1 WHERE family_id = $2 AND revoked_at IS NULL', [now(), row.family_id]);
      return { reuse: true, userId: row.user_id };
    }
    if (row.expires_at < now()) throw new HttpError(401, 'Please sign in.');
    await db.run('UPDATE refresh_tokens SET used_at = $1 WHERE id = $2', [now(), id]);
    const refresh = await createRefresh(db, row.user_id, row.family_id, userAgent);
    return { userId: row.user_id, refresh };
  });
  if (out.reuse) {
    const e = new HttpError(401, 'Session ended for security reasons. Please sign in again.');
    e.reuse = true; e.userId = out.userId;
    throw e;
  }
  return out;
}

/** Log out this device (its whole family). */
async function revokeFamilyOf(raw) {
  const id = String(raw || '').split('.')[0];
  if (!/^[0-9a-f-]{36}$/.test(id)) return;
  await q.run('UPDATE refresh_tokens SET revoked_at = $1 WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE id = $2) AND revoked_at IS NULL', [now(), id]);
}
/** Log out everywhere. */
async function revokeAll(db, userId) {
  await db.run('UPDATE refresh_tokens SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL', [now(), userId]);
}

function setRefreshCookie(res, value) {
  res.cookie(COOKIE, value, {
    httpOnly: true, secure: cfg.COOKIE_SECURE, sameSite: 'strict', path: COOKIE_PATH, maxAge: cfg.REFRESH_TTL_MS,
  });
}
function clearRefreshCookie(res) {
  res.clearCookie(COOKIE, { httpOnly: true, secure: cfg.COOKIE_SECURE, sameSite: 'strict', path: COOKIE_PATH });
}

module.exports = { sha256, signAccess, readAccess, issueRefresh, rotateRefresh, revokeFamilyOf, revokeAll, setRefreshCookie, clearRefreshCookie, COOKIE };
