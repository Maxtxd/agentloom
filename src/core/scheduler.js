import { randomUUID } from 'node:crypto';
import { validateFlow } from './graph.js';
import { Tracer } from './trace.js';
import { Budget } from './budget.js';
import { Journal, ensureSerializable } from './journal.js';
import { backoffDelay, sleep } from './retry.js';
import {
  AbortError,
  AgentloomError,
  BudgetExceededError,
  GraphError,
  TimeoutError,
  abortReasonToError,
  serializeError,
} from './errors.js';
import { ToolError } from './errors.js';
import { ToolRegistry } from '../tools/tool.js';
import { createSwarm } from '../agent/swarm.js';

// Config and budget failures are deterministic; retrying them only burns time.
const NON_RETRYABLE_CODES = new Set([
  'E_ABORT',
  'E_BUDGET',
  'E_GRAPH',
  'E_AGENT',
  'E_AGENT_CONFIG',
  'E_MAX_STEPS',
  'E_TOOL',
  'E_SERIALIZE',
  'E_RUN_CONFIG',
]);

function isRetryable(error) {
  if (error instanceof BudgetExceededError || error instanceof GraphError) return false;
  if (error?.name === 'AbortError' && !error?.code) return false;
  return !NON_RETRYABLE_CODES.has(error?.code);
}

/**
 * Execute a validated flow.
 *
 * Execution model: a dependency-ordered scheduler keeps up to `concurrency`
 * nodes running. Each node runs with its own timeout signal; failures abort
 * the run (failFast) or skip only the failed node's descendants. Results,
 * trace spans, retries, and provider usage are streamed to the journal.
 */
export async function runFlow(flow, options = {}) {
  const { nodes, order, dependents } = validateFlow(flow);
  const {
    input = {},
    agents: extraAgents = {},
    providers = {},
    provider: fallbackProvider,
    tools = [],
    concurrency = 4,
    failFast = true,
    budget: budgetOption,
    journalPath = null,
    resume = false,
    signal: externalSignal,
    tracer: tracerOption,
    emitter,
    onEvent,
    defaultRetries = 0,
    retry = {},
    defaultTimeoutMs,
    maxDepth = 3,
    maxSpawns = 16,
    defaultMaxSteps = 8,
    maxToolResultBytes = 65_536,
    onMaxSteps = 'error',
    runId = randomUUID(),
  } = options;

  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency must be an integer >= 1');
  }
  if (resume && !journalPath) {
    throw new AgentloomError('resume: true requires journalPath', { code: 'E_RUN_CONFIG' });
  }

  const budget = budgetOption ?? new Budget();
  const journal = new Journal({ path: journalPath, resume });
  let tracer;
  if (tracerOption) {
    tracer = tracerOption;
    const existingHook = tracer.hook;
    const journalHook = journal.spanHook();
    tracer.hook = (event) => {
      existingHook?.(event);
      journalHook(event);
    };
  } else {
    tracer = new Tracer({ hook: journal.spanHook() });
  }

  const emit = (event) => {
    emitter?.emit?.(event.type, event);
    onEvent?.(event);
  };

  const baseTools = new ToolRegistry(Array.isArray(tools) ? tools : []);
  const agentDefs = { ...(flow.agents ?? {}), ...extraAgents };
  const swarm = createSwarm({
    agentDefs,
    providers,
    fallbackProvider,
    baseTools,
    tracer,
    budget,
    maxDepth,
    maxSpawns,
    defaultMaxSteps,
    maxToolResultBytes,
    onMaxSteps,
  });

  const startedAt = Date.now();
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(new AbortError('Run aborted'));
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(new AbortError('Run aborted'));
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const status = new Map(order.map((id) => [id, 'pending']));
  const results = {};
  const errors = [];
  const skipped = [];
  let stopped = controller.signal.aborted;
  let firstError = null;

  const runSpan = tracer.start({ name: flow.name, kind: 'run', attrs: { runId } });
  journal.append({
    type: 'run_start',
    runId,
    flow: flow.name,
    input: ensureSerializable(input ?? {}, 'Flow input'),
    resumed: resume,
  });
  emit({ type: 'run_start', runId, flow: flow.name });

  // Resume: nodes that completed OK in an earlier run are served from the journal.
  if (resume) {
    const cached = journal.completedNodes();
    const restored = [];
    for (const [id, result] of cached) {
      if (!nodes.has(id)) continue;
      status.set(id, 'ok');
      results[id] = result;
      restored.push(id);
    }
    if (restored.length > 0) {
      journal.append({ type: 'run_resume', runId, completed: restored });
      emit({ type: 'run_resume', runId, completed: restored });
    }
  }

  const indegree = new Map();
  for (const id of order) {
    const node = nodes.get(id);
    indegree.set(id, node.deps.filter((dep) => status.get(dep) !== 'ok').length);
  }
  const ready = order.filter((id) => status.get(id) === 'pending' && indegree.get(id) === 0);

  const retryOptions = {
    baseMs: retry.baseMs ?? 200,
    maxMs: retry.maxMs ?? 5000,
    jitter: retry.jitter ?? 0.2,
    rng: retry.rng ?? Math.random,
  };

  async function runNode(node, { id, attempt, span, signal }) {
    const spawns = { count: 0 };
    const spawn = async (agentName, prompt, opts = {}) => {
      spawns.count += 1;
      if (spawns.count > maxSpawns) {
        throw new ToolError(`Subagent spawn limit (${maxSpawns}) exceeded for node "${id}"`);
      }
      return swarm.runChild({
        agentName,
        prompt,
        depth: opts.depth ?? 1,
        signal: opts.signal ?? signal,
        parentSpan: opts.span ?? span,
        spawns,
      });
    };
    const nodeCtx = {
      id,
      node,
      input,
      results,
      attempt,
      budget,
      tracer,
      signal,
      span,
      spawn,
      runTool: (toolName, args) => baseTools.execute(toolName, args, { signal, span, tracer, budget }),
      log: (message) => emit({ type: 'log', nodeId: id, message }),
    };

    if (typeof node.run === 'function') {
      const raw = await node.run(nodeCtx);
      if (typeof node.output === 'function') return await node.output(raw, nodeCtx);
      return raw;
    }

    const prompt = typeof node.prompt === 'function' ? await node.prompt(nodeCtx) : node.prompt;
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      throw new GraphError(`Node "${id}" produced an empty prompt`);
    }
    const raw = await swarm.runChild({
      agentName: node.agent,
      prompt,
      depth: 0,
      signal,
      parentSpan: span,
      spawns,
    });
    if (typeof node.output === 'function') return await node.output(raw, nodeCtx);
    return { text: raw.text, usage: raw.usage, steps: raw.steps };
  }

  async function executeNode(id) {
    const node = nodes.get(id);
    const attempts = 1 + Math.max(0, node.retries ?? defaultRetries);
    const timeoutMs = node.timeoutMs ?? defaultTimeoutMs;
    const nodeRetry = { ...retryOptions, ...(node.retry ?? {}) };

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (controller.signal.aborted) throw abortReasonToError(controller.signal);

      const timeoutController = new AbortController();
      let timedOut = false;
      let timeoutId = null;
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timeoutId = setTimeout(() => {
          timedOut = true;
          timeoutController.abort(new TimeoutError(`Node "${id}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      const nodeSignal = AbortSignal.any([controller.signal, timeoutController.signal]);
      const span = tracer.start({
        name: id,
        kind: typeof node.run === 'function' ? 'task' : 'agent',
        parentId: runSpan.id,
        attrs: { attempt },
      });
      journal.append({ type: 'node_start', nodeId: id, attempt });
      emit({ type: 'node_start', nodeId: id, attempt });

      try {
        budget.check();
        const value = await runNode(node, { id, attempt, span, signal: nodeSignal });
        const stored = ensureSerializable(value, `Result of node "${id}"`);
        clearTimeout(timeoutId);
        tracer.end(span, { status: 'ok', attrs: { attempt } });
        journal.append({
          type: 'node_end',
          nodeId: id,
          attempt,
          durationMs: span.durationMs,
          result: stored,
        });
        emit({ type: 'node_end', nodeId: id, attempt, durationMs: span.durationMs });
        return stored;
      } catch (rawError) {
        clearTimeout(timeoutId);
        let error = rawError;
        if (timedOut) {
          error = timeoutController.signal.reason ?? new TimeoutError(`Node "${id}" timed out after ${timeoutMs}ms`);
        } else if (controller.signal.aborted) {
          error = abortReasonToError(controller.signal);
        }
        tracer.end(span, { status: 'error', error });
        journal.append({ type: 'node_error', nodeId: id, attempt, error: serializeError(error) });
        emit({ type: 'node_error', nodeId: id, attempt, error: serializeError(error) });

        if (attempt >= attempts || !isRetryable(error) || controller.signal.aborted) {
          throw error;
        }
        const delayMs = backoffDelay(attempt, nodeRetry);
        journal.append({ type: 'node_retry', nodeId: id, attempt: attempt + 1, delayMs });
        emit({ type: 'node_retry', nodeId: id, attempt: attempt + 1, delayMs });
        // Aborts during backoff reject with the abort reason and end the node.
        await sleep(delayMs, controller.signal);
      }
    }
    throw new AgentloomError(`Node "${id}" exhausted retries without an error`, { code: 'E_INTERNAL' });
  }

  function skipDependents(id, reason) {
    const stack = [...dependents.get(id)];
    while (stack.length > 0) {
      const dependent = stack.pop();
      if (status.get(dependent) !== 'pending') continue;
      status.set(dependent, 'skipped');
      skipped.push(dependent);
      journal.append({ type: 'node_skipped', nodeId: dependent, reason });
      emit({ type: 'node_skipped', nodeId: dependent, reason });
      stack.push(...dependents.get(dependent));
    }
  }

  let running = 0;
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  function finishNode(id, error, value) {
    running -= 1;
    if (error) {
      status.set(id, 'failed');
      const cascade = firstError !== null && error === firstError;
      if (!cascade) {
        errors.push({ nodeId: id, error: serializeError(error) });
      }
      if (firstError === null) {
        firstError = error;
        if (failFast) {
          stopped = true;
          controller.abort(error);
        }
      }
      if (!failFast) skipDependents(id, 'upstream node failed');
    } else {
      status.set(id, 'ok');
      results[id] = value;
      for (const dependent of dependents.get(id)) {
        if (status.get(dependent) !== 'pending') continue;
        const next = indegree.get(dependent) - 1;
        indegree.set(dependent, next);
        if (next === 0) ready.push(dependent);
      }
    }
    pump();
  }

  function pump() {
    while (!stopped && running < concurrency && ready.length > 0) {
      const id = ready.shift();
      if (status.get(id) !== 'pending') continue;
      status.set(id, 'running');
      running += 1;
      executeNode(id).then(
        (value) => finishNode(id, null, value),
        (error) => finishNode(id, error),
      );
    }
    if (running === 0 && (stopped || ready.length === 0)) {
      resolveDone();
    }
  }

  pump();
  await done;

  // Anything still pending never got to run (aborted or skipped upstream).
  for (const id of order) {
    if (status.get(id) !== 'pending') continue;
    status.set(id, 'skipped');
    skipped.push(id);
    const reason = stopped ? 'run aborted' : 'upstream node failed';
    journal.append({ type: 'node_skipped', nodeId: id, reason });
    emit({ type: 'node_skipped', nodeId: id, reason });
  }

  const abortedExternally = Boolean(externalSignal?.aborted);
  let finalStatus = 'ok';
  if (abortedExternally) finalStatus = 'aborted';
  else if (firstError) finalStatus = 'failed';
  else if (stopped) finalStatus = 'aborted';

  const failed = order.filter((id) => status.get(id) === 'failed');
  const okCount = order.filter((id) => status.get(id) === 'ok').length;
  const durationMs = Date.now() - startedAt;
  tracer.end(runSpan, {
    status: finalStatus === 'ok' ? 'ok' : finalStatus === 'aborted' ? 'aborted' : 'error',
    error: firstError ?? undefined,
    attrs: { nodes: order.length, ok: okCount, failed: failed.length, skipped: skipped.length },
  });
  const usage = budget.snapshot();
  journal.append({
    type: 'run_end',
    runId,
    flow: flow.name,
    status: finalStatus,
    durationMs,
    ok: okCount,
    failed: failed.length,
    skipped: skipped.length,
    usage: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      costUSD: usage.costUSD,
    },
    error: firstError ? serializeError(firstError) : null,
  });
  journal.close();
  if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

  const result = {
    runId,
    flow: flow.name,
    status: finalStatus,
    results,
    errors,
    skipped,
    nodeStatus: Object.fromEntries(order.map((id) => [id, status.get(id)])),
    usage,
    durationMs,
    journalPath: journal.path,
    trace: tracer.toJSON(),
  };
  emit({ type: 'run_end', ...result, ok: okCount });
  return result;
}
