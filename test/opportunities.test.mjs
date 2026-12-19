import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { createResearchWorker } from '../server/features/research/application/research-worker.mjs';
import { TrackedEventService } from '../server/features/research/application/tracked-event-service.mjs';
import { OpportunityService } from '../server/features/research/application/opportunity-service.mjs';

const ASOF = Date.parse('2026-12-19T04:00:00.000Z');
function setup(t, { models = null, disk = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-opp-'));
  fs.writeFileSync(path.join(dir, 'account-context.json'), JSON.stringify({
    name: '测试账号', description: '面向开发者与职场读者的实用工具账号',
    readerProfile: '开发者、技术从业者和普通职场工作者', contentPillars: ['工具', '开发者', '免费', 'AI技术'],
  }));
  const dbPath = disk ? path.join(dir, 'test.db') : ':memory:';
  const store = new Store(dbPath);
  const tracked = new TrackedEventService({ store, config: { workspaceRoot: dir } });
  const opportunities = new OpportunityService({ store, config: { workspaceRoot: dir }, trackedEvents: tracked, models });
  t.after(() => { try { store.db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const tag = (who, what, overrides = {}) => ({
    category: '科技', marketScope: '国内', eventParts: { who, what, object: overrides.object || what, actionType: overrides.actionType || '发布', where: '', when: '' },
    eventKey: `${who}|${what}`, preScores: {}, keywords: [], editorialCategorySignature: '[]',
  });
  const add = ({ title, summary = '', url, publishedAt, sourceKey = 'direct:a', sourceName = '来源A', tags }) => {
    const payload = { sourceKey, sourceName, sourceType: 'direct', sourceGroup: 'rsshub', title, url, canonicalUrl: url, summary, author: '记者', publishedAt, content: summary, externalId: url };
    const info = store.db.prepare(`INSERT INTO collection_inbox(identity,source_id,revision,payload,digest,first_seen,last_seen,seen,archived,canonical_url,is_baseline) VALUES(?,?,?,?,?,?,?,?,0,?,0)`)
      .run(`id-${crypto.randomUUID()}`, 1, 1, JSON.stringify(payload), `d-${crypto.randomUUID()}`, Date.parse(publishedAt), Date.parse(publishedAt), 0, url);
    const id = Number(info.lastInsertRowid);
    store.db.prepare(`INSERT INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,tags,created,finished,usage) VALUES(?,?,?,'done',0,'',0,?,?,?,NULL)`)
      .run(id, 1, 'test-profile', JSON.stringify(tags), Date.parse(publishedAt), Date.parse(publishedAt));
    return id;
  };
  const index = () => { tracked.enqueueBackfill({ limit: 500 }); return tracked.processJobs({ limit: 500 }); };
  return { store, tracked, opportunities, add, index, tag, dir, dbPath };
}

test('独立线程归并后可读榜单，清空持久缓存后重新计算', async t => {
  const { store, add, tag, dir, dbPath } = setup(t, { disk: true });
  add({ title: '工具发布免费版', url: 'https://example.org/tool', publishedAt: new Date().toISOString(), tags: tag('工具', '发布免费版') });
  const worker = createResearchWorker(dbPath, dir);
  try {
    await worker.maintain();
    await assert.rejects(worker.listOpportunities({ board: 'invalid' }), /未知榜单/);
    const opts = { board: 'all' };
    const [first, second] = await Promise.all([worker.listOpportunities(opts), worker.listOpportunities(opts)]);
    assert.equal(first.total, 1);
    assert.equal(second.cached, true);
    assert.deepEqual(second.items, first.items);
    assert.ok(await worker.opportunityDetail(first.items[0].eventId, { asOf: first.asOf }));
    store.db.exec('DELETE FROM opportunity_cache');
    assert.equal((await worker.listOpportunities(opts)).cached, false);
  } finally { await worker.close(); }
});

test('百分位保留并列中位、30 条同类门槛、全库回退和缺失值', t => {
  const { opportunities } = setup(t);
  const rows = Array.from({ length: 32 }, (_, i) => ({
    event: { action_type: i < 30 ? '发布' : '其他' }, metrics: {}, reasons: {},
    raw: { sources24: i % 2, growth: i - 2, allIndependent: i === 31 ? 0 : 1 },
  }));
  opportunities.applyPercentiles(rows);
  assert.equal(rows[0].metrics.H, 25);
  assert.equal(rows[29].metrics.V, 98.3);
  assert.equal(rows[30].metrics.V, 95.3);
  assert.equal(rows[31].metrics.H, undefined);
});

test('全量规则分析、七个独立榜单、形式建议与详情：榜外第41位事件仍可检索和指定研究', (t) => {
  const { store, tracked, opportunities, add, index, tag } = setup(t);
  add({
    title: '码流工具发布免费版，个人开发者每月100次构建额度', summary: '面向个人开发者提供免费额度，超出后可升级付费版，活动将于月底前截止。',
    url: 'https://flow.example/free', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:flow', sourceName: '官方公告',
    tags: tag('码流工具', '发布免费版', { object: '免费版', actionType: '发布' }),
  });
  index();
  const featured = tracked.listEvents().items.find((event) => event.title.includes('码流工具') || tracked.eventDetail(event.id).evidence.some((row) => row.source_key === 'direct:flow'));
  assert.ok(featured);
  // 另外构造 44 个事件，其中 30 个近24小时有2个独立出处、14 个只有旧报道；主事件的 H 因此低于 50。
  const now = '2026-12-19T02:00:00.000Z';
  store.db.exec('SAVEPOINT decoys55');
  const insertEvent = store.db.prepare(`INSERT INTO tracked_events(id,title,who_key,action_type,object_key,occurrence_key,event_key,status,event_rev,fact_rev,first_seen_at,last_seen_at,last_progress_at,created_at,updated_at,normalized_json) VALUES(?,?,?,?,?,?,?,'active',1,1,?,?,?,?,?,?)`);
  const insertEvidence = store.db.prepare(`INSERT INTO event_evidence(evidence_id,origin_key,canonical_url,content_hash,snapshot_json,published_at,observed_at,title,source_key,source_name,source_type,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertLink = store.db.prepare(`INSERT INTO event_evidence_links(event_id,evidence_id,relation,method,score,reason_json,rule_version,valid_from,valid_to,created_at) VALUES(?,?,'primary','test',0,'{}','test',?,NULL,?)`);
  for (let i = 0; i < 44; i += 1) {
    const eventId = `Z-opportunity-decoy-${String(i).padStart(3, '0')}`;
    const normalized = { whoKey: `无关主体${i}`, objectKey: `无关对象${i}`, actionType: '其他', entityKeys: [`无关主体${i}`, `无关对象${i}`], triggerKey: `无关动作${i}`, eventKey: `无关主体${i}|无关动作${i}`, timeWindow: '2026-12', topicLabel: `无关事件${i}` };
    insertEvent.run(eventId, `无关事件 ${i}`, `无关主体${i}`, '其他', `无关对象${i}`, '2026-12', `无关主体${i}|无关动作${i}`, now, now, now, now, now, JSON.stringify(normalized));
    const sourceCount = i < 30 ? 2 : 1;
    for (let j = 0; j < sourceCount; j += 1) {
      const published = i < 30 ? '2026-12-19T01:00:00.000Z' : '2026-12-10T01:00:00.000Z';
      const evidenceId = `ev-decoy-${i}-${j}`;
      insertEvidence.run(evidenceId, `origin-decoy-${i}-${j}`, `https://decoy${i}.example/${j}`, `hash-decoy-${i}-${j}`, JSON.stringify({ title: `无关事件 ${i}` }), published, published, `无关事件 ${i}`, `direct:decoy${i}`, `来源${j}`, 'direct', now);
      insertLink.run(eventId, evidenceId, now, now);
    }
  }
  store.db.exec('RELEASE decoys55');

  const all = opportunities.listOpportunities({ board: 'all', limit: 100, asOf: ASOF });
  assert.equal(all.allEvents, 45);
  assert.equal(all.items.length, 45);
  const featuredItem = all.items.find((item) => item.eventId === featured.id);
  assert.ok(featuredItem.brief && Array.isArray(featuredItem.brief.sources), '事件列表项必须带可读事件说明 brief，供非技术创作者理解');
  assert.ok(featuredItem.brief.summary || featuredItem.brief.headline, '事件说明应包含摘要或最新报道标题');
  assert.ok(featuredItem.brief.what && featuredItem.brief.why, '事件 brief 必须具备 5W1H 的 What/Why');
  for (const key of ['who', 'what', 'when', 'where', 'why', 'how']) assert.ok(typeof featuredItem.brief[key] === 'string', `事件 brief 缺少 5W1H 字段：${key}`);
  assert.ok(featuredItem.brief.what.includes('码流') || featuredItem.brief.what.length > 0, 'What 应为最新报道事实标题');
  // 热点中心时间窗口：近24小时只保留有效进展在窗口内的事件；全部时间才返回全量活跃事件。
  const last24h = opportunities.listOpportunities({ board: 'all', limit: 100, asOf: ASOF, window: '24h' });
  assert.equal(last24h.window, '24h'); assert.equal(last24h.windowLabel, '近24小时');
  assert.ok(last24h.items.length > 0);
  assert.ok(last24h.items.every((item) => Date.parse(item.effectiveAt) >= ASOF - 24 * 3600000), '近24小时窗口不得混入更早事件');
  const dayLater = opportunities.listOpportunities({ board: 'all', limit: 100, asOf: ASOF + 24 * 3600000, window: '24h' });
  assert.equal(dayLater.total, 0, '窗口外事件不应进入近24小时结果');
  assert.ok(all.total >= last24h.total);
  assert.ok(featuredItem, '全部事件必须包含榜外事件');
  assert.ok(featuredItem.rank >= 1);
  const hot = opportunities.listOpportunities({ board: 'hot', limit: 10, asOf: ASOF });
  assert.ok(hot.items.length <= 10);
  assert.equal(hot.allEvents, 45, '每榜都保留全部结果入口计数');
  const potential = opportunities.listOpportunities({ board: 'potential', limit: 100, asOf: ASOF });
  assert.ok(potential.items.some((item) => item.eventId === featured.id), '低热度潜力榜可发现低热度事件');
  // 热点中心“关注中”筛选：只看已关注事件，仍可与全部榜单/快照隔离。
  opportunities.trackedEvents.follow('event', featured.id);
  const followedBoard = opportunities.listOpportunities({ board: 'all', limit: 100, followed: '1', asOf: ASOF });
  assert.ok(followedBoard.items.some((item) => item.eventId === featured.id));
  assert.ok(followedBoard.items.every((item) => item.followed), '关注中仅返回已关注事件');
  const allWithFollow = opportunities.listOpportunities({ board: 'all', limit: 100, asOf: ASOF });
  assert.ok(allWithFollow.items.length > followedBoard.items.length, '关注过滤不改变全部事件集合');
  assert.ok(allWithFollow.items.find((item) => item.eventId === featured.id)?.followed);

  const detail = opportunities.opportunityDetail(featured.id, { asOf: ASOF });
  assert.ok(detail.metrics.H < 50);
  assert.ok(detail.metrics.A >= 65 && detail.metrics.E >= 40);
  assert.match(detail.reasons.A, /工具/);
  assert.ok(detail.metrics.N > 0 && detail.metrics.I > 0 && detail.metrics.U === 100);
  assert.ok(detail.missing && typeof detail.missing === 'object');
  assert.equal(Object.values(detail.metrics).some((value) => value === null), false, '缺失指标不填零，而是从 metrics 中省略');
  assert.equal(detail.forms.length, 3);
  const article = detail.forms.find((form) => form.format === 'article');
  assert.equal(article.suitable, true);
  assert.ok(article.reasons.length && article.question.length);
  const short = detail.forms.find((form) => form.format === 'short_post');
  assert.ok(short.outline.includes('码流工具'));
  assert.ok(detail.questions.length >= 1);
  // 单一来源的结构化说法不能把英文谓词/原始数值直接拼成“已证实价格变化”式问题；默认问题只要求核验。
  const generatedQuestion = detail.questions[0].question;
  assert.ok(!/price|变为/.test(generatedQuestion), '单一来源断言不应生成含原始 price/变为 的既成事实式问题');
  assert.match(generatedQuestion, /核实|核验/);
  assert.ok(!short.outline.includes('price='), '短帖提纲不得把未核实的原始谓词直接当事实');
  assert.equal(detail.evidence.length, 1);
  assert.equal(detail.researchStatus.state, 'not_researched');
  assert.equal(detail.reports.length, 0);

  // 第 41 名左右的事件仍可人工指定研究预览，不依赖热榜前10/前40。
  const preview = opportunities.researchPreview({ eventId: featured.id, question: '免费额度够个人开发者每月跑多少次构建？', factRev: detail.factRev });
  assert.equal(preview.reuse, null);
  assert.equal(preview.budget.configured, false);
  assert.ok(['EVIDENCE_GAP', 'BUDGET_EXHAUSTED'].includes(preview.reasonCode));
  assert.ok(preview.previewHash);
  // 默认预算为零不派发：创建任务停在 waiting_budget/needs_evidence，绝不调用模型或扣打标预算。
  const created = opportunities.createResearchTask({ eventId: featured.id, question: '免费额度够个人开发者每月跑多少次构建？', factRev: detail.factRev, previewHash: preview.previewHash, requestId: 'opp-research-1' });
  assert.ok(['waiting_budget', 'needs_evidence'].includes(created.status));
  const same = opportunities.createResearchTask({ eventId: featured.id, question: '免费额度够个人开发者每月跑多少次构建？', factRev: detail.factRev, previewHash: preview.previewHash, requestId: 'opp-research-1' });
  assert.equal(same.taskId, created.taskId);
  assert.equal(same.replayed, true);
  const duplicatePreview = opportunities.researchPreview({ eventId: featured.id, question: '免费额度够个人开发者每月跑多少次构建？', factRev: detail.factRev });
  assert.equal(duplicatePreview.reuse.type, 'task');
  assert.equal(duplicatePreview.reuse.taskId, created.taskId);
  const retry = opportunities.retryResearchTask(created.taskId);
  assert.ok(['waiting_budget', 'needs_evidence'].includes(retry.status));
  const cancelled = opportunities.cancelResearchTask(created.taskId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(opportunities.cancelResearchTask(created.taskId).status, 'cancelled');
});

test('机会设置默认关闭且校验预算，自动计划仅模拟不超发，反馈和指标可查询', (t) => {
  const { store, tracked, opportunities, add, index, tag } = setup(t);
  add({ title: '工具G发布AI新品', summary: '面向开发者，免费开放', url: 'https://g.example/ai', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:g', sourceName: '官方', tags: tag('工具G', 'AI新品发布', { object: 'AI新品', actionType: '发布' }) });
  index();
  const settings = opportunities.settings();
  assert.equal(settings.autoResearch.enabled, false);
  assert.equal(settings.autoResearch.dailyQuestions, 0);
  assert.equal(settings.manualResearch.dailyCalls, 0);
  assert.equal(settings.modelEnhancement.enabled, false);
  assert.throws(() => opportunities.updateSettings({ autoResearch: { enabled: true } }), (error) => error.status === 422);
  const updated = opportunities.updateSettings({ autoResearch: { enabled: true, provider: 'deepseek', dailyQuestions: 10, dailyCalls: 20, dailyTokens: 100000 } });
  assert.equal(updated.autoResearch.dailyQuestions, 10);
  const preview = opportunities.planPreview({ asOf: ASOF });
  assert.equal(preview.enabled, true);
  assert.ok(preview.selected.length <= 10);
  assert.equal(new Set(preview.selected.map((item) => item.eventId)).size, preview.selected.length, '跨榜去重');
  assert.equal(preview.estimated.cost, 'unknown');
  assert.ok(preview.previewHash);
  const plan = opportunities.runPlan({ previewHash: preview.previewHash, requestId: 'plan-1', asOf: ASOF });
  assert.equal(plan.status, 'ran');
  const replay = opportunities.runPlan({ previewHash: preview.previewHash, requestId: 'plan-1', asOf: ASOF });
  assert.equal(replay.replayed, true);
  assert.equal(replay.planId, plan.planId);
  const event = tracked.listEvents().items[0];
  assert.equal(opportunities.recordFeedback({ eventId: event.id, board: 'picked', snapshot: 'test', action: 'selected' }).ok, true);
  assert.equal(opportunities.recordFeedback({ eventId: event.id, board: 'picked', snapshot: 'test', action: 'ignored' }).ok, true);
  assert.throws(() => opportunities.recordFeedback({ eventId: event.id, action: 'bad' }), (error) => error.status === 422);
  const metrics = opportunities.metrics();
  assert.equal(metrics.events, 1);
  assert.equal(metrics.feedback.selected, 1);
  assert.equal(metrics.feedback.ignored, 1);
  assert.equal(metrics.validReports, 0);
  assert.equal(metrics.autoResearch.enabled, true);

  // 人工指定研究预算配置后进入 queued；相同问题与事实版本复用 in-flight 任务，不重复派发。
  opportunities.updateSettings({ manualResearch: { provider: 'deepseek', dailyCalls: 5, dailyTokens: 50000 } });
  const research = opportunities.researchPreview({ eventId: event.id, question: 'AI新品对开发者成本有什么影响？', factRev: event.factRev });
  assert.equal(research.canStart, research.evidenceGaps.length === 0);
  const task = opportunities.createResearchTask({ eventId: event.id, question: 'AI新品对开发者成本有什么影响？', factRev: event.factRev, previewHash: research.previewHash, requestId: 'task-2' });
  if (research.canStart) assert.equal(task.status, 'queued');
  const again = opportunities.createResearchTask({ eventId: event.id, question: ' AI新品对开发者成本有什么影响？ ', factRev: event.factRev, previewHash: opportunities.researchPreview({ eventId: event.id, question: 'AI新品对开发者成本有什么影响？', factRev: event.factRev }).previewHash, requestId: 'task-3' });
  if (research.canStart) assert.equal(again.taskId, task.taskId, '问题只规范空白与标点，相同问题复用任务');
});

test('历史回填证据不按旧发布时间计算卡片延迟', (t) => {
  const { store, tracked, index } = (() => { const s = setup(t); return s; })();
  // 旧批次热点，发布时间为 157 天前；补标后进入事件索引，卡片延迟只按工作台处理时间统计。
  const batchId = store.repositories.batches.create({ date: '2026-12-18', title: '历史批次' });
  store.addHotspots(batchId, 'rsshub', [{ id: 'legacy-latency', title: '历史工具发布新版本', url: 'https://old.example/release', sourceKey: 'direct:old', sourceType: 'direct', sourceName: '旧来源', publishedAt: '2026-07-01T01:00:00.000Z', summary: '历史摘要', sourceGroup: 'rsshub' }]);
  serviceTag(store);
  const hotspot = store.db.prepare('SELECT id FROM hotspots WHERE batch_id=?').get(batchId);
  tracked.processJobs({ limit: 100 });
  tracked.processJobs({ limit: 100 });
  const metrics = tracked.metrics();
  assert.ok(metrics.cardLatencyP95Ms !== null);
  assert.ok(metrics.cardLatencyP95Ms < 60000, `历史回填不应产生 157 天延迟：${metrics.cardLatencyP95Ms}`);
  const evidence = tracked.all("SELECT * FROM event_evidence WHERE origin_key LIKE 'batch:%'")[0];
  assert.ok(evidence);
  assert.equal(evidence.published_at, '2026-07-01T01:00:00.000Z');
  assert.ok(Date.parse(evidence.observed_at) > Date.parse('2026-12-18T00:00:00.000Z'), 'observed_at 记录登记时间而不是旧发布时间');
});

function serviceTag(store) {
  const hotspot = store.db.prepare("SELECT id FROM hotspots WHERE id=(SELECT MAX(id) FROM hotspots)").get();
  store.updateHotspotTags(hotspot.id, {
    category: '科技', marketScope: '国内', eventParts: { who: '历史工具', what: '发布新版本', object: '新版本', actionType: '发布' },
    eventKey: '历史工具|发布新版本', preScores: {}, keywords: [],
  });
}

function fakeModels() {
  const state = { calls: 0, requests: [] };
  return {
    state,
    config: { defaultProvider: 'test', providers: { test: { maxOutputTokens: 4096 }, test2: { maxOutputTokens: 4096 } } },
    async complete(input) {
      state.calls += 1; state.requests.push(input);
      const payload = JSON.parse(input.messages[1].content);
      const evidenceId = payload.evidence[0].evidenceId;
      return {
        content: JSON.stringify({
          summary: `围绕“${payload.question}”的证据摘要：当前仅能依据所选证据作条件性回答。`,
          findings: [
            { statement: '核心事实来自所选官方证据', evidenceIds: [evidenceId, 'not-a-real-evidence'], confidence: 'source_statement' },
            { statement: '这条结论引用了不存在的证据', evidenceIds: ['fabricated-id'] },
          ],
          counterEvidence: ['目前只有单一独立来源'], unknowns: ['长期影响未知'], suggestedAngles: ['从读者成本角度'],
          evidenceGaps: [],
        }),
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        model: 'fake-research-model',
      };
    },
  };
}

test('人工深研真正执行：预算预留、模型调用、证据引用校验、报告持久化与报告建批', async (t) => {
  const models = fakeModels();
  const { store, tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具H发布AI新品，月费99元', summary: '面向开发者，免费额度将于月底前截止，超出后可升级。', url: 'https://h.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:h1', sourceName: '官方公告', tags: tag('工具H', 'AI新品发布', { object: 'AI新品', actionType: '发布' }) });
  add({ title: '工具H发布AI新品，月费99元', summary: '第三方报道：月费为99元，面向开发者的付费方案。', url: 'https://media.example/h', publishedAt: '2026-12-19T01:10:00.000Z', sourceKey: 'direct:h2', sourceName: '第三方媒体', tags: tag('工具H', 'AI新品发布', { object: 'AI新品', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const activeEvidence = tracked.eventDetail(event.id).evidence.filter((row) => row.valid_to === null).map((row) => row.evidence_id);
  assert.equal(activeEvidence.length, 2);
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 50000 } });
  const question = '月费99元对个人开发者意味着什么？';
  const preview = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [activeEvidence[0]] });
  assert.equal(preview.canStart, true, JSON.stringify({ gaps: preview.evidenceGaps, budget: preview.budget, reason: preview.reasonCode }));
  assert.equal(preview.reasonCode, '');
  assert.ok(preview.configSignature);
  assert.ok(preview.evidenceDigest);
  const created = opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [activeEvidence[0]], previewHash: preview.previewHash, requestId: 'manual-exec-1' });
  assert.equal(created.status, 'queued');
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
  assert.equal(opportunities.budgetSpent('manual').tokens, 8000, '首步预算在调用前预留');
  const processed = await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(processed.processed, 1);
  assert.equal(processed.results[0].status, 'completed');
  assert.equal(models.state.calls, 1);
  const reportId = processed.results[0].reportId;
  const task = opportunities.getResearchTask(created.taskId);
  assert.equal(task.status, 'completed');
  assert.equal(task.current_step, 'completed');
  const report = opportunities.getResearchReport(reportId);
  assert.equal(report.status, 'completed');
  assert.equal(report.valid, 1);
  assert.equal(report.content.findings.length, 1, '伪造或越权 evidenceId 的结论被丢弃');
  assert.deepEqual(report.content.findings[0].evidenceIds, [activeEvidence[0]], '保留的引用只指向本次冻结证据');
  assert.equal(report.content.droppedInvalidCitations.length, 2);
  assert.deepEqual(report.evidenceManifest.map((item) => item.evidenceId), [activeEvidence[0]]);
  assert.equal(report.cost.usageKnown, true);
  assert.equal(report.cost.tokens, 150);
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
  assert.equal(opportunities.budgetSpent('manual').tokens, 150, '结算后按实际用量记账');
  assert.equal(opportunities.metrics().validReports, 1);
  // 深研任务中心列表：任务与报告全局可见，任务关联最新报告与事件标题。
  const taskList = opportunities.listResearchTasks({ limit: 10 });
  const listedTask = taskList.items.find((item) => item.id === created.taskId);
  assert.ok(listedTask && listedTask.eventTitle, '研究任务列表返回事件标题');
  assert.equal(listedTask.reportId, reportId); assert.equal(listedTask.reportVersion, 1); assert.equal(listedTask.reportValid, true);
  const reportList = opportunities.listResearchReports({ limit: 10 });
  const listedReport = reportList.items.find((item) => item.id === reportId);
  assert.ok(listedReport && listedReport.eventTitle && listedReport.valid);
  assert.equal(listedReport.factRev, report.fact_rev);

  // 同一问题、同一证据范围、同一画像/配置复用；不同证据子集绝不能复用。
  const reused = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [activeEvidence[0]] });
  assert.equal(reused.reuse?.type, 'report');
  assert.equal(reused.reuse.reportId, reportId);
  const otherScope = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [...activeEvidence] });
  assert.notEqual(otherScope.researchKey, preview.researchKey);
  assert.equal(otherScope.reuse, null);
  // 配置签名覆盖账号画像、服务商等；只换服务商也不能误复用。
  opportunities.updateSettings({ manualResearch: { provider: 'test2', dailyCalls: 5, dailyTokens: 50000 } });
  const otherProvider = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [activeEvidence[0]] });
  assert.notEqual(otherProvider.researchKey, preview.researchKey);
  assert.equal(otherProvider.reuse, null);
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 50000 } });

  // 报告显式建批（证据快照/报告版本写入批次关联），同 requestId 幂等。
  const imported = opportunities.importResearchReport(reportId, { requestId: 'report-import-1', date: '2026-12-18', maxAgeHours: 168 });
  assert.ok(imported.batchId);
  assert.equal(imported.reportId, reportId);
  assert.equal(imported.reportVersion, 1);
  assert.equal(imported.stale, false);
  assert.ok(store.getBatch(imported.batchId).hotspots.length >= 1);
  assert.ok(opportunities.all('SELECT * FROM research_batch_refs WHERE report_id=? AND batch_id=?', reportId, imported.batchId).length >= 1);
  assert.equal(opportunities.importResearchReport(reportId, { requestId: 'report-import-1', date: '2026-12-18', maxAgeHours: 168 }).batchId, imported.batchId);

  // 人工额度耗尽：不再派发模型调用，任务保留 waiting_budget。
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 1, dailyTokens: 10000 } });
  const exhausted = opportunities.researchPreview({ eventId: event.id, question: '新的问题：开发者会不会迁移？', factRev: event.factRev, evidenceIds: [...activeEvidence] });
  assert.equal(exhausted.canStart, false);
  assert.equal(exhausted.reasonCode, 'BUDGET_EXHAUSTED');
  const waiting = opportunities.createResearchTask({ eventId: event.id, question: '新的问题：开发者会不会迁移？', factRev: event.factRev, evidenceIds: [...activeEvidence], previewHash: exhausted.previewHash, requestId: 'manual-budget-2' });
  assert.equal(waiting.status, 'waiting_budget');
  assert.equal(models.state.calls, 1, '预算耗尽不发起模型调用');
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
});

test('自动研究真实派发：计划运行创建任务、预留与结算预算、幂等重放、不超发', async (t) => {
  const models = fakeModels();
  const { store, tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具I发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级付费版。', url: 'https://i.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:i', sourceName: '官方', tags: tag('工具I', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  opportunities.updateSettings({ autoResearch: { enabled: true, provider: 'test', dailyQuestions: 2, dailyCalls: 10, dailyTokens: 100000 } });
  const preview = opportunities.planPreview({ asOf: ASOF });
  assert.ok(preview.selected.length >= 1, '有明确事实且无争议的事件应进入自动候选');
  assert.ok(preview.selected.length <= 2);
  const run = opportunities.runPlan({ previewHash: preview.previewHash, requestId: 'auto-plan-run-1', asOf: ASOF });
  assert.equal(run.status, 'ran');
  assert.ok(Array.isArray(run.tasks));
  const queuedTasks = run.tasks.filter((task) => task.status === 'queued');
  assert.ok(queuedTasks.length >= 1);
  assert.equal(opportunities.budgetSpent('auto').calls, queuedTasks.length, '每个自动任务预留一次调用');
  const replay = opportunities.runPlan({ previewHash: preview.previewHash, requestId: 'auto-plan-run-1', asOf: ASOF });
  assert.equal(replay.replayed, true);
  assert.equal(replay.planId, run.planId);
  assert.equal(opportunities.all("SELECT count(*) AS count FROM event_research_tasks WHERE mode='auto'")[0].count, queuedTasks.length, '同 requestId 不重复创建任务');
  const processed = await opportunities.processResearchTasks({ limit: 10 });
  assert.equal(processed.results.filter((item) => item.status === 'completed').length, queuedTasks.length);
  assert.equal(models.state.calls, queuedTasks.length);
  assert.equal(opportunities.budgetSpent('auto').calls, queuedTasks.length);
  assert.equal(opportunities.budgetSpent('auto').tokens, queuedTasks.length * 150, '自动预算按实际用量结算');
  assert.equal(opportunities.all('SELECT count(*) AS count FROM event_research_reports WHERE valid=1')[0].count, queuedTasks.length);
  assert.ok(opportunities.all('SELECT * FROM research_plan_items WHERE plan_id=?', run.planId).length >= queuedTasks.length);
  // 已完成报告后重跑计划不应重新派发同一事件/问题；缓存也已失效并重算研究状态。
  const secondPreview = opportunities.planPreview({ asOf: ASOF });
  assert.equal(secondPreview.selected.length, 0, '已研究事件不再进入自动候选');
  const secondRun = opportunities.runPlan({ previewHash: secondPreview.previewHash, requestId: 'auto-plan-run-2', asOf: ASOF });
  assert.equal(secondRun.queued || 0, 0);
  assert.equal(opportunities.all("SELECT count(*) AS count FROM event_research_tasks WHERE mode='auto'")[0].count, queuedTasks.length);
});

test('榜单快照冻结翻页与详情、搜索分页、增量缓存以及持久化异常可见', async (t) => {
  const { store, tracked, opportunities, add, index, tag } = setup(t);
  add({ title: '工具K发布AI写作，月费89元', summary: '面向开发者，免费额度将于下月生效。', url: 'https://k.example/1', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:k1', sourceName: '官方', tags: tag('工具K', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  add({ title: '工具L发布AI会议，月费79元', summary: '面向开发者，活动截止前可升级。', url: 'https://l.example/1', publishedAt: '2026-12-19T01:30:00.000Z', sourceKey: 'direct:l1', sourceName: '官方', tags: tag('工具L', 'AI会议发布', { object: 'AI会议', actionType: '发布' }) });
  index();
  const first = opportunities.listOpportunities({ board: 'all', limit: 1, asOf: ASOF });
  assert.equal(first.total, 2);
  assert.equal(first.items.length, 1);
  assert.equal(first.nextCursor, '1');
  const originalIds = opportunities.analyzeAll({ asOf: ASOF, persist: true }).items.map((item) => item.eventId).sort();
  const detailBefore = opportunities.opportunityDetail(first.items[0].eventId, { asOf: first.asOf });
  // 新事件到来后，使用同一 asOf + cursor 翻页仍读取原冻结快照，不重复/不遗漏。
  add({ title: '工具M发布AI表格，月费69元', summary: '面向开发者，免费额度将于下月生效。', url: 'https://m.example/1', publishedAt: '2026-12-19T03:00:00.000Z', sourceKey: 'direct:m1', sourceName: '官方', tags: tag('工具M', 'AI表格发布', { object: 'AI表格', actionType: '发布' }) });
  index();
  const second = opportunities.listOpportunities({ board: 'all', limit: 1, asOf: first.asOf, cursor: first.nextCursor });
  assert.equal(second.asOf, first.asOf);
  assert.equal(second.filteredTotal, 2, '冻结快照的事件数量不因新事件改变');
  assert.equal(second.items.length, 1);
  assert.equal([first.items[0].eventId, second.items[0].eventId].sort().join(','), originalIds.join(','));
  assert.equal(second.nextCursor, null);
  const detailFrozen = opportunities.opportunityDetail(first.items[0].eventId, { asOf: first.asOf });
  assert.equal(detailFrozen.factRev, detailBefore.factRev);
  assert.equal(detailFrozen.frozen, true);
  // 搜索走同一规则榜单与快照，能命中题名/理由；同时新事件可在新 asOf 查询到。
  const searched = opportunities.listOpportunities({ board: 'all', limit: 20, q: '工具M', asOf: null });
  assert.equal(searched.total, 1);
  assert.match(searched.items[0].title, /工具M/);
  const searchedAll = opportunities.listOpportunities({ board: 'all', limit: 20, q: '工具M' });
  assert.equal(searchedAll.total, 1);
  // 分析缓存：同一事件变更序号、同一画像/设置与同一15分钟桶只计算一次。
  const nowAsOf = Date.now();
  const a1 = opportunities.analyzeAll({ asOf: nowAsOf, persist: true });
  const a2 = opportunities.analyzeAll({ asOf: nowAsOf, persist: true });
  assert.equal(a2.cached, true);
  assert.equal(a2.items.length, a1.items.length);

  // 持久化失败不能静默：结果带警告，指标暴露 lastAnalysisError。
  const { opportunities: failing, add: add2, index: index2, tag: tag2, store: store2 } = setup(t);
  add2({ title: '工具N发布AI新品，月费59元', summary: '面向开发者，活动截止前可升级。', url: 'https://n.example/1', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:n1', sourceName: '官方', tags: tag2('工具N', 'AI新品发布', { object: 'AI新品', actionType: '发布' }) });
  index2();
  const originalTx = failing.tx.bind(failing);
  failing.tx = () => { throw new Error('simulated disk full'); };
  const failed = failing.analyzeAll({ asOf: Date.now(), persist: true });
  assert.equal(failed.persisted, false);
  assert.match(failed.persistenceWarning, /simulated disk full/);
  assert.match(failing.metrics().lastAnalysisError, /simulated disk full/);
  failing.tx = originalTx;
});

test('前端无值 data 属性按钮使用 Object.hasOwn 判定，搜索/清空/确认/取消不再失效', () => {
  const source = fs.readFileSync(new URL('../public/src/views/opportunities.js', import.meta.url), 'utf8');
  for (const name of ['opSearch', 'opClear', 'opConfirmResearch', 'opCancelResearch']) {
    assert.ok(source.includes(`Object.hasOwn(dataset, '${name}')`), `${name} 必须用属性存在性判定`);
    assert.equal(source.includes(`if (dataset.${name})`), false, `${name} 不能直接用空字符串真值判定`);
  }
  for (const attr of ['data-op-search', 'data-op-clear', 'data-op-confirm-research', 'data-op-cancel-research']) {
    assert.ok(source.includes(attr), `缺少按钮属性 ${attr}`);
  }
});

test('研究重试每次调用独立预留预算：每日1次调用时无效输出重试不会发起第二次模型请求', async (t) => {
  const models = fakeModels();
  const { tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具O发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://o.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:o1', sourceName: '官方', tags: tag('工具O', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence[0].evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 1, dailyTokens: 10000 } });
  let calls = 0;
  models.complete = async () => {
    calls += 1;
    return { content: JSON.stringify({ summary: '没有引用证据', findings: [] }), usage: { total_tokens: 10 }, model: 'fake-research-model' };
  };
  const preview = opportunities.researchPreview({ eventId: event.id, question: '预算重试测试：这个价格对开发者意味着什么？', factRev: event.factRev, evidenceIds: [evidenceId] });
  assert.equal(preview.canStart, true);
  const created = opportunities.createResearchTask({ eventId: event.id, question: '预算重试测试：这个价格对开发者意味着什么？', factRev: event.factRev, evidenceIds: [evidenceId], previewHash: preview.previewHash, requestId: 'retry-budget-task' });
  assert.equal(created.status, 'queued');
  const first = await opportunities.processResearchTasks({ limit: 5, now: Date.now() });
  assert.equal(first.results[0].status, 'retry_wait');
  assert.equal(calls, 1);
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
  assert.equal(opportunities.all('SELECT * FROM research_usage_ledger WHERE task_id=?', created.taskId).length, 1);
  // 让重试到期：第二次尝试必须先取得新的独立预算预留，但每日调用额度已经用完。
  const second = await opportunities.processResearchTasks({ limit: 5, now: Date.now() + 10 * 60 * 1000 });
  assert.equal(calls, 1, '重试不共享首次预留，预算耗尽后不能再调用模型');
  assert.equal(second.results[0].status, 'waiting_budget');
  assert.equal(opportunities.getResearchTask(created.taskId).status, 'waiting_budget');
  assert.equal(opportunities.all('SELECT * FROM research_usage_ledger WHERE task_id=?', created.taskId).length, 1);
  assert.equal(opportunities.getResearchTask(created.taskId).attempts, 2, '第二次领取计入尝试次数，但没有发起模型调用');
});

test('研究结果没有有效证据引用时拒绝成为正式报告；任务不会 completed', async (t) => {
  const models = fakeModels();
  const { tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具P发布AI写作，月费89元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://p.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:p1', sourceName: '官方', tags: tag('工具P', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence[0].evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 3, dailyTokens: 50000 } });
  models.complete = async () => ({ content: JSON.stringify({ summary: '未经证据支持的结论', findings: [] }), usage: { total_tokens: 20 }, model: 'fake-research-model' });
  const preview = opportunities.researchPreview({ eventId: event.id, question: '无引用结论不得通过：这个变更意味着什么？', factRev: event.factRev, evidenceIds: [evidenceId] });
  const created = opportunities.createResearchTask({ eventId: event.id, question: '无引用结论不得通过：这个变更意味着什么？', factRev: event.factRev, evidenceIds: [evidenceId], previewHash: preview.previewHash, requestId: 'no-citation-task' });
  const processed = await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(processed.results[0].status, 'retry_wait');
  assert.equal(processed.results[0].errorCode, 'INVALID_OUTPUT');
  assert.equal(opportunities.get('SELECT count(*) AS count FROM event_research_reports').count, 0);
  assert.equal(opportunities.getResearchTask(created.taskId).status, 'retry_wait');
  assert.equal(opportunities.metrics().validReports, 0);
});

test('执行期间取消任务或事实版本变化，模型返回后不写入有效报告并只结算本次调用费用', async (t) => {
  const models = fakeModels();
  const { store, tracked, opportunities, add, index, tag } = setup(t, { models });
  const tags = tag('工具Q', 'AI写作发布', { object: 'AI写作', actionType: '发布' });
  add({ title: '工具Q发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://q.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:q1', sourceName: '官方', tags });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence[0].evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 10, dailyTokens: 100000 } });
  let release; let started; let capturedEvidence;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  models.complete = async (input) => {
    const payload = JSON.parse(input.messages[1].content);
    capturedEvidence = payload.evidence[0].evidenceId;
    started();
    return new Promise((resolve) => { release = () => resolve({
      content: JSON.stringify({ summary: '已完成但不应提交的报告', findings: [{ statement: '结论', evidenceIds: [capturedEvidence] }] }),
      usage: { total_tokens: 150 }, model: 'fake-research-model',
    }); });
  };
  const question = '研究期间取消：这个价格对开发者的影响？';
  const preview = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId] });
  const created = opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: preview.previewHash, requestId: 'cancel-in-flight-task' });
  const running = opportunities.processResearchTasks({ limit: 5 });
  await startedPromise;
  const cancelled = opportunities.cancelResearchTask(created.taskId);
  assert.equal(cancelled.status, 'cancelled');
  release();
  const processed = await running;
  assert.equal(processed.results[0].status, 'cancelled');
  assert.equal(processed.results[0].aborted, true);
  assert.equal(opportunities.getResearchTask(created.taskId).status, 'cancelled', '模型返回不能覆盖已取消状态');
  assert.equal(opportunities.get('SELECT count(*) AS count FROM event_research_reports WHERE event_id=?', event.id).count, 0, '取消后不产生有效报告');
  assert.equal(opportunities.metrics().validReports, 0);
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
  assert.equal(opportunities.budgetSpent('manual').tokens, 150, '已发出的调用仍按实际用量结算');

  // 事实版本在模型执行期间发生更正：旧任务结果丢弃，任务标 superseded。
  const started2 = new Promise((resolve) => { started = resolve; });
  const question2 = '研究期间事实更正：这个价格对开发者的影响？';
  const preview2 = opportunities.researchPreview({ eventId: event.id, question: question2, factRev: event.factRev, evidenceIds: [evidenceId] });
  const created2 = opportunities.createResearchTask({ eventId: event.id, question: question2, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: preview2.previewHash, requestId: 'stale-in-flight-task' });
  const running2 = opportunities.processResearchTasks({ limit: 5 });
  await started2;
  add({ title: '工具Q发布AI写作，月费更正为79元', summary: '更正：月费调整为79元。', url: 'https://q.example/price', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:q2', sourceName: '官方更正', tags });
  index();
  release();
  const processed2 = await running2;
  assert.equal(processed2.results[0].status, 'superseded');
  assert.equal(processed2.results[0].aborted, true);
  assert.equal(opportunities.getResearchTask(created2.taskId).status, 'superseded');
  assert.equal(opportunities.getResearchTask(created2.taskId).error_code, 'FACT_CHANGED');
  assert.equal(opportunities.get('SELECT count(*) AS count FROM event_research_reports WHERE event_id=?', event.id).count, 0, '事实版本变化后旧结果不写成有效报告');
  assert.equal(opportunities.budgetSpent('manual').calls, 2);
});

test('快速分析与深度研究模式分离：deep 请求联网搜索并单列未核验线索，quick 只做冻结证据分析', async (t) => {
  const seen = [];
  const models = {
    config: { defaultProvider: 'test', providers: { test: { maxOutputTokens: 4096 } } },
    async complete(input) {
      seen.push(input);
      const payload = JSON.parse(input.messages[1].content);
      const evidenceId = payload.evidence[0].evidenceId;
      return {
        content: JSON.stringify({
          summary: '条件性摘要', findings: [{ statement: '冻结证据支持的结论', evidenceIds: [evidenceId] }],
          counterEvidence: ['存在相反观点'], unknowns: [], suggestedAngles: [], evidenceGaps: [],
          supplementalSources: [{ title: '外部原始出处', url: 'https://external.example/source', publisher: '外部媒体', excerpt: '补充信息', usedFor: '核对原始出处' }],
        }),
        usage: { total_tokens: 150 }, model: 'fake-research-model',
      };
    },
  };
  const { tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具R发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://r.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:r1', sourceName: '官方', tags: tag('工具R', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence[0].evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 100000, dailySearchCalls: 2 } });
  const question = '这个产品的月费变化对开发者有什么影响？';
  const quick = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'quick' });
  const deep = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep' });
  assert.equal(quick.mode, 'quick'); assert.equal(deep.mode, 'deep');
  assert.notEqual(quick.researchKey, deep.researchKey, '研究模式进入复用键');
  assert.ok(deep.budget.reserveTokens > quick.budget.reserveTokens, '深度研究预留更高预算');
  assert.match(deep.modeLabel, /深度研究/);
  const deepTask = opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep', previewHash: deep.previewHash, requestId: 'deep-task-1' });
  const deepRun = await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(seen[0].webSearch, true, '深度研究请求联网搜索');
  const deepReport = opportunities.getResearchReport(deepRun.results.find((item) => item.status === 'completed').reportId);
  assert.equal(deepReport.content.researchMode, 'deep');
  assert.equal(deepReport.content.webSearchRequested, true);
  assert.equal(deepReport.content.supplementalSources.length, 1);
  assert.equal(deepReport.content.supplementalSources[0].verification, 'lead_unverified');
  const quickTask = opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'quick', previewHash: quick.previewHash, requestId: 'quick-task-1' });
  const quickRun = await opportunities.processResearchTasks({ limit: 5 });
  assert.ok(seen[1].webSearch !== true, '快速分析不请求联网搜索');
  const quickReport = opportunities.getResearchReport(quickRun.results.find((item) => item.status === 'completed').reportId);
  assert.equal(quickReport.content.researchMode, 'quick');
  assert.equal(quickReport.content.supplementalSources.length, 0, '快速分析不引入外部线索');
  assert.ok(deepTask.taskId && quickTask.taskId);
});

test('取消后重新执行任务不复用已释放预算记录；新预留重新占用额度，后续任务不得越界', async (t) => {
  const models = fakeModels();
  const { tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具S发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://s.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:s1', sourceName: '官方', tags: tag('工具S', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence.find((row) => row.valid_to === null).evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 1, dailyTokens: 50000 } });
  const questionA = '取消后重试预算测试：这个价格意味着什么？';
  const previewA = opportunities.researchPreview({ eventId: event.id, question: questionA, factRev: event.factRev, evidenceIds: [evidenceId] });
  const taskA = opportunities.createResearchTask({ eventId: event.id, question: questionA, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: previewA.previewHash, requestId: 'released-budget-a' });
  assert.equal(taskA.status, 'queued');
  assert.equal(opportunities.cancelResearchTask(taskA.taskId).status, 'cancelled');
  assert.equal(opportunities.budgetSpent('manual').calls, 0, '取消排队任务释放未调用预留');
  assert.equal(opportunities.all('SELECT * FROM research_usage_ledger WHERE task_id=?', taskA.taskId)[0].status, 'released');
  const retried = opportunities.retryResearchTask(taskA.taskId);
  assert.equal(retried.status, 'queued');
  const ledgersA = opportunities.all('SELECT * FROM research_usage_ledger WHERE task_id=? ORDER BY id', taskA.taskId);
  assert.equal(ledgersA.length, 2, '释放记录保留审计，重新执行写入新的预留记录');
  assert.equal(ledgersA[0].status, 'released');
  assert.equal(ledgersA[1].status, 'reserved');
  assert.notEqual(ledgersA[1].call_key, ledgersA[0].call_key);
  assert.equal(opportunities.budgetSpent('manual').calls, 1, '新的预留重新占用每日额度');
  const questionB = '预算已被重试任务占用：新的问题？';
  const previewB = opportunities.researchPreview({ eventId: event.id, question: questionB, factRev: event.factRev, evidenceIds: [evidenceId] });
  assert.equal(previewB.canStart, false);
  assert.equal(previewB.reasonCode, 'BUDGET_EXHAUSTED');
  const taskB = opportunities.createResearchTask({ eventId: event.id, question: questionB, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: previewB.previewHash, requestId: 'released-budget-b' });
  assert.equal(taskB.status, 'waiting_budget');
  assert.equal(opportunities.all('SELECT * FROM research_usage_ledger WHERE task_id=?', taskB.taskId).length, 0);
  const processed = await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(processed.results.filter((item) => item.status === 'completed').length, 1);
  assert.equal(models.state.calls, 1, '重试 A 与新建 B 合计只允许一次模型调用');
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
  assert.equal(opportunities.metrics().validReports, 1);
});

test('研究期间证据被移除或内容变化：模型返回后最终复核失效，不写有效报告', async (t) => {
  const models = fakeModels();
  const { store, tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具T发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://t.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:t1', sourceName: '官方', tags: tag('工具T', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence.find((row) => row.valid_to === null).evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 100000 } });
  let release; let started;
  models.complete = async (input) => {
    const payload = JSON.parse(input.messages[1].content);
    const cited = payload.evidence[0].evidenceId;
    started();
    return new Promise((resolve) => { release = () => resolve({ content: JSON.stringify({ summary: '证据被移除前已完成的分析', findings: [{ statement: '原结论', evidenceIds: [cited] }] }), usage: { total_tokens: 150 }, model: 'fake-research-model' }); });
  };
  started = null;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const question = '证据被移除测试：这个价格意味着什么？';
  const preview = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId] });
  const task = opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: preview.previewHash, requestId: 'detach-evidence-task' });
  const running = opportunities.processResearchTasks({ limit: 5 });
  await startedPromise;
  // 模拟编辑在模型执行期间解除该证据与事件的归属（不改变事实版本即可发生）。
  store.db.prepare('UPDATE event_evidence_links SET valid_to=? WHERE event_id=? AND evidence_id=?').run(Date.now(), event.id, evidenceId);
  release();
  const processed = await running;
  assert.equal(processed.results[0].status, 'superseded');
  assert.equal(processed.results[0].reasonCode, 'EVIDENCE_DETACHED');
  const current = opportunities.getResearchTask(task.taskId);
  assert.equal(current.status, 'superseded');
  assert.equal(current.error_code, 'EVIDENCE_DETACHED');
  assert.equal(opportunities.get('SELECT count(*) AS count FROM event_research_reports').count, 0, '证据被移除后旧结果不能成为有效报告');
  assert.equal(opportunities.metrics().validReports, 0);
  assert.equal(opportunities.budgetSpent('manual').calls, 1);
  assert.equal(opportunities.budgetSpent('manual').tokens, 150);
});

test('联网搜索预算独立预留/扣减：deep 额度不足停在 waiting_budget，quick 不受搜索额度影响', async (t) => {
  const models = fakeModels();
  const { tracked, opportunities, add, index, tag } = setup(t, { models });
  add({ title: '工具U发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://u.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:u1', sourceName: '官方', tags: tag('工具U', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence.find((row) => row.valid_to === null).evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 100000, dailySearchCalls: 0 } });
  const q1 = '深度模式无搜索额度：这个价格意味着什么？';
  const noSearch = opportunities.researchPreview({ eventId: event.id, question: q1, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep' });
  assert.equal(noSearch.canStart, false);
  assert.equal(noSearch.reasonCode, 'SEARCH_BUDGET_EXHAUSTED');
  assert.equal(noSearch.budget.remainingSearchCalls, 0);
  const blocked = opportunities.createResearchTask({ eventId: event.id, question: q1, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep', previewHash: noSearch.previewHash, requestId: 'deep-no-search' });
  assert.equal(blocked.status, 'waiting_budget');
  assert.equal(models.state.calls, 0, '搜索额度不足时 deep 不调用模型');
  await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(models.state.calls, 0);

  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 100000, dailySearchCalls: 1 } });
  const q2 = '深度模式一次搜索额度：这个价格意味着什么？';
  const deep = opportunities.researchPreview({ eventId: event.id, question: q2, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep' });
  assert.equal(deep.canStart, true);
  assert.equal(deep.budget.remainingSearchCalls, 1);
  const deepTask = opportunities.createResearchTask({ eventId: event.id, question: q2, factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep', previewHash: deep.previewHash, requestId: 'deep-one-search' });
  assert.equal(deepTask.status, 'queued');
  assert.equal(opportunities.budgetSpent('manual').searchCalls, 1, 'deep 调用前独立预留搜索次数');
  const deepRun = await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(deepRun.results[0].status, 'completed');
  assert.equal(opportunities.budgetSpent('manual').searchCalls, 1, 'deep 结算后搜索次数仍占用当日额度');
  const exhausted = opportunities.researchPreview({ eventId: event.id, question: '第二次深度研究：还能再搜吗？', factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep' });
  assert.equal(exhausted.canStart, false);
  assert.equal(exhausted.reasonCode, 'SEARCH_BUDGET_EXHAUSTED');
  const waitingSearch = opportunities.createResearchTask({ eventId: event.id, question: '第二次深度研究：还能再搜吗？', factRev: event.factRev, evidenceIds: [evidenceId], mode: 'deep', previewHash: exhausted.previewHash, requestId: 'deep-second-search' });
  assert.equal(waitingSearch.status, 'waiting_budget');
  const quick = opportunities.researchPreview({ eventId: event.id, question: '不联网的快速分析仍可使用：这个价格意味着什么？', factRev: event.factRev, evidenceIds: [evidenceId], mode: 'quick' });
  assert.equal(quick.canStart, true, '搜索额度耗尽不影响 quick');
  const quickTask = opportunities.createResearchTask({ eventId: event.id, question: '不联网的快速分析仍可使用：这个价格意味着什么？', factRev: event.factRev, evidenceIds: [evidenceId], mode: 'quick', previewHash: quick.previewHash, requestId: 'quick-no-search' });
  assert.equal(quickTask.status, 'queued');
  const quickRun = await opportunities.processResearchTasks({ limit: 5 });
  assert.equal(quickRun.results.find((item) => item.taskId === quickTask.taskId).status, 'completed');
  assert.equal(models.state.calls, 2);
  assert.equal(opportunities.budgetSpent('manual').searchCalls, 1, 'quick 不消耗搜索预算');
});

test('过期报告建批前必须预览差异并明确确认历史版本；未确认返回409且不建批', async (t) => {
  const models = fakeModels();
  const { store, tracked, opportunities, add, index, tag } = setup(t, { models });
  const tags = tag('工具V', 'AI写作发布', { object: 'AI写作', actionType: '发布' });
  add({ title: '工具V发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://v.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:v1', sourceName: '官方', tags });
  index();
  let event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence.find((row) => row.valid_to === null).evidence_id;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 100000 } });
  const question = '过期报告导入确认：这个价格意味着什么？';
  const preview = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId] });
  const task = opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: preview.previewHash, requestId: 'stale-report-task' });
  const processed = await opportunities.processResearchTasks({ limit: 5 });
  const reportId = processed.results[0].reportId;
  assert.equal(processed.results[0].status, 'completed');
  // 官方更正价格，事实版本递增，旧报告与当前事实产生差异。
  add({ title: '工具V发布AI写作，月费更正为79元', summary: '更正：月费由99元下调为79元。', url: 'https://v.example/price', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:v2', sourceName: '官方更正', tags });
  index();
  event = tracked.listEvents().items[0];
  const stalePreview = opportunities.reportImportPreview(reportId);
  assert.equal(stalePreview.stale, true);
  assert.equal(stalePreview.canImport, true);
  assert.equal(stalePreview.requiresConfirmation, true);
  assert.ok(stalePreview.currentFactRev > stalePreview.reportFactRev);
  assert.ok(stalePreview.diff.changed.length >= 1, '展示新旧事实差异');
  assert.ok(stalePreview.diff.changed.some((item) => String(item.before.value) === '99' && String(item.after.value) === '79'));
  assert.match(stalePreview.recommendation, /确认使用历史版本/);
  const batchCountBefore = opportunities.get('SELECT count(*) AS count FROM research_batch_refs WHERE report_id=?', reportId).count;
  assert.throws(
    () => opportunities.importResearchReport(reportId, { requestId: 'stale-no-confirm', date: '2026-12-18', maxAgeHours: 168 }),
    (error) => error.status === 409 && error.code === 'STALE_REPORT_CONFIRMATION_REQUIRED',
  );
  assert.equal(opportunities.get('SELECT count(*) AS count FROM research_batch_refs WHERE report_id=?', reportId).count, batchCountBefore, '未确认时不创建批次');
  assert.throws(
    () => opportunities.importResearchReport(reportId, { requestId: 'stale-wrong-hash', date: '2026-12-18', maxAgeHours: 168, confirmStale: true, previewHash: 'wrong-hash' }),
    (error) => error.status === 409 && error.code === 'STALE_REPORT_CONFIRMATION_REQUIRED',
  );
  const imported = opportunities.importResearchReport(reportId, { requestId: 'stale-confirm', date: '2026-12-18', maxAgeHours: 168, confirmStale: true, previewHash: stalePreview.previewHash });
  assert.ok(imported.batchId);
  assert.equal(imported.stale, true);
  assert.equal(imported.confirmedStale, true);
  assert.ok(opportunities.all('SELECT * FROM research_batch_refs WHERE report_id=? AND batch_id=?', reportId, imported.batchId).length >= 1);
});


test('榜单分类：最新变化为 progress 时进入重大进展榜（latestChange Map 取值修复回归）', (t) => {
  const { store, tracked, opportunities, add, index, tag } = setup(t);
  add({ title: '码流工具发布免费版，个人开发者每月100次构建额度', summary: '面向个人开发者提供免费额度，超出后可升级付费版，活动月底前截止。', url: 'https://flow.example/free', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:flow', sourceName: '官方公告', tags: tag('码流工具', '发布免费版', { object: '免费版', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const change = store.db.prepare('SELECT seq FROM event_changes WHERE event_id=? ORDER BY seq DESC LIMIT 1').get(event.id);
  store.db.prepare("UPDATE event_changes SET kind='progress' WHERE seq=?").run(change.seq);
  const asOf = Date.parse('2026-12-19T04:16:00.000Z');
  const all = opportunities.listOpportunities({ board: 'all', limit: 10, asOf, window: '24h' });
  const item = all.items.find((row) => row.eventId === event.id);
  assert.equal(item.metrics.D, 80, 'progress 最新变化应带来 D=80 的事实增量，而非恒为 0');
  const major = opportunities.listOpportunities({ board: 'major', limit: 10, asOf, window: '24h' });
  assert.ok(major.items.some((row) => row.eventId === event.id), 'progress 事件应进入重大进展榜');
});
