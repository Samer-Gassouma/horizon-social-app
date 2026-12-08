# Horizon API

Node.js (Express 5) + PostgreSQL + Redis. Plain JavaScript (CommonJS). Needs **Node 22.13+**.

```
server/
  index.js          start: migrate -> (seed) -> listen -> graceful shutdown
  app.js            express app: helmet, CORS allowlist, rate limit, API, uploads, error handler
  config.js         every setting from environment variables
  db/               pool.js (pg), migrate.js (runner), migrations/NNN_*.sql
  lib/              tokens, passwords, mailer, ratelimit, redis, events (SSE), uploads, storage, moderation, validate (zod)
  middleware/       auth.js (requireAuth / requireVerified / requireRole), csrf.js (origin check)
  routes/           auth, users, connections, posts, messages, spaces (communities + groups), events
  seed.js           demo data (empty database only)
  test/             node --test: api.test.js (the 11 v2 tests, adapted) + security.test.js
```

## API
All paths start with `/api`, JSON in/out, errors are `{ "error": "message" }` (no stack traces).
Send `Authorization: Bearer <access token>` except on sign-up / sign-in / verify / refresh / logout. Times are ms since epoch.
Every body, query and URL parameter is validated with zod. Lists that page send the next cursor in the `X-Next-Cursor` header.

**Auth**
- `POST /auth/signup {name,email,password,role,detail}` -> `201 {token,user}` + refresh cookie. The role is **pending** until the e-mail is confirmed.
- `POST /auth/verify {token}` -> grants the domain role and the Verified badge (token from the e-mail link `/?verify=...`, single use, 24 h)
- `POST /auth/verify/resend` (signed in, not yet verified)
- `POST /auth/signin {email,password}` -> `{token,user}` + refresh cookie. 5 wrong passwords lock the account 15 min.
- `POST /auth/refresh` (cookie + allowed Origin) -> new access token, cookie rotated. Re-using an old cookie revokes the whole session.
- `POST /auth/logout` (cookie) · `POST /auth/logout-all` (bearer: every device, every token)
- `GET /auth/me` · `POST /auth/password {current,next}` (signs out every other device)

**Users** — `GET /users?q=&role=&limit=` (full-text prefix search; verified users only; each has `relation` and `verified`) · `GET /users/:id` · `GET /users/:id/posts` · `GET /users/:id/connections` · `PATCH /users/me {name,detail,bio,photo}` · `DELETE /users/me {password}`

**Network** — `GET /connections` · `DELETE /connections/:userId` · `GET /invites` · `POST /invites {to}` · `POST /invites/:id/accept` · `POST /invites/:id/decline` · `DELETE /invites/:id`

**Posts** — `GET /posts?role=&cursor=&limit=` (feed: you + connections; `before=<ms>` still accepted) · `POST /posts {text,media?,sharedFrom?}` · `GET|PATCH|DELETE /posts/:id` · `POST /posts/:id/like` · `POST /posts/:id/comments {text}` · `DELETE /posts/:id/comments/:cid`
`media` = `{type:'image'|'video', src:<data URL>, poster?, ratio}`. Images ≤ 5 MB (re-encoded, EXIF removed, moderated), videos ≤ 20 MB.

**Messages** — `GET /conversations` · `GET /messages/:userId?after=&cursor=&limit=` · `POST /messages/:userId {text}` · `POST /messages/:userId/read`

**Communities** — `GET /communities` · `POST /communities` (**admin only**) · `GET /communities/:id` · `POST /communities/:id/join|leave` · `GET|POST /communities/:id/posts`

**Groups** — `GET /groups` · `POST /groups {name,icon,private}` · `GET|DELETE /groups/:id` · `POST /groups/:id/join|leave` · `POST /groups/:id/members {userId}` · `DELETE /groups/:id/members/:userId` · `GET|POST /groups/:id/posts`

**Real time** — `POST /events/ticket` -> `{ticket}` (30 s, single use, stored in Redis) · `GET /events?ticket=` (SSE: `message`, `messages:read`, `invite`, `invite:accepted`, `invite:cancelled`, `connection:removed`, `group:added`)

**Ops** — `GET /healthz` (process alive) · `GET /readyz` (Postgres + Redis reachable, 503 while shutting down)

## Database
Migrations are plain SQL files in `db/migrations`, applied in order once (`schema_migrations` table, advisory lock so several API instances can start together). Add a change as the next number, e.g. `004_add_reports.sql`, never edit an applied file.
`npm run migrate` applies them by hand; the API also runs them at start.
