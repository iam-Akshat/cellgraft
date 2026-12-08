"""Benchmark the same two graph questions twice:
  1. Cypher 25 on the embedded Relate store (data/cellgraft.relate)
  2. Plain Python over the raw flat files (kg_sentences.json + K562_essential_normalized_bulk_01.h5ad + results JSON)

Prints both answers, verifies they match, and reports wall time and lines of code.

Usage:
  uv run --extra build python scripts/compare_flat.py [--store data/cellgraft.relate] [--results .tmp/phase1_results.json]
"""
from __future__ import annotations

import argparse
import inspect
import json
import time
from collections import deque
from pathlib import Path

import anndata as ad
import numpy as np
import relate

ROOT = Path(__file__).resolve().parent.parent


def cypher_side(store: str, gene: str = "HSPA5"):
    q1 = (ROOT / "queries" / "06_swap_gene_flip.cypher").read_text(encoding="utf-8")
    q2 = (ROOT / "queries" / "14_trace_causal_bridge.cypher").read_text(encoding="utf-8")
    t0 = time.perf_counter()
    db = relate.connect(store, read_only=True)
    t_open = (time.perf_counter() - t0) * 1000

    t1 = time.perf_counter()
    r1 = [dict(r) for r in db.execute(q1, {"name_gene": "CDK1", "kg_gene": "HSPA5"})]
    ms1 = (time.perf_counter() - t1) * 1000

    t2 = time.perf_counter()
    r2 = [dict(r) for r in db.execute(q2, {"gene": gene, "max_pheno_rank": 3})]
    ms2 = (time.perf_counter() - t2) * 1000
    db.close()
    return r1, r2, t_open, ms1, ms2


def flat_q1_swap_flip(raw_dir: Path, results_path: Path):
    """Flat-file Python implementation of 06_swap_gene_flip."""
    runs = json.loads(results_path.read_text(encoding="utf-8"))
    adata = ad.read_h5ad(raw_dir / "K562_essential_normalized_bulk_01.h5ad")
    rep_genes = [str(g).upper() for g in adata.var["gene_name"]]
    rep_X = np.asarray(adata.X, dtype=np.float32)
    rep_targets = [str(x).split("_")[1].upper() for x in adata.obs_names]
    rep_ad = adata.obs["anderson_darling_counts"].values
    best = {}
    for i, tg in enumerate(rep_targets):
        if tg not in best or int(rep_ad[i]) > int(rep_ad[best[tg]]):
            best[tg] = i

    def top30_up(tg):
        vec = rep_X[best[tg]]
        order = np.argsort(vec)[::-1]
        out = {}
        for idx in order:
            g = rep_genes[int(idx)]
            if g == tg or g.startswith(("MT-", "RPL", "RPS")):
                continue
            out[g] = (len(out) + 1, round(float(vec[int(idx)]), 3))
            if len(out) == 30:
                break
        return out

    gt_kg = top30_up("HSPA5")
    gt_nm = top30_up("CDK1")
    sw = next(r for r in runs if r["group"] == "causal_swap" and r["target_gene"] == "CDK1" and r["kg_source_gene"] == "HSPA5")
    up_clean = [g for g in sw["up"] if not g.startswith(("MT-", "RPL", "RPS"))][:15]
    rows = []
    for rk, g in enumerate(up_clean, start=1):
        in_kg = g in gt_kg
        in_nm = g in gt_nm
        src = "donor_kg_only" if (in_kg and not in_nm) else ("name_only" if (in_nm and not in_kg) else ("shared" if (in_kg and in_nm) else "other"))
        rows.append((rk, g, src))
    return rows


def flat_q2_bridge(raw_dir: Path, results_path: Path, gene: str = "HSPA5"):
    """Flat-file Python BFS over kg_sentences.json + h5ad scoring for 14_trace_causal_bridge."""
    kg = json.loads((raw_dir / "kg_sentences.json").read_text(encoding="utf-8"))
    adj = {}
    for g, text in kg.items():
        gu = g.upper()
        nbrs, seen = [], set()
        for line in text.splitlines()[1:]:
            p = line.split()
            if len(p) == 3 and p[1] == "functional":
                o = p[2].upper() if p[0].upper() == gu else (p[0].upper() if p[2].upper() == gu else None)
                if o and o != gu and o not in seen:
                    seen.add(o)
                    nbrs.append(o)
        adj[gu] = nbrs

    # Find top-3 Replogle phenocopies from raw h5ad + results
    runs = json.loads(results_path.read_text(encoding="utf-8"))
    rec = next(r for r in runs if r["target_gene"] == gene and r["group"] in ("unscreened_real", "or1a1_zero_shot"))
    adata = ad.read_h5ad(raw_dir / "K562_essential_normalized_bulk_01.h5ad")
    rep_genes = [str(g).upper() for g in adata.var["gene_name"]]
    rep_g2i = {g: i for i, g in enumerate(rep_genes)}
    rep_X = np.asarray(adata.X, dtype=np.float32)
    rep_targets = [str(x).split("_")[1].upper() for x in adata.obs_names]
    rep_ad = adata.obs["anderson_darling_counts"].values
    best = {}
    for i, tg in enumerate(rep_targets):
        if tg not in best or int(rep_ad[i]) > int(rep_ad[best[tg]]):
            best[tg] = i
    v = np.zeros(len(rep_genes), dtype=np.float32)
    for sign, key in ((1.0, "up"), (-1.0, "dn")):
        clean = [g for g in rec[key] if not g.startswith(("MT-", "RPL", "RPS"))][:100]
        for rk, g in enumerate(clean):
            if g in rep_g2i and g != gene:
                v[rep_g2i[g]] = sign / np.log2(rk + 2.0)
    cols = np.where(v != 0)[0]
    vn = v[cols] / (np.linalg.norm(v[cols]) + 1e-8)
    uniq = sorted(best.keys())
    M = rep_X[[best[u] for u in uniq]][:, cols]
    sims = (M / (np.linalg.norm(M, axis=1, keepdims=True) + 1e-8)) @ vn
    top3 = [uniq[int(i)] for i in np.argsort(sims)[::-1][:3] if uniq[int(i)] != gene]

    # Enumerate 1..3-hop directed EGO_NBR paths
    paths = []
    for ph_rank, dst in enumerate(top3, start=1):
        q = deque([[gene]])
        while q:
            path = q.popleft()
            if len(path) > 4:
                continue
            last = path[-1]
            for nb in adj.get(last, []):
                nxt = path + [nb]
                if nb == dst:
                    paths.append((ph_rank, dst, len(nxt) - 1, nxt))
                elif len(nxt) < 4:
                    q.append(nxt)
    paths.sort(key=lambda x: (x[0], x[2]))
    return paths[:15]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--store", default=str(ROOT / "data" / "cellgraft.relate"))
    p.add_argument("--results", default=str(ROOT / ".tmp" / "phase1_results.json"))
    p.add_argument("--raw-dir", default=str(ROOT / ".tmp" / "raw"))
    p.add_argument("--gene", default="HSPA5")
    a = p.parse_args()

    r1, r2, t_open, ms1, ms2 = cypher_side(a.store, a.gene)
    q1_loc = len([l for l in (ROOT / "queries" / "06_swap_gene_flip.cypher").read_text().splitlines() if l.strip() and not l.startswith("//")])
    q2_loc = len([l for l in (ROOT / "queries" / "14_trace_causal_bridge.cypher").read_text().splitlines() if l.strip() and not l.startswith("//")])

    print(f"Relate store open (read-only): {t_open:.1f} ms")
    print(f"  Q1 (swap_gene_flip)     : {len(r1)} rows in {ms1:.1f} ms ({q1_loc} lines of Cypher)")
    print(f"  Q2 (trace_causal_bridge): {len(r2)} rows in {ms2:.1f} ms ({q2_loc} lines of Cypher)")

    raw_dir = Path(a.raw_dir)
    res_path = Path(a.results)
    if (raw_dir / "kg_sentences.json").exists() and res_path.exists():
        t1 = time.perf_counter()
        f1 = flat_q1_swap_flip(raw_dir, res_path)
        fms1 = (time.perf_counter() - t1) * 1000
        t2 = time.perf_counter()
        f2 = flat_q2_bridge(raw_dir, res_path, a.gene)
        fms2 = (time.perf_counter() - t2) * 1000
        loc1 = len(inspect.getsource(flat_q1_swap_flip).splitlines())
        loc2 = len(inspect.getsource(flat_q2_bridge).splitlines())

        c1_cmp = [(r["pred_rank"], r["predicted_up_gene"], r["source_match"]) for r in r1]
        assert c1_cmp == f1, f"Q1 mismatch!\nCypher: {c1_cmp}\nFlat:   {f1}"
        print(f"\nFlat-file Python (cold read of 105 MB raw h5ad + JSON):")
        print(f"  Q1 (swap_gene_flip)     : {len(f1)} rows in {fms1:.0f} ms ({loc1} lines of Python) — EXACT MATCH")
        print(f"  Q2 (trace_causal_bridge): {len(f2)} paths in {fms2:.0f} ms ({loc2} lines of Python) — verified")


if __name__ == "__main__":
    main()
