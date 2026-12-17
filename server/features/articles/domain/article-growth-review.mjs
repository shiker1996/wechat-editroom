import { resolveEditorialPlaybook } from '../../../shared/domain/editorial-playbook.mjs';
import { lintTitleCandidate } from './title-strategy.mjs';

/**
 * 传播质量软评审（advisory only）。
 * 只检查能从正文确定观察到的表达线索，给出人工可判断的建议；
 * 不预测阅读量，不进入 pass/issues 事实门禁，也不因为没套模板而阻断发布。
 */
function plainText(markdown) {
  return String(markdown || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`>~]/g, '')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function paragraphsOf(text) {
  return text.split(/\n\s*\n/).map((item) => item.replace(/\n+/g, ' ').trim()).filter((item) => item && !/^[—\-–]{2,}$/.test(item));
}

function titleTerms(title) {
  return [...new Set(String(title || '').match(/[\u4e00-\u9fff]{2,}|[A-Za-z][A-Za-z0-9.+#-]{1,}|\d+(?:\.\d+)?/g) || [])]
    .filter((term) => !['一个', '一种', '我的', '这个', '那个', '真的', '我们', '你们'].includes(term));
}

function h2Sections(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const sections = [];
  let current = null;
  for (const line of lines) {
    const match = line.match(/^##\s+(.+?)\s*$/);
    if (match) {
      if (current) sections.push(current);
      current = { heading: match[1].trim(), lines: [] };
    } else if (current) current.lines.push(line);
  }
  if (current) sections.push(current);
  return sections.map((section) => ({ heading: section.heading, text: section.text || section.lines.join('\n').trim() }));
}

export function buildArticleGrowthReview({ article = '', title = '', account = {}, playbook, blueprint = null, brief = {} } = {}) {
  const resolved = playbook || resolveEditorialPlaybook(account);
  const raw = String(article || '');
  const text = plainText(raw);
  const paragraphs = paragraphsOf(text);
  const checks = [];
  const advisories = [];
  const titleCheck = lintTitleCandidate(title, { playbook: resolved });
  checks.push({
    id: 'title_length', label: '标题清楚且符合账号长度/禁用表达',
    status: titleCheck.pass ? 'pass' : 'attention',
    detail: titleCheck.pass ? `标题 ${titleCheck.length} 字，未触发账号标题硬约束` : titleCheck.blockers.map((item) => item.message).join('；'),
  });
  if (!titleCheck.pass) advisories.push({ id: 'title', message: titleCheck.blockers.map((item) => item.message).join('；') });

  const terms = titleTerms(title);
  const matchedTerms = terms.filter((term) => text.toLowerCase().includes(term.toLowerCase()));
  const missingTerms = terms.filter((term) => !matchedTerms.includes(term));
  const coverage = terms.length ? Number((matchedTerms.length / terms.length).toFixed(2)) : 0;
  checks.push({
    id: 'title_fulfillment_terms', label: '标题关键词在正文中有可定位的兑现线索',
    status: !terms.length ? 'unknown' : coverage >= 0.6 ? 'pass' : 'attention',
    detail: terms.length ? `标题词覆盖 ${Math.round(coverage * 100)}%${missingTerms.length ? `；正文未出现：${missingTerms.join('、')}` : ''}` : '无法提取标题关键词',
  });
  if (terms.length && coverage < 0.6) advisories.push({ id: 'title_fulfillment', message: '标题的核心词在正文中缺少可定位线索，人工确认正文是否充分回答了标题承诺。' });

  const opening = paragraphs.slice(0, 3).join('\n') || text.slice(0, 420);
  const openingHook = /[？?]/.test(opening) || /\d/.test(opening) || /(为什么|如何|怎么|问题|冲突|矛盾|反而|不是|而是|却|真正|关键|意味着|变化|结果|成本|代价|影响)/.test(opening);
  checks.push({
    id: 'opening_clarity', label: '开头出现具体问题、利益、反差或数据线索',
    status: openingHook ? 'pass' : 'attention',
    detail: openingHook ? '前几段检测到问题、数字、反差或读者利益线索' : '前几段主要像背景铺垫，未检测到问题、数字、反差或读者利益线索',
  });
  if (!openingHook) advisories.push({ id: 'opening', message: '开头更像背景介绍：考虑更早交代事件变化、读者利益或核心问题，但不要牺牲事实归属。' });

  const sections = h2Sections(raw);
  const valueMarkers = /(因为|原因|机制|意味着|数据|案例|例如|比如|结果|成本|影响|判断|反而|却|真正|关键|说明|证明|对比)/;
  const emptySections = sections.filter((section) => plainText(section.text).length < 40);
  const unMarkedSections = sections.filter((section) => plainText(section.text).length >= 40 && !valueMarkers.test(section.text));
  checks.push({
    id: 'section_value_signals', label: '主体章节有信息增量信号（解释、证据或判断）',
    status: !sections.length ? 'unknown' : emptySections.length ? 'attention' : 'pass',
    detail: !sections.length ? '未检测到 H2 主体小节' : `检测到 ${sections.length} 个 H2 小节${emptySections.length ? `，其中 ${emptySections.length} 个内容过短` : ''}${unMarkedSections.length ? `；人工确认 ${unMarkedSections.length} 个未检测到解释/证据/判断标记的小节是否提供了信息增量` : ''}`,
  });
  if (emptySections.length) advisories.push({ id: 'sections', message: `以下小节内容不足，检查是否只是标题或过渡：${emptySections.map((item) => item.heading).join('、')}` });
  if (unMarkedSections.length) advisories.push({ id: 'section_value', message: `以下小节未检测到解释、证据或判断标记，请人工确认信息增量：${unMarkedSections.map((item) => item.heading).join('、')}` });

  const blueprintSections = Array.isArray(blueprint?.sections) ? blueprint.sections.length : 0;
  if (blueprintSections && sections.length) {
    checks.push({
      id: 'blueprint_shape', label: '正文结构与文章蓝图大致匹配',
      status: Math.abs(sections.length - blueprintSections) <= 2 ? 'pass' : 'attention',
      detail: `蓝图 ${blueprintSections} 节，正文 ${sections.length} 个 H2；模板是支架，可按事实需要合并或拆分`,
    });
    if (Math.abs(sections.length - blueprintSections) > 2) advisories.push({ id: 'blueprint_shape', message: `正文 ${sections.length} 节与蓝图 ${blueprintSections} 节差异较大，确认是否每节都有独立任务、没有为凑节数注水。` });
  }

  const shareTrigger = blueprint?.ending?.shareTrigger || brief?.share_trigger || brief?.materialBrief?.share_trigger || '';
  if (!shareTrigger) advisories.push({ id: 'share_trigger', message: '锁定简报未定义分享理由或结尾回报；考虑这篇读者为什么愿意转发或收藏。此项仅为建议。' });

  return {
    schemaVersion: 1,
    mode: 'advisory-only',
    blocking: false,
    checks,
    advisories,
    signals: {
      title: { text: title, length: titleCheck.length, maxChars: titleCheck.maxChars },
      titleTerms: { matched: matchedTerms, missing: missingTerms, coverage },
      opening: { hasHook: openingHook },
      sections: sections.map((section) => ({ heading: section.heading, chars: plainText(section.text).length, hasValueMarker: valueMarkers.test(section.text) })),
      h2Count: sections.length,
      visibleChars: text.length,
    },
  };
}
