r"""Telegram groups, seen from the console: one agent reads a group and answers when tagged.

The work happens inside the agent's gateway, in Olivaw's plugin (``olivaw_core_plugin.py``,
section 3). This module only reads and writes the file that plugin follows,
``$HERMES_HOME/plugins/olivaw-core/groups.json``, which it re-reads within twenty seconds -
so nothing here restarts anything:

    {"enabled": true,
     "groups":   {"<chat id>": {"title", "approved", "mode": "full|chat|block", "since"}},
     "users":    {"<user id>": {"name", "mode": "full|chat|block"}},
     "notified": {"<chat id>:<user id>": <when the owner was told>}}

``full`` is the owner's chosen default: anyone in an approved group who tags the agent can
ask it anything. ``chat`` = conversation only (every tool refused on that turn). ``block`` =
ignored. A person's mode and their group's mode combine to the stricter of the two.

It also asks Telegram one question the owner cannot easily answer herself: can this bot see
the messages that do not tag it? (``getMe`` -> ``can_read_all_group_messages``, which is
Group Privacy in @BotFather.) The token is read from the profile's .env and never returned.
"""

import io
import json
import os
import re
import urllib.request

from . import hermes_ctl

MODES = ("full", "chat", "block")
_ID = re.compile(r"^-?\d{1,20}$")


def _home(profile):
    return hermes_ctl.home(None if profile in (None, "", "default") else profile)


def path(profile=None, home=None):
    return os.path.join(home or _home(profile), "plugins", "olivaw-core", "groups.json")


def load(profile=None, home=None):
    try:
        with io.open(path(profile, home), encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    for k in ("groups", "users", "notified"):
        if not isinstance(data.get(k), dict):
            data[k] = {}
    data["enabled"] = data.get("enabled") is True
    return data


def save(data, profile=None, home=None):
    p = path(profile, home)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with io.open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, p)               # the plugin reads it mid-flight; never a half file


def _env(home):
    out = {}
    try:
        with io.open(os.path.join(home, ".env"), encoding="utf-8", errors="replace") as fh:
            for ln in fh:
                m = re.match(r"\s*([A-Z0-9_]+)\s*=\s*(.*)$", ln.rstrip("\r\n"))
                if m:
                    out[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    except OSError:
        pass
    return out


def seen_groups(home):
    """Groups Hermes has a record of for this agent (its channel directory)."""
    try:
        with io.open(os.path.join(home, "channel_directory.json"), encoding="utf-8") as fh:
            d = json.load(fh)
    except (OSError, ValueError):
        return []
    rows = ((d.get("platforms") or {}).get("telegram") or []) if isinstance(d, dict) else []
    out = []
    for r in rows:
        if isinstance(r, dict) and r.get("type") in ("group", "forum", "supergroup") \
                and _ID.match(str(r.get("id", ""))):
            out.append({"id": str(r["id"]), "title": r.get("name") or str(r["id"])})
    return out


def bot_reads_all(token, opener=None, timeout=8):
    """True/False from Telegram, None when it could not be asked."""
    if not token:
        return None
    url = "https://api.telegram.org/bot%s/getMe" % token
    try:
        open_ = opener or urllib.request.urlopen
        with open_(url, timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        res = data.get("result") or {}
        return {"reads_all": bool(res.get("can_read_all_group_messages")),
                "username": res.get("username") or ""}
    except Exception:  # noqa: BLE001 - the token must never reach a message
        return None


def status(profile=None, home=None, opener=None, ask_telegram=True):
    home = home or _home(profile)
    data = load(home=home)
    env = _env(home)
    has_bot = bool(env.get("TELEGRAM_BOT_TOKEN"))
    probe = bot_reads_all(env.get("TELEGRAM_BOT_TOKEN"), opener) if (has_bot and ask_telegram) \
        else None
    groups = []
    for cid, g in data["groups"].items():
        if not isinstance(g, dict):
            continue
        groups.append({"id": cid, "title": g.get("title") or cid,
                       "approved": bool(g.get("approved")),
                       "mode": g.get("mode") if g.get("mode") in MODES else "full",
                       "people": sorted({k.split(":", 1)[1] for k in data["notified"]
                                         if k.split(":", 1)[0] == cid})})
    known = {g["id"] for g in groups}
    for s in seen_groups(home):
        if s["id"] not in known:
            groups.append({"id": s["id"], "title": s["title"], "approved": False,
                           "mode": "full", "people": [], "new": True})
    users = [{"id": uid, "name": u.get("name") or uid,
              "mode": u.get("mode") if u.get("mode") in MODES else "full"}
             for uid, u in data["users"].items() if isinstance(u, dict)]
    groups.sort(key=lambda g: (not g["approved"], (g["title"] or "").lower()))
    users.sort(key=lambda u: (u["name"] or "").lower())
    return {"ok": True, "enabled": data["enabled"], "has_bot": has_bot,
            "reads_all": None if probe is None else probe["reads_all"],
            "bot": "" if probe is None else probe["username"],
            "groups": groups, "users": users}


def set_enabled(on, profile=None, home=None):
    data = load(profile, home)
    data["enabled"] = bool(on)
    save(data, profile, home)
    return {"ok": True, "enabled": data["enabled"]}


def set_group(chat_id, approved=None, mode=None, title=None, profile=None, home=None):
    cid = str(chat_id or "").strip()
    if not _ID.match(cid):
        return {"ok": False, "detail": "Ese grupo no es válido."}
    if mode is not None and mode not in MODES:
        return {"ok": False, "detail": "Permiso desconocido."}
    data = load(profile, home)
    g = data["groups"].setdefault(cid, {"approved": False, "mode": "full"})
    if approved is not None:
        g["approved"] = bool(approved)
    if mode is not None:
        g["mode"] = mode
    if title and not g.get("title"):
        g["title"] = str(title)[:120]
    save(data, profile, home)
    return {"ok": True}


def forget_group(chat_id, profile=None, home=None):
    data = load(profile, home)
    cid = str(chat_id)
    data["groups"].pop(cid, None)
    for k in [k for k in data["notified"] if k.split(":", 1)[0] == cid]:
        data["notified"].pop(k, None)
    save(data, profile, home)
    return {"ok": True}


def set_user(user_id, mode, profile=None, home=None):
    uid = str(user_id or "").strip()
    if not _ID.match(uid) or mode not in MODES:
        return {"ok": False, "detail": "Datos no válidos."}
    data = load(profile, home)
    data["users"].setdefault(uid, {})["mode"] = mode
    save(data, profile, home)
    return {"ok": True}
