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
                "continuaciones_pendientes": len(olivaw_plugin.pending(prof) or [])}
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
        "limites": route_limites}
LABELS = {"estado": "Ver el estado de Olivaw y tus agentes",
          "diagnostico": "Hacer un diagnóstico completo (como Olivaw SOS)",
          "registros": "Leer los registros técnicos (sin conversaciones)",
          "ajustes": "Ver tus ajustes (sin contraseñas)",
          "canal": "Comprobar la conexión con Telegram",
          "limites": "Ver los límites de uso recientes"}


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
    if not hq.consent(install_dir).get("support_read"):
        return "no_consent"
    if route not in READ:
        return "not_allowed"
    return None


def handle_call(install_dir, frame, now=None):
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
                    ws.send(json.dumps(handle_call(install_dir, frame),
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
