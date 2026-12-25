import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const editor=fs.readFileSync(new URL("../public/src/views/editor.js",import.meta.url),"utf8");
const batches=fs.readFileSync(new URL("../public/src/views/batches.js",import.meta.url),"utf8");
const dashboard=fs.readFileSync(new URL("../public/src/views/dashboard.js",import.meta.url),"utf8");
const html=fs.readFileSync(new URL("../public/index.html",import.meta.url),"utf8");

test("文章编辑器无锁定候选时禁用写作、AI 与检查工具并保留选题总览入口",()=>{
  assert.match(editor,/function setWritingDeskAvailability\(available\)/);
  assert.match(editor,/\.markdown-toolbar button/);
  assert.match(editor,/control\.disabled=!available/);
  assert.match(editor,/setWritingDeskAvailability\(selectedReady\)/);
  assert.match(editor,/写作可用性由当前选题是否已锁定简报或已有文稿决定/); // 说明：selectedReady 同时覆盖旧的无候选场景
  assert.match(editor,/href="#overview">打开选题总览查看文章候选/);
  assert.match(editor,/href="#editorial">回到文章编辑室锁定简报/, '未锁定选题应提供回到当前选题编辑室的入口');
});

test("创作管理支持生命周期筛选、标题搜索，并把每日早报与创作记录合并按时间倒序展示",()=>{
  assert.match(html,/id="batch-search"/);
  assert.match(html,/data-batch-filter="completed" role="tab" aria-selected="false">已完成/);
  assert.match(batches,/lifecycleFilter === "all" \|\| lifecycle === lifecycleFilter/);
  assert.match(batches,/const all = \[\.\.\.state\.batches\]\.sort/);
  assert.match(batches,/recordTime\(b\) - recordTime\(a\)/);
  assert.match(batches,/batch\.batch_type === "daily"\) return archived/,"每日早报归档后保留已归档状态");
  assert.match(batches,/batch\.status === "completed" \? "completed" : "active"/,"已完成每日早报进入已完成，生成中归入进行中");
  assert.match(batches,/data-daily-record=/);
  assert.match(batches,/每日早报/);
  assert.match(batches,/data-daily-record=/);
});

test("工作台查询保留采集到研判耗时与最近批次基线",()=>{
  const queries = fs.readFileSync(new URL('../server/platform/persistence/queries/workbench-query-service.mjs', import.meta.url), 'utf8');
  assert.match(queries,/collectToResearchDurationMs/);
  assert.match(queries,/efficiencyBaseline/);
});
