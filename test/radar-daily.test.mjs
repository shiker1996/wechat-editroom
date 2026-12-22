import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import {
  normalizeDailyRange, radarEventView, radarNewsItem, radarDailyFocus,
  ensureDailyReportBatch, latestDailyReportBatch, dailyJobView,
} from '../server/features/articles/application/radar-daily.mjs';
import { normalizeDailySocialPlan, fallbackDailySocialPlan, renderDailySocialHtml } from '../server/features/articles/application/daily-social-pipeline.mjs';

const NOW = Date.parse('2026-12-22T04:00:00.000Z');
const HOUR = 3600000;

function sampleEvent(overrides = {}) {
  return {
    id: 'event-1', title: 'Anthropic 发布 Claude 新模型', time: NOW - HOUR, score: 79,
    eventCardStatus: 'ready',
    eventCard: {
      conclusion: 'Anthropic 发布两款新模型，定价与上一代持平。',
      background: '新模型面向编码与专业工作。',
      confirmed_facts: ['价格与上一代持平', '新增 3D 创作能力'],
      unverified: ['实际评测数据仍待核实'], disagreements: [],
      timeline: [{ time: '2026-12-22', fact: '正式发布' }],
    },
    items: [{
      id: 1, title: 'Claude 新模型上线', url: 'https://example.com/claude', published: NOW - HOUR,
      origins: [{ label: 'Readhub', role: 'fact' }, { label: 'TechCrunch', role: 'fact' }],
    }],
    platforms: 2, tags: { category: '产品与技术动态', subjects: ['Anthropic'], actions: ['发布', '产品更新'], occasions: ['产品发布'] },
    ...overrides,
  };
}

test('早报时间范围支持预设与自定义，并拒绝越界或倒置区间', () => {
  const preset = normalizeDailyRange({}, NOW);
  assert.equal(preset.preset, '24h');
  assert.equal(preset.from, NOW - 24 * HOUR);
  assert.equal(preset.to, NOW);
  assert.match(preset.label, /12\/21/);
  const custom = normalizeDailyRange({ from: NOW - 6 * HOUR, to: NOW - HOUR, preset: '48h' }, NOW);
  assert.equal(custom.preset, '48h');
  assert.equal(custom.hours, 5);
  const pureCustom = normalizeDailyRange({ from: NOW - 3 * HOUR, to: NOW }, NOW);
  assert.equal(pureCustom.preset, '');
  assert.throws(() => normalizeDailyRange({ from: NOW, to: NOW - 1 }, NOW), /开始时间必须早于结束时间/);
  assert.throws(() => normalizeDailyRange({ from: NOW - 200 * HOUR, to: NOW }, NOW), /近 7 天/);
  assert.throws(() => normalizeDailyRange({ from: NOW - HOUR, to: NOW + 60 * 60000 }, NOW), /不能晚于当前时间/);
});

test('雷达事件转早报输入：保留事件卡事实、来源链接与阅读视角', () => {
  const event = sampleEvent();
  const view = radarEventView(event);
  assert.equal(view.id, 'event-1');
  assert.equal(view.score, 79);
  assert.deepEqual(view.subjects, ['Anthropic']);
  assert.equal(view.confirmedFacts, 2);
  assert.equal(view.unverifiedCount, 1);
  const item = radarNewsItem(event);
  assert.equal(item.event_id, 'event-1');
  assert.deepEqual(item.key_facts, ['价格与上一代持平', '新增 3D 创作能力']);
  assert.deepEqual(item.uncertainties, ['实际评测数据仍待核实']);
  assert.equal(item.sources[0].url, 'https://example.com/claude');
  assert.equal(item.sources[0].source, 'Readhub / TechCrunch');
  assert.ok(item.event_time.endsWith('Z'));
  const second = sampleEvent({
    id: 'event-2', title: 'Anthropic 回应开发者质疑', time: NOW - 2 * HOUR, score: 56,
    tags: { category: '政策与公共议题', subjects: ['Anthropic', '开发者'], actions: ['争议回应'], occasions: ['社交讨论'] },
  });
  const range = normalizeDailyRange({}, NOW);
  const focus = radarDailyFocus([event, second], range);
  assert.equal(focus.source, 'radar');
  assert.ok(focus.labels.includes('Anthropic'));
  assert.equal(focus.relations.find((item) => item.dimension === 'who' && item.key === 'Anthropic').eventIds.length, 2);
  assert.equal(focus.relations.find((item) => item.dimension === 'what').key, '发布');
  assert.deepEqual(focus.eventIds, ['event-1', 'event-2']);
  const fallback = radarDailyFocus([sampleEvent({ id: 'bare', tags: {} })], range);
  assert.equal(fallback.relations.length, 0);
  assert.match(fallback.labels[0], /热点精选/);
});

test('雷达事件范围按事件时间过滤，只返回事件卡就绪的事件', () => {
  const store = new Store(':memory:');
  try {
    const radar = new Radar(store, null, () => false, { root: process.cwd(), config: {}, now: () => NOW });
    radar.save('radar:hn', 'HN', [
      { title: '旧事件', url: 'https://example.com/old', publishedAt: new Date(NOW - 48 * HOUR).toISOString() },
      { title: '新事件', url: 'https://example.com/new', publishedAt: new Date(NOW - 2 * HOUR).toISOString() },
      { title: '无卡事件', url: 'https://example.com/nocard', publishedAt: new Date(NOW - HOUR).toISOString() },
    ]);
    const rows = store.db.prepare('SELECT id, title FROM radar_items ORDER BY id').all();
    for (const row of rows.filter((item) => item.title !== '无卡事件')) {
      store.db.prepare("INSERT INTO radar_event_cards(event_id,fingerprint,card_json,status,error,generated_at,updated_at) VALUES(?,?,?,'ready','',?,?)")
        .run(String(row.id), `fp-${row.id}`, JSON.stringify({ conclusion: `${row.title}的结论`, confirmed_facts: ['事实'] }), NOW, NOW);
    }
    const recent = radar.eventsForRange(NOW - 24 * HOUR, NOW, { now: NOW });
    assert.deepEqual(recent.map((event) => event.title), ['新事件']);
    assert.equal(recent[0].eventCardStatus, 'ready');
    assert.equal(recent[0].eventCard.conclusion, '新事件的结论');
    assert.deepEqual(radar.eventsForRange(NOW - 72 * HOUR, NOW - 30 * HOUR, { now: NOW }).map((event) => event.title), ['旧事件']);
    assert.deepEqual(radar.eventsForRange(NOW - HOUR, NOW, { now: NOW }), [], '事件卡未就绪的事件不能进入早报');
  } finally { store.close(); }
});

test('每日早报使用隐藏的 daily 存储容器，不进入批次列表、当前批次与总览计数', () => {
  const store = new Store(':memory:');
  try {
    const regular = store.createBatch({ date: '2026-12-22', title: '普通批次', requestedTracks: ['article'] });
    const report = ensureDailyReportBatch(store, '2026-12-22');
    assert.equal(report.batch_type, 'daily');
    assert.equal(report.title, '每日早报｜2026-12-22');
    assert.equal(ensureDailyReportBatch(store, '2026-12-22').id, report.id, '同一天早报复用同一容器');
    assert.equal(ensureDailyReportBatch(store, '2026-12-21').id !== report.id, true);
    assert.equal(latestDailyReportBatch(store).id, report.id);
    assert.equal(store.listBatches(20).some((batch) => batch.id === report.id), false);
    assert.equal(store.latestActiveBatch().id, regular.id);
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM batches WHERE batch_type='daily'").get().n >= 1, true);
  } finally { store.close(); }
});

test('雷达来源早报在生成链路中跳过批次补卡，并记录来源、范围与事件快照', () => {
  const pipeline = fs.readFileSync(new URL('../server/features/articles/llm/daily-pipeline.mjs', import.meta.url), 'utf8');
  const handlers = fs.readFileSync(new URL('../server/features/batches/application/ai-job-handlers.mjs', import.meta.url), 'utf8');
  const routes = fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs', import.meta.url), 'utf8');
  assert.match(pipeline, /const radarSource = source === 'radar' && Array\.isArray\(sourceEvents\)/);
  assert.match(pipeline, /if \(radarSource\) \{[\s\S]*?读取热点雷达所选[\s\S]*?\} else \{[\s\S]*?ensureBatchEventCards/);
  assert.match(pipeline, /source: radarSource \? 'radar' : 'batch', time_range: radarSource \? sourceRange : null/);
  assert.match(pipeline, /来源：热点雷达事件卡/);
  assert.match(handlers, /sourceEvents: options\.sourceEvents \|\| null/);
  assert.match(routes, /if \(ids\.length < 2\) return respond\(json, response, 400, \{ error: '请至少选择 2 个热点事件' \}\)/);
  assert.match(routes, /if \(selected\.length !== ids\.length\) return respond\(json, response, 409/);
  assert.match(routes, /ensureDailyReportBatch\(store, reportDate\)/);
  assert.match(routes, /id: reportBatch\.id, title: reportBatch\.title/);
});

test('早报图文把模型方案归一化为封面+内容页+结尾，并在缺失时回退到事件卡排版', () => {
  const events = [
    radarNewsItem(sampleEvent()),
    radarNewsItem(sampleEvent({ id: 'event-2', title: 'Anthropic 回应开发者质疑', time: NOW - 2 * HOUR, score: 56, tags: { category: '政策与公共议题', subjects: ['Anthropic', '开发者'], actions: ['争议回应'], occasions: ['社交讨论'] } })),
  ];
  const range = normalizeDailyRange({}, NOW);
  const plan = normalizeDailySocialPlan({
    title: ' AI 早报：<三件事> ', subtitle: '一条导语',
    highlights: ['要点一', '要点二', '要点三'],
    pages: [
      { kicker: '模型', title: '第一页', summary: '第一页摘要', points: ['第一条', '第二条'], event_ids: ['event-1'] },
      { kicker: '回应', title: '第二页', summary: '第二页摘要', points: ['只有一条'], event_ids: ['event-2', 'not-selected'] },
    ],
    ending: { title: '结尾', takeaway: '趋势判断', question: '你会先试哪个？' },
  }, events, range, '2026-12-22');
  assert.equal(plan.title, 'AI 早报：<三件事>');
  assert.equal(plan.pages.length, 2);
  assert.deepEqual(plan.pages[1].eventIds, ['event-2'], '未知事件 ID 必须被过滤');
  assert.ok(plan.pages[0].sources.length >= 1);
  assert.equal(plan.pages[0].sources[0].url, 'https://example.com/claude');
  const html = renderDailySocialHtml(plan, { date: '2026-12-22', range, eventCount: events.length });
  assert.equal((html.match(/<section class="page /g) || []).length, 4, '封面 + 2 个内容页 + 结尾 = 4 页');
  assert.match(html, /AI 早报：&lt;三件事&gt;/, '标题必须转义');
  assert.doesNotMatch(html, /<script/i);
  const fallback = fallbackDailySocialPlan(events, range, '2026-12-22');
  assert.match(fallback.title, /12月22日热点早报/);
  assert.ok(fallback.pages.length >= 2);
  const normalized = normalizeDailySocialPlan({}, events, range, '2026-12-22');
  assert.ok(normalized.pages.length >= 2, '方案缺页时回退为事件卡自动排版');
  assert.ok(normalized.allSources.length >= 1);
});

test('每日早报任务持久化与视图保留文章/图文类型，失败任务可按原类型重试', () => {
  const store = new Store(':memory:');
  try {
    const batch = store.createBatch({ date: '2026-12-22', title: '早报图文测试', requestedTracks: [] });
    const social = store.createAiRun({ id: 'run-social', batchId: batch.id, type: 'daily', provider: 'p', queued: true, focuses: [{ dimension: 'event', key: 'e1' }], outputKind: 'social' });
    assert.equal(JSON.parse(social.result_json).outputKind, 'social');
    assert.deepEqual(JSON.parse(social.result_json).focuses, [{ dimension: 'event', key: 'e1' }]);
    const article = store.createAiRun({ id: 'run-article', batchId: batch.id, type: 'daily', provider: 'p', queued: true, focuses: [{ dimension: 'event', key: 'e1' }] });
    assert.equal(JSON.parse(article.result_json).outputKind, undefined, '文章任务保持历史 result_json 形状');
    const view = dailyJobView({ id: 'run-social', status: 'failed', progress: '失败', error: 'x', provider: 'p', result_json: social.result_json, created_at: 'a', updated_at: 'b' });
    assert.equal(view.outputKind, 'social');
    assert.deepEqual(view.focuses, [{ dimension: 'event', key: 'e1' }]);
    const done = dailyJobView({ id: 'run-done', status: 'completed', provider: 'p', result_json: JSON.stringify({ source: 'radar', outputKind: 'social', eventIds: ['e1', 'e2'], range: { from: 1, to: 2 }, focuses: [] }), created_at: 'a', updated_at: 'b' });
    assert.equal(done.outputKind, 'social');
    assert.deepEqual(done.eventIds, ['e1', 'e2']);
  } finally { store.close(); }
});
