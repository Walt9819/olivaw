# -*- coding: utf-8 -*-
r"""Olivaw Local, phases 2 and 4: one base model, small LoRA adapters per task and agent.

Runs in its own environment (Documents\Olivaw Local\venv: torch + transformers + peft +
bitsandbytes), never in Olivaw's. Sized for this machine: a 3-4B model in 4-bit (QLoRA)
on a 12 GB card with only 8 GB of system memory, so batches are one example with
gradient accumulation and checkpointing on.

The model only ever sees the owner's words (dataset.py). Prompts are in Spanish because
the owner writes in Spanish; the agent list in the routing prompt is slugs only - the
base model is not told what each agent is for, which is the point: that has to be learned
from how the owner uses them.

    python -m olivaw_local.llm train-routing <dataset> <base> <out>
    python -m olivaw_local.llm train-voice   <dataset> <base> <out> <agent|shared>
    python -m olivaw_local.llm eval-routing  <dataset> <base> [adapter]
    python -m olivaw_local.llm eval-voice    <dataset> <base> <agent> [adapter]
"""

import json
import math
import os
import random
import sys
import time

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

from olivaw_local.exam import load, save, scores

MAX_LEN = 320          # the card is shared with the desktop; 384 hit its limit twice
SMALL_AGENTS_MIN = 150          # below this many training examples, an agent uses "shared"


def routing_prompt(text, labels):
    return ("Walt usa varios agentes: %s.\n¿A cuál le escribió este mensaje?\n\nMensaje: %s\n"
            "Agente:" % (", ".join(labels), text[:1200]))


def voice_prompt(agent, context):
    prev = "\n".join("- " + c[:500] for c in context)
    return ("Conversación de Walt con su agente %s. Sus mensajes anteriores:\n%s\n"
            "Siguiente mensaje de Walt:" % (agent, prev))


def load_base(base, adapter=None, train=False):
    tok = AutoTokenizer.from_pretrained(base)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    # A checkpoint saved already in 4-bit (e.g. unsloth/*-bnb-4bit) carries its own
    # quantization config. Those are what this machine uses: with 8 GB of RAM and the
    # agents running, mapping a full 6-8 GB model ran Windows out of virtual memory
    # ("paging file is too small", os error 1455); the 4-bit file is ~2-3 GB.
    with open(os.path.join(base, "config.json"), encoding="utf-8") as fh:
        prequant = "quantization_config" in json.load(fh)
    kw = {} if prequant else {"quantization_config": BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16,
        bnb_4bit_use_double_quant=True)}
    model = AutoModelForCausalLM.from_pretrained(base, device_map={"": 0}, dtype=torch.float16,
                                                 low_cpu_mem_usage=True, **kw)
    from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
    if adapter:
        model = PeftModel.from_pretrained(model, adapter, is_trainable=train)
    elif train:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
        model = get_peft_model(model, LoraConfig(
            r=16, lora_alpha=32, lora_dropout=0.05, task_type="CAUSAL_LM",
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj",
                            "down_proj"]))
    model.config.use_cache = not train
    return tok, model


def encode(tok, prompt, target):
    """Input ids with the loss only on the target: the model is graded on what Walt wrote,
    not on our prompt."""
    p = tok(prompt, add_special_tokens=False)["input_ids"]
    t = tok(" " + target + tok.eos_token, add_special_tokens=False)["input_ids"]
    ids = (p + t)[-MAX_LEN:]
    labels = ([-100] * len(p) + t)[-MAX_LEN:]
    return ids, labels


def train_lora(tok, model, pairs, out, epochs=2, lr=2e-4, accum=8, log=print, seed=7):
    random.Random(seed).shuffle(pairs)
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr)
    steps = max(1, (len(pairs) * epochs) // accum)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, (s + 1) / 10) *
                                              max(0.05, 1 - s / float(steps)))
    model.train()
    t0, step, running, skipped = time.time(), 0, [], 0
    for ep in range(epochs):
        for i, (prompt, target) in enumerate(pairs):
            ids, labels = encode(tok, prompt, target)
            x = torch.tensor([ids], device=model.device)
            y = torch.tensor([labels], device=model.device)
            # The card is shared with the desktop (Chrome, Teams...). One long example can
            # tip it over: skip that one, free the memory, keep training - a whole run
            # lost to a single message was how Heraldo's first try ended.
            try:
                loss = model(input_ids=x, labels=y).loss / accum
                loss.backward()
            except (torch.OutOfMemoryError, RuntimeError) as e:
                # Out of memory comes as OutOfMemoryError OR as a CUDA "AcceleratorError"
                # (a RuntimeError) - the second one cost a whole run two steps from the end.
                if "out of memory" not in str(e).lower():
                    raise
                skipped += 1
                del x, y
                model.zero_grad(set_to_none=True)
                torch.cuda.empty_cache()
                continue
            running.append(loss.item() * accum)
            if (i + 1) % accum == 0:
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                step += 1
                if step % 50 == 0:
                    model.save_pretrained(out)      # a crash never costs the whole run
                if step % 10 == 0:
                    log("epoch %d step %d/%d loss %.3f (%.0fs)" % (
                        ep + 1, step, steps, sum(running[-80:]) / len(running[-80:]),
                        time.time() - t0))
    model.save_pretrained(out)
    tok.save_pretrained(out)
    with open(os.path.join(out, "olivaw_train.json"), "w", encoding="utf-8") as fh:
        json.dump({"examples": len(pairs), "skipped_out_of_memory": skipped, "epochs": epochs,
                   "lr": lr, "seconds":
                   round(time.time() - t0), "final_loss": sum(running[-80:]) / max(1, len(running[-80:]))},
                  fh, indent=1)
    return out


@torch.no_grad()
def target_loss(tok, model, prompt, target):
    ids, labels = encode(tok, prompt, target)
    out = model(input_ids=torch.tensor([ids], device=model.device),
                labels=torch.tensor([labels], device=model.device))
    n = sum(1 for l in labels if l != -100)
    return out.loss.item(), n


@torch.no_grad()
def route(tok, model, text, labels):
    """The label the model finds most likely - scored, not generated, so the answer is
    always one of the agents and a chatty base model is judged fairly."""
    prompt = routing_prompt(text, labels)
    best, best_l = None, None
    for lab in labels:
        l, _n = target_loss(tok, model, prompt, lab)
        if best_l is None or l < best_l:
            best, best_l = lab, l
    return best


def _labels(ds):
    return sorted({r["label"] for r in load(os.path.join(ds, "routing.train.jsonl"))})


def balance(rows, key, floor=150, seed=7):
    """Repeat the rare labels' examples up to `floor`. First run: the model learned the
    three big agents and never once answered Ábaco or Forja (40 and 83 examples against
    710) - it had simply learned they almost never come up."""
    rnd = random.Random(seed)
    by = {}
    for r in rows:
        by.setdefault(r[key], []).append(r)
    out = list(rows)
    for lab, rs in by.items():
        while sum(1 for x in out if x[key] == lab) < floor:
            out.append(rnd.choice(rs))
    return out


def cmd_train_routing(ds, base, out, balanced="0"):
    labels = _labels(ds)
    rows = load(os.path.join(ds, "routing.train.jsonl"))
    if balanced == "1":
        rows = balance(rows, "label")
    pairs = [(routing_prompt(r["text"], labels), r["label"]) for r in rows]
    tok, model = load_base(base, train=True)
    return train_lora(tok, model, pairs, out)


def voice_file(ds, agent, split):
    return os.path.join(ds, "next_request.%s.%s.jsonl" % (agent, split))


def voice_rows(ds, agent, split):
    """An agent's own rows - or, for "shared", every agent too small to have its own; for
    "all", every agent (the one-adapter-for-everything comparison)."""
    if agent == "all":
        rows = []
        for f in sorted(os.listdir(ds)):
            if f.startswith("next_request.") and f.endswith("." + split + ".jsonl"):
                rows += load(os.path.join(ds, f))
        return rows
    if agent != "shared":
        return load(voice_file(ds, agent, split))
    rows = []
    for f in sorted(os.listdir(ds)):
        if f.startswith("next_request.") and f.endswith(".train.jsonl"):
            a = f.split(".")[1]
            if len(load(os.path.join(ds, f))) < SMALL_AGENTS_MIN:
                p = voice_file(ds, a, split)
                if os.path.exists(p):
                    rows += load(p)
    return rows


def cmd_train_voice(ds, base, out, agent):
    pairs = [(voice_prompt(r["agent"], r["context"]), r["target"])
             for r in voice_rows(ds, agent, "train")]
    tok, model = load_base(base, train=True)
    return train_lora(tok, model, pairs, out)


def cmd_eval_routing(ds, base, adapter=None):
    labels = _labels(ds)
    exam = load(os.path.join(ds, "routing.exam.jsonl"))
    tok, model = load_base(base, adapter)
    model.eval()
    t0 = time.time()
    pred = [route(tok, model, r["text"], labels) for r in exam]
    res = scores([r["label"] for r in exam], pred)
    res["seconds_per_message"] = round((time.time() - t0) / max(1, len(exam)), 3)
    name = "routing.%s%s" % (os.path.basename(base.rstrip("/\\")),
                             ("+" + os.path.basename(adapter.rstrip("/\\"))) if adapter else "")
    save(ds, name, res)
    return name, res


def cmd_eval_voice(ds, base, agent, adapter=None):
    exam = voice_rows(ds, agent, "exam")
    tok, model = load_base(base, adapter)
    model.eval()
    tot, n = 0.0, 0
    for r in exam:
        l, k = target_loss(tok, model, voice_prompt(r["agent"], r["context"]), r["target"])
        tot += l * k
        n += k
    res = {"examples": len(exam), "tokens": n, "loss": round(tot / max(1, n), 4),
           "perplexity": round(math.exp(tot / max(1, n)), 2)}
    name = "voice.%s.%s%s" % (agent, os.path.basename(base.rstrip("/\\")),
                              ("+" + os.path.basename(adapter.rstrip("/\\"))) if adapter else "")
    save(ds, name, res)
    return name, res


def main():
    cmd, args = sys.argv[1], sys.argv[2:]
    fn = {"train-routing": cmd_train_routing, "train-voice": cmd_train_voice,
          "eval-routing": cmd_eval_routing, "eval-voice": cmd_eval_voice}[cmd]
    print(json.dumps(fn(*args), ensure_ascii=False, indent=1, default=str))


if __name__ == "__main__":
    main()
