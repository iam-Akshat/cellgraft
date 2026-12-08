"""Build the embedded Relate directory store (data/cellgraft.relate).

Unites three layers in one Relate graph:
  1. Biological prior graph: 19,881 human Gene nodes + STRING top-20 EGO_NBR edges + Pathway modules.
  2. Experimental ground truth: all 2,058 Replogle 2022 K562 Perturb-seq pseudobulk knockdown profiles
     (GroundTruth nodes + top-30 TRUE_UP / TRUE_DOWN edges).
  3. Causal CellGemma experiments: Run nodes (Real, ZeroShot OR1A1, Causal Swap, Density Curve,
     HSPA5 Branch Surgery, Edge Ablation, Controls, Unscreened Genes) linked to the exact STRING
     neighbors included/dropped, top-40 predicted UP/DOWN genes, and top-10 Replogle PHENOCOPIES.

Usage:
  uv run --extra build python scripts/build_store.py \\
      data/cellgraft.relate .tmp/phase1_results.json --raw-dir .tmp/raw
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import time
from collections import defaultdict
from pathlib import Path

import anndata as ad
import numpy as np
import relate


def is_hk(g: str) -> bool:
    return g.startswith(("MT-", "RPL", "RPS"))


def vec_cos(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    return float(np.dot(a, b) / (na * nb)) if na > 1e-8 and nb > 1e-8 else 0.0


def load_runs(path: Path) -> list[dict]:
    txt = path.read_text(encoding="utf-8").strip()
    if txt.startswith("["):
        return json.loads(txt)
    return [json.loads(line) for line in txt.splitlines() if line.strip()]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("store", help="Output Relate store directory (e.g. data/cellgraft.relate)")
    p.add_argument("results", help="Path to phase1_results.json or .jsonl")
    p.add_argument("--raw-dir", default=".tmp/raw", help="Directory with h5ad, kg_sentences.json, controls_sample.json")
    p.add_argument("--top-true", type=int, default=30, help="Top UP/DOWN non-HK genes per Replogle GroundTruth")
    p.add_argument("--top-pred", type=int, default=40, help="Top UP/DOWN non-HK genes per CellGemma Run")
    p.add_argument("--top-pheno", type=int, default=10, help="Top Replogle phenocopies linked per Run")
    args = p.parse_args()

    t0 = time.time()
    raw_dir = Path(args.raw_dir)
    runs = load_runs(Path(args.results))
    print(f"Loaded {len(runs)} CellGemma runs from {args.results}", flush=True)

    # 1. Load Replogle K562 ground truth
    adata = ad.read_h5ad(raw_dir / "K562_essential_normalized_bulk_01.h5ad")
    rep_genes = [str(g).upper() for g in adata.var["gene_name"]]
    rep_g2i = {g: i for i, g in enumerate(rep_genes)}
    rep_X = np.asarray(adata.X, dtype=np.float32)
    rep_targets = [str(x).split("_")[1].upper() for x in adata.obs_names]
    rep_ad_arr = adata.obs["anderson_darling_counts"].values

    target_best_row: dict[str, int] = {}
    for i, tg in enumerate(rep_targets):
        if tg not in target_best_row or int(rep_ad_arr[i]) > int(rep_ad_arr[target_best_row[tg]]):
            target_best_row[tg] = i
    print(f"Loaded Replogle K562: {len(target_best_row)} unique targets x {len(rep_genes)} measured genes", flush=True)

    # 2. Load controls_sample.json for K562 baseline expression
    ctrl = json.load(open(raw_dir / "controls_sample.json", encoding="utf-8"))
    k562_genes = [g.upper() for g in ctrl["k562"]["genes"]]
    k562_expr_arr = np.mean([c["expression"] for c in ctrl["k562"]["cells"]], axis=0)
    k562_expr = {g: round(float(v), 5) for g, v in zip(k562_genes, k562_expr_arr)}

    # 3. Load STRING ego-subgraphs (kg_sentences.json)
    kg = json.load(open(raw_dir / "kg_sentences.json", encoding="utf-8"))
    string_direct: dict[str, list[str]] = {}
    for g, text in kg.items():
        gu = g.upper()
        nbrs = []
        seen_n = set()
        for line in text.splitlines()[1:]:
            parts = line.split()
            if len(parts) == 3 and parts[1] == "functional":
                a, b = parts[0].upper(), parts[2].upper()
                other = b if a == gu else (a if b == gu else None)
                if other and other != gu and other not in seen_n:
                    seen_n.add(other)
                    nbrs.append(other)
        string_direct[gu] = nbrs
    print(f"Parsed {len(string_direct)} STRING ego-neighborhoods", flush=True)

    # Collect pathway annotations from runs
    gene_pathway: dict[str, str] = {}
    pathway_bench = defaultdict(set)
    pathway_unscr = defaultdict(set)
    for r in runs:
        pw = r.get("pathway")
        tg = (r.get("target_gene") or "").upper()
        if pw and "->" not in pw and pw != "Control" and tg:
            gene_pathway[tg] = pw
            if r["group"] == "real_full":
                pathway_bench[pw].add(tg)
            elif r["group"] == "unscreened_real":
                pathway_unscr[pw].add(tg)

    # Helpers to score every Run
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

    # Deduplicated matrix over the 2,058 unique Replogle targets (best row per target)
    uniq_targets = sorted(target_best_row.keys())
    uniq_rows = np.array([target_best_row[tg] for tg in uniq_targets], dtype=np.int64)
    rep_X_uniq = rep_X[uniq_rows]
    uniq_t2i = {tg: i for i, tg in enumerate(uniq_targets)}

    def score_against_replogle(v: np.ndarray, exclude_genes: set[str] | None = None):
        v = v.copy()
        if exclude_genes:
            for eg in exclude_genes:
                if eg in rep_g2i:
                    v[rep_g2i[eg]] = 0.0
        cols = np.where(v != 0)[0]
        if len(cols) < 3:
            return {}, []
        vn = v[cols] / (np.linalg.norm(v[cols]) + 1e-8)
        M = rep_X_uniq[:, cols]
        Mn = M / (np.linalg.norm(M, axis=1, keepdims=True) + 1e-8)
        sims = Mn @ vn
        order = np.argsort(sims)[::-1]
        ranks = {}
        top_matches = []
        for pos, idx in enumerate(order):
            tg = uniq_targets[int(idx)]
            sc = float(sims[int(idx)])
            ranks[tg] = (pos + 1, sc)
            if pos < args.top_pheno:
                top_matches.append((tg, pos + 1, round(sc, 4)))
        return ranks, top_matches

    # Reference vectors: real_full per gene + OR1A1 empty null prior
    real_vecs: dict[str, np.ndarray] = {}
    null_vec: np.ndarray | None = None
    for r in runs:
        if r["group"] == "real_full":
            real_vecs[r["target_gene"].upper()] = to_rank_vec(r)
        elif r["run_id"] == "ctrl_empty__OR1A1":
            null_vec = to_rank_vec(r)
    if null_vec is None:
        for r in runs:
            if r["group"] == "control_empty":
                null_vec = to_rank_vec(r)
                break

    # Precompute all gene symbols to include in Gene nodes
    all_genes: set[str] = set(string_direct.keys()) | set(uniq_targets) | set(rep_genes)
    for r in runs:
        for k in ("target_gene", "kg_source_gene", "display_name"):
            if r.get(k):
                all_genes.add(r[k].upper())
        for g in r.get("included_nbrs", []) or []:
            all_genes.add(g.upper())
        for g in r.get("dropped_nbrs", []) or []:
            all_genes.add(g.upper())
        for g in (r.get("up", []) or [])[: args.top_pred]:
            all_genes.add(g.upper())
        for g in (r.get("dn", []) or [])[: args.top_pred]:
            all_genes.add(g.upper())

    # Create fresh Relate directory store
    if os.path.exists(args.store):
        shutil.rmtree(args.store) if os.path.isdir(args.store) else os.remove(args.store)
    db = relate.connect(args.store)

    for stmt in [
        "CREATE INDEX gene_symbol FOR (n:Gene) ON (n.symbol)",
        "CREATE INDEX pathway_name FOR (n:Pathway) ON (n.name)",
        "CREATE INDEX gt_target FOR (n:GroundTruth) ON (n.target)",
        "CREATE INDEX run_id FOR (n:Run) ON (n.run_id)",
        "CREATE INDEX run_group FOR (n:Run) ON (n.group)",
    ]:
        db.execute(stmt)

    # Insert Pathway nodes
    all_pws = sorted(set(gene_pathway.values()))
    pw_rows = [
        {
            "name": pw,
            "n_bench": len(pathway_bench[pw]),
            "n_unscr": len(pathway_unscr[pw]),
        }
        for pw in all_pws
    ]
    if pw_rows:
        db.execute(
            "UNWIND $rows AS r CREATE (:Pathway {name:r.name, n_bench_genes:r.n_bench, n_unscreened_genes:r.n_unscr})",
            {"rows": pw_rows},
        )

    # Insert Gene nodes
    gene_rows = []
    for sym in sorted(all_genes):
        nbrs = string_direct.get(sym, [])
        n_rep_nbr = sum(1 for n in nbrs if n in target_best_row and n != sym)
        gene_rows.append(
            {
                "symbol": sym,
                "k562_expr": k562_expr.get(sym),
                "in_rep_t": sym in target_best_row,
                "in_rep_v": sym in rep_g2i,
                "rep_ad": int(rep_ad_arr[target_best_row[sym]]) if sym in target_best_row else None,
                "pathway": gene_pathway.get(sym),
                "n_str": len(nbrs),
                "n_rep_nbr": n_rep_nbr,
                "hk": is_hk(sym),
            }
        )
    for i in range(0, len(gene_rows), 3000):
        db.execute(
            "UNWIND $rows AS r CREATE (:Gene {symbol:r.symbol, k562_expr:r.k562_expr, "
            "in_replogle_targets:r.in_rep_t, in_replogle_var:r.in_rep_v, replogle_ad:r.rep_ad, "
            "pathway:r.pathway, n_string_nbrs:r.n_str, n_rep_nbrs:r.n_rep_nbr, is_housekeeping:r.hk})",
            {"rows": gene_rows[i : i + 3000]},
        )
    print(f"Inserted {len(gene_rows)} Gene nodes ({time.time()-t0:.1f}s)", flush=True)

    # Link Pathway -> Gene
    pw_links = [{"pw": pw, "sym": sym} for sym, pw in gene_pathway.items()]
    if pw_links:
        db.execute(
            "UNWIND $rows AS r MATCH (p:Pathway {name:r.pw}) MATCH (g:Gene {symbol:r.sym}) CREATE (p)-[:CONTAINS]->(g)",
            {"rows": pw_links},
        )

    # Insert STRING EGO_NBR edges (top-20 per gene)
    ego_edges = []
    for sym, nbrs in string_direct.items():
        for rank, nb in enumerate(nbrs, start=1):
            if nb in all_genes:
                ego_edges.append({"s": sym, "t": nb, "rank": rank})
    for i in range(0, len(ego_edges), 10000):
        db.execute(
            "UNWIND $rows AS e MATCH (a:Gene {symbol:e.s}) MATCH (b:Gene {symbol:e.t}) "
            "CREATE (a)-[:EGO_NBR {rank:e.rank}]->(b)",
            {"rows": ego_edges[i : i + 10000]},
        )
    print(f"Inserted {len(ego_edges)} EGO_NBR STRING edges ({time.time()-t0:.1f}s)", flush=True)

    # Insert all 2,058 Replogle K562 GroundTruth nodes + top TRUE_UP / TRUE_DOWN edges
    non_hk_idx = np.array([i for i, g in enumerate(rep_genes) if not is_hk(g)], dtype=np.int64)
    gt_rows = []
    gt_up_edges = []
    gt_dn_edges = []
    for tg in uniq_targets:
        vec = rep_X_uniq[uniq_t2i[tg]]
        ad_c = int(rep_ad_arr[target_best_row[tg]])
        sub = vec[non_hk_idx]
        # Exclude target gene itself from top_up/top_dn display
        up_order = non_hk_idx[np.argsort(sub)[::-1]]
        dn_order = non_hk_idx[np.argsort(sub)]
        top_up_syms, top_dn_syms = [], []
        for idx in up_order:
            gname = rep_genes[int(idx)]
            if gname == tg:
                continue
            z = float(vec[int(idx)])
            if len(top_up_syms) < args.top_true:
                top_up_syms.append(gname)
                gt_up_edges.append({"tg": tg, "g": gname, "rank": len(top_up_syms), "z": round(z, 3)})
            else:
                break
        for idx in dn_order:
            gname = rep_genes[int(idx)]
            if gname == tg:
                continue
            z = float(vec[int(idx)])
            if len(top_dn_syms) < args.top_true:
                top_dn_syms.append(gname)
                gt_dn_edges.append({"tg": tg, "g": gname, "rank": len(top_dn_syms), "z": round(z, 3)})
            else:
                break
        gt_rows.append(
            {
                "target": tg,
                "ad": ad_c,
                "pw": gene_pathway.get(tg),
                "n_up_sig": int(np.sum(vec > 2.0)),
                "n_dn_sig": int(np.sum(vec < -2.0)),
                "top_up": top_up_syms[:8],
                "top_dn": top_dn_syms[:8],
            }
        )

    for i in range(0, len(gt_rows), 1000):
        db.execute(
            "UNWIND $rows AS r MATCH (g:Gene {symbol:r.target}) "
            "CREATE (gt:GroundTruth {target:r.target, ad_count:r.ad, pathway:r.pw, "
            "n_up_sig:r.n_up_sig, n_dn_sig:r.n_dn_sig, top_up:r.top_up, top_dn:r.top_dn})-[:OF_GENE]->(g)",
            {"rows": gt_rows[i : i + 1000]},
        )
    for i in range(0, len(gt_up_edges), 10000):
        db.execute(
            "UNWIND $rows AS e MATCH (gt:GroundTruth {target:e.tg}) MATCH (g:Gene {symbol:e.g}) "
            "CREATE (gt)-[:TRUE_UP {rank:e.rank, z:e.z}]->(g)",
            {"rows": gt_up_edges[i : i + 10000]},
        )
    for i in range(0, len(gt_dn_edges), 10000):
        db.execute(
            "UNWIND $rows AS e MATCH (gt:GroundTruth {target:e.tg}) MATCH (g:Gene {symbol:e.g}) "
            "CREATE (gt)-[:TRUE_DOWN {rank:e.rank, z:e.z}]->(g)",
            {"rows": gt_dn_edges[i : i + 10000]},
        )
    print(f"Inserted {len(gt_rows)} GroundTruth nodes + {len(gt_up_edges)+len(gt_dn_edges)} TRUE_UP/DOWN edges ({time.time()-t0:.1f}s)", flush=True)

    # Score and insert all CellGemma Run nodes & edges
    run_rows = []
    inc_edges = []
    drp_edges = []
    pred_up_edges = []
    pred_dn_edges = []
    pheno_edges = []

    for r in runs:
        rid = r["run_id"]
        tg = (r.get("target_gene") or "").upper()
        kg_src = (r.get("kg_source_gene") or "").upper() or None
        disp = (r.get("display_name") or "").upper()
        grp = r["group"]

        v = to_rank_vec(r)
        eval_gene = kg_src if grp == "causal_swap" else tg
        excl = {x for x in (tg, kg_src) if x}
        ranks, top_matches = score_against_replogle(v, exclude_genes=excl)

        cos_truth = None
        direct_rank = None
        hop1_rank = None
        if eval_gene and eval_gene in ranks:
            direct_rank, cos_truth = ranks[eval_gene]
            cos_truth = round(float(cos_truth), 4)
            hop1_cands = set(string_direct.get(eval_gene, [])) | {eval_gene}
            hop1_rank = min((ranks[h][0] for h in hop1_cands if h in ranks), default=9999)

        # For causal swaps, also score against the NAME gene
        cos_name_truth = None
        name_direct_rank = None
        follows_graph = None
        if grp == "causal_swap" and tg in ranks:
            name_direct_rank, cos_name_truth = ranks[tg]
            cos_name_truth = round(float(cos_name_truth), 4)
            if cos_truth is not None:
                follows_graph = bool(cos_truth > cos_name_truth + 0.05)

        # Compare against matching real_full run & null prior
        ref_gene = kg_src if grp == "causal_swap" else tg
        cos_vs_real = round(vec_cos(v, real_vecs[ref_gene]), 4) if ref_gene in real_vecs else None
        cos_vs_null = round(vec_cos(v, null_vec), 4) if null_vec is not None else None
        kg_spec = round(1.0 - max(0.0, cos_vs_null), 4) if cos_vs_null is not None else None
        passes_spec = bool(cos_vs_null is not None and cos_vs_null < 0.45)

        # Head-to-head STRING 1-hop neighbor average baseline on the exact same predicted columns
        str1h_cos = None
        delta_str = None
        if eval_gene and eval_gene in target_best_row:
            cols = np.where(v != 0)[0]
            if len(cols) >= 3:
                nbrs_in_rep = [n for n in string_direct.get(eval_gene, []) if n in target_best_row and n != eval_gene]
                if nbrs_in_rep:
                    b_vec = np.mean([rep_X_uniq[uniq_t2i[n]] for n in nbrs_in_rep], axis=0)
                    str1h_cos = round(vec_cos(b_vec[cols], rep_X_uniq[uniq_t2i[eval_gene]][cols]), 4)
                else:
                    str1h_cos = 0.0
                if cos_truth is not None:
                    delta_str = round(cos_truth - str1h_cos, 4)

        up_clean = [g for g in r.get("up", []) if not is_hk(g)]
        dn_clean = [g for g in r.get("dn", []) if not is_hk(g)]

        run_rows.append(
            {
                "run_id": rid,
                "group": grp,
                "kind": r.get("kind"),
                "target_gene": tg,
                "kg_source_gene": kg_src,
                "display_name": disp,
                "pathway": r.get("pathway"),
                "mode": r.get("mode"),
                "k_nbrs": r.get("k_nbrs"),
                "surgery_note": r.get("surgery_note"),
                "n_direct_nbrs": r.get("n_direct_nbrs"),
                "n_edges": r.get("n_edges"),
                "n_rep_nbr": r.get("n_rep_nbr"),
                "n_up": len(up_clean),
                "n_dn": len(dn_clean),
                "in_tokens": r.get("in_tokens"),
                "cos_truth": cos_truth,
                "direct_rank": direct_rank,
                "hop1_rank": hop1_rank,
                "cos_name_truth": cos_name_truth,
                "name_direct_rank": name_direct_rank,
                "follows_graph": follows_graph,
                "cos_vs_real": cos_vs_real,
                "cos_vs_null": cos_vs_null,
                "kg_specificity": kg_spec,
                "passes_specificity": passes_spec,
                "string_1hop_cos": str1h_cos,
                "delta_vs_string": delta_str,
                "top1_match": top_matches[0][0] if top_matches else None,
                "top1_cos": top_matches[0][2] if top_matches else None,
                "top_up": up_clean[:8],
                "top_dn": dn_clean[:8],
            }
        )

        for rank, nb in enumerate(r.get("included_nbrs") or [], start=1):
            inc_edges.append({"rid": rid, "g": nb.upper(), "rank": rank})
        for rank, nb in enumerate(r.get("dropped_nbrs") or [], start=1):
            drp_edges.append({"rid": rid, "g": nb.upper(), "rank": rank})
        for rank, gname in enumerate(up_clean[: args.top_pred], start=1):
            pred_up_edges.append({"rid": rid, "g": gname, "rank": rank})
        for rank, gname in enumerate(dn_clean[: args.top_pred], start=1):
            pred_dn_edges.append({"rid": rid, "g": gname, "rank": rank})
        for mtg, mrank, mcos in top_matches:
            pheno_edges.append({"rid": rid, "tg": mtg, "rank": mrank, "cos": mcos})

    db.execute(
        "UNWIND $rows AS r CREATE (:Run {run_id:r.run_id, group:r.group, kind:r.kind, "
        "target_gene:r.target_gene, kg_source_gene:r.kg_source_gene, display_name:r.display_name, "
        "pathway:r.pathway, mode:r.mode, k_nbrs:r.k_nbrs, surgery_note:r.surgery_note, "
        "n_direct_nbrs:r.n_direct_nbrs, n_edges:r.n_edges, n_rep_nbr:r.n_rep_nbr, "
        "n_up:r.n_up, n_dn:r.n_dn, in_tokens:r.in_tokens, cos_truth:r.cos_truth, "
        "direct_rank:r.direct_rank, hop1_rank:r.hop1_rank, cos_name_truth:r.cos_name_truth, "
        "name_direct_rank:r.name_direct_rank, follows_graph:r.follows_graph, "
        "cos_vs_real:r.cos_vs_real, cos_vs_null:r.cos_vs_null, kg_specificity:r.kg_specificity, "
        "passes_specificity:r.passes_specificity, string_1hop_cos:r.string_1hop_cos, "
        "delta_vs_string:r.delta_vs_string, top1_match:r.top1_match, top1_cos:r.top1_cos, "
        "top_up:r.top_up, top_dn:r.top_dn})",
        {"rows": run_rows},
    )
    db.execute("MATCH (r:Run) MATCH (g:Gene {symbol:r.target_gene}) CREATE (r)-[:TARGETED]->(g)")
    db.execute("MATCH (r:Run) WHERE r.kg_source_gene IS NOT NULL MATCH (g:Gene {symbol:r.kg_source_gene}) CREATE (r)-[:USED_KG_OF]->(g)")

    for i in range(0, len(inc_edges), 5000):
        db.execute(
            "UNWIND $rows AS e MATCH (r:Run {run_id:e.rid}) MATCH (g:Gene {symbol:e.g}) "
            "CREATE (r)-[:INCLUDED_NBR {rank:e.rank}]->(g)",
            {"rows": inc_edges[i : i + 5000]},
        )
    for i in range(0, len(drp_edges), 5000):
        db.execute(
            "UNWIND $rows AS e MATCH (r:Run {run_id:e.rid}) MATCH (g:Gene {symbol:e.g}) "
            "CREATE (r)-[:DROPPED_NBR {rank:e.rank}]->(g)",
            {"rows": drp_edges[i : i + 5000]},
        )
    for i in range(0, len(pred_up_edges), 5000):
        db.execute(
            "UNWIND $rows AS e MATCH (r:Run {run_id:e.rid}) MATCH (g:Gene {symbol:e.g}) "
            "CREATE (r)-[:PRED_UP {rank:e.rank}]->(g)",
            {"rows": pred_up_edges[i : i + 5000]},
        )
    for i in range(0, len(pred_dn_edges), 5000):
        db.execute(
            "UNWIND $rows AS e MATCH (r:Run {run_id:e.rid}) MATCH (g:Gene {symbol:e.g}) "
            "CREATE (r)-[:PRED_DOWN {rank:e.rank}]->(g)",
            {"rows": pred_dn_edges[i : i + 5000]},
        )
    for i in range(0, len(pheno_edges), 5000):
        db.execute(
            "UNWIND $rows AS e MATCH (r:Run {run_id:e.rid}) MATCH (gt:GroundTruth {target:e.tg}) "
            "CREATE (r)-[:PHENOCOPIES {rank:e.rank, cos:e.cos}]->(gt)",
            {"rows": pheno_edges[i : i + 5000]},
        )

    db.flush()
    db.close()
    print(f"DONE building {args.store} in {time.time()-t0:.1f}s!", flush=True)


if __name__ == "__main__":
    main()
