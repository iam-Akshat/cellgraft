"""Evaluate CellGraft multi-placeholder & multi-cell arXiv robustness suite.

Combines .tmp/robustness_results.json (64 new prompts) with matching cell_idx=0 /
OR1A1 baseline runs from .tmp/phase1_results.json and scores every run with the
exact rank-weighted cosine pipeline from scripts/build_store.py against
.tmp/raw/K562_essential_normalized_bulk_01.h5ad.

Usage:
  uv run --extra build python scripts/eval_robustness.py \
      --robustness .tmp/robustness_results.json \
      --phase1 .tmp/phase1_results.json \
      --raw-dir .tmp/raw \
      --json-out .tmp/robustness_summary.json
"""
from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path

import anndata as ad
import numpy as np

R1_GENES = [
    "PSMB5", "HSPA5", "CDK1", "SF3B1", "MED12", "POLR2A",
    "RPL5", "KPNB1", "SEC61A1", "EIF2B3", "GATA1", "HSPA8",
]
PLACEHOLDERS = ["OR1A1", "TAS2R1", "OR51E2"]
FLAGSHIP_SIX = ["PSMB5", "HSPA5", "CDK1", "SF3B1", "MED12", "POLR2A"]
CELLS = [0, 1, 2, 3, 4]

ISR_GENES = ["DDIT3", "DDIT4", "TRIB3", "ATF5"]
UPR_GENES = ["PDIA4", "SDF2L1", "HSP90B1", "CRELD2", "PDIA6", "HERPUD1", "MANF"]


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
    p.add_argument("--robustness", default=".tmp/robustness_results.json")
    p.add_argument("--phase1", default=".tmp/phase1_results.json")
    p.add_argument("--raw-dir", default=".tmp/raw")
    p.add_argument("--json-out", default=".tmp/robustness_summary.json")
    args = p.parse_args()

    raw_dir = Path(args.raw_dir)
    rob_runs = {r["run_id"]: r for r in load_runs(Path(args.robustness))}
    p1_runs = {r["run_id"]: r for r in load_runs(Path(args.phase1))}

    # Load Replogle K562 ground truth (exact match to scripts/build_store.py)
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

    uniq_targets = sorted(target_best_row.keys())
    uniq_rows = np.array([target_best_row[tg] for tg in uniq_targets], dtype=np.int64)
    rep_X_uniq = rep_X[uniq_rows]
    uniq_t2i = {tg: i for i, tg in enumerate(uniq_targets)}

    # Load STRING direct neighbors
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

    # Top-30 non-HK TRUE_UP sets per target (exact match to scripts/build_store.py)
    non_hk_idx = np.array([i for i, g in enumerate(rep_genes) if not is_hk(g)], dtype=np.int64)

    def get_true_up_top(tg: str, k: int = 30) -> dict[str, tuple[int, float]]:
        vec = rep_X_uniq[uniq_t2i[tg]]
        sub = vec[non_hk_idx]
        up_order = non_hk_idx[np.argsort(sub)[::-1]]
        out = {}
        rank = 0
        for idx in up_order:
            gname = rep_genes[int(idx)]
            if gname == tg:
                continue
            rank += 1
            out[gname] = (rank, float(vec[int(idx)]))
            if rank >= k:
                break
        return out

    hspa5_true_up = get_true_up_top("HSPA5", 30)
    cdk1_true_up = get_true_up_top("CDK1", 30)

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

    def score_run(rec: dict, eval_gene: str, exclude_genes: set[str]):
        v = to_rank_vec(rec)
        v_sc = v.copy()
        for eg in exclude_genes:
            if eg in rep_g2i:
                v_sc[rep_g2i[eg]] = 0.0
        cols = np.where(v_sc != 0)[0]
        if len(cols) < 3:
            return {"cos": None, "direct_rank": None, "hop1_rank": None, "ranks": {}, "vec": v}
        vn = v_sc[cols] / (np.linalg.norm(v_sc[cols]) + 1e-8)
        M = rep_X_uniq[:, cols]
        Mn = M / (np.linalg.norm(M, axis=1, keepdims=True) + 1e-8)
        sims = Mn @ vn
        order = np.argsort(sims)[::-1]
        ranks = {}
        for pos, idx in enumerate(order):
            tg = uniq_targets[int(idx)]
            ranks[tg] = (pos + 1, float(sims[int(idx)]))
        direct_rank, cos_val = ranks[eval_gene]
        hop1_cands = set(string_direct.get(eval_gene, [])) | {eval_gene}
        hop1_rank = min((ranks[h][0] for h in hop1_cands if h in ranks), default=9999)
        top1_tg = uniq_targets[int(order[0])]
        top1_cos = float(sims[int(order[0])])
        return {
            "cos": cos_val,
            "direct_rank": direct_rank,
            "hop1_rank": hop1_rank,
            "top1": top1_tg,
            "top1_cos": top1_cos,
            "ranks": ranks,
            "vec": v,
        }

    # Reference real_full and empty control vectors
    real_vecs = {g: to_rank_vec(p1_runs[f"real__{g}"]) for g in R1_GENES}
    empty_ctrl_vecs_ph = {ph: to_rank_vec(p1_runs[f"ctrl_empty__{ph}"]) for ph in PLACEHOLDERS}
    empty_ctrl_vecs_cell = {0: to_rank_vec(p1_runs["ctrl_empty__OR1A1"])}
    for c in [1, 2, 3, 4]:
        empty_ctrl_vecs_cell[c] = to_rank_vec(rob_runs[f"r3__cell{c}__ctrl_empty__OR1A1"])

    summary = {}

    # =========================================================================
    # 1. R1: Multi-placeholder blinding invariance (OR1A1, TAS2R1, OR51E2 x 12)
    # =========================================================================
    print("=" * 78)
    print("1. R1 — MULTI-PLACEHOLDER BLINDING INVARIANCE (n=12 genes, cell_idx=0)")
    print("=" * 78)
    r1_scores: dict[str, dict[str, dict]] = {ph: {} for ph in PLACEHOLDERS}
    for ph in PLACEHOLDERS:
        for g in R1_GENES:
            rec = p1_runs[f"or1a1__{g}"] if ph == "OR1A1" else rob_runs[f"r1__{ph.lower()}__{g}"]
            sc = score_run(rec, g, {g})
            sc["cos_vs_real"] = vec_cos(sc["vec"], real_vecs[g])
            sc["cos_vs_own_null"] = vec_cos(sc["vec"], empty_ctrl_vecs_ph[ph])
            sc["cos_vs_or1a1_null"] = vec_cos(sc["vec"], empty_ctrl_vecs_ph["OR1A1"])
            r1_scores[ph][g] = sc

    r1_ph_stats = {}
    for ph in PLACEHOLDERS:
        coss = [r1_scores[ph][g]["cos"] for g in R1_GENES]
        dranks = [r1_scores[ph][g]["direct_rank"] for g in R1_GENES]
        hranks = [r1_scores[ph][g]["hop1_rank"] for g in R1_GENES]
        vs_real = [r1_scores[ph][g]["cos_vs_real"] for g in R1_GENES]
        vs_null = [r1_scores[ph][g]["cos_vs_own_null"] for g in R1_GENES]
        st = {
            "mean_cos": float(np.mean(coss)),
            "sd_cos": float(np.std(coss, ddof=1)),
            "median_direct_rank": float(statistics.median(dranks)),
            "median_hop1_rank": float(statistics.median(hranks)),
            "direct_top10": sum(r <= 10 for r in dranks),
            "hop1_top10": sum(r <= 10 for r in hranks),
            "mean_cos_vs_real": float(np.mean(vs_real)),
            "mean_cos_vs_own_null": float(np.mean(vs_null)),
        }
        r1_ph_stats[ph] = st
        print(
            f"  {ph:7s}: mean_cos={st['mean_cos']:+.4f} (SD={st['sd_cos']:.4f}) | "
            f"med_rank={st['median_direct_rank']:.1f} | med_1hop={st['median_hop1_rank']:.1f} | "
            f"Top10={st['direct_top10']}/12 (1hop={st['hop1_top10']}/12) | vs_real={st['mean_cos_vs_real']:+.4f}"
        )

    # Also real_full reference on the same 12 genes
    real_12 = [score_run(p1_runs[f"real__{g}"], g, {g}) for g in R1_GENES]
    real_12_stats = {
        "mean_cos": float(np.mean([x["cos"] for x in real_12])),
        "sd_cos": float(np.std([x["cos"] for x in real_12], ddof=1)),
        "median_direct_rank": float(statistics.median([x["direct_rank"] for x in real_12])),
        "median_hop1_rank": float(statistics.median([x["hop1_rank"] for x in real_12])),
        "direct_top10": sum(x["direct_rank"] <= 10 for x in real_12),
        "hop1_top10": sum(x["hop1_rank"] <= 10 for x in real_12),
    }
    print(
        f"  {'REAL':7s}: mean_cos={real_12_stats['mean_cos']:+.4f} (SD={real_12_stats['sd_cos']:.4f}) | "
        f"med_rank={real_12_stats['median_direct_rank']:.1f} | med_1hop={real_12_stats['median_hop1_rank']:.1f} | "
        f"Top10={real_12_stats['direct_top10']}/12 (1hop={real_12_stats['hop1_top10']}/12)"
    )

    # Pairwise signature cosine between placeholders
    pairs = [("OR1A1", "TAS2R1"), ("OR1A1", "OR51E2"), ("TAS2R1", "OR51E2")]
    r1_pairwise = {}
    print("\n  Pairwise signature cosine between placeholders (n=12 genes):")
    for a, b in pairs:
        vals = [vec_cos(r1_scores[a][g]["vec"], r1_scores[b][g]["vec"]) for g in R1_GENES]
        r1_pairwise[f"{a}_vs_{b}"] = {
            "mean": float(np.mean(vals)),
            "sd": float(np.std(vals, ddof=1)),
            "median": float(statistics.median(vals)),
            "min": float(min(vals)),
            "max": float(max(vals)),
            "per_gene": {g: round(v, 4) for g, v in zip(R1_GENES, vals)},
        }
        print(
            f"    {a} vs {b}: mean={np.mean(vals):.4f} ± {np.std(vals, ddof=1):.4f} | "
            f"med={statistics.median(vals):.4f} | range=[{min(vals):.4f}, {max(vals):.4f}]"
        )

    all_pair_vals = [
        vec_cos(r1_scores[a][g]["vec"], r1_scores[b][g]["vec"])
        for a, b in pairs
        for g in R1_GENES
    ]
    print(f"    ALL 36 pairs: mean={np.mean(all_pair_vals):.4f} ± {np.std(all_pair_vals, ddof=1):.4f}")

    print("\n  Per-gene breakdown (cos | direct_rank | 1hop_rank):")
    r1_per_gene = {}
    for g in R1_GENES:
        row = {}
        parts = []
        for ph in PLACEHOLDERS:
            s = r1_scores[ph][g]
            row[ph] = {
                "cos": round(s["cos"], 4),
                "direct_rank": s["direct_rank"],
                "hop1_rank": s["hop1_rank"],
                "cos_vs_real": round(s["cos_vs_real"], 4),
                "top1": s["top1"],
            }
            parts.append(f"{ph}={s['cos']:+.3f} (#{s['direct_rank']}/1h#{s['hop1_rank']})")
        pw_vals = [vec_cos(r1_scores[a][g]["vec"], r1_scores[b][g]["vec"]) for a, b in pairs]
        row["mean_pair_cos"] = round(float(np.mean(pw_vals)), 4)
        r1_per_gene[g] = row
        print(f"    {g:8s}: " + " | ".join(parts) + f" | pair_cos={row['mean_pair_cos']:.3f}")

    summary["r1_placeholder"] = {
        "placeholder_stats": r1_ph_stats,
        "real_ref_12": real_12_stats,
        "pairwise": r1_pairwise,
        "overall_pairwise_mean": float(np.mean(all_pair_vals)),
        "overall_pairwise_sd": float(np.std(all_pair_vals, ddof=1)),
        "per_gene": r1_per_gene,
    }

    # =========================================================================
    # 2. R2: Multi-cell zero-shot invariance (cell_idx=0..4 x 6 flagship genes)
    # =========================================================================
    print("\n" + "=" * 78)
    print("2. R2 — MULTI-CELL ZERO-SHOT INVARIANCE (n=5 cells x 6 flagship pathways)")
    print("=" * 78)
    r2_scores: dict[int, dict[str, dict]] = {c: {} for c in CELLS}
    for c in CELLS:
        for g in FLAGSHIP_SIX:
            rec = p1_runs[f"or1a1__{g}"] if c == 0 else rob_runs[f"r2__cell{c}__or1a1__{g}"]
            sc = score_run(rec, g, {g})
            sc["cos_vs_real"] = vec_cos(sc["vec"], real_vecs[g])
            sc["cos_vs_null"] = vec_cos(sc["vec"], empty_ctrl_vecs_cell[c])
            r2_scores[c][g] = sc

    r2_per_cell = {}
    cell_means = []
    for c in CELLS:
        coss = [r2_scores[c][g]["cos"] for g in FLAGSHIP_SIX]
        dranks = [r2_scores[c][g]["direct_rank"] for g in FLAGSHIP_SIX]
        hranks = [r2_scores[c][g]["hop1_rank"] for g in FLAGSHIP_SIX]
        cell_means.append(float(np.mean(coss)))
        st = {
            "mean_cos": float(np.mean(coss)),
            "sd_cos": float(np.std(coss, ddof=1)),
            "median_direct_rank": float(statistics.median(dranks)),
            "median_hop1_rank": float(statistics.median(hranks)),
            "direct_top10": sum(r <= 10 for r in dranks),
            "hop1_top10": sum(r <= 10 for r in hranks),
            "direct_top50": sum(r <= 50 for r in dranks),
        }
        r2_per_cell[f"cell_{c}"] = st
        print(
            f"  cell {c}: mean_cos={st['mean_cos']:+.4f} (SD={st['sd_cos']:.4f}) | "
            f"med_rank={st['median_direct_rank']:.1f} | med_1hop={st['median_hop1_rank']:.1f} | "
            f"Top10={st['direct_top10']}/6 (1hop={st['hop1_top10']}/6) | Top50={st['direct_top50']}/6"
        )

    all_30_cos = [r2_scores[c][g]["cos"] for c in CELLS for g in FLAGSHIP_SIX]
    all_30_dr = [r2_scores[c][g]["direct_rank"] for c in CELLS for g in FLAGSHIP_SIX]
    all_30_hr = [r2_scores[c][g]["hop1_rank"] for c in CELLS for g in FLAGSHIP_SIX]
    print(
        f"  Across 5 cell means: {np.mean(cell_means):+.4f} ± {np.std(cell_means, ddof=1):.4f} | "
        f"All 30 runs: mean_cos={np.mean(all_30_cos):+.4f} ± {np.std(all_30_cos, ddof=1):.4f}, "
        f"med_rank={statistics.median(all_30_dr):.1f}, med_1hop={statistics.median(all_30_hr):.1f}, "
        f"Top10={sum(r<=10 for r in all_30_dr)}/30 (1hop={sum(r<=10 for r in all_30_hr)}/30)"
    )

    print("\n  Per-gene stability across cells 0..4:")
    r2_per_gene = {}
    intercell_all = []
    for g in FLAGSHIP_SIX:
        coss = [r2_scores[c][g]["cos"] for c in CELLS]
        dranks = [r2_scores[c][g]["direct_rank"] for c in CELLS]
        hranks = [r2_scores[c][g]["hop1_rank"] for c in CELLS]
        ic_pairs = [
            vec_cos(r2_scores[c1][g]["vec"], r2_scores[c2][g]["vec"])
            for i, c1 in enumerate(CELLS)
            for c2 in CELLS[i + 1 :]
        ]
        intercell_all.extend(ic_pairs)
        r2_per_gene[g] = {
            "mean_cos": float(np.mean(coss)),
            "sd_cos": float(np.std(coss, ddof=1)),
            "median_direct_rank": float(statistics.median(dranks)),
            "min_direct_rank": min(dranks),
            "max_direct_rank": max(dranks),
            "median_hop1_rank": float(statistics.median(hranks)),
            "mean_intercell_cos": float(np.mean(ic_pairs)),
            "per_cell": {
                f"cell_{c}": {
                    "cos": round(r2_scores[c][g]["cos"], 4),
                    "direct_rank": r2_scores[c][g]["direct_rank"],
                    "hop1_rank": r2_scores[c][g]["hop1_rank"],
                    "cos_vs_cell0": round(vec_cos(r2_scores[c][g]["vec"], r2_scores[0][g]["vec"]), 4),
                    "top1": r2_scores[c][g]["top1"],
                }
                for c in CELLS
            },
        }
        rank_str = ", ".join(f"c{c}:#{r2_scores[c][g]['direct_rank']}({r2_scores[c][g]['cos']:+.3f})" for c in CELLS)
        print(
            f"    {g:7s}: mean_cos={np.mean(coss):+.4f}±{np.std(coss, ddof=1):.4f} | "
            f"intercell={np.mean(ic_pairs):.3f} | {rank_str}"
        )

    print(f"  Overall inter-cell pairwise signature cosine (60 pairs): {np.mean(intercell_all):.4f} ± {np.std(intercell_all, ddof=1):.4f}")

    summary["r2_multicell_zeroshot"] = {
        "per_cell": r2_per_cell,
        "across_5_cell_means": {"mean": float(np.mean(cell_means)), "sd": float(np.std(cell_means, ddof=1))},
        "all_30_runs": {
            "mean_cos": float(np.mean(all_30_cos)),
            "sd_cos": float(np.std(all_30_cos, ddof=1)),
            "median_direct_rank": float(statistics.median(all_30_dr)),
            "median_hop1_rank": float(statistics.median(all_30_hr)),
            "direct_top10": sum(r <= 10 for r in all_30_dr),
            "hop1_top10": sum(r <= 10 for r in all_30_hr),
            "direct_top50": sum(r <= 50 for r in all_30_dr),
        },
        "intercell_pairwise_cos": {"mean": float(np.mean(intercell_all)), "sd": float(np.std(intercell_all, ddof=1))},
        "per_gene": r2_per_gene,
    }

    # =========================================================================
    # 3. R3: Multi-cell HSPA5 competing-attractor replication (cell_idx=0..4)
    # =========================================================================
    print("\n" + "=" * 78)
    print("3. R3 — MULTI-CELL HSPA5 COMPETING-ATTRACTOR REPLICATION (cells 0..4)")
    print("=" * 78)

    def inspect_hspa5_regime(rec: dict, cell_idx: int):
        up_clean = [g for g in rec.get("up", []) if not is_hk(g)][:20]
        isr_hits = [g for g in ISR_GENES if g in up_clean]
        upr_hits = [g for g in UPR_GENES if g in up_clean]
        sc = score_run(rec, "HSPA5", {"HSPA5"})
        return {
            "n_isr": len(isr_hits),
            "n_upr": len(upr_hits),
            "isr_hits": isr_hits,
            "upr_hits": upr_hits,
            "cos_hspa5": round(sc["cos"], 4) if sc["cos"] is not None else None,
            "rank_hspa5": sc["direct_rank"],
            "cos_vs_real": round(vec_cos(sc["vec"], real_vecs["HSPA5"]), 4),
            "cos_vs_null": round(vec_cos(sc["vec"], empty_ctrl_vecs_cell[cell_idx]), 4),
            "top8_up": up_clean[:8],
        }

    r3_table = {}
    for c in CELLS:
        recs = {
            "ctrl_empty": p1_runs["ctrl_empty__OR1A1"] if c == 0 else rob_runs[f"r3__cell{c}__ctrl_empty__OR1A1"],
            "k15": p1_runs["density__HSPA5__k15"] if c == 0 else rob_runs[f"r3__cell{c}__density__HSPA5__k15"],
            "drop_upr_sensors": (
                p1_runs["surgery__HSPA5__drop_upr_sensors"]
                if c == 0
                else rob_runs[f"r3__cell{c}__surgery__HSPA5__drop_upr_sensors"]
            ),
            "k20": p1_runs["or1a1__HSPA5"] if c == 0 else rob_runs[f"r2__cell{c}__or1a1__HSPA5"],
        }
        r3_table[f"cell_{c}"] = {}
        print(f"  Cell {c}:")
        for cond, rec in recs.items():
            info = inspect_hspa5_regime(rec, c)
            r3_table[f"cell_{c}"][cond] = info
            print(
                f"    {cond:17s}: ISR={info['n_isr']}/4 {info['isr_hits']} | "
                f"UPR={info['n_upr']}/7 {info['upr_hits']} | "
                f"rank=#{info['rank_hspa5']} | cos={info['cos_hspa5']} | vs_real={info['cos_vs_real']:+.3f}"
            )

    summary["r3_multicell_hspa5"] = r3_table

    # =========================================================================
    # 4. R4: Multi-cell Causal Swap replication (Name=CDK1 + KG=HSPA5, cells 0..4)
    # =========================================================================
    print("\n" + "=" * 78)
    print("4. R4 — MULTI-CELL CAUSAL SWAP REPLICATION (Name=CDK1 + KG=HSPA5, cells 0..4)")
    print("=" * 78)
    r4_table = {}
    for c in CELLS:
        rec = p1_runs["swap__CDK1__to__HSPA5"] if c == 0 else rob_runs[f"r4__cell{c}__swap__CDK1__to__HSPA5"]
        sc = score_run(rec, "HSPA5", {"CDK1", "HSPA5"})
        hspa5_rank, cos_hspa5 = sc["ranks"]["HSPA5"]
        cdk1_rank, cos_cdk1 = sc["ranks"]["CDK1"]
        follows = bool(cos_hspa5 > cos_cdk1 + 0.05)

        up_clean = [g for g in rec.get("up", []) if not is_hk(g)]
        top9 = up_clean[:9]
        top9_classes = []
        n_donor_only = 0
        for g in top9:
            in_kg = g in hspa5_true_up
            in_nm = g in cdk1_true_up
            if in_kg and not in_nm:
                cls = "donor_kg_only"
                n_donor_only += 1
            elif in_nm and not in_kg:
                cls = "name_only"
            elif in_kg and in_nm:
                cls = "shared"
            else:
                cls = "other"
            top9_classes.append({
                "gene": g,
                "class": cls,
                "hspa5_true_rank": hspa5_true_up[g][0] if in_kg else None,
                "hspa5_true_z": round(hspa5_true_up[g][1], 3) if in_kg else None,
            })

        r4_table[f"cell_{c}"] = {
            "cos_hspa5": round(cos_hspa5, 4),
            "cos_cdk1": round(cos_cdk1, 4),
            "delta_cos": round(cos_hspa5 - cos_cdk1, 4),
            "hspa5_direct_rank": hspa5_rank,
            "hspa5_hop1_rank": sc["hop1_rank"],
            "cdk1_direct_rank": cdk1_rank,
            "follows_graph": follows,
            "top9_donor_kg_only": n_donor_only,
            "top9_genes": top9,
            "top9_details": top9_classes,
            "top1_match": sc["top1"],
            "top1_cos": round(sc["top1_cos"], 4),
        }
        print(
            f"  Cell {c}: cos(HSPA5)={cos_hspa5:+.4f} (#{hspa5_rank}, 1h#{sc['hop1_rank']}) vs "
            f"cos(CDK1)={cos_cdk1:+.4f} (#{cdk1_rank}) | delta={cos_hspa5-cos_cdk1:+.4f} | "
            f"follows={follows} | top9_donor_kg_only={n_donor_only}/9 | top9={top9}"
        )

    summary["r4_multicell_swap"] = r4_table

    out_path = Path(args.json_out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"\nWrote structured summary to {out_path}")


if __name__ == "__main__":
    main()
