// End-to-end smoke test against a running stack (default: docker compose on http://localhost:8080).
//   health -> signup -> blocked until verified -> verify (demo-mode link or API logs) -> login -> refresh
//   -> second user, invite/accept -> post, like, comment -> join a community -> SSE message -> delete both users
//   node scripts/smoke.mjs
// Needs OPEN_DOMAINS=horizon.edu and seeded communities on the stack. Env: BASE, LOGS_CMD (not used in DEMO_MODE).
import { execSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://localhost:8080';
const LOGS_CMD = process.env.LOGS_CMD || 'docker compose logs api --since 10m';
const ORIGIN = process.env.ORIGIN || BASE;
let step = 0;
const ok = (msg) => console.log(`  ✔ ${++step}. ${msg}`);
const fail = (msg) => { console.error(`  ✖ ${msg}`); process.exit(1); };

async function call(method, path, { token, body, cookie } = {}) {
  const res = await fetch(BASE + '/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const set = res.headers.getSetCookie().find((c) => c.startsWith('hz_rt='));
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: set && set.split(';')[0] };
}
const expect = (r, status, what) => { if (r.status !== status) fail(`${what}: expected ${status}, got ${r.status} ${JSON.stringify(r.body)}`); return r; };

const stamp = Date.now();
const PASS = 'smoke-pass-123';
console.log(`Smoke test on ${BASE}`);

const health = await fetch(BASE + '/readyz');
if (health.status !== 200) fail(`/readyz -> ${health.status}`);
ok(`/readyz -> 200 ${await health.text()}`);

/** Sign up, check the account is locked, confirm the e-mail (demo-mode link or API logs). */
async function newUser(tag, name) {
  const email = `smoke-${tag}-${stamp}@horizon.edu`;
  const up = expect(await call('POST', '/auth/signup', { body: { name, email, password: PASS, role: 'student', detail: 'QA' } }), 201, 'signup');
  expect(await call('POST', '/posts', { token: up.body.token, body: { text: 'too early' } }), 403, 'post before verify');
  let token = up.body.demoVerifyLink ? up.body.demoVerifyLink.split('verify=')[1] : null;
  for (let i = 0; i < 20 && !token; i++) {
    const logs = execSync(LOGS_CMD, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const line = logs.split('\n').reverse().find((l) => l.includes(email) && l.includes('verify='));
    token = line && /verify=([A-Za-z0-9_-]{43})/.exec(line)[1];
    if (!token) await new Promise((r) => setTimeout(r, 300));
  }
  if (!token) fail('verification link not found (no demo link, nothing in the API logs)');
  const v = expect(await call('POST', '/auth/verify', { body: { token } }), 200, 'verify');
  return { email, user: v.body.user, demo: !!up.body.demoVerifyLink };
}

const A = await newUser('a', 'Smoke Tester A');
ok(`signup -> 201, blocked until verified (403), verify via ${A.demo ? 'demo-mode link' : 'API logs'} -> role "${A.user.role}", verified=${A.user.verified}`);

const me = expect(await call('POST', '/auth/signin', { body: { email: A.email, password: PASS } }), 200, 'signin');
ok('login -> 200 (access token + httpOnly refresh cookie)');
const rf = expect(await call('POST', '/auth/refresh', { cookie: me.cookie }), 200, 'refresh');
if (rf.cookie === me.cookie) fail('refresh cookie was not rotated');
ok('silent refresh -> new access token, refresh cookie rotated');
expect(await call('POST', '/auth/refresh', { cookie: me.cookie }), 401, 'replayed refresh');
ok('replaying the old refresh cookie -> 401 (session family revoked)');
const TA = expect(await call('POST', '/auth/signin', { body: { email: A.email, password: PASS } }), 200, 'signin 2').body.token;

const B = await newUser('b', 'Smoke Tester B');
const TB = expect(await call('POST', '/auth/signin', { body: { email: B.email, password: PASS } }), 200, 'signin B').body.token;
const inv = expect(await call('POST', '/invites', { token: TA, body: { to: B.user.id } }), 201, 'invite');
expect(await call('POST', `/invites/${inv.body.id}/accept`, { token: TB }), 200, 'accept');
ok('second user: invite + accept -> connected');

const post = expect(await call('POST', '/posts', { token: TA, body: { text: 'Hello Horizon from the smoke test' } }), 201, 'post');
expect(await call('POST', `/posts/${post.body.id}/like`, { token: TB }), 200, 'like');
expect(await call('POST', `/posts/${post.body.id}/comments`, { token: TB, body: { text: 'Nice!' } }), 201, 'comment');
const feed = expect(await call('GET', '/posts?limit=10', { token: TB }), 200, 'feed');
const seen = feed.body.find((p) => p.id === post.body.id);
if (!seen || !seen.likes.includes(B.user.id) || !seen.comments.length) fail('post, like or comment missing from the feed');
ok(`post ${post.body.id} created, liked and commented, visible in the connection's feed`);

const comms = expect(await call('GET', '/communities', { token: TA }), 200, 'communities').body;
if (!comms.length) fail('no communities');
expect(await call('POST', `/communities/${comms[0].id}/join`, { token: TA }), 200, 'join');
const cp = expect(await call('POST', `/communities/${comms[0].id}/posts`, { token: TA, body: { text: 'Smoke test community post' } }), 201, 'community post');
await call('DELETE', `/posts/${cp.body.id}`, { token: TA });
ok(`joined community "${comms[0].name}" and posted in it`);

// SSE: B listens, A sends a message
const { ticket } = expect(await call('POST', '/events/ticket', { token: TB }), 200, 'ticket').body;
const ctrl = new AbortController();
const stream = await fetch(`${BASE}/api/events?ticket=${ticket}`, { signal: ctrl.signal });
if (stream.status !== 200) fail(`SSE stream status ${stream.status}`);
const reader = stream.body.getReader();
const got = (async () => { let s = ''; for (;;) { const { value, done } = await reader.read(); if (done) return s; s += Buffer.from(value).toString(); if (s.includes('event: message')) return s; } })();
await new Promise((r) => setTimeout(r, 300));
const text = `ping ${Date.now()}`;
expect(await call('POST', `/messages/${B.user.id}`, { token: TA, body: { text } }), 201, 'message');
const frame = await Promise.race([got, new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))]);
ctrl.abort();
if (!frame.includes(text)) fail('SSE message not received within 8 s');
ok('SSE: 1:1 message pushed to the other user in real time');

// clean up: the smoke accounts delete themselves (posts, messages and links go with them)
expect(await call('DELETE', '/users/me', { token: TA, body: { password: PASS } }), 200, 'delete A');
expect(await call('DELETE', '/users/me', { token: TB, body: { password: PASS } }), 200, 'delete B');
ok('both smoke accounts deleted');
console.log(`All ${step} smoke checks passed.`);
