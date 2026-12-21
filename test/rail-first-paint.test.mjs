import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('移动导航控件在首屏公共样式中默认隐藏', () => {
  const common = readFileSync(new URL('../public/assets/styles/common.css', import.meta.url), 'utf8');
  assert.match(common, /\.mobile-rail-toggle, \.mobile-rail-close, \.rail-backdrop \{ display: none; \}/);
});
