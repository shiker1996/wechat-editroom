import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { resolvePrompt } from '../../../platform/llm/prompt-registry.mjs';
import { parseModelJson } from '../../../platform/llm/model-json.mjs';
import { normalizeDesignTokens } from '../../../shared/rendering/markdown-renderer.mjs';
import { visualDirectionReference } from '../../../shared/themes/visual-direction-catalog.mjs';
import { validateTypesetDesignScheme } from './typeset-design-scheme.mjs';
import { clearImagePlan } from './image-workflow.mjs';

const clean = markdown => clearImagePlan(String(markdown).replace(/\r\n/g, '\n'));
const hash = text => createHash('sha256').update(text).digest('hex');
const cachePath = dir => path.join(dir, 'article-design.json');

export function readArticleDesign(dir, markdown) {
  try {
    const value = JSON.parse(fs.readFileSync(cachePath(dir), 'utf8'));
    if (value.version !== 1 || value.sourceHash !== hash(clean(markdown)) ||
        !validateTypesetDesignScheme(value.tokens).valid || typeof value.schemeMarkdown !== 'string') return null;
    return value;
  } catch { return null; }
}

export function saveArticleDesign(dir, markdown, design) {
  const check = validateTypesetDesignScheme(design?.tokens);
  if (!check.valid) throw new Error('排版设计方案未通过共享校验：' + check.issues.map(i => i.field + ' ' + i.message).join('；'));
  const tokens = normalizeDesignTokens(design.tokens);
  const schemeMarkdown = String(design.schemeMarkdown || '# 杂志设计方案').slice(0, 16000);
  const value = { version: 1, sourceHash: hash(clean(markdown)), tokens, schemeMarkdown,
    designHash: hash(JSON.stringify([tokens, schemeMarkdown])) };
  fs.mkdirSync(dir, { recursive: true });
  const file = cachePath(dir);
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  return value;
}

export function visualBrief(design) {
  if (!design) return null;
  const { colors, typography, shape } = design.tokens;
  return { direction: design.schemeMarkdown.slice(0, 1200), colors, typography, shape };
}

export async function ensureArticleDesign({ workdir, markdown, workspaceRoot, gateway, store, batchId, candidateId,
  provider, skills, signal, maxOutputTokens = 3200, onProgress = () => {} }) {
  const existing = readArticleDesign(workdir, markdown);
  if (existing) {
    onProgress('沿用当前正文的视觉设计方案');
    return existing;
  }
  onProgress('根据文章题材规划正文、资料图与封面的视觉设计');
  skills ??= Object.fromEntries(['wechat-article-typeset','magazine-design-advisor'].map(skillName =>
    [skillName, loadSkillBundle({workspaceRoot, skillName})]));
  if (skills['wechat-article-typeset'].fallback || skills['magazine-design-advisor'].fallback)
    throw new Error('缺少文章视觉设计技能');
  const designResult = await gateway.complete({ provider, purpose: 'magazine-design', batchId, candidateId, jsonMode: true, signal,
    maxOutputTokens: Math.min(3200, maxOutputTokens), messages: [
      { role: 'system', protected: true, content: `${skills['wechat-article-typeset'].prompt}\n\n## 当前阶段子技能\n${skills['magazine-design-advisor'].prompt}\n\n${visualDirectionReference('article')}\n\n${resolvePrompt('articles.typeset-design-contract').text}\n在 schemeMarkdown 开头说明文章题材、配图构图、信息主次与封面视觉母题。技术教程强调步骤和层级，商业数据强调可比性，纪事强调转折。根据实际内容选择，避免无依据的突出和装饰。` },
      { role: 'user', protected: true, content: clean(markdown).slice(0, 16000) },
    ] });
  signal?.throwIfAborted();
  return saveArticleDesign(workdir, markdown, parseModelJson(designResult,{store,label:'排版设计'}));
}

export function matchesArticleTypeset(design, tokens) {
  if (!design || !validateTypesetDesignScheme(tokens).valid) return false;
  return hash(JSON.stringify(sortKeys(normalizeDesignTokens(tokens)))) === hash(JSON.stringify(sortKeys(design.tokens)));
}
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])]));
  return value;
}
export function matchesArticleCover(design, cover) {
  if (!design || !cover?.designScheme?.tokens) return false;
  const { colors, typography } = design.tokens;
  const target = cover.designScheme.tokens;
  const mapping = { page:'background', text:'text', muted:'muted', accent:'accent', accentSecondary:'accentSecondary', inverseText:'inverseText', codeBackground:'codeBackground' };
  return Object.entries(mapping).every(([a,b]) => typeof colors[b] === 'string' && String(target.colors?.[a]).toLowerCase() === colors[b].toLowerCase())
    && target.typography?.family === typography.family && target.typography?.headingFamily === typography.heading_family;
}
