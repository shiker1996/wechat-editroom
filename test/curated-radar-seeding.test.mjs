import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { curatedRadarReusePlan, seedCuratedBatchFromRadar } from '../server/features/batches/application/auto-pipeline.mjs';
import { ensureBatchEventCards } from '../server/features/research/application/research/event-card-stage.mjs';

const radarTags = {
  eventId: 'radar-seed', category: '产品与技术动态', marketScope: '全球', riskLevel: '中',
  subjects: ['OpenAI'], actions: ['发布'], occasions: ['产品发布'], keywords: ['OpenAI', '新模型'],
};
const radarCard = {
  conclusion: 'OpenAI 发布新模型并开放测试。', background: '产品发布事件',
  confirmed_facts: ['OpenAI 发布新模型'], source_increment: [], disagreements: [],
  timeline: [{ time: '2026-12-21', fact: '发布新模型' }], unverified: [], angles: ['模型能力与边界'],
};
const radarFacts = ['OpenAI', '发布', '新模型', '发布', '产品发布', 'OpenAI 发布新模型'];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'curated-radar-seeding-'));
  const store = new Store(':memory:');
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const batch = store.createBatch({ date: '2026-12-21', title: '创作批次｜OpenAI 新模型', curationMode: 'radar', requestedTracks: ['article'] });
  const item = {
    sourceKey: 'radar:1', sourceGroup: 'radar-curated', sourceType: 'radar', sourceName: 'X',
    title: 'OpenAI 发布新模型', url: 'https://example.org/openai-model', summary: 'OpenAI 发布新模型',
    publishedAt: new Date().toISOString(), curatedSelection: true,
    radarTags, radarCard, radarFacts,
  };
  store.addHotspots(batch.id, 'radar-curated', [item]);
  return { root, store, batch, hotspot: store.getBatch(batch.id).hotspots[0] };
}

test('创作批次可把雷达近期标签转成常规热点标签，并复用雷达事件卡跳过模型生成', async (t) => {
  const { root, store, batch, hotspot } = fixture(t);
  const seeded = seedCuratedBatchFromRadar({ store, batchId: batch.id, workspaceRoot: root });
  assert.equal(seeded.seeded, 1);
  const tagged = store.getBatch(batch.id).hotspots[0];
  const tags = JSON.parse(tagged.raw_json).aiTags;
  assert.equal(tags.eventKey, 'openai|发布');
  assert.ok(tags.preScores && typeof tags.preScores === 'object');
  assert.equal(tags.eventParts.who, 'openai');
  assert.equal(tagged.category, '产品与技术动态');
  assert.equal(tagged.market_scope, '国外');
  assert.equal(tagged.id, hotspot.id);

  const gateway = {
    config: { defaultProvider: 'seed-test', providers: { 'seed-test': { configured: true, maxOutputTokens: 8000 } } },
    complete: async () => { throw new Error('已有雷达事件卡时不应再次调用事件卡模型'); },
  };
  const cards = await ensureBatchEventCards({ gateway, store, batchId: batch.id, provider: 'seed-test', workspaceRoot: root, maxAgeHours: 168 });
  assert.equal(cards.total, 1);
  assert.equal(cards.generated, 0);
  assert.equal(cards.cached, 1);
  assert.equal(cards.failed.length, 0);
  assert.equal(cards.clusters[0].card.conclusion, radarCard.conclusion);
  const saved = JSON.parse(fs.readFileSync(cards.path, 'utf8'));
  assert.equal(saved.items[0].conclusion, radarCard.conclusion);
  assert.equal(saved.items[0].radarSeeded, true, '事件卡产物标记雷达复用来源');
  assert.equal(cards.clusters[0].card.radarSeeded, undefined, '进入研究阶段的事件卡为标准化结构');
});

test('缺少雷达标签或事件卡时回退常规打标/事件卡链路', (t) => {
  const { store, batch, root } = fixture(t);
  const raw = JSON.parse(store.getBatch(batch.id).hotspots[0].raw_json);
  delete raw.radarCard;
  store.db.prepare('UPDATE hotspots SET raw_json=? WHERE id=?').run(JSON.stringify(raw), store.getBatch(batch.id).hotspots[0].id);
  const plan = curatedRadarReusePlan({ store, batchId: batch.id });
  assert.equal(plan.total, 1);
  assert.equal(plan.reusableCards, 0);
  assert.equal(plan.needCompletion, 1);
  assert.equal(plan.allCardsReusable, false);
  const seeded = seedCuratedBatchFromRadar({ store, batchId: batch.id, workspaceRoot: root });
  assert.equal(seeded.seeded, 0);
  assert.equal(seeded.missingIds.length, 1);
  assert.equal(JSON.parse(store.getBatch(batch.id).hotspots[0].raw_json).aiTags, undefined);
});

test('个别雷达事件缺标签时仍逐事件复用事件卡，并用事实与事件卡补最小标签', async (t) => {
  const { root, store, batch } = fixture(t);
  store.addHotspots(batch.id, 'radar-curated', [{
    sourceKey: 'radar:2', sourceGroup: 'radar-curated', sourceType: 'radar', sourceName: 'Y',
    title: 'OpenAI 发布新模型：后续进展', url: 'https://example.org/openai-model-2', summary: 'OpenAI 发布新模型后续',
    publishedAt: new Date().toISOString(), curatedSelection: true,
    radarCard, radarFacts,
  }]);
  const plan = curatedRadarReusePlan({ store, batchId: batch.id });
  assert.deepEqual({ total: plan.total, reusableCards: plan.reusableCards, reuseRadarTags: plan.reuseRadarTags, fallbackTags: plan.fallbackTags, needCompletion: plan.needCompletion, allCardsReusable: plan.allCardsReusable },
    { total: 2, reusableCards: 2, reuseRadarTags: 1, fallbackTags: 1, needCompletion: 0, allCardsReusable: true });
  const seeded = seedCuratedBatchFromRadar({ store, batchId: batch.id, workspaceRoot: root });
  assert.equal(seeded.seeded, 2);
  assert.deepEqual(seeded.missingIds, []);
  const hotspots = store.getBatch(batch.id).hotspots;
  const missingTag = hotspots.find((item) => item.title.includes('后续进展'));
  const tags = JSON.parse(missingTag.raw_json).aiTags;
  assert.equal(tags.eventKey, 'openai|发布');
  assert.equal(tags.preScores.audience, 12);
  assert.match(tags.relevanceReason, /由雷达事件卡与事实补全的最小标签/);
  assert.equal(hotspots.filter((item) => JSON.parse(item.raw_json).aiTags).length, 2);

  const gateway = {
    config: { defaultProvider: 'seed-test', providers: { 'seed-test': { configured: true, maxOutputTokens: 8000 } } },
    complete: async () => { throw new Error('两条素材都应复用雷达事件卡，不应调用事件卡模型'); },
  };
  const cards = await ensureBatchEventCards({ gateway, store, batchId: batch.id, provider: 'seed-test', workspaceRoot: root, maxAgeHours: 168 });
  assert.equal(cards.total, 1);
  assert.equal(cards.generated, 0);
  assert.equal(cards.cached, 1);
  assert.equal(cards.failed.length, 0);
  assert.equal(cards.clusters[0].card.conclusion, radarCard.conclusion);
});
