import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { usageReport } from '../server/platform/jobs/usage-report.mjs';
import { completeTagRequest } from '../server/features/research/llm/shared-tag-request.mjs';
import { summarizeUsage, modelKey } from '../public/src/views/usage-model.js';

test('留存统计隔离候选、早报与批次，缺失用量不计价，响应不含原文和摘要', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-08-04', title: '统计测试' });
  const call = { provider: 'p', model: 'm', purpose: 'daily-drafting', batchId: batch.id,
    status: 'completed', outputBudget: { inputDigest: 'private-digest' }, outputText: 'private-text',
    promptTokens: 100, completionTokens: 50, latencyMs: 70 };
  store.recordModelCall(call);
  store.recordModelCall(call);
  store.recordModelCall({ ...call, status: 'failed', promptTokens: null, completionTokens: null, estimatedInputTokens: 99 });
  store.recordModelCall({ ...call, purpose: 'research', promptTokens: 0, completionTokens: 0 });
  store.recordSubscriptionRun(batch.id, { sourceKey: 'private-source', sourceName: '测试源', sourceType: 'rss', sourceGroup: 'rss', itemCount: 0, status: 'success' });
  const data = store.usageRows();
  data.calls.push({ ...data.calls.find(row => row.prompt_tokens === 100), candidate_row_id: 2, purpose: 'drafting' });
  data.documents.push({ batch_id: batch.id, candidate_row_id: 2, title: '文章', published_date: '2026-08-04', reads: 77 });
  const report = usageReport(data);
  assert.doesNotMatch(JSON.stringify(report), /private-/);
  assert.equal(report.scopes.length, 3);
  assert.equal(report.scopes.find(s => s.title === '文章').feedback.reads, 77);
  assert.equal(report.sources[0].empty, 1);
  const daily = report.scopes.filter(s => s.title === '早报');
  assert.equal(summarizeUsage(daily).total.priced, 0);
  const { total } = summarizeUsage(daily, { [modelKey(call)]: [1, 2] });
  assert.equal(total.cost, 0.0004);
  assert.equal(total.ms, 210);
  assert.equal(total.priced, 2);
  assert.equal(total.repeats, 1);
  assert.equal(total.failed, 1);
  assert.equal(total.estimatedInput, 99);
  assert.equal(summarizeUsage(report.scopes).total.unknown, 2);
});

test('打标只共享同时进行的相同请求，强制重跑、不同输入、失败后重试相互独立', async () => {
  let calls = 0;
  const gateway = { async complete(input) { calls++; if (input.fail) throw Error('busy'); return { content: 'ok' }; } };
  const run = (input = {}, force = false) => completeTagRequest(gateway, input, force);
  const [a,b] = await Promise.all([run(), run(), run({ batchId: 2 }), run({}, true)]);
  assert.equal(calls, 3);
  assert.notEqual(a,b);
  await run();
  assert.equal(calls, 4);
  await assert.rejects(run({fail:true}), /busy/);
  await assert.rejects(run({fail:true}), /busy/);
  assert.equal(calls, 6);
});

test('统计接口仅读取选题建议，不透传其他反馈字段', async t => {
  const { handleSystemRoutes } = await import('../server/platform/http/routes/system-routes.mjs');
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.getLatestContentFeedbackSnapshot = () => ({ recommendations: [
    { type: 'title', text: 'private-title' }, { type: 'topic', text: '验证教程题材', basis: '五篇', secret: 'private-field' },
  ] });
  let report;
  const handled = await handleSystemRoutes({ request: { method: 'GET' }, pathname: '/api/system/usage',
    config: {}, root: process.cwd(), store, json(_,status,data) { assert.equal(status, 200); report = data; } });
  assert.ok(handled);
  assert.equal(report.topic.text, '验证教程题材');
  assert.doesNotMatch(JSON.stringify(report), /private-/);
});
