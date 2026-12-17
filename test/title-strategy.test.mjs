import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TITLE_PATTERNS, applyTitleStrategyLint, buildTitleStrategyInstruction,
  lintTitleCandidate, revalidateTitleAfterReview, selectRecentTitleWindow, titleGateIssue, titleSimilarity, titleVisibleLength,
} from '../server/features/articles/domain/title-strategy.mjs';
import { resolveEditorialPlaybook } from '../server/shared/domain/editorial-playbook.mjs';

const playbook = resolveEditorialPlaybook({ editorialPlaybook: { titleStrategy: { maxChars: 24, avoid: ['震惊', '紧急'] } } });

test('标题可见长度按字符计数并忽略空白', () => {
  assert.equal(titleVisibleLength('AI 工具：3 步提速'), 9);
  assert.equal(titleVisibleLength('  标题  '), 2);
  assert.equal(titleVisibleLength(''), 0);
  assert.equal(TITLE_PATTERNS.length, 10);
});

test('标题硬约束：超长、禁用词、近期高度相似', () => {
  const long = lintTitleCandidate('这是一个故意写得非常非常长从而超过账号标题字数上限的标题', { playbook });
  assert.equal(long.pass, false);
  assert.ok(long.blockers.some((item) => item.code === 'TITLE_TOO_LONG'));
  const banned = lintTitleCandidate('震惊！这个工具让效率翻倍', { playbook });
  assert.ok(banned.blockers.some((item) => item.code === 'TITLE_AVOID_TERM'));
  assert.ok(titleSimilarity('接手陌生项目，我先让 AI 画出这张图', '接手陌生项目，我先让AI画出这张图') > 0.9);
  const duplicate = lintTitleCandidate('接手陌生项目，我先让 AI 画出这张图', { playbook, recentTitles: ['接手陌生项目，我先让AI画出这张图'] });
  assert.ok(duplicate.blockers.some((item) => item.code === 'TITLE_RECENT_DUPLICATE'));
  const distinct = lintTitleCandidate('旧项目看不懂？先画一张依赖图', { playbook, recentTitles: ['接手陌生项目，我先让AI画出这张图'] });
  assert.equal(distinct.pass, true);
});

test('推荐标题违反硬约束时改选合规候选，并记录原推荐', () => {
  const plan = {
    selectedTitle: '震惊！这个工具让程序员效率翻倍',
    hotspotAnchor: '',
    titleCandidates: [
      { title: '震惊！这个工具让程序员效率翻倍', reason: '原推荐', pattern: '观点型' },
      { title: '接手陌生项目，我先让 AI 画出这张图', reason: '场景型', pattern: '场景型' },
      { title: '写代码总被打断？这个工具帮你找回上下文', reason: '实用型', pattern: '实用型' },
    ],
  };
  const result = applyTitleStrategyLint(plan, { playbook, coreKeywords: ['AI'] });
  assert.equal(result.titleLint.pass, true);
  assert.equal(result.titleLint.selectionAdjusted, true);
  assert.equal(result.titleLint.originalSelectedTitle, plan.selectedTitle);
  assert.notEqual(result.selectedTitle, plan.selectedTitle);
  assert.equal(result.selectedTitle, '接手陌生项目，我先让 AI 画出这张图');
  assert.ok(result.titleLint.advisories.some((item) => item.code === 'TITLE_CANDIDATE_COUNT'));
});

test('所有候选都违反硬约束时保留原推荐并标记不通过', () => {
  const plan = { selectedTitle: '紧急通知：必看的大消息', titleCandidates: [{ title: '紧急通知：必看的大消息' }] };
  const result = applyTitleStrategyLint(plan, { playbook });
  assert.equal(result.titleLint.pass, false);
  assert.equal(result.titleLint.selectionAdjusted, false);
  assert.equal(result.selectedTitle, plan.selectedTitle);
  assert.ok(result.titleLint.selectedBlockers.length > 0);
});

test('合规候选都不含热点锚点时仍改选合规候选，并标记锚点被放弃', () => {
  const plan = {
    selectedTitle: '紧急通知：Cursor 又更新了',
    hotspotAnchor: 'Cursor',
    titleCandidates: [
      { title: '紧急通知：Cursor 又更新了' },
      { title: '接手陌生项目，我先让 AI 画出这张图' },
    ],
  };
  const result = applyTitleStrategyLint(plan, { playbook });
  assert.equal(result.titleLint.pass, true);
  assert.equal(result.selectedTitle, '接手陌生项目，我先让 AI 画出这张图');
  assert.equal(result.titleLint.anchorDropped, true);
  assert.equal(result.hotspotAnchorStatus, 'title_anchor_missing');
});

test('标题策略指令按账号生成，包含候选数与可选信号，不携带旧账号样本数字', () => {
  const instruction = buildTitleStrategyInstruction({
    editorialPlaybook: { titleStrategy: { maxChars: 19, preferredTypes: ['实用型'], signals: ['可核实数字', '具体对象'] } },
  });
  assert.match(instruction, /6–10 个不同写法/);
  assert.match(instruction, /严格不超过 19 字/);
  assert.match(instruction, /优先类型：实用型/);
  assert.match(instruction, /可核实数字、具体对象/);
  assert.match(instruction, /可行|可用标题类型：实用型/);
  assert.doesNotMatch(instruction, /30\+ 篇/);
  assert.doesNotMatch(instruction, /橙序员/);
  const recent = linterRecent(playbook);
  assert.equal(recent.pass, false);
});

test('近期标题窗口只取终稿、排除当前候选自己的旧终稿并去重截断', () => {
  const docs = [
    { kind: 'final', title: '同一篇旧终稿', batch_id: 'b1', candidate_id: 'c1' },
    { kind: 'final', title: '其它近期标题', batch_id: 'b2', candidate_id: 'c2' },
    { kind: 'draft', title: '草稿不算', batch_id: 'b3', candidate_id: 'c3' },
    { kind: 'final', title: '其它近期标题', batch_id: 'b4', candidate_id: 'c4' },
    { kind: 'final', title: '窗口内第三条', batch_id: 'b5', candidate_id: 'c5' },
  ];
  assert.deepEqual(selectRecentTitleWindow(docs, { batchId: 'b1', candidateId: 'c1', limit: 1 }), ['其它近期标题']);
  assert.deepEqual(selectRecentTitleWindow(docs, { batchId: 'b1', candidateId: 'c1', limit: 5 }), ['其它近期标题', '窗口内第三条']);
  assert.deepEqual(selectRecentTitleWindow(null), []);
});

test('终审改标题后重新校验并更新 lint；违规最终标题产生阻断问题', () => {
  const initial = applyTitleStrategyLint({
    selectedTitle: '接手陌生项目，我先让 AI 画出这张图',
    titleCandidates: [{ title: '接手陌生项目，我先让 AI 画出这张图' }],
  }, { playbook });
  assert.equal(initial.titleLint.pass, true);
  const changed = revalidateTitleAfterReview(initial, '接手陌生项目，先画一张依赖图', { playbook });
  assert.equal(changed.selectedTitle, '接手陌生项目，先画一张依赖图');
  assert.equal(changed.titleLint.pass, true);
  assert.equal(changed.titleLint.finalTitleChangedByReview, true);
  assert.ok(changed.titleLint.checks.some((item) => item.title === '接手陌生项目，先画一张依赖图'));
  assert.ok(changed.titleCandidates.some((item) => item.title === '接手陌生项目，先画一张依赖图'));
  assert.equal(titleGateIssue(changed.titleLint), null);

  const banned = revalidateTitleAfterReview(initial, '震惊！这个标题必须被拦住', { playbook });
  assert.equal(banned.titleLint.pass, false);
  assert.ok(banned.titleLint.selectedBlockers.some((item) => item.code === 'TITLE_AVOID_TERM'));
  const issue = titleGateIssue(banned.titleLint);
  assert.equal(issue.type, 'title');
  assert.match(issue.message, /标题策略校验未通过/);
  assert.match(issue.message, /禁用表达/);
  const tooLong = revalidateTitleAfterReview(initial, '标'.repeat(25), { playbook });
  assert.equal(tooLong.titleLint.pass, false);
  assert.match(titleGateIssue(tooLong.titleLint).message, /超过上限/);
});

function linterRecent(config) {
  return lintTitleCandidate('AI 工具如何改变工作流', { playbook: config, recentTitles: ['AI 工具如何改变工作流'] });
}
