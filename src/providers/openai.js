import { ProviderError } from '../core/errors.js';
import { DEFAULT_MODEL } from '../defaults.js';
import { normalizeResponse } from './provider.js';

/**
 * Convert canonical messages to OpenAI Chat Completions format.
 */
export function toOpenAIMessages({ system, messages = [] }) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const message of messages) {
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      const converted = { role: 'assistant', content: message.content || null };
      if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
        converted.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.args ?? {}),
          },
        }));
      }
      out.push(converted);
    } else if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: String(message.content ?? ''),
      });
    }
  }
  return out;
}

export function toOpenAITools(tools = []) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.parameters ?? { type: 'object', properties: {} },
    },
  }));
}

export function parseOpenAIResponse(data) {
  const choice = data?.choices?.[0];
  const message = choice?.message ?? {};
  const toolCalls = (message.tool_calls ?? []).map((call, index) => {
    let args = {};
    const raw = call.function?.arguments;
    if (typeof raw === 'string' && raw.trim() !== '') {
      try {
        args = JSON.parse(raw);
      } catch {
        // The model produced invalid JSON; surface it so the agent loop can
        // report the validation error back and let the model retry.
        args = { __raw: raw };
      }
    } else if (raw && typeof raw === 'object') {
      args = raw;
    }
    return {
      id: call.id ?? `call_${index + 1}`,
      name: call.function?.name ?? '',
      args,
    };
  });
  const usage = data?.usage ?? {};
  const normalized = normalizeResponse({
    text: typeof message.content === 'string' ? message.content : '',
    toolCalls,
    usage: {
      inputTokens: usage.prompt_tokens ?? 0,
      outputTokens: usage.completion_tokens ?? 0,
    },
    stopReason: choice?.finish_reason ?? undefined,
  });
  return normalized;
}

export class OpenAIProvider {
  constructor({
    apiKey = process.env.OPENAI_API_KEY,
    baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    model = process.env.OPENAI_MODEL ?? DEFAULT_MODEL,
    fetchImpl = globalThis.fetch,
    headers = {},
    name = 'openai',
  } = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new ProviderError('OpenAIProvider needs a fetch implementation (Node >= 20)');
    }
    this.name = name;
    this.apiKey = apiKey;
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.model = model;
    this.fetchImpl = fetchImpl;
    this.headers = headers;
  }

  async chat(request) {
    if (!this.apiKey) {
      throw new ProviderError(
        'OpenAI provider has no API key. Set OPENAI_API_KEY or pass apiKey.',
        { status: 401 },
      );
    }
    const body = {
      model: request.model || this.model,
      messages: toOpenAIMessages(request),
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (Array.isArray(request.tools) && request.tools.length > 0) {
      body.tools = toOpenAITools(request.tools);
      body.tool_choice = 'auto';
    }

    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          ...this.headers,
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error;
      throw new ProviderError(`OpenAI request failed: ${error.message}`, { cause: error });
    }

    const text = await response.text();
    if (!response.ok) {
      throw new ProviderError(
        `OpenAI request failed with ${response.status}: ${truncate(text, 300)}`,
        { status: response.status, body: truncate(text, 2000) },
      );
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ProviderError('OpenAI returned a non-JSON response', { status: response.status, body: truncate(text, 500) });
    }
    return parseOpenAIResponse(data);
  }
}

/**
 * Ollama exposes an OpenAI-compatible endpoint at /v1. This subclass just
 * fills in the defaults so flows can say `provider: 'ollama'`.
 */
export class OllamaProvider extends OpenAIProvider {
  constructor({
    host = process.env.OLLAMA_HOST ?? 'http://localhost:11434',
    model = process.env.OLLAMA_MODEL ?? 'llama3.2',
    fetchImpl = globalThis.fetch,
    ...rest
  } = {}) {
    super({
      apiKey: 'ollama',
      baseUrl: `${String(host).replace(/\/+$/, '')}/v1`,
      model,
      fetchImpl,
      name: 'ollama',
      ...rest,
    });
  }
}

function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}...` : text;
}
