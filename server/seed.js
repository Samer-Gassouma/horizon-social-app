'use strict';
// Demo data (server/demo/mockData.js). Only fills an EMPTY database. Demo users are already verified.
//   npm run seed        (or start the API with SEED_DEMO=1)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cfg = require('./config');
const { q, tx } = require('./db/pool');
const pw = require('./lib/passwords');
const uploads = require('./lib/uploads');

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'horizon123';

const communities = [
  ['c1', 'Loup Garou 🐺', 'Jeux de rôle et parties de Loup Garou sur le campus!', '🐺', [1, 2, 3, 4, 5]],
  ['c2', 'Food & Recettes 🍔', 'Partage tes recettes et bons plans restos!', '🍔', [1, 3, 5, 6]],
  ['c3', 'Tech & Code 💻', 'Dev, IA, projets perso — tout ce qui est tech.', '💻', [1, 2, 4, 7, 8]],
  ['c4', 'Sport & Fitness 🏃', 'Entraînements, défis et motivation!', '🏃', [2, 3, 6]],
];
const groups = [
  ['g1', 'Projet PFE Backend', '🔧', 1, [1, 2, 4]],
  ['g2', 'Coloc 2025', '🏠', 3, [3, 5, 6]],
];
const connections = [[1, 2], [1, 3], [1, 4]];
const invites = [[5, 1], [6, 1]];

async function loadMock() {
  const src = fs.readFileSync(path.join(__dirname, 'demo', 'mockData.js'), 'utf8');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-seed-')), 'mock.mjs');
  fs.writeFileSync(tmp, src);
  try { return await import(pathToFileURL(tmp).href); } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
}
const isData = (s) => typeof s === 'string' && s.startsWith('data:');

// Several API replicas may start with SEED_DEMO=1 at once: only one seeds (advisory lock).
async function seedDemo() {
  const { pool } = require('./db/pool');
  const lock = await pool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock(727275)');
    return await seedLocked();
  } finally {
    await lock.query('SELECT pg_advisory_unlock(727275)').catch(() => {});
    lock.release();
  }
}

async function seedLocked() {
  if ((await q.get('SELECT COUNT(*)::int AS n FROM users')).n) return false;
  const mock = await loadMock();
  const hash = await pw.hashPassword(DEMO_PASSWORD);
  const t0 = Date.now();
  // files first (outside the transaction): images are cleaned like any upload
  const photos = await Promise.all(mock.seedUsers.map((u) => (isData(u.photo) ? uploads.saveDataUrl(u.photo, 'image', u.id) : null)));
  const media = await Promise.all(mock.seedPosts.map(async (p) => {
    const m = p.media;
    if (!m) return null;
    const src = isData(m.src) ? await uploads.saveDataUrl(m.src, m.type === 'video' ? 'video' : 'image', p.authorId) : m.src; // demo clips stay in /public
    const poster = m.poster ? (isData(m.poster) ? await uploads.saveDataUrl(m.poster, 'image', p.authorId) : m.poster) : null;
    return { type: m.type, src, poster, ratio: m.ratio || null };
  }));

  await tx(async (db) => {
    for (const [i, u] of mock.seedUsers.entries()) {
      const role = cfg.ADMIN_EMAILS.includes(u.email) ? 'admin' : u.role;
      await db.run(
        `INSERT INTO users (id, email, name, role, requested_role, detail, bio, photo, pw_hash, email_verified_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
        [u.id, u.email.toLowerCase(), u.name, role, u.role, u.detail || '', u.bio || '', photos[i], hash, t0],
      );
    }
    for (const [a, b] of connections) await db.run('INSERT INTO connections (a, b, created_at) VALUES ($1,$2,$3)', [a, b, t0]);
    for (const [from, to] of invites) await db.run('INSERT INTO invites (from_id, to_id, created_at) VALUES ($1,$2,$3)', [from, to, t0 - 60000]);
    for (const [i, p] of mock.seedPosts.entries()) {
      const m = media[i];
      await db.run(
        'INSERT INTO posts (id, author_id, text, media_type, media_src, media_poster, media_ratio, shared_from, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [p.id, p.authorId, p.text || '', m && m.type, m && m.src, m && m.poster, m && m.ratio, p.sharedFrom || null, p.at],
      );
      for (const [k, uid] of (p.likes || []).entries()) await db.run('INSERT INTO post_likes (post_id, user_id, created_at) VALUES ($1,$2,$3)', [p.id, uid, p.at + k]);
      for (const c of p.comments || []) await db.run('INSERT INTO post_comments (post_id, author_id, text, created_at) VALUES ($1,$2,$3,$4)', [p.id, c.authorId, c.text, c.at || p.at + 60000]);
    }
    for (const [key, list] of Object.entries(mock.seedMsgs)) {
      const [x, y] = key.split('-').map(Number);
      for (const m of list) await db.run('INSERT INTO messages (from_id, to_id, text, created_at) VALUES ($1,$2,$3,$4)', [m.from, m.from === x ? y : x, m.text, m.at]);
    }
    for (const [id, name, desc, icon, members] of communities) {
      await db.run('INSERT INTO communities (id, name, description, icon) VALUES ($1,$2,$3,$4)', [id, name, desc, icon]);
      for (const u of members) await db.run('INSERT INTO community_members (community_id, user_id) VALUES ($1,$2)', [id, u]);
    }
    for (const [id, name, icon, owner, members] of groups) {
      await db.run('INSERT INTO user_groups (id, name, icon, private, owner_id) VALUES ($1,$2,$3,true,$4)', [id, name, icon, owner]);
      for (const u of members) await db.run('INSERT INTO user_group_members (group_id, user_id) VALUES ($1,$2)', [id, u]);
    }
    // explicit ids were inserted: move the identity sequences past them
    for (const t of ['users', 'posts']) await db.run(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), (SELECT MAX(id) FROM ${t}))`);
  });
  return true;
}

if (require.main === module) {
  const { migrate } = require('./db/migrate');
  migrate()
    .then(seedDemo)
    .then((done) => console.log(done ? `Demo data created. Sign in with demo@horizon.edu / ${DEMO_PASSWORD} (all demo users share this password).` : 'Database already has users: nothing seeded.'))
    .then(() => Promise.all([require('./db/pool').close(), require('./lib/redis').close()]))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { seedDemo, DEMO_PASSWORD };
