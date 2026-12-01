'use strict';
const { q } = require('../db/pool');
const { HttpError, bad, now } = require('../lib/errors');
const { z, text, limit, P } = require('../lib/validate');
const events = require('../lib/events');
const M = require('../models');
const { otherUser } = require('./shared');

async function chatPartner(req) {
  const other = (await otherUser(req.v.params.userId)).id;
  if (!(await M.areConnected(req.user.id, other))) throw new HttpError(403, 'You can only message your connections.');
  return other;
}

module.exports = (add) => {
  // One query: every connection with its last message and unread count.
  add('GET', '/conversations', {}, async (req, res) => {
    const rows = await q.all(
      `SELECT u.id, u.name, u.role, u.detail, u.bio, u.photo, u.email_verified_at,
              m.id AS m_id, m.from_id, m.to_id, m.text, m.created_at, m.read_at, un.n AS unread
       FROM (SELECT CASE WHEN a = $1 THEN b ELSE a END AS uid FROM connections WHERE a = $1 OR b = $1) c
       JOIN users u ON u.id = c.uid
       LEFT JOIN LATERAL (
         SELECT * FROM messages
         WHERE LEAST(from_id, to_id) = LEAST($1::bigint, u.id) AND GREATEST(from_id, to_id) = GREATEST($1::bigint, u.id)
         ORDER BY id DESC LIMIT 1) m ON TRUE
       LEFT JOIN LATERAL (SELECT COUNT(*)::int AS n FROM messages WHERE from_id = u.id AND to_id = $1 AND read_at IS NULL) un ON TRUE
       ORDER BY m.created_at DESC NULLS LAST, u.id`, [req.user.id]);
    const conversations = rows.map((r) => ({
      user: M.userPublic(r),
      last: r.m_id ? M.msgOut({ ...r, id: r.m_id }) : null,
      unread: r.unread,
    }));
    res.json({ conversations, unreadTotal: conversations.reduce((n, x) => n + x.unread, 0) });
  });

  // ?after=<id> new messages since (polling); ?cursor=<opaque> older page; newest `limit` otherwise.
  add('GET', '/messages/:userId', {
    schema: { params: P.userId, query: z.object({ after: z.coerce.number().int().min(0).catch(0).default(0), cursor: z.string().max(100).optional(), limit: limit(100, 500) }) },
  }, async (req, res) => {
    const me = req.user.id, other = await chatPartner(req);
    const { after, cursor, limit: n } = req.v.query;
    const c = cursor ? M.decodeCursor(cursor) : null;
    if (cursor && !c) throw bad('Invalid cursor.');
    const args = [Math.min(me, other), Math.max(me, other), after, n];
    if (c) args.push(c.id);
    const rows = await q.all(
      `SELECT * FROM messages
       WHERE LEAST(from_id, to_id) = $1 AND GREATEST(from_id, to_id) = $2 AND id > $3 ${c ? 'AND id < $5' : ''}
       ORDER BY id DESC LIMIT $4`, args);
    if (rows.length === n) { const oldest = rows[rows.length - 1]; res.set('X-Next-Cursor', M.encodeCursor(oldest.created_at, oldest.id)); }
    res.json(rows.reverse().map(M.msgOut));
  });

  add('POST', '/messages/:userId', { limit: '10kb', schema: { params: P.userId, body: z.object({ text: text('Message', { required: true, max: 2000 }) }) } }, async (req, res) => {
    const other = await chatPartner(req);
    const row = await q.get('INSERT INTO messages (from_id, to_id, text, created_at) VALUES ($1,$2,$3,$4) RETURNING *', [req.user.id, other, req.v.body.text, now()]);
    const msg = M.msgOut(row);
    events.emit(other, 'message', msg);
    res.status(201).json(msg);
  });

  add('POST', '/messages/:userId/read', { schema: { params: P.userId } }, async (req, res) => {
    const other = await chatPartner(req);
    const r = await q.run('UPDATE messages SET read_at = $1 WHERE from_id = $2 AND to_id = $3 AND read_at IS NULL', [now(), other, req.user.id]);
    events.emit(other, 'messages:read', { by: req.user.id });
    res.json({ marked: r.rowCount });
  });
};
