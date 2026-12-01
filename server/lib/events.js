'use strict';
// Server-Sent Events across several API instances.
// emit() publishes on Redis; every instance receives it and writes to the streams it holds locally,
// so the sender and the receiver may be connected to different replicas.
const crypto = require('node:crypto');
const redis = require('./redis');
const log = require('./logger');

const CHANNEL = redis.P + 'events';
const clients = new Map(); // userId -> Set<res> (this instance only)
let subscribed = null;

function start() {
  if (!subscribed) {
    subscribed = redis.sub.subscribe(CHANNEL).catch((err) => { subscribed = null; throw err; });
    redis.sub.on('message', (ch, raw) => {
      if (ch !== CHANNEL) return;
      try { const { u, e, d } = JSON.parse(raw); deliver(u, e, d); } catch (err) { log.warn({ err: err.message }, 'bad event frame'); }
    });
  }
  return subscribed;
}

// EventSource cannot send an Authorization header: the client first gets a 30 s one-time ticket.
async function issueTicket(userId) {
  const t = crypto.randomBytes(24).toString('hex');
  await redis.kv.set('ticket:' + t, String(userId), 30);
  return t;
}
async function redeemTicket(t) {
  if (!/^[a-f0-9]{48}$/.test(String(t))) return null;
  const v = await redis.kv.take('ticket:' + t);
  return v ? Number(v) : null;
}

function attach(userId, req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx: do not buffer this response
  });
  res.write('retry: 3000\n\n');
  let set = clients.get(userId);
  if (!set) clients.set(userId, (set = new Set()));
  set.add(res);
  while (set.size > 5) { const old = set.values().next().value; set.delete(old); old.end(); }
  req.on('close', () => { set.delete(res); if (!set.size) clients.delete(userId); });
}

function deliver(userId, event, data) {
  const set = clients.get(userId);
  if (!set) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(frame);
}

/** Send an event to every open stream of userId, on any instance. */
function emit(userId, event, data) {
  redis.cmd.publish(CHANNEL, JSON.stringify({ u: userId, e: event, d: data }))
    .catch((err) => log.warn({ err: err.message }, 'event publish failed'));
}

const beat = setInterval(() => { for (const set of clients.values()) for (const res of set) res.write(': ping\n\n'); }, 25000);
beat.unref();

function closeAll() {
  for (const set of clients.values()) for (const res of set) res.end();
  clients.clear();
}
const count = () => [...clients.values()].reduce((n, s) => n + s.size, 0);

module.exports = { start, issueTicket, redeemTicket, attach, emit, closeAll, count };
