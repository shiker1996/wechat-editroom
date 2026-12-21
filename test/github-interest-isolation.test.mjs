import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdapter } from '../plugins/github-discovery/adapter.mjs';
import { selectBatchSourceGroups } from '../server/features/collection/application/batch-source-selection.mjs';
import { dedupeCollectedItems } from '../server/features/collection/domain/collection-quality.mjs';
import { initializeGithubInterestSource } from '../server/features/collection/application/initial-source-seed.mjs';
import { Store } from '../server/platform/core/store.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('普通搜索与兴趣查询分别执行', async () => {
  const requests = [];
  const adapter = createAdapter({
    config: { workspaceRoot: '.', githubDiscovery: { searchMinIntervalMs: 0, activeSearchEnabled: false, evergreenSearchEnabled: false } },
    githubQueries: [{ label: '工具', query: 'developer tools' }],
    github: { requestGitHubJson: async (url) => { requests.push(decodeURIComponent(url)); return { items: [] }; } },
  });
  await adapter.collect({}, { sourceType: 'github' });
  assert.equal(requests.length, 1);
  assert.match(requests[0], /stars:>=/);
  assert.doesNotMatch(requests[0], /developer tools/);
  requests.length = 0;
  await adapter.collect({}, { sourceType: 'github-ai' });
  assert.ok(requests.length > 0);
  assert.ok(requests.every((url) => url.includes('developer tools')));
});

test('兴趣来源独立启用，重复仓库保留兴趣记录', () => {
  const result = selectBatchSourceGroups(['github', 'github-ai', 'rsshub'], [
    { source_type: 'github', enabled: false }, { source_type: 'github-ai', enabled: true },
  ]);
  assert.deepEqual(result.selected, ['github-ai']);
  const items = dedupeCollectedItems([
    { url: 'https://github.com/a/b', title: '普通搜索的较长标题', collectionSourceType: 'github' },
    { url: 'https://github.com/a/b', title: '工具', collectionSourceType: 'github-ai', interestScore: 9 },
  ], { preferGithubInterest: true }).kept;
  assert.equal(items.length, 1);
  assert.equal(items[0].collectionSourceType, 'github-ai');
});

test('旧配置仅初始化一次，之后允许独立启停', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-interest-'));
  const store = new Store(path.join(dir, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.repositories.collectionSources.upsert({ pluginId: 'github-discovery-collector', sourceType: 'github', sourceKey: 'github:search', label: 'Search', enabled: false, config: {} });
  initializeGithubInterestSource(store);
  const ai = store.repositories.collectionSources.getByKey('github:ai-interest');
  assert.equal(ai.enabled, false);
  store.repositories.collectionSources.setEnabled(ai.id, true);
  initializeGithubInterestSource(store);
  assert.equal(store.repositories.collectionSources.getByKey('github:ai-interest').enabled, true);
  assert.equal(store.repositories.collectionSources.getByKey('github:search').enabled, false);
});
