// title: Full 360-degree profile of one gene
// about: Returns a gene's K562 expression, Replogle ground truth, top STRING neighbors, and every CellGemma experiment touching it.
// param: symbol="HSPA5"
MATCH (g:Gene {symbol: $symbol})
OPTIONAL MATCH (gt:GroundTruth)-[:OF_GENE]->(g)
OPTIONAL MATCH (g)-[e:EGO_NBR]->(nb:Gene)
WHERE e.rank <= 10
WITH g, gt, collect(nb.symbol) AS top10_string
OPTIONAL MATCH (r:Run)
WHERE r.target_gene = $symbol OR r.kg_source_gene = $symbol
RETURN g.symbol AS symbol,
       g.pathway AS pathway,
       g.k562_expr AS k562_expr,
       g.in_replogle_targets AS in_replogle,
       gt.ad_count AS replogle_ad,
       gt.top_up[0..5] AS true_up,
       top10_string,
       r.run_id AS run_id,
       r.group AS run_group,
       r.cos_truth AS cos_truth,
       r.direct_rank AS direct_rank,
       r.kg_specificity AS kg_spec
ORDER BY r.group, r.run_id
