# Changelog

All notable changes to Agentloom are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.2.0] - 2026-12-24

### Added

- `agentloom dashboard [--dir <dir>] [--port 4317] [--host 127.0.0.1] [--run <journal>] [--no-open] [--json]`: zero-dependency live **Agent Office** for any `.agentloom/` directory.
  - Isometric pixel-art office rendered entirely in code on a 640x340 buffer: floor, walls, skyline windows, neon sign, string lights, whiteboard, shelf, server rack, desks, monitors showing live agent status, per-agent sprites, server rack LEDs, plants, lounge, cat, robot vacuum, dust and pulse effects.
  - Per-agent sprites are derived deterministically from the agent id (hair, skin, shirt, accent, glasses) so the same agent always looks the same across runs.
  - Right-hand inspector: selected desk, token/time stats, assignment, live work snapshots, output; click any worker or crew row to inspect. Crew list and run overview for the whole run.
  - Multi-floor support: runs with more than six workers get floor tabs in the stage header.
  - `GET /api/state?run=`, `GET /api/events?run=` (SSE), `GET /api/health`, static assets from `src/dashboard/public/`. Frontend is vanilla JS + Canvas with no build step and no runtime dependencies; `src/dashboard/public/` ships in the npm package.
  - Journal watcher pushes live updates over SSE as `.jsonl` files grow; no refresh needed.
- `docs/dashboard.png` screenshot of the dashboard with a live seven-worker run.

### Changed

- Default model is now `deepseek-v4.1-flash-1214` (overridable via `OPENAI_MODEL`), wired through the OpenAI provider, CLI provider auto-detection, and the bundled `research`, `code-review`, and `council` flows. `DEFAULT_MODEL` is exported from the package.
- `MockProvider` accepts a `model` option (default `mock-1`); swarm delegation records the provider model when the node does not override it.
- Version bumped to 1.2.0 (`agentloom dashboard` joins the CLI).
- CI now smoke-tests the dashboard server (health, static assets, state JSON) on each push and pull request.

## [1.1.0] - 2026-12-23

### Added

- `agentloom demo`: runs the built-in `council` flow offline in mock mode, prints the span tree, and writes `.agentloom/demo.html`.
- `agentloom ask "<prompt>"`: one prompt to one agent with optional `--tools`, `--system`, `--max-steps`, `--timeout-ms`, budgets, `--report`, and `--json`. Answer on stdout, stats on stderr.
- Built-in flows runnable by name (`agentloom run research|code-review|council`); `flows/council.js` added (three parallel advisors + chair).
- `agentloom flows`: lists built-ins with node/agent counts, topological order, and copy-paste examples.
- `agentloom init [dir] [--force]`: scaffolds `flows/starter.js` importing from `agentloom`.
- `agentloom doctor`: checks Node version, provider env vars, auto-detection, tools, and built-ins.
- `agentloom trace <journal> --html [file]` and `run/ask --report <file>`: self-contained offline HTML trace report via new `renderHtmlReport` export (inline CSS, no scripts, no external assets, HTML-escaped span content).
- Friendly provider auto-detection in the CLI: openai → anthropic → ollama → mock fallback with a stderr notice. Built-in flows adapt to whichever provider is configured (`--provider`, `--model` to override).
- Successful `run` now prints the summary line plus the output text of every sink node.
- Unknown/absent provider keys for explicitly forced `--provider` fail fast with exit code 2.

### Changed

- Built-in flow files no longer block on OpenAI: when their named provider is unavailable the CLI points them at the configured provider and its model.
- `run` summary includes provider, journal path, and report path.
- README rewritten quickstart: demo → real model → built-ins → reports → scaffold → library; added `ask`/provider option tables; CI now validates `council`, runs `demo`, `ask --mock`, and `doctor`.

## [1.0.0] - 2026-12-23

### Added

- `defineFlow` / `validateFlow`: declarative DAG definitions with deterministic topological ordering, duplicate/unknown dependency detection, cycle reporting, and self-dependency rejection.
- `runFlow` scheduler: concurrency-capped execution, fail-fast abort with in-flight cancellation, `failFast: false` descendant skipping, per-node retries with exponential backoff and jitter, per-node timeouts, external `AbortSignal`, task nodes (`run`), agent nodes, `output` transforms, and lifecycle events.
- `runAgentLoop`: multi-step tool-calling loop with JSON-schema argument validation, tool-error feedback to the model, bounded tool results, `maxSteps`, and strict abort/budget handling.
- Subagents: model-driven `subagent` tool and programmatic `ctx.spawn()`, bounded by `maxDepth` and `maxSpawns`; subagent usage rolls into the shared budget and run totals.
- `Budget`: shared token, USD cost (per-model pricing per million tokens), and wall-clock limits across the whole tree.
- `Journal`: append-only JSONL with monotonic sequence numbers, torn-line-tolerant reader, span streaming hook, and `resume` support that restores completed node results.
- `Tracer` / `renderSpans` / `spansFromRecords`: nested spans for runs, node attempts, model steps, tool calls, and subagents; ASCII tree rendering and journal reconstruction.
- Tools: `defineTool`, `ToolRegistry`, `validateArgs`, sandboxed `fsTools` (`read_file`, `write_file`, `list_dir`), opt-in `shellTool` with timeout and process-tree kill, opt-in `httpTool` with byte cap.
- Providers: `OpenAIProvider`, `AnthropicProvider`, `OllamaProvider`, and deterministic `MockProvider`.
- Errors with stable codes: `E_AGENTLOOM`, `E_GRAPH`, `E_BUDGET`, `E_TIMEOUT`, `E_ABORT`, `E_MAX_STEPS`, `E_PROVIDER`, `E_TOOL`, `E_SERIALIZE`, `E_AGENT`, `E_AGENT_CONFIG`.
- CLI: `agentloom run|validate|trace`, `--mock`, `--json`, `--resume`, `--input`/`--input-file`, budget, concurrency, retry, timeout, depth, and spawn flags.
- Bundled example flows: `flows/research.js`, `flows/code-review.js`; runnable examples: `examples/mock-pipeline.js`, `examples/delegation.js`.
- Hand-written TypeScript declarations (`index.d.ts`), 81 `node:test` tests, README, architecture and flow-authoring docs, CI workflow, issue/PR templates, code of conduct, and security policy.
