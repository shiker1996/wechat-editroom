import { runGroupAudit } from './social-card-group-audit.mjs';
import { editorialPlan } from './social-visual-editorial.mjs';
import { blockingVisualIssues } from './social-card-audit-policy.mjs';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { candidateSocialCardDir } from '../../../platform/core/workspace-paths.mjs';
import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { bindGenerationSnapshot, bindPipelineHarnessGateway, prepareSkillRun } from '../../../platform/skills/pipeline-runtime.mjs';
import { buildConversationToolCatalog } from '../../../platform/agent/tool-catalog.mjs';
import { getToolRegistry } from '../../../platform/tools/index.mjs';
import { applyCatalogSchemas, registerProjectResource, resolveResourceArguments, sanitizeCapabilityResult } from '../../../platform/agent/resource-adaptation.mjs';
import { writeSocialCardAiVisualBaseline } from './social-card-ai-visual-baseline.mjs';
import { createSocialCardAiVisualStageRecorder, writeSocialCardAiVisualSkillManifest } from './social-card-ai-visual-pipeline.mjs';
import { AI_VISUAL_DOCUMENT_WRITE, runSocialCardAiVisualGenerationAgent } from './social-card-ai-visual-agent.mjs';
import { formatSocialCardCopyArtifact, generateSocialCardCopy, validateSocialCardCopy } from './social-card-copy.mjs';
import { generateSocialCardDesignScheme } from './social-card-design-scheme.mjs';
import { auditSocialCardHtmlGroup } from './social-card-visual-audit.mjs';
import { contentTypeForSocialRoute, socialStoryboardClassForMaterialType } from '../domain/social-routing.mjs';
import { resolveSocialCardParadigmSelection } from '../../../shared/domain/social-card-visual-paradigms.mjs';
import { repositoryReadmesMarkdown } from '../domain/repository-facts.mjs';
import { resolveEventAnalysis, eventGroupsForCandidate, enrichEventAnalysis, readEventAnalysisCache } from '../../research/index.mjs';

export const SOCIAL_CARD_BEAUTIFY_HTML = 'ai-beautified.html';
export const SOCIAL_CARD_BEAUTIFY_OUTPUT = 'ai-beautified-output';
export const SOCIAL_CARD_BEAUTIFY_REPORT = 'ai-beautify-report.json';
export const SOCIAL_CARD_BEAUTIFY_DELIVERY_GATE = 'ai-beautified-delivery-gate.json';
const SOCIAL_CARD_BEAUTIFY_PAGE_AUDITS = 'ai-visual-page-audit-results.json';

const AI_VISUAL_SKILL_NAME = 'social-card-ai-visual-generator';
const AI_INTERNAL_FIELDS = new Set(['source_refs', 'source_urls', 'source_url', 'fact_ids', 'evidence_refs']);
const SOCIAL_CARD_PROJECT_READ_CAPABILITY = 'cap_filesystem_project_read';
const AI_VISUAL_BUNDLED_REFERENCE_FILES = Object.freeze(['layout-guide.md', 'xhs-visual-contract.md', 'visual-component-mapping.md']);
const AI_VISUAL_INPUT_INSTRUCTION = '先读取 workspace.files 全部文件再策划和写入，按故事板、视觉语义、事实、schema v5 方案及只读文案正确使用输入。遵循技能中的布局指南、视觉契约和组件映射。用户选的是结构范式；视觉须依内容与方案设计，避免套用主题或空泛描述。优先保障正文可读。按 DOM 页序写齐 CARD-PAGE 锚点后直接 finish，审计和修复由程序统一管理。遵守页面骨架、容量及标题/正文边界；不得泄露技术信息、增添事实或改标题。';
const AI_VISUAL_THEME_LAYOUT_FIELDS = Object.freeze([
  'bodyPx', 'h1Px', 'h2Px', 'captionPx', 'codePx', 'lineHeight', 'letterSpacingEm',
  'articlePaddingPx', 'sectionPx', 'paragraphPx', 'cardGapPx',
]);
// 生成完成后直接截图，方便人工查看原始视觉产物。
const ENABLE_AI_VISUAL_SCREENSHOTS = true;
// 交付要求视觉阻断项清零，并通过 HTML、配文和截图检查。
const ENABLE_AI_VISUAL_DELIVERY_GATE = true;
// 故事板页数是视觉生成的基准；少量拆页或合页不应在截图前直接失败。
export const AI_VISUAL_PAGE_COUNT_TOLERANCE = 0;

export { blockingVisualIssues };

function htmlPageCount(html) {
  return [...String(html || '').matchAll(/class=["']([^"']+)["']/gi)]
    .filter((match) => match[1].split(/\s+/).includes('page')).length;
}

export function createAiVisualDocumentWriteSessionId(batchId, candidateId) {
  const runToken = randomUUID().replaceAll('-', '').slice(0, 16);
  return `ai-visual-${String(batchId).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 54)}-${String(candidateId).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 24)}-${runToken}`;
}

export function aiVisualPageCountPolicy(requiredPageCount = 0, tolerance = AI_VISUAL_PAGE_COUNT_TOLERANCE) {
  const expected = Number(requiredPageCount) || 0;
  const pageCountTolerance = Math.max(0, Number(tolerance) || 0);
  const minPageCount = expected > 0 ? Math.max(1, expected - pageCountTolerance) : 0;
  const maxPageCount = expected + pageCountTolerance;
  return {
    expectedPageCount: expected,
    pageCountTolerance,
    minPageCount,
    maxPageCount,
  };
}

export function validateAiVisualGenerationCompletion({ agent = null, generatedPageCount = 0, requiredPageCount = 0, pageCountTolerance = AI_VISUAL_PAGE_COUNT_TOLERANCE } = {}) {
  const policy = aiVisualPageCountPolicy(requiredPageCount, pageCountTolerance);
  const actual = Number(generatedPageCount) || 0;
  const issues = [];
  if (agent?.type !== 'final') issues.push(`Agent 未正常完成（${agent?.type || 'unknown'}）`);
  if (agent?.documentFinished !== true) issues.push('文档未成功 finish');
  const pageCountWithinRange = actual >= policy.minPageCount && actual <= policy.maxPageCount;
  if (!pageCountWithinRange) {
    issues.push(`页面数超出可接受范围（故事板预估 ${policy.expectedPageCount} 页，允许 ${policy.minPageCount}–${policy.maxPageCount} 页，实际 ${actual} 页）`);
  }
  return { valid: issues.length === 0, ...policy, pageCount: actual, pageCountWithinRange, issues };
}

function readJsonFile(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function bodyData(html, name) {
  const match = String(html || '').match(new RegExp(`data-${name}=["']([^"']+)["']`, 'i'));
  return match ? match[1] : '';
}

function bodyClass(html) {
  const match = String(html || '').match(/<body\b[^>]*class=["']([^"']+)["']/i);
  return match ? match[1] : '';
}

function sourceUrls(html) {
  return [...String(html || '').matchAll(/(?:href|src)=["']([^"']+)["']/gi)]
    .map((match) => match[1])
    .filter((value) => /^https?:\/\//i.test(value));
}

function collectSourceUrls(value, output = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectSourceUrls(item, output);
    return [...output];
  }
  if (!value || typeof value !== 'object') return [...output];
  for (const [key, item] of Object.entries(value)) {
    if (['source_refs', 'source_urls', 'source_url', 'url'].includes(key)) {
      const values = Array.isArray(item) ? item : [item];
      for (const candidate of values) if (/^https?:\/\//i.test(String(candidate || ''))) output.add(String(candidate));
    } else if (item && typeof item === 'object') collectSourceUrls(item, output);
  }
  return [...output];
}

function factText(value) {
  if (Array.isArray(value)) return value.map(factText).join(' ');
  if (!value || typeof value !== 'object') return String(value ?? '');
  return Object.entries(value)
    .filter(([key]) => !['visual', 'source_refs', 'source_urls', 'source_url', 'fact_ids', 'evidence_refs', 'composition'].includes(key))
    .map(([, item]) => factText(item))
    .join(' ');
}

function stripAiInternalFields(value) {
  if (Array.isArray(value)) return value.map(stripAiInternalFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !AI_INTERNAL_FIELDS.has(key))
    .map(([key, item]) => [key, stripAiInternalFields(item)]));
}

function normalizedChannelMode(value) {
  return String(value || '').toLowerCase().startsWith('xiaohongshu') ? 'xiaohongshu' : 'wechat';
}

function factFileForContentType(contentType) {
  return contentType === 'repository'
    ? 'repository-fact-sheet.json'
    : contentType === 'custom'
      ? 'custom-fact-sheet.json'
      : 'event-analysis.json';
}

// Storyboards can be saved independently of the full rendering pipeline.
// Materialize the file required by the visual agent from the current fact base.
export function ensureSocialVisualFactFile({ workdir, contentType, store, workspaceRoot, candidate }) {
  const filename = factFileForContentType(contentType);
  const target = path.join(workdir, filename);
  const existing = readJsonFile(target, null);
  if (contentType === 'event' && existing?.analysis?.eventSummary && existing?.analysis?.factBase) return filename;
  let payload;
  if (contentType === 'event') {
    const record = resolveEventAnalysis({ store, workspaceRoot, candidate });
    if (!record?.analysis?.eventSummary || !record.analysis.factBase) {
      throw new Error('事件事实基座不完整，请先完成事件研判并确认来源后重试');
    }
    payload = { schemaVersion: 1, analysis: record.analysis, synthesized: Boolean(record.synthesized) };
  } else {
    const record = store.getRepositoryFactSheet(candidate.id);
    const data = record?.data;
    if (!data || record.status !== 'ok' || (contentType === 'custom' && data.kind !== 'custom')) {
      throw new Error(contentType === 'custom'
        ? '自定义事实基座不存在，请先确认自定义素材'
        : '仓库事实基座不存在，请先核验仓库');
    }
    if (existing) return filename;
    payload = data;
  }
  fs.mkdirSync(workdir, { recursive: true });
  writeFile(target, JSON.stringify(payload, null, 2));
  return filename;
}

async function prepareSocialVisualFacts({ workdir, contentType, store, workspaceRoot, candidate, gateway, provider, onProgress }) {
  if (contentType !== 'event') return ensureSocialVisualFactFile({ workdir, contentType, store, workspaceRoot, candidate });
  const baseRecord = resolveEventAnalysis({ store, workspaceRoot, candidate });
  const groups = eventGroupsForCandidate({ store, workspaceRoot, candidate, contentLimit: 9000 });
  if (!baseRecord?.analysis || !groups.length) throw new Error('事件来源分组缺失，请补充可用来源后重新生成故事板');
  const cachePath = path.join(workdir, 'event-analysis.json');
  if (!readEventAnalysisCache(cachePath, groups)) {
    const skillBundle = loadSkillBundle({ workspaceRoot, skillName: 'event-research-analyzer' });
    if (skillBundle.fallback) throw new Error('事件深度分析技能缺失');
    const result = await enrichEventAnalysis({ gateway, store, batchId: candidate.batch_id,
      candidateId: candidate.id, provider, baseRecord, groups, skillBundle, cachePath, onProgress });
    if (!result?.enriched) throw new Error('事件深度分析未完成，请检查来源后重试');
  }
  return 'event-analysis.json';
}

function canonicalAiVisualWorkspaceFiles(factFile) {
  return ['card-plan.json', 'ai-visual-card-plan.json', factFile, 'social-design-scheme.json', 'copy.txt'];
}

function findActiveDocumentWriteSessionId(targetPath) {
  const stateDir = path.join(path.dirname(targetPath), '.ai-visual-document-writer');
  if (!fs.existsSync(stateDir)) return '';
  const states = fs.readdirSync(stateDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => {
      try { return JSON.parse(fs.readFileSync(path.join(stateDir, entry.name), 'utf8')); } catch { return null; }
    })
    .filter((state) => state?.status === 'active' && state.targetPath === targetPath && state.sessionId);
  states.sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
  return String(states[0]?.sessionId || '');
}

export function buildAiVisualThemeSnapshot(snapshot = {}) {
  const output = structuredClone(snapshot && typeof snapshot === 'object' ? snapshot : {});
  const themeMetrics = output?.capacityProfile?.theme;
  if (themeMetrics && typeof themeMetrics === 'object') {
    for (const field of AI_VISUAL_THEME_LAYOUT_FIELDS) delete themeMetrics[field];
  }
  return output;
}

function hasBundledVisualReference(skillBundle, referenceName) {
  return (Array.isArray(skillBundle?.files) ? skillBundle.files : [])
    .some((filePath) => path.basename(String(filePath)).toLowerCase() === referenceName.toLowerCase());
}

function compactStoryboardPage(page, index) {
  const blocks = Array.isArray(page?.content_blocks) ? page.content_blocks : [];
  return {
    page: index + 1,
    kind: String(page?.kind || 'content'),
    role: String(page?.role || 'concept'),
    title: String(page?.title || ''),
    lead: String(page?.lead || ''),
    summary: String(page?.summary || ''),
    evidence: Array.isArray(page?.evidence) ? page.evidence : [],
    layout_style: String(page?.layout_style || ''),
    layout_intent: String(page?.layout_intent || ''),
    page_group_id: page?.page_group_id || null,
    continuation_index: page?.continuation_index || null,
    composition: page?.composition || null,
    visual: page?.visual || null,
    content_blocks: blocks,
  };
}

function compactStructureContract(snapshot) {
  const capacity = snapshot?.capacityProfile || {};
  const roles = capacity.roles && typeof capacity.roles === 'object'
    ? Object.fromEntries(Object.entries(capacity.roles).map(([role, value]) => [role, {
      role,
      template: value?.template || '',
      structural: value?.structural || null,
      capacity: value?.visual ? {
        bodyHeightPx: value.visual.bodyHeightPx,
        maxTitleLines: value.visual.maxTitleLines,
        maxTextChars: value.visual.maxTextChars,
        maxListItemLines: value.visual.maxListItemLines,
        minBodyUtilization: value.visual.minBodyUtilization,
        maxBodyUtilization: value.visual.maxBodyUtilization,
      } : null,
      split: value?.split || null,
    }]))
    : {};
  return {
    id: capacity.templatePack?.id || snapshot?.templatePack?.id || 'social-card-fixed-structure',
    version: capacity.templatePack?.version || snapshot?.templatePack?.version || 1,
    canvas: capacity.canvas || { width: 375, height: 667 },
    roles,
  };
}

export function buildBeautifyContext({ workdir, original, candidate, editorial, store }) {
  const planEnvelope = readJsonFile(path.join(workdir, 'card-plan.json'), null);
  let editorialPlan = [];
  try { editorialPlan = JSON.parse(editorial?.card_plan_json || '[]'); } catch {}
  // The database storyboard is frozen for this run and later written to disk.
  // An older render's card-plan.json must not determine the generation gate.
  const pages = Array.isArray(editorialPlan) && editorialPlan.length
    ? editorialPlan
    : Array.isArray(planEnvelope?.pages) ? planEnvelope.pages : [];
  const structureSnapshot = readJsonFile(path.join(workdir, 'social-structure-snapshot.json'),
    readJsonFile(path.join(workdir, 'social-theme-snapshot.json'), {}));
  const rawChannelMode = planEnvelope?.channel_mode || structureSnapshot?.channelMode || bodyData(original, 'channel') || String(editorial?.output_mode || 'wechat');
  // Candidate routing and the database storyboard are authoritative. Older
  // render snapshots can describe a previous route, so they must not override
  // the current candidate's fact-base type.
  const contentType = contentTypeForSocialRoute(candidate);
  const requiredPageCount = pages.length || htmlPageCount(original);
  return {
    topic: String(candidate?.hotspot_title || ''),
    contentType,
    channelMode: normalizedChannelMode(rawChannelMode),
    bodyClass: bodyClass(original),
    compositionMode: String(planEnvelope?.composition_mode || editorial?.composition_mode || 'template'),
    layoutStyle: String(planEnvelope?.layout_style || editorial?.layout_style || 'auto'),
    disclosure: contentType === 'event' ? '据公开素材整理 · 未核实内容已标注' : '',
    requiredPageCount,
    storyboardPageCount: pages.length,
    storyboard: pages.map(compactStoryboardPage),
    structure: compactStructureContract(structureSnapshot),
    sourceUrls: collectSourceUrls(pages).length ? collectSourceUrls(pages) : sourceUrls(original),
    layoutContract: {
      pageWidth: 375,
      pageHeight: 667,
      requiredPageSelector: '.page',
      requiredPageKinds: ['cover', 'content', 'ending'],
      requiredInnerStructure: ['.page-cover|.page-inner', '.page-body', '.bottom-strip'],
      minBodyTextPx: 11,
    },
  };
}

export function buildAiRenderRequest(context = {}, {
  workspaceResourceId = 'project:current',
  workspaceFiles = canonicalAiVisualWorkspaceFiles(factFileForContentType(context.contentType)),
} = {}) {
  const files = Array.isArray(workspaceFiles) && workspaceFiles.length
    ? [...new Set(workspaceFiles.map((file) => String(file)).filter(Boolean))]
    : canonicalAiVisualWorkspaceFiles(factFileForContentType(context.contentType));
  const request = {
    workspace: {
      resourceId: workspaceResourceId,
      files,
      instruction: AI_VISUAL_INPUT_INSTRUCTION,
    },
    channelMode: context.channelMode || 'wechat',
    requiredPageCount: Number(context.requiredPageCount) || 0,
  };
  return request;
}

function buildAiVisualGenerationBrief({ context, workspaceFiles, styleBrief = '' }) {
  const fileList = (Array.isArray(workspaceFiles) ? workspaceFiles : []).join('、');
  const pageCount = Number(context?.requiredPageCount) || 0;
  const pagePolicy = aiVisualPageCountPolicy(pageCount);
  const brief = String(styleBrief || '').trim().slice(0, 800);
  return `

## 本次运行参数

- 故事板页数基准：${pageCount}
- 实际页数：必须为 ${pagePolicy.expectedPageCount} 页，与锁定故事板和统一视觉方案一致；需拆分或合并时先返回故事板阶段处理
- 冻结输入文件：${fileList}
  - 读取 ai-visual-card-plan.json 的 readingPlan，结合本页任务、密度、组件与待核验素材规划构图。只使用已核验事实，不将候选链接直接嵌入页面。
  - 本次设计方案：social-design-scheme.json（统一 schema v5；必须遵循已选视觉范式；范式只定义结构，不定义视觉主题；体现逐页职责和真实视觉意图，程序在完成后审计整组）
- 页面结构与容量契约：${JSON.stringify(context?.structure || {})}
- 额外设计意图：${brief || '无，按本次方案与参考排版规范执行。'}

以上仅补充本次运行的动态参数；页面结构、容量和分块写入协议仍须遵守系统门禁。
`;
}

function compactAiVisualValue(value) {
  if (Array.isArray(value)) {
    const items = value.map(compactAiVisualValue).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .map(([key, item]) => [key, compactAiVisualValue(item)])
      .filter(([, item]) => item !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  if (value === null || value === undefined || value === '') return undefined;
  return value;
}

function compactAiVisualBlock(block = {}) {
  return compactAiVisualValue({
    type: block.type,
    title: block.title,
    content: block.content,
    text: block.text,
    items: block.items,
    headers: block.headers,
    rows: block.rows,
    source_refs: block.source_refs,
  }) || null;
}

export function buildAiVisualCardPlan(plan = {}) {
  const pages = (Array.isArray(plan?.pages) ? plan.pages : []).map((page, index) => compactAiVisualValue({
    page: index + 1,
    kind: page?.kind,
    role: page?.role,
    title: page?.title,
    goal: page?.goal,
    evidence: page?.evidence,
    content_blocks: (Array.isArray(page?.content_blocks) ? page.content_blocks : [])
      .map(compactAiVisualBlock)
      .filter(Boolean),
  }));
  return compactAiVisualValue({
    schemaVersion: 1,
    topic: plan?.topic,
    channel_mode: plan?.channel_mode,
    requiredPageCount: pages.length,
    pages,
  }) || { schemaVersion: 1, requiredPageCount: 0, pages: [] };
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, String(content).trimEnd() + '\n', 'utf8');
  fs.renameSync(temporary, filePath);
  return fs.statSync(filePath);
}

function socialCardCopyFingerprint({ editorial, factPath, context, skillHash = '' }) {
  const factHash = fs.existsSync(factPath) ? createHash('sha256').update(fs.readFileSync(factPath)).digest('hex') : '';
  return createHash('sha256').update(JSON.stringify({ storyboard: editorial?.card_plan_json || '', contentType: context?.contentType || '', channelMode: context?.channelMode || '', factHash, skillHash })).digest('hex');
}

export function validateAiVisualScreenshotSet(imagePaths, expectedPageCount) {
  const images = Array.isArray(imagePaths) ? imagePaths.filter(Boolean) : [];
  const expected = Number(expectedPageCount) || 0;
  const issues = [];
  const hashes = new Map();
  if (images.length !== expected) issues.push(`截图数量不一致（应为 ${expected}，实际 ${images.length}）`);
  for (let index = 0; index < expected; index += 1) {
    const imagePath = images[index];
    const expectedName = `page-${String(index + 1).padStart(2, '0')}.png`;
    if (!imagePath || path.basename(imagePath).toLowerCase() !== expectedName) {
      issues.push(`缺少 ${expectedName}`);
      continue;
    }
    try {
      const bytes = fs.readFileSync(imagePath);
      if (!bytes.length) {
        issues.push(expectedName + ' 文件为空');
        continue;
      }
      if (bytes.readUInt32BE(16) !== 1125 || bytes.readUInt32BE(20) !== 2001) {
        issues.push(expectedName + ' 尺寸应为 1125×2001');
        continue;
      }
      const { data } = PNG.sync.read(bytes);
      const hash = createHash('sha256').update(data).digest('hex');
      if (hashes.has(hash)) issues.push(expectedName + ' 与 ' + hashes.get(hash) + ' 像素完全重复');
      hashes.set(hash,expectedName);
      const pixels = new Uint32Array(data.buffer,data.byteOffset,data.length / 4);
      if (pixels.every(pixel => pixel === pixels[0]) || pixels.every((_,i) => data[i * 4 + 3] === 0)) {
        issues.push(expectedName + ' 为空白或纯色页面');
      }
    } catch (error) {
      issues.push(expectedName + (error.code === 'ENOENT' ? ' 文件不存在' : ' PNG 解码失败'));
    }
  }
  return { valid: issues.length === 0, expectedPageCount: expected, pageCount: images.length, images, issues };
}

function buildAiVisualSkillPrompt({ workspaceRoot, requiredPageCount, styleBrief = '', skillBundle = null }) {
  const skill = skillBundle || loadSkillBundle({ workspaceRoot, skillName: AI_VISUAL_SKILL_NAME });
  if (skill.fallback || !skill.prompt.trim()) throw new Error(`技能缺失或被禁用：skills/${AI_VISUAL_SKILL_NAME}/SKILL.md 无法加载`);
  return skill.prompt
    .replaceAll('{{REQUIRED_PAGE_COUNT}}', String(requiredPageCount))
    .replaceAll('{{STYLE_BRIEF}}', String(styleBrief || '突出核心矛盾和关键事实，增加少量有语义的图标、徽章和箭头，保持清晰克制。').slice(0, 800));
}

function aiHtmlScaffold() {
  // 这里只建立文件容器，不注入主题 CSS、页面壳或任何视觉修补。
  // 主题表达、页面结构和组件样式必须由视觉 Agent 依据 prompt 生成。
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=375, initial-scale=1"></head><body data-render-mode="ai-visual"></body></html>';
}

export function canPreviewRepairedSocialCards({enabled,deliveryValid,htmlValid,copyValid,screenshotsValid,auditComplete,imageCount,pageCount}) {
  return Boolean(enabled && !deliveryValid && htmlValid && copyValid && screenshotsValid
    && auditComplete && pageCount > 0 && imageCount === pageCount);
}

async function auditAndDeliverSocialCards({
  expectedParadigmId,
  gateway, stories,
  workspaceRoot,
  workdir,
  htmlPath,
  outputDir,
  deliveryGatePath,
  copyPath,
  context,
  stageRecorder,
  generationAgent,
  designScheme,
  resuming,
  existingSessionId,
  lastModelResult,
  resolvedModel,
  provider,
  styleBrief,
  batchId,
  candidateId,
  store,
  skillManifest,
  onProgress,
  enableScreenshots,
  enableDeliveryGate,
}) {
  const generatedHtml = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
  const pageCount = htmlPageCount(generatedHtml);
  const pagePolicy = aiVisualPageCountPolicy(context.requiredPageCount);
  const screenshotsStage = stageRecorder.start('screenshots', {
    skill: 'fixed-program',
    inputArtifacts: [SOCIAL_CARD_BEAUTIFY_HTML],
    outputArtifact: SOCIAL_CARD_BEAUTIFY_OUTPUT,
  });
  let imagePaths = [];
  let screenshotCheck = {
    valid: !enableScreenshots,
    expectedPageCount: pageCount,
    pageCount: 0,
    images: [],
    issues: [],
  };
  const screenshotAttempts = [];
  let visualAudit = {valid:true,complete:true,status:'skipped',issues:[],blockingIssues:[],advisories:[]};
  if (!enableScreenshots) {
    fs.rmSync(outputDir, { recursive: true, force: true });
    screenshotsStage.finish({ status: 'skipped', gate: 'skipped', detail: '截图开关关闭' });
    screenshotCheck.status = 'skipped';
  } else {
    fs.rmSync(outputDir, { recursive: true, force: true });
    fs.mkdirSync(outputDir, { recursive: true });
    try {
      const result = await runGroupAudit({
        htmlPath,outputDir,stories,expectedParadigmId,designScheme:designScheme.designScheme,gateway,store,
        provider:lastModelResult?.provider || provider,batchId,candidateId,onProgress,
        validateScreenshots:validateAiVisualScreenshotSet,
      });
      visualAudit = result.audit;
      imagePaths = result.images;
      screenshotCheck = {...result.check,status:'passed'};
      screenshotAttempts.push({status:'passed',pageCount:imagePaths.length});
      writeFile(path.join(workdir,SOCIAL_CARD_BEAUTIFY_PAGE_AUDITS),JSON.stringify({
        schemaVersion:2,pageCount,history:visualAudit.history,browserPasses:visualAudit.browserPasses,
        pages:visualAudit.pages.map(p=>({page:p.page,status:p.valid?'passed':'blocked',
          issues:visualAudit.issues.filter(i=>i.page===p.page)})),
      },null,2));
      screenshotsStage.finish({outputArtifact:SOCIAL_CARD_BEAUTIFY_OUTPUT,metadata:{
        imageCount:imagePaths.length,browserPasses:visualAudit.browserPasses,review:visualAudit.modelReview.visual,
      }});
    } catch (error) {
      fs.rmSync(outputDir,{recursive:true,force:true});
      screenshotsStage.fail(error);
      writeFile(deliveryGatePath,JSON.stringify({schemaVersion:1,status:'blocked',registered:false,reason:'audit-failed'}));
      throw error;
    }
  }

  const htmlCheck = {
    valid: fs.existsSync(htmlPath) && pagePolicy.minPageCount <= pageCount && pageCount <= pagePolicy.maxPageCount,
    pageCount,
    issues: [
      ...(!fs.existsSync(htmlPath) ? ['AI 视觉 HTML 不存在'] : []),
      ...(!(pagePolicy.minPageCount <= pageCount && pageCount <= pagePolicy.maxPageCount)
        ? [`页面数量超出可接受范围（故事板预估 ${pagePolicy.expectedPageCount} 页，允许 ${pagePolicy.minPageCount}–${pagePolicy.maxPageCount} 页，实际 ${pageCount} 页）`]
        : []),
    ],
  };
  const copyCheck = fs.existsSync(copyPath) ? validateSocialCardCopy(fs.readFileSync(copyPath, 'utf8')) : { valid: false, issues: ['copy.txt 不存在'] };
  const deliveryStage = stageRecorder.start('delivery-gate', {
    skill: 'fixed-program',
    inputArtifacts: [SOCIAL_CARD_BEAUTIFY_HTML, 'copy.txt', SOCIAL_CARD_BEAUTIFY_OUTPUT],
    outputArtifact: SOCIAL_CARD_BEAUTIFY_DELIVERY_GATE,
  });
  const blockingIssues = visualAudit.blockingIssues;
  const deliveryValid = !blockingIssues.length && htmlCheck.valid && copyCheck.valid && screenshotCheck.valid && visualAudit.complete;
  const deliveryGate = {
    schemaVersion: 1,
    status: enableDeliveryGate ? (deliveryValid ? 'passed' : 'blocked') : 'skipped',
    registered: false,
    checkedAt: new Date().toISOString(),
    checks: { html: htmlCheck, copy: copyCheck, screenshots: screenshotCheck, visualAudit },
    ...(!visualAudit.complete || blockingIssues.length ? { reason: visualAudit.issues.map((issue) => issue.message).join('；') } : {}),
    artifacts: { html: SOCIAL_CARD_BEAUTIFY_HTML, copy: 'copy.txt', screenshots: SOCIAL_CARD_BEAUTIFY_OUTPUT },
  };
  writeFile(deliveryGatePath, JSON.stringify(deliveryGate, null, 2));

  const report = {
    schemaVersion: 6,
    status: enableDeliveryGate ? (deliveryValid ? 'passed' : 'delivery-blocked') : enableScreenshots ? 'screenshots-passed' : 'generation-only',
    source: 'storyboard-per-run-ai-visual',
    renderMode: 'full-html-agent',
    generatedAt: new Date().toISOString(),
    originalHtml: null,
    sourceStoryboard: 'ai-visual-card-plan.json',
    originalStoryboard: 'card-plan.json',
    beautifiedHtml: SOCIAL_CARD_BEAUTIFY_HTML,
    pageCount,
    storyboardPageCount: context.storyboardPageCount,
    designScheme: { id: designScheme.id, file: 'social-design-scheme.json', audit: designScheme.audit },
    styleBrief: String(styleBrief || '').slice(0, 800),
    changedByModel: true,
    modelSteps: generationAgent?.modelSteps || 0,
    toolCalls: generationAgent?.toolCalls || 0,
    agentRuns: {
      generation: { agentRunId: generationAgent?.agentRunId || null, modelSteps: generationAgent?.modelSteps || 0, toolCalls: generationAgent?.toolCalls || 0, pageCount: generationAgent?.pageCount || 0 },
    },
    screenshots: { status: screenshotCheck.status || 'skipped', expectedPageCount: pageCount, storyboardPageCount: context.requiredPageCount, pageCountTolerance: pagePolicy.pageCountTolerance, pageCount: imagePaths.length, attempts: screenshotAttempts, issues: screenshotCheck.issues || [] },
    visualAudit,
    deliveryGate: {
      status: enableDeliveryGate ? (deliveryValid ? 'passed' : 'blocked') : 'skipped',
      registered: false,
      path: path.basename(deliveryGatePath),
      ...(!visualAudit.complete || blockingIssues.length ? { reason: visualAudit.issues.map((issue) => issue.message).join('；') } : {}),
    },
    model: { provider: lastModelResult?.provider || provider || '', model: lastModelResult?.model || resolvedModel, callId: lastModelResult?.callId || null },
    skillManifest: path.basename(skillManifest.path),
    stageExecutions: path.basename(stageRecorder.path),
  };
  writeFile(path.join(workdir, SOCIAL_CARD_BEAUTIFY_REPORT), JSON.stringify(report, null, 2));
  // A complete rendered set remains available for editorial review after repair.
  const previewAvailable = canPreviewRepairedSocialCards({
    enabled:enableDeliveryGate,deliveryValid,htmlValid:htmlCheck.valid,copyValid:copyCheck.valid,
    screenshotsValid:screenshotCheck.valid,auditComplete:visualAudit.complete,imageCount:imagePaths.length,pageCount,
  });
  if (enableDeliveryGate && !deliveryValid) {
    if (!previewAvailable) {
      fs.rmSync(outputDir, { recursive: true, force: true });
      deliveryStage.finish({ status: 'blocked', gate: 'blocked', detail: 'HTML、文案或截图未就绪', metadata: { registered: false } });
      throw new Error(`AI 美化交付门禁未通过：${[...htmlCheck.issues, ...copyCheck.issues, ...(screenshotCheck.issues || []), ...visualAudit.issues.map(issue => issue.message)].join('；')}`);
    }
    deliveryGate.previewAvailable = true;
    report.previewAvailable = true;
    writeFile(deliveryGatePath, JSON.stringify(deliveryGate, null, 2));
    writeFile(path.join(workdir, SOCIAL_CARD_BEAUTIFY_REPORT), JSON.stringify(report, null, 2));
    deliveryStage.finish({ status: 'blocked', gate: 'blocked', detail: '已保留修复后的预览，需人工审核', metadata: { registered: false, previewAvailable: true } });
    onProgress('修复后的图文已保留为待审核预览');
  }
  if (!enableDeliveryGate) {
    deliveryStage.finish({ status: 'skipped', gate: 'skipped', detail: '交付门禁开关关闭，保留截图产物' });
  } else if (deliveryValid) {
    deliveryGate.registered = true;
    writeFile(deliveryGatePath, JSON.stringify(deliveryGate, null, 2));
    report.deliveryGate = {
      status: 'passed',
      registered: true,
      path: path.basename(deliveryGatePath),
    };
    writeFile(path.join(workdir, SOCIAL_CARD_BEAUTIFY_REPORT), JSON.stringify(report, null, 2));
    deliveryStage.finish({ detail: 'AI 视觉 HTML、发布文案、PNG 和交付门禁已登记', metadata: { imageCount: imagePaths.length, deliveryGate: path.basename(deliveryGatePath), copy: 'copy.txt', registered: true, browserPasses:visualAudit.browserPasses } });
  }
  const registerArtifact = (kind, name, artifactPath) => {
    if (!fs.existsSync(artifactPath)) return;
    const stat = fs.statSync(artifactPath);
    store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind, name, path: artifactPath, size: stat.size, modifiedAt: stat.mtime.toISOString() });
  };
  registerArtifact('AI 视觉 HTML', SOCIAL_CARD_BEAUTIFY_HTML, htmlPath);
  registerArtifact('图文配套文案', 'copy.txt', copyPath);
  for (const artifactPath of [skillManifest.path, stageRecorder.path, deliveryGatePath, path.join(workdir, SOCIAL_CARD_BEAUTIFY_PAGE_AUDITS)]) registerArtifact('AI 视觉运行记录', path.basename(artifactPath), artifactPath);
  for (const imagePath of imagePaths) registerArtifact('AI 视觉 PNG', path.join(SOCIAL_CARD_BEAUTIFY_OUTPUT, path.basename(imagePath)), imagePath);
  return { html: SOCIAL_CARD_BEAUTIFY_HTML, outputDir: SOCIAL_CARD_BEAUTIFY_OUTPUT, images: imagePaths.map((item) => path.basename(item)), status: report.status, previewAvailable };
}

function aiVisualDocumentWriteCatalogItem(registry) {
  const resolved = registry.resolve(AI_VISUAL_DOCUMENT_WRITE);
  const manifest = resolved?.manifest;
  if (!manifest) throw new Error(`缺少 AI 视觉分块写入能力：${AI_VISUAL_DOCUMENT_WRITE}`);
  return {
    capability: AI_VISUAL_DOCUMENT_WRITE,
    name: manifest.name || 'AI 视觉文档分块写入',
    description: '按页序原样分块追加 HTML/CSS，写完直接 finish。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      // resourceId、path、sessionId 属于当前 AI 视觉运行上下文，由入口服务端注入；
      // 模型只需要决定写入操作和实际内容。
      required: ['operation'],
      properties: {
        resourceId: { type: 'string', enum: ['project:current'] },
        path: { type: 'string', enum: [SOCIAL_CARD_BEAUTIFY_HTML] },
        operation: { type: 'string', enum: ['begin', 'append', 'finish', 'abort'] },
        sessionId: { type: 'string', minLength: 1, maxLength: 120 },
        requestId: { type: 'string', minLength: 1, maxLength: 120 },
        expectedRevision: { type: 'integer', minimum: 0 },
        content: { type: 'string', maxLength: 12_000 },
      },
    },
    implementations: [{ plugin: manifest.id, version: manifest.version, riskLevel: manifest.riskLevel }],
  };
}

export async function runSocialCardCopyOnly({ gateway, store, batchId, candidateId, provider, workspaceRoot, rootRunId = null, workflowRunId = null, onProgress = () => {} }) {
  const batch = store.getBatch(batchId);
  const candidate = store.getCandidate(candidateId);
  if (!batch || !candidate) throw new Error('图文候选不存在');
  const workdir = candidateSocialCardDir(workspaceRoot, batch, candidate);
  const context = buildBeautifyContext({ workdir, original: '', candidate, editorial: store.getCardEditorial?.(candidateId) || {}, store });
  if (!context.storyboardPageCount) throw new Error('请先生成故事板，再单独生成配套文案');
  const editorial = store.getCardEditorial?.(candidateId) || {};
  let editorialPages = [];
  try { editorialPages = JSON.parse(editorial.card_plan_json || '[]'); } catch {}
  if (!Array.isArray(editorialPages) || !editorialPages.length) throw new Error('图文故事板为空');
  const factFile = factFileForContentType(context.contentType);
  await prepareSocialVisualFacts({ workdir, contentType: context.contentType, store, workspaceRoot, candidate, gateway, provider, onProgress });
  const factDocument = readJsonFile(path.join(workdir, factFile), null);
  if (!factDocument) throw new Error(`图文配套文案缺少事实文件：${factFile}`);
  const factData = context.contentType === 'event' ? (factDocument.analysis || factDocument) : (factDocument.data || factDocument);
  const generator = loadSkillBundle({ workspaceRoot, skillName: 'xiaohongshu-article-generator' });
  if (generator.fallback || !generator.prompt.trim()) throw new Error('图文配套文案技能缺失或被禁用');
  const skillRuntime = await prepareSkillRun({ gateway, store, batchId, candidateId, purpose: 'social-card-copy', bundles: [generator], provider });
  gateway = bindGenerationSnapshot(gateway, skillRuntime.snapshotId);
  gateway = bindPipelineHarnessGateway(gateway, { store, batchId, candidateId, provider: skillRuntime.provider, generationSnapshotId: skillRuntime.snapshotId, rootRunId: rootRunId || `batch:${batchId}`, workflowRunId: workflowRunId || `social-card-copy:${batchId}:${candidateId}`, entryPoint: 'social-card-copy' });
  onProgress('正在单独生成图文标题与配套文案…');
  const facts = store.getRepositoryFactSheet(candidateId);
  const eventAnalysis = context.contentType === 'event' ? resolveEventAnalysis({ store, workspaceRoot, candidate }) : null;
  const result = await generateSocialCardCopy({
    gateway, provider: skillRuntime.provider, providerConfig: skillRuntime.providerConfig, batchId, candidateId,
    skillPrompt: generator.prompt, channelMode: context.channelMode,
    topic: candidate.hotspot_title, contentType: context.contentType,
    storyboardClass: socialStoryboardClassForMaterialType(context.contentType), factData,
    sourceUrl: factDocument.sourceUrl || factDocument.source_url || facts?.source_url || '',
    eventAnalysis: context.contentType === 'event' ? (eventAnalysis?.analysis || factData) : null,
    editorial, cardPlan: editorialPages,
    disclosure: context.contentType === 'event' ? '据公开素材整理；未核实主张必须保留边界表达' : context.contentType === 'custom' ? '体验性表述来自作者确认；建议性内容未实测' : '基于项目文档整理，未实际运行',
  });
  const copyCheck = validateSocialCardCopy(result.copy);
  if (!copyCheck.valid) throw new Error(`图文文案校验失败：${copyCheck.issues.join('；')}`);
  const copyPath = path.join(workdir, 'copy.txt');
  const publishTitlePath = path.join(workdir, 'publish-title.txt');
  const copyFingerprint = socialCardCopyFingerprint({ editorial, factPath: path.join(workdir, factFile), context, skillHash: generator.hash });
  writeFile(copyPath, formatSocialCardCopyArtifact({ publishTitle: result.publishTitle, copy: result.copy, channelMode: context.channelMode }));
  writeFile(publishTitlePath, result.publishTitle);
  writeFile(path.join(workdir, 'social-card-copy-state.json'), JSON.stringify({ schemaVersion: 1, fingerprint: copyFingerprint, updatedAt: new Date().toISOString() }, null, 2));
  store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind: '图文配套文案', name: 'copy.txt', path: copyPath, size: fs.statSync(copyPath).size, modifiedAt: fs.statSync(copyPath).mtime.toISOString() });
  store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind: context.channelMode === 'xiaohongshu' ? '小红书笔记标题' : '公众号发布标题', name: 'publish-title.txt', path: publishTitlePath, size: fs.statSync(publishTitlePath).size, modifiedAt: fs.statSync(publishTitlePath).mtime.toISOString() });
  return { publishTitle: result.publishTitle, copy: copyPath, tagCount: copyCheck.tagCount };
}

export function invalidateSocialVisualDelivery({workdir,store,batchId,candidateId}) {
  const gatePath = path.join(workdir,'ai-beautified-delivery-gate.json');
  const output = path.join(workdir,'ai-beautified-output');
  const names = ['ai-beautified.html', ...(fs.existsSync(output)
    ? fs.readdirSync(output).filter(n=>n.toLowerCase().endsWith('.png')).map(n=>path.join('ai-beautified-output',n)) : [])];
  for (const name of names) {
    const file = path.join(workdir,name);
    if (!fs.existsSync(file)) continue;
    const stat = fs.statSync(file);
    store?.upsertArtifact?.({batchId,candidateId,track:'social_cards',kind:'AI 视觉产物',name,
      path:file,size:stat.size,modifiedAt:stat.mtime.toISOString(),status:'invalidated'});
  }
  writeFile(gatePath,JSON.stringify({schemaVersion:1,status:'blocked',registered:false,reason:'新一轮视觉生成尚未通过交付检查'}));
}

export async function runSocialCardBeautify({ gateway, store, batchId, candidateId, provider, workspaceRoot, rootRunId = null, workflowRunId = null, onProgress = () => {}, onEvent = () => {}, styleBrief = '', resumeFrom = '', enableAiVisualScreenshots = ENABLE_AI_VISUAL_SCREENSHOTS, enableAiVisualDeliveryGate = ENABLE_AI_VISUAL_DELIVERY_GATE }) {
  const aiVisualScreenshotsEnabled = enableAiVisualScreenshots === true;
  const aiVisualDeliveryGateEnabled = enableAiVisualDeliveryGate === true;
  const batch = store.getBatch(batchId);
  const candidate = store.getCandidate(candidateId);
  if (!batch || !candidate) throw new Error('图文候选不存在');
  const workdir = candidateSocialCardDir(workspaceRoot, batch, candidate);
  invalidateSocialVisualDelivery({workdir,store,batchId,candidateId});
  const originalPath = path.join(workdir, 'my-design.html');
  const originalHtml = fs.existsSync(originalPath) ? fs.readFileSync(originalPath, 'utf8') : '';
  const editorial = store.getCardEditorial?.(candidateId) || {};
  const context = buildBeautifyContext({ workdir, original: originalHtml, candidate, editorial, store });
  if (!context.storyboardPageCount) throw new Error('请先生成故事板，再使用 AI 视觉生成');

  const stageRecorder = createSocialCardAiVisualStageRecorder({ workdir, batchId, candidateId });
  const factFile = factFileForContentType(context.contentType);
  const workspaceFilesBeforeCopy = ['card-plan.json', 'ai-visual-card-plan.json', factFile];
  const inputsStage = stageRecorder.start('inputs', {
    skill: 'fixed-program',
    inputArtifacts: workspaceFilesBeforeCopy,
    outputArtifact: 'social-design-scheme.json',
  });

  onProgress('准备数据库故事板、原始事实和参考排版规范…');
  let editorialPages = [];
  try { editorialPages = JSON.parse(editorial.card_plan_json || '[]'); } catch {}
  if (!Array.isArray(editorialPages) || !editorialPages.length) throw new Error('数据库故事板为空，请先重新生成故事板');
  const paradigmSelection = resolveSocialCardParadigmSelection(editorial, editorialPages);
  if (!paradigmSelection.paradigm) throw new Error(paradigmSelection.stale ? '故事板已变化，请重新选择视觉范式' : '请先在故事板后选择视觉范式');
  const sourcePlan = {
    schemaVersion: 1,
    topic: String(candidate?.angle || candidate?.thesis || ''),
    channel_mode: context.channelMode,
    content_type: context.contentType,
    pages: editorialPages,
  };
  // 故事板的权威来源是 card_editorial_sessions.card_plan_json。这里落盘只是给
  // 文件型 Agent 读取，不依赖程序化图文 Pipeline 预先生成 card-plan.json。
  writeFile(path.join(workdir, 'card-plan.json'), JSON.stringify(sourcePlan, null, 2));

  await prepareSocialVisualFacts({ workdir, contentType: context.contentType, store, workspaceRoot, candidate, gateway, provider, onProgress });
  const aiVisualPlanPath = path.join(workdir, 'ai-visual-card-plan.json');
  const aiVisualPlan = buildAiVisualCardPlan(sourcePlan);
  const rawFacts = fs.readFileSync(path.join(workdir,factFile),'utf8');
  let material = rawFacts;
  try { const facts = JSON.parse(rawFacts); material = repositoryReadmesMarkdown(facts) || facts.readme?.markdown || facts.readme || rawFacts; } catch { /* Markdown fact sheet */ }
  aiVisualPlan.readingPlan = editorialPlan(editorialPages,typeof material === 'string' ? material : JSON.stringify(material));
  writeFile(aiVisualPlanPath, JSON.stringify(aiVisualPlan, null, 2));
  const htmlPath = path.join(workdir, SOCIAL_CARD_BEAUTIFY_HTML);
  const outputDir = path.join(workdir, SOCIAL_CARD_BEAUTIFY_OUTPUT);
  // 重试是新一轮生成，需要清理旧产物；恢复必须保留文档写入会话和已有
  // HTML，才能从 checkpoint 的下一步继续追加。
  const resuming = Boolean(String(resumeFrom || '').trim());

  const resources = new Map();
  registerProjectResource(resources, workdir);
  const registry = await getToolRegistry();
  const baseCatalog = applyCatalogSchemas(
    buildConversationToolCatalog({ registry, entryCapabilities: [SOCIAL_CARD_PROJECT_READ_CAPABILITY] }),
    [SOCIAL_CARD_PROJECT_READ_CAPABILITY],
    workspaceRoot,
  );
  const catalog = [...baseCatalog.filter((item) => item.capability === SOCIAL_CARD_PROJECT_READ_CAPABILITY), aiVisualDocumentWriteCatalogItem(registry)];
  const visualSkillBundle = loadSkillBundle({ workspaceRoot, skillName: AI_VISUAL_SKILL_NAME });
  const copySkillBundle = loadSkillBundle({ workspaceRoot, skillName: 'xiaohongshu-article-generator' });
  if (visualSkillBundle.fallback || !visualSkillBundle.prompt.trim()) throw new Error(`技能缺失或被禁用：skills/${AI_VISUAL_SKILL_NAME}/SKILL.md 无法加载`);
  const missingVisualReferences = AI_VISUAL_BUNDLED_REFERENCE_FILES.filter((referenceName) => !hasBundledVisualReference(visualSkillBundle, referenceName));
  if (missingVisualReferences.length) throw new Error(`AI 视觉生成缺少技能内置参考：${missingVisualReferences.join('、')}`);
  if (copySkillBundle.fallback || !copySkillBundle.prompt.trim()) throw new Error('技能缺失或被禁用：skills/xiaohongshu-article-generator/SKILL.md 无法加载');
  const skillRuntime = await prepareSkillRun({
    gateway,
    store,
    batchId,
    candidateId,
    purpose: 'social-card-ai-visual',
    bundles: [visualSkillBundle, copySkillBundle],
    provider,
    selection: {
      entryPoint: 'social-card-ai-visual',
      stages: { copy: 'xiaohongshu-article-generator', generation: AI_VISUAL_SKILL_NAME, screenshots: 'fixed-program' },
    },
  });
  gateway = bindGenerationSnapshot(gateway, skillRuntime.snapshotId);
  provider = skillRuntime.provider;
  const providerId = provider || gateway.config?.defaultProvider || '';
  const providerMaxOutputTokens = Number(skillRuntime.providerConfig?.maxOutputTokens || skillRuntime.providerConfig?.provider?.maxOutputTokens) || 8192;
  const resolvedModel = skillRuntime.providerConfig?.model || skillRuntime.providerConfig?.provider?.model || '';
  const skillManifest = writeSocialCardAiVisualSkillManifest({ workdir, runtime: skillRuntime, bundles: skillRuntime.bundles, catalog });
  const referenceText = visualSkillBundle.files
    .filter((file) => AI_VISUAL_BUNDLED_REFERENCE_FILES.includes(path.basename(String(file))))
    .map((file) => `## ${path.basename(file)}\n\n${fs.readFileSync(file, 'utf8')}`)
    .join('\n\n');
  let designScheme;
  const schemeJsonPath = path.join(workdir, 'social-design-scheme.json');
  const schemeMarkdownPath = path.join(workdir, 'social-design-scheme.md');
  const createDesignScheme = () => generateSocialCardDesignScheme({
    visualPlan:aiVisualPlan.readingPlan,
    gateway, store, provider, batchId, candidateId, workdir,
    title: candidate.hotspot_title || context.topic,
    channelMode: context.channelMode,
    contentType: context.contentType,
    pages: editorialPages,
    paradigm: paradigmSelection.paradigm,
    references: referenceText,
    styleBrief,
    log: onProgress,
  });
  if (resuming) {
    const previousScheme = readJsonFile(schemeJsonPath, null);
    if (!previousScheme?.audit?.valid || previousScheme.title !== (candidate.hotspot_title || context.topic)
      || previousScheme.channelMode !== context.channelMode || previousScheme.input?.pageCount !== editorialPages.length) {
      throw new Error('AI 视觉恢复找不到与当前故事板匹配的设计方案，请重新生成图文');
    }
    designScheme = previousScheme.schemaVersion === 5 && previousScheme.designScheme?.schemaVersion === 5 && previousScheme.designScheme?.paradigmId === paradigmSelection.id
      ? { ...previousScheme, markdown: fs.existsSync(schemeMarkdownPath) ? fs.readFileSync(schemeMarkdownPath, 'utf8') : '' }
      : await createDesignScheme();
  } else {
    fs.rmSync(schemeJsonPath, { force: true });
    fs.rmSync(schemeMarkdownPath, { force: true });
    designScheme = await createDesignScheme();
  }
  const baseline = writeSocialCardAiVisualBaseline({
    workdir, candidateId, batchId,
    contentType: context.contentType,
    channelMode: context.channelMode,
    designSchemeId: designScheme.id,
    requiredPageCount: context.requiredPageCount,
    storyboardPageCount: context.storyboardPageCount,
  });
  store.upsertArtifact?.({
    batchId, candidateId, track: 'social_cards', kind: 'AI 视觉基线',
    name: 'ai-visual-baseline.json', path: baseline.path,
    size: fs.statSync(baseline.path).size,
    modifiedAt: fs.statSync(baseline.path).mtime.toISOString(),
  });
  inputsStage.finish({
    outputArtifact: 'social-design-scheme.json',
    detail: `已生成本篇视觉方案，并冻结 ${skillRuntime.snapshotId || '当前运行'} 的技能、模型和工具快照`,
    metadata: { snapshotId: skillRuntime.snapshotId, provider, model: resolvedModel, skillManifest: skillManifest.path, contentPlan: aiVisualPlanPath },
  });
  const copyStage = stageRecorder.start('copy', {
    skill: 'xiaohongshu-article-generator',
    inputArtifacts: ['card-plan.json', factFile],
    outputArtifact: 'copy.txt',
  });
  const copyPath = path.join(workdir, 'copy.txt');
  const publishTitlePath = path.join(workdir, 'publish-title.txt');
  const copyStatePath = path.join(workdir, 'social-card-copy-state.json');
  const copyFingerprint = socialCardCopyFingerprint({ editorial, factPath: path.join(workdir, factFile), context, skillHash: copySkillBundle.hash });
  try {
    if (fs.existsSync(copyPath) && fs.existsSync(publishTitlePath)
      && fs.readFileSync(publishTitlePath, 'utf8').trim() && validateSocialCardCopy(fs.readFileSync(copyPath, 'utf8')).valid
      && readJsonFile(copyStatePath, {})?.fingerprint === copyFingerprint) {
      copyStage.finish({ outputArtifact: 'copy.txt', detail: '复用已验证的标题与配套文案', metadata: { reused: true } });
      store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind: '图文配套文案', name: 'copy.txt', path: copyPath, size: fs.statSync(copyPath).size, modifiedAt: fs.statSync(copyPath).mtime.toISOString() });
      store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind: '公众号发布标题', name: 'publish-title.txt', path: publishTitlePath, size: fs.statSync(publishTitlePath).size, modifiedAt: fs.statSync(publishTitlePath).mtime.toISOString() });
    } else {
    const factDocument = readJsonFile(path.join(workdir, factFile), {});
    const factData = context.contentType === 'event' ? (factDocument.analysis || factDocument) : (factDocument.data || factDocument);
    const copyResult = await generateSocialCardCopy({
      gateway,
      provider,
      providerConfig: skillRuntime.providerConfig,
      batchId,
      candidateId,
      skillPrompt: skillRuntime.bundles.find((bundle) => bundle.skillName === 'xiaohongshu-article-generator')?.prompt || copySkillBundle.prompt,
      channelMode: context.channelMode,
      topic: candidate.hotspot_title,
      contentType: context.contentType,
      storyboardClass: socialStoryboardClassForMaterialType(context.contentType),
      factData,
      sourceUrl: factDocument.sourceUrl || factDocument.source_url || '',
      eventAnalysis: context.contentType === 'event' ? factData : null,
      editorial,
      cardPlan: editorialPages,
      disclosure: context.contentType === 'event' ? '据公开素材整理；未核实主张必须保留边界表达' : context.contentType === 'custom' ? '体验性表述来自作者确认；建议性内容未实测' : '基于项目文档整理，未实际运行',
    });
    if (!copyResult.publishTitle) throw new Error('配套文案缺少公众号发布标题，请重新生成文案');
    const copyCheck = validateSocialCardCopy(copyResult.copy);
    if (!copyCheck.valid) throw new Error(`配套文案门禁未通过：${copyCheck.issues.join('；')}`);
    writeFile(copyPath, formatSocialCardCopyArtifact({ publishTitle:copyResult.publishTitle, copy:copyResult.copy, channelMode:context.channelMode }));
    writeFile(publishTitlePath, copyResult.publishTitle);
    writeFile(copyStatePath, JSON.stringify({ schemaVersion: 1, fingerprint: copyFingerprint, updatedAt: new Date().toISOString() }, null, 2));
    copyStage.finish({
      outputArtifact: 'copy.txt',
      detail: `已生成公众号发布标题和配套文案（${copyCheck.tagCount} 个话题标签）`,
      metadata: { purpose: 'social-card-copy', tagCount: copyCheck.tagCount },
    });
    store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind: '图文配套文案', name: 'copy.txt', path: copyPath, size: fs.statSync(copyPath).size, modifiedAt: fs.statSync(copyPath).mtime.toISOString() });
    store.upsertArtifact?.({ batchId, candidateId, track: 'social_cards', kind: '公众号发布标题', name: 'publish-title.txt', path: publishTitlePath, size: fs.statSync(publishTitlePath).size, modifiedAt: fs.statSync(publishTitlePath).mtime.toISOString() });
    }
  } catch (error) {
    copyStage.fail(error);
    throw error;
  }
  if (!resuming) {
    fs.rmSync(outputDir, { recursive: true, force: true });
    for (const staleReport of [path.join(workdir, SOCIAL_CARD_BEAUTIFY_REPORT), path.join(workdir, SOCIAL_CARD_BEAUTIFY_DELIVERY_GATE), path.join(workdir, SOCIAL_CARD_BEAUTIFY_PAGE_AUDITS)]) {
      fs.rmSync(staleReport, { force: true });
    }
    writeFile(htmlPath, aiHtmlScaffold(context));
  }
  const workspaceFiles = canonicalAiVisualWorkspaceFiles(factFile);
  // 文案生成完成后再构造 render_request，确保模型首条消息与实际读取清单完全一致。
  const renderRequest = buildAiRenderRequest(context, { workspaceResourceId: 'project:current', workspaceFiles });
  const generationCatalog = catalog;
  const resolveAiArguments = async (args,request) => {
    if (request.capability !== AI_VISUAL_DOCUMENT_WRITE) return resolveResourceArguments(args,request,{resources,workspaceRoot});
    const {operation,content,expectedRevision,requestId} = args;
    if (!['begin','append','finish','abort'].includes(operation)) throw new Error('生成阶段只允许分块写入整份文档');
    if (operation === 'finish') {
      const structure = auditSocialCardHtmlGroup({htmlPath,expectedPageCount:editorialPages.length});
      if (!structure.valid) throw new Error(structure.issues[0].message);
    }
    return {operation,...(content!=null?{content}:{}),...(expectedRevision!=null?{expectedRevision}:{}),
      ...(operation==='append'?{requestId:requestId || request.requestId}:{}),
      path:htmlPath,sessionId:documentWriteSessionId,requirePageAnchors:true};
  };
  const generationSystem = `${buildAiVisualSkillPrompt({ workspaceRoot, requiredPageCount: context.requiredPageCount, styleBrief, skillBundle: skillRuntime.bundles.find((bundle) => bundle.skillName === AI_VISUAL_SKILL_NAME) || visualSkillBundle })}${buildAiVisualGenerationBrief({ context, workspaceFiles, styleBrief })}\n\n当前可用工具目录：${JSON.stringify(generationCatalog)}`;
  const generationStage = stageRecorder.start('generation', {
    skill: AI_VISUAL_SKILL_NAME,
    inputArtifacts: workspaceFiles,
    outputArtifact: SOCIAL_CARD_BEAUTIFY_HTML,
    metadata: { agentEntryPoint: 'social-card-ai-visual-generation', auditToolsVisible:false },
  });
  let generationAgent;
  const existingSessionId = resuming ? findActiveDocumentWriteSessionId(htmlPath) : '';
  if (resuming && !existingSessionId && fs.existsSync(htmlPath) && fs.statSync(htmlPath).size > 0) {
    throw new Error('AI 视觉恢复找不到原有文档写入会话，无法安全继续；请使用重试重新生成');
  }
  const documentWriteSessionId = existingSessionId || createAiVisualDocumentWriteSessionId(batchId, candidateId);
  try {
    generationAgent = await runSocialCardAiVisualGenerationAgent({
      gateway,
      store,
      batchId,
      candidateId,
      provider,
      registry,
      catalog: generationCatalog,
      agentSystem: generationSystem,
      renderRequest,
      workspaceFiles,
      requiredPageCount: context.requiredPageCount,
      getPageCount: () => htmlPageCount(fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : ''),
      documentWriteSessionId,
      resumeFrom: resuming ? String(resumeFrom) : '',
      resolveArguments: resolveAiArguments,
      sanitizeToolResult: (toolResult, request) => sanitizeCapabilityResult(toolResult, request),
      toolContext: {
        batchId, candidateId, rootRunId, workflowRunId, stageId: 'social-card-ai-visual-generation', skillId: AI_VISUAL_SKILL_NAME,
        provider: providerId, workspaceRoot, allowedRoots: [workdir],
        allowedCapabilities:[SOCIAL_CARD_PROJECT_READ_CAPABILITY,AI_VISUAL_DOCUMENT_WRITE],
      },
      maxOutputTokens:providerMaxOutputTokens,
      onProgress,onEvent,
    });
    const generatedHtml = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
    const generatedPageCount = htmlPageCount(generatedHtml);
    const generationCheck = validateAiVisualGenerationCompletion({
      agent: generationAgent,
      generatedPageCount,
      requiredPageCount: context.requiredPageCount,
    });
    if (!generationCheck.valid) {
      const error = new Error(`AI 视觉生成未完成：${generationCheck.issues.join('；')}。未进入截图阶段。`);
      generationStage.fail(error, {
        detail: error.message,
        metadata: {
          agentRunId: generationAgent?.agentRunId || null,
          agentType: generationAgent?.type || null,
          modelSteps: generationAgent?.modelSteps || 0,
          toolCalls: generationAgent?.toolCalls || 0,
          pageCount: generatedPageCount,
          documentFinished: generationAgent?.documentFinished === true,
          visualAudit: generationAgent?.visualAudit || null,
        },
      });
      throw error;
    }
    generationStage.finish({
      status: 'completed',
      detail: `已独立写入 ${generatedPageCount}/${context.requiredPageCount} 页`,
      metadata: {
        agentRunId: generationAgent.agentRunId || null,
        agentType: generationAgent.type || null,
        modelSteps: generationAgent.modelSteps || 0,
        toolCalls: generationAgent.toolCalls || 0,
        pageCount: generatedPageCount,
        documentFinished: generationAgent.documentFinished === true,
        visualAudit: generationAgent.visualAudit || null,
      },
    });
  } catch (error) {
    generationStage.fail(error);
    throw error;
  }
  return auditAndDeliverSocialCards({
    expectedParadigmId: paradigmSelection.id,
    gateway, stories:editorialPages,
    workspaceRoot,
    workdir,
    htmlPath,
    outputDir,
    deliveryGatePath: path.join(workdir, SOCIAL_CARD_BEAUTIFY_DELIVERY_GATE),
    copyPath,
    context,
    stageRecorder,
    generationAgent,
    designScheme,
    resuming,
    existingSessionId,
    lastModelResult: generationAgent.lastModelResult || null,
    resolvedModel,
    provider,
    styleBrief,
    batchId,
    candidateId,
    store,
    skillManifest,
    onProgress,
    enableScreenshots: aiVisualScreenshotsEnabled,
    enableDeliveryGate: aiVisualDeliveryGateEnabled,
  });

}
