# -*- coding: utf-8 -*-
r"""How much of the plan is left, BEFORE it runs out.

``usage_limits.py`` reads the wall after the agent has hit it ("You've hit your 5-hour
limit"). This reads the gauge on the way there, so Olivaw can say "you have used 92% of
the five hours" while there is still time to do something about it - and so a routine
that can wait does not spend the last 8% at 9 a.m. and leave the owner without an agent
until 2 p.m.

Where the number comes from
---------------------------
The same place Claude Code's own ``/usage`` screen reads it: ``GET
https://api.anthropic.com/api/oauth/usage`` with the subscription's access token, which
answers ``{"five_hour": {"utilization": 68.0, "resets_at": ...}, "seven_day": {...}}``.
It costs nothing - no model runs, no tokens are counted against the plan - which is why
this does not instead ask the brain a one-word question every few minutes.

The token is read from Claude Code's own credentials file and sent only to Anthropic,
which is where it came from and the only place it is ever valid. It is never written
anywhere, logged, or refreshed here: refreshing rotates the token, and racing the CLI
for that would sign the owner out. An expired access token (the CLI renews it whenever an
agent works) is simply "don't know right now", and the last reading is kept, labelled
with its age.

Only Claude. Codex has its own plan and no equivalent call; an agent on Codex shows no
gauge rather than a made-up one.
"""

import datetime
import io
import json
import os
import time
import urllib.error
import urllib.request

URL = "https://api.anthropic.com/api/oauth/usage"
CACHE_FILE = "plan_usage.json"
MIN_GAP_S = 120          # never ask more often than this, per account
STALE_S = 15 * 60        # a reading older than this is shown with its age

# Where "a little left" starts. The warning in a chat and the routines that can wait both
# use these, so the console, the bridge and the supervisor agree on what "almost full" is.
WARN_PCT = 80.0
HIGH_PCT = 90.0


def _home():
    return os.environ.get("USERPROFILE") or os.path.expanduser("~")


def credentials_path(config_dir=None):
    return os.path.join(config_dir or os.path.join(_home(), ".claude"), ".credentials.json")


def _token(config_dir=None):
    try:
        with io.open(credentials_path(config_dir), encoding="utf-8") as fh:
            c = json.load(fh).get("claudeAiOauth") or {}
    except (OSError, ValueError, AttributeError):
        return None, "no_login"
    tok = c.get("accessToken")
    if not tok:
        return None, "no_login"
    exp = c.get("expiresAt")
    try:
        if exp and float(exp) / 1000.0 < time.time():
            return None, "token_expired"
    except (TypeError, ValueError):
        pass
    return tok, ""


def _epoch(iso):
    try:
        return datetime.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return None


def _window(raw):
    if not isinstance(raw, dict) or raw.get("utilization") is None:
        return None
    try:
        pct = float(raw.get("utilization_precise", raw.get("utilization")))
    except (TypeError, ValueError):
        return None
    return {"pct": max(0.0, min(100.0, pct)), "resets_at": _epoch(raw.get("resets_at"))}


def parse(answer):
    """The API's answer -> {five_hour, seven_day} (each {pct, resets_at} or None)."""
    answer = answer if isinstance(answer, dict) else {}
    return {"five_hour": _window(answer.get("five_hour")),
            "seven_day": _window(answer.get("seven_day"))}


def fetch(config_dir=None, opener=None, timeout=12):
    """Ask Anthropic. {ok, five_hour, seven_day} or {ok: False, reason}."""
    tok, why = _token(config_dir)
    if not tok:
        return {"ok": False, "reason": why}
    req = urllib.request.Request(URL, headers={
        "Authorization": "Bearer " + tok, "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "olivaw", "Content-Type": "application/json"})
    try:
        with (opener or urllib.request.urlopen)(req, timeout=timeout) as r:
            data = json.load(r)
    except urllib.error.HTTPError as e:
        return {"ok": False, "reason": "token_expired" if e.code == 401 else "http_%d" % e.code}
    except (OSError, ValueError) as e:
        return {"ok": False, "reason": "offline:%s" % type(e).__name__}
    out = parse(data)
    if not out["five_hour"] and not out["seven_day"]:
        return {"ok": False, "reason": "no_numbers"}
    return dict(out, ok=True)


# ── the cache, shared by the supervisor, the console and the bridge ─────────────────────

def _cache_path(install_dir):
    return os.path.join(install_dir, CACHE_FILE)


def load(install_dir):
    try:
        with io.open(_cache_path(install_dir), encoding="utf-8") as fh:
            d = json.load(fh)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(install_dir, data):
    path = _cache_path(install_dir)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def _key(config_dir):
    return os.path.normcase(os.path.abspath(config_dir)) if config_dir else "default"


def reading(install_dir, config_dir=None, max_age=None, now=None, fetcher=None):
    """The latest reading for one account, asking Anthropic only when the cached one is
    older than ``max_age`` (default MIN_GAP_S) - and never more often than MIN_GAP_S.

    Always returns a dict: {ok, five_hour, seven_day, at, age, stale, reason}.
    """
    now = time.time() if now is None else now
    max_age = MIN_GAP_S if max_age is None else max(MIN_GAP_S, max_age)
    key = _key(config_dir)
    cache = load(install_dir)
    acct = cache.get(key) if isinstance(cache.get(key), dict) else {}
    last_try = float(acct.get("tried_at") or 0)
    good_at = float(acct.get("at") or 0)
    if now - good_at >= max_age and now - last_try >= MIN_GAP_S:
        got = (fetcher or fetch)(config_dir)
        acct = dict(acct, tried_at=now)
        if got.get("ok"):
            acct.update(five_hour=got["five_hour"], seven_day=got["seven_day"], at=now,
                        reason="")
        else:
            acct["reason"] = got.get("reason") or "unknown"
        cache[key] = acct
        try:
            _save(install_dir, cache)
        except OSError:
            pass
    return view(acct, now)


def view(acct, now=None):
    now = time.time() if now is None else now
    at = float(acct.get("at") or 0)
    fh, sd = acct.get("five_hour"), acct.get("seven_day")
    # A window whose reset has passed is empty again, whatever the last reading said.
    for w in (fh, sd):
        if w and w.get("resets_at") and w["resets_at"] <= now:
            w["pct"], w["reset_passed"] = 0.0, True
    return {"ok": bool(at), "five_hour": fh, "seven_day": sd, "at": at or None,
            "age": (now - at) if at else None, "stale": (not at) or now - at > STALE_S,
            "reason": acct.get("reason") or ""}


def cached(install_dir, config_dir=None, now=None):
    """The last reading, without asking anyone. For the bridge, which must not wait."""
    acct = load(install_dir).get(_key(config_dir))
    return view(dict(acct) if isinstance(acct, dict) else {}, now)


def worst(r):
    """The fuller of the two windows: (pct, which, resets_at). (None, ...) when unknown."""
    best = (None, None, None)
    for name in ("five_hour", "seven_day"):
        w = (r or {}).get(name)
        if w and w.get("pct") is not None and (best[0] is None or w["pct"] > best[0]):
            best = (w["pct"], name, w.get("resets_at"))
    return best


def level(pct):
    if pct is None:
        return "unknown"
    return "high" if pct >= HIGH_PCT else ("warn" if pct >= WARN_PCT else "ok")
