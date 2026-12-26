import { editorialPlan, visualBrief } from './social-visual-editorial.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { MODEL_JSON_ERROR_CODES, parseModelJson } from '../../../platform/llm/model-json.mjs';
import { visualDirectionReference } from '../../../shared/themes/visual-direction-catalog.mjs';
import { SOCIAL_CARD_DESIGN_SCHEME_SCHEMA, SOCIAL_CARD_DESIGN_SCHEME_VERSION, normalizedSocialCardRole, validateSocialCardDesignScheme } from './social-card-design-scheme-contract.mjs';

const COLOR_MOOD_PROMPT = '先根据具体主题对象、叙事方式、读者感受和要展示的证据/结果选择颜色；contentType 只是流程元数据，不得用它直接套风格。独立判断明暗（明亮/深沉）、冷暖（暖/冷/中性）和饱和度，三者不能绑定推断。将选择写进 contentReading、designLanguage 和 palette。不要把技术、数据、工具或事件类别直接等同于某种颜色；同类内容应按具体对象和表达目的产生不同方案。无论选择何种气质，都必须保证文字清晰可读并通过对比度校验。';
const ORNAMENT_PLAN_PROMPT = '可选提供 ornaments 数组表达本页装饰意图；每项可含 kind、placement、purpose，字段形状示例："ornaments":[{"kind":"frame","placement":"edge","purpose":"呼应页面边界"}]。kind 仅可从 frame、stamp、index、rail、timecode、badge、annotation、perforation、tape、motif 选；placement 仅可从 corner、edge、header、footer、inline、behind-focus、margin 选。若提供，HTML 生成后由浏览器审计检查是否呈现及是否遮挡文字，并按页修复；不要求每页固定数量，缺少装饰规划不得阻断主流程。index 装饰若用于整组页序，不能与共享锚点或页脚再次重复；内容步骤/卡片的序号必须明确是本页内部编号，不得再写成页码。装饰只做视觉层，不新增事实或伪造标签文字。';
const MAX_SCHEME_REPAIR_ATTEMPTS = 3;
const DESIGN_SCHEME_PAGE_FIELDS = Object.keys(SOCIAL_CARD_DESIGN_SCHEME_SCHEMA.properties.pages.items.properties);

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// Limit descriptive prose without changing factual or structural fields.
export function compactVisualDirection(value, max = 220) {
  if (typeof value !== 'string' || value.length <= max) return value;
  const prefix = value.slice(0, max);
  const boundary = Math.max(...['。','；','，',',',' '].map(mark => prefix.lastIndexOf(mark)));
  return prefix.slice(0, boundary >= max * 0.6 ? boundary + 1 : max).trim();
}

function validateScheme(raw, pages, expectedParadigmId) {
  const scheme = raw?.designScheme;
  if (scheme && typeof scheme.visualDirection === 'string') {
    scheme.visualDirection = compactVisualDirection(scheme.visualDirection);
  }
  const result = validateSocialCardDesignScheme({ designScheme: scheme, storyboardPages: pages, expectedParadigmId });
  return { issues: result.issues, warnings: result.warnings || [], scheme };
}

function asMarkdown({ title, channelMode, scheme, audit }) {
  return [
    '# 本篇图文设计方案', '',
    `- 文章：${title}`,
    `- 渠道：${channelMode === 'xiaohongshu' ? '小红书' : '公众号'}`,
    `- 视觉范式：${scheme.paradigmId}`,
    `- 视觉方向：${scheme.visualDirection}`,
    `- 内容判断：主题对象 ${scheme.contentReading.subject}；叙事方式 ${scheme.contentReading.narrative}；读者感受 ${scheme.contentReading.readerFeeling}；视觉锚点 ${scheme.contentReading.visualAnchor}`,
    `- 色彩：底色 ${scheme.palette.background}；卡片 ${scheme.palette.surface}；卡片正文 ${scheme.palette.text}；强调 ${scheme.palette.accent} / ${scheme.palette.accentSecondary}`,
    `- 字体：${scheme.typography.family}；标题 ${scheme.typography.titlePx}px；正文 ${scheme.typography.bodyPx}px；注释 ${scheme.typography.captionPx}px；行高 ${scheme.typography.lineHeight}`,
    `- 版面：${scheme.composition.grid}；密度 ${scheme.composition.density}；节奏 ${scheme.composition.rhythm}；视觉母题 ${scheme.composition.motif}`,
    `- 色彩依据：${scheme.designLanguage.colorLogic}`,
    `- 形状与表面：${scheme.designLanguage.shape}；${scheme.designLanguage.surface}`,
    `- 图形与图像：${scheme.designLanguage.graphics}；${scheme.designLanguage.imageTreatment}`,
    `- 系列锚点：${scheme.sharedAnchors.map((anchor) => `${anchor.id}（${anchor.description}）`).join('；')}`,
    '', '## 分页安排', '',
    ...scheme.pages.map((page) => `${page.page}. ${page.role} / ${page.layout} / ${page.composition}：${page.visualPurpose}；焦点 ${page.focus}；${page.treatment}${page.ornaments?.length ? `；装饰 ${page.ornaments.map((ornament) => `${ornament.kind}@${ornament.placement}（${ornament.purpose}）`).join('、')}` : ''}`),
    '', '## 校验', '',
    `- 方案校验：${audit.valid ? '通过' : '未通过'}；页数、色彩对比、字阶范围和允许版式均已检查。`, '',
    ...(Array.isArray(audit.warnings) && audit.warnings.length ? ['## 设计建议', '', ...audit.warnings.map((warning) => `- ${warning.message}`), ''] : []),
  ].join('\n');
}

export async function generateSocialCardDesignScheme({ gateway, store = null, provider = '', batchId = null, candidateId = null, workdir, title = '', channelMode = 'wechat', contentType = 'event', pages = [], visualPlan = null, paradigm = null, references = '', styleBrief = '', log = () => {} } = {}) {
  if (!paradigm?.id) throw new Error('生成视觉方案前必须先选择视觉范式');
  const runId = `run-social-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const story = (Array.isArray(pages) ? pages : []).map((page, index) => ({
    page: index + 1,
    role: normalizedSocialCardRole(page),
    title: String(page?.title || '').slice(0, 80),
    lead: String(page?.lead || '').slice(0, 120),
    layoutIntent: String(page?.layout_intent || '').slice(0, 120),
    composition: page?.composition || null,
  }));
  if (!story.length) throw new Error('无法为没有页面的故事板生成设计方案');
  const readingPlan = visualPlan || editorialPlan(pages);
  const input = { title, channelMode, contentType, visualBrief, readingPlan, canvas: { width: 375, height: 667 }, pages: story };
  const allowedLayouts = paradigm.supportedLayouts.join('|');
  const system = `你是公众号与小红书图文设计师。针对当前内容独立制定统一视觉方案 v${SOCIAL_CARD_DESIGN_SCHEME_VERSION}。用户已选择结构范式「${paradigm.name}」（${paradigm.id}）：${paradigm.summary}；结构规则：${paradigm.layoutRule}。每页 layout 只能从此列表选择：${allowedLayouts}。封面 role 不代表必须使用 poster；若 poster 不在列表中，必须为封面选择一个允许的版式。范式只决定页面如何组织，绝不代表颜色、字体、材质或美术风格；必须原样返回 paradigmId=${paradigm.id}，并让页级 layout、composition 和节奏体现该结构。\n\n视觉策划必须先于字段填充：完整阅读锁定故事板和事实；提炼本篇独有的内容对象、读者痛点、叙事转折和最值得看见的证据；在内部提出 2–3 个彼此有明显差异、且能由本篇事实解释的视觉概念，比较它们与内容的贴合度、记忆点和可执行性，再选一个作为本篇 art direction。不要把这些备选写入输出。把选中的概念写成具体、可画出来的 visualDirection：说清主视觉母题、视觉隐喻、色彩依据、形状/材质和页面节奏如何一起讲内容；避免只写“科技感、简洁、高级、编辑风”等抽象标签。\n\n再从这个概念推导 palette、typography、composition、designLanguage、2–3 个 sharedAnchors 和逐页方案。sharedAnchors 是重复的视觉识别元素，不要求承载文字或页码；不要用固定模板要求每页同时出现编号轨道和页脚页序。整组页序（如 02/06）每页最多选择一个稳定位置显示；如果某个共享锚点已显示页序，其他锚点和 index 装饰不得再重复页序。内容中的步骤号、卡片序号只在确有语义时保留，并明确它们是本页内部编号，不能伪装成整组页码。主视觉必须表达本页事实或关系；构图可用不对称、尺度反差、叠压、跨页延续等方法，但每项都要服务阅读层级。背景、表面和构图按叙事自然变化；多样性只作设计建议，不能为满足数量机械换色或阻断方案。工具/事件/自定义仅是流程元数据，不直接映射风格；不能因同属数据分析、技术、工具或事件就复用方向。事实只能来自输入；不得更改页序、职责和容量，不得虚构产品界面、截图、人物或使用效果。\n\n只返回紧凑 JSON，形状：{"designScheme":{"schemaVersion":${SOCIAL_CARD_DESIGN_SCHEME_VERSION},"contentReading":{"subject":"","narrative":"","readerFeeling":"","visualAnchor":""},"paradigmId":"${paradigm.id}","visualDirection":"","palette":{"background":"#RRGGBB","surface":"#RRGGBB","text":"#RRGGBB","muted":"#RRGGBB","accent":"#RRGGBB","accentSecondary":"#RRGGBB"},"typography":{"family":"sans|serif|mono","titlePx":34,"bodyPx":14,"captionPx":12,"lineHeight":1.55},"composition":{"grid":"","density":"","rhythm":"","motif":""},"designLanguage":{"colorLogic":"","shape":"","surface":"","graphics":"","imageTreatment":""},"sharedAnchors":[{"id":"series-signature","description":"不重复整组页码的系列视觉标识"},{"id":"surface-detail","description":"无页序数字的共享纹理或图形细节"}],"pages":[{"page":1,"role":"cover|content|ending","visualPurpose":"","layout":"${allowedLayouts}","focus":"","treatment":"","composition":"split-panel","primaryVisual":"large-stat","backgroundMode":"solid-surface","accentPlacement":"left-rail"}]}}。所有必填文本按字段长度上限填写。pages 必须逐页匹配故事板并使用归一职责 cover/content/ending。标记必须是 kebab-case。每页可选提供 0–4 个 ornaments 意图；缺少装饰规划不阻断方案。每页 HTML 后续会由视觉审计检查实际兑现，页级装饰问题交给 HTML 修复。palette.text 是卡片和内容表面上的正文色，只需与 palette.surface 保持至少 4.5:1；画布背景上的标题或文字若直接叠在 palette.background 上，应在页面设计中单独选择对比清晰的颜色，不能要求 palette.text 同时适配相反明暗的背景和卡片。强调色与背景至少 3:1。palette.muted 会被用于说明、标签或页脚等常规字号文字，它和 palette.surface 至少 4.5:1；若把强调色用作常规字号文字，必须与承载它的实际底色至少 4.5:1，否则强调色只能用作底色、线条或装饰，不能直接写在浅色表面上。字号范围：标题30–40px，正文13–16px，注释12–14px，行高1.45–1.7。\n\n## 参考排版规范\n${String(references || '').slice(0, 16000)}`;
  const layoutGuard = String(styleBrief || '').trim().slice(0, 800);
  const messages = [
    { role: 'system', protected: true, content: `${system}${layoutGuard ? `\n\n【版式几何硬约束（来自本次生成配置，优先于视觉概念）】${layoutGuard}` : ''}\n\n${COLOR_MOOD_PROMPT}\n\n${ORNAMENT_PLAN_PROMPT}\n\n${visualDirectionReference('social')}` },
    { role: 'user', protected: true, content: JSON.stringify(input) },
  ];
  const configured = Number(gateway?.config?.providers?.[provider]?.maxOutputTokens)
    || Number(gateway?.config?.providers?.[gateway?.config?.defaultProvider]?.maxOutputTokens)
    || 3000;
  const call = (currentMessages, attempt) => gateway.complete({ provider, purpose: attempt ? 'social-card-design-scheme-repair' : 'social-card-design-scheme', batchId, candidateId, jsonMode: true, thinking: false, temperature: attempt ? 0.1 : 0.25, maxOutputTokens: Math.min(configured, 3600), messages: currentMessages });
  let outputs = [];
  let response;
  let raw;
  try {
    response = await call(messages, 0);
    outputs.push(String(response?.content ?? ''));
    raw = parseModelJson(response, { store, label: '本篇图文设计方案' });
  } catch (error) {
    if (![MODEL_JSON_ERROR_CODES.TRUNCATED, MODEL_JSON_ERROR_CODES.INVALID].includes(error.code)) throw error;
    log('图文设计方案 JSON 未完整返回，正在尝试一次紧凑修复…');
    response = await call([...messages.slice(0, 1), { role: 'system', protected: true, content: '上次 JSON 不完整，请返回完整、紧凑且不带说明的 JSON 对象。' }, ...messages.slice(1)], 1);
    outputs.push(String(response?.content ?? ''));
    raw = parseModelJson(response, { store, label: '本篇图文设计方案修复' });
  }
  let checked = validateScheme(raw, story, paradigm.id);
  let pageNumberingRepairAttempted = false;
  for (let repairAttempt = 1; repairAttempt <= MAX_SCHEME_REPAIR_ATTEMPTS; repairAttempt += 1) {
    const hasPageNumberingWarning = checked.warnings.some((warning) => warning.code === 'PAGE_NUMBERING_REDUNDANT');
    if (!checked.issues.length && (!hasPageNumberingWarning || pageNumberingRepairAttempted)) break;
    if (!checked.issues.length && hasPageNumberingWarning) pageNumberingRepairAttempted = true;
    log(`图文设计方案发现 ${checked.issues.length} 项校验问题、${checked.warnings.length} 项建议，正在自动修复（${repairAttempt}/${MAX_SCHEME_REPAIR_ATTEMPTS}）…`);
    const repairRequest = {
      repairOnly: true,
      issues: checked.issues,
      warnings: checked.warnings,
      requiredPageCount: story.length,
      allowedPageFields: DESIGN_SCHEME_PAGE_FIELDS,
      instruction: '根据校验问题和建议修复并完整重新生成 designScheme。保留所有有效字段和事实，只修问题字段；pages 每项只能使用 allowedPageFields 中列出的键。若有 PAGE_NUMBERING_REDUNDANT，整组页序只保留一个稳定显示位置；其他共享锚点改成无数字的视觉识别元素，移除重复页序的 index ornament；确有意义的内容步骤号保留为本页内部编号。不要把故事板 title 复制到 designScheme.pages；title 是额外字段，必须删除。只返回完整 JSON，不要说明或 Markdown。',
    };
    response = await call([...messages, { role: 'assistant', content: outputs.at(-1) }, { role: 'user', protected: true, content: JSON.stringify(repairRequest) }], repairAttempt);
    outputs.push(String(response?.content ?? ''));
    raw = parseModelJson(response, { store, label: '本篇图文设计方案修复' });
    checked = validateScheme(raw, story, paradigm.id);
  }
  const onlyRedundantPageTitles = checked.issues.length > 0 && checked.issues.every((issue) =>
    issue.code === 'DESIGN_SCHEME_SCHEMA_INVALID' && /^designScheme\.pages\[\d+\]\.title$/.test(issue.field) && issue.message === '不允许额外字段');
  if (onlyRedundantPageTitles) {
    for (const page of raw?.designScheme?.pages || []) delete page.title;
    checked = validateScheme(raw, story, paradigm.id);
    if (!checked.issues.length) log('设计方案修复轮次仍带有冗余页面 title，已移除该非契约字段并复核通过。');
  }
  if (checked.issues.length) {
    const error = new Error(`图文设计方案未通过校验：${checked.issues.map((item) => `${item.field} ${item.message}`).join('；')}`);
    error.code = 'SOCIAL_DESIGN_SCHEME_INVALID';
    error.issues = checked.issues;
    throw error;
  }
  const audit = { valid: true, id: runId, attempts: outputs.length, generatedAt: new Date().toISOString(), checks: ['unified-schema-v5', 'selected-visual-paradigm', 'content-reading-fields', 'shared-anchors', 'storyboard-page-fidelity', 'page-layout-and-visual-markers', 'token-ranges', 'color-contrast'], issues: [], warnings: checked.warnings };
  const scheme = { schemaVersion: SOCIAL_CARD_DESIGN_SCHEME_VERSION, readingPlan, id: runId, title, channelMode, contentType, input: { canvas: input.canvas, pageCount: story.length }, designScheme: checked.scheme, audit };
  scheme.markdown = asMarkdown({ title, channelMode, scheme: checked.scheme, audit });
  if (workdir) {
    const jsonPath = path.join(workdir, 'social-design-scheme.json');
    const markdownPath = path.join(workdir, 'social-design-scheme.md');
    writeJson(jsonPath, { ...scheme, markdown: undefined });
    fs.writeFileSync(markdownPath, `${scheme.markdown}\n`, 'utf8');
    if (store?.upsertArtifact) {
      for (const [kind, filePath] of [['图文设计方案', jsonPath], ['图文设计方案说明', markdownPath]]) {
        const stat = fs.statSync(filePath);
        store.upsertArtifact({ batchId, candidateId, track: 'social_cards', kind, name: path.basename(filePath), path: filePath, size: stat.size, modifiedAt: stat.mtime.toISOString() });
      }
    }
  }
  return scheme;
}
