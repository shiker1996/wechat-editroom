# 第六阶段技术方案 · 通用内容创作工作台（5D 之后）

**状态：已按本方案实施第一版（6A 只读索引/首页/统一列表、6B 手动发布记录、6C 反馈记录与人工匹配）**。承接[内容工作台路线图](content-workbench-roadmap.md)第 6 节与[短帖工作台](short-post-workbench.md)。本阶段不改变任何原编辑器、导出、素材中心或短帖生成链路，只新增独立的内容中心读模型与轻量写入记录。

## 1. 范围与明确边界

用户明确要求：**历史批次的热点和文章数据不做归并，只考虑新产生的伪实时数据。**

因此 v1 采用“启用时点切分”的增量口径，而不是全库回填：

- 迁移 67 建立 `content_hub_settings.activated_at`（迁移执行时刻）。只有 **创建时间不早于 activated_at** 的内容才进入统一索引、首页汇总、发布/反馈匹配。
- 不扫描、不合并、不重写历史批次的热点、事件、文章、卡片或短帖；不做跨批次事件归并、标题去重、热点话题合并或历史数据迁移。历史批次/文章仍通过原编辑器、批次与导出入口使用。
- 新伪实时数据 = 启用后新产生的采集批次热点、新事件更新/更正关系、新文章文档、新图文卡片目录、新短帖草稿/渠道稿、新导出与手动发布/反馈记录。
- 统一索引是**可重建的只读镜像**：只保存原对象类型、原 ID、展示字段、原始位置与打开路由；删除/重建索引不修改源正文，关闭 `enabled` 后原编辑器可独立工作。
- 内容身份使用 `content_type + source_id` 精确关联，**从不按标题归并**；短帖以渠道版本为一条平台版本记录，同项目多平台通过 `work_id` 分组但分别筛选/记录指标。
- 发布与交付分开：既有导出（短帖 `short_post_exports`、新文章/卡片产物）只进入“近期交付”；手动发布记录进入 `content_hub_publications`；反馈必须落到具体平台版本的发布记录或人工确认后的作品版本。
- 指标缺失用 `NULL`，前端显示“未知”，不当作 0；不同平台分开存储与展示。

## 2. 数据模型（迁移 67）

| 表 | 作用 |
|---|---|
| `content_hub_settings` | 单行配置：`enabled`（默认 1）、`activated_at` 毫秒时点、`updated_at`；关闭后中心只读接口返回 disabled，重建拒绝，原编辑器不受影响 |
| `content_hub_index` | 统一只读索引：`content_type`（article / social_card / short_post）、`source_id`、`work_id`、`account_id`、`title`、`channel`、`status`、`edit_route`、`source_path`、`batch_id`、`edit_ref_json`、`fingerprint`、`created_at/updated_at/indexed_at`；唯一 `(content_type, source_id)` |
| `content_hub_index_runs` | 每次重建结果：新增/更新数量、跳过历史数量、移除数、触发方式、时间 |
| `content_hub_publications` | 手动发布记录：平台版本 `content_type+source_id`、账号、渠道、平台链接、发布时间、备注、撤回时间、幂等 `request_id` |
| `content_hub_feedback` | 反馈/指标记录：可关联到作品版本或发布记录；`state=confirmed` 或 `pending`（待人工确认），含 `pending_reason`、`metric_date`、曝光/阅读/互动（均可为 NULL）与原始数据 JSON；`rejected` 标记忽略 |

索引内容来源：

- **article**：启用后新批次中 `documents` 的文章（同 `batch_id + candidate_row_id` 优先取 final 文档，否则取最新 draft；不跨批次合并）；渠道 `wechat`，编辑路由回到热点编辑室/文章编辑器，`edit_ref_json` 保存 batchId、candidateRowId、documentId。
- **social_card**：启用后新产生的 `social-cards/<目录>`（以目录 mtime 判定；读取 `publish-title.txt`、`card-plan.json` 的渠道/标题与交付门禁状态）；原位置与候选 ID 存入 `edit_ref_json`。
- **short_post**：启用后新短帖项目的每个渠道版本（`short_post_variants` 当前修订）；渠道 toutiao_micro/weibo/x，`work_id` 为项目 ID，状态含归档；打开路由定位到 `short-posts` 对应 variant。

## 3. 服务与接口

新增 `ContentHubService`（`server/features/content-hub/application/content-hub-service.mjs`）与独立路由前缀 `/api/content-hub`，不侵入原业务服务：

| 方法与路径 | 行为 |
|---|---|
| GET /api/content-hub/settings；PATCH /settings | 查看/切换 enabled；激活时点不可通过普通接口回退（避免把历史数据并入） |
| POST /api/content-hub/index/rebuild | 显式重建索引，返回 `{indexed, byType, skippedLegacy, removed, runId}`；关闭时 409 INDEX_DISABLED |
| GET /api/content-hub/summary | 仅在启用且自动刷新索引后返回：新增热点、在写草稿、待核对更新、近期交付、待人工匹配反馈、近期发布、最近草稿；关闭时 `{enabled:false}` |
| GET /api/content-hub/items?form=&account=&channel=&status=&q= | 统一列表；按形式/账号/渠道/状态（含 published）/关键词筛选；每项含打开路由、原位置、发布与反馈摘要 |
| POST /api/content-hub/publications；POST /publications/:id/revoke | 为已知平台版本记录手动发布/撤回；校验作品在索引中且渠道匹配；同 requestId 幂等、异参 409 |
| POST /api/content-hub/feedback/rows | 录入/导入反馈行；支持 `publicationId`、`contentType+sourceId`、平台链接精确匹配；找不到或匹配不唯一/渠道冲突 → `state=pending` 待人工确认，绝不猜测归并；指标空白保持 NULL |
| GET /api/content-hub/feedback?contentType=&sourceId=&status= | 查看已确认/待确认/已忽略反馈与按作品版本分平台的指标（缺失显示未知） |
| POST /api/content-hub/feedback/:id/link；POST /feedback/:id/reject | 人工确认关联到指定作品版本/发布记录，或忽略该行 |

首页汇总口径全部以 `activated_at` 为下界：

- **新增热点**：`hotspots.created_at >= 激活时间` 的数量（不统计历史批次热点、不跨批次归并）；附最近若干条。
- **在写草稿**：新索引中状态为 draft/review 的作品版本数。
- **待核对更新**：新热点中 `event_hotspots.relation in ('update','correction')` 的不重复事件数 + 待人工确认反馈行数（拆分返回）。
- **近期交付**：启用后的短帖导出记录与启用后新产物（排版/卡片/封面 PNG 等）合并按时间倒序取近期；只读既有交付，不重新导出、不改写工件。
- **待人工匹配反馈**：`content_hub_feedback.state='pending'` 数量；人工确认前不进入作品指标。

## 4. 前端

- 新增导航“内容工作台”（`content-hub`），原首页/编辑器不变；模块 `public/src/views/content-hub.js`。
- 顶部概览卡：新增热点、在写草稿、待核对更新、近期交付、待匹配反馈，以及启用的新数据边界提示（“仅统计启用后新产生的伪实时数据；历史批次不归并”）。
- 统一内容列表：形式/渠道/状态/关键词筛选；行内展示标题、形式、渠道、账号、状态、更新时间、发布/反馈摘要；按钮打开原编辑器：
  - 短帖：`go('short-posts')` + `window.openShortPostVariant(variantId)`（短帖编辑器新增全局定位函数，走既有保存守卫）；
  - 文章：切到对应批次后进入热点编辑室并定位候选；
  - 图文卡片：`go('social-editor')` + `window.openSocialEditor(candidateId)`（若目录可解析候选）。
- 手动发布：行内展开 URL/备注表单提交；记录后刷新列表与摘要；可撤回。
- 反馈：列表区展示各作品版本分渠道的曝光/阅读/互动，空白显示“未知”；提供快速录入（选择作品、日期、指标可留空、平台链接可填）和待匹配行的“确认关联/忽略”操作。
- 关闭索引开关时中心显示停用说明与恢复开关；原短帖、文章、图文、素材中心照常使用（顶部开关不触发任何原业务迁移）。

## 5. 验收与测试

- 新增 `test/content-hub.test.mjs`：迁移 67 版本；启用时点之前的历史批次热点/文章/短帖不被索引与汇总（即使标题相同也不归并）；启用后新短帖/文章进入索引；重建可重复且移除已删除源；筛选与打开路由；关闭后列表/汇总是 disabled 且原短帖服务仍可读写；手动发布幂等、渠道校验、撤回；反馈缺失指标为 NULL、按发布记录精确匹配、找不到/歧义转 pending 并人工确认/忽略；历史数据写入不进入新热点汇总。
- 导航回归扩展：所有导航在 titles/viewModules 中登记，内容工作台视图容器存在。
- 回归原 5A～5D、素材中心、文章与导出测试，不改变既有行为。
- 说明：本版仍是“新数据增量中心”，历史批次内容不做归并/迁移；跨账号与平台真实反馈自动导入、自动匹配准确率、完整浏览器 E2E 留待后续验收。
