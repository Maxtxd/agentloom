import { validateFlow } from './core/graph.js';
import { GraphError } from './core/errors.js';

/**
 * Normalise and validate a flow definition. Throws GraphError early so a bad
 * flow never reaches the scheduler.
 */
export function defineFlow(definition) {
  if (!definition || typeof definition !== 'object') {
    throw new GraphError('defineFlow expects a flow object');
  }
  const flow = {
    name: definition.name ?? 'flow',
    description: definition.description ?? '',
    version: definition.version ?? 1,
    agents: definition.agents ?? {},
    nodes: (definition.nodes ?? []).map((node) => ({ deps: [], ...node })),
  };
  validateFlow(flow);
  return flow;
}
