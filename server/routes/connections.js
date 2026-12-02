'use strict';
const { q, tx, isUnique } = require('../db/pool');
const { HttpError, bad, notFound, now } = require('../lib/errors');
const { z, P } = require('../lib/validate');
const events = require('../lib/events');
const M = require('../models');
const { otherUser } = require('./shared');

async function connect(db, x, y) {
  const [a, b] = x < y ? [x, y] : [y, x];
  await db.run('INSERT INTO connections (a, b, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [a, b, now()]);
}
async function inviteFor(id) { const r = await q.get('SELECT * FROM invites WHERE id = $1', [id]); if (!r) throw notFound(); return r; }

module.exports = (add) => {
  add('GET', '/connections', {}, async (req, res) => res.json((await M.getUsers(await M.connectionIds(req.user.id))).map(M.userPublic)));

  add('DELETE', '/connections/:userId', { schema: { params: P.userId } }, async (req, res) => {
    const other = (await otherUser(req.v.params.userId)).id;
    const [a, b] = req.user.id < other ? [req.user.id, other] : [other, req.user.id];
    if (!(await q.run('DELETE FROM connections WHERE a = $1 AND b = $2', [a, b])).rowCount) throw notFound();
    events.emit(other, 'connection:removed', { userId: req.user.id });
    res.status(204).end();
  });

  add('GET', '/invites', {}, async (req, res) => {
    const [inc, out] = await Promise.all([
      q.all('SELECT * FROM invites WHERE to_id = $1 ORDER BY created_at DESC', [req.user.id]),
      q.all('SELECT * FROM invites WHERE from_id = $1 ORDER BY created_at DESC', [req.user.id]),
    ]);
    const users = new Map((await M.getUsers([...inc.map((r) => r.from_id), ...out.map((r) => r.to_id)])).map((u) => [u.id, M.userPublic(u)]));
    res.json({
      incoming: inc.map((r) => ({ id: r.id, from: users.get(r.from_id), at: r.created_at })),
      outgoing: out.map((r) => ({ id: r.id, to: users.get(r.to_id), at: r.created_at })),
    });
  });

  add('POST', '/invites', { limit: '2kb', schema: { body: z.object({ to: z.coerce.number({ error: 'Choose someone to invite.' }).int('Choose someone to invite.').positive('Choose someone to invite.') }) } }, async (req, res) => {
    const to = req.v.body.to, me = req.user.id;
    if (to === me) throw bad('You cannot invite yourself.');
    const target = await otherUser(to);
    if (await M.areConnected(me, to)) throw new HttpError(409, 'You are already connected.');
    const reverse = await q.get('SELECT id FROM invites WHERE from_id = $1 AND to_id = $2', [to, me]);
    if (reverse) { // they already invited us: connecting is the obvious intent
      await tx(async (db) => { await db.run('DELETE FROM invites WHERE id = $1', [reverse.id]); await connect(db, me, to); });
      events.emit(to, 'invite:accepted', { user: M.userPublic(req.user) });
      return res.status(201).json({ connected: true, user: M.userPublic(target) });
    }
    let row;
    try { row = await q.get('INSERT INTO invites (from_id, to_id, created_at) VALUES ($1,$2,$3) RETURNING id, created_at', [me, to, now()]); }
    catch (e) { if (isUnique(e)) throw new HttpError(409, 'Invite already sent.'); throw e; }
    events.emit(to, 'invite', { id: row.id, from: M.userPublic(req.user), at: row.created_at });
    res.status(201).json({ id: row.id, to: M.userPublic(target), at: row.created_at });
  });

  add('POST', '/invites/:id/accept', { schema: { params: P.id } }, async (req, res) => {
    const inv = await inviteFor(req.v.params.id);
    if (inv.to_id !== req.user.id) throw notFound();
    await tx(async (db) => { await db.run('DELETE FROM invites WHERE id = $1', [inv.id]); await connect(db, inv.from_id, inv.to_id); });
    events.emit(inv.from_id, 'invite:accepted', { user: M.userPublic(req.user) });
    res.json({ connected: true, user: M.userPublic(await M.getUser(inv.from_id)) });
  });
  add('POST', '/invites/:id/decline', { schema: { params: P.id } }, async (req, res) => {
    const inv = await inviteFor(req.v.params.id);
    if (inv.to_id !== req.user.id) throw notFound();
    await q.run('DELETE FROM invites WHERE id = $1', [inv.id]); // the sender is not notified
    res.status(204).end();
  });
  add('DELETE', '/invites/:id', { schema: { params: P.id } }, async (req, res) => {
    const inv = await inviteFor(req.v.params.id);
    if (inv.from_id !== req.user.id) throw notFound();
    await q.run('DELETE FROM invites WHERE id = $1', [inv.id]);
    events.emit(inv.to_id, 'invite:cancelled', { id: inv.id });
    res.status(204).end();
  });
};
