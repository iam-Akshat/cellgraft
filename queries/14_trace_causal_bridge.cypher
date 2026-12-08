// title: Trace STRING causal bridge to predicted Replogle phenocopy (QPP)
// about: Uses a Cypher 25 quantified path pattern over STRING EGO_NBR edges (1 to 3 hops) linking any gene to its top CellGemma-predicted Replogle phenocopy.
// param: gene="ERN1"
// param: max_pheno_rank=3
MATCH (r:Run)-[:TARGETED]->(src:Gene {symbol: $gene})
WHERE r.group IN ['unscreened_real', 'or1a1_zero_shot']
MATCH (r)-[ph:PHENOCOPIES]->(gt:GroundTruth)-[:OF_GENE]->(dst:Gene)
WHERE ph.rank <= $max_pheno_rank AND src <> dst
MATCH p = (src) (()-[:EGO_NBR]->()){1,3} (dst)
WITH r.group AS run_group, ph.rank AS pheno_rank, ph.cos AS pheno_cos, dst.symbol AS phenocopy,
     [n IN nodes(p) | n.symbol] AS bridge, length(p) AS hops
RETURN run_group, pheno_rank, pheno_cos, phenocopy, hops, bridge
ORDER BY pheno_rank ASC, hops ASC
LIMIT 15
