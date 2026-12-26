import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { enrichRadarEvidence, radarEvidenceOptions, repositoryFromUrl, selectRadarEvidenceTargets } from '../server/features/collection/application/radar-evidence.mjs';
import { radarEnrichOptions } from '../server/features/collection/application/radar-detail.mjs';
import { ensureBatchRadarEvidence } from '../server/features/collection/application/radar-evidence-batch.mjs';
import { eventInput } from '../server/features/collection/application/radar-insights.mjs';
import { curatedRadarReusePlan, seedCuratedBatchFromRadar } from '../server/features/batches/application/auto-pipeline.mjs';
import { initCatalogCache } from '../server/features/collection/application/radar-catalog.mjs';

const now = Date.parse('2026-12-23T12:00:00.000Z');
const README = '# Blood\n\nA systems programming language with verified examples, installation and ownership checks. '.repeat(8);

function repositoryFacts() {
  return {
    repository: 'anomalyco/blood', sourceUrl: 'https://github.com/anomalyco/blood',
    description: 'A systems programming language', homepage: 'https://blood-lang.org',
    language: 'Rust', stars: { value: 1234 }, forks: { value: 56 }, topics: ['language', 'systems-programming'],
    license: { type: 'MIT', source: 'https://github.com/anomalyco/blood/blob/dev/LICENSE' },
    latestRelease: { version: 'v0.0.19', publishedAt: '2026-12-22T20:38:16Z', source: 'https://github.com/anomalyco/blood/releases/tag/v0.0.19' },
    installation: ['curl -fsSLO .../install.sh && sh install.sh'],
    supportedPlatforms: ['linux', 'macos'], coreCapabilities: ['编译期所有权检查', '内置测试支持'], maturity: 'prerelease',
    warnings: ['early pre-alpha'], readme: { source: 'https://github.com/anomalyco/blood#readme', markdown: README },
  };
}

function setup(store, options = {}) {
  return new Radar(store, null, () => false, {
    clock: () => now, config: options.config || {},
    detailFetcher: options.detailFetcher, repositoryInspector: options.repositoryInspector,
    accountContext: () => ({}),
  });
}

function seedGithub(radar, db) {
  radar.save('radar:hn', 'HN', [{ title: 'The Blood programming language', url: 'https://github.com/anomalyco/blood',
    summary: 'Show HN: a new systems language', publishedAt: new Date(now).toISOString() }]);
  const item = db.prepare("SELECT id FROM radar_items WHERE url='https://github.com/anomalyco/blood'").get();
  db.prepare('INSERT OR REPLACE INTO radar_judgment VALUES(1,?,?,?,?)').run('evidence-test', now + 1, 1,
    JSON.stringify([{ eventId: String(item.id), ids: [item.id], title: 'The Blood programming language' }]));
  return item.id;
}

test('证据阶段只补归组后的可核验来源，并规范化仓库地址', async t => {
  assert.deepEqual(repositoryFromUrl('https://github.com/anomalyco/blood.git'), {
    owner: 'anomalyco', name: 'blood', repository: 'anomalyco/blood', sourceUrl: 'https://github.com/anomalyco/blood',
  });
  assert.equal(repositoryFromUrl('https://github.com/topics/ai'), null);
  assert.equal(repositoryFromUrl('https://github.com/acme/tool/issues/1'), null);
  assert.equal(radarEvidenceOptions({}).enabled, false, '测试或旧配置不显式开启时保持兼容');
  assert.deepEqual(radarEvidenceOptions({ radarEvidence: { enabled: true, autoEventLimit: 3 } }).perEventFetchLimit, 2);
  const picked = selectRadarEvidenceTargets([
    { id: 'web', score: 99, items: [{ url: 'https://example.org/news' }] },
    { id: 'repo', score: 1, items: [{ url: 'https://github.com/acme/tool' }] },
  ], { limit: 1 });
  assert.deepEqual(picked.map((item) => item.id), ['repo'], '自动补证优先仓库，避免把有限预算花在普通热闻上');
  const candidates = [
    { id: 'repo', score: 5, items: [{ url: 'https://github.com/acme/tool' }] },
    { id: 'fit', score: 20, value: { score: 90 }, items: [] },
    { id: 'stale', score: 30, value: { score: 99 }, valueStale: true, items: [] },
  ];
  assert.equal(selectRadarEvidenceTargets(candidates, { limit: 1, preferAccountValue: true })[0].id, 'fit');
  assert.equal(selectRadarEvidenceTargets(candidates, { limit: 1, preferAccountValue: true, followedIds: ['repo'] })[0].id, 'repo');
});

test('统一补证生成仓库证据快照并供雷达、价值输入与创作导入复用', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-evidence-'));
  const store = new Store(':memory:');
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const requests = [], inspections = [];
  const config = { radarEvidence: { enabled: true, autoEventLimit: 4, perEventFetchLimit: 1, maxConcurrentEvents: 1 } };
  const detailFetcher = async (input) => {
    requests.push(input);
    return { status: 'ok', data: { status: 'ok', content: README, fetch_method: 'github-api', evidence_level: 'full-text' } };
  };
  const repositoryInspector = async (url) => { inspections.push(url); return repositoryFacts(); };
  const radar = setup(store, { config, detailFetcher, repositoryInspector });
  const itemId = seedGithub(radar, store.db);
  const original = radar._allEvents(now).events.find((entry) => String(entry.id) === String(itemId));
  const result = await enrichRadarEvidence({
    db: store.db, events: [original], now, root, config, store, consumerId: 'radar-evidence', force: true,
    options: { ...radarEnrichOptions(config), perEventFetchLimit: 1, maxConcurrentEvents: 1 },
    fetcher: detailFetcher, repositoryInspector,
  });
  assert.equal(result.summary.targeted, 1);
  assert.equal(result.summary.ready, 1);
  assert.equal(requests.length, 1);
  assert.deepEqual(inspections, ['https://github.com/anomalyco/blood']);
  const row = store.db.prepare('SELECT * FROM radar_evidence_snapshots').get();
  assert.equal(row.status, 'ready');
  assert.equal(row.canonical_id, String(itemId));
  const snapshot = JSON.parse(row.snapshot_json);
  assert.equal(snapshot.repositoryMeta.license.type, 'MIT');
  assert.equal(snapshot.repositoryMeta.stars, 1234);
  assert.ok(snapshot.repositories[0].readme.chars > 200);
  assert.deepEqual(snapshot.sourceTypes.sort(), ['repository']);
  const event = radar._allEvents(now).events.find((entry) => String(entry.id) === String(itemId));
  assert.equal(event.evidence.status, 'ready');
  assert.equal(event.repositoryMeta.repository, 'anomalyco/blood');
  const valueInput = eventInput(event);
  assert.equal(valueInput.repository.stars, 1234);
  assert.equal(valueInput.evidenceReadiness.status, 'ready');

  initCatalogCache(store.db);
  const picked = radar.curatedSelection({ eventIds: [String(itemId)] });
  assert.equal(picked.items[0].radarEvidence.status, 'ready');
  assert.equal(picked.items[0].repositoryMeta.language, 'Rust');
  assert.equal(picked.items[0].radarEventCanonicalId, String(itemId));
});

test('已有创作记录可按原始 URL 懒补证，不要求重建且保留旧证据', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-evidence-batch-'));
  const store = new Store(':memory:');
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  let fetches = 0, inspections = 0;
  const radar = setup(store, {
    config: { radarEvidence: { enabled: false } },
    detailFetcher: async () => { fetches += 1; return { status: 'ok', data: { status: 'ok', content: README, fetch_method: 'github-api' } }; },
    repositoryInspector: async () => { inspections += 1; return repositoryFacts(); },
  });
  const itemId = seedGithub(radar, store.db);
  initCatalogCache(store.db);
  const picked = radar.curatedSelection({ eventIds: [String(itemId)] });
  picked.items[0].radarCard = { conclusion: '旧事件卡仍可作为线索', confirmed_facts: ['Blood 存在'] };
  picked.items[0].radarFacts = ['Blood', '发布', '系统编程语言', '发布', '开源发布'];
  picked.items[0].radarTags = { category: '产品与技术动态', preScores: { audience: 10 } };
  const batch = store.createBatch({ date: '2026-12-23', title: '旧记录', curationMode: 'radar', requestedTracks: ['article'] });
  store.addHotspots(batch.id, 'radar-curated', picked.items);
  const before = JSON.parse(store.getBatch(batch.id).hotspots[0].raw_json);
  assert.equal(before.radarEvidence, undefined);
  const summary = await ensureBatchRadarEvidence({
    store, config: { radarWorkspace: root, radarEvidence: { enabled: true, perEventFetchLimit: 1, maxConcurrentEvents: 1 } },
    batchId: batch.id, now, root,
    fetcher: async () => { fetches += 1; return { status: 'ok', data: { status: 'ok', content: README, fetch_method: 'github-api' } }; },
    repositoryInspector: async () => { inspections += 1; return repositoryFacts(); },
  });
  assert.equal(summary.ready, 1);
  assert.ok(summary.updated >= 1);
  const raw = JSON.parse(store.getBatch(batch.id).hotspots[0].raw_json);
  assert.equal(raw.radarEvidence.status, 'ready');
  assert.equal(raw.repositoryMeta.license.type, 'MIT');
  assert.equal(raw.radarCard.conclusion, '旧事件卡仍可作为线索');
  assert.equal(fetches, 1);
  assert.equal(inspections, 1);
  assert.equal(curatedRadarReusePlan({ store, batchId: batch.id }).reusableCards, 1);
  const seeded = seedCuratedBatchFromRadar({ store, batchId: batch.id, workspaceRoot: root });
  assert.equal(seeded.seeded, 1);
  const second = await ensureBatchRadarEvidence({
    store, config: { radarEvidence: { enabled: true, perEventFetchLimit: 1, maxConcurrentEvents: 1 } }, batchId: batch.id, now: now + 1000, root,
    fetcher: async () => { fetches += 1; throw new Error('不应重复抓取'); },
    repositoryInspector: async () => { inspections += 1; throw new Error('不应重复核验'); },
  });
  assert.equal(second.cached, 1);
  assert.equal(fetches, 1);
  assert.equal(inspections, 1);
});

test('雷达自动分析在目录与价值评估前先完成统一补证', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-evidence-auto-'));
  const store = new Store(':memory:');
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  let fetched = null;
  const radar = setup(store, {
    config: { radarEvidence: { enabled: true, autoEventLimit: 1, perEventFetchLimit: 1, maxConcurrentEvents: 1 } },
    detailFetcher: async (input) => {
      fetched = input;
      return { status: 'ok', data: { status: 'ok', content: README, fetch_method: 'github-api', evidence_level: 'full-text' } };
    },
    repositoryInspector: async () => repositoryFacts(),
  });
  radar.save('radar:hn', 'HN', [{ title: 'The Blood programming language', url: 'https://github.com/anomalyco/blood',
    summary: 'A new language for systems programming', publishedAt: new Date(now).toISOString() }]);
  radar.save('rss:demo', 'Demo', [{ title: 'Blood language discussion', url: 'https://example.org/blood',
    summary: 'A second report about the Blood language', publishedAt: new Date(now - 1000).toISOString() }], { role: 'fact' });
  const models = { complete: async ({ purpose, messages }) => {
    const payload = JSON.parse(messages[1].content);
    if (purpose === 'radar-facts') {
      return Object.fromEntries(payload.map((row) => [row.id, ['Blood', '发布', 'Blood language', '发布', '开源发布', row.quote || row.title || 'Blood language']]));
    }
    if (purpose === 'radar-relations') {
      return { pairs: payload.map(([index, a, b]) => [index, 'same', 0.99, 'Blood language', '同一语言项目', [a.hotspotId, b.hotspotId]]) };
    }
    throw new Error(`unexpected purpose ${purpose}`);
  } };
  const analyzed = await radar.analyze(models);
  assert.equal(analyzed.evidence.targeted, 1);
  assert.equal(analyzed.evidence.ready, 1);
  assert.equal(fetched?.targetUrl, 'https://github.com/anomalyco/blood');
  const snapshotRow = store.db.prepare('SELECT * FROM radar_evidence_snapshots').get();
  assert.equal(snapshotRow.status, 'ready');
  assert.ok(JSON.parse(snapshotRow.snapshot_json).repositoryMeta);
});

test('补证失败会保留 needs_evidence 与缺口，不静默伪装为低价值', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const radar = setup(store, {
    detailFetcher: async () => ({ status: 'error', data: { status: 'error', content: '' }, error: { message: 'network offline' } }),
    repositoryInspector: async () => { throw new Error('GitHub rate limited'); },
  });
  const itemId = seedGithub(radar, store.db);
  const event = radar._allEvents(now).events.find((entry) => String(entry.id) === String(itemId));
  const enriched = await enrichRadarEvidence({
    db: store.db, events: [event], now, root: process.cwd(), config: {}, store, consumerId: 'test-evidence', force: true,
    fetcher: async () => ({ status: 'error', data: { status: 'error', content: '' }, error: { message: 'network offline' } }),
    repositoryInspector: async () => { throw new Error('GitHub rate limited'); },
    options: { perEventFetchLimit: 1, dailyFetchLimit: 0, failureCooldownMs: 0, maxContentChars: 30000, maxBulkEvents: 9, maxConcurrentEvents: 1 },
  });
  assert.equal(enriched.summary.needsEvidence, 1);
  const row = store.db.prepare('SELECT status,snapshot_json FROM radar_evidence_snapshots').get();
  assert.equal(row.status, 'needs_evidence');
  const snap = JSON.parse(row.snapshot_json);
  assert.ok(snap.gaps.some((gap) => gap.code === 'repository_metadata_missing'));
  assert.ok(snap.gaps.some((gap) => gap.code === 'source_fetch_failed'));
  const after = radar._allEvents(now).events.find((entry) => String(entry.id) === String(itemId));
  assert.equal(after.evidence.status, 'needs_evidence');
  assert.ok(after.evidence.gapCount >= 2);
});
