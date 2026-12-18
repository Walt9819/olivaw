# -*- coding: utf-8 -*-
r"""Starter agents by industry, and «Ayúdame a escribirlo».

  * every starter reaches the agent's instructions through the normal use-case door, with
    its own rules (a clinic never diagnoses) and its routines as PROPOSALS, not orders;
  * the helper's answer is held to the form's shape: unknown ids dropped, a starter pulls
    in its abilities, long text cut at a sentence, and a broken answer says so in words;
  * the helper never runs on a one-word request.

Run: python tools/test_starters.py
"""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "src"))

from wizard import agent_helper, config_writer, starters, usecases  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


def test_every_starter_is_a_usecase_with_its_rules():
    ids = {u["id"] for u in usecases.public_list()}
    for s in starters.public_list():
        uc = usecases.get(s["id"])
        ok(uc is not None, "%s is reachable as a use-case" % s["id"])
        ok(all(w in ids for w in s["with"]), "%s only pulls in real abilities" % s["id"])
        ok(s["purpose"] and s["approach"] and s["routines"], "%s has its defaults" % s["id"])
        md = config_writer.build_claude_md({"agent_name": "A"}, [s["id"]])
        ok("propónselas" in md and "crea sólo las que te diga que sí" in md,
           "%s: routines are proposals, not orders" % s["id"])
    md = config_writer.build_claude_md({"agent_name": "A"}, ["ind_clinica"])
    ok("Nunca das diagnósticos" in md and "911" in md, "a clinic never diagnoses")
    ok(not any(u["id"].startswith("ind_") for u in usecases.public_list()),
       "the starters have their own row, not mixed into the abilities")


def test_clean_holds_the_answer_to_the_form():
    raw = {"agent_name": "Migaja", "purpose": "Atiende pedidos.",
           "business": "Panadería", "approach": ("Pregunta precios. " * 60),
           "usecase_ids": ["customer_support", "hack_the_planet"],
           "starter": "ind_tienda", "tips": ["uno", "dos", "tres"]}
    c = agent_helper.clean(raw)
    ok(c["usecase_ids"][0] == "ind_tienda", "the starter leads")
    ok("hack_the_planet" not in c["usecase_ids"], "unknown abilities are dropped")
    ok("sales_agent" in c["usecase_ids"], "and the starter brings its own")
    ok(len(c["approach"]) <= 700 and c["approach"].endswith("."), "cut at a sentence")
    ok(len(c["tips"]) == 2, "two tips at most")
    ok(agent_helper.clean({"starter": "ind_nope"})["starter"] is None, "an unknown starter")
    ok(agent_helper.clean(None)["purpose"] == "", "garbage is an empty form")


def test_draft():
    r = agent_helper.draft("x", "hola")
    ok(not r["ok"] and "Cuéntame" in r["detail"], "too short is a question, not a call")
    seen = {}

    def runner(prompt):
        seen["p"] = prompt
        return "Claro:\n" + json.dumps({"agent_name": "Luz", "purpose": "Atiende a mis "
                                        "pacientes.", "starter": "ind_clinica"})
    r = agent_helper.draft("x", "Soy dentista y quiero que atiendan a mis pacientes",
                           runner=runner)
    ok(r["ok"] and r["agent_name"] == "Luz" and r["starter"] == "ind_clinica",
       "a good answer fills the form")
    ok("Soy dentista" in seen["p"] and "ind_clinica" in seen["p"],
       "the brain is told the owner's words and the real choices")
    r = agent_helper.draft("x", "Soy dentista y quiero ayuda", runner=lambda p: "no sé")
    ok(not r["ok"] and "propuesta" in r["detail"], "a broken answer says so")

    def boom(p):
        raise RuntimeError("no brain")
    r = agent_helper.draft("x", "Soy dentista y quiero ayuda", runner=boom)
    ok(not r["ok"] and "a mano" in r["detail"], "no brain: fill it in by hand")


def main():
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            print("-- " + name)
            try:
                fn()
            except Exception as e:  # noqa: BLE001
                CHECKS[0] += 1
                FAILED.append("%s raised %s: %s" % (name, type(e).__name__, e))
                print("FAIL %s raised %s: %s" % (name, type(e).__name__, e))
    print("\n%d passed, %d failed" % (CHECKS[0] - len(FAILED), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
