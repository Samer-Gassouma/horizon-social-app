# Horizon Social Network — Vite + React

## Setup

```bash
npm install
npm run dev
```

Then open http://localhost:5173

## Sign in (mock)
- Email: `demo@horizon.edu` + any password → Mike Johnson
- Any unknown email → creates a new starter profile

## Project structure

```
src/
  components/
    Avatar.jsx       — user avatar circle with photo or initials
    Auth.jsx         — sign in / sign up page
    Compose.jsx      — post composer (text + image/video upload)
    Icon.jsx         — SVG icon system
    Lightbox.jsx     — fullscreen image/video viewer
    Logo.jsx         — Horizon logo
    Media.jsx        — post media (4:5 portrait or 5:4 landscape)
    PostCard.jsx     — full post card with likes, comments, menu
    Role.jsx         — role badge (Student / Staff / Teacher)
  data/
    mockData.js      — seed users, posts, avatars, images, videos
  App.jsx            — main app: routing, state, feed, people, messages
  index.css          — glass UI design system
  main.jsx           — React entry point
public/
  logo.png           — Horizon University logo
  pipeline.mp4       — sample video post (4:5)
  training.mp4       — sample video post (5:4)
```

## Run (frontend + backend)
Needs Node 22.13+.
```bash
npm install
npm run server:dev   # terminal 1: API on :3001 with demo data
npm run dev          # terminal 2: frontend on :5173 (proxies /api and /uploads)
```
Open http://localhost:5173 and sign in with `demo@horizon.edu` / `horizon123` (also `sara@`, `youssef@`, `amira@`, `karim@`, `nour@`, `hedi@`, `lina@horizon.edu`).

The frontend talks to the real API: sign-up/sign-in with a saved session, feed (30 s refresh), likes, comments, edit/delete/share, photo/video upload, invitations, live messages and invites (SSE), communities, groups (private groups: only the owner adds members), profile, password change and account deletion.

## Sign-up rule (role from the e-mail)
- `name@horizon-university.tn` → **Student** (automatic)
- `name@horizon-tech.tn` → **Teacher** or **Staff** (the person picks)
- any other domain is refused (the demo domain `horizon.edu` only works when `SEED_DEMO=1`, or via `OPEN_DOMAINS`). The server enforces this, the sign-up form just mirrors it.

## Production
```bash
npm run build && npm run server      # one port serves API + built frontend
# or
docker compose up --build            # data kept in the horizon-data volume
```
Copy `.env.example` and set a secret `AUTH_SECRET`. Do not set `SEED_DEMO=1` in production. API docs: `server/README.md`.

## Project structure
```
src/api.js        — API client (token, errors, SSE)
src/lib/util.js   — roles, time, image/video helpers
src/components/   — Auth, Compose, PostCard, Media, Lightbox, Avatar, Role, Icon, Logo
src/App.jsx       — pages: feed, communities, groups, people, messages, profiles
server/           — Node + SQLite backend (no dependencies)
```
