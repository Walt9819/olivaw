# -*- coding: utf-8 -*-
"""Olivaw HQ, your side. Make enrolment codes, see installs and their reports.

  python tools/hq_admin.py code "Clínica Ruiz" [--note "plan pro"] [--days 14]
  python tools/hq_admin.py installs
  python tools/hq_admin.py reports [--install ins_...] [--limit 20]

The admin token comes from OLIVAW_HQ_ADMIN, or is asked for (never echoed). The URL from
OLIVAW_HQ_URL, default the deployed worker.
"""
import argparse
import getpass
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

sys.stdout.reconfigure(encoding="utf-8")
URL = (os.environ.get("OLIVAW_HQ_URL") or "https://olivaw-hq.olivaw.workers.dev").rstrip("/")


INSTALL = os.path.join(os.environ.get("LOCALAPPDATA", ""), "HermesBridge")


def admin_token():
    """Env first; then the token sealed in this computer's keychain when HQ was deployed
    (vault key "hq:admin" in the Olivaw install); else ask, without echo."""
    tok = os.environ.get("OLIVAW_HQ_ADMIN")
    if tok:
        return tok
    try:
        sys.path.insert(0, os.path.join(INSTALL, "src"))
        from wizard import vault  # noqa: PLC0415
        tok = vault._unseal(INSTALL, "hq:admin")
    except Exception:  # noqa: BLE001
        tok = None
    return tok or getpass.getpass("Token de administrador: ")


def call(method, path, body=None):
    tok = admin_token()
    req = urllib.request.Request(URL + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Bearer " + tok,
                                          "Content-Type": "application/json",
                                          "User-Agent": "Olivaw-HQ-admin"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        sys.exit("HQ respondió %s: %s" % (e.code, e.read().decode("utf-8", "replace")[:300]))


def when(t):
    return datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M") if t else "-"


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("code")
    c.add_argument("customer")
    c.add_argument("--note", default="")
    c.add_argument("--days", type=int, default=14)
    sub.add_parser("installs")
    r = sub.add_parser("reports")
    r.add_argument("--install", default="")
    r.add_argument("--limit", type=int, default=20)
    a = ap.parse_args()
    if a.cmd == "code":
        out = call("POST", "/admin/codes", {"customer": a.customer, "note": a.note, "days": a.days})
        print("Código para %s: %s  (vale %d días, un solo uso)"
              % (out["customer"], out["code"], out["expires_in_days"]))
    elif a.cmd == "installs":
        for i in call("GET", "/admin/installs")["installs"]:
            c = i.get("consent") or {}
            on = [k for k in ("reports", "support_read", "support_fix") if c.get(k)]
            print("%s  %-28s v%-8s visto %s  %s%s" % (
                i["id"], i["customer"][:28], i.get("version") or "?", when(i.get("last_seen")),
                ",".join(on) or "todo apagado", "  [DESCONECTADO]" if i.get("revoked_at") else ""))
    else:
        q = "?" + urllib.parse.urlencode({k: v for k, v in (("install", a.install),
                                                             ("limit", a.limit)) if v})
        for rep in call("GET", "/admin/reports" + q)["reports"]:
            print("== %s %s (%s)" % (rep["install_id"], rep["period"], when(rep["received_at"])))
            print(json.dumps(rep["body"], ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
