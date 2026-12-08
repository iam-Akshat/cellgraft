// Loads web/data/cellgraft.json into the real Relate 1.5.0 WebAssembly engine under Node
// and runs all 16 named Cypher 25 queries plus every inline UI query from web/app.js.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import init, { RelateDb } from "../vendor/relate/relate.js";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
await init({ module_or_path: readFileSync(join(web, "vendor/relate/relate_bg.wasm")) });
const db = new RelateDb();

const run = (c, p) => {
  const r = JSON.parse(db.execute(c, p ? JSON.stringify(p) : null));
  if (r.error) throw new Error(r.error);
  return r;
};
const batch = (rows, size, fn) => {
  for (let i = 0; i < rows.length; i += size) fn(rows.slice(i, i + size));
};

const t0 = performance.now();
const bundle = JSON.parse(readFileSync(join(web, "data/cellgraft.json"), "utf8"));
const queries = JSON.parse(readFileSync(join(web, "data/queries.json"), "utf8"));

for (const stmt of [
  "CREATE INDEX gene_symbol FOR (n:Gene) ON (n.symbol)",
  "CREATE INDEX pathway_name FOR (n:Pathway) ON (n.name)",
  "CREATE INDEX gt_target FOR (n:GroundTruth) ON (n.target)",
  "CREATE INDEX run_id FOR (n:Run) ON (n.run_id)",
  "CREATE INDEX run_group FOR (n:Run) ON (n.group)",
]) run(stmt);

if (bundle.pathways.length) {
  run("UNWIND $rows AS r CREATE (:Pathway {name:r.name, n_bench_genes:r.n_bench_genes, n_unscreened_genes:r.n_unscreened_genes})", { rows: bundle.pathways });
}
batch(bundle.genes, 800, (rows) =>
  run("UNWIND $rows AS r CREATE (:Gene {symbol:r.symbol, k562_expr:r.k562_expr, in_replogle_targets:r.in_replogle_targets, in_replogle_var:r.in_replogle_var, replogle_ad:r.replogle_ad, pathway:r.pathway, n_string_nbrs:r.n_string_nbrs, n_rep_nbrs:r.n_rep_nbrs, is_housekeeping:r.is_housekeeping})", { rows })
);
batch(bundle.ground_truths, 300, (rows) =>
  run("UNWIND $rows AS r MATCH (g:Gene {symbol:r.target}) CREATE (:GroundTruth {target:r.target, ad_count:r.ad_count, pathway:r.pathway, n_up_sig:r.n_up_sig, n_dn_sig:r.n_dn_sig, top_up:r.top_up, top_dn:r.top_dn})-[:OF_GENE]->(g)", { rows })
);
batch(bundle.runs, 150, (rows) =>
  run("UNWIND $rows AS r CREATE (:Run {run_id:r.run_id, group:r.group, kind:r.kind, target_gene:r.target_gene, kg_source_gene:r.kg_source_gene, display_name:r.display_name, pathway:r.pathway, mode:r.mode, k_nbrs:r.k_nbrs, surgery_note:r.surgery_note, n_direct_nbrs:r.n_direct_nbrs, n_edges:r.n_edges, n_rep_nbr:r.n_rep_nbr, n_up:r.n_up, n_dn:r.n_dn, in_tokens:r.in_tokens, cos_truth:r.cos_truth, direct_rank:r.direct_rank, hop1_rank:r.hop1_rank, cos_name_truth:r.cos_name_truth, name_direct_rank:r.name_direct_rank, follows_graph:r.follows_graph, cos_vs_real:r.cos_vs_real, cos_vs_null:r.cos_vs_null, kg_specificity:r.kg_specificity, passes_specificity:r.passes_specificity, string_1hop_cos:r.string_1hop_cos, delta_vs_string:r.delta_vs_string, top1_match:r.top1_match, top1_cos:r.top1_cos, top_up:r.top_up, top_dn:r.top_dn})", { rows })
);
run("MATCH (r:Run) MATCH (g:Gene {symbol:r.target_gene}) CREATE (r)-[:TARGETED]->(g)");
run("MATCH (r:Run) WHERE r.kg_source_gene IS NOT NULL MATCH (g:Gene {symbol:r.kg_source_gene}) CREATE (r)-[:USED_KG_OF]->(g)");

const E = bundle.edges;
batch(E.pw_contains, 1000, (rows) => run("UNWIND $rows AS e MATCH (p:Pathway {name:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (p)-[:CONTAINS]->(g)", { rows }));
batch(E.ego_nbr, 2000, (rows) => run("UNWIND $rows AS e MATCH (a:Gene {symbol:e[0]}) MATCH (b:Gene {symbol:e[1]}) CREATE (a)-[:EGO_NBR {rank:e[2]}]->(b)", { rows }));
batch(E.true_up, 2000, (rows) => run("UNWIND $rows AS e MATCH (gt:GroundTruth {target:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (gt)-[:TRUE_UP {rank:e[2], z:e[3]}]->(g)", { rows }));
batch(E.true_dn, 2000, (rows) => run("UNWIND $rows AS e MATCH (gt:GroundTruth {target:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (gt)-[:TRUE_DOWN {rank:e[2], z:e[3]}]->(g)", { rows }));
batch(E.inc_nbr, 2000, (rows) => run("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:INCLUDED_NBR {rank:e[2]}]->(g)", { rows }));
batch(E.drp_nbr, 2000, (rows) => run("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:DROPPED_NBR {rank:e[2]}]->(g)", { rows }));
batch(E.pred_up, 2000, (rows) => run("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:PRED_UP {rank:e[2]}]->(g)", { rows }));
batch(E.pred_dn, 2000, (rows) => run("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (g:Gene {symbol:e[1]}) CREATE (r)-[:PRED_DOWN {rank:e[2]}]->(g)", { rows }));
batch(E.pheno, 2000, (rows) => run("UNWIND $rows AS e MATCH (r:Run {run_id:e[0]}) MATCH (gt:GroundTruth {target:e[1]}) CREATE (r)-[:PHENOCOPIES {rank:e[2], cos:e[3]}]->(gt)", { rows }));

console.log(`Loaded Relate 1.5.0 WASM in ${Math.round(performance.now() - t0)} ms`);

let failed = 0;
for (const q of queries) {
  const params = { ...q.params };
  if (q.name === "trace_causal_bridge") params.gene = "HSPA5";
  const t = performance.now();
  try {
    const r = run(q.cypher, params);
    console.log(`  [OK] ${q.name.padEnd(28)} ${String(r.rows.length).padStart(3)} rows  ${(performance.now() - t).toFixed(1).padStart(6)} ms`);
  } catch (e) {
    failed++;
    console.log(`  [ERR] ${q.name.padEnd(28)} ${e.message}`);
  }
}

// Inline UI queries from web/app.js
const all20 = run("MATCH (:Gene {symbol:'HSPA5'})-[e:EGO_NBR]->(n:Gene) RETURN n.symbol AS sym, e.rank AS rk ORDER BY e.rank ASC");
const inter = run(
  "MATCH (a:Gene)-[:EGO_NBR]->(b:Gene) WHERE a.symbol IN $syms AND b.symbol IN $syms AND a.symbol < b.symbol RETURN DISTINCT a.symbol AS s, b.symbol AS t",
  { syms: all20.rows.map((x) => x.sym) }
);
console.log(`  [OK] UI inline HSPA5 clique      ${all20.rows.length} nbrs, ${inter.rows.length} inter-partner chords`);

// Live Simulator Relate WASM write-back + QPP bridge + notebook + fallback search checks
{
  const mockRes = {
    run_id: "live__hspa5__test000001",
    target_gene: "HSPA5",
    display_name: "OR1A1",
    cell_idx: 0,
    included_neighbors: ["HSP90B1", "PDIA3", "HYOU1", "CANX", "DNAJC10", "SIL1", "DNAJB11", "P4HB", "MANF", "CALR", "PDIA6", "SIGMAR1", "PDIA4", "DNAJC1", "DNAJB9", "HSPA8", "DERL1"],
    dropped_neighbors: ["EIF2AK3", "ATF6", "ERN1"],
    extra_edges: [],
    n_edges: 76,
    up: ["SDF2L1", "HSP90B1", "PDIA4", "CRELD2", "HERPUD1", "PDIA6", "MANF", "PPIB", "HSPA5", "DDIT3"],
    down: ["MYC", "CDK1"],
    cos_truth: 0.7433,
    direct_rank: 3,
    hop1_rank: 3,
    cos_vs_null: -0.0453,
    kg_specificity: 1.0,
    top_phenocopies: [
      { gene: "GBF1", cos: 0.7931, rank: 1 },
      { gene: "NPLOC4", cos: 0.7883, rank: 2 },
      { gene: "HSPA5", cos: 0.7433, rank: 3 },
    ],
    alarm_counts: { isr: 1, upr: 7 },
    latency_ms: 32000,
    created_ts: Date.now(),
  };
  const allSyms = [...new Set([
    mockRes.target_gene, mockRes.display_name,
    ...mockRes.included_neighbors, ...mockRes.dropped_neighbors,
    ...mockRes.up, ...mockRes.down,
    ...mockRes.top_phenocopies.map((p) => p.gene),
  ])];
  run("UNWIND $syms AS s MERGE (g:Gene {symbol: s})", { syms: allSyms });
  run(
    "MERGE (r:Run {run_id: $rid}) " +
    "SET r.group = 'live_surgery', r.kind = 'live', r.target_gene = $tg, r.kg_source_gene = $tg, " +
    "r.display_name = $disp, r.cell_idx = $cell_idx, r.n_direct_nbrs = $n_direct_nbrs, " +
    "r.n_edges = $n_edges, r.n_up = $n_up, r.n_dn = $n_dn, r.cos_truth = $cos_truth, " +
    "r.direct_rank = $direct_rank, r.hop1_rank = $hop1_rank, r.cos_vs_null = $cos_vs_null, " +
    "r.kg_specificity = $kg_specificity, r.passes_specificity = $passes_specificity, " +
    "r.top1_match = $top1_match, r.top1_cos = $top1_cos, r.alarm_isr = $alarm_isr, " +
    "r.alarm_upr = $alarm_upr, r.top_up = $top_up, r.top_dn = $top_dn, " +
    "r.latency_ms = $latency_ms, r.created_ts = $created_ts",
    {
      rid: mockRes.run_id,
      tg: mockRes.target_gene,
      disp: mockRes.display_name,
      cell_idx: mockRes.cell_idx,
      n_direct_nbrs: mockRes.included_neighbors.length,
      n_edges: mockRes.n_edges,
      n_up: mockRes.up.length,
      n_dn: mockRes.down.length,
      cos_truth: mockRes.cos_truth,
      direct_rank: mockRes.direct_rank,
      hop1_rank: mockRes.hop1_rank,
      cos_vs_null: mockRes.cos_vs_null,
      kg_specificity: mockRes.kg_specificity,
      passes_specificity: true,
      top1_match: mockRes.top_phenocopies[0].gene,
      top1_cos: mockRes.top_phenocopies[0].cos,
      alarm_isr: mockRes.alarm_counts.isr,
      alarm_upr: mockRes.alarm_counts.upr,
      top_up: mockRes.up,
      top_dn: mockRes.down,
      latency_ms: mockRes.latency_ms,
      created_ts: mockRes.created_ts,
    }
  );
  run("MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: $tg}) CREATE (r)-[:TARGETED]->(g)", { rid: mockRes.run_id, tg: mockRes.target_gene });
  run("MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: $tg}) CREATE (r)-[:USED_KG_OF]->(g)", { rid: mockRes.run_id, tg: mockRes.target_gene });
  run("UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:INCLUDED_NBR {rank: e[1]}]->(g)", { rid: mockRes.run_id, rows: mockRes.included_neighbors.map((s, i) => [s, i + 1]) });
  run("UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:DROPPED_NBR {rank: e[1]}]->(g)", { rid: mockRes.run_id, rows: mockRes.dropped_neighbors.map((s, i) => [s, i + 1]) });
  run("UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:PRED_UP {rank: e[1]}]->(g)", { rid: mockRes.run_id, rows: mockRes.up.map((s, i) => [s, i + 1]) });
  run("UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (g:Gene {symbol: e[0]}) CREATE (r)-[:PRED_DOWN {rank: e[1]}]->(g)", { rid: mockRes.run_id, rows: mockRes.down.map((s, i) => [s, i + 1]) });
  const phRows = mockRes.top_phenocopies.map((p) => [p.gene, p.rank, p.cos]);
  run("UNWIND $rows AS e MERGE (gt:GroundTruth {target: e[0]})", { rows: phRows });
  run("UNWIND $rows AS e MATCH (r:Run {run_id: $rid}) MATCH (gt:GroundTruth {target: e[0]}) CREATE (r)-[:PHENOCOPIES {rank: e[1], cos: e[2]}]->(gt)", { rid: mockRes.run_id, rows: phRows });

  const nb = run(
    "MATCH (r:Run {group: 'live_surgery'}) " +
    "RETURN r.run_id AS run_id, r.target_gene AS target, r.display_name AS display, " +
    "r.n_edges AS edges, r.direct_rank AS rank, r.kg_specificity AS trust, " +
    "r.alarm_isr AS isr, r.alarm_upr AS upr, r.top1_match AS top1, r.latency_ms AS ms " +
    "ORDER BY r.created_ts DESC"
  );
  if (nb.rows.length !== 1 || nb.rows[0].run_id !== mockRes.run_id || nb.rows[0].upr !== 7) {
    failed++;
    console.log("  [ERR] live_surgery notebook assertion failed:", JSON.stringify(nb.rows));
  } else {
    console.log(`  [OK] live_surgery write-back     ${nb.rows.length} row  (upr=${nb.rows[0].upr}, rank=#${nb.rows[0].rank})`);
  }

  const liveBridge = run(
    "MATCH (r:Run {group: 'live_surgery', run_id: $run_id})-[:TARGETED]->(src:Gene {symbol: $gene}) " +
    "MATCH (r)-[ph:PHENOCOPIES]->(gt:GroundTruth)-[:OF_GENE]->(dst:Gene) " +
    "WHERE ph.rank <= $max_pheno_rank AND src <> dst " +
    "MATCH p = (src) (()-[:EGO_NBR]->()){1,3} (dst) " +
    "WITH r.group AS run_group, ph.rank AS pheno_rank, ph.cos AS pheno_cos, dst.symbol AS phenocopy, " +
    "[n IN nodes(p) | n.symbol] AS bridge, length(p) AS hops " +
    "RETURN run_group, pheno_rank, pheno_cos, phenocopy, hops, bridge " +
    "ORDER BY pheno_rank ASC, hops ASC LIMIT 15",
    { run_id: mockRes.run_id, gene: "HSPA5", max_pheno_rank: 3 }
  );
  if (liveBridge.rows.length < 1) {
    failed++;
    console.log("  [ERR] live_surgery QPP bridge returned 0 rows");
  } else {
    console.log(`  [OK] live_surgery QPP bridge     ${liveBridge.rows.length} paths`);
  }

  // Verify local fallback search query syntax
  const srch = run(
    "MATCH (g:Gene) WHERE g.symbol STARTS WITH $q OR g.symbol CONTAINS $q " +
    "WITH g, CASE WHEN g.symbol STARTS WITH $q THEN 0 ELSE 1 END AS pref " +
    "RETURN g.symbol AS symbol, g.in_replogle_targets AS in_replogle, g.n_string_nbrs AS n_partners " +
    "ORDER BY pref ASC, symbol ASC LIMIT 18",
    { q: "HSPA" }
  );
  if (srch.rows.length < 1 || !srch.rows.some((r) => r.symbol === "HSPA5")) {
    failed++;
    console.log("  [ERR] live_surgery local fallback search failed:", JSON.stringify(srch.rows));
  } else {
    console.log(`  [OK] live local fallback search  ${srch.rows.length} hits (incl. HSPA5)`);
  }
}

process.exit(failed ? 1 : 0);
