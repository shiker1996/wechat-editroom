import { state } from "../core/state.js";
import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml, formatDate, formatTime } from "../core/ui.js";
import { candidateMode } from "./social-editor-model.js";

let resumeBound = false;
let resumeRequest = 0;
let currentPoolSummary = { article: 0, social_cards: 0 };

async function renderPoolSummary() {
  const node = $("#dashboard-pool-summary");
  if (!node) return;
  const batchId = state.activeBatchId;
  if (!batchId) {
    node.hidden = true;
    node.innerHTML = "";
    currentPoolSummary = { article: 0, social_cards: 0 };
    return;
  }
  const [articleResult, socialResult] = await Promise.allSettled([
    request(`/api/batches/${encodeURIComponent(batchId)}/candidates?track=article`),
    request(`/api/batches/${encodeURIComponent(batchId)}/candidates?track=social_cards`),
  ]);
  if (state.activeBatchId !== batchId) return;
  const article = articleResult.status === "fulfilled" && Array.isArray(articleResult.value) ? articleResult.value : [];
  const social = socialResult.status === "fulfilled" && Array.isArray(socialResult.value) ? socialResult.value : [];
  currentPoolSummary = { article: article.length, social_cards: social.length };
  if (!article.length && !social.length) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }
  const articleTitle = article[0]?.event_conclusion || article[0]?.hotspot_title || article[0]?.candidate_id || "未命名选题";
  const socialTitle = social[0]?.hotspot_title || social[0]?.candidate_id || "未命名图文";
  node.hidden = false;
  node.innerHTML = `<div class="dashboard-pool-head"><span class="kicker">TOPIC OVERVIEW</span><b>当前批次选题</b><span>文章与图文两池独立评审，进入选题总览查看研判、AI 预选与创作入口。</span></div>
    <div class="dashboard-pool-links">
      <button type="button" class="dashboard-pool-link" data-go="overview">
        <span class="dashboard-pool-link-copy"><small>文章选题池 · ${article.length} 篇候选</small><b>${article.length ? escapeHtml(articleTitle) : "暂无文章候选"}</b><em>${article.length ? "查看评分、研判与 AI 预选" : "进入选题总览，从 AI 预选意见加入候选"}</em></span><strong>进入文章池 →</strong>
      </button>
      <button type="button" class="dashboard-pool-link is-social" data-go="overview/social">
        <span class="dashboard-pool-link-copy"><small>图文选题池 · ${social.length} 个候选</small><b>${social.length ? escapeHtml(socialTitle) : "暂无图文候选"}</b><em>${social.length ? "查看 G_social、研判与 AI 预选" : "进入图文池，从 AI 图文预选意见加入"}</em></span><strong>进入图文池 →</strong>
      </button>
    </div>`;
}

async function renderResume() {
  const node = $("#dashboard-resume");
  if (!node) return;
  if (!resumeBound) {
    resumeBound = true;
    node.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-resume-candidate]");
      if (!button) return;
      await window.go("editor");
      await window.loadWritingDeskForCandidate?.(button.dataset.resumeCandidate, button.dataset.resumeKind);
    });
    document.getElementById("dashboard-social-resume")?.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-resume-social]");
      if (!button) return;
      await window.go(button.dataset.resumeRoute);
      await window.openSocialEditor?.(Number(button.dataset.resumeSocial));
    });
  }
  const sequence = ++resumeRequest;
  const batchId = state.activeBatchId;
  const socialNode = document.getElementById("dashboard-social-resume");
  if (socialNode) socialNode.innerHTML = "";
  if (!batchId) {
    node.innerHTML = '<p class="muted">暂无可继续的文稿。可以先查看选题总览或记录素材。</p>';
    return;
  }
  node.innerHTML = '<p class="muted">正在读取文稿…</p>';
  if (socialNode) {
    request(`/api/batches/${encodeURIComponent(batchId)}/candidates?track=social_cards`).then((candidates) => {
      if (sequence !== resumeRequest || !Array.isArray(candidates)) return;
      const pending = candidates.filter((item) => item.track_status && !["pooled", "published", "removed", "not_in_pool"].includes(item.track_status)).slice(0, 3);
      socialNode.innerHTML = pending.length ? '<h3 class="creator-social-heading">待处理图文</h3>' + pending.map((item) => {
        const mode = candidateMode(item.output_mode);
        const route = mode === "custom" ? "social-custom" : mode === "event" ? "social-event" : "social-editor";
        const status = { locked: "已锁定", drafting: "创作中", review: "待审核", preview: "待预览" }[item.track_status] || item.track_status;
        return `<button type="button" class="creator-resume-item" data-resume-social="${escapeHtml(item.id)}" data-resume-route="${route}"><span><b>${escapeHtml(item.hotspot_title || item.candidate_id || "未命名图文")}</b><small>图文 · ${escapeHtml(status)}</small></span><em>打开图文 →</em></button>`;
      }).join("") : "";
    }).catch(() => {});
  }
  try {
    const documents = await request(`/api/batches/${encodeURIComponent(batchId)}/documents`);
    if (sequence !== resumeRequest) return;
    const seen = new Set();
    const recent = documents.filter((doc) => {
      const key = doc.kind === "daily-final" ? "daily" : ["draft", "final"].includes(doc.kind) && doc.candidate_row_id != null ? String(doc.candidate_row_id) : "";
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 4);
    node.innerHTML = recent.length ? recent.map((doc) => {
      const candidate = doc.kind === "daily-final" ? "daily" : doc.candidate_row_id;
      const kind = doc.kind === "draft" ? "draft" : "final";
      const title = doc.title || doc.hotspot_title || "未命名文稿";
      return `<button type="button" class="creator-resume-item" data-resume-candidate="${escapeHtml(candidate)}" data-resume-kind="${kind}"><span><b>${escapeHtml(title)}</b><small>${kind === "draft" ? "初稿" : "终稿"} · ${escapeHtml(formatTime(doc.updated_at, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }))}</small></span><em>继续编辑 →</em></button>`;
    }).join("") : '<p class="muted">当前批次还没有文稿。可以先选择选题或使用素材开始创作。</p>';
  } catch {
    if (sequence === resumeRequest) node.innerHTML = '<p class="muted">文稿读取失败，请打开文章编辑器查看。</p>';
  }
}

export const stages = {
  collect: ["采集", 12], synthesis: ["研判", 32], editorial: ["编辑会", 48],
  drafting: ["成稿", 68], review: ["审稿", 82], typeset: ["排版", 92], preview: ["预览完成", 100],
};

export function activeBatch() {
  return state.batches.find((batch) => batch.id === state.activeBatchId) ?? null;
}

export function batchDisplayTitle(batchOrTitle) {
  const raw = (typeof batchOrTitle === "string" ? batchOrTitle : batchOrTitle?.title || "").trim();
  const cleaned = raw.replace(/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s*[·\-—]\s*/, "").trim();
  return cleaned || raw || "未命名批次";
}

export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function renderBatchSwitcher() {
  const switcher = $("#batch-switcher");
  const activeBatches = state.batches.filter((batch) => (batch.lifecycle_status || "active") === "active");
  const regularBatches = activeBatches.filter((batch) => batch.batch_type !== "daily");
  const dailyBatches = activeBatches.filter((batch) => batch.batch_type === "daily");
  const option = (batch, label) => `<option value="${escapeHtml(batch.id)}" ${batch.id === state.activeBatchId ? "selected" : ""}>${label}</option>`;
  const groups = [
    regularBatches.length ? `<optgroup label="创作批次">${regularBatches.map((batch) => option(batch, `${escapeHtml(batch.batch_date)} · ${escapeHtml(batchDisplayTitle(batch))}`)).join("")}</optgroup>` : "",
    dailyBatches.length ? `<optgroup label="每日早报">${dailyBatches.map((batch) => option(batch, `${escapeHtml(batch.batch_date)} · 每日早报`)).join("")}</optgroup>` : "",
  ].filter(Boolean);
  switcher.innerHTML = groups.length ? groups.join("") : state.batches.length ? '<option value="">选择批次</option>' : '<option value="">暂无批次</option>';
  const current=activeBatch();
  if(current && !activeBatches.includes(current)){
    const label=new Option((current.batch_type === "daily" ? "正在查看每日早报 · " : "正在查看历史批次 · ")+batchDisplayTitle(current),"");
    label.disabled=true;
    label.hidden=true;
    switcher.prepend(label);
    label.selected=true;
  }
}

function renderLatest(batch) {
  const node = $("#latest-batch");
  if (!batch) { node.className = "empty-state"; node.textContent = "还没有批次，先建立今天的编辑任务。"; return; }
  const [stageName, progress] = stages[batch.stage] ?? [batch.stage, 5];
  node.classList.remove("empty-state");
  const displayTitle = batchDisplayTitle(batch);
  node.innerHTML = `<article class="latest-row" data-batch="${escapeHtml(batch.id)}" role="button" tabindex="0" aria-label="打开批次：${escapeHtml(displayTitle)}">
    <div class="date-block">${formatDate(batch.batch_date)}<small>${escapeHtml(batch.batch_date)}</small></div>
    <div><h4>${escapeHtml(displayTitle)}</h4><p>${stageName} · ${batch.hotspot_count} 条热点 · ${batch.artifact_count} 份产物</p><div class="progress-line"><i style="width:${progress}%"></i></div></div>
    <span class="outline-button" aria-hidden="true">打开批次</span>
  </article>`;
}

function renderSources(sources) {
  const defaults = ["reddit", "paper", "rsshub", "github"];
  const byName = new Map(sources.map((item) => [item.source, item]));
  $("#source-health").innerHTML = defaults.map((source) => {
    const item = byName.get(source) ?? { status: "unknown", item_count: 0 };
    const note = item.status === "unknown" ? "尚未执行" : item.error || `${formatDate(item.ended_at, { hour: "2-digit", minute: "2-digit" })} 更新`;
    const labels = { reddit: "Reddit", paper: "论文雷达", rsshub: "RSSHub", github: "GitHub", "github-ai": "GitHub AI 兴趣发现" };
    return `<div class="source-row ${item.status}"><i></i><div><strong>${labels[source]}</strong><small>${escapeHtml(note)}</small></div><b>${item.item_count ?? 0}</b></div>`;
  }).join("");
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(Number(milliseconds || 0) / 1000));
  if (!seconds) return "—";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function renderEfficiency(overview) {
  const data = overview.efficiency || {};
  const baseline = overview.efficiencyBaseline || {};
  const baselineNote = (value, formatter = (item) => String(item)) => baseline.sampleSize && value != null
    ? `近 ${baseline.sampleSize} 批均值 ${formatter(value)}`
    : "暂无历史批次基线";
  const cards = [
    { label: "采集到研判耗时", value: data.collectToResearchDurationMs == null ? "—" : formatDuration(data.collectToResearchDurationMs), note: baselineNote(baseline.collectToResearchDurationMs, formatDuration), go: "sources" },
    { label: "AI 任务成功率", value: data.aiSuccessRate == null ? "—" : `${data.aiSuccessRate}%`, note: baselineNote(baseline.aiSuccessRate, (value) => `${value}%`), go: "logs" },
    { label: "选题推进率", value: data.candidateConversionRate == null ? "—" : `${data.candidateConversionRate}%`, note: baselineNote(baseline.candidateConversionRate, (value) => `${value}%`), go: "overview" },
    { label: "产物输出", value: String(data.artifactCount ?? 0), note: baselineNote(baseline.artifactCount), go: "artifacts" },
  ];
  const node = $("#dashboard-efficiency");
  const insight = $("#efficiency-insight");
  if (!node || !insight) return;
  node.innerHTML = cards.map((item) => `<button type="button" class="efficiency-card" data-go="${item.go}"><span>${item.label}</span><strong>${escapeHtml(item.value)}</strong><small>${item.note}</small></button>`).join("");
  insight.innerHTML = `<b>当前瓶颈</b><span>${escapeHtml(data.bottleneck || "暂无反馈")}</span>`;
}

function renderAttention(overview) {
  const current = overview.current || {};
  const latest = overview.latest;
  const [stageName] = latest ? (stages[latest.stage] ?? [latest.stage]) : ["未开始"];
  // 先处理阻塞项，再展示正常状态。这样即使用户只看首屏前几行，也能先看到需要行动的信号。
  const signals = [
    {
      label: "失败任务", value: current.failedRuns ?? 0, note: current.failedRuns ? "需要查看错误并重试" : "当前批次运行正常",
      tone: current.failedRuns ? "bad" : "ok", go: "logs",
    },
    {
      label: "成稿门禁", value: current.blockedBriefs ?? 0, note: current.blockedBriefs ? "编辑简报尚未通过" : "暂无未通过简报",
      tone: current.blockedBriefs ? "warn" : "ok", go: "editorial",
    },
    {
      label: "待确认选题", value: current.pendingArticleCandidates ?? 0, note: "文章候选等待编辑判断",
      tone: current.pendingArticleCandidates ? "active" : "ok", go: "overview",
    },
    {
      label: "采集状态", value: current.sourceTotal ? `${current.sourceOk} / ${current.sourceTotal}` : "未采集",
      note: current.sourceTotal && current.sourceOk >= current.sourceTotal ? "采集源运行正常" : "有来源未完成或尚未运行",
      tone: current.sourceTotal && current.sourceOk >= current.sourceTotal ? "ok" : "warn", go: "sources",
    },
    { label: "当前流程", value: stageName, note: latest ? batchDisplayTitle(latest) : "去热点雷达建批次后开始", tone: latest ? "active" : "warn", batch: latest?.id },
  ];
  $("#dashboard-attention").innerHTML = signals.map((item) => `<button class="attention-card ${item.tone}" ${item.batch ? `data-batch="${escapeHtml(item.batch)}"` : `data-go="${item.go}"`}>
    <span>${item.label}</span><strong>${escapeHtml(String(item.value))}</strong><small>${escapeHtml(item.note)}</small>
  </button>`).join("");
}

function renderRecentActivity(batches = [], overview = {}) {
  const node = $("#dashboard-recent-activity");
  if (!node) return;
  const latest = overview.latest;
  const current = overview.current || {};
  const items = [];
  if (current.failedRuns) {
    items.push(`<button type="button" class="home-activity-row is-alert" data-go="logs"><i></i><span><b>待处理失败</b><small>${current.failedRuns} 个任务需要查看或重试</small></span><em>查看</em></button>`);
  }
  for (const batch of batches.filter((item) => item?.id).slice(0, 3)) {
    const [stageName] = stages[batch.stage] ?? [batch.stage || "未开始"];
    items.push(`<button type="button" class="home-activity-row" data-batch="${escapeHtml(batch.id)}"><i></i><span><b>${escapeHtml(batchDisplayTitle(batch))}</b><small>${escapeHtml(batch.batch_date || "")} · ${escapeHtml(stageName)}</small></span><em>${batch.id === latest?.id ? "当前" : "打开"}</em></button>`);
  }
  node.innerHTML = items.length ? items.join("") : '<div class="home-activity-empty">还没有可显示的工作记录。</div>';
}

export default async function loadOverview() {
  const [overview, batches] = await Promise.all([request("/api/overview"), request("/api/batches?limit=500&includeDaily=1")]);
  state.overview = overview;
  state.batches = batches;
  const regularBatches = batches.filter((batch) => batch.batch_type !== "daily");
  if (regularBatches.length && !batches.some((batch) => batch.id === state.activeBatchId)) state.activeBatchId = regularBatches[0].id;
  await Promise.all([renderResume(), renderPoolSummary()]);
  renderBatchSwitcher();
  const selectedDaily = activeBatch()?.batch_type === "daily" ? activeBatch() : null;
  const current = selectedDaily ? {} : (overview.current || {});
  const latest = selectedDaily || overview.latest;
  const displayTitle = latest ? batchDisplayTitle(latest) : "";
  const failedRuns = Number(current.failedRuns || 0);
  const blockedBriefs = Number(current.blockedBriefs || 0);
  const [stageName, progress] = latest ? (stages[latest.stage] ?? [latest.stage, 5]) : ["未开始", 0];
  const title = $("#dashboard-batch-title");
  const status = $("#dashboard-status");
  const statusDot = $("#dashboard-status-dot");
  const progressValue = $("#dashboard-progress");
  const progressFill = $("#dashboard-progress-fill");
  const batchMeta = $("#dashboard-batch-meta");
  document.querySelector(".home-primary")?.classList.toggle("has-failures", Boolean(latest && failedRuns));
  if (title) title.textContent = displayTitle || "今天的编辑任务";
  if (status) status.textContent = latest ? (failedRuns ? `${stageName} · 有异常` : stageName) : "未开始";
  if (statusDot) statusDot.className = latest ? (failedRuns ? "is-warning" : "is-active") : "is-idle";
  if (progressValue) progressValue.textContent = `${progress}%`;
  if (progressFill) progressFill.style.width = `${progress}%`;
  if (batchMeta) batchMeta.textContent = selectedDaily
    ? `每日早报 · ${latest.artifact_count ?? 0} 份产物`
    : latest ? `${stageName} · ${latest.hotspot_count ?? 0} 条热点 · ${latest.artifact_count ?? 0} 份产物` : "尚未建立批次";
  const contextLabel = $("#desktop-context-label");
  if (contextLabel) contextLabel.textContent = latest ? `当前批次 · ${displayTitle}` : "本机工作区";
  const dashboardBrief = $("#dashboard-brief");
  if (dashboardBrief) {
    const issues = [];
    if (failedRuns) issues.push(`${failedRuns} 个失败任务需要重试`);
    if (blockedBriefs) issues.push(`${blockedBriefs} 份简报未通过门禁`);
    dashboardBrief.textContent = selectedDaily
      ? `${displayTitle} 是每日早报容器；可继续编辑早报文章，或到每日早报查看图文成片交付。`
      : latest ? `${displayTitle} 正在${stageName}阶段；${issues.length ? `当前有 ${issues.join("，")}。` : "当前没有阻塞。"}` : "今天还没有创作批次，去热点雷达选择事件后即可建立并开始采集与研判。";
  }
  const primary = $("#dashboard-primary-action");
  if (primary) {
    const poolTotal = currentPoolSummary.article + currentPoolSummary.social_cards;
    let action = "radar", label = "去热点雷达建批次 →", route = "radar";
    if (selectedDaily) {
      action = "daily"; label = "查看每日早报 →"; route = "daily";
    } else if (latest) {
      if (failedRuns) {
        action = "failures";
        label = `处理 ${failedRuns} 个失败任务 →`;
      } else if (poolTotal > 0) {
        action = "overview";
        route = currentPoolSummary.article > 0 ? "overview" : "overview/social";
        label = "查看选题总览 →";
      } else {
        action = "batch";
        label = "查看当前批次 →";
      }
    }
    primary.textContent = label;
    primary.dataset.dashboardAction = action;
    if (route) primary.dataset.dashboardRoute = route;
    else delete primary.dataset.dashboardRoute;
  }
  $("#metrics").innerHTML = [
    ["文章", overview.articleInProgress, "生产中"],
    ["图文", overview.socialInProgress, "生产中"],
    ["热点", overview.hotspots, "已归档"],
    ["产物", overview.artifacts, "可追溯"],
  ].map(([label, value, note]) => `<article class="home-summary-item"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
  renderAttention(overview);
  renderRecentActivity(regularBatches, overview);
  renderLatest(overview.latest);
  renderSources(overview.sourceHealth);
  renderEfficiency(overview);
}
