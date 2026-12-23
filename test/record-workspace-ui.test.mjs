import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('创作记录在总览工作区展示并关闭来源抽屉', () => {
  const html = read('../public/index.html');
  const drawer = read('../public/src/views/batch-drawer.js');
  const dashboard = read('../public/src/views/dashboard.js');
  assert.match(html, /id="record-workspace"[^>]*hidden/);
  assert.match(drawer, /#batch-drawer\[open\], #radar-event-drawer\[open\]/);
  assert.match(drawer, /dashboard\/record\/\$\{encodeURIComponent\(id\)\}/);
  assert.match(drawer, /workspace \? "#record-detail" : "#batch-detail"/);
  assert.match(dashboard, /openBatch\(selected\.id, "workspace"\)/);
  assert.match(drawer, /overview\/social/);
});
