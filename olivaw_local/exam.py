# -*- coding: utf-8 -*-
r"""Olivaw Local, phase 3: the exam - written before anything is trained.

Every candidate is scored on the SAME held-out messages (each agent's most recent
conversations, never trained on), and a fine-tuned model only counts as an improvement if
it beats:

  * the "always the most common answer" baseline - the floor any model must clear;
  * a classic word-count classifier (TF-IDF + logistic regression) - cheap, instant, no
    graphics card. If the fine-tuned model cannot beat THIS, the honest conclusion is to
    use this instead;
  * the base model with no training - otherwise the training did nothing.

Tasks:
  routing        - which agent the owner wrote this to (accuracy, macro-F1 per agent)
  next_request   - how predictable the owner's next request to THIS agent is, given their
                   previous ones (average loss per token on the exam targets; lower is better)

Run (baselines only, no GPU needed):
    python -m olivaw_local.exam <dataset dir>
"""

import collections
import io
import json
import os
import sys


def load(path):
    with io.open(path, encoding="utf-8") as fh:
        return [json.loads(l) for l in fh if l.strip()]


def scores(gold, pred):
    """accuracy, macro-F1 and per-label F1 - macro so a model cannot win by always
    answering the main agent."""
    labels = sorted(set(gold))
    acc = sum(g == p for g, p in zip(gold, pred)) / float(len(gold) or 1)
    per = {}
    for lab in labels:
        tp = sum(g == lab and p == lab for g, p in zip(gold, pred))
        fp = sum(g != lab and p == lab for g, p in zip(gold, pred))
        fn = sum(g == lab and p != lab for g, p in zip(gold, pred))
        prec = tp / float(tp + fp) if tp + fp else 0.0
        rec = tp / float(tp + fn) if tp + fn else 0.0
        per[lab] = round(2 * prec * rec / (prec + rec), 3) if prec + rec else 0.0
    return {"n": len(gold), "accuracy": round(acc, 3),
            "macro_f1": round(sum(per.values()) / float(len(per) or 1), 3), "f1": per}


def routing_baselines(ds):
    train = load(os.path.join(ds, "routing.train.jsonl"))
    exam = load(os.path.join(ds, "routing.exam.jsonl"))
    gold = [r["label"] for r in exam]
    out = {}
    common = collections.Counter(r["label"] for r in train).most_common(1)[0][0]
    out["majority"] = scores(gold, [common] * len(gold))
    try:
        from sklearn.feature_extraction.text import TfidfVectorizer
        from sklearn.linear_model import LogisticRegression
        from sklearn.pipeline import make_pipeline
        clf = make_pipeline(TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True),
                            LogisticRegression(max_iter=2000, class_weight="balanced"))
        clf.fit([r["text"] for r in train], [r["label"] for r in train])
        out["tfidf_logreg"] = scores(gold, list(clf.predict([r["text"] for r in exam])))
    except ImportError:
        out["tfidf_logreg"] = {"skipped": "scikit-learn not installed"}
    return out


def save(ds, name, result):
    path = os.path.join(ds, "exam_results.json")
    try:
        with io.open(path, encoding="utf-8") as fh:
            allr = json.load(fh)
    except (OSError, ValueError):
        allr = {}
    allr[name] = result
    with io.open(path, "w", encoding="utf-8") as fh:
        json.dump(allr, fh, ensure_ascii=False, indent=1)
    return path


def main():
    ds = sys.argv[1]
    res = routing_baselines(ds)
    print(json.dumps(res, ensure_ascii=False, indent=1))
    for k, v in res.items():
        save(ds, "routing." + k, v)


if __name__ == "__main__":
    main()
