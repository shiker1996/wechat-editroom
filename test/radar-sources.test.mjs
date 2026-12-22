import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { Radar, radarCollector } from '../server/features/collection/application/radar.mjs';

function addSource(store, input) {
  return store.upsertCollectionSource({ pluginVersion: '1.0.0', enabled: true, origin: 'test', ...input });
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

test('雷达采集设置列出全部采集源，停用来源只展示且不参与任何抓取', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sources = [
    { pluginId: 'feed-collector', sourceType: 'direct', sourceKey: 'direct:https://example.org/feed.xml', label: '直连 RSS 示例', config: { url: 'https://example.org/feed.xml' } },
    { pluginId: 'rsshub-collector', sourceType: 'rsshub', sourceKey: 'rsshub:/demo/news', label: 'RSSHub 示例', config: { route: '/demo/news?limit=30' } },
    { pluginId: 'rsshub-collector', sourceType: 'twitter', sourceKey: 'twitter:/twitter/user/demo', label: 'RSSHub X 示例', config: { route: '/twitter/user/demo?limit=30' } },
    { pluginId: 'x-search-collector', pluginVersion: '2.0.0', sourceType: 'x', sourceKey: 'x:fixed:AI radar:Latest', label: 'X 搜索示例', config: { mode: 'fixed', query: 'AI radar', searchType: 'Latest', limit: 20, maxAgeHours: 168 } },
    { pluginId: 'wechat-account-collector', sourceType: 'wechat', sourceKey: 'wechat:ghid:demo', label: '公众号示例', config: { identifier: 'demo', identifierType: 'ghid', limit: 20, maxAgeHours: 168 } },
    { pluginId: 'github-discovery-collector', sourceType: 'github-ai', sourceKey: 'github:ai-interest', label: 'GitHub AI 兴趣发现', config: { createdWithinDays: 7, minStars: 100, limit: 30 } },
    { pluginId: 'paper-radar-collector', sourceType: 'paper', sourceKey: 'paper:radar', label: '论文雷达示例', config: { windowDays: 7, limit: 10 } },
  ].map(input => addSource(store, input));
  const disabledReddit = addSource(store, {
    pluginId: 'reddit-collector', sourceType: 'reddit', sourceKey: 'reddit:r/demo', label: '停用的 Reddit 示例',
    config: { subreddit: 'demo', sort: 'hot', limit: 15 }, enabled: false,
  });
  const disabledFeed = addSource(store, {
    pluginId: 'feed-collector', sourceType: 'direct', sourceKey: 'direct:https://disabled.example/feed.xml', label: '停用的 RSS 示例',
    config: { url: 'https://disabled.example/feed.xml' }, enabled: false,
  });

  const radar = new Radar(store, async () => []);
  const status = radar.status();
  assert.equal(status.length, 2 + sources.length + 2, '2 个内置 HN + 所有启用和停用的采集源');
  assert.deepEqual(new Set(status.map(source => source.key)), new Set([
    'radar:hn', 'radar:hn-front', ...sources.map(source => source.source_key), disabledReddit.source_key, disabledFeed.source_key,
  ]));
  for (const source of sources) {
    const listed = status.find(item => item.key === source.source_key);
    assert.equal(listed.enabled, true, source.source_key);
    assert.equal(listed.fetchable, true, source.source_key);
    assert.equal(listed.mode, 'manual', '未配置的启用来源默认仍为手动');
  }
  assert.equal(status.find(item => item.key === sources[3].source_key).role, 'heat', '内置 X 默认作为热度来源');
  assert.equal(status.find(item => item.key === sources[4].source_key).role, 'opinion', '内置公众号默认作为观点来源');
  assert.equal(status.find(item => item.key === sources[2].source_key).role, 'heat', 'RSSHub 的 X 路由默认作为热度来源');
  assert.equal(status.find(item => item.key === sources[1].source_key).role, 'fact', 'RSSHub 普通资讯路由默认作为事实来源');
  for (const source of [disabledReddit, disabledFeed]) {
    const listed = status.find(item => item.key === source.source_key);
    assert.equal(listed.enabled, false);
    assert.equal(listed.fetchable, false);
  }
  const enabledKeys = new Set(radar.catalog().map(source => source.source_key));
  assert.equal(enabledKeys.has(disabledReddit.source_key), false);
  assert.equal(enabledKeys.has(disabledFeed.source_key), false);
  assert.equal(enabledKeys.has(sources[1].source_key), true);
  assert.equal(enabledKeys.has(sources[3].source_key), true);
  assert.equal(enabledKeys.has(sources[4].source_key), true);
  assert.throws(() => radar.configure(disabledReddit.source_key, { mode: 'auto' }), /已在采集源中停用/);
  await assert.rejects(radar.refresh(disabledReddit.source_key), /已在采集源中停用/);

  // 即使雷达表里保留了旧的 auto 计划，全局停用后也不得运行；重新启用后恢复该计划。
  store.db.prepare(`INSERT INTO radar_schedule(source,label,type,mode,role,minutes,due,adaptive,created_at,error)
    VALUES(?,?,?,?,?,?,?,?,?,'')`).run(disabledReddit.source_key, disabledReddit.label, 'reddit', 'auto', 'heat', 30, 0, 0, Date.now());
  const calls = [];
  radar.collect = async source => { calls.push(source.source_key); return []; };
  await radar.tick();
  assert.deepEqual(calls, [], '停用来源的旧自动计划不得被调度');
  store.repositories.collectionSources.setEnabled(disabledReddit.id, true);
  await radar.tick();
  assert.deepEqual(calls, [disabledReddit.source_key], '重新启用后继续使用已保存的雷达计划');
});

test('内置 X 与公众号采集器可通过雷达单源刷新生效且不调用模型', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-built-in-sources-'));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = new URL(String(url));
    calls.push({ target, init });
    if (target.hostname === 'wechat.example.test') {
      assert.equal(init.method, 'POST');
      const body = JSON.parse(String(init.body));
      assert.equal(body.ghid, 'demo');
      assert.equal(body.key, 'wechat-test-key');
      return jsonResponse({
        code: 0, nickname: '测试公众号', ghid: 'demo',
        data: [{ sn: 'wx-1', title: '公众号内置采集测试', url: 'https://mp.weixin.qq.com/s/demo', digest: '来自内置公众号采集器的摘要', post_time: Math.floor(Date.now() / 1000) }],
      });
    }
    if (target.hostname === 'api.twitterapi.io' && target.pathname === '/twitter/tweet/advanced_search') {
      assert.equal(init.headers['x-api-key'], 'x-test-key');
      assert.equal(target.searchParams.get('query'), 'AI radar');
      assert.equal(target.searchParams.get('queryType'), 'Latest');
      return jsonResponse({
        tweets: [{ id: '1234567890123456789', text: 'X 内置搜索测试', url: 'https://x.com/demo/status/1234567890123456789', createdAt: new Date().toISOString(), author: { userName: 'demo', name: 'Demo' } }],
        has_next_page: false,
      });
    }
    throw new Error(`未预期的抓取请求：${target.href}`);
  };
  t.after(() => { globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const store = new Store(':memory:');
  t.after(() => store.close());
  const xSource = addSource(store, {
    pluginId: 'x-search-collector', pluginVersion: '2.0.0', sourceType: 'x', sourceKey: 'x:fixed:AI radar:Latest', label: 'X · AI radar',
    config: { mode: 'fixed', query: 'AI radar', searchType: 'Latest', limit: 10, maxAgeHours: 168 },
  });
  const wechatSource = addSource(store, {
    pluginId: 'wechat-account-collector', sourceType: 'wechat', sourceKey: 'wechat:ghid:demo', label: '微信公众号 · 测试号',
    config: { identifier: 'demo', identifierType: 'ghid', limit: 10, maxAgeHours: 168 },
  });
  const settings = {
    resolve: ({ extensionId }) => {
      if (extensionId === 'x-search-collector') return { configured: true, values: { baseUrl: 'https://api.twitterapi.io', apiKey: 'x-test-key', timeoutMs: 5000 } };
      if (extensionId === 'wechat-account-collector') return { configured: true, values: { endpoint: 'https://wechat.example.test/history', apiKey: 'wechat-test-key', verifycode: '', timeoutMs: 5000 } };
      return { configured: false, values: {} };
    },
  };
  const radar = new Radar(store, null);
  radar.collect = radarCollector(root, { workspaceRoot: root, rsshub: {}, radar: {} }, settings);

  assert.deepEqual(await radar.refresh(xSource.source_key), { added: 1, duplicates: 0 });
  assert.deepEqual(await radar.refresh(wechatSource.source_key), { added: 1, duplicates: 0 });
  const items = radar.list('all').items;
  assert.equal(items.length, 2);
  assert.deepEqual(new Set(items.map(item => item.title)), new Set(['X 内置搜索测试', '公众号内置采集测试']));
  const xRow = items.find(item => item.title === 'X 内置搜索测试');
  assert.equal(xRow.origins[0].label, 'X · AI radar');
  assert.equal(xRow.origins[0].role, 'heat');
  const wechatRow = items.find(item => item.title === '公众号内置采集测试');
  assert.equal(wechatRow.origins[0].label, '微信公众号 · 测试号');
  assert.equal(wechatRow.origins[0].role, 'opinion');
  for (const source of [xSource, wechatSource]) {
    const listed = radar.status().find(item => item.key === source.source_key);
    assert.equal(listed.enabled, true);
    assert.equal(listed.runs7d, 1);
    assert.equal(listed.added7d, 1);
    assert.equal(listed.error, '');
  }
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_ai_calls').get().n, 0, '内置采集器刷新不得隐式调用雷达模型');
});

test('GitHub AI 兴趣来源在雷达刷新时复用查询缓存或内置查询，不临时调用模型', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-github-ai-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'repo-discovery-queries.json'), JSON.stringify({
    schemaVersion: 7, generatedAt: new Date().toISOString(),
    queries: [{ label: '测试兴趣组', lane: 'ai-utility', query: 'agent memory', projectTypes: ['tool'], directUseCase: '整理开发记录', materialStrategy: 'direct_practical' }],
  }));
  const originalFetch = globalThis.fetch;
  const previousBase = process.env.WORKBENCH_GITHUB_API_BASE_URL;
  process.env.WORKBENCH_GITHUB_API_BASE_URL = 'https://github.example.test';
  const calls = [];
  globalThis.fetch = async url => {
    const target = new URL(String(url));
    calls.push(target);
    return jsonResponse({ items: [] });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousBase === undefined) delete process.env.WORKBENCH_GITHUB_API_BASE_URL;
    else process.env.WORKBENCH_GITHUB_API_BASE_URL = previousBase;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const store = new Store(':memory:');
  t.after(() => store.close());
  const source = addSource(store, {
    pluginId: 'github-discovery-collector', pluginVersion: '1.0.1', sourceType: 'github-ai', sourceKey: 'github:ai-interest', label: 'GitHub AI 兴趣发现',
    config: { createdWithinDays: 7, minStars: 100, limit: 5 },
  });
  const settings = {
    resolve: ({ extensionId }) => extensionId === 'github-discovery-collector'
      ? { configured: true, values: { enabled: true, token: '', searchMinIntervalMs: 0, refreshDays: 7, maxQueries: 6, perQueryLimit: 2 } }
      : { configured: false, values: {} },
  };
  const radar = new Radar(store, null);
  radar.collect = radarCollector(root, { workspaceRoot: root, githubDiscovery: { searchMinIntervalMs: 0 } }, settings);
  assert.deepEqual(await radar.refresh(source.source_key), { added: 0, duplicates: 0 });
  assert.ok(calls.length >= 1, '应使用预热的查询组发起 GitHub 搜索');
  assert.ok(calls.every(call => call.hostname === 'github.example.test' && call.pathname === '/search/repositories'));
  assert.ok(calls.some(call => String(call.searchParams.get('q')).includes('agent memory')), '应使用缓存或内置的兴趣查询组');
  assert.equal(radar.status().find(item => item.key === source.source_key).runs7d, 1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_ai_calls').get().n, 0, 'GitHub 查询规划不得在雷达刷新中调用模型');
});
