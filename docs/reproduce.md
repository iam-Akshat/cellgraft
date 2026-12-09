# Reproducing CellGraft

## 1. Zero-GPU Reproduction (under 1 minute on any laptop)

Everything needed to query the graph, verify all numbers, and launch the browser demo is shipped in the repository:

```bash
uv run cellgraft list
uv run cellgraft ask benchmark_summary
uv run cellgraft ask swap_scoreboard
uv run cellgraft ask hspa5_branch_switch
uv run python tests/test_smoke.py data/cellgraft.relate
python3 -m http.server -d web 8000
```

Or open `notebooks/01_explore.ipynb` in JupyterLab (`uv run --extra notebook jupyter lab notebooks/01_explore.ipynb`).

## 2. Rebuilding `data/cellgraft.relate` from Raw Files (~15 seconds)

Given the three openly licensed inputs in `.tmp/raw/` (`K562_essential_normalized_bulk_01.h5ad`, `kg_sentences.json`, `controls_sample.json`) and `phase1_results.json`:

```bash
uv run --extra build python scripts/build_store.py data/cellgraft.relate .tmp/phase1_results.json --raw-dir .tmp/raw
uv run python scripts/export_web.py data/cellgraft.relate web/data
uv run python tests/test_smoke.py data/cellgraft.relate
```

## 3. Regenerating All 292 CellGemma Runs on GPU (~50 min on one Colab NVIDIA L4)

1. Open `notebooks/02_regenerate_on_colab.ipynb` on a Colab L4 (or A100/H100) runtime, or run `pipeline/run_phase1.py` with `pipeline/manifest_phase1.json`.
2. `pipeline/run_phase1.py` downloads `google/cellgemma-e4b` (Apache 2.0, ~15.5 GB BF16 weights) from Hugging Face and writes every completed batch incrementally to `phase1_results.jsonl`, automatically skipping completed `run_id`s on resume.
3. Pass the resulting `phase1_results.json` to `scripts/build_store.py` as above.

## 4. Optional: Deploying Your Own Live Modal Backend (`backend/modal_app.py`)

The core CLI, MCP server, and `web/` Interactive Story + Cypher 25 Console run locally without Modal or any API key. To host your own serverless **Live Simulator** GPU backend (`google/cellgemma-e4b` on Modal A100, `min_containers=0`):

1. Prepare reference assets locally (`uv run --extra build python scripts/prepare_modal_assets.py`) and upload `.tmp/modal_assets/` (`controls_sample.json`, `kg_sentences.json`, `replogle_k562_ref.npz`) to a Modal volume named `cellgraft-assets`.
2. Create a Modal volume `cellgraft-hf-cache`, a Modal secret `huggingface-secret` containing `HF_TOKEN`, and a shared proxy secret `cellgraft-proxy-secret` (`CELLGRAFT_PROXY_SECRET=<random-hex>`; never commit keys to git).
3. Run `modal deploy backend/modal_app.py`, then deploy the Cloudflare Worker gateway in `cf-worker/` (see `cf-worker/README.md`) with matching `PROXY_SECRET` and `MODAL_ORIGIN` secrets so direct Modal calls are blocked (`403`) and GPU runs are rate-limited.
4. Paste your Worker endpoint URL into **Endpoint Settings** in the `Live Simulator` tab.
