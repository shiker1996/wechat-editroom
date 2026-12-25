import { readStyles } from "./style-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const batch = fs.readFileSync(path.join(root, "public/src/views/batch-drawer.js"), "utf8");
const topics = fs.readFileSync(path.join(root, "public/src/views/topics.js"), "utf8");
const editorial = fs.readFileSync(path.join(root, "public/src/views/editorial.js"), "utf8");
const styles = readStyles(root);

test("创作工作区突出当前下一步并移除高级操作", () => {
  assert.match(batch, /const pipelinePrimaryAction = researchDone[\s\S]*data-ai-tag[\s\S]*data-ai-event-cards[\s\S]*data-ai-research/);
  assert.match(batch, /record-header-actions[\s\S]*pipelinePrimaryAction/);
  assert.doesNotMatch(batch, /record-header-actions[\s\S]*?\$\{advancedActions\}/);
  assert.doesNotMatch(batch, /高级操作|重新打标全部|重新生成全部事件卡/);
  assert.doesNotMatch(batch, /data-view-research|查看选题总览|管理记录/);
  assert.match(styles, /\.pipeline-actions\s*\{[^}]*display:flex/);
});

test("旧采集批次流程入口已从记录工作区下线，历史记录仅保留只读说明", () => {
  assert.match(batch, /const isLegacy = !isCurated && !isBreaking/);
  assert.match(batch, /const legacyRetiredSection = `<section class="drawer-section legacy-flow-retired"/);
  assert.match(batch, /旧采集与研判流程已下线/);
  assert.match(batch, /const regularAiSection = isLegacy \? legacyRetiredSection : curatedAiSection/);
  assert.match(batch, /failures: isLegacy \? "" :/);
  assert.match(batch, /const researchFlowHtml = workspace && isCurated/);
  assert.doesNotMatch(batch, /<h3>采集今日热点<\/h3>/);
  assert.doesNotMatch(batch, /<h3>来源记录<\/h3>/);
  assert.match(batch, /workspace && lifecycle === "active" && \(isBreaking \|\| isCurated\)/);
});

test("选题卡突出编辑入口，移出操作收进更多菜单", () => {
  assert.match(topics, /class="ink-button candidate-primary-action" data-editorial-id/);
  assert.match(topics, /class="candidate-more"[\s\S]*data-remove-track/);
});

test("文章池和图文池展示统一的事件类型标签", () => {
  assert.match(topics, /const contentClassLabels = \{/);
  assert.match(topics, /open_source_technology: "开源技术"/);
  assert.match(topics, /open_source_trend: "开源趋势"/);
  assert.match(topics, /github_project: "纯项目"/);
  assert.match(topics, /content-class-tag/);
});

test("成稿门禁通过后降低继续对话按钮权重", () => {
  assert.match(editorial, /replyButton\.classList\.toggle\("ink-button", !ready\)/);
  assert.match(editorial, /replyButton\.classList\.toggle\("ghost-button", ready\)/);
});
