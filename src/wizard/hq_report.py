# -*- coding: utf-8 -*-
"""The weekly usage report for Olivaw HQ - phase 1: the numbers.

Counted here, on the customer's computer, from the same read-only sources the nightly
journal uses (Hermes' session register, its routine executions, Olivaw's limit history and
the gateway log's error counts). What it is for: HQ seeing how a customer actually uses
Olivaw - how much, through which channels, at what time of day, where it breaks - so it can
recommend what would help.

**What never goes in, by construction rather than by filtering:**

  * no names - not of the agents (each is a stable ``ref``, a hash of the install id and
    the agent's slug, meaningless outside this report), not of routines, not of contacts;
  * no conversation titles, no messages, no error texts - only counts;
  * no paths, no files.

The test feeds it a workspace full of personal names in every field it reads and checks
that none of them comes out.

Phase 2 adds what the agent was used FOR (categories, skills, the agent's own summary).
"""

import hashlib
import io
import json
import os
import platform
from datetime import date, datetime, timedelta

from . import agents_registry, hermes_ctl, journal

SCHEMA = 1
DAYPARTS = (("madrugada", 0, 6), ("mañana", 6, 12), ("tarde", 12, 19), ("noche", 19, 24))


# ── the week ──────────────────────────────────────────────────────────────────

def period_of(day):
    y, w, _ = day.isocalendar()
    return "%04d-W%02d" % (y, w)


def week_bounds(period):
    """(start_ts, end_ts, monday) for "AAAA-Www", local time, Monday 00:00 to Monday 00:00."""
    y, w = period.split("-W")
    monday = date.fromisocalendar(int(y), int(w), 1)
    start = datetime(monday.year, monday.month, monday.day)
    return start.timestamp(), (start + timedelta(days=7)).timestamp(), monday


def last_full_week(now_ts):
    today = date.fromtimestamp(now_ts)
    return period_of(today - timedelta(days=7))


def this_week(now_ts):
    return period_of(date.fromtimestamp(now_ts))


# ── the agents, without their names ───────────────────────────────────────────

def agents(install_dir):
    """(slug, profile, port, engine) for every agent; the main one first."""
    out = [("default", "default", agents_registry.BASE_PORT, _engine("default", install_dir))]
    for a in agents_registry.list_agents(install_dir):
        slug = a.get("slug")
        if not slug or a.get("enabled") is False:
            continue
        out.append((slug, a.get("profile") or slug, a.get("port"), _engine(slug, install_dir)))
    return out


def _engine(slug, install_dir):
    try:
        from . import usage  # noqa: PLC0415
        return usage._engine_of(slug, install_dir)
    except Exception:  # noqa: BLE001
        return "claude"


def ref(install_id, slug):
    return hashlib.sha256(("%s:%s" % (install_id, slug)).encode("utf-8")).hexdigest()[:8]


# ── counting ──────────────────────────────────────────────────────────────────

def _blank():
    return {"sessions": 0, "messages": 0, "tool_calls": 0, "tokens_in": 0, "tokens_out": 0}


def _add(into, row):
    into["sessions"] += 1
    into["messages"] += int(row.get("message_count") or 0)
    into["tool_calls"] += int(row.get("tool_call_count") or 0)
    into["tokens_in"] += int(row.get("input_tokens") or 0)
    into["tokens_out"] += int(row.get("output_tokens") or 0)


def _channel(source):
    s = str(source or "").strip().lower()
    # Hermes' own source names. api_server = the Olivaw console and the phone app;
    # subagent = work an agent handed to a helper agent; desktop = Hermes' desktop chat.
    return s if s in ("telegram", "whatsapp", "cron", "api_server", "subagent", "desktop",
                      "cli", "api", "discord", "slack", "email", "web") \
        else ("otro" if s else "desconocido")


def build(install_dir, period, install_id="", homes=None, now=None):
    """The report for one ISO week. `homes` maps profile -> Hermes home (tests)."""
    start, end, monday = week_bounds(period)
    days = [monday + timedelta(days=i) for i in range(7)]
    try:
        import usage_limits  # noqa: PLC0415
        limit_rows = usage_limits.history(install_dir, since=start)
    except Exception:  # noqa: BLE001
        limit_rows = []

    totals = _blank()
    by_channel, by_engine, dayparts = {}, {}, {k: 0 for k, _a, _b in DAYPARTS}
    active_days = set()
    rows_out = []
    routines_all = {"runs": 0, "ok": 0, "failed": 0}
    limits_all = {}
    trouble_all = {"errors": 0, "warnings": 0}

    for slug, profile, port, engine in agents(install_dir):
        home = (homes or {}).get(profile) or hermes_ctl.home(None if profile == "default"
                                                             else profile)
        a = _blank()
        a_days, a_channels = set(), set()
        for row in journal.sessions(home, start, end):
            _add(a, row)
            ch = _channel(row.get("source"))
            a_channels.add(ch)
            c = by_channel.setdefault(ch, {"sessions": 0, "messages": 0})
            c["sessions"] += 1
            c["messages"] += int(row.get("message_count") or 0)
            t = journal._epoch(row.get("started_at"))
            if t is not None:
                t = min(max(t, start), end - 1)
                d = date.fromtimestamp(t)
                a_days.add(d)
                h = datetime.fromtimestamp(t).hour
                for name, lo, hi in DAYPARTS:
                    if lo <= h < hi:
                        dayparts[name] += 1
        rt = {"runs": 0, "ok": 0, "failed": 0}
        for r in journal.routines(home, start, end):
            rt["runs"] += 1
            st = (r.get("status") or "").lower()
            if st in ("ok", "success", "succeeded", "completed", "done"):
                rt["ok"] += 1
            elif st in ("error", "failed", "failure", "timeout", "timed_out"):
                rt["failed"] += 1
        lim = {}
        for r in limit_rows:
            if r.get("port") == port and float(r.get("at", 0)) < end:
                k = str(r.get("kind") or "usage")
                lim[k] = lim.get(k, 0) + 1
        errs = {"errors": 0, "warnings": 0}
        for d in days:
            counts, _kinds = journal.log_trouble(home, d)       # counts only, never texts
            errs["errors"] += counts.get("ERROR", 0) + counts.get("CRITICAL", 0)
            errs["warnings"] += counts.get("WARNING", 0)

        for k in totals:
            totals[k] += a[k]
        e = by_engine.setdefault(engine, _blank())
        for k in e:
            e[k] += a[k]
        active_days |= a_days
        for k in routines_all:
            routines_all[k] += rt[k]
        for k, n in lim.items():
            limits_all[k] = limits_all.get(k, 0) + n
        for k in trouble_all:
            trouble_all[k] += errs[k]
        rows_out.append(dict(a, ref=ref(install_id, slug), main=slug == "default",
                             engine=engine, active_days=len(a_days),
                             channels=sorted(a_channels), routines=rt, limits=lim,
                             errors=errs["errors"], warnings=errs["warnings"]))

    active = [r for r in rows_out if r["sessions"]]
    return {
        "schema": SCHEMA, "period": period,
        "from": monday.isoformat(), "to": (monday + timedelta(days=6)).isoformat(),
        "olivaw": {"version": _version(install_dir), "os": platform.system()[:32]},
        "totals": dict(totals, agents=len(rows_out), active_agents=len(active),
                       active_days=len(active_days)),
        "by_channel": by_channel, "by_engine": by_engine, "by_daypart": dayparts,
        "routines": routines_all, "limits": limits_all, "trouble": trouble_all,
        "features": _features(install_dir),
        "agents": rows_out,
    }


def _features(install_dir):
    out = {"github_backup_agents": 0, "phones_paired": 0}
    try:
        from . import github_backup  # noqa: PLC0415
        out["github_backup_agents"] = sum(
            1 for r in (github_backup.load(install_dir).get("agents") or {}).values()
            if r.get("enabled"))
    except Exception:  # noqa: BLE001
        pass
    try:
        from . import pairing  # noqa: PLC0415
        out["phones_paired"] = len((pairing.devices(install_dir) or {}).get("devices") or [])
    except Exception:  # noqa: BLE001
        pass
    return out


def _version(install_dir):
    try:
        with io.open(os.path.join(install_dir, "VERSION"), encoding="utf-8") as fh:
            return fh.read().strip()[:32]
    except OSError:
        return ""


def text(report):
    return json.dumps(report, ensure_ascii=False, indent=1)
