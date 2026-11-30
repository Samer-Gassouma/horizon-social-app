'use strict';
// Media uploads (sent by the frontend as data: URLs inside JSON).
// Every file is: type-checked by magic bytes, size-checked, images re-encoded with sharp
// (drops EXIF/GPS and anything hidden after the image), moderated, then stored under a random name.
const crypto = require('node:crypto');
const sharp = require('sharp');
const { bad, HttpError } = require('./errors');
const { storage } = require('./storage');
const moderation = require('./moderation');

const MB = 1024 * 1024;
const hdr = (b, i, s) => b.toString('latin1', i, i + s.length) === s;
// Only formats we can verify. SVG / HTML are never accepted (XSS).
const TYPES = {
  'image/jpeg': { ext: 'jpg', kind: 'image', max: 5 * MB, ok: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', kind: 'image', max: 5 * MB, ok: (b) => hdr(b, 0, '\x89PNG\r\n\x1a\n') },
  'image/gif': { ext: 'gif', kind: 'image', max: 5 * MB, ok: (b) => hdr(b, 0, 'GIF87a') || hdr(b, 0, 'GIF89a') },
  'image/webp': { ext: 'webp', kind: 'image', max: 5 * MB, ok: (b) => hdr(b, 0, 'RIFF') && hdr(b, 8, 'WEBP') },
  'video/mp4': { ext: 'mp4', kind: 'video', max: 20 * MB, ok: (b) => hdr(b, 4, 'ftyp') },
  'video/webm': { ext: 'webm', kind: 'video', max: 20 * MB, ok: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
};
const CONTENT_TYPES = Object.fromEntries(Object.entries(TYPES).map(([mime, t]) => [t.ext, mime]));

/** Re-encode an image: auto-rotate, then write without metadata (EXIF, GPS, ICC comments...). */
async function clean(buf, mime) {
  const img = sharp(buf, { animated: mime === 'image/gif', limitInputPixels: 40e6, failOn: 'error' }).rotate();
  try {
    if (mime === 'image/jpeg') return await img.jpeg({ quality: 88, mozjpeg: true }).toBuffer();
    if (mime === 'image/png') return await img.png({ compressionLevel: 9 }).toBuffer();
    if (mime === 'image/webp') return await img.webp({ quality: 85 }).toBuffer();
    return await img.gif().toBuffer();
  } catch {
    throw bad('This image could not be read.');
  }
}

/** Decode, verify, clean, moderate and store a data: URL. Returns its public URL. kind: 'image' | 'video'. */
async function saveDataUrl(dataUrl, kind, userId) {
  if (typeof dataUrl !== 'string') throw bad('Invalid media.');
  const m = /^data:([a-z0-9]+\/[a-z0-9.+-]+);base64,/.exec(dataUrl.slice(0, 80));
  if (!m) throw bad('Invalid media data.');
  const mime = m[1];
  const spec = TYPES[mime];
  if (!spec || spec.kind !== kind) throw bad('This file type is not supported.');
  // check the size before decoding (base64 is 4/3 of the binary size)
  if ((dataUrl.length - m[0].length) * 0.75 > spec.max + 4) throw new HttpError(413, `File too large (max ${spec.max / MB} MB for ${kind}s).`);
  let buf = Buffer.from(dataUrl.slice(m[0].length), 'base64');
  if (!buf.length) throw bad('The file is empty.');
  if (buf.length > spec.max) throw new HttpError(413, `File too large (max ${spec.max / MB} MB for ${kind}s).`);
  if (!spec.ok(buf)) throw bad('The file content does not match its type.');
  if (kind === 'image') {
    buf = await clean(buf, mime);
    const verdict = await moderation.checkImage(buf, { kind, mime, userId });
    if (!verdict.ok) throw new HttpError(422, 'This image was rejected by our content rules.');
  }
  // Videos are only type/size checked. TODO: transcode (ffmpeg) to strip metadata and moderate frames.
  const name = `${crypto.randomBytes(16).toString('hex')}.${spec.ext}`;
  return storage.put(name, buf, mime);
}

/** Delete a stored upload (ignores anything that is not one of ours). */
async function removeUpload(url) { if (url) await storage.remove(url); }

module.exports = { saveDataUrl, removeUpload, CONTENT_TYPES, TYPES };
