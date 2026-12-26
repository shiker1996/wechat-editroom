import fs from 'node:fs';
import path from 'node:path';
import { deriveEventKey, normalizeEventParts, tagBatch } from '../../../features/research/llm/tasks.mjs';
import { advanceExternalResearch, ensureBatchEventCards, loadStableBatchEvents, resolveScoring } from '../../../features/research/index.mjs';
import { resolveArticleStageSkills, resolveEntryWriterSkill } from '../../skills/entry-routing.mjs';
import { isFreshForBatch } from '../../../features/research/index.mjs';
import { dailyFocusOptions } from '../../../features/articles/index.mjs';
import { isResearchEligibleHotspot } from '../../../features/research/index.mjs';
import { respond, boundedLimit } from '../route-helpers.mjs';
import { skipPipelineFailure, reopenPipelineFailure } from '../../../features/batches/index.mjs';
import { createRequestHarnessGateway } from '../../skills/pipeline-runtime.mjs';
import { resolveStableBatchEvents } from '../../../features/research/application/stable-event-service.mjs';
import { tagsOf } from '../../../features/research/domain/hotspot-clustering.mjs';
import { computeFinalScore, TOPIC_SCORING_FORMULA_VERSION } from '../../../shared/domain/topic-scoring.mjs';
import { normalizeDailyRange, radarEventView, radarNewsItem, radarDailyFocus, ensureDailyReportBatch, listDailyBriefBatches, dailyJobView, shanghaiDate } from '../../../features/articles/application/radar-daily.mjs';
import { readDailySocialManifest } from '../../../features/articles/application/daily-social-pipeline.mjs';
import { ensureBatchRadarEvidence } from '../../../features/collection/application/radar-evidence-batch.mjs';

export async function handleTaskRoutes({ request, response, pathname, searchParams, store, body, json, aiJobs, jobs, models, root, config, radar,
  batchWorkdir, batchMaxAgeHours }) {
  const workspaceRoot = config?.workspaceRoot || root || process.cwd();
  // Historical collection batches remain readable. New research runs use radar handoff.
  const legacyRun = pathname.match(/^\/api\/batches\/([^/]+)\/ai\/(tag|research|auto|event-cards)$/);
  if (legacyRun && request.method === 'POST') {
    const batch = store.getBatch(decodeURIComponent(legacyRun[1]));
    if (batch && batch.batch_type === 'regular' && batch.curation_mode !== 'radar' && batch.hotspots?.length) {
      return respond(json, response, 410, { code: 'LEGACY_BATCH_FLOW_RETIRED',
        error: '旧采集批次已停止生成研判。请从热点雷达选择事件建立创作记录，历史产物仍可查看。' });
    }
  }
  const externalStageMatch = pathname.match(/^\/api\/batches\/([^/]+)\/external\/research-stage\/(prepare|submit)$/);
  if (externalStageMatch && request.method === 'POST') {
    const batchId = decodeURIComponent(externalStageMatch[1]);
    const batch = store.getBatch(batchId);
    if (!batch) return respond(json, response, 404, { error: '批次不存在' });
    const input = await body(request) || {};
    if (externalStageMatch[2] === 'submit' && (typeof input.taskId !== 'string' || !input.taskId.trim()
      || !Object.hasOwn(input, 'output'))) {
      return respond(json, response, 400, { error: '提交阶段结果须提供 taskId 和 output' });
    }
    try {
      // Freeze evidence before the first task is issued. Later submissions reuse the ledger.
      if (externalStageMatch[2] === 'prepare' && batch.curation_mode === 'radar'
        && config?.radarEvidence?.enabled) {
        const ledgerPath = path.join(batchWorkdir(batch), 'sources', 'external-research-stage-results.json');
        if (input.reset === true || !fs.existsSync(ledgerPath)) {
          await ensureBatchRadarEvidence({ store, config, batchId, now: Date.now(), root: workspaceRoot });
        }
      }
      const result = await advanceExternalResearch({ store, batchId, workspaceRoot: config.workspaceRoot,
        maxAgeHours: batchMaxAgeHours(batch), ...(externalStageMatch[2] === 'submit'
          ? { taskId: input.taskId, output: input.output } : { reset: input.reset === true }) });
      return respond(json, response, result.status === 'pending' ? 202 : 200, result);
    } catch (error) {
      return respond(json, response, error.statusCode || 422, { error: error.message });
    }
  }
  const pipelineFailureGate=(batchId,stages,action)=>{const failures=store.listPipelineFailures(batchId,{statuses:['open','retrying'],stages});return failures.length
    ?{error:`上游环节仍有 ${failures.length} 条待处理失败，请先重试或跳过后再${action}`,code:'PIPELINE_FAILURES_PENDING',failureCount:failures.length,stages}:null;};
  const failureRetryMatch=pathname.match(/^\/api\/batches\/([^/]+)\/pipeline-failures\/(\d+)\/retry$/);
  if(failureRetryMatch&&request.method==='POST'){
    const batchId=decodeURIComponent(failureRetryMatch[1]);const failureId=Number(failureRetryMatch[2]);const input=await body(request);
    try {
      const failure=store.getPipelineFailure(failureId);
      if(!failure||failure.batch_id!==batchId)return respond(json,response,404,{error:'失败记录不存在'});
      if(!['open','retrying'].includes(failure.status))return respond(json,response,409,{error:`失败记录当前状态不可重试：${failure.status}`});
      return respond(json,response,202,aiJobs.start({batchId,provider:input.provider||config.llm.defaultProvider,type:'pipeline-failure-retry',failureId}));
    }
    catch(error){return respond(json,response,422,{error:error.message});}
  }
  const failureDecisionMatch=pathname.match(/^\/api\/batches\/([^/]+)\/pipeline-failures\/(\d+)\/(skip|reopen)$/);
  if(failureDecisionMatch&&request.method==='POST'){
    const batchId=decodeURIComponent(failureDecisionMatch[1]);const input=await body(request);
    try{const failure=failureDecisionMatch[3]==='skip'
      ?skipPipelineFailure({failureId:Number(failureDecisionMatch[2]),batchId,reason:input.reason,store})
      :reopenPipelineFailure({failureId:Number(failureDecisionMatch[2]),batchId,store});
      return respond(json,response,200,{failure});}
    catch(error){return respond(json,response,422,{error:error.message});}
  }
  const externalTagsMatch = pathname.match(/^\/api\/batches\/([^/]+)\/external\/tags$/);
  if (externalTagsMatch && request.method === 'POST') {
    const batchId = decodeURIComponent(externalTagsMatch[1]);
    const batch = store.getBatch(batchId);
    if (!batch) return respond(json, response, 404, { error: '批次不存在' });
    const input = await body(request);
    if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 200) return respond(json, response, 400, { error: 'items 必须包含 1–200 条打标结果' });
    const hotspots = new Map(batch.hotspots.map((item) => [Number(item.id), item]));
    const ids = new Set();
    const scoreRanges = { conflict:20, audience:20, informationGain:15, emotion:15, timeliness:10, impact:10, sourceReliability:10 };
    for (const item of input.items) {
      const hotspot = hotspots.get(Number(item?.id));
      if (!hotspot || ids.has(Number(item.id))) return respond(json, response, 422, { error: `热点 ID 无效或重复：${item?.id}` });
      const scores = item.preScores;
      const parts=normalizeEventParts(item.eventParts);
      if (!parts || !item.category || !['国内','国外'].includes(item.marketScope) || !['低','中','高'].includes(item.riskLevel) || !item.relevanceReason || !Number.isFinite(Number(item.chinaRelevance)) || Number(item.chinaRelevance)<0 || Number(item.chinaRelevance)>12 || (item.domesticSubject!=null&&!['国内厂商','国内监管','国内市场','无'].includes(item.domesticSubject)) || (item.score!=null&&(!Number.isFinite(Number(item.score))||Number(item.score)<0||Number(item.score)>100)) || !scores || Object.entries(scoreRanges).some(([key,max]) => !Number.isFinite(Number(scores[key])) || Number(scores[key]) < 0 || Number(scores[key]) > max)) {
        return respond(json, response, 422, { error: `热点 ${item.id} 的市场范围须为“国内”或“国外”，并需提供分类、风险、事件主体/动作、相关性和有效评分` });
      }
      ids.add(Number(item.id));
    }
    const updated = input.items.map((item) => {const eventParts=normalizeEventParts(item.eventParts);return store.updateHotspotTags(Number(item.id), { ...item,eventParts,eventKey:deriveEventKey({ ...item,eventParts }) });});
    return respond(json, response, 200, { batchId, updated: updated.filter(Boolean).length, items: updated.map((item) => ({ id: item.id, title: item.title, tags: JSON.parse(item.raw_json || '{}').aiTags })) });
  }
  const externalEventsMatch = pathname.match(/^\/api\/batches\/([^/]+)\/external\/events$/);
  if (externalEventsMatch && request.method === 'GET') {
    const batchId = decodeURIComponent(externalEventsMatch[1]);
    const batch = store.getBatch(batchId);
    if (!batch) return respond(json,response,404,{error:'批次不存在'});
    const hotspots = batch.hotspots.filter(isResearchEligibleHotspot).filter((item)=>isFreshForBatch(item,batch.batch_date,batchMaxAgeHours(batch)));
    const missing = hotspots.filter((item)=>{const tags=tagsOf(item);return !tags.eventKey||!tags.preScores;}).length;
    if (missing) return respond(json,response,409,{error:`仍有 ${missing} 条热点缺少完整语义标注，请先完成打标`});
    if (!hotspots.length) return respond(json,response,409,{error:'请先完成批次热点打标'});
    const events = resolveStableBatchEvents({store,workspaceRoot:config.workspaceRoot,batch,hotspots});
    for(const [kind,name] of [['稳定事件聚类','event-clusters.json'],['事件归并影子','event-resolution-shadow.json']]){const filePath=path.join(batchWorkdir(batch),'sources',name);if(fs.existsSync(filePath)){const stat=fs.statSync(filePath);store.upsertArtifact({batchId,kind,name,path:filePath,size:stat.size,modifiedAt:stat.mtime.toISOString()});}}
    let cards=[];try{cards=JSON.parse(fs.readFileSync(path.join(batchWorkdir(batch),'sources','event-cards.json'),'utf8')).items||[];}catch{}
    const cardById=new Map(cards.map((item)=>[String(item.event_id),item]));
    return respond(json,response,200,{batchId,events:events.map((event)=>({event_id:event.event_id,representative_title:event.representative_title,report_count:event.report_count,source_count:event.source_count,hotspot_ids:event.hotspot_ids,keywords:event.keywords,articles:event.articles,card:cardById.get(String(event.event_id))||null}))});
  }
  const externalEventCardsMatch = pathname.match(/^\/api\/batches\/([^/]+)\/external\/event-cards$/);
  if (externalEventCardsMatch && request.method === 'POST') {
    const batchId = decodeURIComponent(externalEventCardsMatch[1]);
    const batch = store.getBatch(batchId);
    if (!batch) return respond(json,response,404,{error:'批次不存在'});
    const input = await body(request);
    if (!Array.isArray(input.items)||input.items.length<1||input.items.length>200) return respond(json,response,400,{error:'items 必须包含 1–200 张事件卡'});
    const hotspots = batch.hotspots.filter(isResearchEligibleHotspot).filter((item)=>isFreshForBatch(item,batch.batch_date,batchMaxAgeHours(batch)));
    const missing = hotspots.filter((item)=>{const tags=tagsOf(item);return !tags.eventKey||!tags.preScores;}).length;
    if (missing) return respond(json,response,409,{error:`仍有 ${missing} 条热点缺少完整语义标注，请先完成打标`});
    const events = resolveStableBatchEvents({store,workspaceRoot:config.workspaceRoot,batch,hotspots});
    const expected = new Map(events.map((event)=>[String(event.event_id),event]));
    const ids = new Set();
    for (const item of input.items) {
      const id=String(item?.event_id||'');
      if(!expected.has(id)||ids.has(id)||!String(item.conclusion||'').trim()) return respond(json,response,422,{error:`事件卡 ID 无效、重复或缺少结论：${id||'(empty)'}`});
      ids.add(id);
    }
    const text=(value,max=160)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,max);
    const list=(value,max=5)=>Array.isArray(value)?value.map((item)=>text(item,120)).filter(Boolean).slice(0,max):[];
    const items=input.items.map((raw)=>({event_id:String(raw.event_id),title:expected.get(String(raw.event_id)).representative_title,conclusion:text(raw.conclusion),background:text(raw.background,120),confirmed_facts:list(raw.confirmed_facts),source_increment:(Array.isArray(raw.source_increment)?raw.source_increment:[]).map((item)=>({source:text(item?.source,40),adds:text(item?.adds,120)})).filter((item)=>item.source||item.adds).slice(0,6),disagreements:list(raw.disagreements,4),timeline:(Array.isArray(raw.timeline)?raw.timeline:[]).map((item)=>({time:text(item?.time,30),fact:text(item?.fact,120)})).filter((item)=>item.fact).slice(0,5),unverified:list(raw.unverified,4),angles:list(raw.angles,3)}));
    const eventCardsPath=path.join(batchWorkdir(batch),'sources','event-cards.json');
    let existingCards=[];try{existingCards=JSON.parse(fs.readFileSync(eventCardsPath,'utf8')).items||[];}catch{}
    const mergedCards=new Map(existingCards.filter((card)=>expected.has(String(card.event_id))).map((card)=>[String(card.event_id),card]));
    for(const item of items)mergedCards.set(item.event_id,item);
    const allItems=[...mergedCards.values()];
    fs.mkdirSync(path.dirname(eventCardsPath),{recursive:true});
    fs.writeFileSync(eventCardsPath,JSON.stringify({generated_at:new Date().toISOString(),total_events:events.length,completed_events:allItems.length,failed:[],items:allItems},null,2),'utf8');
    const stat=fs.statSync(eventCardsPath);
    store.upsertArtifact({batchId,kind:'事件事实卡',name:'event-cards.json',path:eventCardsPath,size:stat.size,modifiedAt:stat.mtime.toISOString()});
    return respond(json,response,200,{batchId,status:allItems.length===events.length?'saved':'partial',received:items.length,completed:allItems.length,total:events.length,remaining:Math.max(0,events.length-allItems.length),path:'sources/event-cards.json'});
  }
  const externalResearchMatch = pathname.match(/^\/api\/batches\/([^/]+)\/external\/research$/);
  if (externalResearchMatch && request.method === 'GET') {
    const batchId=decodeURIComponent(externalResearchMatch[1]);const batch=store.getBatch(batchId);
    if(!batch)return respond(json,response,404,{error:'批次不存在'});
    const reportPath=path.join(batchWorkdir(batch),'sources','external-research-report.json');
    if(!fs.existsSync(reportPath))return respond(json,response,200,{batchId,exists:false,report:null});
    try{return respond(json,response,200,{batchId,exists:true,report:JSON.parse(fs.readFileSync(reportPath,'utf8'))});}
    catch{return respond(json,response,500,{error:'外部研判报告文件损坏'});}
  }
  if (externalResearchMatch && request.method === 'POST') {
    const batchId=decodeURIComponent(externalResearchMatch[1]);
    const batch=store.getBatch(batchId);
    if(!batch)return respond(json,response,404,{error:'批次不存在'});
    const input=await body(request);
    if(!Array.isArray(input.items)||input.items.length<1||input.items.length>200)return respond(json,response,400,{error:'items 必须包含 1–200 条研判结果'});
    const hotspots=batch.hotspots.filter(isResearchEligibleHotspot).filter((item)=>isFreshForBatch(item,batch.batch_date,batchMaxAgeHours(batch))).filter((item)=>{const tags=tagsOf(item);return tags.eventKey&&tags.preScores;});
    const events=resolveStableBatchEvents({store,workspaceRoot:config.workspaceRoot,batch,hotspots});
    let savedCards=[];try{savedCards=JSON.parse(fs.readFileSync(path.join(batchWorkdir(batch),'sources','event-cards.json'),'utf8')).items||[];}catch{}
    const cardIds=new Set(savedCards.map((card)=>String(card.event_id)));
    if(events.some((event)=>!cardIds.has(String(event.event_id))))return respond(json,response,409,{error:'事件事实卡尚未覆盖全部已打标稳定事件，请先提交事件卡'});
    const byId=new Map(events.map((event)=>[String(event.event_id),event]));
    const seen=new Set();
    for(const item of input.items){
      const eventId=String(item?.eventId||'');
      if(!byId.has(eventId)||seen.has(eventId)||!String(item.thesis||'').trim()||!String(item.reason||'').trim())return respond(json,response,422,{error:`研判事件 ID 无效、重复，或命题/理由缺失：${eventId||'(empty)'}`});
      const allowed=new Set(byId.get(eventId).hotspot_ids.map(Number));
      if(!Array.isArray(item.hotspotIds)||item.hotspotIds.length<1||item.hotspotIds.some((id)=>!allowed.has(Number(id))))return respond(json,response,422,{error:`事件 ${eventId} 的 hotspotIds 不属于该事件`});
      seen.add(eventId);
    }
    const scoring=resolveScoring();
    let heatItems=[];try{heatItems=JSON.parse(fs.readFileSync(path.join(batchWorkdir(batch),'sources','event-heat-ranking.json'),'utf8')).items||[];}catch{}
    const heatById=new Map(heatItems.map((item)=>[String(item.eventId||item.event_id||''),Number(item.eventValue??item.t??item.heatScore??item.eventHeatScore)]));
    const scoreItems=input.items.map((item)=>{
      const event=byId.get(String(item.eventId));const dims=item.scoreInputs||{};
      const values=['H','B','J','saturationPenalty','duplicatePenalty'];
      if(values.some((key)=>!Number.isFinite(Number(dims[key]))))throw Object.assign(new Error(`事件 ${item.eventId} 缺少 scoreInputs：需要 H、B、J、saturationPenalty、duplicatePenalty`),{statusCode:422});
      const T=heatById.get(String(item.eventId));
      if(!Number.isFinite(T))throw Object.assign(new Error(`事件 ${item.eventId} 缺少事件热度 T，无法计算最终分`),{statusCode:409});
      const category=event.topic_category||event.topicCategory;
      const hasConfiguredP=Object.hasOwn(scoring.finalAccountFitByCategory||{},category);
      const P=Number(hasConfiguredP?scoring.finalAccountFitByCategory[category]:25);
      const H=Math.max(0,Math.min(100,Number(dims.H)));const B=Math.max(0,Math.min(100,Number(dims.B)));const J=Math.max(0,Math.min(100,Number(dims.J)));
      const S=Math.max(0,Math.min(scoring.formulaConfig.competition.saturationCap,Number(dims.saturationPenalty)));const D=Math.max(0,Math.min(scoring.formulaConfig.competition.duplicateCap,Number(dims.duplicatePenalty)));
      const materialStrategy=item.materialStrategy||dims.materialStrategy||'unclassified';
      const materialFit=item.materialFit??dims.materialFit??dims.M??null;
      const materialFitReason=String(item.materialFitReason||dims.materialFitReason||'').trim().slice(0,400);
      const computed=computeFinalScore({H,B,P,T,J,S,D,chinaRelevance:event.china_relevance_score,materialStrategy,materialFit},scoring);
      const scoreWeightWarnings=[...computed.weightWarnings,...(!hasConfiguredP?[`分类“${category||'未分类'}”未配置 accountFit，P 使用 25 兜底分`]:[])];
      return {eventId:String(item.eventId),title:String(item.title||event.representative_title).trim().slice(0,120),T:Number(T.toFixed(1)),J,H,B,P:Number(P.toFixed(1)),A:computed.A,S:Number(S.toFixed(1)),D:Number(D.toFixed(1)),C:computed.C,DOM:computed.DOM,materialStrategy:computed.materialStrategy,M:computed.M,materialFitSource:computed.materialFitSource,materialFitReason,F:computed.F,formulaVersion:computed.formulaVersion,scoreWeightWarnings};
    }).sort((a,b)=>b.F-a.F||a.eventId.localeCompare(b.eventId)).map((item,index)=>({...item,rank:index+1}));
    const scoreById=new Map(scoreItems.map((item)=>[item.eventId,item]));
    const report={schemaVersion:2,formulaVersion:TOPIC_SCORING_FORMULA_VERSION,formulaConfig:scoring.formulaConfig,source:'external-agent',batchId,generatedAt:new Date().toISOString(),summary:String(input.summary||'').slice(0,4000),items:input.items.map((item)=>({eventId:String(item.eventId),eventTitle:byId.get(String(item.eventId)).representative_title,hotspotIds:[...new Set(item.hotspotIds.map(Number))],title:String(item.title||'').trim().slice(0,120),thesis:String(item.thesis).trim().slice(0,800),angle:String(item.angle||'').trim().slice(0,800),readerBenefit:String(item.readerBenefit||'').trim().slice(0,500),riskLevel:String(item.riskLevel||'').trim().slice(0,40),riskReason:String(item.riskReason||'').trim().slice(0,500),reason:String(item.reason).trim().slice(0,1200),recommendedTrack:['article','social_cards'].includes(item.recommendedTrack)?item.recommendedTrack:'article',score:scoreById.get(String(item.eventId)).F,scoreBreakdown:scoreById.get(String(item.eventId))}))};
    const reportPath=path.join(batchWorkdir(batch),'sources','external-research-report.json');
    fs.mkdirSync(path.dirname(reportPath),{recursive:true});fs.writeFileSync(reportPath,JSON.stringify(report,null,2),'utf8');
    const stat=fs.statSync(reportPath);store.upsertArtifact({batchId,kind:'外部 Agent 选题研判',name:'external-research-report.json',path:reportPath,size:stat.size,modifiedAt:stat.mtime.toISOString()});
    return respond(json,response,200,{batchId,status:'saved',count:report.items.length,ranking:scoreItems,path:'sources/external-research-report.json'});
  }
  const tagMatch = pathname.match(/^\/api\/batches\/([^/]+)\/ai\/tag$/);
  if (tagMatch && request.method === 'POST') {
    const input = await body(request); const batchId = decodeURIComponent(tagMatch[1]);
    const blocked=pipelineFailureGate(batchId,['collect'],'打标');if(blocked)return respond(json,response,409,blocked);
    if (input.background === true) return respond(json, response, 202, aiJobs.start({ batchId, provider: input.provider, type: input.force ? 'retag' : 'tag', force: Boolean(input.force), hotspotIds: Array.isArray(input.hotspotIds) ? input.hotspotIds : undefined }));
    const harness=createRequestHarnessGateway({gateway:models,store,entryPoint:'batch-tag-sync',skillId:'hotspot-tagging',provider:input.provider||models.config.defaultProvider,batchId,stageId:'tag'});
    try {
      const result = await tagBatch({ gateway: harness.gateway, store, batchId, provider: input.provider, limit: input.limit, force: Boolean(input.force), maxAgeHours: batchMaxAgeHours(store.getBatch(batchId)), workspaceRoot: config.workspaceRoot });
      try {
        const cardResult = await ensureBatchEventCards({ gateway: harness.gateway, store, batchId, provider: input.provider, workspaceRoot: config.workspaceRoot, maxAgeHours: batchMaxAgeHours(store.getBatch(batchId)), regenerate: Boolean(input.force) });
        result.eventCards = { total: cardResult.total, generated: cardResult.generated, cached: cardResult.cached, failed: cardResult.failed.length };
      } catch (error) { result.eventCards = { error: error.message }; }
      harness.finish('completed');
      return respond(json, response, 200, result);
    } catch(error){ harness.finish('failed',error.message); throw error; }
  }
  const researchMatch = pathname.match(/^\/api\/batches\/([^/]+)\/ai\/research$/);
  if (researchMatch && request.method === 'POST') {
    const input = await body(request); const batchId = decodeURIComponent(researchMatch[1]); const batch = store.getBatch(batchId);
    if (!batch) return respond(json, response, 404, { error: '批次不存在' });
    const blocked=pipelineFailureGate(batchId,['collect','tag','event-card'],'研判');if(blocked)return respond(json,response,409,blocked);
    let resumeFrom = '';
    if (batch.batch_type !== 'breaking') {
      try {
        const checkpoint = JSON.parse(fs.readFileSync(path.join(batchWorkdir(batch), 'sources', 'discussion-research-stage3-input.json'), 'utf8'));
        if (checkpoint?.batch_id === batchId && Array.isArray(checkpoint.single_pass?.reports) && checkpoint.single_pass.reports.length
          && checkpoint.base_report?.scope?.items?.length) resumeFrom = 'topic_generation';
      } catch { /* 没有阶段 1/2 快照时执行完整研判。 */ }
    }
    return respond(json, response, 202, aiJobs.start({ batchId, provider: input.provider, type: batch.batch_type === 'breaking' ? 'breaking-analysis' : 'research', resumeFrom }));
  }
  const autoMatch = pathname.match(/^\/api\/batches\/([^/]+)\/ai\/auto$/);
  if (autoMatch && request.method === 'POST') {
    const input = await body(request); const batchId = decodeURIComponent(autoMatch[1]);
    if (!store.getBatch(batchId)) return respond(json, response, 404, { error: '批次不存在' });
    const blocked=pipelineFailureGate(batchId,['collect'],'继续流程');if(blocked)return respond(json,response,409,blocked);
    return respond(json, response, 202, aiJobs.start({ batchId, provider: input.provider, type: 'auto' }));
  }
  const eventCardsMatch = pathname.match(/^\/api\/batches\/([^/]+)\/ai\/event-cards$/);
  if (eventCardsMatch && request.method === 'POST') {
    const input = await body(request); const batchId = decodeURIComponent(eventCardsMatch[1]);
    if (!store.getBatch(batchId)) return respond(json, response, 404, { error: '批次不存在' });
    const blocked=pipelineFailureGate(batchId,['collect','tag'],'生成事件卡');if(blocked)return respond(json,response,409,blocked);
    return respond(json, response, 202, aiJobs.start({ batchId, provider: input.provider, type: 'event-cards', force: Boolean(input.force) }));
  }
  if (pathname === '/api/daily' && request.method === 'GET') {
    try {
      const now = Date.now();
      const range = normalizeDailyRange({ from: searchParams.get('from'), to: searchParams.get('to'), preset: searchParams.get('preset') }, now);
      const events = radar?.eventsForRange ? radar.eventsForRange(range.from, range.to, { now }).map(radarEventView) : [];
      const archiveEntries = listDailyBriefBatches(store, 40);
      const history = archiveEntries.map((entry) => {
        const manifest = entry.source === 'radar' ? readDailySocialManifest(workspaceRoot, entry.batch) : null;
        return {
          batchId: entry.batchId, date: entry.date, batchType: entry.batch.batch_type, source: entry.source,
          title: entry.hasArticle ? entry.title : (manifest?.publishTitle || manifest?.title || entry.title), batchTitle: entry.batchTitle,
          hasArticle: entry.hasArticle, hasSocial: Boolean(manifest), socialTitle: manifest?.publishTitle || manifest?.title || '',
          updatedAt: entry.updatedAt,
        };
      }).filter((item) => item.source === 'batch' || item.hasArticle || item.hasSocial);
      const latestBatchId = history[0]?.batchId || null;
      const requestedBatchId = String(searchParams.get('batchId') || '').trim();
      let reportBatch = null;
      if (requestedBatchId) {
        const entry = archiveEntries.find((item) => item.batchId === requestedBatchId);
        if (!entry || !history.some((item) => item.batchId === requestedBatchId)) return respond(json, response, 404, { error: '往期早报不存在或已不可读取' });
        reportBatch = entry.batch;
      } else {
        reportBatch = archiveEntries.find((item) => item.batchId === latestBatchId)?.batch || null;
      }
      const documents = reportBatch ? store.listDocuments(reportBatch.id).filter((item) => item.kind === 'daily-draft' || item.kind === 'daily-final') : [];
      const jobs = reportBatch ? store.listAiRuns(reportBatch.id, 30).filter((job) => job.type === 'daily').slice(0, 5).map(dailyJobView) : [];
      const socialManifest = reportBatch ? readDailySocialManifest(workspaceRoot, reportBatch) : null;
      const social = socialManifest ? {
        ...socialManifest,
        htmlUrl: `/api/candidates/${socialManifest.candidateId}/social-cards/files/${encodeURIComponent(socialManifest.html || 'ai-beautified.html')}`,
        zipUrl: `/api/candidates/${socialManifest.candidateId}/social-cards/download`,
        detailUrl: `/api/candidates/${socialManifest.candidateId}/social-cards`,
        images: socialManifest.images.map((image) => {
          const relative = `${socialManifest.imageDir || 'ai-beautified-output'}/${image.name}`;
          const url = `/api/candidates/${socialManifest.candidateId}/social-cards/files/${encodeURIComponent(relative)}`;
          return { ...image, url: `${url}?v=${encodeURIComponent(socialManifest.generatedAt || '')}`, downloadUrl: `${url}?download=1` };
        }),
      } : null;
      return respond(json, response, 200, {
        range, events,
        batch: reportBatch ? { id: reportBatch.id, title: reportBatch.title, batchDate: reportBatch.batch_date, batchType: reportBatch.batch_type, lifecycleStatus: reportBatch.lifecycle_status } : null,
        documents, jobs, social,
        latestBatchId, history,
        archive: reportBatch ? { isPast: reportBatch.id !== latestBatchId, source: reportBatch.batch_type === 'daily' ? 'radar' : 'batch' } : null,
      });
    } catch (error) { return respond(json, response, 400, { error: error.message }); }
  }
  if (pathname === '/api/daily' && request.method === 'POST') {
    try {
      const input = await body(request);
      if (input.outputKind != null && !['article', 'social'].includes(String(input.outputKind))) {
        return respond(json, response, 400, { error: '早报形式仅支持 article 或 social' });
      }
      const outputKind = input.outputKind === 'social' ? 'social' : 'article';
      const now = Date.now();
      const range = normalizeDailyRange({ from: input.from, to: input.to, preset: input.preset }, now);
      const ids = [...new Set((Array.isArray(input.eventIds) ? input.eventIds : []).map(String).filter(Boolean))];
      if (ids.length < 2) return respond(json, response, 400, { error: '请至少选择 2 个热点事件' });
      if (ids.length > 12) return respond(json, response, 400, { error: '单次早报最多选择 12 个热点事件' });
      const events = radar?.eventsForRange ? radar.eventsForRange(range.from, range.to, { now }) : [];
      const byId = new Map(events.map((event) => [String(event.id), event]));
      const selected = ids.map((id) => byId.get(id)).filter(Boolean);
      if (selected.length !== ids.length) return respond(json, response, 409, { error: '部分所选事件已不在当前时间范围，或事件卡已失效，请刷新后重选' });
      const newsItems = selected.map(radarNewsItem);
      const focus = radarDailyFocus(selected, range);
      const reportDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || '')) ? String(input.date) : shanghaiDate(now);
      const reportBatch = ensureDailyReportBatch(store, reportDate);
      const requestedStages = input.stageSkills && typeof input.stageSkills === 'object' ? input.stageSkills : {};
      const hasExplicitStages = Object.values(requestedStages).some((value) => String(value || '').trim());
      const previousSnapshot = outputKind === 'article' && !(input.useLatestSkill === true || input.skillId || hasExplicitStages) ? store.findLatestGenerationSnapshot({ batchId: reportBatch.id, candidateId: null, purposes: ['daily'] }) : null;
      const skillSelection = outputKind === 'article' && !previousSnapshot
        ? await resolveEntryWriterSkill({workspaceRoot:root,entryPoint:'batch-daily',contentType:'daily',requestedSkillId:input.skillId,recommendedSkillId:'wechat-mp-daily'})
        : null;
      const stageSelections = outputKind === 'article' ? (previousSnapshot ? null : await resolveArticleStageSkills({ workspaceRoot: root, entryPoint: 'batch-daily', requested: requestedStages })) : null;
      const retryFocuses = selected.map((event) => ({ dimension: 'event', key: String(event.id), label: event.title || '', from: range.from, to: range.to }));
      const job = aiJobs.start({
        batchId: reportBatch.id, provider: previousSnapshot ? null : input.provider, type: 'daily', snapshotId: previousSnapshot?.id || null,
        skillSelection, stageSelections, focuses: retryFocuses, source: 'radar', sourceEvents: newsItems, sourceFocus: focus, sourceRange: range, outputKind,
      });
      return respond(json, response, 202, { ...job, outputKind, batch: { id: reportBatch.id, title: reportBatch.title, batchDate: reportBatch.batch_date, batchType: reportBatch.batch_type }, range });
    } catch (error) { return respond(json, response, 400, { error: error.message }); }
  }
  const dailyMatch = pathname.match(/^\/api\/batches\/([^/]+)\/daily$/);
  if (dailyMatch && request.method === 'GET') {
    const batchId = decodeURIComponent(dailyMatch[1]); const batch = store.getBatch(batchId);
    if (!batch) return respond(json, response, 404, { error: '批次不存在' });
    let eventCards = [], focusOptions = [];
    try {
      const cardFile = path.join(batchWorkdir(batch), 'sources', 'event-cards.json');
      if (fs.existsSync(cardFile)) {
        eventCards = JSON.parse(fs.readFileSync(cardFile, 'utf8'))?.items || [];
        const eligible = batch.hotspots.filter(isResearchEligibleHotspot).filter((item) => isFreshForBatch(item, batch.batch_date, batchMaxAgeHours(batch)));
        const clusters = loadStableBatchEvents({ workspaceRoot: root, batch, hotspots: eligible });
        for (const event of clusters) event.card = eventCards.find((card) => String(card.event_id) === String(event.event_id)) || null;
        focusOptions = dailyFocusOptions(clusters);
      }
    } catch {}
    const documents = store.listDocuments(batchId).filter((item) => item.kind === 'daily-draft' || item.kind === 'daily-final');
    const jobs = store.listAiRuns(batchId, 30).filter((job) => job.type === 'daily').slice(0, 5).map((job) => {
      let focuses = []; try { const parsed = JSON.parse(job.result_json || '{}'); if (Array.isArray(parsed.focuses)) focuses = parsed.focuses; } catch {}
      return { id: job.id, status: job.status, progress: job.progress, error: job.error, failure: job.failure || null, provider: job.provider, focuses, createdAt: job.created_at, updatedAt: job.updated_at };
    });
    return respond(json, response, 200, { batch: { id: batch.id, title: batch.title, batchDate: batch.batch_date, batchType: batch.batch_type }, eventCards, focusOptions, documents, jobs });
  }
  if (dailyMatch && request.method === 'POST') {
    const batchId = decodeURIComponent(dailyMatch[1]); const batch = store.getBatch(batchId);
    if (!batch) return respond(json, response, 404, { error: '批次不存在' });
    const input = await body(request); const requestedStages = input.stageSkills && typeof input.stageSkills === 'object' ? input.stageSkills : {};
    const hasExplicitStages = Object.values(requestedStages).some((value) => String(value || '').trim());
    const previousSnapshot = (input.useLatestSkill === true || input.skillId || hasExplicitStages) ? null : store.findLatestGenerationSnapshot({ batchId, candidateId: null, purposes: ['daily'] });
    const skillSelection = previousSnapshot ? null : await resolveEntryWriterSkill({
      workspaceRoot:root,entryPoint:'batch-daily',contentType:'daily',requestedSkillId:input.skillId,recommendedSkillId:'wechat-mp-daily',
    });
    const stageSelections = previousSnapshot ? null : await resolveArticleStageSkills({ workspaceRoot: root, entryPoint: 'batch-daily', requested: requestedStages });
    return respond(json, response, 202, aiJobs.start({ batchId, provider: previousSnapshot ? null : input.provider, type: 'daily', snapshotId: previousSnapshot?.id || null, skillSelection, stageSelections, focuses: Array.isArray(input.focuses) ? input.focuses : [], focus: input.focus || null }));
  }
  if (request.method === 'GET' && pathname === '/api/jobs') return respond(json, response, 200, store.listRecentRuns(boundedLimit(searchParams,40,500)));
  const cancelJobMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
  if (cancelJobMatch && request.method === 'POST') {
    const jobId = decodeURIComponent(cancelJobMatch[1]);
    const result = aiJobs.cancel(jobId);
    if (!result.ok) {
      if (result.code === 'JOB_NOT_FOUND') return respond(json, response, 404, { error: '任务不存在或服务已重启', code: result.code });
      return respond(json, response, 409, { error: '当前任务无法取消', code: result.code, status: result.status });
    }
    if (result.cancelling) return respond(json, response, 202, { ...result.job, cancelled: false, status: 'cancelling' });
    if (result.alreadyStopped) return respond(json, response, 200, { ...result.job, cancelled: false, alreadyStopped: true });
    return respond(json, response, 200, { ...result.job, cancelled: true });
  }
  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobMatch && request.method === 'GET') {
    const persistedSource = /^source:(\d+)$/.exec(jobMatch[1]);
    const job = jobs.get(jobMatch[1]) ?? aiJobs.get(jobMatch[1]) ?? (persistedSource ? store.getSourceRun(Number(persistedSource[1])) : null);
    return respond(json, response, job ? 200 : 404, job ?? { error: '任务不存在或服务已重启' });
  }
  return false;
}
