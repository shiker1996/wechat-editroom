import test from 'node:test';
import assert from 'node:assert/strict';
import { modelTestReadiness, handleModelRoutes } from '../server/platform/http/routes/model-routes.mjs';

test('模型测试区分缺少模型、停用和缺少凭据', () => {
  assert.equal(modelTestReadiness({ providers: [] }).code, 'MODEL_NOT_CONFIGURED');
  const list = { defaultProvider: 'a', providers: [{ name: 'a', model: 'm', enabled: false, configured: true }] };
  assert.equal(modelTestReadiness(list).code, 'MODEL_DISABLED');
  list.providers[0].enabled = true;
  list.providers[0].configured = false;
  assert.equal(modelTestReadiness(list).code, 'MODEL_CREDENTIALS_MISSING');
  list.providers[0].configured = true;
  assert.deepEqual(modelTestReadiness(list), { provider: 'a' });
  assert.equal(modelTestReadiness(list, 'unknown').code, 'MODEL_NOT_CONFIGURED');
});

test('配置不完整时不发起模型调用', async () => {
  let status, result;
  await handleModelRoutes({
    request: { method: 'POST' }, pathname: '/api/models/test', response: {},
    body: async () => ({ provider: 'missing' }),
    models: { listProviders: () => ({ providers: [] }), complete: () => { throw new Error('unexpected call'); } },
    json: (_, code, data) => { status = code; result = data; },
  });
  assert.equal(status, 409);
  assert.equal(result.code, 'MODEL_NOT_CONFIGURED');
});
