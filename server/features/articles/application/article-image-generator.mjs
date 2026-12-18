import { createHash } from 'node:crypto';
import { readArticleDesign } from './article-design.mjs';
import { selectDesign, comparison } from './infographic-design.mjs';
import { routeEntities } from './infographic-routing.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { escapeHtml } from '../../../shared/rendering/html-utils.mjs';
import { fontStack } from '../../../shared/themes/font-utils.mjs';
import { resolveSkillFile } from '../../../platform/llm/skill-runtime.mjs';

// 文章配图确定性生成（待办「文章配图接入图文确定性生成链」）：
// 结构化配图使用固定 HTML 模板 + html-pages-to-images
// 截图产出单张浅色插图。数据只能来自占位中的结构化清单（规划时取自正文），模型不参与渲染。
// 生成失败保留占位并抛错，绝不静默删除或伪造图片。

const RATIO_SIZE = {
  '16:9': { width: 750, height: 422 },
  '4:3': { width: 750, height: 562 },
  '1:1': { width: 600, height: 600 },
};

const DEFAULT_TOKENS = {
  colors: {
    background: '#FFFFFF', surface: '#FFFFFF', text: '#202522', muted: '#6C736E',
    accent: '#C4473A', accentSecondary: '#C4473A', line: '#D8D3C9', inverseText: '#FFFFFF',
  },
  typography: { family: 'sans', headingFamily: 'serif', bodyPx: 16, captionPx: 13 },
  shape: { radiusPx: 10, borderWidthPx: 1, shadow: 'none' },
};

function safeHex(value, fallback) {
  return /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : fallback;
}

function safePx(value, fallback, min = 0, max = 64) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function safeShadow(value) {
  const shadow = String(value || 'none').trim();
  return /^(?:none|[0-9a-zA-Z .,%()#-]+)$/.test(shadow) ? shadow : 'none';
}

function readJson(filePath) {
  try {
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : null;
  } catch {
    return null;
  }
}

function normalizeTokens(input = {}) {
  const colors = { ...DEFAULT_TOKENS.colors, ...(input.colors || {}) };
  const typography = input.typography || {};
  const heading = typography.heading_family ?? typography.headingFamily;
  const shape = input.shape || {};
  return {
    colors: Object.fromEntries(Object.entries(colors).map(([key, value]) => [key, safeHex(value, DEFAULT_TOKENS.colors[key] || DEFAULT_TOKENS.colors.text)])),
    typography: {
      family: ['sans', 'serif', 'song', 'kai', 'hei', 'mono'].includes(typography.family) ? typography.family : 'sans',
      headingFamily: ['sans', 'serif', 'song', 'kai', 'hei', 'mono'].includes(heading) ? heading : 'serif',
      bodyPx: safePx(typography.bodyPx ?? typography.body_px, DEFAULT_TOKENS.typography.bodyPx, 12, 24),
      captionPx: safePx(typography.captionPx ?? typography.caption_px, DEFAULT_TOKENS.typography.captionPx, 9, 18),
    },
    shape: {
      radiusPx: safePx(shape.radius_px ?? shape.radiusPx ?? input.image?.radius_px, DEFAULT_TOKENS.shape.radiusPx, 0, 24),
      borderWidthPx: safePx(shape.border_width_px ?? shape.borderWidthPx, DEFAULT_TOKENS.shape.borderWidthPx, 0, 4),
      shadow: safeShadow(shape.shadow),
    },
  };
}

export function resolveArticleImageTokens(workdir) {
  const file = ['09-FINAL.md','03-FINAL.md'].map(name => path.join(workdir,name)).find(p => fs.existsSync(p));
  if (file && fs.existsSync(path.join(workdir,'article-design.json'))) {
    const design = readArticleDesign(workdir, fs.readFileSync(file,'utf8'));
    return normalizeTokens(design?.tokens);
  }
  // Structured images follow the same design tokens as the article and charts.
  const persisted = readJson(path.join(workdir, 'chart-design-tokens.json'))
    || readJson(path.join(workdir, 'magazine-design-tokens.json'))
    || {};
  return normalizeTokens({
    colors: persisted.colors || {},
    typography: persisted.typography || {},
    shape: persisted.shape || {},
  });
}

function fontFamily(kind) {
  return fontStack(kind);
}

export function normalizeErDiagram(spec) {
  if (!Array.isArray(spec?.entities) || spec.entities.length < 2 || spec.entities.length > 6
    || spec.entities.some((entity) => (Array.isArray(entity?.attributes) ? entity.attributes.length : 0) > 4)
    || !Array.isArray(spec?.relationships) || spec.relationships.length < 1 || spec.relationships.length > 8) {
    throw new Error('ER 图须含 2–6 个实体（每个最多 4 个属性）和 1–8 条关系');
  }
  const cardinalities = new Set(['one','zero_or_one','many','zero_or_many','one_or_many']);
  const entities = (Array.isArray(spec?.entities) ? spec.entities : []).slice(0, 6).map((entity) => ({
    id:String(entity?.id || '').trim().slice(0,24), name:String(entity?.name || '').trim().slice(0,40),
    attributes:(Array.isArray(entity?.attributes)?entity.attributes:[]).slice(0,4).map((attribute)=>({
      name:String(attribute?.name||'').trim().slice(0,28), type:String(attribute?.type||'').trim().slice(0,16), key:['PK','FK','UK'].includes(attribute?.key)?attribute.key:'',
    })).filter((attribute)=>attribute.name),
  }));
  const relationships=(Array.isArray(spec?.relationships)?spec.relationships:[]).slice(0,8).map((edge)=>({
    from:String(edge?.from||''),to:String(edge?.to||''),label:String(edge?.label||'').trim().slice(0,28),
    fromCardinality:String(edge?.fromCardinality||'one'),toCardinality:String(edge?.toCardinality||'many'),
  }));
  const ids=new Set(entities.map((item)=>item.id));
  if(entities.length<2||entities.some((item)=>! /^[a-z0-9_-]{1,24}$/i.test(item.id)||!item.name)||ids.size!==entities.length
    ||relationships.length<1||relationships.some((edge)=>!ids.has(edge.from)||!ids.has(edge.to)||edge.from===edge.to||!edge.label||!cardinalities.has(edge.fromCardinality)||!cardinalities.has(edge.toCardinality)))
    throw new Error('ER 图需要 2–6 个唯一实体和 1–8 条有效关系；基数须使用 one、zero_or_one、many、zero_or_many 或 one_or_many');
  return {kind:'erdiagram',title:String(spec.title||'实体关系图').trim().slice(0,60),entities,relationships,sourceNote:String(spec.sourceNote||'').trim().slice(0,280)};
}

// Layout is derived from validated facts only. Keep values verbatim, including ranges.
const esc = escapeHtml;
function timeline({items}, {layout,highlightIndex}) {
  return `<div class="timeline-block ${layout}"><div class="tl">
    ${items.map((i,k) => `<div class="tl-node"${k===highlightIndex?' data-focus':''}><span class="tl-time">${esc(i.label)}</span><h3>${esc(i.value)}</h3></div>`).join('')}
  </div></div>`;
}

function datacard({items}, {layout:mode,highlightIndex}) {
  const bars = mode === 'comparison' ? comparison(items) : null;
  return `<div class="stats ${mode}">${items.map((i,index) => {
    const [lo,hi] = bars?.[index] || [];
    return `<div class="stat"${index===highlightIndex?' data-focus':''}><span>${esc(i.label)}</span><b>${esc(i.value)}</b>
      ${bars ? `<div class="track" style="--lo:${lo}%;--hi:${hi}%"></div>` : ''}</div>`;
  }).join('')}</div>`;
}

function mechanism({nodes,edges}, {layout}) {
  const byId = new Map(nodes.map(n => [n.id,n]));
  const parents = id => edges.filter(e => e.to === id);
  // Compute dependency depth so sibling outputs stay aligned even across input levels.
  const depth = new Map();
  for (const n of [...nodes].sort((a,b) => a.level-b.level)) {
    depth.set(n.id, Math.max(0,...parents(n.id).map(e => depth.get(e.from)+1)));
  }
  const groups = Array.from({length:Math.max(...depth.values())+1}, (_,d) => nodes.filter(n => depth.get(n.id) === d));
  const node = n => `<div class="node"${layout==='hub' && edges.filter(e=>e.from===n.id).length>1?' data-focus':''}><strong>${esc(n.label)}</strong>${n.detail ? `<small>${esc(n.detail)}</small>` : ''}</div>`;
  return groups.map((group,d) => {
    const prev = groups[d-1];
    const fork = prev?.length === 1 && group.length <= 3 && group.every(n => parents(n.id).length === 1);
    const columns = group.length <= 3 && group.every(n => n.label.length <= 14 && !n.detail) ? group.length : 1;
    const branch = fork && columns > 1;
    return `<div class="stage ${branch ? 'fork' : ''}" style="--cols:${columns}">
      ${group.map(n => `<div class="step">${parents(n.id).map(e => {
        const origin = fork ? '' : esc(byId.get(e.from).label);
        return `<div class="link">${[origin,esc(e.label || '')].filter(Boolean).join(' · ')}<i>↓</i></div>`;
      }).join('')}${node(n)}</div>`).join('')}</div>`;
  }).join('');
}

function cardinalityLabel(value) {
  return ({one:'1',zero_or_one:'0..1',many:'N',zero_or_many:'0..N',one_or_many:'1..N'})[value];
}

function entityMap({entities,relationships}, design, network) {
  const names = new Map(entities.map(e => [e.id,esc(e.name)]));
  const entity = e => `<div class="entity"><strong>${names.get(e.id)}</strong>
    ${e.attributes.map(a => `<div class="attr"><b>${esc(a.key)}</b><span>${esc(a.name)}</span><small>${esc(a.type)}</small></div>`).join('')}</div>`;
  // Separate lanes for each relation avoid crossings, including cycles and parallel edges.
  const pair = entities.length === 2 && relationships.length === 1;
  const lanes = relationships.map(r => `<div class="relation">
    ${pair ? entity(entities.find(e => e.id === r.from)) : `<strong>${names.get(r.from)}</strong>`}
    <div class="bridge"><span>${esc(r.label)}</span><div class="ends"><b>${cardinalityLabel(r.fromCardinality)}</b><hr><b>${cardinalityLabel(r.toCardinality)}</b></div></div>
    ${pair ? entity(entities.find(e => e.id === r.to)) : `<strong>${names.get(r.to)}</strong>`}</div>`).join('');
  return pair ? lanes : (network || lanes) + `<div class="entities">${entities.map(entity).join('')}</div>`;
}
function infographic(spec, size, tokens, design, network) {
  const {colors:c,typography:t,shape:s} = tokens;
  const render = {timeline,datacard,diagram:mechanism,erdiagram:entityMap}[spec.kind];
  const source = spec.sourceNote ? `<footer>${esc(spec.sourceNote)}</footer>` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;min-width:0}
  :root{--bg:${c.background};--ink:${c.text};--accent:${c.accent};--line:${c.line};--muted:${c.muted};--inverse:${c.inverseText};--heading-family:${fontFamily(t.headingFamily)};--wash:color-mix(in srgb,var(--accent) 8%,var(--bg));--radius:${s.radiusPx}px}
  .page{width:${size.width}px;min-height:${size.height}px;background:var(--bg);color:var(--ink);padding:34px;display:flex;flex-direction:column;gap:28px;font:${Math.round(t.bodyPx*1.5)}px/1.4 ${fontFamily(t.family)};overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
  h1{font-family:var(--heading-family);font-size:36px;line-height:1.3;text-wrap:balance}
  h1:before{content:"";display:block;width:64px;height:6px;background:var(--accent);margin-bottom:15px}
  main{margin:auto 0}
  footer{border-top:1px solid var(--line);padding-top:14px;font-size:${Math.round(t.captionPx*1.65)}px;color:var(--muted)}
  .tl-time{color:var(--accent);font-size:25px;font-weight:750}
  h3{font-size:26px;text-wrap:pretty}
  .tl-node{position:relative}
  .tl-node:before{content:"";position:absolute;background:var(--bg);border:4px solid var(--accent);width:12px;height:12px;border-radius:50%}
  .tl-node:last-child:before{background:var(--accent)}
  .milestones .tl{display:flex}
  .milestones .tl-node{flex:1;padding:28px 14px 0 0;border-top:3px solid var(--line)}
  .milestones .tl-node:before{top:-12px;left:0}
  .milestones h3{margin-top:12px}
  .rail .tl-node{display:grid;grid-template-columns:28% 1fr;gap:18px;padding:0 0 24px 30px;border-left:3px solid var(--line);margin-left:10px}
  .rail .tl-node:last-child{padding-bottom:0;border-color:transparent}
  .rail .tl-node:before{left:-11px;top:7px}
  .stats,.entities{display:grid;gap:22px}
  .stat{display:grid;grid-template-columns:1fr minmax(0,54%);align-items:baseline;gap:6px 16px}
  .stat b{font-size:32px;text-align:right;line-height:1.25}
  .track{grid-column:1/-1;height:14px;background:linear-gradient(to right,var(--accent) var(--lo),color-mix(in srgb,var(--accent) 45%,var(--bg)) var(--lo) var(--hi),var(--wash) var(--hi))}
  .metrics,.entities{grid-template-columns:repeat(2,1fr)}
  .metrics .stat{border:${s.borderWidthPx}px solid color-mix(in srgb,var(--line) 30%,transparent);display:flex;flex-direction:column;background:var(--wash);padding:20px;border-radius:var(--radius)}
  .metrics .stat:last-child:nth-child(odd){grid-column:1/-1}
  .metrics b{font-size:40px;color:var(--accent);text-align:left}
  .ledger .stat{border-bottom:1px solid var(--line);padding-bottom:10px}
  .ledger b{font-size:26px}
  .stage{display:grid;grid-template-columns:repeat(var(--cols),1fr);gap:12px;text-align:center;position:relative}
  .node,.relation>strong{background:var(--wash);border-radius:var(--radius);padding:14px;font-size:26px}
  .stage:first-child .node{background:var(--ink);color:var(--bg)}
  .stage:last-child .node{border-bottom:4px solid var(--accent)}
  .node small{display:block;font-size:23px;margin-top:6px}
  .link{color:var(--accent);font-size:22px;padding:6px 0}
  i{display:block;font:700 28px/1.1 sans-serif}
  .fork{margin-top:18px}
  .fork:before{content:"";position:absolute;inset:0 calc((100% + 12px)/var(--cols)/2 - 6px) auto;border-top:2px solid var(--accent)}
  .fork:after{content:"";position:absolute;left:50%;top:-18px;height:18px;border-left:2px solid var(--accent)}
  .fork .link:before{content:"";display:block;width:2px;height:12px;background:var(--accent);margin:-6px auto 0}
  .entity{border:${s.borderWidthPx}px solid var(--line);border-radius:var(--radius);overflow:hidden}
  .entity strong{display:block;background:var(--wash);padding:14px;font-size:26px}
  .attr{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;padding:10px;border-top:1px solid var(--line);font-size:22px}
  .attr b,.ends{color:var(--accent)}
  .attr small{margin-left:auto;color:var(--muted);font-size:22px}
  .relation{display:grid;grid-template-columns:1fr 27% 1fr;align-items:center;text-align:center;gap:8px;margin:12px 0}
  .bridge{font-size:22px}
  .ends{display:flex;align-items:center;gap:4px}
  hr{flex:1;border:0;border-top:2px solid currentColor}
  .entities{margin-top:26px}
  [data-focus]{background:var(--wash);border-left:7px solid var(--accent);padding:20px}
  .turning .tl-node{display:grid;grid-template-columns:28% 1fr;gap:18px;padding:18px;border-bottom:1px solid var(--line)}
  .turning [data-focus] h3{font-size:32px}
  .turning .tl-node:before{display:none}
  .alternating .tl{background:linear-gradient(var(--line),var(--line)) center/3px 100% no-repeat}
  .alternating .tl-node{width:calc(50% + 10px);padding:4px 34px 12px;text-align:right}
  .alternating .tl-node:before{right:0;top:10px}
  .alternating .tl-node:nth-child(even){margin-left:calc(50% - 10px);text-align:left}
  .alternating .tl-node:nth-child(even):before{left:0}
  .spotlight [data-focus]{order:-1;display:flex;flex-direction:column}
  .spotlight [data-focus] b{font-size:56px;color:var(--accent);text-align:left}
  .versus,.folio{grid-template-columns:repeat(2,minmax(0,1fr))}
  :is(.versus,.folio) .stat{display:flex;flex-direction:column;padding:18px;border-top:4px solid var(--accent)}
  :is(.versus,.folio) b{font-size:38px;text-align:left}
  .versus .stat:last-child{background:var(--wash)}
  .folio{grid-template-columns:1.15fr 1fr}
  .folio [data-focus]{grid-column:1;grid-row:1/span 3;justify-content:center;background:var(--ink);color:var(--bg);border-left:0}
  .folio [data-focus] b{font-size:48px}
  [data-layout="layers"] .node{border-left:8px solid var(--accent);border-radius:0;text-align:left}
  [data-layout="sequence"]{counter-reset:step}
  [data-layout="sequence"] .node{counter-increment:step;display:grid;grid-template-columns:70px 1fr;text-align:left}
  [data-layout="sequence"] .node:before{content:counter(step,decimal-leading-zero);font-size:32px;font-weight:800;grid-row:1/span 2}
  [data-layout="hub"] .node[data-focus]{background:var(--accent);color:var(--inverse);font-size:30px}
  </style></head><body><article class="page"><h1>${esc(spec.title || '')}</h1><main data-layout="${design.layout}">${render(spec, design, network)}</main>${source}</article></body></html>`;
}


export function buildGenerateImageHtml(generate, ratio = '16:9', inputTokens = {}, illustration = null, proposal = null) {
  return renderSpec(generate, ratio, inputTokens, illustration, proposal);
}

function renderSpec(generate, ratio, inputTokens, illustration, proposal, network = null) {
  const size = RATIO_SIZE[ratio] || { width: 750, height: Math.round(750 * 0.62) };
  const tokens = normalizeTokens(inputTokens);
  if (['timeline','datacard','diagram','erdiagram'].includes(generate?.kind)) {
    const spec = generate.kind === 'erdiagram' ? normalizeErDiagram(generate) : generate;
    const design = selectDesign(generate, proposal);
    if (!network && ['network','hierarchy'].includes(design.layout)) design.layout = 'lanes';
    let html = infographic(spec, size, tokens, design, network);
    if (generate.kind === 'datacard' && illustration?.base64) {
      const mime=String(illustration.mimeType||'image/png');
      const css=`<style>.page{position:relative;background-image:linear-gradient(rgba(255,249,235,.68),rgba(255,249,235,.68)),url(data:${mime};base64,${illustration.base64});background-position:center;background-repeat:no-repeat;background-size:contain}</style>`;
      html=html.replace('</head>',`${css}</head>`);
    }
    return { html, ...size, design };
  }
  throw new Error(`未知的可生成图片类型：${generate?.kind || '未声明'}`);
}

export async function prepareInfographic(generate, ratio, tokens, illustration, proposal) {
  let network = null;
  if (generate.kind === 'erdiagram') {
    const spec = normalizeErDiagram(generate);
    const { layout } = selectDesign(generate, proposal);
    if (['network','hierarchy'].includes(layout)) {
      try {
        network = await routeEntities(spec, layout, (RATIO_SIZE[ratio]?.width || 750) - 68);
      } catch {
        // Offline packaging or layout failure must not lose relationships.
      }
    }
  }
  return renderSpec(generate, ratio, tokens || {}, illustration, proposal, network);
}

export function managedSpec(item, generate = item?.generate) {
  const meta = item?.generation;
  if (item?.manualOverride === true || meta?.mode === 'manual' || meta?.mode === 'manga-datacard' || meta?.sourceUrl ||
      (!item?.generated && (item?.localPath || item?.url))) return null;
  const kinds = ['timeline','erdiagram','datacard','diagram'];
  const spec = generate || (item?.generated && kinds.includes(meta?.mode) ? meta.spec : null);
  return kinds.includes(spec?.kind) && spec.style !== 'manga' ? spec : null;
}

export function imageVersion(spec, ratio, tokens, design) {
  const data = [1, spec, ratio, normalizeTokens(tokens), design?.layout, design?.highlightIndex];
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export async function generateArticleImage({ workspaceRoot, workdir, slotId, generate, ratio, tokens = null, illustration = null, design:proposal = null, renderHtmlPages = null }) {
  if (!['diagram','erdiagram'].includes(generate?.kind) && !generate?.items?.length) throw new Error('该占位没有可生成的结构化数据');
  const visualTokens = tokens || resolveArticleImageTokens(workdir);
  const { html, width, height, design } = await prepareInfographic(generate, ratio, visualTokens, illustration, proposal);
  const safeName = String(slotId || 'image').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
  const imageDir = path.join(workdir, 'images');
  fs.mkdirSync(imageDir, { recursive: true });
  // Windows 下 Node 对含中文的临时目录执行 recursive rm 可能静默残留；临时前缀保持 ASCII。
  const tempDir = fs.mkdtempSync(path.join(imageDir, '.generate-'));
  const tempHtmlPath = path.join(tempDir, `${safeName}.html`);
  const htmlPath = path.join(imageDir, `${safeName}.html`);
  const target = path.join(imageDir, `${safeName}.png`);
  try {
    fs.writeFileSync(tempHtmlPath, html, 'utf8');
    let execute = renderHtmlPages;
    if (!execute) {
      const screenshotModule = resolveSkillFile({ workspaceRoot, skillName: 'html-pages-to-images', relativePath: 'index.js' });
      ({ execute } = await import(`${pathToFileURL(screenshotModule).href}?v=${Date.now()}`));
    }
    const result = await execute({ htmlFile: tempHtmlPath, outputDir: tempDir, selector: '.page', pageWidth: width, pageHeight: height, deviceScaleFactor: 2 });
    if (!result.success) throw new Error(`配图生成截图失败：${result.message}`);
    const images = (result.data.images || []).map((item) => (typeof item === 'string' ? item : item.path || item.filePath)).filter(Boolean);
    if (!images.length || !fs.existsSync(images[0])) throw new Error('配图生成未产出 PNG');
    fs.copyFileSync(images[0], target);
    fs.copyFileSync(tempHtmlPath, htmlPath);
    // Element screenshots include content beyond the minimum viewport height.
    const header = Buffer.alloc(24);
    const fd = fs.openSync(target, 'r');
    try {
      fs.readSync(fd, header, 0, header.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const actualHeight = header.toString('ascii', 12, 16) === 'IHDR'
      ? Math.round(header.readUInt32BE(20) / 2) : height;
    return { localPath: target, htmlPath, design, imageVersion:imageVersion(generate,ratio,visualTokens,design), width, height: actualHeight };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
