# -*- coding: utf-8 -*-
"""Olivaw HQ, phase 0, end to end: this side's hq.py against the real worker code, run by
tools/hq_dev_server.mjs on a local port. python tools/test_hq.py"""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
sys.stdout.reconfigure(encoding="utf-8")
os.environ["HERMES_HOME"] = tempfile.mkdtemp(prefix="olivaw-hq-hermes-")
from wizard import hq as H  # noqa: E402

PASSED = FAILED = 0
ADMIN = "admin-token-for-tests-0123456789"


def check(name, ok, info=None):
    global PASSED, FAILED
    if ok:
        PASSED += 1
    else:
        FAILED += 1
        print("FAIL", name, "" if info is None else repr(info)[:400])


def section(t):
    print("\n=== %s ===" % t)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def admin(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Bearer " + ADMIN,
                                          "Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


def hq_install():
    rows = admin("GET", "/admin/installs")["installs"]
    return rows[0] if rows else None


def ledger_text(inst):
    try:
        return io.open(os.path.join(inst, H.LEDGER), encoding="utf-8").read()
    except OSError:
        return ""


def main():
    global BASE
    port = free_port()
    BASE = "http://127.0.0.1:%d" % port
    env = dict(os.environ, ADMIN_TOKEN=ADMIN)
    srv = subprocess.Popen(["node", os.path.join(ROOT, "tools", "hq_dev_server.mjs"), str(port)],
                           env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    tmp = tempfile.mkdtemp(prefix="olivaw-hq-")
    try:
        line = srv.stdout.readline().decode()
        check("the local HQ is up", line.startswith("listening"), line)
        os.environ["OLIVAW_HQ_URL"] = BASE
        inst = os.path.join(tmp, "install")
        os.makedirs(inst)
        io.open(os.path.join(inst, "VERSION"), "w").write("1.0.99\n")
        run(inst)
    finally:
        srv.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d passed, %d failed" % (PASSED, FAILED))
    sys.exit(1 if FAILED else 0)


def run(inst):
    section("nothing at all until the owner types a code")
    st = H.status(inst)
    check("not enrolled", not st["enrolled"])
    check("the daily tick does nothing", H.tick(inst) is None)
    check("consent cannot be set yet", not H.set_consent(inst, reports=True)["ok"])
    check("and nothing has left this computer", ledger_text(inst) == "")
    check("everything starts off", not any(H.default_consent()[k]
                                           for k in ("reports", "support_read", "support_fix")))

    section("enrolment")
    r = H.enroll(inst, "hola")
    check("a malformed code is explained", not r["ok"] and "10 letras" in r["detail"], r)
    r = H.enroll(inst, "AAAAA-BBBBB")
    check("an unknown code is refused, in her words", not r["ok"] and "código" in r["detail"], r)
    code = admin("POST", "/admin/codes", {"customer": "Clínica Ruiz"})["code"]
    r = H.enroll(inst, code.lower())
    check("the code enrols this computer", r.get("ok") and r["enrolled"], r)
    data = H.load(inst)
    sec = H._secret(inst)
    check("the secret is sealed in the keychain", bool(sec) and len(sec) >= 40)
    raw = io.open(os.path.join(inst, H.CONFIG), encoding="utf-8").read()
    check("and never written in hq.json", sec not in raw)
    led = ledger_text(inst)
    check("every byte that left is in the ledger", "/v1/enroll" in led and "/v1/hello" in led)
    check("the ledger holds neither the secret nor the code", sec not in led and
          code.replace("-", "") not in led.upper().replace("-", ""))
    row = hq_install()
    check("HQ knows the install by the code's customer", row["customer"] == "Clínica Ruiz")
    check("HQ got the version", row["version"] == "1.0.99", row)
    check("HQ knows every switch is off", row["consent"] and not row["consent"]["reports"]
          and not row["consent"]["support_fix"], row["consent"])
    check("enrolling twice is refused", not H.enroll(inst, code)["ok"])

    section("the switches, and HQ always knowing them")
    r = H.set_consent(inst, reports=True)
    check("turning on the weekly report", r["ok"] and r["consent"]["reports"], r)
    check("HQ learns it", hq_install()["consent"]["reports"])
    r = H.set_consent(inst, support_fix=True, preapproved=["reconnect_channel", "rm_rf"])
    check("fixing implies seeing", r["consent"]["support_read"] and r["consent"]["support_fix"])
    check("only known fixes can be pre-approved", r["consent"]["preapproved"] == ["reconnect_channel"],
          r["consent"]["preapproved"])
    c = hq_install()["consent"]
    check("HQ has the same list", c["preapproved"] == ["reconnect_channel"] and c["support_fix"], c)
    st, resp = H._signed(inst, "/v1/reports", {"period": "2026-W51", "report": {"mensajes": 3}})
    check("a signed report is accepted while the switch is on", st == 200 and resp.get("ok"), resp)
    H.set_consent(inst, reports=False)
    st, resp = H._signed(inst, "/v1/reports", {"period": "2026-W52", "report": {"mensajes": 3}})
    check("and refused by HQ once it is off", st == 403, (st, resp))

    section("the weekly report, end to end")
    H.set_consent(inst, reports=True)
    monday = time.time()
    import datetime as _dt
    from wizard import hq_report as _R
    period = _R.last_full_week(monday)
    d = H.load(inst)
    d["enrolled_at"] = monday - 30 * 86400
    H.save(inst, d)
    r = H.send_report(inst, period)
    check("the report is sent and accepted", r["ok"], r)
    got = admin("GET", "/admin/reports?install=" + H.load(inst)["install_id"])["reports"]
    mine = [x for x in got if x["period"] == period]
    check("HQ holds it, with the numbers", mine and mine[0]["body"]["schema"] == 1 and
          "totals" in mine[0]["body"], got)
    check("the ledger shows exactly what went", "/v1/reports" in ledger_text(inst))
    check("and the console can say when", H.status(inst)["last_report_period"] == period)
    check("a preview is computed without sending", "totals" in H.preview(inst) and
          ledger_text(inst).count("/v1/reports") == 3)
    H.set_consent(inst, reports=False)

    section("the daily hello")
    now = time.time()
    check("not again so soon", H.tick(inst, now=now + 60) is None)
    r = H.tick(inst, now=now + 25 * 3600)
    check("after a day it says hello", r is not None and r["ok"], r)

    section("recommendations: from HQ to the owner, and back")
    iid = H.load(inst)["install_id"]
    rid = admin("POST", "/admin/recommendations", {"install": iid, "title": "Automatiza tu reporte",
                                                   "body": "Una rutina cada lunes."})["id"]
    r = H.hello(inst)
    check("it arrives with the next hello", r["ok"] and r["new_recommendations"] == 1, r)
    check("and the console has it", H.status(inst)["recommendations"][0]["title"] ==
          "Automatiza tu reporte")
    check("only once", H.hello(inst)["new_recommendations"] == 0)
    r = H.answer(inst, rid, "interesa")
    check("the owner answers", r["ok"] and "Olivaw HQ" in r["detail"], r)
    got = admin("GET", "/admin/recommendations?install=" + iid)["recommendations"]
    check("HQ sees the answer", got[0]["answer"] == "interesa", got)
    check("a made-up answer is refused", not H.answer(inst, rid, "quizas")["ok"])
    lsrc = io.open(os.path.join(ROOT, "src", "launcher.py"), encoding="utf-8").read()
    check("a new one is announced on Telegram", "new_recommendations" in lsrc and
          "Olivaw HQ te dejó" in lsrc)

    section("HQ unreachable: saved here, told later")
    d = H.load(inst)
    d["url"] = "http://127.0.0.1:9"          # nothing listens there
    H.save(inst, d)
    r = H.set_consent(inst, reports=True)
    check("the change is kept here", r["ok"] and r["consent"]["reports"])
    check("and the owner is told HQ will learn it later", "en cuanto haya conexión" in r.get("detail", ""), r)
    check("a failed hello is not retried within the hour", H.tick(inst) is None)
    d = H.load(inst)
    d["url"] = BASE
    d["last_try"] = time.time() - 4000
    H.save(inst, d)
    r = H.tick(inst)
    check("once back, the unsynced change goes out", r is not None and r["ok"], r)
    check("and HQ has it", hq_install()["consent"]["reports"])

    section("a wrong secret")
    H._vault()._seal(inst, H.SECRET_KEY, "x" * 43)
    r = H.hello(inst)
    check("HQ does not recognise it, and says so", not r["ok"] and "reconoció" in r["detail"], r)
    H._vault()._seal(inst, H.SECRET_KEY, sec)

    section("leaving")
    d = H.load(inst)
    d["url"] = "http://127.0.0.1:9"
    H.save(inst, d)
    r = H.leave(inst, erase=True)
    check("HQ unreachable: leaving asks before forgetting", not r["ok"] and r.get("needs_force"), r)
    check("and nothing is forgotten yet", H.enrolled(inst))
    d["url"] = BASE
    H.save(inst, d)
    H.set_consent(inst, reports=True)
    H._signed(inst, "/v1/reports", {"period": "2026-W50", "report": {"a": 1}})
    iid = H.load(inst)["install_id"]
    check("HQ holds reports before leaving",
          len(admin("GET", "/admin/reports?install=" + iid)["reports"]) >= 1)
    r = H.leave(inst, erase=True)
    check("leaving with erase", r["ok"] and r["erased"], r)
    check("HQ deleted what this computer sent",
          admin("GET", "/admin/reports?install=" + iid)["reports"] == [])
    check("the install is revoked at HQ", hq_install()["revoked_at"])
    check("the secret is gone from the keychain", H._secret(inst) is None)
    check("and so is hq.json", not os.path.exists(os.path.join(inst, H.CONFIG)))
    check("the daily tick is silent again", H.tick(inst) is None)

    section("wired where it has to be, and nowhere else")
    from wizard import pairing
    check("unreachable from a phone", not pairing.allowed("hq/status", ["all"]) and
          not pairing.allowed("hq/consent", ["all"]))
    check("but a linked phone may ask for the Telegram support link",
          pairing.allowed("support/telegram", ["ver"]) and not pairing.allowed("support/telegram", [])
          and not pairing.allowed("hq/support/telegram", ["ver", "config", "all"]))
    ssrc = io.open(os.path.join(ROOT, "src", "wizard", "wizard_server.py"), encoding="utf-8").read()
    for route in ("hq/status", "hq/enroll", "hq/consent", "hq/sent", "hq/leave",
                  "hq/report/preview", "hq/recommendation/answer"):
        check("console route %s" % route, 'route == "%s"' % route in ssrc)
    lsrc = io.open(os.path.join(ROOT, "src", "launcher.py"), encoding="utf-8").read()
    check("the supervisor says hello on its own thread", 'name="olivaw-hq"' in lsrc and
          "_maybe_hq()" in lsrc)
    js = io.open(os.path.join(ROOT, "src", "wizard", "web", "app.js"), encoding="utf-8").read()
    check("the console has the section", 'id: "hq"' in js and "function secHq" in js)


if __name__ == "__main__":
    main()
