import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { probeHtmlLayout } from '../server/platform/browser/html-layout-probe.mjs';

test('布局探针在后台请求持续进行时仍能测量已加载页面', async (t) => {
  let requests = 0;
  const server = http.createServer(() => { requests++; });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  const html = `<div class="page">可见正文</div><script>fetch('http://127.0.0.1:${port}/pending', {mode:'no-cors'});</script>`;
  const pages = await probeHtmlLayout({ html, pageSelector: '.page' });
  assert.equal(pages.length, 1);
  assert.ok(requests > 0, '后台请求应已到达测试服务器');
});
