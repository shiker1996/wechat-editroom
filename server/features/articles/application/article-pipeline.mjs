import crypto from 'node:crypto';
import { resolveArticleStageSkills, resolveEntryWriterSkill } from '../../../platform/skills/entry-routing.mjs';
import { assertReviewVersion } from '../../../shared/domain/review-version.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { ARTICLE_PROMPTS, ARTICLE_PROMPT_VERSION, ARTICLE_LENGTH_ADJUSTMENT_THRESHOLD, planArticleLengthAdjustment, draftSystemPrompt, articleReaderContext, articlePromptManifest, articleChangedPassages } from './article-prompts.mjs';
import { buildArticleBriefView, articleFactAuthorityView } from './article-pipeline-contract.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { normalizeDistributionLane } from '../../../shared/domain/distribution-strategy.mjs';
import { parseModelJson, completeJsonWithRetry } from '../../../platform/llm/model-json.mjs';
import { evaluateEditorialReadiness } from '../domain/editorial-readiness.mjs';
import { normalizeMaterialBrief, parseMaterialBrief } from '../../../shared/domain/material-brief.mjs';
import { deriveWritingStance, citationPolicyForStance, visualPolicyForStance } from '../../../shared/domain/writing-stance.mjs';
import { normalizeResearchPoints, normalizeRejectedAngles } from '../domain/research-selection.mjs';
import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { bindGenerationSnapshot, bindPipelineHarnessGateway, prepareSkillRun } from '../../../platform/skills/pipeline-runtime.mjs';
import { configuredRepairAttempts, evaluateConfiguredGates } from '../../../platform/skills/configuration.mjs';
import { batchTopicsDir, batchArticlesDir, candidateArticleDir } from '../../../platform/core/workspace-paths.mjs';
import { resolveArticleLength } from '../../../platform/core/config.mjs';
import { evaluateArticleFactEligibility } from '../domain/article-fact-eligibility.mjs';
import { inspectPlanningMetaLeakage } from '../domain/article-quality.mjs';
import { resolveEditorialPlaybook, formatPlaybookForStage, createEditorialPlaybookSnapshot } from '../../../shared/domain/editorial-playbook.mjs';
import { buildTitleStrategyInstruction, applyTitleStrategyLint, selectRecentTitleWindow } from '../domain/title-strategy.mjs';
import { evaluateDocumentTitleGate, evaluateFinalTitleGate, titleLintArtifactName } from './article-title-gate.mjs';
import { buildArticleBlueprint } from '../domain/article-blueprint.mjs';
import { buildArticleGrowthReview } from '../domain/article-growth-review.mjs';
import { readDiscussionResearchContext } from '../../research/index.mjs';
import { callDecisionTool, DECISION_TITLE_PLAN_TOOL, decisionToolDefinition, normalizeDecisionTitlePlan } from '../../../platform/llm/decision-tools.mjs';
import {
  buildPublicationClaimRegister, enrichFactBaseClaims, extractArticleTitle, publicationComplianceIssue,
  publicationCompliancePrompt, publicationFactBaseIssues, scanPublicationRisk,
} from '../domain/publication-compliance.mjs';
import {
  ARTICLE_LENGTH_RANGE, articleLengthStatus, articleStageOutputIssue, authorizedWritingBrief,
  buildDraftUserPrompt, buildDraftOutlineView, buildArticlePlanningView, replaceArticleTitle, compositeSourceText, normalizePlanningResult, selectArticleType,
  readArticleSourceInput, sourceCacheIssue, buildResearchCoveragePrompt,
} from './article-pipeline-contract.mjs';
export {
  ARTICLE_LENGTH_RANGE, articleLengthStatus, articleStageOutputIssue, authorizedWritingBrief,
  buildDraftUserPrompt, buildDraftOutlineView, buildArticlePlanningView, replaceArticleTitle, compositeSourceText, normalizePlanningResult, selectArticleType,
  readArticleSourceInput, sourceCacheIssue, unverifiedFactBaseIssue, buildResearchCoveragePrompt,
} from './article-pipeline-contract.mjs';
export {
  buildPublicationClaimRegister, enrichFactBaseClaims, extractArticleTitle, publicationComplianceIssue,
  publicationCompliancePrompt, publicationFactBaseIssues, scanPublicationRisk,
} from '../domain/publication-compliance.mjs';

function writeFile(filePath,content) { fs.mkdirSync(path.dirname(filePath),{recursive:true}); const temp=`${filePath}.tmp`; fs.writeFileSync(temp,String(content).trimEnd()+'\n','utf8'); fs.renameSync(temp,filePath); return fs.statSync(filePath); }
function cleanMarkdown(value) { return String(value||'').trim().replace(/^```(?:markdown)?\s*/i,'').replace(/\s*```$/,''); }
function visibleChars(markdown) { return articleLengthStatus(markdown,{min:0,max:Number.MAX_SAFE_INTEGER}).count; }
function issueMessage(issue) { return typeof issue === 'string' ? issue : String(issue?.message || ''); }
function issueType(issue) { return typeof issue === 'string' ? '' : String(issue?.type || '').trim().toLowerCase(); }

// 文章内容问题与“模型没有产出文章”分开处理：前者可以把终稿交给编辑器修订，
// 后者说明当前阶段没有可供编辑的文章，仍然需要终止流水线。
const ARTICLE_OUTPUT_BLOCKER_PATTERN = /模型返回空内容|工具操作说明|未返回.*(?:文章|Markdown)|输出无效|无法生成|模型调用失败/i;
export function articleGateBlockingIssues(gate = {}) {
  return (Array.isArray(gate?.issues) ? gate.issues : []).filter((issue) => {
    const type = issueType(issue);
    return type === 'output' || ARTICLE_OUTPUT_BLOCKER_PATTERN.test(issueMessage(issue));
  });
}

export function articleGateNeedsEditorialReview(gate = {}) {
  return gate?.pass === false || (Array.isArray(gate?.issues) && gate.issues.length > 0);
}

function parseJsonResult(result,store) {
  return parseModelJson(result,{store,label:'文章流水线'});
}

async function generateTitlePlan({ gateway, store, provider, batchId, candidateId, systemPrompt, purpose, payload, fallbackTitle, maxOutputTokens = 5000 }) {
  const messages = [
    { role: 'system', content: systemPrompt, protected: true },
    { role: 'user', content: JSON.stringify(payload), protected: true },
  ];
  const fallback = async () => completeJsonWithRetry({
    gateway, store, label: '文章流水线',
    request: { provider, purpose, batchId, candidateId, jsonMode: true, webSearch: true, maxOutputTokens, messages },
  });
  const decision = await callDecisionTool({
    gateway,
    provider,
    repository: store?.repositories?.extensionSettings,
    purpose,
    batchId,
    candidateId,
    definition: DECISION_TITLE_PLAN_TOOL,
    schema: DECISION_TITLE_PLAN_TOOL.function.parameters,
    webSearch: true,
    messages: [
      { ...messages[0], content: `${messages[0].content}\n\n如果当前调用提供了 decision.title_plan 工具，必须调用一次该工具；工具参数就是标题规划结果，不要输出解释文字。` },
      messages[1],
    ],
    fallback,
  });
  if (!Array.isArray(decision.value?.titleCandidates) || !decision.value.titleCandidates.length) throw new Error('标题阶段未返回候选标题');
  const plan = normalizeDecisionTitlePlan(decision.value, { fallbackTitle });
  return applyHotspotAnchorRule(plan, { topic: [payload?.topic, payload?.article].filter(Boolean).join('\n'), requiredAnchor: payload?.hotspotAnchor || '' });
}

function compactAnchorText(value) {
  return String(value || '').toLocaleLowerCase().replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '');
}

function isSpecificHotspotAnchor(value) {
  const compact = compactAnchorText(value);
  if (!compact || ['ai', 'llm', '技术', '科技', '公司', '企业', '产品', '行业', '大模型', '人工智能', '订阅', '用户', '裁员', '融资', '收购', '开源', '回应', '发布', '更新', '工具', '模型', '争议', '发展', '限制', '数据', '价格', '业务', '组织', '新闻'].includes(compact)) return false;
  return compact.length >= 4 || ['moe', 'rea', 'gpt'].includes(compact);
}

function applyHotspotAnchorRule(plan, { topic = '', requiredAnchor = '' } = {}) {
  const requestedAnchor = String(requiredAnchor || plan?.hotspotAnchor || '').trim();
  const anchor = isSpecificHotspotAnchor(requestedAnchor) ? requestedAnchor : '';
  const sourceHasAnchor = Boolean(anchor) && (Boolean(requiredAnchor)
    || compactAnchorText(topic).includes(compactAnchorText(anchor)));
  const titleCandidates = Array.isArray(plan?.titleCandidates) ? plan.titleCandidates : [];
  const matchingCandidates = sourceHasAnchor
    ? titleCandidates.filter((item) => compactAnchorText(item?.title).includes(compactAnchorText(anchor)))
    : [];
  const selected = matchingCandidates.find((item) => item.title === plan?.selectedTitle)
    || matchingCandidates.slice().sort((left, right) => (Number(right?.score) || 0) - (Number(left?.score) || 0))[0];
  return {
    ...plan,
    hotspotAnchor: anchor,
    hotspotAnchorStatus: !sourceHasAnchor ? 'anchor_missing_or_unverified' : matchingCandidates.length ? 'matched' : 'title_anchor_missing',
    selectedTitle: selected?.title || plan?.selectedTitle,
  };
}

export function buildReviewRepairPrompt({ factBase = {}, article = '', review = {} }) {
  return JSON.stringify({ article, issues: typeof review === 'string' ? review : review.issues || [],
    evidence: articleFactAuthorityView(factBase) });
}

function artifact(store,batchId,kind,name,filePath,trace={}) { const stat=fs.statSync(filePath); store.upsertArtifact({batchId,candidateId:trace.candidateId??null,kind,name,path:filePath,size:stat.size,modifiedAt:stat.mtime.toISOString(),rootRunId:trace.rootRunId??null,workflowRunId:trace.workflowRunId??null,stageId:trace.stageId??null}); }
export const ARTICLE_STAGE_CONTRACT = Object.freeze([
  { id: 'fact-base', skill: 'wechat-mp-topic-to-article' },
  { id: 'drafting', articleType: true },
  { id: 'review', skill: 'article-reviewer' },
  { id: 'length-adjustment', articleType: true },
  { id: 'title-lock', skill: 'title-generator' },
]);

// Legacy composition API retained for other consumers; the direct-brief lifecycle uses ARTICLE_PROMPTS.
export function buildArticleStageSystem(orchestrator, stage, ...children) {
  const total = String(orchestrator?.prompt || '').trim();
  if (!total) throw new Error('项目成稿总技能缺失，无法执行');
  const childPrompts = children.flat().filter((bundle) => bundle?.prompt).map((bundle) => bundle.prompt);
  return [total, ...childPrompts, `## 当前运行阶段\n\n只执行 \`${stage}\` 阶段，严格遵守总契约中该阶段的输入、输出和门禁；不要提前执行其它阶段。`].join('\n\n---\n\n');
}

export function buildPublicationComplianceRepairPrompt({ factBase = {}, claimRegister = [], article = '', issues = [], publicationScan = {}, researchPoints = [], rejectedAngles = [], preserveVisuals = false } = {}) {
  const planningOnly = issues.length > 0 && issues.every((issue) => {
    const type = typeof issue === 'string' ? '' : String(issue?.type || '').trim().toLowerCase();
    return type === 'structure' && /规划|结构|提问的起点|编辑/.test(issueMessage(issue));
  });
  const preservationRule = planningOnly
    ? '- 本次仅修复编辑规划元话语。保留标题、开头、章节顺序、事实、来源、作者判断和结尾；只改对应句子。'
    : '';
  return `你是公众号文章事实修订编辑。按门禁问题修订完整文章，只处理确有事实错误、错误归因、标题误导或明确发布风险的内容。

作者观点和因果解释，只有关键事实前提被已核实事实直接反驳或明确证伪时才弱化或删除。不因语气鲜明而要求弱化；缺少直接因果证据、来源暂未核实、存在其他解释，都不等于反证。来源说法有可追溯出处时，明确归因后保留；核验状态记录在门禁结果中，不扩写成重复免责声明。删除重复的“作者判断”“不能证明因果”等自我说明。

只修改门禁指出的句段及必要衔接，保留其余事实、观点力度、文章结构和作者语气。事实错误按已核实的具体来源修正；新来源只能使用搜索工具实际返回且能直接支撑主张的 URL，不能按模型记忆补造事实、引语、来源或链接。只在门禁明确指出标题问题时修改标题。${preserveVisuals ? '保留现有全部 Markdown 图片、图片占位 HTML 注释、Mermaid/ECharts 产物和相关链接。' : ''}
${preservationRule}

门禁问题：
${JSON.stringify(issues)}

程序风险扫描：
${JSON.stringify(publicationScan)}

事实基座：
${JSON.stringify(factBase)}

发布主张登记：
${JSON.stringify(claimRegister)}

作者采用的研判拓展点：
${JSON.stringify(researchPoints)}

作者明确不采用的方向：
${JSON.stringify(rejectedAngles)}

待修订文章：
${String(article || '').trim()}

只输出修订后的完整 Markdown 文章。`;
}

async function textCall(gateway,input,system,user,maxOutputTokens=5000) {
  const systemContent = String(system || '').trim();
  const userContent = String(user || '').trim();
  if (!systemContent || !userContent) throw new Error('成稿请求消息为空，无法提交模型');
  return gateway.complete({...input,maxOutputTokens,messages:[{role:'system',content:systemContent,protected:true},{role:'user',content:userContent,protected:true}]});
}

export const ARTICLE_QUALITY_GATE_TOOL = decisionToolDefinition({
  name: 'decision.article_quality_gate',
  description: '返回文章质量门禁结果、需要修复的问题以及搜索核验记录。',
  parameters: {
    type: 'object',
    required: ['pass', 'issues', 'evidence_checks'],
    properties: {
      pass: { type: 'boolean' },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', minLength: 1, maxLength: 500 },
            type: { type: 'string', maxLength: 80 },
            repair: { type: 'string', maxLength: 500 },
            evidence: { type: 'string', maxLength: 500 },
          },
        },
      },
      evidence_checks: {
        type: 'array',
        items: {
          type: 'object', required: ['claim', 'status', 'sources'],
          properties: {
            claim: { type: 'string', minLength: 1, maxLength: 500 },
            status: { type: 'string', enum: ['verified', 'disputed', 'unverified'] },
            evidence: { type: 'string', maxLength: 1200 },
            jurisdiction: { type: 'string', maxLength: 120 },
            period: { type: 'string', maxLength: 120 },
            denominator: { type: 'string', maxLength: 240 },
            keyNumber: { type: 'boolean' },
            sources: { type: 'array', items: { type: 'object', properties: {
              url: { type: 'string', maxLength: 2000 }, title: { type: 'string', maxLength: 300 },
              level: { type: 'string', maxLength: 60 }, sourceGroupId: { type: 'string', maxLength: 120 },
            } } },
          },
        },
      },
    },
  },
});

export const ARTICLE_REVIEW_GATE_TOOL = decisionToolDefinition({
  name: 'decision.article_review_gate',
  description: '返回文章审稿门禁结果、需要修复的问题以及联网搜索核验的证据记录。',
  parameters: {
    type: 'object',
    required: ['pass', 'issues', 'evidence_checks'],
    properties: {
      pass: { type: 'boolean' },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', minLength: 1, maxLength: 500 },
            type: { type: 'string', maxLength: 80 },
            repair: { type: 'string', maxLength: 500 },
            evidence: { type: 'string', maxLength: 500 },
            quote: { type: 'string', maxLength: 1000 },
            basis: { type: 'string', maxLength: 1000 },
            return_to: { type: 'string', enum: ['materials', 'draft'] },
          },
        },
      },
      evidence_checks: {
        type: 'array',
        items: {
          type: 'object',
          required: ['claim', 'status', 'sources'],
          properties: {
            claim: { type: 'string', minLength: 1, maxLength: 500 },
            status: { type: 'string', enum: ['verified', 'disputed', 'unverified'] },
            evidence: { type: 'string', maxLength: 1200 },
            jurisdiction: { type: 'string', maxLength: 120 },
            period: { type: 'string', maxLength: 120 },
            denominator: { type: 'string', maxLength: 240 },
            keyNumber: { type: 'boolean' },
            sources: { type: 'array', items: { type: 'object', properties: {
              url: { type: 'string', maxLength: 2000 },
              title: { type: 'string', maxLength: 300 },
              level: { type: 'string', maxLength: 60 },
              sourceGroupId: { type: 'string', maxLength: 120 },
            } } },
          },
        },
      },
    },
  },
});

const ARTICLE_QUALITY_GATE_SCHEMA = ARTICLE_QUALITY_GATE_TOOL.function.parameters;

function appendPlanningMetaLeakage(gate = {}, article = '') {
  const leakage = inspectPlanningMetaLeakage(article);
  if (!leakage.issues.length) return gate;
  return {
    ...gate,
    pass: false,
    issues: [...(Array.isArray(gate.issues) ? gate.issues : []), ...leakage.issues],
  };
}

export async function aiQualityGate({gateway,store,provider,batchId,candidateId,article,factBase,sourceText='',researchPoints=[],rejectedAngles=[],publicationClaimRegister=[],publicationScan={},writingStance='analysis',citationPolicy='cluster',systemPrompt,stage,maxOutputTokens=3500}) {
  const purpose=`article-quality-gate-${stage}`;
  const messages=[
    {role:'system',protected:true,content:systemPrompt},
    {role:'user',protected:true,content:`作者采用的研判拓展点：${JSON.stringify(researchPoints)}\n\n作者明确不采用的方向：${JSON.stringify(rejectedAngles)}\n\n判定口径：事实基座和主张登记是核验起点，使用联网搜索核验标题与关键主张，并把真实找到的来源和结果写入 evidence_checks 或具体 issue。事实状态记录在核验结果中；有来源的报道准确归属即可。作者观点可以基于事实提出解释和因果判断，只有关键事实前提被已核实材料直接反驳或明确证伪时才建议弱化；未核实、缺少直接因果证据或存在其他解释本身不构成反证。不要要求正文增加“这是判断”“不代表官方说法”等自我说明。第一人称判断或阅读行为不等于亲测；只有声称本人测试、部署、使用并得到结果且没有已确认实践证据时，才按未经核实的亲测处理。\n\n${publicationCompliancePrompt({factBase,claimRegister:publicationClaimRegister,scan:publicationScan,writingStance,citationPolicy})}\n\n待检查文章：\n${article}`},
  ];
  const fallback=async()=>completeJsonWithRetry({ gateway, store, label:'文章流水线',
    request:{provider,purpose,batchId,candidateId,jsonMode:true,webSearch:true,maxOutputTokens,messages} });
  const toolMessages=[
    { ...messages[0], content:`${messages[0].content}\n\n必须主动使用联网搜索核验关键主张；搜索不可用或找不到直接依据时，在 evidence_checks 中记录 unverified。若提供 decision.article_quality_gate 工具，必须调用一次并返回 pass、issues、evidence_checks。` },
    messages[1],
  ];
  const decision=await callDecisionTool({
    gateway,
    provider,
    repository:store?.repositories?.extensionSettings,
    purpose,
    batchId,
    candidateId,
    definition:ARTICLE_QUALITY_GATE_TOOL,
    schema:ARTICLE_QUALITY_GATE_SCHEMA,
    webSearch:true,
    messages:toolMessages,
    fallback,
  });
  return appendPlanningMetaLeakage(decision.value, article);
}

export async function aiReviewGate({gateway,store,provider,batchId,candidateId,article,factBase,brief={},researchPoints=[],rejectedAngles=[],scope=null,systemPrompt=ARTICLE_PROMPTS.review,accountStrategy=null,maxOutputTokens=3500}) {
  const purpose='article-review-gate';
  const messages=[
    {role:'system',protected:true,content:systemPrompt},
    {role:'user',protected:true,content:JSON.stringify({brief:buildArticleBriefView({...brief,adoptedResearchPoints:brief.adoptedResearchPoints||brief.adopted_research_points||researchPoints,rejectedAngles:brief.rejectedAngles||brief.rejected_angles||rejectedAngles}),evidence:articleFactAuthorityView(factBase),article,...(accountStrategy?{account_strategy:accountStrategy}:{}),...(scope?{recheck:scope}:{})})},
  ];
  const fallback=async()=>completeJsonWithRetry({ gateway, store, label:'文章流水线',
    request:{provider,purpose,batchId,candidateId,thinking:false,jsonMode:true,webSearch:true,maxOutputTokens,messages} });
  const toolMessages=[
    {...messages[0],content:`${messages[0].content}\n\n必须主动使用联网搜索核验影响标题、核心判断和读者行动的事实。若搜索不可用或未找到直接来源，在 evidence_checks 中如实记录 unverified 与原因；不得按模型记忆补造来源。必须调用 decision.article_review_gate 一次，写入 pass、issues 和 evidence_checks；每个 evidence_check 的 sources 只能使用本次搜索实际返回的 URL。`},
    messages[1],
  ];
  const decision=await callDecisionTool({
    gateway,provider,repository:store?.repositories?.extensionSettings,purpose,batchId,candidateId,
    definition:ARTICLE_REVIEW_GATE_TOOL,schema:ARTICLE_REVIEW_GATE_TOOL.function.parameters,
    webSearch:true,
    messages:toolMessages,fallback,
  });
  if (typeof decision.value?.pass !== 'boolean' || !Array.isArray(decision.value?.issues)) throw new Error('审稿阶段未返回有效的 pass/issues 结果');
  if (decision.value.pass === false && !decision.value.issues.length) throw new Error('审稿未通过，但没有定位具体问题');
  if (Array.isArray(decision.value.evidence_checks)) return appendPlanningMetaLeakage(decision.value, article);
  // Older/fallback model responses may return a valid review without the optional audit payload.
  // Preserve the review, carry forward the initial evidence ledger, and hold publication later
  // instead of aborting the whole article pipeline at Step 3.
  const evidenceChecks = (Array.isArray(factBase?.claims) ? factBase.claims : [])
    .filter((claim) => claim && claim.status !== 'opinion')
    .map((claim) => ({
      claim: String(claim.claim || claim.text || '').trim(),
      status: ['verified', 'disputed', 'unverified'].includes(claim.status) ? claim.status : 'unverified',
      evidence: String(claim.evidence || '审稿模型未返回联网核验记录；此项沿用初始事实台账状态，尚不能视为本轮搜索确认。'),
      jurisdiction: String(claim.jurisdiction || ''), period: String(claim.period || ''),
      denominator: String(claim.denominator || ''), keyNumber: Boolean(claim.keyNumber),
      sources: Array.isArray(claim.sources) ? claim.sources : (claim.sourceUrl ? [{
        url: claim.sourceUrl, title: claim.sourceTitle || '', level: claim.sourceLevel || claim.sourceType || 'unknown',
        sourceGroupId: claim.sourceGroupId || claim.source_group_id || '',
      }] : []),
      auditSource: 'initial_fact_base_fallback',
    }))
    .filter((claim) => claim.claim);
  return appendPlanningMetaLeakage({ ...decision.value, evidence_checks: evidenceChecks,
    evidence_checks_status: 'model_omitted' }, article);
}

export function buildArticleFactBaseRequest({ provider, batchId, candidateId, brief }) {
  return { provider, purpose: 'article-fact-base', batchId, candidateId, jsonMode: true, messages: [
    { role: 'system', protected: true, content: ARTICLE_PROMPTS.facts },
    { role: 'user', protected: true, content: JSON.stringify({ topic: brief.topic, researchBasis: brief.researchBasis,
      adoptedResearchPoints: brief.adoptedResearchPoints, rejectedAngles: brief.rejectedAngles,
      confirmedFacts: brief.confirmedFacts, authorOpinions: brief.authorOpinions, forbiddenClaims: brief.forbiddenClaims,
      materialBrief: brief.materialBrief, sourceUrl: brief.sourceUrl, sourceText: brief.sourceText || '' }) },
  ] };
}

export function prepareArticlePipelineContext({ store, batchId, candidateId, workspaceRoot }) {
  const candidate=store.getCandidate(candidateId); if(!candidate||candidate.batch_id!==batchId)throw new Error('候选不存在或不属于当前批次');
  const classification = { editorial_category: candidate.editorial_category || '', material_type: candidate.material_type || '',
    article_route_approved: Boolean(candidate.article_route_approved), article_eligible: Boolean(candidate.article_eligible),
    article_eligibility_reason: candidate.article_eligibility_reason || '' };
  const routeSnapshot = String(candidate.content_route || '').trim();
  const routeGate = (candidate.article_eligible === false || Number(candidate.article_eligible) === 0 || (routeSnapshot && routeSnapshot !== 'article'))
    ? { eligible: false, reason: candidate.article_eligibility_reason || '候选尚未取得文章路线资格' }
    : evaluateArticleFactEligibility({ classification });
  if (!routeGate.eligible) throw new Error(`文章路线门禁未通过：${routeGate.reason}`);
  const editorial=candidate.editorial;
  if(editorial.brief_status!=='LOCKED')throw new Error('必须先完成编辑会并锁定 article-brief.md');
  const researchContext=readDiscussionResearchContext({workspaceRoot,batchId,candidate});
  const editorialReadiness=evaluateEditorialReadiness({candidate:{...candidate,research_context:researchContext},editorial});
  if(!editorialReadiness.ready)throw new Error(`编辑底稿未就绪,仍缺：${editorialReadiness.missing.join('、')}`);
  // F 分数只决定自动入池；能完成编辑会并锁定简报，表示作者已人工确认该选题，
  // 手动确认的低分选题也应允许进入成稿链。
  const batch=store.getBatch(batchId); const workdir=candidateArticleDir(workspaceRoot,batch,candidate);
  const sourceInput=readArticleSourceInput({candidate,workspaceRoot,store});
  const sourceUrls=sourceInput.sourceUrls.join(String.fromCharCode(10));
  const readerStake=String(candidate.reader_stake||'').trim();
  const requestedDistributionLane=normalizeDistributionLane(candidate.distribution_lane);
  const distributionLane=requestedDistributionLane==='通知池'&&!readerStake?'实验池':requestedDistributionLane;
  const materialBrief=normalizeMaterialBrief(editorial.material_brief);
  const articleType=materialBrief.article_type || selectArticleType(candidate).articleType;
  const stanceDecision=deriveWritingStance({ articleType, materialBrief, editorial });
  const writingStance=stanceDecision.stance;
  const citationPolicy=citationPolicyForStance(writingStance);
  const visualDecision=visualPolicyForStance({ stance:writingStance, articleType });
  materialBrief.article_type=articleType;
  materialBrief.writing_stance=writingStance;
  const brief={candidateId:candidate.candidate_id,topic:candidate.hotspot_title,sourceUrl:sourceUrls,category:candidate.category,score:candidate.f_score,
    angle:candidate.angle,thesis:candidate.thesis||materialBrief.thesis,researchBasis:editorial.research_basis,adoptedResearchPoints:normalizeResearchPoints(editorial.adopted_research_points),confirmedFacts:editorial.confirmed_facts,authorOpinions:editorial.author_opinions,
    confirmedExperiences:editorial.confirmed_experiences,rejectedAngles:normalizeRejectedAngles(editorial.rejected_angles),forbiddenClaims:editorial.forbidden_claims,
    experienceRequired:Boolean(editorial.experience_required),distributionLane,readerStake,composite:Boolean(candidate.composite),materialBrief,
    targetReader:materialBrief.target_reader,readerJob:materialBrief.reader_job,
    articleType,writingStance,stanceSource:stanceDecision.source,citationPolicy,visualPolicy:visualDecision.policy,
    action:materialBrief.action,affectedGroup:materialBrief.affected_group,readerConsequence:materialBrief.reader_consequence,
    conflict:materialBrief.conflict,baselineChange:materialBrief.baseline_change,counterEvidence:materialBrief.counter_evidence,
    freshnessBasis:materialBrief.freshness_basis,
    evidenceBoundary:materialBrief.evidence_boundary,readerAction:materialBrief.reader_action,materialReadiness:materialBrief.material_readiness};
  // 原文用于准备事实记录，正文写作只消费可追溯的记录。
  if (sourceInput.issue) throw Object.assign(new Error(sourceInput.issue), { fatalSourceCache: true });
  brief.sourceText=sourceInput.sourceText;
  return { candidate, classification, editorial, batch, workdir, articleType, stanceDecision, writingStance,
    citationPolicy, visualDecision, brief };
}

export async function runArticlePipeline({gateway,store,batchId,candidateId,provider,workspaceRoot,snapshotId=null,skillSelection=null,stageSelections=null,articleLength=null,rootRunId=null,workflowRunId=null,onProgress=()=>{},attempts={}}) {
  const { candidate, classification, editorial, batch, workdir, articleType, stanceDecision, writingStance,
    citationPolicy, visualDecision, brief } = prepareArticlePipelineContext({ store, batchId, candidateId, workspaceRoot });
  fs.mkdirSync(workdir,{recursive:true});
  let providerConfig=gateway.config.providers[provider||gateway.config.defaultProvider];
  const historicalSnapshot=snapshotId?store.getGenerationSnapshot?.(snapshotId):null;
  const orchestratorSkill = loadSkillBundle({ workspaceRoot, skillName:'wechat-mp-topic-to-article' });
  const historicalStages=historicalSnapshot?.snapshot?.selection?.stages||{};
  const frozen=historicalSnapshot?.snapshot?.selection;
  const writer=historicalSnapshot?frozen:skillSelection||await resolveEntryWriterSkill({
    workspaceRoot,entryPoint:'hotspot-article',
  });
  const writerId=writer?.selectionSource==='article-type'?'':writer?.selectedSkill;
  stageSelections=historicalSnapshot?historicalStages:(stageSelections||await resolveArticleStageSkills({workspaceRoot}));
  const selectedStageIds={
    title:stageSelections?.title?.selectedSkill||'title-generator',
    reviewer:stageSelections?.reviewer?.selectedSkill||'article-reviewer',
  };
  const stageSkills={
    'title-generator':loadSkillBundle({workspaceRoot,skillName:selectedStageIds.title}),
    'article-reviewer':loadSkillBundle({workspaceRoot,skillName:selectedStageIds.reviewer}),
    'article-visual-planner':loadSkillBundle({workspaceRoot,skillName:'article-visual-planner'}),
  };
  if(writerId)stageSkills.writer=loadSkillBundle({workspaceRoot,skillName:writerId});
  for(const slot of ['humanizer','seo']){
    const skillName=stageSelections[slot]?.selectedSkill;
    if(skillName)stageSkills[slot]=loadSkillBundle({workspaceRoot,skillName});
  }
  const stageContract=ARTICLE_STAGE_CONTRACT.flatMap(stage=>[
    stage,
    ...(stage.id==='drafting'&&stageSkills.humanizer?[{id:'humanize',skill:stageSkills.humanizer.skillName}]:[]),
    ...(stage.id==='review'&&stageSkills.seo?[{id:'seo',skill:stageSkills.seo.skillName}]:[]),
  ]);
  const writingSkillRoot=`${path.resolve(workspaceRoot,'writing-skills')}${path.sep}`.toLowerCase();
  const selectedTitleSkill=stageSkills['title-generator'];
  const hasUserTitleSkill=selectedStageIds.title!=='title-generator'||selectedTitleSkill.files.some((file)=>path.resolve(file).toLowerCase().startsWith(writingSkillRoot));
  const accountContext = getAccountContext({ workspaceRoot });
  const playbook = resolveEditorialPlaybook(accountContext);
  const playbookSnapshot = createEditorialPlaybookSnapshot(accountContext);
  const readerContext = articleReaderContext(accountContext);
  const accountStrategyDrafting = formatPlaybookForStage(accountContext, { stage: 'drafting', articleType });
  const accountStrategyReview = formatPlaybookForStage(accountContext, { stage: 'review', articleType });
  const runtime=await prepareSkillRun({gateway,store,batchId,candidateId,purpose:'article',bundles:[orchestratorSkill,...Object.values(stageSkills)],provider,snapshotId,
    selection:{...writer,entryPoint:'hotspot-article',articleType,stages:stageSelections||historicalStages}});
  gateway=bindGenerationSnapshot(gateway,runtime.snapshotId);
  gateway=bindPipelineHarnessGateway(gateway,{store,batchId,candidateId,provider,
    generationSnapshotId:runtime.snapshotId,rootRunId:rootRunId||`batch:${batchId}`,workflowRunId:workflowRunId||`article:${batchId}:${candidateId??'batch'}`,entryPoint:'article-pipeline'});
  provider=runtime.provider;providerConfig=runtime.providerConfig;
  // 文章类型继续驱动蓝图。主写技能不能覆盖字数、修订次数或发布门禁。
  const resolvedArticleLength=resolveArticleLength({articleLength},'article');
  const articleLengthRange=resolvedArticleLength;
  const repairAttempts=Math.max(0, Math.min(2, configuredRepairAttempts(orchestratorSkill.config,1)));
  const stageExecutions=[];
  const activeArtifacts = [];
  const stageManifestPath = path.join(workdir, '00-stage-executions.json');
  const flushStages = () => writeFile(stageManifestPath, JSON.stringify({
    pipelineVersion: ARTICLE_PROMPT_VERSION, generatedAt: new Date().toISOString(), stages: stageExecutions, activeArtifacts,
  }, null, 2));
  flushStages();
  artifact(store, batchId, '阶段执行清单', '00-stage-executions.json', stageManifestPath, { candidateId, rootRunId, workflowRunId, stageId: 'article-pipeline' });
  const recordStage=(stage,bundle,inputArtifacts,outputArtifact,gate='passed')=>{
    const expected=stageContract[stageExecutions.length];
    const actualSkill=bundle.skillName||bundle.writerSkill||'';
    const actualArticleType=bundle.articleType||'';
    const expectedSkill=expected?.articleType?articleType
      : expected?.skill==='article-reviewer'?selectedStageIds.reviewer
        : expected?.skill==='title-generator'?selectedStageIds.title:expected?.skill;
    const actualIdentity=expected?.articleType?actualArticleType:actualSkill;
    if(!expected||expected.id!==stage||expectedSkill!==actualIdentity)throw new Error(`成稿契约阶段不一致：期望 ${expected?.id||'结束'}/${expectedSkill||'-'}，实际 ${stage}/${actualIdentity||'-'}`);
    const activeSkill=stage==='drafting'?stageSkills.writer:expected.articleType?null:bundle;
    stageExecutions.push({
      stage,inputArtifacts,outputArtifact,gate,promptVersion:ARTICLE_PROMPT_VERSION,
      promptSource:activeSkill?.manifest?.source?.type==='installed'?'installed-skill':'prompts/manifest.json',
      ...(expected.articleType?{articleType:actualArticleType,promptHash:bundle.promptHash}:{}),
      ...(activeSkill?{skill:activeSkill.skillName,skillHash:activeSkill.hash,skillFiles:activeSkill.files,
        skillVersion:activeSkill.manifest?.version,fallback:activeSkill.fallback}:{}),
    });
    activeArtifacts.push(...(Array.isArray(outputArtifact) ? outputArtifact : [outputArtifact]));
    flushStages();
  };
  onProgress('Step 0/1 校验锁定简报');
  const briefPath=path.join(workdir,'00-article-brief.md'); const sourceBrief=path.join(batchTopicsDir(workspaceRoot,batch),candidate.candidate_id,'article-brief.md');
  const sourceBriefText=fs.existsSync(sourceBrief)?fs.readFileSync(sourceBrief,'utf8'):`---\nbrief_status: LOCKED\ncandidate_id: ${candidate.candidate_id}\ndistribution_lane: ${brief.distributionLane}\nreader_stake: ${brief.readerStake}\nexperience_required: ${brief.experienceRequired}\ndecision_source: explicit-user\nfinal_readiness: WRITE_NOW\n---\n\n# ${brief.topic}\n\n## 采用的研判主线\n${brief.researchBasis}\n\n## 锁定命题\n${brief.thesis}\n`;
  const briefWithStance=/^writing_stance\s*:/m.test(sourceBriefText)
    ? sourceBriefText
    : `${sourceBriefText.trimEnd()}\n\n## 写作立场\n\n- article_type: ${articleType}\n- writing_stance: ${writingStance}\n- citation_policy: ${citationPolicy}\n- visual_policy: ${visualDecision.policy}\n`;
  writeFile(briefPath,briefWithStance);
  const researchSelectionPath=path.join(workdir,'editorial-research-selection.json');
  writeFile(researchSelectionPath,JSON.stringify({candidate_id:candidate.candidate_id,selected:brief.adoptedResearchPoints,rejected:normalizeRejectedAngles(brief.rejectedAngles),generated_at:new Date().toISOString()},null,2));
  const skillManifestPath=path.join(workdir,'00-skill-manifest.json');
  writeFile(skillManifestPath,JSON.stringify({pipelineVersion:ARTICLE_PROMPT_VERSION,promptMode:hasUserTitleSkill?'selected-title-skill':'title-prompt-fallback',skillsUsedFor:'workflow-stage-prompts-and-tools',orchestrator:{skill:'wechat-mp-topic-to-article',hash:orchestratorSkill.hash,files:orchestratorSkill.files,fallback:orchestratorSkill.fallback},articleType,articleTypeSelectionSource:'locked-brief',writingStance,stanceSource:stanceDecision.source,citationPolicy,visualPolicy:visualDecision.policy,editorialPlaybook:{version:playbook.version,contentHash:playbookSnapshot.contentHash,snapshotFile:'00-editorial-playbook.json'},stageSkillSelections:stageSelections||historicalStages,stageSkills:Object.fromEntries(Object.entries(stageSkills).map(([name,bundle])=>[name,{skill:bundle.skillName,hash:bundle.hash,files:bundle.files,fallback:bundle.fallback}])),loadedAt:new Date().toISOString()},null,2));
  onProgress('Step 1.5 基于来源建立结构化事实基座');
  // 事实基座包含逐条主张、证据和来源映射，内容量会随素材增长。
  // 不要在这里传固定 maxOutputTokens：gateway 的 article-fact-base
  // profile 需要在 finish=length 时从 5000 自动扩容到供应商上限，否则
  // parseModelJson 只能看到半截 JSON，后续成稿不会开始。
  // Always regenerate from the locked brief and current source inputs. An older
  // editor-room preflight artifact is only a readiness snapshot, never a fact-base cache.
  const rawFactBase=parseJsonResult(await gateway.complete(buildArticleFactBaseRequest({ provider, batchId, candidateId, brief })),store);
  const factBase=enrichFactBaseClaims(rawFactBase,{citationPolicy});
  brief.factBase=factBase;
  const publicationClaimRegister=buildPublicationClaimRegister(factBase,{citationPolicy});
  brief.publicationClaimRegister=publicationClaimRegister;
  const readerContextWarnings = [
    !brief.targetReader && '本篇目标读者缺失',
    !brief.readerJob && '本篇读者任务缺失',
  ].filter(Boolean);
  if (readerContextWarnings.length) onProgress(`读者画像提醒：${readerContextWarnings.join('；')}；继续使用账号级读者背景成稿`);
  brief.readerContextWarnings=readerContextWarnings;
  const writingBrief=authorizedWritingBrief(brief);
  const writingBriefPath=path.join(workdir,'00-writing-brief.json');
  writeFile(writingBriefPath,JSON.stringify(buildArticleBriefView(writingBrief),null,2));
  const factBasePath=path.join(workdir,'02-fact-base.json');
  const publicationClaimRegisterPath=path.join(workdir,'02-publication-claim-register.json');
  const factPublicationIssues=publicationFactBaseIssues(factBase);
  writeFile(factBasePath,JSON.stringify(factBase,null,2));
  writeFile(publicationClaimRegisterPath,JSON.stringify({generatedAt:new Date().toISOString(),preflightDiagnostics:factPublicationIssues,claims:publicationClaimRegister},null,2));
  recordStage('fact-base',orchestratorSkill,['00-article-brief.md','source-cache'],['02-fact-base.json','02-publication-claim-register.json'],'passed');
  // Fact-base records existing material and known gaps. Search-enabled drafting/review performs the active verification.
  const factGate = evaluateArticleFactEligibility({ classification });
  writeFile(path.join(workdir,'02-fact-gate.json'), JSON.stringify(factGate, null, 2));
  if (!factGate.eligible) throw new Error(`文章事实门禁未通过：${factGate.reason}`);
  const promptManifestPath = path.join(workdir, '00-prompt-manifest.json');
  const promptManifest=articlePromptManifest(articleType);
  const draftingSystem=stageSkills.writer
    ? [ARTICLE_PROMPTS.drafting,stageSkills.writer.prompt,'写作方法采用所选技能。必须遵守锁定简报、事实和引用限制、账号策略、文章蓝图及目标字数。仅返回完整 Markdown 正文。'].join('\n\n')
    : draftSystemPrompt(articleType);
  if(stageSkills.writer){
    promptManifest.prompts.drafting={...promptManifest.prompts.drafting,components:[],prompt:draftingSystem,
      hash:crypto.createHash('sha256').update(draftingSystem).digest('hex'),skill:writerId};
  }
  writeFile(promptManifestPath,JSON.stringify(promptManifest,null,2));
  const articleTypeStage={articleType,promptHash:promptManifest.prompts.drafting.hash};
  const paths = Object.fromEntries(['04-draft.md', '06-reviewed.md', '06-review-quality-gate.json', '02-search-fact-checks.json', '07-length-adjusted.md',
    '07-length-adjustment.json', '05-full-edited.md', '05-humanized.md',
    '03-titles.md', '03-title-lock.json', '03-title-lint.json', '03-title-risk.json', '08-quality-gate.json', '10-publication-compliance.json', '09-FINAL.md',
    '00-article-blueprint.json', '09-growth-review.json', '00-editorial-playbook.json']
    .map((name) => [name, path.join(workdir, name)]));
  const blueprint = buildArticleBlueprint({ brief: writingBrief, playbook, articleType });
  writeFile(paths['00-article-blueprint.json'], JSON.stringify(blueprint, null, 2));
  writeFile(paths['00-editorial-playbook.json'], JSON.stringify({ ...playbookSnapshot, capturedAt: new Date().toISOString() }, null, 2));
  const modelInput = { provider, batchId, candidateId };
  const maxTextTokens = Math.min(6500, providerConfig.maxOutputTokens || 6500);
  const requireDraftContent = (result) => {
    const article = cleanMarkdown(result.content);
    const issue = articleStageOutputIssue(article);
    if (issue) throw new Error(issue);
    return article;
  };
  const reviewHistory = [];
  let searchAugmentedFactBase = factBase;
  const mergeSearchEvidence = (base, checks = []) => {
    const claims = new Map((Array.isArray(base?.claims) ? base.claims : []).map((claim, index) => [
      String(claim?.claim || '').toLowerCase().replace(/\s+/g, ''), claim,
    ]));
    for (const check of checks) {
      const claimText = String(check?.claim || '').trim();
      const key = claimText.toLowerCase().replace(/\s+/g, '');
      if (!key) continue;
      claims.set(key, { ...check, id: `search-${claims.size + 1}`, claim: claimText,
        sourceUrl: check.sources?.[0]?.url || '', sourceType: check.sources?.[0]?.level || 'search_result' });
    }
    return { ...(base || {}), claims: [...claims.values()] };
  };
  const reviewArticle = async (article, scope = null) => {
    const decision = await aiReviewGate({ gateway, store, ...modelInput, article, factBase: searchAugmentedFactBase, brief: writingBrief,
      scope, accountStrategy: accountStrategyReview, maxOutputTokens: Math.min(3500, providerConfig.maxOutputTokens || 3500) });
    reviewHistory.push({ scope: scope || 'full', decision });
    searchAugmentedFactBase = mergeSearchEvidence(searchAugmentedFactBase,
      (decision.evidence_checks || []).filter((claim) => claim.auditSource !== 'initial_fact_base_fallback'));
    writeFile(paths['06-review-quality-gate.json'], JSON.stringify({ ...decision, history: reviewHistory }, null, 2));
    return decision;
  };
  // Repairs are bounded, and an unresolved material gap returns to the editor.
  const reviewAndRepair = async (article, scope = null) => {
    let current = article;
    let decision = await reviewArticle(current, scope);
    for (let attempt = 0; attempt < repairAttempts && articleGateNeedsEditorialReview(decision); attempt++) {
      attempts.bodyRepairs = Number(attempts.bodyRepairs || 0) + 1;
      if (decision.issues?.some((issue) => issue.return_to === 'materials')) break;
      const previous = current;
      const issues = decision.issues || [];
      onProgress('按审稿定位修订问题句段');
      const offBrief = issues.some((issue) => issue.type === 'brief');
      current = requireDraftContent(await textCall(gateway, { ...modelInput, webSearch: true, purpose: offBrief ? 'article-drafting-pipeline' : 'article-review-repair' },
        offBrief ? draftingSystem : ARTICLE_PROMPTS.repair,
        offBrief
          ? JSON.stringify({ task: JSON.parse(buildDraftUserPrompt(brief.topic, writingBrief, { readerContext, length: articleLengthRange, accountStrategy: accountStrategyDrafting, blueprint })), previous_article: current, issues })
          : buildReviewRepairPrompt({ factBase, article: current, review: decision }), maxTextTokens));
      if (current === previous) break;
      decision = await reviewArticle(current, { original_issues: issues, changed_passages: articleChangedPassages(previous, current) });
    }
    return { article: current, decision };
  };
  const combineReviewDecisions = (...decisions) => {
    const issues = [];
    const seen = new Set();
    for (const decision of decisions) {
      for (const issue of Array.isArray(decision?.issues) ? decision.issues : []) {
        const key = [issue.type || '', issue.message || '', issue.quote || '', issue.return_to || ''].join('\u0000');
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push(issue);
      }
    }
    return {
      ...(decisions.at(-1) || {}),
      pass: decisions.every((decision) => !articleGateNeedsEditorialReview(decision)),
      issues,
    };
  };

  onProgress('Step 2 基于简报成稿并联网核验关键事实');
  const draft = requireDraftContent(await textCall(gateway, { ...modelInput, webSearch: true, purpose: 'article-drafting-pipeline' },
    draftingSystem, buildDraftUserPrompt(brief.topic, writingBrief, { readerContext, length: articleLengthRange, accountStrategy: accountStrategyDrafting, blueprint }), maxTextTokens));
  writeFile(paths['04-draft.md'], draft);
  recordStage('drafting', articleTypeStage, ['00-article-brief.md', '02-fact-base.json'], '04-draft.md');
  store.saveDocument({ batchId, candidateId, kind: 'draft', title: extractArticleTitle(draft), content: draft, filePath: paths['04-draft.md'], status: 'draft' });

  onProgress('Step 3 正文加工与事实审稿');
  const rewrite=async(bundle,purpose,article)=>{
    onProgress('正在执行 '+bundle.skillName);
    return requireDraftContent(await textCall(gateway,{...modelInput,purpose},
      bundle.prompt+'\n\n只返回完整 Markdown 正文。保持锁定命题、账号策略、蓝图、立场、事实、数字、来源链接和引用边界。禁止补造经历和证据。',
      JSON.stringify({article,brief:buildArticleBriefView(writingBrief),evidence:articleFactAuthorityView(searchAugmentedFactBase),
        account_strategy:accountStrategyReview,blueprint,length:articleLengthRange}),maxTextTokens));
  };
  let reviewInput=draft;
  if(stageSkills.humanizer){
    reviewInput=await rewrite(stageSkills.humanizer,'article-humanize',draft);
    writeFile(paths['05-humanized.md'],reviewInput);
    recordStage('humanize',stageSkills.humanizer,['04-draft.md'],'05-humanized.md');
  }
  if(selectedStageIds.reviewer!=='article-reviewer'){
    reviewInput=await rewrite(stageSkills['article-reviewer'],'article-review-rewrite',reviewInput);
    paths['05-review-rewrite.md']=path.join(workdir,'05-review-rewrite.md');
    writeFile(paths['05-review-rewrite.md'],reviewInput);
  }
  const reviewed = await reviewAndRepair(reviewInput);
  let reviewDecision = reviewed.decision;
  let final = reviewed.article;
  writeFile(paths['06-reviewed.md'], final);
  recordStage('review', stageSkills['article-reviewer'], [stageSkills.humanizer?'05-humanized.md':'04-draft.md', '00-article-brief.md', '02-fact-base.json'],
    ['06-reviewed.md', '06-review-quality-gate.json'], articleGateNeedsEditorialReview(reviewDecision) ? 'needs_review' : 'passed');

  if(stageSkills.seo){
    const optimized=await rewrite(stageSkills.seo,'article-seo',final);
    if(optimized!==final){
      const rechecked=await reviewAndRepair(optimized);
      reviewDecision=combineReviewDecisions(reviewDecision,rechecked.decision);
      final=rechecked.article;
    }
    paths['06-seo-optimized.md']=path.join(workdir,'06-seo-optimized.md');
    writeFile(paths['06-seo-optimized.md'],final);
    recordStage('seo',stageSkills.seo,['06-reviewed.md'],'06-seo-optimized.md',articleGateNeedsEditorialReview(reviewDecision)?'needs_review':'passed');
  }
  onProgress('Step 4 按目标字数扩缩写');
  const reviewedLength = articleLengthStatus(final, articleLengthRange);
  let lengthStageStatus = 'skipped_in_range';
  let lengthAdjustmentChanged = false;
  const lengthAdjustmentAttempts = [];
  if (!reviewedLength.valid) {
    let currentLength = reviewedLength;
    for (let attempt = 1; attempt <= 2 && !currentLength.valid; attempt++) {
      attempts.lengthAdjustments = Number(attempts.lengthAdjustments || 0) + 1;
      const beforeCount = currentLength.count;
      const plan = planArticleLengthAdjustment(currentLength.count, articleLengthRange);
      const previous = final;
      const adjusted = requireDraftContent(await textCall(gateway, { ...modelInput, purpose: 'article-final-repair-length' },
        ARTICLE_PROMPTS.lengthAdjust,
        JSON.stringify({
          reader_context: readerContext,
          brief: writingBrief,
          fact_authority: articleFactAuthorityView(factBase),
          current_visible_chars: currentLength.count,
          target_visible_chars: plan.targetVisibleChars,
          allowed_range: articleLengthRange,
          adjustment: plan.adjustment,
          strategy: plan.strategy,
          change_required: plan.changeRequired,
          structural_threshold: plan.threshold,
          article: final,
        }), maxTextTokens));
      const lengthChanges = articleChangedPassages(previous, adjusted);
      const changed = lengthChanges.before.length > 0 || lengthChanges.after.length > 0;
      lengthAdjustmentChanged ||= changed;
      final = adjusted;
      currentLength = articleLengthStatus(final, articleLengthRange);
      lengthAdjustmentAttempts.push({
        attempt,
        before: beforeCount,
        target: plan.targetVisibleChars,
        after: currentLength.count,
        changeRequired: plan.changeRequired,
        strategy: plan.strategy,
        adjustment: plan.adjustment,
        valid: currentLength.valid,
        changed,
      });
      if (changed) {
        onProgress('核对字数调整对事实与论证的影响');
        const lengthDecision = await reviewArticle(adjusted, {
          changed_passages: lengthChanges,
          instruction: '仅检查字数调整新增、删除或合并的句段及受影响论证；只报告本次调整新增或加重的问题。',
        });
        reviewDecision = combineReviewDecisions(reviewDecision, lengthDecision);
        writeFile(paths['06-review-quality-gate.json'], JSON.stringify({ ...reviewDecision, history: reviewHistory }, null, 2));
      }
      if (!changed || currentLength.valid) break;
    }
    lengthStageStatus = currentLength.valid ? 'passed' : 'completed_out_of_range';
  }
  const finalAdjustedLength = articleLengthStatus(final, articleLengthRange);
  writeFile(paths['07-length-adjusted.md'], final);
  writeFile(paths['07-length-adjustment.json'], JSON.stringify({
    status: lengthStageStatus,
    range: articleLengthRange,
    before: reviewedLength,
    after: finalAdjustedLength,
    attempted: lengthStageStatus !== 'skipped_in_range',
    changed: lengthAdjustmentChanged,
    policy: { structuralThreshold: ARTICLE_LENGTH_ADJUSTMENT_THRESHOLD, targetMargin: Math.min(50, Math.max(10, Math.round((articleLengthRange.max - articleLengthRange.min) * 0.05))) },
    attempts: lengthAdjustmentAttempts,
  }, null, 2));
  recordStage('length-adjustment', articleTypeStage, [stageSkills.seo?'06-seo-optimized.md':'06-reviewed.md'], ['07-length-adjusted.md', '07-length-adjustment.json'], lengthStageStatus);

  onProgress('整理正文和兼容产物');
  // Preserve legacy filenames without overwriting actual humanizer output.
  writeFile(paths['05-full-edited.md'], final);
  if(!stageSkills.humanizer)writeFile(paths['05-humanized.md'], final);

  onProgress('Step 5 根据完成的正文生成发布标题');
  const recentTitleWindow = selectRecentTitleWindow(typeof store.listAllDocuments === 'function' ? store.listAllDocuments() : [], {
    batchId, candidateId: candidate.candidate_id, limit: playbook.titleStrategy.recentWindow,
  });
  const titleStrategyInstruction = buildTitleStrategyInstruction(accountContext);
  const titleSystemPrompt=hasUserTitleSkill
    ? `${selectedTitleSkill.prompt}\n\n---\n\n${titleStrategyInstruction}\n\n标题阶段输出约束：如提供 decision.title_plan 工具，必须调用一次并按工具参数契约返回候选与唯一推荐；回退到文本生成时只输出符合该契约的严格 JSON。`
    : `${ARTICLE_PROMPTS.title}\n\n---\n\n${titleStrategyInstruction}`;
  const titlePayload = { topic: brief.topic, reader_context: readerContext, article: final,
    facts: articleFactAuthorityView(factBase),
    packaging: { distributionLane: brief.distributionLane, readerStake: brief.readerStake },
    title_strategy: formatPlaybookForStage(accountContext, { stage: 'title', articleType }),
    recent_titles: recentTitleWindow,
    target_reader: brief.targetReader || '', reader_job: brief.readerJob || '',
    keywords: parseMaterialBrief(editorial.material_brief).core_keywords || [], title_length: stageSkills['title-generator'].config?.gates?.length || null };
  const generatedTitlePlan = await generateTitlePlan({ gateway, store, ...modelInput, systemPrompt: titleSystemPrompt,
    purpose: 'article-title-generation-final', fallbackTitle: extractArticleTitle(final) || brief.topic, payload: titlePayload });
  let titlePlan = applyTitleStrategyLint(generatedTitlePlan, { account: accountContext, recentTitles: recentTitleWindow, coreKeywords: generatedTitlePlan.coreKeywords || [] });
  let titleRetry = null;
  if (!titlePlan.titleLint.pass && repairAttempts > 0) {
    attempts.titleRetries = Number(attempts.titleRetries || 0) + 1;
    onProgress('标题候选未通过账号硬约束，进行一轮有限重选');
    const blockerText = titlePlan.titleLint.selectedBlockers.map((item) => item.message).join('；');
    const retryPlan = await generateTitlePlan({ gateway, store, ...modelInput,
      systemPrompt: `${titleSystemPrompt}\n\n上一轮所有候选均未通过账号标题硬约束：${blockerText}。请重新生成 6–10 个合规候选，避免超长、禁用表达和与近期标题高度相似，并推荐一个。`,
      purpose: 'article-title-generation-final', fallbackTitle: extractArticleTitle(final) || brief.topic,
      payload: { ...titlePayload, previous_title_lint: titlePlan.titleLint, retry_instruction: '修正上一轮标题硬约束问题并重新生成候选' } });
    const mergedCandidates = [];
    const seenTitles = new Set();
    for (const candidate of [...(generatedTitlePlan.titleCandidates || []), ...(retryPlan.titleCandidates || [])]) {
      const titleText = String(candidate?.title || '').trim();
      if (!titleText || seenTitles.has(titleText)) continue;
      seenTitles.add(titleText);
      mergedCandidates.push(candidate);
    }
    const retried = applyTitleStrategyLint({ ...retryPlan, titleCandidates: mergedCandidates,
      coreKeywords: retryPlan.coreKeywords?.length ? retryPlan.coreKeywords : generatedTitlePlan.coreKeywords || [] },
      { account: accountContext, recentTitles: recentTitleWindow, coreKeywords: retryPlan.coreKeywords?.length ? retryPlan.coreKeywords : generatedTitlePlan.coreKeywords || [] });
    titleRetry = { attempted: true, initialSelectedTitle: titlePlan.selectedTitle, initialBlockers: titlePlan.titleLint.selectedBlockers, retryPassed: retried.titleLint.pass };
    titlePlan = retried;
  }
  if (titleRetry) titlePlan = { ...titlePlan, titleLint: { ...titlePlan.titleLint, retry: titleRetry } };
  final = replaceArticleTitle(final, titlePlan.selectedTitle);
  writeFile(paths['03-titles.md'], '# 发布标题\n\n' + titlePlan.titleCandidates.map((item) => '- ' + item.title + '：' + item.reason).join('\n') + '\n\n推荐：' + titlePlan.selectedTitle);
  writeFile(paths['03-title-lint.json'], JSON.stringify(titlePlan.titleLint, null, 2));
  writeFile(paths['03-title-lock.json'], JSON.stringify({ ...titlePlan, stage: 'after-review' }, null, 2));
  recordStage('title-lock', stageSkills['title-generator'], ['07-length-adjusted.md'], ['03-titles.md', '03-title-lock.json', '03-title-lint.json']);

  onProgress('发布前联网复核最终标题与关键事实');
  const finalAudit = await reviewAndRepair(final);
  final = finalAudit.article;
  reviewDecision = finalAudit.decision;
  writeFile(paths['06-review-quality-gate.json'], JSON.stringify({ ...reviewDecision, history: reviewHistory }, null, 2));
  const evidenceByClaim = new Map();
  for (const item of reviewHistory) for (const check of Array.isArray(item.decision?.evidence_checks) ? item.decision.evidence_checks : []) {
    if (check.auditSource === 'initial_fact_base_fallback') continue;
    const key = String(check.claim || '').toLowerCase().replace(/\s+/g, '');
    if (key) evidenceByClaim.set(key, check);
  }
  const searchedEvidence = [...evidenceByClaim.values()];
  writeFile(paths['02-search-fact-checks.json'], JSON.stringify({ generatedAt: new Date().toISOString(),
    auditStatus: reviewDecision.evidence_checks_status === 'model_omitted' ? 'missing_from_final_review' : 'returned', checks: searchedEvidence }, null, 2));
  const searchClaims = searchedEvidence.map((item, index) => ({
    id: `S${index + 1}`, claim: item.claim, status: item.status, evidence: item.evidence,
    sources: item.sources, jurisdiction: item.jurisdiction, period: item.period,
    denominator: item.denominator, keyNumber: Boolean(item.keyNumber),
  }));
  const publicationEvidence = mergeSearchEvidence(searchAugmentedFactBase, searchClaims);
  const publicationScan = scanPublicationRisk({ article: final, factBase: publicationEvidence });
  writeFile(paths['03-title-risk.json'], JSON.stringify(publicationScan, null, 2));
  const length = articleLengthStatus(final, articleLengthRange);
  const finalTitle = extractArticleTitle(final);
  const titleGate = evaluateFinalTitleGate({ article: final, title: finalTitle, titlePlan, accountContext, recentTitles: recentTitleWindow });
  const titlePlanForFinal = titleGate.titlePlan;
  const finalTitleLint = titleGate.titleLint;
  const titleGateFailure = titleGate.issue;
  const configured = evaluateConfiguredGates(orchestratorSkill.config, { factBase: publicationEvidence, output: final, visibleChars: length.count });
  const localIssues = [
    ...(articleStageOutputIssue(final, { requireArticle: true }) ? [{ type: 'output', message: articleStageOutputIssue(final, { requireArticle: true }) }] : []),
    ...(!length.valid ? [{ type: 'length', message: `正文可见字数 ${length.count} 超出配置范围 ${articleLengthRange.min}–${articleLengthRange.max}` }] : []),
    ...configured.issues,
    ...publicationScan.titleBlockers.map((message) => ({ type: 'title', message })),
    ...(titleGateFailure ? [titleGateFailure] : []),
    ...(reviewDecision.evidence_checks_status === 'model_omitted' ? [{ type: 'publication_compliance', message: '最终联网审稿未返回 evidence_checks；已保留文章和审稿意见，但联网核验记录缺失，需人工复核后发布。' }] : []),
  ];
  const delivery = { pass: !localIssues.length, issues: localIssues, length, warnings: configured.warnings, mode: 'deterministic' };
  writeFile(paths['08-quality-gate.json'], JSON.stringify(delivery, null, 2));
  const needsEditorialReview = articleGateNeedsEditorialReview(reviewDecision) || !delivery.pass;
  writeFile(paths['10-publication-compliance.json'], JSON.stringify({
    generatedAt: new Date().toISOString(), mode: 'review-plus-local-checks', scan: publicationScan,
    gate: { pass: !needsEditorialReview, issues: [...(reviewDecision.issues || []), ...localIssues] },
  }, null, 2));
  writeFile(paths['09-FINAL.md'], final);
  writeFile(paths['03-title-lint.json'], JSON.stringify(finalTitleLint, null, 2));
  writeFile(paths['03-title-lock.json'], JSON.stringify({ ...titlePlanForFinal,
    generatedTitle: titlePlan.selectedTitle, stage: finalTitle !== titlePlan.selectedTitle ? 'targeted-review-repair' : 'after-review' }, null, 2));
  if (finalTitle !== titlePlan.selectedTitle) {
    writeFile(paths['03-titles.md'], '# 发布标题\n\n' + titlePlan.titleCandidates.map((item) => '- ' + item.title + '：' + item.reason).join('\n')
      + '\n\n审稿定点修订后的发布标题：' + finalTitle);
  }
  const growthReview = buildArticleGrowthReview({ article: final, title: finalTitle, playbook, blueprint, brief: writingBrief });
  writeFile(paths['09-growth-review.json'], JSON.stringify(growthReview, null, 2));
  store.saveDocument({ batchId, candidateId, kind: 'final', title: finalTitle, content: final, filePath: paths['09-FINAL.md'],
    status: needsEditorialReview ? 'needs_review' : 'finalized', reviewState: needsEditorialReview ? 'needs_review' : 'passed' });
  if (stageExecutions.length !== stageContract.length) throw new Error('成稿契约未完整执行');
  const outputs = [
    ['技能配置清单', '00-skill-manifest.json', skillManifestPath], ['提示词清单', '00-prompt-manifest.json', promptManifestPath],
    ['锁定简报', '00-article-brief.md', briefPath], ['写作输入', '00-writing-brief.json', writingBriefPath],
    ['研判采用清单', 'editorial-research-selection.json', researchSelectionPath],
    ['事实基座', '02-fact-base.json', factBasePath], ['发布主张登记', '02-publication-claim-register.json', publicationClaimRegisterPath],
    ...Object.entries(paths).map(([name, file]) => [({
      '04-draft.md': '文章初稿', '06-reviewed.md': '审稿稿', '07-length-adjusted.md': '字数调整稿',
      '07-length-adjustment.json': '字数调整记录', '05-full-edited.md': '审稿后兼容副本', '05-humanized.md': stageSkills.humanizer?'自然化稿':'直写成稿副本', '05-review-rewrite.md':'技能审稿修订稿','06-seo-optimized.md':'SEO 优化稿',
      '06-review-quality-gate.json': '事实与逻辑审稿', '03-titles.md': '标题候选',
      '02-search-fact-checks.json': '联网事实核验记录',
      '03-title-lock.json': '最终标题锁定', '03-title-lint.json': '标题策略校验', '03-title-risk.json': '标题检查',
      '08-quality-gate.json': '交付检查', '10-publication-compliance.json': '发布检查', '09-FINAL.md': '文章终稿',
      '00-article-blueprint.json': '文章结构蓝图', '09-growth-review.json': '传播软质检（非阻断）',
      '00-editorial-playbook.json': '账号创作策略快照',
    })[name], name, file]),
  ];
  activeArtifacts.splice(0, activeArtifacts.length, ...outputs.map(([, name]) => name), '00-stage-executions.json');
  flushStages();
  outputs.push(['阶段执行清单', '00-stage-executions.json', stageManifestPath]);
  for (const [kind, name, file] of outputs) artifact(store, batchId, kind, name, file, { candidateId, rootRunId, workflowRunId, stageId: 'article-pipeline' });
  store.updateBatch(batchId, { stage: 'typeset', status: 'review' });
  onProgress('成稿完成：' + length.count + ' 个可见字符' + (!length.valid ? '（字数超出配置范围，可在编辑器调整）' : ''));
  return { workdir, finalPath: paths['09-FINAL.md'], visibleChars: length.count, articleType,
    skillHash: orchestratorSkill.hash, skillFallback: orchestratorSkill.fallback, title: finalTitle, needsEditorialReview, publicationReady: !needsEditorialReview,
    blueprint: { templateId: blueprint.templateId, templateName: blueprint.templateName }, growthReview };
}

function readJsonIfPresent(filePath, fallback = {}) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return fallback; }
}

// Review the saved document once, using the same factual review task as generation.
export async function runArticleReview({ gateway, store, batchId, candidateId = null, documentKind = 'final', provider, workspaceRoot, rootRunId = null, workflowRunId = null, onProgress = () => {} }) {
  const document = store.getDocument(batchId, candidateId, documentKind);
  if (!document) throw new Error('待审核文稿不存在');
  const batch = store.getBatch(batchId);
  if (!batch) throw new Error('批次不存在');
  const candidate = candidateId == null ? null : store.getCandidate(candidateId);
  if (candidateId != null && (!candidate || candidate.batch_id !== batchId)) throw new Error('候选不存在或不属于当前批次');
  const workdir = candidate ? candidateArticleDir(workspaceRoot, batch, candidate)
    : documentKind.startsWith('daily-') ? path.join(batchArticlesDir(workspaceRoot, batch), 'daily')
      : batchArticlesDir(workspaceRoot, batch);
  const article = String(document.content || '');
  if (!article.trim()) throw new Error('当前文稿为空，无法执行自动审核');
  const factBase = readJsonIfPresent(path.join(workdir, '02-fact-base.json'),
    readJsonIfPresent(path.join(workdir, documentKind.startsWith('daily-') ? '01-news-items.json' : '01-tutorial-fact-base.json'), {}));
  const editorial = candidate?.editorial || {};
  const materialBrief = normalizeMaterialBrief(editorial.material_brief);
  const storedBrief = readJsonIfPresent(path.join(workdir, '00-writing-brief.json'), null);
  const brief = {
    topic: candidate?.hotspot_title || document.title, angle: candidate?.angle, thesis: candidate?.thesis,
    researchBasis: editorial.research_basis, adoptedResearchPoints: normalizeResearchPoints(editorial.adopted_research_points),
    rejectedAngles: normalizeRejectedAngles(editorial.rejected_angles), authorOpinions: editorial.author_opinions,
    confirmedExperiences: editorial.confirmed_experiences, forbiddenClaims: editorial.forbidden_claims,
    materialBrief, targetReader: materialBrief.target_reader, readerJob: materialBrief.reader_job,
    ...(storedBrief || {}),
  };
  brief.targetReader ||= brief.target_reader || brief.materialBrief?.target_reader || '';
  brief.readerJob ||= brief.reader_job || brief.materialBrief?.reader_job || '';
  const fallbackReaderContextWarnings = [
    !brief.targetReader && !brief.target_reader && '本篇目标读者缺失',
    !brief.readerJob && !brief.reader_job && '本篇读者任务缺失',
  ].filter(Boolean);
  if (fallbackReaderContextWarnings.length) onProgress(`读者画像提醒：${fallbackReaderContextWarnings.join('；')}；使用账号级读者背景审稿`);
  brief.readerContextWarnings ||= fallbackReaderContextWarnings;
  const reviewerSkill = loadSkillBundle({ workspaceRoot, skillName: 'article-reviewer' });
  const runtime = await prepareSkillRun({ gateway, store, batchId, candidateId, purpose: 'article-review', bundles: [reviewerSkill], provider });
  gateway = bindPipelineHarnessGateway(bindGenerationSnapshot(gateway, runtime.snapshotId), {
    store, batchId, candidateId, generationSnapshotId: runtime.snapshotId, rootRunId, workflowRunId, entryPoint: 'article-review',
  });
  onProgress('审核当前文稿的事实、推理及核心命题');
  const accountContext = getAccountContext({ workspaceRoot });
  const reviewAccountStrategy = formatPlaybookForStage(accountContext, { stage: 'review', articleType: brief.articleType || brief.article_type || '' });
  const reviewDecision = await aiReviewGate({ gateway, store, provider: runtime.provider, batchId, candidateId, article,
    factBase, brief, accountStrategy: reviewAccountStrategy, maxOutputTokens: Math.min(3500, runtime.providerConfig?.maxOutputTokens || 3500) });
  assertReviewVersion(store.getDocument(batchId, candidateId, documentKind), document);
  const allEvidenceChecks = Array.isArray(reviewDecision.evidence_checks) ? reviewDecision.evidence_checks : [];
  const searchEvidence = allEvidenceChecks.filter((check) => check.auditSource !== 'initial_fact_base_fallback');
  const searchFactBase = { ...factBase, claims: [...(Array.isArray(factBase.claims) ? factBase.claims : []), ...searchEvidence] };
  const publicationScan = scanPublicationRisk({ article, factBase: searchFactBase });
  const titleGate = evaluateDocumentTitleGate({ store, document: { ...document, content: article }, workspaceRoot, titlePlan: null, candidateCode: candidate?.candidate_id || null });
  const reviewTitleLintName = titleLintArtifactName(documentKind);
  const localIssues = [...publicationScan.titleBlockers.map((message) => ({ type: 'title', message })),
    ...(titleGate.issue ? [titleGate.issue] : [])];
  if (reviewDecision.evidence_checks_status === 'model_omitted') localIssues.push({ type: 'publication_compliance', message: '联网审稿未返回 evidence_checks；需人工复核联网事实依据后发布。' });
  const isDraft = documentKind === 'draft' || documentKind === 'daily-draft';
  const outputIssue = articleStageOutputIssue(article, { requireArticle: !isDraft });
  if (outputIssue) localIssues.push({ type: 'output', message: outputIssue });
  const needsReview = articleGateNeedsEditorialReview(reviewDecision) || localIssues.length > 0;
  const evidencePath = path.join(workdir, '02-search-fact-checks.json');
  writeFile(evidencePath, JSON.stringify({ generatedAt: new Date().toISOString(),
    auditStatus: reviewDecision.evidence_checks_status === 'model_omitted' ? 'missing_from_review' : 'returned',
    initialLedgerFallback: allEvidenceChecks.filter((check) => check.auditSource === 'initial_fact_base_fallback'), checks: searchEvidence }, null, 2));
  const reports = [
    ['事实与逻辑审稿', '06-review-quality-gate.json', { ...reviewDecision, reviewMode: 'manual-rerun' }],
    ['联网事实核验记录', '02-search-fact-checks.json', JSON.parse(fs.readFileSync(evidencePath, 'utf8'))],
    ['标题检查', '03-title-risk.json', publicationScan],
    ['交付检查', '08-quality-gate.json', { pass: !localIssues.length, issues: localIssues, mode: 'deterministic' }],
    ['发布检查', '10-publication-compliance.json', { scan: publicationScan, gate: { pass: !needsReview, issues: [...(reviewDecision.issues || []), ...localIssues] }, reviewMode: 'manual-rerun' }],
    ['标题策略校验', reviewTitleLintName, titleGate.titleLint],
  ];
  for (const [kind, name, value] of reports) {
    const file = path.join(workdir, name);
    writeFile(file, JSON.stringify({ ...value, reviewedAt: new Date().toISOString() }, null, 2));
    artifact(store, batchId, kind, name, file, { candidateId, rootRunId, workflowRunId, stageId: 'article-review' });
  }
  // Scope report collection to this review, including for pre-migration articles.
  const manifestPath = path.join(workdir, '00-stage-executions.json');
  const manifest = readJsonIfPresent(manifestPath, {});
  writeFile(manifestPath, JSON.stringify({ ...manifest, reviewVersion: ARTICLE_PROMPT_VERSION,
    activeReviewArtifacts: reports.map(([, name]) => name), reviewedAt: new Date().toISOString() }, null, 2));
  artifact(store, batchId, '阶段执行清单', '00-stage-executions.json', manifestPath, { candidateId, rootRunId, workflowRunId, stageId: 'article-review' });
  const status = isDraft ? 'draft' : needsReview ? 'needs_review' : 'finalized';
  const saved = store.saveDocument({ batchId, candidateId, kind: documentKind, title: extractArticleTitle(article) || document.title,
    expectedDocument: document, content: article, filePath: document.file_path, status, reviewState: needsReview ? 'needs_review' : 'passed' });
  onProgress(needsReview ? '自动审核完成：仍有待编辑处理的问题' : '自动审核完成：当前文稿已通过');
  return { documentId: saved.id, status: saved.status, reviewState: saved.review_state, needsReview,
    issueCount: (reviewDecision.issues?.length || 0) + localIssues.length };
}
