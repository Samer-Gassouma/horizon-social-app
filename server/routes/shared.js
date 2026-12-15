'use strict';
// Helpers shared by several route files.
const { q } = require('../db/pool');
const { bad, notFound } = require('../lib/errors');
const { z, limit } = require('../lib/validate');
const uploads = require('../lib/uploads');
const M = require('../models');

async function otherUser(id) { const u = await M.getUser(id); if (!u) throw notFound(); return u; }

async function isMember(type, id, uid) {
  return !!(type === 'community'
    ? await q.get('SELECT 1 AS x FROM community_members WHERE community_id = $1 AND user_id = $2', [id, uid])
    : await q.get('SELECT 1 AS x FROM user_group_members WHERE group_id = $1 AND user_id = $2', [id, uid]));
}

/** Validate + store media from the client (moderated). Returns the column values. */
async function storeMedia(media, userId) {
  if (!media) return null;
  const stored = [];
  try {
    const src = await uploads.saveDataUrl(media.src, media.type, userId); stored.push(src);
    const poster = media.poster ? await uploads.saveDataUrl(media.poster, 'image', userId) : null;
    if (poster) stored.push(poster);
    return { type: media.type, src, poster, ratio: media.ratio || '4/5' };
  } catch (e) { await Promise.all(stored.map(uploads.removeUpload)); throw e; }
}

async function insertPost(authorId, { text, media, sharedFrom, space, announcement = false }) {
  const row = await q.get(
    `INSERT INTO posts (author_id, text, media_type, media_src, media_poster, media_ratio, shared_from, space_type, space_id, announcement, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [authorId, text, media && media.type, media && media.src, media && media.poster, media && media.ratio, sharedFrom || null, space ? space.type : null, space ? space.id : null, !!announcement, Date.now()],
  );
  return (await M.hydratePosts([row]))[0];
}

/* ---------- feed pagination ----------
 * ?cursor=<opaque>  keyset pagination on (created_at, id): stable even when new posts arrive.
 * ?before=<ms>      older style, still accepted.
 * The next page's cursor is sent in the X-Next-Cursor header (the body stays a plain array). */
const postPage = z.object({
  cursor: z.string().max(100).optional(),
  before: z.coerce.number().int().positive().optional().catch(undefined),
  limit: limit(30, 100),
  role: z.enum(['all', 'student', 'staff', 'teacher', 'admin'], { error: 'Role must be student, staff or teacher.' }).optional(),
});
/** SQL condition for the page; placeholders start at $start. */
function pageWhere(query, start) {
  const c = query.cursor ? M.decodeCursor(query.cursor) : null;
  if (query.cursor && !c) throw bad('Invalid cursor.');
  if (c) return { sql: `(p.created_at, p.id) < ($${start}, $${start + 1})`, args: [c.at, c.id], next: start + 2 };
  if (query.before) return { sql: `p.created_at < $${start}`, args: [query.before], next: start + 1 };
  return { sql: 'TRUE', args: [], next: start };
}
async function sendPosts(res, rows, n) {
  if (rows.length === n) { const last = rows[rows.length - 1]; res.set('X-Next-Cursor', M.encodeCursor(last.created_at, last.id)); }
  res.json(await M.hydratePosts(rows));
}

/** Delete a group's posts; returns the files to remove after the transaction. */
async function deleteGroupPosts(db, gid) {
  const files = [];
  for (const p of await db.all("SELECT media_src, media_poster FROM posts WHERE space_type = 'group' AND space_id = $1", [gid])) files.push(p.media_src, p.media_poster);
  await db.run("DELETE FROM posts WHERE space_type = 'group' AND space_id = $1", [gid]);
  return files;
}

module.exports = { otherUser, isMember, storeMedia, insertPost, postPage, pageWhere, sendPosts, deleteGroupPosts };
