# -*- coding: utf-8 -*-
"""The support agent's own behaviour, with Claude and HQ stubbed out:
"escribiendo…" in Telegram while it thinks, and the answer it parses."""
import os
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hq_support_agent as G  # noqa: E402

passed = failed = 0


def check(name, ok, detail=""):
    global passed, failed
    if ok:
        passed += 1
        print("  ok  ", name)
    else:
        failed += 1
        print("  FAIL", name, detail)


# Typing repeats until the work is done, then stops.
calls = []
with G.Typing("tk_1", call=lambda: calls.append(time.time()), every=0.05):
    time.sleep(0.3)
n = len(calls)
check("typing is sent again and again while the agent works", n >= 3, n)
time.sleep(0.2)
check("and stops as soon as it is done", len(calls) == n, (n, len(calls)))


def boom():
    raise SystemExit("HQ respondió 500")


t = G.Typing("tk_1", call=boom, every=0.05)
with t:
    time.sleep(0.15)
check("a failing typing call never breaks the answer", not t.thread.is_alive())

# handle(): typing only for Telegram tickets, and the reply still goes out.
sent = []
G.A.call = lambda method, path, body=None, soft=False: (sent.append((path, body)) or
                                                       {"ok": True, "owner_notified": True})


def slow_claude(t, inst):
    time.sleep(0.3)
    return {"reply": "Listo, ya está.", "escalate": False, "note": ""}


G.ask_claude = slow_claude
G.TYPING_EVERY = 0.05
G.Typing.__init__.__defaults__ = (None, 0.05)
G.handle({"id": "tk_tg", "install_id": "ins_" + "0" * 20, "channel": "telegram",
          "subject": "x", "customer": "c"}, {})
typ = [b for p, b in sent if p == "/admin/tickets/typing"]
rep = [b for p, b in sent if p == "/admin/tickets/reply"]
check("a Telegram ticket shows typing while Claude works", len(typ) >= 2 and typ[0] == {"ticket": "tk_tg"}, typ)
check("and then gets its answer", rep and rep[0]["text"] == "Listo, ya está." and rep[0]["status"] == "respondido", rep)
check("typing comes before the answer, never after",
      max(i for i, (p, _) in enumerate(sent) if p.endswith("typing")) <
      min(i for i, (p, _) in enumerate(sent) if p.endswith("reply")))

sent.clear()
G.handle({"id": "tk_co", "install_id": "ins_" + "0" * 20, "channel": "consola",
          "subject": "x", "customer": "c"}, {})
check("a console ticket has no typing", not any(p.endswith("typing") for p, _ in sent), sent)
check("but is answered all the same", any(p.endswith("reply") for p, _ in sent))

sent.clear()
G.handle({"id": "tk_dry", "install_id": "ins_" + "0" * 20, "channel": "telegram",
          "subject": "x", "customer": "c"}, {}, dry=True)
check("a dry run sends nothing at all, not even typing", sent == [], sent)

check("an answer is read from the agent's JSON",
      G.parse('bla {"reply": "Hola", "escalate": false}')["reply"] == "Hola")
check("no valid answer escalates", G.parse("nada")["escalate"] is True)

tt = {"id": "tk_t", "install_id": "ins_" + "0" * 20, "channel": "telegram", "customer": "Rodrigo",
      "messages": [{"who": "cliente", "text": "hola"}]}
check("a team member is answered as a colleague",
      "EQUIPO de Olivaw" in G.prompt_for(tt, {"kind": "equipo"}))
check("a customer is not", "EQUIPO" not in G.prompt_for(tt, {"kind": "cliente"}))

print("%d passed, %d failed" % (passed, failed))
sys.exit(1 if failed else 0)
