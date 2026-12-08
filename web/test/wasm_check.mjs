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

process.exit(failed ? 1 : 0);
