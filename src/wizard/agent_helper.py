# -*- coding: utf-8 -*-
r"""«Ayúdame a escribirlo»: the owner says what they want in their own words, and the
brain fills in the agent's form for them.

"¿Para qué existe tu agente?" is the hardest question in the setup, and the one the
agent's whole first week depends on. A dentist knows what she needs ("que conteste a los
pacientes por WhatsApp y me llene la agenda"), not how to write instructions for an AI.
So she writes that sentence, and this turns it into the fields the form already has -
name, purpose, context, where to start - plus the abilities and the industry starter that
fit. Everything comes back to the form as a SUGGESTION: it is filled in, shown, and the
owner edits or keeps it. Nothing is created here.

The brain is this computer's own (the same one-shot, tool-less call the weekly report
uses), so what the owner writes does not go anywhere new.
"""

import json

from . import hq_insights, starters, usecases

SYSTEM = ("Ayudas a configurar un agente de IA para una persona no técnica. Respondes SOLO "
          "con un objeto JSON, sin texto antes ni después.")

PROMPT = """Una persona quiere crear un agente de IA (un asistente que contesta por \
Telegram o WhatsApp, recuerda cosas y hace tareas programadas). Te describe lo que quiere \
con sus palabras. Con eso, llena el formulario del agente.

Reglas:
- Escribe en español, en segunda persona hacia el agente sólo donde se indica, claro y \
concreto. Nada de jerga técnica.
- No inventes datos del negocio (precios, horarios, direcciones, nombres de clientes). Si \
faltan, el agente se los preguntará al dueño: dilo en "approach".
- "agent_name": un nombre corto y amable para el agente (si la persona dio uno, ése).
- "purpose": para qué existe, en una o dos frases, en primera persona del dueño \
("Atiende a mis pacientes...").
- "business": el contexto del negocio o la persona, sólo con lo que se dijo.
- "approach": por dónde debe empezar el agente: qué preguntarle al dueño primero.
- "usecase_ids": de esta lista, las que sirvan (1 a 3): %(usecases)s
- "starter": de esta lista, la plantilla de industria que encaje, o null: %(starters)s
- "tips": hasta 2 consejos cortos para el dueño sobre cómo sacarle provecho.

Forma exacta:
{"agent_name": "...", "purpose": "...", "business": "...", "approach": "...",
 "usecase_ids": ["..."], "starter": "..." o null, "tips": ["..."]}

Lo que la persona escribió:
"""

MAX_IN = 2000


def _ids():
    return ([u["id"] for u in usecases.public_list()],
            [s["id"] for s in starters.public_list()])


def clean(raw):
    """The model's answer, held to the form's shape."""
    raw = raw if isinstance(raw, dict) else {}
    uc_ids, st_ids = _ids()

    def text(k, n):
        v = raw.get(k)
        if not isinstance(v, str):
            return ""
        v = " ".join(v.split())
        if len(v) <= n:
            return v
        # Cut at the last whole sentence that fits, not in the middle of a word.
        cut = v[:n]
        end = max(cut.rfind(". "), cut.rfind("? "), cut.rfind("! "))
        return cut[:end + 1] if end > n // 3 else cut.rsplit(" ", 1)[0] + "…"
    out = {"agent_name": text("agent_name", 40), "purpose": text("purpose", 500),
           "business": text("business", 500), "approach": text("approach", 700)}
    ucs = [u for u in (raw.get("usecase_ids") or []) if u in uc_ids]
    st = raw.get("starter") if raw.get("starter") in st_ids else None
    if st:
        ucs = list(dict.fromkeys([st] + ucs + starters.get(st)["with"]))
    out["usecase_ids"] = ucs[:5]
    out["starter"] = st
    out["tips"] = [" ".join(str(t).split())[:200] for t in (raw.get("tips") or [])
                   if isinstance(t, str)][:2]
    return out


def draft(install_dir, what, runner=None):
    what = (what or "").strip()
    if len(what) < 10:
        return {"ok": False, "detail": "Cuéntame un poco más: qué quieres que haga, para "
                                       "quién y por dónde te escriben."}
    uc_ids, st_ids = _ids()
    prompt = PROMPT % {"usecases": json.dumps(uc_ids), "starters": json.dumps(st_ids)}
    try:
        text = (runner or (lambda p: hq_insights.run_local(p, install_dir, system=SYSTEM,
                                                           timeout=150)))(
            prompt + what[:MAX_IN])
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "detail": "No pude preguntarle al cerebro ahora (%s). Puedes "
                                       "llenar el formulario a mano." % type(e).__name__}
    data = hq_insights._first_json(text)
    if not data:
        return {"ok": False, "detail": "El cerebro no devolvió una propuesta clara. "
                                       "Inténtalo de nuevo con otras palabras."}
    return dict(clean(data), ok=True)
