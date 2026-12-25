import { normalizeModelTurn, toHarnessEvent } from './model-events.mjs';
import { CONVERSATION_AGENT_BUDGET_DEFAULTS, CONVERSATION_AGENT_BUDGET_LIMITS } from './contracts.mjs';
import { compactAgentHistory, compactToolResult, toolCallFingerprint } from './context.mjs';
import { agentEvent } from './events.mjs';
import { AgentContractError, normalizeAgentEnvelope, validateAgentEnvelope, toolError } from './tool-protocol.mjs';
import { executeConversationTool } from './tool-executor.mjs';
import { capabilityForToolName } from './tool-catalog.mjs';
import { CONVERSATION_FINISH_CAPABILITY } from './conversation-finish-tool.mjs';
import { registerAgentRun, unregisterAgentRun } from './run-control.mjs';

function budgets(input={},entryPoint=''){
  const visualDocumentAgent=String(entryPoint).includes('ai-visual');
  const unboundedSocialCardVisual=String(entryPoint)==='social-card-ai-visual-generation';
  const limits=visualDocumentAgent
    ? {...CONVERSATION_AGENT_BUDGET_LIMITS,maxModelSteps:40,maxToolCalls:40}
    : CONVERSATION_AGENT_BUDGET_LIMITS;
  const out={};
  for(const [key,value] of Object.entries(CONVERSATION_AGENT_BUDGET_DEFAULTS))out[key]=Math.min(limits[key],Math.max(1,Number(input[key])||value));
  if(unboundedSocialCardVisual){
    out.maxModelSteps=null;
    out.maxToolCalls=null;
    out.maxToolResultChars=null;
    out.maxTotalToolResultChars=null;
    out.maxHistoryChars=null;
    out.timeoutMs=null;
  }
  return Object.freeze(out);
}
function runId(){return `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,9)}`;}
function withTimeout(promise,timeoutMs,timeoutError,onTimeout){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{try{onTimeout?.();}finally{reject(timeoutError);}},timeoutMs);Promise.resolve(promise).then((value)=>{clearTimeout(timer);resolve(value);},(error)=>{clearTimeout(timer);reject(error);});});}
function completedEvent(result){const data=result?.data||{},url=data.final_url||data.url||result?.provenance?.finalUrl||result?.provenance?.requestedUrl,title=data.title||'',chars=String(data.content||data.excerpt||data.text||'').length;return {summary:chars?`已读取 ${chars} 字`:title?'资料读取完成':'工具执行完成',sources:url?[{title,url}]:[]};}
function nativeRequestId(call,index){const value=String(call?.id||`call_${index+1}`).replace(/[^A-Za-z0-9_-]/g,'_');return `tr_native_${value}_${index+1}`.slice(0,63);}
function nativeToolEnvelope(modelTurn,catalog){
  const calls=Array.isArray(modelTurn?.toolCalls)?modelTurn.toolCalls:[];
  if(!calls.length)return null;
  const callByRequestId=new Map();
  const requests=calls.map((call,index)=>{
    const requestId=nativeRequestId(call,index);
    const capability=capabilityForToolName(call?.name,catalog)||'cap_model_unknown_tool';
    const request={requestId,capability,arguments:call?.input&&typeof call.input==='object'&&!Array.isArray(call.input)?call.input:{},reason:'模型原生工具调用'};
    callByRequestId.set(requestId,call);
    return request;
  });
  return {envelope:{type:'tool_requests',assistant_note:'执行模型原生工具调用',requests},callByRequestId};
}
function nativeHistory(modelTurn,results,callByRequestId){
  const calls=Array.isArray(modelTurn?.toolCalls)?modelTurn.toolCalls:[];
  return [
    {role:'assistant',...(modelTurn.reasoning_content ? { reasoning_content: modelTurn.reasoning_content } : {}),content:modelTurn.content?String(modelTurn.content):null,tool_calls:calls.map((call,index)=>({id:String(call.id||`call_${index+1}`),type:'function',function:{name:String(call.name||''),arguments:JSON.stringify(call.input||{})}})),protected:true},
    ...results.map((result)=>{const call=callByRequestId.get(result.requestId);return {role:'tool',tool_call_id:String(call?.id||result.requestId),name:call?.name?String(call.name):undefined,content:JSON.stringify(result),protected:true};}),
  ];
}

export async function runConversationAgent({entryPoint,modelStep,messages=[],registry,catalog,toolContext={},resolveArguments,sanitizeToolResult=(result)=>result,cacheLookup=null,onEvent=()=>{},onInternalEvent=()=>{},validateFinal=async()=>{},checkpointing=false,resumeState=null,store=null,budget={},signal=null,onRunCreated=null}={}){
  if(typeof modelStep!=='function')throw new TypeError('modelStep 必须是函数');
  const limits=budgets(resumeState?.limits || budget,entryPoint),id=runId(),started=Date.now(),resumeStart=Number(resumeState?.nextStep)||0;
  const history=[...(resumeState?.history || []),...messages];
  const seen=new Map(resumeState?.seen || []);
  const documentWriteGenerations=new Map();
  // A resumed run keeps the persisted conversation and duplicate-call
  // fingerprints, but receives a fresh per-run tool/result budget. Otherwise
  // a checkpoint created exactly at maxToolCalls can never execute the next
  // tool after resumeFrom.
  let toolCalls=resumeState ? 0 : Number(resumeState?.toolCalls)||0;
  let totalResultChars=resumeState ? 0 : Number(resumeState?.totalResultChars)||0;
  let modelSteps=Number(resumeState?.modelSteps)||resumeStart;
  const stepLimit=limits.maxModelSteps==null ? Number.POSITIVE_INFINITY : (resumeState ? resumeStart+limits.maxModelSteps : limits.maxModelSteps);
  // Every run belongs to a stable trace tree. A standalone run is its own
  // root/workflow; resumed runs inherit the checkpoint association.
  const traceContext = Object.freeze({
    rootRunId: toolContext.rootRunId || resumeState?.rootRunId || id,
    workflowRunId: toolContext.workflowRunId || resumeState?.workflowRunId || toolContext.rootRunId || resumeState?.rootRunId || id,
    stageId: toolContext.stageId || resumeState?.stageId || entryPoint,
    parentRunId: toolContext.parentRunId || resumeState?.parentRunId || null,
  });
  const runContext = { ...toolContext, ...traceContext };
  store?.startAgentRun?.({id,entryPoint,...runContext});
  // Let business-entry adapters return the new Agent Run as soon as its
  // durable trace node exists, so Run Trace actions can follow it immediately.
  onRunCreated?.(id, traceContext);
  const runController = new AbortController();
  const budgetError = () => new AgentContractError('AGENT_BUDGET_EXCEEDED', `Agent 已超过总耗时预算（${limits.timeoutMs}ms）`);
  const relayAbort = () => runController.abort(signal?.reason || Object.assign(new Error('Agent 已取消'), { code: 'AGENT_ABORTED' }));
  if (signal?.aborted) relayAbort(); else signal?.addEventListener('abort', relayAbort, { once: true });
  const runSignal = runController.signal;
  registerAgentRun(id, runController);
  const emit=(type,payload={})=>{const event=agentEvent(type,{agentRunId:id,...payload});const internal=toHarnessEvent(event);store?.appendAgentRunEvent?.(id,internal);onInternalEvent(internal);onEvent(event);};
  const checkpoint=(phase,step,extra={})=>{
    store?.saveAgentStep?.({agentRunId:id,step,phase,summary:{toolCalls,totalResultChars,elapsedMs:Date.now()-started}});
    if(checkpointing)store?.saveAgentCheckpoint?.(id,{schemaVersion:1,phase,step,nextStep:['tools_completed','waiting_confirmation'].includes(phase)?step+1:step,entryPoint,skillId:runContext.skillId,generationSnapshotId:runContext.generationSnapshotId,...traceContext,limits,history,seen:[...seen],modelSteps,toolCalls,totalResultChars,elapsedMs:Date.now()-started,resumable:['tools_completed','waiting_confirmation'].includes(phase),...extra});
  };
  const completeCheckpoint=async(result)=>{await validateFinal(result);checkpoint('completed',result.modelSteps-1,{result});};
  const finishLimit = (reason) => {
    const nextStep = Math.max(resumeStart, modelSteps);
    checkpoint('limit', Math.max(0, nextStep - 1), { nextStep, modelSteps: nextStep, limitReason: reason, resumable: true });
    store?.finishAgentRun?.(id, { status: 'limit', modelSteps: nextStep, toolCalls, error: reason });
    emit('agent.limit', { reason, resumeFrom: id });
    return { agentRunId: id, type: 'limit', modelSteps: nextStep, toolCalls, messages: history, limits, limitReason: reason, resumeFrom: id, resumable: true };
  };
  try{
    for(let step=resumeStart;step<stepLimit;step+=1){
      if(runSignal.aborted)throw new AgentContractError('AGENT_ABORTED','Agent 已取消');
      if(Number.isFinite(limits.timeoutMs)&&Date.now()-started>limits.timeoutMs)throw budgetError();
      const remaining=Number.isFinite(limits.timeoutMs)?Math.max(1,limits.timeoutMs-(Date.now()-started)):Infinity;
      const modelHistory=Number.isFinite(limits.maxHistoryChars)?compactAgentHistory(history,limits.maxHistoryChars):history;
      const pendingModelTurn=modelStep({entryPoint,messages:modelHistory,catalog,step,signal:runSignal,emit,agentRunId:id,...traceContext});
      const modelEnvelope=normalizeModelTurn(await (Number.isFinite(remaining)?withTimeout(pendingModelTurn,remaining,budgetError(),()=>runController.abort(budgetError())):pendingModelTurn));
      modelSteps=step+1;
      checkpoint('model_completed',step,{modelTurn:modelEnvelope});
      // 原生 function calling 可能在同一个模型响应里返回超过本地并行度的调用。
      // 本地并行度是执行批次大小，不应把模型响应误判成非法信封；下面的执行循环
      // 会按 maxParallelToolCalls 自动拆批，同时仍由 maxToolCalls 控制本轮总预算。
      const native = nativeToolEnvelope(modelEnvelope,catalog);
      // 对话 Agent 可以在没有业务工具需求时直接返回普通文本。
      // 普通文本只作为本轮回复，不再回退到旧 JSON 信封解析；若模型主动调用
      // cap_agent_conversation_finish，则仍按显式结束工具处理。
      if (modelEnvelope?.nativeTools === true && !native) {
        const assistantReply = String(modelEnvelope.content || '').trim();
        if (assistantReply) {
          await completeCheckpoint({agentRunId:id,type:'final',assistantReply,output:{},modelSteps:step+1,toolCalls});
          store?.finishAgentRun?.(id, { status: 'completed', modelSteps: step + 1, toolCalls });
          emit('done', { status: 'completed' });
          return { agentRunId: id, type: 'final', assistantReply, output: {}, modelSteps: step + 1, toolCalls };
        }
        throw new AgentContractError('EMPTY_AGENT_REPLY', '模型未返回工具调用或有效文本回复');
      }
      const envelope=native?.envelope||validateAgentEnvelope(normalizeAgentEnvelope(modelEnvelope),{maxRequests:limits.maxParallelToolCalls});
      if(envelope.type==='final'){
        await completeCheckpoint({agentRunId:id,...envelope,modelSteps:step+1,toolCalls});
        store?.finishAgentRun?.(id,{status:'completed',modelSteps:step+1,toolCalls});
        emit('done',{status:'completed'});return {agentRunId:id,...envelope,modelSteps:step+1,toolCalls};
      }
      const results=[];
      for(let offset=0;offset<envelope.requests.length;offset+=limits.maxParallelToolCalls){
        const group=envelope.requests.slice(offset,offset+limits.maxParallelToolCalls);
        const groupResults=await Promise.all(group.map(async(request)=>{
          emit('tool.requested',{requestId:request.requestId,capability:request.capability,reason:request.reason});
          const requestArguments=request.arguments||{};
          const documentWriteScope=request.capability==='cap_filesystem_project_document_write'&&requestArguments.sessionId
            ?JSON.stringify([requestArguments.resourceId||'',requestArguments.path||'',requestArguments.sessionId]):'';
          const generation=documentWriteScope?(documentWriteGenerations.get(documentWriteScope)||0):0;
          // A document writer may legitimately begin again after aborting a failed
          // document. Scope duplicate protection by that session generation so
          // the restart is not mistaken for an accidental repeated begin.
          const fingerprint=`${toolCallFingerprint(request)}${documentWriteScope?`:document-write-generation:${generation}`:''}`,count=seen.get(fingerprint)||0;seen.set(fingerprint,count+1);
          const confirmedRetry=Array.isArray(runContext.confirmedCapabilities)&&runContext.confirmedCapabilities.includes(request.capability);
          store?.startAgentToolCall?.({agentRunId:id,request,...traceContext});let result;
          if(count>=limits.maxDuplicateCalls&&!confirmedRetry)result=toolError(request,'AGENT_BUDGET_EXCEEDED','相同工具与参数在本轮中不得重复调用',false);
          else if(!(catalog||[]).some((item)=>item.capability===request.capability))result=toolError(request,'CAPABILITY_NOT_VISIBLE',`当前对话未授权能力：${request.capability}`,false);
          else if(Number.isFinite(limits.maxToolCalls)&&toolCalls>=limits.maxToolCalls)result=toolError(request,'AGENT_BUDGET_EXCEEDED','已达到工具调用预算',false);
          else {toolCalls+=1;result=await executeConversationTool(request,{registry,catalog,context:{...runContext,store,signal:runSignal,agentRunId:id,agentToolCallId:`${id}:${request.requestId}`,idempotencyKey:fingerprint,timeoutMs:Number.isFinite(limits.timeoutMs)?Math.max(1,limits.timeoutMs-(Date.now()-started)):undefined},resolveArguments,cacheLookup,onEvent:(type,payload)=>emit(type,payload)});result=await sanitizeToolResult(result,request,{agentRunId:id});}
          if(documentWriteScope&&requestArguments.operation==='abort'&&result.status==='ok')documentWriteGenerations.set(documentWriteScope,generation+1);
          const perToolResultLimit=Number.isFinite(limits.maxToolResultChars)?limits.maxToolResultChars:Infinity;
          const remainingResultLimit=Number.isFinite(limits.maxTotalToolResultChars)?Math.max(256,limits.maxTotalToolResultChars-totalResultChars):Infinity;
          result=compactToolResult(result,Math.min(perToolResultLimit,remainingResultLimit));totalResultChars+=JSON.stringify(result).length;store?.finishAgentToolCall?.({agentRunId:id,request,result});
          emit(result.status==='ok'?'tool.completed':'tool.failed',{requestId:request.requestId,capability:request.capability,status:result.status,error:result.error,...(result.status==='ok'?completedEvent(result):{})});return result;
        }));
        results.push(...groupResults);
        // 显式结束也是业务工具调用，而不是模型输出中的 final JSON。
        // 允许同一轮先写表单再结束；所有同组工具执行完后再提交最终回复。
        const finishEntries = group
          .map((request, index) => ({ request, result: groupResults[index] }))
          .filter(({ request }) => request.capability === CONVERSATION_FINISH_CAPABILITY);
        const successfulFinish = finishEntries.find(({ result }) => result?.status === 'ok');
        if (successfulFinish) {
          checkpoint('tools_completed',step,{modelTurn:modelEnvelope,results});
          const assistantReply = String(successfulFinish.result.data?.assistantReply || '').trim();
          if (!assistantReply) throw new AgentContractError('INVALID_AGENT_ENVELOPE', '结束工具未返回有效 assistantReply');
          await completeCheckpoint({agentRunId:id,type:'final',assistantReply,output:{},modelSteps:step+1,toolCalls});
          store?.finishAgentRun?.(id,{status:'completed',modelSteps:step+1,toolCalls});
          emit('done',{status:'completed'});
          return {agentRunId:id,type:'final',assistantReply,output:{},modelSteps:step+1,toolCalls};
        }
      }
      if(native) history.push(...nativeHistory(modelEnvelope,results,native.callByRequestId));
      else history.push({role:'assistant',content:JSON.stringify(envelope),protected:true},{role:'tool',content:JSON.stringify(results),protected:true});
      const waitingConfirmation=results.some((result)=>result.error?.code==='TOOL_CONFIRMATION_REQUIRED');
      checkpoint(waitingConfirmation?'waiting_confirmation':'tools_completed',step,{nextStep:step+1});
      if(Number.isFinite(limits.maxTotalToolResultChars)&&totalResultChars>=limits.maxTotalToolResultChars){return finishLimit('达到工具结果字符预算');}
    }
    modelSteps = stepLimit;
    return finishLimit('达到模型步骤预算');
  }catch(error){store?.finishAgentRun?.(id,{status:error.code==='AGENT_ABORTED'?'aborted':'failed',modelSteps,toolCalls,error:error.message});emit('error',{code:error.code||'INVALID_AGENT_ENVELOPE',message:error.message});throw error;}
  finally { unregisterAgentRun(id); signal?.removeEventListener('abort', relayAbort); }
}
