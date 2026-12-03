'use strict';
// The 11 original v2 API tests, adapted to PostgreSQL + e-mail verification + 15-min access tokens.
// Run: npm test   (needs PostgreSQL; see README)
const h = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, signup, verify, JPEG, FAKE } = h;

test.before(h.setup);
test.after(h.teardown);

let ana, bob, cara;

test('the e-mail domain decides the role', async () => {
  const su = (email, extra = {}) => call('POST', '/auth/signup', { body: { name: 'T', email, password: 'secret123', detail: 'x', ...extra } });
  const st = await su('t1@horizon-university.tn', { role: 'teacher' }); // asked role is ignored
  assert.equal(st.status, 201);
  assert.equal(st.body.user.role, 'pending'); // granted only after the e-mail is confirmed
  assert.equal(st.body.user.requestedRole, 'student');
  assert.equal((await verify('t1@horizon-university.tn')).role, 'student');
  const te = await su('t2@horizon-tech.tn', { role: 'teacher' });
  assert.equal(te.status, 201);
  assert.equal((await verify('t2@horizon-tech.tn')).role, 'teacher');
  assert.equal((await su('t3@horizon-tech.tn', { role: 'staff' })).body.user.requestedRole, 'staff');
  assert.equal((await su('t4@horizon-tech.tn', { role: 'student' })).status, 400);
  assert.equal((await su('t5@horizon-tech.tn')).status, 400);
  assert.equal((await su('t6@gmail.com')).status, 400);
});

test('signup, signin and validation', async () => {
  ana = await signup('Ana', 'ana@horizon.edu');
  bob = await signup('Bob', 'bob@horizon.edu', { role: 'teacher' });
  cara = await signup('Cara', 'cara@horizon.edu');
  assert.equal((await call('POST', '/auth/signup', { body: { name: 'X', email: 'ANA@horizon.edu', password: 'secret123', role: 'student', detail: 'x' } })).status, 409);
  assert.equal((await call('POST', '/auth/signup', { body: { name: 'X', email: 'nope', password: 'secret123', detail: 'x' } })).status, 400);
  assert.equal((await call('POST', '/auth/signup', { body: { name: 'X', email: 'x@y.co', password: '123', detail: 'x' } })).status, 400);
  assert.equal((await call('POST', '/auth/signin', { body: { email: 'ana@horizon.edu', password: 'wrong' } })).status, 401);
  assert.equal((await call('POST', '/auth/signin', { body: { email: 'ghost@horizon.edu', password: 'secret123' } })).status, 401);
  const ok = await call('POST', '/auth/signin', { body: { email: 'Ana@Horizon.edu', password: 'secret123' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.pw_hash, undefined);
  assert.equal(ok.body.user.verified, true);
  assert.match(ok.setCookie, /HttpOnly/i); // refresh token only in an httpOnly cookie
  assert.equal((await call('GET', '/auth/me')).status, 401);
  assert.equal((await call('GET', '/auth/me', { token: 'garbage.token' })).status, 401);
  assert.equal((await call('GET', '/auth/me', { token: ana.token })).body.email, 'ana@horizon.edu');
});

test('public user data never leaks email or hash', async () => {
  const list = await call('GET', '/users?q=bo', { token: ana.token }); // full-text prefix search
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].name, 'Bob');
  assert.equal(list.body[0].relation, 'none');
  assert.equal(list.body[0].email, undefined);
  assert.equal(list.body[0].verified, true);
  assert.equal((await call('GET', '/users?q=%25', { token: ana.token })).body.length, 0); // symbols only: no match
});

test('invites, connections and feed visibility', async () => {
  const post = await call('POST', '/posts', { token: bob.token, body: { text: 'Hello from Bob' } });
  assert.equal(post.status, 201);
  assert.equal((await call('GET', '/posts', { token: ana.token })).body.length, 0); // not connected yet
  assert.equal((await call('POST', '/invites', { token: ana.token, body: { to: ana.id } })).status, 400);
  const inv = await call('POST', '/invites', { token: ana.token, body: { to: bob.id } });
  assert.equal(inv.status, 201);
  assert.equal((await call('POST', '/invites', { token: ana.token, body: { to: bob.id } })).status, 409);
  assert.equal((await call('POST', `/invites/${inv.body.id}/accept`, { token: cara.token })).status, 404); // not the recipient
  assert.equal((await call('GET', '/invites', { token: bob.token })).body.incoming.length, 1);
  assert.equal((await call('POST', `/invites/${inv.body.id}/accept`, { token: bob.token })).status, 200);
  const feed = await call('GET', '/posts', { token: ana.token });
  assert.equal(feed.body.length, 1);
  assert.equal(feed.body[0].text, 'Hello from Bob');
  assert.equal((await call('GET', '/connections', { token: ana.token })).body[0].id, bob.id);
});

test('post lifecycle: like, comment, edit, share, delete', async () => {
  const p = (await call('POST', '/posts', { token: ana.token, body: { text: 'My first post' } })).body;
  assert.equal((await call('POST', `/posts/${p.id}/like`, { token: bob.token })).body.liked, true);
  assert.deepEqual((await call('POST', `/posts/${p.id}/like`, { token: bob.token })).body, { liked: false, likes: [] });
  await call('POST', `/posts/${p.id}/like`, { token: bob.token });
  assert.equal((await call('POST', `/posts/${p.id}/comments`, { token: bob.token, body: { text: 'Nice!' } })).status, 201);
  assert.equal((await call('POST', `/posts/${p.id}/comments`, { token: bob.token, body: { text: '   ' } })).status, 400);
  assert.equal((await call('PATCH', `/posts/${p.id}`, { token: bob.token, body: { text: 'hacked' } })).status, 403);
  const edited = (await call('PATCH', `/posts/${p.id}`, { token: ana.token, body: { text: 'Edited' } })).body;
  assert.equal(edited.edited, true);
  assert.equal(edited.likes.length, 1);
  assert.equal(edited.comments[0].text, 'Nice!');
  const share = (await call('POST', '/posts', { token: bob.token, body: { text: '', sharedFrom: p.id } })).body;
  assert.equal(share.original.text, 'Edited');
  assert.equal((await call('GET', `/posts/${p.id}`, { token: ana.token })).body.shares, 1);
  assert.equal((await call('POST', '/posts', { token: ana.token, body: { text: '' } })).status, 400);
  assert.equal((await call('DELETE', `/posts/${p.id}`, { token: bob.token })).status, 403);
  assert.equal((await call('DELETE', `/posts/${p.id}`, { token: ana.token })).status, 204);
  const orphan = (await call('GET', `/posts/${share.id}`, { token: ana.token })).body;
  assert.equal(orphan.sharedFrom, p.id);
  assert.equal(orphan.original, null); // frontend shows "original post was deleted"
});

test('media uploads are verified, stored and cleaned up', async () => {
  assert.equal((await call('POST', '/posts', { token: ana.token, body: { text: 'x', media: { type: 'image', src: FAKE } } })).status, 400);
  assert.equal((await call('POST', '/posts', { token: ana.token, body: { text: 'x', media: { type: 'image', src: 'https://evil.example/a.jpg' } } })).status, 400);
  assert.equal((await call('POST', '/posts', { token: ana.token, body: { text: 'x', media: { type: 'video', src: JPEG } } })).status, 400);
  const p = await call('POST', '/posts', { token: ana.token, body: { text: 'pic', media: { type: 'image', src: JPEG, ratio: '5/4' } } });
  assert.equal(p.status, 201);
  assert.match(p.body.media.src, /^\/uploads\/[a-f0-9]{32}\.jpg$/);
  const file = await fetch(h.ctx.base + p.body.media.src);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/jpeg');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  const part = await fetch(h.ctx.base + p.body.media.src, { headers: { Range: 'bytes=0-3' } });
  assert.equal(part.status, 206);
  await call('DELETE', `/posts/${p.body.id}`, { token: ana.token });
  assert.equal((await fetch(h.ctx.base + p.body.media.src)).status, 404);
  assert.equal((await fetch(h.ctx.base + '/uploads/..%2f..%2fetc%2fpasswd')).status, 404);
  assert.equal((await fetch(h.ctx.base + '/uploads/auth.secret')).status, 404);
});

test('messages: only between connections, unread counts, real-time event', async () => {
  assert.equal((await call('POST', `/messages/${cara.id}`, { token: ana.token, body: { text: 'hi' } })).status, 403);
  const t = (await call('POST', '/events/ticket', { token: bob.token })).body.ticket;
  const stream = await fetch(`${h.ctx.base}/api/events?ticket=${t}`);
  assert.equal(stream.status, 200);
  assert.equal((await fetch(`${h.ctx.base}/api/events?ticket=${t}`)).status, 401); // tickets are single use
  const reader = stream.body.getReader();
  const got = (async () => { let s = ''; for (;;) { const { value } = await reader.read(); s += Buffer.from(value).toString(); if (s.includes('event: message')) return s; } })();
  const sent = await call('POST', `/messages/${bob.id}`, { token: ana.token, body: { text: 'Salut Bob' } });
  assert.equal(sent.status, 201);
  assert.match(await got, /Salut Bob/);
  reader.cancel();
  const convs = (await call('GET', '/conversations', { token: bob.token })).body;
  assert.equal(convs.unreadTotal, 1);
  assert.equal(convs.conversations[0].last.text, 'Salut Bob');
  await call('POST', `/messages/${ana.id}/read`, { token: bob.token });
  assert.equal((await call('GET', '/conversations', { token: bob.token })).body.unreadTotal, 0);
  assert.equal((await call('GET', `/messages/${ana.id}`, { token: bob.token })).body.length, 1);
  assert.equal((await call('GET', `/messages/${bob.id}`, { token: cara.token })).status, 403);
});

test('communities and private groups enforce membership', async () => {
  const g = (await call('POST', '/groups', { token: ana.token, body: { name: 'Study', icon: '📚' } })).body;
  assert.equal(g.private, true);
  assert.equal((await call('GET', `/groups/${g.id}`, { token: cara.token })).status, 404); // invisible to outsiders
  assert.equal((await call('GET', '/groups', { token: cara.token })).body.length, 0);
  assert.equal((await call('POST', `/groups/${g.id}/join`, { token: cara.token })).status, 404);
  assert.equal((await call('POST', `/groups/${g.id}/members`, { token: ana.token, body: { userId: cara.id } })).status, 400); // not a connection
  assert.equal((await call('POST', `/groups/${g.id}/members`, { token: ana.token, body: { userId: bob.id } })).status, 201);
  assert.equal((await call('POST', `/groups/${g.id}/members`, { token: bob.token, body: { userId: cara.id } })).status, 403);
  const gp = (await call('POST', `/groups/${g.id}/posts`, { token: bob.token, body: { text: 'secret plan' } })).body;
  assert.equal((await call('GET', `/posts/${gp.id}`, { token: cara.token })).status, 404);
  assert.equal((await call('POST', `/posts/${gp.id}/like`, { token: cara.token })).status, 404);
  assert.equal((await call('GET', `/groups/${g.id}/posts`, { token: ana.token })).body.length, 1);
  assert.equal((await call('GET', '/posts', { token: ana.token })).body.some((p) => p.id === gp.id), false); // not in the feed
  assert.equal((await call('DELETE', `/posts/${gp.id}`, { token: ana.token })).status, 204); // owner moderates
  assert.equal((await call('DELETE', `/groups/${g.id}`, { token: bob.token })).status, 403);
  assert.equal((await call('DELETE', `/groups/${g.id}`, { token: ana.token })).status, 204);

  // communities are created by an admin; insert one directly for the test
  await require('../db/pool').q.run("INSERT INTO communities (id, name, description, icon) VALUES ('c9','Chess','Play','♟')");
  assert.equal((await call('POST', '/communities/c9/posts', { token: ana.token, body: { text: 'x' } })).status, 403);
  await call('POST', '/communities/c9/join', { token: ana.token });
  assert.equal((await call('POST', '/communities/c9/posts', { token: ana.token, body: { text: 'e4!' } })).status, 201);
  assert.equal((await call('GET', '/communities', { token: ana.token })).body[0].joined, true);
});

test('password change invalidates old tokens; account deletion', async () => {
  const dan = await signup('Dan', 'dan@horizon.edu');
  assert.equal((await call('POST', '/auth/password', { token: dan.token, body: { current: 'bad', next: 'newsecret1' } })).status, 403);
  const r = await call('POST', '/auth/password', { token: dan.token, body: { current: 'secret123', next: 'newsecret1' } });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/auth/me', { token: dan.token })).status, 401);
  assert.equal((await call('POST', '/auth/refresh', { cookie: dan.cookie, origin: h.ORIGIN })).status, 401); // other sessions revoked too
  assert.equal((await call('GET', '/auth/me', { token: r.body.token })).status, 200);
  assert.equal((await call('DELETE', '/users/me', { token: r.body.token, body: { password: 'wrong' } })).status, 403);
  assert.equal((await call('DELETE', '/users/me', { token: r.body.token, body: { password: 'newsecret1' } })).status, 200);
  assert.equal((await call('POST', '/auth/signin', { body: { email: 'dan@horizon.edu', password: 'newsecret1' } })).status, 401);
});

test('profile photo, limits and error handling', async () => {
  const me = await call('PATCH', '/users/me', { token: ana.token, body: { bio: 'Hi', photo: JPEG } });
  assert.match(me.body.photo, /^\/uploads\//);
  assert.equal((await call('PATCH', '/users/me', { token: ana.token, body: { photo: null } })).body.photo, null);
  assert.equal((await fetch(h.ctx.base + me.body.photo)).status, 404); // old file removed
  assert.equal((await call('PATCH', '/users/me', { token: ana.token, body: { name: 'x'.repeat(500) } })).status, 400);
  assert.equal((await call('GET', '/nope', { token: ana.token })).status, 404);
  assert.equal((await call('PUT', '/posts', { token: ana.token })).status, 405);
  const bad = await fetch(h.ctx.base + '/api/auth/signin', { method: 'POST', body: '{oops' });
  assert.equal(bad.status, 400);
  const big = await fetch(h.ctx.base + '/api/auth/signin', { method: 'POST', body: 'x'.repeat(30000) });
  assert.equal(big.status, 413);
  assert.equal((await fetch(h.ctx.base + '/%E0%A4%A')).status >= 400, true);
  const err = await bad.json();
  assert.deepEqual(Object.keys(err), ['error']); // no stack, no internals
});

test('sign-in attempts are rate limited', async () => {
  require('../lib/ratelimit').configure({ auth: 5 });
  let last;
  for (let i = 0; i < 12; i++) last = await call('POST', '/auth/signin', { body: { email: 'ana@horizon.edu', password: 'wrong' + i } });
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  require('../lib/ratelimit').configure({ auth: 1000 });
});
