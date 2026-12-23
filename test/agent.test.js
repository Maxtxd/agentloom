import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defineFlow,
  runFlow,
  runAgentLoop,
  MockProvider,
  ToolRegistry,
  defineTool,
  Budget,
  BudgetExceededError,
  ToolError,
  AbortError,
  Tracer,
  MaxStepsError,
} from '../src/index.js';

function echoTools(calls) {
  return new ToolRegistry([
    defineTool({
      name: 'echo',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      execute({ text }) {
        calls.push(text);
        return `echo:${text}`;
      },
    }),
    defineTool({
      name: 'explode',
      execute() {
        throw new Error('tool exploded');
      },
    }),
  ]);
}

test('runAgentLoop executes tool calls and returns the final answer', async () => {
  const calls = [];
  const provider = new MockProvider({
    responses: [
      { text: 'calling echo', toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'hi' } }] },
      'final answer',
    ],
  });
  const tracer = new Tracer();
  const run = tracer.start({ name: 'run' });
  const result = await runAgentLoop({
    agentName: 'worker',
    model: 'mock-1',
    provider,
    system: 'sys',
    prompt: 'say hi',
    tools: echoTools(calls),
    tracer,
    parentSpan: run,
  });

  assert.deepEqual(calls, ['hi']);
  assert.equal(result.text, 'final answer');
  assert.equal(result.steps, 2);
  assert.equal(result.toolCalls, 1);
  assert.equal(result.messages.length, 4);
  assert.equal(result.messages[1].toolCalls[0].name, 'echo');
  assert.equal(result.messages[2].role, 'tool');
  assert.equal(result.messages[2].toolCallId, 'c1');
  assert.equal(result.messages[2].content, 'echo:hi');
  assert.ok(result.usage.inputTokens > 0 && result.usage.outputTokens > 0);

  // Provider received the tool definitions and the growing transcript.
  assert.equal(provider.calls[0].tools[0].name, 'echo');
  assert.equal(provider.calls[1].messages.length, 3);

  const spanNames = tracer.toJSON().map((span) => span.name);
  assert.deepEqual(spanNames, ['run', 'worker:step-1', 'tool:echo', 'worker:step-2']);
  const toolSpan = tracer.toJSON()[2];
  assert.equal(toolSpan.parentId, tracer.toJSON()[1].id);
});

test('tool errors are handed back to the model instead of ending the loop', async () => {
  const calls = [];
  const provider = new MockProvider({
    responses: [
      {
        toolCalls: [
          { id: 'c1', name: 'echo', args: {} }, // invalid: missing text
          { id: 'c2', name: 'missing_tool', args: {} },
          { id: 'c3', name: 'explode', args: {} },
        ],
      },
      'recovered',
    ],
  });
  const result = await runAgentLoop({
    agentName: 'worker',
    provider,
    prompt: 'go',
    tools: echoTools(calls),
  });
  assert.equal(result.text, 'recovered');
  const toolMessages = result.messages.filter((message) => message.role === 'tool');
  assert.equal(toolMessages.length, 3);
  assert.match(toolMessages[0].content, /^Error: Invalid arguments for tool "echo"/);
  assert.equal(toolMessages[0].isError, true);
  assert.match(toolMessages[1].content, /Unknown tool "missing_tool"/);
  assert.match(toolMessages[2].content, /tool exploded/);
});

test('runAgentLoop stops on budget exceeded and abort signals', async () => {
  const provider = new MockProvider({ responses: ['never reached'] });
  const exceeded = new Budget({ maxTokens: 5 });
  try {
    exceeded.addUsage({ inputTokens: 10 });
  } catch {
    // budget is now over its limit
  }
  await assert.rejects(
    runAgentLoop({ agentName: 'w', provider, prompt: 'x', tools: new ToolRegistry(), budget: exceeded }),
    BudgetExceededError,
  );
  assert.equal(provider.calls.length, 0);

  const controller = new AbortController();
  controller.abort(new AbortError('stop now'));
  const provider2 = new MockProvider({ responses: ['never'] });
  await assert.rejects(
    runAgentLoop({ agentName: 'w', provider: provider2, prompt: 'x', tools: new ToolRegistry(), signal: controller.signal }),
    (error) => error instanceof AbortError,
  );
  assert.equal(provider2.calls.length, 0);
});

test('a tool throwing BudgetExceededError stops the loop', async () => {
  const budget = new Budget({ maxTokens: 1000 });
  const provider = new MockProvider({
    responses: [{ toolCalls: [{ id: 'c1', name: 'spend', args: {} }] }, 'unreachable'],
  });
  const tools = new ToolRegistry([
    defineTool({
      name: 'spend',
      execute() {
        budget.addUsage({ inputTokens: 5000 });
        return 'ok';
      },
    }),
  ]);
  await assert.rejects(
    runAgentLoop({ agentName: 'w', provider, prompt: 'x', tools, budget }),
    BudgetExceededError,
  );
  assert.equal(provider.calls.length, 1);
});

test('runAgentLoop enforces maxSteps (error or return mode)', async () => {
  const looping = () =>
    new MockProvider({
      responses: [
        { toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'a' } }] },
        { toolCalls: [{ id: 'c2', name: 'echo', args: { text: 'b' } }] },
      ],
    });

  await assert.rejects(
    runAgentLoop({ agentName: 'w', provider: looping(), prompt: 'go', tools: echoTools([]), maxSteps: 2 }),
    MaxStepsError,
  );

  const returned = await runAgentLoop({
    agentName: 'w',
    provider: looping(),
    prompt: 'go',
    tools: echoTools([]),
    maxSteps: 2,
    onMaxSteps: 'return',
  });
  assert.equal(returned.steps, 2);
  assert.equal(returned.toolCalls, 2);
});

test('provider errors propagate out of runAgentLoop', async () => {
  const provider = new MockProvider({ responses: [{ throw: new Error('provider down') }] });
  await assert.rejects(
    runAgentLoop({ agentName: 'w', provider, prompt: 'go', tools: new ToolRegistry() }),
    /provider down/,
  );
});

test('subagent tool delegates to another agent and nests its spans', async () => {
  const provider = new MockProvider({
    handler(request) {
      const last = request.messages[request.messages.length - 1];
      if (request.agentName === 'lead') {
        if (last.role === 'user') {
          return {
            toolCalls: [
              { id: 'sub1', name: 'subagent', args: { agent: 'specialist', prompt: 'answer narrowly' } },
            ],
          };
        }
        return `lead got: ${last.content}`;
      }
      if (request.agentName === 'specialist') return 'specialist answer';
      return 'unexpected';
    },
  });
  const flow = defineFlow({
    name: 'delegation',
    agents: {
      lead: { provider: 'mock', model: 'mock-1', system: 'lead', tools: ['subagent'], maxSteps: 3 },
      specialist: { provider: 'mock', model: 'mock-1', system: 'spec', maxSteps: 1 },
    },
    nodes: [{ id: 'root', agent: 'lead', prompt: 'delegate this' }],
  });
  const result = await runFlow(flow, { provider });
  assert.equal(result.status, 'ok');
  assert.match(result.results.root.text, /lead got: .*specialist answer/);
  assert.equal(result.results.root.steps, 2);

  const spans = result.trace;
  const toolSpan = spans.find((span) => span.name === 'tool:subagent');
  const specialistSpan = spans.find((span) => span.name === 'specialist:step-1');
  assert.ok(toolSpan, 'tool:subagent span exists');
  assert.ok(specialistSpan, 'specialist span exists');
  assert.equal(specialistSpan.parentId, toolSpan.id);
  assert.equal(toolSpan.kind, 'tool');

  // Usage includes the subagent's tokens.
  const specCall = provider.calls.find((call) => call.agentName === 'specialist');
  assert.ok(specCall);
  assert.ok(
    result.usage.totalTokens > result.results.root.usage.totalTokens,
    'run usage should exceed the lead agent usage because the specialist also spent tokens',
  );
});

test('subagent depth limit removes the tool and blocks deep spawns', async () => {
  const provider = new MockProvider({
    handler(request) {
      const last = request.messages[request.messages.length - 1];
      if (request.agentName === 'lead') {
        if (last.role === 'user') {
          return {
            toolCalls: [
              { id: 'sub1', name: 'subagent', args: { agent: 'specialist', prompt: 'try to go deeper' } },
            ],
          };
        }
        return `lead saw: ${last.content}`;
      }
      // specialist tries to delegate at depth 1; with maxDepth 1 it has no subagent tool.
      if (last.role === 'user') {
        return {
          toolCalls: [{ id: 'sub2', name: 'subagent', args: { agent: 'lead', prompt: 'go deeper' } }],
        };
      }
      return `specialist saw: ${last.content}`;
    },
  });
  const flow = defineFlow({
    name: 'depth',
    agents: {
      lead: { provider: 'mock', tools: ['subagent'], maxSteps: 3 },
      specialist: { provider: 'mock', maxSteps: 3 },
    },
    nodes: [{ id: 'root', agent: 'lead', prompt: 'go' }],
  });
  const result = await runFlow(flow, { provider, maxDepth: 1 });
  assert.equal(result.status, 'ok');
  assert.match(result.results.root.text, /specialist saw: Error: Unknown tool/);
  assert.match(result.results.root.text, /subagent/);
  const specCall = provider.calls.find((call) => call.agentName === 'specialist');
  assert.equal(specCall.tools, undefined, 'depth-1 agent gets no subagent tool definition');

  // Depth 3 allows lead(0) -> specialist(1) -> lead(2) -> specialist(3).
  // The model only asks to delegate while the subagent tool is offered.
  const provider2 = new MockProvider({
    handler(request) {
      const last = request.messages[request.messages.length - 1];
      const canDelegate = Boolean(request.tools?.some((tool) => tool.name === 'subagent'));
      if (!canDelegate) return `bottom:${request.agentName}`;
      if (last.role === 'user' || last.role === 'tool') {
        const target = request.agentName === 'lead' ? 'specialist' : 'lead';
        if (last.role === 'tool' && request.agentName === 'specialist') {
          // specialist's final answer after its child returned
          return `spec final: ${last.content}`;
        }
        if (last.role === 'tool' && request.agentName === 'lead') {
          return `lead final: ${last.content}`;
        }
        return {
          toolCalls: [{ id: `s-${request.agentName}`, name: 'subagent', args: { agent: target, prompt: 'deeper' } }],
        };
      }
      return 'unreachable';
    },
  });
  const deep = await runFlow(flow, { provider: provider2, maxDepth: 3, maxSpawns: 5 });
  assert.equal(deep.status, 'ok');
  assert.match(deep.results.root.text, /lead final: .*spec final: .*bottom:specialist/);
  const names = deep.trace.map((span) => span.name);
  assert.equal(names.filter((name) => name === 'tool:subagent').length, 3);
});

test('maxSpawns caps delegation and surfaces the error to the model', async () => {
  const provider = new MockProvider({
    handler(request) {
      const last = request.messages[request.messages.length - 1];
      if (request.agentName === 'lead' && last.role === 'user') {
        return {
          toolCalls: [
            { id: 's1', name: 'subagent', args: { agent: 'specialist', prompt: 'one' } },
            { id: 's2', name: 'subagent', args: { agent: 'specialist', prompt: 'two' } },
          ],
        };
      }
      if (request.agentName === 'lead') return `lead saw: ${last.content}`;
      return 'spec ok';
    },
  });
  const flow = defineFlow({
    name: 'spawn-cap',
    agents: {
      lead: { provider: 'mock', tools: ['subagent'], maxSteps: 3 },
      specialist: { provider: 'mock', maxSteps: 1 },
    },
    nodes: [{ id: 'root', agent: 'lead', prompt: 'go' }],
  });
  const result = await runFlow(flow, { provider, maxSpawns: 1 });
  assert.equal(result.status, 'ok');
  assert.match(result.results.root.text, /Subagent spawn limit \(1\) exceeded/);
});

test('node run functions can spawn programmatically, bounded by maxSpawns', async () => {
  const provider = new MockProvider({
    handler: (request) => (request.agentName === 'helper' ? 'helped' : 'other'),
  });
  const flow = defineFlow({
    agents: { helper: { provider: 'mock', maxSteps: 1 } },
    nodes: [
      {
        id: 'orchestrate',
        run: async ({ spawn }) => {
          const one = await spawn('helper', 'do work');
          return { answer: one.text, steps: one.steps };
        },
      },
    ],
  });
  const result = await runFlow(flow, { provider });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.results.orchestrate, { answer: 'helped', steps: 1 });
  const nodeSpan = result.trace.find((span) => span.name === 'orchestrate');
  const helperSpan = result.trace.find((span) => span.name === 'helper:step-1');
  assert.equal(helperSpan.parentId, nodeSpan.id);

  const greedy = defineFlow({
    agents: { helper: { provider: 'mock', maxSteps: 1 } },
    nodes: [
      {
        id: 'greedy',
        run: async ({ spawn }) => {
          await spawn('helper', 'one');
          return spawn('helper', 'two');
        },
      },
    ],
  });
  const capped = await runFlow(greedy, { provider, maxSpawns: 1 });
  assert.equal(capped.status, 'failed');
  assert.equal(capped.errors[0].error.code, 'E_TOOL');
  assert.match(capped.errors[0].error.message, /Subagent spawn limit \(1\) exceeded/);
});

test('agent configuration errors fail with clear codes', async () => {
  const ghost = defineFlow({
    agents: {},
    nodes: [{ id: 'n', agent: 'ghost', prompt: 'hi' }],
  });
  const missingAgent = await runFlow(ghost, { provider: new MockProvider() });
  assert.equal(missingAgent.status, 'failed');
  assert.equal(missingAgent.errors[0].error.code, 'E_AGENT');
  assert.match(missingAgent.errors[0].error.message, /Unknown agent "ghost"/);

  const noKey = defineFlow({
    agents: { w: { provider: 'openai', model: 'gpt-4.1-mini', maxSteps: 1 } },
    nodes: [{ id: 'n', agent: 'w', prompt: 'hi' }],
  });
  const missingProvider = await runFlow(noKey, {});
  assert.equal(missingProvider.status, 'failed');
  assert.equal(missingProvider.errors[0].error.code, 'E_AGENT_CONFIG');
  assert.match(missingProvider.errors[0].error.message, /wants provider "openai"/);

  const badTool = defineFlow({
    agents: { w: { provider: 'mock', tools: ['ghost_tool'], maxSteps: 1 } },
    nodes: [{ id: 'n', agent: 'w', prompt: 'hi' }],
  });
  const missingTool = await runFlow(badTool, { provider: new MockProvider() });
  assert.equal(missingTool.status, 'failed');
  assert.equal(missingTool.errors[0].error.code, 'E_AGENT_CONFIG');
  assert.match(missingTool.errors[0].error.message, /unknown tool "ghost_tool"/);
});

test('agent without a provider field uses the fallback provider', async () => {
  const flow = defineFlow({
    agents: { w: { maxSteps: 1 } },
    nodes: [{ id: 'n', agent: 'w', prompt: 'hello' }],
  });
  const result = await runFlow(flow, { provider: new MockProvider() });
  assert.equal(result.status, 'ok');
  assert.match(result.results.n.text, /\[mock:w\] hello/);
});
