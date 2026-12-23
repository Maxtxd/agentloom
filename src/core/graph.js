import { GraphError } from './errors.js';

/**
 * Validate a flow definition and return its normalised graph.
 *
 * Returns { nodes: Map<id, node>, order: id[], dependents: Map<id, id[]> }.
 * `order` is a deterministic topological order (definition order breaks ties).
 */
export function validateFlow(flow) {
  if (!flow || typeof flow !== 'object') {
    throw new GraphError('Flow must be an object');
  }
  if (!Array.isArray(flow.nodes) || flow.nodes.length === 0) {
    throw new GraphError('Flow needs at least one node');
  }

  const nodes = new Map();
  for (const raw of flow.nodes) {
    if (!raw || typeof raw !== 'object') {
      throw new GraphError('Every flow node must be an object');
    }
    if (typeof raw.id !== 'string' || raw.id.trim() === '') {
      throw new GraphError('Every node needs a non-empty string "id"');
    }
    if (nodes.has(raw.id)) {
      throw new GraphError(`Duplicate node id "${raw.id}"`);
    }
    if (typeof raw.run !== 'function' && typeof raw.agent !== 'string') {
      throw new GraphError(`Node "${raw.id}" needs either an "agent" name or a "run" function`);
    }
    const deps = raw.deps ?? [];
    if (!Array.isArray(deps)) {
      throw new GraphError(`Node "${raw.id}" has "deps" that is not an array`);
    }
    nodes.set(raw.id, { ...raw, deps: [...new Set(deps)] });
  }

  const dependents = new Map();
  for (const id of nodes.keys()) dependents.set(id, []);

  for (const node of nodes.values()) {
    for (const dep of node.deps) {
      if (dep === node.id) {
        throw new GraphError(`Node "${node.id}" depends on itself`);
      }
      if (!nodes.has(dep)) {
        throw new GraphError(`Node "${node.id}" depends on unknown node "${dep}"`);
      }
      dependents.get(dep).push(node.id);
    }
  }

  // Kahn's algorithm. Queue seeds follow definition order so results are stable.
  const indegree = new Map();
  for (const [id, node] of nodes) indegree.set(id, node.deps.length);
  const queue = [...nodes.keys()].filter((id) => indegree.get(id) === 0);
  const order = [];
  while (queue.length > 0) {
    const id = queue.shift();
    order.push(id);
    for (const dependent of dependents.get(id)) {
      indegree.set(dependent, indegree.get(dependent) - 1);
      if (indegree.get(dependent) === 0) queue.push(dependent);
    }
  }

  if (order.length !== nodes.size) {
    const inCycle = [...nodes.keys()].filter((id) => !order.includes(id));
    throw new GraphError(`Flow has a dependency cycle involving: ${inCycle.join(', ')}`);
  }

  return { nodes, order, dependents };
}
