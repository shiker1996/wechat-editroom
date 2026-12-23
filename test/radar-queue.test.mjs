import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { isContentModerationError, RadarInferenceQueue } from '../server/features/collection/application/radar-queue.mjs';
import { handleSystemRoutes } from '../server/platform/http/routes/system-routes.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitUntil(check, { timeout = 4000, interval = 10, message = '等待队列状态超时' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { lastError = error; }
    await delay(interval);
  }
  throw lastError || new Error(message);
}

test('采集生产任务由单一消费者按 analyze→evaluate 顺序处理，运行中到达的新素材会保留后续归组', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  const queue = new RadarInferenceQueue(store.db, { now: () => 1000, handlers: {
    analyze: async () => { calls.push('analyze-start'); await gate; calls.push('analyze-end'); return { count: 1, cached: false }; },
    evaluate: async () => { calls.push('evaluate'); return { pending: 0, evaluated: 1, cached: 0 }; },
  } });
  t.after(() => queue.stop());
  const first = queue.enqueue('analyze', { reason: 'collection' });
  assert.equal(first.deduplicated, false);
  assert.equal(first.job.reason, 'collection');
  assert.equal(queue.enqueue('analyze', { reason: 'collection' }).deduplicated, true, '等待中的同类任务应合并');
  queue.start();
  await waitUntil(() => calls.includes('analyze-start'));
  const followUp = queue.enqueue('analyze', { reason: 'collection' });
  assert.equal(followUp.deduplicated, false, '正在执行的任务不能吞掉新素材的后续归组');
  assert.notEqual(followUp.job.id, first.job.id);
  assert.equal(queue.status().counts.running, 1);
  assert.equal(queue.status().counts.queued, 1);
  release();
  await waitUntil(() => !queue.status().active && calls.filter(item => item === 'evaluate').length === 1);
  assert.deepEqual(calls, ['analyze-start', 'analyze-end', 'analyze-start', 'analyze-end', 'evaluate']);
  const rows = store.db.prepare('SELECT kind,status,error FROM radar_inference_jobs ORDER BY id').all().map(row => ({ ...row }));
  assert.deepEqual(rows, [
    { kind: 'analyze', status: 'completed', error: '' },
    { kind: 'analyze', status: 'completed', error: '' },
    { kind: 'evaluate', status: 'completed', error: '' },
  ]);
  assert.equal(queue.status().last.kind, 'evaluate');
  assert.equal(queue.status().last.result.evaluated, 1);
});

test('评估一次只消费一批，仍有待评候选时自动续排队直到清空', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const results = [{ total: 5, cached: 2, evaluated: 2, pending: 3 }, { total: 5, cached: 4, evaluated: 1, pending: 1 }];
  const queue = new RadarInferenceQueue(store.db, { now: () => 1000, handlers: {
    analyze: async () => ({ count: 1 }),
    evaluate: async () => results.shift(),
  } });
  t.after(() => queue.stop());
  queue.start();
  queue.enqueue('evaluate', { reason: 'manual' });
  await waitUntil(() => !queue.status().active && queue.status().counts.completed === 2);
  assert.equal(results.length, 0);
  assert.equal(queue.status().last.kind, 'evaluate');
  assert.equal(queue.status().last.result.pending, 1);
  const reasons = store.db.prepare("SELECT reason FROM radar_inference_jobs WHERE kind='evaluate' ORDER BY id").all().map(row => row.reason);
  assert.deepEqual(reasons, ['manual', 'pending']);
});

test('模型失败按重试时间重新排队，恢复后继续成功；超过尝试次数明确失败', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  let now = 10_000;
  let attempts = 0;
  const queue = new RadarInferenceQueue(store.db, { now: () => now, maxAttempts: 3, handlers: {
    analyze: async () => { attempts += 1; if (attempts === 1) throw new Error('模型暂时不可用'); return { count: 1 }; },
    evaluate: async () => ({ pending: 0, evaluated: 1 }),
  } });
  t.after(() => queue.stop());
  queue.start();
  queue.enqueue('analyze', { reason: 'collection' });
  await waitUntil(() => attempts === 1 && !queue.consuming);
  let row = store.db.prepare("SELECT * FROM radar_inference_jobs WHERE kind='analyze' ORDER BY id DESC LIMIT 1").get();
  assert.equal(row.status, 'queued');
  assert.equal(row.attempts, 1);
  assert.equal(row.available_at, now + 2000, '第一次失败后延迟 2 秒重试');
  assert.match(row.error, /模型暂时不可用/);
  now += 2000;
  await queue.consume();
  row = store.db.prepare('SELECT * FROM radar_inference_jobs WHERE id=?').get(row.id);
  assert.equal(attempts, 2);
  assert.equal(row.status, 'completed');
  assert.equal(row.error, '');
  assert.equal(queue.status().counts.failed, 0);

  const failing = new RadarInferenceQueue(store.db, { now: () => now, maxAttempts: 1, handlers: {
    analyze: async () => { throw new Error('永久失败'); },
    evaluate: async () => ({ pending: 0, evaluated: 0 }),
  } });
  failing.start();
  t.after(() => failing.stop());
  failing.enqueue('analyze', { reason: 'manual' });
  await waitUntil(() => failing.status().last?.status === 'failed');
  assert.match(failing.status().last.error, /永久失败/);
  assert.equal(failing.status().last.attempts, 1);
});

test('模型内容审核拒绝输出时直接跳过，不重试也不续排价值评估', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  let analyzeCalls = 0;
  let evaluateCalls = 0;
  const queue = new RadarInferenceQueue(store.db, { now: () => 1000, maxAttempts: 3, handlers: {
    analyze: async () => {
      analyzeCalls += 1;
      throw new Error('qwen <400> InternalError.Algo.DataInspectionFailed: Output data may contain inappropriate content.');
    },
    evaluate: async () => { evaluateCalls += 1; return { pending: 0, evaluated: 0 }; },
  } });
  t.after(() => queue.stop());
  queue.start();
  queue.enqueue('analyze', { reason: 'collection' });
  await waitUntil(() => !queue.status().active && queue.status().last?.result?.skipped === true);

  const status = queue.status();
  const row = store.db.prepare("SELECT * FROM radar_inference_jobs WHERE kind='analyze'").get();
  assert.equal(analyzeCalls, 1, '内容审核错误不按退避重试');
  assert.equal(evaluateCalls, 0, '被跳过的归组任务不续排价值评估');
  assert.equal(status.queued.length, 0);
  assert.equal(status.counts.failed, 0);
  assert.equal(status.counts.completed, 1);
  assert.equal(status.last.status, 'completed');
  assert.equal(status.last.error, '');
  assert.equal(status.last.result.skipped, true);
  assert.equal(status.last.result.reason, 'content-moderation');
  assert.equal(status.last.result.message, '模型服务内容审核未通过，疑似含不适宜公开的内容');
  assert.equal(row.attempts, 1);
  assert.equal(row.id, status.last.id);
});

test('内容审核错误识别覆盖 qwen 与 content_filter 文案', () => {
  assert.equal(isContentModerationError(new Error('qwen <400> InternalError.Algo.DataInspectionFailed: Output data may contain inappropriate content.')), true);
  assert.equal(isContentModerationError(new Error('qwen3.8-flash 输出触发内容过滤，未返回内容')), true);
  assert.equal(isContentModerationError(new Error('模型请求超时')), false);
});

test('服务中断时 running 任务重新排队，重启后的消费者接着完成', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const before = new RadarInferenceQueue(store.db, { now: () => 1000 });
  before.enqueue('analyze', { reason: 'collection' });
  const claimed = before.claim();
  assert.equal(claimed.status, 'running');
  assert.equal(store.db.prepare('SELECT status FROM radar_inference_jobs WHERE id=?').get(claimed.id).status, 'running');
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE version=52").get().n, 1);
  let handled = 0;
  const after = new RadarInferenceQueue(store.db, { now: () => 2000, handlers: {
    analyze: async () => { handled += 1; return { count: 1, resumed: true }; },
    evaluate: async () => ({ pending: 0, evaluated: 0 }),
  } });
  t.after(() => after.stop());
  after.start();
  await waitUntil(() => handled === 1 && !after.status().active);
  const row = store.db.prepare('SELECT status,attempts,error,result_json FROM radar_inference_jobs WHERE id=?').get(claimed.id);
  assert.equal(row.status, 'completed');
  assert.equal(row.attempts, 1, '中断的一次尝试不重复计数');
  assert.match(row.error, /^$/);
  assert.equal(JSON.parse(row.result_json).resumed, true);
  assert.equal(handled, 1);
});

test('新素材入库只入队生产任务，后台 Radar 消费者自动完成归组与创作价值评估', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const account = { name: '队列测试号', description: '测试', readerProfile: '开发者', contentPillars: ['AI 产品'], editorialCategories: [{ name: 'AI产品', description: '产品' }] };
  const calls = [];
  const models = { complete: async ({ purpose, messages }) => {
    calls.push(purpose);
    const payload = JSON.parse(messages[1].content);
    if (purpose === 'radar-facts') return Object.fromEntries(payload.map(row => [row.id, [['星河科技', '发布', '桌面助手', '产品发布', '产品发布', row.title]]]));
    if (purpose === 'radar-relations') return { pairs: payload.map(([index, a, b]) => [index, a.subject === b.subject && a.object === b.object ? 'same' : 'no', 0.96, '同一产品发布', '主体、动作和对象相同']) };
    if (purpose === 'radar-value') return { scores: payload.events.map(event => ({ eventId: event.eventId, audienceFit: 90, usefulness: 85, informationGain: 80, differentiation: 75, evidenceAccess: 70, historyNovelty: 80, formatFit: 85, category: 'AI产品', format: '文章', reason: '贴合读者' })) };
    throw new Error(`意外阶段 ${purpose}`);
  } };
  const radar = new Radar(store, null, () => false, { clock: () => Date.now(), accountContext: () => account, models, budget: { minute: 0, hour: 0, day: 0 } });
  const timer = radar.start();
  t.after(() => { radar.stop(); clearInterval(timer); });
  radar.save('x:external:queue', 'X', [
    { title: '星河科技发布桌面助手', url: 'https://example.org/queue/a', summary: '星河科技发布桌面助手并开放下载。' },
    { title: '星河科技发布桌面助手，今日开放下载', url: 'https://example.org/queue/b', summary: '星河科技发布桌面助手并公布定价。' },
  ], { role: 'fact' });
  assert.equal(radar.queueStatus().active, true);
  assert.equal(calls.length, 0, '生产时只入队，不直接调用模型');
  await waitUntil(() => {
    const status = radar.queueStatus();
    return !status.active && status.counts.completed >= 2 && status.last?.kind === 'evaluate';
  }, { timeout: 5000 });
  assert.deepEqual(calls, ['radar-facts', 'radar-relations', 'radar-value']);
  assert.equal(radar.list('recommend').total, 1);
  assert.equal(radar.list('recommend').items[0].value.score, 82);
  assert.equal(radar.list('events').items[0].items.length, 2);
  assert.equal(radar.usage.usage(Date.now()).day, 3);
});

test('素材角色、来源角色、反馈与账号配置变化都会自动把重评任务入队', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-auto-requeue-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const store = new Store(':memory:');
  t.after(() => store.close());
  const account = { name: '旧账号', description: '旧定位', readerProfile: '开发者', contentPillars: ['AI'], editorialCategories: [{ name: 'AI产品', description: '产品' }] };
  const radar = new Radar(store, null, () => false, { root, clock: () => Date.now(), accountContext: () => account });
  const feed = store.upsertCollectionSource({ pluginId: 'feed-collector', pluginVersion: '1.0.1', sourceType: 'direct', sourceKey: 'direct:https://example.org/requeue', label: 'RSS', config: { url: 'https://example.org/requeue' }, enabled: true });
  radar.save(feed.source_key, feed.label, [{ title: '自动重评测试素材', url: 'https://example.org/requeue/a', summary: '自动重评测试素材的原文摘要。' }], { role: 'fact' });
  const clearQueue = () => {
    const rows = store.db.prepare('SELECT kind,reason,status FROM radar_inference_jobs ORDER BY id').all().map(row => ({ ...row }));
    store.db.exec('DELETE FROM radar_inference_jobs');
    return rows;
  };
  assert.deepEqual(clearQueue(), [{ kind: 'analyze', reason: 'collection', status: 'queued' }], '入库先生产归组');

  const item = radar.list('all').items[0];
  radar.setItemRole(item.id, 'opinion');
  assert.deepEqual(clearQueue(), [{ kind: 'evaluate', reason: 'item-role', status: 'queued' }], '修改素材角色自动重评');
  radar.configure(feed.source_key, { role: 'heat' });
  assert.deepEqual(clearQueue(), [{ kind: 'evaluate', reason: 'source-role', status: 'queued' }], '修改来源角色自动重评');
  radar.configure(feed.source_key, { mode: 'auto' });
  assert.deepEqual(clearQueue(), [], '只改采集频率不需要重评');
  const event = radar.list('events').items[0];
  radar.feedback(event.id, 'useful', '更重视实际验证');
  assert.deepEqual(clearQueue(), [{ kind: 'evaluate', reason: 'feedback', status: 'queued' }], '提交反馈自动重评');
  radar.feedback(event.id, 'clear');
  assert.deepEqual(clearQueue(), [{ kind: 'evaluate', reason: 'feedback', status: 'queued' }], '清除反馈也自动重评');

  let response;
  await handleSystemRoutes({
    radar, store, root, resourceRoot: root, config: { collection: {} }, models: { complete: async () => { throw new Error('not called'); } },
    request: { method: 'PUT', headers: {} }, response: {},
    pathname: '/api/system/account-context', searchParams: new URLSearchParams(),
    body: async () => ({ name: '新账号', description: '按读者新定位调整', readerProfile: 'AI 产品经理', contentPillars: ['AI 产品'], editorialCategories: [{ name: 'AI产品', description: '产品' }, { name: '行业变化', description: '公司与行业' }] }),
    json: (_response, status, payload) => { response = { status, payload }; },
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  assert.deepEqual(clearQueue(), [{ kind: 'evaluate', reason: 'account-context', status: 'queued' }], '账号配置保存自动重评');
});
