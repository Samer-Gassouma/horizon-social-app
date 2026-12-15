'use strict';
// Storage adapter for uploaded files.
//   S3_BUCKET set -> S3 / Cloudflare R2 (S3_ENDPOINT, S3_PUBLIC_URL, keys)
//   STORAGE=db    -> PostgreSQL table "files" (free hosts with no persistent disk), served at /uploads/<name>
//   otherwise     -> local disk in UPLOAD_DIR (outside the app folder), served at /uploads/<name>
// Names are random (32 hex) + a fixed extension: the user's file name is never used.
const fs = require('node:fs');
const path = require('node:path');
const cfg = require('../config');

const NAME_RE = /^[a-f0-9]{32}\.(jpg|png|gif|webp|mp4|webm)$/;

const local = {
  kind: 'local',
  init() { fs.mkdirSync(cfg.UPLOAD_DIR, { recursive: true }); },
  async put(name, buf) {
    await fs.promises.writeFile(path.join(cfg.UPLOAD_DIR, name), buf, { flag: 'wx', mode: 0o644 });
    return `/uploads/${name}`;
  },
  async remove(url) {
    const m = /^\/uploads\/([^/]+)$/.exec(String(url));
    if (m && NAME_RE.test(m[1])) await fs.promises.unlink(path.join(cfg.UPLOAD_DIR, m[1])).catch(() => {});
  },
};

function s3Adapter() {
  const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const s = cfg.S3;
  const client = new S3Client({
    region: s.region,
    endpoint: s.endpoint || undefined,
    credentials: s.accessKeyId ? { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey } : undefined,
  });
  return {
    kind: 's3',
    init() { if (!s.publicUrl) throw new Error('S3_PUBLIC_URL is required with S3_BUCKET'); },
    async put(name, buf, contentType) {
      await client.send(new PutObjectCommand({
        Bucket: s.bucket, Key: `uploads/${name}`, Body: buf, ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable', ContentDisposition: 'inline',
      }));
      return `${s.publicUrl}/uploads/${name}`;
    },
    async remove(url) {
      const prefix = `${s.publicUrl}/uploads/`;
      const name = String(url).startsWith(prefix) ? String(url).slice(prefix.length) : '';
      if (NAME_RE.test(name)) await client.send(new DeleteObjectCommand({ Bucket: s.bucket, Key: `uploads/${name}` })).catch(() => {});
    },
  };
}

const db = {
  kind: 'db',
  init() {},
  async put(name, buf, contentType) {
    const { q } = require('../db/pool');
    await q.run('INSERT INTO files (name, mime, data, created_at) VALUES ($1,$2,$3,$4)', [name, contentType, buf, Date.now()]);
    return `/uploads/${name}`;
  },
  async remove(url) {
    const m = /^\/uploads\/([^/]+)$/.exec(String(url));
    if (m && NAME_RE.test(m[1])) await require('../db/pool').q.run('DELETE FROM files WHERE name = $1', [m[1]]).catch(() => {});
  },
  async get(name) {
    return require('../db/pool').q.get('SELECT mime, data FROM files WHERE name = $1', [name]);
  },
};

const storage = cfg.STORAGE === 'db' ? db : cfg.STORAGE === 's3' || cfg.S3.bucket ? s3Adapter() : local;
storage.init();
module.exports = { storage, NAME_RE };
