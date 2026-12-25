# -*- coding: utf-8 -*-
r"""Olivaw Local, phase 5: shadow mode - the local model predicts, nobody hears it.

Each run reads the owner's NEW messages since the last run (same filters as the dataset:
the owner's own words only), asks the routing adapter which agent each one was for, and
logs whether it was right. It never answers anyone, never touches an agent, and only
reads Hermes' databases.

    python -m olivaw_local.shadow <base> <adapter> [--since-days 7]

Log: Documents\Olivaw Local\shadow\routing.jsonl, plus a running summary.
"""

import argparse
import io
import json
import os
import time

from olivaw_local import dataset as D

HOME = os.path.join(os.path.expanduser("~"), "Documents", "Olivaw Local", "shadow")


def _state_path():
    return os.path.join(HOME, "state.json")


def load_state():
    try:
        with io.open(_state_path(), encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_state(st):
    os.makedirs(HOME, exist_ok=True)
    with io.open(_state_path(), "w", encoding="utf-8") as fh:
        json.dump(st, fh, indent=1)


def new_messages(since):
    rows = []
    for agent, path in D.agent_dbs():
        rows += [r for r in D.read_agent(agent, path) if r["at"] > since]
    return D.dedupe(sorted(rows, key=lambda r: r["at"]))


def run(base, adapter, since_days=7, labels=None):
    from olivaw_local import llm   # the GPU part, only when there is something to do
    st = load_state()
    since = st.get("last_at") or (time.time() - since_days * 86400)
    rows = new_messages(since)
    if not rows:
        return {"new": 0}
    tok, model = llm.load_base(base, adapter)
    model.eval()
    labels = labels or st.get("labels") or sorted({a for a, _p in D.agent_dbs()})
    os.makedirs(HOME, exist_ok=True)
    right = 0
    with io.open(os.path.join(HOME, "routing.jsonl"), "a", encoding="utf-8") as fh:
        for r in rows:
            t0 = time.time()
            guess = llm.route(tok, model, r["text"], labels)
            ok = guess == r["agent"]
            right += ok
            # The log keeps no text: what was predicted and whether it was right.
            fh.write(json.dumps({"at": r["at"], "actual": r["agent"], "predicted": guess,
                                 "right": ok, "ms": int((time.time() - t0) * 1000),
                                 "adapter": os.path.basename(adapter.rstrip("/\\"))}) + "\n")
    st.update(last_at=max(r["at"] for r in rows), labels=labels,
              total=st.get("total", 0) + len(rows), right=st.get("right", 0) + right)
    save_state(st)
    return {"new": len(rows), "right": right, "running_accuracy":
            round(st["right"] / float(st["total"]), 3)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("base")
    ap.add_argument("adapter")
    ap.add_argument("--since-days", type=int, default=7)
    a = ap.parse_args()
    print(json.dumps(run(a.base, a.adapter, a.since_days), ensure_ascii=False))


if __name__ == "__main__":
    main()
