import { resolveEditorialPlaybook } from '../../../shared/domain/editorial-playbook.mjs';

/**
 * 标题策略库：描述可复用的写法，而不是把所有写法当硬性要素。
 * 账号通过 Playbook.titleStrategy 决定偏好顺序、可用信号和字数上限；
 * 真正采用的写法必须由正文和证据兑现。
 */
export const TITLE_PATTERNS = Object.freeze([
  { id: 'practical', name: '实用型', structure: '读者任务或痛点 + 具体结果', note: '结果需可验证，不能空泛承诺提升。' },
  { id: 'scenario', name: '场景型', structure: '具体场景或对象 + 变化或画面', note: '优先写读者真实遇到的场景。' },
  { id: 'contrarian', name: '反常识型', structure: '常见预期 + 反转或重新解释', note: '反转必须有正文证据，不做虚假反差。' },
  { id: 'opinion', name: '观点型', structure: '核心判断 + 读者能理解的代价或理由', note: '判断需有推断或证据支撑。' },
  { id: 'event', name: '事件型', structure: '具体事件或主体 + 读者利益或影响', note: '只使用已核实且能兑现的事件信息。' },
  { id: 'data', name: '数据型', structure: '可核实数字 + 对照或结论', note: '孤立无感的指标不算冲击数字。' },
  { id: 'story', name: '故事型', structure: '真实经历或细节 + 转悟', note: '只能使用作者确认的经历，不得编造。' },
  { id: 'question', name: '提问型', structure: '核心问题 + 信息差', note: '正文必须回答标题提出的问题。' },
  { id: 'comparison', name: '对比型', structure: '表面 X 与实际 Y / 从 A 到 B', note: '必须表达清楚的变化或差异。' },
  { id: 'list', name: '清单型', structure: '数量 + 对象集合或方法', note: '不在标题中夸大结果的确定性。' },
]);
export const ABSOLUTE_TITLE_MAX_CHARS = 24;

export function titleVisibleLength(value) {
  return Array.from(String(value || '').replace(/\s+/g, '')).length;
}

/** 从已保存文档中取出近期标题；排除当前候选自己的旧终稿，按时间倒序去重后截取窗口。 */
export function selectRecentTitleWindow(documents = [], { batchId = '', candidateId = '', limit = 12 } = {}) {
  const titles = (Array.isArray(documents) ? documents : [])
    .filter((item) => item && item.kind === 'final' && String(item.title || '').trim())
    .filter((item) => !(item.batch_id === batchId && item.candidate_id === candidateId))
    .map((item) => String(item.title).trim());
  return [...new Set(titles)].slice(0, Math.max(0, Number(limit) || 0));
}

function titleCharacters(value) {
  return (String(value || '').toLowerCase().match(/[\u4e00-\u9fffA-Za-z0-9]/g) || []).join('');
}

function titleBigrams(value) {
  const chars = Array.from(titleCharacters(value));
  if (chars.length <= 2) return new Set(chars);
  const result = new Set();
  for (let index = 0; index < chars.length - 1; index += 1) result.add(chars[index] + chars[index + 1]);
  return result;
}

/** 字符二元组 Dice 相似度，用于提示近期标题重复，不作为语义重复的证明。 */
export function titleSimilarity(left, right) {
  const a = titleBigrams(left);
  const b = titleBigrams(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

function compact(value) { return String(value || '').toLowerCase(); }

export function lintTitleCandidate(title, { account = {}, playbook, recentTitles = [] } = {}) {
  const resolved = playbook || resolveEditorialPlaybook(account);
  const text = String(title || '').trim();
  const strategy = resolved.titleStrategy;
  const length = titleVisibleLength(text);
  const effectiveMaxChars = Math.min(strategy.maxChars, ABSOLUTE_TITLE_MAX_CHARS);
  const blockers = [];
  if (!text) blockers.push({ code: 'TITLE_EMPTY', message: '标题为空' });
  if (length > effectiveMaxChars) {
    blockers.push({ code: 'TITLE_TOO_LONG', message: `标题 ${length} 字，超过上限 ${effectiveMaxChars} 字（账号上限 ${strategy.maxChars} 字，通用上限 ${ABSOLUTE_TITLE_MAX_CHARS} 字）` });
  }
  const lower = compact(text);
  const hits = strategy.avoid.filter((word) => word && lower.includes(compact(word)));
  if (hits.length) blockers.push({ code: 'TITLE_AVOID_TERM', message: `标题包含账号禁用表达：${hits.join('、')}` });
  const similarTitles = (Array.isArray(recentTitles) ? recentTitles : [])
    .map((item) => (typeof item === 'string' ? item : item?.title || ''))
    .filter((item) => String(item || '').trim())
    .map((item) => ({ title: item, similarity: Number(titleSimilarity(text, item).toFixed(3)) }))
    .filter((item) => item.similarity >= strategy.similarityThreshold)
    .sort((left, right) => right.similarity - left.similarity);
  if (similarTitles.length) {
    blockers.push({ code: 'TITLE_RECENT_DUPLICATE', message: `标题与近期标题高度相似：${similarTitles.map((item) => `${item.title}（${item.similarity}）`).join('；')}` });
  }
  return {
    title: text, length, maxChars: effectiveMaxChars, pass: blockers.length === 0,
    blockers, similarTitles,
    signals: {
      hasNumber: /\d/.test(text),
      hasQuestion: /[?？]|为什么|怎么|如何|能否|是否/.test(text),
      hasContrast: /不是|而是|反而|却|从.+到|表面|实际|原来|竟|越.+越/.test(text),
    },
  };
}

/**
 * 根据账号标题策略检查全部候选，并在模型推荐违反硬约束时改选第一个合规候选。
 * 只做确定性、可解释的检查；是否“有爆款相”不由这里打分。
 */
export function applyTitleStrategyLint(plan, { account = {}, playbook, recentTitles = [], coreKeywords = [] } = {}) {
  const resolved = playbook || resolveEditorialPlaybook(account);
  const candidates = Array.isArray(plan?.titleCandidates) ? plan.titleCandidates : [];
  const checks = candidates.map((item) => lintTitleCandidate(item?.title, { playbook: resolved, recentTitles }));
  const originalSelectedTitle = String(plan?.selectedTitle || '');
  const indexOfSelected = candidates.findIndex((item) => item?.title === originalSelectedTitle);
  let selectedIndex = indexOfSelected >= 0 ? indexOfSelected : (candidates.length ? 0 : -1);
  let selectionAdjusted = false;
  if (selectedIndex >= 0 && !checks[selectedIndex].pass) {
    const anchor = compact(plan?.hotspotAnchor);
    const allCompliant = checks.map((check, index) => ({ check, index })).filter(({ check }) => check.pass);
    const withAnchor = anchor ? allCompliant.filter(({ check }) => compact(check.title).includes(anchor)) : allCompliant;
    // 优先保留热点锚点；若合规候选都不含锚点，仍选择第一个合规候选，避免保留违规标题。
    const compliant = withAnchor.length ? withAnchor : allCompliant;
    if (compliant.length) {
      selectedIndex = compliant[0].index;
      selectionAdjusted = true;
    }
  }
  const selectedTitle = selectedIndex >= 0 ? candidates[selectedIndex].title : originalSelectedTitle;
  const anchor = compact(plan?.hotspotAnchor);
  const anchorPreserved = !anchor || compact(selectedTitle).includes(anchor);
  const selectedCheck = selectedIndex >= 0 ? checks[selectedIndex] : lintTitleCandidate(selectedTitle, { playbook: resolved, recentTitles });
  const advisory = [];
  if (candidates.length && (candidates.length < 6 || candidates.length > 10)) {
    advisory.push({ code: 'TITLE_CANDIDATE_COUNT', message: `候选数 ${candidates.length}，建议每篇 6–10 个并覆盖不同标题类型` });
  }
  const keywords = (Array.isArray(coreKeywords) ? coreKeywords : []).filter(Boolean);
  if (keywords.length && !keywords.some((keyword) => compact(selectedTitle).includes(compact(keyword)))) {
    advisory.push({ code: 'TITLE_KEYWORD_MISSING', message: `推荐标题未自然包含核心关键词：${keywords.join('、')}` });
  }
  return {
    ...plan,
    selectedTitle,
    ...(!anchorPreserved ? { hotspotAnchorStatus: 'title_anchor_missing' } : {}),
    titleLint: {
      pass: selectedCheck.pass,
      originalSelectedTitle,
      selectedTitle,
      selectionAdjusted,
      anchorDropped: !anchorPreserved,
      candidateCount: candidates.length,
      maxChars: Math.min(resolved.titleStrategy.maxChars, ABSOLUTE_TITLE_MAX_CHARS),
      similarityThreshold: resolved.titleStrategy.similarityThreshold,
      selectedBlockers: selectedCheck.blockers,
      advisories: advisory,
      checks,
    },
  };
}

/**
 * 终审修订可能直接改写标题。最终锁定后始终重跑同一套标题硬约束，
 * 返回与最终标题一致的 titleLint，供 03-title-lint.json 与发布门禁使用。
 */
export function revalidateTitleAfterReview(plan, finalTitle, { account = {}, playbook, recentTitles = [] } = {}) {
  const resolved = playbook || resolveEditorialPlaybook(account);
  const title = String(finalTitle || '').trim();
  const check = lintTitleCandidate(title, { playbook: resolved, recentTitles });
  const previousPlan = plan && typeof plan === 'object' ? plan : {};
  const previousLint = previousPlan.titleLint && typeof previousPlan.titleLint === 'object' ? previousPlan.titleLint : {};
  const previousSelectedTitle = String(previousLint.selectedTitle || previousPlan.selectedTitle || '');
  const titleCandidates = Array.isArray(previousPlan.titleCandidates) ? [...previousPlan.titleCandidates] : [];
  if (title && !titleCandidates.some((item) => String(item?.title || '') === title)) {
    titleCandidates.push({ title, reason: '审稿定点修订后的发布标题', pattern: '', signals: [], evidence_basis: '' });
  }
  return {
    ...previousPlan,
    selectedTitle: title,
    titleCandidates,
    titleLint: {
      ...previousLint,
      pass: check.pass,
      selectedTitle: title,
      previousSelectedTitle,
      finalTitleChangedByReview: title !== previousSelectedTitle,
      selectionAdjusted: title !== previousSelectedTitle ? false : Boolean(previousLint.selectionAdjusted),
      selectedBlockers: check.blockers,
      checks: [...(Array.isArray(previousLint.checks) ? previousLint.checks : []).filter((item) => item?.title !== title), check],
    },
  };
}

/** 标题硬约束未通过的发布门禁问题；由成稿流水线并入本地交付问题清单。 */
export function titleGateIssue(titleLint) {
  if (!titleLint || titleLint.pass !== false) return null;
  const detail = (Array.isArray(titleLint.selectedBlockers) ? titleLint.selectedBlockers : [])
    .map((item) => typeof item === 'string' ? item : item?.message || '').filter(Boolean).join('；');
  return { type: 'title', message: `标题策略校验未通过：${detail || '最终标题不满足账号标题硬约束，需人工修订后重新校验'}` };
}

export function buildTitleStrategyInstruction(account = {}) {
  const playbook = resolveEditorialPlaybook(account);
  const strategy = playbook.titleStrategy;
  const patternList = TITLE_PATTERNS.map((item) => `${item.name}（${item.structure}）`).join('；');
  const preferred = strategy.preferredTypes;
  const signals = strategy.signals;
  return [
    '## 账号标题策略（运行时 Playbook）',
    `当前账号的主目标是：${playbook.primaryGoal}；核心读者利益：${playbook.readerStakes.join('、')}。`,
    `每篇生成 6–10 个不同写法的标题候选，覆盖适合当前素材的标题类型，并推荐一个。优先类型：${preferred.join('、') || '不限'}。可用标题类型：${patternList}。`,
    `可用信号（按素材选用，不强制齐全）：${signals.join('、') || '不限'}。避免表达：${strategy.avoid.join('、') || '无'}。严格不超过 ${Math.min(strategy.maxChars, ABSOLUTE_TITLE_MAX_CHARS)} 字（按标题可见字符计数，不计空白；账号上限 ${strategy.maxChars} 字，通用上限 ${ABSOLUTE_TITLE_MAX_CHARS} 字）。`,
    `每个候选除 title、reason 外，尽量填写 pattern（标题类型名）、signals（实际用到的信号）和 evidence_basis（正文或事实材料中的依据）。没有依据时不写，不得为了凑信号制造数字、人物、情绪或冲突。`,
    `检查近期标题（payload.recent_titles），不得与其中任一标题高度相似；是否兑现正文由标题锁定后的确定性检查与审稿共同核对。`,
  ].join('\n');
}
