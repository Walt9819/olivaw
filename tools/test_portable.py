# -*- coding: utf-8 -*-
r"""All of Olivaw in one folder, and back - on a sandbox computer, never the real one.

  * "completo" carries persona, memory, conversations (the database comes out whole, even
    while open), routines, the workspace with its vault, the channel keys and the
    settings - and leaves out what is rebuilt (caches, browser profiles, node_modules);
  * "compartir" carries the recipe only: no memory, conversations, keys or workspace
    files, and its routines no longer point at the original owner's chats;
  * importing never overwrites: an agent whose name is taken comes in under a new one,
    the main agent comes in as an extra one unless asked, and paths are rewritten to the
    new computer's;
  * replacing the main agent moves the old files aside first, database journals included.

Run: python tools/test_portable.py
"""

import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), "src")
sys.path.insert(0, SRC)

from wizard import agents_registry, portable  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


def w(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def computer(root, ws_name="ws"):
    """A sandbox: an install dir, a Hermes home with a main agent and an extra one."""
    inst = os.path.join(root, "install")
    home = os.path.join(root, "hermes")
    ws_main = os.path.join(root, ws_name)
    ws_x = os.path.join(inst, "agents", "ventas", "workspace")
    os.makedirs(inst)
    w(os.path.join(inst, "updater.config.json"), json.dumps({
        "telegram_bot_token": "123:SECRET", "telegram_chat_id": "42", "lang": "es",
        "nightly_hour": 3, "env": {"CLAUDE_BRIDGE_WORKSPACE": ws_main}}))
    w(os.path.join(inst, "agents.json"), json.dumps({"agents": [{
        "slug": "ventas", "name": "Ventas", "profile": "ventas", "port": 8792,
        "workspace": ws_x, "engine": "claude", "bot_username": "ventas_bot"}]}))
    for ph, ws in ((home, ws_main), (os.path.join(home, "profiles", "ventas"), ws_x)):
        w(os.path.join(ph, "SOUL.md"), "Soy el agente.")
        w(os.path.join(ph, "config.yaml"), "terminal:\n  cwd: %s\n" % ws)
        w(os.path.join(ph, ".env"), "TELEGRAM_BOT_TOKEN=999:KEY\n")
        w(os.path.join(ph, "memories", "MEMORY.md"), "Ana prefiere los lunes.")
        w(os.path.join(ph, "skills", "x", "SKILL.md"), "una habilidad")
        w(os.path.join(ph, "cron", "jobs.json"), json.dumps({"jobs": [{
            "id": "j1", "name": "Resumen", "prompt": "resume", "deliver": "telegram:4242",
            "origin": {"chat_id": "4242"}, "last_status": "ok", "workdir": ws,
            "next_run_at": "2026-12-20T09:00:00-06:00"}]}))
        w(os.path.join(ph, "cache", "big.bin"), "x" * 100)
        w(os.path.join(ph, "chrome-debug", "Default", "Cookies"), "c")
        db = sqlite3.connect(os.path.join(ph, "state.db"))
        db.execute("create table m (t text)")
        db.execute("insert into m values ('hola, conversación')")
        db.commit()
        db.close()
        w(os.path.join(ws, "vault", "nota.md"), "mi bóveda")
        w(os.path.join(ws, "CLAUDE.md"), "notas de trabajo")
        w(os.path.join(ws, "node_modules", "a", "i.js"), "x")
        w(os.path.join(ws, "proyecto", "app.py"), "print(1)")
    os.makedirs(os.path.join(inst, "avatars"))
    w(os.path.join(inst, "avatars", "ventas.png"), "png")
    return inst, home


def test_full_round_trip():
    a, b = tempfile.mkdtemp(prefix="olv-a-"), tempfile.mkdtemp(prefix="olv-b-")
    try:
        inst, home = computer(a)
        os.environ["HERMES_HOME"] = home
        # The gateway has the database open while we copy it.
        held = sqlite3.connect(os.path.join(home, "state.db"))
        res = portable.export(inst, "completo", dest=os.path.join(a, "out"))
        held.close()
        out = res["path"]
        ok(res["ok"] and res["files"] > 10, "the export ran: %r" % res.get("files"))
        main = os.path.join(out, "agentes", "default")
        ok(os.path.isfile(os.path.join(main, "hermes", "memories", "MEMORY.md")), "memory")
        ok(os.path.isfile(os.path.join(main, "hermes", ".env")), "channel keys (completo)")
        rows = sqlite3.connect(os.path.join(main, "hermes", "state.db")).execute(
            "select t from m").fetchall()
        ok(rows == [("hola, conversación",)], "the conversations, whole")
        ok(os.path.isfile(os.path.join(main, "espacio", "vault", "nota.md")), "the vault")
        ok(os.path.isfile(os.path.join(main, "espacio", "proyecto", "app.py")), "the work")
        ok(not os.path.exists(os.path.join(main, "espacio", "node_modules")), "no node_modules")
        ok(not os.path.exists(os.path.join(main, "hermes", "cache")), "no caches")
        ok(not os.path.exists(os.path.join(main, "hermes", "chrome-debug")), "no browser")
        m = json.load(io.open(os.path.join(out, portable.MANIFEST), encoding="utf-8"))
        ok(m["settings"].get("telegram_bot_token") == "123:SECRET", "settings + channel")
        leeme = io.open(os.path.join(out, portable.README), encoding="utf-8-sig").read()
        ok(leeme.startswith("ESTE RESPALDO CONTIENE INFORMACIÓN PRIVADA"),
           "the LEEME says it is private, first")

        # A new computer that already has its own "ventas".
        inst2, home2 = computer(b, ws_name="ws2")
        os.environ["HERMES_HOME"] = home2
        plan = portable.inspect(inst2, out)
        by = {p["slug"]: p for p in plan["agents"]}
        ok(by["ventas"]["renamed"] and by["ventas"]["new_slug"] != "ventas",
           "a taken name comes in under a new one")
        ok(by["default"]["new_slug"] not in ("default", by["ventas"]["new_slug"]),
           "and two imports never get the same new name")
        before = io.open(os.path.join(home2, "profiles", "ventas", "SOUL.md"),
                         encoding="utf-8").read()
        r = portable.import_(inst2, out)
        ok(r["ok"] and len(r["agents"]) == 2, "both came in: %r" % r["agents"])
        ok(io.open(os.path.join(home2, "profiles", "ventas", "SOUL.md"),
                   encoding="utf-8").read() == before, "the existing agent was not touched")
        new = by["ventas"]["new_slug"]
        cfg = io.open(os.path.join(home2, "profiles", new, "config.yaml"),
                      encoding="utf-8").read()
        new_ws = os.path.join(inst2, "agents", new, "workspace")
        ok(new_ws in cfg, "its paths point at this computer")
        ok(os.path.isfile(os.path.join(new_ws, "vault", "nota.md")), "with its workspace")
        reg = {x["slug"]: x for x in agents_registry.list_agents(inst2)}
        ok(new in reg and reg[new]["port"] not in (8790, 8792), "registered on a free port")
        ok(any(x["name"].endswith("(importado)") for x in reg.values()),
           "the backup's main agent came in as an extra one")
        ok(os.path.isfile(os.path.join(inst2, "avatars", new + ".png")), "with its face")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(a, ignore_errors=True)
        shutil.rmtree(b, ignore_errors=True)


def test_share_is_only_the_recipe():
    a = tempfile.mkdtemp(prefix="olv-s-")
    try:
        inst, home = computer(a)
        os.environ["HERMES_HOME"] = home
        out = portable.export(inst, "compartir", dest=os.path.join(a, "out"))["path"]
        base = os.path.join(out, "agentes", "ventas")
        ok(os.path.isfile(os.path.join(base, "hermes", "SOUL.md")), "the persona")
        ok(os.path.isfile(os.path.join(base, "hermes", "skills", "x", "SKILL.md")), "skills")
        ok(os.path.isfile(os.path.join(base, "espacio", "CLAUDE.md")), "working notes")
        for gone in (("hermes", ".env"), ("hermes", "memories"), ("hermes", "state.db"),
                     ("espacio", "vault"), ("espacio", "proyecto")):
            ok(not os.path.exists(os.path.join(base, *gone)), "no %s" % "/".join(gone))
        job = json.load(io.open(os.path.join(base, "hermes", "cron", "jobs.json"),
                                encoding="utf-8"))["jobs"][0]
        ok("origin" not in job and "last_status" not in job and job["deliver"] == "origin",
           "the routine no longer points at the owner's chat: %r" % job)
        m = json.load(io.open(os.path.join(out, portable.MANIFEST), encoding="utf-8"))
        ok("telegram_bot_token" not in m["settings"], "no channel key in the settings")
        blob = ""
        for root, _d, files in os.walk(out):
            for f in files:
                blob += io.open(os.path.join(root, f), encoding="utf-8",
                                errors="replace").read()
        ok("SECRET" not in blob and "999:KEY" not in blob and "Ana" not in blob,
           "no key and no memory anywhere in the folder")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(a, ignore_errors=True)


def test_replacing_the_main_agent_keeps_the_old_one_aside():
    a, b = tempfile.mkdtemp(prefix="olv-r-"), tempfile.mkdtemp(prefix="olv-r2-")
    try:
        inst, home = computer(a)
        os.environ["HERMES_HOME"] = home
        out = portable.export(inst, "completo", dest=os.path.join(a, "out"),
                              slugs=["default"])["path"]
        inst2, home2 = computer(b, ws_name="ws2")
        w(os.path.join(home2, "SOUL.md"), "el de antes")
        w(os.path.join(home2, "state.db-wal"), "journal")
        io.open(os.path.join(inst2, "updater.config.json"), "w", encoding="utf-8").write(
            json.dumps({"env": {"CLAUDE_BRIDGE_WORKSPACE": os.path.join(b, "ws2")}}))
        os.environ["HERMES_HOME"] = home2
        r = portable.import_(inst2, out, replace_main=True)
        ok(r["agents"] and r["agents"][0].get("main"), "the main agent was replaced")
        ok(io.open(os.path.join(home2, "SOUL.md"), encoding="utf-8").read() == "Soy el agente.",
           "with the backup's persona")
        stash = [d for d in os.listdir(inst2) if d.startswith("antes-de-importar-")]
        ok(stash and os.path.isfile(os.path.join(inst2, stash[0], "hermes", "SOUL.md")),
           "the old one is kept aside")
        ok(os.path.isfile(os.path.join(inst2, stash[0], "hermes", "state.db-wal")),
           "its database journal went with it")
        ok(not os.path.exists(os.path.join(home2, "state.db-wal")), "no stale journal left")
        cfg = json.load(io.open(os.path.join(inst2, "updater.config.json"), encoding="utf-8"))
        ok(cfg.get("telegram_bot_token") == "123:SECRET" and cfg.get("nightly_hour") == 3,
           "settings this computer did not have came along")
    finally:
        os.environ.pop("HERMES_HOME", None)
        shutil.rmtree(a, ignore_errors=True)
        shutil.rmtree(b, ignore_errors=True)


def test_a_folder_that_is_not_a_backup_is_refused():
    d = tempfile.mkdtemp(prefix="olv-n-")
    try:
        try:
            portable.read_manifest(d)
            ok(False, "refused")
        except ValueError as e:
            ok("no es un respaldo" in str(e), "refused, in words")
    finally:
        shutil.rmtree(d, ignore_errors=True)


def main():
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            print("-- " + name)
            try:
                fn()
            except Exception as e:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                CHECKS[0] += 1
                FAILED.append("%s raised %s: %s" % (name, type(e).__name__, e))
                print("FAIL %s raised %s: %s" % (name, type(e).__name__, e))
    print("\n%d passed, %d failed" % (CHECKS[0] - len(FAILED), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
