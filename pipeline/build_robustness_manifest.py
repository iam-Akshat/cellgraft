"""Generate the deterministic 64-prompt CellGraft arXiv robustness manifest.

Outputs pipeline/manifest_robustness.json covering:
  R1 (24 prompts): Multi-placeholder blinding (TAS2R1, OR51E2) on 12 diverse genes, cell_idx=0.
  R2 (24 prompts): Multi-cell zero-shot invariance (OR1A1) on 6 flagship pathways, cell_idx=1..4.
  R3 (12 prompts): Multi-cell HSPA5 competing-attractor replication (k=15, drop_upr_sensors,
                   ctrl_empty__OR1A1) across cell_idx=1..4 (k=20 is covered in R2).
  R4 ( 4 prompts): Multi-cell Causal Swap replication (Name=CDK1 + KG=HSPA5), cell_idx=1..4.
"""
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / ".tmp" / "raw"

R1_GENES = [
    ("PSMB5",   "Proteasome"),
    ("HSPA5",   "ER_Stress_UPR"),
    ("CDK1",    "CellCycle"),
    ("SF3B1",   "Spliceosome"),
    ("MED12",   "Mediator"),
    ("POLR2A",  "RNA_Pol_II"),
    ("RPL5",    "Ribosome"),
    ("KPNB1",   "NuclearTransport"),
    ("SEC61A1", "ER_Translocon"),
    ("EIF2B3",  "ISR_tRNA"),
    ("GATA1",   "Erythroid_TF"),
    ("HSPA8",   "Cytosolic_Chaperone"),
]

R1_PLACEHOLDERS = ["TAS2R1", "OR51E2"]

FLAGSHIP_SIX = [
    ("PSMB5",  "Proteasome"),
    ("HSPA5",  "ER_Stress_UPR"),
    ("CDK1",   "CellCycle"),
    ("SF3B1",  "Spliceosome"),
    ("MED12",  "Mediator"),
    ("POLR2A", "RNA_Pol_II"),
]

NEW_CELLS = [1, 2, 3, 4]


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
    kept_edges = sum(1 for a, b in edges if a in keep_set and b in keep_set)
    return {
        "source_gene": source_gene,
        "display_name": display_name,
        "included_nbrs": list(keep_nbrs),
        "n_direct_nbrs": len(keep_nbrs),
        "n_edges": kept_edges,
    }


def main():
    kg = json.load(open(RAW / "kg_sentences.json", encoding="utf-8"))
    tasks = []

    def add_task(run_id, group, kind, target_gene, kg_source_gene, display_name, pathway, mode, cell_idx, **extra):
        rec = {
            "run_id": run_id,
            "group": group,
            "kind": kind,
            "target_gene": target_gene,
            "kg_source_gene": kg_source_gene,
            "display_name": display_name,
            "pathway": pathway,
            "mode": mode,
            "cell_idx": cell_idx,
        }
        rec.update(extra)
        tasks.append(rec)

    # R1: Multi-placeholder blinding (TAS2R1, OR51E2) on 12 diverse benchmark genes, cell_idx=0 (24 prompts)
    for ph in R1_PLACEHOLDERS:
        for g, pw in R1_GENES:
            nbrs, edges = extract_ego_parts(kg, g)
            add_task(
                f"r1__{ph.lower()}__{g}",
                "r1_placeholder",
                "zero_shot",
                g,
                g,
                ph,
                pw,
                "full_blind",
                cell_idx=0,
                placeholder=ph,
                included_nbrs=nbrs,
                n_direct_nbrs=len(nbrs),
                n_edges=len(edges),
            )

    # R2: Multi-cell zero-shot invariance (OR1A1) on 6 flagship pathways, cell_idx=1..4 (24 prompts)
    for cidx in NEW_CELLS:
        for g, pw in FLAGSHIP_SIX:
            nbrs, edges = extract_ego_parts(kg, g)
            add_task(
                f"r2__cell{cidx}__or1a1__{g}",
                "r2_multicell_zeroshot",
                "zero_shot",
                g,
                g,
                "OR1A1",
                pw,
                "full_blind",
                cell_idx=cidx,
                placeholder="OR1A1",
                included_nbrs=nbrs,
                n_direct_nbrs=len(nbrs),
                n_edges=len(edges),
            )

    # R3: Multi-cell HSPA5 competing-attractor replication across cell_idx=1..4 (12 prompts)
    hspa5_nbrs, _ = extract_ego_parts(kg, "HSPA5")
    spec_k15 = induced_ego_spec(kg, "HSPA5", "OR1A1", hspa5_nbrs[:15])
    sensors = {"EIF2AK3", "ATF6", "ERN1"}
    keep_no_sensors = [n for n in hspa5_nbrs if n not in sensors]
    spec_no_sensors = induced_ego_spec(kg, "HSPA5", "OR1A1", keep_no_sensors)

    for cidx in NEW_CELLS:
        add_task(
            f"r3__cell{cidx}__density__HSPA5__k15",
            "r3_multicell_hspa5",
            "density",
            "HSPA5",
            "HSPA5",
            "OR1A1",
            "ER_Stress_UPR",
            "induced_subset",
            cell_idx=cidx,
            k_nbrs=15,
            surgery_note="top15",
            included_nbrs=spec_k15["included_nbrs"],
            dropped_nbrs=hspa5_nbrs[15:],
            n_direct_nbrs=spec_k15["n_direct_nbrs"],
            n_edges=spec_k15["n_edges"],
        )
        add_task(
            f"r3__cell{cidx}__surgery__HSPA5__drop_upr_sensors",
            "r3_multicell_hspa5",
            "surgery",
            "HSPA5",
            "HSPA5",
            "OR1A1",
            "ER_Stress_UPR",
            "induced_subset",
            cell_idx=cidx,
            surgery_note="drop_EIF2AK3_ATF6_ERN1",
            included_nbrs=spec_no_sensors["included_nbrs"],
            dropped_nbrs=sorted(sensors),
            n_direct_nbrs=spec_no_sensors["n_direct_nbrs"],
            n_edges=spec_no_sensors["n_edges"],
        )
        add_task(
            f"r3__cell{cidx}__ctrl_empty__OR1A1",
            "r3_multicell_control",
            "control",
            "OR1A1",
            None,
            "OR1A1",
            "Control",
            "empty",
            cell_idx=cidx,
            included_nbrs=[],
            n_direct_nbrs=0,
            n_edges=0,
        )

    # R4: Multi-cell Causal Swap replication (Name=CDK1 + KG=HSPA5) across cell_idx=1..4 (4 prompts)
    hspa5_nbrs_full, hspa5_edges_full = extract_ego_parts(kg, "HSPA5")
    for cidx in NEW_CELLS:
        add_task(
            f"r4__cell{cidx}__swap__CDK1__to__HSPA5",
            "r4_multicell_swap",
            "swap",
            "CDK1",
            "HSPA5",
            "CDK1",
            "CellCycle->ER_Stress_UPR",
            "swap_full",
            cell_idx=cidx,
            name_pathway="CellCycle",
            kg_pathway="ER_Stress_UPR",
            included_nbrs=hspa5_nbrs_full,
            n_direct_nbrs=len(hspa5_nbrs_full),
            n_edges=len(hspa5_edges_full),
        )

    assert len(tasks) == 64, f"Expected 64 tasks, got {len(tasks)}"
    assert len({t["run_id"] for t in tasks}) == 64, "Duplicate run_ids!"

    out_path = ROOT / "pipeline" / "manifest_robustness.json"
    out_path.write_text(
        json.dumps(
            {
                "version": "robustness-v1",
                "r1_genes": [g for g, _ in R1_GENES],
                "r1_placeholders": ["OR1A1"] + R1_PLACEHOLDERS,
                "flagship_six": [g for g, _ in FLAGSHIP_SIX],
                "cell_indices": [0] + NEW_CELLS,
                "tasks": tasks,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    counts = Counter(t["group"] for t in tasks)
    print(f"Wrote {len(tasks)} tasks to {out_path}")
    for k, v in counts.items():
        print(f"  {k:24s}: {v:3d}")


if __name__ == "__main__":
    main()
