-- Olivaw HQ: what the local mirror (tools/hq_store.py) needs to stay exact, cheaply.

-- When a customer leaves with "erase", their rows are deleted here; this tells every mirror
-- to delete them too. Only the install id and the time: nothing about the customer.
CREATE TABLE IF NOT EXISTS erasures (
  install_id  TEXT NOT NULL,
  at          INTEGER NOT NULL
);

-- The export reads each table in change order.
CREATE INDEX IF NOT EXISTS reports_received ON reports (received_at);
CREATE INDEX IF NOT EXISTS tickets_install ON tickets (install_id, updated_at);
CREATE INDEX IF NOT EXISTS tickets_updated ON tickets (updated_at);
CREATE INDEX IF NOT EXISTS support_calls_at ON support_calls (at);
CREATE INDEX IF NOT EXISTS fix_events_at ON fix_events (at);
