import { repairJsonSyntaxOnly, stripJsonFence } from './model-json-repair.mjs';

export { stripJsonFence } from './model-json-repair.mjs';

export const MODEL_JSON_ERROR_CODES=Object.freeze({TRUNCATED:'MODEL_JSON_TRUNCATED',INVALID:'MODEL_JSON_INVALID',REPAIR_FAILED:'MODEL_JSON_REPAIR_FAILED'});

export class ModelJsonError extends Error{constructor(code,message,{cause,raw=''}={}){super(message,{cause});this.name='ModelJsonError';this.code=code;this.raw=raw;}}

export function parseJsonText(value){return JSON.parse(stripJsonFence(value));}

export function locateJsonValue(value){const text=stripJsonFence(value);for(let start=0;start<text.length;start+=1){if(!'{['.includes(text[start]))continue;const stack=[];let quoted=false,escaped=false;for(let index=start;index<text.length;index+=1){const char=text[index];if(quoted){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')quoted=false;continue;}if(char==='"'){quoted=true;continue;}if(char==='{'||char==='[')stack.push(char);else if(char==='}'||char===']'){const open=stack.pop();if((open==='{'&&char!=='}')||(open==='['&&char!==']'))break;if(!stack.length)return {text:text.slice(start,index+1),truncated:false};}}if(stack.length||quoted)return {text:text.slice(start),truncated:true};}return {text,truncated:false};}

export function parseModelJson(result,{store=null,label='模型',allowMissingToolRequestReason=false,allowMissingToolRequestAssistantNote=false}={}){const payload=result?.content??result??'';const raw=typeof payload==='string'?payload:JSON.stringify(payload);const located=locateJsonValue(raw);try{let jsonText=located.text;if(located.truncated){jsonText=repairJsonSyntaxOnly(jsonText,{allowMissingToolRequestReason,allowMissingToolRequestAssistantNote})?.text||null;}if(!jsonText||(result?.finishReason==='length'||result?.finish_reason==='length')&&!located.truncated)throw new ModelJsonError(MODEL_JSON_ERROR_CODES.TRUNCATED,`${label}输出达到上限，JSON 被截断或结构未闭合`,{raw});const parsed=JSON.parse(jsonText);if(!parsed||typeof parsed!=='object')throw new Error('顶层必须是对象或数组');return parsed;}catch(error){const normalized=error instanceof ModelJsonError?error:new ModelJsonError(MODEL_JSON_ERROR_CODES.INVALID,`${label}返回无效 JSON：${error.message}`,{cause:error,raw});if(store&&result?.callId!=null)store.updateModelCall(result.callId,{status:'invalid_output',error:`[${normalized.code}] ${normalized.message}`});throw normalized;}}

export async function parseModelJsonWithRepair(result,{repair,maxRepairAttempts=1,...options}={}){
  let current=result;
  let firstError=null;
  for(let attempt=0;attempt<=Math.max(0,Number(maxRepairAttempts)||0);attempt+=1){
    try{return parseModelJson(current,options);}catch(error){
      if(!firstError)firstError=error;
      if(typeof repair!=='function'||attempt>=Math.max(0,Number(maxRepairAttempts)||0)){
        if(attempt===0)throw error;
        throw new ModelJsonError(MODEL_JSON_ERROR_CODES.REPAIR_FAILED,`${options.label||'模型'} JSON 结构修复失败：${error.message}`,{cause:error,raw:String(current?.content??'')});
      }
      current=await repair(error,{attempt:attempt+1,maxAttempts:Math.max(0,Number(maxRepairAttempts)||0),firstError});
    }
  }
  throw firstError;
}

// 结构化阶段遇到“输出被长度截断”或“结构不合法的 JSON”时，有限重试一次。
// 只重试解析失败的模型输出，不吞业务校验失败；若确实撞到长度上限，则把预算
// 翻倍到供应商上限以内，并要求保留必要字段、压缩重复说明。调用方仍拿到与
// parseModelJson 相同的已解析对象，模型调用审计由 gateway 逐次记录。
export async function completeJsonWithRetry({ gateway, request, store = null, label = '模型', retries = 1 } = {}) {
  if (typeof gateway?.complete !== 'function') throw new TypeError('缺少模型 gateway.complete');
  const baseMessages = Array.isArray(request?.messages) ? request.messages : [];
  const initialBudget = Number(request?.maxOutputTokens) > 0 ? Math.floor(Number(request.maxOutputTokens)) : null;
  let budget = initialBudget;
  let lastError = null;
  let lastHitLengthLimit = false;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const retry = attempt > 0;
    const messages = retry
      ? [...baseMessages, { role: 'user', content: retryHint(lastError, lastHitLengthLimit) }]
      : baseMessages;
    const result = await gateway.complete({
      ...request,
      ...(budget ? { maxOutputTokens: budget } : {}),
      messages,
    });
    try {
      return parseModelJson(result, { store, label });
    } catch (error) {
      if (!['MODEL_JSON_TRUNCATED', 'MODEL_JSON_INVALID', 'MODEL_JSON_REPAIR_FAILED'].includes(error.code)) throw error;
      lastError = error;
      if (attempt >= retries) throw error;
      const hitLengthLimit = result?.finishReason === 'length' || result?.finish_reason === 'length';
      lastHitLengthLimit = hitLengthLimit;
      if (hitLengthLimit) {
        const providerName = request?.provider || gateway?.config?.defaultProvider;
        const providerMax = Number(gateway?.config?.providers?.[providerName]?.maxOutputTokens)
          || Number(gateway?.config?.providers?.[gateway?.config?.defaultProvider]?.maxOutputTokens)
          || 8192;
        const current = budget || Number(result?.outputBudget?.used) || 3500;
        budget = Math.min(providerMax, Math.max(current * 2, current + 2500));
      }
    }
  }
  throw lastError;
}

function retryHint(error, hitLengthLimit) {
  if (hitLengthLimit) {
    return '上一次回复在达到输出上限时中断，JSON 尚未闭合。请重新输出完整、合法且紧凑的 JSON：保留所有必要字段、条目和事实结论，压缩重复措辞与冗长解释，但不要省略必要内容；不要输出 Markdown 代码围栏或额外说明。';
  }
  return '上一次回复的 JSON 结构不合法。请重新输出完整、合法的 JSON：核对花括号、方括号、引号与逗号，确保所有字段正确闭合；保留所有必要字段、条目和事实结论，不要输出 Markdown 代码围栏或额外说明。';
}
