import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRunState, dashboardState, listRuns, resolveRunFile, lookFor, titleCase } from '../src/dashboard/state.js';
import { createDashboardServer } from '../src/dashboard/server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const binPath = path.join(repoRoot, 'src', 'cli', 'bin.js');
const publicDir = path.join(repoRoot, 'src', 'dashboard', 'public');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentloom-dash-'));
}

function writeJsonl(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
}

/** A compact, realistic journal: one run with two workers, one tool span, one LLM step each. */
function sampleRecords({ flow = 'council', status = 'ok', working = false } = {}) {
  const t0 = Date.now() - 4000;
  const records = [
    { type: 'run_start', ts: t0, flow, runId: 'run_test', input: { question: 'Ship the dashboard?' } },
    { type: 'span_start', ts: t0, span: { id: 's_run', kind: 'run', name: flow, start: t0 } },
    { type: 'node_start', ts: t0 + 10, nodeId: 'optimist', attempt: 1 },
    { type: 'span_start', ts: t0 + 12, span: { id: 's_opt', kind: 'agent', name: 'optimist', parentId: 's_run', start: t0 + 12 } },
    { type: 'span_start', ts: t0 + 15, span: { id: 's_llm', kind: 'llm', name: 'agent:step-1', parentId: 's_opt', start: t0 + 15, attrs: { agent: 'optimist', model: 'gpt-4.1-mini' } } },
    { type: 'span_end', ts: t0 + 900, span: { id: 's_llm', kind: 'llm', name: 'agent:step-1', parentId: 's_opt', start: t0 + 15, durationMs: 885, status: 'ok', attrs: { agent: 'optimist', model: 'gpt-4.1-mini', inputTokens: 120, outputTokens: 40, toolCalls: 1 } } },
    { type: 'span_start', ts: t0 + 920, span: { id: 's_tool', kind: 'tool', name: 'tool:read_file', parentId: 's_opt', start: t0 + 920, attrs: { tool: 'read_file' } } },
    { type: 'span_end', ts: t0 + 1010, span: { id: 's_tool', kind: 'tool', name: 'tool:read_file', parentId: 's_opt', start: t0 + 920, durationMs: 90, status: 'ok', attrs: { tool: 'read_file' } } },
  ];
  if (!working) {
    records.push({ type: 'node_end', ts: t0 + 1100, nodeId: 'optimist', durationMs: 1090, result: { text: 'Optimist says ship it.', usage: { inputTokens: 120, outputTokens: 40, totalTokens: 160 } } });
    records.push({ type: 'node_start', ts: t0 + 1200, nodeId: 'skeptic', attempt: 1 });
    records.push({ type: 'node_error', ts: t0 + 1500, nodeId: 'skeptic', error: { name: 'TimeoutError', message: 'step timed out', code: 'E_TIMEOUT' } });
    records.push({ type: 'node_retry', ts: t0 + 1550, nodeId: 'skeptic', attempt: 2, delayMs: 50 });
    records.push({ type: 'node_start', ts: t0 + 1600, nodeId: 'skeptic', attempt: 2 });
    records.push({ type: 'node_end', ts: t0 + 2200, nodeId: 'skeptic', durationMs: 1000, result: { text: 'Skeptic has doubts.', usage: { inputTokens: 90, outputTokens: 30, totalTokens: 120 } } });
  }
  if (status !== 'working' && !working) {
    records.push({
      type: 'run_end',
      ts: t0 + 2300,
      status,
      durationMs: 2300,
      usage: { inputTokens: 210, outputTokens: 70, totalTokens: 280 },
    });
  }
  return records;
}

/* ------------------------------------------------------------------ */
/* state.js                                                            */
/* ------------------------------------------------------------------ */

test('buildRunState maps nodes to desk workers with looks, usage, tools and snapshots', () => {
  const state = buildRunState(sampleRecords(), { file: 'council.jsonl' });
  assert.equal(state.flow, 'council');
  assert.equal(state.status, 'ok');
  assert.equal(state.agents.length, 2);
  const [opt, skep] = state.agents;
  assert.equal(opt.name, 'Optimist');
  assert.equal(opt.desk, 101);
  assert.equal(opt.status, 'ok');
  assert.equal(opt.model, 'gpt-4.1-mini');
  assert.equal(opt.steps, 1);
  assert.deepEqual(opt.tools, ['read_file']);
  assert.equal(opt.usage.totalTokens, 160);
  assert.match(opt.assignment, /question: Ship the dashboard\?/);
  assert.ok(opt.snapshots.some((s) => s.kind === 'step'));
  assert.ok(opt.snapshots.some((s) => s.kind === 'tool'));
  assert.equal(opt.look.skin.startsWith('#'), true);
  assert.ok(opt.snapshots.every((s) => typeof s.ts === 'number' && s.label && s.text));

  assert.equal(skep.name, 'Skeptic');
  assert.equal(skep.desk, 102);
  assert.equal(skep.attempt, 2);
  assert.ok(skep.snapshots.some((s) => s.kind === 'error'));
  assert.ok(skep.snapshots.some((s) => s.kind === 'retry'));
});

test('buildRunState keeps live workers working and marks interrupted ones failed', () => {
  const live = buildRunState(sampleRecords({ working: true }), { file: 'live.jsonl' });
  assert.equal(live.status, 'working');
  assert.equal(live.agents[0].status, 'working');

  const aborted = buildRunState(sampleRecords({ status: 'aborted' }), { file: 'aborted.jsonl' });
  assert.equal(aborted.status, 'aborted');
  assert.equal(aborted.agents[0].status, 'ok');
});

test('lookFor and titleCase are deterministic and readable', () => {
  assert.equal(titleCase('optimist_case'), 'Optimist Case');
  assert.equal(titleCase(''), 'Agent');
  assert.deepEqual(lookFor('Optimist'), lookFor('Optimist'));
  assert.notDeepEqual(lookFor('Optimist'), lookFor('Skeptic'));
});

test('listRuns, resolveRunFile and dashboardState pick the newest journal safely', () => {
  const dir = tempDir();
  writeJsonl(path.join(dir, 'old.jsonl'), sampleRecords({ flow: 'old' }));
  const newer = path.join(dir, 'new.jsonl');
  writeJsonl(newer, sampleRecords({ flow: 'new' }));
  const future = Date.now() + 5000;
  fs.utimesSync(newer, future / 1000, future / 1000);

  const runs = listRuns(dir);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].file, 'new.jsonl');
  assert.equal(runs[0].nodes, 2);
  assert.equal(runs[0].tokens, 280);

  assert.equal(resolveRunFile(dir, null), 'new.jsonl');
  assert.equal(resolveRunFile(dir, 'old.jsonl'), 'old.jsonl');
  assert.equal(resolveRunFile(dir, '../old.jsonl'), null);
  assert.equal(resolveRunFile(dir, 'missing.jsonl'), null);
  assert.equal(resolveRunFile(dir, 'notes.txt'), null);

  const state = dashboardState({ dir, run: 'old.jsonl' });
  assert.equal(state.run.flow, 'old');
  assert.equal(state.dirName, path.basename(dir));
  assert.equal(state.floorSize, 6);
  assert.equal(state.runs.length, 2);

  const fallback = dashboardState({ dir, run: 'missing.jsonl' });
  assert.equal(fallback.run, null);
  assert.equal(dashboardState({ dir: path.join(dir, 'nope') }).run, null);
});

/* ------------------------------------------------------------------ */
/* server.js                                                           */
/* ------------------------------------------------------------------ */

async function withServer(dir, fn) {
  const dash = createDashboardServer({ dir, publicDir, pollMs: 40 });
  const info = await dash.listen(0, '127.0.0.1');
  try {
    return await fn({ dash, info });
  } finally {
    await dash.close();
  }
}

test('dashboard server serves the UI, assets and state API', async () => {
  const dir = tempDir();
  writeJsonl(path.join(dir, 'council.jsonl'), sampleRecords());
  await withServer(dir, async ({ info }) => {
    const base = info.url.replace(/\/$/, '');

    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.dir, dir);

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const html = await page.text();
    assert.match(html, /id="office"/);

    for (const asset of ['/style.css', '/app.js', '/office.js', '/pixel.js', '/room.js', '/characters.js', '/props.js']) {
      const res = await fetch(`${base}${asset}`);
      assert.equal(res.status, 200, `${asset} should be served`);
      assert.ok((await res.text()).length > 50);
    }

    const stateRes = await fetch(`${base}/api/state`);
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.run.flow, 'council');
    assert.equal(state.run.agents.length, 2);
    assert.equal(state.runs.length, 1);

    const missing = await fetch(`${base}/api/state?run=..%2Fsecret.jsonl`);
    const missingBody = await missing.json();
    assert.equal(missingBody.run, null);

    const traversal = await fetch(`${base}/..%2F..%2Fpackage.json`);
    assert.equal(traversal.status, 403);

    const unknown = await fetch(`${base}/api/nope`);
    assert.equal(unknown.status, 404);
  });
});

test('dashboard server streams state over SSE and pushes updates when the journal changes', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'live.jsonl');
  writeJsonl(file, sampleRecords({ working: true }));
  await withServer(dir, async ({ dash, info }) => {
    const base = info.url.replace(/\/$/, '');
    dash.startWatching();
    const controller = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    const first = decoder.decode((await reader.read()).value);
    assert.match(first, /retry: 1500/);
    const firstData = JSON.parse(first.split('data: ')[1].split('\n')[0]);
    assert.equal(firstData.run.status, 'working');
    assert.equal(firstData.run.agents[0].status, 'working');

    // Append the rest of the run to the journal; the watcher should broadcast.
    writeJsonl(file, sampleRecords({ status: 'ok' }));
    let buffer = '';
    let updated = null;
    const deadline = Date.now() + 4000;
    while (!updated && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ done: true, value: null }), 500)),
      ]);
      if (chunk.value) buffer += decoder.decode(chunk.value, { stream: true });
      const idx = buffer.indexOf('data: ');
      if (idx >= 0) {
        const line = buffer.slice(idx + 6).split('\n')[0];
        try {
          const parsed = JSON.parse(line);
          if (parsed.run?.status === 'ok') updated = parsed;
        } catch {
          // partial frame, keep reading
        }
      }
    }
    assert.ok(updated, 'expected an SSE update after the journal changed');
    assert.equal(updated.run.agents.length, 2);
    controller.abort();
  });
});

test('dashboard server auto-increments the port when busy', async () => {
  const dir = tempDir();
  const first = createDashboardServer({ dir });
  const a = await first.listen(0, '127.0.0.1');
  const second = createDashboardServer({ dir });
  try {
    // Ask the second server for the port the first one already holds.
    const b = await second.listen(a.port, '127.0.0.1');
    assert.notEqual(b.port, a.port);
    assert.equal(b.port, a.port + 1);
  } finally {
    await second.close();
    await first.close();
  }
});

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

test('cli: agentloom dashboard --json boots a server and reports url, dir and runs', async () => {
  const dir = tempDir();
  writeJsonl(path.join(dir, 'council.jsonl'), sampleRecords());
  const child = spawn(process.execPath, [binPath, 'dashboard', '--dir', dir, '--port', '0', '--no-open', '--json'], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', OLLAMA_HOST: '' },
  });
  try {
    const started = await new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => reject(new Error(`dashboard did not report startup. stdout=${out} stderr=${err}`)), 8000);
      child.stdout.on('data', (chunk) => {
        out += chunk.toString();
        const end = out.lastIndexOf('}');
        if (out.trimStart().startsWith('{') && end >= 0) {
          try {
            const parsed = JSON.parse(out.slice(0, end + 1));
            clearTimeout(timer);
            resolve(parsed);
          } catch {
            // wait for the full JSON object
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        err += chunk.toString();
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`dashboard exited early with code ${code}: ${err}`));
      });
    });
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(started.dir, dir);
    assert.deepEqual(started.runs, ['council.jsonl']);
    assert.ok(started.port > 0);

    const res = await fetch(`${started.url}api/state`);
    const state = await res.json();
    assert.equal(state.run.flow, 'council');

    const page = await fetch(started.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Agent Office/);
  } finally {
    child.kill();
  }
});

test('cli: help lists the dashboard command', () => {
  const result = spawnSync(process.execPath, [binPath, '--help'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /dashboard \[--dir <dir>\] \[--port 4317\]/);
  assert.match(result.stdout, /DASHBOARD OPTIONS/);
});
