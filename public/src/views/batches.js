import { state } from "../core/state.js";
import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml } from "../core/ui.js";
import { stages, batchDisplayTitle } from "./dashboard.js";

let lifecycleFilter="all";

function recordLifecycle(batch) {
  return batch.batch_type === "daily" ? "completed" : (batch.lifecycle_status || "active");
}

function recordTime(batch) {
  return Date.parse(batch.created_at || batch.updated_at || batch.batch_date || "") || 0;
}

function recordTitle(batch) {
  return batchDisplayTitle(batch);
}

function renderBatchRow(batch) {
  const daily = batch.batch_type === "daily";
  const [stage] = stages[batch.stage] ?? [batch.stage];
  const lifecycle = recordLifecycle(batch);
  const statusLabel = daily
    ? (batch.status === "completed" ? "已生成" : "生成中")
    : ({ active: "进行中", completed: "已完成", archived: "已归档" }[lifecycle] || lifecycle);
  const note = daily
    ? "每日早报：早报文章与图文成片交付；可进入每日早报查看或继续编辑。"
    : batch.curation_mode === "radar"
      ? (batch.user_creative_intent || (batch.selection_context ? "已导入选题，未填写补充创作思路" : batch.note || "暂无补充创作思路"))
      : (batch.note || "暂无值班备注");
  const openAttr = daily
    ? `data-daily-record="${escapeHtml(batch.id)}" role="button" tabindex="0" aria-label="查看每日早报：${escapeHtml(recordTitle(batch))}"`
    : `data-batch="${escapeHtml(batch.id)}"`;
  const action = daily
    ? `<button type="button" class="text-button ledger-overview-link" data-daily-record="${escapeHtml(batch.id)}">查看每日早报 →</button>`
    : `<button type="button" class="text-button ledger-overview-link" data-batch-overview="${escapeHtml(batch.id)}">打开创作记录 →</button>`;
  return `<article class="ledger-row${daily ? " ledger-daily" : ""}" ${openAttr}>
    <div class="ledger-date">${escapeHtml(batch.batch_date.slice(5).replace("-", " / "))}</div>
    <div class="ledger-title"><b>${escapeHtml(recordTitle(batch))}</b><small>${escapeHtml(note)}</small>${action}</div>
    <span class="stage-badge batch-status-${escapeHtml(lifecycle)}">${escapeHtml(statusLabel)}${daily ? "" : ` · ${escapeHtml(stage || "")}`}</span>
    <div class="ledger-count">${daily ? "—" : escapeHtml(String(batch.hotspot_count ?? 0))}<small>热点</small></div>
    <div class="ledger-count">${escapeHtml(String(batch.artifact_count ?? 0))}<small>产物</small></div>
  </article>`;
}

function renderBatchList() {
  const query = $("#batch-search")?.value.trim().toLocaleLowerCase("zh-CN") || "";
  const all = [...state.batches].sort((a, b) =>
    recordTime(b) - recordTime(a) ||
    String(b.batch_date || "").localeCompare(String(a.batch_date || "")) ||
    String(b.id).localeCompare(String(a.id)));
  const filtered = all.filter((batch) => {
    const lifecycle = recordLifecycle(batch);
    const matchesStatus = lifecycleFilter === "all" || lifecycle === lifecycleFilter;
    const kind = batch.batch_type === "daily" ? "每日早报" : "创作记录";
    const haystack = `${recordTitle(batch)} ${batch.note || ""} ${batch.user_creative_intent || ""} ${batch.selection_context || ""} ${batch.batch_date || ""} ${kind}`.toLocaleLowerCase("zh-CN");
    return matchesStatus && (!query || haystack.includes(query));
  });
  $("#batch-list").innerHTML = filtered.length
    ? filtered.map(renderBatchRow).join("")
    : `<div class="empty-state">没有符合条件的创作记录。</div>`;
  const count = $("#batch-result-count");
  if (count) count.textContent = `${filtered.length} / ${all.length} 条创作记录`;
}

function bindBatchFilters() {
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

export default async function loadBatches() {
  state.batches = await request("/api/batches?limit=100&includeDaily=1");
  bindBatchFilters();
  renderBatchList();
}
