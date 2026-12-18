# -*- coding: utf-8 -*-
r"""When a routine fails: what broke, in plain words, and the two ways out.

A failed routine is the quietest failure Olivaw has. The run happens at 4 a.m., the error
is a line of English stack trace in a box nobody opens, and the owner does not conclude
"the weekly report hit the plan limit"; she concludes "Olivaw doesn't work". On this
machine one routine run in four failed in a week, and every one of them said the same
thing: ``RuntimeError: HTTP 500: claude reported error: You've hit your weekly limit``.

So each failed run gets three things the console can show next to it:

  * **what happened**, said the way a person would say it, from a short list of the
    failures that actually occur (plan limits, a lapsed sign-in, no internet, the agent
    being off, a slow run, a message that could not be delivered, a script that broke);
  * **what to do**, which is usually nothing or one click;
  * **whether retrying makes sense now** - retrying into a limit that has not reset yet
    just fails again, so that one says when instead.

The two ways out are a re-run (``retry``: the same thing ``hermes cron run`` does - the
job becomes due now and the scheduler picks it up on its next tick) and a support ticket
already filled in with the routine and its error (``ticket_text``), so nobody has to copy
an error message off a screen.

Nothing here is sent anywhere by itself. The ticket text is shown to the owner first and
only leaves when they press the button.
"""

import datetime
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import usage_limits
except Exception:  # noqa: BLE001 - the explanation degrades, the page still works
    usage_limits = None


def _epoch(iso):
    """Hermes writes ``2026-12-17T09:01:51.173110-06:00``; '' and garbage give None."""
    s = str(iso or "").strip()
    if not s:
        return None
    try:
        return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


# The failures that actually happen, most specific first. Each one: a pattern over the
# error text, what to call it, what happened, what to do, and whether a retry now is a
# sensible thing to offer.
_KINDS = [
    ("auth", re.compile(r"\b401\b|unauthori[sz]ed|not (?:logged|signed) in|invalid (?:api[ _-]?key|"
                        r"x-api-key|bearer)|oauth token|authentication[_ ]error|please run /login|"
                        r"credentials? (?:expired|missing)|login required", re.I),
     "Tu agente perdió la sesión",
     "La sesión con la que tu agente entra a su cerebro (Claude o Codex) se venció, y sin "
     "ella no puede pensar.",
     "Vuelve a iniciar sesión desde la página del agente, en «Cerebro». Son unos segundos. "
     "Después puedes reintentar la rutina.",
     False),
    ("offline", re.compile(r"getaddrinfo|name or service not known|nodename nor servname|"
                           r"temporary failure in name resolution|network is unreachable|"
                           r"no route to host|ssl(?:error|: )|certificate verify failed|"
                           r"connection (?:reset|aborted)|remote end closed|"
                           r"max retries exceeded", re.I),
     "No había internet",
     "Cuando tocaba la rutina, la computadora no pudo llegar a internet.",
     "Revisa que la computadora esté conectada. Si ya lo está, reintenta.",
     True),
    ("agent_off", re.compile(r"connection refused|actively refused|winerror 10061|"
                             r"econnrefused|cannot connect to host (?:127\.0\.0\.1|localhost)|"
                             r"\b50[23]\b.*(?:bad gateway|unavailable)|bridge (?:is )?(?:down|"
                             r"not running)", re.I),
     "Tu agente estaba apagado",
     "La rutina quiso hablar con tu agente, pero en ese momento no estaba encendido "
     "(por ejemplo, la computadora estaba suspendida o reiniciándose).",
     "Si la computadora ya está encendida, reintenta. Si vuelve a pasar a la misma hora, "
     "puede que la computadora se duerma a esa hora.",
     True),
    ("timeout", re.compile(r"timed? ?out|timeout|deadline exceeded|took too long", re.I),
     "Tardó demasiado",
     "La rutina no terminó a tiempo y se detuvo. Suele pasar cuando le toca hacer mucho "
     "trabajo de una vez o cuando el servicio de IA está lento.",
     "Reintenta. Si se repite, pídele a tu agente que divida la rutina en partes más pequeñas.",
     True),
    ("delivery", re.compile(r"chat not found|bot was blocked|forbidden: bot|have no rights to "
                            r"send|message is too long|deliver(?:y)? (?:failed|error)|"
                            r"could not deliver|whatsapp.*(?:not connected|disconnected)", re.I),
     "Corrió, pero no te llegó el mensaje",
     "La rutina sí hizo su trabajo, pero no pudo enviarte el resultado por tu canal.",
     "Revisa que tu canal (Telegram o WhatsApp) siga conectado en la página del agente.",
     True),
    ("script", re.compile(r"traceback \(most recent call last\)|exit (?:code|status) [1-9]|"
                          r"returned non-zero|no such file or directory|modulenotfounderror|"
                          r"permission denied|syntaxerror|command not found|"
                          r"is not recognized as an internal", re.I),
     "El programa de la rutina falló",
     "Esta rutina ejecuta un pequeño programa, y ese programa terminó con un error.",
     "Pídele a tu agente que lo revise («la rutina X falló, ¿la arreglas?»), o pide ayuda "
     "y lo vemos nosotros.",
     True),
]

_LIMIT_NAME = {"5h": "el límite de 5 horas", "weekly": "el límite semanal",
               "daily": "el límite diario", "usage": "el límite de uso"}


def explain(row, now=None):
    """A failed routine row (``cronjobs._row``) in plain words, or None when it did not fail.

    Returns {kind, title, what, fix, retry, retry_at} - ``retry_at`` (epoch) only when a
    retry has to wait for a plan limit to reset.
    """
    if not row or not row.get("last_status") or row.get("last_status") == "ok":
        return None
    err = str(row.get("last_error") or row.get("last_delivery_error") or "")
    now = time.time() if now is None else now

    if usage_limits is not None:
        # The reset is a clock time ("resets 2am"), so it has to be read relative to when
        # the run happened, not to now: last week's "2am" is not tonight's.
        ran = _epoch(row.get("last_run")) or now
        info = usage_limits.parse(err, now=ran)
        if info:
            name = _LIMIT_NAME.get(info.get("kind"), "el límite de uso")
            if info["resets_at"] > now:
                return {"kind": "limit", "title": "Se acabó %s de tu plan" % name,
                        "what": "Cuando tocaba la rutina, tu plan de IA ya había llegado a %s, "
                                "así que no pudo trabajar." % name,
                        "fix": "No tienes que hacer nada: se libera %s. Puedes reintentarla "
                               "entonces, o esperar a que le toque otra vez."
                               % usage_limits.when(info, now),
                        "retry": False, "retry_at": info["resets_at"]}
            return {"kind": "limit", "title": "Se acabó %s de tu plan" % name,
                    "what": "Cuando tocaba la rutina, tu plan de IA ya había llegado a %s, "
                            "así que no pudo trabajar." % name,
                    "fix": "El límite ya se liberó. Puedes reintentarla ahora.",
                    "retry": True, "retry_at": None}

    for kind, rx, title, what, fix, retry in _KINDS:
        if rx.search(err):
            return {"kind": kind, "title": title, "what": what, "fix": fix,
                    "retry": retry, "retry_at": None}
    return {"kind": "unknown", "title": "Falló por un error que no reconozco",
            "what": "La rutina se detuvo con un error técnico que no sé traducir.",
            "fix": "Reintenta una vez. Si vuelve a fallar, pide ayuda: el mensaje ya lleva "
                   "el error, no tienes que copiar nada.",
            "retry": True, "retry_at": None}


def ticket_text(agent_name, row, why=None):
    """The support ticket, already filled in. Shown to the owner before it is sent: the
    routine's name and its error, nothing else (no prompt, no output)."""
    why = why or explain(row) or {}
    err = " ".join(str(row.get("last_error") or row.get("last_delivery_error") or "").split())
    lines = ["Una rutina de mi Olivaw falló y no sé cómo arreglarla.",
             "",
             "Agente: %s" % (agent_name or "—"),
             "Rutina: %s" % (row.get("name") or row.get("id") or "—"),
             "Horario: %s" % (row.get("schedule") or "—"),
             "Última vez: %s" % (str(row.get("last_run") or "—")[:16].replace("T", " ")),
             "Olivaw dice: %s" % (why.get("title") or "—"),
             "Error: %s" % (err[:600] or "—")]
    return "\n".join(lines)


def now_iso():
    """What Hermes' own ``trigger_job`` writes into ``next_run_at``: now, with the offset."""
    return datetime.datetime.now().astimezone().isoformat()
