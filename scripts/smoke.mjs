// End-to-end smoke test against a running stack (default: docker compose on http://localhost:8080).
//   signup -> blocked until verified -> verify (link from the API logs) -> login -> refresh -> post -> SSE
//   node scripts/smoke.mjs
// Needs SEED_DEMO=1 and OPEN_DOMAINS=horizon.edu on the stack. Env: BASE, LOGS_CMD.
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

const email = `smoke${Date.now()}@horizon.edu`;
console.log(`Smoke test on ${BASE} as ${email}`);

const up = expect(await call('POST', '/auth/signup', { body: { name: 'Smoke Tester', email, password: 'smoke-pass-123', role: 'student', detail: 'QA' } }), 201, 'signup');
ok(`signup -> 201, role "${up.body.user.role}", verified=${up.body.user.verified}`);
expect(await call('POST', '/posts', { token: up.body.token, body: { text: 'too early' } }), 403, 'post before verify');
ok('posting before e-mail verification -> 403');

let token = null;
for (let i = 0; i < 20 && !token; i++) {
  const logs = execSync(LOGS_CMD, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const line = logs.split('\n').reverse().find((l) => l.includes(email) && l.includes('verify='));
  token = line && /verify=([A-Za-z0-9_-]{43})/.exec(line)[1];
  if (!token) await new Promise((r) => setTimeout(r, 300));
}
if (!token) fail('verification link not found in the API logs');
ok('verification link found in the API logs (console mailer)');
const v = expect(await call('POST', '/auth/verify', { body: { token } }), 200, 'verify');
ok(`verify -> role "${v.body.user.role}", verified=${v.body.user.verified}`);

const me = expect(await call('POST', '/auth/signin', { body: { email, password: 'smoke-pass-123' } }), 200, 'signin');
ok('login -> 200 (access token + httpOnly refresh cookie)');
const rf = expect(await call('POST', '/auth/refresh', { cookie: me.cookie }), 200, 'refresh');
if (rf.cookie === me.cookie) fail('refresh cookie was not rotated');
ok('silent refresh -> new access token, refresh cookie rotated');
expect(await call('POST', '/auth/refresh', { cookie: me.cookie }), 401, 'replayed refresh');
ok('replaying the old refresh cookie -> 401 (session family revoked)');
const s2 = expect(await call('POST', '/auth/signin', { body: { email, password: 'smoke-pass-123' } }), 200, 'signin 2');
const T = s2.body.token;

// connect with the demo user so we can message them
const demo = expect(await call('POST', '/auth/signin', { body: { email: 'demo@horizon.edu', password: 'horizon123' } }), 200, 'demo signin');
const inv = expect(await call('POST', '/invites', { token: T, body: { to: demo.body.user.id } }), 201, 'invite');
expect(await call('POST', `/invites/${inv.body.id}/accept`, { token: demo.body.token }), 200, 'accept');
ok('invite + accept -> connected with the demo user');

const post = expect(await call('POST', '/posts', { token: T, body: { text: 'Hello Horizon from the smoke test 👋' } }), 201, 'post');
const feed = expect(await call('GET', '/posts?limit=5', { token: demo.body.token }), 200, 'feed');
if (!feed.body.some((p) => p.id === post.body.id)) fail('post not in the demo feed');
ok(`post ${post.body.id} created and visible in the demo user's feed`);

// SSE: the demo user listens (through nginx, any replica), the smoke user sends a message
const { ticket } = expect(await call('POST', '/events/ticket', { token: demo.body.token }), 200, 'ticket').body;
const ctrl = new AbortController();
const stream = await fetch(`${BASE}/api/events?ticket=${ticket}`, { signal: ctrl.signal });
if (stream.status !== 200) fail(`SSE stream status ${stream.status}`);
const reader = stream.body.getReader();
const got = (async () => { let s = ''; for (;;) { const { value, done } = await reader.read(); if (done) return s; s += Buffer.from(value).toString(); if (s.includes('event: message')) return s; } })();
await new Promise((r) => setTimeout(r, 300));
const text = `ping ${Date.now()}`;
expect(await call('POST', `/messages/${demo.body.user.id}`, { token: T, body: { text } }), 201, 'message');
const frame = await Promise.race([got, new Promise((r) => setTimeout(() => r('TIMEOUT'), 5000))]);
ctrl.abort();
if (!frame.includes(text)) fail('SSE message not received within 5 s');
ok('SSE: message pushed to the demo user in real time');
console.log(`All ${step} smoke checks passed.`);
