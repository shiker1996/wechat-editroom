import test from 'node:test';
import assert from 'node:assert/strict';
import { handleTaskRoutes } from '../server/platform/http/routes/task-routes.mjs';
import { executeJianziTool, findJianziTool } from '../scripts/agent-integration/tools.mjs';

test('旧采集记录生成入口返回迁移提示', async () => {
  for (const operation of ['tag', 'research', 'auto', 'event-cards']) {
    let result;
    await handleTaskRoutes({
      request: { method: 'POST' }, response: {},
      pathname: `/api/batches/old/ai/${operation}`,
      store: { getBatch: () => ({ batch_type: 'regular', curation_mode: '', hotspots: [{}] }) },
      json: (_, status, data) => { result = { status, data }; },
    });
    assert.equal(result.status, 410);
    assert.equal(result.data.code, 'LEGACY_BATCH_FLOW_RETIRED');
  }
});

test('内部模型工具要求显式选择并公布参数', async () => {
  for (const name of ['jianzi_article_generate', 'jianzi_article_typeset', 'jianzi_cover_generate']) {
    assert.ok(findJianziTool(name).inputSchema.required.includes('useWorkbenchModel'));
    await assert.rejects(executeJianziTool({}, name, {}), { code: 'WORKBENCH_MODEL_INTENT_REQUIRED' });
  }
});
