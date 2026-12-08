"""Generate the deterministic Phase 1 CellGraft experiment manifest.

Outputs pipeline/manifest_phase1.json (~310-320 prompts) covering:
  1. Core K562 benchmark (n=60 Replogle targets across 15 pathways + sparse-neighbor
     targets): real_full + or1a1_zero_shot + name_only (n=10) + controls (n=6).
  2. Full 6x5 directed Causal KG Swap matrix across 6 orthogonal pathways (n=30).
  3. Ego-graph density curves (k=1,3,5,8,12,15,18 on 6 flagship pathways, n=42)
     + HSPA5 branch-switch dissection (n=8) + real-name progressive edge ablation (n=6).
  4. Unscreened human gene discovery (n=80 genes absent from Replogle K562, plus
     n=10 of them also blinded as OR1A1 to test graph-only agreement).
"""
import json
import random
import re
from pathlib import Path
import anndata as ad
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / ".tmp" / "raw"

CURATED_PATHWAYS = {
    "Proteasome":       ["PSMB5", "PSMA3", "PSMD6", "PSMC2", "PSMA1"],
    "CellCycle":        ["CDK1", "GINS1", "ORC1", "CDC20", "KIF11", "TOP2A"],
    "Spliceosome":      ["SF3B1", "SNRNP200", "PRPF8", "SNRPE", "SF3B4"],
    "Ribosome":         ["RPL5", "RPS6", "RPL11", "RPS23", "RPL32"],
    "NuclearTransport": ["XPO1", "KPNB1", "CSE1L", "RAN", "NUP155"],
    "Mediator":         ["MED12", "MED1", "MED14", "MED19", "MED11"],
    "ER_Stress_UPR":    ["HSPA5", "NPLOC4", "GBF1", "UFD1", "VCP"],
    "ER_Translocon":    ["SEC61A1", "SEC61G", "SRP68", "SRPRB", "SRP54"],
    "ISR_tRNA":         ["EIF2B3", "EIF2B4", "FARSA", "QARS1", "IARS1", "MARS1"],
    "RNA_Pol_II":       ["POLR2A", "POLR2B", "POLR2F", "POLR2G", "POLR2H"],
    "RNA_Pol_I_rRNA":   ["POLR1A", "POLR1B", "NOP16", "WDR12", "NLE1"],
    "TranslationInit":  ["EIF3A", "EIF3B", "EIF3I", "EIF4A3", "EIF5A"],
    "Chromatin_Cohesin":["SMC1A", "SMC3", "RAD21", "STAG2", "CTCF", "INO80"],
    "RNA_Exosome":      ["EXOSC2", "EXOSC5", "EXOSC6", "EXOSC8", "DIS3"],
    "Chaperonin_CCT":   ["TCP1", "CCT2", "CCT4", "CCT6A", "CCT7"],
}

SPARSE_TARGETS = [
    ("GATA1",   "Erythroid_TF"),
    ("BCR",     "Leukemia_Signaling"),
    ("GAB2",    "Leukemia_Signaling"),
    ("HSPA5",   "ER_Stress_UPR"),
    ("CNOT1",   "CCR4_NOT_Decay"),
    ("DLD",     "Mito_Metabolism"),
    ("VPS29",   "Retromer"),
    ("ATF5",    "ISR_TF"),
    ("HSPA8",   "Cytosolic_Chaperone"),
    ("HDAC7",   "Chromatin_HDAC"),
    ("TMX2",    "ER_Redox"),
    ("SLC39A9", "Membrane_Transport"),
    ("MTOR",    "mTOR_Signaling"),
    ("ATP1A1",  "Ion_Transport"),
    ("VPS35",   "Retromer"),
    ("CSNK2B",  "Casein_Kinase"),
]

SWAP_SIX = [
    ("PSMB5",  "Proteasome"),
    ("HSPA5",  "ER_Stress_UPR"),
    ("CDK1",   "CellCycle"),
    ("SF3B1",  "Spliceosome"),
    ("MED12",  "Mediator"),
    ("POLR2A", "RNA_Pol_II"),
]

NAME_ONLY_10 = [
    "PSMB5", "HSPA5", "CDK1", "SF3B1", "MED12",
    "POLR2A", "RPL5", "KPNB1", "GATA1", "EIF2B3",
]

UNSCREENED_CURATED = [
    # ER Stress / UPR / Folding (14)
    ("ERN1", "ER_Stress_UPR"), ("EIF2AK3", "ER_Stress_UPR"), ("ATF6", "ER_Stress_UPR"),
    ("XBP1", "ER_Stress_UPR"), ("DDIT3", "ER_Stress_UPR"), ("CALR", "ER_Stress_UPR"),
    ("CANX", "ER_Stress_UPR"), ("PDIA4", "ER_Stress_UPR"), ("PDIA6", "ER_Stress_UPR"),
    ("DERL1", "ER_Stress_UPR"), ("SYVN1", "ER_Stress_UPR"), ("HERPUD1", "ER_Stress_UPR"),
    ("MANF", "ER_Stress_UPR"), ("HYOU1", "ER_Stress_UPR"),
    # Proteasome / UPS / Stress (9)
    ("PSMB8", "Proteasome"), ("PSMB9", "Proteasome"), ("PSMB10", "Proteasome"),
    ("UBE2D1", "Proteasome"), ("UBE2N", "Proteasome"), ("USP14", "Proteasome"),
    ("SQSTM1", "Autophagy_UPS"), ("KEAP1", "Oxidative_Stress"), ("NFE2L2", "Oxidative_Stress"),
    # Erythroid / Leukemia TFs & Kinases (14)
    ("TAL1", "Erythroid_TF"), ("LMO2", "Erythroid_TF"), ("LDB1", "Erythroid_TF"),
    ("ZFPM1", "Erythroid_TF"), ("KLF1", "Erythroid_TF"), ("GFI1B", "Erythroid_TF"),
    ("RUNX1", "Hematopoietic_TF"), ("SPI1", "Hematopoietic_TF"), ("FLI1", "Hematopoietic_TF"),
    ("NFE2", "Erythroid_TF"), ("ABL1", "Leukemia_Signaling"), ("JAK2", "Leukemia_Signaling"),
    ("STAT5A", "Leukemia_Signaling"), ("STAT3", "Leukemia_Signaling"),
    # Cell Cycle / DNA Damage / Cancer (15)
    ("TP53", "DNA_Damage"), ("RB1", "CellCycle"), ("CDKN1A", "CellCycle"),
    ("CDKN2A", "CellCycle"), ("BRCA1", "DNA_Damage"), ("BRCA2", "DNA_Damage"),
    ("ATM", "DNA_Damage"), ("CHEK2", "DNA_Damage"), ("CDK2", "CellCycle"),
    ("CDK4", "CellCycle"), ("CDK6", "CellCycle"), ("CCND1", "CellCycle"),
    ("CCNE1", "CellCycle"), ("MDM2", "DNA_Damage"), ("PARP1", "DNA_Damage"),
    # Chromatin / Epigenetics / Splicing (14)
    ("EZH2", "Chromatin_PRC2"), ("SUZ12", "Chromatin_PRC2"), ("EED", "Chromatin_PRC2"),
    ("KMT2A", "Chromatin_MLL"), ("DNMT3A", "Chromatin_DNAme"), ("TET2", "Chromatin_DNAme"),
    ("BRD4", "Chromatin_BET"), ("EP300", "Chromatin_HAT"), ("CREBBP", "Chromatin_HAT"),
    ("HDAC1", "Chromatin_HDAC"), ("HDAC2", "Chromatin_HDAC"), ("SMARCA4", "Chromatin_SWI"),
    ("SRSF1", "Spliceosome"), ("SRSF2", "Spliceosome"),
    # Signaling / Translation / Mediator / PolII (14)
    ("AKT1", "Signaling"), ("PIK3CA", "Signaling"), ("PTEN", "Signaling"),
    ("KRAS", "Signaling"), ("MAPK1", "Signaling"), ("BCL2", "Apoptosis"),
    ("BCL2L1", "Apoptosis"), ("MCL1", "Apoptosis"), ("ATG5", "Autophagy_UPS"),
    ("EIF2S1", "ISR_tRNA"), ("EIF4E", "TranslationInit"), ("CDK8", "Mediator"),
    ("MED13", "Mediator"), ("TBP", "RNA_Pol_II"),
]

UNSCREENED_BLIND_10 = [
    "ERN1", "EIF2AK3", "PDIA4", "PSMB8", "USP14",
    "TAL1", "LMO2", "CDK4", "SRSF1", "TBP",
]


def extract_ego_parts(kg, gene):
    lines = kg[gene].strip().splitlines()
    direct_nbrs = []
    edges = []
    for l in lines[1:]:
        p = l.split()
        if len(p) == 3 and p[1] == "functional":
            a, b = p[0], p[2]
            edges.append((a, b))
            if a == gene and b not in direct_nbrs:
                direct_nbrs.append(b)
            elif b == gene and a not in direct_nbrs:
                direct_nbrs.append(a)
    return direct_nbrs, edges


def induced_ego_spec(kg, source_gene, display_name, keep_nbrs):
    _, edges = extract_ego_parts(kg, source_gene)
    keep_set = set(keep_nbrs) | {source_gene}
    kept_edges = 0
    for a, b in edges:
        if a in keep_set and b in keep_set:
            kept_edges += 1
    return {
        "source_gene": source_gene,
        "display_name": display_name,
        "included_nbrs": list(keep_nbrs),
        "n_direct_nbrs": len(keep_nbrs),
        "n_edges": kept_edges,
    }


def main():
    adata = ad.read_h5ad(RAW / "K562_essential_normalized_bulk_01.h5ad")
    kg = json.load(open(RAW / "kg_sentences.json"))

    rep_ad = {}
    for i, x in enumerate(adata.obs_names):
        g = str(x).split("_")[1].upper()
        rep_ad[g] = max(rep_ad.get(g, -1), int(adata.obs["anderson_darling_counts"].iloc[i]))

    # Build 60-gene Replogle benchmark set: up to 3 per curated pathway + all 15 sparse targets
    bench_genes = []
    seen = set()
    for pw, cands in CURATED_PATHWAYS.items():
        picked = 0
        for g in cands:
            if g in rep_ad and g in kg and rep_ad[g] >= 500 and g not in seen:
                bench_genes.append((g, pw))
                seen.add(g)
                picked += 1
                if picked == 3:
                    break
    for g, pw in SPARSE_TARGETS:
        if g in rep_ad and g in kg and rep_ad[g] >= 500 and g not in seen:
            bench_genes.append((g, pw))
            seen.add(g)
        if len(bench_genes) >= 60:
            break

    # Verify all 6 swap genes & 10 name_only genes are in bench_genes
    for g, pw in SWAP_SIX:
        if g not in seen:
            bench_genes.append((g, pw))
            seen.add(g)

    pw_map = dict(bench_genes)
    tasks = []

    def add_task(run_id, group, kind, target_gene, kg_source_gene, display_name, pathway, mode, **extra):
        rec = {
            "run_id": run_id,
            "group": group,
            "kind": kind,
            "target_gene": target_gene,
            "kg_source_gene": kg_source_gene,
            "display_name": display_name,
            "pathway": pathway,
            "mode": mode,
        }
        rec.update(extra)
        tasks.append(rec)

    # 1. Core Benchmark: real_full + or1a1_zero_shot for all bench_genes
    for g, pw in bench_genes:
        nbrs, edges = extract_ego_parts(kg, g)
        n_rep_nbr = sum(1 for n in nbrs if n in rep_ad and n != g)
        add_task(
            f"real__{g}", "real_full", "real", g, g, g, pw, "full",
            included_nbrs=nbrs, n_direct_nbrs=len(nbrs), n_edges=len(edges), n_rep_nbr=n_rep_nbr,
        )
        add_task(
            f"or1a1__{g}", "or1a1_zero_shot", "zero_shot", g, g, "OR1A1", pw, "full_blind",
            included_nbrs=nbrs, n_direct_nbrs=len(nbrs), n_edges=len(edges), n_rep_nbr=n_rep_nbr,
        )

    # 1b. Name-only ablations (0 STRING edges)
    for g in NAME_ONLY_10:
        add_task(
            f"name_only__{g}", "name_only", "ablation", g, None, g, pw_map[g], "empty",
            included_nbrs=[], n_direct_nbrs=0, n_edges=0,
        )

    # 1c. Negative controls: 3 empty unexpressed genes + 3 random-20-neighbor OR1A1 graphs
    for ng in ["OR1A1", "TAS2R1", "OR51E2"]:
        add_task(
            f"ctrl_empty__{ng}", "control_empty", "control", ng, None, ng, "Control", "empty",
            included_nbrs=[], n_direct_nbrs=0, n_edges=0,
        )
    rng = random.Random(20261208)
    all_kg_genes = sorted(kg.keys())
    for seed_i in range(1, 4):
        rand_nbrs = rng.sample([x for x in all_kg_genes if x != "OR1A1"], 20)
        add_task(
            f"ctrl_random__seed{seed_i}", "control_random", "control", "OR1A1", None, "OR1A1", "Control", "random_star",
            included_nbrs=rand_nbrs, n_direct_nbrs=20, n_edges=20,
        )

    # 2. Full 6x5 Directed Causal KG Swap Matrix
    for name_g, name_pw in SWAP_SIX:
        for kg_g, kg_pw in SWAP_SIX:
            if name_g == kg_g:
                continue
            nbrs, edges = extract_ego_parts(kg, kg_g)
            add_task(
                f"swap__{name_g}__to__{kg_g}", "causal_swap", "swap", name_g, kg_g, name_g, f"{name_pw}->{kg_pw}", "swap_full",
                name_pathway=name_pw, kg_pathway=kg_pw,
                included_nbrs=nbrs, n_direct_nbrs=len(nbrs), n_edges=len(edges),
            )

    # 3a. Ego-graph density curves (k=1,3,5,8,12,15,18; k=20 already in or1a1_zero_shot)
    for g, pw in SWAP_SIX:
        nbrs, _ = extract_ego_parts(kg, g)
        for k in (1, 3, 5, 8, 12, 15, 18):
            spec = induced_ego_spec(kg, g, "OR1A1", nbrs[:k])
            add_task(
                f"density__{g}__k{k:02d}", "density_curve", "density", g, g, "OR1A1", pw, "induced_subset",
                k_nbrs=k, included_nbrs=spec["included_nbrs"], dropped_nbrs=nbrs[k:],
                n_direct_nbrs=spec["n_direct_nbrs"], n_edges=spec["n_edges"],
            )

    # 3b. HSPA5 Branch-Switch Surgical Dissection (PERK/CHOP ISR vs IRE1/ATF6 ER-lumenal UPR)
    hspa5_nbrs, _ = extract_ego_parts(kg, "HSPA5")
    # Leave-one-in for each of neighbors #16..20 on top of top-15
    for idx in range(15, 20):
        added = hspa5_nbrs[idx]
        keep = hspa5_nbrs[:15] + [added]
        spec = induced_ego_spec(kg, "HSPA5", "OR1A1", keep)
        add_task(
            f"surgery__HSPA5__top15_plus_{added}", "hspa5_surgery", "surgery", "HSPA5", "HSPA5", "OR1A1", "ER_Stress_UPR", "induced_subset",
            surgery_note=f"top15 + {added}", included_nbrs=spec["included_nbrs"],
            dropped_nbrs=[n for n in hspa5_nbrs if n not in keep],
            n_direct_nbrs=spec["n_direct_nbrs"], n_edges=spec["n_edges"],
        )
    # Only the last 5 ERAD/folding clique (#16..20)
    keep_last5 = hspa5_nbrs[15:20]
    spec = induced_ego_spec(kg, "HSPA5", "OR1A1", keep_last5)
    add_task(
        "surgery__HSPA5__only_clique16_20", "hspa5_surgery", "surgery", "HSPA5", "HSPA5", "OR1A1", "ER_Stress_UPR", "induced_subset",
        surgery_note="only_nbrs_16_to_20", included_nbrs=spec["included_nbrs"],
        dropped_nbrs=hspa5_nbrs[:15], n_direct_nbrs=spec["n_direct_nbrs"], n_edges=spec["n_edges"],
    )
    # Full 20 minus the 3 canonical UPR sensors (EIF2AK3, ATF6, ERN1)
    sensors = {"EIF2AK3", "ATF6", "ERN1"}
    keep_no_sensors = [n for n in hspa5_nbrs if n not in sensors]
    spec = induced_ego_spec(kg, "HSPA5", "OR1A1", keep_no_sensors)
    add_task(
        "surgery__HSPA5__drop_upr_sensors", "hspa5_surgery", "surgery", "HSPA5", "HSPA5", "OR1A1", "ER_Stress_UPR", "induced_subset",
        surgery_note="drop_EIF2AK3_ATF6_ERN1", included_nbrs=spec["included_nbrs"],
        dropped_nbrs=sorted(sensors), n_direct_nbrs=spec["n_direct_nbrs"], n_edges=spec["n_edges"],
    )
    # Full 20 minus top-5 strongest neighbors (keep #6..20)
    keep_drop_top5 = hspa5_nbrs[5:]
    spec = induced_ego_spec(kg, "HSPA5", "OR1A1", keep_drop_top5)
    add_task(
        "surgery__HSPA5__drop_top5", "hspa5_surgery", "surgery", "HSPA5", "HSPA5", "OR1A1", "ER_Stress_UPR", "induced_subset",
        surgery_note="drop_top5_strongest", included_nbrs=spec["included_nbrs"],
        dropped_nbrs=hspa5_nbrs[:5], n_direct_nbrs=spec["n_direct_nbrs"], n_edges=spec["n_edges"],
    )

    # 3c. Progressive edge ablation on REAL gene name (PSMB5, HSPA5)
    or1a1_nbrs, or1a1_edges = extract_ego_parts(kg, "OR1A1")
    for g in ("PSMB5", "HSPA5"):
        nbrs, _ = extract_ego_parts(kg, g)
        for tag, keep in [("drop_top50", nbrs[10:]), ("drop_top75", nbrs[15:])]:
            spec = induced_ego_spec(kg, g, g, keep)
            add_task(
                f"ablate__{g}__{tag}", "real_edge_ablation", "ablation", g, g, g, pw_map[g], "induced_subset",
                surgery_note=tag, included_nbrs=spec["included_nbrs"],
                dropped_nbrs=[n for n in nbrs if n not in keep],
                n_direct_nbrs=spec["n_direct_nbrs"], n_edges=spec["n_edges"],
            )
        add_task(
            f"ablate__{g}__olfactory_kg", "real_edge_ablation", "ablation", g, "OR1A1", g, pw_map[g], "swap_full",
            surgery_note="olfactory_kg_on_real_name", included_nbrs=or1a1_nbrs,
            n_direct_nbrs=len(or1a1_nbrs), n_edges=len(or1a1_edges),
        )

    # 4. Real Discovery: Unscreened human genes (NOT in Replogle K562)
    unscr_seen = set()
    for g, pw in UNSCREENED_CURATED:
        if g in rep_ad or g not in kg or g in unscr_seen:
            continue
        unscr_seen.add(g)
        nbrs, edges = extract_ego_parts(kg, g)
        n_rep_nbr = sum(1 for n in nbrs if n in rep_ad)
        add_task(
            f"unscreened__{g}", "unscreened_real", "unscreened", g, g, g, pw, "full",
            included_nbrs=nbrs, n_direct_nbrs=len(nbrs), n_edges=len(edges), n_rep_nbr=n_rep_nbr,
        )
        if g in UNSCREENED_BLIND_10:
            add_task(
                f"unscreened_or1a1__{g}", "unscreened_blind", "unscreened_blind", g, g, "OR1A1", pw, "full_blind",
                included_nbrs=nbrs, n_direct_nbrs=len(nbrs), n_edges=len(edges), n_rep_nbr=n_rep_nbr,
            )

    out_path = ROOT / "pipeline" / "manifest_phase1.json"
    out_path.write_text(json.dumps({
        "version": "phase1-v1",
        "bench_genes": [{"gene": g, "pathway": pw, "ad_count": rep_ad[g]} for g, pw in bench_genes],
        "tasks": tasks,
    }, indent=2))

    from collections import Counter
    counts = Counter(t["group"] for t in tasks)
    print(f"Wrote {len(tasks)} tasks to {out_path}")
    print(f"Benchmark genes: {len(bench_genes)} (sparse <=4 rep nbrs: {sum(1 for t in tasks if t['group']=='real_full' and t.get('n_rep_nbr',99)<=4)})")
    for k, v in counts.items():
        print(f"  {k:22s}: {v:3d}")


if __name__ == "__main__":
    main()
