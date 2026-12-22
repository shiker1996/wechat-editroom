import test from 'node:test';
import assert from 'node:assert/strict';
import { readerDiscussionSource, fetchPublicReaderReactions } from '../server/features/articles/application/public-reader-reactions.mjs';

const response = data => ({ ok: true, json: async () => data });

test('识别公开讨论链接，拒绝伪装域名', () => {
  assert.deepEqual(readerDiscussionSource('https://news.ycombinator.com/item?id=123'), { provider: 'Hacker News', id: '123' });
  assert.deepEqual(readerDiscussionSource('https://bsky.app/profile/test.bsky.social/post/abc123'), { provider: 'Bluesky', actor: 'test.bsky.social', key: 'abc123' });
  assert.equal(readerDiscussionSource('https://bsky.app.evil.example/profile/test/post/abc'), null);
});

test('HN 评论清理 HTML，跳过删除项并保留原文链接', async () => {
  const data = { 1: { type: 'story', kids: [2, 3] }, 2: { id: 2, text: '<p>A &amp; B</p>', by: 'reader', time: 100 }, 3: { deleted: true } };
  const result = await fetchPublicReaderReactions({ provider: 'Hacker News', id: '1' }, async url => response(data[String(url).match(/(\d+)\.json/)[1]]));
  assert.equal(result.comments.length, 1);
  assert.equal(result.comments[0].text, 'A & B');
  assert.equal(result.comments[0].url, 'https://news.ycombinator.com/item?id=2');
});

test('Bluesky 解析作者并读取回复，接口失败向上报告', async () => {
  const result = await fetchPublicReaderReactions({ provider: 'Bluesky', actor: 'test.bsky.social', key: 'abc' }, async url => {
    if (String(url).includes('resolveHandle')) return response({ did: 'did:plc:test' });
    assert.match(decodeURIComponent(String(url)), /at:\/\/did:plc:test\/app.bsky.feed.post\/abc/);
    return response({ thread: { post: {}, replies: [{ post: { uri: 'at://did:plc:r/app.bsky.feed.post/xyz', author: { did: 'did:plc:r', handle: 'reader' }, record: { text: '观点' }, likeCount: 2 } }] } });
  });
  assert.equal(result.comments[0].text, '观点');
  assert.equal(result.comments[0].url, 'https://bsky.app/profile/did:plc:r/post/xyz');
  await assert.rejects(fetchPublicReaderReactions({ provider: 'Hacker News', id: '1' }, async () => ({ ok: false, status: 503 })), /503/);
});

test('文章仅匹配同一 URL，带查询参数的链接不发送至搜索服务', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return response({ hits: [{ objectID: '123', url: 'https://other.example/' }] }); };
  assert.equal((await fetchPublicReaderReactions({ provider: 'Hacker News search', url: 'https://example.com/article' }, fetchImpl)).comments.length, 0);
  await fetchPublicReaderReactions({ provider: 'Hacker News search', url: 'https://example.com/article?token=secret' }, fetchImpl);
  assert.equal(calls, 1);
});
