import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { readFileSync } from 'node:fs';
import { executeJianziTool, JIANZI_TOOLS } from '../scripts/agent-integration/tools.mjs';

const { version: appVersion } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function clientFixture() {
  const calls = [];
  const client = {
    async get(path) {
      calls.push(['get', path]);
      if (path.includes('/health')) return { appVersion };
      if (path.endsWith('/catalog')) return { items: [
        { type: 'model-connection', id: 'test', state: { configured: true, values: { apiKey: '__configured__' } } },
        { type: 'system', id: 'workbench', state: {} },
      ] };
      return { values: { label: 'Original', baseUrl: 'https://example.com', apiKey: '__configured__' } };
    },
    async post(path, body) {
      calls.push(['post', path, body]);
      return path === '/api/models/test' ? { provider: body.provider, model: 'test-model' } : { id: 'test', item: { state: { configured: true } } };
    },
    async put(path, body) { calls.push(['put', path, body]); return { configured: true, values: body }; },
  };
  return { client, calls, context: { projectRoot: os.tmpdir() } };
}

test('模型工具列出脱敏状态并限制系统配置范围', async () => {
  const { client, context } = clientFixture();
  const result = await executeJianziTool(client, 'jianzi_model_configuration_list', {}, context);
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.items[0].values.apiKey, { configured: true });
  await assert.rejects(executeJianziTool(client, 'jianzi_model_configuration_save', {
    type: 'system', id: 'workbench', configuration: {},
  }, context), /资源无效/);
  assert.ok(JIANZI_TOOLS.some(tool => tool.name === 'jianzi_model_connection_test'));
});

test('模型创建不返回密钥，更新保留原字段，测试指定模型', async () => {
  const { client, calls, context } = clientFixture();
  const created = await executeJianziTool(client, 'jianzi_model_configuration_create', {
    type: 'model-connection', configuration: { label: 'Test', apiKey: 'private-key' },
  }, context);
  assert.equal(JSON.stringify(created).includes('private-key'), false);
  const saved = await executeJianziTool(client, 'jianzi_model_configuration_save', {
    type: 'model-connection', id: 'test', configuration: { label: 'Updated' },
  }, context);
  assert.equal(calls.find(call => call[0] === 'put')[2].baseUrl, 'https://example.com');
  assert.deepEqual(saved.values.apiKey, { configured: true });
  assert.equal((await executeJianziTool(client, 'jianzi_model_connection_test', { provider: 'test' }, context)).success, true);
});
