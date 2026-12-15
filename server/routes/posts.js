'use strict';
const { q } = require('../db/pool');
const { HttpError, bad, notFound } = require('../lib/errors');
const { z, text, media, P } = require('../lib/validate');
const uploads = require('../lib/uploads');
const M = require('../models');
const { isMember, storeMedia, insertPost, postPage, pageWhere, sendPosts } = require('./shared');

const textPost = () => text('Text', { max: 5000 });
const ANNOUNCERS = ['teacher', 'staff', 'admin'];

async function getPost(id) { const p = await q.get('SELECT * FROM posts WHERE id = $1', [id]); if (!p) throw notFound(); return p; }
/** Posts in a community/group are only reachable by its members. */
async function visiblePost(req) {
  const p = await getPost(req.v.params.id);
  if (p.space_id && !(await isMember(p.space_type, p.space_id, req.user.id))) throw notFound();
  return p;
}
async function canModerate(p, uid) {
  if (p.author_id === uid) return true;
  return p.space_type === 'group' && !!(await q.get('SELECT 1 AS x FROM user_groups WHERE id = $1 AND owner_id = $2', [p.space_id, uid]));
}
const likesOf = async (id) => (await q.all('SELECT user_id FROM post_likes WHERE post_id = $1 ORDER BY created_at, user_id', [id])).map((r) => r.user_id);

module.exports = (add) => {
  // The feed: my posts + my connections' posts + campus announcements, newest first, cursor pagination.
  add('GET', '/posts', { schema: { query: postPage } }, async (req, res) => {
    const { role, limit } = req.v.query;
    const args = [req.user.id];
    let roleSql = '';
    if (role && role !== 'all') { args.push(role); roleSql = `AND p.author_id IN (SELECT id FROM users WHERE role = $${args.length})`; }
    const pg = pageWhere(req.v.query, args.length + 1);
    args.push(...pg.args, limit);
    const rows = await q.all(
      `SELECT p.* FROM posts p
       WHERE p.space_id IS NULL AND ${pg.sql} ${roleSql}
         AND (p.announcement OR p.author_id IN (SELECT $1::bigint UNION ALL SELECT CASE WHEN a = $1 THEN b ELSE a END FROM connections WHERE a = $1 OR b = $1))
       ORDER BY p.created_at DESC, p.id DESC LIMIT $${args.length}`, args);
    await sendPosts(res, rows, limit);
  });

  add('POST', '/posts', { limit: 'media', schema: { body: z.object({ text: textPost(), media: media(), sharedFrom: z.coerce.number().int().positive().nullish().catch(-1), announcement: z.boolean().optional() }) } }, async (req, res) => {
    const b = req.v.body;
    // RBAC: only teachers, staff and admins may publish to the whole campus
    if (b.announcement && !ANNOUNCERS.includes(req.user.role)) throw new HttpError(403, 'Only teachers and staff can post announcements.');
    let sharedFrom = null;
    if (b.sharedFrom !== undefined && b.sharedFrom !== null) {
      const target = b.sharedFrom > 0 && (await q.get('SELECT id, shared_from, space_id FROM posts WHERE id = $1', [b.sharedFrom]));
      if (!target || target.space_id) throw bad('The post you are sharing does not exist.');
      sharedFrom = target.shared_from || target.id; // always point at the original
      if (!(await q.get('SELECT id FROM posts WHERE id = $1', [sharedFrom]))) throw bad('The original post was deleted.');
    }
    if (!b.text && !b.media && !sharedFrom) throw bad('Write something or add a photo/video.');
    const stored = await storeMedia(b.media, req.user.id);
    res.status(201).json(await insertPost(req.user.id, { text: b.text, media: stored, sharedFrom, announcement: !!b.announcement && !sharedFrom }));
  });

  add('GET', '/posts/:id', { schema: { params: P.id } }, async (req, res) => res.json((await M.hydratePosts([await visiblePost(req)]))[0]));

  add('PATCH', '/posts/:id', { limit: '20kb', schema: { params: P.id, body: z.object({ text: textPost().optional(), removeMedia: z.boolean().optional() }) } }, async (req, res) => {
    const p = await getPost(req.v.params.id);
    if (p.author_id !== req.user.id) throw new HttpError(403, 'You can only edit your own posts.');
    const b = req.v.body;
    const txt = b.text === undefined ? p.text : b.text;
    const removeMedia = b.removeMedia === true && !!p.media_type;
    if (!txt && !(p.media_type && !removeMedia) && !p.shared_from) throw bad('A post cannot be empty.');
    const row = await q.get(
      `UPDATE posts SET text = $1, edited = true ${removeMedia ? ', media_type = NULL, media_src = NULL, media_poster = NULL, media_ratio = NULL' : ''}
       WHERE id = $2 RETURNING *`, [txt, p.id]);
    if (removeMedia) await Promise.all([uploads.removeUpload(p.media_src), uploads.removeUpload(p.media_poster)]);
    res.json((await M.hydratePosts([row]))[0]);
  });

  add('DELETE', '/posts/:id', { schema: { params: P.id } }, async (req, res) => {
    const p = await getPost(req.v.params.id);
    if (!(await canModerate(p, req.user.id))) throw new HttpError(403, 'You cannot delete this post.');
    await q.run('DELETE FROM posts WHERE id = $1', [p.id]);
    await Promise.all([uploads.removeUpload(p.media_src), uploads.removeUpload(p.media_poster)]);
    res.status(204).end();
  });

  add('POST', '/posts/:id/like', { schema: { params: P.id } }, async (req, res) => { // toggles
    const p = await visiblePost(req);
    const removed = (await q.run('DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2', [p.id, req.user.id])).rowCount;
    if (!removed) await q.run('INSERT INTO post_likes (post_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [p.id, req.user.id]);
    res.json({ liked: !removed, likes: await likesOf(p.id) });
  });

  add('POST', '/posts/:id/comments', { limit: '5kb', schema: { params: P.id, body: z.object({ text: text('Comment', { required: true, max: 1000 }) }) } }, async (req, res) => {
    const p = await visiblePost(req);
    const row = await q.get('INSERT INTO post_comments (post_id, author_id, text, created_at) VALUES ($1,$2,$3,$4) RETURNING id, created_at', [p.id, req.user.id, req.v.body.text, Date.now()]);
    res.status(201).json({ id: row.id, authorId: req.user.id, text: req.v.body.text, at: row.created_at });
  });
  add('DELETE', '/posts/:id/comments/:cid', { schema: { params: z.object({ id: P.id.shape.id, cid: P.id.shape.id }) } }, async (req, res) => {
    const p = await visiblePost(req);
    const cm = await q.get('SELECT * FROM post_comments WHERE id = $1 AND post_id = $2', [req.v.params.cid, p.id]);
    if (!cm) throw notFound();
    if (cm.author_id !== req.user.id && p.author_id !== req.user.id) throw new HttpError(403, 'You cannot delete this comment.');
    await q.run('DELETE FROM post_comments WHERE id = $1', [cm.id]);
    res.status(204).end();
  });
};
