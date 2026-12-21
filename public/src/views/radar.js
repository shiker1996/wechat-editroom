import {request} from "../core/http.js";
import {escapeHtml as esc,toast} from "../core/ui.js";
import {openBreakingBatch} from "./batch-drawer.js";

const root=document.querySelector("#view-radar");
const tabs={latest:"近 24 小时发现",all:"全部素材",basket:"选题篮"};
const time=t=>t?new Date(t).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}):"尚未采集";
const post=(action,data)=>request("/api/radar/"+action,{method:"POST",body:JSON.stringify(data)});
let mode="latest",page=0,version=0,timer;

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

export default async function renderRadar(){
  const current=++version;
  clearTimeout(timer);
  const data=await request(`/api/radar/items?mode=${mode}&page=${page}`);
  if(current!==version)return;
  if(!data.items.length && page){page--;return renderRadar();}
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
    <div class="panel">${data.items.map(itemRow).join("")||`<p class="radar-empty">${mode==="basket"?"在素材旁点击「加入选题篮」，可将多条链接带入同一专题。":"暂无素材，展开采集设置，点击「立即采集」或启用自动采集。"}</p>`}</div>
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
    if(d.tab){mode=d.tab;page=0;}
    if(d.page)page+=Number(d.page);
    if(d.pick)await post("pick",{id:Number(d.pick),picked:b.getAttribute("aria-pressed")!=="true"});
    if(d.refresh){
      b.textContent="采集中…";
      const result=await post("refresh",{key:d.refresh});
      toast("新增 "+result.added+" 条素材");
    }
    if("create" in d)await compose();
  });
};
