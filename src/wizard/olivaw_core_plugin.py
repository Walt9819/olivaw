"""Olivaw's own plugin inside one agent's Hermes gateway. COPIED - do not edit in a profile.

This file is the source of truth in Olivaw (src/wizard/olivaw_core_plugin.py). Olivaw copies
it into ``$HERMES_HOME/plugins/olivaw-core/__init__.py`` for every agent, and rewrites it
whenever the shipped version changes. Its settings live beside it in ``settings.json``, which
the console writes and this file re-reads on every use, so changing a setting needs no
restart.

It runs INSIDE the gateway, so it imports nothing from Olivaw and nothing outside the
standard library. Every reach into Hermes' internals is checked when the plugin loads; if
Hermes has moved the thing, the plugin says so in the gateway log and does nothing, rather
than half-working.

What it does
------------
Grouping messages sent in a row (``group_seconds``).
    People write in bursts: three short messages a few seconds apart that are one thought.
    Hermes' Telegram adapter already merges a burst - it holds each text for a "quiet
    period" and restarts the timer on every new piece - but its quiet period is tuned for
    Telegram's own splitting of one long paste: 0.18 seconds for a short message. So the
    first of three messages starts a turn on its own, the second arrives while that turn is
    running, and in Hermes' default mode it INTERRUPTS it, with "⚡ Interrupting current
    task" sent back to the owner.

    This makes the quiet period ``group_seconds`` long (twelve by default). Everything the
    owner types before she pauses for that long becomes ONE message. The other half -
    what arrives while the agent is already working - is a Hermes setting, not this file:
    Olivaw puts the gateway in ``steer`` mode, which slips a follow-up into the running task
    instead of killing it, and turns the busy acknowledgements off.

How the window is applied
-------------------------
Not by copying Hermes' flush code, which would fork it. The adapter decides its delay from
seven tuning attributes; four of them are delays. Each of those four is replaced on the CLASS
by a small descriptor that hands back ``max(Hermes' own value, the window)``. Hermes keeps
setting and reading its own attributes exactly as before - a write lands in a side slot, a
read gets the floor applied - so every tier of its adaptive logic resolves to the window,
and switching the window off (0) gives Hermes back its own numbers untouched. Slash commands
have their own handler and never pass through this, so ``/stop`` stays instant.
"""

import inspect
import json
import logging
import os
import sys
import threading
import time

log = logging.getLogger("olivaw.core")

PLUGIN_VERSION = "1.0.0"
SETTINGS = "settings.json"
DEFAULT_GROUP_SECONDS = 12.0
MAX_GROUP_SECONDS = 60.0

# The adapter's delay knobs. Class constants and instance attributes alike: the descriptor
# handles both, and the instance ones are written by Hermes in __init__.
DELAY_ATTRS = ("_TEXT_BATCH_FAST_DELAY_S", "_TEXT_BATCH_SHORT_DELAY_S",
               "_text_batch_delay_seconds", "_text_batch_split_delay_seconds")
# Methods that must exist on the CLASS for the flush logic to still be the one this was
# written against. Not changed - only looked for. (The buffers themselves are per-instance,
# created in __init__, so they cannot be checked here.)
SHAPE_ATTRS = ("_enqueue_text_event", "_flush_text_batch", "_text_batch_key")

_HERE = os.path.dirname(os.path.abspath(__file__))
_cache = {"mtime": None, "data": {}}


def settings_path():
    return os.path.join(_HERE, SETTINGS)


def settings():
    """This agent's settings, re-read only when the file changed. Never raises."""
    path = settings_path()
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        _cache.update(mtime=None, data={})
        return {}
    if mtime != _cache["mtime"]:
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
            _cache.update(mtime=mtime, data=data if isinstance(data, dict) else {})
        except (OSError, ValueError):
            # A half-written file is read again next time; keep the last good one meanwhile.
            pass
    return _cache["data"]


def window():
    """Seconds of quiet that end a burst. 0 means Hermes' own behaviour."""
    raw = settings().get("group_seconds", DEFAULT_GROUP_SECONDS)
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_GROUP_SECONDS
    if value != value or value <= 0:          # NaN or off
        return 0.0
    return min(value, MAX_GROUP_SECONDS)


class _Floor(object):
    """A delay attribute that never reads lower than the owner's grouping window.

    A data descriptor, so it wins over the instance dictionary: Hermes' ``self.x = 0.3`` in
    ``__init__`` lands in a side slot, and ``self.x`` reads ``max(0.3, window)``. An instance
    created before the plugin loaded still has its value in ``__dict__`` under the plain name,
    which is the fallback, so it is covered too.
    """

    def __init__(self, name, class_value):
        self.name = name
        self.class_value = class_value
        self.slot = "_olivaw_" + name

    def base(self, obj):
        if obj is None:
            return self.class_value
        d = getattr(obj, "__dict__", {})
        if self.slot in d:
            return d[self.slot]
        if self.name in d:
            return d[self.name]
        return self.class_value

    def __get__(self, obj, owner=None):
        base = self.base(obj)
        w = window()
        if w <= 0 or base is None:
            return base
        try:
            return max(float(base), w)
        except (TypeError, ValueError):
            return base

    def __set__(self, obj, value):
        obj.__dict__[self.slot] = value


def _telegram_adapter_class():
    """Hermes' Telegram adapter class, if its module has been loaded. None otherwise.

    Looked for in sys.modules rather than imported: Hermes loads platform modules under its
    own namespace (``hermes_plugins.telegram_platform``), and only AFTER plugin discovery -
    so at the moment this plugin registers, an import fails with "No module named
    'hermes_plugins.telegram_platform'". Seen exactly that on the first live gateway. Found
    by what it exposes rather than by its dotted path, so a package rename does not lose it.
    """
    for name, mod in list(sys.modules.items()):
        if mod is None or "telegram" not in name.lower():
            continue
        cls = getattr(mod, "TelegramAdapter", None)
        if isinstance(cls, type):
            return cls
    return None


WAIT_FOR_ADAPTER_S = 600


def _install_when_loaded(timeout=WAIT_FOR_ADAPTER_S, every=0.25):
    """Install the floor the moment the Telegram adapter's module appears.

    A daemon thread, polling a dict lookup four times a second, that ends as soon as the
    class exists - in practice a couple of seconds after the gateway starts, long before
    Telegram has delivered anything. An adapter built before this ran is still covered:
    the floor falls back to the value Hermes already stored on the instance.
    """
    deadline = time.time() + timeout
    while time.time() < deadline:
        cls = _telegram_adapter_class()
        if cls is not None:
            ok, why = install_grouping(cls)
            _report(ok, why)
            return ok
        time.sleep(every)
    log.info("olivaw core %s: this agent never loaded Telegram, so there is nothing to "
             "group there.", PLUGIN_VERSION)
    return False


def _report(ok, why):
    if ok:
        log.info("olivaw core %s: grouping messages sent in a row (%ss window; %s)",
                 PLUGIN_VERSION, window(), why)
    else:
        # Say it where someone diagnosing "it keeps interrupting itself" will look.
        log.error("olivaw core %s: message grouping is OFF for this agent - %s. "
                  "Messages are handled one by one until Olivaw is updated.",
                  PLUGIN_VERSION, why)


def install_grouping(cls=None):
    """Put the floor under the Telegram adapter's delays. Returns (ok, reason)."""
    cls = cls or _telegram_adapter_class()
    if cls is None:
        return False, "the Telegram adapter is not loaded"
    missing = [a for a in SHAPE_ATTRS if not hasattr(cls, a)]
    if missing:
        return False, "Hermes changed its Telegram batching (missing %s)" % ", ".join(missing)
    done = 0
    for name in DELAY_ATTRS:
        # Looked up statically, through the MRO and without running a descriptor: a constant
        # Hermes moves to a base class must still be found, and a floor already installed
        # (here or on a base) must be recognised rather than wrapped a second time.
        current = inspect.getattr_static(cls, name, None)
        if isinstance(current, _Floor):
            done += 1
            continue
        # Instance-only attributes have no class value; Hermes sets them in __init__.
        setattr(cls, name, _Floor(name, current if isinstance(current, (int, float)) else None))
        done += 1
    return True, "%d delay(s) floored at the grouping window" % done


def register(ctx):
    if _telegram_adapter_class() is not None:
        _report(*install_grouping())
        return
    # The usual case at boot: platforms load after plugins. Wait for it, off the gateway's
    # own thread, so registration returns at once.
    threading.Thread(target=_install_when_loaded, name="olivaw-grouping",
                     daemon=True).start()
