// title: Store overview
// about: Counts of nodes by label and relationships by type across the CellGraft Relate store.
MATCH (n)
WITH labels(n)[0] AS label, count(*) AS count
RETURN 'node' AS kind, label AS name, count
ORDER BY count DESC
