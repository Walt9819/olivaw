# -*- coding: utf-8 -*-
r"""The owner's Monday summary.

  * it says the week in a person's words: conversations, messages, routines, the busiest
    agent by name, the change from last week, and what went wrong with what to do;
  * Monday from 9, once per week, and never when switched off;
  * the sleep goes first: running or due within the quiet margin -> the summary waits.

Run: python tools/test_weekly_summary.py
"""

import os
import shutil
import sys
import tempfile
import time
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "src"))

from wizard import selfcare, weekly_summary as W  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


REPORT = {"from": "2026-12-07", "to": "2026-12-13",
          "totals": {"sessions": 183, "messages": 11074},
          "routines": {"runs": 93, "ok": 75, "failed": 18}, "limits": {"5h": 3, "weekly": 1},
          "agents": [{"messages": 7997}, {"messages": 3077}]}


def test_compose():
    t = W.compose(REPORT, ["Chalenus", "Heraldo"], {"totals": {"messages": 7500}})
    ok("7–13 de dic" in t, "the week, in words")
    ok("183 conversaciones (11,074 mensajes)" in t and "93 rutinas" in t, "the numbers")
    ok("El que más trabajó: Chalenus" in t, "the busiest, by name")
    ok("+48 %" in t or "+47 %" in t, "the change from last week")
    ok("18 rutinas fallaron" in t and "reintentarlas" in t, "what failed, and what to do")
    ok("4 veces al límite" in t and "Puede esperar" in t, "limits, and what to do")
    quiet = W.compose({"from": "2026-12-07", "to": "2026-12-13", "totals": {},
                       "routines": {}}, [])
    ok("no tuvieron trabajo" in quiet, "an empty week is said kindly")
    one = W.compose(dict(REPORT, agents=[{"messages": 10}]), ["A"])
    ok("El que más" not in one, "no 'busiest' with a single agent")


def _monday(hour):
    d = datetime(2026, 12, 14, hour, 5)
    assert d.weekday() == 0
    return d.timestamp()


def test_when():
    d = tempfile.mkdtemp(prefix="olv-sum-")
    try:
        ok(W.due(d, _monday(8)) is None, "not before 9")
        ok(W.due(d, _monday(9)) == "2026-W50", "Monday at 9: last week")
        ok(W.due(d, _monday(9) + 86400) is None, "not on Tuesday")
        sent = []
        r = W.tick(d, lambda text: sent.append(text) or True, now=_monday(9),
                   busy=lambda now: False)
        ok(r is not None, "it ran")
        ok(r is None or r.get("period") == "2026-W50", "for last week")
        ok(len(sent) == 1, "sent once")
        W.tick(d, lambda text: sent.append(text) or True, now=_monday(10),
               busy=lambda now: False)
        ok(len(sent) == 1, "and not again that week")
        d2 = tempfile.mkdtemp(prefix="olv-sum2-")
        try:
            w = W.tick(d2, lambda text: sent.append(text) or True, now=_monday(9),
                       busy=lambda now: True)
            ok(w == {"waiting": "sleep"} and len(sent) == 1, "the sleep goes first")
            W.set_enabled(d2, False)
            ok(W.due(d2, _monday(9)) is None, "off is off")
        finally:
            shutil.rmtree(d2, ignore_errors=True)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_sleep_busy():
    now = time.time()
    iso = lambda t: datetime.fromtimestamp(t).astimezone().isoformat()  # noqa: E731
    sleep = {"name": selfcare.DAILY_NAME, "enabled": True}
    ok(W.sleep_busy(now, [dict(sleep, next_run=iso(now + 600))]), "due in 10 minutes")
    ok(W.sleep_busy(now, [dict(sleep, state="running")]), "running now")
    ok(W.sleep_busy(now, [dict(sleep, last_run=iso(now - 300))]), "just started")
    ok(not W.sleep_busy(now, [dict(sleep, next_run=iso(now + 5 * 3600),
                                   last_run=iso(now - 5 * 3600))]), "far away: go")
    ok(not W.sleep_busy(now, [{"name": "Otra", "next_run": iso(now + 60)}]),
       "other routines do not hold it")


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
