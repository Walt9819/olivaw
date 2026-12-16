# -*- coding: utf-8 -*-
r"""When the brain's plan runs out: what it said, when it comes back, and who knows about it.

The case this exists for, read off this machine's own bridge log::

    You've hit your 5-hour limit · resets 10:30pm (America/Mexico_City)
    You've hit your session limit · resets 7:10pm (America/Mexico_City)
    You've hit your weekly limit · resets Dec 15, 2am (America/Mexico_City)

Hundreds of times. The bridge treated each one as an ordinary error, retried it on the
fallback model - which is the same account and the same limit - and returned a 500; Hermes
retried that; one weekly limit was asked 189 times. The owner got a generic failure in
English and had to come back hours later and type "continúa".

This module is the one reader of those messages, shared by the bridge (which sees them), the
plugin inside the gateway (which knows which chat was waiting), and the console. It knows:

  * the WORDING - Claude Code's, verbatim from the log above, and Codex's, from its source
    ("try again in 2 days 4 hours", "try again at 5:09 PM") since Codex is not installed
    here to capture it from;
  * the TIME - the reset is given in the account's own timezone, as a clock time with an
    optional date. A clock time that has already passed today means tomorrow;
  * and WHO - a small state file in the install directory, keyed by the bridge's port, so
    the console and the gateway can see the pause without asking the brain again.

A message that says "limit" but carries no time it can read still counts: the pause is
estimated at thirty minutes and marked so, and the next real attempt settles it.
"""

import io
import json
import os
import re
import time
from datetime import datetime, timedelta

STATE_FILE = "limits.json"
HISTORY_FILE = "limits_history.jsonl"
ESTIMATE_S = 30 * 60
# Wait this long past the announced reset before trying again: the clock on the provider's
# side and this one are not the same clock, and a retry one second early is a wasted turn.
GRACE_S = 90

_MONTHS = {m: i for i, m in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}

# Claude Code. "· resets" with the middle dot, but any separator is accepted.
_CLAUDE = re.compile(
    r"hit your (?P<kind>[\w-]+(?: [\w-]+)?) limit\W{0,6}resets?\s+"
    r"(?:(?P<mon>[A-Za-z]{3})[a-z]*\.? (?P<day>\d{1,2})(?:st|nd|rd|th)?,?\s+)?"
    r"(?P<hour>\d{1,2})(?::(?P<min>\d{2}))?\s*(?P<ampm>[ap]\.?m\.?)"
    r"(?:\s*\((?P<tz>[A-Za-z_]+/[A-Za-z_/+-]+|UTC)\))?", re.I)
# Older Claude Code builds: "Claude AI usage limit reached|1734567890".
_CLAUDE_EPOCH = re.compile(r"usage limit reached\|(?P<epoch>\d{9,11})", re.I)
# Codex: "...hit your usage limit... try again in 2 days 4 hours 3 minutes."
_CODEX_IN = re.compile(r"try again in\s+(?P<span>(?:\d+\s*(?:days?|hours?|minutes?|mins?|"
                       r"seconds?|secs?|[dhms])\b[\s,and]*)+)", re.I)
# ...or "...try again at 5:09 PM" / "at Dec 18, 2026 5:09 PM" / "at Dec 18th, 2026 5:09 PM".
_CODEX_AT = re.compile(
    r"try again at\s+(?:(?P<mon>[A-Za-z]{3})[a-z]*\.? (?P<day>\d{1,2})(?:st|nd|rd|th)?,?"
    r"(?:\s+(?P<year>\d{4}))?,?\s+)?(?P<hour>\d{1,2}):(?P<min>\d{2})\s*(?P<ampm>[ap]\.?m\.?)", re.I)
_ANY_LIMIT = re.compile(r"hit your [\w -]{0,20}limit|usage limit (?:reached|exceeded)|"
                        r"usage_limit_reached", re.I)


def _tz(name):
    """A tzinfo for `name`, or None (then the machine's local time is used)."""
    if not name:
        return None
    try:
        from zoneinfo import ZoneInfo  # noqa: PLC0415
        return ZoneInfo(name)
    except Exception:  # noqa: BLE001
        # No tzdata on this Python. The account's timezone is, in every case seen, this
        # machine's own, so local time is the right fallback rather than a wrong guess.
        return None


def _now_in(tz, now):
    if tz is None:
        return datetime.fromtimestamp(now)
    return datetime.fromtimestamp(now, tz)


def _clock(m, now, tz_name):
    """Epoch for a clock time (+ optional month/day/year) in `tz_name`, never in the past."""
    tz = _tz(tz_name)
    cur = _now_in(tz, now)
    hour = int(m.group("hour")) % 12
    if m.group("ampm").lower().startswith("p"):
        hour += 12
    minute = int(m.group("min") or 0)
    mon = (m.groupdict().get("mon") or "").lower()[:3]
    if mon in _MONTHS:
        year = int(m.groupdict().get("year") or cur.year)
        target = cur.replace(year=year, month=_MONTHS[mon], day=int(m.group("day")),
                             hour=hour, minute=minute, second=0, microsecond=0)
        if target < cur - timedelta(days=1) and not m.groupdict().get("year"):
            target = target.replace(year=year + 1)       # "Jan 2" said on Dec 30
    else:
        target = cur.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if target <= cur:
            target += timedelta(days=1)                  # "2am" said at 11pm
    return target.timestamp()


def _span(text):
    total = 0
    for n, unit in re.findall(r"(\d+)\s*(days?|hours?|minutes?|mins?|seconds?|secs?|[dhms])\b",
                              text, re.I):
        u = unit.lower()[0]
        total += int(n) * {"d": 86400, "h": 3600, "m": 60, "s": 1}[u]
    return total


def _kind(word):
    w = (word or "").lower()
    if "week" in w:
        return "weekly"
    if "5" in w or "five" in w or "session" in w or "hour" in w:
        return "5h"
    if "daily" in w or "day" in w:
        return "daily"
    return "usage"


_KIND_WORDS = re.compile(r"hit your ([\w -]{0,20}?) ?limit", re.I)


def _kind_of(s):
    """Only the words in "hit your ___ limit" decide the kind. Reading the whole sentence
    took Codex's "try again in 2 days 4 hours" for the five-hour limit."""
    m = _KIND_WORDS.search(s)
    return _kind(m.group(1)) if m else "usage"


def parse(text, now=None):
    """The limit in `text`, or None when it is not a plan limit.

    Returns {kind, resets_at, tz, estimated, raw}. ``resets_at`` is an epoch; ``kind`` is
    5h | weekly | daily | usage.
    """
    if not text:
        return None
    s = str(text)
    now = time.time() if now is None else now
    m = _CLAUDE.search(s)
    if m:
        tz = m.group("tz")
        return {"kind": _kind(m.group("kind")), "resets_at": _clock(m, now, tz),
                "tz": tz or "", "estimated": False, "raw": _raw(s, m)}
    m = _CLAUDE_EPOCH.search(s)
    if m:
        return {"kind": "5h", "resets_at": float(m.group("epoch")), "tz": "",
                "estimated": False, "raw": _raw(s, m)}
    if not _ANY_LIMIT.search(s):
        return None
    m = _CODEX_IN.search(s)
    if m and _span(m.group("span")):
        return {"kind": _kind_of(s), "resets_at": now + _span(m.group("span")), "tz": "",
                "estimated": False, "raw": _raw(s, m)}
    m = _CODEX_AT.search(s)
    if m:
        return {"kind": _kind_of(s), "resets_at": _clock(m, now, None), "tz": "",
                "estimated": False, "raw": _raw(s, m)}
    return {"kind": _kind_of(s), "resets_at": now + ESTIMATE_S, "tz": "", "estimated": True,
            "raw": _raw(s, _ANY_LIMIT.search(s))}


def _raw(s, m):
    """The sentence the limit was found in - for the log and the console, never the model."""
    start = s.rfind("\n", 0, m.start()) + 1
    end = s.find("\n", m.end())
    line = s[start:end if end > 0 else None].strip()
    line = re.sub(r"^(?:RuntimeError: )?(?:claude reported error: |codex: )", "", line)
    return line[:240]


# ── how it is said to a person ────────────────────────────────────────────────

_DAYS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")
_MONTH_ES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
             "septiembre", "octubre", "noviembre", "diciembre")


def _hm(dt):
    h = dt.hour % 12 or 12
    return ("%d:%02d %s" % (h, dt.minute, "p. m." if dt.hour >= 12 else "a. m."))


def when(info, now=None):
    """'hoy a las 10:30 p. m.' / 'mañana a las 2:00 a. m.' / 'el lunes 15 de diciembre a las…'"""
    now = time.time() if now is None else now
    tz = _tz(info.get("tz"))
    at = _now_in(tz, info["resets_at"])
    cur = _now_in(tz, now)
    days = (at.date() - cur.date()).days
    if days <= 0:
        day = "hoy"
    elif days == 1:
        day = "mañana"
    elif days < 7:
        day = "el %s" % _DAYS[at.weekday()]
    else:
        day = "el %s %d de %s" % (_DAYS[at.weekday()], at.day, _MONTH_ES[at.month - 1])
    out = "%s a las %s" % (day, _hm(at))
    return ("aproximadamente " + out) if info.get("estimated") else out


_WHICH = {"5h": "el de 5 horas", "weekly": "el semanal", "daily": "el diario", "usage": ""}

SENTINEL = u"⏸️ Llegué al límite de uso"


def notice(info, brain="Claude", now=None):
    """The bridge's own sentence. States facts only - what auto-continue will do is said by
    the plugin, which is the part that actually does it."""
    which = _WHICH.get(info.get("kind"), "")
    at = when(info, now)
    return (u"%s de %s%s. Se reinicia %s%s"
            % (SENTINEL, brain, (" (%s)" % which) if which else "", at,
               "" if at.endswith(".") else "."))


# ── who knows about it ────────────────────────────────────────────────────────

def _path(install_dir, name):
    return os.path.join(install_dir, name)


def _load(install_dir):
    try:
        with io.open(_path(install_dir, STATE_FILE), encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(install_dir, data):
    path = _path(install_dir, STATE_FILE)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, path)


def record(install_dir, port, info, engine="claude", now=None):
    """Remember the pause for this bridge. Writes history only when it is a NEW pause."""
    now = time.time() if now is None else now
    data = _load(install_dir)
    key = str(port)
    prev = data.get(key) or {}
    entry = dict(info, engine=engine, port=int(port),
                 detected_at=prev.get("detected_at", now) if _same(prev, info) else now)
    data[key] = entry
    try:
        _save(install_dir, data)
        if not _same(prev, info):
            with io.open(_path(install_dir, HISTORY_FILE), "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"at": now, "port": int(port), "engine": engine,
                                     "kind": info.get("kind"),
                                     "resets_at": info.get("resets_at")}) + "\n")
    except OSError:
        pass
    return entry


def _same(prev, info):
    return bool(prev) and abs(float(prev.get("resets_at", 0)) - float(info["resets_at"])) < 120


def active(install_dir, port=None, now=None):
    """The pauses still in force: {port: entry}, or one entry (or None) when `port` is given."""
    now = time.time() if now is None else now
    data = {k: v for k, v in _load(install_dir).items()
            if isinstance(v, dict) and float(v.get("resets_at", 0)) + GRACE_S > now}
    if port is None:
        return data
    return data.get(str(port))


def clear(install_dir, port):
    data = _load(install_dir)
    if data.pop(str(port), None) is None:
        return False
    try:
        _save(install_dir, data)
    except OSError:
        return False
    return True


def history(install_dir, since=0.0):
    out = []
    try:
        with io.open(_path(install_dir, HISTORY_FILE), encoding="utf-8") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if float(row.get("at", 0)) >= since:
                    out.append(row)
    except OSError:
        pass
    return out
