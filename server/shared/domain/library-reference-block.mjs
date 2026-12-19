// 素材引用区块兼容工具。
// 新版本文章绑定已改为独立数据库字段 library_bindings_json，不再写入正文；
// 本工具仅用于：(1) 迁移/读取历史单标记区块；(2) 兼容显式成对标记 <!-- library-manifest:ID --> ... <!-- /library-manifest:ID -->。
const PAIRED_PATTERN = /<!--\s*library-manifest:([^\s>]+)\s*-->([\s\S]*?)<!--\s*\/library-manifest:\1\s*-->/g;
const LEGACY_ROLES = new Set(['evidence', 'background', 'opinion', 'counter', 'reference_image', 'illustration']);
const LEGACY_ITEM = /^- \[(evidence|background|opinion|counter|reference_image|illustration)\] /;
const LEGACY_SOURCE = /^  来源：素材中心 #\d+ rev \d+/;
const HEADING = '### 素材引用';

function lineAt(text, start) {
  const end = text.indexOf('\n', start);
  return { end: end === -1 ? text.length : end, next: end === -1 ? text.length : end + 1, text: text.slice(start, end === -1 ? text.length : end) };
}

// 旧版 renderBindingBlock 结构：!-- marker --\n\n### 素材引用\n\n- [role] 标题...
//   > 摘录...
//   来源：素材中心 #id rev N...
// 仅消费“合法角色 + 至少一行来源行”的完整条目组；任务列表、普通列表、无来源的普通条目一律保留。
function scanLegacyBlocks(text) {
  const blocks = [];
  const markerPattern = /<!--\s*library-manifest:([^\s>]+)\s*-->/g;
  let match;
  while ((match = markerPattern.exec(text))) {
    let cursor = lineAt(text, match.index).next;
    let probe = cursor;
    let line = lineAt(text, probe);
    while (probe < text.length && !line.text.trim()) { probe = line.next; line = lineAt(text, probe); }
    if (line.text.trim() !== HEADING) continue;
    let end = line.next;
    let consumedAny = false;
    // 仅允许条目组之间的空行；逐组验证“标题行 + 可选摘录续行 + 来源行”。
    while (end < text.length) {
      let look = end;
      while (look < text.length && !lineAt(text, look).text.trim()) look = lineAt(text, look).next;
      if (look >= text.length) break;
      const item = lineAt(text, look);
      if (!LEGACY_ITEM.test(item.text)) break;
      let cursorItem = item.next;
      let continuation = lineAt(text, cursorItem);
      while (cursorItem < text.length && continuation.text.startsWith('  > ')) { cursorItem = continuation.next; continuation = lineAt(text, cursorItem); }
      const source = lineAt(text, cursorItem);
      if (!LEGACY_SOURCE.test(source.text)) break;
      end = source.next;
      consumedAny = true;
    }
    if (!consumedAny) continue;
    blocks.push({ manifestId: match[1], start: cursor, end, markerStart: match.index, headingStart: probe, raw: text.slice(match.index, end).replace(/\n$/, '') });
    markerPattern.lastIndex = end;
  }
  return blocks;
}

function collectBlocks(text) {
  const paired = [...text.matchAll(PAIRED_PATTERN)].map((match) => ({
    kind: 'paired', manifestId: match[1], start: match.index, end: match.index + match[0].length,
    raw: match[0], text: match[2].trim(), legacy: false,
  }));
  const legacy = scanLegacyBlocks(text).map((block) => {
    const overlaps = paired.some((range) => block.markerStart < range.end && block.end > range.start);
    return { ...block, kind: 'legacy', legacy: true, overlaps, text: text.slice(block.headingStart, block.end).replace(/^### 素材引用\s*/, '').trim() };
  }).filter((block) => !block.overlaps);
  return [...paired, ...legacy].sort((a, b) => a.start - b.start);
}

export function extractLibraryReferenceBlocks(content) {
  return collectBlocks(String(content ?? '')).map((block) => ({ manifestId: block.manifestId, text: block.text, raw: block.raw, legacy: block.legacy }));
}

export function stripLibraryReferenceBlocks(content) {
  const text = String(content ?? '');
  const blocks = collectBlocks(text);
  if (!blocks.length) return text; // 没有任何内部引用时逐字符保持原内容（含尾部空白与连续空行），保证正文哈希不变。
  const ranges = blocks.map((block) => {
    if (block.kind === 'paired') return { start: block.start, end: block.end };
    // 旧版追加时在标记前写入 "\n\n"；只回退这两个分隔换行，保留原文自身的尾部空白。
    let start = block.markerStart;
    if (text.slice(Math.max(0, start - 2), start) === '\n\n') start -= 2; else if (text[start - 1] === '\n') start -= 1;
    return { start, end: block.end };
  }).sort((a, b) => a.start - b.start);
  let output = '';
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue;
    output += text.slice(cursor, range.start);
    cursor = range.end;
    const beforeHasContent = output.length > 0;
    const rest = text.slice(cursor);
    if (beforeHasContent && rest.trim()) {
      // 仅处理被移除区块相邻的换行：两侧都有正文时保留一个段落分隔。
      output = output.replace(/\n+$/, '');
      cursor += rest.match(/^\n*/)[0].length;
      output += '\n\n';
    } else if (rest.trim()) {
      output = output.replace(/\n+$/, '');
      cursor += rest.match(/^\n*/)[0].length;
    }
    // 区块位于文末且后面没有正文时，不修剪前面正文自身的尾部空白。
  }
  output += text.slice(cursor);
  return output;
}

export function hasLibraryReferenceBlocks(content) {
  return collectBlocks(String(content ?? '')).length > 0;
}

export const LEGACY_LIBRARY_BLOCK_PREFIX = '<!-- library-manifest:';
export const LEGACY_LIBRARY_ROLES = [...LEGACY_ROLES];
