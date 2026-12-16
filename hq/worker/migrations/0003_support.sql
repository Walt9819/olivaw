-- Olivaw HQ, phase 3: support tickets, and the audit of every support call.
CREATE TABLE IF NOT EXISTS tickets (
  id          TEXT PRIMARY KEY,           -- tk_ + 12 hex
  install_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  status      TEXT NOT NULL,              -- abierto | respondido | necesita_persona | cerrado
  subject     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status, updated_at);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id           TEXT PRIMARY KEY,          -- msg_ + 12 hex
  ticket_id    TEXT NOT NULL,
  at           INTEGER NOT NULL,
  who          TEXT NOT NULL,             -- cliente | hq
  text         TEXT NOT NULL,
  delivered_at INTEGER                    -- hq messages: when the install received it
);
CREATE INDEX IF NOT EXISTS ticket_messages_ticket ON ticket_messages (ticket_id, at);

-- Every request HQ made to an install over the support line: what, when, how it went.
CREATE TABLE IF NOT EXISTS support_calls (
  install_id  TEXT NOT NULL,
  at          INTEGER NOT NULL,
  route       TEXT NOT NULL,
  ok          INTEGER NOT NULL,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS support_calls_install ON support_calls (install_id, at);
