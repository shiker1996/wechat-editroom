import test from 'node:test';
import assert from 'node:assert/strict';
import { describeBatchSourceGroups, selectBatchSourceGroups } from '../server/features/collection/application/batch-source-selection.mjs';

test('批次采集能力只把已启用的来源类型标记为可执行', () => {
  const groups = describeBatchSourceGroups([
    { source_type: 'rsshub', enabled: true },
    { source_type: 'reddit', enabled: false },
    { source_type: 'github', enabled: false },
  ]);
  assert.deepEqual(groups.map((item) => [item.id, item.ready, item.enabledSourceCount]), [
    ['reddit', false, 0],
    ['paper', false, 0],
    ['rsshub', true, 1],
    ['x', false, 0],
    ['wechat', false, 0],
    ['github', false, 0],
    ['github-ai', false, 0],
    ['weibo-hot', false, 0],
  ]);
});

test('旧客户端仍发送全量来源时，后端只选择有启用实例的来源组', () => {
  const result = selectBatchSourceGroups(['reddit', 'rsshub', 'github'], [
    { source_type: 'rsshub', enabled: true },
  ]);
  assert.deepEqual(result.selected, ['rsshub']);
  assert.deepEqual(result.skipped, ['reddit', 'github']);
});

test('X 和微信公众号来源进入独立批次组，不被 RSSHub 合并', () => {
  const result = selectBatchSourceGroups(['rsshub', 'x', 'wechat'], [
    { source_type: 'rsshub', enabled: true },
    { source_type: 'x', enabled: true },
    { source_type: 'wechat', enabled: true },
  ]);
  assert.deepEqual(result.selected, ['rsshub', 'x', 'wechat']);
  assert.equal(result.available.find((item) => item.id === 'rsshub')?.enabledSourceCount, 1);
  assert.equal(result.available.find((item) => item.id === 'x')?.enabledSourceCount, 1);
  assert.equal(result.available.find((item) => item.id === 'wechat')?.enabledSourceCount, 1);
});

test('没有已启用来源时不允许创建采集任务', () => {
  const result = selectBatchSourceGroups(undefined, [
    { source_type: 'rsshub', enabled: false },
  ]);
  assert.deepEqual(result.selected, []);
  assert.deepEqual(result.available.filter((item) => item.ready), []);
});

test('RSSHub 未安装时不会把已有 RSSHub 来源放进批次', () => {
  const result = selectBatchSourceGroups(['rsshub'], [
    { source_type: 'rsshub', enabled: true },
  ], { rsshubReady: false, rsshubReason: '尚未安装 RSSHub' });
  assert.deepEqual(result.selected, []);
  assert.equal(result.available.find((item) => item.id === 'rsshub')?.reason, '尚未安装 RSSHub');
});

test('微博热搜博文来源进入独立批次组，并同样依赖 RSSHub', () => {
  const sources = [
    { source_type: 'rsshub', enabled: true },
    { source_type: 'weibo-hot', enabled: true },
  ];
  const result = selectBatchSourceGroups(['rsshub', 'weibo-hot'], sources);
  assert.deepEqual(result.selected, ['rsshub', 'weibo-hot']);
  assert.equal(result.available.find((item) => item.id === 'rsshub')?.enabledSourceCount, 1);
  assert.equal(result.available.find((item) => item.id === 'weibo-hot')?.enabledSourceCount, 1);
  const blocked = selectBatchSourceGroups(['weibo-hot'], sources, { rsshubReady: false, rsshubReason: 'RSSHub 不可用' });
  assert.deepEqual(blocked.selected, []);
  assert.equal(blocked.available.find((item) => item.id === 'weibo-hot')?.reason, 'RSSHub 不可用');
});
