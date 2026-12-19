# 全局事件索引当前流程契约

> 本文描述第二阶段当前实现；目标行为与验收基线见[第二阶段技术方案](../design/continuous-events.md)。

## 用户目标与范围

- 编辑在“热点全景”的“全部事件 / 我的关注 / 待复核”中浏览无需先建批的有效事件，查看当前卡、时间线、争议、待核实项和出处，关注事件或话题，并将事件快照建批。
- 事件全局索引独立于批次事件仓库：它以收件箱版本和批次热点为证据输入，不改历史批次主键、`sources/event-cards.json` 或已有文章/图文。Top K、深研预算、平台机会推荐不在本流程内。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 热点全景 UI | `public/index.html`、`public/src/views/atlas.js`、`public/src/views/tracked-events.js` | 全部事件、我的关注、待复核三个子视图；详情含关注、合并入口、证据拆分、快照建批 |
| 收件箱钩子 | `server/features/collection/application/live.mjs` | 入箱/标签完成登记 `inbox_evidence`，导入批次登记 `batch_mapping` 任务 |
| 后台处理 | `server/features/research/application/tracked-event-service.mjs`、`research-worker.mjs`、`server.mjs` | 服务每 15 秒触发独立线程补扫，上一轮未结束则跳过。每轮最多处理 30 条事件任务，条目之间允许榜单查询执行。只对当前标签已完成版本建证 |
| 持久化 | `server/platform/persistence/tracked-event-schema.mjs`、`server/platform/persistence/repositories/tracked-event-repository.mjs` | 迁移 54：全局事件、证据、链接、说法、时间线、卡片版本、话题、关注、变化、决定、重定向、复核、任务与检查点、事件建批幂等表 |
| HTTP | `server/platform/http/routes/tracked-event-routes.mjs`、`API.md` | `/api/tracked-events*`、`/api/event-topics*`、`/api/event-follows/*`、`/api/event-updates*`；写请求复用 CSRF 与演示只读限制 |

## 阶段与数据流

1. **登记证据**：`collection_inbox` 当前 revision 的标签任务完成后入队；同一 `live:item:rev` 幂等。证据保存最小快照、内容摘要（不含 URL/标签/抓取时间）、发布/发现时间、前序证据 ID；缺失标签时任务留在 `waiting_tags`，不自动付费补标。
2. **匹配归属**：复用 `normalizedReport`、`structuredMatch`、`relationTypeForMatch`。唯一强匹配（≥82）自动挂接；多个强匹配或 65–81 分才入 `event_review_items` 待人工；否则新建随机 ID 事件，并记录同主体同对象的前序事件。基线或未打标条目不自动归并。
3. **事实比较**：从标题/摘要抽取价格（币种、周期、版本、数值）、融资/估值/并购金额、模型发布与版本、产品功能更新、开源发布、政策及生效期、性能与评测指标、官方回应等结构化说法。价格类同槽位同值只增加出处；明确更正（更正词/同链接改稿/同 item 新版本）生成 `correction` 并保留旧说法为 superseded；其他不同值标 `disputed`，不直接覆盖。版本/功能/融资/政策/评测/回应等可发展事实的新值作为 `progress` 新说法保留，不把旧报道标成争议。迟到历史证据只补出处或时间线，不改当前结论。
4. **时间线**：按发生时间排序，缺发布时间回退发现时间并标 `discovered`；回溯插入标 `is_backfill` 且 `event_changes.progress=0`。转载/佐证只更新 event_rev 与出处，不新建节点；只有事实变化才递增 fact_rev 并生成新模板卡版本。
5. **卡片**：确定性模板默认可用，模型增强未启用；卡片版本记录事实版本、输入摘要、模板版本、正文与证据清单。当前卡详情用最新说法/出处视图，历史版本保持当时快照。
6. **批次映射与建批**：`event_batch_refs` 关联热点→事件→证据，作品摘要通过候选热点反查。定时对账覆盖收件箱缺失证据、导入映射缺失和旧批次带 aiTags 热点（按 `event_checkpoints.legacy_hotspots` 游标分批，缺标签热点不自动生成事件）。从事件建批冻结所选证据快照到新批次热点，幂等 requestId，不影响原批次。
7. **人工决定**：`decisions/preview` 不改库；`decisions` 校验 requestId、previewHash、expectedVersions，单事务保存操作前后快照、可逆操作明细与决定记录。合并保留旧 ID 跳转；拆分创建新事件并重建两侧；attach/detach 调整证据有效归属与复核；correct 调整/替换说法。undo 在无后续重叠决定时按操作明细逆向处理：合并/拆分/关联/说法纠正只移回或恢复本决定触及的数据，不整块恢复快照，因此合并后新增的关注、证据、批次关联和拆分后新增到新事件的证据都会保留；仅缺少操作明细的早期决定回退到快照恢复。
8. **关注与提醒**：`event_follows.follow_seq` 记录已读序号；`event_changes` 单调 seq 提供增量。首次关注从当前序号开始；更新按变化 ID 去重；已读只前进。

## 恢复、隔离与入口差异

- 事件任务失败按 1/5/30 分钟重试，最多 4 次后失败并保留错误码；任务失败不阻断收件箱、打标或批次研判。事件写入使用 SQLite 保存点，可在外层事务内使用。
- 候选匹配按主键分批扫描全部活跃事件，不设“最近 500 个”截断；旧批次热点对账依据“已打标且尚无任务”，不依赖单调 ID 游标，并在 `updateHotspotTags` 成功时立即登记 `hotspot_evidence`，补标晚到不会漏。
- 全局卡不直接回写现有批次产物；批次内事实卡、外部 Agent 分批提交仍走原批次路径。MCP/外部 Agent 尚无全局事件读写工具；收件箱导入只登记映射任务，不伪造批次。
- 仍待完成：真实 200 对人工标注校准、模型增强开关与预算、长期回填对账性能、报告级灰度指标；这些不影响模板卡与人工操作可用。

## 产物与验证

- UI/HTTP：`GET /api/tracked-events*`、`GET /api/tracked-events/metrics`、`GET /api/event-updates`。
- 测试：`test/tracked-events.test.mjs` 覆盖路线图公告/转载/同链接更正/迟到补录/独立事件/下一季度调价、争议与独立来源、关注已读、快照建批、待复核、合并/拆分及撤销。

## 变更触点

- 归并算法：`server/features/research/domain/event-resolution-shadow.mjs`、`event-resolution-policy.mjs`
- 收件箱入队：`server/features/collection/application/live.mjs`（新增 revision、标签完成、批次导入三处）
- 迁移与版本：`server/platform/persistence/migrations.mjs`、`tracked-event-schema.mjs`、`server/platform/core/store.mjs`
- 服务与 HTTP：`server.mjs`、`server/platform/http/routes/tracked-event-routes.mjs`
- 文档：`API.md`、`docs/user-guide.md`
