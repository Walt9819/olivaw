# -*- coding: utf-8 -*-
"""The HQ panel against a real (local) HQ: python tools/test_hq_panel.py
With PANEL_SHOTS=<folder> it also saves screenshots (headless Edge/Chrome) of each view."""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ADMIN = "admin-token-for-panel-tests-0123456789"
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


def report(week, msgs, industry, failed_routines=0):
    return {"schema": 1, "period": week, "from": "2026-12-07", "to": "2026-12-13",
            "olivaw": {"version": "1.0.104", "os": "Windows"},
            "totals": {"sessions": msgs // 40, "messages": msgs, "tool_calls": msgs // 2,
                       "tokens_in": msgs * 40000, "tokens_out": msgs * 700, "agents": 3,
                       "active_agents": 2, "active_days": 5},
            "by_channel": {"telegram": {"sessions": 9, "messages": msgs // 2},
                           "cron": {"sessions": 6, "messages": msgs // 4},
                           "whatsapp": {"sessions": 3, "messages": msgs // 4}},
            "by_daypart": {"madrugada": 1, "mañana": 9, "tarde": 7, "noche": 2},
            "routines": {"runs": 14, "ok": 14 - failed_routines, "failed": failed_routines},
            "limits": {"5h": 1} if failed_routines else {}, "trouble": {"errors": 0, "warnings": 12},
            "features": {"github_backup_agents": 1, "phones_paired": 1},
            "agents": [{"ref": "a1b2c3d4", "main": True, "engine": "claude", "sessions": 12,
                        "messages": msgs - 40, "tool_calls": 80, "active_days": 5,
                        "channels": ["telegram", "cron"], "routines": {"runs": 14, "ok": 13, "failed": 1},
                        "errors": 0}],
            "insights": {"industry": industry, "summary": "Usa a su agente para agenda y seguimiento.",
                         "work": [{"category": "agenda", "share": 45}, {"category": "redacción", "share": 35},
                                  {"category": "investigación", "share": 20}],
                         "topics": ["citas", "recordatorios", "facturación"],
                         "skills_used": [{"name": "google-calendar", "uses": 12}, {"category": "documentos", "uses": 4}],
                         "skills_created": [{"category": "agenda", "description": "resume las citas del día"}],
                         "friction": ["respuestas largas"], "opportunities": ["automatizar el resumen del lunes"]}}


def main():
    tmp = tempfile.mkdtemp(prefix="olivaw-panel-")
    hq_port, panel_port = free_port(), free_port()
    base = "http://127.0.0.1:%d" % hq_port
    os.environ.update(OLIVAW_HQ_URL=base, OLIVAW_HQ_ADMIN=ADMIN, OLIVAW_HQ_PANEL_PORT=str(panel_port),
                      OLIVAW_HQ_DATA=os.path.join(tmp, "datos"), HERMES_HOME=os.path.join(tmp, "hermes"))
    srv = subprocess.Popen(["node", os.path.join(ROOT, "tools", "hq_dev_server.mjs"), str(hq_port)],
                           env=dict(os.environ, ADMIN_TOKEN=ADMIN), stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL)
    try:
        srv.stdout.readline()
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        sys.path.insert(0, os.path.join(ROOT, "src"))
        import hq_panel as P
        import hq_store as S
        from wizard import hq as H, hq_support as HS

        def admin(method, path, body=None):
            req = urllib.request.Request(base + path, method=method,
                                         data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Authorization": "Bearer " + ADMIN})
            with urllib.request.urlopen(req) as r:
                return json.loads(r.read())

        print("=== a small HQ ===")
        insts = []
        for n, (name, ind) in enumerate((("Clínica Ruiz", "salud"), ("Despacho Soto <b>&</b>", "legal"))):
            inst = os.path.join(tmp, "i%d" % n)
            os.makedirs(inst)
            io.open(os.path.join(inst, "VERSION"), "w").write("1.0.104\n")
            H.enroll(inst, admin("POST", "/admin/codes", {"customer": name})["code"])
            H.set_consent(inst, reports=True, support_read=(n == 0))
            for w, m in (("2026-W48", 900), ("2026-W49", 1100), ("2026-W50", 1300), ("2026-W51", 1250)):
                H._signed(inst, "/v1/reports", {"period": w, "report": report(w, m + 400 * n, ind, n)})
            insts.append(inst)
        tk = HS.ask(insts[0], "Mi agente no contesta en WhatsApp desde ayer")["ticket"]
        tk2 = HS.ask(insts[1], "¿Cómo conecto mi calendario?")["ticket"]
        admin("POST", "/admin/tickets/reply", {"ticket": tk2, "text": "Lo reviso", "status": "necesita_persona"})
        admin("POST", "/admin/codes", {"customer": "Prospecto Pérez", "note": "referido"})
        check("first sync", S.sync()["ok"])

        print("=== the server ===")
        httpd = P.ThreadingHTTPServer(("127.0.0.1", panel_port), P.Handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        pb = "http://127.0.0.1:%d" % panel_port

        def get(path, key=P.KEY, host=None):
            h = {"X-Panel-Key": key}
            if host:
                h["Host"] = host
            try:
                with urllib.request.urlopen(urllib.request.Request(pb + path, headers=h)) as r:
                    return r.status, r.read()
            except urllib.error.HTTPError as e:
                return e.code, e.read()

        def post(path, body, key=P.KEY):
            req = urllib.request.Request(pb + path, data=json.dumps(body).encode(), method="POST",
                                         headers={"X-Panel-Key": key, "Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=90) as r:
                    return json.loads(r.read())
            except urllib.error.HTTPError as e:
                return {"status": e.code}

        code, html = get("/")
        check("the page is served, carrying this run's key", code == 200 and P.KEY.encode() in html)
        check("and no admin token in it", ADMIN.encode() not in html)
        check("the API refuses a call without the key", get("/api/overview", key="")[0] == 403)
        check("or with a wrong one", get("/api/overview", key="x" * 32)[0] == 403)
        check("a foreign Host (DNS rebinding) is refused", get("/api/overview", host="evil.example:%d" % panel_port)[0] == 403)
        check("even for the page", get("/", host="evil.example")[0] == 403)
        check("a POST without the key does nothing", post("/api/code", {"customer": "x"}, key="").get("status") == 403)

        print("=== reading ===")
        o = json.loads(get("/api/overview")[1])
        k = o["kpi"]
        check("overview: customers, week, messages, tickets", k["customers"] == 2 and k["period"] == "2026-W51"
              and k["messages_last"] == 1250 + 1650 and k["tickets_open"] == 1 and k["tickets_person"] == 1, k)
        check("12 weeks at most, oldest first", [w["period"] for w in o["weekly"]] ==
              ["2026-W48", "2026-W49", "2026-W50", "2026-W51"], o["weekly"])
        kinds = sorted(a["kind"] for a in o["attention"])
        check("attention: the ticket that needs a person, the failed routine, the limit",
              kinds == ["limite", "persona", "rutinas"], o["attention"])
        iid = H.load(insts[0])["install_id"]
        d = json.loads(get("/api/install?id=" + iid)[1])
        check("a customer: reports newest first, parsed", d["ok"] and [r["period"] for r in d["reports"]][0] == "2026-W51"
              and d["reports"][0]["body"]["insights"]["industry"] == "salud", d.get("reports", [{}])[0].get("period"))
        check("with its tickets and their messages", d["tickets"][0]["messages"][0]["text"].startswith("Mi agente"))
        check("an unknown id is a clean error", not json.loads(get("/api/install?id=ins_nope")[1])["ok"])
        t = json.loads(get("/api/tickets?status=necesita_persona")[1])["tickets"]
        check("tickets filter by status", len(t) == 1 and t[0]["id"] == tk2, t)

        print("=== doing ===")
        r = post("/api/reply", {"ticket": tk, "text": "Ya lo reconecté.", "status": "respondido"})
        check("answer a ticket", r.get("ok"), r)
        r = post("/api/recommend", {"install": iid, "title": "Resumen del lunes", "body": "Pídele…"})
        check("send a recommendation", r.get("ok"), r)
        check("a recommendation needs a title", not post("/api/recommend", {"install": iid, "title": "", "body": "x"})["ok"])
        r = post("/api/code", {"customer": "Nuevo Cliente", "days": 7})
        check("make an enrolment code", r.get("ok") and len(r.get("code", "")) == 11, r)
        r = post("/api/support", {"install": iid, "route": "set_setting", "args": {"clave": "x"}})
        check("the panel cannot repair, only look", not r["ok"] and "mirar" in r["error"], r)
        r = post("/api/support", {"install": iid, "route": "estado"})
        check("looking at a customer whose line is down fails cleanly", not r["ok"] and r.get("error"), r)
        time.sleep(1.5)
        S.sync()
        d = json.loads(get("/api/install?id=" + iid)[1])
        check("what you did is in the mirror right after",
              d["tickets"][0]["status"] == "respondido" and d["recommendations"][0]["title"] == "Resumen del lunes")
        check("unknown API paths are 404", get("/api/nope")[0] == 404)

        shots = os.environ.get("PANEL_SHOTS")
        if shots:
            os.makedirs(shots, exist_ok=True)
            browser = next((p for p in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                                        r"C:\Program Files\Google\Chrome\Application\chrome.exe")
                            if os.path.exists(p)), None)
            for name, frag, size in (("resumen", "#/resumen", "1280,1500"), ("cliente", "#/cliente/%s" % iid, "1280,2600"),
                                     ("consultas", "#/consultas", "1280,1100"), ("codigos", "#/codigos", "1280,900"),
                                     ("datos", "#/datos", "1280,1000"), ("movil", "#/resumen", "600,1600")):
                for scheme in ("light", "dark"):
                    out = os.path.join(shots, "%s-%s.png" % (name, scheme))
                    subprocess.run([browser, "--headless=new", "--disable-gpu", "--hide-scrollbars",
                                    "--virtual-time-budget=6000", "--window-size=" + size,
                                    "--force-dark-mode" if scheme == "dark" else "--disable-features=WebContentsForceDark",
                                    "--blink-settings=preferredColorScheme=%d" % (0 if scheme == "dark" else 1),
                                    "--screenshot=" + out, pb + "/" + frag], capture_output=True, timeout=60)
            print("screenshots in", shots)
        httpd.shutdown()
    finally:
        srv.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d passed, %d failed" % (passed, failed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
