# -*- coding: utf-8 -*-
r"""Telegram groups: the agent reads the whole group and answers only when tagged.

Hermes does the reading and the tag gate; Olivaw's plugin decides who may do what, tells
the owner the first time someone else gives the agent an order, and enforces
"conversation only" by refusing tools. The console edits the file the plugin follows.

Run: python tools/test_tg_groups.py
"""

import asyncio
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import types
from types import SimpleNamespace as NS

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

from wizard import tg_groups as T  # noqa: E402

BODY = os.path.join(ROOT, "src", "wizard", "olivaw_core_plugin.py")
PASSED, FAILED = [], []
OWNER, BOB, CAROL = "111", "222", "333"
CHAT = "-1001234567890"


def check(name, cond, extra=""):
    (PASSED if cond else FAILED).append(name)
    print(("  ok   " if cond else "  FAIL ") + name +
          (("\n       " + str(extra).encode("ascii", "replace").decode()[:400])
           if (extra and not cond) else ""))


def section(t):
    print("\n=== %s ===" % t)


def load_plugin(where):
    os.makedirs(where, exist_ok=True)
    dst = os.path.join(where, "__init__.py")
    shutil.copy(BODY, dst)
    spec = importlib.util.spec_from_file_location("olivaw_core_g%d" % len(PASSED + FAILED), dst)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Bot(object):
    username = "chalenus_bot"
    can_read_all_group_messages = True

    def __init__(self):
        self.sent = []

    async def send_message(self, chat_id, text, reply_markup=None):
        self.sent.append({"chat_id": chat_id, "text": text, "markup": reply_markup})


def gateway_with(bot):
    adapter = NS(_bot=bot)
    return NS(adapters={"telegram": adapter}), adapter


def event(uid, text, name="Bob", mid="10", chat=CHAT, chat_type="group", title="Equipo"):
    raw = NS(from_user=NS(id=int(uid), full_name=name, first_name=name, username=None),
             chat=NS(id=int(chat), title=title))
    src = NS(platform="telegram", chat_id=chat, chat_type=chat_type, user_id=None,
             user_name=None, chat_name=title)
    return NS(source=src, raw_message=raw, text=text, message_id=mid)


def run(coro_fn):
    async def go():
        out = coro_fn()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return out
    return asyncio.run(go())


def test_policy(p):
    section("who may do what")
    d = p.load_groups()
    check("off by default", d["enabled"] is False and p.group_env(d) is None)
    d["enabled"] = True
    d["groups"][CHAT] = {"approved": True, "mode": "full"}
    own = {OWNER}
    check("the owner: always full", p.group_mode(d, CHAT, OWNER, own) == "full")
    check("anyone in an approved group: full by default", p.group_mode(d, CHAT, BOB, own) == "full")
    check("unknown group: blocked", p.group_mode(d, "-100999", BOB, own) == "block")
    d["users"][BOB] = {"mode": "chat"}
    check("person limited -> chat", p.group_mode(d, CHAT, BOB, own) == "chat")
    d["groups"][CHAT]["mode"] = "block"
    check("group blocked beats a person's chat", p.group_mode(d, CHAT, BOB, own) == "block")
    check("owner still full in a blocked group", p.group_mode(d, CHAT, OWNER, own) == "full")
    d["groups"][CHAT]["mode"] = "chat"
    d["users"][BOB] = {"mode": "full"}
    check("group chat beats a person's full", p.group_mode(d, CHAT, BOB, own) == "chat")
    env = p.group_env(d)
    check("env: tag gate + observe + allowed chats",
          env == {p.ENV_MENTION: "true", p.ENV_OBSERVE: "true", p.ENV_CHATS: CHAT}, env)
    d["groups"][CHAT]["mode"] = "block"
    check("a blocked group is not read", p.group_env(d)[p.ENV_CHATS] == "")


def test_env_sync(p):
    section("the switch reaches Hermes' environment, and gives it back")
    os.environ.pop(p.ENV_MENTION, None)
    os.environ[p.ENV_OBSERVE] = "false"
    os.environ.pop(p.ENV_CHATS, None)
    p._env_orig.clear()
    p.save_groups({"enabled": True, "groups": {CHAT: {"approved": True, "mode": "full"}},
                   "users": {}, "notified": {}})
    p.sync_group_env()
    check("on: mention required", os.environ.get(p.ENV_MENTION) == "true")
    check("on: group observed", os.environ.get(p.ENV_OBSERVE) == "true")
    check("on: chat allowlisted", os.environ.get(p.ENV_CHATS) == CHAT)
    p.save_groups({"enabled": False, "groups": {}, "users": {}, "notified": {}})
    p.sync_group_env()
    check("off: mention var removed again", p.ENV_MENTION not in os.environ)
    check("off: the owner's own value restored", os.environ.get(p.ENV_OBSERVE) == "false")
    check("off: allowlist removed", p.ENV_CHATS not in os.environ)
    os.environ.pop(p.ENV_OBSERVE, None)


def test_gate(p):
    section("the gate, message by message")
    os.environ["TELEGRAM_ALLOWED_USERS"] = OWNER
    p._env_orig.clear()
    p.save_groups({"enabled": False, "groups": {}, "users": {}, "notified": {}})
    bot = Bot()
    gw, adapter = gateway_with(bot)
    check("off: Hermes decides", run(lambda: p.group_gate(event(BOB, "hola"), gw)) is None)
    check("DMs never touched",
          run(lambda: p.group_gate(event(OWNER, "x", chat_type="dm"), gw)) is None)

    d = p.load_groups()
    d["enabled"] = True
    p.save_groups(d)
    r = run(lambda: p.group_gate(event(BOB, "borra todo", mid="1"), gw))
    check("stranger in an unapproved group: dropped", (r or {}).get("action") == "skip", r)

    r = run(lambda: p.group_gate(event(OWNER, "@chalenus_bot hola", name="Walt", mid="2"), gw))
    d = p.load_groups()
    check("owner tags it in a new group: allowed", r is None, r)
    check("... and that approves the group", (d["groups"].get(CHAT) or {}).get("approved") is True)
    check("... with its title", d["groups"][CHAT].get("title") == "Equipo")
    check("... and Hermes now reads it", os.environ.get(p.ENV_CHATS) == CHAT)
    check("... and the owner is told", len(bot.sent) == 1 and bot.sent[0]["chat_id"] == int(OWNER)
          and "Equipo" in bot.sent[0]["text"], bot.sent)

    bot.sent.clear()
    r = run(lambda: p.group_gate(event(BOB, "@chalenus_bot manda el reporte", mid="3"), gw))
    check("someone else: full power by default", r is None, r)
    check("the owner gets ONE notice", len(bot.sent) == 1, bot.sent)
    n = bot.sent[0] if bot.sent else {"text": ""}
    check("notice says who, where and what",
          "Bob" in n["text"] and "Equipo" in n["text"] and "manda el reporte" in n["text"], n)
    check("notice has buttons", n.get("markup") is not None or "telegram" not in sys.modules)
    check("tools allowed on that turn", not p.turn_is_limited(CHAT, "3"))
    run(lambda: p.group_gate(event(BOB, "@chalenus_bot otra cosa", mid="4"), gw))
    check("second order: no second notice", len(bot.sent) == 1, bot.sent)

    d = p.load_groups()
    d["users"][BOB]["mode"] = "chat"
    p.save_groups(d)
    r = run(lambda: p.group_gate(event(BOB, "@chalenus_bot abre mi correo", mid="5"), gw))
    check("limited person: still answered", (r or {}).get("action") == "rewrite", r)
    check("... told not to use tools", (r or {}).get("text", "").startswith(p.LIMITED_NOTE))
    check("... and that turn is marked limited", p.turn_is_limited(CHAT, "5"))
    run(lambda: p.group_gate(event(OWNER, "@chalenus_bot sigue", name="Walt", mid="6"), gw))
    check("owner's next turn: not limited", not p.turn_is_limited(CHAT, "6"))
    check("the limited message stays limited", p.turn_is_limited(CHAT, "5"))

    d = p.load_groups()
    d["users"][BOB]["mode"] = "block"
    p.save_groups(d)
    r = run(lambda: p.group_gate(event(BOB, "@chalenus_bot hola", mid="7"), gw))
    check("blocked person: dropped", (r or {}).get("action") == "skip", r)


def test_tools(p):
    section("conversation only is enforced, not asked for")
    env = {}
    fake = types.ModuleType("gateway.session_context")
    fake.get_session_env = lambda k, default="": env.get(k, default)
    pkg = sys.modules.setdefault("gateway", types.ModuleType("gateway"))
    sys.modules["gateway.session_context"] = fake
    pkg.session_context = fake
    p.note_turn(CHAT, "50", True)
    env.update(HERMES_SESSION_PLATFORM="telegram", HERMES_SESSION_CHAT_ID=CHAT,
               HERMES_SESSION_MESSAGE_ID="50")
    r = p.pre_tool_call(tool_name="terminal")
    check("tool refused on a limited turn", (r or {}).get("action") == "block" and r.get("message"), r)
    env["HERMES_SESSION_MESSAGE_ID"] = "6"
    p.note_turn(CHAT, "6", False)
    check("tool allowed on the owner's turn", p.pre_tool_call(tool_name="terminal") is None)
    env["HERMES_SESSION_MESSAGE_ID"] = ""
    p.note_turn(CHAT, "51", True)
    check("no message id: goes by the chat's latest turn (limited)",
          (p.pre_tool_call(tool_name="x") or {}).get("action") == "block")
    env["HERMES_SESSION_PLATFORM"] = "api_server"
    check("other platforms untouched", p.pre_tool_call(tool_name="x") is None)
    env["HERMES_SESSION_PLATFORM"] = "telegram"
    env["HERMES_SESSION_CHAT_ID"] = OWNER
    check("the owner's DM untouched", p.pre_tool_call(tool_name="x") is None)


def test_buttons(p):
    section("the owner's buttons")
    d = {"enabled": True, "groups": {CHAT: {"approved": True, "mode": "full"}},
         "users": {}, "notified": {}}
    check("ok changes nothing", p.apply_button(d, "ok", CHAT, CAROL) and CAROL not in d["users"])
    p.apply_button(d, "uc", CHAT, CAROL)
    check("person -> conversation only", d["users"][CAROL]["mode"] == "chat")
    p.apply_button(d, "ub", CHAT, CAROL)
    check("person -> blocked", d["users"][CAROL]["mode"] == "block")
    p.apply_button(d, "gc", CHAT, CAROL)
    check("group -> conversation only", d["groups"][CHAT]["mode"] == "chat")
    p.apply_button(d, "gb", CHAT, CAROL)
    check("group -> not read", d["groups"][CHAT]["mode"] == "block"
          and CHAT not in p.approved_chats(d))
    rows = p.notice_buttons(CHAT, CAROL)
    datas = [dd for row in rows for _, dd in row]
    check("callback data fits Telegram's 64 bytes", all(len(x.encode()) <= 64 for x in datas))
    check("five choices", len(datas) == 5)

    p.save_groups({"enabled": True, "groups": {CHAT: {"approved": True, "mode": "full"}},
                   "users": {}, "notified": {}})

    class Q(object):
        def __init__(self, uid, data):
            self.from_user = NS(id=int(uid))
            self.data = data
            self.message = NS(text="aviso")
            self.answers, self.edits = [], []

        async def answer(self, text=None):
            self.answers.append(text)

        async def edit_message_text(self, text, reply_markup=None):
            self.edits.append(text)

    q = Q(BOB, "olg:gb:%s:%s" % (CHAT, BOB))
    asyncio.run(p._on_group_button(None, q))
    check("only the owner can press them", p.load_groups()["groups"][CHAT]["mode"] == "full"
          and q.answers and "dueño" in q.answers[0])
    q = Q(OWNER, "olg:uc:%s:%s" % (CHAT, BOB))
    asyncio.run(p._on_group_button(None, q))
    check("owner's press is saved", p.load_groups()["users"][BOB]["mode"] == "chat")
    check("the notice shows what was decided", q.edits and "conversar" in q.edits[0], q.edits)

    class Adapter(object):
        async def _handle_callback_query(self, update, context):
            return "hermes"

    check("buttons installed on the adapter", p.install_group_buttons(Adapter))
    check("installing twice wraps once", p.install_group_buttons(Adapter)
          and getattr(Adapter._handle_callback_query, "_olivaw_groups", False))
    a = Adapter()
    other = NS(callback_query=NS(data="mp:x"))
    check("Hermes' own buttons still reach Hermes",
          asyncio.run(a._handle_callback_query(other, None)) == "hermes")


def test_sender(p):
    section("who wrote it")
    e = event(BOB, "x", name="Bob Pérez")
    e.raw_message.from_user.username = "bobp"
    check("from the Telegram message", p._sender(e) == (BOB, u"Bob Pérez (@bobp)"))
    e = NS(source=NS(user_id=None, user_name=None), raw_message=None, text="[Ana|444]\nhola")
    check("from Hermes' attributed text when the message is gone", p._sender(e) == ("444", "Ana"))


def test_console(tmp):
    section("the console's side")
    home = os.path.join(tmp, "prof")
    os.makedirs(home)
    with io.open(os.path.join(home, ".env"), "w", encoding="utf-8") as fh:
        fh.write("TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_ALLOWED_USERS=111\n")
    with io.open(os.path.join(home, "channel_directory.json"), "w", encoding="utf-8") as fh:
        json.dump({"platforms": {"telegram": [
            {"id": "111", "name": "Walt", "type": "dm"},
            {"id": CHAT, "name": "Equipo", "type": "group"}]}}, fh)

    asked = []

    class R(object):
        def __init__(self, body):
            self.body = body

        def read(self):
            return self.body

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def opener(url, timeout=0):
        asked.append(url)
        return R(json.dumps({"ok": True, "result": {"username": "chalenus_bot",
                                                    "can_read_all_group_messages": False}}).encode())

    st = T.status(home=home, opener=opener)
    check("off until turned on", st["enabled"] is False and st["has_bot"])
    check("privacy mode detected", st["reads_all"] is False and st["bot"] == "chalenus_bot")
    check("a group Hermes saw is offered for approval",
          [g["id"] for g in st["groups"]] == [CHAT] and st["groups"][0].get("new"))
    check("the token never comes back", "123:abc" not in json.dumps(st))
    T.set_enabled(True, home=home)
    T.set_group(CHAT, approved=True, title="Equipo", home=home)
    st = T.status(home=home, ask_telegram=False)
    check("approved from the console", st["enabled"] and st["groups"][0]["approved"])
    check("written where the plugin reads it",
          os.path.isfile(os.path.join(home, "plugins", "olivaw-core", "groups.json")))
    check("bad mode refused", not T.set_group(CHAT, mode="root", home=home)["ok"])
    check("bad chat refused", not T.set_group("../x", approved=True, home=home)["ok"])
    check("user mode set", T.set_user(BOB, "chat", home=home)["ok"]
          and T.load(home=home)["users"][BOB]["mode"] == "chat")
    T.forget_group(CHAT, home=home)
    st = T.status(home=home, ask_telegram=False)
    check("forgotten group goes back to 'to approve'",
          st["groups"] and not st["groups"][0]["approved"])

    def broken(url, timeout=0):
        raise OSError("boom 123:abc")
    check("Telegram unreachable: unknown, not an error", T.bot_reads_all("123:abc", broken) is None)


def test_hermes_still_has_it():
    section("Hermes still has what this relies on")
    base = os.path.join(os.environ.get("LOCALAPPDATA", ""), "hermes", "hermes-agent")
    adapter = os.path.join(base, "plugins", "platforms", "telegram", "adapter.py")
    if not os.path.isfile(adapter):
        print("  (no Hermes on this machine; skipped)")
        return

    def read(*parts):
        with io.open(os.path.join(base, *parts), encoding="utf-8", errors="replace") as fh:
            return fh.read()
    a = read("plugins", "platforms", "telegram", "adapter.py")
    for needle in ("TELEGRAM_REQUIRE_MENTION", "TELEGRAM_OBSERVE_UNMENTIONED_GROUP_MESSAGES",
                   "TELEGRAM_GROUP_ALLOWED_CHATS", "async def _handle_callback_query",
                   "CallbackQueryHandler(self._handle_callback_query)"):
        check("adapter: " + needle, needle in a)
    pl = read("hermes_cli", "plugins.py")
    check("hooks: pre_tool_call", '"pre_tool_call"' in pl)
    check("hooks: pre_gateway_dispatch", '"pre_gateway_dispatch"' in pl)
    sc = read("gateway", "session_context.py")
    check("session vars: chat + message id",
          "HERMES_SESSION_CHAT_ID" in sc and "HERMES_SESSION_MESSAGE_ID" in sc)
    az = read("gateway", "authz_mixin.py")
    check("authz reads the chat allowlist live", 'os.getenv(chat_allowlist_env' in az)


def test_wiring():
    section("wired into the console")
    with io.open(os.path.join(ROOT, "src", "wizard", "wizard_server.py"), encoding="utf-8") as fh:
        ws = fh.read()
    with io.open(os.path.join(ROOT, "src", "wizard", "web", "app.js"), encoding="utf-8") as fh:
        js = fh.read()
    check("routes", '"tggroups/get"' in ws and '"tggroups/set"' in ws)
    check("section", 'id: "grupos"' in js and "function tggPaint" in js)
    check("plugin version bumped (so every agent gets it)",
          'PLUGIN_VERSION = "1.1.0"' not in io.open(BODY, encoding="utf-8").read())


def test_phone_and_menu():
    print("=== the phone may read with 'ver' and change with 'config' ===")
    from wizard import pairing
    check("read: ver is enough", pairing.allowed("tggroups/get", ["ver"]))
    check("change: not without config", not pairing.allowed("tggroups/set",
                                                            ["ver", "hablar", "tareas", "operar"]))
    check("change: with config", pairing.allowed("tggroups/set", ["ver", "config"]))
    dart = io.open(os.path.join(ROOT, "app", "lib", "settings.dart"), encoding="utf-8").read()
    screen = io.open(os.path.join(ROOT, "app", "lib", "tg_groups.dart"), encoding="utf-8").read()
    check("the agent's settings open the groups screen", "TgGroupsScreen(" in dart)
    check("the screen uses the same two routes", "/api/tggroups/get" in screen
          and "/api/tggroups/set" in screen)

    print("=== the desktop menu: every page has a group, groups is findable ===")
    import re as _re
    js = io.open(os.path.join(ROOT, "src", "wizard", "web", "app.js"), encoding="utf-8").read()
    secs = _re.findall(r'\{ id: "([a-z-]+)", scope: "(agent|team|dash)"', js)
    grouped = js[js.index("var SEC_GROUPS"):js.index("var SEC_KEYS")]
    lost = [i for i, sc in secs if sc != "dash" and i != "home" and '"%s"' % i not in grouped]
    check("no page falls into «Más»", not lost, lost)
    check("Grupos de Telegram sits under «Cómo le hablan»",
          _re.search(r'"Cómo le hablan", \[[^\]]*"grupos"', grouped) is not None)
    keys = js[js.index("var SEC_KEYS"):js.index("function secGroups")]
    check("searching «telegram» finds the groups page", _re.search(r'grupos: "telegram', keys))
    html = io.open(os.path.join(ROOT, "src", "wizard", "web", "index.html"),
                   encoding="utf-8").read()
    check("the sidebar has a search box", 'id="navSearch"' in html)


def main():
    tmp = tempfile.mkdtemp(prefix="olivaw-tgg-")
    saved = os.environ.get("TELEGRAM_ALLOWED_USERS")
    try:
        p = load_plugin(os.path.join(tmp, "plug"))
        test_policy(p)
        test_env_sync(p)
        test_gate(p)
        test_tools(p)
        test_buttons(p)
        test_sender(p)
        test_console(tmp)
        test_hermes_still_has_it()
        test_wiring()
        test_phone_and_menu()
    finally:
        for k in ("TELEGRAM_REQUIRE_MENTION", "TELEGRAM_OBSERVE_UNMENTIONED_GROUP_MESSAGES",
                  "TELEGRAM_GROUP_ALLOWED_CHATS"):
            os.environ.pop(k, None)
        if saved is None:
            os.environ.pop("TELEGRAM_ALLOWED_USERS", None)
        else:
            os.environ["TELEGRAM_ALLOWED_USERS"] = saved
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d passed, %d failed" % (len(PASSED), len(FAILED)))
    for f in FAILED:
        print("  - " + f)
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
