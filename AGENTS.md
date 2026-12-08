# AGENTS.md — CellGraft

Agent context for **CellGraft**: a causal knowledge-graph surgery workbench and **Live Edgetic / PPI-Drug Simulator** combining **Google DeepMind CellGemma (`google/cellgemma-e4b`)**, **Replogle 2022 K562 Perturb-seq ground truth**, **Relate 1.5.0** (embedded Python + browser WebAssembly), and a **serverless Modal split CPU + A100 GPU backend**.

---

## 1. Architecture & Repo Map

| Path | Role |
|---|---|
| `data/cellgraft.relate/` | Committed `6.0 MB` embedded Relate 1.5.0 directory store (`22,802` nodes, `433,373` rels). Opened `read_only=True`. |
| `cellgraft/` | Python package: `graph.py` (Relate wrapper + query loader), `cli.py` (`list`, `ask`, `cypher`, `schema`, `mcp`), `mcp_server.py` (read-only stdio MCP; `--notes` adds writable `:Note`). |
| `queries/` | 16 named Cypher 25 `.cypher` files (`01_overview` … `16_gene_profile`), including QPP 1–3 hop bridge `14_trace_causal_bridge.cypher`. |
| `backend/modal_app.py` | Serverless Modal app (`cellgraft-live`): lightweight CPU FastAPI router (`$0` GPU while browsing 19,881 genes) + on-demand A100 GPU `CellGemmaEngine` (`min_containers=0`, `scaledown_window=180`, GPU memory snapshots). |
| `web/` | Zero-build vanilla HTML/CSS/ES-module UI (`index.html`, `app.js`, `style.css`) + Relate 1.5.0 WASM Web Worker (`worker.js`, `vendor/relate/`, `data/cellgraft.json`, `data/queries.json`). Three tabs: **Interactive Story** (3Blue1Brown-style 5-act explainer), **Live Simulator** (click-to-snip workbench + live WASM write-back), and **Live Cypher 25 Console**. |
| `web/test/wasm_check.mjs` | Node.js verification harness for Relate 1.5.0 WASM (all 16 queries + `live_surgery` write-back + live QPP bridge + offline fallback search). |
| `pipeline/` | Manifest generators and resumable Colab L4 GPU runners for Phase 1 (`292` prompts) and robustness (`64` multi-cell/multi-placeholder prompts). |
| `scripts/` | Offline/build scripts: `build_store.py`, `export_web.py`, `compare_flat.py`, `eval_robustness.py`, `prepare_modal_assets.py`. |
| `tests/test_smoke.py` | End-to-end Python smoke test (16 queries, MCP server, read-only byte-for-byte immutability of `data/cellgraft.relate`). |
| `docs/` | `schema.md`, `results.md`, `robustness.md`, `relate.md`, `reproduce.md`, `credits.md`. |
| `.mcp.json` | Registers `uv run --extra mcp cellgraft mcp` for MCP-capable clients. |
| `.tmp/` | Gitignored scratch & raw data (`K562_essential_normalized_bulk_01.h5ad`, `kg_sentences.json`, `controls_sample.json`, `modal_assets/`). Never commit. |

---

## 2. Common Commands

```bash
# Python CLI (no GPU / no server)
uv run cellgraft list
uv run cellgraft ask benchmark_summary
uv run cellgraft ask hspa5_branch_switch
uv run cellgraft ask trace_causal_bridge gene=HSPA5
uv run cellgraft cypher "MATCH (g:Gene {symbol:'HSPA5'}) RETURN g"
uv run cellgraft schema

# Tests (run both after any code/query/web change)
uv run python tests/test_smoke.py data/cellgraft.relate
node web/test/wasm_check.mjs

# Local web server (serves Interactive Story + Live Simulator + Cypher Console)
python3 -m http.server -d web 8765 --bind 127.0.0.1

# Deploy Modal backend (requires Modal volumes cellgraft-assets, cellgraft-hf-cache & secret huggingface-secret)
modal deploy backend/modal_app.py

# Re-export web JSON snapshot after rebuilding data/cellgraft.relate
uv run python scripts/export_web.py

# Flat-file vs Relate benchmark
uv run --extra build python scripts/compare_flat.py
```

---

## 3. Critical Invariants (Do Not Break)

### 3.1 Relate 1.5.0 Store & Cypher Schema
- **Lock files must stay committed:** `data/cellgraft.relate/.relate.lock` and `data/cellgraft.relate/wal/.relate.lock` MUST remain tracked in git; `relate.connect(..., read_only=True)` fails without them.
- **Immutability:** `tests/test_smoke.py` asserts byte-for-byte immutability of `data/cellgraft.relate` under read-only queries and MCP calls. Do not open it read-write unless intentionally rebuilding with `scripts/build_store.py`.
- **`GroundTruth` key property:** Keyed on `target` (e.g., `(:GroundTruth {target: 'HSPA5'})`), **NOT** `target_gene`. (`:Run` uses `target_gene` and `kg_source_gene`.)
- **Relate WASM write-back order (`web/worker.js`):** In Relate Cypher, `MATCH` on a missing node causes downstream edge `CREATE`s to silently no-op. In `record_live_run`, always `MERGE` all referenced `:Gene` (and defensively `:GroundTruth`) nodes **before** creating `:TARGETED`, `:USED_KG_OF`, `:INCLUDED_NBR`, `:DROPPED_NBR`, `:PRED_UP`, `:PRED_DOWN`, or `:PHENOCOPIES` edges.
- **Live QPP bridge filter:** `queries/14_trace_causal_bridge.cypher` filters `r.group IN ['unscreened_real', 'or1a1_zero_shot']`. The Live Simulator tab uses a separate `r.group = 'live_surgery'` variant so live runs are traced independently.

### 3.2 CellGemma Prompt, Scoring & Canonical Marker Parity
- **Byte-exact prompt parity:** `backend/modal_app.py` (`build_live_pert_text`, `build_prompt_text`) must remain byte-identical to `pipeline/run_phase1.py` / `pipeline/run_robustness.py` (`<bos><|turn>user\n...<turn|>\n<|turn>model\n`, `do_sample=False`, `max_new_tokens=384` so all ~96 `+GENE` and ~96 `-GENE` tokens are emitted without truncating `-GENE`).
- **Model architecture & deps:** `google/cellgemma-e4b` uses `gemma4_text` (saved with `transformers 5.18.0.dev0`), so the Modal GPU image requires `transformers>=5.18,<6`.
- **Stage 1 scoring formula:** Score ranked `+GENE`/`-GENE` tokens via rank-weighted cosine (`±1 / log2(rank + 2)`) against the 2,058 Replogle K562 Z-score profiles, excluding `{target_gene, display_name}` and housekeeping genes (`MT-*`, `RPL*`, `RPS*`).
- **Hallucination / baseline-drift metric:** Always pair retrieval scores with `cos_vs_null` (cosine vs the cell-matched empty-`OR1A1` baseline in `null_vecs[cell_idx]`) and `kg_specificity = 1 - max(0, cos_vs_null)`.
- **Canonical `HSPA5` competing-attractor panels** (counted in top-20 non-HK predicted UP genes — keep identical across `backend/modal_app.py`, `scripts/eval_robustness.py`, `docs/robustness.md`, and `web/`):
  - `ISR_MARKERS = {"DDIT3", "DDIT4", "TRIB3", "ATF5"}`
  - `UPR_MARKERS = {"PDIA4", "SDF2L1", "HSP90B1", "CRELD2", "PDIA6", "HERPUD1", "MANF"}`

### 3.3 Serverless Modal Backend (`backend/modal_app.py`)
- **Zero idle GPU cost:** Always keep `min_containers=0` and `scaledown_window=180` on `CellGemmaEngine`, and keep `GET /health`, `GET /genes`, and `GET /gene/{symbol}` on the separate CPU `@modal.asgi_app()` (`cpu=0.5`, `memory=2048`) so browsing never wakes a GPU.
- **A100 + GPU memory snapshots:** `CellGemmaEngine` uses `gpu="A100"`, `enable_memory_snapshot=True`, `experimental_options={"enable_gpu_snapshot": True}`, `@modal.enter(snap=True)`, `local_files_only=True` (with online fallback), and `device_map={"": 0}` so cached cold starts skip HF Hub round-trips and restore VRAM from snapshot.
- **Modal 1.6.4 API gotchas:**
  - Use `modal.Image.debian_slim(python_version="3.11")` (NOT `python=`).
  - Use sync `def` FastAPI route handlers (NOT `async def`) when calling Modal `FunctionCall.from_id` / `.spawn()` / `.remote()`.
  - Use `call.object_id` (NOT `call.id`) on `FunctionCall`.
  - In `GET /simulate/{call_id}`, catch `TimeoutError` **before** `Exception` (`call.get(timeout=0)` raises `TimeoutError` while running).
  - Browser clients must use async `POST /simulate/start` + poll `GET /simulate/{call_id}` (not blocking `POST /simulate`) so cold boots never hit Modal's HTTP gateway timeout.
- **Modal resources (profile `iam-akshat`):**
  - App: `cellgraft-live` → `https://iam-akshat--cellgraft-live-web.us-east.modal.run`
  - Volumes: `cellgraft-assets` (`controls_sample.json`, `kg_sentences.json`, `replogle_k562_ref.npz`), `cellgraft-hf-cache` (`/cache/hf`)
  - Secret: `huggingface-secret` (`HF_TOKEN`)

### 3.4 Web UI (`web/`)
- Keep `web/` **zero-build** (plain HTML, CSS, vanilla ES modules; no Node bundler required at runtime).
- Never modify vendored Relate WASM files under `web/vendor/relate/`.
- Preserve all three tabs (`Interactive Story`, `Live Simulator`, `Live Cypher 25 Console`) and ensure tables sit inside `.table-wrap` without clipping.
- `web/app.js` pre-wires `DEFAULT_MODAL_URL` and lets users override it via **Endpoint Settings** (`localStorage`), with Relate WASM offline search fallback when Modal is unreachable.

---

## 4. Security, Cost & Licensing Rules

- **Never print, log, or commit `HF_TOKEN`** or any Modal secret value.
- **Never commit large raw/reference data** (`*.h5ad`, `controls_sample.json`, `kg_sentences.json`, `replogle_k562_ref.npz`, `.tmp/*`). Check `git status` and `git diff --cached` before committing.
- **Never leave cloud GPUs pinned running:** verify `min_containers=0` on Modal and `Active assignments: 0` if Colab is ever used.
- **Commercially safe open licenses only:** Code/queries/docs MIT; CellGemma Apache 2.0; Replogle K562 / STRING CC BY 4.0; Relate 1.5.0 Apache 2.0. Non-commercial datasets (e.g., Parse 10M CC BY-NC 4.0) are explicitly excluded.

---

## 5. Hackathon Context & Rules (Neo4j Relate Hackathon)

- **Event:** Neo4j Relate Hackathon (`https://relate.devpost.com/`, official rules `https://relate.devpost.com/rules`).
- **Key Dates:**
  - Contest period: **11 Nov 2026 (6:00 PM PST) → 11 Dec 2026 (6:00 PM PST)** (submissions editable until deadline).
  - Judging: **12–16 Dec 2026** · Winner announcement: **17 Dec 2026**.
- **Judging Rubric (100 points total):**
  - **30 pts — Relate use & connected context:** Meaningful Relate architecture plus how easily judges can follow setup instructions, run the project, and explore it with Relate working as described.
  - **25 pts — Functionality & completeness**
  - **20 pts — Usefulness**
  - **15 pts — Documentation & reproducibility**
  - **10 pts — Creativity**
- **Mandatory Submission & Compliance Rules:**
  - **Originality & window:** Must be a new project started on or after 11 Nov 2026. Disclose all reused open-source libraries, third-party models/datasets, and significant AI tool assistance in `docs/credits.md` and the Devpost submission.
  - **Public GitHub repo & topics:** Repo must be **public** with required GitHub topic **`relate`** (recommended: also `relate-neo4j-hackathon`) and stay public with that topic through **17 Dec 2026**.
  - **Open-source license:** Encouraged (`LICENSE` is MIT); keep licence/notice files alongside vendored code (`web/vendor/relate/LICENSE`, `THIRDPARTY-NOTICES.md`).
  - **Accurate Relate claims:** Only claim Relate features genuinely used here — embedded Python `relate-db==1.5.0` directory store (`read_only=True`), Cypher 25 quantified path patterns, browser `@relate/relate-wasm` 1.5.0 (including live `live_surgery` Cypher write-back), and our custom Python MCP server over the embedded store. Do **not** claim Relate's own built-in CLI or built-in MCP server.
  - **Zero-friction judge experience:** Core local flows (`uv run cellgraft ...`, `python3 -m http.server -d web 8000` Interactive Story + Cypher 25 Console, MCP server, tests) MUST work out-of-the-box from a clean clone with **no GPU, paid service, API key, or account**. For the optional live Modal GPU backend, document the provider/model (`Modal` / `google/cellgemma-e4b`) and where `HF_TOKEN` goes without committing any real key.
  - **Demo video & hosted demo:** Video must be **≤ 2 minutes**, entrant's own work, free of unlicensed third-party music/images, and viewable by judges without login or payment (and/or link to a working hosted demo).
  - **Brand, privacy & cleanliness:** Never include or modify Neo4j/Relate logos or mascots, and explicitly note the project is **not affiliated with or endorsed by Neo4j**. Never commit secrets, personal/regulated data, or hardcoded local paths (e.g., `/Users/...`). Keep repository & store well under GitHub/contest size limits (`data/cellgraft.relate` is `6.0 MB`).

