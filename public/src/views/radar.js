import {radarEvents} from "../core/radar-events.js";
import {request} from "../core/http.js";
import {escapeHtml as esc,toast} from "../core/ui.js";
import {openBreakingBatch,openBatch} from "./batch-drawer.js";

const root=document.querySelector("#view-radar");
const tabs={recommend:"为我推荐",hot:"热榜",events:"事件",latest:"最新动态",all:"全部素材",following:"我的关注",basket:"选题篮"};
const routeModes=new Set([...Object.keys(tabs),"rising"]);
const roles={fact:"事实",heat:"热度",opinion:"观点",mixed:"混合"};
const roleClasses={fact:"radar-role-fact",heat:"radar-role-heat",opinion:"radar-role-opinion",mixed:"radar-role-mixed"};
const modes={auto:"自动发现",heat:"仅提供热度",manual:"手动采集",push:"外部推送"};
const dimensions={audienceFit:"账号受众",usefulness:"实用价值",informationGain:"新信息",differentiation:"差异化",evidenceAccess:"一手证据",historyNovelty:"历史新颖",formatFit:"形式适配"};
const time=t=>t?new Date(t).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}):"尚未采集";
const post=(action,data={})=>request("/api/radar/"+action,{method:"POST",body:JSON.stringify(data)});
let mode="recommend",page=0,category="",version=0,timer,legacy=false;
let visible=[];

function hashMode(){
  if(!location.hash.startsWith("#radar/review/")){
    const requested=location.hash.match(/^#radar\/([a-z-]+)$/)?.[1];
    if(requested&&routeModes.has(requested)){mode=requested;page=0;return;}
    if(location.hash==="#radar"){mode="recommend";page=0;category="";}
  }
}
function duration(ms){
  if(!ms)return "0 秒";
  return ms>=60000?`${(ms/60000).toFixed(1)} 分钟`:`${Math.max(1,Math.round(ms/1000))} 秒`;
}
function currentTab(){return mode==="rising"?"hot":mode;}
function modeHint(source){
  if(source.mode==="push")return "由外部工具推送，不主动抓取";
  if(source.mode==="manual")return "只在点击立即采集时运行";
  const evidence=source.runs7d?` · 近 7 天 ${source.runs7d} 次、平均新增 ${source.avgAdded7d} 条/次`:"";
  const cadence=`${source.adaptive?"按近 7 天产出自适应":"固定间隔"} · 约每 ${source.minutes} 分钟${evidence}`;
  const due=source.due>Date.now()?` · 下次 ${time(source.due)}`:source.checked?" · 等待调度":" · 等待首次采集";
  return cadence+due;
}

function sourceRow(s){
  const available=s.fetchable?["auto","heat","manual"]:["push"];
  const options=available.map(value=>`<option value="${value}" ${s.mode===value?"selected":""}>${modes[value]}</option>`).join("");
  return `<article class="radar-source" data-source-row="${esc(s.key)}">
    <div class="radar-source-id"><strong>${esc(s.name)}</strong>
      <small>${s.checked?time(s.checked)+" · ":"尚未采集"}新增 ${s.added||0} 条 · 读取 ${s.scanned||0} 条${s.duration_ms?` · 耗时 ${duration(s.duration_ms)}`:""}${s.error?" · "+esc(s.error):""}</small>
      <span class="radar-source-hint">${esc(modeHint(s))}</span>
    </div>
    <div class="radar-source-controls">
      <label>模式<select data-source-mode="${esc(s.key)}" aria-label="${esc(s.name)} 采集模式">${options}</select></label>
      <label>来源角色<select data-source-role="${esc(s.key)}" aria-label="${esc(s.name)} 来源角色">${Object.entries(roles).map(([value,label])=>`<option value="${value}" ${s.role===value?"selected":""}>${label}</option>`).join("")}</select></label>
      <button class="ghost-button" data-refresh="${esc(s.key)}" ${s.fetchable&&!s.busy?"":"disabled"}>${s.busy?"采集中":"立即采集"}</button>
    </div>
  </article>`;
}

function roleBadges(i){
  const origins=i.origins?.length?i.origins:[];return origins.map(origin=>`<span class="radar-role ${roleClasses[origin.role]||roleClasses.mixed}" title="${esc(origin.label||origin.source)}">${roles[origin.role]||"混合"}</span>`).join("");
}

function itemRow(i,compact=false){
  const sources=(i.origins||[]).map(origin=>origin.label).filter(Boolean).join(" · ")||i.sources||"未知来源";
  return `<article class="radar-material${compact?" radar-material-compact":""}" data-material="${i.id}">
    <div class="radar-material-copy">
      <div class="radar-material-meta"><span>${esc(sources)} · ${time(i.published||i.first_seen)}${i.published?" 发布":" 发现"}</span>${roleBadges(i)}</div>
      <a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.title)} ↗</a>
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

function trendMark(event){
  if(event.trend==="rising")return `<small class="radar-trend trend-up">↑ ${event.scoreDelta}</small>`;
  if(event.trend==="cooling")return `<small class="radar-trend trend-down">↓ ${Math.abs(event.scoreDelta)}</small>`;
  if(event.trend==="steady")return `<small class="radar-trend">较上次持平</small>`;
  return `<small class="radar-trend">首次记录</small>`;
}

function valuePanel(event){
  const value=event.value;if(!value)return "";
  return `<details class="radar-value-detail">
    <summary><span>${event.valueStale?"旧评分":"创作价值"} ${value.score}${event.valueStale?" · 待重评":""}</span><small>${esc(value.category||"未分类")} · ${esc(value.format||"文章或图文")}${event.feedbackAdjustment?` · 偏好校准 ${event.feedbackAdjustment>0?"+":""}${event.feedbackAdjustment}`:""}</small></summary>
    ${event.valueStale?'<p class="radar-value-stale">素材或来源角色已变化，这是上一次的评估。点击「重评创作价值」后才会更新。</p>':""}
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
      <button class="${topic.selected?"primary-button":"ghost-button"}" data-topic-select="${topic.id}" data-selected="${topic.selected?1:0}">${topic.selected?"已采用 · 移出":"采用这个选题"}</button>
    </article>`).join("")}
  </section>`;
}

function eventCard(event,index,opened){
  const signal=event.signal,fact=event.decision,value=event.value;
  const rank=page*50+index+1;
  const allPicked=event.items.length>0&&event.items.every(i=>!!i.picked);
  const counts=event.roleCounts||{};
  const roleSummary=Object.entries(counts).filter(([,n])=>n>0).map(([role,n])=>`${roles[role]} ${n}`).join(" · ");
  const pickedCount=event.items.filter(i=>i.picked).length;
  const progress=event.newProgress?`<div class="radar-progress"><strong>有 ${event.newItems.length} 条${event.progressKind==="progress"?"新进展":"新素材"}</strong><span>${event.newItems.map(i=>esc(i.title)).join("；")}</span><button class="text-button" data-follow-seen="${esc(event.id)}">标记已看</button></div>`:"";
  return `<article class="radar-event-card${event.newProgress?" has-progress":""}" data-event-card="${esc(event.id)}">
    <div class="radar-event-head">
      <span class="radar-rank">${String(rank).padStart(2,"0")}</span>
      <div class="radar-event-main">
        <div class="radar-badges">
          ${value&&!event.valueStale?`<span class="radar-suggestion">${esc(event.suggestion)}</span>`:`<span class="radar-suggestion radar-suggestion-pending">${esc(event.suggestion||"待评估")}</span>`}
          ${value?.category&&value.category!=="未分类"?`<span class="radar-chip">${esc(value.category)}</span>`:""}
          ${event.followed?`<span class="radar-chip radar-chip-followed">已关注</span>`:""}
          ${event.authored?`<span class="radar-chip radar-chip-authored">已创作</span>`:""}
          ${event.newProgress?`<span class="radar-chip radar-chip-progress">${event.progressKind==="progress"?"新进展":"新素材"}</span>`:""}
          ${pickedCount?`<span class="radar-chip radar-chip-selected">已选 ${pickedCount} 条</span>`:""}
        </div>
        <h3>${fact?.roundup?"简报共同提及 · ":""}${esc(event.title)}</h3>
        <div class="radar-event-meta"><span>${time(event.time)}</span><span>${event.items.length} 条素材</span><span>${event.platforms} 个平台</span>${roleSummary?`<span>${roleSummary}</span>`:""}${signal?`<span>HN ${signal.points} 积分 / ${signal.comments} 评论</span>`:""}</div>
      </div>
      <div class="radar-scoreboard">
        <div class="radar-heat"><span>热度</span><strong>${event.score}</strong>${trendMark(event)}</div>
        <div class="radar-value-score"><span>创作价值</span><strong>${value?value.score:"—"}</strong>${value&&!event.valueStale&&event.recommendScore!==value.score?`<small>推荐 ${event.recommendScore}</small>`:event.valueStale?`<small>待重评</small>`:value?`<small>${esc(value.format)}</small>`:`<small>待评估</small>`}</div>
      </div>
    </div>
    ${valuePanel(event)}
    ${progress}
    ${historyLine(event)}
    <div class="radar-event-actions">
      <button class="${event.followed?"ghost-button":"ghost-button"}" data-follow="${event.followed?0:1}" data-event="${esc(event.id)}" aria-pressed="${event.followed}">${event.followed?"取消关注":"关注事件"}</button>
      <button class="ghost-button" data-pick-event="${esc(event.id)}" data-picked="${allPicked?1:0}">${allPicked?"移出事件素材":"选用事件素材"}</button>
      <button class="ghost-button" data-topics="${esc(event.id)}">${event.topics?.length?"重新拆解选题":"拆解为创作选题"}</button>
      ${event.newProgress?`<button class="primary-button" data-follow-up="${esc(event.id)}">跟进新进展</button>`:""}
      <button class="${event.newProgress?"ghost-button":"primary-button"}" data-start-event="${esc(event.id)}">从事件开始创作</button>
      ${value&&!event.valueStale?`<span class="radar-feedback"><small>这条推荐</small><button class="ghost-button" data-feedback="useful" data-event="${esc(event.id)}" aria-pressed="${event.feedback?.verdict==="useful"}">值得写</button><button class="ghost-button" data-feedback="not_interested" data-event="${esc(event.id)}" aria-pressed="${event.feedback?.verdict==="not_interested"}">不感兴趣</button></span>`:""}
    </div>
    ${topicsPanel(event)}
    <details class="radar-evidence" data-event="${esc(event.id)}" ${opened.has(String(event.id))?"open":""}>
      <summary><span>证据与素材</span><small>${event.items.length} 条 · 展开核对来源、角色与原文依据</small></summary>
      <div class="radar-evidence-body">
        ${fact?.why?`<p class="radar-fact-line"><strong>归组依据</strong>　${esc(fact.why)}</p>`:""}
        ${fact?.relations?.length?`<p class="radar-fact-line"><strong>事件关系</strong>　${fact.relations.filter(r=>r.ids.every(id=>event.items.some(i=>i.id===id))).map(r=>esc(r.ids.join(" ↔ ")+" "+(fact.roundup?"简报共同提及":({same:"同一事实",progress:"直接进展",discussion:"相关评论"}[r.kind]||"待核实")))).join("　")}</p>`:""}
        ${signal?`<p class="radar-fact-line"><strong>热度来源</strong>　<a target="_blank" rel="noopener noreferrer" href="https://news.ycombinator.com/item?id=${encodeURIComponent(signal.story)}">查看 HN 讨论 ↗</a> · 互动数据采自 ${time(signal.updated)}</p>`:""}
        ${event.items.map(i=>`${fact?.evidence?.[i.id]?`<p class="radar-evidence-quote">#${i.id} 原文依据 · ${esc(fact.evidence[i.id])}</p>`:""}${itemRow(i,true)}`).join("")}
      </div>
    </details>
  </article>`;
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
  if(tab==="recommend")return `<strong>${data.valueCount||0} 个事件已有创作价值${data.totalValueCandidates?` · ${data.totalValueCandidates} 个候选`:""}</strong>
    <p>先看账号匹配、实用价值、新信息与历史重复，再参考热度。推荐顺序优先看创作价值；你的「值得写 / 不感兴趣」会微调顺序。</p>
    <small>${judged}${data.ai?` · 最近窗口模型调用 ${data.ai.usage?.day||0} 次`:""}。采集、浏览和定时刷新不会调用模型。</small>`;
  if(tab==="hot"||tab==="rising")return `<strong>近 72 小时 · ${data.merged||0} 个多篇事件 · ${data.materials||0} 条素材</strong>
    <p>${tab==="rising"?"按最近一次记录的热度增量排序，用来发现正在升温的事件。":"按热度排序：互动信号、事实/热度/观点来源角色和报道扩散共同计算，每 24 小时衰减一半。"}观点来源不会直接抬高热度。</p>
    <small>${judged}${data.judged?" · 新增素材后需再次点击更新。":"。先采集素材，再点击语义归组。"}</small>`;
  if(tab==="events")return `<strong>近 7 天 · ${data.merged||0} 个多篇事件 · ${data.materials||0} 条素材</strong>
    <p>同一事实、进展、相关评论和共同提及会按证据归组；「创作价值」独立于热度。点击事件展开素材与原文依据。</p>
    <small>${judged}。最多分析最新 250 条；事件 ID 仅在当前归组内稳定。</small>`;
  if(tab==="following")return `<strong>我的关注 · ${data.followCount||0} 个事件 · ${data.progressCount||0} 个有新进展</strong>
    <p>关注时记住当时的素材；之后同一事件新增素材，会在卡片顶部提示。关联到创作批次后，可直接打开创作档案或带着新进展继续创作。</p>
    <small>${judged}。新素材归入事件需要先更新语义归组。</small>`;
  if(tab==="latest")return `<strong>近 24 小时首次发现 · ${data.items.length} 条</strong><p>这里只看新发现的原始素材；是否属于同一事件，到「事件」或「热榜」里查看。</p>`;
  if(tab==="all")return `<strong>全部素材 · 持续保存、不随批次删除</strong><p>每条素材可查看来源角色，也可覆盖单条角色，再决定是否放入选题篮。</p>`;
  return `<strong>选题篮 · 已选 ${data.count||0} 条素材</strong><p>采用事件选题会把对应素材一起选入；建立专题后在原工作台继续研判、调研与写作。</p>`;
}

function emptyState(data){
  if(mode==="recommend")return `<div class="radar-empty"><span class="kicker">START WITH VALUE</span><h3>${data.judged?"还没有适合推荐的价值评分":"先把素材归到同一事件"}</h3><p>${data.judged?"点击更新推荐，会先复用已有归组，再按账号定位评估创作价值。":"点击更新推荐会执行一次语义归组与创作价值评估；只有点击这里时才会调用模型。"}</p><button class="primary-button" data-pipeline>更新推荐</button></div>`;
  if(mode==="following")return `<div class="radar-empty"><span class="kicker">FOLLOW THE STORY</span><h3>还没有关注事件</h3><p>在推荐、热榜或事件卡片上点「关注事件」。之后有新素材进入该事件时，会在这里提示。</p><button class="ghost-button" data-tab="recommend">去为我推荐</button></div>`;
  if(mode==="basket")return `<div class="radar-empty"><span class="kicker">TOPIC BASKET</span><h3>选题篮还是空的</h3><p>在事件卡片「选用事件素材」、采纳拆解出的选题，或在素材旁点「加入选题篮」，再回来建立专题。</p><button class="ghost-button" data-tab="recommend">去挑选事件</button></div>`;
  return `<div class="radar-empty"><span class="kicker">NO SIGNALS YET</span><h3>暂无素材</h3><p>展开上方采集设置，给一个来源选择自动模式或点击立即采集；外部工具也可直接推送到热点雷达。</p></div>`;
}

function groupHeader(data,tab){
  const chips=(data.categories||[]).length?`<div class="radar-category-chips" aria-label="按创作分类筛选">
    <button class="${category?"ghost-button":"primary-button"}" data-category="">全部分类</button>
    ${data.categories.map(name=>`<button class="${category===name?"primary-button":"ghost-button"}" data-category="${esc(name)}">${esc(name)}</button>`).join("")}
  </div>`:"";
  const sort=(tab==="hot"||tab==="rising")?`<div class="radar-sort"><button class="${tab==="hot"?"primary-button":"ghost-button"}" data-hot-sort="hot">最热</button><button class="${tab==="rising"?"primary-button":"ghost-button"}" data-hot-sort="rising">升温最快</button></div>`:"";
  return (chips||sort)?`<div class="radar-filters">${chips}${sort}</div>`:"";
}

export default async function renderRadar(){
  const snapshot=location.hash.slice(0,3000).match(/^#radar\/review\/([0-9,;]+)$/);
  const review=snapshot?snapshot[1].split(";").slice(0,100).map(s=>({ids:[...new Set(s.split(",").map(Number))]})):[];
  if(review.length)mode="events";else hashMode();
  const current=++version;
  clearTimeout(timer);
  let data=await request(`/api/radar/items?mode=${encodeURIComponent(mode)}&page=${page}${category?`&category=${encodeURIComponent(category)}`:""}`);
  if(current!==version)return;
  if(!review&&data.total===undefined&&["recommend","following","rising"].includes(mode)){mode="hot";page=0;return renderRadar();}
  if(review.length||((mode==="hot"||mode==="events")&&data.total===undefined))data=await localEvents(data,mode,page,review);
  if(current!==version)return;
  legacy=!review.length&&!!data.legacy;
  if(!data.items.length&&page){page--;return renderRadar();}
  visible=data.items;
  const opened=new Set([...root.querySelectorAll("[data-event][open]")].map(el=>el.dataset.event).filter(Boolean));
  const settingsOpen=root.querySelector(".radar-settings")?.open??false;
  const grouped=["recommend","hot","rising","events","following"].includes(mode);
  const tab=currentTab();
  const activeSources=(data.sources||[]).filter(s=>["auto","heat"].includes(s.mode));
  const nextAuto=activeSources.map(s=>s.due).filter(t=>t&&t>Date.now()).sort((a,b)=>a-b)[0];
  const highest=data.items?.[0];
  root.innerHTML=`
    <header class="radar-hero">
      <div class="radar-hero-copy"><span class="kicker">SIGNAL DESK / 发现台</span>
        <h2>先看值不值得写，<br>再决定写什么。</h2>
        <p>持续收素材，按事件聚在一起；热度和创作价值分开看，最后只把想写的那一个带进创作。</p>
      </div>
      <div class="radar-hero-stats">
        <div><span>自动采集</span><strong>${activeSources.length}</strong><small>${nextAuto?`最近到期 ${time(nextAuto)}`:"可到采集设置开启"}</small></div>
        <div><span>多篇事件</span><strong>${data.merged??"—"}</strong><small>${data.valueCount!=null?`${data.valueCount} 个已评价值`:"先更新推荐"}</small></div>
        <div><span>关注进展</span><strong>${data.progressCount??0}</strong><small>${data.followCount??0} 个关注事件</small></div>
      </div>
    </header>
    <nav class="radar-tabs" aria-label="热点雷达视图">
      ${Object.entries(tabs).map(([key,label])=>{
        const active=tab===key;
        const badge=key==="basket"?` · ${data.count||0}`:key==="following"&&data.progressCount?` · ${data.progressCount}`:"";
        return `<button class="${active?"primary-button":"ghost-button"}" data-tab="${key}" aria-pressed="${active}">${label}${badge}</button>`;
      }).join("")}
    </nav>
    <div class="radar-toolbar">
      <button class="text-button" data-reload>刷新列表</button>
      ${grouped?`<button class="ghost-button" data-analyze>${data.judged?"更新语义归组":"语义归组"}</button>
      <button class="ghost-button" data-evaluate ${data.materials>0?"":"disabled"}>${mode==="recommend"?"重评创作价值":"评估创作价值"}</button>`:""}
      <button class="primary-button" data-create ${data.count?"":"disabled"}>建立专题 · ${data.count||0}</button>
    </div>
    ${legacy?'<p class="radar-legacy-note">当前服务仍是旧版本：新推荐、关注和角色评分暂不可用，页面先按单条素材展示。重启或更新后会使用服务端归组。</p>':""}
    <details class="panel radar-settings" ${settingsOpen?"open":""}><summary>采集设置 · ${data.sources.length} 个来源<span>模式、角色与最近一次结果</span></summary>
      <p class="radar-settings-intro">自动发现和仅提供热度会由工作台每分钟检查到期来源，并根据近 7 天新增产出每天调整间隔。外部推送与原有批次采集不受影响。</p>
      <div class="radar-source-list">${data.sources.map(sourceRow).join("")}</div>
    </details>
    ${grouped?`<section class="radar-context"><div>${legacy?"当前服务尚未加载语义归组，暂按单条素材展示。":summary(data,tab)}</div>
      <div class="radar-context-actions"><span class="radar-context-pulse"></span><span>${legacy?"旧服务兼容":"最多读取最新 2,000 条"}</span></div></section>
      ${legacy?"":groupHeader(data,tab)}`:""}
    <div class="radar-list panel">${data.items.length?(grouped?data.items.map((item,index)=>eventCard(item,index,opened)).join(""):data.items.map(i=>itemRow(i)).join("")):emptyState(data)}</div>
    <div class="radar-toolbar radar-pager">
      <button class="ghost-button" data-page="-1" ${page?"":"disabled"}>上一页</button><span>第 ${page+1} 页</span>
      <button class="ghost-button" data-page="1" ${data.more?"":"disabled"}>下一页</button>
      ${highest&&mode==="recommend"?`<small>优先展示推荐分最高的事件；不代表事实已经核实。</small>`:""}
    </div>`;
  timer=setTimeout(()=>{
    if(root.classList.contains("active")&&!root.contains(document.activeElement)&&!document.querySelector("dialog[open]"))
      renderRadar().catch(e=>toast(e.message,"error"));
    else if(root.classList.contains("active"))timer=setTimeout(()=>renderRadar().catch(e=>toast(e.message,"error")),30000);
  },60000);
}

function fillBreaking({title,items,note,eventIds=[],itemIds=[]}){
  openBreakingBatch();
  const fields=document.querySelector("#breaking-batch-form").elements;
  fields.title.value=title;
  fields.urls.value=items.map(i=>i.url).join("\n");
  fields.note.value=note;
  fields.radarLink.value=JSON.stringify({eventIds:eventIds.map(String),itemIds:itemIds.map(Number).filter(Number.isSafeInteger)});
}

async function compose(){
  const items=[],topics=[];
  for(let n=0;;n++){
    const result=await request("/api/radar/items?mode=basket&page="+n);
    items.push(...result.items);if(result.topics)topics.push(...result.topics);
    if(!result.more)break;
  }
  if(!items.length)return toast("选题篮为空");
  const note=[
    ...topics.map(t=>`选题：${t.title}${t.thesis?`\n命题：${t.thesis}`:""}${t.angle?`\n角度：${t.angle}`:""}`),
    ...items.map(i=>`${(i.origins||[]).map(x=>x.label).filter(Boolean).join(" · ")||i.sources||""} · ${i.title}`),
  ].join("\n");
  fillBreaking({title:topics[0]?.title||items[0].title,items,note,eventIds:topics.map(t=>t.eventId),itemIds:items.map(i=>i.id)});
}

function startFromEvent(event,followUp=false){
  const items=followUp&&event.newItems?.length?event.newItems:event.items;
  if(!items.length)return toast("这个事件没有可用素材");
  const topic=event.topics?.find(t=>t.selected)||event.topics?.[0];
  const note=[topic?`选题：${topic.title}${topic.thesis?`\n命题：${topic.thesis}`:""}${topic.angle?`\n角度：${topic.angle}`:""}`:"",`雷达事件：${event.title}`,...items.map(i=>`${(i.origins||[]).map(x=>x.label).filter(Boolean).join(" · ")||""} · ${i.title}`)].filter(Boolean).join("\n");
  fillBreaking({title:followUp?`跟进｜${topic?.title||event.title}`:topic?.title||event.title,items,note,eventIds:[String(event.id)],itemIds:items.map(i=>i.id)});
}

async function perform(control,action,{refresh=true}={}){
  if(control)control.disabled=true;
  try{await action();}
  catch(e){toast(e.message,"error");}
  finally{if(control&&control.isConnected)control.disabled=false;}
  if(refresh&&root.classList.contains("active"))await renderRadar().catch(e=>toast(e.message,"error"));
}

root.onchange=e=>{
  const el=e.target;
  if(el.matches("[data-source-mode]")){const key=el.dataset.sourceMode;const modeValue=el.value;perform(el.parentElement?.querySelector("button")||el,()=>post("configure",{key,mode:modeValue}));}
  else if(el.matches("[data-source-role]")){const key=el.dataset.sourceRole;const role=el.value;perform(el,()=>post("configure",{key,role}));}
  else if(el.matches("[data-item-role]")){perform(el,()=>post("item-role",{id:Number(el.dataset.itemRole),role:el.value}));}
};

root.onclick=async e=>{
  const b=e.target.closest("button");if(!b)return;
  const d=b.dataset;
  if(d.openBatch){e.preventDefault();try{await openBatch(d.openBatch);}catch(error){toast(error.message,"error");}return;}
  if(d.pickEvent){
    await perform(b,async()=>{
      const result=await post("event-pick",{eventId:d.pickEvent,picked:d.picked!=="1"});
      toast(`已${d.picked==="1"?"移出":"选入"} ${result.count||0} 条素材`);
    });return;
  }
  await perform(b,async()=>{
    if(d.tab){
      mode=d.tab;page=0;category="";history.replaceState(null,"","#radar/"+mode);
    }
    if(d.page)page+=Number(d.page);
    if(d.category!==undefined){category=d.category;page=0;}
    if(d.hotSort){mode=d.hotSort;page=0;history.replaceState(null,"","#radar/"+mode);}
    if(d.pick)await post("pick",{id:Number(d.pick),picked:b.getAttribute("aria-pressed")!=="true"});
    if("reload" in d)await request(`/api/radar/items?mode=${encodeURIComponent(mode)}&page=${page}${category?`&category=${encodeURIComponent(category)}`:""}`);
    if("analyze" in d){
      b.textContent="正在核对事件…";
      const result=await post("analyze");page=0;
      toast(`${result.cached?"复用上次归组":`新打标 ${result.tagged} 条，仲裁 ${result.judgedPairs} 对`}，当前 ${result.count} 个多篇事件`);
    }
    if("pipeline" in d){
      b.textContent="正在归组与评估…";
      const grouped=await post("analyze");page=0;
      const scored=await post("evaluate");
      toast(`已归组 ${grouped.count} 个多篇事件，评估 ${scored.evaluated} 个事件${scored.cached?`，复用 ${scored.cached} 个评分`:""}`);
    }
    if("evaluate" in d){
      b.textContent="正在评估创作价值…";
      const result=await post("evaluate");page=0;category="";
      toast(`评估 ${result.evaluated} 个事件${result.cached?`，复用 ${result.cached} 个评分`:""}${result.pending>result.evaluated?`，还有 ${result.pending-result.evaluated} 个待下次评估`:""}`);
    }
    if(d.refresh){
      b.textContent="采集中…";
      const result=await post("refresh",{key:d.refresh});
      toast("采集完成，新增 "+result.added+" 条素材");
    }
    if("create" in d)await compose();
    if(d.follow){
      const follow=d.follow==="1";
      await post("follow",{eventId:d.event,follow});
      toast(follow?"已关注事件；有新素材归入时会在这里提示":"已取消关注");
    }
    if(d.followSeen){await post("follow-seen",{eventId:d.followSeen});toast("已把当前素材标为已看");}
    if(d.feedback){
      const active=b.getAttribute("aria-pressed")==="true";
      await post("feedback",{eventId:d.event,verdict:active?"clear":d.feedback});
      toast(active?"已清除反馈":"已记录反馈；后续推荐会参考你的选择");
    }
    if(d.topics){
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
};
