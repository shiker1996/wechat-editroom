import test from 'node:test';
import assert from 'node:assert/strict';
import { radarEventSources, radarSourceMark } from '../public/src/core/radar-source-badges.js';

test('事件来源按来源键去重，保留不同来源名称', () => {
  const sources = radarEventSources({ items: [
    { origins: [{ source: 'rsshub:/ithome/it', label: 'IT之家' }, { source: 'rsshub:/juejin/aicoding', label: '掘金 · AI 编程' }] },
    { origins: [{ source: 'rsshub:/ithome/it', label: 'IT之家' }] },
    { origin_keys: '["direct:https://example.org/feed"]' },
  ] });
  assert.deepEqual(sources.map(source => source.label), ['IT之家', '掘金 · AI 编程', 'direct:https://example.org/feed']);
  assert.equal(radarSourceMark('IT之家 · 24h 热榜'), 'IT');
  assert.equal(radarSourceMark('Hacker News · 最新'), 'HN');
  assert.equal(radarSourceMark('掘金 · AI 编程'), '掘');
  assert.equal(radarSourceMark('@OpenAI'), 'OP');
  assert.deepEqual(radarEventSources({ items: [{ origin_keys: 'invalid' }] }), []);
});
