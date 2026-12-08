// title: Zero-shot (OR1A1) vs Real vs STRING-1hop scoreboard
// about: Side-by-side comparison of blinded single-token OR1A1 runs against real-name runs and the STRING 1-hop baseline.
// param: pathway=""
// param: limit=60
MATCH (z:Run {group: 'or1a1_zero_shot'})-[:TARGETED]->(g:Gene)
OPTIONAL MATCH (r:Run {group: 'real_full'})-[:TARGETED]->(g)
WHERE $pathway = '' OR z.pathway = $pathway
RETURN g.symbol AS gene,
       z.pathway AS pathway,
       g.n_rep_nbrs AS rep_nbrs,
       z.cos_truth AS or1a1_cos,
       z.direct_rank AS or1a1_rank,
       z.hop1_rank AS or1a1_1hop,
       r.cos_truth AS real_cos,
       r.direct_rank AS real_rank,
       z.string_1hop_cos AS str1h_cos,
       z.delta_vs_string AS vs_str1h,
       z.kg_specificity AS kg_spec,
       z.top1_match AS top1_match
ORDER BY z.direct_rank ASC, z.cos_truth DESC
LIMIT $limit
