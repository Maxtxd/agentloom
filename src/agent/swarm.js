import { AgentloomError, GraphError, ToolError } from '../core/errors.js';
import { ToolRegistry } from '../tools/tool.js';
import { runAgentLoop } from './agent.js';

/**
 * Owns the agent registry, provider resolution, per-agent tool selection, and
 * bounded subagent spawning for one run.
 *
 * Bounds:
 *   - maxDepth: root node agents are depth 0; each subagent adds 1.
 *   - maxSpawns: total subagent delegations allowed for one node tree.
 */
export function createSwarm({
  agentDefs = {},
  providers = {},
  fallbackProvider = undefined,
  baseTools = new ToolRegistry(),
  tracer,
  budget,
  maxDepth = 3,
  maxSpawns = 16,
  defaultMaxSteps = 8,
  maxToolResultBytes = 65_536,
  onMaxSteps = 'error',
}) {
  const agents = {};
  for (const [name, raw] of Object.entries(agentDefs)) {
    if (!raw || typeof raw !== 'object') {
      throw new AgentloomError(`Agent "${name}" must be a config object`, { code: 'E_AGENT_CONFIG' });
    }
    agents[name] = {
      name,
      provider: raw.provider,
      model: raw.model,
      system: raw.system ?? '',
      tools: raw.tools,
      maxSteps: raw.maxSteps ?? defaultMaxSteps,
      temperature: raw.temperature,
      canSpawn: raw.canSpawn !== false,
    };
  }
  const agentNames = Object.keys(agents);

  function getAgent(name) {
    const def = agents[name];
    if (!def) {
      throw new AgentloomError(
        `Unknown agent "${name}". Defined agents: ${agentNames.length > 0 ? agentNames.join(', ') : '(none)'}`,
        { code: 'E_AGENT' },
      );
    }
    let provider;
    if (def.provider) {
      provider = providers[def.provider] ?? fallbackProvider;
      if (!provider) {
        throw new AgentloomError(
          `Agent "${name}" wants provider "${def.provider}" but no such provider is configured. ` +
            `Set ${def.provider === 'openai' ? 'OPENAI_API_KEY' : def.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : `providers.${def.provider}`} or pass a fallback provider.`,
          { code: 'E_AGENT_CONFIG' },
        );
      }
    } else {
      provider = fallbackProvider;
      if (!provider) {
        throw new AgentloomError(
          `Agent "${name}" has no "provider" and no default provider was supplied`,
          { code: 'E_AGENT_CONFIG' },
        );
      }
    }
    return { def, provider };
  }

  function buildTools(def, { depth, spawns }) {
    const registry = new ToolRegistry();
    const requested = def.tools === undefined ? baseTools.names() : def.tools;
    if (!Array.isArray(requested)) {
      throw new AgentloomError(`Agent "${def.name}": "tools" must be an array of tool names`, {
        code: 'E_AGENT_CONFIG',
      });
    }
    for (const toolName of requested) {
      if (toolName === 'subagent') continue; // added below under depth/canSpawn control
      if (!baseTools.has(toolName)) {
        throw new AgentloomError(
          `Agent "${def.name}" requests unknown tool "${toolName}". Available tools: ${baseTools.names().join(', ') || '(none)'}`,
          { code: 'E_AGENT_CONFIG' },
        );
      }
      registry.add(baseTools.get(toolName));
    }

    // `tools: undefined` opts into every base tool plus delegation; an explicit
    // list only gets subagent when it names it. `tools: []` is a pure leaf.
    const wantsSubagent = def.tools === undefined || def.tools.includes('subagent');
    if (def.canSpawn && wantsSubagent && depth < maxDepth && agentNames.length > 0) {
      registry.add({
        name: 'subagent',
        description:
          `Delegate a self-contained task to one of the available agents (${agentNames.join(', ')}). ` +
          'The subagent runs to completion in its own context and returns its final answer. ' +
          'It cannot see this conversation, so the prompt must include every fact it needs.',
        parameters: {
          type: 'object',
          properties: {
            agent: { type: 'string', enum: agentNames },
            prompt: { type: 'string', minLength: 1 },
          },
          required: ['agent', 'prompt'],
          additionalProperties: false,
        },
        execute: async (args, toolCtx = {}) => {
          spawns.count += 1;
          if (spawns.count > maxSpawns) {
            throw new ToolError(`Subagent spawn limit (${maxSpawns}) exceeded`);
          }
          const child = await runChild({
            agentName: args.agent,
            prompt: args.prompt,
            depth: depth + 1,
            signal: toolCtx.signal,
            parentSpan: toolCtx.span ?? null,
            spawns,
          });
          return { agent: args.agent, text: child.text, usage: child.usage, steps: child.steps };
        },
      });
    }
    return registry;
  }

  async function runChild({ agentName, prompt, depth = 0, signal, parentSpan = null, spawns }) {
    if (depth > maxDepth) {
      throw new ToolError(`Subagent depth limit (${maxDepth}) exceeded`);
    }
    const { def, provider } = getAgent(agentName);
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      throw new GraphError(`Agent "${agentName}" needs a non-empty prompt`);
    }
    const tools = buildTools(def, { depth, spawns: spawns ?? { count: 0 } });
    return await runAgentLoop({
      agentName,
      model: def.model ?? provider.model ?? null,
      provider,
      system: def.system,
      prompt,
      tools,
      maxSteps: def.maxSteps,
      temperature: def.temperature,
      budget,
      signal,
      tracer,
      parentSpan,
      maxToolResultBytes,
      onMaxSteps,
    });
  }

  return {
    agentNames,
    getAgent,
    runChild,
  };
}
