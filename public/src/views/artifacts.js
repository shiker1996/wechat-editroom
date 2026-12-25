import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml, formatDate, openArtifactPreview, toast } from "../core/ui.js";
import { state } from "../core/state.js";
import loadOverview from "./dashboard.js";

export async function reindex() {
  const result = await request("/api/artifacts/reindex", { method: "POST" });
  toast(`扫描完成，发现 ${result.indexed} 份产物`, "success");
  await Promise.all([loadArtifacts(), loadOverview()]);
}

const DELIVERABLE_VARIANTS = {
  article: [
    { key: "final", label: "终稿", match: (item) => ["文章终稿", "早报终稿"].includes(item.kind) },
    { key: "html", label: "排版 HTML", match: (item) => item.kind === "门禁后 HTML" },
    { key: "cover", label: "封面", match: (item) => item.kind === "封面图" },
    { key: "images", label: "图片就绪文章", match: (item) => ["图片就绪文章", "预渲染文章"].includes(item.kind) },
    { key: "draft", label: "HTML 初稿", match: (item) => item.kind === "HTML 初稿" },
  ],
  social: [
    { key: "pages", label: "成片 PNG", match: (item) => item.kind === "AI 视觉 PNG" },
    { key: "html", label: "图文 HTML", match: (item) => ["AI 视觉 HTML", "图文 HTML"].includes(item.kind) },
    { key: "copy", label: "发布文案", match: (item) => item.kind === "图文配套文案" },
    { key: "title", label: "发布标题", match: (item) => item.kind === "公众号发布标题" },
    { key: "design", label: "设计方案", match: (item) => item.kind === "图文设计方案" },
  ],
};
const TYPE_LABEL = { article: "文章交付包", social: "图文交付包" };

let bound = false;
let activeDeliverables = new Map();
let openDeliverableKey = "";
let openVariantKey = "";

function cleanBatchTitle(title) {
  return String(title || "未命名创作记录").trim().replace(/^(创作记录|突发专题|工具图文|自主写作)[｜|]\s*/, "") || "未命名创作记录";
}

function newestFirst(a, b) {
  return String(b.modified_at || "").localeCompare(String(a.modified_at || "")) || Number(b.id || 0) - Number(a.id || 0);
}

function inferDeliverableType(item) {
  const kind = String(item.kind || "");
  if (item.track === "social_cards") return "social";
  if (item.track === "article") return "article";
  if (/AI 视觉 PNG|AI 视觉 HTML|图文 HTML|图文配套文案|公众号发布标题|图文设计方案/.test(kind)) return "social";
  if (/文章终稿|早报终稿|门禁后 HTML|HTML 初稿|图片就绪文章|文章初稿|封面图|预渲染文章|文章排版/.test(kind)) return "article";
  return "";
}

// 派生产物（排版 HTML / HTML 初稿 / 图片就绪文章等）可能没带 candidate_id，
// 但文件路径里保留了候选目录（articles/<batch>-<候选编号>/ 或 social-cards/<batch>-<候选编号>/）。
// 从路径回推候选编号，避免把同一创作记录下不同候选的产物混进同一个交付包。
export function candidateCodeFromArtifact(item) {
  const explicit = String(item?.candidate_id || "").trim();
  if (explicit) return explicit.toUpperCase();
  const filePath = String(item?.file_path || "").replaceAll("\\", "/").toLowerCase();
  const batchId = String(item?.batch_id || "").toLowerCase();
  if (!filePath || !batchId) return "";
  const socialPrefix = `social-cards/${batchId}-`;
  const socialIndex = filePath.indexOf(socialPrefix);
  if (socialIndex >= 0) return filePath.slice(socialIndex + socialPrefix.length).split("/")[0].toUpperCase();
  const articlePrefix = `articles/${batchId}-`;
  const articleIndex = filePath.indexOf(articlePrefix);
  if (articleIndex >= 0) return filePath.slice(articleIndex + articlePrefix.length).split("/")[0].toUpperCase();
  if (filePath.includes(`articles/${batchId}/daily/`)) return "DAILY";
  return "";
}

/** Group the file archive into real deliverable packages. Process files stay available
 *  under "按文件查看全部产物" instead of inflating the package list. */
export function buildDeliverables(items) {
  const groups = new Map();
  // 先把候选编号 -> 候选行 ID 建索引：带 candidate_row_id 的终稿和只有路径的派生产物
  // 会落到同一个候选分组里。
  const rowIdByCode = new Map();
  for (const item of items) {
    const code = String(item?.candidate_id || "").trim().toUpperCase();
    if (code && item?.candidate_row_id != null) rowIdByCode.set(`${item.batch_id}|${code}`, Number(item.candidate_row_id));
  }
  const resolved = [];
  const tokensByBatchType = new Map();
  for (const item of items) {
    if (!item.batch_id) continue;
    const type = inferDeliverableType(item);
    if (!type) continue;
    const candidateCode = candidateCodeFromArtifact(item);
    const mappedRowId = item.candidate_row_id != null
      ? Number(item.candidate_row_id)
      : (candidateCode ? rowIdByCode.get(`${item.batch_id}|${candidateCode}`) : null);
    const token = mappedRowId != null ? `row:${mappedRowId}` : (candidateCode ? `code:${candidateCode}` : "");
    if (token) {
      const bucket = `${item.batch_id}|${type}`;
      if (!tokensByBatchType.has(bucket)) tokensByBatchType.set(bucket, new Set());
      tokensByBatchType.get(bucket).add(token);
    }
    resolved.push({ item, type, candidateCode, token });
  }
  for (const { item, type, candidateCode, token: resolvedToken } of resolved) {
    let token = resolvedToken;
    if (!token) {
      // 无候选编号、无路径可推断的旧产物：只有该记录该类型仅存在一个候选时才跟随它，
      // 多个候选并存时宁可单列，也不把未知产物混入某个候选的交付包。
      const candidates = [...(tokensByBatchType.get(`${item.batch_id}|${type}`) || [])];
      if (candidates.length === 1) token = candidates[0];
    }
    const key = `${item.batch_id}|${type}|${token || "record"}`;
    if (!groups.has(key)) groups.set(key, { key, batchId: item.batch_id, type, candidateCode, items: [] });
    if (!groups.get(key).candidateCode && candidateCode) groups.get(key).candidateCode = candidateCode;
    groups.get(key).items.push(item);
  }
  const packages = [];
  for (const group of groups.values()) {
    const specs = DELIVERABLE_VARIANTS[group.type] || [];
    const variants = specs.map((spec) => {
      let matches = group.items.filter(spec.match);
      if (!matches.length) return null;
      matches = spec.key === "pages" ? matches.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))) : matches.sort(newestFirst);
      return { key: spec.key, label: spec.label, primary: matches[0], artifacts: matches };
    }).filter(Boolean);
    if (!variants.length) continue;
    const labels = variants.map((variant) => variant.label);
    const sourceItems = variants.flatMap((variant) => variant.artifacts);
    const hotspotTitle = sourceItems.map((item) => item.hotspot_title).find(Boolean) || "";
    const batchTitle = cleanBatchTitle(group.items.map((item) => item.batch_title).find(Boolean));
    const batchDate = group.items.map((item) => item.batch_date).find(Boolean) || "";
    const updatedAt = sourceItems.map((item) => item.modified_at).filter(Boolean).sort().pop() || "";
    const status = group.type === "article"
      ? (labels.includes("终稿") && labels.includes("排版 HTML") ? "终稿已排版" : labels.includes("终稿") ? "有终稿" : "过程稿")
      : (labels.includes("成片 PNG") ? "图文已成片" : "待成片");
    packages.push({
      key: group.key,
      batchId: group.batchId,
      type: group.type,
      typeLabel: TYPE_LABEL[group.type],
      title: hotspotTitle || batchTitle,
      recordTitle: batchTitle,
      candidateCode: group.candidateCode || "",
      batchDate,
      status,
      updatedAt,
      fileCount: sourceItems.length,
      variants,
    });
  }
  return packages.sort((a, b) => String(b.batchDate).localeCompare(String(a.batchDate)) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function deliverableCardMarkup(pkg) {
  const candidateLabel = pkg.candidateCode && pkg.candidateCode !== "DAILY" ? ` · ${pkg.candidateCode}` : "";
  return `<button type="button" class="artifact-card deliverable-card" data-deliverable="${escapeHtml(pkg.key)}" aria-label="打开${escapeHtml(pkg.typeLabel)}：${escapeHtml(pkg.title)}">
    <div class="artifact-card-flags"><span class="deliverable-badge" data-type="${pkg.type}">${escapeHtml(pkg.typeLabel)}</span><span class="deliverable-status">${escapeHtml(pkg.status)}</span></div>
    <h3>${escapeHtml(pkg.title)}</h3>
    <p class="deliverable-record">${escapeHtml(pkg.recordTitle)} · ${escapeHtml(pkg.batchDate)}${escapeHtml(candidateLabel)}</p>
    <div class="deliverable-chips">${pkg.variants.map((variant) => `<span>${escapeHtml(variant.label)}${variant.key === "pages" ? ` ×${variant.artifacts.length}` : ""}</span>`).join("")}</div>
    <div class="deliverable-foot"><span>${pkg.fileCount} 个成品文件 · ${escapeHtml(formatDate(pkg.updatedAt))}</span><b>打开交付包 →</b></div>
  </button>`;
}

function rawFileCardMarkup(item) {
  const ext = String(item.name || "").split(".").pop().toUpperCase();
  return `<article class="artifact-card" data-artifact="${item.id}"><div class="artifact-card-flags"><span class="file-tab">${escapeHtml(ext)}</span>${item.track ? `<span class="artifact-track">${item.track === "social_cards" ? "图文" : "文章"} · ${escapeHtml(item.candidate_id || "")}</span>` : ""}</div><h3>${escapeHtml(item.kind)}</h3><p>${escapeHtml(item.name)}</p>${item.hotspot_title ? `<small class="artifact-topic">${escapeHtml(item.hotspot_title)}</small>` : ""}<footer><span>${Math.max(1, Math.round(item.size / 1024))} KB</span><time>${formatDate(item.modified_at)}</time></footer></article>`;
}

function currentDeliverable() {
  return activeDeliverables.get(openDeliverableKey) || null;
}

function previewMarkup(variant) {
  if (variant.key === "pages") {
    return `<div class="deliverable-pages">${variant.artifacts.map((item, index) => `<a class="deliverable-page" href="/api/artifacts/${item.id}/preview" target="_blank" rel="noopener" aria-label="预览第 ${index + 1} 页：${escapeHtml(item.name)}"><img src="/api/artifacts/${item.id}/content" alt="第 ${index + 1} 页：${escapeHtml(item.name)}" loading="lazy"><small>${escapeHtml(String(item.name).split("/").pop())}</small></a>`).join("")}</div>`;
  }
  return `<iframe class="deliverable-frame" src="/api/artifacts/${variant.primary.id}/preview" title="${escapeHtml(variant.label)} 预览" sandbox="allow-same-origin"></iframe>`;
}

function renderDeliverableDrawer() {
  const drawer = $("#deliverable-drawer");
  const backdrop = $("#deliverable-backdrop");
  if (!drawer || !backdrop) return;
  const pkg = currentDeliverable();
  if (!pkg) { closeDeliverable(); return; }
  const variant = pkg.variants.find((item) => item.key === openVariantKey) || pkg.variants[0];
  openVariantKey = variant.key;
  const candidateLabel = pkg.candidateCode && pkg.candidateCode !== "DAILY" ? ` · ${pkg.candidateCode}` : "";
  drawer.innerHTML = `<div class="deliverable-drawer-inner">
    <header class="deliverable-drawer-head"><div><span class="deliverable-badge" data-type="${pkg.type}">${escapeHtml(pkg.typeLabel)}</span><h2 id="deliverable-drawer-title">${escapeHtml(pkg.title)}</h2><p>${escapeHtml(pkg.recordTitle)} · ${escapeHtml(pkg.batchDate)}${escapeHtml(candidateLabel)} · ${escapeHtml(pkg.status)}</p></div><button type="button" class="close-button deliverable-drawer-close" data-close-deliverable aria-label="关闭交付包">×</button></header>
    <div class="deliverable-variants workspace-tablist" role="tablist" aria-label="交付包查看视图">${pkg.variants.map((item) => `<button type="button" role="tab" data-deliverable-variant="${item.key}" aria-selected="${item.key === variant.key}">${escapeHtml(item.label)}${item.key === "pages" ? ` ×${item.artifacts.length}` : ""}</button>`).join("")}</div>
    <div class="deliverable-preview" id="deliverable-preview">${previewMarkup(variant)}</div>
    <footer class="deliverable-drawer-foot"><div><b>${escapeHtml(variant.label)}</b><small>${variant.artifacts.length} 个文件 · 当前记录内修改后刷新此处</small></div><div class="deliverable-actions"><a class="outline-button" href="/api/artifacts/${variant.primary.id}/preview" target="_blank" rel="noopener">在新窗口打开</a><button type="button" class="primary-button" data-deliverable-workspace>在创作工作区打开 →</button></div></footer>
  </div>`;
  drawer.hidden = false;
  backdrop.hidden = false;
  document.body.classList.add("deliverable-open");
  drawer.querySelector("[data-close-deliverable]")?.focus();
}

function openDeliverable(key) {
  if (!activeDeliverables.has(key)) return;
  openDeliverableKey = key;
  openVariantKey = "";
  renderDeliverableDrawer();
}

function closeDeliverable() {
  openDeliverableKey = "";
  openVariantKey = "";
  const drawer = $("#deliverable-drawer");
  const backdrop = $("#deliverable-backdrop");
  if (drawer) { drawer.hidden = true; drawer.replaceChildren(); }
  if (backdrop) backdrop.hidden = true;
  document.body.classList.remove("deliverable-open");
}

function bindArtifacts() {
  if (bound) return;
  bound = true;
  document.getElementById("reindex-button").addEventListener("click", () => {
    reindex().catch((error) => toast(error.message, "error"));
  });
  document.addEventListener("click", (event) => {
    const deliverable = event.target.closest("[data-deliverable]");
    if (deliverable && deliverable.closest("#view-artifacts")) { openDeliverable(deliverable.dataset.deliverable); return; }
    const variant = event.target.closest("[data-deliverable-variant]");
    if (variant) { openVariantKey = variant.dataset.deliverableVariant; renderDeliverableDrawer(); return; }
    if (event.target.closest("[data-close-deliverable]")) { closeDeliverable(); return; }
    const workspace = event.target.closest("[data-deliverable-workspace]");
    if (workspace) {
      const pkg = currentDeliverable();
      if (!pkg) return;
      state.activeBatchId = pkg.batchId;
      closeDeliverable();
      window.go(pkg.type === "article" ? "editor" : "social-editor");
      return;
    }
    const artifact = event.target.closest("[data-artifact]");
    if (artifact && artifact.closest("#view-artifacts")) openArtifactPreview(`/api/artifacts/${artifact.dataset.artifact}/preview`, {
      originalUrl: `/api/artifacts/${artifact.dataset.artifact}/content`,
    });
  });
  $("#deliverable-backdrop")?.addEventListener("click", closeDeliverable);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !document.getElementById("deliverable-drawer")?.hidden) closeDeliverable();
  });
}

async function loadArtifacts() {
  const route = location.hash.slice(1);
  const recordMatch = route.match(/^artifacts\/record\/([^/]+)/);
  let batchId = "";
  if (recordMatch) {
    try { batchId = decodeURIComponent(recordMatch[1]); } catch { batchId = recordMatch[1]; }
    state.activeBatchId = batchId || state.activeBatchId;
    // 记录产物页允许直接刷新；缺少批次上下文时补齐当前记录（每日早报同样是期次记录）。
    if (batchId && !state.batches.some((batch) => batch.id === batchId)) {
      const batch = await request(`/api/batches/${encodeURIComponent(batchId)}`).catch(() => null);
      if (batch) state.batches.push(batch);
    }
  }
  const qs = batchId ? "?limit=300&batch_id=" + encodeURIComponent(batchId) : "?limit=500";
  const [items, stats] = await Promise.all([
    request("/api/artifacts" + qs),
    request("/api/articles/stats").catch(() => null),
  ]);
  const statsEl = document.getElementById("article-stats");
  if (stats && statsEl) {
    statsEl.innerHTML = [
      ["累计", stats.totalFinal, "篇已完结文章"],
      ["本月", stats.thisMonth, "篇"],
      ["本周", stats.thisWeek, "篇"],
    ].map(([label, value, note]) => `<div class="article-stat"><strong>${value}</strong><span>${label}<br><small>${note}</small></span></div>`).join("");
  }
  const batchLabel = batchId ? (state.batches.find((b) => b.id === batchId)?.batch_date || batchId) : "全部创作记录";
  const list = document.getElementById("artifact-list");
  const packages = buildDeliverables(items);
  activeDeliverables = new Map(packages.map((pkg) => [pkg.key, pkg]));
  const rawMarkup = items.map(rawFileCardMarkup).join("");
  if (!items.length) {
    list.innerHTML = `<div class="empty-state"><strong>${escapeHtml(batchLabel)}</strong> 下没有产物。尝试切换到其他创作记录或重新扫描工作区。</div>`;
    return;
  }
  if (!packages.length) {
    list.innerHTML = `<div class="artifact-grid">${rawMarkup}</div>`;
    return;
  }
  list.innerHTML = `<div class="deliverable-grid">${packages.map(deliverableCardMarkup).join("")}</div>
    <details class="artifact-files"><summary><span>按文件查看全部产物</span><small>${items.length} 个归档文件，包含过程稿、事实基座与中间产物</small></summary><div class="artifact-grid">${rawMarkup}</div></details>`;
}

export default async function loadArtifactsView() {
  bindArtifacts();
  closeDeliverable();
  return loadArtifacts();
}
