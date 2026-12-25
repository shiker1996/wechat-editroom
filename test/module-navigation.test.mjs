import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  MODULES, MODULE_OF_VIEW, moduleFor, recordContextFor,
  availableTabs, modesFor, contextTabModes, preferredMode, routeForMode, routeForTab,
} from "../public/src/views/record-shell.js";
import { buildDeliverables } from "../public/src/views/artifacts.js";

test("三主模块的页签清单与路由归属固定", () => {
  assert.equal(MODULES.radar.label, "素材中心");
  assert.equal(MODULES.records.label, "创作中心");
  assert.equal(MODULES.artifacts.label, "发布中心");
  assert.equal(MODULES.artifacts.pages.find(([id]) => id === "publication")?.[1], "发布管理", "发布模块内页签改名，避免与一级入口同名");
  assert.deepEqual(MODULES.radar.pages.map(([id]) => id), ["radar", "daily", "material-inbox", "hotspots"]);
  assert.deepEqual(MODULES.artifacts.pages.map(([id]) => id), ["calendar", "artifacts", "publication", "wechat-review-prep", "wechat-review", "content-feedback"], "内容日历是发布中心第一个页签");
  assert.deepEqual(MODULES.settings.pages.map(([id]) => id), ["sources", "skills", "account", "system", "logs"]);
  assert.equal(MODULES.records.pages, null);
  assert.equal(moduleFor("dashboard"), "records");
  assert.equal(moduleFor("editorial"), "records");
  assert.equal(moduleFor("batches"), "records");
  assert.equal(moduleFor("daily"), "radar");
  assert.equal(moduleFor("material-inbox"), "radar");
  assert.equal(moduleFor("publication"), "artifacts");
  assert.equal(moduleFor("wechat-review"), "artifacts");
  assert.equal(moduleFor("account"), "settings");
  assert.equal(moduleFor("logs"), "settings");
  // Record outputs reuse the artifacts view but stay inside the creation-record module.
  assert.equal(moduleFor("artifacts", "artifacts/record/batch-a"), "records");
  assert.equal(moduleFor("artifacts", "artifacts"), "artifacts");
  for (const target of Object.values(MODULE_OF_VIEW)) assert.ok(target in MODULES);
});

test("记录工作区上下文由路由决定，旧页面地址都还有落点", () => {
  assert.deepEqual(recordContextFor("dashboard", "dashboard/record/a"), { tab: "overview" });
  assert.deepEqual(recordContextFor("overview", "overview"), { tab: "topics" });
  assert.deepEqual(recordContextFor("editorial", "editorial"), { tab: "article", mode: "hotspot" });
  assert.deepEqual(recordContextFor("tutorial", "tutorial"), { tab: "article", mode: "self" });
  for (const view of ["editor", "preview", "cover"]) assert.deepEqual(recordContextFor(view, view), { tab: "article", mode: "delivery" });
  assert.deepEqual(recordContextFor("social-editor", "social-editor"), { tab: "social", mode: "tool" });
  assert.deepEqual(recordContextFor("social-event", "social-event"), { tab: "social", mode: "event" });
  assert.deepEqual(recordContextFor("social-custom", "social-custom"), { tab: "social", mode: "self" });
  assert.deepEqual(recordContextFor("micro-editor", "micro-editor"), { tab: "micro" });
  assert.deepEqual(recordContextFor("artifacts", "artifacts/record/r%201"), { tab: "outputs", recordId: "r 1" });
  assert.equal(recordContextFor("artifacts", "artifacts"), null);
  assert.equal(recordContextFor("publication", "publication"), null);
  assert.deepEqual(recordContextFor("batches", "batches"), { archive: true });
});

test("记录内页签随数据变化；当前工作区不会在加载中消失", () => {
  const empty = { modes: { article: { hotspot: false, self: false, delivery: false }, social: { tool: false, event: false, self: false }, micro: false } };
  assert.deepEqual(availableTabs(empty, { tab: "overview" }), ["overview", "topics", "outputs"]);
  assert.deepEqual(availableTabs(empty, { tab: "social", mode: "tool" }), ["overview", "topics", "social", "outputs"]);
  const all = { modes: { article: { hotspot: true, self: true, delivery: true }, social: { tool: true, event: false, self: true }, micro: true } };
  assert.deepEqual(availableTabs(all, { tab: "overview" }), ["overview", "topics", "article", "social", "micro", "outputs"]);
  assert.deepEqual(availableTabs(undefined, { tab: "article", mode: "delivery" }), ["overview", "topics", "article", "outputs"]);
  assert.deepEqual(modesFor("article", all), ["hotspot", "self", "delivery"]);
  assert.deepEqual(modesFor("social", all), ["tool", "self"]);
  assert.deepEqual(modesFor("micro", all), []);
  assert.deepEqual(contextTabModes("article", all, { tab: "article", mode: "delivery" }), ["hotspot", "self", "delivery"]);
  assert.deepEqual(contextTabModes("social", all, { tab: "social", mode: "event" }), ["tool", "event", "self"]);
  assert.deepEqual(contextTabModes("article", empty, { tab: "article", mode: "delivery" }), ["delivery"]);
});

test("从总览进文章优先停在已形成的成稿交付，没有文章时仍可回到选题池", () => {
  const withDocs = { modes: { article: { hotspot: true, self: false, delivery: true }, social: { tool: true, event: false, self: false }, micro: false } };
  assert.equal(preferredMode("article", withDocs, "record-a"), "delivery");
  assert.equal(routeForTab("article", withDocs, { tab: "overview" }, "record-a"), "editor");
  assert.equal(routeForTab("social", withDocs, { tab: "overview" }, "record-a"), "social-editor");
  assert.equal(routeForTab("overview", withDocs, { tab: "article", mode: "delivery" }, "record-a"), "dashboard/record/record-a");
  assert.equal(routeForTab("outputs", withDocs, { tab: "overview" }, "record-a"), "artifacts/record/record-a");
  assert.equal(routeForTab("topics", withDocs, { tab: "overview" }, "record-a"), "overview");
  assert.equal(routeForMode("article", "hotspot"), "editorial");
  assert.equal(routeForMode("article", "self"), "tutorial");
  assert.equal(routeForMode("article", "delivery"), "editor");
  assert.equal(routeForMode("social", "tool"), "social-editor");
  assert.equal(routeForMode("social", "event"), "social-event");
  assert.equal(routeForMode("social", "self"), "social-custom");
  const hotspotOnly = { modes: { article: { hotspot: true, self: false, delivery: false }, social: { tool: false, event: false, self: false }, micro: false } };
  assert.equal(preferredMode("article", hotspotOnly, "record-b"), "hotspot");
  assert.equal(routeForTab("article", hotspotOnly, { tab: "overview" }, "record-b"), "editorial");
});

test("切换记录时缺失工作区有明确回退，相关计数失败不阻断整条壳", () => {
  const source = fs.readFileSync(new URL("../public/src/views/record-shell.js", import.meta.url), "utf8");
  assert.match(source, /const modes = modesFor\(context\.tab, nextSummary\);/);
  assert.match(source, /message = `这条记录还没有「\$\{familyLabel\}」工作区，已回到总览。`;/);
  assert.match(source, /message = `这条记录没有「\$\{MODE_LABEL\[context\.mode\] \|\| context\.mode\}」工作区，已切到可用的「\$\{MODE_LABEL\[nextMode\] \|\| nextMode\}」。`;/);
  assert.match(source, /Promise\.allSettled\(\[/);
  assert.match(source, /if \(tab === currentContext\.tab\) return;/);
  assert.match(source, /if \(mode === currentContext\.mode\) return;/);
});

test("产物管理页把当前记录产物与跨记录全部交付物分成两种入口，不再渲染说明 intro", () => {
  const artifacts = fs.readFileSync(new URL("../public/src/views/artifacts.js", import.meta.url), "utf8");
  assert.ok(artifacts.includes("route.match(/^artifacts\\/record\\/([^/]+)/)"));
  assert.match(artifacts, /let batchId = "";/);
  assert.match(artifacts, /if \(recordMatch\) \{[\s\S]*?state\.activeBatchId = batchId \|\| state\.activeBatchId;/);
  assert.doesNotMatch(artifacts, /section-intro/);
  assert.match(artifacts, /const qs = batchId \? "\?limit=300&batch_id=" \+ encodeURIComponent\(batchId\) : "\?limit=500";/);
});

test("产物归档按记录与类型聚合成真实交付包，过程文件不混进成品卡片", () => {
  const items = [
    { id: 1, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", hotspot_title: "真正的文章标题", kind: "文章终稿", name: "09-FINAL.md", track: "", candidate_id: "S001", modified_at: "2026-12-24T10:00:00Z" },
    { id: 2, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", kind: "门禁后 HTML", name: "article.ai.html", track: "", candidate_id: null, modified_at: "2026-12-24T10:05:00Z" },
    { id: 3, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", kind: "封面图", name: "cover.png", track: "", candidate_id: null, modified_at: "2026-12-24T10:06:00Z" },
    { id: 4, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", kind: "AI视觉封面运行记录", name: "cover-run.json", track: "", candidate_id: null, modified_at: "2026-12-24T10:07:00Z" },
    { id: 5, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", kind: "事实基座", name: "fact-base.json", track: "", candidate_id: null, modified_at: "2026-12-24T10:08:00Z" },
    { id: 6, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", hotspot_title: "测试图文", kind: "AI 视觉 PNG", name: "page-02.png", track: "social_cards", candidate_id: "C001", modified_at: "2026-12-24T11:00:00Z" },
    { id: 7, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", hotspot_title: "测试图文", kind: "AI 视觉 PNG", name: "page-01.png", track: "social_cards", candidate_id: "C001", modified_at: "2026-12-24T11:01:00Z" },
    { id: 8, batch_id: "b1", batch_title: "创作记录｜测试记录", batch_date: "2026-12-24", hotspot_title: "测试图文", kind: "图文配套文案", name: "copy.txt", track: "social_cards", candidate_id: "C001", modified_at: "2026-12-24T11:02:00Z" },
    { id: 9, batch_id: "b2", batch_title: "突发专题｜另一条记录", batch_date: "2026-12-23", hotspot_title: "另一篇", kind: "HTML 初稿", name: "draft.html", track: "", candidate_id: null, modified_at: "2026-12-23T09:00:00Z" },
    { id: 10, batch_id: null, batch_title: "无记录历史归档", batch_date: "2026-12-20", kind: "文章终稿", name: "old.md", track: "", candidate_id: null, modified_at: "2026-12-20T09:00:00Z" },
  ];
  const packages = buildDeliverables(items);
  assert.equal(packages.length, 3, "两条记录分别形成文章/图文包，无批次历史文件不混入");
  const article = packages.find((pkg) => pkg.batchId === "b1" && pkg.type === "article");
  assert.equal(article.title, "真正的文章标题");
  assert.equal(article.recordTitle, "测试记录");
  assert.equal(article.status, "终稿已排版");
  assert.deepEqual(article.variants.map((v) => v.label), ["终稿", "排版 HTML", "封面"]);
  assert.equal(article.fileCount, 3, "封面运行记录与事实基座不计入成品文件");
  const social = packages.find((pkg) => pkg.batchId === "b1" && pkg.type === "social");
  assert.equal(social.title, "测试图文");
  assert.equal(social.status, "图文已成片");
  assert.deepEqual(social.variants.map((v) => v.label), ["成片 PNG", "发布文案"]);
  assert.deepEqual(social.variants[0].artifacts.map((item) => item.name), ["page-01.png", "page-02.png"], "成片 PNG 按页名排序");
  const draft = packages.find((pkg) => pkg.batchId === "b2");
  assert.equal(draft.type, "article");
  assert.equal(draft.title, "另一篇");
  assert.equal(draft.recordTitle, "另一条记录");
  assert.equal(draft.status, "过程稿");
  assert.deepEqual(draft.variants.map((v) => v.label), ["HTML 初稿"]);
  assert.deepEqual(packages.map((pkg) => pkg.batchDate), ["2026-12-24", "2026-12-24", "2026-12-23"], "按记录日期倒序");
});

test("页面合并后不再重复渲染旧记录标题和模块切换按钮", () => {
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const overview = fs.readFileSync(new URL("../public/src/views/topic-overview.js", import.meta.url), "utf8");
  const prep = fs.readFileSync(new URL("../public/src/views/wechat-review-prep.js", import.meta.url), "utf8");
  // 选题池三池同屏并保留刷新，但不再重复当前记录标题、日期和说明。
  assert.doesNotMatch(overview, /class="pool-heading"/);
  assert.doesNotMatch(overview, /同一创作记录的文章、图文与贴文候选在这里统一评审/);
  assert.match(overview, /class="pool-toolbar"/);
  assert.match(overview, /class="ghost-button pool-refresh" data-pool-refresh>刷新选题/);
  assert.match(overview, /class="pool-grid"[\s\S]*data-pool-panel="article"[\s\S]*data-pool-panel="social_cards"[\s\S]*data-pool-panel="micro_post"/);
  assert.doesNotMatch(overview, /data-pool-tab=/);
  // 模块页签已经承担页面切换：旧的 intro 跳转按钮、重复说明和“去数据台”提示条都移除。
  for (const [id, nextMarker] of [
    ["view-wechat-review-prep", '<section class="panel wechat-import-panel"'],
    ["view-wechat-review", '<div class="wechat-review-modes"'],
    ["view-content-feedback", '<div class="content-feedback-metrics"'],
    ["view-publication", '<div class="cabinet-tools">'],
  ]) {
    const start = html.indexOf(`<section class="view" id="${id}">`);
    assert.ok(start >= 0, `${id} 仍保留`);
    const next = html.indexOf(nextMarker, start);
    assert.ok(next > start, `${id} 首个内容块仍存在`);
    const intro = html.slice(start, next);
    assert.doesNotMatch(intro, /class="section-intro/, `${id} 不应再渲染旧 intro`);
    assert.doesNotMatch(intro, /data-go=/, `${id} 不应再渲染与模块页签重复的跳转按钮`);
  }
  assert.doesNotMatch(html, /class="wechat-review-readiness"/);
  assert.doesNotMatch(html, /data-wechat-focus-import/);
  assert.doesNotMatch(prep, /data-wechat-focus-import/);
});

test("新切换组件复用项目分段页签样式，只允许横向滚动且不出现竖向滚动条", () => {
  const css = fs.readFileSync(new URL("../public/styles/office-desktop.css", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const shell = fs.readFileSync(new URL("../public/src/views/record-shell.js", import.meta.url), "utf8");
  const artifacts = fs.readFileSync(new URL("../public/src/views/artifacts.js", import.meta.url), "utf8");
  assert.match(html, /id="module-tabs" class="workspace-tablist"/);
  assert.match(shell, /class="rs-tabs workspace-tablist"/);
  assert.match(shell, /class="rs-mode-tabs workspace-tablist"/);
  assert.match(artifacts, /class="deliverable-variants workspace-tablist"/);
  assert.match(css, /#module-tabs\.workspace-tablist \{[^}]*overflow-x: auto; overflow-y: hidden;/);
  assert.match(css, /#record-shell \.rs-tabs \{[^}]*overflow-x: auto; overflow-y: hidden;/);
  assert.match(css, /#record-shell \.rs-mode-tabs \{[^}]*overflow-x: auto; overflow-y: hidden;/);
  assert.match(css, /\.deliverable-variants\.workspace-tablist \{[^}]*overflow-x: auto; overflow-y: hidden;/);
  assert.match(css, /\.rs-new-toggle \{[^}]*background: var\(--action-bg\);[^}]*color: var\(--action-ink\);/);
});

test("说明性 section-intro 全部移除，块内的可用操作保留在轻量操作行", () => {
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /class="section-intro/, "页面不再渲染旧 section-intro 介绍块");
  const material = html.match(/<section class="view" id="view-material-inbox">([\s\S]*?)<\/section>/)?.[1] || "";
  assert.match(material, /class="material-head-tools"[\s\S]*data-open-quick-material>＋ 快速记一条/);
  assert.doesNotMatch(html, /id="create-repository-social"|id="create-custom-social"/, "图文页顶部不再重复放创建按钮");
  assert.doesNotMatch(html, /class="social-editor-topline"/);
  assert.match(html, /id="repository-social-panel"/);
  assert.match(html, /id="custom-social-panel"/);
  assert.doesNotMatch(html, /MORNING BRIEF · HOT RADAR|WRITING DESK<\/span>|THE MORGUE<\/span>/, "纯说明文案不再随旧 intro 渲染");
});

test("成稿交付保留文章编辑器、公众号排版、文章封面三步入口", () => {
  const shell = fs.readFileSync(new URL("../public/src/views/record-shell.js", import.meta.url), "utf8");
  assert.match(shell, /\[\["editor", "文章编辑器"\], \["preview", "公众号排版"\], \["cover", "文章封面"\]\]/);
  assert.match(shell, /data-rs-delivery-step="\$\{id\}"/);
  assert.match(shell, /const deliveryStep = event\.target\.closest\("\[data-rs-delivery-step\]"\);/);
  assert.match(shell, /if \(step === currentView\) return;[\s\S]*?window\.go\(step\);/);
});

test("记录壳的模式切换与成稿交付步骤合并为一行，单一图文模式不显示空模式栏", () => {
  const shell = fs.readFileSync(new URL("../public/src/views/record-shell.js", import.meta.url), "utf8");
  assert.match(shell, /const showModeTabs = modeList\.length > 1;/);
  assert.match(shell, /const showDeliverySteps = currentTab === "article" && activeMode === "delivery";/);
  assert.match(shell, /const showModebar = view !== "tutorial" && showModes && \(showModeTabs \|\| showDeliverySteps\);/);
  assert.match(shell, /class="rs-modebar">\$\{showModeTabs \?/);
  assert.match(shell, /class="rs-mode-divider"/);
  assert.match(shell, /class="rs-delivery-steps workspace-tablist"/);
  assert.doesNotMatch(shell, /rs-deliverybar|rs-mode-label|rs-delivery-hint/);
});

test("＋新建统一承载自主写作、自主图文与仓库图文", () => {
  const shell = fs.readFileSync(new URL("../public/src/views/record-shell.js", import.meta.url), "utf8");
  const social = fs.readFileSync(new URL("../public/src/views/social-editor.js", import.meta.url), "utf8");
  assert.match(shell, /data-rs-new="writing"[\s\S]*?data-rs-new="social"[\s\S]*?data-rs-new="repository"[\s\S]*?仓库图文/);
  assert.match(shell, /state\.pendingSocialCreate = kind === "repository" \? "repository" : "custom";/);
  assert.match(shell, /window\.go\(kind === "repository" \? "social-editor" : "social-custom"\);/);
  assert.match(social, /function consumeSocialCreateIntent\(\)/);
  assert.match(social, /socialCreateOpeners\[intent\]\?\.\(\);/);
  assert.match(social, /socialCreateOpeners\.custom=openPanel;/);
  assert.match(social, /socialCreateOpeners\.repository=\(\)=>\{/);
  assert.match(social, /consumeSocialCreateIntent\(\);\s*\n}/);
  assert.match(social, /点击右上角「＋ 新建 → 自主图文」开始创建/);
});

test("每日早报只保留选择与生成两步，完成历史收进创作中心早报总览", () => {
  const daily = fs.readFileSync(new URL("../public/src/views/daily.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="daily-creation-steps"[\s\S]*?选择时间范围与事件[\s\S]*?确认并生成<\/span><\/div>/);
  assert.match(html, /id="daily-open-results"[^>]*hidden[^>]*>早报总览（创作中心）→/);
  assert.doesNotMatch(html, /id="daily-archive-select"|id="daily-result-tabs"|id="daily-social-result"/);
  assert.match(daily, /function setDailyStage\(stage\)/);
  assert.match(daily, /const jobs = \(dailyData\?\.jobs \|\| \[\]\)\.filter\(\(job\) => !\["completed", "cancelled"\]\.includes\(job\.status\)\)\.slice\(0, 3\);/);
  assert.match(daily, /function syncResultsLink\(\)/);
  assert.match(daily, /await loadDaily\(currentRange, \{ preferredKind: kind \}\);/);
  assert.match(daily, /await window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(batchId\)\}`\);/);
});
