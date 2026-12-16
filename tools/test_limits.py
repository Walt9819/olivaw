# -*- coding: utf-8 -*-
r"""A usage limit is said once, in the chat it happened in, and the task resumes by itself.

Read off this machine's bridge log before any of this existed::

    You've hit your 5-hour limit · resets 10:30pm (America/Mexico_City)      (hundreds)
    You've hit your weekly limit · resets Dec 15, 2am (America/Mexico_City)  (189 times, one)

Each was an ordinary error: retried on the fallback model (same account, same limit),
returned as a 500, retried by Hermes, reported to the owner as a generic failure in English.
The resume path also DROPPED the conversation's Claude session on any error, so the turn
after a limit started cold. And the owner had to come back hours later and type "continúa".

Four layers, tested where each lives:

  * usage_limits  - the wording (Claude's verbatim; Codex's from its source) and the time;
  * the bridge    - over real HTTP with a fake brain: the notice ends the turn, nothing is
                    retried or relaunched while paused, the session map survives;
  * the plugin    - with a fake gateway: the promise is made only when the continuation is
                    really scheduled, "no continúes" cancels, the continuation goes to the
                    same chat as an internal event, once;
  * real Hermes   - the plugin's SessionSource/MessageEvent calls against Hermes' own classes.

Run: python tools/test_limits.py
"""

import asyncio
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
import urllib.error
import urllib.request
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
TMP = tempfile.mkdtemp(prefix="olivaw-limits-")
os.environ["OLIVAW_INSTALL_DIR"] = TMP          # before the bridge is imported

import usage_limits as U  # noqa: E402

BODY = os.path.join(ROOT, "src", "wizard", "olivaw_core_plugin.py")
PASSED, FAILED = [], []

REAL = {
    "5h": "RuntimeError: claude reported error: You've hit your 5-hour limit · resets 10:30pm "
          "(America/Mexico_City)",
    "session": "You've hit your session limit · resets 7:10pm (America/Mexico_City)",
    "weekly_date": "You've hit your weekly limit · resets Dec 15, 2am (America/Mexico_City)",
    "weekly_clock": "You've hit your weekly limit · resets 2am (America/Mexico_City)",
}
# 2026-12-09 19:34 local - the minute of the first 10:30pm limit in the log.
NOW = datetime(2026, 12, 9, 19, 34).timestamp()


def check(name, cond, extra=""):
    (PASSED if cond else FAILED).append(name)
    print(("  ok   " if cond else "  FAIL ") + name +
          (("\n       " + str(extra).encode("ascii", "replace").decode()[:400])
           if (extra and not cond) else ""))


def section(t):
    print("\n=== %s ===" % t)


def local(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M")


# ── 1. the wording and the time ──────────────────────────────────────────────

def test_parse():
    section("the limit, read from what the brain actually says")
    i = U.parse(REAL["5h"], NOW)
    check("the 5-hour limit is recognised", i and i["kind"] == "5h", i)
    check("it resets tonight at 10:30pm", i and local(i["resets_at"]) == "2026-12-09 22:30",
          i and local(i["resets_at"]))
    check("the timezone it was given in is kept", i and i["tz"] == "America/Mexico_City")
    check("the line is kept without the bridge's own prefix",
          i and i["raw"].startswith("You've hit your 5-hour"), i and i["raw"])
    i = U.parse(REAL["session"], NOW)
    check("'session limit' is the same five-hour window", i and i["kind"] == "5h", i)
    check("a clock time already past today means tomorrow",
          i and local(i["resets_at"]) == "2026-12-10 19:10", i and local(i["resets_at"]))
    i = U.parse(REAL["weekly_date"], NOW)
    check("the weekly limit is recognised", i and i["kind"] == "weekly", i)
    check("with its date", i and local(i["resets_at"]) == "2026-12-15 02:00",
          i and local(i["resets_at"]))
    i = U.parse(REAL["weekly_clock"], NOW)
    check("a weekly reset given as a bare clock time is the next one",
          i and local(i["resets_at"]) == "2026-12-10 02:00", i and local(i["resets_at"]))
    i = U.parse("Claude AI usage limit reached|1765400000", NOW)
    check("the older Claude Code form, an epoch, is read too",
          i and i["resets_at"] == 1765400000.0, i)

    section("Codex, from its source (it is not installed here to capture it from)")
    i = U.parse("codex: You've hit your usage limit. Upgrade to Pro or try again in 2 days "
                "4 hours 3 minutes.", NOW)
    check("'try again in ...' becomes a time", i and abs(i["resets_at"] - NOW -
                                                         (2 * 86400 + 4 * 3600 + 180)) < 1, i)
    check("and its '4 hours' does not make it the five-hour limit", i and i["kind"] == "usage", i)
    i = U.parse("codex: You've hit your usage limit. Visit https://chatgpt.com/codex/settings/"
                "usage to purchase more credits or try again at 5:09 PM.", NOW)
    check("'try again at 5:09 PM' (already past) is tomorrow",
          i and local(i["resets_at"]) == "2026-12-10 17:09", i and local(i["resets_at"]))
    i = U.parse("codex: You've hit your usage limit. Try again later.", NOW)
    check("a limit with no time it can read is still a limit", i is not None, i)
    check("with an estimated reset, marked as such",
          i and i["estimated"] and abs(i["resets_at"] - NOW - U.ESTIMATE_S) < 1, i)

    section("and what is NOT a usage limit stays an ordinary error")
    for s in ("claude reported error: Overloaded (529)", "HTTP 429 rate limited by upstream",
              "model claude-fable-5 not found", "claude exited 1: ENOENT",
              "Prompt is too long", ""):
        check("not a limit: %r" % s[:40], U.parse(s, NOW) is None, U.parse(s, NOW))


def test_notice():
    section("how it is said")
    i = U.parse(REAL["5h"], NOW)
    n = U.notice(i, "Claude", NOW)
    check("it starts with the sentence the plugin looks for", n.startswith(U.SENTINEL), n)
    check("it names which limit", "(el de 5 horas)" in n, n)
    check("and when, in words", "hoy a las 10:30 p. m." in n, n)
    check("and ends with exactly one period", n.endswith("p. m.") and not n.endswith(".."), n)
    check("it promises nothing - continuing is the plugin's to say",
          "retomo" not in n.lower() and "continú" not in n.lower(), n)
    w = U.parse(REAL["weekly_date"], NOW)
    check("a reset days away names the day", "el martes a las 2:00 a. m." in U.notice(w, "Claude", NOW),
          U.notice(w, "Claude", NOW))
    e = U.parse("codex: You've hit your usage limit. Try again later.", NOW)
    check("an estimate says so", "aproximadamente" in U.notice(e, "Codex", NOW),
          U.notice(e, "Codex", NOW))


def test_state():
    section("who knows about it: limits.json, per bridge")
    d = tempfile.mkdtemp(dir=TMP)
    i = U.parse(REAL["5h"], NOW)
    U.record(d, 8794, i, now=NOW)
    check("recorded under the bridge's port", U.active(d, 8794, now=NOW) is not None)
    check("not under another", U.active(d, 8792, now=NOW) is None)
    check("still in force a minute before the reset", U.active(d, 8794, now=i["resets_at"] - 60))
    check("and over once the reset and its margin have passed",
          U.active(d, 8794, now=i["resets_at"] + U.GRACE_S + 1) is None)
    U.record(d, 8794, i, now=NOW + 30)          # the same pause, seen again
    check("the same pause seen twice is ONE line of history", len(U.history(d)) == 1,
          U.history(d))
    check("clearing it works", U.clear(d, 8794) and U.active(d, 8794, now=NOW) is None)


# ── 2. the bridge, over HTTP, with a fake brain ──────────────────────────────

import claude_bridge as B  # noqa: E402

# The bridge's session map is a tracked file next to it; a test must never write there.
B.SESSIONS = B.SessionStore(os.path.join(TMP, "sessions_map.json"))


class FakeBrain(object):
    def __init__(self):
        self.calls, self.mode = [], "limit"

    def __call__(self, prompt, model=None, effort=None, resume=None, persist=False,
                 read_images=False, image_paths=None):
        self.calls.append({"model": model, "resume": resume})
        if self.mode == "limit":
            raise RuntimeError("claude reported error: " + REAL["5h"].split("error: ", 1)[1])
        return "Listo, ya quedó.", {"prompt_tokens": 1, "completion_tokens": 1,
                                    "total_tokens": 2}, "sess-new"


def content(body):
    """The assistant text of a reply, plain JSON or an SSE stream - decoded, not escaped."""
    if body.lstrip().startswith("data:"):
        out = []
        for line in body.splitlines():
            if line.startswith("data:") and "[DONE]" not in line:
                for ch in json.loads(line[5:]).get("choices", []):
                    out.append((ch.get("delta") or {}).get("content") or "")
        return "".join(out)
    try:
        return json.loads(body)["choices"][0]["message"]["content"] or ""
    except (ValueError, KeyError, IndexError, TypeError):
        return ""


def post(port, body, timeout=20):
    req = urllib.request.Request("http://127.0.0.1:%d/v1/chat/completions" % port,
                                 data=json.dumps(body).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")


DECISION = {"messages": [{"role": "user", "content": "prepara el reporte"}],
            "tools": [{"type": "function", "function": {"name": "terminal",
                                                        "parameters": {"type": "object"}}}]}


def test_bridge():
    section("the bridge: a limit ends the turn with the reason, not a 500")
    brain = FakeBrain()
    B._run_engine = brain
    B._LIMIT.update(info=None, probed=0.0)
    srv = B.ExclusiveHTTPServer(("127.0.0.1", 0), B.Handler)
    port = srv.server_address[1]
    B.PORT = port
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        st, body = post(port, DECISION)
        check("the turn is answered (200), not failed", st == 200, (st, body[:200]))
        msg = json.loads(body)["choices"][0]
        check("as a final answer", msg["finish_reason"] == "stop", msg)
        check("that is the limit sentence", msg["message"]["content"].startswith(U.SENTINEL),
              msg["message"]["content"])
        check("the brain was asked ONCE - no retry on the fallback model",
              len(brain.calls) == 1, brain.calls)
        rec = U.active(TMP, port)
        check("the pause is recorded for this bridge", rec is not None, rec)
        check("with its reset time", rec and rec["kind"] == "5h", rec)

        st, body = post(port, DECISION)
        check("while paused the next turn gets the same answer", st == 200 and
              content(body).startswith(U.SENTINEL), body[:200])
        check("WITHOUT launching the brain again", len(brain.calls) == 1, brain.calls)

        st, body = post(port, dict(DECISION, stream=True))
        check("a streamed turn gets the sentence too",
              st == 200 and content(body).startswith(U.SENTINEL), body[:300])

        st, body = post(port, {"messages": [{"role": "user", "content": "resume esto"}]})
        check("a plain request (a summary, a title) FAILS rather than becoming that sentence",
              st == 429 and "usage_limit" in body and U.SENTINEL not in body, (st, body[:200]))

        B._LIMIT["probed"] = time.time() - B.LIMIT_PROBE_S - 1
        post(port, DECISION)
        check("every ten minutes one real attempt still goes out", len(brain.calls) == 2,
              brain.calls)

        section("the bridge: when the limit is over, it forgets it")
        B._LIMIT["info"]["resets_at"] = time.time() - U.GRACE_S - 5
        brain.mode = "ok"
        st, body = post(port, DECISION)
        check("the brain answers again", st == 200 and "ya qued" in content(body), body[:200])
        check("and the pause is cleared everywhere", B._LIMIT["info"] is None and
              U.active(TMP, port) is None, (B._LIMIT, U.active(TMP, port)))

        section("the bridge: a limit does not cost the conversation its session")
        brain.mode = "limit"
        B._LIMIT.update(info=None, probed=0.0)
        convo = [m for m in DECISION["messages"] if m.get("role") != "system"]
        fp = B._hash_msgs(convo[:1])
        B.SESSIONS.put(fp, {"session_id": "keep-me", "sent_count": 1,
                            "prefix_hash": B._hash_msgs(convo[:1]),
                            "system_hash": B._hash_text(""), "tools_hash": "", "engine": B.ENGINE})
        more = {"messages": DECISION["messages"] + [{"role": "assistant", "content": "ok"},
                                                    {"role": "user", "content": "sigue"}],
                "tools": DECISION["tools"]}
        brain.calls[:] = []
        post(port, more)
        check("the turn tried to RESUME the conversation's session",
              brain.calls and brain.calls[0]["resume"] == "keep-me", brain.calls)
        check("and after the limit the mapping is still there, for the continuation",
              (B.SESSIONS.get(fp) or {}).get("session_id") == "keep-me", B.SESSIONS.get(fp))
        check("no cold retry with the whole conversation", len(brain.calls) == 1, brain.calls)
    finally:
        srv.shutdown()
        B._LIMIT.update(info=None, probed=0.0)


# ── 3. the plugin, with a fake gateway ───────────────────────────────────────

class Source(object):
    def __init__(self, platform="telegram", chat_id="8114329186", thread_id=None):
        self.platform = types.SimpleNamespace(value=platform)
        self.chat_id, self.thread_id = chat_id, thread_id
        self.chat_type = "dm"

    def to_dict(self):
        return {"platform": self.platform.value, "chat_id": self.chat_id,
                "thread_id": self.thread_id, "chat_type": self.chat_type}

    @classmethod
    def from_dict(cls, d):
        return cls(d.get("platform"), d.get("chat_id"), d.get("thread_id"))


class Event(object):
    def __init__(self, text="", source=None, internal=False, **_):
        self.text, self.source, self.internal = text, source, internal


class Adapter(object):
    def __init__(self):
        self.handled, self.sent = [], []

    async def handle_message(self, event):
        self.handled.append(event)

    async def send(self, chat_id=None, content=None, **_):
        self.sent.append((chat_id, content))


def fake_gateway():
    """sys.modules entries the plugin imports at continuation time, and a live loop."""
    for name in ("gateway", "gateway.run", "gateway.platforms", "gateway.platforms.base",
                 "gateway.session"):
        sys.modules[name] = types.ModuleType(name)
    sys.modules["gateway.platforms.base"].MessageEvent = Event
    sys.modules["gateway.session"].SessionSource = Source
    loop = asyncio.new_event_loop()
    threading.Thread(target=loop.run_forever, daemon=True).start()
    tg, wa = Adapter(), Adapter()

    class Entry(object):
        def __init__(self, sid, src):
            self.session_id, self.origin = sid, src

    switched = []

    class Async(object):
        async def switch_session(self, key, sid):
            switched.append((key, sid))
            store._entries[key] = Entry(sid, store._entries[key].origin)

    store = types.SimpleNamespace(_entries={
        "agent:main:telegram:dm:8114329186": Entry("S-owner", Source()),
        "agent:main:whatsapp:dm:5215500": Entry("S-customer", Source("whatsapp", "5215500")),
    })
    runner = types.SimpleNamespace(
        _gateway_loop=loop, session_store=store, async_session_store=Async(),
        adapters={"telegram": tg, "whatsapp": wa}, evicted=[])
    runner._evict_cached_agent = runner.evicted.append
    # adapters are keyed by Platform in Hermes; the fake source's platform must find them
    runner.adapters = _Keyed(runner.adapters)
    sys.modules["gateway.run"]._gateway_runner_ref = lambda: runner
    return runner, tg, wa, switched, loop


class _Keyed(dict):
    def get(self, k, d=None):
        return dict.get(self, getattr(k, "value", k), d)

    def __iter__(self):
        return iter(dict.keys(self))


def load_plugin(where):
    os.makedirs(where, exist_ok=True)
    dst = os.path.join(where, "__init__.py")
    shutil.copy(BODY, dst)
    spec = importlib.util.spec_from_file_location("olivaw_core_lim_%d" % len(PASSED), dst)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod._ensure_scheduler = lambda: None          # ticks are driven by the test
    return mod


def settle(loop):
    asyncio.run_coroutine_threadsafe(asyncio.sleep(0.05), loop).result(5)


def test_plugin():
    section("the plugin: the promise is added only when the continuation is scheduled")
    runner, tg, wa, switched, loop = fake_gateway()
    d = os.path.join(TMP, "plug")
    p = load_plugin(d)
    inst = os.path.join(TMP, "inst")
    os.makedirs(inst, exist_ok=True)
    with io.open(os.path.join(d, "settings.json"), "w", encoding="utf-8") as fh:
        json.dump({"install_dir": inst, "bridge_port": 8794}, fh)
    p._cache["mtime"] = None
    notice = U.notice(U.parse(REAL["5h"], time.time()), "Claude")

    check("without a recorded pause nothing is promised",
          p.transform_llm_output(response_text=notice, session_id="S-owner",
                                 platform="telegram") is None)
    lim = {"kind": "5h", "resets_at": time.time() + 3600}
    U.record(inst, 8794, lim)

    check("any other answer is left alone",
          p.transform_llm_output(response_text="Hola", session_id="S-owner",
                                 platform="telegram") is None)
    out = p.transform_llm_output(response_text=notice, session_id="S-owner", platform="telegram")
    check("the limit sentence gets the promise", out and out.startswith(notice) and
          p.PROMISE in out, out)
    check("and how to refuse it", out and "no continúes" in out, out)
    pend = p.load_pending()
    rec = pend.get("agent:main:telegram:dm:8114329186")
    check("the continuation is recorded for THAT chat's session",
          rec and rec["session_id"] == "S-owner" and rec["origin"]["chat_id"] == "8114329186",
          pend)
    check("for when the limit resets", rec and abs(rec["resets_at"] - lim["resets_at"]) < 1, rec)

    section("the plugin: a customer never hears about plans and limits")
    out = p.transform_llm_output(response_text=notice, session_id="S-customer",
                                 platform="whatsapp")
    check("a WhatsApp customer gets a plain 'one moment'", out == p.CUSTOMER_NOTICE, out)
    check("with no mention of the limit", out and "límite" not in out and "Claude" not in out)
    check("and their answer is scheduled too",
          "agent:main:whatsapp:dm:5215500" in p.load_pending())
    U.clear(inst, 8794)
    out = p.transform_llm_output(response_text=notice, session_id="S-customer",
                                 platform="whatsapp")
    check("even when nothing could be scheduled, the customer never sees the sentence",
          out == p.CUSTOMER_LATER, out)
    U.record(inst, 8794, lim)

    section("the plugin: switched off means no promise")
    with io.open(os.path.join(d, "settings.json"), "w", encoding="utf-8") as fh:
        json.dump({"install_dir": inst, "bridge_port": 8794, "auto_continue": False}, fh)
    p._cache["mtime"] = None
    check("auto_continue off leaves the bare sentence",
          p.transform_llm_output(response_text=notice, session_id="S-owner",
                                 platform="telegram") is None)
    with io.open(os.path.join(d, "settings.json"), "w", encoding="utf-8") as fh:
        json.dump({"install_dir": inst, "bridge_port": 8794}, fh)
    p._cache["mtime"] = None

    section("the plugin: 'no continúes' cancels, and is confirmed")
    for t in ("No continúes", "no sigas, por favor", "Ya no", "cancela la tarea", "Olvídalo",
              "don't continue"):
        check("cancel: %r" % t, p.is_cancel(t))
    for t in ("continúa", "sí, sigue", "no sé qué hacer con el informe, continúa",
              "¿ya terminaste?", "otra cosa: mándame el PDF"):
        check("not a cancel: %r" % t, not p.is_cancel(t))
    other = p.pre_gateway_dispatch(event=Event("¿y el reporte?", Source(chat_id="999")),
                                   gateway=runner)
    check("a message from another chat does not touch this one", other is None and
          "agent:main:telegram:dm:8114329186" in p.load_pending())
    keep = p.pre_gateway_dispatch(event=Event("¿cómo vas?", Source()), gateway=runner)
    check("another message while still limited keeps the promise",
          keep is None and "agent:main:telegram:dm:8114329186" in p.load_pending())
    r = p.pre_gateway_dispatch(event=Event("no continúes", Source()), gateway=runner)
    settle(loop)
    check("'no continúes' is handled here, not sent to the brain",
          r and r.get("action") == "skip", r)
    check("the continuation is gone", "agent:main:telegram:dm:8114329186" not in p.load_pending())
    check("and the owner is told so, in that chat",
          tg.sent and tg.sent[-1] == ("8114329186", p.CANCELLED), tg.sent)

    section("the plugin: the continuation goes back to the same chat, once")
    lim = {"kind": "5h", "resets_at": time.time() - p.GRACE_S - 1}
    U.record(inst, 8794, {"kind": "5h", "resets_at": time.time() + 3600})
    p.transform_llm_output(response_text=notice, session_id="S-owner", platform="telegram")
    data = p.load_pending()
    data["agent:main:telegram:dm:8114329186"]["resets_at"] = lim["resets_at"]
    data.pop("agent:main:whatsapp:dm:5215500", None)
    p.save_pending(data)
    U.clear(inst, 8794)
    check("nothing is sent before the reset", p.tick(now=lim["resets_at"]) == 0)
    # Hermes rotated the owner's session while we waited.
    runner.session_store._entries["agent:main:telegram:dm:8114329186"].session_id = "S-rotated"
    n = p.tick()
    settle(loop)
    settle(loop)
    check("at the reset it is sent", n == 1, n)
    ev = tg.handled[-1] if tg.handled else None
    check("as an INTERNAL event - never interrupts, never asks for authorisation",
          ev is not None and ev.internal is True, ev and vars(ev))
    check("into the same chat", ev is not None and ev.source.chat_id == "8114329186")
    check("telling the agent to pick the task up", ev is not None and ev.text == p.CONTINUE_TEXT)
    check("after putting the task's own session back under that chat",
          switched == [("agent:main:telegram:dm:8114329186", "S-owner")], switched)
    check("and dropping the cached agent so the session is reloaded",
          runner.evicted == ["agent:main:telegram:dm:8114329186"], runner.evicted)
    check("and never twice", p.tick() == 0 and len(tg.handled) == 1, tg.handled)

    section("the plugin: the owner writing after the reset takes over")
    key = "agent:main:telegram:dm:8114329186"
    sid = runner.session_store._entries[key].session_id     # whatever the chat has NOW
    U.record(inst, 8794, {"kind": "5h", "resets_at": time.time() + 3600})
    p.transform_llm_output(response_text=notice, session_id=sid, platform="telegram")
    check("(a continuation is scheduled to begin with)", key in p.load_pending())
    U.clear(inst, 8794)
    p.pre_gateway_dispatch(event=Event("ya volví, sigue con lo del reporte", Source()),
                           gateway=runner)
    check("her message replaces the scheduled one",
          "agent:main:telegram:dm:8114329186" not in p.load_pending())

    section("the plugin: it gives up after three tries")
    U.record(inst, 8794, {"kind": "5h", "resets_at": time.time() + 3600})
    outs = [p.transform_llm_output(response_text=notice, session_id=sid,
                                   platform="telegram") for _ in range(4)]
    check("three promises", all(p.PROMISE in (o or "") for o in outs[:3]), outs[:3])
    check("then it says it stopped trying", outs[3] and p.GAVE_UP in outs[3], outs[3])
    check("and nothing stays scheduled", "agent:main:telegram:dm:8114329186"
          not in p.load_pending())

    section("the plugin: it can tell whether it reached the gateway")
    a = p.attached()
    check("runner, loop and sessions are all found", a["runner"] and a["loop"] and
          a["sessions"], a)
    loop.call_soon_threadsafe(loop.stop)


def test_real_hermes():
    section("against Hermes' REAL SessionSource and MessageEvent, under its own Python")
    hpy = os.path.join(os.environ.get("LOCALAPPDATA", ""), "hermes", "hermes-agent",
                       "venv", "Scripts", "python.exe")
    if not os.path.isfile(hpy):
        print("  ..   (no Hermes on this machine; skipped)")
        return
    p = subprocess.run([hpy, os.path.join(ROOT, "tools", "_limits_real_hermes.py"), BODY,
                        os.path.join(TMP, "real")], capture_output=True, text=True,
                       timeout=180, env=dict(os.environ, PYTHONIOENCODING="utf-8"))
    line = [ln for ln in p.stdout.splitlines() if ln.startswith("RESULT ")]
    if not line:
        check("it ran", False, (p.stderr or p.stdout)[-600:])
        return
    r = json.loads(line[0][len("RESULT "):])
    check("the saved origin round-trips through JSON into a real SessionSource",
          "chat_id" in r["origin_keys"] and r["chat_id"] == "8114329186", r)
    check("the continuation is a real MessageEvent", r["is_real_message_event"], r)
    check("marked internal", r["internal"] is True, r)
    check("for the owner's Telegram DM", r["platform"] == "telegram" and r["chat_type"] == "dm", r)
    check("a rotated session is switched back first",
          r["switched"] == ["agent:main:telegram:dm:8114329186", "20261216_old"], r)


def test_wiring():
    section("wired where it has to be")
    src = io.open(os.path.join(ROOT, "src", "claude_bridge.py"), encoding="utf-8").read()
    check("the bridge recognises limits at the engine boundary",
          "usage_limits.parse(str(e))" in src.split("def run_brain", 1)[1].split("def _run_engine")[0])
    fb = src.split("def run_with_fallback", 1)[1].split("\ndef ")[0]
    check("and never retries one on the fallback model",
          fb.index("except LimitReached") < fb.index("except Exception"))
    body = io.open(BODY, encoding="utf-8").read()
    check("the plugin registers both hooks",
          'register_hook("transform_llm_output"' in body and
          'register_hook("pre_gateway_dispatch"' in body)


def main():
    try:
        test_parse()
        test_notice()
        test_state()
        test_bridge()
        test_plugin()
        test_real_hermes()
        test_wiring()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%d passed, %d failed" % (len(PASSED), len(FAILED)))
    for f in FAILED:
        print("  - " + f)
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
