// title: Shared downstream transcriptional effectors across runs
// about: Finds genes most frequently predicted upregulated across high-specificity zero-shot runs and checks how often Replogle K562 ground truth agrees.
// param: group="or1a1_zero_shot"
// param: min_specificity=0.55
// param: limit=25
MATCH (r:Run {group: $group})-[p:PRED_UP]->(out:Gene)
WHERE r.kg_specificity >= $min_specificity AND p.rank <= 20
OPTIONAL MATCH (r)-[:TARGETED]->(tg:Gene)<-[:OF_GENE]-(gt:GroundTruth)-[:TRUE_UP]->(out)
WITH out.symbol AS downstream_gene,
     count(DISTINCT r) AS n_runs_pred_up,
     count(DISTINCT gt) AS n_true_up_confirmed,
     collect(DISTINCT r.pathway)[0..5] AS pathways
RETURN downstream_gene, n_runs_pred_up, n_true_up_confirmed, pathways
ORDER BY n_runs_pred_up DESC, n_true_up_confirmed DESC
LIMIT $limit
