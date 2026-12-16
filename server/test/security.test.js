'use strict';
// New tests: refresh-token rotation, e-mail verification gating the role, roles, rate limits,
// upload rejection (type, size, moderation, EXIF), CSRF / CORS, validation, health, pagination,
// and real-time fan-out across two API processes (when REDIS_URL is set).
const h = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const { call, signup, lastVerifyToken, JPEG, ORIGIN } = h;
const rate = require('../lib/ratelimit');
const moderation = require('../lib/moderation');

test.before(h.setup);
test.after(h.teardown);

const signin = (email, password = 'secret123') => call('POST', '/auth/signin', { body: { email, password } });

test('refresh token: rotated on each use, reuse revokes the whole session', async () => {
  await signup('Rita', 'rita@horizon.edu');
  const s = await signin('rita@horizon.edu');
  assert.match(s.setCookie, /HttpOnly/i);
  assert.match(s.setCookie, /SameSite=Strict/i);
  assert.match(s.setCookie, /Path=\/api\/auth/i);
  const r1 = await call('POST', '/auth/refresh', { cookie: s.cookie, origin: ORIGIN });
  assert.equal(r1.status, 200);
  assert.ok(r1.body.token);
  assert.notEqual(r1.cookie, s.cookie); // rotated
  assert.equal((await call('GET', '/auth/me', { token: r1.body.token })).status, 200);
  // the old cookie is replayed (stolen?) -> 401 and the whole family is revoked
  assert.equal((await call('POST', '/auth/refresh', { cookie: s.cookie, origin: ORIGIN })).status, 401);
  assert.equal((await call('POST', '/auth/refresh', { cookie: r1.cookie, origin: ORIGIN })).status, 401);
  // another device (other family) is not affected
  const other = await signin('rita@horizon.edu');
  assert.equal((await call('POST', '/auth/refresh', { cookie: other.cookie, origin: ORIGIN })).status, 200);
  // the refresh token is stored hashed only
  const rows = await require('../db/pool').q.all('SELECT token_hash FROM refresh_tokens');
  assert.ok(rows.every((r) => /^[a-f0-9]{64}$/.test(r.token_hash) && !s.cookie.includes(r.token_hash)));
});

test('logout revokes the session; logout-all kills every token', async () => {
  await signup('Leo', 'leo@horizon.edu');
  const a = await signin('leo@horizon.edu');
  const b = await signin('leo@horizon.edu');
  assert.equal((await call('POST', '/auth/logout', { cookie: a.cookie, origin: ORIGIN })).status, 204);
  assert.equal((await call('POST', '/auth/refresh', { cookie: a.cookie, origin: ORIGIN })).status, 401);
  assert.equal((await call('POST', '/auth/refresh', { cookie: b.cookie, origin: ORIGIN })).status, 200); // b still alive
  const c = await signin('leo@horizon.edu');
  assert.equal((await call('POST', '/auth/logout-all', { token: c.body.token, origin: ORIGIN })).status, 204);
  assert.equal((await call('GET', '/auth/me', { token: c.body.token })).status, 401); // access token dead too
  assert.equal((await call('POST', '/auth/refresh', { cookie: c.cookie, origin: ORIGIN })).status, 401);
});

test('access tokens: expired, tampered or alg=none are rejected', async () => {
  const u = await signup('Tom', 'tom@horizon.edu');
  const secret = process.env.JWT_SECRET;
  const expired = jwt.sign({ sub: String(u.id), tv: 0 }, secret, { expiresIn: -10 });
  assert.equal((await call('GET', '/auth/me', { token: expired })).status, 401);
  const none = jwt.sign({ sub: String(u.id), tv: 0 }, '', { algorithm: 'none' });
  assert.equal((await call('GET', '/auth/me', { token: none })).status, 401);
  const forged = jwt.sign({ sub: String(u.id), tv: 0 }, 'not-the-secret');
  assert.equal((await call('GET', '/auth/me', { token: forged })).status, 401);
  const exp = jwt.decode(u.token).exp - jwt.decode(u.token).iat;
  assert.equal(exp, 15 * 60); // 15 minutes
});

test('cookie endpoints need an allowed Origin (CSRF)', async () => {
  await signup('Cy', 'cy@horizon.edu');
  const s = await signin('cy@horizon.edu');
  assert.equal((await call('POST', '/auth/refresh', { cookie: s.cookie })).status, 403); // no Origin
  assert.equal((await call('POST', '/auth/refresh', { cookie: s.cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/auth/logout', { cookie: s.cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/auth/refresh', { cookie: s.cookie, origin: ORIGIN })).status, 200);
});

test('CORS: only allow-listed origins get CORS headers', async () => {
  const ok = await fetch(h.ctx.base + '/api/auth/me', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
  const evil = await fetch(h.ctx.base + '/api/auth/me', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('e-mail verification gates the role and the network', async () => {
  const su = await call('POST', '/auth/signup', { body: { name: 'Vera', email: 'vera@horizon-tech.tn', password: 'secret123', role: 'teacher', detail: 'Math' } });
  assert.equal(su.status, 201);
  assert.equal(su.body.user.role, 'pending');
  assert.equal(su.body.user.verified, false);
  const t = su.body.token;
  const blocked = await call('POST', '/posts', { token: t, body: { text: 'hi' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'EMAIL_NOT_VERIFIED');
  assert.equal((await call('GET', '/users', { token: t })).status, 403);
  assert.equal((await call('GET', '/auth/me', { token: t })).status, 200); // can still see own status
  // not listed in people search while unverified
  const ana = await signup('Ana', 'ana2@horizon.edu');
  assert.equal((await call('GET', '/users?q=vera', { token: ana.token })).body.length, 0);
  // bad / forged token
  assert.equal((await call('POST', '/auth/verify', { body: { token: 'x'.repeat(43) } })).status, 400);
  assert.equal((await call('POST', '/auth/verify', { body: { token: '<script>' } })).status, 400);
  // resend invalidates the first link
  const first = lastVerifyToken('vera@horizon-tech.tn');
  assert.equal((await call('POST', '/auth/verify/resend', { token: t })).status, 200);
  const second = lastVerifyToken('vera@horizon-tech.tn');
  assert.notEqual(first, second);
  assert.equal((await call('POST', '/auth/verify', { body: { token: first } })).status, 400);
  const ok = await call('POST', '/auth/verify', { body: { token: second } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'teacher'); // domain role granted now
  assert.equal(ok.body.user.verified, true);
  assert.equal((await call('POST', '/auth/verify', { body: { token: second } })).status, 400); // single use
  assert.equal((await call('POST', '/posts', { token: t, body: { text: 'hi' } })).status, 201);
  assert.equal((await call('GET', '/users?q=vera', { token: ana.token })).body[0].verified, true);
});

test('role middleware: only admins create communities', async () => {
  const st = await signup('Stu', 'stu@horizon.edu');
  assert.equal((await call('POST', '/communities', { token: st.token, body: { name: 'Robotics' } })).status, 403);
  const boss = await signup('Boss', 'boss@horizon.edu', { role: 'staff' }); // listed in ADMIN_EMAILS
  assert.equal((await call('GET', '/auth/me', { token: boss.token })).body.role, 'admin');
  const c = await call('POST', '/communities', { token: boss.token, body: { name: 'Robotics', icon: '🤖' } });
  assert.equal(c.status, 201);
  assert.equal(c.body.name, 'Robotics');
});

test('announcements: only teachers and staff publish them, and every user sees them', async () => {
  const st = await signup('Anis', 'anis@horizon.edu');
  const denied = await call('POST', '/posts', { token: st.token, body: { text: 'Free pizza', announcement: true } });
  assert.equal(denied.status, 403);
  const tea = await signup('Prof', 'prof@horizon.edu', { role: 'teacher', detail: 'Networks' });
  const ok = await call('POST', '/posts', { token: tea.token, body: { text: 'Exam moved to Monday', announcement: true } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.announcement, true);
  const plain = await call('POST', '/posts', { token: tea.token, body: { text: 'Only for my connections' } });
  assert.equal(plain.body.announcement, false);
  // the student is not connected to the teacher: sees the announcement, not the normal post
  const feed = (await call('GET', '/posts?limit=50', { token: st.token })).body;
  assert.ok(feed.some((p) => p.id === ok.body.id));
  assert.ok(!feed.some((p) => p.id === plain.body.id));
});

test('demo mode returns the verification link instead of e-mailing it', async () => {
  const cfg = require('../config');
  cfg.DEMO_MODE = true;
  try {
    const conf = (await call('GET', '/config')).body;
    assert.equal(conf.demoMode, true);
    assert.ok(Array.isArray(conf.openDomains));
    const r = await call('POST', '/auth/signup', { body: { name: 'Demo', email: 'demomode@horizon.edu', password: 'secret123', role: 'student', detail: 'CS' } });
    assert.equal(r.status, 201);
    assert.match(r.body.demoVerifyLink, /^\/\?verify=[A-Za-z0-9_-]{43}$/);
    const v = await call('POST', '/auth/verify', { body: { token: r.body.demoVerifyLink.split('=')[1] } });
    assert.equal(v.status, 200);
    assert.equal(v.body.user.verified, true);
  } finally { cfg.DEMO_MODE = false; }
});

test('rate limit per IP on auth endpoints, with Retry-After', async () => {
  rate.configure({ auth: 3 });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await call('POST', '/auth/verify', { body: { token: 'y'.repeat(43) } })).status);
  assert.deepEqual(codes, [400, 400, 400, 429, 429]);
  rate.configure(); // back to the defaults (AUTH_RATE_MAX=1000 in tests)
});

test('repeated wrong passwords lock that account for a while', async () => {
  rate.configure({ auth: 1000, fails: 3, lockMin: 15 });
  await signup('Lou', 'lou@horizon.edu');
  for (let i = 0; i < 3; i++) assert.equal((await signin('lou@horizon.edu', 'bad' + i)).status, 401);
  const locked = await signin('lou@horizon.edu'); // even the right password
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 60);
  await signup('Max', 'max@horizon.edu');
  assert.equal((await signin('max@horizon.edu')).status, 200); // other accounts unaffected
  rate.configure({ auth: 1000 });
});

test('uploads: wrong type, oversize and flagged images are rejected; EXIF is stripped', async () => {
  const u = await signup('Ivy', 'ivy@horizon.edu');
  const post = (media) => call('POST', '/posts', { token: u.token, body: { text: 'x', media } });
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg onload="alert(1)"/>').toString('base64');
  assert.equal((await post({ type: 'image', src: svg })).status, 400);
  const png = 'data:image/png;base64,' + Buffer.from('GIF89a not a png').toString('base64');
  assert.equal((await post({ type: 'image', src: png })).status, 400); // magic bytes do not match
  const big = 'data:image/jpeg;base64,' + Buffer.alloc(6 * 1024 * 1024, 0xff).toString('base64');
  assert.equal((await post({ type: 'image', src: big })).status, 413); // > 5 MB
  const broken = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]).toString('base64');
  assert.equal((await post({ type: 'image', src: broken })).status, 400); // looks like JPEG, is not decodable

  // EXIF (e.g. GPS position) is removed
  const withExif = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#2b7bf0' } })
    .jpeg().withExif({ IFD0: { Make: 'SecretPhone', Copyright: 'GPS 36.8N 10.1E' } }).toBuffer();
  assert.ok((await sharp(withExif).metadata()).exif);
  const ok = await post({ type: 'image', src: 'data:image/jpeg;base64,' + withExif.toString('base64') });
  assert.equal(ok.status, 201);
  const stored = Buffer.from(await (await fetch(h.ctx.base + ok.body.media.src)).arrayBuffer());
  assert.equal((await sharp(stored).metadata()).exif, undefined);
  assert.equal(stored.includes('SecretPhone'), false);

  // moderation hook: a flagged image is refused (avatar and post)
  moderation.setProvider(async () => ({ ok: false, reason: 'test' }));
  try {
    assert.equal((await post({ type: 'image', src: JPEG })).status, 422);
    assert.equal((await call('PATCH', '/users/me', { token: u.token, body: { photo: JPEG } })).status, 422);
  } finally { moderation.setProvider(null); }
  assert.equal((await call('PATCH', '/users/me', { token: u.token, body: { photo: JPEG } })).status, 200);
});

test('zod validation rejects wrong shapes everywhere', async () => {
  const u = await signup('Zed', 'zed@horizon.edu');
  assert.equal((await call('POST', '/posts', { token: u.token, body: { text: 123 } })).status, 400);
  assert.equal((await call('POST', '/posts', { token: u.token, body: { text: 'x', media: { type: 'pdf', src: 'a' } } })).status, 400);
  assert.equal((await call('POST', '/groups', { token: u.token, body: { name: ['a'] } })).status, 400);
  assert.equal((await call('POST', '/invites', { token: u.token, body: { to: 'abc' } })).status, 400);
  assert.equal((await call('GET', '/users?role=wizard', { token: u.token })).status, 400);
  assert.equal((await call('GET', '/posts/abc', { token: u.token })).status, 404);
  assert.equal((await call('GET', '/groups/..%2f..', { token: u.token })).status, 404);
  assert.equal((await call('POST', '/auth/signup', { raw: '[1,2]', headers: { 'Content-Type': 'application/json' } })).status, 400);
});

test('feed and messages use cursor pagination', async () => {
  const a = await signup('Pia', 'pia@horizon.edu');
  for (let i = 1; i <= 5; i++) await call('POST', '/posts', { token: a.token, body: { text: 'post ' + i } });
  const seen = [];
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const r = await call('GET', `/posts?limit=2${cursor ? '&cursor=' + cursor : ''}`, { token: a.token });
    seen.push(...r.body.filter((p) => !p.announcement).map((p) => p.text)); // campus announcements from other tests are also in the feed
    cursor = r.headers.get('x-next-cursor');
    if (!cursor) break;
  }
  assert.deepEqual(seen, ['post 5', 'post 4', 'post 3', 'post 2', 'post 1']);
  assert.equal((await call('GET', '/posts?cursor=%%%', { token: a.token })).status, 400);
});

test('health and readiness endpoints', async () => {
  assert.equal((await fetch(h.ctx.base + '/healthz')).status, 200);
  const r = await fetch(h.ctx.base + '/readyz');
  assert.equal(r.status, 200);
  assert.ok(r.headers.get('content-security-policy').includes("default-src 'self'")); // helmet
});

test('real-time events reach a user connected to ANOTHER API instance (Redis pub/sub)', { skip: !process.env.REDIS_URL && 'needs REDIS_URL' }, async () => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'silent', SEED_DEMO: '0' },
    stdio: 'ignore',
  });
  try {
    const base2 = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 50; i++) { try { if ((await fetch(base2 + '/readyz')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
    const x = await signup('Xavi', 'xavi@horizon.edu');
    const y = await signup('Yara', 'yara@horizon.edu');
    const inv = await call('POST', '/invites', { token: x.token, body: { to: y.id } });
    await call('POST', `/invites/${inv.body.id}/accept`, { token: y.token });
    // ticket issued by instance 1, stream opened on instance 2
    const ticket = (await call('POST', '/events/ticket', { token: y.token })).body.ticket;
    const stream = await fetch(`${base2}/api/events?ticket=${ticket}`);
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    const got = (async () => { let s = ''; for (;;) { const { value } = await reader.read(); s += Buffer.from(value).toString(); if (s.includes('event: message')) return s; } })();
    await new Promise((r) => setTimeout(r, 100));
    // message posted on instance 1
    assert.equal((await call('POST', `/messages/${y.id}`, { token: x.token, body: { text: 'cross-instance hello' } })).status, 201);
    assert.match(await got, /cross-instance hello/);
    reader.cancel();
  } finally { child.kill('SIGTERM'); }
});

test('demo mode: the confirm button verifies the signed-in account without the link', async () => {
  const cfg = require('../config');
  cfg.DEMO_MODE = true;
  try {
    const su = await call('POST', '/auth/signup', { body: { name: 'Btn', email: 'btnconfirm@horizon.edu', password: 'secret123', role: 'teacher', detail: 'CS' } });
    assert.equal(su.status, 201);
    assert.equal((await call('POST', '/auth/verify/demo-confirm')).status, 401); // needs to be signed in
    const v = await call('POST', '/auth/verify/demo-confirm', { token: su.body.token });
    assert.equal(v.status, 200);
    assert.equal(v.body.user.verified, true);
    assert.equal(v.body.user.role, 'teacher');
    assert.equal((await call('GET', '/auth/me', { token: su.body.token })).body.verified, true);
    // the link shown at sign-up was used up by the button, opening it again is harmless for the account
    assert.equal((await call('POST', '/auth/verify', { body: { token: su.body.demoVerifyLink.split('=')[1] } })).status, 400);
    assert.equal((await call('POST', '/auth/verify/demo-confirm', { token: su.body.token })).status, 200); // idempotent
    // outside demo mode the endpoint does not exist
    cfg.DEMO_MODE = false;
    assert.equal((await call('POST', '/auth/verify/demo-confirm', { token: su.body.token })).status, 404);
  } finally { cfg.DEMO_MODE = false; }
});
