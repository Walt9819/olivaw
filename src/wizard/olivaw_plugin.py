r"""Olivaw's plugin inside each agent's Hermes, and the settings it reads.

The plugin body is ``olivaw_core_plugin.py`` in this directory. This module copies it into a
profile, keeps Hermes' plugin allow-list agreeing with it, and owns the settings file next
to it. Same contract as ``wa_plugin.py``: user plugins live in ``$HERMES_HOME/plugins/``,
which ``hermes update`` does not touch, so nothing here has to be re-applied after an update
- only after Olivaw ships a new version of the body.

Message grouping
----------------
Two halves, because a burst of messages can land in two different situations:

* **Before the agent starts** - the plugin's window (``group_seconds``) holds the first
  message until the owner has been quiet that long, so a burst becomes one message.
* **While it is already working** - a Hermes setting. ``display.busy_input_mode: steer``
  slips a follow-up into the running task instead of interrupting it (Hermes delivers it as
  the next turn if the task ends before it was read, so nothing is lost), and
  ``HERMES_GATEWAY_BUSY_ACK_ENABLED=false`` stops the "⚡ Interrupting" / "⏳ Queued" /
  "⏩ Steered" bubbles. That variable is the only switch that covers all three: steer falls
  back to queue for the first instants of a turn, and the queue bubble has no knob of its own.

Both halves are read by the gateway at boot, so turning grouping on or off asks for a
gateway restart; changing only the number of seconds does not - the plugin re-reads it.
"""

import hashlib
import io
import json
import os
import re

from . import hermes_ctl

PLUGIN_KEY = "olivaw-core"
BODY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "olivaw_core_plugin.py")

DEFAULT_GROUP_SECONDS = 12
MIN_GROUP_SECONDS = 3          # below this it stops being "a burst" and is just lag
MAX_GROUP_SECONDS = 60

BUSY_ACK_ENV = "HERMES_GATEWAY_BUSY_ACK_ENABLED"

_MANIFEST = u"""name: {key}
label: Olivaw
kind: standalone
version: {version}
description: >
  Ajustes de Olivaw dentro de este agente. Junta en un solo mensaje los que escribes
  seguidos, para que el agente no se interrumpa a sí mismo. Generado por Olivaw; sus
  ajustes viven en settings.json, junto a este archivo.
author: Olivaw
"""


def _body():
    with io.open(BODY, encoding="utf-8") as fh:
        return fh.read()


def version():
    m = re.search(r'^PLUGIN_VERSION = "([^"]+)"', _body(), re.M)
    return m.group(1) if m else "0"


def plugin_dir(profile=None, home=None):
    base = home or hermes_ctl.home(None if profile in (None, "default") else profile)
    return os.path.join(base, "plugins", PLUGIN_KEY)


def render_manifest():
    return _MANIFEST.format(key=PLUGIN_KEY, version=version())


def _same(path, wanted):
    try:
        with io.open(path, encoding="utf-8") as fh:
            return fh.read() == wanted
    except OSError:
        return False


# ── settings ──────────────────────────────────────────────────────────────────

def settings_path(profile=None, home=None):
    return os.path.join(plugin_dir(profile, home), "settings.json")


def settings(profile=None, home=None):
    try:
        with io.open(settings_path(profile, home), encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_settings(data, profile=None, home=None):
    path = settings_path(profile, home)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2, sort_keys=True)
    os.replace(tmp, path)          # the plugin reads this mid-flight; never a half file


def group_seconds(profile=None, home=None):
    """The window in force for this agent. Absent means the default, not off."""
    raw = settings(profile, home).get("group_seconds", DEFAULT_GROUP_SECONDS)
    try:
        value = int(round(float(raw)))
    except (TypeError, ValueError):
        return DEFAULT_GROUP_SECONDS
    return 0 if value <= 0 else max(MIN_GROUP_SECONDS, min(MAX_GROUP_SECONDS, value))


def set_group_seconds(seconds, profile=None, hermes=None, home=None, log=None):
    """Turn grouping on (seconds > 0) or off (0) for one agent.

    Returns {"ok", "seconds", "restart"}. ``restart`` is True when the gateway has to
    restart to see it - only the on/off switch does; the seconds are re-read live.
    """
    try:
        value = int(round(float(seconds)))
    except (TypeError, ValueError):
        return {"ok": False, "detail": "Eso no es un número de segundos."}
    value = 0 if value <= 0 else max(MIN_GROUP_SECONDS, min(MAX_GROUP_SECONDS, value))
    data = settings(profile, home)
    data["group_seconds"] = value
    try:
        _write_settings(data, profile, home)
    except OSError as e:
        return {"ok": False, "detail": "No pude guardar el ajuste: %s" % e}
    res = ensure(profile, hermes, log=log, home=home)
    res["seconds"] = value
    return res


# ── what the plugin needs to know about this machine ──────────────────────────

def bridge_port(profile=None, install_dir=None):
    from . import agents_registry  # noqa: PLC0415
    if profile in (None, "default"):
        return agents_registry.BASE_PORT
    rec = agents_registry.get(profile, install_dir) or {}
    for a in ([rec] if rec else []) + list(agents_registry.list_agents(install_dir)):
        if (a.get("profile") or a.get("slug")) == profile and a.get("port"):
            try:
                return int(a["port"])
            except (TypeError, ValueError):
                break
    return None


def sync_runtime(profile=None, home=None, install_dir=None):
    """Tell the plugin where this agent's bridge records a usage limit. Writes only on change.

    The plugin runs inside Hermes and cannot import Olivaw, so the two facts it needs - the
    install directory (where limits.json lives) and this agent's bridge port (its key in
    it) - are handed to it in settings.json.
    """
    from . import agents_registry  # noqa: PLC0415
    inst = install_dir or agents_registry.install_root()
    port = bridge_port(profile, inst)
    data = settings(profile, home)
    want = {"install_dir": inst, "bridge_port": port}
    if all(data.get(k) == v for k, v in want.items()):
        return False
    data.update(want)
    try:
        _write_settings(data, profile, home)
    except OSError:
        return False
    return True


# ── automatic continuation after a usage limit ────────────────────────────────

def auto_continue(profile=None, home=None):
    return settings(profile, home).get("auto_continue", True) is not False


def set_auto_continue(on, profile=None, home=None):
    data = settings(profile, home)
    data["auto_continue"] = bool(on)
    try:
        _write_settings(data, profile, home)
    except OSError as e:
        return {"ok": False, "detail": "No pude guardar el ajuste: %s" % e}
    return {"ok": True, "auto_continue": bool(on)}


def pending_path(profile=None, home=None):
    return os.path.join(plugin_dir(profile, home), "pending.json")


def pending(profile=None, home=None):
    """The continuations this agent has promised and not yet sent, soonest first."""
    try:
        with io.open(pending_path(profile, home), encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return []
    rows = [r for r in (data.values() if isinstance(data, dict) else [])
            if isinstance(r, dict) and r.get("session_key")]
    return sorted(rows, key=lambda r: float(r.get("resets_at", 0)))


def cancel(session_key, profile=None, home=None):
    """Drop one promised continuation. The plugin re-reads the file on every tick."""
    path = pending_path(profile, home)
    try:
        with io.open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return {"ok": True, "cancelled": False}
    if not isinstance(data, dict) or data.pop(session_key, None) is None:
        return {"ok": True, "cancelled": False}
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, path)
    return {"ok": True, "cancelled": True}


# ── Hermes' half: steer mode and no busy bubbles ─────────────────────────────

_KEY = re.compile(r"^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*?)\s*(?:#.*)?$")


def _scalar(text, section, key):
    """The value of `section.key` in a config.yaml, as written, or None.

    Deliberately small: the two keys this module owns sit one level under `display`, and
    a full YAML parser is not something to depend on in the supervisor's loop.
    """
    inside, level = False, None
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = _KEY.match(line)
        if not m:
            continue
        indent, k, v = len(m.group(1)), m.group(2), m.group(3)
        if indent == 0:
            inside = (k == section and not v)
            level = None
            continue
        if not inside:
            continue
        if level is None:
            level = indent
        if indent == level and k == key:
            return v.strip().strip("'\"")
    return None


def _env_value(path, key):
    try:
        with io.open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                s = line.strip()
                if s.startswith(key + "="):
                    return s.split("=", 1)[1].strip().strip("'\"")
    except OSError:
        pass
    return None


def wanted(seconds):
    """What Hermes must be set to for this window: (busy_input_mode, busy-ack env value)."""
    return ("steer", "false") if seconds > 0 else ("interrupt", "true")


def hermes_plan(profile=None, hermes=None, home=None, seconds=None):
    """The writes Hermes still needs for this agent's grouping setting. [] when done."""
    base = home or hermes_ctl.home(None if profile in (None, "default") else profile)
    seconds = group_seconds(profile, home) if seconds is None else seconds
    mode, ack = wanted(seconds)
    try:
        with io.open(os.path.join(base, "config.yaml"), encoding="utf-8",
                     errors="replace") as fh:
            text = fh.read()
    except OSError:
        text = ""
    todo = []
    if (_scalar(text, "display", "busy_input_mode") or "interrupt").lower() != mode:
        todo.append(("config", "display.busy_input_mode", mode))
    if (_env_value(os.path.join(base, ".env"), BUSY_ACK_ENV) or "true").lower() != ack:
        todo.append(("env", BUSY_ACK_ENV, ack))
    return todo


def apply_hermes(profile=None, hermes=None, home=None, log=None):
    prof = None if profile in (None, "default") else profile
    todo = hermes_plan(profile, hermes, home)
    if not todo:
        return {"ok": True, "changed": False}
    failed = []
    for kind, key, value in todo:
        if kind == "config":
            r = hermes_ctl.config_set(key, value, hermes, prof)
            if not r.get("ok"):
                failed.append(key)
        else:
            r = hermes_ctl.set_env_vars({key: value}, hermes, prof)
            if not (r or {}).get("ok", True):
                failed.append(key)
    if log:
        log("message grouping: %s - %s" % (profile or "default",
                                           ", ".join("%s=%s" % (k, v) for _, k, v in todo)))
    return {"ok": not failed, "changed": True, "failed": failed,
            "written": [k for _, k, _ in todo]}


# ── the plugin itself ─────────────────────────────────────────────────────────

def install(profile=None, home=None, log=None):
    """Copy the body in. Rewrites only when it actually differs."""
    d = plugin_dir(profile, home)
    init_path = os.path.join(d, "__init__.py")
    man_path = os.path.join(d, "plugin.yaml")
    body, manifest = _body(), render_manifest()
    if _same(init_path, body) and _same(man_path, manifest):
        return {"ok": True, "changed": False, "path": d}
    try:
        os.makedirs(d, exist_ok=True)
        for path, text in ((init_path, body), (man_path, manifest)):
            tmp = path + ".tmp"
            with io.open(tmp, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
            os.replace(tmp, path)
    except OSError as e:
        return {"ok": False, "changed": False, "path": d,
                "detail": "No se pudo escribir el plugin de Olivaw: %s" % e}
    if log:
        log("olivaw plugin: wrote v%s to %s" % (version(), d))
    return {"ok": True, "changed": True, "path": d,
            "sha": hashlib.sha256(body.encode("utf-8")).hexdigest()[:12]}


def _enabled_list(home):
    """plugins.enabled straight from config.yaml - a list, so read it as one.

    Asking `hermes config get` costs a Python start per agent per supervisor pass. The list
    is either a block (`  - name`) or a flow sequence (`[a, b]`); both are handled.
    """
    try:
        with io.open(os.path.join(home, "config.yaml"), encoding="utf-8",
                     errors="replace") as fh:
            lines = fh.read().splitlines()
    except OSError:
        return []
    out, in_plugins, in_enabled, en_indent = [], False, False, None
    for line in lines:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        indent = len(line) - len(line.lstrip())
        s = line.strip()
        if indent == 0:
            in_plugins, in_enabled = s.startswith("plugins:"), False
            continue
        if not in_plugins:
            continue
        if s.startswith("enabled:"):
            rest = s[len("enabled:"):].strip()
            if rest.startswith("["):
                return [x.strip().strip("'\"") for x in rest.strip("[]").split(",") if x.strip()]
            in_enabled, en_indent = True, indent
            continue
        if in_enabled:
            if s.startswith("- ") and indent >= en_indent:
                out.append(s[2:].strip().strip("'\""))
            elif indent <= en_indent:
                in_enabled = False
    return out


def enabled(profile=None, hermes=None, home=None):
    base = home or hermes_ctl.home(None if profile in (None, "default") else profile)
    return PLUGIN_KEY in _enabled_list(base)


def enable(profile=None, hermes=None, log=None, home=None):
    """Into plugins.enabled, without the right to replace built-in tools. See wa_plugin."""
    if enabled(profile, hermes, home):
        return {"ok": True, "changed": False}
    prof = None if profile in (None, "default") else profile
    r = hermes_ctl._run(["plugins", "enable", PLUGIN_KEY, "--no-allow-tool-override"],
                        hermes, timeout=90, profile=prof)
    if not r["ok"]:
        r = hermes_ctl._run(["plugins", "enable", PLUGIN_KEY], hermes, timeout=90,
                            profile=prof)
    ok = bool(r["ok"]) or enabled(profile, hermes, home)
    if log and ok:
        log("olivaw plugin: enabled for %s" % (profile or "default"))
    return {"ok": ok, "changed": ok, "detail": (r.get("out") or r.get("err") or "")[:300]}


def ensure(profile=None, hermes=None, log=None, home=None):
    """Body current, plugin enabled, Hermes in the right busy mode. Idempotent.

    ``restart`` in the answer means the running gateway cannot see the change until it
    restarts: a new or rewritten plugin, a newly enabled one, or a busy-mode change.
    """
    res = install(profile, home, log=log)
    if not res.get("ok"):
        return res
    try:
        sync_runtime(profile, home)       # read live by the plugin: no restart needed
    except Exception:  # noqa: BLE001
        pass
    en = enable(profile, hermes, log=log, home=home)
    if not en.get("ok"):
        return {"ok": False, "changed": res.get("changed"), "restart": False,
                "detail": "El plugin de Olivaw está escrito pero Hermes no lo activó: %s"
                          % en.get("detail", "")}
    hm = apply_hermes(profile, hermes, home, log=log)
    restart = bool(res.get("changed") or en.get("changed") or hm.get("changed"))
    return {"ok": bool(hm.get("ok")), "changed": restart, "restart": restart,
            "seconds": group_seconds(profile, home),
            "detail": "" if hm.get("ok") else
                      "No pude cambiar: %s" % ", ".join(hm.get("failed") or [])}


def status(profile=None, hermes=None, home=None):
    d = plugin_dir(profile, home)
    installed = os.path.isfile(os.path.join(d, "__init__.py"))
    secs = group_seconds(profile, home)
    return {
        "installed": installed,
        "current": installed and _same(os.path.join(d, "__init__.py"), _body()),
        "enabled": enabled(profile, hermes, home),
        "group_seconds": secs,
        "grouping": secs > 0,
        "hermes_pending": [k for _, k, _ in hermes_plan(profile, hermes, home, secs)],
        "auto_continue": auto_continue(profile, home),
        "pending": pending(profile, home),
        "path": d,
        "version": version(),
    }


def ensure_all(agents=None, hermes=None, log=None):
    """The default agent and every extra one. One result per profile."""
    profiles = [None] + [a.get("profile") or a.get("slug") for a in (agents or [])
                         if (a.get("profile") or a.get("slug"))]
    out, seen = [], set()
    for prof in profiles:
        key = prof or "default"
        if key in seen:
            continue
        seen.add(key)
        if key != "default" and not os.path.isdir(hermes_ctl.home(key)):
            continue                     # a registered agent whose profile is gone
        try:
            r = ensure(prof, hermes, log=log)
        except Exception as e:  # noqa: BLE001
            r = {"ok": False, "detail": str(e)}
        r["profile"] = key
        out.append(r)
    return out
