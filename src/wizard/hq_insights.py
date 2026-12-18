# -*- coding: utf-8 -*-
"""The weekly report, phase 2: what Olivaw was used FOR - written on this computer.

The numbers (hq_report.py) say how much. This says what kind of work: the customer's own
brain (Claude Code or Codex, the one already on this machine, with no tools) reads a digest
of the week - conversation titles and the first lines the owner wrote, the skills that ran,
the skills that were created - and answers in a fixed shape: a line of business, kinds of
work from a fixed list, generic topics, friction, opportunities, and a short summary.

The digest never leaves this computer; only the answer does, and only after this code has:

  * checked it against the shape - anything outside the fixed lists is dropped;
  * scrubbed every free-text field: e-mails, URLs, phone numbers, handles, paths, figures,
    and every name this machine knows to be personal (the people it talked to, the agents'
    own names, the words of conversation titles, the names of the owner's own skills);
  * capped every length.

Skills are counted here, not by the model: which ran this week (from the session log) and
which were created (from Hermes' skill register). Olivaw's and Hermes' own skills go by
name; the owner's own skills go only by kind, with a description the model writes in
generic terms - and that description is scrubbed like everything else.
"""

import io
import json
import os
import re
import subprocess
import time
from datetime import datetime

from . import agents_registry, hermes_ctl, hq_report, journal

try:
    from winspawn import quiet          # installed layout: src/ is on the path
except ImportError:  # pragma: no cover
    def quiet(**kw):
        return kw

TIMEOUT = 300
DIGEST_MAX = 40000
SUMMARY_MAX = 700

INDUSTRIES = ("salud", "educacion", "legal", "finanzas_contabilidad", "inmobiliaria",
              "comercio_retail", "restaurantes_alimentos", "manufactura", "tecnologia_software",
              "marketing_publicidad", "consultoria", "construccion", "logistica_transporte",
              "turismo_hospitalidad", "gobierno_ong", "medios_entretenimiento", "agro",
              "servicios_profesionales", "uso_personal", "otro")
WORK = ("redaccion_comunicacion", "investigacion_web", "programacion_tecnologia",
        "marketing_contenido", "ventas_clientes", "atencion_soporte", "finanzas_numeros",
        "administracion_documentos", "agenda_organizacion", "analisis_datos",
        "diseno_imagenes", "aprendizaje_formacion", "automatizacion_rutinas",
        "gestion_proyectos", "personal_vida", "otro")
FRICTION = ("repitio_instrucciones", "corrigio_resultados", "limite_de_uso",
            "fallo_herramienta", "respuesta_lenta", "no_entendio", "falta_acceso",
            "otro")

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
_URL = re.compile(r"(https?://|www\.)\S+", re.I)
_PHONE = re.compile(r"\+?\d[\d\s().-]{6,}\d")
_HANDLE = re.compile(r"(?<!\w)@\w{2,}")
_PATH = re.compile(r"([A-Za-z]:\\|\\\\|/(home|Users|mnt|var|tmp)/)\S*")
_FIGURE = re.compile(r"\d[\d,.]*")


# ── what this machine knows to be personal ────────────────────────────────────

def _words(text):
    return {w.lower() for w in re.findall(r"[A-Za-zÀ-ÿ]{3,}", text or "")}


COMMON = _words(
    "para como pero este esta esto sobre desde hasta entre cuando donde quien porque hola "
    "semana nuevo nueva reporte informe propuesta reunion revisar crear hacer hace ayuda "
    "correo correos llamada llamar cliente clientes proyecto proyectos tarea tareas lista "
    "plan plantilla documento documentos datos texto imagen imagenes video videos agenda "
    "pendientes resumen analisis investigacion ventas marketing contenido redes sociales "
    "precio precios factura facturas pago pagos contrato contratos web pagina sitio app "
    "codigo programa error errores prueba pruebas mensaje mensajes nota notas idea ideas "
    "the and for with from that this new report weekly daily sales code test")


def personal_terms(sessions_rows, extra=()):
    """What this machine knows to be personal, in two strengths:

      hard - the people it talked to (display names, ids), the agents' own names, the
             owner's own skill names: scrubbed from what leaves in any case;
      soft - capitalised words of conversation titles, which are names as often as not
             ("Contrato Acme"): scrubbed when they come back capitalised, so an ordinary
             word that merely opened a title ("Preparar ...") survives in running text.
    """
    hard, soft = set(), set()
    for r in sessions_rows:
        for k in ("display_name", "user_id", "chat_id"):
            hard |= _words(str(r.get(k) or ""))
        for w in re.findall(r"[A-ZÁÉÍÓÚÑ][A-Za-zÀ-ÿ]{2,}", str(r.get("title") or "")):
            soft.add(w.lower())
    for e in extra:
        hard |= _words(str(e))
        hard |= {p.lower() for p in re.split(r"[-_\s]+", str(e)) if len(p) >= 3}
    return {"hard": hard - COMMON, "soft": soft - COMMON}


def scrub(text, terms, n):
    s = str(text or "")
    s = _EMAIL.sub("[correo]", s)
    s = _URL.sub("[enlace]", s)
    s = _PATH.sub("[ruta]", s)
    s = _PHONE.sub("[número]", s)
    s = _HANDLE.sub("[usuario]", s)
    s = _FIGURE.sub("[cifra]", s)
    terms = terms or {}
    hard, soft = terms.get("hard") or set(), terms.get("soft") or set()

    def name(m):
        w = m.group(0)
        lw = w.lower()
        if lw in hard or (lw in soft and w[:1].isupper()):
            return "[nombre]"
        return w
    s = re.sub(r"[A-Za-zÀ-ÿ]{3,}", name, s)
    s = re.sub(r"(\[(nombre|cifra|correo|enlace|ruta|número|usuario)\][\s,]*){2,}",
               lambda m: m.group(1), s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:n]


# ── the week, read locally ────────────────────────────────────────────────────

def _sessions(home, start, end):
    """Like journal.sessions, plus the fields that tell us who is personal. Read-only."""
    path = os.path.join(home, "state.db")
    if not os.path.isfile(path):
        return []
    try:
        con = journal._ro(path)
        cols = {r[1] for r in con.execute("pragma table_info(sessions)")}
        want = [c for c in ("id", "source", "title", "display_name", "user_id", "chat_id",
                            "message_count", "started_at", "ended_at") if c in cols]
        rows = con.execute(
            "select %s from sessions where started_at < ? and coalesce(ended_at, started_at) >= ?"
            % ", ".join(want), (end, start)).fetchall()
        out = [dict(zip(want, r)) for r in rows]
        for r in out:
            r["firsts"] = []
            r["skills"] = []
            if "id" not in r:
                continue
            for (content,) in con.execute(
                    "select content from messages where session_id = ? and role = 'user' "
                    "order by id limit 2", (r["id"],)):
                if content:
                    r["firsts"].append(str(content)[:300])
            for (calls,) in con.execute(
                    "select tool_calls from messages where session_id = ? and tool_calls like "
                    "'%skill_view%'", (r["id"],)):
                r["skills"] += _skill_names(calls)
        con.close()
        return out
    except Exception:  # noqa: BLE001 - a report is never worth breaking over a schema
        return []


def _skill_names(calls):
    out = []
    try:
        for c in json.loads(calls or "[]"):
            fn = (c or {}).get("function") or {}
            if fn.get("name") != "skill_view":
                continue
            args = fn.get("arguments")
            args = json.loads(args) if isinstance(args, str) else (args or {})
            name = str(args.get("name") or "").strip()
            if name:
                out.append(name.split("/")[-1])
    except (ValueError, TypeError, AttributeError):
        pass
    return out


def skills_index(home):
    """name -> {category, bundled, created_at, created_by, description}."""
    root = os.path.join(home, "skills")
    bundled = set()
    try:
        with io.open(os.path.join(root, ".bundled_manifest"), encoding="utf-8") as fh:
            bundled = {l.split(":", 1)[0].strip() for l in fh if l.strip()}
    except OSError:
        pass
    usage = {}
    try:
        with io.open(os.path.join(root, ".usage.json"), encoding="utf-8") as fh:
            usage = json.load(fh) or {}
    except (OSError, ValueError):
        pass
    out = {}
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        if "SKILL.md" not in files:
            continue
        name = os.path.basename(dirpath)
        rel = os.path.relpath(dirpath, root).replace(os.sep, "/").split("/")
        desc = ""
        try:
            with io.open(os.path.join(dirpath, "SKILL.md"), encoding="utf-8") as fh:
                head = fh.read(3000)
            m = re.search(r"^description:\s*\"?(.+?)\"?\s*$", head, re.M)
            desc = m.group(1) if m else ""
            # Olivaw's own skills ship with Olivaw: built in, like Hermes' bundled ones.
            if re.search(r"^author:\s*Olivaw\s*$", head, re.M):
                bundled.add(name)
        except OSError:
            pass
        u = usage.get(name) or {}
        out[name] = {"category": rel[0] if len(rel) > 1 else "general",
                     "bundled": name in bundled, "created_by": u.get("created_by") or "",
                     "created_at": u.get("created_at") or "", "description": desc}
    return out


def _iso_ts(v):
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def gather(install_dir, period, install_id="", homes=None):
    """Everything the local model reads, and the skill counts. Stays on this machine."""
    start, end, _monday = hq_report.week_bounds(period)
    agents, all_rows, extra = [], [], []
    used, created = {}, []
    for slug, profile, _port, _engine in hq_report.agents(install_dir):
        home = (homes or {}).get(profile) or hermes_ctl.home(None if profile == "default"
                                                             else profile)
        rows = _sessions(home, start, end)
        all_rows += rows
        extra.append(slug)
        ref = hq_report.ref(install_id, slug)
        idx = skills_index(home)
        for r in rows:
            for n in r["skills"]:
                info = idx.get(n) or {"category": "general", "bundled": False}
                key = n if info.get("bundled") else "propia:%s" % info.get("category")
                rec = used.setdefault(key, {"name": n if info.get("bundled") else None,
                                            "kind": "incluida" if info.get("bundled")
                                            else "propia",
                                            "category": info.get("category"), "uses": 0})
                rec["uses"] += 1
        for name, info in idx.items():
            if info["bundled"] or info["created_by"] not in ("agent", "user", ""):
                continue
            t = _iso_ts(info["created_at"])
            if start <= t < end:
                extra.append(name)
                created.append({"category": info["category"], "name": name,
                                "description": info["description"], "agent": ref})
        rows.sort(key=lambda r: -int(r.get("message_count") or 0))
        agents.append({"ref": ref, "main": slug == "default", "sessions": rows})
    try:
        for a in agents_registry.list_agents(install_dir):
            extra.append(a.get("name") or "")
    except Exception:  # noqa: BLE001
        pass
    return {"agents": agents, "used": sorted(used.values(), key=lambda x: -x["uses"]),
            "created": created, "terms": personal_terms(all_rows, extra)}


def digest(g):
    """The text the local model reads: skills first (short, and the model must see them),
    then the biggest conversations, capped."""
    parts = []
    if g["created"]:
        parts.append("## Habilidades creadas esta semana")
        for i, c in enumerate(g["created"]):
            parts.append("%d. [%s] %s: %s" % (i, c["category"], c["name"], c["description"][:200]))
    if g["used"]:
        parts.append("## Habilidades usadas")
        parts.append(", ".join("%s (%s, %d)" % (u["name"] or "propia", u["category"], u["uses"])
                               for u in g["used"][:40]))
    for a in g["agents"]:
        parts.append("## Agente %s%s" % (a["ref"], " (principal)" if a["main"] else ""))
        for r in a["sessions"][:60]:
            line = "- [%s, %s mensajes] %s" % (r.get("source") or "?",
                                               r.get("message_count") or 0,
                                               (r.get("title") or "").strip()[:120])
            for f in r["firsts"]:
                line += "\n    > " + re.sub(r"\s+", " ", f)[:300]
            parts.append(line)
    text = "\n".join(parts)
    return text[:DIGEST_MAX]


PROMPT = """Eres el analista de uso de Olivaw, en la computadora de su dueño. Abajo está un \
resumen de UNA semana de trabajo de sus agentes: títulos de conversaciones y las primeras \
líneas que escribió el dueño. Tu respuesta saldrá de esta computadora hacia Olivaw HQ, el \
equipo que le recomienda cómo aprovechar mejor la inteligencia artificial.

Reglas, sin excepción:
- NUNCA escribas nombres de personas, empresas, clientes, pacientes, productos propios ni \
lugares; ni correos, teléfonos, direcciones, cifras, montos, fechas, enlaces ni datos \
privados. Habla en términos genéricos ("un cliente", "una clínica", "un reporte de ventas").
- Responde SOLO con un objeto JSON, sin texto antes ni después, con esta forma exacta:

{"industry": uno de %(industries)s,
 "work": [{"category": uno de %(work)s, "share": porcentaje entero}],
 "topics": [hasta 8 temas genéricos de 2 a 6 palabras],
 "agents": [{"ref": "el código del agente", "role": una categoría de work, "topics": [hasta 3]}],
 "skills_created": [{"i": número de la habilidad creada, "description": qué hace, en 15 palabras genéricas}],
 "friction": [de %(friction)s, lo que se note en la semana],
 "opportunities": [hasta 3 cosas que el dueño podría automatizar o aprovechar mejor, 20 palabras cada una],
 "summary": "un resumen de la semana en 3 a 5 frases, genérico, máximo 600 caracteres"}

La semana:
"""


def _prompt(d):
    return PROMPT % {"industries": json.dumps(INDUSTRIES), "work": json.dumps(WORK),
                     "friction": json.dumps(FRICTION)} + d


# ── the local brain ───────────────────────────────────────────────────────────

def run_local(prompt, install_dir, system=None, timeout=None):
    """One tool-less turn of this machine's brain. Returns the text, or raises."""
    from . import rescue  # noqa: PLC0415
    engine = rescue.configured_engine(install_dir)
    exe = rescue.engine_exe(engine, install_dir)
    if not exe:
        raise RuntimeError("no brain installed")
    system = system or ("Analizas el uso de una herramienta y respondes sólo JSON. Nunca "
                        "incluyes datos personales.")
    timeout = timeout or TIMEOUT
    if engine == "codex":
        text, _u, _s = rescue.codex_engine.run(prompt, system=system, persist=False,
                                               workspace=install_dir, timeout=timeout)
        return text or ""
    cmd = [exe, "-p", "--tools", "", "--output-format", "json", "--strict-mcp-config",
           "--mcp-config", rescue.EMPTY_MCP, "--no-session-persistence",
           "--append-system-prompt", system]
    p = subprocess.run(cmd, **quiet(input=prompt.encode("utf-8"), capture_output=True,
                                    timeout=timeout, cwd=install_dir, shell=False))
    out = (p.stdout or b"").decode("utf-8", "replace").strip()
    if p.returncode and not out:
        raise RuntimeError("brain failed")
    try:
        data = json.loads(out[out.find("{"):])
        return str(data.get("result") or "")
    except ValueError:
        return out


def _first_json(text):
    s = text or ""
    a = s.find("{")
    while a >= 0:
        depth = 0
        for i in range(a, len(s)):
            if s[i] == "{":
                depth += 1
            elif s[i] == "}":
                depth -= 1
                if depth == 0:
                    try:
                        v = json.loads(s[a:i + 1])
                        return v if isinstance(v, dict) else None
                    except ValueError:
                        break
        a = s.find("{", a + 1)
    return None


def clean(raw, g):
    """The model's answer, held to the shape and scrubbed. The only thing that leaves."""
    terms = g["terms"]
    refs = {a["ref"] for a in g["agents"]}
    raw = raw if isinstance(raw, dict) else {}
    out = {"industry": raw.get("industry") if raw.get("industry") in INDUSTRIES else "otro"}
    work = []
    for w in raw.get("work") or []:
        if isinstance(w, dict) and w.get("category") in WORK:
            try:
                share = max(0, min(100, int(w.get("share") or 0)))
            except (TypeError, ValueError):
                share = 0
            work.append({"category": w["category"], "share": share})
    out["work"] = work[:len(WORK)]
    out["topics"] = [t for t in (scrub(x, terms, 60) for x in (raw.get("topics") or [])[:8]
                                 if isinstance(x, str)) if t]
    agents = []
    for a in raw.get("agents") or []:
        if isinstance(a, dict) and a.get("ref") in refs:
            agents.append({"ref": a["ref"],
                           "role": a.get("role") if a.get("role") in WORK else "otro",
                           "topics": [t for t in (scrub(x, terms, 60)
                                                  for x in (a.get("topics") or [])[:3]
                                                  if isinstance(x, str)) if t]})
    out["agents"] = agents
    descs = {}
    for s in raw.get("skills_created") or []:
        if isinstance(s, dict) and isinstance(s.get("i"), int):
            descs[s["i"]] = scrub(s.get("description"), terms, 140)
    out["skills_created"] = [{"category": c["category"], "agent": c["agent"],
                              "description": descs.get(i) or ""}
                             for i, c in enumerate(g["created"])]
    out["skills_used"] = [dict(u) for u in g["used"][:40]]
    out["friction"] = sorted({f for f in (raw.get("friction") or []) if f in FRICTION})
    out["opportunities"] = [t for t in (scrub(x, terms, 180)
                                        for x in (raw.get("opportunities") or [])[:3]
                                        if isinstance(x, str)) if t]
    out["summary"] = scrub(raw.get("summary"), terms, SUMMARY_MAX)
    return out


# ── cache, so the preview and the send agree ──────────────────────────────────

def _cache(install_dir, period):
    return os.path.join(install_dir, "hq_insights", "%s.json" % period)


def cached(install_dir, period):
    try:
        with io.open(_cache(install_dir, period), encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def generate(install_dir, period, install_id="", homes=None, runner=None):
    """Read the week locally, ask the local brain, clean the answer, keep it. Returns the
    cleaned insights, or {"error": ...} when there is nothing to say or no brain to say it."""
    g = gather(install_dir, period, install_id, homes)
    if not any(a["sessions"] for a in g["agents"]):
        out = {"error": "sin_actividad"}
    else:
        try:
            text = (runner or run_local)(_prompt(digest(g)), install_dir)
            raw = _first_json(text)
            out = clean(raw, g) if raw else {"error": "respuesta_invalida"}
        except Exception:  # noqa: BLE001
            out = {"error": "no_disponible"}
    out["generated_at"] = time.time()
    p = _cache(install_dir, period)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with io.open(p, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    return out
