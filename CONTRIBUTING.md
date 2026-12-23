# Contributing to Agentloom

Thanks for considering a contribution.

## Ground rules

- **Zero runtime dependencies.** The library, CLI, and tests must run with nothing but Node 20.11+. A feature that needs a package belongs in a separate package or an example.
- **Tests before merge.** Run `node --test` (no install needed). New behaviour needs a test that fails without your change.
- **ESM only.** `import` / `export`, `.js` extensions on relative imports.
- **Match the neighbours.** Read the module you are editing and the one next to it; follow its naming, error codes, and comment style.

## Development setup

```bash
git clone https://github.com/Maxtxd/agentloom.git
cd agentloom
node --version   # must be >= 20.11
node --test
node examples/mock-pipeline.js
```

There is nothing to install.

## Project layout

```text
src/
  index.js            public exports
  flows.js            defineFlow
  agent/agent.js      runAgentLoop (model + tools)
  agent/swarm.js      agent registry, provider resolution, subagent bounds
  core/graph.js       validateFlow (DAG validation + topological order)
  core/scheduler.js   runFlow (concurrency, retries, timeouts, resume)
  core/budget.js      shared token/cost/time budget
  core/journal.js     append-only JSONL journal
  core/trace.js       spans, tree rendering, journal reconstruction
  core/retry.js       backoff + abortable sleep
  core/errors.js      error classes and codes
  providers/          provider contract, OpenAI/Ollama, Anthropic, mock
  tools/              defineTool, ToolRegistry, schema validation, built-ins
  cli/                argument parsing, commands, entry point
flows/                example flows runnable with the CLI
examples/             standalone runnable demos
test/                 node:test suites
```

## Submitting a change

1. Open an issue for anything larger than a bug fix so the design can be discussed.
2. Keep pull requests focused: one concern per PR, minimal diff, no unrelated reformatting.
3. Add or update tests in `test/`.
4. Update `README.md` / `docs/` / `CHANGELOG.md` (under `Unreleased`) when public behaviour changes.
5. Make sure `node --test` passes and the examples still run.

## Adding a provider

Implement `chat(request)` returning `{ text, toolCalls, usage, stopReason }` (or feed a raw shape through `normalizeResponse`). Throw `ProviderError` with `status` for HTTP failures; rethrow `AbortError`/timeout errors untouched so cancellation stays classified correctly. Add tests with an injected `fetchImpl` — never call the network in tests.

## Adding a tool

Use `defineTool({ name, description, parameters, execute })`. Validate and bound everything that crosses the boundary (paths, sizes, timeouts). Add a test for the happy path and for malformed or hostile input. Shell/HTTP tools stay opt-in.

## Reporting bugs

Use the issue template. Include Node version, OS, a minimal flow or code snippet, and the exact command that failed.
