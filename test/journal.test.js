import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Journal, ensureSerializable, Tracer } from '../src/index.js';

function tempJournal(name = 'run.jsonl') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentloom-journal-'));
  return path.join(dir, name);
}

test('memory journal assigns increasing sequence numbers', () => {
  const journal = new Journal();
  journal.append({ type: 'a' });
  journal.append({ type: 'b' });
  assert.deepEqual(journal.records.map((r) => r.seq), [1, 2]);
  assert.equal(journal.records[0].type, 'a');
  assert.ok(journal.records[0].ts > 0);
  journal.close();
});

test('file journal round-trips and skips a torn trailing line', () => {
  const file = tempJournal();
  const journal = new Journal({ path: file });
  journal.append({ type: 'node_end', nodeId: 'a', result: { text: 'hello' } });
  journal.close();
  fs.appendFileSync(file, '{"seq":99,"type":"torn');

  const records = Journal.read(file);
  assert.equal(records.length, 1);
  assert.equal(records[0].result.text, 'hello');
});

test('resume keeps prior records; non-resume truncates', () => {
  const file = tempJournal();
  const first = new Journal({ path: file });
  first.append({ type: 'node_end', nodeId: 'a', result: 1 });
  first.append({ type: 'node_end', nodeId: 'b', result: 2 });
  first.close();

  const resumed = new Journal({ path: file, resume: true });
  assert.equal(resumed.records.length, 2);
  assert.deepEqual([...resumed.completedNodes().keys()], ['a', 'b']);
  resumed.append({ type: 'run_resume' });
  resumed.close();
  assert.equal(Journal.read(file).length, 3);
  assert.equal(Journal.read(file)[2].seq, 3);

  const fresh = new Journal({ path: file });
  fresh.append({ type: 'run_start' });
  fresh.close();
  assert.equal(Journal.read(file).length, 1);
});

test('spanHook streams spans into the journal', () => {
  const journal = new Journal();
  const tracer = new Tracer({ hook: journal.spanHook() });
  const run = tracer.start({ name: 'flow', kind: 'run' });
  const node = tracer.start({ name: 'n1', kind: 'agent', parentId: run.id });
  tracer.end(node);
  tracer.end(run);

  const types = journal.records.map((r) => `${r.type}:${r.span.name}`);
  assert.deepEqual(types, ['span_start:flow', 'span_start:n1', 'span_end:n1', 'span_end:flow']);
  const end = journal.records[2];
  assert.equal(end.span.status, 'ok');
  assert.ok(typeof end.span.durationMs === 'number');
});

test('append fails after close', () => {
  const file = tempJournal();
  const journal = new Journal({ path: file });
  journal.close();
  assert.throws(() => journal.append({ type: 'x' }), /closed/);
});

test('ensureSerializable round-trips and rejects circular values', () => {
  assert.deepEqual(ensureSerializable({ a: [1, { b: 2 }] }), { a: [1, { b: 2 }] });
  const circular = {};
  circular.self = circular;
  assert.throws(() => ensureSerializable(circular, 'Result'), /not JSON-serialisable/);
  assert.throws(() => ensureSerializable(undefined, 'Result'), /not JSON-serialisable/);
});
