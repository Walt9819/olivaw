# -*- coding: utf-8 -*-
r"""All of Olivaw in one folder, and back again.

A dead laptop should not be the end of the owner's agents. This writes everything an
agent is - who it is, what it knows, what it does on its own, what it remembers - into ONE
ordinary folder that can be copied to a USB stick, a shared drive or a new computer, and
reads such a folder back in.

Two kinds of folder, because there are two different reasons to make one:

  * **completo** - "me cambio de computadora" / "por si acaso". Everything: each agent's
    persona, configuration, skills, routines, memory, conversations, its workspace (with
    the Obsidian vault inside it) and the keys of its channels (Telegram, WhatsApp...),
    so it keeps working on the new computer without setting anything up again. It holds
    private things, and the LEEME says so in its first line.
  * **compartir** - "quiero darle este agente a alguien". Only the recipe: persona,
    configuration, skills, routines (without the chats they deliver to) and the agent's
    working notes. No memory, no conversations, no workspace files, no keys.

What is never copied, in either: things that are rebuilt rather than written (caches,
logs, browser profiles, virtualenvs, node_modules), things that only make sense on this
computer (paired phones, the Olivaw HQ identity, running-process files) and the Claude
or Codex sign-in, which belongs to the person, not to the agent.

Importing never overwrites an agent that exists. An agent whose name is already taken
here comes in under a new one; the main agent of the backup comes in as an extra agent
unless the owner explicitly asks to replace this computer's main agent - and then the
files it replaces are first moved aside into a dated folder, not deleted.
"""

import datetime
import io
import json
import os
import re
import shutil
import sqlite3
import threading
import time

from . import agents_registry

FORMAT = 1
MANIFEST = "olivaw-respaldo.json"
README = "LEEME.txt"
MODES = ("completo", "compartir")

# Inside a Hermes profile (or the Hermes home, for the main agent): what each kind takes.
RECIPE_ITEMS = ["SOUL.md", "config.yaml", "profile.yaml", "skills", "cron/jobs.json",
                "hooks", "plans", "scripts"]
FULL_ITEMS = RECIPE_ITEMS + ["memories", ".env", "auth.json", "state.db", "sessions",
                             "kanban.db", "escalations", "channel_directory.json",
                             "google_token.json", "google_client_secret.json"]
# SQLite files are copied through SQLite's own backup, so a database the gateway is
# writing to right now still comes out whole.
SQLITE = {"state.db", "kanban.db"}

# Rebuilt, not written - never worth a copy, wherever they are.
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "chrome-debug",
             "browser-profile", "site-packages", ".next", ".nuxt", ".cache", ".mypy_cache",
             ".pytest_cache", ".ruff_cache", ".gradle", ".tox", ".turbo", ".parcel-cache"}
SKIP_FILES = re.compile(r"(\.lock|\.pid|\.tmp|\.crdownload|-shm|-wal)$|^~\$", re.I)
TOP_SKIP = {"tmp", "temp"}

# The Olivaw settings worth carrying: how it behaves, not which computer it is.
CONFIG_KEYS = ("lang", "nightly_hour", "update_from_hour", "update_until_hour",
               "poll_minutes", "idle_seconds")
CHANNEL_KEYS = ("telegram_bot_token", "telegram_chat_id", "maintainer_chat_id")

_state = {"job": None}
_lock = threading.Lock()


# ── where things are ──────────────────────────────────────────────────────────────

def hermes_home():
    return agents_registry._hermes_home()


def profile_home(profile, home=None):
    home = home or hermes_home()
    return home if profile in (None, "", "default") else os.path.join(home, "profiles", profile)


def _config(install_dir):
    try:
        with io.open(os.path.join(install_dir, "updater.config.json"), encoding="utf-8") as fh:
            return json.load(fh) or {}
    except (OSError, ValueError):
        return {}


def default_workspace(install_dir):
    ws = ((_config(install_dir).get("env") or {}).get("CLAUDE_BRIDGE_WORKSPACE") or "")
    return ws if ws and os.path.isdir(ws) else ""


def default_dest():
    docs = os.path.join(os.environ.get("USERPROFILE") or os.path.expanduser("~"), "Documents")
    return os.path.join(docs if os.path.isdir(docs) else os.path.expanduser("~"),
                        "Olivaw respaldos")


def roster(install_dir):
    """Every agent: the main one first, as the export sees them."""
    cfg = _config(install_dir)
    main_engine = ((cfg.get("env") or {}).get("OLIVAW_ENGINE") or "claude").lower()
    out = [{"slug": "default", "name": "Agente principal", "profile": "default",
            "engine": main_engine, "workspace": default_workspace(install_dir),
            "bot_username": ""}]
    for a in agents_registry.list_agents(install_dir):
        out.append({"slug": a.get("slug"), "name": a.get("name") or a.get("slug"),
                    "profile": a.get("profile") or a.get("slug"),
                    "engine": a.get("engine") or "", "workspace": a.get("workspace") or "",
                    "bot_username": a.get("bot_username") or ""})
    try:
        names = json.load(io.open(os.path.join(install_dir, "intercom.json"),
                                  encoding="utf-8")) or {}
        main = (names.get("agents") or {}).get("default") if isinstance(names, dict) else None
        if isinstance(main, dict) and main.get("name"):
            out[0]["name"] = main["name"]
    except (OSError, ValueError, AttributeError):
        pass
    return out


# ── copying ───────────────────────────────────────────────────────────────────────

class _Count(object):
    def __init__(self):
        self.files = 0
        self.bytes = 0
        self.skipped = []

    def add(self, n):
        self.files += 1
        self.bytes += n


def _copy_file(src, dst, count):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.basename(src) in SQLITE:
        s = sqlite3.connect("file:%s?mode=ro" % src.replace("\\", "/"), uri=True)
        d = sqlite3.connect(dst)
        try:
            s.backup(d)
        finally:
            d.close()
            s.close()
    else:
        shutil.copy2(src, dst)
    count.add(os.path.getsize(dst))


def _copy_tree(src, dst, count, top=True):
    """A folder, minus what is rebuilt rather than written. Unreadable files are listed,
    not fatal: one locked file must not cost the owner the whole backup."""
    for root, dirs, files in os.walk(src):
        rel_root = os.path.relpath(root, src)
        dirs[:] = [d for d in dirs if d.lower() not in SKIP_DIRS
                   and not (top and rel_root == "." and d.lower() in TOP_SKIP)
                   and not os.path.isfile(os.path.join(root, d, "pyvenv.cfg"))]
        for f in files:
            if SKIP_FILES.search(f):
                continue
            s = os.path.join(root, f)
            d = os.path.join(dst, rel_root, f)
            try:
                _copy_file(s, d, count)
            except (OSError, sqlite3.Error) as e:
                count.skipped.append("%s (%s)" % (os.path.relpath(s, src), type(e).__name__))


def _copy_item(home, rel, dst_root, count):
    src = os.path.join(home, *rel.split("/"))
    dst = os.path.join(dst_root, *rel.split("/"))
    if os.path.isdir(src):
        _copy_tree(src, dst, count, top=False)
    elif os.path.isfile(src):
        try:
            _copy_file(src, dst, count)
        except (OSError, sqlite3.Error) as e:
            count.skipped.append("%s (%s)" % (rel, type(e).__name__))


def _recipe_jobs(path):
    """A routine without the chats it delivers to, or the record of its last run. What it
    does and when stays; where it said it - and who to - is the original owner's."""
    try:
        with io.open(path, encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return
    jobs = data.get("jobs") if isinstance(data, dict) else data
    for j in (jobs if isinstance(jobs, list) else []):
        if not isinstance(j, dict):
            continue
        for k in list(j):
            if k in ("origin", "fire_claim", "olivaw_deferred") or k.startswith("last_"):
                j.pop(k, None)
        if j.get("deliver") not in ("local", "origin", "telegram", "whatsapp", None, ""):
            j["deliver"] = "origin"                    # an explicit chat id: theirs, not ours
        j["next_run_at"] = None
    with io.open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)


# ── export ────────────────────────────────────────────────────────────────────────

_LEEME = {
    "completo": u"""ESTE RESPALDO CONTIENE INFORMACIÓN PRIVADA.
Lleva las conversaciones, la memoria y las llaves de los canales (Telegram, WhatsApp) de
tus agentes. Guárdalo como guardarías tu computadora y no se lo pases a nadie.

Qué es
  Un respaldo completo de Olivaw, hecho el %(when)s con la versión %(version)s.
  Agentes: %(agents)s

Cómo usarlo en otra computadora
  1. Instala Olivaw en la computadora nueva.
  2. Copia esta carpeta completa a esa computadora.
  3. En Olivaw: El equipo -> Respaldo -> Importar, y elige esta carpeta.
  4. Apaga Olivaw en la computadora vieja: dos computadoras con el mismo bot de Telegram
     se roban los mensajes entre sí.

Qué NO lleva
  - La sesión de Claude o Codex (vuelves a entrar en la computadora nueva).
  - Los teléfonos vinculados (los vuelves a vincular) ni la conexión con Olivaw HQ.
  - Cachés, registros y perfiles de navegador, que se rehacen solos.
""",
    "compartir": u"""Agentes de Olivaw para compartir.

Qué es
  La receta de %(agents)s: quién es cada agente, cómo está configurado, sus habilidades,
  sus rutinas y sus notas de trabajo. Hecho el %(when)s con la versión %(version)s.

Qué NO lleva
  Ni memoria, ni conversaciones, ni archivos del espacio de trabajo, ni llaves o
  contraseñas. Quien lo importe conecta sus propios canales.

Cómo usarlo
  En Olivaw: El equipo -> Respaldo -> Importar, y elige esta carpeta.
""",
}


def _version(install_dir):
    for p in (os.path.join(install_dir, "VERSION"),
              os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
                  os.path.abspath(__file__)))), "VERSION")):
        try:
            with io.open(p, encoding="utf-8") as fh:
                return fh.read().strip()
        except OSError:
            continue
    return "?"


def export(install_dir, mode="completo", dest=None, slugs=None, progress=None, now=None):
    """Write the folder. Returns {ok, path, files, bytes, skipped, agents}."""
    if mode not in MODES:
        raise ValueError("Tipo de respaldo desconocido.")
    say = progress or (lambda text: None)
    now = now or datetime.datetime.now()
    dest = dest or default_dest()
    name = "Olivaw %s %s" % ("respaldo" if mode == "completo" else "para compartir",
                             now.strftime("%Y-%m-%d %H%M"))
    out = os.path.join(dest, name)
    if os.path.exists(out):
        raise ValueError("Ya existe una carpeta con ese nombre; espera un minuto y repite.")
    os.makedirs(out)
    count = _Count()
    home = hermes_home()
    agents = [a for a in roster(install_dir) if not slugs or a["slug"] in slugs]
    items = FULL_ITEMS if mode == "completo" else RECIPE_ITEMS
    listed = []
    for a in agents:
        say("Copiando a %s…" % a["name"])
        base = os.path.join(out, "agentes", a["slug"])
        ph = profile_home(a["profile"], home)
        for rel in items:
            _copy_item(ph, rel, os.path.join(base, "hermes"), count)
        if mode == "compartir":
            _recipe_jobs(os.path.join(base, "hermes", "cron", "jobs.json"))
        ws = a.get("workspace") or ""
        if ws and os.path.isdir(ws):
            if mode == "completo":
                _copy_tree(ws, os.path.join(base, "espacio"), count)
            else:
                for doc in ("CLAUDE.md", "AGENTS.md"):
                    if os.path.isfile(os.path.join(ws, doc)):
                        _copy_file(os.path.join(ws, doc), os.path.join(base, "espacio", doc),
                                   count)
        av = os.path.join(install_dir, "avatars")
        for f in (os.listdir(av) if os.path.isdir(av) else []):
            if os.path.splitext(f)[0] == a["slug"]:
                _copy_file(os.path.join(av, f), os.path.join(base, "avatar", f), count)
        listed.append({k: a.get(k) for k in ("slug", "name", "profile", "engine",
                                             "bot_username")})
        listed[-1]["paths"] = {"profile_home": ph, "workspace": ws}
    cfg = _config(install_dir)
    settings = {k: cfg[k] for k in CONFIG_KEYS if k in cfg}
    if mode == "completo":
        settings.update({k: cfg[k] for k in CHANNEL_KEYS if cfg.get(k)})
        for f in ("teams.json", "intercom.json"):
            if os.path.isfile(os.path.join(install_dir, f)):
                _copy_file(os.path.join(install_dir, f), os.path.join(out, "olivaw", f), count)
    manifest = {"format": FORMAT, "kind": mode, "olivaw_version": _version(install_dir),
                "created": now.isoformat(timespec="seconds"), "agents": listed,
                "settings": settings, "hermes_home": home,
                "files": count.files, "bytes": count.bytes, "skipped": count.skipped[:200]}
    with io.open(os.path.join(out, MANIFEST), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, ensure_ascii=False)
    with io.open(os.path.join(out, README), "w", encoding="utf-8-sig", newline="\r\n") as fh:
        fh.write(_LEEME[mode] % {"when": now.strftime("%d/%m/%Y %H:%M"),
                                 "version": manifest["olivaw_version"],
                                 "agents": ", ".join(a["name"] for a in listed) or "ninguno"})
    return {"ok": True, "path": out, "files": count.files, "bytes": count.bytes,
            "skipped": count.skipped, "agents": [a["name"] for a in listed]}


# ── import ────────────────────────────────────────────────────────────────────────

def read_manifest(folder):
    try:
        with io.open(os.path.join(folder, MANIFEST), encoding="utf-8") as fh:
            m = json.load(fh)
    except (OSError, ValueError):
        raise ValueError("Esa carpeta no es un respaldo de Olivaw (no encontré %s)." % MANIFEST)
    if not isinstance(m, dict) or m.get("format") != FORMAT or not isinstance(
            m.get("agents"), list):
        raise ValueError("Ese respaldo es de una versión de Olivaw que no sé leer.")
    return m


def inspect(install_dir, folder):
    """What importing this folder would do, before doing it."""
    m = read_manifest(folder)
    taken = {a["slug"] for a in roster(install_dir)} | agents_registry.existing_profiles()
    plan = []
    for a in m["agents"]:
        slug = a.get("slug") or ""
        if slug == "default":
            new = agents_registry.unique_slug(a.get("name") or "principal", taken, install_dir)
            taken.add(new)
            plan.append({"slug": slug, "name": a.get("name"), "as": "extra-or-main",
                         "new_slug": new})
            continue
        new = slug if slug not in taken and agents_registry.valid_profile(slug) else \
            agents_registry.unique_slug(a.get("name") or slug, taken, install_dir)
        taken.add(new)
        plan.append({"slug": slug, "name": a.get("name"), "as": "extra", "new_slug": new,
                     "renamed": new != slug})
    return {"ok": True, "kind": m.get("kind"), "created": m.get("created"),
            "version": m.get("olivaw_version"), "agents": plan,
            "bytes": m.get("bytes"), "files": m.get("files")}


def _variants(path):
    """The ways a path appears inside config files: as written, with forward slashes, and
    JSON-escaped."""
    if not path:
        return []
    p = os.path.normpath(path)
    return [p.replace("\\", "\\\\"), p, p.replace("\\", "/")]


def _rewrite_paths(folder, pairs):
    """Old computer's paths -> this computer's, in the files that hold paths."""
    for rel in ("config.yaml", "profile.yaml", os.path.join("cron", "jobs.json")):
        path = os.path.join(folder, rel)
        if not os.path.isfile(path):
            continue
        with io.open(path, encoding="utf-8-sig", errors="replace") as fh:
            text = fh.read()
        new = text
        for old, cur in pairs:
            for o, c in zip(_variants(old), _variants(cur)):
                if o and o != c:
                    new = new.replace(o, c)
        if new != text:
            with io.open(path, "w", encoding="utf-8", newline="") as fh:
                fh.write(new)


def _move_aside(paths, stash):
    """Move the files being replaced into ``stash``, all or none. A database goes with its
    -wal and -shm, or the new database would be read through the old one's journal. A file
    the running agent holds open cannot be moved on Windows; then everything already moved
    goes back and the import stops, rather than leaving half an agent."""
    todo = []
    for p in paths:
        for q in (p, p + "-wal", p + "-shm"):
            if os.path.exists(q) and q not in todo:
                todo.append(q)
    moved = []
    os.makedirs(stash, exist_ok=True)
    try:
        for q in todo:
            to = os.path.join(stash, os.path.basename(q))
            os.rename(q, to)
            moved.append((q, to))
    except OSError:
        for q, to in reversed(moved):
            try:
                os.rename(to, q)
            except OSError:
                pass
        raise ValueError("Tu agente principal está usando sus archivos ahora mismo. "
                         "Apágalo (El equipo -> pausar) y vuelve a importar.")


def import_(install_dir, folder, replace_main=False, progress=None, now=None):
    """Bring the folder's agents in. Returns {ok, agents: [{name, slug}], detail}."""
    say = progress or (lambda text: None)
    m = read_manifest(folder)
    plan = inspect(install_dir, folder)["agents"]
    home = hermes_home()
    now = now or datetime.datetime.now()
    done = []
    for a, p in zip(m["agents"], plan):
        src = os.path.join(folder, "agentes", a["slug"])
        if not os.path.isdir(src):
            continue
        old = a.get("paths") or {}
        if a["slug"] == "default" and replace_main:
            say("Reemplazando al agente principal…")
            stash = os.path.join(install_dir, "antes-de-importar-%s" % now.strftime(
                "%Y%m%d-%H%M%S"))
            inside = os.path.join(src, "hermes")
            names = [os.path.join(home, n) for n in os.listdir(inside)] if os.path.isdir(
                inside) else []
            _move_aside(names, os.path.join(stash, "hermes"))
            _copy_tree(inside, home, _Count(), top=False)
            ws = default_workspace(install_dir)
            if ws and os.path.isdir(os.path.join(src, "espacio")):
                _copy_tree(os.path.join(src, "espacio"), ws, _Count())
            _rewrite_paths(home, [(old.get("workspace"), ws), (old.get("profile_home"), home)])
            _merge_settings(install_dir, m.get("settings") or {})
            done.append({"name": a.get("name"), "slug": "default", "main": True})
            continue
        slug = p["new_slug"]
        say("Importando a %s…" % (a.get("name") or slug))
        ph = profile_home(slug, home)
        if os.path.exists(ph):
            continue                                       # never on top of an agent
        _copy_tree(os.path.join(src, "hermes"), ph, _Count(), top=False)
        ws = os.path.join(agents_registry.agent_dir(slug, install_dir), "workspace")
        os.makedirs(ws, exist_ok=True)
        if os.path.isdir(os.path.join(src, "espacio")):
            _copy_tree(os.path.join(src, "espacio"), ws, _Count())
        _rewrite_paths(ph, [(old.get("workspace"), ws), (old.get("profile_home"), ph)])
        av = os.path.join(src, "avatar")
        for f in (os.listdir(av) if os.path.isdir(av) else []):
            os.makedirs(os.path.join(install_dir, "avatars"), exist_ok=True)
            shutil.copy2(os.path.join(av, f), os.path.join(
                install_dir, "avatars", slug + os.path.splitext(f)[1]))
        name = a.get("name") or slug
        if a["slug"] == "default":
            name = "%s (importado)" % name
        agents_registry.upsert({
            "slug": slug, "name": name, "profile": slug,
            "port": agents_registry.next_port(install_dir), "workspace": ws,
            "claude_config_dir": "", "enabled": True, "gateway_enabled": True,
            "engine": a.get("engine") or "", "bot_username": a.get("bot_username") or ""},
            install_dir)
        done.append({"name": name, "slug": slug})
    return {"ok": True, "agents": done, "kind": m.get("kind"),
            "detail": "Listo: %d agente(s). Olivaw los enciende en un minuto." % len(done)}


def _merge_settings(install_dir, settings):
    """The backup's settings, only where this computer has none of its own."""
    path = os.path.join(install_dir, "updater.config.json")
    cfg = _config(install_dir)
    changed = False
    for k, v in settings.items():
        if k in CONFIG_KEYS + CHANNEL_KEYS and not cfg.get(k):
            cfg[k] = v
            changed = True
    if changed:
        tmp = path + ".tmp"
        with io.open(tmp, "w", encoding="utf-8") as fh:
            json.dump(cfg, fh, indent=2, ensure_ascii=False)
        os.replace(tmp, path)


# ── running it from the console (minutes, so in the background) ───────────────────

def start(kind, fn, *args, **kw):
    with _lock:
        job = _state["job"]
        if job and job.get("running"):
            return {"ok": False, "detail": "Ya hay un respaldo en curso."}
        job = {"kind": kind, "running": True, "step": "Empezando…", "started": time.time()}
        _state["job"] = job

    def run():
        try:
            res = fn(*args, progress=lambda t: job.__setitem__("step", t), **kw)
            job.update(result=res, ok=True)
        except Exception as e:  # noqa: BLE001
            job.update(ok=False, detail=str(e))
        finally:
            job["running"] = False
            job["ended"] = time.time()
    threading.Thread(target=run, name="olivaw-portable", daemon=True).start()
    return {"ok": True, "detail": "En curso."}


def status():
    job = _state["job"]
    return {"ok": True, "job": dict(job) if job else None}


def found(dest=None):
    """Backups already in the usual folder, newest first - what the import list offers."""
    dest = dest or default_dest()
    out = []
    for n in (os.listdir(dest) if os.path.isdir(dest) else []):
        p = os.path.join(dest, n)
        try:
            m = read_manifest(p)
        except ValueError:
            continue
        out.append({"path": p, "name": n, "kind": m.get("kind"), "created": m.get("created"),
                    "agents": [a.get("name") for a in m.get("agents") or []]})
    return sorted(out, key=lambda r: r.get("created") or "", reverse=True)
