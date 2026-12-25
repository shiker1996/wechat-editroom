import { state } from "../core/state.js";
import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { confirmAction, escapeHtml, toast } from "../core/ui.js";
import { stages, batchDisplayTitle } from "./dashboard.js";

let lifecycleFilter="all";
let ledgerActionBusy=false;

export function recordLifecycle(batch) {
  const archived = (batch.lifecycle_status || "active") === "archived";
  if (batch.batch_type === "daily") return archived ? "archived" : batch.status === "completed" ? "completed" : "active";
  return batch.lifecycle_status || "active";
}

function recordTime(batch) {
  return Date.parse(batch.created_at || batch.updated_at || batch.batch_date || "") || 0;
}

function recordTitle(batch) {
  return batchDisplayTitle(batch);
}

export function nextLifecycleAction(batch) {
  const lifecycle = recordLifecycle(batch);
  if (batch.batch_type === "daily" && batch.status !== "completed" && lifecycle !== "archived") return null;
  if (lifecycle === "active") return { type: "complete", nextStatus: "completed", label: "标记完成" };
  if (lifecycle === "completed") return { type: "archive", nextStatus: "archived", label: "归档" };
  if (lifecycle === "archived") return { type: "delete", label: "彻底删除" };
  return null;
}

export function renderLifecycleAction(batch) {
  const next = nextLifecycleAction(batch);
  if (!next) return "";
  const title = recordTitle(batch);
  if (next.type === "delete") {
    return `<button type="button" class="ghost-button ledger-lifecycle-action is-danger" data-ledger-delete aria-label="彻底删除：${escapeHtml(title)}">彻底删除</button>`;
  }
  return `<button type="button" class="ghost-button ledger-lifecycle-action" data-ledger-lifecycle="${next.nextStatus}" aria-label="${escapeHtml(next.label)}：${escapeHtml(title)}">${next.label}</button>`;
}

function renderBatchRow(batch) {
  const daily = batch.batch_type === "daily";
  const [stage] = stages[batch.stage] ?? [batch.stage];
  const lifecycle = recordLifecycle(batch);
  const statusLabel = daily
    ? (lifecycle === "archived" ? "已归档" : batch.status === "completed" ? "已生成" : "生成中")
    : ({ active: "进行中", completed: "已完成", archived: "已归档" }[lifecycle] || lifecycle);
  const note = daily
    ? "每日早报：早报文章与图文成片交付；可进入每日早报查看或继续编辑。"
    : batch.curation_mode === "radar"
      ? (batch.user_creative_intent || (batch.selection_context ? "已导入选题，未填写补充创作思路" : batch.note || "暂无补充创作思路"))
      : (batch.note || "暂无值班备注");
  const openAttr = daily
    ? `data-daily-record="${escapeHtml(batch.id)}" role="button" tabindex="0" aria-label="查看每日早报总览：${escapeHtml(recordTitle(batch))}"`
    : `data-batch="${escapeHtml(batch.id)}"`;
  const action = daily
    ? `<button type="button" class="text-button ledger-overview-link" data-daily-record="${escapeHtml(batch.id)}">查看早报总览 →</button>`
    : `<button type="button" class="text-button ledger-overview-link" data-batch-overview="${escapeHtml(batch.id)}">打开创作记录 →</button>`;
  const lifecycleAction = renderLifecycleAction(batch) || `<span class="ledger-action-placeholder" aria-hidden="true">—</span>`;
  return `<article class="ledger-row${daily ? " ledger-daily" : ""}" ${openAttr}>
    <div class="ledger-date">${escapeHtml(batch.batch_date.slice(5).replace("-", " / "))}</div>
    <div class="ledger-title"><b>${escapeHtml(recordTitle(batch))}</b><small>${escapeHtml(note)}</small>${action}</div>
    <div class="ledger-status"><span class="stage-badge batch-status-${escapeHtml(lifecycle)}">${escapeHtml(statusLabel)}${daily ? "" : ` · ${escapeHtml(stage || "")}`}</span></div>
    <div class="ledger-metrics">
      <div class="ledger-count">${daily ? "—" : escapeHtml(String(batch.hotspot_count ?? 0))}<small>热点</small></div>
      <div class="ledger-count">${escapeHtml(String(batch.artifact_count ?? 0))}<small>产物</small></div>
    </div>
    <div class="ledger-actions">${lifecycleAction}</div>
  </article>`;
}

function renderBatchList() {
  const query = $("#batch-search")?.value.trim().toLocaleLowerCase("zh-CN") || "";
  const from = $("#batch-date-from")?.value || "";
  const to = $("#batch-date-to")?.value || "";
  const validRange = !from || !to || from <= to;
  const clear = $("#batch-date-clear");
  if (clear) clear.disabled = !from && !to;
  const all = [...state.batches].sort((a, b) =>
    recordTime(b) - recordTime(a) ||
    String(b.batch_date || "").localeCompare(String(a.batch_date || "")) ||
    String(b.id).localeCompare(String(a.id)));
  const filtered = all.filter((batch) => {
    const lifecycle = recordLifecycle(batch);
    const matchesStatus = lifecycleFilter === "all" || lifecycle === lifecycleFilter;
    const kind = batch.batch_type === "daily" ? "每日早报" : "创作记录";
    const haystack = `${recordTitle(batch)} ${batch.note || ""} ${batch.user_creative_intent || ""} ${batch.selection_context || ""} ${batch.batch_date || ""} ${kind}`.toLocaleLowerCase("zh-CN");
    const date = String(batch.batch_date || "").slice(0, 10);
    return validRange && matchesStatus && (!from || date >= from) && (!to || date <= to) && (!query || haystack.includes(query));
  });
  $("#batch-list").innerHTML = filtered.length
    ? filtered.map(renderBatchRow).join("")
    : `<div class="empty-state">${validRange ? "没有符合条件的创作记录。" : "开始日期应早于或等于结束日期。"}</div>`;
  const count = $("#batch-result-count");
  if (count) count.textContent = `${filtered.length} / ${all.length} 条创作记录`;
}

async function updateLedgerLifecycle(batchId, nextStatus, button) {
  if (ledgerActionBusy || !["completed", "archived"].includes(nextStatus)) return;
  const batch = state.batches.find((item) => item.id === batchId);
  if (!batch) return;
  const noun = batch.batch_type === "daily" ? "每日早报" : "创作记录";
  ledgerActionBusy = true;
  const original = button.textContent;
  try {
    if (nextStatus === "archived" && !await confirmAction(`归档${noun}「${recordTitle(batch)}」？归档后，它不再出现在当前创作记录选择器与「进行中 / 已完成」列表中，但可在「已归档」中查看、重新打开或彻底删除。`, { confirmText: "确认归档" })) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = nextStatus === "completed" ? "正在标记…" : "正在归档…";
    await request(`/api/batches/${encodeURIComponent(batch.id)}`, { method: "PATCH", body: JSON.stringify({ lifecycleStatus: nextStatus }) });
    if (["completed", "archived"].includes(nextStatus) && state.activeBatchId === batch.id) state.activeBatchId = "";
    if (state.currentBatch?.id === batch.id) state.currentBatch = null;
    toast(nextStatus === "completed" ? "已标记完成，可在「已完成」中查看或归档" : `${noun}已归档，可在「已归档」中查看或彻底删除`);
    await window.go("batches");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    ledgerActionBusy = false;
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.textContent = original;
    }
  }
}

async function deleteLedgerBatch(batchId, button) {
  if (ledgerActionBusy) return;
  const batch = state.batches.find((item) => item.id === batchId);
  if (!batch || recordLifecycle(batch) !== "archived") return;
  const noun = batch.batch_type === "daily" ? "每日早报" : "创作记录";
  ledgerActionBusy = true;
  const original = button.textContent;
  try {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "检查影响范围…";
    const impact = await request(`/api/batches/${encodeURIComponent(batch.id)}/delete-impact`);
    const counts = impact.counts || {};
    const dirs = (impact.directories || []).filter((item) => item.exists && !item.skipped);
    const skippedDirs = (impact.directories || []).filter((item) => item.skipped);
    const lines = [
      `热点 ${counts.hotspots ?? 0} 条 · 候选 ${counts.candidates ?? 0} 个 · 文档 ${counts.documents ?? 0} 篇`,
      `采集记录 ${(counts.sourceRuns ?? 0) + (counts.subscriptionRuns ?? 0)} 条 · 模型调用审计 ${counts.modelCalls ?? 0} 条（审计脱钩保留）`,
      dirs.length ? `产物目录 ${dirs.length} 个（${dirs.reduce((sum, item) => sum + item.files, 0)} 个文件）将一并删除` : "无产物目录需要删除",
    ];
    if (skippedDirs.length) lines.push(`另有 ${skippedDirs.length} 个与其他创作记录共享的遗留目录将保留`);
    if (!await confirmAction(`彻底删除${noun}「${recordTitle(batch)}」？此操作不可恢复，建议先在「设置与数据」导出备份。\n${lines.join("\n")}`, { confirmText: "彻底删除" })) return;
    button.textContent = "正在彻底删除…";
    await request(`/api/batches/${encodeURIComponent(batch.id)}`, { method: "DELETE", confirmation: "batch-delete" });
    if (state.activeBatchId === batch.id) state.activeBatchId = "";
    if (state.currentBatch?.id === batch.id) state.currentBatch = null;
    toast(`${noun}已彻底删除`);
    await window.go("batches");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    ledgerActionBusy = false;
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.textContent = original;
    }
  }
}

function bindBatchFilters() {
  for (const id of ["#batch-date-from", "#batch-date-to"]) {
    const field = $(id);
    if (field && !field.dataset.bound) {
      field.dataset.bound = "true";
      field.addEventListener("change", renderBatchList);
    }
  }
  const clear = $("#batch-date-clear");
  if (clear && !clear.dataset.bound) {
    clear.dataset.bound = "true";
    clear.addEventListener("click", () => {
      $("#batch-date-from").value = "";
      $("#batch-date-to").value = "";
      renderBatchList();
    });
  }
  const search = $("#batch-search");
  if (search && !search.dataset.bound) {
    search.dataset.bound = "true";
    search.addEventListener("input", renderBatchList);
  }
  const tabs = $("#batch-lifecycle-filter");
  if (tabs && !tabs.dataset.bound) {
    tabs.dataset.bound = "true";
    tabs.addEventListener("click", (event) => {
      const button = event.target.closest("[data-batch-filter]");
      if (!button) return;
      lifecycleFilter = button.dataset.batchFilter;
      tabs.querySelectorAll("[data-batch-filter]").forEach((item) => {
        item.classList.toggle("active", item === button);
        item.setAttribute("aria-selected", String(item === button));
      });
      renderBatchList();
    });
  }
}

function bindBatchActions() {
  const list = $("#batch-list");
  if (!list || list.dataset.actionsBound) return;
  list.dataset.actionsBound = "true";
  list.addEventListener("click", (event) => {
    const control = event.target.closest("[data-ledger-lifecycle], [data-ledger-delete]");
    if (!control) return;
    event.preventDefault();
    event.stopPropagation();
    if (control.disabled) return;
    const row = control.closest("[data-batch], [data-daily-record]");
    const batchId = row?.dataset.batch || row?.dataset.dailyRecord;
    if (!batchId) return;
    if (control.hasAttribute("data-ledger-delete")) deleteLedgerBatch(batchId, control).catch((error) => toast(error.message, "error"));
    else updateLedgerLifecycle(batchId, control.dataset.ledgerLifecycle, control).catch((error) => toast(error.message, "error"));
  });
}

export default async function loadBatches() {
  state.batches = await request("/api/batches?limit=500&includeDaily=1");
  bindBatchFilters();
  bindBatchActions();
  renderBatchList();
}
