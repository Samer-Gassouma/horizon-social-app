'use strict';
// API router. Every route is declared with add(method, path, options, ...handlers):
//   options.auth      (default true)  needs a valid access token
//   options.verified  (default = auth) needs a confirmed school e-mail
//   options.roles     e.g. ['admin']   role middleware
//   options.limit     body size limit (default '20kb'; 'media' = MAX_BODY_MB for routes that carry files)
//   options.rate      'auth' = strict per-IP limit (sign-in, sign-up, verify)
//   options.csrf      origin check (cookie endpoints)
//   options.schema    { body, query, params } zod schemas
const express = require('express');
const cfg = require('../config');
const rate = require('../lib/ratelimit');
const { validate } = require('../lib/validate');
const { HttpError, notFound } = require('../lib/errors');
const { requireAuth, requireVerified, requireRole } = require('../middleware/auth');
const { requireSameOrigin } = require('../middleware/csrf');

const json = (limit) => express.json({ limit, strict: true, type: () => true });

function buildRouter() {
  const router = express.Router();
  const defs = [];
  function add(method, path, opts, ...handlers) {
    const auth = opts.auth !== false;
    const chain = [];
    if (opts.rate === 'auth') chain.push(rate.auth);
    if (opts.csrf) chain.push(requireSameOrigin);
    if (auth) chain.push(requireAuth);
    if (auth && opts.verified !== false) chain.push(requireVerified);
    if (opts.roles) chain.push(requireRole(...opts.roles));
    if (method !== 'GET') chain.push(json(opts.limit === 'media' ? `${cfg.MAX_BODY_MB}mb` : opts.limit || '20kb'));
    if (opts.schema) chain.push(validate(opts.schema));
    router[method.toLowerCase()](path, ...chain, ...handlers);
    defs.push({ method, re: new RegExp('^' + path.replace(/:[a-zA-Z]+/g, '[^/]+') + '/?$') });
  }

  require('./auth')(add);
  require('./users')(add);
  require('./connections')(add);
  require('./posts')(add);
  require('./messages')(add);
  require('./spaces')(add);
  require('./events')(add);

  // unknown path -> 404, known path with another method -> 405
  router.use((req, _res, next) => next(defs.some((d) => d.re.test(req.path)) ? new HttpError(405, 'Method not allowed.') : notFound()));
  router.count = defs.length;
  return router;
}

module.exports = { buildRouter };
