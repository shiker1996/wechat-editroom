import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { radarContentKind } from '../server/shared/domain/radar-content-routing.mjs';
import { seedCuratedContentRoutes } from '../server/features/batches/application/curated-content-routing.mjs';
import { handleBatchRoutes } from '../server/platform/http/routes/batch-routes.mjs';

test('单仓库介绍走工具图文，生态报道与多项目事件走事件', () => {
  assert.equal(radarContentKind([{ url: 'https://github.com/a/tool' }]), 'tool_cards');
  assert.equal(radarContentKind([{ url: 'https://github.com/a/tool.git' }, { url: 'https://github.com/a/tool' }]), 'tool_cards');
  assert.equal(radarContentKind([{ url: 'https://github.com/a/tool' }, { url: 'https://github.com/b/tool' }]), 'event');
  assert.equal(radarContentKind([{ url: 'https://example.org/open-source-news' }]), 'event');
  assert.equal(radarContentKind([{ url: 'https://github.com/a/tool/issues/1' }]), 'event');
  assert.equal(radarContentKind([{ url: 'https://github.com/a/agent-compress' },
    { url: 'https://example.org/story', title: 'Show HN: Agent-compress 开源工具介绍' }]), 'tool_cards');
  assert.equal(radarContentKind([{ url: 'https://github.com/a/agent-compress' },
    { url: 'https://example.org/story', title: 'Agent-compress 发布漏洞公告' }]), 'event');
});

test('混合创作记录自动创建工具图文、事件图文和待研判文章候选，重复执行幂等', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-22', title: '混合', curationMode: 'radar' });
  store.addHotspots(batch.id, 'radar-curated', [
    { sourceKey: 'radar:1', title: 'Agent-compress', url: 'https://github.com/CryogenicPlanet/agent-compress', radarEventId: 'tool' },
    { sourceKey: 'radar:2', title: '开源基金会发布新政策', url: 'https://example.org/policy', radarEventId: 'news' },
  ]);
  assert.deepEqual(seedCuratedContentRoutes({ store, batch: store.getBatch(batch.id) }), { tools: 1, events: 1 });
  assert.equal(store.listCandidates(batch.id, 'article').length, 1);
  const social = store.listCandidates(batch.id, 'social_cards');
  assert.deepEqual(social.map(item => item.output_mode).sort(), ['wechat-event-cards', 'wechat-tool-cards']);
  seedCuratedContentRoutes({ store, batch: store.getBatch(batch.id) });
  assert.equal(store.listCandidates(batch.id, 'social_cards').length, 2);
});

test('选用事件时补拆选题，已有选题复用，失败保留素材选择', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const radar = new Radar(store, async () => []);
  radar.save('github:ai-interest', 'GitHub', [{ title: 'Agent-compress',
    url: 'https://github.com/CryogenicPlanet/agent-compress', summary: '压缩聊天记录',
    publishedAt: new Date().toISOString() }]);
  const event = radar.list('events').items[0];
  let calls = 0;
  const models = { complete: async () => {
    calls += 1;
    return { content: JSON.stringify({ topics: [{ title: 'Agent-compress 的用途',
      thesis: '压缩聊天记录', angle: '使用边界', format: '文章', score: 80 }] }) };
  } };
  const result = await radar.pickEventWithTopics(event.id, true, models);
  assert.equal(result.topicCount, 1);
  assert.equal(radar._topics().get(String(event.id))[0].format, '图文');
  await radar.pickEventWithTopics(event.id, true, models);
  assert.equal(calls, 1);
  assert.equal(radar.pickEvent(event.id, false).picked, false);
  radar.save('test', '测试', [{ title: '另一项独立事件', url: 'https://example.org/other',
    publishedAt: new Date().toISOString() }]);
  const other = radar.list('events').items.find(item => item.id !== event.id);
  const failed = await radar.pickEventWithTopics(other.id, true, { complete: async () => { throw new Error('模型异常'); } });
  assert.match(failed.topicError, /模型异常/);
  assert.equal(failed.picked, true);
  assert.equal(calls, 1);
});

test('直接创建创作记录也生成选题并立即进入对应推荐池', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const radar = new Radar(store, async () => []);
  radar.save('github:ai-interest', 'GitHub', [{ title: 'Agent-compress',
    url: 'https://github.com/CryogenicPlanet/agent-compress', summary: '压缩聊天记录',
    publishedAt: new Date().toISOString() }]);
  radar.save('news', '新闻', [{ title: '开源基金会发布新政策', url: 'https://example.org/policy',
    publishedAt: new Date().toISOString() }]);
  const eventIds = radar.list('events').items.map(item => item.id);
  const models = { complete: async () => ({ content: JSON.stringify({ topics: [{
    title: '面向读者的具体选题', thesis: '核心命题', angle: '具体角度', format: '文章', score: 80,
  }] }) }) };
  let response;
  await handleBatchRoutes({ request: { method: 'POST' }, pathname: '/api/batches/curated', store, radar, models,
    body: async () => ({ radarLink: { eventIds } }),
    json: (_, status, data) => { response = { status, data }; } });
  assert.equal(response.status, 201);
  assert.equal(store.listCandidates(response.data.id, 'article').length, 1);
  const cards = store.listCandidates(response.data.id, 'social_cards');
  assert.deepEqual(cards.map(item => item.output_mode).sort(), ['wechat-event-cards', 'wechat-tool-cards']);
  assert.ok(cards.every(item => item.hotspot_title === '面向读者的具体选题'));
  assert.equal(response.data.radar_selection.topicWarnings.length, 0);
});
