import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

test("DSH 插件页面文案统一为创作记录，并反映热点雷达快捷创作入口", () => {
  const client = read("../agent-integrations/dsh-workbench/lib/client.js");
  const readme = read("../agent-integrations/dsh-workbench/README.md");
  const site = read("../site/index.html");
  const workflow = read("../docs/workflows/dsh-content-workbench.md");
  // 允许为历史标题做展示归一化的 replace(/创作批次/g, "创作记录")；其余可见文案不再出现旧称。
  const visibleClient = client.replace("String(value || '').replace(/创作批次/g, '创作记录')", "");
  assert.ok(!visibleClient.includes("批次"), "DSH 面板可见文案不应残留「批次」旧称");
  assert.match(client, /recentBatches: '最近创作记录（点击填入）'/);
  assert.match(client, /noBatches: '还没有创作记录'/);
  assert.match(client, /boardEmpty: '先选一个创作记录，再查看选题与执行情况。'/);
  assert.match(client, /jobsTitle: '执行记录'/);
  assert.match(client, /batchLabel: '创作记录 ID（可选）'/);
  assert.match(client, /batchLead: '创作记录 ID：'/);
  assert.match(client, /stage2Title: '发现热点并研判选题'/);
  assert.match(client, /stage2Detail: '从热点雷达发现事件——可快捷选择榜单前 5 \/ 10 \/ 15 个事件，或按主体 \/ 动作 \/ 场合分组创作；也可研判已有创作记录，最后停下来等你选题。'/);
  assert.match(client, /promptTopics: "加载 jianzi-radar-discovery 和 jianzi-topic-to-article。指定创作记录时沿用已有记录研判流程/);
  assert.match(client, /promptTopics:[\s\S]*?按榜单前 5 \/ 10 \/ 15 个事件或按主体 \/ 动作 \/ 场合分组快捷创作/);
  assert.match(client, /recentBatches: 'Recent creation records \(click to fill\)'/);
  assert.match(client, /stage2Detail: 'Discover radar events \(quick-create from a ranking or a subject \/ action \/ occasion group\)/);
  assert.match(client, /const recordTitle = \(value\) => String\(value \|\| ''\)\.replace\(\/创作批次\/g, '创作记录'\)/);
  assert.match(client, /title: `\$\{recordTitle\(item\.title \|\| item\.id\)\}/);
  assert.match(client, /currentBatch \? recordTitle\(currentBatch\.title/);

  assert.match(readme, /选择阶段和创作记录/);
  assert.match(readme, /最近创作记录/);
  assert.match(readme, /与见字工作台的边界/);
  assert.match(readme, /榜单前 5 \/ 10 \/ 15 个事件或按主体 \/ 动作 \/ 场合分组快捷创作/);
  assert.ok(!readme.replace("旧版说明中的「批次」", "").includes("批次"), "插件 README 正文不应残留批次旧称");
  assert.match(site, /面板内置热点雷达实时预览/);
  assert.match(site, /同时可选择创作记录/);
  assert.match(site, /榜单前 5 \/ 10 \/ 15 个事件、主体 \/ 动作 \/ 场合分组快捷准备创作记录/);
  assert.match(site, /从热点到内容交付/);
  assert.doesNotMatch(site, /选择批次|从批次走到内容交付/);
  assert.doesNotMatch(workflow, /沿用批次研判流程/);
});

test("DSH 面板内置热点雷达只读预览，并通过草稿交接创作记录", () => {
  const client = read("../agent-integrations/dsh-workbench/lib/client.js");
  const host = read("../agent-integrations/dsh-workbench/dsh/index.mjs");
  const readme = read("../agent-integrations/dsh-workbench/README.md");
  const site = read("../site/index.html");
  const workflow = read("../docs/workflows/dsh-content-workbench.md");

  assert.match(host, /path: '\/jianzi\/radar\/items'/);
  assert.match(host, /\['recommend', 'hot', 'rising', 'events'\]\.includes\(requestedMode\)/);
  assert.match(host, /read\('jianzi_radar_items', args\)/);
  assert.match(host, /path: '\/jianzi\/radar\/queue'/);
  assert.match(host, /read\('jianzi_radar_queue', \{\}\)/);
  assert.match(host, /read-only radar preview/i);

  assert.match(client, /const RADAR_MODES = \[/);
  assert.match(client, /radarTabRecommend: '为我推荐'/);
  assert.match(client, /radarTabHot: '热榜'/);
  assert.match(client, /radarTabRising: '升温最快'/);
  assert.match(client, /radarTabEvents: '事件全景'/);
  assert.match(client, /readJson\(`\/jianzi\/radar\/items\?mode=\$\{encodeURIComponent\(radarMode\)\}&page=0`\)/);
  assert.match(client, /readJson\('\/jianzi\/radar\/queue'\)/);
  assert.match(client, /const \[radarMode, setRadarMode\] = React\.useState\('recommend'\)/);
  assert.match(client, /const prepareRadar = async \(\) => \{/);
  assert.match(client, /tr\('promptRadar'\)\.replace\('\{events\}'/);
  assert.match(client, /jianzi_radar_curated_create with eventIds \{ids\}/);
  assert.match(client, /调用 jianzi_radar_curated_create，eventIds 为 \{ids\}/);
  assert.match(client, /radarQuick5: '选前 5'/);
  assert.match(client, /radarQuick10: '选前 10'/);
  assert.match(client, /radarQuick15: '选前 15'/);
  assert.match(client, /selectRadarTop\(count\)/);
  assert.match(client, /jianzi-desk__radar-row/);
  assert.match(client, /radarQueueBusy/);
  assert.match(client, /\.jianzi-desk__radar\{/);
  assert.match(client, /\.jianzi-desk__radar-row--selected/);
  assert.match(client, /@media\(max-width:760px\)\{\.jianzi-desk__radar\{padding:15px\}/);

  assert.match(readme, /## 面板内热点雷达/);
  assert.match(readme, /选前 5 \/ 选前 10 \/ 选前 15/);
  assert.match(readme, /GET \/jianzi\/radar\/items/);
  assert.match(readme, /GET \/jianzi\/radar\/queue/);
  assert.match(readme, /面板本身不写数据/);
  assert.match(workflow, /\/jianzi\/radar\/items`（`jianzi_radar_items`，热点雷达只读预览）/);
  assert.match(workflow, /面板「热点雷达」区按 `recommend \/ hot \/ rising \/ events`/);
  assert.match(site, /面板内置热点雷达实时预览/);
});

test("DSH 面板可渲染热点雷达区域（服务端冒烟）", async () => {
  const require = createRequire(import.meta.url);
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  let factory;
  globalThis.window = { __ModuleLoader__: { load: (mod) => { factory = mod.factory; } } };
  await import("../agent-integrations/dsh-workbench/lib/client.js?dsh-panel-smoke=1");
  const mod = factory((name) => (name === "react" ? React : require(name)));
  let mainComponent;
  mod.apply({
    get: () => undefined,
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        if (options.name === "main") mainComponent = component;
      },
    },
  });
  assert.equal(typeof mainComponent, "function");
  const html = renderToStaticMarkup(React.createElement(mainComponent));
  assert.ok(html.includes('class="jianzi-desk__radar"'));
  assert.ok(html.includes("正在读取热点雷达"));
  for (const tab of ["为我推荐", "热榜", "升温最快", "事件全景"]) {
    assert.ok(html.includes(tab), `初始面板应渲染雷达口径：${tab}`);
  }
  assert.ok(html.includes("这里只做选择与准备草稿"));
});
