import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('早报按事件分类筛选并保留事件选择', () => {
  const html=fs.readFileSync('public/index.html','utf8');
  const js=fs.readFileSync('public/src/views/daily.js','utf8');
  assert.match(html,/id="daily-category-filter"/);
  assert.match(js,/item\.category \|\| "未分类"/);
  assert.match(js,/selectedCategory = event\.target\.value;\s*renderEvents\(\)/);
  const handler=js.split('getElementById("daily-category-filter").addEventListener')[1].split('getElementById("daily-event-list").addEventListener')[0];
  assert.doesNotMatch(handler,/selectedEvents\.clear|selectedEvents =/);
});
