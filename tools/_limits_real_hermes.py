# -*- coding: utf-8 -*-
"""Run under HERMES' OWN Python: does the plugin build a continuation Hermes would accept?

The plugin reaches for two Hermes types when it continues a chat - SessionSource (rebuilt
from the origin it saved) and MessageEvent (internal=True). A fake gateway can only prove the
plugin's own logic; this proves those two calls against the real classes.

    <hermes venv python> tools/_limits_real_hermes.py <plugin.py> <work dir>
"""
import asyncio
import importlib.util
import json
import os
import shutil
import sys
import types

PLUGIN, WORK = sys.argv[1], sys.argv[2]
HERMES = os.path.join(os.environ["LOCALAPPDATA"], "hermes", "hermes-agent")
sys.path.insert(0, HERMES)

from gateway.config import Platform  # noqa: E402
from gateway.platforms.base import MessageEvent  # noqa: E402,F401
from gateway.session import SessionSource  # noqa: E402

os.makedirs(WORK, exist_ok=True)
shutil.copy(PLUGIN, os.path.join(WORK, "olivaw_core_plugin.py"))
spec = importlib.util.spec_from_file_location("olivaw_core_real",
                                              os.path.join(WORK, "olivaw_core_plugin.py"))
plug = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plug)

# A real source, as the gateway stores it for Walt's DM, round-tripped as the plugin does.
src = SessionSource(platform=Platform.TELEGRAM, chat_id="8114329186", chat_type="dm",
                    user_id="8114329186", user_name="Walt")
origin = src.to_dict()
json.dumps(origin)                    # pending.json must be able to hold it

seen = {}


class Adapter(object):
    async def handle_message(self, event):
        seen["event"] = event


class Entry(object):
    def __init__(self, sid):
        self.session_id = sid
        self.origin = src


class Store(object):
    def __init__(self):
        self._entries = {"agent:main:telegram:dm:8114329186": Entry("20261216_new")}

    def switch_session(self, key, sid):
        seen["switched"] = (key, sid)
        self._entries[key] = Entry(sid)
        return self._entries[key]


runner = types.SimpleNamespace(adapters={Platform.TELEGRAM: Adapter()}, session_store=Store(),
                               async_session_store=None,
                               _evict_cached_agent=lambda k: seen.setdefault("evicted", k))
rec = {"session_key": "agent:main:telegram:dm:8114329186", "session_id": "20261216_old",
       "origin": origin}
asyncio.run(plug._continue(runner, rec))

ev = seen.get("event")
out = {
    "origin_keys": sorted(origin),
    "is_real_message_event": type(ev).__name__ == "MessageEvent",
    "internal": getattr(ev, "internal", None),
    "text_is_continue": getattr(ev, "text", "") == plug.CONTINUE_TEXT,
    "platform": getattr(getattr(getattr(ev, "source", None), "platform", None), "value", None),
    "chat_id": getattr(getattr(ev, "source", None), "chat_id", None),
    "chat_type": getattr(getattr(ev, "source", None), "chat_type", None),
    "switched": seen.get("switched"),
    "evicted": seen.get("evicted"),
}
print("RESULT " + json.dumps(out))
