export function repairCss(report,page,{compact=false}={}) {
  if (!Number.isInteger(page) || page < 1) return '';
  const prefix = '.page[data-page="'+page+'"] ';
  const rules = new Set();
  const rule = (selector,style) => rules.add(prefix+selector+'{'+style+'}');
  for (const issue of report.issues) {
    if (issue.page !== page) return '';
    switch (issue.code) {
      case 'BODY_TEXT_TOO_SMALL':
        for (const selector of report.pages[0]?.smallBodySelectors || []) rule(selector,'font-size:14px!important');
        break;
      case 'LIST_ITEMS_TOO_DENSE':
        rule(':is(li,[data-list-item],.step,.list-item,.flow-card,.list-card,.feature-item,.risk,.check)','min-height:32px!important');
        break;
      case 'CONTENT_OVERFLOW':
        if (issue.overflowX > 24 || issue.overflowY > 60) return '';
        if (issue.overflowX > 0) rule('.page-content-stack','min-width:0!important;overflow-wrap:anywhere!important');
        if (issue.overflowY > 0) {
          rule('.page-content-stack',compact
            ? 'row-gap:2px!important'
            : 'row-gap:4px!important');
          if (compact) {
            rule('.page-body','padding-block:2px!important');
            rule('.page-content-stack > :is(.step,.list-item,li,.flow-card,.list-card)','padding:2px 5px!important');
          }
        }
        break;
      case 'CONTENT_NOT_CENTERED':
        rule('.page-body','display:flex!important;flex-direction:column!important;justify-content:center!important');
        break;
      case 'DECORATION_TEXT_OVERLAP':
        if (issue.field?.endsWith('.index')) {
          rule('[data-ornament="index"]','flex-shrink:0!important');
          break;
        }
        rule('[data-ornament]','z-index:0!important');
        rule('.page-inner','position:relative!important;z-index:1!important');
        break;
      default: return '';
    }
  }
  return [...rules].join('\n');
}

// Repair only metadata with an unambiguous source. Never relabel a mismatched composition.
function repairMarkers(fragment,issues,scheme,page) {
  let content = fragment;
  for (const issue of issues) {
    if (issue.page !== page) return null;
    if (issue.code === 'DESIGN_PAGE_MARKER_MISMATCH') {
      const role = scheme?.pages?.[page-1]?.role;
      if (issue.field !== 'pageRole' || role !== issue.expected || !/^[a-z][\w-]*$/i.test(role)) return null;
      content = content.replace(/^(\s*<(?:section|div)\b[^>]*)(>)/i,(_,tag) => {
        const attr = ' data-page-role="'+role+'"';
        return (/\sdata-page-role\s*=/i.test(tag) ? tag.replace(/\sdata-page-role\s*=\s*(["']).*?\1/i,attr) : tag+attr)+'>';
      });
    }
    if (issue.code === 'SHARED_ANCHOR_MISSING') {
      const id = issue.field?.slice('sharedAnchors.'.length);
      const anchor = scheme?.sharedAnchors?.find(a=>a.id===id);
      if (!anchor || !/^[\w-]+$/.test(id) || !/网格纹理|网格底纹|grid texture/i.test(anchor.description)) return null;
      if (content.includes('data-shared-anchor="'+id+'"') || content.includes("data-shared-anchor='"+id+"'")) return null;
      const grid = '<div aria-hidden="true" data-shared-anchor="'+id+'" style="position:absolute;inset:0;pointer-events:none;opacity:.055;background-image:linear-gradient(currentColor 1px,transparent 1px),linear-gradient(90deg,currentColor 1px,transparent 1px);background-size:22px 22px"></div>';
      content = content.replace(/^(\s*<(?:section|div)\b[^>]*>)/i,tag=>tag+grid);
    }
  }
  return content;
}

// Batch candidates are measured together before any file is changed.
export function pageFragment(html,page) {
  const marker = '<!-- CARD-PAGE:'+page+':START -->';
  const start = html.indexOf(marker);
  const end = html.indexOf('<!-- CARD-PAGE:'+page+':END -->');
  if (start < 0 || end <= start) throw new Error('页面锚点缺失');
  return {start:start+marker.length,end,content:html.slice(start+marker.length,end)};
}

export function automaticLayout(html,report,scheme) {
  const changed = [];
  for (const measured of report.pages) {
    const page = measured.page;
    const issues = [...report.issues,...report.advisories].filter(i=>i.page===page);
    const markers = issues.filter(i=>i.code==='SHARED_ANCHOR_MISSING' || i.code==='DESIGN_PAGE_MARKER_MISMATCH');
    const layout = issues.filter(i=>['BODY_TEXT_TOO_SMALL','LIST_ITEMS_TOO_DENSE','CONTENT_OVERFLOW','DECORATION_TEXT_OVERLAP'].includes(i.code)
      && !i.backgroundOnly);
    if (!layout.length && !markers.length) continue;
    const part = pageFragment(html,page);
    let content = part.content;
    for (const issue of markers) content = repairMarkers(content,[issue],scheme,page) || content;
    const css = repairCss({issues:layout,pages:[measured]},page,{compact:true});
    if (css) content = content.replace(/<\/(?:section|div)>\s*$/i,closing=>'<style>'+css+'</style>'+closing);
    if (content===part.content) continue;
    html = html.slice(0,part.start)+content+html.slice(part.end);
    changed.push(page);
  }
  return {html,changed};
}
