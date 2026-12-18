import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { AiJobManager } from '../server/platform/jobs/ai-job-manager.mjs';
import { jobFailureContext } from '../server/platform/jobs/job-failure-context.mjs';
import { evaluateFinalTitleGate, titleLintArtifactName } from '../server/features/articles/application/article-title-gate.mjs';
import { mergeConfiguredGateIssues } from '../server/platform/skills/configuration.mjs';
import { classifyPipelineFailure, createPipelineFailure, PIPELINE_NEXT_ACTIONS } from '../server/shared/domain/pipeline-failure.mjs';

test('共享最终标题门禁：生成/复审/确认使用同一账号策略并记录策略哈希', () => {
  const account = { name: '测试号', editorialPlaybook: { titleStrategy: { maxChars: 24, avoid: ['震惊'] } } };
  const ok = evaluateFinalTitleGate({ article: '# 一个正常标题\n\n正文', accountContext: account });
  assert.equal(ok.title, '一个正常标题');
  assert.equal(ok.issue, null);
  assert.equal(ok.titleLint.pass, true);
  assert.match(ok.titleLint.policy.contentHash, /^[a-f0-9]{64}$/);
  const bad = evaluateFinalTitleGate({ article: '# 震惊！这个标题不合规\n\n正文', accountContext: account });
  assert.equal(bad.titleLint.pass, false);
  assert.equal(bad.issue.type, 'title');
  assert.match(bad.issue.message, /禁用表达/);
  assert.ok(bad.titleLint.selectedBlockers.some((item) => item.code === 'TITLE_AVOID_TERM'));
  assert.equal(titleLintArtifactName('daily-final'), '02-title-lint.json');
  assert.equal(titleLintArtifactName('daily-draft'), '02-title-lint.json');
  assert.equal(titleLintArtifactName('final'), '03-title-lint.json');
});

test('配置门禁失败合并为待审问题而不是清空 quality 或抛异常', () => {
  const quality = { pass: true, issues: [{ message: '内容问题' }] };
  const merged = mergeConfiguredGateIssues(quality, { pass: false, issues: [{ message: '缺少作者亲历来源' }], warnings: ['字数警告'] });
  assert.equal(quality.pass, true, '不得原地修改旧 quality');
  assert.equal(merged.pass, false);
  assert.deepEqual(merged.issues.map((item) => item.message), ['内容问题', '缺少作者亲历来源']);
  assert.equal(merged.configuredGate.pass, false);
  assert.deepEqual(merged.configuredGate.warnings, ['字数警告']);
  assert.equal(mergeConfiguredGateIssues(quality, { pass: true, issues: [], warnings: [] }), quality);
});

test('失败原因统一分类为 reasonCode/stage/retryable/nextAction/attempts', () => {
  const cases = [
    ['必须先完成编辑会并锁定 article-brief.md', 'BRIEF_NOT_READY', 'complete_editorial', false],
    ['文章事实门禁未通过：缺少已核实来源', 'FACTS_UNVERIFIED', 'supplement_materials', false],
    ['标题策略校验未通过：超过上限', 'TITLE_GATE_FAILED', 'edit_title', false],
    ['模型返回的 JSON 格式错误', 'MODEL_OUTPUT_INVALID', 'rerun_job', true],
    ['HTTP 503 Service Unavailable', 'PROVIDER_TRANSIENT', 'retry_job', true],
    ['其他未知异常', 'JOB_FAILED', 'inspect_artifacts', false],
  ];
  for (const [message, reasonCode, nextAction, retryable] of cases) {
    const failure = classifyPipelineFailure(new Error(message), { stage: 'article-pipeline', artifactPath: '/tmp/article' });
    assert.equal(failure.reasonCode, reasonCode, message);
    assert.equal(failure.nextAction, nextAction, message);
    assert.equal(failure.retryable, retryable, message);
    assert.equal(failure.stage, 'article-pipeline');
    assert.equal(failure.artifactPath, '/tmp/article');
    assert.equal(typeof failure.attempts, 'object');
    assert.ok(PIPELINE_NEXT_ACTIONS.includes(failure.nextAction));
  }
  const explicit = createPipelineFailure({ reasonCode: 'TITLE_GATE_FAILED', stage: 'title-lock', retryable: false, nextAction: 'edit_title', artifactPath: '/x', documentId: 7, attempts: { titleRetry: 1 }, message: '标题不合规' });
  const carried = classifyPipelineFailure(Object.assign(new Error('标题不合规'), { failure: explicit }), { stage: 'ignored', artifactPath: '/ignored' });
  assert.equal(carried.reasonCode, 'TITLE_GATE_FAILED');
  assert.equal(carried.documentId, 7);
  assert.equal(carried.attempts.titleRetry, 1);
  assert.equal(carried.artifactPath, '/x');
});

test('AI 任务失败时持久化结构化 failure，成功任务清空旧 failure', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-failure-'));
  const store = new Store(path.join(root, 'jobs.db'));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const batch = store.createBatch({ date: '2026-12-17', title: '失败恢复测试' });
  const gateway = { config: { defaultProvider: 'test' }, resolve() {} };
  const handlers = new Map([
    ['article', async () => { const error = new Error('必须先完成编辑会并锁定 article-brief.md'); error.attempts = { bodyRepairs: 2, titleRetries: 1, formatRetries: 3 }; throw error; }],
    ['daily', async () => ({ ok: true })],
  ]);
  const manager = new AiJobManager(store, gateway, { aiJobs: { maxConcurrent: 1 }, rsshub: { maxAgeHours: 168 }, workspaceRoot: root }, { handlers, batchLevelTypes: new Set(['daily']), failureContext: (job) => jobFailureContext({ store, job, config: { workspaceRoot: root } }) });
  const job = manager.start({ batchId: batch.id, type: 'article', provider: 'test' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const failed = store.getAiRun(job.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure.reasonCode, 'BRIEF_NOT_READY');
  assert.equal(failed.failure.nextAction, 'complete_editorial');
  assert.equal(failed.failure.retryable, false);
  assert.equal(failed.failure.stage, 'article-pipeline');
  assert.equal(typeof failed.failure.artifactPath, 'string');
  assert.deepEqual(failed.failure.attempts, { bodyRepairs: 2, titleRetries: 1, formatRetries: 3 });
  assert.equal(JSON.parse(failed.failure_json).reasonCode, 'BRIEF_NOT_READY');
  assert.equal(manager.get(job.id).failure.reasonCode, 'BRIEF_NOT_READY');

  const okJob = manager.start({ batchId: batch.id, type: 'daily', provider: 'test' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const done = store.getAiRun(okJob.id);
  assert.equal(done.status, 'completed');
  assert.equal(done.failure, null);
  assert.equal(done.failure_json, '{}');
});

test('正文返修、标题重选、格式重试计数在管线中实际累加', () => {
  const article = fs.readFileSync(new URL('../server/features/articles/application/article-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(article, /attempts\.bodyRepairs = Number\(attempts\.bodyRepairs \|\| 0\) \+ 1/);
  assert.match(article, /attempts\.titleRetries = Number\(attempts\.titleRetries \|\| 0\) \+ 1/);
  assert.match(article, /attempts\.lengthAdjustments = Number\(attempts\.lengthAdjustments \|\| 0\) \+ 1/);
  const daily = fs.readFileSync(new URL('../server/features/articles/llm/daily-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(daily, /attempts\.bodyRepairs=Number\(attempts\.bodyRepairs\|\|0\)\+1/);
  const tutorial = fs.readFileSync(new URL('../server/features/articles/llm/tutorial-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(tutorial, /attempts\.bodyRepairs=Number\(attempts\.bodyRepairs\|\|0\)\+1/);
  assert.match(tutorial, /attempts\.formatRetries=Number\(attempts\.formatRetries\|\|0\)\+1/);
  const handlers = fs.readFileSync(new URL('../server/features/batches/application/ai-job-handlers.mjs', import.meta.url), 'utf8');
  assert.match(handlers, /const attempts = \{ bodyRepairs: 0, titleRetries: 0, formatRetries: 0 \}/);
  assert.match(handlers, /error\.attempts = \{ \.\.\.attempts/);
});

test('前端恢复助手区分可重试与需人工处理的动作', async () => {
  const { recoverySummary, jobFailureMessage, jobRetryable } = await import('../public/src/core/job-recovery.js');
  const materials = { error: '缺少来源', failure: { reasonCode: 'FACTS_UNVERIFIED', nextAction: 'supplement_materials', retryable: false } };
  assert.equal(jobRetryable(materials), false);
  assert.match(jobFailureMessage(materials), /补充来源或材料/);
  assert.match(jobFailureMessage(materials), /无需直接重跑/);
  const transient = { error: 'HTTP 503', failure: { reasonCode: 'PROVIDER_TRANSIENT', nextAction: 'retry_job', retryable: true } };
  assert.equal(jobRetryable(transient), true);
  assert.match(recoverySummary(transient), /重试任务/);
  assert.equal(jobRetryable({ error: 'legacy error' }), true);
});

test('重新审核路径复用共享标题门禁，并写回与文档类型一致的 lint 产物', async () => {
  const source = fs.readFileSync(new URL('../server/features/articles/application/article-pipeline.mjs', import.meta.url), 'utf8');
  const review = source.slice(source.indexOf('export async function runArticleReview'));
  assert.match(review, /evaluateDocumentTitleGate\(\{ store, document: \{ \.\.\.document, content: article \}, workspaceRoot/);
  assert.match(review, /await aiReviewGate[\s\S]*assertReviewVersion\(store.getDocument[\s\S]*writeFile\(evidencePath/);
  assert.match(review, /store.saveDocument\(\{[\s\S]*expectedDocument: document/);
  assert.match(review, /titleGate\.issue/);
  assert.match(review, /reviewTitleLintName/);
  assert.match(review, /\['标题策略校验', reviewTitleLintName, titleGate\.titleLint\]/);
  assert.match(review, /documentKind\.startsWith\('daily-'\) \? path\.join\(batchArticlesDir\(workspaceRoot, batch\), 'daily'\)/);
});
