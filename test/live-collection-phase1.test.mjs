import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { LiveCollection } from '../server/features/collection/application/live.mjs';
import { collectFeedDetailed, fetchDirectFeed } from '../plugins/feed/collector.mjs';
import { fetchWithBoundedRetry } from '../plugins/shared/source-http.mjs';

const item = { title: '新版本正式发布', url: 'https://example.org/news' };

function setup(t, urls = ['https://a.example/feed']) {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const definitions = urls.map((value) => (typeof value === 'string' ? { config: { url: value } } : value));
  const sources = definitions.map((definition, index) => store.repositories.collectionSources.upsert({
    sourceKey: definition.sourceKey || `direct:test-${index}`,
    sourceType: definition.sourceType || 'direct',
    pluginId: definition.pluginId || 'feed-collector',
    label: definition.label || `测试 ${index}`,
    config: definition.config,
  }));
  const live = new LiveCollection(
    store,
    { workspaceRoot: process.cwd() },
    { config: { defaultProvider: 'test', providers: { test: {} } } },
  );
  const api = (method, path, body, query = '') =>
    live.route(method, '/api/collection/' + path, new URLSearchParams(query), body);
  for (const source of sources) api('PATCH', 'schedules/' + source.id, { enabled: true });
  const list = (query = '') => api('GET', 'inbox', undefined, query).items;
  const tick = async (rows) => {
    live.fetchSource = async () => ({ items: rows, provenance: {} });
    live.run('UPDATE collection_schedules SET next_due=0');
    await live.poll();
  };
  const tagReply = (id, overrides = {}) => ({
    content: JSON.stringify({
      items: [{
        id, category: '科技', marketScope: '国内', eventParts: { who: '某公司', what: '发布新版' },
        preScores: { score: 10 }, keywords: ['AI'], ...overrides,
      }],
    }),
  });
  return { store, live, api, list, tick, sources, tagReply };
}

test('迁移 53 使用 item/rev/profile 作为标签任务键并补齐观测与暂停签名字段', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const pk = store.db.prepare('PRAGMA table_info(collection_tag_jobs)').all().filter((column) => Number(column.pk) > 0).map((column) => column.name);
  assert.deepEqual(pk.sort(), ['item', 'profile', 'rev']);
  const scheduleColumns = new Set(store.db.prepare('PRAGMA table_info(collection_schedules)').all().map((column) => column.name));
  for (const name of ['etag', 'last_modified', 'paused_reason', 'paused_signature', 'last_truncated', 'possibly_missed']) assert.equal(scheduleColumns.has(name), true, name);
  assert.equal(store.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 70);
});

test('RSSHub、Twitter/X、微信、GitHub、论文来源均可配置轮询并按各自来源类型入库', async (t) => {
  const cases = [
    { sourceType: 'rsshub', pluginId: 'rsshub-collector', sourceKey: 'rsshub:/test', config: { route: '/test?limit=30' }, interval: 600, group: 'rsshub' },
    { sourceType: 'twitter', pluginId: 'rsshub-collector', sourceKey: 'twitter:/twitter/user/test', config: { route: '/twitter/user/test?limit=30' }, interval: 1800, group: 'rsshub' },
    { sourceType: 'x', pluginId: 'x-search-collector', sourceKey: 'x:fixed:ai', config: { mode: 'fixed', query: 'AI', searchType: 'Latest', limit: 10, maxAgeHours: 168, woeid: '1' }, interval: 1800, group: 'x' },
    { sourceType: 'wechat', pluginId: 'wechat-account-collector', sourceKey: 'wechat:ghid:test', config: { identifier: 'test', identifierType: 'ghid', limit: 10, maxAgeHours: 168 }, interval: 1800, group: 'wechat' },
    { sourceType: 'github', pluginId: 'github-discovery-collector', sourceKey: 'github:search', config: { limit: 10 }, interval: 3600, group: 'github' },
    { sourceType: 'paper', pluginId: 'paper-radar-collector', sourceKey: 'paper:radar', config: { windowDays: 7, limit: 5 }, interval: 3600, group: 'paper' },
  ];
  for (const item of cases) {
    const { live, api, list, sources } = setup(t, [item]);
    const schedules = api('GET', 'schedules').items;
    assert.equal(schedules.length, 1, item.sourceType);
    assert.equal(schedules[0].sourceType, item.sourceType);
    assert.equal(schedules[0].recommendedIntervalSec, item.interval);
    api('PATCH', 'schedules/' + sources[0].id, { enabled: true });
    assert.equal(live.get('SELECT interval_sec FROM collection_schedules WHERE source_id=?', sources[0].id).interval_sec, item.interval);
    api('PATCH', 'schedules/global', { enabled: true });
    live.fetchSource = async () => ({
      items: [{ title: `${item.sourceType} 新条目`, url: `https://example.org/${item.sourceType}`, externalId: `${item.sourceType}-1` }],
      provenance: {},
    });
    live.run('UPDATE collection_schedules SET next_due=0');
    await live.poll();
    const rows = list();
    assert.equal(rows.length, 1, item.sourceType);
    assert.equal(rows[0].sourceType, item.sourceType);
    assert.equal(rows[0].sourceGroup, item.group);
    assert.equal(rows[0].state, 'baseline');
  }
});

test('首次采集就认证失败也会立即暂停，配置变化后重新尝试且首次成功仍建基线', async (t) => {
  const { store, live, api, list, sources } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  let calls = 0;
  live.fetchSource = async () => { calls += 1; throw Object.assign(new Error('auth'), { code: 'AUTH_REQUIRED' }); };
  live.run('UPDATE collection_schedules SET next_due=0');
  await live.poll();
  let schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[0].id);
  assert.equal(schedule.paused_reason, 'AUTH_REQUIRED');
  assert.equal(schedule.signature, null, '失败不能冒充成功签名');
  assert.ok(schedule.paused_signature, '失败必须保存用于暂停判断的配置签名');
  live.run('UPDATE collection_schedules SET next_due=0');
  live.fetchSource = async () => { calls += 1; return { items: [item], provenance: {} }; };
  await live.poll();
  assert.equal(calls, 1, '相同配置签名下首次认证失败后不再自动请求');

  store.repositories.collectionSources.update(sources[0].id, { config: { url: 'https://fixed.example/feed' } });
  live.run('UPDATE collection_schedules SET next_due=0 WHERE source_id=?', sources[0].id);
  await live.poll();
  assert.equal(calls, 2, '配置签名变化后应自动重试一次');
  schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[0].id);
  assert.equal(schedule.paused_reason, '');
  assert.equal(schedule.paused_signature, '');
  assert.equal(schedule.failures, 0);
  const rows = list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'baseline', '首次失败不建基线，修复后的首次成功才建基线');
  assert.equal(rows[0].seen, rows[0].revision, '基线默认已读');
});

test('标签按 profile 与输入摘要建键，配置变更标过期且处理中不复用', async (t) => {
  const { live, api, list, tick, tagReply } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  await tick([item]);
  assert.equal(list()[0].state, 'baseline');
  api('PATCH', 'tagging', { tagging: true, calls: 20, tokens: 1000000 });
  live.models.complete = async () => tagReply(1);
  assert.equal(api('POST', 'tagging/retry', { items: [{ id: 1, revision: 1 }] }).queued, 1);
  await live.tag();
  let row = list()[0];
  assert.equal(row.state, 'done');
  assert.equal(row.stale, false);
  assert.equal(row.tags.marketScope, '国内');
  assert.ok(row.tags.editorialCategorySignature);

  live.profile = () => ({ prompt: 'changed', categories: JSON.stringify([{ name: '新分类', description: '新' }]), key: 'changed-profile' });
  row = list()[0];
  assert.equal(row.state, 'stale');
  assert.equal(row.stale, true);
  assert.ok(row.tags, '过期标签仍可查看，但不参与复用');
  assert.equal(live.importBatch({ requestId: 'r1', date: '2026-12-18', items: [{ id: 1, revision: 1 }] }).reused, 0);

  assert.equal(api('POST', 'tagging/retry', { items: [{ id: 1, revision: 1 }] }).queued, 1);
  row = list()[0];
  assert.equal(row.state, 'pending');
  assert.equal(row.tags, null);
  assert.equal(live.importBatch({ requestId: 'r2', date: '2026-12-18', items: [{ id: 1, revision: 1 }] }).reused, 0);
  live.models.complete = async () => tagReply(1, { category: '新分类' });
  await live.tag();
  row = list()[0];
  assert.equal(row.state, 'done');
  assert.equal(row.stale, false);
  assert.equal(row.tags.category, '新分类');
  assert.equal(live.importBatch({ requestId: 'r3', date: '2026-12-18', items: [{ id: 1, revision: 1 }] }).reused, 1);
  // 同一 profile 下完成项重复补标会失去处理中复用资格，但会复用同一任务行。
  const again = api('POST', 'tagging/retry', { items: [{ id: 1, revision: 1 }] });
  assert.equal(again.queued, 1);
  assert.equal(again.reused, 0);
});

test('打标输出走共用校验，非法结果按缺失项重试并归一化地域', async (t) => {
  const { live, api, list, tick, tagReply } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  await tick([item]);
  api('PATCH', 'tagging', { tagging: true, calls: 20, tokens: 1000000 });
  api('POST', 'tagging/retry', { items: [{ id: 1, revision: 1 }] });
  live.models.complete = async () => tagReply(1, { marketScope: '火星', preScores: [] });
  await live.tag();
  let row = list()[0];
  assert.equal(row.state, 'pending');
  assert.equal(row.tags, null);
  assert.equal(row.error, 'INVALID_OUTPUT');
  live.run('UPDATE collection_tag_jobs SET due=0');
  live.models.complete = async () => tagReply(1, { marketScope: '全球' });
  await live.tag();
  row = list()[0];
  assert.equal(row.state, 'done');
  assert.equal(row.tags.marketScope, '国外');
  assert.equal(row.tags.eventKey, row.tags.eventParts.who + '|' + row.tags.eventParts.what);
  assert.ok(row.tags.editorialCategorySignature);
});

test('收件箱支持来源/时间/分类/地域/风险/关键词筛选并返回跨源历史关联', async (t) => {
  const { live, api, list, tick, sources, tagReply } = setup(t, ['https://a.example/feed', 'https://b.example/feed']);
  api('PATCH', 'schedules/global', { enabled: true });
  await tick([{ ...item, url: 'https://example.org/news?utm_source=mail' }]);
  const rows = list();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].related.length, 1);
  assert.notEqual(rows[0].related[0].sourceId, rows[0].source_id);
  assert.equal(rows[0].canonical_url, 'https://example.org/news');
  assert.equal(rows[0].is_baseline, 1);

  api('PATCH', 'tagging', { tagging: true, calls: 20, tokens: 1000000 });
  const target = rows[0];
  api('POST', 'tagging/retry', { items: [{ id: target.id, revision: target.revision }] });
  live.models.complete = async () => tagReply(target.id, { riskLevel: '高', keywords: ['AI', '模型'] });
  await live.tag();
  const tagged = list('category=科技&marketScope=国内&risk=高&keyword=AI&state=done');
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].id, target.id);
  assert.equal(list('risk=低').length, 0);
  assert.equal(list('state=done').length, 1);
  assert.equal(list('state=baseline').length, 1);
  assert.equal(list('source=' + sources[0].id).length, 1);
  assert.equal(list('source=' + sources[0].id)[0].source_id, sources[0].id);
  assert.equal(list('keyword=不存在').length, 0);
  assert.equal(list('q=' + encodeURIComponent('新版本')).length, 2);
  assert.equal(list('from=' + (Date.now() + 3600000)).length, 0);
  assert.equal(api('GET', 'inbox/' + target.id).items.length, 1);

  const first = live.importBatch({ requestId: 'related-1', date: '2026-12-18', items: [{ id: target.id, revision: target.revision }] });
  assert.equal(first.count, 1);
  const after = list();
  const imported = after.find((row) => row.id === target.id);
  const other = after.find((row) => row.id !== target.id);
  assert.equal(imported.uses, 1);
  assert.equal(other.uses, 0);
  const snapshot = live.get('SELECT snapshot FROM collection_import_items WHERE request=?', 'related-1');
  assert.ok(snapshot.snapshot.includes('新版本'));
  // 同一 URL 跨源全选时合并成一个热点，但每个来源版本都保留独立快照。
  const both = live.importBatch({ requestId: 'related-2', date: '2026-12-18', items: after.map((row) => ({ id: row.id, revision: row.revision })) });
  assert.equal(both.count, 1);
  assert.equal(live.get('SELECT count(*) n FROM collection_import_items WHERE request=?', 'related-2').n, 2);
});

test('同域名不并发、默认并发 2，停用来源保留周期配置，认证失败暂停并可在修复后恢复', async (t) => {
  const { store, live, api, sources } = setup(t, ['https://same.example/a', 'https://same.example/b', 'https://other.example/c']);
  api('PATCH', 'schedules/global', { enabled: true });
  live.run('UPDATE collection_schedules SET next_due=0');
  let active = 0, peak = 0;
  const calls = [];
  live.fetchSource = async (source) => {
    active += 1; peak = Math.max(peak, active); calls.push(source.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active -= 1;
    return { items: [], provenance: {} };
  };
  await live.poll();
  assert.equal(calls.length, 2);
  assert.equal(peak, 2);
  assert.equal(new Set(calls.map((id) => new URL(sources.find((source) => source.id === id).config.url).hostname)).size, 2);
  assert.equal(live.get('SELECT count(*) n FROM collection_schedules WHERE next_due<=?', Date.now()).n, 1);
  await live.poll();
  assert.equal(calls.length, 3);

  store.repositories.collectionSources.setEnabled(sources[0].id, false);
  live.run('UPDATE collection_schedules SET next_due=0 WHERE source_id=?', sources[0].id);
  await live.poll();
  const kept = live.get('SELECT interval_sec FROM collection_schedules WHERE source_id=?', sources[0].id);
  assert.equal(kept.interval_sec, 300);

  live.fetchSource = async () => { throw Object.assign(new Error('auth'), { code: 'AUTH_REQUIRED' }); };
  live.run('UPDATE collection_schedules SET next_due=0 WHERE source_id=?', sources[2].id);
  await live.poll();
  let schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[2].id);
  assert.equal(schedule.paused_reason, 'AUTH_REQUIRED');
  assert.equal(schedule.error, 'AUTH_REQUIRED');
  live.run('UPDATE collection_schedules SET next_due=0 WHERE source_id=?', sources[2].id);
  let retryCalls = 0;
  live.fetchSource = async () => { retryCalls += 1; return { items: [], provenance: {} }; };
  await live.poll();
  assert.equal(retryCalls, 0, '相同配置签名下暂停来源不再自动领取');
  store.repositories.collectionSources.update(sources[2].id, { config: { url: 'https://fixed.example/feed' } });
  live.run('UPDATE collection_schedules SET next_due=0 WHERE source_id=?', sources[2].id);
  await live.poll();
  assert.equal(retryCalls, 1);
  schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[2].id);
  assert.equal(schedule.paused_reason, '');
  assert.equal(schedule.failures, 0);
});

test('退避遵守 Retry-After，截断标记可能漏采，304 不新增修订，指标可读', async (t) => {
  const { live, api, list, sources } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  live.fetchSource = async () => ({ items: [item], provenance: { truncated: true, filtered: 4, validators: { etag: '"v1"', lastModified: 'Mon, 01 Dec 2026 00:00:00 GMT' } } });
  live.run('UPDATE collection_schedules SET next_due=0');
  await live.poll();
  let schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[0].id);
  assert.equal(schedule.etag, '"v1"');
  assert.equal(schedule.last_truncated, 1);
  assert.equal(schedule.possibly_missed, 1);
  assert.equal(list()[0].revision, 1);

  let sentValidators = null;
  live.fetchSource = async (source, signal, options = {}) => {
    sentValidators = options.validators;
    return { items: [], provenance: { notModified: true, validators: { etag: '"v1"', lastModified: 'Mon, 01 Dec 2026 00:00:00 GMT' } } };
  };
  live.run('UPDATE collection_schedules SET next_due=0');
  await live.poll();
  assert.equal(sentValidators.etag, '"v1"');
  assert.equal(sentValidators.lastModified, 'Mon, 01 Dec 2026 00:00:00 GMT');
  schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[0].id);
  assert.equal(schedule.last_count, 0);
  assert.equal(schedule.last_changed, 0);
  assert.equal(list()[0].revision, 1);
  const run = live.get('SELECT * FROM collection_poll_runs ORDER BY id DESC LIMIT 1');
  assert.equal(run.status, 'ok');
  assert.equal(run.not_modified, 1);

  live.fetchSource = async () => { throw Object.assign(new Error('slow down'), { code: 'RATE_LIMITED', retryAfterMs: 7200000 }); };
  live.run('UPDATE collection_schedules SET next_due=0');
  const before = Date.now();
  await live.poll();
  schedule = live.get('SELECT * FROM collection_schedules WHERE source_id=?', sources[0].id);
  assert.equal(schedule.error, 'RATE_LIMITED');
  assert.equal(schedule.failures, 1);
  assert.ok(schedule.next_due - before >= 7200000 - 1000, 'Retry-After 应晚于普通退避');

  const metrics = api('GET', 'metrics', undefined, 'hours=24');
  assert.equal(metrics.polls.runs, 3);
  assert.equal(metrics.polls.success, 2);
  assert.equal(metrics.polls.failed, 1);
  assert.equal(metrics.polls.notModified, 1);
  assert.equal(metrics.polls.truncated, 1);
  assert.ok(metrics.polls.delayP95Ms != null);
  assert.ok(metrics.dbBytes > 0);
  assert.equal(metrics.tagging.unknownUsage, 0);
});

test('Feed 条件请求携带验证器，304 视为成功无变化，429 保留 Retry-After', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    return new Response(null, { status: 304, headers: { etag: '"v2"', 'last-modified': 'Tue, 02 Dec 2026 00:00:00 GMT' } });
  };
  try {
    const result = await fetchDirectFeed('http://93.184.216.34/feed', 5000, { validators: { etag: '"v1"', lastModified: 'Mon, 01 Dec 2026 00:00:00 GMT' } });
    assert.equal(result.notModified, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers['if-none-match'], '"v1"');
    assert.equal(calls[0].headers['if-modified-since'], 'Mon, 01 Dec 2026 00:00:00 GMT');
    assert.equal(result.validators.etag, '"v2"');
  } finally {
    globalThis.fetch = original;
  }
  await assert.rejects(
    fetchWithBoundedRetry('https://example.com/feed', {}, { timeoutMs: 1000, fetchImpl: async () => new Response('', { status: 429, headers: { 'retry-after': '60' } }) }),
    (error) => error.code === 'RATE_LIMITED' && error.retryAfterMs === 60000,
  );
});

test('收件箱模式保留窗口内的迟到文章，批量模式仍按时间窗过滤', async () => {
  const original = globalThis.fetch;
  const xml = '<rss><channel><item><title>迟到但重要的旧文</title><link>https://example.org/late</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item></channel></rss>';
  globalThis.fetch = async () => new Response(xml, { status: 200, headers: { etag: '"late"' } });
  try {
    const live = await collectFeedDetailed({ url: 'http://93.184.216.34/feed', label: '测试源' }, {}, () => {}, () => {}, { liveInbox: true });
    assert.equal(live.items.length, 1);
    assert.equal(live.items[0].title, '迟到但重要的旧文');
    assert.equal(live.provenance.truncated, false);
    const batch = await collectFeedDetailed({ url: 'http://93.184.216.34/feed', label: '测试源' }, {}, () => {}, () => {});
    assert.equal(batch.items.length, 0);
    assert.ok(batch.provenance.filtered >= 1);
  } finally {
    globalThis.fetch = original;
  }
});
