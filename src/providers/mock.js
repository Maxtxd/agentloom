import { normalizeResponse, estimateTokens, lastUserText } from './provider.js';
import { ProviderError } from '../core/errors.js';

/**
 * Deterministic in-memory provider for tests, local dry runs (`--mock`), and
 * examples. Responses can be scripted up-front, supplied by a handler
 * function, or generated as an echo.
 *
 * A scripted response may be:
 *   - a string (assistant text)
 *   - an object { text, toolCalls, usage }
 *   - { throw: error } to simulate a provider failure
 */
export class MockProvider {
  constructor({ responses = [], handler = null, name = 'mock', model = 'mock-1', echo = true } = {}) {
    this.name = name;
    this.model = model;
    this.responses = [...responses];
    this.handler = handler;
    this.echo = echo;
    this.calls = [];
  }

  async chat(request) {
    // Snapshot the running transcript so later steps cannot mutate what a test
    // inspects in `calls` after the loop finishes.
    this.calls.push({ ...request, messages: [...(request.messages ?? [])] });
    let response;
    if (typeof this.handler === 'function') {
      response = await this.handler(request, this.calls.length - 1);
    } else if (this.responses.length > 0) {
      response = this.responses.shift();
    } else if (this.echo) {
      const prompt = lastUserText(request.messages).replace(/\s+/g, ' ').trim();
      const excerpt = prompt.length > 160 ? `${prompt.slice(0, 160)}...` : prompt;
      response = `[mock:${request.agentName ?? 'agent'}] ${excerpt}`;
    } else {
      throw new ProviderError('MockProvider has no scripted response left', { status: 500 });
    }

    if (response && typeof response === 'object' && response.throw) {
      throw response.throw;
    }
    if (typeof response === 'string') response = { text: response };
    const normalized = normalizeResponse(response);

    // When a script omits usage, synthesise plausible values so budgets and
    // journals are exercised in tests.
    if (!response || response.usage === undefined) {
      const promptText = [
        request.system ?? '',
        ...request.messages.map((message) => message.content ?? ''),
      ].join('\n');
      const inputTokens = estimateTokens(promptText);
      const outputTokens = estimateTokens(normalized.text + JSON.stringify(normalized.toolCalls));
      normalized.usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
    }
    return normalized;
  }
}
