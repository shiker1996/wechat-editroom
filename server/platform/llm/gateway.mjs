import { createHash } from 'node:crypto';
import { compactMessages, contextBudget, estimateTokens, SUMMARY_SYSTEM_PROMPT } from './context-manager.mjs';
import { webSearch as tavilySearch, formatSearchResults } from './web-search.mjs';
import { outputBudgetFor, TRUNCATION_RETRY_SYSTEM_PROMPT } from './output-budget.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { applyModelProviderConfiguration } from '../extensions/model-provider-configuration.mjs';
import { chatCompletionsEvents, normalizeChatToolCalls, normalizeChatToolChoice } from './stream-events.mjs';
import { normalizeResponsesResponse, responsesEndpoint, responsesEvents, responsesPayload } from './responses-api.mjs';
import { modelProfilesFromUiFields, normalizeModelProfiles, normalizeStageModels, resolveStageModelProvider, stageModelsFromProfiles, stageModelsFromUiFields, stageForPurpose } from './stage-model-routing.mjs';

// 后台任务 thinking 实时进度：AiJobManager 在 run() 外层注册当前任务的接收器，
// complete() 检测到接收器且本次 thinking 开启时，内部改用流式把 reasoning 实时转发给接收器。
const thinkingSinkStore = new AsyncLocalStorage();
const TOOL_ARGUMENT_RETRY_PROMPT = '工具调用参数校验失败。请重新完成上一次请求；如需调用工具，只能传递完整、合法的 JSON 对象，确保字符串中的引号、反斜杠和换行均正确转义。不要复用损坏的参数，也不要输出不完整的工具调用。';

export function runWithThinkingSink(sink, fn) {
  return thinkingSinkStore.run(sink, fn);
}

function currentThinkingSink() {
  return thinkingSinkStore.getStore();
}

function traceFields(input = {}) {
  return {
    agentRunId: input.agentRunId ?? null,
    agentStep: input.agentStep ?? null,
    workflowRunId: input.workflowRunId ?? null,
    rootRunId: input.rootRunId ?? null,
    stageId: input.stageId ?? null,
  };
}

function endpoint(baseUrl) {
  const value=String(baseUrl).replace(/\/+$/, '');
  return /\/chat\/completions$/i.test(value)?value:`${value}/chat/completions`;
}

// 旧的 Prompt JSON 工具协议没有 tool_call_id，继续降级为 user；原生工具协议保留
// assistant.tool_calls 与 tool.tool_call_id，确保多轮工具结果能被模型正确关联。
const localImageMessage = Symbol('localImageMessage');

// Add local PNGs only at the transport boundary. Text compaction, history and logs stay image-free.
function attachImages(messages, input, providerName, provider) {
  if (!input.imageInputs?.length) return messages;
  if (!input.provider || input.provider !== providerName) throw new Error('图片接收模型与指定模型不一致');
  const last = messages.at(-1);
  if (last?.role !== 'user' || typeof last.content !== 'string') throw new Error('图片需要附在用户文字消息后');
  const responses = provider.protocol === 'responses';
  const parts = [{type:responses ? 'input_text' : 'text',text:last.content}];
  for (const url of input.imageInputs) {
    if (typeof url !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(url)) throw new Error('只支持本地 PNG 图片输入');
    parts.push(responses ? {type:'input_image',image_url:url} : {type:'image_url',image_url:{url}});
  }
  return [...messages.slice(0,-1),{role:'user',content:parts,[localImageMessage]:true}];
}

function wireMessages(messages, { nativeTools = false, thinking, model } = {}) {
  return messages.map((message = {}) => {
    const { protected: _protected, ...rest } = message;
    if (rest[localImageMessage]) return {role:'user',content:rest.content};
    if (!nativeTools) return { role: rest.role === 'tool' ? 'user' : rest.role, content: String(rest.content ?? '') };
    if (rest.role === 'tool' && !rest.tool_call_id) return { role: 'user', content: String(rest.content ?? '') };
    const wired = { ...rest, content: rest.content == null ? null : String(rest.content) };
    if (wired.role !== 'assistant' || !Array.isArray(wired.tool_calls)) delete wired.tool_calls;
    delete wired.contextCompacted;
    if (!thinking || !/deepseek/i.test(model) || wired.role !== 'assistant') delete wired.reasoning_content;
    return wired;
  });
}

function attachAbort(controller,signal){if(!signal)return()=>{};if(signal.aborted){controller.abort(signal.reason);return()=>{};}const abort=()=>controller.abort(signal.reason);signal.addEventListener('abort',abort,{once:true});return()=>signal.removeEventListener('abort',abort);}

function retryableStatus(status){return status===429||(status>=500&&status<=599);}
function retryDelay(attempt){return Math.min(1000,100*2**attempt);}
async function abortableDelay(ms,signal){if(signal?.aborted)throw signal.reason??new Error('请求已取消');await new Promise((resolve,reject)=>{const done=()=>{signal?.removeEventListener('abort',abort);resolve();};const timer=setTimeout(done,ms);const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(signal.reason??new Error('请求已取消'));};signal?.addEventListener('abort',abort,{once:true});});}

async function fetchWithRetry(url,options,{maxAttempts=3}={}){let response;for(let attempt=0;attempt<maxAttempts;attempt+=1){if(options.signal?.aborted)throw options.signal.reason??new Error('请求已取消');response=await fetch(url,options);if(!retryableStatus(response.status)||attempt===maxAttempts-1)return response;try{await response.body?.cancel?.();}catch{}await abortableDelay(retryDelay(attempt),options.signal);}return response;}

// thinking 按用途裁决：机械结构化输出关闭推理（reasoning tokens 计入 max_tokens 会截断 JSON），
// 综合研判、写作生成、交互对话保持开启。调用方可用 input.thinking 显式覆盖。
const THINKING_DISABLED_PATTERNS = [
  /^hotspot-tagging$/,
  /^event-card$/,
  /^hotspot-brainstorm-explore$/,
  /quality-gate/,
  /title-generation/,
  /^article-fact-base$/,
  /^article-planning$/,
  /^article-image-plan$/,
  /^article-visual-plan/,
  /^magazine-design$/,
  /^social-card-/,
  /^connection-test$/,
];

export function thinkingEnabledFor(purpose) {
  const key = String(purpose || '');
  return !THINKING_DISABLED_PATTERNS.some((pattern) => pattern.test(key));
}

function inputDigest(input) {
  if (!input.messages?.length || input.tools?.length || input.webSearch || input.imageInputs?.length || input.images?.length ||
    input.messages.some(message => typeof message.content !== 'string')) return null;
  return createHash('sha256').update(JSON.stringify([input.messages, input.temperature,
    input.jsonMode, input.maxOutputTokens, input.thinking, input.adaptiveOutput])).digest('hex');
}

function budgetAudit(input,provider,outputBudget,thinking,thinkingReserve){return {...outputBudget,inputDigest:inputDigest(input),source:Number(input.maxOutputTokens)>0?'caller':(outputBudget.adaptive?'purpose-profile':'default-or-fixed-profile'),thinkingReserve,thinkingEnabled:Boolean(thinking),providerSupportsThinkingToggle:provider.supportsThinkingToggle===true};}

// 构造 thinking 相关 payload：开关在 thinking.type，推理强度按 DeepSeek 文档同时发
// 顶层 reasoning_effort（OpenAI SDK 示例用法）与 thinking 内嵌（接口 schema 用法），
// 保证低强度配置真正生效；未配置推理强度时显式开启 thinking（避免落到 DeepSeek 默认 high）。
function thinkingPayload(thinking, provider) {
  if (thinking === false && provider.supportsThinkingToggle) return { thinking: { type: 'disabled' } };
  if (thinking !== false) {
    const payload = { thinking: { type: 'enabled' } };
    if (provider.reasoningEffort) {
      payload.thinking.reasoning_effort = provider.reasoningEffort;
      payload.reasoning_effort = provider.reasoningEffort;
    }
    return payload;
  }
  return {};
}

function publicProvider(name, provider, configured) {
  return {
    name,
    label: provider.label || name,
    modelKey: provider.modelKey || (provider.connectionId || name) + '/' + (provider.model || name),
    connectionId: provider.connectionId || name,
    connectionLabel: provider.connectionLabel || provider.connection?.label || provider.connectionId || name,
    baseUrl: provider.baseUrl,
    protocol: provider.protocol || 'chat_completions',
    model: provider.model,
    apiKeyEnv: provider.apiKeyEnv,
    configured,
    contextWindow: provider.contextWindow,
    maxOutputTokens: provider.maxOutputTokens,
    maxTokensField: provider.maxTokensField || 'max_tokens',
    taggingChunkSize: provider.taggingChunkSize,
    taggingConcurrency: provider.taggingConcurrency,
    supportsJsonMode: provider.supportsJsonMode === true,
    supportsNativeTools: provider.supportsNativeTools === true,
    supportsToolCallStreaming: provider.supportsToolCallStreaming === true,
    enabled: provider.enabled !== false,
    supportsWebSearch: provider.protocol === 'responses' || !!provider.webSearchConfig,
  };
}

export class ModelGateway {
  constructor(config, store, configurationResolver=null) {
    this.config = config.llm;
    this.store = store;
    this.configurationResolver = configurationResolver;
  }

  configuredProvider(name) {
    const declared=this.config.providers[name];
    if(!declared)return null;
    const state=this.configurationResolver?this.configurationResolver(name,declared):{configured:false,values:{}};
    return {provider:applyModelProviderConfiguration(declared,state.values||{}),apiKey:state.values?.apiKey||'',configured:state.configured===true&&Boolean(state.values?.apiKey)};
  }

  listProviders() {
    return {
      defaultProvider: this.config.defaultProvider,
      connections: Object.entries(this.config.connections||{}).map(([id,connection]) => ({ name:id, label:connection.label||id, baseUrl:connection.baseUrl, configured: Boolean(connection.configured) })),
      providers: Object.keys(this.config.providers).map((name) => {const value=this.configuredProvider(name);const connection=this.config.connections?.[value.provider?.connectionId||name];return publicProvider(name,{...value.provider,connectionLabel:connection?.label||value.provider?.connectionId||name},value.configured);}),
    };
  }

  resolve(name) {
    const providerName = name || this.config.defaultProvider;
    const resolved=this.configuredProvider(providerName);
    const provider = resolved?.provider;
    if (!provider || provider.enabled === false) throw new Error(`模型服务 ${providerName} 未启用`);
    const apiKey = resolved.apiKey;
    if (!apiKey) throw new Error(`模型服务 ${providerName} 凭据未配置，请前往系统与配置中心完成配置`);
    return { providerName, provider, apiKey };
  }

  stageModelConfig() {
    const configured = normalizeStageModels(this.config.stageModels);
    const stored = this.store?.getExtensionSetting?.('system', 'llm-stage-routing')?.value;
    const profiles = normalizeModelProfiles(this.config.modelProfiles);
    return {
      ...stageModelsFromProfiles({ ...profiles, ...modelProfilesFromUiFields(stored) }),
      // 兼容早期页面产生的逐节点配置；新的页面不再暴露这些字段。
      ...stageModelsFromUiFields(stored),
      ...configured,
    };
  }

  resolveForInput(input = {}) {
    const historical = input.generationSnapshotId ? this.store?.getGenerationSnapshot?.(input.generationSnapshotId) : null;
    const snapshot = historical?.snapshot || null;
    const stage = String(input.stage || '').trim() || stageForPurpose(input.purpose);
    const fallbackProvider = input.provider || snapshot?.modelProvider || this.config.defaultProvider;
    const historicalResolved = snapshot?.stageModelsResolved || {};
    const effectiveStage = stage || undefined;
    const ancestorsFor = (value) => {
      const parts = String(value || '').split('.').filter(Boolean);
      return parts.length ? [parts.join('.'), ...parts.slice(0, -1).map((_, index) => parts.slice(0, parts.length - index - 1).join('.'))] : [];
    };
    for (const key of ancestorsFor(effectiveStage)) {
      const frozen = historicalResolved[key];
      if (!frozen) continue;
      if (frozen.disabled) {
        // deterministic / none 是精确阶段设置，不向未配置的子阶段继承。
        // 子阶段没有自己的快照条目时继续走下面的任务默认模型回退。
        if (key !== effectiveStage) continue;
        throw Object.assign(new Error(`阶段 ${key} 已配置为不调用模型`), { code: 'STAGE_MODEL_DISABLED', stage: key });
      }
      const resolvedProvider = this.resolve(frozen.provider);
      if (frozen.model && resolvedProvider.provider.model !== frozen.model) {
        throw new Error(`历史阶段模型版本不可用：${frozen.provider}/${frozen.model}`);
      }
      return resolvedProvider;
    }
    // 历史快照没有阶段路由字段时，按旧的单模型快照执行，不能被当前新配置影响。
    const stageModels = historical ? normalizeStageModels(snapshot?.stageModels) : this.stageModelConfig();
    const resolved = resolveStageModelProvider({ stage: effectiveStage, purpose: input.purpose, stageModels, providers: this.config.providers, fallbackProvider });
    if (resolved.disabled) throw Object.assign(new Error(`阶段 ${resolved.stage || input.purpose || 'unknown'} 已配置为不调用模型`), { code: 'STAGE_MODEL_DISABLED', stage: resolved.stage });
    return this.resolve(resolved.provider || fallbackProvider);
  }

  async rawResponsesComplete({ providerName, provider, apiKey, messages, maxOutputTokens, temperature = 0.2, jsonMode = false, webSearch = false, thinking, signal, tools = [], toolChoice = null, nativeTools = false }) {
    const controller = new AbortController();
    const detachAbort = attachAbort(controller, signal);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.config.requestTimeoutMs);
    try {
      const modes = jsonMode && provider.supportsJsonMode === true && !tools.length ? [true, false] : [false];
      for (const useJsonMode of modes) {
        const payload = responsesPayload({ provider, messages, maxOutputTokens, temperature, jsonMode: useJsonMode, thinking, tools, toolChoice, nativeTools });
        const response = await fetchWithRetry(responsesEndpoint(provider.baseUrl), {
          method: 'POST', signal: controller.signal,
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok && useJsonMode && [400, 422].includes(response.status)) continue;
        if (!response.ok) throw new Error(`${provider.label || providerName} HTTP ${response.status}: ${data.error?.message || '调用失败'}`);
        return normalizeResponsesResponse(data, provider.label || providerName);
      }
      throw new Error(`${provider.label || providerName} 不支持结构化输出模式`);
    } catch (error) {
      if (timedOut) throw new Error(`${provider.label || providerName} 请求超时（${this.config.requestTimeoutMs}ms），可在 config.local.json 调大 llm.requestTimeoutMs`);
      if (signal?.aborted) throw Object.assign(new Error(`${provider.label || providerName} 请求已取消`), { code: 'MODEL_CALL_ABORTED' });
      throw error;
    } finally { detachAbort(); clearTimeout(timer); }
  }

  async *rawResponsesStreamEvents({ providerName, provider, apiKey, messages, maxOutputTokens, temperature = 0.2, jsonMode = false, webSearch = false, thinking, signal, onEvent = () => {}, tools = [], toolChoice = null, nativeTools = false }) {
    const controller = new AbortController();
    const detachAbort = attachAbort(controller, signal);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.config.requestTimeoutMs);
    try {
      const modes = jsonMode && provider.supportsJsonMode === true && !tools.length ? [true, false] : [false];
      for (const useJsonMode of modes) {
        const payload = responsesPayload({ provider, messages, maxOutputTokens, temperature, jsonMode: useJsonMode, thinking, tools, toolChoice, nativeTools, stream: true });
        const response = await fetchWithRetry(responsesEndpoint(provider.baseUrl), {
          method: 'POST', signal: controller.signal,
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          if (useJsonMode && [400, 422].includes(response.status)) continue;
          throw new Error(`${provider.label || providerName} HTTP ${response.status}: ${data.error?.message || '调用失败'}`);
        }
        for await (const event of responsesEvents(response)) {
          try { onEvent(event); } catch { /* 事件观测失败不应阻断模型调用 */ }
          yield event;
        }
        return;
      }
      throw new Error(`${provider.label || providerName} 不支持结构化输出模式`);
    } catch (error) {
      if (timedOut) throw new Error(`${provider.label || providerName} 请求超时（${this.config.requestTimeoutMs}ms），可在 config.local.json 调大 llm.requestTimeoutMs`);
      if (signal?.aborted) throw Object.assign(new Error(`${provider.label || providerName} 请求已取消`), { code: 'MODEL_CALL_ABORTED' });
      throw error;
    } finally { detachAbort(); clearTimeout(timer); }
  }

  async rawComplete({ providerName, provider, apiKey, messages, maxOutputTokens, temperature = 0.2, jsonMode = false, webSearch = false, thinking, signal, tools = [], toolChoice = null, nativeTools = false }) {
    if ((provider.protocol || 'chat_completions') === 'responses') {
      return this.rawResponsesComplete({ providerName, provider, apiKey, messages, maxOutputTokens, temperature, jsonMode, webSearch, thinking, signal, tools, toolChoice, nativeTools });
    }
    const controller = new AbortController();
    const detachAbort=attachAbort(controller,signal);
    let timedOut=false;const timer = setTimeout(() => {timedOut=true;controller.abort();}, this.config.requestTimeoutMs);
    const maxTokens = Math.min(maxOutputTokens || provider.maxOutputTokens, provider.maxOutputTokens);
    try {
      const modes=jsonMode&&provider.supportsJsonMode===true&&!tools.length?[true,false]:[false];
      for(const useJsonMode of modes) {
        const payload = { model: provider.model, messages: wireMessages(messages, { nativeTools, thinking, model: provider.model }), temperature };
        payload[provider.maxTokensField || 'max_tokens'] = maxTokens;
        Object.assign(payload, thinkingPayload(thinking, provider));
        if (tools.length) payload.tools = tools;
        if (toolChoice) payload.tool_choice = normalizeChatToolChoice(toolChoice);
        if(useJsonMode && !tools.length)payload.response_format={type:'json_object'};
        if(webSearch && provider.webSearchConfig) { payload[provider.webSearchConfig.payloadKey] = provider.webSearchConfig.payloadValue; }
        const response = await fetchWithRetry(endpoint(provider.baseUrl), {
          method: 'POST', signal: controller.signal,
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
        });
        const data = await response.json().catch(() => ({}));
        if(!response.ok&&useJsonMode&&[400,422].includes(response.status))continue;
        if (!response.ok) throw new Error(`${provider.label || providerName} HTTP ${response.status}: ${data.error?.message || '调用失败'}`);
        const finishReason = data.choices?.[0]?.finish_reason ?? null;
        if (finishReason === 'content_filter') throw new Error(`${provider.label || providerName} 输出触发内容过滤，未返回内容`);
        if (finishReason === 'insufficient_system_resource') throw new Error(`${provider.label || providerName} 服务端推理资源不足，生成被打断，请稍后重试`);
        const message = data.choices?.[0]?.message || {};
        const toolCalls = normalizeChatToolCalls(message.tool_calls || []);
        const content = typeof message.content === 'string' ? message.content : '';
        if (typeof message.content !== 'string' && !toolCalls.length) throw new Error(`${provider.label || providerName} 未返回文本内容`);
        // thinking 开启且 max_tokens 偏小时，预算可能全部耗在 reasoning 上：
        // content 为空串且 finish_reason=length，应当作截断处理，避免空内容传染下游阶段
        if (finishReason === 'length' && !content.trim() && !toolCalls.length) throw new Error(`${provider.label || providerName} 输出达到上限且未返回内容（推理可能占满输出预算）`);
        if (!content.trim() && !toolCalls.length) throw new Error(`${provider.label || providerName} 未返回文本内容（finish=${finishReason || 'unknown'}，输出为空白）`);
        // thinking 过程（DeepSeek reasoning_content）：原生工具续轮需要原值，不能从截断的审计日志恢复
        const reasoning = data.choices?.[0]?.message?.reasoning_content;
        return { content, reasoning: typeof reasoning === 'string' && reasoning ? reasoning : '', usage: data.usage ?? {}, id: data.id ?? null, finishReason, toolCalls };
      }
      throw new Error(`${provider.label || providerName} 不支持结构化输出模式`);
    } catch (error) {
      // AbortController 超时会在响应体读取阶段中断 fetch，response.json() 的兜底会把超时吞成「未返回文本内容」，这里还原为明确的超时错误
      if (timedOut) throw new Error(`${provider.label || providerName} 请求超时（${this.config.requestTimeoutMs}ms），可在 config.local.json 调大 llm.requestTimeoutMs`);
      if (signal?.aborted) throw Object.assign(new Error(`${provider.label || providerName} 请求已取消`),{code:'MODEL_CALL_ABORTED'});
      throw error;
    } finally {
      detachAbort();
      clearTimeout(timer);
    }
  }

  async *rawStreamEvents({ providerName, provider, apiKey, messages, maxOutputTokens, temperature = 0.2, jsonMode = false, webSearch = false, thinking, signal, onEvent = () => {}, tools = [], toolChoice = null, nativeTools = false }) {
    if ((provider.protocol || 'chat_completions') === 'responses') {
      yield* this.rawResponsesStreamEvents({ providerName, provider, apiKey, messages, maxOutputTokens, temperature, jsonMode, webSearch, thinking, signal, onEvent, tools, toolChoice, nativeTools });
      return;
    }
    const controller = new AbortController();
    const detachAbort = attachAbort(controller, signal);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.config.requestTimeoutMs);
    const maxTokens = Math.min(maxOutputTokens || provider.maxOutputTokens, provider.maxOutputTokens);
    try {
      const modes = jsonMode && provider.supportsJsonMode === true && !tools.length ? [true, false] : [false];
      for (const useJsonMode of modes) {
        const payload = { model: provider.model, messages: wireMessages(messages, { nativeTools, thinking, model: provider.model }), temperature, stream: true };
        payload[provider.maxTokensField || 'max_tokens'] = maxTokens;
        Object.assign(payload, thinkingPayload(thinking, provider));
        payload.stream_options = { include_usage: true };
        if (tools.length) payload.tools = tools;
        if (toolChoice) payload.tool_choice = normalizeChatToolChoice(toolChoice);
        if (useJsonMode && !tools.length) payload.response_format = { type: 'json_object' };
        if (webSearch && provider.webSearchConfig) payload[provider.webSearchConfig.payloadKey] = provider.webSearchConfig.payloadValue;
        const response = await fetchWithRetry(endpoint(provider.baseUrl), {
          method: 'POST', signal: controller.signal,
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          if (useJsonMode && [400, 422].includes(response.status)) continue;
          throw new Error(`${provider.label || providerName} HTTP ${response.status}: ${data.error?.message || '调用失败'}`);
        }
        const events = chatCompletionsEvents(response);
        for await (const event of events) {
          try { onEvent(event); } catch { /* 事件观测失败不应阻断模型调用 */ }
          yield event;
        }
        return;
      }
      throw new Error(`${provider.label || providerName} 不支持结构化输出模式`);
    } catch (error) {
      if (timedOut) throw new Error(`${provider.label || providerName} 请求超时（${this.config.requestTimeoutMs}ms），可在 config.local.json 调大 llm.requestTimeoutMs`);
      if (signal?.aborted) throw Object.assign(new Error(`${provider.label || providerName} 请求已取消`), { code: 'MODEL_CALL_ABORTED' });
      throw error;
    } finally {
      detachAbort();
      clearTimeout(timer);
    }
  }

  async rawStreamComplete({ providerName, provider, apiKey, messages, maxOutputTokens, temperature = 0.2, jsonMode = false, webSearch = false, onDelta = () => {}, onEvent = () => {}, thinking, signal, tools = [], toolChoice = null, nativeTools = false }, onThinking = () => {}) {
    const retryMessages = [{ role: 'system', protected: true, content: TOOL_ARGUMENT_RETRY_PROMPT }, ...messages];
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let content = '';
      let reasoning = '';
      let usage = {};
      let id = null;
      let finishReason = null;
      const toolCalls = [];
      const pendingEvents = [];
      const pendingText = [];
      const pendingThinking = [];
      const attemptMessages = attempt === 0 ? messages : retryMessages;
      try {
        for await (const event of this.rawStreamEvents({ providerName, provider, apiKey, messages: attemptMessages, maxOutputTokens, temperature, jsonMode, webSearch, thinking, signal,
          onEvent: (item) => pendingEvents.push(item), tools, toolChoice, nativeTools })) {
          if (event.type === 'text-delta') {
            content += event.text;
            pendingText.push(event.text);
          } else if (event.type === 'reasoning-delta') {
            reasoning += event.text;
            pendingThinking.push(event.text);
          } else if (event.type === 'tool-call') {
            toolCalls.push({ id: event.callId, name: event.name, input: event.input, providerExecuted: event.providerExecuted === true });
          } else if (event.type === 'usage') {
            usage = event.usage || usage;
          } else if (event.type === 'finish') {
            finishReason = event.reason || finishReason;
            id = event.responseId || id;
          } else if (event.type === 'error' || event.type === 'tool-error') {
            throw Object.assign(new Error(`${provider.label || providerName} ${event.message || '流式响应失败'}`), {
              code: event.code || 'LLM_STREAM_FAILED',
            });
          }
        }
        result = { content, reasoning, usage, id, finishReason, toolCalls, pendingEvents, pendingText, pendingThinking };
        break;
      } catch (error) {
        if (attempt === 0 && tools.length && error.code === 'INVALID_TOOL_ARGUMENTS') continue;
        throw error;
      }
    }
    for (const event of result.pendingEvents) { try { onEvent(event); } catch { /* 观测失败不应阻断模型调用 */ } }
    let streamedContent = '';
    for (const delta of result.pendingText) { streamedContent += delta; onDelta(delta, streamedContent); }
    let streamedReasoning = '';
    for (const delta of result.pendingThinking) { streamedReasoning += delta; onThinking(delta, streamedReasoning); }
    const { content, reasoning, usage, id, finishReason, toolCalls } = result;
    if (finishReason === 'content_filter') throw new Error(`${provider.label || providerName} 输出触发内容过滤，未返回内容`);
    if (finishReason === 'insufficient_system_resource') throw new Error(`${provider.label || providerName} 服务端推理资源不足，生成被打断，请稍后重试`);
    if (!content.trim() && !toolCalls.length) {
      throw new Error(`${provider.label || providerName} 未返回流式文本内容（finish=${finishReason || 'unknown'}${reasoning ? `，推理已产生 ${reasoning.length} 字符后内容为空` : ''}）`);
    }
    return { content, reasoning, usage, id, finishReason, toolCalls };
  }

  // 协议层事件流：直接暴露一轮模型请求的规范化事件；上下文压缩和 Agent 编排仍由上层负责。
  async *streamEvents(input = {}) {
    const { providerName, provider, apiKey } = this.resolveForInput(input);
    const thinking = input.thinking ?? thinkingEnabledFor(input.purpose);
    const outputBudget = outputBudgetFor({ purpose: input.purpose, providerMax: provider.maxOutputTokens, requested: input.maxOutputTokens, adaptive: false });
    yield* this.rawStreamEvents({ providerName, provider, apiKey, messages: input.messages || [],
      maxOutputTokens: outputBudget.initial, temperature: input.temperature, jsonMode: input.jsonMode === true,
      webSearch: input.webSearch === true, thinking, signal: input.signal, tools: input.tools || [], toolChoice: input.toolChoice || null, nativeTools: input.nativeTools === true });
  }

  // complete() 的 thinking 实时化：有当前任务接收器且本次 thinking 开启时，
  // 改用流式（内容逐段累加，语义与返回结构与非流式一致），reasoning 增量转发给接收器；
  // 否则保持非流式，行为与以前完全相同。
  async rawCompleteMaybeStream(opts, { streamThinking = false } = {}) {
    const sink = currentThinkingSink();
    if (!streamThinking || !sink) return this.rawComplete(opts);
    return this.rawStreamComplete({ ...opts, onDelta: () => {} }, (delta) => { try { sink(String(delta ?? '')); } catch { /* 进度写入失败不阻断推理 */ } });
  }

  async complete(input) {
    const { providerName, provider, apiKey } = this.resolveForInput(input);
    const thinking = input.thinking ?? thinkingEnabledFor(input.purpose);
    const started = Date.now();
    const outputBudget = outputBudgetFor({
      purpose: input.purpose,
      providerMax: provider.maxOutputTokens,
      requested: input.maxOutputTokens,
      adaptive: input.adaptiveOutput,
    });
    // thinking 开启时推理 token 与内容共享 max_tokens，预算需加推理余量，否则长输入的推理会吃光内容预算导致截断
    const thinkingReserve = thinking && provider.supportsThinkingToggle === true ? Math.max(0, Number(provider.thinkingReserveTokens ?? 8000) || 0) : 0;
    const streamThinking = Boolean(currentThinkingSink()) && thinking;
    const budget = contextBudget(provider, this.config, outputBudget.initial);
    let context;
    const compressionUsage = { prompt_tokens: 0, completion_tokens: 0, calls: 0 };
    const webSearch = input.webSearch === true;
    const toolChoice = input.toolChoice || null;
    // Tavily web search fallback for providers without native search
    if (webSearch && input.webSearchFallback !== false && !provider.webSearchConfig && this.config.tavily?.enabled) {
      const tavilyApiKey = process.env[this.config.tavily.apiKeyEnv];
      if (tavilyApiKey) {
        const lastUserMsg = [...input.messages].reverse().find(m => m.role === 'user');
        if (lastUserMsg && typeof lastUserMsg.content === 'string') {
          try {
            const tavilyResult = await tavilySearch(lastUserMsg.content.slice(0, 200), {
              apiKey: tavilyApiKey, maxResults: this.config.tavily?.maxResults ?? 5,
            });
            const searchContext = formatSearchResults(tavilyResult);
            if (searchContext) {
              input.messages = [
                { role: 'system', content: '以下是网络搜索到的实时信息，请参考这些内容来回答用户的问题。' },
                { role: 'user', content: searchContext },
                ...input.messages,
              ];
            }
          } catch (_) { /* tavily fail */ }
        }
      }
    }
    try {
      context = await compactMessages(input.messages, {
        budget,
        recentMessageCount: this.config.recentMessageCount,
        summarize: async (old) => {
          const result = await this.rawComplete({ providerName, provider, apiKey, thinking: false, maxOutputTokens: Math.min(1800, provider.maxOutputTokens), messages: [
            { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
            { role: 'user', content: old.map((m, i) => `[${i + 1}] ${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n\n') },
          ], signal:input.signal });
          compressionUsage.prompt_tokens += Number(result.usage.prompt_tokens || 0);
          compressionUsage.completion_tokens += Number(result.usage.completion_tokens || 0);
          compressionUsage.calls += 1;
          return result.content;
        },
      });
      let result;
      let fallbackAttemptUsage = null;
      try {
        result = await this.rawCompleteMaybeStream({ providerName, provider, apiKey, messages: attachImages(context.messages,input,providerName,provider),
          maxOutputTokens: outputBudget.initial + thinkingReserve, temperature: input.temperature, jsonMode: input.jsonMode, thinking, signal:input.signal,
          tools: input.tools || [], toolChoice, nativeTools: input.nativeTools === true, webSearch }, { streamThinking });
      } catch (error) {
        // thinking 开启时推理可能吃光 max_tokens 导致内容为空（finish=length）：回落无思考重试一次
        if (thinking && /未返回流式文本内容/.test(String(error.message || ''))) {
          result = await this.rawCompleteMaybeStream({ providerName, provider, apiKey, messages: attachImages(context.messages,input,providerName,provider),
            maxOutputTokens: outputBudget.initial, temperature: input.temperature, jsonMode: input.jsonMode, thinking: false, signal:input.signal,
            tools: input.tools || [], toolChoice, nativeTools: input.nativeTools === true, webSearch }, { streamThinking: false });
        } else if (!streamThinking && input.tools?.length && error.code === 'INVALID_TOOL_ARGUMENTS') {
          result = await this.rawCompleteMaybeStream({ providerName, provider, apiKey,
            messages: [{ role: 'system', protected: true, content: TOOL_ARGUMENT_RETRY_PROMPT }, ...context.messages],
            maxOutputTokens: outputBudget.initial + thinkingReserve, temperature: input.temperature, jsonMode: input.jsonMode, thinking, signal:input.signal,
            tools: input.tools, toolChoice, nativeTools: input.nativeTools === true, webSearch }, { streamThinking: false });
        } else {
          throw error;
        }
      }
      if (thinking && !String(result.content || '').trim() && result.finishReason === 'length') {
        fallbackAttemptUsage = result.usage;
        result = await this.rawCompleteMaybeStream({ providerName, provider, apiKey, messages: attachImages(context.messages,input,providerName,provider),
          maxOutputTokens: outputBudget.initial, temperature: input.temperature, jsonMode: input.jsonMode, thinking: false, signal:input.signal,
          tools: input.tools || [], nativeTools: input.nativeTools === true, webSearch }, { streamThinking: false });
      }
      let attempts = 1;
      let firstAttemptUsage = null;
      if (result.finishReason === 'length' && outputBudget.adaptive) {
        firstAttemptUsage = result.usage;
        attempts = 2;
        const retryBudget = contextBudget(provider, this.config, outputBudget.retry);
        const retryContext = await compactMessages([
          { role: 'system', content: TRUNCATION_RETRY_SYSTEM_PROMPT, protected: true },
          ...input.messages,
        ], {
          budget: retryBudget,
          recentMessageCount: this.config.recentMessageCount,
          summarize: async (old) => {
            const summary = await this.rawComplete({ providerName, provider, apiKey, thinking: false, maxOutputTokens: Math.min(1800, provider.maxOutputTokens), messages: [
              { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
              { role: 'user', content: old.map((m, i) => `[${i + 1}] ${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n\n') },
            ], signal:input.signal });
            compressionUsage.prompt_tokens += Number(summary.usage.prompt_tokens || 0);
            compressionUsage.completion_tokens += Number(summary.usage.completion_tokens || 0);
            compressionUsage.calls += 1;
            return summary.content;
          },
        });
        context = retryContext;
        result = await this.rawCompleteMaybeStream({ providerName, provider, apiKey, messages: attachImages(retryContext.messages,input,providerName,provider),
          maxOutputTokens: outputBudget.retry + thinkingReserve, temperature: input.temperature, jsonMode: input.jsonMode, thinking, signal:input.signal,
          tools: input.tools || [], toolChoice, nativeTools: input.nativeTools === true, webSearch }, { streamThinking });
      }
      const promptTokens = Number(result.usage.prompt_tokens || 0) + Number(firstAttemptUsage?.prompt_tokens || 0) + Number(fallbackAttemptUsage?.prompt_tokens || 0);
      const completionTokens = Number(result.usage.completion_tokens || 0) + Number(firstAttemptUsage?.completion_tokens || 0) + Number(fallbackAttemptUsage?.completion_tokens || 0);
      const reasoningTokens = Number(result.usage?.completion_tokens_details?.reasoning_tokens || 0)
        + Number(firstAttemptUsage?.completion_tokens_details?.reasoning_tokens || 0)
        + Number(fallbackAttemptUsage?.completion_tokens_details?.reasoning_tokens || 0);
      const callId = this.store.recordModelCall({ provider: providerName, model: provider.model, purpose: input.purpose,
        batchId: input.batchId, candidateId: input.candidateId, estimatedInputTokens: context.afterTokens,
        promptTokens: promptTokens + compressionUsage.prompt_tokens,
        completionTokens: completionTokens + compressionUsage.completion_tokens,
        reasoningTokens: reasoningTokens || null,
        compressed: context.compressed, latencyMs: Date.now() - started, status: 'completed',
        outputText: String(result.content ?? '').slice(0, 20000),
        reasoningText: typeof result.reasoning === 'string' && result.reasoning ? result.reasoning.slice(0, 20000) : null,
        toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
        outputBudget:budgetAudit(input,provider,outputBudget,thinking,thinkingReserve),generationSnapshotId:input.generationSnapshotId,...traceFields(input) });
      return { ...result, callId, usage: { ...result.usage, compression: compressionUsage },
        provider: providerName, model: provider.model, context,
        outputBudget: { ...outputBudget, used: attempts === 2 ? outputBudget.retry : outputBudget.initial, attempts } };
    } catch (error) {
      this.store.recordModelCall({ provider: providerName, model: provider.model, purpose: input.purpose,
        batchId: input.batchId, candidateId: input.candidateId,
        estimatedInputTokens: context?.afterTokens ?? estimateTokens(input.messages), compressed: context?.compressed,
        latencyMs: Date.now() - started, status: error.code === 'INVALID_TOOL_ARGUMENTS' ? 'invalid_output' : 'failed', error: input.imageInputs?.length ? '图片审稿请求失败' : error.message,
        outputBudget:budgetAudit(input,provider,outputBudget,thinking,thinkingReserve),generationSnapshotId:input.generationSnapshotId,...traceFields(input) });
      throw error;
    }
  }

  async streamComplete(input,onDelta=()=>{},onThinking=()=>{},onEvent=()=>{}) {
    const {providerName,provider,apiKey}=this.resolveForInput(input);const started=Date.now();
    const thinking=input.thinking??thinkingEnabledFor(input.purpose);
    const thinkingReserve=thinking&&provider.supportsThinkingToggle===true?Math.max(0,Number(provider.thinkingReserveTokens??8000)||0):0;
    const outputBudget=outputBudgetFor({purpose:input.purpose,providerMax:provider.maxOutputTokens,requested:input.maxOutputTokens,adaptive:input.adaptiveOutput});
    const budget=contextBudget(provider,this.config,outputBudget.initial);let context;
    const compressionUsage={prompt_tokens:0,completion_tokens:0,calls:0};
    try {
      const webSearch=input.webSearch===true;
      if(webSearch&&input.webSearchFallback!==false&&!provider.webSearchConfig&&this.config.tavily?.enabled){
        const apiKey=process.env[this.config.tavily.apiKeyEnv];
        if(apiKey){
          const lastUserMsg=[...input.messages].reverse().find(m=>m.role==='user');
          if(lastUserMsg&&typeof lastUserMsg.content==='string'){
            try{
              const r=await tavilySearch(lastUserMsg.content.slice(0,200),{apiKey,maxResults:this.config.tavily.maxResults??5});
              const ctx=formatSearchResults(r);
              if(ctx)input.messages=[{role:'system',content:'以下是网络搜索到的实时信息，请参考这些内容来回答。'},{role:'user',content:ctx},...input.messages];
            }catch(_){}
          }
        }
      }
      context=await compactMessages(input.messages,{budget,recentMessageCount:this.config.recentMessageCount,summarize:async(old)=>{
        const result=await this.rawComplete({providerName,provider,apiKey,thinking:false,maxOutputTokens:Math.min(1800,provider.maxOutputTokens),messages:[
          {role:'system',content:SUMMARY_SYSTEM_PROMPT},{role:'user',content:old.map((m,i)=>`[${i+1}] ${m.role}: ${typeof m.content==='string'?m.content:JSON.stringify(m.content)}`).join('\n\n')} ],signal:input.signal});
        compressionUsage.prompt_tokens+=Number(result.usage.prompt_tokens||0);compressionUsage.completion_tokens+=Number(result.usage.completion_tokens||0);compressionUsage.calls+=1;return result.content;
      }});
      let result;let attempts=1;let firstAttemptUsage=null;const bufferedDeltas=[];const bufferedEvents=[];
      const initialOnDelta=outputBudget.adaptive?(delta)=>bufferedDeltas.push(delta):onDelta;
      const initialOnEvent=outputBudget.adaptive?(event)=>bufferedEvents.push(event):onEvent;
      try {
        result=await this.rawStreamComplete({providerName,provider,apiKey,messages:context.messages,maxOutputTokens:outputBudget.initial+thinkingReserve,
          temperature:input.temperature,jsonMode:input.jsonMode,webSearch,onDelta:initialOnDelta,onEvent:initialOnEvent,thinking,signal:input.signal,
          tools:input.tools||[],toolChoice:input.toolChoice||null,nativeTools:input.nativeTools===true},onThinking);
      } catch (error) {
        // thinking 开启时推理可能吃光 max_tokens 导致内容为空（finish=length）：回落无思考重试一次
        if (thinking && /未返回流式文本内容/.test(String(error.message || ''))) {
          result=await this.rawStreamComplete({providerName,provider,apiKey,messages:context.messages,maxOutputTokens:outputBudget.initial,
            temperature:input.temperature,jsonMode:input.jsonMode,webSearch,onDelta:initialOnDelta,onEvent:initialOnEvent,thinking:false,signal:input.signal,
            tools:input.tools||[],toolChoice:input.toolChoice||null,nativeTools:input.nativeTools===true},()=>{});
        } else {
          throw error;
        }
      }
      if(result.finishReason==='length'&&outputBudget.adaptive){firstAttemptUsage=result.usage;attempts=2;const retryBudget=contextBudget(provider,this.config,outputBudget.retry);context=await compactMessages([{role:'system',content:TRUNCATION_RETRY_SYSTEM_PROMPT,protected:true},...input.messages],{budget:retryBudget,recentMessageCount:this.config.recentMessageCount,summarize:async(old)=>{const summary=await this.rawComplete({providerName,provider,apiKey,thinking:false,maxOutputTokens:Math.min(1800,provider.maxOutputTokens),messages:[{role:'system',content:SUMMARY_SYSTEM_PROMPT},{role:'user',content:old.map((m,i)=>`[${i+1}] ${m.role}: ${typeof m.content==='string'?m.content:JSON.stringify(m.content)}`).join('\n\n')}],signal:input.signal});compressionUsage.prompt_tokens+=Number(summary.usage.prompt_tokens||0);compressionUsage.completion_tokens+=Number(summary.usage.completion_tokens||0);compressionUsage.calls+=1;return summary.content;}});result=await this.rawStreamComplete({providerName,provider,apiKey,messages:context.messages,maxOutputTokens:outputBudget.retry+thinkingReserve,temperature:input.temperature,jsonMode:input.jsonMode,webSearch,onDelta,onEvent,thinking,signal:input.signal,tools:input.tools||[],nativeTools:input.nativeTools===true},onThinking);}else if(outputBudget.adaptive){let accumulated='';for(const event of bufferedEvents)onEvent(event);for(const delta of bufferedDeltas){accumulated+=delta;onDelta(delta,accumulated);}}
      const reasoningTokens=Number(result.usage?.completion_tokens_details?.reasoning_tokens||0);
      const callId=this.store.recordModelCall({provider:providerName,model:provider.model,purpose:input.purpose,batchId:input.batchId,candidateId:input.candidateId,
        estimatedInputTokens:context.afterTokens,promptTokens:Number(result.usage.prompt_tokens||0)+Number(firstAttemptUsage?.prompt_tokens||0)+compressionUsage.prompt_tokens,
        completionTokens:Number(result.usage.completion_tokens||0)+Number(firstAttemptUsage?.completion_tokens||0)+compressionUsage.completion_tokens,reasoningTokens:reasoningTokens||null,compressed:context.compressed,
        latencyMs:Date.now()-started,status:'completed',outputText:String(result.content??'').slice(0,20000),
        reasoningText:typeof result.reasoning==='string'&&result.reasoning?result.reasoning.slice(0,20000):null,toolCalls:Array.isArray(result.toolCalls)?result.toolCalls:[],
        outputBudget:budgetAudit(input,provider,outputBudget,thinking,thinkingReserve),generationSnapshotId:input.generationSnapshotId,...traceFields(input)});
      return {...result,callId,provider:providerName,model:provider.model,context,usage:{...result.usage,compression:compressionUsage},
        outputBudget:{...outputBudget,used:attempts===2?outputBudget.retry:outputBudget.initial,attempts}};
    } catch(error) {
      this.store.recordModelCall({provider:providerName,model:provider.model,purpose:input.purpose,batchId:input.batchId,candidateId:input.candidateId,
        estimatedInputTokens:context?.afterTokens??estimateTokens(input.messages),compressed:context?.compressed,latencyMs:Date.now()-started,status:error.code==='INVALID_TOOL_ARGUMENTS'?'invalid_output':'failed',error:error.message,
        outputBudget:budgetAudit(input,provider,outputBudget,thinking,thinkingReserve),generationSnapshotId:input.generationSnapshotId,...traceFields(input)});throw error;
    }
  }
}
