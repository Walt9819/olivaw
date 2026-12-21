# -*- coding: utf-8 -*-
r"""Olivaw.app on a Mac (src/wizard/mac_app.py), built into a throwaway home.

  * a real bundle: Info.plist naming the executable and the icon, an executable script,
    the .icns from src/assets;
  * the script starts the console in the background (no Terminal window) and survives
    paths with spaces and quotes;
  * an alias on the Desktop; the old `.command` openers removed - only ours;
  * rebuilt only when something changed.

Runs on Windows too: the bundle is just files. (The Desktop alias is a symlink; where
this account may not make one, that single check is skipped.)

Run: python tools/test_mac_app.py
"""

import io
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "src"))

from wizard import mac_app  # noqa: E402

FAILED = []
CHECKS = [0]


def ok(cond, label):
    CHECKS[0] += 1
    if not cond:
        FAILED.append(label)
        print("FAIL " + label)


def can_symlink(d):
    try:
        os.symlink(d, os.path.join(d, "probe"))
        os.remove(os.path.join(d, "probe"))
        return True
    except (OSError, NotImplementedError):
        return False


def main():
    home = tempfile.mkdtemp(prefix="olv-mac-")
    try:
        inst = os.path.join(home, "Library", "Olivaw's install")      # a space and a quote
        os.makedirs(inst)
        io.open(os.path.join(inst, "VERSION"), "w").write("1.0.112\n")
        os.makedirs(os.path.join(home, "Desktop"))
        os.makedirs(os.path.join(home, "Applications"))
        for d in ("Applications", "Desktop"):
            io.open(os.path.join(home, d, "Olivaw.command"), "w").write(
                "#!/bin/bash\ncd x && exec python3 x/src/wizard/wizard_server.py\n")
        io.open(os.path.join(home, "Desktop", "notes.command"), "w").write("echo mine\n")
        links = can_symlink(home)

        done = mac_app.ensure(inst, "/Users/marco/.local/bin/python 3", home=home)
        app = os.path.join(home, "Applications", "Olivaw.app", "Contents")
        info = plistlib.load(open(os.path.join(app, "Info.plist"), "rb"))
        ok(info["CFBundleExecutable"] == "Olivaw" and info["CFBundleIconFile"] == "olivaw",
           "Info.plist names the executable and the icon: %r" % info)
        ok(info["CFBundleShortVersionString"] == "1.0.112", "and carries the version")
        ok(info.get("LSUIElement") is True, "no extra Dock icon for a launcher")
        icns = os.path.join(app, "Resources", "olivaw.icns")
        ok(os.path.isfile(icns) and open(icns, "rb").read(4) == b"icns", "the icon is a real .icns")
        script = io.open(os.path.join(app, "MacOS", "Olivaw"), encoding="utf-8").read()
        ok(script.startswith("#!/bin/bash"), "the executable is a script")
        ok("nohup" in script and script.rstrip().endswith("exit 0"),
           "it starts the console in the background and returns (no Terminal window)")
        ok("'%s'" % inst.replace("'", "'\\''") in script, "paths are quoted for bash")
        if shutil.which("bash"):
            r = subprocess.run(["bash", "-n"], input=script.encode("utf-8"),
                               capture_output=True)
            ok(r.returncode == 0, "bash can parse it: %r" % r.stderr[:200])
        if os.name != "nt":
            ok(os.access(os.path.join(app, "MacOS", "Olivaw"), os.X_OK), "and it is executable")
        if links:
            link = os.path.join(home, "Desktop", "Olivaw.app")
            ok(os.path.islink(link) and os.readlink(link).endswith("Olivaw.app"),
               "an alias on the Desktop")
        else:
            print("   (this account cannot make symlinks - Desktop alias check skipped)")
        ok(not os.path.exists(os.path.join(home, "Applications", "Olivaw.command"))
           and not os.path.exists(os.path.join(home, "Desktop", "Olivaw.command")),
           "the old .command openers are gone")
        ok(os.path.exists(os.path.join(home, "Desktop", "notes.command")),
           "but not someone else's .command")
        ok("app" in done, "it says what it did: %r" % done)
        again = mac_app.ensure(inst, "/Users/marco/.local/bin/python 3", home=home)
        ok(again == [], "a second run changes nothing: %r" % again)
        io.open(os.path.join(inst, "VERSION"), "w").write("1.0.113\n")
        ok("app" in mac_app.ensure(inst, "/Users/marco/.local/bin/python 3", home=home),
           "a new version rebuilds it")
    finally:
        shutil.rmtree(home, ignore_errors=True)
    print("\n%d passed, %d failed" % (CHECKS[0] - len(FAILED), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
