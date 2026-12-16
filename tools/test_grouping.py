# -*- coding: utf-8 -*-
r"""Messages sent in a row become ONE message, and a follow-up never interrupts a task.

The complaint: the owner types three short messages a few seconds apart - one thought. The
agent starts on the first, the second arrives mid-task and kills it, and Telegram answers
"⚡ Interrupting current task. I'll respond to your message shortly." Then it answers the
second message without the first.

Two halves, tested separately because they live in different places:

  * before the agent starts - Olivaw's plugin floors the Telegram adapter's quiet period at
    the owner's window, so the burst is merged by Hermes' own code. Tested against a copy of
    Hermes' tier logic here, and against the REAL adapter under Hermes' own Python when
    this machine has it;
  * while it is working - Hermes' `steer` busy mode plus no busy acknowledgements, written
    by the manager into the profile's config.yaml and .env.

Run: python tools/test_grouping.py
"""

import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

from wizard import olivaw_plugin as M  # noqa: E402

BODY = os.path.join(ROOT, "src", "wizard", "olivaw_core_plugin.py")
PASSED, FAILED = [], []


def check(name, cond, extra=""):
    (PASSED if cond else FAILED).append(name)
    print(("  ok   " if cond else "  FAIL ") + name +
          (("\n       " + str(extra).encode("ascii", "replace").decode()[:400])
           if (extra and not cond) else ""))


def section(t):
    print("\n=== %s ===" % t)


def load_plugin(where):
    """The body as a profile would have it: a copy, with settings.json beside it."""
    os.makedirs(where, exist_ok=True)
    dst = os.path.join(where, "__init__.py")
    shutil.copy(BODY, dst)
    spec = importlib.util.spec_from_file_location("olivaw_core_%d" % len(PASSED + FAILED), dst)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def put(where, data, plug=None):
    with io.open(os.path.join(where, "settings.json"), "w", encoding="utf-8") as fh:
        fh.write(data if isinstance(data, str) else json.dumps(data))
    if plug is not None:
        plug._cache["mtime"] = None         # coarse mtimes: force the re-read


class HermesLikeAdapter(object):
    """Hermes' delay tiers, copied verbatim from _flush_text_batch, nothing else."""
    _SPLIT_THRESHOLD = 4000
    _TEXT_BATCH_FAST_LEN = 320
    _TEXT_BATCH_FAST_DELAY_S = 0.18
    _TEXT_BATCH_SHORT_LEN = 1024
    _TEXT_BATCH_SHORT_DELAY_S = 0.24

    def __init__(self):
        self._text_batch_delay_seconds = 0.3
        self._text_batch_split_delay_seconds = 1.0
        self._pending_text_batches = {}

    def _enqueue_text_event(self, event):
        pass

    def _text_batch_key(self, event):
        return "k"

    def delay(self, total_len, last_len):
        if last_len >= self._SPLIT_THRESHOLD:
            return self._text_batch_split_delay_seconds
        if total_len <= self._TEXT_BATCH_FAST_LEN:
            return min(self._text_batch_delay_seconds, self._TEXT_BATCH_FAST_DELAY_S)
        if total_len <= self._TEXT_BATCH_SHORT_LEN:
            return min(self._text_batch_delay_seconds, self._TEXT_BATCH_SHORT_DELAY_S)
        return self._text_batch_delay_seconds

    async def _flush_text_batch(self, key):
        pass


# ── the plugin ────────────────────────────────────────────────────────────────

def test_window(tmp):
    section("the window: what the owner set, or the default, never a crash")
    d = os.path.join(tmp, "w")
    p = load_plugin(d)
    check("no settings file means the default twelve seconds", p.window() == 12.0, p.window())
    put(d, {"group_seconds": 0}, p)
    check("0 means off - Hermes' own behaviour", p.window() == 0.0, p.window())
    put(d, {"group_seconds": 9000}, p)
    check("an absurd value is capped", p.window() == p.MAX_GROUP_SECONDS, p.window())
    put(d, {"group_seconds": "abc"}, p)
    check("a non-number falls back to the default", p.window() == 12.0, p.window())
    put(d, {"group_seconds": 20}, p)
    p.window()
    put(d, "{half a fi", None)              # a write caught mid-flight
    check("a half-written file keeps the last good value", p.window() == 20.0, p.window())


def test_floor_on_hermes_tiers(tmp):
    section("every one of Hermes' delay tiers resolves to the window")
    d = os.path.join(tmp, "t")
    p = load_plugin(d)

    class A(HermesLikeAdapter):
        pass
    before = A()                            # a live adapter that existed before the plugin
    ok, why = p.install_grouping(A)
    check("the floor goes in", ok, why)
    after = A()
    put(d, {"group_seconds": 12}, p)
    for label, total, last in (("a short message", 10, 10), ("a paragraph", 600, 600),
                               ("a long one", 2000, 2000), ("Telegram's own split", 4100, 4096)):
        check("%s waits the window" % label, after.delay(total, last) == 12.0,
              after.delay(total, last))
    check("an adapter created before the plugin loaded is covered too",
          before.delay(10, 10) == 12.0, before.delay(10, 10))
    put(d, {"group_seconds": 0}, p)
    check("off gives Hermes back its own short delay", after.delay(10, 10) == 0.18,
          after.delay(10, 10))
    check("and its own long delay", after.delay(2000, 2000) == 0.3, after.delay(2000, 2000))
    check("and its split delay", after.delay(4100, 4096) == 1.0, after.delay(4100, 4096))
    after._text_batch_delay_seconds = 0.5   # Hermes (or an operator) writing its own value
    check("a value Hermes writes is kept as the base", after.delay(2000, 2000) == 0.5,
          after.delay(2000, 2000))
    put(d, {"group_seconds": 30}, p)
    check("a new window is picked up live, no restart", after.delay(10, 10) == 30.0,
          after.delay(10, 10))
    check("installing twice changes nothing", p.install_grouping(A)[0])


def test_refuses_a_moved_hermes(tmp):
    section("if Hermes moved its batching, the plugin does nothing and says why")
    d = os.path.join(tmp, "m")
    p = load_plugin(d)

    class Moved(object):
        _TEXT_BATCH_FAST_DELAY_S = 0.18
    ok, why = p.install_grouping(Moved)
    check("it refuses", not ok, why)
    check("and the reason names what is missing", "_flush_text_batch" in why, why)
    check("and it touched nothing", Moved.__dict__["_TEXT_BATCH_FAST_DELAY_S"] == 0.18)


def test_waits_for_hermes(tmp):
    section("at boot Telegram loads AFTER plugins - the plugin waits for it")
    # The first live gateway logged exactly this and grouped nothing:
    #   "no Telegram adapter to tune (No module named 'hermes_plugins.telegram_platform')"
    import inspect
    import threading
    import time
    import types
    d = os.path.join(tmp, "boot")
    p = load_plugin(d)

    class TelegramAdapter(HermesLikeAdapter):
        _TEXT_BATCH_FAST_DELAY_S = 0.18     # defined on this class, as in Hermes

    name = "hermes_plugins_fake.telegram_platform.adapter"
    sys.modules.pop(name, None)
    t = threading.Thread(target=p._install_when_loaded, kwargs={"timeout": 5, "every": 0.05})
    t.start()
    time.sleep(0.3)
    floored = lambda: isinstance(inspect.getattr_static(TelegramAdapter,  # noqa: E731
                                                        "_TEXT_BATCH_FAST_DELAY_S"), p._Floor)
    check("nothing is touched before the module exists", not floored())
    mod = types.ModuleType(name)
    mod.TelegramAdapter = TelegramAdapter
    sys.modules[name] = mod
    t.join(3)
    try:
        check("it installs as soon as the module appears", floored())
        check("found by what it exposes, not by an import path that did not exist yet",
              p._telegram_adapter_class() is TelegramAdapter)
    finally:
        sys.modules.pop(name, None)
    check("and with no Telegram at all it gives up quietly instead of erroring",
          p._install_when_loaded(timeout=0.2, every=0.05) is False)


def test_real_adapter(tmp):
    section("against Hermes' REAL Telegram adapter, under Hermes' own Python")
    hpy = os.path.join(os.environ.get("LOCALAPPDATA", ""), "hermes", "hermes-agent",
                       "venv", "Scripts", "python.exe")
    if not os.path.isfile(hpy):
        print("  ..   (no Hermes on this machine; the real-adapter cases are skipped)")
        return
    p = subprocess.run([hpy, os.path.join(ROOT, "tools", "_grouping_real_adapter.py"),
                        BODY, os.path.join(tmp, "real")],
                       capture_output=True, text=True, timeout=180,
                       env=dict(os.environ, PYTHONIOENCODING="utf-8"))
    line = [ln for ln in p.stdout.splitlines() if ln.startswith("RESULT ")]
    if not line:
        check("the real adapter ran", False, (p.stderr or p.stdout)[-600:])
        return
    r = json.loads(line[0][len("RESULT "):])
    check("the floor installs on the real class", r["installed"][0], r["installed"])
    check("a short message waits the window", r["short_after"]["slept"] == 12.0, r["short_after"])
    check("on an adapter that existed before too", r["short_before"]["slept"] == 12.0)
    check("a long one too", r["long"]["slept"] == 12.0, r["long"])
    check("and Telegram's own split", r["split"]["slept"] == 12.0, r["split"])
    check("off restores Hermes' 0.18 s", r["off_short"]["slept"] == 0.18, r["off_short"])
    check("and its 0.3 s", r["off_long"]["slept"] == 0.3, r["off_long"])
    check("a changed window applies live", r["live_change"]["slept"] == 20.0, r["live_change"])
    # The point of all of it, through Hermes' own enqueue and flush:
    check("three messages in a row arrive as ONE, after the quiet",
          r["burst"]["after_quiet"] == ["primero\nsegundo\ntercero"], r["burst"])
    check("and nothing is dispatched while the owner is still typing",
          r["burst"]["before_quiet"] == [], r["burst"])


# ── the manager ───────────────────────────────────────────────────────────────

CONFIGS = {
    "absent": "model:\n  default: claude-code\n",
    "interrupt": "display:\n  busy_input_mode: interrupt\n  tool_progress: new\n",
    "steer": "display:\n  tool_progress: new\n  busy_input_mode: steer\n",
    "quoted": "display:\n  busy_input_mode: 'steer'  # set by Olivaw\n",
    "nested": ("display:\n  platforms:\n    whatsapp:\n      busy_input_mode: steer\n"
               "model:\n  default: x\n"),
    "four": "display:\n    busy_input_mode: steer\n",
}


def test_reading_config(tmp):
    section("reading what Hermes is set to, without spawning Hermes")
    for name, text in CONFIGS.items():
        got = M._scalar(text, "display", "busy_input_mode")
        want = {"absent": None, "interrupt": "interrupt", "steer": "steer",
                "quoted": "steer", "nested": None, "four": "steer"}[name]
        check("busy_input_mode, %s config" % name, got == want, got)
    check("a key under a platform is not taken for the global one",
          M._scalar(CONFIGS["nested"], "display", "busy_input_mode") is None)

    block = "plugins:\n  enabled:\n    - olivaw-extra-whatsapp\n    - olivaw-core\nother: 1\n"
    flow = "plugins:\n  enabled: [olivaw-core, x]\n"
    none_ = "plugins:\n  disabled:\n    - olivaw-core\n"
    for name, text, want in (("a block list", block, True), ("a flow list", flow, True),
                             ("the disabled list", none_, False)):
        h = os.path.join(tmp, "en-" + name.replace(" ", "-"))
        os.makedirs(h, exist_ok=True)
        with io.open(os.path.join(h, "config.yaml"), "w", encoding="utf-8") as fh:
            fh.write(text)
        check("enabled is read from %s" % name, M.enabled(home=h) is want, M._enabled_list(h))


class FakeCtl(object):
    """hermes_ctl without Hermes: records the writes and makes them real on disk."""

    def __init__(self, home):
        self.home_dir, self.calls = home, []

    def home(self, profile=None):
        return self.home_dir

    def config_set(self, key, value, hermes=None, profile=None):
        self.calls.append(("config", key, value))
        path = os.path.join(self.home_dir, "config.yaml")
        text = io.open(path, encoding="utf-8").read() if os.path.exists(path) else ""
        section_, k = key.split(".", 1)
        lines = [ln for ln in text.splitlines() if not ln.strip().startswith(k + ":")]
        if (section_ + ":") not in lines:
            lines.append(section_ + ":")
        i = lines.index(section_ + ":")
        lines.insert(i + 1, "  %s: %s" % (k, value))
        io.open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
        return {"ok": True}

    def set_env_vars(self, updates, hermes=None, profile=None):
        self.calls.append(("env",) + tuple(updates.items())[0])
        path = os.path.join(self.home_dir, ".env")
        keep = []
        if os.path.exists(path):
            keep = [ln for ln in io.open(path, encoding="utf-8").read().splitlines()
                    if not any(ln.startswith(k + "=") for k in updates)]
        keep += ["%s=%s" % kv for kv in updates.items()]
        io.open(path, "w", encoding="utf-8").write("\n".join(keep) + "\n")
        return {"ok": True}

    def _run(self, args, hermes=None, timeout=60, profile=None):
        self.calls.append(("run",) + tuple(args))
        if args[:2] == ["plugins", "enable"]:
            path = os.path.join(self.home_dir, "config.yaml")
            text = io.open(path, encoding="utf-8").read() if os.path.exists(path) else ""
            io.open(path, "w", encoding="utf-8").write(
                text + "plugins:\n  enabled:\n    - %s\n" % args[2])
        return {"ok": True, "out": "", "err": ""}


def test_ensure(tmp):
    section("ensure: plugin written, enabled, Hermes in steer mode - and then nothing")
    home = os.path.join(tmp, "profile")
    os.makedirs(home)
    io.open(os.path.join(home, "config.yaml"), "w", encoding="utf-8").write(
        "model:\n  default: claude-code\n")
    io.open(os.path.join(home, ".env"), "w", encoding="utf-8").write(
        "TELEGRAM_BOT_TOKEN=x\n")
    fake = FakeCtl(home)
    real = M.hermes_ctl
    M.hermes_ctl = fake
    try:
        r = M.ensure("heraldo", "hermes.exe", home=home)
        check("first pass succeeds", r["ok"], r)
        check("and says the gateway must restart to see it", r["restart"] is True, r)
        d = os.path.join(home, "plugins", "olivaw-core")
        check("the body is copied verbatim",
              io.open(os.path.join(d, "__init__.py"), encoding="utf-8").read()
              == io.open(BODY, encoding="utf-8").read())
        check("with a manifest Hermes can read",
              "name: olivaw-core" in io.open(os.path.join(d, "plugin.yaml"),
                                             encoding="utf-8").read())
        check("it is enabled WITHOUT the right to replace built-in tools",
              ("run", "plugins", "enable", "olivaw-core", "--no-allow-tool-override")
              in fake.calls, fake.calls)
        check("follow-ups steer into the running task",
              ("config", "display.busy_input_mode", "steer") in fake.calls, fake.calls)
        check("and the busy bubbles are off",
              ("env", M.BUSY_ACK_ENV, "false") in fake.calls, fake.calls)
        check("the owner's other .env lines are untouched",
              "TELEGRAM_BOT_TOKEN=x" in io.open(os.path.join(home, ".env"),
                                                encoding="utf-8").read())

        fake.calls[:] = []
        r2 = M.ensure("heraldo", "hermes.exe", home=home)
        check("a second pass writes nothing", fake.calls == [], fake.calls)
        check("and asks for no restart", r2["restart"] is False, r2)

        section("changing the window: only on/off restarts the gateway")
        fake.calls[:] = []
        r3 = M.set_group_seconds(25, "heraldo", "hermes.exe", home=home)
        check("a new number of seconds is saved", M.group_seconds(home=home) == 25, r3)
        check("and needs no restart - the plugin re-reads it", r3["restart"] is False, r3)
        check("and spawns nothing", fake.calls == [], fake.calls)
        check("an out-of-range value is clamped",
              M.set_group_seconds(1, "heraldo", "x", home=home)["seconds"] == M.MIN_GROUP_SECONDS)

        fake.calls[:] = []
        r4 = M.set_group_seconds(0, "heraldo", "hermes.exe", home=home)
        check("switching it off puts Hermes back to interrupt",
              ("config", "display.busy_input_mode", "interrupt") in fake.calls, fake.calls)
        check("and the bubbles back on", ("env", M.BUSY_ACK_ENV, "true") in fake.calls,
              fake.calls)
        check("which does need a restart", r4["restart"] is True, r4)
        st = M.status("heraldo", home=home)
        check("status reports it off", st["grouping"] is False and st["group_seconds"] == 0, st)
        check("with nothing pending", st["hermes_pending"] == [], st)
    finally:
        M.hermes_ctl = real


def test_wiring():
    section("the supervisor and the console use it")
    lsrc = io.open(os.path.join(ROOT, "src", "launcher.py"), encoding="utf-8").read()
    main_body = lsrc.split("def main(", 1)[1]
    check("the supervisor ensures it at start", "_ensure_olivaw_plugin()" in main_body)
    check("and again on the update poll, for agents created later",
          main_body.count("_ensure_olivaw_plugin()") >= 2)
    check("a change waits for the agent to be free, then restarts that gateway",
          '_skill_needs_reload(r["profile"], "olivaw plugin")' in lsrc)
    ssrc = io.open(os.path.join(ROOT, "src", "wizard", "wizard_server.py"),
                   encoding="utf-8").read()
    check("the console can read the setting", 'route == "grouping/get"' in ssrc)
    check("and change it", 'route == "grouping/set"' in ssrc)
    check("and a change that needs a restart is queued, not done mid-reply",
          "_queue_gateway_reload(prof)" in ssrc.split('route == "grouping/set"', 1)[1][:600])


def main():
    tmp = tempfile.mkdtemp(prefix="olivaw-grouping-")
    try:
        test_window(tmp)
        test_floor_on_hermes_tiers(tmp)
        test_refuses_a_moved_hermes(tmp)
        test_waits_for_hermes(tmp)
        test_real_adapter(tmp)
        test_reading_config(tmp)
        test_ensure(tmp)
        test_wiring()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d passed, %d failed" % (len(PASSED), len(FAILED)))
    for f in FAILED:
        print("  - " + f)
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
