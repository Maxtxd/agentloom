import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  defineFlow,
  runFlow,
  MockProvider,
  Budget,
  Journal,
  renderSpans,
  ProviderError,
  AbortError,
} from '../src/index.js';

function tempFile(name = 'run.jsonl') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentloom-sched-'));
  return path.join(dir, name);
}

function singleAgent(overrides = {}) {
  return { worker: { provider: 'mock', model: 'mock-1', maxSteps: 2, ...overrides } };
}

test('runs nodes in dependency order and exposes results to dependents', async () => {
  const seen = [];
  const flow = defineFlow({
    name: 'linear',
    nodes: [
      {
        id: 'b',
        deps: ['a'],
        run: ({ results }) => {
          seen.push('b');
          return `b(${results.a})`;
        },
      },
      {
        id: 'a',
        run: () => {
          seen.push('a');
          return 'A';
        },
      },
    ],
  });
  const result = await runFlow(flow, {});
  assert.equal(result.status, 'ok');
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(result.results.b, 'b(A)');
  assert.deepEqual(result.nodeStatus, { a: 'ok', b: 'ok' });
  assert.equal(result.skipped.length, 0);
  assert.equal(result.errors.length, 0);
  assert.equal(result.journalPath, null);
  assert.ok(result.durationMs >= 0);
  assert.ok(result.trace.some((span) => span.name === 'linear' && span.kind === 'run'));
});

test('concurrency caps parallel nodes and never exceeds the limit', async () => {
  let active = 0;
  let peak = 0;
  const makeNode = (id) => ({
    id,
    run: async ({ attempt }) => {
      assert.equal(attempt, 1);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active -= 1;
      return id;
    },
  });
  const flow = defineFlow({ name: 'parallel', nodes: ['a', 'b', 'c', 'd'].map(makeNode) });
  const result = await runFlow(flow, { concurrency: 2 });
  assert.equal(result.status, 'ok');
  assert.equal(peak, 2);
  assert.deepEqual(Object.keys(result.results).sort(), ['a', 'b', 'c', 'd']);
});

test('failFast aborts running nodes and skips everything else', async () => {
  const provider = new MockProvider({
    responses: [{ throw: new ProviderError('boom', { status: 500 }) }],
  });
  const flow = defineFlow({
    name: 'fail-fast',
    agents: { bad: { provider: 'mock', maxSteps: 1 }, ok: { provider: 'mock', maxSteps: 1 } },
    nodes: [
      { id: 'a', agent: 'bad', prompt: 'x', retries: 0 },
      { id: 'b', agent: 'ok', deps: ['a'], prompt: 'x' },
      { id: 'c', agent: 'ok', prompt: 'x' },
    ],
  });
  const result = await runFlow(flow, { provider, concurrency: 1 });
  assert.equal(result.status, 'failed');
  assert.equal(provider.calls.length, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].nodeId, 'a');
  assert.equal(result.errors[0].error.name, 'ProviderError');
  assert.equal(result.errors[0].error.status, 500);
  assert.equal(result.nodeStatus.a, 'failed');
  assert.equal(result.nodeStatus.b, 'skipped');
  assert.equal(result.nodeStatus.c, 'skipped');
  assert.deepEqual(result.skipped.sort(), ['b', 'c']);
  assert.deepEqual(result.results, {});
});

test('failFast aborts a node that is already running', async () => {
  let slowAborted = false;
  const flow = defineFlow({
    name: 'abort-running',
    nodes: [
      {
        id: 'slow',
        run: ({ signal }) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve('late'), 5000);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                slowAborted = true;
                reject(signal.reason);
              },
              { once: true },
            );
          }),
      },
      {
        id: 'fail',
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          throw new Error('Kaboom');
        },
      },
    ],
  });
  const started = Date.now();
  const result = await runFlow(flow, { concurrency: 2 });
  assert.equal(result.status, 'failed');
  assert.equal(slowAborted, true);
  assert.ok(Date.now() - started < 2000, 'should not wait for the slow node');
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].nodeId, 'fail');
  assert.equal(result.errors[0].error.message, 'Kaboom');
  assert.equal(result.nodeStatus.slow, 'failed');
  assert.equal(result.nodeStatus.fail, 'failed');
});

test('failFast:false skips only descendants of the failed node', async () => {
  const flow = defineFlow({
    name: 'continue',
    nodes: [
      {
        id: 'a',
        retries: 0,
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          throw new Error('nope');
        },
      },
      { id: 'b', run: async () => { await new Promise((resolve) => setTimeout(resolve, 30)); return 'independent'; } },
      { id: 'c', deps: ['a'], run: () => 'never' },
      { id: 'd', deps: ['c'], run: () => 'never' },
    ],
  });
  const result = await runFlow(flow, { failFast: false, concurrency: 2 });
  assert.equal(result.status, 'failed');
  assert.equal(result.results.b, 'independent');
  assert.equal(result.results.a, undefined);
  assert.equal(result.nodeStatus.a, 'failed');
  assert.equal(result.nodeStatus.b, 'ok');
  assert.equal(result.nodeStatus.c, 'skipped');
  assert.equal(result.nodeStatus.d, 'skipped');
  assert.deepEqual(result.skipped.sort(), ['c', 'd']);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].error.message, 'nope');
});

test('retries transient failures with backoff and records each attempt', async () => {
  const provider = new MockProvider({
    responses: [
      { throw: new ProviderError('busy', { status: 503 }) },
      { throw: new ProviderError('still busy', { status: 429 }) },
      'recovered',
    ],
  });
  const flow = defineFlow({
    name: 'retry',
    agents: singleAgent({ maxSteps: 1 }),
    nodes: [{ id: 'n', agent: 'worker', prompt: 'hi' }],
  });
  const journalPath = tempFile();
  const result = await runFlow(flow, {
    provider,
    defaultRetries: 2,
    retry: { baseMs: 1, maxMs: 2, jitter: 0 },
    journalPath,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.results.n.text, 'recovered');
  assert.equal(provider.calls.length, 3);
  const nodeAttempts = result.trace.filter((span) => span.name === 'n' && span.kind === 'agent');
  assert.equal(nodeAttempts.length, 3);
  assert.deepEqual(nodeAttempts.map((span) => span.status), ['error', 'error', 'ok']);
  assert.deepEqual(nodeAttempts.map((span) => span.attrs.attempt), [1, 2, 3]);

  const records = Journal.read(journalPath);
  assert.equal(records.filter((r) => r.type === 'node_retry').length, 2);
  assert.equal(records.filter((r) => r.type === 'node_error').length, 2);
  assert.equal(records.filter((r) => r.type === 'node_end').length, 1);
});

test('non-retryable errors (MaxSteps, budget) stop after one attempt', async () => {
  const looping = new MockProvider({
    handler: () => ({
      toolCalls: [{ id: 'c1', name: 'nope', args: {} }],
    }),
  });
  const flow = defineFlow({
    name: 'max-steps',
    agents: singleAgent({ maxSteps: 1 }),
    nodes: [{ id: 'n', agent: 'worker', prompt: 'go' }],
  });
  const result = await runFlow(flow, { provider: looping, defaultRetries: 3, retry: { baseMs: 1 } });
  assert.equal(result.status, 'failed');
  assert.equal(looping.calls.length, 1);
  assert.equal(result.errors[0].error.code, 'E_MAX_STEPS');

  const expensive = new MockProvider({
    responses: [{ text: 'big', usage: { inputTokens: 100, outputTokens: 100 } }, 'never'],
  });
  const budgetFlow = defineFlow({
    name: 'budget',
    agents: singleAgent({ maxSteps: 1 }),
    nodes: [{ id: 'n', agent: 'worker', prompt: 'go', retries: 3 }],
  });
  const budget = new Budget({ maxTokens: 50 });
  const stopped = await runFlow(budgetFlow, { provider: expensive, budget });
  assert.equal(stopped.status, 'failed');
  assert.equal(expensive.calls.length, 1);
  assert.equal(stopped.errors[0].error.code, 'E_BUDGET');
  assert.equal(stopped.usage.totalTokens, 200);
});

test('per-node timeout fires, and a timed-out attempt can succeed on retry', async () => {
  let attempts = 0;
  const flow = defineFlow({
    name: 'timeout-retry',
    nodes: [
      {
        id: 't',
        timeoutMs: 30,
        retries: 1,
        retry: { baseMs: 1, maxMs: 1, jitter: 0 },
        run: ({ signal, attempt }) => {
          attempts += 1;
          return new Promise((resolve, reject) => {
            if (attempt === 2) {
              resolve('second');
              return;
            }
            const timer = setTimeout(() => resolve('too late'), 1000);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
      },
    ],
  });
  const result = await runFlow(flow, {});
  assert.equal(result.status, 'ok');
  assert.equal(attempts, 2);
  assert.equal(result.results.t, 'second');
  const spans = result.trace.filter((span) => span.name === 't');
  assert.deepEqual(spans.map((span) => span.status), ['error', 'ok']);
  assert.equal(spans[0].error.name, 'TimeoutError');

  const hang = defineFlow({
    name: 'timeout-fail',
    nodes: [
      {
        id: 't',
        timeoutMs: 20,
        run: ({ signal }) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve('late'), 2000);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(signal.reason);
              },
              { once: true },
            );
          }),
      },
    ],
  });
  const started = Date.now();
  const timedOut = await runFlow(hang, {});
  assert.equal(timedOut.status, 'failed');
  assert.equal(timedOut.errors[0].error.code, 'E_TIMEOUT');
  assert.ok(Date.now() - started < 2000);
});

test('resume restores completed nodes from the journal and skips finished work', async () => {
  const journalPath = tempFile();
  let aCalls = 0;
  let bCalls = 0;
  let failB = true;
  const provider = new MockProvider({
    handler(request) {
      if (request.agentName === 'a') {
        aCalls += 1;
        return 'A-result';
      }
      if (request.agentName === 'b') {
        bCalls += 1;
        if (failB) return { throw: new ProviderError('down', { status: 503 }) };
        return 'B-result';
      }
      return 'other';
    },
  });
  const flow = defineFlow({
    name: 'resume',
    agents: { a: { provider: 'mock', maxSteps: 1 }, b: { provider: 'mock', maxSteps: 1 } },
    nodes: [
      { id: 'a', agent: 'a', prompt: 'first', retries: 0 },
      { id: 'b', agent: 'b', deps: ['a'], prompt: ({ results }) => `use ${results.a.text}`, retries: 0 },
    ],
  });

  const first = await runFlow(flow, { provider, journalPath });
  assert.equal(first.status, 'failed');
  assert.equal(aCalls, 1);
  assert.equal(bCalls, 1);
  assert.equal(first.results.a.text, 'A-result');
  assert.equal(first.errors[0].nodeId, 'b');

  failB = false;
  const second = await runFlow(flow, { provider, journalPath, resume: true });
  assert.equal(second.status, 'ok');
  assert.equal(aCalls, 1, 'cached node a must not call the provider again');
  assert.equal(bCalls, 2);
  assert.equal(second.results.a.text, 'A-result');
  assert.equal(second.results.b.text, 'B-result');
  assert.equal(second.nodeStatus.a, 'ok');
  assert.equal(second.nodeStatus.b, 'ok');

  const bCall = provider.calls.filter((call) => call.agentName === 'b').at(-1);
  assert.match(bCall.messages[0].content, /use A-result/);
  const records = Journal.read(journalPath);
  assert.ok(records.some((r) => r.type === 'run_resume' && r.completed.includes('a')));
  assert.equal(records.filter((r) => r.type === 'run_end').length, 2);
});

test('resume requires a journalPath', async () => {
  const flow = defineFlow({ nodes: [{ id: 'a', run: () => 1 }] });
  await assert.rejects(runFlow(flow, { resume: true }), /resume: true requires journalPath/);
});

test('external abort signal yields aborted status and skips remaining nodes', async () => {
  const controller = new AbortController();
  const flow = defineFlow({
    name: 'abort',
    nodes: [
      {
        id: 'wait',
        run: ({ signal }) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve('late'), 5000);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(signal.reason);
              },
              { once: true },
            );
          }),
      },
      { id: 'after', deps: ['wait'], run: () => 'never' },
    ],
  });
  setTimeout(() => controller.abort(), 20);
  const started = Date.now();
  const result = await runFlow(flow, { signal: controller.signal, concurrency: 1 });
  assert.equal(result.status, 'aborted');
  assert.ok(Date.now() - started < 2000);
  assert.equal(result.nodeStatus.wait, 'failed');
  assert.equal(result.nodeStatus.after, 'skipped');
  assert.equal(result.errors[0].error.name, 'AbortError');
});

test('pre-aborted signal does not start any node', async () => {
  const controller = new AbortController();
  controller.abort();
  let ran = 0;
  const flow = defineFlow({
    name: 'pre-aborted',
    nodes: [
      { id: 'a', run: () => { ran += 1; return 1; } },
      { id: 'b', deps: ['a'], run: () => { ran += 1; return 2; } },
    ],
  });
  const result = await runFlow(flow, { signal: controller.signal });
  assert.equal(result.status, 'aborted');
  assert.equal(ran, 0);
  assert.deepEqual(result.skipped.sort(), ['a', 'b']);
  assert.deepEqual(result.errors, []);
});

test('node output transforms results and unserialisable results fail closed', async () => {
  const provider = new MockProvider({ responses: ['hello there'] });
  const flow = defineFlow({
    name: 'output',
    agents: singleAgent({ maxSteps: 1 }),
    nodes: [
      {
        id: 'n',
        agent: 'worker',
        prompt: 'hi',
        output: (raw) => ({ shout: raw.text.toUpperCase(), steps: raw.steps }),
      },
    ],
  });
  const transformed = await runFlow(flow, { provider });
  assert.equal(transformed.status, 'ok');
  assert.deepEqual(transformed.results.n, { shout: 'HELLO THERE', steps: 1 });

  const circular = {};
  circular.self = circular;
  const bad = defineFlow({ name: 'bad-result', nodes: [{ id: 'n', run: () => circular }] });
  const failed = await runFlow(bad, {});
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errors[0].error.code, 'E_SERIALIZE');
  assert.match(failed.errors[0].error.message, /not JSON-serialisable/);
});

test('emitter and onEvent receive the lifecycle in order', async () => {
  const events = [];
  const flow = defineFlow({
    name: 'events',
    nodes: [
      { id: 'a', run: () => 'A' },
      { id: 'b', deps: ['a'], run: () => 'B' },
    ],
  });
  const result = await runFlow(flow, { onEvent: (event) => events.push(event.type) });
  assert.equal(result.status, 'ok');
  assert.deepEqual(events, [
    'run_start',
    'node_start',
    'node_end',
    'node_start',
    'node_end',
    'run_end',
  ]);
});

test('journal captures spans and renderSpans works on runFlow trace', async () => {
  const journalPath = tempFile();
  const flow = defineFlow({
    name: 'traceable',
    agents: singleAgent({ maxSteps: 1 }),
    nodes: [{ id: 'n', agent: 'worker', prompt: 'hello' }],
  });
  const result = await runFlow(flow, { provider: new MockProvider(), journalPath });
  assert.equal(result.status, 'ok');
  const rendered = renderSpans(result.trace);
  assert.match(rendered, /traceable \[ok\]/);
  assert.match(rendered, /  n \[ok\]/);
  assert.match(rendered, /    worker:step-1 \[ok\]/);

  const records = Journal.read(journalPath);
  assert.ok(records.some((r) => r.type === 'span_start' && r.span.name === 'worker:step-1'));
  assert.ok(records.some((r) => r.type === 'span_end' && r.span.name === 'traceable'));
  assert.equal(records.filter((r) => r.type === 'run_start').length, 1);
  assert.equal(records.filter((r) => r.type === 'run_end').length, 1);
});

test('rejects invalid concurrency', async () => {
  const flow = defineFlow({ nodes: [{ id: 'a', run: () => 1 }] });
  await assert.rejects(runFlow(flow, { concurrency: 0 }), RangeError);
  await assert.rejects(runFlow(flow, { concurrency: 1.5 }), RangeError);
});
