"""Resumable Colab GPU runner for CellGraft arXiv robustness suite (64 prompts).

Mirrors pipeline/run_phase1.py with per-task `cell_idx` support using
controls_sample.json["k562"]["cells"][cell_idx]. Resumable via
/content/robustness_results.jsonl.
"""
import gc
import json
import os
import re
import time
import traceback
from pathlib import Path

import numpy as np
import torch
from huggingface_hub import hf_hub_download, snapshot_download
from transformers import AutoModelForCausalLM, AutoTokenizer

MODEL_ID = "google/cellgemma-e4b"
MANIFEST_PATH = Path(os.environ.get("CELLGRAFT_MANIFEST", "/content/manifest_robustness.json"))
OUT_JSONL = Path(os.environ.get("CELLGRAFT_OUT_JSONL", "/content/robustness_results.jsonl"))
OUT_JSON = Path(os.environ.get("CELLGRAFT_OUT_JSON", "/content/robustness_results.json"))
DONE_FLAG = Path("/content/DONE")
FAIL_FLAG = Path("/content/FAILED")

PREAMBLE = (
    "Examine how the single-cell sample, captured in 'Source:', responds "
    "transcriptionally to the perturbation under the stated experimental "
    "conditions. You are given the dataset-wide average prediction in 'Mean "
    "Global prediction:' and you need to predict the residual from that mean "
    "to the true final expression."
)


def load_hf_json(fn):
    with open(hf_hub_download(MODEL_ID, fn), encoding="utf-8") as f:
        return json.load(f)


def top_genes(v, genes, k=1000):
    ranked = [genes[i] for i in np.argsort(v)[::-1] if v[i] > 0]
    return " ".join(ranked[:k])


def build_pert_text(task, kg_sentences):
    mode = task["mode"]
    disp = task["display_name"]
    src = task.get("kg_source_gene")
    if mode == "empty":
        return f"Gene knockdown: {disp}"
    if mode == "full":
        return f"Gene knockdown: {kg_sentences[src].strip()}"
    if mode in ("full_blind", "swap_full"):
        raw = kg_sentences[src].strip()
        replaced = re.sub(rf"\b{re.escape(src)}\b", disp, raw)
        return f"Gene knockdown: {replaced}"
    if mode == "random_star":
        lines = [disp] + [f"{disp} functional {n}" for n in task["included_nbrs"]]
        return "Gene knockdown: " + "\n".join(lines)
    if mode == "induced_subset":
        keep = set(task["included_nbrs"]) | {src}
        out_lines = [disp]
        for l in kg_sentences[src].strip().splitlines()[1:]:
            p = l.split()
            if len(p) == 3 and p[1] == "functional" and p[0] in keep and p[2] in keep:
                a = disp if p[0] == src else p[0]
                b = disp if p[2] == src else p[2]
                out_lines.append(f"{a} functional {b}")
        return "Gene knockdown: " + "\n".join(out_lines)
    raise ValueError(f"Unknown mode: {mode}")


def parse_genes(text):
    seen, up, dn = set(), [], []
    for t in text.split():
        if t.startswith("+"):
            g = t[1:].upper()
            if g and g not in seen:
                seen.add(g)
                up.append(g)
        elif t.startswith("-"):
            g = t[1:].upper()
            if g and g not in seen:
                seen.add(g)
                dn.append(g)
    return up, dn


def main():
    for f in (DONE_FLAG, FAIL_FLAG):
        if f.exists():
            f.unlink()

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    tasks = manifest["tasks"]

    completed = {}
    if OUT_JSONL.exists():
        for line in OUT_JSONL.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rec = json.loads(line)
                completed[rec["run_id"]] = rec
    pending = [t for t in tasks if t["run_id"] not in completed]
    print(f"Manifest: {len(tasks)} total | {len(completed)} already done | {len(pending)} remaining", flush=True)

    if not pending:
        ordered = [completed[t["run_id"]] for t in tasks if t["run_id"] in completed]
        OUT_JSON.write_text(json.dumps(ordered), encoding="utf-8")
        DONE_FLAG.write_text(str(len(ordered)), encoding="utf-8")
        print("All tasks already complete!", flush=True)
        return

    t0 = time.time()
    print("Downloading CellGemma weights...", flush=True)
    snapshot_download(
        MODEL_ID,
        allow_patterns=["*.json", "model*.safetensors", "tokenizer*", "decoders/k562/*"],
    )
    print(f"Downloaded in {time.time() - t0:.1f}s", flush=True)

    t1 = time.time()
    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID)
    tokenizer.padding_side = "left"
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token_id = tokenizer.eos_token_id
    model = AutoModelForCausalLM.from_pretrained(
        MODEL_ID, device_map="auto", dtype=torch.bfloat16
    ).eval()
    print(f"Loaded in {time.time() - t1:.1f}s | VRAM: {torch.cuda.memory_allocated()/1e9:.2f} GB", flush=True)

    controls_all = load_hf_json("controls_sample.json")
    kg_sentences = load_hf_json("kg_sentences.json")
    k562_md = {k.upper(): float(v) for k, v in load_hf_json("decoders/k562/mean_delta_global.json").items()}
    k562_genes = [g.upper() for g in controls_all["k562"]["genes"]]
    md_vec = np.array([k562_md[g] for g in k562_genes], dtype=np.float32)

    needed_cells = sorted({int(t.get("cell_idx", 0)) for t in pending})
    cell_context = {}
    for cidx in needed_cells:
        cell_obj = controls_all["k562"]["cells"][cidx]
        ctrl = np.array(cell_obj["expression"], dtype=np.float32)
        base = np.maximum(0.0, ctrl + md_vec)
        cell_context[cidx] = (
            top_genes(ctrl, k562_genes),
            top_genes(base, k562_genes),
            cell_obj.get("cell_id"),
        )
    print(f"Prepared {len(cell_context)} K562 control cells: {needed_cells}", flush=True)

    def build_prompt(task):
        cidx = int(task.get("cell_idx", 0))
        src_str, base_str, _ = cell_context[cidx]
        pert = build_pert_text(task, kg_sentences)
        p = (
            f"{PREAMBLE}\n\n{pert}\n\n"
            f"Source: {src_str}\n\n"
            f"Mean Global prediction: {base_str}\n"
            "Target: "
        )
        return f"<bos><|turn>user\n{p}<turn|>\n<|turn>model\n"

    # Sort pending by approximate prompt length (n_edges) so padding overhead is minimal
    pending.sort(key=lambda t: (t.get("n_edges", 0), int(t.get("cell_idx", 0))))

    vram_gb = torch.cuda.get_device_properties(0).total_memory / 1e9
    gpu_name = torch.cuda.get_device_name(0)
    cur_bs = 16 if vram_gb >= 70 else (10 if vram_gb >= 38 else 4)
    eot_id = tokenizer.convert_tokens_to_ids("<turn|>")

    print(f"GPU: {gpu_name} ({vram_gb:.1f} GB) | Running {len(pending)} pending prompts (bs={cur_bs})...", flush=True)

    t_run = time.time()
    i = 0
    bnum = 0
    while i < len(pending):
        chunk = pending[i : i + cur_bs]
        bnum += 1
        tb = time.time()
        try:
            prompts = [build_prompt(t) for t in chunk]
            inp = tokenizer(prompts, return_tensors="pt", padding=True, add_special_tokens=False).to(model.device)
            in_len = int(inp["input_ids"].shape[1])
            with torch.no_grad():
                outs = model.generate(
                    **inp,
                    max_new_tokens=384,
                    do_sample=False,
                    pad_token_id=tokenizer.pad_token_id,
                    eos_token_id=[tokenizer.eos_token_id, eot_id],
                )
            recs = []
            for j, task in enumerate(chunk):
                txt = tokenizer.decode(outs[j, in_len:], skip_special_tokens=True).strip()
                up, dn = parse_genes(txt)
                cidx = int(task.get("cell_idx", 0))
                rec = dict(task)
                rec["cell_idx"] = cidx
                rec["cell_id"] = cell_context[cidx][2]
                rec["up"] = up
                rec["dn"] = dn
                rec["n_tokens"] = len(txt.split())
                rec["in_tokens"] = in_len
                recs.append(rec)
                completed[rec["run_id"]] = rec
            with open(OUT_JSONL, "a", encoding="utf-8") as jf:
                for rec in recs:
                    jf.write(json.dumps(rec) + "\n")
                jf.flush()
                os.fsync(jf.fileno())
            del inp, outs
            torch.cuda.empty_cache()
            peak_gb = torch.cuda.max_memory_allocated() / 1e9
            done_total = len(completed)
            print(
                f"  [Batch {bnum}] {done_total}/{len(tasks)} (+{len(chunk)}, bs={len(chunk)}, in_tok={in_len}) "
                f"in {time.time()-tb:.1f}s | peakVRAM={peak_gb:.2f}GB",
                flush=True,
            )
            i += len(chunk)
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            gc.collect()
            if cur_bs > 1:
                cur_bs = max(1, cur_bs // 2)
                print(f"  OOM -> dropping batch size to {cur_bs} and retrying...", flush=True)
            else:
                raise

    ordered = [completed[t["run_id"]] for t in tasks if t["run_id"] in completed]
    OUT_JSON.write_text(json.dumps(ordered), encoding="utf-8")
    print(f"ALL DONE ({len(ordered)}/{len(tasks)}) in {(time.time()-t_run)/60:.1f} min", flush=True)
    DONE_FLAG.write_text(str(len(ordered)), encoding="utf-8")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        tb_txt = traceback.format_exc()
        print(tb_txt, flush=True)
        FAIL_FLAG.write_text(tb_txt, encoding="utf-8")
        raise
