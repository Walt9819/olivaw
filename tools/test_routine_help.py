# -*- coding: utf-8 -*-
r"""A failed routine, in plain words, with the two ways out.

What matters here:

  * the failures that actually happen are named right - above all the plan limit, which
    is every failure on the machine this was written on;
  * a limit that has not reset yet does NOT offer a retry (it would fail again), and the
    reset is read relative to WHEN the run happened, not to now;
  * "Reintentar" does what ``hermes cron run`` does - the job is due now - to the right
    agent's file only, keeps every key Hermes wrote, and leaves a paused routine paused;
  * the support ticket carries the routine and its error, and not its prompt.

Run: python tools/test_routine_help.py
"""

import datetime
import io
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), "src")
sys.path.insert(0, SRC)

from wizard import cronjobs, routine_help  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


def _iso(dt):
    return dt.astimezone().isoformat()


WEEKLY = ("RuntimeError: HTTP 500: claude reported error: You've hit your weekly limit · "
          "resets 2am (America/Mexico_City)")


def test_limit_not_reset_yet_says_when_and_offers_no_retry():
    ran = datetime.datetime.now().astimezone().replace(hour=1, minute=0, second=0,
                                                       microsecond=0)
    now = ran.timestamp() + 600            # ten minutes after the run, before 2am
    w = routine_help.explain({"last_status": "error", "last_error": WEEKLY,
                              "last_run": _iso(ran)}, now=now)
    ok(w and w["kind"] == "limit", "a weekly limit is a limit")
    ok("semanal" in w["title"], "and it says which one: %r" % w["title"])
    ok(w["retry"] is False, "no retry while it has not reset")
    ok(w["retry_at"] and w["retry_at"] > now, "it says when it resets")
    ok("se libera" in w["fix"], "in words: %r" % w["fix"])


def test_limit_from_last_week_has_reset():
    ran = datetime.datetime.now().astimezone() - datetime.timedelta(days=6)
    w = routine_help.explain({"last_status": "error", "last_error": WEEKLY,
                              "last_run": _iso(ran)})
    ok(w["kind"] == "limit" and w["retry"] is True,
       "last week's limit, read relative to last week, has reset: retry is offered")


def test_the_other_failures_are_named():
    cases = {
        "auth": "HTTP 401: Unauthorized - please run /login",
        "offline": "ConnectionError: Max retries exceeded with url (getaddrinfo failed)",
        "agent_off": "ConnectionRefusedError: [WinError 10061] actively refused",
        "timeout": "TimeoutError: the run timed out after 600s",
        "delivery": "telegram: Forbidden: bot was blocked by the user",
        "script": "Traceback (most recent call last):\n  File x\nModuleNotFoundError: no",
        "unknown": "something odd",
    }
    for kind, err in cases.items():
        w = routine_help.explain({"last_status": "error", "last_error": err})
        ok(w and w["kind"] == kind, "%s is recognised (got %s)" % (kind, w and w["kind"]))
        ok(w and w["title"] and w["what"] and w["fix"], "%s has words for a person" % kind)
    ok(routine_help.explain({"last_status": "error", "last_error": "",
                             "last_delivery_error": "Bad Request: chat not found"})["kind"]
       == "delivery", "a delivery error alone is read too")


def test_a_routine_that_went_fine_has_nothing_to_explain():
    ok(routine_help.explain({"last_status": "ok", "last_error": WEEKLY}) is None, "ok is ok")
    ok(routine_help.explain({"last_status": "", "last_error": ""}) is None, "never ran")


def _home():
    d = tempfile.mkdtemp(prefix="olivaw-rh-")
    os.environ["HERMES_HOME"] = d
    jobs = [{"id": "aa11", "name": "Recap viernes", "schedule_display": "0 17 * * 5",
             "schedule": {"kind": "cron", "expr": "0 17 * * 5", "display": "0 17 * * 5"},
             "enabled": True, "state": "scheduled", "next_run_at": "2026-12-25T17:00:00-06:00",
             "last_status": "error", "last_error": "TimeoutError: timed out",
             "last_run_at": "2026-12-11T17:00:03-06:00",
             "prompt": "SECRETO: resume la semana de Ana", "mystery_key": {"keep": 1}},
            {"id": "bb22", "name": "En pausa", "enabled": False, "state": "paused",
             "last_status": "error", "last_error": "timed out"}]
    os.makedirs(os.path.join(d, "cron"))
    with io.open(os.path.join(d, "cron", "jobs.json"), "w", encoding="utf-8") as fh:
        json.dump({"jobs": jobs, "updated_at": "x"}, fh)
    other = os.path.join(d, "profiles", "ventas", "cron")
    os.makedirs(other)
    with io.open(os.path.join(other, "jobs.json"), "w", encoding="utf-8") as fh:
        json.dump({"jobs": [dict(jobs[0], next_run_at="2027-01-01T00:00:00-06:00")]}, fh)
    return d


def test_retry_makes_the_job_due_now_and_nothing_else():
    d = _home()
    try:
        before = datetime.datetime.now().astimezone()
        r = cronjobs.retry(None, "aa11")
        ok(r["ok"], "retry answers ok: %r" % r)
        data = json.load(io.open(os.path.join(d, "cron", "jobs.json"), encoding="utf-8"))
        j = data["jobs"][0]
        due = datetime.datetime.fromisoformat(j["next_run_at"])
        ok(abs((due - before).total_seconds()) < 60, "next_run_at is now")
        ok(j["mystery_key"] == {"keep": 1} and j["prompt"].startswith("SECRETO"),
           "every key Hermes wrote survives")
        ok(len(data["jobs"]) == 2, "the other job is still there")
        other = json.load(io.open(os.path.join(d, "profiles", "ventas", "cron", "jobs.json"),
                                  encoding="utf-8"))
        ok(other["jobs"][0]["next_run_at"].startswith("2027"),
           "another agent's job with the same id is untouched")
        p = cronjobs.retry(None, "bb22")
        ok(not p["ok"] and "pausa" in p["detail"], "a paused routine stays paused")
        try:
            cronjobs.retry(None, "nope")
            ok(False, "an unknown id is refused")
        except ValueError:
            ok(True, "an unknown id is refused")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(d, ignore_errors=True)


def test_rows_carry_the_explanation_and_the_ticket_carries_no_prompt():
    d = _home()
    try:
        row = cronjobs.find(None, "aa11")
        ok(row and row["why"] and row["why"]["kind"] == "timeout", "the row says why")
        t = routine_help.ticket_text("Walt", row)
        ok("Recap viernes" in t and "timed out" in t and "Walt" in t,
           "the ticket has the routine, the agent and the error")
        ok("SECRETO" not in t and "Ana" not in t, "and not the routine's prompt")
        ok(cronjobs.find(None, "zz") is None, "an unknown routine is None")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(d, ignore_errors=True)


def test_the_phone_switch_pauses_and_resumes():
    d = _home()
    try:
        calls = []

        def fake(args):
            calls.append(args)
            path = os.path.join(d, "cron", "jobs.json")
            data = json.load(io.open(path, encoding="utf-8"))
            for j in data["jobs"]:
                if j["id"] == args[2]:
                    j["enabled"] = args[1] == "resume"
                    j["state"] = "scheduled" if args[1] == "resume" else "paused"
            json.dump(data, io.open(path, "w", encoding="utf-8"))
            return {"ok": True}
        r = cronjobs.set_enabled(None, "aa11", False, runner=fake)
        ok(r["ok"] and r["job"]["enabled"] is False, "off pauses it: %r" % r)
        ok(calls[-1] == ["cron", "pause", "aa11"], "through Hermes' own pause")
        r = cronjobs.set_enabled(None, "aa11", True, runner=fake)
        ok(r["ok"] and r["job"]["enabled"] is True and calls[-1][1] == "resume", "on resumes it")
        n = len(calls)
        ok(cronjobs.set_enabled(None, "aa11", True, runner=fake)["ok"] and len(calls) == n,
           "already on: nothing to do")
        r = cronjobs.set_enabled(None, "aa11", False,
                                 runner=lambda a: {"ok": False, "err": "boom"})
        ok(not r["ok"] and "boom" in r["detail"] and r["job"]["enabled"] is True,
           "a pause that did not happen is not reported as done")
        try:
            cronjobs.set_enabled(None, "nope", False, runner=fake)
            ok(False, "unknown id refused")
        except ValueError:
            ok(True, "unknown id refused")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(d, ignore_errors=True)


def test_with_the_real_hermes_on_a_sandbox_home():
    if not shutil.which("hermes"):
        print("   (no Hermes here - skipped)")
        return
    d = _home()
    try:
        r = cronjobs.set_enabled(None, "aa11", False)
        ok(r["ok"] and r["job"]["enabled"] is False, "real Hermes pauses it: %r" % r)
        r = cronjobs.set_enabled(None, "aa11", True)
        ok(r["ok"] and r["job"]["enabled"] is True and r["job"]["next_run"],
           "and resumes it, with a next run it computed: %r" % r)
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(d, ignore_errors=True)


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
