# syntax=docker/dockerfile:1
# Multi-stage build:
#   deps  -> production node_modules
#   build -> the Vite frontend (dist/)
#   api   -> small runtime image for the Node API (non-root)
#   web   -> nginx with the built frontend + reverse proxy config

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-alpine AS api
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001 UPLOAD_DIR=/data/uploads SERVE_STATIC=0
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
RUN rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx \
    && mkdir -p /data/uploads \
    && chown -R node:node /data
USER node
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3001/readyz || exit 1
CMD ["node", "server/index.js"]

FROM nginx:1.30.9-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
