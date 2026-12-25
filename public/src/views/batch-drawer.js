import { state } from "../core/state.js";
import { $, $$ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml, toast, providerOptions, confirmAction, formatTime } from "../core/ui.js";
import loadOverview, { stages, renderBatchSwitcher, localDate, batchDisplayTitle } from "./dashboard.js";
import { curatedMaterialGroups, curatedRecordNotes } from "./curated-materials.js";
import { curatedResearchSteps } from "../core/research-flow.js";
import { renderResearchFlowHtml } from "../core/research-flow-view.js";
import { renderBreakingCardActionHtml, renderBreakingFlowHtml } from "../core/breaking-flow-view.js";

function isGitHubRepositoryUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    return ["github.com", "www.github.com"].includes(url.hostname.toLowerCase())
      && url.pathname.split("/").filter(Boolean).length === 2;
  } catch { return false; }
}

function breakingMaterialsHtml(hotspots = []) {
  const hostOf = (value) => {
    try { return new URL(String(value || "")).hostname.replace(/^www\./, ""); } catch { return ""; }
  };
  const fetchLabel = (method) => ({ "github-api": "GitHub API", "web-page": "网页抓取", "python": "网页抓取", "firecrawl-mcp": "Firecrawl" }[method] || method || "");
  const groups = (hotspots || []).map((hotspot, groupIndex) => {
    const items = Array.isArray(hotspot.materials) ? hotspot.materials : [];
    const rows = items.map((item) => {
      const status = ["ok", "error"].includes(item.status) ? item.status : "pending";
      const statusLabel = status === "ok" ? "已抓取" : status === "error" ? "抓取失败" : "待抓取";
      const meta = [
        hostOf(item.url),
        item.content_chars ? `${Number(item.content_chars).toLocaleString("zh-CN")} 字` : "",
        fetchLabel(item.fetch_method),
      ].filter(Boolean);
      return `<a class="breaking-material-item" href="${escapeHtml(item.url || "#")}" target="_blank" rel="noreferrer">
        <span class="breaking-material-copy"><strong>${escapeHtml(item.title || item.url || "未命名素材")}</strong>${meta.length ? `<small>${escapeHtml(meta.join(" · "))}</small>` : ""}</span>
        <em class="material-status ${status}">${statusLabel}</em>
      </a>`;
    }).join("");
    return `<div class="breaking-material-group">
      <div class="breaking-material-group-head"><strong>${String(groupIndex + 1).padStart(2, "0")} · ${escapeHtml(hotspot.title || "专题素材")}</strong><small>${items.length} 条素材 · 已抓取 ${items.filter((item) => item.status === "ok").length} 条</small></div>
      <div class="breaking-material-items">${rows || '<p class="breaking-material-empty">该组暂无素材。</p>'}</div>
    </div>`;
  }).join("");
  return `<div class="breaking-material-list">${groups || '<p class="breaking-material-empty">尚无素材。</p>'}</div>`;
}

function breakingNoteHtml(note = "") {
  const lines = String(note || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return '<p class="breaking-note-empty">暂无导入说明。</p>';
  const eventLine = lines.find((line) => /^雷达事件[:：]/.test(line));
  const eventTitle = eventLine ? eventLine.replace(/^雷达事件[:：]\s*/, "") : "";
  const rest = lines.filter((line) => line !== eventLine);
  const sourceLines = rest.filter((line) => line.includes(" · "));
  const proseLines = rest.filter((line) => !line.includes(" · "));
  return `<div class="breaking-note">
    ${eventTitle ? `<div class="breaking-note-event"><span class="breaking-note-label">雷达事件</span><strong>${escapeHtml(eventTitle)}</strong></div>` : ""}
    ${proseLines.length ? `<p class="breaking-note-prose">${escapeHtml(proseLines.join("\n"))}</p>` : ""}
    ${sourceLines.length ? `<div class="breaking-note-sources"><span class="breaking-note-label">带入来源</span><ul>${sourceLines.map((line) => {
      const [first, ...tail] = line.split(" · ");
      return `<li><b>${escapeHtml(first || "")}</b><span>${escapeHtml(tail.join(" · "))}</span></li>`;
    }).join("")}</ul></div>` : ""}
  </div>`;
}

export function syncBreakingDirections({ applyDefaults = false } = {}) {
  const form = document.querySelector("#breaking-batch-form");
  if (!form) return;
  const firstUrl = String(form.elements.urls?.value || "").split(/\r?\n/).map((value) => value.trim()).find(Boolean) || "";
  const github = isGitHubRepositoryUrl(firstUrl);
  const tool = form.querySelector('input[name="requestedTrack"][value="tool_cards"]');
  const social = form.querySelector('input[name="requestedTrack"][value="social_cards"]');
  const hadTool = Boolean(tool?.checked);
  if (tool) {
    tool.disabled = !github;
    if (!github) tool.checked = false;
  }
  if (applyDefaults) {
    if (github) { if (tool) tool.checked = true; if (social) social.checked = false; }
    else { if (tool) tool.checked = false; if (social) social.checked = true; }
  }
  if (!github && hadTool && social) social.checked = true;
  form.dataset.github = github ? "1" : "0";
  return github;
}

export function openBreakingBatch() {
  const dialog = $("#breaking-batch-dialog");
  const form = $("#breaking-batch-form");
  form.reset();
  form.elements.radarLink.value = "";
  syncBreakingDirections();
  dialog.showModal();
}

export async function createBreakingBatch(event) {
  event.preventDefault();
  const originRoute = location.hash;
  const navigation = window.__navigationSequence;
  const form = event.currentTarget;
  const data = new FormData(form);
  const requestedTracks = data.getAll("requestedTrack");
  const urls = String(data.get("urls") || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  const invalidUrl = urls.find((value) => { try { new URL(value); return false; } catch { return true; } });
  if (invalidUrl) return toast(`素材链接格式不正确：${invalidUrl}`, "error");
  if (!String(data.get("title") || "").trim()) return toast("请填写突发专题名称", "error");
  if (!requestedTracks.length) return toast("请至少选择图文或贴文方向");
  if (requestedTracks.includes("tool_cards") && requestedTracks.includes("social_cards")) return toast("工具图文与事件图文只能选择一个方向", "error");
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true; submit.textContent = "正在建立…";
  try {
    const batch = await request("/api/batches/breaking", { method: "POST", body: JSON.stringify({
      title: data.get("title"), urls,
      note: data.get("note"), requestedTracks,
      radarLink: String(data.get("radarLink") || ""),
    }) });
    state.activeBatchId = batch.id;
    $("#breaking-batch-dialog").close();
    toast("突发快评 / 图文已建立，请开始分析");
    await loadOverview();
    if (location.hash === originRoute && window.__navigationSequence === navigation) await openBatch(batch.id);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false; submit.textContent = "建立快评 / 图文";
  }
}

function toggleCuratedBatchFields() {
  const form = $("#curated-batch-form");
  if (!form) return;
  const addingToExisting = Boolean(form.elements.batchId?.value);
  const fields = $("#curated-new-batch-fields");
  if (fields) fields.hidden = addingToExisting;
  if (form.elements.date) form.elements.date.required = !addingToExisting;
  if (form.elements.title) form.elements.title.disabled = addingToExisting;
  const submit = form.querySelector('button[type="submit"]');
  const eventCount = Number(form.dataset.importEventCount || 0);
  if (submit) submit.textContent = addingToExisting ? "加入所选记录"
    : eventCount > 0 ? `建立并导入 ${eventCount} 个事件` : "建立创作记录并导入";
}

function renderCuratedSelection(selection, summary) {
  const box = $("#curated-batch-selection");
  if (!box) return;
  if (!selection || typeof selection !== "object") {
    box.className = "curated-batch-selection is-plain";
    box.textContent = summary || "已选入的雷达内容将带入创作记录。";
    return;
  }
  const items = Array.isArray(selection.items) ? selection.items.filter(Boolean) : [];
  const counts = Array.isArray(selection.counts) ? selection.counts.filter((item) => item && item.value != null) : [];
  box.className = "curated-batch-selection";
  box.innerHTML = `<div class="curated-selection-head">
      <div class="curated-selection-heading">
        <span class="curated-selection-context">${escapeHtml(selection.context || "已选内容")}</span>
        <strong class="curated-selection-counts">${counts.map((entry, index) => `${index ? '<i aria-hidden="true">·</i>' : ""}<span>${escapeHtml(String(entry.value))} ${escapeHtml(entry.label || "")}</span>`).join("")}</strong>
      </div>
      <span class="curated-selection-badge">全部进入深研</span>
    </div>
    ${items.length ? `<ol class="curated-selection-list" aria-label="将带入创作记录的内容">${items.map((item, index) => {
      const meta = [
        item.category ? `<span class="curated-selection-category">${escapeHtml(item.category)}</span>` : "",
        item.materials != null ? `<span>${Number(item.materials)} 条素材</span>` : "",
        item.meta ? `<span>${escapeHtml(item.meta)}</span>` : "",
      ].filter(Boolean).join("");
      return `<li>
          <div class="curated-selection-item-main"><span class="curated-selection-index">${String(index + 1).padStart(2, "0")}</span><span class="curated-selection-title">${escapeHtml(item.title || "未命名内容")}</span></div>
          ${meta ? `<div class="curated-selection-item-meta">${meta}</div>` : ""}
        </li>`;
    }).join("")}</ol>` : ""}
    ${selection.note ? `<p class="curated-selection-note">${escapeHtml(selection.note)}</p>` : ""}`;
}

function resetCuratedImpact() {
  const impact = $("#curated-batch-impact");
  if (!impact) return;
  impact.innerHTML = `<strong>导入后会发生什么</strong>
    <span>系统会自动完成打标、事件卡和逐事件联网深研，再把有依据的角度分入文章、事件图文或工具图文候选。</span>
    <small>所选事件全部进入深研，不做 Top-K 筛选；图文仍需核验事实，成稿前由你确认路线。</small>`;
}

export async function openCuratedBatch({ title = "", summary = "", radarLink = "", selection = null } = {}) {
  const dialog = $("#curated-batch-dialog");
  const form = $("#curated-batch-form");
  if (!dialog || !form) return toast("创作记录对话框未加载，请刷新页面", "error");
  form.reset();
  form.elements.radarLink.value = typeof radarLink === "string" ? radarLink : JSON.stringify(radarLink);
  form.elements.date.value = localDate();
  form.elements.title.value = title ? `创作记录｜${String(title).replace(/^创作记录｜/, "")}` : "";
  renderCuratedSelection(selection, summary);
  form.dataset.importEventCount = String(Number(selection?.eventCount) > 0 ? Number(selection.eventCount) : 0);
  resetCuratedImpact();
  const batches = await request("/api/batches?limit=100").catch(() => []);
  const drafts = (Array.isArray(batches) ? batches : []).filter((batch) => batch.batch_type === "regular"
    && batch.curation_mode === "radar"
    && (batch.lifecycle_status || "active") === "active"
    && batch.status !== "completed"
    && !Number(batch.candidate_count || 0));
  form.elements.batchId.innerHTML = `<option value="">新建创作记录</option>${drafts.map((batch) => `<option value="${escapeHtml(batch.id)}">${escapeHtml(batch.batch_date)} · ${escapeHtml(batchDisplayTitle(batch))}（${Number(batch.hotspot_count || 0)} 条素材）</option>`).join("")}`;
  form.elements.batchId.value = "";
  toggleCuratedBatchFields();
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => form.elements.batchId?.focus({ preventScroll: true }));
}

export async function createCuratedBatch(event) {
  event.preventDefault();
  const originRoute = location.hash;
  const navigation = window.__navigationSequence;
  const form = event.currentTarget;
  const data = new FormData(form);
  const batchId = String(data.get("batchId") || "");
  const radarLink = String(data.get("radarLink") || "");
  if (!radarLink) return toast("没有可导入的雷达选题，请关闭后重新选择", "error");
  const date = String(data.get("date") || "");
  if (!batchId && (!date || Number.isNaN(Date.parse(date)))) return toast("请选择有效的创作日期", "error");
  const submit = form.querySelector('button[type="submit"]');
  const original = submit?.textContent;
  if (submit) { submit.disabled = true; submit.textContent = "正在导入…"; }
  try {
    const payload = { radarLink, note: String(data.get("note") || "") };
    const batch = batchId
      ? await request(`/api/batches/${encodeURIComponent(batchId)}/radar-selection`, { method: "POST", body: JSON.stringify(payload) })
      : await request("/api/batches/curated", { method: "POST", body: JSON.stringify({ ...payload, date, title: String(data.get("title") || "") }) });
    const imported = batch.radar_selection || {};
    state.activeBatchId = batch.id;
    if (batchId && !imported.added && imported.skipped) {
      const impact = $("#curated-batch-impact");
      impact.textContent = `这 ${imported.skipped} 条素材已在所选创作记录中，未重复导入。`;
      const open = document.createElement("button");
      open.type = "button";
      open.className = "ghost-button";
      open.textContent = "查看该创作记录";
      open.addEventListener("click", () => {
        $("#curated-batch-dialog").close();
        openBatch(batch.id);
      });
      impact.append(" ", open);
      toast("素材已在创作记录中，未重复导入");
      return;
    }
    $("#curated-batch-dialog").close();
    toast(imported.topicWarnings?.length
      ? `已导入素材，${imported.topicWarnings.length} 个事件选题拆解失败，可在雷达重试。`
      : imported.added
      ? `已加入创作记录：新增 ${imported.added} 条素材，已自动分流选题。`
      : `选题素材已在创作记录中，无需重复导入`);
    await loadOverview();
    if (location.hash === originRoute && window.__navigationSequence === navigation) await openBatch(batch.id);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (submit) { submit.disabled = false; submit.textContent = original || "建立创作记录并导入"; }
  }
}

export async function openBatch(id, mode) {
  const navigation = window.__navigationSequence;
  if (!state.models) state.models = await request("/api/models");
  const [batch, collectionCapabilityResponse] = await Promise.all([
    request(`/api/batches/${encodeURIComponent(id)}`),
    request("/api/collection-capabilities").catch(() => ({ items: [] })),
  ]);
  if (window.__navigationSequence !== navigation) return;
  const workspace = batch.batch_type !== "daily";
  if (workspace && mode !== "workspace") {
    state.activeBatchId = id;
    document.querySelectorAll("#batch-drawer[open], #radar-event-drawer[open]").forEach(dialog => dialog.close());
    await window.go(`dashboard/record/${encodeURIComponent(id)}`);
    return;
  }
  if (workspace && !document.querySelector("#view-dashboard.active")) return;
  const collectionCapabilities = Array.isArray(collectionCapabilityResponse.items) ? collectionCapabilityResponse.items : [];
  const readyCollectionCapabilities = collectionCapabilities.filter((item) => item.ready);
  const enabledSourceSummary = readyCollectionCapabilities.length
    ? readyCollectionCapabilities.map((item) => `${item.label} ${item.enabledSourceCount} 个`).join(" · ")
    : "暂无已启用采集源";
  state.activeBatchId = id;
  renderBatchSwitcher();
  state.currentBatch = batch;
  const [stage] = stages[batch.stage] ?? [batch.stage];
  const lifecycle=batch.lifecycle_status||"active";
  const statusLabel = { active:"进行中", completed:"已完成", archived:"已归档" }[lifecycle];
  const ai = batch.ai_status || { tagged: 0, total: batch.hotspots.length, latestResearch: null };
  const preferred = state.models.defaultProvider || state.models.providers.find((item) => item.configured)?.name;
  const researchDone = ai.latestResearch?.status === "completed";
  const isCurated = batch.curation_mode === "radar";
  const isBreaking = batch.batch_type === "breaking";
  const isLegacy = !isCurated && !isBreaking;
  const cards = batch.event_cards || { count: 0, total: 0 };
  const cardsReady = cards.total > 0 && cards.count >= cards.total;
  const pipeline = batch.pipeline_status?.steps || {};
  const stepClass = (name) => ({ completed:"done", active:"active", pending:"" })[pipeline[name]?.status] || "";
  const curatedReuse = isCurated ? (batch.curated_reuse || null) : null;
  const reuseAll = Boolean(curatedReuse?.allCardsReusable);
  const latestAiRun = batch.ai_runs?.[0];
  const curatedSteps = isCurated ? curatedResearchSteps({ researchDone,
    job: ["running", "queued"].includes(latestAiRun?.status) ? latestAiRun : null }) : [];
  const curatedWorkspace = workspace && isCurated;
  const preResearch = !researchDone;
  const activeCuratedStep = curatedSteps.find((step) => step.status === "active");
  const curatedProcessSummary = researchDone ? "已完成"
    : activeCuratedStep ? `进行中 · ${activeCuratedStep.number} ${activeCuratedStep.label}`
      : latestAiRun?.status === "failed" ? "待处理"
        : latestAiRun?.status === "running" ? "进行中"
          : latestAiRun?.status === "queued" ? "排队中" : "待研判";
  const currentStageLabel = isCurated
    ? (researchDone ? "研判已完成"
      : latestAiRun?.status === "running" ? "深度研判中"
        : latestAiRun?.status === "queued" ? "排队等待研判"
          : latestAiRun?.status === "failed" ? "研判失败" : "待研判")
    : stage;
  const pipelineFailures = (batch.pipeline_failures || []).filter((item) => item.status === "open" || item.status === "retrying");
  const pendingCollectionFailures = pipelineFailures.filter((item) => item.stage === "collect");
  const pendingTagFailures = pipelineFailures.filter((item) => item.stage === "tag" && item.status === "open" && item.hotspot_id);
  const decidedFailures = (batch.pipeline_failures || []).filter((item) => item.status === "skipped" || item.status === "resolved");
  const failureStageLabel = { collect: "采集", tag: "语义打标", "event-card": "事件卡", research: "事件研判" };
  const failureGroups = Object.entries(Object.groupBy(pipelineFailures, (item) => item.stage));
  const pipelineFailureSection = pipelineFailures.length || decidedFailures.length ? `<section class="drawer-section pipeline-failure-section">
    <div class="pipeline-heading"><div><span class="kicker">PENDING FAILURES</span><h3>待处理失败 · ${pipelineFailures.length}</h3></div><span class="failure-readonly-badge">可单条重试</span></div>
    <p>采集、打标和事件卡失败只重试当前对象；事件研判失败优先从阶段 3 快照恢复，只重新生成候选并继续后续流程。旧失败记录没有快照时，会兼容重跑完整研判。成功后自动归档为已解决，不会清除原始执行日志。</p>
    <div class="pipeline-failure-groups">${failureGroups.map(([stageName, failures]) => `<details open><summary>${escapeHtml(failureStageLabel[stageName] || stageName)} <b>${failures.length}</b></summary>
      <div>${failures.map((item) => {
        const detail = item.detail || {};
        const meta = item.stage === "collect"
          ? [detail.sourceType, detail.sourceKey].filter(Boolean).join(" · ")
          : item.stage === "event-card" && detail.reportCount ? `${detail.reportCount} 条报道` : item.object_key;
        const canRetry = !(item.object_type === "source" && item.title !== "reddit");
        const canSkip=item.stage!=="research"&&item.object_type!=="stage";
        return `<article class="pipeline-failure-item"><div><strong>${escapeHtml(item.title || item.object_key)}</strong><small>${escapeHtml(meta)}${item.retry_count ? ` · 已重试 ${item.retry_count} 次` : ""}</small></div><p>${escapeHtml(item.error_message)}</p><time>${escapeHtml(formatTime(item.last_failed_at))}</time><div class="pipeline-failure-actions">${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">查看原始记录</a>` : ""}${canRetry ? `<button class="ghost-button" data-retry-pipeline-failure="${item.id}" ${item.status === "retrying" ? "disabled" : ""}>${item.status === "retrying" ? "重试中…" : "重试"}</button>` : ""}${canSkip?`<button class="ghost-button danger" data-skip-pipeline-failure="${item.id}" data-failure-stage="${escapeHtml(item.stage)}">跳过</button>`:""}</div></article>`;
      }).join("")}</div></details>`).join("")}</div>
    ${decidedFailures.length?`<details class="pipeline-failure-history"><summary>已解决或已跳过 · ${decidedFailures.length}</summary><div>${decidedFailures.map((item)=>`<article class="pipeline-failure-item decided"><div><strong>${escapeHtml(item.title||item.object_key)}</strong><small>${item.status==="skipped"?`已跳过${item.skip_reason?` · ${escapeHtml(item.skip_reason)}`:""}`:"重试成功"}</small></div><time>${escapeHtml(formatTime(item.resolved_at||item.skipped_at||item.updated_at))}</time><div class="pipeline-failure-actions"><button class="ghost-button" data-reopen-pipeline-failure="${item.id}">恢复为待处理</button></div></article>`).join("")}</div></details>`:""}
  </section>` : "";
  const pipelinePrimaryAction = researchDone || isLegacy
    ? ""
    : isCurated
      ? `<button class="primary-button" data-ai-auto ${!batch.hotspots.length ? "disabled" : ""}>开始深度研判 →</button>`
    : ai.tagged < ai.total || !ai.total
      ? `<button class="primary-button" data-ai-tag ${!batch.hotspots.length || pendingCollectionFailures.length ? "disabled" : ""}>${pendingCollectionFailures.length ? `先处理 ${pendingCollectionFailures.length} 个采集失败` : pendingTagFailures.length ? `继续打标（重试 ${pendingTagFailures.length} 条失败热点）` : ai.tagged ? `继续打标（还差 ${ai.total - ai.tagged} 条）` : "开始打标"}</button>`
      : !cardsReady
        ? `<button class="primary-button" data-ai-event-cards>${cards.count ? "继续生成事件卡" : "生成事件卡"}</button>`
        : `<button class="primary-button" data-ai-research>开始事件研判</button>`;
  let breakingAnalysis = null;
  if (isBreaking) { try { breakingAnalysis = await request(`/api/batches/${encodeURIComponent(id)}/breaking-analysis`); } catch (error) { if (error.status !== 404) toast("突发分析结果加载失败，本次仅展示基础信息", "error"); } }
  const materialLinks = (batch.hotspots || []).flatMap((item) => item.materials || []);
  const canBreakingTool = isBreaking && isGitHubRepositoryUrl(materialLinks[0]?.url || batch.hotspots?.[0]?.url || "");
  const curatedHotspots = isCurated ? (batch.hotspots || []) : [];
  const intakeSection = isBreaking
    ? `<details class="drawer-section record-materials breaking-intake-section"${breakingAnalysis?.analysis ? "" : " open"}><summary>专题素材 <span>${materialLinks.length} 条 · 已抓取 ${materialLinks.filter(item => item.status === "ok").length} 条</span></summary>${breakingMaterialsHtml(batch.hotspots)}<details class="breaking-add-material"><summary>补充更多素材链接</summary><div class="breaking-add-material-body"><p>每行一个公开链接；补充后需重新研判才能更新结果。</p><textarea id="breaking-more-materials" rows="3" placeholder="每行一个链接"></textarea><button class="outline-button" data-breaking-add-material>添加素材</button></div></details></details>`
    : isCurated
      ? workspace
        ? `<details class="drawer-section record-materials" data-section="intake"${preResearch ? " open" : ""}><summary>雷达素材 <span>${curatedHotspots.length} 条</span></summary><div class="curated-material-list">${curatedMaterialGroups(curatedHotspots)}</div></details>`
        : `<section class="drawer-section curated-intake-section" data-section="intake"><div class="pipeline-heading"><div><span class="kicker">RADAR CURATED BATCH</span><h3>创作记录 · 雷达选题</h3></div></div><div class="curated-material-list">${curatedMaterialGroups(curatedHotspots)}</div></section>`
      : "";
  const analysis = breakingAnalysis?.analysis;
  const micro = analysis?.micro;
  const microBlocked = !Number.isFinite(micro?.finalScore);
  const microReview = !microBlocked && micro.recommendation === "hold";
  const breakingConfirmedFacts = analysis?.factBase?.confirmedFacts || [];
  const breakingClaims = analysis?.factBase?.claims || [];
  const breakingSourceIssues = analysis?.sourceAudit?.issues || [];
  const breakingNeededMaterials = analysis?.sourceAudit?.neededMaterials || [];
  const latestBreakingRun = (batch.ai_runs || []).find((run) => run.type === "breaking-analysis");
  const breakingRunning = ["running", "queued"].includes(latestBreakingRun?.status);
  const breakingFailed = latestBreakingRun?.status === "failed";
  const breakingMaterialOk = materialLinks.filter((item) => item.status === "ok").length;
  const breakingCollected = Boolean(analysis) || (materialLinks.length > 0 && materialLinks.every((item) => ["ok", "error"].includes(item.status)));
  const breakingProcessState = breakingRunning ? (latestBreakingRun.status === "queued" ? "排队中" : "研判中") : analysis ? "已完成" : breakingFailed ? "待处理" : "待研判";
  const breakingScoreValue = (value) => value == null || !Number.isFinite(Number(value)) ? "—" : (Number.isInteger(Number(value)) ? String(Number(value)) : Number(value).toFixed(1));
  const microReason = !micro || micro.finalScore == null ? "缺少贴文评分，请重新分析。"
    : micro.dimensions?.evidence < 60 ? `证据分 ${micro.dimensions.evidence}，未达到自动入池要求的 60 分。`
    : micro.finalScore < 55 ? "贴文总分低于 55 分，建议调整角度后重新分析。"
    : "缺少可追溯的中高置信度事实，请补充来源后重新分析。";
  const recommendationLabel = { recommend: "建议入池", conditional: "补充材料后可入池", hold: "建议暂缓" };
  const breakingAnalysisSection = isBreaking && analysis ? `<section class="drawer-section breaking-analysis-section">
    <div class="record-results-heading breaking-results-heading"><h3>选题结果</h3><p>三个方向独立评分，确认后进入对应工作台。</p>${workspace ? "" : `<select id="batch-ai-provider" aria-label="分析模型">${providerOptions(preferred)}</select>`}</div>
    <div class="record-result-grid" id="record-pool-summary">
      ${[
        ["文章", "article", analysis.article],
        ["图文", "social_cards", analysis.social],
        ["贴文", "micro_post", micro]
      ].map(([label, track, score]) => {
        const parts = track === "article"
          ? [analysis.article.recommendedType, analysis.article.thesis || analysis.article.angle]
          : track === "social_cards"
            ? [analysis.social.recommendedFormat, analysis.social.recommendedPages && "建议 " + analysis.social.recommendedPages + " 页"]
            : [micro?.angle];
        const summary = parts.filter(Boolean).join(" · ") || "暂无选题角度";
        return `<article class="record-result-card breaking-result-card" data-breaking-direction="${track}">
          <div class="record-result-card-head"><h4>${label}选题</h4><span class="breaking-score"><strong>${escapeHtml(score?.finalScore ?? "—")}</strong><small> 分</small></span></div>
          <div class="breaking-result-tags"><b class="breaking-fit" data-fit="${escapeHtml(score?.recommendation || "hold")}">${escapeHtml(recommendationLabel[score?.recommendation] || "请重新分析")}</b></div>
          <div class="breaking-result-summary-wrap"><p class="breaking-result-summary" title="${escapeHtml(summary)}">${escapeHtml(summary)}</p><button type="button" class="breaking-summary-toggle" data-breaking-summary-toggle aria-expanded="false" hidden>展开</button></div>
          <div class="breaking-pool-link"></div>
        </article>`;
      }).join("")}
    </div>
    ${analysis.supplement ? `<p role="status">联网补证 · 新增 ${analysis.supplement.urls.length} 篇正文 · 证据分 ${analysis.supplement.before ?? "—"} → ${micro?.dimensions?.evidence ?? "—"}。${escapeHtml(analysis.supplement.message)}${analysis.supplement.autoRouted ? '，已自动分流。' : ""}</p>` : ""}
    ${microBlocked || microReview ? `<p role="status">${microReview ? "贴文可手动勾选，入池后需核验。" : "贴文暂缓入池。"}${escapeHtml(microReason)} ${escapeHtml(micro?.risks?.[0] || "")}</p>` : ""}
    <div class="breaking-route-box" data-breaking-route-box hidden>
      <div class="breaking-route-summary"><span class="kicker">ROUTE</span><b data-breaking-route-title>确认分流方向</b><p data-breaking-route-hint>在卡片底部勾选要写入的工作台后确认，写入后不可撤销。</p></div>
      <div class="breaking-route-actions"><button class="ink-button" data-breaking-route>确认分流</button></div>
    </div>
  </section>` : "";
  const breakingFactsSection = isBreaking && analysis ? `<details class="drawer-section record-materials breaking-fact-details" data-section="facts"><summary>事实核验与来源 <span>${breakingConfirmedFacts.length} 条已确认 · ${breakingClaims.length} 条待核实 · ${breakingSourceIssues.length + breakingNeededMaterials.length} 项待补</span></summary>
    <div class="breaking-fact-body">
      <div class="breaking-fact-summary"><b>事件摘要</b><p>${escapeHtml(analysis.eventSummary || "")}</p></div>
      <div class="breaking-fact-grid">
        <section class="breaking-fact-block">
          <div class="breaking-fact-head"><h4>已确认事实</h4><span>${breakingConfirmedFacts.length}</span></div>
          <ul>${breakingConfirmedFacts.map((item) => `<li>${escapeHtml(item.claim)}</li>`).join("") || '<li class="breaking-fact-empty">暂无可确认事实</li>'}</ul>
        </section>
        <section class="breaking-fact-block">
          <div class="breaking-fact-head"><h4>尚未核实的主张</h4><span>${breakingClaims.length}</span></div>
          <ul>${breakingClaims.map((item) => `<li><p>${escapeHtml(item.claim || String(item))}</p>${item.speaker ? `<small>来源：${escapeHtml(item.speaker)}</small>` : ""}</li>`).join("") || '<li class="breaking-fact-empty">暂无单列待核实主张</li>'}</ul>
        </section>
      </div>
      <div class="breaking-fact-gaps">
        <section class="breaking-fact-block">
          <div class="breaking-fact-head"><h4>来源风险与缺口</h4><span>${breakingSourceIssues.length}</span></div>
          <ul>${breakingSourceIssues.map((item) => `<li>${escapeHtml(item)}</li>`).join("") || '<li class="breaking-fact-empty">当前没有明确缺口</li>'}</ul>
        </section>
        <section class="breaking-fact-block">
          <div class="breaking-fact-head"><h4>建议补充材料</h4><span>${breakingNeededMaterials.length}</span></div>
          <ul>${breakingNeededMaterials.map((item) => `<li>${escapeHtml(item)}</li>`).join("") || '<li class="breaking-fact-empty">当前没有额外待补材料</li>'}</ul>
        </section>
      </div>
    </div>
  </details>` : "";
  const breakingProcessSection = isBreaking ? `<details class="drawer-section record-process" data-section="ai-pipeline"${!analysis || breakingRunning ? " open" : ""}><summary>研判过程 <span id="record-process-state">${escapeHtml(breakingProcessState)}</span></summary>
    <section class="ai-pipeline-section breaking-process-card">
      <div class="pipeline-heading"><div><span class="kicker">BREAKING FLOW</span><h3>突发专项研判</h3></div></div>
      <div class="pipeline-steps curated-research-steps breaking-process-steps">
        <div data-pipeline-step="collect" class="${breakingCollected ? "done" : breakingRunning ? "active" : ""}"><b>01</b><span>素材抓取<small>${breakingMaterialOk}/${materialLinks.length} 条已抓取</small></span></div>
        <div data-pipeline-step="facts" class="${analysis ? "done" : breakingRunning ? "active" : ""}"><b>02</b><span>事实核验<small>${analysis ? `已确认 ${breakingConfirmedFacts.length} 条 · 待核实 ${breakingClaims.length} 条` : "等待阅读素材"}</small></span></div>
        <div data-pipeline-step="score" class="${analysis ? "done" : breakingRunning ? "active" : ""}"><b>03</b><span>独立评分<small>${analysis ? `文章 ${breakingScoreValue(analysis.article?.finalScore)} · 图文 ${breakingScoreValue(analysis.social?.finalScore)} · 贴文 ${breakingScoreValue(micro?.finalScore)}` : "文章 / 图文 / 贴文三方向"}</small></span></div>
        <div data-pipeline-step="route" class="${analysis ? "active" : ""}"><b>04</b><span>分流确认<small>${analysis ? "待确认分流" : "等待研判完成"}</small></span></div>
      </div>
      ${analysis ? "<p>围绕本专题素材抓取正文、核对事实、分别计算文章 / 图文 / 贴文适配度，再确认写入哪些工作台。</p>" : '<p class="breaking-process-lead">系统将抓取全部素材、核对事实，并分别计算文章、图文与贴文适配度；点击右上角「分析素材」开始。</p>'}
      <p class="muted action-hint">突发专项研判独立于常规五阶段，不产出常规文章 F 与图文 G_social；下方流转来自本次分析结果。</p>
      <div class="research-flow-host" data-breaking-flow></div>
      ${latestBreakingRun?.status === "failed" ? `<div class="pipeline-error"><b>最近任务失败 · 突发研判</b><span>${escapeHtml(latestBreakingRun.error || latestBreakingRun.progress)}</span></div>` : ""}
    </section>
  </details>` : "";
  const curatedPipelineStepsHtml = `<div class="pipeline-steps curated-research-steps">${curatedSteps.map((step) => `<div data-pipeline-step="${step.key}" class="${step.status}"><b>${step.number}</b><span>${escapeHtml(step.label)}<small>${escapeHtml(step.detail)}</small></span></div>`).join("")}</div>`;
  const legacyPipelineStepsHtml = `<div class="pipeline-steps"><div data-pipeline-step="collect" class="${stepClass("collect")}"><b>01</b><span>采集<small>${batch.freshness?.fresh ?? batch.hotspots.length} 条有效${batch.freshness?.paperCount ? ` · 论文按 ${batch.freshness.paperMaxAgeHours} 小时` : ""}${batch.freshness?.stale ? ` · ${batch.freshness.stale} 条旧闻归档` : ""}</small></span></div><i>→</i><div data-pipeline-step="tag" class="${stepClass("tag")}"><b>02</b><span>语义打标<small>${ai.tagged} / ${ai.total}</small></span></div><i>→</i><div data-pipeline-step="event-cards" class="${stepClass("eventCards")}"><b>03</b><span>事件卡<small>${cards.count} / ${cards.total}</small></span></div><i>→</i><div data-pipeline-step="research" class="${stepClass("research")}"><b>04</b><span>事件研判<small>${researchDone ? "已完成" : "Top-K 研判与选题生成"}</small></span></div></div>`;
  const pipelineStepsHtml = isCurated ? curatedPipelineStepsHtml : legacyPipelineStepsHtml;
  const curatedAiSection = !isBreaking ? `<section class="drawer-section ai-pipeline-section" data-section="ai-pipeline"><div class="pipeline-heading"><div><span class="kicker">AI NEWSROOM FLOW</span><h3>${isCurated ? "全量深研流程" : "打标与事件研判"}</h3></div>${workspace ? "" : `<select id="batch-ai-provider" aria-label="创作记录模型">${providerOptions(preferred)}</select>`}</div>
      ${pipelineStepsHtml}
      <p>${isCurated ? "按“事实研究 → 主线提炼 → 创作角度推演 → 表达形式决策 → 统一选题推荐”五阶段推进；全部选入事件都会执行联网深研，不设轻量初筛、热度配额或 Top-K 淘汰。" : "打标覆盖全量热点，生成事件语义指纹、地区、风险和预评估证据；研判随后完成全量聚类、核心 8 条 + 黑马 2 条的 Top-K 研判与选题生成。"}</p>
      <p class="muted action-hint">${isCurated ? "优先复用已就绪的雷达标签与事件卡，只为缺失素材补全并调用 LLM；调用量随选入事件数增加。" : "打标、事件卡与研判均调用 LLM（按所选服务商计费）；研判可能使用联网搜索，会向搜索服务商发送查询词。"}</p>
      ${workspace ? "" : `<div class="pipeline-actions"><div class="pipeline-next"><small>当前下一步</small>${pipelinePrimaryAction}</div></div>`}
      ${isCurated && curatedReuse ? (reuseAll
        ? `<p class="curated-reuse-note is-ready" data-curated-reuse="ready">已预检：<strong>${curatedReuse.reusableCards}/${curatedReuse.total}</strong> 条素材可直接复用雷达事件卡${curatedReuse.fallbackTags ? `；其中 ${curatedReuse.reuseRadarTags} 条复用雷达标签，${curatedReuse.fallbackTags} 条由事件卡与事实生成最小标签` : "，雷达标签全部复用"}。点击开始后不会重新调用打标或事件卡生成，直接进入深研。</p>`
        : `<p class="curated-reuse-note is-partial" data-curated-reuse="partial">已预检：<strong>${curatedReuse.reusableCards}/${curatedReuse.total}</strong> 条素材可复用雷达事件卡，${curatedReuse.needCompletion} 条缺少事件卡或事实；开始后只会为缺失素材补全标签与事件卡。</p>`) : ""}
      ${!isCurated && ai.tagged < ai.total && ai.total ? `<small class="pipeline-gate">还差 ${ai.total - ai.tagged} 条完整语义标注，完成后才能进入事件研判。</small>` : ""}
      ${latestAiRun?.status === "failed" ? `<div class="pipeline-error"><b>最近任务失败 · ${escapeHtml(latestAiRun.type)}</b><span>${escapeHtml(latestAiRun.error || latestAiRun.progress)}</span></div>` : ""}
    </section>` : "";
  const legacyRetiredSection = `<section class="drawer-section legacy-flow-retired" data-section="ai-pipeline"><div class="pipeline-heading"><div><span class="kicker">LEGACY FLOW RETIRED</span><h3>旧采集与研判流程已下线</h3></div></div><p>此记录由旧采集批次创建，不再提供采集、打标、事件卡和研判操作。已有候选与产物仍可在“选题池”和“本记录产物”查看；新的创作请从 <a href="#radar">热点雷达</a> 选择事件后建立创作记录。</p></section>`;
  const regularAiSection = isLegacy ? legacyRetiredSection : curatedAiSection;
  const lifecycleActions = lifecycle === "archived"
    ? `<button class="outline-button" data-batch-lifecycle="active">重新打开创作记录</button><button class="ghost-button danger" data-batch-delete>彻底删除</button>`
    : lifecycle === "completed"
      ? `<button class="ghost-button" data-batch-lifecycle="active">重新打开</button><button class="primary-button" data-batch-lifecycle="archived">归档创作记录</button>`
      : `<button class="${researchDone ? "primary-button" : "outline-button"}" data-batch-lifecycle="completed">标记完成</button>`;
  const curatedPoolSummary = curatedWorkspace
    ? `<section class="drawer-section" id="record-pool-summary"${preResearch ? " hidden" : ""}><h3>选题池</h3><p>正在读取候选…</p></section>`
    : "";
  const regularPoolSummary = workspace && !isCurated
    ? '<section class="drawer-section" id="record-pool-summary"><h3>选题池</h3><p>正在读取候选…</p></section>'
    : "";
  const researchFlowHtml = workspace && isCurated ? `<div class="research-flow-host" data-research-flow>${renderResearchFlowHtml(batch.research_flow)}</div>` : "";
  const curatedProcessSection = curatedWorkspace
    ? `<details class="drawer-section record-process" data-section="ai-pipeline"${preResearch ? " open" : ""}><summary>研判过程 <span id="record-process-state">${escapeHtml(curatedProcessSummary)}</span></summary>${regularAiSection}${researchFlowHtml}</details>`
    : `${regularAiSection}${researchFlowHtml}`;
  const artifactsSection = `<section class="drawer-section"><h3>本记录产物</h3><p>${batch.artifacts.length} 份已索引产物 · ${batch.hotspots.length} 条热点</p>
      ${batch.artifacts.filter(item=>["creative-expression-decisions.json","creative-recommendations.json"].includes(item.name)).map(item=>`<a href="/api/artifacts/${encodeURIComponent(item.id)}/preview" target="_blank" rel="noopener">${item.name==="creative-expression-decisions.json"?"查看表达形式决策":"查看统一选题推荐与分流理由"}</a>`).join("")}
    </section>`;
  const logsSection = workspace
    ? `<details class="drawer-section record-logs" data-section="logs"${curatedWorkspace && preResearch ? " open" : ""}><summary>执行日志</summary><div class="job-console" id="job-console">等待任务…</div></details>`
    : `<section class="drawer-section" data-section="logs"><h3>执行日志</h3><div class="job-console" id="job-console">等待任务…</div></section>`;
  const showArtifacts = !curatedWorkspace || researchDone || batch.artifacts.length > 0;
  const sectionHtml = {
    notes: isCurated ? curatedRecordNotes(batch, { part: workspace ? "intent" : "all" }) : "",
    pool: curatedPoolSummary,
    materials: intakeSection,
    context: isBreaking && batch.note ? `<details class="drawer-section record-materials"><summary>导入说明 <span>系统生成</span></summary>${breakingNoteHtml(batch.note)}</details>` : workspace && isCurated ? curatedRecordNotes(batch, { part: "context" }) : "",
    sources: "",
    failures: isLegacy ? "" : `${pipelineFailureSection}${breakingAnalysisSection}`,
    facts: breakingFactsSection,
    process: isBreaking ? breakingProcessSection : curatedWorkspace ? curatedProcessSection : regularAiSection,
    regularPool: regularPoolSummary,
    logs: logsSection,
    artifacts: showArtifacts ? artifactsSection : "",
  };
  const sectionOrder = curatedWorkspace && preResearch
    ? ["notes", "pool", "failures", "process", "logs", "materials", "context", "artifacts"]
    : isBreaking
      ? (analysis ? ["failures", "facts", "materials", "context", "process", "logs", "artifacts"] : ["failures", "process", "materials", "context", "logs", "artifacts"])
    : curatedWorkspace
      ? ["notes", "pool", "materials", "context", "failures", "process", "logs", "artifacts"]
      : ["notes", "pool", "materials", "context", "sources", "failures", "process", "regularPool", "artifacts", "logs"];
  const detail = $(workspace ? "#record-detail" : "#batch-detail");
  detail.innerHTML = `<div class="drawer-inner${isBreaking ? " breaking-record" : ""}">
    <header class="drawer-head ${workspace ? "record-header" : ""}">
      <div class="record-heading-copy"><span class="kicker">${escapeHtml(batch.batch_date)} · ${isBreaking ? "突发专题" : "创作记录"}</span><h2>${escapeHtml(batchDisplayTitle(batch))}</h2>
        ${isCurated || isBreaking ? "" : `<p>${escapeHtml((batch.note || "").replace(/创作批次/g, "创作记录"))}</p>`}
        <div class="record-status-line"><span class="record-status-badge">${escapeHtml(statusLabel)}</span><span id="record-current-stage">当前阶段 · ${escapeHtml(currentStageLabel)}</span>
          ${["running", "queued"].includes(latestAiRun?.status) ? `<span role="status">${latestAiRun.status === "queued" ? "任务排队中" : "任务执行中"}</span>` : ""}</div>
      </div>
      <div class="record-header-actions">${workspace && lifecycle === "active" && (isBreaking || isCurated) ? `<label class="record-model">研判模型<select id="batch-ai-provider" aria-label="创作记录模型">${providerOptions(preferred)}</select></label>${isBreaking ? `<button class="${analysis ? "outline-button" : "primary-button"}" data-breaking-analyze>${analysis ? "重新研判" : "分析素材"}</button>` : researchDone ? '<button class="outline-button" data-ai-auto-rerun title="重新执行五阶段深度研判">重新研判</button>' : pipelinePrimaryAction}` : ""}
        <div class="batch-lifecycle-actions">${lifecycleActions}</div>
        ${workspace ? "" : '<button class="close-button" data-close-drawer aria-label="关闭创作记录详情">×</button>'}
      </div>
    </header>

    ${sectionOrder.map((key) => sectionHtml[key]).join("\n    ")}
  </div>`;
  syncRouteButton(detail);
  syncBreakingSummaryToggles(detail);
  if (isBreaking && latestAiRun?.type === "breaking-analysis" && ["running", "queued"].includes(latestAiRun.status)) {
    startBreakingAnalysis(latestAiRun.id).catch(error => toast(error.message, "error"));
  }
  // 轮询刷新会重复调用 openBatch；对话框已打开时不能再次 showModal（会抛 InvalidStateError）
  const drawer = $("#batch-drawer");
  if (!workspace && !drawer.open) drawer.showModal();
  if (mode === "archive" || lifecycle === "archived") {
    const secs = detail.querySelectorAll(".drawer-section");
    secs.forEach((s) => {
      const section = s.dataset.section;
      if (!workspace && (section === "intake" || section === "logs")) { s.style.display = "none"; }
      else if (section === "ai-pipeline") {
        s.querySelectorAll(".pipeline-actions,.pipeline-gate,.pipeline-error,#batch-ai-provider").forEach((b) => { b.style.display = "none"; });
      }
    });
  }
  if (workspace && (!isBreaking || analysis)) {
    const root = detail.querySelector("#record-pool-summary");
    const tracks = [
      { track: "article", label: "文章", route: "overview" },
      { track: "social_cards", label: "图文", route: "overview/social" },
      { track: "micro_post", label: "贴文", route: "micro-editor" },
    ];
    const results = await Promise.allSettled(tracks.map(({ track }) =>
      request(`/api/batches/${encodeURIComponent(id)}/candidates?track=${track}`)));
    if (!root?.isConnected || state.activeBatchId !== id) return;
    if (isBreaking) {
      const drawerInner = root.closest(".drawer-inner");
      const rowsByTrack = Object.fromEntries(tracks.map(({ track }, index) => {
        const result = results[index];
        return [track, result.status === "fulfilled" && Array.isArray(result.value) ? result.value : null];
      }));
      drawerInner?.querySelectorAll(".breaking-pool-link").forEach((slot, index) => {
        const { track } = tracks[index];
        slot.innerHTML = renderBreakingCardActionHtml({ track, rows: rowsByTrack[track], analysis, canBreakingTool });
      });
      const flowHost = drawerInner?.querySelector("[data-breaking-flow]");
      if (flowHost) flowHost.innerHTML = renderBreakingFlowHtml({ analysis, candidates: rowsByTrack });
      const candidateTotal = Object.values(rowsByTrack).reduce((sum, rows) => sum + (Array.isArray(rows) ? rows.length : 0), 0);
      const routeStep = drawerInner?.querySelector('[data-pipeline-step="route"]');
      if (routeStep) {
        routeStep.classList.toggle("done", candidateTotal > 0);
        routeStep.classList.toggle("active", candidateTotal === 0 && Boolean(analysis));
        const small = routeStep.querySelector("small");
        if (small) small.textContent = candidateTotal > 0 ? `已分流 ${candidateTotal} 条` : analysis ? "待确认分流" : "等待研判完成";
      }
      const routeBox = drawerInner?.querySelector("[data-breaking-route-box]");
      if (routeBox) {
        const selectableCount = drawerInner.querySelectorAll('input[name="breakingRoute"]:enabled').length;
        routeBox.hidden = selectableCount === 0;
        const title = routeBox.querySelector("[data-breaking-route-title]");
        const hint = routeBox.querySelector("[data-breaking-route-hint]");
        const action = routeBox.querySelector("[data-breaking-route]");
        if (candidateTotal > 0) {
          if (title) title.textContent = "继续分流其他方向";
          if (hint) hint.textContent = `已将 ${candidateTotal} 个方向写入工作台；如需追加，可在上方未入池的卡片底部勾选后确认，写入后不可撤销。`;
          if (action) action.textContent = "确认追加分流";
        } else {
          if (title) title.textContent = "确认分流方向";
          if (hint) hint.textContent = "在卡片底部勾选要写入的工作台后确认，写入后不可撤销。";
          if (action) action.textContent = "确认分流";
        }
      }
      syncRouteButton(drawerInner);
      syncBreakingSummaryToggles(detail);
      return;
    }
    if (results.every(result => result.status === "fulfilled" && Array.isArray(result.value) && !result.value.length)) {
      if (!researchDone) {
        root.hidden = true;
        return;
      }
    }
    root.hidden = false;
    root.innerHTML = `<div class="record-results-heading"><h3>选题结果</h3><p>文章和图文进入选题池，贴文可直接编辑。</p></div><div class="record-result-grid">${results.map((result, index) => {
      const rows = result.status === "fulfilled" && Array.isArray(result.value) ? result.value : null;
      const { label, route, track } = tracks[index];
      const titles = (rows || []).slice(0, 3).map(row => escapeHtml(row.event_conclusion || row.hotspot_title || row.candidate_id || "未命名候选"));
      return `<article class="record-result-card"><div class="record-result-card-head"><h4>${label}选题</h4><span>${rows ? rows.length + " 个候选" : "读取失败"}</span></div>
        ${titles.length ? `<ul>${titles.map(title => `<li>${title}</li>`).join("")}${rows.length > 3 ? `<li class="record-candidate-more">另有 ${rows.length - 3} 条，进入${label}${route === "micro-editor" ? "编辑" : "池"}查看全部</li>` : ""}</ul>` : `<p>${rows ? (track === "micro_post" ? "暂无贴文候选。旧记录可重新研判以评估贴文。" : "暂无候选，研判结果将在此展示。") : "候选读取失败，请刷新页面重试。"}</p>`}
        ${titles.length || track === "micro_post" ? `<button type="button" class="text-button" data-go="${route}">进入${label}${route === "micro-editor" ? "编辑" : "池"} →</button>` : ""}</article>`;
    }).join("")}</div>`;
  }
}

async function updateBatchLifecycle(lifecycleStatus) {
  const batch=state.currentBatch;
  if(!batch)return;
  const actionLabel={completed:"标记完成",archived:"归档",active:"重新打开"}[lifecycleStatus]||"更新";
  if(lifecycleStatus==="archived"&&!await confirmAction("归档后，该创作记录将不再出现在当前创作记录选择器中，但数据和产物仍可在创作管理中查询。",{confirmText:"确认归档"}))return;
  const updated=await request(`/api/batches/${encodeURIComponent(batch.id)}`,{method:"PATCH",body:JSON.stringify({lifecycleStatus})});
  state.currentBatch=updated;
  if(["completed","archived"].includes(lifecycleStatus)&&state.activeBatchId===batch.id)state.activeBatchId="";
  $("#batch-drawer").close();
  toast(`创作记录已${actionLabel}`);
  const currentView=document.querySelector(".nav-item.active")?.dataset.view;
  if(currentView==="batches")await window.go("batches");
  else await loadOverview();
}

// 彻底删除已归档创作记录：先拉取影响范围（数据库计数 + 产物目录）展示，确认后带确认头删除。
// 不可恢复；可恢复的删除请用「归档」。
async function deleteBatchPermanently() {
  const batch=state.currentBatch;
  if(!batch)return;
  const impact=await request(`/api/batches/${encodeURIComponent(batch.id)}/delete-impact`);
  const counts=impact.counts||{};
  const dirs=(impact.directories||[]).filter((item)=>item.exists&&!item.skipped);
  const skippedDirs=(impact.directories||[]).filter((item)=>item.skipped);
  const lines=[
    `热点 ${counts.hotspots??0} 条 · 候选 ${counts.candidates??0} 个 · 文档 ${counts.documents??0} 篇`,
    `采集记录 ${(counts.sourceRuns??0)+(counts.subscriptionRuns??0)} 条 · 模型调用审计 ${counts.modelCalls??0} 条（审计脱钩保留）`,
    dirs.length?`产物目录 ${dirs.length} 个（${dirs.reduce((sum,item)=>sum+item.files,0)} 个文件）将一并删除`:"无产物目录需要删除",
  ];
  if(skippedDirs.length)lines.push(`另有 ${skippedDirs.length} 个与其他创作记录共享的遗留目录将保留`);
  if(!await confirmAction(`彻底删除创作记录「${batchDisplayTitle(batch)}」？此操作不可恢复，建议先在「设置与数据」导出备份。\n${lines.join("\n")}`,{confirmText:"彻底删除"}))return;
  await request(`/api/batches/${encodeURIComponent(batch.id)}`,{method:"DELETE",confirmation:"batch-delete"});
  if(state.activeBatchId===batch.id)state.activeBatchId="";
  state.currentBatch=null;
  $("#batch-drawer").close();
  toast("创作记录已彻底删除");
  const currentView=document.querySelector(".nav-item.active")?.dataset.view;
  if(currentView==="batches")await window.go("batches");
  else await window.go("dashboard");
}

// 任务启动后把控制台滚动到可见位置，避免日志输出在抽屉最底部被埋
function showJobConsole(message) {
  const consoleNode = $("#job-console");
  if (!consoleNode) return;
  consoleNode.textContent = message;
  consoleNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function setPipelineStep(name, status, detail) {
  const step = document.querySelector(`[data-pipeline-step="${name}"]`);
  if (!step) return;
  step.classList.remove("active", "done");
  if (status) step.classList.add(status);
  const small = step.querySelector("small");
  if (small && detail != null) small.textContent = detail;
}

function syncBreakingSummaryToggles(root = document) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll(".breaking-result-summary-wrap").forEach((wrap) => {
    if (wrap.classList.contains("is-expanded")) return;
    const summary = wrap.querySelector(".breaking-result-summary");
    const toggle = wrap.querySelector("[data-breaking-summary-toggle]");
    if (!summary || !toggle) return;
    toggle.hidden = summary.scrollHeight <= summary.clientHeight + 2;
  });
}

async function refreshPipelineSteps(job) {
  const batchId = job.batchId || job.batch_id;
  if (!batchId || !document.querySelector(".pipeline-steps")) return;
  const batch = await request(`/api/batches/${encodeURIComponent(batchId)}`);
  state.currentBatch = batch;
  if (String(state.activeBatchId) === String(batchId)) {
    const flowHost = document.querySelector("#record-detail [data-research-flow]");
    if (flowHost) flowHost.innerHTML = renderResearchFlowHtml(batch.research_flow);
  }
  const ai = batch.ai_status || { tagged: 0, total: batch.hotspots.length, latestResearch: null };
  const cards = batch.event_cards || { count: 0, total: 0 };
  const isCurated = batch.curation_mode === "radar";
  const collectRunning = job.type === "collect" && job.status === "running";
  const autoRunning = job.type === "auto" && job.status === "running";
  const autoPhase = autoRunning ? job.phase : "";
  const collected = !collectRunning && batch.hotspots.length > 0;
  const tagged = ai.total > 0 && ai.tagged >= ai.total;
  const cardsReady = cards.total > 0 && cards.count >= cards.total;
  const researchDone = ai.latestResearch?.status === "completed";

  if (isCurated) {
    const steps = curatedResearchSteps({ researchDone, job });
    for (const step of steps) setPipelineStep(step.key, step.status, step.detail);
    const allDone = steps.every((step) => step.status === "done");
    const active = steps.find((step) => step.status === "active");
    const running = job.status === "running" || job.status === "queued";
    const stageLabel = document.getElementById("record-current-stage");
    if (stageLabel) {
      stageLabel.textContent = `当前阶段 · ${allDone ? "研判已完成"
        : active ? `深度研判中 · ${active.number} ${active.label}`
          : job.status === "failed" ? "研判失败" : running ? "准备研判" : "待研判"}`;
    }
    const stateLabel = document.getElementById("record-process-state");
    if (stateLabel) {
      stateLabel.textContent = allDone ? "已完成"
        : active ? `进行中 · ${active.number} ${active.label}`
          : job.status === "failed" ? "待处理"
            : running ? (job.status === "queued" ? "排队中" : "进行中") : "待研判";
    }
    return;
  }
  setPipelineStep("collect", collectRunning ? "active" : collected ? "done" : "",
    `${batch.freshness?.fresh ?? batch.hotspots.length} 条有效${batch.freshness?.paperCount ? ` · 论文按 ${batch.freshness.paperMaxAgeHours} 小时` : ""}${batch.freshness?.stale ? ` · ${batch.freshness.stale} 条旧闻归档` : ""}`);
  setPipelineStep("tag", autoPhase === "tag" ? "active" : tagged ? "done" : ai.tagged > 0 ? "active" : "", `${ai.tagged} / ${ai.total}`);
  setPipelineStep("event-cards", autoPhase === "event-cards" ? "active" : autoPhase === "tag" ? "" : cardsReady ? "done" : cards.count > 0 ? "active" : "", `${cards.count} / ${cards.total}`);
  setPipelineStep("research", autoPhase === "research" ? "active" : autoPhase ? "" : researchDone ? "done" : ai.latestResearch?.status === "running" ? "active" : "",
    researchDone && !autoPhase ? "已完成" : isCurated ? "事件深研，工具核验" : "Top-K 研判与选题生成");
}

export async function startCollection() {
  const job = await request(`/api/batches/${encodeURIComponent(state.currentBatch.id)}/collect`, { method: "POST", body: JSON.stringify({ maxAgeHours: Number($("#collect-max-age")?.value) || undefined }) });
  showJobConsole("任务已入队…");
  pollJob(job.id);
}

export async function startBatchAi(type) {
  const pendingCollectionFailures=(state.currentBatch?.pipeline_failures||[]).filter((item)=>item.stage==="collect"&&(item.status==="open"||item.status==="retrying"));
  if(pendingCollectionFailures.length)return toast(`仍有 ${pendingCollectionFailures.length} 个采集源失败，请先重试或跳过`,"error");
  const provider = $("#batch-ai-provider")?.value;
  if (!provider) return toast("请先在运行与配置 → 模型接入中配置服务商");
  // 重打会覆盖全部已有语义标注，因此在创作记录工作流中统一执行二次确认。
  if (type === "retag" && !await confirmAction("重新打标将覆盖本创作记录全部已有语义标注，是否继续？", { confirmText: "重新打标" })) return;
  if (type === "event-cards-force" && !await confirmAction("这会覆盖本创作记录全部已有事件卡并重新调用模型，是否继续？", { confirmText: "重新生成全部" })) return;
  const path = type === "research" ? "research" : type === "event-cards" || type === "event-cards-force" ? "event-cards" : "tag";
  const failedHotspotIds = type === "tag" ? [...new Set((state.currentBatch?.pipeline_failures || [])
    .filter((item) => item.stage === "tag" && item.status === "open" && item.hotspot_id)
    .map((item) => Number(item.hotspot_id)))] : [];
  const payload = { provider, background: true, force: type === "retag" || type === "event-cards-force",
    ...(failedHotspotIds.length ? { hotspotIds: failedHotspotIds } : {}) };
  const job = await request(`/api/batches/${encodeURIComponent(state.currentBatch.id)}/ai/${path}`, { method: "POST", body: JSON.stringify(payload) });
  showJobConsole(type === "research" ? "事件研判任务已入队…" : type === "event-cards-force" ? "全量事件卡重建任务已入队…" : type === "event-cards" ? "事件卡增量生成任务已入队…" : "语义打标任务已入队…");
  pollJob(job.id);
}

export async function startCuratedResearch({ rerun = false, button = null } = {}) {
  const provider = $("#batch-ai-provider")?.value;
  if (!provider) return toast("请先在运行与配置 → 模型接入中配置服务商");
  if (rerun && !await confirmAction("重新研判会重新执行五阶段深度研判，覆盖本记录上一轮的研判产物，并清理未锁定的自动候选；已锁定、写作中、审稿、预览或已发布的候选会保留。将重新调用模型，可能产生费用。是否继续？", { confirmText: "重新研判" })) return;
  if (button) { button.disabled = true; button.textContent = "正在启动…"; }
  try {
    const job = await request(`/api/batches/${encodeURIComponent(state.currentBatch.id)}/ai/auto`, { method: "POST", body: JSON.stringify({ provider }) });
    const processNode = document.querySelector(".record-workspace .record-process");
    const logsNode = document.querySelector(".record-workspace .record-logs");
    if (rerun) {
      if (processNode) processNode.open = true;
      if (logsNode) logsNode.open = true;
      const root = document.getElementById("record-pool-summary");
      if (root) root.hidden = true;
      const stageNode = document.getElementById("record-current-stage");
      if (stageNode) stageNode.textContent = "当前阶段 · 准备研判";
    }
    showJobConsole("创作记录深度研判已入队；将按“事实研究 → 主线提炼 → 创作角度推演 → 表达形式决策 → 统一选题推荐”推进…");
    if (processNode) processNode.scrollIntoView({ behavior: "smooth", block: "start" });
    pollJob(job.id);
  } catch (error) {
    if (button) { button.disabled = false; button.textContent = "重新研判"; }
    throw error;
  }
}

export async function startBreakingAnalysis(existingId) {
  const root = $("#record-detail .breaking-record");
  const button = root?.querySelector("[data-breaking-analyze]");
  if (!button || button.disabled) return;
  const model = root.querySelector("#batch-ai-provider");
  const provider = model?.value;
  if (!existingId && !provider) return toast("请先在运行与配置 → 模型接入中配置服务商", "error");
  const batchId = state.currentBatch.id;
  const active = () => root.isConnected && state.activeBatchId === batchId && $("#view-dashboard.active");
  const log = root.querySelector("#job-console");
  const panel = log.closest("details");
  const setBreakingStep = (name, status, detail) => {
    const step = root.querySelector(`[data-pipeline-step="${name}"]`);
    if (!step?.classList) return;
    step.classList.remove("active", "done");
    if (status) step.classList.add(status);
    const small = step.querySelector("small");
    if (small && detail != null) small.textContent = detail;
  };
  const stage = root.querySelector("#record-current-stage");
  const label = button.textContent;
  const stageText = stage.textContent;
  stage.setAttribute("role", "status");
  button.disabled = true;
  model.disabled = true;
  syncRouteButton(root);
  panel.open = true;
  const processPanel = root.querySelector(".record-process");
  if (processPanel) processPanel.open = true;
  const routeStep = root.querySelector('[data-pipeline-step="route"]');
  if (routeStep) {
    routeStep.classList.remove("done", "active");
    const routeDetail = routeStep.querySelector("small");
    if (routeDetail) routeDetail.textContent = "等待本次研判完成";
  }
  button.textContent = existingId ? "研判中…" : "提交中…";
  stage.textContent = log.textContent = existingId ? "正在读取研判进度…" : "正在提交突发研判任务…";
  if (!existingId) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  let id = existingId;
  let finished = false;
  try {
    if (!id) {
      const job = await request(`/api/batches/${encodeURIComponent(batchId)}/ai/breaking-analysis`, { method: "POST", body: JSON.stringify({ provider }) });
      id = job.id;
      if (!active()) return;
      toast("突发研判已入队，执行日志已展开");
      stage.textContent = log.textContent = "任务已入队，等待研判…";
    }
    while (active()) {
      const job = await request(`/api/jobs/${id}`);
      if (!active()) return;
      const queued = job.status === "queued";
      const pending = queued || job.status === "running";
      const output = (job.logs || []).map(line => `${formatTime(line.at)}  ${line.message}`).join("\n");
      button.textContent = queued ? "排队中…" : "研判中…";
      stage.textContent = queued ? "任务排队中" : root.querySelector(".breaking-route-box") ? "正在研判，当前显示上次结果" : "正在分析素材";
      const processState = root.querySelector("#record-process-state");
      if (processState) processState.textContent = queued ? "排队中" : "研判中";
      if (!queued) {
        const progressText = `${job.progress || ""}\n${output}`;
        const collecting = /抓取素材|开始抓取/.test(progressText)
          && !/素材抓取完成|建立事实基座|正在核验来源|取得 \d+ 篇正文|创作评分完成/.test(progressText);
        if (collecting) {
          setBreakingStep("collect", "active", "正在抓取素材正文");
        } else {
          setBreakingStep("collect", "done");
          setBreakingStep("facts", "active", "正在核对事实与来源");
          setBreakingStep("score", "active", "正在计算三方向评分");
        }
      }
      log.textContent = output || job.progress || button.textContent;
      log.scrollTop = log.scrollHeight;
      if (!pending) {
        finished = true;
        const ok = job.status === "completed";
        const message = ok ? "突发研判完成，已更新评分" : job.status === "cancelled" ? "突发研判已取消" : "研判失败：" + (job.error || "未取得有效结果");
        const finalLog = [output || job.progress, message].filter(Boolean).join("\n");
        log.textContent = finalLog;
        stage.textContent = message;
        await loadOverview();
        if (state.activeBatchId !== batchId || !$("#view-dashboard.active")) return;
        const updated = $("#record-detail .breaking-record #job-console");
        if (updated) {
          updated.closest("details").open = panel.open;
          updated.textContent = finalLog;
          updated.scrollTop = updated.scrollHeight;
        }
        toast(message, ok ? "success" : "error");
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } catch (error) {
    const reason = finished ? "刷新研判结果失败" : id ? "进度读取失败，任务可能仍在运行，请刷新查看" : "研判提交失败";
    if (active()) {
      stage.textContent = reason;
      log.textContent += "\n" + reason + "：" + error.message;
      log.scrollTop = log.scrollHeight;
    }
    throw new Error(reason + "：" + error.message);
  } finally {
    button.disabled = false;
    button.textContent = label;
    model.disabled = false;
    if (!active()) stage.textContent = stageText;
    syncRouteButton(root);
  }
}

function syncRouteButton(root) {
  const button = root?.querySelector("[data-breaking-route]");
  if (button) button.disabled = !!root.querySelector("[data-breaking-analyze]:disabled") || !root.querySelector("input[name=breakingRoute]:checked:enabled");
}

export async function confirmBreakingRoute() {
  const tracks = $$("input[name=breakingRoute]:checked:enabled", $("#record-detail")?.querySelector(".drawer-inner") || $("#batch-detail")).map((item) => item.value);
  if (!tracks.length) return toast("请至少选择一个进入方向");
  const trackLabel = tracks.map((track) => track === "micro_post" ? "贴文编辑" : track === "article" ? "文章池" : "图文池").join("与");
  const confirmMicroReview = tracks.includes("micro_post") && !!$("#record-detail [data-needs-review]:checked");
  const notice = confirmMicroReview ? "贴文研判建议暂缓，手动入池将标记为需核验。请在写作前核对原始来源。\n" : "";
  // 分流会把突发专题写入选题池，属于不可逆写入，统一走二次确认
  if (!await confirmAction(`${notice}确认将突发专题写入${trackLabel}？写入后不可撤销。`, { confirmText: "确认分流" })) return;
  await request(`/api/batches/${encodeURIComponent(state.currentBatch.id)}/breaking-analysis/route`, { method: "POST", body: JSON.stringify({ tracks, confirmMicroReview }) });
  toast(`分流成功，已进入${trackLabel}`);
  await openBatch(state.currentBatch.id);
}

export async function addBreakingMaterials() {
  const input = $("#breaking-more-materials");
  const urls = String(input?.value || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  if (!urls.length) return toast("请输入素材链接");
  await request(`/api/batches/${encodeURIComponent(state.currentBatch.id)}/breaking-materials`, { method: "POST", body: JSON.stringify({ urls }) });
  toast("素材已补充，请重新执行突发分析");
  await openBatch(state.currentBatch.id);
}

export async function pollJob(id) {
  clearTimeout(state.jobTimer);
  try {
    const job = await request(`/api/jobs/${id}`);
    const logs = job.logs ?? [{ at: job.updated_at || new Date().toISOString(), message: job.progress }];
    const output = logs.map((line) => `${formatTime(line.at)}  ${line.message}`).join("\n") || job.progress;
    ["#job-console", "#production-job-console"].forEach((selector) => {
      const consoleNode = $(selector); if (!consoleNode) return;
      consoleNode.textContent = output; consoleNode.scrollTop = consoleNode.scrollHeight;
    });
    await refreshPipelineSteps(job).catch(() => {});
    if (job.status === "running" || job.status === "queued") {
      state.jobTimer = setTimeout(() => pollJob(id), 1200);
      return;
    }
    if (job.type === "article-image-pipeline") {
      await loadOverview();
      await window.go("preview");
      const candidateId=String(job.candidateId||job.candidate_id||"daily");
      if(candidateId){
        $("#typeset-candidate").value=candidateId;
        window.renderProductionCandidate(candidateId);
        await window.loadImageWorkspace(candidateId);
      }
      const result=job.result||(()=>{try{return JSON.parse(job.result_json||"{}");}catch{return {};}})();
      if(job.status==="completed"){
        const failed=Number(result.failed||0),needsReview=Number(result.needsReview||0);
        const details=[...(result.failedItems||[]).map((item)=>`${item.imageId} 失败：${item.error}`),...(result.needsReviewItems||[]).map((item)=>`${item.imageId} 待确认：${item.reason}`)];
        const summary=failed||needsReview?`配图流水线完成：${result.completed||0} 张就绪，${failed} 张失败，${needsReview} 张需人工处理。${details.slice(0,2).join("；")}。再次运行会重试缺失项。`:`配图流水线完成：${result.completed||0} 张配图已就绪`;
        toast(summary,failed||needsReview?"error":"success");
      }else toast(`配图任务${job.status==="cancelled"?"已取消":"失败"}：${job.error||"未取得有效结果"}`,"error");
      return;
    }
    if (job.status === "completed" && job.type === "collect" && state.currentBatch?.batch_type !== "breaking") {
      try {
        const batch=await request(`/api/batches/${encodeURIComponent(job.batchId || job.batch_id)}`);
        state.currentBatch=batch;
        const collectionFailures=(batch.pipeline_failures||[]).filter((item)=>item.stage==="collect"&&(item.status==="open"||item.status==="retrying"));
        if(collectionFailures.length){
          toast(`采集完成，但有 ${collectionFailures.length} 个采集源失败；流程已暂停，请先重试或跳过`,"error");
          await loadOverview();
          await openBatch(batch.id);
          return;
        }
        const provider = $("#batch-ai-provider")?.value;
        const autoJob = await request(`/api/batches/${encodeURIComponent(job.batchId || job.batch_id)}/ai/auto`, { method: "POST", body: JSON.stringify({ provider }) });
        toast("采集完成，已自动进入打标与事件研判");
        $("#job-console").textContent = "自动流程已入队…";
        await loadOverview();
        return pollJob(autoJob.id);
      } catch (error) { toast(`采集完成，但自动流程启动失败：${error.message}`, "error"); }
    }
    const successText = job.type === "breaking-analysis" ? "素材分析完成，请查看各方向的入池建议" : job.type === "research" || job.type === "auto" ? "事件研判完成，已进入选题总览" : job.type === "collect" ? "采集完成" : job.type === "event-cards" ? "事件卡已生成" : job.type === "article" ? "完整成稿链已完成" : job.type === "typeset" ? "公众号排版 HTML 已完成" : "AI 打标完成";
    toast(job.status === "completed" ? successText : `任务失败：${job.error || "未取得有效结果"}`);
    await loadOverview();
    const finishedResearch=job.status === "completed" && (job.type === "research" || job.type === "auto");
    if (!finishedResearch && document.querySelector(".nav-item.active")?.dataset.view === "overview") {
      await window.go("overview");
    }
    if (finishedResearch) {
      const finishedId=job.batchId||job.batch_id;
      if(finishedId && state.batches.some(batch=>batch.id===finishedId)){
        state.activeBatchId=finishedId;
        renderBatchSwitcher();
      }
      $("#batch-drawer").close();
      await window.go(finishedId ? `dashboard/record/${encodeURIComponent(finishedId)}` : "dashboard");
    } else if (job.status === "completed" && job.type === "article") {
      await window.go("editor");
      $("#writing-candidate").value = String(job.candidateId);
      $$("input[name=doc-kind]").find((item) => item.value === "final").checked = true;
      window.loadSelectedDocument();
    } else if (job.status === "completed" && job.type === "typeset") {
      await window.go("preview");
      $("#typeset-candidate").value = String(job.candidateId);
      window.renderProductionCandidate(job.candidateId);
      await window.loadImageWorkspace(job.candidateId);
    } else {
      await openBatch(job.batchId || job.batch_id);
    }
  } catch (error) { toast(error.message, "error"); }
}

async function retryPipelineFailure(button) {
  const batch=state.currentBatch;if(!batch)return;
  const failureId=Number(button.dataset.retryPipelineFailure);if(!failureId)return;
  const original=button.textContent;button.disabled=true;button.textContent="重试中…";
  try {
    const provider=document.getElementById("batch-ai-provider")?.value;
    const job=await request(`/api/batches/${encodeURIComponent(batch.id)}/pipeline-failures/${failureId}/retry`,{
      method:"POST",body:JSON.stringify({provider}),
    });
    toast(job?.status === "queued" ? "重试任务已加入队列" : "重试任务已启动");
    await openBatch(batch.id);
  } catch(error) {
    toast(`重试失败：${error.message}`,"error");
    await openBatch(batch.id);
  } finally {
    if(button.isConnected){button.disabled=false;button.textContent=original;}
  }
}

async function decidePipelineFailure(button, action) {
  const batch=state.currentBatch;if(!batch)return;const failureId=Number(button.dataset[`${action}PipelineFailure`]);if(!failureId)return;
  let reason="";
  if(action==="skip"){
    reason=window.prompt(button.dataset.failureStage==="collect"?"可选：填写本创作记录跳过该来源的原因":"填写跳过原因（该对象将不进入本创作记录后续流程）","");
    if(reason===null)return;
    if(button.dataset.failureStage!=="collect"&&!reason.trim())return toast("请填写跳过原因","error");
  }
  button.disabled=true;
  try{
    await request(`/api/batches/${encodeURIComponent(batch.id)}/pipeline-failures/${failureId}/${action}`,{
      method:"POST",body:JSON.stringify({reason}),
    });
    toast(action==="skip"?"已跳过该失败对象，可从历史记录恢复":"已恢复为待处理");
    await openBatch(batch.id);
  }catch(error){toast(`${action==="skip"?"跳过":"恢复"}失败：${error.message}`,"error");button.disabled=false;}
}

// 创作记录抽屉与创作记录 / 突发快评表单的事件绑定（原 app-bind.js 对应片段，由 main.js 启动时调用一次）
export function bindBatchDrawer() {
  document.addEventListener("click", (event) => {
    // 创作管理列表内的生命周期按钮由 batches.js 处理，不能触发行点击打开抽屉。
    if (event.target.closest("[data-ledger-lifecycle], [data-ledger-delete]")) return;
    if (event.target.closest("[data-close-curated-dialog]")) $("#curated-batch-dialog")?.close();
    const dailyRecord = event.target.closest("[data-daily-record]");
    if (dailyRecord) {
      event.preventDefault();
      $("#batch-drawer").close();
      state.activeBatchId = dailyRecord.dataset.dailyRecord;
      window.go(`dashboard/record/${encodeURIComponent(state.activeBatchId)}`);
      return;
    }
    const overviewJump = event.target.closest("[data-batch-overview]");
    if (overviewJump) {
      event.preventDefault();
      state.activeBatchId = overviewJump.dataset.batchOverview;
      renderBatchSwitcher();
      $("#batch-drawer").close();
      window.go(`dashboard/record/${encodeURIComponent(state.activeBatchId)}`);
      return;
    }
    const batch = event.target.closest("[data-batch]");
    // 拖拽选中卡片文本时不触发打开（选区非空说明这次 click 是选中文本后的 mouseup）
    if (batch && !window.getSelection()?.toString()) {
      const mode = document.querySelector(".nav-item.active")?.dataset.view === "batches" ? "archive" : "full";
      openBatch(batch.dataset.batch, mode);
    }
    const failureRetryButton=event.target.closest("[data-retry-pipeline-failure]");
    if(failureRetryButton)retryPipelineFailure(failureRetryButton);
    const failureSkipButton=event.target.closest("[data-skip-pipeline-failure]");
    if(failureSkipButton)decidePipelineFailure(failureSkipButton,"skip");
    const failureReopenButton=event.target.closest("[data-reopen-pipeline-failure]");
    if(failureReopenButton)decidePipelineFailure(failureReopenButton,"reopen");
    if (event.target.closest("[data-ai-tag]")) startBatchAi("tag").catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-ai-auto]")) startCuratedResearch().catch((error) => toast(error.message, "error"));
    const rerunButton = event.target.closest("[data-ai-auto-rerun]");
    if (rerunButton) startCuratedResearch({ rerun: true, button: rerunButton }).catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-ai-retag]")) startBatchAi("retag").catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-ai-event-cards-force]")) startBatchAi("event-cards-force").catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-ai-event-cards]")) startBatchAi("event-cards").catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-ai-research]")) startBatchAi("research").catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-breaking-analyze]")) startBreakingAnalysis().catch((error) => toast(error.message, "error"));
    if (event.target.closest("[data-breaking-route]")) confirmBreakingRoute().catch((error) => toast(error.message, "error"));
    const summaryToggle = event.target.closest("[data-breaking-summary-toggle]");
    if (summaryToggle) {
      const wrap = summaryToggle.closest(".breaking-result-summary-wrap");
      if (wrap) {
        const expanded = wrap.classList.toggle("is-expanded");
        summaryToggle.setAttribute("aria-expanded", String(expanded));
        summaryToggle.textContent = expanded ? "收起" : "展开";
        if (!expanded) syncBreakingSummaryToggles(wrap.parentElement || document);
      }
    }
    if (event.target.closest("[data-breaking-add-material]")) addBreakingMaterials().catch((error) => toast(error.message, "error"));
    const lifecycleButton=event.target.closest("[data-batch-lifecycle]");
    if(lifecycleButton)updateBatchLifecycle(lifecycleButton.dataset.batchLifecycle).catch((error)=>toast(error.message, "error"));
    if (event.target.closest("[data-batch-delete]")) deleteBatchPermanently().catch((error) => toast(error.message, "error"));
  });
  // 整卡 role="button" 的创作记录卡片（如工作台最新创作记录）支持 Enter/Space 打开；
  // 仅当焦点就在卡片本身（event.target 即卡片）时触发，避免吞掉卡片内部真实按钮的按键
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const dailyRecord = event.target instanceof Element && event.target.matches('[data-daily-record][role="button"]') ? event.target : null;
    if (dailyRecord) {
      event.preventDefault();
      $("#batch-drawer").close();
      state.activeBatchId = dailyRecord.dataset.dailyRecord;
      window.go(`dashboard/record/${encodeURIComponent(state.activeBatchId)}`);
      return;
    }
    const card = event.target instanceof Element && event.target.matches('[data-batch][role="button"]') ? event.target : null;
    if (!card) return;
    event.preventDefault();
    const mode = document.querySelector(".nav-item.active")?.dataset.view === "batches" ? "archive" : "full";
    openBatch(card.dataset.batch, mode);
  });
  let breakingSummaryResizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(breakingSummaryResizeTimer);
    breakingSummaryResizeTimer = setTimeout(() => syncBreakingSummaryToggles(document.querySelector("#record-detail") || document), 120);
  }, { passive: true });
  const breakingForm = $("#breaking-batch-form");
  breakingForm.addEventListener("submit", createBreakingBatch);
  breakingForm.addEventListener("input", (event) => {
    if (event.target?.name !== "urls") return;
    const hadGithub = breakingForm.dataset.github === "1";
    const github = syncBreakingDirections();
    if (github && !hadGithub) {
      const tool = breakingForm.querySelector('input[name="requestedTrack"][value="tool_cards"]');
      const social = breakingForm.querySelector('input[name="requestedTrack"][value="social_cards"]');
      if (tool) tool.checked = true;
      if (social) social.checked = false;
    }
  });
  breakingForm.addEventListener("change", (event) => {
    const input = event.target.closest?.('input[name="requestedTrack"]');
    if (!input?.checked) return;
    const other = input.value === "tool_cards" ? "social_cards" : input.value === "social_cards" ? "tool_cards" : "";
    const sibling = other && breakingForm.querySelector(`input[name="requestedTrack"][value="${other}"]`);
    if (sibling) sibling.checked = false;
  });
  document.addEventListener("change", (event) => {
    const input = event.target.closest?.('input[name="breakingRoute"]');
    if (!input) return;
    if (!input.checked) return syncRouteButton(input.closest(".drawer-inner"));
    const other = input.value === "tool_cards" ? "social_cards" : input.value === "social_cards" ? "tool_cards" : "";
    const sibling = other && input.closest(".drawer-inner")?.querySelector(`input[name="breakingRoute"][value="${other}"]`);
    if (sibling) sibling.checked = false;
    syncRouteButton(input.closest(".drawer-inner"));
  });
  $("#curated-batch-form")?.addEventListener("submit", createCuratedBatch);
  $("#curated-batch-form")?.addEventListener("change", (event) => {
    if (event.target?.name === "batchId") {
      toggleCuratedBatchFields();
      const impact = $("#curated-batch-impact");
      if (impact?.querySelector("button")) {
        resetCuratedImpact();
      }
    }
  });
}
