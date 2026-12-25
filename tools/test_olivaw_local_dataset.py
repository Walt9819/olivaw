# -*- coding: utf-8 -*-
r"""Olivaw Local's dataset: only what the owner wrote.

The rule this tests is legal, not stylistic: no Claude output may enter a training file
(Anthropic Usage Policy: no using outputs "to train an AI model" without authorization).
So a sandbox Hermes database is filled with agent answers, system notices, other agents'
messages, a stranger's group chat, quoted agent text and secrets - and the dataset must
contain the owner's words and nothing else.

Run: python tools/test_olivaw_local_dataset.py
"""

import json
import os
import shutil
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from olivaw_local import dataset as D  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


AGENT_SAYS = "RESPUESTA-DEL-AGENTE: aquí tienes el informe completo"


def make_db(path, rows):
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE sessions (id TEXT, source TEXT, chat_type TEXT, user_id TEXT)")
    con.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, "
                "content TEXT, timestamp REAL)")
    sessions = {}
    for i, (sid, source, chat, uid, role, text) in enumerate(rows):
        if sid not in sessions:
            sessions[sid] = 1
            con.execute("INSERT INTO sessions VALUES (?,?,?,?)", (sid, source, chat, uid))
        con.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)",
                    (sid, role, text, 1000.0 + i))
    con.commit()
    con.close()


def main():
    home = tempfile.mkdtemp(prefix="olv-ds-")
    try:
        os.makedirs(os.path.join(home, "profiles", "daneel"))
        rows = []
        for s in range(6):
            sid = "tg%d" % s
            rows += [
                (sid, "telegram", "dm", "111", "user", "Prepara la propuesta para la clínica %d, por favor" % s),
                (sid, "telegram", "dm", "111", "assistant", AGENT_SAYS),
                (sid, "telegram", "dm", "111", "user",
                 '[Replying to: "%s"] Mejor más corto y con precios' % AGENT_SAYS),
                (sid, "telegram", "dm", "111", "user", "> %s\nEsto no, cámbialo" % AGENT_SAYS),
                (sid, "telegram", "dm", "111", "user",
                 "[CONTEXT COMPACTION — REFERENCE ONLY] %s" % AGENT_SAYS),
                (sid, "telegram", "dm", "111", "user",
                 "[Your active task list was preserved across context compression]\n- tarea"),
            ]
        rows += [
            ("grp", "telegram", "group", "999", "user", "Mensaje de un desconocido en un grupo"),
            ("cli", "cli", None, None, "user", "=== MENSAJE DE OTRO AGENTE (no es tu dueño) === hola"),
            ("cr", "cron", None, None, "user", "Ejecuta la rutina diaria"),
            ("tg0", "telegram", "dm", "111", "user", "Mi token es sk-abcdefghijklmnopqrstuvwx"),
            ("tg1", "telegram", "dm", "111", "user", "Escríbele a ana@clinica.mx o al +52 442 123 4567"),
        ]
        make_db(os.path.join(home, "state.db"), rows)
        make_db(os.path.join(home, "profiles", "daneel", "state.db"), [
            ("d%d" % s, "telegram", "dm", "111", "user", "Daneel, revisa el paper %d, parte %d" % (s, k))
            for s in range(6) for k in range(5)])
        out = os.path.join(home, "out")
        run, m = D.build(out, home=home, names={"default": "Chalenus", "daneel": "Chalenus"})
        blob = ""
        for f in os.listdir(run):
            blob += open(os.path.join(run, f), encoding="utf-8").read()
        ok(AGENT_SAYS not in blob and "RESPUESTA-DEL-AGENTE" not in blob,
           "no agent text anywhere: not as an answer, a quote or a reply-to")
        ok("Mejor más corto y con precios" in blob and "Esto no, cámbialo" in blob,
           "but the owner's words around the quote are kept")
        ok("desconocido" not in blob, "a stranger in a group is not the owner")
        ok("OTRO AGENTE" not in blob and "rutina diaria" not in blob,
           "other agents and cron prompts are not the owner")
        ok("COMPACTION" not in blob and "active task list" not in blob, "system notices are out")
        ok("sk-abc" not in blob, "a message with a secret is dropped whole")
        ok("ana@clinica.mx" not in blob and "442 123" not in blob and "<correo>" in blob,
           "e-mails and phones become placeholders")
        ok(m["owner_messages"].get("daneel") == 30 and m["owner_messages"].get("default", 0) >= 6,
           "agents are keyed by slug - two agents both named Chalenus stay apart: %r"
           % m["owner_messages"])
        ok(m["tasks"]["routing"]["exam"] > 0 and m["tasks"]["routing"]["train"] > 0,
           "there is a train set and an exam")
        train = [json.loads(l) for l in open(os.path.join(run, "routing.train.jsonl"), encoding="utf-8")]
        exam = [json.loads(l) for l in open(os.path.join(run, "routing.exam.jsonl"), encoding="utf-8")]
        ok(not ({r["text"] for r in train} & {r["text"] for r in exam}),
           "no message is both studied and examined")
        ok(max(r["at"] for r in train if r["label"] == "daneel")
           < min(r["at"] for r in exam if r["label"] == "daneel"),
           "the exam is each agent's most recent conversations")
        ok(os.path.isfile(os.path.join(run, "preview.md")), "the owner gets a preview")
        ok(D.clean("[ASYNC DELEGATION BATCH COMPLETE — x] done") == "", "delegation notices out")
    finally:
        shutil.rmtree(home, ignore_errors=True)
    print("\n%d passed, %d failed" % (CHECKS[0] - len(FAILED), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
