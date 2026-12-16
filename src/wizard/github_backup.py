# -*- coding: utf-8 -*-
r"""Each agent's workspace and nightly journal, pushed to a PRIVATE GitHub repository of the
owner's own. Off until she turns it on, one agent at a time.

This is the first thing in Olivaw that sends an agent's files to a third party, so the
rules are written first and the code is held to them:

  * **Private, checked every time.** A repository is created private, and before EVERY
    push it is asked again; one that has become public gets nothing, and the owner is told.
  * **The workspace is never touched by git.** The backup keeps its own git directory in
    the install folder (``backups/<agente>.git``) and points it at the workspace as a work
    tree. An agent's workspace that is itself a git project keeps its own ``.git``, its own
    remote and its own history; this never commits there, never adds a remote there, and
    never writes a ``.gitignore`` there. (The one file it does write into the workspace is
    the journal page, in Olivaw's own ``.olivaw/`` folder.)
  * **Secrets stay home.** The exclusions live in the backup's ``info/exclude``: ``.env``
    files, keys and certificates, databases (where conversations live), logs, browser
    profiles, virtualenvs. Anything over 50 MB is skipped and reported - GitHub refuses
    100 MB, and a file that size is almost never the agent's own work.
  * **The token never appears where another process can read it.** It is sealed in the
    operating system's keystore (the same seal the key vault uses), handed to git through
    ``GIT_CONFIG_*`` environment variables rather than the command line, and the credential
    helper is switched off for those calls - otherwise Git Credential Manager would answer a
    failed push by opening a login window on the owner's screen at three in the morning.
  * **Never destroys history on either side.** A push GitHub rejects (somebody edited the
    repository there) goes to a dated branch instead, and the owner is told. Nothing is ever
    pulled into the workspace.

Login is GitHub's device flow - "Iniciar sesión con GitHub", a short code typed on
github.com - through an OAuth app registered for Olivaw (``github_client_id`` in
updater.config.json, or OLIVAW_GITHUB_CLIENT_ID). Until one is configured, and as a fallback
always, a personal access token can be pasted instead.
"""

import base64
import io
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta

from . import hermes_ctl, journal

try:
    from winspawn import quiet          # installed layout: src/ is on the path
except ImportError:  # pragma: no cover
    def quiet(**kw):
        return kw

API = "https://api.github.com"
REMOTE_FMT = "https://github.com/%s.git"     # a local path in the tests, GitHub otherwise
CONFIG = "github_backup.json"
TOKEN_KEY = "github:token"
SCOPE = "repo"
DEFAULT_CLIENT_ID = "Ov23liLQf80mnxIqy57I"   # Olivaw's OAuth app (public by design); config/env win
DEFAULT_HOUR = 3              # local time; inside the supervisor's quiet window
MAX_FILE = 50 * 1024 * 1024
UA = "Olivaw-backup"

# Paths git must never see. Directory patterns end in "/". Written into the backup's own
# info/exclude - never into the workspace.
EXCLUDE = (
    "# Olivaw: lo que nunca sale de este equipo",
    ".env", ".env.*", "*.env", "**/.env", "**/.env.*",
    "*.key", "*.pem", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.kdbx", "*.ppk",
    "id_rsa*", "id_ed25519*", "id_ecdsa*", "*.asc",
    "credentials.json", "**/credentials.json", "secrets.json", "**/secrets.json",
    "token.json", "**/token.json", "*.token",
    "*.db", "*.db-*", "*.sqlite", "*.sqlite3", "*.sqlite-*",
    "*.log", "logs/",
    "node_modules/", "__pycache__/", "*.pyc", ".venv/", "venv/", "env/",
    "chrome-debug/", "browser-profile/", "**/Default/Cookies", "**/Default/Login Data",
    ".git/", "**/.git/",
    "Thumbs.db", ".DS_Store", "~$*",
)

_lock = threading.RLock()
_flows = {}           # nonce -> device flow in progress (memory only; it lives minutes)
_running = {}         # slug -> {"started": t} while a backup runs


# ── config ────────────────────────────────────────────────────────────────────

def _path(install_dir, name=CONFIG):
    return os.path.join(install_dir, name)


def load(install_dir):
    try:
        with io.open(_path(install_dir), encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save(install_dir, data):
    path = _path(install_dir)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, path)


def client_id(install_dir):
    env = (os.environ.get("OLIVAW_GITHUB_CLIENT_ID") or "").strip()
    if env:
        return env
    try:
        with io.open(_path(install_dir, "updater.config.json"), encoding="utf-8") as fh:
            cid = (json.load(fh) or {}).get("github_client_id") or ""
        if cid.strip():
            return cid.strip()
    except (OSError, ValueError, AttributeError):
        pass
    return DEFAULT_CLIENT_ID


# ── the token: sealed, never printed ──────────────────────────────────────────

def _vault():
    from . import vault  # noqa: PLC0415
    return vault


def token(install_dir):
    try:
        return _vault()._unseal(install_dir, TOKEN_KEY) or None
    except Exception:  # noqa: BLE001
        return None


def _store_token(install_dir, value):
    _vault()._seal(install_dir, TOKEN_KEY, value)


def _forget_token(install_dir):
    try:
        _vault()._unseal_forget(install_dir, TOKEN_KEY)
    except Exception:  # noqa: BLE001
        pass


# ── GitHub, over HTTPS ────────────────────────────────────────────────────────

def _http(method, url, tok=None, body=None, form=False, timeout=30):
    """(status, json-or-text, headers). Never raises; status 0 means no answer at all."""
    data, headers = None, {"User-Agent": UA, "Accept": "application/json"}
    if "api.github.com" in url:
        headers["Accept"] = "application/vnd.github+json"
        headers["X-GitHub-Api-Version"] = "2022-11-28"
    if tok:
        headers["Authorization"] = "Bearer " + tok
    if body is not None:
        if form:
            data = urllib.parse.urlencode(body).encode("utf-8")
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        else:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
            return r.status, _json(raw), dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        return e.code, _json(raw), dict(e.headers or {})
    except Exception as e:  # noqa: BLE001
        return 0, {"message": str(e)[:200]}, {}


def _json(raw):
    try:
        return json.loads(raw) if raw else {}
    except ValueError:
        return {"message": raw[:200]}


def whoami(tok):
    """{login, name, scopes} for a token, or None. Scopes are reported only by classic
    tokens; a fine-grained one shows none and is judged by what it can do instead."""
    st, data, hdrs = _http("GET", API + "/user", tok)
    if st != 200 or not isinstance(data, dict) or not data.get("login"):
        return None
    scopes = [s.strip() for s in (hdrs.get("X-OAuth-Scopes") or hdrs.get("x-oauth-scopes")
                                  or "").split(",") if s.strip()]
    return {"login": data["login"], "name": data.get("name") or data["login"],
            "scopes": scopes, "fine_grained": not (hdrs.get("X-OAuth-Scopes") or
                                                   hdrs.get("x-oauth-scopes"))}


# ── logging in ────────────────────────────────────────────────────────────────

def device_start(install_dir):
    """Step one of "Iniciar sesión con GitHub": a short code for the owner to type."""
    cid = client_id(install_dir)
    if not cid:
        return {"ok": False, "no_app": True,
                "detail": "Este Olivaw todavía no tiene su app de GitHub configurada. Usa la "
                          "opción de pegar un token."}
    st, data, _ = _http("POST", "https://github.com/login/device/code",
                        body={"client_id": cid, "scope": SCOPE}, form=True)
    if st != 200 or not isinstance(data, dict) or not data.get("device_code"):
        return {"ok": False, "detail": "GitHub no respondió al pedir el código (%s)."
                                       % ((data or {}).get("error_description")
                                          or (data or {}).get("message") or st)}
    nonce = secrets.token_urlsafe(12)
    with _lock:
        _flows[nonce] = {"device_code": data["device_code"], "client_id": cid,
                         "interval": int(data.get("interval") or 5),
                         "expires": time.time() + int(data.get("expires_in") or 900),
                         "next": time.time()}
    return {"ok": True, "flow": nonce, "user_code": data.get("user_code"),
            "verification_uri": data.get("verification_uri") or "https://github.com/login/device",
            "expires_in": int(data.get("expires_in") or 900)}


def device_poll(install_dir, nonce):
    """Step two, asked by the console every few seconds. Waits are GitHub's, not ours."""
    with _lock:
        flow = _flows.get(nonce)
    if not flow:
        return {"ok": False, "state": "unknown", "detail": "Ese inicio de sesión ya no existe."}
    now = time.time()
    if now > flow["expires"]:
        with _lock:
            _flows.pop(nonce, None)
        return {"ok": False, "state": "expired", "detail": "El código caducó. Pide uno nuevo."}
    if now < flow["next"]:
        return {"ok": True, "state": "pending"}
    st, data, _ = _http("POST", "https://github.com/login/oauth/access_token", body={
        "client_id": flow["client_id"], "device_code": flow["device_code"],
        "grant_type": "urn:ietf:params:oauth:grant-type:device_code"}, form=True)
    err = (data or {}).get("error") if isinstance(data, dict) else None
    if err in ("authorization_pending", "slow_down"):
        with _lock:
            if err == "slow_down":
                flow["interval"] += 5
            flow["next"] = now + flow["interval"]
        return {"ok": True, "state": "pending"}
    with _lock:
        _flows.pop(nonce, None)
    if err == "access_denied":
        return {"ok": False, "state": "denied", "detail": "Cancelaste el permiso en GitHub."}
    if err or not (data or {}).get("access_token"):
        return {"ok": False, "state": "error",
                "detail": "GitHub no entregó el permiso (%s)." % (err or st)}
    return _link(install_dir, data["access_token"], via="app")


def set_token(install_dir, value):
    """The fallback: a personal access token, pasted. Checked before it is kept."""
    value = (value or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_\-]{20,255}", value):
        return {"ok": False, "detail": "Eso no parece un token de GitHub."}
    return _link(install_dir, value, via="token")


def _link(install_dir, tok, via):
    me = whoami(tok)
    if not me:
        return {"ok": False, "detail": "GitHub no aceptó ese acceso."}
    if not me["fine_grained"] and SCOPE not in me["scopes"]:
        return {"ok": False, "detail": "Ese token no tiene el permiso «repo», que hace falta "
                                       "para crear repositorios privados y subir a ellos."}
    try:
        _store_token(install_dir, tok)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "detail": "No hay dónde guardar el acceso de forma segura en este "
                                       "equipo (%s), así que no lo guardé." % type(e).__name__}
    data = load(install_dir)
    data["account"] = {"login": me["login"], "name": me["name"], "via": via,
                       "linked_at": time.time()}
    save(install_dir, data)
    return {"ok": True, "state": "linked", "login": me["login"], "name": me["name"],
            "detail": "Conectado a GitHub como %s." % me["login"]}


def unlink(install_dir):
    _forget_token(install_dir)
    data = load(install_dir)
    data.pop("account", None)
    save(install_dir, data)
    return {"ok": True, "detail": "Olivaw ya no tiene acceso a tu GitHub."}


# ── repositories ──────────────────────────────────────────────────────────────

def default_repo_name(slug):
    return "olivaw-%s" % re.sub(r"[^a-z0-9-]+", "-", (slug or "agente").lower()).strip("-")


def check_private(tok, full_name):
    """(exists, private) for owner/name. The question asked before every push."""
    st, data, _ = _http("GET", "%s/repos/%s" % (API, full_name), tok)
    if st == 404:
        return False, None
    if st != 200 or not isinstance(data, dict):
        return None, None
    return True, bool(data.get("private"))


def ensure_repo(install_dir, slug, name=None, agent_name=None):
    """Create the private repository for this agent, or adopt an existing private one."""
    tok = token(install_dir)
    acct = (load(install_dir).get("account") or {})
    if not tok or not acct.get("login"):
        return {"ok": False, "detail": "Primero conecta Olivaw con tu GitHub."}
    name = (name or default_repo_name(slug)).strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,100}", name):
        return {"ok": False, "detail": "Ese nombre de repositorio no es válido."}
    full = "%s/%s" % (acct["login"], name)
    exists, private = check_private(tok, full)
    if exists is None:
        return {"ok": False, "detail": "No pude preguntarle a GitHub por %s." % full}
    if exists and not private:
        return {"ok": False, "public": True,
                "detail": "%s ya existe y es PÚBLICO. No subo nada ahí; elige otro nombre." % full}
    if not exists:
        st, data, _ = _http("POST", API + "/user/repos", tok, body={
            "name": name, "private": True, "auto_init": False, "has_issues": False,
            "has_wiki": False, "has_projects": False,
            "description": "Respaldo de %s, hecho por Olivaw." % (agent_name or slug)})
        if st not in (200, 201):
            return {"ok": False, "detail": "GitHub no creó el repositorio (%s)."
                                           % ((data or {}).get("message") or st)}
        if not (data or {}).get("private"):
            return {"ok": False, "public": True,
                    "detail": "GitHub creó %s pero no como privado. No subo nada ahí." % full}
    with _lock:
        data = load(install_dir)
        agents = data.setdefault("agents", {})
        row = agents.setdefault(slug, {})
        row.update(repo=full, enabled=True)
        save(install_dir, data)
    return {"ok": True, "repo": full, "created": not exists,
            "detail": ("Creé %s, privado." if not exists else "Uso %s, que ya era privado.")
                      % full}


def set_enabled(install_dir, slug, on):
    with _lock:
        data = load(install_dir)
        row = data.setdefault("agents", {}).setdefault(slug, {})
        row["enabled"] = bool(on)
        save(install_dir, data)
    return {"ok": True, "enabled": bool(on)}


def set_hour(install_dir, hour):
    try:
        hour = int(hour)
    except (TypeError, ValueError):
        return {"ok": False, "detail": "Esa no es una hora."}
    if not 0 <= hour <= 23:
        return {"ok": False, "detail": "La hora va de 0 a 23."}
    with _lock:
        data = load(install_dir)
        data["hour"] = hour
        save(install_dir, data)
    return {"ok": True, "hour": hour}


# ── git, kept out of the workspace ────────────────────────────────────────────

def git_dir(install_dir, slug):
    return os.path.join(install_dir, "backups", "%s.git" % slug)


def _auth_env(tok):
    """Credentials for one git process, through the environment - never argv - and with the
    credential helper off, so a failure is an error message rather than a login window."""
    basic = base64.b64encode(("x-access-token:%s" % tok).encode("utf-8")).decode("ascii")
    return {"GIT_CONFIG_COUNT": "2",
            "GIT_CONFIG_KEY_0": "http.https://github.com/.extraheader",
            "GIT_CONFIG_VALUE_0": "AUTHORIZATION: basic %s" % basic,
            "GIT_CONFIG_KEY_1": "credential.helper",
            "GIT_CONFIG_VALUE_1": ""}


def _git(args, gdir, work, extra_env=None, timeout=600):
    env = dict(os.environ)
    env.update({"GIT_DIR": gdir, "GIT_WORK_TREE": work, "GIT_TERMINAL_PROMPT": "0",
                "GCM_INTERACTIVE": "never", "GIT_ASKPASS": "", "SSH_ASKPASS": ""})
    env.update(extra_env or {})
    p = subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "core.quotepath=false",
                        "-c", "core.longpaths=true", "-c", "safe.directory=*"] + list(args),
                       **quiet(cwd=work, env=env, capture_output=True, timeout=timeout))
    return (p.returncode,
            (p.stdout or b"").decode("utf-8", "replace"),
            _scrub((p.stderr or b"").decode("utf-8", "replace")))


def _scrub(text):
    return re.sub(r"(basic|bearer|token)\s+[A-Za-z0-9+/=_\-]{12,}", r"\1 «oculto»", text, flags=re.I)


def _init(gdir, work):
    if not os.path.isfile(os.path.join(gdir, "HEAD")):
        os.makedirs(gdir, exist_ok=True)
        rc, _o, err = _git(["init", "-q"], gdir, work)
        if rc:
            raise RuntimeError("git init: %s" % err.strip()[:200])
        _git(["symbolic-ref", "HEAD", "refs/heads/main"], gdir, work)
    os.makedirs(os.path.join(gdir, "info"), exist_ok=True)


def _big_files(work):
    """Paths over MAX_FILE, relative and with forward slashes, skipping excluded trees."""
    skip = {".git", "node_modules", "__pycache__", ".venv", "venv", "env", "chrome-debug",
            "browser-profile", "logs"}
    out = []
    for root, dirs, files in os.walk(work):
        dirs[:] = [d for d in dirs if d not in skip]
        for f in files:
            p = os.path.join(root, f)
            try:
                if os.path.getsize(p) > MAX_FILE:
                    out.append(os.path.relpath(p, work).replace(os.sep, "/"))
            except OSError:
                continue
    return sorted(out)


def _write_excludes(gdir, big):
    lines = list(EXCLUDE) + ["", "# Olivaw: demasiado grandes para GitHub (más de 50 MB)"]
    lines += ["/" + b for b in big]
    with io.open(os.path.join(gdir, "info", "exclude"), "w", encoding="utf-8",
                 newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")


def _changes(gdir, work):
    rc, out, _ = _git(["diff", "--cached", "--name-status", "--no-renames"], gdir, work)
    c = {"added": 0, "modified": 0, "deleted": 0}
    for line in out.splitlines():
        k = line[:1]
        if k == "A":
            c["added"] += 1
        elif k == "D":
            c["deleted"] += 1
        elif k:
            c["modified"] += 1
    return c


# ── one backup ────────────────────────────────────────────────────────────────

def run(install_dir, slug, workspace, agent_name=None, profile=None, port=None, day=None,
        log=None):
    """Journal, commit, push - for one agent. Returns what happened, in the owner's words."""
    with _lock:
        if slug in _running:
            return {"ok": False, "busy": True, "detail": "Ya se está respaldando."}
        _running[slug] = {"started": time.time()}
    try:
        return _run(install_dir, slug, workspace, agent_name, profile, port, day, log)
    finally:
        with _lock:
            _running.pop(slug, None)


def _record(install_dir, slug, **fields):
    with _lock:
        data = load(install_dir)
        row = data.setdefault("agents", {}).setdefault(slug, {})
        row.update(fields)
        save(install_dir, data)


def _run(install_dir, slug, workspace, agent_name, profile, port, day, log):
    data = load(install_dir)
    row = (data.get("agents") or {}).get(slug) or {}
    repo = row.get("repo")
    tok = token(install_dir)
    now = time.time()
    if not tok or not (data.get("account") or {}).get("login"):
        return _fail(install_dir, slug, "Olivaw no está conectado a GitHub.")
    if not repo:
        return _fail(install_dir, slug, "Este agente no tiene repositorio todavía.")
    if not workspace or not os.path.isdir(workspace):
        return _fail(install_dir, slug, "No encuentro la carpeta de trabajo de este agente.")
    exists, private = check_private(tok, repo)
    if exists is None:
        return _fail(install_dir, slug, "No pude comprobar con GitHub que %s siga siendo "
                                        "privado, así que hoy no subí nada." % repo)
    if not exists:
        return _fail(install_dir, slug, "El repositorio %s ya no existe en GitHub." % repo)
    if not private:
        return _fail(install_dir, slug, "%s ahora es PÚBLICO. No subí nada; vuélvelo privado "
                                        "o elige otro repositorio." % repo, public=True)

    gdir = git_dir(install_dir, slug)
    # The nightly run passes yesterday - at three in the morning the day worth writing
    # about is the one that just ended. "Respaldar ahora" writes today so far; the night
    # then rewrites that page with the whole day.
    day = day or date.fromtimestamp(now)
    try:
        _init(gdir, workspace)
        big = _big_files(workspace)
        _write_excludes(gdir, big)
        # Stage once to count the day's files, then write the page with that count, then
        # stage the page too: the journal reports the same change set it ships with.
        _git(["add", "-A"], gdir, workspace, timeout=1800)
        files = _changes(gdir, workspace)
        files["skipped"] = len(big)
        page = journal.write(agent_name or slug, profile, workspace, day, install_dir, port,
                             files)
        _git(["add", "-A"], gdir, workspace, timeout=1800)
        rc, _o, _e = _git(["diff", "--cached", "--quiet"], gdir, workspace)
        committed = False
        if rc != 0:
            rc, _o, err = _git(["-c", "user.name=Olivaw",
                                "-c", "user.email=olivaw@users.noreply.github.com",
                                "commit", "-q", "-m", "Respaldo del %s" % day.strftime("%Y-%m-%d")],
                               gdir, workspace)
            if rc:
                return _fail(install_dir, slug, "git no pudo guardar el respaldo: %s"
                             % err.strip()[:200])
            committed = True
        url = REMOTE_FMT % repo
        rc, _o, err = _git(["push", "--porcelain", url, "HEAD:refs/heads/main"], gdir,
                           workspace, extra_env=_auth_env(tok), timeout=3600)
        branch = "main"
        if rc and re.search(r"rejected|non-fast-forward|fetch first", err, re.I):
            # Someone changed the repository on GitHub. Never overwrite that, never pull it
            # into the workspace: today's backup goes beside it, on its own branch.
            branch = "olivaw-%s" % datetime.fromtimestamp(now).strftime("%Y%m%d-%H%M")
            rc, _o, err = _git(["push", "--porcelain", url, "HEAD:refs/heads/%s" % branch],
                               gdir, workspace, extra_env=_auth_env(tok), timeout=3600)
        if rc:
            return _fail(install_dir, slug, "GitHub no aceptó el respaldo: %s" % err.strip()[:240])
        _rc, sha, _e = _git(["rev-parse", "--short", "HEAD"], gdir, workspace)
    except subprocess.TimeoutExpired:
        return _fail(install_dir, slug, "El respaldo tardó demasiado y lo detuve.")
    except Exception as e:  # noqa: BLE001
        return _fail(install_dir, slug, "El respaldo falló: %s" % str(e)[:200])

    detail = ("Respaldado en %s%s." % (repo, "" if branch == "main" else
                                        " (en la rama %s, porque el repositorio cambió en "
                                        "GitHub)" % branch))
    if not committed:
        detail = "Sin cambios desde el último respaldo; %s está al día." % repo
    if big:
        detail += " No subí %d archivo%s de más de 50 MB." % (len(big), "" if len(big) == 1 else "s")
    _record(install_dir, slug, last_run=now, last_ok=now, last_error="", last_commit=sha.strip(),
            last_branch=branch, last_files=files, last_journal=os.path.relpath(page, workspace))
    if log:
        log("backup: %s -> %s (%s)" % (slug, repo, detail))
    return {"ok": True, "repo": repo, "branch": branch, "commit": sha.strip(),
            "files": files, "committed": committed, "detail": detail}


def _fail(install_dir, slug, why, **extra):
    _record(install_dir, slug, last_run=time.time(), last_error=why)
    out = {"ok": False, "detail": why}
    out.update(extra)
    return out


# ── the night, and the console ────────────────────────────────────────────────

def targets(install_dir):
    """Every agent that could be backed up: slug, name, profile, bridge port, workspace.

    One resolver for the console and the supervisor, so the folder shown is the folder
    pushed. The main agent's workspace is the one its bridge runs in (updater.config.json),
    the others' come from the registry.
    """
    from . import agents_registry  # noqa: PLC0415
    ws = ""
    try:
        with io.open(_path(install_dir, "updater.config.json"), encoding="utf-8") as fh:
            ws = ((json.load(fh) or {}).get("env") or {}).get("CLAUDE_BRIDGE_WORKSPACE") or ""
    except (OSError, ValueError, AttributeError):
        pass
    out = [{"slug": "default", "name": "Agente principal", "profile": "default",
            "port": agents_registry.BASE_PORT,
            "workspace": ws or os.path.join(os.path.expanduser("~"), "hermes-workspace")}]
    for a in agents_registry.list_agents(install_dir):
        slug = a.get("slug")
        if not slug:
            continue
        out.append({"slug": slug, "name": a.get("name") or slug,
                    "profile": a.get("profile") or slug, "port": a.get("port"),
                    "workspace": a.get("workspace") or os.path.join(
                        agents_registry.agent_dir(slug, install_dir), "workspace")})
    return out


def journal_day(now=None, run_hour=None):
    """The day a nightly run writes about: yesterday when it runs in the small hours,
    today when the owner chose an evening hour."""
    now = now or time.time()
    h = datetime.fromtimestamp(now).hour if run_hour is None else run_hour
    d = date.fromtimestamp(now)
    return d - timedelta(days=1) if h < 12 else d


def run_due(install_dir, log=None, now=None):
    """The nightly pass: every agent whose backup is due, one after another."""
    slugs = due(install_dir, now)
    if not slugs:
        return []
    found = {t["slug"]: t for t in targets(install_dir)}
    day = journal_day(now, hour(install_dir))
    results = []
    for slug in slugs:
        t = found.get(slug)
        if not t:
            results.append((slug, _fail(install_dir, slug, "Este agente ya no existe.")))
            continue
        results.append((slug, run(install_dir, slug, t["workspace"], t["name"], t["profile"],
                                  t["port"], day=day, log=log)))
    return results


def hour(install_dir):
    try:
        return int(load(install_dir).get("hour", DEFAULT_HOUR))
    except (TypeError, ValueError):
        return DEFAULT_HOUR


def due(install_dir, now=None):
    """Slugs whose nightly backup has not run today and whose hour has come."""
    now = now or time.time()
    data = load(install_dir)
    if not (data.get("account") or {}).get("login"):
        return []
    today = date.fromtimestamp(now)
    if datetime.fromtimestamp(now).hour < hour(install_dir):
        return []
    out = []
    for slug, row in (data.get("agents") or {}).items():
        if not row.get("enabled") or not row.get("repo"):
            continue
        last = row.get("last_run")
        if last and date.fromtimestamp(float(last)) >= today:
            continue
        out.append(slug)
    return out


def status(install_dir):
    data = load(install_dir)
    acct = data.get("account") or {}
    agents = {}
    for slug, row in (data.get("agents") or {}).items():
        agents[slug] = dict(row, running=slug in _running)
    return {"linked": bool(acct.get("login") and token(install_dir)),
            "account": acct, "app": bool(client_id(install_dir)),
            "hour": hour(install_dir), "agents": agents}
