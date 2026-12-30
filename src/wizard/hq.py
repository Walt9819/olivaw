# -*- coding: utf-8 -*-
"""Olivaw HQ, from this side: enrolment, consent, and every byte that goes there.

HQ is the service behind Olivaw - the people (and, later, the support agent) who help a
customer get the most out of it. Two things can flow to HQ, each behind its own switch:

  * a WEEKLY REPORT of how Olivaw was used - numbers, kinds of work, skills, and a short
    summary the customer's own agent writes on this machine (phase 1);
  * a SUPPORT channel - HQ can look at Olivaw's health and settings, and fix what the
    customer allowed it to fix (phases 3-4).

Phase 0, this file, is what both stand on, and its rules are the product's rules:

  * **Nothing until a code.** Olivaw does not know HQ exists until the customer types the
    code HQ gave them. Enrolment sends the Olivaw version and the operating system's
    name; who the customer is, HQ already knows from the code - it never travels from here.
  * **Every switch starts OFF**, and HQ is told the switches' state, so it never has to
    guess what it may do. HQ also refuses on its side what is switched off.
  * **The secret is sealed** in this computer's keychain (the vault's DPAPI seal), never
    written in a file, never shown.
  * **Everything sent is kept here** (``hq_sent.jsonl``), so the customer can read exactly
    what left, when.
  * **Leaving is one button**, and it can take everything HQ holds with it.
"""

import hashlib
import hmac
import io
import json
import os
import platform
import re
import threading
import time
import urllib.error
import urllib.request

CONFIG = "hq.json"
LEDGER = "hq_sent.jsonl"
SECRET_KEY = "hq:secret"
DEFAULT_URL = "https://olivaw-hq.olivaw.workers.dev"
HELLO_EVERY_S = 24 * 3600
LEDGER_MAX = 2000
UA = "Olivaw-HQ"
CODE_RE = re.compile(r"^[A-HJ-NP-Z2-9]{10}$")

# What HQ may fix without asking each time - only if the customer ticks it. Each is a
# repair that puts Olivaw back the way it was, never a change of what Olivaw IS.
PREAPPROVABLE = (
    ("reconnect_channel", "Reconectar Telegram o WhatsApp cuando se caen", True),
    ("restart_agent", "Reiniciar un agente que dejó de contestar", True),
    ("restart_brain", "Reiniciar la conexión con el cerebro (Claude o Codex)", True),
    ("apply_update", "Instalar una actualización de Olivaw", True),
    ("repair_plugin", "Reparar las piezas de Olivaw dentro de un agente", True),
    # Off unless ticked: it changes what an agent hears, so it is not a repair - but it is
    # the one change customers ask support for by name, and waiting for the console to
    # say yes to their own request is a step they should be able to skip.
    ("grupos_telegram", "Encender o apagar los grupos de Telegram de un agente", False),
)
ALWAYS_ASKS = ("Cambiar los ajustes o la personalidad de un agente",
               "Cambiar el cerebro, los canales o lo que un agente puede hacer",
               "Encender o apagar otras funciones")
NEVER = ("Leer tus conversaciones o los archivos de tus agentes",
         "Ver tus contraseñas, llaves o tokens (la bóveda queda cerrada para HQ)",
         "Emparejar un teléfono, borrar un agente o tocar el respaldo en GitHub")

REPORT_CONTENTS = (
    "Cuánto se usó: conversaciones, mensajes, herramientas, tokens, por agente y por canal.",
    "Rutinas programadas que corrieron y cómo salieron; veces que se llegó al límite de uso; "
    "errores.",
    "A qué se dedicó: tipo de trabajo, temas y giro, en categorías.",
    "Habilidades: cuáles se usaron y qué tipo de habilidades se crearon.",
    "Un resumen breve escrito por tu propio agente, en esta computadora, sin nombres, "
    "contactos, cifras ni datos tuyos o de tus clientes.",
)
REPORT_NEVER = ("Tus mensajes o conversaciones", "Tus archivos", "Nombres, teléfonos o correos",
                "Contraseñas, llaves o tokens")

_lock = threading.RLock()


# ── state ─────────────────────────────────────────────────────────────────────

def _path(install_dir, name=CONFIG):
    return os.path.join(install_dir, name)


def load(install_dir):
    try:
        with io.open(_path(install_dir), encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save(install_dir, data):
    path = _path(install_dir)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, path)


def url(install_dir):
    env = (os.environ.get("OLIVAW_HQ_URL") or "").strip()
    if env:
        return env.rstrip("/")
    try:
        with io.open(_path(install_dir, "updater.config.json"), encoding="utf-8") as fh:
            u = ((json.load(fh) or {}).get("hq_url") or "").strip()
        if u:
            return u.rstrip("/")
    except (OSError, ValueError, AttributeError):
        pass
    return DEFAULT_URL


def _version(install_dir):
    try:
        with io.open(_path(install_dir, "VERSION"), encoding="utf-8") as fh:
            return fh.read().strip()[:32]
    except OSError:
        return ""


def _vault():
    from . import vault  # noqa: PLC0415
    return vault


def _secret(install_dir):
    try:
        return _vault()._unseal(install_dir, SECRET_KEY) or None
    except Exception:  # noqa: BLE001
        return None


def default_consent():
    return {"reports": False, "support_read": False, "support_fix": False,
            "preapproved": [k for k, _l, on in PREAPPROVABLE if on]}


def consent(install_dir):
    c = dict(default_consent())
    c.update(load(install_dir).get("consent") or {})
    return c


def enrolled(install_dir):
    return bool(load(install_dir).get("install_id") and _secret(install_dir))


# ── the wire ──────────────────────────────────────────────────────────────────

def sign(secret, method, path, ts, raw):
    """HMAC-SHA256 over method, path, timestamp and the body's hash (hq/worker/worker.js)."""
    msg = "%s\n%s\n%d\n%s" % (method, path, ts, hashlib.sha256(raw).hexdigest())
    return hmac.new(secret.encode("utf-8"), msg.encode("utf-8"), hashlib.sha256).hexdigest()


def _http(method, full_url, body=None, headers=None, timeout=20):
    """(status, json). Never raises; status 0 means no answer."""
    raw = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    h = {"User-Agent": UA, "Accept": "application/json"}
    if raw is not None:
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    req = urllib.request.Request(full_url, data=raw, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, _json(r.read())
    except urllib.error.HTTPError as e:
        return e.code, _json(e.read())
    except Exception as e:  # noqa: BLE001
        return 0, {"error": "unreachable", "message": str(e)[:200]}


def _json(raw):
    try:
        v = json.loads(raw.decode("utf-8", "replace")) if raw else {}
        return v if isinstance(v, dict) else {}
    except ValueError:
        return {}


def _signed(install_dir, path, body):
    data = load(install_dir)
    sec = _secret(install_dir)
    if not data.get("install_id") or not sec:
        return 0, {"error": "not_enrolled"}
    raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
    ts = int(time.time())
    headers = {"X-Olivaw-Install": data["install_id"], "X-Olivaw-Ts": str(ts),
               "X-Olivaw-Sig": sign(sec, "POST", path, ts, raw),
               "Content-Type": "application/json", "User-Agent": UA,
               "Accept": "application/json"}
    base = data.get("url") or url(install_dir)
    req = urllib.request.Request(base + path, data=raw, method="POST", headers=headers)
    _record(install_dir, path, body)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, _json(r.read())
    except urllib.error.HTTPError as e:
        return e.code, _json(e.read())
    except Exception as e:  # noqa: BLE001
        return 0, {"error": "unreachable", "message": str(e)[:200]}


# ── the ledger: everything that left ──────────────────────────────────────────

def _record(install_dir, path, body):
    line = json.dumps({"t": time.time(), "to": path, "body": body}, ensure_ascii=False)
    p = _path(install_dir, LEDGER)
    with _lock:
        try:
            with io.open(p, "a", encoding="utf-8", newline="\n") as fh:
                fh.write(line + "\n")
            if os.path.getsize(p) > LEDGER_MAX * 600:
                with io.open(p, encoding="utf-8") as fh:
                    keep = fh.readlines()[-LEDGER_MAX:]
                with io.open(p, "w", encoding="utf-8", newline="\n") as fh:
                    fh.writelines(keep)
        except OSError:
            pass


def sent(install_dir, n=50):
    try:
        with io.open(_path(install_dir, LEDGER), encoding="utf-8") as fh:
            lines = fh.readlines()[-n:]
    except OSError:
        return []
    out = []
    for l in reversed(lines):
        try:
            out.append(json.loads(l))
        except ValueError:
            continue
    return out


# ── what the console calls ────────────────────────────────────────────────────

_ERRORS = {
    "bad_code": "Ese código no sirve: revisa que esté bien escrito, o pide otro a Olivaw HQ "
                "(cada código se usa una vez y caduca).",
    "unreachable": "No pude comunicarme con Olivaw HQ. Revisa tu internet e inténtalo de nuevo.",
    "revoked": "Olivaw HQ ya no reconoce esta computadora. Pide un código nuevo.",
    "unsigned": "Olivaw HQ no reconoció a esta computadora.",
    "stale": "El reloj de esta computadora está desajustado; corrígelo e inténtalo de nuevo.",
}


def _say(data, status):
    err = (data or {}).get("error") or ("http_%s" % status)
    return _ERRORS.get(err, "Olivaw HQ respondió con un error (%s)." % err)


def enroll(install_dir, code):
    code = re.sub(r"[\s-]", "", (code or "").upper())
    if not CODE_RE.match(code):
        return {"ok": False, "detail": "El código son 10 letras y números, como ABCDE-23456."}
    if enrolled(install_dir):
        return {"ok": False, "detail": "Esta computadora ya está conectada a Olivaw HQ."}
    base = url(install_dir)
    body = {"code": code, "version": _version(install_dir), "os": platform.system()[:32]}
    st, data = _http("POST", base + "/v1/enroll", body)
    _record(install_dir, "/v1/enroll", dict(body, code="(el código)"))
    if st != 200 or not data.get("ok") or not data.get("install_id") or not data.get("secret"):
        return {"ok": False, "detail": _say(data, st)}
    try:
        _vault()._seal(install_dir, SECRET_KEY, data["secret"])
    except Exception as e:  # noqa: BLE001
        # HQ has already used up the code by now, so say exactly that: a retry with the
        # same code cannot work, and "error" alone sent the customer round in circles.
        return {"ok": False, "detail": "Olivaw HQ aceptó el código, pero esta computadora no "
                                       "pudo guardar su llave (%s). Pide un código nuevo; "
                                       "este ya quedó usado." % str(e)[:200]}
    with _lock:
        save(install_dir, {"install_id": data["install_id"], "url": base,
                           "enrolled_at": time.time(), "consent": default_consent()})
    hello(install_dir)
    return dict(status(install_dir), ok=True,
                detail="Conectado a Olivaw HQ. Todo empieza apagado: tú decides qué se enciende.")


def set_consent(install_dir, **changes):
    """reports / support_read / support_fix (bools), preapproved (list of ids)."""
    if not enrolled(install_dir):
        return {"ok": False, "detail": "Primero conecta esta computadora con Olivaw HQ."}
    known = {k for k, _l, _d in PREAPPROVABLE}
    with _lock:
        data = load(install_dir)
        c = dict(default_consent())
        c.update(data.get("consent") or {})
        for k in ("reports", "support_read", "support_fix"):
            if changes.get(k) is not None:
                c[k] = bool(changes[k])
        if changes.get("preapproved") is not None:
            c["preapproved"] = [x for x in changes["preapproved"] if x in known]
        # Fixing without seeing is not a thing; seeing goes with fixing.
        if c["support_fix"]:
            c["support_read"] = True
        data["consent"] = c
        data["consent_at"] = time.time()
        save(install_dir, data)
    r = hello(install_dir)
    out = dict(status(install_dir), ok=True)
    if not r.get("ok"):
        out["detail"] = ("Guardado aquí. Olivaw HQ se enterará en cuanto haya conexión: %s"
                         % r.get("detail", ""))
    return out


def hello(install_dir):
    """Tell HQ we are alive, which version, and the switches' state."""
    body = {"version": _version(install_dir), "os": platform.system()[:32],
            "consent": consent(install_dir)}
    st, data = _signed(install_dir, "/v1/hello", body)
    msgs = []
    with _lock:
        d = load(install_dir)
        if not d.get("install_id"):
            return {"ok": False, "detail": "No conectado."}
        if st == 200 and data.get("ok"):
            have = {r.get("id") for r in d.get("recommendations") or []}
            fresh = [{"id": r.get("id"), "title": str(r.get("title") or "")[:140],
                      "body": str(r.get("body") or "")[:4000],
                      "received_at": time.time(), "answer": ""}
                     for r in (data.get("recommendations") or [])
                     if isinstance(r, dict) and r.get("id") and r.get("id") not in have]
            if fresh:
                d["recommendations"] = (d.get("recommendations") or []) + fresh
            d["last_hello"] = time.time()
            msgs = data.get("ticket_messages") or []
            d["last_error"] = ""
            d["synced_consent"] = d.get("consent_at") or d.get("enrolled_at")
        else:
            d["last_error"] = _say(data, st)
            d["last_try"] = time.time()
        save(install_dir, d)
    new_msgs = 0
    if st == 200 and data.get("ok") and msgs:
        from . import hq_support  # noqa: PLC0415
        new_msgs = hq_support.take_messages(install_dir, msgs)
    return {"ok": st == 200 and bool(data.get("ok")), "detail": d.get("last_error", ""),
            "new_recommendations": len(fresh) if st == 200 and data.get("ok") else 0,
            "new_ticket_messages": new_msgs}


REC_ANSWERS = ("interesa", "no", "hecha")


def answer(install_dir, rec_id, ans, comment=""):
    """The owner's answer to a recommendation: kept here and told to HQ."""
    if ans not in REC_ANSWERS:
        return {"ok": False, "detail": "Respuesta no válida."}
    with _lock:
        d = load(install_dir)
        recs = d.get("recommendations") or []
        hit = [r for r in recs if r.get("id") == rec_id]
        if not hit:
            return {"ok": False, "detail": "No encuentro esa recomendación."}
        hit[0]["answer"] = ans
        hit[0]["answered_at"] = time.time()
        save(install_dir, d)
    st, data = _signed(install_dir, "/v1/recommendations/answer",
                       {"id": rec_id, "answer": ans, "comment": (comment or "")[:1000]})
    ok = st == 200 and data.get("ok")
    return {"ok": True, "detail": "Gracias, se lo hice saber a Olivaw HQ." if ok else
            "Guardado aquí; no pude avisar a Olivaw HQ ahora (%s)." % _say(data, st)}


def leave(install_dir, erase=False, force=False):
    """Revoke this computer at HQ (and, with erase, delete what it sent), then forget."""
    if not load(install_dir).get("install_id"):
        return {"ok": True, "detail": "No estaba conectado."}
    st, data = _signed(install_dir, "/v1/leave", {"erase": bool(erase)})
    told = st == 200 and data.get("ok")
    if not told and not force:
        return {"ok": False, "needs_force": True,
                "detail": "No pude avisar a Olivaw HQ (%s). Puedes intentarlo más tarde, o "
                          "desconectar sólo esta computadora." % _say(data, st)}
    try:
        _vault()._unseal_forget(install_dir, SECRET_KEY)
    except Exception:  # noqa: BLE001
        pass
    with _lock:
        try:
            os.remove(_path(install_dir))
        except OSError:
            pass
    if told:
        detail = ("Desconectado. Olivaw HQ borró todo lo que esta computadora le envió."
                  if data.get("erased") else "Desconectado de Olivaw HQ.")
    else:
        detail = ("Desconectado aquí. Olivaw HQ no se enteró: escríbeles si quieres que "
                  "borren lo que tengan.")
    return {"ok": True, "detail": detail, "erased": bool(data.get("erased"))}


def status(install_dir):
    d = load(install_dir)
    return {"enrolled": enrolled(install_dir), "install_id": d.get("install_id") or "",
            "url": d.get("url") or url(install_dir), "enrolled_at": d.get("enrolled_at"),
            "consent": consent(install_dir), "last_hello": d.get("last_hello"),
            "last_error": d.get("last_error") or "",
            "last_report_period": d.get("last_report_period") or "",
            "recommendations": list(reversed(d.get("recommendations") or []))[:30],
            "last_report_at": d.get("last_report_at"),
            "catalog": {"preapprovable": [{"id": k, "label": l} for k, l, _d in PREAPPROVABLE],
                        "always_asks": list(ALWAYS_ASKS), "never": list(NEVER),
                        "report": list(REPORT_CONTENTS), "report_never": list(REPORT_NEVER)}}


REPORT_HOUR = 9          # Monday, local time: last week's report goes after this hour


def preview(install_dir, period=None, now=None, summarize=False):
    """What the report for `period` (default: this week so far) says - computed, not sent.
    With summarize, the local brain writes this week's summary now (a minute or so)."""
    from . import hq_insights, hq_report  # noqa: PLC0415
    now = now or time.time()
    period = period or hq_report.this_week(now)
    iid = load(install_dir).get("install_id") or ""
    rep = hq_report.build(install_dir, period, iid)
    rep["insights"] = (hq_insights.generate(install_dir, period, iid) if summarize
                       else hq_insights.cached(install_dir, period)
                       or {"pendiente": "El resumen lo escribe tu agente al enviar el informe."})
    return rep


def insights_for(install_dir, period, runner=None):
    """The week's summary: the one already written (so what was previewed is what goes),
    or written now by the local brain."""
    from . import hq_insights  # noqa: PLC0415
    got = hq_insights.cached(install_dir, period)
    if got and not got.get("error"):
        return got
    return hq_insights.generate(install_dir, period, load(install_dir).get("install_id") or "",
                                runner=runner)


def report_due(install_dir, now=None):
    """The ISO week whose report should go now, or None."""
    from . import hq_report  # noqa: PLC0415
    d = load(install_dir)
    if not d.get("install_id") or not consent(install_dir).get("reports"):
        return None
    now = now or time.time()
    period = hq_report.last_full_week(now)
    start, end, _monday = hq_report.week_bounds(period)
    if d.get("last_report_period") == period:
        return None
    if float(d.get("enrolled_at") or 0) >= end:
        return None                       # that week was over before this computer enrolled
    if now < end + REPORT_HOUR * 3600:
        return None
    if now - float(d.get("last_report_try") or 0) < 3600:
        return None
    return period


def send_report(install_dir, period, now=None):
    from . import hq_report  # noqa: PLC0415
    now = now or time.time()
    d = load(install_dir)
    rep = hq_report.build(install_dir, period, d.get("install_id") or "")
    rep["insights"] = insights_for(install_dir, period)
    st, data = _signed(install_dir, "/v1/reports", {"period": period, "report": rep})
    ok = st == 200 and bool(data.get("ok"))
    with _lock:
        d = load(install_dir)
        if not d.get("install_id"):
            return {"ok": False}
        if ok:
            d["last_report_period"] = period
            d["last_report_at"] = now
            d["last_error"] = ""
        else:
            d["last_report_try"] = now
            d["last_error"] = _say(data, st)
        save(install_dir, d)
    return {"ok": ok, "period": period, "detail": "" if ok else d["last_error"]}


def tick(install_dir, now=None):
    """The supervisor's loop: the weekly report when it is due, and once a day a hello.
    Nothing at all when not enrolled."""
    d = load(install_dir)
    if not d.get("install_id"):
        return None
    now = now or time.time()
    period = report_due(install_dir, now)
    if period:
        r = send_report(install_dir, period, now)
        if not r["ok"]:
            return r
    d = load(install_dir)
    ok_at = float(d.get("last_hello") or 0)
    try_at = float(d.get("last_try") or 0)
    # HQ must learn a changed switch even if the change was made offline.
    unsynced = float(d.get("consent_at") or 0) > float(d.get("synced_consent") or 0)
    if now - ok_at < HELLO_EVERY_S and not unsynced:
        return None
    if try_at > ok_at and now - try_at < 3600:
        return None                       # it failed lately; try again within the hour
    return hello(install_dir)
