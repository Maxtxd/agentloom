import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runFlow } from '../core/scheduler.js';
import { validateFlow } from '../core/graph.js';
import { Budget } from '../core/budget.js';
import { Journal } from '../core/journal.js';
import { renderSpans, spansFromRecords, formatDuration } from '../core/trace.js';
import { MockProvider } from '../providers/mock.js';
import { OpenAIProvider, OllamaProvider } from '../providers/openai.js';
import { AnthropicProvider } from '../providers/anthropic.js';
import { fsTools, shellTool, httpTool } from '../tools/builtin.js';
import { VERSION } from '../version.js';

class CliError extends Error {}

const HELP = `agentloom ${VERSION} - DAG orchestration for swarms of LLM subagents

USAGE
  agentloom run <flow.js> [options]
  agentloom validate <flow.js>
  agentloom trace <journal.jsonl> [--json]
  agentloom --help | --version

RUN OPTIONS
  --input key=value      Flow input (repeatable)
  --input-file <file>    JSON file merged into flow input
  --concurrency <n>      Max nodes running at once (default 4)
  --retries <n>          Default retries per node (default 2)
  --max-tokens <n>       Token budget for the whole run
  --max-cost <usd>       Cost budget (requires pricing in programmatic use)
  --max-wall-ms <ms>     Wall-clock budget for the run
  --max-depth <n>        Max subagent nesting depth (default 3)
  --max-spawns <n>       Max subagent delegations per node tree (default 16)
  --timeout-ms <ms>      Default per-node timeout
  --fail-fast=false      Skip only the failed node's descendants
  --journal <file>       Journal path (default .agentloom/<flow>.jsonl)
  --resume               Reuse completed nodes from the journal
  --mock                 Route every agent to a local echo provider (no keys)
  --allow-shell          Give agents the opt-in shell tool
  --allow-http           Give agents the opt-in http_get tool
  --json                 Print the full run result as JSON
  --quiet                Suppress progress lines

PROVIDERS (read from the environment)
  openai     OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL
  anthropic  ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, ANTHROPIC_MODEL
  ollama     OLLAMA_HOST (default http://localhost:11434), OLLAMA_MODEL

EXAMPLES
  agentloom run flows/research.js --mock --input topic="local-first orchestrators"
  OPENAI_API_KEY=sk-... agentloom run flows/code-review.js --input-file pr.json
  agentloom trace .agentloom/research.jsonl
`;

export async function main(argv, io = {}) {
  const out = io.stdout ?? ((line = '') => process.stdout.write(`${line}\n`));
  const err = io.stderr ?? ((line = '') => process.stderr.write(`${line}\n`));
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();

  try {
    const { positional, flags, inputs } = parseArgv(argv);
    const command = positional[0];

    if (flags.version) {
      out(VERSION);
      return 0;
    }
    if (!command || command === 'help' || flags.help) {
      out(HELP.trimEnd());
      return 0;
    }

    if (command === 'run') {
      return await commandRun({ positional, flags, inputs, out, err, env, cwd });
    }
    if (command === 'trace') {
      return commandTrace({ positional, flags, out, err, cwd });
    }
    if (command === 'validate') {
      return await commandValidate({ positional, out, cwd });
    }
    throw new CliError(`Unknown command "${command}". Try: agentloom --help`);
  } catch (error) {
    if (error instanceof CliError) {
      err(`agentloom: ${error.message}`);
      return 2;
    }
    err(`agentloom: unexpected error: ${error?.message ?? error}`);
    if (process.env.AGENTLOOM_DEBUG) err(error?.stack ?? '');
    return 1;
  }
}

function parseArgv(argv) {
  const positional = [];
  const flags = {};
  const inputPairs = [];
  const BOOLEAN_FLAGS = new Set([
    'help', 'version', 'resume', 'json', 'quiet', 'mock', 'allow-shell', 'allow-http',
    'fail-fast', 'debug',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    let key = token.slice(2);
    let value;
    const eq = key.indexOf('=');
    if (eq !== -1) {
      value = key.slice(eq + 1);
      key = key.slice(0, eq);
    }
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = value === undefined ? true : value !== 'false';
      continue;
    }
    if (value === undefined) {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new CliError(`Flag --${key} needs a value`);
      }
      i += 1;
    }
    if (key === 'input') inputPairs.push(value);
    else flags[key] = value;
  }
  return { positional, flags, inputs: inputPairs };
}

function parseNumber(value, flag, { integer = false, min = -Infinity, max = Infinity } = {}) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || (integer && !Number.isInteger(number)) || number < min || number > max) {
    throw new CliError(`--${flag} expects ${integer ? 'an integer' : 'a number'} between ${min} and ${max}, got "${value}"`);
  }
  return number;
}

function parseInputs(pairs) {
  const input = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new CliError(`--input expects key=value, got "${pair}"`);
    input[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return input;
}

async function loadFlow(flowPath) {
  if (!fs.existsSync(flowPath)) throw new CliError(`Flow file not found: ${flowPath}`);
  let mod;
  try {
    mod = await import(pathToFileURL(flowPath).href);
  } catch (error) {
    throw new CliError(`Could not import flow: ${error.message}`);
  }
  const flow = mod.default ?? mod.flow;
  if (!flow || typeof flow !== 'object' || !Array.isArray(flow.nodes)) {
    throw new CliError(`Flow module must export a flow (default export). Use defineFlow(...) in ${path.basename(flowPath)}`);
  }
  return flow;
}

function buildProviders(env, mock) {
  const providers = {};
  if (mock) {
    return { providers, fallbackProvider: new MockProvider({ name: 'mock' }) };
  }
  if (env.OPENAI_API_KEY) {
    providers.openai = new OpenAIProvider({
      apiKey: env.OPENAI_API_KEY,
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model: env.OPENAI_MODEL || 'gpt-4.1-mini',
    });
  }
  if (env.ANTHROPIC_API_KEY) {
    providers.anthropic = new AnthropicProvider({
      apiKey: env.ANTHROPIC_API_KEY,
      baseUrl: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
      model: env.ANTHROPIC_MODEL || 'claude-sonnet-4-5',
    });
  }
  providers.ollama = new OllamaProvider({
    host: env.OLLAMA_HOST || 'http://localhost:11434',
    model: env.OLLAMA_MODEL || 'llama3.2',
  });
  return { providers, fallbackProvider: undefined };
}

async function commandRun({ positional, flags, inputs, out, err, env, cwd }) {
  const flowPath = positional[1];
  if (!flowPath) throw new CliError('Usage: agentloom run <flow.js> [options]');
  const flow = await loadFlow(path.resolve(cwd, flowPath));
  validateFlow(flow);

  const input = { ...parseInputs(inputs) };
  if (flags['input-file']) {
    const file = path.resolve(cwd, flags['input-file']);
    if (!fs.existsSync(file)) throw new CliError(`Input file not found: ${flags['input-file']}`);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new CliError(`Input file is not valid JSON: ${error.message}`);
    }
    Object.assign(input, parsed);
  }

  const concurrency = parseNumber(flags.concurrency, 'concurrency', { integer: true, min: 1, max: 256 }) ?? 4;
  const defaultRetries = parseNumber(flags.retries, 'retries', { integer: true, min: 0, max: 20 }) ?? 2;
  const maxTokens = parseNumber(flags['max-tokens'], 'max-tokens', { min: 1 });
  const maxCost = parseNumber(flags['max-cost'], 'max-cost', { min: 0 });
  const maxWallMs = parseNumber(flags['max-wall-ms'], 'max-wall-ms', { min: 1 });
  const maxDepth = parseNumber(flags['max-depth'], 'max-depth', { integer: true, min: 0, max: 20 }) ?? 3;
  const maxSpawns = parseNumber(flags['max-spawns'], 'max-spawns', { integer: true, min: 0, max: 10_000 }) ?? 16;
  const defaultTimeoutMs = parseNumber(flags['timeout-ms'], 'timeout-ms', { min: 1 });
  const failFast = flags['fail-fast'] !== false;

  const mock = flags.mock === true;
  const { providers, fallbackProvider } = buildProviders(env, mock);
  if (!mock && !providers.openai && !providers.anthropic) {
    // Allowed: the flow might only use ollama. If it needs a keyed provider,
    // the scheduler raises a clear E_AGENT_CONFIG error per node.
  }

  const tools = [...fsTools({ root: cwd })];
  if (flags['allow-shell']) tools.push(shellTool({ root: cwd }));
  if (flags['allow-http']) tools.push(httpTool());

  const slug = String(flow.name ?? 'flow').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const journalPath = path.resolve(cwd, flags.journal ?? path.join('.agentloom', `${slug}.jsonl`));
  const quiet = flags.quiet === true || flags.json === true;

  const emit = (event) => {
    if (quiet) return;
    if (event.type === 'run_resume') {
      out(`[resume] ${event.completed.length} completed node(s) restored from journal`);
    } else if (event.type === 'node_start') {
      out(`[start] ${event.nodeId} (attempt ${event.attempt})`);
    } else if (event.type === 'node_end') {
      out(`[ok]    ${event.nodeId} (${formatDuration(event.durationMs)})`);
    } else if (event.type === 'node_retry') {
      out(`[retry] ${event.nodeId} -> attempt ${event.attempt} in ${event.delayMs}ms`);
    } else if (event.type === 'node_error') {
      out(`[fail]  ${event.nodeId} attempt ${event.attempt}: ${event.error.name}: ${event.error.message}`);
    } else if (event.type === 'node_skipped') {
      out(`[skip]  ${event.nodeId} (${event.reason})`);
    }
  };

  const result = await runFlow(flow, {
    input,
    providers,
    provider: fallbackProvider,
    tools,
    concurrency,
    failFast,
    defaultRetries,
    defaultTimeoutMs,
    maxDepth,
    maxSpawns,
    budget: new Budget({
      maxTokens: maxTokens ?? Infinity,
      maxCostUSD: maxCost ?? Infinity,
      maxWallMs: maxWallMs ?? Infinity,
    }),
    journalPath,
    resume: flags.resume === true,
    onEvent: emit,
  });

  if (flags.json) {
    out(JSON.stringify(result, null, 2));
  } else {
    const nodeIds = Object.keys(result.nodeStatus);
    const okCount = nodeIds.filter((id) => result.nodeStatus[id] === 'ok').length;
    out('');
    out(`run ${result.runId}`);
    out(`status=${result.status} nodes=${okCount}/${nodeIds.length} duration=${formatDuration(result.durationMs)}`);
    out(`tokens in=${result.usage.inputTokens} out=${result.usage.outputTokens} total=${result.usage.totalTokens}`);
    if (result.journalPath) out(`journal=${result.journalPath}`);

    if (result.status === 'ok') {
      const dependedOn = new Set(flow.nodes.flatMap((node) => node.deps ?? []));
      const sinks = flow.nodes.filter((node) => !dependedOn.has(node.id));
      for (const node of sinks) {
        const output = result.results[node.id];
        if (output && typeof output === 'object' && typeof output.text === 'string') {
          out('');
          out(`--- ${node.id} ---`);
          out(output.text);
        }
      }
    }
  }

  if (result.status !== 'ok') {
    for (const entry of result.errors) {
      err(`error [${entry.nodeId}] ${entry.error.name}: ${entry.error.message}`);
    }
    return result.status === 'aborted' ? 130 : 1;
  }
  return 0;
}

function commandTrace({ positional, flags, out, err, cwd }) {
  const journalArg = positional[1];
  if (!journalArg) throw new CliError('Usage: agentloom trace <journal.jsonl> [--json]');
  const file = path.resolve(cwd, journalArg);
  if (!fs.existsSync(file)) throw new CliError(`Journal not found: ${journalArg}`);
  const records = Journal.read(file);
  const spans = spansFromRecords(records);
  if (flags.json) {
    out(JSON.stringify(spans, null, 2));
    return 0;
  }
  if (spans.length === 0) {
    err('agentloom: journal has no spans');
    return 1;
  }
  out(renderSpans(spans));
  const ends = records.filter((record) => record.type === 'run_end');
  if (ends.length > 0) {
    const last = ends[ends.length - 1];
    out('');
    out(
      `run ${last.runId} status=${last.status} duration=${formatDuration(last.durationMs)} tokens=${last.usage?.totalTokens ?? 0}`,
    );
    return last.status === 'ok' ? 0 : 1;
  }
  return 0;
}

async function commandValidate({ positional, out, cwd }) {
  const flowPath = positional[1];
  if (!flowPath) throw new CliError('Usage: agentloom validate <flow.js>');
  const flow = await loadFlow(path.resolve(cwd, flowPath));
  const { order } = validateFlow(flow);
  out(`valid: ${flow.name} (${order.length} node${order.length === 1 ? '' : 's'})`);
  out(`order: ${order.join(' -> ')}`);
  return 0;
}
