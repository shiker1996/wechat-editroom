import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExpressionDecisions,
  attachMainlines,
  buildUnifiedCreativeRecommendations,
  ensureSingleEventMainlines,
  filterIntentCommentRefs,
  normalizeMainlines,
  scoreCreativeAngle,
} from '../server/features/research/domain/creative-recommendation.mjs';
import { creativeHistory } from '../server/features/research/application/creative-history.mjs';

test('多事件主线必须由已知关系连接，角度可覆盖主线内事件但不能跨到无关事件', () => {
  const events = ['A','B','C'].map(event_id => ({ event_id }));
  const lines = normalizeMainlines({ mainlines: [
    { event_ids: ['A','B'], relation_ids: ['R'], claim: '策略变化', evidence_basis: '两次公告' },
    { event_ids: ['A','C'], relation_ids: ['R'], claim: '无依据关系', evidence_basis: '未知' },
    { event_ids: ['X'], claim: '未知事件', evidence_basis: '未知' },
    { event_ids: ['C'], claim: '独立变化', evidence_basis: '公告' },
  ] }, events, [{ relation_id: 'R', event_ids: ['A','B'] }]);
  assert.equal(lines.length, 2);
  assert.equal(attachMainlines([{ event_ids: ['A','B'], mainline_id: 'ML-001' }], lines)[0].mainline, '策略变化');
  const subset = attachMainlines([{ event_ids: ['A'], mainline_id: 'ML-001' }], lines);
  assert.equal(subset.length, 1);
  assert.equal(subset[0].mainline_id, 'ML-001');
  assert.deepEqual(subset[0].mainline_event_ids, ['A', 'B']);
  assert.equal(attachMainlines([{ event_ids: ['A','C'], mainline_id: 'ML-001' }], lines).length, 0);
  const overlapping = [
    { mainline_id: 'ML-001', event_ids: ['A', 'B'], claim: '宽主线' },
    { mainline_id: 'ML-002', event_ids: ['A'], claim: '单事件主线' },
  ];
  assert.equal(attachMainlines([{ event_ids: ['A'] }], overlapping)[0].mainline_id, 'ML-002');
  assert.equal(attachMainlines([{ event_ids: ['A'] }], [
    { mainline_id: 'ML-001', event_ids: ['A', 'B'], claim: '宽主线一' },
    { mainline_id: 'ML-002', event_ids: ['A', 'C'], claim: '宽主线二' },
  ]).length, 0, '没有显式主线且多个同范围候选时不能随便挂靠');
});

test('单事件基线与多事件组合分离，失效主线只让候选回退所属事件的单事件主线', () => {
  const events = [
    { event_id: 'A', event_card: { conclusion: 'A 结论', confirmed_facts: ['A 已确认事实'], unverified: ['A 待核实'] } },
    { event_id: 'B', event_card: { conclusion: 'B 结论', confirmed_facts: ['B 已确认事实'] } },
    { event_id: 'C', representative_title: 'C 事件标题' },
  ];
  const relations = [{ relation_id: 'R', event_ids: ['A', 'B'] }];
  const normalized = normalizeMainlines({ single_event_mainlines: [
    { event_ids: ['A'], relation_ids: [], claim: 'A 单事件判断', evidence_basis: 'A 事实' },
    { event_ids: ['A'], claim: '重复的 A 主线', evidence_basis: '重复' },
    { event_ids: ['B'], claim: '缺少依据的主线' },
  ], multi_event_mainlines: [
    { event_ids: ['A', 'B'], relation_ids: ['R'], claim: '有效组合判断', evidence_basis: 'A 与 B 的关系' },
    { event_ids: ['A', 'C'], relation_ids: ['R'], claim: '错误组合', evidence_basis: 'R 未连接 C' },
  ] }, events, relations);
  assert.deepEqual(normalized.map((line) => [line.mainline_id, line.kind, line.event_ids, line.origin]), [
    ['ML-001', 'single_event', ['A'], 'model'],
    ['ML-002', 'multi_event', ['A', 'B'], 'model'],
  ]);
  const lines = ensureSingleEventMainlines(normalized, events);
  const singles = new Map(lines.filter((line) => line.kind === 'single_event').map((line) => [line.event_ids[0], line]));
  assert.equal(singles.size, 3);
  assert.equal(singles.get('A').origin, 'model');
  assert.equal(singles.get('B').origin, 'event_baseline');
  assert.equal(singles.get('B').claim, 'B 结论');
  assert.equal(singles.get('B').evidence_basis, 'B 已确认事实');
  assert.equal(singles.get('B').uncertainty, '');
  assert.equal(singles.get('C').claim, 'C 事件标题');
  assert.equal(singles.get('C').evidence_basis, 'C 事件标题');
  assert.deepEqual(singles.get('C').relation_ids, []);
  assert.equal(attachMainlines([{ event_ids: ['A'], mainline_id: 'ML-999' }], lines)[0].mainline_id, singles.get('A').mainline_id);
  assert.equal(attachMainlines([{ event_ids: ['B'] }], lines)[0].mainline_id, singles.get('B').mainline_id);
  assert.equal(attachMainlines([{ event_ids: ['A'], mainline_id: 'ML-002' }], lines)[0].mainline_id, 'ML-002');
});

test('图文按形式计算分项，文章沿用原 F 与入选结果，不套用图文自评分或 60 分线', () => {
  const dims = { reader_value: 80, evidence: 80, account_fit: 80, visual_clarity: 80, practical_use: 80, usability: 80 };
  assert.equal(scoreCreativeAngle('event_cards', dims).score, 80);
  assert.equal(scoreCreativeAngle('tool_cards', { ...dims, usability: -1 }), null);
  assert.equal(scoreCreativeAngle('article', { ...dims, depth: 100 }), null);
  const ranked = buildUnifiedCreativeRecommendations([
    { id: 'tool', format: 'tool_cards', dimensions: dims, eligible: true },
    { id: 'article', format: 'article', articleScore: 90, eligible: true, articleSelected: true,
      dimensions: { reader_value: 0, evidence: 0, account_fit: 0, depth: 0 } },
    { id: 'article-low-selected', format: 'article', articleScore: 50, eligible: true, articleSelected: true },
    { id: 'article-high-unselected', format: 'article', articleScore: 95, eligible: false, articleSelected: false },
    { id: 'article-no-score', format: 'article', dimensions: { reader_value: 100, evidence: 100, account_fit: 100, depth: 100 }, eligible: true },
    { id: 'missing', format: 'event_cards', dimensions: {}, eligible: true },
    { id: 'low', format: 'event_cards', dimensions: { ...dims, visual_clarity: 0, evidence: 0 }, eligible: true },
  ]);
  assert.equal(ranked[0].id, 'article');
  const article = ranked.find(item => item.id === 'article');
  assert.equal(article.score, 90);
  assert.equal(article.recommended, true);
  assert.equal(article.scoring, null);
  const lowSelected = ranked.find(item => item.id === 'article-low-selected');
  assert.equal(lowSelected.score, 50);
  assert.equal(lowSelected.recommended, true, '文章入池不受图文 60 分线约束');
  assert.equal(lowSelected.scoring, null);
  const highUnselected = ranked.find(item => item.id === 'article-high-unselected');
  assert.equal(highUnselected.score, 95);
  assert.equal(highUnselected.recommended, false);
  const noScore = ranked.find(item => item.id === 'article-no-score');
  assert.equal(noScore.score, null, '文章分缺失时不能拿模型维度分回退');
  assert.equal(noScore.scoring, null);
  assert.equal(noScore.recommended, false);
  assert.equal(ranked.find(item => item.id === 'missing').recommended, false);
  assert.equal(ranked.find(item => item.id === 'low').recommended, false);
});

test('批注引用只保留实际存在且适用于候选事件范围的事件批注', () => {
  const comments = [
    { radar_event_id: 'R1', event_ids: ['E1'], comment: '关注成本' },
    { radar_event_id: 'R2', event_ids: ['E2'], comment: '关注权限' },
  ];
  assert.deepEqual(filterIntentCommentRefs(['R1', 'R2', 'MISSING', 'R1'], ['E1'], comments),
    { ids: ['R1'], rejected: ['R2', 'MISSING'] });
  assert.deepEqual(filterIntentCommentRefs(['R3'], ['E1'], [{ radar_event_id: 'R3', event_ids: [], comment: '未映射' }]),
    { ids: [], rejected: ['R3'] });
});

test('表达形式决策独立覆盖角度阶段残留字段，并向统一推荐提供决策与缺失审计', () => {
  const topics = [
    { candidate_id: 'MR-T-001', expression_format: 'article', format_reason: '角度阶段旧值',
      value_dimensions: { depth: 100 }, mainline_id: 'ML-001' },
    { candidate_id: 'MR-T-002', expression_format: 'event_cards', format_reason: '角度阶段旧值',
      value_dimensions: { visual_clarity: 10 }, mainline_id: 'ML-001' },
  ];
  const dims = { reader_value: 80, evidence: 80, account_fit: 80, visual_clarity: 90 };
  const toolDims = { reader_value: 80, evidence: 80, account_fit: 80, practical_use: 90, usability: 85 };
  const applied = applyExpressionDecisions(topics, { decisions: [
    { candidate_id: 'MR-T-001', expression_format: 'event_cards', format_reason: '更适合图表',
      value_dimensions: dims, value_reason: '事实清晰' },
    { candidate_id: 'MR-T-002', expression_format: 'tool_cards', format_reason: '适合介绍用法',
      repository_url: 'https://github.com/acme/tool', value_dimensions: toolDims, value_reason: '仓库可核对' },
    { candidate_id: 'UNKNOWN', expression_format: 'article', format_reason: '不存在的候选' },
    { candidate_id: 'MR-T-001', expression_format: 'article', format_reason: '重复决策' },
  ] });
  assert.deepEqual(applied.topics.map((topic) => topic.expression_format), ['event_cards', 'tool_cards']);
  assert.deepEqual(applied.topics[0].value_dimensions, dims);
  assert.equal(applied.topics[0].expression_decision_status, 'decided');
  assert.equal(applied.topics[1].repository_url, 'https://github.com/acme/tool');
  assert.deepEqual(applied.rejected, [
    { candidate_id: 'UNKNOWN', reason: 'unknown_candidate' },
    { candidate_id: 'MR-T-001', reason: 'duplicate_decision' },
  ]);
  const incomplete = applyExpressionDecisions([{ candidate_id: 'MR-T-009', expression_format: 'article',
    value_dimensions: { depth: 100 } }], { decisions: [] });
  assert.equal(incomplete.topics[0].expression_format, '');
  assert.deepEqual(incomplete.topics[0].value_dimensions, {});
  assert.equal(incomplete.topics[0].expression_decision_status, 'missing');
  assert.deepEqual(incomplete.missing, ['MR-T-009']);
});

test('图文表达形式决策必须包含完整有效的评分分项，缺项不得记为 decided', () => {
  const topics = [{ candidate_id: 'MR-T-001' }, { candidate_id: 'MR-T-002' }, { candidate_id: 'MR-T-003' }];
  const applied = applyExpressionDecisions(topics, { decisions: [
    { candidate_id: 'MR-T-001', expression_format: 'event_cards', format_reason: '适合事实图解' },
    { candidate_id: 'MR-T-002', expression_format: 'tool_cards', format_reason: '适合工具介绍',
      repository_url: 'https://github.com/acme/tool',
      value_dimensions: { reader_value: 80, evidence: 80, account_fit: 80, practical_use: 80 } },
    { candidate_id: 'MR-T-003', expression_format: 'event_cards', format_reason: '适合时间线',
      value_dimensions: { reader_value: 80, evidence: '80', account_fit: 80, visual_clarity: 101 } },
  ] });
  assert.deepEqual(applied.decisions, []);
  assert.deepEqual(applied.rejected, [
    { candidate_id: 'MR-T-001', reason: 'missing_value_dimensions' },
    { candidate_id: 'MR-T-002', reason: 'missing_value_dimensions' },
    { candidate_id: 'MR-T-003', reason: 'invalid_value_dimensions' },
  ]);
  assert.deepEqual(applied.missing, ['MR-T-001', 'MR-T-002', 'MR-T-003']);
  assert.ok(applied.topics.every((topic) => topic.expression_decision_status === 'missing' && topic.expression_format === ''));
  assert.match(applied.validationFeedback, /MR-T-001（event_cards）的 value_dimensions 缺少 reader_value、evidence、account_fit、visual_clarity/);
  assert.match(applied.validationFeedback, /MR-T-002（tool_cards）的 value_dimensions 缺少 usability/);
  assert.match(applied.validationFeedback, /MR-T-003（event_cards）的 value_dimensions evidence、visual_clarity 必须是 0–100 的数字/);
});

test('历史内容和反馈按来源提供，空历史可正常研判', () => {
  assert.deepEqual(creativeHistory().recent_content, []);
  const history = creativeHistory({
    listCalendarContent: () => [{ content_type: 'social_cards', title: '工具介绍' }, { content_type: 'article', title: '分析' }],
    getLatestContentFeedbackSnapshot: () => ({ id: 1, confidence: 'low', linked_article_count: 2, topic_signals: ['成本'] }),
    listWechatArticleMetricMatches: () => [],
  });
  assert.equal(history.recent_content.length, 2);
  assert.equal(history.feedback.sample_count, 2);
  assert.equal(history.social_feedback, null);
});
