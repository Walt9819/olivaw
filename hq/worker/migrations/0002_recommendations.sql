-- Olivaw HQ, phase 2: recommendations, from HQ to one install, and the customer's answer.
CREATE TABLE IF NOT EXISTS recommendations (
  id           TEXT PRIMARY KEY,          -- rec_ + 16 hex
  install_id   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  delivered_at INTEGER,                   -- when the install picked it up (in a hello)
  answer       TEXT,                      -- interesa | no | hecha
  comment      TEXT,
  answered_at  INTEGER
);
CREATE INDEX IF NOT EXISTS recommendations_install ON recommendations (install_id, delivered_at);
