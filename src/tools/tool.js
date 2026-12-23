import { ToolError } from '../core/errors.js';
import { validateArgs } from './validate.js';

/**
 * Define a tool the model can call.
 *
 * @param {object} definition
 * @param {string} definition.name
 * @param {string} [definition.description]
 * @param {object} [definition.parameters] JSON schema for the arguments
 * @param {(args: object, ctx: object) => any} definition.execute
 */
export function defineTool(definition) {
  if (!definition || typeof definition !== 'object') {
    throw new ToolError('defineTool expects an object');
  }
  if (typeof definition.name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(definition.name)) {
    throw new ToolError('Tool "name" must match /^[a-zA-Z0-9_-]+$/');
  }
  if (typeof definition.execute !== 'function') {
    throw new ToolError(`Tool "${definition.name}" needs an execute function`);
  }
  return {
    name: definition.name,
    description: definition.description ?? '',
    parameters: definition.parameters ?? { type: 'object', properties: {} },
    execute: definition.execute,
  };
}

export class ToolRegistry {
  constructor(tools = []) {
    this.tools = new Map();
    for (const tool of tools) this.add(tool);
  }

  add(tool) {
    if (!tool || typeof tool.name !== 'string') {
      throw new ToolError('Tool needs a string name');
    }
    if (this.tools.has(tool.name)) {
      throw new ToolError(`Duplicate tool "${tool.name}"`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  has(name) {
    return this.tools.has(name);
  }

  get(name) {
    const tool = this.tools.get(name);
    if (!tool) throw new ToolError(`Unknown tool "${name}"`);
    return tool;
  }

  names() {
    return [...this.tools.keys()];
  }

  definitions() {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  async execute(name, args, ctx = {}) {
    const tool = this.get(name);
    const error = validateArgs(tool.parameters, args ?? {});
    if (error) {
      throw new ToolError(`Invalid arguments for tool "${name}": ${error}`);
    }
    return await tool.execute(args ?? {}, ctx);
  }
}
