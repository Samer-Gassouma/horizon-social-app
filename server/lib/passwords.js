'use strict';
// scrypt password hashing (Node built-in, no native add-on).
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function verifyPassword(pw, stored) {
  const [alg, s, k] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !k) return false;
  const key = await scrypt(String(pw), Buffer.from(s, 'base64'), 64);
  const exp = Buffer.from(k, 'base64');
  return exp.length === key.length && crypto.timingSafeEqual(exp, key);
}
// "unknown email" costs the same time as "wrong password" (no account enumeration by timing).
let dummy;
async function burn(pw) { dummy = dummy || (await hashPassword('dummy-password')); await verifyPassword(pw, dummy); }

module.exports = { hashPassword, verifyPassword, burn };
