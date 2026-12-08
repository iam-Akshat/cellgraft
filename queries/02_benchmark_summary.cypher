// title: Benchmark summary by experiment group
// about: Aggregate accuracy, retrieval rank, STRING-1hop delta, and KG specificity across every Run group.
MATCH (r:Run)
WITH r.group AS group,
     count(r) AS runs,
     round(avg(r.cos_truth) * 1000) / 1000.0 AS mean_cos,
     sum(CASE WHEN r.direct_rank IS NOT NULL AND r.direct_rank <= 10 THEN 1 ELSE 0 END) AS direct_top10,
     sum(CASE WHEN r.hop1_rank IS NOT NULL AND r.hop1_rank <= 10 THEN 1 ELSE 0 END) AS hop1_top10,
     round(avg(r.cos_vs_null) * 1000) / 1000.0 AS mean_vs_null,
     round(avg(r.kg_specificity) * 1000) / 1000.0 AS mean_specificity,
     round(avg(r.delta_vs_string) * 1000) / 1000.0 AS mean_vs_str1h
RETURN group, runs, mean_cos, direct_top10, hop1_top10, mean_vs_null, mean_specificity, mean_vs_str1h
ORDER BY runs DESC, group ASC
