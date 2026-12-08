"""Build compact reference assets for the CellGraft Live Edgetic Simulator on Modal.

Writes `.tmp/modal_assets/`:
  - controls_sample.json   copied from .tmp/raw (5 K562 control cells used for prompts)
  - kg_sentences.json      copied from .tmp/raw (19,881 human genes x top-20 induced STRING ego-subgraphs)
  - replogle_k562_ref.npz  pure-numpy scoring reference:
        X               float16 [2058 targets x 8563 measured genes] (best-AD row per target,
                        exactly as scripts/build_store.py deduplicates)
        target_genes    [2058]  sorted unique Replogle K562 knockdown targets
        measured_genes  [8563]  Replogle measured gene symbols (upper-case)
        null_vecs       float32 [5 x 8563] rank-weighted vectors of the empty-OR1A1 null prompt
                        for K562 control cell_idx = 0..4 (phase1 ctrl_empty__OR1A1 + robustness
                        r3__cell{c}__ctrl_empty__OR1A1)
        k562_genes      K562 control gene symbols, k562_expr  float32 mean control expression

Modal then scores any live CellGemma prediction against all 2,058 wet-lab targets plus the
cell-matched null prior (cos_vs_null, kg_specificity = 1 - max(0, cos_vs_null)) with numpy only.

Usage:
  uv run --extra build python scripts/prepare_modal_assets.py \\
      --raw-dir .tmp/raw --phase1 .tmp/phase1_results.json \\
      --robustness .tmp/robustness_results.json --out .tmp/modal_assets
"""
from __future__ import annotations

import argparse
import json
import shutil
import time
from pathlib import Path

import anndata as ad
import numpy as np


def is_hk(g: str) -> bool:
    return g.startswith(("MT-", "RPL", "RPS"))


def load_runs(path: Path) -> dict[str, dict]:
    txt = path.read_text(encoding="utf-8").strip()
    runs = json.loads(txt) if txt.startswith("[") else [json.loads(l) for l in txt.splitlines() if l.strip()]
    return {r["run_id"]: r for r in runs}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--raw-dir", default=".tmp/raw")
    p.add_argument("--phase1", default=".tmp/phase1_results.json")
    p.add_argument("--robustness", default=".tmp/robustness_results.json")
    p.add_argument("--out", default=".tmp/modal_assets")
    args = p.parse_args()

    t0 = time.time()
    raw = Path(args.raw_dir)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    # Replogle K562 ground truth, deduplicated exactly like scripts/build_store.py
    adata = ad.read_h5ad(raw / "K562_essential_normalized_bulk_01.h5ad")
    rep_genes = [str(g).upper() for g in adata.var["gene_name"]]
    rep_g2i = {g: i for i, g in enumerate(rep_genes)}
    rep_X = np.asarray(adata.X, dtype=np.float32)
    rep_targets = [str(x).split("_")[1].upper() for x in adata.obs_names]
    rep_ad = adata.obs["anderson_darling_counts"].values
    best: dict[str, int] = {}
    for i, tg in enumerate(rep_targets):
        if tg not in best or int(rep_ad[i]) > int(rep_ad[best[tg]]):
            best[tg] = i
    targets = sorted(best)
    X = rep_X[np.array([best[t] for t in targets], dtype=np.int64)]
    print(f"Replogle K562: {len(targets)} targets x {len(rep_genes)} measured genes")

    def to_rank_vec(rec: dict) -> np.ndarray:
        v = np.zeros(len(rep_genes), dtype=np.float32)
        up = [g for g in rec.get("up", []) if not is_hk(g)][:100]
        dn = [g for g in rec.get("dn", []) if not is_hk(g)][:100]
        for rank, g in enumerate(up):
            if g in rep_g2i:
                v[rep_g2i[g]] = 1.0 / np.log2(rank + 2.0)
        for rank, g in enumerate(dn):
            if g in rep_g2i:
                v[rep_g2i[g]] = -1.0 / np.log2(rank + 2.0)
        return v

    p1 = load_runs(Path(args.phase1))
    rob = load_runs(Path(args.robustness))
    null_recs = [p1["ctrl_empty__OR1A1"]] + [rob[f"r3__cell{c}__ctrl_empty__OR1A1"] for c in (1, 2, 3, 4)]
    null_vecs = np.stack([to_rank_vec(r) for r in null_recs]).astype(np.float32)
    print(f"Null priors: {null_vecs.shape} (nnz per cell: {[int((v != 0).sum()) for v in null_vecs]})")

    ctrl = json.load(open(raw / "controls_sample.json", encoding="utf-8"))
    k562_genes = [g.upper() for g in ctrl["k562"]["genes"]]
    k562_expr = np.mean([c["expression"] for c in ctrl["k562"]["cells"]], axis=0).astype(np.float32)
    print(f"K562 controls: {len(ctrl['k562']['cells'])} cells x {len(k562_genes)} genes")

    np.savez_compressed(
        out / "replogle_k562_ref.npz",
        X=X.astype(np.float16),
        target_genes=np.array(targets),
        measured_genes=np.array(rep_genes),
        null_vecs=null_vecs,
        k562_genes=np.array(k562_genes),
        k562_expr=k562_expr,
    )
    for fn in ("controls_sample.json", "kg_sentences.json"):
        shutil.copyfile(raw / fn, out / fn)

    # Sanity: float16 scoring reproduces the float32 reference ranking for the HSPA5 snip surgery
    rec = p1["surgery__HSPA5__drop_upr_sensors"]
    v = to_rank_vec(rec)
    v[rep_g2i["HSPA5"]] = 0.0
    cols = np.where(v != 0)[0]
    vn = v[cols] / (np.linalg.norm(v[cols]) + 1e-8)
    for name, M in (("float32", X), ("float16", X.astype(np.float16).astype(np.float32))):
        Mc = M[:, cols]
        sims = (Mc / (np.linalg.norm(Mc, axis=1, keepdims=True) + 1e-8)) @ vn
        order = np.argsort(sims)[::-1]
        rank = int(np.where(np.array(targets)[order] == "HSPA5")[0][0]) + 1
        print(f"  check {name}: HSPA5 snip-3 surgery -> direct_rank #{rank}, cos {sims[targets.index('HSPA5')]:+.4f}")

    for f in sorted(out.iterdir()):
        print(f"  {f.name:28s} {f.stat().st_size / 1e6:8.2f} MB")
    print(f"Done in {time.time() - t0:.1f}s -> {out}")


if __name__ == "__main__":
    main()
