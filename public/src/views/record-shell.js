import { state } from "../core/state.js";
import { request } from "../core/http.js";
import { escapeHtml, toast } from "../core/ui.js";
import { candidateMode } from "./social-editor-model.js";
import {
  ARTICLE_STAGES, articleStageState, articleTopicStatusLabel, articleTopicTitle,
  confirmArticleTopicChange, getArticleTopicId, setArticleTopicId,
} from "../core/article-topic.js";

/* Three stable top-level modules. All former sidebar pages remain reachable
   inside the module they belong to; record-specific work stays under a record. */
export const MODULES = {
  radar: {
    label: "素材中心",
    pages: [
      ["radar", "热点雷达"],
      ["daily", "每日早报"],
      ["material-inbox", "素材箱"],
      ["hotspots", "热点档案"],
    ],
  },
  records: { label: "创作中心", pages: null },
  artifacts: {
    label: "发布中心",
    pages: [
      ["calendar", "内容日历"],
      ["artifacts", "全部交付物"],
      ["publication", "发布管理"],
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
let recordCatalogPromise = null;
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

// 记录选择器按时间统一列出创作记录与每日早报期次；早报的往期归档不再单独占一个下拉。
function selectableBatches() {
  return [...state.batches]
    .sort((a, b) => String(b.batch_date || "").localeCompare(String(a.batch_date || "")) || (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || String(b.id).localeCompare(String(a.id)));
}

// 从每日早报跳到编辑器 / 产物时，state.batches 可能只带当前期次；补全记录目录供选择器按时间切换往期。
async function ensureRecordCatalog() {
  if (!recordCatalogPromise) {
    recordCatalogPromise = request("/api/batches?limit=500&includeDaily=1")
      .then((list) => {
        if (!Array.isArray(list)) return;
        const known = new Map(state.batches.map((batch) => [batch.id, batch]));
        for (const batch of list) known.set(batch.id, batch);
        state.batches = [...known.values()];
      })
      .catch(() => {});
  }
  return recordCatalogPromise;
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
  const recordBatch = state.batches.find((batch) => batch.id === batchId) || null;
  const dailyRecord = recordBatch?.batch_type === "daily";
  const results = await Promise.allSettled([
    request(`${base}/candidates?kind=hotspot`),
    request(`${base}/candidates?track=social_cards`),
    request(`${base}/candidates?track=micro_post`),
    request(`${base}/custom-articles`),
    request(`${base}/documents`),
    dailyRecord ? request(`/api/daily?batchId=${encodeURIComponent(batchId)}`) : Promise.resolve(null),
  ]);
  const value = (index) => results[index].status === "fulfilled" ? asList(results[index].value) : [];
  const hotspot = value(0);
  const social = value(1);
  const micro = value(2);
  const custom = value(3);
  const documents = value(4);
  const dailyData = dailyRecord && results[5]?.status === "fulfilled" ? results[5].value : null;
  const socialModes = { tool: 0, event: 0, self: 0 };
  for (const item of social) {
    const mode = candidateMode(item.output_mode);
    const key = mode === "custom" ? "self" : mode === "event" ? "event" : "tool";
    socialModes[key] += 1;
  }
  const documentsFor = (id) => documents.filter((doc) => Number(doc.candidate_row_id) === Number(id));
  // 文章选题优先导航：所有热点文章候选 + 已存在的自主写作项目。
  const articleTopics = hotspot.map((item) => {
    const topicDocs = documentsFor(item.id);
    const hasDraft = topicDocs.some((doc) => doc.kind === "draft");
    const hasFinal = topicDocs.some((doc) => doc.kind === "final");
    return {
      id: item.id,
      candidate_id: item.candidate_id,
      title: articleTopicTitle(item),
      kind: "hotspot",
      brief_status: item.brief_status || item.status || "DISCUSS",
      status: item.status || item.track_status || "",
      locked: item.status === "locked" || item.brief_status === "LOCKED" || topicDocs.length > 0 || hasFinal,
      hasDraft,
      hasFinal,
    };
  });
  const articleCustom = custom.map((item) => {
    const projectDocs = documentsFor(item.id);
    const hasDraft = projectDocs.some((doc) => doc.kind === "draft") || item.document_kind === "draft";
    const hasFinal = projectDocs.some((doc) => doc.kind === "final") || Boolean(item.document_id) || item.document_kind === "final";
    return {
      id: item.id,
      candidate_id: item.candidate_id,
      // 选题名沿用自主写作项目 / 候选标题；编辑器里的文稿标题仍由文档本身决定。
      title: item.title || item.document_title || item.candidate_id,
      kind: "custom",
      output_mode: item.output_mode || "",
      brief_status: hasFinal ? "LOCKED" : hasDraft ? "WRITING" : "DRAFT",
      locked: item.status === "locked" || item.track_status === "locked" || item.project_status === "draft_ready" || hasDraft || hasFinal,
      hasDraft,
      hasFinal,
    };
  });
  // 每日早报是“期次记录”：文章来自记录级 daily-final，图文来自当期早报 API 的 social 候选；
  // 这些是产物，不进普通文章 / 图文选题池。页签据此只展示有意义的产物入口。
  const dailyFinal = documents.find((doc) => doc.kind === "daily-final");
  const lockedSocial = social.filter((item) => item.status === "locked" || item.track_status === "locked");
  const dailySocialCandidateId = Number(dailyData?.social?.candidateId || 0) || Number(lockedSocial[lockedSocial.length - 1]?.id || 0);
  const daily = dailyRecord ? {
    hasArticle: Boolean(dailyFinal),
    hasSocial: Boolean(dailySocialCandidateId),
    socialCandidateId: dailySocialCandidateId,
    articleTitle: dailyFinal?.title || "",
    socialTitle: dailyData?.social?.title || dailyData?.social?.publishTitle || "",
  } : null;
  return {
    modes: {
      article: { hotspot: hotspot.length > 0, self: custom.length > 0, delivery: documents.length > 0 },
      social: { tool: socialModes.tool > 0, event: socialModes.event > 0, self: socialModes.self > 0 },
      micro: micro.length > 0,
    },
    counts: { hotspot: hotspot.length, custom: custom.length, documents: documents.length, social: social.length, micro: micro.length },
    articleTopics,
    articleCustom,
    daily,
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

export function availableTabs(summary, context, record = null) {
  if (record?.batch_type === "daily") {
    // 早报期次没有选题池 / 贴文池；只给早报总览与真实存在的产物入口。
    const tabs = ["overview"];
    const hasArticle = summary?.daily?.hasArticle ?? Boolean(summary?.modes?.article?.delivery);
    const hasSocial = summary?.daily?.hasSocial ?? Boolean(summary?.modes?.social?.self || summary?.modes?.social?.tool || summary?.modes?.social?.event);
    if (context?.tab === "article" || hasArticle) tabs.push("article");
    if (context?.tab === "social" || hasSocial) tabs.push("social");
    tabs.push("outputs");
    return tabs;
  }
  const tabs = ["overview", "topics"];
  if (context.tab === "article" || summary?.modes?.article?.hotspot || summary?.modes?.article?.self || summary?.modes?.article?.delivery) tabs.push("article");
  if (context.tab === "social" || summary?.modes?.social?.tool || summary?.modes?.social?.event || summary?.modes?.social?.self) tabs.push("social");
  if (context.tab === "micro" || summary?.modes?.micro) tabs.push("micro");
  tabs.push("outputs");
  return tabs;
}

export function preferredMode(tab, summary, recordId) {
  const modes = modesFor(tab, summary);
  if (tab === "article") {
    // 进入文章页签默认停在该选题的第一站：热点选题先到文章编辑室；
    // 不再沿用旧模式记忆里的 delivery，否则上次在编辑器 / 排版 / 封面会总落回编辑器。
    if (Array.isArray(summary?.articleTopics) && summary.articleTopics.length) return "hotspot";
    return modes.includes("delivery") ? "delivery" : modes.includes("hotspot") ? "hotspot" : modes[0] || "";
  }
  const saved = lastModes.get(recordId)?.[tab];
  if (saved && modes.includes(saved)) return saved;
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

// 自主写作工作区只负责创建流程；从那里点顶部的「文章」页签时回到当前选题的工作区，
// 而不是再次停在带 form 的教程页。
function articleWorkspaceRoute(recordId, summary) {
  const stored = getArticleTopicId(recordId);
  if ((summary?.articleCustom || []).some((item) => Number(item.id) === Number(stored))) return "editor";
  if (summary?.articleTopics?.length) return "editorial";
  if (summary?.articleCustom?.length) return "editor";
  return routeForTab("article", summary, { tab: "overview" }, recordId);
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

const ARTICLE_STAGE_VIEWS = new Set(ARTICLE_STAGES.map((stage) => stage.view));

function articleNavigationModel(summary, view) {
  const topics = Array.isArray(summary?.articleTopics) ? summary.articleTopics.map((topic) => ({ ...topic, kind: topic.kind || "hotspot" })) : [];
  const custom = Array.isArray(summary?.articleCustom) ? summary.articleCustom.map((item) => ({ ...item, kind: "custom" })) : [];
  const combined = [...topics, ...custom];
  if (!combined.length) return { active: false, topics, custom };
  const stored = getArticleTopicId(state.activeBatchId);
  const storedTopic = combined.find((topic) => Number(topic.id) === Number(stored));
  // 编辑室只属于热点选题；自主写作文章从编辑室切换过来时直接进入它的编辑器。
  if (view === "editorial") {
    if (!topics.length) return { active: false, topics, custom };
    const selected = storedTopic?.kind === "hotspot" ? storedTopic : topics[0];
    if (selected && Number(stored) !== Number(selected.id)) setArticleTopicId(state.activeBatchId, selected.id, { silent: true });
    return { active: true, topics, custom, selected };
  }
  // 编辑器 / 排版 / 封面：热点选题与自主写作文章共用一个当前选题。
  const selected = storedTopic || topics[0] || custom[0];
  if (selected && Number(stored) !== Number(selected.id)) setArticleTopicId(state.activeBatchId, selected.id, { silent: true });
  return { active: true, topics, custom, selected };
}

function articleTopicNavMarkup(articleNav, view) {
  const selected = articleNav.selected || articleNav.topics[0] || {};
  const selectedKind = selected.kind || "hotspot";
  const option = (topic) => `<option value="${topic.id}" data-article-kind="${topic.kind || "hotspot"}" ${Number(topic.id) === Number(selected.id) ? "selected" : ""}>${topic.kind === "custom"
    ? `${escapeHtml(topic.candidate_id)} · ${escapeHtml(topic.title)}`
    : `${escapeHtml(topic.candidate_id)} · ${escapeHtml(articleTopicStatusLabel(topic.brief_status))} · ${escapeHtml(topic.title)}`}</option>`;
  const optionGroups = [
    articleNav.topics.length ? `<optgroup label="热点选题">${articleNav.topics.map(option).join("")}</optgroup>` : "",
    articleNav.custom.length ? `<optgroup label="自主写作">${articleNav.custom.map(option).join("")}</optgroup>` : "",
  ].join("");
  const total = articleNav.topics.length + articleNav.custom.length;
  const countTitle = [`热点 ${articleNav.topics.length}`, `自主写作 ${articleNav.custom.length}`].join(" · ");
  const stages = ARTICLE_STAGES.filter(({ view: stage }) => selectedKind !== "custom" || stage !== "editorial").map(({ view: stage, label }) => {
    const stateText = articleStageState(stage, selected);
    return `<button type="button" class="rs-article-stage" role="tab" data-rs-article-stage="${stage}" aria-selected="${view === stage}" title="${escapeHtml(`${label}：${stateText}`)}"><span>${label}</span><small class="rs-stage-state">${escapeHtml(stateText)}</small></button>`;
  }).join("");
  return `<div class="rs-article-nav">
      <div class="rs-topicbar">
        <label class="workspace-picker rs-topic-picker"><span>当前选题</span><select class="workspace-select" id="rs-article-topic-select" aria-label="切换文章选题">${optionGroups}</select></label>
        <span class="candidate-picker-count" title="${escapeHtml(countTitle)}">共 ${total} 个选题</span>
      </div>
      <div class="rs-article-stages workspace-tablist" role="tablist" aria-label="当前选题的文章阶段">${stages}</div>
    </div>`;
}

function newControlMarkup() {
  return `<div class="rs-new-wrap"><button type="button" class="rs-new-toggle" data-rs-new-toggle aria-haspopup="true" aria-expanded="false" aria-controls="rs-new-menu">＋ 新建 <span aria-hidden="true">▾</span></button><div class="rs-new-menu" id="rs-new-menu" hidden><button type="button" data-rs-new="writing"><b>自主写作</b><small>不依赖候选：心得经验 / 使用教程</small></button><button type="button" data-rs-new="social"><b>自主图文</b><small>不依赖候选：自定义主题、素材和故事板</small></button><button type="button" data-rs-new="repository"><b>仓库图文</b><small>粘贴 GitHub 仓库地址，核验后生成图文</small></button></div></div>`;
}

function shellMarkup({ record, context, summary, loading, view }) {
  const dailyRecord = record?.batch_type === "daily";
  const tabs = availableTabs(summary, context, record);
  const tabLabel = (tab) => dailyRecord && tab === "overview" ? "早报总览" : (TAB_LABEL[tab] || tab);
  const currentTab = context.tab;
  const status = record ? statusOf(record) : { label: "正在加载", done: false };
  const statusClass = status.done ? " is-done" : "";
  const modeList = currentTab === "article" ? contextTabModes("article", summary, context) : currentTab === "social" ? contextTabModes("social", summary, context) : [];
  const showModes = (currentTab === "article" || currentTab === "social") && modeList.length > 0;
  const activeMode = context.mode || "";
  const showModeTabs = modeList.length > 1;
  const showDeliverySteps = currentTab === "article" && activeMode === "delivery";
  // 自主写作工作区只保留创建流程，不再显示旧的「热点文章 / 自主写作 / 成稿交付」模式栏。
  const showModebar = view !== "tutorial" && showModes && (showModeTabs || showDeliverySteps);
  const articleNav = currentTab === "article" && ARTICLE_STAGE_VIEWS.has(view) ? articleNavigationModel(summary, view) : { active: false };
  const modeDefs = currentTab === "article" ? ARTICLE_MODES : SOCIAL_MODES;
  const options = selectableBatches();
  if (record && !options.some((batch) => batch.id === record.id)) options.unshift(record);
  const recordOptionLabel = (batch) => batch.batch_type === "daily" ? "每日早报" : batchTitle(batch);
  const selector = options.length
    ? `<select class="rs-select" id="record-shell-select" aria-label="切换当前创作记录" title="${escapeHtml(record ? recordOptionLabel(record) : "")}">${options.map((batch) => `<option value="${escapeHtml(batch.id)}" ${batch.id === state.activeBatchId ? "selected" : ""}>${escapeHtml(batch.batch_date || "")} · ${escapeHtml(recordOptionLabel(batch))}</option>`).join("")}</select>`
    : `<span class="rs-loading">暂无可切换的创作记录</span>`;
  return `<div class="rs-toolbar"><label class="rs-picker"><span>当前记录</span>${selector}</label>${record ? `<span class="rs-meta"><span class="rs-status${statusClass}">${escapeHtml(status.label)}</span></span>` : ""}<button type="button" class="rs-archive-link" data-rs-archive>全部记录 · 创作管理 →</button></div>
    <div class="rs-tabbar"><div class="rs-tabs workspace-tablist" role="tablist" aria-label="当前创作记录工作区">${tabs.map((tab) => `<button type="button" class="rs-tab" role="tab" data-rs-tab="${tab}" aria-selected="${tab === currentTab}">${escapeHtml(tabLabel(tab))}</button>`).join("")}</div>${dailyRecord ? "" : newControlMarkup()}</div>
    ${articleNav.active ? articleTopicNavMarkup(articleNav, view) : showModebar ? `<div class="rs-modebar">${showModeTabs ? `<div class="rs-mode-tabs workspace-tablist" role="tablist" aria-label="${currentTab === "article" ? "文章工作模式" : "图文工作模式"}">${modeDefs.filter(([id]) => modeList.includes(id)).map(([id, label]) => `<button type="button" class="rs-mode-tab" role="tab" data-rs-mode="${id}" aria-selected="${id === activeMode}">${label}</button>`).join("")}</div>` : ""}${showModeTabs && showDeliverySteps ? `<span class="rs-mode-divider" aria-hidden="true"></span>` : ""}${showDeliverySteps ? `<div class="rs-delivery-steps workspace-tablist" role="tablist" aria-label="成稿交付步骤">${[["editor", "文章编辑器"], ["preview", "公众号排版"], ["cover", "文章封面"]].map(([id, label]) => `<button type="button" class="rs-delivery-step" role="tab" data-rs-delivery-step="${id}" aria-selected="${view === id}">${label}</button>`).join("")}</div>` : ""}</div>` : ""}
    ${currentFlash ? `<div class="rs-flash" role="status"><span>${escapeHtml(currentFlash)}</span><button type="button" data-rs-dismiss-flash>知道了</button></div>` : ""}
    ${loading ? `<div class="rs-loading" role="status">正在更新本记录的工作区…</div>` : ""}`;
}

function renderRecordShell(view, route, summary, options = {}) {
  const shell = document.getElementById("record-shell");
  if (!shell) return;
  const context = recordContextFor(view, route);
  if (!context) return;
  if (context.archive) {
    document.body.classList.remove("article-topic-mode");
    shell.innerHTML = archiveMarkup();
    return;
  }
  const record = activeBatch();
  const articleNav = context.tab === "article" && ARTICLE_STAGE_VIEWS.has(view) ? articleNavigationModel(summary, view) : { active: false };
  document.body.classList.toggle("article-topic-mode", Boolean(articleNav.active));
  shell.innerHTML = shellMarkup({ record, context, summary, loading: options.loading, view });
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
    document.body.classList.remove("article-topic-mode");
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
  await ensureRecordCatalog();
  if (token !== renderToken) return;
  const cached = summaryCache.get(state.activeBatchId);
  shell.innerHTML = shellMarkup({ record: activeBatch(), context, summary: cached, loading: true, view });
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

async function changeArticleTopic(select) {
  const nextId = Number(select.value);
  const batchId = state.activeBatchId;
  const previousId = getArticleTopicId(batchId);
  const kind = select.options[select.selectedIndex]?.dataset.articleKind || "hotspot";
  if (!nextId || nextId === previousId) return;
  if (!await confirmArticleTopicChange()) {
    select.value = previousId ? String(previousId) : "";
    return;
  }
  setArticleTopicId(batchId, nextId);
  const view = window.__activeView || "editorial";
  // 阶段内切换选题保留当前阶段；若新选题没有这个阶段（自主写作没有热点编辑室），进入它的第一站。
  if (view === "editorial" && kind === "custom") await window.go("editor");
  else if (ARTICLE_STAGE_VIEWS.has(view)) await window.go(view);
}

async function switchRecord(nextId) {
  if (!nextId || nextId === state.activeBatchId) return;
  const activeView = window.__activeView || "dashboard";
  const route = location.hash.slice(1);
  const context = recordContextFor(activeView, route);
  if (!context || context.archive) return;
  const nextRecord = recordFor(nextId);
  if (nextRecord?.batch_type === "daily") {
    // 往期早报与当前记录一样按时间在记录选择器里切换，统一打开该期的早报总览。
    state.activeBatchId = nextId;
    try {
      await window.go(`dashboard/record/${encodeURIComponent(nextId)}`);
    } catch (error) {
      toast("切换记录失败：" + (error?.message || "请重试"), "error");
      rerenderSelectValue();
    }
    return;
  }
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
    if (event.target.id === "rs-article-topic-select") changeArticleTopic(event.target).catch((error) => toast(error?.message || "切换选题失败", "error"));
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
      if (tab === currentContext.tab && currentView === "tutorial" && tab === "article" && state.activeBatchId) {
        closeNewMenu();
        window.go(articleWorkspaceRoute(state.activeBatchId, summaryCache.get(state.activeBatchId)));
        return;
      }
      if (tab === currentContext.tab) return;
      const recordId = state.activeBatchId;
      if (!recordId) return;
      const summary = summaryCache.get(recordId);
      const record = recordFor(recordId);
      if (record?.batch_type === "daily") {
        closeNewMenu();
        if (tab === "overview") {
          // 每日早报总览在创作中心内展示：文章、图文与历史生成记录；不再跳回素材中心的生成页。
          window.go(`dashboard/record/${encodeURIComponent(recordId)}`);
        } else if (tab === "article") {
          window.go("editor");
        } else if (tab === "social") {
          const socialCandidateId = Number(summary?.daily?.socialCandidateId || 0);
          window.go("social-custom")
            .then(async () => { if (socialCandidateId) await window.openSocialEditor?.(socialCandidateId); })
            .catch((error) => toast(error?.message || "打开早报图文失败", "error"));
        } else if (tab === "outputs") {
          window.go(`artifacts/record/${encodeURIComponent(recordId)}`);
        }
        return;
      }
      const target = tab === "article"
        ? articleWorkspaceRoute(recordId, summary)
        : routeForTab(tab, summary, currentContext, recordId);
      closeNewMenu();
      window.go(target);
      return;
    }
    const stageButton = event.target.closest("[data-rs-article-stage]");
    if (stageButton) {
      const stage = stageButton.dataset.rsArticleStage;
      if (stage === currentView || !ARTICLE_STAGE_VIEWS.has(stage)) return;
      closeNewMenu();
      confirmArticleTopicChange().then((canLeave) => { if (canLeave) window.go(stage); }).catch(() => {});
      return;
    }
    const modeButton = event.target.closest("[data-rs-mode]");
    if (modeButton) {
      const mode = modeButton.dataset.rsMode;
      if (mode === currentContext.mode) return;
      const tab = activeViewFamily();
      if (!tab) return;
      closeNewMenu();
      confirmArticleTopicChange().then((canLeave) => { if (canLeave) window.go(routeForMode(tab, mode)); }).catch(() => {});
      return;
    }
    const deliveryStep = event.target.closest("[data-rs-delivery-step]");
    if (deliveryStep) {
      const step = deliveryStep.dataset.rsDeliveryStep;
      if (step === currentView) return;
      closeNewMenu();
      confirmArticleTopicChange().then((canLeave) => { if (canLeave) window.go(step); }).catch(() => {});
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
      const kind = newButton.dataset.rsNew;
      closeNewMenu();
      if (kind === "writing") {
        state.pendingSocialCreate = "";
        window.go("tutorial");
      } else {
        state.pendingSocialCreate = kind === "repository" ? "repository" : "custom";
        window.go(kind === "repository" ? "social-editor" : "social-custom");
      }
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
