import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ModelGateway } from '../server/platform/llm/gateway.mjs';
import { testConfigurationResolver } from './helpers/gateway-configuration.mjs';

test.afterEach(() => { delete process.env.TEST_CHAT_SEARCH_KEY; });

test('complete 将模型联网开关透传给 Chat Completions 负载', async () => {
  process.env.TEST_CHAT_SEARCH_KEY = 'secret';
  let body;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      body = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chat-search', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const model = new ModelGateway({ llm: {
      defaultProvider: 'test', requestTimeoutMs: 2000, safetyReserveTokens: 32, recentMessageCount: 8,
      providers: { test: { label: 'Test', protocol: 'chat_completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        model: 'mock', apiKeyEnv: 'TEST_CHAT_SEARCH_KEY', contextWindow: 32000, maxOutputTokens: 1200,
        supportsJsonMode: false, webSearchConfig: { payloadKey: 'enable_search', payloadValue: true } } },
    } }, { recordModelCall() { return 1; } }, testConfigurationResolver);
    const result = await model.complete({
      purpose: 'topic-evidence-search', thinking: false, webSearch: true,
      messages: [{ role: 'user', content: '查询官方公告' }],
    });
    assert.equal(result.content, 'ok');
    assert.equal(body.enable_search, true);
    assert.equal(body.messages.at(-1).content, '查询官方公告');
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
