# -*- coding: utf-8 -*-
r"""Olivaw Local: delete everything it made from the owner's data.

Datasets, adapters (the trained models), shadow logs and exam results. With --all, also
the downloaded base models and the training environment. Hermes' databases are never
touched - they were only ever read.

    python -m olivaw_local.forget            (shows what would go)
    python -m olivaw_local.forget --yes      (deletes data, adapters, logs)
    python -m olivaw_local.forget --yes --all
"""

import os
import shutil
import sys

HOME = os.path.join(os.path.expanduser("~"), "Documents", "Olivaw Local")
PERSONAL = ("data", "adapters", "shadow")      # made from the owner's words
TOOLS = ("models", "venv")                     # public downloads


def _size(p):
    total = 0
    for root, _d, files in os.walk(p):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def plan(everything=False):
    names = PERSONAL + (TOOLS if everything else ())
    out = [(n, os.path.join(HOME, n)) for n in names if os.path.exists(os.path.join(HOME, n))]
    logs = [os.path.join(HOME, f) for f in os.listdir(HOME) if f.endswith(".log")] \
        if os.path.isdir(HOME) else []
    return out, logs


def main():
    everything = "--all" in sys.argv
    folders, logs = plan(everything)
    for name, p in folders:
        print("%-9s %6.1f MB  %s" % (name, _size(p) / 2 ** 20, p))
    for p in logs:
        print("log                %s" % p)
    if "--yes" not in sys.argv:
        print("\nNada borrado. Repite con --yes para borrarlo%s." %
              ("" if everything else " (y --all para incluir modelos base y entorno)"))
        return
    for _n, p in folders:
        shutil.rmtree(p, ignore_errors=True)
    for p in logs:
        try:
            os.remove(p)
        except OSError:
            pass
    print("Borrado.")


if __name__ == "__main__":
    main()
