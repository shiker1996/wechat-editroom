import test from 'node:test';
import assert from 'node:assert/strict';
import { probeHtmlLayout } from '../server/platform/browser/html-layout-probe.mjs';

test('布局探针等待页面加载并释放共享浏览器中的页面', async () => {
  const calls = [];
  const page = {
    setViewport: async () => {},
    setContent: async (html, options) => { calls.push({ html, options }); },
    evaluateHandle: async () => { calls.push('fonts'); },
    evaluate: async () => [],
    close: async () => { calls.push('close'); },
  };
  const result = await probeHtmlLayout({
    html: '<div class="page">正文</div>',
    pageSelector: '.page',
    sharedBrowser: { newPage: async () => page },
  });
  assert.deepEqual(result, []);
  assert.equal(calls[0].options.waitUntil, 'load');
  assert.deepEqual(calls.slice(1), ['fonts', 'close']);
});
