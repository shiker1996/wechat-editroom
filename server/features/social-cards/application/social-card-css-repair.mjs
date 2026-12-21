import { ornamentPlacementMatches } from './social-card-design-conformance.mjs';

// 装饰压到文字时，先尝试在方案规定的放置区域内小幅平移装饰避让。
// 只使用实测矩形计算最小位移，并重测确认没有引入新问题；找不到
// 合法位移时保留原有层级兜底，交给模型继续修复。
function ornamentNudge(issue,canvas) {
  const actual=issue.actual;
  const ornament=actual?.ornament;
  const rect=ornament?.rect;
  const overlaps=Array.isArray(actual?.overlaps)?actual.overlaps.map(item=>item?.rect).filter(Boolean):[];
  if(!ornament||!rect||!overlaps.length||!canvas?.width||!canvas?.height||!ornament.kind) return null;
  if(ornament.translate&&ornament.translate!=='none') return null;
  const gap=8;
  const left=Math.min(...overlaps.map(item=>item.x));
  const top=Math.min(...overlaps.map(item=>item.y));
  const right=Math.max(...overlaps.map(item=>item.x+item.width));
  const bottom=Math.max(...overlaps.map(item=>item.y+item.height));
  const candidates=[
    {dx:0,dy:top-gap-(rect.y+rect.height)},
    {dx:0,dy:bottom+gap-rect.y},
    {dx:left-gap-(rect.x+rect.width),dy:0},
    {dx:right+gap-rect.x,dy:0},
  ].map(item=>({...item,dx:Math.round(item.dx*100)/100,dy:Math.round(item.dy*100)/100}));
  const valid=(item)=>{
    if(!Number.isFinite(item.dx)||!Number.isFinite(item.dy)||Math.abs(item.dx)+Math.abs(item.dy)<0.5) return false;
    const next={...rect,x:rect.x+item.dx,y:rect.y+item.dy};
    if(next.x<0||next.y<0||next.x+next.width>canvas.width+0.5||next.y+next.height>canvas.height+0.5) return false;
    return ornamentPlacementMatches({...ornament,rect:next},canvas.width,canvas.height);
  };
  const best=candidates.filter(valid).sort((a,b)=>(Math.abs(a.dx)+Math.abs(a.dy))-(Math.abs(b.dx)+Math.abs(b.dy)))[0];
  return best?{...best,kind:ornament.kind}:null;
}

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
        if (issue.overflowX > 0) {
          rule('.page-content-stack','min-width:0!important;overflow-wrap:anywhere!important');
          // 仅由装饰伪元素负偏移伸出版心造成的小额横向溢出：把伸出的
          // 那一边收回 0，保留元素和文字本身，不使用 overflow:hidden
          // 掩盖或裁切正文。来源由浏览器探针按实际计算样式定位。
          for (const source of Array.isArray(issue.horizontalOverflowSources) ? issue.horizontalOverflowSources : []) {
            if (source?.kind !== 'pseudo' || !['::before','::after'].includes(source.pseudo) || !['left','right'].includes(source.side)
              || !/^:nth-child\(\d+\)(?: > :nth-child\(\d+\))*$/.test(String(source.path || ''))) continue;
            rules.add('.page[data-page="'+page+'"] > '+source.path+source.pseudo+'{'+source.side+':0!important}');
          }
        }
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
      case 'DECORATION_TEXT_OVERLAP': {
        if (issue.field?.endsWith('.index')) {
          rule('[data-ornament="index"]','flex-shrink:0!important');
          break;
        }
        const nudge=ornamentNudge(issue,report.canvas);
        if(nudge&&/^[a-z0-9-]+$/i.test(nudge.kind)) {
          rules.add('.page[data-page="'+page+'"] [data-ornament="'+nudge.kind+'"]{translate:'+nudge.dx+'px '+nudge.dy+'px!important}');
          break;
        }
        rule('[data-ornament]','z-index:0!important');
        rule('.page-inner','position:relative!important;z-index:1!important');
        break;
      }
      case 'TEXT_CONTRAST_LOW': {
        // 只处理实测在五个背景采样点都偏低、且程序给出了确定性前景色的普通文字。
        // 选择器必须是从页面根向下的 nth-child 路径，避免生成全局或跨页样式。
        const suggested = String(issue.suggestedInk || '');
        const selector = String(issue.selector || '');
        if (!/^#[0-9a-f]{6}$/i.test(suggested)
          || !/^:nth-child\(\d+\)(?: > :nth-child\(\d+\))*$/.test(selector)) return '';
        // 路径从 .page 的直接子元素开始，必须用子组合器；若用后代空格，
        // 同一路径会命中更深层的同名结构，把实测之外的元素也改色。
        rules.add('.page[data-page="'+page+'"] > '+selector+'{'+(issue.svg === true
          ? `fill:${suggested}!important;color:${suggested}!important`
          : `color:${suggested}!important;-webkit-text-fill-color:${suggested}!important`)+'}');
        break;
      }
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
  if (!Number.isSafeInteger(page) || page<1) throw new Error('页码无效');
  const marker = new RegExp('<!--\\s*CARD-PAGE:'+page+':(START|END)\\s*-->','g');
  const open = marker.exec(html), close = marker.exec(html);
  if (open?.[1]!=='START' || close?.[1]!=='END') throw new Error('页面锚点缺失');
  // Preserve sibling styles, comments and whitespace byte for byte. Ignore tag-like CSS strings.
  const tokens = /<!--[\s\S]*?-->|<(style|script|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  tokens.lastIndex = open.index+open[0].length;
  let root, start, depth=0;
  for (let m; (m=tokens.exec(html)) && tokens.lastIndex<=close.index;) {
    const name=m[3]?.toLowerCase();
    if (!root) {
      if (m[2] || !['section','div'].includes(name)) continue;
      const classes=m[0].match(/\sclass\s*=\s*(["'])(.*?)\1/is)?.[2];
      if (!classes?.split(/\s+/).includes('page')) continue;
      root=name;
      start=m.index;
    }
    if (name!==root) continue;
    depth+=m[2] ? -1 : 1;
    if (!depth) return {start,end:tokens.lastIndex,content:html.slice(start,tokens.lastIndex)};
  }
  throw new Error('缺少完整页面根元素');
}

export function automaticLayout(html,report,scheme,proposals=new Map()) {
  const changed = [];
  for (const measured of report.pages) {
    const page = measured.page;
    const blocking = Array.isArray(report.issues) ? report.issues : [];
    const advisory = Array.isArray(report.advisories) ? report.advisories : [];
    // 还有阻断项时先只修阻断项。把可选的排版建议（改字号、列表高度等）
    // 与门禁修复混在同一次试改里，任何一个建议带来的新问题都会让整份
    // 候选被拒绝，连原有的正文/对比度/溢出修复也一起丢失。
    const issues = [...blocking, ...(blocking.length ? [] : advisory)].filter(i=>i.page===page);
    const markers = issues.filter(i=>i.code==='SHARED_ANCHOR_MISSING' || i.code==='DESIGN_PAGE_MARKER_MISMATCH');
    const layout = issues.filter(i=>['CONTENT_NOT_CENTERED','BODY_TEXT_TOO_SMALL','LIST_ITEMS_TOO_DENSE','CONTENT_OVERFLOW','DECORATION_TEXT_OVERLAP','TEXT_CONTRAST_LOW'].includes(i.code)
      && !i.backgroundOnly);
    if (!layout.length && !markers.length && !proposals.has(page)) continue;
    const part = pageFragment(html,page);
    let content = proposals.get(page) || part.content;
    for (const issue of markers) content = repairMarkers(content,[issue],scheme,page) || content;
    const css = repairCss({issues:layout,pages:[measured],canvas:report.canvas},page,{compact:true});
    if (css) content = content.replace(/<\/(?:section|div)>\s*$/i,closing=>'<style>'+css+'</style>'+closing);
    if (content===part.content) continue;
    html = html.slice(0,part.start)+content+html.slice(part.end);
    changed.push(page);
  }
  return {html,changed};
}

// Runs in the measured Chromium tab after capture. The candidate is never delivered without a fresh pass.
export function proposeTypography() {
  const patches = [];
  const segmenter = new Intl.Segmenter('zh',{granularity:'word'});
  function protectedWords(text,el) {
    const words=[...text.matchAll(/(?:\d+(?:[.,]\d+)*\s?(?:%|倍|万元|元|毫秒|分钟|小时|GB|MB|KB|px|ms|tokens?)|[A-Z][\w-]{1,11} [A-Z][\w-]{1,11})/gu)];
    if (!el.matches('p,li')) {
      for (const {index,segment,isWordLike} of segmenter.segment(text)) {
        if (isWordLike && segment.length>1 && segment.length<7 && /^\p{Script=Han}+$/u.test(segment)) words.push({index,0:segment});
      }
    }
    return words;
  }
  function quality(el) {
    const range = document.createRange();
    const walker = document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    const lines = new Map(), breaks = new Set();
    const size = parseFloat(getComputedStyle(el).fontSize);
    let text='',lastY;
    for (let node; (node=walker.nextNode());) {
      const nodeStart=text.length;
      for (const char of node.data) {
        const offset=text.length;
        text+=char;
        if (!char.trim()) continue;
        range.setStart(node,offset-nodeStart);
        range.setEnd(node,offset-nodeStart+char.length);
        const rect=range.getBoundingClientRect();
        if (!rect.width) continue;
        if (lastY===undefined || Math.abs(rect.top-lastY)>size*0.6) {
          lastY=rect.top;
          if (lines.size) breaks.add(offset);
        }
        lines.set(lastY,(lines.get(lastY)||0)+1);
      }
    }
    const faults=new Set();
    if (lines.size>1 && [...lines.values()].at(-1)===1) faults.add('orphan');
    const words=protectedWords(text,el);
    for (const word of words) {
      if ([...breaks].some(i=>i>word.index && i<word.index+word[0].length)) faults.add(word.index+'/'+word[0]);
    }
    return faults;
  }
  for (const [index,root] of [...document.querySelectorAll('.page')].entries()) {
    const before = root.outerHTML;
    for (const el of root.querySelectorAll('h1,h2,h3,.cover-title,.page-title,p,li')) {
      if (el.closest('svg,[aria-hidden="true"],[data-ornament]') || !el.clientWidth ||
          el.textContent.length>400 || el.querySelector('svg,br,p,li,style,script')) continue;
      const old=quality(el);
      if (!old.size) continue;
      const height=el.offsetHeight, maxScroll=Math.max(el.scrollHeight,el.clientHeight+1);
      const original=el.cloneNode(true);
      let best=original, score=old.size;
      const consider=()=>{
        if (el.scrollWidth>el.clientWidth+1 || el.scrollHeight>maxScroll || el.offsetHeight>height+1) return;
        const faults=quality(el);
        if (faults.size<score && [...faults].every(f=>old.has(f))) {
          best=el.cloneNode(true);
          score=faults.size;
        }
      };
      el.style.textWrap=el.matches('p,li')?'pretty':'balance';
      consider();
      const broken = new Set(old);
      for (let attempt=0; score && attempt<2; attempt++) {
        for (const fault of quality(el)) broken.add(fault);
        let base=0;
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        const nodes=[];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
          const offset=base;
          base+=node.data.length;
          if (node.parentElement.closest('[data-keep]')) continue;
          const matches=protectedWords(node.data,el);
          let start=0;
          const fragment=document.createDocumentFragment();
          for (const match of matches.sort((a,b)=>a.index-b.index)) {
            if (match.index<start || !broken.has((offset+match.index)+'/'+match[0])) continue;
            const span=document.createElement('span');
            span.dataset.keep='';
            span.style.whiteSpace='nowrap';
            span.textContent=match[0];
            fragment.append(node.data.slice(start,match.index),span);
            start=match.index+match[0].length;
          }
          if (start) {
            fragment.append(node.data.slice(start));
            node.replaceWith(fragment);
          }
        }
        consider();
      }
      el.replaceWith(best);
    }
    for (const arrow of root.querySelectorAll('span')) {
      const next = arrow.nextElementSibling;
      const row = arrow.parentElement;
      if (!next || !/^[→↺↻⇒➜⟶]$/u.test(arrow.textContent.trim()) ||
          !getComputedStyle(row).display.includes('flex') || getComputedStyle(row).flexWrap==='nowrap' ||
          Math.abs(arrow.getBoundingClientRect().top-next.getBoundingClientRect().top)<10 ||
          arrow.nextSibling!==next && (arrow.nextSibling.textContent.trim() || arrow.nextSibling.nextSibling!==next)) continue;
      const group = document.createElement('span');
      group.style.cssText='display:inline-flex;align-items:center;white-space:nowrap;gap:inherit';
      const spacer=arrow.nextSibling===next ? null : arrow.nextSibling;
      arrow.before(group);
      group.append(arrow,...(spacer?[spacer]:[]),next);
      if (row.scrollWidth>row.clientWidth+1 || group.offsetWidth>row.clientWidth) {
        group.replaceWith(...group.childNodes);
      }
    }
    if (root.outerHTML!==before) patches.push([index+1,root.outerHTML]);
  }
  return patches;
}
