import { createLlmEvent } from './events.mjs';
import { parseToolArguments } from './stream-events.mjs';

function nextTurnId() {
  return `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function responsesEndpoint(baseUrl) {
  const value = String(baseUrl || '').replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  return /\/responses$/i.test(value) ? value : `${value}/responses`;
}

function messageContent(message) {
  if (Array.isArray(message?.content)) return message.content;
  return String(message?.content ?? '');
}

// Responses 的历史不是 Chat Completions 的 assistant.tool_calls/tool 消息，
// 而是 function_call/function_call_output input item。普通消息仍保持 message item。
export function wireResponsesInput(messages = [], { nativeTools = false, replayReasoning = false } = {}) {
  const output = [];
  const source = Array.isArray(messages) ? messages : [];
  // DeepSeek Responses treats consecutive function_call items as the parallel
  // calls of one step; the first function_call_output ends that step. History
  // compaction can insert a system notice between a call and its result, so
  // collect outputs by call_id first and emit them together after all calls of
  // the original assistant turn.
  const toolOutputs = new Map();
  if (nativeTools) {
    for (const message of source) {
      if (message?.role === 'tool' && message.tool_call_id) {
        const id = String(message.tool_call_id);
        const values = toolOutputs.get(id) || [];
        values.push(message);
        toolOutputs.set(id, values);
      }
    }
  }
  const emittedToolOutputs = new Set();
  for (const message of source) {
    const { protected: _protected, tool_calls: toolCalls, tool_call_id: toolCallId, ...rest } = message || {};
    if (rest.role === 'tool' && nativeTools && toolCallId) {
      // Outputs are emitted after every call of their assistant turn below.
      continue;
    }
    // One reasoning item belongs to the whole assistant turn, before all call/output pairs.
    if (replayReasoning && nativeTools && rest.role === 'assistant' &&
        typeof rest.reasoning_content === 'string' && rest.reasoning_content.length) {
      output.push({ type: 'reasoning', content: [{ type: 'reasoning_text', text: rest.reasoning_content }] });
    }
    if (rest.role === 'assistant' && nativeTools && Array.isArray(toolCalls) && toolCalls.length) {
      if (String(rest.content ?? '').trim()) output.push({ type: 'message', role: 'assistant', content: messageContent(rest) });
      // DeepSeek Responses 把以 reasoning 项开头、连续的一组 function_call 当作同一步，
      // function_call_output 会结束这一步。并行调用必须先输出所有 call、再输出所有
      // output；交错成 call/output/call/output 时，第二个 call 会被判为缺少 reasoning_text。
      const pending = toolCalls.map((call, index) => {
        const functionCall = call?.function || call || {};
        const callId = String(call?.id || call?.call_id || `call_${output.length + index + 1}`);
        return {
          callId,
          item: {
            type: 'function_call',
            call_id: callId,
            name: String(functionCall.name || ''),
            arguments: typeof functionCall.arguments === 'string' ? functionCall.arguments : JSON.stringify(functionCall.arguments || {}),
          },
        };
      });
      for (const { item } of pending) output.push(item);
      for (const { callId } of pending) {
        for (const result of toolOutputs.get(callId) || []) {
          output.push({ type: 'function_call_output', call_id: callId, output: String(result.content ?? '') });
          emittedToolOutputs.add(result);
        }
      }
      continue;
    }
    if (rest.role === 'tool' && nativeTools && toolCallId) continue;
    if (rest.role === 'tool') {
      output.push({ role: 'user', content: String(rest.content ?? '') });
      continue;
    }
    output.push({ role: rest.role, content: messageContent(rest) });
  }
  // Preserve legacy conversion for unmatched tool results rather than silently
  // dropping them; valid native histories should have emitted every result.
  for (const message of source) {
    if (message?.role !== 'tool' || !nativeTools || !message.tool_call_id || emittedToolOutputs.has(message)) continue;
    output.push({ type: 'function_call_output', call_id: String(message.tool_call_id), output: String(message.content ?? '') });
  }
  return output;
}

export function responsesToolDefinitions(tools = []) {
  return tools.map((tool) => {
    const builtinType = String(tool?.type || '').trim();
    if (builtinType === 'web_search' || builtinType === 'web_search_2025_08_26') {
      return { type: builtinType };
    }
    const fn = tool?.function || tool || {};
    return {
      type: 'function',
      name: String(fn.name || tool.name || ''),
      description: String(fn.description || tool.description || '').slice(0, 1024),
      parameters: structuredClone(fn.parameters || tool.parameters || { type: 'object' }),
      ...(fn.strict != null || tool.strict != null ? { strict: Boolean(fn.strict ?? tool.strict) } : {}),
    };
  });
}

// 调用方使用协议无关的 { type:'function', name }；Responses API 不使用
// Chat Completions 风格的 function 包装。auto/required 和内置工具选择保持原样。
export function normalizeResponsesToolChoice(toolChoice) {
  if (!toolChoice || typeof toolChoice === 'string') return toolChoice || null;
  if (toolChoice.type !== 'function') return toolChoice;
  const name = String(toolChoice.name || toolChoice.function?.name || '').trim();
  if (!name) throw new Error('Responses tool_choice 缺少函数名称');
  return { type: 'function', name };
}

export function responsesReasoningPayload(thinking, provider) {
  if (thinking === false) {
    // DeepSeek Responses 在省略 reasoning 时默认开启思考；必须显式传 effort:none。
    if (provider.responsesReasoningToggle || provider.protocol === 'responses') return { reasoning: { effort: 'none' } };
    return {};
  }
  if (!provider.reasoningEffort && !provider.responsesReasoning) return {};
  return { reasoning: { effort: provider.reasoningEffort || 'medium' } };
}

export function responsesPayload({ provider, messages, maxOutputTokens, temperature = 0.2, jsonMode = false, thinking, tools = [], toolChoice = null, nativeTools = false, stream = false }) {
  // Responses API 的工具必须通过 tools 传入；联网搜索使用 DeepSeek 的内置
  // web_search tool，不使用 Chat Completions 风格的 webSearch 顶层开关。
  const responseTools = Array.isArray(tools) ? tools : [];
  const payload = {
    model: provider.model,
    input: wireResponsesInput(messages, {
      nativeTools, replayReasoning: thinking === true && /deepseek/i.test(provider.model),
    }),
    max_output_tokens: Math.min(maxOutputTokens || provider.maxOutputTokens, provider.maxOutputTokens),
    temperature,
  };
  if (stream) payload.stream = true;
  Object.assign(payload, responsesReasoningPayload(thinking, provider));
  if (responseTools.length) payload.tools = responsesToolDefinitions(responseTools);
  if (toolChoice) payload.tool_choice = normalizeResponsesToolChoice(toolChoice);
  if (jsonMode && !responseTools.length) payload.text = { format: { type: 'json_object' } };
  return payload;
}

function outputItems(data) {
  return Array.isArray(data?.output) ? data.output : [];
}

function outputText(data) {
  if (typeof data?.output_text === 'string') return data.output_text;
  return outputItems(data).flatMap((item) => Array.isArray(item?.content) ? item.content : [])
    .filter((part) => part?.type === 'output_text' || part?.type === 'text')
    .map((part) => String(part.text || '')).join('');
}

function outputReasoning(data) {
  return outputItems(data).flatMap((item) => {
    if (item?.type !== 'reasoning') return [];
    if (Array.isArray(item.content)) return item.content;
    if (Array.isArray(item.summary)) return item.summary;
    return [];
  }).map((part) => String(part.text || part.content || '')).join('');
}

function normalizeResponsesUsage(usage = {}) {
  const reasoningTokens = usage.output_tokens_details?.reasoning_tokens
    ?? usage.completion_tokens_details?.reasoning_tokens;
  return {
    ...usage,
    prompt_tokens: usage.prompt_tokens ?? usage.input_tokens,
    completion_tokens: usage.completion_tokens ?? usage.output_tokens,
    ...(reasoningTokens == null ? {} : {
      completion_tokens_details: { ...(usage.completion_tokens_details || {}), reasoning_tokens: reasoningTokens },
    }),
  };
}

export function normalizeResponsesToolCalls(data) {
  return outputItems(data).flatMap((item, index) => {
    if (item?.type === 'web_search_call') {
      return [{
        id: String(item.id || `web_search_${index + 1}`),
        name: 'web_search',
        input: item.action || item.input || {},
        providerExecuted: true,
        status: item.status || null,
      }];
    }
    if (item?.type !== 'function_call') return [];
    const name = String(item.name || '').trim();
    if (!name) throw new Error(`工具调用 #${index + 1} 缺少名称`);
    let input;
    try {
      input = parseToolArguments(item.arguments ?? item.input);
    } catch (error) {
      throw Object.assign(new Error(`工具 ${name} 参数不是合法 JSON：${error.message}`), {
        code: 'INVALID_TOOL_ARGUMENTS',
        cause: error,
      });
    }
    return [{
      id: String(item.call_id || item.id || `call_${index + 1}`),
      name,
      input,
      providerExecuted: false,
    }];
  });
}

export function normalizeResponsesResponse(data, providerName = 'Responses') {
  const toolCalls = normalizeResponsesToolCalls(data);
  const content = outputText(data);
  const reasoning = outputReasoning(data);
  const status = String(data?.status || 'completed');
  const incompleteReason = data?.incomplete_details?.reason || data?.response?.incomplete_details?.reason;
  // Responses API uses max_output_tokens for the same truncation condition
  // that Chat Completions reports as finish_reason=length. Normalize it so
  // gateway adaptive retries are not skipped.
  const finishReason = status === 'completed'
    ? 'stop'
    : status === 'incomplete'
      ? (['length', 'max_output_tokens', 'max_tokens', 'token_limit'].includes(String(incompleteReason)) ? 'length' : (incompleteReason || 'length'))
      : status;
  if (status === 'failed' || data?.error) throw new Error(`${providerName} ${data.error?.message || 'Responses 响应失败'}`);
  if (!content.trim() && !toolCalls.length) throw new Error(`${providerName} 未返回文本内容（status=${status}）`);
  return { content, reasoning, usage: normalizeResponsesUsage(data?.usage || {}), id: data?.id || null, finishReason, toolCalls };
}

async function* readResponsesSseFrames(response) {
  if (!response.body) throw new Error('未返回流式响应体');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = '';
  let dataLines = [];
  const flush = () => {
    if (!dataLines.length) return null;
    const dataText = dataLines.join('\n').trim();
    const result = { event: eventName, data: dataText };
    eventName = '';
    dataLines = [];
    if (!dataText || dataText === '[DONE]') return { ...result, done: true };
    try { return { ...result, data: JSON.parse(dataText) }; }
    catch { return { ...result, parseError: dataText.slice(0, 500) }; }
  };
  try {
    const consume = function* (line) {
      if (line === '') { const frame = flush(); if (frame) yield frame; return; }
      if (line.startsWith(':')) return;
      const separator = line.indexOf(':');
      const field = separator < 0 ? line : line.slice(0, separator);
      const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
      if (field === 'event') eventName = value;
      if (field === 'data') dataLines.push(value);
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) yield* consume(line);
    }
    buffer += decoder.decode();
    if (buffer) yield* consume(buffer);
    const frame = flush();
    if (frame) yield frame;
  } finally { try { reader.releaseLock?.(); } catch {} }
}

function eventPayload(frame) {
  return frame?.data && typeof frame.data === 'object' ? frame.data : {};
}

export async function* responsesEvents(response, { turnId = nextTurnId() } = {}) {
  let sequence = 0;
  let responseId = null;
  let finishReason = null;
  let textStarted = false;
  let reasoningStarted = false;
  let usage = null;
  const textBlockId = `${turnId}:text`;
  const reasoningBlockId = `${turnId}:reasoning`;
  const toolStates = new Map();
  const webSearchInput = (item = {}) => item.action || item.input || {};
  const emit = (type, payload = {}) => createLlmEvent(type, { turnId, seq: ++sequence, ...payload });
  yield emit('turn-start');
  for await (const frame of readResponsesSseFrames(response)) {
    if (frame.done) break;
    if (frame.parseError) { yield emit('error', { code: 'LLM_SSE_INVALID_JSON', message: 'Responses 流式事件不是合法 JSON', raw: frame.parseError, retryable: true }); return; }
    const data = eventPayload(frame);
    const eventType = String(frame.event || data.type || '').trim();
    const responseData = data.response || {};
    responseId = data.response_id || data.id || responseData.id || responseId;
    usage = data.usage || responseData.usage || usage;
    if (eventType === 'response.output_text.delta') {
      const text = data.delta ?? data.text ?? '';
      if (text) {
        if (!textStarted) { textStarted = true; yield emit('text-start', { blockId: textBlockId }); }
        yield emit('text-delta', { blockId: textBlockId, text: String(text) });
      }
    } else if (eventType === 'response.reasoning_text.delta' || eventType === 'response.reasoning_summary_text.delta' || eventType === 'response.reasoning.delta') {
      const text = data.delta ?? data.text ?? '';
      if (text) {
        if (!reasoningStarted) { reasoningStarted = true; yield emit('reasoning-start', { blockId: reasoningBlockId }); }
        yield emit('reasoning-delta', { blockId: reasoningBlockId, text: String(text) });
      }
    } else if (eventType === 'response.output_item.added') {
      const item = data.item || {};
      if (item.type === 'function_call') {
        const callId = String(item.call_id || item.id || `${turnId}:call:${toolStates.size}`);
        toolStates.set(String(item.id || callId), { callId, name: String(item.name || ''), arguments: String(item.arguments || ''), started: false, providerExecuted: false });
      } else if (item.type === 'web_search_call') {
        const callId = String(item.id || `${turnId}:web_search:${toolStates.size}`);
        toolStates.set(callId, { callId, name: 'web_search', input: webSearchInput(item), arguments: '', started: false,
          providerExecuted: true, status: item.status || null });
      }
    } else if (eventType.startsWith('response.web_search_call.')) {
      const key = String(data.item_id || data.id || data.call_id || `${turnId}:web_search:${data.output_index ?? 0}`);
      const state = toolStates.get(key) || { callId: key, name: 'web_search', input: {}, arguments: '', started: false, providerExecuted: true };
      if (data.action) state.input = data.action;
      else if (data.query && !state.input?.query) state.input = { ...(state.input || {}), query: data.query };
      state.status = eventType.slice('response.web_search_call.'.length) || state.status;
      toolStates.set(key, state);
    } else if (eventType === 'response.function_call_arguments.delta') {
      const key = String(data.item_id || data.output_index || data.call_id || '0');
      const state = toolStates.get(key) || { callId: String(data.call_id || `${turnId}:call:${key}`), name: String(data.name || ''), arguments: '', started: false, providerExecuted: false };
      if (data.call_id) state.callId = String(data.call_id);
      if (data.name) state.name = String(data.name);
      if (!state.started) { state.started = true; yield emit('tool-input-start', { callId: state.callId, name: state.name }); }
      const delta = String(data.delta || '');
      if (delta) { state.arguments += delta; yield emit('tool-input-delta', { callId: state.callId, name: state.name, delta }); }
      toolStates.set(key, state);
    } else if (eventType === 'response.output_item.done') {
      const item = data.item || {};
      if (item.type === 'function_call') {
        const key = String(item.id || item.call_id || data.output_index || toolStates.size);
        const state = toolStates.get(key) || { callId: String(item.call_id || item.id), name: String(item.name || ''), arguments: '', started: false, providerExecuted: false };
        state.callId = String(item.call_id || state.callId);
        state.name = String(item.name || state.name);
        state.arguments = String(item.arguments ?? state.arguments);
        if (!state.started) { state.started = true; yield emit('tool-input-start', { callId: state.callId, name: state.name }); }
        toolStates.set(key, state);
      } else if (item.type === 'web_search_call') {
        const key = String(item.id || `${turnId}:web_search:${data.output_index ?? toolStates.size}`);
        const state = toolStates.get(key) || { callId: key, name: 'web_search', input: {}, arguments: '', started: false, providerExecuted: true };
        state.input = webSearchInput(item);
        state.status = item.status || state.status;
        toolStates.set(key, state);
      }
    } else if (eventType === 'response.completed') {
      finishReason = 'stop';
    } else if (eventType === 'response.incomplete') {
      const reason = responseData.incomplete_details?.reason || data.incomplete_details?.reason || 'length';
      finishReason = ['length', 'max_output_tokens', 'max_tokens', 'token_limit'].includes(String(reason)) ? 'length' : reason;
    } else if (eventType === 'response.failed') {
      yield emit('error', { code: 'LLM_RESPONSES_FAILED', message: data.error?.message || responseData.error?.message || 'Responses 流式响应失败', retryable: true });
      return;
    }
  }
  if (textStarted) yield emit('text-end', { blockId: textBlockId });
  if (reasoningStarted) yield emit('reasoning-end', { blockId: reasoningBlockId });
  for (const state of toolStates.values()) {
    if (state.providerExecuted) {
      yield emit('tool-call', { callId: state.callId, name: state.name, input: state.input || {}, providerExecuted: true });
      continue;
    }
    yield emit('tool-input-end', { callId: state.callId, name: state.name });
    try { yield emit('tool-call', { callId: state.callId, name: state.name, input: parseToolArguments(state.arguments), providerExecuted: false }); }
    catch (error) { yield emit('tool-error', { callId: state.callId, name: state.name, code: 'INVALID_TOOL_ARGUMENTS', message: `工具参数不是合法 JSON：${error.message}`, retryable: true }); }
  }
  if (usage) yield emit('usage', { usage: normalizeResponsesUsage(usage) });
  if (!finishReason) { yield emit('error', { code: 'LLM_STREAM_INCOMPLETE', message: 'Responses 流式响应结束前未收到终止事件', retryable: true }); return; }
  yield emit('finish', { reason: finishReason, responseId });
}
