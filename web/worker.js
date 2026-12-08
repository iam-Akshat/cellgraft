// Web Worker hosting the in-browser Relate 1.5.0 WebAssembly database for CellGraft.
import init, { RelateDb } from "./vendor/relate/relate.js";
import { isWasmTrap } from "./vendor/relate/trap.js";

const post = (m) => self.postMessage(m);
let db = null;
let ready = false;
let dead = false;
const queue = [];

function execRaw(cypher, params) {
  const out = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null));
  if (out.error) throw new Error(out.error);
  return out;
}

function batch(rows, size, fn) {
  for (let i = 0; i < rows.length; i += size) {
    fn(rows.slice(i, i + size));
  }
}

async function boot() {
  const t0 = performance.now();
  post({ type: "progress", pct: 5, text: "Initializing Relate 1.5.0 WebAssembly..." });
  await init();
  db = new RelateDb();

  post({ type: "progress", pct: 15, text: "Fetching web/data/cellgraft.json..." });
  const res = await fetch("data/cellgraft.json");
  if (!res.ok) throw new Error(`Failed to fetch data/cellgraft.json: HTTP ${res.status}`);
  const bundle = await res.json();

  post({ type: "progress", pct: 30, text: "Creating graph indexes..." });
  for (const stmt of [
    "CREATE INDEX gene_symbol FOR (n:Gene) ON (n.symbol)",
    "CREATE INDEX pathway_name FOR (n:Pathway) ON (n.name)",
    "CREATE INDEX gt_target FOR (n:GroundTruth) ON (n.target)",
    "CREATE INDEX run_id FOR (n:Run) ON (n.run_id)",
    "CREATE INDEX run_group FOR (n:Run) ON (n.group)",
  ]) {
    execRaw(stmt);
  }

  post({ type: "progress", pct: 40, text: `Loading ${bundle.genes.length} genes & ${bundle.pathways.length} pathways...` });
  if (bundle.pathways.length) {
    execRaw("UNWIND $rows AS r CREATE (:Pathway {name:r.name, n_bench_genes:r.n_bench_genes, n_unscreened_genes:r.n_unscreened_genes})", { rows: bundle.pathways });
  }
  batch(bundle.genes, 800, (rows) => {
    execRaw(
      "UNWIND $rows AS r CREATE (:Gene {symbol:r.symbol, k562_expr:r.k562_expr, " +
      "in_replogle_targets:r.in_replogle_targets, in_replogle_var:r.in_replogle_var, " +
      "replogle_ad:r.replogle_ad, pathway:r.pathway, n_string_nbrs:r.n_string_nbrs, " +
      "n_rep_nbrs:r.n_rep_nbrs, is_housekeeping:r.is_housekeeping})",
      { rows }
    );
  });

  post({ type: "progress", pct: 55, text: `Loading ${bundle.ground_truths.length} Replogle K562 profiles & ${bundle.runs.length} CellGemma runs...` });
  batch(bundle.ground_truths, 300, (rows) => {
    execRaw(
      "UNWIND $rows AS r MATCH (g:Gene {symbol:r.target}) " +
      "CREATE (:GroundTruth {target:r.target, ad_count:r.ad_count, pathway:r.pathway, " +
      "n_up_sig:r.n_up_sig, n_dn_sig:r.n_dn_sig, top_up:r.top_up, top_dn:r.top_dn})-[:OF_GENE]->(g)",
      { rows }
    );
  });
  batch(bundle.runs, 150, (rows) => {
    execRaw(
      "UNWIND $rows AS r CREATE (:Run {run_id:r.run_id, group:r.group, kind:r.kind, " +
      "target_gene:r.target_gene, kg_source_gene:r.kg_source_gene, display_name:r.display_name, " +
      "pathway:r.pathway, mode:r.mode, k_nbrs:r.k_nbrs, surgery_note:r.surgery_note, " +
      "n_direct_nbrs:r.n_direct_nbrs, n_edges:r.n_edges, n_rep_nbr:r.n_rep_nbr, " +
      "n_up:r.n_up, n_dn:r.n_dn, in_tokens:r.in_tokens, cos_truth:r.cos_truth, " +
      "direct_rank:r.direct_rank, hop1_rank:r.hop1_rank, cos_name_truth:r.cos_name_truth, " +
      "name_direct_rank:r.name_direct_rank, follows_graph:r.follows_graph, " +
      "cos_vs_real:r.cos_vs_real, cos_vs_null:r.cos_vs_null, kg_specificity:r.kg_specificity, " +
      "passes_specificity:r.passes_specificity, string_1hop_cos:r.string_1hop_cos, " +
      "delta_vs_string:r.delta_vs_string, top1_match:r.top1_match, top1_cos:r.top1_cos, " +
      "top_up:r.top_up, top_dn:r.top_dn})",
      { rows }
    );
  });
  execRaw("MATCH (r:Run) MATCH (g:Gene {symbol:r.target_gene}) CREATE (r)-[:TARGETED]->(g)");
  execRaw("MATCH (r:Run) WHERE r.kg_source_gene IS NOT NULL MATCH (g:Gene {symbol:r.kg_source_gene}) CREATE (r)-[:USED_KG_OF]->(g)");

  const E = bundle.edges;
  post({ type: "progress", pct: 70, text: `Wiring ${E.ego_nbr.length} STRING ego edges...` });
  batch(E.pw_contains, 1000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (p:Pathway {name:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (p)-[:CONTAINS]->(g)", { rows });
  });
  batch(E.ego_nbr, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (a:Gene {symbol:e[0]}) MATCH (b:Gene {symbol:e[1]}) CREATE (a)-[:EGO_NBR {rank:e[2]}]->(b)", { rows });
  });

  post({ type: "progress", pct: 85, text: "Wiring experimental & predicted gene signatures..." });
  batch(E.true_up, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (gt:GroundTruth {target:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (gt)-[:TRUE_UP {rank:e[2], z:e[3]}]->(g)", { rows });
  });
  batch(E.true_dn, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (gt:GroundTruth {target:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (gt)-[:TRUE_DOWN {rank:e[2], z:e[3]}]->(g)", { rows });
  });
  batch(E.inc_nbr, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:INCLUDED_NBR {rank:e[2]}]->(g)", { rows });
  });
  batch(E.drp_nbr, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:DROPPED_NBR {rank:e[2]}]->(g)", { rows });
  });
  batch(E.pred_up, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:PRED_UP {rank:e[2]}]->(g)", { rows });
  });
  batch(E.pred_dn, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:PRED_DOWN {rank:e[2]}]->(g)", { rows });
  });
  batch(E.pheno, 2000, (rows) => {
    execRaw("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (gt:GroundTruth {target:e[1]}) CREATE (r)-[:PHENOCOPIES {rank:e[2], cos:e[3]}]->(gt)", { rows });
  });

  ready = true;
  post({ type: "ready", ms: Math.round(performance.now() - t0), meta: bundle.meta });
  while (queue.length) dispatchMsg(queue.shift());
}

function isHk(g) {
  return g.startsWith("MT-") || g.startsWith("RPL") || g.startsWith("RPS");
}

function cypherStr(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return "[" + v.map(cypherStr).join(", ") + "]";
  return "'" + String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

function recordLiveRunMsg(m) {
  if (dead) return;
  const t = performance.now();
  try {
    const res = m.result || {};
    const rid = String(res.run_id || `live__${Date.now()}`);
    const tg = String(res.target_gene || "").toUpperCase();
    const disp = String(res.display_name || tg).toUpperCase();
    const inc = (res.included_neighbors || []).map((s) => String(s).toUpperCase());
    const drp = (res.dropped_neighbors || []).map((s) => String(s).toUpperCase());
    const extra = (res.extra_edges || []).map(([a, b]) => [String(a).toUpperCase(), String(b).toUpperCase()]);
    const upRaw = (res.up || []).map((s) => String(s).toUpperCase());
    const dnRaw = (res.down || []).map((s) => String(s).toUpperCase());
    const topUp = upRaw.filter((g) => !isHk(g)).slice(0, 40);
    const topDn = dnRaw.filter((g) => !isHk(g)).slice(0, 40);
    const pheno = (res.top_phenocopies || []).map((p, i) => ({
      gene: String(p.gene || "").toUpperCase(),
      rank: p.rank ?? i + 1,
      cos: typeof p.cos === "number" ? p.cos : 0,
    })).filter((p) => p.gene);
    const createdTs = res.created_ts || Date.now();
    const kgSpec = typeof res.kg_specificity === "number" ? res.kg_specificity : null;
    const passesSpec = kgSpec != null ? kgSpec >= 0.55 : null;
    const alarmIsr = res.alarm_counts?.isr ?? 0;
    const alarmUpr = res.alarm_counts?.upr ?? 0;
    const top1Match = pheno[0]?.gene ?? null;
    const top1Cos = pheno[0]?.cos ?? null;

    // 1. MERGE all referenced :Gene nodes first (MATCH on missing nodes silently no-ops edge CREATEs)
    const symSet = new Set([tg, disp, ...inc, ...drp, ...topUp, ...topDn, ...pheno.map((p) => p.gene)]);
    extra.forEach(([a, b]) => { if (a) symSet.add(a); if (b) symSet.add(b); });
    const allSyms = [...symSet].filter(Boolean);
    if (allSyms.length) {
      execRaw("UNWIND $syms AS s MERGE (g:Gene {symbol: s})", { syms: allSyms });
    }

    // 2. MERGE (:Run {run_id}) + SET properties (idempotent on run_id)
    const runProps = {
      rid,
      tg,
      disp,
      cell_idx: res.cell_idx ?? 0,
      n_direct_nbrs: inc.length,
      n_edges: res.n_edges ?? inc.length,
      n_up: upRaw.length,
      n_dn: dnRaw.length,
      cos_truth: res.cos_truth ?? null,
      direct_rank: res.direct_rank ?? null,
      hop1_rank: res.hop1_rank ?? null,
      cos_vs_null: res.cos_vs_null ?? null,
      kg_specificity: kgSpec,
      passes_specificity: passesSpec,
      top1_match: top1Match,
      top1_cos: top1Cos,
      alarm_isr: alarmIsr,
      alarm_upr: alarmUpr,
      top_up: topUp,
      top_dn: topDn,
      latency_ms: res.latency_ms ?? null,
      created_ts: createdTs,
      surgery_note: res.surgery_note ?? (drp.length ? `dropped_${drp.length}_edges` : "all_edges"),
    };
    execRaw(
      "MERGE (r:Run {run_id: $rid}) " +
      "SET r.group = 'live_surgery', r.kind = 'live', r.target_gene = $tg, r.kg_source_gene = $tg, " +
      "r.display_name = $disp, r.cell_idx = $cell_idx, r.n_direct_nbrs = $n_direct_nbrs, " +
      "r.n_edges = $n_edges, r.n_up = $n_up, r.n_dn = $n_dn, r.cos_truth = $cos_truth, " +
      "r.direct_rank = $direct_rank, r.hop1_rank = $hop1_rank, r.cos_vs_null = $cos_vs_null, " +
      "r.kg_specificity = $kg_specificity, r.passes_specificity = $passes_specificity, " +
      "r.top1_match = $top1_match, r.top1_cos = $top1_cos, r.alarm_isr = $alarm_isr, " +
      "r.alarm_upr = $alarm_upr, r.top_up = $top_up, r.top_dn = $top_dn, " +
      "r.latency_ms = $latency_ms, r.created_ts = $created_ts, r.surgery_note = $surgery_note",
      runProps
    );

    // 3. Wire Run -> Gene and Run -> GroundTruth relationships
    execRaw("MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: $tg}) CREATE (r)-[:TARGETED]->(g)", { rid, tg });
    execRaw("MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: $tg}) CREATE (r)-[:USED_KG_OF]->(g)", { rid, tg });

    const incRows = inc.map((sym, i) => [sym, i + 1]);
    if (incRows.length) {
      execRaw(
        "UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:INCLUDED_NBR {rank: e[1]}]->(g)",
        { rid, rows: incRows }
      );
    }
    const drpRows = drp.map((sym, i) => [sym, i + 1]);
    if (drpRows.length) {
      execRaw(
        "UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:DROPPED_NBR {rank: e[1]}]->(g)",
        { rid, rows: drpRows }
      );
    }
    const upRows = topUp.map((sym, i) => [sym, i + 1]);
    if (upRows.length) {
      execRaw(
        "UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:PRED_UP {rank: e[1]}]->(g)",
        { rid, rows: upRows }
      );
    }
    const dnRows = topDn.map((sym, i) => [sym, i + 1]);
    if (dnRows.length) {
      execRaw(
        "UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:PRED_DOWN {rank: e[1]}]->(g)",
        { rid, rows: dnRows }
      );
    }
    if (pheno.length) {
      const phRows = pheno.map((p) => [p.gene, p.rank, p.cos]);
      execRaw("UNWIND $rows AS e MERGE (gt:GroundTruth {target: e[0]})", { rows: phRows });
      execRaw(
        "UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (gt:GroundTruth {target: e[0]}) " +
        "CREATE (r)-[:PHENOCOPIES {rank: e[1], cos: e[2]}]->(gt)",
        { rid, rows: phRows }
      );
    }

    // 4. If this target gene had no EGO_NBR edges in the preloaded store (e.g., arbitrary 19,881-gene lookup),
    //    wire its STRING partners + extra edges so Cypher 25 QPP 1-3 hop causal bridges work for EVERY human gene.
    const existingEgo = execRaw("MATCH (:Gene {symbol: $tg})-[e:EGO_NBR]->() RETURN count(e) AS c", { tg });
    const egoCount = existingEgo.rows?.[0]?.c ?? 0;
    const allPartners = [...inc, ...drp];
    if (egoCount === 0 && allPartners.length) {
      const egoRows = allPartners.map((sym, i) => [sym, i + 1]);
      execRaw(
        "UNWIND $rows AS e MATCH (a:Gene {symbol: $tg}) MATCH (b:Gene {symbol: e[0]}) CREATE (a)-[:EGO_NBR {rank: e[1]}]->(b)",
        { tg, rows: egoRows }
      );
    }

    // Build human-readable replayable Cypher snippet for Export Cypher Replay
    const replayLines = [
      `// Live CellGraft run: ${rid} (${tg} as ${disp}, cell ${runProps.cell_idx}, ${runProps.n_edges} edges)`,
      `UNWIND ${cypherStr(allSyms)} AS s MERGE (:Gene {symbol: s});`,
      `MERGE (r:Run {run_id: ${cypherStr(rid)}})`,
      `SET r.group = 'live_surgery', r.target_gene = ${cypherStr(tg)}, r.display_name = ${cypherStr(disp)}, ` +
        `r.cell_idx = ${runProps.cell_idx}, r.n_edges = ${runProps.n_edges}, ` +
        `r.cos_truth = ${cypherStr(runProps.cos_truth)}, r.direct_rank = ${cypherStr(runProps.direct_rank)}, ` +
        `r.hop1_rank = ${cypherStr(runProps.hop1_rank)}, r.cos_vs_null = ${cypherStr(runProps.cos_vs_null)}, ` +
        `r.kg_specificity = ${cypherStr(runProps.kg_specificity)}, r.alarm_isr = ${alarmIsr}, r.alarm_upr = ${alarmUpr}, ` +
        `r.top_up = ${cypherStr(topUp)}, r.top_dn = ${cypherStr(topDn)}, r.latency_ms = ${cypherStr(runProps.latency_ms)}, ` +
        `r.created_ts = ${createdTs};`,
      `MATCH (r:Run {run_id: ${cypherStr(rid)}}), (g:Gene {symbol: ${cypherStr(tg)}}) CREATE (r)-[:TARGETED]->(g);`,
    ];
    if (incRows.length) {
      replayLines.push(`UNWIND ${cypherStr(incRows)} AS e MATCH (r:Run {run_id: ${cypherStr(rid)}}), (g:Gene {symbol: e[0]}) CREATE (r)-[:INCLUDED_NBR {rank: e[1]}]->(g);`);
    }
    if (drpRows.length) {
      replayLines.push(`UNWIND ${cypherStr(drpRows)} AS e MATCH (r:Run {run_id: ${cypherStr(rid)}}), (g:Gene {symbol: e[0]}) CREATE (r)-[:DROPPED_NBR {rank: e[1]}]->(g);`);
    }
    if (upRows.length) {
      replayLines.push(`UNWIND ${cypherStr(upRows)} AS e MATCH (r:Run {run_id: ${cypherStr(rid)}}), (g:Gene {symbol: e[0]}) CREATE (r)-[:PRED_UP {rank: e[1]}]->(g);`);
    }
    if (dnRows.length) {
      replayLines.push(`UNWIND ${cypherStr(dnRows)} AS e MATCH (r:Run {run_id: ${cypherStr(rid)}}), (g:Gene {symbol: e[0]}) CREATE (r)-[:PRED_DOWN {rank: e[1]}]->(g);`);
    }
    if (pheno.length) {
      const phRows = pheno.map((p) => [p.gene, p.rank, p.cos]);
      replayLines.push(`UNWIND ${cypherStr(phRows)} AS e MATCH (r:Run {run_id: ${cypherStr(rid)}}), (gt:GroundTruth {target: e[0]}) CREATE (r)-[:PHENOCOPIES {rank: e[1], cos: e[2]}]->(gt);`);
    }

    post({
      type: "result",
      id: m.id,
      columns: ["run_id"],
      rows: [{ run_id: rid }],
      replayCypher: replayLines.join("\n"),
      error: null,
      ms: +(performance.now() - t).toFixed(1),
    });
  } catch (e) {
    if (isWasmTrap(e)) {
      dead = true;
      post({ type: "fatal", error: String(e) });
      return;
    }
    post({ type: "result", id: m.id, columns: [], rows: [], error: String(e && e.message || e), ms: 0 });
  }
}

function runMsg(m) {
  if (dead) return;
  const t = performance.now();
  try {
    const out = JSON.parse(db.execute(m.cypher, m.params ? JSON.stringify(m.params) : null));
    post({
      type: "result",
      id: m.id,
      columns: out.columns || [],
      rows: out.rows || [],
      error: out.error || null,
      ms: +(performance.now() - t).toFixed(1),
    });
  } catch (e) {
    if (isWasmTrap(e)) {
      dead = true;
      post({ type: "fatal", error: String(e) });
      return;
    }
    post({ type: "result", id: m.id, columns: [], rows: [], error: String(e && e.message || e), ms: 0 });
  }
}

function dispatchMsg(m) {
  if (m.type === "query") runMsg(m);
  else if (m.type === "record_live_run") recordLiveRunMsg(m);
}

self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === "query" || m.type === "record_live_run") {
    if (ready) dispatchMsg(m);
    else queue.push(m);
  }
};

boot().catch((e) => post({ type: "fatal", error: String(e && e.message || e) }));
