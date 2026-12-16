-- Olivaw HQ, phase 0.

-- One-time enrolment codes. `customer` is the label YOU write when you onboard someone;
-- it is the only place that ties an install to a person, and it never leaves HQ.
CREATE TABLE IF NOT EXISTS codes (
  code        TEXT PRIMARY KEY,           -- 10 chars, stored without the dash
  customer    TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER,
  install_id  TEXT
);

CREATE TABLE IF NOT EXISTS installs (
  id          TEXT PRIMARY KEY,           -- ins_ + 20 hex, made here at enrolment
  customer    TEXT NOT NULL,
  secret      TEXT NOT NULL,              -- HMAC key shared with that one install
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER,
  version     TEXT,
  os          TEXT,
  consent     TEXT,                       -- JSON: what the customer has turned on
  revoked_at  INTEGER
);

-- One row per install per ISO week. Re-sending a week replaces it.
CREATE TABLE IF NOT EXISTS reports (
  install_id  TEXT NOT NULL,
  period      TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  body        TEXT NOT NULL,
  PRIMARY KEY (install_id, period)
);
