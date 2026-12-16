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
    profiles. Never listed anywhere, not even by name.
  * **Context, not an archive.** The backup is there so the agent can keep working on a
    new computer: code, texts, documents, small images. Media, model weights, archives,
    virtualenvs, nested git projects and anything over 20 MB stay home; a workspace over
    1 GB leaves its biggest folders home too (GitHub refuses pushes over 2 GB). All of it
    is listed - path, size, why - in ``.olivaw/inventario.md``, which IS backed up.
  * **One backup of an agent at a time**, across processes: the console and the
    supervisor's night share a lock file.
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
import fnmatch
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
MAX_FILE = 20 * 1024 * 1024          # a file bigger than this is data or media, not context
MAX_TOTAL = 1024 * 1024 * 1024       # per agent; GitHub refuses pushes over 2 GB
LOCK_STALE_S = 3 * 3600              # a backup lock older than this was left by a dead process
INVENTORY = ".olivaw/inventario.md"
UA = "Olivaw-backup"

# What the backup is FOR: a new computer gets the agent's context - its code, texts,
# documents, small images - and can keep working. Media, model weights, archives and
# installable environments are not context; they are listed in the inventory instead.
SKIP_EXT = {
    # video
    ".mp4": "video", ".mov": "video", ".m4v": "video", ".avi": "video", ".mkv": "video",
    ".webm": "video", ".wmv": "video", ".flv": "video", ".mpg": "video", ".mpeg": "video",
    ".3gp": "video", ".mts": "video",
    # audio
    ".wav": "audio", ".mp3": "audio", ".m4a": "audio", ".aac": "audio", ".flac": "audio",
    ".ogg": "audio", ".opus": "audio", ".wma": "audio", ".aiff": "audio", ".aif": "audio",
    # model weights and numeric blobs
    ".tflite": "modelo", ".onnx": "modelo", ".pt": "modelo", ".pth": "modelo",
    ".ckpt": "modelo", ".safetensors": "modelo", ".gguf": "modelo", ".h5": "modelo",
    ".pb": "modelo", ".npy": "modelo", ".npz": "modelo", ".bin": "binario",
    # archives, installers, disk images
    ".zip": "comprimido", ".7z": "comprimido", ".rar": "comprimido", ".tar": "comprimido",
    ".gz": "comprimido", ".tgz": "comprimido", ".bz2": "comprimido", ".xz": "comprimido",
    ".zst": "comprimido", ".iso": "imagen de disco", ".dmg": "imagen de disco",
    ".vhd": "imagen de disco", ".vhdx": "imagen de disco", ".msi": "instalador",
    ".exe": "programa", ".dll": "programa",
    # downloads that never finished
    ".crdownload": "descarga incompleta", ".part": "descarga incompleta",
    ".partial": "descarga incompleta", ".tmp": "temporal",
}
# Folders that are rebuilt, not written: never uploaded, wherever they are.
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "env", "logs",
             "chrome-debug", "browser-profile", "site-packages", ".next", ".nuxt", ".cache",
             ".mypy_cache", ".pytest_cache", ".ruff_cache", ".gradle", ".tox", ".vs",
             ".parcel-cache", ".turbo"}
TOP_SKIP = {"tmp", "temp"}           # only at the top of the workspace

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
    "*.pyc", "**/Default/Cookies", "**/Default/Login Data",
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
        if not row.get("enabled"):
            row["enabled_at"] = time.time()
        row.update(repo=full, enabled=True)
        save(install_dir, data)
    return {"ok": True, "repo": full, "created": not exists,
            "detail": ("Creé %s, privado." if not exists else "Uso %s, que ya era privado.")
                      % full}


def set_enabled(install_dir, slug, on):
    with _lock:
        data = load(install_dir)
        row = data.setdefault("agents", {}).setdefault(slug, {})
        if on and not row.get("enabled"):
            row["enabled_at"] = time.time()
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
    """The backup's own git directory. One that never got a commit holds nothing worth
    keeping - only objects from a run that failed - so it is started over clean."""
    if os.path.isfile(os.path.join(gdir, "HEAD")):
        rc, _o, _e = _git(["rev-parse", "--verify", "-q", "HEAD"], gdir, work)
        if rc:
            shutil.rmtree(gdir, ignore_errors=True)
    if not os.path.isfile(os.path.join(gdir, "HEAD")):
        os.makedirs(gdir, exist_ok=True)
        rc, _o, err = _git(["init", "-q"], gdir, work)
        if rc:
            raise RuntimeError("git init: %s" % err.strip()[:200])
        _git(["symbolic-ref", "HEAD", "refs/heads/main"], gdir, work)
    os.makedirs(os.path.join(gdir, "info"), exist_ok=True)


# ── what goes, and the list of what stays ────────────────────────────────────

_SECRET_NAMES = tuple(p.replace("**/", "") for p in EXCLUDE
                      if p and not p.startswith("#") and not p.endswith("/"))


def _is_secret(name):
    return any(fnmatch.fnmatch(name.lower(), p.lower()) for p in _SECRET_NAMES)


def _is_env_dir(path):
    """A Python virtualenv or a conda environment: installed, not written."""
    return (os.path.isfile(os.path.join(path, "pyvenv.cfg"))
            or os.path.isdir(os.path.join(path, "conda-meta")))


def _remote_of(repo_dir):
    """The origin of a nested git project, without any credentials in it."""
    cfg = os.path.join(repo_dir, ".git", "config")
    try:
        with io.open(cfg, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return ""
    m = re.search(r'\[remote "origin"\][^\[]*?url\s*=\s*(\S+)', text)
    if not m:
        return ""
    return re.sub(r"^(\w+://)[^/@]*@", r"\1", m.group(1))


def plan(work, max_total=None):
    """Walk the workspace once and decide. Returns

        {"dirs":  [(rel, reason, bytes, files, note)],   # folders left out
         "files": [(rel, reason, bytes)],                # single files left out
         "kept_bytes": n, "kept_files": n}

    rel uses forward slashes. Secrets are left out by info/exclude and never listed here,
    not even by name.
    """
    max_total = MAX_TOTAL if max_total is None else max_total
    dirs_out, files_out = [], []
    kept = {}            # dir rel ("" = root) -> [bytes, files] kept directly in it
    for root, dirs, files in os.walk(work):
        rel_root = os.path.relpath(root, work).replace(os.sep, "/")
        rel_root = "" if rel_root == "." else rel_root
        keep = []
        for d in dirs:
            rel = (rel_root + "/" + d) if rel_root else d
            full = os.path.join(root, d)
            if d.lower() in SKIP_DIRS:
                continue                          # rebuilt anywhere; not worth a line
            if not rel_root and d.lower() in TOP_SKIP:
                b, n = _du(full)
                dirs_out.append((rel, "temporal", b, n, ""))
                continue
            if _is_env_dir(full):
                b, n = _du(full)
                dirs_out.append((rel, "entorno de Python (se reinstala)", b, n, ""))
                continue
            if os.path.exists(os.path.join(full, ".git")):
                b, n = _du(full)
                dirs_out.append((rel, "otro proyecto de git", b, n, _remote_of(full)))
                continue
            if os.path.islink(full):
                continue
            keep.append(d)
        dirs[:] = keep
        for f in files:
            if _is_secret(f) or f.lower().endswith(".log"):
                continue
            p = os.path.join(root, f)
            try:
                size = os.path.getsize(p)
            except OSError:
                continue
            rel = (rel_root + "/" + f) if rel_root else f
            kind = SKIP_EXT.get(os.path.splitext(f)[1].lower())
            if kind:
                files_out.append((rel, kind, size))
            elif size > MAX_FILE:
                files_out.append((rel, "más de %d MB" % (MAX_FILE // 2 ** 20), size))
            else:
                k = kept.setdefault(rel_root, [0, 0])
                k[0] += size
                k[1] += 1

    # Over the budget: leave out the biggest folders, two levels down at most, until it
    # fits. Files at the top and Olivaw's own folder always go.
    def subtree(prefix):
        b = n = 0
        for d, (kb, kn) in kept.items():
            if d == prefix or d.startswith(prefix + "/"):
                b += kb
                n += kn
        return b, n

    total = sum(v[0] for v in kept.values())
    while total > max_total:
        # A top folder with subfolders is never dropped whole - its subfolders are the
        # candidates; a top folder without any is a candidate itself.
        cands = {}
        for d in kept:
            parts = d.split("/") if d else []
            if not parts or parts[0] == ".olivaw":
                continue
            if len(parts) == 1 and any(k.startswith(d + "/") for k in kept):
                continue
            key = "/".join(parts[:2])
            if key not in cands:
                cands[key] = subtree(key)[0]
        if not cands:
            break
        top = max(cands, key=lambda k: cands[k])
        b, n = subtree(top)
        if not b:
            break
        dirs_out.append((top, "demasiado grande para el respaldo", b, n, ""))
        for d in [d for d in kept if d == top or d.startswith(top + "/")]:
            del kept[d]
        total -= b
    return {"dirs": sorted(dirs_out), "files": sorted(files_out),
            "kept_bytes": total, "kept_files": sum(v[1] for v in kept.values())}


def _du(path):
    b = n = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                b += os.path.getsize(os.path.join(root, f))
                n += 1
            except OSError:
                pass
    return b, n


def _human(n):
    for unit, size in (("GB", 2 ** 30), ("MB", 2 ** 20), ("KB", 2 ** 10)):
        if n >= size:
            return "%.1f %s" % (n / size, unit)
    return "%d bytes" % n


def _glob_escape(rel):
    """A literal path as a gitignore pattern."""
    out = re.sub(r"([\\*?\[\]])", r"\\\1", rel)
    if out[:1] in ("#", "!"):
        out = "\\" + out
    if out.endswith(" "):
        out = out[:-1] + "\\ "
    return out


def _write_excludes(gdir, pl):
    lines = list(EXCLUDE)
    lines += ["", "# Olivaw: se reconstruye, no se escribe"]
    lines += ["%s/" % d for d in sorted(SKIP_DIRS)]
    lines += ["/%s/" % d for d in sorted(TOP_SKIP)]
    lines += ["", "# Olivaw: no es contexto (video, audio, modelos, comprimidos)"]
    lines += ["*%s" % e for e in sorted(SKIP_EXT)]
    lines += ["", "# Olivaw: este equipo, esta vez (la lista está en %s)" % INVENTORY]
    lines += ["/%s/" % _glob_escape(d[0]) for d in pl["dirs"]]
    lines += ["/%s" % _glob_escape(f[0]) for f in pl["files"]
              if not SKIP_EXT.get(os.path.splitext(f[0])[1].lower())]
    with io.open(os.path.join(gdir, "info", "exclude"), "w", encoding="utf-8",
                 newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")


INVENTORY_MAX_FILES = 3000


def write_inventory(work, pl, now=None):
    """The list of what exists here and is not in the backup - so an agent restored on a
    new computer knows those files exist, where they were, and how big."""
    when = datetime.fromtimestamp(now or time.time()).strftime("%Y-%m-%d")
    out = ["# Lo que hay en esta carpeta y no está en el respaldo", "",
           "Actualizado el %s. Este respaldo lleva el trabajo del agente - código, textos, "
           "documentos e imágenes pequeñas - para que pueda seguir trabajando en otro equipo. "
           "Lo de abajo existe en la computadora original pero no se subió: videos, audio, "
           "modelos, comprimidos, entornos que se reinstalan, temporales y lo que no cabía. "
           "Si lo necesitas, pídelo a quien tenga esa computadora." % when, "",
           "Respaldado: %d archivos, %s." % (pl["kept_files"], _human(pl["kept_bytes"])), ""]
    if pl["dirs"]:
        out.append("## Carpetas")
        for rel, why, b, n, note in pl["dirs"]:
            line = "- `%s/` — %s, %d archivo%s; %s" % (rel, _human(b), n, "" if n == 1 else "s",
                                                     why)
            if note:
                line += " (%s)" % note
            out.append(line)
        out.append("")
    if pl["files"]:
        out.append("## Archivos")
        for rel, why, b in pl["files"][:INVENTORY_MAX_FILES]:
            out.append("- `%s` — %s, %s" % (rel, _human(b), why))
        rest = pl["files"][INVENTORY_MAX_FILES:]
        if rest:
            out.append("- … y %d archivos más (%s)." % (len(rest), _human(sum(r[2] for r in rest))))
        out.append("")
    path = os.path.join(work, *INVENTORY.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(out) + "\n")
    return path


# ── one backup at a time, across processes ───────────────────────────────────

def _lock_path(install_dir, slug):
    return os.path.join(install_dir, "backups", "%s.lock" % slug)


def _acquire(install_dir, slug):
    """The console's "Respaldar ahora" and the supervisor's night are different processes;
    a file lock keeps them from running one agent's backup at the same time."""
    path = _lock_path(install_dir, slug)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for _ in range(2):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, ("%d %f" % (os.getpid(), time.time())).encode("ascii"))
            os.close(fd)
            return True
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(path) > LOCK_STALE_S:
                    os.remove(path)
                    continue
            except OSError:
                continue
            return False
    return False


def _release(install_dir, slug):
    try:
        os.remove(_lock_path(install_dir, slug))
    except OSError:
        pass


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
    if not _acquire(install_dir, slug):
        with _lock:
            _running.pop(slug, None)
        return {"ok": False, "busy": True, "detail": "Ya se está respaldando."}
    try:
        return _run(install_dir, slug, workspace, agent_name, profile, port, day, log)
    finally:
        _release(install_dir, slug)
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
        pl = plan(workspace)
        _write_excludes(gdir, pl)
        write_inventory(workspace, pl, now)
        skipped = len(pl["files"]) + len(pl["dirs"])
        # Anything already in the backup that is now left out (a folder that outgrew the
        # budget) comes out of the index - GitHub keeps it in the history.
        rc, out, _e = _git(["ls-files", "-ci", "--exclude-standard", "-z"], gdir, workspace)
        gone = [p for p in out.split("\0") if p]
        if gone:
            lst = os.path.join(gdir, "olivaw-gone.txt")
            with io.open(lst, "w", encoding="utf-8", newline="") as fh:
                fh.write("\0".join(gone) + "\0")
            _git(["rm", "-q", "--cached", "--ignore-unmatch", "--pathspec-file-nul",
                  "--pathspec-from-file=" + lst], gdir, workspace)
        # Stage once to count the day's files, then write the page with that count, then
        # stage the page too: the journal reports the same change set it ships with.
        rc, _o, err = _git(["add", "-A"], gdir, workspace, timeout=1800)
        if rc:
            return _fail(install_dir, slug, "git no pudo preparar los archivos: %s"
                         % err.strip()[-240:])
        files = _changes(gdir, workspace)
        files["skipped"] = skipped
        page = journal.write(agent_name or slug, profile, workspace, day, install_dir, port,
                             files)
        rc, _o, err = _git(["add", "-A"], gdir, workspace, timeout=1800)
        if rc:
            return _fail(install_dir, slug, "git no pudo preparar los archivos: %s"
                         % err.strip()[-240:])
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
    if skipped:
        detail += (" Subí %s de contexto; lo que no subí (videos, modelos, temporales…) "
                   "está listado en %s." % (_human(pl["kept_bytes"]), INVENTORY))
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
    """Slugs whose nightly backup has not run since tonight's hour came.

    An agent turned on AFTER that hour waits for the next night - turning it on at noon
    is not a request to start copying the workspace right then; that is what
    "Respaldar ahora" is for. A night the computer slept through runs when it wakes."""
    now = now or time.time()
    data = load(install_dir)
    if not (data.get("account") or {}).get("login"):
        return []
    today = date.fromtimestamp(now)
    scheduled = time.mktime((today.year, today.month, today.day, hour(install_dir), 0, 0,
                             0, 0, -1))
    if now < scheduled:
        return []
    out = []
    for slug, row in (data.get("agents") or {}).items():
        if not row.get("enabled") or not row.get("repo"):
            continue
        try:
            if float(row.get("last_run") or 0) >= scheduled:
                continue
            if float(row.get("enabled_at") or 0) >= scheduled:
                continue
        except (TypeError, ValueError):
            pass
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
