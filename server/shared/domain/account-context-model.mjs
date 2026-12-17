import { formatEditorialPlaybook, normalizeEditorialPlaybook, resolveEditorialPlaybook } from './editorial-playbook.mjs';

/**
 * 账号上下文领域模型。
 *
 * 这里只保存默认值、字段规范和面向模型的纯格式化逻辑，不负责文件、缓存或工作区访问。
 */

const EDITABLE_FIELDS = new Set([
  'name', 'description', 'readerProfile', 'contentPillars', 'voiceGuardrails',
  'packagingModes', 'followReason', 'conversionBridge', 'differentiators',
  'articleFramework', 'contentRatio', 'distributionStrategy', 'notificationPolicy', 'scoring',
  'editorialCategories', 'editorialPlaybook',
]);

export function getDefaultAccountContext() {
  return {
    name: '我的公众号',
    description: '面向日常使用电脑的知识工作者，分享实用工具、效率方案与科技变化',
    readerProfile: '主要服务普通职场人和泛科技知识工作者；开发者与技术从业者是重点子受众和专业视角来源',
    contentPillars: ['AI/技术动态', '大厂战略分析', '行业深度', '职场与成长'],
    editorialCategories: [
      { name: '产品与技术动态', description: '产品发布、技术变化与具体技术事件' },
      { name: '大厂与商业战略', description: '大厂业务布局、竞争、合作、收购与经营决策' },
      { name: '职场与组织变化', description: '岗位、薪酬、裁员、管理制度和工作方式变化' },
      { name: '开源项目与开发者生态', description: '开源项目、开发者社区和生态变化' },
      { name: '行业趋势与市场变化', description: '跨主体或跨时间的行业发展、市场结构与采用信号' },
      { name: '政策与公共议题', description: '监管、公共治理及对目标读者有明确影响的公共事件' },
    ],
    voiceGuardrails: [
      '不写标题党，不夸大事实',
      '保持客观中立的分析立场',
      '有信息增量，不重复已知结论',
    ],
    packagingModes: ['搜索型', '分享型', '双栖型', '推荐型', '通知型'],
    followReason: '关注后可获得持续的技术行业深度分析和独家观察视角',
    conversionBridge: '文末可承接课程推荐、行业报告或社群引流',
    distributionStrategy: {
      recommendation: {
        purpose: '拉新、分享、收藏与搜索长尾',
        preferredTopics: ['工具', '开源项目', '工程实践'],
        titleRule: '场景痛点 + 可信证据 + 可获得结果',
      },
      notification: {
        purpose: '维护存量读者与表达账号判断',
        preferredTopics: ['职场变化', '平台事件', '读者切身利益'],
        titleRule: '事件 + 对目标读者的直接影响',
      },
      experiment: {
        purpose: '验证新栏目、新角度和不确定需求',
        preferredTopics: ['新技术认知', '弱相关热点的新切口'],
        titleRule: '明确待验证的问题，不伪装成已确认需求',
      },
    },
    notificationPolicy: {
      minimumMatchedCriteria: 2,
      minimumNotificationFit: 4,
      minimumFactSupport: 4,
      maxPerBatch: 2,
      blockedRiskLevels: ['高', '较高'],
      readerStakes: ['工作', '收入', '岗位', '效率', '成本', '选择'],
      criteria: [
        '影响读者的工作或选择',
        '标题能说明为什么与读者有关',
        '除新闻复述外有明确判断或行动增量',
      ],
    },
  };
}

export function formatAccountContext(context = getDefaultAccountContext()) {
  const ctx = context || {};
  const parts = [];
  if (ctx.name) parts.push(`## 账号信息\n- 名称：${ctx.name}`);
  if (ctx.description) parts.push(`- 简介：${ctx.description}`);
  if (ctx.readerProfile) parts.push(`- 核心读者：${ctx.readerProfile}`);
  if (ctx.contentPillars?.length) parts.push(`\n## 内容支柱\n${ctx.contentPillars.map((p, i) => `${i + 1}. ${p}`).join('\n')}`);
  if (ctx.editorialCategories?.length) parts.push(`\n## 选题分类\n${ctx.editorialCategories.map((item) => typeof item === 'string' ? `- ${item}` : `- ${item.name}：${item.description}`).join('\n')}`);
  if (ctx.voiceGuardrails?.length) parts.push(`\n## 风格约束\n${ctx.voiceGuardrails.map((g) => `- ${g}`).join('\n')}`);
  if (ctx.packagingModes?.length) parts.push(`\n## 包装模式\n可用模式：${ctx.packagingModes.join('、')}。搜索型优先使用真实主体和事件词，分享型突出冲突和切身影响。`);
  if (ctx.followReason) parts.push(`\n## 关注理由\n${ctx.followReason}`);
  if (ctx.conversionBridge) parts.push(`\n## 转化承接\n${ctx.conversionBridge}`);
  if (ctx.differentiators?.length) parts.push(`\n## 差异化定位\n${ctx.differentiators.map((d) => `- ${d}`).join('\n')}`);
  if (ctx.articleFramework?.length) parts.push(`\n## 习惯文章结构\n${ctx.articleFramework.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
  if (ctx.contentRatio && typeof ctx.contentRatio === 'object') parts.push(`\n## 内容配比\n${Object.entries(ctx.contentRatio).map(([k, v]) => `- ${k}：约 ${v}`).join('\n')}`);
  if (ctx.distributionStrategy && typeof ctx.distributionStrategy === 'object') {
    const laneNames = { recommendation: '推荐池', notification: '通知池', experiment: '实验池' };
    const lanes = Object.entries(ctx.distributionStrategy).map(([key, lane]) => {
      if (!lane || typeof lane !== 'object') return '';
      const lines = [`### ${laneNames[key] || key}`];
      if (lane.purpose) lines.push(`- 目标：${lane.purpose}`);
      if (Array.isArray(lane.preferredTopics) && lane.preferredTopics.length) lines.push(`- 优先内容：${lane.preferredTopics.join('、')}`);
      if (lane.titleRule) lines.push(`- 标题规则：${lane.titleRule}`);
      return lines.join('\n');
    }).filter(Boolean);
    if (lanes.length) parts.push(`\n## 分发策略\n${lanes.join('\n\n')}`);
  }
  if (ctx.notificationPolicy && typeof ctx.notificationPolicy === 'object') {
    const policy = ctx.notificationPolicy;
    const lines = [];
    if (Number.isFinite(Number(policy.minimumMatchedCriteria))) lines.push(`- 最少满足条件数：${Number(policy.minimumMatchedCriteria)}`);
    if (Number.isFinite(Number(policy.minimumNotificationFit))) lines.push(`- 最低通知适配分：${Number(policy.minimumNotificationFit)}/5`);
    if (Number.isFinite(Number(policy.minimumFactSupport))) lines.push(`- 最低事实支持分：${Number(policy.minimumFactSupport)}/5`);
    if (Number.isFinite(Number(policy.maxPerBatch))) lines.push(`- 每批通知池上限：${Number(policy.maxPerBatch)} 条（允许为空）`);
    if (Array.isArray(policy.blockedRiskLevels) && policy.blockedRiskLevels.length) lines.push(`- 禁止进入通知池的风险等级：${policy.blockedRiskLevels.join('、')}`);
    if (Array.isArray(policy.readerStakes) && policy.readerStakes.length) lines.push(`- 读者利益：${policy.readerStakes.join('、')}`);
    if (Array.isArray(policy.criteria) && policy.criteria.length) lines.push(...policy.criteria.map((item, index) => `${index + 1}. ${item}`));
    if (lines.length) parts.push(`\n## 通知资格\n${lines.join('\n')}`);
  }
  parts.push(`\n${formatEditorialPlaybook(resolveEditorialPlaybook(ctx))}`);
  return parts.join('\n');
}

function cleanText(value, field) {
  if (value === undefined) return undefined;
  if (value === null) return '';
  if (typeof value !== 'string') throw new Error(`${field} 必须是文本`);
  return value.trim();
}

function cleanList(value, field) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${field} 必须是数组`);
  return value.map((item) => {
    if (typeof item !== 'string') throw new Error(`${field} 只能包含文本`);
    return item.trim();
  }).filter(Boolean);
}

function hasText(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

export function normalizeAccountPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('账号配置必须是对象');
  const patch = {};
  for (const [key, value] of Object.entries(input)) {
    if (!EDITABLE_FIELDS.has(key)) continue;
    if (key === 'editorialCategories') {
      if (!Array.isArray(value)) throw new Error(`${key} 必须是数组`);
      const categories = value.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${key} 项必须包含 name 和 description`);
        const name = cleanText(item.name, `${key}.name`);
        const description = cleanText(item.description, `${key}.description`);
        if (!name || name.length > 30 || name.includes('|')) throw new Error('分类名称必填、不能超过 30 字且不能包含 |');
        if (!description || description.length > 200) throw new Error('分类说明必填且不能超过 200 字');
        return { name, description };
      });
      const names = categories.map((item) => item.name);
      if (categories.length < 2 || categories.length > 12) throw new Error('选题分类数量须为 2 至 12 个');
      if (new Set(names).size !== names.length) throw new Error('选题分类名称不能重复');
      patch[key] = categories;
    } else if (['contentPillars', 'voiceGuardrails', 'packagingModes', 'differentiators', 'articleFramework'].includes(key)) {
      patch[key] = cleanList(value, key);
    } else if (key === 'editorialPlaybook') {
      if (value === null) { patch[key] = null; continue; }
      if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error(`${key} 必须是对象`);
      patch[key] = value === undefined ? undefined : normalizeEditorialPlaybook(value);
    } else if (['contentRatio', 'distributionStrategy', 'notificationPolicy', 'scoring'].includes(key)) {
      if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error(`${key} 必须是对象`);
      patch[key] = value;
    } else {
      patch[key] = cleanText(value, key);
    }
  }
  return patch;
}

export function isAccountContextConfigured(context) {
  return Boolean(context)
    && hasText(context.name)
    && hasText(context.description)
    && hasText(context.readerProfile)
    && Array.isArray(context.contentPillars)
    && context.contentPillars.length > 0;
}
