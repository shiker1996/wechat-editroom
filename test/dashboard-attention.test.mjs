import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
const dashboard = fs.readFileSync(path.join(root, "public/src/views/dashboard.js"), "utf8");
const batchDrawer = fs.readFileSync(path.join(root, "public/src/views/batch-drawer.js"), "utf8");
const workbenchQueries = fs.readFileSync(path.join(root, "server/platform/persistence/queries/workbench-query-service.mjs"), "utf8");

test("首页首屏提供五项可操作值班信号", () => {
  assert.match(html, /id="dashboard-attention"/);
  for (const label of ["采集状态", "当前流程", "待确认选题", "成稿门禁", "失败任务"]) assert.match(dashboard, new RegExp(label));
  assert.match(dashboard, /class="attention-card \$\{item\.tone\}"/);
});

test("采集状态进入采集源，当前流程打开批次详情", () => {
  assert.match(dashboard, /label: "采集状态"[\s\S]*go: "sources"/);
  assert.match(dashboard, /label: "当前流程"[\s\S]*batch: latest\?\.id/);
  assert.doesNotMatch(dashboard, /go: "subscriptions"/);
});

test("首页概览返回当前批次异常与待办统计", () => {
  assert.match(workbenchQueries, /failedRuns:/);
  assert.match(workbenchQueries, /pendingArticleCandidates:/);
  assert.match(workbenchQueries, /blockedBriefs:/);
  assert.match(workbenchQueries, /sourceOk:/);
});

test("累计数据退为四项次级指标", () => {
  assert.match(dashboard, /\["文章"[\s\S]*\["产物"/);
  assert.doesNotMatch(dashboard, /\["HOTSPOTS"/);
});

test("工作台把失败任务与最近批次统一为最近活动",()=>{
  assert.match(html,/id="dashboard-recent-activity"/);
  assert.match(dashboard,/function renderRecentActivity/);
  assert.match(dashboard,/current\.failedRuns/);
  assert.match(dashboard,/data-batch/);
});

test("工作台总览展示当前批次双池概况并统一进入选题总览", () => {
  assert.match(html, /id="dashboard-pool-summary" class="dashboard-pool-summary" hidden/);
  assert.match(dashboard, /async function renderPoolSummary/);
  assert.match(dashboard, /candidates\?track=article/);
  assert.match(dashboard, /candidates\?track=social_cards/);
  assert.match(dashboard, /data-go="overview"[\s\S]*进入文章池/);
  assert.match(dashboard, /data-go="overview\/social"[\s\S]*进入图文池/);
  assert.match(dashboard, /go: "overview"/);
  assert.doesNotMatch(dashboard, /go: "topics"/);
  assert.match(dashboard, /action = "overview"[\s\S]*label = "查看选题总览 →"/);
  assert.match(dashboard, /primary\.dataset\.dashboardAction = action/);
  assert.match(batchDrawer, /primary\.dataset\.dashboardAction === "overview"[\s\S]*window\.go\(primary\.dataset\.dashboardRoute \|\| "overview"\)/);
});
