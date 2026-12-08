// title: Unscreened human gene discoveries (absent from Replogle K562)
// about: Ranks unscreened human genes by KG specificity and top Replogle K562 phenocopy similarity, filtering out near-null fallbacks.
// param: min_specificity=0.55
// param: limit=40
MATCH (u:Run {group: 'unscreened_real'})-[:TARGETED]->(g:Gene)
WHERE u.kg_specificity >= $min_specificity
OPTIONAL MATCH (u)-[ph:PHENOCOPIES {rank: 1}]->(gt:GroundTruth)
RETURN g.symbol AS unscreened_gene,
       u.pathway AS pathway,
       g.k562_expr AS k562_expr,
       g.n_rep_nbrs AS rep_nbrs,
       u.kg_specificity AS kg_spec,
       gt.target AS top1_phenocopy,
       ph.cos AS phenocopy_cos,
       gt.pathway AS phenocopy_pathway,
       u.top_up[0..4] AS top4_up
ORDER BY ph.cos DESC, u.kg_specificity DESC
LIMIT $limit
