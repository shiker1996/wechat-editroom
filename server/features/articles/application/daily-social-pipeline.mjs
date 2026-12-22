import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { batchArticlesDir } from '../../../platform/core/workspace-paths.mjs';
import { resolveSkillFile } from '../../../platform/llm/skill-runtime.mjs';
import { escapeHtml } from '../../../shared/rendering/html-utils.mjs';

const PAGE_WIDTH = 1080;
const PAGE_HEIGHT = 1440;
const OUTPUT_DIR = 'pages';
const MANIFEST_FILE = 'brief-social-manifest.json';
const HTML_FILE = 'daily-brief.html';

function clip(value, max) {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

function textOf(value) {
  if (typeof value === 'string') return value.trim();
  return String(value?.claim || value?.statement || value?.fact || value?.text || '').trim();
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function sourcesForEvents(events, eventIds) {
  const wanted = new Set((eventIds || []).map(String));
  const sources = [];
  const seen = new Set();
  const labels = new Set();
  for (const event of events) {
    if (wanted.size && !wanted.has(String(event.event_id))) continue;
    for (const source of event.sources || []) {
      if (!source?.url || seen.has(source.url)) continue;
      seen.add(source.url);
      const label = source.source || hostOf(source.url);
      if (labels.has(label)) continue;
      labels.add(label);
      sources.push({ title: source.title || '', source: label, url: source.url, domain: hostOf(source.url) });
      if (sources.length >= 4) return sources;
    }
  }
  return sources;
}

function fallbackPlan(events, range, date = '') {
  const groups = [];
  const pagesCount = Math.min(4, Math.max(2, Math.ceil(events.length / 2)));
  for (let index = 0; index < pagesCount; index += 1) {
    const members = events.filter((_, itemIndex) => itemIndex % pagesCount === index);
    if (!members.length) continue;
    const first = members[0];
    groups.push({
      kicker: first.category || '热点观察',
      title: members.length === 1 ? first.title : `${first.title} 等 ${members.length} 个信号`,
      summary: members.map((event) => event.conclusion).filter(Boolean).join(' ').slice(0, 90),
      points: members.flatMap((event) => (event.key_facts || []).slice(0, 2)).slice(0, 4),
      event_ids: members.map((event) => event.event_id),
    });
  }
  const dateLabel = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? `${Number(String(date).slice(5, 7))}月${Number(String(date).slice(8, 10))}日` : '';
  return {
    title: `${dateLabel}热点早报`,
    subtitle: `从 ${events.length} 个热点事件里，挑出今天值得先看的信号。`,
    highlights: groups.slice(0, 3).map((page) => page.title).slice(0, 3),
    pages: groups,
    ending: { title: '把变化连起来看', takeaway: '单条消息只是截面；把同一主体、动作与场合的变化放在一起，才能看见真正的趋势。', question: '今天这组信号里，哪一条会改变你接下来的判断？' },
  };
}

function parsePlan(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('图文方案不是 JSON 对象');
  return JSON.parse(raw.slice(start, end + 1));
}

function normalizePlan(plan, events, range, date = '') {
  const fallback = fallbackPlan(events, range, date);
  const known = new Map(events.map((event) => [String(event.event_id), event]));
  const rawPages = Array.isArray(plan?.pages) ? plan.pages.filter((page) => page && typeof page === 'object').slice(0, 5) : [];
  const pages = rawPages.map((page, index) => {
    let ids = [...new Set((Array.isArray(page.event_ids) ? page.event_ids : []).map(String).filter((id) => known.has(id)))];
    if (!ids.length) ids = [events[index % events.length].event_id];
    const members = ids.map((id) => known.get(id));
    const points = (Array.isArray(page.points) ? page.points : []).map((point) => clip(textOf(point), 46)).filter(Boolean).slice(0, 4);
    return {
      kicker: clip(page.kicker || members[0]?.category || '热点观察', 16),
      title: clip(page.title || members[0]?.title || '热点进展', 24),
      summary: clip(page.summary || members[0]?.conclusion || '', 96),
      points: points.length ? points : members.flatMap((event) => (event.key_facts || []).slice(0, 2)).map((fact) => clip(textOf(fact), 46)).filter(Boolean).slice(0, 4),
      eventIds: ids,
      sources: sourcesForEvents(events, ids),
    };
  }).filter((page) => page.title && (page.summary || page.points.length));
  if (pages.length < 2) return { ...fallback, allSources: sourcesForEvents(events, events.map((event) => event.event_id)) };
  const highlights = (Array.isArray(plan?.highlights) ? plan.highlights : []).map((item) => clip(textOf(item), 40)).filter(Boolean).slice(0, 3);
  const allSources = sourcesForEvents(events, events.map((event) => event.event_id));
  return {
    title: clip(plan.title || fallback.title, 26),
    subtitle: clip(plan.subtitle || fallback.subtitle, 64),
    highlights: highlights.length ? highlights : pages.slice(0, 3).map((page) => page.title),
    pages,
    ending: {
      title: clip(plan.ending?.title || fallback.ending.title, 22),
      takeaway: clip(plan.ending?.takeaway || fallback.ending.takeaway, 120),
      question: clip(plan.ending?.question || fallback.ending.question, 60),
    },
    allSources,
  };
}

const CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#e9e4d8}
body{font-family:"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased}
.serif{font-family:"Songti SC","STSong","Noto Serif CJK SC","SimSun",serif}
.page{position:relative;width:${PAGE_WIDTH}px;height:${PAGE_HEIGHT}px;overflow:hidden;page-break-after:always;break-after:page}
.page:last-child{page-break-after:auto;break-after:auto}
.cover{background:radial-gradient(120% 90% at 92% 8%,#2d6b56 0%,#163e34 44%,#0d2b25 100%);color:#f4efe2;padding:74px 78px 62px;display:flex;flex-direction:column}
.cover::before{content:"";position:absolute;inset:32px;border:1px solid rgba(222,196,134,.34);pointer-events:none}
.cover-ring{position:absolute;border-radius:50%;border:1px solid rgba(222,196,134,.2);pointer-events:none}
.ring-a{width:700px;height:700px;right:-260px;top:-230px;box-shadow:0 0 0 70px rgba(222,196,134,.035),0 0 0 150px rgba(222,196,134,.025)}
.ring-b{width:360px;height:360px;right:120px;bottom:-170px;background:radial-gradient(circle at 35% 30%,rgba(193,76,58,.34),rgba(193,76,58,0) 68%)}
.cover-top{position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center}
.brand{display:flex;align-items:center;gap:14px;font-size:24px;letter-spacing:.12em}
.brand-mark{display:grid;place-items:center;width:50px;height:50px;border-radius:10px;background:#c14c3a;color:#fff6ea;font:700 28px/1 "Songti SC","STSong",serif}
.issue{font:600 15px/1.5 "Courier New",monospace;letter-spacing:.16em;color:#ddc784;text-transform:uppercase}
.cover-main{position:relative;z-index:2;margin-top:92px;flex:1}
.cover-kicker{font:600 19px/1.5 "Courier New",monospace;letter-spacing:.08em;color:#ddc784;margin-bottom:28px}
.cover h1{margin:0;max-width:850px;font-family:"Songti SC","STSong","Noto Serif CJK SC","SimSun",serif;font-weight:800;font-size:92px;line-height:1.16;letter-spacing:-.03em;color:#fbf6ea;text-wrap:balance}
.cover-sub{max-width:740px;margin:30px 0 0;font-size:31px;line-height:1.65;color:rgba(246,240,226,.85);font-weight:400}
.cover-points{list-style:none;margin:46px 0 0;padding:0;display:grid;gap:15px;max-width:780px}
.cover-points li{display:flex;gap:14px;align-items:flex-start;font-size:26px;line-height:1.55;color:#f0eadb}
.cover-points i{flex:none;display:grid;place-items:center;width:34px;height:34px;margin-top:3px;border-radius:50%;border:1px solid rgba(221,199,132,.55);font:600 15px/1 "Courier New",monospace;font-style:normal;color:#ddc784}
.cover-foot{position:relative;z-index:2;display:flex;justify-content:space-between;gap:20px;padding-top:22px;border-top:1px solid rgba(221,199,132,.3);font:500 16px/1.5 "Courier New",monospace;letter-spacing:.03em;color:rgba(240,234,219,.66)}
.content{background:#f6f2e8;color:#17251f;padding:66px 78px 56px;display:flex;flex-direction:column}
.content::before{content:"";position:absolute;inset:0;background:radial-gradient(70% 46% at 105% 0%,rgba(193,76,58,.09),transparent 70%),radial-gradient(55% 40% at -8% 100%,rgba(31,93,74,.08),transparent 72%);pointer-events:none}
.page-head{position:relative;z-index:1;display:flex;justify-content:space-between;align-items:center;padding-bottom:20px;border-bottom:1px solid rgba(23,37,31,.2)}
.page-kicker{display:inline-flex;align-items:center;gap:10px;font-size:18px;font-weight:700;letter-spacing:.05em;color:#1f5d4a}
.page-kicker::before{content:"";width:9px;height:9px;background:#c14c3a;transform:rotate(45deg)}
.page-index{font:600 16px/1.5 "Courier New",monospace;color:#6d736b;letter-spacing:.06em}
.content-body{position:relative;z-index:1;flex:1;padding-top:44px}
.content-rule{width:58px;height:5px;background:#c14c3a;margin-bottom:26px}
.content h2{margin:0;font-family:"Songti SC","STSong","Noto Serif CJK SC","SimSun",serif;font-weight:800;font-size:62px;line-height:1.28;letter-spacing:-.02em;color:#17251f;text-wrap:balance}
.content-summary{margin:25px 0 0;font-size:32px;line-height:1.72;color:#34443c;font-weight:400}
.content-points{list-style:none;margin:38px 0 0;padding:0;display:grid;gap:19px}
.content-points li{display:flex;align-items:flex-start;gap:15px;padding:17px 20px;border:1px solid rgba(23,37,31,.15);border-radius:12px;background:rgba(255,253,247,.7)}
.content-points .dot{flex:none;display:grid;place-items:center;width:31px;height:31px;margin-top:3px;border-radius:8px;background:#1f5d4a;color:#f7f1e3;font:700 15px/1 "Courier New",monospace}
.content-points p{margin:0;font-size:28px;line-height:1.62;color:#20342c;overflow-wrap:anywhere}
.content-sources{position:relative;z-index:1;margin-top:30px;padding-top:17px;border-top:1px dashed rgba(23,37,31,.24);display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;color:#68746c;font-size:16px;line-height:1.5}
.content-sources>span{font-weight:700;color:#1f5d4a;margin-right:2px}
.content-sources em{font-style:normal;padding:3px 10px;border:1px solid rgba(23,37,31,.16);border-radius:999px;background:rgba(255,253,247,.7);color:#34443c}
.source-urls{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:6px;color:#7a827b;font:12px/1.5 "Courier New",monospace}
.page-foot{position:relative;z-index:1;display:flex;justify-content:space-between;gap:20px;margin-top:auto;padding-top:18px;border-top:1px solid rgba(23,37,31,.18);font:600 12px/1.5 "Courier New",monospace;letter-spacing:.08em;color:#7a827b}
.ending{background:radial-gradient(120% 90% at 8% 12%,#255e4c 0%,#173e34 48%,#0d2a24 100%);color:#f4efe2;padding:74px 78px 62px;display:flex;flex-direction:column}
.ending::before{content:"";position:absolute;inset:32px;border:1px solid rgba(222,196,134,.3);pointer-events:none}
.ending .brand-mark{background:#ddc784;color:#0d2a24}
.ending-kicker{margin-top:88px;font:600 17px/1.5 "Courier New",monospace;letter-spacing:.14em;color:#ddc784}
.ending h2{margin:24px 0 0;max-width:840px;font-family:"Songti SC","STSong","Noto Serif CJK SC","SimSun",serif;font-weight:800;font-size:76px;line-height:1.2;letter-spacing:-.02em;color:#fbf6ea;text-wrap:balance}
.ending-takeaway{max-width:800px;margin:30px 0 0;font-size:33px;line-height:1.75;color:rgba(246,240,226,.88)}
.ending-question{margin-top:46px;padding:28px 30px;border:1px solid rgba(221,199,132,.38);border-radius:14px;background:rgba(255,250,238,.06);max-width:840px}
.ending-question span{display:block;font:600 15px/1.5 "Courier New",monospace;letter-spacing:.1em;color:#ddc784;margin-bottom:10px}
.ending-question p{margin:0;font:600 30px/1.65 "Songti SC","STSong","Noto Serif CJK SC","SimSun",serif;color:#fbf6ea}
.ending-sources{margin-top:auto;padding-top:22px;border-top:1px solid rgba(221,199,132,.3);color:rgba(240,234,219,.7);font-size:15px;line-height:1.65}
.ending-sources>span{display:block;margin-bottom:8px;font:600 12px/1.5 "Courier New",monospace;letter-spacing:.1em;color:#ddc784}
.ending-sources em{font-style:normal;margin-right:13px;white-space:nowrap}
`;

function htmlFor(plan, meta) {
  const esc = (value) => escapeHtml(String(value ?? ''));
  const date = meta.date || '';
  const rangeLabel = meta.range?.label || '';
  const brand = `<div class="brand"><span class="brand-mark">见</span><span class="serif">见字早报</span></div>`;
  const cover = `<section class="page cover">
    <span class="cover-ring ring-a"></span><span class="cover-ring ring-b"></span>
    <header class="cover-top">${brand}<span class="issue">Morning Brief · ${esc(date)}</span></header>
    <div class="cover-main">
      <div class="cover-kicker">${esc(date)} · 热点早报</div>
      <h1>${esc(plan.title)}</h1>
      <p class="cover-sub">${esc(plan.subtitle)}</p>
      <ul class="cover-points">${plan.highlights.map((item, index) => `<li><i>${String(index + 1).padStart(2, '0')}</i><span>${esc(item)}</span></li>`).join('')}</ul>
    </div>
    <footer class="cover-foot"><span>${esc(rangeLabel || '热点雷达 · 实时选题')}</span><span>${meta.eventCount} 个热点事件 · ${plan.pages.length} 页速览</span></footer>
  </section>`;
  const content = plan.pages.map((page, index) => `<section class="page content">
    <header class="page-head"><span class="page-kicker">${esc(page.kicker)}</span><span class="page-index">${String(index + 1).padStart(2, '0')} / ${String(plan.pages.length).padStart(2, '0')}</span></header>
    <div class="content-body">
      <div class="content-rule"></div>
      <h2>${esc(page.title)}</h2>
      ${page.summary ? `<p class="content-summary">${esc(page.summary)}</p>` : ''}
      ${page.points.length ? `<ul class="content-points">${page.points.map((point, pointIndex) => `<li><span class="dot">${pointIndex + 1}</span><p>${esc(point)}</p></li>`).join('')}</ul>` : ''}
    </div>
    ${page.sources.length ? `<div class="content-sources"><span>消息来源</span>${page.sources.slice(0, 3).map((source) => `<em>${esc(clip(source.source || source.domain || '热点雷达', 28))}</em>`).join('')}</div><div class="source-urls">${page.sources.slice(0, 3).map((source) => `<span>${esc(source.domain || hostOf(source.url))}</span>`).join('')}</div>` : ''}
    <footer class="page-foot"><span>见字 · MORNING BRIEF</span><span>${esc(date)} · 热点雷达</span></footer>
  </section>`).join('');
  const ending = `<section class="page ending">
    <header class="cover-top">${brand}<span class="issue">Editor's Note</span></header>
    <div class="ending-kicker">TODAY'S TAKEAWAY</div>
    <h2>${esc(plan.ending.title)}</h2>
    <p class="ending-takeaway">${esc(plan.ending.takeaway)}</p>
    <div class="ending-question"><span>今日一问</span><p>${esc(plan.ending.question)}</p></div>
    <div class="ending-sources"><span>本期来源</span>${(plan.allSources || []).slice(0, 8).map((source) => `<em>${esc(source.source || source.domain || '热点雷达')}</em>`).join('')}</div>
  </section>`;
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(plan.title)}</title><style>${CSS}</style></head><body>${cover}${content}${ending}</body></html>`;
}

function artifact(store, batchId, name, filePath, trace) {
  const stat = fs.statSync(filePath);
  store.upsertArtifact({ batchId, kind: '早报图文', name, path: filePath, size: stat.size, modifiedAt: stat.mtime.toISOString(), rootRunId: trace.rootRunId ?? null, workflowRunId: trace.workflowRunId ?? null, stageId: trace.stageId ?? null });
}

export function dailySocialDir(workspaceRoot, batch) {
  return path.join(batchArticlesDir(workspaceRoot, batch), 'daily', 'social');
}

export function readDailySocialManifest(workspaceRoot, batch) {
  try {
    const file = path.join(dailySocialDir(workspaceRoot, batch), MANIFEST_FILE);
    if (!fs.existsSync(file)) return null;
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    return manifest && Array.isArray(manifest.images) ? manifest : null;
  } catch { return null; }
}

export async function runDailySocialPipeline({ gateway, store, batchId, provider, workspaceRoot, sourceEvents = [], sourceFocus = null, sourceRange = null, focuses = [], rootRunId = null, workflowRunId = null, onProgress = () => {} }) {
  const batch = store.getBatch(batchId);
  if (!batch) throw new Error('批次不存在');
  const events = Array.isArray(sourceEvents) ? sourceEvents : [];
  if (events.length < 2) throw new Error('早报图文至少需要 2 个热点事件');
  const workdir = dailySocialDir(workspaceRoot, batch);
  fs.mkdirSync(workdir, { recursive: true });
  onProgress('早报图文 1/4 依据事件卡事实规划卡片内容');
  const system = [
    '你是《见字》每日早报的图文编辑。请把用户选定的热点雷达事件整理为一组可直接发布的早报图文卡片。',
    '只输出一个 JSON 对象，不要 Markdown 代码块或解释。结构：',
    '{"title":"早报主标题","subtitle":"一句导语","highlights":["封面要点1","封面要点2","封面要点3"],"pages":[{"kicker":"栏目/分类","title":"本页标题","summary":"本页导语","points":["要点1","要点2"],"event_ids":["事件ID"]}],"ending":{"title":"收束标题","takeaway":"有条件的趋势判断","question":"具体可作答的互动问题"}}',
    '硬性要求：1) 只能使用输入事件中的结论、已确认事实与来源，不得补充模型知识或编造数字、引语、因果；2) 每个内容页的 event_ids 必须来自输入，优先把同一主题的事件合并成 2–5 页，覆盖全部选定事件；3) 每页给 2–4 条可扫读要点，每条不超过 42 字；标题不超过 20 字，摘要不超过 68 字，导语不超过 48 字，封面要点不超过 24 字；4) 不写“据爆料”“有消息称”；5) 结尾给有条件判断和一个具体、可作答的留言问题，禁止泛问“你怎么看”。',
  ].join('\n');
  const payload = {
    date: batch.batch_date,
    range: sourceRange ? { from: sourceRange.from, to: sourceRange.to, label: sourceRange.label } : null,
    focus: sourceFocus || null,
    events: events.map((event) => ({
      event_id: event.event_id,
      title: event.title,
      conclusion: event.conclusion,
      background: event.background,
      key_facts: event.key_facts,
      uncertainties: event.uncertainties,
      category: event.category,
      sources: (event.sources || []).slice(0, 3).map((source) => ({ source: source.source, title: source.title, url: source.url, time: source.time })),
    })),
  };
  let plan = null;
  try {
    const result = await gateway.complete({ provider, purpose: 'daily-social-planning', batchId, maxOutputTokens: 3400, jsonMode: true, messages: [
      { role: 'system', content: system, protected: true },
      { role: 'user', content: JSON.stringify(payload), protected: true },
    ] });
    plan = normalizePlan(parsePlan(typeof result === 'string' ? result : result?.content ?? ''), events, sourceRange || { from: null, to: null, label: '' }, batch.batch_date);
  } catch {
    onProgress('早报图文 1/4 方案解析未通过，改用事件卡自动排版');
  }
  if (!plan) plan = normalizePlan(fallbackPlan(events, sourceRange || { from: null, to: null, label: '' }, batch.batch_date), events, sourceRange || { from: null, to: null, label: '' }, batch.batch_date);
  const planPath = path.join(workdir, MANIFEST_FILE);
  const htmlPath = path.join(workdir, HTML_FILE);
  const html = htmlFor(plan, {
    date: batch.batch_date,
    range: sourceRange,
    eventCount: events.length,
  });
  fs.writeFileSync(htmlPath, html, 'utf8');
  onProgress(`早报图文 2/4 已生成 ${plan.pages.length + 2} 页卡片版式`);
  const outputDir = path.join(workdir, OUTPUT_DIR);
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  onProgress('早报图文 3/4 渲染卡片图片');
  const screenshotModule = resolveSkillFile({ workspaceRoot, skillName: 'html-pages-to-images', relativePath: 'index.js' });
  const { execute } = await import(`${pathToFileURL(screenshotModule).href}?v=${Date.now()}`);
  const result = await execute({ htmlFile: htmlPath, outputDir, selector: '.page', pageWidth: PAGE_WIDTH, pageHeight: PAGE_HEIGHT, deviceScaleFactor: 1 });
  if (!result?.success) throw new Error(`早报图文截图失败：${result?.message || '未知错误'}`);
  const rawImages = (result.data?.images || []).map((item) => (typeof item === 'string' ? item : item?.path || item?.filePath)).filter(Boolean);
  if (rawImages.length !== plan.pages.length + 2) throw new Error(`早报图文页数不一致：应为 ${plan.pages.length + 2} 页，实际 ${rawImages.length} 页`);
  const pageTitles = ['封面', ...plan.pages.map((page) => page.title), plan.ending.title];
  const images = [];
  for (let index = 0; index < rawImages.length; index += 1) {
    const source = rawImages[index];
    if (!fs.existsSync(source) || fs.statSync(source).size < 1000) throw new Error(`早报图文第 ${index + 1} 页图片无效`);
    const name = `morning-brief-${String(index + 1).padStart(2, '0')}.png`;
    const target = path.join(outputDir, name);
    if (path.resolve(source) !== path.resolve(target)) fs.copyFileSync(source, target);
    images.push({ name, title: pageTitles[index] || `第 ${index + 1} 页`, index: index + 1 });
  }
  const manifest = {
    title: plan.title,
    subtitle: plan.subtitle,
    coverHighlights: plan.highlights,
    ending: plan.ending,
    pages: plan.pages.map((page, index) => ({ kicker: page.kicker, title: page.title, summary: page.summary, points: page.points, sources: page.sources, image: images[index + 1]?.name || '' })),
    allSources: plan.allSources || [],
    images,
    html: HTML_FILE,
    source: 'radar',
    range: sourceRange,
    eventIds: events.map((event) => event.event_id),
    focuses,
    outputKind: 'social',
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(planPath, JSON.stringify(manifest, null, 2), 'utf8');
  const trace = { rootRunId, workflowRunId, stageId: 'daily-social' };
  artifact(store, batchId, '早报图文 HTML', htmlPath, trace);
  artifact(store, batchId, '早报图文清单', planPath, trace);
  for (const image of images) artifact(store, batchId, `早报图文 · ${image.title}`, path.join(outputDir, image.name), trace);
  onProgress(`早报图文完成：${images.length} 页卡片 · ${plan.pages.length} 个内容页`);
  return {
    workdir, htmlPath, manifestPath: planPath, title: plan.title, subtitle: plan.subtitle,
    pageCount: images.length, images: images.map((image) => image.name),
    visibleChars: Array.from(`${plan.title}${plan.subtitle}${plan.pages.map((page) => `${page.title}${page.summary}${page.points.join('')}`).join('')}`).length,
    eventCount: events.length, focuses, source: 'radar', range: sourceRange, eventIds: events.map((event) => event.event_id),
    outputKind: 'social', needsEditorialReview: false, publicationReady: true,
  };
}

export { normalizePlan as normalizeDailySocialPlan, fallbackPlan as fallbackDailySocialPlan, htmlFor as renderDailySocialHtml };
