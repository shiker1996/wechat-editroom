/**
 * 账号级复盘实验：把发布数据变成“可验证假设”，而不是自动改策略。
 * 只做确定性统计与候选实验单生成；不调用模型，不写配置。
 */

function metricNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function finiteNumbers(values) {
  return values.map(metricNumber).filter((value) => value !== null);
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return Number((sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower)).toFixed(2));
}

function ratePerThousand(rows, field) {
  return rows.flatMap((item) => {
    const count = metricNumber(item?.reads), value = metricNumber(item?.[field]);
    return count !== null && count > 0 && value !== null ? [value / count * 1000] : [];
  }).sort((a, b) => a - b);
}

/** 单组样本的描述统计。缺失指标不填 0：阅读中位为 null、对应 available_metrics 为 false。 */
export function computeAccountBaseline(items = [], { minSample = 8 } = {}) {
  const rows = Array.isArray(items) ? items : [];
  const reads = finiteNumbers(rows.map((item) => item?.reads)).sort((a, b) => a - b);
  const followRates = ratePerThousand(rows, 'follows_after_read');
  const shareRates = ratePerThousand(rows, 'shares');
  const hasMetric = (field) => rows.some((item) => metricNumber(item?.[field]) !== null);
  const hasAny = (fields) => rows.some((item) => fields.some((field) => metricNumber(item?.[field]) !== null));
  return {
    sample_count: rows.length,
    reads_sample_count: reads.length,
    confidence: reads.length >= minSample ? 'sufficient' : 'insufficient',
    min_sample: minSample,
    reads_median: quantile(reads, 0.5),
    reads_p90: quantile(reads, 0.9),
    follows_per_thousand_reads_median: quantile(followRates, 0.5),
    shares_per_thousand_reads_median: quantile(shareRates, 0.5),
    available_metrics: {
      reads: reads.length > 0,
      share_rate: shareRates.length > 0,
      follow_rate: followRates.length > 0,
      exposure: hasAny(['exposure', 'impressions']),
      open_rate: hasMetric('open_rate'),
      completion_rate: hasMetric('completion_rate'),
      favorites_rate: hasAny(['favorites', 'favorites_count', 'favorites_rate']),
      publish_time: rows.some((item) => Boolean(item?.published_date || item?.published_at || item?.publish_time)),
      traffic_source: rows.some((item) => Boolean(item?.channel || item?.source_channel || item?.traffic_source)),
    },
    metric_note: '只使用当前数据中实际可获得的指标；缺失指标保持 null/false，不填 0、不参与结论。confidence 按有效阅读样本数计算；基线是本账号历史样本的描述统计，不是平台算法或因果结论。',
  };
}

/**
 * 有显式分发池时优先使用。否则公众号导出的 notified 只证明是否通知：
 * notified=true → 通知池；notified=false → 未通知（不能据此推断获得推荐流量）；缺失 → 未标记。
 * 只有明确的分发记录（distribution_lane 等）才可归入推荐池。
 */
export function distributionPoolOf(item = {}) {
  const explicit = item?.distribution_lane ?? item?.distributionLane ?? item?.distribution_pool ?? item?.distributionPool;
  if (typeof explicit === 'string' && explicit.trim()) {
    const text = explicit.trim();
    if (/通知/.test(text)) return '通知池';
    if (/推荐/.test(text)) return '推荐池';
    if (/实验/.test(text)) return '实验池';
    return text;
  }
  const notified = item?.notified;
  if (notified === null || notified === undefined || notified === '') return '未标记';
  if (notified === true || notified === 1 || notified === '1' || notified === 'true') return '通知池';
  if (notified === false || notified === 0 || notified === '0' || notified === 'false') return '未通知';
  return '未标记';
}

/** 按发布时间倒序取最近 windowSize 篇；日期相同按 metric_id 倒序，再按原输入顺序。 */
export function selectObservationWindow(items = [], windowSize = 30) {
  const rows = Array.isArray(items) ? items : [];
  const size = Math.max(1, Math.floor(Number(windowSize) || 30));
  return rows.map((item, index) => ({ item, index, date: String(item?.published_date || item?.published_at || '') }))
    .sort((left, right) => right.date.localeCompare(left.date)
      || Number(right.item?.metric_id || 0) - Number(left.item?.metric_id || 0)
      || left.index - right.index)
    .slice(0, size)
    .map((entry) => entry.item);
}

/**
 * 账号级分层基线：最近 windowSize 篇样本的总体统计 + 按分发池分开的统计。
 * 当前账号范围由工作区 account-context 决定（单工作区单账号）。
 */
export function buildAccountBaseline(items = [], { windowSize = 30, minSample = 8, accountName = '' } = {}) {
  const rows = Array.isArray(items) ? items : [];
  const windowItems = selectObservationWindow(rows, windowSize);
  const dates = windowItems.map((item) => String(item?.published_date || item?.published_at || '')).filter(Boolean).sort();
  const grouped = new Map();
  for (const item of windowItems) {
    const pool = distributionPoolOf(item);
    if (!grouped.has(pool)) grouped.set(pool, []);
    grouped.get(pool).push(item);
  }
  const order = ['推荐池', '通知池', '未通知', '实验池', '未标记'];
  const poolNames = [...order.filter((name) => grouped.has(name)), ...[...grouped.keys()].filter((name) => !order.includes(name)).sort()];
  const pools = {};
  for (const name of poolNames) pools[name] = computeAccountBaseline(grouped.get(name), { minSample });
  return {
    schema_version: 2,
    account_name: String(accountName || rows.find((item) => item?.account_name)?.account_name || ''),
    account_scope: 'workspace',
    window_size: Math.max(1, Math.floor(Number(windowSize) || 30)),
    window: {
      total_candidates: rows.length,
      included_count: windowItems.length,
      excluded_count: rows.length - windowItems.length,
      truncated: windowItems.length < rows.length,
      start_date: dates[0] || '',
      end_date: dates.at(-1) || '',
      ordering: 'published_date_desc_then_metric_id_desc',
    },
    overall: computeAccountBaseline(windowItems, { minSample }),
    pools,
    note: '基线只统计最近 windowSize 篇并优先按分发池分开比较；不同池的推荐/通知机制不同，不应混算成同一表现基线。notified=false 只代表未通知，归入“未通知”而不是“推荐池”；只有存在明确分发记录时才归入推荐池。仅供参考，不代表因果。',
  };
}

function hypothesisFor(variable, label, pool = '') {
  const scope = pool ? `在${pool}` : '在本账号';
  if (variable === 'title') return `${scope}，标题结构“${label}”可能比当前默认写法带来更高的阅读或关注转化。`;
  if (variable === 'topic') return `${scope}，题材“${label}”可能值得在下一轮内容计划中继续验证。`;
  return `${scope}，正文特征“${label}”可能与更好的阅读或关注表现相关。`;
}

function suggestionFor(variable, item, { minSample, baseline, pool = '' }) {
  const sample = Number(item?.sample_count || 0);
  const enough = sample >= minSample;
  return {
    id: `${pool ? `${pool}:` : ''}${variable}:${item?.id || item?.label || ''}`,
    pool,
    variable,
    label: item?.label || item?.id || '',
    hypothesis: hypothesisFor(variable, item?.label || item?.id || '', pool),
    status: enough ? 'ready_for_confirmation' : 'insufficient_sample',
    sample_count: sample,
    required_sample: minSample,
    target_metric: `阅读后关注率（每千阅读关注）与${pool || '账号'}历史基线`,
    evidence: {
      confidence: item?.confidence || 'low',
      avg_reads: item?.avg_reads === null || item?.avg_reads === undefined ? null : Number(item.avg_reads),
      follows_per_thousand_reads: item?.follows_per_thousand_reads === null || item?.follows_per_thousand_reads === undefined ? null : Number(item.follows_per_thousand_reads),
      baseline_reads_median: baseline?.reads_median ?? null,
      baseline_sample_count: baseline?.sample_count ?? null,
    },
    next_step: enough
      ? `先在下一轮${pool || ''}内容计划里保留探索位验证这一条；经作者确认后，才可写入账号 Playbook。`
      : `样本还差 ${Math.max(0, minSample - sample)} 篇；保持当前策略不变，只记录为待验证假设。`,
    adoption: 'proposal-only',
  };
}

/**
 * 基于 title_signals / topic_signals / body_signals 生成最多 4 条实验建议。
 * 达到最小样本量只代表“可以提出确认”，不自动更新任何配置或权重。
 */
export function buildAccountExperimentSuggestions({ titleSignals = [], topicSignals = [], bodySignals = [], baseline = {}, minSample = 8, explorationShare = 0.2, pool = '' } = {}) {
  const candidates = [];
  for (const item of (Array.isArray(titleSignals) ? titleSignals : []).slice(0, 2)) candidates.push(suggestionFor('title', item, { minSample, baseline, pool }));
  for (const item of (Array.isArray(topicSignals) ? topicSignals : []).slice(0, 1)) candidates.push(suggestionFor('topic', item, { minSample, baseline, pool }));
  for (const item of (Array.isArray(bodySignals) ? bodySignals : []).slice(0, 1)) candidates.push(suggestionFor('body', item, { minSample, baseline, pool }));
  return {
    version: 1,
    pool,
    min_sample: minSample,
    exploration_share: explorationShare,
    baseline_confidence: baseline?.confidence || 'insufficient',
    suggestions: candidates.slice(0, 4),
    note: '这些是基于同账号、同分发池历史相关性的待验证假设，不证明因果。未达最小样本量时保持当前策略；任何调整都需要作者确认。',
  };
}

/** 从账号 Playbook 取复盘参数，缺省用安全默认值。 */
export function learningPolicyOf(playbook) {
  const learning = playbook && typeof playbook === 'object' ? playbook.learning || {} : {};
  return {
    minSample: Number.isFinite(Number(learning.minSample)) ? Math.max(3, Number(learning.minSample)) : 8,
    explorationShare: Number.isFinite(Number(learning.explorationShare)) ? Math.min(1, Math.max(0, Number(learning.explorationShare))) : 0.2,
    windowSize: Number.isFinite(Number(learning.windowSize)) ? Math.max(5, Number(learning.windowSize)) : 30,
  };
}
