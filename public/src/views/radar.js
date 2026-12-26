import {radarEvents} from "../core/radar-events.js";
import {radarEventSources,radarSourceMark} from "../core/radar-source-badges.js";
import {request} from "../core/http.js";
import {escapeHtml as esc,toast} from "../core/ui.js";
import {state} from "../core/state.js";
import {openBreakingBatch,openBatch,openCuratedBatch,syncBreakingDirections} from "./batch-drawer.js";

const root=document.querySelector("#view-radar");
const eventDrawer=document.querySelector("#radar-event-drawer");
const tabs={recommend:"为我推荐",hot:"热榜",events:"事件全景",latest:"最新动态",all:"全部素材",following:"我的关注",basket:"选题篮"};
const routeModes=new Set([...Object.keys(tabs),"rising"]);
const roles={fact:"事实",heat:"热度",opinion:"观点",mixed:"混合"};
const roleClasses={fact:"radar-role-fact",heat:"radar-role-heat",opinion:"radar-role-opinion",mixed:"radar-role-mixed"};
const dimensions={audienceFit:"账号受众",usefulness:"实用价值",informationGain:"新信息",differentiation:"差异化",evidenceAccess:"一手证据",historyNovelty:"历史新颖",formatFit:"形式适配"};
const time=t=>t?new Date(t).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}):"尚未采集";
const post=(action,data={})=>request("/api/radar/"+action,{method:"POST",body:JSON.stringify(data)});
let mode="recommend",page=0,category="",version=0,timer,legacy=false,appliedHash=null;
let dimensionTab="who",dimensionFilter={dimension:"",value:""};
let eventView="grouped";
let visible=[];
let drawerEventId="";
const activities=new Map();
const queueKinds={analyze:"语义归组与近期事件标签",evaluate:"创作价值评估"};
let queueNotice="";
let queueFailedKind="";
let contextOpen=false;
let currentData=null;
const dimensionDefs={who:{label:"主体",tagKey:"subjects"},what:{label:"动作",tagKey:"actions"},where:{label:"场合",tagKey:"occasions"}};

function queueMessage(queue){
  queueFailedKind="";
  if(!queue)return "";
  const messages=[];
  if(queue.running){
    const job=queue.running;
    messages.push(`AI 分析队列正在执行${queueKinds[job.kind]||job.kind}${job.attempts>1?`（第 ${job.attempts} 次尝试）`:""}…完成后会自动刷新。`);
  }
  if(queue.queued?.length){
    messages.push(`等待处理 ${queue.queued.length} 项：${queue.queued.map(job=>queueKinds[job.kind]||job.kind).join("、")}。`);
  }
  if(!queue.active&&queue.last?.status==="failed"){
    queueFailedKind=queue.last.kind;
    messages.push(`上次自动分析失败：${queue.last.error||"未知错误"}。可点击右侧按钮重新入队。`);
  }
  if(!queue.active&&queue.last?.result?.skipped===true){
    messages.push(`上次自动分析已跳过：${queue.last.result?.message||queue.last.error||"模型服务内容审核未通过"}。无需重试。`);
  }
  return messages.join(" ");
}

function activityMessages(){
  return [...(queueNotice?[queueNotice]:[]),...activities.values()];
}

function activityNotice(){
  const messages=activityMessages();
  const retry=queueFailedKind?`<button class="ghost-button" data-queue-retry="${esc(queueFailedKind)}">重新入队${esc(queueKinds[queueFailedKind]||queueFailedKind)}</button>`:"";
  return `<div class="radar-activity" data-radar-activity role="status" aria-live="polite" ${messages.length?"":"hidden"}><span class="radar-activity-dot" aria-hidden="true"></span><span data-activity-copy>${messages.map(esc).join("<br>")}</span>${retry}</div>`;
}

function setActivity(token,message){
  if(token){
    if(message)activities.set(token,message);
    else activities.delete(token);
  }
  const messages=activityMessages();
  for(const node of root.querySelectorAll("[data-radar-activity]")){
    node.hidden=!messages.length;
    const copy=node.querySelector("[data-activity-copy]");
    if(copy)copy.innerHTML=messages.map(esc).join("<br>");
  }
}

function hashMode(force=false){
  // 分类、分页、维度等内部筛选不会改 hash；只能在路由 hash 真正变化时同步状态，
  // 否则首次进入 #radar 时点击分类会被下一次渲染重置回全部分类。
  if(!force&&location.hash===appliedHash)return;
  appliedHash=location.hash;
  if(!location.hash.startsWith("#radar/review/")){
    const requested=location.hash.match(/^#radar\/([a-z-]+)$/)?.[1];
    if(requested&&routeModes.has(requested)){mode=requested;page=0;return;}
    if(location.hash==="#radar"){mode="recommend";page=0;category="";}
  }
}
function currentTab(){return mode==="rising"?"hot":mode;}
function roleBadges(i){
  const origins=i.origins?.length?i.origins:[];return origins.map(origin=>`<span class="radar-role ${roleClasses[origin.role]||roleClasses.mixed}" title="${esc(origin.label||origin.source)}">${roles[origin.role]||"混合"}</span>`).join("");
}

function itemRow(i,compact=false){
  const sources=(i.origins||[]).map(origin=>origin.label).filter(Boolean).join(" · ")||i.sources||"未知来源";
  return `<article class="radar-material${compact?" radar-material-compact":""}" data-material="${i.id}">
    <div class="radar-material-copy">
      <div class="radar-material-meta"><span>${esc(sources)} · ${time(i.published||i.first_seen)}${i.published?" 发布":" 发现"}</span>${roleBadges(i)}</div>
      <a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.title)} ↗</a>
      ${i.detail?`<small>${i.detail.chars?`${i.detail.method==="material"?"复用长摘要":"已抓正文"} · ${i.detail.chars} 字符`:`未补到正文 · ${esc(i.detail.error)}`}</small>`:""}
      ${i.summary?`<p>${esc(i.summary.slice(0,220))}</p>`:""}
    </div>
    <div class="radar-material-actions">
      <label class="radar-item-role">素材角色
        <select data-item-role="${i.id}" aria-label="设置素材 ${i.id} 的来源角色">
          <option value="" ${i.role_override?"":"selected"}>跟随来源</option>
          ${Object.entries(roles).map(([value,label])=>`<option value="${value}" ${i.role_override===value?"selected":""}>${label}</option>`).join("")}
        </select>
      </label>
      <button class="ghost-button" data-pick="${i.id}" aria-pressed="${!!i.picked}">${i.picked?"移出选题篮":"加入选题篮"}</button>
    </div>
  </article>`;
}

function trendState(event){
  const previous=event.previousScore!==null&&event.previousScore!==undefined&&Number.isFinite(Number(event.previousScore))?Number(event.previousScore):null;
  const score=Number(event.score)||0;
  const delta=Number.isFinite(Number(event.scoreDelta))?Number(event.scoreDelta):(previous==null?0:score-previous);
  const kind=previous==null?"new":["rising","cooling","steady"].includes(event.trend)?event.trend:(delta>=5?"rising":delta<=-5?"cooling":"steady");
  const signed=delta>0?`+${delta}`:delta<0?`−${Math.abs(delta)}`:"0";
  if(kind==="new")return {kind,short:"首次",badge:"首次记录",headline:"首次记录热度",delta:0,previous:null,score,description:"还没有上一次热度快照；下一次采集分析后开始显示涨跌趋势。",title:`首次记录热度 ${score}`};
  if(kind==="rising")return {kind,short:signed,badge:signed,headline:"热度上升",delta,previous,score,description:`较上次 ${previous} 分上升 ${delta} 分，已超过升温提示阈值（+5）。热度由互动信号、来源角色与报道扩散共同计算，每 24 小时衰减。`,title:`热度上升：上次 ${previous} → 当前 ${score}（+${delta}）`};
  if(kind==="cooling")return {kind,short:signed,badge:signed,headline:"热度回落",delta,previous,score,description:`较上次 ${previous} 分回落 ${Math.abs(delta)} 分，已触及降温提示阈值（−5）。热度按 24 小时半衰期自然衰减，也可能来自互动或报道减少。`,title:`热度回落：上次 ${previous} → 当前 ${score}（−${Math.abs(delta)}）`};
  return {kind:"steady",short:"持平",badge:delta===0?"持平":signed,headline:"热度基本持平",delta,previous,score,description:delta===0?`与上次快照持平（${score} 分）；当前未触发升温或回落提示。`:`较上次 ${previous} 分变为 ${score} 分（${signed}），仍处于持平区间（±4 分内）；未触发升温或回落提示。`,title:`热度基本持平：上次 ${previous} → 当前 ${score}（${delta===0?"0":signed}）`};
}

function trendArrow(kind,size=12){
  const paths={
    rising:'<path d="M6 10V2M2.5 5.5 6 2l3.5 3.5"/>',
    cooling:'<path d="M6 2v8M2.5 6.5 6 10l3.5-3.5"/>',
    steady:'<path d="M2 6h8"/><circle cx="6" cy="6" r="1.5" fill="currentColor" stroke="none"/>',
    new:'<circle cx="6" cy="6" r="3.4"/><circle cx="6" cy="6" r="1.1" fill="currentColor" stroke="none"/>',
  };
  return `<svg class="radar-trend-icon" viewBox="0 0 12 12" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths[kind]||paths.steady}</svg>`;
}

function trendClass(kind){
  return kind==="rising"?"is-rising":kind==="cooling"?"is-cooling":kind==="new"?"is-new":"is-steady";
}

function heatSpark(event,{width=56,height=18}={}){
  const trend=trendState(event);
  const padX=4;
  if(trend.previous==null){
    const y=height/2;
    return `<svg class="radar-heat-spark is-new" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true"><line x1="${padX}" y1="${y}" x2="${width-padX-7}" y2="${y}" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2 3" opacity=".45"/><circle cx="${width-padX-3}" cy="${y}" r="2.4" fill="currentColor"/></svg>`;
  }
  const top=Math.max(3,Math.round(height*.16)),bottom=height-top;
  const lo=Math.min(trend.previous,trend.score),hi=Math.max(trend.previous,trend.score),range=hi-lo;
  const yOf=value=>range===0?(top+bottom)/2:bottom-((value-lo)/range)*(bottom-top);
  const x1=padX,x2=width-padX-3,y1=yOf(trend.previous),y2=yOf(trend.score);
  const area=`M${x1} ${height-1} L${x1} ${y1.toFixed(1)} L${x2} ${y2.toFixed(1)} L${x2} ${height-1} Z`;
  return `<svg class="radar-heat-spark ${trendClass(trend.kind)}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true"><path d="${area}" fill="currentColor" opacity=".09"/><path d="M${x1} ${y1.toFixed(1)} L${x2} ${y2.toFixed(1)}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${x2}" cy="${y2.toFixed(1)}" r="2.3" fill="currentColor"/></svg>`;
}

function trendMark(event){
  const trend=trendState(event);
  return `<small class="radar-trend ${trendClass(trend.kind)}" title="${esc(trend.title)}">${trendArrow(trend.kind,11)}<span>${esc(trend.badge)}</span></small>`;
}

function heatTrendPanel(event){
  const trend=trendState(event);
  return `<section class="radar-heat-panel ${trendClass(trend.kind)}" aria-label="热度变化趋势：${esc(trend.title)}">
    <div class="radar-heat-panel-copy">
      <div class="radar-heat-panel-heading"><strong>${esc(trend.headline)}</strong><span class="radar-heat-delta">${trendArrow(trend.kind,12)}${esc(trend.badge)}</span></div>
      <p>${esc(trend.description)}</p>
    </div>
    <div class="radar-heat-panel-visual" aria-hidden="true">
      ${heatSpark(event,{width:148,height:44})}
      <div class="radar-heat-panel-ends"><span>${trend.previous==null?"首次记录":`上次 ${trend.previous}`}</span><span>当前 ${trend.score}</span></div>
    </div>
  </section>`;
}

function valuePanel(event,{open=false}={}){
  const value=event.value;if(!value)return "";
  const category=event.tags?.category||value.category||"未分类";
  return `<details class="radar-value-detail" ${open?"open":""}>
    <summary><span>${event.valueStale?"旧评分":"创作价值"} ${value.score}${event.valueStale?" · 待重评":""}</span><small>${esc(category)} · ${esc(value.format||"文章或图文")}${event.feedbackAdjustment?` · 偏好校准 ${event.feedbackAdjustment>0?"+":""}${event.feedbackAdjustment}`:""}</small></summary>
    ${event.valueStale?'<p class="radar-value-stale">素材或来源角色已变化，这是上一次的评估；后台队列会按最新证据重评，完成后自动更新。</p>':""}
    <p class="radar-value-reason">${esc(value.reason)}</p>
    <dl class="radar-dimensions">${Object.entries(dimensions).map(([key,label])=>`<div><dt>${label}</dt><dd>${value.dimensions?.[key]??"—"}</dd></div>`).join("")}</dl>
    <small class="radar-value-foot">评分按账号定位生成，按固定权重合成；只是编辑判断，不替代事实核查。${value.evaluatedAt?`更新于 ${time(value.evaluatedAt)}。`:""}</small>
  </details>`;
}

function historyLine(event){
  if(!event.linkedBatches?.length)return "";
  const articles=event.linkedBatches.flatMap(batch=>batch.articles||[]).slice(0,3);
  return `<div class="radar-history"><b>已关联创作档案</b>${event.linkedBatches.slice(0,4).map(batch=>`<button class="text-button" data-open-batch="${esc(batch.id)}" title="${esc(batch.title)}">${esc(batch.title)} · ${esc(batch.stage||batch.status||"进行中")} ↗</button>`).join("")}${articles.length?`<span class="radar-history-articles">历史文章：${articles.map(article=>esc(article.title||"未命名终稿")).join("；")}</span>`:""}</div>`;
}

function topicsPanel(event){
  const topics=event.topics||[];
  if(!topics.length)return "";
  return `<section class="radar-topics" aria-label="事件衍生的创作选题">
    <header><span class="kicker">TOPIC ANGLES</span><strong>从一个事件拆出的创作选题</strong></header>
    ${topics.map(topic=>`<article class="radar-topic${topic.selected?" is-selected":""}">
      <div class="radar-topic-main"><span class="radar-topic-score">${topic.score}</span><div><h4>${esc(topic.title)}</h4>
        <p>${esc(topic.thesis||topic.angle||"等待补充命题")}</p>
        ${topic.readerBenefit?`<small>读者收益：${esc(topic.readerBenefit)}</small>`:""}
        ${topic.angle?`<details><summary>切入角度</summary><p>${esc(topic.angle)}</p></details>`:""}</div></div>
      <div class="radar-topic-actions">
        <button class="ghost-button" data-curated-topic="${topic.id}" data-curated-event="${esc(event.id)}">用此选题建创作记录</button>
        <button class="${topic.selected?"primary-button":"ghost-button"}" data-topic-select="${topic.id}" data-selected="${topic.selected?1:0}">${topic.selected?"已采用 · 移出":"采用这个选题"}</button>
      </div>
    </article>`).join("")}
  </section>`;
}

function boundaryPanel(card){
  const unverified=(card?.unverified||[]).map(item=>String(item||"").trim()).filter(Boolean).slice(0,6);
  const disagreements=(card?.disagreements||[]).map(item=>String(item||"").trim()).filter(Boolean).slice(0,4);
  if(!unverified.length&&!disagreements.length)return "";
  const icon=`<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6v5.4c0 4.4 3 8.1 7.5 9.6 4.5-1.5 7.5-5.2 7.5-9.6V6L12 3Z"/><path d="M9.8 9.3a2.3 2.3 0 1 1 3.6 1.9c-.9.5-1.4 1-1.4 2"/><circle cx="12" cy="16.2" r=".8" fill="currentColor" stroke="none"/></svg>`;
  const column=(kind,title,items)=>{const kindClass=kind==="unverified"?"is-unverified":"is-disagreement";return items.length?`<div class="radar-boundary-col ${kindClass}"><h6><span>${title}</span><small>${items.length} 项</small></h6><ul>${items.map(item=>`<li><span class="radar-boundary-mark" aria-hidden="true"></span><span>${esc(item)}</span></li>`).join("")}</ul></div>`:"";};
  return `<section class="radar-boundary" aria-label="证据边界：${unverified.length?`未核实 ${unverified.length} 项`:""}${unverified.length&&disagreements.length?"，":""}${disagreements.length?`来源分歧 ${disagreements.length} 项`:""}">
    <header class="radar-boundary-head">
      <span class="radar-boundary-icon">${icon}</span>
      <div><h5>证据边界</h5><p>以下内容尚未获得充分证据支撑，引用或创作前请继续核实。</p></div>
      <span class="radar-boundary-count">${unverified.length+disagreements.length} 项待确认</span>
    </header>
    <div class="radar-boundary-grid">
      ${column("unverified","未核实",unverified)}
      ${column("disagreement","来源分歧",disagreements)}
    </div>
  </section>`;
}

function eventBrief(card,{showConclusion=false,open=false}={}){
  if(!card?.conclusion)return "";
  const revision=[card.revision?`第 ${card.revision} 版`:"",card.evidenceItemCount?`基于 ${card.evidenceItemCount} 条素材`:"",card.updatedAt?`更新于 ${time(card.updatedAt)}`:""].filter(Boolean).join(" · ");
  const timelineTime=value=>{const text=String(value||"");const parsed=Date.parse(text);return /\d{2}:\d{2}/.test(text)&&Number.isFinite(parsed)?time(parsed):text;};
  const timeline=(card.timeline||[]).map(item=>`${item.time?`${timelineTime(item.time)} · `:""}${item.fact}`).filter(Boolean);
  const timelineHtml=timeline.length?`<div><h5>时间线</h5><ul>${timeline.map(item=>`<li>${esc(item)}</li>`).join("")}</ul></div>`:"";
  const unverifiedCount=(card.unverified||[]).filter(Boolean).length,disagreementCount=(card.disagreements||[]).filter(Boolean).length;
  const boundary=boundaryPanel(card);
  return `<div class="radar-event-brief">
    <div class="radar-event-brief-head"><span class="kicker">EVENT CARD</span><small>${esc(revision||"基于当前事件素材自动维护")}</small></div>
    ${showConclusion?`<p class="radar-event-brief-conclusion">${esc(card.conclusion)}</p>`:""}
    ${(timelineHtml||boundary)?`<details ${open?"open":""}><summary><span>时间线与证据边界</span>${(unverifiedCount||disagreementCount)?`<small class="radar-brief-boundary-count">${unverifiedCount?`未核实 ${unverifiedCount}`:""}${unverifiedCount&&disagreementCount?" · ":""}${disagreementCount?`分歧 ${disagreementCount}`:""}</small>`:""}</summary><div class="radar-event-brief-body"><div class="radar-brief-known">${timelineHtml}</div>${boundary}</div></details>`:`<p class="radar-drawer-empty">事件卡暂无更多时间线节点或待核实项；已确认的事实见事件概览。</p>`}
  </div>`;
}

function eventTagLine(tag){
  if(!tag)return "";
  const items=[
    ...(tag.subjects||[]).map(value=>["主体",value]),
    ...(tag.actions||[]).filter(value=>value!=="其他").map(value=>["动作",value]),
    ...(tag.occasions||[]).filter(value=>value!=="其他").map(value=>["场合",value]),
  ];
  return items.length?`<div class="radar-event-tags">${items.map(([kind,value])=>`<span class="radar-tag-item"><small>${kind}</small>${esc(value)}</span>`).join("")}</div>`:"";
}

function groupQuickActions(dimension,value,count){
  const def=dimensionDefs[dimension];
  if(!def||!value||!count)return "";
  const quickCounts=[5,10,15].filter(n=>n<count);
  return `<span class="radar-group-quick" role="group" aria-label="${esc(def.label)}「${esc(value)}」快捷创建创作记录"><span>快捷创作</span>${quickCounts.map(n=>`<button type="button" class="ghost-button" data-quick-group-dimension="${esc(dimension)}" data-quick-group-value="${esc(value)}" data-quick-group-limit="${n}" aria-label="用${esc(def.label)}「${esc(value)}」前 ${n} 个事件快捷创建创作记录">前 ${n}</button>`).join("")}<button type="button" class="ghost-button" data-quick-group-dimension="${esc(dimension)}" data-quick-group-value="${esc(value)}" data-quick-group-limit="all" aria-label="用${esc(def.label)}「${esc(value)}」全部 ${count} 个事件快捷创建创作记录">本组全部 · ${count}</button></span>`;
}

function dimensionPanel(data,tab){
  if(tab!=="events"||!data.dimensions)return "";
  const defs={who:["主体","同一主体的近期事件"],what:["动作","同类动作的事件"],where:["场合","同一场合/场景的事件"]};
  const activeValues=data.dimensions[dimensionTab]||[];
  const groupedValues=activeValues.filter(item=>item.count>=2);
  const active=dimensionFilter.dimension&&dimensionFilter.value;
  const activeGroup=active?activeValues.find(item=>item.value===dimensionFilter.value):null;
  return `<section class="radar-dimensions" aria-label="事件维度分组">
    <div class="radar-dimensions-head">
      <div><span class="kicker">EVENT DIMENSIONS</span><strong>按主体 / 动作 / 场合分组</strong><small>标签与事件卡共用同一批 ${Number(data.catalog?.tagLimit||100)} 个事件：优先推荐 / 热榜 / 已关注，再补最近事件；这里只展示当前共享范围内的分组，历史事件不补标。</small></div>
      <div class="radar-dimension-tabs" role="tablist" aria-label="维度切换">${Object.entries(defs).map(([key,def])=>`<button type="button" class="${dimensionTab===key?"primary-button":"ghost-button"}" data-dimension-tab="${key}" role="tab" aria-selected="${dimensionTab===key}">${def[0]} <small>${(data.dimensions[key]||[]).filter(item=>item.count>=2).length} 组</small></button>`).join("")}</div>
    </div>
    <p class="radar-dimension-hint">${esc(defs[dimensionTab][1])}；默认展示出现 ≥2 次的分组（当前共 ${activeValues.length} 个标签），点击可筛选下面的事件。</p>
    <div class="radar-dimension-values">
      ${active?`<button type="button" class="ghost-button" data-dimension-clear>清除筛选：${esc(dimensionFilter.value)} ×</button>`:""}
      ${groupedValues.length?groupedValues.slice(0,24).map(item=>`<button type="button" class="${active&&dimensionFilter.dimension===dimensionTab&&dimensionFilter.value===item.value?"primary-button":"ghost-button"}" data-dimension-value="${esc(item.value)}">${esc(item.value)} <small>${item.count} 个事件</small></button>`).join(""):`<span class="muted">当前范围内暂无出现 ≥2 次的${defs[dimensionTab][0]}分组。</span>`}
    </div>
    ${active&&eventView!=="grouped"?`<div class="radar-dimension-quick">${groupQuickActions(dimensionFilter.dimension,dimensionFilter.value,activeGroup?.count||data.items?.length||0)}</div>`:""}
  </section>`;
}

function newsTagSummary(tag){
  const items=[
    ...(tag?.subjects||[]).map(value=>["主体",value]),
    ...(tag?.actions||[]).filter(value=>value!=="其他").map(value=>["动作",value]),
    ...(tag?.occasions||[]).filter(value=>value!=="其他").map(value=>["场合",value]),
  ];
  return items.length?`<div class="radar-news-tags">${items.map(([label,value])=>`<span>${label} <b>${esc(value)}</b></span>`).join("")}</div>`:"";
}

function newsSourceBadges(event){
  const sources=radarEventSources(event);
  if(!sources.length)return "";
  const names=sources.map(source=>source.label).join("、");
  return `<span class="radar-source-badges" title="${esc(names)}" aria-label="${sources.length} 个来源：${esc(names)}">
    <span class="radar-source-marks" aria-hidden="true">${sources.slice(0,3).map(source=>
      `<span class="radar-source-mark" title="${esc(source.label)}">${esc(radarSourceMark(source.label))}</span>`).join("")}</span>
    <span aria-hidden="true">${sources.length} 个来源</span></span>`;
}

function compactNewsEvent(event,index,{showSources=false}={}){
  const card=event.eventCard,tag=event.tags,value=event.value;
  const title=card?.conclusion||event.title;
  const newsCategory=tag?.category&&tag.category!=="未分类"?tag.category:(value?.category&&value.category!=="未分类"?value.category:"");
  const trend=trendState(event);
  const pickedCount=(event.items||[]).filter(item=>item.picked).length;
  const progress=event.newProgress?`<em class="is-progress">${event.progressKind==="progress"?"新进展":"新素材"} ${event.newItems?.length||1}</em>`:"";
  const boundary=[card?.unverified?.length?`<em class="is-unverified">未核实 ${card.unverified.length}</em>`:"",card?.disagreements?.length?`<em class="is-boundary">分歧 ${card.disagreements.length}</em>`:""].join("");
  const state=[event.followed?`<em class="is-followed">已关注</em>`:"",event.authored?`<em class="is-authored">已创作</em>`:"",pickedCount?`<em>已选 ${pickedCount} 条</em>`:"",progress,boundary].filter(Boolean).join("");
  return `<article class="radar-news-item${event.newProgress?" has-progress":""}" role="button" tabindex="0" data-open-event="${esc(event.id)}" aria-label="查看事件详情：${esc(title)}">
    <span class="radar-news-rank">${String(index+1).padStart(2,"0")}</span>
    <div class="radar-news-main">
      <div class="radar-news-meta">
        <span class="radar-news-time">${time(event.time)}</span>
        <em class="radar-news-suggestion${value&&!event.valueStale?"":" is-pending"}">${esc(event.suggestion||"待评估")}</em>
        ${newsCategory?`<em>${esc(newsCategory)}</em>`:""}
        ${tag?.marketScope&&tag.marketScope!=="未标注"?`<em>${esc(tag.marketScope)}</em>`:""}
        ${tag?.riskLevel&&tag.riskLevel!=="未评估"?`<em class="radar-news-risk">${esc(tag.riskLevel)}风险</em>`:""}
        ${state}
      </div>
      <h3 class="radar-news-title">${esc(title)}</h3>
      ${showSources?newsSourceBadges(event):""}
      ${newsTagSummary(tag)}
    </div>
    <div class="radar-news-scores">
      <div class="radar-news-score radar-news-heat"><span>热度</span><strong>${event.score}</strong><span class="radar-news-trend ${trendClass(trend.kind)}" title="${esc(trend.title)}" aria-label="${esc(trend.title)}">${heatSpark(event,{width:34,height:13})}<b>${esc(trend.short)}</b></span></div>
      <div class="radar-news-score radar-news-value"><span>创作价值</span><strong>${value?value.score:"—"}</strong>${value&&!event.valueStale&&event.recommendScore!==value.score?`<small>推荐 ${event.recommendScore}</small>`:event.valueStale?`<small>待重评</small>`:value?`<small>${esc(value.format)}</small>`:`<small>待评估</small>`}</div>
    </div>
    <span class="radar-news-arrow" aria-hidden="true"><span>详情</span> →</span>
  </article>`;
}

function compactTimelineEvent(event,index){
  const tag=event.tags;
  const title=event.eventCard?.conclusion||event.title;
  const trend=trendState(event);
  return `<article class="radar-timeline-event${event.newProgress?" has-progress":""}" role="button" tabindex="0" data-open-event="${esc(event.id)}" aria-label="查看事件详情：${esc(title)}">
    <span class="radar-timeline-time">${time(event.time)}</span>
    <span class="radar-timeline-main"><span class="radar-timeline-title">${esc(title)}</span><span class="radar-timeline-sub">${tag?.category&&tag.category!=="未分类"?esc(tag.category):""}${tag?.subjects?.length?` · ${esc(tag.subjects.slice(0,2).join(" / "))}`:""}${event.newProgress?` · <b>${event.progressKind==="progress"?"新进展":"新素材"} ${event.newItems?.length||1}</b>`:""}${event.eventCard?.unverified?.length?` · <span class="radar-timeline-boundary">未核实 ${event.eventCard.unverified.length}</span>`:""}</span>${newsSourceBadges(event)}</span>
    <span class="radar-timeline-meta">
      <span class="radar-timeline-trend ${trendClass(trend.kind)}" title="${esc(trend.title)}">${heatSpark(event,{width:30,height:12})}<b>${esc(trend.short)}</b></span>
      ${event.value?.score!=null?`<b>创作价值 ${event.value.score}</b>`:""}
      <i>详情 →</i>
    </span>
  </article>`;
}

function groupedTimelineHtml(grouped){
  const dimLabels={who:"主体",what:"动作",where:"场合"};
  const dimLabel=dimLabels[grouped.dimension]||"维度";
  if(!grouped.groups?.length&&!grouped.otherEvents?.length){
    return `<div class="radar-empty"><span class="kicker">NO TAGGED EVENTS</span><h3>当前分类下还没有近期打标事件</h3><p>可切换全部分类，或切到「全部事件」查看未打标历史事件。</p></div>`;
  }
  const sections=(grouped.groups||[]).map(group=>`<section class="radar-timeline-group" aria-label="${dimLabel}：${esc(group.value)}">
    <header><span class="radar-timeline-dim">${dimLabel}</span><h3>${esc(group.value)}</h3><span class="radar-timeline-count">${group.count} 个事件</span>${groupQuickActions(grouped.dimension,group.value,group.events?.length||group.count)}</header>
    <div class="radar-timeline-rail">${group.events.map((event,index)=>compactTimelineEvent(event,index)).join("")}</div>
  </section>`).join("");
  const others=(grouped.otherEvents||[]).length?`<details class="radar-timeline-group radar-timeline-other">
    <summary><span class="radar-timeline-dim">${dimLabel}</span><strong>其他已打标事件</strong><small>${grouped.otherEvents.length} 个 · 未形成重复的${dimLabel}分组</small></summary>
    <div class="radar-timeline-rail radar-other-rail">${grouped.otherEvents.map((event,index)=>compactTimelineEvent(event,index)).join("")}</div>
  </details>`:"";
  return `<p class="radar-group-note">按${dimLabel}分组展示事件卡就绪事件（${grouped.taggedCount} 个），组内按时间倒序；点击事件条打开事件抽屉查看完整信息与操作。</p>${sections}${others}`;
}

function drawerSectionHead(kicker,title,extra=""){
  return `<header class="radar-drawer-section-head"><div><span class="kicker">${esc(kicker)}</span><h4>${esc(title)}</h4></div>${extra}</header>`;
}

function toDate(value){
  const text=String(value??"").trim();
  const date=/^\d{10,}$/.test(text)?new Date(Number(text)):new Date(text);
  return Number.isNaN(date.getTime())?null:date;
}

function readableDate(value,opts={month:"long",day:"numeric"}){
  const date=toDate(value);if(!date)return String(value||"");
  return date.toLocaleDateString("zh-CN",opts);
}

function clockTime(value){
  const date=toDate(value);if(!date)return String(value||"");
  return date.toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false});
}

function plainExcerpt(value,limit=280){
  // Template contents are inert and never attached to the live document.
  const template=document.createElement("template");
  template.innerHTML=String(value||"");
  for(const node of template.content.querySelectorAll("script,style,noscript,template"))node.remove();
  for(const node of template.content.querySelectorAll("p,div,li,br,h1,h2,h3,h4,h5,h6,blockquote,section,article,tr"))node.append(" ");
  let text=template.content.textContent
    .replace(/https?:\/\/\S+/g," ")
    .replace(/\s+/g," ").trim();
  if(/Article URL:|Comments URL:|\bPoints:\s*\d+/i.test(text))return "";
  if(text.length<24)return "";
  return text.length>limit?`${text.slice(0,limit).trim()}…`:text;
}

function sourceBase(label){
  const base=String(label||"").trim().replace(/^\/+/,"").replace(/\/(hot|news|latest|frontpage)$/i,"")
    .replace(/\s*·\s*(最新|热门讨论|热门|精选)$/,"").replace(/\s+首页$/,"").replace(/\//g," · ").trim();
  const names={aibase:"AIbase",readhub:"Readhub",techcrunch:"TechCrunch",github:"GitHub",arxiv:"arXiv",openai:"OpenAI",anthropic:"Anthropic"};
  return names[base.toLowerCase()]||base;
}

function reportSources(item){
  const raw=(item.origins||[]).map(origin=>origin.label).filter(Boolean);
  const names=[...new Set(raw.map(sourceBase).filter(Boolean))];
  if(!names.length){const fallback=String(item.sources||"热点雷达").split(/\s*·\s*/).map(sourceBase).filter(Boolean);names.push(...new Set(fallback));}
  return names.slice(0,2).join(" / ")+(names.length>2?` +${names.length-2}`:"");
}

function reportRoles(item){
  const kinds=[...new Set((item.origins||[]).map(origin=>origin.role||"mixed"))];
  return kinds.map(role=>`<span class="radar-role ${roleClasses[role]||roleClasses.mixed}">${roles[role]||"混合"}</span>`).join("");
}

function latestProgressOf(card){
  const list=(card?.timeline||[]).map((item,index)=>({...item,_ts:Date.parse(item.time)||0,_index:index})).filter(item=>item.fact);
  return list.sort((a,b)=>b._ts-a._ts||b._index-a._index)[0]||null;
}

function reportTimeline(event,card){
  const added=new Set(card?.revision>1?(card.addedItemIds||[]).map(String):[]);
  const items=[...event.items].map(item=>({...item,_ts:Number(item.published??item.first_seen??event.time)||0})).sort((a,b)=>b._ts-a._ts||b.id-a.id);
  const groups=new Map();
  for(const item of items){const day=readableDate(item._ts);if(!groups.has(day))groups.set(day,[]);groups.get(day).push(item);}
  const rolesOptions=current=>`<option value="" ${current?"":"selected"}>跟随来源</option>${Object.entries(roles).map(([value,label])=>`<option value="${value}" ${current===value?"selected":""}>${label}</option>`).join("")}`;
  const rows=[...groups].map(([day,list])=>`<div class="radar-report-day"><h5>${esc(day)}<small>${list.length} 篇报道</small></h5>${list.map(item=>{
    const sources=reportSources(item);
    const excerpt=plainExcerpt(item.summary);
    const detail=item.detail;
    const status=detail?.chars?`${detail.method==="material"?"复用长摘要":"已补正文"} · ${Number(detail.chars).toLocaleString()} 字符`:detail?.error?`抓取未成功 · ${esc(detail.error)}`:`摘要 · ${(item.summary||"").length} 字符`;
    const quote=event.decision?.evidence?.[item.id]||"";
    return `<article class="radar-report" data-material="${item.id}">
      <div class="radar-report-time"><time>${clockTime(item._ts)}</time><small>${item.published?"发布":"发现"}</small></div>
      <div class="radar-report-body">
        <div class="radar-report-top"><span class="radar-report-source">${esc(sources)}</span>${reportRoles(item)}${item.sourceKind?`<em class="radar-report-kind">${esc(item.sourceKind)}</em>`:""}${added.has(String(item.id))?`<em class="radar-report-new">本版新增</em>`:""}</div>
        <a class="radar-report-title" href="${esc(item.url||"#")}" target="_blank" rel="noopener noreferrer">${esc(item.title)}<span aria-hidden="true"> ↗</span></a>
        ${excerpt?`<p class="radar-report-summary">${esc(excerpt)}</p>`:""}
        ${quote?`<blockquote class="radar-report-quote">${esc(quote)}</blockquote>`:""}
        <div class="radar-report-foot"><span>${detail?.error?`${esc(status)}`:esc(status)}</span><details class="radar-report-tools"><summary>素材设置</summary><div><label>来源角色<select data-item-role="${item.id}" aria-label="设置素材 ${item.id} 的来源角色">${rolesOptions(item.role_override||"")}</select></label><button class="ghost-button" data-pick="${item.id}" aria-pressed="${!!item.picked}">${item.picked?"移出选题篮":"加入选题篮"}</button></div></details></div>
      </div>
    </article>`;
  }).join("")}</div>`).join("");
  return {html:`<div class="radar-report-timeline radar-reading-links">${rows}</div>`,count:items.length,fullText:items.filter(item=>item.detail?.chars&&item.detail.method!=="material").length,longSummary:items.filter(item=>item.detail?.method==="material").length,sources:new Set(items.flatMap(item=>(item.origins||[]).map(origin=>origin.label).filter(Boolean).map(sourceBase))).size||new Set(items.flatMap(item=>String(item.sources||"").split(/\s*·\s*/).map(sourceBase).filter(Boolean))).size};
}

function overviewFacts(card){
  const facts=(card?.confirmed_facts||[]).map(item=>typeof item==="string"?item:item?.fact||item?.statement||"").map(item=>String(item).trim()).filter(Boolean);
  if(!facts.length)return "";
  return `<section class="radar-fact-brief" aria-label="已确认事实">
    <header><span class="kicker">CONFIRMED FACTS</span><h5>已确认事实 <small>${facts.length} 条</small></h5><p>只陈述事件卡中已有证据支持的内容；完整时间线与证据边界见下方「时间线与边界」。</p></header>
    <ol class="radar-fact-list">${facts.map((fact,index)=>`<li><span class="radar-fact-index" aria-hidden="true">${String(index+1).padStart(2,"0")}</span><span class="radar-fact-text">${esc(fact)}</span></li>`).join("")}</ol>
  </section>`;
}

function drawerOverview(event,card,progress,history,reportStats){
  const latest=latestProgressOf(card);
  const gains=(card?.source_increment||[]).filter(gain=>gain?.adds);
  const why=card?.background||event.decision?.why||"";
  const counts=event.roleCounts||{};
  const factList=(card?.confirmed_facts||[]).filter(Boolean);
  const unverifiedList=(card?.unverified||[]).map(item=>String(item||"").trim()).filter(Boolean);
  const disagreementList=(card?.disagreements||[]).map(item=>String(item||"").trim()).filter(Boolean);
  const facts=factList.length;
  const unverified=unverifiedList.length;
  const openItems=[...unverifiedList.slice(0,2).map(text=>({label:"未核实",text})),...disagreementList.slice(0,1).map(text=>({label:"来源分歧",text}))];
  return `<section class="radar-drawer-section" data-drawer-section="overview">
    ${drawerSectionHead("OVERVIEW","事件概览")}
    ${progress}
    <div class="radar-overview-grid">
      <div class="radar-overview-main">
        ${why?`<div class="radar-overview-background"><span class="radar-overview-label">事件背景</span><p class="radar-overview-summary">${esc(why)}</p></div>`:""}
        ${overviewFacts(card)}
        ${latest?`<div class="radar-latest-progress"><span>${esc(readableDate(latest.time))} · 最新进展</span><p>${esc(latest.fact)}</p></div>`:""}
        ${gains.length?`<div class="radar-source-gains"><h5>各来源补充了什么</h5><ul>${gains.map(gain=>`<li><strong>${esc(gain.source||"来源")}</strong><span>${esc(gain.adds)}</span></li>`).join("")}</ul></div>`:""}
        ${openItems.length?`<div class="radar-overview-boundary">
          <div><span class="radar-overview-label">仍需核实 / 存在分歧（${unverified} 项未核实${disagreementList.length?` · ${disagreementList.length} 项分歧`:""}）</span><ul>${openItems.map(item=>`<li><small>${item.label}</small>${esc(item.text)}</li>`).join("")}</ul></div>
          <button type="button" class="text-button" data-drawer-jump="facts">查看时间线与边界 →</button>
        </div>`:""}
        ${history}
      </div>
      <aside class="radar-overview-side" aria-label="事件速览">
        <span class="kicker">AT A GLANCE</span><h5>事件速览</h5>
        <dl>
          <div><dt>报道素材</dt><dd>${event.items.length}<small>篇</small></dd></div>
          <div><dt>报道来源</dt><dd>${reportStats.sources}<small>个</small></dd></div>
          <div><dt>参与平台</dt><dd>${event.platforms}<small>个</small></dd></div>
          <div><dt>已确认事实</dt><dd>${facts}<small>条</small></dd></div>
          <div><dt>未核实</dt><dd class="${unverified?"is-warn":""}">${unverified}<small>项</small></dd></div>
          <div><dt>正文覆盖</dt><dd>${reportStats.fullText}<small>篇</small></dd></div>
        </dl>
        ${Object.values(counts).some(Boolean)?`<p class="radar-overview-composition">来源构成：${Object.entries(counts).filter(([,n])=>n>0).map(([role,n])=>`${roles[role]||role} ${n}`).join(" · ")}</p>`:""}
      </aside>
    </div>
  </section>`;
}

function drawerHeatSection(event){
  const counts=event.roleCounts||{};
  const factors=[["报道素材",event.items.length,"篇"],["参与平台",event.platforms,"个"],["事实来源",counts.fact||0,"条"],["热度来源",counts.heat||0,"条"],["观点来源",counts.opinion||0,"条"],...(counts.mixed?[["混合来源",counts.mixed,"条"]]:[]),...(event.signal?[["HN 互动",event.signal.points,`积分 · ${event.signal.comments} 评论`]]:[])];
  return `<section class="radar-drawer-section" data-drawer-section="heat">
    ${drawerSectionHead("HEAT MOMENTUM","热度走势")}
    ${heatTrendPanel(event)}
    <div class="radar-heat-factors">${factors.map(([label,value,unit])=>`<div><span>${label}</span><strong>${value}<small>${unit}</small></strong></div>`).join("")}</div>
    <p class="radar-heat-note">热度由互动信号、来源角色与报道扩散共同计算，每 24 小时衰减；数值可能与外部平台不同步。${event.signal?` <a href="https://news.ycombinator.com/item?id=${encodeURIComponent(event.signal.story)}" target="_blank" rel="noopener noreferrer">查看 HN 讨论 ↗</a>`:""}</p>
  </section>`;
}

function drawerNav(event,card,reportStats){
  const unverified=(card?.unverified||[]).filter(Boolean).length;
  const items=[["overview","事件概览",""],["reports","报道时间线",`${reportStats.count}`],["facts","时间线与边界",unverified?`待确认 ${unverified}`:""],["heat","热度走势",""],["value","创作价值",""],["topics","选题拆解",(event.topics||[]).length?`${event.topics.length}`:""]];
  return `<nav class="radar-drawer-nav" aria-label="事件详情导航">${items.map(([id,label,badge],index)=>`<button type="button" class="radar-drawer-nav-btn${index===0?" is-active":""}" data-drawer-jump="${id}">${esc(label)}${badge?`<small>${esc(badge)}</small>`:""}</button>`).join("")}</nav>`;
}

function eventCard(event,index,opened,{drawer=false}={}){
  const signal=event.signal,fact=event.decision,value=event.value,tag=event.tags,card=event.eventCard,evidence=event.evidence;
  const evidenceLabel=evidence?.status==="ready"?`证据已就绪${evidence.repositories?.length?` · ${evidence.repositories.slice(0,2).join(" / ")}`:""}`
    :evidence?.status==="partial"?"证据待补全":evidence?.status==="needs_evidence"?"证据不足":"证据待补";
  const evidenceTitle=evidence?.gaps?.length?`统一补证：${evidence.gaps.map(item=>item.message).join("；")}`:"统一证据补证阶段维护的共享快照";
  const hasSummary=Boolean(card?.conclusion);
  const heading=hasSummary?card.conclusion:event.title;
  const originalTitle=hasSummary&&event.title&&event.title!==heading?event.title:"";
  const allPicked=event.items.length>0&&event.items.every(i=>!!i.picked);
  const counts=event.roleCounts||{};
  const pickedCount=event.items.filter(i=>i.picked).length;
  const progress=event.newProgress?`<div class="radar-progress"><strong>有 ${event.newItems.length} 条${event.progressKind==="progress"?"新进展":"新素材"}</strong><span>${event.newItems.map(i=>esc(i.title)).join("；")}</span><button class="text-button" data-follow-seen="${esc(event.id)}">标记已看</button></div>`:"";
  const reportStats=reportTimeline(event,card);
  const history=historyLine(event);
  const badges=`${value&&!event.valueStale?`<span class="radar-suggestion">${esc(event.suggestion)}</span>`:`<span class="radar-suggestion radar-suggestion-pending">${esc(event.suggestion||"待评估")}</span>`}
    ${value?.category&&value.category!=="未分类"&&value.category!==tag?.category?`<span class="radar-chip">${esc(value.category)}</span>`:""}
    ${evidence?`<span class="radar-chip ${evidence.status==="ready"?"radar-chip-evidence-ready":"radar-chip-pending"}${evidence.status==="needs_evidence"?" radar-chip-evidence-missing":""}" title="${esc(evidenceTitle)}">${esc(evidenceLabel)}</span>`:""}
    ${event.followed?`<span class="radar-chip radar-chip-followed">已关注</span>`:""}
    ${event.authored?`<span class="radar-chip radar-chip-authored">已创作</span>`:""}
    ${event.newProgress?`<span class="radar-chip radar-chip-progress">${event.progressKind==="progress"?"新进展":"新素材"}</span>`:""}
    ${pickedCount?`<span class="radar-chip radar-chip-selected">已选 ${pickedCount} 条</span>`:""}
    ${tag?.category?`<span class="radar-chip radar-chip-category">${esc(tag.category)}</span>`:""}
    ${tag?.marketScope&&tag.marketScope!=="未标注"?`<span class="radar-chip">${esc(tag.marketScope)}</span>`:""}
    ${tag?.riskLevel&&tag.riskLevel!=="未评估"?`<span class="radar-chip radar-chip-risk">${esc(tag.riskLevel)}风险</span>`:""}
    ${event.tagStatus==="failed"?`<span class="radar-chip radar-chip-pending" title="${esc(event.tagError||"近期标签生成失败，下次分析会重试")}">待打标</span>`:""}`;
  const actions=`<div class="radar-event-actions radar-drawer-actions">
    <button class="${event.newProgress?"ghost-button":"primary-button"}" data-curated-event="${esc(event.id)}">加入创作记录</button>
    <button class="ghost-button" data-follow="${event.followed?0:1}" data-event="${esc(event.id)}" aria-pressed="${event.followed}">${event.followed?"取消关注":"关注事件"}</button>
    <button class="ghost-button" data-pick-event="${esc(event.id)}" data-picked="${allPicked?1:0}">${allPicked?"移出事件素材":"选用事件素材"}</button>
    ${event.newProgress?`<button class="ghost-button" data-follow-up="${esc(event.id)}">跟进新进展</button>`:""}
    <button class="ghost-button" data-topics="${esc(event.id)}">${event.topics?.length?"重新拆解选题":"拆解为创作选题"}</button>
    <button class="ghost-button" data-start-event="${esc(event.id)}">新建突发快评/图文</button>
    ${value&&!event.valueStale?`<span class="radar-feedback"><small>这条推荐</small><button class="ghost-button" data-feedback="useful" data-event="${esc(event.id)}" aria-pressed="${event.feedback?.verdict==="useful"}">值得写</button><button class="ghost-button" data-feedback="not_interested" data-event="${esc(event.id)}" aria-pressed="${event.feedback?.verdict==="not_interested"}">不感兴趣</button></span>`:""}
  </div>`;
  return `<article class="radar-event-card in-drawer${event.newProgress?" has-progress":""}" data-event-card="${esc(event.id)}">
    <header class="radar-drawer-hero">
      <div class="radar-event-main">
      <div class="radar-badges">${badges}<span class="radar-chip">研判后分流</span></div>
        <h3>${!hasSummary&&fact?.roundup?"简报共同提及 · ":""}${esc(heading)}</h3>
        ${originalTitle?`<p class="radar-event-original-title"><span>素材标题</span>${esc(originalTitle)}</p>`:""}
        <div class="radar-event-meta"><span>${event.items.length} 篇报道</span><span>${reportStats.sources} 个来源</span><span>${event.platforms} 个平台</span><span>${time(event.time)} 更新</span>${signal?`<span>HN ${signal.points} 积分 / ${signal.comments} 评论</span>`:""}</div>
        ${eventTagLine(tag)}
      </div>
      <div class="radar-scoreboard">
        <div class="radar-heat"><span>热度</span><strong>${event.score}</strong>${trendMark(event)}</div>
        <div class="radar-value-score"><span>创作价值</span><strong>${value?value.score:"—"}</strong>${value&&!event.valueStale&&event.recommendScore!==value.score?`<small>推荐 ${event.recommendScore}</small>`:event.valueStale?`<small>待重评</small>`:value?`<small>${esc(value.format)}</small>`:`<small>待评估</small>`}</div>
      </div>
    </header>
    ${actions}
    <section class="radar-drawer-section" data-creative-note-form>
      <h3>创作批注</h3>
      <p>记录希望表达的观点、关注点或创作要求，创建记录时将带入研判。</p>
      <textarea rows="4" maxlength="4000" aria-label="创作批注" placeholder="例如，我更关心工具的使用成本和适用边界">${esc(event.creativeNote||"")}</textarea>
      <button type="button" class="primary-button" data-save-creative-note="${esc(event.id)}">保存批注</button>
    </section>
    ${drawerNav(event,card,reportStats)}
    ${drawerOverview(event,card,progress,history,reportStats)}
    <section class="radar-drawer-section" data-drawer-section="reports">
      ${drawerSectionHead("REPORTS TIMELINE","报道时间线",`<button class="ghost-button" data-enrich="${esc(event.id)}" title="复用已有长文或按 URL 抓取配置补充正文；更新事件卡可能产生模型费用">补充详情</button>`)}
      <p class="radar-drawer-section-intro">${reportStats.count} 篇报道来自 ${reportStats.sources} 个来源，按时间倒序；${reportStats.fullText} 篇已补正文，${reportStats.longSummary} 篇复用长摘要。每条报道可独立设置来源角色或加入选题篮。</p>
      ${reportStats.html}
    </section>
    <section class="radar-drawer-section" data-drawer-section="facts">
      ${drawerSectionHead("TIMELINE & BOUNDARIES","时间线与边界")}
      ${eventBrief(card,{open:true})}
    </section>
    ${drawerHeatSection(event)}
    <section class="radar-drawer-section" data-drawer-section="value">
      ${drawerSectionHead("EDITORIAL VALUE","创作价值")}
      ${valuePanel(event,{open:true})||'<p class="radar-drawer-empty">这个事件还没有创作价值评估；后台队列会在素材变化后补齐。</p>'}
    </section>
    <section class="radar-drawer-section" data-drawer-section="topics">
      ${drawerSectionHead("TOPIC ANGLES","选题拆解")}
      ${topicsPanel(event)||'<p class="radar-drawer-empty">还没有拆解选题。点击上方「拆解为创作选题」，从这一事件生成可创作的切入角度。</p>'}
    </section>
  </article>`;
}

function renderEventDrawer(event){
  if(!eventDrawer)return;
  const opened=new Set([...eventDrawer.querySelectorAll("[data-event][open]")].map(el=>el.dataset.event).filter(Boolean));
  const index=Math.max(0,visible.findIndex(item=>String(item.id)===String(event.id)));
  eventDrawer.querySelector("#radar-event-drawer-content").innerHTML=eventCard(event,index,opened,{drawer:true});
}

function openEventDrawer(id){
  const event=visible.find(item=>String(item.id)===String(id));
  if(!event){toast("事件已变化，请刷新列表后重试","error");return;}
  drawerEventId=String(event.id);
  renderEventDrawer(event);
  if(!eventDrawer.open)eventDrawer.showModal();
  eventDrawer.querySelector(".drawer-inner")?.scrollTo({top:0});
  eventDrawer.querySelector("[data-close-event-drawer]")?.focus({preventScroll:true});
}

function closeEventDrawer(){
  if(eventDrawer?.open)eventDrawer.close();
  drawerEventId="";
}

function refreshEventDrawer(){
  if(!eventDrawer?.open||!drawerEventId)return;
  const event=visible.find(item=>String(item.id)===String(drawerEventId));
  if(!event){closeEventDrawer();return;}
  const note=eventDrawer.querySelector("[data-creative-note-form] textarea");
  const draft=note&&note.value!==note.defaultValue?note.value:null;
  renderEventDrawer(event);
  if(draft!==null)eventDrawer.querySelector("[data-creative-note-form] textarea").value=draft;
}

// During a rolling upgrade an older server treats unknown modes as latest.
async function localEvents(data,tab,offset,review=[]){
  const rows=[],now=Date.now(),hot=tab==="hot";
  const cutoff=now-(hot?72:168)*3600000;
  const byName=new Map(data.sources.map(s=>[s.name,s.key]));
  for(let n=0;n<40;n++){
    const result=await request("/api/radar/items?mode=all&page="+n);
    for(const row of result.items){
      const at=row.published??row.first_seen;
      if(at<cutoff||at>now)continue;
      const names=String(row.sources||"").replaceAll("Hacker News · 最新","radar:hn").split(" · ");
      rows.push({...row,origin_keys:JSON.stringify(names.map(name=>byName.get(name)||name))});
    }
    if(!result.more||result.items.some(i=>(i.published??i.first_seen)<cutoff))break;
  }
  const groups=radarEvents(rows,now,hot,review).filter(g=>!review.length||g.decision);
  return {...data,legacy:true,merged:groups.filter(g=>g.decision).length,total:groups.length,
    materials:review.length?new Set(groups.flatMap(g=>g.items.map(i=>i.id))).size:rows.length,
    items:groups.slice(offset*50,offset*50+50),more:groups.length>(offset+1)*50};
}

function summary(data,tab){
  const judged=data.judged?`上次归组 ${time(data.judged)} · ${data.analyzed||0} 条参与`:"尚未进行语义归组";
  if(tab==="recommend")return `<strong>${data.recommendedCount??data.total??0} 个事件值得推荐${data.valueCount!=null?` · ${data.valueCount} 个已有创作价值`:""}${data.totalValueCandidates?` · ${data.totalValueCandidates} 个候选`:""}</strong>
    <p>只推荐当前评分有效、创作价值 ≥ ${data.recommendMinScore??60} 且分类明确的事件；低分或未分类事件仍可在热榜、最新动态和事件全景中查看。先看账号匹配、实用价值、新信息与历史重复，再参考热度；你的「值得写 / 不感兴趣」只微调顺序，不改变原始创作价值。</p>
    <small>${judged}${data.ai?` · 最近 24 小时模型调用 ${data.ai.usage?.day||0} 次`:""}。${data.cardOnly?`榜单只展示事件卡就绪的事件（当前 ${data.total} 个），没有事件卡的事件不进入榜单。`:"采集只负责写入素材并触发队列，AI 分析由后台消费者依次完成。"}</small>`;
  if(tab==="hot"||tab==="rising")return `<strong>近 72 小时 · ${data.merged||0} 个多篇事件 · ${data.materials||0} 条素材</strong>
    <p>${tab==="rising"?"按最近一次记录的热度增量排序，用来发现正在升温的事件。":"按热度排序：互动信号、事实/热度/观点来源角色和报道扩散共同计算，每 24 小时衰减一半。"}观点来源不会直接抬高热度。</p>
    <small>${judged}${data.judged?" · 新素材会由自动分析队列继续归组。":"。先采集素材，自动分析队列会完成归组。"}${data.cardOnly?` 榜单只展示事件卡就绪的事件（当前 ${data.total} 个）。`:""}</small>`;
  if(tab==="events")return `<strong>近 7 天 · ${data.total||0} 个事件组 · ${data.materials||0} 条素材</strong>
    <p>同一事实、进展、相关评论和共同提及会按证据归组；<strong>同一批 ${Number(data.catalog?.tagLimit||100)} 个事件</strong>同时自动打上分类、地区、风险及主体/动作/场合标签，并维护事件卡（优先推荐前 20、近 72 小时热榜前 20 与已关注事件，再按时间补最近事件）。历史事件不批量补标。</p>
    <small>${judged}${data.catalog?` · 已打标 ${data.catalog.tagged||0} 个 · 事件卡 ${data.catalog.cards||0} 张`:""}。${data.cardOnly?"榜单只展示事件卡就绪的事件；无卡事件不进入事件全景。":""}最多分析最新 250 条；事件 ID 仅在当前归组内稳定。</small>`;
  if(tab==="following")return `<strong>我的关注 · ${data.followCount||0} 个事件 · ${data.progressCount||0} 个有新进展</strong>
    <p>关注时记住当时的素材；之后同一事件新增素材，会在卡片顶部提示。关联到创作记录后，可直接打开创作档案或带着新进展继续创作。</p>
    <small>${judged}。新素材归入事件由自动分析队列更新。</small>`;
  if(tab==="latest")return `<strong>近 24 小时首次发现 · ${data.items.length} 条</strong><p>这里只看新发现的原始素材；是否属于同一事件，到「事件」或「热榜」里查看。</p>`;
  if(tab==="all")return `<strong>全部素材 · 持续保存、不随创作记录删除</strong><p>每条素材可查看来源角色，也可覆盖单条角色，再决定是否放入选题篮。</p>`;
  return `<strong>选题篮 · 已选 ${data.count||0} 条素材</strong><p>采用事件选题会把对应素材一起选入。快评、贴文和图文走「建立突发快评/图文」；要写长文章就加入「创作记录」，由常规创作记录完成打标、事件卡、联网深研、事件信号与关系后再进编辑室。</p>`;
}

function emptyState(data){
  if(mode==="recommend")return `<div class="radar-empty"><span class="kicker">START WITH VALUE</span><h3>${data.judged?"还没有适合推荐的价值评分":"先把素材归到同一事件"}</h3><p>${data.judged?"后台队列会按账号定位评估新增或变化的事件，完成后这里会自动出现推荐。":"新素材到达后会自动归组并评估创作价值，完成后这里会自动出现推荐。"}</p></div>`;
  if(mode==="following")return `<div class="radar-empty"><span class="kicker">FOLLOW THE STORY</span><h3>还没有关注事件</h3><p>在推荐、热榜或事件全景点开事件，在右侧事件抽屉里点「关注事件」。之后有新素材进入该事件时，会在这里提示。</p><button class="ghost-button" data-tab="recommend">去为我推荐</button></div>`;
  if(mode==="basket")return `<div class="radar-empty"><span class="kicker">TOPIC BASKET</span><h3>选题篮还是空的</h3><p>点开事件，在右侧事件抽屉里「选用事件素材」、采纳拆解出的选题，或在素材旁点「加入选题篮」。之后可建立突发快评/图文，或把已选选题加入创作记录走常规完整研判。</p><button class="ghost-button" data-tab="recommend">去挑选事件</button></div>`;
  return `<div class="radar-empty"><span class="kicker">NO SIGNALS YET</span><h3>暂无素材</h3><p>前往采集源管理，为来源选择自动发现模式或立即采集。外部工具也可直接推送素材。</p></div>`;
}

function groupHeader(data,tab){
  const facetCount=new Map((data.categoryFacets||[]).map(item=>[item.name,item.count]));
  const chips=(data.categories||[]).length?`<div class="radar-category-chips" aria-label="按创作分类筛选">
    <button class="${category?"ghost-button":"primary-button"}" data-category="">全部分类</button>
    ${data.categories.map(name=>`<button class="${category===name?"primary-button":"ghost-button"}" data-category="${esc(name)}">${esc(name)}${facetCount.has(name)?` <small>${facetCount.get(name)}</small>`:""}</button>`).join("")}
  </div>`:"";
  const sort=(tab==="hot"||tab==="rising")?`<div class="radar-sort"><button class="${tab==="hot"?"primary-button":"ghost-button"}" data-hot-sort="hot">最热</button><button class="${tab==="rising"?"primary-button":"ghost-button"}" data-hot-sort="rising">升温最快</button></div>`:"";
  const viewSwitch=tab==="events"?`<div class="radar-event-view-switch"><button type="button" class="${eventView==="grouped"?"primary-button":"ghost-button"}" data-event-view="grouped">按维度分组</button><button type="button" class="${eventView==="all"?"primary-button":"ghost-button"}" data-event-view="all">全部事件</button></div>`:"";
  const dims=dimensionPanel(data,tab);
  return `${(chips||sort||viewSwitch)?`<div class="radar-filters">${chips}${sort}${viewSwitch}</div>`:""}${dims}`;
}

export default async function renderRadar(externalRoute){
  const snapshot=location.hash.slice(0,3000).match(/^#radar\/review\/([0-9,;]+)$/);
  const review=snapshot?snapshot[1].split(";").slice(0,100).map(s=>({ids:[...new Set(s.split(",").map(Number))]})):[];
  if(review.length)mode="events";else hashMode(Boolean(externalRoute));
  const current=++version;
  clearTimeout(timer);
  const query=new URLSearchParams({mode,page:String(page)});
  if(category)query.set("category",category);
  if(dimensionFilter.dimension&&dimensionFilter.value){query.set("dimension",dimensionFilter.dimension);query.set("value",dimensionFilter.value);}
  if(mode==="events"){query.set("groupBy",dimensionTab);if(eventView==="grouped")query.set("grouped","1");}
  let data=await request(`/api/radar/items?${query.toString()}`);
  if(current!==version)return;
  if(!review&&data.total===undefined&&["recommend","following","rising"].includes(mode)){mode="hot";page=0;return renderRadar();}
  if(review.length||((mode==="hot"||mode==="events")&&data.total===undefined))data=await localEvents(data,mode,page,review);
  if(current!==version)return;
  legacy=!review.length&&!!data.legacy;
  queueNotice=queueMessage(data.queue);
  currentData=data;
  if(!data.items.length&&page){page--;return renderRadar();}
  const groupedTimeline=mode==="events"&&eventView==="grouped"&&data.grouped;
  const groupedEvents=groupedTimeline?[...data.grouped.groups.flatMap(group=>group.events),...data.grouped.otherEvents]:[];
  visible=groupedTimeline?groupedEvents:data.items;
  const grouped=["recommend","hot","rising","events","following"].includes(mode);
  const tab=currentTab();
  const activeSources=(data.sources||[]).filter(s=>s.fetchable&&["auto","heat"].includes(s.mode));
  const nextAuto=activeSources.map(s=>s.due).filter(t=>t&&t>Date.now()).sort((a,b)=>a-b)[0];
  const highest=data.items?.[0];
  const currentBatch=state.overview?.latest||null;
  const quickPickable=["recommend","hot","rising","following"].includes(mode);
  const quickAvailable=visible.some(event=>event?.items?.length)||page>0;
  root.innerHTML=`
    <header class="radar-hero">
      <div class="radar-hero-copy">
        <h2>先看值不值得写，再决定写什么。</h2>
        <p>持续收素材，按事件聚在一起；热度和创作价值分开看，最后只把想写的那一个带进创作。</p>
      </div>
      <div class="radar-hero-stats">
        <div><span>自动采集</span><strong>${activeSources.length}</strong><small>${nextAuto?`最近到期 ${time(nextAuto)}`:"可到采集设置开启"}</small></div>
        <div><span>多篇事件</span><strong>${data.merged??"—"}</strong><small>${data.valueCount!=null?`${data.valueCount} 个已评价值`:"先更新推荐"}</small></div>
        <div><span>关注进展</span><strong>${data.progressCount??0}</strong><small>${data.followCount??0} 个关注事件</small></div>
      </div>
    </header>
    <nav class="radar-tabs workspace-tablist" aria-label="热点雷达视图">
      ${Object.entries(tabs).map(([key,label])=>{
        const active=tab===key;
        const badge=key==="basket"?` · ${data.count||0}`:key==="following"&&data.progressCount?` · ${data.progressCount}`:"";
        return `<button data-tab="${key}" aria-pressed="${active}">${label}${badge}</button>`;
      }).join("")}
    </nav>
    <div class="radar-toolbar">
      ${currentBatch?`<button class="ghost-button radar-continue-batch" data-continue-batch="${esc(currentBatch.id)}" title="继续当前创作记录：${esc(currentBatch.title||"")}">继续当前创作记录 →</button>`:""}
      <button class="text-button" data-reload>刷新列表</button>
      <button class="text-button" data-go="sources">采集源与雷达设置 →</button>
      <button class="ghost-button" data-curated-basket ${data.count?"":"disabled"}>建立创作记录 · ${data.count||0}</button>
      <button class="primary-button" data-create ${data.count?"":"disabled"}>建立突发快评/图文 · ${data.count||0}</button>
    </div>
    ${quickPickable&&quickAvailable?`<div class="radar-quick-pick" role="group" aria-label="快捷选择榜单事件创建创作记录">
      <span class="radar-quick-pick-copy"><b>快捷创作</b><small>按当前列表顺序选择前几个事件，包含各自全部素材</small></span>
      <details class="radar-quick-menu"><summary>选择批量范围</summary><span class="radar-quick-pick-actions">${[5,10,15].map(count=>`<button type="button" class="ghost-button" data-quick-curated="${count}">前 ${count} 个事件</button>`).join("")}</span></details>
    </div>`:""}
    ${activityNotice()}
    ${legacy?'<p class="radar-legacy-note">当前服务仍是旧版本：新推荐、关注和角色评分暂不可用，页面先按单条素材展示。重启或更新后会使用服务端归组。</p>':""}
    ${grouped?`<details class="radar-context-details" ${contextOpen?"open":""}>
      <summary class="radar-context-summary">
        <span class="radar-context-summary-title"><b>列表口径与统计</b></span>
        <span class="radar-context-summary-meta"><span>${mode==="recommend"?`${data.recommendedCount??data.total??0} 个值得推荐 · ${data.valueCount??0} 个已有创作价值`:`${data.valueCount??0} 个事件已有创作价值`}${data.totalValueCandidates?` · ${data.totalValueCandidates} 个候选`:""}</span><small>${data.judged?`上次归组 ${time(data.judged)} · ${data.analyzed||0} 条参与`:"尚未进行语义归组"}</small></span>
        <span class="radar-context-toggle"><span class="radar-context-pulse" aria-hidden="true"></span><span data-context-toggle-copy>${contextOpen?"收起":"展开说明"}</span><i aria-hidden="true">⌄</i></span>
      </summary>
      <section class="radar-context"><div>${legacy?"当前服务尚未加载语义归组，暂按单条素材展示。":summary(data,mode)}</div>
      <div class="radar-context-actions"><span>${legacy?"旧服务兼容":`最多读取最新 2,000 条${data.catalog?` · 近期标签 ${data.catalog.tagged||0} · 事件卡 ${data.catalog.cards||0}`:""}`}</span></div></section>
    </details>
      ${legacy?"":groupHeader(data,mode)}`:""}
    <div class="radar-list ${groupedTimeline?"radar-grouped-list":grouped?"panel radar-news-list":"panel"}">${groupedTimeline?groupedTimelineHtml(data.grouped):(data.items.length?(grouped?data.items.map((item,index)=>compactNewsEvent(item,index,{showSources:["hot","rising","recommend","events"].includes(mode)})).join(""):data.items.map(i=>itemRow(i)).join("")):emptyState(data))}</div>
    ${groupedTimeline?"":`<div class="radar-toolbar radar-pager">
      <button class="ghost-button" data-page="-1" ${page?"":"disabled"}>上一页</button><span>第 ${page+1} 页</span>
      <button class="ghost-button" data-page="1" ${data.more?"":"disabled"}>下一页</button>
      ${highest&&mode==="recommend"?`<small>优先展示推荐分最高的事件；不代表事实已经核实。</small>`:""}
    </div>`}`;
  timer=setTimeout(()=>{
    if(root.classList.contains("active")&&!root.contains(document.activeElement)&&!document.querySelector("dialog[open]"))
      renderRadar().catch(e=>toast(e.message,"error"));
    else if(root.classList.contains("active"))timer=setTimeout(()=>renderRadar().catch(e=>toast(e.message,"error")),legacy?30000:2000);
  },legacy?60000:data.queue?.active?1500:3000);
}

function fillBreaking({title,items,note,eventIds=[],itemIds=[]}){
  openBreakingBatch();
  const fields=document.querySelector("#breaking-batch-form").elements;
  fields.title.value=title;
  fields.urls.value=items.map(i=>i.url).join("\n");
  fields.note.value=note;
  fields.radarLink.value=JSON.stringify({eventIds:eventIds.map(String),itemIds:itemIds.map(Number).filter(Number.isSafeInteger)});
  syncBreakingDirections({applyDefaults:true});
}

async function loadBasketSelection(){
  const items=[],topics=[];
  for(let n=0;;n++){
    const result=await request("/api/radar/items?mode=basket&page="+n);
    items.push(...result.items);if(n===0&&result.topics)topics.push(...result.topics);
    if(!result.more)break;
  }
  return {items,topics};
}

function curatedEventRow(event){
  return {
    title:event.eventCard?.conclusion||event.title,
    category:event.tags?.category||event.value?.category||"",
    materials:event.items?.length||0,
  };
}

async function compose(){
  const {items,topics}=await loadBasketSelection();
  if(!items.length)return toast("选题篮为空");
  const note=[
    ...topics.map(t=>`选题：${t.title}${t.thesis?`\n命题：${t.thesis}`:""}${t.angle?`\n角度：${t.angle}`:""}`),
    ...items.map(i=>`${(i.origins||[]).map(x=>x.label).filter(Boolean).join(" · ")||i.sources||""} · ${i.title}`),
  ].join("\n");
  fillBreaking({title:topics[0]?.title||items[0].title,items,note,eventIds:topics.map(t=>t.eventId),itemIds:items.map(i=>i.id)});
}

async function composeCurated(){
  const {items,topics}=await loadBasketSelection();
  if(!items.length)return toast("选题篮为空");
  await openCuratedBatch({
    title:topics[0]?.title||items[0].title,
    summary:`已选 ${items.length} 条素材${topics.length?` · ${topics.length} 个选题`:""}。全部素材将进入常规创作记录深研，不再做 Top-K 筛选。`,
    radarLink:{itemIds:items.map(i=>i.id),topicIds:topics.map(t=>t.id).filter(Number.isSafeInteger)},
    selection:{
      context:"来自选题篮",
      counts:[{value:items.length,label:"条素材"},...(topics.length?[{value:topics.length,label:"个选题"}]:[])],
      items:[
        ...topics.map(topic=>({title:topic.title,meta:"已选选题"})),
        ...items.map(item=>({title:item.title,meta:(item.origins||[]).map(origin=>origin.label).filter(Boolean).slice(0,2).join(" / ")||item.sources||""})),
      ],
    },
  });
}

async function composeCuratedFromEvent(event){
  if(!event||!event.items?.length)return toast("这个事件没有可用素材");
  const topic=event.topics?.find(t=>t.selected)||event.topics?.[0];
  await openCuratedBatch({
    title:topic?.title||event.eventCard?.conclusion||event.title,
    summary:`1 个事件 · ${event.items.length} 条素材${topic?` · 选题「${topic.title}」`:""}。全部素材将进入常规创作记录深研，不再做 Top-K 筛选。`,
    radarLink:{eventIds:[String(event.id)]},
    selection:{
      context:"来自热点雷达 · 事件",
      eventCount:1,
      counts:[{value:1,label:"个事件"},{value:event.items.length,label:"条素材"}],
      items:[curatedEventRow(event)],
    },
  });
}

async function composeCuratedFromTopic(topicId,eventId){
  const event=visible.find(item=>String(item.id)===String(eventId));
  const topic=event?.topics?.find(item=>Number(item.id)===Number(topicId));
  if(!event||!topic)return toast("选题已变化，请刷新列表后重试", "error");
  await openCuratedBatch({
    title:topic.title,
    summary:`1 个选题「${topic.title}」及其对应素材将进入常规创作记录深研，不再做 Top-K 筛选。`,
    radarLink:{topicIds:[Number(topicId)]},
    selection:{
      context:"来自热点雷达 · 选题",
      counts:[{value:1,label:"个选题"}],
      items:[{title:topic.title,meta:"按该选题对应素材导入"}],
    },
  });
}

async function composeCuratedFromRanking(count){
  const requested=Math.min(Math.max(Number(count)||0,1),50);
  let pool=page===0?visible:[];
  if(page!==0){
    const query=new URLSearchParams({mode,page:"0"});
    if(category)query.set("category",category);
    const data=await request(`/api/radar/items?${query.toString()}`);
    pool=data.items||[];
  }
  if(mode==="following"){
    let next=1;
    let more=page!==0||currentData?.more;
    while(pool.filter(event=>event?.id&&event.items?.length).length<requested&&more){
      const query=new URLSearchParams({mode,page:String(next++)});
      if(category)query.set("category",category);
      const result=await request(`/api/radar/items?${query}`);
      if(!(result.items||[]).length)break;
      pool.push(...result.items);
      more=result.more;
    }
  }
  const picked=(pool||[]).filter(event=>event?.id&&event.items?.length).slice(0,requested);
  if(!picked.length)return toast("当前榜单没有可用于创作记录的事件");
  const materials=picked.reduce((sum,event)=>sum+(event.items?.length||0),0);
  await openCuratedBatch({
    title:`${mode==="following"?"关注前":"榜单前"} ${picked.length} 个事件`,
    summary:`已从当前列表选择前 ${picked.length} 个事件 · ${materials} 条素材，全部进入常规创作记录深研（不做 Top-K 筛选）：\n${picked.map((event,index)=>`${index+1}. ${event.eventCard?.conclusion||event.title}`).join("\n")}${picked.length<requested?"\n当前列表可用事件不足，已选择全部。":""}`,
    radarLink:{eventIds:picked.map(event=>String(event.id))},
    selection:{
      context:`${mode==="following"?"关注列表":"当前榜单"} · 前 ${picked.length} 个事件`,
      eventCount:picked.length,
      counts:[{value:picked.length,label:"个事件"},{value:materials,label:"条素材"}],
      items:picked.map(curatedEventRow),
      note:picked.length<requested?"当前列表可用事件不足，已选择全部。":"",
    },
  });
}

async function composeCuratedFromGroup(dimension,value,limit){
  const def=dimensionDefs[dimension];
  if(!def||!value)return;
  let events=[];
  if(currentData?.grouped?.dimension===dimension){
    const group=(currentData.grouped.groups||[]).find(item=>item.value===value);
    if(group)events=group.events||[];
  }
  if(!events.length)events=(currentData?.items||[]).filter(event=>(event.tags?.[def.tagKey]||[]).includes(value));
  const pool=events.filter(event=>event?.id);
  if(!pool.length)return toast(`当前${def.label}分组没有可用于创作记录的事件`);
  const requested=limit==="all"?pool.length:Math.min(Math.max(Number(limit)||0,1),pool.length);
  const picked=pool.slice(0,requested);
  const materials=picked.reduce((sum,event)=>sum+(event.items?.length||0),0);
  const all=limit==="all"||picked.length>=pool.length;
  const scope=all?`全部 ${pool.length} 个事件`:`前 ${picked.length} 个事件（共 ${pool.length} 个）`;
  await openCuratedBatch({
    title:`${def.label} · ${value} · ${all?`全部 ${pool.length} 个事件`:`前 ${picked.length} 个事件`}`,
    summary:`已从事件全景选择${def.label}「${value}」：${scope} · ${materials} 条素材，全部进入常规创作记录深研（不做 Top-K 筛选）：\n${picked.map((event,index)=>`${index+1}. ${event.title}`).join("\n")}`,
    radarLink:{eventIds:picked.map(event=>String(event.id))},
    selection:{
      context:`事件全景 · ${def.label}「${value}」`,
      eventCount:picked.length,
      counts:[{value:picked.length,label:"个事件"},{value:materials,label:"条素材"}],
      items:picked.map(curatedEventRow),
      note:all?"":`共 ${pool.length} 个事件，本次带入前 ${picked.length} 个。`,
    },
  });
}

function startFromEvent(event,followUp=false){
  const items=followUp&&event.newItems?.length?event.newItems:event.items;
  if(!items.length)return toast("这个事件没有可用素材");
  const topic=event.topics?.find(t=>t.selected)||event.topics?.[0];
  const note=[topic?`选题：${topic.title}${topic.thesis?`\n命题：${topic.thesis}`:""}${topic.angle?`\n角度：${topic.angle}`:""}`:"",`雷达事件：${event.title}`,...items.map(i=>`${(i.origins||[]).map(x=>x.label).filter(Boolean).join(" · ")||""} · ${i.title}`)].filter(Boolean).join("\n");
  fillBreaking({title:followUp?`跟进｜${topic?.title||event.title}`:topic?.title||event.title,items,note,eventIds:[String(event.id)],itemIds:items.map(i=>i.id)});
}

async function perform(control,action,{refresh=true}={}){
  const token=Symbol("radar-operation");
  if(control){control.disabled=true;control.setAttribute("aria-busy","true");}
  try{await action(token);}
  catch(e){toast(e.message,"error");}
  finally{
    activities.delete(token);setActivity();
    if(control&&control.isConnected){control.disabled=false;control.removeAttribute("aria-busy");}
  }
  if(refresh&&root.classList.contains("active")){
    await renderRadar().catch(e=>toast(e.message,"error"));
    refreshEventDrawer();
  }
}

function handleRadarChange(e){
  const el=e.target;
  if(el.matches("[data-item-role]")){perform(el,()=>post("item-role",{id:Number(el.dataset.itemRole),role:el.value}));}
}
root.onchange=handleRadarChange;

async function handleRadarClick(e){
  const openTarget=e.target.closest("[data-open-event]");
  if(openTarget){e.preventDefault();openEventDrawer(openTarget.dataset.openEvent);return;}
  const b=e.target.closest("button");if(!b)return;
  const d=b.dataset;
  if(d.go)return;
  if(d.quickCurated){
    e.preventDefault();
    b.disabled=true;
    try{await composeCuratedFromRanking(d.quickCurated);}
    catch(error){toast(error.message,"error");}
    finally{if(b.isConnected)b.disabled=false;}
    return;
  }
  if(d.quickGroupDimension){
    e.preventDefault();
    b.disabled=true;
    try{await composeCuratedFromGroup(d.quickGroupDimension,d.quickGroupValue,d.quickGroupLimit);}
    catch(error){toast(error.message,"error");}
    finally{if(b.isConnected)b.disabled=false;}
    return;
  }
  if(d.continueBatch){e.preventDefault();try{await openBatch(d.continueBatch);}catch(error){toast(error.message,"error");}return;}
  if(d.drawerJump){
    e.preventDefault();
    const target=eventDrawer?.querySelector(`[data-drawer-section="${d.drawerJump}"]`);
    if(target){
      eventDrawer.querySelectorAll("[data-drawer-jump]").forEach(btn=>btn.classList.toggle("is-active",btn===b));
      target.scrollIntoView({behavior:"smooth",block:"start"});
    }
    return;
  }
  if(d.openBatch){e.preventDefault();try{await openBatch(d.openBatch);}catch(error){toast(error.message,"error");}return;}
  const curatedBasket="curatedBasket" in d;
  if(curatedBasket||d.curatedEvent||d.curatedTopic){
    e.preventDefault();
    try{
      if(curatedBasket)await composeCurated();
      else if(d.curatedTopic)await composeCuratedFromTopic(d.curatedTopic,d.curatedEvent);
      else await composeCuratedFromEvent(visible.find(item=>String(item.id)===String(d.curatedEvent)));
    }catch(error){toast(error.message,"error");}
    return;
  }
  if(d.pickEvent){
    await perform(b,async()=>{
      const result=await post("event-pick",{eventId:d.pickEvent,picked:d.picked!=="1"});
      toast(result.topicError ? `素材已选入，选题拆解失败：${result.topicError}` :
        `已${d.picked==="1"?"移出":"选入"} ${result.count||0} 条素材${result.topicCount ? ` · ${result.topicCount} 个选题` : ""}`, result.topicError ? "error" : undefined);
    });return;
  }
  await perform(b,async token=>{
    if(d.tab){
      mode=d.tab;page=0;category="";dimensionFilter={dimension:"",value:""};history.replaceState(null,"","#radar/"+mode);
    }
    if(d.page)page+=Number(d.page);
    if(d.category!==undefined){category=d.category;dimensionFilter={dimension:"",value:""};page=0;}
    if(d.dimensionTab){dimensionTab=d.dimensionTab;dimensionFilter={dimension:"",value:""};page=0;}
    if(d.dimensionValue!==undefined){
      const value=d.dimensionValue;
      const same=dimensionFilter.dimension===dimensionTab&&dimensionFilter.value===value;
      dimensionFilter=same?{dimension:"",value:""}:{dimension:dimensionTab,value};page=0;
    }
    if(d.dimensionClear!==undefined){dimensionFilter={dimension:"",value:""};page=0;}
    if(d.eventView){eventView=d.eventView;page=0;}
    if(d.hotSort){mode=d.hotSort;page=0;history.replaceState(null,"","#radar/"+mode);}
    if(d.pick)await post("pick",{id:Number(d.pick),picked:b.getAttribute("aria-pressed")!=="true"});
    if("reload" in d)await request(`/api/radar/items?mode=${encodeURIComponent(mode)}&page=${page}${category?`&category=${encodeURIComponent(category)}`:""}`);
    if(d.queueRetry){
      const result=await post(d.queueRetry);
      toast(result.deduplicated?"任务已在队列中，无需重复提交":"已重新入队，后台会继续处理并自动刷新");
    }
    if("create" in d)await compose();
    if(d.follow){
      const follow=d.follow==="1";
      await post("follow",{eventId:d.event,follow});
      toast(follow?"已关注事件；有新素材归入时会在这里提示":"已取消关注");
    }
    if(d.followSeen){await post("follow-seen",{eventId:d.followSeen});toast("已把当前素材标为已看");}
    if(d.saveCreativeNote){
      const content=b.closest("[data-creative-note-form]").querySelector("textarea").value;
      await post("creative-note",{eventId:d.saveCreativeNote,content});
      b.closest("[data-creative-note-form]").querySelector("textarea").defaultValue=content;
      toast("创作批注已保存");
    }
    if(d.feedback){
      const active=b.getAttribute("aria-pressed")==="true";
      await post("feedback",{eventId:d.event,verdict:active?"clear":d.feedback});
      toast(active?"已清除反馈":"已记录反馈；后续推荐会参考你的选择");
    }
    if(d.enrich){
      setActivity(token,"正在抓取正文并检查事件卡变化…");
      const result=await post("enrich",{eventId:d.enrich});
      const status=result.cards?.failed?"事件卡更新失败，已保留上次结果":result.cards?.generated?"事件卡已更新":result.cards?.cached?"事件卡无变化":"事件卡未更新";
      toast(`抓取 ${result.fetched} 篇，复用 ${result.reused+result.cached} 篇，失败 ${result.failed} 篇。${result.limited?"已达到配置的抓取预算，可调整 radarEnrich 配置。":""}${status}`,result.cards?.failed?"error":"success");
    }
    if(d.topics){
      setActivity(token,"正在把事件拆解为可创作的选题…");
      b.textContent="正在拆解选题…";
      const result=await post("topics",{eventId:d.topics});
      toast(`已生成 ${result.topics.length} 个选题`);
    }
    if(d.topicSelect)await post("topic-select",{id:Number(d.topicSelect),selected:d.selected!=="1"});
    if(d.startEvent){
      const event=visible.find(x=>String(x.id)===d.startEvent);
      if(event)startFromEvent(event,false);else toast("事件已变化，请刷新列表", "error");
    }
    if(d.followUp){
      const event=visible.find(x=>String(x.id)===d.followUp);
      if(event)startFromEvent(event,true);else toast("事件已变化，请刷新列表","error");
    }
  },{refresh:!(d.startEvent||d.followUp)});
}

root.onclick=handleRadarClick;
root.addEventListener("toggle",(event)=>{
  const details=event.target;
  if(!details?.matches?.(".radar-context-details"))return;
  contextOpen=details.open;
  const copy=details.querySelector("[data-context-toggle-copy]");
  if(copy)copy.textContent=contextOpen?"收起":"展开说明";
},true);
if(eventDrawer){
  eventDrawer.onclick=e=>{
    if(e.target===eventDrawer||e.target.closest("[data-close-event-drawer]")){e.preventDefault();closeEventDrawer();return;}
    handleRadarClick(e);
  };
  eventDrawer.onchange=handleRadarChange;
  eventDrawer.addEventListener("close",()=>{drawerEventId="";});
  eventDrawer.addEventListener("keydown",e=>{
    if(e.key!=="Enter"&&e.key!==" ")return;
    const target=e.target.closest("[data-open-event]");
    if(!target)return;
    e.preventDefault();openEventDrawer(target.dataset.openEvent);
  });
}
root.addEventListener("keydown",e=>{
  if(e.key!=="Enter"&&e.key!==" ")return;
  const target=e.target.closest?.("[data-open-event]");
  if(!target||target.closest("button"))return;
  e.preventDefault();openEventDrawer(target.dataset.openEvent);
});
