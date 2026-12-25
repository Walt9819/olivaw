# -*- coding: utf-8 -*-
r"""What is going on, across every agent: conversations in motion, and what the routines
produced - kept apart, because they are read differently.

Two questions the owner kept having to answer by opening agents one at a time:

  * **"Is anyone working on something right now, and is there anything new for me?"**
    `inbox()` lists the recent conversations of every agent, on every channel (Telegram,
    WhatsApp, the phone, the console), newest activity first, each marked WORKING when
    the agent still owes an answer. Routine runs and an agent's own sub-tasks are left
    out on purpose: they are not conversations, and mixed in they buried the ones that
    were.
  * **"What did my routines say, and how has it changed?"** `routines()` lists every
    routine that has produced something, `runs()` its history, `run()` one result. Hermes
    keeps each run as a Markdown file (`cron/output/<job>/<time>.md`); reading them here
    means the phone and the console show the same thing Telegram received, and keep it
    after the chat has scrolled away - side by side when two runs are compared.

Everything is read-only: Hermes' session register and message table (opened read-only,
the same way the nightly journal reads them) and the routine output files. Nothing here
starts, changes or deletes anything.
"""

import io
import json
import os
import re
import sqlite3
import time

WORKING_S = 15 * 60          # an unanswered message older than this is not "working"
INBOX_DAYS = 14
NOT_CONVERSATIONS = ("cron", "subagent")
CHANNEL_ES = {"telegram": "Telegram", "whatsapp": "WhatsApp", "api_server": "Olivaw",
              "cli": "Terminal", "desktop": "Olivaw", "webhook": "Webhook",
              "slack": "Slack", "email": "Correo", "discord": "Discord"}

JOB_RE = re.compile(r"^[0-9a-f]{6,32}$")
RUN_RE = re.compile(r"^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.md$")
_SECTION = re.compile(r"^## (Response|Output|Error)\s*$", re.M)


def _ro(path):
    con = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True, timeout=5)
    con.row_factory = sqlite3.Row
    return con


def _preview(text, n=160):
    s = str(text or "")
    if s.lstrip().startswith(("{", "[")):          # a tool payload, not something said
        return ""
    s = re.sub(r"[*_`#>|]+", "", s)
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1] + "…"


def _peer(text):
    try:
        from . import talk  # noqa: PLC0415 - the one place that knows the envelope
        return talk.peer_message(text)
    except Exception:  # noqa: BLE001
        return None


# ── conversations ────────────────────────────────────────────────────────────────

def _agent_inbox(agent, home, now, days, limit, before=None):
    path = os.path.join(home, "state.db")
    if not os.path.isfile(path):
        return []
    out = []
    try:
        con = _ro(path)
        cols = {r[1] for r in con.execute("pragma table_info(sessions)")}
        arch = "and coalesce(s.archived, 0) = 0" if "archived" in cols else ""
        who = "s.display_name" if "display_name" in cols else "null"
        rows = con.execute(
            "select s.id, s.source, s.title, s.started_at, s.ended_at, s.message_count, "
            "%s as who, m.role as last_role, m.timestamp as last_at, m.tool_calls as tc "
            "from sessions s join messages m on m.id = (select id from messages "
            "where session_id = s.id order by timestamp desc, id desc limit 1) "
            "where s.source not in (%s) %s and (s.started_at > ? or s.ended_at is null) "
            "and m.timestamp < ? order by m.timestamp desc limit ?"
            % (who, ",".join("?" * len(NOT_CONVERSATIONS)), arch),
            NOT_CONVERSATIONS + (now - days * 86400,
                                 before if before else now + 86400, limit)).fetchall()
        for r in rows:
            last_at = float(r["last_at"] or r["started_at"] or 0)
            working = (r["ended_at"] is None and now - last_at < WORKING_S and
                       (r["last_role"] in ("user", "tool") or
                        (r["last_role"] == "assistant" and r["tc"])))
            # What to show: while it works, what was asked; afterwards, the answer.
            want = ("user",) if working else ("assistant",)
            said = con.execute(
                "select content from messages where session_id = ? and role in (%s) and "
                "content is not null and content != '' order by timestamp desc, id desc "
                "limit 3" % ",".join("?" * len(want)), (r["id"],) + want).fetchall()
            preview = next((p for p in (_preview(x["content"]) for x in said) if p), "")
            asked = con.execute(
                "select content from messages where session_id = ? and role = 'user' "
                "and content is not null order by timestamp, id limit 1",
                (r["id"],)).fetchone()
            channel = CHANNEL_ES.get(r["source"] or "", r["source"] or "")
            who_ = r["who"] or ""
            first = asked["content"] if asked else ""
            # Another agent writing in (intercom): its envelope is instructions for the
            # model, not a title for a person. Name the agent and keep its message.
            peer = _peer(first)
            if peer:
                channel, who_, first = "Entre agentes", peer[0], peer[1]
            out.append({
                "agent": agent.get("slug"), "agent_name": agent.get("name") or agent.get("slug"),
                "session_id": r["id"], "channel": r["source"] or "",
                "channel_name": channel, "who": who_,
                "title": r["title"] or _preview(first, 70) or "Conversación",
                "preview": preview, "last_at": last_at, "last_role": r["last_role"] or "",
                "messages": int(r["message_count"] or 0), "working": bool(working),
            })
        con.close()
    except sqlite3.Error:
        return out
    return out


def inbox(roster, home_of, now=None, days=INBOX_DAYS, limit=15, before=None):
    """One page of recent conversations of every agent, newest activity first.

    The first page (no `before`) puts WORKING ones first, so the phone can show them and
    count them for its badge from one small request. Later pages are plain newest-first,
    older than `before` (the `next` cursor of the page before): an agent with hundreds of
    conversations is never read whole just to draw a screen. `home_of(profile)` gives an
    agent's Hermes home."""
    now = time.time() if now is None else now
    limit = max(1, min(int(limit or 15), 60))
    try:
        before = float(before) if before else None
    except (TypeError, ValueError):
        before = None
    rows = []
    for a in roster or []:
        rows.extend(_agent_inbox(a, home_of(a.get("profile") or a.get("slug")), now, days,
                                 limit + 1, before))
    rows.sort(key=lambda r: -r["last_at"])
    more = len(rows) > limit
    page = rows[:limit]
    if before is None:
        # Working ones may be older than the newest `limit`: they still lead the first page.
        working = [r for r in rows if r["working"] and r not in page]
        page = [r for r in working + page if r["working"]] + \
            [r for r in page if not r["working"]]
    nxt = min((r["last_at"] for r in rows[:limit]), default=None) if more else None
    return {"ok": True, "working": sum(1 for r in page if r["working"]),
            "conversations": page, "more": more, "next": nxt, "now": now}


# ── routine results ──────────────────────────────────────────────────────────────

def _jobs(home):
    try:
        with io.open(os.path.join(home, "cron", "jobs.json"), encoding="utf-8-sig") as fh:
            data = json.load(fh)
        jobs = data if isinstance(data, list) else data.get("jobs", [])
        return {j["id"]: j for j in jobs if isinstance(j, dict) and j.get("id")}
    except (OSError, ValueError, AttributeError):
        return {}


def _at(name):
    """'2026-12-24_11-01-33.md' -> epoch (local time)."""
    try:
        return time.mktime(time.strptime(name[:19], "%Y-%m-%d_%H-%M-%S"))
    except ValueError:
        return 0.0


def parse(text):
    """One run's file -> {name, failed, silent, body, section}."""
    text = text or ""
    first = text.split("\n", 1)[0]
    name = re.sub(r"^#\s*Cron Job:\s*", "", first).strip()
    failed = name.endswith("(FAILED)")
    name = re.sub(r"\s*\(FAILED\)\s*$", "", name)
    m = _SECTION.search(text)
    body = text[m.end():].strip() if m else ""
    section = m.group(1).lower() if m else ""
    if section == "error":
        failed = True
    # A script routine with nothing to say writes "**Status:** silent (empty output)".
    quiet = bool(re.search(r"^\*\*Status:\*\*\s*silent", text[:2000], re.M | re.I))
    return {"name": name, "failed": failed, "silent": body.strip() == "[SILENT]" or
            (quiet and not body.strip()),
            "body": body, "section": section}


def _read(path, limit=None):
    try:
        with io.open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read(limit) if limit else fh.read()
    except OSError:
        return ""


def _out_dir(home, job=""):
    return os.path.join(home, "cron", "output", job) if job else os.path.join(home, "cron",
                                                                               "output")


def routines(roster, home_of):
    """Every routine that has produced something, per agent, newest result first."""
    out = []
    for a in roster or []:
        home = home_of(a.get("profile") or a.get("slug"))
        base = _out_dir(home)
        jobs = _jobs(home)
        try:
            dirs = [d for d in os.listdir(base) if JOB_RE.match(d)]
        except OSError:
            continue
        for d in dirs:
            try:
                files = sorted(f for f in os.listdir(os.path.join(base, d)) if RUN_RE.match(f))
            except OSError:
                continue
            if not files:
                continue
            last = parse(_read(os.path.join(base, d, files[-1]), 20000))
            job = jobs.get(d) or {}
            sch = job.get("schedule")
            out.append({
                "agent": a.get("slug"), "agent_name": a.get("name") or a.get("slug"),
                "profile": a.get("profile") or a.get("slug"), "job": d,
                "name": job.get("name") or last["name"] or d,
                "schedule": job.get("schedule_display") or (
                    sch.get("display") if isinstance(sch, dict) else "") or "",
                "active": bool(job) and job.get("enabled", True) is not False,
                "runs": len(files), "last_at": _at(files[-1]),
                "last_failed": last["failed"], "last_silent": last["silent"],
                "excerpt": _preview(last["body"], 180),
            })
    out.sort(key=lambda r: -r["last_at"])
    return {"ok": True, "routines": out}


def runs(home, job, limit=20, before=""):
    """One routine's history, newest first: when, how it went, the start of what it said."""
    if not JOB_RE.match(job or ""):
        raise ValueError("Rutina no válida.")
    try:
        files = sorted((f for f in os.listdir(_out_dir(home, job)) if RUN_RE.match(f)),
                       reverse=True)
    except OSError:
        files = []
    if before:
        files = [f for f in files if f < before]
    limit = max(1, min(int(limit or 20), 100))
    page = files[:limit]
    rows = []
    for f in page:
        p = parse(_read(os.path.join(_out_dir(home, job), f), 40000))
        rows.append({"file": f, "at": _at(f), "failed": p["failed"], "silent": p["silent"],
                     "excerpt": _preview(p["body"], 240)})
    return {"ok": True, "job": job, "runs": rows, "more": len(files) > limit,
            "name": (parse(_read(os.path.join(_out_dir(home, job), page[0]), 2000))["name"]
                     if page else job)}


def run(home, job, name):
    """One result, in full (the Markdown the routine produced; its prompt is left out)."""
    if not JOB_RE.match(job or "") or not RUN_RE.match(name or ""):
        raise ValueError("Resultado no válido.")
    path = os.path.join(_out_dir(home, job), name)
    if not os.path.isfile(path):
        return {"ok": False, "detail": "Ese resultado ya no está en la computadora."}
    p = parse(_read(path))
    return {"ok": True, "job": job, "file": name, "at": _at(name), "name": p["name"],
            "failed": p["failed"], "silent": p["silent"], "markdown": p["body"][:200000]}
