# CellGraft

**Test whether a virtual human cell actually reads its biological knowledge graph—by blindfolding genes, transplanting neighborhoods across pathways, and dissecting graph-driven phase transitions inside one embedded Relate store.**

Google DeepMind's [CellGemma](https://huggingface.co/google/cellgemma-e4b) predicts how a K562 human cell responds to a CRISPR gene knockdown from two inputs: the gene's **name**, and its **20-partner STRING protein-interaction ego-subgraph**.

**We tested the graph instead of trusting it.** We renamed 59 critical human genes to `OR1A1`—an olfactory smell receptor that is completely turned OFF (`0.000` expression) in K562 blood cells and absent from Replogle's CRISPR screen—and fed CellGemma *only* their STRING interaction subgraph. Blinded to `OR1A1`, CellGemma still matched real wet-lab Replogle K562 CRISPR responses at mean cosine **`+0.773`** (vs **`+0.785`** with real gene names; **45 / 59** within ≤1-hop Top-10 out of 2,058 lab knockdowns, median rank **#6 direct / #2 1-hop**). Removing the graph (`name_only`) collapsed retrieval from median rank **#4 → #296** (paired Wilcoxon `p = 0.0068`).

**Graph transplants override gene names 30 out of 30 times.** Across a full `6 × 5` directed swap matrix (`PSMB5`, `HSPA5`, `CDK1`, `SF3B1`, `MED12`, `POLR2A`), keeping Gene A's real name while transplanting Gene B's STRING subgraph flipped predictions to Gene B in **30 / 30** swaps (**29 / 30** by `> +0.05`, **30 / 30** ≤1-hop Top-10, median rank **#4** vs **#248**, Wilcoxon `p = 9.31 × 10⁻¹⁰`). Putting `HSPA5`'s network onto `CDK1` caused the top 9 predicted genes (`SDF2L1, HSP90B1, PDIA4, CRELD2, HERPUD1, MANF, PDIA6, NUCB2, DDIT3`) to match Replogle K562's true `HSPA5` ranks #1–#8 exclusively.

**Competing subgraph attractors inside the virtual cell.** Scrubbing `HSPA5`'s ego-graph density from `k = 1 → 20` on `OR1A1` revealed a sharp phase transition: from `k = 5` to `k = 18` (83 edges), predictions lock into the **PERK/CHOP Integrated Stress Response** (`4/4` markers: `DDIT3, DDIT4, TRIB3, ATF5`; `0–1/7` ER chaperones). **Deleting the 3 UPR sensor edges (`EIF2AK3, ATF6, ERN1`)** immediately flips the cell into the **`7/7` ER-lumenal chaperone UPR program** at only 52 edges (`k = 15`), whereas keeping them requires all 20 partners (93 edges) to outvote them.

## Quick start

Needs Python 3.10+ and [uv](https://docs.astral.sh/uv/). No GPU, server, API key, or account: everything runs locally on the shipped 6.0 MB Relate directory store.

```bash
uv run cellgraft list                                    # 16 named Cypher 25 questions
uv run cellgraft ask benchmark_summary                   # Real vs OR1A1 vs swaps vs name_only
uv run cellgraft ask swap_gene_flip name_gene=CDK1 kg_gene=HSPA5
uv run cellgraft ask hspa5_branch_switch                 # PERK/CHOP ISR -> ER-lumen UPR switch
uv run cellgraft ask trace_causal_bridge gene=HSPA5      # Cypher 25 QPP (1-3 hop STRING bridges)
python3 -m http.server -d web 8000                       # Relate 1.5.0 WebAssembly interactive story
```

**AI assistants (MCP):** `.mcp.json` runs `uv run --extra mcp cellgraft mcp`, exposing `schema`, `cypher`, and all 16 named questions read-only over stdio (`--notes` enables writable `(:Note)-[:ABOUT]->(:Gene)` annotations).

## Live Edgetic / PPI-Drug Simulator

The **`Live Simulator`** tab in `web/` turns CellGraft into an interactive edgetic / protein-protein-interaction (PPI) drug simulator across all **19,881 human STRING ego-genes**—pre-wired to a serverless split CPU+GPU Modal backend (`backend/modal_app.py`) with **$0 idle cost** (`min_containers=0`, `scaledown_window=180`, GPU memory snapshots enabled on the A100 class):

- **Split CPU + GPU architecture (`modal.App("cellgraft-live")`):**
  - **CPU web API (`0.5 vCPU`, `$0` GPU while browsing):** `GET /health`, `GET /genes?q=&limit=20` (instant search across 19,881 genes), `GET /gene/{symbol}` (20 STRING partners + induced inter-partner edges), `POST /simulate/start` + `GET /simulate/{call_id}` (async submit-then-poll so cold starts never hit HTTP timeouts), and `POST /simulate` (sync wrapper once warm).
  - **On-demand A100 GPU engine (`CellGemmaEngine`):** caches `google/cellgemma-e4b` weights on Modal volume `cellgraft-hf-cache` (`/cache/hf`, offline-first `local_files_only=True` + Modal GPU memory snapshots), builds the exact induced ego-subgraph prompt from `pipeline/run_phase1.py`, runs greedy decoding (`max_new_tokens=384`, ~28.5 s warm on A100), and scores against all **2,058 Replogle K562** wet-lab targets (`direct_rank`, `hop1_rank`, `cos_truth`, `cos_vs_null`, `kg_specificity`, and canonical ISR/UPR alarm counts).
- **Interactive Browser Workbench + Live Relate WASM Write-Back:**
  - **5 one-click edgetic presets:** `HSPA5` (snip 3 UPR sensors `EIF2AK3/ATF6/ERN1`), `MDM2` (disrupt `MDM2–TP53`), `MYC` (disrupt `MYC–MAX`), `PSMB8` (unscreened immunoproteasome), and `CDK1 ← Graft HSPA5 Web`.
  - Click any spoke edge or partner node to snip/restore it (updating surviving inter-partner clique chords live) or rewire a custom partner edge.
  - Every live GPU result is written directly into the browser's live **Relate 1.5.0 WebAssembly** store (`(:Run {group: 'live_surgery'})` + `:INCLUDED_NBR`, `:DROPPED_NBR`, `:PRED_UP`, `:PRED_DOWN`, `:PHENOCOPIES`), powering the **KG Specificity Trust Gauge**, **Before-vs-After Diff**, **live Cypher 25 QPP 1–3 hop causal bridge SVG**, and **Session Lab Notebook** with **Export Cypher Replay**.

```bash
# Deploy backend (requires Modal volumes cellgraft-hf-cache, cellgraft-assets & secret huggingface-secret)
modal deploy backend/modal_app.py

# Serve the web UI (includes Interactive Story, Live Simulator, and Cypher 25 Console)
python3 -m http.server -d web 8000

# Smoke test the deployed Modal API
URL="https://iam-akshat--cellgraft-live-web.us-east.modal.run"
curl -s "$URL/health"
curl -s "$URL/gene/HSPA5"
curl -s -X POST "$URL/simulate/start" -H 'content-type: application/json' \
  -d '{"target_gene":"HSPA5","display_name":"OR1A1","cell_idx":0,"included_neighbors":["HSP90B1","PDIA3","HYOU1","CANX","DNAJC10","SIL1","DNAJB11","P4HB","MANF","CALR","PDIA6","SIGMAR1","PDIA4","DNAJC1","DNAJB9","HSPA8","DERL1"]}'
# -> {"call_id":"fc-..."} then poll GET $URL/simulate/<call_id> (warm run: direct_rank=#3/2,058, cos=+0.7512, kg_specificity=1.0, upr=7/7, ~28.5s on A100)
```

## How we use Relate, and why

| | |
|---|---|
| **Mode** | Embedded persistent directory store (`relate-db==1.5.0`), opened `read_only=True` |
| **Store** | `data/cellgraft.relate` (**6.0 MB**, committed; opens in **342 ms**) |
| **Graph size** | **22,802 nodes** (`20,413 Gene`, `2,058 GroundTruth`, `292 Run`, `39 Pathway`) and **433,373 relationships** |
| **Browser** | `web/` loads `web/data/cellgraft.json` (2.54 MB) into **Relate 1.5.0 WebAssembly** in a Web Worker and runs all 16 Cypher 25 queries live in `1.9–87 ms` |

Three distinct biological graphs collide on the same 20,413 `:Gene` nodes: (1) the **STRING** top-20 ego-interaction network (`:EGO_NBR`), (2) **292 CellGemma causal surgeries** (`:Run` linked to `:INCLUDED_NBR`, `:DROPPED_NBR`, `:PRED_UP`, `:PRED_DOWN`, `:PHENOCOPIES`), and (3) **2,058 wet-lab Replogle K562 CRISPR profiles** (`:GroundTruth` linked to `:TRUE_UP`, `:TRUE_DOWN`).

**Graph store vs flat files (`uv run --extra build python scripts/compare_flat.py`):**
- `06_swap_gene_flip` (join swap predictions to both donor and original wet-lab truth): **`2.5 ms`** (17 lines Cypher) vs `81 ms` (37 lines Python over 105 MB raw files) — **exact match (32× faster)**.
- `14_trace_causal_bridge` (**Cypher 25 quantified path pattern** `(()-[:EGO_NBR]->()){1,3}` from any gene to its top CellGemma phenocopies): **`9.7 ms`** (10 lines Cypher) vs `706 ms` (59 lines Python BFS) — **73× faster**.

## Honest limits

- **Densely screened complexes:** When 17–19 of a gene's 20 STRING neighbors are already in Replogle K562, simple 1-hop neighbor averaging matches CellGemma. CellGemma's verified edge is in **sparse neighborhoods (`≤4` Replogle neighbors, `n = 17`)**: **`+0.701` vs `+0.525`** (**12 / 17 wins**, Wilcoxon `p = 0.0153`).
- **Null-prior fallback:** **16 / 59** blinded runs stay near the empty-`OR1A1` K562 erythroid baseline (`cos_vs_null ≥ 0.45`, e.g., `GAB2`, `VPS29`, `DLD`, `EIF5A`). Every `:Run` stores `cos_vs_null` and `kg_specificity` so weak subgraphs are flagged explicitly (`cellgraft ask null_prior_failures`).
- **Unscreened gene blinding (`n = 8`):** 4 / 8 (`ERN1`, `LMO2`, `PSMB8`, `CDK4`) agree strongly (`10–11 / 20` shared top UP genes) when blinded to `OR1A1`, while 4 / 8 diverge—showing gene-name priors still influence unscreened targets.
- **Scope & robustness:** Phase 1 runs K562 control cell 0 with greedy decoding and Stage 1 ranked `+GENE/-GENE` tokens (Stage 2 `ExpressionDecoder` raw deltas degraded retrieval rank in Phase 0). Multi-cell (`cells 0–4`, `n = 5`) and multi-placeholder (`OR1A1`, `OR2M7`, `OR51E2`) invariance checks confirm the core effects replicate across cells and silent placeholders — see [docs/results.md](docs/results.md) and [docs/robustness.md](docs/robustness.md).

## Repo map

`data/cellgraft.relate` embedded Relate store (6.0 MB) · `backend/modal_app.py` serverless split CPU+GPU Modal app · `queries/` 16 named Cypher 25 questions · `cellgraft/` Python API, CLI, MCP server · `pipeline/` manifest generator and resumable Colab GPU runner · `scripts/` `build_store.py`, `export_web.py`, `compare_flat.py`, `eval_robustness.py`, `prepare_modal_assets.py`, `demo_tts_elevenlabs.py` · `web/` Relate 1.5.0 WebAssembly interactive story + Live Simulator + `web/test/wasm_check.mjs` · `notebooks/` `01_explore.ipynb` (no GPU), `02_regenerate_on_colab.ipynb` (GPU) · `docs/` [schema](docs/schema.md), [results](docs/results.md), [robustness](docs/robustness.md), [Relate details](docs/relate.md), [reproduction](docs/reproduce.md), [credits](docs/credits.md).

## Optional external services & keys

All core CellGraft flows (`uv run cellgraft ...`, local `web/` Interactive Story & Cypher 25 Console, MCP server, and tests) run **100% locally with no GPU, paid service, API key, or account**. Optional extras:

- **Live Simulator GPU backend (`backend/modal_app.py`):** Runs `google/cellgemma-e4b` on **Modal** (requires a Modal secret named `huggingface-secret` containing `HF_TOKEN` to download weights into volume `cellgraft-hf-cache`; see [docs/reproduce.md](docs/reproduce.md)).
- **Demo voiceover regeneration (`scripts/demo_tts_elevenlabs.py`):** Optional `tts` extra using ElevenLabs (`ELEVENLABS_API_KEY` in gitignored `.env`).

## Licences & Disclaimer

Code, queries, and docs: **MIT** (`LICENSE`). CellGemma (`google/cellgemma-e4b`): **Apache 2.0**. Replogle 2022 K562 essential pseudobulk & STRING ego-subgraphs: **CC BY 4.0**. Relate (`relate-db` 1.5.0 & vendored `@relate/relate-wasm` 1.5.0): **Apache 2.0**. Details & AI disclosures: [docs/credits.md](docs/credits.md).

*CellGraft is an independent open-source project created for the Neo4j Relate Hackathon and is not affiliated with or endorsed by Neo4j.*
