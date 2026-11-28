'use strict';
// CSRF protection for the endpoints that act on the refresh cookie.
// Layer 1: the cookie is SameSite=Strict (browsers do not send it from other sites).
// Layer 2: the request must come from an allowed origin (Origin, or Referer as a fallback).
const cfg = require('../config');
const { HttpError } = require('../lib/errors');

function originOf(req) {
  const o = req.get('origin');
  if (o) return o;
  try { return new URL(req.get('referer')).origin; } catch { return ''; }
}

function requireSameOrigin(req, _res, next) {
  const origin = originOf(req);
  const self = `${req.protocol}://${req.get('host')}`;
  if (origin && (origin === self || cfg.CORS_ORIGINS.includes(origin))) return next();
  next(new HttpError(403, 'Request blocked (origin check).'));
}

module.exports = { requireSameOrigin };
