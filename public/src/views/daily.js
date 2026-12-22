import { request } from "../core/http.js";
import { poll as pollTask } from "../core/poll.js";
import { JOB_POLL_INTERVAL_MS } from "../core/constants.js";
import { state } from "../core/state.js";
import { escapeHtml, providerOptions, toast, withLoading, confirmAction, formatTime } from "../core/ui.js";
import { loadStageSkillControls, selectedStageSkills } from "../core/skill-selection.js";
import { jobFailureMessage, jobRetryable } from "../core/job-recovery.js";
import { createSocialDeliveryView, socialDeliveryMarkup } from "../core/social-delivery-view.js";

let bound=false;
let dailyData=null;
let selectedEvents=new Map();
let dailyGenerating=false;
let dailyStage=1;
let rangeRequest=0;
let socialDeliveryView=null;
let socialDeliveryToken=0;
let selectedArchiveBatchId="";
let hasArticle=false;
let hasSocial=false;
let currentRange={from:null,to:null,preset:"24h",label:""};
let outputKind=readOutputKind();

function readOutputKind() {
  try { return localStorage.getItem("jianzi.daily-output-kind") === "social" ? "social" : "article"; } catch { return "article"; }
}

function saveOutputKind() {
  try { localStorage.setItem("jianzi.daily-output-kind", outputKind); } catch {}
}

function hasResults() {
  return hasArticle || hasSocial;
}

function syncResultVisibility() {
  const tabs=document.getElementById("daily-result-tabs");
  const both=hasArticle&&hasSocial;
  if(tabs){
    tabs.hidden=!(both&&dailyStage===3);
    tabs.querySelectorAll("[data-daily-result-kind]").forEach((button)=>button.classList.toggle("active",button.dataset.dailyResultKind===outputKind));
  }
  const article=document.getElementById("daily-result");
  if(article)article.hidden=!(dailyStage===3&&hasArticle&&outputKind==="article");
  const social=document.getElementById("daily-social-result");
  if(social)social.hidden=!(dailyStage===3&&hasSocial&&outputKind==="social");
  const editor=document.getElementById("daily-open-editor");
  if(editor)editor.hidden=!(hasArticle&&outputKind==="article");
}

function setDailyStage(stage) {
  dailyStage=stage;
  document.querySelectorAll("[data-daily-stage-panel]").forEach((panel)=>{panel.hidden=Number(panel.dataset.dailyStagePanel)!==stage;});
  document.querySelectorAll("#daily-creation-steps [data-step]").forEach((item) => {
    const step=Number(item.dataset.step);
    item.classList.toggle("completed",step<stage||(stage===3&&hasResults()&&step===3));
    item.classList.toggle("active",step===stage);
  });
  syncResultVisibility();
}

function setOutputKind(kind,{persist=true}={}) {
  outputKind=kind==="social"?"social":"article";
  if(persist)saveOutputKind();
  document.querySelectorAll('input[name="daily-output-kind"]').forEach((input)=>{input.checked=input.value===outputKind;});
  const articleSkills=document.getElementById("daily-article-skills");
  if(articleSkills)articleSkills.hidden=outputKind==="social";
  const socialNote=document.getElementById("daily-social-note");
  if(socialNote)socialNote.hidden=outputKind!=="social";
  const generate=document.getElementById("generate-daily");
  if(generate)generate.textContent=outputKind==="social"?"确认并生成早报图文 →":"确认并生成早报文章 →";
  const currentKind=document.querySelector("#daily-result-tabs [data-daily-result-kind].active");
  if(currentKind)currentKind.classList.remove("active");
  if(hasResults())updateReadiness();
  syncResultVisibility();
}

function localDateValue(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}

function localInputValue(ms) {
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}T${String(date.getHours()).padStart(2,"0")}:${String(date.getMinutes()).padStart(2,"0")}`;
}

function eventTimeLabel(ms) {
  return formatTime(ms,{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
}

function eventTagsHtml(event) {
  const labels=[...(event.subjects||[]).slice(0,2).map((value)=>`主体 ${value}`),...(event.actions||[]).slice(0,1).map((value)=>`动作 ${value}`),...(event.occasions||[]).slice(0,1).map((value)=>`场合 ${value}`)];
  return labels.length?`<span class="daily-radar-event-tags">${labels.map((value)=>`<i>${escapeHtml(value)}</i>`).join("")}</span>`:"";
}

function updateReadiness() {
  const selected=[...selectedEvents.values()];
  const count=selected.length;
  const subjects=new Set(selected.flatMap((item)=>item.subjects||[]));
  const categories=new Set(selected.map((item)=>item.category).filter(Boolean));
  const review=document.getElementById("daily-review-selection");
  const generate=document.getElementById("generate-daily");
  if(review)review.disabled=count<2;
  if(generate)generate.disabled=count<2;
  const kindLabel=outputKind==="social"?"早报图文":"早报文章";
  document.getElementById("daily-selection-count").textContent=count?`${count} 个事件`:"未选择";
  document.getElementById("daily-readiness").textContent=count>=2
    ? `已选择 ${count} 个热点事件：${selected.map((item)=>item.title).join("；")}。成稿形式：${kindLabel}。AI 将依据事件卡事实与来源归纳，不改写未核实内容。`
    : count===1
      ? `已选择 1 个热点事件，请再选择至少 1 个；成稿形式：${kindLabel}。围绕相近主体、动作或场合组织，早报会更聚焦。`
      : `请选择 2–12 个热点事件；成稿形式：${kindLabel}。围绕同一主体、动作或场合，早报会更聚焦。`;
  document.getElementById("daily-confirmation-summary").innerHTML=`
    <span><b>${count}</b><small>已选事件</small></span>
    <span><b>${subjects.size||"—"}</b><small>涉及主体</small></span>
    <span><b>${categories.size||"—"}</b><small>覆盖分类</small></span>`;
  document.getElementById("clear-daily-selection").hidden=!count;
  document.getElementById("daily-selection-summary").innerHTML=count
    ? selected.map((item)=>`<button type="button" class="daily-focus-chip" data-remove-daily-event="${escapeHtml(item.id)}"><span>事件</span>${escapeHtml(item.title)}<b aria-hidden="true">×</b></button>`).join("")
    : `<span class="daily-selection-empty">选择 2–12 个事件；AI 会按事件卡事实组织早报，不改写未核实内容。</span>`;
}

function renderRangeControls() {
  const range=dailyData?.range||currentRange;
  const events=dailyData?.events||[];
  const fromInput=document.getElementById("daily-range-from");
  const toInput=document.getElementById("daily-range-to");
  if(range.from&&fromInput)fromInput.value=localInputValue(range.from);
  if(range.to&&toInput)toInput.value=localInputValue(range.to);
  document.querySelectorAll("[data-daily-range]").forEach((button)=>button.classList.toggle("active",button.dataset.dailyRange===range.preset));
  document.getElementById("daily-range-summary").textContent=`当前范围：${range.label||""} · 共 ${events.length} 个已生成事件卡的热点事件，按热度优先排列。事件时间取最近一条素材的发布时间 / 发现时间；雷达事件保留近 7 天。`;
}

function renderEvents() {
  const list=document.getElementById("daily-event-list");
  const events=dailyData?.events||[];
  if(!events.length){
    list.innerHTML='<div class="empty-state">所选时间范围内没有已生成事件卡的热点事件。可以扩大时间范围；事件卡由热点雷达后台生成后即可用于早报。</div>';
    updateReadiness();
    return;
  }
  list.innerHTML=events.map((event)=>{
    const selected=selectedEvents.has(event.id);
    return `<button type="button" class="daily-radar-event ${selected?"active":""}" data-daily-event="${escapeHtml(event.id)}" aria-pressed="${selected}">
      <span class="daily-radar-event-check" aria-hidden="true">${selected?"✓":""}</span>
      <span class="daily-radar-event-copy">
        <span class="daily-radar-event-meta"><time>${escapeHtml(eventTimeLabel(event.time))}</time><em>热度 ${event.score}</em>${event.category?`<i>${escapeHtml(event.category)}</i>`:""}</span>
        <b>${escapeHtml(event.title)}</b>
        ${event.conclusion?`<small>${escapeHtml(event.conclusion)}</small>`:""}
        ${eventTagsHtml(event)}
      </span>
    </button>`;
  }).join("");
  updateReadiness();
}

async function renderSocial(social){
  const title=document.getElementById("daily-social-title");
  const subtitle=document.getElementById("daily-social-subtitle");
  const host=document.getElementById("daily-social-delivery-host");
  const editorButton=document.getElementById("daily-social-editor");
  const token=++socialDeliveryToken;
  if(editorButton){
    editorButton.hidden=!social?.candidateId;
    editorButton.dataset.socialCandidateId=social?.candidateId?String(social.candidateId):"";
  }
  if(!social?.candidateId){
    if(socialDeliveryView)socialDeliveryView.clear();
    if(host)host.innerHTML='<div class="empty-state">还没有可用的早报图文交付。</div>';
    return;
  }
  if(title)title.textContent=social.publishTitle||social.title||"早报图文";
  if(subtitle)subtitle.textContent=`第 3 步 · 复用现有图文成片交付：早报故事板 → 固定视觉范式 ${social.paradigm?.id||"daily-brief"} → AI 视觉图文`;
  if(!host)return;
  if(!socialDeliveryView||!host.querySelector(".social-delivery")){
    host.innerHTML=socialDeliveryMarkup();
    socialDeliveryView=createSocialDeliveryView({root:host.querySelector(".social-delivery"),toast});
  }
  try{
    const data=await socialDeliveryView.load(social.candidateId,{shouldApply:()=>token===socialDeliveryToken});
    if(token!==socialDeliveryToken)return;
    if(title&&data)title.textContent=data.publishTitle||data.title||title.textContent;
  }catch(error){
    if(token!==socialDeliveryToken)return;
    host.innerHTML=`<div class="empty-state">读取早报图文交付失败：${escapeHtml(error.message)}</div>`;
  }
}

async function renderLatest(documents, social) {
  const final=documents.find((item)=>item.kind==="daily-final");
  hasArticle=Boolean(final);
  hasSocial=Boolean(social?.candidateId);
  if(final){
    document.getElementById("daily-result-title").textContent=final.title||"早报终稿";
    document.getElementById("daily-result-content").textContent=final.content||"";
  }
  await renderSocial(hasSocial?social:null);
  if(hasSocial&&!hasArticle)outputKind="social";
  else if(hasArticle&&!hasSocial)outputKind="article";
  saveOutputKind();
  if(hasResults())setDailyStage(3);
}

function jobStatusLabel(status) {
  return { running: "执行中", completed: "已完成", failed: "失败", interrupted: "已中断", queued: "排队中", cancelled: "已取消" }[status] || status;
}

function renderJobs() {
  const box = document.getElementById("daily-job-history");
  if (!box) return;
  const jobs = (dailyData?.jobs || []).slice(0, 3);
  if (!jobs.length) { box.innerHTML = ""; return; }
  box.innerHTML = jobs.map((job) => {
    const time = formatTime(job.updatedAt || job.createdAt, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    const failed = job.status === "failed" || job.status === "interrupted";
    const kindLabel = job.outputKind === "social" ? "早报图文" : "早报文章";
    const detail = failed
      ? `<span class="daily-job-error">${escapeHtml(jobFailureMessage({ ...job, error: job.error || job.progress || "生成失败" }))}</span>`
      : escapeHtml(job.progress || "");
    const retry = failed && jobRetryable(job) ? `<button type="button" class="outline-button daily-job-retry" data-daily-retry="${escapeHtml(job.id)}">重试</button>` : "";
    return `<div class="daily-job-item ${escapeHtml(job.status)}"><div><b>${jobStatusLabel(job.status)}</b> · ${kindLabel} · ${escapeHtml(time)}<small>${detail}</small></div>${retry}</div>`;
  }).join("");
}

function requestDaily(range=null,{batchId=""}={}) {
  const params=new URLSearchParams();
  if(range?.from)params.set("from",String(range.from));
  if(range?.to)params.set("to",String(range.to));
  if(range?.preset)params.set("preset",String(range.preset));
  if(batchId)params.set("batchId",String(batchId));
  const query=params.toString();
  return request(query?`/api/daily?${query}`:"/api/daily");
}

function applyServerData(data,{keepSelection=true}={}) {
  dailyData=data;
  selectedArchiveBatchId=String(data.batch?.id||"");
  currentRange=data.range||currentRange;
  if(keepSelection){
    for(const id of [...selectedEvents.keys()]){
      const event=(data.events||[]).find((item)=>item.id===id);
      if(event)selectedEvents.set(id,event); else selectedEvents.delete(id);
    }
  }
  renderRangeControls();
}

function renderArchive() {
  const select=document.getElementById("daily-archive-select");
  const count=document.getElementById("daily-archive-count");
  const latestButton=document.getElementById("daily-archive-latest");
  const banner=document.getElementById("daily-archive-banner");
  if(!select)return;
  const history=Array.isArray(dailyData?.history)?dailyData.history:[];
  const groups=[{source:"radar",label:"雷达每日早报"},{source:"batch",label:"历史创作记录早报"}];
  select.innerHTML=history.length?groups.map((group)=>{
    const items=history.filter((item)=>item.source===group.source);
    if(!items.length)return "";
    return `<optgroup label="${group.label}">${items.map((item)=>`<option value="${escapeHtml(item.batchId)}">${escapeHtml(item.date)} · ${escapeHtml(item.title)}</option>`).join("")}</optgroup>`;
  }).join(""):'<option value="">暂无往期早报</option>';
  const currentBatchId=String(dailyData?.batch?.id||"");
  if(currentBatchId)select.value=currentBatchId;
  select.disabled=!history.length;
  if(count)count.textContent=history.length?`共 ${history.length} 期归档`:"";
  const isPast=Boolean(dailyData?.archive?.isPast);
  if(latestButton)latestButton.hidden=!isPast;
  if(banner){
    if(isPast){
      const sourceLabel=dailyData.archive.source==="batch"?"历史创作记录早报":"雷达每日早报";
      banner.hidden=false;
      banner.innerHTML=`<span>正在查看往期早报 · <b>${escapeHtml(dailyData.batch?.batchDate||"")}</b> · ${escapeHtml(sourceLabel)}</span><span>调整事件后可生成今日早报，或返回最新早报。</span>`;
    }else{
      banner.hidden=true;banner.innerHTML="";
    }
  }
}

async function changeRange(range) {
  const token=++rangeRequest;
  const presets=document.getElementById("daily-range-presets");
  presets?.querySelectorAll("button").forEach((button)=>{button.disabled=true;});
  document.getElementById("daily-range-summary").textContent="正在读取所选时间范围的热点事件…";
  try {
    const data=await requestDaily(range);
    if(token!==rangeRequest)return;
    applyServerData(data);
    renderArchive();
    renderEvents();
    renderJobs();
  } catch(error) {
    if(token===rangeRequest){toast(error.message,"error");renderRangeControls();}
  } finally {
    if(token===rangeRequest)presets?.querySelectorAll("button").forEach((button)=>{button.disabled=false;});
  }
}

async function refreshJobs() {
  if(!dailyData||!currentRange.from)return;
  try {
    const data=await requestDaily(currentRange,{batchId:selectedArchiveBatchId});
    dailyData={...dailyData,jobs:data.jobs||[]};
    renderJobs();
  } catch {}
}

async function pollJob(id, kind=outputKind) {
  await pollTask(async () => {
    const status=document.getElementById("daily-job-status");
    if(!status)return true;// 已离开早报视图，静默结束轮询
    const job=await request(`/api/jobs/${id}`);
    status.textContent=job.progress||(kind==="social"?"早报图文任务执行中…":"早报任务执行中…");
    if(job.status==="running"||job.status==="queued")return false;
    if(job.status!=="completed")throw new Error(jobFailureMessage({ ...job, error: job.error||"每日早报生成失败" }));
    dailyGenerating=false;
    toast(kind==="social"?"早报图文已生成":"热点早报已生成","success");
    await loadDaily(currentRange,{preferredKind:kind});
    return true;
  },{interval:JOB_POLL_INTERVAL_MS}).promise;
}

async function generateDaily() {
  const selected=[...selectedEvents.values()];
  if(selected.length<2)throw new Error("请至少选择 2 个热点事件");
  const provider=document.getElementById("daily-provider").value;
  if(!provider)throw new Error("请先在运行与配置 → 模型接入中配置服务商");
  const kind=outputKind;
  const stageSkills=kind==="article"?selectedStageSkills(document.getElementById("daily-stage-skills")):{};
  const job=await request("/api/daily",{method:"POST",body:JSON.stringify({
    provider,eventIds:selected.map((item)=>item.id),from:currentRange.from,to:currentRange.to,
    preset:currentRange.preset||undefined,date:localDateValue(),stageSkills,outputKind:kind,
  })});
  dailyGenerating=true;setDailyStage(2);
  document.getElementById("daily-job-status").textContent=kind==="social"?"早报图文任务已提交…":"热点早报任务已提交…";
  try{await pollJob(job.id,kind);}catch(error){dailyGenerating=false;setDailyStage(2);await refreshJobs();throw error;}
}

async function openDailyEditor() {
  if(!hasArticle)return toast("还没有可进入编辑器的早报文章终稿","error");
  const batch=dailyData?.batch;
  if(!batch)return toast("还没有可进入编辑器的早报终稿","error");
  state.activeBatchId=batch.id;
  if(!state.batches.some((item)=>item.id===batch.id)){
    state.batches.push({...batch,batch_date:batch.batchDate,batch_type:batch.batchType||"daily",lifecycle_status:batch.lifecycleStatus||"completed"});
  }
  const {renderBatchSwitcher}=await import("./dashboard.js");
  renderBatchSwitcher();
  await window.go("editor");
}

async function openDailySocialEditor() {
  const social=dailyData?.social;
  const batch=dailyData?.batch;
  if(!social?.candidateId||!batch)return toast("还没有可进入图文编辑器的早报图文","error");
  state.activeBatchId=batch.id;
  if(!state.batches.some((item)=>item.id===batch.id)){
    state.batches.push({...batch,batch_date:batch.batchDate,batch_type:batch.batchType||"daily",lifecycle_status:batch.lifecycleStatus||"active"});
  }
  const {renderBatchSwitcher}=await import("./dashboard.js");
  renderBatchSwitcher();
  await window.go("social-custom");
  const {openSocialEditor}=await import("./social-editor.js");
  await openSocialEditor(Number(social.candidateId));
}

async function retryDailyJob(jobId) {
  const job=(dailyData?.jobs||[]).find((item)=>item.id===jobId);
  setOutputKind(job?.outputKind==="social"?"social":"article");
  const focuses=Array.isArray(job?.focuses)?job.focuses:[];
  const ids=focuses.filter((item)=>item.dimension==="event"&&item.key).map((item)=>String(item.key));
  if(!ids.length){toast("请先重新选择事件再重试生成");setDailyStage(1);return;}
  const from=Number(focuses[0]?.from),to=Number(focuses[0]?.to);
  if(Number.isFinite(from)&&Number.isFinite(to)&&from>0&&to>from&&(from!==currentRange.from||to!==currentRange.to)){
    await changeRange({from,to,preset:""});
  }
  selectedEvents=new Map();
  for(const id of ids){
    const event=(dailyData?.events||[]).find((item)=>item.id===id);
    if(event)selectedEvents.set(event.id,event);
  }
  renderEvents();
  if(selectedEvents.size<2){toast("上次选择的事件已不在当前时间范围，请重新选择");setDailyStage(1);return;}
  setDailyStage(2);
  generateDaily().catch((error)=>toast(error.message,"error"));
}

function bind() {
  if(bound)return;bound=true;
  document.querySelectorAll('input[name="daily-output-kind"]').forEach((input)=>{
    input.addEventListener("change",()=>{if(input.checked)setOutputKind(input.value);});
  });
  document.getElementById("daily-result-tabs").addEventListener("click",(event)=>{
    const button=event.target.closest("[data-daily-result-kind]");if(!button)return;
    setOutputKind(button.dataset.dailyResultKind);
  });
  document.getElementById("daily-range-presets").addEventListener("click",(event)=>{
    const button=event.target.closest("[data-daily-range]");if(!button)return;
    const preset=button.dataset.dailyRange;
    const hours={"24h":24,"48h":48,"72h":72,"7d":168}[preset];
    if(!hours)return;
    const to=Date.now(),from=to-hours*3600000;
    changeRange({from,to,preset});
  });
  document.getElementById("daily-range-apply").addEventListener("click",()=>{
    const fromValue=document.getElementById("daily-range-from").value;
    const toValue=document.getElementById("daily-range-to").value;
    if(!fromValue||!toValue)return toast("请填写开始和结束时间","error");
    const from=Date.parse(fromValue),to=Date.parse(toValue);
    if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to)return toast("时间范围无效：开始时间必须早于结束时间","error");
    changeRange({from,to,preset:""});
  });
  document.getElementById("daily-event-list").addEventListener("click",(event)=>{
    const button=event.target.closest("[data-daily-event]");if(!button)return;
    const item=(dailyData?.events||[]).find((entry)=>entry.id===button.dataset.dailyEvent);if(!item)return;
    if(selectedEvents.has(item.id))selectedEvents.delete(item.id);
    else {
      if(selectedEvents.size>=12){toast("单次早报最多选择 12 个热点事件","error");return;}
      selectedEvents.set(item.id,item);
    }
    renderEvents();
  });
  document.getElementById("daily-selection-summary").addEventListener("click",(event)=>{
    const button=event.target.closest("[data-remove-daily-event]");if(!button)return;
    selectedEvents.delete(button.dataset.removeDailyEvent);renderEvents();
  });
  document.getElementById("clear-daily-selection").addEventListener("click",async()=>{
    if(!selectedEvents.size)return;
    if(!await confirmAction(`清空已选的 ${selectedEvents.size} 个事件？`,{confirmText:"清空已选"}))return;
    selectedEvents.clear();renderEvents();
  });
  document.getElementById("daily-review-selection").addEventListener("click",()=>{if(selectedEvents.size>=2)setDailyStage(2);});
  document.getElementById("daily-back-selection").addEventListener("click",()=>setDailyStage(1));
  document.getElementById("daily-revise-selection").addEventListener("click",()=>setDailyStage(1));
  document.getElementById("daily-social-revise").addEventListener("click",()=>setDailyStage(1));
  document.getElementById("daily-creation-steps").addEventListener("click",(event)=>{
    const item=event.target.closest("[data-step]");if(!item)return;
    const target=Number(item.dataset.step);
    if(target===1)setDailyStage(1);
    if(target===2&&selectedEvents.size>=2)setDailyStage(2);
    if(target===3&&hasResults())setDailyStage(3);
  });
  document.getElementById("daily-job-history").addEventListener("click", (event) => {
    const retryButton = event.target.closest("[data-daily-retry]");
    if (retryButton) retryDailyJob(retryButton.dataset.dailyRetry).catch((error)=>toast(error.message,"error"));
  });
  document.getElementById("generate-daily").addEventListener("click",(event)=>withLoading(event.currentTarget,"生成中…",()=>generateDaily().catch((error)=>{toast(error.message,"error");throw error;})));
  document.getElementById("copy-daily-result").addEventListener("click",async()=>{
    await navigator.clipboard.writeText(document.getElementById("daily-result-content").textContent||"");toast("早报 Markdown 已复制");
  });
  document.getElementById("daily-open-editor").addEventListener("click",()=>openDailyEditor().catch((error)=>toast(error.message,"error")));
  document.getElementById("daily-social-editor").addEventListener("click",()=>openDailySocialEditor().catch((error)=>toast(error.message,"error")));
  document.getElementById("daily-archive-select").addEventListener("change",(event)=>{
    const batchId=event.target.value;if(!batchId)return;
    loadDaily(null,{batchId});
  });
  document.getElementById("daily-archive-latest").addEventListener("click",()=>loadDaily(null));
}

async function loadDaily(range=null,options={}) {
  bind();
  if(options.preferredKind)setOutputKind(options.preferredKind);
  let archiveBatchId=options.batchId||"";
  if(!archiveBatchId&&state.pendingDailyBatchId)archiveBatchId=state.pendingDailyBatchId;
  state.pendingDailyBatchId="";
  const contextLabel=document.getElementById("desktop-context-label");
  if(contextLabel)contextLabel.textContent="热点雷达 · 每日早报";
  document.getElementById("daily-provider").innerHTML=providerOptions(state.models?.defaultProvider||"");
  selectedEvents=new Map();
  try {
    dailyData=await requestDaily(range,{batchId:archiveBatchId});
    applyServerData(dailyData,{keepSelection:false});
    await loadStageSkillControls(document.getElementById("daily-stage-skills"),
      "/api/creation-entry-points/batch-daily/stage-skills");
    hasArticle=false;hasSocial=false;
    await renderLatest(dailyData.documents||[],dailyData.social||null);
    setOutputKind(outputKind);
    renderEvents();
    renderJobs();
    renderArchive();
    if(!hasResults())setDailyStage(1);
    const runningJob=(dailyData.jobs||[]).find((job)=>job.status==="running"||job.status==="queued");
    if(runningJob&&!dailyGenerating){
      const kind=runningJob.outputKind==="social"?"social":"article";
      setOutputKind(kind);
      dailyGenerating=true;setDailyStage(2);
      document.getElementById("daily-job-status").textContent=runningJob.progress||(kind==="social"?"早报图文任务执行中…":"早报任务执行中…");
      pollJob(runningJob.id,kind).catch((error)=>{dailyGenerating=false;toast(error.message,"error");refreshJobs();});
    }
  } catch(error) {
    document.getElementById("daily-event-list").innerHTML=`<div class="empty-state">读取早报事件失败：${escapeHtml(error.message)} <button type="button" class="text-button" data-daily-retry-load>重试</button></div>`;
    document.getElementById("daily-event-list").addEventListener("click",(event)=>{if(event.target.closest("[data-daily-retry-load]"))loadDaily(range);},{once:true});
    toast(error.message,"error");
  }
}
export default loadDaily;
