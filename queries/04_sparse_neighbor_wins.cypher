// title: Sparse-neighbor zero-shot wins over STRING 1-hop
// about: Genes with few Replogle-screened STRING neighbors (<= max_nbr) where graph-conditioned CellGemma beats 1-hop neighbor averaging.
// param: max_nbr=4
MATCH (z:Run {group: 'or1a1_zero_shot'})-[:TARGETED]->(g:Gene)
WHERE g.n_rep_nbrs <= $max_nbr
OPTIONAL MATCH (r:Run {group: 'real_full'})-[:TARGETED]->(g)
RETURN g.symbol AS gene,
       z.pathway AS pathway,
       g.n_rep_nbrs AS rep_nbrs,
       z.cos_truth AS or1a1_cos,
       z.direct_rank AS or1a1_rank,
       z.string_1hop_cos AS str1h_cos,
       z.delta_vs_string AS delta_vs_str1h,
       r.cos_truth AS real_cos,
       z.kg_specificity AS kg_spec,
       z.top_up[0..4] AS top4_up
ORDER BY z.delta_vs_string DESC
