/**
 * Canonical provider contract used inside Agentloom.
 *
 * Request:  { model, system, messages, tools, temperature, signal, agentName }
 *   messages: [{ role: 'user', content },
 *              { role: 'assistant', content, toolCalls: [{ id, name, args }] },
 *              { role: 'tool', toolCallId, name, content, isError? }]
 *   tools:    [{ name, description, parameters }]
 * Response: { text, toolCalls: [{ id, name, args }], usage: { inputTokens,
 *             outputTokens, totalTokens }, stopReason }
 */

export function normalizeUsage(usage = {}) {
  const inputTokens = Number(usage.inputTokens ?? 0) || 0;
  const outputTokens = Number(usage.outputTokens ?? 0) || 0;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
  };
}

export function normalizeResponse(response) {
  const source = response && typeof response === 'object' ? response : { text: String(response ?? '') };
  const text = typeof source.text === 'string' ? source.text : '';
  const toolCalls = Array.isArray(source.toolCalls)
    ? source.toolCalls.map((call, index) => ({
        id: call.id ?? `call_${index + 1}`,
        name: call.name ?? '',
        args: call.args && typeof call.args === 'object' ? call.args : {},
      }))
    : [];
  return {
    text,
    toolCalls,
    usage: normalizeUsage(source.usage),
    stopReason: source.stopReason ?? (toolCalls.length > 0 ? 'tool_use' : 'end_turn'),
  };
}

export function estimateTokens(text) {
  const value = String(text ?? '');
  if (value.length === 0) return 0;
  return Math.max(1, Math.ceil(value.length / 4));
}

export function lastUserText(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return String(messages[i].content ?? '');
  }
  return '';
}
