import { readStyles } from "./style-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const system=fs.readFileSync(new URL("../public/src/views/system.js",import.meta.url),"utf8");
const main=fs.readFileSync(new URL("../public/src/main.js",import.meta.url),"utf8");
const html=fs.readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const css=readStyles();
const systemRoutes=fs.readFileSync(new URL("../server/platform/http/routes/system-routes.mjs",import.meta.url),"utf8");

test("批次事件页与独立选题池页已下线，旧地址回落到聚合选题总览",()=>{
  const overview=fs.readFileSync(new URL("../public/src/views/topic-overview.js",import.meta.url),"utf8");
  assert.doesNotMatch(html,/id="batch-atlas"/);
  assert.doesNotMatch(html,/id="view-topics"/);
  assert.doesNotMatch(html,/id="view-social-topics"/);
  assert.doesNotMatch(html,/data-atlas-collect/);
  assert.match(main,/retiredViewRoutes = \{ topics: "overview", "social-topics": "overview\/social", "overview\/events": "overview" \}/);
  assert.match(overview,/loadTopicPool\("article"\)[\s\S]*loadTopicPool\("social_cards"\)/);
});

test("采集连通性测试从运行配置页收回采集源页面",()=>{
  assert.doesNotMatch(html,/本机运行台/);
  assert.doesNotMatch(html,/id="system-health"/);
  assert.doesNotMatch(html,/data-runtime-service=/);
  assert.doesNotMatch(system,/async function loadSystem\(/);
  assert.doesNotMatch(system,/function controlRuntime\(/);
  assert.match(systemRoutes,/\['all', 'reddit', 'rsshub', 'github', 'version'\]\.includes\(target\)/);
  assert.match(systemRoutes,/target === 'all' \|\| target === 'reddit'/);
});

test("页面标题只保留在顶栏，section-intro 不再重复标题",()=>{
  assert.doesNotMatch(main,/section-intro-title-redundant/);
  assert.doesNotMatch(css,/section-intro-title-redundant/);
  for(const block of html.match(/<div class="section-intro[\s\S]*?<\/div>/g)||[])assert.doesNotMatch(block,/<h2/);
  assert.match(css,/\.subscription-test-result,\.source-health,\.source-cost-note\{font-size:11px\}/);
});
