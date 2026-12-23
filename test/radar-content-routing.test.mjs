import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { handleBatchRoutes } from '../server/platform/http/routes/batch-routes.mjs';
import { resolveTopicExpression, repositoryRoot } from '../server/features/research/domain/topic-expression-routing.mjs';
import { persistSocialExpressions } from '../server/features/research/application/persist-topic-expressions.mjs';
import { createCandidateSelectionService } from '../server/features/research/application/store-service-factory.mjs';
import { advanceExternalResearch } from '../server/features/research/application/external-research-stage-bridge.mjs';
import { resolveStableBatchEvents } from '../server/features/research/application/stable-event-service.mjs';
import { batchTopicsDir } from '../server/platform/core/workspace-paths.mjs';

test('同一事件的不同角度独立分流，工具必须匹配关联仓库', () => {
  const articles = [{ hotspot_id: 1, url: 'https://github.com/acme/tool' }];
  assert.equal(resolveTopicExpression({ expression_format: 'article' }, articles).format, 'article');
  assert.equal(resolveTopicExpression({ expression_format: 'event_cards' }, articles).format, 'event_cards');
  const tool = resolveTopicExpression({ expression_format: 'tool_cards', repository_url: 'https://github.com/Acme/tool.git' }, articles);
  assert.equal(tool.format, 'tool_cards');
  assert.equal(tool.repositoryHotspotId, 1);
  assert.equal(resolveTopicExpression({ expression_format: 'tool_cards', repository_url: 'https://github.com/other/tool' }, articles).format, 'event_cards');
  assert.equal(repositoryRoot('https://github.com/topics/ai'), '');
  assert.equal(repositoryRoot('https://github.com/acme/tool/issues/1'), '');
});

test('不同图文角度共享素材且重复研判不重复入池，保留已锁定候选', t => {
  const store = new Store(':memory:', { candidateSelectionServiceFactory:
    ({ db, repositories, candidateQueries }) => createCandidateSelectionService(db, repositories, candidateQueries) });
  t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-22', title: '研判', curationMode: 'radar' });
  store.addHotspots(batch.id, 'radar-curated', [{ sourceKey: 'radar:1', title: '项目发布', url: 'https://github.com/acme/tool' }]);
  const hotspot = store.getBatch(batch.id).hotspots[0];
  const articles = [{ hotspot_id: hotspot.id, url: hotspot.url }];
  const candidates = [
    { candidate_id: 'a', title: '工具怎么用', angle: '使用方法', articles },
    { candidate_id: 'b', title: '项目发布带来什么变化', angle: '发布影响', articles },
  ];
  const routes = new Map([
    ['a', resolveTopicExpression({ expression_format: 'tool_cards', repository_url: hotspot.url }, articles)],
    ['b', resolveTopicExpression({ expression_format: 'event_cards' }, articles)],
  ]);
  persistSocialExpressions({ store, batchId: batch.id, candidates, routes });
  let cards = store.listCandidates(batch.id, 'social_cards');
  assert.deepEqual(cards.map(c => c.output_mode).sort(), ['wechat-event-cards', 'wechat-tool-cards']);
  assert.equal(new Set(cards.map(c => c.id)).size, 2);
  const locked = cards.find(c => c.output_mode === 'wechat-tool-cards');
  store.updateCandidateTrack(locked.id, 'social_cards', { status: 'locked' });
  persistSocialExpressions({ store, batchId: batch.id, candidates, routes });
  cards = store.listCandidates(batch.id, 'social_cards');
  assert.equal(cards.length, 2);
  assert.equal(store.getCandidate(locked.id).tracks[0].status, 'locked');
});

test('雷达交接只导入素材，等待研判产生候选', async t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const radar = new Radar(store, async () => []);
  radar.save('github', 'GitHub', [{ title: 'Agent-compress', url: 'https://github.com/acme/tool',
    summary: '压缩聊天记录', publishedAt: new Date().toISOString() }]);
  const eventId = radar.list('events').items[0].id;
  const models = { complete: async () => ({ content: JSON.stringify({ topics: [{
    title: '工具如何压缩聊天记录', thesis: '压缩记录', angle: '使用边界', format: '文章', score: 80,
  }] }) }) };
  let response;
  await handleBatchRoutes({ request: { method: 'POST' }, pathname: '/api/batches/curated', store, radar, models,
    body: async () => ({ radarLink: { eventIds: [eventId] } }),
    json: (_, status, data) => { response = { status, data }; } });
  assert.equal(response.status, 201);
  assert.equal(store.listCandidates(response.data.id).length, 0);
  assert.equal(store.listCandidates(response.data.id, 'social_cards').length, 0);
  await radar.pickEventWithTopics(eventId, true, models);
  assert.equal(radar._topics().get(String(eventId))[0].format, '文章');
});

test('雷达研判把同一项目的工具介绍与分析角度分别入池', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-expression-'));
  const store = new Store(path.join(root, 'workbench.db'), { candidateSelectionServiceFactory:
    ({ db, repositories, candidateQueries }) => createCandidateSelectionService(db, repositories, candidateQueries) });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const date = new Date().toISOString().slice(0, 10);
  const batch = store.createBatch({ date, title: '项目研判', curationMode: 'radar' });
  const url = 'https://github.com/acme/tool';
  store.addHotspots(batch.id, 'radar-curated', [{ sourceKey: 'radar:tool', title: '开发者工具发布',
    url, publishedAt: new Date().toISOString(), summary: '发布工具并提供使用文档' }]);
  const hotspot = store.getBatch(batch.id).hotspots[0];
  store.updateHotspotTags(hotspot.id, { eventKey: '工具|发布', eventParts: { who: '开发者', what: '发布' },
    category: '产品与技术动态', keywords: ['工具','发布'], preScores: { audience: 20, timeliness: 8, sourceReliability: 8 } });
  const current = store.getBatch(batch.id);
  const events = resolveStableBatchEvents({ store, workspaceRoot: root, batch: current, hotspots: current.hotspots });
  const dir = path.join(batchTopicsDir(root, current), 'sources');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'event-cards.json'), JSON.stringify({ items: events.map(event => ({
    event_id: event.event_id, title: event.representative_title, conclusion: '工具已发布',
    confirmed_facts: [date + ' 发布公告已公开', '工具面向开发者', '使用文档已发布'],
    timeline: [{ time: date, fact: '公开发布' }], disagreements: [],
  })) }));
  const report = `# 事件研判报告

## 事件内研判

### 反常
- 结论：工具刚发布；预期：开发者需要验证；观察：文档已公开；落差：效果待验证；为什么值得讨论：决定是否试用；来源：hotspot:${hotspot.id}

### 利益冲突
- 结论：资料不足；来源：hotspot:${hotspot.id}

### 可发散方向
- 方向：验证工具能力；问题：能否完成既定任务？；基线：原有工具；影响：可能影响选择；来源：hotspot:${hotspot.id}

## 事件外研判

### 对比关系
- 当前资料不足。

## 来源
- [S1] 项目仓库｜${url}｜摘要：工具发布事实
`;
  const topic = { event_ids: [events[0].event_id], target_reader: '开发者', click_reason: '判断是否使用',
    mainline_id: 'ML-001',
    title_hook: '开发者工具', reader_payoff: '核对使用条件', reader_entry_score: 16,
    material_ids: [`RM-discussion_report-${events[0].event_id}`], timeliness_status: 'current',
    freshness_date: date, freshness_basis: '近期发布', freshness_source_ids: [`hotspot:${hotspot.id}`],
    answerability_status: 'answerable', answerability_basis: '公开文档可核对' };
  let state = await advanceExternalResearch({ store, batchId: batch.id, workspaceRoot: root, maxAgeHours: 168 });
  for (let step = 0; state.status === 'pending' && step < 12; step++) {
    let output;
    if (state.stageId === 'discussion-research.single_event') output = report;
    else if (state.stageId === 'discussion-research.mainline') output = { mainlines: [
      { event_ids: [events[0].event_id], claim: '工具发布后需要验证使用条件', evidence_basis: '项目仓库' }] };
    else if (state.stageId === 'discussion-research.topic_generation') output = { topic_candidates: [
      { ...topic, candidate_title: '开发者工具怎么使用', core_question: '如何开始使用？', angle: '操作入口',
        thesis_seed: '先核对使用条件' },
      { ...topic, candidate_title: '开发者工具如何验证可用性', core_question: '如何验证可用性？', angle: '验证成本',
        thesis_seed: '验证实际使用成本' },
      { ...topic, candidate_title: '开发者工具发布了哪些功能', core_question: '发布了哪些功能？', angle: '发布事实',
        thesis_seed: '梳理已公布功能' },
      { ...topic, candidate_title: '缺少形式决策的角度', core_question: '这个角度是否应发表？', angle: '尚未决策',
        thesis_seed: '形式未确定前不得入池' },
    ], event_coverage: [{ event_id: events[0].event_id, status: 'covered', candidate_indexes: [1, 2, 3, 4] }] };
    else if (state.stageId === 'discussion-research.expression_decision') output = { decisions: [
      { candidate_id: 'MR-T-001', expression_format: 'tool_cards', format_reason: '介绍工具用途', repository_url: url,
        value_dimensions: { reader_value: 80, evidence: 80, account_fit: 80, practical_use: 80, usability: 80 }, value_reason: '仓库可核对' },
      { candidate_id: 'MR-T-002', expression_format: 'article', format_reason: '需要深入解释' },
      { candidate_id: 'MR-T-003', expression_format: 'event_cards', format_reason: '适合事实图解',
        value_dimensions: { reader_value: 80, evidence: 80, account_fit: 80, visual_clarity: 80 }, value_reason: '功能清单可图解' },
    ] };
    else if (state.stageId === 'project-reader-value') output = { results: [] };
    else if (state.stageId === 'hotspot-brainstorm-explore') output = { items: [{ candidateId: 'C001', status: 'PASS',
      angle: '验证成本', thesis: '核对实际使用成本', hypotheses: [{ claim: '工具可供试用', support: '公开文档', verify: '核查文档' }],
      packaging: { distributionLane: '实验池', readerStake: '开发者可判断是否适合自己的工作', readerStakeScore: 5 },
      bScores: { angleUniqueness: 4, emotionSpread: 3, titleHook: 4, readerStakeScore: 5, factSupport: 5 },
      hProfile: { historicalType: 'technology', fiveSenseCount: 2, fiveQuestionCount: 4 } }] };
    else if (state.stageId === 'hotspot-synthesis-provisional') output = { items: [{ candidateId: 'C001',
      saturationPenalty: 0, duplicatePenalty: 0, readerStakeScore: 5, reason: '读者有验证需求' }] };
    else throw new Error('Unexpected stage ' + state.stageId);
    state = await advanceExternalResearch({ store, batchId: batch.id, workspaceRoot: root, maxAgeHours: 168,
      taskId: state.taskId, output });
  }
  assert.equal(state.status, 'completed');
  assert.ok(store.listCandidates(batch.id, 'article').length > 0);
  assert.ok(store.listCandidates(batch.id, 'social_cards').some(item => item.output_mode === 'wechat-tool-cards'));
  assert.ok(store.listCandidates(batch.id, 'social_cards').some(item => item.output_mode === 'wechat-event-cards'));
  assert.equal(store.listCandidates(batch.id, 'social_cards').length, 2);
  const decisions = JSON.parse(fs.readFileSync(path.join(dir, 'creative-expression-decisions.json'), 'utf8'));
  assert.equal(decisions.decisions.length, 3);
  assert.deepEqual(decisions.audit.missing, ['MR-T-004']);
  const recommendations = JSON.parse(fs.readFileSync(path.join(dir, 'creative-recommendations.json'), 'utf8'));
  assert.equal(recommendations.schema_version, 3);
  assert.equal(recommendations.stage, 'unified-creative-recommendation');
  const undecided = recommendations.items.find(item => item.title === '缺少形式决策的角度');
  assert.ok(undecided);
  assert.equal(undecided.format, '');
  assert.equal(undecided.recommended, false);
});
