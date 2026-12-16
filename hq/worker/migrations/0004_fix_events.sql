-- Olivaw HQ, phase 4: what became of every repair that needed the owner's word, and undos.
CREATE TABLE IF NOT EXISTS fix_events (
  install_id  TEXT NOT NULL,
  at          INTEGER NOT NULL,
  ref         TEXT NOT NULL,              -- the approval id (ap_...) or change id (ch_...)
  route       TEXT NOT NULL,
  decision    TEXT NOT NULL,              -- aprobada | rechazada | deshecha
  ok          INTEGER NOT NULL,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS fix_events_install ON fix_events (install_id, at);
