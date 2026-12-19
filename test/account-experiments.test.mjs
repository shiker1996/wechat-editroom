import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAccountBaseline, buildAccountExperimentSuggestions, computeAccountBaseline, distributionPoolOf, learningPolicyOf, selectObservationWindow,
} from '../server/features/content-feedback/domain/account-experiments.mjs';
import { buildContentFeedbackSnapshot } from '../server/features/content-feedback/domain/wechat-content-feedback.mjs';
import { resolveEditorialPlaybook } from '../server/shared/domain/editorial-playbook.mjs';
import { Store } from '../server/platform/core/store.mjs';

test('账号基线使用本账号样本的描述统计，缺失指标保持 null 而非 0', () => {
  const baseline = computeAccountBaseline([
    { reads: 100, follows_after_read: 1, shares: 2 },
    { reads: 200, follows_after_read: 2 },
    { reads: 300, follows_after_read: 6, shares: 6 },
    { reads: 100000, follows_after_read: 500 },
  ], { minSample: 8 });
  assert.equal(baseline.sample_count, 4);
  assert.equal(baseline.confidence, 'insufficient');
  assert.equal(baseline.reads_median, 250);
  assert.ok(baseline.reads_p90 > baseline.reads_median);
  assert.ok(baseline.follows_per_thousand_reads_median > 0);
  assert.equal(baseline.available_metrics.exposure, false);
  assert.equal(baseline.available_metrics.completion_rate, false);
  assert.match(baseline.metric_note, /不是平台算法或因果结论/);
  assert.deepEqual(learningPolicyOf(resolveEditorialPlaybook({})), { minSample: 8, explorationShare: 0.2, windowSize: 30 });
});

test('样本不足时实验建议保持待验证，不自动调整权重', () => {
  const baseline = computeAccountBaseline([{ reads: 100 }, { reads: 200 }], { minSample: 8 });
  const suggestions = buildAccountExperimentSuggestions({
    titleSignals: [{ id: 'result_number', label: '结果 / 数字承诺', sample_count: 3, avg_reads: 150, confidence: 'medium' }],
    topicSignals: [{ label: '开发者工具', sample_count: 2, avg_reads: 120, confidence: 'low' }],
    baseline, minSample: 8,
  });
  assert.equal(suggestions.min_sample, 8);
  assert.ok(suggestions.suggestions.length >= 2);
  for (const item of suggestions.suggestions.filter((x) => x.variable === 'title')) {
    assert.equal(item.status, 'insufficient_sample');
    assert.equal(item.adoption, 'proposal-only');
    assert.match(item.next_step, /保持当前策略不变/);
    assert.equal(item.evidence.follows_per_thousand_reads, null);
  }
  assert.match(suggestions.note, /不证明因果/);
});

test('达到最小样本量的信号只生成可确认实验，不改变任何配置', () => {
  const baseline = computeAccountBaseline(Array.from({ length: 10 }, (_, index) => ({ reads: 100 + index * 10 })), { minSample: 8 });
  assert.equal(baseline.confidence, 'sufficient');
  const suggestions = buildAccountExperimentSuggestions({
    titleSignals: [{ id: 'result_number', label: '结果 / 数字承诺', sample_count: 10, avg_reads: 500, follows_per_thousand_reads: 5, confidence: 'high' }],
    baseline, minSample: 8, explorationShare: 0.2,
  });
  const title = suggestions.suggestions.find((item) => item.variable === 'title');
  assert.equal(title.status, 'ready_for_confirmation');
  assert.equal(title.adoption, 'proposal-only');
  assert.match(title.next_step, /经作者确认后/);
  assert.equal(suggestions.exploration_share, 0.2);
});

test('反馈快照包含账号基线与实验建议，并按账号 Playbook 的复盘参数运行', () => {
  const feature = (reads) => ({
    title_fulfillment: { status: 'likely_fulfilled' },
    evidence: { asset_count: 1, asset_types: ['screenshot'] },
    markers: { has_result: true, has_failure: true, has_limits: true },
    opening_problem: { detected: true },
    heading_count: 3,
    structure: { list_item_count: 1, image_count: 1 },
  });
  const rows = Array.from({ length: 10 }, (_, index) => ({
    metric_id: index + 1, import_batch_id: 1, metric_title: 'PDF 工具：3 步转 Markdown',
    published_date: `2026-08-${String(index + 1).padStart(2, '0')}`, reads: 100 * (index + 1), follows_after_read: index + 1,
    title: 'PDF 工具：3 步转 Markdown', topic_tags: ['开发者工具'], title_structure: '结果 / 数字承诺', content_status: 'ok',
    features: feature(), evidence_assets: [{ asset_type: 'screenshot' }],
  }));
  const accountContext = { name: '工具号', editorialPlaybook: { learning: { minSample: 6, explorationShare: 0.3, windowSize: 20 } } };
  const snapshot = buildContentFeedbackSnapshot(rows, { review: {}, accountContext });
  assert.equal(snapshot.account_scope.name, '工具号');
  assert.equal(snapshot.account_baseline.overall.sample_count, 10);
  assert.equal(snapshot.account_baseline.overall.confidence, 'sufficient');
  assert.equal(snapshot.account_baseline.overall.reads_median, 550);
  assert.equal(snapshot.account_baseline.window_size, 20);
  assert.equal(snapshot.account_baseline.window.included_count, 10);
  assert.equal(snapshot.account_baseline.pools['未标记'].sample_count, 10);
  assert.equal(snapshot.experiment_suggestions.min_sample, 6);
  assert.equal(snapshot.experiment_suggestions.exploration_share, 0.3);
  assert.ok(snapshot.experiment_suggestions.suggestions.length >= 1);
  assert.ok(snapshot.experiment_suggestions.suggestions.every((item) => item.adoption === 'proposal-only'));
  assert.ok(snapshot.experiment_suggestions.suggestions.every((item) => item.pool === '未标记'));
});

test('缺失或非数值指标不按 0 参与统计，置信度按有效阅读样本计算', () => {
  const baseline = computeAccountBaseline([
    { reads: null, shares: null, follows_after_read: null },
    { reads: '', shares: '', follows_after_read: '' },
    { reads: 100, shares: null },
    { reads: 300, follows_after_read: null },
  ], { minSample: 3 });
  assert.equal(baseline.sample_count, 4);
  assert.equal(baseline.reads_sample_count, 2);
  assert.equal(baseline.reads_median, 200);
  assert.equal(baseline.reads_p90, 280);
  assert.equal(baseline.follows_per_thousand_reads_median, null);
  assert.equal(baseline.shares_per_thousand_reads_median, null);
  assert.equal(baseline.confidence, 'insufficient');
  assert.equal(baseline.available_metrics.reads, true);
  assert.equal(baseline.available_metrics.follow_rate, false);
  assert.equal(baseline.available_metrics.share_rate, false);
  assert.equal(baseline.available_metrics.completion_rate, false);
});

test('分布池映射：显式 lane 才归推荐池，notified=false 仅归未通知', () => {
  assert.equal(distributionPoolOf({ distribution_lane: '通知池' }), '通知池');
  assert.equal(distributionPoolOf({ distributionLane: '推荐' }), '推荐池');
  assert.equal(distributionPoolOf({ notified: 1 }), '通知池');
  assert.equal(distributionPoolOf({ notified: 0 }), '未通知');
  assert.equal(distributionPoolOf({ notified: false }), '未通知');
  assert.equal(distributionPoolOf({ notified: 0, distribution_lane: '推荐池' }), '推荐池');
  assert.equal(distributionPoolOf({}), '未标记');
  assert.equal(distributionPoolOf({ notified: null }), '未标记');
});

test('基线只取最近 windowSize 篇并按分发池分开计算，推荐池与通知池不混算', () => {
  const makeItem = (id, date, reads, notified) => ({ metric_id: id, published_date: date, reads, follows_after_read: Math.round(reads / 100), notified });
  const items = [
    makeItem(1, '2026-08-01', 100000, 0),
    makeItem(2, '2026-08-02', 1000, 0),
    makeItem(3, '2026-08-03', 200, 0),
    makeItem(4, '2026-08-04', 300, 0),
    makeItem(5, '2026-08-05', 10000, 1),
    makeItem(6, '2026-08-06', 11000, 1),
    makeItem(7, '2026-08-07', 12000, 1),
    makeItem(8, '2026-08-08', 13000, 1),
  ];
  const ordered = selectObservationWindow(items, 4);
  assert.deepEqual(ordered.map((item) => item.metric_id), [8, 7, 6, 5]);
  const baseline = buildAccountBaseline(items, { windowSize: 4, minSample: 3, accountName: '测试号' });
  assert.equal(baseline.account_name, '测试号');
  assert.equal(baseline.window_size, 4);
  assert.equal(baseline.window.total_candidates, 8);
  assert.equal(baseline.window.included_count, 4);
  assert.equal(baseline.window.truncated, true);
  assert.equal(baseline.window.start_date, '2026-08-05');
  assert.equal(baseline.window.end_date, '2026-08-08');
  assert.equal(baseline.overall.sample_count, 4);
  assert.equal(Object.keys(baseline.pools).join(','), '通知池');
  assert.equal(baseline.pools['通知池'].sample_count, 4);
  assert.equal(baseline.pools['通知池'].reads_median, 11500);
  assert.equal(baseline.overall.reads_median, 11500);
  const baseline2 = buildAccountBaseline(items.slice(0, 4), { windowSize: 4, minSample: 3 });
  assert.equal(baseline2.pools['未通知'].sample_count, 4);
  assert.equal(baseline2.pools['推荐池'], undefined);
  assert.equal(baseline2.pools['未通知'].reads_median, 650);
  assert.equal(baseline2.overall.reads_median, 650);
  assert.equal(baseline2.pools['通知池'], undefined);
  const explicitRecommendation = buildAccountBaseline(items.slice(0, 4).map((item) => ({ ...item, distribution_lane: '推荐池' })), { windowSize: 4, minSample: 3 });
  assert.equal(explicitRecommendation.pools['推荐池'].sample_count, 4);
  assert.equal(explicitRecommendation.pools['未通知'], undefined);
});

test('实验建议按池生成并保留 pool，不把两池样本混成一条建议', () => {
  const feature = { title_fulfillment: { status: 'likely_fulfilled' }, evidence: { asset_count: 1 }, markers: { has_result: true }, opening_problem: { detected: true }, heading_count: 3, structure: { list_item_count: 1 } };
  const rows = Array.from({ length: 12 }, (_, index) => ({
    metric_id: index + 1, import_batch_id: 1, metric_title: 'PDF 工具：3 步转 Markdown',
    published_date: `2026-08-${String(index + 1).padStart(2, '0')}`, reads: 100 * (index + 1), follows_after_read: index + 1,
    notified: index < 6 ? 0 : 1, content_status: 'ok', features: feature, evidence_assets: [{ asset_type: 'screenshot' }],
  }));
  const snapshot = buildContentFeedbackSnapshot(rows, { review: {}, accountContext: { name: '工具号', editorialPlaybook: { learning: { minSample: 6, windowSize: 30 } } } });
  const pools = new Set(snapshot.experiment_suggestions.suggestions.map((item) => item.pool));
  assert.ok(pools.size >= 2);
  assert.ok([...pools].every((pool) => ['推荐池', '通知池', '未通知', '未标记'].includes(pool)));
  assert.ok(snapshot.experiment_suggestions.suggestions.some((item) => item.pool === '未通知'));
  assert.ok(snapshot.experiment_suggestions.suggestions.some((item) => item.pool === '通知池'));
  assert.notEqual(snapshot.experiment_suggestions.suggestions.find((item) => item.pool === '未通知')?.id,
    snapshot.experiment_suggestions.suggestions.find((item) => item.pool === '通知池')?.id);
  const poolNames = new Set(snapshot.experiment_suggestions.suggestions.map((item) => item.pool));
  assert.equal(poolNames.has('推荐池'), false);
});

test('反馈快照新字段可持久化并完整回读，v49 迁移可修复缺列旧库', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-snapshot-persist-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, 'workbench.db');
  const store = new Store(dbPath);
  const snapshot = buildContentFeedbackSnapshot([], { review: {}, accountContext: { name: '工具号' } });
  snapshot.account_scope = { name: '工具号', isolation: 'workspace' };
  snapshot.account_baseline = { schema_version: 2, account_name: '工具号', window_size: 30, window: { included_count: 2 }, overall: { sample_count: 2, confidence: 'insufficient', reads_median: 150 }, pools: { 推荐池: { sample_count: 2, reads_median: 150 } } };
  snapshot.experiment_suggestions = { min_sample: 8, exploration_share: 0.2, suggestions: [{ id: '推荐池:title:result', pool: '推荐池', status: 'insufficient_sample' }] };
  const saved = store.saveContentFeedbackSnapshot(snapshot);
  assert.deepEqual(saved.account_scope, snapshot.account_scope);
  assert.deepEqual(saved.account_baseline, snapshot.account_baseline);
  assert.deepEqual(saved.experiment_suggestions, snapshot.experiment_suggestions);
  const latest = store.getLatestContentFeedbackSnapshot();
  assert.deepEqual(latest.account_baseline.pools['推荐池'], { sample_count: 2, reads_median: 150 });
  assert.equal(latest.experiment_suggestions.min_sample, 8);
  assert.equal(latest.experiment_suggestions.suggestions[0].pool, '推荐池');
  store.close();

  // 模拟 v48 旧库：去掉新增列和版本记录后重新打开，应自动迁移并补回列。
  const oldStore = new Store(dbPath);
  oldStore.db.exec('ALTER TABLE content_feedback_snapshots DROP COLUMN account_scope_json');
  oldStore.db.exec('ALTER TABLE content_feedback_snapshots DROP COLUMN account_baseline_json');
  oldStore.db.exec('ALTER TABLE content_feedback_snapshots DROP COLUMN experiment_suggestions_json');
  oldStore.db.prepare('DELETE FROM schema_migrations WHERE version=49').run();
  oldStore.close();
  const migrated = new Store(dbPath);
  const columns = new Set(migrated.db.prepare('PRAGMA table_info(content_feedback_snapshots)').all().map((column) => column.name));
  assert.ok(columns.has('account_scope_json'));
  assert.ok(columns.has('account_baseline_json'));
  assert.ok(columns.has('experiment_suggestions_json'));
  assert.equal(migrated.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 70);
  const afterMigration = migrated.getLatestContentFeedbackSnapshot();
  assert.deepEqual(afterMigration.experiment_suggestions, {});
  migrated.close();
});
