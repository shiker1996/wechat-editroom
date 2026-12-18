import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { AiJobManager } from '../server/platform/jobs/ai-job-manager.mjs';

const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));

function setup() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newsroom-ai-concurrency-'));
  const store = new Store(path.join(tempRoot, 'jobs.db'));
  const gateway = { config: { defaultProvider: 'test' }, resolve() {} };
  const manager = (maxConcurrent = 2) => new AiJobManager(store, gateway, {
    aiJobs: { maxConcurrent },
    rsshub: { maxAgeHours: 168 },
    workspaceRoot: tempRoot,
  }, {
    handlers: new Map(['tag','retag','event-cards','research','breaking-analysis','article','daily','tutorial','typeset','social-card','cover-image','auto'].map((type) => [type, async () => ({})])),
    batchLevelTypes: new Set(['tag','retag','event-cards','research','breaking-analysis','auto','daily']),
  });
  return { tempRoot, store, manager };
}

function teardown(ctx) {
  ctx.store?.close();
  fs.rmSync(ctx.tempRoot, { recursive: true, force: true });
}

function makeCandidates(store, count) {
  const batch = store.createBatch({ date: '2026-08-04', title: '并发测试批次', requestedTracks: ['social_cards'] });
  store.addHotspots(batch.id, 'manual', Array.from({ length: count }, (_, i) => ({ title: `热点 ${i + 1}` })));
  const hotspotIds = store.getBatch(batch.id).hotspots.map((item) => item.id);
  store.addCandidates(batch.id, hotspotIds, { tracks: ['social_cards'] });
  const candidates = store.listCandidates(batch.id, 'social_cards');
  return { batch, candidates };
}

test('不同候选的 social-card 任务互不阻塞，可同时运行', async () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 2);
    const mgr = ctx.manager(2);
    const jobA = mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'social-card' });
    const jobB = mgr.start({ batchId: batch.id, candidateId: candidates[1].id, type: 'social-card' });
    assert.notEqual(jobA.id, jobB.id, '不同候选应各自创建任务');
    assert.ok(jobA.status === 'running' || jobA.status === 'queued');
    assert.ok(jobB.status === 'running' || jobB.status === 'queued');
    assert.equal(mgr.running.size, 2, '两个互斥键应同时占用（候选级并行）');
    assert.equal(mgr.pending.length, 0);
    await settle(120);
  } finally { teardown(ctx); }
});

test('同批次两个不同批次级任务互斥排队而非报错', async () => {
  const ctx = setup();
  try {
    const { batch } = makeCandidates(ctx.store, 1);
    const mgr = ctx.manager(2);
    mgr.start({ batchId: batch.id, type: 'research' });
    const second = mgr.start({ batchId: batch.id, type: 'event-cards' });
    assert.equal(second.status, 'queued', '同批次另一个批次级任务应排队');
    assert.equal(mgr.pending.length, 1);
    await settle(120);
  } finally { teardown(ctx); }
});

test('同一候选重复启动同一类型任务返回同一任务（幂等去重）', async () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 1);
    const mgr = ctx.manager(2);
    const first = mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'social-card' });
    const again = mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'social-card' });
    assert.equal(again.id, first.id);
    await settle(120);
  } finally { teardown(ctx); }
});

test('超过并发上限的任务排队，前一任务结束后继续执行', async () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 3);
    const mgr = ctx.manager(1); // 全局只允许 1 个并发
    const jobs = candidates.map((candidate) => mgr.start({ batchId: batch.id, candidateId: candidate.id, type: 'social-card' }));
    assert.equal(jobs.filter((job) => job.status === 'running').length, 1, '并发上限=1 时只有一个运行');
    assert.equal(jobs.filter((job) => job.status === 'queued').length, 2, '其余排队');
    await settle(120);
    const settled = jobs.map((job) => mgr.get(job.id).status);
    assert.ok(settled.every((status) => status === 'failed' || status === 'completed'), `任务应全部结束：${settled.join(',')}`);
    assert.equal(mgr.activeCount, 0);
    assert.equal(mgr.pending.length, 0, '队列应全部清空');
  } finally { teardown(ctx); }
});

test('启动任务时把 candidateId/documentKind/focus 等执行参数传给 run（回归：并发重构丢参）', () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 1);
    const mgr = ctx.manager(2);
    let received = null;
    mgr.run = (job, options) => { received = options; return Promise.resolve(); };
    mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'article', focus: 'f', focuses: ['a'], documentKind: 'final' });
    assert.deepEqual(received, { force: false, candidateId: candidates[0].id, documentKind: 'final', focus: 'f', focuses: ['a'] }, 'run 必须收到候选与文档参数');
  } finally { teardown(ctx); }
});

test('排版任务保留图片交付模式并传给 typeset handler', () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 1);
    const mgr = ctx.manager(2);
    let received = null;
    mgr.run = (job, options) => { received = options; return Promise.resolve(); };
    mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'typeset', imageDeliveryMode: 'cdn' });
    assert.equal(received.imageDeliveryMode, 'cdn');
  } finally { teardown(ctx); }
});

test('run 边界异常会落为 failed，不产生未处理拒绝', async () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 1);
    const mgr = ctx.manager(1);
    mgr.run = async () => { throw new Error('模拟 Agent 边界异常'); };
    const job = mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'social-card' });
    await settle(120);
    assert.equal(job.status, 'failed');
    assert.equal(ctx.store.getAiRun(job.id).status, 'failed');
    assert.match(ctx.store.getAiRun(job.id).error, /模拟 Agent 边界异常/);
  } finally { teardown(ctx); }
});

test('队列头部被同互斥键阻塞时，后续无冲突任务可先行', async () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 2);
    const mgr = ctx.manager(2);
    mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'social-card' }); // 占用 candidate:0
    const blocker = mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'article' }); // 同候选不同任务 → 排队
    assert.equal(blocker.status, 'queued');
    const other = mgr.start({ batchId: batch.id, candidateId: candidates[1].id, type: 'social-card' }); // 不同候选 → 直接运行
    assert.ok(other.status === 'running' || other.status === 'queued');
    await settle(120);
    assert.equal(mgr.pending.length, 0);
  } finally { teardown(ctx); }
});

test('排队中的 AI 任务可以取消且不会被调度执行', async () => {
  const ctx = setup();
  try {
    const { batch, candidates } = makeCandidates(ctx.store, 2);
    const mgr = ctx.manager(1);
    const first = mgr.start({ batchId: batch.id, candidateId: candidates[0].id, type: 'social-card' });
    const queued = mgr.start({ batchId: batch.id, candidateId: candidates[1].id, type: 'social-card' });
    assert.equal(first.status, 'running');
    assert.equal(queued.status, 'queued');

    const result = mgr.cancel(queued.id);
    assert.equal(result.ok, true);
    assert.equal(mgr.get(queued.id).status, 'cancelled');
    assert.equal(ctx.store.getAiRun(queued.id).status, 'cancelled');
    assert.equal(mgr.pending.includes(queued.id), false);

    await settle(120);
    assert.equal(mgr.get(queued.id).status, 'cancelled');
  } finally { teardown(ctx); }
});

test('相同输入复用，关注方向、模型、阶段选择或热点范围不同则分别排队', async t => {
  const ctx = setup();
  t.after(() => teardown(ctx));
  const { batch } = makeCandidates(ctx.store, 1);
  const mgr = ctx.manager(1);
  const input = { batchId: batch.id, type: 'daily', focuses: [{ dimension: 'who', key: 'A' }] };
  const first = mgr.start(input);
  assert.equal(mgr.start({ ...input, focuses: [{ key: 'A', dimension: 'who' }] }).id, first.id);
  const jobs = [{ focuses: ['B'] }, { provider: 'other' }, { stageSelections: { review: 'custom' } },
    { type: 'tag', hotspotIds: [1] }, { type: 'tag', hotspotIds: [2] }]
    .map(change => mgr.start({ ...input, ...change }));
  assert.equal(new Set(jobs.map(j => j.id)).size, 5);
  assert.ok(jobs.every(j => j.status === 'queued'));
  assert.deepEqual(JSON.parse(ctx.store.getAiRun(jobs[0].id).result_json).focuses, ['B']);
  assert.deepEqual(jobs.at(-1).runOptions.hotspotIds, [2]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(jobs.every(j => j.status === 'completed'));
});

test('启动写入失败释放并发槽并继续调度，日志只记录定位字段', async t => {
  const ctx = setup();
  t.after(() => teardown(ctx));
  const { batch } = makeCandidates(ctx.store, 1);
  const mgr = ctx.manager(1);
  const log = t.mock.method(console, 'error', () => {});
  const update = ctx.store.updateAiRun.bind(ctx.store);
  ctx.store.updateAiRun = (id, patch) => {
    if (id === broken.id && patch.status === 'running') throw Object.assign(new Error('private text'), { code: 'SQLITE_BUSY' });
    return update(id, patch);
  };
  const start = key => mgr.start({ batchId: batch.id, type: 'daily', focuses: [key] });
  const broken = { id: null };
  start('first');
  const second = start('second');
  broken.id = second.id;
  const third = start('third');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.store.getAiRun(second.id).status, 'failed');
  assert.equal(third.status, 'completed');
  assert.equal(mgr.activeCount, 0);
  assert.equal(mgr.running.size, 0);
  assert.deepEqual(log.mock.calls[0].arguments[1], { jobId: second.id, batchId: batch.id, type: 'daily', phase: 'start', code: 'SQLITE_BUSY' });
});

test('复审期间修改文稿，事务拒绝旧结果并保留新稿，最新版本仍可通过', t => {
  const ctx = setup();
  t.after(() => teardown(ctx));
  const { batch, candidates } = makeCandidates(ctx.store, 1);
  const save = fields => ctx.store.saveDocument({ batchId: batch.id, candidateId: candidates[0].id,
    kind: 'final', title: '测试', status: 'needs_review', ...fields });
  const old = save({ content: 'V1' });
  const current = save({ content: 'V2' });
  const review = expectedDocument => save({ expectedDocument, content: expectedDocument.content, status: 'finalized', reviewState: 'passed' });
  assert.throws(() => review(old), { code: 'REVIEW_DOCUMENT_CHANGED' });
  assert.deepEqual(ctx.store.getDocumentById(current.id), current);
  assert.equal(review(current).review_state, 'passed');
});

test('早报任务失败后，重试界面仍可从批次接口读回原有关注方向', async t => {
  const { handleTaskRoutes } = await import('../server/platform/http/routes/task-routes.mjs');
  const ctx = setup();
  t.after(() => teardown(ctx));
  const { batch } = makeCandidates(ctx.store, 1);
  const manager = ctx.manager(1);
  manager.handlers.set('daily', async () => { throw new Error('模拟早报生成失败'); });
  const focuses = [{ dimension: 'who', key: 'A' }, { dimension: 'what', key: 'B' }];
  const job = manager.start({ batchId: batch.id, type: 'daily', focuses });
  await new Promise(resolve => setImmediate(resolve));

  let result;
  await handleTaskRoutes({
    request: { method: 'GET' }, pathname: '/api/batches/' + encodeURIComponent(batch.id) + '/daily',
    store: ctx.store, batchWorkdir: () => ctx.tempRoot,
    json: (_, status, data) => { assert.equal(status, 200); result = data; },
  });
  const saved = result.jobs.find(item => item.id === job.id);
  assert.equal(saved.status, 'failed');
  assert.deepEqual(saved.focuses, focuses);
});
