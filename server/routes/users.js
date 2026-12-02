'use strict';
const { q, tx } = require('../db/pool');
const { HttpError } = require('../lib/errors');
const { z, text, limit, P } = require('../lib/validate');
const pw = require('../lib/passwords');
const tokens = require('../lib/tokens');
const uploads = require('../lib/uploads');
const M = require('../models');
const { otherUser, deleteGroupPosts, postPage, pageWhere, sendPosts } = require('./shared');

/** "ana b" -> 'ana:* & b:*' (letters and digits only, so the query is always valid) */
function tsPrefixQuery(s) {
  const words = (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).slice(0, 8);
  return words.length ? words.map((w) => `${w}:*`).join(' & ') : null;
}

module.exports = (add) => {
  // People search: PostgreSQL full-text search on name + detail + role (GIN index), prefix matching.
  add('GET', '/users', {
    schema: { query: z.object({ q: z.string().max(100).catch('').default(''), role: z.enum(['all', 'student', 'staff', 'teacher', 'admin'], { error: 'Role must be student, staff or teacher.' }).optional(), limit: limit(50, 200) }) },
  }, async (req, res) => {
    const { q: text_, role, limit: n } = req.v.query;
    const where = ['id <> $1', 'email_verified_at IS NOT NULL'], args = [req.user.id];
    if (role && role !== 'all') { args.push(role); where.push(`role = $${args.length}`); }
    if (text_.trim()) {
      const tsq = tsPrefixQuery(text_);
      if (!tsq) return res.json([]); // only symbols: nothing can match
      args.push(tsq); where.push(`search @@ to_tsquery('simple', $${args.length})`);
    }
    args.push(n);
    const rows = await q.all(`SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY lower(name), id LIMIT $${args.length}`, args);
    const rel = await M.relationMap(req.user.id);
    res.json(rows.map((u) => ({ ...M.userPublic(u), ...rel(u.id) })));
  });

  add('PATCH', '/users/me', {
    limit: 'media',
    schema: { body: z.object({ name: text('Name', { required: true, max: 100 }).optional(), detail: text('Detail', { required: true, max: 100 }).optional(), bio: text('Bio', { max: 500 }).optional(), photo: z.string().max(8 * 1024 * 1024, 'File too large.').nullable().optional() }) },
  }, async (req, res) => {
    const b = req.v.body, u = req.user, set = [], args = [];
    const col = (c, v) => { args.push(v); set.push(`${c} = $${args.length}`); };
    if (b.name !== undefined) col('name', b.name);
    if (b.detail !== undefined) col('detail', b.detail);
    if (b.bio !== undefined) col('bio', b.bio);
    let newPhoto;
    if (b.photo !== undefined) {
      newPhoto = b.photo === null ? null : await uploads.saveDataUrl(b.photo, 'image', u.id); // checked + moderated
      col('photo', newPhoto);
    }
    if (set.length) {
      args.push(u.id);
      await q.run(`UPDATE users SET ${set.join(', ')} WHERE id = $${args.length}`, args);
      await M.forgetUser(u.id);
    }
    if (b.photo !== undefined && u.photo) await uploads.removeUpload(u.photo);
    res.json(M.userSelf(await M.getUser(u.id)));
  });

  add('DELETE', '/users/me', { verified: false, schema: { body: z.object({ password: z.string().max(200).catch('') }) } }, async (req, res) => {
    if (!(await pw.verifyPassword(req.v.body.password, req.user.pw_hash))) throw new HttpError(403, 'Password is incorrect.');
    const files = [req.user.photo];
    await tx(async (db) => {
      for (const g of await db.all('SELECT id FROM user_groups WHERE owner_id = $1', [req.user.id])) files.push(...(await deleteGroupPosts(db, g.id)));
      for (const p of await db.all('SELECT media_src, media_poster FROM posts WHERE author_id = $1', [req.user.id])) files.push(p.media_src, p.media_poster);
      await db.run('DELETE FROM users WHERE id = $1', [req.user.id]);
    });
    await M.forgetUser(req.user.id);
    await Promise.all(files.map(uploads.removeUpload));
    tokens.clearRefreshCookie(res);
    res.json({ deleted: true });
  });

  add('GET', '/users/:id', { schema: { params: P.id } }, async (req, res) => {
    const u = await otherUser(req.v.params.id);
    res.json({ ...(u.id === req.user.id ? M.userSelf(u) : M.userPublic(u)), ...(await M.relationMap(req.user.id))(u.id) });
  });
  add('GET', '/users/:id/connections', { schema: { params: P.id } }, async (req, res) => {
    const id = (await otherUser(req.v.params.id)).id;
    res.json((await M.getUsers(await M.connectionIds(id))).map(M.userPublic));
  });
  add('GET', '/users/:id/posts', { schema: { params: P.id, query: postPage } }, async (req, res) => {
    const id = (await otherUser(req.v.params.id)).id;
    const pg = pageWhere(req.v.query, 2);
    const rows = await q.all(`SELECT * FROM posts p WHERE p.author_id = $1 AND p.space_id IS NULL AND ${pg.sql} ORDER BY p.created_at DESC, p.id DESC LIMIT $${pg.next}`, [id, ...pg.args, req.v.query.limit]);
    await sendPosts(res, rows, req.v.query.limit);
  });
};
