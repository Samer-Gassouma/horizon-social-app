-- Uploaded files kept in PostgreSQL (STORAGE=db), for hosts without a persistent disk.
CREATE TABLE IF NOT EXISTS files (
  name        TEXT PRIMARY KEY,
  mime        TEXT NOT NULL,
  data        BYTEA NOT NULL,
  created_at  BIGINT NOT NULL
);
