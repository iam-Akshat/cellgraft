"""Export a compact JSON bundle of data/cellgraft.relate for Relate WebAssembly (web/data/).

Includes 100% of Run nodes, all Pathway nodes, every Gene touched by any experiment
(targets, STRING neighbors, top-20 predicted UP/DOWN genes, and 2-hop bridge genes),
all matching Replogle GroundTruth profiles, and all 16 named Cypher queries.

Usage:
  uv run python scripts/export_web.py [STORE] [OUT_DIR]
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from cellgraft import CellGraft  # noqa: E402


def main():
    store = sys.argv[1] if len(sys.argv) > 1 else str(ROOT / "data" / "cellgraft.relate")
    out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else (ROOT / "web" / "data")
    out_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    cg = CellGraft(store, read_only=True)

    runs = [r["r"] for r in cg.cypher("MATCH (r:Run) RETURN properties(r) AS r ORDER BY r.group, r.run_id")]
    pathways = [r["p"] for r in cg.cypher("MATCH (p:Pathway) RETURN properties(p) AS p ORDER BY p.name")]

    # Collect every relevant GroundTruth (benchmarked, swapped, or in top-10 phenocopies)
    gt_syms = {
        r["t"]
        for r in cg.cypher(
            "MATCH (r:Run)-[:PHENOCOPIES]->(gt:GroundTruth) RETURN DISTINCT gt.target AS t "
            "UNION MATCH (r:Run)-[:TARGETED]->(g:Gene)<-[:OF_GENE]-(gt:GroundTruth) RETURN DISTINCT gt.target AS t "
            "UNION MATCH (r:Run)-[:USED_KG_OF]->(g:Gene)<-[:OF_GENE]-(gt:GroundTruth) RETURN DISTINCT gt.target AS t"
        )
    }
    gts = [
        r["g"]
        for r in cg.cypher(
            "MATCH (gt:GroundTruth) WHERE gt.target IN $syms RETURN properties(gt) AS g ORDER BY gt.target",
            syms=sorted(gt_syms),
        )
    ]

    # Collect all Gene nodes touched by runs, ground truths, or 1-hop STRING neighborhoods of targets
    gene_syms = set(gt_syms)
    for row in cg.cypher(
        "MATCH (r:Run)-[:TARGETED|USED_KG_OF|INCLUDED_NBR|DROPPED_NBR]->(g:Gene) RETURN DISTINCT g.symbol AS s "
        "UNION MATCH (r:Run)-[p:PRED_UP|PRED_DOWN]->(g:Gene) WHERE p.rank <= 20 RETURN DISTINCT g.symbol AS s "
        "UNION MATCH (gt:GroundTruth)-[t:TRUE_UP|TRUE_DOWN]->(g:Gene) WHERE gt.target IN $gts AND t.rank <= 20 RETURN DISTINCT g.symbol AS s "
        "UNION MATCH (r:Run)-[:TARGETED|USED_KG_OF]->(src:Gene)-[:EGO_NBR]->(nb:Gene) RETURN DISTINCT nb.symbol AS s",
        gts=sorted(gt_syms),
    ):
        gene_syms.add(row["s"])

    # Also add 2-hop intermediate genes that connect any Run target to its top-3 phenocopies
    for row in cg.cypher(
        "MATCH (r:Run)-[:TARGETED]->(src:Gene), (r)-[ph:PHENOCOPIES]->(gt:GroundTruth)-[:OF_GENE]->(dst:Gene) "
        "WHERE ph.rank <= 3 AND src <> dst "
        "MATCH (src)-[:EGO_NBR]->(mid:Gene)-[:EGO_NBR]->(dst) "
        "RETURN DISTINCT mid.symbol AS s"
    ):
        gene_syms.add(row["s"])

    genes = [
        r["g"]
        for r in cg.cypher(
            "MATCH (g:Gene) WHERE g.symbol IN $syms RETURN properties(g) AS g ORDER BY g.symbol",
            syms=sorted(gene_syms),
        )
    ]

    # Edges
    pw_contains = cg.cypher(
        "MATCH (p:Pathway)-[:CONTAINS]->(g:Gene) WHERE g.symbol IN $syms RETURN p.name AS p, g.symbol AS g",
        syms=sorted(gene_syms),
    )
    ego_nbrs = cg.cypher(
        "MATCH (a:Gene)-[e:EGO_NBR]->(b:Gene) WHERE a.symbol IN $syms AND b.symbol IN $syms "
        "RETURN a.symbol AS s, b.symbol AS t, e.rank AS r",
        syms=sorted(gene_syms),
    )
    true_up = cg.cypher(
        "MATCH (gt:GroundTruth)-[e:TRUE_UP]->(g:Gene) WHERE gt.target IN $gts AND e.rank <= 20 "
        "RETURN gt.target AS gt, g.symbol AS g, e.rank AS r, e.z AS z",
        gts=sorted(gt_syms),
    )
    true_dn = cg.cypher(
        "MATCH (gt:GroundTruth)-[e:TRUE_DOWN]->(g:Gene) WHERE gt.target IN $gts AND e.rank <= 20 "
        "RETURN gt.target AS gt, g.symbol AS g, e.rank AS r, e.z AS z",
        gts=sorted(gt_syms),
    )
    inc_nbrs = cg.cypher(
        "MATCH (r:Run)-[e:INCLUDED_NBR]->(g:Gene) RETURN r.run_id AS rid, g.symbol AS g, e.rank AS r"
    )
    drp_nbrs = cg.cypher(
        "MATCH (r:Run)-[e:DROPPED_NBR]->(g:Gene) RETURN r.run_id AS rid, g.symbol AS g, e.rank AS r"
    )
    pred_up = cg.cypher(
        "MATCH (r:Run)-[e:PRED_UP]->(g:Gene) WHERE e.rank <= 20 RETURN r.run_id AS rid, g.symbol AS g, e.rank AS r"
    )
    pred_dn = cg.cypher(
        "MATCH (r:Run)-[e:PRED_DOWN]->(g:Gene) WHERE e.rank <= 20 RETURN r.run_id AS rid, g.symbol AS g, e.rank AS r"
    )
    phenos = cg.cypher(
        "MATCH (r:Run)-[e:PHENOCOPIES]->(gt:GroundTruth) RETURN r.run_id AS rid, gt.target AS gt, e.rank AS r, e.cos AS c"
    )

    overview = cg.run("overview")
    rel_count = cg.cypher("MATCH ()-[r]->() RETURN count(r) AS n")[0]["n"]
    queries = [
        {"name": n, "title": q.title, "about": q.about, "params": q.params, "cypher": q.cypher}
        for n, q in cg.queries.items()
    ]
    cg.close()

    bundle = {
        "meta": {
            "model": "google/cellgemma-e4b",
            "relate": "1.5.0",
            "full_overview": overview,
            "full_relationships": rel_count,
            "n_runs": len(runs),
            "n_genes_web": len(genes),
            "n_gt_web": len(gts),
            "n_ego_edges_web": len(ego_nbrs),
        },
        "pathways": pathways,
        "genes": genes,
        "ground_truths": gts,
        "runs": runs,
        "edges": {
            "pw_contains": [[r["p"], r["g"]] for r in pw_contains],
            "ego_nbr": [[r["s"], r["t"], r["r"]] for r in ego_nbrs],
            "true_up": [[r["gt"], r["g"], r["r"], r["z"]] for r in true_up],
            "true_dn": [[r["gt"], r["g"], r["r"], r["z"]] for r in true_dn],
            "inc_nbr": [[r["rid"], r["g"], r["r"]] for r in inc_nbrs],
            "drp_nbr": [[r["rid"], r["g"], r["r"]] for r in drp_nbrs],
            "pred_up": [[r["rid"], r["g"], r["r"]] for r in pred_up],
            "pred_dn": [[r["rid"], r["g"], r["r"]] for r in pred_dn],
            "pheno": [[r["rid"], r["gt"], r["r"], r["c"]] for r in phenos],
        },
    }

    out_bundle = out_dir / "cellgraft.json"
    out_bundle.write_text(json.dumps(bundle, separators=(",", ":")), encoding="utf-8")
    (out_dir / "queries.json").write_text(json.dumps(queries, indent=2), encoding="utf-8")
    size_mb = out_bundle.stat().st_size / (1024 * 1024)
    print(
        f"Exported web bundle: {size_mb:.2f} MB ({len(runs)} runs, {len(genes)} genes, "
        f"{len(gts)} ground_truths, {len(ego_nbrs)} STRING ego edges) in {time.time()-t0:.1f}s"
    )


if __name__ == "__main__":
    main()
