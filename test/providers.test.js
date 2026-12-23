import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MockProvider,
  OpenAIProvider,
  OllamaProvider,
  AnthropicProvider,
  toOpenAIMessages,
  toOpenAITools,
  parseOpenAIResponse,
  toAnthropicMessages,
  toAnthropicTools,
  parseAnthropicResponse,
  normalizeResponse,
  estimateTokens,
  ProviderError,
} from '../src/index.js';

test('normalizeResponse fills defaults and totals usage', () => {
  const result = normalizeResponse({ text: 'hi', usage: { inputTokens: 2, outputTokens: 3 } });
  assert.equal(result.text, 'hi');
  assert.deepEqual(result.toolCalls, []);
  assert.deepEqual(result.usage, { inputTokens: 2, outputTokens: 3, totalTokens: 5 });
  assert.equal(result.stopReason, 'end_turn');

  const withTool = normalizeResponse({ toolCalls: [{ name: 'x' }] });
  assert.equal(withTool.toolCalls[0].id, 'call_1');
  assert.deepEqual(withTool.toolCalls[0].args, {});
  assert.equal(withTool.stopReason, 'tool_use');
  assert.ok(estimateTokens('abcd') >= 1);
  assert.equal(estimateTokens(''), 0);
});

test('MockProvider scripts strings, objects, handlers, and throws', async () => {
  const provider = new MockProvider({
    responses: [
      'plain text',
      { text: 'with tool', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a' } }], usage: { inputTokens: 1, outputTokens: 2 } },
      { throw: new ProviderError('rate limited', { status: 429 }) },
    ],
  });
  const request = { messages: [{ role: 'user', content: 'hello' }], agentName: 'tester' };

  const first = await provider.chat(request);
  assert.equal(first.text, 'plain text');
  assert.ok(first.usage.totalTokens > 0);

  const second = await provider.chat(request);
  assert.equal(second.toolCalls[0].name, 'read_file');
  assert.deepEqual(second.usage, { inputTokens: 1, outputTokens: 2, totalTokens: 3 });

  await assert.rejects(provider.chat(request), (error) => error instanceof ProviderError && error.status === 429);
  assert.equal(provider.calls.length, 3);

  const echo = new MockProvider();
  const echoed = await echo.chat({ messages: [{ role: 'user', content: 'ping me' }], agentName: 'echo' });
  assert.equal(echoed.text, '[mock:echo] ping me');
});

test('MockProvider calls a handler with the request and call index', async () => {
  const seen = [];
  const provider = new MockProvider({
    handler: (request, index) => {
      seen.push([request.agentName, index]);
      return `reply-${index}`;
    },
  });
  assert.equal((await provider.chat({ agentName: 'a', messages: [] })).text, 'reply-0');
  assert.equal((await provider.chat({ agentName: 'b', messages: [] })).text, 'reply-1');
  assert.deepEqual(seen, [['a', 0], ['b', 1]]);
  await assert.rejects(new MockProvider({ echo: false }).chat({ messages: [] }), /no scripted response/);
});

test('OpenAI conversion handles system, assistant tool calls, and tool results', () => {
  const messages = toOpenAIMessages({
    system: 'be terse',
    messages: [
      { role: 'user', content: 'read a' },
      { role: 'assistant', content: 'sure', toolCalls: [{ id: 'c1', name: 'read', args: { p: 'a' } }] },
      { role: 'tool', toolCallId: 'c1', name: 'read', content: 'file body' },
      { role: 'assistant', content: '', toolCalls: [] },
    ],
  });
  assert.deepEqual(messages[0], { role: 'system', content: 'be terse' });
  assert.deepEqual(messages[1], { role: 'user', content: 'read a' });
  assert.deepEqual(messages[2], {
    role: 'assistant',
    content: 'sure',
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"p":"a"}' } }],
  });
  assert.deepEqual(messages[3], { role: 'tool', tool_call_id: 'c1', content: 'file body' });
  assert.deepEqual(messages[4], { role: 'assistant', content: null });

  const tools = toOpenAITools([{ name: 'read', description: 'Read', parameters: { type: 'object' } }]);
  assert.equal(tools[0].type, 'function');
  assert.equal(tools[0].function.name, 'read');
});

test('parseOpenAIResponse extracts text, tool calls, and invalid-JSON args', () => {
  const parsed = parseOpenAIResponse({
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: 'thinking',
          tool_calls: [
            { id: 'call_a', function: { name: 'read', arguments: '{"path":"x"}' } },
            { id: 'call_b', function: { name: 'broken', arguments: '{oops' } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
  });
  assert.equal(parsed.text, 'thinking');
  assert.deepEqual(parsed.toolCalls[0].args, { path: 'x' });
  assert.deepEqual(parsed.toolCalls[1].args, { __raw: '{oops' });
  assert.equal(parsed.usage.totalTokens, 14);
  assert.equal(parsed.stopReason, 'tool_calls');
});

test('OpenAIProvider sends the right HTTP request and parses the response', async () => {
  let captured;
  const fakeFetch = async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: 'hello from openai' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        }),
    };
  };
  const provider = new OpenAIProvider({ apiKey: 'sk-test', baseUrl: 'https://api.example/v1/', model: 'm-1', fetchImpl: fakeFetch, headers: { 'x-extra': '1' } });
  const result = await provider.chat({
    system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'read', description: 'Read', parameters: { type: 'object', properties: {} } }],
    temperature: 0.2,
    signal: undefined,
  });
  assert.equal(captured.url, 'https://api.example/v1/chat/completions');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.authorization, 'Bearer sk-test');
  assert.equal(captured.init.headers['x-extra'], '1');
  assert.equal(captured.body.model, 'm-1');
  assert.equal(captured.body.temperature, 0.2);
  assert.equal(captured.body.tool_choice, 'auto');
  assert.equal(captured.body.messages[0].role, 'system');
  assert.equal(result.text, 'hello from openai');
  assert.deepEqual(result.usage, { inputTokens: 5, outputTokens: 3, totalTokens: 8 });
});

test('OpenAIProvider omits tools when none and surfaces HTTP and network errors', async () => {
  const bodies = [];
  const provider = new OpenAIProvider({
    apiKey: 'k',
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return { ok: false, status: 429, text: async () => '{"error":"slow down"}' };
    },
  });
  await assert.rejects(
    provider.chat({ messages: [{ role: 'user', content: 'x' }] }),
    (error) => error instanceof ProviderError && error.status === 429 && /429/.test(error.message),
  );
  assert.equal('tools' in bodies[0], false);

  const network = new OpenAIProvider({ apiKey: 'k', fetchImpl: async () => { throw new Error('socket hang up'); } });
  await assert.rejects(network.chat({ messages: [] }), /OpenAI request failed: socket hang up/);

  const noKey = new OpenAIProvider({ apiKey: '' });
  await assert.rejects(noKey.chat({ messages: [] }), /no API key/);

  const aborting = new OpenAIProvider({ apiKey: 'k', fetchImpl: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } });
  await assert.rejects(aborting.chat({ messages: [] }), (error) => error.name === 'AbortError');

  const badJson = new OpenAIProvider({ apiKey: 'k', fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'not json' }) });
  await assert.rejects(badJson.chat({ messages: [] }), /non-JSON/);
});

test('OllamaProvider points at the local OpenAI-compatible endpoint', async () => {
  let url;
  const provider = new OllamaProvider({
    host: 'http://localhost:1234',
    model: 'qwen',
    fetchImpl: async (target) => {
      url = target;
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) };
    },
  });
  const result = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(url, 'http://localhost:1234/v1/chat/completions');
  assert.equal(result.text, 'ok');
});

test('Anthropic conversion groups tool results into a single user message', () => {
  const converted = toAnthropicMessages({
    system: 'sys',
    messages: [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'a', args: {} }, { id: 't2', name: 'b', args: { x: 1 } }] },
      { role: 'tool', toolCallId: 't1', content: 'r1' },
      { role: 'tool', toolCallId: 't2', content: 'r2' },
      { role: 'assistant', content: 'done' },
    ],
  });
  assert.equal(converted.system, 'sys');
  assert.equal(converted.messages.length, 4);
  assert.deepEqual(converted.messages[1].content[0], { type: 'tool_use', id: 't1', name: 'a', input: {} });
  assert.deepEqual(converted.messages[2].content, [
    { type: 'tool_result', tool_use_id: 't1', content: 'r1' },
    { type: 'tool_result', tool_use_id: 't2', content: 'r2' },
  ]);
  assert.deepEqual(converted.messages[3], { role: 'assistant', content: [{ type: 'text', text: 'done' }] });
  assert.deepEqual(toAnthropicTools([{ name: 'a', parameters: { type: 'object' } }])[0].input_schema, { type: 'object' });
});

test('parseAnthropicResponse extracts text and tool use blocks', () => {
  const parsed = parseAnthropicResponse({
    content: [
      { type: 'text', text: 'a ' },
      { type: 'text', text: 'b' },
      { type: 'tool_use', id: 'tu_1', name: 'read', input: { path: 'x' } },
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 7, output_tokens: 2 },
  });
  assert.equal(parsed.text, 'a b');
  assert.deepEqual(parsed.toolCalls, [{ id: 'tu_1', name: 'read', args: { path: 'x' } }]);
  assert.deepEqual(parsed.usage, { inputTokens: 7, outputTokens: 2, totalTokens: 9 });
  assert.equal(parsed.stopReason, 'tool_use');
});

test('AnthropicProvider sends headers and body and surfaces errors', async () => {
  let captured;
  const provider = new AnthropicProvider({
    apiKey: 'ak',
    baseUrl: 'https://api.anthropic.test',
    model: 'claude-x',
    maxTokens: 512,
    fetchImpl: async (url, init) => {
      captured = { url, init, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 3, output_tokens: 2 }, stop_reason: 'end_turn' }),
      };
    },
  });
  const result = await provider.chat({
    system: 's',
    messages: [{ role: 'user', content: 'u' }],
    tools: [{ name: 't', description: 'd', parameters: { type: 'object', properties: {} } }],
  });
  assert.equal(captured.url, 'https://api.anthropic.test/v1/messages');
  assert.equal(captured.init.headers['x-api-key'], 'ak');
  assert.equal(captured.init.headers['anthropic-version'], '2023-06-01');
  assert.equal(captured.body.model, 'claude-x');
  assert.equal(captured.body.max_tokens, 512);
  assert.equal(captured.body.system, 's');
  assert.equal(captured.body.tools[0].name, 't');
  assert.equal(result.text, 'hi');

  const failing = new AnthropicProvider({
    apiKey: 'ak',
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'server error' }),
  });
  await assert.rejects(failing.chat({ messages: [{ role: 'user', content: 'x' }] }), (error) => error instanceof ProviderError && error.status === 500);
  await assert.rejects(new AnthropicProvider({ apiKey: '' }).chat({ messages: [] }), /no API key/);
});
