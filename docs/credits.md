# Credits, Licences & Disclosures

Every dataset, model, and runtime dependency used in CellGraft carries an open, commercially permissive licence. Non-commercial datasets (such as Parse 10M CC BY-NC 4.0) were explicitly excluded.

## Datasets, Models & Open-Source Libraries

| Component | Source | Licence |
|---|---|---|
| CellGraft code, queries, docs | This repository (`LICENSE`) | MIT |
| CellGemma (`google/cellgemma-e4b`) | Google DeepMind (Hugging Face) | Apache 2.0 |
| Replogle 2022 K562 essential pseudobulk | Replogle et al., *Cell* 2022 / scPerturb | CC BY 4.0 |
| STRING functional interaction ego-graphs | STRING DB (bundled in `google/cellgemma-e4b` `kg_sentences.json`) | CC BY 4.0 |
| Relate Python embedded store (`relate-db==1.5.0`) | Neo4j / Relate | Apache 2.0 |
| Relate browser WebAssembly (`@relate/relate-wasm` 1.5.0, vendored in `web/vendor/relate/`) | Neo4j / Relate (`web/vendor/relate/LICENSE`, `THIRDPARTY-NOTICES.md`) | Apache 2.0 |
| Optional live GPU inference host | Modal (`backend/modal_app.py`, running `google/cellgemma-e4b`) | Serverless cloud runtime (optional; local flows need no account/GPU) |
| Optional demo-video TTS helper (`scripts/demo_tts_elevenlabs.py`) | ElevenLabs Python SDK (`elevenlabs`, model `eleven_v4`) | MIT (SDK); API used only to narrate the demo video, not required to run CellGraft |

## Relate Scope & Non-Affiliation

- CellGraft uses Relate strictly through embedded Python `relate-db==1.5.0` (`data/cellgraft.relate`, opened `read_only=True`), Cypher 25 quantified path patterns, browser `@relate/relate-wasm` 1.5.0 (including live `live_surgery` Cypher write-back), and a custom Python MCP server (`cellgraft/mcp_server.py`) over the embedded store. It does not claim or wrap Relate's own built-in CLI or built-in MCP server.
- **Independent project created for the Neo4j Relate Hackathon; not affiliated with or endorsed by Neo4j.**

## AI Tool Assistance Disclosure

- AI coding assistants were used during development for software engineering, test authoring, documentation editing, and demo production tooling. All biological hypotheses, experimental controls, Cypher queries, statistical evaluations, and verification tests were independently executed and verified against Replogle 2022 K562 ground truth and `google/cellgemma-e4b` outputs.
- The demo video narration (`demo/cellgraft_demo.mp4`) was synthesized with ElevenLabs `eleven_v4` (voice `George`) via `scripts/demo_tts_elevenlabs.py`; the background ambient audio track was procedurally synthesized from scratch in Python with no third-party copyrighted audio.
