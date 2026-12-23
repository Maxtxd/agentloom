/**
 * Error hierarchy for Agentloom. Every error carries a stable `code` so
 * callers can branch on failure class without string-matching messages.
 */

export class AgentloomError extends Error {
  constructor(message, { code = 'E_AGENTLOOM', cause, details } = {}) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export class GraphError extends AgentloomError {
  constructor(message, options = {}) {
    super(message, { code: 'E_GRAPH', ...options });
  }
}

export class BudgetExceededError extends AgentloomError {
  constructor(message, options = {}) {
    super(message, { code: 'E_BUDGET', ...options });
  }
}

export class TimeoutError extends AgentloomError {
  constructor(message, options = {}) {
    super(message, { code: 'E_TIMEOUT', ...options });
  }
}

export class AbortError extends AgentloomError {
  constructor(message = 'Operation aborted', options = {}) {
    super(message, { code: 'E_ABORT', ...options });
  }
}

export class MaxStepsError extends AgentloomError {
  constructor(message, options = {}) {
    super(message, { code: 'E_MAX_STEPS', ...options });
  }
}

export class ProviderError extends AgentloomError {
  constructor(message, { status, body, ...options } = {}) {
    super(message, { code: 'E_PROVIDER', ...options });
    if (status !== undefined) this.status = status;
    if (body !== undefined) this.body = body;
  }
}

export class ToolError extends AgentloomError {
  constructor(message, options = {}) {
    super(message, { code: 'E_TOOL', ...options });
  }
}

export function isAbortError(error) {
  return error?.code === 'E_ABORT' || error?.name === 'AbortError';
}

export function isTimeoutError(error) {
  return error?.code === 'E_TIMEOUT' || error?.name === 'TimeoutError';
}

/**
 * Convert an AbortSignal reason into an Error. AbortSignal.any preserves the
 * reason of whichever signal fired first, which may be a plain string.
 */
export function reasonToError(reason, fallback = 'Operation aborted') {
  if (reason instanceof Error) return reason;
  return new AbortError(reason === undefined ? fallback : String(reason));
}

export function abortReasonToError(signal, fallback = 'Operation aborted') {
  return reasonToError(signal?.reason, fallback);
}

export function serializeError(error) {
  if (error === null || error === undefined) return { name: 'Error', message: 'Unknown error', code: 'E_UNKNOWN' };
  if (typeof error !== 'object') return { name: 'Error', message: String(error), code: 'E_UNKNOWN' };
  return {
    name: error.name ?? 'Error',
    message: error.message ?? String(error),
    code: error.code ?? 'E_UNKNOWN',
    ...(error.status !== undefined ? { status: error.status } : {}),
  };
}
