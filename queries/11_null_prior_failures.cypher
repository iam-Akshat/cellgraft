// title: Null-prior failure audit (where OR1A1 collapses to K562 baseline)
// about: Honest limit check listing zero-shot runs whose predictions stay close to the empty OR1A1 K562 erythroid null prior.
// param: min_null_cos=0.45
MATCH (z:Run {group: 'or1a1_zero_shot'})-[:TARGETED]->(g:Gene)
WHERE z.cos_vs_null >= $min_null_cos
OPTIONAL MATCH (r:Run {group: 'real_full'})-[:TARGETED]->(g)
RETURN g.symbol AS gene,
       z.pathway AS pathway,
       g.n_rep_nbrs AS rep_nbrs,
       z.cos_vs_null AS vs_null,
       z.cos_vs_real AS vs_real,
       z.direct_rank AS or1a1_rank,
       r.direct_rank AS real_rank,
       z.top_up[0..5] AS top5_up
ORDER BY z.cos_vs_null DESC
