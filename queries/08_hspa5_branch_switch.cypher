// title: HSPA5 PERK/CHOP to IRE1/ATF6 UPR phase-transition dissection
// about: Counts canonical PERK/CHOP ISR genes vs IRE1/ATF6 ER-lumenal UPR genes across every HSPA5 density step and surgical edge edit.
MATCH (r:Run)
WHERE (r.target_gene = 'HSPA5' AND r.group IN ['density_curve', 'hspa5_surgery', 'or1a1_zero_shot', 'real_full'])
   OR r.run_id = 'ctrl_empty__OR1A1'
OPTIONAL MATCH (r)-[pu:PRED_UP]->(g:Gene)
WHERE pu.rank <= 20
WITH r,
     collect(CASE WHEN g.symbol IN ['DDIT3', 'DDIT4', 'TRIB3', 'ATF5'] THEN g.symbol END) AS isr_hits,
     collect(CASE WHEN g.symbol IN ['PDIA4', 'SDF2L1', 'HSP90B1', 'CRELD2', 'PDIA6', 'HERPUD1', 'MANF'] THEN g.symbol END) AS upr_hits
RETURN r.run_id AS run_id,
       r.n_direct_nbrs AS k,
       r.n_edges AS edges,
       r.surgery_note AS note,
       r.direct_rank AS rank_hspa5,
       r.cos_vs_real AS vs_real,
       size([x IN isr_hits WHERE x IS NOT NULL]) AS n_isr_chop,
       size([x IN upr_hits WHERE x IS NOT NULL]) AS n_upr_lumen,
       [x IN isr_hits WHERE x IS NOT NULL] AS isr_genes,
       [x IN upr_hits WHERE x IS NOT NULL] AS upr_genes
ORDER BY r.group, r.n_direct_nbrs, r.run_id
