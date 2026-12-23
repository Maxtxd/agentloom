# Changelog

All notable changes to Agentloom are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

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
