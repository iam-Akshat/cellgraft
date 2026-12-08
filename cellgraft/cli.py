"""Command line: cellgraft list | ask NAME [key=value ...] | cypher "..." | schema | mcp"""
from __future__ import annotations

import argparse
import json
import sys
import unicodedata

from .graph import CellGraft, _value

SCHEMA = """\
(:Pathway {name, n_bench_genes, n_unscreened_genes})-[:CONTAINS]->(:Gene)
(:Gene {symbol, k562_expr, in_replogle_targets, in_replogle_var, replogle_ad,
        pathway, n_string_nbrs, n_rep_nbrs, is_housekeeping})
(:Gene)-[:EGO_NBR {rank}]->(:Gene)                STRING top-20 ego-subgraph neighbor (rank 1..20)
(:GroundTruth {target, ad_count, pathway, n_up_sig, n_dn_sig, top_up, top_dn})
   -[:OF_GENE]->(:Gene)
   -[:TRUE_UP {rank, z}]->(:Gene)                 top 30 non-HK upregulated genes in Replogle K562
   -[:TRUE_DOWN {rank, z}]->(:Gene)               top 30 non-HK downregulated genes in Replogle K562
(:Run {run_id, group, kind, target_gene, kg_source_gene, display_name, pathway, mode,
       k_nbrs, surgery_note, n_direct_nbrs, n_edges, n_rep_nbr, n_up, n_dn, in_tokens,
       cos_truth, direct_rank, hop1_rank, cos_name_truth, name_direct_rank, follows_graph,
       cos_vs_real, cos_vs_null, kg_specificity, passes_specificity,
       string_1hop_cos, delta_vs_string, top1_match, top1_cos, top_up, top_dn})
   -[:TARGETED]->(:Gene)                          gene named or benchmarked
   -[:USED_KG_OF]->(:Gene)                        gene whose STRING ego-subgraph was fed to CellGemma
   -[:INCLUDED_NBR {rank}]->(:Gene)               direct STRING neighbors included in the prompt
   -[:DROPPED_NBR {rank}]->(:Gene)                direct STRING neighbors removed in ablation/surgery
   -[:PRED_UP {rank}]->(:Gene)                    top 40 non-HK predicted upregulated genes
   -[:PRED_DOWN {rank}]->(:Gene)                  top 40 non-HK predicted downregulated genes
   -[:PHENOCOPIES {rank, cos}]->(:GroundTruth)    top 10 closest Replogle K562 ground-truth matches
(:Note {text, author, at})-[:ABOUT]->(:Gene)      optional notes written via MCP --notes

Indexes: Gene.symbol, Pathway.name, GroundTruth.target, Run.run_id, Run.group."""


def _width(s: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)


def _cell(v) -> str:
    if v is None:
        return ""
    if isinstance(v, float):
        return f"{v:.4g}"
    if isinstance(v, (list, dict)):
        return json.dumps(v, ensure_ascii=False)
    return str(v).replace("\n", "\\n")


def table(rows: list[dict], max_col: int = 70) -> str:
    if not rows:
        return "(no rows)"
    cols = list(rows[0])
    cells = [[_cell(r.get(c)) for c in cols] for r in rows]
    cells = [[c if _width(c) <= max_col else c[: max_col - 1] + "…" for c in row] for row in cells]
    widths = [max(_width(c), *(_width(row[i]) for row in cells)) for i, c in enumerate(cols)]
    pad = lambda s, w: s + " " * (w - _width(s))
    lines = [
        "  ".join(pad(c, w) for c, w in zip(cols, widths)),
        "  ".join("-" * w for w in widths),
    ]
    lines += ["  ".join(pad(c, w) for c, w in zip(row, widths)) for row in cells]
    return "\n".join(lines)


def main(argv=None):
    p = argparse.ArgumentParser(prog="cellgraft", description=__doc__)
    p.add_argument("--store", default=None, help="path to the Relate store (default: data/cellgraft.relate)")
    p.add_argument("--json", action="store_true", help="print rows as JSON")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list", help="the named questions")
    s = sub.add_parser("ask", help="run a named question")
    s.add_argument("name")
    s.add_argument("params", nargs="*", help="key=value")
    s.add_argument("--show", action="store_true", help="print the Cypher first")
    s = sub.add_parser("cypher", help="run any read-only Cypher")
    s.add_argument("query")
    s.add_argument("params", nargs="*", help="key=value")
    sub.add_parser("schema", help="the graph model")
    s = sub.add_parser("mcp", help="serve the store to an agent over MCP (stdio)")
    s.add_argument("--notes", action="store_true", help="open writable and enable add_note")
    a = p.parse_args(argv)

    if a.cmd == "schema":
        print(SCHEMA)
        return
    if a.cmd == "mcp":
        from .mcp_server import serve

        try:
            serve(a.store, notes=a.notes)
        except FileNotFoundError as e:
            sys.exit(f"cellgraft: {e}")
        return
    try:
        cg = CellGraft(a.store)
    except FileNotFoundError as e:
        sys.exit(f"cellgraft: {e}")

    if a.cmd == "list":
        for name, q in cg.queries.items():
            ps = " ".join(f"{k}={v}" for k, v in q.params.items())
            print(f"{name:28s} {q.title}" + (f"\n{'':28s}   {ps}" if ps else ""))
        return

    params = {}
    for kv in a.params:
        k, sep, v = kv.partition("=")
        if not sep:
            sys.exit(f"parameters are key=value, got {kv!r}")
        params[k] = _value(v)

    if a.cmd == "ask":
        if a.name not in cg.queries:
            sys.exit(f"no question named {a.name!r}; try: cellgraft list")
        q = cg.queries[a.name]
        if not a.json:
            print(f"{q.title}\n{q.about}\n")
            if a.show:
                print(q.cypher + "\n")
        rows = cg.run(a.name, **params)
    else:
        rows = cg.cypher(a.query, **params)

    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1, default=str))
    else:
        print(table(rows))
        print(f"\n{len(rows)} rows, {cg.last_ms:.0f} ms")


if __name__ == "__main__":
    main()
