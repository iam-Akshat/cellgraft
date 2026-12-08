# CLAUDE.md

See `@AGENTS.md` for full repository architecture, commands, Relate/CellGemma/Modal invariants, verification requirements, and Neo4j Relate Hackathon rules & judging criteria.

## Claude Code Notes
- `.mcp.json` configures the local read-only CellGraft MCP server (`uv run --extra mcp cellgraft mcp`). Call `schema` before writing ad-hoc Cypher queries against `data/cellgraft.relate`.
- Keep `AGENTS.md` as the single source of truth; do not duplicate repo instructions here.
