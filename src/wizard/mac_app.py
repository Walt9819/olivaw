# -*- coding: utf-8 -*-
r"""Olivaw on a Mac's Desktop: a real app, with its icon, that opens the console.

The installer used to leave `~/Applications/Olivaw.command`: a shell script with a blank
document icon, nothing on the Desktop, and a Terminal window that popped up and stayed
there every time it was opened. A customer looked on their Desktop, found nothing, and
reasonably concluded Olivaw had not installed.

So this builds `~/Applications/Olivaw.app` - an ordinary app bundle:

    Olivaw.app/Contents/Info.plist        name, icon, "no Dock icon of its own"
    Olivaw.app/Contents/MacOS/Olivaw      a few lines of shell that start the console
    Olivaw.app/Contents/Resources/olivaw.icns   the same mark as the Windows icon

- and puts an alias of it on the Desktop. Opening it starts the console in the
background and returns at once: no Terminal window, and if a console is already open,
the console itself hands the browser its working address (wizard_server / console_one).

The supervisor calls `ensure()` on every start, so a Mac installed before this existed
gets the app on its next update, and one whose app was deleted gets it back. It is
rebuilt only when what it would contain changes. Leftovers of the old `.command` opener
are removed - only ours, recognised by what they run.

Nothing here needs anything the Mac does not already have, and nothing runs as root.
"""

import io
import os
import shutil
import stat
import sys

APP_NAME = "Olivaw.app"
EXE = "Olivaw"
BUNDLE_ID = "com.olivaw.console"
STAMP = "olivaw-stamp"
PATH = "$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

_HERE = os.path.dirname(os.path.abspath(__file__))
ICNS = os.path.join(os.path.dirname(_HERE), "assets", "olivaw.icns")

PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Olivaw</string>
  <key>CFBundleDisplayName</key><string>Olivaw</string>
  <key>CFBundleIdentifier</key><string>%(bundle)s</string>
  <key>CFBundleExecutable</key><string>%(exe)s</string>
  <key>CFBundleIconFile</key><string>olivaw</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>%(version)s</string>
  <key>CFBundleVersion</key><string>%(version)s</string>
  <key>LSMinimumSystemVersion</key><string>10.13</string>
  <key>LSUIElement</key><true/>
</dict></plist>
"""

SCRIPT = """#!/bin/bash
# Olivaw: open the console in the browser. Built by src/wizard/mac_app.py - do not edit.
export PATH="%(path)s"
cd %(install)s || exit 1
nohup %(python)s %(install)s/src/wizard/wizard_server.py >> %(install)s/console.log 2>&1 &
exit 0
"""


def _q(s):
    """Single-quoted for bash, whatever the path holds."""
    return "'" + str(s).replace("'", "'\\''") + "'"


def _version(install_dir):
    try:
        with io.open(os.path.join(install_dir, "VERSION"), encoding="utf-8") as fh:
            return fh.read().strip() or "1.0"
    except OSError:
        return "1.0"


def _write(path, text, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    if mode is not None:
        os.chmod(path, mode)


def _read(path):
    try:
        with io.open(path, encoding="utf-8") as fh:
            return fh.read()
    except OSError:
        return None


def _ours(path):
    """An old opener we wrote: a small script that starts wizard_server.py."""
    text = _read(path)
    return bool(text) and len(text) < 2000 and "wizard_server.py" in text


def build(app, install_dir, python):
    """Write the bundle at `app`. Returns True when something changed."""
    script = SCRIPT % {"path": PATH, "install": _q(install_dir), "python": _q(python)}
    plist = PLIST % {"bundle": BUNDLE_ID, "exe": EXE, "version": _version(install_dir)}
    icon_size = os.path.getsize(ICNS) if os.path.isfile(ICNS) else 0
    stamp = "%s|%s|%s|%d" % (install_dir, python, _version(install_dir), icon_size)
    if _read(os.path.join(app, "Contents", STAMP)) == stamp and \
            os.path.isfile(os.path.join(app, "Contents", "MacOS", EXE)):
        return False
    _write(os.path.join(app, "Contents", "Info.plist"), plist)
    _write(os.path.join(app, "Contents", "MacOS", EXE), script,
           stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)
    if icon_size:
        os.makedirs(os.path.join(app, "Contents", "Resources"), exist_ok=True)
        shutil.copyfile(ICNS, os.path.join(app, "Contents", "Resources", "olivaw.icns"))
    _write(os.path.join(app, "Contents", STAMP), stamp)
    os.utime(app, None)          # Finder re-reads the icon of a bundle that was touched
    return True


def ensure(install_dir, python=None, home=None, log=None):
    """Olivaw.app in ~/Applications, an alias on the Desktop, the old openers gone.

    Returns a list of what it did (empty when everything was already in place)."""
    say = log or (lambda m: None)
    home = home or os.path.expanduser("~")
    python = python or sys.executable
    done = []
    apps = os.path.join(home, "Applications")
    app = os.path.join(apps, APP_NAME)
    os.makedirs(apps, exist_ok=True)
    if build(app, install_dir, python):
        done.append("app")
    desk = os.path.join(home, "Desktop")
    if os.path.isdir(desk):
        link = os.path.join(desk, APP_NAME)
        if os.path.islink(link) and os.readlink(link) != app:
            os.remove(link)
        if not os.path.lexists(link):
            try:
                os.symlink(app, link)
                done.append("desktop")
            except OSError as e:          # the app in ~/Applications still stands
                say("mac app: no Desktop alias (%s)" % e)
    for old in (os.path.join(apps, "Olivaw.command"), os.path.join(desk, "Olivaw.command")):
        if os.path.isfile(old) and _ours(old):
            os.remove(old)
            done.append("removed " + os.path.basename(os.path.dirname(old)) + "/Olivaw.command")
    if done:
        say("mac app: " + ", ".join(done))
    return done


if __name__ == "__main__":
    # The installer: python src/wizard/mac_app.py <install_dir>
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(_HERE))
    print("Olivaw.app: %s" % (", ".join(ensure(target)) or "ya estaba"))
