import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';
import { mountResearchCenter } from './hotspot-research.js';

const api = (path, options = {}) => request('/api/' + path, options);
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const time = (value) => (value ? new Date(value).toLocaleString() : '—');
const fmtShort = (value) => (value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
const fmtDay = (value) => (value ? new Date(value).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : '时间未知');

const BOARD_LABELS = { all: '全部事件', latest: '最新', rising: '快速上升', picked: '账号精选', potential: '潜力选题', hot: '当前热门', major: '重大进展', followup: '值得跟进', followed: '关注中' };
const FORMAT_LABELS = { '': '全部形式', article: '适合深度文章', social_cards: '适合图文', short_post: '适合快速短帖' };

export async function mountOpportunities(root) {
  if (!root) return;
  let board = 'all', format = '', asOf = '', selectedId = '', detail = null, timeline = null, workspaces = [], data = null, items = [], nextCursor = null, query = '', loadingMore = false, pendingResearch = null;
  let tab = (() => { try { const saved = sessionStorage.getItem('hotspot-center-tab'); return ['events', 'relations', 'research'].includes(saved) ? saved : 'events'; } catch { return 'events'; } })(), globalRelations = null, globalWindow = '24h', timeWindow = '24h';
  root.innerHTML = `<style>
    .hotspot-flow-strip{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0 14px;padding:9px 12px;border:1px solid var(--line,#d8d4c8);border-radius:12px;background:rgba(255,255,255,.55);font-size:13px}
    .hotspot-flow-strip span b{color:var(--accent,#2f6b52);margin-right:4px}.hotspot-flow-strip i{font-style:normal;color:var(--muted,#888)}
    .hotspot-advanced{margin-top:18px;border-top:1px dashed var(--line,#d8d4c8);padding-top:10px}.hotspot-advanced>summary{cursor:pointer;font-weight:600;padding:6px 0}
    .opportunity-quick-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0}.opportunity-quick-actions select{padding:4px 6px}
    .opportunity-timeline{list-style:none;padding:0;margin:6px 0}.opportunity-timeline li{padding:5px 0;border-bottom:1px solid var(--line,#eee);font-size:13px}.opportunity-timeline li small{color:var(--muted,#777)}
    .opportunity-list-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px}.opportunity-form-actions{margin-top:4px}
    .hotspot-creation-entry{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 10px;border:1px dashed var(--line,#d8d4c8);border-radius:10px;margin:0 0 10px}
    .hotspot-center-tabs{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:2px 0 12px;padding:8px 10px;border:1px solid var(--line,#d8d4c8);border-radius:12px;background:rgba(0,0,0,.025)}
    .hotspot-center-tabs [data-hc-tab]{appearance:none;border:1px solid var(--line,#d8d4c8);background:var(--surface,#fff);color:var(--ink,#222);padding:7px 14px;border-radius:999px;cursor:pointer;font-weight:600;line-height:1.2}
    .hotspot-center-tabs [data-hc-tab]:hover{border-color:var(--accent,#2f6b52)}
    .hotspot-center-tabs [data-hc-tab].active,.hotspot-center-tabs [data-hc-tab][aria-selected="true"]{background:var(--accent,#2f6b52);border-color:var(--accent,#2f6b52);color:#fff}
    .hotspot-center-tabs .story-meta{margin:0;flex:1 1 260px;line-height:1.5}
    .hotspot-creation-entry button{padding:5px 10px;border:1px solid var(--line,#d8d4c8);border-radius:8px;background:var(--surface,#fff);color:var(--ink,#222);cursor:pointer}
    .opportunities-panel .hub-panel{border:1px solid var(--line,#d8d4c8);border-radius:12px;padding:12px;background:var(--surface,#fff);margin:10px 0}
    .opportunities-panel .hub-panel h4{margin:0 0 8px;font-size:15px}
    .opportunities-panel .hub-list{list-style:none;padding:0;margin:6px 0;display:grid;gap:4px}
    .opportunities-panel .hub-list li{padding:5px 0;border-bottom:1px solid var(--line,#eee);font-size:13px;line-height:1.5}
    .opportunities-panel .hub-list li:last-child{border-bottom:0}
    .opportunities-panel .hub-table{width:100%;border-collapse:collapse;font-size:13px}
    .opportunities-panel .hub-table th,.opportunities-panel .hub-table td{padding:7px 6px;border-bottom:1px solid var(--line,#e6e2d7);text-align:left;vertical-align:top}
    .opportunities-panel .hub-table th{font-weight:700;background:rgba(0,0,0,.03)}
    .opportunities-panel .research-head{display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap;margin:4px 0 10px}
    .opportunities-panel .research-head h4{margin:0 0 4px}
    .opportunities-panel .research-json{white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;background:rgba(0,0,0,.035);padding:10px;border-radius:8px;font-size:12px;line-height:1.6}
    .opportunities-panel .research-budget-form{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;padding:8px;border:1px dashed var(--line,#d8d4c8);border-radius:8px}
    .opportunities-panel .research-budget-form label{display:inline-flex;align-items:center;gap:4px;font-size:12px}
    .opportunities-panel .research-budget-form input[type="number"],.opportunities-panel .research-budget-form select#hr-auto-provider{padding:4px 6px;border:1px solid var(--line,#d8d4c8);border-radius:6px;background:var(--surface,#fff);color:var(--ink,#222);max-width:240px}
    .opportunities-panel .hub-panel .opportunity-list-actions button,.opportunities-panel .research-head button,.opportunities-panel .research-budget-form button,.opportunities-panel #hc-global-relations button{padding:5px 9px;border:1px solid var(--line,#d8d4c8);border-radius:8px;background:var(--surface,#fff);color:var(--ink,#222);cursor:pointer}
    .opportunities-panel .hub-panel .opportunity-list-actions button:hover,.opportunities-panel .research-head button:hover,.opportunities-panel .research-budget-form button:hover,.opportunities-panel #hc-global-relations button:hover{border-color:var(--accent,#2f6b52)}
    .opportunities-panel .tracked-event-row.event-card{display:block;padding:14px;border-radius:12px;background:var(--surface,#fff);line-height:1.55}
    .event-card-top{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:4px}
    .event-rank{font-weight:700;color:var(--accent,#2f6b52)}.event-time,.event-badge{font-size:11px;color:var(--muted,#666);border:1px solid var(--line,#ddd);border-radius:999px;padding:1px 7px;background:rgba(0,0,0,.02)}
    .event-title-button{display:block;width:100%;padding:0;margin:2px 0 4px;border:0;background:transparent;text-align:left;cursor:pointer;color:var(--ink,#222)}
    .event-title-button strong{font-size:16px;line-height:1.4;font-weight:700;text-decoration:underline;text-decoration-color:rgba(47,107,82,.35);text-underline-offset:3px}
    .event-5w-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:6px 12px;margin:8px 0 6px;padding:8px 10px;border:1px solid var(--line,#e2dfd4);border-radius:8px;background:rgba(0,0,0,.015)}
    .event-5w-grid>div b{display:block;font-size:10px;letter-spacing:.04em;color:var(--accent,#2f6b52);margin-bottom:2px}
    .event-5w-grid>div span{font-size:12px;color:var(--ink,#333);line-height:1.5}
    .event-w-row{display:grid;grid-template-columns:158px minmax(0,1fr);gap:8px;align-items:start;margin:5px 0}
    .event-w-row b{font-size:11px;font-weight:700;color:var(--accent,#2f6b52);padding-top:2px}
    .event-w-row p{margin:0;font-size:13px;line-height:1.6;color:var(--ink,#333)}
    .event-w-row.why p{color:var(--muted,#555)}
    .event-w-row.how p{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
    @media(max-width:760px){.event-w-row{grid-template-columns:1fr;gap:1px}}
    .event-summary{margin:5px 0;font-size:13px;color:var(--ink,#333);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
    .event-headline{margin:4px 0;font-size:12px;color:var(--muted,#555);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .event-headline>span,.event-source-line>span{display:inline-block;margin-right:5px;padding:0 5px;border-radius:4px;background:rgba(0,0,0,.05);font-size:11px;color:var(--muted,#666)}
    .event-entity-line,.event-source-line,.event-judgement-line{display:flex;flex-wrap:wrap;gap:4px 10px;margin:4px 0;font-size:12px;color:var(--muted,#555)}
    .event-entity-line b{margin-right:3px;font-weight:600;color:var(--ink,#333)}
    .event-source-chip{color:var(--ink,#333)}
    .event-suggestion{margin:6px 0 2px;padding:5px 8px;border-left:3px solid var(--accent,#2f6b52);background:rgba(47,107,82,.06);font-size:12px;color:var(--ink,#333);border-radius:0 6px 6px 0}
    .opportunity-list-actions .primary-button{padding:5px 10px}
    .relation-window-bar{display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap}.relation-window-bar h4{margin:0}.relation-window-bar label{display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--muted,#666)}.relation-window-bar select,#op-window{padding:5px 7px;border:1px solid var(--line,#d8d4c8);border-radius:6px;background:var(--surface,#fff);color:var(--ink,#222)}
    .relation-group-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap;margin-bottom:6px}
    .relation-group-head small{display:block;color:var(--muted,#666);margin-top:3px}
    .relation-timeline{list-style:none;margin:8px 0;padding:0 0 0 16px;border-left:2px solid var(--line,#d8d4c8)}
    .relation-timeline-item{position:relative;display:grid;grid-template-columns:64px minmax(0,1fr);gap:8px;padding:7px 0}
    .relation-timeline-item::before{content:'';position:absolute;left:-21px;top:13px;width:8px;height:8px;border-radius:50%;background:var(--accent,#2f6b52)}
    .relation-time b{display:block;font-size:12px;color:var(--ink,#222)}.relation-time small{font-size:10px;color:var(--muted,#666)}
    .relation-event-body{min-width:0}.relation-title{padding:0;border:0;background:transparent;color:var(--ink,#222);font-size:13px;font-weight:600;text-align:left;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
    .relation-event-meta{margin:2px 0;font-size:11px;color:var(--muted,#666)}.relation-event-summary{margin:2px 0;font-size:12px;color:var(--muted,#555);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .relation-section{margin-top:14px;padding-top:10px;border-top:1px solid var(--line,#e2dfd4)}.relation-section:first-of-type{border-top:0;padding-top:0}
    .relation-section-head h4{margin:0 0 2px;font-size:15px}.relation-section-head .story-meta{margin:0 0 6px}
    .relation-kind-badge{display:inline-block;margin-right:6px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;vertical-align:middle}
    .relation-kind-badge.trend{background:rgba(47,107,82,.12);color:var(--accent,#2f6b52)}.relation-kind-badge.compare{background:rgba(180,90,40,.12);color:#9a4b1c}.relation-kind-badge.topic{background:rgba(60,90,140,.12);color:#345a8c}
    .relation-group-head b{font-size:14px}.relation-compare-grid,.topic-event-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;margin:8px 0}
    .relation-compare-card,.topic-event-card{border:1px solid var(--line,#d8d4c8);border-radius:10px;padding:10px;background:rgba(0,0,0,.018);min-width:0}
    .relation-compare-card{border-top:3px solid #b45a28}.relation-compare-card:nth-child(2n){border-top-color:#2f6b52}
    .topic-event-card{border-left:3px solid #3c5a8c}.topic-cluster-label{display:inline-block;margin:4px 0 2px;padding:3px 9px;border-radius:7px;background:rgba(60,90,140,.1);color:#345a8c;font-size:12px;font-weight:700}
    .relation-lane{display:inline-block;margin-bottom:4px;font-size:10px;letter-spacing:.04em;color:var(--muted,#666);text-transform:uppercase}.relation-compare-card .relation-title,.topic-event-card .relation-title{display:block;margin:2px 0;font-size:13px;font-weight:700;line-height:1.45}
    .relation-tip{margin:6px 0 0;padding:5px 8px;border-left:3px solid var(--line,#cfcabb);font-size:12px;color:var(--muted,#666);background:rgba(0,0,0,.015)}
    .opportunities-panel .tracked-events-list{max-height:none;overflow:visible;grid-template-columns:1fr}
    .event-drawer{position:fixed;inset:0;z-index:2000;display:flex;justify-content:flex-end}
    .event-drawer[hidden]{display:none!important}
    .event-drawer-backdrop{position:absolute;inset:0;width:100%;height:100%;border:0;padding:0;margin:0;background:rgba(16,24,18,.42);cursor:pointer}
    .event-drawer-panel{position:relative;z-index:1;width:min(760px,94vw);height:100%;overflow:auto;background:var(--surface,#fff);box-shadow:-12px 0 36px rgba(0,0,0,.22);padding:12px 18px 28px;box-sizing:border-box}
    .event-drawer-toolbar{position:sticky;top:-12px;z-index:3;display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 0 8px;margin-bottom:6px;background:var(--surface,#fff);border-bottom:1px solid var(--line,#d8d4c8)}
    .event-drawer-toolbar b{font-size:12px;letter-spacing:.06em;color:var(--muted,#666)}
    .event-drawer-toolbar button{padding:5px 12px;border:1px solid var(--line,#d8d4c8);border-radius:8px;background:var(--surface,#fff);color:var(--ink,#222);cursor:pointer}
    .event-drawer-panel .tracked-events-detail{border-left:0;padding:0;min-width:0;margin-top:8px}
    .event-drawer-panel .tracked-events-detail h3{line-height:1.4;margin:6px 0 8px}
    @media(max-width:760px){.event-drawer-panel{width:100vw;padding:10px 12px 24px}}
  </style><section class="opportunities-panel">
    <div class="hotspot-center-tabs" role="tablist" aria-label="热点中心一级入口">
      <button type="button" class="${tab === 'events' ? 'active' : ''}" data-hc-tab="events" aria-selected="${tab === 'events'}">事件机会</button>
      <button type="button" class="${tab === 'relations' ? 'active' : ''}" data-hc-tab="relations" aria-selected="${tab === 'relations'}">关系与研判</button>
      <button type="button" class="${tab === 'research' ? 'active' : ''}" data-hc-tab="research" aria-selected="${tab === 'research'}">深研任务</button>
      <span class="story-meta">发现事件 → 看关系与证据 → 指定深研 / 直接创作；关系图与研判基于当前批次产物，深研任务全局可见。</span>
    </div>
    <div class="hotspot-creation-entry"><b>其他创作方式：</b><button type="button" data-hc-go="tutorial">自主写作（不依赖事件）</button><button type="button" data-hc-go="daily">批次早报（多事件聚合文章）</button><button type="button" data-hc-go="social-editor">工具图文</button><button type="button" data-hc-go="social-event">事件图文</button><button type="button" data-hc-go="social-custom">自定义图文</button><span class="story-meta">旧能力保留并统一从热点中心可达；多事件聚合才进入批次早报/综合选题。</span></div>
    <section data-hc-panel="events">
    <div class="tracked-events-head"><div><span class="kicker">HOTSPOT CENTER · EVENT FIRST</span><h3>热点中心 · 创作机会</h3><p class="story-meta">多榜单发现机会 → 看事实/时间线 → 快速短帖、图文、文章或按需深研。全部事件都可检索、打开和发起创作，不因未上固定 Top K 被隐藏。</p></div>
      <div class="scope-tabs" role="tablist" aria-label="热点中心榜单">${Object.entries(BOARD_LABELS).map(([key, label]) => `<button type="button" class="${key === board ? 'active' : ''}" data-op-board="${key}">${label}</button>`).join('')}</div></div>
    <div class="tracked-events-tools"><input id="op-query" type="search" placeholder="搜索事件标题、主体、事实或建议问题" value=""><select id="op-window" aria-label="事件时间窗口"><option value="24h" ${timeWindow === '24h' ? 'selected' : ''}>近24小时</option><option value="72h" ${timeWindow === '72h' ? 'selected' : ''}>近3天</option><option value="7d" ${timeWindow === '7d' ? 'selected' : ''}>近7天</option><option value="30d" ${timeWindow === '30d' ? 'selected' : ''}>近30天</option><option value="all" ${timeWindow === 'all' ? 'selected' : ''}>全部时间</option></select><select id="op-format" aria-label="按创作形式筛选">${Object.entries(FORMAT_LABELS).map(([key, label]) => `<option value="${key}" ${key === format ? 'selected' : ''}>${label}</option>`).join('')}</select><button type="button" data-op-search>搜索</button><button type="button" data-op-clear>清空</button><small>窗口 <b id="op-window-label">${esc(data?.windowLabel || '近24小时')}</b>（按最近有效进展时间） · 快照 ${esc(asOf || '首次加载时生成')}；搜索与翻页基于同一冻结快照；缺失指标不填零、不参与自动派发。</small></div>
    <div id="op-list" class="tracked-events-list"></div>
    <div id="op-drawer" class="event-drawer" hidden><button type="button" class="event-drawer-backdrop" data-op-close-drawer aria-label="关闭事件详情"></button><aside class="event-drawer-panel" role="dialog" aria-modal="true" aria-label="事件详情"><div class="event-drawer-toolbar"><b>事件详情</b><button type="button" data-op-close-drawer>关闭</button></div><div id="op-detail" class="tracked-events-detail"></div></aside></div>
    </section>
    <section data-hc-panel="relations" hidden><div id="hc-global-relations"><p class="story-meta">加载全局事件关系…</p></div></section>
    <section data-hc-panel="research" hidden><div id="hc-research"><p class="story-meta">切换到“深研任务”加载研究任务与报告…</p></div></section>
  </section>`;
  const el = (selector) => root.querySelector(selector);
  const renderGlobalRelations = () => {
    const host = root.querySelector('#hc-global-relations'); if (!host) return;
    const r = globalRelations;
    if (!r) { host.innerHTML = '<p class="story-meta">加载全局事件关系…</p>'; return; }
    const actions = (group) => `<div class="opportunity-list-actions"><button type="button" data-rel-composite="article" data-event-ids="${esc(group.eventIds.join(','))}" data-rel-title="${esc(group.label)} · 综合选题">用这些事件写聚合文章</button><button type="button" data-rel-composite="social_cards" data-event-ids="${esc(group.eventIds.join(','))}" data-rel-title="${esc(group.label)} · 综合选题">用这些事件做聚合图文</button></div>`;
    const metaOf = (event) => [event.whoLabel, event.actionLabel, event.objectLabel].filter(Boolean).map(esc).join(' · ');
    const titleButton = (event) => `<button type="button" class="relation-title" data-op-open="${esc(event.id)}">${esc(event.title)}</button>`;
    const summaryOf = (event) => event.summary ? `<p class="relation-event-summary">${esc(event.summary)}</p>` : '';
    const trendCard = (group) => {
      const events = group.events || [];
      return `<div class="hub-panel relation-group relation-trend"><div class="relation-group-head"><div><span class="relation-kind-badge trend">趋势 · 按时间串联</span><b>${esc(group.label)}</b><small>${events.length} 个事件 · 按最近有效进展从早到晚${group.firstAt ? ` · ${esc(fmtDay(group.firstAt))} → ${esc(fmtDay(group.lastAt))}` : ''}</small></div>${actions(group)}</div><ol class="relation-timeline">${events.map((event) => `<li class="relation-timeline-item"><div class="relation-time"><b>${esc(fmtDay(event.effectiveAt || event.lastSeenAt))}</b><small>${event.effectiveAt ? esc(fmtShort(event.effectiveAt).split(' ').slice(-1)[0]) : ''}</small></div><div class="relation-event-body">${titleButton(event)}${metaOf(event) ? `<p class="relation-event-meta">${metaOf(event)}</p>` : ''}${summaryOf(event)}</div></li>`).join('')}</ol></div>`;
    };
    const comparisonCard = (group) => {
      const events = group.events || [];
      return `<div class="hub-panel relation-group relation-comparison"><div class="relation-group-head"><div><span class="relation-kind-badge compare">对比 / 关联</span><b>共同${group.type === 'topic' ? '话题' : '实体'}：${esc(group.label)}</b><small>${events.length} 个相关事件 · 并排对照，不按时间先后排序</small></div>${actions(group)}</div><div class="relation-compare-grid">${events.map((event, index) => `<article class="relation-compare-card"><span class="relation-lane">事件 ${String.fromCharCode(65 + index)}</span>${titleButton(event)}${metaOf(event) ? `<p class="relation-event-meta">${metaOf(event)}</p>` : ''}${summaryOf(event)}</article>`).join('')}</div><p class="relation-tip">并排看两个事件：哪些是同一主体的不同动作、哪些对象/条件不同；据此选择一个对比或关联角度作为综合选题，不需要按时间先后叙述。</p></div>`;
    };
    const topicCard = (group) => {
      const events = group.events || [];
      return `<div class="hub-panel relation-group relation-topic"><div class="relation-group-head"><div><span class="relation-kind-badge topic">话题关联 · 按话题聚类</span><b>${esc(group.label)}</b><small>${events.length} 个事件因共享话题聚合 · 不按时间先后排序</small></div>${actions(group)}</div><div class="relation-topic-cluster"><div class="topic-cluster-label">共享话题 · ${esc(group.label)}</div><div class="topic-event-grid">${events.map((event) => `<article class="topic-event-card">${titleButton(event)}${metaOf(event) ? `<p class="relation-event-meta">${metaOf(event)}</p>` : ''}${summaryOf(event)}</article>`).join('')}</div></div><p class="relation-tip">这些事件围绕同一话题被聚类在一起，适合挑选若干角度做话题合集或综合选题；它们之间不一定有先后关系。</p></div>`;
    };
    const groups = r.groups || [];
    const trends = groups.filter((group) => group.relationType === 'trend' || (!group.relationType && group.type !== 'topic' && group.eventIds.length >= 3));
    const comparisons = groups.filter((group) => group.relationType === 'comparison' || (!group.relationType && group.type !== 'topic' && group.eventIds.length < 3));
    const topics = groups.filter((group) => group.relationType === 'topic' || group.type === 'topic');
    const section = (title, desc, list, render) => list.length ? `<div class="relation-section"><div class="relation-section-head"><h4>${title}</h4><p class="story-meta">${desc}</p></div>${list.map(render).join('')}</div>` : '';
    host.innerHTML = `<section class="hub-panel"><div class="relation-window-bar"><h4>全局事件关系（跨事件自动关联）</h4><label>关系时间窗口 <select id="rel-window"><option value="24h" ${(r.window || globalWindow) === '24h' ? 'selected' : ''}>近24小时</option><option value="72h" ${(r.window || globalWindow) === '72h' ? 'selected' : ''}>近3天</option><option value="7d" ${(r.window || globalWindow) === '7d' ? 'selected' : ''}>近7天</option><option value="30d" ${(r.window || globalWindow) === '30d' ? 'selected' : ''}>近30天</option><option value="all" ${(r.window || globalWindow) === 'all' ? 'selected' : ''}>全部时间</option></select></label></div><p class="story-meta">${esc(r.note || '')} 当前窗口：${esc(r.windowLabel || '近24小时')}；共扫描 ${r.totalEvents} 个活跃事件，发现 ${groups.length} 组共享关系。不同关系类型使用不同阅读方式：趋势看时间线，对比看并排差异，话题关联看聚类。</p>${groups.length ? section('趋势 · 按时间串联', '多个事件按时间先后组成一条变化脉络，适合写成趋势/进展类内容。', trends, trendCard) + section('对比 / 关联 · 并排对照', '相关事件并排看差异，不按时间排序；适合写对比、取舍或关联分析。', comparisons, comparisonCard) + section('话题关联 · 按话题聚类', '按共享话题聚合的事件群，不按时间排序；适合做话题合集、专题或综合选题。', topics, topicCard) : '<p class="story-meta">当前时间窗口内事件还不足以形成共享主体/话题关系；可放长时间窗口或查看下方当前批次研判关系。</p>'}</section>`;
  };
  const loadGlobalRelations = async () => {
    if (globalRelations) { renderGlobalRelations(); return; }
    renderGlobalRelations();
    try { globalRelations = await api('event-relations/global?limit=160&window=' + encodeURIComponent(globalWindow)); renderGlobalRelations(); } catch (error) { const host = root.querySelector('#hc-global-relations'); if (host) host.innerHTML = `<p class="story-meta">全局关系加载失败：${esc(error.message)}</p>`; }
  };
  const applyTab = () => {
    root.querySelectorAll('[data-hc-panel]').forEach((panel) => { panel.hidden = panel.dataset.hcPanel !== tab; });
    root.querySelectorAll('[data-hc-tab]').forEach((button) => { const active = button.dataset.hcTab === tab; button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active)); });
    const advanced = document.getElementById('hotspot-advanced');
    if (advanced) {
      advanced.style.display = tab === 'relations' ? '' : 'none';
      advanced.classList.toggle('relations-mode', tab === 'relations');
      if (tab === 'relations') {
        advanced.open = true;
        if (!advanced.querySelector('.hc-relations-note')) { const note = document.createElement('p'); note.className = 'story-meta hc-relations-note'; note.textContent = '关系图与研判关系基于当前批次（可在顶部切换批次）的研判产物；讨论关系来自当前批次 event-relations 产物。'; advanced.insertBefore(note, advanced.firstChild); }
      }
    }
    if (tab === 'relations') { void loadGlobalRelations(); }
    if (tab === 'research') { const host = root.querySelector('#hc-research'); if (host && !host.dataset.loaded) { host.dataset.loaded = '1'; void mountResearchCenter(host); } }
  };
  const renderList = () => {
    const more = nextCursor ? `<button type="button" data-op-more="${esc(nextCursor)}">加载更多（当前 ${items.length} / 共 ${data?.filteredTotal ?? data?.total ?? items.length} 条）</button>` : '';
    const card = (item) => {
      const b = item.brief || {};
      const sources = (b.sources || []).slice(0, 2);
      const suitable = (item.forms || []).filter((form) => form.suitable).sort((a, b) => Number(b.fit || 0) - Number(a.fit || 0));
      const topForm = suitable[0];
      const facts = item.facts || {};
      const verified = Array.isArray(b.verifiedFacts) ? b.verifiedFacts.length : 0;
      const factLine = facts.claims ? `事实 ${facts.claims} 条（多来源核实 ${verified}，待核验 ${facts.unverified || 0}${facts.disputes ? `，争议 ${facts.disputes}` : ''}）` : '暂无可核验的结构化事实';
      const researchLine = item.researchStatus?.state === 'researched' ? '已有有效研究报告' : item.researchStatus?.state === 'stale' ? '研究报告需复核' : '尚未深研';
      return `<article class="tracked-event-row event-card${item.eventId === selectedId ? ' active' : ''}">
        <div class="event-card-top"><span class="event-rank">#${item.rank}</span><span class="event-time">最近进展 ${esc(fmtShort(item.effectiveAt))}</span>${item.followed ? '<span class="event-badge">已关注</span>' : ''}${item.works ? '<span class="event-badge">有创作记录</span>' : ''}<span class="event-badge">${esc(researchLine)}</span></div>
        <button type="button" class="event-title-button" data-op-open="${esc(item.eventId)}"><strong>${esc(item.title)}</strong></button>
        ${(() => { const what = b.what || b.headline || item.title; const whenLabel = b.when ? (Number.isFinite(Date.parse(b.when)) ? fmtShort(b.when) : b.when) : (b.timeWindow || '时间未明确'); const whereLabel = b.where || '范围未明确'; const whyLabel = b.why || b.summary || '暂无编辑判断'; const howLabel = b.how || '来源报道未提供摘要，可打开详情查看原始证据'; return `<div class="event-5w-grid"><div><b>Who · 谁</b><span>${esc(b.who || '未明确')}</span></div><div><b>When · 何时</b><span>${esc(whenLabel)}</span></div><div><b>Where · 何地/范围</b><span>${esc(whereLabel)}</span></div></div><div class="event-w-row"><b>What · 发生了什么</b><p>${esc(what)}</p></div><div class="event-w-row why"><b>Why · 为什么值得看</b><p>${esc(whyLabel)}</p></div><div class="event-w-row how"><b>How · 如何发生 / 最新进展</b><p>${esc(howLabel)}</p></div>`; })()}
        <div class="event-entity-line">${b.action ? `<span><b>动作</b>${esc(b.action)}</span>` : ''}${b.object ? `<span><b>对象</b>${esc(b.object)}</span>` : ''}${b.reader ? `<span><b>影响读者</b>${esc(b.reader)}</span>` : ''}</div>
        ${sources.length ? `<div class="event-source-line"><span>来源</span>${sources.map((source) => `<span class="event-source-chip">${esc(source.sourceName || '来源')}${source.publishedAt ? ` · ${esc(fmtShort(source.publishedAt))}` : ''}</span>`).join('')}</div>` : ''}
        <div class="event-judgement-line"><span>${esc(factLine)}</span><span>独立出处 ${item.independentSources} · 证据 ${item.evidenceCount} · 已有作品 ${item.works}</span></div>
        ${topForm ? `<p class="event-suggestion">建议：${esc(topForm.label)}（适合度 ${esc(topForm.fit)}）${topForm.gaps?.length ? ` · 待补：${esc(topForm.gaps[0])}` : ` · ${esc(topForm.nextStep || '可直接开始创作')}`}</p>` : '<p class="event-suggestion">暂无明确适合的创作形式；可先打开详情查看证据与时间线。</p>'}
        <div class="opportunity-list-actions"><button type="button" data-op-open="${esc(item.eventId)}">查看机会与时间线</button><button type="button" class="primary-button" data-op-quick-short="${esc(item.eventId)}" data-title="${esc(item.title)}" data-fact-rev="${esc(item.factRev ?? '')}" data-channel="toutiao_micro">快速短帖</button><button type="button" data-op-create-work="article" data-event="${esc(item.eventId)}" data-title="${esc(item.title)}">写文章</button><button type="button" data-op-create-work="social_cards" data-event="${esc(item.eventId)}" data-title="${esc(item.title)}">做图文</button></div>
      </article>`;
    };
    const emptyMessage = board === 'followed' ? '还没有关注的事件。打开任意事件详情，点击“关注此事件”，就会出现在“关注中”。' : '该榜单或筛选下暂无匹配事件；可切换“全部事件”、放长时间窗口或清空筛选。';
    el('#op-list').innerHTML = (items.length ? items.map(card).join('') : `<p class="story-meta">${emptyMessage}</p>`) + `<div class="opportunity-more">${more}<small>快照 ${esc(asOf)} · 规则 ${esc(data?.ruleVersion || '')}${data?.persistenceWarning ? ' · ' + esc(data.persistenceWarning) : ''}</small></div>`;
    if (data?.persistenceWarning) toast(data.persistenceWarning, 'error');
  };
  const loadBoard = async ({ reset = true } = {}) => {
    if (reset) { items = []; nextCursor = null; }
    const params = new URLSearchParams({ board: board === 'followed' ? 'all' : board, limit: '20' });
    if (asOf) params.set('asOf', asOf);
    if (!reset && nextCursor) params.set('cursor', nextCursor);
    if (query) params.set('q', query);
    if (format) params.set('format', format);
    params.set('window', timeWindow);
    if (board === 'followed') params.set('followed', '1');
    const result = await api('opportunities?' + params);
  if (reset) { items = result.items || []; if (!asOf) asOf = result.asOf; } else items = items.concat(result.items || []);
  data = result; nextCursor = result.nextCursor || null; const windowLabel = el('#op-window-label'); if (windowLabel) windowLabel.textContent = result.windowLabel || ''; renderList();
  };
  const timelineHtml = () => {
    const nodes = timeline?.items || [];
    if (!nodes.length) return '<p class="story-meta">暂无独立时间线节点；可参考事件卡事实与原始证据。</p>';
    return `<ol class="opportunity-timeline">${nodes.map((node) => `<li><b>${esc(node.occurredAt || node.observedAt || '')}</b> ${esc(node.text || node.kind)} <small>${node.isBackfill ? ' · 补录' : ''}${node.kind ? ` · ${esc(node.kind)}` : ''}${node.evidenceIds?.length ? ` · 证据 ${node.evidenceIds.length}` : ''}</small></li>`).join('')}</ol>`;
  };
  const renderDetail = () => {
    if (!detail) { el('#op-detail').innerHTML = '<p class="story-meta">选择一项机会查看评分依据、适用形式与可直接执行的创作动作。</p>'; return; }
    const detailWorks = Array.isArray(detail.works) ? detail.works : [];
    const m = detail.metrics || {}, missing = detail.missing || {}, reasons = detail.reasons || {};
    const metricCells = Object.entries({ N: '新鲜度', H: '热度', V: '增速', D: '信息增量', A: '账号匹配', I: '读者影响', E: '证据充分度', U: '未覆盖程度', M: '视觉素材' }).map(([key, label]) => `<div class="opportunity-metric"><b>${missing[key] || !Number.isFinite(m[key]) ? '未知' : m[key]}</b><small>${label} ${key}${missing[key] ? ' · ' + esc(missing[key]) : ''}</small></div>`).join('');
    const previewNote = pendingResearch ? `<div class="tracked-note"><b>人工深研预览</b><br>${esc(pendingResearch.preview.reasonCode || 'READY')} · ${esc(pendingResearch.preview.reason || '')}<br>
      <small>证据 ${pendingResearch.preview.evidenceIds.length} 条 · 预计调用 ${pendingResearch.preview.estimate?.callsMin}–${pendingResearch.preview.estimate?.callsMax} 次，Token ${pendingResearch.preview.estimate?.tokensMin}–${pendingResearch.preview.estimate?.tokensMax}，费用未知</small><br>
      <button type="button" data-op-confirm-research>确认创建研究任务</button> <button type="button" data-op-cancel-research>取消</button>${pendingResearch.taskResult ? `<p>任务 ${esc(pendingResearch.taskResult.taskId || pendingResearch.taskResult.reportId || '')} · 状态 ${esc(pendingResearch.taskResult.status || '')}${pendingResearch.taskResult.reused ? ' · 已复用' : ''}</p>` : ''}</div>` : '';
    const formHtml = (detail.forms || []).map((form) => `<div class="opportunity-form"><b>${esc(form.label)}</b> <small>适合度 ${form.fit ?? '未知'} · ${form.suitable ? '当前建议' : '暂不建议'}</small><br><small>理由：${esc((form.reasons || []).join('；'))}</small><br><small>缺口：${esc((form.gaps || []).join('；') || '暂无明显缺口')} · 下一步：${esc(form.nextStep || '')}</small>${form.outline ? `<div class="opportunity-outline">${esc(form.outline)} <button type="button" data-op-copy="${esc(form.outline)}">复制提纲</button></div>` : ''}<div class="opportunity-form-actions">${form.format === 'short_post' ? `<button type="button" data-op-quick-short="${esc(detail.eventId)}" data-title="${esc(detail.title)}" data-fact-rev="${esc(detail.factRev ?? '')}" data-channel="toutiao_micro">用事件创建微头条草稿</button>` : form.format === 'article' ? `<button type="button" class="primary-button" data-op-create-work="article" data-event="${esc(detail.eventId)}" data-title="${esc(detail.title)}">用事件写文章</button>` : `<button type="button" class="primary-button" data-op-create-work="social_cards" data-event="${esc(detail.eventId)}" data-title="${esc(detail.title)}">用事件做图文</button>`}</div></div>`).join('');
    el('#op-detail').innerHTML = `<header class="tracked-detail-head"><div><span class="kicker">${esc(detail.eventId)} · eventRev ${detail.eventRev} · factRev ${detail.factRev}</span><h3>${esc(detail.title)}</h3><div class="opportunity-quick-actions"><label>快速短帖渠道 <select id="op-short-channel"><option value="toutiao_micro">微头条</option><option value="weibo">微博</option><option value="x">X</option></select></label><button type="button" class="primary-button" data-op-quick-short="${esc(detail.eventId)}" data-title="${esc(detail.title)}" data-fact-rev="${esc(detail.factRev ?? '')}">从事件创建短帖草稿</button><button type="button" data-op-follow="${esc(detail.eventId)}" data-followed="${detail.followed ? '1' : '0'}">${detail.followed ? '取消关注' : '关注此事件'}</button><button type="button" data-hc-tab="relations">查看关系与研判</button><button type="button" data-hc-go="daily">加入多事件聚合</button><button type="button" data-hc-go="editorial">综合选题（批次研判）</button><button type="button" data-op-create-work="article" data-event="${esc(detail.eventId)}" data-title="${esc(detail.title)}">写文章</button><button type="button" data-op-create-work="social_cards" data-event="${esc(detail.eventId)}" data-title="${esc(detail.title)}">做图文</button></div></div>
        <div class="tracked-event-actions"><button type="button" data-op-feedback="selected" data-event="${esc(detail.eventId)}">选用素材</button><button type="button" data-op-feedback="saved_for_later" data-event="${esc(detail.eventId)}">暂缓</button><button type="button" data-op-feedback="ignored" data-event="${esc(detail.eventId)}">忽略</button></div></header>
      ${previewNote}
      <section><h4>事件时间线</h4>${timelineHtml()}</section>
      <section><h4>评分依据（已知项加权，缺失项不参与）</h4><div class="opportunity-metrics">${metricCells}</div><ul class="tracked-claims">${Object.entries(reasons).map(([key, text]) => `<li><b>${key}</b> <small>${esc(text)}</small></li>`).join('')}</ul></section>
      <section><h4>创作形式建议</h4>${formHtml}</section>
      <section><h4>可指定深研的问题</h4><p class="story-meta"><label>研究方式 <select id="op-research-mode"><option value="quick">快速分析（只用已有冻结证据）</option><option value="deep">深度研究（尝试联网补充原始出处与反方观点）</option></select></label></p>${(detail.questions || []).map((question) => `<p class="opportunity-question">${esc(question.question)} <button type="button" data-op-research="${esc(detail.eventId)}" data-question="${esc(question.question)}">预览人工深研</button><br><small>${esc(question.reason || '')}</small></p>`).join('')}<p class="story-meta">${esc(detail.researchStatus?.reason || '')}${detail.reports?.length ? ` · 已有报告 ${detail.reports.length} 份` : ''}</p></section>
      <section><h4>研究状态与预算</h4><p class="story-meta">自动研究：${detail.researchBudget?.auto?.enabled ? '已启用' : '关闭'}；人工研究：${detail.researchBudget?.manual?.dailyCalls ? '已配置额度' : '未配置额度'}。${esc(detail.researchBudget?.note || '')}</p></section>
      <section><h4>已有报告</h4>${(detail.reports || []).length ? detail.reports.map((report) => `<p class="opportunity-question"><b>v${report.version}</b> ${esc(report.question || '')} <small>${esc(report.status || '')}${report.valid ? '' : ' · 已失效/被替代'} · factRev ${report.fact_rev}</small>${report.valid ? ` <button type="button" data-op-import-report="${esc(report.id)}">用报告写文章</button>` : ''}</p>`).join('') : '<p class="story-meta">尚无研究报告。</p>'}</section>
      <section><h4>已有创作记录（事件草稿/作品）</h4>${(workspaces.length || detailWorks.length) ? `<ul class="hub-list">${workspaces.map((workspace) => `<li><b>${esc(workspace.kindLabel)}</b> · ${esc(workspace.title)} <small>· ${esc(workspace.status)} · ${esc(String(workspace.createdAt).slice(0, 16).replace('T', ' '))}</small> <button type="button" data-op-open-workspace="${esc(workspace.id)}">打开${esc(workspace.kindLabel)}</button></li>`).join('')}${detailWorks.map((work) => `<li>${work.kindLabel ? `<b>${esc(work.kindLabel)}</b> · ` : ''}${esc(work.title || work.thesis || work.candidate_id || work.id || work)} <small>${esc(work.status || '')}${work.channels?.length ? ` · ${esc(work.channels.join('/'))}` : ''}${work.created_at ? ` · ${esc(String(work.created_at).slice(0, 10))}` : ''}</small>${work.kind === 'short_post' ? ` <button type="button" data-op-open-short="${esc(work.projectId)}">打开短帖创作</button>` : ''}</li>`).join('')}</ul>` : '<p class="story-meta">暂无关联作品；写文章、做图文或创建短帖后，会在这里沉淀为创作记录。</p>'}</section>
      ${(detail.topics || []).length ? `<section><h4>所属话题</h4><p>${detail.topics.map((topic) => `<span class="pill">${esc(topic.name)}</span>`).join(' ')}</p></section>` : ''}
      <section><h4>原始证据</h4><p class="story-meta">${(detail.evidence || []).map((item) => item.url ? `<a href="${esc(item.url)}" target="_blank" rel="noopener">${esc(item.title)}</a>（${esc(item.sourceName || '')}）` : esc(item.title)).join(' · ') || '暂无有效证据'}</p></section>`;
  };
  const closeDrawer = () => { const drawer = el('#op-drawer'); if (drawer) drawer.hidden = true; selectedId = ''; detail = null; timeline = null; workspaces = []; pendingResearch = null; const detailEl = el('#op-detail'); if (detailEl) detailEl.innerHTML = ''; renderList(); };
  const open = async (eventId) => {
    selectedId = eventId; pendingResearch = null;
    const drawer = el('#op-drawer'); const detailEl = el('#op-detail');
    if (detailEl) detailEl.innerHTML = '<p class="story-meta">正在加载事件详情…</p>';
    if (drawer) { drawer.hidden = false; const panel = drawer.querySelector('.event-drawer-panel'); if (panel) panel.scrollTop = 0; requestAnimationFrame(() => drawer.querySelector('.event-drawer-toolbar button')?.focus()); }
    const timelinePromise = api(`tracked-events/${encodeURIComponent(eventId)}/timeline`).catch(() => ({ items: [] }));
    const workspacesPromise = api('event-workspaces?eventId=' + encodeURIComponent(eventId)).catch(() => ({ items: [] }));
    detail = await api('opportunities/' + encodeURIComponent(eventId) + (asOf ? '?asOf=' + encodeURIComponent(asOf) : ''));
    timeline = await timelinePromise; workspaces = (await workspacesPromise).items || [];
    renderDetail(); renderList();
  };
  const reloadFromStart = async () => { asOf = ''; closeDrawer(); await loadBoard({ reset: true }); };
  const quickShort = async ({ eventId, title, factRev, channel }) => {
    closeDrawer();
    const selectedChannel = channel || el('#op-short-channel')?.value || 'toutiao_micro';
    if (!eventId) return;
    const created = await post('short-posts/projects', { channel: selectedChannel, label: String(title || '事件短帖').slice(0, 100), body: '', sources: [{ originKind: 'event', originId: eventId, ...(factRev !== undefined && factRev !== '' ? { originRev: String(factRev) } : {}) }], requestId: crypto.randomUUID() });
    toast('已从事件创建短帖草稿（已带入事件来源，可手写或按需 AI 改写）');
    await window.go?.('short-posts');
    await window.openShortPostVariant?.(created.variant.id);
  };
  const openWorkspace = async (workspace) => {
    if (!workspace) return;
    closeDrawer();
    if (workspace.kind === 'article') {
      const { state } = await import('../core/state.js');
      const { default: loadOverview } = await import('./dashboard.js');
      await loadOverview();
      state.activeBatchId = workspace.batchId;
      const selector = document.getElementById('batch-switcher'); if (selector) selector.value = workspace.batchId;
      await window.go?.('editorial');
      window.loadEditorialRoom?.(workspace.candidateRowId);
    } else {
      await window.go?.('social-editor');
      window.openSocialEditor?.(workspace.candidateRowId);
    }
  };
  const createWork = async ({ eventId, kind, title }) => {
    if (!eventId || !kind) return;
    const workspace = await post('event-workspaces', { eventId, kind, requestId: crypto.randomUUID() });
    toast(kind === 'article' ? '已创建单篇文章草稿（不是旧批次，可在文章编辑室继续）' : '已创建单份图文草稿（不是旧批次，可在图文编辑器继续）');
    await openWorkspace(workspace);
  };
  root.onclick = async (event) => {
    const target = event.target.closest('button'); if (!target || target.disabled) return;
    const dataset = target.dataset;
    try {
      if (Object.hasOwn(dataset, 'opCloseDrawer')) { closeDrawer(); return; }
      if (dataset.hcGo) { await window.go?.(dataset.hcGo); return; }
      if (dataset.hcTab) { tab = dataset.hcTab; try { sessionStorage.setItem('hotspot-center-tab', tab); } catch {} applyTab(); return; }
      if (dataset.opBoard) { board = dataset.opBoard; root.querySelectorAll('[data-op-board]').forEach((button) => button.classList.toggle('active', button.dataset.opBoard === board)); await reloadFromStart(); return; }
      if (Object.hasOwn(dataset, 'opSearch')) { query = el('#op-query').value.trim(); format = el('#op-format')?.value || ''; await reloadFromStart(); return; }
      if (Object.hasOwn(dataset, 'opClear')) { query = ''; format = ''; el('#op-query').value = ''; if (el('#op-format')) el('#op-format').value = ''; await reloadFromStart(); return; }
      if (dataset.opMore) { if (loadingMore) return; loadingMore = true; target.disabled = true; await loadBoard({ reset: false }); loadingMore = false; return; }
      if (dataset.opOpen) { if (tab !== 'events') { tab = 'events'; applyTab(); } await open(dataset.opOpen); return; }
      if (dataset.relComposite) { const eventIds = String(dataset.eventIds || '').split(',').filter(Boolean); if (eventIds.length < 2) { toast('至少选择 2 个相关事件', 'error'); return; } const workspace = await post('event-workspaces/composite', { eventIds, kind: dataset.relComposite, title: dataset.relTitle || '综合选题', requestId: crypto.randomUUID() }); toast(dataset.relComposite === 'article' ? '已创建多事件聚合文章草稿，正在进入文章编辑室' : '已创建多事件聚合图文草稿，正在进入图文编辑器'); await openWorkspace(workspace); return; }
      if (dataset.opOpenShort) { await window.go?.('short-posts'); return; }
      if (dataset.opQuickShort) { await quickShort({ eventId: dataset.opQuickShort, title: dataset.title || detail?.title, factRev: dataset.factRev ?? detail?.factRev, channel: dataset.channel }); return; }
      if (dataset.opCreateWork) { const eventId = dataset.event || selectedId; const title = dataset.title || detail?.title || ''; await createWork({ eventId, kind: dataset.opCreateWork, title }); return; }
      if (dataset.opOpenWorkspace) { const workspace = workspaces.find((item) => item.id === dataset.opOpenWorkspace); if (workspace) await openWorkspace(workspace); return; }
      if (dataset.opFollow) {
        const wasFollowed = dataset.followed === '1';
        if (wasFollowed) await api(`event-follows/event/${encodeURIComponent(dataset.opFollow)}`, { method: 'DELETE' });
        else await api(`event-follows/event/${encodeURIComponent(dataset.opFollow)}`, { method: 'PUT', body: JSON.stringify({}) });
        if (detail && detail.eventId === dataset.opFollow) detail.followed = !wasFollowed;
        items = items.map((item) => item.eventId === dataset.opFollow ? { ...item, followed: !wasFollowed } : item);
        toast(wasFollowed ? '已取消关注' : '已关注此事件，可在“关注中”查看'); renderDetail(); if (board === 'followed') { await reloadFromStart(); } else renderList(); return;
      }
      if (dataset.opCopy) { await navigator.clipboard?.writeText(dataset.opCopy); toast('事实提纲已复制'); return; }
      if (dataset.opResearch) {
        const researchMode = el('#op-research-mode')?.value === 'deep' ? 'deep' : 'quick';
        const preview = await post('event-research/preview', { eventId: dataset.opResearch, question: dataset.opQuestion || dataset.question, factRev: detail.factRev, mode: researchMode });
        pendingResearch = { preview, eventId: dataset.opResearch, question: dataset.opQuestion || dataset.question, factRev: detail.factRev, mode: researchMode }; renderDetail(); return;
      }
      if (Object.hasOwn(dataset, 'opCancelResearch')) { pendingResearch = null; renderDetail(); return; }
      if (Object.hasOwn(dataset, 'opConfirmResearch')) {
        const pending = pendingResearch; if (!pending) return;
        const task = await post('event-research/tasks', { requestId: crypto.randomUUID(), eventId: pending.eventId, question: pending.question, factRev: pending.factRev, mode: pending.mode || 'quick', evidenceIds: pending.preview.evidenceIds, previewHash: pending.preview.previewHash });
        pendingResearch = { ...pending, taskResult: task }; toast(`研究任务：${task.taskId || task.reportId || ''} · ${task.status || ''}${task.reused ? '（复用）' : ''}`); renderDetail(); return;
      }
      if (dataset.opFeedback) { await post('opportunity-feedback', { eventId: dataset.event, board, snapshot: data?.boardVersion || '', action: dataset.opFeedback }); toast('已记录'); return; }
      if (dataset.opImport) {
        const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
        const result = await post(`tracked-events/${encodeURIComponent(dataset.opImport)}/import`, { requestId: crypto.randomUUID(), cardRev: Number(dataset.cardRev), date, maxAgeHours: 168 });
        toast('已从事件创建文章工作草稿，共 ' + result.count + ' 条证据'); return;
      }
      if (dataset.opImportReport) {
        const reportId = encodeURIComponent(dataset.opImportReport);
        const preview = await post(`event-research/reports/${reportId}/import-preview`, {});
        if (!preview.canImport) { toast(preview.recommendation || '报告证据已失效，请重新研究', 'error'); return; }
        if (preview.requiresConfirmation) {
          const changes = (preview.diff?.changed || []).map((item) => `${item.key}：${item.before?.value ?? '?'}${item.before?.unit || ''} → ${item.after?.value ?? '?'}${item.after?.unit || ''}`);
          const message = `事实版本已更新（报告 factRev ${preview.reportFactRev}，当前 factRev ${preview.currentFactRev}）。\n${changes.join('\n') || '事实内容存在差异'}\n\n确认仍使用历史版本报告创作单篇草稿？取消后请重新研究当前版本。`;
          if (!globalThis.confirm(message)) return;
        }
        const workspace = await post('event-workspaces/from-report', { reportId: dataset.opImportReport, kind: 'article', requestId: crypto.randomUUID(), ...(preview.requiresConfirmation ? { confirmStale: true, previewHash: preview.previewHash } : {}) });
        toast('已用研究报告创建单篇文章草稿' + (workspace.stale ? '（使用历史版本，请复核）' : '') + '，正在进入文章编辑室');
        await openWorkspace(workspace); return;
      }
    } catch (error) { toast(error.message, 'error'); }
  };
  const onRootChange = async (event) => { try { if (event.target?.id === 'op-window') { timeWindow = event.target.value; await reloadFromStart(); } else if (event.target?.id === 'rel-window') { globalWindow = event.target.value; globalRelations = null; await loadGlobalRelations(); } } catch (error) { toast(error.message, 'error'); } };
  root.onchange = onRootChange;
  root.onkeydown = (event) => { if (event.key === 'Escape' && !el('#op-drawer')?.hidden) { event.preventDefault(); closeDrawer(); return; } if (event.key === 'Enter' && event.target?.id === 'op-query') { event.preventDefault(); query = event.target.value.trim(); reloadFromStart().catch((error) => toast(error.message, 'error')); } };
  applyTab();
  await loadBoard({ reset: true });
}
