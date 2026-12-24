import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { createCandidateSelectionService } from '../server/features/research/application/store-service-factory.mjs';
import { assertResearchPoolResults, evidenceReviewFailureMessage } from '../server/features/research/application/research-pipeline.mjs';
import { classifyContentRoute } from '../server/features/research/domain/content-routing.mjs';
import { selectSocialCandidates, selectSocialPool } from '../server/features/research/domain/social-scoring.mjs';

test('项目不具备文章资格时，合格工具图文仍可保存', (t) => {
  const store = new Store(':memory:', { candidateSelectionServiceFactory:
    ({ db, repositories, candidateQueries }) => createCandidateSelectionService(db, repositories, candidateQueries) });
  t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-22', title: '工具图文', curationMode: 'radar' });
  store.addHotspots(batch.id, 'radar-curated', [{
    sourceKey: 'radar:tool', sourceGroup: 'radar-curated', sourceType: 'radar',
    title: '开源工具生成网页截图并导出报告', url: 'https://github.com/acme/tool',
    summary: '生成网页截图并导出报告', publishedAt: new Date().toISOString(),
  }]);
  const hotspot = store.getBatch(batch.id).hotspots[0];
  const project = {
    hotspotId: hotspot.id, eventId: 'e1', title: hotspot.title, riskLevel: '低',
    contentClass: 'github_project', repositoryProject: true,
    repositoryMeta: { description: hotspot.summary, language: 'TypeScript', stars: 1800,
      topics: ['cli', 'workflow', 'screenshot'], projectReaderValue: 95,
      directUseCase: '生成网页截图', outcomeClarity: 10, evidenceQuality: 10, quickStart: 10 },
    articles: [{ url: hotspot.url, source: 'GitHub', summary: hotspot.summary }],
    keywords: ['截图', '生成', '工具', '报告', '开源'], chinaRelevance: 10, preScores: { audience: 20 },
  };
  assert.equal(classifyContentRoute(project).articleEligible, false);
  const socialPool = selectSocialPool(selectSocialCandidates([project]));
  assert.equal(socialPool.length, 1);
  const scored = [{ scoreStatus: 'article_route_blocked', source: { articleEligible: false } }];
  assert.doesNotThrow(() => assertResearchPoolResults({
    hasBrainstormInputs: true, scored, draftable: [], socialPool, evidenceReviews: [],
  }));
  store.saveSocialPreselection(batch.id, socialPool);
  assert.equal(store.listCandidates(batch.id, 'social_cards').length, 1);
  assert.equal(store.listCandidates(batch.id, 'article').length, 0);
  assert.equal(socialPool[0].outputMode, 'wechat-tool-cards');
});

test('两池均无合格结果时保留文章失败原因', () => {
  assert.throws(() => assertResearchPoolResults({
    hasBrainstormInputs: true, scored: [{ scoreStatus: 'article_route_blocked' }],
    draftable: [], socialPool: [], evidenceReviews: [],
  }), /没有候选通过最终文章选池.*文章路线资格未通过/);
  assert.throws(() => assertResearchPoolResults({
    hasBrainstormInputs: true, scored: [], draftable: [], socialPool: [], evidenceReviews: [],
  }), /暂无可正式评分候选/);
  assert.doesNotThrow(() => assertResearchPoolResults({
    hasBrainstormInputs: true, scored: [], draftable: [], socialPool: [{}], evidenceReviews: [],
  }));
});

test('无可评分候选时失败信息直接列出 missingEvidence 与复核状态', () => {
  const evidenceReviews = [
    { candidateId: 'C001', title: '候选一', status: 'needs_evidence', missingEvidence: '  核对\n原始公告  ', reason: '核心事实待核实' },
    { candidateId: 'C002', title: '候选二', status: 'rejected', missingEvidence: ['补充受众影响证据', '确认政策适用对象'], reason: '证据不足' },
    { candidateId: 'C003', title: '', status: 'needs_evidence', missingEvidence: '' },
  ];
  const message = evidenceReviewFailureMessage(evidenceReviews);
  assert.match(message, /^暂无可正式评分候选，3 条已记录证据复核原因（待补证 2 条、复核淘汰 1 条）/);
  assert.match(message, /C001《候选一》 missingEvidence：核对 原始公告/);
  assert.match(message, /C002《候选二》 missingEvidence：补充受众影响证据；确认政策适用对象/);
  assert.match(message, /C003 missingEvidence：未记录具体缺口/);
  assert.match(message, /topic-evidence-review\.json$/);
  assert.throws(() => assertResearchPoolResults({
    hasBrainstormInputs: true, scored: [], draftable: [], socialPool: [], evidenceReviews,
  }), (error) => error.message === message);
});
