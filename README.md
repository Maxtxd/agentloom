# Agentloom

**Deterministic orchestration for swarms of LLM subagents — zero dependencies, resumable, bounded.**

[![tests](https://img.shields.io/badge/tests-node%3Atest-brightgreen)](./test)
[![node](https://img.shields.io/badge/node-%3E%3D20.11-339933?logo=node.js&logoColor=white)](./package.json)
[![dependencies](https://img.shields.io/badge/runtime%20dependencies-0-blue)](./package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Agentloom runs multi-agent workflows as a dependency-ordered DAG. Every node is an agent (or plain async function) that can call tools, delegate to bounded subagents, and spend against a shared budget. Runs are capped by concurrency, retries, timeouts, token/cost limits, and subagent depth — and every step is written to an append-only journal so an interrupted run resumes from the nodes that already finished.

No framework install. No runtime dependencies. Pure Node ESM, Node 20.11+.

```bash
# no API keys, no network, no npm install - runs a full multi-agent council and writes an HTML trace
node src/cli/bin.js demo

# one prompt, one agent (real provider auto-detected from env; falls back to mock when no key is set)
node src/cli/bin.js ask "Explain DAG scheduling in two sentences"

# a built-in flow by name, with a live HTML report
OPENAI_API_KEY=sk-... node src/cli/bin.js run research --input topic="agent memory" --report report.html
```

---

## Why Agentloom

Most multi-agent demos are a `while` loop around a chat completion. They work until the model asks for a tool that fails, a provider rate-limits, a run gets interrupted at node 7 of 10, or a recursive "subagent" call burns the whole budget while nobody is watching.

Agentloom treats orchestration as an engineering problem:

| Concern | What Agentloom does |
|---|---|
| **Topology** | Declarative DAG with deterministic topological ordering; cycles, unknown deps, and duplicate IDs fail before any model call |
| **Parallelism** | Dependency-ordered scheduler with a hard concurrency cap |
| **Subagents** | First-class `subagent` tool plus programmatic `ctx.spawn()`; bounded by nesting depth and a per-node spawn cap |
| **Budgets** | One `Budget` shared across every agent and nested subagent: tokens, USD, wall-clock |
| **Failures** | Per-node retries with exponential backoff + jitter; per-node timeouts; fail-fast or skip-only-descendants modes |
| **Durability** | Append-only JSONL journal; crash-tolerant reader; `--resume` restores completed nodes and skips finished work |
| **Observability** | Nested spans (`run → node → llm step → tool → subagent step`) as an ASCII tree, JSON, or a self-contained offline HTML report |
| **Tools** | JSON-schema argument validation, sandboxed filesystem tools, opt-in shell and HTTP tools |
| **Providers** | OpenAI-compatible, Anthropic, and local Ollama; auto-detected from env; a deterministic `MockProvider` fallback for zero-setup dry runs and tests |

---

## Quickstart

Requires Node **20.11+** (uses `AbortSignal.any`). Nothing to install.

### 1. One command, no API keys

```bash
node src/cli/bin.js demo
```

That runs the built-in `council` flow (three parallel advisors + a chair), in mock mode, prints the span tree, and writes `.agentloom/demo.html` — a self-contained trace report you can open offline. Mock mode exercises the full scheduler, journal, budgets, and spans without network access.

```bash
node src/cli/bin.js ask "Explain DAG scheduling in two sentences"
node src/cli/bin.js run research --mock --input topic="local-first orchestration"
node src/cli/bin.js flows
node src/cli/bin.js doctor
```

Without a key the CLI prints a notice and falls back to the local mock provider, so every command works on a fresh checkout. With no arguments the built-in flows still run end to end.

### 2. Run against a real model — auto-detected

Set exactly one of these; the CLI picks the first provider it finds and points every agent (built-in flows included) at it:

```bash
# OpenAI (or any OpenAI-compatible endpoint via OPENAI_BASE_URL)
export OPENAI_API_KEY=sk-...
node src/cli/bin.js run research --input topic="agent memory" --input audience="engineers"

# Anthropic
export ANTHROPIC_API_KEY=sk-ant-...
node src/cli/bin.js run code-review --input path=src/index.js

# Local Ollama, no cloud key
export OLLAMA_HOST=http://localhost:11434   # or just let --provider ollama default it
node src/cli/bin.js run research --provider ollama --input topic="local models"
```

Force a provider with `--provider openai|anthropic|ollama|mock`, or the model with `--model`. `--provider` fails fast if its key is missing rather than silently mocking.

### 3. Built-in flows

| Name | What it does |
|---|---|
| `research` | Planner → two parallel researchers → writer brief |
| `code-review` | Parallel security + maintainability reviewers → lead merge |
| `council` | Three parallel advisors (optimist, skeptic, pragmatist) → chair verdict |

```bash
node src/cli/bin.js run council -i question="Should we rewrite the parser in Rust?"
node src/cli/bin.js run council -i question="..." -i context="small team, 6 months" --mock
```

### 4. Reports and traces

```bash
node src/cli/bin.js run research --input topic="agent memory" --report out/research.html
node src/cli/bin.js trace .agentloom/research.jsonl            # ASCII tree
node src/cli/bin.js trace .agentloom/research.jsonl --html     # -> .agentloom/research.html
node src/cli/bin.js trace .agentloom/research.jsonl --json     # raw spans
```

The HTML report is a single self-contained file (inline CSS, no scripts, no external assets, all span text HTML-escaped): status cards, token/duration totals, nested tree with timeline bars, attributes, and error details.

### 5. Scaffold your own flow

```bash
node src/cli/bin.js init            # writes flows/starter.js
node src/cli/bin.js init ./my-proj  # or a subdirectory
node src/cli/bin.js validate flows/starter.js
node src/cli/bin.js run flows/starter.js --mock --input topic="agent memory"
```

### 6. Watch it run: the Agent Office dashboard

```bash
node src/cli/bin.js dashboard                 # serves http://127.0.0.1:4317/ for ./.agentloom and opens it
node src/cli/bin.js dashboard --dir .agentloom --port 4317 --no-open
node src/cli/bin.js dashboard --run research.jsonl
```

![Agentloom Agent Office dashboard showing seven agents at work](./docs/dashboard.png)

The dashboard is a zero-dependency live pixel-art office built straight from your journals:

- **Every worker is a desk.** Agents are placed in the order they appear in the run; the same agent id always gets the same sprite (hair, skin, shirt, accent, glasses). Status drives the monitor screen: scrolling code while working, a green tick on success, a red alert on failure, dim bars when idle.
- **Click any desk or crew row** to open the inspector: token/time stats, the current assignment, live work snapshots, tool calls, and the final output.
- **Live updates over SSE.** The server tails the run's `.jsonl` journal and pushes new spans/messages as they land — no refresh, no polling from the browser. Snapshots make the agent sparkle.
- **Runs with more than six workers** split across floor tabs in the stage header; the crew list and run overview cover everyone.
- **Ambient office**: skyline windows with twinkling stars and a shooting star, neon `AGENTLOOM` sign, string lights, wall clock, whiteboard, shelf, blinking server rack, plants, lounge, a cat on empty desks, and a roaming robot vacuum. Everything is hand-coded pixel art on a 640x340 buffer with nearest-neighbour scaling — no images, no build step, no external fonts.
- **Endpoints**: `GET /api/health`, `GET /api/state?run=<file>`, `GET /api/events?run=<file>` (SSE), plus static assets from `src/dashboard/public/`. The server binds `127.0.0.1` by default and only reads journal files inside the chosen `--dir`.

Dashboard options:

| Option | Default | Meaning |
|---|---|---|
| `--dir <dir>` | `.agentloom` | Directory containing `*.jsonl` journal files |
| `--port <n>` | `4317` | HTTP port (`0` picks a free port) |
| `--host <host>` | `127.0.0.1` | Bind address |
| `--run <file>` | first/latest | Journal file to open first |
| `--no-open` | `false` | Do not open the browser automatically |
| `--json` | `false` | Print `{ url, host, port, dir, runs }` as JSON on startup |

### 7. Use it as a library

```js
import { defineFlow, runFlow, OpenAIProvider, fsTools } from 'agentloom';

const flow = defineFlow({
  name: 'research',
  agents: {
    planner: {
      provider: 'openai',
      model: 'deepseek-v4.1-flash-1214',
      system: 'Return a short list of research questions. No preamble.',
      tools: [],
      maxSteps: 1,
    },
    researcher: {
      provider: 'openai',
      model: 'deepseek-v4.1-flash-1214',
      system: 'Answer the questions. Delegate narrow sub-questions with the subagent tool.',
      tools: ['read_file', 'subagent'],
      maxSteps: 4,
    },
    writer: {
      provider: 'openai',
      model: 'deepseek-v4.1-flash-1214',
      system: 'Synthesize the notes into a brief.',
      tools: [],
      maxSteps: 1,
    },
  },
  nodes: [
    { id: 'plan', agent: 'planner', prompt: ({ input }) => `Topic: ${input.topic}` },
    {
      id: 'landscape',
      agent: 'researcher',
      deps: ['plan'],
      prompt: ({ results }) => `Questions:\n${results.plan.text}\nAngle: state of the art.`,
    },
    {
      id: 'risks',
      agent: 'researcher',
      deps: ['plan'],
      prompt: ({ results }) => `Questions:\n${results.plan.text}\nAngle: risks and failure modes.`,
    },
    {
      id: 'brief',
      agent: 'writer',
      deps: ['landscape', 'risks'],
      prompt: ({ results }) =>
        `Landscape:\n${results.landscape.text}\n\nRisks:\n${results.risks.text}`,
    },
  ],
});

const result = await runFlow(flow, {
  input: { topic: 'agent memory' },
  providers: { openai: new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY }) },
  tools: fsTools({ root: process.cwd() }),
  concurrency: 2,
  journalPath: '.agentloom/research.jsonl',
  maxDepth: 2,
  maxSpawns: 8,
});

if (result.status !== 'ok') {
  for (const { nodeId, error } of result.errors) {
    console.error(`[${nodeId}] ${error.name}: ${error.message}`);
  }
  process.exitCode = 1;
} else {
  console.log(result.results.brief.text);
}
```

---

## Flow anatomy

A flow is a plain object passed to `defineFlow()`:

```js
defineFlow({
  name: 'code-review',          // used for the default journal filename
  description: '...',           // optional
  version: 1,                   // optional
  agents: { /* AgentDef */ },   // walkthrough of the agent registry
  nodes: [ /* FlowNode */ ],    // at least one node
});
```

### Agents

| Field | Meaning |
|---|---|
| `provider` | Key into the `providers` map passed to `runFlow` (e.g. `'openai'`, `'anthropic'`, `'ollama'`). Omit to use the fallback `provider`. |
| `model` | Passed through to the provider request. |
| `system` | System prompt. |
| `tools` | Tool names for this agent. `undefined` = all base tools plus `subagent`; `[]` = no tools (pure leaf); a list gets exactly what it names. |
| `maxSteps` | Max model calls per agent run (default 8). Tool calls consume a step. |
| `temperature` | Passed through to the provider. |
| `canSpawn` | Default `true`. Set `false` to remove the `subagent` tool even when it would otherwise be available. |

If an agent has `tools: undefined`, it receives every base tool **and** the `subagent` tool (while within depth limits). If it has an explicit list, it receives only those tools — `subagent` included only when listed. `canSpawn: false` always disables delegation.

### Nodes

| Field | Meaning |
|---|---|
| `id` | Unique string. |
| `deps` | Array of upstream node IDs (default `[]`). |
| `agent` | Agent name. Agent nodes run the full tool-calling loop. |
| `prompt` | String, or `({ input, results, attempt, ...ctx }) => string`. For agent nodes. |
| `run` | Async function `(ctx) => result`. Task nodes do arbitrary work and can call `ctx.spawn()` and `ctx.runTool()`. |
| `output` | Optional transform `(raw, ctx) => finalResult`. Must be JSON-serialisable; anything else fails the node. |
| `retries` | Per-node override of `defaultRetries`. |
| `retry` | Per-node override of `{ baseMs, maxMs, jitter, rng }`. |
| `timeoutMs` | Per-node timeout; overrides `defaultTimeoutMs`. |

The default agent-node result is `{ text, usage, steps }`. Task nodes store whatever JSON-serialisable value `run` returns.

The node context (`ctx`) exposes:

```js
{
  id, node, input, results,     // results is the live object of completed upstream results
  attempt, budget, tracer, signal, span,
  spawn(agentName, prompt, opts),   // programmatic subagent delegation
  runTool(toolName, args),          // execute a base tool from a task node
  log(message),                     // emits a 'log' event
}
```

`ctx.results` is the live results object. Only depend on keys named in `deps`; reading an unrelated node's key works only if it happened to finish first.

---

## Subagents

There are two ways to delegate:

1. **Model-driven.** Any agent that has the `subagent` tool can call it:
   ```json
   { "agent": "specialist", "prompt": "Compute 6 * 7 and justify the answer." }
   ```
   The subagent starts with a fresh message history, its own system prompt and tool set, and returns `{ text, usage, steps }`. Its spans nest under the `tool:subagent` span. Its token usage counts toward the shared `Budget` and the run totals.

2. **Programmatic.** A task node's `run` (or a prompt function) can call `ctx.spawn('specialist', '...')` directly.

Bounds are enforced on both paths:

- **`maxDepth`** (default `3`): root node agents are depth `0`; each delegation adds `1`. At `depth >= maxDepth` the `subagent` tool is not offered, and the programmatic `spawn()` throws a `ToolError`.
- **`maxSpawns`** (default `16`): total delegations allowed for one node tree. Exceeding it returns a `ToolError` to the model (so it can recover) or fails the node when called programmatically.

`examples/delegation.js` is a runnable demonstration:

```text
delegation-demo [ok] 3ms
  answer [ok] 2ms
    lead:step-1 [ok] 1ms
      tool:subagent [ok] 1ms
        specialist:step-1 [ok] 0ms
    lead:step-2 [ok] 0ms
```

---

## Budgets

One `Budget` is shared by every node, model call, and nested subagent. Limits are checked **before** each model step and **after** each response; exceeding any limit throws `BudgetExceededError` (`code: 'E_BUDGET'`), which is never retried.

```js
import { Budget, runFlow } from 'agentloom';

const budget = new Budget({
  maxTokens: 200_000,
  maxCostUSD: 1.50,
  maxWallMs: 5 * 60_000,
  pricing: {
    'gpt-4.1-mini': { input: 0.40, output: 1.60 }, // USD per million tokens
    'claude-sonnet-4-5': { input: 3.0, output: 15.0 },
  },
});
```

From the CLI: `--max-tokens`, `--max-cost`, `--max-wall-ms`. The CLI creates a `Budget` with the given caps (cost tracking needs a pricing table, which is only available via the programmatic API). The run result includes `usage: { inputTokens, outputTokens, totalTokens, costUSD, elapsedMs, limits }`.

---

## Retries, timeouts, and failure policy

- **Retries** use exponential backoff with jitter: `backoffDelay(attempt, { baseMs: 200, maxMs: 5000, jitter: 0.2 })`. Set default with `defaultRetries` / `--retries`; override per node.
- Retrying stops immediately for deterministic failures: `GraphError`, `BudgetExceededError`, `MaxStepsError`, `ToolError`, agent configuration errors, abort, and non-JSON results. Provider/network/timeout errors are retried.
- **Timeouts**: `timeoutMs` per node or `defaultTimeoutMs` / `--timeout-ms`. A timed-out attempt is aborted with a `TimeoutError` and can succeed on retry. Node code that respects `ctx.signal` stops promptly.
- **`failFast: true` (default)** — the first node failure aborts the run, cancels in-flight nodes via the shared signal, and marks everything not finished as `skipped`.
- **`failFast: false`** (`--fail-fast=false`) — the failed node's transitive descendants are skipped (`node_skipped`), while independent branches keep running. The final status is still `failed` if anything failed.

Node statuses: `ok`, `failed`, `skipped`. `runFlow` never rejects for node failures; it resolves with `status: 'ok' | 'failed' | 'aborted'` and an `errors` array of `{ nodeId, error: { name, message, code, status? } }`. It rejects only for invalid configuration (e.g. `concurrency: 0`, `resume: true` without a journal path).

---

## Journal and resume

Every run can stream to an append-only JSONL journal:

- `span_start` / `span_end` — every span as it opens and closes
- `node_start`, `node_end` (with the stored result), `node_error`, `node_retry`, `node_skipped`
- `run_start`, `run_resume`, `run_end` (status, counts, usage)

Each record gets a monotonic `seq` and a `ts`. `Journal.read()` skips malformed lines, so a crash mid-write loses at most the final record.

**Resume** reopens the same journal with `resume: true` (`--resume`). Every node with a successful `node_end` in the journal is restored into `results` and marked `ok`; only unfinished nodes run. In the CLI:

```bash
agentloom run flows/research.js --journal .agentloom/research.jsonl
# ... interrupted or a node fails ...
agentloom run flows/research.js --journal .agentloom/research.jsonl --resume
```

Resume trusts the journal as written. If the flow definition changed since the journal was written, start a fresh journal.

---

## Traces

Each run produces a nested span tree: `run → node (per attempt) → <agent>:step-N → tool:<name> → <subagent>:step-1 …`

```js
import { renderSpans } from 'agentloom';

console.log(renderSpans(result.trace));
```

```text
mock-demo [ok] 5ms
  research [ok] 3ms
    researcher:step-1 [ok] 0ms
      tool:read_file [ok] 2ms
    researcher:step-2 [ok] 0ms
  critique [ok] 0ms
    critic:step-1 [ok] 0ms
  final [ok] 1ms
    writer:step-1 [ok] 0ms
```

- `result.trace` — `Tracer#toJSON()` span array for the run
- `renderHtmlReport(spans, meta)` — exported self-contained HTML report; the CLI writes it with `--report <file>` or `trace <journal> --html [file]`
- `agentloom trace <journal.jsonl>` — rebuilds the same tree from a journal (`--json` for raw spans, `--html` for the report)
- Spans carry `status`, `durationMs`, `attrs` (agent, model, tokens, tool calls, attempt), and `error: { name, message, code }`

---

## Tools

Define a tool with a JSON-schema subset (`type`, `enum`, `required`, `properties`, `additionalProperties`, `items`, `minLength`/`maxLength`, `minimum`/`maximum`, `minItems`/`maxItems`). Arguments are validated **before** `execute` runs; validation failures become `ToolError`s.

```js
import { defineTool, ToolRegistry } from 'agentloom';

const weather = defineTool({
  name: 'weather',
  description: 'Look up the current temperature for a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', minLength: 1 } },
    required: ['city'],
    additionalProperties: false,
  },
  async execute({ city }, ctx) {
    const response = await fetch(`https://example.test/weather?q=${encodeURIComponent(city)}`, {
      signal: ctx.signal,
    });
    return await response.json();
  },
});
```

Inside an agent loop, **tool errors never end the run by themselves**. Unknown tools, invalid arguments, and thrown errors are fed back to the model as `Error: <message>` tool results so it can correct course. `AbortError` and `BudgetExceededError` stop the loop immediately.

### Built-in tools

| Tool | Notes |
|---|---|
| `fsTools({ root, readLimit, listLimit })` | Returns `[read_file, write_file, list_dir]`. All paths are resolved inside `root`; traversal outside it throws. Reads are capped at `readLimit` chars. |
| `shellTool({ root, timeoutMs, maxOutputBytes })` | Runs a command through the platform shell with a timeout, output cap, and process-tree kill. Opt-in only (`--allow-shell` in the CLI). |
| `httpTool({ timeoutMs, maxBytes, fetchImpl })` | `GET` only, `http(s)` only, response capped at `maxBytes`. Opt-in only (`--allow-http` in the CLI). |

The CLI attaches `fsTools` rooted at the current directory. Shell and HTTP tools are **off by default** and only enabled with explicit flags. Task-node prompts and tool results are untrusted text as far as the model is concerned — sandboxing is the host's responsibility.

---

## Providers

| Provider | Class | Environment used by the CLI |
|---|---|---|
| OpenAI (and any OpenAI-compatible endpoint) | `OpenAIProvider({ apiKey, baseUrl, model })` | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` |
| Anthropic | `AnthropicProvider({ apiKey, baseUrl, model, maxTokens, version })` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL` |
| Ollama (local, OpenAI-compatible) | `OllamaProvider({ host, model })` | `OLLAMA_HOST` (default `http://localhost:11434`), `OLLAMA_MODEL` |
| Mock (tests, dry runs) | `MockProvider({ responses, handler, echo })` | `--mock` on the CLI |

Provider resolution in `runFlow`: if an agent names `provider: 'openai'` and the `providers` map has no `openai` entry, the `provider` fallback is used if supplied; otherwise the node fails with `E_AGENT_CONFIG` naming the missing environment variable. An agent with no `provider` uses the fallback directly.

The provider contract is deliberately small:

```ts
interface Provider {
  chat(request: {
    model?: string;
    system?: string;
    messages: ChatMessage[];
    tools?: { name: string; description: string; parameters: object }[];
    temperature?: number;
    signal?: AbortSignal;
    agentName?: string;
  }): Promise<{
    text: string;
    toolCalls: { id: string; name: string; args: object }[];
    usage: { inputTokens: number; outputTokens: number; totalTokens?: number };
    stopReason: string;
  }>;
}
```

Implement that one method to plug in any other model API. `normalizeResponse()` fills defaults so hand-written providers and test doubles can omit fields.

`MockProvider` options:
- `responses`: array of strings, `{ text, toolCalls, usage }`, or `{ throw: error }` consumed one per call
- `handler(request, index)`: function returning any of the above; has priority over `responses`
- `echo: false`: throw instead of echoing when the script runs out

---

## CLI

```text
agentloom demo [--quiet] [--json]                 built-in council flow, mock provider, HTML report
agentloom ask "<prompt>" [options]                one prompt to one agent
agentloom run <flow.js|name> [options]            run a flow file or built-in (research, code-review, council)
agentloom flows                                   list built-in flows with orders and examples
agentloom init [dir] [--force]                    scaffold flows/starter.js
agentloom validate <flow.js|name>                 validate graph and print topological order
agentloom trace <journal.jsonl> [--html [file]] [--json]
agentloom dashboard [--dir <dir>] [--port 4317] [--host 127.0.0.1] [--run <file>] [--no-open] [--json]
agentloom doctor                                  check Node, env, provider detection, built-ins
agentloom --help | --version
```

Flow files are ES modules whose default export is `defineFlow(...)`. Anywhere a `<flow.js|name>` is accepted you can pass a path or a built-in name.

### Provider selection

The CLI auto-detects from the environment, in this order:

1. `OPENAI_API_KEY` → openai (`OPENAI_BASE_URL`, `OPENAI_MODEL`, default model `deepseek-v4.1-flash-1214`)
2. `ANTHROPIC_API_KEY` → anthropic (`ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`)
3. `OLLAMA_HOST` → ollama (`OLLAMA_MODEL`, default host `http://localhost:11434`)
4. nothing set → local mock provider, with a notice on stderr

Agents that name a provider the CLI could not build (for example `provider: 'openai'` when only `ANTHROPIC_API_KEY` is set, or any flow under `--mock`) are pointed at the default provider with its default model, so built-in flows run unchanged on any configured backend. Force one with `--provider openai|anthropic|ollama|mock`; overriding `--provider` with no key is a usage error (exit 2), not a silent mock.

### `run` options

| Option | Default | Meaning |
|---|---|---|
| `--input key=value`, `-i` | — | Flow input (repeatable) |
| `--input-file <file>` | — | JSON file merged into input |
| `--provider <name>` | auto | Force openai, anthropic, ollama, or mock |
| `--model <name>` | provider default | Override the model for every agent |
| `--concurrency <n>` | `4` | Max nodes running at once |
| `--retries <n>` | `2` | Default retries per node (CLI default) |
| `--timeout-ms <ms>` | none | Default per-node timeout |
| `--max-tokens <n>` | none | Run token budget |
| `--max-cost <usd>` | none | Run cost budget (needs programmatic pricing) |
| `--max-wall-ms <ms>` | none | Run wall-clock budget |
| `--max-depth <n>` | `3` | Max subagent nesting depth |
| `--max-spawns <n>` | `16` | Max subagent delegations per node tree |
| `--fail-fast=false` | `true` | Skip only failed node's descendants |
| `--journal <file>` | `.agentloom/<flow>.jsonl` | Journal path |
| `--resume` | `false` | Reuse completed nodes from the journal |
| `--mock` | `false` | Route all agents to a local echo provider |
| `--allow-shell` | `false` | Attach the shell tool |
| `--allow-http` | `false` | Attach the HTTP tool |
| `--report <file>` | none | Write an HTML trace report |
| `--json` | `false` | Print the full result object; suppress progress |
| `--quiet`, `-q` | `false` | Suppress progress lines |

On a successful run the CLI prints a summary (`status`, node count, duration, provider, token totals, journal path, optional report path) followed by the text of every sink node (nodes no other node depends on).

### `ask` options

```text
agentloom ask "Summarise README.md" --tools read_file --system "Be brief."
```

| Option | Default | Meaning |
|---|---|---|
| `--system <text>` | concise assistant | System prompt |
| `--tools <list>` | none | Comma-separated: `read_file,write_file,list_dir,shell,http_get` |
| `--allow-shell` / `--allow-http` | `false` | Shorthand for the opt-in tools |
| `--max-steps <n>` | `4` | Max model calls |
| `--timeout-ms <ms>` | none | Abort the whole ask |
| `--max-tokens <n>` / `--max-cost <usd>` / `--max-wall-ms <ms>` | none | Budget caps |
| `--mock` / `--provider` / `--model` | auto | Provider selection as above |
| `--report <file>` | none | HTML trace report |
| `--json` | `false` | Print `{ text, usage, steps, provider, model }` |
| `--quiet`, `-q` | `false` | Suppress the stats line |

`ask` prints the answer on stdout and its stats on stderr, so `agentloom ask ... > answer.txt` stays clean.

Exit codes: `0` success, `1` run failed or aborted, `2` usage/CLI error. Progress lines are ASCII: `[start]`, `[ok]`, `[retry]`, `[fail]`, `[skip]`, `[resume]`.

---

## How it works

```mermaid
flowchart TD
  A[defineFlow] --> B[validateFlow<br/>topological order]
  B --> C[runFlow scheduler]
  C --> D{ready nodes<br/>under concurrency cap}
  D --> E[agent node]
  D --> F[task node]
  E --> G[runAgentLoop]
  G --> H[provider.chat]
  H -->|tool calls| I[ToolRegistry.execute]
  I -->|subagent| J[runAgentLoop<br/>depth + 1]
  J --> G
  I -->|result| G
  G -->|final text| C
  F -->|spawn| J
  F -->|result| C
  C --> K[Budget check/addUsage]
  C --> L[Tracer spans]
  L --> M[Journal JSONL]
  M --> N[resume]
  C --> O[results + errors + usage + trace]
```

Design invariants:

- **Dependencies are data.** The graph is validated once and never mutated; ordering is deterministic (declaration order breaks ties).
- **The budget is shared.** Subagents do not get their own allowance; spending is global.
- **Untrusted sizes are bounded.** Tool results are truncated at `maxToolResultBytes` (64 KiB default), HTTP bodies at `maxBytes`, shell output at `maxOutputBytes`, and file reads at `readLimit`.
- **Results must serialise.** Node outputs are JSON round-tripped before storage; circular or undefined results fail the node with `E_SERIALIZE` rather than poisoning the journal.
- **Errors are values at the boundary.** Provider/tool failures become node errors or tool-result text; only invalid configuration rejects `runFlow`.
- **Abort is cooperative.** Every provider call, tool, shell process, sleep, and retry receives the node's `AbortSignal`, which combines the run signal and the per-node timeout.

More detail in [docs/architecture.md](docs/architecture.md) and [docs/writing-flows.md](docs/writing-flows.md).

---

## Testing

```bash
node --test
```

94 tests across 10 files, zero test dependencies (`node:test` + `node:assert/strict`), covering:

- deterministic topological ordering and graph validation errors
- concurrency caps, fail-fast cancellation, `failFast: false` descendant skipping
- retries with backoff, non-retryable error classes, timeouts, external abort
- journal round-trip, torn trailing line, resume from completed nodes
- budget accumulation, token/cost/wall-clock caps
- agent tool loop, tool-error feedback, `maxSteps`, argument validation
- subagent depth limits, spawn caps, `canSpawn: false`, programmatic `spawn()`
- OpenAI and Anthropic request/response conversion against fake `fetch`
- filesystem path-escape protection, shell timeout and process-tree kill
- CLI `run --mock`, `--json`, `validate`, `trace`, `--resume`, exit codes
- CLI UX: `demo`, `ask`, `flows`, `init`, `doctor`, built-in flow names, provider fallback, HTML report generation and escaping

CI runs the suite on Node 20 and 22 with no install step ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

---

## Examples

| File | Shows |
|---|---|
| `examples/mock-pipeline.js` | Three agents, one real `read_file` tool call, journal, rendered trace |
| `examples/delegation.js` | Lead agent delegating arithmetic to a specialist subagent |
| `flows/research.js` | Planner → two parallel researchers → writer |
| `flows/code-review.js` | Parallel security and maintainability reviewers → lead merge |
| `flows/council.js` | Three parallel advisors (optimist, skeptic, pragmatist) → chair verdict |

---

## Roadmap

- Additional built-in tools (git diff, glob/grep) with the same sandboxing rules
- Human-in-the-loop node pauses (`ctx.requestApproval`) with journaled decisions
- OpenTelemetry span export alongside the JSONL journal
- Cost pricing presets fetched from a local config file
- Streaming token events from providers

---

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Keep the zero-dependency constraint: if it needs an `npm install`, it belongs in a separate package or an example. Run `node --test` before opening a PR.

## Security

See [SECURITY.md](SECURITY.md). In short: treat flow files and prompts as code you chose to run; shell and HTTP tools are opt-in; filesystem tools only allow paths inside the configured root.

## License

MIT. See [LICENSE](LICENSE).
