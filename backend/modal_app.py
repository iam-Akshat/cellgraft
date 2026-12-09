"""CellGraft Live — serverless Modal backend for the Edgetic / PPI-Drug Simulator.

Split CPU + GPU deployment (zero idle cost):

  * CPU web API (0.5 vCPU, `web`): instant search across all 19,881 STRING ego
    genes, per-gene partner/edge payloads, and async submit-then-poll simulation
    endpoints. Browsing and graph editing NEVER wakes the GPU.
  * L4 GPU engine (`CellGemmaEngine`): loads `google/cellgemma-e4b` in bfloat16
    (weights cached on the `cellgraft-hf-cache` volume under `/cache/hf`), builds
    the exact induced ego-subgraph prompt from `pipeline/run_phase1.py` /
    `pipeline/run_robustness.py` byte-for-byte, decodes greedily, parses
    `+GENE` / `-GENE` Stage-1 tokens, and scores against all 2,058 Replogle K562
    ground-truth targets with the exact rank-weighted cosine pipeline from
    `scripts/build_store.py` / `scripts/eval_robustness.py` (target + `MT-/RPL/RPS`
    exclusion, `cos_vs_null`, `kg_specificity = 1 - max(0, cos_vs_null)`).

Deploy:  modal deploy backend/modal_app.py
Smoke:   curl $URL/health && curl $URL/gene/HSPA5
         curl -X POST $URL/simulate/start -H 'content-type: application/json' \
              -d '{"target_gene":"HSPA5","display_name":"OR1A1",
                   "included_neighbors":[...17 partners...]}'   then poll
         curl $URL/simulate/<call_id>
"""
from __future__ import annotations

import bisect
import hmac
import json
import os
import re
import time
import uuid

try:
    import numpy as np
except ImportError:  # local `modal deploy` CLI venv may not have numpy installed
    np = None  # type: ignore[assignment]
import modal

MODEL_ID = "google/cellgemma-e4b"
N_CELLS = 5  # prepared K562 control cells (cell_idx 0..4)
DEFAULT_MAX_NEW_TOKENS = 384  # ~96 +GENE + ~96 -GENE tokens; -GENE never truncated

# --- Exact prompt pieces (byte-for-byte from pipeline/run_phase1.py) ------------
PREAMBLE = (
    "Examine how the single-cell sample, captured in 'Source:', responds "
    "transcriptionally to the perturbation under the stated experimental "
    "conditions. You are given the dataset-wide average prediction in 'Mean "
    "Global prediction:' and you need to predict the residual from that mean "
    "to the true final expression."
)

# Canonical alarm marker panels counted in top-20 non-HK predicted UP genes
# (matches scripts/eval_robustness.py, Act III, and docs/robustness.md 100%)
ISR_MARKERS = {"DDIT3", "DDIT4", "TRIB3", "ATF5"}
UPR_MARKERS = {"PDIA4", "SDF2L1", "HSP90B1", "CRELD2", "PDIA6", "HERPUD1", "MANF"}

MAX_TOP_PHENOCOPIES = 10

hf_vol = modal.Volume.from_name("cellgraft-hf-cache", create_if_missing=False)
assets_vol = modal.Volume.from_name("cellgraft-assets", create_if_missing=False)

app = modal.App("cellgraft-live")

cpu_image = modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]", "numpy")

gpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install(
        # google/cellgemma-e4b is arch `gemma4_text` (saved with transformers
        # 5.18.0.dev0) -> needs a 5.18+ transformers and torch>=2.6.
        "torch==2.9.1",
        "transformers>=5.18,<6",
        "accelerate",
        "safetensors",
        "huggingface_hub",
        "numpy",
        "fastapi[standard]",
    )
    .env({"HF_HOME": "/cache/hf"})
)


# =============================================================================
# Pure reference helpers (shared by the CPU index and the GPU engine; these
# mirror pipeline/run_phase1.py, scripts/build_store.py and scripts/eval_robustness.py
# exactly so live runs are comparable with the stored 292-run corpus).
# =============================================================================
def is_hk(gene: str) -> bool:
    return gene.startswith(("MT-", "RPL", "RPS"))


def top_genes(v: np.ndarray, genes: list[str], k: int = 1000) -> str:
    """Exactly pipeline/run_phase1.py:top_genes."""
    ranked = [genes[i] for i in np.argsort(v)[::-1] if v[i] > 0]
    return " ".join(ranked[:k])


def parse_genes(text: str) -> tuple[list[str], list[str]]:
    """Exactly pipeline/run_phase1.py:parse_genes (Stage-1 +GENE/-GENE tokens)."""
    seen, up, dn = set(), [], []
    for t in text.split():
        if t.startswith("+"):
            g = t[1:].upper()
            if g and g not in seen:
                seen.add(g)
                up.append(g)
        elif t.startswith("-"):
            g = t[1:].upper()
            if g and g not in seen:
                seen.add(g)
                dn.append(g)
    return up, dn


def parse_ego(kg_entry: str, gene_upper: str) -> tuple[list[str], list[tuple[str, str]], list[dict]]:
    """Parse a kg_sentences ego entry like pipeline/build_manifest.py.

    Returns (direct partners in rank order, all edge pairs, inter-partner edges
    as {source,target} dicts).
    """
    nbrs: list[str] = []
    edges: list[tuple[str, str]] = []
    inter: list[dict] = []
    for line in kg_entry.strip().splitlines()[1:]:
        p = line.split()
        if len(p) == 3 and p[1] == "functional":
            a, b = p[0].upper(), p[2].upper()
            edges.append((a, b))
            if a == gene_upper and b not in nbrs:
                nbrs.append(b)
            elif b == gene_upper and a not in nbrs:
                nbrs.append(a)
            elif a != gene_upper and b != gene_upper:
                inter.append({"source": a, "target": b})
    return nbrs, edges, inter


def build_live_pert_text(
    kg_entry: str,
    source_gene: str,
    display_name: str,
    included_nbrs: list[str],
    extra_edges: list[list[str]],
) -> tuple[str, int]:
    """Induced ego-subgraph perturbation text, byte-for-byte the
    `induced_subset` branch of pipeline/run_phase1.py:build_pert_text, extended
    with optional rewiring `extra_edges` ([A, B] pairs appended as extra
    `A functional B` lines with the source gene renamed to display_name).

    Returns (pert_text, n_edges).
    """
    keep = set(included_nbrs) | {source_gene}
    out_lines = [display_name]
    for line in kg_entry.strip().splitlines()[1:]:
        p = line.split()
        if len(p) == 3 and p[1] == "functional" and p[0] in keep and p[2] in keep:
            a = display_name if p[0] == source_gene else p[0]
            b = display_name if p[2] == source_gene else p[2]
            out_lines.append(f"{a} functional {b}")
    existing = set(out_lines[1:])
    for pair in extra_edges:
        a, b = pair[0], pair[1]
        a = display_name if a == source_gene else a
        b = display_name if b == source_gene else b
        line = f"{a} functional {b}"
        if line not in existing:
            existing.add(line)
            out_lines.append(line)
    return "Gene knockdown: " + "\n".join(out_lines), len(out_lines) - 1


def build_prompt_text(pert_text: str, source_str: str, base_str: str) -> str:
    """Exactly pipeline/run_phase1.py:build_prompt formatting."""
    p = (
        f"{PREAMBLE}\n\n{pert_text}\n\n"
        f"Source: {source_str}\n\n"
        f"Mean Global prediction: {base_str}\n"
        "Target: "
    )
    return f"<bos><|turn>user\n{p}<turn|>\n<|turn>model\n"


def to_rank_vec(up: list[str], dn: list[str], rep_g2i: dict[str, int], n_measured: int) -> np.ndarray:
    """Exactly scripts/build_store.py:to_rank_vec (non-HK, top-100, ±1/log2(rank+2))."""
    v = np.zeros(n_measured, dtype=np.float32)
    up_c = [g for g in up if not is_hk(g)][:100]
    dn_c = [g for g in dn if not is_hk(g)][:100]
    for rank, g in enumerate(up_c):
        if g in rep_g2i:
            v[rep_g2i[g]] = 1.0 / np.log2(rank + 2.0)
    for rank, g in enumerate(dn_c):
        if g in rep_g2i:
            v[rep_g2i[g]] = -1.0 / np.log2(rank + 2.0)
    return v


def vec_cos(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    return float(np.dot(a, b) / (na * nb)) if na > 1e-8 and nb > 1e-8 else 0.0


def score_replogle(
    v: np.ndarray,
    rep_X_uniq: np.ndarray,  # float32 [n_targets x n_measured]
    uniq_targets: list[str],
    exclude_genes: set[str],
    rep_g2i: dict[str, int],
) -> tuple[dict[str, tuple[int, float]], list[dict]]:
    """Exactly scripts/build_store.py:score_against_replogle.

    Returns (ranks: target -> (1-based rank, cosine), top phenocopy matches).
    """
    v_sc = v.copy()
    for eg in exclude_genes:
        if eg in rep_g2i:
            v_sc[rep_g2i[eg]] = 0.0
    cols = np.where(v_sc != 0)[0]
    if len(cols) < 3:
        return {}, []
    vn = v_sc[cols] / (np.linalg.norm(v_sc[cols]) + 1e-8)
    M = rep_X_uniq[:, cols]
    Mn = M / (np.linalg.norm(M, axis=1, keepdims=True) + 1e-8)
    sims = Mn @ vn
    order = np.argsort(sims)[::-1]
    ranks: dict[str, tuple[int, float]] = {}
    top_matches: list[dict] = []
    for pos, idx in enumerate(order):
        tg = uniq_targets[int(idx)]
        sc = float(sims[int(idx)])
        ranks[tg] = (pos + 1, sc)
        if pos < MAX_TOP_PHENOCOPIES:
            top_matches.append({"gene": tg, "cos": round(sc, 4), "rank": pos + 1})
    return ranks, top_matches


def alarm_counts(up: list[str]) -> dict[str, int]:
    """ISR / UPR marker hits among the top-20 non-housekeeping predicted UP genes
    (same convention as scripts/eval_robustness.py:inspect_hspa5_regime)."""
    up_clean = [g for g in up if not is_hk(g)][:20]
    up_set = set(up_clean)
    return {"isr": len(ISR_MARKERS & up_set), "upr": len(UPR_MARKERS & up_set)}


# =============================================================================
# A100 GPU engine (with GPU memory snapshots for fast cold boots, $0 idle)
# =============================================================================
@app.cls(
    image=gpu_image,
    gpu="A100",
    scaledown_window=180,
    min_containers=0,
    max_containers=1,
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
    secrets=[modal.Secret.from_name("huggingface-secret")],
    volumes={"/cache": hf_vol, "/assets": assets_vol},
    timeout=600,
)
class CellGemmaEngine:
    @modal.enter(snap=True)
    def load(self) -> None:
        os.environ["HF_HOME"] = "/cache/hf"
        import torch
        from huggingface_hub import hf_hub_download, snapshot_download
        from transformers import AutoModelForCausalLM, AutoTokenizer

        t0 = time.time()

        # Weight cache persists on the HF volume; use local_files_only=True when
        # cached so cold boots / snapshots skip all HF Hub HTTP round-trips.
        fresh = False
        try:
            local_path = snapshot_download(
                MODEL_ID,
                allow_patterns=["*.json", "model*.safetensors", "tokenizer*", "decoders/k562/*"],
                local_files_only=True,
            )
        except Exception:
            fresh = True
            local_path = snapshot_download(
                MODEL_ID,
                allow_patterns=["*.json", "model*.safetensors", "tokenizer*", "decoders/k562/*"],
            )
            hf_vol.commit()

        self.tokenizer = AutoTokenizer.from_pretrained(local_path, local_files_only=True)
        self.tokenizer.padding_side = "left"
        if self.tokenizer.pad_token_id is None:
            self.tokenizer.pad_token_id = self.tokenizer.eos_token_id
        self.model = AutoModelForCausalLM.from_pretrained(
            local_path,
            local_files_only=True,
            dtype=torch.bfloat16,
            low_cpu_mem_usage=True,
            device_map={"": 0},
        ).eval()
        self.eot_id = self.tokenizer.convert_tokens_to_ids("<turn|>")
        vram_gb = torch.cuda.memory_allocated() / 1e9
        print(
            f"[cellgraft-live] loaded {MODEL_ID} on A100 in {time.time() - t0:.1f}s "
            f"(VRAM {vram_gb:.2f} GB, cache {'fresh download' if fresh else 'local volume hit'})",
            flush=True,
        )

        # --- scoring reference: scripts/prepare_modal_assets.py output -------
        ref = np.load("/assets/replogle_k562_ref.npz", allow_pickle=True)
        self.rep_X32 = ref["X"].astype(np.float32)  # [2058 x 8563] Z-score matrix
        self.uniq_targets = [str(t) for t in ref["target_genes"].tolist()]
        self.rep_genes = [str(g) for g in ref["measured_genes"].tolist()]
        self.rep_g2i = {g: i for i, g in enumerate(self.rep_genes)}
        self.null_vecs = ref["null_vecs"].astype(np.float32)  # [5 x 8563]
        target_set = set(self.uniq_targets)

        # --- knowledge graph + K562 control cells ---------------------------
        with open("/assets/kg_sentences.json", encoding="utf-8") as f:
            self.kg: dict[str, str] = json.load(f)
        self.string_partners: dict[str, list[str]] = {}
        for g, text in self.kg.items():
            gu = g.upper()
            nbrs, _, _ = parse_ego(text, gu)
            self.string_partners[gu] = nbrs

        with open("/assets/controls_sample.json", encoding="utf-8") as f:
            controls = json.load(f)
        k562 = controls["k562"]
        k562_genes = [g.upper() for g in k562["genes"]]
        md_local = os.path.join(local_path, "decoders", "k562", "mean_delta_global.json")
        md_path = md_local if os.path.isfile(md_local) else hf_hub_download(MODEL_ID, "decoders/k562/mean_delta_global.json")
        with open(md_path, encoding="utf-8") as f:
            k562_md = {k.upper(): float(v) for k, v in json.load(f).items()}
        md_vec = np.array([k562_md[g] for g in k562_genes], dtype=np.float32)

        # Precompute the per-cell prompt context (Source / Mean Global strings),
        # exactly pipeline/run_robustness.py's cell_context.
        self.cell_context: dict[int, tuple[str, str]] = {}
        for cidx in range(N_CELLS):
            cell = k562["cells"][cidx]
            ctrl = np.array(cell["expression"], dtype=np.float32)
            base = np.maximum(0.0, ctrl + md_vec)
            self.cell_context[cidx] = (top_genes(ctrl, k562_genes), top_genes(base, k562_genes))

        self.n_target_set = len(target_set)
        print(
            f"[cellgraft-live] reference ready: {len(self.uniq_targets)} Replogle targets x "
            f"{len(self.rep_genes)} measured genes, {len(self.kg)} STRING ego genes, "
            f"{len(self.cell_context)} K562 cells ({time.time() - t0:.1f}s total)",
            flush=True,
        )

    @modal.method()
    def simulate(self, payload: dict) -> dict:
        import torch

        t0 = time.time()
        tg = str(payload.get("target_gene", "")).strip().upper()
        if not tg or tg not in self.kg:
            raise ValueError(f"target_gene '{tg}' is not in the 19,881-gene STRING ego set")
        disp = str(payload.get("display_name") or tg).strip().upper() or tg
        allowed = self.string_partners[tg]
        included = []
        for n in payload.get("included_neighbors", []) or []:
            nu = str(n).strip().upper()
            if nu not in allowed:
                raise ValueError(f"included_neighbor '{nu}' is not a STRING partner of {tg}")
            if nu not in included:
                included.append(nu)
        extra_edges: list[list[str]] = []
        for pair in payload.get("extra_edges") or []:
            a, b = str(pair[0]).strip().upper(), str(pair[1]).strip().upper()
            if a and b and a != b and [a, b] not in extra_edges:
                extra_edges.append([a, b])
        cell_idx = int(payload.get("cell_idx", 0))
        if not 0 <= cell_idx < N_CELLS:
            raise ValueError(f"cell_idx must be within 0..{N_CELLS - 1}")
        max_new = int(payload.get("max_new_tokens", DEFAULT_MAX_NEW_TOKENS))
        if not 1 <= max_new <= 2048:
            raise ValueError("max_new_tokens must be within 1..2048")

        dropped = [n for n in allowed if n not in set(included)]

        # --- prompt: byte-for-byte pipeline/run_phase1.py -------------------
        pert, n_edges = build_live_pert_text(self.kg[tg], tg, disp, included, extra_edges)
        src_str, base_str = self.cell_context[cell_idx]
        prompt = build_prompt_text(pert, src_str, base_str)

        # --- greedy decoding -------------------------------------------------
        inp = self.tokenizer(
            [prompt], return_tensors="pt", padding=True, add_special_tokens=False
        ).to(self.model.device)
        in_len = int(inp["input_ids"].shape[1])
        with torch.inference_mode():
            outs = self.model.generate(
                **inp,
                max_new_tokens=max_new,
                do_sample=False,
                pad_token_id=self.tokenizer.pad_token_id,
                eos_token_id=[self.tokenizer.eos_token_id, self.eot_id],
            )
        txt = self.tokenizer.decode(outs[0, in_len:], skip_special_tokens=True).strip()
        up, dn = parse_genes(txt)

        # --- exact rank-weighted cosine scoring ------------------------------
        v = to_rank_vec(up, dn, self.rep_g2i, len(self.rep_genes))
        ranks, top_pheno = score_replogle(
            v, self.rep_X32, self.uniq_targets, {tg, disp}, self.rep_g2i
        )
        direct_rank = None
        cos_truth = None
        if tg in ranks:
            direct_rank, cos_truth = ranks[tg]
            cos_truth = round(float(cos_truth), 4)
        hop1_cands = set(self.string_partners.get(tg, [])) | {tg}
        hop1_rank = min((ranks[h][0] for h in hop1_cands if h in ranks), default=9999)

        cos_vs_null = round(vec_cos(v, self.null_vecs[cell_idx]), 4)
        kg_specificity = round(1.0 - max(0.0, cos_vs_null), 4)

        result = {
            "run_id": f"live__{tg.lower()}__{uuid.uuid4().hex[:10]}",
            "target_gene": tg,
            "display_name": disp,
            "cell_idx": cell_idx,
            "included_neighbors": included,
            "dropped_neighbors": dropped,
            "extra_edges": extra_edges,
            "n_edges": n_edges,
            "up": up,
            "down": dn,
            "cos_truth": cos_truth,
            "direct_rank": direct_rank,
            "hop1_rank": hop1_rank,
            "cos_vs_null": cos_vs_null,
            "kg_specificity": kg_specificity,
            "top_phenocopies": top_pheno,
            "alarm_counts": alarm_counts(up),
            "latency_ms": int((time.time() - t0) * 1000),
            "gpu": "A100",
        }
        print(
            f"[cellgraft-live] {result['run_id']} {tg}->{disp} cell={cell_idx} edges={n_edges} "
            f"in_tok={in_len} up={len(up)} dn={len(dn)} direct_rank={direct_rank} "
            f"cos={cos_truth} kg_spec={kg_specificity} alarms={result['alarm_counts']} "
            f"lat={result['latency_ms']}ms",
            flush=True,
        )
        return result


# =============================================================================
# CPU web API (browsing & editing never wakes the GPU)
# =============================================================================
def load_gene_index() -> tuple[list[str], dict[str, list[str]], dict[str, list[dict]], set[str], dict[str, float]]:
    """Parse /assets once per cold start: sorted symbols, STRING partners in
    rank order, inter-partner edges, Replogle target set, mean K562 expression."""
    t0 = time.time()
    with open("/assets/kg_sentences.json", encoding="utf-8") as f:
        kg: dict[str, str] = json.load(f)
    partners: dict[str, list[str]] = {}
    inter: dict[str, list[dict]] = {}
    for g, text in kg.items():
        gu = g.upper()
        nbrs, _, inter_edges = parse_ego(text, gu)
        partners[gu] = nbrs
        inter[gu] = inter_edges
    ref = np.load("/assets/replogle_k562_ref.npz", allow_pickle=True)
    target_set = set(ref["target_genes"].tolist())
    k562_expr = {
        g: round(float(v), 5)
        for g, v in zip(ref["k562_genes"].tolist(), ref["k562_expr"].tolist())
    }
    syms = sorted(partners.keys())
    print(f"[cellgraft-live] gene index ready: {len(syms)} genes ({time.time() - t0:.1f}s)", flush=True)
    return syms, partners, inter, target_set, k562_expr


@app.function(
    image=cpu_image,
    cpu=0.5,
    memory=2048,
    max_containers=2,
    secrets=[modal.Secret.from_name("cellgraft-proxy-secret")],
    volumes={"/assets": assets_vol},
)
@modal.asgi_app()
def web():
    from fastapi import FastAPI, HTTPException

    syms, partners, inter, target_set, k562_expr = load_gene_index()
    sym_set = set(syms)
    call_id_re = re.compile(r"^fc-[A-Za-z0-9_-]{8,96}$")
    gene_name_re = re.compile(r"^[A-Z0-9._-]{1,32}$")

    class ProxySecretMiddleware:
        def __init__(self, asgi_app):
            self.asgi_app = asgi_app

        async def __call__(self, scope, receive, send):
            if scope["type"] == "http":
                expected = os.environ.get("CELLGRAFT_PROXY_SECRET", "").strip()
                hdrs = {k.lower(): v for k, v in scope.get("headers", [])}
                if expected:
                    provided = hdrs.get(b"x-cellgraft-proxy-secret", b"").decode("latin-1")
                    if not hmac.compare_digest(provided, expected):
                        body = b'{"detail":"Forbidden: direct origin access is disabled; use the CellGraft API gateway"}'
                        await send({
                            "type": "http.response.start",
                            "status": 403,
                            "headers": [
                                (b"content-type", b"application/json"),
                                (b"content-length", str(len(body)).encode()),
                            ],
                        })
                        await send({"type": "http.response.body", "body": body})
                        return
                cl_raw = hdrs.get(b"content-length")
                if cl_raw:
                    try:
                        if int(cl_raw) > 16384:
                            body = b'{"detail":"Payload too large (max 16 KB)"}'
                            await send({
                                "type": "http.response.start",
                                "status": 413,
                                "headers": [
                                    (b"content-type", b"application/json"),
                                    (b"content-length", str(len(body)).encode()),
                                ],
                            })
                            await send({"type": "http.response.body", "body": body})
                            return
                    except ValueError:
                        body = b'{"detail":"Invalid Content-Length"}'
                        await send({
                            "type": "http.response.start",
                            "status": 400,
                            "headers": [
                                (b"content-type", b"application/json"),
                                (b"content-length", str(len(body)).encode()),
                            ],
                        })
                        await send({"type": "http.response.body", "body": body})
                        return
            await self.asgi_app(scope, receive, send)

    api = FastAPI(
        title="CellGraft Live Edgetic / PPI-Drug Simulator",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    @api.get("/health")
    def health() -> dict:
        return {
            "status": "ok",
            "model": MODEL_ID,
            "n_genes": len(syms),
            "n_ground_truths": len(target_set),
        }

    @api.get("/genes")
    def search_genes(q: str = "", limit: int = 20) -> list[dict]:
        limit = max(1, min(50, int(limit)))
        ql = q.strip().upper()
        if not ql:
            return [
                {"symbol": s, "in_replogle": s in target_set, "n_partners": len(partners[s])}
                for s in syms[:limit]
            ]
        lo = bisect.bisect_left(syms, ql)
        hi = bisect.bisect_right(syms, ql + "\uffff")
        prefix_hits = syms[lo:hi]
        out = prefix_hits[:limit]
        if len(out) < limit:
            prefix_set = set(prefix_hits)
            for s in syms:
                if ql in s and s not in prefix_set:
                    out.append(s)
                    if len(out) >= limit:
                        break
        return [
            {"symbol": s, "in_replogle": s in target_set, "n_partners": len(partners[s])}
            for s in out[:limit]
        ]

    @api.get("/gene/{symbol}")
    def gene(symbol: str) -> dict:
        gu = symbol.strip().upper()
        if gu not in partners:
            raise HTTPException(404, f"Unknown gene '{gu}' (not in the {len(syms)}-gene STRING ego set)")
        return {
            "symbol": gu,
            "in_replogle": gu in target_set,
            "k562_expr": k562_expr.get(gu),
            "partners": [
                {"symbol": n, "rank": i + 1, "in_replogle": n in target_set}
                for i, n in enumerate(partners[gu])
            ],
            "inter_edges": inter[gu],
        }

    def validate_payload(p: dict) -> dict:
        if not isinstance(p, dict):
            raise HTTPException(422, "body must be a JSON object")
        tg = str(p.get("target_gene", "") or "").strip().upper()
        if not tg or tg not in partners:
            shown = tg if tg else "(missing)"
            raise HTTPException(422, f"target_gene '{shown}' is not in the {len(syms)}-gene STRING ego set")
        disp = str(p.get("display_name") or tg).strip().upper() or tg
        if not gene_name_re.fullmatch(disp):
            raise HTTPException(422, "display_name must be 1..32 characters of A-Z, 0-9, '.', '_', '-'")
        inc_raw = p.get("included_neighbors")
        if not isinstance(inc_raw, list):
            raise HTTPException(422, "included_neighbors must be a list of STRING partner symbols (use [] for an empty web)")
        allowed = partners[tg]
        inc: list[str] = []
        bad: list[str] = []
        for n in inc_raw:
            nu = str(n).strip().upper()
            if nu in allowed:
                if nu not in inc:
                    inc.append(nu)
            elif nu:
                bad.append(nu)
        if bad:
            raise HTTPException(422, f"included_neighbors not STRING partners of {tg}: {sorted(set(bad))}")
        extra_raw = p.get("extra_edges") or []
        if not isinstance(extra_raw, list):
            raise HTTPException(422, "extra_edges must be a list of [geneA, geneB] pairs")
        if len(extra_raw) > 10:
            raise HTTPException(422, "extra_edges may contain at most 10 pairs")
        extra: list[list[str]] = []
        for pair in extra_raw:
            if not (isinstance(pair, (list, tuple)) and len(pair) == 2):
                raise HTTPException(422, "extra_edges entries must be [geneA, geneB] pairs")
            a, b = str(pair[0]).strip().upper(), str(pair[1]).strip().upper()
            if not a or not b:
                raise HTTPException(422, "extra_edges entries must be non-empty gene symbols")
            if a not in sym_set or b not in sym_set:
                raise HTTPException(422, f"extra_edge endpoint not a known gene: {[a, b]}")
            if a == b:
                continue
            if [a, b] not in extra:
                extra.append([a, b])
        try:
            cell_idx = int(p.get("cell_idx", 0))
        except (TypeError, ValueError):
            raise HTTPException(422, "cell_idx must be an integer 0..4")
        if not 0 <= cell_idx < N_CELLS:
            raise HTTPException(422, f"cell_idx must be within 0..{N_CELLS - 1} (prepared K562 control cells)")
        try:
            max_new = int(p.get("max_new_tokens", DEFAULT_MAX_NEW_TOKENS))
        except (TypeError, ValueError):
            raise HTTPException(422, "max_new_tokens must be an integer")
        if not 1 <= max_new <= DEFAULT_MAX_NEW_TOKENS:
            raise HTTPException(422, f"max_new_tokens must be within 1..{DEFAULT_MAX_NEW_TOKENS}")
        return {
            "target_gene": tg,
            "display_name": disp,
            "included_neighbors": inc,
            "extra_edges": extra,
            "cell_idx": cell_idx,
            "max_new_tokens": max_new,
        }

    @api.post("/simulate/start")
    def simulate_start(payload: dict) -> dict:
        body = validate_payload(payload)
        call = CellGemmaEngine().simulate.spawn(body)
        return {"call_id": call.object_id}

    @api.get("/simulate/{call_id}")
    def simulate_poll(call_id: str) -> dict:
        if not call_id_re.fullmatch(call_id):
            raise HTTPException(422, "Invalid call_id format")
        try:
            call = modal.FunctionCall.from_id(call_id)
            result = call.get(timeout=0)
            return {"status": "done", "result": result}
        except TimeoutError:
            return {"status": "running", "call_id": call_id}
        except Exception as e:  # noqa: BLE001 - surfaced to the polling client
            return {"status": "error", "error": f"{type(e).__name__}: {e}"}

    @api.post("/simulate")
    def simulate_sync(payload: dict) -> dict:
        body = validate_payload(payload)
        return CellGemmaEngine().simulate.remote(body)

    return ProxySecretMiddleware(api)
