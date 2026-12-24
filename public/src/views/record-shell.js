import { state } from "../core/state.js";
import { request } from "../core/http.js";
import { escapeHtml, toast } from "../core/ui.js";
import { candidateMode } from "./social-editor-model.js";

/* Three stable top-level modules. All former sidebar pages remain reachable
   inside the module they belong to; record-specific work stays under a record. */
export const MODULES = {
  radar: {
    label: "热点雷达",
    pages: [
      ["radar", "热点雷达"],
      ["daily", "每日早报"],
      ["material-inbox", "素材箱"],
      ["hotspots", "热点档案"],
    ],
  },
  records: { label: "创作记录", pages: null },
  artifacts: {
    label: "产物管理",
    pages: [
      ["artifacts", "全部交付物"],
      ["publication", "发布中心"],
      ["calendar", "内容日历"],
      ["wechat-review-prep", "复盘数据台"],
      ["wechat-review", "公众号复盘"],
      ["content-feedback", "内容反哺"],
    ],
  },
  settings: {
    label: "设置与扩展",
    pages: [
      ["sources", "采集源管理"],
      ["skills", "技能与工具"],
      ["account", "账号画像"],
      ["system", "运行与配置"],
      ["logs", "任务日志"],
    ],
  },
};

export const MODULE_OF_VIEW = {
  radar: "radar", daily: "radar", "material-inbox": "radar", hotspots: "radar",
  dashboard: "records", batches: "records", overview: "records", editorial: "records",
  tutorial: "records", editor: "records", preview: "records", cover: "records",
  "social-editor": "records", "social-event": "records", "social-custom": "records",
  "micro-editor": "records", artifacts: "artifacts", publication: "artifacts",
  calendar: "artifacts", "wechat-review-prep": "artifacts", "wechat-review": "artifacts",
  "content-feedback": "artifacts", sources: "settings", skills: "settings",
  account: "settings", system: "settings", logs: "settings",
};

const VIEW_CONTEXT = {
  dashboard: { tab: "overview" },
  overview: { tab: "topics" },
  editorial: { tab: "article", mode: "hotspot" },
  tutorial: { tab: "article", mode: "self" },
  editor: { tab: "article", mode: "delivery" },
  preview: { tab: "article", mode: "delivery" },
  cover: { tab: "article", mode: "delivery" },
  "social-editor": { tab: "social", mode: "tool" },
  "social-event": { tab: "social", mode: "event" },
  "social-custom": { tab: "social", mode: "self" },
  "micro-editor": { tab: "micro" },
};

const ARTICLE_MODES = [["hotspot", "热点文章"], ["self", "自主写作"], ["delivery", "成稿交付"]];
const SOCIAL_MODES = [["tool", "工具图文"], ["event", "事件图文"], ["self", "自主图文"]];
const MODE_LABEL = Object.fromEntries([...ARTICLE_MODES, ...SOCIAL_MODES]);
const TAB_LABEL = { overview: "总览", topics: "选题池", article: "文章", social: "图文", micro: "贴文", outputs: "本记录产物" };
const MODE_ROUTES = {
  article: { hotspot: "editorial", self: "tutorial", delivery: "editor" },
  social: { tool: "social-editor", event: "social-event", self: "social-custom" },
};
const summaryCache = new Map();
const lastModes = new Map();
let pendingFlash = null;
let currentFlash = "";
let renderToken = 0;
let bound = false;

function asList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.articles)) return payload.articles;
  if (Array.isArray(payload?.documents)) return payload.documents;
  return [];
}

function isRecordOutputsRoute(route = "") {
  return /^artifacts\/record\/[^/]+/.test(route);
}

function recordIdFromRoute(route = "") {
  const match = String(route).match(/^artifacts\/record\/([^/]+)/);
  if (!match) return "";
  try { return decodeURIComponent(match[1]); } catch { return match[1]; }
}

export function moduleFor(view, route = "") {
  if (view === "artifacts" && isRecordOutputsRoute(route)) return "records";
  return MODULE_OF_VIEW[view] || "radar";
}

export function recordContextFor(view, route = "") {
  if (view === "batches") return { archive: true };
  if (view === "artifacts" && isRecordOutputsRoute(route)) return { tab: "outputs", recordId: recordIdFromRoute(route) };
  const context = VIEW_CONTEXT[view];
  return context ? { ...context } : null;
}

export function renderModuleTabs(view, route = "") {
  const el = document.getElementById("module-tabs");
  if (!el) return;
  const moduleKey = moduleFor(view, route);
  const config = MODULES[moduleKey];
  if (!config?.pages || moduleKey === "records") {
    el.hidden = true;
    el.replaceChildren();
    return;
  }
  el.hidden = false;
  el.innerHTML = config.pages.map(([page, label]) =>
    `<button type="button" class="module-tab" role="tab" data-go="${page}" aria-selected="${page === view}">${escapeHtml(label)}</button>`
  ).join("");
}

export function syncRecordShellForRoute(view, route = "") {
  const shell = document.getElementById("record-shell");
  if (!shell) return;
  const context = recordContextFor(view, route);
  document.body.classList.toggle("record-shell-active", Boolean(context));
  if (!context) {
    shell.hidden = true;
    shell.replaceChildren();
    return;
  }
  shell.hidden = false;
}

function activeBatch() {
  return state.batches.find((batch) => batch.id === state.activeBatchId) || null;
}

function recordFor(id) {
  return state.batches.find((batch) => batch.id === id) || null;
}

function regularBatches() {
  return state.batches
    .filter((batch) => batch.batch_type !== "daily")
    .sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || String(b.batch_date || "").localeCompare(String(a.batch_date || "")) || String(b.id).localeCompare(String(a.id)));
}

function statusOf(batch) {
  const lifecycle = batch.lifecycle_status || "active";
  if (lifecycle === "completed") return { label: "已完成", done: true };
  if (lifecycle === "archived") return { label: "已归档", done: true };
  const stages = { collect: "采集", synthesis: "研判", editorial: "编辑会", drafting: "成稿", review: "审稿", typeset: "排版", preview: "预览" };
  return { label: `进行中${batch.stage && stages[batch.stage] ? " · " + stages[batch.stage] : ""}`, done: false };
}

function batchTitle(batch) {
  const raw = String(batch?.title || "未命名创作记录").trim();
  return raw.replace(/^创作记录[｜|]\s*/, "").replace(/^突发专题[｜|]\s*/, "") || raw;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadSummary(batchId) {
  if (!batchId) throw new Error("缺少当前记录");
  const base = `/api/batches/${encodeURIComponent(batchId)}`;
  const results = await Promise.allSettled([
    request(`${base}/candidates?kind=hotspot`),
    request(`${base}/candidates?track=social_cards`),
    request(`${base}/candidates?track=micro_post`),
    request(`${base}/custom-articles`),
    request(`${base}/documents`),
  ]);
  const value = (index) => results[index].status === "fulfilled" ? asList(results[index].value) : [];
  const hotspot = value(0);
  const social = value(1);
  const micro = value(2);
  const custom = value(3);
  const documents = value(4);
  const socialModes = { tool: 0, event: 0, self: 0 };
  for (const item of social) {
    const mode = candidateMode(item.output_mode);
    const key = mode === "custom" ? "self" : mode === "event" ? "event" : "tool";
    socialModes[key] += 1;
  }
  return {
    modes: {
      article: { hotspot: hotspot.length > 0, self: custom.length > 0, delivery: documents.length > 0 },
      social: { tool: socialModes.tool > 0, event: socialModes.event > 0, self: socialModes.self > 0 },
      micro: micro.length > 0,
    },
    counts: { hotspot: hotspot.length, custom: custom.length, documents: documents.length, social: social.length, micro: micro.length },
  };
}

export function modesFor(tab, summary) {
  const modes = summary?.modes?.[tab];
  if (!modes) return [];
  return tab === "article"
    ? ARTICLE_MODES.filter(([id]) => modes[id]).map(([id]) => id)
    : tab === "social"
      ? SOCIAL_MODES.filter(([id]) => modes[id]).map(([id]) => id)
      : [];
}

export function contextTabModes(tab, summary, context) {
  const modes = modesFor(tab, summary);
  if (context.tab === tab && context.mode) {
    if (!modes.includes(context.mode)) modes.push(context.mode);
  }
  if (tab === "article") return ARTICLE_MODES.map(([id]) => id).filter((id) => modes.includes(id));
  if (tab === "social") return SOCIAL_MODES.map(([id]) => id).filter((id) => modes.includes(id));
  return modes;
}

export function availableTabs(summary, context) {
  const tabs = ["overview", "topics"];
  if (context.tab === "article" || summary?.modes?.article?.hotspot || summary?.modes?.article?.self || summary?.modes?.article?.delivery) tabs.push("article");
  if (context.tab === "social" || summary?.modes?.social?.tool || summary?.modes?.social?.event || summary?.modes?.social?.self) tabs.push("social");
  if (context.tab === "micro" || summary?.modes?.micro) tabs.push("micro");
  tabs.push("outputs");
  return tabs;
}

export function preferredMode(tab, summary, recordId) {
  const modes = modesFor(tab, summary);
  const saved = lastModes.get(recordId)?.[tab];
  if (saved && modes.includes(saved)) return saved;
  if (tab === "article") return modes.includes("delivery") ? "delivery" : modes.includes("hotspot") ? "hotspot" : modes[0] || "";
  if (tab === "social") return modes.includes("tool") ? "tool" : modes.includes("event") ? "event" : modes[0] || "";
  return "";
}

export function routeForMode(tab, mode) {
  return MODE_ROUTES[tab]?.[mode] || (tab === "micro" ? "micro-editor" : "dashboard");
}

export function routeForTab(tab, summary, context, recordId) {
  const encoded = encodeURIComponent(recordId);
  if (tab === "overview") return `dashboard/record/${encoded}`;
  if (tab === "topics") return "overview";
  if (tab === "outputs") return `artifacts/record/${encoded}`;
  if (tab === "micro") return "micro-editor";
  if (tab === "article" || tab === "social") {
    const modes = context.tab === tab && context.mode ? contextTabModes(tab, summary, context) : modesFor(tab, summary);
    let mode = context.tab === tab && context.mode && modes.includes(context.mode) ? context.mode : preferredMode(tab, summary, recordId);
    if (!mode || !modes.includes(mode)) mode = modes[0] || "";
    return mode ? routeForMode(tab, mode) : `dashboard/record/${encoded}`;
  }
  return `dashboard/record/${encoded}`;
}

function rerenderSelectValue() {
  const record = activeBatch();
  const select = document.querySelector("#record-shell-select");
  if (select && record && select.value !== record.id) select.value = record.id;
}

function archiveMarkup() {
  const current = activeBatch();
  const back = current ? `<button type="button" class="rs-back-link" data-rs-back>← 返回当前记录</button>` : "";
  return `<div class="rs-archive-head"><div><span class="kicker">RECORD ARCHIVE</span><h2>全部记录</h2><p>原来的“创作管理”收进这里。选择任一条记录会打开它的工作壳；日常创作不需要在这里反复跳转。</p></div><div class="rs-archive-actions">${back}</div></div>`;
}

function shellMarkup({ record, context, summary, loading }) {
  const tabs = availableTabs(summary, context);
  const currentTab = context.tab;
  const title = record ? batchTitle(record) : "当前创作记录";
  const status = record ? statusOf(record) : { label: "正在加载", done: false };
  const statusClass = status.done ? " is-done" : "";
  const modeList = currentTab === "article" ? contextTabModes("article", summary, context) : currentTab === "social" ? contextTabModes("social", summary, context) : [];
  const showModes = (currentTab === "article" || currentTab === "social") && modeList.length > 0;
  const activeMode = context.mode || "";
  const modeDefs = currentTab === "article" ? ARTICLE_MODES : SOCIAL_MODES;
  const options = regularBatches();
  if (record && !options.some((batch) => batch.id === record.id)) options.unshift(record);
  const selector = options.length
    ? `<select class="rs-select" id="record-shell-select" aria-label="切换当前创作记录">${options.map((batch) => `<option value="${escapeHtml(batch.id)}" ${batch.id === state.activeBatchId ? "selected" : ""}>${escapeHtml(batch.batch_date || "")} · ${escapeHtml(batchTitle(batch))}</option>`).join("")}</select>`
    : `<span class="rs-loading">暂无可切换的创作记录</span>`;
  return `<div class="rs-toolbar"><label class="rs-picker"><span>当前记录</span>${selector}</label><p class="rs-toolbar-hint">切换记录只更新记录内页签和内容，始终留在这个工作壳。</p><button type="button" class="rs-archive-link" data-rs-archive>全部记录 · 创作管理 →</button></div>
    <div class="rs-hero"><div class="rs-meta">${record ? `<span class="rs-date">${escapeHtml(record.batch_date || "")}</span><span class="rs-dot"></span><span>创作记录</span><span class="rs-status${statusClass}">${escapeHtml(status.label)}</span>` : ""}</div><h2>${escapeHtml(title)}</h2>${record?.note ? `<p>${escapeHtml(String(record.note).replace(/创作批次/g, "创作记录"))}</p>` : ""}</div>
    <div class="rs-tabbar"><div class="rs-tabs workspace-tablist" role="tablist" aria-label="当前创作记录工作区">${tabs.map((tab) => `<button type="button" class="rs-tab" role="tab" data-rs-tab="${tab}" aria-selected="${tab === currentTab}">${escapeHtml(TAB_LABEL[tab] || tab)}</button>`).join("")}</div><div class="rs-new-wrap"><button type="button" class="rs-new-toggle" data-rs-new-toggle aria-haspopup="true" aria-expanded="false" aria-controls="rs-new-menu">＋ 新建 <span aria-hidden="true">▾</span></button><div class="rs-new-menu" id="rs-new-menu" hidden><button type="button" data-rs-new="writing"><b>自主写作</b><small>不依赖候选：心得经验 / 使用教程</small></button><button type="button" data-rs-new="social"><b>自主图文</b><small>不依赖候选：自定义主题、素材和故事板</small></button></div></div></div>
    ${showModes ? `<div class="rs-modebar"><span class="rs-mode-label">${currentTab === "article" ? "文章工作区" : "图文工作区"}</span><div class="rs-mode-tabs workspace-tablist" role="tablist" aria-label="${currentTab === "article" ? "文章工作模式" : "图文工作模式"}">${modeDefs.filter(([id]) => modeList.includes(id)).map(([id, label]) => `<button type="button" class="rs-mode-tab" role="tab" data-rs-mode="${id}" aria-selected="${id === activeMode}">${label}</button>`).join("")}</div>${currentTab === "article" && activeMode === "delivery" ? `<span class="rs-delivery-hint">编辑器 → 公众号排版 → 文章封面，都在同一记录里</span>` : ""}</div>` : ""}
    ${currentFlash ? `<div class="rs-flash" role="status"><span>${escapeHtml(currentFlash)}</span><button type="button" data-rs-dismiss-flash>知道了</button></div>` : ""}
    ${loading ? `<div class="rs-loading" role="status">正在更新本记录的工作区…</div>` : ""}`;
}

function renderRecordShell(view, route, summary, options = {}) {
  const shell = document.getElementById("record-shell");
  if (!shell) return;
  const context = recordContextFor(view, route);
  if (!context) return;
  if (context.archive) {
    shell.innerHTML = archiveMarkup();
    return;
  }
  const record = activeBatch();
  shell.innerHTML = shellMarkup({ record, context, summary, loading: options.loading });
}

/* Called after the view module has loaded, so the active record is resolved. */
export async function refreshRecordShell(view, route = "") {
  const shell = document.getElementById("record-shell");
  const context = recordContextFor(view, route);
  if (!shell) return;
  if (!context) {
    shell.hidden = true;
    shell.replaceChildren();
    document.body.classList.remove("record-shell-active");
    return;
  }
  bindRecordShell();
  document.body.classList.add("record-shell-active");
  shell.hidden = false;
  currentFlash = "";
  if (pendingFlash && pendingFlash.batchId === state.activeBatchId) {
    currentFlash = pendingFlash.text;
    pendingFlash = null;
  }

  if (context.archive) {
    const token = ++renderToken;
    await delay(20);
    if (token !== renderToken) return;
    renderRecordShell(view, route, null);
    return;
  }

  const token = ++renderToken;
  const cached = summaryCache.get(state.activeBatchId);
  shell.innerHTML = shellMarkup({ record: activeBatch(), context, summary: cached, loading: true });
  let summary = null;
  try {
    summary = await loadSummary(state.activeBatchId);
    if (summary) summaryCache.set(state.activeBatchId, summary);
  } catch (error) {
    toast("记录页签加载失败：" + (error?.message || "请刷新重试"), "error");
  }
  if (token !== renderToken) return;
  if (window.__activeView && window.__activeView !== view) return;
  renderRecordShell(view, route, summary || summaryCache.get(state.activeBatchId), { loading: false });
  const active = recordContextFor(view, route);
  rememberMode(state.activeBatchId, active);
  rerenderSelectValue();
}

function closeNewMenu() {
  const shell = document.getElementById("record-shell");
  const menu = shell?.querySelector("#rs-new-menu");
  const toggle = shell?.querySelector("[data-rs-new-toggle]");
  if (menu) menu.hidden = true;
  if (toggle) toggle.setAttribute("aria-expanded", "false");
}

function rememberMode(recordId, context) {
  if (!recordId || !context?.mode) return;
  if (context.tab !== "article" && context.tab !== "social") return;
  const entry = lastModes.get(recordId) || {};
  entry[context.tab] = context.mode;
  lastModes.set(recordId, entry);
}

async function switchRecord(nextId) {
  if (!nextId || nextId === state.activeBatchId) return;
  const activeView = window.__activeView || "dashboard";
  const route = location.hash.slice(1);
  const context = recordContextFor(activeView, route);
  if (!context || context.archive) return;
  let nextSummary = null;
  try {
    nextSummary = await loadSummary(nextId);
    summaryCache.set(nextId, nextSummary);
  } catch (error) {
    toast("切换记录失败：" + (error?.message || "请重试"), "error");
    rerenderSelectValue();
    return;
  }
  state.activeBatchId = nextId;
  const encoded = encodeURIComponent(nextId);
  let target = `dashboard/record/${encoded}`;
  let message = "";
  if (context.tab === "overview") {
    target = `dashboard/record/${encoded}`;
  } else if (context.tab === "topics") {
    target = "overview";
  } else if (context.tab === "outputs") {
    target = `artifacts/record/${encoded}`;
  } else if (context.tab === "micro") {
    if (nextSummary.modes.micro) target = "micro-editor";
    else message = "这条记录还没有「贴文」工作区，已回到总览。";
  } else if (context.tab === "article" || context.tab === "social") {
    const familyLabel = context.tab === "article" ? "文章" : "图文";
    const modes = modesFor(context.tab, nextSummary);
    let nextMode = context.mode && modes.includes(context.mode) ? context.mode : "";
    if (!nextMode) nextMode = preferredMode(context.tab, nextSummary, nextId);
    if (modes.length && nextMode) {
      target = routeForMode(context.tab, nextMode);
      if (context.mode && nextMode !== context.mode) message = `这条记录没有「${MODE_LABEL[context.mode] || context.mode}」工作区，已切到可用的「${MODE_LABEL[nextMode] || nextMode}」。`;
    } else {
      message = `这条记录还没有「${familyLabel}」工作区，已回到总览。`;
    }
  }
  pendingFlash = message ? { batchId: nextId, text: message } : null;
  try {
    await window.go(target);
  } catch (error) {
    pendingFlash = null;
    toast("切换记录失败：" + (error?.message || "请重试"), "error");
  }
}

function activeViewFamily() {
  const view = window.__activeView || "";
  return VIEW_CONTEXT[view]?.tab === "article" || VIEW_CONTEXT[view]?.tab === "social" ? VIEW_CONTEXT[view].tab : "";
}

function bindRecordShell() {
  if (bound) return;
  bound = true;

  document.getElementById("record-shell")?.addEventListener("change", (event) => {
    if (event.target.id === "record-shell-select") switchRecord(event.target.value);
  });

  document.addEventListener("click", (event) => {
    const shell = event.target.closest("#record-shell");
    if (!shell) {
      closeNewMenu();
      return;
    }
    const currentView = window.__activeView || "";
    const currentContext = recordContextFor(currentView, location.hash.slice(1)) || {};
    const tabButton = event.target.closest("[data-rs-tab]");
    if (tabButton) {
      const tab = tabButton.dataset.rsTab;
      if (tab === currentContext.tab) return;
      const recordId = state.activeBatchId;
      if (!recordId) return;
      const summary = summaryCache.get(recordId);
      closeNewMenu();
      window.go(routeForTab(tab, summary, currentContext, recordId));
      return;
    }
    const modeButton = event.target.closest("[data-rs-mode]");
    if (modeButton) {
      const mode = modeButton.dataset.rsMode;
      if (mode === currentContext.mode) return;
      const tab = activeViewFamily();
      if (!tab) return;
      closeNewMenu();
      window.go(routeForMode(tab, mode));
      return;
    }
    const toggle = event.target.closest("[data-rs-new-toggle]");
    if (toggle) {
      const menu = shell.querySelector("#rs-new-menu");
      if (!menu) return;
      const opening = menu.hidden;
      menu.hidden = !opening;
      toggle.setAttribute("aria-expanded", String(opening));
      return;
    }
    const newButton = event.target.closest("[data-rs-new]");
    if (newButton) {
      closeNewMenu();
      window.go(newButton.dataset.rsNew === "writing" ? "tutorial" : "social-custom");
      return;
    }
    const archive = event.target.closest("[data-rs-archive]");
    if (archive) {
      closeNewMenu();
      window.go("batches");
      return;
    }
    const back = event.target.closest("[data-rs-back]");
    if (back) {
      const recordId = state.activeBatchId;
      window.go(recordId ? `dashboard/record/${encodeURIComponent(recordId)}` : "dashboard");
      return;
    }
    const dismiss = event.target.closest("[data-rs-dismiss-flash]");
    if (dismiss) {
      currentFlash = "";
      shell.querySelector(".rs-flash")?.remove();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeNewMenu();
  });
}
