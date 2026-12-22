function markdownStructure(markdown) {
  const source = String(markdown);
  return {
    headings: [...source.matchAll(/^#{1,3}\s+(.+)$/gm)].map((match) => match[1].replace(/[*_`]/g, '').trim()),
    links: [...source.matchAll(/(?<!!)\[[^\]]+\]\([^)]+\)/g)].length,
    images: [...source.matchAll(/!\[[^\]]*\]\([^)]+\)/g)].length,
    codeBlocks: [...source.matchAll(/^```[^\n]*\n[\s\S]*?^```\s*$/gm)].length,
    tables: [...source.matchAll(/^\s*\|?.+\|.+\s*$\n^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/gm)].length,
  };
}

export function htmlPreservesStructure(markdown, html) {
  const source = markdownStructure(markdown);
  let styleStripped = String(html);
  let previous;
  do {
    previous = styleStripped;
    styleStripped = styleStripped.replace(/<style\b[\s\S]*?<\/style>/gi, '');
  } while (styleStripped !== previous);
  const visible = styleStripped.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const count = (pattern) => (String(html).match(pattern) || []).length;
  const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return count(/<h[1-3]\b/gi) === source.headings.length
    && count(/<a\b[^>]*href=/gi) >= source.links
    && count(/<img\b[^>]*src=/gi) + count(/data-image-placeholder=/gi) >= source.images
    && count(/<pre\b/gi) >= source.codeBlocks
    && count(/<table\b/gi) >= source.tables
    && source.headings.every((heading) => visible.includes(escape(heading)));
}

/**
 * 模型排版初稿常见的一类损坏：在 HTML 标签内用中文弯引号充当属性定界符
 * （如 `<img src=“https://...png”>`），或省略 ASCII 引号导致 src/href 被
 * 浏览器当作带弯引号的相对地址。这类初稿不能进入浏览器规范化，否则规范化器
 * 会保留坏地址并让文章图片全部加载失败；应回退到确定性 Markdown→HTML 渲染。
 */
export function htmlHasMalformedAttributes(html) {
  const source = String(html || '');
  if (/<[a-z][^>]*=\s*[“”‘’][^>]*>/i.test(source)) return true;
  if (/<[a-z][^>]*\s[“”‘’][^>]*>/i.test(source)) return true;
  for (const tag of source.match(/<(?:img|a)\b[^>]*>/gi) || []) {
    if (/^<img\b/i.test(tag)) {
      const match = tag.match(/\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i);
      const value = String(match?.[2] ?? match?.[3] ?? '').trim();
      if (!match || !value || /[“”‘’\s<>]/.test(value)) return true;
    } else if (/\bhref\s*=/i.test(tag) && !/\bhref\s*=\s*("([^"]*)"|'([^']*)')/i.test(tag)) {
      return true;
    }
  }
  return false;
}

export function htmlDraftIsWellFormed(html) {
  return !htmlHasMalformedAttributes(html);
}

export function enforceWechatFlowLayout(html) {
  const source = String(html || '');
  const override = '<style data-wechat-flow-guard>body>article,body>main{width:auto!important;max-width:none!important;margin-left:0!important;margin-right:0!important}</style>';
  if (/<\/head>/i.test(source)) return source.replace(/<\/head>/i, `${override}</head>`);
  return `${override}${source}`;
}

export function extractHtmlModelOutput(value) {
  const raw = String(value || '').trim();
  const fenced = raw.match(/```html\s*([\s\S]*?)```/i) || raw.match(/```\s*([\s\S]*?)```/);
  let html = fenced ? fenced[1].trim() : raw;
  const start = html.search(/<!doctype\s+html|<html\b|<(?:article|main)\b/i);
  if (start > 0) html = html.slice(start);
  const htmlEnd = html.toLowerCase().lastIndexOf('</html>');
  if (htmlEnd >= 0) html = html.slice(0, htmlEnd + 7);
  return html.replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/i, '').trim();
}
