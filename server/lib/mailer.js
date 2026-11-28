'use strict';
// Pluggable mailer.
//   RESEND_API_KEY set  -> sends through Resend (https://resend.com)
//   otherwise           -> logs the e-mail (with its link) to the console: perfect for local dev
const cfg = require('../config');
const log = require('./logger');

const outbox = []; // last e-mails of the console driver (dev + tests)

async function send({ to, subject, text, html }) {
  if (cfg.RESEND_API_KEY) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: cfg.MAIL_FROM, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`Resend error ${r.status}`);
    return;
  }
  outbox.push({ to, subject, text, at: Date.now() });
  if (outbox.length > 50) outbox.shift();
  log.info({ to, subject }, `[mail:console] ${text}`);
}

function verificationEmail(user, link) {
  return {
    to: user.email,
    subject: 'Confirm your Horizon e-mail',
    text: `Hi ${user.name},\n\nConfirm your school e-mail to unlock Horizon: ${link}\n\nThe link works for 24 hours. If you did not sign up, ignore this e-mail.`,
    html: `<p>Hi ${escapeHtml(user.name)},</p><p>Confirm your school e-mail to unlock Horizon:</p><p><a href="${link}">Confirm my e-mail</a></p><p>The link works for 24 hours. If you did not sign up, ignore this e-mail.</p>`,
  };
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

module.exports = { send, verificationEmail, outbox };
