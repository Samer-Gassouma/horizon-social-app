'use strict';
const crypto = require('node:crypto');
const cfg = require('../config');
const { q, tx, isUnique } = require('../db/pool');
const { HttpError, bad, notFound, now } = require('../lib/errors');
const { z, text, email, password, anyPassword, role } = require('../lib/validate');
const pw = require('../lib/passwords');
const tokens = require('../lib/tokens');
const mailer = require('../lib/mailer');
const rate = require('../lib/ratelimit');
const log = require('../lib/logger');
const M = require('../models');

const ROLES = ['student', 'staff', 'teacher'];
/** Roles a person may take, from their e-mail domain (null = domain not accepted). */
function rolesForEmail(addr) {
  const d = addr.slice(addr.lastIndexOf('@') + 1);
  if (cfg.DOMAIN_ROLES[d]) return cfg.DOMAIN_ROLES[d];
  if (cfg.OPEN_DOMAINS.includes(d)) return ROLES;
  return null;
}

/** Create a single-use verification token (only its hash is stored) and e-mail the link. */
async function sendVerification(user) {
  const token = crypto.randomBytes(32).toString('base64url');
  await tx(async (db) => {
    await db.run('UPDATE email_verifications SET used_at = $1 WHERE user_id = $2 AND used_at IS NULL', [now(), user.id]);
    await db.run('INSERT INTO email_verifications (token_hash, user_id, expires_at, created_at) VALUES ($1,$2,$3,$4)',
      [tokens.sha256(token), user.id, now() + cfg.VERIFY_TTL_MS, now()]);
  });
  if (cfg.DEMO_MODE) { log.info({ to: user.email }, 'demo mode: verification link returned to the client'); return `/?verify=${token}`; }
  const link = `${cfg.APP_URL}/?verify=${token}`;
  try { await mailer.send(mailer.verificationEmail(user, link)); } catch (err) { log.error({ err: err.message }, 'verification e-mail failed'); }
  return null;
}

/** Access token in the body, refresh token in the httpOnly cookie. */
async function startSession(req, res, user, status = 200, extra = {}) {
  tokens.setRefreshCookie(res, await tokens.issueRefresh(user.id, req.get('user-agent')));
  res.status(status).json({ token: tokens.signAccess(user), expiresIn: cfg.ACCESS_TTL_SEC, user: M.userSelf(user), ...extra });
}

module.exports = (add) => {
  // Public settings the sign-in page needs (no secrets).
  add('GET', '/config', { auth: false }, (_req, res) => res.json({ demoMode: cfg.DEMO_MODE, openDomains: cfg.OPEN_DOMAINS }));

  add('POST', '/auth/signup', {
    auth: false, rate: 'auth',
    schema: { body: z.object({ name: text('Name', { required: true, max: 100 }), email: email(), password: password(), role: z.any().optional(), detail: text('Major / role / speciality', { required: true, max: 100 }) }) },
  }, async (req, res) => {
    const b = req.v.body;
    const allowed = rolesForEmail(b.email);
    if (!allowed) throw bad('Use your Horizon e-mail: @horizon-university.tn (students) or @horizon-tech.tn (teachers and staff).');
    let r = allowed[0];
    if (allowed.length > 1) {
      const p = role().safeParse(b.role);
      if (!p.success) throw bad('Role must be student, staff or teacher.');
      r = p.data;
    }
    if (!allowed.includes(r)) throw bad('Choose ' + allowed.join(' or ') + ' for this e-mail address.');
    const hash = await pw.hashPassword(b.password);
    let user;
    try {
      user = await q.get(
        'INSERT INTO users (email, name, requested_role, detail, pw_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [b.email, b.name, r, b.detail, hash, now()],
      );
    } catch (e) { if (isUnique(e)) throw new HttpError(409, 'This email is already registered.'); throw e; }
    user = await M.getUser(user.id);
    const demoLink = await sendVerification(user);
    await startSession(req, res, user, 201, demoLink ? { demoVerifyLink: demoLink } : {});
  });

  // The e-mail link opens the app (/?verify=<token>), which posts the token here.
  add('POST', '/auth/verify', { auth: false, rate: 'auth', schema: { body: z.object({ token: z.string({ error: 'Missing token.' }).regex(/^[A-Za-z0-9_-]{43}$/, 'This link is not valid.') }) } }, async (req, res) => {
    const hash = tokens.sha256(req.v.body.token);
    const user = await tx(async (db) => {
      const v = await db.get('SELECT * FROM email_verifications WHERE token_hash = $1 FOR UPDATE', [hash]);
      if (!v || v.used_at || v.expires_at < now()) throw bad('This link was already used or has expired. Ask for a new one.');
      await db.run('UPDATE email_verifications SET used_at = $1 WHERE token_hash = $2', [now(), hash]);
      // the domain-based role is granted only now
      return db.get(
        `UPDATE users SET email_verified_at = COALESCE(email_verified_at, $1),
                          role = CASE WHEN email = ANY($3::text[]) THEN 'admin' ELSE requested_role END
         WHERE id = $2 RETURNING id`, [now(), v.user_id, cfg.ADMIN_EMAILS]);
    });
    await M.forgetUser(user.id);
    res.json({ verified: true, user: M.userSelf(await M.getUser(user.id)) });
  });

  // Demo mode only: the "Confirm my e-mail" button confirms the signed-in account straight away,
  // so the demo does not depend on the link that was shown right after sign-up.
  add('POST', '/auth/verify/demo-confirm', { rate: 'auth', verified: false }, async (req, res) => {
    if (!cfg.DEMO_MODE) throw notFound();
    const user = await tx(async (db) => {
      const u = await db.get(
        `UPDATE users SET email_verified_at = COALESCE(email_verified_at, $1),
                          role = CASE WHEN email = ANY($3::text[]) THEN 'admin' ELSE requested_role END
         WHERE id = $2 RETURNING id`, [now(), req.user.id, cfg.ADMIN_EMAILS]);
      await db.run('UPDATE email_verifications SET used_at = $1 WHERE user_id = $2 AND used_at IS NULL', [now(), req.user.id]);
      return u;
    });
    await M.forgetUser(user.id);
    res.json({ verified: true, user: M.userSelf(await M.getUser(user.id)) });
  });

  add('POST', '/auth/verify/resend', { rate: 'auth', verified: false }, async (req, res) => {
    if (req.user.email_verified_at) throw bad('Your e-mail is already confirmed.');
    const demoLink = await sendVerification(req.user);
    res.json({ sent: true, ...(demoLink ? { demoVerifyLink: demoLink } : {}) });
  });

  add('POST', '/auth/signin', { auth: false, rate: 'auth', schema: { body: z.object({ email: email(), password: anyPassword() }) } }, async (req, res) => {
    const { email: addr, password: pass } = req.v.body;
    await rate.login.check(addr);
    const row = await q.get('SELECT id, pw_hash FROM users WHERE email = $1', [addr]);
    const ok = row ? await pw.verifyPassword(pass, row.pw_hash) : (await pw.burn(pass), false);
    if (!ok) { await rate.login.fail(addr); throw new HttpError(401, 'Invalid email or password.'); }
    await rate.login.reset(addr);
    await startSession(req, res, await M.getUser(row.id));
  });

  // Silent refresh: rotates the cookie and returns a new 15-minute access token.
  add('POST', '/auth/refresh', { auth: false, csrf: true }, async (req, res) => {
    try {
      const { userId, refresh } = await tokens.rotateRefresh(req.cookies[tokens.COOKIE], req.get('user-agent'));
      const user = await M.getUser(userId);
      if (!user) throw new HttpError(401, 'Please sign in.');
      tokens.setRefreshCookie(res, refresh);
      res.json({ token: tokens.signAccess(user), expiresIn: cfg.ACCESS_TTL_SEC, user: M.userSelf(user) });
    } catch (e) {
      if (e.reuse) log.warn({ userId: e.userId }, 'refresh token reuse detected: session family revoked');
      tokens.clearRefreshCookie(res);
      throw e;
    }
  });

  add('POST', '/auth/logout', { auth: false, csrf: true }, async (req, res) => {
    await tokens.revokeFamilyOf(req.cookies[tokens.COOKIE]);
    tokens.clearRefreshCookie(res);
    res.status(204).end();
  });

  // Log out on every device: revoke all refresh tokens and invalidate all access tokens.
  add('POST', '/auth/logout-all', { verified: false, csrf: true }, async (req, res) => {
    await tx(async (db) => {
      await db.run('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [req.user.id]);
      await tokens.revokeAll(db, req.user.id);
    });
    await M.forgetUser(req.user.id);
    tokens.clearRefreshCookie(res);
    res.status(204).end();
  });

  add('GET', '/auth/me', { verified: false }, (req, res) => res.json(M.userSelf(req.user)));

  add('POST', '/auth/password', { rate: 'auth', verified: false, schema: { body: z.object({ current: z.string().max(200).catch(''), next: password('New password') }) } }, async (req, res) => {
    if (!(await pw.verifyPassword(req.v.body.current, req.user.pw_hash))) throw new HttpError(403, 'Current password is incorrect.');
    const hash = await pw.hashPassword(req.v.body.next);
    await tx(async (db) => {
      await db.run('UPDATE users SET pw_hash = $1, token_version = token_version + 1 WHERE id = $2', [hash, req.user.id]);
      await tokens.revokeAll(db, req.user.id); // every other device is signed out
    });
    await M.forgetUser(req.user.id);
    const user = await M.getUser(req.user.id);
    tokens.setRefreshCookie(res, await tokens.issueRefresh(user.id, req.get('user-agent')));
    res.json({ token: tokens.signAccess(user), expiresIn: cfg.ACCESS_TTL_SEC });
  });
};
module.exports.rolesForEmail = rolesForEmail;
