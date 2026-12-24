import fs from 'node:fs';
import path from 'node:path';
import { Journal } from '../core/journal.js';
import { formatDuration } from '../core/trace.js';

const FLOOR_SIZE = 6;

const SKINS = ['#f4cfa6', '#e8b184', '#cf9066', '#a86a45', '#f7dcc0', '#8d5a3c'];
const HAIRS = [
  ['#e85a8a', '#ff8fb0'],
  ['#2bb3a3', '#63e0cf'],
  ['#f0c04a', '#ffe08a'],
  ['#3a2c4e', '#5b4778'],
  ['#8a6cf0', '#b8a4ff'],
  ['#e07b39', '#ffa768'],
];
const SHIRTS = ['#2fb8a8', '#4c8ae8', '#e8567a', '#e8963a', '#8a6cf0', '#3fbf7f'];
const ACCENTS = ['#39e0c0', '#6fb8ff', '#ff9ec4', '#ffd166', '#c4b5fd', '#8ff0a4'];

function hashString(value) {
  let hash = 0x811c9dc5;
  const text = String(value ?? 'agent');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const ACRONYMS = new Set(['qa', 'ui', 'ux', 'api', 'cli', 'ai', 'ml', 'db', 'ci', 'ops', 'sre', 'pr', 'sdk']);

export function titleCase(value) {
  return String(value ?? '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z][a-z0-9]*/g, (word) => (ACRONYMS.has(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1))) || 'Agent';
}

/** Deterministic pixel-avatar look derived from a display name. */
export function lookFor(name) {
  const hash = hashString(name);
  const pick = (list, shift) => list[(hash >>> shift) % list.length];
  const hair = pick(HAIRS, 4);
  return {
    skin: pick(SKINS, 0),
    hair: hair[0],
    hairHi: hair[1],
    shirt: pick(SHIRTS, 8),
    accent: pick(ACCENTS, 12),
    style: (hash >>> 16) % 4,
    glasses: ((hash >>> 20) & 3) === 0,
  };
}

function collapse(text, max = 200) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function previewResult(result, max = 200) {
  if (result === undefined || result === null) return '';
  if (typeof result === 'string') return collapse(result, max);
  if (typeof result === 'object') {
    if (typeof result.text === 'string') return collapse(result.text, max);
    try {
      return collapse(JSON.stringify(result), max);
    } catch {
      return '';
    }
  }
  return collapse(String(result), max);
}

function inputSummary(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of Object.keys(input)) {
    const value = input[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return `${key}: ${collapse(value, 180)}`;
    }
  }
  return '';
}

function statusLabel(status) {
  switch (status) {
    case 'working':
      return 'Working';
    case 'retrying':
      return 'Retrying';
    case 'ok':
      return 'Done';
    case 'failed':
      return 'Failed';
    case 'aborted':
      return 'Aborted';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Queued';
  }
}

/**
 * Turn journal records into the dashboard view model: run summary plus one
 * worker per node, with a timestamped work-snapshot timeline derived from
 * node lifecycle records and span events.
 */
export function buildRunState(records, { file = null } = {}) {
  const list = Array.isArray(records) ? records : [];
  const run = {
    file,
    flow: 'run',
    runId: null,
    status: 'working',
    input: {},
    resumed: false,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  };

  const nodes = new Map();
  const spanParent = new Map();
  const spanNode = new Map();
  let runSpanId = null;

  function ensureNode(id) {
    let node = nodes.get(id);
    if (!node) {
      node = {
        id,
        order: nodes.size,
        agent: null,
        model: null,
        status: 'working',
        attempt: 1,
        startedAt: null,
        endedAt: null,
        durationMs: null,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        steps: 0,
        tools: [],
        errored: false,
        error: null,
        output: '',
        snapshots: [],
      };
      nodes.set(id, node);
    }
    return node;
  }

  function snapshot(node, ts, kind, text, { label, status } = {}) {
    node.snapshots.push({
      ts: ts ?? Date.now(),
      kind,
      label: label ?? statusLabel(status ?? node.status),
      text,
    });
  }

  function resolveNode(spanId) {
    let cursor = spanId;
    for (let guard = 0; cursor && guard < 32; guard++) {
      if (spanNode.has(cursor)) return spanNode.get(cursor);
      cursor = spanParent.get(cursor);
    }
    return null;
  }

  for (const record of list) {
    const ts = record.ts ?? null;
    switch (record.type) {
      case 'run_start': {
        run.flow = record.flow ?? run.flow;
        run.runId = record.runId ?? run.runId;
        run.input = record.input ?? {};
        run.resumed = Boolean(record.resumed);
        run.startedAt = ts;
        run.status = 'working';
        break;
      }
      case 'run_resume': {
        for (const id of record.completed ?? []) {
          const node = ensureNode(id);
          node.status = 'ok';
          node.endedAt = ts;
          node.snapshots.push({ ts, kind: 'done', label: 'Done', text: 'Restored from the journal (already complete).' });
        }
        break;
      }
      case 'node_start': {
        const node = ensureNode(record.nodeId);
        node.status = 'working';
        node.errored = false;
        node.attempt = record.attempt ?? node.attempt;
        node.startedAt ??= ts;
        // A resumed node does not emit node_start again; if it did, this is a retry.
        snapshot(node, ts, 'start', `Started attempt ${node.attempt}.`, { label: 'Working' });
        break;
      }
      case 'node_end': {
        const node = ensureNode(record.nodeId);
        node.status = 'ok';
        node.errored = false;
        node.error = null;
        node.endedAt = ts;
        node.durationMs = record.durationMs ?? node.durationMs;
        node.output = previewResult(record.result, 600);
        const usage = record.result?.usage;
        if (usage) {
          node.inputTokens = Math.max(node.inputTokens, usage.inputTokens ?? 0);
          node.outputTokens = Math.max(node.outputTokens, usage.outputTokens ?? 0);
          node.totalTokens = Math.max(node.totalTokens, usage.totalTokens ?? 0);
        }
        const preview = previewResult(record.result, 200);
        snapshot(
          node,
          ts,
          'done',
          `Finished in ${formatDuration(record.durationMs) || '0ms'}.${preview ? ` ${preview}` : ''}`,
          { label: 'Done' },
        );
        break;
      }
      case 'node_error': {
        const node = ensureNode(record.nodeId);
        node.status = 'retrying';
        node.errored = true;
        const error = record.error ?? {};
        node.error = { name: error.name ?? 'Error', message: error.message ?? String(error), code: error.code ?? 'E_UNKNOWN' };
        snapshot(node, ts, 'error', `${node.error.name}: ${node.error.message}`, { label: 'Error' });
        break;
      }
      case 'node_retry': {
        const node = ensureNode(record.nodeId);
        node.status = 'retrying';
        snapshot(
          node,
          ts,
          'retry',
          `Attempt ${(record.attempt ?? 2) - 1} failed — retrying (attempt ${record.attempt ?? 2}) in ${record.delayMs ?? 0}ms.`,
          { label: 'Retrying' },
        );
        break;
      }
      case 'node_skipped': {
        const node = ensureNode(record.nodeId);
        node.status = 'skipped';
        node.endedAt = ts;
        snapshot(node, ts, 'skip', `Skipped — ${record.reason ?? 'not run'}.`, { label: 'Skipped' });
        break;
      }
      case 'span_start': {
        const span = record.span;
        if (!span) break;
        spanParent.set(span.id, span.parentId ?? null);
        if (span.kind === 'run') {
          runSpanId = span.id;
          break;
        }
        if (span.kind === 'agent' || span.kind === 'task') {
          if (span.parentId === runSpanId || span.parentId == null) {
            const node = ensureNode(span.name);
            spanNode.set(span.id, node.id);
            if (span.kind === 'task' && !node.agent) node.agent = null;
            node.startedAt ??= ts ?? span.start;
          }
          break;
        }
        const nodeId = resolveNode(span.parentId);
        if (nodeId) {
          spanNode.set(span.id, nodeId);
          const node = nodes.get(nodeId);
          if (span.kind === 'llm') {
            const isMain = !node.agent && span.attrs?.agent;
            if (isMain) {
              node.agent = span.attrs.agent;
              node.model = span.attrs.model ?? null;
            } else if (span.attrs?.agent === node.agent && node.model == null) {
              node.model = span.attrs.model ?? null;
            }
          }
          if (span.kind === 'tool' && span.attrs?.tool && !node.tools.includes(span.attrs.tool)) {
            node.tools.push(span.attrs.tool);
          }
        }
        break;
      }
      case 'span_end': {
        const span = record.span;
        if (!span) break;
        const nodeId = spanNode.get(span.id);
        if (!nodeId) break;
        const node = nodes.get(nodeId);
        if (span.kind === 'llm') {
          const agent = span.attrs?.agent ?? node.agent ?? 'agent';
          const inputTokens = span.attrs?.inputTokens ?? 0;
          const outputTokens = span.attrs?.outputTokens ?? 0;
          const toolCalls = span.attrs?.toolCalls ?? 0;
          const step = Number(String(span.name ?? '').match(/step-(\d+)/)?.[1] ?? 0);
          if (agent === node.agent || node.agent === null) {
            node.steps += 1;
            node.inputTokens += inputTokens;
            node.outputTokens += outputTokens;
            node.totalTokens += inputTokens + outputTokens;
            if (span.status === 'error') {
              const error = span.error ?? {};
              snapshot(node, ts, 'error', `Model step failed: ${error.name ?? 'Error'}: ${error.message ?? ''}`, { label: 'Error' });
            } else {
              snapshot(
                node,
                ts,
                'step',
                `Completed step ${step || node.steps} (${agent}) — ${inputTokens} in / ${outputTokens} out tokens${toolCalls > 0 ? `, requested ${toolCalls} tool call${toolCalls === 1 ? '' : 's'}` : ''}.`,
                { label: 'Working' },
              );
            }
          } else {
            // Nested subagent step: surface as a delegation note on the parent worker.
            snapshot(
              node,
              ts,
              'subagent',
              `Subagent "${agent}" finished step ${step || 1} — ${inputTokens} in / ${outputTokens} out tokens.`,
              { label: 'Working' },
            );
          }
        } else if (span.kind === 'tool') {
          const tool = span.attrs?.tool ?? String(span.name ?? '').replace(/^tool:/, '');
          const ok = span.status !== 'error';
          const dur = span.durationMs != null ? ` in ${formatDuration(span.durationMs)}` : '';
          const text = ok
            ? `Tool "${tool}" completed${dur}.`
            : `Tool "${tool}" failed${dur}: ${span.error?.message ?? 'error'}.`;
          snapshot(node, ts, ok ? 'tool' : 'error', text, { label: ok ? 'Working' : 'Error' });
        }
        break;
      }
      case 'run_end': {
        run.status = record.status ?? run.status;
        run.endedAt = ts;
        run.durationMs = record.durationMs ?? null;
        run.usage = record.usage ?? run.usage;
        break;
      }
      default:
        break;
    }
  }

  // Finalise statuses: nodes still marked working/retrying when the run ended
  // either failed or were cut short by an abort.
  const ended = run.endedAt !== null;
  for (const node of nodes.values()) {
    if (ended && (node.status === 'working' || node.status === 'retrying')) {
      node.status = node.errored ? 'failed' : run.status === 'aborted' ? 'aborted' : 'failed';
      if (!node.endedAt) node.endedAt = run.endedAt;
    }
    if (!ended && node.status === 'retrying' && !node.errored) node.status = 'working';
  }

  // Live runs have no run_end yet: derive the run totals from the workers so
  // the header counters match the per-agent tiles while work is in flight.
  if (!run.usage || !run.usage.totalTokens) {
    let inT = 0;
    let outT = 0;
    for (const node of nodes.values()) {
      inT += node.inputTokens;
      outT += node.outputTokens;
    }
    if (inT + outT > 0) {
      run.usage = { inputTokens: inT, outputTokens: outT, totalTokens: inT + outT };
    }
  }

  const ordered = [...nodes.values()].sort((a, b) => a.order - b.order);
  const agentCounts = new Map();
  for (const node of ordered) {
    if (node.agent) agentCounts.set(node.agent, (agentCounts.get(node.agent) ?? 0) + 1);
  }
  const assignmentBase = inputSummary(run.input);

  const agents = ordered.map((node, index) => {
    const uniqueAgent = node.agent && agentCounts.get(node.agent) === 1;
    const name = uniqueAgent ? titleCase(node.agent) : titleCase(node.id);
    const look = lookFor(name);
    return {
      id: node.id,
      name,
      role: node.agent ?? 'task',
      nodeId: node.id,
      desk: 101 + index,
      status: node.status,
      statusLabel: statusLabel(node.status),
      attempt: node.attempt,
      model: node.model,
      startedAt: node.startedAt,
      endedAt: node.endedAt,
      durationMs: node.durationMs,
      usage: {
        inputTokens: node.inputTokens,
        outputTokens: node.outputTokens,
        totalTokens: node.totalTokens,
      },
      steps: node.steps,
      tools: node.tools,
      error: node.error,
      output: node.output,
      assignment: assignmentBase || `node "${node.id}" on flow "${run.flow}"`,
      meta: `node ${node.id} · agent ${node.agent ?? 'task'} · attempt ${node.attempt}`,
      snapshots: node.snapshots,
      look,
    };
  });

  return {
    ...run,
    floorSize: FLOOR_SIZE,
    floorCount: Math.max(1, Math.ceil(agents.length / FLOOR_SIZE)),
    agents,
  };
}

export function readRunFile(file) {
  return buildRunState(Journal.read(file), { file: path.basename(file) });
}

/** List journal files in the directory, newest first, with summary fields. */
export function listRuns(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir);
  const runs = [];
  for (const entry of entries) {
    if (!entry.endsWith('.jsonl')) continue;
    const file = path.join(dir, entry);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    let state;
    try {
      state = readRunFile(file);
    } catch {
      continue;
    }
    runs.push({
      file: entry,
      flow: state.flow,
      runId: state.runId,
      status: state.status,
      startedAt: state.startedAt ?? stat.birthtimeMs ?? stat.mtimeMs,
      updatedAt: stat.mtimeMs,
      durationMs: state.durationMs,
      nodes: state.agents.length,
      working: state.agents.filter((agent) => agent.status === 'working' || agent.status === 'retrying').length,
      tokens: state.usage?.totalTokens ?? 0,
    });
  }
  runs.sort((a, b) => b.updatedAt - a.updatedAt);
  return runs;
}

/** Resolve a run request to a safe journal basename inside dir. */
export function resolveRunFile(dir, requested) {
  const runs = listRuns(dir);
  if (requested) {
    const base = path.basename(String(requested));
    if (base !== String(requested) || !base.endsWith('.jsonl')) return null;
    const file = path.join(dir, base);
    if (!fs.existsSync(file)) return null;
    return base;
  }
  return runs[0]?.file ?? null;
}

export function dashboardState({ dir, run = null } = {}) {
  const runs = listRuns(dir);
  const file = resolveRunFile(dir, run);
  let detail = null;
  if (file) {
    try {
      detail = readRunFile(path.join(dir, file));
    } catch {
      detail = null;
    }
  }
  return {
    generatedAt: Date.now(),
    dirName: dir ? path.basename(path.resolve(dir)) : '.agentloom',
    floorSize: FLOOR_SIZE,
    runs,
    run: detail,
  };
}
