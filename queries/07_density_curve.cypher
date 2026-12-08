// title: Ego-graph density curve
// about: Tracks how zero-shot OR1A1 accuracy and specificity evolve as STRING neighbors grow from k=1 to k=20.
// param: gene="HSPA5"
MATCH (r:Run)
WHERE (r.group = 'density_curve' AND r.target_gene = $gene)
   OR (r.group = 'or1a1_zero_shot' AND r.target_gene = $gene)
   OR r.run_id = 'ctrl_empty__OR1A1'
WITH r,
     CASE
       WHEN r.run_id = 'ctrl_empty__OR1A1' THEN 0
       WHEN r.k_nbrs IS NOT NULL THEN r.k_nbrs
       ELSE r.n_direct_nbrs
     END AS k
RETURN k,
       r.n_edges AS edges,
       r.cos_truth AS cos_truth,
       r.direct_rank AS direct_rank,
       r.cos_vs_real AS vs_real,
       r.cos_vs_null AS vs_null,
       r.kg_specificity AS kg_spec,
       r.top1_match AS top1_match,
       r.top_up[0..6] AS top6_up
ORDER BY k ASC
