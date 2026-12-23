import test from 'node:test';
import assert from 'node:assert/strict';
import { Tracer, renderSpans, spansFromRecords, formatDuration, Journal } from '../src/index.js';

test('formatDuration switches units', () => {
  assert.equal(formatDuration(12.4), '12ms');
  assert.equal(formatDuration(1500), '1.50s');
  assert.equal(formatDuration(65_000), '1m05s');
  assert.equal(formatDuration(null), '');
});

test('Tracer builds a nested tree with durations and errors', () => {
  let now = 0;
  const tracer = new Tracer({ now: () => now });
  const run = tracer.start({ name: 'demo', kind: 'run' });
  now = 10;
  const node = tracer.start({ name: 'a', kind: 'agent', parentId: run.id });
  now = 30;
  const llm = tracer.start({ name: 'a:step-1', kind: 'llm', parentId: node.id });
  now = 55;
  tracer.end(llm, { status: 'ok', attrs: { inputTokens: 3 } });
  now = 60;
  tracer.end(node, { status: 'ok' });
  now = 70;
  tracer.end(run, { status: 'ok' });

  const spans = tracer.toJSON();
  assert.equal(spans.length, 3);
  assert.equal(spans[2].durationMs, 25);
  assert.equal(spans[2].attrs.inputTokens, 3);
  assert.equal(spans[0].durationMs, 70);
  assert.equal(spans[1].durationMs, 50);

  const rendered = renderSpans(spans);
  assert.equal(
    rendered,
    ['demo [ok] 70ms', '  a [ok] 50ms', '    a:step-1 [ok] 25ms'].join('\n'),
  );
});

test('renderSpans shows error details and tolerates orphan spans', () => {
  const spans = [
    { id: 's1', parentId: null, name: 'root', start: 0, end: 5, durationMs: 5, status: 'error', attrs: {}, error: { name: 'Boom', message: 'bad' } },
    { id: 's2', parentId: 'missing', name: 'orphan', start: 1, end: 2, durationMs: 1, status: 'ok', attrs: {}, error: null },
  ];
  const text = renderSpans(spans);
  assert.match(text, /root \[error\] 5ms - Boom: bad/);
  assert.match(text, /orphan \[ok\] 1ms/);
});

test('span end is idempotent and hook fires once', () => {
  let hookCalls = 0;
  const tracer = new Tracer({ hook: () => { hookCalls += 1; } });
  const span = tracer.start({ name: 'x' });
  tracer.end(span, { status: 'ok' });
  tracer.end(span, { status: 'error' });
  assert.equal(hookCalls, 2); // one start, one end
  assert.equal(span.status, 'ok');
});

test('spansFromRecords rebuilds spans from a journal', () => {
  let now = 100;
  const journal = new Journal();
  const tracer = new Tracer({ hook: journal.spanHook(), now: () => now });
  const run = tracer.start({ name: 'flow', kind: 'run' });
  now = 110;
  const node = tracer.start({ name: 'n', kind: 'agent', parentId: run.id });
  now = 150;
  tracer.end(node, { status: 'ok' });
  now = 200;
  tracer.end(run, { status: 'ok' });

  const spans = spansFromRecords(journal.records);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].error, null);
  assert.equal(spans[1].durationMs, 40);
  assert.equal(renderSpans(spans), ['flow [ok] 100ms', '  n [ok] 40ms'].join('\n'));
});
