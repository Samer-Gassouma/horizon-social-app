'use strict';
// Demo data for Horizon Social. Only fills an EMPTY database. Demo users are already verified.
//   npm run seed        (or start the API with SEED_DEMO=1)
// All accounts use the demo domain horizon.edu (no real person's address) and share DEMO_PASSWORD.
// Avatars and post pictures come from server/demo/mockData.js and go through the normal upload pipeline.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cfg = require('./config');
const { q, tx } = require('./db/pool');
const pw = require('./lib/passwords');
const uploads = require('./lib/uploads');

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'horizon123';
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// [id, email, name, role, detail, bio, avatar key in mockData.AV]
const USERS = [
  [1, 'demo@horizon.edu', 'Youssef Trabelsi', 'student', 'Software Engineering', 'Second-year engineering student. Backend, Docker and too much coffee.', '1'],
  [2, 'teacher@horizon.edu', 'Sana Ben Ali', 'teacher', 'Distributed Systems', 'I teach how large systems stay up. Office hours: Tuesday 14:00, room B204.', '2'],
  [3, 'mehdi@horizon.edu', 'Mehdi Gharbi', 'student', 'Data Science', 'Data science track. Kaggle on weekends.', '3'],
  [4, 'staff@horizon.edu', 'Amira Khelifi', 'staff', 'Student Affairs', 'Registrations, certificates and internship agreements. Ask me anything.', '4'],
  [5, 'karim@horizon.edu', 'Karim Jlassi', 'teacher', 'Machine Learning', 'Machine learning and computer vision. Lab sessions on Thursday.', '5'],
  [6, 'nour@horizon.edu', 'Nour Hamdi', 'student', 'Cybersecurity', 'CTF player. Ask me about OWASP.', '6'],
  [7, 'hedi@horizon.edu', 'Hedi Mansour', 'staff', 'IT Services', 'Campus Wi-Fi, accounts and labs. Open a ticket before you panic.', '7'],
  [8, 'lina@horizon.edu', 'Lina Bouzid', 'student', 'Software Engineering', 'Frontend and UI design. React fan.', '8'],
  [9, 'rania@horizon.edu', 'Rania Chaabane', 'student', 'Business Computing', 'Business computing, ERP and a bit of marketing.', null],
  [10, 'aziz@horizon.edu', 'Aziz Ferchichi', 'student', 'Embedded Systems', 'ESP32, PCBs and robots.', null],
  [11, 'ines@horizon.edu', 'Ines Mejri', 'student', 'Data Science', 'Statistics nerd. Python and R.', null],
  [12, 'oussama@horizon.edu', 'Oussama Dridi', 'student', 'Cloud & DevOps', 'Kubernetes, CI/CD, Linux.', null],
  [13, 'leila@horizon.edu', 'Leila Haddad', 'teacher', 'Databases', 'Databases and data modelling. Normalize everything.', null],
  [14, 'salma@horizon.edu', 'Salma Ayari', 'staff', 'University Library', 'Library opening hours, books and study rooms.', null],
  [15, 'bilel@horizon.edu', 'Bilel Sassi', 'student', 'Networks & Telecom', 'Cisco labs and home servers.', null],
  [16, 'yasmine@horizon.edu', 'Yasmine Kefi', 'student', 'UX Design', 'Figma, user research, accessibility.', null],
];

// pairs of connected users
const CONNECTIONS = [[1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 8], [1, 12], [2, 3], [2, 5], [2, 13], [3, 11], [3, 6], [4, 7], [4, 14], [5, 11], [6, 15], [8, 16], [9, 4], [10, 15], [12, 7], [13, 5], [8, 3], [2, 4], [4, 13]];
const INVITES = [[9, 1], [10, 1], [1, 16]]; // [from, to]

// [authorId, text, media, minutesAgo, likes, comments [authorId, text]]
// media: ['image', IMG key, ratio] or ['video', file in /public, POSTER key, ratio]
const POSTS = [
  [4, 'Registration for the spring semester opens Monday at 9:00. Bring your student card and the payment receipt to the Student Affairs office (ground floor, building A).', ['image', 'cal', '4/5'], 50, [1, 3, 6, 8, 9, 11], [[1, 'Is the online form open too?'], [4, 'Yes, the online form opens at the same time.']], true],
  [2, 'Reminder: the Distributed Systems lab is due Friday at 23:59. Keep your commits small and frequent. This is what a clean pipeline run looks like.', ['video', 'pipeline.mp4', 'pipeline', '5/4'], 95, [1, 3, 12, 8], [[12, 'Can we use GitHub Actions instead of GitLab CI?'], [2, 'Yes, any CI works as long as the tests run on every push.']]],
  [3, 'Got my CI pipeline green for the first time: lint, tests, build and Docker image. Small win but it feels good.', ['image', 'ci', '4/5'], 180, [1, 2, 11, 12], [[11, 'Congrats! Which runner do you use?'], [3, 'The default ubuntu-latest one, nothing fancy.']]],
  [1, 'Our team finished the first sprint of the integration project: sign-up with school e-mail, profiles, news feed and messages are working. Demo next week!', null, 260, [2, 3, 4, 8, 12], [[2, 'Looking forward to the demo.'], [8, 'The new mobile layout looks great.']]],
  [6, 'Anyone up for a Kubernetes study group this weekend? I drew the cluster we will build together.', ['image', 'k8s', '5/4'], 420, [12, 15, 1], [[12, 'Count me in. Saturday morning?'], [15, 'I can bring my mini PC as a node.']]],
  [5, 'Training curve from this week' + "'" + 's machine learning lab. The loss drops fast, then flattens. Why does it plateau? Best answer in the comments gets a bonus point.', ['video', 'training.mp4', 'training', '5/4'], 600, [3, 11, 1, 2], [[11, 'Learning rate too high for the later epochs? A scheduler should help.'], [5, 'Good start, Ines. What else could it be?']]],
  [8, 'Integration project sprint board: three tasks done, four to go. One column per state and a strict definition of done.', ['image', 'kanban', '5/4'], 900, [1, 16, 3], []],
  [7, 'Planned maintenance: the campus Wi-Fi in building C will be down Saturday from 8:00 to 10:00 while we replace the access points.', null, 1300, [1, 4, 14], [[15, 'Finally, the C2 signal was terrible.']], true],
  [5, 'Decision boundary of the classifier we built in class. The orange points are the ones it gets wrong. Next week: why more features is not always better.', ['image', 'ml', '4/5'], 1700, [3, 11, 6], []],
  [14, 'The library now stays open until 22:00 during the exam period (from 4 January). Study rooms can be booked at the front desk.', null, 2200, [1, 3, 9, 11, 16], [[9, 'Thank you! This helps a lot.']], true],
  [13, 'Database course: the mini-project topics are online. Teams of 3 or 4, ER diagram due before the winter break.', null, 2900, [1, 3, 8], [[3, 'Can we pick our own topic?'], [13, 'Yes, if you send it to me first.']]],
  [12, 'Wrote a short guide on deploying a Node API with Docker and a free Postgres database. Happy to share it with anyone who needs it.', null, 3600, [1, 6, 10], []],
  [16, 'Looking for 5 students for a 15-minute usability test of the new course registration screen. Coffee is on me.', null, 4400, [8, 9], [[8, 'I can do it on Wednesday.']]],
  [10, 'First prototype of our line-following robot works. Custom PCB, ESP32 and two cheap motors.', null, 5200, [15, 1, 12], [[1, 'Nice! Bring it to the tech community meetup.']]],
];

// [id, name, description, icon, members, posts [authorId, text, minutesAgo]]
const COMMUNITIES = [
  ['tech', 'Tech & Code', 'Development, AI, side projects and anything technical.', '💻', [1, 2, 3, 6, 8, 10, 12, 15], [[12, 'Monthly meetup on Thursday 18:00 in the C1 lab. Lightning talks welcome, 5 minutes each.', 300], [10, 'Who has experience with Rust on microcontrollers?', 1400]]],
  ['data', 'Data Science Club', 'Kaggle teams, datasets, notebooks and ML papers.', '📊', [3, 5, 11], [[11, 'We are forming a team for the next Kaggle competition. Two spots left.', 700], [5, 'Reading group on Friday: "Attention Is All You Need". Bring questions.', 1600]]],
  ['careers', 'Careers & Internships', 'Internship offers, CV reviews and interview tips.', '💼', [1, 3, 4, 9, 12, 16], [[4, 'Summer internship agreements must be signed before 15 May. The template is available at Student Affairs.', 500], [9, 'Any feedback on end-of-studies internship offers in Tunis for business computing?', 2000]]],
  ['sport', 'Sports & Fitness', 'Football on Wednesdays, running club and gym buddies.', '⚽', [6, 10, 15, 1], [[15, 'Football match Wednesday 17:00, we need two more players.', 900]]],
  ['life', 'Campus Life', 'Events, food spots, clubs and everything around campus.', '🎉', [1, 4, 8, 9, 14, 16], [[16, 'The new cafeteria menu is out. The couscous on Friday is a must.', 400]]],
];

// [id, name, icon, private, ownerId, members]
const GROUPS = [
  ['team4', 'Integration Project - Team 4', '🔧', true, 1, [1, 3, 8, 12]],
  ['ds-lab', 'Distributed Systems Lab', '📚', false, 2, [2, 1, 3, 12]],
  ['robotics', 'Robotics Club', '🤖', false, 10, [10, 15]],
];
const GROUP_POSTS = [
  ['team4', 1, 'Sprint review on Monday. I run the demo, Lina presents the board, Mehdi the metrics.', 120],
  ['ds-lab', 2, 'Lab 4 statement is online: build a replicated key-value store with leader election.', 800],
];

// conversations: [a, b, [[from, text, minutesAgo]]]
const CONVERSATIONS = [
  [1, 2, [[2, 'Hi Youssef, how is the integration project going?', 70], [1, 'Good! Deployment works, we are preparing the demo.', 66], [2, 'Great. Prepare a short sprint review too, 10 minutes max.', 64]]],
  [1, 3, [[3, 'Want to pair on the seed data tonight?', 140], [1, 'Sure, 21:00 on Discord?', 135], [3, 'Perfect.', 134]]],
  [1, 4, [[1, 'Hello, is my enrolment certificate ready?', 1500], [4, 'Yes, you can pick it up tomorrow from 9:00.', 1450]]],
  [3, 11, [[11, 'Did you finish the ML lab report?', 300], [3, 'Almost, just the plots left.', 290]]],
];

async function loadMock() {
  const src = fs.readFileSync(path.join(__dirname, 'demo', 'mockData.js'), 'utf8');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-seed-')), 'mock.mjs');
  fs.writeFileSync(tmp, src);
  try { return await import(pathToFileURL(tmp).href); } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
}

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
  const ago = (min) => t0 - min * MIN;

  // files first (outside the transaction): pictures are cleaned like any upload
  const photos = {};
  for (const u of USERS) if (u[6]) photos[u[0]] = await uploads.saveDataUrl(mock.AV[u[6]], 'image', u[0]);
  const posters = {};
  for (const [k, v] of Object.entries(mock.POSTER)) posters[k] = await uploads.saveDataUrl(v, 'image', 1);
  const images = {};
  for (const [k, v] of Object.entries(mock.IMG)) images[k] = await uploads.saveDataUrl(v, 'image', 1);

  await tx(async (db) => {
    for (const [id, email, name, role, detail, bio] of USERS) {
      const r = cfg.ADMIN_EMAILS.includes(email) ? 'admin' : role;
      await db.run(
        'INSERT INTO users (id, email, name, role, requested_role, detail, bio, photo, pw_hash, email_verified_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)',
        [id, email, name, r, role, detail, bio, photos[id] || null, hash, t0 - 30 * DAY + id * HOUR],
      );
    }
    for (const [x, y] of CONNECTIONS) await db.run('INSERT INTO connections (a, b, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [Math.min(x, y), Math.max(x, y), t0 - 10 * DAY]);
    for (const [from, to] of INVITES) await db.run('INSERT INTO invites (from_id, to_id, created_at) VALUES ($1,$2,$3)', [from, to, ago(30)]);

    const insertPost = async (authorId, text, media, at, space, announcement = false) => {
      const m = media ? (media[0] === 'image'
        ? { type: 'image', src: images[media[1]], poster: null, ratio: media[2] }
        : { type: 'video', src: media[1], poster: posters[media[2]], ratio: media[3] }) : null;
      const row = await db.get(
        'INSERT INTO posts (author_id, text, media_type, media_src, media_poster, media_ratio, space_type, space_id, announcement, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
        [authorId, text, m && m.type, m && m.src, m && m.poster, m && m.ratio, space ? space[0] : null, space ? space[1] : null, announcement, at],
      );
      return row.id;
    };
    for (const [authorId, text, media, min, likes, comments, announcement] of POSTS) {
      const at = ago(min);
      const id = await insertPost(authorId, text, media, at, null, !!announcement);
      for (const [k, uid] of likes.entries()) await db.run('INSERT INTO post_likes (post_id, user_id, created_at) VALUES ($1,$2,$3)', [id, uid, at + (k + 1) * MIN]);
      for (const [k, [uid, t]] of comments.entries()) await db.run('INSERT INTO post_comments (post_id, author_id, text, created_at) VALUES ($1,$2,$3,$4)', [id, uid, t, at + (k + 1) * 4 * MIN]);
    }
    for (const [a, b, list] of CONVERSATIONS) {
      for (const [from, text, min] of list) {
        await db.run('INSERT INTO messages (from_id, to_id, text, created_at, read_at) VALUES ($1,$2,$3,$4,$5)', [from, from === a ? b : a, text, ago(min), ago(min) + MIN]);
      }
    }
    for (const [id, name, desc, icon, members, posts] of COMMUNITIES) {
      await db.run('INSERT INTO communities (id, name, description, icon) VALUES ($1,$2,$3,$4)', [id, name, desc, icon]);
      for (const u of members) await db.run('INSERT INTO community_members (community_id, user_id) VALUES ($1,$2)', [id, u]);
      for (const [authorId, text, min] of posts) await insertPost(authorId, text, null, ago(min), ['community', id]);
    }
    for (const [id, name, icon, priv, owner, members] of GROUPS) {
      await db.run('INSERT INTO user_groups (id, name, icon, private, owner_id) VALUES ($1,$2,$3,$4,$5)', [id, name, icon, priv, owner]);
      for (const u of members) await db.run('INSERT INTO user_group_members (group_id, user_id) VALUES ($1,$2)', [id, u]);
    }
    for (const [gid, authorId, text, min] of GROUP_POSTS) await insertPost(authorId, text, null, ago(min), ['group', gid]);
    // explicit user ids were inserted: move the identity sequence past them
    await db.run("SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT MAX(id) FROM users))");
  });
  return true;
}

if (require.main === module) {
  const { migrate } = require('./db/migrate');
  migrate()
    .then(seedDemo)
    .then((done) => console.log(done ? 'Demo data created. Sign in with demo@horizon.edu / ' + DEMO_PASSWORD + ' (all demo users share this password).' : 'Database already has users: nothing seeded.'))
    .then(() => Promise.all([require('./db/pool').close(), require('./lib/redis').close()]))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { seedDemo, DEMO_PASSWORD, USERS };
