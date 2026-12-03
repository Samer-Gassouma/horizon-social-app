'use strict';
// Entry point: migrate, (optionally) seed, listen, shut down gracefully.
const http = require('node:http');
const cfg = require('./config');
const log = require('./lib/logger');
const { createApp, state } = require('./app');
const { migrate } = require('./db/migrate');
const db = require('./db/pool');
const redis = require('./lib/redis');
const events = require('./lib/events');

async function main() {
  await migrate();
  if (cfg.SEED_DEMO) {
    const { seedDemo, DEMO_PASSWORD } = require('./seed');
    if (await seedDemo()) log.info(`demo data created: demo@horizon.edu / ${DEMO_PASSWORD}`);
  }
  await events.start();
  const server = http.createServer(createApp());
  server.keepAliveTimeout = 65000; // longer than nginx's upstream keepalive
  server.listen(cfg.PORT, cfg.HOST, () => log.info(`Horizon API listening on http://${cfg.HOST}:${server.address().port}`));

  // Graceful shutdown: fail /readyz, stop accepting, close SSE streams, drain, close pools.
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    state.shuttingDown = true;
    log.info({ signal }, 'shutting down');
    events.closeAll();
    server.close(async () => {
      await Promise.allSettled([db.close(), redis.close()]);
      log.info('bye');
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => { log.warn('forced exit'); process.exit(1); }, 10000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => { log.error({ err: e }, 'startup failed'); process.exit(1); });
