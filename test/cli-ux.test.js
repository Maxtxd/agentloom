import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderHtmlReport } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const binPath = path.join(repoRoot, 'src', 'cli', 'bin.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentloom-ux-'));
}

function runCli(args, { env = {}, cwd = repoRoot } = {}) {
  return spawnSync(process.execPath, [binPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', OLLAMA_HOST: '', ...env },
  });
}

test('ask runs one agent, prints stats to stderr, and leaves stdout clean', () => {
  const cli = runCli(['ask', 'what is a DAG?']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /\[mock:assistant\] what is a DAG\?/);
  assert.match(cli.stderr, /\[provider\] no API key found/);
  assert.match(cli.stderr, /\[ask\] provider=mock/);
});

test('ask --json returns text, usage, steps, provider and model', () => {
  const cli = runCli(['ask', 'hello', '--mock', '--json', '--system', 'Be terse.']);
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.match(parsed.text, /\[mock:assistant\] hello/);
  assert.equal(parsed.provider, 'mock');
  assert.equal(parsed.steps, 1);
  assert.ok(parsed.usage.totalTokens > 0);
});

test('ask validates tools and prints an HTML report with --report', () => {
  const dir = tempDir();
  const reportPath = path.join(dir, 'ask-report.html');
  const ok = runCli(['ask', 'read something', '--mock', '--tools', 'read_file,list_dir', '--quiet', '--report', reportPath]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(reportPath));
  const html = fs.readFileSync(reportPath, 'utf8');
  assert.match(html, /agentloom/);
  assert.match(html, /assistant:step-1/);

  const bad = runCli(['ask', 'x', '--tools', 'teleport']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Unknown tool "teleport"/);

  const missing = runCli(['ask']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Usage: agentloom ask/);
});

test('built-in flows run by name: council, research, code-review', () => {
  const dir = tempDir();
  const council = runCli(['run', 'council', '--mock', '--json', '--quiet', '-i', 'question=ship it?', '--journal', path.join(dir, 'council.jsonl')]);
  assert.equal(council.status, 0, council.stderr);
  const result = JSON.parse(council.stdout);
  assert.equal(result.flow, 'council');
  assert.equal(result.status, 'ok');
  assert.deepEqual(Object.keys(result.nodeStatus), ['optimist_case', 'skeptic_case', 'pragmatist_case', 'verdict']);

  const research = runCli(['run', 'research', '--mock', '--json', '--quiet', '--journal', path.join(dir, 'r.jsonl')]);
  assert.equal(research.status, 0, research.stderr);
  assert.equal(JSON.parse(research.stdout).status, 'ok');

  const review = runCli(['validate', 'code-review']);
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /order: security_review -> maintainability_review -> final_review/);
});

test('run --report writes an HTML trace report', () => {
  const dir = tempDir();
  const reportPath = path.join(dir, 'out', 'research.html');
  const cli = runCli(['run', 'research', '--mock', '--quiet', '--journal', path.join(dir, 'r.jsonl'), '--report', reportPath]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(fs.existsSync(reportPath));
  const html = fs.readFileSync(reportPath, 'utf8');
  assert.match(html, /research/);
  assert.match(html, /researcher:step-1/);
  assert.match(cli.stdout, /report=/);
});

test('trace --html writes the report with and without an explicit path', () => {
  const dir = tempDir();
  const journalPath = path.join(dir, 'trace.jsonl');
  const run = runCli(['run', 'research', '--mock', '--quiet', '--journal', journalPath]);
  assert.equal(run.status, 0, run.stderr);

  const implicit = runCli(['trace', journalPath, '--html']);
  assert.equal(implicit.status, 0, implicit.stderr);
  const autoPath = journalPath.replace(/\.jsonl$/i, '.html');
  assert.ok(fs.existsSync(autoPath));
  assert.match(fs.readFileSync(autoPath, 'utf8'), /brief/);

  const explicitPath = path.join(dir, 'custom.html');
  const explicit = runCli(['trace', journalPath, '--html', explicitPath]);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.match(explicit.stdout, new RegExp(`report=.*custom\\.html`));
  assert.ok(fs.existsSync(explicitPath));
});

test('demo runs offline, writes journal and HTML report, and prints a trace', () => {
  const dir = tempDir();
  const cli = runCli(['demo'], { cwd: dir });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /agentloom demo/);
  assert.match(cli.stdout, /TRACE/);
  assert.match(cli.stdout, /council \[ok\]/);
  assert.match(cli.stdout, /verdict \[ok\]/);
  assert.ok(fs.existsSync(path.join(dir, '.agentloom', 'demo.jsonl')));
  assert.ok(fs.existsSync(path.join(dir, '.agentloom', 'demo.html')));

  const asJson = runCli(['demo', '--json'], { cwd: dir });
  assert.equal(asJson.status, 0, asJson.stderr);
  const parsed = JSON.parse(asJson.stdout);
  assert.equal(parsed.status, 'ok');
  assert.ok(fs.existsSync(parsed.reportPath));
});

test('flows lists the built-in flows with orders and examples', () => {
  const cli = runCli(['flows']);
  assert.equal(cli.status, 0, cli.stderr);
  for (const name of ['research', 'code-review', 'council']) {
    assert.match(cli.stdout, new RegExp(name));
  }
  assert.match(cli.stdout, /agentloom run council --mock/);
  assert.match(cli.stdout, /council/);
});

test('doctor reports Node, provider state, and builtins', () => {
  const cli = runCli(['doctor']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /agentloom doctor 1\.1\.0/);
  assert.match(cli.stdout, /node\s+v\d+\.\d+\.\d+ ok/);
  assert.match(cli.stdout, /none configured/);
  assert.match(cli.stdout, /builtins\s+code-review, council, research/);
  assert.match(cli.stdout, /OpenAI/i.test(cli.stdout) ? /OPENAI_API_KEY/ : /OPENAI_API_KEY/);
});

test('init scaffolds flows/starter.js and refuses to overwrite without --force', () => {
  const dir = tempDir();
  const first = runCli(['init'], { cwd: dir });
  assert.equal(first.status, 0, first.stderr);
  const starter = path.join(dir, 'flows', 'starter.js');
  assert.ok(fs.existsSync(starter));
  const content = fs.readFileSync(starter, 'utf8');
  assert.match(content, /defineFlow/);
  assert.match(content, /from 'agentloom'/);
  assert.match(content, /name: 'starter'/);

  const second = runCli(['init'], { cwd: dir });
  assert.equal(second.status, 2);
  assert.match(second.stderr, /already exists/);

  const forced = runCli(['init', '--force'], { cwd: dir });
  assert.equal(forced.status, 0, forced.stderr);

  const sub = runCli(['init', 'nested'], { cwd: dir });
  assert.equal(sub.status, 0, sub.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'nested', 'flows', 'starter.js')));
});

test('unknown flow names list the built-ins', () => {
  const cli = runCli(['run', 'nope']);
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /Unknown flow "nope"/);
  assert.match(cli.stderr, /research/);
});

test('renderHtmlReport escapes hostile content and stays self-contained', () => {
  const spans = [
    { id: 's1', parentId: null, name: 'run', kind: 'run', start: 0, end: 100, durationMs: 100, status: 'ok', attrs: {}, error: null },
    {
      id: 's2',
      parentId: 's1',
      name: '<script>alert(1)</script>',
      kind: 'tool',
      start: 10,
      end: 60,
      durationMs: 50,
      status: 'error',
      attrs: { note: '"<b>x</b>"' },
      error: { name: 'ToolError', message: '<img src=x onerror=alert(1)>', code: 'E_TOOL' },
    },
  ];
  const html = renderHtmlReport(spans, { flow: '<evil>', status: 'failed', usage: { totalTokens: 7, inputTokens: 3, outputTokens: 4 } });
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<evil>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /ToolError/);
  assert.match(html, /E_TOOL/);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /https?:\/\//);
});
