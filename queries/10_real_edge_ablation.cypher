// title: Progressive edge ablation on real gene names
// about: Shows how keeping the real gene name while removing STRING edges (full -> drop top 50% -> drop top 75% -> olfactory KG -> no KG) degrades accuracy.
// param: gene="HSPA5"
MATCH (r:Run)
WHERE r.target_gene = $gene
  AND r.group IN ['real_full', 'real_edge_ablation', 'name_only']
RETURN r.run_id AS run_id,
       r.group AS group,
       coalesce(r.surgery_note, r.mode) AS condition,
       r.n_direct_nbrs AS k,
       r.n_edges AS edges,
       r.cos_truth AS cos_truth,
       r.direct_rank AS direct_rank,
       r.cos_vs_real AS vs_full,
       r.kg_specificity AS kg_spec,
       r.top_up[0..5] AS top5_up
ORDER BY r.direct_rank ASC
