# -*- coding: utf-8 -*-
"""Olivaw HQ support, this side: what a request must be before it runs, what it may read,
and tickets end to end against the local HQ. python tools/test_hq_support.py"""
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
os.environ["HERMES_HOME"] = tempfile.mkdtemp(prefix="olivaw-hqsup-hermes-")
from wizard import hq as H, hq_support as S  # noqa: E402

PASSED = FAILED = 0
ADMIN = "admin-token-for-tests-0123456789"
SECRET = "s" * 43


def check(name, ok, info=None):
    global PASSED, FAILED
    if ok:
        PASSED += 1
    else:
        FAILED += 1
        print("FAIL", name, "" if info is None else repr(info)[:500])


def frame(route, args=None, ts=None, secret=SECRET, rid=None):
    """A request exactly as HQ's worker builds it."""
    rid = rid or "call_%016x" % int(time.time() * 1e6)
    args_json = json.dumps(args or {})
    ts = int(ts or time.time())
    return {"type": "call", "id": rid, "route": route, "args_json": args_json, "ts": ts,
            "sig": H.sign(secret, "CALL", route, ts, (rid + "\n" + args_json).encode("utf-8"))}


def main():
    tmp = tempfile.mkdtemp(prefix="olivaw-hqsup-")
    try:
        unit(tmp)
        fixes(tmp)
        e2e(tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d passed, %d failed" % (PASSED, FAILED))
    sys.exit(1 if FAILED else 0)


def unit(tmp):
    print("=== before anything runs ===")
    inst = os.path.join(tmp, "unit")
    os.makedirs(inst)
    io.open(os.path.join(inst, "VERSION"), "w").write("1.0.102\n")
    H.save(inst, {"install_id": "ins_" + "d" * 20, "url": "http://127.0.0.1:9",
                  "consent": dict(H.default_consent(), support_read=True)})
    H._vault()._seal(inst, H.SECRET_KEY, SECRET)
    ran = []
    S.READ["prueba"] = lambda i, a: ran.append(a) or {
        "ok": "sí", "token": "TELEGRAM_BOT_TOKEN=123456:ABCdefGhIJKlmnoPQRstuVWXyz0123456789"}
    S.LABELS["prueba"] = "Prueba"

    r = S.handle_call(inst, frame("prueba", {"x": 1}))
    check("a request signed with this install's secret runs", r["ok"] and ran == [{"x": 1}], r)
    check("and what it returns is redacted", "123456:ABC" not in json.dumps(r), r)
    r = S.handle_call(inst, frame("prueba", secret="otro-secreto" * 4))
    check("a request signed with another secret does not", not r["ok"] and r["error"] == "bad_signature")
    f = frame("prueba")
    f["args_json"] = '{"x": 2}'
    check("nor one whose arguments were changed", S.handle_call(inst, f)["error"] == "bad_signature")
    f = frame("prueba")
    f["route"] = "diagnostico"
    check("nor one whose route was changed", S.handle_call(inst, f)["error"] == "bad_signature")
    check("nor an old one", S.handle_call(inst, frame("prueba", ts=time.time() - 600))["error"] == "stale")
    f = frame("prueba", rid="call_replay")
    S.handle_call(inst, f)
    check("nor the same one twice", S.handle_call(inst, f)["error"] == "replayed")
    check("a route not in the list does not exist", S.handle_call(inst, frame("borrar_todo"))["error"]
          == "not_allowed")
    d = H.load(inst)
    d["consent"]["support_read"] = False
    H.save(inst, d)
    n = len(ran)
    r = S.handle_call(inst, frame("prueba"))
    check("with the switch off HERE, nothing runs, whatever HQ thinks", r["error"] == "no_consent"
          and len(ran) == n)
    d["consent"]["support_read"] = True
    H.save(inst, d)
    S.READ["lenta"] = lambda i, a: time.sleep(3) or {}
    old = S.ROUTE_TIMEOUT_S
    S.ROUTE_TIMEOUT_S = 1
    r = S.handle_call(inst, frame("lenta"))
    S.ROUTE_TIMEOUT_S = old
    check("a route that hangs is cut off and answered", not r["ok"] and "demasiado" in r["error"], r)
    S.READ.pop("lenta")
    S.READ.pop("prueba")

    print("=== every request is written down ===")
    hist = S.history(inst)
    check("the log has every request, newest first", len(hist) >= 8 and hist[0]["route"] == "lenta", hist[:2])
    check("with a label the owner understands", any(h.get("label") == "Prueba" for h in hist))
    check("refusals too, with the reason", any(h["error"] == "bad_signature" for h in hist))

    print("=== the read routes ===")
    check("the read list is exactly what support may see", set(S.READ) ==
          {"estado", "diagnostico", "registros", "ajustes", "canal", "limites", "grupos"},
          set(S.READ))
    r = S.handle_call(inst, frame("estado"))
    check("estado answers", r["ok"] and r["data"]["version"] == "1.0.102", r)
    r = S.handle_call(inst, frame("ajustes"))
    check("ajustes answers, consent included", r["ok"] and r["data"]["hq"]["support_read"], r)
    r = S.handle_call(inst, frame("registros", {"lineas": 5}))
    check("registros answers, by structure", r["ok"] and "gateway" in r["data"], r)
    src = io.open(os.path.join(ROOT, "src", "wizard", "hq_support.py"), encoding="utf-8").read()
    check("gateway logs only through the console's structure whitelist", "log_digest" in src)
    code = src.split('"""', 2)[2].split("# ── one request")[0]      # the routes, docstring off
    for bad in ("state.db", "messages", "vault", "_unseal(", "workspace"):
        check("route code never touches %s" % bad, bad not in code)

    print("=== tickets, stored and deduplicated ===")
    n = S.take_messages(inst, [{"id": "msg_1", "ticket_id": "tk_1", "text": "Hola", "subject": "x"},
                               {"id": "msg_1", "ticket_id": "tk_1", "text": "Hola", "subject": "x"}])
    check("a message from HQ is kept once", n == 1 and len(S.tickets(inst)[0]["messages"]) == 1)
    check("and again from the hello: still once", S.take_messages(inst, [{"id": "msg_1", "ticket_id": "tk_1",
                                                                         "text": "Hola"}]) == 0)


def fixes(tmp):
    print("=== repairs: only with the second switch ===")
    inst = os.path.join(tmp, "fix")
    os.makedirs(inst)
    io.open(os.path.join(inst, "VERSION"), "w").write("1.0.103\n")
    H.save(inst, {"install_id": "ins_" + "e" * 20, "url": "http://127.0.0.1:9",
                  "consent": dict(H.default_consent(), support_read=True, support_fix=False,
                                  preapproved=["reconnect_channel", "set_setting"])})
    H._vault()._seal(inst, H.SECRET_KEY, SECRET)
    ran, told = [], []
    real = dict(S.FIX)
    for k in ("reconnect_channel", "restart_brain", "restart_agent", "apply_update", "repair_plugin"):
        S.FIX[k] = (lambda name: lambda i, a: ran.append((name, a)) or
                    {"done": True, "detail": "%s hecho" % name})(k)
    note = told.append
    try:
        r = S.handle_call(inst, frame("reconnect_channel", {"agente": "default"}), notify=note)
        check("no repair with 'puede arreglar' off", r["error"] == "no_consent_fix" and not ran, r)
        d = H.load(inst)
        d["consent"]["support_fix"] = True
        H.save(inst, d)

        print("=== pre-approved: at once, and the owner is told ===")
        r = S.handle_call(inst, frame("reconnect_channel", {"agente": "default"}), notify=note)
        check("a pre-approved repair runs", r["ok"] and ran == [("reconnect_channel", {"agente": "default"})], r)
        check("and the owner hears about it on Telegram", told and "pre-aprobado" in told[-1], told)

        print("=== anything else: the owner decides ===")
        r = S.handle_call(inst, frame("restart_brain", {"agente": "default"}), notify=note)
        check("a repair not pre-approved does not run", r["error"] == "needs_approval" and len(ran) == 1, r)
        aid = r["data"]["approval"]
        check("it waits in the console", S.approvals(inst, pending_only=True)[0]["id"] == aid)
        check("and the owner is asked on Telegram", "permiso" in told[-1], told[-1])
        r = S.decide(inst, aid, True)
        check("approved, it runs", r["ok"] and ran[-1][0] == "restart_brain", r)
        check("once", not S.decide(inst, aid, True)["ok"] and len(ran) == 2)
        r = S.handle_call(inst, frame("apply_update"), notify=note)
        r2 = S.decide(inst, r["data"]["approval"], False)
        check("refused, it never runs", r2["ok"] and len(ran) == 2, r2)
        r = S.handle_call(inst, frame("repair_plugin"), notify=note)
        d = H.load(inst)
        for a in d["approvals"]:
            if a["id"] == r["data"]["approval"]:
                a["at"] -= S.APPROVAL_TTL_S + 60
        H.save(inst, d)
        check("a request older than a day has expired", not S.decide(inst, r["data"]["approval"], True)["ok"]
              and len(ran) == 2)
        hist = S.history(inst, 10)
        check("the log says which waited for the owner", any(h["error"] == "esperando tu permiso" for h in hist))

        print("=== settings: always asked, always undoable ===")
        from wizard import olivaw_plugin as OP
        before = OP.group_seconds(None)
        r = S.handle_call(inst, frame("set_setting", {"agente": "default", "clave": "agrupar_mensajes_s",
                                                       "valor": "25"}), notify=note)
        check("a settings change asks, even if listed as pre-approved", r["error"] == "needs_approval", r)
        r = S.decide(inst, r["data"]["approval"], True)
        check("approved, the setting changes", r["ok"] and OP.group_seconds(None) == 25, (r, OP.group_seconds(None)))
        ch = S.changes(inst)[0]
        check("the change keeps the old value", ch["old"] == before and ch["new"] == 25, ch)
        r = S.undo(inst, ch["id"])
        check("and it can be undone from the console", r["ok"] and OP.group_seconds(None) == before, r)
        check("once", not S.undo(inst, ch["id"])["ok"])

        print("=== Telegram groups, per agent, from HQ ===")
        from wizard import tg_groups as TG
        gpath = TG.path(None)
        check("groups start off", TG.load(None)["enabled"] is False)
        r = S.handle_call(inst, frame("grupos_telegram", {"agente": "default", "valor": "on"}),
                          notify=note)
        check("not pre-approved: HQ asks the owner first", r["error"] == "needs_approval"
              and TG.load(None)["enabled"] is False, r)
        check("the request reads as a person would say it",
              "grupos de Telegram" in told[-1] and "encender" in told[-1], told[-1])
        r = S.decide(inst, r["data"]["approval"], True)
        check("approved: the agent reads its groups", r["ok"] and TG.load(None)["enabled"] is True, r)
        ch = S.changes(inst)[0]
        check("written down as an undoable setting", ch["route"] == "set_setting"
              and ch["args"]["clave"] == "grupos_telegram" and ch["old"] is False
              and ch["new"] is True, ch)
        r = S.undo(inst, ch["id"])
        check("and «Deshacer» turns it back off", r["ok"] and TG.load(None)["enabled"] is False, r)
        d = H.load(inst)
        d["consent"]["preapproved"] = ["reconnect_channel", "grupos_telegram"]
        H.save(inst, d)
        n = len(told)
        r = S.handle_call(inst, frame("grupos_telegram", {"agente": "default", "valor": "on"}),
                          notify=note)
        check("pre-approved: done at once", r["ok"] and TG.load(None)["enabled"] is True, r)
        check("and the owner is told", len(told) == n + 1 and "pre-aprobado" in told[-1], told[-1:])
        r = S.handle_call(inst, frame("grupos_telegram", {"agente": "default", "valor": "off"}),
                          notify=note)
        check("and off again", r["ok"] and TG.load(None)["enabled"] is False, r)
        r = S.run_fix(inst, "grupos_telegram", {"agente": "noexiste", "valor": "on"})
        check("an agent that does not exist is refused", r["done"] is False, r)
        d = TG.load(None)
        d["groups"]["-100123"] = {"approved": True, "mode": "chat", "title": "Familia Pérez"}
        d["users"]["555"] = {"name": "Ana Secreta", "mode": "full"}
        TG.save(d, None)
        g = S.route_grupos(inst, {"agente": "default"})
        blob = json.dumps(g, ensure_ascii=False) + json.dumps(S.route_ajustes(inst, {}),
                                                              ensure_ascii=False, default=str)
        check("support sees counts", g["grupos_aprobados"] == 1 and g["limitados"] == 1, g)
        check("never a group's or a person's name", "Familia" not in blob and "Ana" not in blob
              and "-100123" not in blob)
        os.remove(gpath)
        r = S.handle_call(inst, frame("set_setting", {"clave": "borrar_todo", "valor": "1"}), notify=note)
        r = S.decide(inst, r["data"]["approval"], True)
        check("an unknown setting is not changed", not r["ok"], r)
    finally:
        S.FIX.update(real)
    # The REAL repair, with names that must never reach a restart: resolve_profile refuses
    # them before anything runs.
    for bad in ("../../etc", "noexiste"):
        r = S.run_fix(inst, "reconnect_channel", {"agente": bad})
        check("a repair for agent %r is refused before it runs" % bad, r["done"] is False, r)
    check("the repair list is exactly the pre-approvable ones plus settings",
          set(S.FIX) == {k for k, _l, _d in H.PREAPPROVABLE} | {"set_setting"}, set(S.FIX))


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def e2e(tmp):
    print("=== tickets end to end, against the local HQ ===")
    port = free_port()
    base = "http://127.0.0.1:%d" % port
    srv = subprocess.Popen(["node", os.path.join(ROOT, "tools", "hq_dev_server.mjs"), str(port)],
                           env=dict(os.environ, ADMIN_TOKEN=ADMIN), stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL)
    try:
        srv.stdout.readline()
        os.environ["OLIVAW_HQ_URL"] = base

        def admin(method, path, body=None):
            req = urllib.request.Request(base + path, method=method,
                                         data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Authorization": "Bearer " + ADMIN})
            with urllib.request.urlopen(req) as r:
                return json.loads(r.read())
        inst = os.path.join(tmp, "e2e")
        os.makedirs(inst)
        io.open(os.path.join(inst, "VERSION"), "w").write("1.0.102\n")
        code = admin("POST", "/admin/codes", {"customer": "Soporte prueba"})["code"]
        check("enrolled", H.enroll(inst, code)["ok"])
        r = S.ask(inst, "Mi bot no contesta\nDesde ayer en la tarde")
        check("the owner asks for help", r["ok"] and r["ticket"].startswith("tk_"), r)
        tk = r["ticket"]
        t = admin("GET", "/admin/tickets?status=abierto")["tickets"]
        check("HQ has it open, under the customer's name", t and t[0]["customer"] == "Soporte prueba"
              and t[0]["messages"][0]["text"].startswith("Mi bot"), t)
        admin("POST", "/admin/tickets/reply", {"ticket": tk, "text": "Lo reviso: ¿ves el bot en línea?"})
        r = H.hello(inst)
        check("HQ's answer arrives with the next hello", r["new_ticket_messages"] == 1, r)
        th = S.tickets(inst)[0]
        check("in the thread, after the question", [m["who"] for m in th["messages"]] == ["cliente", "hq"]
              and th["status"] == "respondido", th)
        r = S.reply(inst, tk, "Sí, ya contestó")
        check("the owner answers back", r["ok"], r)
        t = admin("GET", "/admin/tickets?ticket=" + tk)["tickets"][0]
        check("HQ sees the whole thread, reopened", t["status"] == "abierto" and len(t["messages"]) == 3, t)
        r = S.telegram_link(inst)
        check("the console gets a one-time link to the support bot",
              r["ok"] and r["link"].startswith("https://t.me/olivaw_support_bot?start="), r)
        check("no link before enrolling", not S.telegram_link(os.path.join(tmp, "nope"))["ok"])
        check("leaving with erase takes the tickets too", H.leave(inst, erase=True)["erased"] and
              admin("GET", "/admin/tickets?ticket=" + tk)["tickets"] == [])
    finally:
        srv.kill()


if __name__ == "__main__":
    main()
