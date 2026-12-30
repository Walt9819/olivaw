# -*- coding: utf-8 -*-
"""Olivaw HQ support, from this side: the line HQ reaches this computer through, what it may
read over it, and the customer's own questions.

**The line.** While "Soporte: puede ver" is on, the supervisor keeps one WebSocket open from
here to HQ (``/v1/support/connect``) - outbound, like the phone relay, so nothing on this
machine listens for anyone. It is signed like every other call to HQ, and it is closed the
moment the switch goes off.

**What comes down it** is a request: a route and its arguments, signed by HQ with THIS
install's secret. Before anything runs, this file checks the signature, the age (two
minutes), that it has not seen that request before, that the switch is still on - here,
not just at HQ - and that the route is in its own list. A route that is not in ``READ``
does not exist, whatever HQ asks for. Phase 4 adds a second list, of repairs, with the
customer's pre-approvals.

**What the read routes return** is what a support person needs and nothing that belongs
to the customer's work: versions, which agents exist and whether they answer, channel
health, settings with every secret redacted, and logs filtered by STRUCTURE - Olivaw's own
supervisor log, the bridge's request metadata, the gateway's warnings and errors through
the same whitelist the console uses. Never a conversation, never a file from a workspace,
never the vault.

**Every request is written down here** (``hq_support_log.jsonl``) and shown in the console:
what HQ asked for, when, and whether it was answered.

**Tickets.** The customer can ask HQ for help from the console; the answer comes back
over the line (or with the next daily hello) and is announced on Telegram.
"""

import hashlib
import hmac
import io
import json
import os
import threading
import time

from . import hq

LOG = "hq_support_log.jsonl"
STATE = "hq_support_state.json"
SKEW_S = 120
MAX_REPLY = 200 * 1024
ROUTE_TIMEOUT_S = 50

_seen = []                     # recent request ids: a replayed request is refused
_lock = threading.RLock()
_stop = threading.Event()
_thread = {"t": None, "ws": None}


# ── what support may read ─────────────────────────────────────────────────────

def _redact(obj):
    from . import rescue  # noqa: PLC0415
    return json.loads(rescue.redact(json.dumps(obj, ensure_ascii=False, default=str)))


def _agents(install_dir):
    from . import agents_registry  # noqa: PLC0415
    out = [{"slug": "default", "profile": "default", "port": agents_registry.BASE_PORT,
            "principal": True}]
    for a in agents_registry.list_agents(install_dir):
        out.append({k: a.get(k) for k in ("slug", "name", "profile", "port", "engine",
                                          "enabled", "gateway_enabled", "bot_username")})
    return out


def _json_file(install_dir, name):
    try:
        with io.open(os.path.join(install_dir, name), encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def route_estado(install_dir, args):
    from . import rescue  # noqa: PLC0415
    ctx = rescue.collect_context(install_dir, fast=True)
    return {"version": ctx.get("version"), "platform": ctx.get("platform"),
            "engine": ctx.get("engine"), "bridges": ctx.get("bridges"),
            "bridge_down": ctx.get("bridge_down"), "agents": _agents(install_dir),
            "update": _json_file(install_dir, "update.state.json"),
            "hq": {k: v for k, v in hq.status(install_dir).items()
                   if k in ("consent", "last_hello", "last_report_period", "last_error")}}


def route_diagnostico(install_dir, args):
    """What Olivaw SOS gives its own model: the full snapshot, already redacted there."""
    from . import rescue  # noqa: PLC0415
    ctx = rescue.collect_context(install_dir, fast=False)
    ctx.pop("python", None)
    return ctx


def _tail_lines(path, n):
    try:
        size = os.path.getsize(path)
        with io.open(path, encoding="utf-8", errors="replace") as fh:
            if size > 400_000:
                fh.seek(size - 400_000)
                fh.readline()
            return [l.rstrip()[:400] for l in fh.readlines()[-n:]]
    except OSError:
        return []


def route_registros(install_dir, args):
    from . import telegram_health  # noqa: PLC0415
    n = max(10, min(int(args.get("lineas") or 120), 400))
    profile = str(args.get("agente") or "default")
    src = os.path.join(install_dir, "src")
    return {"supervisor": _tail_lines(os.path.join(install_dir, "launcher.log"), n),
            "puente": _tail_lines(os.path.join(src, "bridge.log"), n),
            "gateway": telegram_health.log_digest(None if profile == "default" else profile,
                                                  limit=n)}


def route_ajustes(install_dir, args):
    from . import github_backup, olivaw_plugin  # noqa: PLC0415
    agents = _agents(install_dir)
    per_agent = {}
    for a in agents:
        prof = a.get("profile") or a.get("slug")
        try:
            per_agent[a["slug"]] = {
                "agrupar_mensajes_s": olivaw_plugin.group_seconds(prof),
                "retomar_tras_limite": olivaw_plugin.auto_continue(prof),
                "continuaciones_pendientes": len(olivaw_plugin.pending(prof) or []),
                "grupos_telegram": _groups_summary(prof)}
        except Exception as e:  # noqa: BLE001
            per_agent[a["slug"]] = {"error": str(e)[:120]}
    cfg = _json_file(install_dir, "updater.config.json") or {}
    bk = github_backup.status(install_dir)
    return {"agentes": agents, "por_agente": per_agent,
            "actualizaciones": {k: cfg.get(k) for k in ("auto_update", "rest_window",
                                                         "check_minutes") if k in cfg},
            "respaldo": {"conectado": bk.get("linked"), "hora": bk.get("hour"),
                         "agentes": {k: {x: v.get(x) for x in ("enabled", "repo", "last_ok",
                                                               "last_error")}
                                     for k, v in (bk.get("agents") or {}).items()}},
            "hq": hq.consent(install_dir)}


def _groups_summary(prof, ask_telegram=False):
    """Telegram groups for one agent, as COUNTS: a group's name and its people's names are
    the customer's, so support sees how many and in what state, never who."""
    from . import tg_groups  # noqa: PLC0415
    st = tg_groups.status(None if prof in (None, "", "default") else prof,
                          ask_telegram=ask_telegram)
    gs = st.get("groups") or []
    out = {"encendido": bool(st.get("enabled")), "tiene_bot": bool(st.get("has_bot")),
           "grupos_aprobados": sum(1 for g in gs if g.get("approved")),
           "grupos_esperando": sum(1 for g in gs if not g.get("approved")),
           "limitados": sum(1 for g in gs if g.get("approved") and g.get("mode") != "full")
           + sum(1 for u in st.get("users") or [] if u.get("mode") != "full")}
    if ask_telegram:
        out["bot_lee_todo"] = st.get("reads_all")
    return out


def route_grupos(install_dir, args):
    prof = _profile(install_dir, args)
    return {"agente": prof, **_groups_summary(prof, ask_telegram=True)}


def route_canal(install_dir, args):
    from . import telegram_health  # noqa: PLC0415
    profile = str(args.get("agente") or "default")
    return telegram_health.check(None if profile == "default" else profile)


def route_limites(install_dir, args):
    import usage_limits  # noqa: PLC0415
    return {"activos": usage_limits.active(install_dir),
            "historial": usage_limits.history(install_dir, since=time.time() - 14 * 86400)}


READ = {"estado": route_estado, "diagnostico": route_diagnostico,
        "registros": route_registros, "ajustes": route_ajustes, "canal": route_canal,
        "limites": route_limites, "grupos": route_grupos}
LABELS = {"estado": "Ver el estado de Olivaw y tus agentes",
          "diagnostico": "Hacer un diagnóstico completo (como Olivaw SOS)",
          "registros": "Leer los registros técnicos (sin conversaciones)",
          "ajustes": "Ver tus ajustes (sin contraseñas)",
          "canal": "Comprobar la conexión con Telegram",
          "limites": "Ver los límites de uso recientes",
          "grupos": "Ver si un agente está en grupos de Telegram (cuántos, sin nombres)"}


# ── what support may fix (phase 4) ────────────────────────────────────────────
#
# Only with "Soporte: puede arreglar" on. A repair the owner ticked in her pre-approved list
# runs at once and she is told on Telegram; anything else becomes a REQUEST she approves or
# refuses in the console, and HQ hears the outcome. Every change is written down; a change
# of a setting keeps the old value, so it can be undone from the console.

def _profile(install_dir, args):
    from . import agents_registry  # noqa: PLC0415
    return agents_registry.resolve_profile(args.get("agente") or "default", install_dir)


def _paused(install_dir, profile):
    from . import agents_registry  # noqa: PLC0415
    if profile in (None, "", "default"):
        return False
    rec = agents_registry.get(profile, install_dir) or {}
    return rec.get("enabled") is False


def _port(install_dir, profile):
    from . import agents_registry  # noqa: PLC0415
    if profile in (None, "", "default"):
        return agents_registry.BASE_PORT
    return (agents_registry.get(profile, install_dir) or {}).get("port")


def _bridge_busy(port):
    from .procutil import http_json  # noqa: PLC0415
    ok, data, _ = http_json("http://127.0.0.1:%s/status" % port, timeout=4)
    return bool(ok and isinstance(data, dict) and (data.get("inflight") or 0) > 0)


def _kill_port(port):
    """End whatever listens on this bridge port; the supervisor starts a fresh bridge on its
    next pass. The same thing an update does to a bridge, for one agent."""
    import subprocess  # noqa: PLC0415
    from winspawn import quiet  # noqa: PLC0415
    out = subprocess.run(["netstat", "-ano"], **quiet(capture_output=True, text=True,
                                                      timeout=30)).stdout
    pids = {p[4] for p in (l.split() for l in out.splitlines())
            if len(p) >= 5 and p[0].upper() == "TCP" and p[1].endswith(":%s" % port)
            and p[3].upper() == "LISTENING" and p[4].isdigit()}
    for pid in pids:
        subprocess.run(["taskkill", "/F", "/PID", pid], **quiet(capture_output=True, timeout=30))
    return len(pids)


def fix_reconnect_channel(install_dir, args):
    from . import hermes_ctl, telegram_health  # noqa: PLC0415
    from .procutil import which  # noqa: PLC0415
    prof = _profile(install_dir, args)
    if _paused(install_dir, prof):
        return {"done": False, "detail": "Ese agente está pausado; no lo reinicio."}
    hp = which("hermes")
    if not hp:
        return {"done": False, "detail": "No encuentro Hermes en esta computadora."}
    r = hermes_ctl.gateway_restart_safe(hp, None if prof == "default" else prof)
    tg = telegram_health.wait_for_connection(prof, hp, seconds=25)
    return {"done": bool(r.get("running")), "telegram": tg,
            "detail": "Motor reiniciado" if r.get("running") else "El motor no volvió a arrancar"}


def fix_restart_brain(install_dir, args):
    prof = _profile(install_dir, args)
    port = _port(install_dir, prof)
    if not port:
        return {"done": False, "detail": "No sé en qué puerto escucha ese agente."}
    if _bridge_busy(port):
        return {"done": False, "detail": "Está contestando ahora mismo; no lo corto. Inténtalo "
                                         "en un minuto."}
    n = _kill_port(port)
    return {"done": True, "detail": "Conexión con el cerebro reiniciada (%d proceso%s); el "
                                    "supervisor la levanta en segundos." % (n, "" if n == 1 else "s")}


def fix_restart_agent(install_dir, args):
    a = fix_restart_brain(install_dir, args)
    b = fix_reconnect_channel(install_dir, args)
    return {"done": bool(a.get("done") and b.get("done")), "cerebro": a, "canales": b,
            "detail": "%s; %s" % (a.get("detail"), b.get("detail"))}


def fix_apply_update(install_dir, args):
    from . import updates  # noqa: PLC0415
    r = updates.request(install_dir)
    return {"done": bool(r.get("ok")), "detail": "Actualización pedida: se instala en cuanto "
                                                 "ningún agente esté contestando."}


def fix_repair_plugin(install_dir, args):
    from . import olivaw_plugin  # noqa: PLC0415
    from .procutil import which  # noqa: PLC0415
    prof = _profile(install_dir, args)
    r = olivaw_plugin.ensure(None if prof == "default" else prof, hermes=which("hermes"))
    return {"done": bool(r.get("ok")), "detail": r.get("detail") or "Piezas de Olivaw revisadas."}


def _tg_groups():
    from . import tg_groups  # noqa: PLC0415
    return tg_groups


def _truthy(raw):
    return str(raw).strip().lower() in ("1", "true", "si", "sí", "on", "encender", "encendido")


def _plugin():
    from . import olivaw_plugin  # noqa: PLC0415
    return olivaw_plugin


SETTINGS = {
    # clave: (read(profile), write(profile, value), parse(raw))
    "agrupar_mensajes_s": (
        lambda p: _plugin().group_seconds(p),
        lambda p, v: _plugin().set_group_seconds(v, p),
        lambda raw: max(3, min(60, int(raw)))),
    "grupos_telegram": (
        lambda p: _tg_groups().load(p)["enabled"],
        lambda p, v: _tg_groups().set_enabled(v, p),
        lambda raw: _truthy(raw)),
    "retomar_tras_limite": (
        lambda p: _plugin().auto_continue(p),
        lambda p, v: _plugin().set_auto_continue(v, p),
        lambda raw: _truthy(raw)),
}
SETTING_LABELS = {"agrupar_mensajes_s": "Segundos para agrupar mensajes",
                  "retomar_tras_limite": "Retomar solo tras el límite de uso",
                  "grupos_telegram": "Grupos de Telegram"}


def fix_set_setting(install_dir, args):
    clave = str(args.get("clave") or "")
    if clave not in SETTINGS:
        return {"done": False, "detail": "Ese ajuste no se puede cambiar desde soporte."}
    prof = _profile(install_dir, args)
    read, write, parse = SETTINGS[clave]
    p = None if prof == "default" else prof
    old = read(p)
    new = parse(args.get("valor"))
    write(p, new)
    _change(install_dir, "set_setting", {"agente": prof, "clave": clave}, old, new)
    return {"done": True, "antes": old, "ahora": new,
            "detail": "%s: %s → %s" % (clave, old, new)}


def fix_telegram_groups(install_dir, args):
    """Its own repair (not only a set_setting key) so the owner can PRE-APPROVE it: turning
    an agent's group reading on or off is the one setting customers ask support for by
    name. Recorded as a set_setting change, so «Deshacer» in the console works the same."""
    return fix_set_setting(install_dir, {"agente": args.get("agente"),
                                         "clave": "grupos_telegram", "valor": args.get("valor")})


FIX = {"reconnect_channel": fix_reconnect_channel, "grupos_telegram": fix_telegram_groups, "restart_agent": fix_restart_agent,
       "restart_brain": fix_restart_brain, "apply_update": fix_apply_update,
       "repair_plugin": fix_repair_plugin, "set_setting": fix_set_setting}
FIX_LABELS = {"reconnect_channel": "Reconectar Telegram o WhatsApp",
              "restart_agent": "Reiniciar un agente",
              "restart_brain": "Reiniciar la conexión con el cerebro",
              "apply_update": "Instalar una actualización de Olivaw",
              "repair_plugin": "Reparar las piezas de Olivaw de un agente",
              "set_setting": "Cambiar un ajuste",
              "grupos_telegram": "Encender o apagar los grupos de Telegram de un agente"}
LABELS.update(FIX_LABELS)
APPROVAL_TTL_S = 24 * 3600


def _describe(route, args):
    label = FIX_LABELS.get(route, route)
    bits = []
    if args.get("agente"):
        bits.append("agente %s" % args["agente"])
    if route == "set_setting":
        bits.append("%s = %s" % (SETTING_LABELS.get(args.get("clave"), args.get("clave")),
                                 args.get("valor")))
    if route == "grupos_telegram":
        bits.append("encender" if _truthy(args.get("valor")) else "apagar")
    return label + (" (%s)" % ", ".join(bits) if bits else "")


def _change(install_dir, route, args, old, new):
    with hq._lock:
        d = hq.load(install_dir)
        d.setdefault("changes", []).append({
            "id": "ch_%d" % int(time.time() * 1000), "at": time.time(), "route": route,
            "args": args, "old": old, "new": new, "undone": False})
        d["changes"] = d["changes"][-200:]
        hq.save(install_dir, d)


def run_fix(install_dir, route, args):
    try:
        out = FIX[route](install_dir, args)
    except ValueError as e:
        out = {"done": False, "detail": str(e)[:200]}
    out = _redact(out)
    return out


def _report(install_dir, body):
    hq._signed(install_dir, "/v1/support/approvals", body)


def approvals(install_dir, pending_only=False):
    now = time.time()
    rows = list(reversed(hq.load(install_dir).get("approvals") or []))
    for r in rows:
        if r.get("status") == "pendiente" and now - float(r.get("at") or 0) > APPROVAL_TTL_S:
            r["status"] = "vencida"
    return [r for r in rows if r.get("status") == "pendiente"] if pending_only else rows


def decide(install_dir, approval_id, yes):
    """The owner's answer, from the console. A yes runs the fix now."""
    with hq._lock:
        d = hq.load(install_dir)
        hit = [a for a in d.get("approvals") or [] if a.get("id") == approval_id]
        if not hit or hit[0].get("status") != "pendiente":
            return {"ok": False, "detail": "Esa solicitud ya no está pendiente."}
        a = hit[0]
        if time.time() - float(a.get("at") or 0) > APPROVAL_TTL_S:
            a["status"] = "vencida"
            hq.save(install_dir, d)
            return {"ok": False, "detail": "Esa solicitud venció; HQ tendrá que pedirla de nuevo."}
        a["status"] = "aprobada" if yes else "rechazada"
        a["decided_at"] = time.time()
        hq.save(install_dir, d)
    result = run_fix(install_dir, a["route"], a.get("args") or {}) if yes else None
    _log(install_dir, a["route"], bool(result and result.get("done")),
         "" if yes else "rechazada por ti")
    with hq._lock:
        d = hq.load(install_dir)
        for x in d.get("approvals") or []:
            if x.get("id") == approval_id:
                x["result"] = result
        hq.save(install_dir, d)
    _report(install_dir, {"id": approval_id, "route": a["route"],
                          "decision": "aprobada" if yes else "rechazada",
                          "ok": bool(result and result.get("done")),
                          "detail": (result or {}).get("detail", "")[:300]})
    if not yes:
        return {"ok": True, "detail": "Rechazada. Olivaw HQ ya lo sabe."}
    return {"ok": bool(result.get("done")), "detail": result.get("detail") or "Hecho."}


def undo(install_dir, change_id):
    with hq._lock:
        d = hq.load(install_dir)
        hit = [c for c in d.get("changes") or [] if c.get("id") == change_id]
        if not hit or hit[0].get("undone"):
            return {"ok": False, "detail": "No hay nada que deshacer ahí."}
        c = hit[0]
    if c["route"] != "set_setting" or c["args"].get("clave") not in SETTINGS:
        return {"ok": False, "detail": "Ese cambio no se puede deshacer."}
    prof = c["args"].get("agente") or "default"
    SETTINGS[c["args"]["clave"]][1](None if prof == "default" else prof, c["old"])
    with hq._lock:
        d = hq.load(install_dir)
        for x in d.get("changes") or []:
            if x.get("id") == change_id:
                x["undone"] = True
                x["undone_at"] = time.time()
        hq.save(install_dir, d)
    _report(install_dir, {"id": change_id, "route": "set_setting", "decision": "deshecha",
                          "ok": True, "detail": "%s vuelve a %s" % (c["args"]["clave"], c["old"])})
    return {"ok": True, "detail": "Deshecho: %s vuelve a %s." % (c["args"]["clave"], c["old"])}


def changes(install_dir):
    return list(reversed(hq.load(install_dir).get("changes") or []))[:50]


# ── one request ───────────────────────────────────────────────────────────────

def verify(install_dir, frame, now=None):
    """None if the request may run, else why not."""
    sec = hq._secret(install_dir)
    if not sec:
        return "not_enrolled"
    try:
        ts = int(frame.get("ts") or 0)
        rid = str(frame.get("id") or "")
        route = str(frame.get("route") or "")
        args_json = str(frame.get("args_json") or "{}")
    except (TypeError, ValueError):
        return "bad_frame"
    want = hq.sign(sec, "CALL", route, ts, (rid + "\n" + args_json).encode("utf-8"))
    if not hmac.compare_digest(want, str(frame.get("sig") or "")):
        return "bad_signature"
    if abs((now or time.time()) - ts) > SKEW_S:
        return "stale"
    with _lock:
        if rid in _seen:
            return "replayed"
        _seen.append(rid)
        del _seen[:-1000]
    c = hq.consent(install_dir)
    if not c.get("support_read"):
        return "no_consent"
    if route in FIX:
        return None if c.get("support_fix") else "no_consent_fix"
    if route not in READ:
        return "not_allowed"
    return None


def _handle_fix(install_dir, rid, route, args, notify=None):
    pre = route in (hq.consent(install_dir).get("preapproved") or []) and route != "set_setting"
    what = _describe(route, args)
    if pre:
        out = run_fix(install_dir, route, args)
        _log(install_dir, route, bool(out.get("done")), "" if out.get("done") else
             str(out.get("detail") or "")[:200])
        if notify:
            notify("🛟 Olivaw HQ: %s (lo tenías pre-aprobado). %s" % (what, out.get("detail") or ""))
        return {"type": "reply", "id": rid, "ok": bool(out.get("done")), "data": out,
                "error": None if out.get("done") else "fix_failed"}
    aid = "ap_%d" % int(time.time() * 1000)
    with hq._lock:
        d = hq.load(install_dir)
        d.setdefault("approvals", []).append({"id": aid, "route": route, "args": args,
                                              "label": what, "at": time.time(),
                                              "status": "pendiente"})
        d["approvals"] = d["approvals"][-100:]
        hq.save(install_dir, d)
    _log(install_dir, route, False, "esperando tu permiso")
    if notify:
        notify("🛟 Olivaw HQ pide tu permiso para: %s.\nApruébalo o recházalo en Olivaw → "
               "Olivaw HQ." % what)
    return {"type": "reply", "id": rid, "ok": False, "error": "needs_approval",
            "data": {"approval": aid, "detail": "Le pedí permiso al dueño; respuesta en su "
                                                "consola (vence en 24 h)."}}


def handle_call(install_dir, frame, now=None, notify=None):
    """Verify, run, log. Returns the reply frame (a dict)."""
    rid = str(frame.get("id") or "")
    route = str(frame.get("route") or "")
    why = verify(install_dir, frame, now)
    if why:
        _log(install_dir, route, False, why)
        return {"type": "reply", "id": rid, "ok": False, "error": why}
    try:
        args = json.loads(frame.get("args_json") or "{}")
        args = args if isinstance(args, dict) else {}
    except ValueError:
        args = {}
    if route in FIX:
        return _handle_fix(install_dir, rid, route, args, notify)
    try:
        box = {}

        def run():
            try:
                box["data"] = _redact(READ[route](install_dir, args))
            except Exception as e:  # noqa: BLE001
                box["error"] = str(e)[:200]
        t = threading.Thread(target=run, daemon=True)
        t.start()
        t.join(ROUTE_TIMEOUT_S)
        if t.is_alive():
            raise TimeoutError("tardó demasiado")
        if "error" in box:
            raise RuntimeError(box["error"])
        data = box["data"]
        blob = json.dumps(data, ensure_ascii=False)
        if len(blob.encode("utf-8")) > MAX_REPLY:
            data = {"recortado": True, "texto": blob[:MAX_REPLY // 2]}
        _log(install_dir, route, True, "", len(blob))
        return {"type": "reply", "id": rid, "ok": True, "data": data}
    except Exception as e:  # noqa: BLE001
        _log(install_dir, route, False, str(e)[:200])
        return {"type": "reply", "id": rid, "ok": False, "error": str(e)[:200]}


def _log(install_dir, route, ok, error="", size=0):
    line = json.dumps({"t": time.time(), "route": route, "ok": ok, "error": error,
                       "bytes": size}, ensure_ascii=False)
    try:
        with io.open(os.path.join(install_dir, LOG), "a", encoding="utf-8", newline="\n") as fh:
            fh.write(line + "\n")
    except OSError:
        pass


def history(install_dir, n=50):
    try:
        with io.open(os.path.join(install_dir, LOG), encoding="utf-8") as fh:
            lines = fh.readlines()[-n:]
    except OSError:
        return []
    out = []
    for l in reversed(lines):
        try:
            r = json.loads(l)
            r["label"] = LABELS.get(r.get("route"), r.get("route"))
            out.append(r)
        except ValueError:
            continue
    return out


# ── tickets ───────────────────────────────────────────────────────────────────

def ask(install_dir, text):
    text = (text or "").strip()
    if not text:
        return {"ok": False, "detail": "Escribe en qué te ayudamos."}
    if not hq.enrolled(install_dir):
        return {"ok": False, "detail": "Primero conecta esta computadora con Olivaw HQ."}
    st, data = hq._signed(install_dir, "/v1/support/tickets", {"text": text[:4000]})
    if st != 200 or not data.get("ok"):
        return {"ok": False, "detail": hq._say(data, st)}
    with hq._lock:
        d = hq.load(install_dir)
        d.setdefault("tickets", {})[data["ticket"]] = {
            "subject": text.split("\n")[0][:120], "status": "abierto", "updated_at": time.time(),
            "messages": [{"id": "local-%d" % int(time.time() * 1000), "who": "cliente",
                          "text": text[:4000], "at": time.time()}]}
        hq.save(install_dir, d)
    return {"ok": True, "ticket": data["ticket"],
            "detail": "Enviado. Te avisamos por Telegram cuando haya respuesta."}


def telegram_link(install_dir):
    """A one-time link (30 minutes) that connects the owner's Telegram chat with the support
    bot, so they can ask for help there. HQ keeps only the chat id."""
    if not hq.enrolled(install_dir):
        return {"ok": False, "detail": "Primero conecta esta computadora con Olivaw HQ."}
    st, data = hq._signed(install_dir, "/v1/support/telegram-link", {})
    if st != 200 or not data.get("ok") or not str(data.get("link", "")).startswith("https://t.me/"):
        return {"ok": False, "detail": hq._say(data, st)}
    return {"ok": True, "link": data["link"],
            "detail": "Abre el enlace en Telegram y toca Iniciar. Vale %s minutos."
                      % data.get("expires_in_minutes", 30)}


def reply(install_dir, ticket, text):
    text = (text or "").strip()
    if not text:
        return {"ok": False, "detail": "Escribe tu respuesta."}
    st, data = hq._signed(install_dir, "/v1/support/tickets/reply",
                          {"ticket": ticket, "text": text[:4000]})
    if st != 200 or not data.get("ok"):
        return {"ok": False, "detail": hq._say(data, st)}
    with hq._lock:
        d = hq.load(install_dir)
        t = (d.get("tickets") or {}).get(ticket)
        if t is not None:
            t["messages"].append({"id": "local-%d" % int(time.time() * 1000), "who": "cliente",
                                  "text": text[:4000], "at": time.time()})
            t["status"] = "abierto"
            t["updated_at"] = time.time()
            hq.save(install_dir, d)
    return {"ok": True, "detail": "Enviado."}


def rate(install_dir, ticket, helped):
    """«¿Te ayudó?» from the console. A yes teaches HQ's support agent (the answer becomes a
    generic entry in its knowledge base); a no reaches a person at HQ."""
    st, data = hq._signed(install_dir, "/v1/support/tickets/rate",
                          {"ticket": ticket, "helped": bool(helped)})
    if st != 200 or not data.get("ok"):
        return {"ok": False, "detail": hq._say(data, st)}
    with hq._lock:
        d = hq.load(install_dir)
        t = (d.get("tickets") or {}).get(ticket)
        if t is not None:
            t["rated"] = 1 if helped else 0
            hq.save(install_dir, d)
    return {"ok": True, "detail": "¡Gracias!" if helped else
            "Gracias por decírnoslo. Una persona lo revisa y te escribe."}


def take_messages(install_dir, msgs):
    """Store HQ's answers (from the line or a hello). Returns how many were new."""
    new = 0
    with hq._lock:
        d = hq.load(install_dir)
        if not d.get("install_id"):
            return 0
        tickets = d.setdefault("tickets", {})
        for m in msgs or []:
            if not isinstance(m, dict) or not m.get("id") or not m.get("ticket_id"):
                continue
            t = tickets.setdefault(m["ticket_id"], {"subject": str(m.get("subject") or "")[:120],
                                                    "status": "", "messages": []})
            if any(x.get("id") == m["id"] for x in t["messages"]):
                continue
            t["messages"].append({"id": m["id"], "who": "hq", "text": str(m.get("text") or "")[:4000],
                                  "at": m.get("at") or time.time()})
            t["status"] = str(m.get("status") or "respondido")
            t["updated_at"] = time.time()
            new += 1
        if new:
            hq.save(install_dir, d)
    return new


def tickets(install_dir):
    d = hq.load(install_dir)
    rows = [dict(v, id=k) for k, v in (d.get("tickets") or {}).items()]
    return sorted(rows, key=lambda r: -float(r.get("updated_at") or 0))


# ── the line ──────────────────────────────────────────────────────────────────

def _state(install_dir, **fields):
    p = os.path.join(install_dir, STATE)
    try:
        cur = _json_file(install_dir, STATE) or {}
        cur.update(fields)
        with io.open(p + ".tmp", "w", encoding="utf-8") as fh:
            json.dump(cur, fh)
        os.replace(p + ".tmp", p)
    except OSError:
        pass


def line_state(install_dir):
    return _json_file(install_dir, STATE) or {}


def _connect(install_dir):
    from .relay_client import WSClient  # noqa: PLC0415
    d = hq.load(install_dir)
    base = (d.get("url") or hq.url(install_dir)).rstrip("/")
    ws_url = "wss://" + base[8:] if base.startswith("https://") else \
        "ws://" + base[7:] if base.startswith("http://") else base
    path = "/v1/support/connect"
    ts = int(time.time())
    sig = hq.sign(hq._secret(install_dir), "GET", path, ts, b"")
    return WSClient(ws_url + path, timeout=25,
                    headers=(("X-Olivaw-Install", d["install_id"]), ("X-Olivaw-Ts", str(ts)),
                             ("X-Olivaw-Sig", sig)))


def _wanted(install_dir):
    return hq.enrolled(install_dir) and bool(hq.consent(install_dir).get("support_read"))


def serve(install_dir, log=None, notify=None):
    """The supervisor's thread: keep the line up while the switch is on; never otherwise."""
    backoff = 5
    while not _stop.is_set():
        if not _wanted(install_dir):
            _state(install_dir, connected=False)
            _stop.wait(30)
            continue
        ws = None
        try:
            ws = _connect(install_dir)
            _thread["ws"] = ws
            _state(install_dir, connected=True, since=time.time(), error="")
            if log:
                log("hq support: line up")
            backoff = 5
            while not _stop.is_set():
                msg = ws.recv()
                if not msg:
                    continue
                try:
                    frame = json.loads(msg.decode("utf-8"))
                except ValueError:
                    continue
                if frame.get("type") == "call":
                    ws.send(json.dumps(handle_call(install_dir, frame, notify=notify),
                                       ensure_ascii=False).encode("utf-8"), op=0x1)
                elif frame.get("type") == "ticket_message":
                    if take_messages(install_dir, [frame.get("message")]) and notify:
                        notify("💬 Olivaw HQ respondió a tu consulta. Míralo en Olivaw → "
                               "Olivaw HQ.")
        except Exception as e:  # noqa: BLE001
            _state(install_dir, connected=False, error=str(e)[:200])
            if log and _wanted(install_dir):
                log("hq support: line down - %s" % str(e)[:160])
        finally:
            _thread["ws"] = None
            if ws is not None:
                ws.close()
        _stop.wait(backoff)
        backoff = min(backoff * 2, 300)


def _watch(install_dir):
    """Close the line within seconds of the switch going off - the console that flips it
    is another process, so this side has to look."""
    while not _stop.is_set():
        _stop.wait(10)
        ws = _thread.get("ws")
        if ws is not None and not _wanted(install_dir):
            ws.close()


def start(install_dir, log=None, notify=None):
    t = _thread.get("t")
    if t is not None and t.is_alive():
        return False
    _stop.clear()
    t = threading.Thread(target=serve, args=(install_dir, log, notify), name="olivaw-hq-line",
                         daemon=True)
    _thread["t"] = t
    t.start()
    threading.Thread(target=_watch, args=(install_dir,), name="olivaw-hq-watch",
                     daemon=True).start()
    return True


def stop():
    _stop.set()
    ws = _thread.get("ws")
    if ws is not None:
        ws.close()
