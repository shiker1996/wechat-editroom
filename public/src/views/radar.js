import {radarEvents} from "../core/radar-events.js";
import {request} from "../core/http.js";
import {escapeHtml as esc,toast} from "../core/ui.js";
import {openBreakingBatch} from "./batch-drawer.js";

const root=document.querySelector("#view-radar");
const tabs={hot:"热榜",events:"事件",latest:"近 24 小时发现",all:"全部素材",basket:"选题篮"};
const time=t=>t?new Date(t).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}):"尚未采集";
const post=(action,data)=>request("/api/radar/"+action,{method:"POST",body:JSON.stringify(data)});
let mode="hot",page=0,version=0,timer;

function sourceRow(s){
  return `<div class="radar-row">
    <div><strong>${esc(s.name)}</strong>
      <small>${time(s.checked)} · 新增 ${s.added||0} 条 ${s.minutes?" · 下次 "+(s.due>Date.now()?time(s.due):"等待调度"):""}
      ${s.error?" · "+esc(s.error):""}</small></div>
    <select aria-label="${esc(s.name)} 采集间隔" data-source="${esc(s.key)}">
      ${[0,5,15,30,60,120,240].map(n=>`<option value="${n}" ${s.minutes===n?"selected":""}>${n?"每 "+n+" 分钟":"仅手动"}</option>`).join("")}
    </select>
    <button class="ghost-button" data-refresh="${esc(s.key)}" ${s.busy?"disabled":""}>${s.busy?"采集中":"立即采集"}</button>
  </div>`;
}

function itemRow(i){
  return `<article class="radar-row">
    <div><small>${esc(i.sources)} · ${time(i.published||i.first_seen)}${i.published?" 发布":" 发现"}</small>
      <a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.title)} ↗</a>
      ${i.summary?`<p>${esc(i.summary.slice(0,250))}</p>`:""}
    </div>
    <button class="ghost-button" data-pick="${i.id}" aria-pressed="${!!i.picked}">${i.picked?"移出选题篮":"加入选题篮"}</button>
  </article>`;
}

function eventRow(event,index,opened){
  const signal=event.signal, fact=event.decision;
  const rank=page*50+index+1;
  const picked=event.items.filter(i=>i.picked).length;
  return `<details class="radar-event" data-event="${esc(event.id)}" ${opened.has(String(event.id))?"open":""}>
    <summary>
      <span class="radar-rank">${String(rank).padStart(2,"0")}</span>
      <span><strong>${fact?.roundup?"简报共同提及 · ":""}${esc(event.title)}</strong>
        <small>${time(event.time)} · ${event.items.length} 条素材 · ${event.platforms} 个平台
          ${signal?` · HN ${signal.points} 积分 / ${signal.comments} 评论`:""}
          ${picked?" · 已选 "+picked+" 条":""}</small></span>
      <span class="radar-score">热度 ${event.score}</span>
    </summary>
    ${fact?.why?`<p><strong>事件线索</strong>　${esc(fact.who)} · ${esc(fact.what)} · ${esc(fact.object)}</p><p><strong>归组依据</strong>　${esc(fact.why)}</p>`:""}
    ${fact?.relations?.length?`<p>关系判定 · ${fact.relations.filter(r=>r.ids.every(id=>event.items.some(i=>i.id===id))).map(r=>esc(r.ids.join(" ↔ ")+" "+(fact.roundup?"简报共同提及":({same:"同一事实",progress:"直接进展",discussion:"相关评论"}[r.kind]||"待核实")))).join("　")}</p>`:""}
    ${signal?`<p><a target="_blank" rel="noopener noreferrer" href="https://news.ycombinator.com/item?id=${encodeURIComponent(signal.story)}">查看 HN 讨论 ↗</a> · 互动数据采自 ${time(signal.updated)}</p>`:""}
    ${event.items.map(i=>`${fact?.evidence?.[i.id]?`<p>#${i.id} 原文依据 · ${esc(fact.evidence[i.id])}</p>`:""}${itemRow(i)}`).join("")}
  </details>`;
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
      const names=row.sources.replaceAll("Hacker News · 最新","radar:hn").split(" · ");
      rows.push({...row,origin_keys:JSON.stringify(names.map(name=>byName.get(name)||name))});
    }
    if(!result.more || result.items.some(i=>(i.published??i.first_seen)<cutoff))break;
  }
  const groups=radarEvents(rows,now,hot,review).filter(g=>!review.length||g.decision);
  return {...data,legacy:true,merged:groups.filter(g=>g.decision).length,total:groups.length,
    materials:review.length?new Set(groups.flatMap(g=>g.items.map(i=>i.id))).size:rows.length,
    items:groups.slice(offset*50,offset*50+50),more:groups.length>(offset+1)*50};
}

export default async function renderRadar(){
  const snapshot=location.hash.slice(0,3000).match(/^#radar\/review\/([0-9,;]+)$/);
  const review=snapshot?snapshot[1].split(";").slice(0,100).map(s=>({ids:[...new Set(s.split(",").map(Number))]})):[];
  if(review.length)mode="events";
  const current=++version;
  clearTimeout(timer);
  let data=await request(`/api/radar/items?mode=${mode}&page=${page}`);
  if(current!==version)return;
  if(review.length||((mode==="hot"||mode==="events") && data.total===undefined))data=await localEvents(data,mode,page,review);
  if(current!==version)return;
  if(!data.items.length && page){page--;return renderRadar();}
  const opened=new Set([...root.querySelectorAll("[data-event][open]")].map(el=>el.dataset.event));
  const grouped=mode==="hot"||mode==="events";
  const expanded=root.querySelector("details")?.open ?? !data.items.length;
  root.innerHTML=`
    <div class="radar-toolbar">
      ${Object.entries(tabs).map(([key,label])=>`<button class="${mode===key?"primary-button":"ghost-button"}" data-tab="${key}" aria-pressed="${mode===key}">${label}${key==="basket"?" · "+data.count:""}</button>`).join("")}
      <button class="text-button" data-reload>更新列表</button>
      <button class="primary-button" data-create ${data.count?"":"disabled"}>建立专题 · ${data.count}</button>
    </div>
    <details class="panel" ${expanded?"open":""}><summary>采集设置 · ${data.sources.filter(s=>s.minutes).length} 个自动来源</summary>
      <p>普通模式下，工作台运行时按间隔采集。可在采集源管理中添加直连 RSS 或 Reddit，Reddit 会调用浏览器。X 和公众号支持外部推送。</p>
      ${data.sources.map(sourceRow).join("")}
    </details>
    ${grouped?`<div class="radar-toolbar"><div>
      <strong>近 ${mode==="hot"?"72 小时":"7 天"} · ${data.merged||0} 个多篇事件 · ${data.materials} 条素材</strong>
      <p>${mode==="hot"?"按热度排序":"多篇事件优先"}，点击标题查看来源并选用。${review.length?"正在复核链接指定的分组，切换标签可返回实时列表。":data.legacy?"当前服务尚未加载语义归组，暂按单条素材展示。":"热度综合 HN 互动、平台和素材数。"}每 24 小时减半。最多分析最新 2,000 条。</p>
      ${data.legacy?"":`<small>${data.judged?"上次判定 "+time(data.judged)+" · "+data.analyzed+" 条":"尚未判定"}。近 7 天最新 250 条参与归组。模型仅提取新增或变更的素材事实，并判断未缓存的疑难关系。</small>`}
      </div>${data.legacy||data.judged===undefined?"":'<button class="primary-button" data-analyze>语义归组</button>'}${data.legacy?"":'<button class="ghost-button" data-refresh="radar:hn-front">采集 HN 热门讨论</button>'}</div>`:""}
    ${!review.length&&data.merged&&grouped?`<a href="#radar/review/${data.items.filter(e=>e.decision).map(e=>e.decision.ids.join(",")).join(";")}">单独复核本页多篇事件</a>`:""}
    <div class="panel">${data.items.map((item,i)=>grouped?eventRow(item,i,opened):itemRow(item)).join("")||`<p class="radar-empty">${mode==="basket"?"在素材旁点击「加入选题篮」，可将多条链接带入同一专题。":"暂无素材，展开采集设置，点击「立即采集」或启用自动采集。"}</p>`}</div>
    <div class="radar-toolbar">
      <button class="ghost-button" data-page="-1" ${page?"":"disabled"}>上一页</button> 第 ${page+1} 页
      <button class="ghost-button" data-page="1" ${data.more?"":"disabled"}>下一页</button>
    </div>`;
  timer=setTimeout(()=>{
    if(root.classList.contains("active")&&!root.contains(document.activeElement)&&!document.querySelector("dialog[open]"))
      renderRadar().catch(e=>toast(e.message,"error"));
    else if(root.classList.contains("active")) timer=setTimeout(()=>renderRadar().catch(e=>toast(e.message,"error")),30000);
  },60000);
}

async function compose(){
  const items=[];
  for(let n=0;;n++){
    const result=await request("/api/radar/items?mode=basket&page="+n);
    items.push(...result.items);
    if(!result.more)break;
  }
  if(!items.length)return toast("选题篮为空");
  openBreakingBatch();
  const fields=document.querySelector("#breaking-batch-form").elements;
  fields.title.value=items[0].title;
  fields.urls.value=items.map(i=>i.url).join("\n");
  fields.note.value=items.map(i=>i.sources+" · "+i.title).join("\n");
}

async function perform(control,action){
  control.disabled=true;
  try { await action(); }
  catch(e){toast(e.message,"error");}
  finally {control.disabled=false;}
  await renderRadar().catch(e=>toast(e.message,"error"));
}
root.onchange=e=>{
  const el=e.target;
  if(el.matches("[data-source]"))perform(el,()=>post("configure",{key:el.dataset.source,minutes:Number(el.value)}));
};
root.onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  perform(b,async()=>{
    const d=b.dataset;
    if(d.tab){
      if(location.hash.startsWith("#radar/review/"))history.replaceState(null,"","#radar");
      mode=d.tab;page=0;
    }
    if(d.page)page+=Number(d.page);
    if(d.pick)await post("pick",{id:Number(d.pick),picked:b.getAttribute("aria-pressed")!=="true"});
    if("analyze" in d){
      b.textContent="正在核对事件…";
      const result=await post("analyze",{});
      page=0;
      toast((result.cached?"复用上次判定，":`新打标 ${result.tagged} 条，仲裁 ${result.judgedPairs} 对，`)+result.count+" 个多篇事件");
    }
    if(d.refresh){
      b.textContent="采集中…";
      const result=await post("refresh",{key:d.refresh});
      toast("采集完成，新增 "+result.added+" 条素材");
    }
    if("create" in d)await compose();
  });
};
