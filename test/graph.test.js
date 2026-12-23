import test from 'node:test';
import assert from 'node:assert/strict';
import { defineFlow, validateFlow, GraphError } from '../src/index.js';

test('validateFlow returns deterministic topological order', () => {
  const flow = defineFlow({
    name: 'diamond',
    nodes: [
      { id: 'a', run: () => 1 },
      { id: 'b', deps: ['a'], run: () => 2 },
      { id: 'c', deps: ['a'], run: () => 3 },
      { id: 'd', deps: ['b', 'c'], run: () => 4 },
    ],
  });
  const graph = validateFlow(flow);
  assert.deepEqual(graph.order, ['a', 'b', 'c', 'd']);
  assert.deepEqual(graph.dependents.get('a'), ['b', 'c']);
  assert.equal(graph.nodes.get('b').deps[0], 'a');
});

test('defineFlow fills defaults and deduplicates deps', () => {
  const flow = defineFlow({ nodes: [{ id: 'x', agent: 'a', deps: ['y', 'y'] }, { id: 'y', agent: 'b' }] });
  assert.equal(flow.name, 'flow');
  assert.equal(flow.version, 1);
  assert.deepEqual(flow.agents, {});
  assert.deepEqual(flow.nodes[0].deps, ['y', 'y']); // defineFlow does not mutate; validateFlow dedupes
  const graph = validateFlow(flow);
  assert.deepEqual(graph.nodes.get('x').deps, ['y']);
});

test('rejects empty or malformed flows', () => {
  assert.throws(() => validateFlow(null), GraphError);
  assert.throws(() => validateFlow({ nodes: [] }), /at least one node/);
  assert.throws(() => validateFlow({ nodes: [{ run: () => 1 }] }), /string "id"/);
  assert.throws(() => validateFlow({ nodes: [{ id: 'a' }] }), /needs either an "agent"/);
  assert.throws(() => validateFlow({ nodes: [{ id: 'a', run: () => 1 }, { id: 'a', run: () => 1 }] }), /Duplicate node id/);
});

test('rejects unknown, self, and cyclic dependencies', () => {
  assert.throws(
    () => validateFlow({ nodes: [{ id: 'a', deps: ['nope'], run: () => 1 }] }),
    /unknown node "nope"/,
  );
  assert.throws(
    () => validateFlow({ nodes: [{ id: 'a', deps: ['a'], run: () => 1 }] }),
    /depends on itself/,
  );
  assert.throws(
    () =>
      validateFlow({
        nodes: [
          { id: 'a', deps: ['c'], run: () => 1 },
          { id: 'b', deps: ['a'], run: () => 1 },
          { id: 'c', deps: ['b'], run: () => 1 },
        ],
      }),
    /dependency cycle involving: a, b, c/,
  );
  assert.throws(() => validateFlow({ nodes: [{ id: 'a', deps: 'b', run: () => 1 }] }), /not an array/);
});
