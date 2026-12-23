import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';

function setup(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return { store, radar: new Radar(store, async () => []) };
}

test('公众号长链会话参数变化时跨轮次复用素材，保留来源', t => {
  const { store, radar } = setup(t);
  const base = 'https://mp.weixin.qq.com/s?__biz=abc&mid=123&idx=2&sn=0123456789abcdef0123456789abcdef';
  const item = { title: '公众号报道', url: base + '&chksm=one&sessionid=one' };
  assert.equal(radar.save('wechat:one', '公众号', [item]).added, 1);
  const result = radar.save('wechat:two', '转载来源', [{ ...item, url: base + '&chksm=two&sessionid=two' }]);
  assert.deepEqual(result, { added: 0, duplicates: 1 });
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_items').get().n, 1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_origins').get().n, 2);
});

test('同来源同标题但公众号文章身份不同必须保留', t => {
  const { radar } = setup(t);
  const item = { title: '轻微事故不用愁 视频快处解民忧', publishedAt: '2026-12-23T00:00:00Z', summary: '相同摘要也不能覆盖明确不同的文章身份。'.repeat(3) };
  const items = [1, 2].map(mid => ({ ...item, url: 'https://mp.weixin.qq.com/s?__biz=abc&mid=' + mid + '&idx=1' }));
  assert.equal(radar.save('wechat:one', '公众号', items).added, 2);
});

test('头条热榜曝光参数变化按主题 ID 匹配', t => {
  const { radar } = setup(t);
  const item = { title: '上海出租汽车新规', url: 'https://www.toutiao.com/trending/123?log_pb=one' };
  radar.save('hot', '热榜', [item]);
  assert.equal(radar.save('hot', '热榜', [{ ...item, url: item.url.replace('one', 'two') }]).duplicates, 1);
});

test('无稳定 ID 时同来源标题、摘要和发布时间共同匹配', t => {
  const { radar } = setup(t);
  const item = { title: '某机构发布重要研究报告', summary: '这是一段足够长的报道摘要用于核对是否为同一篇文章。'.repeat(2), publishedAt: '2026-12-23T00:00:00Z', url: 'https://example.org/a' };
  radar.save('feed:one', '来源', [item]);
  assert.equal(radar.save('feed:one', '来源', [{ ...item, url: 'https://example.org/b' }]).duplicates, 1);
  assert.equal(radar.save('feed:two', '其他来源', [{ ...item, url: 'https://example.org/c' }]).added, 1);
  assert.equal(radar.save('feed:one', '来源', [{ ...item, url: 'https://example.org/d', publishedAt: '2026-12-24T00:00:00Z' }]).added, 1);
});

test('已有素材启动时补建身份索引', t => {
  const { store } = setup(t);
  store.db.prepare('INSERT INTO radar_items(url,title,summary,first_seen,last_seen) VALUES(?,?,?,?,?)')
    .run('https://www.toutiao.com/trending/456?log_pb=old', '旧素材', '', 1, 1);
  const radar = new Radar(store, async () => []);
  assert.equal(radar.save('hot', '热榜', [{ title: '旧素材', url: 'https://www.toutiao.com/trending/456?log_pb=new' }]).duplicates, 1);
});
