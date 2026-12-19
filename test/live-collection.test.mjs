import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { LiveCollection } from '../server/features/collection/application/live.mjs';

function setup(t) {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const source = store.repositories.collectionSources.upsert({
    sourceKey: 'direct:test',
    sourceType: 'direct',
    pluginId: 'feed-collector',
    label: '测试',
    config: { url: 'https://example.org/feed' },
  });
  const live = new LiveCollection(
    store,
    { workspaceRoot: process.cwd() },
    { config: { defaultProvider: 'test', providers: { test: {} } } },
  );
  const api = (method, path, b) => live.route(method, '/api/collection/' + path, new URLSearchParams(), b);
  api('PATCH', 'schedules/' + source.id, { enabled: true });
  const tick = async (rows) => {
    live.fetchSource = async () => rows;
    live.run('UPDATE collection_schedules SET next_due=0');
    await live.poll();
  };
  return { store, live, api, tick };
}
const a = { title: '新版本正式发布', url: 'https://example.org/news' };
test('关闭、基线、异步打标、快照导入、版本隔离', async (t) => {
  const { store, live, api, tick } = setup(t);
  const list = () => api('GET', 'inbox').items;
  await tick([a]);
  assert.equal(list().length, 0);
  api('PATCH', 'schedules/global', { enabled: true });
  await tick([a]);
  assert.equal(list()[0].state, 'baseline');
  await tick([{ ...a, summary: '内容更新' }]);
  const [{ id, revision, state }] = list();
  assert.equal(revision, 2);
  assert.equal(state, 'pending');
  api('PATCH', 'tagging', { tagging: true, calls: 1, tokens: 100000 });
  live.models.complete = async () => ({
    content: JSON.stringify({
      items: [{ id, category: '科技', marketScope: '国内', eventKey: 'test', preScores: { score: 5 } }],
    }),
  });
  await live.tag();
  assert.equal(list()[0].state, 'done');
  const input = { date: '2026-12-18', items: [{ id, revision }], requestId: 'a' };
  const result = live.importBatch(input);
  assert.equal(result.reused, 1);
  const batch = store.getBatch(result.batchId);
  assert.equal(batch.stage, 'synthesis');
  assert.ok(JSON.parse(batch.hotspots[0].raw_json).aiTags.editorialCategorySignature);
  assert.notEqual(live.importBatch({ ...input, requestId: 'b' }).batchId, result.batchId);
  await tick([a]);
  await tick([a]);
  await live.tag();
  assert.equal(list()[0].revision, 3);
  assert.equal(list()[0].state, 'pending');
  assert.deepEqual(live.importBatch(input), result);
  assert.throws(() => live.importBatch({ ...input, requestId: 'c' }), /版本/);
});
test('并发领取、失败恢复及同标题冲突回滚', async (t) => {
  const { live, api, tick } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  let n = 0;
  live.fetchSource = async () => {
    n++;
    throw Error('offline');
  };
  await Promise.all([live.poll(), live.poll()]);
  assert.equal(n, 1);
  assert.equal(live.get('SELECT failures FROM collection_schedules').failures, 1);
  await tick([a, { ...a, url: a.url + '2' }]);
  const items = api('GET', 'inbox').items;
  assert.throws(() => live.importBatch({ date: '2026-12-18', requestId: 'z', items }), /同标题/);
  assert.equal(live.get('SELECT count(*) n FROM collection_imports').n, 0);
});
test('打标部分返回只补缺失条目，旧请求迟到不覆盖最新内容', async (t) => {
  const { live, api, tick } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  await tick([]);
  await tick([a, { ...a, title: '第二则消息', url: a.url + '2' }]);
  api('PATCH', 'tagging', { tagging: true, calls: 5, tokens: 500000 });
  const reply = (id) => ({
    content: JSON.stringify({
      items: [{ id, category: '科技', marketScope: '国内', eventKey: 'abc', preScores: { score: 3 } }],
    }),
  });
  live.models.complete = async () => reply(1);
  await live.tag();
  const list = () => api('GET', 'inbox').items;
  assert.deepEqual(
    list().map((x) => x.state),
    ['pending', 'done'],
  );
  live.run('UPDATE collection_tag_jobs SET due=0');
  live.models.complete = async () => {
    await tick([{ ...a, title: '修订后的消息', url: a.url + '2' }]);
    return reply(2);
  };
  await live.tag();
  assert.equal(list()[0].state, 'pending');
  assert.equal(list()[0].tags, null);
  assert.equal(list()[0].revision, 2);
});
test('超预算不派发，失败重试和归档操作检查版本', async (t) => {
  const { live, api, tick } = setup(t);
  api('PATCH', 'schedules/global', { enabled: true });
  await tick([a]);
  const items = api('GET', 'inbox').items;
  api('POST', 'tagging/retry', { items });
  api('PATCH', 'tagging', { tagging: true, calls: 1, tokens: 1 });
  let calls = 0;
  live.models.complete = async () => {
    calls++;
  };
  await live.tag();
  assert.equal(calls, 0);
  api('PATCH', 'inbox/1', { archived: true, revision: 1 });
  await tick([{ ...a, summary: '更新' }]);
  assert.throws(() => api('PATCH', 'inbox/1', { archived: false, revision: 1 }), /刷新/);
});
