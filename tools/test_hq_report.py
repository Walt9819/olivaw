# -*- coding: utf-8 -*-
"""The weekly report: right numbers, and no name ever. python tools/test_hq_report.py"""
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
sys.stdout.reconfigure(encoding="utf-8")
TMP = tempfile.mkdtemp(prefix="olivaw-hqrep-")
os.environ["HERMES_HOME"] = os.path.join(TMP, "hermes")
from wizard import hq, hq_report as R  # noqa: E402

PASSED = FAILED = 0
# Every personal string the fixture plants. None may appear in a report.
PERSONAL = ["María López", "maria-ventas", "Pedro Ramírez", "Llamar a Pedro", "Contrato Acme",
            "pedro@acme.mx", "5512345678", "Asistente de María", "C:\\Users\\maria",
            "Factura Juan Pérez", "Contraseña incorrecta para juan"]


def check(name, ok, info=None):
    global PASSED, FAILED
    if ok:
        PASSED += 1
    else:
        FAILED += 1
        print("FAIL", name, "" if info is None else repr(info)[:500])


def ts(y, m, d, h=10):
    return time.mktime((y, m, d, h, 0, 0, 0, 0, -1))


def make_home(path, sessions, jobs, runs, log_lines):
    os.makedirs(os.path.join(path, "cron"), exist_ok=True)
    os.makedirs(os.path.join(path, "logs"), exist_ok=True)
    con = sqlite3.connect(os.path.join(path, "state.db"))
    con.execute("create table sessions (id text, source text, chat_type text, started_at real,"
                " ended_at real, message_count int, tool_call_count int, input_tokens int,"
                " output_tokens int, estimated_cost_usd real, title text, end_reason text)")
    con.execute("create table messages (session_id text, content text)")
    for i, (src, start, msgs, tools, tin, tout, title) in enumerate(sessions):
        con.execute("insert into sessions values (?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("s%d" % i, src, "dm", start, start + 600, msgs, tools, tin, tout, 0, title, ""))
        con.execute("insert into messages values (?, ?)", ("s%d" % i, "Hola " + title))
    con.commit()
    con.close()
    io.open(os.path.join(path, "cron", "jobs.json"), "w", encoding="utf-8").write(
        json.dumps({"jobs": [{"id": k, "name": v} for k, v in jobs.items()]}))
    con = sqlite3.connect(os.path.join(path, "cron", "executions.db"))
    con.execute("create table executions (job_id text, status text, started_at text,"
                " finished_at text, error text)")
    for job, status, start, err in runs:
        con.execute("insert into executions values (?,?,?,?,?)",
                    (job, status, datetime.fromtimestamp(start).isoformat(), None, err))
    con.commit()
    con.close()
    io.open(os.path.join(path, "logs", "gateway.log"), "w", encoding="utf-8").write(
        "\n".join(log_lines) + "\n")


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
    io.open(os.path.join(inst, "VERSION"), "w").write("1.0.100\n")
    io.open(os.path.join(inst, "agents.json"), "w", encoding="utf-8").write(json.dumps({"agents": [
        {"slug": "maria-ventas", "name": "Asistente de María", "profile": "maria-ventas",
         "port": 8792, "engine": "codex", "workspace": "C:\\Users\\maria\\ventas"}]}))
    period = "2026-W51"                                  # Mon 14 Dec - Sun 20 Dec 2026
    main_home = os.environ["HERMES_HOME"]
    maria_home = os.path.join(main_home, "profiles", "maria-ventas")
    make_home(main_home, [
        ("telegram", ts(2026, 12, 14, 9), 10, 4, 1000, 200, "Contrato Acme con Pedro Ramírez"),
        ("telegram", ts(2026, 12, 15, 21), 6, 2, 500, 100, "pedro@acme.mx 5512345678"),
        ("cron", ts(2026, 12, 16, 3), 2, 1, 300, 50, "Llamar a Pedro"),
        ("telegram", ts(2026, 12, 22, 9), 99, 9, 9, 9, "next week, not counted"),
    ], {"j1": "Llamar a Pedro"}, [
        ("j1", "ok", ts(2026, 12, 16, 3), None),
        ("j1", "error", ts(2026, 12, 17, 3), "Contraseña incorrecta para juan"),
    ], [
        "2026-12-15 10:00:00,123 ERROR gateway.run: Factura Juan Pérez failed",
        "2026-12-15 10:01:00,123 WARNING gateway.run: slow reply for María López",
        "2026-12-25 10:01:00,123 ERROR gateway.run: outside the week",
    ])
    make_home(maria_home, [
        ("whatsapp", ts(2026, 12, 18, 14), 8, 3, 700, 150, "Factura Juan Pérez"),
    ], {}, [], [])
    with io.open(os.path.join(inst, "limits_history.jsonl"), "w", encoding="utf-8") as fh:
        fh.write(json.dumps({"at": ts(2026, 12, 17, 12), "port": 8790, "kind": "5h"}) + "\n")
        fh.write(json.dumps({"at": ts(2026, 12, 1, 12), "port": 8790, "kind": "5h"}) + "\n")

    print("=== the numbers ===")
    rep = R.build(inst, period, "ins_" + "a" * 20)
    t = rep["totals"]
    check("the week's sessions, and only the week's", t["sessions"] == 4, t)
    check("messages", t["messages"] == 26, t)
    check("tool calls and tokens", t["tool_calls"] == 10 and t["tokens_in"] == 2500
          and t["tokens_out"] == 500, t)
    check("agents and active agents", t["agents"] == 2 and t["active_agents"] == 2, t)
    check("active days", t["active_days"] == 4, t)
    check("by channel", rep["by_channel"]["telegram"] == {"sessions": 2, "messages": 16}
          and rep["by_channel"]["whatsapp"]["sessions"] == 1 and "cron" in rep["by_channel"],
          rep["by_channel"])
    check("by engine", rep["by_engine"]["codex"]["messages"] == 8
          and rep["by_engine"]["claude"]["messages"] == 18, rep["by_engine"])
    check("by time of day", rep["by_daypart"] == {"madrugada": 1, "mañana": 1, "tarde": 1,
                                                  "noche": 1}, rep["by_daypart"])
    check("routines: runs, ok, failed", rep["routines"] == {"runs": 2, "ok": 1, "failed": 1},
          rep["routines"])
    check("limits in the week only", rep["limits"] == {"5h": 1}, rep["limits"])
    check("errors and warnings counted, in the week only", rep["trouble"] == {"errors": 1, "warnings": 1},
          rep["trouble"])
    check("the period and dates", rep["period"] == period and rep["from"] == "2026-12-14"
          and rep["to"] == "2026-12-20", rep)
    check("Olivaw's version", rep["olivaw"]["version"] == "1.0.100")
    refs = [a["ref"] for a in rep["agents"]]
    check("each agent is a ref, stable and distinct", len(set(refs)) == 2 and
          refs == [a["ref"] for a in R.build(inst, period, "ins_" + "a" * 20)["agents"]])
    check("and the same agent is another ref on another computer",
          refs[1] != R.build(inst, period, "ins_" + "b" * 20)["agents"][1]["ref"])
    check("the main agent is marked", rep["agents"][0]["main"] and not rep["agents"][1]["main"])

    print("=== no name, ever ===")
    blob = json.dumps(rep, ensure_ascii=False)
    for p in PERSONAL:
        check("not in the report: %s" % p, p.lower() not in blob.lower())
    check("nothing from the messages table", "Hola" not in blob)

    print("=== the week, the schedule ===")
    check("ISO week of a date", R.period_of(datetime(2026, 12, 20).date()) == "2026-W51")
    check("last full week on a Monday", R.last_full_week(ts(2026, 12, 21, 10)) == "2026-W51")
    check("year boundary", R.period_of(datetime(2027, 1, 1).date()) == "2026-W53")
    d = {"install_id": "ins_" + "a" * 20, "url": "http://127.0.0.1:9",
         "enrolled_at": ts(2026, 12, 1), "consent": dict(hq.default_consent(), reports=True)}
    hq.save(inst, d)
    hq._vault()._seal(inst, hq.SECRET_KEY, "s" * 43)
    check("not before Monday 9:00", hq.report_due(inst, ts(2026, 12, 21, 8)) is None)
    check("due on Monday after 9:00", hq.report_due(inst, ts(2026, 12, 21, 10)) == period)
    check("still due later that week", hq.report_due(inst, ts(2026, 12, 24, 10)) == period)
    d["consent"]["reports"] = False
    hq.save(inst, d)
    check("never with the switch off", hq.report_due(inst, ts(2026, 12, 21, 10)) is None)
    d["consent"]["reports"] = True
    d["enrolled_at"] = ts(2026, 12, 21, 7)
    hq.save(inst, d)
    check("not for a week that ended before enrolment", hq.report_due(inst, ts(2026, 12, 21, 10)) is None)
    d["enrolled_at"] = ts(2026, 12, 1)
    hq.save(inst, d)
    r = hq.send_report(inst, period, ts(2026, 12, 21, 10))
    check("a failed send is remembered", not r["ok"] and hq.load(inst).get("last_report_try"))
    check("and not retried within the hour", hq.report_due(inst, ts(2026, 12, 21, 10) + 600) is None)
    check("but retried after it", hq.report_due(inst, ts(2026, 12, 21, 10) + 3700) == period)
    d = hq.load(inst)
    d["last_report_period"] = period
    hq.save(inst, d)
    check("never twice for the same week", hq.report_due(inst, ts(2026, 12, 24, 10)) is None)
    check("the next week comes due the next Monday", hq.report_due(inst, ts(2026, 12, 28, 10)) == "2026-W52")


if __name__ == "__main__":
    main()
