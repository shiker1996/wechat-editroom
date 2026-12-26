import { request } from "../core/http.js";
import { poll as pollTask } from "../core/poll.js";
import { JOB_POLL_INTERVAL_MS } from "../core/constants.js";
import { state } from "../core/state.js";
import { escapeHtml, providerOptions, toast, withLoading, confirmAction, formatTime } from "../core/ui.js";
import { loadSkillSelect, loadStageSkillControls, selectedStageSkills } from "../core/skill-selection.js";
import { jobFailureMessage, jobRetryable } from "../core/job-recovery.js";

// 素材中心的每日早报只负责“选择事件 + 生成”；早报结果、排版/图文编辑与历史生成记录在创作中心。
let bound = false;
let dailyData = null;
let selectedEvents = new Map();
let selectedCategory = "";
let dailyGenerating = false;
let dailyStage = 1;
let rangeRequest = 0;
let currentRange = { from: null, to: null, preset: "24h", label: "" };
let outputKind = readOutputKind();

function readOutputKind() {
  try { return localStorage.getItem("jianzi.daily-output-kind") === "social" ? "social" : "article"; } catch { return "article"; }
}

function saveOutputKind() {
  try { localStorage.setItem("jianzi.daily-output-kind", outputKind); } catch {}
}

function setDailyStage(stage) {
  dailyStage = stage;
  document.querySelectorAll("[data-daily-stage-panel]").forEach((panel) => {
    panel.hidden = Number(panel.dataset.dailyStagePanel) !== stage;
  });
  document.querySelectorAll("#daily-creation-steps [data-step]").forEach((item) => {
    const step = Number(item.dataset.step);
    item.classList.toggle("completed", step < stage);
    item.classList.toggle("active", step === stage);
  });
}

function setOutputKind(kind, { persist = true } = {}) {
  outputKind = kind === "social" ? "social" : "article";
  if (persist) saveOutputKind();
  document.querySelectorAll('input[name="daily-output-kind"]').forEach((input) => { input.checked = input.value === outputKind; });
  const articleSkills = document.getElementById("daily-article-skills");
  if (articleSkills) articleSkills.hidden = outputKind === "social";
  const socialNote = document.getElementById("daily-social-note");
  if (socialNote) socialNote.hidden = outputKind !== "social";
  const generate = document.getElementById("generate-daily");
  if (generate) generate.textContent = outputKind === "social" ? "确认并生成早报图文 →" : "确认并生成早报文章 →";
  updateReadiness();
}

function localDateValue(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localInputValue(ms) {
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function eventTimeLabel(ms) {
  return formatTime(ms, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

function eventTagsHtml(event) {
  const labels = [...(event.subjects || []).slice(0, 2).map((value) => `主体 ${value}`), ...(event.actions || []).slice(0, 1).map((value) => `动作 ${value}`), ...(event.occasions || []).slice(0, 1).map((value) => `场合 ${value}`)];
  return labels.length ? `<span class="daily-radar-event-tags">${labels.map((value) => `<i>${escapeHtml(value)}</i>`).join("")}</span>` : "";
}

function updateReadiness() {
  const selected = [...selectedEvents.values()];
  const count = selected.length;
  const subjects = new Set(selected.flatMap((item) => item.subjects || []));
  const categories = new Set(selected.map((item) => item.category).filter(Boolean));
  const review = document.getElementById("daily-review-selection");
  const generate = document.getElementById("generate-daily");
  if (review) review.disabled = count < 2;
  if (generate) generate.disabled = count < 2;
  const kindLabel = outputKind === "social" ? "早报图文" : "早报文章";
  const selectionCount = document.getElementById("daily-selection-count");
  if (selectionCount) selectionCount.textContent = count ? `${count} 个事件` : "未选择";
  const readiness = document.getElementById("daily-readiness");
  if (readiness) readiness.textContent = count >= 2
    ? `已选择 ${count} 个热点事件：${selected.map((item) => item.title).join("；")}。成稿形式：${kindLabel}。AI 将依据事件卡事实与来源归纳，不改写未核实内容。`
    : count === 1
      ? `已选择 1 个热点事件，请再选择至少 1 个；成稿形式：${kindLabel}。围绕相近主体、动作或场合组织，早报会更聚焦。`
      : `请选择 2–12 个热点事件；成稿形式：${kindLabel}。围绕同一主体、动作或场合，早报会更聚焦。`;
  const summary = document.getElementById("daily-confirmation-summary");
  if (summary) summary.innerHTML = `
    <span><b>${count}</b><small>已选事件</small></span>
    <span><b>${subjects.size || "—"}</b><small>涉及主体</small></span>
    <span><b>${categories.size || "—"}</b><small>覆盖分类</small></span>`;
  const clear = document.getElementById("clear-daily-selection");
  if (clear) clear.hidden = !count;
  const basket = document.getElementById("daily-selection-summary");
  if (basket) basket.innerHTML = count
    ? selected.map((item) => `<button type="button" class="daily-focus-chip" data-remove-daily-event="${escapeHtml(item.id)}"><span>事件</span>${escapeHtml(item.title)}<b aria-hidden="true">×</b></button>`).join("")
    : `<span class="daily-selection-empty">选择 2–12 个事件；AI 会按事件卡事实组织早报，不改写未核实内容。</span>`;
}

function renderRangeControls() {
  const range = dailyData?.range || currentRange;
  const events = dailyData?.events || [];
  const fromInput = document.getElementById("daily-range-from");
  const toInput = document.getElementById("daily-range-to");
  if (range.from && fromInput) fromInput.value = localInputValue(range.from);
  if (range.to && toInput) toInput.value = localInputValue(range.to);
  document.querySelectorAll("[data-daily-range]").forEach((button) => button.classList.toggle("active", button.dataset.dailyRange === range.preset));
  const summary = document.getElementById("daily-range-summary");
  if (summary) summary.textContent = `当前范围：${range.label || ""} · 共 ${events.length} 个已生成事件卡的热点事件，按热度优先排列。事件时间取最近一条素材的发布时间 / 发现时间；雷达事件保留近 7 天。`;
}

function renderCategoryFilter() {
  const select = document.getElementById("daily-category-filter");
  if (!select) return;
  const categories = [...new Set((dailyData?.events || []).map(item => item.category || "未分类"))]
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
  if (!categories.includes(selectedCategory)) selectedCategory = "";
  select.innerHTML = '<option value="">全部分类</option>' + categories.map(category =>
    `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");
  select.value = selectedCategory;
}

function renderEvents() {
  const list = document.getElementById("daily-event-list");
  if (!list) return;
  renderCategoryFilter();
  const events = (dailyData?.events || []).filter(item => !selectedCategory || (item.category || "未分类") === selectedCategory);
  if (!events.length) {
    list.innerHTML = '<div class="empty-state">所选时间范围内没有已生成事件卡的热点事件。可以扩大时间范围；事件卡由热点雷达后台生成后即可用于早报。</div>';
    updateReadiness();
    return;
  }
  list.innerHTML = events.map((event) => {
    const selected = selectedEvents.has(event.id);
    return `<button type="button" class="daily-radar-event ${selected ? "active" : ""}" data-daily-event="${escapeHtml(event.id)}" aria-pressed="${selected}">
      <span class="daily-radar-event-check" aria-hidden="true">${selected ? "✓" : ""}</span>
      <span class="daily-radar-event-copy">
        <span class="daily-radar-event-meta"><time>${escapeHtml(eventTimeLabel(event.time))}</time><em>热度 ${event.score}</em>${event.category ? `<i>${escapeHtml(event.category)}</i>` : ""}</span>
        <b>${escapeHtml(event.title)}</b>
        ${event.conclusion ? `<small>${escapeHtml(event.conclusion)}</small>` : ""}
        ${eventTagsHtml(event)}
      </span>
    </button>`;
  }).join("");
  updateReadiness();
}

function jobStatusLabel(status) {
  return { running: "执行中", completed: "已完成", failed: "失败", interrupted: "已中断", queued: "排队中", cancelled: "已取消" }[status] || status;
}

function renderJobs() {
  const box = document.getElementById("daily-job-history");
  if (!box) return;
  // 这里只保留当前还在执行 / 需要处理的任务；已完成的生成记录在创作中心早报总览里查看。
  const jobs = (dailyData?.jobs || []).filter((job) => !["completed", "cancelled"].includes(job.status)).slice(0, 3);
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

function requestDaily(range = null) {
  const params = new URLSearchParams();
  if (range?.from) params.set("from", String(range.from));
  if (range?.to) params.set("to", String(range.to));
  if (range?.preset) params.set("preset", String(range.preset));
  const query = params.toString();
  return request(query ? `/api/daily?${query}` : "/api/daily");
}

function applyServerData(data) {
  dailyData = data;
  currentRange = data.range || currentRange;
}

function syncResultsLink() {
  const link = document.getElementById("daily-open-results");
  if (!link) return;
  const batchId = dailyData?.batch?.id || "";
  const hasResult = Boolean(batchId) && Boolean(
    (dailyData?.documents || []).some((doc) => doc.kind === "daily-final")
    || dailyData?.social?.candidateId
    || (dailyData?.jobs || []).some((job) => job.status === "completed")
  );
  link.hidden = !hasResult;
  link.dataset.dailyBatchId = hasResult ? batchId : "";
}

async function changeRange(range) {
  const token = ++rangeRequest;
  const presets = document.getElementById("daily-range-presets");
  presets?.querySelectorAll("button").forEach((button) => { button.disabled = true; });
  const summary = document.getElementById("daily-range-summary");
  if (summary) summary.textContent = "正在读取所选时间范围的热点事件…";
  try {
    const data = await requestDaily(range);
    if (token !== rangeRequest) return;
    applyServerData(data);
    renderRangeControls();
    renderEvents();
    renderJobs();
    syncResultsLink();
  } catch (error) {
    if (token === rangeRequest) { toast(error.message, "error"); renderRangeControls(); }
  } finally {
    if (token === rangeRequest) presets?.querySelectorAll("button").forEach((button) => { button.disabled = false; });
  }
}

async function refreshJobs() {
  if (!dailyData || !currentRange.from) return;
  try {
    const data = await requestDaily(currentRange);
    dailyData = { ...dailyData, jobs: data.jobs || [] };
    renderJobs();
  } catch {}
}

async function pollJob(id, kind = outputKind) {
  await pollTask(async () => {
    const status = document.getElementById("daily-job-status");
    if (!status) return true; // 已离开早报视图，静默结束轮询
    const job = await request(`/api/jobs/${id}`);
    status.textContent = job.progress || (kind === "social" ? "早报图文任务执行中…" : "早报任务执行中…");
    if (job.status === "running" || job.status === "queued") return false;
    if (job.status !== "completed") throw new Error(jobFailureMessage({ ...job, error: job.error || "每日早报生成失败" }));
    dailyGenerating = false;
    // 用户已离开早报生成页时不抢导航；结果与历史会出现在创作中心该期早报总览。
    if (window.__activeView !== "daily") return true;
    // 生成完成后早报结果统一进入创作中心的早报期次总览，不再在素材中心展示结果页。
    let latest = null;
    try { latest = await requestDaily(); } catch {}
    const batchId = latest?.batch?.id || dailyData?.batch?.id || "";
    toast(kind === "social" ? "早报图文已生成，已进入创作中心早报总览" : "热点早报已生成，已进入创作中心早报总览", "success");
    if (batchId) {
      state.activeBatchId = batchId;
      try {
        await window.go(`dashboard/record/${encodeURIComponent(batchId)}`);
        return true;
      } catch (error) {
        toast("早报已生成，但打开早报总览失败：" + (error?.message || "请重试"), "error");
      }
    }
    await loadDaily(currentRange, { preferredKind: kind });
    return true;
  }, { interval: JOB_POLL_INTERVAL_MS }).promise;
}

async function generateDaily() {
  const selected = [...selectedEvents.values()];
  if (selected.length < 2) throw new Error("请至少选择 2 个热点事件");
  const provider = document.getElementById("daily-provider").value;
  if (!provider) throw new Error("请先在运行与配置 → 模型接入中配置服务商");
  const kind = outputKind;
  const stageSkills = kind === "article" ? selectedStageSkills(document.getElementById("daily-stage-skills")) : {};
  const job = await request("/api/daily", {
    method: "POST",
    body: JSON.stringify({
      provider, eventIds: selected.map((item) => item.id), from: currentRange.from, to: currentRange.to,
      preset: currentRange.preset || undefined, date: localDateValue(), stageSkills, ...(kind==="article"?{skillId:document.getElementById("daily-writer-skill").value,useLatestSkill:true}:{}), outputKind: kind,
    }),
  });
  dailyGenerating = true;
  setDailyStage(2);
  const status = document.getElementById("daily-job-status");
  if (status) status.textContent = kind === "social" ? "早报图文任务已提交…" : "热点早报任务已提交…";
  try {
    await pollJob(job.id, kind);
  } catch (error) {
    dailyGenerating = false;
    setDailyStage(2);
    await refreshJobs();
    throw error;
  }
}

async function retryDailyJob(jobId) {
  const job = (dailyData?.jobs || []).find((item) => item.id === jobId);
  setOutputKind(job?.outputKind === "social" ? "social" : "article");
  const focuses = Array.isArray(job?.focuses) ? job.focuses : [];
  const ids = focuses.filter((item) => item.dimension === "event" && item.key).map((item) => String(item.key));
  if (!ids.length) { toast("请先重新选择事件再重试生成"); setDailyStage(1); return; }
  const from = Number(focuses[0]?.from), to = Number(focuses[0]?.to);
  if (Number.isFinite(from) && Number.isFinite(to) && from > 0 && to > from && (from !== currentRange.from || to !== currentRange.to)) {
    await changeRange({ from, to, preset: "" });
  }
  selectedEvents = new Map();
  for (const id of ids) {
    const event = (dailyData?.events || []).find((item) => item.id === id);
    if (event) selectedEvents.set(event.id, event);
  }
  renderEvents();
  if (selectedEvents.size < 2) { toast("上次选择的事件已不在当前时间范围，请重新选择"); setDailyStage(1); return; }
  setDailyStage(2);
  generateDaily().catch((error) => toast(error.message, "error"));
}

function bind() {
  if (bound) return;
  bound = true;
  document.querySelectorAll('input[name="daily-output-kind"]').forEach((input) => {
    input.addEventListener("change", () => { if (input.checked) setOutputKind(input.value); });
  });
  document.getElementById("daily-range-presets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-daily-range]");
    if (!button) return;
    const preset = button.dataset.dailyRange;
    const hours = { "24h": 24, "48h": 48, "72h": 72, "7d": 168 }[preset];
    if (!hours) return;
    const to = Date.now(), from = to - hours * 3600000;
    changeRange({ from, to, preset });
  });
  document.getElementById("daily-range-apply").addEventListener("click", () => {
    const fromValue = document.getElementById("daily-range-from").value;
    const toValue = document.getElementById("daily-range-to").value;
    if (!fromValue || !toValue) return toast("请填写开始和结束时间", "error");
    const from = Date.parse(fromValue), to = Date.parse(toValue);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return toast("时间范围无效：开始时间必须早于结束时间", "error");
    changeRange({ from, to, preset: "" });
  });
  document.getElementById("daily-category-filter").addEventListener("change", (event) => {
    selectedCategory = event.target.value;
    renderEvents();
  });
  document.getElementById("daily-event-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-daily-event]");
    if (!button) return;
    const item = (dailyData?.events || []).find((entry) => entry.id === button.dataset.dailyEvent);
    if (!item) return;
    if (selectedEvents.has(item.id)) selectedEvents.delete(item.id);
    else {
      if (selectedEvents.size >= 12) { toast("单次早报最多选择 12 个热点事件", "error"); return; }
      selectedEvents.set(item.id, item);
    }
    renderEvents();
  });
  document.getElementById("daily-selection-summary").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-daily-event]");
    if (!button) return;
    selectedEvents.delete(button.dataset.removeDailyEvent);
    renderEvents();
  });
  document.getElementById("clear-daily-selection").addEventListener("click", async () => {
    if (!selectedEvents.size) return;
    if (!await confirmAction(`清空已选的 ${selectedEvents.size} 个事件？`, { confirmText: "清空已选" })) return;
    selectedEvents.clear();
    renderEvents();
  });
  document.getElementById("daily-review-selection").addEventListener("click", () => { if (selectedEvents.size >= 2) setDailyStage(2); });
  document.getElementById("daily-back-selection").addEventListener("click", () => setDailyStage(1));
  document.getElementById("daily-creation-steps").addEventListener("click", (event) => {
    const item = event.target.closest("[data-step]");
    if (!item) return;
    const target = Number(item.dataset.step);
    if (target === 1) setDailyStage(1);
    if (target === 2 && selectedEvents.size >= 2) setDailyStage(2);
  });
  document.getElementById("daily-job-history").addEventListener("click", (event) => {
    const retryButton = event.target.closest("[data-daily-retry]");
    if (retryButton) retryDailyJob(retryButton.dataset.dailyRetry).catch((error) => toast(error.message, "error"));
  });
  document.getElementById("generate-daily").addEventListener("click", (event) => withLoading(event.currentTarget, "生成中…", () => generateDaily().catch((error) => { toast(error.message, "error"); throw error; })));
  document.getElementById("daily-open-results").addEventListener("click", async () => {
    const batchId = document.getElementById("daily-open-results")?.dataset.dailyBatchId;
    if (!batchId) return;
    state.activeBatchId = batchId;
    await window.go(`dashboard/record/${encodeURIComponent(batchId)}`);
  });
}

async function loadDaily(range = null, options = {}) {
  bind();
  if (options.preferredKind) setOutputKind(options.preferredKind);
  const contextLabel = document.getElementById("desktop-context-label");
  if (contextLabel) contextLabel.textContent = "热点雷达 · 每日早报";
  const provider = document.getElementById("daily-provider");
  if (provider) provider.innerHTML = providerOptions(state.models?.defaultProvider || "");
  selectedEvents = new Map();
  try {
    dailyData = await requestDaily(range);
    applyServerData(dailyData);
    await loadSkillSelect(document.getElementById("daily-writer-skill"), "/api/creation-entry-points/batch-daily/skills?contentType=daily");
    await loadStageSkillControls(document.getElementById("daily-stage-skills"),
      "/api/creation-entry-points/batch-daily/stage-skills");
    setOutputKind(outputKind);
    renderEvents();
    renderJobs();
    syncResultsLink();
    if (options.showResult) {
      const batchId = dailyData?.batch?.id || "";
      if (batchId) {
        state.activeBatchId = batchId;
        await window.go(`dashboard/record/${encodeURIComponent(batchId)}`);
        return;
      }
    }
    setDailyStage(1);
    const runningJob = (dailyData.jobs || []).find((job) => job.status === "running" || job.status === "queued");
    if (runningJob && !dailyGenerating) {
      const kind = runningJob.outputKind === "social" ? "social" : "article";
      setOutputKind(kind);
      dailyGenerating = true;
      setDailyStage(2);
      const status = document.getElementById("daily-job-status");
      if (status) status.textContent = runningJob.progress || (kind === "social" ? "早报图文任务执行中…" : "早报任务执行中…");
      pollJob(runningJob.id, kind).catch((error) => { dailyGenerating = false; toast(error.message, "error"); refreshJobs(); });
    }
  } catch (error) {
    const list = document.getElementById("daily-event-list");
    if (list) {
      list.innerHTML = `<div class="empty-state">读取早报事件失败：${escapeHtml(error.message)} <button type="button" class="text-button" data-daily-retry-load>重试</button></div>`;
      list.addEventListener("click", (event) => { if (event.target.closest("[data-daily-retry-load]")) loadDaily(range); }, { once: true });
    }
    toast(error.message, "error");
  }
}

export default loadDaily;
