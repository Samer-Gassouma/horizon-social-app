'use strict';
// Structured JSON logs (pino). Secrets in headers are redacted.
const pino = require('pino');
const cfg = require('../config');

module.exports = pino({
  level: cfg.LOG_LEVEL,
  redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.token'], censor: '[redacted]' },
});
