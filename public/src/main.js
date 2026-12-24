import { state } from "./core/state.js";
import { $$ } from "./core/dom.js";
import { request } from "./core/http.js";
import { toast, bindTablistKeyboardNavigation, bindDismissableDetails } from "./core/ui.js";
import { bindBatchDrawer } from "./views/batch-drawer.js";
import loadOverview from "./views/dashboard.js";
import { bindQuickMaterialCapture } from "./core/quick-material.js";
import { bindFirstRunWizard, openFirstRunWizard, shouldOpenFirstRunWizard } from "./core/first-run.js";
import { MODULES, moduleFor, renderModuleTabs, syncRecordShellForRoute, refreshRecordShell } from "./views/record-shell.js";

const viewModules = {
  radar: "./views/radar.js",
  dashboard: "./views/dashboard.js", batches: "./views/batches.js", overview: "./views/topic-overview.js", "micro-editor": "./views/micro-post.js",
  daily: "./views/daily.js", tutorial: "./views/tutorial.js", "social-editor": "./views/social-editor.js", "social-custom": "./views/social-editor.js", "social-event": "./views/social-editor.js", editorial: "./views/editorial.js",
  editor: "./views/editor.js", preview: "./views/preview.js", cover: "./views/cover.js", publication: "./views/publication.js",
  hotspots: "./views/hotspots.js", artifacts: "./views/artifacts.js",
  system: "./views/system.js", account: "./views/account.js", skills: "./views/skills.js", sources: "./views/subscriptions.js",
  logs: "./views/logs.js?v=20261218-usage-entry-1",
  calendar: "./views/calendar.js",
  "material-inbox": "./views/material-inbox.js", "wechat-review-prep": "./views/wechat-review-prep.js", "wechat-review": "./views/wechat-review.js", "content-feedback": "./views/content-feedback.js",
};

// 三个导航入口共用同一视图 DOM：工具图文 / 自定义图文 / 事件图文都落在 #view-social-editor
const viewSectionAliases = { "social-custom": "view-social-editor", "social-event": "view-social-editor" };

const styleVersion = "20261222-source-hierarchy-1";
const styleModules = {
  radar: "/assets/styles/radar.css",
  social: "/assets/styles/social.css",
  topics: "/assets/styles/topics.css",
  editor: "/assets/styles/editor.css",
  system: "/assets/styles/system.css",
  office: "/assets/styles/office.css",
};
const styleOrder = ["radar", "social", "topics", "editor", "system", "office"];
const viewStyles = {
  radar: ["radar"],
  overview: ["topics"],
  "social-editor": ["topics", "social", "editor", "system"],
  "social-custom": ["topics", "social", "editor", "system"],
  "social-event": ["topics", "social", "editor", "system"],
  editorial: ["topics", "editor", "system"],
  daily: ["social", "editor", "system"],
  tutorial: ["editor", "system"],
  editor: ["editor", "system"],
  preview: ["editor", "system"],
  cover: ["editor", "system"],
  calendar: ["topics", "editor"],
  "material-inbox": ["editor"],
  publication: ["editor"],
  "wechat-review-prep": ["editor"],
  "wechat-review": ["topics", "editor"],
  "content-feedback": ["editor"],
  account: ["system"],
  hotspots: ["topics"],
  logs: ["topics"],
  system: ["system", "topics"],
  skills: ["system", "topics"],
  sources: ["system"],
};
const loadedStyles = new Map();
let navigationSequence = 0;

function waitForBaseStyle() {
  const link = document.querySelector('link[data-base-style="common"]');
  if (!link || link.sheet) return Promise.resolve();
  return new Promise((resolve, reject) => {
    link.addEventListener("load", resolve, { once: true });
    link.addEventListener("error", () => reject(new Error("基础样式加载失败")), { once: true });
  });
}

function loadStyle(name) {
  if (loadedStyles.has(name)) return loadedStyles.get(name);
  const href = `${styleModules[name]}?v=${styleVersion}`;
  const promise = new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.routeStyle = name;
    link.addEventListener("load", resolve, { once: true });
    link.addEventListener("error", () => reject(new Error(`样式加载失败：${name}`)), { once: true });
    // Preserve the source bundle cascade when views are opened in any order.
    const currentOrder = styleOrder.indexOf(name);
    const next = [...document.querySelectorAll("link[data-route-style]")]
      .find((item) => styleOrder.indexOf(item.dataset.routeStyle) > currentOrder);
    if (next) document.head.insertBefore(link, next);
    else document.head.appendChild(link);
  });
  loadedStyles.set(name, promise);
  return promise;
}

async function loadViewStyles(view) {
  const names = [...new Set(viewStyles[view] || [])]
    .sort((a, b) => styleOrder.indexOf(a) - styleOrder.indexOf(b));
  for (const name of names) await loadStyle(name);
  // Keep the desktop workspace layer last so route-specific legacy styling
  // cannot reintroduce the editorial card treatment after navigation.
  await loadStyle("office");
}

const jobNoticeState = new Map();
let jobNoticeTimer = null;
// 浏览器前进/后退触发 go 时不重复压栈
let navigatingFromHistory = false;
const moduleVersion = "20261223-micro-editor-1";

const titles = {
  radar: "热点雷达", dashboard: "创作总览", batches: "创作管理", overview: "选题总览", "micro-editor": "贴文编辑",
  daily: "每日早报", tutorial: "自主写作", "social-editor": "工具图文", "social-custom": "自定义图文", "social-event": "事件图文", editorial: "热点文章创作", editor: "文章编辑器",
  preview: "公众号排版", cover: "文章封面图", publication: "发布中心", hotspots: "热点档案", artifacts: "产物中心",
  system: "运行与配置中心", account: "账号画像", skills: "技能与工具", sources: "采集源",
  logs: "任务日志", calendar: "内容日历", "material-inbox": "素材箱", "wechat-review-prep": "复盘数据台", "wechat-review": "公众号复盘", "content-feedback": "内容反哺",
};

// 已下线的独立选题池页面与创作记录事件页保留旧链接兜底：统一回到聚合后的选题总览。
const retiredViewRoutes = { topics: "overview", "social-topics": "overview/social", "overview/events": "overview" };
function normalizeRoute(route) {
  const value = String(route || "");
  return retiredViewRoutes[value] || value;
}

async function go(route) {
  // 切换视图时退出任何沉浸式对话，避免全屏层残留并清除 body.chat-immersive
  exitImmersiveChats();
  if (document.body.classList.contains("mobile-rail-open")) setMobileRailOpen(false, { restoreFocus: false });
  const rawRoute = normalizeRoute(route);
  const rawView = rawRoute.split("/")[0];
  const view = rawView === "models" ? "logs" : rawView;
  const normalizedRoute = rawView === "models" ? "logs" : rawRoute;
  if (!(view in titles)) return;
  const moduleKey = moduleFor(view, normalizedRoute);
  const previousView = window.__activeView;
  window.__activeView = view;
  const navigationId = ++navigationSequence;
  window.__navigationSequence = navigationId;
  window.desktopBridge?.trace?.({ stage: "route-start", id: navigationId, route: normalizedRoute, view });
  try {
    await loadViewStyles(view);
  } catch (error) {
    console.error(error);
    toast("部分视图样式加载失败，请刷新后重试", "error");
  }
  // A newer navigation may have started while this view's styles loaded.
  if (navigationId !== navigationSequence) return;
  if(view!=="editor")document.body.classList.remove("editor-focus");
  const isViewChange = previousView !== view;
  const bs = document.getElementById("batch-switcher");
  if (bs) bs.classList.remove("visible");
  $$(".module-nav-item").forEach((item) => {
    const active = item.dataset.moduleTarget === moduleKey;
    item.classList.toggle("active", active);
    if (active) {
      item.setAttribute("aria-current", "page");
    } else item.removeAttribute("aria-current");
  });
  const sectionId = viewSectionAliases[view] ? viewSectionAliases[view] : `view-${view}`;
  if (view !== "dashboard") {
    document.getElementById("record-detail")?.replaceChildren();
    const workspace = document.getElementById("record-workspace");
    if (workspace) workspace.hidden = true;
  }
  $$(".view").forEach((item) => item.classList.toggle("active", item.id === sectionId));
  document.getElementById("page-title").textContent = MODULES[moduleKey]?.label || titles[view];
  // 主视图共享同一个文档滚动容器。进入新视图时必须从页面顶部开始，
  // 但创作记录切换等“刷新当前视图”的操作仍保留用户正在查看的位置。
  if (isViewChange) {
    const scroller = document.scrollingElement || document.documentElement;
    scroller.scrollTop = 0;
    scroller.scrollLeft = 0;
  }
  // 保留浏览器前进/后退能力；hash 相同（如创作记录切换重载当前视图）不重复压栈
  const targetHash=`#${normalizedRoute}`;
  if (location.hash !== targetHash) {
    if (navigatingFromHistory) history.replaceState(null, "", targetHash);
    else history.pushState(null, "", targetHash);
  }

  // Record-output links carry the record id in the hash so refreshing keeps the
  // user inside the same record instead of falling back to an earlier one.
  const recordOutputMatch = normalizedRoute.match(/^artifacts\/record\/([^/]+)/);
  if (recordOutputMatch) {
    try { state.activeBatchId = decodeURIComponent(recordOutputMatch[1]); } catch { state.activeBatchId = recordOutputMatch[1]; }
  }
  renderModuleTabs(view, normalizedRoute);
  syncRecordShellForRoute(view, normalizedRoute);

  const modPath = viewModules[view];
  if (modPath) {
    try {
      const mod = await import(`${modPath}?v=${moduleVersion}`);
      if (navigationId !== navigationSequence) return;
      if (mod.default) await mod.default(view);
    } catch (err) {
      console.error(`ESM 视图 ${view} 加载失败:`, err);
      toast(`视图「${titles[view]}」加载失败，请刷新后重试`, "error");
    }
  }
  if (navigationId === navigationSequence) {
    try { await refreshRecordShell(view, normalizedRoute); } catch (error) { console.error("记录工作壳加载失败:", error); }
  }
  window.desktopBridge?.trace?.({ stage: "route-complete", id: navigationId, route: normalizedRoute, view });
}

async function init() {
  window.go = go;
  try {
    const res = await request("/api/models");
    window.__models = res;
    state.models = res;
  } catch {
    toast("模型列表加载失败，模型下拉可能不可用", "error");
  }
}

// 顶栏时钟（原 app-bind.js tick）
function tick() {
  const now = new Date();
  document.getElementById("clock").textContent = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "long", day: "numeric", weekday: "short",
    hour: "2-digit", minute: "2-digit",
  }).format(now);
}

// 对齐到下一分钟边界再刷新，避免固定间隔轮询让分钟显示滞后/漂移
function startClock() {
  tick();
  setTimeout(startClock, 60000 - (Date.now() % 60000) + 20);
}

// 沉浸式对话全局态：与 body.editor-focus 同一模式，由 body.chat-immersive 统一隐藏固定侧栏与顶栏，
// 避免 fixed 全屏层受祖先动画/层叠上下文影响时左侧侧边栏仍然可见。任何沉浸式状态变化后都要同步。
function syncImmersiveMode() {
  document.body.classList.toggle("chat-immersive", Boolean(document.querySelector(".editorial-chat.immersive")));
}
function exitImmersiveChats() {
  document.querySelectorAll(".editorial-chat.immersive").forEach((chat) => {
    chat.classList.remove("immersive");
    const btn = chat.querySelector("[data-immersive-chat]");
    if (btn) { btn.title = "沉浸式对话"; btn.setAttribute("aria-pressed", "false"); }
  });
  syncImmersiveMode();
}

function setRailCollapsed(collapsed) {
  document.body.classList.toggle("rail-collapsed", collapsed);
  const toggle = document.getElementById("rail-toggle");
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(collapsed));
    toggle.setAttribute("aria-label", collapsed ? "展开侧栏" : "收起侧栏");
    toggle.title = `${collapsed ? "展开" : "收起"}侧栏（Ctrl+B）`;
    const icon = toggle.querySelector(".rail-toggle-icon");
    if (icon) icon.textContent = collapsed ? ">" : "<";
  }
  try { localStorage.setItem("jianzhi.rail-collapsed", collapsed ? "1" : "0"); } catch { /* 隐私模式下不持久化布局偏好 */ }
}

let mobileRailReturnFocus = null;
function isMobileRailLayout() {
  return window.matchMedia("(max-width: 1024px)").matches;
}

function setMobileRailOpen(open, { restoreFocus = true } = {}) {
  const mobile = isMobileRailLayout();
  const next = Boolean(open) && mobile;
  const wasOpen = document.body.classList.contains("mobile-rail-open");
  document.body.classList.toggle("mobile-rail-open", next);
  const toggle = document.getElementById("mobile-rail-toggle");
  toggle?.setAttribute("aria-expanded", String(next));
  toggle?.setAttribute("aria-label", next ? "关闭导航菜单" : "打开导航菜单");
  const rail = document.querySelector(".rail");
  if (rail) rail.inert = mobile && !next;
  if (next && !wasOpen) {
    mobileRailReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : toggle;
    requestAnimationFrame(() => document.getElementById("mobile-rail-close")?.focus());
  }
  if (!next && wasOpen) {
    document.body.classList.remove("mobile-rail-open");
    if (restoreFocus) (mobileRailReturnFocus || toggle)?.focus?.();
    mobileRailReturnFocus = null;
  }
}

function toggleRail() {
  if (isMobileRailLayout()) {
    setMobileRailOpen(!document.body.classList.contains("mobile-rail-open"));
    return;
  }
  setRailCollapsed(!document.body.classList.contains("rail-collapsed"));
}

function showDesktopShortcuts() {
  const dialog = document.getElementById("desktop-shortcuts-dialog");
  if (dialog && !dialog.open) dialog.showModal();
}

const commandPaletteItems = [
  { id: "radar", label: "热点雷达", group: "工作区", shortcut: "Ctrl 1", keywords: "首页 发现台 新热点 资讯 选题篮" },
  { id: "dashboard", label: "创作总览", group: "工作区", keywords: "继续创作 当前创作记录 今日工作 总览" },
  { id: "batches", label: "创作管理", group: "工作区", shortcut: "Ctrl 2", keywords: "创作记录 任务" },
  { id: "material-inbox", label: "素材箱", group: "选题与素材", keywords: "素材入箱 记录 写作 图文" },
  { id: "overview", label: "选题总览", group: "工作区", keywords: "热点发现 热点全景 创作记录事件 文章选题池 图文选题池" },
  { id: "micro-editor", label: "贴文编辑", group: "贴文创作", keywords: "微头条 草稿 审稿" },
  { id: "sources", label: "采集源", group: "工作区", shortcut: "Ctrl 3", keywords: "采集 rsshub reddit github" },
  { id: "editor", label: "文章编辑器", group: "工作区", shortcut: "Ctrl 4", keywords: "写作 文章 编辑" },
  { id: "logs", label: "任务日志", group: "工作区", keywords: "运行 日志" },
  { id: "system", label: "运行与配置", group: "设置", keywords: "模型 配置 环境" },
  { id: "quick-material", label: "快速记素材", group: "操作", shortcut: "Ctrl ⇧ M", keywords: "素材 记录" },
  { id: "onboarding", label: "首次使用说明", group: "帮助", keywords: "向导 帮助 入门" },
  { id: "toggle-rail", label: "收起 / 展开侧栏", group: "视图", shortcut: "Ctrl B", keywords: "布局 sidebar" },
  { id: "shortcuts", label: "查看快捷键", group: "帮助", shortcut: "Ctrl /", keywords: "键盘" },
];
let commandPaletteRestoreFocus = null;
let commandPaletteItemsVisible = [];
let commandPaletteActiveIndex = 0;

function renderCommandPalette(query = "") {
  const list = document.getElementById("command-palette-list");
  if (!list) return;
  const normalized = query.trim().toLocaleLowerCase("zh-CN");
  commandPaletteItemsVisible = commandPaletteItems.filter((item) => !normalized || `${item.label} ${item.group} ${item.keywords}`.toLocaleLowerCase("zh-CN").includes(normalized));
  commandPaletteActiveIndex = Math.min(commandPaletteActiveIndex, Math.max(commandPaletteItemsVisible.length - 1, 0));
  list.innerHTML = commandPaletteItemsVisible.length
    ? commandPaletteItemsVisible.map((item, index) => `<button type="button" class="command-palette-item${index === commandPaletteActiveIndex ? " is-active" : ""}" data-command-palette-index="${index}" role="option" aria-selected="${index === commandPaletteActiveIndex}"><span><b>${item.label}</b><small>${item.group}</small></span>${item.shortcut ? `<kbd>${item.shortcut}</kbd>` : ""}</button>`).join("")
    : '<div class="command-palette-empty">没有匹配的操作</div>';
}

function closeCommandPalette() {
  const dialog = document.getElementById("command-palette-dialog");
  if (dialog?.open) dialog.close();
}

function showCommandPalette() {
  const dialog = document.getElementById("command-palette-dialog");
  const input = document.getElementById("command-palette-input");
  if (!dialog || !input) return;
  commandPaletteRestoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  commandPaletteActiveIndex = 0;
  input.value = "";
  renderCommandPalette();
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => { input.focus(); input.select(); });
}

function executeCommandPaletteItem(item) {
  closeCommandPalette();
  return runDesktopCommand(item.id);
}

function bindCommandPalette() {
  const dialog = document.getElementById("command-palette-dialog");
  const input = document.getElementById("command-palette-input");
  const list = document.getElementById("command-palette-list");
  if (!dialog || !input || !list || dialog.dataset.bound) return;
  dialog.dataset.bound = "true";
  input.addEventListener("input", () => { commandPaletteActiveIndex = 0; renderCommandPalette(input.value); });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      commandPaletteActiveIndex = commandPaletteItemsVisible.length ? (commandPaletteActiveIndex + delta + commandPaletteItemsVisible.length) % commandPaletteItemsVisible.length : 0;
      renderCommandPalette(input.value);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const item = commandPaletteItemsVisible[commandPaletteActiveIndex];
      if (item) executeCommandPaletteItem(item).catch((error) => toast(`操作失败：${error.message}`, "error"));
    }
  });
  list.addEventListener("click", (event) => {
    const item = event.target.closest("[data-command-palette-index]");
    if (!item) return;
    const command = commandPaletteItemsVisible[Number(item.dataset.commandPaletteIndex)];
    if (command) executeCommandPaletteItem(command).catch((error) => toast(`操作失败：${error.message}`, "error"));
  });
  dialog.addEventListener("click", (event) => { if (event.target === dialog) closeCommandPalette(); });
  dialog.addEventListener("close", () => {
    const target = commandPaletteRestoreFocus;
    commandPaletteRestoreFocus = null;
    if (target instanceof HTMLElement && document.contains(target)) target.focus();
  });
}

async function runDesktopCommand(command) {
  if (command === "material-inbox" || command === "overview") return go(command);
  const routes = { radar: "radar", dashboard: "dashboard", batches: "batches", sources: "sources", editor: "editor", logs: "logs", system: "system" };
  if (routes[command]) return go(routes[command]);
  if (command === "toggle-rail") return toggleRail();
  if (command === "shortcuts") return showDesktopShortcuts();
  if (command === "onboarding") return openFirstRunWizard({ force: true });
  if (command === "quick-material") return document.getElementById("quick-material-button")?.click();
}

function dispatchDesktopCommand(command) {
  const message = command && typeof command === "object" ? command : { command: String(command) };
  const name = message.command;
  window.desktopBridge?.trace?.({ stage: "renderer-dispatch", id: message.id, command: name });
  // 每次原生菜单命令都独立执行，不能等待上一次 go() 的网络请求。
  // 否则某个视图加载卡住时，后续所有菜单点击都会被队列永久堵住。
  void runDesktopCommand(name).then(() => {
    window.desktopBridge?.trace?.({ stage: "renderer-complete", id: message.id, command: name });
  }).catch((error) => {
    console.error("桌面菜单命令执行失败:", name, error);
    window.desktopBridge?.trace?.({ stage: "renderer-error", id: message.id, command: name, error: error?.message || "unknown" });
    toast(`菜单操作失败：${error?.message || "请重试"}`, "error");
  });
}

function syncDrawerScrollLock() {
  const drawerOpen = [...document.querySelectorAll("dialog.drawer")].some((dialog) => dialog.open);
  document.documentElement.classList.toggle("drawer-open", drawerOpen);
  document.body.classList.toggle("drawer-open", drawerOpen);
}

function bindDrawerScrollLock() {
  const observer = new MutationObserver(syncDrawerScrollLock);
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  syncDrawerScrollLock();
}

// 全局骨架绑定（原 app-bind.js 中与具体视图无关的部分）
function bindGlobal() {
  bindDrawerScrollLock();
  bindTablistKeyboardNavigation();
  bindDismissableDetails();
  // 收起侧栏时分组只承担“打开子菜单”的作用；保持一次只展开一个分组，
  // 避免多个子菜单同时堆叠在窄栏中。展开后的状态仍由原生 details 管理。
  document.querySelectorAll(".nav-group").forEach((group) => {
    group.addEventListener("toggle", () => {
      if (!group.open) return;
      document.querySelectorAll(".nav-group[open]").forEach((other) => {
        if (other !== group) other.open = false;
      });
    });
  });
  document.addEventListener("click", (event) => {
    const moduleButton = event.target.closest(".module-nav-item[data-route]");
    if (moduleButton) {
      if (document.body.classList.contains("mobile-rail-open")) setMobileRailOpen(false);
      go(moduleButton.dataset.route);
      return;
    }
    const utilityView = event.target.closest(".nav-utility[data-view]");
    if (utilityView) {
      if (document.body.classList.contains("mobile-rail-open")) setMobileRailOpen(false);
      go(utilityView.dataset.view);
    }
    const goButton = event.target.closest("[data-go]"); if (goButton) go(goButton.dataset.go);
    const immersiveButton = event.target.closest("[data-immersive-chat]");
    if (immersiveButton) {
      const chat = immersiveButton.closest(".editorial-chat");
      if (chat) {
        const active = chat.classList.toggle("immersive");
        immersiveButton.title = active ? "退出沉浸式" : "沉浸式对话";
        immersiveButton.setAttribute("aria-pressed", String(active));
        syncImmersiveMode();
      }
    }
    if (event.target.closest("[data-close-drawer]")) document.getElementById("batch-drawer").close();
    if (event.target.closest("[data-close-breaking-dialog]")) document.getElementById("breaking-batch-dialog").close();
    if (event.target.closest("#close-production-job")) document.getElementById("production-job-dialog").close();
    if (event.target.closest(".preview-close")) document.getElementById("artifact-dialog").close();
    const copy = event.target.closest("[data-copy]"); if (copy) navigator.clipboard.writeText(copy.dataset.copy).then(() => toast(copy.dataset.copyLabel || "已复制")).catch(() => toast("复制失败，请手动复制", "error"));
    // 选题池卡片"进入文章编辑室"（模块在 go 过程中完成加载并注册 window.loadEditorialRoom）
    const editorialButton = event.target.closest("[data-editorial-id]");
    if (editorialButton) {
      const id = Number(editorialButton.dataset.editorialId);
      go("editorial").then(() => window.loadEditorialRoom?.(id));
    }
  });
  document.getElementById("batch-switcher").addEventListener("change", async (event) => {
    const value = event.target.value;
    const selected = state.batches.find((batch) => batch.id === value);
    const current = window.__activeView || "radar";
    if (selected?.batch_type === "daily" && ["dashboard", "overview"].includes(current)) {
      // 从创作总览 / 选题总览切到新版早报创作记录时进入每日早报，查看该期文章与图文交付。
      state.pendingDailyBatchId = value;
      await go("daily");
      return;
    }
    state.activeBatchId = value;
    await go(current === "dashboard" && value ? `dashboard/record/${encodeURIComponent(value)}`
      : current==="overview" && location.hash.startsWith("#overview/") ? location.hash.slice(1) : current);
  });
  document.getElementById("rail-toggle")?.addEventListener("click", toggleRail);
  document.getElementById("mobile-rail-toggle")?.addEventListener("click", () => {
    setMobileRailOpen(!document.body.classList.contains("mobile-rail-open"));
  });
  document.getElementById("mobile-rail-close")?.addEventListener("click", () => setMobileRailOpen(false));
  document.getElementById("rail-backdrop")?.addEventListener("click", () => setMobileRailOpen(false));
  window.matchMedia("(max-width: 1024px)").addEventListener("change", (event) => {
    setMobileRailOpen(false, { restoreFocus: false });
    if (event.matches) document.body.classList.remove("rail-collapsed");
    else {
      let savedCollapsed = false;
      try { savedCollapsed = localStorage.getItem("jianzhi.rail-collapsed") === "1"; } catch { /* 隐私模式下不持久化布局偏好 */ }
      setRailCollapsed(savedCollapsed);
    }
  });
  setMobileRailOpen(false, { restoreFocus: false });
  document.getElementById("desktop-shortcuts-button")?.addEventListener("click", showDesktopShortcuts);
  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-shortcuts]")) document.getElementById("desktop-shortcuts-dialog")?.close();
  });
  let savedRailCollapsed = false;
  try { savedRailCollapsed = localStorage.getItem("jianzhi.rail-collapsed") === "1"; } catch { /* 隐私模式下不持久化布局偏好 */ }
  if (isMobileRailLayout()) document.body.classList.remove("rail-collapsed");
  else setRailCollapsed(savedRailCollapsed);
  window.desktopBridge?.onCommand(dispatchDesktopCommand);
  window.addEventListener("hashchange", () => {
    const route = normalizeRoute(location.hash.slice(1));
    const view = route.split("/")[0];
    if (view === "models" || view in titles) {
      navigatingFromHistory = true;
      go(route).finally(() => { navigatingFromHistory = false; });
    }
  });
  window.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      showCommandPalette();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
      event.preventDefault();
      toggleRail();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "/") {
      event.preventDefault();
      showDesktopShortcuts();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && /^[1-4]$/.test(event.key)) {
      event.preventDefault();
      const routes = { "1": "radar", "2": "batches", "3": "sources", "4": "editor" };
      void go(routes[event.key]);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "n") {
      event.preventDefault();
      // 创作记录统一从热点雷达创建：Ctrl+N 不再新建创作记录，只阻止浏览器/桌面默认新窗口。
      return;
    }
    if (event.key !== "Escape") return;
    if (document.body.classList.contains("mobile-rail-open")) {
      setMobileRailOpen(false);
      return;
    }
    exitImmersiveChats();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    clearTimeout(jobNoticeTimer);
    jobNoticeDelay = JOB_NOTICE_INTERVAL;
    pollJobNotifications();
  });
}

const JOB_NOTICE_INTERVAL = 4000;
let jobNoticeDelay = JOB_NOTICE_INTERVAL;
async function pollJobNotifications() {
  // 页面隐藏时暂停轮询，恢复可见时立即补一轮
  if (document.visibilityState === "hidden") {
    jobNoticeTimer = setTimeout(pollJobNotifications, jobNoticeDelay);
    return;
  }
  try {
    const jobs = await request("/api/jobs?limit=40");
    jobNoticeDelay = JOB_NOTICE_INTERVAL;
    for (const job of jobs) {
      const previous = jobNoticeState.get(job.id);
      jobNoticeState.set(job.id, job.status);
      if (!previous || previous === job.status || !["completed", "failed", "interrupted", "cancelled"].includes(job.status)) continue;
      const labels = { tag: "打标", retag: "重新打标", research: "事件研判", article: "成稿", daily: "每日早报", tutorial: "教程成稿", typeset: "排版", "social-card": "图文生成", "cover-image": "封面图生成" };
      const label = job.run_kind === "source" ? `来源采集 · ${job.type || "source"}` : (labels[job.type] || job.type || "后台任务");
      const statusText = job.status === "completed" ? "已完成" : job.status === "interrupted" ? "已中断" : job.status === "cancelled" ? "已取消" : "失败";
      toast(`${label}任务${statusText}${job.error && job.status !== "cancelled" ? `：${job.error}` : ""}`, job.status === "completed" ? "success" : job.status === "cancelled" ? "" : "error");
    }
    // 定期清理：只保留最近一轮仍返回的任务，避免 Map 无限增长
    const activeIds = new Set(jobs.map((job) => job.id));
    for (const id of jobNoticeState.keys()) if (!activeIds.has(id)) jobNoticeState.delete(id);
  } catch { jobNoticeDelay = Math.min(jobNoticeDelay * 2, 60000); }
  jobNoticeTimer = setTimeout(pollJobNotifications, jobNoticeDelay);
}

async function onReady() {
  const appearanceTheme = document.getElementById("appearance-theme");
  const themeQuickPicker = document.getElementById("theme-quick-picker");
  const themeQuickPickerTrigger = document.getElementById("theme-quick-picker-trigger");
  const appearanceThemes = ["office", "harbor", "dark"];
  let savedAppearanceTheme = appearanceThemes.includes(document.documentElement.dataset.uiTheme) ? document.documentElement.dataset.uiTheme : "office";
  if (document.documentElement.dataset.uiThemePersisted !== "true") {
    try {
      const legacyTheme = localStorage.getItem("write-assistant.ui-theme");
      if (appearanceThemes.includes(legacyTheme)) savedAppearanceTheme = legacyTheme;
    } catch { /* 浏览器隐私设置可能禁用 localStorage */ }
  }
  const setAppearanceTheme = (theme, { persist = true } = {}) => {
    const nextTheme = appearanceThemes.includes(theme) ? theme : "office";
    document.documentElement.dataset.uiTheme = nextTheme;
    if (appearanceTheme) appearanceTheme.value = nextTheme;
    themeQuickPicker?.querySelectorAll("[data-theme-choice]").forEach((option) => {
      option.setAttribute("aria-pressed", String(option.dataset.themeChoice === nextTheme));
    });
    if (persist) {
      void request("/api/appearance-theme", { method: "PUT", body: JSON.stringify({ theme: nextTheme }) }).catch((error) => {
        toast(`主题已切换，但保存失败：${error.message}`, "error");
      });
    }
  };
  // 兼容旧版浏览器 localStorage：仅在服务端主题文件尚不存在时迁移一次。
  const migrateLegacyTheme = document.documentElement.dataset.uiThemePersisted !== "true";
  setAppearanceTheme(savedAppearanceTheme, { persist: migrateLegacyTheme });
  appearanceTheme?.addEventListener("change", () => setAppearanceTheme(appearanceTheme.value));
  themeQuickPicker?.querySelectorAll("[data-theme-choice]").forEach((option) => {
    option.addEventListener("click", () => {
      setAppearanceTheme(option.dataset.themeChoice);
      themeQuickPicker.open = false;
      themeQuickPickerTrigger?.focus();
    });
  });
  document.addEventListener("click", (event) => {
    if (themeQuickPicker?.open && !themeQuickPicker.contains(event.target)) themeQuickPicker.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && themeQuickPicker?.open) {
      themeQuickPicker.open = false;
      themeQuickPickerTrigger?.focus();
    }
  });
  // 原生菜单和全局按钮必须先于任何网络/模型初始化完成绑定。
  // 否则初始化接口较慢或失败时，菜单点击会在渲染器尚未注册监听器的
  // 窗口期丢失，表现为 Electron 原生菜单完全没有反应。
  window.go = go;
  bindGlobal();
  bindQuickMaterialCapture();
  bindFirstRunWizard();
  bindBatchDrawer();
  bindCommandPalette();
  // preload 已经建立 IPC 监听、全局 DOM 事件也已绑定，此时即可接收原生菜单命令。
  // 不等待模型、创作记录和首屏视图接口，避免菜单命令被暂存到下一次页面重载。
  window.desktopBridge?.ready?.();
  try {
    await waitForBaseStyle();
  } catch (error) {
    console.error(error);
    toast("基础样式加载失败，请刷新后重试", "error");
  }
  await init();
  startClock();
  pollJobNotifications();
  // 首屏视图激活：切导航/视图样式、设置标题、加载 ESM 视图（go 内部已处理 batch-switcher 显隐）
  const route = normalizeRoute(location.hash.slice(1));
  const view = route.split("/")[0];
  const current = view === "models" ? "logs" : (view in titles ? route : "radar");
  const initialNavigation = navigationSequence;
  const initialHash = location.hash;
  // 创作记录切换器与各视图共用 state.batches/overview；dashboard 视图会由 go 自行加载，避免重复请求
  if (current !== "dashboard") {
    try { await loadOverview(); } catch (error) { toast("工作台加载失败：" + error.message, "error"); }
  }
  if (initialNavigation === 0 && navigationSequence === initialNavigation && location.hash === initialHash) await go(current);
  if (shouldOpenFirstRunWizard()) setTimeout(() => openFirstRunWizard(), 260);
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", onReady);
} else {
  onReady();
}
