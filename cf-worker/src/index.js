/**
 * CellGraft API Security Gateway (Cloudflare Worker)
 *
 * Sits in front of the Modal serverless CellGemma backend (`backend/modal_app.py`)
 * to prevent abuse and bound GPU spend while keeping browser UX zero-friction:
 *
 *   1. Secret origin auth: injects `X-CellGraft-Proxy-Secret` (Worker secret)
 *      required by Modal; direct calls to `*.modal.run` receive 403 Forbidden.
 *   2. Strict origin allowlist + CORS for browser requests.
 *   3. KV-backed rate limits on GPU-triggering `POST /simulate/start`:
 *      - per-IP burst window (default 6 runs / 10 min)
 *      - per-IP daily quota (default 20 runs / UTC day)
 *      - global daily GPU cap (default 120 runs / UTC day)
 *   4. In-isolate read/poll rate limiter + Cloudflare edge caching for immutable
 *      `GET /genes` and `GET /gene/{symbol}` responses (0 KV writes on reads).
 *   5. Payload size cap (16 KB), strict JSON & route allowlist validation, and
 *      blocking of the synchronous `/simulate` endpoint.
 */

const MAX_BODY_BYTES = 16384;
const GENE_RE = /^[A-Za-z0-9._-]{1,32}$/;
const CALL_ID_RE = /^fc-[A-Za-z0-9_-]{8,96}$/;

// Lightweight per-isolate read/poll rate tracker (avoids burning KV writes on GETs)
const readBuckets = new Map();

function parseAllowedOrigins(env) {
  const raw = (env.ALLOWED_ORIGINS || "").trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  );
}

function getClientIp(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function baseHeaders(origin, allowedSet, extra = {}) {
  const headers = new Headers({
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    vary: "Origin",
    ...extra,
  });
  if (origin && allowedSet.has(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
    headers.set("access-control-allow-headers", "Content-Type");
    headers.set("access-control-max-age", "86400");
  }
  return headers;
}

function jsonResp(status, body, origin, allowedSet, extra = {}) {
  const headers = baseHeaders(origin, allowedSet, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extra,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

function checkReadLimit(ip, limitPerMin) {
  const minuteBucket = Math.floor(Date.now() / 60000);
  const key = `${ip}:${minuteBucket}`;
  // Opportunistic cleanup to keep Map tiny
  if (readBuckets.size > 2000) {
    for (const k of readBuckets.keys()) {
      const b = Number(k.slice(k.lastIndexOf(":") + 1));
      if (b < minuteBucket) readBuckets.delete(k);
    }
  }
  const cur = (readBuckets.get(key) || 0) + 1;
  readBuckets.set(key, cur);
  return cur <= limitPerMin;
}

async function checkAndIncrementSimLimits(ip, env) {
  if (!env.RATE_LIMIT_KV) return { ok: true };

  const ip10mLimit = Number(env.SIM_IP_WINDOW_LIMIT || 6);
  const ipDayLimit = Number(env.SIM_IP_DAILY_LIMIT || 20);
  const globalDayLimit = Number(env.SIM_GLOBAL_DAILY_LIMIT || 120);

  const now = new Date();
  const dayStr = now.toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  const tenMinBucket = Math.floor(now.getTime() / 600000);

  const k10m = `sim10m:${ip}:${tenMinBucket}`;
  const kDay = `simday:${ip}:${dayStr}`;
  const kGlobal = `simglobal:${dayStr}`;

  const [v10m, vDay, vGlobal] = await Promise.all([
    env.RATE_LIMIT_KV.get(k10m),
    env.RATE_LIMIT_KV.get(kDay),
    env.RATE_LIMIT_KV.get(kGlobal),
  ]);

  const c10m = Number(v10m || 0);
  const cDay = Number(vDay || 0);
  const cGlobal = Number(vGlobal || 0);

  if (cGlobal >= globalDayLimit) {
    return {
      ok: false,
      retryAfter: 3600,
      message: `Daily live GPU simulation budget (${globalDayLimit} runs/day) reached. Offline Relate WASM analysis & Cypher console remain available.`,
    };
  }
  if (cDay >= ipDayLimit) {
    return {
      ok: false,
      retryAfter: 3600,
      message: `Daily per-IP limit (${ipDayLimit} live GPU simulations/day) reached. Please try again tomorrow.`,
    };
  }
  if (c10m >= ip10mLimit) {
    return {
      ok: false,
      retryAfter: 600,
      message: `Rate limit reached (${ip10mLimit} live GPU simulations per 10 minutes). Please wait a few minutes before running another simulation.`,
    };
  }

  await Promise.all([
    env.RATE_LIMIT_KV.put(k10m, String(c10m + 1), { expirationTtl: 900 }),
    env.RATE_LIMIT_KV.put(kDay, String(cDay + 1), { expirationTtl: 90000 }),
    env.RATE_LIMIT_KV.put(kGlobal, String(cGlobal + 1), { expirationTtl: 90000 }),
  ]);

  return {
    ok: true,
    remaining10m: Math.max(0, ip10mLimit - (c10m + 1)),
    remainingDay: Math.max(0, ipDayLimit - (cDay + 1)),
  };
}

function validateSimulateBody(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return "Request body must be a JSON object.";
  }
  const tg = String(obj.target_gene || "").trim().toUpperCase();
  if (!GENE_RE.test(tg)) {
    return "Invalid or missing target_gene.";
  }
  if (obj.display_name !== undefined && obj.display_name !== null) {
    const disp = String(obj.display_name).trim().toUpperCase();
    if (disp && !GENE_RE.test(disp)) {
      return "Invalid display_name.";
    }
  }
  if (!Array.isArray(obj.included_neighbors) || obj.included_neighbors.length > 25) {
    return "included_neighbors must be a list of at most 25 gene symbols.";
  }
  for (const n of obj.included_neighbors) {
    if (typeof n !== "string" || !GENE_RE.test(n.trim().toUpperCase())) {
      return "Invalid gene symbol inside included_neighbors.";
    }
  }
  if (obj.extra_edges !== undefined && obj.extra_edges !== null) {
    if (!Array.isArray(obj.extra_edges) || obj.extra_edges.length > 10) {
      return "extra_edges must be a list of at most 10 [geneA, geneB] pairs.";
    }
    for (const pair of obj.extra_edges) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== "string" ||
        typeof pair[1] !== "string" ||
        !GENE_RE.test(pair[0].trim().toUpperCase()) ||
        !GENE_RE.test(pair[1].trim().toUpperCase())
      ) {
        return "Invalid pair inside extra_edges.";
      }
    }
  }
  if (obj.cell_idx !== undefined) {
    const ci = Number(obj.cell_idx);
    if (!Number.isInteger(ci) || ci < 0 || ci > 4) {
      return "cell_idx must be an integer between 0 and 4.";
    }
  }
  if (obj.max_new_tokens !== undefined) {
    const mnt = Number(obj.max_new_tokens);
    if (!Number.isInteger(mnt) || mnt < 1 || mnt > 384) {
      return "max_new_tokens must be an integer between 1 and 384.";
    }
  }
  return null;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();
    const origin = (request.headers.get("origin") || "").replace(/\/+$/, "");
    const allowedSet = parseAllowedOrigins(env);

    // 1. Strict CORS preflight
    if (method === "OPTIONS") {
      if (origin && !allowedSet.has(origin)) {
        return jsonResp(403, { error: "Origin not allowed" }, "", allowedSet);
      }
      return new Response(null, { status: 204, headers: baseHeaders(origin, allowedSet) });
    }

    // Ensure gateway secrets are configured
    const modalOrigin = (env.MODAL_ORIGIN || "").replace(/\/+$/, "");
    const proxySecret = (env.PROXY_SECRET || "").trim();
    if (!modalOrigin || !proxySecret) {
      return jsonResp(503, { error: "Gateway not configured" }, origin, allowedSet);
    }

    // Block cross-origin browser requests from untrusted origins
    if (origin && !allowedSet.has(origin)) {
      return jsonResp(403, { error: "Origin not allowed" }, "", allowedSet);
    }

    const ip = getClientIp(request);
    const readLimit = Number(env.READ_IP_MINUTE_LIMIT || 90);

    // 2. Route dispatch (explicit allowlist)
    if (method === "GET" && (path === "/health" || path === "/genes" || path.startsWith("/gene/"))) {
      if (!checkReadLimit(ip, readLimit)) {
        return jsonResp(
          429,
          { error: "Too many requests. Please slow down." },
          origin,
          allowedSet,
          { "retry-after": "60" }
        );
      }

      let upstreamPath = path;
      let cacheTtl = 3600;
      if (path === "/health") {
        cacheTtl = 30;
      } else if (path === "/genes") {
        const q = (url.searchParams.get("q") || "").trim().slice(0, 32);
        const limRaw = Number(url.searchParams.get("limit") || 20);
        const lim = Number.isFinite(limRaw) ? Math.max(1, Math.min(50, Math.floor(limRaw))) : 20;
        const qs = new URLSearchParams({ q, limit: String(lim) });
        upstreamPath = `/genes?${qs.toString()}`;
      } else {
        const sym = decodeURIComponent(path.slice("/gene/".length)).trim();
        if (!GENE_RE.test(sym)) {
          return jsonResp(422, { error: "Invalid gene symbol" }, origin, allowedSet);
        }
        upstreamPath = `/gene/${encodeURIComponent(sym.toUpperCase())}`;
      }

      // Edge cache lookup (keyed on canonical upstream path, independent of Origin)
      const cache = caches.default;
      const cacheKey = new Request(`https://cellgraft-cache.internal${upstreamPath}`, { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) {
        const outHeaders = baseHeaders(origin, allowedSet, {
          "content-type": cached.headers.get("content-type") || "application/json; charset=utf-8",
          "cache-control": `public, max-age=${cacheTtl}`,
          "x-cellgraft-cache": "HIT",
        });
        return new Response(cached.body, { status: cached.status, headers: outHeaders });
      }

      const upstreamResp = await fetch(`${modalOrigin}${upstreamPath}`, {
        method: "GET",
        headers: { "x-cellgraft-proxy-secret": proxySecret },
      });
      const bodyBuf = await upstreamResp.arrayBuffer();

      if (upstreamResp.ok) {
        const toCache = new Response(bodyBuf, {
          status: upstreamResp.status,
          headers: {
            "content-type": upstreamResp.headers.get("content-type") || "application/json; charset=utf-8",
            "cache-control": `public, max-age=${cacheTtl}`,
          },
        });
        ctx.waitUntil(cache.put(cacheKey, toCache));
      }

      const outHeaders = baseHeaders(origin, allowedSet, {
        "content-type": upstreamResp.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": upstreamResp.ok ? `public, max-age=${cacheTtl}` : "no-store",
        "x-cellgraft-cache": "MISS",
      });
      return new Response(bodyBuf, { status: upstreamResp.status, headers: outHeaders });
    }

    if (method === "GET" && path.startsWith("/simulate/")) {
      if (!checkReadLimit(ip, readLimit)) {
        return jsonResp(
          429,
          { error: "Too many poll requests. Please slow down." },
          origin,
          allowedSet,
          { "retry-after": "60" }
        );
      }
      const callId = path.slice("/simulate/".length);
      if (!CALL_ID_RE.test(callId)) {
        return jsonResp(422, { error: "Invalid call_id format" }, origin, allowedSet);
      }
      const upstreamResp = await fetch(`${modalOrigin}/simulate/${encodeURIComponent(callId)}`, {
        method: "GET",
        headers: { "x-cellgraft-proxy-secret": proxySecret },
      });
      const outHeaders = baseHeaders(origin, allowedSet, {
        "content-type": upstreamResp.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      return new Response(upstreamResp.body, { status: upstreamResp.status, headers: outHeaders });
    }

    if (method === "POST" && path === "/simulate/start") {
      // Require an allowlisted browser Origin on GPU-triggering POSTs
      if (!origin || !allowedSet.has(origin)) {
        return jsonResp(
          403,
          { error: "Forbidden: live simulations must originate from an authorized CellGraft UI origin." },
          "",
          allowedSet
        );
      }

      const ct = (request.headers.get("content-type") || "").toLowerCase();
      if (!ct.includes("application/json")) {
        return jsonResp(415, { error: "Content-Type must be application/json" }, origin, allowedSet);
      }

      const rawText = await request.text();
      if (rawText.length > MAX_BODY_BYTES) {
        return jsonResp(413, { error: "Payload too large (max 16 KB)" }, origin, allowedSet);
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return jsonResp(400, { error: "Invalid JSON body" }, origin, allowedSet);
      }

      const valErr = validateSimulateBody(parsed);
      if (valErr) {
        return jsonResp(422, { error: valErr }, origin, allowedSet);
      }

      const rl = await checkAndIncrementSimLimits(ip, env);
      if (!rl.ok) {
        return jsonResp(
          429,
          { error: rl.message },
          origin,
          allowedSet,
          { "retry-after": String(rl.retryAfter || 600) }
        );
      }

      const upstreamResp = await fetch(`${modalOrigin}/simulate/start`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-cellgraft-proxy-secret": proxySecret,
        },
        body: rawText,
      });
      const extraHeaders = {
        "content-type": upstreamResp.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": "no-store",
      };
      if (rl.remaining10m !== undefined) {
        extraHeaders["x-ratelimit-remaining-10m"] = String(rl.remaining10m);
        extraHeaders["x-ratelimit-remaining-day"] = String(rl.remainingDay);
      }
      return new Response(upstreamResp.body, {
        status: upstreamResp.status,
        headers: baseHeaders(origin, allowedSet, extraHeaders),
      });
    }

    if (path === "/simulate") {
      return jsonResp(
        403,
        { error: "Blocking /simulate is disabled on the public gateway; use POST /simulate/start + GET /simulate/{call_id}." },
        origin,
        allowedSet
      );
    }

    return jsonResp(404, { error: "Not found" }, origin, allowedSet);
  },
};
