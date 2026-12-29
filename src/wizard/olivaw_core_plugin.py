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

Coming back by itself after a usage limit (``auto_continue``).
    When the brain's plan runs out, Olivaw's bridge ends the turn with one sentence that
    begins "⏸️ Llegué al límite de uso" and says when it resets. The bridge cannot know which
    chat was waiting; this plugin can - Hermes hands its output hook the session id, and the
    gateway's session store maps that to the chat it came from. So this is where the
    promise is made and kept:

      * the sentence gets one line added - "Retomo esta tarea yo solo a esa hora. Si
        prefieres que no, escríbeme «no continúes»." - only once the continuation is really
        scheduled, so the owner is never promised something nothing will do;
      * at the reset (plus a margin), a message from Olivaw is put into that same chat, on
        that same session, as an internal event - Hermes' own mechanism for "a background
        job finished": it never interrupts a running turn, never asks for authorisation,
        and the agent's answer goes to the chat as usual. If Hermes rotated the session in
        the meantime (the idle reset), it is switched back first, the way Hermes' own
        handoff does it, so the agent picks up WITH the conversation;
      * "no continúes" (and the obvious variants) in that chat cancels it and gets a one-line
        confirmation; any other message once the limit is over means the owner took over,
        and the scheduled continuation is dropped rather than arriving on top of her;
      * a continuation that hits the limit again is rescheduled, at most three times.

    Pending continuations live in ``pending.json`` beside this file, so a gateway restart -
    an update, a reboot - does not lose them, and the console can list and cancel them.

Telegram groups (``groups.json``).
    Off until the owner turns it on in the console. On, the agent reads everything said in
    the groups it is in and answers only when someone tags it (or replies to it). Hermes
    does the reading and the tag gate itself - ``TELEGRAM_REQUIRE_MENTION``,
    ``TELEGRAM_OBSERVE_UNMENTIONED_GROUP_MESSAGES`` and ``TELEGRAM_GROUP_ALLOWED_CHATS``,
    all read live from the environment - and this file sets those three in the gateway's
    own process from ``groups.json``, so turning it on or approving a group needs no
    restart.

    Hermes authorises a whole approved group: anyone in it who tags the agent can ask it
    anything it can do. That is the owner's chosen default. On top of it:

      * a group is approved the first time the OWNER tags the agent there; a group someone
        else added it to stays closed until the owner approves it in the console;
      * the first time anyone other than the owner gives the agent an order in a group,
        the owner gets a private message saying who, where and what, with buttons to leave
        it as is, limit that person or that whole group to conversation only, or block;
      * "conversation only" is enforced here, not asked for: every tool call made on that
        person's turn is refused (``pre_tool_call``), and the agent is told why;
      * blocked people are dropped before Hermes sees the message.
"""

import inspect
import json
import logging
import os
import sys
import threading
import time

log = logging.getLogger("olivaw.core")

PLUGIN_VERSION = "1.2.0"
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
            install_group_buttons(cls)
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


# ── 2. usage limits: say it, and come back by itself ────────────────────────────

LIMIT_SENTINEL = u"⏸️ Llegué al límite de uso"
PENDING = "pending.json"
MAX_RESUMES = 3
GRACE_S = 90            # past the announced reset; the provider's clock is not this one
TICK_S = 20

CONTINUE_TEXT = (u"[Mensaje de Olivaw, no del usuario] Ya se reinició tu límite de uso. "
                 u"Retoma la tarea que quedó pendiente en esta conversación justo donde la "
                 u"dejaste, sin repetir lo que ya hiciste, y al terminar di brevemente qué "
                 u"hiciste.")
PROMISE = (u"Retomo esta tarea yo solo a esa hora. Si prefieres que no, escríbeme "
           u"«no continúes».")
GAVE_UP = (u"Ya intenté retomarla varias veces y el límite sigue activo, así que no lo "
           u"intento más: escríbeme cuando quieras que siga.")
CANCELLED = u"Entendido: no retomo esa tarea."
# Where a stranger may be writing. They get the plain fact and the time, nothing about
# plans, limits or "no continúes" - and their answer still arrives by itself.
CUSTOMER_PREFIXES = ("whatsapp", "google_chat", "slack", "email", "sms", "signal", "line",
                     "matrix", "discord", "msgraph", "teams", "webhook")
CUSTOMER_NOTICE = (u"Dame un momento: ahora mismo no puedo atenderte, pero te respondo "
                   u"en cuanto pueda, sin que tengas que volver a escribir.")
CUSTOMER_LATER = (u"Dame un momento: ahora mismo no puedo atenderte. Escríbeme de nuevo en "
                  u"un rato, por favor.")

# Whole message, after normalising, OR one of the explicit phrases anywhere in it.
_CANCEL_WHOLE = {"no", "ya no", "stop", "para", "detente", "olvidalo", "dejalo",
                 "dejalo asi", "cancela", "cancelalo", "cancelala", "no gracias"}
_CANCEL_ANY = ("no continues", "no continue", "no sigas", "ya no sigas", "no la retomes",
               "no lo retomes", "no retomes", "no la continues", "no lo continues",
               "cancela la tarea", "cancela eso", "no hace falta que sigas",
               "do not continue", "dont continue", "don't continue", "stop that")

_lock = threading.RLock()
_state = {"thread": None}


def _norm(text):
    import unicodedata  # noqa: PLC0415
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = "".join(c if (c.isalnum() or c.isspace() or c == "'") else " " for c in t)
    return " ".join(t.split())


def is_cancel(text):
    t = _norm(text)
    if not t or len(t) > 120:
        return False
    return t in _CANCEL_WHOLE or any(p in t for p in _CANCEL_ANY)


def is_customer(platform):
    p = (platform or "").lower()
    return any(p.startswith(x) for x in CUSTOMER_PREFIXES)


def pending_path():
    return os.path.join(_HERE, PENDING)


def load_pending():
    try:
        with open(pending_path(), encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_pending(data):
    tmp = pending_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, pending_path())


def active_limit(now=None):
    """The pause Olivaw's bridge recorded for THIS agent, or None."""
    st = settings()
    inst, port = st.get("install_dir"), st.get("bridge_port")
    if not inst or not port:
        return None
    try:
        with open(os.path.join(inst, "limits.json"), encoding="utf-8") as fh:
            entry = (json.load(fh) or {}).get(str(port))
    except (OSError, ValueError):
        return None
    now = time.time() if now is None else now
    if not isinstance(entry, dict) or float(entry.get("resets_at", 0)) + GRACE_S <= now:
        return None
    return entry


def _runner():
    mod = sys.modules.get("gateway.run")
    ref = getattr(mod, "_gateway_runner_ref", None)
    try:
        return ref() if ref else None
    except Exception:  # noqa: BLE001
        return None


def origin_for(session_id, runner=None):
    """(session_key, origin dict) for a session id, from the gateway's own session store."""
    runner = runner or _runner()
    store = getattr(runner, "session_store", None)
    entries = getattr(store, "_entries", None)
    if not session_id or not isinstance(entries, dict):
        return None, None
    for key, entry in list(entries.items()):
        if getattr(entry, "session_id", None) == session_id:
            origin = getattr(entry, "origin", None)
            if origin is None:
                return key, None
            try:
                return key, origin.to_dict()
            except Exception:  # noqa: BLE001
                return key, None
    return None, None


def schedule(session_id, platform="", now=None, runner=None):
    """Record a continuation for this session. Returns the record, or None if it could not
    be scheduled (no pause on record, no chat to go back to, switched off, or given up)."""
    if not settings().get("auto_continue", True):
        return None
    lim = active_limit(now)
    if lim is None:
        return None
    key, origin = origin_for(session_id, runner)
    if not key or not origin:
        return None
    now = time.time() if now is None else now
    with _lock:
        data = load_pending()
        prev = data.get(key) or {}
        attempts = int(prev.get("attempts", 0)) + 1
        rec = {"session_key": key, "session_id": session_id, "origin": origin,
               "platform": platform or origin.get("platform", ""),
               "resets_at": float(lim["resets_at"]), "kind": lim.get("kind", ""),
               "attempts": attempts, "created_at": prev.get("created_at", now),
               "updated_at": now}
        if attempts > MAX_RESUMES:
            data.pop(key, None)
            save_pending(data)
            rec["gave_up"] = True
            return rec
        data[key] = rec
        save_pending(data)
    _ensure_scheduler()
    return rec


def transform_llm_output(response_text=None, session_id=None, platform=None, **_kw):
    """Hermes' output hook. Only touches the bridge's limit sentence; anything else is None."""
    text = response_text or ""
    if not text.startswith(LIMIT_SENTINEL):
        return None
    try:
        rec = schedule(session_id, platform or "")
    except Exception as e:  # noqa: BLE001
        log.warning("olivaw core: could not schedule the continuation: %s", e)
        rec = None
    customer = is_customer((rec or {}).get("platform") or platform)
    if customer:
        # Never the sentence about plans and limits - whatever else happened.
        return CUSTOMER_NOTICE if (rec and not rec.get("gave_up")) else CUSTOMER_LATER
    if rec is None:
        return None
    if rec.get("gave_up"):
        return text + "\n\n" + GAVE_UP
    log.info("olivaw core: continuation for %s scheduled at %s (attempt %d)",
             rec["session_key"], time.strftime("%Y-%m-%d %H:%M",
                                               time.localtime(rec["resets_at"])),
             rec["attempts"])
    return text + "\n\n" + PROMISE


def _same_chat(rec, source):
    o = rec.get("origin") or {}
    plat = getattr(getattr(source, "platform", None), "value", None) or str(
        getattr(source, "platform", "") or "")
    return (str(o.get("chat_id")) == str(getattr(source, "chat_id", None))
            and str(o.get("platform", "")).lower() == str(plat).lower()
            and str(o.get("thread_id") or "") == str(getattr(source, "thread_id", None) or ""))


def pre_gateway_dispatch(event=None, gateway=None, session_store=None, **_kw):
    """A real message from a chat with a continuation pending: cancel, or let the owner
    take over. Internal events never reach this hook (Hermes skips it for them)."""
    source = getattr(event, "source", None)
    if source is None:
        return None
    try:
        gated = group_gate(event, gateway)
    except Exception as e:  # noqa: BLE001
        log.warning("olivaw core: group check failed, letting Hermes decide: %s", e)
        gated = None
    if gated is not None:
        return gated
    with _lock:
        data = load_pending()
        mine = [k for k, r in data.items() if _same_chat(r, source)]
        if not mine:
            return None
        if is_cancel(getattr(event, "text", "")):
            for k in mine:
                data.pop(k, None)
            save_pending(data)
            log.info("olivaw core: continuation cancelled by the owner in %s", mine)
            _reply(gateway, source, CANCELLED)
            return {"action": "skip", "reason": "olivaw: continuation cancelled"}
        if active_limit() is None:
            # The limit is over and she wrote first: her message is the continuation.
            for k in mine:
                data.pop(k, None)
            save_pending(data)
            log.info("olivaw core: owner wrote after the reset; dropped %s", mine)
    return None


def _reply(gateway, source, text):
    try:
        import asyncio  # noqa: PLC0415
        adapter = (getattr(gateway, "adapters", {}) or {}).get(source.platform)
        if adapter is None:
            return
        coro = adapter.send(chat_id=str(source.chat_id), content=text)
        try:
            asyncio.get_running_loop().create_task(coro)
        except RuntimeError:
            loop = getattr(gateway, "_gateway_loop", None)
            if loop is not None:
                asyncio.run_coroutine_threadsafe(coro, loop)
    except Exception as e:  # noqa: BLE001
        log.warning("olivaw core: could not confirm the cancellation: %s", e)


async def _continue(runner, rec):
    """On the gateway's loop: the same session, the same chat, an internal event."""
    from gateway.platforms.base import MessageEvent  # noqa: PLC0415
    from gateway.session import SessionSource  # noqa: PLC0415
    source = SessionSource.from_dict(rec["origin"])
    key, sid = rec["session_key"], rec.get("session_id")
    store = getattr(runner, "session_store", None)
    entry = (getattr(store, "_entries", None) or {}).get(key)
    if sid and entry is not None and getattr(entry, "session_id", None) != sid:
        # Hermes rotated the session while we waited (its idle reset). Put the task's own
        # conversation back under this chat, exactly as Hermes' handoff does, or the agent
        # would be asked to "continue" with nothing to continue from.
        try:
            switch = getattr(getattr(runner, "async_session_store", None), "switch_session",
                             None)
            if switch is not None:
                await switch(key, sid)
            else:
                store.switch_session(key, sid)
            evict = getattr(runner, "_evict_cached_agent", None)
            if evict:
                evict(key)
            log.info("olivaw core: put session %s back under %s to continue it", sid[:8], key)
        except Exception as e:  # noqa: BLE001
            log.warning("olivaw core: could not restore session %s (%s); continuing in the "
                        "current one", sid, e)
    adapter = (getattr(runner, "adapters", {}) or {}).get(source.platform)
    if adapter is None:
        raise RuntimeError("platform %s is not running" % rec["origin"].get("platform"))
    await adapter.handle_message(MessageEvent(text=CONTINUE_TEXT, source=source, internal=True))


def tick(now=None):
    """Send every continuation whose time has come. Returns how many were dispatched."""
    import asyncio  # noqa: PLC0415
    runner = _runner()
    loop = getattr(runner, "_gateway_loop", None)
    if runner is None or loop is None or not loop.is_running():
        return 0
    now = time.time() if now is None else now
    with _lock:
        data = load_pending()
        due = [r for r in data.values() if now >= float(r.get("resets_at", 0)) + GRACE_S]
        for r in due:
            data.pop(r["session_key"], None)       # removed BEFORE sending: never twice
        if due:
            save_pending(data)
    for rec in due:
        try:
            asyncio.run_coroutine_threadsafe(_continue(runner, rec), loop)
            log.info("olivaw core: continuing %s after the usage limit", rec["session_key"])
        except Exception as e:  # noqa: BLE001
            log.error("olivaw core: could not continue %s: %s", rec["session_key"], e)
    return len(due)


def attached():
    """Can this plugin reach the running gateway - the runner, its loop, its sessions?

    Everything the continuation does goes through these three, and they are Hermes
    internals. Checked and logged once at boot, so a Hermes release that renames one shows
    up as a line in the log on the day it ships, not as a promise silently not kept.
    """
    runner = _runner()
    loop = getattr(runner, "_gateway_loop", None)
    entries = getattr(getattr(runner, "session_store", None), "_entries", None)
    return {"runner": runner is not None, "loop": bool(loop is not None and loop.is_running()),
            "sessions": isinstance(entries, dict),
            "adapters": sorted(str(getattr(k, "value", k))
                               for k in (getattr(runner, "adapters", {}) or {}))}


ATTACH_WAIT_S = 300


def _scheduler():
    started, said = time.time(), False
    while True:
        if not said:
            a = attached()
            # Wait for the platforms too: attaching two seconds before Telegram connected
            # logged "platforms: " - true, and useless to anyone reading it later.
            if a["runner"] and a["loop"] and a["sessions"] and a["adapters"]:
                log.info("olivaw core %s: automatic continuation is on (attached to the "
                         "gateway; platforms: %s)", PLUGIN_VERSION, ", ".join(a["adapters"]))
                said = True
            elif time.time() - started > ATTACH_WAIT_S:
                log.error("olivaw core %s: automatic continuation is OFF - cannot reach the "
                          "gateway (%s). A usage limit will be reported but not resumed.",
                          PLUGIN_VERSION, a)
                said = True
        try:
            sync_group_env()     # the console's switch, applied within one tick
        except Exception as e:  # noqa: BLE001
            log.warning("olivaw core: could not apply the group settings: %s", e)
        try:
            tick()
        except Exception as e:  # noqa: BLE001
            log.warning("olivaw core: scheduler tick failed: %s", e)
        time.sleep(TICK_S if said else 2)


# ── 3. Telegram groups: read everything, answer when tagged ─────────────────────

GROUPS = "groups.json"
MODES = ("full", "chat", "block")          # least to most restrictive
GROUP_CHAT_TYPES = ("group", "forum", "supergroup")
ENV_MENTION = "TELEGRAM_REQUIRE_MENTION"
ENV_OBSERVE = "TELEGRAM_OBSERVE_UNMENTIONED_GROUP_MESSAGES"
ENV_CHATS = "TELEGRAM_GROUP_ALLOWED_CHATS"
TURN_TTL_S = 3600
SNIPPET = 220

LIMITED_TOOL = (u"Olivaw: el dueño de este agente limitó a quien te escribió (o a este grupo) "
                u"a solo conversación, así que en este turno no puedes usar herramientas. "
                u"Contesta solo con texto; si hace falta hacer algo, dile que se lo pida al "
                u"dueño.")
LIMITED_NOTE = (u"[Nota de Olivaw: esta persona solo tiene permiso de conversación. No uses "
                u"herramientas para su petición.]\n")

_env_orig = {}
_turns = {}          # chat_id -> {"mid": str, "limited": bool, "t": float, "limited_mids": {}}


def groups_path():
    return os.path.join(_HERE, GROUPS)


def load_groups():
    try:
        with open(groups_path(), encoding="utf-8") as fh:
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


def save_groups(data):
    path = groups_path()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def owners():
    raw = os.environ.get("TELEGRAM_ALLOWED_USERS", "")
    return {p.strip() for p in raw.split(",") if p.strip() and p.strip() != "*"}


def _stricter(a, b):
    a = a if a in MODES else "full"
    b = b if b in MODES else "full"
    return a if MODES.index(a) >= MODES.index(b) else b


def approved_chats(data):
    return sorted(c for c, g in data["groups"].items()
                  if isinstance(g, dict) and g.get("approved") and g.get("mode") != "block")


def group_mode(data, chat_id, user_id, owner_ids):
    """What this person may do in this group: full, chat or block. The owner: always full."""
    if str(user_id) in owner_ids:
        return "full"
    g = data["groups"].get(str(chat_id))
    if not isinstance(g, dict) or not g.get("approved") or g.get("mode") == "block":
        return "block"
    u = data["users"].get(str(user_id)) or {}
    return _stricter(g.get("mode", "full"), u.get("mode", "full"))


def group_env(data):
    """The three Hermes variables this agent should run with. None = leave Hermes' own."""
    if not data.get("enabled"):
        return None
    return {ENV_MENTION: "true", ENV_OBSERVE: "true", ENV_CHATS: ",".join(approved_chats(data))}


def sync_group_env(data=None):
    """Put the group settings into this gateway's environment, where Hermes reads them on
    every message. Switching off gives back exactly what was there before."""
    data = load_groups() if data is None else data
    want = group_env(data)
    with _lock:
        if not _env_orig:
            for k in (ENV_MENTION, ENV_OBSERVE, ENV_CHATS):
                _env_orig[k] = os.environ.get(k)
        if want is None:
            want = _env_orig
        for k, v in want.items():
            if v is None or v == "":
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return want


def _sender(event):
    """(user_id, display name) of whoever wrote the message. Hermes blanks the source's user
    on approved groups (their history is shared), so it comes from the Telegram message."""
    raw = getattr(event, "raw_message", None)
    fu = getattr(raw, "from_user", None)
    if fu is not None and getattr(fu, "id", None) is not None:
        name = (getattr(fu, "full_name", None) or getattr(fu, "first_name", None) or "").strip()
        user = getattr(fu, "username", None)
        if user:
            name = ("%s (@%s)" % (name, user)) if name else "@" + user
        return str(fu.id), name or str(fu.id)
    src = getattr(event, "source", None)
    uid = getattr(src, "user_id", None)
    if uid:
        return str(uid), getattr(src, "user_name", None) or str(uid)
    text = getattr(event, "text", "") or ""
    if text.startswith("[") and "|" in text.split("\n", 1)[0]:
        head = text.split("\n", 1)[0].strip("[]")
        name, _, uid = head.rpartition("|")
        if uid.strip().lstrip("-").isdigit():
            return uid.strip(), name.strip() or uid.strip()
    return "", ""


def _chat_title(event):
    raw = getattr(event, "raw_message", None)
    chat = getattr(raw, "chat", None)
    return (getattr(chat, "title", None) or getattr(getattr(event, "source", None),
                                                    "chat_name", None) or "")


def note_turn(chat_id, message_id, limited, now=None):
    now = time.time() if now is None else now
    with _lock:
        rec = _turns.setdefault(str(chat_id), {"limited_mids": {}})
        rec.update(mid=str(message_id or ""), limited=bool(limited), t=now)
        mids = rec["limited_mids"]
        if limited and message_id:
            mids[str(message_id)] = now
        for m, t in list(mids.items()):
            if now - t > TURN_TTL_S:
                mids.pop(m, None)
        for c, r in list(_turns.items()):
            if now - r.get("t", 0) > TURN_TTL_S and not r["limited_mids"]:
                _turns.pop(c, None)


def turn_is_limited(chat_id, message_id, now=None):
    now = time.time() if now is None else now
    with _lock:
        rec = _turns.get(str(chat_id or ""))
        if not rec:
            return False
        if message_id and str(message_id) in rec["limited_mids"]:
            return True
        if message_id and rec.get("mid") == str(message_id):
            return bool(rec.get("limited"))
        # Hermes did not say which message started this turn: go by the chat's latest one.
        return bool(rec.get("limited")) and now - rec.get("t", 0) < TURN_TTL_S


def _send_owner(adapter, text, buttons=None):
    """A private message to each owner, through this agent's own bot."""
    import asyncio  # noqa: PLC0415
    bot = getattr(adapter, "_bot", None)
    if bot is None:
        return False
    markup = None
    if buttons:
        try:
            from telegram import InlineKeyboardButton, InlineKeyboardMarkup  # noqa: PLC0415
            markup = InlineKeyboardMarkup([[InlineKeyboardButton(t, callback_data=d)
                                            for t, d in row] for row in buttons])
        except Exception as e:  # noqa: BLE001
            log.warning("olivaw core: no buttons on the group notice (%s)", e)
    for owner in sorted(owners()):
        coro = bot.send_message(chat_id=int(owner), text=text, reply_markup=markup)
        try:
            asyncio.get_running_loop().create_task(coro)
        except RuntimeError:
            loop = getattr(_runner(), "_gateway_loop", None)
            if loop is None:
                coro.close()
                return False
            asyncio.run_coroutine_threadsafe(coro, loop)
    return True


def _bot_reads_all(adapter):
    try:
        return bool(getattr(getattr(adapter, "_bot", None), "can_read_all_group_messages"))
    except Exception:  # noqa: BLE001
        return True      # unknown: do not nag


def _bot_name(adapter):
    try:
        u = getattr(getattr(adapter, "_bot", None), "username", None)
        return "@" + u if u else u"tu agente"
    except Exception:  # noqa: BLE001
        return u"tu agente"


def notice_text(who, title, text, bot_name):
    snippet = " ".join((text or "").split())
    if len(snippet) > SNIPPET:
        snippet = snippet[:SNIPPET - 1] + u"…"
    return (u"👥 %s le pidió algo a %s en «%s»:\n\n«%s»\n\nPor ahora puede pedirle lo mismo "
            u"que tú (archivos, navegador, tu computadora). ¿Quieres limitarlo?"
            % (who, bot_name, title or u"un grupo", snippet))


def notice_buttons(chat_id, user_id):
    c, u = str(chat_id), str(user_id)
    return [[(u"✅ Está bien así", "olg:ok:%s:%s" % (c, u))],
            [(u"💬 Solo conversación (persona)", "olg:uc:%s:%s" % (c, u)),
             (u"🚫 Bloquear persona", "olg:ub:%s:%s" % (c, u))],
            [(u"💬 Solo conversación (grupo)", "olg:gc:%s:%s" % (c, u)),
             (u"🚫 Dejar de leer el grupo", "olg:gb:%s:%s" % (c, u))]]


def apply_button(data, action, chat_id, user_id):
    """Change the policy for one button. Returns the line that replaces the buttons."""
    c, u = str(chat_id), str(user_id)
    g = data["groups"].setdefault(c, {"approved": True, "mode": "full"})
    if action == "ok":
        return u"✅ Se queda con permiso completo."
    if action in ("uc", "ub"):
        rec = data["users"].setdefault(u, {})
        rec["mode"] = "chat" if action == "uc" else "block"
        return (u"💬 Esa persona ahora solo puede conversar con el agente, sin herramientas."
                if action == "uc" else u"🚫 El agente ya no le hace caso a esa persona.")
    if action == "gc":
        g["mode"] = "chat"
        return u"💬 En ese grupo, quien no seas tú solo puede conversar, sin herramientas."
    if action == "gb":
        g["mode"] = "block"
        return (u"🚫 El agente dejó de leer ese grupo. A ti te sigue contestando ahí si lo "
                u"etiquetas.")
    return ""


def group_gate(event, gateway):
    """Decide a Telegram group message before Hermes does. None = Hermes decides."""
    src = getattr(event, "source", None)
    plat = str(getattr(getattr(src, "platform", None), "value", getattr(src, "platform", "")))
    if plat.lower() != "telegram" or getattr(src, "chat_type", "") not in GROUP_CHAT_TYPES:
        return None
    data = load_groups()
    if not data["enabled"]:
        return None
    chat = str(getattr(src, "chat_id", "") or "")
    uid, who = _sender(event)
    if not chat or not uid:
        return None
    adapter = (getattr(gateway, "adapters", {}) or {}).get(getattr(src, "platform", None))
    title = _chat_title(event)
    mid = getattr(event, "message_id", None) or getattr(src, "message_id", None)
    own = owners()
    if uid in own:
        g = data["groups"].get(chat)
        if g is None:
            # The owner tagged the agent in a new group: that is the approval.
            data["groups"][chat] = {"title": title, "approved": True, "mode": "full",
                                    "since": int(time.time())}
            with _lock:
                save_groups(data)
            sync_group_env(data)
            log.info("olivaw core: group %s approved by the owner", chat)
            if adapter is not None:
                msg = (u"👥 Listo: desde ahora leo todo lo que se diga en «%s» y solo "
                       u"contesto cuando alguien me etiqueta o me responde." % (title or chat))
                if not _bot_reads_all(adapter):
                    msg += (u"\n\nOjo: Telegram todavía no me deja ver los mensajes en los que "
                            u"no me etiquetan. Para arreglarlo, en @BotFather: /mybots → "
                            u"este bot → Bot Settings → Group Privacy → Turn off, y luego "
                            u"sácame y vuelve a agregarme al grupo. (O hazme administrador "
                            u"del grupo.)")
                _send_owner(adapter, msg)
        elif title and g.get("title") != title:
            g["title"] = title
            with _lock:
                save_groups(data)
        note_turn(chat, mid, False)
        return None
    mode = group_mode(data, chat, uid, own)
    if mode == "block":
        log.info("olivaw core: ignored a blocked sender in group %s", chat)
        return {"action": "skip", "reason": "olivaw: blocked in this group"}
    key = "%s:%s" % (chat, uid)
    if key not in data["notified"]:
        data["notified"][key] = int(time.time())
        u = data["users"].setdefault(uid, {})
        u["name"] = who
        with _lock:
            save_groups(data)
        if adapter is not None:
            _send_owner(adapter, notice_text(who, title, getattr(event, "text", ""),
                                             _bot_name(adapter)),
                        notice_buttons(chat, uid))
    note_turn(chat, mid, mode == "chat")
    if mode == "chat":
        return {"action": "rewrite", "text": LIMITED_NOTE + (getattr(event, "text", "") or "")}
    return None


def pre_tool_call(tool_name=None, **_kw):
    """Refuse every tool on a turn started by someone limited to conversation."""
    try:
        from gateway.session_context import get_session_env  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        return None
    chat = get_session_env("HERMES_SESSION_CHAT_ID", "")
    if not chat or get_session_env("HERMES_SESSION_PLATFORM", "").lower() != "telegram":
        return None
    if turn_is_limited(chat, get_session_env("HERMES_SESSION_MESSAGE_ID", "")):
        log.info("olivaw core: refused %s on a conversation-only turn in %s", tool_name, chat)
        return {"action": "block", "message": LIMITED_TOOL}
    return None


async def _on_group_button(adapter, query):
    parts = (query.data or "").split(":")
    fu = getattr(query, "from_user", None)
    if str(getattr(fu, "id", "")) not in owners():
        await query.answer(u"Solo el dueño puede cambiar esto.")
        return
    if len(parts) != 4:
        await query.answer()
        return
    _, action, chat, user = parts
    with _lock:
        data = load_groups()
        line = apply_button(data, action, chat, user)
        save_groups(data)
    sync_group_env(data)
    log.info("olivaw core: owner chose %s for %s in group %s", action, user, chat)
    await query.answer(u"Hecho")
    try:
        old = getattr(getattr(query, "message", None), "text", "") or ""
        await query.edit_message_text(text=(old + "\n\n" + line).strip(), reply_markup=None)
    except Exception as e:  # noqa: BLE001
        log.warning("olivaw core: could not update the group notice: %s", e)


def install_group_buttons(cls=None):
    """Answer this file's own buttons (``olg:``) before Hermes' callback handler sees them."""
    cls = cls or _telegram_adapter_class()
    orig = getattr(cls, "_handle_callback_query", None) if cls else None
    if orig is None:
        log.error("olivaw core %s: group notices will have no working buttons - Hermes "
                  "changed its Telegram callback handler", PLUGIN_VERSION)
        return False
    if getattr(orig, "_olivaw_groups", False):
        return True

    async def _handle_callback_query(self, update, context):
        q = getattr(update, "callback_query", None)
        if q is not None and str(getattr(q, "data", "") or "").startswith("olg:"):
            try:
                await _on_group_button(self, q)
            except Exception as e:  # noqa: BLE001
                log.warning("olivaw core: group button failed: %s", e)
            return None
        return await orig(self, update, context)

    _handle_callback_query._olivaw_groups = True
    cls._handle_callback_query = _handle_callback_query
    return True


def _ensure_scheduler():
    with _lock:
        t = _state.get("thread")
        if t is not None and t.is_alive():
            return
        t = threading.Thread(target=_scheduler, name="olivaw-continue", daemon=True)
        _state["thread"] = t
        t.start()


def register(ctx):
    try:
        sync_group_env()         # before Telegram delivers anything
    except Exception as e:  # noqa: BLE001
        log.warning("olivaw core: could not apply the group settings: %s", e)
    if _telegram_adapter_class() is not None:
        _report(*install_grouping())
        install_group_buttons()
    else:
        # The usual case at boot: platforms load after plugins. Wait for it, off the
        # gateway's own thread, so registration returns at once.
        threading.Thread(target=_install_when_loaded, name="olivaw-grouping",
                         daemon=True).start()
    try:
        ctx.register_hook("transform_llm_output", transform_llm_output)
        ctx.register_hook("pre_gateway_dispatch", pre_gateway_dispatch)
        ctx.register_hook("pre_tool_call", pre_tool_call)
    except Exception as e:  # noqa: BLE001
        log.error("olivaw core %s: automatic continuation is OFF - Hermes refused the hooks "
                  "(%s)", PLUGIN_VERSION, e)
        return
    # Always running, not only when something is pending: it is a 20-second sleep, it keeps
    # a promise made before a restart, and its first act is to check it can keep any at all.
    _ensure_scheduler()
