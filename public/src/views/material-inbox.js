import { request } from "../core/http.js";
import { escapeHtml, toast } from "../core/ui.js";
import { state } from "../core/state.js";

const sourceNames = { conversation: "AI 会话", reading: "阅读", life: "生活", project: "项目", text: "文本" };
const statusNames = { inbox: "待整理", developing: "整理中", planned: "已计划", archived: "归档" };
const statusLabels = ["inbox", "developing", "planned", "archived"];
let bound = false;
let materials = [];
let columns = [];
const selectedMaterialIds = new Set();
let editingMaterialId = null;
let searchText = "";

function level(level) {
  const labels = { high: "高", medium: "中", low: "低" };
  return `<span class="material-level material-level-${level || 'medium'}">${labels[level] || '中'}</span>`;
}

function renderColumns(columns) {
  document.getElementById("column-list").innerHTML = columns.length ? columns.map((column) => `<article class="column-card"><div><b>${escapeHtml(column.name)}</b><small>${escapeHtml(column.description || "还没有栏目说明")}</small></div><span>${(column.writing_modes || []).map((mode) => mode === "tutorial" ? "教程" : "经验").join(" / ")}</span></article>`).join("") : '<div class="empty-state">还没有主动写作栏目。</div>';
}

function renderAssessment(assessment) {
  if (!assessment?.account_fit) return "";
  const signal = assessment.historical_signal;
  const signalLine = signal ? `<div class="assessment-line historical-signal"><b>历史表现软信号</b>${level(signal.level)}<span>${escapeHtml(signal.reason || "")} · 仅作优先验证参考</span></div>` : "";
  return `<div class="material-assessment"><div class="assessment-line"><b>账号切合度</b>${level(assessment.account_fit.level)}<span>${escapeHtml(assessment.account_fit.reason || "")}</span></div><div class="assessment-line"><b>内容完整度</b>${level(assessment.completeness.level)}<span>${escapeHtml(assessment.completeness.reason || "")}</span></div><div class="assessment-line"><b>话题潜力</b>${level(assessment.topic_potential.level)}<span>${escapeHtml(assessment.topic_potential.reason || "")}</span></div>${signalLine}<div class="deepening-line"><b>深挖方向</b><ul>${(assessment.deepening_directions || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div><div class="title-direction-box"><b>标题技能 · 方向建议</b>${(assessment.title_directions || []).map((item) => `<span><em>${escapeHtml(item.intent)}</em>${escapeHtml(item.direction)}</span>`).join("")}</div></div>`;
}

function mainlineBadge(material) {
  const status = material.mainline_status || "未提炼";
  const cls = status === "已锁定" ? "locked" : status === "有候选" ? "candidate" : "none";
  return `<span class="material-mainline-badge ${cls}">主线：${escapeHtml(status)}</span>`;
}

function materialPlainText(value) {
  // 去掉 Markdown 标题/引用/加粗等标记，预览保持干净；完整原文仍保留在编辑弹窗和素材本体里。
  return String(value || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)#{1,6}\s*/g, "$1")
    .replace(/(^|\s)>\s?/g, "$1");
}

function materialTitle(item) {
  const fallback = materialPlainText(item.raw_text).split(/[\n。！？]/).map((part) => part.trim()).find(Boolean)?.slice(0, 36);
  return item.title || fallback || "未命名素材";
}

function materialExcerpt(item, limit = 220) {
  // 素材原文常带大量换行（聊天、转写稿）；卡片预览先把空白压平再截断，避免单条卡片被拖成超长。
  const text = materialPlainText(item.raw_text)
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
}

function renderMaterials() {
  const list = document.getElementById("material-list");
  const visible = materials.filter((item) => !searchText || [item.title, item.raw_text, ...(item.tags || [])]
    .some((value) => String(value || "").toLocaleLowerCase().includes(searchText)));
  document.getElementById("material-count").textContent = `${visible.length} 条`;
  syncSelectionToolbar();
  if (!materials.length) { list.innerHTML = '<div class="empty-state">素材箱还是空的。先粘贴一段你真实写过、读过或经历过的东西。</div>'; return; }
  if (!visible.length) { list.innerHTML = '<div class="empty-state">没有匹配的素材，试试其他关键词。</div>'; return; }
  list.innerHTML = visible.map((item) => {
    const title = materialTitle(item);
    const status = statusLabels.includes(item.status) ? item.status : "inbox";
    const assessment = renderAssessment(item.assessment);
    return `<article class="material-card ${selectedMaterialIds.has(Number(item.id)) ? "material-card-selected" : ""}" data-material-status="${status}"><header class="material-card-head"><div class="material-card-topline"><label class="material-select-control"><input type="checkbox" data-material-select="${item.id}" aria-label="选择素材：${escapeHtml(title)}" ${selectedMaterialIds.has(Number(item.id)) ? "checked" : ""}><span>选择素材</span></label><span class="material-source">${escapeHtml(sourceNames[item.source_type] || "文本")}</span><span class="material-meta-dot" aria-hidden="true"></span><span class="material-captured">${escapeHtml(item.captured_at || "未记录日期")}</span>${item.recommended_column_name ? `<span class="material-meta-dot" aria-hidden="true"></span><span class="material-column-name">${escapeHtml(item.recommended_column_name)}</span>` : ""}<span class="material-status-badge">${statusNames[status] || "待整理"}</span></div><h4>${escapeHtml(title)}</h4></header><p class="material-excerpt">${escapeHtml(materialExcerpt(item))}</p>${item.tags?.length ? `<div class="material-tags">${item.tags.map((tag) => `<span>#${escapeHtml(tag)}</span>`).join("")}</div>` : ""}<footer class="material-card-footer"><div class="material-card-statusline">${mainlineBadge(item)}</div><div class="material-card-actions"><button type="button" class="outline-button" data-material-edit="${item.id}">编辑</button><button type="button" class="outline-button" data-material-assess="${item.id}">分析与推荐</button><button type="button" class="outline-button" data-material-social="${item.id}">用于自定义图文</button><button type="button" class="ink-button" data-material-write="${item.id}">用于自主写作</button></div></footer>${assessment ? `<details class="material-assessment-wrap" data-assessment-for="${item.id}"><summary>查看分析与推荐</summary>${assessment}</details>` : ""}</article>`;
  }).join("");
}

function syncSelectionToolbar() {
  const toolbar = document.getElementById("material-selection-toolbar");
  const count = document.getElementById("material-selection-count");
  const selected = selectedMaterialIds.size;
  if (toolbar) toolbar.hidden = selected === 0;
  if (count) count.textContent = `已选 ${selected} 条素材`;
}

function selectedMaterials() {
  return materials.filter((item) => selectedMaterialIds.has(Number(item.id)));
}

async function startIndependentWriting(ids) {
  const selected = [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!selected.length) { toast("请先选择至少一条素材", "error"); return; }
  state.pendingIndependentWritingMaterials = materials.filter((item) => selected.includes(Number(item.id)));
  const locked = state.pendingIndependentWritingMaterials.find((item) => item.mainline_status === "已锁定" && item.active_brief_id);
  state.pendingIndependentWritingBriefId = locked ? Number(locked.active_brief_id) : null;
  await window.go("tutorial");
}

async function startCustomSocial(ids) {
  const selected = [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!selected.length) { toast("请先选择至少一条素材", "error"); return; }
  state.pendingCustomSocialMaterials = materials.filter((item) => selected.includes(Number(item.id)));
  const locked = state.pendingCustomSocialMaterials.find((item) => item.mainline_status === "已锁定" && item.active_brief_id);
  state.pendingCustomSocialBriefId = locked ? Number(locked.active_brief_id) : null;
  await window.go("social-custom");
}

function selectedSingleMaterial() {
  return materials.find((item) => selectedMaterialIds.has(Number(item.id)));
}

/* ---------- 编辑抽屉 ---------- */

function openEditDialog(material) {
  editingMaterialId = Number(material.id);
  document.getElementById("edit-title").value = material.title || "";
  document.getElementById("edit-capturedAt").value = String(material.captured_at || "").slice(0, 10);
  document.getElementById("edit-sourceType").value = material.source_type || "text";
  document.getElementById("edit-status").value = statusLabels.includes(material.status) ? material.status : "inbox";
  const columnSelect = document.getElementById("edit-recommendedColumnId");
  columnSelect.innerHTML = `<option value="">（未指定，沿用评估推荐）</option>${columns.map((column) => `<option value="${column.id}" ${Number(column.id) === Number(material.recommended_column_id || material.assessment?.recommended_column_id) ? "selected" : ""}>${escapeHtml(column.name)}</option>`).join("")}`;
  document.getElementById("edit-tags").value = (material.tags || []).join("，");
  document.getElementById("edit-rawText").value = material.raw_text || "";
  const iteration = material.iteration || {};
  document.getElementById("edit-problem").value = iteration.problem || "";
  document.getElementById("edit-options").value = Array.isArray(iteration.options) ? iteration.options.join("\n") : iteration.options || "";
  document.getElementById("edit-verdict").value = iteration.verdict || "";
  document.getElementById("edit-result").value = iteration.result || "";
  document.getElementById("edit-value").value = iteration.value || "";
  document.getElementById("edit-evidence").value = (material.evidence || []).join("\n");
  document.getElementById("edit-nextTeaser").value = material.next_teaser || "";
  document.getElementById("material-edit-subtitle").textContent = `素材 #${material.id} · ${material.assessment?.account_fit ? "已评估" : "尚未评估"}。修改不破坏来源追踪。`;
  document.getElementById("material-edit-dialog").showModal();
}

function collectEditPayload() {
  const get = (id) => document.getElementById(id).value.trim();
  return {
    title: get("edit-title"),
    capturedAt: get("edit-capturedAt"),
    sourceType: get("edit-sourceType"),
    status: get("edit-status"),
    recommendedColumnId: get("edit-recommendedColumnId") ? Number(get("edit-recommendedColumnId")) : null,
    tags: get("edit-tags").split(/[，,]/).map((item) => item.trim()).filter(Boolean),
    rawText: get("edit-rawText"),
    iteration: {
      problem: get("edit-problem"),
      options: get("edit-options").split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
      verdict: get("edit-verdict"),
      result: get("edit-result"),
      value: get("edit-value"),
    },
    evidence: get("edit-evidence").split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
    nextTeaser: get("edit-nextTeaser"),
  };
}

async function saveEdit() {
  if (!editingMaterialId) return;
  await request(`/api/writing-materials/${editingMaterialId}`, { method: "PATCH", body: JSON.stringify(collectEditPayload()) });
  const dialog = document.getElementById("material-edit-dialog");
  dialog.close();
  editingMaterialId = null;
  toast("素材已更新");
  await load();
}

/* ---------- 自主写作 / 自定义图文 ---------- */
async function load() {
  const status = document.getElementById("material-status-filter")?.value || "";
  const sort = document.getElementById("material-sort-filter")?.value || "latest";
  const [loadedColumns, loaded] = await Promise.all([request("/api/content-columns"), request(`/api/writing-materials?${new URLSearchParams({ ...(status ? { status } : {}), ...(sort === 'feedback' ? { sort } : {}) })}`)]);
  columns = loadedColumns; renderColumns(columns); materials = loaded;
  const visibleIds = new Set(materials.map((item) => Number(item.id)));
  for (const id of [...selectedMaterialIds]) if (!visibleIds.has(id)) selectedMaterialIds.delete(id);
  renderMaterials();
}

function bind() {
  if (bound) return; bound = true;
  window.addEventListener("material-created", () => load().catch((error) => toast(error.message, "error")));
  document.getElementById("material-capture-form")?.addEventListener("submit", async (event) => {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    try { await request("/api/writing-materials", { method: "POST", body: JSON.stringify({ sourceType: data.get("sourceType"), capturedAt: data.get("capturedAt"), title: data.get("title"), rawText: data.get("rawText"), tags: String(data.get("tags") || "").split(/[，,]/).map((item) => item.trim()).filter(Boolean) }) }); form.reset(); form.querySelector('[name="capturedAt"]').value = new Date().toISOString().slice(0, 10); toast("素材已放入素材箱", "success"); await load(); } catch (error) { toast(error.message, "error"); }
  });
  document.getElementById("material-status-filter").addEventListener("change", () => load().catch((error) => toast(error.message, "error")));
  document.getElementById("material-search")?.addEventListener("input", (event) => {
    searchText = event.target.value.trim().toLocaleLowerCase();
    selectedMaterialIds.clear();
    renderMaterials();
  });
  document.getElementById("material-sort-filter")?.addEventListener("change", () => load().catch((error) => toast(error.message, "error")));
  document.getElementById("toggle-column-form").addEventListener("click", () => { const form = document.getElementById("column-form"); form.hidden = !form.hidden; });
  document.getElementById("column-form").addEventListener("submit", async (event) => { event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); const modes = [data.get("experience") ? "experience" : "", data.get("tutorial") ? "tutorial" : ""].filter(Boolean); try { await request("/api/content-columns", { method: "POST", body: JSON.stringify({ name: data.get("name"), description: data.get("description"), writingModes: modes }) }); form.reset(); form.querySelector('[name="experience"]').checked = true; form.hidden = true; toast("栏目已保存", "success"); await load(); } catch (error) { toast(error.message, "error"); } });
  document.getElementById("material-edit-form").addEventListener("submit", (event) => { event.preventDefault(); saveEdit().catch((error) => toast(error.message, "error")); });
  document.addEventListener("click", async (event) => {
    const closeButton = event.target.closest("[data-material-dialog-close]");
    if (closeButton) { closeButton.closest("dialog")?.close(); return; }
    const select = event.target.closest("[data-material-select]");
    if (select) {
      const id = Number(select.dataset.materialSelect);
      if (select.checked) selectedMaterialIds.add(id); else selectedMaterialIds.delete(id);
      select.closest(".material-card")?.classList.toggle("material-card-selected", select.checked);
      syncSelectionToolbar();
    }
    const writeOne = event.target.closest("[data-material-write]");
    if (writeOne) {
      await startIndependentWriting([Number(writeOne.dataset.materialWrite)]);
      return;
    }
    if (event.target.closest("[data-material-write-selected]")) {
      await startIndependentWriting([...selectedMaterialIds]);
      return;
    }
    const socialOne = event.target.closest("[data-material-social]");
    if (socialOne) {
      await startCustomSocial([Number(socialOne.dataset.materialSocial)]);
      return;
    }
    if (event.target.closest("[data-material-social-selected]")) {
      await startCustomSocial([...selectedMaterialIds]);
      return;
    }
    const edit = event.target.closest("[data-material-edit]");
    if (edit) {
      const material = materials.find((item) => Number(item.id) === Number(edit.dataset.materialEdit));
      if (material) openEditDialog(material);
      return;
    }
    const assess = event.target.closest("[data-material-assess]");
    if (assess) { assess.disabled = true; assess.textContent = "正在判断…"; try { await request(`/api/writing-materials/${assess.dataset.materialAssess}/assessment`, { method: "POST", body: "{}" }); await load(); const detail = document.querySelector(`[data-assessment-for="${assess.dataset.materialAssess}"]`); if (detail) detail.open = true; } catch (error) { toast(error.message, "error"); } finally { assess.disabled = false; assess.textContent = "分析与推荐"; } }
  });
}

export default async function loadMaterialInbox() {
  bind(); const date = document.querySelector('#material-capture-form [name="capturedAt"]'); if (date && !date.value) date.value = new Date().toISOString().slice(0, 10); await load();
}
