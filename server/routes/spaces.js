'use strict';
// Communities (open, created by admins) and groups (private by default, owned by a user).
const crypto = require('node:crypto');
const { q, tx } = require('../db/pool');
const { HttpError, bad, notFound } = require('../lib/errors');
const { z, text, textId, media, P } = require('../lib/validate');
const events = require('../lib/events');
const uploads = require('../lib/uploads');
const M = require('../models');
const { otherUser, isMember, storeMedia, insertPost, postPage, pageWhere, sendPosts, deleteGroupPosts } = require('./shared');

/* ---------- communities ---------- */
const COMMUNITY_SQL = `SELECT c.*, COALESCE(array_agg(m.user_id ORDER BY m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') AS members
  FROM communities c LEFT JOIN community_members m ON m.community_id = c.id`;
const communityOut = (r, uid) => ({ id: r.id, name: r.name, desc: r.description, icon: r.icon, members: r.members, joined: r.members.includes(uid) });
async function getCommunity(id) {
  const r = await q.get(`${COMMUNITY_SQL} WHERE c.id = $1 GROUP BY c.id`, [id]);
  if (!r) throw notFound();
  return r;
}

/* ---------- groups ---------- */
const GROUP_SQL = `SELECT g.*, COALESCE(array_agg(m.user_id ORDER BY m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') AS members
  FROM user_groups g LEFT JOIN user_group_members m ON m.group_id = g.id`;
const groupOut = (r, uid) => ({ id: r.id, name: r.name, icon: r.icon, private: r.private, owner: r.owner_id, members: r.members, joined: r.members.includes(uid) });
/** Private groups do not exist for people who are not in them. */
async function getGroup(id, uid) {
  const r = await q.get(`${GROUP_SQL} WHERE g.id = $1 GROUP BY g.id`, [id]);
  if (!r || (r.private && !r.members.includes(uid))) throw notFound();
  return r;
}

module.exports = (add) => {
  add('GET', '/communities', {}, async (req, res) => res.json((await q.all(`${COMMUNITY_SQL} GROUP BY c.id ORDER BY c.name`)).map((r) => communityOut(r, req.user.id))));
  // New: only admins create communities (role middleware).
  add('POST', '/communities', {
    roles: ['admin'],
    schema: { body: z.object({ id: textId().optional(), name: text('Name', { required: true, max: 60 }), desc: text('Description', { max: 300 }), icon: text('Icon', { max: 8 }) }) },
  }, async (req, res) => {
    const b = req.v.body;
    const id = b.id || 'c' + crypto.randomBytes(6).toString('hex');
    await q.run('INSERT INTO communities (id, name, description, icon) VALUES ($1,$2,$3,$4)', [id, b.name, b.desc, b.icon || '💬']).catch((e) => {
      if (e.code === '23505') throw new HttpError(409, 'This community id already exists.'); throw e;
    });
    res.status(201).json(communityOut(await getCommunity(id), req.user.id));
  });
  add('GET', '/communities/:id', { schema: { params: P.spaceId } }, async (req, res) => res.json(communityOut(await getCommunity(req.v.params.id), req.user.id)));
  add('POST', '/communities/:id/join', { schema: { params: P.spaceId } }, async (req, res) => {
    const r = await getCommunity(req.v.params.id);
    await q.run('INSERT INTO community_members (community_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [r.id, req.user.id]);
    res.json(communityOut(await getCommunity(r.id), req.user.id));
  });
  add('POST', '/communities/:id/leave', { schema: { params: P.spaceId } }, async (req, res) => {
    const r = await getCommunity(req.v.params.id);
    await q.run('DELETE FROM community_members WHERE community_id = $1 AND user_id = $2', [r.id, req.user.id]);
    res.json(communityOut(await getCommunity(r.id), req.user.id));
  });

  add('GET', '/groups', {}, async (req, res) => res.json((await q.all(
    `${GROUP_SQL} WHERE g.private = false OR g.id IN (SELECT group_id FROM user_group_members WHERE user_id = $1) GROUP BY g.id ORDER BY g.name`, [req.user.id],
  )).map((r) => groupOut(r, req.user.id))));

  add('POST', '/groups', { limit: '5kb', schema: { body: z.object({ name: text('Group name', { required: true, max: 60 }), icon: text('Icon', { max: 8 }), private: z.boolean().optional() }) } }, async (req, res) => {
    const b = req.v.body;
    const id = 'g' + crypto.randomBytes(6).toString('hex');
    await tx(async (db) => {
      await db.run('INSERT INTO user_groups (id, name, icon, private, owner_id) VALUES ($1,$2,$3,$4,$5)', [id, b.name, b.icon || '💬', b.private !== false, req.user.id]);
      await db.run('INSERT INTO user_group_members (group_id, user_id) VALUES ($1,$2)', [id, req.user.id]);
    });
    res.status(201).json(groupOut(await getGroup(id, req.user.id), req.user.id));
  });
  add('GET', '/groups/:id', { schema: { params: P.spaceId } }, async (req, res) => res.json(groupOut(await getGroup(req.v.params.id, req.user.id), req.user.id)));
  add('DELETE', '/groups/:id', { schema: { params: P.spaceId } }, async (req, res) => {
    const g = await getGroup(req.v.params.id, req.user.id);
    if (g.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can delete the group.');
    const files = await tx(async (db) => { const f = await deleteGroupPosts(db, g.id); await db.run('DELETE FROM user_groups WHERE id = $1', [g.id]); return f; });
    await Promise.all(files.map(uploads.removeUpload));
    res.status(204).end();
  });
  add('POST', '/groups/:id/join', { schema: { params: P.spaceId } }, async (req, res) => {
    const g = await getGroup(req.v.params.id, req.user.id);
    if (g.private) throw new HttpError(403, 'This group is private: the owner has to add you.');
    await q.run('INSERT INTO user_group_members (group_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [g.id, req.user.id]);
    res.json(groupOut(await getGroup(g.id, req.user.id), req.user.id));
  });
  add('POST', '/groups/:id/leave', { schema: { params: P.spaceId } }, async (req, res) => {
    const g = await getGroup(req.v.params.id, req.user.id);
    if (g.owner_id === req.user.id) throw bad('The owner cannot leave: delete the group instead.');
    await q.run('DELETE FROM user_group_members WHERE group_id = $1 AND user_id = $2', [g.id, req.user.id]);
    res.status(204).end();
  });
  add('POST', '/groups/:id/members', { limit: '2kb', schema: { params: P.spaceId, body: z.object({ userId: z.coerce.number().int().positive() }) } }, async (req, res) => {
    const g = await getGroup(req.v.params.id, req.user.id);
    if (g.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can add members.');
    const uid = (await otherUser(req.v.body.userId)).id;
    if (!(await M.areConnected(req.user.id, uid))) throw bad('You can only add your connections.');
    await q.run('INSERT INTO user_group_members (group_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [g.id, uid]);
    events.emit(uid, 'group:added', { id: g.id, name: g.name });
    res.status(201).json(groupOut(await getGroup(g.id, req.user.id), req.user.id));
  });
  add('DELETE', '/groups/:id/members/:userId', { schema: { params: z.object({ id: textId(), userId: P.userId.shape.userId }) } }, async (req, res) => {
    const g = await getGroup(req.v.params.id, req.user.id);
    if (g.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can remove members.');
    const uid = req.v.params.userId;
    if (uid === g.owner_id) throw bad('The owner cannot be removed.');
    await q.run('DELETE FROM user_group_members WHERE group_id = $1 AND user_id = $2', [g.id, uid]);
    res.status(204).end();
  });

  /* ---------- posts inside communities / groups ---------- */
  function spaceRoutes(type, base, loader) {
    add('GET', `${base}/:id/posts`, { schema: { params: P.spaceId, query: postPage } }, async (req, res) => {
      const s = await loader(req);
      if (!(await isMember(type, s.id, req.user.id))) throw new HttpError(403, 'Join first to see the posts.');
      const pg = pageWhere(req.v.query, 3);
      const rows = await q.all(`SELECT * FROM posts p WHERE p.space_type = $1 AND p.space_id = $2 AND ${pg.sql} ORDER BY p.created_at DESC, p.id DESC LIMIT $${pg.next}`, [type, s.id, ...pg.args, req.v.query.limit]);
      await sendPosts(res, rows, req.v.query.limit);
    });
    add('POST', `${base}/:id/posts`, { limit: 'media', schema: { params: P.spaceId, body: z.object({ text: text('Text', { max: 5000 }), media: media() }) } }, async (req, res) => {
      const s = await loader(req);
      if (!(await isMember(type, s.id, req.user.id))) throw new HttpError(403, 'Join first to post here.');
      const b = req.v.body;
      if (!b.text && !b.media) throw bad('Write something or add a photo/video.');
      const stored = await storeMedia(b.media, req.user.id);
      res.status(201).json(await insertPost(req.user.id, { text: b.text, media: stored, space: { type, id: s.id } }));
    });
  }
  spaceRoutes('community', '/communities', (req) => getCommunity(req.v.params.id));
  spaceRoutes('group', '/groups', (req) => getGroup(req.v.params.id, req.user.id));
};
