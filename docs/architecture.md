# Architecture

Agentloom is small on purpose. Every module has one job, and the data flow is a
straight line: a flow definition becomes a validated graph, the scheduler runs
ready nodes under a concurrency cap, each node runs an agent or a task, every
step is traced and journaled, and the run ends with a serialisable result.

```text
src/
  index.js              public surface (re-exports only)
  flows.js              defineFlow: normalise + validate
  agent/
    agent.js            runAgentLoop: model <-> tools loop
    swarm.js            agent registry, provider resolution, tool selection, subagent bounds
  core/
    graph.js            validateFlow: node map, deterministic topo order, dependents
    scheduler.js        runFlow: the DAG engine
    budget.js           Budget: tokens, USD, wall clock
    journal.js          Journal: append-only JSONL + resume
    trace.js            Tracer, renderSpans, spansFromRecords
    retry.js            backoffDelay, abortable sleep
    errors.js           error classes + stable codes
  providers/
    provider.js         canonical request/response contract + normalisation
    mock.js             deterministic provider
    openai.js           OpenAIProvider + OllamaProvider
    anthropic.js        AnthropicProvider
  tools/
    validate.js         JSON-schema subset validator
    tool.js             defineTool + ToolRegistry
    builtin.js          fsTools, shellTool, httpTool
  cli/
    main.js             parseArgv, run/validate/trace commands
    bin.js              executable entry point
```

## Data model

**Flow** — `{ name, description, version, agents, nodes }`. `defineFlow` fills
defaults (`name: 'flow'`, `version: 1`, `deps: []`) and runs `validateFlow`
immediately so a malformed flow fails at definition time.

**Agent definition** — `{ provider?, model?, system?, tools?, maxSteps?,
temperature?, canSpawn? }`.

**Node** — `{ id, deps, agent?, prompt?, run?, output?, retries?, retry?,
timeoutMs? }`. A node is an *agent node* when it has `agent` and a *task node*
when it has `run`. `validateFlow` rejects nodes with neither.

**Result** — `{ runId, flow, status, results, errors, skipped, nodeStatus,
usage, durationMs, journalPath, trace }`. Results and errors are plain JSON;
`runFlow` resolves with this object for both success and failure.

## Validation (`core/graph.js`)

`validateFlow` checks:

1. The flow is an object with a non-empty `nodes` array.
2. Every node has a non-empty string `id`, no duplicate IDs, and either `agent` or `run`.
3. Every node's `deps` is an array of strings, each naming an existing node, with no duplicates.
4. No node depends on itself.
5. The graph is acyclic.

Ordering is Kahn's algorithm with declaration order as the tie-breaker, so the
same flow always yields the same `order` and the same `dependents` map. A cycle
error names the remaining nodes in declaration order.

## Scheduler (`core/scheduler.js`)

State per node: `pending → running → ok | failed`, and `skipped` for nodes that
never run because an upstream failed (or the run aborted).

1. Validate the flow, build the shared `Budget`, open the `Journal`, wire its
   span hook into the `Tracer`, and build the `Swarm` (agent registry + base
   tools).
2. Record `run_start`. If `resume` is set, restore every node with a stored
   `node_end` result into `results` and mark it `ok`.
3. Compute indegrees from *unfinished* dependencies. Nodes at indegree zero are
   ready.
4. `pump()` starts ready nodes while `running < concurrency`. Each node runs
   `executeNode`, and completion re-enters `pump()`.
5. On success, decrement each dependent's indegree and enqueue it at zero.
6. On failure:
   - **failFast** — record the error, abort the run controller (cancelling
     in-flight nodes via their combined signal), stop starting nodes.
   - **failFast: false** — mark every transitive dependent `skipped` with a
     `node_skipped` record; independent work continues.
7. When nothing is running and nothing more can start, mark leftovers
   `skipped`, close the run span, write `run_end`, close the journal, and
   return the result.

### Per-node attempt loop

```
attempts = 1 + (node.retries ?? defaultRetries)
for attempt in 1..attempts:
    timeoutCtrl = timeoutMs ? timer -> abort(TimeoutError) : never
    signal = AbortSignal.any([runController.signal, timeoutCtrl.signal])
    span = tracer.start(name: id, kind: agent|task, parent: runSpan)
    journal node_start
    budget.check()
    value = await runNode(...)
    stored = ensureSerializable(value)
    journal node_end { result }
    return stored
  catch error:
    classify: timedOut ? TimeoutError : run aborted ? abort reason : error
    journal node_error
    if last attempt or not retryable or run aborted: throw
    journal node_retry
    await sleep(backoffDelay(attempt, retryOptions), runController.signal)
```

Retryable errors are provider, network, generic, and timeout errors.
Non-retryable codes: `E_ABORT`, `E_BUDGET`, `E_GRAPH`, `E_AGENT`,
`E_AGENT_CONFIG`, `E_MAX_STEPS`, `E_TOOL`, `E_SERIALIZE`, `E_RUN_CONFIG`.

### Node context

Agent-node prompt functions and task-node `run` functions receive the node
context: `{ id, node, input, results, attempt, budget, tracer, signal, span,
spawn, runTool, log }`. `results` is the live object; only dependencies are
guaranteed present. `spawn()` and the `subagent` tool share one per-node
`spawns` counter so `maxSpawns` applies across both paths.

## Agent loop (`agent/agent.js`)

`runAgentLoop` starts with one user message and loops up to `maxSteps`:

1. Check abort and `budget.check()`.
2. Open an `llm` span, call `provider.chat` with the full transcript and tool
   definitions, normalise the response, add usage, and check the budget again.
3. Push the assistant message. If it requested no tools, return `{ text,
   usage, steps, toolCalls, messages }`.
4. Otherwise execute each tool call in order, each under its own `tool` span
   parented to the LLM span. Results are stringified (JSON for non-strings) and
   truncated to `maxToolResultBytes`.
5. Tool failures are converted to `Error: <message>` tool messages. `AbortError`
   and `BudgetExceededError` are rethrown and stop the loop.
6. Advance to the next step. Exhausting `maxSteps` throws `MaxStepsError` unless
   `onMaxSteps: 'return'`.

## Swarm (`agent/swarm.js`)

`createSwarm` resolves each agent's provider and per-agent tool registry.

- Provider resolution: `providers[def.provider] ?? fallbackProvider` when the
  agent names a provider; `fallbackProvider` otherwise. Missing config throws
  `E_AGENT_CONFIG` with a hint naming the expected environment variable.
- Tool selection: `tools: undefined` → every base tool; an explicit list →
  those names only (unknown name is `E_AGENT_CONFIG`); `subagent` is added when
  `canSpawn !== false`, the agent opted in (`tools` undefined or includes
  `'subagent'`), `depth < maxDepth`, and at least one agent is defined.
- `subagent` execution increments the shared `spawns.count`, enforces
  `maxSpawns` with a `ToolError` (that the model sees as tool text), then calls
  `runChild` at `depth + 1` with the tool span as parent.

Depth counts levels below the root node: a root agent is depth 0, its direct
subagent is depth 1, and so on. Root calls from task-node `spawn()` start at
depth 1.

## Journal (`core/journal.js`)

JSONL, one record per line, written synchronously with `fs.writeSync` so a
crash leaves at most one torn line. `Journal.read` parses line by line and
ignores malformed lines. Record types:

| Type | Payload |
|---|---|
| `run_start` | `runId, flow, input, resumed` |
| `run_resume` | `runId, completed[]` |
| `span_start` / `span_end` | the span snapshot |
| `node_start` | `nodeId, attempt` |
| `node_end` | `nodeId, attempt, durationMs, result` |
| `node_error` | `nodeId, attempt, error` |
| `node_retry` | `nodeId, attempt (next), delayMs` |
| `node_skipped` | `nodeId, reason` |
| `run_end` | `runId, flow, status, durationMs, ok, failed, skipped, usage, error` |

Resume replays `node_end` records into a `nodeId → result` map. Only nodes that
finished `ok` have a `node_end`; failed attempts have `node_error` only.

## Tracing (`core/trace.js`)

Spans live in a map keyed by `s1`, `s2`, … and are ordered by creation. Each
span has `{ id, parentId, name, kind, start, end, durationMs, status, attrs,
error }`. The tracer's `hook` receives `span_start` and `span_end` snapshots;
the scheduler wires the journal's hook in front of any user-supplied hook.

Hierarchy: `run` → node attempt (`agent` or `task`) → `<agent>:step-N`
(`llm`) → `tool:<name>` (`tool`) → subagent `<agent>:step-N` (parented to the
tool span). `renderSpans` builds a tree from `parentId` and prints an indented
list sorted by start time; orphans render at the root.

## Budget (`core/budget.js`)

Single accumulator: `inputTokens`, `outputTokens`, `totalTokens`, `costUSD`.
Pricing is USD per million tokens per model name. `check()` enforces
`maxTokens`, `maxCostUSD`, and `maxWallMs` (from construction time or an
injected `now`). `addUsage` also calls `check()`, so exceeding a limit fails
immediately after the response that crossed it.

## Providers (`providers/`)

The internal contract is provider-neutral: messages have roles `user`,
`assistant` (with optional `toolCalls`), and `tool` (with `toolCallId`, `name`,
`content`, `isError`). Each provider converts to and from its wire format:

- **OpenAI** — system message first, assistant `tool_calls` with JSON-string
  arguments, `role: 'tool'` results, `tools: [{ type: 'function', function }]`.
  Invalid tool-argument JSON is preserved as `{ __raw: '...' }` so the loop's
  validator can return a useful error to the model. `OllamaProvider` is the same
  class pointed at `<host>/v1` with a dummy key.
- **Anthropic** — system is top-level; tool calls are `tool_use` blocks in an
  assistant message; consecutive tool results are merged into a single `user`
  message of `tool_result` blocks (marked internally, then cleaned).

Both wrap non-abort failures in `ProviderError` with `status` and `body`, and
rethrow abort/timeout errors unchanged.

## Tools (`tools/`)

`validateArgs` covers the JSON-schema subset used in tool declarations and
returns an error string with a JSON path (`$.tags[0]: expected string`).
`ToolRegistry.execute` looks up the tool, validates, and calls it. Built-ins:

- `fsTools` — `resolveInside(root, target)` resolves against the root and
  rejects anything outside it; read/write/list honour size caps; write creates
  parent directories; UTF-8 text only.
- `shellTool` — `spawn(command, { shell: true, cwd: root, detached: non-win32 })`;
  caps stdout/stderr by bytes; on timeout or abort kills the tree
  (`taskkill /pid /T /F` on Windows, `process.kill(-pid)` elsewhere).
- `httpTool` — `GET` only, protocol check, abort on timeout/context signal,
  body truncated to `maxBytes`.

## CLI (`cli/`)

`main(argv, io)` is pure with respect to the process: it takes argv and an
optional `{ stdout, stderr, env, cwd }` for tests. `bin.js` is a three-line
shebang wrapper that sets `process.exitCode`. Exit codes: `0` ok, `1` run
failed/aborted, `2` CLI usage error. Providers come from the environment;
`--mock` swaps in a fallback `MockProvider`; flow files are imported by
absolute URL.
