-- Olivaw HQ: the support bot on Telegram (@olivaw_support_bot).
-- Where a ticket came from: the console, or the bot. Replies go back the same way.
ALTER TABLE tickets ADD COLUMN channel TEXT NOT NULL DEFAULT 'consola';

-- A Telegram chat that a customer linked to their install, from a one-time link their
-- console (or you) made. Only the chat id is kept: no name, no username, no phone.
CREATE TABLE IF NOT EXISTS tg_links (
  chat_id     TEXT PRIMARY KEY,
  install_id  TEXT NOT NULL,
  linked_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tg_links_install ON tg_links (install_id);

CREATE TABLE IF NOT EXISTS tg_link_codes (
  code        TEXT PRIMARY KEY,
  install_id  TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- Messages the bot sent YOU, so that replying to one reaches the right person:
-- a ticket (an escalation) or a chat that is not linked to any install (a prospect).
CREATE TABLE IF NOT EXISTS tg_relay (
  msg_id      INTEGER PRIMARY KEY,
  chat_id     TEXT,
  ticket_id   TEXT,
  at          INTEGER NOT NULL
);
