import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const system = read('public/styles/design-system.css');

test('公共设计系统接入工作台样式构建', () => {
  assert.match(read('scripts/build/build-styles.mjs'), /'design-system\.css'/);
  assert.ok(read('public/assets/styles/common.css').includes(system.trim()));
});

test('设计系统包含主题、焦点和窄屏操作状态', () => {
  assert.match(system, /data-ui-theme="dark"/);
  assert.match(system, /:focus-visible/);
  assert.match(system, /@media \(max-width: 760px\)/);
  assert.match(system, /min-height: 44px/);
  assert.match(system, /prefers-reduced-motion/);
});
