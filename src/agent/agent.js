import {
  AbortError,
  BudgetExceededError,
  MaxStepsError,
  isAbortError,
} from '../core/errors.js';
import { normalizeResponse } from '../providers/provider.js';

const DEFAULT_MAX_TOOL_RESULT_CHARS = 65_536;

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new AbortError(signal.reason ? String(signal.reason) : 'Operation aborted');
}

export function addUsage(target, usage = {}) {
  target.inputTokens += usage.inputTokens ?? 0;
  target.outputTokens += usage.outputTokens ?? 0;
  target.totalTokens = target.inputTokens + target.outputTokens;
  return target;
}

export function stringifyToolResult(result, maxChars = DEFAULT_MAX_TOOL_RESULT_CHARS) {
  let text;
  if (typeof result === 'string') {
    text = result;
  } else {
    try {
      text = JSON.stringify(result ?? null);
    } catch {
      text = String(result);
    }
  }
  if (text === undefined) text = 'null';
  if (text.length > maxChars) {
    return `${text.slice(0, maxChars)}\n[truncated at ${maxChars} chars]`;
  }
  return text;
}

/**
 * Run a single agent to completion: chat with the provider, execute any tool
 * calls, feed results back, and repeat until the model answers without
 * requesting a tool or `maxSteps` is reached.
 *
 * Tool failures (including invalid arguments and unknown tools) are returned
 * to the model as error text so it can recover. Abort and budget errors stop
 * the loop immediately.
 */
export async function runAgentLoop({
  agentName,
  model,
  provider,
  system = '',
  prompt,
  tools,
  maxSteps = 8,
  temperature,
  budget,
  signal,
  tracer,
  parentSpan = null,
  maxToolResultBytes = DEFAULT_MAX_TOOL_RESULT_CHARS,
  onMaxSteps = 'error',
}) {
  const messages = [{ role: 'user', content: prompt }];
  const totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const toolDefinitions = tools && tools.definitions().length > 0 ? tools.definitions() : undefined;
  let lastText = '';
  let toolCallCount = 0;

  for (let step = 1; step <= maxSteps; step++) {
    throwIfAborted(signal);
    budget?.check();

    const llmSpan = tracer?.start({
      name: `${agentName}:step-${step}`,
      kind: 'llm',
      parentId: parentSpan?.id ?? null,
      attrs: { agent: agentName, model: model ?? null },
    });

    let response;
    try {
      const raw = await provider.chat({
        model,
        system,
        messages,
        tools: toolDefinitions,
        temperature,
        signal,
        agentName,
      });
      response = normalizeResponse(raw);
    } catch (error) {
      tracer?.end(llmSpan, { status: 'error', error });
      throw error;
    }

    addUsage(totals, response.usage);
    try {
      budget?.addUsage(response.usage, model ?? null);
    } catch (error) {
      tracer?.end(llmSpan, { status: 'error', error });
      throw error;
    }
    tracer?.end(llmSpan, {
      status: 'ok',
      attrs: {
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
        toolCalls: response.toolCalls.length,
      },
    });

    lastText = response.text || lastText;
    messages.push({ role: 'assistant', content: response.text ?? '', toolCalls: response.toolCalls });

    if (response.toolCalls.length === 0) {
      return {
        text: response.text ?? '',
        usage: totals,
        steps: step,
        toolCalls: toolCallCount,
        messages,
      };
    }

    for (const call of response.toolCalls) {
      throwIfAborted(signal);
      toolCallCount += 1;
      const toolSpan = tracer?.start({
        name: `tool:${call.name}`,
        kind: 'tool',
        parentId: llmSpan?.id ?? parentSpan?.id ?? null,
        attrs: { tool: call.name, agent: agentName },
      });

      let content;
      let isError = false;
      try {
        const result = await tools.execute(call.name, call.args ?? {}, {
          signal,
          span: toolSpan,
          tracer,
          budget,
          agentName,
        });
        content = stringifyToolResult(result, maxToolResultBytes);
        tracer?.end(toolSpan, { status: 'ok' });
      } catch (error) {
        if (isAbortError(error) || error instanceof BudgetExceededError) {
          tracer?.end(toolSpan, { status: 'error', error });
          throw error;
        }
        isError = true;
        content = `Error: ${error?.message ?? String(error)}`;
        tracer?.end(toolSpan, { status: 'error', error });
      }

      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content,
        ...(isError ? { isError: true } : {}),
      });
    }
  }

  if (onMaxSteps === 'return') {
    return { text: lastText, usage: totals, steps: maxSteps, toolCalls: toolCallCount, messages };
  }
  throw new MaxStepsError(`Agent "${agentName}" did not finish within ${maxSteps} steps`);
}
