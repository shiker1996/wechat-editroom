# 热点雷达当前流程契约

## 用户目标与范围

在工作台的「热点雷达」持续获取跨批次素材，把同一事件归在一起；再按账号定位判断**创作价值**，与独立计算的**传播热度**并列展示。用户可以从事件或选题进入原有创作流程。雷达不接管批次打标、研判、调研、写作，也不修改原有每日批次与突发批次的生产逻辑。

## 入口、来源与调度

- [雷达页面](../../public/src/views/radar.js) 提供为我推荐、热榜、事件、最新动态、全部素材、我的关注和选题篮。修改素材角色、来源模式、选题与反馈都会持久化。
- [后台服务](../../server/features/collection/application/radar.mjs) 内置 Hacker News 最新与热门讨论；启用中的直连 RSS、Reddit 复用原采集插件并遵守开关。不同轮次超过上游返回数量的内容仍可能漏采。
- 来源模式：`manual`（默认）、`auto`（自动发现）、`heat`（仅提供热度）、`push`（外部推送）。读取抓取只对 HN/RSS/Reddit 开启；外部 X/微信来源只接收推送。旧调用 `configure(key, minutes)` 仍以固定间隔运行。
- `auto` / `heat` 默认 `adaptive=1`：每分钟检查到期来源，按近七天已成功运行的平均新增产出调整当前间隔，每天最多重算一次。有持续新增会缩短到下限，连续没有产出会拉长到上限；不同来源类型上下限见 `adaptiveMinutesFor`。每次实际运行写入 `radar_runs`（新增、读取数、耗时、状态、错误），最近结果同步保存在 `radar_schedule`。批次采集进行时调度让行。
- [系统路由](../../server/platform/http/routes/system-routes.mjs) 接收 X 和公众号推送。沿用[外部采集文档](../external-collection-ingest.md)，在本机带会话 CSRF 与 Bearer 令牌 POST `/api/radar/ingest`，无需 batchId。顶层 `role` 作为新来源默认角色，条目 `role` 覆盖该条。

```json
{"channel":"wechat","sourceId":"demo","sourceName":"示例号","role":"opinion","items":[{"title":"示例文章","url":"https://example.org/news","role":"heat"}]}
```

## 素材、来源角色与去重

- 链接按 `canonicalCollectedUrl` 规范化后写入 `radar_items`（唯一），多个来源写入 `radar_origins`；没有批外键依赖，删除创作批次不删除原始素材。无效链接使整次入库回滚。
- 角色值为 `fact`、`heat`、`opinion`、`mixed`。每个来源有默认角色（HN/Reddit/X 默认热度，RSS 默认事实，公众号默认观点，其余混合）；`radar_items.role_override` 可覆盖单条素材并作用于它的全部来源。`heat` 模式未显式传角色时会采用热度角色。
- 展示口径：`platforms` 是所有来源去重后的平台数；热度公式只让 `heat`/`mixed` 来源贡献平台扩散和素材扩散，`fact`/`opinion` 仍进入角色统计与证据列表，但不伪装为受众关注度。热度=基础 10 + HN 互动最高一条的 `5*log2(1+积分+评论)` + 热度平台扩散 + 额外热度素材 + 衰减；`radar_hn` 只保存当前快照。
- 默认「最新动态」取最近 24 小时首次发现；「全部素材」按发布时间倒序，无日期用首次发现时间；每页 50 条。来源最近采集时间、新增数、读取数、耗时、错误和模式/角色来自 `/api/radar/items.sources`。

## 事件、热度和创作价值

1. [事实提取与归组](../../server/features/collection/application/radar-judgment.mjs) 复用批次事实规范化；`radar-facts` 按条目与提示词指纹缓存，`radar-relations` 逐对缓存判断。强规则、缺证冲突和逐对合并保护保持不变；新增近七天最新 250 条之外或新入库素材后需再次点击归组。事件只在当前归组快照内稳定，不属于持久身份。
2. `radar_heat` 在刷新、外部推送、归组后记录每个事件的热度快照（5 分钟桶，保留 14 天）。列表用当前值对比此前快照得到 `previousScore/scoreDelta/trend`；热榜按热度，`rising` 按增量。首次记录不冒充上涨。
3. `GET /api/radar/items` 的事件同时输出 `score`（热度）与 `value`（创作价值）。`value` 由 [创作价值与选题模块](../../server/features/collection/application/radar-insights.mjs) 按账号的 readerProfile、内容支柱、分类等上下文生成：受众匹配20%、实用价值20%、新信息15%、差异化15%、一手证据可得10%、历史新颖10%、形式适配10%，服务端按权重重算总分。历史标题、已有关联批次与编辑反馈进入评分上下文；模型未给出有效结果时保留旧评分。
4. `POST /api/radar/evaluate` 只为无缓存或输入指纹变化的事件调用模型，单次最多新评 120 个，分批 12 个。`radar_value.event_digest` 标记评分所依据的事件证据；新增素材/来源角色变化使事件证据改变后，旧值返回 `valueStale=true`、`suggestion=待重评`，不会继续进入当前推荐，直到再次评估。`suggestion` 是程序根据热度与价值映射的编辑建议（优先创作、深度体验、可以创作、热点观察、暂不创作、待重评、待评估），不是模型事实结论。默认「为我推荐」只展示当前有效的价值评分，按 `recommendScore` 排序；可按账号分类过滤。创作价值输入不包含热度和趋势，避免传播表现把价值判断带偏。

## 选题、关注、历史关联与反馈

- **选题分层**：`radar_topics` 是事件衍生的持久对象，一个事件可由 `POST /api/radar/topics` 拆出 1–3 个标题、命题、角度、读者收益与建议形式不同的选题。采用选题（`topic-select`）会选中对应事件的素材进入选题篮；再次拆解保留已采用的选题。
- **选题篮/创建专题**：[雷达页面](../../public/src/views/radar.js) 可逐条或按事件选用素材；创建专题打开原有突发表单并预填标题、链接、背景与方向。原批次创建接口可选携带 `radarLink`，`radar.linkBatch` 把 `eventIds/itemIds` 写入 `radar_event_links`；取消或删除批次不会删除雷达素材和选中状态。
- **我的关注**：`radar_follows` 保存关注时的素材 ID 基线。列表对当前事件比对成员，新增 ID 形成 `newItems`，其中带有 `progress` 关系的标成「新进展」，其余为新素材；`follow-seen` 重置基线。事件合并后通过原素材锚点继续匹配关注。当前只对近七天事件窗口展示，超出窗口的事件不再提示；没有后台推送/桌面通知。
- **历史文章关联**：事件先查显式 `radar_event_links → batches`，再按素材规范化 URL 匹配既有 `hotspots.url` 与 `hotspot_materials.url`，返回 `linkedBatches` 及批次内 `final/daily-final` 文档标题；卡片可打开创作档案或带当前事件/新进展进入原有突发表单。删除批次会级联删掉显式关联，URL 历史匹配随原批次消失。
- **反馈校准**：`radar_feedback` 记录 `useful` / `not_interested`。同一分类净偏好按样本量平滑为 ±8 的即时 `feedbackAdjustment`，只作用于推荐排序的 `recommendScore`；原始 `value.score` 不变。编辑反馈与最新公众号内容反馈摘要进入下次价值评估的指纹和提示词，因此输入变化后会重新评分。

## 成本、入口差异与恢复

- [雷达调用预算](../../server/features/collection/application/radar-ai.mjs) 用 `radar_ai_calls` 在实际网关调用前预留并记录结果，默认每分钟120、每小时600、每天2000次；可在 `config.local.json` 的 `radar.budget` 调整，0 表示该窗口禁止调用。超预算/模型失败不会抹掉已有素材、旧归组、旧评分或已采用选题。已有网关 `model_calls` 仍是供应商与 token 用量的审计来源。
- `radar-facts`/`radar-relations`/`radar-value` 默认路由 fast，`radar-topics` 默认 balanced；在系统模型档位配置后可改用所选服务商，未配置档位时回退调用部默认 provider。`radar.mjs` 不自动调用模型：采集、浏览、定时刷新、配置角色和关注/反馈本身均为程序处理；归组、价值评估、选题拆解只在显式 POST 时发生。
- 原有 `/api/ingest/items` 仍要求 batchId 且走旧批次候选链路；新 `/api/radar/ingest` 独立入库。没有新增 CLI、MCP 或 Agent 工具；批次内部的路由/归组流程未改，仅新增可选 `radarLink` 元数据。
- 雷达表在中央迁移 v51 中创建；旧库升级补来源模式/角色/自适应列与 `role_override`，旧显式间隔保留为固定 auto。工作区数据库备份已包含雷达状态；批次删除只级联链接，不影响素材、事件缓存、价值评分、选题、关注与反馈。

## 产物与验证

在工作台打开 `#radar`，首次使用可展开「采集设置」手动采集 HN，或给来源选择自动模式；按提示依次归组、评估创作价值、拆解选题与关注。运行：

`node --test test/radar.test.mjs test/radar-discovery-loop.test.mjs test/breaking-batch.test.mjs test/stage-model-routing.test.mjs test/navigation-groups.test.mjs`

## 变更触点

同步检查 [HTTP 契约](../../API.md)、雷达页面/样式、调度与评分模块、批次创建可选雷达交接、模型阶段路由及预算配置、现有突发专题表单。旧服务兼容模式只读素材和复核链接，不展示新的推荐、关注或角色评分。
