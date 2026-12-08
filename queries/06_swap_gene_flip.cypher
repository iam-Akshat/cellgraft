// title: Causal swap gene-level verification
// about: For one causal swap, classifies its top predicted UP genes by whether they appear in the donor KG's vs the original name's Replogle ground truth.
// param: name_gene="CDK1"
// param: kg_gene="HSPA5"
MATCH (s:Run {group: 'causal_swap', target_gene: $name_gene, kg_source_gene: $kg_gene})-[p:PRED_UP]->(out:Gene)
WHERE p.rank <= 15
OPTIONAL MATCH (gt_kg:GroundTruth {target: $kg_gene})-[tk:TRUE_UP]->(out)
OPTIONAL MATCH (gt_nm:GroundTruth {target: $name_gene})-[tn:TRUE_UP]->(out)
RETURN p.rank AS pred_rank,
       out.symbol AS predicted_up_gene,
       tk.z AS donor_kg_true_z,
       tk.rank AS donor_kg_true_rank,
       tn.z AS name_true_z,
       tn.rank AS name_true_rank,
       CASE
         WHEN tk IS NOT NULL AND tn IS NULL THEN 'donor_kg_only'
         WHEN tn IS NOT NULL AND tk IS NULL THEN 'name_only'
         WHEN tk IS NOT NULL AND tn IS NOT NULL THEN 'shared'
         ELSE 'other'
       END AS source_match
ORDER BY p.rank ASC
