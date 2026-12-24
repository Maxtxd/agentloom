// Type definitions for agentloom 1.2.0
// Zero-dependency ESM orchestrator for swarms of LLM subagents.

export declare const VERSION: string;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export interface AgentloomErrorOptions {
  code?: string;
  cause?: unknown;
  details?: unknown;
}

export declare class AgentloomError extends Error {
  code: string;
  details?: unknown;
  constructor(message: string, options?: AgentloomErrorOptions);
}

export declare class GraphError extends AgentloomError {
  constructor(message: string, options?: AgentloomErrorOptions);
}
export declare class BudgetExceededError extends AgentloomError {
  constructor(message: string, options?: AgentloomErrorOptions);
}
export declare class TimeoutError extends AgentloomError {
  constructor(message: string, options?: AgentloomErrorOptions);
}
export declare class AbortError extends AgentloomError {
  constructor(message?: string, options?: AgentloomErrorOptions);
}
export declare class MaxStepsError extends AgentloomError {
  constructor(message: string, options?: AgentloomErrorOptions);
}
export declare class ProviderError extends AgentloomError {
  status?: number;
  body?: unknown;
  constructor(message: string, options?: AgentloomErrorOptions & { status?: number; body?: unknown });
}
export declare class ToolError extends AgentloomError {
  constructor(message: string, options?: AgentloomErrorOptions);
}

export interface SerializedError {
  name: string;
  message: string;
  code: string;
  status?: number;
}

export declare function isAbortError(error: unknown): boolean;
export declare function isTimeoutError(error: unknown): boolean;
export declare function serializeError(error: unknown): SerializedError;

// ---------------------------------------------------------------------------
// Usage, budget, retries
// ---------------------------------------------------------------------------

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface BudgetLimits {
  maxTokens: number;
  maxCostUSD: number;
  maxWallMs: number;
}

export interface BudgetSnapshot extends Usage {
  costUSD: number;
  elapsedMs: number;
  limits: BudgetLimits;
}

/** USD per million tokens. */
export interface ModelPricing {
  input: number;
  output: number;
}

export interface BudgetOptions {
  maxTokens?: number;
  maxCostUSD?: number;
  maxWallMs?: number;
  pricing?: Record<string, ModelPricing>;
  now?: () => number;
}

export declare class Budget {
  limits: BudgetLimits;
  pricing: Record<string, ModelPricing>;
  startedAt: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUSD: number;
  constructor(options?: BudgetOptions);
  addUsage(usage?: Partial<Usage>, model?: string | null): BudgetSnapshot;
  check(): void;
  snapshot(): BudgetSnapshot;
}

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  jitter?: number;
  rng?: () => number;
}

export declare function backoffDelay(attempt: number, options?: BackoffOptions): number;
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>;

// ---------------------------------------------------------------------------
// Flow definition and graph validation
// ---------------------------------------------------------------------------

export type JsonSchema = Record<string, unknown>;

export interface ToolContext {
  signal?: AbortSignal;
  span?: Span | null;
  tracer?: Tracer;
  budget?: Budget;
  agentName?: string;
  [key: string]: unknown;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
  execute: (args: any, ctx: ToolContext) => unknown | Promise<unknown>;
}

export declare function defineTool(definition: {
  name: string;
  description?: string;
  parameters?: JsonSchema;
  execute: (args: any, ctx: ToolContext) => unknown | Promise<unknown>;
}): ToolDefinition;

export declare function validateArgs(schema: JsonSchema | undefined, value: unknown, at?: string): string | null;

export declare class ToolRegistry {
  tools: Map<string, ToolDefinition>;
  constructor(tools?: ToolDefinition[]);
  add(tool: ToolDefinition): this;
  has(name: string): boolean;
  get(name: string): ToolDefinition;
  names(): string[];
  definitions(): Array<{ name: string; description: string; parameters: JsonSchema }>;
  execute(name: string, args: unknown, ctx?: ToolContext): Promise<unknown>;
}

export interface FsToolsOptions {
  root: string;
  readLimit?: number;
  listLimit?: number;
}

export declare function resolveInside(root: string, target: string): string;
export declare function fsTools(options: FsToolsOptions): [ToolDefinition, ToolDefinition, ToolDefinition];
export declare function shellTool(options?: {
  root?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}): ToolDefinition;
export declare function httpTool(options?: {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}): ToolDefinition;

export interface AgentDef {
  provider?: string;
  model?: string;
  system?: string;
  /** Tool names. `undefined` = all base tools; `[]` = none; list only what is named. */
  tools?: string[];
  maxSteps?: number;
  temperature?: number;
  canSpawn?: boolean;
}

export interface NodeContext {
  id: string;
  node: FlowNode;
  input: Record<string, any>;
  results: Record<string, any>;
  attempt: number;
  budget: Budget;
  tracer: Tracer;
  signal: AbortSignal;
  span: Span;
  spawn(agentName: string, prompt: string, opts?: { depth?: number; signal?: AbortSignal; span?: Span }): Promise<AgentRunResult>;
  runTool(toolName: string, args: unknown): Promise<unknown>;
  log(message: string): void;
}

export interface AgentRunResult {
  text: string;
  usage: Usage;
  steps: number;
  toolCalls: number;
  messages: ChatMessage[];
}

export interface FlowNode {
  id: string;
  deps?: string[];
  agent?: string;
  prompt?: string | ((ctx: NodeContext) => string | Promise<string>);
  run?: (ctx: NodeContext) => unknown | Promise<unknown>;
  output?: (raw: any, ctx: NodeContext) => unknown | Promise<unknown>;
  retries?: number;
  retry?: BackoffOptions;
  timeoutMs?: number;
}

export interface FlowDefinition {
  name?: string;
  description?: string;
  version?: number;
  agents?: Record<string, AgentDef>;
  nodes: FlowNode[];
}

export interface NormalizedFlow {
  name: string;
  description: string;
  version: number;
  agents: Record<string, AgentDef>;
  nodes: Array<FlowNode & { deps: string[] }>;
}

export declare function defineFlow(definition: FlowDefinition): NormalizedFlow;

export interface ValidatedGraph {
  nodes: Map<string, FlowNode & { deps: string[] }>;
  order: string[];
  dependents: Map<string, string[]>;
}

export declare function validateFlow(flow: FlowDefinition): ValidatedGraph;

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
  isError?: boolean;
}

export interface ProviderRequest {
  model?: string;
  system?: string;
  messages: ChatMessage[];
  tools?: Array<{ name: string; description: string; parameters: JsonSchema }>;
  temperature?: number;
  signal?: AbortSignal;
  agentName?: string;
}

export interface ProviderResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  stopReason: string;
  [key: string]: unknown;
}

export interface Provider {
  name?: string;
  chat(request: ProviderRequest): Promise<ProviderResponse | Partial<ProviderResponse>>;
}

export declare function normalizeResponse(response: any): ProviderResponse;
export declare function normalizeUsage(usage: any): Usage;
export declare function estimateTokens(text: string): number;

export interface MockProviderOptions {
  responses?: Array<string | Partial<ProviderResponse> | { throw: unknown }>;
  handler?: (request: ProviderRequest, index: number) => unknown | Promise<unknown>;
  name?: string;
  echo?: boolean;
}

export declare class MockProvider implements Provider {
  name: string;
  calls: ProviderRequest[];
  constructor(options?: MockProviderOptions);
  chat(request: ProviderRequest): Promise<ProviderResponse>;
}

export interface OpenAIProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
  name?: string;
}

export declare class OpenAIProvider implements Provider {
  name: string;
  constructor(options?: OpenAIProviderOptions);
  chat(request: ProviderRequest): Promise<ProviderResponse>;
}

export interface OllamaProviderOptions extends Omit<OpenAIProviderOptions, 'baseUrl'> {
  host?: string;
}

export declare class OllamaProvider extends OpenAIProvider {
  constructor(options?: OllamaProviderOptions);
}

export interface AnthropicProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  version?: string;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
  name?: string;
}

export declare class AnthropicProvider implements Provider {
  name: string;
  constructor(options?: AnthropicProviderOptions);
  chat(request: ProviderRequest): Promise<ProviderResponse>;
}

export declare function toOpenAIMessages(request: Pick<ProviderRequest, 'system' | 'messages'>): unknown[];
export declare function toOpenAITools(tools: NonNullable<ProviderRequest['tools']>): unknown[];
export declare function parseOpenAIResponse(data: any): ProviderResponse;
export declare function toAnthropicMessages(request: Pick<ProviderRequest, 'system' | 'messages'>): { system?: string; messages: unknown[] };
export declare function toAnthropicTools(tools: NonNullable<ProviderRequest['tools']>): unknown[];
export declare function parseAnthropicResponse(data: any): ProviderResponse;

// ---------------------------------------------------------------------------
// Tracing and journal
// ---------------------------------------------------------------------------

export interface SpanError {
  name: string;
  message: string;
  code: string;
}

export interface Span {
  id: string;
  parentId: string | null;
  name: string;
  kind: string;
  start: number;
  end: number | null;
  durationMs: number | null;
  status: 'running' | 'ok' | 'error' | 'aborted';
  attrs: Record<string, any>;
  error: SpanError | null;
}

export interface TracerOptions {
  hook?: ((event: { type: 'span_start' | 'span_end'; span: Span }) => void) | null;
  now?: () => number;
}

export declare class Tracer {
  hook: ((event: { type: 'span_start' | 'span_end'; span: Span }) => void) | null;
  constructor(options?: TracerOptions);
  start(span: { name: string; kind?: string; parentId?: string | null; attrs?: Record<string, any> }): Span;
  end(span: Span | null | undefined, options?: { status?: Span['status']; attrs?: Record<string, any>; error?: unknown }): Span | null | undefined;
  toJSON(): Span[];
}

export declare function formatDuration(ms: number | null | undefined): string;
export declare function renderSpans(spans: Span[]): string;
export declare function spansFromRecords(records: JournalRecord[]): Span[];

export interface ReportMeta {
  flow?: string;
  title?: string;
  runId?: string;
  status?: string;
  durationMs?: number;
  usage?: Partial<Usage>;
  costUSD?: number;
  journalPath?: string | null;
  version?: string;
  start?: number;
}

/** Render a self-contained HTML trace report (no scripts, no external assets). */
export declare function renderHtmlReport(spans: Span[], meta?: ReportMeta): string;

export interface JournalRecord {
  seq: number;
  ts: number;
  type: string;
  [key: string]: any;
}

export interface JournalOptions {
  path?: string | null;
  resume?: boolean;
}

export declare class Journal {
  path: string | null;
  records: JournalRecord[];
  constructor(options?: JournalOptions);
  static read(filePath: string): JournalRecord[];
  append(record: Record<string, any>): JournalRecord;
  close(): void;
  spanHook(): (event: { type: 'span_start' | 'span_end'; span: Span }) => void;
  completedNodes(): Map<string, any>;
}

export declare function ensureSerializable<T = unknown>(value: unknown, label?: string): T;

// ---------------------------------------------------------------------------
// Agent loop and swarm
// ---------------------------------------------------------------------------

export interface RunAgentLoopOptions {
  agentName: string;
  model?: string;
  provider: Provider;
  system?: string;
  prompt: string;
  tools?: ToolRegistry;
  maxSteps?: number;
  temperature?: number;
  budget?: Budget;
  signal?: AbortSignal;
  tracer?: Tracer;
  parentSpan?: Span | null;
  maxToolResultBytes?: number;
  onMaxSteps?: 'error' | 'return';
}

export declare function runAgentLoop(options: RunAgentLoopOptions): Promise<AgentRunResult>;

export interface SwarmOptions {
  agentDefs: Record<string, AgentDef>;
  providers?: Record<string, Provider>;
  fallbackProvider?: Provider;
  baseTools?: ToolRegistry;
  tracer?: Tracer;
  budget?: Budget;
  maxDepth?: number;
  maxSpawns?: number;
  defaultMaxSteps?: number;
  maxToolResultBytes?: number;
  onMaxSteps?: 'error' | 'return';
}

export interface Swarm {
  agentNames: string[];
  getAgent(name: string): { def: AgentDef; provider: Provider };
  runChild(args: {
    agentName: string;
    prompt: string;
    depth?: number;
    signal?: AbortSignal;
    parentSpan?: Span | null;
    spawns?: { count: number };
  }): Promise<AgentRunResult>;
}

export declare function createSwarm(options: SwarmOptions): Swarm;

// ---------------------------------------------------------------------------
// Scheduler: runFlow
// ---------------------------------------------------------------------------

export type NodeStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped';

export type RunEventType =
  | 'run_start'
  | 'run_resume'
  | 'node_start'
  | 'node_end'
  | 'node_error'
  | 'node_retry'
  | 'node_skipped'
  | 'log'
  | 'run_end';

export interface RunEvent {
  type: RunEventType;
  [key: string]: any;
}

export interface RunFlowOptions {
  input?: Record<string, any>;
  providers?: Record<string, Provider>;
  provider?: Provider;
  agents?: Record<string, AgentDef>;
  tools?: ToolDefinition[];
  concurrency?: number;
  failFast?: boolean;
  budget?: Budget;
  journalPath?: string | null;
  resume?: boolean;
  signal?: AbortSignal;
  tracer?: Tracer;
  emitter?: { emit(type: string, payload: unknown): void };
  onEvent?: (event: RunEvent) => void;
  defaultRetries?: number;
  retry?: BackoffOptions;
  defaultTimeoutMs?: number;
  maxDepth?: number;
  maxSpawns?: number;
  defaultMaxSteps?: number;
  maxToolResultBytes?: number;
  onMaxSteps?: 'error' | 'return';
  runId?: string;
}

export interface FlowRunResult {
  runId: string;
  flow: string;
  status: 'ok' | 'failed' | 'aborted';
  results: Record<string, any>;
  errors: Array<{ nodeId: string; error: SerializedError }>;
  skipped: string[];
  nodeStatus: Record<string, NodeStatus>;
  usage: BudgetSnapshot;
  durationMs: number;
  journalPath: string | null;
  trace: Span[];
}

export declare function runFlow(flow: FlowDefinition, options?: RunFlowOptions): Promise<FlowRunResult>;

// ---------------------------------------------------------------------------
// Live dashboard
// ---------------------------------------------------------------------------

export interface AgentLook {
  skin: string;
  hair: string;
  hairHi: string;
  shirt: string;
  accent: string;
  style: number;
  glasses: boolean;
}

export type DashboardAgentStatus = 'working' | 'retrying' | 'ok' | 'failed' | 'aborted' | 'skipped' | 'queued';

export interface WorkSnapshot {
  ts: number;
  kind: 'start' | 'step' | 'tool' | 'done' | 'error' | 'retry' | 'skip' | 'subagent' | string;
  label: string;
  text: string;
}

export interface DashboardAgent {
  id: string;
  name: string;
  role: string;
  nodeId: string;
  desk: number;
  status: DashboardAgentStatus;
  statusLabel: string;
  attempt: number;
  model: string | null;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  steps: number;
  tools: string[];
  error: { name: string; message: string; code: string } | null;
  output: string;
  assignment: string;
  meta: string;
  snapshots: WorkSnapshot[];
  look: AgentLook;
}

export interface DashboardRun {
  file: string | null;
  flow: string;
  runId: string | null;
  status: 'working' | 'ok' | 'failed' | 'aborted' | string;
  input: Record<string, any>;
  resumed: boolean;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  floorSize: number;
  floorCount: number;
  agents: DashboardAgent[];
}

export interface DashboardRunSummary {
  file: string;
  flow: string;
  runId: string | null;
  status: string;
  startedAt: number;
  updatedAt: number;
  durationMs: number | null;
  nodes: number;
  working: number;
  tokens: number;
}

export interface DashboardState {
  generatedAt: number;
  dirName: string;
  floorSize: number;
  runs: DashboardRunSummary[];
  run: DashboardRun | null;
}

export declare function buildRunState(records: unknown[], options?: { file?: string | null }): DashboardRun;
export declare function dashboardState(options?: { dir?: string; run?: string | null }): DashboardState;
export declare function listRuns(dir: string): DashboardRunSummary[];
export declare function resolveRunFile(dir: string, requested?: string | null): string | null;
export declare function lookFor(name: string): AgentLook;
export declare function titleCase(value: string): string;

export interface DashboardServerOptions {
  dir?: string;
  publicDir?: string;
  version?: string;
  pollMs?: number;
  keepAliveMs?: number;
}

export interface DashboardListenInfo {
  port: number;
  host: string;
  url: string;
}

export interface DashboardServer {
  server: import('node:http').Server;
  dir: string;
  startWatching(): void;
  stopWatching(): void;
  broadcast(): void;
  listen(port?: number, host?: string, options?: { retries?: number }): Promise<DashboardListenInfo>;
  close(): Promise<void>;
}

export declare function createDashboardServer(options?: DashboardServerOptions): DashboardServer;
