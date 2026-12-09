# CellGraft Cloudflare Worker Security Gateway

Lightweight edge proxy protecting the serverless Modal `google/cellgemma-e4b` GPU backend (`backend/modal_app.py`).

## Security Controls

1. **Origin secret locking:** Modal requires `X-CellGraft-Proxy-Secret` (from Modal secret `cellgraft-proxy-secret`). Direct requests to `*.modal.run` get `403 Forbidden`.
2. **Origin allowlist & strict CORS:** Only configured UI origins (`ALLOWED_ORIGINS`) may trigger `POST /simulate/start`.
3. **KV-backed GPU rate limits:** Per-IP burst (`6 / 10 min`), per-IP daily (`20 / UTC day`), and global daily GPU cap (`120 / UTC day`), paired with `max_containers=1` on Modal `CellGemmaEngine`.
4. **Edge caching:** Immutable `GET /genes` and `GET /gene/{symbol}` responses are cached at Cloudflare edge for 1 hour (0 KV writes on reads).
5. **Input & route hardening:** Strict route allowlist, 16 KB body cap, `max_new_tokens <= 384`, `extra_edges <= 10`, `call_id` regex validation, and blocking `/simulate` disabled.

## Deploy

```bash
# 1. Generate a strong shared secret (never commit it)
SECRET=$(openssl rand -hex 32)

# 2. Store secret on Modal and deploy hardened backend
modal secret create cellgraft-proxy-secret CELLGRAFT_PROXY_SECRET="$SECRET" --force
modal deploy backend/modal_app.py

# 3. Create KV namespace for rate limits and add its id to cf-worker/wrangler.toml
cd cf-worker
npx wrangler kv namespace create RATE_LIMIT_KV

# 4. Upload Worker secrets and deploy
printf '%s' "$SECRET" | npx wrangler secret put PROXY_SECRET
printf '%s' "https://<your-modal-workspace>--cellgraft-live-web.us-east.modal.run" | npx wrangler secret put MODAL_ORIGIN
npx wrangler deploy
```
