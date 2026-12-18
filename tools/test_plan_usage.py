# -*- coding: utf-8 -*-
r"""The plan gauge, before the wall.

  * the API's answer is read right, and a window whose reset has passed is empty again;
  * Anthropic is asked at most every two minutes, and a failed ask keeps the last reading;
  * the token is read from Claude Code's file and never written into ours;
  * an expired access token is "don't know", not an attempt to refresh it;
  * a routine marked «puede esperar» moves past the reset when the window is almost full -
    once, never a script, never a paused one, never one that is not due yet;
  * the bridge warns once per window, and never inside a deliberate [SILENT].

Run: python tools/test_plan_usage.py
"""

import datetime
import io
import json
import os
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), "src")
sys.path.insert(0, SRC)

import plan_usage  # noqa: E402
from wizard import cronjobs  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


ANSWER = {"five_hour": {"utilization": 68.0, "utilization_precise": 67.7,
                        "resets_at": "2026-12-18T06:50:00+00:00"},
          "seven_day": {"utilization": 72.0, "resets_at": "2026-12-22T08:00:00+00:00"},
          "seven_day_opus": None}


def test_parse():
    p = plan_usage.parse(ANSWER)
    ok(abs(p["five_hour"]["pct"] - 67.7) < 1e-9, "the precise number is used")
    ok(p["seven_day"]["pct"] == 72.0, "the week too")
    ok(p["five_hour"]["resets_at"] == datetime.datetime(2026, 12, 18, 6, 50,
                                                        tzinfo=datetime.timezone.utc).timestamp(),
       "the reset is an epoch")
    ok(plan_usage.parse({}) == {"five_hour": None, "seven_day": None}, "nothing is nothing")
    ok(plan_usage.parse(None)["five_hour"] is None, "garbage is nothing")


def test_cache_rate_limit_and_failures():
    d = tempfile.mkdtemp(prefix="olivaw-plan-")
    calls = []

    def good(cdir):
        calls.append(cdir)
        return dict(plan_usage.parse(ANSWER), ok=True)

    def bad(cdir):
        calls.append(cdir)
        return {"ok": False, "reason": "offline:URLError"}
    try:
        t0 = 1797570000.0                       # before both resets
        r = plan_usage.reading(d, None, now=t0, fetcher=good)
        ok(r["ok"] and len(calls) == 1, "the first reading asks")
        plan_usage.reading(d, None, now=t0 + 30, fetcher=good)
        ok(len(calls) == 1, "thirty seconds later it does not ask again")
        r = plan_usage.reading(d, None, now=t0 + 200, max_age=150, fetcher=bad)
        ok(len(calls) == 2, "after the gap it asks")
        ok(r["ok"] and r["five_hour"]["pct"] > 60 and r["reason"].startswith("offline"),
           "a failed ask keeps the last reading and says why")
        plan_usage.reading(d, None, now=t0 + 250, max_age=150, fetcher=bad)
        ok(len(calls) == 2, "and a failure is not retried within the gap either")
        body = io.open(os.path.join(d, plan_usage.CACHE_FILE), encoding="utf-8").read()
        ok("Bearer" not in body and "accessToken" not in body, "no token in our file")
        c = plan_usage.cached(d, None, now=t0 + 260)
        ok(c["five_hour"]["pct"] > 60, "the bridge's cached read sees it")
        late = plan_usage.cached(d, None, now=1797576600 + 10)
        ok(late["five_hour"]["pct"] == 0.0, "after the reset the window is empty again")
        ok(plan_usage.worst(c)[1] == "seven_day", "the fuller window is the week here")
        ok(plan_usage.level(95) == "high" and plan_usage.level(85) == "warn"
           and plan_usage.level(10) == "ok" and plan_usage.level(None) == "unknown", "levels")
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_token_rules():
    d = tempfile.mkdtemp(prefix="olivaw-cred-")
    try:
        path = os.path.join(d, ".credentials.json")
        ok(plan_usage.fetch(d)["reason"] == "no_login", "no file: not signed in")
        with io.open(path, "w", encoding="utf-8") as fh:
            json.dump({"claudeAiOauth": {"accessToken": "sk-x", "expiresAt": 1000}}, fh)
        ok(plan_usage.fetch(d)["reason"] == "token_expired",
           "an expired access token is not used (and not refreshed)")
        with io.open(path, "w", encoding="utf-8") as fh:
            json.dump({"claudeAiOauth": {"accessToken": "sk-x",
                                         "expiresAt": (time.time() + 3600) * 1000}}, fh)
        seen = {}

        class R(object):
            def __enter__(self):
                return io.BytesIO(json.dumps(ANSWER).encode())

            def __exit__(self, *a):
                return False

        def opener(req, timeout=0):
            seen["url"] = req.full_url
            seen["auth"] = req.get_header("Authorization")
            return R()
        got = plan_usage.fetch(d, opener=opener)
        ok(got["ok"] and got["five_hour"]["pct"] > 60, "a good token reads the gauge")
        ok(seen["url"].startswith("https://api.anthropic.com/"),
           "and the token goes only to Anthropic")
    finally:
        shutil.rmtree(d, ignore_errors=True)


def _jobs_home(jobs):
    d = tempfile.mkdtemp(prefix="olivaw-defer-")
    os.environ["HERMES_HOME"] = d
    os.makedirs(os.path.join(d, "cron"))
    with io.open(os.path.join(d, "cron", "jobs.json"), "w", encoding="utf-8") as fh:
        json.dump({"jobs": jobs}, fh)
    return d


def _iso(t):
    return datetime.datetime.fromtimestamp(t).astimezone().isoformat()


def test_routines_that_can_wait_move_past_the_reset_once():
    now = time.time()
    resets = now + 3 * 3600
    jobs = [
        {"id": "a", "name": "Digest", "olivaw_can_wait": True, "enabled": True,
         "next_run_at": _iso(now + 60), "keep": 1},
        {"id": "b", "name": "Urgente", "enabled": True, "next_run_at": _iso(now + 60)},
        {"id": "c", "name": "Script", "olivaw_can_wait": True, "no_agent": True,
         "next_run_at": _iso(now + 60)},
        {"id": "d", "name": "Pausada", "olivaw_can_wait": True, "enabled": False,
         "state": "paused", "next_run_at": _iso(now + 60)},
        {"id": "e", "name": "Mañana", "olivaw_can_wait": True,
         "next_run_at": _iso(now + 20 * 3600)},
    ]
    d = _jobs_home(jobs)
    try:
        ok(cronjobs.defer_if_busy(None, {"pct": 60.0, "resets_at": resets}, now=now) == [],
           "nothing moves while there is room")
        moved = cronjobs.defer_if_busy(None, {"pct": 93.0, "resets_at": resets}, now=now)
        ok([m["id"] for m in moved] == ["a"],
           "only the due, enabled, brain-using routine that can wait moves: %r"
           % [m["id"] for m in moved])
        data = json.load(io.open(os.path.join(d, "cron", "jobs.json"), encoding="utf-8"))
        a = data["jobs"][0]
        to = datetime.datetime.fromisoformat(a["next_run_at"]).timestamp()
        ok(abs(to - (resets + cronjobs.DEFER_AFTER_RESET_S)) < 2, "to just after the reset")
        ok(a["keep"] == 1 and a["olivaw_deferred"]["pct"] == 93, "keys kept, move recorded")
        ok(cronjobs.find(None, "a")["deferred"]["to"] == a["next_run_at"],
           "the row shows the pending move")
        ok(data["jobs"][1]["next_run_at"] == jobs[1]["next_run_at"], "the urgent one stays")
        # After the reset the window is full again: it runs anyway.
        later = to - 30
        again = cronjobs.defer_if_busy(None, {"pct": 95.0, "resets_at": later + 4 * 3600},
                                       now=later)
        ok(again == [], "a routine is moved once, then it runs")
        ok(cronjobs.set_flags(None, "b", can_wait=True)["job"]["can_wait"] is True,
           "the switch can be set")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(d, ignore_errors=True)


def test_the_bridge_warns_once_per_window():
    d = tempfile.mkdtemp(prefix="olivaw-bw-")
    os.environ["OLIVAW_INSTALL_DIR"] = d
    try:
        import claude_bridge as B
        now = time.time()
        resets = now + 7200
        with io.open(os.path.join(d, plan_usage.CACHE_FILE), "w", encoding="utf-8") as fh:
            json.dump({"default": {"at": now - 60, "five_hour": {"pct": 92.4,
                                                                  "resets_at": resets}}}, fh)
        B.ENGINE = "claude"
        B._WARNED["window"] = None
        ok(B._plan_warning("[SILENT] nada", now=now) == "", "a silent routine stays silent")
        w = B._plan_warning("Aquí está tu informe.", now=now)
        ok("92 %" in w and "5 horas" in w, "the warning says how much: %r" % w)
        ok(B._plan_warning("otra respuesta", now=now) == "", "once per window")
        B._WARNED["window"] = None
        B.ENGINE = "codex"
        ok(B._plan_warning("x", now=now) == "", "not for Codex")
        B.ENGINE = "claude"
        with io.open(os.path.join(d, plan_usage.CACHE_FILE), "w", encoding="utf-8") as fh:
            json.dump({"default": {"at": now - 60, "five_hour": {"pct": 50,
                                                                  "resets_at": resets}}}, fh)
        ok(B._plan_warning("x", now=now) == "", "nothing to say at 50 %")
    finally:
        os.environ.pop("OLIVAW_INSTALL_DIR", None)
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
