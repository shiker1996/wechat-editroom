import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import { runWithThinkingSink } from '../llm/gateway.mjs';
import { classifyPipelineFailure } from '../../shared/domain/pipeline-failure.mjs';

function logJobError(job, phase, error) {
  console.error('[ai-job]', { jobId: job.id, batchId: job.batchId, type: job.type,
    phase, code: error?.code || error?.name || 'UNKNOWN' });
}

export class AiJobManager {
  constructor(store, gateway, config, { handlers = new Map(), batchLevelTypes = new Set(), onFailure = null, failureContext = null } = {}) {
    this.store = store; this.gateway = gateway; this.config = config; this.jobs = new Map();
    this.pending = [];                 // 等待执行的任务 id（FIFO）
    this.running = new Map();          // 互斥键 -> 运行中任务 id
    this.activeCount = 0;
    this.maxConcurrent = Math.max(1, Number(config?.aiJobs?.maxConcurrent ?? 2));
    this.handlers = handlers;
    this.batchLevelTypes = batchLevelTypes;
    this.onFailure = onFailure;
    this.failureContextProvider = failureContext;
  }

  // 互斥键：批次级任务按批次互斥，候选级任务按候选互斥，二者互不阻塞。
  conflictKey(job) {
    if (job.runOptions?.documentKind === 'daily-final' && job.type === 'article-image-pipeline') return `batch:${job.batchId}`;
    return this.batchLevelTypes.has(job.type) ? `batch:${job.batchId}` : `candidate:${job.candidateId ?? 'none'}`;
  }

  start({ batchId, type, provider, hotspotIds, force = false, candidateId = null, documentKind = null, mode = 'standard', focus = null, focuses = [], snapshotId = null, skillSelection = null, stageSelections = null, styleBrief = '', failureId = null, resumeFrom = '', imageDeliveryMode = null, replan = true, restartFromStart = false, autoReview = false, source = null, sourceEvents = null, sourceFocus = null, sourceRange = null, outputKind = 'article' }) {
    if (!this.store.getBatch(batchId)) throw new Error('批次不存在');
    if (!this.handlers.has(type)) throw new Error('未知 AI 任务');

    const resolvedMode = type === 'cover-image' ? 'ai-visual' : mode;
    const job = { id:crypto.randomUUID(),batchId,type,candidateId,failureId,provider:provider||this.gateway.config.defaultProvider,requestedProvider:provider||null,snapshotId,skillSelection,stageSelections,
      mode:resolvedMode,status:'queued',progress:'排队等待执行',logs:[],createdAt:new Date().toISOString(),
      runOptions:{ ...(Array.isArray(hotspotIds) ? { hotspotIds } : {}), force, candidateId, documentKind, ...(failureId != null ? { failureId } : {}), ...(resumeFrom ? { resumeFrom } : {}), ...(resolvedMode !== 'standard' ? { mode:resolvedMode } : {}), focus, focuses, ...(source ? { source, sourceEvents, sourceFocus, sourceRange } : {}), ...(type === 'daily' && outputKind === 'social' ? { outputKind: 'social' } : {}), ...(String(styleBrief||'').trim()?{styleBrief:String(styleBrief).trim()}:{}), ...(imageDeliveryMode ? { imageDeliveryMode } : {}), ...(type==='article-image-pipeline'?{replan:Boolean(replan),restartFromStart:Boolean(restartFromStart)}:{}) } };
    if (type === 'typeset') job.runOptions.autoReview = autoReview === true;
    const pending = [...this.jobs.values()].find(active =>
      (active.status === 'running' || active.status === 'queued') &&
      active.batchId === batchId && active.type === type && active.provider === job.provider &&
      active.requestedProvider === job.requestedProvider && active.snapshotId === snapshotId &&
      isDeepStrictEqual(active.skillSelection, skillSelection) &&
      isDeepStrictEqual(active.stageSelections, stageSelections) &&
      isDeepStrictEqual(active.runOptions, job.runOptions));
    if (pending) return pending;
    this.gateway.resolve(provider);
    try {
      this.store.createAiRun({ id: job.id, batchId, type, provider: job.provider, queued: true, focuses, outputKind });
    } catch (error) {
      logJobError(job, 'enqueue', error);
      throw error;
    }
    this.jobs.set(job.id,job);
    this.pending.push(job.id);
    this.tick();
    return job;
  }

  // 从等待队列调度任务：互斥键不冲突且在并发上限内即可启动。
  tick() {
    while (this.activeCount < this.maxConcurrent) {
      const index = this.pending.findIndex((id) => {
        const job = this.jobs.get(id);
        if (!job || job.status !== 'queued') return false;
        return !this.running.has(this.conflictKey(job));
      });
      if (index === -1) break;
      const job = this.jobs.get(this.pending.splice(index, 1)[0]);
      this.running.set(this.conflictKey(job), job.id);
      this.activeCount += 1;
      job.abortController = new AbortController();
      job.status = 'running'; job.progress = '准备执行';
      try {
        this.store.updateAiRun(job.id, { status: 'running', progress: '准备执行' });
      } catch (error) {
        this.running.delete(this.conflictKey(job));
        this.activeCount -= 1;
        this.recordUnexpectedFailure(job, error, 'start');
        this.pruneTerminalJobs();
        continue;
      }
      // run() 当前会把业务异常落为 failed，但调度器仍必须兜住任何越过
      // run() 边界的拒绝（例如 onFailure、日志或收尾存储异常）。否则被忽略的
      // finally Promise 可能变成 unhandled rejection，Node 进程会直接退出。
      this.run(job, job.runOptions || {})
        .catch((error) => this.recordUnexpectedFailure(job, error))
        .finally(() => {
          this.running.delete(this.conflictKey(job));
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.pruneTerminalJobs();
          try { this.tick(); } catch (error) { logJobError(job, 'dispatch', error); }
        })
        .catch(error => logJobError(job, 'cleanup', error));
    }
  }

  recordUnexpectedFailure(job, error, phase = 'run') {
    logJobError(job, phase, error);
    const message = error?.message || String(error || 'AI 任务异常退出');
    const failure = classifyPipelineFailure(error, { ...this.failureContextFor(job), attempts: error?.attempts && typeof error.attempts === 'object' ? error.attempts : {} });
    job.status = 'failed';
    job.error = message; job.failure = failure;
    job.finishedAt = new Date().toISOString();
    try {
      this.store.updateAiRun(job.id, { status: 'failed', error: message, progress: `失败：${message}`, failure_json: JSON.stringify(failure) });
    } catch (err) { logJobError(job, 'persist-failure', err); }
  }

  failureContextFor(job) {
    try {
      const context = typeof this.failureContextProvider === 'function' ? this.failureContextProvider(job) : null;
      return context && typeof context === 'object' ? context : { stage: job.type || '' };
    } catch (error) {
      logJobError(job, 'failure-context', error);
      return { stage: job.type || '' };
    }
  }

  pruneTerminalJobs(limit = 100) {
    const terminal=[...this.jobs.values()].filter((job)=>['completed','failed','interrupted','cancelled'].includes(job.status));
    for(const job of terminal.slice(0,Math.max(0,terminal.length-limit)))this.jobs.delete(job.id);
  }

  cancel(id, reason = '任务已取消') {
    const job = this.jobs.get(id);
    const persisted = job ?? this.store.getAiRun(id);
    if (!persisted) return { ok: false, code: 'JOB_NOT_FOUND' };
    if (persisted.status === 'running') {
      if (!job?.abortController) return { ok: false, code: 'JOB_NOT_CANCELLABLE', status: persisted.status };
      job.cancelRequested = true;
      job.cancelReason = reason;
      if (!job.abortController.signal.aborted) {
        job.abortController.abort(Object.assign(new Error(reason), { code: 'JOB_CANCELLED' }));
      }
      return { ok: true, cancelling: true, job: this.get(id) };
    }
    if (persisted.status !== 'queued') {
      if (['completed', 'failed', 'interrupted', 'cancelled'].includes(persisted.status)) {
        return { ok: true, alreadyStopped: true, job: persisted };
      }
      return { ok: false, code: 'JOB_NOT_QUEUED', status: persisted.status };
    }
    const pendingIndex = this.pending.indexOf(id);
    if (pendingIndex >= 0) this.pending.splice(pendingIndex, 1);
    if (job) {
      job.status = 'cancelled';
      job.error = reason;
      job.progress = reason;
      job.finishedAt = new Date().toISOString();
    }
    this.store.updateAiRun(id, { status: 'cancelled', error: reason, progress: reason });
    this.tick();
    return { ok: true, job: this.get(id) };
  }

  log(job,message) {
    this.flushThinking(job);
    job.progress=message; job.logs.push({at:new Date().toISOString(),message}); if(job.logs.length>300) job.logs.shift();
    this.store.updateAiRun(job.id,{progress:message});
  }

  // thinking 实时进度：gateway 通过 runWithThinkingSink 把 reasoning 增量喂进来，
  // 节流合并成「思考：…」日志行并原地更新，避免刷屏；普通 onProgress 日志先冲刷遗留缓冲。
  flushThinking(job) {
    if(!job.thinkingBuffer)return;
    const line='思考：'+(job.thinkingBuffer.length>500?`${job.thinkingBuffer.slice(0,500)}…`:job.thinkingBuffer);
    job.thinkingBuffer='';
    const last=job.logs[job.logs.length-1];
    if(last&&last.thinking){last.message=line;last.at=new Date().toISOString();}
    else{job.logs.push({at:new Date().toISOString(),message:line,thinking:true});if(job.logs.length>300)job.logs.shift();}
    job.progress=line;
    try{this.store.updateAiRun(job.id,{progress:line});} catch (error) { logJobError(job, 'thinking-progress', error); }
  }

  recordThinking(job,delta) {
    const text=String(delta||'');if(!text)return;
    job.thinkingBuffer=(job.thinkingBuffer||'')+text;
    const now=Date.now();
    if((job.thinkingFlushAt??0)&&now-job.thinkingFlushAt<600&&job.thinkingBuffer.length<120)return;
    job.thinkingFlushAt=now;
    this.flushThinking(job);
  }

  async run(job, options = {}) {
    await runWithThinkingSink((delta)=>this.recordThinking(job,delta), async () => {
    const harnessRunId=`job:${job.id}`;
    const persistHarnessRun=typeof this.store.startAgentRun==='function';
    if(persistHarnessRun&&!this.store.getAgentRun?.(harnessRunId)){
      this.store.startAgentRun({id:harnessRunId,entryPoint:`batch-job:${job.type}`,skillId:`batch-${job.type}`,
        batchId:job.batchId,candidateId:job.candidateId,provider:job.provider,rootRunId:harnessRunId,workflowRunId:harnessRunId,stageId:'job'});
      this.store.appendAgentRunEvent?.(harnessRunId,{type:'run.started',entryPoint:`batch-job:${job.type}`,stageId:'job'});
      this.store.saveAgentStep?.({agentRunId:harnessRunId,step:0,phase:'job_started',summary:{type:job.type}});
    }
    try {
      const batch=this.store.getBatch(job.batchId);
      const maxAgeHours=Number(batch?.max_age_hours)||this.config.rsshub.maxAgeHours;
      const handler = this.handlers.get(job.type);
      if (!handler) throw new Error('未知 AI 任务');
      const result = await handler({ job, batch, maxAgeHours, options });
      if (job.abortController?.signal.aborted) throw job.abortController.signal.reason || new Error(job.cancelReason || '任务已取消');
      job.result=result; job.status='completed'; job.finishedAt=new Date().toISOString();
      this.store.updateAiRun(job.id,{status:'completed',result_json:JSON.stringify(result),progress:job.progress,failure_json:'{}'});
      if(persistHarnessRun){this.store.appendAgentRunEvent?.(harnessRunId,{type:'run.completed',stageId:'job'});this.store.saveAgentStep?.({agentRunId:harnessRunId,step:0,phase:'job_completed',summary:{type:job.type}});this.store.finishAgentRun?.(harnessRunId,{status:'completed',modelSteps:0,toolCalls:0});}
    } catch(error) {
      if (job.cancelRequested || job.abortController?.signal.aborted) {
        const reason = job.cancelReason || error?.message || '任务已取消';
        job.status = 'cancelled'; job.error = reason; job.finishedAt = new Date().toISOString();
        this.log(job, reason);
        this.store.updateAiRun(job.id, { status: 'cancelled', error: reason, progress: reason });
        if (persistHarnessRun) {
          this.store.appendAgentRunEvent?.(harnessRunId, { type: 'run.cancelled', stageId: 'job', error: reason });
          this.store.finishAgentRun?.(harnessRunId, { status: 'cancelled', modelSteps: 0, toolCalls: 0, error: reason });
        }
        return;
      }
      if (this.onFailure) this.onFailure({ job, error });
      const failure=classifyPipelineFailure(error,{ ...this.failureContextFor(job), attempts: error?.attempts && typeof error.attempts === 'object' ? error.attempts : {} });
      job.status='failed'; job.error=error.message; job.failure=failure; job.finishedAt=new Date().toISOString(); this.log(job,`失败：${error.message}`);
      this.store.updateAiRun(job.id,{status:'failed',error:error.message,failure_json:JSON.stringify(failure)});
      if(persistHarnessRun){this.store.appendAgentRunEvent?.(harnessRunId,{type:'run.failed',stageId:'job',error:error.message});this.store.finishAgentRun?.(harnessRunId,{status:'failed',modelSteps:0,toolCalls:0,error:error.message});}
    }
    });
  }

  get(id) { return this.jobs.get(id) ?? this.store.getAiRun(id); }
}
