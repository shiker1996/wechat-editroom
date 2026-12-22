import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setCredentialFields } from '../server/platform/tools/remote-credentials.mjs';
import { probeModelConnection } from '../server/platform/llm/model-connection-probe.mjs';

test('供应商无需模型即可测试，凭据只发送到配置地址', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connection-probe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = { test: { baseUrl: 'https://example.com/v1' } };
  const input = { root, connections, id: 'test' };
  assert.equal((await probeModelConnection(input)).code, 'CONNECTION_NOT_CONFIGURED');
  setCredentialFields(root, 'test', 'model-connection-test', { apiKey: 'secret' });
  const result = await probeModelConnection({ ...input, fetchImpl: async (url, options) => {
    assert.equal(String(url), 'https://example.com/v1/models');
    assert.equal(options.headers.authorization, 'Bearer secret');
    return { ok: true, status: 200, json: async () => ({ data: [{ id: 'm' }] }) };
  } });
  assert.equal(result.modelCount, 1);
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.equal((await probeModelConnection({ ...input, fetchImpl: async () => ({ status: 404 }) })).code, 'MODEL_LIST_UNSUPPORTED');
  assert.equal((await probeModelConnection({ ...input, fetchImpl: async () => ({ status: 401 }) })).code, 'CONNECTION_AUTH_FAILED');
  assert.equal((await probeModelConnection({ ...input, fetchImpl: async () => { throw Error('network'); } })).code, 'CONNECTION_NETWORK_ERROR');
});
