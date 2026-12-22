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

test("创作总览直接展示记录工作区，无工作台概况入口", () => {
  assert.match(html, /id="record-workspace"/);
  assert.match(html, /id="record-empty"/);
  assert.doesNotMatch(html, /id="dashboard-home"/);
  assert.doesNotMatch(batchDrawer, /工作台概况/);
  assert.match(dashboard, /openBatch\(selected\.id, "workspace"\)/);
});

test("首页概览返回当前批次异常与待办统计", () => {
  assert.match(workbenchQueries, /failedRuns:/);
  assert.match(workbenchQueries, /pendingArticleCandidates:/);
  assert.match(workbenchQueries, /blockedBriefs:/);
  assert.match(workbenchQueries, /sourceOk:/);
});
