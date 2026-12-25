import { state } from "../core/state.js";
import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml } from "../core/ui.js";
import { renderDailyOverview } from "./daily-overview.js";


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
  return (cleaned || raw || "未命名创作记录").replace(/创作批次/g, "创作记录");
}

export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function renderBatchSwitcher() {
  const switcher = $("#batch-switcher");
  const activeBatches = state.batches.filter((batch) => (batch.lifecycle_status || "active") === "active");
  const ordered = [...activeBatches].sort((a,b) =>
    (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) ||
    String(b.batch_date || "").localeCompare(String(a.batch_date || "")) || String(b.id).localeCompare(String(a.id)));
  switcher.innerHTML = ordered.length ? ordered.map(batch => {
    const daily=batch.batch_type==="daily";
    const title=daily?"每日早报":batchDisplayTitle(batch).replace(/^创作记录｜/, "");
    const type=batch.batch_type==="daily"?"每日早报":"创作记录";
    return `<option value="${escapeHtml(batch.id)}" ${batch.id === state.activeBatchId ? "selected" : ""}>${escapeHtml(batch.batch_date)} · ${escapeHtml(type)}${daily?"":" · "+escapeHtml(title)}</option>`;
  }).join("") : state.batches.length ? '<option value="">选择记录</option>' : '<option value="">暂无记录</option>';
  const current=activeBatch();
  if(current && !activeBatches.includes(current)){
    const label=new Option((current.batch_type === "daily" ? "正在查看每日早报 · " : "正在查看历史创作记录 · ")+batchDisplayTitle(current),"");
    label.disabled=true;
    label.hidden=true;
    switcher.prepend(label);
    label.selected=true;
  }
}

export default async function loadOverview() {
  const route = location.hash.slice(1).split("/");
  const routeRecord = route[0] === "dashboard" && route[1] === "record" && route[2];
  if (routeRecord) {
    try { state.activeBatchId = decodeURIComponent(route[2]); } catch {}
  }
  const onDashboard = route[0] === "dashboard";
  const [overview, batches] = await Promise.all([
    onDashboard ? Promise.resolve(state.overview) : request("/api/overview"),
    request("/api/batches?limit=500&includeDaily=1"),
  ]);
  state.overview = overview;
  if (routeRecord && state.activeBatchId && !batches.some(batch => batch.id === state.activeBatchId)) {
    const selected = await request(`/api/batches/${encodeURIComponent(state.activeBatchId)}`).catch(() => null);
    if (selected) batches.push(selected);
  }
  state.batches = batches;
  const regular = batches.filter(batch => batch.batch_type !== "daily");
  // 每日早报是期次记录：只有当前选中的记录不存在时才回退；早报记录不能再被 regular 过滤掉。
  let selected = batches.find((batch) => batch.id === state.activeBatchId) || null;
  if (!selected) {
    selected = regular[0] || batches[0] || null;
    state.activeBatchId = selected?.id || "";
  }
  renderBatchSwitcher();
  if (location.hash !== "#dashboard" && !location.hash.startsWith("#dashboard/")) return;
  $("#record-workspace").hidden = !selected;
  $("#record-empty").hidden = Boolean(selected);
  if (selected) {
    if (selected.batch_type === "daily") {
      await renderDailyOverview(selected);
    } else {
      const { openBatch } = await import("./batch-drawer.js");
      await openBatch(selected.id, "workspace");
    }
  } else {
    $("#record-detail").replaceChildren();
  }
}
