import test from 'node:test';
import assert from 'node:assert/strict';
import { supplementRepositoryToolCandidates } from '../server/features/research/domain/repository-tool-candidate.mjs';
import { resolveTopicExpression } from '../server/features/research/domain/topic-expression-routing.mjs';
import { buildUnifiedCreativeRecommendations } from '../server/features/research/domain/creative-recommendation.mjs';
import { materializeStableEvents } from '../server/features/research/domain/event-resolution-shadow.mjs';
import { Store } from '../server/platform/core/store.mjs';
import { createCandidateSelectionService } from '../server/features/research/application/store-service-factory.mjs';
import { persistSocialExpressions } from '../server/features/research/application/persist-topic-expressions.mjs';

const repository = {
  repository: 'anomalyco/blood', sourceUrl: 'https://github.com/anomalyco/blood', evidenceStatus: 'ready',
  description: 'A systems programming language', language: 'C', stars: 5545, license: { type: 'MIT' },
  latestRelease: { version: 'v0.0.19' }, installation: [], coreCapabilities: ['编译期所有权检查', '内置测试支持'],
};

function candidate(id = 'model:MR-T-002', format = 'article') {
  return {
    candidate_id: id, title: '模型角度', event_ids: ['E-BLOOD'], articles: [{ hotspot_id: 7, title: 'Blood', url: repository.sourceUrl }],
    topic_candidate: {
      candidate_id: id, title: '模型角度', angle: '模型角度', thesis: '模型命题', expression_format: format,
      format_reason: '模型判断', repository_url: format === 'tool_cards' ? repository.sourceUrl : '',
      material_ids: ['RM-1'], internal_signal_refs: ['S:model:1'], value_dimensions: {},
    },
    research_context: { verified_research_materials: [{ id: 'RM-1' }] },
  };
}

test('已补证仓库即使模型选了文章，也补充一条独立工具图文候选而不改写原角度', () => {
  const original = candidate();
  const items = [original];
  const events = [{ event_id: 'E-BLOOD', representativeHotspotId: 7, repositoryMeta: repository }];
  const result = supplementRepositoryToolCandidates({ topicCandidates: items, events });
  assert.equal(result.candidates.length, 1);
  assert.equal(items.length, 2);
  assert.equal(original.topic_candidate.expression_format, 'article');
  const added = result.candidates[0];
  assert.equal(added.candidate_id, 'evidence-tool:E-BLOOD');
  assert.equal(added.topic_candidate.expression_format, 'tool_cards');
  assert.equal(added.topic_candidate.repository_url, repository.sourceUrl);
  assert.deepEqual(added.topic_candidate.value_dimensions, { reader_value: 70, evidence: 85, account_fit: 75, practical_use: 72, usability: 60 });
  const route = resolveTopicExpression(added.topic_candidate, added.articles);
  assert.equal(route.format, 'tool_cards');
  assert.equal(route.repositoryUrl, repository.sourceUrl);
  const [recommended] = buildUnifiedCreativeRecommendations([{ id: added.candidate_id, format: route.format,
    dimensions: added.topic_candidate.value_dimensions, eligible: true }]);
  assert.equal(recommended.score, 72.9);
  assert.equal(recommended.recommended, true);
  assert.equal(result.decisions[0].source, 'evidence_policy');
});

test('已有工具图文角度、证据未就绪或缺少单事件候选时不重复补位', () => {
  const event = { event_id: 'E-BLOOD', repositoryMeta: repository };
  const existing = [candidate('model:MR-T-002', 'tool_cards')];
  assert.equal(supplementRepositoryToolCandidates({ topicCandidates: existing, events: [event] }).candidates.length, 0);
  assert.equal(supplementRepositoryToolCandidates({ topicCandidates: [candidate()], events: [{ ...event, repositoryMeta: { ...repository, evidenceStatus: 'needs_evidence' } }] }).candidates.length, 0);
  const multi = candidate('model:MR-T-009');
  multi.event_ids = ['E-BLOOD', 'E-EFF'];
  assert.equal(supplementRepositoryToolCandidates({ topicCandidates: [multi], events: [event] }).candidates.length, 0);
});

test('稳定事件装配保留仓库来源 URL，工具图文路由不会因丢失 URL 降级', () => {
  const [event] = materializeStableEvents({
    shadowEvents: [{ event_id: 'E-BLOOD', hotspot_ids: [7], title: 'Blood', normalized: {}, legacy_event_ids: [] }],
    hotspots: [{ id: 7, title: 'The Blood programming language', url: 'https://github.com/anomalyco/blood', source_group: 'radar-curated',
      raw_json: JSON.stringify({ aiTags: {}, repositoryMeta: repository, radarEvidence: { status: 'ready' } }) }],
  });
  assert.equal(event.repositoryMeta.repository, repository.repository);
  assert.equal(event.repositoryMeta.sourceUrl, repository.sourceUrl);
  assert.equal(event.repositoryMeta.evidenceStatus, 'ready');
  assert.equal(event.repositoryMeta.license.type, 'MIT');
  const topicCandidates = [candidate('model:MR-T-002', 'article')];
  topicCandidates[0].event_ids = [event.event_id];
  const added = supplementRepositoryToolCandidates({ topicCandidates, events: [event] });
  const route = resolveTopicExpression(added.candidates[0].topic_candidate, added.candidates[0].articles);
  assert.equal(route.format, 'tool_cards');
  assert.equal(route.repositoryUrl, repository.sourceUrl);
});

test('创作型图文评分明细随候选入池持久化，供 API 与卡片展示', () => {
  const store = new Store(':memory:', { candidateSelectionServiceFactory:
    ({ db, repositories, candidateQueries }) => createCandidateSelectionService(db, repositories, candidateQueries) });
  try {
    const batch = store.createBatch({ date: '2026-12-23', title: '评分明细', curationMode: 'radar', requestedTracks: ['social_cards'] });
    store.addHotspots(batch.id, 'radar-curated', [{ sourceKey: 'radar:1', title: 'Blood', url: repository.sourceUrl }]);
    const hotspot = store.getBatch(batch.id).hotspots[0];
    const scoring = { score: 72.9, version: 'creative-v1', weights: { reader_value: .2, evidence: .2, account_fit: .15, practical_use: .3, usability: .15 },
      parts: { reader_value: 70, evidence: 85, account_fit: 75, practical_use: 72, usability: 60 } };
    const item = { id: 'evidence-tool:E-BLOOD', candidate_id: 'evidence-tool:E-BLOOD', title: 'Blood 工具图文', angle: '测试角度', thesis: '测试命题' };
    const route = { format: 'tool_cards', repositoryUrl: repository.sourceUrl, repositoryHotspotId: hotspot.id };
    persistSocialExpressions({
      store, batchId: batch.id, candidates: [item], routes: new Map([[item.id, route]]),
      recommendations: new Map([[item.id, { id: item.id, score: 72.9, recommended: true, scoring }]]),
    });
    const [candidate] = store.listCandidates(batch.id, 'social_cards');
    assert.equal(candidate.track_score, 72.9);
    assert.equal(candidate.social_score.score.scoreModel, 'creative-v1');
    assert.deepEqual(candidate.social_score.score.dimensions, scoring.parts);
    assert.equal(candidate.social_score.score.finalScore, 72.9);
    assert.match(candidate.social_selection_reason, /证据较充分/);
    assert.match(candidate.social_selection_reason, /实用性明确/);
  } finally { store.close(); }
});
