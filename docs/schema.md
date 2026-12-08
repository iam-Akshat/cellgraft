# The CellGraft Graph Model

The store is `data/cellgraft.relate`, a [Relate](https://github.com/relatedb/relate) store in directory mode opened read-only by every tool (`relate-db==1.5.0`). Print this model at any time with `uv run cellgraft schema`.

## Diagram

```mermaid
graph LR
  Pathway -- CONTAINS --> Gene
  Gene -- "EGO_NBR {rank}" --> Gene
  GroundTruth -- OF_GENE --> Gene
  GroundTruth -- "TRUE_UP / TRUE_DOWN {rank, z}" --> Gene
  Run -- TARGETED --> Gene
  Run -- USED_KG_OF --> Gene
  Run -- "INCLUDED_NBR / DROPPED_NBR {rank}" --> Gene
  Run -- "PRED_UP / PRED_DOWN {rank}" --> Gene
  Run -- "PHENOCOPIES {rank, cos}" --> GroundTruth
```

## Nodes

| Label | One per | Key properties |
|---|---|---|
| `Gene` | human gene in STRING ego-graphs, Replogle targets, or measured genes (~20,000) | `symbol`, `k562_expr`, `in_replogle_targets`, `in_replogle_var`, `replogle_ad`, `pathway`, `n_string_nbrs`, `n_rep_nbrs`, `is_housekeeping` |
| `Pathway` | curated biological complex or module | `name`, `n_bench_genes`, `n_unscreened_genes` |
| `GroundTruth` | Replogle 2022 K562 essential Perturb-seq knockdown (2,058) | `target`, `ad_count`, `pathway`, `n_up_sig`, `n_dn_sig`, `top_up`, `top_dn` |
| `Run` | CellGemma perturbation experiment (292) | `run_id`, `group`, `kind`, `target_gene`, `kg_source_gene`, `display_name`, `pathway`, `mode`, `k_nbrs`, `surgery_note`, `n_direct_nbrs`, `n_edges`, `n_rep_nbr`, `cos_truth`, `direct_rank`, `hop1_rank`, `cos_name_truth`, `name_direct_rank`, `follows_graph`, `cos_vs_real`, `cos_vs_null`, `kg_specificity`, `passes_specificity`, `string_1hop_cos`, `delta_vs_string`, `top1_match`, `top1_cos`, `top_up`, `top_dn` |
| `Note` | optional researcher/agent annotation (`--notes`) | `text`, `author`, `at` |

## Relationships

| Type | Pattern | Meaning |
|---|---|---|
| `CONTAINS` | `(:Pathway)-[:CONTAINS]->(:Gene)` | Curated pathway/complex membership |
| `EGO_NBR {rank}` | `(:Gene)-[:EGO_NBR]->(:Gene)` | STRING top-20 direct neighbor (rank 1..20) used by CellGemma |
| `OF_GENE` | `(:GroundTruth)-[:OF_GENE]->(:Gene)` | Links each Replogle perturbation signature to its knocked-down gene |
| `TRUE_UP / TRUE_DOWN {rank, z}` | `(:GroundTruth)->(:Gene)` | Top 30 non-housekeeping up/downregulated genes in Replogle K562 |
| `TARGETED` | `(:Run)-[:TARGETED]->(:Gene)` | Gene benchmarked or targeted by the run |
| `USED_KG_OF` | `(:Run)-[:USED_KG_OF]->(:Gene)` | Donor gene whose STRING ego-subgraph was supplied to CellGemma |
| `INCLUDED_NBR / DROPPED_NBR {rank}` | `(:Run)->(:Gene)` | Exact STRING direct neighbors supplied or ablated in the prompt |
| `PRED_UP / PRED_DOWN {rank}` | `(:Run)->(:Gene)` | Top 40 non-housekeeping genes predicted up/downregulated by CellGemma |
| `PHENOCOPIES {rank, cos}` | `(:Run)-[:PHENOCOPIES]->(:GroundTruth)` | Top 10 closest Replogle K562 ground-truth perturbations (target excluded) |

## Indexes & On-Disk Layout

- Indexes: `Gene.symbol`, `Pathway.name`, `GroundTruth.target`, `Run.run_id`, `Run.group`.
- Marker files `.relate.lock` and `wal/.relate.lock` are committed so read-only opens work out of the box; `.relate.writer` and `wal/.relate.writer` are gitignored.
