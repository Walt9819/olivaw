# -*- coding: utf-8 -*-
r"""Olivaw Local shadow mode: predicts on the owner's NEW messages, logs no text, answers no one.

The GPU part is replaced by a stub, so this runs anywhere.

Run: python tools/test_olivaw_local_shadow.py
"""

import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


def db(path, rows):
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE sessions (id TEXT, source TEXT, chat_type TEXT, user_id TEXT)")
    con.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, "
                "content TEXT, timestamp REAL)")
    con.execute("INSERT INTO sessions VALUES ('s','telegram','dm','1')")
    for t, ts, role in rows:
        con.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)",
                    ("s", role, t, ts))
    con.commit()
    con.close()


def main():
    home = tempfile.mkdtemp(prefix="olv-sh-")
    os.environ["HERMES_HOME"] = home
    try:
        os.makedirs(os.path.join(home, "profiles", "daneel"))
        db(os.path.join(home, "state.db"), [("Viejo mensaje para el principal", 10, "user"),
                                            ("Nuevo: prepara la propuesta", 2000, "user"),
                                            ("RESPUESTA DEL AGENTE", 2001, "assistant")])
        db(os.path.join(home, "profiles", "daneel", "state.db"),
           [("Nuevo: revisa el paper", 2100, "user")])
        stub = types.ModuleType("olivaw_local.llm")
        stub.load_base = lambda base, adapter: (None, types.SimpleNamespace(eval=lambda: None))
        stub.route = lambda tok, model, text, labels: "daneel" if "paper" in text else "heraldo"
        sys.modules["olivaw_local.llm"] = stub
        from olivaw_local import shadow as S
        S.HOME = os.path.join(home, "shadow")
        S.save_state({"last_at": 1000})
        r = S.run("base", "adapter-x")
        ok(r["new"] == 2, "only messages after the last run: %r" % r)
        ok(r["right"] == 1 and r["running_accuracy"] == 0.5, "right and wrong are counted: %r" % r)
        log = io.open(os.path.join(S.HOME, "routing.jsonl"), encoding="utf-8").read()
        ok("propuesta" not in log and "paper" not in log and "RESPUESTA" not in log,
           "the log carries no message text")
        ok(all(set(json.loads(l)) >= {"actual", "predicted", "right"} for l in log.splitlines()),
           "each line says what was predicted and whether it was right")
        ok(S.run("base", "adapter-x") == {"new": 0}, "a second run with nothing new does nothing")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(home, ignore_errors=True)
    print("\n%d passed, %d failed" % (CHECKS[0] - len(FAILED), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
