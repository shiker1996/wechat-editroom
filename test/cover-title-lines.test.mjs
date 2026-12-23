import assert from 'node:assert/strict';
import test from 'node:test';

import { COVER_LIMITS, coverSpecFromTheme, splitTitleLines, validateCoverSpec } from '../server/shared/themes/cover-components.mjs';

test('标题断行把标点处的断点限制在每行字数上限内', () => {
  const title = '追热点总慢半拍？问题不在手速，在流程';
  const lines = splitTitleLines(title);

  assert.deepEqual(lines, ['追热点总慢半拍？', '问题不在手速，在流程']);
  assert.ok(lines.every((line) => [...line].length <= COVER_LIMITS.lineChars));
  assert.equal(lines.join(''), title);
});

test('15 字断行边界不会让封面方案在填充标题后失效', () => {
  const title = '追热点总慢半拍？问题不在手速，在流程';
  const themeSpec = {
    layout: 'side-panel',
    components: [
      { type: 'canvas', colorRole: 'page' },
      { type: 'title', align: 'left' },
      { type: 'subtitle', withBar: true },
      { type: 'meta' },
    ],
  };
  const spec = coverSpecFromTheme(themeSpec, {
    title,
    subtitle: '群里已经刷屏了，你才刚打开搜索框。',
    brand: '橙序员 · 2026.12',
  });

  assert.ok(spec);
  assert.deepEqual(validateCoverSpec(spec, title).issues, []);
});
