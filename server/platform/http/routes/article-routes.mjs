import fs from 'node:fs';
import nodePath from 'node:path';
import crypto from 'node:crypto';
import { buildBreakingEditorialContext, ensureBreakingEditorialFacts, evaluateEditorialReadiness, normalizeRejectedAngles } from '../../../features/articles/index.mjs';
import { evaluateDocumentTitleGate, titleLintArtifactName } from '../../../features/articles/application/article-title-gate.mjs';
import { createRequestHarnessGateway, resolveSkillToolPolicy } from '../../skills/pipeline-runtime.mjs';
import { listArticleStageSkillSlots, resolveArticleStageSkills, resolveEntryWriterSkill } from '../../skills/entry-routing.mjs';
import { executeCapabilityWithPreference } from '../../tools/capability-slots.mjs';
import { getToolRegistry } from '../../tools/index.mjs';
import { runEditorialAgentTurn } from '../../../features/articles/application/agent/editorial-adapter.mjs';
import { extractLocalProjectPath } from '../../integrations/local-project-reader.mjs';
import { createNdjsonSession } from '../route-helpers.mjs';
import { runWithThinkingSink } from '../../llm/gateway.mjs';
import { readDiscussionResearchContext } from '../../../features/research/index.mjs';
import { buildMaterialBrief } from '../../../shared/domain/material-brief.mjs';
import { buildArticleReviewIssueReport, reviewArtifactFileNames } from '../../../features/articles/application/article-review-issues.mjs';
import { readReaderReactions, writeReaderReactions, xPostId } from '../../../features/articles/application/reader-reactions-cache.mjs';
import { readerDiscussionSource, fetchPublicReaderReactions } from '../../../features/articles/application/public-reader-reactions.mjs';
import { ExtensionConfigurationService } from '../../extensions/configuration-service.mjs';
import { createCollectorRuntime } from '../../collectors/runtime-registry.mjs';

// capability-call: cap_content_passage_retrieve

export async function handleArticleRoutes(context) {
  // agent-callsite: editorial — Phase 0 baseline; current production flow remains bespoke.
  const { request, response, pathname, store, json, body, candidateEventGroups, fetchCandidateSource, config, root, writeUtf8, path, batchWorkdir, lockedBrief, draftArticle, models, aiJobs, localSecurity } = context;
  function reviewArtifactsForDocument(document) {
    if (typeof store.listArtifacts !== 'function') return [];
    const artifactNames = new Set(reviewArtifactFileNames());
    const documentDir = document.file_path ? nodePath.resolve(nodePath.dirname(document.file_path)) : '';
    return store.listArtifacts({ batchId: document.batch_id }).filter((artifact) => {
      const sameCandidate = document.candidate_row_id == null
        ? artifact.candidate_row_id == null
        : Number(artifact.candidate_row_id) === Number(document.candidate_row_id);
      // 兼容旧成稿链：历史产物没有 candidate_row_id，但同批次不同候选各自位于独立目录。
      const sameLegacyDirectory = !sameCandidate && !artifact.candidate_row_id && documentDir && artifact.file_path
        && nodePath.resolve(nodePath.dirname(artifact.file_path)) === documentDir;
      return (sameCandidate || sameLegacyDirectory) && artifactNames.has(String(artifact.name || ''));
    });
  }
  async function fetchSourceForCandidate(candidate, input = {}) {
    const skillId = 'wechat-mp-topic-to-article';
    const policy = await resolveSkillToolPolicy({ workspaceRoot: root, skillId });
    return fetchCandidateSource({
      store,
      sourceFetch: config.sourceFetch,
      candidateId: candidate.id,
      root,
      ...input,
      toolContext: {
        store,
        batchId: candidate.batch_id,
        candidateId: candidate.id,
        skillId,
        allowedCapabilities: policy.allowedCapabilities,
      },
    });
  }
  async function fetchReaderReactionsForCandidate(candidate, hotspots, { force = false } = {}) {
    const targets = [...new Map((hotspots || []).filter((hotspot) => hotspot?.id && /^https?:\/\//i.test(hotspot.url || ''))
      .map((hotspot) => [Number(hotspot.id), hotspot])).values()]
      .sort((a, b) => {
        const priority = h => ['ok', 'empty'].includes(readReaderReactions(root, h.id)?.status) ? 1 : 0;
        return priority(a) - priority(b);
      }).slice(0, 5);
    if (!targets.length) return [];
    let xCollector;
    const getXCollector = async () => {
      if (xCollector) return xCollector;
      const extensionConfiguration = new ExtensionConfigurationService({ root, repository: store.repositories.extensionSettings });
      const registry = await createCollectorRuntime({ root, config, configurationResolver: (manifest) =>
        extensionConfiguration.resolve({ extensionType: 'collector', extensionId: manifest.id, manifest }) });
      xCollector = registry.get('x-search-collector');
      if (!xCollector) throw new Error('X 搜索 / TwitterAPI 采集器未启用');
      return xCollector;
    };
    const results = [];
    const persist = (hotspotId, value) => {
      try { writeReaderReactions(root, hotspotId, value); return true; }
      catch { return false; }
    };
    for (const hotspot of targets) {
      const postId = xPostId(hotspot.url);
      const source = readerDiscussionSource(hotspot.url) || { provider: 'Hacker News search', url: hotspot.url };
      const cached = readReaderReactions(root, hotspot.id);
      if (!force && cached && ['ok', 'empty'].includes(cached.status)) {
        results.push({ hotspotId: hotspot.id, status: cached.status, count: cached.comments?.length || 0, cached: true });
        continue;
      }
      const fetchedAt = new Date().toISOString();
      try {
        if (source.provider !== 'TwitterAPI') {
          const result = await fetchPublicReaderReactions(source);
          const status = result.comments.length ? 'ok' : 'empty';
          const saved = persist(hotspot.id, { hotspotId: Number(hotspot.id), postId, sourceUrl: hotspot.url,
            status, fetchedAt, provider: result.provider, comments: result.comments });
          results.push({ hotspotId: hotspot.id, status: saved ? status : 'failed', count: saved ? result.comments.length : 0,
            ...(!saved ? { error: '评论已抓取，但本地缓存写入失败' } : {}) });
          continue;
        }
        const xCollector = await getXCollector();
        const result = await xCollector.adapter.collect({
          mode: 'replies', tweetId: postId, limit: 12, sortBy: 'Likes',
        });
        if (result?.status !== 'ok') throw new Error(result?.error?.message || result?.message || '评论接口未返回成功结果');
        const items = Array.isArray(result.items) ? result.items : Array.isArray(result.data?.items) ? result.data.items : [];
        const comments = items.map((item) => ({
          id: String(item.externalId || item.id || ''), text: String(item.summary || item.title || '').trim().slice(0, 1200),
          url: String(item.url || ''), author: String(item.author || ''), createdAt: String(item.publishedAt || ''),
          likes: Number.isFinite(Number(item.metrics?.likes)) ? Number(item.metrics.likes) : null,
        })).filter((item) => item.text).slice(0, 12);
        const saved = persist(hotspot.id, {
          hotspotId: Number(hotspot.id), postId, sourceUrl: hotspot.url, status: comments.length ? 'ok' : 'empty',
          fetchedAt, provider: result.provenance?.provider || result.provenance?.plugin || 'TwitterAPI', comments,
        });
        results.push({ hotspotId: hotspot.id, status: saved ? (comments.length ? 'ok' : 'empty') : 'failed', count: saved ? comments.length : 0, ...(!saved ? { error: '评论已抓取，但本地缓存写入失败' } : {}) });
      } catch (error) {
        const message = String(error?.message || error || '评论抓取失败').slice(0, 500);
        persist(hotspot.id, { hotspotId: Number(hotspot.id), postId, sourceUrl: hotspot.url, status: 'failed', fetchedAt, error: message, comments: [] });
        results.push({ hotspotId: hotspot.id, status: 'failed', error: message });
      }
    }
    return results;
  }
  // 编辑会摘录检索：经能力槽位偏好调用 cap_content_passage_retrieve（read-only 纯本地计算），
  // 插件缺失或被禁用时返回 null，编辑室自动回退截断注入。
  async function editorialRetrieve(candidate) {
    return async ({ documents, query, ...options }) => {
      const result = await executeCapabilityWithPreference(root, 'cap_content_passage_retrieve', { documents, query, ...options },
        { store, batchId: candidate.batch_id, candidateId: candidate.id });
      return result.status === 'ok' ? result.data.selections : null;
    };
  }
  const editorialMatch = pathname.match(/^\/api\/candidates\/(\d+)\/editorial$/);
  const stageSkillsMatch=pathname.match(/^\/api\/candidates\/(\d+)\/stage-skills$/);
  if(stageSkillsMatch&&request.method==='GET'){
    const candidate=store.getCandidate(Number(stageSkillsMatch[1]));
    if(!candidate)return json(response,404,{error:'候选不存在'});
    return json(response,200,await listArticleStageSkillSlots({workspaceRoot:root}));
  }
  if (editorialMatch && request.method === 'GET') {
    const candidate = store.getCandidate(Number(editorialMatch[1]));
    return json(response, candidate ? 200 : 404, candidate?.editorial ?? { error: '候选不存在' });
  }

  const docContentMatch=pathname.match(/^\/api\/documents\/(\d+)\/content$/);
  if (docContentMatch && request.method === "GET") {
    const doc = store.getDocumentContent(Number(docContentMatch[1]));
    if (!doc) return json(response, 404, { code: 'DOCUMENT_NOT_FOUND', error: '文稿不存在' });
    // Render article text in a self-contained, explicitly themed document so
    // DSH's dark-mode defaults cannot make it unreadable on a white background.
    // Escape all stored content and keep scripts, remote assets, and navigation disabled.
    const articleText = String(doc.content || doc.title || '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character]);
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'self' dsh-app://app; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none';",
      "cache-control": "no-store",
    });
    return response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><style>html,body{min-height:100%;margin:0;background:#fff;color:#202124}body{padding:24px clamp(18px,4vw,56px);font:15px/1.85 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}main{max-width:900px;margin:0 auto;white-space:pre-wrap;overflow-wrap:anywhere}::selection{background:#315fce;color:#fff}</style></head><body><main>${articleText}</main></body></html>`);
  }

  const reviewIssuesMatch = pathname.match(/^\/api\/documents\/(\d+)\/review-issues$/);
  if (reviewIssuesMatch && request.method === 'GET') {
    const document = store.getDocumentById(Number(reviewIssuesMatch[1]));
    if (!document) return json(response, 404, { error: '文稿不存在' });
    const report = buildArticleReviewIssueReport({ document, artifacts: reviewArtifactsForDocument(document) });
    return json(response, 200, { ...report, contentHash: crypto.createHash('sha256').update(String(document.content || ''), 'utf8').digest('hex') });
  }

  const reviewRunMatch = pathname.match(/^\/api\/documents\/(\d+)\/review$/);
  if (reviewRunMatch && request.method === 'POST') {
    const document = store.getDocumentById(Number(reviewRunMatch[1]));
    if (!document) return json(response, 404, { error: '文稿不存在' });
    const input = await body(request);
    return json(response, 202, aiJobs.start({
      batchId: document.batch_id,
      candidateId: document.candidate_row_id,
      provider: input.provider,
      type: 'article-review',
      documentKind: document.kind,
    }));
  }

  const reviewConfirmMatch = pathname.match(/^\/api\/documents\/(\d+)\/review-confirm$/);
  if (reviewConfirmMatch && request.method === 'POST') {
    const document = store.getDocumentById(Number(reviewConfirmMatch[1]));
    if (!document) return json(response, 404, { error: '文稿不存在' });
    const input = typeof body === 'function' ? await body(request) : {};
    const currentContentHash = crypto.createHash('sha256').update(String(document.content || ''), 'utf8').digest('hex');
    if (Object.hasOwn(input, 'expectedContentHash') && input.expectedContentHash !== currentContentHash) {
      return json(response, 409, { code: 'DOCUMENT_CHANGED', error: '文稿已变更，请重新读取并确认当前版本' });
    }
    const titleGate = evaluateDocumentTitleGate({ store, document, workspaceRoot: root });
    const lintFileName = titleLintArtifactName(document.kind);
    let lintFilePath = '';
    if (document.file_path) {
      lintFilePath = nodePath.join(nodePath.dirname(document.file_path), lintFileName);
      try {
        fs.mkdirSync(nodePath.dirname(lintFilePath), { recursive: true });
        fs.writeFileSync(lintFilePath, `${JSON.stringify(titleGate.titleLint, null, 2)}\n`, 'utf8');
        if (typeof store.upsertArtifact === 'function') {
          const stat = fs.statSync(lintFilePath);
          store.upsertArtifact({ batchId: document.batch_id, candidateId: document.candidate_row_id ?? null, kind: '标题策略校验', name: lintFileName,
            path: lintFilePath, size: stat.size, modifiedAt: stat.mtime.toISOString(), rootRunId: null, workflowRunId: null, stageId: 'article-review' });
        }
      } catch (error) {
        return json(response, 500, { code: 'TITLE_LINT_WRITE_FAILED', error: `无法保存标题校验结果：${error.message}` });
      }
    }
    if (titleGate.issue) {
      return json(response, 409, { code: 'TITLE_GATE_FAILED', error: titleGate.issue.message,
        failure: { reasonCode: 'TITLE_GATE_FAILED', stage: 'title-lock', retryable: false, nextAction: 'edit_title', artifactPath: lintFilePath, documentId: document.id, attempts: {}, issues: [titleGate.issue] },
        issues: [titleGate.issue] });
    }
    const report = buildArticleReviewIssueReport({ document, artifacts: reviewArtifactsForDocument(document) });
    const provided = Array.isArray(input.acknowledgedIssueFingerprints) ? input.acknowledgedIssueFingerprints.map(String) : null;
    if (report.issues.length && !provided) {
      return json(response, 409, { code: 'REVIEW_ACKNOWLEDGEMENT_REQUIRED', error: '人工确认前需明确确认当前待处理建议',
        requiredIssueFingerprints: report.issues.map((item) => item.fingerprint), issues: report.issues });
    }
    if (provided) {
      const missing = report.issues.filter((item) => !provided.includes(item.fingerprint));
      if (missing.length) return json(response, 409, { code: 'REVIEW_ACKNOWLEDGEMENT_REQUIRED', error: '确认列表未覆盖全部当前待处理建议',
        missingIssueFingerprints: missing.map((item) => item.fingerprint), issues: report.issues });
    }
    const confirmedAt = new Date().toISOString();
    const contentHash = crypto.createHash('sha256').update(String(document.content || ''), 'utf8').digest('hex');
    const acknowledgement = {
      confirmedAt, contentHash, note: String(input.note || '').trim().slice(0, 500), source: 'manual-confirm',
      titleGate: { pass: true, policyContentHash: titleGate.titleLint.policy?.contentHash || '' },
      issues: report.issues.map((item) => ({ fingerprint: item.fingerprint, type: item.type, stage: item.stage, message: item.message })),
    };
    // 确认绑定当前已保存正文；正文再次保存时，编辑器会把审核状态重置为 unverified。
    const confirmed = store.saveDocument({
      batchId: document.batch_id,
      candidateId: document.candidate_row_id,
      kind: document.kind,
      title: document.title,
      content: document.content,
      filePath: document.file_path,
      status: document.kind === 'final' || document.kind === 'daily-final' ? 'finalized' : document.status,
      reviewState: 'confirmed',
      reviewAcknowledgement: acknowledgement,
    });
    return json(response, 200, confirmed);
  }


  const revisionMatch=pathname.match(/^\/api\/documents\/(\d+)\/revisions(?:\/(\d+))?(?:\/(restore))?$/);
  if (revisionMatch && request.method === 'GET') {
    const documentId=Number(revisionMatch[1]);
    if (!store.getDocumentById(documentId)) return json(response,404,{error:'文档不存在'});
    if (!revisionMatch[2]) return json(response,200,store.listDocumentRevisions(documentId));
    const revision=store.getDocumentRevision(documentId,Number(revisionMatch[2]));
    return json(response,revision?200:404,revision||{error:'版本不存在'});
  }
  if (revisionMatch && revisionMatch[3] === 'restore' && request.method === 'POST') {
    const document=store.getDocumentById(Number(revisionMatch[1]));
    const revision=document&&store.getDocumentRevision(document.id,Number(revisionMatch[2]));
    if (!document || !revision) return json(response,404,{error:'文档或版本不存在'});
    if (document.file_path) writeUtf8(document.file_path,revision.content);
    const restored=store.saveDocument({batchId:document.batch_id,candidateId:document.candidate_row_id,
      kind:document.kind,title:revision.title,content:revision.content,filePath:document.file_path,status:revision.status,reviewState:'unverified'});
    return json(response,200,restored);
  }

  // 编辑会回答中粘贴的链接：提取全部 URL 抓取入库，并把每条成功/失败写入对话（对用户与模型可见）
  function extractSuppliedUrls(answer){return [...new Set((String(answer).match(/https?:\/\/[^\s<>"']+/gi)||[]).map((u)=>u.replace(/[，。；、)）\]]+$/,'')))].slice(0,5);}
  function agentBudget(){const value=config.conversationAgent||{};return {maxModelSteps:value.maxModelSteps,maxToolCalls:value.maxToolCalls,maxParallelToolCalls:value.maxParallelToolCalls,maxToolResultChars:value.maxToolResultChars,maxTotalToolResultChars:value.maxTotalToolResultChars,timeoutMs:value.timeoutMs};}
  const editorialAiMatch=pathname.match(/^\/api\/candidates\/(\d+)\/ai\/editorial$/);
  if(editorialAiMatch&&request.method==='POST') {
    const input=await body(request); const answer=String(input.answer||'');const projectPath=extractLocalProjectPath(answer);
    const candidateId=Number(editorialAiMatch[1]); const candidate=store.getCandidate(candidateId);
    if(!candidate)return json(response,404,{error:'候选不存在'});
    if(projectPath&&!localSecurity?.consume(request,'local-project-read'))return json(response,403,{code:'CONFIRMATION_REQUIRED',error:'请先确认允许读取该本地项目'});
    const result=await runEditorialAgentTurn({gateway:models,store,registry:await getToolRegistry(),candidateId,provider:input.provider,answer,events:candidateEventGroups(candidate,12000),retrieve:await editorialRetrieve(candidate),workspaceRoot:root,projectPath,budget:agentBudget(),resumeFrom:String(input.resumeFrom||''),suppliedUrls:extractSuppliedUrls(answer),allowedCapabilities:(await resolveSkillToolPolicy({workspaceRoot:root,skillId:'editorial-room-chat'})).allowedCapabilities});
    return json(response,200,result);
  }
  const editorialStreamMatch=pathname.match(/^\/api\/candidates\/(\d+)\/ai\/editorial\/stream$/);
  if(editorialStreamMatch&&request.method==='POST') {
    const input=await body(request);const answer=String(input.answer||'');const projectPath=extractLocalProjectPath(answer);
    const candidateId=Number(editorialStreamMatch[1]);const candidate=store.getCandidate(candidateId);
    if(!candidate)return json(response,404,{error:'候选不存在'});
    if(projectPath&&!localSecurity?.consume(request,'local-project-read'))return json(response,403,{code:'CONFIRMATION_REQUIRED',error:'请先确认允许读取该本地项目'});
    response.writeHead(200,{'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store','x-accel-buffering':'no','connection':'keep-alive'});
    const stream=createNdjsonSession(request,response);const send=stream.send;
    try {
      const result=await runWithThinkingSink((delta)=>send({type:'thinking',text:delta}),async()=>runEditorialAgentTurn({gateway:models,store,registry:await getToolRegistry(),candidateId,provider:input.provider,answer,events:candidateEventGroups(candidate,12000),retrieve:await editorialRetrieve(candidate),workspaceRoot:root,projectPath,budget:agentBudget(),resumeFrom:String(input.resumeFrom||''),suppliedUrls:extractSuppliedUrls(answer),allowedCapabilities:(await resolveSkillToolPolicy({workspaceRoot:root,skillId:'editorial-room-chat'})).allowedCapabilities,onEvent:send,signal:stream.signal}));
      if(result.reply)send({type:'assistant.delta',text:result.reply});
      send({type:'done',data:{candidate:result.candidate,editorial:result.editorial,usage:result.usage,model:result.model,agentRunId:result.agentRunId,toolCalls:result.toolCalls,resumeFrom:result.resumeFrom||null,limited:Boolean(result.limited),ignoredBecauseLocked:Boolean(result.ignoredBecauseLocked)}});
    } catch(error) {
      const message=error instanceof Error?error.message:String(error||'编辑会调用失败');
      send({type:'error',code:error?.code||'EDITORIAL_AGENT_FAILED',message,error:message});
    }
    stream.end();return true;
  }
  const sourceMatch=pathname.match(/^\/api\/candidates\/(\d+)\/source$/);
  if(sourceMatch&&request.method==='POST') {
    const input=await body(request); const candidateId=Number(sourceMatch[1]);
    const candidate=store.getCandidate(candidateId);
    if(!candidate)return json(response,404,{error:'候选不存在'});
    const force=Boolean(input.force);
    const forceReaderReactions=Boolean(input.readerReactionsForce || force);
    const prepare = async (hotspots, sourceInput = {}) => {
      const source = await fetchSourceForCandidate(candidate, { force, ...sourceInput });
      const readerReactions = await fetchReaderReactionsForCandidate(candidate, hotspots, { force: forceReaderReactions });
      return { ...source, readerReactions };
    };
    // 支持按单个热点或单个事件抓取；默认抓取本选题全部关联事件下的热点原文
    if (input.hotspotId != null) {
      const hotspot=candidateEventGroups(candidate).flatMap((group)=>group.hotspots).find((h)=>h.id===Number(input.hotspotId));
      if(!hotspot)return json(response,404,{error:'该热点不属于本选题的关联事件'});
      return json(response,200,await prepare([hotspot],{hotspots:[hotspot]}));
    }
    if (input.eventId) {
      const group=candidateEventGroups(candidate).find((g)=>g.event_id===String(input.eventId));
      if(!group)return json(response,404,{error:'该事件不属于本选题'});
      return json(response,200,await prepare(group.hotspots,{hotspots:group.hotspots}));
    }
    const seen=new Set(); const all=[];
    for(const group of candidateEventGroups(candidate))for(const hotspot of group.hotspots) {
      if(!seen.has(hotspot.id)){seen.add(hotspot.id);all.push(hotspot);}
    }
    if(all.length)return json(response,200,await prepare(all,{hotspots:all}));
    return json(response,200,await fetchSourceForCandidate(candidate,{force}));
  }
  if (editorialMatch && request.method === 'PUT') {
    const candidateId = Number(editorialMatch[1]);
    if (!store.getCandidate(candidateId)) return json(response, 404, { error: '候选不存在' });
    try { return json(response, 200, store.saveEditorial(candidateId, await body(request))); }
    catch (error) { if (error.code === 'INVALID_EDITORIAL_FIELD') return json(response, 400, { code: error.code, error: error.message }); throw error; }
  }
  const lockMatch = pathname.match(/^\/api\/candidates\/(\d+)\/lock$/);
  if (lockMatch && request.method === 'POST') {
    await body(request);
    const candidateId = Number(lockMatch[1]);
    const candidate = ensureBreakingEditorialFacts({ store, candidateId }) || store.getCandidate(candidateId);
    if (!candidate) return json(response, 404, { error: '候选不存在' });
    const editorial = candidate.editorial;
    const breakingContext = buildBreakingEditorialContext({ store, candidate });
    const events = breakingContext?.events || candidateEventGroups(candidate);
    const researchContext = breakingContext?.researchContext || readDiscussionResearchContext({ workspaceRoot: root, batchId: candidate.batch_id, candidate, events });
    const readiness = evaluateEditorialReadiness({ candidate: { ...candidate, research_context: researchContext }, editorial });
    if (!readiness.ready) return json(response, 409, { error: `编辑底稿未就绪，仍缺：${readiness.missing.join('、')}` });
    // 锁题只依赖当前已保存且通过表单门禁的编辑决策。
    // 事实基座与事实/证据门禁统一在确认成稿后由 article pipeline 执行。
    const materialBrief = buildMaterialBrief({ candidate, editorial, researchContext, events });
    const lockedEditorial = { ...editorial, material_brief: materialBrief };
    const batch = store.getBatch(candidate.batch_id);
    const filePath = path.join(batchWorkdir(batch), candidate.candidate_id, 'article-brief.md');
    const file = writeUtf8(filePath, lockedBrief(candidate, lockedEditorial));
    const researchSelectionPath = path.join(batchWorkdir(batch), candidate.candidate_id, 'editorial-research-selection.json');
    const researchSelection = writeUtf8(researchSelectionPath, JSON.stringify({
      candidate_id: candidate.candidate_id,
      selected: editorial.adopted_research_points || [],
      rejected: normalizeRejectedAngles(editorial.rejected_angles),
      generated_at: new Date().toISOString(),
    }, null, 2));
    store.saveEditorial(candidate.id, { ...lockedEditorial, brief_status: 'LOCKED' });
    store.updateCandidate(candidate.id, { status: 'locked' });
    store.updateBatch(batch.id, { stage: 'drafting', status: 'running' });
    store.upsertArtifact({ batchId: batch.id, kind: '锁定简报', name: 'article-brief.md', path: filePath, ...file });
    store.upsertArtifact({ batchId: batch.id, kind: '研判采用清单', name: 'editorial-research-selection.json', path: researchSelectionPath, ...researchSelection });
    return json(response, 200, { candidate: store.getCandidate(candidate.id), filePath });
  }
  const draftMatch = pathname.match(/^\/api\/candidates\/(\d+)\/ai\/draft$/);
  if (draftMatch && request.method === 'POST') {
    const input = await body(request);
    const candidate=store.getCandidate(Number(draftMatch[1]));
    if(!candidate)return json(response,404,{error:'候选不存在'});
    const harness=createRequestHarnessGateway({gateway:models,store,entryPoint:'article-draft',skillId:'article-drafting',provider:input.provider||models.config.defaultProvider,batchId:candidate.batch_id,candidateId:candidate.id,stageId:'article-drafting'});
    try {
      const result = await draftArticle({ gateway: harness.gateway, store, candidateId: candidate.id,
        provider: input.provider, instructions: input.instructions, existingDraft: input.existingDraft });
      harness.finish('completed');
      return json(response, 200, { content: result.content, provider: result.provider, model: result.model,
        usage: result.usage, context: { beforeTokens: result.context.beforeTokens,
          afterTokens: result.context.afterTokens, compressed: result.context.compressed } });
    } catch(error){ harness.finish('failed',error.message); throw error; }
  }
  const articleMatch = pathname.match(/^\/api\/candidates\/(\d+)\/ai\/article$/);
  if (articleMatch && request.method === 'POST') {
    const candidate = store.getCandidate(Number(articleMatch[1]));
    if (!candidate) return json(response, 404, { error: '候选不存在' });
    const input = await body(request);
    const requestedStages=input.stageSkills&&typeof input.stageSkills==='object'?input.stageSkills:{};
    // 成稿是用户主动发起的新运行，默认读取当前阶段模型与技能配置。
    // 只有显式要求复用时才恢复旧快照，避免切换阶段模型后仍被历史模型锁定。
    const reusePreviousSnapshot=input.reuseSnapshot===true||input.useLatestSkill===false;
    const previousSnapshot=reusePreviousSnapshot&&!input.skillId&&!Object.values(requestedStages).some(Boolean)?store.findLatestGenerationSnapshot({
      batchId:candidate.batch_id,candidateId:candidate.id,purposes:['article'],
    }):null;
    const skillSelection=previousSnapshot?null:await resolveEntryWriterSkill({
      workspaceRoot:root,entryPoint:'hotspot-article',requestedSkillId:input.skillId,
    });
    const stageSelections=previousSnapshot?null:await resolveArticleStageSkills({workspaceRoot:root,requested:requestedStages});
    return json(response, 202, aiJobs.start({ batchId: candidate.batch_id, candidateId: candidate.id,
      provider:previousSnapshot?null:input.provider, type:'article', snapshotId:previousSnapshot?.id||null,skillSelection,stageSelections }));
  }
  return false;
}
