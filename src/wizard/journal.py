# -*- coding: utf-8 -*-
r"""What an agent did today, written down every night - and not one word of what was said.

The owner asked for a nightly log in the agent's GitHub repository, and chose, of three
options, the ACTIVITY journal: what it worked on, the routines it ran, its errors, the
usage-limit pauses, the tokens it spent - "but no message text". This module is where that
choice is enforced, so it is written to be read by somebody checking that promise:

  * the conversation tables are never opened. The journal is built from the session
    REGISTER (when, where, how many messages and actions, the title Hermes gave it, how it
    ended), the routine runs, the bridge's record of limits, and the gateway log's
    warning lines - the same structure-and-level filter the console uses to show a log;
  * a session's title is the one piece that is derived from content - "what it worked on"
    is that title - so it is kept, trimmed and stripped of anything token-shaped. Names of
    the people it talked to are NOT: a customer's name in a repository is not "activity";
  * nothing is read from the workspace here. The files are the backup's business, and the
    backup counts them; this only reports the count it is given.

The page is Markdown in Spanish, one per day, in ``.olivaw/diario/AAAA-MM-DD.md`` inside the
workspace - Olivaw's own folder there - so it travels with the files in the same commit.
"""

import io
import json
import os
import re
import sqlite3
import time
from datetime import datetime, timedelta

from . import hermes_ctl

JOURNAL_DIR = os.path.join(".olivaw", "diario")

_DIAS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")
_MESES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
          "septiembre", "octubre", "noviembre", "diciembre")
_TOKENISH = re.compile(r"\b\d{6,12}:[A-Za-z0-9_-]{30,}|\b(?:sk|ghp|gho|github_pat|xox[bp])"
                       r"[-_][A-Za-z0-9_-]{16,}")
_SOURCE = {"telegram": "Telegram", "whatsapp": "WhatsApp", "api_server": "esta pantalla",
           "cron": "tareas programadas", "subagent": "subtareas", "cli": "terminal",
           "email": "correo", "slack": "Slack", "webhook": "webhooks"}
_LIMIT_KIND = {"5h": "el límite de 5 horas", "weekly": "el límite semanal",
               "daily": "el límite diario", "usage": "el límite de uso"}


def _clean(text, n=110):
    t = _TOKENISH.sub("«dato oculto»", " ".join(str(text or "").split()))
    return (t[:n - 1] + "…") if len(t) > n else t


def _ro(path):
    """Read-only, so a journal can never be the thing that corrupts Hermes' database."""
    return sqlite3.connect("file:%s?mode=ro" % path.replace(os.sep, "/"), uri=True, timeout=5)


def _epoch(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return datetime.fromisoformat(str(v)).timestamp()
    except ValueError:
        return None


def day_bounds(day):
    """Local midnight to midnight for a date (datetime.date or 'AAAA-MM-DD')."""
    if isinstance(day, str):
        day = datetime.strptime(day, "%Y-%m-%d").date()
    start = datetime(day.year, day.month, day.day)
    return start.timestamp(), (start + timedelta(days=1)).timestamp(), day


# ── the sources ───────────────────────────────────────────────────────────────

def sessions(home, start, end):
    """The session register for the day. Never the messages table."""
    path = os.path.join(home, "state.db")
    if not os.path.isfile(path):
        return []
    try:
        con = _ro(path)
        cols = {r[1] for r in con.execute("pragma table_info(sessions)")}
        want = [c for c in ("source", "chat_type", "started_at", "ended_at", "message_count",
                            "tool_call_count", "input_tokens", "output_tokens",
                            "estimated_cost_usd", "title", "end_reason") if c in cols]
        rows = con.execute(
            "select %s from sessions where started_at < ? and coalesce(ended_at, started_at) >= ?"
            % ", ".join(want), (end, start)).fetchall()
        con.close()
    except sqlite3.Error:
        return []
    return [dict(zip(want, r)) for r in rows]


def routines(home, start, end):
    """Routine runs that started today, with the job's name from jobs.json."""
    names = {}
    try:
        with io.open(os.path.join(home, "cron", "jobs.json"), encoding="utf-8") as fh:
            data = json.load(fh)
        for j in (data if isinstance(data, list) else data.get("jobs", [])):
            if isinstance(j, dict) and j.get("id"):
                names[j["id"]] = j.get("name") or j["id"]
    except (OSError, ValueError, AttributeError):
        pass
    path = os.path.join(home, "cron", "executions.db")
    if not os.path.isfile(path):
        return []
    out = []
    try:
        con = _ro(path)
        for job_id, status, started, finished, error in con.execute(
                "select job_id, status, started_at, finished_at, error from executions"):
            t = _epoch(started)
            if t is None or not (start <= t < end):
                continue
            out.append({"name": names.get(job_id, job_id), "status": status or "",
                        "at": t, "error": _clean(error, 160) if error else ""})
        con.close()
    except sqlite3.Error:
        return out
    return sorted(out, key=lambda r: r["at"])


def limits(install_dir, port, start, end):
    try:
        import usage_limits  # noqa: PLC0415
    except ImportError:
        return []
    return [r for r in usage_limits.history(install_dir, since=start)
            if r.get("port") == port and float(r.get("at", 0)) < end]


_LOG_LINE = re.compile(r"^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)[,.]?\d* +(WARNING|ERROR|CRITICAL)"
                       r" +([\w.\[\]_-]+): +(.*)$")


def log_trouble(home, day):
    """Warnings and errors from the gateway log, the console's filter: shape and level."""
    path = os.path.join(home, "logs", "gateway.log")
    stamp = day.strftime("%Y-%m-%d")
    counts, kinds = {"WARNING": 0, "ERROR": 0, "CRITICAL": 0}, {}
    try:
        size = os.path.getsize(path)
        with io.open(path, encoding="utf-8", errors="replace") as fh:
            if size > 4_000_000:
                fh.seek(size - 4_000_000)
            for line in fh:
                m = _LOG_LINE.match(line.strip())
                if not m or m.group(1) != stamp:
                    continue
                counts[m.group(3)] += 1
                if m.group(3) != "WARNING":
                    key = _clean(re.sub(r"\d+", "N", m.group(5)), 90)
                    kinds[key] = kinds.get(key, 0) + 1
    except OSError:
        pass
    top = sorted(kinds.items(), key=lambda kv: -kv[1])[:3]
    return counts, top


# ── the page ──────────────────────────────────────────────────────────────────

def _fecha(day):
    return "%s %d de %s de %d" % (_DIAS[day.weekday()], day.day, _MESES[day.month - 1], day.year)


def _hora(t):
    return datetime.fromtimestamp(t).strftime("%H:%M")


def _num(n):
    n = int(n or 0)
    if n >= 1_000_000:
        return "%.1f M" % (n / 1e6)
    if n >= 10_000:
        return "%d mil" % round(n / 1000)
    return "{:,}".format(n).replace(",", " ")


def build(name, home, day, install_dir=None, port=None, files=None):
    """The day's page, as Markdown. `files` is the backup's own count of what changed."""
    start, end, day = day_bounds(day)
    ss = sessions(home, start, end)
    rr = routines(home, start, end)
    ll = limits(install_dir, port, start, end) if (install_dir and port) else []
    counts, top = log_trouble(home, day)

    out = ["# Diario de %s — %s" % (name, _fecha(day)), "",
           "> Lo escribe Olivaw cada noche. Dice **qué hizo** el agente, no lo que se habló: "
           "ningún mensaje se copia aquí.", ""]

    convo = [s for s in ss if s.get("source") not in ("cron", "subagent")]
    out.append("## Conversaciones")
    if not ss:
        out.append("- Hoy no tuvo actividad.")
    else:
        by = {}
        for s in ss:
            k = _SOURCE.get(s.get("source"), s.get("source") or "otro")
            by[k] = by.get(k, 0) + 1
        msgs = sum(int(s.get("message_count") or 0) for s in ss)
        acts = sum(int(s.get("tool_call_count") or 0) for s in ss)
        out.append("- %d sesiones (%s), %s mensajes y %s acciones."
                   % (len(ss), ", ".join("%s %d" % kv for kv in sorted(by.items())),
                      _num(msgs), _num(acts)))
        titled = [s for s in convo if s.get("title")]
        if titled:
            out.append("- En qué trabajó:")
            for s in sorted(titled, key=lambda s: s.get("started_at") or 0)[:25]:
                out.append("  - %s — %s, %s mensajes (desde las %s)"
                           % (_clean(s["title"]),
                              _SOURCE.get(s.get("source"), s.get("source") or ""),
                              _num(s.get("message_count")), _hora(s["started_at"])))
    out.append("")

    out.append("## Tareas programadas")
    if not rr:
        out.append("- Ninguna corrió hoy.")
    for r in rr:
        ok = r["status"] in ("completed", "success", "ok", "done")
        out.append("- %s %s (%s)%s" % ("✅" if ok else "❌", _clean(r["name"], 80), _hora(r["at"]),
                                       "" if ok else " — %s" % (r["error"] or r["status"])))
    out.append("")

    if ll:
        out.append("## Pausas por límite de uso")
        for r in ll:
            out.append("- %s — %s; se reinició a las %s."
                       % (_hora(r["at"]), _LIMIT_KIND.get(r.get("kind"), "el límite de uso"),
                          _hora(float(r.get("resets_at") or r["at"]))))
        out.append("")

    tin = sum(int(s.get("input_tokens") or 0) for s in ss)
    tout = sum(int(s.get("output_tokens") or 0) for s in ss)
    out.append("## Uso")
    out.append("- %s tokens de entrada, %s de salida." % (_num(tin), _num(tout)))
    out.append("")

    out.append("## Salud del motor")
    if not (counts["ERROR"] or counts["CRITICAL"] or counts["WARNING"]):
        out.append("- Sin avisos.")
    else:
        out.append("- %d errores y %d avisos en su registro." %
                   (counts["ERROR"] + counts["CRITICAL"], counts["WARNING"]))
        for k, n in top:
            out.append("  - %s (×%d)" % (k, n))
    out.append("")

    if files:
        out.append("## Archivos")
        out.append("- %d nuevos, %d modificados, %d borrados."
                   % (files.get("added", 0), files.get("modified", 0), files.get("deleted", 0)))
        n = int(files.get("skipped") or 0)
        if n == 1:
            out.append("- No se subió 1 archivo demasiado grande para GitHub (más de 50 MB).")
        elif n:
            out.append("- No se subieron %d archivos demasiado grandes para GitHub (más de "
                       "50 MB)." % n)
        out.append("")
    return "\n".join(out)


def path_for(workspace, day):
    return os.path.join(workspace, JOURNAL_DIR, "%s.md" % day.strftime("%Y-%m-%d"))


def write(name, profile, workspace, day, install_dir=None, port=None, files=None, home=None):
    """Write the page into the workspace. Returns its path."""
    home = home or hermes_ctl.home(None if profile in (None, "default") else profile)
    start, end, day = day_bounds(day)
    text = build(name, home, day, install_dir, port, files)
    path = path_for(workspace, day)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text + "\n")
    return path
