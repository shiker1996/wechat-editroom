import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiscussionResearch, buildTopicCandidates, DISCUSSION_RESEARCH_TOP_K, DISCUSSION_RESEARCH_TOP_K_OPTIONS, resolveDiscussionResearchTopK } from '../server/features/research/index.mjs';

test('讨论研判 Top-K 默认值为8且只允许配置5、8、10、15', () => {
  assert.equal(DISCUSSION_RESEARCH_TOP_K, 8);
  assert.deepEqual(DISCUSSION_RESEARCH_TOP_K_OPTIONS, [5, 8, 10, 15]);
  assert.equal(resolveDiscussionResearchTopK(5), 5);
  assert.equal(resolveDiscussionResearchTopK('10'), 10);
  assert.equal(resolveDiscussionResearchTopK(6), 8);
});

function event(id, rank, parts, card = {}) {
  return {
    event_id: id,
    representative_title: `事件 ${id}`,
    latest_time: `2026-08-${String(10 + rank).padStart(2, '0')}T08:00:00Z`,
    source_count: 2,
    report_count: 2,
    t: 90 - rank,
    eventHeatRank: rank,
    tags: { eventParts: { ...parts, labels: { who: parts.who, object: parts.object } } },
    articles: [{ category_id: `G${rank}`, hotspot_id: rank, title: `报道 ${id}`, source: '测试源' }],
    card,
  };
}

test('阶段0按全局热度选 Top-K，并保留 T 不变策略', () => {
  const events = [
    event('E1', 1, { who: 'openai', object: '模型', actionType: '发布' }),
    event('E2', 2, { who: 'openai', object: '模型', actionType: '争议回应' }),
    event('E3', 3, { who: 'google', object: '模型', actionType: '发布' }),
  ];
  const report = buildDiscussionResearch({ events, topK: 2, eventHeatRanking: { items: events.map((item) => ({ eventId: item.event_id, rank: item.eventHeatRank, t: item.t, eventValue: item.t, state: 'new_event' })) } });
  assert.deepEqual(report.scope.items.map((item) => item.event_id), ['E1', 'E2']);
  assert.equal(report.policy.t_unchanged, true);
  assert.equal(report.policy.f_unchanged, true);
  assert.equal(report.policy.pool_unchanged, true);
  assert.equal(report.topic_candidates.length, 0);
});

test('读者影响初筛可把符合账号读者需求的生活事件补入热度 Top-K', () => {
  const events = [
    event('E1', 1, { who: 'A', object: '产品', actionType: '发布' }),
    event('E2', 2, { who: 'B', object: '产品', actionType: '回应' }),
    event('E3', 3, { who: 'C', object: '工作流', actionType: '调整' }),
  ];
  const report = buildDiscussionResearch({
    events,
    topK: 2,
    readerRecallLimit: 1,
    readerScreeningStatus: 'completed',
    readerScreening: [{
      event_id: 'E3', eligible: true, account_reader_fit: 5, reader_impact: 5, specificity: 4, conflict_signal: 3,
      target_reader: '家长', reader_scenario: '家长办理入学手续', reader_effect: '需要准备新的材料', evidence_basis: '事件卡记录入学流程变化',
    }],
    eventHeatRanking: { items: events.map((item) => ({ eventId: item.event_id, rank: item.eventHeatRank, t: item.t, eventValue: item.t, state: 'new_event' })) },
  });
  assert.deepEqual(report.scope.items.map((item) => item.event_id), ['E1', 'E2', 'E3']);
  assert.equal(report.scope.items[2].selection_type, 'reader_impact_recall');
  assert.equal(report.scope.items[2].reader_impact_screen.reader_scenario, '家长办理入学手续');
  assert.equal(report.policy.reader_screening_status, 'completed');
});

test('账号读者相关度不足时不因工作贴合度高而入选', () => {
  const events = [event('E1', 1, { who: 'A', object: '政策', actionType: '调整' }),
    event('E2', 2, { who: 'B', object: '工具', actionType: '发布' })];
  const eventHeatRanking = { items: events.map((item) => ({ eventId: item.event_id, eventValue: item.t, state: 'new_event' })) };
  const readerScreening = [
    { event_id: 'E1', account_reader_fit: 5, reader_scenario: '家长申请补贴', reader_impact: 5, specificity: 4, conflict_signal: 2, evidence_basis: '补贴通知', reader_effect: '资格变化' },
    { event_id: 'E2', account_reader_fit: 1, daily_work_fit: 5, reader_impact: 5, specificity: 5, conflict_signal: 5, evidence_basis: '发布公告', reader_effect: '开发流程变化' },
  ];
  const report = buildDiscussionResearch({ events, eventHeatRanking, readerScreening, selectionMode: 'opportunity', directProjectLimit: 0 });
  assert.deepEqual(report.scope.items.map((item) => item.event_id), ['E1']);
  assert.equal(report.scope.items[0].reader_impact_screen.account_reader_fit, 5);
});

test('常规批次仅初筛前40个合格事件，再择优深研并去掉重复事实', () => {
  const events = Array.from({ length: 45 }, (_, index) => ({
    ...event(`E${index + 1}`, 1, { who: `主体${index + 1}`, object: `对象${index + 1}`, actionType: '发布' }),
    market_scope: index === 0 ? '国外' : '国内', china_relevance_score: index === 0 ? 1 : 8,
  }));
  const eventHeatRanking = { items: events.map((item, index) => ({ eventId: item.event_id, eventValue: 100 - index, rank: index + 1, state: 'new_event' })) };
  const screening = buildDiscussionResearch({ events, eventHeatRanking, topK: 40, selectionMode: 'global_heat', directProjectLimit: 0 });
  assert.equal(screening.scope.items.length, 40);
  assert.equal(screening.scope.items[0].event_id, 'E2');
  assert.equal(screening.scope.items.at(-1).event_id, 'E41');
  const readerScreening = events.map((item, index) => ({ event_id: item.event_id,
    account_reader_fit: 5, reader_impact: index === 2 ? 2 : 5, specificity: 5, conflict_signal: 4,
    evidence_basis: '事件卡来源', reader_effect: '具体读者成本变化',
    recent_fact: '今天有新进展', candidate_question: index === 3 ? '' : '读者成本如何改变？',
    topic_group: index === 1 || index === 4 ? '同一事实' : `话题${index}`,
  }));
  const selected = buildDiscussionResearch({ events, eventHeatRanking, readerScreening, selectionMode: 'opportunity', topK: 5, directProjectLimit: 0 });
  assert.deepEqual(selected.scope.items.map((item) => item.event_id), ['E2', 'E6', 'E7', 'E8', 'E9']);
  assert.equal(selected.policy.domestic_heat_quota, null);
  assert.equal(selected.policy.foreign_heat_quota, null);
  assert.equal(selected.scope.reader_recall_selected_count, 0);
  assert.equal(selected.scope.reader_opportunity_selected_count, 5);
  assert.equal(selected.scope.items[0].reader_impact_screen.candidate_question, '读者成本如何改变？');
  const failed = buildDiscussionResearch({ events, eventHeatRanking, selectionMode: 'opportunity', topK: 5, directProjectLimit: 0 });
  assert.deepEqual(failed.scope.items.map((item) => item.event_id), ['E2', 'E3']);
  const none = buildDiscussionResearch({ events, eventHeatRanking, readerScreening: readerScreening.map((item) => ({ ...item, reader_impact: 0 })), selectionMode: 'opportunity', topK: 5, directProjectLimit: 0 });
  assert.equal(none.scope.selected_count, 0);
});

test('模型给出不同 topic_group 时仍按事件关键词传递归并同一事实', () => {
  const events = [
    { ...event('W1', 1, { who: '气象部门', object: '暴雪预警', actionType: '发布' }), keywords: ['暴雪', '出行'] },
    { ...event('W2', 2, { who: '江苏省气象部门', object: '大暴雪预警', actionType: '发布' }), keywords: ['暴雪', '降温'] },
    { ...event('W3', 3, { who: '南方地区', object: '降温', actionType: '发布' }), keywords: ['降温'] },
    { ...event('W4', 4, { who: '个人养老金机构', object: '个人养老金', actionType: '政策' }), keywords: ['个人养老金'] },
  ];
  const eventHeatRanking = { items: events.map((item, index) => ({ eventId: item.event_id, eventValue: 100 - index, rank: index + 1, state: 'new_event' })) };
  const readerScreening = events.map((item, index) => ({
    event_id: item.event_id, account_reader_fit: 5, reader_impact: 5, specificity: 5, conflict_signal: 4,
    evidence_basis: '事件卡来源', reader_effect: '具体读者影响', recent_fact: '今天有新进展', candidate_question: '读者如何应对？',
    topic_group: ['全国寒潮预警', '江苏暴雪升级', '南方降温', '个人养老金'][index],
  }));
  const report = buildDiscussionResearch({ events, eventHeatRanking, readerScreening, selectionMode: 'opportunity', topK: 3, directProjectLimit: 0 });
  assert.deepEqual(report.scope.items.map((item) => item.event_id), ['W1', 'W4']);
  const decisions = new Map(report.scope.screening_decisions.map((item) => [item.event_id, item.status]));
  assert.equal(decisions.get('W1'), 'selected');
  assert.equal(decisions.get('W2'), 'similar_topic_selected');
  assert.equal(decisions.get('W3'), 'similar_topic_selected');
  assert.equal(decisions.get('W4'), 'selected');
});

test('阶段0的讨论研判Top-K排除纯项目，其他题材跨分类按全局热度排序', () => {
  const project = { ...event('P1', 1, { who: '作者A', object: '项目', actionType: '发布' }), classification: { contentClass: 'github_project' } };
  project.articles = [{ ...project.articles[0], source: 'github', url: 'https://github.com/example/project' }];
  const news = event('E1', 2, { who: 'openai', object: '模型', actionType: '发布' });
  const technology = event('E2', 3, { who: 'google', object: '模型', actionType: '发布' });
  const items = [project, news, technology].map((item) => ({
    eventId: item.event_id, rank: item.eventHeatRank, t: item.t, eventValue: item.t, state: 'new_event',
    contentClass: item.classification?.contentClass || 'news_event',
  }));
  const report = buildDiscussionResearch({ events: [project, news, technology], topK: 2, eventHeatRanking: { items } });
  assert.deepEqual(report.scope.items.map((item) => item.event_id), ['E1', 'E2']);
  assert.deepEqual(report.scope.items.map((item) => item.rank), [2, 3]);
  assert.equal(report.scope.excluded_count, 1);
  assert.equal(report.scope.excluded_repository_project_count, 1);
});

test('阶段0不生成事件内结论或事件间关系', () => {
  const events = [
    event('E1', 1, { who: 'openai', object: '模型', actionType: '发布' }, {
      timeline: [{ time: '08-01', fact: '宣布发布' }, { time: '08-02', fact: '随后回应' }],
      disagreements: ['两家来源对发布时间说法不同'],
    }),
    event('E2', 2, { who: 'openai', object: '模型', actionType: '回应' }),
  ];
  const report = buildDiscussionResearch({ events, eventHeatRanking: { items: events.map((item) => ({ eventId: item.event_id, rank: item.eventHeatRank, t: item.t, state: 'new_event' })) } });
  assert.equal(report.mode, 'phase0_scope');
  assert.equal(report.policy.semantic_judgement, 'model_only');
  assert.deepEqual(report.internal_signals, []);
  assert.deepEqual(report.relations, []);
  assert.deepEqual(report.scope.items.map((item) => item.source_ids), [['hotspot:1'], ['hotspot:2']]);
});

test('阶段0报告不能直接生成选题，必须等待模型研判结果', () => {
  const events = [
    event('E1', 1, { who: 'openai', object: '模型', actionType: '发布' }),
    event('E2', 2, { who: 'openai', object: '模型', actionType: '回应' }),
  ];
  const research = buildDiscussionResearch({ events, eventHeatRanking: { items: events.map((item) => ({ eventId: item.event_id, rank: item.eventHeatRank, t: item.t, eventValue: item.t, state: 'new_event' })) }, topK: 2 });
  const ranking = events.map((item) => ({ eventId: item.event_id, finalPreScore: 70 - item.eventHeatRank, eventValue: item.t, t: item.t, eventHeatRank: item.eventHeatRank, category: '📰 综合资讯', riskLevel: '低', articles: item.articles }));
  assert.deepEqual(buildTopicCandidates({ events, discussionResearch: research, ranking }), []);
});
