import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const drawer=fs.readFileSync(new URL("../public/src/views/batch-drawer.js",import.meta.url),"utf8");
const batches=fs.readFileSync(new URL("../public/src/views/batches.js",import.meta.url),"utf8");
const dashboard=fs.readFileSync(new URL("../public/src/views/dashboard.js",import.meta.url),"utf8");

test("批次详情提供完成、归档和重新打开操作",()=>{
  assert.match(drawer,/data-batch-lifecycle="completed"/);
  assert.match(drawer,/data-batch-lifecycle="archived"/);
  assert.match(drawer,/data-batch-lifecycle="active"/);
  assert.match(drawer,/async function updateBatchLifecycle\(lifecycleStatus\)/);
  assert.match(drawer,/JSON\.stringify\(\{lifecycleStatus\}\)/);
});

test("创作管理列表按状态提供下一步操作，归档与彻底删除保留确认和影响范围",()=>{
  assert.match(batches,/function renderLifecycleAction\(batch, lifecycle\)/);
  assert.match(batches,/if \(batch\.batch_type === "daily"\) return ""/,"每日早报不提供创作记录生命周期操作");
  assert.match(batches,/lifecycle === "active" \? "completed" : "archived"/);
  assert.match(batches,/data-ledger-lifecycle="\$\{next\}"/);
  assert.match(batches,/data-ledger-delete/);
  assert.match(batches,/event\.stopPropagation\(\)/,"操作按钮不能冒泡触发行点击打开详情");
  assert.match(drawer,/data-ledger-lifecycle/,"详情抽屉的全局点击应与列表操作互不干扰");
  assert.match(batches,/async function updateLedgerLifecycle\(batchId, nextStatus, button\)/);
  assert.match(batches,/method: "PATCH", body: JSON\.stringify\(\{ lifecycleStatus: nextStatus \}\)/);
  assert.match(batches,/if \(nextStatus === "archived" && !await confirmAction\(/);
  assert.match(batches,/async function deleteLedgerBatch\(batchId, button\)/);
  assert.match(batches,/\/delete-impact/,"删除前先读取真实影响范围");
  assert.match(batches,/确认后将永久删除|此操作不可恢复/);
  assert.match(batches,/method: "DELETE", confirmation: "batch-delete"/);
  assert.match(batches,/window\.go\("batches"\)/,"生命周期变更后刷新创作管理列表");
});

test("当前创作记录选择器包含进行中的创作记录与新版每日早报，创作管理合并按时间倒序",()=>{
  const activeFilter=dashboard.match(/state\.batches\.filter\(\s*\((\w+)\)\s*=>\s*\(\1\.lifecycle_status\s*\|\|\s*"active"\)\s*===\s*"active"\s*\)/);
  assert.ok(activeFilter,"当前批次选择器应保留 lifecycle_status 为 active（缺省时按 active 兼容）的批次");
  const switcher=dashboard.match(/export function renderBatchSwitcher\(\) \{[\s\S]*?\n\}/)?.[0]||"";
  assert.doesNotMatch(switcher,/<optgroup/);
  assert.match(switcher,/created_at/);
  assert.match(switcher,/ordered\.map/);
  assert.match(switcher,/每日早报/);
  assert.doesNotMatch(activeFilter[0],/batch_type/,"当前批次过滤不再排除 daily 容器");
  assert.match(batches,/completed: "已完成"/);
  assert.match(batches,/archived: "已归档"/);
  assert.match(batches,/function recordLifecycle\(batch\)/,"创作管理把每日早报归入已完成");
  assert.match(batches,/batch\.batch_type === "daily" \? "completed"/);
  assert.match(batches,/api\/batches\?limit=100&includeDaily=1/,"创作管理加载含每日早报的全量创作记录");
  assert.match(batches,/const all = \[\.\.\.state\.batches\]\.sort/);
  assert.match(batches,/recordTime\(b\) - recordTime\(a\)/,"创作管理按时间倒序");
  assert.match(batches,/data-daily-record=/,"每日早报行可直接进入每日早报");
  assert.match(batches,/查看每日早报 →/);
  assert.match(batches,/data-batch-overview=/,"创作记录行保留查看选题总览");
  assert.match(batches,/条创作记录/,"计数改用创作记录口径");
});
