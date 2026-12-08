# How CellGraft Uses Relate

## Mode & Deployment

- **Engine:** `relate-db==1.5.0`, embedded directly from Python (no database server, Docker container, cloud account, or API key).
- **Store format:** Persistent directory store at `data/cellgraft.relate` (committed in git; ~7–10 MB total across Parquet parts, `manifest.json`, `.relate/schema/schema.cypher`, and WAL header).
- **Read-only guarantee:** Every read tool (`cellgraft` CLI, MCP server without `--notes`, `notebooks/01_explore.ipynb`, `scripts/compare_flat.py`) opens the store with `read_only=True`. Our test suite (`tests/test_smoke.py`) verifies byte-for-byte immutability before and after running all 16 queries.
- **Browser build:** `web/` ships Relate 1.5.0 WebAssembly (`web/vendor/relate/`) running in a Web Worker over `web/data/cellgraft.json`, executing the exact same Cypher 25 queries live in the browser.

## Why One Graph Instead of Flat Files

CellGemma's input is already a graph (19,881 human STRING ego-subgraphs), its interventions are graph surgeries (adding, ablating, or swapping STRING edges), and its ground truth is a bipartite perturbation-to-gene network (2,058 Replogle K562 knockdowns × differentially expressed targets). Joining all three layers on shared `:Gene` nodes makes cross-experiment diffs, swap gene-origin attribution, and multi-hop causal bridge tracing single Cypher queries:

- `queries/06_swap_gene_flip.cypher` joins a counterfactual swap's predicted `PRED_UP` targets directly against both the donor KG's and original gene's Replogle `TRUE_UP` ground truth (~12 ms in Relate vs ~60 ms + 37 LOC over raw AnnData/JSON).
- `queries/14_trace_causal_bridge.cypher` uses a **Cypher 25 quantified path pattern** (`(()-[:EGO_NBR]->()){1,3}`) to trace 1–3 hop STRING bridges from any gene to its top CellGemma-predicted Replogle phenocopies (~11 ms in Relate vs ~690 ms + 59 LOC in Python BFS over 105 MB of raw files).

## Relate Notes & Limits

- **Directory marker files:** `.relate.lock` and `wal/.relate.lock` are committed so read-only opens work immediately after `git clone`; `.relate.writer` and `wal/.relate.writer` are gitignored.
- **Browser export:** Relate WASM operates in memory rather than opening a local directory store directly, so `scripts/export_web.py` exports a compact JSON bundle (`web/data/cellgraft.json`) loaded into Relate WASM on startup.
