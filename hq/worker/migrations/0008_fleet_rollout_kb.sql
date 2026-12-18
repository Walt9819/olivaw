-- Olivaw HQ: the fleet's health, staged releases, and support that learns.

-- Which installs get a new version first. '' = everyone else; 'team' = the first ring
-- (the team's own computers). Equipo contacts are always in it.
ALTER TABLE installs ADD COLUMN ring TEXT NOT NULL DEFAULT '';

-- One row: what version each ring should be running.
--   version  the release being rolled out
--   stage    team | 10 | 50 | all  (how far it has gone)
--   stable   the last version that reached everyone - what the rest run meanwhile,
--            and what a rollback goes back to
CREATE TABLE IF NOT EXISTS rollout (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  version     TEXT NOT NULL,
  stage       TEXT NOT NULL,
  stable      TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  note        TEXT
);

-- Every change to the rollout, for "what happened on Tuesday".
CREATE TABLE IF NOT EXISTS rollout_log (
  at       INTEGER NOT NULL,
  action   TEXT NOT NULL,
  version  TEXT,
  stage    TEXT,
  stable   TEXT
);

-- A fleet problem, open until it clears. One open row per (install, kind), so the owner
-- hears about a problem once, not every morning.
CREATE TABLE IF NOT EXISTS alerts (
  install_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,          -- silent | no_report | old_version | failures | limits
  opened_at   INTEGER NOT NULL,
  detail      TEXT,
  cleared_at  INTEGER,
  told_at     INTEGER
);
CREATE INDEX IF NOT EXISTS alerts_open ON alerts (install_id, kind, cleared_at);

-- Support that learns.
ALTER TABLE tickets ADD COLUMN first_answer_at INTEGER;   -- response time
ALTER TABLE tickets ADD COLUMN rating INTEGER;            -- 1 helped, 0 did not
ALTER TABLE tickets ADD COLUMN rated_at INTEGER;
ALTER TABLE tickets ADD COLUMN rating_asked_at INTEGER;
ALTER TABLE tickets ADD COLUMN kb_done INTEGER;           -- distilled into the KB (or skipped)
ALTER TABLE tickets ADD COLUMN draft TEXT;                -- drafts mode: waiting for the owner
ALTER TABLE tickets ADD COLUMN late_told_at INTEGER;      -- "this one is waiting" was said

-- Good answers, written generically (no names, no customer data) by the support agent from
-- tickets a customer said helped. The agent reads them back before answering.
CREATE TABLE IF NOT EXISTS kb (
  id          TEXT PRIMARY KEY,       -- kb_ + 12 hex
  created_at  INTEGER NOT NULL,
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  tags        TEXT,
  source      TEXT,                   -- the ticket it came from
  uses        INTEGER NOT NULL DEFAULT 0,
  retired_at  INTEGER
);

-- Small switches HQ itself keeps (support mode, response-time target).
CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
