import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
const css = read('public/styles/topics-accessibility.css');
const built = read('public/assets/styles/topics.css');
const overview = read('public/src/views/topic-overview.js');

test('选题池改为上中下排列，宽屏下每个池的候选卡按多列栅格排布', () => {
  assert.match(css, /#pool-overview \.pool-grid \{ display: grid; grid-template-columns: minmax\(0, 1fr\); gap: 16px; align-items: start; \}/);
  assert.doesNotMatch(css, /#pool-overview \.pool-grid \{[^}]*repeat\(3, minmax\(0, 1fr\)\)/, '选题池不再使用三栏并排');
  assert.match(css, /#pool-overview \.pool-column \.candidate-list \{ grid-template-columns: repeat\(auto-fill, minmax\(300px, 1fr\)\); gap: 12px; align-items: start; \}/);
  assert.match(css, /@media \(max-width: 820px\) \{[\s\S]*?#pool-overview \.pool-column \.candidate-list \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(built, /#pool-overview \.pool-grid \{ display: grid; grid-template-columns: minmax\(0, 1fr\);/);
  assert.doesNotMatch(built, /#pool-overview \.pool-grid \{[^}]*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(overview, /文章、图文、贴文按上中下排列/, '工具栏明确说明上中下排列');
  assert.match(overview, /没有候选的选题池会自动折叠/);
});

test('空选题池默认折叠为一行摘要，点击展开/收起；有候选或加载失败的池保持展开', () => {
  assert.match(css, /#pool-overview \.pool-column\[data-pool-collapsed="true"\] \.pool-column-body \{ display: none; \}/);
  assert.match(css, /#pool-overview \.pool-column\[data-pool-collapsed="true"\] \.pool-collapsed-note \{ display: inline; \}/);
  assert.match(css, /#pool-overview \.pool-column\[data-pool-collapsed="true"\] \{ padding: 11px 14px; background: var\(--surface-subtle, var\(--paper\)\); box-shadow: none; \}/);
  assert.match(css, /#pool-overview \.pool-collapse-toggle\[hidden\] \{ display: none; \}/);
  assert.match(css, /#pool-overview \.pool-column-head-tools \{[^}]*margin-left: auto;/);
  assert.match(overview, /const userExpandedEmptyPools = new Set\(\);/);
  assert.match(overview, /const empty = rows !== null && rows.length === 0;/);
  assert.match(overview, /if \(toggle\) toggle\.hidden = !empty;/);
  assert.match(overview, /setPoolCollapsed\(track, empty && !userExpandedEmptyPools\.has\(track\)\);/);
  assert.match(overview, /if \(!empty\) userExpandedEmptyPools\.delete\(track\);/);
  assert.match(overview, /if \(collapsed\) userExpandedEmptyPools\.add\(track\);\s*\n\s*else userExpandedEmptyPools\.delete\(track\);\s*\n\s*setPoolCollapsed\(track, !collapsed\);/);
  assert.match(overview, /const toggle = event\.target\.closest\("\[data-pool-toggle\]"\);\s*\n\s*if \(toggle\) togglePool\(toggle\.dataset\.poolToggle\);/);
  assert.match(overview, /data-pool-collapsed-note/);
  for (const track of ['article', 'social_cards', 'micro_post']) {
    assert.ok(overview.includes(`data-pool-toggle="${track}"`));
    assert.ok(overview.includes(`id="pool-body-${track}"`));
  }
  // 刷新选题后仍遵守用户的展开选择；切换视图重新渲染时重置为空池默认折叠。
  assert.match(overview, /root\.innerHTML = poolShell\(batch\);\s*\n\s*userExpandedEmptyPools\.clear\(\);/);
  // 深链在桌面端也会滚动到目标池；空池折叠后目标仍然定位。
  assert.match(overview, /if \(selectedTrack !== "article"\) \{\s*\n\s*requestAnimationFrame\(\(\) => document\.getElementById\(`pool-panel-\$\{selectedTrack\}`\)\?\.scrollIntoView/);
  assert.doesNotMatch(overview, /max-width: 1199px/, '深链定位不再只在窄屏生效');
});
