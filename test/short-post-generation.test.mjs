import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { TrackedEventService } from '../server/features/research/application/tracked-event-service.mjs';
import { OpportunityService } from '../server/features/research/application/opportunity-service.mjs';
import { LibraryService } from '../server/features/materials/application/library-service.mjs';
import { ShortPostService } from '../server/features/short-posts/application/short-post-service.mjs';
import { ShortPostGenerationService } from '../server/features/short-posts/application/generation-service.mjs';

const FACT_TEXT = '7 月 1 日起，团队版每席月费从 99 元调至 79 元。仅新订阅适用，续费规则未公布。';
const VALID_BODY = '7 月 1 日起，团队版新订阅每席月费从 99 元降至 79 元。续费规则尚未公布。';
const QUOTE = '7 月 1 日起，团队版新订阅每席月费从 99 元降至 79 元。';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(t, handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-spgen-'));
  fs.writeFileSync(path.join(dir, 'account-context.json'), JSON.stringify({ name: '测试账号', description: '面向小团队与开发者的实用工具账号', readerProfile: '小团队负责人、开发者', contentPillars: ['工具', '效率', '成本'] }));
  const store = new Store(':memory:');
  const tracked = new TrackedEventService({ store, config: { workspaceRoot: dir } });
  const opportunities = new OpportunityService({ store, config: { workspaceRoot: dir }, trackedEvents: tracked });
  const library = new LibraryService({ store, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
  const shortPosts = new ShortPostService({ store, library, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
  const state = { calls: [] };
  const models = { config: { defaultProvider: 'test', providers: { test: { model: 'fake-shortpost-model' }, other: { model: 'other-shortpost-model' } } }, async complete(input) { state.calls.push(input); return handler(input, state); } };
  const gen = new ShortPostGenerationService({ store, shortPosts, library, models, config: { workspaceRoot: dir } });
  t.after(() => { try { store.db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const source = { originKind: 'manual', title: '官方公告', excerpt: FACT_TEXT };
  const createProject = (suffix = '1') => {
    const created = shortPosts.createProject({ channel: 'x', body: '', sources: [source], requestId: `gen-project-${suffix}` });
    return { projectId: created.project.id, variantId: created.variant.id };
  };
  const enable = (overrides = {}) => gen.updateSettings({ enabled: true, provider: 'test', dailyCalls: 10, dailyTokens: 200000, timeoutMs: 1000, concurrency: 2, ...overrides });
  return { dir, store, tracked, opportunities, library, shortPosts, gen, models, state, createProject, enable };
}

function validResponse(input) {
  return { content: JSON.stringify({ body: VALID_BODY, topics: [], claims: [{ quote: QUOTE, factIds: ['F1'] }], images: [], uncertainties: [] }), usage: { prompt_tokens: 400, completion_tokens: 80, total_tokens: 480 }, id: 'fake-call-1' };
}

test('5D 预览与开关：默认关闭零调用，开启后仅预览不调用模型，预算与来源风险显式返回', async (t) => {
  const { gen, shortPosts, state, createProject, enable, store } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('preview');
  const targets = [{ channel: 'x', variantId, baseRev: 1 }];
  const disabled = gen.preview(projectId, { targets, intent: '提醒小团队核对续费价格' });
  assert.equal(disabled.canGenerate, false);
  assert.ok(disabled.blockers.some((item) => item.code === 'MODEL_DISABLED'));
  assert.equal(state.calls.length, 0, '默认关闭不调用模型');
  assert.equal(gen.settings().enabled, false);
  enable();
  const preview = gen.preview(projectId, { targets, intent: '提醒小团队核对续费价格', tone: '克制', lockedParagraphIds: [] });
  assert.equal(preview.canGenerate, true, JSON.stringify(preview.blockers));
  assert.equal(preview.estimated.calls, 1);
  assert.ok(preview.estimated.reservedTokens > 1600);
  assert.equal(preview.facts.length, 1);
  assert.equal(preview.sources.length, 1);
  assert.equal(preview.targets[0].taskInputPreview.intent, '提醒小团队核对续费价格');
  assert.equal(preview.targets[0].taskInputPreview.profile.readerProfile, '小团队负责人、开发者');
  assert.equal(state.calls.length, 0, '预览不调用模型');
  // 预览 hash 随用户意图变化；createBatch 用旧 previewHash 必须 409。
  const changed = gen.preview(projectId, { targets, intent: '换一个角度' });
  assert.notEqual(changed.previewHash, preview.previewHash);
  assert.throws(() => gen.createBatch(projectId, { requestId: 'stale-preview', previewHash: preview.previewHash, targets, intent: '换一个角度' }), (error) => error.status === 409 && error.code === 'PREVIEW_STALE');
  // 每日 1 次调用：创建一批后下一批预算不足被 429 拒绝，不静默减少渠道。
  enable({ dailyCalls: 1 });
  const fresh = gen.preview(projectId, { targets, intent: '提醒小团队核对续费价格' });
  const batch = gen.createBatch(projectId, { requestId: 'budget-batch-1', previewHash: fresh.previewHash, targets, intent: '提醒小团队核对续费价格' });
  assert.equal(batch.totalCalls, 1);
  const over = gen.preview(projectId, { targets, intent: '提醒小团队核对续费价格' });
  assert.equal(over.canGenerate, false);
  assert.ok(over.blockers.some((item) => item.code === 'BUDGET_EXHAUSTED'));
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM short_post_generation_tasks').get().count, 1);
});

test('5D 端到端：生成候选不改当前稿，采用后原子写新修订、采用记录与用量；重复请求幂等', async (t) => {
  const { gen, shortPosts, library, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('e2e');
  enable();
  const intent = '提醒小团队核对续费价格';
  const preview = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 1 }], intent });
  const input = { requestId: 'gen-create-1', previewHash: preview.previewHash, targets: [{ channel: 'x', variantId, baseRev: 1 }], intent };
  const batch = gen.createBatch(projectId, input);
  assert.equal(batch.status, 'queued'); assert.equal(batch.tasks.length, 1);
  const taskId = batch.tasks[0].taskId;
  assert.equal(shortPosts.getVariant(variantId).currentRev, 1, '任务排队不改当前稿');
  assert.equal(state.calls.length, 0);
  const replay = gen.createBatch(projectId, input);
  assert.equal(replay.replayed, true); assert.equal(replay.batchId, batch.batchId, '同 requestId 只创建一批');
  assert.throws(() => gen.createBatch(projectId, { ...input, intent: '改参数' }), (error) => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT');
  const processed = await gen.processTasks({ limit: 5 });
  assert.equal(processed.results[0].state, 'succeeded');
  const generated = gen.getGeneration(taskId);
  assert.equal(generated.state, 'succeeded');
  assert.equal(generated.candidates.length, 1);
  const candidate = generated.candidates[0];
  assert.equal(candidate.state, 'pending');
  assert.equal(candidate.payload.body, VALID_BODY);
  assert.equal(candidate.findings.filter((item) => item.severity === 'blocker').length, 0, JSON.stringify(candidate.findings));
  assert.equal(generated.usage.status, 'settled');
  assert.equal(generated.usage.inputTokens, 400); assert.equal(generated.usage.outputTokens, 80);
  // 生成成功但未采用：当前稿、修订、素材使用记录均不改变。
  assert.equal(shortPosts.getVariant(variantId).currentRev, 1);
  assert.equal(library.all('SELECT * FROM library_usages').length, 0);
  const applyPreview = gen.previewApply(taskId, { candidateRev: 1, expectedRev: 1 });
  assert.equal(applyPreview.canApply, true, JSON.stringify(applyPreview.findings));
  assert.equal(applyPreview.merged.body, VALID_BODY);
  assert.equal(applyPreview.diff.bodyChanged, true);
  assert.equal(applyPreview.targetChanged, false);
  const applied = gen.apply(taskId, { requestId: 'gen-apply-1', candidateRev: 1, expectedRev: 1, mergeHash: applyPreview.mergeHash, acknowledgements: [] });
  assert.equal(applied.rev, 2); assert.equal(applied.variantId, variantId);
  const updated = shortPosts.getVariant(variantId);
  assert.equal(updated.currentRev, 2);
  assert.equal(updated.revision.editKind, 'ai_apply');
  assert.equal(updated.revision.body, VALID_BODY);
  const adoption = gen.getGeneration(taskId).adoption;
  assert.equal(adoption.rev, 2);
  assert.equal(gen.getGeneration(taskId).candidates[0].state, 'applied');
  assert.equal(shortPosts.getVariant(variantId).libraryBindings.length, 0, '纯文字采用不产生虚假图片清单');
  const replayApply = gen.apply(taskId, { requestId: 'gen-apply-1', candidateRev: 1, expectedRev: 1, mergeHash: applyPreview.mergeHash, acknowledgements: [] });
  assert.equal(replayApply.replayed, true); assert.equal(replayApply.rev, 2);
  assert.equal(shortPosts.listRevisions(variantId).items.length, 2, '重复采用不增加修订');
  assert.throws(() => gen.apply(taskId, { requestId: 'gen-apply-2', candidateRev: 1, expectedRev: 1, mergeHash: applyPreview.mergeHash, acknowledgements: [] }), (error) => error.status === 409 && error.code === 'CANDIDATE_ALREADY_APPLIED');
  assert.equal(shortPosts.getVariant(variantId).currentRev, 2);
  assert.equal(gen.listProjectGenerations(projectId).items[0].batchId, batch.batchId);
});

test('5D 确定性校验与人工确认：旧价新价互换阻断、漏掉限定需逐项确认、伪造引用进入 findings', async (t) => {
  let mode = 'swap';
  const { gen, shortPosts, createProject, enable } = setup(t, async (input) => {
    if (mode === 'swap') {
      const body = '7 月 1 日起，团队版新订阅每席月费从 79 元涨至 99 元。续费规则尚未公布。';
      return { content: JSON.stringify({ body, topics: [], claims: [{ quote: '7 月 1 日起，团队版新订阅每席月费从 79 元涨至 99 元。', factIds: ['F1'] }], images: [], uncertainties: [] }), usage: { total_tokens: 300 } };
    }
    if (mode === 'missing') {
      const body = '7 月 1 日起，团队版每席月费从 99 元降至 79 元。续费规则尚未公布。';
      return { content: JSON.stringify({ body, topics: [], claims: [{ quote: '7 月 1 日起，团队版每席月费从 99 元降至 79 元。', factIds: ['F1'] }], images: [], uncertainties: [] }), usage: { total_tokens: 300 } };
    }
    const body = '一份没有依据的结论。';
    return { content: JSON.stringify({ body, topics: [], claims: [{ quote: '不存在的原句', factIds: ['F999'] }], images: [{ imageKey: 'I9', reason: '越界图片' }], uncertainties: [] }), usage: { total_tokens: 300 } };
  });
  const { projectId, variantId } = createProject('checks');
  enable();
  const runOne = async (label) => {
    const currentRev = shortPosts.getVariant(variantId).currentRev;
    const preview = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: currentRev }], intent: '提醒小团队核对续费价格' });
    const batch = gen.createBatch(projectId, { requestId: `check-create-${label}`, previewHash: preview.previewHash, targets: [{ channel: 'x', variantId, baseRev: currentRev }], intent: '提醒小团队核对续费价格' });
    await gen.processTasks({ limit: 5 });
    return { ...gen.getGeneration(batch.tasks[0].taskId), currentRev };
  };
  // 旧价 99 与新价 79 被互换：方向和数值对不上，必须阻断采用。
  const swapped = await runOne('swap');
  assert.equal(swapped.state, 'succeeded');
  assert.ok(swapped.candidates[0].findings.some((item) => item.code === 'NUMERIC_DIRECTION_CONFLICT' && item.severity === 'blocker'), JSON.stringify(swapped.candidates[0].findings));
  const swapPreview = gen.previewApply(swapped.id, { candidateRev: 1, expectedRev: 1 });
  assert.equal(swapPreview.canApply, false);
  assert.throws(() => gen.apply(swapped.id, { requestId: 'swap-apply', candidateRev: 1, expectedRev: 1, mergeHash: swapPreview.mergeHash, acknowledgements: swapPreview.requiredAcknowledgements.map((item) => item.riskKey) }), (error) => error.status === 422 && error.code === 'ADOPTION_BLOCKED');
  // 漏掉“仅新订阅”限定：必须 requireAcknowledgement，且未逐项确认不能采用。
  mode = 'missing';
  const missing = await runOne('missing');
  assert.equal(missing.state, 'succeeded');
  const missingFindings = missing.candidates[0].findings;
  assert.ok(missingFindings.some((item) => item.code === 'LIMITATION_OMITTED' && item.requiresAcknowledgement === true), JSON.stringify(missingFindings));
  const missingPreview = gen.previewApply(missing.id, { candidateRev: 1, expectedRev: 1 });
  assert.equal(missingPreview.canApply, true);
  assert.ok(missingPreview.requiredAcknowledgements.some((item) => item.code === 'LIMITATION_OMITTED'));
  assert.throws(() => gen.apply(missing.id, { requestId: 'missing-noack', candidateRev: 1, expectedRev: 1, mergeHash: missingPreview.mergeHash, acknowledgements: [] }), (error) => error.status === 422 && error.code === 'ACKNOWLEDGEMENT_REQUIRED');
  const acks = missingPreview.requiredAcknowledgements.map((item) => item.riskKey);
  const withAck = gen.apply(missing.id, { requestId: 'missing-ack', candidateRev: 1, expectedRev: 1, mergeHash: missingPreview.mergeHash, acknowledgements: acks });
  assert.equal(withAck.rev, 2);
  assert.ok(JSON.parse(gen.getGeneration(missing.id).adoption.ack_json).length >= 1, '采用记录保存人工确认指纹');
  // 伪造原句、虚构事实 ID、越界图片：candidate 保留供查看但存在阻断项，不能采用。
  mode = 'badrefs';
  const bad = await runOne('badrefs');
  assert.equal(bad.state, 'succeeded');
  const codes = bad.candidates[0].findings.map((item) => item.code);
  for (const code of ['QUOTE_NOT_FOUND', 'UNKNOWN_FACT_ID', 'IMAGE_NOT_ALLOWED']) assert.ok(codes.includes(code), `缺少校验 ${code}: ${JSON.stringify(codes)}`);
  const badPreview = gen.previewApply(bad.id, { candidateRev: 1, expectedRev: bad.currentRev });
  assert.equal(badPreview.canApply, false);
});

test('5D 单版失败隔离、单版重试、超时与取消迟到：不拖累其他版，不重复计费，不生成过期候选', async (t) => {
  let behavior = 'weibo-fail';
  let deferred = null;
  const { gen, shortPosts, state, createProject, enable, store } = setup(t, async (input) => {
    const channel = JSON.parse(input.messages[1].content).input.channel;
    if (behavior === 'weibo-fail' && channel === 'weibo') throw new Error('gateway temporary failure');
    if (behavior === 'never') return new Promise(() => {});
    if (behavior === 'deferred') return new Promise((resolve) => { deferred = () => resolve(validResponse(input)); });
    return validResponse(input);
  });
  enable();
  const { projectId, variantId } = createProject('isolation');
  const weibo = shortPosts.createVariant(projectId, { channel: 'weibo', requestId: 'isolation-weibo' }).variant;
  // 用参考来源给两版相同输入
  const targets = [{ channel: 'x', variantId, baseRev: 1 }, { channel: 'weibo', variantId: weibo.id, baseRev: 1 }];
  const preview = gen.preview(projectId, { targets, intent: '提醒小团队核对续费价格', sourceVariantId: variantId, sourceRev: 1 });
  assert.equal(preview.canGenerate, true, JSON.stringify(preview.blockers));
  const batch = gen.createBatch(projectId, { requestId: 'isolation-batch', previewHash: preview.previewHash, targets, intent: '提醒小团队核对续费价格', sourceVariantId: variantId, sourceRev: 1 });
  await gen.processTasks({ limit: 5 });
  const xTask = batch.tasks.find((task) => task.channel === 'x'); const wTask = batch.tasks.find((task) => task.channel === 'weibo');
  assert.equal(gen.getGeneration(xTask.taskId).state, 'succeeded');
  assert.equal(gen.getGeneration(wTask.taskId).state, 'failed');
  assert.equal(gen.getGeneration(wTask.taskId).candidates.length, 0);
  assert.equal(state.calls.length, 2);
  // 单版重试只补一次微博业务调用，不重新调用 X；旧候选保留。
  behavior = 'ok';
  const retry = gen.retryTask(wTask.taskId, { requestId: 'isolation-retry-1' });
  assert.equal(retry.attempt, 2); assert.equal(retry.taskId !== wTask.taskId, true);
  const replayRetry = gen.retryTask(wTask.taskId, { requestId: 'isolation-retry-1' });
  assert.equal(replayRetry.replayed, true); assert.equal(replayRetry.taskId, retry.taskId);
  // 连续点击重试（不同 requestId）在已有活动任务时必须拒绝，不能创建第二次调用。
  assert.throws(() => gen.retryTask(wTask.taskId, { requestId: 'isolation-retry-click-2' }), (error) => error.status === 409 && error.code === 'RETRY_IN_PROGRESS' && error.activeTaskId === retry.taskId);
  assert.equal(store.db.prepare("SELECT count(*) AS count FROM short_post_generation_tasks WHERE batch_id=? AND channel='weibo' AND state IN ('queued','running')").get(batch.batchId).count, 1);
  assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='short_post_generation_active_task'").get(), '同批次同渠道活动任务唯一索引存在');
  await gen.processTasks({ limit: 5 });
  assert.equal(state.calls.length, 3, '只重试失败渠道一次');
  assert.equal(gen.getGeneration(retry.taskId).state, 'succeeded');
  assert.equal(gen.getGeneration(xTask.taskId).candidates[0].state, 'pending', 'X 旧候选仍在');
  // 超时：已发出且结果未知 → unknown，保留预留，不创建候选，不自动重发。
  const timeoutProject = createProject('timeout');
  behavior = 'never'; enable({ timeoutMs: 1000 });
  const tp = gen.preview(timeoutProject.projectId, { targets: [{ channel: 'x', variantId: timeoutProject.variantId, baseRev: 1 }], intent: '超时测试' });
  const tb = gen.createBatch(timeoutProject.projectId, { requestId: 'timeout-batch', previewHash: tp.previewHash, targets: [{ channel: 'x', variantId: timeoutProject.variantId, baseRev: 1 }], intent: '超时测试' });
  const callsBeforeTimeout = state.calls.length;
  const timeoutRun = await gen.processTasks({ limit: 1 });
  assert.equal(timeoutRun.results[0].state, 'unknown');
  const timedTask = gen.getGeneration(tb.tasks[0].taskId);
  assert.equal(timedTask.state, 'unknown'); assert.equal(timedTask.errorCode, 'TIMEOUT');
  assert.equal(timedTask.candidates.length, 0);
  assert.equal(timedTask.usage.status, 'unknown');
  await gen.processTasks({ limit: 1 });
  assert.equal(state.calls.length, callsBeforeTimeout + 1, 'unknown 任务不得自动重发');
  // 运行中取消：迟到结果只结算用量，不生成候选，不覆盖取消状态。
  const cancelProject = createProject('cancel');
  behavior = 'deferred'; enable({ timeoutMs: 5000 });
  const cp = gen.preview(cancelProject.projectId, { targets: [{ channel: 'x', variantId: cancelProject.variantId, baseRev: 1 }], intent: '取消测试' });
  const cb = gen.createBatch(cancelProject.projectId, { requestId: 'cancel-batch', previewHash: cp.previewHash, targets: [{ channel: 'x', variantId: cancelProject.variantId, baseRev: 1 }], intent: '取消测试' });
  const cancelTaskId = cb.tasks[0].taskId;
  const running = gen.processTasks({ limit: 1 });
  for (let i = 0; i < 50 && gen.getGeneration(cancelTaskId).callStartedAt === null; i += 1) await sleep(10);
  assert.ok(gen.getGeneration(cancelTaskId).callStartedAt, '模型调用已发出');
  gen.cancelTask(cancelTaskId);
  assert.equal(gen.getGeneration(cancelTaskId).cancelRequested, true);
  deferred();
  await running;
  const cancelled = gen.getGeneration(cancelTaskId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.candidates.length, 0, '迟到结果不得生成候选');
  assert.equal(cancelled.usage.status, 'settled', '已发生调用仍结算用量');
  assert.equal(shortPosts.getVariant(cancelProject.variantId).currentRev, 1);
});

test('5D 候选编辑、目标稿变化合并与丢弃：默认保留人工新稿，需明确确认；候选手改不走模型', async (t) => {
  const { gen, shortPosts, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('edit');
  enable();
  const preview = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 1 }], intent: '提醒小团队核对续费价格' });
  const batch = gen.createBatch(projectId, { requestId: 'edit-batch', previewHash: preview.previewHash, targets: [{ channel: 'x', variantId, baseRev: 1 }], intent: '提醒小团队核对续费价格' });
  const taskId = batch.tasks[0].taskId;
  await gen.processTasks({ limit: 5 });
  const callsAfterGen = state.calls.length;
  // 手改候选只追加候选版本，不触发模型调用。
  const revised = gen.reviseCandidate(taskId, { baseCandidateRev: 1, body: `${VALID_BODY} 建议小团队按续费规则确认后再调整预算。` });
  assert.equal(revised.candidateRev, 2);
  assert.equal(state.calls.length, callsAfterGen, '手改候选不调用模型');
  const genAfterEdit = gen.getGeneration(taskId);
  assert.equal(genAfterEdit.candidates.find((item) => item.candidateRev === 1).state, 'superseded');
  assert.equal(genAfterEdit.candidates.find((item) => item.candidateRev === 2).state, 'pending');
  // 另一个窗口修改了目标正文：默认保留最新人工稿，不无条件覆盖。
  shortPosts.saveVariant(variantId, { expectedRev: 1, body: '人工新稿：续费规则确认前先不写具体判断。' });
  const changedPreview = gen.previewApply(taskId, { candidateRev: 2, expectedRev: 2 });
  assert.equal(changedPreview.targetChanged, true);
  assert.equal(changedPreview.merged.body, '人工新稿：续费规则确认前先不写具体判断。', '目标变化默认保留最新人工稿');
  assert.ok(changedPreview.requiredAcknowledgements.some((item) => item.code === 'TARGET_CHANGED_KEEP_CURRENT'));
  assert.equal(changedPreview.diff.requiresChoice, true);
  assert.throws(() => gen.apply(taskId, { requestId: 'edit-apply-noack', candidateRev: 2, expectedRev: 2, mergeHash: changedPreview.mergeHash, acknowledgements: [] }), (error) => error.status === 422 && error.code === 'ACKNOWLEDGEMENT_REQUIRED');
  const acks = changedPreview.requiredAcknowledgements.map((item) => item.riskKey);
  const applied = gen.apply(taskId, { requestId: 'edit-apply', candidateRev: 2, expectedRev: 2, mergeHash: changedPreview.mergeHash, acknowledgements: acks });
  assert.equal(applied.rev, 3);
  assert.equal(shortPosts.getVariant(variantId).revision.body, '人工新稿：续费规则确认前先不写具体判断。', '默认合并保留人工稿，不被候选覆盖');
  assert.equal(gen.getGeneration(taskId).candidates.find((item) => item.candidateRev === 2).state, 'applied');
  // 新任务候选丢弃：保留用量与审计，但不可采用；已采用/其他候选不影响。
  const preview2 = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 3 }], intent: '再生成一个候选用于丢弃' });
  const batch2 = gen.createBatch(projectId, { requestId: 'discard-batch', previewHash: preview2.previewHash, targets: [{ channel: 'x', variantId, baseRev: 3 }], intent: '再生成一个候选用于丢弃' });
  await gen.processTasks({ limit: 5 });
  const discardTaskId = batch2.tasks[0].taskId;
  const discardPreview = gen.previewApply(discardTaskId, { candidateRev: 1, expectedRev: 3 });
  assert.equal(discardPreview.canApply, true);
  const discarded = gen.discardTask(discardTaskId, { candidateRev: 1 });
  assert.equal(discarded.state, 'discarded');
  assert.equal(gen.getGeneration(discardTaskId).candidates[0].state, 'discarded');
  assert.equal(gen.getGeneration(discardTaskId).usage.status, 'settled', '丢弃保留已发生用量');
  assert.throws(() => gen.previewApply(discardTaskId, { candidateRev: 1, expectedRev: 3 }), (error) => error.status === 409 && error.code === 'CANDIDATE_CHANGED');
  assert.throws(() => gen.apply(discardTaskId, { requestId: 'discard-apply', candidateRev: 1, expectedRev: 3, mergeHash: discardPreview.mergeHash, acknowledgements: [] }), (error) => error.status === 409 && error.code === 'CANDIDATE_CHANGED');
});

test('5D 跨平台改写携带当前稿参考正文；可显式忽略原稿；前端默认传递当前修订作为参考', async (t) => {
  const { gen, shortPosts, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('reference');
  enable();
  shortPosts.saveVariant(variantId, { expectedRev: 1, body: '我的原观点：续费规则没公布前，不建议小团队按新价做预算。' });
  const weibo = shortPosts.createVariant(projectId, { channel: 'weibo', requestId: 'reference-weibo' }).variant;
  // 默认参考当前稿：预览与模型输入都必须带当前已保存正文，目标为微博。
  const withReference = gen.preview(projectId, { targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 2, intent: '把当前观点改写成微博' });
  assert.equal(withReference.canGenerate, true, JSON.stringify(withReference.blockers));
  assert.equal(withReference.reference.body, '我的原观点：续费规则没公布前，不建议小团队按新价做预算。');
  assert.equal(withReference.targets[0].taskInputPreview.reference.body, '我的原观点：续费规则没公布前，不建议小团队按新价做预算。');
  assert.equal(withReference.targets[0].taskInputPreview.channel, 'weibo');
  const batch = gen.createBatch(projectId, { requestId: 'reference-batch', previewHash: withReference.previewHash, targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 2, intent: '把当前观点改写成微博' });
  await gen.processTasks({ limit: 5 });
  assert.equal(gen.getGeneration(batch.tasks[0].taskId).state, 'succeeded');
  const sent = JSON.parse(state.calls[0].messages[1].content).input;
  assert.equal(sent.channel, 'weibo');
  assert.equal(sent.reference.body, '我的原观点：续费规则没公布前，不建议小团队按新价做预算。');
  assert.ok(sent.reference.rev === 2);
  // 显式忽略原稿：不携带参考正文；意图或素材提供写作依据。
  const withoutReference = gen.preview(projectId, { targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], intent: '仅根据素材重新创作', ignoreReference: true });
  assert.equal(withoutReference.reference, null);
  assert.equal(withoutReference.targets[0].taskInputPreview.reference, null);
  // 前端：默认传 sourceVariantId/sourceRev，提供忽略原稿开关与来源勾选，并统一维护表单状态、参数变化使旧预览失效。
  const ui = fs.readFileSync(new URL('../public/src/views/short-post-generation.js', import.meta.url), 'utf8');
  for (const token of ['ignoreReference', 'data-ai-ignore-ref', 'sourceVariantId = latestCtx.variantId', 'sourceRev = latestCtx.currentRev', 'data-ai-source', 'sourceIds: f.sourceIds', 'syncFormFromDom', 'state.preview = null', 'data-ai-edit', 'state.form']) assert.ok(ui.includes(token), `5D 前端缺少参考稿/来源/预览保护：${token}`);
});

test('5D 采用前重新解析来源：清空来源、未知来源、移除支撑事实的来源均不能采用；有效来源可通过', async (t) => {
  const { gen, shortPosts, library, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('source-apply');
  enable();
  const currentProject = await shortPosts.getProject(projectId);
  const sourceId = currentProject.sources[0].id;
  const preview = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 1 }], intent: '依据官方公告说明调价' });
  assert.equal(preview.canGenerate, true);
  const batch = gen.createBatch(projectId, { requestId: 'source-apply-batch', previewHash: preview.previewHash, targets: [{ channel: 'x', variantId, baseRev: 1 }], intent: '依据官方公告说明调价' });
  await gen.processTasks({ limit: 5 });
  const taskId = batch.tasks[0].taskId;
  // 清空全部来源：候选依赖事实 F1，必须阻断。
  const cleared = gen.previewApply(taskId, { candidateRev: 1, expectedRev: 1, sourceIds: [] });
  assert.equal(cleared.canApply, false);
  assert.ok(cleared.blockers.some((item) => item.code === 'SOURCE_REQUIRED'));
  assert.ok(cleared.blockers.some((item) => item.code === 'FACT_SOURCE_REMOVED'));
  assert.equal(cleared.facts.length, 0);
  assert.equal(cleared.sources.length, 0);
  assert.throws(() => gen.apply(taskId, { requestId: 'source-cleared', candidateRev: 1, expectedRev: 1, sourceIds: [], mergeHash: cleared.mergeHash, acknowledgements: cleared.requiredAcknowledgements.map((item) => item.riskKey) }), (error) => error.status === 422 && error.code === 'ADOPTION_BLOCKED');
  // 不存在的来源：直接拒绝，不写入采用。
  assert.throws(() => gen.previewApply(taskId, { candidateRev: 1, expectedRev: 1, sourceIds: ['sps_not_exists'] }), (error) => error.status === 422 && error.code === 'UNKNOWN_SOURCE');
  // 其他项目的来源：即使存在也不属于当前项目，拒绝。
  const other = shortPosts.createProject({ channel: 'weibo', sources: [{ originKind: 'manual', title: '其他项目来源', excerpt: '无关原文' }], requestId: 'source-other-project' });
  const otherSourceId = other.project.sources[0].id;
  assert.throws(() => gen.previewApply(taskId, { candidateRev: 1, expectedRev: 1, sourceIds: [otherSourceId] }), (error) => error.status === 422 && error.code === 'UNKNOWN_SOURCE');
  // 保留有效来源：可以用；采用后修订记录该来源，短帖后续检查不因来源缺失阻断。
  const valid = gen.previewApply(taskId, { candidateRev: 1, expectedRev: 1, sourceIds: [sourceId] });
  assert.equal(valid.canApply, true, JSON.stringify(valid.findings));
  assert.equal(valid.merged.sourceIds[0], sourceId);
  assert.equal(valid.facts.length, 1);
  const applied = gen.apply(taskId, { requestId: 'source-valid-apply', candidateRev: 1, expectedRev: 1, sourceIds: [sourceId], mergeHash: valid.mergeHash, acknowledgements: valid.requiredAcknowledgements.map((item) => item.riskKey) });
  assert.equal(applied.rev, 2);
  const saved = shortPosts.getVariant(variantId);
  assert.deepEqual(saved.revision.sourceIds, [sourceId]);
  assert.equal(shortPosts.checkVariant(variantId).blockers.some((item) => ['EVENT_UNAVAILABLE', 'FACT_CHANGED', 'EVIDENCE_DETACHED', 'REPORT_STALE'].includes(item.code)), false);
});

test('5D 人工清空正文后默认 current 策略严格保留空稿，不用 AI 候选回填', async (t) => {
  const { gen, shortPosts, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('empty-human');
  enable();
  shortPosts.saveVariant(variantId, { expectedRev: 1, body: '原始正文。' });
  const preview = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 2 }], intent: '改写这一段' });
  const batch = gen.createBatch(projectId, { requestId: 'empty-human-batch', previewHash: preview.previewHash, targets: [{ channel: 'x', variantId, baseRev: 2 }], intent: '改写这一段' });
  await gen.processTasks({ limit: 5 });
  const taskId = batch.tasks[0].taskId;
  // 用户主动清空正文并保存为新修订（rev3）。
  shortPosts.saveVariant(variantId, { expectedRev: 2, body: '' });
  const targetNow = shortPosts.getVariant(variantId);
  assert.equal(targetNow.currentRev, 3); assert.equal(targetNow.revision.body, '');
  const merge = gen.previewApply(taskId, { candidateRev: 1, expectedRev: 3 });
  assert.equal(merge.targetChanged, true);
  assert.equal(merge.merged.body, '', '主动清空是有效人工修改，current 策略不得用候选回填');
  assert.equal(merge.diff.bodyChanged, false, '空稿与保留人工稿一致，不应变成候选正文');
  assert.ok(merge.blockers.some((item) => item.code === 'EMPTY_BODY'));
  assert.ok(merge.requiredAcknowledgements.some((item) => item.code === 'TARGET_CHANGED_KEEP_CURRENT'));
  assert.equal(merge.canApply, false);
  assert.throws(() => gen.apply(taskId, { requestId: 'empty-human-apply', candidateRev: 1, expectedRev: 3, mergeHash: merge.mergeHash, acknowledgements: merge.requiredAcknowledgements.map((item) => item.riskKey) }), (error) => error.status === 422 && error.code === 'ADOPTION_BLOCKED');
  assert.equal(shortPosts.getVariant(variantId).currentRev, 3);
  assert.equal(shortPosts.getVariant(variantId).revision.body, '', '不得产生回填候选正文的新修订');
  // 若用户明确选择 candidate 覆盖策略，则需明确确认并覆盖；提示与默认策略区分。
  const overwrite = gen.previewApply(taskId, { candidateRev: 1, expectedRev: 3, mergeStrategy: 'candidate' });
  assert.equal(overwrite.merged.body, VALID_BODY);
  assert.ok(overwrite.requiredAcknowledgements.some((item) => item.code === 'TARGET_CHANGED_OVERWRITE'));
});

test('5D 忽略原稿：同平台重写时模型输入 target.body 也为空，原稿不进入任何发送字段；不忽略时才发送当前稿', async (t) => {
  const { gen, shortPosts, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('ignore-reference');
  shortPosts.saveVariant(variantId, { expectedRev: 1, body: 'PRIVATE-DRAFT' });
  enable();
  const sourceId = (await shortPosts.getProject(projectId)).sources[0].id;
  const ignored = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 2 }], sourceIds: [sourceId], intent: '仅根据公告素材重新写一条', ignoreReference: true });
  assert.equal(ignored.canGenerate, true, JSON.stringify(ignored.blockers));
  assert.equal(ignored.reference, null);
  const previewInput = ignored.targets[0].taskInputPreview;
  assert.equal(previewInput.reference, null);
  assert.equal(previewInput.target.body, '', '忽略原稿时同平台 target.body 不得携带原文');
  assert.equal(JSON.stringify(previewInput).includes('PRIVATE-DRAFT'), false, '预览发送内容不得出现原稿');
  const batch = gen.createBatch(projectId, { requestId: 'ignore-batch', previewHash: ignored.previewHash, targets: [{ channel: 'x', variantId, baseRev: 2 }], sourceIds: [sourceId], intent: '仅根据公告素材重新写一条', ignoreReference: true });
  await gen.processTasks({ limit: 5 });
  assert.equal(gen.getGeneration(batch.tasks[0].taskId).state, 'succeeded');
  const sent = JSON.parse(state.calls[0].messages[1].content).input;
  assert.equal(sent.target.body, '', '实际模型输入 target.body 必须为空');
  assert.equal(sent.reference, null);
  assert.equal(JSON.stringify(sent).includes('PRIVATE-DRAFT'), false, '实际模型输入不得包含原稿正文');
  // 正常模式仍发送当前稿参考正文/当前目标正文。
  const normal = gen.preview(projectId, { targets: [{ channel: 'x', variantId, baseRev: 2 }], sourceIds: [sourceId], intent: '改写当前稿', sourceVariantId: variantId, sourceRev: 2 });
  assert.equal(normal.targets[0].taskInputPreview.target.body, 'PRIVATE-DRAFT');
  assert.equal(normal.targets[0].taskInputPreview.reference.body, 'PRIVATE-DRAFT');
  // 前端显式提交 ignoreReference，并用当前表单状态生成预览 hash。
  const ui = fs.readFileSync(new URL('../public/src/views/short-post-generation.js', import.meta.url), 'utf8');
  assert.ok(ui.includes('ignoreReference: f.ignoreReference'));
});

test('5D 参考稿修订变化后旧预览不能提交：显式旧 sourceRev 返回 SOURCE_CHANGED，新预览使用最新已保存稿', async (t) => {
  const { gen, shortPosts, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('stale-source');
  enable();
  shortPosts.saveVariant(variantId, { expectedRev: 1, body: 'FIRST-VERSION' });
  const weibo = shortPosts.createVariant(projectId, { channel: 'weibo', requestId: 'stale-source-weibo' }).variant;
  const oldPreview = gen.preview(projectId, { targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 2, intent: '改写成微博' });
  assert.equal(oldPreview.reference.body, 'FIRST-VERSION');
  // 用户修改并保存参考原稿 → rev3。
  shortPosts.saveVariant(variantId, { expectedRev: 2, body: 'SECOND-VERSION' });
  // 旧预览原样提交（显式旧 sourceRev=2）：必须 409，不能创建任务或调用模型。
  assert.throws(() => gen.createBatch(projectId, { requestId: 'stale-source-batch', previewHash: oldPreview.previewHash, targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 2, intent: '改写成微博' }), (error) => error.status === 409 && error.code === 'SOURCE_CHANGED' && error.currentRev === 3);
  assert.throws(() => gen.preview(projectId, { targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 2, intent: '改写成微博' }), (error) => error.status === 409 && error.code === 'SOURCE_CHANGED');
  assert.equal(state.calls.length, 0);
  // 即便省略 sourceRev，旧 previewHash 也会因当前参考稿内容/hash 改变而 PREVIEW_STALE。
  assert.throws(() => gen.createBatch(projectId, { requestId: 'stale-source-batch-2', previewHash: oldPreview.previewHash, targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, intent: '改写成微博' }), (error) => error.status === 409 && error.code === 'PREVIEW_STALE');
  const fresh = gen.preview(projectId, { targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 3, intent: '改写成微博' });
  assert.equal(fresh.reference.body, 'SECOND-VERSION');
  assert.notEqual(fresh.previewHash, oldPreview.previewHash);
  const batch = gen.createBatch(projectId, { requestId: 'stale-source-fresh', previewHash: fresh.previewHash, targets: [{ channel: 'weibo', variantId: weibo.id, baseRev: 1 }], sourceVariantId: variantId, sourceRev: 3, intent: '改写成微博' });
  await gen.processTasks({ limit: 5 });
  assert.equal(gen.getGeneration(batch.tasks[0].taskId).state, 'succeeded');
  assert.equal(JSON.parse(state.calls[0].messages[1].content).input.reference.body, 'SECOND-VERSION');
});

test('5D 图片撤权后重试被拒绝：输入/上下文 hash 不一致须重新预览，模型不收到旧图片信息；无变化取消可正常重试', async (t) => {
  const { gen, library, shortPosts, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('retry-image');
  enable();
  const image = library.uploadAsset({ requestId: 'retry-image-upload', fileName: 'retry.png', base64: PNG, title: '可授权配图', rights: { status: 'authorized', channels: ['x'], attribution: '作者自有', validUntil: Date.now() + 86400000 } });
  shortPosts.saveVariant(variantId, { expectedRev: 1, images: [{ materialId: image.material.id, revision: 1, caption: '配图说明', order: 0 }] });
  const previewInput = { targets: [{ channel: 'x', variantId, baseRev: 2 }], intent: '给配图短帖改写开头', imageMode: 'recommend' };
  const preview = gen.preview(projectId, previewInput);
  assert.equal(preview.targets[0].imagePool.length, 1);
  // 取消未发出的任务：条件未变时可以重试，重试任务使用确认时的模型输入快照，图片池一致。
  const batchA = gen.createBatch(projectId, { ...previewInput, requestId: 'retry-image-a', previewHash: preview.previewHash });
  gen.cancelTask(batchA.tasks[0].taskId);
  assert.equal(gen.getGeneration(batchA.tasks[0].taskId).state, 'cancelled');
  const retryA = gen.retryTask(batchA.tasks[0].taskId, { requestId: 'retry-image-a-retry' });
  await gen.processTasks({ limit: 5 });
  assert.equal(gen.getGeneration(retryA.taskId).state, 'succeeded');
  const sentA = JSON.parse(state.calls[0].messages[1].content).input;
  assert.equal(sentA.imagePool.length, 1);
  assert.equal(sentA.imagePool[0].title, '可授权配图');
  // 新批次排队后取消；随后撤销图片授权。
  const previewB = gen.preview(projectId, previewInput);
  const batchB = gen.createBatch(projectId, { ...previewInput, requestId: 'retry-image-b', previewHash: previewB.previewHash });
  gen.cancelTask(batchB.tasks[0].taskId);
  library.recordRights(image.material.id, { status: 'prohibited', channels: ['x'], attribution: '作者自有' });
  const afterRevoke = gen.preview(projectId, previewInput);
  assert.equal(afterRevoke.targets[0].imagePool.length, 0, '撤权后重新预览应无可用图片');
  assert.ok(afterRevoke.targets[0].blockedImages.length >= 1);
  assert.notEqual(afterRevoke.previewHash, previewB.previewHash);
  const taskCountBefore = state.calls.length;
  assert.throws(() => gen.retryTask(batchB.tasks[0].taskId, { requestId: 'retry-image-b-retry' }), (error) => error.status === 409 && error.code === 'RETRY_REQUIRES_PREVIEW');
  assert.equal(state.calls.length, taskCountBefore, '被拒绝的重试不得产生模型调用');
  assert.equal(gen.getGeneration(batchB.tasks[0].taskId).state, 'cancelled', '旧任务保持取消状态');
  assert.equal(gen.listProjectGenerations(projectId).items[0].tasks.filter((task) => task.batchId === batchB.batchId).length, 1, '不得创建沿用旧图片信息的新任务');
});

test('5D 人工改稿后的三种合并策略：保留当前稿、使用候选稿、对比后手动合并；前端提供明确控件', async (t) => {
  const { gen, state, shortPosts, createProject, enable } = setup(t, async (input) => validResponse(input));
  // 1) 明确使用 AI 候选稿覆盖人工修改后的目标稿。
  const p1 = createProject('merge-candidate');
  enable();
  shortPosts.saveVariant(p1.variantId, { expectedRev: 1, body: '人工稿第一版。' });
  const prev1 = gen.preview(p1.projectId, { targets: [{ channel: 'x', variantId: p1.variantId, baseRev: 2 }], intent: '改写成短帖' });
  const b1 = gen.createBatch(p1.projectId, { requestId: 'merge-candidate-batch', previewHash: prev1.previewHash, targets: [{ channel: 'x', variantId: p1.variantId, baseRev: 2 }], intent: '改写成短帖' });
  await gen.processTasks({ limit: 5 });
  shortPosts.saveVariant(p1.variantId, { expectedRev: 2, body: '人工稿第二版。' });
  const overwrite = gen.previewApply(b1.tasks[0].taskId, { candidateRev: 1, expectedRev: 3, mergeStrategy: 'candidate' });
  assert.equal(overwrite.merged.body, VALID_BODY);
  assert.ok(overwrite.requiredAcknowledgements.some((item) => item.code === 'TARGET_CHANGED_OVERWRITE'));
  assert.equal(overwrite.canApply, true, JSON.stringify(overwrite.findings));
  const appliedOverwrite = gen.apply(b1.tasks[0].taskId, { requestId: 'merge-candidate-apply', candidateRev: 1, expectedRev: 3, mergeStrategy: 'candidate', mergeHash: overwrite.mergeHash, acknowledgements: overwrite.requiredAcknowledgements.map((item) => item.riskKey) });
  assert.equal(appliedOverwrite.rev, 4);
  assert.equal(shortPosts.getVariant(p1.variantId).revision.body, VALID_BODY);
  // 2) 对比后手动合并：用户提交自定义合并正文，不直接覆盖为原候选。
  const p2 = createProject('merge-manual');
  shortPosts.saveVariant(p2.variantId, { expectedRev: 1, body: '人工稿A。' });
  const prev2 = gen.preview(p2.projectId, { targets: [{ channel: 'x', variantId: p2.variantId, baseRev: 2 }], intent: '改写成短帖' });
  const b2 = gen.createBatch(p2.projectId, { requestId: 'merge-manual-batch', previewHash: prev2.previewHash, targets: [{ channel: 'x', variantId: p2.variantId, baseRev: 2 }], intent: '改写成短帖' });
  await gen.processTasks({ limit: 5 });
  shortPosts.saveVariant(p2.variantId, { expectedRev: 2, body: '人工稿B。' });
  const manualBody = `${QUOTE} 续费规则尚未公布，建议先确认。`;
  const manual = gen.previewApply(b2.tasks[0].taskId, { candidateRev: 1, expectedRev: 3, mergeStrategy: 'manual', body: manualBody });
  assert.equal(manual.merged.body, manualBody);
  assert.equal(manual.diff.mergeStrategy, 'manual');
  assert.ok(manual.requiredAcknowledgements.some((item) => item.code === 'TARGET_CHANGED_MANUAL_MERGE'));
  assert.equal(manual.canApply, true, JSON.stringify(manual.findings));
  const appliedManual = gen.apply(b2.tasks[0].taskId, { requestId: 'merge-manual-apply', candidateRev: 1, expectedRev: 3, mergeStrategy: 'manual', body: manualBody, mergeHash: manual.mergeHash, acknowledgements: manual.requiredAcknowledgements.map((item) => item.riskKey) });
  assert.equal(appliedManual.rev, 4);
  assert.equal(shortPosts.getVariant(p2.variantId).revision.body, manualBody);
  // 生成历史/单任务查询的“最终采用稿”必须来自 adoption.variant_id + adoption.rev 指向的不可变修订，而不是 AI 原始候选。
  const manualHistoryTask = gen.listProjectGenerations(p2.projectId).items.flatMap((batch) => batch.tasks).find((task) => task.id === b2.tasks[0].taskId);
  assert.equal(manualHistoryTask.adoption.finalBody, manualBody, '历史最终采用稿包含人工合并修改');
  assert.equal(manualHistoryTask.adoption.finalTopics.length, manual.merged.topics.length);
  assert.equal(manualHistoryTask.adoption.finalRevisionAvailable, true);
  assert.equal(manualHistoryTask.candidates.find((candidate) => candidate.state === 'applied').payload.body, VALID_BODY, 'AI 原始候选仍独立保留原文');
  assert.notEqual(manualHistoryTask.adoption.finalBody, manualHistoryTask.candidates.find((candidate) => candidate.state === 'applied').payload.body);
  assert.equal(gen.getGeneration(b2.tasks[0].taskId).adoption.finalBody, manualBody);
  // 前端：三操作明确可选，手动合并可编辑正文，apply 携带 mergeStrategy/body。
  const ui = fs.readFileSync(new URL('../public/src/views/short-post-generation.js', import.meta.url), 'utf8');
  for (const token of ['data-ai-remerge="current"', 'data-ai-remerge="candidate"', 'data-ai-remerge-manual', 'data-ai-manual-body', 'data-merge-strategy', 'mergeStrategy: strategy', 'applyPayload.body = state.manualBody ??', 'data-ai-manual-stale', 'state.applyPreviewStale = true', 'state.manualBody = target.value', 'applyButton.disabled = true', 'editingManual', "matches?.('[data-ai-manual-body]')"]) assert.ok(ui.includes(token), `前端缺少合并策略控件/提交：${token}`);
  for (const token of ['task.adoption?.finalBody', '最终采用稿', 'AI 原始候选', 'sp-ai-original-candidate']) assert.ok(ui.includes(token), `前端历史未区分最终采用稿与 AI 原始候选：${token}`);
});

test('5D 排队期间图片撤权：执行前最后核验终止任务、释放预留、不发送旧图片描述，要求重新预览', async (t) => {
  const { gen, library, shortPosts, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('precall-image');
  enable();
  const image = library.uploadAsset({ requestId: 'precall-image-upload', fileName: 'precall.png', base64: PNG, title: '待发送配图标题', rights: { status: 'authorized', channels: ['x'], attribution: '作者自有', validUntil: Date.now() + 86400000 } });
  shortPosts.saveVariant(variantId, { expectedRev: 1, images: [{ materialId: image.material.id, revision: 1, caption: '待发送图注', order: 0 }] });
  const input = { targets: [{ channel: 'x', variantId, baseRev: 2 }], intent: '用配图改写开头', imageMode: 'recommend' };
  const preview = gen.preview(projectId, input);
  assert.equal(preview.targets[0].imagePool.length, 1);
  const batch = gen.createBatch(projectId, { ...input, requestId: 'precall-image-batch', previewHash: preview.previewHash });
  const taskId = batch.tasks[0].taskId;
  assert.equal(gen.getGeneration(taskId).state, 'queued');
  // 任务仍在排队，撤销图片授权；之后才运行执行器。
  library.recordRights(image.material.id, { status: 'prohibited', channels: ['x'], attribution: '作者自有' });
  const afterRevoke = gen.preview(projectId, input);
  assert.equal(afterRevoke.targets[0].imagePool.length, 0);
  const run = await gen.processTasks({ limit: 1 });
  assert.equal(run.results[0].state, 'failed');
  assert.equal(run.results[0].preCall, true);
  assert.equal(run.results[0].errorCode, 'IMAGE_RIGHTS_CHANGED');
  assert.equal(state.calls.length, 0, '实际调用 models.complete() 前已终止，不发送旧图片描述');
  const task = gen.getGeneration(taskId);
  assert.equal(task.state, 'failed'); assert.equal(task.errorCode, 'IMAGE_RIGHTS_CHANGED');
  assert.equal(task.candidates.length, 0);
  assert.equal(task.callStartedAt, null, '未发出模型调用');
  assert.equal(task.usage.status, 'released', '释放未使用预算');
  assert.equal(gen.spent().calls, 0, '失败预检不计入已用调用次数');
  // 重新预览后按当前无图状态创建新批次可以正常生成。
  const fresh = gen.preview(projectId, input);
  assert.equal(fresh.targets[0].imagePool.length, 0);
  assert.equal(fresh.canGenerate, true);
  const freshBatch = gen.createBatch(projectId, { ...input, requestId: 'precall-image-fresh', previewHash: fresh.previewHash });
  await gen.processTasks({ limit: 1 });
  assert.equal(state.calls.length, 1);
  assert.equal(JSON.parse(state.calls[0].messages[1].content).input.imagePool.length, 0);
  assert.equal(gen.getGeneration(freshBatch.tasks[0].taskId).state, 'succeeded');
});

test('5D 服务商/模型/提示词身份纳入发送确认：切换服务商后旧预览、排队任务与重试都必须重新确认', async (t) => {
  const { gen, models, state, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('provider-switch');
  enable(); // provider=test, model=fake-shortpost-model
  const input = { targets: [{ channel: 'x', variantId, baseRev: 1 }], intent: '测试服务商切换' };
  const previewTest = gen.preview(projectId, input);
  assert.equal(previewTest.provider, 'test'); assert.equal(previewTest.model, 'fake-shortpost-model');
  assert.ok(previewTest.promptVersion && previewTest.promptHash, '预览返回提示词版本与哈希');
  // 场景1：任务排队期间切换服务商；执行前必须终止并释放预算，不能发给 other。
  const queued = gen.createBatch(projectId, { ...input, requestId: 'provider-queued', previewHash: previewTest.previewHash });
  const settingsAfterSwitch = gen.updateSettings({ provider: 'other' });
  assert.equal(settingsAfterSwitch.provider, 'other');
  const previewOther = gen.preview(projectId, input);
  assert.equal(previewOther.provider, 'other'); assert.equal(previewOther.model, 'other-shortpost-model');
  assert.notEqual(previewOther.previewHash, previewTest.previewHash, '切换服务商/模型后旧预览失效');
  assert.throws(() => gen.createBatch(projectId, { ...input, requestId: 'provider-stale-submit', previewHash: previewTest.previewHash }), (error) => error.status === 409 && error.code === 'PREVIEW_STALE');
  const run = await gen.processTasks({ limit: 1 });
  assert.equal(run.results[0].state, 'failed');
  assert.equal(run.results[0].preCall, true);
  assert.equal(run.results[0].errorCode, 'CONFIRMATION_CHANGED');
  assert.equal(state.calls.length, 0, '排队旧任务不得发送给新服务商');
  const queuedTask = gen.getGeneration(queued.tasks[0].taskId);
  assert.equal(queuedTask.state, 'failed'); assert.equal(queuedTask.usage.status, 'released');
  assert.equal(gen.spent().calls, 0);
  // 场景2：在新服务商下创建任务并取消，再切换回 test；重试必须识别服务商/模型身份变化。
  const previewOther2 = gen.preview(projectId, input);
  const otherBatch = gen.createBatch(projectId, { ...input, requestId: 'provider-other-batch', previewHash: previewOther2.previewHash });
  gen.cancelTask(otherBatch.tasks[0].taskId);
  gen.updateSettings({ provider: 'test' });
  assert.throws(() => gen.retryTask(otherBatch.tasks[0].taskId, { requestId: 'provider-retry-after-switch' }), (error) => error.status === 409 && error.code === 'RETRY_REQUIRES_PREVIEW' && error.changedFields.includes('provider') && error.changedFields.includes('model'));
  assert.equal(state.calls.length, 0, '服务商切换后的重试被拒，不调用任何模型');
  assert.equal(gen.listProjectGenerations(projectId).items.flatMap((batch) => batch.tasks).filter((task) => task.channel === 'x' && task.state === 'queued').length, 0);
  // 场景3：同一服务商下实际模型名变化同样使旧预览失效，必须重新预览。
  const previewBeforeModelChange = gen.preview(projectId, input);
  models.config.providers.test.model = 'fake-shortpost-model-v2';
  assert.throws(() => gen.createBatch(projectId, { ...input, requestId: 'provider-model-stale', previewHash: previewBeforeModelChange.previewHash }), (error) => error.status === 409 && error.code === 'PREVIEW_STALE');
  const previewNewModel = gen.preview(projectId, input);
  assert.equal(previewNewModel.model, 'fake-shortpost-model-v2');
  assert.ok(previewNewModel.previewHash !== previewBeforeModelChange.previewHash);
  const freshBatch = gen.createBatch(projectId, { ...input, requestId: 'provider-model-fresh', previewHash: previewNewModel.previewHash });
  await gen.processTasks({ limit: 1 });
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].provider, 'test');
  assert.equal(gen.getGeneration(freshBatch.tasks[0].taskId).state, 'succeeded');
  assert.equal(gen.getGeneration(freshBatch.tasks[0].taskId).model, 'fake-shortpost-model-v2');
});

test('5D 关闭生成开关立即停止后续领取与发送：释放未发送预算，正在执行的调用按原确认结算', async (t) => {
  let genRef;
  const { gen, shortPosts, state, createProject, enable } = setup(t, async (input, s) => {
    if (!s.disabledOnce && s.disableOnCall) { s.disabledOnce = true; s.disableOnCall(); }
    return validResponse(input);
  });
  genRef = gen;
  enable();
  const { projectId, variantId } = createProject('disable-mid-batch');
  const weibo = shortPosts.createVariant(projectId, { channel: 'weibo', requestId: 'disable-mid-weibo' }).variant;
  const targets = [{ channel: 'x', variantId, baseRev: 1 }, { channel: 'weibo', variantId: weibo.id, baseRev: 1 }];
  const preview = gen.preview(projectId, { targets, intent: '两版同时排队，第一版调用期间关闭开关' });
  assert.equal(preview.canGenerate, true, JSON.stringify(preview.blockers));
  const batch = gen.createBatch(projectId, { requestId: 'disable-mid-batch', previewHash: preview.previewHash, targets, intent: '两版同时排队，第一版调用期间关闭开关' });
  // 第一个模型调用进行中关闭开关。
  state.disableOnCall = () => genRef.updateSettings({ enabled: false });
  const run = await gen.processTasks({ limit: 5 });
  assert.equal(state.calls.length, 1, '关闭后不再领取或调用第二个渠道');
  const tasks = batch.tasks.map((task) => gen.getGeneration(task.taskId));
  const succeeded = tasks.filter((task) => task.state === 'succeeded');
  const cancelled = tasks.filter((task) => task.state === 'cancelled');
  assert.equal(succeeded.length, 1);
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].errorCode, 'MODEL_DISABLED');
  assert.equal(cancelled[0].candidates.length, 0);
  assert.equal(cancelled[0].callStartedAt, null, '未发送任务没有模型调用时间');
  assert.equal(cancelled[0].usage.status, 'released', '未发送任务释放预算预留');
  assert.equal(succeeded[0].usage.status, 'settled');
  assert.equal(gen.spent().calls, 1, '已关闭后仅已发出的那次调用计入用量');
  assert.equal(gen.settings().enabled, false);
  // 重新开启后创建一批，再直接关闭：updateSettings 立即取消排队任务并释放预留，processTasks 不再领取。
  enable();
  const input2 = { targets: [{ channel: 'x', variantId, baseRev: 1 }], intent: '重新开启后创建，再直接关闭' };
  const p2 = gen.preview(projectId, input2);
  const b2 = gen.createBatch(projectId, { ...input2, requestId: 'disable-direct-batch', previewHash: p2.previewHash });
  gen.updateSettings({ enabled: false });
  const queuedAfterDisable = gen.getGeneration(b2.tasks[0].taskId);
  assert.equal(queuedAfterDisable.state, 'cancelled');
  assert.equal(queuedAfterDisable.errorCode, 'MODEL_DISABLED');
  assert.equal(queuedAfterDisable.usage.status, 'released');
  const noRun = await gen.processTasks({ limit: 2 });
  assert.equal(noRun.processed, 0); assert.equal(noRun.reason, 'MODEL_DISABLED');
  assert.equal(state.calls.length, 1, '关闭状态下执行器不产生新模型调用');
  assert.equal(gen.spent().calls, 1);
});

test('5D 异步前端防护：确认生成锁定与幂等请求 ID、手动合并编辑序号丢弃迟到响应', async (t) => {
  const ui = fs.readFileSync(new URL('../public/src/views/short-post-generation.js', import.meta.url), 'utf8');
  for (const token of ['generateBusy', 'generateRequestId', 'state.generateRequestId = crypto.randomUUID()', 'button.disabled = true; button.textContent = \'正在创建任务…\'', 'requestId });', 'state.generateRequestId = null', 'state.manualEditSeq += 1', 'const seqAtSend = state.manualEditSeq;', 'state.manualEditSeq !== seqAtSend', '已丢弃旧预览']) assert.ok(ui.includes(token), `前端缺少异步防护：${token}`);
  // 确认生成先锁定再 await，且同一预览复用已保存 requestId，成功后才清空。
  const generateStart = ui.indexOf("if (Object.hasOwn(d, 'aiGenerate'))");
  const generateEnd = ui.indexOf("if (Object.hasOwn(d, 'aiRefresh'))", generateStart);
  const generateBranch = ui.slice(generateStart, generateEnd);
  assert.ok(generateBranch.indexOf('state.generateBusy = true; button.disabled = true') < generateBranch.indexOf('await post('), '点击后先禁用按钮再提交');
  assert.ok(generateBranch.indexOf('if (!state.generateRequestId) state.generateRequestId = crypto.randomUUID()') < generateBranch.indexOf('await post('), '提交前生成/复用幂等请求 ID');
  assert.ok(generateBranch.includes('requestId })'), '提交复用同一个 requestId');
  assert.ok(generateBranch.indexOf('state.generateRequestId = null') > generateBranch.indexOf('await post('), '仅成功返回后清空请求 ID，超时重试仍复用');
  // 手动合并迟到响应：seq 检查必须发生在赋值 applyPreview 之前。
  const guardIndex = ui.indexOf('if (isManual && state.manualEditSeq !== seqAtSend)');
  const assignIndex = ui.indexOf('state.applyPreview = result; state.applyTaskId = taskId;');
  assert.ok(guardIndex > 0 && assignIndex > guardIndex, '迟到响应须先校验编辑序号，再更新预览');
  // 重新预览时记录发送时序号；编辑会先递增序号并置旧预览失效。
  assert.ok(ui.indexOf('state.manualEditSeq += 1;') < ui.indexOf('state.manualEditSeq !== seqAtSend') || ui.indexOf('const seqAtSend = state.manualEditSeq;') > 0);
});

test('5D 多平台候选连续采用：采用一个渠道后后端历史仍保留其他待采用候选与已采用状态', async (t) => {
  const { gen, shortPosts, createProject, enable } = setup(t, async (input) => validResponse(input));
  const { projectId, variantId } = createProject('history-multi');
  enable();
  const weibo = shortPosts.createVariant(projectId, { channel: 'weibo', requestId: 'history-multi-weibo' }).variant;
  const targets = [{ channel: 'x', variantId, baseRev: 1 }, { channel: 'weibo', variantId: weibo.id, baseRev: 1 }];
  const preview = gen.preview(projectId, { targets, intent: '一次生成两个平台，先采用一个再处理另一个' });
  const batch = gen.createBatch(projectId, { requestId: 'history-multi-batch', previewHash: preview.previewHash, targets, intent: '一次生成两个平台，先采用一个再处理另一个' });
  await gen.processTasks({ limit: 5 });
  const listedBefore = gen.listProjectGenerations(projectId).items;
  assert.equal(listedBefore.length, 1);
  assert.equal(listedBefore[0].tasks.length, 2);
  assert.ok(listedBefore[0].tasks.every((task) => task.candidates.some((candidate) => candidate.state === 'pending')));
  // 先采用 X；微博候选必须仍待采用，历史接口完整返回两者状态。
  const xTask = batch.tasks.find((task) => task.channel === 'x'); const wTask = batch.tasks.find((task) => task.channel === 'weibo');
  const xPreview = gen.previewApply(xTask.taskId, { candidateRev: 1, expectedRev: 1 });
  gen.apply(xTask.taskId, { requestId: 'history-multi-apply-x', candidateRev: 1, expectedRev: 1, mergeHash: xPreview.mergeHash, acknowledgements: xPreview.requiredAcknowledgements.map((item) => item.riskKey) });
  const listedAfter = gen.listProjectGenerations(projectId).items;
  const tasksAfter = listedAfter[0].tasks;
  const xAfter = tasksAfter.find((task) => task.id === xTask.taskId);
  const wAfter = tasksAfter.find((task) => task.id === wTask.taskId);
  assert.equal(xAfter.adoption.rev, 2);
  assert.equal(xAfter.adoption.variant_id, variantId);
  assert.equal(xAfter.candidates.find((candidate) => candidate.candidateRev === 1).state, 'applied');
  assert.equal(wAfter.adoption, null);
  assert.equal(wAfter.candidates.find((candidate) => candidate.candidateRev === 1).state, 'pending', '采用一个平台后，其他平台候选仍待采用');
  assert.equal(shortPosts.getVariant(weibo.id).currentRev, 1, '其他平台渠道稿保持原修订');
  // 再采用微博候选。
  const wPreview = gen.previewApply(wTask.taskId, { candidateRev: 1, expectedRev: 1 });
  gen.apply(wTask.taskId, { requestId: 'history-multi-apply-w', candidateRev: 1, expectedRev: 1, mergeHash: wPreview.mergeHash, acknowledgements: wPreview.requiredAcknowledgements.map((item) => item.riskKey) });
  const finalTasks = gen.listProjectGenerations(projectId).items[0].tasks;
  assert.equal(finalTasks.find((task) => task.id === wTask.taskId).adoption.rev, 2);
  assert.equal(shortPosts.getVariant(weibo.id).currentRev, 2);
  const ui = fs.readFileSync(new URL('../public/src/views/short-post-generation.js', import.meta.url), 'utf8');
  // 重开/刷新恢复历史：openPanel 调用历史接口；采用后不关闭、不清空其他候选；展示已采用/待采用与历史入口。
  for (const token of ['/generations`', 'state.history = Array.isArray(result.items)', 'await loadHistory(ctx.projectId)', 'data-ai-open-variant', 'data-ai-history', 'data-ai-new', '待采用', '已采用 → rev', 'pendingCount', 'appliedCount', '查看生成历史']) assert.ok(ui.includes(token), `前端缺少多平台历史/候选恢复：${token}`);
  const applyStart = ui.indexOf("if (d.aiApply) {");
  const applyEnd = ui.indexOf("} catch (error)", applyStart);
  const applyBranch = ui.slice(applyStart, applyEnd);
  assert.ok(applyBranch.includes('await loadHistory(projectIdForHistory);'), '采用后刷新批次历史，保留其他候选');
  assert.ok(!applyBranch.includes('state.open = false'), '采用一个平台后不得关闭面板');
  assert.ok(!applyBranch.includes('state.tasks = []'), '采用一个平台后不得清空其他平台候选');
  assert.ok(applyBranch.indexOf('await loadHistory(projectIdForHistory);') < applyBranch.indexOf('await onApplied(result.variantId);'));
  // 所有合并策略共用 mergeRequestSeq：多次请求递增，迟到旧响应按序号丢弃。
  assert.ok(ui.includes('mergeRequestSeq: 0'));
  assert.ok((ui.match(/const mergeSeq = \+\+state\.mergeRequestSeq;/g) || []).length >= 2, '重合并与候选预览均使用统一请求序号');
  assert.ok((ui.match(/if \(mergeSeq !== state\.mergeRequestSeq\) return;/g) || []).length >= 2, '旧合并响应必须在更新预览前被丢弃');
  const guardIdx = ui.indexOf('if (mergeSeq !== state.mergeRequestSeq) return;');
  const firstAssign = ui.indexOf('state.applyPreview = result;', guardIdx);
  assert.ok(guardIdx > 0 && firstAssign > guardIdx, 'mergeRequestSeq 校验必须先于 applyPreview 赋值');
});

test('5D 第六轮防护：历史打开渠道稿走保存守卫；合并请求序号在点击后首个异步操作前分配；最终采用稿取实际修订', async (t) => {
  const ui = fs.readFileSync(new URL('../public/src/views/short-post-generation.js', import.meta.url), 'utf8');
  const shortUi = fs.readFileSync(new URL('../public/src/views/short-posts.js', import.meta.url), 'utf8');
  // 1) 打开历史渠道稿必须先 ensureSaved，保存失败/冲突不得调用 onApplied。
  const openIdx = ui.indexOf('if (d.aiOpenVariant) {');
  const openEnd = ui.indexOf('\n', openIdx);
  const openBranch = ui.slice(openIdx, openEnd);
  assert.ok(openBranch.includes('if (!(await ensureSaved())) return;'), '打开历史渠道稿前必须调用保存守卫');
  assert.ok(openBranch.indexOf('if (!(await ensureSaved())) return;') < openBranch.indexOf('await onApplied('), '必须先保存再切换渠道稿');
  const onAppliedLine = shortUi.slice(shortUi.indexOf('onApplied:'), shortUi.indexOf('onApplied:') + 220);
  assert.ok(onAppliedLine.includes('if (!(await ensureSaved())) return false;'), 'onApplied 回调自身也遵循统一保存守卫');
  // 2) 合并策略请求序号：用户点击后、ensureSaved 和查询目标修订之前立即分配；所有前置/网络返回后校验。
  const remergeStart = ui.indexOf("if (d.aiRemerge || Object.hasOwn(d, 'aiRemergeManual')) {");
  const remergeEnd = ui.indexOf("if (d.aiPreviewApply) {", remergeStart);
  const remergeBranch = ui.slice(remergeStart, remergeEnd);
  const remergeSeqIdx = remergeBranch.indexOf('const mergeSeq = ++state.mergeRequestSeq;');
  assert.ok(remergeSeqIdx >= 0, '合并策略分支必须分配 mergeRequestSeq');
  assert.ok(remergeSeqIdx < remergeBranch.indexOf('await ensureSaved()'), 'mergeSeq 必须在保存守卫 await 之前分配');
  assert.ok(remergeSeqIdx < remergeBranch.indexOf("await api('short-posts/variants/'"), 'mergeSeq 必须在目标稿修订查询之前分配');
  assert.ok((remergeBranch.match(/if \(mergeSeq !== state\.mergeRequestSeq\) return;/g) || []).length >= 3, '保存、查询、预览返回后均须校验序号');
  assert.ok(remergeBranch.lastIndexOf('if (mergeSeq !== state.mergeRequestSeq) return;') < remergeBranch.indexOf('state.applyPreview = result;'), '最终赋值前必须校验序号');
  const previewStart = ui.indexOf("if (d.aiPreviewApply) {");
  const previewEnd = ui.indexOf('if (d.aiDiscard)', previewStart);
  const previewBranch = ui.slice(previewStart, previewEnd);
  const previewSeqIdx = previewBranch.indexOf('const mergeSeq = ++state.mergeRequestSeq;');
  assert.ok(previewSeqIdx >= 0 && previewSeqIdx < previewBranch.indexOf('await ensureSaved()'), '候选首次预览同样在点击后立即分配序号');
  assert.ok(previewSeqIdx < previewBranch.indexOf("await api('short-posts/variants/'"));
  assert.ok((previewBranch.match(/if \(mergeSeq !== state\.mergeRequestSeq\) return;/g) || []).length >= 3);
  // 3) 历史已采用正文读取 adoption.finalBody（后端由 variant_id+rev 查不可变修订），并分别标注最终稿与 AI 原始候选。
  assert.ok(ui.includes('const finalBody = task.adoption?.finalBody ?? applied?.payload?.body ?? \'\';'));
  assert.ok(ui.includes('最终采用稿（rev '));
  assert.ok(ui.includes('AI 原始候选'));
});
