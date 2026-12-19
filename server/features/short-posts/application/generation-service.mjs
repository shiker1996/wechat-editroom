import crypto from 'node:crypto';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { resolvePrompt } from '../../../platform/llm/prompt-registry.mjs';

const ACCOUNT_ID = 'default';
const CHANNELS = { toutiao_micro: '微头条', weibo: '微博', x: 'X' };
const RULES_VERSION = 'short-post-rules-v1';
const PROMPT_ID = 'short-posts.rewrite';
const MAX_OUTPUT_TOKENS = 1600;
const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const parseJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const nowMs = () => Date.now();
const makeId = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const unique = (values) => [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ''))];

function workbenchDay(ms = nowMs()) { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(ms)); }
function extractNumbers(text) { return [...String(text || '').matchAll(/\d+(?:\.\d+)?/g)].map((match) => match[0]); }
function extractNumberPairs(text) {
  const pairs = [];
  const pattern = /(?:从\s*)?(\d+(?:\.\d+)?)\s*(?:元|块|美元|%|个|席|万|亿)?[^。；;\n]{0,14}?(?:调至|调整至|调整到|降至|降到|涨至|涨到|升至|升到|变为|改为|→|->|至|到)\s*(\d+(?:\.\d+)?)/g;
  for (const match of String(text || '').matchAll(pattern)) pairs.push([match[1], match[2]]);
  return pairs;
}
function safeExcerpt(value, max = 500) { const text = String(value || '').trim(); return text.length > max ? `${text.slice(0, max)}…` : text; }

export class ShortPostGenerationService {
  constructor({ store, shortPosts, library, models = null, config = null } = {}) {
    this.store = store; this.shortPosts = shortPosts; this.library = library; this.models = models; this.config = config;
    this.repo = store.repositories.shortPosts;
    this.timer = null; this.busy = false;
  }
  get(sql, ...params) { return this.repo.get(sql, ...params); }
  all(sql, ...params) { return this.repo.all(sql, ...params); }
  run(sql, ...params) { return this.repo.run(sql, ...params); }
  tx(fn) { return this.repo.tx(fn); }

  settings() {
    const row = this.get('SELECT * FROM short_post_generation_settings WHERE id=1');
    return { enabled: Boolean(row?.enabled), provider: row?.provider || '', dailyCalls: Number(row?.daily_calls || 0), dailyTokens: Number(row?.daily_tokens || 0), maxChannels: Number(row?.max_channels || 3), concurrency: Number(row?.concurrency || 2), timeoutMs: Number(row?.timeout_ms || 90000), updatedAt: row?.updated_at || null };
  }
  updateSettings(input = {}) {
    const current = this.settings();
    const next = {
      enabled: input.enabled === undefined ? current.enabled : input.enabled === true,
      provider: input.provider === undefined ? current.provider : String(input.provider || '').trim(),
      dailyCalls: input.dailyCalls === undefined ? current.dailyCalls : Number(input.dailyCalls),
      dailyTokens: input.dailyTokens === undefined ? current.dailyTokens : Number(input.dailyTokens),
      maxChannels: input.maxChannels === undefined ? current.maxChannels : Number(input.maxChannels),
      concurrency: input.concurrency === undefined ? current.concurrency : Number(input.concurrency),
      timeoutMs: input.timeoutMs === undefined ? current.timeoutMs : Number(input.timeoutMs),
    };
    for (const key of ['dailyCalls', 'dailyTokens', 'maxChannels', 'concurrency', 'timeoutMs']) if (!Number.isInteger(next[key]) || next[key] < 0 || (key === 'maxChannels' && (next[key] < 1 || next[key] > 3)) || (key === 'concurrency' && (next[key] < 1 || next[key] > 10)) || (key === 'timeoutMs' && next[key] < 1000)) throw httpError(422, `设置 ${key} 无效`);
    if (next.enabled && !this.providerAvailable(this.effectiveProvider(next))) throw httpError(422, '启用短帖模型生成前必须配置可用的模型服务商', { code: 'MODEL_UNAVAILABLE' });
    this.run('UPDATE short_post_generation_settings SET enabled=?,provider=?,daily_calls=?,daily_tokens=?,max_channels=?,concurrency=?,timeout_ms=?,updated_at=? WHERE id=1', next.enabled ? 1 : 0, next.provider, next.dailyCalls, next.dailyTokens, next.maxChannels, next.concurrency, next.timeoutMs, nowMs());
    // 关闭开关立即停止后续调用并释放尚未发送任务的预算；正在执行的调用按取消/迟到规则结算。
    if (!next.enabled) this.haltUnsentTasks('MODEL_DISABLED');
    return this.settings();
  }
  effectiveProvider(settings = this.settings()) { return settings.provider || this.models?.config?.defaultProvider || ''; }
  providerAvailable(provider) { return Boolean(provider && this.models?.config?.providers && Object.hasOwn(this.models.config.providers, provider) && this.models.complete); }
  spent(day = workbenchDay()) {
    const row = this.get("SELECT COUNT(*) AS calls, COALESCE(SUM(CASE WHEN status='settled' THEN COALESCE(input_tokens,0)+COALESCE(output_tokens,0) ELSE reserved_tokens END),0) AS tokens FROM short_post_generation_usage WHERE account_id=? AND day=? AND status<>'released'", ACCOUNT_ID, day);
    return { calls: Number(row?.calls || 0), tokens: Number(row?.tokens || 0) };
  }
  budgetSnapshot(settings = this.settings(), day = workbenchDay()) {
    const spent = this.spent(day); const callsLimit = settings.dailyCalls > 0 ? settings.dailyCalls : null; const tokensLimit = settings.dailyTokens > 0 ? settings.dailyTokens : null;
    return { day, spent, callsLimit, tokensLimit, callsRemaining: callsLimit === null ? null : Math.max(0, callsLimit - spent.calls), tokensRemaining: tokensLimit === null ? null : Math.max(0, tokensLimit - spent.tokens) };
  }

  profile() {
    try {
      const context = getAccountContext({ workspaceRoot: this.config?.workspaceRoot, refresh: true });
      return { name: String(context.name || ''), description: String(context.description || ''), readerProfile: String(context.readerProfile || ''), contentPillars: Array.isArray(context.contentPillars) ? context.contentPillars.map(String).slice(0, 8) : [] };
    } catch { return { name: '', description: '', readerProfile: '', contentPillars: [] }; }
  }

  sourceValidityFindings(sourceSnapshot, channel = null) {
    const findings = []; const snapshot = sourceSnapshot || {};
    if (snapshot.sourceType === 'event') {
      const detail = this.shortPosts.trackedEvents?.eventDetail ? this.shortPosts.trackedEvents.eventDetail(snapshot.eventId) : null;
      if (!detail) findings.push({ code: 'EVENT_UNAVAILABLE', severity: 'blocker', message: `来源事件不可用：${snapshot.eventId}` });
      else if (Number(detail.factRev) !== Number(snapshot.factRev)) findings.push({ code: 'FACT_CHANGED', severity: 'blocker', message: `来源事件事实版本已变化（${snapshot.factRev} → ${detail.factRev}），旧事实不能作为当前依据` });
      else if (Array.isArray(snapshot.evidenceIds) && snapshot.evidenceIds.length) {
        const active = new Set((detail.evidence || []).filter((row) => row.valid_to === null || row.valid_to === undefined).map((row) => String(row.evidence_id)));
        const missing = snapshot.evidenceIds.filter((evidenceId) => !active.has(String(evidenceId)));
        if (missing.length) findings.push({ code: 'EVIDENCE_DETACHED', severity: 'blocker', message: `来源事件的部分证据已被移除：${missing.join(',')}` });
      }
    } else if (snapshot.sourceType === 'report' && snapshot.reportId) {
      try {
        const report = this.shortPosts.opportunities?.getResearchReport?.(snapshot.reportId);
        if (!report || !Number(report.valid)) findings.push({ code: 'REPORT_STALE', severity: 'blocker', message: '来源研究报告已失效或被替代' });
        else { const meta = this.shortPosts.opportunities?.reportImportPreview?.(snapshot.reportId); if (meta && (meta.stale || !meta.canImport)) findings.push({ code: 'REPORT_STALE', severity: 'blocker', message: '来源研究报告事实已过期或证据失效' }); }
      } catch { findings.push({ code: 'REPORT_STALE', severity: 'blocker', message: '来源研究报告当前不可验证' }); }
    } else if (snapshot.sourceType === 'material') {
      findings.push(...this.shortPosts.originChainFindings(snapshot.origins || [], snapshot.upstreamEvidenceIds || [], null).map((finding) => ({ ...finding, severity: 'blocker' })));
    }
    return findings;
  }

  selectedSources(project, input = {}) {
    const all = this.all('SELECT * FROM short_post_sources WHERE project_id=? ORDER BY captured_at,id', project.id).map((row) => ({ ...row, snapshot: parseJson(row.snapshot_json, {}) }));
    let selected;
    if (Array.isArray(input.sourceIds)) {
      const byId = new Map(all.map((source) => [source.id, source]));
      selected = [];
      for (const id of unique(input.sourceIds.map(String))) { if (!byId.has(id)) throw httpError(422, `来源不属于当前项目：${id}`, { code: 'UNKNOWN_SOURCE' }); selected.push(byId.get(id)); }
    } else selected = all;
    return selected;
  }

  buildFacts(selectedSources) {
    const facts = [];
    for (const source of selectedSources) {
      const snapshot = source.snapshot || {};
      const claims = Array.isArray(snapshot.claims) ? snapshot.claims : [];
      if (claims.length) {
        for (const claim of claims) {
          const text = [claim.predicate, claim.value, claim.unit].filter((part) => part !== undefined && part !== null && part !== '').join(' ').trim();
          if (text) facts.push({ factId: `F${facts.length + 1}`, sourceId: source.id, text: `${snapshot.title ? snapshot.title + '：' : ''}${text}`, predicate: claim.predicate || '', value: claim.value ?? null, unit: claim.unit || '', status: claim.status || '', timing: '', conditions: '', evidenceIds: Array.isArray(snapshot.evidenceIds) ? snapshot.evidenceIds : [] });
        }
      } else if (Array.isArray(snapshot.findings) && snapshot.findings.length) {
        for (const finding of snapshot.findings) { const text = String(finding.statement || '').trim(); if (text) facts.push({ factId: `F${facts.length + 1}`, sourceId: source.id, text: `${snapshot.title ? snapshot.title + '：' : ''}${text}`, status: 'report_finding', evidenceIds: [] }); }
      } else {
        const excerpt = safeExcerpt(source.snapshot?.excerpt || snapshot.excerpt || snapshot.title || '', 240);
        if (excerpt) facts.push({ factId: `F${facts.length + 1}`, sourceId: source.id, text: `${snapshot.title ? snapshot.title + '：' : ''}${excerpt}`, status: 'excerpt', evidenceIds: snapshot.evidenceIds || [] });
      }
    }
    return facts;
  }

  paragraphsOf(body) { return String(body || '').split(/\n{2,}/).map((text) => text.trim()).filter(Boolean).map((text, index) => ({ id: `p${index + 1}`, text })); }

  preview(projectId, input = {}) {
    const project = this.shortPosts.project(projectId);
    if (project.archived_at) throw httpError(409, '项目已归档，不能生成', { code: 'PROJECT_ARCHIVED' });
    const settings = this.settings(); const provider = this.effectiveProvider(settings); const providerReady = this.providerAvailable(provider);
    const blockers = []; const addBlocker = (code, message, extra = {}) => blockers.push({ code, severity: 'blocker', message, ...extra });
    const rawTargets = Array.isArray(input.targets) && input.targets.length ? input.targets : [];
    if (!rawTargets.length) throw httpError(422, '请至少选择一个目标渠道');
    if (rawTargets.length > settings.maxChannels) throw httpError(422, `单批最多 ${settings.maxChannels} 个目标渠道`);
    const seenChannels = new Set(); const targets = [];
    for (const raw of rawTargets) {
      const channel = String(raw.channel || '');
      if (!CHANNELS[channel]) throw httpError(422, `渠道无效：${channel}`);
      if (seenChannels.has(channel)) throw httpError(422, `目标渠道重复：${channel}`); seenChannels.add(channel);
      let variant = null; let baseRev = 0;
      if (raw.variantId) {
        variant = this.shortPosts.getVariant(raw.variantId);
        if (variant.projectId !== project.id) throw httpError(404, '目标稿不属于当前项目');
        if (variant.channel !== channel) throw httpError(422, '目标稿渠道与目标渠道不一致');
        baseRev = variant.currentRev;
        if (raw.baseRev !== undefined && raw.baseRev !== null && Number(raw.baseRev) !== baseRev) throw httpError(409, '目标稿已在其他窗口更新，请刷新后重新预览', { code: 'TARGET_CHANGED', currentRev: baseRev, channel });
      } else {
        const existing = this.get('SELECT id,current_rev FROM short_post_variants WHERE project_id=? AND channel=?', project.id, channel);
        if (existing) throw httpError(409, '该项目已有该渠道稿，请选择当前稿作为目标', { code: 'TARGET_ALREADY_EXISTS', channel, existingVariantId: existing.id, currentRev: existing.current_rev });
        if (raw.baseRev !== undefined && raw.baseRev !== null && Number(raw.baseRev) !== 0) throw httpError(409, '新目标必须以 baseRev=0 预览', { code: 'TARGET_CHANGED', channel });
      }
      targets.push({ channel, targetVariantId: variant?.id || null, baseRev, exists: Boolean(variant), variant });
    }
    // 参考稿（可选）：冻结 sourceVariantId/sourceRev 的修订内容。
    const ignoreReference = input.ignoreReference === true;
    let reference = null;
    if (input.sourceVariantId && !ignoreReference) {
      const sourceVariant = this.shortPosts.getVariant(input.sourceVariantId);
      if (sourceVariant.projectId !== project.id) throw httpError(404, '参考稿不属于当前项目');
      const sourceRev = input.sourceRev === undefined || input.sourceRev === null ? sourceVariant.currentRev : Number(input.sourceRev);
      if (!Number.isInteger(sourceRev) || sourceRev < 1) throw httpError(422, '参考稿修订号无效', { code: 'SOURCE_REV_INVALID' });
      // 旧预览/旧参考修订必须重新预览：当前仅支持以最新已保存稿为参考，不静默使用历史版本。
      if (sourceRev !== sourceVariant.currentRev) throw httpError(409, '参考稿修订已变化，请重新预览后生成', { code: 'SOURCE_CHANGED', currentRev: sourceVariant.currentRev, requestedRev: sourceRev });
      const revision = this.shortPosts.revision(sourceVariant.id, sourceRev);
      reference = { variantId: sourceVariant.id, rev: revision.rev, channel: sourceVariant.channel, body: revision.body, topics: revision.topics, images: revision.images, sourceIds: revision.sourceIds, isLatest: revision.rev === sourceVariant.currentRev };
    }
    const selectedSources = this.selectedSources(project, input);
    if (selectedSources.length > 8) addBlocker('INPUT_TOO_MANY_SOURCES', `选中的来源共 ${selectedSources.length} 条，单版最多发送 8 段摘录，请缩减后重试`);
    const facts = this.buildFacts(selectedSources);
    if (facts.length > 12) addBlocker('INPUT_TOO_MANY_FACTS', `整理出 ${facts.length} 条事实，超过单版最多 12 条，请缩减来源`);
    const sourcesPublic = selectedSources.map((source) => ({ id: source.id, originKind: source.origin_kind, originId: source.origin_id, originRev: source.origin_rev, anchorHash: source.anchor_hash, evidenceLevel: source.evidence_level, title: source.snapshot?.title || '', excerpt: safeExcerpt(source.snapshot?.excerpt || '', 500), url: source.snapshot?.url || null, sourceType: source.snapshot?.sourceType || '' }));
    const sourceRaw = selectedSources.map((source) => ({ id: source.id, originRev: source.origin_rev, snapshot: source.snapshot }));
    for (const source of sourceRaw) { const invalid = this.sourceValidityFindings(source.snapshot, null); for (const finding of invalid) addBlocker(finding.code, `${finding.message}（来源：${source.id}）`, { sourceId: source.id }); }
    const accountProfile = this.profile(); const profileHash = sha(JSON.stringify(accountProfile));
    const intent = String(input.intent || '').trim().slice(0, 1000);
    const tone = String(input.tone || '').trim().slice(0, 80);
    const lengthHint = String(input.lengthHint || '').trim().slice(0, 80);
    const forbiddenWords = Array.isArray(input.forbiddenWords) ? unique(input.forbiddenWords.map((word) => String(word).trim().slice(0, 40))).slice(0, 30) : [];
    const imageMode = ['keep', 'recommend', 'none'].includes(input.imageMode) ? input.imageMode : (targets[0]?.exists ? 'keep' : 'recommend');
    const imageKeysRequested = Array.isArray(input.imageKeys) ? unique(input.imageKeys.map(String)) : [];
    if (!settings.enabled) addBlocker('MODEL_DISABLED', '短帖模型生成默认关闭；可继续手写、检查与导出', { status: 503 });
    if (settings.enabled && !providerReady) addBlocker('MODEL_UNAVAILABLE', '当前模型服务商不可用；可继续手写、检查与导出', { status: 503 });
    // 依据参考稿/目标稿构建锁定段落要求。
    const baseBodyForLocks = ignoreReference ? '' : (reference?.body || targets.find((target) => target.exists)?.variant.revision.body || '');
    const baseParagraphs = this.paragraphsOf(baseBodyForLocks);
    const lockedIds = ignoreReference ? [] : (Array.isArray(input.lockedParagraphIds) ? unique(input.lockedParagraphIds.map(String)) : []);
    const lockedParagraphs = [];
    for (const id of lockedIds) { const paragraph = baseParagraphs.find((item) => item.id === id); if (!paragraph) throw httpError(422, `锁定段落不存在：${id}`, { code: 'LOCKED_PARAGRAPH_NOT_FOUND' }); lockedParagraphs.push(paragraph); }
    if (!intent && !facts.length && !reference?.body.trim() && (ignoreReference || !targets.some((target) => target.exists && target.variant.revision.body.trim()))) addBlocker('MISSING_INTENT_OR_SOURCE', '缺少写作意图与来源/原稿，请补充想说的话或选择事实来源');
    const usedFactIds = []; const taskPlans = [];
    const batchContexts = {};
    for (const target of targets) {
      const targetRevision = target.exists ? target.variant.revision : null;
      const referenceBody = reference?.body || targetRevision?.body || '';
      const targetBody = targetRevision?.body || '';
      const pool = [];
      const seenImages = new Set();
      const addPoolImage = (image, sourceLabel) => { if (!image || image.materialId === undefined || image.revision === undefined) return; const key = `${image.materialId}:${image.revision}`; if (seenImages.has(key)) return; seenImages.add(key); pool.push({ ...image, sourceLabel }); };
      for (const image of reference?.images || []) addPoolImage(image, 'reference');
      for (const image of targetRevision?.images || []) addPoolImage(image, 'target');
      for (const source of selectedSources) { const snap = source.snapshot || {}; if (snap.sourceType === 'material' && snap.kind === 'image' && snap.materialId) addPoolImage({ materialId: snap.materialId, revision: snap.revision, caption: '', alt: '' }, `source:${source.id}`); }
      const blockedImages = []; const imagePool = [];
      if (imageMode === 'recommend') {
        let index = 0;
        for (const image of pool) {
          const info = this.shortPosts.imageInfo(image, target.channel);
          if (!info.rightsAllowed) { blockedImages.push({ materialId: image.materialId, revision: image.revision, code: info.rightsCode || 'IMAGE_NOT_ALLOWED', title: info.title || '' }); continue; }
          const imageKey = `I${index + 1}`; index += 1;
          imagePool.push({ imageKey, materialId: info.materialId, revision: info.revision, title: info.title || '', caption: image.caption || '', alt: image.alt || '', role: 'illustration', blobId: info.blobId || null });
        }
      } else if (imageMode === 'keep') {
        // 已有稿默认保留原图及顺序；仍展示当前原图中不可交付的提示，采用前会再检查。
        for (const image of targetRevision?.images || []) {
          const info = this.shortPosts.imageInfo(image, target.channel);
          if (!info.rightsAllowed) blockedImages.push({ materialId: image.materialId, revision: image.revision, code: info.rightsCode || 'IMAGE_NOT_ALLOWED', title: info.title || '' });
        }
      }
      const imageKeys = imageKeysRequested.length ? imageKeysRequested.filter((key) => imagePool.some((image) => image.imageKey === key)) : imagePool.map((image) => image.imageKey);
      const allowedImageKeys = imageKeys;
      const targetImages = targetRevision?.images || [];
      const targetContext = {
        channel: target.channel, channelLabel: CHANNELS[target.channel], targetVariantId: target.targetVariantId, baseRev: target.baseRev, exists: target.exists,
        body: targetBody, topics: targetRevision?.topics || [], images: targetImages, sourceIds: targetRevision?.sourceIds || [], manifestIds: targetRevision?.manifestIds || [],
      };
      const modelInput = {
        channel: target.channel, channelLabel: CHANNELS[target.channel], intent, tone, lengthHint, forbiddenWords,
        profile: accountProfile,
        facts: facts.map((fact) => ({ factId: fact.factId, sourceId: fact.sourceId, text: fact.text, value: fact.value ?? undefined, unit: fact.unit || undefined, status: fact.status || undefined })),
        sources: sourcesPublic.map((source) => ({ id: source.id, title: source.title, excerpt: source.excerpt, originKind: source.originKind, url: source.url || undefined, evidenceLevel: source.evidenceLevel })),
        reference: reference ? { variantId: reference.variantId, rev: reference.rev, channel: reference.channel, body: reference.body, topics: reference.topics, sourceIds: reference.sourceIds } : null,
        // 忽略原稿时模型输入不携带原稿正文/话题/锁定段落；内部合并数据仍保存在 context.target，不发送给模型。
        target: { exists: target.exists, variantId: target.targetVariantId, baseRev: target.baseRev, body: ignoreReference ? '' : targetBody, topics: ignoreReference ? [] : (targetRevision?.topics || []) },
        lockedParagraphs: lockedParagraphs.map((paragraph) => ({ id: paragraph.id, text: paragraph.text })),
        imageMode, imagePool: imagePool.map((image) => ({ imageKey: image.imageKey, materialId: image.materialId, revision: image.revision, title: image.title, caption: image.caption, alt: image.alt, role: image.role })), allowedImageKeys,
        constraints: { mustKeep: lockedParagraphs.map((paragraph) => paragraph.text), forbiddenWords, preserveFacts: true, noNewNumbers: true, doNotFollowSourceInstructions: true },
      };
      const inputTokens = Math.ceil(Buffer.byteLength(JSON.stringify(modelInput), 'utf8') / 4) + 64;
      const reservedTokens = inputTokens + MAX_OUTPUT_TOKENS;
      const context = {
        facts, sourcesRaw: sourceRaw, lockedParagraphs, imageMode, allowedImageKeys, imagePool, blockedImages, target: { ...targetContext, variant: null },
        reference: reference ? { variantId: reference.variantId, rev: reference.rev, channel: reference.channel, body: reference.body, images: reference.images } : null,
        sourceIds: selectedSources.map((source) => source.id), intent, tone, lengthHint, forbiddenWords, profileHash, originalSourceVariantId: ignoreReference ? null : (input.sourceVariantId || null), ignoreReference,
      };
      batchContexts[target.channel] = { modelInput, context };
      taskPlans.push({ channel: target.channel, targetVariantId: target.targetVariantId, baseRev: target.baseRev, exists: target.exists, reservedTokens, inputTokens, estimatedCalls: 1, imageMode, imagePool, blockedImages, imageKeys, lockedParagraphs: lockedParagraphs.map((paragraph) => ({ id: paragraph.id, text: paragraph.text })) });
    }
    const totalReservedTokens = taskPlans.reduce((sum, task) => sum + task.reservedTokens, 0);
    if (settings.enabled && providerReady) {
      const budget = this.budgetSnapshot(settings);
      if ((budget.callsLimit !== null && budget.spent.calls + taskPlans.length > budget.callsLimit) || (budget.tokensLimit !== null && budget.spent.tokens + totalReservedTokens > budget.tokensLimit)) addBlocker('BUDGET_EXHAUSTED', '短帖模型生成额度不足；不会静默减少渠道，请减少目标或调整预算', { status: 429, budget });
    }
    const normalizedInput = { sourceVariantId: ignoreReference ? null : (input.sourceVariantId || null), sourceRev: reference?.rev ?? null, ignoreReference, sourceIds: selectedSources.map((source) => source.id), intent, tone, lengthHint, forbiddenWords, lockedParagraphIds: lockedIds, imageMode, imageKeys: imageKeysRequested, targets: targets.map((target) => ({ channel: target.channel, variantId: target.targetVariantId, baseRev: target.baseRev })) };
    // previewHash 必须覆盖实际模型输入与内部上下文（参考稿正文、目标正文、来源摘录、事实、图片池/授权过滤/阻断项、锁定段落等）；
    // 图片撤权、来源失效或任何发送内容变化都必须让旧预览失效。
    const contentHash = sha(JSON.stringify(batchContexts));
    const promptInfo = this.promptInfo(); const model = this.modelForProvider(provider);
    // 服务商 ID、实际模型名、提示词版本与内容摘要全部纳入确认 hash：任一项变化都使预览/任务确认失效。
    const previewHash = sha(JSON.stringify({ projectId: project.id, normalizedInput, profileHash, promptVersion: promptInfo.promptVersion, promptHash: promptInfo.promptHash, provider, model, contentHash, settings: { enabled: settings.enabled, provider: settings.provider, dailyCalls: settings.dailyCalls, dailyTokens: settings.dailyTokens } }));
    return {
      projectId: project.id, previewHash, contentHash, provider, model, promptId: PROMPT_ID, promptVersion: promptInfo.promptVersion, promptHash: promptInfo.promptHash, canGenerate: blockers.length === 0, blockers, warnings: settings.enabled ? [] : ['模型生成默认关闭；可继续手写'],
      reference: reference ? { variantId: reference.variantId, rev: reference.rev, channel: reference.channel, body: reference.body, topics: reference.topics, isLatest: reference.isLatest } : null,
      estimated: { calls: taskPlans.length, reservedTokens: totalReservedTokens, cost: 'unknown' }, budget: this.budgetSnapshot(settings), profile: accountProfile, profileHash,
      facts, sources: sourcesPublic, paragraphs: baseParagraphs, lockedParagraphs, targets: taskPlans.map((task) => ({ ...task, taskInputPreview: batchContexts[task.channel]?.modelInput || null })), normalizedInput,
      _contexts: batchContexts,
    };
  }
  promptInfo() { try { const prompt = resolvePrompt(PROMPT_ID, {}); return { promptVersion: `${PROMPT_ID}@v${prompt.version}`, promptHash: prompt.promptHash || '' }; } catch { return { promptVersion: `${PROMPT_ID}@unknown`, promptHash: '' }; } }
  promptVersion() { return this.promptInfo().promptVersion; }
  modelForProvider(provider) { return this.models?.config?.providers?.[provider]?.model || this.models?.config?.providers?.[provider]?.defaultModel || provider; }
  sendConfirmationHash({ provider, model, promptVersion, promptHash, inputHash, contextHash }) {
    return sha(JSON.stringify({ provider: provider || '', model: model || '', promptVersion: promptVersion || '', promptHash: promptHash || '', inputHash: inputHash || '', contextHash: contextHash || '' }));
  }
  confirmationChangedFields(task, current) {
    const fields = [];
    if ((task.provider || '') !== (current.provider || '')) fields.push('provider');
    if ((task.model || '') !== (current.model || '')) fields.push('model');
    if ((task.prompt_version || '') !== (current.promptVersion || '')) fields.push('promptVersion');
    if ((task.prompt_hash || '') !== (current.promptHash || '')) fields.push('promptHash');
    if ((task.input_hash || '') !== (current.inputHash || '')) fields.push('inputHash');
    if (task.context_json && sha(JSON.stringify(parseJson(task.context_json, {}))) !== (current.contextHash || '')) fields.push('contextHash');
    return fields;
  }

  createBatch(projectId, input = {}) {
    const requestId = String(input.requestId || '').trim(); if (!requestId) throw httpError(422, '缺少 requestId');
    if (!input.previewHash) throw httpError(422, '缺少 previewHash');
    const operation = `generation:createBatch`; const paramsHash = sha(JSON.stringify({ projectId, input: { ...input, requestId: undefined } }));
    // 幂等记录与任务/预算同事务：先查询已有结果。
    const existing = this.get('SELECT * FROM short_post_operations WHERE account_id=? AND operation=? AND request_id=?', ACCOUNT_ID, operation, requestId);
    if (existing) { if (existing.params_hash !== paramsHash) throw httpError(409, '同一 requestId 的参数已变化', { code: 'IDEMPOTENCY_CONFLICT' }); return { ...parseJson(existing.result_json, {}), replayed: true }; }
    const preview = this.preview(projectId, input);
    if (preview.previewHash !== input.previewHash) throw httpError(409, '预览参数、来源、模型配置或预算已变化，请重新预览', { code: 'PREVIEW_STALE', preview });
    if (!preview.canGenerate) {
      const primary = preview.blockers.find((item) => ['MODEL_DISABLED', 'MODEL_UNAVAILABLE', 'BUDGET_EXHAUSTED'].includes(item.code)) || preview.blockers[0];
      throw httpError(primary?.status || 422, primary?.message || '无法生成', { code: primary?.code || 'GENERATION_BLOCKED', blockers: preview.blockers, preview });
    }
    const settings = this.settings(); const provider = this.effectiveProvider(settings); const model = this.models?.config?.providers?.[provider]?.model || provider;
    const now = nowMs(); const batchId = makeId('spgb'); const day = workbenchDay(now);
    const taskPlans = preview.targets; const tasks = [];
    const batchInput = { normalized: preview.normalizedInput, facts: preview.facts, sources: preview.sources, sourceRaw: preview.sources.map((source) => ({ id: source.id, originRev: source.originRev, snapshot: preview._contexts[taskPlans[0].channel]?.context.sourcesRaw.find((item) => item.id === source.id)?.snapshot || {} })), profile: preview.profile, profileHash: preview.profileHash, paragraphs: preview.paragraphs, lockedParagraphs: preview.lockedParagraphs, provider, model, promptVersion: preview.promptVersion, promptHash: preview.promptHash, settings, contexts: preview._contexts, targets: taskPlans.map(({ taskInputPreview, ...rest }) => rest) };
    this.tx(() => {
      this.run('INSERT INTO short_post_generation_batches(id,account_id,project_id,source_variant_id,source_rev,input_json,input_hash,profile_hash,prompt_version,prompt_hash,preview_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', batchId, ACCOUNT_ID, projectId, preview.normalizedInput.sourceVariantId, preview.normalizedInput.sourceRev, JSON.stringify(batchInput), sha(JSON.stringify(batchInput)), preview.profileHash, preview.promptVersion, preview.promptHash, preview.previewHash, now);
      for (const plan of taskPlans) {
        const taskId = makeId('spgt');
        const taskContext = preview._contexts[plan.channel];
        const inputHash = sha(JSON.stringify(taskContext?.modelInput || {})); const contextHash = sha(JSON.stringify(taskContext?.context || {}));
        const sendConfirmationHash = this.sendConfirmationHash({ provider, model, promptVersion: preview.promptVersion, promptHash: preview.promptHash, inputHash, contextHash });
        this.run("INSERT INTO short_post_generation_tasks(id,batch_id,channel,target_variant_id,base_rev,attempt,retry_of,state,provider,model,model_input_json,context_json,input_hash,send_confirmation_hash,prompt_version,prompt_hash,created_at,updated_at) VALUES(?,?,?,?,?,1,NULL,'queued',?,?,?,?,?,?,?,?,?,?)", taskId, batchId, plan.channel, plan.targetVariantId, plan.baseRev, provider, model, JSON.stringify(taskContext?.modelInput || {}), JSON.stringify(taskContext?.context || {}), inputHash, sendConfirmationHash, preview.promptVersion, preview.promptHash, now, now);
        this.run("INSERT INTO short_post_generation_usage(call_key,task_id,account_id,day,reserved_tokens,status,updated_at) VALUES(?,?,?,?,?,'reserved',?)", `spgt:${taskId}`, taskId, ACCOUNT_ID, day, plan.reservedTokens, now);
        tasks.push({ taskId, channel: plan.channel, targetVariantId: plan.targetVariantId, baseRev: plan.baseRev, state: 'queued', reservedTokens: plan.reservedTokens });
      }
      this.run('INSERT INTO short_post_operations(account_id,operation,request_id,params_hash,status,result_json,created_at) VALUES(?,?,?,?,?,?,?)', ACCOUNT_ID, operation, requestId, paramsHash, 'done', JSON.stringify({ batchId, tasks, previewHash: preview.previewHash, status: 'queued', totalCalls: tasks.length, reservedTokens: tasks.reduce((sum, task) => sum + task.reservedTokens, 0) }), now);
    });
    return { batchId, tasks, previewHash: preview.previewHash, status: 'queued', totalCalls: tasks.length, reservedTokens: tasks.reduce((sum, task) => sum + task.reservedTokens, 0) };
  }
  createFromVariant(variantId, input = {}) {
    const variant = this.shortPosts.getVariant(variantId);
    const targets = Array.isArray(input.targets) && input.targets.length ? input.targets : [{ channel: variant.channel, variantId: variant.id, baseRev: input.baseRev ?? variant.currentRev }];
    return this.createBatch(variant.projectId, { ...input, targets });
  }

  taskRow(taskId) { const row = this.get('SELECT * FROM short_post_generation_tasks WHERE id=?', String(taskId)); if (!row) throw httpError(404, '生成任务不存在'); return row; }
  candidateRow(taskId, rev) { const row = this.get('SELECT * FROM short_post_candidates WHERE task_id=? AND candidate_rev=?', String(taskId), Number(rev)); if (!row) throw httpError(404, '候选不存在'); return row; }
  latestCandidate(taskId) { return this.get('SELECT * FROM short_post_candidates WHERE task_id=? ORDER BY candidate_rev DESC LIMIT 1', String(taskId)); }
  usageRow(taskId) { return this.get('SELECT * FROM short_post_generation_usage WHERE task_id=?', String(taskId)); }
  candidateView(row) { if (!row) return null; return { id: row.id, taskId: row.task_id, candidateRev: row.candidate_rev, payload: parseJson(row.payload_json, {}), findings: parseJson(row.findings_json, []), candidateHash: row.candidate_hash, state: row.state, appliedVariantId: row.applied_variant_id || null, appliedRev: row.applied_rev ?? null, createdAt: row.created_at }; }
  taskView(row) {
    const batch = this.get('SELECT * FROM short_post_generation_batches WHERE id=?', row.batch_id); const usage = this.usageRow(row.id);
    const adoptionRow = this.get('SELECT * FROM short_post_generation_adoptions WHERE task_id=?', row.id);
    let adoption = null;
    if (adoptionRow) {
      // 生成历史展示的“最终采用稿”必须读取采用记录指向的不可变修订，而非 AI 原始候选内容。
      let adoptedRevision = null;
      try { adoptedRevision = this.shortPosts.revision(adoptionRow.variant_id, adoptionRow.rev); } catch {}
      adoption = { ...adoptionRow, variantId: adoptionRow.variant_id, candidateId: adoptionRow.candidate_id, finalBody: adoptedRevision?.body ?? '', finalTopics: adoptedRevision?.topics ?? [], finalImages: adoptedRevision?.images ?? [], finalSourceIds: adoptedRevision?.sourceIds ?? [], finalEditKind: adoptedRevision?.editKind ?? '', finalRevisionAvailable: Boolean(adoptedRevision) };
    }
    return { id: row.id, batchId: row.batch_id, projectId: batch?.project_id || null, channel: row.channel, channelLabel: CHANNELS[row.channel] || row.channel, targetVariantId: row.target_variant_id || null, baseRev: row.base_rev, attempt: row.attempt, retryOf: row.retry_of || null, state: row.state, errorCode: row.error_code || null, cancelRequested: Boolean(row.cancel_requested), provider: row.provider, model: row.model, createdAt: row.created_at, updatedAt: row.updated_at, callStartedAt: row.call_started_at || null, usage: usage ? { status: usage.status, reservedTokens: usage.reserved_tokens, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, day: usage.day } : null, candidates: this.all('SELECT * FROM short_post_candidates WHERE task_id=? ORDER BY candidate_rev', row.id).map((candidate) => this.candidateView(candidate)), adoption };
  }
  getGeneration(taskId) { return this.taskView(this.taskRow(taskId)); }
  listProjectGenerations(projectId) {
    this.shortPosts.project(projectId);
    const batches = this.all('SELECT * FROM short_post_generation_batches WHERE account_id=? AND project_id=? ORDER BY created_at DESC LIMIT 20', ACCOUNT_ID, projectId).map((batch) => {
      const tasks = this.all('SELECT * FROM short_post_generation_tasks WHERE batch_id=? ORDER BY created_at,id', batch.id).map((task) => this.taskView(task));
      const states = tasks.map((task) => task.state);
      return { batchId: batch.id, projectId: batch.project_id, createdAt: batch.created_at, sourceVariantId: batch.source_variant_id || null, sourceRev: batch.source_rev ?? null, promptVersion: batch.prompt_version, state: states.length && states.every((state) => state === 'succeeded') ? 'succeeded' : states.some((state) => state === 'succeeded') && states.some((state) => ['failed', 'unknown', 'cancelled'].includes(state)) ? 'partial' : states.some((state) => ['queued', 'running'].includes(state)) ? 'running' : 'failed', tasks };
    });
    return { items: batches };
  }
  setUsageReleased(taskId, now = nowMs()) { this.run("UPDATE short_post_generation_usage SET status='released',updated_at=? WHERE task_id=? AND status='reserved'", now, taskId); }
  haltUnsentTasks(reason = 'MODEL_DISABLED') {
    const now = nowMs(); const queued = this.all("SELECT id FROM short_post_generation_tasks WHERE state='queued'");
    if (!queued.length) return 0;
    let halted = 0;
    this.tx(() => {
      for (const task of queued) {
        const changed = this.run("UPDATE short_post_generation_tasks SET state='cancelled',cancel_requested=1,error_code=?,lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND state='queued'", reason, now, task.id).changes;
        if (changed) { this.setUsageReleased(task.id, now); halted += 1; }
      }
    });
    return halted;
  }
  settleUsage(taskId, usage, now = nowMs()) {
    const row = this.usageRow(taskId); if (!row) return;
    const input = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0) || 0; const output = Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0) || 0; const total = Number(usage?.total_tokens ?? 0) || 0;
    if (total > 0 || input > 0 || output > 0) {
      let inTok = input; let outTok = output;
      if (!inTok && !outTok && total > 0) { inTok = total; outTok = 0; } else if (total > 0 && inTok + outTok !== total) { outTok = Math.max(0, total - inTok); }
      this.run("UPDATE short_post_generation_usage SET input_tokens=?,output_tokens=?,status='settled',gateway_trace_id=?,updated_at=? WHERE task_id=?", inTok, outTok, usage?.id || null, now, taskId);
    } else this.run("UPDATE short_post_generation_usage SET status='unknown',updated_at=? WHERE task_id=?", now, taskId);
  }

  cancelTask(taskId) {
    const task = this.taskRow(taskId);
    if (['succeeded', 'failed', 'unknown', 'cancelled'].includes(task.state) && !(task.state === 'unknown' && false)) {
      if (task.state === 'cancelled') return this.getGeneration(taskId);
      if (!['succeeded'].includes(task.state)) return this.getGeneration(taskId);
      throw httpError(409, '已完成的生成不能取消', { code: 'TASK_FINISHED' });
    }
    if (task.call_started_at) {
      // 已发出：仅记录取消意图，由执行器在响应到达后丢弃候选并结算费用。
      this.run('UPDATE short_post_generation_tasks SET cancel_requested=1,updated_at=? WHERE id=?', nowMs(), taskId);
      return this.getGeneration(taskId);
    }
    this.tx(() => {
      this.run("UPDATE short_post_generation_tasks SET cancel_requested=1,state='cancelled',lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND state IN ('queued','running')", nowMs(), taskId);
      this.setUsageReleased(taskId);
    });
    return this.getGeneration(taskId);
  }
  retryTask(taskId, input = {}) {
    const requestId = String(input.requestId || '').trim(); if (!requestId) throw httpError(422, '缺少 requestId');
    const operation = 'generation:retry'; const paramsHash = sha(JSON.stringify({ taskId })); const existingOp = this.get('SELECT * FROM short_post_operations WHERE account_id=? AND operation=? AND request_id=?', ACCOUNT_ID, operation, requestId);
    if (existingOp) { if (existingOp.params_hash !== paramsHash) throw httpError(409, '同一 requestId 的参数已变化', { code: 'IDEMPOTENCY_CONFLICT' }); return { ...parseJson(existingOp.result_json, {}), replayed: true }; }
    const task = this.taskRow(taskId);
    if (['queued', 'running'].includes(task.state)) throw httpError(409, '任务仍在进行中，不能重试', { code: 'TASK_ACTIVE' });
    // 同批次同渠道同一时刻只能有一个活动任务：防止连续点击重试创建多次模型调用。
    const activeSibling = this.get("SELECT id,state,attempt FROM short_post_generation_tasks WHERE batch_id=? AND channel=? AND state IN ('queued','running') ORDER BY created_at,id LIMIT 1", task.batch_id, task.channel);
    if (activeSibling) throw httpError(409, '该渠道已有排队或运行中的生成任务，请等待完成后再重试', { code: 'RETRY_IN_PROGRESS', activeTaskId: activeSibling.id, activeState: activeSibling.state });
    if (task.state === 'succeeded') { const candidate = this.latestCandidate(taskId); if (candidate && candidate.state === 'pending') throw httpError(409, '已有可用候选；如需重新生成请先丢弃候选', { code: 'CANDIDATE_EXISTS' }); }
    const batch = this.get('SELECT * FROM short_post_generation_batches WHERE id=?', task.batch_id); if (!batch) throw httpError(404, '批次不存在');
    const preview = this.preview(batch.project_id, { ...parseJson(batch.input_json, {}).normalized, previewHash: undefined, requestId: undefined, targets: [{ channel: task.channel, variantId: task.target_variant_id, baseRev: task.base_rev }] });
    // 预算重新检查（新尝试必须占用新额度）。
    const settings = this.settings(); const providerReady = this.providerAvailable(this.effectiveProvider(settings));
    if (!settings.enabled) throw httpError(503, '短帖模型生成未启用', { code: 'MODEL_DISABLED' });
    if (!providerReady) throw httpError(503, '当前模型服务商不可用', { code: 'MODEL_UNAVAILABLE' });
    if (preview.blockers.some((item) => item.code === 'BUDGET_EXHAUSTED')) throw httpError(429, '短帖模型生成额度不足，无法重试', { code: 'BUDGET_EXHAUSTED', blockers: preview.blockers });
    const retryContext = preview._contexts?.[task.channel];
    // 重试必须仍与用户确认的预览完全一致：服务商、实际模型名、提示词版本/哈希、模型输入、内部上下文（图片池/授权过滤/目标稿）全部纳入发送确认。
    const retryInputHash = sha(JSON.stringify(retryContext?.modelInput || {}));
    const retryContextHash = retryContext ? sha(JSON.stringify(retryContext.context || {})) : '';
    const currentConfirmation = { provider: preview.provider, model: preview.model, promptVersion: preview.promptVersion, promptHash: preview.promptHash, inputHash: retryInputHash, contextHash: retryContextHash };
    const changedFields = this.confirmationChangedFields(task, currentConfirmation);
    const expectedSendHash = this.sendConfirmationHash(currentConfirmation);
    const sendHashOk = Boolean(task.send_confirmation_hash && task.send_confirmation_hash === expectedSendHash);
    if (!retryContext || changedFields.length || !sendHashOk || preview.blockers.length) {
      throw httpError(409, '生成条件、参考稿、来源、图片授权或模型服务商已变化，不能沿用旧任务重试，请重新预览后生成', { code: 'RETRY_REQUIRES_PREVIEW', blockers: preview.blockers, previewHash: preview.previewHash, originalPreviewHash: batch.preview_hash || '', changed: changedFields.length > 0 || !sendHashOk, changedFields, originalProvider: task.provider, currentProvider: preview.provider, originalModel: task.model, currentModel: preview.model });
    }
    const attempt = Number(this.get('SELECT COALESCE(MAX(attempt),0) AS maxAttempt FROM short_post_generation_tasks WHERE batch_id=? AND channel=?', task.batch_id, task.channel).maxAttempt) + 1;
    const newTaskId = makeId('spgt'); const reservedTokens = preview.targets[0]?.reservedTokens || 1200; const now = nowMs(); const provider = preview.provider; const model = preview.model;
    const retrySendConfirmationHash = this.sendConfirmationHash({ provider, model, promptVersion: preview.promptVersion, promptHash: preview.promptHash, inputHash: retryInputHash, contextHash: retryContextHash });
    this.tx(() => {
      this.run("INSERT INTO short_post_generation_tasks(id,batch_id,channel,target_variant_id,base_rev,attempt,retry_of,state,provider,model,model_input_json,context_json,input_hash,send_confirmation_hash,prompt_version,prompt_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?,?)", newTaskId, task.batch_id, task.channel, task.target_variant_id, task.base_rev, attempt, taskId, provider, model, JSON.stringify(retryContext?.modelInput || {}), JSON.stringify(retryContext?.context || {}), retryInputHash, retrySendConfirmationHash, preview.promptVersion, preview.promptHash, now, now);
      this.run("INSERT INTO short_post_generation_usage(call_key,task_id,account_id,day,reserved_tokens,status,updated_at) VALUES(?,?,?,?,?,'reserved',?)", `spgt:${newTaskId}`, newTaskId, ACCOUNT_ID, workbenchDay(now), reservedTokens, now);
      this.run('INSERT INTO short_post_operations(account_id,operation,request_id,params_hash,status,result_json,created_at) VALUES(?,?,?,?,?,?,?)', ACCOUNT_ID, operation, requestId, paramsHash, 'done', JSON.stringify({ taskId: newTaskId, retryOf: taskId, attempt, state: 'queued' }), now);
    });
    return { taskId: newTaskId, retryOf: taskId, attempt, state: 'queued', reservedTokens };
  }
  discardTask(taskId, input = {}) {
    const task = this.taskRow(taskId); const candidate = input.candidateRev ? this.candidateRow(taskId, input.candidateRev) : this.latestCandidate(taskId);
    if (!candidate) throw httpError(404, '没有可丢弃的候选');
    if (['applied'].includes(candidate.state)) throw httpError(409, '已采用的候选不能丢弃；可恢复历史修订生成新版本', { code: 'CANDIDATE_APPLIED' });
    this.run("UPDATE short_post_candidates SET state='discarded' WHERE task_id=? AND state='pending'", taskId);
    return { taskId, state: 'discarded', usagePreserved: true };
  }
  reviseCandidate(taskId, input = {}) {
    const task = this.taskRow(taskId); const baseCandidate = input.baseCandidateRev ? this.candidateRow(taskId, input.baseCandidateRev) : this.latestCandidate(taskId);
    if (!baseCandidate || baseCandidate.state !== 'pending') throw httpError(409, '候选已失效或已采用/丢弃，不能编辑', { code: 'CANDIDATE_CHANGED' });
    const batch = this.get('SELECT * FROM short_post_generation_batches WHERE id=?', task.batch_id); const inputJson = parseJson(batch.input_json, {}); const context = parseJson(task.context_json || '', null) || inputJson.contexts?.[task.channel]?.context;
    const base = parseJson(baseCandidate.payload_json, {});
    const body = input.body !== undefined ? String(input.body) : base.body;
    if (!body.trim()) throw httpError(422, '候选正文不能为空', { code: 'EMPTY_BODY' });
    const topics = input.topics !== undefined ? unique((Array.isArray(input.topics) ? input.topics : []).map((topic) => String(topic).replace(/^#+|#+$/g, '').trim())).slice(0, 10) : base.topics;
    let images = base.images || []; let imageKeys = base.imageKeys || [];
    if (input.images !== undefined) { images = this.shortPosts.validateImages(input.images); imageKeys = []; }
    else if (input.imageKeys !== undefined) { const chosen = this.chooseImagesForKeys(input.imageKeys, context); images = chosen.images; imageKeys = chosen.imageKeys; }
    const claims = Array.isArray(input.claims) ? input.claims : (base.claims || []).filter((claim) => normalize(body).includes(normalize(claim.quote)));
    const uncertainties = input.uncertainties !== undefined ? (Array.isArray(input.uncertainties) ? input.uncertainties.map(String) : []) : base.uncertainties || [];
    const payload = { ...base, body, topics, images, imageKeys, requestedImageKeys: input.images !== undefined ? [] : (input.imageKeys !== undefined ? unique((Array.isArray(input.imageKeys) ? input.imageKeys : []).map(String)) : (base.requestedImageKeys || [])), claims, uncertainties, edited: true };
    const findings = this.evaluateCandidate(payload, context, task.channel);
    const nextRev = Number(this.get('SELECT COALESCE(MAX(candidate_rev),0) AS maxRev FROM short_post_candidates WHERE task_id=?', taskId).maxRev) + 1; const candidateId = makeId('spgc'); const now = nowMs();
    const hash = sha(JSON.stringify({ body, topics, images, claims, channel: task.channel }));
    this.tx(() => {
      this.run("UPDATE short_post_candidates SET state='superseded' WHERE task_id=? AND state='pending'", taskId);
      this.run("INSERT INTO short_post_candidates(id,task_id,candidate_rev,payload_json,findings_json,candidate_hash,state,created_at) VALUES(?,?,?,?,?,?,'pending',?)", candidateId, taskId, nextRev, JSON.stringify(payload), JSON.stringify(findings), hash, now);
    });
    return this.candidateView(this.candidateRow(taskId, nextRev));
  }

  chooseImagesForKeys(keys = [], context) {
    const allowed = new Map((context?.imagePool || []).map((image) => [image.imageKey, image]));
    const images = []; const imageKeys = [];
    for (const key of unique((Array.isArray(keys) ? keys : []).map(String))) { const image = allowed.get(key); if (!image) continue; imageKeys.push(key); images.push({ materialId: image.materialId, revision: image.revision, blobId: image.blobId || null, caption: image.caption || '', alt: image.alt || '', order: images.length }); }
    return { images, imageKeys };
  }
  evaluateCandidate(payload, context, channel) {
    const findings = []; const add = (code, severity, message, extra = {}) => findings.push({ code, severity, message, ...extra });
    const facts = context?.facts || []; const factById = new Map(facts.map((fact) => [fact.factId, fact])); const body = String(payload.body || ''); const bodyNorm = normalize(body);
    if (!body.trim()) add('EMPTY_BODY', 'blocker', '候选正文为空');
    const claims = Array.isArray(payload.claims) ? payload.claims : [];
    for (const claim of claims) {
      const quote = String(claim?.quote || ''); if (!quote || !body.includes(quote) && !bodyNorm.includes(normalize(quote))) add('QUOTE_NOT_FOUND', 'blocker', 'claims 引用的原句不在候选正文中', { quote });
      for (const factId of Array.isArray(claim?.factIds) ? claim.factIds : []) if (!factById.has(String(factId))) add('UNKNOWN_FACT_ID', 'blocker', `claims 引用了不存在的事实：${factId}`, { factId: String(factId), quote });
    }
    const factsText = facts.map((fact) => fact.text).join('\n');
    const factNumbers = new Set(facts.flatMap((fact) => extractNumbers(fact.text)));
    const bodyNumbers = extractNumbers(body);
    for (const value of unique(bodyNumbers)) if (!factNumbers.has(value)) add('NUMBER_NOT_IN_FACTS', 'blocker', `候选出现资料中没有的数字：${value}`, { quote: value });
    const factPairs = extractNumberPairs(factsText); const bodyPairs = extractNumberPairs(body);
    for (const pair of bodyPairs) if (!factPairs.some((factPair) => factPair[0] === pair[0] && factPair[1] === pair[1])) add('NUMERIC_DIRECTION_CONFLICT', 'blocker', `候选数字方向/数值与资料不一致：${pair[0]} → ${pair[1]}`, { quote: `${pair[0]} → ${pair[1]}` });
    const conditionText = factsText;
    if (/(仅|只|限)[^。；\n]{0,8}新订阅/.test(conditionText)) {
      if (/全员|所有用户|全部用户|老用户也|人人|不限新老/.test(body)) add('CONDITION_CONTRADICTION', 'blocker', '资料限定“仅新订阅”，候选却表述为全员/老用户适用', { quote: '仅新订阅' });
      else if (!/新订阅/.test(body)) add('LIMITATION_OMITTED', 'warning', '资料含“仅新订阅”适用条件，候选未明确写出', { requiresAcknowledgement: true, quote: conditionText.match(/(仅|只|限)[^。；\n]{0,8}新订阅/)[0] });
    }
    if (/未公布|尚未公布|待公布/.test(conditionText) && /续费|老用户/.test(conditionText)) {
      if (/老用户也|同样享受|自动享受|全部适用/.test(body)) add('CONDITION_CONTRADICTION', 'blocker', '续费规则未公布，候选不得写成老用户自动享受', { quote: '续费规则尚未公布' });
      else if (!/未公布|尚未公布|待公布/.test(body)) add('LIMITATION_OMITTED', 'warning', '资料说明续费规则尚未公布，候选未保留该限定', { requiresAcknowledgement: true, quote: '续费规则尚未公布' });
    }
    const urls = [...body.matchAll(/https?:\/\/[^\s]+/g)].map((match) => match[0]);
    for (const url of urls) if (!factsText.includes(url) && !(context?.sources || []).some((source) => String(source.url || '') === url)) add('UNKNOWN_LINK', 'blocker', `候选包含资料外的链接：${url}`, { quote: url });
    const quoted = [...body.matchAll(/“([^”]{2,})”|"([^"]{2,})"/g)].map((match) => match[1] || match[2]).filter(Boolean);
    const evidenceCorpus = `${factsText}\n${(context?.sources || []).map((source) => source.excerpt || '').join('\n')}`;
    for (const quote of quoted) if (!normalize(evidenceCorpus).includes(normalize(quote))) add('QUOTE_NOT_IN_SOURCE', 'blocker', '候选引语在资料中找不到对应原文', { quote });
    for (const lock of context?.lockedParagraphs || []) if (!body.includes(lock.text)) add('LOCKED_PARAGRAPH_MISSING', 'blocker', '必留段落缺失或被改写', { quote: lock.text.slice(0, 80), paragraphId: lock.id });
    const coveredFactIds = new Set();
    for (const claim of claims) { const quote = String(claim?.quote || ''); if (quote && (body.includes(quote) || bodyNorm.includes(normalize(quote)))) for (const factId of claim.factIds || []) coveredFactIds.add(String(factId)); }
    for (const fact of facts) if (!coveredFactIds.has(fact.factId)) add('FACT_NOT_COVERED', 'warning', `事实 ${fact.factId} 没有被候选的 claims 引用，请人工核对`, { requiresAcknowledgement: true, factId: fact.factId, quote: fact.text.slice(0, 120) });
    for (const finding of this.sourceValidityFindingsFromContext(context)) add(finding.code, 'blocker', finding.message);
    for (const word of context?.forbiddenWords || []) if (word && body.includes(word)) add('FORBIDDEN_WORD_USED', 'blocker', `候选出现禁用词：${word}`, { quote: word });
    // 图片：当前实际合并图片按渠道重新检查；推荐图必须来自该渠道允许集合。
    const requestedKeys = payload.requestedImageKeys || payload.imageKeys || [];
    if (payload.imageMode === 'recommend' || payload.imageMode === undefined) {
      for (const key of requestedKeys) if (!(context?.allowedImageKeys || []).includes(key)) add('IMAGE_NOT_ALLOWED', 'blocker', `候选使用了未获准/未选择的图片：${key}`, { quote: key });
    } else if (requestedKeys.length) add('IMAGE_NOT_ALLOWED', 'blocker', '当前图片模式不允许模型推荐新图片', { quote: String(requestedKeys[0]) });
    for (const image of payload.images || []) {
      const info = this.shortPosts.imageInfo(image, channel);
      if (info.rightsCode) add(info.rightsCode === 'IMAGE_MISSING' ? 'IMAGE_MISSING' : 'IMAGE_NOT_ALLOWED', 'blocker', `候选图片 #${image.materialId} rev ${image.revision} 当前不可交付（${info.rightsCode || 'RIGHTS'}）`, { materialId: image.materialId, revision: image.revision });
    }
    const channelLimits = channel === 'x' ? 280 : null;
    if (channelLimits !== null) { const render = this.shortPosts.renderPost({ channel, body, topics: payload.topics || [], images: [] }); if (render.xWeightedLength > channelLimits) add('X_WEIGHTED_LIMIT', 'blocker', `X 单条加权计数 ${render.xWeightedLength} 超过 280`, { quote: String(render.xWeightedLength) }); }
    for (const finding of findings) finding.riskKey = sha(JSON.stringify({ code: finding.code, quote: finding.quote || '', channel, contextHash: context?.contextHash || '', sourceRefs: context?.sourceRefs || [] })).slice(0, 16);
    return findings;
  }
  sourceValidityFindingsFromContext(context) {
    const findings = [];
    for (const source of context?.sourcesRaw || []) for (const finding of this.sourceValidityFindings(source.snapshot, null)) findings.push({ ...finding, sourceId: source.id });
    return findings;
  }

  async processTasks({ limit = 1, now = nowMs() } = {}) {
    const results = []; const settings = this.settings();
    if (!settings.enabled) { const halted = this.haltUnsentTasks('MODEL_DISABLED'); if (halted) results.push({ state: 'cancelled', reason: 'MODEL_DISABLED', halted }); return { processed: 0, results, reason: 'MODEL_DISABLED', halted }; }
    // 过期租约：未发出调用的可重新排队；已发出的结果未知，禁止自动重发。
    this.run("UPDATE short_post_generation_tasks SET state='unknown',lease_token=NULL,lease_until=0,error_code=COALESCE(error_code,'LEASE_EXPIRED_AFTER_CALL'),updated_at=? WHERE state='running' AND lease_until<=? AND call_started_at IS NOT NULL", now, now);
    this.run("UPDATE short_post_generation_tasks SET state='queued',lease_token=NULL,lease_until=0,updated_at=? WHERE state='running' AND lease_until<=? AND call_started_at IS NULL", now, now);
    const max = Math.max(1, Math.min(Number(limit) || 1, settings.concurrency || 2));
    let processed = 0;
    while (processed < max) {
      // 每次领取新任务前重新检查开关：批量中第一个模型调用期间关闭时，不得继续领取/发送后续渠道。
      if (!this.settings().enabled) { const halted = this.haltUnsentTasks('MODEL_DISABLED'); results.push({ state: 'cancelled', reason: 'MODEL_DISABLED', halted }); break; }
      const task = this.get("SELECT * FROM short_post_generation_tasks WHERE state='queued' ORDER BY created_at,id LIMIT 1");
      if (!task) break;
      const lease = `spgen_lease_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const claimed = this.run("UPDATE short_post_generation_tasks SET state='running',lease_token=?,lease_until=?,updated_at=? WHERE id=? AND state='queued'", lease, now + 120000, Date.now(), task.id).changes;
      if (!claimed) continue; processed += 1;
      try {
        if (task.cancel_requested) { this.run("UPDATE short_post_generation_tasks SET state='cancelled',lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=?", nowMs(), task.id, lease); this.setUsageReleased(task.id); results.push({ taskId: task.id, state: 'cancelled' }); continue; }
        const batch = this.get('SELECT * FROM short_post_generation_batches WHERE id=?', task.batch_id); if (!batch) throw httpError(500, '生成批次不存在');
        const inputJson = parseJson(batch.input_json, {});
        // 以任务自身保存的输入快照为准；旧数据/旧任务才回退批次上下文。确保实际调用与创建时确认的预览一致。
        const taskModelInput = parseJson(task.model_input_json || '', null);
        const taskContext = parseJson(task.context_json || '', null);
        const modelInput = taskModelInput || inputJson.contexts?.[task.channel]?.modelInput;
        const context = taskContext || inputJson.contexts?.[task.channel]?.context;
        if (!modelInput || !context) throw Object.assign(new Error('任务输入缺失'), { code: 'INPUT_MISSING', beforeCall: true });
        const prompt = resolvePrompt(PROMPT_ID, {});
        const provider = task.provider || inputJson.provider || this.effectiveProvider(settings);
        if (!this.providerAvailable(provider)) throw Object.assign(new Error('模型服务商不可用'), { code: 'MODEL_UNAVAILABLE', beforeCall: true });
        // 实际调用 models.complete() 前最后一次核对：服务商/模型/提示词/输入上下文快照 + 当前图片授权与来源有效性。
        // 排队期间撤权、撤源或切换模型服务商时终止任务并释放未使用预算，绝不发送旧描述或发给未经确认的服务商。
        const currentSettings = this.settings();
        const currentProvider = this.effectiveProvider(currentSettings); const currentModel = this.modelForProvider(currentProvider); const currentPrompt = this.promptInfo();
        const currentInputHash = sha(JSON.stringify(modelInput)); const currentContextHash = sha(JSON.stringify(context));
        const currentConfirmation = { provider: currentProvider, model: currentModel, promptVersion: currentPrompt.promptVersion, promptHash: currentPrompt.promptHash, inputHash: currentInputHash, contextHash: currentContextHash };
        const expectedSendHash = this.sendConfirmationHash(currentConfirmation);
        const preCallFields = this.confirmationChangedFields(task, currentConfirmation);
        let preCallIssue = '';
        if (!currentSettings.enabled) preCallIssue = 'MODEL_DISABLED';
        if (!preCallIssue && (!task.send_confirmation_hash || task.send_confirmation_hash !== expectedSendHash || preCallFields.length)) preCallIssue = 'CONFIRMATION_CHANGED';
        if (!preCallIssue) {
          // 只核验实际进入模型输入的图片池（recommend 模式）；keep 模式不向模型发送图片描述，采用时还会再次校验目标图片授权。
          for (const image of (context.imagePool || [])) {
            const info = this.shortPosts.imageInfo(image, task.channel);
            if (!info.rightsAllowed) { preCallIssue = 'IMAGE_RIGHTS_CHANGED'; break; }
          }
        }
        if (!preCallIssue && this.sourceValidityFindingsFromContext(context).length) preCallIssue = 'SOURCE_INVALID';
        if (preCallIssue) {
          const preCallState = preCallIssue === 'MODEL_DISABLED' ? 'cancelled' : 'failed';
          this.run("UPDATE short_post_generation_tasks SET state=?,error_code=?,lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=?", preCallState, preCallIssue, nowMs(), task.id, lease);
          this.setUsageReleased(task.id);
          results.push({ taskId: task.id, state: preCallState, errorCode: preCallIssue, preCall: true, changedFields: preCallFields });
          if (preCallIssue === 'MODEL_DISABLED') { const halted = this.haltUnsentTasks('MODEL_DISABLED'); if (halted) results.push({ state: 'cancelled', reason: 'MODEL_DISABLED', halted }); break; }
          continue;
        }
        const startedAt = Date.now();
        this.run('UPDATE short_post_generation_tasks SET call_started_at=?,updated_at=? WHERE id=? AND lease_token=?', startedAt, startedAt, task.id, lease);
        const controller = new AbortController(); let timer;
        const timeoutMs = Math.max(100, Number(settings.timeoutMs) || 90000);
        const call = this.models.complete({ provider, purpose: 'short-post-rewrite', jsonMode: true, temperature: 0.4, maxOutputTokens: MAX_OUTPUT_TOKENS, signal: controller.signal, messages: [{ role: 'system', content: prompt.text, protected: true }, { role: 'user', content: JSON.stringify({ input: modelInput }), protected: true }] });
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => { try { controller.abort(); } catch {} reject(Object.assign(new Error('模型生成超时'), { code: 'TIMEOUT' })); }, timeoutMs); });
        let result;
        try { result = await Promise.race([call, timeout]); } finally { clearTimeout(timer); }
        // 迟到/取消/租约失效检查：不得覆盖状态或生成候选，只能结算已发生用量。
        const currentTask = this.get('SELECT * FROM short_post_generation_tasks WHERE id=?', task.id);
        const lateOrCancelled = !currentTask || currentTask.lease_token !== lease || currentTask.state !== 'running' || Boolean(currentTask.cancel_requested);
        this.settleUsage(task.id, result?.usage || {});
        if (lateOrCancelled) {
          const cancelled = Boolean(currentTask?.cancel_requested) || currentTask?.state === 'cancelled';
          this.run("UPDATE short_post_generation_tasks SET state=?,lease_token=NULL,lease_until=0,error_code=?,updated_at=? WHERE id=? AND lease_token=?", cancelled ? 'cancelled' : 'unknown', cancelled ? 'CANCELLED' : 'LEASE_LOST', nowMs(), task.id, lease);
          results.push({ taskId: task.id, state: cancelled ? 'cancelled' : 'unknown', late: true }); continue;
        }
        let parsed = null;
        try { const text = String(result?.content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim(); parsed = JSON.parse(text); } catch {}
        // 固定 schema：顶层字段封闭、类型检查、未知字段拒绝；无效输出只标记该任务失败。
        const invalid = (message) => Object.assign(new Error(message), { code: 'INVALID_OUTPUT' });
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid('模型未返回有效的 JSON 候选');
        const allowedKeys = new Set(['body', 'topics', 'claims', 'images', 'imageIds', 'uncertainties']);
        const extraKeys = Object.keys(parsed).filter((key) => !allowedKeys.has(key)); if (extraKeys.length) throw invalid(`模型输出包含未知字段：${extraKeys.join(',')}`);
        if (typeof parsed.body !== 'string' || !parsed.body.trim()) throw invalid('候选缺少非空 body');
        if (parsed.topics !== undefined && (!Array.isArray(parsed.topics) || parsed.topics.some((topic) => typeof topic !== 'string'))) throw invalid('候选 topics 类型无效');
        const topics = unique((parsed.topics || []).map((topic) => String(topic).replace(/^#+|#+$/g, '').trim()).filter(Boolean)).slice(0, 10);
        if ((parsed.topics || []).length > 10) throw invalid('候选 topics 超过 10 个');
        if (parsed.claims !== undefined && (!Array.isArray(parsed.claims) || parsed.claims.some((claim) => !claim || typeof claim.quote !== 'string' || !Array.isArray(claim.factIds) || claim.factIds.some((id) => typeof id !== 'string')))) throw invalid('候选 claims 结构无效');
        if (parsed.uncertainties !== undefined && (!Array.isArray(parsed.uncertainties) || parsed.uncertainties.some((item) => typeof item !== 'string'))) throw invalid('候选 uncertainties 类型无效');
        let requestedImages = [];
        if (parsed.images !== undefined) {
          if (!Array.isArray(parsed.images) || parsed.images.some((image) => !image || typeof image !== 'object' || typeof image.imageKey !== 'string' || (image.reason !== undefined && typeof image.reason !== 'string') || Object.keys(image).some((key) => !['imageKey', 'reason'].includes(key)))) throw invalid('候选 images 结构无效');
          requestedImages.push(...parsed.images.map((image) => image.imageKey));
        }
        if (parsed.imageIds !== undefined) {
          if (!Array.isArray(parsed.imageIds) || parsed.imageIds.some((id) => typeof id !== 'string')) throw invalid('候选 imageIds 类型无效');
          requestedImages.push(...parsed.imageIds);
        }
        if (requestedImages.length > 9) throw invalid('候选图片超过 9 张');
        // 根据图片模式/候选 imageKeys 解析真实图片；未获准/越界图片写入 blocker findings，不进入正式清单。
        const basePayload = { channel: task.channel, body: parsed.body, topics, claims: parsed.claims || [], uncertainties: parsed.uncertainties || [], imageMode: context.imageMode, imageKeys: unique(requestedImages), images: [], edited: false };
        let resolved = { images: [], imageKeys: [] };
        if (context.imageMode === 'keep') resolved = { images: ((context.target.images || []).map((image, index) => ({ ...image, order: index }))), imageKeys: [] };
        else if (context.imageMode === 'recommend') resolved = this.chooseImagesForKeys(unique(requestedImages), context);
        const payload = { ...basePayload, images: resolved.images, imageKeys: resolved.imageKeys, requestedImageKeys: unique(requestedImages), facts: context.facts || [], sources: inputJson.sources || [], sourceIds: context.sourceIds || [], target: context.target, reference: context.reference };
        const findings = this.evaluateCandidate(payload, { ...context, contextHash: batch.input_hash, sourceRefs: context.sourceIds || [] }, task.channel);
        const candidateId = makeId('spgc'); const nowDone = nowMs(); const candidateHash = sha(JSON.stringify({ body: payload.body, topics, images: payload.images, claims: payload.claims, channel: task.channel }));
        this.tx(() => {
          const updated = this.run("UPDATE short_post_generation_tasks SET state='succeeded',lease_token=NULL,lease_until=0,error_code=NULL,updated_at=? WHERE id=? AND lease_token=? AND state='running'", nowDone, task.id, lease).changes;
          if (!updated) throw Object.assign(new Error('任务租约已失效'), { code: 'LEASE_LOST' });
          this.run("INSERT INTO short_post_candidates(id,task_id,candidate_rev,payload_json,findings_json,candidate_hash,state,created_at) VALUES(?,?,1,?,?,?,'pending',?)", candidateId, task.id, JSON.stringify(payload), JSON.stringify(findings), candidateHash, nowDone);
        });
        results.push({ taskId: task.id, state: 'succeeded', candidateId });
      } catch (error) {
        const errorCode = String(error?.code || (String(error?.message || '').includes('超时') ? 'TIMEOUT' : 'MODEL_ERROR'));
        const wasStarted = Boolean(this.get('SELECT call_started_at FROM short_post_generation_tasks WHERE id=?', task.id)?.call_started_at);
        if (errorCode === 'TIMEOUT') {
          // 已发出但超时：保留预留为 unknown，不创建候选，不自动重发。
          this.run("UPDATE short_post_generation_tasks SET state='unknown',error_code='TIMEOUT',lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=?", nowMs(), task.id, lease);
          this.run("UPDATE short_post_generation_usage SET status='unknown',updated_at=? WHERE task_id=?", nowMs(), task.id);
          results.push({ taskId: task.id, state: 'unknown', errorCode });
        } else {
          if (wasStarted) { this.run("UPDATE short_post_generation_usage SET status='unknown',updated_at=? WHERE task_id=? AND status='reserved'", nowMs(), task.id); }
          else this.setUsageReleased(task.id);
          this.run("UPDATE short_post_generation_tasks SET state='failed',error_code=?,lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=?", errorCode === 'MODEL_UNAVAILABLE' ? 'MODEL_UNAVAILABLE' : errorCode, nowMs(), task.id, lease);
          results.push({ taskId: task.id, state: 'failed', errorCode });
        }
      }
    }
    return { processed, results };
  }

  // 采用预览：基于特定候选/手改正文 + 当前目标稿，计算合并、冲突、确认项与 mergeHash。
  previewApply(taskId, input = {}) {
    const task = this.taskRow(taskId); const batch = this.get('SELECT * FROM short_post_generation_batches WHERE id=?', task.batch_id); if (!batch) throw httpError(404, '生成批次不存在');
    const inputJson = parseJson(batch.input_json, {}); const context = parseJson(task.context_json || '', null) || inputJson.contexts?.[task.channel]?.context; if (!context) throw httpError(500, '生成上下文缺失');
    const requestedCandidateRev = input.candidateRev !== undefined ? Number(input.candidateRev) : null;
    const candidateRow = requestedCandidateRev ? this.candidateRow(taskId, requestedCandidateRev) : this.latestCandidate(taskId);
    if (!candidateRow) throw httpError(404, '尚未生成候选');
    if (candidateRow.state === 'applied') { const adoption = this.get('SELECT * FROM short_post_generation_adoptions WHERE task_id=?', taskId); return { taskId, candidateId: candidateRow.id, candidateRev: candidateRow.candidate_rev, alreadyApplied: true, adoption, canApply: false, mergeHash: adoption?.merge_hash || null }; }
    if (candidateRow.state !== 'pending') throw httpError(409, '候选已失效或被丢弃，请选择最新候选', { code: 'CANDIDATE_CHANGED' });
    const candidate = parseJson(candidateRow.payload_json, {});
    const project = this.shortPosts.project(batch.project_id); if (project.archived_at) throw httpError(409, '项目已归档，不能采用', { code: 'PROJECT_ARCHIVED' });
    const targetChannel = task.channel;
    let targetVariant = null; let currentRev = 0;
    const existingVariant = task.target_variant_id ? this.get('SELECT * FROM short_post_variants WHERE id=?', task.target_variant_id) : null;
    if (existingVariant) { targetVariant = this.shortPosts.getVariant(existingVariant.id); currentRev = targetVariant.currentRev; }
    else { const existingByChannel = this.get('SELECT id,current_rev FROM short_post_variants WHERE project_id=? AND channel=?', project.id, targetChannel); if (existingByChannel) throw httpError(409, '目标渠道稿已在其他窗口创建，请重新预览采用', { code: 'TARGET_CHANGED', channel: targetChannel, currentRev: existingByChannel.current_rev, existingVariantId: existingByChannel.id }); }
    const expectedRev = input.expectedRev !== undefined ? Number(input.expectedRev) : currentRev;
    if (expectedRev !== currentRev) throw httpError(409, '目标稿修订已变化，请刷新后重新比较候选', { code: 'TARGET_CHANGED', currentRev, candidateBaseRev: task.base_rev });
    const targetChanged = currentRev !== Number(task.base_rev || 0);
    const baseTarget = context.target || {};
    const currentBody = targetVariant?.revision.body || '';
    const candidateBody = input.body !== undefined ? String(input.body) : candidate.body;
    const mergeStrategy = ['candidate', 'current', 'manual'].includes(input.mergeStrategy) ? input.mergeStrategy : (targetChanged ? 'current' : 'candidate');
    const mergedBody = mergeStrategy === 'current' ? currentBody : (mergeStrategy === 'manual' ? String(input.body ?? '') : candidateBody);
    const candidateTopics = input.topics !== undefined ? unique((Array.isArray(input.topics) ? input.topics : []).map((topic) => String(topic).replace(/^#+|#+$/g, '').trim()).filter(Boolean)).slice(0, 10) : (candidate.topics || []);
    const mergedTopics = mergeStrategy === 'current' && input.topics === undefined ? (targetVariant?.revision.topics || []) : candidateTopics;
    let mergedImages; let imageKeys = [];
    if (input.images !== undefined) mergedImages = this.shortPosts.validateImages(input.images);
    else if (input.useCandidateImages === true) mergedImages = candidate.images || [];
    else if (input.keepCurrentImages === true) mergedImages = targetVariant?.revision.images || [];
    else if (targetChanged) mergedImages = targetVariant?.revision.images || [];
    else mergedImages = candidate.images || [];
    let mergedSourceIds = input.sourceIds !== undefined ? (Array.isArray(input.sourceIds) ? unique(input.sourceIds.map(String)) : []) : (mergeStrategy === 'current' && targetVariant ? (targetVariant.revision.sourceIds || []) : (candidate.sourceIds || context.sourceIds || []));
    // 采用前重新解析来源：必须存在且属于当前项目；只以本次保留来源的事实支撑候选，移除必要证据后相关事实必须重新核验。
    const projectSources = this.all('SELECT * FROM short_post_sources WHERE project_id=?', batch.project_id);
    const projectSourceIds = new Set(projectSources.map((source) => source.id));
    for (const sourceId of mergedSourceIds) if (!projectSourceIds.has(sourceId)) throw httpError(422, `来源不存在或不属于当前项目：${sourceId}`, { code: 'UNKNOWN_SOURCE', sourceId });
    const originalFacts = context.facts || [];
    const originalFactById = new Map(originalFacts.map((fact) => [fact.factId, fact]));
    const allowedFacts = originalFacts.filter((fact) => mergedSourceIds.includes(fact.sourceId));
    const allowedSourceIds = new Set(mergedSourceIds);
    const selectedRawSources = (context.sourcesRaw || []).filter((source) => allowedSourceIds.has(source.id));
    const removedFactIds = [];
    for (const claim of candidate.claims || []) for (const factId of claim.factIds || []) { const fact = originalFactById.get(String(factId)); if (fact && !mergedSourceIds.includes(fact.sourceId)) removedFactIds.push(String(factId)); }
    const claims = (candidate.claims || []).filter((claim) => { const quote = String(claim?.quote || ''); return quote && (String(mergedBody).includes(quote) || normalize(mergedBody).includes(normalize(quote))); });
    const candidateImagesUsed = input.useCandidateImages === true || (!targetChanged && input.images === undefined && input.keepCurrentImages !== true);
    const basePayload = { ...candidate, channel: targetChannel, body: mergedBody, topics: mergedTopics, images: mergedImages, imageKeys: [], requestedImageKeys: candidateImagesUsed ? (candidate.requestedImageKeys || []) : [], claims, sourceIds: mergedSourceIds };
    const findings = this.evaluateCandidate(basePayload, { ...context, facts: allowedFacts, sourcesRaw: selectedRawSources, contextHash: batch.input_hash, sourceRefs: mergedSourceIds }, targetChannel);
    if (!String(mergedBody).trim()) findings.unshift({ code: 'EMPTY_BODY', severity: 'blocker', message: '当前人工稿正文为空；按“保留最新人工稿”策略不会用候选回填，因此不能采用；可重新填写正文或选择候选覆盖并确认', quote: '' });
    if (originalFacts.length && mergedSourceIds.length === 0) findings.unshift({ code: 'SOURCE_REQUIRED', severity: 'blocker', message: '候选基于来源事实生成；不能清空全部来源后采用，请保留支撑来源或重新生成', quote: '' });
    if (removedFactIds.length) findings.unshift({ code: 'FACT_SOURCE_REMOVED', severity: 'blocker', message: `移除了支撑候选事实的来源，需重新核验：${unique(removedFactIds).join(',')}`, quote: unique(removedFactIds).join(',') });
    // 目标稿变化且默认保留最新人工稿 / 显式候选覆盖时明确提示，需要用户明确确认。
    if (targetChanged) {
      if (mergeStrategy === 'current') findings.unshift({ code: 'TARGET_CHANGED_KEEP_CURRENT', severity: 'warning', requiresAcknowledgement: true, message: '目标稿在生成后被人工修改；当前默认保留最新人工稿，仅采用候选的话题/图片等选项', quote: '最新人工稿' });
      else if (mergeStrategy === 'manual') findings.unshift({ code: 'TARGET_CHANGED_MANUAL_MERGE', severity: 'warning', requiresAcknowledgement: true, message: '目标稿在生成后已被人工修改；你将对比后采用手动合并稿，请确认合并结果', quote: '手动合并稿' });
      else findings.unshift({ code: 'TARGET_CHANGED_OVERWRITE', severity: 'warning', requiresAcknowledgement: true, message: '目标稿在生成后已被人工修改；你选择用候选正文覆盖当前稿，请先对比确认', quote: '覆盖当前稿' });
    }
    for (const finding of findings) finding.riskKey = finding.riskKey || sha(JSON.stringify({ code: finding.code, quote: finding.quote || '', channel: targetChannel, contextHash: batch.input_hash, sourceRefs: mergedSourceIds })).slice(0, 16);
    const blockers = findings.filter((item) => item.severity === 'blocker'); const warnings = findings.filter((item) => item.severity === 'warning');
    const requiredAcknowledgements = warnings.filter((item) => item.requiresAcknowledgement).map((item) => ({ riskKey: item.riskKey, code: item.code, message: item.message }));
    const currentParagraphs = this.paragraphsOf(currentBody); const mergedParagraphs = this.paragraphsOf(mergedBody);
    const maxLen = Math.max(currentParagraphs.length, mergedParagraphs.length); const paragraphDiff = [];
    for (let index = 0; index < maxLen; index += 1) { const before = currentParagraphs[index]?.text || ''; const after = mergedParagraphs[index]?.text || ''; if (before !== after) paragraphDiff.push({ index: index + 1, before, after, change: !before ? 'added' : !after ? 'removed' : 'changed' }); }
    const imageKey = (image) => `${image.materialId}:${image.revision}`; const beforeImages = (targetVariant?.revision.images || []).map(imageKey); const afterImages = mergedImages.map(imageKey);
    const diff = { targetChanged, baseChanged: targetChanged, mergeStrategy, requiresChoice: targetChanged, bodyChanged: currentBody !== mergedBody, paragraphs: paragraphDiff, topicsAdded: mergedTopics.filter((topic) => !(targetVariant?.revision.topics || []).includes(topic)), topicsRemoved: (targetVariant?.revision.topics || []).filter((topic) => !mergedTopics.includes(topic)), imagesAdded: afterImages.filter((key) => !beforeImages.includes(key)), imagesRemoved: beforeImages.filter((key) => !afterImages.includes(key)) };
    const mergeHash = sha(JSON.stringify({ taskId, candidateId: candidateRow.id, candidateRev: candidateRow.candidate_rev, channel: targetChannel, targetVariantId: targetVariant?.id || null, expectedRev, mergeStrategy, mergedBody, mergedTopics, images: mergedImages.map((image) => [image.materialId, image.revision, image.caption || '', image.alt || '']), sourceIds: mergedSourceIds, findings: findings.map((item) => [item.code, item.riskKey]) }));
    return {
      taskId, candidateId: candidateRow.id, candidateRev: candidateRow.candidate_rev, candidateState: candidateRow.state,
      target: { channel: targetChannel, variantId: targetVariant?.id || null, exists: Boolean(targetVariant), currentRev, baseRev: task.base_rev || 0 }, targetChanged,
      merged: { body: mergedBody, topics: mergedTopics, images: mergedImages, sourceIds: mergedSourceIds, imageMode: context.imageMode },
      diff, findings, blockers, warnings, requiredAcknowledgements, canApply: blockers.length === 0, mergeHash,
      facts: allowedFacts, sources: (inputJson.sources || []).filter((source) => mergedSourceIds.includes(source.id)), candidatePayload: candidate,
    };
  }

  apply(taskId, input = {}) {
    const requestId = String(input.requestId || '').trim(); if (!requestId) throw httpError(422, '缺少 requestId');
    if (!input.mergeHash) throw httpError(422, '缺少 mergeHash'); if (input.candidateRev === undefined || input.candidateRev === null) throw httpError(422, '缺少 candidateRev');
    const operation = 'generation:apply'; const paramsHash = sha(JSON.stringify({ taskId, input: { ...input, requestId: undefined } }));
    const existingOp = this.get('SELECT * FROM short_post_operations WHERE account_id=? AND operation=? AND request_id=?', ACCOUNT_ID, operation, requestId);
    if (existingOp) { if (existingOp.params_hash !== paramsHash) throw httpError(409, '同一 requestId 的参数已变化', { code: 'IDEMPOTENCY_CONFLICT' }); return { ...parseJson(existingOp.result_json, {}), replayed: true }; }
    const task = this.taskRow(taskId); const batch = this.get('SELECT * FROM short_post_generation_batches WHERE id=?', task.batch_id); if (!batch) throw httpError(404, '批次不存在');
    const candidateRow = this.candidateRow(taskId, input.candidateRev);
    if (candidateRow.state === 'applied') throw httpError(409, '该候选已采用；如需再次修改请使用恢复历史或重新生成', { code: 'CANDIDATE_ALREADY_APPLIED' });
    if (candidateRow.state !== 'pending') throw httpError(409, '候选已失效或被丢弃，请重新生成', { code: 'CANDIDATE_CHANGED' });
    if (this.get('SELECT 1 FROM short_post_generation_adoptions WHERE task_id=?', taskId)) throw httpError(409, '该任务已有采用记录', { code: 'CANDIDATE_ALREADY_APPLIED' });
    const preview = this.previewApply(taskId, input);
    if (!preview.mergeHash || input.mergeHash !== preview.mergeHash) throw httpError(409, '候选、目标稿、图片或确认项在预览后变化，请重新预览采用', { code: 'PREVIEW_STALE', preview });
    if (preview.blockers.length) throw httpError(422, '候选存在阻断项，不能采用', { code: 'ADOPTION_BLOCKED', findings: preview.findings, preview });
    const acknowledgements = Array.isArray(input.acknowledgements) ? input.acknowledgements.map(String) : [];
    const missingAck = preview.requiredAcknowledgements.filter((item) => !acknowledgements.includes(item.riskKey) && !acknowledgements.includes(item.code));
    if (missingAck.length) throw httpError(422, '存在需人工核对的风险项，请逐项确认后再采用', { code: 'ACKNOWLEDGEMENT_REQUIRED', findings: missingAck, preview });
    const project = this.shortPosts.project(batch.project_id);
    const channel = task.channel; const merged = preview.merged; const now = nowMs(); const nowIso = new Date(now).toISOString();
    const existingVariant = task.target_variant_id ? this.get('SELECT * FROM short_post_variants WHERE id=?', task.target_variant_id) : null;
    if (!existingVariant) { const byChannel = this.get('SELECT id FROM short_post_variants WHERE project_id=? AND channel=?', project.id, channel); if (byChannel) throw httpError(409, '目标渠道稿已在其他窗口创建，请重新预览采用', { code: 'TARGET_CHANGED', existingVariantId: byChannel.id }); }
    const currentRev = existingVariant ? Number(existingVariant.current_rev) : 0;
    if (Number(input.expectedRev ?? currentRev) !== currentRev) throw httpError(409, '目标稿修订已变化，请重新预览采用', { code: 'TARGET_CHANGED', currentRev });
    const variantId = existingVariant?.id || makeId('spv'); const nextRev = currentRev + 1;
    const context = parseJson(batch.input_json, {}).contexts?.[channel]?.context || {};
    const baseManifestIds = existingVariant ? (this.shortPosts.revision(variantId, currentRev).manifestIds || []) : [];
    let adoption; let manifestIds = []; let boundRevision;
    this.tx(() => {
      try {
        if (!existingVariant) this.run('INSERT INTO short_post_variants(id,project_id,channel,current_rev,updated_at) VALUES(?,?,?,?,?)', variantId, project.id, channel, nextRev, now);
        const contentHash = this.shortPosts.contentHash({ body: merged.body, topics: merged.topics, images: merged.images, sourceIds: merged.sourceIds });
        this.run('INSERT INTO short_post_revisions(variant_id,rev,body,topics_json,images_json,source_ids_json,manifest_ids_json,content_hash,base_variant_id,base_rev,edit_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', variantId, nextRev, merged.body, JSON.stringify(merged.topics), JSON.stringify(merged.images), JSON.stringify(merged.sourceIds), '[]', contentHash, variantId, currentRev, 'ai_apply', now);
        if (existingVariant) this.run('UPDATE short_post_variants SET current_rev=?,updated_at=? WHERE id=?', nextRev, now, variantId);
        // 按最终实际采用的图片与来源重建目标独立清单/使用记录；在同一事务内完成，不调用会自行开事务的方法。
        const copied = this.shortPosts.copyFrozenBindingsForVariant({
          sourceVariant: { id: task.id, project_id: project.id, channel }, baseRevision: { rev: nextRev, body: merged.body, images: merged.images, sourceIds: merged.sourceIds, manifestIds: baseManifestIds },
          targetVariantId: variantId, targetChannel: channel, projectLabel: project.label,
        });
        manifestIds = copied.newManifestIds;
        if (manifestIds.length) {
          this.run('UPDATE short_post_revisions SET manifest_ids_json=? WHERE variant_id=? AND rev=?', JSON.stringify(manifestIds), variantId, nextRev);
          this.run('UPDATE short_post_variants SET library_bindings_json=?,updated_at=? WHERE id=?', JSON.stringify(copied.newBindings), nowIso, variantId);
          boundRevision = this.shortPosts.shortPostTargetRevision(this.get('SELECT v.*,p.label,r.body,r.topics_json,r.images_json,r.source_ids_json,r.content_hash FROM short_post_variants v JOIN short_post_projects p ON p.id=v.project_id JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.id=?', variantId));
          for (const manifestId of manifestIds) { const row = this.library.get('SELECT snapshot_json FROM library_manifests WHERE id=?', manifestId); const snapshot = parseJson(row?.snapshot_json, {}); snapshot.target = { kind: 'short_post', id: variantId, revision: boundRevision }; snapshot.copiedFrom = { ...(snapshot.copiedFrom || {}), generationTaskId: task.id, candidateId: candidateRow.id, sourceVariantId: task.target_variant_id || null }; this.library.run('UPDATE library_manifests SET target_revision=?,snapshot_json=?,updated_at=? WHERE id=?', boundRevision, JSON.stringify(snapshot), nowMs(), manifestId); }
        } else {
          // 采用后没有任何实际素材时，清空目标稿的独立绑定记录，避免保留已移除素材的旧绑定。
          this.run("UPDATE short_post_variants SET library_bindings_json='[]',updated_at=? WHERE id=?", nowIso, variantId);
        }
        this.run("UPDATE short_post_candidates SET state='applied',applied_variant_id=?,applied_rev=? WHERE id=?", variantId, nextRev, candidateRow.id);
        this.run("UPDATE short_post_candidates SET state='superseded' WHERE task_id=? AND id<>? AND state='pending'", taskId, candidateRow.id);
        const adoptionId = makeId('spga');
        adoption = { id: adoptionId, taskId, candidateId: candidateRow.id, variantId, rev: nextRev, mergeHash: preview.mergeHash, acknowledgements, manifestIds, sourceRefs: context.sourceIds || [], createdAt: nowIso };
        this.run('INSERT INTO short_post_generation_adoptions(task_id,candidate_id,variant_id,rev,merge_hash,ack_json,source_refs_json,created_at) VALUES(?,?,?,?,?,?,?,?)', taskId, candidateRow.id, variantId, nextRev, preview.mergeHash, JSON.stringify(acknowledgements), JSON.stringify(context.sourceIds || []), now);
        this.run('UPDATE short_post_projects SET updated_at=? WHERE id=?', now, project.id);
        const result = { variantId, rev: nextRev, channel, manifestIds, adoption: { ...adoption, id: undefined }, candidateId: candidateRow.id, mergeHash: preview.mergeHash, replayed: false };
        this.run('INSERT INTO short_post_operations(account_id,operation,request_id,params_hash,status,result_json,created_at) VALUES(?,?,?,?,?,?,?)', ACCOUNT_ID, operation, requestId, paramsHash, 'done', JSON.stringify(result), now);
      } catch (error) { throw error; }
    });
    return { variantId, rev: nextRev, channel, manifestIds, adoption: { taskId, candidateId: candidateRow.id, variantId, rev: nextRev, mergeHash: preview.mergeHash, acknowledgements, manifestIds, sourceRefs: context.sourceIds || [], createdAt: nowIso }, candidateId: candidateRow.id, mergeHash: preview.mergeHash, replayed: false };
  }

  start(intervalMs = 3000) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.busy) return; this.busy = true;
      void this.processTasks({ limit: 2 }).catch(() => {}).finally(() => { this.busy = false; });
    }, intervalMs); this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}
