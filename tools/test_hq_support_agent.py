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


def slow_claude(t, inst, kb=None):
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

# ── support that learns ──────────────────────────────────────────────────────
KB = [{"id": "kb_1", "question": "No llega el resumen semanal del lunes", "answer": "Revisa el "
       "interruptor en Inicio.", "tags": "resumen semanal lunes", "uses": 3},
      {"id": "kb_2", "question": "Cómo conecto WhatsApp", "answer": "En la página del agente.",
       "tags": "whatsapp canal", "uses": 9}]
got = G.relevant_kb(KB, "Hola, este lunes no me llegó el resumen semanal")
check("the KB entries that match the question are picked", [e["id"] for e in got] == ["kb_1"], got)
check("and none when nothing matches", G.relevant_kb(KB, "la impresora hace ruido") == [])
check("they go into the prompt, with the rule against copying data",
      "Revisa el interruptor" in G.prompt_for(tt, {"kind": "cliente"}, got) and
      "nunca copies datos" in G.prompt_for(tt, {"kind": "cliente"}, got))

seen_kb = {}


def kb_claude(t, inst, kb=None):
    seen_kb["kb"] = kb
    return {"reply": "Revisa el interruptor.", "escalate": False, "note": ""}


G.ask_claude = kb_claude
sent.clear()
lunes = {"id": "tk_kb", "install_id": "ins_" + "0" * 20, "channel": "consola", "subject": "x",
         "customer": "c", "messages": [{"who": "cliente", "text": "no llega el resumen semanal"}]}
G.handle(lunes, {}, kb_all=KB)
check("handle hands the matching entries to Claude", [e["id"] for e in seen_kb["kb"]] == ["kb_1"])
check("and counts their use", ("/admin/kb/used", {"ids": ["kb_1"]}) in sent, sent)

# drafts: a customer's answer goes to the owner; the team is answered directly
sent.clear()
r = G.handle(lunes, {"ins_" + "0" * 20: {"kind": "cliente"}}, kb_all=[], mode="drafts")
check("in drafts mode a customer's answer is a draft for the owner",
      r.get("drafted") and any(p == "/admin/tickets/draft" for p, _ in sent) and
      not any(p == "/admin/tickets/reply" and (b or {}).get("text") for p, b in sent), sent)
sent.clear()
r = G.handle(lunes, {"ins_" + "0" * 20: {"kind": "equipo"}}, kb_all=[], mode="drafts")
check("but the team gets a direct answer",
      not r.get("drafted") and any(p == "/admin/tickets/reply" and (b or {}).get("text")
                                   for p, b in sent), sent)

# learning: a ticket that helped becomes a generic KB entry - or is skipped
d = G.distill({"messages": [{"who": "cliente", "text": "Soy Ana de Clínica Luz, no me llega"},
                            {"who": "hq", "text": "Revisa el interruptor"}]},
              runner=lambda p: 'ok {"question": "No llega el resumen", "answer": "Revisa el '
                               'interruptor", "tags": "resumen"}')
check("a helped ticket is written up as a question and an answer", d and d["question"] and
      d["answer"], d)
check("a ticket that is not a good example is skipped",
      G.distill({"messages": []}, runner=lambda p: '{"skip": true}') == {"skip": True})
calls = []
G.A.call = lambda method, path, body=None, soft=False: (
    calls.append((path, body)) or ({"tickets": [{"id": "tk_ok", "messages": []}]}
                                   if path == "/admin/kb/pending" else {"ok": True}))
n = G.learn(runner=lambda p: '{"question": "Q", "answer": "A", "tags": "t"}')
check("learn() stores what it wrote up, tied to its ticket",
      n == 1 and ("/admin/kb", {"question": "Q", "answer": "A", "tags": "t", "ticket": "tk_ok"})
      in calls, calls)

print("%d passed, %d failed" % (passed, failed))
sys.exit(1 if failed else 0)
