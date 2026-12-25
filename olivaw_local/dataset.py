# -*- coding: utf-8 -*-
r"""Olivaw Local, phase 1: the dataset - only what the OWNER wrote.

Rule (phase 0, 2026-12-22): no text written by Claude enters a training file, not as a
target and not as context. Anthropic's Usage Policy forbids using outputs "to train an AI
model" without prior authorization, and the Consumer Terms bar using the services "to
develop or train any artificial intelligence or machine learning algorithms or models".
So the model learns from the owner's own words and choices - what they ask each agent,
how they ask it, which agent they go to - never from an answer.

What counts as the owner's words:
  * messages in the owner's direct chats (Telegram DMs from the owner's account), the
    console and the desktop app;
  * minus everything Hermes or another agent put into the "user" slot: system notices
    ("[CONTEXT COMPACTION…", "[Your active task list…", "[System: …"), messages from other
    agents ("=== MENSAJE DE OTRO AGENTE"), skill injections, cron and subagent prompts;
  * minus quoted agent text inside the owner's message ("[Replying to: "…"]", "> …"
    lines), which is Claude's text even though the owner pasted it;
  * minus secrets; phone numbers, e-mails and long numbers become placeholders.

Read-only on Hermes' databases. Writes only under the output folder.

Run:  python -m olivaw_local.dataset --out "%USERPROFILE%\Documents\Olivaw Local\data"
"""

import argparse
import collections
import datetime
import glob
import hashlib
import io
import json
import os
import random
import re
import sqlite3

OWNER_SOURCES = ("telegram", "api_server", "desktop")

# Messages Hermes or another agent put in the user's slot. Anything that STARTS like this
# is not the owner's writing.
_INJECTED = re.compile(
    r"^\s*(\[(context compaction|your active task list|system:|async delegation|important:"
    r"|the user has invoked|skill|subagent|cron|tool|attached|delegat)|=== mensaje de otro agente"
    r"|<system|eres el agente principal de este equipo|reply with exactly)", re.I)
_REPLYING = re.compile(r'^\s*\[Replying to:.*?\]\s*', re.S)
_QUOTE_LINE = re.compile(r"^\s*>.*$", re.M)
_SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|"
                     r"\b\d{8,10}:[A-Za-z0-9_-]{30,}\b|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.?"
                     r"[A-Za-z0-9_-]*|-----BEGIN [A-Z ]+-----)")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_PHONE = re.compile(r"(?<![\w])\+?\d[\d\s().-]{8,}\d(?![\w])")
_LONGNUM = re.compile(r"\b\d{6,}\b")
_URL = re.compile(r"https?://\S+")

MIN_CHARS = 8
MAX_CHARS = 2000


def hermes_home():
    local = os.environ.get("LOCALAPPDATA", "")
    return os.environ.get("HERMES_HOME") or os.path.join(local, "hermes")


def agent_dbs(home=None, names=None):
    """[(slug, path)]. Keyed by the agent's SLUG, never its display name: two agents can
    share a name (on this machine the main agent and Daneel are both "Chalenus"), and
    keying on it silently merged their data. `names` is accepted for compatibility."""
    home = home or hermes_home()
    out = [("default", os.path.join(home, "state.db"))]
    for p in sorted(glob.glob(os.path.join(home, "profiles", "*", "state.db"))):
        out.append((os.path.basename(os.path.dirname(p)), p))
    return [(a, p) for a, p in out if os.path.isfile(p)]


def clean(text):
    """The owner's own words in `text`, or "" when nothing of theirs is left."""
    t = (text or "").replace("\r\n", "\n")
    if _INJECTED.match(t):
        return ""
    t = _REPLYING.sub("", t)
    t = _QUOTE_LINE.sub("", t)
    if _SECRET.search(t):
        return ""
    t = _EMAIL.sub("<correo>", t)
    t = _URL.sub("<enlace>", t)
    t = _PHONE.sub("<telefono>", t)
    t = _LONGNUM.sub("<numero>", t)
    t = re.sub(r"\n{3,}", "\n\n", t).strip()
    if len(t) < MIN_CHARS:
        return ""
    return t[:MAX_CHARS]


def owner_ids(con):
    """The Telegram account(s) that are the owner: the ones with direct chats. A bot's
    DMs are with its owner (Olivaw only lets the owner in); a group would be someone
    else's - groups are never read."""
    return {r[0] for r in con.execute(
        "SELECT DISTINCT user_id FROM sessions WHERE source = 'telegram' AND chat_type = 'dm' "
        "AND user_id IS NOT NULL")}


def read_agent(agent, path):
    """Owner messages of one agent: [{agent, session, at, source, text}]."""
    con = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True)
    try:
        owners = owner_ids(con)
        rows = con.execute(
            "SELECT s.id, s.source, s.chat_type, s.user_id, m.timestamp, m.content "
            "FROM messages m JOIN sessions s ON s.id = m.session_id "
            "WHERE m.role = 'user' AND s.source IN (%s) ORDER BY m.timestamp"
            % ",".join("?" * len(OWNER_SOURCES)), OWNER_SOURCES).fetchall()
    finally:
        con.close()
    out = []
    for sid, source, chat_type, uid, ts, content in rows:
        if source == "telegram" and (chat_type != "dm" or uid not in owners):
            continue
        if not isinstance(content, str):
            continue
        text = clean(content)
        if text:
            out.append({"agent": agent, "session": sid, "at": float(ts or 0), "source": source,
                        "text": text})
    return out


def dedupe(rows):
    seen, out = set(), []
    for r in rows:
        k = (r["agent"], hashlib.sha1(r["text"].lower().encode("utf-8")).hexdigest())
        if k in seen:
            continue
        seen.add(k)
        out.append(r)
    return out


def split_by_session(rows, exam_share=0.15, seed=7):
    """The exam is whole SESSIONS, the most recent ones: a model must not be graded on the
    second half of a conversation it trained on, nor on the past when the question is the
    future."""
    by = collections.defaultdict(list)
    for r in rows:
        by[(r["agent"], r["session"])].append(r)
    # Per agent: each one keeps its own most recent sessions for the exam, so an agent
    # with fewer, older conversations is still examined at all.
    exam_keys = set()
    for agent in {k[0] for k in by}:
        sess = sorted((k for k in by if k[0] == agent), key=lambda k: max(x["at"] for x in by[k]))
        msgs = sum(len(by[k]) for k in sess)
        if len(sess) < 4 or msgs < 20:
            continue                      # too little to hold any back: no exam
        want, got = msgs * exam_share, 0
        for k in reversed(sess):
            if got >= want:
                break
            exam_keys.add(k)
            got += len(by[k])
    train, exam = [], []
    for k in sorted(by, key=lambda k: max(x["at"] for x in by[k])):
        (exam if k in exam_keys else train).extend(by[k])
    return train, exam


def routing_examples(rows):
    """Task 1 - which agent does the owner go to with this? Label = the owner's choice."""
    return [{"task": "routing", "text": r["text"], "label": r["agent"], "agent": r["agent"],
             "at": r["at"]} for r in rows]


def voice_examples(rows, context=2):
    """Task 2 - what does the owner ask THIS agent next? Input = the owner's previous
    messages in the same conversation (theirs only), target = their next one."""
    out = []
    by = collections.defaultdict(list)
    for r in rows:
        by[r["session"]].append(r)
    for msgs in by.values():
        msgs.sort(key=lambda x: x["at"])
        for i in range(1, len(msgs)):
            prev = [m["text"] for m in msgs[max(0, i - context):i]]
            out.append({"task": "next_request", "agent": msgs[i]["agent"], "context": prev,
                        "target": msgs[i]["text"], "at": msgs[i]["at"]})
    return out


def write_jsonl(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")


def build(out_dir, home=None, names=None, now=None):
    now = now or datetime.datetime.now()
    run = os.path.join(out_dir, now.strftime("%Y%m%d-%H%M%S"))
    allrows, per_agent = [], {}
    for agent, path in agent_dbs(home, names):
        rows = dedupe(read_agent(agent, path))
        per_agent[agent] = len(rows)
        allrows.extend(rows)
    train, exam = split_by_session(allrows)
    write_jsonl(os.path.join(run, "routing.train.jsonl"), routing_examples(train))
    write_jsonl(os.path.join(run, "routing.exam.jsonl"), routing_examples(exam))
    manifest = {"created": now.isoformat(timespec="seconds"),
                "agents": {slug: (names or {}).get(slug) or slug for slug in per_agent},
                "rule":
                "owner-authored text and owner choices only; no Claude output",
                "owner_messages": per_agent, "train_messages": len(train),
                "exam_messages": len(exam), "tasks": {}}
    manifest["tasks"]["routing"] = {"train": len(train), "exam": len(exam),
                                    "labels": dict(collections.Counter(r["agent"] for r in train))}
    vt, ve = voice_examples(train), voice_examples(exam)
    for agent in per_agent:
        a_t = [x for x in vt if x["agent"] == agent]
        a_e = [x for x in ve if x["agent"] == agent]
        if a_t:
            write_jsonl(os.path.join(run, "next_request.%s.train.jsonl" % _slug(agent)), a_t)
            write_jsonl(os.path.join(run, "next_request.%s.exam.jsonl" % _slug(agent)), a_e)
        manifest["tasks"]["next_request.%s" % _slug(agent)] = {"train": len(a_t),
                                                                "exam": len(a_e)}
    with io.open(os.path.join(run, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)
    _preview(run, allrows, names)
    return run, manifest


def _slug(name):
    s = re.sub(r"[^a-z0-9]+", "-", name.lower().encode("ascii", "ignore").decode()).strip("-")
    return s or "agente"


def _preview(run, rows, names=None, per=8, seed=3):
    """What each model would learn from, for the owner to read before anything trains."""
    rnd = random.Random(seed)
    lines = ["# Lo que aprendería cada modelo (muestra)", "",
             "Sólo texto que escribiste tú. Nada de lo que respondieron los agentes.", ""]
    by = collections.defaultdict(list)
    for r in rows:
        by[r["agent"]].append(r)
    for agent, rs in sorted(by.items()):
        lines += ["## %s · %s (%d mensajes tuyos)" % (agent, (names or {}).get(agent) or agent,
                                                     len(rs)), ""]
        for r in rnd.sample(rs, min(per, len(rs))):
            lines.append("- " + r["text"][:300].replace("\n", " / "))
        lines.append("")
    with io.open(os.path.join(run, "preview.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


def _names():
    """Agent display names from Olivaw (the owner calls them by these)."""
    try:
        import sys
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        sys.path.insert(0, os.path.join(here, "src"))
        import intercom  # noqa: PLC0415
        inst = os.path.join(os.environ.get("LOCALAPPDATA", ""), "HermesBridge")
        return {a["slug"]: a.get("name") or a["slug"] for a in intercom.roster(inst)}
    except Exception:  # noqa: BLE001
        return {}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(os.path.expanduser("~"), "Documents",
                                                  "Olivaw Local", "data"))
    a = ap.parse_args()
    run, m = build(a.out, names=_names())
    print(run)
    print(json.dumps(m, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
