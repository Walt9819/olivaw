# -*- coding: utf-8 -*-
r"""Each agent's workspace and nightly journal go to a PRIVATE GitHub repository - and only
what should go, only there, without ever touching the workspace's own git.

The first feature that sends an agent's files to a third party, so these tests are mostly
about what must NOT happen:

  * nothing secret leaves: .env files, keys, databases (where conversations live), logs,
    browser profiles - checked by cloning what was actually pushed;
  * nothing goes to a public repository, checked before every push;
  * the workspace's own git project is left exactly as it was - its remote, its HEAD, its
    config - because the backup keeps its own git directory;
  * the token never appears in a command line or an error message, and git is never
    allowed to open a login window;
  * a repository changed on GitHub is never overwritten: today's backup goes to a branch.

Real git throughout, pushing to a local bare repository in place of GitHub. GitHub's own
API is a fake - the answers it gives are the shapes GitHub documents.

Run: python tools/test_github_backup.py
"""

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

from wizard import github_backup as G  # noqa: E402
from wizard import journal as J  # noqa: E402

PASSED, FAILED = [], []
TMP = tempfile.mkdtemp(prefix="olivaw-ghb-")
TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"


def check(name, cond, extra=""):
    (PASSED if cond else FAILED).append(name)
    print(("  ok   " if cond else "  FAIL ") + name +
          (("\n       " + str(extra).encode("ascii", "replace").decode()[:400])
           if (extra and not cond) else ""))


def section(t):
    print("\n=== %s ===" % t)


def git(*args, cwd=None):
    p = subprocess.run(["git", "-c", "safe.directory=*"] + list(args), cwd=cwd,
                       capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()


class FakeVault(object):
    def __init__(self):
        self.store = {}

    def _seal(self, inst, key, value, extra=b""):
        self.store[key] = value

    def _unseal(self, inst, key, extra=b""):
        return self.store.get(key)

    def _unseal_forget(self, inst, key):
        self.store.pop(key, None)


class FakeGitHub(object):
    """GitHub's API answers, as documented. Records every request."""

    def __init__(self):
        self.calls = []
        self.repos = {}            # full name -> private?
        self.scopes = "repo, workflow"
        self.device_answers = []

    def __call__(self, method, url, tok=None, body=None, form=False, timeout=30):
        self.calls.append((method, url, bool(tok), body))
        if url.endswith("/user"):
            if tok != TOKEN:
                return 401, {"message": "Bad credentials"}, {}
            return 200, {"login": "walt", "name": "Walt"}, ({"X-OAuth-Scopes": self.scopes}
                                                            if self.scopes is not None else {})
        if url.endswith("/login/device/code"):
            return 200, {"device_code": "dev-123", "user_code": "ABCD-1234",
                         "verification_uri": "https://github.com/login/device",
                         "interval": 5, "expires_in": 900}, {}
        if url.endswith("/login/oauth/access_token"):
            return 200, self.device_answers.pop(0), {}
        if "/repos/" in url:
            full = url.split("/repos/", 1)[1]
            if full not in self.repos:
                return 404, {"message": "Not Found"}, {}
            return 200, {"full_name": full, "private": self.repos[full]}, {}
        if url.endswith("/user/repos") and method == "POST":
            full = "walt/" + body["name"]
            self.repos[full] = bool(body.get("private"))
            return 201, {"full_name": full, "private": self.repos[full]}, {}
        return 404, {"message": "?"}, {}


def setup():
    inst = os.path.join(TMP, "install")
    os.makedirs(inst)
    G._vault = lambda v=FakeVault(): v
    gh = FakeGitHub()
    G._http = gh
    return inst, gh


# ── logging in ────────────────────────────────────────────────────────────────

def test_login(inst, gh):
    section("logging in: the GitHub app's short code, or a pasted token")
    os.environ.pop("OLIVAW_GITHUB_CLIENT_ID", None)
    check("a fresh install has Olivaw's own app, so the login button is there",
          G.client_id(inst) == "Ov23liLQf80mnxIqy57I" and G.status(inst)["app"])
    shipped, G.DEFAULT_CLIENT_ID = G.DEFAULT_CLIENT_ID, ""
    r = G.device_start(inst)
    G.DEFAULT_CLIENT_ID = shipped
    check("without an app configured it says so and points to the token",
          not r["ok"] and r.get("no_app"), r)
    os.environ["OLIVAW_GITHUB_CLIENT_ID"] = "Iv1.olivaw"
    r = G.device_start(inst)
    check("with one, the owner gets a short code to type on github.com",
          r["ok"] and r["user_code"] == "ABCD-1234" and "github.com/login/device"
          in r["verification_uri"], r)
    asked = [c for c in gh.calls if c[1].endswith("/device/code")][-1]
    check("asking only for the 'repo' permission", asked[3]["scope"] == "repo", asked)
    flow = r["flow"]
    G._flows[flow]["next"] = 0
    gh.device_answers.append({"error": "authorization_pending"})
    check("while she has not typed it, it waits", G.device_poll(inst, flow)["state"] == "pending")
    G._flows[flow]["next"] = 0
    gh.device_answers.append({"error": "slow_down"})
    G.device_poll(inst, flow)
    check("and slows down when GitHub asks", G._flows[flow]["interval"] == 10,
          G._flows[flow])
    check("never asking faster than it was told", G.device_poll(inst, flow)["state"] == "pending")
    G._flows[flow]["next"] = 0
    gh.device_answers.append({"access_token": TOKEN, "token_type": "bearer", "scope": "repo"})
    r = G.device_poll(inst, flow)
    check("once she accepts, Olivaw is linked as her account", r["ok"] and r["login"] == "walt", r)
    check("the token is sealed in the keystore, not written to a file",
          G._vault().store.get(G.TOKEN_KEY) == TOKEN and TOKEN not in
          io.open(os.path.join(inst, G.CONFIG), encoding="utf-8").read())
    check("and the config remembers HOW it was linked", G.load(inst)["account"]["via"] == "app")

    section("the pasted token, checked before it is kept")
    check("not a token: refused", not G.set_token(inst, "hola que tal")["ok"])
    gh.scopes = "read:user"
    r = G.set_token(inst, TOKEN)
    check("a classic token without 'repo' is refused, saying why",
          not r["ok"] and "repo" in r["detail"], r)
    gh.scopes = None             # fine-grained tokens report no scopes header
    check("a fine-grained token is accepted", G.set_token(inst, TOKEN)["ok"])
    gh.scopes = "repo"
    check("a classic one with 'repo' too", G.set_token(inst, TOKEN)["ok"])
    check("a wrong token: GitHub says no, and it is not kept",
          not G.set_token(inst, "ghp_" + "Z" * 36)["ok"])


# ── repositories ──────────────────────────────────────────────────────────────

def test_repos(inst, gh):
    section("repositories: private, or nothing")
    r = G.ensure_repo(inst, "heraldo", agent_name="Heraldo")
    check("one is created per agent, named after it", r["ok"] and r["repo"] == "walt/olivaw-heraldo", r)
    made = [c for c in gh.calls if c[1].endswith("/user/repos")][-1][3]
    check("created PRIVATE", made["private"] is True, made)
    check("and empty - no README to collide with the first push", made["auto_init"] is False)
    gh.repos["walt/publico"] = False
    r = G.ensure_repo(inst, "daneel", name="publico")
    check("an existing PUBLIC repository is refused", not r["ok"] and r.get("public"), r)
    gh.repos["walt/mio"] = True
    r = G.ensure_repo(inst, "daneel", name="mio")
    check("an existing private one is adopted", r["ok"] and not r["created"], r)
    check("a name GitHub would reject is refused here", not G.ensure_repo(inst, "x", name="a b/c")["ok"])


# ── the backup itself, with real git ──────────────────────────────────────────

def make_workspace():
    ws = os.path.join(TMP, "workspace")
    os.makedirs(os.path.join(ws, "reportes"))
    os.makedirs(os.path.join(ws, "node_modules", "x"))
    os.makedirs(os.path.join(ws, "logs"))
    files = {
        "reportes/ventas diciembre.md": "# Ventas\nnúmeros\n",
        "notas.txt": "pendientes\n",
        ".env": "TELEGRAM_BOT_TOKEN=secreto\n",
        "config/.env.local": "KEY=1\n",
        "secrets.json": '{"a": 1}\n',
        "credentials.json": '{"b": 2}\n',
        "id_rsa": "-----BEGIN-----\n",
        "llave.pem": "pem\n",
        "memoria.db": "sqlite\n",
        "agent.log": "log\n",
        "logs/hoy.txt": "log dir\n",
        "node_modules/x/index.js": "x\n",
    }
    for rel, text in files.items():
        p = os.path.join(ws, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        io.open(p, "w", encoding="utf-8").write(text)
    for rel, size in (("video.mp4", 1024), ("grande.txt", G.MAX_FILE + 1024),
                      ("modelo.tflite", 10), ("audio/nota.WAV", 10),
                      ("descarga.crdownload", 10), ("img/logo.png", 2048),
                      ("docs/guia.pdf", 4096), ("tmp/basura.txt", 10),
                      ("scratch/qrvenv/pyvenv.cfg", 10), ("scratch/qrvenv/lib/x.py", 10),
                      ("out/proyecto/readme.md", 10)):
        p = os.path.join(ws, *rel.split("/"))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as fh:
            fh.truncate(size)                   # sparse: large on paper, instant to make
    # A nested git project of its own: left out, its remote noted, credentials stripped.
    git("init", "-q", os.path.join(ws, "out", "proyecto"))
    git("remote", "add", "origin", "https://user:pw@example.com/otro.git",
        cwd=os.path.join(ws, "out", "proyecto"))
    # The workspace is ALSO the owner's own git project, with its own remote.
    git("init", "-q", cwd=ws)
    git("remote", "add", "origin", "https://example.com/mi-proyecto.git", cwd=ws)
    git("-c", "user.name=W", "-c", "user.email=w@x", "commit", "-q", "--allow-empty",
        "-m", "proyecto", cwd=ws)
    return ws


def snapshot_own_git(ws):
    return {"remote": git("remote", "-v", cwd=ws)[1], "head": git("rev-parse", "HEAD", cwd=ws)[1],
            "config": io.open(os.path.join(ws, ".git", "config"), encoding="utf-8").read(),
            "log": git("log", "--oneline", cwd=ws)[1]}


def test_backup(inst, gh):
    section("the backup: what goes, what never goes")
    ws = make_workspace()
    before = snapshot_own_git(ws)
    bare = os.path.join(TMP, "remote.git")
    git("init", "-q", "--bare", bare)
    G.REMOTE_FMT = bare.replace("\\", "/") + "%.0s"        # every repo name -> the bare one
    gh.repos["walt/olivaw-heraldo"] = True

    argv = []
    real_run = subprocess.run

    def spy(args, *a, **kw):
        argv.append((list(args), dict(kw.get("env") or {})))
        return real_run(args, *a, **kw)
    G.subprocess.run = spy
    try:
        r = G.run(inst, "heraldo", ws, agent_name="Heraldo", profile="heraldo",
                  day=date(2026, 12, 15))
    finally:
        G.subprocess.run = real_run
    check("the backup succeeds", r["ok"], r)
    clone = os.path.join(TMP, "clone")
    git("clone", "-q", bare, clone)
    got = set()
    for root, dirs, files in os.walk(clone):
        dirs[:] = [d for d in dirs if d != ".git"]
        for f in files:
            got.add(os.path.relpath(os.path.join(root, f), clone).replace(os.sep, "/"))
    check("the agent's work is there", {"reportes/ventas diciembre.md", "notas.txt"} <= got, got)
    for secret in (".env", "config/.env.local", "secrets.json", "credentials.json", "id_rsa",
                   "llave.pem", "memoria.db", "agent.log", "logs/hoy.txt",
                   "node_modules/x/index.js"):
        check("never uploaded: %s" % secret, secret not in got, sorted(got))
    check("a video is not uploaded", "video.mp4" not in got)
    for rel in ("grande.txt", "scratch/qrvenv/lib/x.py", "tmp/basura.txt",
                "out/proyecto/readme.md", "modelo.tflite", "audio/nota.WAV",
                "descarga.crdownload"):
        check("left home: %s" % rel, rel not in got, sorted(got))
    check("small images and documents go", {"img/logo.png", "docs/guia.pdf"} <= got, sorted(got))
    check("and the result points to the inventory", "inventario" in r["detail"], r["detail"])
    inv = io.open(os.path.join(clone, ".olivaw", "inventario.md"), encoding="utf-8").read()
    check("the inventory is in the backup and lists what stayed home",
          all(x in inv for x in ("`video.mp4`", "`grande.txt`", "`scratch/qrvenv/`",
                                 "`tmp/`", "`out/proyecto/`", "`modelo.tflite`")), inv)
    check("a nested project's remote is noted, without credentials",
          "https://example.com/otro.git" in inv and "user:pw" not in inv, inv)
    check("secrets are never listed, not even by name",
          not any(s in inv for s in (".env", "secrets.json", "credentials.json", "id_rsa",
                                     "llave.pem", "memoria.db")), inv)
    check("the day's journal is in the same commit",
          ".olivaw/diario/2026-12-15.md" in got, sorted(got))
    page = io.open(os.path.join(clone, ".olivaw", "diario", "2026-12-15.md"),
                   encoding="utf-8").read()
    check("and it reports the files it shipped with",
          "nuevos" in page and "inventario" in page, page)
    rc, who, _ = git("log", "-1", "--format=%an|%s", cwd=clone)
    check("committed as Olivaw, named by the day", who == "Olivaw|Respaldo del 2026-12-15", who)

    section("the workspace's own git project is left exactly as it was")
    after = snapshot_own_git(ws)
    check("same remote", after["remote"] == before["remote"], (before["remote"], after["remote"]))
    check("same HEAD", after["head"] == before["head"])
    check("same history", after["log"] == before["log"])
    check("same config, byte for byte", after["config"] == before["config"])
    check("no .gitignore written into the workspace", not os.path.exists(os.path.join(ws, ".gitignore")))
    check("the backup's git lives in the install folder",
          os.path.isfile(os.path.join(G.git_dir(inst, "heraldo"), "HEAD")))

    section("the token: never on a command line, never a login window")
    flat = " ".join(" ".join(a) for a, _ in argv)
    check("the token is in no git command line", TOKEN not in flat and
          "basic" not in flat.lower())
    pushes = [env for a, env in argv if "push" in a]
    check("it reaches git through the environment", pushes and
          pushes[0].get("GIT_CONFIG_KEY_0") == "http.https://github.com/.extraheader")
    check("with the credential helper switched off", pushes and
          pushes[0].get("GIT_CONFIG_KEY_1") == "credential.helper" and
          pushes[0].get("GIT_CONFIG_VALUE_1") == "")
    check("and git forbidden to prompt", pushes and pushes[0].get("GIT_TERMINAL_PROMPT") == "0"
          and pushes[0].get("GCM_INTERACTIVE") == "never")
    check("an error message cannot carry it either",
          "«oculto»" in G._scrub("fatal: Authorization: basic eC1hY2Nlc3MtdG9rZW46Z2hwX0Ex"))

    section("a repository changed on GitHub is never overwritten")
    other = os.path.join(TMP, "other")
    git("clone", "-q", bare, other)
    io.open(os.path.join(other, "desde-github.md"), "w").write("editado en github\n")
    git("add", "-A", cwd=other)
    git("-c", "user.name=X", "-c", "user.email=x@x", "commit", "-q", "-m", "edit", cwd=other)
    git("push", "-q", "origin", "HEAD:main", cwd=other)
    remote_main = git("rev-parse", "main", cwd=bare)[1]
    io.open(os.path.join(ws, "notas.txt"), "a").write("más\n")
    r = G.run(inst, "heraldo", ws, agent_name="Heraldo", profile="heraldo", day=date(2026, 12, 16))
    check("the backup still succeeds", r["ok"], r)
    check("on a branch of its own", r["branch"].startswith("olivaw-"), r)
    check("and main on GitHub is untouched", git("rev-parse", "main", cwd=bare)[1] == remote_main)
    check("nothing from GitHub was pulled into the workspace",
          not os.path.exists(os.path.join(ws, "desde-github.md")))
    check("and the owner is told why", "cambió en GitHub" in r["detail"], r["detail"])

    section("before every push it asks again whether the repository is private")
    gh.repos["walt/olivaw-heraldo"] = False
    tip = git("rev-parse", "--all", cwd=bare)[1]
    r = G.run(inst, "heraldo", ws, agent_name="Heraldo", profile="heraldo")
    check("a repository that became PUBLIC gets nothing", not r["ok"] and r.get("public"), r)
    check("not one ref moved", git("rev-parse", "--all", cwd=bare)[1] == tip)
    check("and the failure is remembered for the console",
          "PÚBLICO" in G.load(inst)["agents"]["heraldo"]["last_error"])
    gh.repos["walt/olivaw-heraldo"] = True


def test_schedule(inst):
    section("the night: once a day, from the hour the owner chose")
    G.set_hour(inst, 3)
    data = G.load(inst)
    two_am = time.mktime((2026, 12, 17, 2, 0, 0, 0, 0, -1))
    four_am = time.mktime((2026, 12, 17, 4, 0, 0, 0, 0, -1))
    data["agents"]["heraldo"].update(enabled=True, last_run=None, enabled_at=two_am - 86400)
    data["agents"]["daneel"].update(enabled=False)       # adopted a repo above; off here
    data["agents"]["apagado"] = {"enabled": False, "repo": "walt/x"}
    data["agents"]["nuevo"] = {"enabled": True, "repo": "walt/n", "enabled_at": four_am - 600}
    G.save(inst, data)
    check("nothing before the hour", G.due(inst, now=two_am) == [], G.due(inst, now=two_am))
    check("the enabled agent after it", G.due(inst, now=four_am) == ["heraldo"],
          G.due(inst, now=four_am))
    data = G.load(inst)
    data["agents"]["heraldo"]["last_run"] = four_am - 60
    G.save(inst, data)
    check("and not twice the same day", G.due(inst, now=four_am) == [])
    noon = time.mktime((2026, 12, 17, 12, 0, 0, 0, 0, -1))
    check("an agent turned on after tonight's hour waits for the next night",
          "nuevo" not in G.due(inst, now=noon), G.due(inst, now=noon))
    next_four = time.mktime((2026, 12, 18, 4, 0, 0, 0, 0, -1))
    check("and runs then", "nuevo" in G.due(inst, now=next_four), G.due(inst, now=next_four))
    check("a night the computer slept through runs when it wakes",
          "heraldo" in G.due(inst, now=time.mktime((2026, 12, 18, 10, 0, 0, 0, 0, -1))))
    G.set_enabled(inst, "apagado", True)
    check("turning an agent on records when",
          abs(G.load(inst)["agents"]["apagado"]["enabled_at"] - time.time()) < 5)
    data = G.load(inst)
    data["agents"].pop("nuevo")
    data["agents"]["apagado"]["enabled"] = False
    G.save(inst, data)
    check("an hour outside 0-23 is refused", not G.set_hour(inst, 27)["ok"])


def test_budget_and_lock(inst, gh):
    section("over the budget: the biggest folders stay home, listed")
    ws = os.path.join(TMP, "ws-budget")
    for rel, size in (("a.md", 100), ("big/one/x.txt", 6000), ("big/two/y.txt", 3000),
                      ("big/notes.md", 4000), ("small/z.txt", 500),
                      (".olivaw/diario/d.md", 50)):
        p = os.path.join(ws, *rel.split("/"))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        io.open(p, "w").write("x" * size)
    pl = G.plan(ws, max_total=9000)
    out = [d[0] for d in pl["dirs"]]
    check("the biggest subfolder goes first - not its whole top folder", out == ["big/one"], out)
    check("and then it fits", pl["kept_bytes"] <= 9000, pl["kept_bytes"])
    pl = G.plan(ws, max_total=600)
    out = [d[0] for d in pl["dirs"]]
    check("top files and Olivaw's own folder always go",
          "a.md" not in out and not any(d.startswith(".olivaw") for d in out), out)

    section("one backup of an agent at a time, across processes")
    gh.repos["walt/olivaw-heraldo"] = True
    check("the lock is taken", G._acquire(inst, "heraldo"))
    r = G.run(inst, "heraldo", ws, agent_name="Heraldo", profile="heraldo")
    check("a second run is turned away while it is held", r.get("busy") and not r["ok"], r)
    G._release(inst, "heraldo")
    lp = G._lock_path(inst, "heraldo")
    io.open(lp, "w").write("1 0")
    old = time.time() - G.LOCK_STALE_S - 60
    os.utime(lp, (old, old))
    check("a lock left by a dead process is taken over", G._acquire(inst, "heraldo"))
    G._release(inst, "heraldo")

    section("a git dir with no commit is started over, not reused")
    gdir = G.git_dir(inst, "vacio")
    G._init(gdir, ws)
    junk = os.path.join(gdir, "objects", "ab", "basura")
    os.makedirs(os.path.dirname(junk), exist_ok=True)
    io.open(junk, "w").write("x")
    G._init(gdir, ws)
    check("leftover objects from a failed run are gone", not os.path.exists(junk))

    section("a failed git add is reported, not pushed past")
    real = G._git

    def fake(args, *a, **kw):
        if args[:1] == ["add"]:
            return 128, "", "fatal: Unable to create 'index.lock': File exists."
        return real(args, *a, **kw)
    G._git = fake
    try:
        r = G.run(inst, "heraldo", ws, agent_name="Heraldo", profile="heraldo")
    finally:
        G._git = real
    check("the owner sees git's own reason", not r["ok"] and "index.lock" in r["detail"], r)
    check("and the lock is released after a failure",
          not os.path.exists(G._lock_path(inst, "heraldo")))


def test_journal_privacy():
    section("the journal never opens the messages")
    src = io.open(os.path.join(ROOT, "src", "wizard", "journal.py"), encoding="utf-8").read()
    code = "\n".join(l for l in src.splitlines() if not l.strip().startswith(("#", '"', "'")))
    check("no query touches the messages table", "from messages" not in code.lower()
          and "messages_fts" not in code.lower())
    check("display names (who it talked to) are never selected", "display_name" not in code)
    check("a token-shaped string in a title is hidden",
          "1234567890:" not in J._clean("deploy con 1234567890:AAH" + "x" * 32))


def test_wiring():
    section("wired where it has to be, and nowhere else")
    lsrc = io.open(os.path.join(ROOT, "src", "launcher.py"), encoding="utf-8").read()
    loop = lsrc.split("def main(", 1)[1]
    check("the supervisor checks for a due backup every loop", "_maybe_backup()" in loop)
    check("on its own thread, so a long push never stalls the keep-alive",
          'name="olivaw-backup"' in lsrc)
    ssrc = io.open(os.path.join(ROOT, "src", "wizard", "wizard_server.py"),
                   encoding="utf-8").read()
    for r in ("backup/status", "backup/login/start", "backup/login/poll", "backup/token",
              "backup/enable", "backup/run", "backup/unlink", "backup/hour"):
        check("console route %s" % r, 'route == "%s"' % r in ssrc)
    from wizard import pairing
    check("and none of it reachable from a phone",
          not pairing.allowed("backup/token", ["all"]) and
          not pairing.allowed("backup/status", ["all"]))
    check("every agent starts OFF: nothing is due without the owner turning it on",
          G.due(os.path.join(TMP, "empty-install")) == [])
    check("a nightly run at 3 a.m. writes the day that just ended",
          G.journal_day(time.mktime((2026, 12, 17, 3, 5, 0, 0, 0, -1)), 3) == date(2026, 12, 16))
    check("an evening run writes today",
          G.journal_day(time.mktime((2026, 12, 17, 22, 5, 0, 0, 0, -1)), 22) == date(2026, 12, 17))


def main():
    try:
        inst, gh = setup()
        os.makedirs(os.path.join(TMP, "empty-install"), exist_ok=True)
        test_login(inst, gh)
        test_repos(inst, gh)
        test_backup(inst, gh)
        test_schedule(inst)
        test_budget_and_lock(inst, gh)
        test_journal_privacy()
        test_wiring()
    finally:
        os.environ.pop("OLIVAW_GITHUB_CLIENT_ID", None)
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%d passed, %d failed" % (len(PASSED), len(FAILED)))
    for f in FAILED:
        print("  - " + f)
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
