# -*- coding: utf-8 -*-
"""The local HQ mirror against a real (local) HQ: python tools/test_hq_store.py"""
import io
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ADMIN = "admin-token-for-store-tests-0123456789"
passed = failed = 0


def check(name, ok, info=None):
    global passed, failed
    if ok:
        passed += 1
        print("  ok  ", name)
    else:
        failed += 1
        print("  FAIL", name, "" if info is None else json.dumps(info, ensure_ascii=False, default=str)[:600])


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def main():
    tmp = tempfile.mkdtemp(prefix="olivaw-store-")
    port = free_port()
    base = "http://127.0.0.1:%d" % port
    os.environ.update(OLIVAW_HQ_URL=base, OLIVAW_HQ_ADMIN=ADMIN,
                      OLIVAW_HQ_DATA=os.path.join(tmp, "datos"),
                      HERMES_HOME=os.path.join(tmp, "hermes"))
    srv = subprocess.Popen(["node", os.path.join(ROOT, "tools", "hq_dev_server.mjs"), str(port)],
                           env=dict(os.environ, ADMIN_TOKEN=ADMIN), stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL)
    try:
        srv.stdout.readline()
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        sys.path.insert(0, os.path.join(ROOT, "src"))
        import hq_store as S
        from wizard import hq as H

        def admin(method, path, body=None):
            req = urllib.request.Request(base + path, method=method,
                                         data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Authorization": "Bearer " + ADMIN})
            with urllib.request.urlopen(req) as r:
                return json.loads(r.read())

        print("=== an empty HQ ===")
        r = S.sync()
        check("the first sync of an empty HQ works", r["ok"], r)
        st = S.status()
        check("the mirror is a SQLite file in the data folder",
              st["path"].endswith("olivaw_hq.sqlite") and os.path.exists(st["path"]), st)
        check("with its schema version", st["schema_version"] == S.SCHEMA_VERSION)

        print("=== customers, reports, tickets ===")
        insts = []
        for name in ("Clínica Ruiz", "Despacho Soto"):
            inst = os.path.join(tmp, name.split()[1])
            os.makedirs(inst)
            io.open(os.path.join(inst, "VERSION"), "w").write("1.0.104\n")
            check("enrolled " + name, H.enroll(inst, admin("POST", "/admin/codes", {"customer": name})["code"])["ok"])
            H.set_consent(inst, reports=True)
            insts.append(inst)
        for i, inst in enumerate(insts):
            for w, msgs in (("2026-W50", 100 + i), ("2026-W51", 200 + i)):
                st_, out = H._signed(inst, "/v1/reports", {"period": w, "report": {
                    "totals": {"messages": msgs, "sessions": 10, "tokens_in": 5}, "limits": {"5h": 1},
                    "insights": {"industry": "salud" if i == 0 else "legal", "summary": "s"}}})
                check("report %s sent" % w, st_ == 200, out)
        from wizard import hq_support as HS
        tk = HS.ask(insts[0], "Mi bot no contesta")["ticket"]
        admin("POST", "/admin/recommendations", {"install": H.load(insts[1])["install_id"],
                                                 "title": "Prueba", "body": "Texto"})
        r = S.sync()
        check("sync brings everything", r["ok"] and r["changed"]["reports"] == 4 and
              r["changed"]["installs"] == 2 and r["changed"]["tickets"] == 1, r)
        c = sqlite3.connect(S.db_path())
        c.row_factory = sqlite3.Row
        rows = c.execute("SELECT customer, period, messages, limit_hits_5h, industry FROM v_reports "
                         "ORDER BY customer, period").fetchall()
        check("v_reports pulls the numbers out of the JSON",
              [tuple(x) for x in rows][0] == ("Clínica Ruiz", "2026-W50", 100, 1, "salud"),
              [tuple(x) for x in rows])
        wk = {x["period"]: x["messages"] for x in c.execute("SELECT * FROM v_weekly")}
        check("v_weekly adds customers up", wk == {"2026-W50": 201, "2026-W51": 401}, wk)
        vi = {x["customer"]: dict(x) for x in c.execute("SELECT * FROM v_installs")}
        check("v_installs: last week, open tickets, unanswered recommendations",
              vi["Clínica Ruiz"]["last_period"] == "2026-W51" and vi["Clínica Ruiz"]["tickets_open"] == 1
              and vi["Despacho Soto"]["recs_unanswered"] == 1 and vi["Clínica Ruiz"]["consent_reports"] == 1, vi)
        check("no secrets in the mirror",
              not any(H._secret(i) in open(S.db_path(), "rb").read().decode("latin-1") for i in insts))

        print("=== incremental ===")
        r = S.sync()
        small = sum(r["changed"].values())
        check("a sync with nothing new re-reads only the overlap window", r["ok"] and small <= 12, r)
        admin("POST", "/admin/tickets/reply", {"ticket": tk, "text": "Ya está", "status": "respondido"})
        r = S.sync()
        t = c.execute("SELECT status FROM tickets WHERE id = ?", (tk,)).fetchone()
        n = c.execute("SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = ?", (tk,)).fetchone()[0]
        check("a reply shows up: ticket status and the new message", t["status"] == "respondido" and n == 2, (dict(t), n))

        print("=== paging ===")
        pages = []
        real = lambda p: S.hq("GET", p)

        def small_pages(p):
            pages.append(p)
            return real(p + "&limit=1")
        r = S.sync(full=True, fetch=small_pages)
        st = S.status()
        check("a full rebuild a row at a time gives the same mirror",
              r["ok"] and st["counts"]["reports"] == 4 and st["counts"]["ticket_messages"] == 2
              and len(pages) > 10, (r, st["counts"], len(pages)))

        print("=== erase ===")
        gone = H.load(insts[0])["install_id"]
        check("the customer leaves with erase", H.leave(insts[0], erase=True)["erased"])
        r = S.sync()
        left = {t_: c.execute("SELECT COUNT(*) FROM %s WHERE install_id = ?" % t_, (gone,)).fetchone()[0]
                for t_ in ("reports", "tickets", "recommendations")}
        check("their rows leave the mirror too", r["ok"] and left == {"reports": 0, "tickets": 0,
                                                                         "recommendations": 0}, (r, left))
        check("and their messages", c.execute("SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = ?",
                                               (tk,)).fetchone()[0] == 0)
        check("the other customer is untouched",
              c.execute("SELECT COUNT(*) FROM reports").fetchone()[0] == 2)
        check("the install stays, marked revoked",
              c.execute("SELECT revoked_at FROM installs WHERE id = ?", (gone,)).fetchone()[0] > 0)

        print("=== HQ down ===")
        os.environ["OLIVAW_HQ_URL"] = "http://127.0.0.1:%d" % free_port()
        S.A.URL = os.environ["OLIVAW_HQ_URL"]
        r = S.sync()
        check("a sync with HQ unreachable fails softly, saying why", not r["ok"] and "HQ" in r["error"], r)
        check("the mirror keeps what it had", S.status()["counts"]["reports"] == 2)
        check("and records the error for the panel", S.status()["last_error"])
        c.close()
    finally:
        srv.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d passed, %d failed" % (passed, failed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
