'use strict';
// Row -> API object helpers shared by the routes.
const { q } = require('./db/pool');
const { cache } = require('./lib/redis');

/** role: null until the e-mail is verified -> shown as "pending". verified = confirmed school e-mail. */
const userPublic = (u) => ({
  id: u.id, name: u.name, role: u.role || 'pending', detail: u.detail, bio: u.bio, photo: u.photo || null, verified: !!u.email_verified_at,
});
const userSelf = (u) => ({ ...userPublic(u), email: u.email, requestedRole: u.requested_role, createdAt: u.created_at });

// Users are read on every request (auth): short Redis cache, dropped on every change.
const USER_COLS = 'id, email, name, role, requested_role, detail, bio, photo, pw_hash, email_verified_at, token_version, created_at';
async function getUser(id) {
  const hit = await cache.get('user:' + id);
  if (hit) return hit;
  const u = await q.get(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [id]);
  if (u) await cache.set('user:' + id, u, 60);
  return u;
}
const forgetUser = (id) => cache.del('user:' + id);
async function getUsers(ids) {
  if (!ids.length) return [];
  const rows = await q.all(`SELECT ${USER_COLS} FROM users WHERE id = ANY($1::bigint[])`, [ids]);
  const by = new Map(rows.map((r) => [r.id, r]));
  return ids.map((i) => by.get(i)).filter(Boolean);
}

async function connectionIds(uid) {
  return (await q.all('SELECT CASE WHEN a = $1 THEN b ELSE a END AS id FROM connections WHERE a = $1 OR b = $1 ORDER BY created_at DESC', [uid])).map((r) => r.id);
}
async function areConnected(x, y) {
  const [a, b] = x < y ? [x, y] : [y, x];
  return !!(await q.get('SELECT 1 AS ok FROM connections WHERE a = $1 AND b = $2', [a, b]));
}
/** Returns a function id -> { relation, inviteId? } describing how `me` relates to another user. */
async function relationMap(me) {
  const conn = new Set(await connectionIds(me));
  const inv = new Map();
  for (const r of await q.all('SELECT id, from_id, to_id FROM invites WHERE from_id = $1 OR to_id = $1', [me])) {
    inv.set(r.from_id === me ? r.to_id : r.from_id, { id: r.id, sent: r.from_id === me });
  }
  return (id) => {
    if (id === me) return { relation: 'self' };
    if (conn.has(id)) return { relation: 'connected' };
    const i = inv.get(id);
    if (i) return { relation: i.sent ? 'invite_sent' : 'invite_received', inviteId: i.id };
    return { relation: 'none' };
  };
}

const mediaOf = (r) => (r.media_type ? { type: r.media_type, src: r.media_src, poster: r.media_poster || undefined, ratio: r.media_ratio || '4/5' } : null);

/** Turn post rows into API posts (likes, comments, share counts and the shared original), in 4 queries. */
async function hydratePosts(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const likes = new Map(), comments = new Map(), shares = new Map(), originals = new Map();
  const push = (m, k, v) => (m.get(k) || m.set(k, []).get(k)).push(v);
  const orig = [...new Set(rows.map((r) => r.shared_from).filter(Boolean))];
  const [l, c, s, o] = await Promise.all([
    q.all('SELECT post_id, user_id FROM post_likes WHERE post_id = ANY($1::bigint[]) ORDER BY created_at, user_id', [ids]),
    q.all('SELECT id, post_id, author_id, text, created_at FROM post_comments WHERE post_id = ANY($1::bigint[]) ORDER BY created_at, id', [ids]),
    q.all('SELECT shared_from, COUNT(*)::int AS n FROM posts WHERE shared_from = ANY($1::bigint[]) AND space_id IS NULL GROUP BY shared_from', [ids]),
    orig.length ? q.all('SELECT * FROM posts WHERE id = ANY($1::bigint[]) AND space_id IS NULL', [orig]) : [],
  ]);
  for (const x of l) push(likes, x.post_id, x.user_id);
  for (const x of c) push(comments, x.post_id, { id: x.id, authorId: x.author_id, text: x.text, at: x.created_at });
  for (const x of s) shares.set(x.shared_from, x.n);
  for (const x of o) originals.set(x.id, { id: x.id, authorId: x.author_id, text: x.text, media: mediaOf(x), at: x.created_at });
  return rows.map((r) => ({
    id: r.id,
    authorId: r.author_id,
    text: r.text,
    media: mediaOf(r),
    at: r.created_at,
    edited: !!r.edited,
    announcement: !!r.announcement,
    sharedFrom: r.shared_from || null,
    original: r.shared_from ? originals.get(r.shared_from) || null : null,
    space: r.space_type ? { type: r.space_type, id: r.space_id } : null,
    likes: likes.get(r.id) || [],
    comments: comments.get(r.id) || [],
    shares: shares.get(r.id) || 0,
  }));
}

const msgOut = (r) => ({ id: r.id, from: r.from_id, to: r.to_id, text: r.text, at: r.created_at, read: r.read_at !== null });

/* Keyset ("cursor") pagination: the cursor is the (created_at, id) of the last item, base64url encoded. */
const encodeCursor = (at, id) => Buffer.from(`${at}:${id}`).toString('base64url');
function decodeCursor(c) {
  const m = /^(\d{1,16}):(\d{1,16})$/.exec(Buffer.from(String(c || ''), 'base64url').toString());
  return m ? { at: Number(m[1]), id: Number(m[2]) } : null;
}

module.exports = { userPublic, userSelf, getUser, getUsers, forgetUser, connectionIds, areConnected, relationMap, mediaOf, hydratePosts, msgOut, encodeCursor, decodeCursor };
