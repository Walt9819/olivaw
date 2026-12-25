# -*- coding: utf-8 -*-
r"""Conversations in motion and routine results (src/wizard/activity.py), on a sandbox.

  * conversations of every agent, newest first; WORKING when the agent still owes an
    answer and it is recent; routine runs and sub-tasks left out;
  * a conversation with another agent is named after that agent, not its envelope;
  * routine results: the response section only (never the prompt), failures and
    "nothing to say" told apart, paged history, and nothing outside the output folder.

Run: python tools/test_activity.py
"""

import io
import os
import shutil
import sqlite3
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "src"))

from wizard import activity  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


def make_db(home, now):
    os.makedirs(home, exist_ok=True)
    c = sqlite3.connect(os.path.join(home, "state.db"))
    c.execute("create table sessions (id text, source text, title text, started_at real, "
              "ended_at real, message_count int, display_name text, archived int)")
    c.execute("create table messages (id integer primary key, session_id text, role text, "
              "content text, tool_calls text, timestamp real)")
    def s(sid, src, started, ended=None, title=None, who=None, archived=0):
        c.execute("insert into sessions values (?,?,?,?,?,?,?,?)",
                  (sid, src, title, started, ended, 2, who, archived))
    def m(sid, role, content, at, tc=None):
        c.execute("insert into messages (session_id, role, content, tool_calls, timestamp) "
                  "values (?,?,?,?,?)", (sid, role, content, tc, at))
    s("tg1", "telegram", now - 3600, who="Walt")
    m("tg1", "user", "¿Cómo van las ventas?", now - 3600)
    m("tg1", "assistant", "Van **bien**: 12 ventas hoy.", now - 3500)
    s("ph1", "api_server", now - 120)
    m("ph1", "user", "Prepara el informe del mes", now - 60)          # still working
    s("old", "api_server", now - 7200)
    m("old", "user", "hola", now - 7200)                               # unanswered, but old
    s("cr1", "cron", now - 50)
    m("cr1", "assistant", "resultado de rutina", now - 40)
    s("sub", "subagent", now - 50)
    m("sub", "assistant", "subtarea", now - 40)
    s("arc", "telegram", now - 100, archived=1)
    m("arc", "assistant", "archivada", now - 90)
    s("peer", "cli", now - 300)
    m("peer", "user", "=== MENSAJE DE OTRO AGENTE ===\nDe: Heraldo\n" + "x", now - 300)
    m("peer", "assistant", "Listo", now - 290)
    c.commit()
    c.close()


RUN_OK = """# Cron Job: Resumen semanal

**Job ID:** aa11bb22cc33
**Run Time:** 2026-12-21 09:00:00

## Prompt

SECRETO: no mostrar este prompt

## Response

**Ventas:** 12 esta semana.
"""
RUN_FAIL = """# Cron Job: Resumen semanal (FAILED)

**Job ID:** aa11bb22cc33

## Prompt

SECRETO

## Error

```
RuntimeError: weekly limit
```
"""
RUN_SILENT = """# Cron Job: Health check

**Job ID:** dd44ee55ff66
**Mode:** no_agent (script)
**Status:** silent (empty output)
"""


def main():
    d = tempfile.mkdtemp(prefix="olv-act-")
    try:
        now = time.time()
        homes = {"default": os.path.join(d, "main"), "ventas": os.path.join(d, "ventas")}
        make_db(homes["default"], now)
        roster = [{"slug": "default", "name": "Chalenus", "profile": "default"},
                  {"slug": "ventas", "name": "Ventas", "profile": "ventas"}]   # no db: fine
        orig = activity._peer
        activity._peer = lambda t: ("Heraldo", "x") if t.startswith("=== MENSAJE") else None
        ib = activity.inbox(roster, homes.get, now=now)
        activity._peer = orig
        ids = [c["session_id"] for c in ib["conversations"]]
        ok(ids[0] == "ph1" and ib["working"] == 1, "the working one comes first: %r" % ids)
        ok("cr1" not in ids and "sub" not in ids, "routine runs and sub-tasks are not conversations")
        ok("arc" not in ids, "archived ones are left out")
        by = {c["session_id"]: c for c in ib["conversations"]}
        ok(by["tg1"]["channel_name"] == "Telegram" and by["tg1"]["who"] == "Walt",
           "channel and who")
        ok(by["tg1"]["preview"] == "Van bien: 12 ventas hoy.", "the answer, as a preview")
        ok(by["ph1"]["preview"] == "Prepara el informe del mes", "while working: what was asked")
        ok(by["old"]["working"] is False, "an old unanswered message is not 'working'")
        ok(by["peer"]["channel_name"] == "Entre agentes" and by["peer"]["who"] == "Heraldo",
           "another agent writing in is named, not its envelope")

        # Pages: small, newest first, the working one leading page 1, no repeats.
        activity._peer = lambda t: None
        p1 = activity.inbox(roster, homes.get, now=now, limit=2)
        ok(len(p1["conversations"]) <= 3 and p1["conversations"][0]["session_id"] == "ph1",
           "page 1 is small and the working one leads it: %r"
           % [c["session_id"] for c in p1["conversations"]])
        ok(p1["more"] and p1["next"], "and it says there is more, with a cursor")
        p2 = activity.inbox(roster, homes.get, now=now, limit=2, before=p1["next"])
        a = {c["session_id"] for c in p1["conversations"]}
        b = {c["session_id"] for c in p2["conversations"]}
        ok(b and not (a & b), "page 2 continues without repeating: %r / %r" % (a, b))
        ok(all(c["last_at"] < p1["next"] for c in p2["conversations"]), "all older than the cursor")
        seen = set()
        cur = None
        for _ in range(10):
            pg = activity.inbox(roster, homes.get, now=now, limit=1, before=cur)
            seen |= {c["session_id"] for c in pg["conversations"] if not (cur and c["working"])}
            if not pg["more"]:
                break
            cur = pg["next"]
        ok({"tg1", "ph1", "old", "peer"} <= seen, "paging one at a time reaches every one: %r" % seen)
        activity._peer = orig

        out = os.path.join(homes["default"], "cron", "output")
        os.makedirs(os.path.join(out, "aa11bb22cc33"))
        os.makedirs(os.path.join(out, "dd44ee55ff66"))
        for name, body in (("2026-12-14_09-00-00.md", RUN_FAIL), ("2026-12-21_09-00-00.md", RUN_OK)):
            io.open(os.path.join(out, "aa11bb22cc33", name), "w", encoding="utf-8").write(body)
        io.open(os.path.join(out, "dd44ee55ff66", "2026-12-24_14-00-00.md"), "w",
                encoding="utf-8").write(RUN_SILENT)
        io.open(os.path.join(out, "aa11bb22cc33", "notas.txt"), "w").write("no es un resultado")
        rt = activity.routines(roster, homes.get)["routines"]
        ok({r["job"] for r in rt} == {"aa11bb22cc33", "dd44ee55ff66"}, "every routine with results")
        week = next(r for r in rt if r["job"] == "aa11bb22cc33")
        ok(week["runs"] == 2 and week["name"] == "Resumen semanal" and not week["last_failed"],
           "count, name, last status: %r" % week)
        ok(next(r for r in rt if r["job"] == "dd44ee55ff66")["last_silent"],
           "a script with nothing to say is 'silent'")
        rs = activity.runs(homes["default"], "aa11bb22cc33")
        ok([r["file"] for r in rs["runs"]] == ["2026-12-21_09-00-00.md", "2026-12-14_09-00-00.md"],
           "history, newest first")
        ok(rs["runs"][1]["failed"] is True, "a failed run says so")
        ok(activity.runs(homes["default"], "aa11bb22cc33", limit=1,
                         before="2026-12-21_09-00-00.md")["runs"][0]["file"]
           == "2026-12-14_09-00-00.md", "paged with 'before'")
        one = activity.run(homes["default"], "aa11bb22cc33", "2026-12-21_09-00-00.md")
        ok("12 esta semana" in one["markdown"] and "SECRETO" not in one["markdown"],
           "the result, never the prompt")
        fail = activity.run(homes["default"], "aa11bb22cc33", "2026-12-14_09-00-00.md")
        ok(fail["failed"] and "weekly limit" in fail["markdown"], "a failure shows its error")
        for bad in (("../x", "2026-12-21_09-00-00.md"), ("aa11bb22cc33", "../../state.db"),
                    ("aa11bb22cc33", "notas.txt")):
            try:
                activity.run(homes["default"], *bad)
                ok(False, "refused: %r" % (bad,))
            except ValueError:
                ok(True, "refused")
    finally:
        shutil.rmtree(d, ignore_errors=True)
    print("\n%d passed, %d failed" % (CHECKS[0] - len(FAILED), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
