# -*- coding: utf-8 -*-
"""Olivaw HQ, your side. Make enrolment codes, see installs and their reports.

  python tools/hq_admin.py code "Clínica Ruiz" [--note "plan pro"] [--days 14]
  python tools/hq_admin.py installs
  python tools/hq_admin.py reports [--install ins_...] [--limit 20] [--json]
  python tools/hq_admin.py recommend ins_... "Título" "Texto de la recomendación"
  python tools/hq_admin.py recommendations [--install ins_...]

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


def readable(b):
    t = b.get("totals") or {}
    lines = ["  %s conversaciones, %s mensajes, %s días activos, %s de %s agentes activos" % (
        t.get("sessions"), t.get("messages"), t.get("active_days"), t.get("active_agents"),
        t.get("agents"))]
    ch = b.get("by_channel") or {}
    if ch:
        lines.append("  canales: " + ", ".join("%s %s" % (k, v.get("messages")) for k, v in
                                                sorted(ch.items(), key=lambda kv: -kv[1]["messages"])))
    rt = b.get("routines") or {}
    lines.append("  rutinas: %s corridas, %s fallaron; límites: %s; errores: %s" % (
        rt.get("runs"), rt.get("failed"), b.get("limits") or "ninguno",
        (b.get("trouble") or {}).get("errors")))
    i = b.get("insights") or {}
    if i.get("error") or i.get("pendiente"):
        lines.append("  resumen: (%s)" % (i.get("error") or "pendiente"))
    elif i:
        lines.append("  giro: %s" % i.get("industry"))
        lines.append("  trabajo: " + ", ".join("%s %s%%" % (w["category"], w["share"])
                                              for w in i.get("work") or []))
        if i.get("topics"):
            lines.append("  temas: " + "; ".join(i["topics"]))
        if i.get("skills_used"):
            lines.append("  habilidades usadas: " + ", ".join(
                "%s(%s)" % (u.get("name") or "propia:" + str(u.get("category")), u["uses"])
                for u in i["skills_used"][:12]))
        for c in i.get("skills_created") or []:
            lines.append("  habilidad creada [%s]: %s" % (c["category"], c.get("description")))
        if i.get("friction"):
            lines.append("  fricción: " + ", ".join(i["friction"]))
        for o in i.get("opportunities") or []:
            lines.append("  oportunidad: " + o)
        if i.get("summary"):
            lines.append("  resumen: " + i["summary"])
    return "\n".join(lines)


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
    r.add_argument("--json", action="store_true")
    rc = sub.add_parser("recommend")
    rc.add_argument("install")
    rc.add_argument("title")
    rc.add_argument("body")
    rl = sub.add_parser("recommendations")
    rl.add_argument("--install", default="")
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
    elif a.cmd == "recommend":
        out = call("POST", "/admin/recommendations",
                   {"install": a.install, "title": a.title, "body": a.body})
        print("Enviada (%s). Le llega en su siguiente conexión, como mucho en un día, con "
              "aviso por Telegram." % out["id"])
    elif a.cmd == "recommendations":
        q = "?" + urllib.parse.urlencode({"install": a.install}) if a.install else ""
        for r in call("GET", "/admin/recommendations" + q)["recommendations"]:
            state = r.get("answer") or ("entregada" if r.get("delivered_at") else "pendiente")
            print("%s  %s  %-10s %s" % (r["install_id"], when(r["created_at"]), state, r["title"]))
    else:
        q = "?" + urllib.parse.urlencode({k: v for k, v in (("install", a.install),
                                                             ("limit", a.limit)) if v})
        for rep in call("GET", "/admin/reports" + q)["reports"]:
            print("== %s %s (%s)" % (rep["install_id"], rep["period"], when(rep["received_at"])))
            if a.json:
                print(json.dumps(rep["body"], ensure_ascii=False, indent=1))
                continue
            print(readable(rep["body"]))


if __name__ == "__main__":
    main()
