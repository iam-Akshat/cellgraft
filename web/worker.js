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
  while (queue.length) runMsg(queue.shift());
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

self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === "query") {
    if (ready) runMsg(m);
    else queue.push(m);
  }
};

boot().catch((e) => post({ type: "fatal", error: String(e && e.message || e) }));
