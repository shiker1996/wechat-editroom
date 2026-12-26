import fs from 'node:fs';
import path from 'node:path';
import { batchArticlesDir, candidateSocialCardDir } from '../../../platform/core/workspace-paths.mjs';
import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { parseModelJson } from '../../../platform/llm/model-json.mjs';
import { bindGenerationSnapshot, createRequestHarnessGateway, prepareSkillRun } from '../../../platform/skills/pipeline-runtime.mjs';
import { resolveSocialCardStageSkills } from '../../../platform/skills/entry-routing.mjs';
import {
  SOCIAL_CARD_LAYOUTS, runSocialCardBeautify, buildSocialCardFactEnvelope, buildSocialCardStoryboardSystemPrompt,
  toLegacySocialCardPromptInput, evaluateCustomCardGate, customFactMarkdown, customSourceUrl,
  normalizeCardComposition, createSocialCardStructureSnapshot, getSocialCardTemplateCapabilities,
  validateSocialCardTemplateCompatibility,
} from '../../social-cards/index.mjs';
import { normalizeSocialCardPageTitle } from '../../social-cards/rendering/social-card-title.mjs';
import { socialCardPageBudget, socialCardPageBudgetMessage } from '../../social-cards/rendering/social-card-page-budget.mjs';
import { getSocialCardVisualParadigm, socialCardStoryboardFingerprint } from '../../../shared/domain/social-card-visual-paradigms.mjs';

const MANIFEST_FILE = 'brief-social-manifest.json';
export const MORNING_BRIEF_PARADIGM_ID = 'daily-brief';
export const MORNING_BRIEF_STORYBOARD_SKILL = 'morning-brief-storyboard';
export const MORNING_BRIEF_STYLE_BRIEF = '每日早报系列：编辑式晨报视觉，信息清楚、节奏明快。硬性几何约束：375×667 竖版单页，正文只使用单列安全区——.page 已经包含左右各 16px 内边距，可用内容宽度只有 343px；任何正文容器、内容栈、卡片、表格、网格的 left + width 必须 ≤ 343px，建议使用 width:100%; margin-left:0; box-sizing:border-box。禁止 --stack-left:44px + --stack-w:315px 等固定宽度加左边距超出 343px 的写法，禁止负边距、100vw 或并排多列超出安全区。装饰（轨道、网格、印章、色块）只能贴边或置于背景层，不得压住正文；不要为每页重复同一种左侧轨道布局，每页根据内容变化构图和背景明暗。正文至少 14px，注释至少 12px。';
const ENTRY_POINT = 'social-custom';
const CANDIDATE_OUTPUT_MODE = 'wechat-custom-cards';
const CONTENT_TYPE = 'custom';

function clipChars(value, max) {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

function textOf(value) {
  if (typeof value === 'string') return value.trim();
  return String(value?.claim || value?.statement || value?.fact || value?.text || '').trim();
}

function readText(filePath) {
  try { return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : ''; } catch { return ''; }
}

function readJson(filePath, fallback = null) {
  try { return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : fallback; } catch { return fallback; }
}

export function dailySocialDir(workspaceRoot, batch) {
  return path.join(batchArticlesDir(workspaceRoot, batch), 'daily', 'social');
}

export function readDailySocialManifest(workspaceRoot, batch) {
  try {
    const file = path.join(dailySocialDir(workspaceRoot, batch), MANIFEST_FILE);
    if (!fs.existsSync(file)) return null;
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    return manifest && manifest.kind === 'social-cards' && Number(manifest.candidateId) > 0 && Array.isArray(manifest.images) ? manifest : null;
  } catch { return null; }
}

/**
 * 把所选热点雷达事件转换成现有图文链路使用的事实基座：
 * 进度仍是“自定义图文”的 social_card_fact_base，但内容类型为 morning_brief，
 * 供 morning-brief-storyboard 技能与 evaluateCustomCardGate 识别。
 */
export function buildMorningBriefFact(newsItems = [], { focus = null, range = null, date = '' } = {}) {
  const events = (Array.isArray(newsItems) ? newsItems : []).map((item) => ({
    event_id: String(item.event_id || ''),
    title: String(item.title || ''),
    conclusion: String(item.conclusion || ''),
    background: String(item.background || ''),
    key_facts: (Array.isArray(item.key_facts) ? item.key_facts : []).map(textOf).filter(Boolean),
    uncertainties: (Array.isArray(item.uncertainties) ? item.uncertainties : []).map(textOf).filter(Boolean),
    sources: (Array.isArray(item.sources) ? item.sources : []).slice(0, 4).map((source) => ({ title: source.title || '', source: source.source || '', url: source.url || '', time: source.time || '' })),
    category: String(item.category || ''),
    event_time: String(item.event_time || ''),
    heat_score: Number.isFinite(Number(item.heat_score)) ? Number(item.heat_score) : null,
  })).filter((event) => event.event_id && event.title);
  const points = [];
  const seen = new Set();
  const addPoint = (text, event) => {
    const clean = clipChars(text, 160);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    points.push({ text: clean, source_level: 'user_material', source_url: (event.sources || [])[0]?.url || '' });
  };
  for (const event of events) {
    addPoint(event.conclusion, event);
    for (const fact of event.key_facts.slice(0, 2)) addPoint(fact, event);
  }
  if (points.length < 3) {
    for (const event of events) addPoint(event.title, event);
  }
  if (points.length < 3) addPoint(`本次早报共选入 ${events.length} 个热点事件，均来自热点雷达事件卡。`, events[0]);
  const labels = (focus?.labels || []).map((item) => String(item || '').trim()).filter(Boolean).slice(0, 3);
  const thesis = labels.length ? `今日主线：${labels.join('、')}` : `${date} 热点雷达早报`;
  return {
    kind: 'custom',
    content_type: 'morning_brief',
    content_type_label: '每日早报',
    topic: `每日早报｜${date}`,
    audience: '关注科技与商业动态的公众号读者',
    scenario: range?.label || '',
    thesis,
    points: points.slice(0, 12),
    has_user_material_context: true,
    steps: [],
    items: events.map((event) => clipChars(event.title, 80)),
    materials: [],
    limitations: '仅基于所选热点雷达事件卡与公开来源整理；未核实信息保留边界，不推断原因、责任或结果。',
    expected_pages: 5,
    built_at: new Date().toISOString(),
    morning_brief: {
      date, range: range ? { from: range.from, to: range.to, label: range.label || '', preset: range.preset || '' } : null,
      focus: focus || null, event_count: events.length, events,
    },
  };
}

export function morningBriefEditorialDefaults({ focus = null } = {}) {
  const labels = (focus?.labels || []).map((item) => String(item || '').trim()).filter(Boolean).slice(0, 3);
  return {
    target_reader: '关注科技与商业动态的公众号读者',
    pain_point: '信息碎片化，想快速看懂今天值得关注的几件事',
    tool_positioning: '每日早报图文',
    must_highlight: labels.length ? `今日主线：${labels.join('、')}` : '今日热点主线与关键变化',
    must_disclose: '本期依据所选热点雷达事件卡与公开来源整理；未核实信息已在卡片中标注，不构成投资、采购或使用建议。',
    forbidden_claims: '不得编造事实、数字、引语、来源或因果；不得把未核实信息写成结论；不得使用“据爆料”等模糊归因。',
    getting_started: '',
    output_mode: CANDIDATE_OUTPUT_MODE,
    recommended_pages: 5,
  };
}

const INSTRUCTION_PATTERNS = [/^让读者(?:一眼)?知道/, /^让读者/, /^读者(?:能|会|可以|理解|了解|知道)/, /^本页(?:旨在|希望|要|应该|目的(?:是|为))?/, /^这一页(?:旨在|希望|要|应该|目的(?:是|为))?/, /^本卡(?:旨在|希望|要|应该|目的(?:是|为))?/, /^本章节(?:旨在|希望|要|应该|目的(?:是|为))?/, /^请/];

function cleanText(value) {
  if (typeof value !== 'string') return value;
  let text = value.trim();
  for (const pattern of INSTRUCTION_PATTERNS) text = text.replace(pattern, '').trim();
  return text.replace(/^[，。；、:：\s]+/g, '').trim();
}

/** 使用与现有图文入口相同的归一化与模板兼容性逻辑处理早报故事板。 */
export function normalizeMorningBriefStoryboard(parsed = {}, { seed = 'morning-brief' } = {}) {
  const pages = Array.isArray(parsed?.card_plan) ? parsed.card_plan : [];
  return pages.map((page, pageIndex) => {
    const smart = normalizeCardComposition(page, { pageIndex, seed });
    const kind = String(page.kind || '').trim() || (smart.role === 'cover' ? 'cover' : smart.role === 'ending' ? 'ending' : 'highlight');
    return {
      ...page,
      kind,
      role: smart.role,
      composition: smart.composition,
      layout_style: SOCIAL_CARD_LAYOUTS.includes(page.layout_style) ? page.layout_style : 'auto',
      title: normalizeSocialCardPageTitle(cleanText(page.title), { kind }),
      goal: cleanText(page.goal),
      evidence: (Array.isArray(page.evidence) ? page.evidence : []).map(cleanText),
      content_blocks: (Array.isArray(page.content_blocks) ? page.content_blocks : []).map((block) => ({ ...block, title: cleanText(block.title), content: cleanText(block.content) })),
    };
  });
}

function createMorningBriefCandidate({ store, batch, newsItems, focus, date }) {
  const firstSource = newsItems.flatMap((item) => item.sources || [])[0] || null;
  const sourceUrls = [...new Set(newsItems.flatMap((item) => (item.sources || []).map((source) => source.url)).filter(Boolean))].slice(0, 12);
  const title = `每日早报｜${date}`;
  const hotspot = store.addManualHotspot(batch.id, {
    title, url: firstSource?.url || null, materialUrls: sourceUrls,
    notes: `每日早报图文 · ${date} · 由热点雷达所选 ${newsItems.length} 个事件生成`,
    researchEligible: false,
  });
  if (!hotspot) throw new Error('每日早报图文候选创建失败：热点写入失败');
  store.addCandidates(batch.id, [hotspot.id], { tracks: ['social_cards'] });
  const candidate = store.listCandidates(batch.id, 'social_cards').find((item) => Number(item.hotspot_id) === Number(hotspot.id));
  if (!candidate) throw new Error('每日早报图文候选创建失败');
  store.updateCandidate(candidate.id, {
    angle: focus?.labels?.length ? `今日主线：${focus.labels.slice(0, 3).join('、')}` : `${date} 热点雷达早报`,
    thesis: focus?.labels?.length ? `今天值得先看的主线：${focus.labels.slice(0, 3).join('、')}` : '快速看懂今天的热点事件与边界',
    material_type: 'morning_brief',
  });
  store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'pooled', pool_role: '每日早报图文', output_mode: CANDIDATE_OUTPUT_MODE });
  return store.getCandidate(candidate.id);
}

export async function runDailySocialPipeline({ gateway, store, batchId, provider, workspaceRoot, sourceEvents = [], sourceFocus = null, sourceRange = null, focuses = [], rootRunId = null, workflowRunId = null, onProgress = () => {} }) {
  const batch = store.getBatch(batchId);
  if (!batch) throw new Error('批次不存在');
  const events = Array.isArray(sourceEvents) ? sourceEvents : [];
  if (events.length < 2) throw new Error('早报图文至少需要 2 个热点事件');
  const date = batch.batch_date;
  const defaults = morningBriefEditorialDefaults({ focus: sourceFocus });
  onProgress('早报图文 1/6 创建早报图文候选与事件事实基座');
  const candidate = createMorningBriefCandidate({ store, batch, newsItems: events, focus: sourceFocus, date });
  const workdir = candidateSocialCardDir(workspaceRoot, batch, candidate);
  fs.mkdirSync(workdir, { recursive: true });
  const fact = buildMorningBriefFact(events, { focus: sourceFocus, range: sourceRange, date });
  const factSheet = store.saveRepositoryFactSheet(candidate.id, {
    repository: '', sourceUrl: customSourceUrl(candidate.id), status: 'ok', data: fact, checkedAt: fact.built_at,
  });
  const factJsonPath = path.join(workdir, 'custom-fact-sheet.json');
  const factMdPath = path.join(workdir, 'fact-sheet.md');
  fs.writeFileSync(factJsonPath, JSON.stringify(fact, null, 2), 'utf8');
  fs.writeFileSync(factMdPath, customFactMarkdown(fact), 'utf8');
  store.upsertArtifact({ batchId, candidateId: candidate.id, track: 'social_cards', kind: '早报图文事实基座', name: 'custom-fact-sheet.json', path: factJsonPath, size: fs.statSync(factJsonPath).size, modifiedAt: fs.statSync(factJsonPath).mtime.toISOString() });
  store.upsertArtifact({ batchId, candidateId: candidate.id, track: 'social_cards', kind: '图文事实清单', name: 'fact-sheet.md', path: factMdPath, size: fs.statSync(factMdPath).size, modifiedAt: fs.statSync(factMdPath).mtime.toISOString() });
  store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'storyboard', output_mode: CANDIDATE_OUTPUT_MODE });
  const current = store.getCardEditorial(candidate.id);
  store.saveCardEditorial(candidate.id, {
    ...current,
    output_mode: CANDIDATE_OUTPUT_MODE,
    target_reader: defaults.target_reader,
    pain_point: defaults.pain_point,
    tool_positioning: defaults.tool_positioning,
    must_highlight: defaults.must_highlight,
    must_disclose: defaults.must_disclose,
    forbidden_claims: defaults.forbidden_claims,
    recommended_pages: 5,
    card_plan_json: '[]',
    visual_paradigm_json: '{}',
    status: 'DISCUSS',
  });

  onProgress('早报图文 2/6 使用 morning-brief-storyboard 故事板技能规划早报故事板');
  const requestedProvider = provider || gateway?.config?.defaultProvider || null;
  const stageSelections = await resolveSocialCardStageSkills({
    workspaceRoot, entryPoint: ENTRY_POINT, contentType: 'morning_brief',
    recommendedSkillId: MORNING_BRIEF_STORYBOARD_SKILL, requested: {},
  });
  const storyboardSelection = stageSelections.storyboard;
  if (!storyboardSelection?.selectedSkill) throw new Error('早报故事板技能不可用');
  const socialSkill = loadSkillBundle({ workspaceRoot, skillName: storyboardSelection.selectedSkill });
  if (socialSkill.fallback) throw new Error('早报故事板技能缺失或被禁用');
  const channelMode = 'wechat';
  const capabilities = getSocialCardTemplateCapabilities({ channelMode, contentType: CONTENT_TYPE });
  const storyboardSystem = buildSocialCardStoryboardSystemPrompt({
    workspaceRoot, resourceRoot: process.env.WORKBENCH_RESOURCE_ROOT || workspaceRoot,
    skillId: storyboardSelection.selectedSkill, skillPrompt: socialSkill.prompt,
    contentType: CONTENT_TYPE, channelMode, templateCapabilities: capabilities,
  });
  const harness = createRequestHarnessGateway({
    gateway, store, entryPoint: 'daily-morning-brief', skillId: storyboardSelection.selectedSkill,
    provider: requestedProvider, batchId, candidateId: candidate.id, stageId: 'daily-morning-brief-storyboard',
  });
  const harnessGateway = harness.gateway;
  let parsed;
  try {
    const skillRuntime = await prepareSkillRun({
      gateway: harnessGateway, store, batchId, candidateId: candidate.id,
      purpose: 'social-card-editorial-morning-brief', bundles: [{ ...socialSkill, prompt: storyboardSystem, hash: '' }],
      provider: requestedProvider,
      selection: {
        requestedSkill: storyboardSelection.requestedSkill, selectedSkill: storyboardSelection.selectedSkill,
        selectionSource: storyboardSelection.selectionSource, entryPoint: ENTRY_POINT,
        contentType: 'morning_brief', stages: stageSelections,
      },
    });
    const selectedProvider = skillRuntime.provider;
    const providerConfig = skillRuntime.providerConfig || {};
    const factEnvelope = buildSocialCardFactEnvelope({
      contentType: CONTENT_TYPE, channelMode, topic: candidate.hotspot_title,
      facts: fact, eventAnalysis: null, outputMode: CANDIDATE_OUTPUT_MODE,
    });
    const result = await bindGenerationSnapshot(harnessGateway, skillRuntime.snapshotId).complete({
      provider: selectedProvider, purpose: 'social-card-editorial-morning-brief', batchId, candidateId: candidate.id,
      jsonMode: true, maxOutputTokens: Math.min(6000, Number(providerConfig.maxOutputTokens) || 6000),
      messages: [
        { role: 'system', protected: true, content: storyboardSystem },
        { role: 'user', protected: true, content: JSON.stringify(toLegacySocialCardPromptInput(factEnvelope)) },
      ],
    });
    parsed = parseModelJson(result, { store, label: '每日早报图文故事板' });
    harness.finish('completed');
  } catch (error) {
    harness.finish('failed', error.message);
    throw new Error(`早报故事板生成失败：${error.message}`);
  }

  onProgress('早报图文 3/6 校验早报故事板、门禁并固定 daily-brief 视觉范式');
  const rawCardPlan = Array.isArray(parsed?.card_plan) ? parsed.card_plan : [];
  if (rawCardPlan.length < 4) throw new Error(`早报故事板页数不足：至少 4 页，实际 ${rawCardPlan.length} 页`);
  const pageBudget = socialCardPageBudget(CONTENT_TYPE);
  const budgetError = socialCardPageBudgetMessage(rawCardPlan.length, CONTENT_TYPE);
  if (budgetError) throw new Error(`早报故事板超过页数安全上限：${budgetError}`);
  const cardPlan = normalizeMorningBriefStoryboard(parsed, { seed: `${batch.id}|${candidate.id}` });
  const asText = (value, fallback = '') => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
  const recommendedPages = Math.max(4, Math.min(pageBudget.absolute, Number(parsed?.recommended_pages) || cardPlan.length || 6));
  const structureSnapshot = createSocialCardStructureSnapshot({ channelMode, contentType: CONTENT_TYPE });
  let editorial = store.saveCardEditorial(candidate.id, {
    ...store.getCardEditorial(candidate.id),
    target_reader: asText(parsed?.target_reader, defaults.target_reader),
    pain_point: asText(parsed?.pain_point, defaults.pain_point),
    tool_positioning: asText(parsed?.tool_positioning, defaults.tool_positioning),
    must_highlight: asText(parsed?.must_highlight, defaults.must_highlight),
    must_disclose: asText(parsed?.must_disclose, defaults.must_disclose),
    getting_started: asText(parsed?.getting_started, ''),
    forbidden_claims: asText(parsed?.forbidden_claims, defaults.forbidden_claims),
    recommended_pages: recommendedPages,
    card_plan_json: JSON.stringify(cardPlan),
    storyboard_structure_snapshot_json: JSON.stringify(structureSnapshot),
    output_mode: CANDIDATE_OUTPUT_MODE,
    status: 'DISCUSS',
  });
  const gate = evaluateCustomCardGate(candidate, factSheet, editorial);
  if (!gate.ready) throw new Error(`早报故事板门禁未通过：${gate.issues.join('；')}`);
  const templateCompatibility = validateSocialCardTemplateCompatibility(cardPlan, { channelMode, contentType: CONTENT_TYPE });
  const paradigm = getSocialCardVisualParadigm(MORNING_BRIEF_PARADIGM_ID);
  if (!paradigm) throw new Error(`固定视觉范式缺失：${MORNING_BRIEF_PARADIGM_ID}`);
  const visualParadigm = { id: paradigm.id, storyboardFingerprint: socialCardStoryboardFingerprint(cardPlan), selectedAt: new Date().toISOString() };
  editorial = store.saveCardEditorial(candidate.id, { ...editorial, visual_paradigm_json: JSON.stringify(visualParadigm), status: 'LOCKED' });
  store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'locked', locked_at: new Date().toISOString(), output_mode: CANDIDATE_OUTPUT_MODE });

  onProgress(`早报图文 4/6 沿用现有 AI 视觉图文生成：${cardPlan.length} 页故事板 · 固定范式 daily-brief`);
  const beautify = await runSocialCardBeautify({
    gateway, store, batchId, candidateId: candidate.id, provider: requestedProvider, workspaceRoot,
    rootRunId, workflowRunId, styleBrief: MORNING_BRIEF_STYLE_BRIEF,
    onProgress: (message) => onProgress(`早报图文 · ${message}`),
  });
  const imageNames = (beautify.images || []).filter(Boolean);
  if (!imageNames.length) throw new Error('早报图文未生成可交付的 AI 视觉 PNG');
  const copy = readText(path.join(workdir, 'copy.txt'));
  const publishTitle = readText(path.join(workdir, 'publish-title.txt')).trim();
  if (!copy.trim()) throw new Error('早报图文未生成发布文案 copy.txt');
  const designScheme = readJson(path.join(workdir, 'social-design-scheme.json'), null);
  const cardPlanOnDisk = readJson(path.join(workdir, 'card-plan.json'), null);
  const manifest = {
    kind: 'social-cards',
    outputKind: 'social',
    candidateId: candidate.id,
    candidateCode: candidate.candidate_id,
    title: publishTitle || candidate.hotspot_title || `每日早报｜${date}`,
    publishTitle: publishTitle || candidate.hotspot_title || `每日早报｜${date}`,
    publishTitleLabel: '公众号发布标题',
    copy,
    images: imageNames.map((name, index) => ({ name, index: index + 1 })),
    pageCount: imageNames.length,
    imageDir: 'ai-beautified-output',
    html: 'ai-beautified.html',
    paradigm: { id: paradigm.id, name: paradigm.name },
    storyboard: cardPlan.map((page, index) => ({ page: index + 1, kind: page.kind, role: page.role, title: page.title, goal: page.goal || '', layoutStyle: page.layout_style || 'auto' })),
    designScheme: designScheme ? { id: designScheme.id || '', paradigmId: designScheme.paradigmId || designScheme.designScheme?.paradigmId || MORNING_BRIEF_PARADIGM_ID, visualDirection: designScheme.designScheme?.visualDirection || designScheme.visualDirection || '' } : null,
    templateCompatibility,
    source: 'radar',
    range: sourceRange,
    eventIds: events.map((event) => event.event_id),
    focuses,
    generatedAt: new Date().toISOString(),
  };
  const manifestPath = path.join(dailySocialDir(workspaceRoot, batch), MANIFEST_FILE);
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  store.upsertArtifact({ batchId, candidateId: candidate.id, track: 'social_cards', kind: '早报图文', name: '早报图文清单', path: manifestPath, size: fs.statSync(manifestPath).size, modifiedAt: fs.statSync(manifestPath).mtime.toISOString() });
  if (fs.existsSync(path.join(workdir, 'card-plan.json'))) {
    store.upsertArtifact({ batchId, candidateId: candidate.id, track: 'social_cards', kind: '早报图文故事板', name: 'card-plan.json', path: path.join(workdir, 'card-plan.json'), size: fs.statSync(path.join(workdir, 'card-plan.json')).size, modifiedAt: fs.statSync(path.join(workdir, 'card-plan.json')).mtime.toISOString() });
  }
  onProgress(`早报图文完成：${imageNames.length} 页 AI 视觉卡片 · ${Array.from(copy).length} 字发布文案`);
  return {
    workdir, manifestPath, candidateId: candidate.id, candidateCode: candidate.candidate_id,
    title: manifest.title, publishTitle: manifest.publishTitle, pageCount: imageNames.length, images: imageNames,
    copyChars: Array.from(copy).length, visibleChars: Array.from(copy).length,
    paradigmId: paradigm.id, storyboardPages: cardPlan.length, eventCount: events.length, focuses,
    source: 'radar', range: sourceRange, eventIds: events.map((event) => event.event_id),
    outputKind: 'social', needsEditorialReview: beautify.status === 'delivery-blocked', publicationReady: beautify.status !== 'delivery-blocked',
    status: beautify.status,
  };
}
