'use strict';
// zod validation for every body, query and URL parameter.
//   router.post('/x', validate({ body: S, query: Q, params: P }), handler)  ->  req.v.body / req.v.query / req.v.params
const { z } = require('zod');
const { bad, notFound } = require('./errors');

function validate(schemas) {
  return (req, _res, next) => {
    req.v = req.v || {};
    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;
      const input = req[part] === undefined ? {} : req[part];
      const r = schema.safeParse(input);
      if (!r.success) {
        // bad ids in the URL are "not found", like before
        if (part === 'params') return next(notFound());
        return next(bad(r.error.issues[0].message));
      }
      req.v[part] = r.data;
    }
    next();
  };
}

/* ---------- reusable field builders (friendly messages) ---------- */
const text = (name, { max = 1000, min = 0, required = false } = {}) => {
  let s = z.string({ error: (iss) => (iss.input === undefined || iss.input === null ? `${name} is required.` : `${name} must be text.`) })
    .trim()
    .max(max, `${name} is too long (max ${max} characters).`);
  if (required) s = s.min(Math.max(min, 1), min > 1 ? `${name} must be at least ${min} characters.` : `${name} is required.`);
  return required ? s : z.preprocess((v) => (v === null ? undefined : v), s.optional()).transform((v) => v || '');
};
const email = () => z.string({ error: 'Email is required.' }).trim().toLowerCase().max(200, 'Email is too long.')
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.');
const password = (name = 'Password') => z.string({ error: `${name} must be at least 8 characters.` })
  .min(8, `${name} must be at least 8 characters.`).max(200, `${name} is too long.`);
const anyPassword = (msg = 'Enter your password.') => z.string({ error: msg }).min(1, msg).max(200, msg);
const id = () => z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const textId = () => z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const role = () => z.enum(['student', 'staff', 'teacher'], { error: 'Role must be student, staff or teacher.' });
const limit = (d, max) => z.coerce.number().int().min(1).max(max).catch(d).default(d);
const media = () => z.object({
  type: z.enum(['image', 'video'], { error: 'Media type must be image or video.' }),
  src: z.string({ error: 'Invalid media.' }).max(40 * 1024 * 1024, 'File too large.'),
  poster: z.string().max(8 * 1024 * 1024).nullish(),
  ratio: z.string().regex(/^\d{1,2}\/\d{1,2}$/).catch('4/5').optional(),
}, { error: 'Invalid media.' }).nullish();

const P = {
  id: z.object({ id: id() }),
  userId: z.object({ userId: id() }),
  spaceId: z.object({ id: textId() }),
};

module.exports = { z, validate, text, email, password, anyPassword, id, textId, role, limit, media, P };
