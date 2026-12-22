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

test("当前批次选择器包含进行中的创作批次与新版每日早报批次，排除已完成与已归档",()=>{
  const activeFilter=dashboard.match(/state\.batches\.filter\(\s*\((\w+)\)\s*=>\s*\(\1\.lifecycle_status\s*\|\|\s*"active"\)\s*===\s*"active"\s*\)/);
  assert.ok(activeFilter,"当前批次选择器应保留 lifecycle_status 为 active（缺省时按 active 兼容）的批次");
  const switcher=dashboard.match(/export function renderBatchSwitcher\(\) \{[\s\S]*?\n\}/)?.[0]||"";
  assert.match(switcher,/<optgroup label="创作批次">/,"创作批次分组保留");
  assert.match(switcher,/<optgroup label="每日早报">/,"新版每日早报批次进入切换器");
  assert.match(switcher,/dailyBatches\.map/);
  assert.doesNotMatch(activeFilter[0],/batch_type/,"当前批次过滤不再排除 daily 容器");
  assert.match(batches,/completed:"已完成"/);
  assert.match(batches,/archived:"已归档"/);
  assert.match(batches,/batch\.batch_type!=="daily"/,"创作管理台账仍只列出创作批次，早报由每日早报页归档管理");
  assert.match(batches,/api\/batches\?limit=100&includeDaily=1/,"创作管理加载全量批次供切换器共享，但台账过滤 daily");
});
