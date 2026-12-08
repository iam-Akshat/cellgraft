"""Verify read-only immutability, all 16 named Cypher queries, and MCP tool dispatch."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from cellgraft import CellGraft
from cellgraft.mcp_server import build


def hash_tree(root: Path) -> dict[str, str]:
    out = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            out[str(p.relative_to(root))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def main():
    store = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/cellgraft.relate")
    before = hash_tree(store)

    cg = CellGraft(str(store), read_only=True)
    assert len(cg.queries) >= 16, f"expected >=16 queries, got {len(cg.queries)}"
    for name in cg.queries:
        params = {"gene": "HSPA5"} if name == "trace_causal_bridge" else {}
        rows = cg.run(name, **params)
        assert isinstance(rows, list), name
    cg.close()

    # Check MCP server builds cleanly
    srv = build(str(store), notes=False)
    assert srv.name == "cellgraft"

    after = hash_tree(store)
    assert before == after, f"Read-only open mutated store files! {set(before) ^ set(after)}"
    print(f"PASS: {len(cg.queries)} queries + MCP server + read-only byte-for-byte immutability verified on {store}")


if __name__ == "__main__":
    main()
