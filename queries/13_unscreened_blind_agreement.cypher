// title: Graph-only vs real-name agreement on unscreened genes
// about: Checks whether CellGemma predicts the same Replogle phenocopy and downstream genes for unscreened genes when blinded to OR1A1.
MATCH (u:Run {group: 'unscreened_real'})-[:TARGETED]->(g:Gene)<-[:TARGETED]-(b:Run {group: 'unscreened_blind'})
OPTIONAL MATCH (u)-[pu:PRED_UP]->(out:Gene)<-[pb:PRED_UP]-(b)
WHERE pu.rank <= 20 AND pb.rank <= 20
WITH g, u, b, count(DISTINCT out) AS shared_top20_up
RETURN g.symbol AS gene,
       u.pathway AS pathway,
       u.top1_match AS real_top1,
       b.top1_match AS blind_top1,
       u.kg_specificity AS real_spec,
       b.kg_specificity AS blind_spec,
       shared_top20_up,
       u.top_up[0..4] AS real_up,
       b.top_up[0..4] AS blind_up
ORDER BY shared_top20_up DESC
