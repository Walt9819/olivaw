# -*- coding: utf-8 -*-
"""Olivaw HQ, your side. Make enrolment codes, see installs and their reports.

  python tools/hq_admin.py code "Clínica Ruiz" [--note "plan pro"] [--days 14]
  python tools/hq_admin.py installs
  python tools/hq_admin.py reports [--install ins_...] [--limit 20] [--json]
  python tools/hq_admin.py recommend ins_... "Título" "Texto de la recomendación"
  python tools/hq_admin.py recommendations [--install ins_...]
  python tools/hq_admin.py support ins_... estado|diagnostico|registros|ajustes|canal|limites
                                    [--arg agente=heraldo] [--arg lineas=200]
  python tools/hq_admin.py support ins_... grupos --arg agente=heraldo   (grupos de Telegram)
  python tools/hq_admin.py support ins_... grupos_telegram --arg agente=heraldo --arg valor=on|off
  python tools/hq_admin.py support-status ins_...
  python tools/hq_admin.py repairs ins_...          (lo que el cliente aprobó, rechazó o deshizo)
  python tools/hq_admin.py tickets [--status abierto|respondido|necesita_persona|cerrado]
  python tools/hq_admin.py ticket tk_...
  python tools/hq_admin.py reply tk_... "Texto" [--status respondido|necesita_persona|cerrado]
  python tools/hq_admin.py telegram-link ins_...    (enlace de 30 min para conectar su chat con el bot)
  python tools/hq_admin.py telegram-setup           (registra el webhook del bot de soporte)
  python tools/hq_admin.py telegram-status
  python tools/hq_admin.py telegram-contact <chat_id> "Nombre" [--hello TEXTO] [--check]
                                                    (alguien del equipo: el agente le contesta)

  Versiones por etapas (primero el equipo, luego 10 %, 50 %, todos) y vuelta atrás:
  python tools/hq_admin.py release                  (en qué va: versión, etapa, quién tiene qué)
  python tools/hq_admin.py release start 1.0.108 [--stable 1.0.107]   (empieza con el equipo)
  python tools/hq_admin.py release widen 10|50|all
  python tools/hq_admin.py release rollback [--to 1.0.107]            (todos a la última buena)
  python tools/hq_admin.py ring ins_... team|none   (esa computadora recibe primero)

  La flota y el soporte:
  python tools/hq_admin.py fleet [--check]          (cada instalación, sus alertas abiertas)
  python tools/hq_admin.py support-metrics [--days 30]
  python tools/hq_admin.py support-mode direct|drafts   (drafts: el agente te pasa borradores)
  python tools/hq_admin.py support-target 30        (minutos para la primera respuesta)
  python tools/hq_admin.py kb                       (lo que el agente aprendió de consultas buenas)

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


def call(method, path, body=None, soft=False):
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
        raw = e.read().decode("utf-8", "replace")
        if soft:
            try:
                return json.loads(raw)
            except ValueError:
                return {"ok": False, "error": "http_%s" % e.code}
        sys.exit("HQ respondió %s: %s" % (e.code, raw[:300]))


SUPPORT_ERRORS = {
    "no_consent": "el cliente no tiene encendido «Soporte: puede ver».",
    "not_connected": "su Olivaw no está conectado ahora (computadora apagada o sin internet).",
    "timeout": "su Olivaw no respondió a tiempo.",
    "not_allowed": "esa consulta no existe en su Olivaw.",
    "no_such_install": "no existe esa instalación.",
    "bad_route": "nombre de consulta inválido.",
}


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


STAGE_ES = {"team": "solo el equipo", "10": "el 10 % de los clientes",
            "50": "la mitad de los clientes", "all": "todos"}
RELEASE_ERRORS = {"stable_required": "la primera vez di cuál es la versión estable "
                                     "(--stable 1.0.107)",
                  "not_newer": "esa versión no es más nueva que la estable",
                  "bad_version": "la versión se escribe así: 1.0.108",
                  "bad_stage": "la etapa es 10, 50 o all",
                  "no_rollout": "todavía no hay ninguna versión por etapas"}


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
    sp = sub.add_parser("support")
    sp.add_argument("install")
    sp.add_argument("route")
    sp.add_argument("--arg", action="append", default=[])
    rr = sub.add_parser("repairs")
    rr.add_argument("install")
    ss = sub.add_parser("support-status")
    ss.add_argument("install")
    tl = sub.add_parser("tickets")
    tl.add_argument("--status", default="")
    tk = sub.add_parser("ticket")
    tk.add_argument("ticket")
    tg = sub.add_parser("telegram-link")
    tg.add_argument("install")
    sub.add_parser("telegram-setup")
    sub.add_parser("telegram-status")
    tc = sub.add_parser("telegram-contact")
    tc.add_argument("chat_id")
    tc.add_argument("name", nargs="?", default="")
    tc.add_argument("--hello", default="")
    tc.add_argument("--check", action="store_true")
    rl2 = sub.add_parser("release")
    rl2.add_argument("action", nargs="?", default="", choices=["", "start", "widen", "rollback"])
    rl2.add_argument("value", nargs="?", default="")
    rl2.add_argument("--stable", default="")
    rl2.add_argument("--to", default="")
    rg = sub.add_parser("ring")
    rg.add_argument("install")
    rg.add_argument("ring", choices=["team", "none"])
    fl = sub.add_parser("fleet")
    fl.add_argument("--check", action="store_true")
    sm = sub.add_parser("support-metrics")
    sm.add_argument("--days", type=int, default=30)
    smo = sub.add_parser("support-mode")
    smo.add_argument("mode", nargs="?", default="", choices=["", "direct", "drafts"])
    st = sub.add_parser("support-target")
    st.add_argument("minutes", type=int)
    sub.add_parser("kb")
    rp = sub.add_parser("reply")
    rp.add_argument("ticket")
    rp.add_argument("text")
    rp.add_argument("--status", default="respondido")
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
    elif a.cmd == "support":
        args = dict(x.split("=", 1) for x in a.arg if "=" in x)
        out = call("POST", "/admin/support/call", {"install": a.install, "route": a.route,
                                                    "args": args}, soft=True)
        if not out.get("ok"):
            print("No se pudo: %s" % (SUPPORT_ERRORS.get(out.get("error"), out.get("error"))))
            sys.exit(1)
        print(json.dumps(out.get("data"), ensure_ascii=False, indent=1))
    elif a.cmd == "repairs":
        out = call("GET", "/admin/support/approvals?install=" + urllib.parse.quote(a.install))
        for e in out.get("events") or []:
            print("%s  %-18s %-10s %s  %s" % (when(e["at"]), e["route"], e["decision"],
                                             "ok" if e["ok"] else "falló", e.get("detail") or ""))
    elif a.cmd == "support-status":
        out = call("GET", "/admin/support/status?install=" + urllib.parse.quote(a.install))
        print("Línea: %s" % ("conectada desde %s" % when(out.get("since")) if out.get("connected")
                             else "desconectada"))
        for c in out.get("calls") or []:
            print("  %s  %-12s %s %s" % (when(c["at"]), c["route"], "ok" if c["ok"] else "falló",
                                         c.get("error") or ""))
    elif a.cmd in ("tickets", "ticket"):
        q = ("?ticket=" + urllib.parse.quote(a.ticket)) if a.cmd == "ticket" else \
            ("?status=" + urllib.parse.quote(a.status)) if a.status else ""
        for t in call("GET", "/admin/tickets" + q)["tickets"]:
            print("== %s  %s  [%s]  %s  (%s)" % (t["id"], t["customer"], t["status"], t["subject"],
                                                t["install_id"]))
            if a.cmd == "ticket" or a.status:
                for m in t.get("messages") or []:
                    print("   %s %s: %s" % (when(m["at"]), "Cliente" if m["who"] == "cliente"
                                            else "HQ", m["text"].replace("\n", "\n      ")))
    elif a.cmd == "telegram-link":
        r = call("POST", "/admin/telegram/link", {"install": a.install})
        print(r["link"])
        print("Vale %s minutos y una sola vez." % r.get("expires_in_minutes"))
    elif a.cmd == "telegram-setup":
        print(json.dumps(call("POST", "/admin/telegram/setup", {}), indent=1, ensure_ascii=False))
    elif a.cmd == "telegram-status":
        print(json.dumps(call("GET", "/admin/telegram/status"), indent=1, ensure_ascii=False))
    elif a.cmd == "telegram-contact":
        r = call("POST", "/admin/telegram/contact", {"chat_id": a.chat_id, "name": a.name,
                                                      "hello": a.hello, "check": a.check})
        c = r.get("chat") or {}
        print("Chat: %s %s%s" % (c.get("first_name", ""), c.get("last_name", ""),
                                 (" (@%s)" % c["username"]) if c.get("username") else ""))
        if not a.check:
            print("Guardado como equipo: %s%s" % (r["install"],
                                                  ". Saludo enviado." if r.get("hello_sent") else ""))
    elif a.cmd == "reply":
        out = call("POST", "/admin/tickets/reply", {"ticket": a.ticket, "text": a.text,
                                                     "status": a.status})
        print("Respondido (%s). %s" % (out["status"], "Le llegó al instante." if out.get("pushed")
                                       else "Le llega con su siguiente conexión."))
    elif a.cmd == "release":
        if not a.action:
            out = call("GET", "/admin/release")
            ro = out.get("rollout")
            if not ro:
                print("Sin versiones por etapas todavía: todos reciben la última de GitHub.")
            else:
                print("Versión %s · etapa %s · estable %s · desde %s" % (
                    ro["version"], STAGE_ES.get(ro["stage"], ro["stage"]), ro["stable"],
                    when(ro["updated_at"])))
            print("Quién tiene qué (clientes vistos en 14 días):")
            for v in out.get("versions") or []:
                print("  v%-10s %d" % (v["version"] or "?", v["n"]))
            print("Equipo (reciben primero): %s" % (", ".join(
                "%s (v%s)" % (t["customer"], t.get("version") or "?")
                for t in out.get("team") or []) or "nadie"))
        else:
            body = {"action": a.action}
            if a.action == "start":
                body.update(version=a.value, stable=a.stable)
            elif a.action == "widen":
                body["stage"] = a.value
            elif a.action == "rollback":
                to = a.to or ""
                if to and tuple(int(x) for x in to.split(".")) < (1, 0, 107):
                    sys.exit("No: las versiones anteriores a la 1.0.107 no preguntan a HQ y "
                             "volverían a subir solas.")
                if to:
                    body["to"] = to
            out = call("POST", "/admin/release", body, soft=True)
            if not out.get("ok"):
                sys.exit("No se pudo: %s" % RELEASE_ERRORS.get(out.get("error"), out.get("error")))
            print("Listo: v%s para %s (estable: %s). Las computadoras lo toman en su próxima "
                  "revisión (menos de una hora, sin interrumpir a nadie)."
                  % (out["version"], STAGE_ES.get(out["stage"], out["stage"]), out["stable"]))
    elif a.cmd == "ring":
        out = call("POST", "/admin/installs/ring",
                   {"install": a.install, "ring": "team" if a.ring == "team" else ""})
        print("Listo: %s %s." % (a.install, "recibe primero" if out["ring"] == "team"
                                 else "recibe con los demás"))
    elif a.cmd == "fleet":
        if a.check:
            r = call("POST", "/admin/fleet/check", {})
            print("Revisadas %d. Nuevas: %d. Resueltas: %d." % (r["checked"], len(r["new"]),
                                                               len(r["cleared"])))
        out = call("GET", "/admin/fleet")
        for i in out["installs"]:
            mark = "🔴" if i["alerts"] else "🟢"
            print("%s %-26s %-7s v%-8s visto %s  informe %s%s" % (
                mark, (i["customer"] or "")[:26], i.get("kind") or "", i.get("version") or "?",
                when(i.get("last_seen")), i.get("last_report") or "—",
                "  [primero]" if i.get("ring") == "team" else ""))
            for al in i["alerts"]:
                print("     · %s desde %s" % (al.get("detail") or al["kind"], when(al["opened_at"])))
    elif a.cmd == "support-metrics":
        m = call("GET", "/admin/support/metrics?days=%d" % a.days)
        print("Últimos %d días: %d consultas, %d respondidas." % (m["days"], m["tickets"],
                                                                   m["answered"]))
        if m.get("median_first_answer_min") is not None:
            print("Primera respuesta: mediana %s min; %s %% dentro de la meta de %d min." % (
                m["median_first_answer_min"], m["within_target"], m["target_minutes"]))
        if m.get("rated"):
            print("¿Te ayudó?: %d respuestas, %s %% sí." % (m["rated"], m["helped_pct"]))
        print("Base de conocimiento: %d respuestas." % m["kb"])
    elif a.cmd in ("support-mode", "support-target"):
        body = ({"key": "support_mode", "value": a.mode} if a.cmd == "support-mode"
                else {"key": "target_minutes", "value": str(a.minutes)})
        out = call("POST" if (a.cmd == "support-target" or a.mode) else "GET", "/admin/settings",
                   body if (a.cmd == "support-target" or a.mode) else None)
        print("Modo: %s (%s). Meta de primera respuesta: %d min." % (
            out["support_mode"], "el agente te pasa borradores y tú los apruebas con «ok»"
            if out["support_mode"] == "drafts" else "el agente contesta directo",
            out["target_minutes"]))
    elif a.cmd == "kb":
        for k in call("GET", "/admin/kb")["kb"]:
            print("== %s  (usada %d veces)  %s\n   %s\n" % (k["id"], k["uses"], k["question"],
                                                       k["answer"].replace("\n", "\n   ")))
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
