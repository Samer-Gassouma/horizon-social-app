'use strict';
// Image moderation hook, called for every avatar and post image before it is stored.
// A provider gets (buffer, { kind, mime, userId }) and returns { ok: true } or { ok: false, reason }.
//
//   MODERATION_PROVIDER=none   (default) accepts everything.
//       TODO: turn on a real provider before opening sign-ups to everyone.
//   MODERATION_PROVIDER=nsfwjs  classifies with nsfwjs (npm i nsfwjs @tensorflow/tfjs-node),
//       rejects images where Porn + Hentai >= 0.7 (MODERATION_THRESHOLD).
//
// A cloud API (e.g. AWS Rekognition, Google SafeSearch, Sightengine) fits the same interface.
const cfg = require('../config');
const log = require('./logger');

const none = async () => ({ ok: true });

function nsfwjsProvider() {
  let model;
  const threshold = Number(process.env.MODERATION_THRESHOLD || 0.7);
  return async (buf) => {
    // Loaded lazily so the default install stays small; fails loudly if the packages are missing.
    const tf = require('@tensorflow/tfjs-node');
    const nsfw = require('nsfwjs');
    model = model || (await nsfw.load());
    const img = tf.node.decodeImage(buf, 3);
    try {
      const preds = await model.classify(img);
      const score = preds.filter((p) => p.className === 'Porn' || p.className === 'Hentai').reduce((s, p) => s + p.probability, 0);
      return score >= threshold ? { ok: false, reason: 'nsfw' } : { ok: true };
    } finally { img.dispose(); }
  };
}

let provider = cfg.MODERATION_PROVIDER === 'nsfwjs' ? nsfwjsProvider() : none;

async function checkImage(buf, ctx) {
  const r = await provider(buf, ctx);
  if (!r.ok) log.warn({ userId: ctx.userId, kind: ctx.kind, reason: r.reason }, 'image rejected by moderation');
  return r;
}
/** Tests (or a custom integration) can plug their own provider. */
const setProvider = (fn) => { provider = fn || none; };

module.exports = { checkImage, setProvider };
