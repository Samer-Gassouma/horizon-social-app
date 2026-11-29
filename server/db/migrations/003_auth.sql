-- 003: e-mail verification and rotating refresh tokens.

CREATE TABLE email_verifications (
  token_hash TEXT PRIMARY KEY,      -- sha256 of the token sent by e-mail; the token itself is never stored
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX email_verifications_user_idx ON email_verifications (user_id);

CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id UUID NOT NULL,          -- one sign-in = one family; reuse of an old token revokes the family
  token_hash TEXT NOT NULL,         -- sha256 of the secret part
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  used_at BIGINT,                   -- set when rotated
  revoked_at BIGINT,
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);
