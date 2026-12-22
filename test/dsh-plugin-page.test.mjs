import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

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
  assert.match(site, /在原生面板选择创作记录/);
  assert.match(site, /榜单前 5 \/ 10 \/ 15 个事件或主体 \/ 动作 \/ 场合分组快捷创作/);
  assert.match(site, /从热点到内容交付/);
  assert.doesNotMatch(site, /选择批次|从批次走到内容交付/);
  assert.doesNotMatch(workflow, /沿用批次研判流程/);
});
