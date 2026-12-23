import { ProviderError } from '../core/errors.js';
import { normalizeResponse } from './provider.js';

/**
 * Convert canonical messages to Anthropic Messages API format.
 *
 * Anthropic requires tool_result blocks to live inside a user message, so
 * consecutive tool messages are merged into one user message of blocks.
 * Text-only user and assistant messages stay plain strings.
 */
export function toAnthropicMessages({ system, messages = [] }) {
  const out = [];
  for (const message of messages) {
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      const blocks = [];
      if (message.content) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args ?? {} });
      }
      out.push({
        role: 'assistant',
        content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }],
      });
    } else if (message.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: String(message.content ?? ''),
      };
      const previous = out[out.length - 1];
      if (previous && previous.role === 'user' && previous.__toolResults) {
        previous.content.push(block);
      } else {
        out.push({ role: 'user', content: [block], __toolResults: true });
      }
    }
  }
  return {
    system: system || undefined,
    messages: out.map(({ __toolResults, ...rest }) => rest),
  };
}

export function toAnthropicTools(tools = []) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    input_schema: tool.parameters ?? { type: 'object', properties: {} },
  }));
}

export function parseAnthropicResponse(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const text = blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('');
  const toolCalls = blocks
    .filter((block) => block.type === 'tool_use')
    .map((block, index) => ({
      id: block.id ?? `toolu_${index + 1}`,
      name: block.name ?? '',
      args: block.input && typeof block.input === 'object' ? block.input : {},
    }));
  const usage = data?.usage ?? {};
  return normalizeResponse({
    text,
    toolCalls,
    usage: {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
    },
    stopReason: data?.stop_reason ?? undefined,
  });
}

export class AnthropicProvider {
  constructor({
    apiKey = process.env.ANTHROPIC_API_KEY,
    baseUrl = process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
    model = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5',
    version = '2023-06-01',
    maxTokens = 4096,
    fetchImpl = globalThis.fetch,
    headers = {},
    name = 'anthropic',
  } = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new ProviderError('AnthropicProvider needs a fetch implementation (Node >= 20)');
    }
    this.name = name;
    this.apiKey = apiKey;
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.model = model;
    this.version = version;
    this.maxTokens = maxTokens;
    this.fetchImpl = fetchImpl;
    this.headers = headers;
  }

  async chat(request) {
    if (!this.apiKey) {
      throw new ProviderError(
        'Anthropic provider has no API key. Set ANTHROPIC_API_KEY or pass apiKey.',
        { status: 401 },
      );
    }
    const converted = toAnthropicMessages(request);
    const body = {
      model: request.model || this.model,
      max_tokens: this.maxTokens,
      messages: converted.messages,
    };
    if (converted.system) body.system = converted.system;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (Array.isArray(request.tools) && request.tools.length > 0) {
      body.tools = toAnthropicTools(request.tools);
    }

    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': this.version,
          ...this.headers,
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error;
      throw new ProviderError(`Anthropic request failed: ${error.message}`, { cause: error });
    }

    const text = await response.text();
    if (!response.ok) {
      throw new ProviderError(
        `Anthropic request failed with ${response.status}: ${truncate(text, 300)}`,
        { status: response.status, body: truncate(text, 2000) },
      );
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ProviderError('Anthropic returned a non-JSON response', { status: response.status, body: truncate(text, 500) });
    }
    return parseAnthropicResponse(data);
  }
}

function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}...` : text;
}
