# -*- coding: utf-8 -*-
"""The weekly summary: the local brain reads, this code holds the answer to the shape and
scrubs it. Fed a brain that tries to leak everything. python tools/test_hq_insights.py"""
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
sys.stdout.reconfigure(encoding="utf-8")
TMP = tempfile.mkdtemp(prefix="olivaw-hqins-")
os.environ["HERMES_HOME"] = os.path.join(TMP, "hermes")
from wizard import hq, hq_insights as I, hq_report as R  # noqa: E402

PASSED = FAILED = 0
LEAKS = ["María", "López", "Pedro", "Ramírez", "Acme", "pedro@acme.mx", "5512345678",
         "12,500", "https://acme.mx", "Users\\maria", "maria-ventas", "Asistente de María",
         "propuesta-acme", "@pedro_r", "Contraseña123"]


def check(name, ok, info=None):
    global PASSED, FAILED
    if ok:
        PASSED += 1
    else:
        FAILED += 1
        print("FAIL", name, "" if info is None else repr(info)[:600])


def ts(y, m, d, h=10):
    return time.mktime((y, m, d, h, 0, 0, 0, 0, -1))


def skill_call(name):
    return json.dumps([{"type": "function", "function": {
        "name": "skill_view", "arguments": json.dumps({"name": name})}}])


def make_home(path, sessions, skills):
    os.makedirs(path, exist_ok=True)
    con = sqlite3.connect(os.path.join(path, "state.db"))
    con.execute("create table sessions (id text, source text, title text, display_name text,"
                " user_id text, chat_id text, message_count int, started_at real, ended_at real)")
    con.execute("create table messages (id integer primary key, session_id text, role text,"
                " content text, tool_calls text)")
    for sid, src, title, who, start, msgs, firsts, used in sessions:
        con.execute("insert into sessions values (?,?,?,?,?,?,?,?,?)",
                    (sid, src, title, who, "u" + sid, "c" + sid, len(firsts) + 4, start, start + 60))
        for f in firsts:
            con.execute("insert into messages (session_id, role, content) values (?,?,?)",
                        (sid, "user", f))
        for u in used:
            con.execute("insert into messages (session_id, role, tool_calls) values (?,?,?)",
                        (sid, "assistant", skill_call(u)))
    con.commit()
    con.close()
    root = os.path.join(path, "skills")
    os.makedirs(root, exist_ok=True)
    usage, manifest = {}, []
    for cat, name, author, created_by, created_at, desc in skills:
        d = os.path.join(root, cat, name)
        os.makedirs(d, exist_ok=True)
        io.open(os.path.join(d, "SKILL.md"), "w", encoding="utf-8").write(
            "---\nname: %s\ndescription: \"%s\"\nauthor: %s\n---\nbody\n" % (name, desc, author))
        if created_by == "bundled":
            manifest.append("%s:abc" % name)
        else:
            usage[name] = {"created_by": created_by, "created_at": created_at}
    io.open(os.path.join(root, ".bundled_manifest"), "w").write("\n".join(manifest) + "\n")
    io.open(os.path.join(root, ".usage.json"), "w").write(json.dumps(usage))


def main():
    try:
        run()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%d passed, %d failed" % (PASSED, FAILED))
    sys.exit(1 if FAILED else 0)


def run():
    inst = os.path.join(TMP, "install")
    os.makedirs(inst)
    io.open(os.path.join(inst, "agents.json"), "w", encoding="utf-8").write(json.dumps({"agents": [
        {"slug": "maria-ventas", "name": "Asistente de María", "profile": "maria-ventas", "port": 8792}]}))
    period = "2026-W51"
    week = "2026-12-16T10:00:00+00:00"
    make_home(os.environ["HERMES_HOME"], [
        ("s1", "telegram", "Contrato Acme con Pedro Ramírez", "María López", ts(2026, 12, 14),
         10, ["Prepara el contrato de Acme para pedro@acme.mx, cobra $12,500"], ["arxiv", "propuesta-acme"]),
        ("s2", "telegram", "Preparar campaña de redes", "María López", ts(2026, 12, 15),
         6, ["Preparar los posts de la semana"], ["arxiv", "hablar-con-otro-agente"]),
    ], [
        ("research", "arxiv", "Hermes", "bundled", "", "Search papers"),
        ("olivaw", "hablar-con-otro-agente", "Olivaw", "agent", "2026-09-01T00:00:00+00:00", "Talk"),
        ("business", "propuesta-acme", "Hermes Agent", "agent", week,
         "Propuestas para Acme y Pedro Ramírez"),
    ])
    make_home(os.path.join(os.environ["HERMES_HOME"], "profiles", "maria-ventas"), [
        ("m1", "whatsapp", "Factura de Juan", "Juan Pérez", ts(2026, 12, 18),
         4, ["Hazme la factura de Juan"], []),
    ], [])
    iid = "ins_" + "c" * 20
    refs = [R.ref(iid, "default"), R.ref(iid, "maria-ventas")]

    print("=== what the local brain reads (stays here) ===")
    seen = {}

    def leaky(prompt, install_dir):
        seen["prompt"] = prompt
        return "Claro, aquí va:\n" + json.dumps({
            "industry": "marketing_publicidad",
            "work": [{"category": "marketing_contenido", "share": 60},
                     {"category": "hackear", "share": 30},
                     {"category": "administracion_documentos", "share": "40"}],
            "topics": ["Contratos con Acme", "campañas en redes", "facturas de María López"],
            "agents": [{"ref": refs[0], "role": "marketing_contenido", "topics": ["redes de Acme"]},
                       {"ref": "deadbeef", "role": "x", "topics": []}],
            "skills_created": [{"i": 0, "description": "Arma propuestas para Acme y Pedro"}],
            "friction": ["repitio_instrucciones", "inventada"],
            "opportunities": ["Automatizar las facturas de Juan Pérez cada lunes",
                              "Escribir a pedro@acme.mx o al 5512345678 o @pedro_r"],
            "summary": "María López preparó un contrato de $12,500 para Acme "
                       "(https://acme.mx) y guardó todo en C:\\Users\\maria\\docs. "
                       "También preparó campañas en redes. Contraseña123",
        }) + "\nEspero que sirva."
    out = I.generate(inst, period, iid, runner=leaky)
    p = seen.get("prompt", "")
    check("the brain was asked", bool(p))
    check("it read the week: titles and the owner's first lines", "Contrato Acme" in p and
          "Preparar los posts" in p and "Hazme la factura" in p, p[:400])
    check("agents go to the brain by ref, not name", refs[1] in p and "Asistente de María" not in p)

    print("=== what leaves: the shape ===")
    check("a known industry", out["industry"] == "marketing_publicidad")
    check("only known kinds of work", [w["category"] for w in out["work"]] ==
          ["marketing_contenido", "administracion_documentos"], out["work"])
    check("shares are integers 0-100", out["work"][1]["share"] == 40)
    check("only this computer's agent refs", [a["ref"] for a in out["agents"]] == [refs[0]])
    check("only known friction", out["friction"] == ["repitio_instrucciones"])
    check("an opportunity survives, scrubbed", any("facturas" in o for o in out["opportunities"]),
          out["opportunities"])
    check("the summary survives, scrubbed", "campañas en redes" in out["summary"], out["summary"])
    check("an ordinary word that opened a title survives in running text",
          "preparó" in out["summary"], out["summary"])

    print("=== what leaves: no name, no figure, no contact ===")
    blob = json.dumps(out, ensure_ascii=False)
    for leak in LEAKS:
        check("never leaves: %s" % leak, leak.lower() not in blob.lower(), blob[:800])

    print("=== skills ===")
    used = {(u["name"], u["kind"], u["category"]): u["uses"] for u in out["skills_used"]}
    check("a bundled skill goes by name, with its uses", used.get(("arxiv", "incluida", "research")) == 2, used)
    check("Olivaw's own skills count as built in", ("hablar-con-otro-agente", "incluida", "olivaw") in used, used)
    check("the owner's own skill goes by kind only", used.get((None, "propia", "business")) == 1, used)
    sc = out["skills_created"]
    check("a skill created this week is counted, by kind", len(sc) == 1 and sc[0]["category"] == "business", sc)
    check("with the brain's description, scrubbed", "propuestas" in sc[0]["description"].lower()
          and "acme" not in sc[0]["description"].lower(), sc)
    check("and the agent it belongs to", sc[0]["agent"] == refs[0])

    print("=== when the brain cannot help ===")
    check("no brain: the report still goes, saying so",
          I.generate(inst, period, iid, runner=lambda p, i: (_ for _ in ()).throw(RuntimeError()))["error"]
          == "no_disponible")
    check("an answer that is not JSON", I.generate(inst, period, iid, runner=lambda p, i: "lo siento")["error"]
          == "respuesta_invalida")
    check("a quiet week asks nobody", I.generate(inst, "2026-W40", iid,
                                                 runner=lambda p, i: 1 / 0)["error"] == "sin_actividad")

    print("=== what was previewed is what goes ===")
    hq.save(inst, {"install_id": iid, "consent": dict(hq.default_consent(), reports=True)})
    I.generate(inst, period, iid, runner=leaky)
    calls = []
    got = hq.insights_for(inst, period, runner=lambda p, i: calls.append(1) or "{}")
    check("the cached summary is reused, not rewritten", not calls and got.get("industry") ==
          "marketing_publicidad", got)
    os.remove(I._cache(inst, period))
    got = hq.insights_for(inst, period, runner=leaky)
    check("without one, it is written at send time", got.get("industry") == "marketing_publicidad")


if __name__ == "__main__":
    main()
