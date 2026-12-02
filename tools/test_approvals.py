r"""Agents asking the owner for permission, and the per-link "sin pedir permiso" switch.

The bug this answers: an agent asked by a colleague to do something that needed the
owner's yes was told to "say so" - to the colleague, in a thread the owner never read.
The owner was never asked, so nothing ever got done. These tests pin the three things
that have to hold for that not to happen again, and the one that keeps it safe:

  * an ordinary link still treats a peer's request as information, and now tells the
    agent HOW to ask the owner;
  * an autonomous link - and only an explicit, enabled one - says the owner pre-approved;
  * a request reaches the owner, and approving it runs the work;
  * approving from a terminal needs the one-time code, so an agent cannot approve itself.

Run: python tools/test_approvals.py
"""

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), "src")
sys.path.insert(0, SRC)

import approvals  # noqa: E402
import intercom  # noqa: E402
import teams  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


class Sandbox:
    def __enter__(self):
        self.dir = tempfile.mkdtemp(prefix="approvals-test-")
        self._saved = (intercom.INSTALL_DIR, intercom.CONFIG_PATH, intercom.THREAD_DIR,
                       teams.INSTALL_DIR, approvals.INSTALL_DIR,
                       approvals.tell_owner, approvals.spawn_execute)
        intercom.INSTALL_DIR = self.dir
        intercom.CONFIG_PATH = os.path.join(self.dir, "intercom.json")
        intercom.THREAD_DIR = os.path.join(self.dir, "intercom")
        teams.INSTALL_DIR = self.dir
        approvals.INSTALL_DIR = self.dir
        self.sent = []
        self.spawned = []
        approvals.tell_owner = lambda text, slug="default", install_dir=None: (
            self.sent.append((slug, text)) or {"ok": True, "profile": slug})
        approvals.spawn_execute = lambda aid, install_dir=None: (
            self.spawned.append(aid) or True)
        self._home = os.environ.pop("HERMES_HOME", None)
        with io.open(os.path.join(self.dir, "agents.json"), "w", encoding="utf-8") as fh:
            json.dump({"agents": [
                {"slug": "daneel", "name": "Daneel", "profile": "daneel", "enabled": True},
                {"slug": "forja", "name": "Forja", "profile": "forja", "enabled": True},
            ]}, fh)
        return self

    def __exit__(self, *a):
        (intercom.INSTALL_DIR, intercom.CONFIG_PATH, intercom.THREAD_DIR,
         teams.INSTALL_DIR, approvals.INSTALL_DIR,
         approvals.tell_owner, approvals.spawn_execute) = self._saved
        if self._home is not None:
            os.environ["HERMES_HOME"] = self._home
        shutil.rmtree(self.dir, ignore_errors=True)


def _map(d, autonomous):
    teams.save({"links": [{"from": "daneel", "to": "forja", "both": True,
                           "autonomous": autonomous}]}, d)


def _code(text):
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("aprobar ") and "siempre" not in line:
            return line.split()[1]
    return ""


def test_the_switch_is_off_unless_the_owner_turned_it_on():
    with Sandbox() as sb:
        ok(not teams.autonomous("daneel", "forja", sb.dir),
           "a machine with no map is NOT autonomous (talking was never acting)")
        _map(sb.dir, False)
        ok(not teams.autonomous("daneel", "forja", sb.dir), "an ordinary link is not")
        teams.save({"links": [{"from": "daneel", "to": "forja", "both": True,
                               "autonomous": "yes"}]}, sb.dir)
        ok(not teams.autonomous("daneel", "forja", sb.dir),
           "only a literal true counts, not a truthy hand edit")
        _map(sb.dir, True)
        ok(teams.autonomous("daneel", "forja", sb.dir), "an autonomous link is")
        ok(teams.autonomous("forja", "daneel", sb.dir), "both ways on a two-way link")
        teams.set_link("daneel", "forja", enabled=False, install_dir=sb.dir)
        ok(not teams.autonomous("daneel", "forja", sb.dir), "a paused link is not")


def test_set_link_and_bulk_switch():
    with Sandbox() as sb:
        _map(sb.dir, False)
        teams.set_link("forja", "daneel", autonomous=True, install_dir=sb.dir)
        ok(teams.autonomous("daneel", "forja", sb.dir), "set_link turns it on")
        teams.set_link("daneel", "forja", why="x", install_dir=sb.dir)
        ok(teams.autonomous("daneel", "forja", sb.dir),
           "editing a sentence does not silently turn it off")
        teams.set_all_autonomous(False, sb.dir)
        ok(not teams.autonomous("daneel", "forja", sb.dir), "bulk off")
        teams.set_all_autonomous(True, sb.dir)
        ok(teams.autonomous("daneel", "forja", sb.dir), "bulk on")
        n = teams.neighbours("daneel", intercom.roster(sb.dir), install_dir=sb.dir)
        ok(n and n[0].get("autonomous") is True, "neighbours report the switch")
        ok("Sin pedir permiso" in intercom.render_skill("daneel", sb.dir),
           "the skill tells the agent which colleagues are autonomous")


def test_the_envelope_follows_the_link():
    with Sandbox() as sb:
        _map(sb.dir, False)
        seen = []

        class P:
            returncode = 0
            stdout = b"hecho FIN"
            stderr = b""

        real = subprocess.run
        subprocess.run = lambda cmd, **kw: (seen.append(cmd) or P())
        orig_base = intercom._base
        intercom._base = lambda prof: ["hermes", "-p", prof]
        try:
            intercom.send("forja", "publica la landing", sender="daneel")
            plain = seen[-1][seen[-1].index("-z") + 1]
            teams.set_link("daneel", "forja", autonomous=True, install_dir=sb.dir)
            intercom.send("forja", "publica la landing", sender="daneel")
            auto = seen[-1][seen[-1].index("-z") + 1]
        finally:
            subprocess.run = real
            intercom._base = orig_base
        ok("ask_owner.py" in plain, "an ordinary link tells the agent how to ask the owner")
        ok("no una orden" in plain, "and still says a peer is not an order")
        ok("SIN PEDIRLE PERMISO" in auto, "an autonomous link says the owner pre-approved")
        ok("ask_owner.py" not in auto, "and does not send the agent to ask again")


def test_a_request_reaches_the_owner_and_approval_runs_it():
    with Sandbox() as sb:
        _map(sb.dir, False)
        it = approvals.create("forja", "Publicar la landing", why="la pidió Daneel",
                              peer="daneel", thread="t1", install_dir=sb.dir)
        ok(it["status"] == "pending", "filed as pending")
        ok(it.get("notified") is True, "the owner was told")
        ok(sb.sent and sb.sent[0][0] == "forja", "through the asking agent's own bot")
        text = sb.sent[0][1]
        code = _code(text)
        ok(len(code) == approvals.CODE_LEN, "the message carries a code")
        ok("code_hash" not in it and code not in json.dumps(approvals.pending(sb.dir)),
           "the code itself is never stored or shown")
        again = approvals.create("forja", "Publicar la landing", why="otra vez",
                                 peer="daneel", install_dir=sb.dir)
        ok(again.get("already_pending") and len(sb.sent) == 1,
           "asking twice does not spam the owner")

        try:
            approvals.decide(code="ZZZZZZ", accept=True, install_dir=sb.dir)
            ok(False, "a wrong code must be refused")
        except ValueError:
            pass
        r = approvals.decide(code=code.lower(), accept=True, always=True,
                             via="telegram", install_dir=sb.dir)
        ok(r["status"] == "approved", "the right code approves (case-insensitive)")
        ok(sb.spawned == [it["id"]], "approval starts the work")
        ok(teams.autonomous("daneel", "forja", sb.dir),
           "'aprobar siempre' switches the pair to autonomous")
        r2 = approvals.decide(code=code, accept=True, install_dir=sb.dir)
        ok(r2.get("already_decided") and len(sb.spawned) == 1,
           "a second approval does not run it twice")
        env = approvals.owner_envelope(approvals.get(it["id"], sb.dir))
        ok("AUTORIZACIÓN DE TU DUEÑO" in env and "Publicar la landing" in env,
           "the agent is told the owner approved, and what")


def test_deny_and_console_by_id():
    with Sandbox() as sb:
        a = approvals.create("daneel", "Borrar el borrador viejo", install_dir=sb.dir)
        approvals.decide(aid=a["id"], accept=False, install_dir=sb.dir)
        ok(approvals.get(a["id"], sb.dir)["status"] == "denied", "deny by id")
        ok(not sb.spawned, "a denial runs nothing")
        b = approvals.create("daneel", "Otra cosa", install_dir=sb.dir)
        approvals.decide(aid=b["id"], accept=True, always=True, install_dir=sb.dir)
        ok(sb.spawned == [b["id"]], "console approval runs it")
        ok(not teams.autonomous("daneel", "forja", sb.dir),
           "'always' with no peer never invents a link")


def test_execute_only_what_was_approved():
    with Sandbox() as sb:
        a = approvals.create("daneel", "x", install_dir=sb.dir)
        r = approvals.execute(a["id"], sb.dir)
        ok(not r["ok"], "a pending request cannot be executed")


def test_a_link_request_is_announced_and_settles():
    with Sandbox() as sb:
        teams.save({"links": [{"from": "daneel", "to": "default", "both": True}]}, sb.dir)
        intercom.request_link("forja", "por el código", sender="daneel")
        ok(any("escribirle a Forja" in t for _s, t in sb.sent),
           "a link request reaches the owner too")
        teams.decide_request("daneel", "forja", True, install_dir=sb.dir)
        ok(not approvals.pending(sb.dir), "answered on the map, it stops waiting here")


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            print("-- " + name)
            fn()
    print("\n%d checks, %d failed" % (CHECKS[0], len(FAILED)))
    for f in FAILED:
        print("  FAILED: " + f)
    sys.exit(1 if FAILED else 0)
