# -*- coding: utf-8 -*-
"""Olivaw HQ, on your computer: a SQLite mirror of the HQ database, kept in step.

HQ's own database is Cloudflare D1 (SQLite at Cloudflare's edge). This module keeps an
exact, queryable copy of it on THIS computer, so that:

  * the panel (tools/hq_panel.py) reads locally - fast, and still readable when you are
    offline or Cloudflare is having a bad day;
  * you hold your own copy of your customers' history (a backup that is not Cloudflare's);
  * you can answer any question with plain SQL - DB Browser for SQLite, Excel's ODBC, or
    `python -c "import sqlite3; ..."` all open it.

Where:   Documents\\Olivaw HQ\\datos\\olivaw_hq.sqlite   (OLIVAW_HQ_DATA overrides the folder)
Schema:  documented in hq/DATOS.md, created below (SCHEMA), versioned in _meta.

How a sync works: for each table HQ exports the rows changed since the last cursor, in
(change time, rowid) order, a page at a time (/admin/export). They are upserted by primary
key inside one transaction per page, then the cursor advances. Each sync re-reads the last
two minutes as well (rows changed in the same second as the cursor are not missed; upserts
make re-reading harmless). When a customer leaves with "erase", HQ exports an `erasures`
row and the mirror deletes that install's rows too. `sync(full=True)` rebuilds from zero.

Never in the mirror: install secrets, Telegram chat ids (HQ does not export them).

  python tools/hq_store.py sync [--full]
  python tools/hq_store.py status
"""
import json
import os
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import hq_admin as A  # noqa: E402

SCHEMA_VERSION = 3
OVERLAP_S = 120

# table -> (columns in export order, primary key). Tables without a natural key in HQ
# (append-only logs) are keyed by HQ's rowid, kept as `rid`.
TABLES = {
    "installs": (["id", "customer", "created_at", "last_seen", "version", "os", "consent",
                  "revoked_at", "kind", "ring"], ["id"]),
    "codes": (["code", "customer", "note", "created_at", "expires_at", "used_at", "install_id"],
              ["code"]),
    "reports": (["install_id", "period", "received_at", "body"], ["install_id", "period"]),
    "recommendations": (["id", "install_id", "created_at", "title", "body", "delivered_at",
                         "answer", "comment", "answered_at"], ["id"]),
    "tickets": (["id", "install_id", "created_at", "updated_at", "status", "subject", "channel",
                 "first_answer_at", "rating", "rated_at"], ["id"]),
    # The fleet's alerts (worker.js: fleetCheck) and what support learned (kb).
    "alerts": (["rid", "install_id", "kind", "opened_at", "detail", "cleared_at", "told_at"],
               ["rid"]),
    "kb": (["id", "created_at", "question", "answer", "tags", "source", "uses", "retired_at"],
           ["id"]),
    "ticket_messages": (["id", "ticket_id", "at", "who", "text", "delivered_at"], ["id"]),
    "support_calls": (["rid", "install_id", "at", "route", "ok", "error"], ["rid"]),
    "fix_events": (["rid", "install_id", "at", "ref", "route", "decision", "ok", "detail"], ["rid"]),
    "erasures": (["rid", "install_id", "at"], ["rid"]),
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS installs (
  id TEXT PRIMARY KEY, customer TEXT NOT NULL, created_at INTEGER NOT NULL,
  last_seen INTEGER, version TEXT, os TEXT,
  consent TEXT,                -- JSON: {"reports","support_read","support_fix","preapproved":[]}
  revoked_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'cliente',    -- 'cliente', or 'equipo' (Olivaw team, via Telegram)
  ring TEXT NOT NULL DEFAULT '');          -- 'team': gets a new version first
CREATE TABLE IF NOT EXISTS codes (
  code TEXT PRIMARY KEY, customer TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER, install_id TEXT);
CREATE TABLE IF NOT EXISTS reports (
  install_id TEXT NOT NULL, period TEXT NOT NULL,   -- ISO week, "2026-W51"
  received_at INTEGER NOT NULL,
  body TEXT NOT NULL,          -- JSON: the weekly report, see hq/DATOS.md
  PRIMARY KEY (install_id, period));
CREATE TABLE IF NOT EXISTS recommendations (
  id TEXT PRIMARY KEY, install_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL, delivered_at INTEGER,
  answer TEXT, comment TEXT, answered_at INTEGER);
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY, install_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, status TEXT NOT NULL, subject TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'consola',
  first_answer_at INTEGER,     -- response time
  rating INTEGER, rated_at INTEGER);   -- «¿Te ayudó?»: 1 yes, 0 no
CREATE TABLE IF NOT EXISTS alerts (
  rid INTEGER PRIMARY KEY, install_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- silent | no_report | old_version | failures | limits
  opened_at INTEGER NOT NULL, detail TEXT, cleared_at INTEGER, told_at INTEGER);
CREATE TABLE IF NOT EXISTS kb (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, question TEXT NOT NULL,
  answer TEXT NOT NULL, tags TEXT, source TEXT, uses INTEGER NOT NULL DEFAULT 0,
  retired_at INTEGER);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, at INTEGER NOT NULL,
  who TEXT NOT NULL, text TEXT NOT NULL, delivered_at INTEGER);
CREATE TABLE IF NOT EXISTS support_calls (
  rid INTEGER PRIMARY KEY, install_id TEXT NOT NULL, at INTEGER NOT NULL,
  route TEXT NOT NULL, ok INTEGER NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS fix_events (
  rid INTEGER PRIMARY KEY, install_id TEXT NOT NULL, at INTEGER NOT NULL, ref TEXT NOT NULL,
  route TEXT NOT NULL, decision TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS erasures (
  rid INTEGER PRIMARY KEY, install_id TEXT NOT NULL, at INTEGER NOT NULL);

CREATE INDEX IF NOT EXISTS reports_period ON reports (period);
CREATE INDEX IF NOT EXISTS recommendations_install ON recommendations (install_id);
CREATE INDEX IF NOT EXISTS tickets_install ON tickets (install_id, updated_at);
CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status, updated_at);
CREATE INDEX IF NOT EXISTS ticket_messages_ticket ON ticket_messages (ticket_id, at);
CREATE INDEX IF NOT EXISTS support_calls_install ON support_calls (install_id, at);
CREATE INDEX IF NOT EXISTS fix_events_install ON fix_events (install_id, at);

CREATE TABLE IF NOT EXISTS _sync (
  tbl TEXT PRIMARY KEY, since INTEGER NOT NULL, rid INTEGER NOT NULL, synced_at INTEGER);
CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT);

-- One row per report with its numbers pulled out of the JSON: what you chart and filter on.
DROP VIEW IF EXISTS v_reports;
CREATE VIEW v_reports AS
SELECT r.install_id, i.customer, r.period, r.received_at,
  json_extract(r.body, '$.from') AS week_from, json_extract(r.body, '$.to') AS week_to,
  json_extract(r.body, '$.olivaw.version') AS version,
  json_extract(r.body, '$.totals.sessions') AS sessions,
  json_extract(r.body, '$.totals.messages') AS messages,
  json_extract(r.body, '$.totals.tool_calls') AS tool_calls,
  json_extract(r.body, '$.totals.tokens_in') AS tokens_in,
  json_extract(r.body, '$.totals.tokens_out') AS tokens_out,
  json_extract(r.body, '$.totals.agents') AS agents,
  json_extract(r.body, '$.totals.active_agents') AS active_agents,
  json_extract(r.body, '$.totals.active_days') AS active_days,
  json_extract(r.body, '$.routines.runs') AS routine_runs,
  json_extract(r.body, '$.routines.failed') AS routine_failed,
  COALESCE(json_extract(r.body, '$.limits."5h"'), 0) AS limit_hits_5h,
  json_extract(r.body, '$.trouble.errors') AS errors,
  json_extract(r.body, '$.insights.industry') AS industry,
  json_extract(r.body, '$.insights.summary') AS summary
FROM reports r LEFT JOIN installs i ON i.id = r.install_id;

-- One row per install, with what you need at a glance.
DROP VIEW IF EXISTS v_installs;
CREATE VIEW v_installs AS
SELECT i.id, i.customer, i.kind, i.created_at, i.last_seen, i.version, i.os, i.revoked_at,
  (i.revoked_at IS NULL) AS active,
  COALESCE(json_extract(i.consent, '$.reports'), 0) AS consent_reports,
  COALESCE(json_extract(i.consent, '$.support_read'), 0) AS consent_support_read,
  COALESCE(json_extract(i.consent, '$.support_fix'), 0) AS consent_support_fix,
  (SELECT MAX(period) FROM reports r WHERE r.install_id = i.id) AS last_period,
  (SELECT COUNT(*) FROM reports r WHERE r.install_id = i.id) AS report_count,
  (SELECT COUNT(*) FROM tickets t WHERE t.install_id = i.id AND t.status = 'abierto') AS tickets_open,
  (SELECT COUNT(*) FROM tickets t WHERE t.install_id = i.id AND t.status = 'necesita_persona') AS tickets_person,
  (SELECT COUNT(*) FROM recommendations c WHERE c.install_id = i.id AND c.answer IS NULL) AS recs_unanswered
FROM installs i;

-- All customers together, per week.
DROP VIEW IF EXISTS v_weekly;
CREATE VIEW v_weekly AS
SELECT period, COUNT(*) AS customers, SUM(messages) AS messages, SUM(sessions) AS sessions,
  SUM(tool_calls) AS tool_calls, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out,
  SUM(routine_runs) AS routine_runs, SUM(routine_failed) AS routine_failed,
  SUM(limit_hits_5h) AS limit_hits_5h
FROM v_reports GROUP BY period;
"""


def data_dir():
    d = os.environ.get("OLIVAW_HQ_DATA") or os.path.join(
        os.path.expanduser("~"), "Documents", "Olivaw HQ", "datos")
    os.makedirs(d, exist_ok=True)
    return d


def db_path():
    return os.path.join(data_dir(), "olivaw_hq.sqlite")


def connect(path=None):
    # Autocommit: every transaction below is explicit (BEGIN ... COMMIT), one per page.
    c = sqlite3.connect(path or db_path(), timeout=30, check_same_thread=False,
                        isolation_level=None)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    c.execute("PRAGMA foreign_keys=OFF")
    # An older mirror lacks some columns: add them, and forget that table's cursor so the
    # next sync reads it again from the start and fills them in.
    for tbl, extra in (("installs", (("kind", "TEXT NOT NULL DEFAULT 'cliente'"),
                                     ("ring", "TEXT NOT NULL DEFAULT ''"))),
                       ("tickets", (("first_answer_at", "INTEGER"), ("rating", "INTEGER"),
                                    ("rated_at", "INTEGER")))):
        cols = [r[1] for r in c.execute("PRAGMA table_info(%s)" % tbl)]
        missing = [(n, t) for n, t in extra if cols and n not in cols]
        for n, t in missing:
            c.execute("ALTER TABLE %s ADD COLUMN %s %s" % (tbl, n, t))
        if missing:
            try:
                c.execute("DELETE FROM _sync WHERE tbl = ?", (tbl,))
            except sqlite3.OperationalError:
                pass
    c.executescript(SCHEMA)
    c.execute("INSERT OR REPLACE INTO _meta (key, value) VALUES ('schema_version', ?)",
              (str(SCHEMA_VERSION),))
    c.commit()
    return c


# ── talking to HQ (never exits, never prompts) ────────────────────────────────

class HQError(Exception):
    pass


_token = None


def token():
    """The admin token from env or the sealed vault; never asked for (this runs hidden)."""
    global _token
    if _token:
        return _token
    tok = os.environ.get("OLIVAW_HQ_ADMIN")
    if not tok:
        try:
            sys.path.insert(0, os.path.join(A.INSTALL, "src"))
            from wizard import vault  # noqa: PLC0415
            tok = vault._unseal(A.INSTALL, "hq:admin")
        except Exception:  # noqa: BLE001
            tok = None
    if not tok:
        raise HQError("No encuentro el token de administrador de HQ en esta computadora.")
    _token = tok
    return tok


def hq(method, path, body=None, timeout=30):
    req = urllib.request.Request(
        A.URL + path, method=method,
        data=json.dumps(body).encode("utf-8") if body is not None else None,
        headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json",
                 "User-Agent": "Olivaw-HQ-admin"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return json.loads(raw)
        except ValueError:
            raise HQError("HQ respondió %s" % e.code) from None
    except (urllib.error.URLError, OSError) as e:
        raise HQError("No pude hablar con HQ: %s" % getattr(e, "reason", e)) from None


# ── sync ──────────────────────────────────────────────────────────────────────

_lock = threading.Lock()


def _upsert(c, table, rows):
    cols, _pk = TABLES[table]
    sql = "INSERT OR REPLACE INTO %s (%s) VALUES (%s)" % (table, ", ".join(cols),
                                                          ", ".join("?" * len(cols)))
    vals = []
    for r in rows:
        r = dict(r)
        r["rid"] = r.get("_rid")
        vals.append([r.get(k) for k in cols])
    c.executemany(sql, vals)


def _erase(c, install_id):
    c.execute("DELETE FROM ticket_messages WHERE ticket_id IN "
              "(SELECT id FROM tickets WHERE install_id = ?)", (install_id,))
    for t in ("reports", "recommendations", "tickets", "support_calls", "fix_events"):
        c.execute("DELETE FROM %s WHERE install_id = ?" % t, (install_id,))


def sync(full=False, fetch=None, path=None):
    """Bring the mirror up to date. Returns {"ok", "changed": {table: n}, "seconds"}."""
    fetch = fetch or (lambda p: hq("GET", p))
    t0 = time.time()
    changed = {}
    with _lock:
        c = connect(path)
        try:
            if full:
                c.execute("BEGIN")
                for t in TABLES:
                    c.execute("DELETE FROM %s" % t)
                c.execute("DELETE FROM _sync")
                c.execute("COMMIT")
            for t in TABLES:
                row = c.execute("SELECT since, rid FROM _sync WHERE tbl = ?", (t,)).fetchone()
                since, rid = (max(0, row["since"] - OVERLAP_S), 0) if row else (0, 0)
                n = 0
                for _page in range(10000):
                    out = fetch("/admin/export?table=%s&since=%d&rid=%d" % (t, since, rid))
                    if not out or not out.get("ok"):
                        raise HQError("HQ no entregó %s: %s" % (t, (out or {}).get("error")))
                    rows = out.get("rows") or []
                    c.execute("BEGIN")
                    _upsert(c, t, rows)
                    if t == "erasures":
                        for r in rows:
                            _erase(c, r["install_id"])
                    nxt = out.get("next") or {}
                    since, rid = int(nxt.get("since", since)), int(nxt.get("rid", rid))
                    c.execute("INSERT OR REPLACE INTO _sync (tbl, since, rid, synced_at) "
                              "VALUES (?, ?, ?, ?)", (t, since, rid, int(time.time())))
                    c.execute("COMMIT")
                    n += len(rows)
                    if not out.get("more"):
                        break
                changed[t] = n
            _meta(c, "last_sync", str(int(time.time())))
            _meta(c, "last_error", "")
            return {"ok": True, "changed": changed, "seconds": round(time.time() - t0, 2)}
        except Exception as e:  # noqa: BLE001
            if c.in_transaction:
                c.execute("ROLLBACK")
            _meta(c, "last_error", str(e)[:300])
            return {"ok": False, "error": str(e)[:300], "changed": changed}
        finally:
            c.close()


def _meta(c, k, v):
    c.execute("INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)", (k, v))
    c.commit()


def status(path=None):
    c = connect(path)
    try:
        meta = {r["key"]: r["value"] for r in c.execute("SELECT key, value FROM _meta")}
        counts = {t: c.execute("SELECT COUNT(*) FROM %s" % t).fetchone()[0] for t in TABLES}
        return {"path": path or db_path(), "schema_version": int(meta.get("schema_version") or 0),
                "last_sync": int(meta.get("last_sync") or 0) or None,
                "last_error": meta.get("last_error") or "", "counts": counts,
                "bytes": os.path.getsize(path or db_path())}
    finally:
        c.close()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "sync":
        print(json.dumps(sync(full="--full" in sys.argv), ensure_ascii=False, indent=1))
    print(json.dumps(status(), ensure_ascii=False, indent=1))
