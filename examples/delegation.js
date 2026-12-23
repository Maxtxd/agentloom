import { defineFlow, runFlow, MockProvider, renderSpans } from '../src/index.js';

/**
 * Shows bounded subagent delegation:
 *   node: lead -> tool call "subagent" -> specialist -> answer back to lead
 *
 *   node examples/delegation.js
 */

const provider = new MockProvider({
  handler(request) {
    const last = request.messages[request.messages.length - 1];

    if (request.agentName === 'lead') {
      if (last.role === 'user') {
        return {
          text: 'Delegating the calculation before answering.',
          toolCalls: [
            {
              id: 'call_specialist',
              name: 'subagent',
              args: { agent: 'specialist', prompt: 'Compute 6 * 7 and justify the answer in one sentence.' },
            },
          ],
        };
      }
      return { text: `Lead's final answer, using the specialist: ${last.content}` };
    }

    if (request.agentName === 'specialist') {
      return { text: '6 * 7 = 42, because six groups of seven add up to forty-two.' };
    }

    return { text: 'ok' };
  },
});

const flow = defineFlow({
  name: 'delegation-demo',
  description: 'A lead agent delegates a narrow question to a specialist subagent.',
  agents: {
    lead: { provider: 'mock', model: 'mock-1', system: 'Coordinate and answer.', tools: ['subagent'], maxSteps: 3 },
    specialist: { provider: 'mock', model: 'mock-1', system: 'Answer narrowly.', maxSteps: 1 },
  },
  nodes: [{ id: 'answer', agent: 'lead', prompt: 'What is 6 * 7? Delegate the arithmetic.' }],
});

const result = await runFlow(flow, {
  provider,
  maxDepth: 2,
  maxSpawns: 4,
  journalPath: '.agentloom/delegation-demo.jsonl',
});

console.log(renderSpans(result.trace));
console.log('');
console.log(result.results.answer.text);
if (result.status !== 'ok') process.exitCode = 1;
