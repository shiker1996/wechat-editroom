const suggestions = new Set([
  'DECORATION_PLACEMENT_MISMATCH','DECORATION_PLAN_NOT_RENDERED','DECORATION_TEXT_OVERLAP',
  'CONTENT_NOT_CENTERED','CONTENT_DENSITY_LOW','LIST_ITEMS_TOO_DENSE','LIST_ITEMS_UNMEASURED',
  'BODY_TEXT_TOO_SMALL','SHARED_ANCHOR_MISSING',
]);

function blocks(issue) {
  if (issue.severity === 'blocking') return true;
  if (issue.code === 'DESIGN_PAGE_MARKER_MISMATCH') return issue.field === 'pageNumber';
  return !suggestions.has(issue.code);
}

export function blockingVisualIssues(issues = []) {
  return issues.filter(blocks);
}

export function classifyAudit(report) {
  report.advisories ||= [];
  report.advisories.push(...report.issues.filter(issue=>!blocks(issue)));
  for (const item of report.advisories) item.severity = 'advisory';
  report.issues = blockingVisualIssues(report.issues);
  for (const issue of report.issues) issue.severity = 'blocking';
  report.blockingIssues = report.issues;
  const conformance = report.designConformance;
  if (conformance) {
    for (const entry of [conformance,...conformance.pages]) {
      entry.issues = entry.issues.filter(blocks);
      entry.valid = !entry.issues.length;
    }
  }
  for (const page of report.pages) page.valid = !report.issues.some(issue => issue.page === page.page);
  report.valid = !report.issues.length;
  if (report.status !== 'error' || report.valid) report.status = report.valid ? 'passed' : 'blocked';
  return report;
}

export function expectedListItems(page) {
  const blocks = page?.content_blocks ?? page?.contentBlocks;
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap(block => {
    const items = Array.isArray(block?.items) ? block.items : [];
    return ['list','steps','checklist'].includes(String(block?.type || '').toLowerCase()) && items.length >= 3
      ? items.map(item => displayStrings(item).join(' ')) : [];
  });
}

// Extract only reader-facing fields. Source references, visual instructions and evidence stay private.
export function displayStrings(value) {
  if (Array.isArray(value)) return value.flatMap(displayStrings);
  if (!value || typeof value !== 'object') return [String(value ?? '')];
  if (value.unit && (value.num != null || value.value != null)) {
    const {num,value:amount,unit,...rest} = value;
    return [String(num ?? amount) + unit,...displayStrings(rest)];
  }
  return ['title','subtitle','lead','headline','summary','content','text','label','items','steps','value','num','date','time','event','description','note','caption','url','disclosure','restriction','content_blocks','contentBlocks']
    .flatMap(key => key in value ? displayStrings(value[key]) : []);
}

const units = '%|％|倍|万元|亿元|元|美元|万|亿|毫秒|秒|分钟|小时|天|年|GB|MB|TB|ms|个|次|人|家|项|款|条|页|台|张|岁|公里';
const rangeFacts = new RegExp(`(?<![\\d.])([+-]?\\d+(?:\\.\\d+)?)\\s*(${units})?\\s*[-~–—至到]\\s*(\\d+(?:\\.\\d+)?)\\s*(${units})?`, 'gi');
const keyFact = /https?:\/\/[^\s,;，。；、）)】]+|(?<![\d.])(?:[+-]?\d+(?:\.\d+)?\s*[-~–—至]\s*)?[+-]?(?:v?\d+(?:\.\d+){1,3}(?![\d.])|\d+)(?:\s*(?:%|倍|万元|亿元|元|美元|万|亿|毫秒|秒|分钟|小时|天|年|GB|MB|TB|ms|个|次|人|家|项|款|条|页|台|张|岁|公里))?/gi;
const normalize = text => text.normalize('NFKC').replace(/(\d),(?=\d{3}(?!\d))/g,'$1').replace(/\u2212(?=\d)/g,'-');
// “25%-27%”“25%–27%”“25% 至 27%”是同一个范围；先规范化，避免把范围分隔符当成后一个数的负号。
function normalizeRangeFacts(text) {
  return text.replace(rangeFacts, (raw, from, fromUnit, to, toUnit) => {
    if (fromUnit && toUnit && fromUnit.toLowerCase() !== toUnit.toLowerCase()) return raw;
    return `${from}-${to}${fromUnit || toUnit || ''}`;
  });
}
function facts(text) {
  return [...normalizeRangeFacts(normalize(text)).matchAll(keyFact)].map(([token]) => token.replace(/\s/g,'').replace(/^v(?=\d)/i,''))
    .filter(token => !/^\d{1,3}$/.test(token));
}

export function auditVisibleFacts(story, visibleText, page) {
  const strings = displayStrings(story);
  if (strings.some(text => text.trim()) && !visibleText.trim()) {
    return [{code:'VISIBLE_FACT_MISSING',page,message:`第 ${page} 页未检测到故事板可见文字，请检查内容及隐藏样式`}];
  }
  const rendered = new Set(facts(visibleText));
  const metrics = (story?.content_blocks ?? story?.contentBlocks ?? []);
  const values = Array.isArray(metrics) ? metrics.flatMap(block => {
    if (block?.type !== 'stats' || !Array.isArray(block.items)) return [];
    return block.items.filter(item => !item?.unit)
      .map(item => String(item?.num ?? item?.value ?? item ?? ''))
      .filter(value => /^\d{1,3}$/.test(value));
  }) : [];
  const missing = [...new Set(strings.flatMap(facts))].filter(token => !rendered.has(token));
  for (const value of new Set(values)) {
    if (!new RegExp('(?<![0-9.])' + value + '(?![0-9.])').test(normalize(visibleText))) missing.push(value);
  }
  const issues = [];
  if (missing.length) issues.push({code:'VISIBLE_FACT_MISSING',page,expected:missing,
    message:`第 ${page} 页未显示故事板关键数字、单位、版本或链接，请核对 ${missing.slice(0,8).join('、')}`});
  const caveats = /仅限|不支持|不适用|不包含|不得|不保证|禁止|广告|商业合作|赞助|付费推广/g;
  const absent = [...new Set(strings.flatMap(text => text.match(caveats) || []))].filter(word => !visibleText.includes(word));
  if (absent.length) issues.push({code:'VISIBLE_CAVEAT_MISSING',page,expected:absent,
    message:`第 ${page} 页请保留限制条件或披露用语 ${absent.join('、')}`});
  return issues;
}
