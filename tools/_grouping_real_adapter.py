# -*- coding: utf-8 -*-
"""Run under HERMES' OWN Python: does the floor really change the real adapter's delay?

Invoked by tools/test_grouping.py as:
    <hermes venv python> tools/_grouping_real_adapter.py <plugin.py> <settings dir>

Prints one JSON line: the delay the real `_flush_text_batch` slept for, per case.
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

# The adapter module, loaded the way the gateway knows it.
from hermes_cli import plugins as _hp  # noqa: E402,F401  (sets up hermes_plugins namespace)
spec = importlib.util.spec_from_file_location(
    "hermes_plugins.telegram_platform.adapter",
    os.path.join(HERMES, "plugins", "platforms", "telegram", "adapter.py"))
mod = importlib.util.module_from_spec(spec)
sys.modules.setdefault("hermes_plugins", types.ModuleType("hermes_plugins"))
sys.modules.setdefault("hermes_plugins.telegram_platform",
                       types.ModuleType("hermes_plugins.telegram_platform"))
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
TA = mod.TelegramAdapter

# The plugin, from a copy in WORK so its settings.json sits beside it as in a profile.
os.makedirs(WORK, exist_ok=True)
shutil.copy(PLUGIN, os.path.join(WORK, "olivaw_core_plugin.py"))
pspec = importlib.util.spec_from_file_location("olivaw_core_test",
                                               os.path.join(WORK, "olivaw_core_plugin.py"))
plug = importlib.util.module_from_spec(pspec)
pspec.loader.exec_module(plug)


def write(seconds):
    with open(os.path.join(WORK, "settings.json"), "w", encoding="utf-8") as fh:
        json.dump({"group_seconds": seconds}, fh)
    # mtime resolution on some filesystems is coarse; force a re-read
    plug._cache["mtime"] = None


def make():
    """An adapter carrying exactly what Hermes' __init__ sets for batching."""
    a = object.__new__(TA)
    a._text_batch_delay_seconds = 0.3
    a._text_batch_split_delay_seconds = 1.0
    a._pending_text_batches = {}
    a._pending_text_batch_tasks = {}
    a._drop_delayed_deliveries = False
    return a


async def measure(a, text):
    slept = []
    real = asyncio.sleep

    async def fake(d, *x, **k):
        slept.append(d)
        await real(0)
    asyncio.sleep = fake
    handled = []

    async def handle(ev):
        handled.append(ev.text)
    a.handle_message = handle
    ev = types.SimpleNamespace(text=text, _last_chunk_len=len(text), media_urls=[],
                               media_types=[])
    a._pending_text_batches["k"] = ev
    try:
        await a._flush_text_batch("k")
    finally:
        asyncio.sleep = real
    return {"slept": slept[0] if slept else None, "handled": len(handled)}


out = {}
before = make()                      # created BEFORE the plugin loads, like a live gateway
ok, why = plug.install_grouping(TA)
out["installed"] = [ok, why]
after = make()

write(12)
out["short_after"] = asyncio.run(measure(after, "hola"))
out["short_before"] = asyncio.run(measure(before, "hola"))
out["long"] = asyncio.run(measure(after, "x" * 2000))
out["split"] = asyncio.run(measure(after, "y" * 4050))
write(0)
out["off_short"] = asyncio.run(measure(after, "hola"))
out["off_long"] = asyncio.run(measure(after, "x" * 2000))
write(20)
out["live_change"] = asyncio.run(measure(after, "hola"))
out["reinstall"] = list(plug.install_grouping(TA))


async def burst():
    """Three messages, 0.3 s apart, under a 1 s window: the REAL enqueue + flush path."""
    a = make()
    a._text_batch_key = lambda ev: "chat"
    handled = []

    async def handle(ev):
        handled.append(ev.text)
    a.handle_message = handle
    for word in ("primero", "segundo", "tercero"):
        a._enqueue_text_event(types.SimpleNamespace(text=word, media_urls=[], media_types=[]))
        await asyncio.sleep(0.3)
    await asyncio.sleep(0.5)          # 0.8 s after the first: the window has NOT ended yet
    early = list(handled)
    await asyncio.sleep(1.2)          # now it has
    return {"before_quiet": early, "after_quiet": handled}


plug.settings()                       # keep the cache honest across the write below
with open(os.path.join(WORK, "settings.json"), "w", encoding="utf-8") as fh:
    json.dump({"group_seconds": 1}, fh)
plug._cache["mtime"] = None
out["burst"] = asyncio.run(burst())
print("RESULT " + json.dumps(out))
