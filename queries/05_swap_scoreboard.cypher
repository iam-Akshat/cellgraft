// title: Causal KG swap scoreboard
// about: Directed 6x5 swap matrix pitting a real gene name against another pathway's STRING ego-subgraph.
// param: limit=40
MATCH (s:Run {group: 'causal_swap'})
RETURN s.target_gene AS name_gene,
       s.kg_source_gene AS donor_kg,
       s.pathway AS transition,
       s.cos_name_truth AS cos_name,
       s.name_direct_rank AS rank_name,
       s.cos_truth AS cos_donor_kg,
       s.direct_rank AS rank_donor_kg,
       s.follows_graph AS follows_graph,
       s.top1_match AS top1_phenocopy,
       s.top_up[0..4] AS top4_up
ORDER BY s.follows_graph DESC, s.direct_rank ASC
LIMIT $limit
