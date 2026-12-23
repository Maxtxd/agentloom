# Writing flows

This guide covers the patterns Agentloom was built for, plus the limits worth
knowing before you point a flow at a real model.

## 1. Start with a task graph, not a prompt

Write down the pieces of work and what each one needs from the others:

- **Plan → fan out → merge** — one planner, several independent workers, one
  synthesiser (`flows/research.js`).
- **Parallel specialists → judge** — independent reviewers with different
  lenses whose reports are merged (`flows/code-review.js`).
- **Fetch → transform loop** — task nodes for deterministic steps around an
  agent node that reasons.
- **Orchestrator → workers** — one agent that calls the `subagent` tool when it
  decides a sub-question is self-contained.

Each node should be worth retrying on its own. If two steps are always retried
together or always fail together, they are probably one node.

## 2. Pick agent nodes vs task nodes

Use an **agent node** when the step needs natural-language judgment, tool use,
or subagent delegation. Use a **task node** (`run`) when the step is
deterministic: reading an API, parsing JSON, validating a schema, calling
`ctx.spawn()` a fixed number of times, or doing arithmetic on upstream results.

Task nodes are cheap, deterministic, and never need a provider. They are also
the right place for orchestration logic that should not depend on the model
choosing to call a tool.

```js
{
  id: 'collect',
  deps: ['landscape', 'risks'],
  run: async ({ results, spawn }) => {
    const brief = await spawn('writer', `Landscape:\n${results.landscape.text}\n\nRisks:\n${results.risks.text}`);
    return { brief: brief.text, tokens: brief.usage.totalTokens };
  },
}
```

## 3. Keep prompts explicit about inputs

Prompt functions receive the live context. Read `input` with defaults and read
only dependencies from `results`:

```js
prompt: ({ input, results }) =>
  `Topic: ${input.topic ?? 'unspecified'}\n` +
  `Plan:\n${results.plan.text}\n` +
  'Write the summary.'
```

An empty or non-string prompt result is a `GraphError` (`E_GRAPH`) and is not
retried.

If you need a node to return something other than `{ text, usage, steps }`, add
an `output` transform. The returned value must be JSON-serialisable; a circular
or undefined value fails the node with `E_SERIALIZE`.

## 4. Tools belong to agents, not to prompts

Declare the tools you want the model to have:

```js
researcher: {
  provider: 'openai',
  model: 'gpt-4.1-mini',
  tools: ['read_file', 'subagent'],
  maxSteps: 5,
}
```

- `tools: undefined` → every base tool plus `subagent`.
- `tools: []` → no tools at all; a pure single-step or leaf agent.
- `tools: ['read_file']` → only `read_file`; no delegation.
- `canSpawn: false` → never delegate, even if `tools` is omitted.

Keep `maxSteps` tight. Each tool call consumes a step, and an agent that keeps
calling tools until `maxSteps` throws `MaxStepsError` (which fails the node and
is not retried). If you would rather take the last text the model produced
after the step limit, pass `onMaxSteps: 'return'` to `runFlow`.

## 5. Delegate with intent

Subagents are useful when:

- a sub-question is narrow and independent of the main conversation,
- the main context is getting noisy and a fresh transcript would help,
- different agents need different system prompts, models, or tools.

Subagents are **not** a way to get more budget. Depth and spawn caps are there
to bound cost and recursion; every subagent's tokens hit the same shared
`Budget`.

When prompting a model that has the `subagent` tool, say what is worth
delegating and remind it that the subagent cannot see the conversation. The
`subagent` tool description already says this, but a line in the system prompt
helps.

## 6. Budget before you scale

Set limits before the first real run:

```js
const budget = new Budget({
  maxTokens: 150_000,
  maxCostUSD: 0.75,
  maxWallMs: 4 * 60_000,
  pricing: { 'gpt-4.1-mini': { input: 0.40, output: 1.60 } },
});
```

- `maxTokens` counts input + output across every model call in the tree.
- `maxCostUSD` needs a pricing entry for each model name; unknown models cost 0
  (so token limits are the guarantee, cost limits are a convenience).
- `maxWallMs` is checked at node start and after each model response. It does
  not interrupt a hung provider call — use `timeoutMs` for that.

Budget failures (`E_BUDGET`) are never retried.

## 7. Retries and timeouts

Defaults: `defaultRetries: 0` in the library, `--retries 2` in the CLI; backoff
`{ baseMs: 200, maxMs: 5000, jitter: 0.2 }`.

Set `timeoutMs` per node or `defaultTimeoutMs` for the run. Code inside task
nodes and tools should accept `ctx.signal` and stop when it aborts. Provider
calls already pass the signal through to `fetch`.

Good retry candidates: provider 429/5xx, network errors, timeouts. Agent moves
(loop iterations) should fail fast with a clear config error instead of retrying
— which is why `E_AGENT`, `E_AGENT_CONFIG`, `E_MAX_STEPS`, and `E_TOOL` are
non-retryable.

## 8. Failure policy

Default `failFast: true` is right for pipelines where every later step depends
on everything earlier. Use `failFast: false` for a batch or review flow where
one failing branch should not cancel independent branches. Descendants of the
failed node are skipped, not run with missing results.

Inspect `result.errors` for `{ nodeId, error }` and `result.nodeStatus` for the
per-node outcome. A run with any failed node resolves with `status: 'failed'`.

## 9. Choose what to journal

`journalPath` gives you crash recovery plus `agentloom trace`. Every node's
stored result is written on `node_end`, so do not put secrets in flow inputs or
results that end up in a shared journal. With `resume: true`, prior `node_end`
records restore results and skip finished nodes; failed and skipped nodes run
again. Changing a flow and resuming an old journal is not supported — start a
new journal.

Without a `journalPath`, the run still keeps an in-memory journal (accessible
via events) and returns the full trace in `result.trace`.

## 10. Testing a flow for free

Run with `MockProvider` first. It echoes the last user message per agent by
default, or you can script specific calls:

```js
const provider = new MockProvider({
  handler(request) {
    const last = request.messages.at(-1);
    if (request.agentName === 'researcher' && last.role === 'user') {
      return { toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'package.json' } }] };
    }
    return 'text response';
  },
});
```

This exercises the scheduler, tool validation, journal, and trace without a key
or a network. `examples/mock-pipeline.js` and `examples/delegation.js` are
complete examples; `test/` shows every failure mode.

## Limits worth knowing

- A flow must have at least one node.
- Node IDs are strings; duplicate IDs, unknown deps, self-deps, and cycles fail
  validation.
- `ctx.results` contains only completed nodes. Depend only on declared `deps`.
- Tool arguments are validated against a deliberately small JSON-schema subset;
  unsupported keywords are ignored.
- Tool result text is truncated to `maxToolResultBytes` (default 64 KiB) with an
  explicit marker before going back to the model.
- `shellTool` and `httpTool` are opt-in in the CLI (`--allow-shell`,
  `--allow-http`). `fsTools` allows only paths inside the configured root.
