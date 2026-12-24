import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runFlow } from '../core/scheduler.js';
import { validateFlow } from '../core/graph.js';
import { Budget } from '../core/budget.js';
import { Journal } from '../core/journal.js';
import { Tracer, renderSpans, spansFromRecords, formatDuration } from '../core/trace.js';
import { renderHtmlReport } from '../core/report.js';
import { runAgentLoop } from '../agent/agent.js';
import { MockProvider } from '../providers/mock.js';
import { OpenAIProvider, OllamaProvider } from '../providers/openai.js';
import { AnthropicProvider } from '../providers/anthropic.js';
import { ToolRegistry } from '../tools/tool.js';
import { fsTools, shellTool, httpTool } from '../tools/builtin.js';
import { isAbortError, isTimeoutError, TimeoutError } from '../core/errors.js';
import { createDashboardServer } from '../dashboard/server.js';
import { listRuns } from '../dashboard/state.js';
import { VERSION } from '../version.js';
import { DEFAULT_MODEL } from '../defaults.js';
import { spawn } from 'node:child_process';

class CliError extends Error {}

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILTIN_DIR = path.join(PACKAGE_ROOT, 'flows');
const MIN_NODE = [20, 11, 0];

const HELP = `agentloom ${VERSION} - easy DAG orchestration for swarms of LLM subagents

QUICKSTART
  agentloom demo                                   full multi-agent run, no keys needed
  agentloom run council -i question="Should we rewrite?"   built-in flow by name
  agentloom run research --input topic="agent memory"
  agentloom ask "Explain DAG scheduling in two sentences"
  OPENAI_API_KEY=sk-... agentloom ask "Hello"      real model, auto-detected

COMMANDS
  ask <prompt> [options]          One prompt to one agent
  run <flow.js|name> [options]    Run a flow file or a built-in flow
  demo [--quiet] [--json]         Run the built-in council flow in mock mode + HTML report
  flows                           List built-in flows
  init [dir]                      Scaffold flows/starter.js
  validate <flow.js|name>         Check a flow graph and print its order
  trace <journal.jsonl> [--html [file]] [--json]   Render a journal trace (ASCII or HTML)
  dashboard [--dir <dir>] [--port 4317]           Live pixel-art agent office from your journals
  doctor                          Check Node version, providers, and built-in flows
  --help | --version

PROVIDER SELECTION (auto-detected from the environment)
  1. OPENAI_API_KEY      openai     (OPENAI_BASE_URL, OPENAI_MODEL)
  2. ANTHROPIC_API_KEY   anthropic  (ANTHROPIC_BASE_URL, ANTHROPIC_MODEL)
  3. OLLAMA_HOST         ollama     (default http://localhost:11434, OLLAMA_MODEL)
  4. nothing set         local mock provider, so every command still runs
  --provider <name>      force openai | anthropic | ollama | mock
  --model <name>         override the model for every agent

ASK OPTIONS
  --system <text>        System prompt (default: a concise, helpful assistant)
  --tools <list>         Comma-separated: read_file,write_file,list_dir,shell,http_get
  --max-steps <n>        Max model calls (default 4)
  --timeout-ms <ms>      Abort the whole ask after this long
  --max-tokens <n>       Token budget for this ask
  --mock                 Use the local mock provider
  --report <file>        Write an HTML trace report
  --json                 Print { text, usage, steps, provider, model }
  --quiet                Suppress the stats line

RUN OPTIONS
  --input key=value      Flow input (repeatable, -i works too)
  --input-file <file>    JSON file merged into flow input
  --concurrency <n>      Max nodes running at once (default 4)
  --retries <n>          Default retries per node (default 2)
  --max-tokens <n>       Token budget for the whole run
  --max-cost <usd>       Cost budget (needs pricing in programmatic use)
  --max-wall-ms <ms>     Wall-clock budget for the run
  --max-depth <n>        Max subagent nesting depth (default 3)
  --max-spawns <n>       Max subagent delegations per node tree (default 16)
  --timeout-ms <ms>      Default per-node timeout
  --fail-fast=false      Skip only the failed node's descendants
  --journal <file>       Journal path (default .agentloom/<flow>.jsonl)
  --resume               Reuse completed nodes from the journal
  --mock                 Route every agent to a local echo provider (no calls)
  --allow-shell          Give agents the opt-in shell tool
  --allow-http           Give agents the opt-in http_get tool
  --report <file>        Write an HTML trace report
  --json                 Print the full run result as JSON
  --quiet                Suppress progress lines

DASHBOARD OPTIONS (agentloom dashboard)
  --dir <dir>            Journal folder to watch (default .agentloom)
  --port <n>             Port to listen on (default 4317; auto-increments if busy)
  --host <host>          Bind address (default 127.0.0.1; use 0.0.0.0 for LAN)
  --run <file.jsonl>     Pin the dashboard to one journal file
  --no-open              Do not launch the browser
  --json                 Print { url, port, dir, version, runs } and keep serving

EXAMPLES
  agentloom demo
  agentloom dashboard
  agentloom dashboard --dir .agentloom --port 4317
  agentloom run research --input topic="agent memory"
  agentloom run code-review --input path=src/index.js
  agentloom ask "What changed in Node 22?" --tools read_file --system "Be brief."
  agentloom trace .agentloom/research.jsonl --html report.html
  agentloom init
`;

const STARTER_FLOW = `import { defineFlow } from 'agentloom';

export default defineFlow({
  name: 'starter',
  description: 'A two-step starter flow: outline, then draft.',
  agents: {
    planner: {
      system: 'You outline a short, practical plan as three bullet points. No preamble.',
      tools: [],
      maxSteps: 1,
    },
    writer: {
      system: 'You write a clear, concrete answer from the outline. No filler.',
      tools: [],
      maxSteps: 1,
    },
  },
  nodes: [
    {
      id: 'outline',
      agent: 'planner',
      prompt: ({ input }) => \`Topic: \${input.topic || 'multi-agent workflows'}\\nWrite the outline.\`,
    },
    {
      id: 'draft',
      agent: 'writer',
      deps: ['outline'],
      prompt: ({ input, results }) =>
        \`Topic: \${input.topic || 'multi-agent workflows'}\\n\\nOutline:\\n\${results.outline.text}\\n\\nWrite the draft.\`,
    },
  ],
});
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
    if (command === 'ask') {
      return await commandAsk({ positional, flags, out, err, env, cwd });
    }
    if (command === 'demo') {
      return await commandDemo({ flags, out, err, cwd });
    }
    if (command === 'flows') {
      return await commandFlows({ out });
    }
    if (command === 'init') {
      return commandInit({ positional, flags, out, cwd });
    }
    if (command === 'doctor') {
      return await commandDoctor({ out, env, cwd });
    }
    if (command === 'trace') {
      return commandTrace({ positional, flags, out, err, cwd });
    }
    if (command === 'dashboard') {
      return await commandDashboard({ flags, out, err, cwd });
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
  const SHORT = { '-h': '--help', '-v': '--version', '-i': '--input', '-q': '--quiet' };
  const BOOLEAN_FLAGS = new Set([
    'help', 'version', 'resume', 'json', 'quiet', 'mock', 'allow-shell', 'allow-http',
    'fail-fast', 'debug', 'force', 'verbose', 'no-open',
  ]);
  const tokens = argv.map((token) => SHORT[token] ?? token);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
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
    // --html takes an optional path: "--html" alone is valid.
    if (key === 'html' && value === undefined) {
      const next = tokens[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags.html = true;
        continue;
      }
      flags.html = next;
      i += 1;
      continue;
    }
    if (value === undefined) {
      value = tokens[i + 1];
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

function listBuiltinNames() {
  if (!fs.existsSync(BUILTIN_DIR)) return [];
  return fs
    .readdirSync(BUILTIN_DIR)
    .filter((file) => file.endsWith('.js'))
    .map((file) => file.slice(0, -3))
    .sort();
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

/**
 * Resolve a flow argument: a path to a flow file, or the name of a built-in
 * flow shipped with Agentloom (research, code-review, council).
 */
async function loadFlowRef(arg, cwd) {
  const resolved = path.resolve(cwd, arg);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return loadFlow(resolved);
  if (/^[a-zA-Z0-9_-]+$/.test(arg)) {
    const builtin = path.join(BUILTIN_DIR, `${arg}.js`);
    if (fs.existsSync(builtin)) return loadFlow(builtin);
  }
  if (/[\\/]/.test(arg) || /\.m?js$/i.test(arg)) {
    throw new CliError(`Flow file not found: ${arg}`);
  }
  throw new CliError(
    `Unknown flow "${arg}". Built-in flows: ${listBuiltinNames().join(', ') || '(none)'}. Pass a built-in name or a path to a flow file.`,
  );
}

/**
 * Build providers from the environment. Order: openai, anthropic, ollama (when
 * OLLAMA_HOST is set), mock (when --mock is passed or nothing is configured).
 */
function providerSetup(env, { mock = false, provider, model } = {}) {
  const providers = {};
  const detected = [];
  if (env.OPENAI_API_KEY) {
    providers.openai = new OpenAIProvider({
      apiKey: env.OPENAI_API_KEY,
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model: model || env.OPENAI_MODEL || DEFAULT_MODEL,
    });
    detected.push('openai');
  }
  if (env.ANTHROPIC_API_KEY) {
    providers.anthropic = new AnthropicProvider({
      apiKey: env.ANTHROPIC_API_KEY,
      baseUrl: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
      model: model || env.ANTHROPIC_MODEL || 'claude-sonnet-4-5',
    });
    detected.push('anthropic');
  }
  if (env.OLLAMA_HOST) {
    providers.ollama = new OllamaProvider({
      host: env.OLLAMA_HOST,
      model: model || env.OLLAMA_MODEL || 'llama3.2',
    });
    detected.push('ollama');
  }

  if (mock || provider === 'mock') {
    return {
      providers: {},
      fallbackProvider: new MockProvider({ name: 'mock' }),
      fallbackName: 'mock',
      detected,
      notice: null,
    };
  }
  if (provider) {
    if (!['openai', 'anthropic', 'ollama'].includes(provider)) {
      throw new CliError(`Unknown provider "${provider}". Use: openai, anthropic, ollama, mock`);
    }
    if (!providers[provider]) {
      if (provider === 'ollama') {
        providers.ollama = new OllamaProvider({
          host: env.OLLAMA_HOST || 'http://localhost:11434',
          model: model || env.OLLAMA_MODEL || 'llama3.2',
        });
        detected.push('ollama');
      } else {
        const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
        throw new CliError(`Provider "${provider}" needs ${keyName} in the environment`);
      }
    }
    return {
      providers,
      fallbackProvider: providers[provider],
      fallbackName: provider,
      detected: [...new Set(detected)],
      notice: null,
    };
  }
  if (detected.length === 0) {
    return {
      providers: {},
      fallbackProvider: new MockProvider({ name: 'mock' }),
      fallbackName: 'mock',
      detected,
      notice:
        'no API key found - running in mock mode. Set OPENAI_API_KEY, ANTHROPIC_API_KEY, or OLLAMA_HOST for a real model.',
    };
  }
  const fallbackName = detected[0];
  return {
    providers,
    fallbackProvider: providers[fallbackName],
    fallbackName,
    detected,
    notice: null,
  };
}

/**
 * Point every agent at a configured provider. Agents that name a provider the
 * CLI could not build (for example an "openai" agent when only ANTHROPIC_API_KEY
 * is set, or any flow under --mock) fall back to the default provider and its
 * default model instead of sending a foreign model name to the wrong API.
 */
function adaptFlow(flow, setup, modelOverride) {
  if (!flow.agents) return flow;
  const agents = {};
  for (const [name, def] of Object.entries(flow.agents)) {
    const next = { ...def };
    const wanted = next.provider;
    const forcedMock = setup.fallbackName === 'mock';
    if (forcedMock || (wanted && wanted !== 'mock' && setup.providers[wanted] == null)) {
      delete next.provider;
      delete next.model;
    }
    if (modelOverride) next.model = modelOverride;
    agents[name] = next;
  }
  return { ...flow, agents };
}

function makeEmitter(out, quiet) {
  return (event) => {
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
}

function writeReport(file, spans, meta) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderHtmlReport(spans, meta));
}

function reportMeta(result, flowName) {
  return {
    flow: flowName,
    runId: result.runId,
    status: result.status,
    durationMs: result.durationMs,
    usage: result.usage,
    costUSD: result.usage?.costUSD,
    journalPath: result.journalPath,
    version: VERSION,
  };
}

async function commandRun({ positional, flags, inputs, out, err, env, cwd }) {
  const flowArg = positional[1];
  if (!flowArg) throw new CliError('Usage: agentloom run <flow.js|name> [options]  (built-ins: agentloom flows)');
  const rawFlow = await loadFlowRef(flowArg, cwd);
  validateFlow(rawFlow);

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

  const setup = providerSetup(env, {
    mock: flags.mock === true,
    provider: typeof flags.provider === 'string' ? flags.provider : undefined,
    model: typeof flags.model === 'string' ? flags.model : undefined,
  });
  const flow = adaptFlow(rawFlow, setup, typeof flags.model === 'string' ? flags.model : undefined);
  const quiet = flags.quiet === true || flags.json === true;
  if (setup.notice && !quiet) err(`[provider] ${setup.notice}`);

  const tools = [...fsTools({ root: cwd })];
  if (flags['allow-shell']) tools.push(shellTool({ root: cwd }));
  if (flags['allow-http']) tools.push(httpTool());

  const slug = String(flow.name ?? 'flow').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const journalPath = path.resolve(cwd, flags.journal ?? path.join('.agentloom', `${slug}.jsonl`));

  const result = await runFlow(flow, {
    input,
    providers: setup.providers,
    provider: setup.fallbackProvider,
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
    onEvent: makeEmitter(out, quiet),
  });

  let reportPath = null;
  if (typeof flags.report === 'string') {
    reportPath = path.resolve(cwd, flags.report);
    writeReport(reportPath, result.trace, reportMeta(result, flow.name));
  }

  if (flags.json) {
    out(JSON.stringify(result, null, 2));
  } else {
    const nodeIds = Object.keys(result.nodeStatus);
    const okCount = nodeIds.filter((id) => result.nodeStatus[id] === 'ok').length;
    out('');
    out(`run ${result.runId}`);
    out(
      `status=${result.status} nodes=${okCount}/${nodeIds.length} duration=${formatDuration(result.durationMs)} provider=${setup.fallbackName}`,
    );
    out(`tokens in=${result.usage.inputTokens} out=${result.usage.outputTokens} total=${result.usage.totalTokens}`);
    if (result.journalPath) out(`journal=${result.journalPath}`);
    if (reportPath) out(`report=${reportPath}`);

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

async function commandAsk({ positional, flags, out, err, env, cwd }) {
  const prompt = positional.slice(1).join(' ').trim() || (typeof flags.prompt === 'string' ? flags.prompt.trim() : '');
  if (!prompt) {
    throw new CliError('Usage: agentloom ask "<prompt>" [--system "..."] [--model name] [--tools read_file,list_dir]');
  }
  const setup = providerSetup(env, {
    mock: flags.mock === true,
    provider: typeof flags.provider === 'string' ? flags.provider : undefined,
    model: typeof flags.model === 'string' ? flags.model : undefined,
  });
  const quiet = flags.quiet === true;
  if (setup.notice && !quiet && !flags.json) err(`[provider] ${setup.notice}`);

  const provider = setup.providers[setup.fallbackName] ?? setup.fallbackProvider;
  const model = typeof flags.model === 'string' ? flags.model : undefined;
  const modelLabel = model || provider.model || setup.fallbackName;

  const registry = new ToolRegistry();
  const toolNames = String(flags.tools ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const catalog = () => {
    const map = new Map();
    for (const tool of fsTools({ root: cwd })) map.set(tool.name, tool);
    map.set('shell', shellTool({ root: cwd }));
    map.set('http_get', httpTool());
    return map;
  };
  const wantedTools = [...toolNames];
  if (flags['allow-shell'] && !wantedTools.includes('shell')) wantedTools.push('shell');
  if (flags['allow-http'] && !wantedTools.includes('http_get')) wantedTools.push('http_get');
  if (wantedTools.length > 0) {
    const tools = catalog();
    for (const name of wantedTools) {
      if (!tools.has(name)) {
        throw new CliError(`Unknown tool "${name}". Available: ${[...tools.keys()].join(', ')}`);
      }
      registry.add(tools.get(name));
    }
  }

  const maxSteps = parseNumber(flags['max-steps'], 'max-steps', { integer: true, min: 1, max: 100 }) ?? 4;
  const maxTokens = parseNumber(flags['max-tokens'], 'max-tokens', { min: 1 });
  const maxCost = parseNumber(flags['max-cost'], 'max-cost', { min: 0 });
  const maxWallMs = parseNumber(flags['max-wall-ms'], 'max-wall-ms', { min: 1 });
  const timeoutMs = parseNumber(flags['timeout-ms'], 'timeout-ms', { min: 1 });
  const budget = new Budget({
    maxTokens: maxTokens ?? Infinity,
    maxCostUSD: maxCost ?? Infinity,
    maxWallMs: maxWallMs ?? Infinity,
  });
  const tracer = new Tracer();
  const runSpan = tracer.start({
    name: 'ask',
    kind: 'run',
    attrs: { provider: setup.fallbackName, model: modelLabel, prompt: prompt.slice(0, 80) },
  });

  let timeoutCtrl = null;
  let timer = null;
  if (timeoutMs !== undefined) {
    timeoutCtrl = new AbortController();
    timer = setTimeout(() => timeoutCtrl.abort(new TimeoutError(`Ask timed out after ${timeoutMs}ms`)), timeoutMs);
    timer.unref?.();
  }

  try {
    const result = await runAgentLoop({
      agentName: 'assistant',
      provider,
      model,
      system:
        typeof flags.system === 'string'
          ? flags.system
          : 'You are a concise, accurate assistant. Answer the user directly.',
      prompt,
      tools: registry,
      maxSteps,
      budget,
      signal: timeoutCtrl?.signal,
      tracer,
      parentSpan: runSpan,
      onMaxSteps: 'return',
    });
    tracer.end(runSpan, { status: 'ok' });
    if (flags.json) {
      out(JSON.stringify({ text: result.text, usage: result.usage, steps: result.steps, provider: setup.fallbackName, model: modelLabel }, null, 2));
    } else {
      out(result.text);
      if (!quiet) {
        err(
          `[ask] provider=${setup.fallbackName} model=${modelLabel} steps=${result.steps} tokens=${result.usage.inputTokens} in / ${result.usage.outputTokens} out`,
        );
      }
    }
    if (typeof flags.report === 'string') {
      const reportPath = path.resolve(cwd, flags.report);
      writeReport(reportPath, tracer.toJSON(), {
        flow: 'ask',
        status: 'ok',
        durationMs: (runSpan.durationMs ?? 0),
        usage: result.usage,
        version: VERSION,
      });
      if (!flags.json && !quiet) err(`report=${reportPath}`);
    }
    return 0;
  } catch (error) {
    tracer.end(runSpan, { status: 'error', error });
    if (isAbortError(error) || isTimeoutError(error)) {
      err(`agentloom: ${error.message}`);
      return 1;
    }
    err(`agentloom: ${error?.message ?? error}`);
    if (process.env.AGENTLOOM_DEBUG) err(error?.stack ?? '');
    return 1;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function commandDemo({ flags, out, err, cwd }) {
  const flow = await loadFlow(path.join(BUILTIN_DIR, 'council.js'));
  const question =
    typeof flags.question === 'string'
      ? flags.question
      : 'Should a small team build its own agent orchestration layer or adopt an existing framework?';
  const dir = path.join(cwd, '.agentloom');
  fs.mkdirSync(dir, { recursive: true });
  const journalPath = path.join(dir, 'demo.jsonl');
  fs.rmSync(journalPath, { force: true });
  const reportPath = path.join(dir, 'demo.html');
  const quiet = flags.quiet === true || flags.json === true;

  if (!quiet) {
    out('agentloom demo - built-in "council" flow, mock provider, zero keys');
    out('');
  }
  const result = await runFlow(flow, {
    input: { question },
    provider: new MockProvider({ name: 'mock' }),
    tools: [...fsTools({ root: cwd })],
    concurrency: 4,
    defaultRetries: 1,
    journalPath,
    onEvent: makeEmitter(out, quiet),
  });
  writeReport(reportPath, result.trace, reportMeta(result, flow.name));

  if (flags.json) {
    out(JSON.stringify({ ...result, reportPath }, null, 2));
  } else {
    const ids = Object.keys(result.nodeStatus);
    const ok = ids.filter((id) => result.nodeStatus[id] === 'ok').length;
    out('');
    out(`status=${result.status} nodes=${ok}/${ids.length} duration=${formatDuration(result.durationMs)} tokens=${result.usage.totalTokens}`);
    out('');
    out('TRACE');
    out(renderSpans(result.trace));
    out('');
    out(`report=${reportPath}`);
    out(`journal=${journalPath}`);
    out('');
    out('Next:');
    out('  agentloom run council --input question="Your question here"     (set OPENAI_API_KEY for real answers)');
    out('  agentloom run research --input topic="agent memory"');
    out('  agentloom ask "Explain DAG scheduling in two sentences"');
    out('  agentloom init');
  }
  if (result.status !== 'ok') {
    for (const entry of result.errors) {
      err(`error [${entry.nodeId}] ${entry.error.name}: ${entry.error.message}`);
    }
    return 1;
  }
  return 0;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Headless or no default browser: the URL is printed for manual opening.
  }
}

async function commandDashboard({ flags, out, cwd }) {
  const dir = path.resolve(cwd, typeof flags.dir === 'string' ? flags.dir : '.agentloom');
  const port = parseNumber(flags.port, 'port', { integer: true, min: 0, max: 65535 }) ?? 4317;
  const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
  const pinned = typeof flags.run === 'string' ? flags.run : null;

  const dash = createDashboardServer({ dir });
  const info = await dash.listen(port, host);
  dash.startWatching();
  const runs = listRuns(dir).map((run) => run.file);

  if (flags.json) {
    out(JSON.stringify({ url: info.url, port: info.port, host: info.host, dir, version: VERSION, runs }, null, 2));
  } else {
    out('agentloom dashboard - agent office is live');
    out('');
    out(`url=${info.url}`);
    out(`dir=${dir}`);
    out(`runs=${runs.length ? runs.join(', ') : '(none yet - run: agentloom demo)'}`);
    if (pinned) out(`run=${pinned}`);
    out('');
    out('Watching journals for changes. Ctrl+C to close the office.');
    if (!flags['no-open']) openBrowser(info.url);
  }

  await new Promise((resolve) => {
    let closing = false;
    const stop = () => {
      if (closing) return;
      closing = true;
      dash
        .close()
        .catch(() => {})
        .finally(() => resolve());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

async function commandFlows({ out }) {
  const names = listBuiltinNames();
  out('BUILT-IN FLOWS');
  for (const name of names) {
    const flow = await loadFlow(path.join(BUILTIN_DIR, `${name}.js`));
    const agents = Object.keys(flow.agents ?? {}).length;
    out('');
    out(`  ${name}  -  ${flow.description ?? ''}`);
    out(`    ${flow.nodes.length} nodes, ${agents} agents  |  order: ${validateFlow(flow).order.join(' -> ')}`);
    out(`    agentloom run ${name} --mock`);
  }
  out('');
  out('Run one: agentloom run <name> [--mock] [--input key=value ...]');
  return 0;
}

function commandInit({ positional, flags, out, cwd }) {
  const dir = positional[1] ? path.resolve(cwd, positional[1]) : cwd;
  const target = path.join(dir, 'flows', 'starter.js');
  if (fs.existsSync(target) && flags.force !== true) {
    throw new CliError(`${path.relative(cwd, target) || target} already exists. Pass --force to overwrite.`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, STARTER_FLOW);
  const shown = path.relative(cwd, target) || target;
  out(`created ${shown}`);
  out('');
  out('Next:');
  out(`  agentloom validate ${shown}`);
  out(`  agentloom run ${shown} --mock --input topic="agent memory"`);
  out(`  OPENAI_API_KEY=sk-... agentloom run ${shown} --input topic="agent memory"`);
  return 0;
}

function nodeVersion() {
  return process.versions.node.split('.').map(Number);
}

function versionAtLeast(current, minimum) {
  for (let i = 0; i < minimum.length; i++) {
    if ((current[i] ?? 0) > minimum[i]) return true;
    if ((current[i] ?? 0) < minimum[i]) return false;
  }
  return true;
}

async function commandDoctor({ out, env, cwd }) {
  const current = nodeVersion();
  const nodeOk = versionAtLeast(current, MIN_NODE);
  out(`agentloom doctor ${VERSION}`);
  out('');
  out(`  node        v${current.join('.')} ${nodeOk ? 'ok' : `TOO OLD (need >= ${MIN_NODE.join('.')})`}`);
  out(`  cwd         ${cwd}`);
  out('');
  out('  environment');
  const rows = [
    ['OPENAI_API_KEY', env.OPENAI_API_KEY ? 'set' : 'not set'],
    ['OPENAI_MODEL', env.OPENAI_MODEL || `(default ${DEFAULT_MODEL})`],
    ['ANTHROPIC_API_KEY', env.ANTHROPIC_API_KEY ? 'set' : 'not set'],
    ['ANTHROPIC_MODEL', env.ANTHROPIC_MODEL || '(default claude-sonnet-4-5)'],
    ['OLLAMA_HOST', env.OLLAMA_HOST || 'not set (default http://localhost:11434)'],
    ['OLLAMA_MODEL', env.OLLAMA_MODEL || '(default llama3.2)'],
  ];
  for (const [key, value] of rows) out(`    ${key.padEnd(20)} ${value}`);
  out('');
  const detected = [];
  if (env.OPENAI_API_KEY) detected.push('openai');
  if (env.ANTHROPIC_API_KEY) detected.push('anthropic');
  if (env.OLLAMA_HOST) detected.push('ollama');
  if (detected.length > 0) {
    out(`  provider    ${detected[0]} (auto-detected: ${detected.join(', ')})`);
  } else {
    out('  provider    none configured - commands run in mock mode until a key is set');
  }
  out(`  tools       fsTools rooted at cwd; shell and http_get need --allow-shell / --allow-http`);
  out(`  builtins    ${listBuiltinNames().join(', ') || '(none)'}`);
  out('');
  out(nodeOk ? 'ready - try: agentloom demo' : `upgrade Node to >= ${MIN_NODE.join('.')} to run Agentloom`);
  return nodeOk ? 0 : 1;
}

function commandTrace({ positional, flags, out, err, cwd }) {
  const journalArg = positional[1];
  if (!journalArg) throw new CliError('Usage: agentloom trace <journal.jsonl> [--html [file]] [--json]');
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

  if (flags.html) {
    const htmlPath =
      typeof flags.html === 'string'
        ? path.resolve(cwd, flags.html)
        : file.replace(/\.jsonl$/i, '') + '.html';
    const runStart = [...records].reverse().find((record) => record.type === 'run_start');
    const runEnd = [...records].reverse().find((record) => record.type === 'run_end');
    const meta = {
      flow: runEnd?.flow ?? runStart?.flow ?? path.basename(file),
      runId: runEnd?.runId ?? runStart?.runId,
      status: runEnd?.status ?? 'running',
      durationMs: runEnd?.durationMs,
      usage: runEnd?.usage,
      costUSD: runEnd?.usage?.costUSD,
      journalPath: file,
      version: VERSION,
    };
    writeReport(htmlPath, spans, meta);
    out(`report=${htmlPath}`);
    return runEnd && runEnd.status !== 'ok' ? 1 : 0;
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
  const flowArg = positional[1];
  if (!flowArg) throw new CliError('Usage: agentloom validate <flow.js|name>');
  const flow = await loadFlowRef(flowArg, cwd);
  const { order } = validateFlow(flow);
  out(`valid: ${flow.name} (${order.length} node${order.length === 1 ? '' : 's'})`);
  out(`order: ${order.join(' -> ')}`);
  return 0;
}
