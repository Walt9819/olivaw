# -*- coding: utf-8 -*-
"""Olivaw HQ - the panel. A local web page to see and run HQ: customers, weekly reports,
tickets, recommendations, support, enrolment codes.

  python tools/hq_panel.py            # starts it (if not running) and opens the browser
  python tools/hq_panel.py --no-open  # starts it without opening the browser

It runs ONLY on this computer (http://127.0.0.1:8770) and reads the local mirror of HQ
(tools/hq_store.py, a SQLite file in Documents\\Olivaw HQ\\datos), which it keeps in step
every 2 minutes and after anything you do. Actions (answer a ticket, send a
recommendation, make a code, ask a customer's Olivaw over the support line) go to HQ
with the admin token sealed on this computer; the browser never sees that token.

Safety: it listens on 127.0.0.1 only; every /api call needs the per-run key the page was
served with, and a Host header of 127.0.0.1/localhost (so another web page, or a DNS
rebinding trick, cannot drive it). Over the support line it can only READ (the same six
read-only requests as hq_admin.py support); repairs stay with the customer's approval.
"""
import argparse
import json
import os
import secrets
import socket
import sqlite3
import sys
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import hq_store as S  # noqa: E402

PORT = int(os.environ.get("OLIVAW_HQ_PANEL_PORT") or 8770)
PAGE = os.path.join(os.path.dirname(HERE), "hq", "panel", "index.html")
SYNC_EVERY_S = 120
READ_ROUTES = ["estado", "diagnostico", "registros", "ajustes", "canal", "limites", "grupos"]
# The changes the panel may ASK for. Asking is all it does: the customer's Olivaw still runs
# its own rules - done at once only if the owner pre-approved it, otherwise a request she
# approves or refuses in her console.
PANEL_FIXES = ["grupos_telegram"]
TICKET_STATES = ["abierto", "respondido", "necesita_persona", "cerrado"]
KEY = secrets.token_urlsafe(24)


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


# ── reading the mirror ────────────────────────────────────────────────────────

def db():
    c = sqlite3.connect(S.db_path(), timeout=30)
    c.row_factory = sqlite3.Row
    return c


def rows(c, sql, args=()):
    return [dict(r) for r in c.execute(sql, args)]


def loads(s, default=None):
    try:
        return json.loads(s) if s else default
    except ValueError:
        return default


def overview():
    c = db()
    try:
        last = c.execute("SELECT MAX(period) FROM reports").fetchone()[0]
        prev = c.execute("SELECT MAX(period) FROM reports WHERE period < ?", (last or "",)).fetchone()[0]
        installs = rows(c, "SELECT * FROM v_installs ORDER BY active DESC, customer COLLATE NOCASE")
        rep = {(r["install_id"], r["period"]): r for r in rows(
            c, "SELECT install_id, period, messages, sessions, active_days, routine_failed, "
               "limit_hits_5h, errors, industry FROM v_reports WHERE period IN (?, ?)",
            (last or "", prev or ""))}
        for i in installs:
            cur = rep.get((i["id"], last)) or {}
            before = rep.get((i["id"], prev)) or {}
            i["messages_last"] = cur.get("messages")
            i["messages_prev"] = before.get("messages")
            i["industry"] = cur.get("industry") or before.get("industry")
        weekly = list(reversed(rows(c, "SELECT * FROM v_weekly ORDER BY period DESC LIMIT 12")))
        active = [i for i in installs if i["active"]]
        now = time.time()
        attention = []
        for t in rows(c, "SELECT t.id, t.subject, t.updated_at, t.channel, i.customer, t.install_id "
                         "FROM tickets t LEFT JOIN installs i ON i.id = t.install_id "
                         "WHERE t.status = 'necesita_persona' ORDER BY t.updated_at"):
            attention.append({"kind": "persona", "level": "critical", "install": t["install_id"],
                              "ticket": t["id"], "customer": t["customer"],
                              "text": "Consulta que necesita persona: «%s»" % t["subject"],
                              "at": t["updated_at"]})
        for i in active:
            if i["last_seen"] and now - i["last_seen"] > 3 * 86400:
                attention.append({"kind": "silencio", "level": "serious", "install": i["id"],
                                  "customer": i["customer"], "at": i["last_seen"],
                                  "text": "Su Olivaw no se conecta desde hace %d días"
                                          % ((now - i["last_seen"]) // 86400)})
            cur = rep.get((i["id"], last)) or {}
            if cur.get("routine_failed"):
                attention.append({"kind": "rutinas", "level": "warning", "install": i["id"],
                                  "customer": i["customer"], "at": None,
                                  "text": "%s rutinas fallaron en %s" % (cur["routine_failed"], last)})
            if cur.get("limit_hits_5h"):
                attention.append({"kind": "limite", "level": "warning", "install": i["id"],
                                  "customer": i["customer"], "at": None,
                                  "text": "Llegó %s veces al límite de 5 horas en %s"
                                          % (cur["limit_hits_5h"], last)})
        # The fleet's alerts HQ keeps (worker.js: fleetCheck) - the two the panel cannot
        # see by itself: a weekly report that did not arrive, a version left behind.
        names = {i["id"]: i["customer"] for i in installs}
        for a in rows(c, "SELECT install_id, kind, opened_at, detail FROM alerts "
                         "WHERE cleared_at IS NULL AND kind IN ('no_report', 'old_version')"):
            attention.append({"kind": a["kind"], "level": "warning", "install": a["install_id"],
                              "customer": names.get(a["install_id"]), "at": a["opened_at"],
                              "text": ("Sin informe: " if a["kind"] == "no_report"
                                       else "Versión vieja: ") + (a["detail"] or "")})
        # Support: first-answer time and «¿Te ayudó?», last 30 days.
        since = now - 30 * 86400
        waits = sorted((r["first_answer_at"] - r["created_at"]) / 60.0 for r in rows(
            c, "SELECT created_at, first_answer_at FROM tickets WHERE created_at > ? AND "
               "first_answer_at IS NOT NULL", (since,)))
        rated = rows(c, "SELECT rating FROM tickets WHERE created_at > ? AND rating IS NOT NULL",
                     (since,))
        kpi = {
            "support_median_min": round(waits[len(waits) // 2], 1) if waits else None,
            "support_helped_pct": (round(100.0 * sum(r["rating"] for r in rated) / len(rated))
                                   if rated else None),
            "support_rated": len(rated),
            "kb": c.execute("SELECT COUNT(*) FROM kb WHERE retired_at IS NULL").fetchone()[0],
            "customers": len(active),
            "revoked": len(installs) - len(active),
            "period": last, "prev_period": prev,
            "reports_last": sum(1 for i in active if i["last_period"] == last) if last else 0,
            "reporting": sum(1 for i in active if i["consent_reports"]),
            "messages_last": sum(i["messages_last"] or 0 for i in installs),
            "messages_prev": sum(i["messages_prev"] or 0 for i in installs),
            "tickets_open": sum(i["tickets_open"] for i in installs),
            "tickets_person": sum(i["tickets_person"] for i in installs),
            "recs_unanswered": sum(i["recs_unanswered"] for i in installs),
        }
        return {"ok": True, "kpi": kpi, "weekly": weekly, "installs": installs,
                "attention": attention}
    finally:
        c.close()


def tickets_with_messages(c, where, args):
    ts = rows(c, "SELECT t.*, i.customer FROM tickets t LEFT JOIN installs i ON i.id = t.install_id "
                 + where + " ORDER BY t.updated_at DESC LIMIT 300", args)
    for t in ts:
        t["messages"] = rows(c, "SELECT id, at, who, text, delivered_at FROM ticket_messages "
                                "WHERE ticket_id = ? ORDER BY at", (t["id"],))
    return ts


def install(iid):
    c = db()
    try:
        i = c.execute("SELECT * FROM v_installs WHERE id = ?", (iid,)).fetchone()
        if not i:
            return {"ok": False, "error": "No existe esa instalación en la copia local."}
        i = dict(i)
        i["consent"] = loads(c.execute("SELECT consent FROM installs WHERE id = ?", (iid,))
                             .fetchone()[0], {}) or {}
        reps = rows(c, "SELECT period, received_at, body FROM reports WHERE install_id = ? "
                       "ORDER BY period DESC LIMIT 52", (iid,))
        for r in reps:
            r["body"] = loads(r["body"], {})
        return {"ok": True, "install": i, "reports": reps,
                "recommendations": rows(c, "SELECT * FROM recommendations WHERE install_id = ? "
                                           "ORDER BY created_at DESC", (iid,)),
                "tickets": tickets_with_messages(c, "WHERE t.install_id = ?", (iid,)),
                "fix_events": rows(c, "SELECT * FROM fix_events WHERE install_id = ? "
                                      "ORDER BY at DESC LIMIT 100", (iid,)),
                "support_calls": rows(c, "SELECT * FROM support_calls WHERE install_id = ? "
                                         "ORDER BY at DESC LIMIT 100", (iid,)),
                "codes": rows(c, "SELECT * FROM codes WHERE install_id = ?", (iid,))}
    finally:
        c.close()


def tickets(status):
    c = db()
    try:
        if status in TICKET_STATES:
            return {"ok": True, "tickets": tickets_with_messages(c, "WHERE t.status = ?", (status,))}
        return {"ok": True, "tickets": tickets_with_messages(c, "", ())}
    finally:
        c.close()


def codes():
    c = db()
    try:
        return {"ok": True, "codes": rows(c, "SELECT * FROM codes ORDER BY created_at DESC LIMIT 300")}
    finally:
        c.close()


# ── doing things (live, at HQ) ────────────────────────────────────────────────

def after(out):
    """Anything that changed HQ is pulled into the mirror right away."""
    if out.get("ok"):
        threading.Thread(target=S.sync, daemon=True).start()
    return out


def act(path, body):
    try:
        if path == "/api/reply":
            st = body.get("status") if body.get("status") in TICKET_STATES else "respondido"
            return after(S.hq("POST", "/admin/tickets/reply", {
                "ticket": str(body.get("ticket") or ""), "text": str(body.get("text") or "")[:4000],
                "status": st}))
        if path == "/api/recommend":
            if not (body.get("title") or "").strip() or not (body.get("body") or "").strip():
                return {"ok": False, "error": "Falta el título o el texto."}
            return after(S.hq("POST", "/admin/recommendations", {
                "install": str(body.get("install") or ""), "title": str(body["title"])[:200],
                "body": str(body["body"])[:4000]}))
        if path == "/api/code":
            if not (body.get("customer") or "").strip():
                return {"ok": False, "error": "Escribe el nombre del cliente."}
            return after(S.hq("POST", "/admin/codes", {
                "customer": str(body["customer"]).strip()[:120], "note": str(body.get("note") or "")[:300],
                "days": int(body.get("days") or 14)}))
        if path == "/api/tglink":
            return S.hq("POST", "/admin/telegram/link", {"install": str(body.get("install") or "")})
        if path == "/api/support":
            route = body.get("route")
            if route not in READ_ROUTES and route not in PANEL_FIXES:
                return {"ok": False, "error": "Desde el panel sólo se puede mirar, no reparar."}
            args = {k: str(v)[:60] for k, v in (body.get("args") or {}).items()
                    if k in ("agente", "lineas", "valor") and v}
            return after(S.hq("POST", "/admin/support/call", {
                "install": str(body.get("install") or ""), "route": route, "args": args}, timeout=70))
        if path == "/api/live":
            iid = str(body.get("install") or "")
            return S.hq("GET", "/admin/support/status?install=" + urllib.parse.quote(iid))
        if path == "/api/telegram":
            return S.hq("GET", "/admin/telegram/status")
        if path == "/api/sync":
            return S.sync(full=bool(body.get("full")))
    except S.HQError as e:
        return {"ok": False, "error": str(e)}
    return {"ok": False, "error": "not_found"}


# ── the server ────────────────────────────────────────────────────────────────

class Handler(BaseHTTPRequestHandler):
    server_version = "OlivawHQPanel"

    def log_message(self, fmt, *a):  # quiet; errors are logged by us
        pass

    def _host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        raw = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if ctype.startswith("text/html"):
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; script-src 'self' 'unsafe-inline'; "
                             "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                             "connect-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(raw)

    def _authed(self):
        return self._host_ok() and secrets.compare_digest(self.headers.get("X-Panel-Key") or "", KEY)

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, {"ok": False, "error": "forbidden"})
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path in ("/", "/index.html"):
            html = open(PAGE, encoding="utf-8").read().replace("__PANEL_KEY__", KEY)
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
        if u.path == "/favicon.ico":
            return self._send(204, b"", "image/x-icon")
        if not self._authed():
            return self._send(403, {"ok": False, "error": "forbidden"})
        try:
            if u.path == "/api/overview":
                return self._send(200, dict(overview(), store=S.status()))
            if u.path == "/api/install":
                return self._send(200, install((q.get("id") or [""])[0]))
            if u.path == "/api/tickets":
                return self._send(200, tickets((q.get("status") or [""])[0]))
            if u.path == "/api/codes":
                return self._send(200, codes())
            if u.path == "/api/store":
                return self._send(200, dict(S.status(), ok=True, sync_every_s=SYNC_EVERY_S))
        except Exception as e:  # noqa: BLE001
            log("error", u.path, e)
            return self._send(500, {"ok": False, "error": str(e)[:200]})
        return self._send(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        if not self._authed():
            return self._send(403, {"ok": False, "error": "forbidden"})
        n = int(self.headers.get("Content-Length") or 0)
        if n > 64 * 1024:
            return self._send(413, {"ok": False, "error": "too_big"})
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self._send(400, {"ok": False, "error": "bad_json"})
        try:
            return self._send(200, act(urllib.parse.urlparse(self.path).path, body))
        except Exception as e:  # noqa: BLE001
            log("error", self.path, e)
            return self._send(500, {"ok": False, "error": str(e)[:200]})


def syncer():
    while True:
        r = S.sync()
        if not r.get("ok"):
            log("sync failed:", r.get("error"))
        time.sleep(SYNC_EVERY_S)


def already_running():
    s = socket.socket()
    s.settimeout(1)
    try:
        return s.connect_ex(("127.0.0.1", PORT)) == 0
    finally:
        s.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-open", action="store_true")
    a = ap.parse_args()
    if already_running():
        if not a.no_open:
            webbrowser.open("http://127.0.0.1:%d/" % PORT)
        print("El panel ya está abierto en http://127.0.0.1:%d/" % PORT)
        return
    try:
        S.token()
    except S.HQError as e:
        log(str(e))
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    srv.daemon_threads = True
    threading.Thread(target=syncer, daemon=True).start()
    log("Panel de Olivaw HQ en http://127.0.0.1:%d/  (datos: %s)" % (PORT, S.db_path()))
    if not a.no_open:
        threading.Timer(1.0, lambda: webbrowser.open("http://127.0.0.1:%d/" % PORT)).start()
    srv.serve_forever()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
