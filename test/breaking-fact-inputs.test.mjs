import test from 'node:test';
import assert from 'node:assert/strict';
import { eventGroupsForCandidate } from '../server/features/research/application/event-fact-service.mjs';
import { readArticleSourceInput } from '../server/features/articles/application/article-pipeline-contract.mjs';
import { contentTypeForSocialRoute } from '../server/features/social-cards/domain/social-routing.mjs';

test('突发事件使用突发素材快照建立深度分析分组', () => {
  const candidate = { id: 7, batch_id: 'breaking', hotspot_id: 8 };
  const materials = [{ id: 9, title: '报道', url: 'https://example.com/news', status: 'ok', content: '报道正文' }];
  const store = {
    getBatch: () => ({ id: 'breaking', batch_type: 'breaking', hotspots: [{ id: 8, title: '突发事件' }] }),
    listHotspotMaterials: () => materials, listCandidateSources: () => [],
  };
  const groups = eventGroupsForCandidate({ store, candidate, workspaceRoot: '.' });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].hotspots[0].sourceDoc.content, '报道正文');
  assert.match(readArticleSourceInput({ store, candidate, workspaceRoot: '.' }).sourceText, /报道正文/);
});

test('明确的事件与工具图文路由优先于链接猜测', () => {
  const candidate = { articles: [{ url: 'https://github.com/example/tool' }] };
  assert.equal(contentTypeForSocialRoute({ ...candidate, tracks: [{ track: 'social_cards', output_mode: 'wechat-event-cards' }] }), 'event');
  assert.equal(contentTypeForSocialRoute({ ...candidate, material_type: 'repository' }), 'repository');
});
