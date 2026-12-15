# Horizon Social — campus network (Vite + React + Node.js)

Students, teachers and staff of Horizon follow each other, post, message in real time, and meet in communities and groups.
Plain JavaScript everywhere: React 18 + Vite on the front, Node.js (Express) on the back, PostgreSQL for data, Redis for real time and limits.

## Quick start (everything in Docker)

```bash
cp .env.example .env
# edit .env: set JWT_SECRET (openssl rand -hex 32) and POSTGRES_PASSWORD
# for a demo: SEED_DEMO=1 and OPEN_DOMAINS=horizon.edu
docker compose up --build
```
Open http://localhost:8080 — demo login `demo@horizon.edu` / `horizon123` (with `SEED_DEMO=1`).
Without `RESEND_API_KEY`, verification e-mails are printed in the logs: `docker compose logs api | grep verify=`.

End-to-end check of a running stack (signup → verify → login → refresh → post → real-time message):
```bash
node scripts/smoke.mjs
```

## Free online demo (one container)

The demo runs as **one Docker web service on Render's free plan** with a **free Neon PostgreSQL** database.
`deploy/render.Dockerfile` builds the React app and starts the Node API, which also serves the frontend, so there is one URL and no CORS setup.
On free hosting:

- **No Redis**: without `REDIS_URL` the API uses its in-memory store (rate limits, SSE tickets, real-time fan-out). That is fine for one instance.
- **Uploads in PostgreSQL** (`STORAGE=db`): Render's free disk is wiped on every restart, so pictures go into a `files` table instead.
- **Demo mode** (`DEMO_MODE=1`): no e-mail is sent. After sign-up the "Check your inbox" screen shows the confirmation link the e-mail would contain. Only for demos. Turn it off and set `RESEND_API_KEY` for real users.

Environment on the service: `DATABASE_URL` (Neon, `sslmode=require`), `JWT_SECRET`, `APP_URL` (the public URL), `SEED_DEMO=1`, `DEMO_MODE=1`, `OPEN_DOMAINS=horizon.edu`, `PG_POOL_MAX=5`. `render.yaml` describes the same service as a Render Blueprint.

Check a deployed instance end to end (health, sign-up, verification, login, refresh, post, like, comment, community, real-time message; the two test accounts delete themselves):
```bash
BASE=https://<your-service>.onrender.com node scripts/smoke.mjs
```
Free services sleep after 15 minutes without traffic, and the first request then takes about a minute. Open `/healthz` a couple of minutes before a demo.

## Local development (hot reload)

```bash
npm install
docker run -d --name hz-pg -e POSTGRES_USER=horizon -e POSTGRES_PASSWORD=horizon -e POSTGRES_DB=horizon -p 5432:5432 postgres:17-alpine
npm run server:dev     # API on :3001, migrates + demo data (server/.env.dev); Redis optional in dev
npm run dev            # Vite on http://localhost:5173 (proxies /api and /uploads)
```

| Command | What it does |
|---|---|
| `npm run migrate` | apply new SQL migrations (`server/db/migrations`) |
| `npm run seed` | demo data into an empty database |
| `npm test` | 27 API tests (needs Postgres: `TEST_DATABASE_URL`, optional `REDIS_URL`) |
| `npm run lint` | ESLint |
| `npm run build` | production frontend in `dist/` |

Tests use their own database: `createdb horizon_test`, then
`TEST_DATABASE_URL=postgres://horizon:horizon@127.0.0.1:5432/horizon_test REDIS_URL=redis://127.0.0.1:6379 npm test`.

## Phones (responsive web)

The React app is responsive. On screens up to 600px wide the side navigation becomes a bottom tab bar (Feed, Communities, Groups, People, Messages, Profile), the feed, communities and messages stack in one column, people become compact list rows, and an open chat goes full screen above the composer. Inputs are 16px so iOS does not zoom on focus, and the top bar respects the notch / Dynamic Island safe area (`viewport-fit=cover`). Desktop layout is unchanged. This is the web app on a phone; a native app is a later step.

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React + Vite build] -->|HTTPS| N[nginx<br/>static files · /uploads · reverse proxy · SSE]
  N -->|/api| A[Node API<br/>1 instance by default]
  A -->|SQL, parameterized| P[(PostgreSQL<br/>11 tables + auth)]
  A <-->|pub/sub · tickets · rate limits · cache| R[(Redis)]
  A -->|files| S[(Local volume<br/>or S3 / Cloudflare R2)]
  A -->|verification mail| M[Resend<br/>or console]
```

- **One API instance by default**: `docker compose up` starts nginx, one Node API, PostgreSQL and Redis.
- **Scale out when needed**: `docker compose up -d --scale api=2` (or more). The API is stateless (no session in memory): tokens are JWT, SSE tickets and rate-limit counters live in Redis, and real-time events are published on Redis so whichever instance holds a user's stream delivers them. nginx looks up the `api` service name on every request, so it spreads traffic over the running instances without a config change.
- **Real time**: Server-Sent Events. With several API instances, a message posted on one reaches a user connected to another (tested).
- **Health**: `/healthz` (alive) and `/readyz` (Postgres + Redis OK). On `SIGTERM` the API fails `/readyz`, closes streams, drains requests and closes its pools (graceful shutdown).
- **Logs**: JSON (pino), auth headers and cookies redacted.

## Configuration
All settings are environment variables; see [`.env.example`](.env.example) for the full list with comments.

| Variable | Needed | Meaning |
|---|---|---|
| `JWT_SECRET` | prod | signs access tokens; same value on every API instance |
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `REDIS_URL` | prod | Redis (without it: in-memory, one process only) |
| `APP_URL`, `CORS_ORIGINS` | yes | public URL (e-mail links) and allowed browser origins |
| `RESEND_API_KEY`, `MAIL_FROM` | prod | send real e-mails (otherwise logged) |
| `OPEN_DOMAINS`, `ADMIN_EMAILS` | no | extra sign-up domains; e-mails that become admin |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_PUBLIC_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | no | store uploads on S3 / R2 instead of the local volume |
| `MODERATION_PROVIDER` | no | `none` (default) or `nsfwjs` |
| `ACCESS_TTL_MIN`, `REFRESH_TTL_DAYS`, `RATE_MAX`, `AUTH_RATE_MAX`, `LOGIN_MAX_FAILS`, `LOGIN_LOCK_MIN`, `MAX_BODY_MB` | no | tuning (defaults 15, 30, 600, 10, 5, 15, 32) |

## Security notes

- **Sign-up rule**: the school e-mail domain decides the role (`@horizon-university.tn` → student, `@horizon-tech.tn` → teacher or staff). The role is granted **only after the e-mail is confirmed** (single-use link, 24 h, only its SHA-256 is stored). Until then the account can only see its own status.
- **Verified badge**: shown next to the role for every user with a confirmed school e-mail.
- **Announcements (RBAC)**: teachers, staff and admins can tick "Announcement" when posting; the post then reaches every feed on campus, not only their connections. Students get a 403 if they try.
- **Sessions**: 15-minute JWT access token kept in memory by the app (not in localStorage). Refresh token in an `httpOnly`, `Secure`, `SameSite=Strict` cookie scoped to `/api/auth`, stored hashed, **rotated on every use**; re-using an old one revokes the whole session (theft detection). "Log out everywhere" and password changes revoke every token.
- **Passwords**: scrypt with a random salt; constant-time compare; same timing for unknown e-mails.
- **Brute force**: per-IP limits (all API calls; stricter on sign-in / sign-up / verify) and a 15-minute lock after 5 wrong passwords on one account. Shared through Redis, so they hold across API instances.
- **CSRF**: cookie endpoints require an allowed `Origin` on top of `SameSite=Strict`. Everything else uses the `Authorization` header, which browsers never send by themselves.
- **Input**: zod schemas on every body, query and URL parameter; body size limits per route; parameterized SQL only.
- **Uploads**: type checked by magic bytes (no SVG/HTML), size limits, images re-encoded with sharp (EXIF/GPS removed, decompression-bomb limit), random file names, served with `nosniff` and a sandbox CSP from a volume outside the app folder (or S3/R2).
- **Moderation**: every avatar and post image goes through a moderation hook (`server/lib/moderation.js`). The default provider accepts everything (**TODO before opening to everyone**); `MODERATION_PROVIDER=nsfwjs` turns on a local nudity classifier, and a cloud API fits the same interface. Rejected images get a 422.
- **Headers**: helmet (CSP, HSTS in production, frame-ancestors none, no-referrer), strict CORS allowlist, no `X-Powered-By`.
- **Errors**: one central handler; clients get `{ "error": "..." }`, never a stack trace.
- **Why no selfie / face verification**: dating apps verify faces because strangers meet. Horizon is a closed campus network where the school e-mail already proves who you are. Face matching would mean collecting biometric data (sensitive data under GDPR and Tunisian data-protection law), extra cost and new failure cases, for little gain. The e-mail Verified badge plus image moderation and reporting cover the real risks.

## Project structure

```
src/                 React app (Vite)
  api.js             API client: silent token refresh, SSE
  components/        Auth, VerifyEmail, PostCard, Role (+ Verified badge), ...
server/              Node API (see server/README.md for every endpoint)
deploy/nginx.conf    reverse proxy, static files, SSE settings
docker-compose.yml   nginx + 1 Node API (scalable with --scale) + PostgreSQL + Redis
Dockerfile           multi-stage: api image and web (nginx) image
.github/workflows/   CI: lint, tests on Postgres + Redis, build, docker images
scripts/smoke.mjs    end-to-end smoke test
```
