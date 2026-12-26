import { addTestHackerNewsSources } from './helpers/hacker-news-sources.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { Radar, adaptiveMinutesFor } from '../server/features/collection/application/radar.mjs';
import { radarEvents } from '../public/src/core/radar-events.js';
import { normalizeExternalIngest } from '../server/features/collection/application/external-ingest.mjs';
import { handleSystemRoutes } from '../server/platform/http/routes/system-routes.mjs';
import { eventEvidenceDigest } from '../server/features/collection/application/radar-insights.mjs';
import { RadarModelUsage } from '../server/features/collection/application/radar-ai.mjs';
import { WORKBENCH_SCHEMA_VERSION } from '../server/platform/persistence/migrations.mjs';

const account = {
  name: '测试号', description: '写给开发者', readerProfile: 'AI 与软件开发者', contentPillars: ['AI 产品'],
  editorialCategories: [{ name: 'AI产品', description: '产品发布与技术变化' }, { name: '商业变化', description: '公司经营与组织' }],
};

function fixture(t, options = {}) {
  const store = new Store(':memory:');
  addTestHackerNewsSources(store);
  const radar = new Radar(store, options.collect || null, options.batchBusy || (() => false), {
    accountContext: () => options.account || account, clock: options.clock, budget: options.budget,
  });
  t.after(() => store.close());
  return { store, radar };
}

function factsFor(row) {
  if (row.title.includes('桌面助手')) {
    return [row.title.includes('回应')
      ? ['A公司', '回应', '桌面助手', '争议回应', '争议回应', row.title]
      : ['A公司', '发布', '桌面助手', '发布', '产品发布', row.title]];
  }
  return [['B公司', '裁员', '旧业务', '裁员', '组织调整', row.title]];
}

function mockModels({ calls = [], topics = true } = {}) {
  return { complete: async ({ messages, purpose }) => {
    const payload = JSON.parse(messages[1].content);
    calls.push(purpose);
    if (purpose === 'radar-facts') return Object.fromEntries(payload.map(row => [row.id, factsFor(row)]));
    if (purpose === 'radar-relations') return { pairs: payload.map(([index, a, b]) => {
      const progress = a.quote.includes('回应') || b.quote.includes('回应');
      const different = a.object !== b.object || a.subject === 'B公司' || b.subject === 'B公司';
      return [index, different ? 'no' : progress ? 'progress' : 'same', 0.96,
        different ? '' : progress ? 'A 回应桌面助手争议' : 'A 发布桌面助手', different ? '' : '同一产品的后续事实'];
    }) };
    if (purpose === 'radar-value') return { scores: payload.events.map(event => {
      const good = event.title.includes('桌面助手');
      return good
        ? { eventId: event.eventId, audienceFit: 90, usefulness: 85, informationGain: 80, differentiation: 75, evidenceAccess: 70, historyNovelty: 80, formatFit: 85, category: 'AI产品', format: '文章', reason: '直接服务核心读者' }
        : { eventId: event.eventId, audienceFit: 40, usefulness: 35, informationGain: 30, differentiation: 30, evidenceAccess: 40, historyNovelty: 30, formatFit: 40, category: '商业变化', format: '文章', reason: '与当前内容支柱关联较弱' };
    }) };
    if (purpose === 'radar-topics') return { topics: topics ? [
      { title: '桌面助手上线后，开发者先验证哪三件事', thesis: '把发布信息变成可执行检查', angle: '上手验证', readerBenefit: '减少选型成本', format: '文章', score: 88, reason: '贴合受众' },
      { title: '一张图看懂新版桌面助手的能力边界', thesis: '用同一标准比较旧版与新版', angle: '图解', readerBenefit: '快速判断适配性', format: '图文', score: 82, reason: '便于收藏' },
    ] : [] };
    throw new Error('unexpected purpose ' + purpose);
  } };
}

test('RSSHub 按站点命名空间区分平台，同站不同路由不增加平台数', () => {
  const now = 1_800_000_000_000;
  const sources = [
    'rsshub:/ithome/ranking/24h',
    'rsshub:/ithome/it',
    'rsshub:/tmtpost/new?limit=30',
    'rsshub:/36kr/hot-list',
    'rsshub:/juejin/aicoding',
    'rsshub:/readhub/hot',
  ];
  const rows = sources.map((source, index) => ({
    id: index + 1, published: now, origins: [{ source, role: 'heat' }],
  }));
  const group = [{ eventId: 'rsshub-sites', ids: rows.map(row => row.id) }];
  const event = radarEvents(rows, now, true, group)[0];
  assert.equal(event.platforms, 5);
  assert.equal(event.heatPlatforms, 5);
  assert.equal(event.score, 46); // Base 10 + capped platform and item breadth.
  const sameSite = radarEvents(rows.slice(0, 2), now, true, [{ eventId: 'same', ids: [1, 2] }])[0];
  assert.equal(sameSite.heatPlatforms, 1);
  assert.equal(sameSite.score, 14);
  const facts = rows.map(row => ({ ...row, origins: row.origins.map(origin => ({ ...origin, role: 'fact' })) }));
  assert.equal(radarEvents(facts, now, true, group)[0].score, 10);
});

test('来源角色覆盖素材并参与角色感知的热度计算', t => {
  const now = 1_800_000_000_000;
  const base = { published: now, first_seen: now, last_seen: now };
  const factRows = [
    { ...base, id: 1, url: 'https://a', title: '事实1', origins: [{ source: 'x:external:1', label: 'X', role: 'fact' }] },
    { ...base, id: 2, url: 'https://b', title: '事实2', origins: [{ source: 'reddit:r/a', label: 'Reddit', role: 'fact' }] },
    { ...base, id: 3, url: 'https://c', title: '事实3', origins: [{ source: 'radar:hn', label: 'HN', role: 'fact' }] },
  ];
  const decision = [{ eventId: 'event-a', ids: [1, 2, 3], title: '同一件事' }];
  const facts = radarEvents(factRows, now, true, decision)[0];
  assert.equal(facts.platforms, 3);
  assert.equal(facts.heatPlatforms, 0);
  assert.equal(facts.roleCounts.fact, 3);
  assert.equal(facts.score, 10, '纯事实来源不应伪装成传播热度');

  const heatRows = factRows.map(row => ({ ...row, origins: [{ ...row.origins[0], role: 'heat' }] }));
  const heat = radarEvents(heatRows, now, true, decision)[0];
  assert.equal(heat.heatPlatforms, 3);
  assert.equal(heat.roleCounts.heat, 3);
  assert.ok(heat.score > facts.score);
  const withExtraHeatOrigin = radarEvents(factRows.map(row => row.id === 1
    ? { ...row, origins: [...row.origins, { source: 'radar:hn', label: 'HN', role: 'heat' }] }
    : row), now, true, decision)[0];
  assert.equal(eventEvidenceDigest(withExtraHeatOrigin), eventEvidenceDigest(facts), '热度来源变化不应让创作价值失效');

  const { radar } = fixture(t);
  radar.save('x:external:1', 'X', [{ title: '发布桌面助手', url: 'https://example.org/a' }], { role: 'fact' });
  radar.save('reddit:r/a', 'Reddit', [{ title: '发布桌面助手', url: 'https://example.org/a' }], { role: 'heat' });
  let row = radar.list('all').items[0];
  assert.deepEqual(row.origins.map(origin => origin.role).sort(), ['fact', 'heat']);
  radar.setItemRole(row.id, 'opinion');
  row = radar.list('all').items[0];
  assert.deepEqual(row.origins.map(origin => origin.role), ['opinion', 'opinion']);
  radar.setItemRole(row.id, '');
  row = radar.list('all').items[0];
  assert.deepEqual(row.origins.map(origin => origin.role).sort(), ['fact', 'heat']);

  const normalized = normalizeExternalIngest({ channel: 'wechat', sourceId: 'opinion', role: 'opinion',
    items: [{ title: '观点', url: 'https://example.org/b', role: 'heat' }] });
  assert.equal(normalized.role, 'opinion');
  assert.equal(normalized.items[0].role, 'heat');
  assert.throws(() => normalizeExternalIngest({ channel: 'wechat', items: [{ title: 'x', role: 'authority' }] }), /role/);
});

test('采集模式默认手动，自动模式按近七天产出每天调整频率并记录耗时', async t => {
  let now = Date.UTC(2026, 11, 1, 0, 0, 0);
  let calls = 0;
  let collectedSource = null;
  const { radar, store } = fixture(t, {
    clock: () => now,
    collect: async source => {
      collectedSource = source;
      calls += 1;
      return Array.from({ length: 5 }, (_, index) => ({ title: `新素材 ${calls}-${index}`, url: `https://example.org/${calls}/${index}` }));
    },
  });
  let hn = radar.status().find(source => source.key === 'radar:hn');
  assert.equal(hn.mode, 'manual');
  assert.equal(hn.role, 'heat');
  radar.configure('radar:hn', { mode: 'auto' });
  hn = radar.status().find(source => source.key === 'radar:hn');
  assert.equal(hn.adaptive, 1);
  assert.equal(hn.minutes, 30);
  await radar.tick();
  assert.equal(calls, 1);
  assert.equal(collectedSource.source_key, 'radar:hn');
  assert.equal(collectedSource.plugin_id, 'hacker-news-collector');
  hn = radar.status().find(source => source.key === 'radar:hn');
  assert.equal(hn.added, 5);
  assert.equal(hn.scanned, 5);
  assert.ok(hn.duration_ms >= 0);
  let run = store.db.prepare("SELECT * FROM radar_runs WHERE source='radar:hn' ORDER BY id DESC LIMIT 1").get();
  assert.equal(run.status, 'ok');
  assert.equal(run.added, 5);
  assert.equal(run.fetched, 5);
  assert.equal(hn.due, now + 30 * 60000);

  now += 24 * 3600000 + 60000;
  await radar.tick();
  hn = radar.status().find(source => source.key === 'radar:hn');
  assert.equal(hn.minutes, 15, '连续有产出的来源应缩短到更低间隔');
  assert.equal(calls, 2);
  assert.equal(hn.due, now + 15 * 60000);

  assert.equal(adaptiveMinutesFor({ source_key: 'radar:hn' }, []), 30);
  assert.equal(adaptiveMinutesFor({ source_key: 'radar:hn' }, [{ status: 'ok', added: 5 }]), 15);
  assert.equal(adaptiveMinutesFor({ source_key: 'radar:hn' }, [{ status: 'ok', added: 0 }, { status: 'ok', added: 0 }]), 120);
  assert.equal(adaptiveMinutesFor({ source_key: 'reddit:r/a' }, [{ status: 'ok', added: 0 }]), 180);
});

test('外部推送来源只接收推送，热度模式自动采用热度角色', t => {
  const { radar } = fixture(t);
  radar.save('x:external:push', '外部源', [{ title: '推送素材', url: 'https://example.org/push' }], { role: 'opinion' });
  const source = radar.status().find(item => item.key === 'x:external:push');
  assert.equal(source.mode, 'push');
  assert.equal(source.fetchable, false);
  assert.equal(source.role, 'opinion');
  assert.throws(() => radar.configure(source.key, { mode: 'auto' }), /外部推送来源/);
  radar.configure('radar:hn', { mode: 'heat' });
  assert.equal(radar.status().find(item => item.key === 'radar:hn').role, 'heat');
  assert.throws(() => radar.configure('radar:hn', { mode: 'invalid' }), /采集模式/);
});

test('创作价值独立于热度，按账号画像评分、缓存、校准并拆成多个可执行选题', async t => {
  const now = Date.UTC(2026, 11, 21, 8, 0, 0);
  const { radar, store } = fixture(t, { clock: () => now });
  radar.save('x:external:1', 'X', [
    { title: 'A 发布桌面助手', url: 'https://example.org/a' },
    { title: 'A 发布桌面助手，开放下载', url: 'https://example.org/b', summary: '新版本开放下载' },
  ], { role: 'fact' });
  radar.save('x:external:2', 'X', [{ title: 'B 公司裁员，旧业务重组', url: 'https://example.org/c' }], { role: 'fact' });
  const calls = [];
  const models = mockModels({ calls });
  assert.equal((await radar.analyze(models)).count, 1);
  let events = radar.list('events');
  assert.equal(events.total, 2);
  assert.ok(events.items.every(event => event.value === null && event.suggestion === '待评估'));
  const firstEvaluation = await radar.evaluate(models);
  assert.equal(firstEvaluation.evaluated, 2);
  assert.equal(firstEvaluation.pending, 2);
  const valueCalls = calls.filter(purpose => purpose === 'radar-value').length;
  const secondEvaluation = await radar.evaluate(models);
  assert.equal(secondEvaluation.evaluated, 0);
  assert.equal(secondEvaluation.cached, 2);
  assert.equal(calls.filter(purpose => purpose === 'radar-value').length, valueCalls, '相同输入应复用价值评分');

  let recommend = radar.list('recommend');
  assert.equal(recommend.total, 1, '低于60分的已评价值保留在总览，但不进入为我推荐');
  assert.equal(recommend.recommendedCount, 1);
  assert.equal(recommend.recommendMinScore, 60);
  assert.deepEqual(recommend.categories, ['AI产品'], '分类标签只展示推荐子集中实际有事件且计数大于0的分类');
  assert.deepEqual(recommend.categoryFacets, [{ name: 'AI产品', count: 1 }]);
  const lowValue = radar.list('events').items.find(item => item.title.includes('裁员'));
  assert.ok(lowValue.value.score < 60);
  assert.equal(lowValue.suggestion, '暂不创作');
  assert.equal(radar.list('hot').items.some(item => String(item.id) === String(lowValue.id)), true, '低分事件仍可在热榜/事件全景查看');
  assert.match(recommend.items[0].title, /桌面助手/);
  assert.equal(recommend.items[0].value.score, 82);
  assert.equal(recommend.items[0].value.category, 'AI产品');
  assert.equal(recommend.items[0].value.dimensions.audienceFit, 90);
  assert.equal(recommend.items[0].suggestion, '深度体验');
  assert.ok(recommend.items[0].score < recommend.items[0].value.score, '热度与创作价值必须独立');
  assert.equal(radar.list('recommend', 0, { category: 'AI产品' }).total, 1);
  assert.equal(radar.list('recommend', 0, { category: '商业变化' }).total, 0, '低分事件的分类不应出现在推荐筛选中');

  radar.feedback(recommend.items[0].id, 'useful');
  recommend = radar.list('recommend');
  assert.equal(recommend.items[0].recommendScore, 84);
  assert.equal(recommend.items[0].feedback.verdict, 'useful');
  assert.equal(recommend.items[0].value.score, 82, '反馈校准不篡改原始创作价值');
  radar.feedback(recommend.items[0].id, 'clear');
  assert.equal(radar.list('recommend').items[0].feedback, null);

  radar.save('x:external:1', 'X', [{ title: 'A 发布桌面助手，新增价格说明', url: 'https://example.org/a-price' }], { role: 'fact' });
  await radar.analyze(models);
  let changed = radar.list('events').items.find(item => item.title.includes('桌面助手'));
  assert.equal(changed.valueStale, true, '事件证据变化后旧价值必须标为待重评');
  assert.equal(changed.suggestion, '待重评');
  assert.equal(radar.list('recommend').total, 0, '待重评的旧评分不继续作为当前推荐');
  const refreshed = await radar.evaluate(models);
  assert.equal(refreshed.evaluated, 1);
  assert.equal(refreshed.cached, 1);
  changed = radar.list('events').items.find(item => item.title.includes('桌面助手'));
  assert.equal(changed.valueStale, false);
  assert.equal(radar.list('recommend').total, 1);

  const event = changed;
  const topicResult = await radar.topics(event.id, models);
  assert.equal(topicResult.topics.length, 2);
  assert.equal(topicResult.topics[0].title.includes('桌面助手'), true);
  assert.equal(topicResult.topics[0].selected, false);
  radar.selectTopic(topicResult.topics[0].id, true);
  const basket = radar.list('basket');
  assert.equal(basket.items.length, 3);
  assert.equal(basket.topics.length, 1);
  assert.equal(basket.topics[0].eventId, String(event.id));
  assert.ok(basket.items.every(item => item.picked === 1));
  const regenerated = await radar.topics(event.id, models);
  assert.equal(regenerated.topics.length, 2);
  assert.equal(regenerated.topics.filter(topic => topic.selected).length, 1, '再次拆解必须保留已采用的选题');
  assert.equal(regenerated.topics.find(topic => topic.selected).title, topicResult.topics[0].title);

  const noLimitRadar = new Radar(store, null, () => false, {
    accountContext: () => ({ ...account, description: '换了定位' }), clock: () => now, budget: { minute: 0, hour: 0, day: 0 },
  });
  const reevaluated = await noLimitRadar.evaluate(models);
  assert.ok(reevaluated.evaluated > 0, '旧的预算配置不再限制雷达模型调用');
  assert.equal(noLimitRadar.list('recommend').items[0].value.score, 82);
  assert.ok(radar.usage.usage(now).day > 0, '实际模型调用仍有持久化用量记录');
});

test('为我推荐只统计并展示推荐子集的分类，高价值未分类事件不参与推荐', async t => {
  const now = Date.UTC(2026, 11, 21, 8, 30, 0);
  const { radar, store } = fixture(t, { clock: () => now });
  radar.save('x:external:1', 'X', [
    { title: 'A 发布桌面助手', url: 'https://example.org/a' },
    { title: 'A 发布桌面助手，开放下载', url: 'https://example.org/b' },
  ], { role: 'fact' });
  radar.save('x:external:2', 'X', [{ title: 'B 公司裁员，旧业务重组', url: 'https://example.org/c' }], { role: 'fact' });
  const models = mockModels();
  await radar.analyze(models);
  await radar.evaluate(models);
  const events = radar.list('events').items;
  const good = events.find(event => event.title.includes('桌面助手'));
  const other = events.find(event => event.title !== good.title);
  assert.equal(radar.list('recommend').total, 1);

  // 即使分值很高，分类无法归属的事件也不进入推荐，也不生成“未分类”推荐标签。
  store.db.prepare('UPDATE radar_value SET score=90, category=? WHERE event_id=?').run('未分类', String(other.id));
  store.db.prepare("UPDATE radar_event_tags SET tags_json=json_set(tags_json,'$.category','未分类') WHERE event_id=?").run(String(other.id));
  let recommend = radar.list('recommend');
  assert.equal(recommend.total, 1);
  assert.equal(recommend.recommendedCount, 1);
  assert.equal(recommend.valueCount, 2);
  assert.deepEqual(recommend.categories, ['AI产品']);
  assert.deepEqual(recommend.categoryFacets, [{ name: 'AI产品', count: 1 }]);
  assert.equal(recommend.items.some(event => String(event.id) === String(other.id)), false);
  assert.equal(radar.list('events').items.some(event => String(event.id) === String(other.id)), true, '未分类事件保留在完整事件全景中可查');

  // 标签缺失但创作价值已有可归属分类时仍可推荐，并按同一分类口径计入标签和卡片。
  store.db.prepare("UPDATE radar_value SET category='商业变化' WHERE event_id=?").run(String(other.id));
  store.db.prepare('DELETE FROM radar_event_tags WHERE event_id=?').run(String(other.id));
  recommend = radar.list('recommend');
  assert.equal(recommend.total, 2);
  assert.deepEqual(Object.fromEntries(recommend.categoryFacets.map(item => [item.name, item.count])), { AI产品: 1, 商业变化: 1 });
  assert.equal(recommend.items.find(event => String(event.id) === String(other.id)).value.category, '商业变化');
});

test('关注保留素材锚点，新进展可提示并标记已看，创作批次可双向关联且删除不影响雷达', async t => {
  let now = Date.UTC(2026, 11, 21, 9, 0, 0);
  const { radar, store } = fixture(t, { clock: () => now });
  radar.save('x:external:1', 'X', [
    { title: 'A 发布桌面助手', url: 'https://example.org/a' },
    { title: 'A 发布桌面助手，开放下载', url: 'https://example.org/b' },
  ], { role: 'fact' });
  const models = mockModels();
  await radar.analyze(models);
  const event = radar.list('events').items[0];
  radar.follow(event.id, true);
  let followed = radar.list('following');
  assert.equal(followed.total, 1);
  assert.equal(followed.items[0].newProgress, false);

  now += 3600000;
  radar.save('wechat:external:9', '公众号', [{ title: 'A 回应桌面助手争议', url: 'https://example.org/c', summary: '官方作出回应' }], { role: 'opinion' });
  await radar.analyze(models);
  radar.pickEvent(event.id, true);
  assert.equal(radar.list('basket').items.length, 3, '事件级选择应使用同一事件的全部素材');
  followed = radar.list('following');
  assert.equal(followed.total, 1);
  assert.equal(followed.items[0].id, event.id, '语义归组后关注事件应保持身份');
  assert.equal(followed.items[0].newProgress, true);
  assert.equal(followed.items[0].progressCount, 1);
  assert.equal(followed.items[0].progressKind, 'progress');
  assert.match(followed.items[0].newItems[0].title, /回应/);
  assert.equal(followed.progressCount, 1);
  radar.markSeen(event.id);
  assert.equal(radar.list('following').items[0].newProgress, false);

  const historyBatch = store.createBreakingBatch({ date: '2026-12-21', title: '已写过的桌面助手', urls: ['https://example.org/a'] });
  let linked = radar.list('events').items[0];
  assert.equal(linked.authored, true);
  assert.equal(linked.linkedBatches[0].id, historyBatch.id);
  assert.equal(linked.linkedBatches[0].via, 'url');

  const newBatch = store.createBreakingBatch({ date: '2026-12-21', title: '跟进桌面助手回应', urls: ['https://example.org/c'] });
  radar.linkBatch(newBatch.id, { itemIds: [linked.items[2].id] });
  linked = radar.list('events').items[0];
  assert.ok(linked.linkedBatches.some(batch => batch.id === newBatch.id && batch.via === 'radar'));
  store.deleteBatch(newBatch.id);
  linked = radar.list('events').items[0];
  assert.equal(linked.linkedBatches.some(batch => batch.id === newBatch.id), false);
  assert.equal(radar.list('all').items.length, 3, '删除创作批次不删除雷达素材');
  assert.equal(radar.list('events').items[0].linkedBatches[0].id, historyBatch.id);
});

test('雷达 HTTP 路由覆盖配置、评估、角色、选题、关注与反馈', async t => {
  const now = Date.UTC(2026, 11, 21, 10, 0, 0);
  const { radar } = fixture(t, { clock: () => now });
  const send = async (method, pathname, input = null, search = '') => {
    let result;
    await handleSystemRoutes({
      radar, store: radar.store, root: process.cwd(), resourceRoot: process.cwd(),
      config: { collection: {} }, models: mockModels(),
      request: { method, headers: {} }, response: {},
      pathname, searchParams: new URLSearchParams(search),
      body: async () => input,
      json: (_response, status, payload) => { result = { status, payload }; },
    });
    return result;
  };
  assert.equal((await send('GET', '/api/radar/items', null, 'mode=hot&page=0')).status, 200);
  assert.equal((await send('GET', '/api/radar/items', null, 'mode=unknown')).status, 400);
  let response = await send('POST', '/api/radar/configure', { key: 'radar:hn', mode: 'auto' });
  assert.equal(response.status, 200);
  assert.equal(response.payload.source.mode, 'auto');
  assert.equal(response.payload.source.adaptive, 1);
  radar.save('x:external:1', 'X', [{ title: 'A 发布桌面助手', url: 'https://example.org/a' }, { title: 'A 发布桌面助手，开放下载', url: 'https://example.org/b' }], { role: 'fact' });
  response = await send('POST', '/api/radar/item-role', { id: radar.list('all').items[0].id, role: 'opinion' });
  assert.equal(response.payload.role, 'opinion');
  response = await send('POST', '/api/radar/analyze', {});
  assert.equal(response.status, 202);
  assert.equal(response.payload.job.kind, 'analyze');
  assert.equal(response.payload.deduplicated, true, '采集已入队的归组任务不应重复添加');
  response = await send('POST', '/api/radar/evaluate', {});
  assert.equal(response.status, 202);
  assert.equal(response.payload.job.kind, 'evaluate');
  response = await send('GET', '/api/radar/queue');
  assert.equal(response.status, 200);
  assert.equal(response.payload.counts.queued, 2);
  assert.equal((await radar.analyze(mockModels())).cached, false);
  assert.equal((await radar.evaluate(mockModels())).evaluated, 1);
  const event = radar.list('events').items[0];
  response = await send('POST', '/api/radar/feedback', { eventId: event.id, verdict: 'useful' });
  assert.equal(response.status, 200);
  response = await send('POST', '/api/radar/follow', { eventId: event.id, follow: true });
  assert.equal(response.payload.followed, true);
  response = await send('POST', '/api/radar/follow-seen', { eventId: event.id });
  assert.equal(response.payload.seen, 2);
  response = await send('POST', '/api/radar/topics', { eventId: event.id });
  assert.equal(response.payload.topics.length, 2);
  response = await send('POST', '/api/radar/topic-select', { id: response.payload.topics[0].id, selected: true });
  assert.equal(response.payload.selected, true);
  response = await send('POST', '/api/radar/event-pick', { eventId: event.id, picked: false });
  assert.equal(response.payload.count, 2);
  response = await send('POST', '/api/radar/pick', { id: event.items[0].id, picked: true });
  assert.equal(response.payload.ok, true);
  assert.equal((await send('POST', '/api/radar/ingest', { channel: 'wechat', sourceId: 'x', items: [{ title: 'a', url: 'https://example.org/c' }] })).status, 503);
  assert.equal((await send('POST', '/api/radar/missing', {})).status, 404);
});

test('旧雷达定时行升级到当前 schema 时补齐默认角色且可重复启动', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'radar-migration-'));
  const file=path.join(root,'workbench.db');
  let store=new Store(file);
  try{
    store.db.prepare("INSERT INTO radar_schedule(source,minutes,due,created_at,error) VALUES('radar:hn',5,0,1,'')").run();
    store.db.exec('DELETE FROM schema_migrations WHERE version=51');
    store.close();store=new Store(file);
    const row=store.db.prepare("SELECT * FROM radar_schedule WHERE source='radar:hn'").get();
    assert.equal(row.role,'heat');
    assert.equal(row.mode,'auto');
    assert.equal(row.adaptive,0);
    assert.equal(store.db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v,WORKBENCH_SCHEMA_VERSION);
    store.close();store=new Store(file);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n,WORKBENCH_SCHEMA_VERSION);
  }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('先关注单条素材，归组后仍沿素材锚点提示新成员', async t => {
  const { radar }=fixture(t);
  radar.save('x:external:1','X',[{title:'A 发布桌面助手',url:'https://example.org/single'}],{role:'fact'});
  const single=radar.list('events').items[0];
  radar.follow(single.id,true);
  radar.save('x:external:1','X',[{title:'A 发布桌面助手，开放下载',url:'https://example.org/second'}],{role:'fact'});
  await radar.analyze(mockModels());
  const followed=radar.list('following');
  assert.equal(followed.total,1);
  assert.equal(followed.items[0].items.length,2);
  assert.equal(followed.items[0].newProgress,true);
  assert.deepEqual(followed.items[0].newItems.map(item=>item.title),['A 发布桌面助手，开放下载']);
  radar.markSeen(followed.items[0].id);
  assert.equal(radar.list('following').items[0].newProgress,false);
});

test('雷达模型用量在调用前预留，失败也计数且窗口按时间滚动，不设调用上限', async t => {
  let now = 1_800_000_000_000;
  const { store } = fixture(t, { clock: () => now });
  const usage = new RadarModelUsage(store.db, { now: () => now });
  await assert.rejects(usage.complete({ purpose: 'radar-value' }, async () => { throw new Error('upstream offline'); }), /upstream offline/);
  assert.deepEqual(store.db.prepare('SELECT purpose,status,created_at FROM radar_ai_calls ORDER BY id').all().map(row => ({ ...row })),
    [{ purpose: 'radar-value', status: 'failed', created_at: now }]);
  assert.deepEqual(usage.usage(now), { minute: 1, hour: 1, day: 1 });
  for (let index = 0; index < 12; index += 1) {
    assert.equal(await usage.complete({ purpose: 'radar-facts' }, async () => `ok-${index}`), `ok-${index}`);
  }
  assert.deepEqual(usage.usage(now), { minute: 13, hour: 13, day: 13 });
  now += 60001;
  assert.deepEqual(usage.usage(now), { minute: 0, hour: 13, day: 13 });
  now += 3600001;
  assert.deepEqual(usage.usage(now), { minute: 0, hour: 0, day: 13 });
  now += 86400001;
  assert.deepEqual(usage.usage(now), { minute: 0, hour: 0, day: 0 });
  assert.equal(store.db.prepare("SELECT count(*) n FROM radar_ai_calls WHERE status='completed'").get().n, 12);
});

test('自动来源支持显式固定间隔，切换自适应模式会重置到期时间', t => {
  const now = 1_800_000_000_000;
  const { radar } = fixture(t, { clock: () => now });
  assert.throws(() => radar.configure('radar:hn', { mode: 'auto', minutes: 7 }), /无效采集间隔/);
  let source = radar.configure('radar:hn', { mode: 'auto', minutes: 15 }).source;
  assert.equal(source.mode, 'auto');
  assert.equal(source.minutes, 15);
  assert.equal(source.adaptive, 0, '显式间隔应保持固定，而不是悄悄自适应');
  assert.equal(source.due, 0);
  source = radar.configure('radar:hn', { mode: 'heat' }).source;
  assert.equal(source.role, 'heat');
  assert.equal(source.adaptive, 1);
  assert.equal(source.minutes, 30);
  assert.equal(source.adapted_at, now);
});

test('编辑反馈与内容反馈进入价值评估指纹，无效模型结果保留旧评分', async t => {
  const now = Date.UTC(2026, 11, 21, 8, 0, 0);
  const { radar, store } = fixture(t, { clock: () => now });
  let snapshot = {
    generated_at: '2026-12-21T07:00:00.000Z', confidence: 'high', linked_article_count: 2,
    topic_signals: ['AI 工具验证'], recommendations: ['更重视可复核的体验'],
  };
  store.getLatestContentFeedbackSnapshot = () => snapshot;
  radar.save('x:external:1', 'X', [
    { title: 'A 发布桌面助手', url: 'https://example.org/a' },
    { title: 'A 发布桌面助手，开放下载', url: 'https://example.org/b' },
  ], { role: 'fact' });
  radar.save('x:external:2', 'X', [{ title: 'B 公司裁员，旧业务重组', url: 'https://example.org/c' }], { role: 'fact' });
  const base = mockModels();
  const inputs = [];
  const models = {
    complete: async input => {
      if (input.purpose === 'radar-value') inputs.push(JSON.parse(input.messages[1].content));
      return base.complete(input);
    },
  };
  await radar.analyze(models);
  assert.equal((await radar.evaluate(models)).evaluated, 2);
  assert.deepEqual(inputs.at(-1).contentFeedback.topicSignals, ['AI 工具验证']);
  assert.equal(inputs.at(-1).contentFeedback.linkedArticleCount, 2);
  assert.deepEqual(inputs.at(-1).editorFeedback, []);

  const good = radar.list('recommend').items[0];
  radar.feedback(good.id, 'useful', '更值得投入验证');
  let result = await radar.evaluate(models);
  assert.equal(result.evaluated, 2, '编辑反馈改变了评估上下文，旧指纹应失效');
  assert.equal(inputs.at(-1).editorFeedback[0].verdict, 'useful');
  assert.equal(inputs.at(-1).editorFeedback[0].reason, '更值得投入验证');

  snapshot = { ...snapshot, generated_at: '2026-12-21T08:00:00.000Z', topic_signals: ['强调一手验证'] };
  result = await radar.evaluate(models);
  assert.equal(result.evaluated, 2, '公众号内容反馈更新也应触发重新评估');
  assert.deepEqual(inputs.at(-1).contentFeedback.topicSignals, ['强调一手验证']);

  const before = store.db.prepare('SELECT event_id,score,reason,event_digest FROM radar_value ORDER BY event_id').all();
  snapshot = { ...snapshot, generated_at: '2026-12-21T08:30:00.000Z', recommendations: ['更重视结构化证据'] };
  await assert.rejects(radar.evaluate({ complete: async () => ({ scores: [] }) }), /遗漏事件/);
  assert.deepEqual(store.db.prepare('SELECT event_id,score,reason,event_digest FROM radar_value ORDER BY event_id').all(), before,
    '模型给出无效结果时不得覆盖上次有效评分');
  assert.ok(store.db.prepare("SELECT count(*) n FROM radar_ai_calls WHERE purpose='radar-value'").get().n >= 4,
    '无效模型输出仍应计入一次实际模型调用');
});

test('无雷达表的 v50 数据库可升级到当前 schema 并建立全部雷达表与推理队列', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-v50-upgrade-'));
  const file = path.join(root, 'workbench.db');
  let store = new Store(file);
  try {
    const radarTables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'radar_%' ORDER BY name").all().map(row => row.name);
    assert.ok(radarTables.length >= 13);
    store.db.exec('PRAGMA foreign_keys=OFF');
    for (const table of radarTables) store.db.exec(`DROP TABLE IF EXISTS ${table}`);
    store.db.exec('PRAGMA foreign_keys=ON');
    store.db.prepare('DELETE FROM schema_migrations WHERE version IN (51,52,53,54,55,56,59)').run();
    store.close();
    store = new Store(file);
    assert.equal(store.db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v, WORKBENCH_SCHEMA_VERSION);
    const upgraded = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'radar_%'").all().map(row => row.name);
    assert.deepEqual(upgraded.sort(), radarTables);
    assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
