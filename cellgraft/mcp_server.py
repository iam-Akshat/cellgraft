"""MCP server over the embedded CellGraft Relate store."""
from __future__ import annotations

import asyncio
import datetime
import json

import mcp.types as types
from mcp.server import Server
from mcp.server.stdio import stdio_server

from .cli import SCHEMA
from .graph import CellGraft

MAX_ROWS = 60
INTRO = (
    "CellGraft: causal knowledge-graph surgery experiments on Google DeepMind CellGemma (google/cellgemma-e4b), "
    "joined in one Relate graph with the 19,881-gene STRING ego-network and all 2,058 Replogle 2022 K562 Perturb-seq "
    "ground-truth knockdown profiles. Always check `cos_vs_null` and `passes_specificity` alongside `cos_truth`: "
    "weak or isolated K562 pathways can collapse toward the K562 erythroid null prior (OR1A1 with 0 edges)."
)


def _schema_for(default):
    if isinstance(default, bool):
        return {"type": "boolean"}
    if isinstance(default, int):
        return {"type": "integer"}
    if isinstance(default, float):
        return {"type": "number"}
    return {"type": "string"}


def build(store: str | None = None, notes: bool = False) -> Server:
    cg = CellGraft(store, read_only=not notes)

    def tools() -> list[types.Tool]:
        out = [
            types.Tool(
                name="schema",
                description="The graph model (labels, relationships, properties), node counts, and all named questions. Call first.",
                input_schema={"type": "object", "properties": {}},
            ),
            types.Tool(
                name="cypher",
                description=f"Run any read-only Cypher 25 query against the store. Returns at most {MAX_ROWS} rows.",
                input_schema={
                    "type": "object",
                    "required": ["query"],
                    "properties": {
                        "query": {"type": "string"},
                        "params": {"type": "object", "description": "values for $parameters"},
                    },
                },
            ),
        ]
        for name, q in cg.queries.items():
            props = {k: {**_schema_for(v), "default": v, "description": f"default {v!r}"} for k, v in q.params.items()}
            out.append(
                types.Tool(
                    name=name,
                    description=f"{q.title} {q.about}",
                    input_schema={"type": "object", "properties": props},
                )
            )
        if notes:
            out.append(
                types.Tool(
                    name="add_note",
                    description="Attach a note to a gene node as (:Note)-[:ABOUT]->(:Gene).",
                    input_schema={
                        "type": "object",
                        "required": ["gene", "text", "author"],
                        "properties": {
                            "gene": {"type": "string", "description": "gene symbol such as HSPA5"},
                            "text": {"type": "string"},
                            "author": {"type": "string"},
                        },
                    },
                )
            )
        return out

    def call(name: str, args: dict) -> dict:
        try:
            if name == "schema":
                return {
                    "about": INTRO,
                    "model": SCHEMA,
                    "counts": cg.run("overview"),
                    "questions": {n: {"title": q.title, "params": q.params} for n, q in cg.queries.items()},
                }
            if name == "add_note" and notes:
                rows = cg.cypher(
                    "MATCH (g:Gene {symbol:$gene}) CREATE (n:Note {text:$text, author:$author, at:$at})-[:ABOUT]->(g) "
                    "RETURN g.symbol AS gene, n.text AS note",
                    gene=args["gene"].upper(),
                    text=args["text"],
                    author=args["author"],
                    at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                )
                cg.db.flush()
                return {"saved": True, "rows": rows} if rows else {"saved": False, "error": "no such gene"}
            if name == "cypher":
                rows = cg.cypher(args["query"], **(args.get("params") or {}))
            elif name in cg.queries:
                rows = cg.run(name, **args)
            else:
                return {"error": f"unknown tool {name}"}
        except Exception as e:
            return {"error": str(e)[:600]}
        out = {"rows": rows[:MAX_ROWS], "row_count": len(rows), "ms": round(cg.last_ms, 1)}
        if len(rows) > MAX_ROWS:
            out["truncated"] = f"showing the first {MAX_ROWS} of {len(rows)} rows"
        return out

    async def on_list_tools(ctx, params):
        return types.ListToolsResult(tools=tools())

    async def on_call_tool(ctx, params):
        result = call(params.name, dict(params.arguments or {}))
        return types.CallToolResult(
            content=[types.TextContent(type="text", text=json.dumps(result, ensure_ascii=False, default=str))],
            is_error="error" in result,
        )

    return Server(
        "cellgraft",
        version="0.1.0",
        instructions=INTRO,
        on_list_tools=on_list_tools,
        on_call_tool=on_call_tool,
    )


def serve(store: str | None = None, notes: bool = False):
    server = build(store, notes)

    async def run():
        async with stdio_server() as (r, w):
            await server.run(r, w, server.create_initialization_options())

    asyncio.run(run())
