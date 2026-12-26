import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { batchDisplayTitle } from "../public/src/views/dashboard.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const html = read("public/index.html");
const dashboard = read("public/src/views/dashboard.js");
const batchDrawer = read("public/src/views/batch-drawer.js");
const main = read("public/src/main.js");
const officeStyles = read("public/styles/office-workspaces.css");
const tokensBase = read("public/styles/tokens-base.css");

test("总览记录标题去掉重复时间戳，同时保留有意义的自定义标题", () => {
  assert.equal(batchDisplayTitle("2026-12-20 18:23:17 · 每日选题 #01"), "每日选题 #01");
  assert.equal(batchDisplayTitle({ title: "2026-12-16 · GitHub 项目选题研判" }), "2026-12-16 · GitHub 项目选题研判");
  assert.equal(batchDisplayTitle({ title: "离职一年被前司AI客服追杀" }), "离职一年被前司AI客服追杀");
  assert.equal(batchDisplayTitle({ title: "" }), "未命名创作记录");
  assert.match(batchDrawer, /escapeHtml\(batchDisplayTitle\(batch\)\)/);
});

test("总览将记录操作集中在顶部并保留失败重试", () => {
  assert.match(batchDrawer, /record-header-actions[\s\S]*?pipelinePrimaryAction/);
  assert.match(batchDrawer, /record-header-actions[\s\S]*?lifecycleActions/);
  assert.match(batchDrawer, /data-retry-pipeline-failure/);
  assert.doesNotMatch(batchDrawer, /查看选题总览|管理记录/);
});

test("项目提供独立的移动端抽屉入口，并在切页/转桌面宽度时关闭", () => {
  assert.match(html, /id="mobile-rail-toggle"[^>]*aria-controls="nav"/);
  assert.match(html, /id="mobile-rail-close"/);
  assert.match(html, /id="rail-backdrop"/);
  assert.match(main, /function setMobileRailOpen/);
  assert.match(main, /body\.classList\.contains\("mobile-rail-open"\)/);
  assert.match(main, /rail\.inert = mobile && !next/);
  assert.match(main, /window\.matchMedia\("\(max-width: 1024px\)"\)/);
  assert.match(officeStyles, /@media \(max-width: 1024px\)/);
  assert.match(officeStyles, /body\.mobile-rail-open \.rail/);
});

test("窄屏修复覆盖效率网格、编辑器工具栏与选题卡片动作", () => {
  assert.match(officeStyles, /\.efficiency-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(officeStyles, /\.markdown-toolbar \{ flex-wrap: wrap; gap: 4px; padding: 8px 10px; \}/);
  assert.match(officeStyles, /\.markdown-toolbar button \{[^}]*white-space: nowrap;/);
  assert.match(officeStyles, /\.candidate-action-cluster \{ flex-wrap: wrap; min-width: 0; \}/);
  assert.match(officeStyles, /#view-hotspots \.story-row \{ grid-template-columns: 70px minmax\(0, 1fr\); \}/);
  assert.match(officeStyles, /#view-social-editor \.social-delivery-grid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

test("编辑器辅助工具默认折叠，保留全部现有控件并让正文前移", () => {
  const start = html.indexOf('<div class="editor-assist-grid"');
  const end = html.indexOf('<div class="markdown-toolbar"', start);
  const assist = html.slice(start, end);
  assert.ok(start > -1 && end > start);
  assert.match(assist, /<details class="editor-assist-panel ai-writing-bar" id="ai-writing-panel">/);
  assert.match(assist, /<details class="editor-assist-panel visual-planner" id="visual-planner">/);
  assert.doesNotMatch(assist, /<details[^>]*\bopen\b/, "AI 辅助面板应默认收起");
  assert.equal((assist.match(/<summary>/g) || []).length, 2);
  for (const id of ["draft-provider", "draft-instructions", "ai-draft", "plan-article-visuals", "visual-plan-summary", "visual-plan-list"]) {
    assert.ok(assist.includes(`id="${id}"`), `应保留现有控件 #${id}`);
  }
  assert.match(officeStyles, /#view-editor \.editor-assist-panel > summary \{/);
  assert.match(officeStyles, /#view-editor \.editor-assist-panel > summary:focus-visible/);
  assert.match(officeStyles, /#view-editor \.editor-assist-panel\[open\] \.assist-caret/);
  assert.match(officeStyles, /body\.editor-focus #view-editor \.editor-assist-grid \{ display: none; \}/);
  assert.match(officeStyles, /#view-editor > \.section-intro \{ display: none; \}/);
  assert.match(officeStyles, /#view-editor \.document-actions \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
});

test("总览与选题卡的关键判断信息提升到可读字号", () => {
  assert.match(officeStyles, /#view-overview \.event-hotlist-meta,\s*#view-overview \.event-hotlist-reasons \{[\s\S]*?font-size: 12px;/);
  assert.match(officeStyles, /:is\(#view-topics, #view-social-topics\) \.candidate-distribution p \{ font-size: 12px;/);
  assert.match(officeStyles, /:is\(#view-topics, #view-social-topics\) \.candidate-action-cluster \.text-button,\s*:is\(#view-topics, #view-social-topics\) \.candidate-more > summary/);
  assert.match(officeStyles, /#view-material-inbox \.material-status-badge,\s*#view-material-inbox \.material-card header small \{ font-size: 12px; \}/);
  assert.match(officeStyles, /#view-material-inbox \.assessment-line,\s*#view-material-inbox \.deepening-line,\s*#view-material-inbox \.title-direction-box \{ font-size: 12px;/);
});

test("office 主题的正文/操作色达到 4.5:1 的可读对比度", () => {
  assert.match(tokensBase, /--muted: #5a6773;/);
  assert.match(tokensBase, /--blue: #326b9e;/);
  assert.match(tokensBase, /--muted: #52655c;/);
  assert.match(tokensBase, /--blue: #326d60;/);
});

test("静态样式版本在页面、运行时和构建脚本间一致", () => {
  const build = read("scripts/build/build-styles.mjs");
  const version = build.match(/const styleVersion = '([^']+)'/)?.[1];
  assert.ok(version, "构建脚本应声明静态样式版本");
  assert.ok(html.includes(`common.css?v=${version}`));
  assert.ok(main.includes(`const styleVersion = "${version}"`));
});
