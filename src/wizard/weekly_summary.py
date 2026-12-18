# -*- coding: utf-8 -*-
r"""The owner's own weekly summary: what their agents did for them last week.

HQ already gets a weekly report (hq_report.py). The owner, who is the one paying for
Olivaw, got nothing. This is the same counting, said to them, in their language, on
Monday morning: "your agents answered 180 messages and ran 40 routines". It is the
weekly proof that Olivaw is working - and the place to say, once, what went wrong and the
one thing to do about it.

When
----
Monday from 9:00, on Telegram (the owner's own chat, through the supervisor) and in the
console. **The nightly consolidation and the weekly retrospective come first** (the owner
asked for exactly that): if one of them is running, or due within the next
``QUIET_AROUND_S``, the summary waits and is tried again on the next loop - the agent's
sleep is never moved for it.

What it says
------------
Counts only, from the same read-only sources as the HQ report: conversations, messages,
routine runs and failures, limit hits, the busiest agent by name (it is the owner's own
agent, on the owner's own screen), and the change from the week before. Never a message,
a title or a contact.

Off with ``weekly_summary: false`` in updater.config.json (the console's switch).
"""

import io
import json
import os
import time
from datetime import date, datetime, timedelta

from . import agents_registry, cronjobs, hq_report, selfcare

SEND_HOUR = 9
SEND_WEEKDAY = 0                 # Monday
QUIET_AROUND_S = 45 * 60
STATE = "weekly_summary.json"

_MONTHS = ("ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic")


def _path(install_dir):
    return os.path.join(install_dir, STATE)


def load(install_dir):
    try:
        with io.open(_path(install_dir), encoding="utf-8") as fh:
            d = json.load(fh)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(install_dir, data):
    tmp = _path(install_dir) + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, _path(install_dir))


def enabled(install_dir):
    try:
        with io.open(os.path.join(install_dir, "updater.config.json"), encoding="utf-8") as fh:
            return (json.load(fh) or {}).get("weekly_summary", True) is not False
    except (OSError, ValueError):
        return True


def set_enabled(install_dir, on):
    path = os.path.join(install_dir, "updater.config.json")
    try:
        with io.open(path, encoding="utf-8") as fh:
            cfg = json.load(fh) or {}
    except (OSError, ValueError):
        cfg = {}
    cfg["weekly_summary"] = bool(on)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, path)
    return {"ok": True, "on": bool(on)}


# ── the words ─────────────────────────────────────────────────────────────────────

def _n(x):
    return "{:,}".format(int(x or 0))


def _names(install_dir):
    """Agent names in hq_report.agents() order (the main one first)."""
    reg = {a.get("slug"): a.get("name") or a.get("slug")
           for a in agents_registry.list_agents(install_dir)}
    try:
        import intercom  # noqa: PLC0415 - the one place the main agent's own name lives
        for a in intercom.roster(install_dir):
            if a.get("slug") == "default" and a.get("name"):
                reg["default"] = a["name"]
    except Exception:  # noqa: BLE001
        pass
    out = []
    for slug, _p, _port, _e in hq_report.agents(install_dir):
        out.append(reg.get(slug) or ("tu agente principal" if slug == "default" else slug))
    return out


def compose(report, names, previous=None):
    """The message. ``report`` is hq_report.build()'s dict for the week."""
    t = report.get("totals") or {}
    mon = date.fromisoformat(report["from"])
    sun = date.fromisoformat(report["to"])
    span = ("%d–%d de %s" % (mon.day, sun.day, _MONTHS[sun.month - 1]) if mon.month == sun.month
            else "%d %s – %d %s" % (mon.day, _MONTHS[mon.month - 1], sun.day,
                                    _MONTHS[sun.month - 1]))
    rt = report.get("routines") or {}
    lines = ["📊 Tu semana con Olivaw (%s)" % span, ""]
    if not t.get("sessions") and not rt.get("runs"):
        lines.append("Tus agentes no tuvieron trabajo esta semana. Escríbeles cuando quieras: "
                     "también pueden encargarse solos de tareas que se repiten.")
        return "\n".join(lines)
    lines.append("Tus agentes atendieron %s conversaciones (%s mensajes)%s."
                 % (_n(t.get("sessions")), _n(t.get("messages")),
                    (" y corrieron %s rutinas por su cuenta" % _n(rt.get("runs")))
                    if rt.get("runs") else ""))
    rows = report.get("agents") or []
    if len([r for r in rows if r.get("messages")]) > 1:
        best = max(range(len(rows)), key=lambda i: rows[i].get("messages") or 0)
        if best < len(names):
            lines.append("El que más trabajó: %s (%s mensajes)."
                         % (names[best], _n(rows[best].get("messages"))))
    if previous and (previous.get("totals") or {}).get("messages"):
        before = previous["totals"]["messages"]
        ch = (float(t.get("messages") or 0) - before) / before * 100
        if abs(ch) >= 10:
            lines.append("%s que la semana anterior (%+d %%)."
                         % ("Más trabajo" if ch > 0 else "Menos trabajo", round(ch)))
    if rt.get("failed"):
        lines.append("")
        lines.append("⚠️ %s %s. En Olivaw → Inicio te digo qué pasó y puedes reintentarlas "
                     "con un clic." % (_n(rt["failed"]), "rutina falló" if rt["failed"] == 1
                                       else "rutinas fallaron"))
    lim = report.get("limits") or {}
    hits = sum(lim.values())
    if hits:
        lines.append("⏸️ Llegaste %s al límite de tu plan. Marca «Puede esperar» en las "
                     "rutinas que no corren prisa y Olivaw las mueve solo."
                     % ("una vez" if hits == 1 else "%d veces" % hits))
    return "\n".join(lines)


# ── when ──────────────────────────────────────────────────────────────────────────

def _epoch(iso):
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return None


def sleep_busy(now=None, jobs=None):
    """Is the agent's sleep (or its weekly retrospective) running, or about to?"""
    now = time.time() if now is None else now
    if jobs is None:
        jobs = cronjobs.list_jobs(None).get("jobs") or []
    for j in jobs:
        if j.get("name") not in (selfcare.DAILY_NAME, selfcare.WEEKLY_NAME):
            continue
        if not j.get("enabled", True):
            continue
        if str(j.get("state") or "").lower() == "running":
            return True
        for t in (_epoch(j.get("next_run")), _epoch(j.get("last_run"))):
            if t is not None and abs(t - now) < QUIET_AROUND_S:
                return True
    return False


def due(install_dir, now=None):
    """The week to summarise, if it is time and it has not been sent; else None."""
    now = time.time() if now is None else now
    d = datetime.fromtimestamp(now)
    if d.weekday() != SEND_WEEKDAY or d.hour < SEND_HOUR or not enabled(install_dir):
        return None
    period = hq_report.last_full_week(now)
    return None if load(install_dir).get("period") == period else period


def make(install_dir, period):
    report = hq_report.build(install_dir, period)
    y, w = period.split("-W")
    prev_monday = date.fromisocalendar(int(y), int(w), 1) - timedelta(days=7)
    try:
        previous = hq_report.build(install_dir, hq_report.period_of(prev_monday))
    except Exception:  # noqa: BLE001
        previous = None
    text = compose(report, _names(install_dir), previous)
    return {"period": period, "text": text, "made_at": time.time(),
            "numbers": {"sessions": report["totals"].get("sessions"),
                        "messages": report["totals"].get("messages"),
                        "routines": report.get("routines"), "limits": report.get("limits")}}


def tick(install_dir, send, now=None, busy=None):
    """The supervisor's call. Sends at most once a week; returns what it did."""
    period = due(install_dir, now)
    if not period:
        return None
    if (busy or sleep_busy)(now):
        return {"waiting": "sleep"}
    s = make(install_dir, period)
    sent = False
    try:
        sent = bool(send(s["text"]))
    except Exception:  # noqa: BLE001
        sent = False
    s["sent"] = sent
    _save(install_dir, s)
    return s
