// title: Graph diff between two runs (added STRING neighbors and gained downstream genes)
// about: Compares any two Run nodes to list STRING neighbors added in run_b and top predicted UP genes that newly appeared.
// param: run_a="density__HSPA5__k15"
// param: run_b="or1a1__HSPA5"
MATCH (a:Run {run_id: $run_a}), (b:Run {run_id: $run_b})
OPTIONAL MATCH (a)-[:INCLUDED_NBR]->(na:Gene)
WITH a, b, collect(DISTINCT na.symbol) AS nbrs_a
OPTIONAL MATCH (b)-[ib:INCLUDED_NBR]->(nb:Gene)
WHERE NOT nb.symbol IN nbrs_a
WITH a, b, collect(DISTINCT nb.symbol) AS added_nbrs
OPTIONAL MATCH (a)-[pa:PRED_UP]->(ga:Gene) WHERE pa.rank <= 20
WITH a, b, added_nbrs, collect(DISTINCT ga.symbol) AS up_a
OPTIONAL MATCH (b)-[pb:PRED_UP]->(gb:Gene) WHERE pb.rank <= 20 AND NOT gb.symbol IN up_a
WITH a, b, added_nbrs, up_a, collect(DISTINCT gb.symbol) AS gained_up
OPTIONAL MATCH (b)-[pb2:PRED_UP]->(gb2:Gene) WHERE pb2.rank <= 20
WITH a, b, added_nbrs, up_a, gained_up, collect(DISTINCT gb2.symbol) AS up_b
RETURN a.run_id AS run_a,
       b.run_id AS run_b,
       a.direct_rank AS rank_a,
       b.direct_rank AS rank_b,
       added_nbrs,
       gained_up,
       [x IN up_a WHERE NOT x IN up_b] AS lost_up
