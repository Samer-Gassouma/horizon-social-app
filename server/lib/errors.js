'use strict';

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (m) => new HttpError(400, m);
const notFound = () => new HttpError(404, 'Not found.');
const forbidden = (m = 'You are not allowed to do this.') => new HttpError(403, m);
const now = () => Date.now();

module.exports = { HttpError, bad, notFound, forbidden, now };
