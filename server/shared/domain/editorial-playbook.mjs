import { createHash } from 'node:crypto';

/**
 * 账号创作策略（Editorial Playbook）。
 *
 * 账号定位只有变成各阶段可执行、可检查的约束才有作用：
 * - 研判/选题读取目标、读者利益、内容承诺与传播判断五问；
 * - 标题读取标题类型、可用信号、禁用表达与近期相似检查参数；
 * - 写作读取按文章类型选择的结构模板；
 * - 复盘读取观察窗口、最小样本与探索比例。
 *
 * 本模块只负责纯数据规范化与格式化，不做文件读写，也不调用模型。
 */

export const EDITORIAL_PLAYBOOK_VERSION = 1;
export const DEFAULT_TITLE_MAX_CHARS = 24;
export const DEFAULT_TITLE_AVOID = Object.freeze(['震惊', '看哭', '紧急', '传疯了', '不转不是中国人']);
export const DEFAULT_TITLE_SIGNALS = Object.freeze(['具体人物或群体', '可核实且有信息量的数字', '事实触发的情绪钩子', '清楚的反差或冲突']);
export const DEFAULT_TITLE_TYPES = Object.freeze(['场景型', '实用型', '反常识型', '观点型']);
export const DEFAULT_READER_STAKES = Object.freeze(['工作', '收入', '效率', '成本', '选择']);
export const PROPAGATION_QUESTIONS = Object.freeze([
  '谁会点击：是否有具体、足够大的目标读者群，以及他们的场景或任务依据？',
  '为什么现在点击：是否存在时效、利益变化或新发现？',
  '哪里有冲突：是否存在预期反差、利益矛盾或认知差异？',
  '读完得到什么：是否有可验证的新事实、新解释或独立判断？',
  '为什么转发：是否能帮助别人、表达观点或分享可复用的经验？',
]);

const STRUCTURE_DEFAULTS = Object.freeze([
  {
    id: 'tech-deep',
    name: '技术深读',
    articleTypes: ['wechat-mp-tech-deep'],
    opening: ['用具体事件、变化或问题开场，尽早交代读者利益', '给出核心判断或这篇文章要回答的问题'],
    sections: [
      { role: '事实底座', task: '只交代理解事件所需的关键事实、来源与边界' },
      { role: '机制解释', task: '解释背后的原因与机制，说明与旧范式或替代方案的关键差异' },
      { role: '证据验证', task: '用案例、数据或对比验证判断，写明前提与反例' },
      { role: '读者影响', task: '分析对目标读者工作、效率、成本或选择的具体影响' },
    ],
    ending: ['回应标题提出的核心问题，给出有边界的判断；不强制争议观点或行动建议'],
  },
  {
    id: 'deep-dive',
    name: '深度分析',
    articleTypes: ['wechat-mp-deep-dive', 'wechat-mp-tech-hotspot', 'wechat-mp-composite'],
    opening: ['用具体事件或场景点出核心矛盾', '亮明与事实相称的判断或读者利益，再给出阅读价值'],
    sections: [
      { role: '事实与核心矛盾', task: '交代发生了什么、与谁有关以及关键事实的来源和边界' },
      { role: '原因与机制', task: '解释为什么会这样，区分已证实事实、合理推断与未知' },
      { role: '影响与利益', task: '说明具体改变了谁的选择、代价或收益，并给出条件' },
      { role: '反方与边界', task: '回应最强反例或替代解释，说明判断适用范围' },
    ],
    ending: ['回扣标题承诺或开头冲突', '留下可截图的判断与一个具体讨论问题；行动建议仅在证据充分且确有选择时给出'],
  },
  {
    id: 'gossip-chill',
    name: '轻松趣闻',
    articleTypes: ['wechat-mp-gossip-chill'],
    opening: ['用轻松具体的场景或细节开场', '点出今天这组趣事的共同笑点'],
    sections: [
      { role: '核心趣事', task: '一条趣事只服务一个笑点，加入可核实的细节或对话' },
      { role: '延伸细节', task: '补充同类现象或对比，不强行拔高行业意义' },
      { role: '轻共鸣', task: '用一句轻吐槽或共鸣收束，不煽情、不人身攻击' },
    ],
    ending: ['用轻松互动问题收尾，例如邀请读者分享相似经历'],
  },
  {
    id: 'tool-practice',
    name: '工具实践',
    articleTypes: [],
    opening: ['用读者的具体任务或痛点开场', '用一句话给出可感知的结果'],
    sections: [
      { role: '效果与证据', task: '给出实测、对比或可复核的证据，说明结果从何而来' },
      { role: '核心功能', task: '只保留最多三个关键能力，每个绑定一个具体场景' },
      { role: '上手步骤', task: '给出可执行的最短路径、前置条件与关键命令' },
      { role: '适用边界', task: '说明不适用的情况、代价、风险或未验证部分' },
    ],
    ending: ['给出与内容相关的收藏、转发或实际使用建议；不夸大未验证效果'],
  },
]);

const DEFAULT_TONE = '专业、具体、克制；通俗解释复杂问题，不堆术语，不制造焦虑';
const DEFAULT_PROMISE = '帮助读者看懂变化、做出判断，并获得可带走的知识或方法';

function asObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
function cleanText(value, max = 500) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).trim().slice(0, max);
}
function cleanList(value, { maxItems = 12, maxChars = 160 } = {}) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => cleanText(typeof item === 'object' && item ? item.name || item.label || '' : item, maxChars)).filter(Boolean))].slice(0, maxItems);
}
function clampNumber(value, fallback, min, max, { integer = false } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const clamped = Math.min(max, Math.max(min, number));
  return integer ? Math.round(clamped) : clamped;
}

function normalizeTemplate(item, index) {
  const raw = asObject(item);
  const id = cleanText(raw.id, 80).replace(/[^\w\u4e00-\u9fff-]+/g, '-').replace(/^-+|-+$/g, '') || `template-${index + 1}`;
  const opening = cleanList(raw.opening, { maxItems: 5, maxChars: 160 });
  const ending = cleanList(raw.ending, { maxItems: 5, maxChars: 160 });
  const sections = (Array.isArray(raw.sections) ? raw.sections : []).map((section) => {
    if (typeof section === 'string') return { role: '', task: cleanText(section, 200) };
    const source = asObject(section);
    return { role: cleanText(source.role || source.name, 40), task: cleanText(source.task || source.description, 200) };
  }).filter((section) => section.role || section.task).slice(0, 8);
  const articleTypes = cleanList(raw.articleTypes || raw.article_types, { maxItems: 6, maxChars: 80 });
  return { id, name: cleanText(raw.name || raw.label, 60) || id, articleTypes, opening, sections, ending };
}

export function defaultStructureTemplates() {
  return STRUCTURE_DEFAULTS.map((item) => ({
    ...item, articleTypes: [...item.articleTypes], opening: [...item.opening],
    sections: item.sections.map((section) => ({ ...section })), ending: [...item.ending],
  }));
}

export function createDefaultEditorialPlaybook(account = {}) {
  const context = asObject(account);
  const guardrails = cleanList(context.voiceGuardrails, { maxItems: 12, maxChars: 160 });
  return {
    version: EDITORIAL_PLAYBOOK_VERSION,
    primaryGoal: '提高目标读者的阅读获得感，并沉淀为持续关注与回访',
    readerStakes: cleanList(context.notificationPolicy?.readerStakes, { maxItems: 8, maxChars: 40 }).length
      ? cleanList(context.notificationPolicy.readerStakes, { maxItems: 8, maxChars: 40 })
      : [...DEFAULT_READER_STAKES],
    contentPromise: cleanText(context.followReason, 300) || cleanText(context.description, 300) || DEFAULT_PROMISE,
    titleStrategy: {
      maxChars: DEFAULT_TITLE_MAX_CHARS,
      preferredTypes: [...DEFAULT_TITLE_TYPES],
      signals: [...DEFAULT_TITLE_SIGNALS],
      avoid: [...DEFAULT_TITLE_AVOID],
      recentWindow: 12,
      similarityThreshold: 0.72,
    },
    structureTemplates: defaultStructureTemplates(),
    defaultTemplateId: '',
    tone: DEFAULT_TONE,
    voiceGuardrails: guardrails.length ? guardrails : ['不写标题党，不夸大事实', '事实与观点分开', '不制造焦虑'],
    learning: {
      windowSize: 30,
      minSample: 8,
      explorationShare: 0.2,
      focusMetrics: ['阅读后关注率', '分享率', '收藏率'],
    },
  };
}

/**
 * 规范化账号 Playbook。缺省字段回落到根据账号上下文派生的默认值；
 * 手写 JSON 的字段类型错误时抛出可读错误，避免坏配置悄悄进入生成链路。
 */
export function normalizeEditorialPlaybook(value, account = {}) {
  const defaults = createDefaultEditorialPlaybook(account);
  const input = value === undefined || value === null ? {} : value;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('editorialPlaybook 必须是对象');
  const title = asObject(input.titleStrategy || input.title_strategy);
  const learning = asObject(input.learning);
  const templates = Array.isArray(input.structureTemplates || input.structure_templates)
    ? (input.structureTemplates || input.structure_templates).map(normalizeTemplate).filter((item) => item.sections.length || item.opening.length || item.ending.length)
    : null;
  const preferredTypes = cleanList(title.preferredTypes ?? title.preferred_types, { maxItems: 8, maxChars: 40 });
  const signals = cleanList(title.signals, { maxItems: 8, maxChars: 80 });
  const avoid = title.avoid === undefined ? defaults.titleStrategy.avoid : cleanList(title.avoid, { maxItems: 20, maxChars: 40 });
  const focusMetrics = cleanList(learning.focusMetrics || learning.focus_metrics, { maxItems: 8, maxChars: 40 });
  return {
    version: EDITORIAL_PLAYBOOK_VERSION,
    primaryGoal: cleanText(input.primaryGoal || input.primary_goal, 300) || defaults.primaryGoal,
    readerStakes: cleanList(input.readerStakes || input.reader_stakes, { maxItems: 8, maxChars: 40 }).length
      ? cleanList(input.readerStakes || input.reader_stakes, { maxItems: 8, maxChars: 40 })
      : defaults.readerStakes,
    contentPromise: cleanText(input.contentPromise || input.content_promise, 300) || defaults.contentPromise,
    titleStrategy: {
      maxChars: clampNumber(title.maxChars ?? title.max_chars, defaults.titleStrategy.maxChars, 8, 60, { integer: true }),
      preferredTypes: preferredTypes.length ? preferredTypes : defaults.titleStrategy.preferredTypes,
      signals: signals.length ? signals : defaults.titleStrategy.signals,
      avoid,
      recentWindow: clampNumber(title.recentWindow ?? title.recent_window, defaults.titleStrategy.recentWindow, 0, 50, { integer: true }),
      similarityThreshold: clampNumber(title.similarityThreshold ?? title.similarity_threshold, defaults.titleStrategy.similarityThreshold, 0.5, 1),
    },
    structureTemplates: templates && templates.length ? templates : defaults.structureTemplates,
    defaultTemplateId: cleanText(input.defaultTemplateId || input.default_template_id, 80),
    tone: cleanText(input.tone, 300) || defaults.tone,
    voiceGuardrails: cleanList(input.voiceGuardrails || input.voice_guardrails, { maxItems: 12, maxChars: 160 }).length
      ? cleanList(input.voiceGuardrails || input.voice_guardrails, { maxItems: 12, maxChars: 160 })
      : defaults.voiceGuardrails,
    learning: {
      windowSize: clampNumber(learning.windowSize ?? learning.window_size, defaults.learning.windowSize, 5, 200, { integer: true }),
      minSample: clampNumber(learning.minSample ?? learning.min_sample, defaults.learning.minSample, 3, 100, { integer: true }),
      explorationShare: clampNumber(learning.explorationShare ?? learning.exploration_share, defaults.learning.explorationShare, 0, 1),
      focusMetrics: focusMetrics.length ? focusMetrics : defaults.learning.focusMetrics,
    },
  };
}

export function resolveEditorialPlaybook(account = {}) {
  const context = asObject(account);
  return normalizeEditorialPlaybook(context.editorialPlaybook ?? context.editorial_playbook, context);
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, canonicalValue(value[key])]));
  }
  return value;
}

/** 对规范化 Playbook 做稳定序列化后计算 sha256；用于区分相同 schemaVersion 下的策略修订。 */
export function editorialPlaybookContentHash(playbook) {
  const normalized = normalizeEditorialPlaybook(playbook);
  return createHash('sha256').update(JSON.stringify(canonicalValue(normalized))).digest('hex');
}

export function createEditorialPlaybookSnapshot(account = {}) {
  const playbook = resolveEditorialPlaybook(account);
  return {
    schemaVersion: 1,
    accountName: cleanText(asObject(account).name, 120),
    playbookSchemaVersion: playbook.version,
    contentHash: editorialPlaybookContentHash(playbook),
    algorithm: 'sha256',
    resolved: playbook,
  };
}

export function formatEditorialPlaybook(playbook) {
  const lines = [
    '## 创作策略（账号 Playbook）',
    `- 主目标：${playbook.primaryGoal}`,
    `- 核心利益：${playbook.readerStakes.join('、')}`,
    `- 内容承诺：${playbook.contentPromise}`,
    `- 标题策略：最多 ${playbook.titleStrategy.maxChars} 字；优先类型：${playbook.titleStrategy.preferredTypes.join('、') || '不限'}；可用信号：${playbook.titleStrategy.signals.join('、') || '不限'}；避免：${playbook.titleStrategy.avoid.join('、') || '无'}`,
    `- 结构模板：${playbook.structureTemplates.map((item) => `${item.name}（${item.id}）`).join('；')}`,
    `- 表达语气：${playbook.tone}`,
    `- 写作边界：${playbook.voiceGuardrails.join('；')}`,
    `- 复盘参数：观察窗口 ${playbook.learning.windowSize} 篇；最小样本 ${playbook.learning.minSample} 篇；探索比例 ${Math.round(playbook.learning.explorationShare * 100)}%；关注指标：${playbook.learning.focusMetrics.join('、')}`,
    '',
    '### 选题传播判断（五问）',
    '以下五问是研判和选题的检查清单，不是新的事实来源。每项判断必须能回指输入素材；缺少依据时写“未知”或降低评价，不得靠模型想象补出人群规模、冲突、数字或转发理由。',
    ...PROPAGATION_QUESTIONS.map((question, index) => `${index + 1}. ${question}`),
  ];
  return lines.join('\n');
}

export function formatPlaybookForStage(account = {}, { stage = '', articleType = '' } = {}) {
  const playbook = resolveEditorialPlaybook(account);
  if (stage === 'title') {
    return {
      primaryGoal: playbook.primaryGoal,
      readerStakes: playbook.readerStakes,
      contentPromise: playbook.contentPromise,
      tone: playbook.tone,
      titleStrategy: {
        maxChars: playbook.titleStrategy.maxChars,
        preferredTypes: playbook.titleStrategy.preferredTypes,
        signals: playbook.titleStrategy.signals,
        avoid: playbook.titleStrategy.avoid,
      },
    };
  }
  if (stage === 'review') {
    return {
      primaryGoal: playbook.primaryGoal,
      readerStakes: playbook.readerStakes,
      contentPromise: playbook.contentPromise,
      tone: playbook.tone,
      voiceGuardrails: playbook.voiceGuardrails,
      reviewFocus: ['标题兑现', '读者利益', '账号一致性', '信息增量与表达边界；传播价值仅作非阻断建议'],
    };
  }
  if (stage === 'drafting') {
    return {
      primaryGoal: playbook.primaryGoal,
      readerStakes: playbook.readerStakes,
      contentPromise: playbook.contentPromise,
      tone: playbook.tone,
      voiceGuardrails: playbook.voiceGuardrails,
      titlePromise: '标题由后续阶段锁定；写作时兑现锁定简报中的命题、冲突、读者后果与证据边界。',
    };
  }
  return { playbook: formatEditorialPlaybook(playbook), propagationQuestions: [...PROPAGATION_QUESTIONS] };
}
