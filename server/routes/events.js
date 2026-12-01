'use strict';
const { HttpError } = require('../lib/errors');
const { z } = require('../lib/validate');
const events = require('../lib/events');

module.exports = (add) => {
  add('POST', '/events/ticket', {}, async (req, res) => res.json({ ticket: await events.issueTicket(req.user.id) }));
  add('GET', '/events', { auth: false, schema: { query: z.object({ ticket: z.string().max(100).catch('').default('') }) } }, async (req, res) => {
    const uid = await events.redeemTicket(req.v.query.ticket);
    if (!uid) throw new HttpError(401, 'Invalid or expired ticket.');
    events.attach(uid, req, res);
  });
};
