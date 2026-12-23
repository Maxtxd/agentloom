import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineFlow, runFlow, MockProvider, fsTools, renderSpans } from '../src/index.js';

/**
 * End-to-end demo with no API keys and no network:
 *   node examples/mock-pipeline.js
 *
 * The researcher calls the real read_file tool on this package's manifest,
 * then the critic and writer run as separate DAG nodes. Because the mock
 * responses are deterministic, this doubles as a smoke test.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const provider = new MockProvider({
  handler(request) {
    const last = request.messages[request.messages.length - 1];

    if (request.agentName === 'researcher') {
      if (last.role === 'user') {
        return {
          text: 'I will inspect the package manifest first.',
          toolCalls: [{ id: 'call_read_manifest', name: 'read_file', args: { path: 'package.json' } }],
        };
      }
      const pkg = JSON.parse(last.content);
      return {
        text: `agentloom v${pkg.version}: ${pkg.description} Dependencies: none (${JSON.stringify(pkg.dependencies ?? {})}).`,
      };
    }

    if (request.agentName === 'critic') {
      return {
        text: 'Review: the summary is accurate but should name the failure modes the journal protects against.',
      };
    }

    if (request.agentName === 'writer') {
      return {
        text:
          'Agentloom is a zero-dependency orchestrator for swarms of LLM subagents.\n' +
          'It runs a dependency-ordered DAG, caps parallel work, tracks token and time budgets,\n' +
          'retries failed nodes, bounds recursive subagent delegation, and writes an append-only\n' +
          'journal so an interrupted run can resume from completed nodes instead of starting over.',
      };
    }

    return { text: 'ok' };
  },
});

const flow = defineFlow({
  name: 'mock-demo',
  description: 'Researcher reads the manifest, critic reviews, writer produces the blurb.',
  agents: {
    researcher: {
      provider: 'mock',
      model: 'mock-1',
      system: 'Summarise the project manifest.',
      tools: ['read_file'],
      maxSteps: 3,
    },
    critic: { provider: 'mock', model: 'mock-1', system: 'Critique the draft.', maxSteps: 1 },
    writer: { provider: 'mock', model: 'mock-1', system: 'Write the final blurb.', maxSteps: 1 },
  },
  nodes: [
    { id: 'research', agent: 'researcher', prompt: 'Read package.json and summarise the project.' },
    {
      id: 'critique',
      agent: 'critic',
      deps: ['research'],
      prompt: ({ results }) => `Critique this draft:\n${results.research.text}`,
    },
    {
      id: 'final',
      agent: 'writer',
      deps: ['research', 'critique'],
      prompt: ({ results }) => `Draft:\n${results.research.text}\n\nCritique:\n${results.critique.text}`,
    },
  ],
});

const result = await runFlow(flow, {
  input: {},
  tools: fsTools({ root: repoRoot }),
  provider,
  concurrency: 2,
  journalPath: path.join(repoRoot, '.agentloom', 'demo.jsonl'),
});

console.log(renderSpans(result.trace));
console.log('');
console.log('--- final ---');
console.log(result.results.final.text);
console.log('');
console.log(`status=${result.status} tokens=${result.usage.totalTokens} journal=${result.journalPath}`);

if (result.status !== 'ok') process.exitCode = 1;
