import { collectCandidateImageSources } from './article-image-sources.mjs';
import { internalPlacement, visualCapabilities } from './visual-capabilities.mjs';
import fs from 'node:fs';
import { resolvePrompt } from '../../../platform/llm/prompt-registry.mjs';
import path from 'node:path';
import { completeJsonWithRetry } from '../../../platform/llm/model-json.mjs';
import crypto from 'node:crypto';
import { executeCapability } from '../../../platform/tools/capability-runtime.mjs';

// capability-call: cap_image_cdn_upload
import { createStoreExecutionLogger } from '../../../platform/tools/execution-log.mjs';

const TYPES = new Set(['来源', '资料', '参考']);
const MIME_EXT = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'],
]);
const FILE_EXT_MIME = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'],
]);

function imageSaveError(code, message, action) {
  const error = new Error(message);
  error.code = code;
  error.action = action;
  return error;
}
const PLACEHOLDER_RE = /<!--\s*IMG:([^:|\s]+):(\d+)\s*\|\s*内容:([^|]+)\|\s*建议位置:([^|]+)\|\s*比例:([^|]+)\|\s*出处:([^|]+)\|\s*版权:([^>]+?)\s*-->/g;
const SUPPLY_LIST_RE = /\n*<!--\s*IMAGE-SUPPLY-LIST[\s\S]*?-->\s*$/i;
const PLAN_NONE_RE = /\n*<!--\s*IMAGE-PLAN:none\s*-->\s*$/i;
const IMG_DATA_RE = /<!--\s*IMG-DATA:([^:\s]+:\d+)\s*(\{[\s\S]*?\})\s*-->/g;
const IMG_VISUAL_RE = /<!--\s*IMG-VISUAL:([^:\s]+:\d+)\s*(\{[^\n]*\})\s*-->/g;
const VISUAL_MODES = new Set(['comic', 'manga_datacard', 'er_diagram']);

export const IMAGE_PLAN_SYSTEM=resolvePrompt('articles.image-plan').text;

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive:true });
  const temp = `${filePath}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, filePath);
}

function manifestPath(workdir) { return path.join(workdir, 'image-assets.json'); }

function readManifest(workdir) {
  const filePath = manifestPath(workdir);
  if (!fs.existsSync(filePath)) return { version:1, items:{} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { version:1, items:parsed.items && typeof parsed.items === 'object' ? parsed.items : {} };
  } catch { return { version:1, items:{} }; }
}

export function parseImageGenerateData(markdown) {
  const data = {};
  for (const match of String(markdown).matchAll(IMG_DATA_RE)) {
    try {
      const parsed = JSON.parse(match[2]);
      if (['timeline', 'datacard'].includes(parsed?.kind) && Array.isArray(parsed.items)) {
        data[match[1]] = { kind:parsed.kind, title:String(parsed.title || '').slice(0, 60),
          items:parsed.items.slice(0, 8).map((item) => ({ label:String(item?.label || '').slice(0, 40), value:String(item?.value || '').slice(0, 80) }))
            .filter((item) => item.label && item.value), ...(parsed.style === 'manga' ? { style:'manga' } : {}) };
      } else if (parsed?.kind === 'erdiagram' && Array.isArray(parsed.entities) && Array.isArray(parsed.relationships)) {
        data[match[1]] = sanitizeErDiagram(parsed);
      } else if (parsed?.kind === 'comic' && Array.isArray(parsed.panels)) {
        data[match[1]] = sanitizeComic(parsed);
      }
    } catch { /* 数据注释损坏时按手动供图处理 */ }
  }
  return data;
}

export function parseImagePlaceholders(markdown) {
  const generateData = parseImageGenerateData(markdown);
  const visualModes = {};
  for (const match of String(markdown).matchAll(IMG_VISUAL_RE)) {
    try { const parsed=JSON.parse(match[2]); if(VISUAL_MODES.has(parsed?.mode))visualModes[match[1]]=parsed.mode; } catch {}
  }
  return [...String(markdown).matchAll(PLACEHOLDER_RE)].map((match) => ({
    id:`${match[1]}:${match[2]}`, type:match[1], number:match[2], content:match[3].trim(),
    position:match[4].trim(), ratio:match[5].trim(), suggestedSource:match[6].trim(),
    copyrightAction:match[7].trim(), placeholder:match[0],
    generate:generateData[`${match[1]}:${match[2]}`] || null, visualMode:visualModes[`${match[1]}:${match[2]}`] || null,
  }));
}

function sanitizeGenerate(input) {
  if (!input || typeof input !== 'object') return null;
  if (input.kind === 'erdiagram') return sanitizeErDiagram(input);
  if (input.kind === 'comic') return sanitizeComic(input);
  if (!['timeline', 'datacard'].includes(input.kind)) return null;
  const items = (Array.isArray(input.items) ? input.items : [])
    .map((item) => ({ label:String(item?.label || '').trim().slice(0, 40), value:String(item?.value || '').trim().slice(0, 80) }))
    .filter((item) => item.label && item.value && !item.label.includes('-->') && !item.value.includes('-->'))
    .slice(0, 8);
  if (items.length < 2) return null;
  const title = String(input.title || '').trim().slice(0, 60);
  return { kind:input.kind, title:title || (input.kind === 'timeline' ? '事件时间线' : '数据速览'), items,
    ...(input.style === 'manga' ? { style:'manga' } : {}) };
}

function sanitizeErDiagram(input) {
  const entities = (Array.isArray(input.entities) ? input.entities : []).slice(0, 6).map((entity) => ({
    id:String(entity?.id || '').trim().slice(0, 24), name:String(entity?.name || '').trim().slice(0, 40),
    attributes:(Array.isArray(entity?.attributes) ? entity.attributes : []).slice(0, 4).map((attribute) => ({
      name:String(attribute?.name || '').trim().slice(0, 28), type:String(attribute?.type || '').trim().slice(0, 16),
      key:['PK','FK','UK'].includes(attribute?.key) ? attribute.key : '',
    })).filter((attribute) => attribute.name),
  }));
  const relationships = (Array.isArray(input.relationships) ? input.relationships : []).slice(0, 8).map((edge) => ({
    from:String(edge?.from || '').trim(), to:String(edge?.to || '').trim(), label:String(edge?.label || '').trim().slice(0, 32),
    fromCardinality:String(edge?.fromCardinality || 'one'), toCardinality:String(edge?.toCardinality || 'many'),
  }));
  const ids = new Set(entities.map((entity) => entity.id));
  const cardinalities = new Set(['one','zero_or_one','many','zero_or_many','one_or_many']);
  if (entities.length < 2 || entities.some((entity) => !/^[a-z0-9_-]{1,24}$/i.test(entity.id) || !entity.name)
    || ids.size !== entities.length || relationships.length < 1
    || relationships.some((edge) => !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to || !edge.label
      || !cardinalities.has(edge.fromCardinality) || !cardinalities.has(edge.toCardinality))) return null;
  return { kind:'erdiagram', title:String(input.title || '实体关系图').trim().slice(0, 60), entities, relationships,
    sourceNote:String(input.sourceNote || '').trim().slice(0, 280) };
}

function sanitizeComic(input) {
  const panels = (Array.isArray(input.panels) ? input.panels : []).slice(0, 4).map((panel) => ({
    scene:String(panel?.scene || '').trim().slice(0, 240), narration:String(panel?.narration || '').trim().slice(0, 100),
    dialogue:(Array.isArray(panel?.dialogue) ? panel.dialogue : []).slice(0, 2).map((line) => ({
      speaker:String(line?.speaker || '').trim().slice(0, 24), text:String(line?.text || '').trim().slice(0, 80),
    })).filter((line) => line.speaker && line.text),
  }));
  if (panels.length < 2 || panels.some((panel) => !panel.scene || (!panel.narration && !panel.dialogue.length))) return null;
  return { kind:'comic', title:String(input.title || '漫画配图').trim().slice(0, 60), panels };
}

export function applyImagePlan(markdown, placements = []) {
  const original = String(markdown).replace(SUPPLY_LIST_RE, '').replace(PLAN_NONE_RE, '').trim();
  if (parseImagePlaceholders(original).length) return original;
  const counters = { 来源:0, 资料:0, 参考:0 };
  const accepted = [];
  let output = original;
  for (const raw of Array.isArray(placements) ? placements.slice(0, 4) : []) {
    const type = TYPES.has(raw?.type) ? raw.type : null;
    const exact = String(raw?.afterExact || '').trim();
    const content = String(raw?.content || '').trim();
    if (!type || !exact || !content || !output.includes(exact)) continue;
    counters[type] += 1;
    const number = String(counters[type]).padStart(2, '0');
    const item = {
      id:`${type}:${number}`, type, number, content,
      position:`“${exact.slice(0, 36)}${exact.length > 36 ? '…' : ''}”段后`,
      ratio:String(raw.ratio || '自适应').trim(),
      suggestedSource:String(raw.suggestedSource || '待确认').trim(),
      copyrightAction:String(raw.copyrightAction || '待确认').trim(),
    };
    const marker = `<!-- IMG:${item.id} | 内容:${item.content} | 建议位置:${item.position} | 比例:${item.ratio} | 出处:${item.suggestedSource} | 版权:${item.copyrightAction} -->`;
    const generate = sanitizeGenerate(raw.generate);
    const visualMode = VISUAL_MODES.has(raw.visualMode) ? raw.visualMode : null;
    if ((visualMode === 'comic' && generate?.kind !== 'comic')
      || (visualMode === 'manga_datacard' && !(generate?.kind === 'datacard' && generate?.style === 'manga'))
      || (visualMode === 'er_diagram' && generate?.kind !== 'erdiagram')
      || (generate?.kind === 'comic' && visualMode !== 'comic')
      || (generate?.kind === 'erdiagram' && visualMode !== 'er_diagram')
      || (generate?.kind === 'datacard' && generate.style === 'manga' && visualMode !== 'manga_datacard')) {
      throw new Error(`配图 ${item.id} 的 visualMode 与 generate 规格不匹配`);
    }
    const annotations = [visualMode ? `<!-- IMG-VISUAL:${item.id} ${JSON.stringify({ mode:visualMode })} -->` : '', generate ? `<!-- IMG-DATA:${item.id} ${JSON.stringify(generate)} -->` : ''].filter(Boolean);
    item.marker = annotations.length ? `${marker}\n${annotations.join('\n')}` : marker;
    if (generate) item.generate = generate;
    if (visualMode) item.visualMode = visualMode;
    const anchor = output.indexOf(exact) + exact.length;
    const paragraphEnd = output.indexOf('\n\n', anchor);
    const insertAt = paragraphEnd < 0 ? output.length : paragraphEnd;
    output = `${output.slice(0, insertAt)}\n\n${item.marker}${output.slice(insertAt)}`;
    accepted.push(item);
  }
  if (!accepted.length) return `${original}\n\n<!-- IMAGE-PLAN:none -->`;
  const list = accepted.map((item) => `- ${item.id}｜${item.content}｜建议来源：${item.suggestedSource}｜版权动作：${item.copyrightAction}`).join('\n');
  return `${output.trim()}\n\n<!-- IMAGE-SUPPLY-LIST\n# 配图任务清单\n${list}\n-->`;
}

export function clearImagePlan(markdown) {
  return String(markdown||'')
    .replace(PLACEHOLDER_RE,'')
    .replace(IMG_DATA_RE,'')
    .replace(IMG_VISUAL_RE,'')
    .replace(SUPPLY_LIST_RE,'')
    .replace(PLAN_NONE_RE,'')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}

export function validateExternalImagePlan(markdown, placements) {
  if (!Array.isArray(placements) || placements.length > 4) throw new Error('placements 必须是最多 4 项的数组');
  for (const [index, item] of placements.entries()) {
    const fail = (message) => { throw new Error(`第 ${index + 1} 项：${message}`); };
    if (!item || !TYPES.has(item.type)) fail('类型须为来源、资料或参考');
    for (const key of ['afterExact', 'content', 'ratio', 'suggestedSource', 'copyrightAction']) {
      if (typeof item[key] !== 'string' || !item[key].trim() || item[key].length > 500 || /[|\r\n]|--!?>/.test(item[key])) fail(`${key} 须为不含换行或占位分隔符的非空文本`);
    }
    if (!markdown.includes(item.afterExact)) fail('afterExact 必须逐字出现在终稿中');
    if (markdown.indexOf(item.afterExact) !== markdown.lastIndexOf(item.afterExact)) fail('afterExact 必须唯一定位正文位置');
    const prefix = markdown.slice(0, markdown.indexOf(item.afterExact));
    if ((prefix.match(/^\s*```/gm) || []).length % 2) fail('不能将配图锚定在代码块中');
    if (item.visualMode != null && !VISUAL_MODES.has(item.visualMode)) fail('visualMode 仅支持 comic、manga_datacard、er_diagram');
    if (item.visualMode === 'comic' && item.generate?.kind !== 'comic') fail('comic 模式必须提供漫画分格结构 generate.kind=comic');
    if (item.visualMode === 'manga_datacard' && !(item.generate?.kind === 'datacard' && item.generate?.style === 'manga')) fail('manga_datacard 模式必须提供漫改数据卡 generate.kind=datacard 且 style=manga');
    if (item.visualMode === 'er_diagram' && item.generate?.kind !== 'erdiagram') fail('er_diagram 模式必须提供 generate.kind=erdiagram');
    if (item.generate?.kind === 'comic' && item.visualMode !== 'comic') fail('漫画配图必须标记 visualMode=comic');
    if (item.generate?.kind === 'erdiagram' && item.visualMode !== 'er_diagram') fail('ER 图必须标记 visualMode=er_diagram');
    if (item.generate?.kind === 'datacard' && item.generate?.style === 'manga' && item.visualMode !== 'manga_datacard') fail('漫改风数据卡必须标记 visualMode=manga_datacard');
    if (item.generate != null) {
      const g = item.generate;
      if (!g || typeof g.title !== 'string' || g.title.length > 60) fail('generate 标题无效');
      if (g.style === 'manga' && g.kind !== 'datacard') fail('style=manga 仅适用于漫改风数据卡');
      if (['timeline','datacard'].includes(g.kind)) {
        if (!Array.isArray(g.items) || g.items.length < 2 || g.items.length > 8) fail('数据图必须包含 2–8 项');
        for (const row of g.items) if (!row || typeof row.label !== 'string' || typeof row.value !== 'string' || !row.label.trim() || !row.value.trim() || row.label.length > 40 || row.value.length > 80 || !markdown.includes(row.label) || !markdown.includes(row.value) || /--!?>/.test(row.label + row.value)) fail('数据图的每项标签和值须逐字出现在终稿中且符合长度限制');
      } else if (g.kind === 'erdiagram') {
        if (!Array.isArray(g.entities) || g.entities.length < 2 || g.entities.length > 6 || g.entities.some((entity) => (entity?.attributes || []).length > 4)
          || !Array.isArray(g.relationships) || g.relationships.length < 1 || g.relationships.length > 8 || !sanitizeErDiagram(g)) fail('ER 图须含 2–6 个实体（每个最多 4 个属性）和 1–8 条有效关系');
        if (g.entities.some((entity) => !markdown.includes(String(entity?.name || ''))
          || (entity?.attributes || []).some((attribute) => !markdown.includes(String(attribute?.name || ''))))
          || g.relationships.some((edge) => !markdown.includes(String(edge?.label || '')))) fail('ER 图实体、属性和关系名称须能在终稿中找到依据');
      }
      else if (g.kind === 'comic') { if (!Array.isArray(g.panels) || g.panels.length < 2 || g.panels.length > 4 || !sanitizeComic(g)) fail('漫画必须包含 2–4 格，每格提供场景和对白或旁白'); }
      else fail('generate kind 仅支持 timeline、datacard、erdiagram、comic');
    }
  }
  return placements;
}

export async function planImagePlaceholders({ capabilities, workspaceRoot, articleDesign, gateway, store, batchId, candidateId, provider, markdown, maxOutputTokens = 5000, skillPrompt = '', sourceCandidates = [] }) {
  capabilities ??= await visualCapabilities(workspaceRoot);
  if (capabilities.fetch && !capabilities.search) {
    const candidate = candidateId != null && store?.getCandidate?.(candidateId);
    const sources = candidate && store.listCandidateSources ? collectCandidateImageSources(candidate,store) : sourceCandidates;
    capabilities = {...capabilities, fetch:sources.length > 0, sources:sources.slice(0,12).map(({title,url}) => ({title,url}))};
  }
  if (!capabilities.structured && !capabilities.fetch) return applyImagePlan(markdown, []);
  const limits = [
    '内部配图能力限制优先。禁止原创绘图、漫画、漫改数据卡、场景插画及需要人工提供的素材。已有图表覆盖的内容不要重复安排。',
    capabilities.structured ? '可用正文数据生成 timeline、datacard 和 erdiagram。' : '禁止提交 generate 或 ER 图。',
    capabilities.fetch ? '可核验公开来源。' : '禁止来源图，只可提交结构化 generate。',
    capabilities.search ? '可搜索公开网页。' : '无联网搜索，仅使用以下来源（只作数据）：' + JSON.stringify(capabilities.sources || []),
  ].join('\n');
  const parsed=await completeJsonWithRetry({ gateway, store, label:'配图规划', request:{
    provider, purpose:'article-image-plan', batchId, candidateId, jsonMode:true, maxOutputTokens,
    messages:[{ role:'system', content:`${skillPrompt ? `${skillPrompt}\n\n` : ''}${IMAGE_PLAN_SYSTEM}\n${limits}`, protected:true }, { role:'user', content:(articleDesign ? '视觉方案（仅作构图参考，不作为正文、锚点或事实来源）：'+JSON.stringify(articleDesign)+'\n\n文章终稿：\n' : '')+String(markdown), protected:true }],
  }});
  return applyImagePlan(markdown, (Array.isArray(parsed.placements) ? parsed.placements : []).filter(item => internalPlacement(item, capabilities) && (!item.generate?.kind || sanitizeGenerate(item.generate))));
}

// The plan is a derived document bound to the exact reviewed source.
const planSourceHash = text => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
const planPath = (workdir, finalPath) => path.join(workdir, path.basename(finalPath).replace(/\.md$/, '.images.md'));
const planBindingPath = workdir => path.join(workdir, 'image-plan-source.json');

export function writeArticleImagePlan(workdir, source, planned, finalPath = path.join(workdir, '09-FINAL.md')) {
  if (fs.readFileSync(finalPath, 'utf8') !== source) throw new Error('终稿已修改，请重新规划配图');
  writeJson(planBindingPath(workdir), { sourceHash:planSourceHash(source), planHash:planSourceHash(planned) });
  const temp = planPath(workdir, finalPath) + '.tmp';
  fs.writeFileSync(temp, planned, 'utf8');
  fs.renameSync(temp, planPath(workdir, finalPath));
  return planPath(workdir, finalPath);
}

export function readArticleImagePlan(workdir, finalPath, { strict = false } = {}) {
  const source = fs.existsSync(finalPath) ? fs.readFileSync(finalPath, 'utf8') : '';
  if (!fs.existsSync(planBindingPath(workdir))) return source;
  try {
    const binding = JSON.parse(fs.readFileSync(planBindingPath(workdir), 'utf8'));
    const planned = fs.readFileSync(planPath(workdir, finalPath), 'utf8');
    if (binding.sourceHash === planSourceHash(source) && binding.planHash === planSourceHash(planned)) return planned;
  } catch { /* An incomplete plan must be regenerated. */ }
  if (strict) throw new Error('配图规划已过期或不完整，请重新规划配图');
  return source;
}

export function getImageWorkspace(workdir, options = {}) {
  const articleFinalPath = path.join(workdir, '09-FINAL.md');
  const dailyFinalPath = path.join(workdir, '03-FINAL.md');
  const finalPath = fs.existsSync(articleFinalPath) ? articleFinalPath : dailyFinalPath;
  const markdown = readArticleImagePlan(workdir, finalPath);
  const placeholders = parseImagePlaceholders(markdown);
  const manifest = readManifest(workdir);
  const placeholderItems = placeholders.map((item) => {
    const saved = manifest.items[item.id] || {};
    const cdnReady = /^https:\/\//i.test(saved.url || '');
    return { ...item, ...saved, id:item.id, status:cdnReady ? 'cdn' : saved.localPath && fs.existsSync(saved.localPath) ? 'local' : 'missing' };
  });
  const placeholderIds = new Set(placeholderItems.map((item) => item.id));
  const generatedItems = Object.entries(manifest.items)
    .filter(([id, item]) => !placeholderIds.has(id) && item?.generated)
    .map(([id, saved]) => {
      const cdnReady = /^https:\/\//i.test(saved.url || '');
      return { id, type:saved.type || '生成图', content:saved.content || id, position:saved.position || '正文原图表位置',
        ratio:saved.ratio || '自适应', suggestedSource:saved.suggestedSource || '工作台自动生成',
        ...saved, status:cdnReady ? 'cdn' : saved.localPath && fs.existsSync(saved.localPath) ? 'local' : 'missing' };
    });
  const items = [...placeholderItems, ...generatedItems];
  const existingImages = [...markdown.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => ({ alt:match[1], url:match[2] }));
  // 带有结构化 generate 数据的占位与 Mermaid/ECharts 一样，属于排版阶段自动生成，
  // 不应被当成人工配图拦截排版；只有没有 generate 的占位才需要作者提供素材。
  const automaticPlaceholders = placeholderItems.filter((item) => item.generate);
  const manualUnresolved = placeholderItems.filter((item) => !item.generate && item.status !== 'cdn').map((item) => item.id);
  const generatedPending = [
    ...automaticPlaceholders.filter((item) => item.status !== 'cdn').map((item) => item.id),
    ...generatedItems.filter((item) => item.status !== 'cdn').map((item) => item.id),
  ];
  return { planned:placeholders.length > 0 || PLAN_NONE_RE.test(markdown) || generatedItems.length > 0, total:items.length, ready:items.filter((item) => item.status === 'cdn').length,
    unresolved:[...manualUnresolved, ...generatedPending], manualUnresolved, generatedPending, items, existingImages,
    uploaderAvailable:options.uploaderAvailable ?? null,
    cdnConfigured:options.cdnConfigured ?? null,
    deliveryMode:options.deliveryMode || null };
}

export function registerGeneratedImageAssets(workdir, label, relativeImages = []) {
  const manifest = readManifest(workdir);
  for (const relativeImage of relativeImages) {
    const normalized = String(relativeImage || '').replaceAll('\\', '/');
    const localPath = path.resolve(workdir, normalized);
    const base = path.resolve(workdir);
    if (!localPath.startsWith(`${base}${path.sep}`) || !fs.existsSync(localPath)) continue;
    const stem = path.basename(localPath, path.extname(localPath));
    const id = `生成图:${stem}`;
    const contentHash = crypto.createHash('sha256').update(fs.readFileSync(localPath)).digest('hex');
    const previous = manifest.items[id] || {};
    const unchanged = previous.contentHash === contentHash;
    manifest.items[id] = {
      ...previous, generated:true, manualOverride:false, type:`${label} 图表`, content:`${label} 自动生成图 ${stem}`,
      position:'正文原图表位置', ratio:'自适应', suggestedSource:'工作台自动生成',
      localPath, relativePath:normalized, originalName:path.basename(localPath), mimeType:'image/png',
      contentHash,
      url:unchanged ? previous.url || '' : '',
      key:unchanged ? previous.key || '' : '',
      uploadedAt:unchanged ? previous.uploadedAt || null : null,
      updatedAt:new Date().toISOString(),
    };
  }
  writeJson(manifestPath(workdir), manifest);
  return getImageWorkspace(workdir);
}

export function registerGeneratedSlotImage(workdir, id, localPath, metadata = {}) {
  const workspace = getImageWorkspace(workdir);
  const item = workspace.items.find((entry) => entry.id === id);
  if (!item) throw new Error('图片占位不存在');
  const manifest = readManifest(workdir);
  manifest.items[id] = { ...(manifest.items[id] || {}), generated:true, manualOverride:false, localPath,
    originalName:path.basename(localPath), mimeType:'image/png',
    source:String(metadata.source || '排版阶段确定性生成（正文数据）'), copyright:String(metadata.copyright || '待确认'),
    ...(metadata.generation ? { generation:metadata.generation } : {}),
    // 重新生成后旧 CDN 地址不能继续进入最终 HTML，必须视为新的待上传版本。
    url:'', key:'', uploadedAt:null, updatedAt:new Date().toISOString() };
  writeJson(manifestPath(workdir), manifest);
  return getImageWorkspace(workdir).items.find((entry) => entry.id === id);
}

export function saveImageMetadata(workdir, id, updates = {}) {
  const workspace = getImageWorkspace(workdir);
  const item = workspace.items.find((entry) => entry.id === id);
  if (!item) throw new Error('图片占位不存在');
  const manifest = readManifest(workdir);
  manifest.items[id] = { ...(manifest.items[id] || {}), source:String(updates.source ?? item.source ?? '').trim(),
    copyright:String(updates.copyright ?? item.copyright ?? '').trim(), updatedAt:new Date().toISOString() };
  writeJson(manifestPath(workdir), manifest);
  return getImageWorkspace(workdir).items.find((entry) => entry.id === id);
}

export function saveLocalImage(workdir, id, input, options = {}) {
  const fileExtension = path.extname(String(input.fileName || '')).slice(1).toLowerCase();
  const mimeType = String(input.mimeType || FILE_EXT_MIME.get(fileExtension) || '').toLowerCase();
  const ext = MIME_EXT.get(mimeType);
  if (!ext) throw imageSaveError('IMAGE_MIME_UNSUPPORTED', '仅支持 PNG、JPEG、GIF 或 WebP 图片。', '将 mimeType 设置为 image/png、image/jpeg、image/gif 或 image/webp，并与文件内容一致。');
  const workspace = getImageWorkspace(workdir);
  if (!workspace.items.some((entry) => entry.id === id)) throw imageSaveError('IMAGE_SLOT_NOT_FOUND', '配图占位不存在。', '先调用 jianzi_article_images 读取当前候选的有效 imageId，再重试保存。');
  const bytes = Buffer.from(String(input.base64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (!bytes.length) throw imageSaveError('IMAGE_DATA_EMPTY', '未收到有效的图片数据。', '从原始图片文件重新读取字节并生成完整 Base64，再调用保存工具。');
  if (bytes.length > 8 * 1024 * 1024) throw imageSaveError('IMAGE_TOO_LARGE', '单张图片不能超过 8 MB。', '先将图片缩放或压缩到 8 MB 以下，再重新编码并保存。');
  const valid = mimeType === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : mimeType === 'image/jpeg' ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : mimeType === 'image/gif' ? /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!valid) throw imageSaveError(
    'IMAGE_MIME_MISMATCH',
    `图片文件内容与声明的格式不一致（mimeType: ${mimeType}）。数据可能被截断、损坏，或声明格式与实际文件不同。`,
    '从原始图片文件读取完整字节后重新编码 Base64；不要复制被终端或日志截断的 Base64。确认 PNG 使用 image/png、JPEG 使用 image/jpeg，并将完整 Base64 与对应 mimeType 一起重试。'
  );
  const imageDir = path.join(workdir, 'images'); fs.mkdirSync(imageDir, { recursive:true });
  const localPath = path.join(imageDir, `${id.replace(':', '-')}.${ext}`);
  const temp = `${localPath}.tmp`; fs.writeFileSync(temp, bytes); fs.renameSync(temp, localPath);
  const manifest = readManifest(workdir);
  const generated = options.generated === true;
  const generation = input.generation && typeof input.generation === 'object' ? input.generation : null;
  manifest.items[id] = { ...(manifest.items[id] || {}), localPath, originalName:path.basename(String(input.fileName || localPath)), mimeType,
    source:String(input.source || manifest.items[id]?.source || '').trim(), copyright:String(input.copyright || manifest.items[id]?.copyright || '').trim(),
    // Direct saves are manual replacements even when callers attach generation provenance.
    // Only the capture/asset creation path explicitly marks its output as generated.
    ...(generated
      ? { generated:true, manualOverride:false, ...(generation ? { generation } : {}) }
      : { generated:false, manualOverride:true, generation:{ ...(generation || {}), mode:'manual' } }),
    url:'', key:'', updatedAt:new Date().toISOString() };
  writeJson(manifestPath(workdir), manifest);
  return getImageWorkspace(workdir).items.find((entry) => entry.id === id);
}

export function isCdnConfigurationMissing(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.message || error || '');
  return code === 'DEPENDENCY_MISSING'
    || /插件需要先完成配置|图片 CDN 尚未完成配置|CDN 尚未完成配置/i.test(message);
}

export async function uploadImageToCdn(workdir, id, options = {}) {
  const workspace = getImageWorkspace(workdir);
  const item = workspace.items.find((entry) => entry.id === id);
  if (!item?.localPath || !fs.existsSync(item.localPath)) throw new Error('请先选择并保存本地图片');
  const auditPath = path.join(workdir, 'tool-executions.jsonl');
  const persistExecution=createStoreExecutionLogger(options.store,options);
  const result = await executeCapability({consumerId:'feature.wechat-typeset',capability:'cap_image_cdn_upload',input:{localPath:item.localPath},context:{
    allowedRoots:[workdir],
    authorizedExternalWrite:options.authorizedExternalWrite === true,
    allowedCapabilities:options.allowedCapabilities,
    timeoutMs:120000,
    executionLog:(record) => {
      fs.appendFileSync(auditPath, `${JSON.stringify(record)}\n`, 'utf8');
      persistExecution?.(record);
    },
  }});
  if (result.status === 'error') {
    const error = new Error(`CDN 上传失败：${result.error.message}`);
    error.code = result.error.code || 'CDN_UPLOAD_FAILED';
    throw error;
  }
  const manifest = readManifest(workdir);
  manifest.items[id] = { ...(manifest.items[id] || {}), url:result.data.url, key:result.data.key, uploadedAt:new Date().toISOString(), updatedAt:new Date().toISOString() };
  writeJson(manifestPath(workdir), manifest);
  return getImageWorkspace(workdir).items.find((entry) => entry.id === id);
}

function localImagePlaceholder(id, label = '') {
  const safeId = String(id || '图片').trim() || '图片';
  const safeLabel = String(label || '').replace(/[\r\n]/g, ' ').trim();
  return `![图片占位 · ${safeId}${safeLabel ? `：${safeLabel}` : ''}](image-placeholder:${encodeURIComponent(safeId)})`;
}

export function buildImagesMarkdown(workdir, markdown, options = {}) {
  const manifest = readManifest(workdir);
  const localOnly = options.mode === 'local' || options.imageDeliveryMode === 'local';
  const placeholders = parseImagePlaceholders(markdown);
  const unresolved = [];
  let localPlaceholderCount = 0;
  let output = String(markdown).replace(SUPPLY_LIST_RE, '').replace(PLAN_NONE_RE, '').trim();
  for (const item of placeholders) {
    const saved = manifest.items[item.id] || {};
    if (localOnly) {
      output = output.replace(item.placeholder, localImagePlaceholder(item.id, item.content));
      localPlaceholderCount += 1;
      continue;
    }
    if (!/^https:\/\//i.test(saved.url || '')) { unresolved.push(item.id); continue; }
    output = output.replace(item.placeholder, `![${item.content.replace(/[\[\]]/g, '')}](${saved.url})`);
  }
  for (const [id, saved] of Object.entries(manifest.items)) {
    if (!saved?.generated || !saved.relativePath) continue;
    if (localOnly) {
      output = output.replaceAll(`](${saved.relativePath})`, localImagePlaceholder(id, saved.content || id));
      localPlaceholderCount += 1;
      continue;
    }
    if (!/^https:\/\//i.test(saved.url || '')) { unresolved.push(id); continue; }
    output = output.replaceAll(`](${saved.relativePath})`, `](${saved.url})`);
  }
  if (localOnly) {
    let localIndex = 0;
    output = output.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (match, alt, url) => {
      if (/^image-placeholder:/i.test(url) || /^https:\/\//i.test(url)) return match;
      localIndex += 1;
      return localImagePlaceholder(`本地图片:${String(localIndex).padStart(2, '0')}`, alt || url);
    });
  }
  const nonHttpsImages = [...output.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]).filter((url) => !/^https:\/\//i.test(url) && !/^image-placeholder:/i.test(url));
  return { content:`${output.trim()}\n`, unresolved, nonHttpsImages, localOnly, localPlaceholderCount };
}

export function imageManifestFile(workdir) { return manifestPath(workdir); }
