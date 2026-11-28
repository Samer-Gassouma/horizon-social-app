'use strict';
const tokens = require('../lib/tokens');
const M = require('../models');
const { HttpError } = require('../lib/errors');

/** Needs "Authorization: Bearer <access token>". Sets req.user. */
async function requireAuth(req, _res, next) {
  const h = req.get('authorization') || '';
  const p = h.startsWith('Bearer ') ? tokens.readAccess(h.slice(7)) : null;
  const user = p && (await M.getUser(p.sub));
  // token_version changes on password change / "log out everywhere": older tokens stop working
  if (!user || user.token_version !== p.tv) return next(new HttpError(401, 'Please sign in.'));
  req.user = user;
  next();
}

/** The school e-mail must be confirmed before the account can use the network. */
function requireVerified(req, _res, next) {
  if (!req.user.email_verified_at) return next(new HttpError(403, 'Confirm your school e-mail first: check your inbox.', { code: 'EMAIL_NOT_VERIFIED' }));
  next();
}

/** requireRole('admin') or requireRole('teacher', 'staff', 'admin') */
const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user.role || !roles.includes(req.user.role)) return next(new HttpError(403, 'Your role does not allow this.'));
  next();
};

module.exports = { requireAuth, requireVerified, requireRole };
