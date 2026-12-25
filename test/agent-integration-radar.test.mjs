import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeJianziTool, findJianziTool, JIANZI_TOOLS } from '../scripts/agent-integration/tools.mjs';
import { JIANZI_TOOLS as bundledTools } from '../agent-integrations/dsh-workbench/shared/tools.mjs';
import { APP_VERSION } from '../server/platform/version.mjs';

const context = { projectRoot: path.join(os.tmpdir(), 'jianzi-radar-test-no-project') };
function client() {
  const calls = [];
  return { calls, baseUrl: 'http://127.0.0.1:4317',
    async get(url) {
      if (url === '/api/system/health?target=version') return { appVersion: APP_VERSION };
      calls.push(['GET', url]); return { items: [], more: false };
    },
    async post(url, body) { calls.push(['POST', url, body]); return { ok: true, id: 'job-1' }; },
  };
}

test('雷达工具与 DSH 工具目录一致', () => {
  assert.deepEqual(bundledTools.map(t => t.name), JIANZI_TOOLS.map(t => t.name));
  for (const name of ['jianzi_radar_items','jianzi_radar_sources','jianzi_radar_curated_create','jianzi_daily_get','jianzi_daily_generate']) assert.ok(findJianziTool(name));
  assert.equal(findJianziTool('jianzi_radar_items').readOnlyHint, true);
  assert.equal(findJianziTool('jianzi_daily_generate').openWorldHint, true);
});

test('旧采集批次、批次排名与旧外部评分提交工具已下线，主写作 Skill 指向热点雷达', () => {
  const removed = [
    'jianzi_batch_collect', 'jianzi_batch_auto_research', 'jianzi_batch_ranking',
    'jianzi_batch_social_ranking', 'jianzi_batch_selection_trace',
    'jianzi_batch_research_submit', 'jianzi_batch_research_get',
  ];
  for (const name of removed) assert.equal(findJianziTool(name), undefined, `${name} 不应再暴露给外部 Agent`);
  for (const name of ['jianzi_radar_items', 'jianzi_radar_curated_create', 'jianzi_topic_overview', 'jianzi_research_stage_prepare']) assert.ok(findJianziTool(name));
  for (const file of ['agent-integrations/skills/jianzi-topic-to-article/SKILL.md', 'agent-integrations/skills/jianzi-radar-discovery/SKILL.md']) {
    const text = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const name of removed) assert.ok(!text.includes(name), `${file} 不应再引导调用已下线的 ${name}`);
    assert.match(text, /热点雷达/);
  }
  assert.match(fs.readFileSync(new URL('../agent-integrations/skills/jianzi-topic-to-article/SKILL.md', import.meta.url), 'utf8'), /热点雷达是唯一选题与素材入口/);
});

test('雷达分页和早报范围映射到现有接口', async () => {
  const c = client();
  await executeJianziTool(c, 'jianzi_radar_items', { mode: 'rising', page: 2, category: 'AI 产品' }, context);
  await executeJianziTool(c, 'jianzi_daily_get', { preset: '48h', from: 123, to: 456 }, context);
  const first = new URL(c.calls[0][1], c.baseUrl);
  assert.equal(first.pathname, '/api/radar/items');
  assert.equal(first.searchParams.get('mode'), 'rising');
  assert.equal(first.searchParams.get('page'), '2');
  assert.equal(first.searchParams.get('category'), 'AI 产品');
  assert.equal(c.calls[1][1], '/api/daily?from=123&to=456&preset=48h');
});

test('选中雷达素材创建创作记录并返回入口', async () => {
  const c = client();
  const result = await executeJianziTool(c, 'jianzi_radar_curated_create', { eventIds: ['evt-1'], topicIds: [4], title: '选题' }, context);
  assert.deepEqual(c.calls[0], ['POST', '/api/batches/curated', { title: '选题', date: undefined, note: undefined, radarLink: { eventIds: ['evt-1'], topicIds: [4] } }]);
  assert.equal(result.artifactEntries[0].type, 'overview');
});

test('雷达创作只使用自动分流，不接受手动方向', async () => {
  const c = client();
  await assert.rejects(executeJianziTool(c, 'jianzi_radar_curated_create', { eventIds: ['evt-1'], outputKind: 'tool_cards' }, context));
  await assert.rejects(executeJianziTool(c, 'jianzi_radar_curated_create', { eventIds: ['evt-1'], outputKind: 'invalid' }, context));
  assert.equal(c.calls.length, 0);
});

test('来源配置、事件反馈和早报生成保持各自状态边界', async () => {
  const c = client();
  await executeJianziTool(c, 'jianzi_radar_source_configure', { key: 'rss:one', mode: 'auto', role: 'fact', minutes: 0 }, context);
  await executeJianziTool(c, 'jianzi_radar_feedback', { eventId: 'evt-1', verdict: 'useful' }, context);
  await executeJianziTool(c, 'jianzi_daily_generate', { provider: 'local-model', eventIds: ['e1','e2'], preset: '24h', outputKind: 'social' }, context);
  assert.deepEqual(c.calls[0], ['POST','/api/radar/configure',{ key:'rss:one',mode:'auto',role:'fact',minutes:0 }]);
  assert.equal(c.calls[1][1], '/api/radar/feedback');
  assert.equal(c.calls[2][1], '/api/daily');
  assert.equal(c.calls[2][2].outputKind, 'social');
});

test('选题总览分别读取文章池和图文池', async () => {
  const c = client();
  const result = await executeJianziTool(c, 'jianzi_topic_overview', { batchId: 'batch-1' }, context);
  assert.equal(result.batchId, 'batch-1');
  assert.deepEqual(c.calls, [
    ['GET','/api/batches/batch-1/candidates?track=article&kind=all'],
    ['GET','/api/batches/batch-1/candidates?track=social_cards&kind=all'],
  ]);
});

test('无效选择不会写入或启动任务', async () => {
  const c = client();
  for (const [name, args] of [
    ['jianzi_radar_items', { page: -1 }],
    ['jianzi_radar_curated_create', {}],
    ['jianzi_radar_curated_create', { topicIds: [0] }],
    ['jianzi_daily_generate', { provider: 'model', eventIds: ['e1'] }],
    ['jianzi_daily_generate', { eventIds: ['e1','e2'] }],
    ['jianzi_radar_follow', { eventId: 'e1' }],
    ['jianzi_radar_source_configure', { key: 'rss:one', minutes: 0 }],
  ]) await assert.rejects(executeJianziTool(c, name, args, context));
  assert.deepEqual(c.calls, []);
});
