import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  defineFlow,
  runFlow,
  MockProvider,
  Journal,
  spansFromRecords,
  renderSpans,
  validateFlow,
} from '../src/index.js';
import researchFlow from '../flows/research.js';
import codeReviewFlow from '../flows/code-review.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const binPath = path.join(repoRoot, 'src', 'cli', 'bin.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentloom-it-'));
}

function runCli(args, { env = {}, cwd = repoRoot } = {}) {
  return spawnSync(process.execPath, [binPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', OLLAMA_HOST: '', ...env },
  });
}

test('bundled flows are valid', () => {
  assert.equal(researchFlow.name, 'research');
  assert.deepEqual(validateFlow(researchFlow).order, ['plan', 'landscape', 'risks', 'brief']);
  assert.equal(codeReviewFlow.name, 'code-review');
  assert.deepEqual(validateFlow(codeReviewFlow).order, ['security_review', 'maintainability_review', 'final_review']);
});

test('research flow runs end to end in parallel with a mock provider', async () => {
  const journalPath = path.join(tempDir(), 'research.jsonl');
  const provider = new MockProvider();
  const result = await runFlow(researchFlow, {
    input: { topic: 'agent memory', audience: 'maintainers' },
    provider,
    concurrency: 2,
    journalPath,
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.nodeStatus, { plan: 'ok', landscape: 'ok', risks: 'ok', brief: 'ok' });
  assert.match(result.results.plan.text, /Topic: agent memory/);

  // Both researchers saw the plan text and are siblings with the same parent span.
  const landscapeCall = provider.calls.find((call) => call.messages[0].content.includes('## Landscape') === false && call.agentName === 'researcher' && call.messages[0].content.includes('Angle: state of the art'));
  const risksCall = provider.calls.find((call) => call.agentName === 'researcher' && call.messages[0].content.includes('Angle: risks'));
  assert.ok(landscapeCall && risksCall);
  assert.match(landscapeCall.messages[0].content, /Research questions:\n\[mock:planner\]/);
  assert.deepEqual(landscapeCall.tools.map((tool) => tool.name), ['subagent']);
  assert.deepEqual(risksCall.tools.map((tool) => tool.name), ['subagent']);
  const plannerCall = provider.calls.find((call) => call.agentName === 'planner');
  assert.equal(plannerCall.tools, undefined, 'agents without tools get no tool definitions');

  const briefCall = provider.calls.find((call) => call.agentName === 'writer');
  assert.match(briefCall.messages[0].content, /Landscape notes/);
  assert.match(briefCall.messages[0].content, /Risks notes/);
  assert.match(briefCall.messages[0].content, /Write the final brief/);

  const writerSpan = result.trace.find((span) => span.name === 'brief');
  const landscapeSpan = result.trace.find((span) => span.name === 'landscape');
  const risksSpan = result.trace.find((span) => span.name === 'risks');
  const planSpan = result.trace.find((span) => span.name === 'plan');
  assert.equal(landscapeSpan.parentId, planSpan.parentId);
  assert.equal(risksSpan.parentId, planSpan.parentId);
  assert.equal(writerSpan.parentId, planSpan.parentId);

  // Journal on disk can be read back and rendered.
  const records = Journal.read(journalPath);
  const spans = spansFromRecords(records);
  const rendered = renderSpans(spans);
  assert.match(rendered, /research \[ok\]/);
  assert.match(rendered, /brief \[ok\]/);
  assert.ok(records.some((record) => record.type === 'run_end' && record.status === 'ok'));
});

test('a flow with parallel fan-out and delegation exercises every feature together', async () => {
  let counter = 0;
  const provider = new MockProvider({
    handler(request) {
      const last = request.messages[request.messages.length - 1];
      if (request.agentName === 'worker') {
        if (last.role === 'user') {
          counter += 1;
          return {
            toolCalls: [
              { id: `s${counter}`, name: 'subagent', args: { agent: 'leaf', prompt: `leaf work ${last.content}` } },
            ],
          };
        }
        const leaf = JSON.parse(last.content);
        return `worker done: ${leaf.text}`;
      }
      if (request.agentName === 'leaf') return `leaf answer for: ${last.content}`;
      if (request.agentName === 'reduce') {
        return `reduced: ${request.messages[0].content.includes('worker done')}`;
      }
      return 'unexpected';
    },
  });
  const flow = defineFlow({
    name: 'kitchen-sink',
    agents: {
      worker: { provider: 'mock', tools: ['subagent'], maxSteps: 3 },
      leaf: { provider: 'mock', maxSteps: 1 },
      reduce: { provider: 'mock', maxSteps: 1 },
    },
    nodes: [
      { id: 'w1', agent: 'worker', prompt: 'first task' },
      { id: 'w2', agent: 'worker', prompt: 'second task' },
      {
        id: 'join',
        agent: 'reduce',
        deps: ['w1', 'w2'],
        prompt: ({ results }) => `${results.w1.text} / ${results.w2.text}`,
      },
    ],
  });
  const result = await runFlow(flow, { provider, concurrency: 2, maxDepth: 2, maxSpawns: 4 });
  assert.equal(result.status, 'ok');
  assert.equal(result.results.w1.text, 'worker done: leaf answer for: leaf work first task');
  assert.equal(result.results.w2.text, 'worker done: leaf answer for: leaf work second task');
  assert.equal(result.results.join.text, 'reduced: true');
  assert.equal(result.trace.filter((span) => span.kind === 'tool' && span.name === 'tool:subagent').length, 2);
  assert.equal(result.trace.filter((span) => span.name === 'leaf:step-1').length, 2);
  assert.equal(result.journalPath, null); // no journalPath => nothing persisted to disk
});

test('CLI runs a bundled flow with --mock --json', () => {
  const dir = tempDir();
  const journalPath = path.join(dir, 'cli.jsonl');
  const cli = runCli(['run', 'flows/research.js', '--mock', '--json', '--quiet', '--input', 'topic=cli smoke', '--journal', journalPath]);
  assert.equal(cli.status, 0, cli.stderr);
  const result = JSON.parse(cli.stdout);
  assert.equal(result.status, 'ok');
  assert.equal(result.nodeStatus.plan, 'ok');
  assert.equal(result.nodeStatus.brief, 'ok');
  assert.match(result.results.plan.text, /\[mock:planner\] Topic: cli smoke/);
  assert.match(result.results.brief.text, /\[mock:writer\]/);
  assert.equal(result.journalPath, journalPath);
  assert.ok(fs.existsSync(journalPath));
  assert.ok(result.trace.length > 5);
});

test('CLI progress mode prints status and sink output', () => {
  const dir = tempDir();
  const journalPath = path.join(dir, 'progress.jsonl');
  const cli = runCli(['run', 'flows/code-review.js', '--mock', '--input', 'path=src/index.js', '--journal', journalPath]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /\[start\] security_review/);
  assert.match(cli.stdout, /\[ok\]\s+brief|\[ok\]\s+final_review/);
  assert.match(cli.stdout, /status=ok/);
  assert.match(cli.stdout, /--- final_review ---/);
  assert.match(cli.stdout, /\[mock:lead\]/);
});

test('CLI trace renders a journal written by a previous run', () => {
  const dir = tempDir();
  const journalPath = path.join(dir, 'trace.jsonl');
  const run = runCli(['run', 'flows/research.js', '--mock', '--quiet', '--journal', journalPath]);
  assert.equal(run.status, 0, run.stderr);
  const trace = runCli(['trace', journalPath]);
  assert.equal(trace.status, 0, trace.stderr);
  assert.match(trace.stdout, /research \[ok\]/);
  assert.match(trace.stdout, /brief \[ok\]/);
  assert.match(trace.stdout, /researcher:step-1 \[ok\]/);
  assert.match(trace.stdout, /status=ok/);

  const asJson = runCli(['trace', journalPath, '--json']);
  assert.equal(asJson.status, 0);
  const spans = JSON.parse(asJson.stdout);
  assert.ok(Array.isArray(spans) && spans.length >= 8);
  assert.equal(spans[0].kind, 'run');
});

test('CLI prints its version and help', () => {
  const version = runCli(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), '1.1.0');
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /run <flow\.js\|name>/);
  assert.match(help.stdout, /ask <prompt>/);
  assert.match(help.stdout, /agentloom demo/);
  assert.match(help.stdout, /--mock/);
});

test('CLI validate reports the topological order', () => {
  const cli = runCli(['validate', 'flows/research.js']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /valid: research \(4 nodes\)/);
  assert.match(cli.stdout, /order: plan -> landscape -> risks -> brief/);
});

test('CLI tolerates bad flags and missing files with exit code 2', () => {
  const badFlag = runCli(['run', 'flows/research.js', '--concurrency', 'zero']);
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /--concurrency expects/);

  const missing = runCli(['run', 'flows/nope.js']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Flow file not found/);

  const missingInput = runCli(['run', 'flows/research.js', '--input', 'oops']);
  assert.equal(missingInput.status, 2);
  assert.match(missingInput.stderr, /--input expects key=value/);

  const unknown = runCli(['dance']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown command "dance"/);
});

test('CLI falls back to mock mode with a notice when no key is set', () => {
  const dir = tempDir();
  const cli = runCli(['run', 'flows/research.js', '--journal', path.join(dir, 'nokey.jsonl')]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /\[provider\] no API key found/);
  assert.match(cli.stdout, /status=ok/);
  assert.match(cli.stdout, /provider=mock/);
});

test('CLI errors clearly when an explicitly forced provider has no key', () => {
  const cli = runCli(['run', 'research', '--provider', 'openai', '--quiet']);
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /Provider "openai" needs OPENAI_API_KEY/);
});

test('CLI --resume reuses completed nodes and --input-file merges JSON', () => {
  const dir = tempDir();
  const inputFile = path.join(dir, 'input.json');
  fs.writeFileSync(inputFile, JSON.stringify({ topic: 'from file', audience: 'ops' }));
  const journalPath = path.join(dir, 'resume.jsonl');
  const mockFileFlow = path.join(dir, 'flow.mjs');
  // Flow whose second node fails unless a marker file exists, so the first
  // run records node_end for "first" and fails at "second".
  const marker = path.join(dir, 'marker.txt');
  fs.writeFileSync(
    mockFileFlow,
    `import { defineFlow } from ${JSON.stringify(new URL('../src/index.js', import.meta.url).href)};
import fs from 'node:fs';
export default defineFlow({
  name: 'resume-cli',
  agents: { w: { provider: 'mock', maxSteps: 1 } },
  nodes: [
    { id: 'first', agent: 'w', prompt: ({ input }) => 'first ' + input.topic, retries: 0 },
    { id: 'second', deps: ['first'], retries: 0, run: () => { if (!fs.existsSync(${JSON.stringify(marker)})) throw new Error('needs marker'); return 'second done'; } },
  ],
});
`,
  );

  const first = runCli(['run', mockFileFlow, '--mock', '--json', '--quiet', '--input-file', inputFile, '--journal', journalPath], { cwd: dir });
  assert.equal(first.status, 1);
  const firstResult = JSON.parse(first.stdout);
  assert.equal(firstResult.status, 'failed');
  assert.match(firstResult.results.first.text, /first from file/);

  fs.writeFileSync(marker, 'ok');
  const second = runCli(['run', mockFileFlow, '--mock', '--json', '--quiet', '--resume', '--journal', journalPath], { cwd: dir });
  assert.equal(second.status, 0, second.stderr);
  const secondResult = JSON.parse(second.stdout);
  assert.equal(secondResult.status, 'ok');
  assert.equal(secondResult.results.first.text, firstResult.results.first.text);
  assert.equal(secondResult.results.second, 'second done');
  assert.ok(Journal.read(journalPath).filter((record) => record.type === 'node_end' && record.nodeId === 'first').length === 1, 'first node ran once across both runs');
});
