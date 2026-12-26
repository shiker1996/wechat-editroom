# API 接口文档

## 贴文候选与草稿

- `GET /api/batches/:id/candidates?track=micro_post` 读取贴文候选；列表摘要只为贴文携带 `angle/thesis`（文章摘要不加载详情字段），并带 `track_score/track_pool_role/track_status` 供统一卡片展示。
- `GET /api/candidates/:id/micro-post` 读取草稿，未生成时返回 null。
- `PUT /api/candidates/:id/micro-post` 保存 title、body、tags，修改后重置审稿状态。
- `POST /api/candidates/:id/micro-post/generate` 使用已抓取来源调用工作台模型生成草稿。可传 provider。
- `POST /api/candidates/:id/micro-post/review` 调用工作台模型审稿。可传 provider。
- 抓取来源使用 `POST /api/candidates/:id/source`。生成和审稿需要有效来源正文。

详见 [贴文流程契约](docs/workflows/micro-post.md)。


## 本地安全会话

- `POST /api/models/connections/:param/test` 测试指定模型连接，返回连接探测结果。

- `GET /api/security/session`：建立当前进程内的本地会话并返回随机 CSRF token。
- `POST /api/security/confirmation`：在 CSRF 校验通过后签发 60 秒、一次性、绑定操作类型的敏感操作确认 token。
- `GET /api/appearance-theme`：读取当前工作区持久化的外观主题标识，返回 `{ "theme": "office|harbor|dark", "persisted": true|false }`；未设置或值无效时回退到 `office`。
- `PUT /api/appearance-theme`：持久化外观主题标识，请求正文为 `{ "theme": "office|harbor|dark" }`，成功返回 `{ "theme", "persisted": true }`，无效主题返回 `400 APPEARANCE_THEME_INVALID`。
- `GET /api/radar/items` 查询热点雷达。mode 为 recommend（仅当前有效、创作价值≥60且分类明确的推荐子集）、hot（72 小时热榜）、rising（72 小时升温最快）、events（7 天事件全景）、following（我的关注）、latest（最近 24 小时发现）、all 或 basket；可按 category 过滤事件分类，events 等分组视图还支持 `dimension=who|what|where` 与 `value` 过滤主体/动作场合分组。存在事件卡目录后，recommend/hot/rising/events 榜单只返回事件卡就绪的事件，并带 `cardOnly=true`、`totalCarded`；分类计数、维度与分页总数只统计这些事件。`mode=recommend` 额外只保留当前有效、创作价值≥`recommendMinScore`（60）且分类可归属到账号编辑分类的事件，低分与未分类事件仍可从 hot/latest/events 查询；此时 `categories/categoryFacets` 仅统计推荐子集并省略计数为 0 的分类和“未分类”，顶层 `recommendedCount` 给出未按分类筛选前的推荐事件数，`valueCount` 仍表示当前有效已评价值数。`mode=events` 传 `grouped=1&groupBy=who|what|where` 时额外返回 `grouped:{dimension,groups:[{value,count,events}],otherEvents,taggedCount,groupedEventCount}`，用于按维度分组的时间线；仍保留原分页 `items`。page 从 0 开始，每页 50 条。事件附带 `value`（独立创作价值）、`valueStale`、`score`（独立热度）、`suggestion`（编辑建议）、`followed`、`newItems`、`topics`、`linkedBatches`，以及近期目录生成的 `tags`（分类/地区/风险/主体/动作/场合）、`eventCard`（仅最近事件，含 `revision`、`updatedAt`、`evidenceItemCount` 的版本化卡片）和稳定身份 `canonicalId`；顶层返回 `categories`、`categoryFacets`、`dimensions`、`catalog` 计数（`tagLimit` 与 `cardLimit` 同为共享范围上限 100，标签与事件卡使用同一批事件）。素材附带来源角色。顶层 `queue` 返回推理队列状态，`ai.usage` 只反映最近窗口实际调用次数。
- `GET /api/radar/sources` 读取雷达采集设置所需的全部内置与外部采集源状态：包含停用来源、可抓取性、模式（`manual/auto/heat/push`）、来源角色（`fact/heat/opinion/mixed`）、最近一次采集结果与下次到期时间；供「采集源管理」列表的行内雷达设置使用。默认折叠，展开可查看下次采集、最近结果和完整地址。
- `GET /api/radar/queue` 读取持久化推理队列：`running`、`queued`、`last`、`counts` 与 `active`。消费者自动执行归组和创作价值评估，不设模型调用次数预算；任务有退避重试，服务启动时恢复中断任务。
- `POST /api/radar/ingest` 使用下方外部采集相同的鉴权和条目格式，省略 batchId，每条必须有 HTTP(S) 链接。可在顶层传 `role` 作为该来源默认角色，在单条传 `role` 覆盖；值为 `fact|heat|opinion|mixed`。202 返回 added、duplicates、queue；采集只写入素材并生产 `analyze` 任务，模型调用由后台消费者执行。
- `POST /api/radar/enrich` 接收 `{eventId}`，仅补指定雷达事件。传入 `{eventId:[...]}` 批量时默认最多 9 个事件、并发 3 个（`radarEnrich.maxBulkEvents/maxConcurrentEvents`），返回逐事件 `results` 和合计 `cards`；返回 `attempted/fetched/reused/cached/failed/limited` 和 `cards`。正文抓取走现有 `fetchUrlContent` URL 抓取能力链（`sourceFetch` 与 URL 抓取插件配置决定 RSS/GitHub/Python/Firecrawl 路由，含工具执行审计）。抓取预算由 `radarEnrich.perEventFetchLimit`（默认 0 不限制；N 为每次点击每事件最多尝试 N 个链接）、`dailyFetchLimit`（默认 0 不限制；N 为每 UTC 日全站尝试 N 次）、`failureCooldownMs`（默认 3600000，0 不冷却）控制；事件卡使用现有模型。
- `POST /api/radar/analyze` 入队一次归组任务，立即返回 202 与 `{ queued: true, deduplicated, job, queue }`。等待中的同类任务会合并；已有归组运行时再次收到新素材会保留一条后续任务。实际归组复用逐条事实及候选关系缓存，结果见队列最近任务。
- `POST /api/radar/evaluate` 入队一次创作价值评估任务，立即返回 202；自动消费者每次最多新评 120 个事件，尚有候选时自动续批，返回摘要保存在任务 `result`。该接口不会同步等待模型。
- `POST /api/radar/pick` 使用 {id, picked} 设置单条素材的选题篮状态，picked 为布尔值。
- `POST /api/radar/event-pick` 使用 {eventId, picked} 一次选择或移出事件当前全部素材。选入时复用已有选题，缺少时调用工作台模型拆解；返回 topicCount，失败时返回 topicError 并保留素材选择。
- `POST /api/radar/item-role` 使用 {id, role} 覆盖单条素材角色，role 为 `fact|heat|opinion|mixed`，空字符串恢复跟随来源。
- `POST /api/radar/topics` 使用 {eventId} 按账号定位将事件拆为 1–3 个持久化创作选题；返回 `{ eventId, topics }`，重复调用保留已采用选题。
- `POST /api/radar/topic-select` 使用 {id, selected} 采用或取消采用一个选题；采用时把该选题对应事件的素材加入选题篮。
- `POST /api/radar/feedback` 使用 {eventId, verdict, reason?} 记录编辑偏好；verdict 为 `useful`、`not_interested` 或 `clear`。反馈会即时微调推荐顺序并自动入队重评，不修改原始创作价值。
- `POST /api/radar/creative-note` 使用 {eventId, content} 保存事件创作批注。文本上限 4000 字，空文本删除批注。创建记录时保存批注快照，供选题研判使用。
- `POST /api/radar/follow` 使用 {eventId, follow} 关注或取消关注事件；关注时记录当前素材作为已看基线。
- `POST /api/radar/follow-seen` 使用 {eventId} 将关注事件当前全部素材标为已看，清除新进展提示。
- `POST /api/radar/configure` 使用 `{ key, mode?, role?, minutes? }` 设置来源。mode 为 `auto|heat|manual|push`；auto/heat 默认使用按近七天新增产出每日调整的自适应频率，同时传 auto/heat 模式与 `minutes: 0` 可启用自适应，传正数（5、15、30、60、120、180、240）可固定间隔。仅传 `{key, minutes}` 的旧调用中，0 切换为手动，正数切换为自动发现。role 为 `fact|heat|opinion|mixed`；修改 role 会自动入队重评，只改模式或间隔不会。
- `POST /api/radar/refresh` 使用 {key} 立即刷新指定可抓取来源，返回 added、duplicates 及该次运行记录；产生的新素材会自动入队归组和评估。雷达列表的 sources 包含全部采集源及其 enabled/fetchable 状态：已启用的内置采集源可刷新，停用来源只展示，外部推送来源不可主动抓取。key 从该列表获取。详见[热点雷达](docs/workflows/radar.md)。
- `POST /api/ingest/items`：外部采集入口。请求头使用 `Authorization: Bearer <token>`；token 从 `collection.ingestToken` 或环境变量 `WORKBENCH_INGEST_TOKEN` 配置。JSON 正文为 `{ "batchId", "channel": "x|wechat", "sourceId", "sourceName?", "items": [{ "title", "url?", "summary?", "author?", "publishedAt?", "externalId?", "raw?" }] }`，`items` 每次 1–50 条，重复 URL/标题会在本创作记录内去重。成功返回 `202`，包含 `accepted`、`duplicates`、`batchId`、`channel`、`sourceKey`、`sourceName` 和 `sourceRunId`；无效 token 返回 `401`，未配置 token 返回 `503`，创作记录或条目无效返回 `400`。
- `GET /api/system/log-governance`：读取模型调用和工具审计的留存配置。
- `PUT /api/system/log-governance`：保存留存配置；可附带 `cleanup:true` 立即清理过期记录并将其压缩归档到 `data/audit-archive/`（需管理员确认）。字段为 `modelCallsLimit`、`modelCallsDays`、`toolExecutionsDays`、`archiveEnabled`。
- `POST /api/system/account-context/assist`：根据账号名称、简介、当前画像草案和对话历史执行一轮画像助手对话，返回回复及更新后的草案。
- `POST /api/system/account-context/assist/stream`：画像助手 NDJSON 流；按事件返回思考片段、工具调用生命周期、回复增量及最终草案。请求字段与非流式接口相同。

> 当前版本：0.5.x。本文是本地 REST/NDJSON 接口的完整路由参考，并由 `test/api-docs-routes.test.mjs` 与代码双向校验。面向用户的操作流程见 [详细使用手册](./docs/user-guide.md)，扩展契约见 [插件开发指南](./docs/plugin-development.md)。

## 能力依赖图（只读）

- `GET /api/system/capability-graph`：返回技能、编码功能、采集源、能力和实现组成的统一依赖图，以及各能力的 `ready / degraded / blocked / unused` 状态；`summary` 汇总消费者、能力、按插件去重的实现，以及 `ready / degraded / blocked / unused / unregistered` 数量；`consumerStates` 给出每条消费者—能力关系的可用性、原因码（`CONSUMER_NOT_DECLARED` / `ADAPTER_MISSING` / `ADAPTER_DEGRADED` / `SKILL_NOT_ALLOWED` / `NO_ENABLED_IMPLEMENTATION` / `IMPLEMENTATION_UNHEALTHY`）与候选实现。
- `GET /api/system/capability-consumers`：返回全部消费者的清单及可用/降级/阻断关系统计（Agent / 技能 / 流水线功能 / 采集源四类；页面按类型分组，Agent 归属的运行时技能不单列，未声明能力依赖的技能不产生消费关系）；feature 消费者携带 `purpose` 用途说明。
- `GET /api/system/capability-consumers/:consumerId`：返回单个消费者的完整能力链路（声明、适配、技能授权、实现状态、不可用原因、已知缺口），只读且不含本地路径、allowedRoots 或凭据。技能消费者的 `runtimeSkillIds` 视为其自身，`skillAuthorizations` 返回自身的授权描述（editable/locked/whitelist/version）；feature 消费者的 `skillAuthorizations` 恒为空数组（无授权开关），详情顶层携带 `purpose` 用途说明，各行携带 `requirement`/`failurePolicy`/`triggerPolicy`/`resultPolicy`。
- `GET /api/system/conversation-agent-runs?limit=100`：返回三类对话 Agent 的统一运行历史、关联工具调用，以及按入口和能力聚合的成功率、失败数和平均耗时；`estimatedCost` 在供应商未提供可审计费用时为 `null`。
- `GET /api/system/conversation-agent-runs/:runId/trace?afterSequence=0&limit=500`：只读返回单次 Agent Run 的运行快照、持久化事件、步骤、模型调用、工具调用、Tool Audit、最近 checkpoint 和是否可恢复；Run、Model Audit、Tool Call 与 Tool Audit 共享 `rootRunId/workflowRunId/stageId` 关联字段，`afterSequence` 用于增量读取事件。
- `POST /api/system/conversation-agent-runs/:runId/cancel`：取消当前仍在执行的 Agent Run；服务端通过活动运行控制器中止模型/工具信号，并将 Run 收束为 `aborted`。
- `POST /api/system/skills/:id/test-run`：以 `test run` Scope 执行技能契约和必需能力前置检查，记录临时 Run/Trace；不改变生产配置、不授予未声明能力、不写入正式产物。
- `POST /api/system/capabilities/:id/test`：对单项能力的登记状态和实现健康状态执行受控检查，不写入业务产物。
- `GET /api/runs/:rootRunId` 或 `GET /api/system/runs/:rootRunId`：按根 Run 聚合 Workflow、Stage、Agent Run、事件、模型调用、工具调用和 checkpoint。
- `GET /api/system/runs/:rootRunId/trace`：按系统路由别名返回同一份根 Run Trace。
- `GET /api/runs/:rootRunId/events`、`/stages`、`/model-calls`、`/tool-calls`、`/artifacts`：按需读取根 Run 的单类 Trace 子资源；`/system/runs/:rootRunId/<resource>` 提供兼容别名。
- `GET /api/runs/:rootRunId/metrics`：返回运行成功率、耗时、模型 token/延迟、工具成功率和阶段摘要。
- `GET /api/runs/:rootRunId/input`：读取根 Run 已记录的业务输入；返回按配置截断后的 Run/Stage 输入预览，以及由现有任务文件生成的只读索引，不暴露本地文件路径。系统路由也提供同路径的兼容别名。
- `GET /api/runs/:rootRunId/stages/:stageId/input`：只读取指定阶段的输入预览，并返回可匹配的模型调用编号、模型和 Token 元数据；系统路由也提供兼容别名。
- `GET /api/runs/:rootRunId/input/download?stageId=...&attempt=...`：下载已记录输入的完整脱敏 JSON；可选 `stageId`、`attempt` 参数用于限定阶段和尝试次数，系统路由也提供兼容别名。
- `GET /api/runs/:rootRunId/replay`：生成脱敏的固定模型响应、工具结果摘要和 Skill Snapshot 引用，可用于离线回放；外部副作用不会被标记为可重放。
- `POST /api/runs/compare`：正文 `{ "rootRunIds": ["left", "right"] }`，比较两次运行的输出 hash、耗时、token、模型/工具调用和成功率差异。
- `POST /api/system/runs/compare`：比较接口的系统路由别名，正文与返回结构同上。
- `POST /api/runs/:rootRunId/cancel`：取消根 Run 下仍在执行的 Agent Run。
- `POST /api/runs/:rootRunId/resume`：恢复前重新校验 checkpoint、能力和快照；实际恢复需由原业务入口补齐输入上下文。
- `POST /api/runs/:rootRunId/retry`：重试前重新校验失败阶段、能力和快照；实际重试需由原业务入口提交。
- 三个对话恢复接口（编辑会、教程/经验、自定义图文）的请求体均可带 `resumeFrom`；服务端从该 Run 的最新可恢复 checkpoint 启动新 Run，并继承原 `generationSnapshotId` 与运行关联。
- `GET /api/system/tools/:id/status-impact`：模拟停用普通工具后的能力阻断、降级和剩余候选。
- `GET /api/system/collectors/:id/status-impact`：模拟停用采集器后的采集源影响。

阶段 1 的影响接口只读，不会修改工具状态。

停用或卸载工具时，客户端必须先读取对应 `status-impact`，确认 `canDisable=true` 后将返回的 `impactVersion` 放入状态修改请求。服务端会重新计算影响：版本过期返回 `409 requiresImpactConfirmation`；断开必需能力返回 `409 blocked`。停用仅影响新任务，历史记录继续保留。

- `GET /api/system/tool-invocations/:resolutionId`：按尝试顺序返回一次能力调用的首选实现、失败原因、兜底来源和最终实现。
- `PUT /api/system/capability-routes/:capability`：设置统一能力首选实现，正文为 `{ "preferredImplementationId": "plugin-id" }`；传空值表示恢复自动选择。能力未登记（`registered:false`）时拒绝设置首选，返回 `400 CAPABILITY_NOT_REGISTERED`。
- `POST /api/system/capability-catalog`：能力目录草案确认入库（需管理员确认），正文为 `{ "entries": [{ "id", "name", "description", "category" }] }`；逐条校验 ID 格式与必填字段，已登记条目返回 `400`。目录外能力的实现允许存在（调试期宽容），但任何启用路径（内置/第三方/远程工具与采集器）都会被拒绝并返回 `400 CAPABILITY_NOT_REGISTERED`，必须先经本接口或手工补目录条目。

## 概览

| 页面（视图） | 加载模块 |
|---|---|
| 今日值班 | `public/src/views/dashboard.js` |
| 每日创作记录 | `public/src/views/batches.js`、`batch-drawer.js` |
| 选题总览（文章选题池 + 图文选题池） | `public/src/views/topic-overview.js`、`topics.js` |
| 编辑室 | `public/src/views/editorial.js` |
| 文章编辑器 | `public/src/views/editor.js` |
| 排版预览 | `public/src/views/preview.js` |
| 图文编辑室 | `public/src/views/social-editor.js` |
| 自主写作 | `public/src/views/tutorial.js` |
| 每日早报 | `public/src/views/daily.js` |
| 热点档案 | `public/src/views/hotspots.js` |
| 产物柜 | `public/src/views/artifacts.js` |
| 设置与采集 | `public/src/views/system.js` |
| 技能与插件 | `public/src/views/skills.js` |
| 订阅源 | `public/src/views/subscriptions.js` |
| 日志 | `public/src/views/logs.js` |
| 内容日历 | `public/src/views/calendar.js` |

---

## 调用约定与安全边界

- 默认地址为 `http://127.0.0.1:4317`，所有接口均位于 `/api` 下；服务只监听回环地址。
- 普通 JSON 请求使用 `Content-Type: application/json`。流式策划与编辑会接口返回 `application/x-ndjson`，每行一个 `{ type, ... }` 事件。
- 创建资源通常返回 `201`，启动后台任务通常返回 `202`；输入错误返回 `400`，资源不存在返回 `404`，状态或依赖冲突返回 `409`。
- 后台任务启动响应包含任务 ID；用 `GET /api/jobs/:id` 轮询。服务重启后逐行内存日志不会恢复，但数据库中的运行审计仍可通过 `GET /api/jobs` 查询。
- 本 API 面向本机单用户工作台，没有通用登录、会话或公网鉴权。插件安装和备份恢复使用专用确认头，只是防误操作门禁，不是多用户授权机制。
- 路径参数中的创作记录 ID、技能 ID、插件 ID 和文件名应 URL 编码。文档中的 `:id` 为路径占位符。

---

## 可复制调用示例

以下示例假设服务运行在默认地址 `http://127.0.0.1:4317`。curl 示例在 Windows PowerShell 中请使用 `curl.exe`（`curl` 是 `Invoke-WebRequest` 的别名）。

### NDJSON 流（编辑会 / 策划流式接口）

流式接口返回 `application/x-ndjson`，每行一个 `{ "type": ... }` 事件：`delta` 为增量文本，`done` 携带最终结果，`error` 表示失败。

```bash
curl.exe -N -X POST http://127.0.0.1:4317/api/candidates/1/ai/editorial/stream ^
  -H "Content-Type: application/json" ^
  -d "{\"answer\": \"这个选题可以写，重点放在影响面\"}"
```

输出示例（逐行到达）：

```ndjson
{"type":"delta","text":"可以写。"}
{"type":"delta","text":"建议从影响面切入……"}
{"type":"done","data":{"summary":"..."}}
```

PowerShell 原生读取流（`Invoke-RestMethod` 会等全部响应，不适合流式）：

```powershell
$req = [System.Net.Http.HttpRequestMessage]::new('Post', 'http://127.0.0.1:4317/api/candidates/1/ai/editorial/stream')
$req.Content = [System.Net.Http.StringContent]::new('{"answer":"可以写"}', [Text.Encoding]::UTF8, 'application/json')
$client = [System.Net.Http.HttpClient]::new()
$resp = $client.SendAsync($req, 'ResponseHeadersRead').Result
$reader = [System.IO.StreamReader]::new($resp.Content.ReadAsStreamAsync().Result)
while (($line = $reader.ReadLine()) -ne $null) { Write-Host $line }
```

### 后台任务（启动 → 轮询）

启动后台任务返回 `202` 与任务 ID，用 `GET /api/jobs/:id` 轮询状态：

```bash
# 启动成稿任务（202）
curl.exe -X POST http://127.0.0.1:4317/api/candidates/1/ai/article ^
  -H "Content-Type: application/json" -d "{}"
# => {"id":"<jobId>","type":"article","status":"running",...}

# 轮询单个任务
curl.exe http://127.0.0.1:4317/api/jobs/<jobId>

# 最近任务列表（服务重启后数据库审计仍可查）
curl.exe "http://127.0.0.1:4317/api/jobs?limit=10"
```

```powershell
$job = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:4317/api/candidates/1/ai/article' -ContentType 'application/json' -Body '{}'
Invoke-RestMethod -Uri "http://127.0.0.1:4317/api/jobs/$($job.id)"
```

### 错误响应

错误统一为 `{ "error": "<人类可读原因>" }`，状态码遵循上文约定：

```bash
curl.exe -X POST http://127.0.0.1:4317/api/candidates/999999/ai/article -H "Content-Type: application/json" -d "{}"
# HTTP 404
# {"error":"候选不存在"}
```

### 确认头（防误操作门禁，非鉴权）

变更类管理路由必须带确认头，否则返回错误。技能 / 插件变更用 `x-admin-confirm: TRUSTED-LOCAL-PLUGIN`：

```bash
# 卸载一个已安装技能
curl.exe -X DELETE http://127.0.0.1:4317/api/system/skills/<skillId> ^
  -H "x-admin-confirm: TRUSTED-LOCAL-PLUGIN"
```

备份恢复用 `x-restore-confirm: RESTORE`（恢复前服务端自动保存快照）：

```bash
curl.exe -X POST http://127.0.0.1:4317/api/system/backup/restore ^
  -H "Content-Type: application/json" -H "x-restore-confirm: RESTORE" ^
  -d "{\"file\": \"backup-2026-07-31.zip\"}"
```

> OpenAPI 决策（2026-07-31）：不生成 OpenAPI。路由表以手写本文档为准，`test/api-docs-routes.test.mjs` 在 CI 中双向校验代码路由与文档条目，漂移会直接拦截；引入 OpenAPI 生成器会增加一套需要同步的 schema 维护成本，对本机单用户 API 收益有限。

---

## 创作管理

### GET /api/overview
首页概览数据（创作记录总数、热点总数、产物总数、最新创作记录、来源健康）
→ 今日值班

### GET /api/batches
创作记录列表。默认排除 `batch_type='daily'` 的新版每日早报容器（兼容调用）；传 `includeDaily=1` 时在 `limit` 个创作记录之外附带全部新版每日早报容器，用于 `batch-switcher` 与创作管理按创建时间倒序合并展示（选项带「创作记录 / 每日早报」类型前缀，不占创作记录名额）。创作管理把创作记录与新版每日早报合并按时间倒序展示，每日早报行可点击进入每日早报页；历史早报继续挂在原普通创作记录下，不做迁移。
→ 创作管理、全局创作记录切换器

### POST /api/batches
创建新创作记录 { date, title, note }。保留给外部 Agent / 自动化兼容；界面上的创作记录统一从热点雷达创建，不再提供新建创作记录弹窗。
→ API / 自动化调用

### POST /api/batches/curated

创建时缺少选题的事件会自动调用工作台模型拆解，失败信息写入 `radar_selection.topicWarnings`。默认按项目与事件分流，单个 GitHub 仓库及明确介绍该仓库的报道进入工具图文，其他事件进入事件图文和待研判文章池。雷达创作不接受 `outputKind`，分流由系统决定。工具继续核验仓库，文章继续执行事实与资格门禁。
创建创作记录（仍是 `regular` 创作记录，`curation_mode="radar"`）并从热点雷达导入选题。请求体 `{ date?, title?, note?, radarLink }`；`note` 是用户填写的跨事件整体创作意图，服务端另存为 `user_creative_intent`（并保留同值的 `note` 兼容旧客户端）；系统自动生成的导入说明单独存为 `selection_context`，不混入用户意图。`radarLink` 形如 `{ eventIds?, itemIds?, topicIds? }` 或 JSON 字符串：`eventIds` 导入整事件素材（支持多个事件 ID，顺序保留；雷达「快捷创作」前 5/10/15 即按榜单顺序传多个 `eventIds`），`itemIds` 导入选题篮中指定素材，`topicIds` 仅导入该选题的 `item_ids`。服务端把素材登记为创作记录热点（来源键 `radar:<itemId>`），把选题标题/命题/角度与雷达事件标题写入 `selection_context`，事件创作批注只保留在所选素材快照中，并写入 `radar_event_links`；重复素材幂等跳过。返回创作记录详情及 `radar_selection` 导入计数。后续由常规 `ai/auto` 或 `ai/tag → ai/event-cards → ai/research` 流程执行语义打标、事件卡与全量讨论式深研；所有指定事件进入深研，不经过采集、轻量初筛或 Top-K 名额。
→ 热点雷达（事件/选题「加入创作记录」、选题篮「建立创作记录」）

### POST /api/batches/:id/radar-selection
向尚未开始研判的现有创作记录追加雷达选题：请求体 `{ radarLink, note? }`，规则同 `POST /api/batches/curated`；新 `note` 只去重追加到 `user_creative_intent`，新导入说明只去重追加到 `selection_context`。只接受 `batch_type=regular` 且 `curation_mode=radar` 的草稿或尚无候选的记录；已有其他候选返回 409，突发专题或普通采集创作记录返回 400。重复导入按来源键幂等并跳过已有导入说明块；升级前未拆分的旧备注不冒充纯用户意图。
→ 热点雷达（加入创作记录表单选择已有创作记录）

### POST /api/batches/breaking
创建突发创作记录。请求体可包含 `{ date, title, note, urls, requestedTracks, radarLink }`；`urls` 可为数组或换行文本，`requestedTracks` 缺省为 `["article"]`，可取 `article`、`social_cards`（事件型社交图文）、`tool_cards`（GitHub 工具图文，要求首个素材链接是 `https://github.com/owner/repo`，且不能与 `social_cards` 同时选择）。前端「突发快评 / 图文」表单只提供 `social_cards` 与 `tool_cards`；`article` 保留给既有突发创作记录与 API 兼容，新的深度文章入口为创作记录。`radarLink` 可选，形如 `{ eventIds, itemIds }` 或 JSON 字符串，用于把创作档案关联回雷达事件；删除创作记录会移除关联，但不会删除雷达素材。突发创作记录与普通每日创作记录隔离。
→ 突发任务

### GET /api/batches/:id
单创作记录详情（含热点列表、来源记录、产物、AI 运行状态）；有研判产物的记录附带只读 `research_flow`：`summary` 汇总事件/候选/已评分/入池数量，`events[]` 按事件关联每个候选的主线（`kind`、`origin`）、表达形式、证据复核、评分与最终入池结果及拒绝原因。该字段只读取已落盘产物并返回精简摘要，不包含评分原始分项或模型调用原文。
→ 每日创作记录（抽屉面板）

### PATCH /api/batches/:id
更新创作记录 { title, status, stage, note, lifecycleStatus: active|completed|archived }（归档是可恢复的删除）
→ 每日创作记录

### GET /api/batches/:id/delete-impact
彻底删除前的影响范围预览 { batch, counts: { hotspots, candidates, documents, sourceRuns, subscriptionRuns, modelCalls, aiRuns, artifacts }, directories: [{ kind, dir, exists, files, bytes, skipped }] }；与其他创作记录共享的遗留目录标记 skipped
→ 每日创作记录（抽屉面板 · 已归档创作记录）

### DELETE /api/batches/:id
彻底删除已归档创作记录：级联删除子表记录（审计类表脱钩保留）并清理产物目录，不可恢复。仅 `archived` 创作记录可删（否则 409）；需要请求头 `x-admin-confirm: DELETE-BATCH`
→ 每日创作记录（抽屉面板 · 已归档创作记录）

---

## 采集

### POST /api/batches/:id/collect
启动采集 { sources: ['reddit','rsshub'], maxAgeHours?: 24|48|72|120|168 }
传入 maxAgeHours 时持久化为创作记录时间窗口，采集过滤与事件研判新鲜度共用；缺省保持创作记录原值或全局默认 168
→ 每日创作记录（抽屉面板）

---

## 打标与研判

### POST /api/batches/:id/ai/tag
语义打标 { provider, force, background }
→ 每日创作记录（抽屉面板）

### POST /api/batches/:id/ai/research
热点研判（聚类、8+2 预选、脑暴）
→ 每日创作记录（抽屉面板）

### POST /api/batches/:id/ai/auto
启动采集后的自动流水线，按当前状态继续打标、事件卡和研判。
→ 每日创作记录

### POST /api/batches/:id/ai/event-cards
为本创作记录补生成或重建事件事实卡。

### POST /api/batches/:id/pipeline-failures/:failureId/retry

只重试指定失败对象。采集按原 `subscription_run` 的单个来源执行，打标按单个热点执行，事件卡按单个 `event_id` 执行，研判阶段错误整体重跑研判；成功后失败记录自动转为 `resolved`，失败时回到 `open` 并更新原因。

### POST /api/batches/:id/pipeline-failures/:failureId/skip

将可安全隔离的失败对象标为已跳过。采集源只影响当前创作记录；打标热点退出研究范围；事件卡对应事件退出本创作记录研判。创作记录级研判错误不能跳过。

### POST /api/batches/:id/pipeline-failures/:failureId/reopen

把 `skipped` 或 `resolved` 记录恢复为 `open`；打标热点同步恢复研究资格，事件重新进入事件卡与研判范围。
→ 每日创作记录

### GET /api/batches/:id/overview
热点全景数据（事件聚类、热词）
→ 热点全景

### GET /api/batches/:id/event-heat-ranking
稳定事件热榜（新鲜度、事实增量、来源扩散、传播动量、国内相关度、证据完整度与历史衰减）。同一稳定事件只占一个排名位，维度组不参与排名。
→ 热点全景

### GET /api/event-resolution-metrics?days=7
读取最近窗口的事件归并运营指标：人工校正率、重复事件率、跨创作记录重复入池率，以及按创作记录的合并/拆分/待复核明细。
→ 热点全景、运营校准

### GET /api/topic-score-metrics?days=7
读取选题评分新旧公式双跑指标：成稿线入池变化、排名变化、平均分差，以及高 T/低 A、低 T/高 A、重复事件和读者利益缺失样本；仅用于运营校准，不自动调整权重。
→ 选题池、运营校准

### GET /api/batches/:id/event-resolution-review
读取本创作记录事件归并差异（待复核合并、拆分、误报候选）和已记录的人工校正决定；只读，不改变自动归并结果。
→ 热点全景

### POST /api/batches/:id/event-resolution-decisions
记录人工校正 `{ decisionType: merge|split|misreport, eventId?, targetEventId?, hotspotIds?, reason?, actor?, metadata? }`，作为后续规则校准的审计依据。
→ 热点全景

### DELETE /api/batches/:id/event-resolution-decisions/:decisionId
撤销一条人工校正记录（软撤销，保留审计历史）。
→ 热点全景

### GET /api/batches/:id/ranking
文章池的研判排名与预选结果。`score` 是热点初筛分，不是文章最终 F 分；`inPool` 和 `eliminationReason` 仅表示文章赛道，`inPoolByTrack`、`selection` 提供文章/图文两条赛道的当前入池状态与最后阶段原因。

### GET /api/batches/:id/social-ranking
图文池的独立排名、GitHub 项目发现结果与历史覆盖信息。`inPool` 仅表示图文赛道状态，并附带两条赛道摘要。

### GET /api/batches/:id/selection-trace
按采集热点返回文章、图文赛道的逐阶段状态和原因。可选查询参数：`track=all|article|social_cards`（默认 `all`）、`hotspotId` 或逗号分隔的 `hotspotIds`、`limit`（默认 30，最大 500）。阶段状态包含 `passed`、`blocked`、`not_selected`、`not_reached`、`not_applicable` 等；未执行阶段和实际筛选淘汰会分别说明。纯 GitHub 项目默认进入图文赛道，明确标记为 `direct_practical` 的第一梯队项目可额外进入文章深研范围，最终仍须通过时效、事实、编辑与文章入池门禁。

---

## 热点

### GET /api/hotspots
热点档案查询 ?q=&source=&date=。仅返回采集来源的热点素材；排除每日早报容器（`batch_type='daily'`）、手动补入（`manual`）与雷达创作选题导入（`radar-curated`），避免把早报/创作选题当成热点。
→ 热点档案

---

## 选题池

### GET /api/batches/:id/candidates
候选列表（含评分 pool_role, brief_status）。常规文章候选使用 v4 的 `event_value / research_value / article_value / competition_penalty / f_score`；突发专题文章候选不改写这些字段，额外附带 `breaking_score: { model: "breaking-article-v1", h, b, p, s, d, f }` 供选题池展示其独立文章适配拆解。
→ 选题池、编辑室、文章编辑器

### POST /api/batches/:id/candidates
加入候选 { hotspotIds: [...] }
→ 选题池

### POST /api/batches/:id/candidates/composite
创建综合选题 { hotspotIds, title, poolRole }
tracks 含 social_cards 时按素材类型 `material_type` 分流：`repository` → GitHub 项目图文，`event` → 事件图文（事实基座由事件卡+来源快照合成），`custom` → 自定义图文。文章榜单分为产品与技术动态、大厂与商业战略、职场与组织变化、开源项目与开发者生态、行业趋势与市场变化、政策与公共议题六类；GitHub 项目默认只进入独立项目发现/图文路线，不进入文章选题池。
→ 热点全景（事件卡片 → 创建综合选题）

### POST /api/batches/:id/custom-social-chat/stream
自定义图文对话式策划（NDJSON 流）{ provider, answer, draft, history }。固定使用显式只读 ToolCall，关闭 provider 隐式搜索，并返回 `assistant.delta`、`tool.requested`、`tool.running`、`tool.completed`、`tool.failed`、`agent.limit`；外部资料仅以带公开 URL 的【素材】写入表单，`done.data` 包含 `agentRunId` 与 `toolCalls`。
无状态：创建前没有候选记录，草稿与对话历史由前端每轮全量传入；AI 返回 { assistantReply, formUpdates, ready }，前端据此回填创建表单
→ 图文编辑室（创建自定义图文面板 · AI 策划助手）

### POST /api/batches/:id/custom-social-candidates
创建自定义图文候选 { content_type: tutorial|list|opinion, channel: wechat|xiaohongshu, topic, audience, scenario, thesis, points, steps, items, materialUrls, limitations, expected_pages }
要点按行解析，【体验】/【素材】/【建议】前缀标注来源等级；素材链接创建时抓取；轨道 output_mode 写入 wechat-custom-cards 或 xiaohongshu-custom-cards
→ 图文编辑室（创建自定义图文）

### POST /api/batches/:id/repository-candidates
手动添加仓库图文候选 { url: GitHub 仓库地址, channel: wechat|xiaohongshu }
URL 规范化为裸仓库地址（https://github.com/owner/repo）；经手工热点建立 social_cards 候选，轨道 output_mode 写入 wechat-tool-cards 或 xiaohongshu-tool-cards；后续仓库核验、故事板与生成走工具图文既有流程
→ 图文编辑室（添加仓库图文）

### GET /api/creation-entry-points/:entryPoint/social-card-stage-skills
查询图文故事板技能槽位。`entryPoint` 为 `social-tool`、`social-event` 或 `social-custom`；
`contentType` 查询参数使用 `repository`、`technology`、`trend`、`event` 或 `tutorial|list|opinion`。
命名说明：`social-custom` 是图文阶段管线的历史入口名，会话 Agent 层使用 `custom-social`，两者指同一自定义图文通道，
`server/platform/skills/entry-routing.mjs` 的别名机制双向兼容；新增代码应使用 `custom-social`，`social-custom` 仅为兼容保留（阶段 6 起弃用，不删除）。
返回默认实现、兼容候选、可用状态和不可用原因。

### POST /api/candidates/:id/ai/card-editorial
根据事实基座生成故事板，可传：

```json
{
  "provider": "",
  "stageSkills": {
    "storyboard": "skill-id"
  }
}
```

未显式选择时使用入口默认实现，并在默认不可用时按入口回退：

- `social-tool` → 按内容类型选择 `repository-card-storyboard` 或 `open-source-technology/trend-storyboard`
- `social-event` → `event-card-storyboard`
- `social-custom` → `custom-card-storyboard`

显式选择不兼容、未启用或缺少必需工具时返回错误。
实际技能、选择来源和完整阶段 Prompt 会冻结到 generation snapshot。

### GET /api/candidates/:id/similar-social
查询同仓库或同主题的历史图文覆盖记录。
→ 图文编辑室

### DELETE /api/candidates/:id/tracks/:track
只移除候选的指定轨道（`article` 或 `social_cards`）；候选没有其它轨道时一并删除候选。

### POST /api/candidates/:id/tracks
护栏路由：文章池与图文池使用独立评分，不支持候选跨池添加，统一返回 `409`。
→ 选题池

### DELETE /api/candidates/:id
移除候选
→ 选题池

---

## 突发任务

### POST /api/batches/:id/ai/breaking-analysis
启动突发事件专用分析任务，可选择模型服务商。

### GET /api/batches/:id/breaking-analysis
读取突发分析、来源、事实边界和当前路线。

### POST /api/batches/:id/breaking-materials
向突发任务补充材料 URL，`urls` 可为数组或换行文本；材料会进入后续突发分析的来源处理链。

### POST /api/batches/:id/breaking-analysis/route
确认后续路线与编辑决策 `{ tracks, confirmMicroReview? }`。`micro_post` 写贴文轨道，已评分但暂缓时须明确传入 `confirmMicroReview: true`，候选标为需核验。缺少评分时需重新研判。`article` 写文章轨道；`social_cards` 写事件图文（`wechat-event-cards`）；`tool_cards` 仅适用于 GitHub 仓库项目，写工具图文（`wechat-tool-cards`）并标记 `material_type=repository`、`content_class=github_project`，之后沿用仓库事实核验与工具图文故事板。工具图文与事件图文互斥。

---

## 编辑室

### GET /api/candidates/:id
候选详情（含 editorial, messages, source_document）。突发专题候选额外返回 `breaking_analysis`（已保存的事实基座、来源抓取、文章/图文双评分及来源审计），并由同一分析和 `hotspot_materials` 组装 `events`（事件卡 + 来源正文/抓取失败原因）与 `research_context`（已确认事实作为 verified 材料），供编辑室和“查看研判”使用；若 `confirmed_facts` 为空会按突发事实基座幂等预置，已有内容不覆盖。常规候选继续通过阶段 0 的 `research_context` 与 `events` 提供研判。
→ 编辑室

### PATCH /api/candidates/:id
更新候选 { angle, thesis }
→ 编辑室（表单保存）

### GET /api/candidates/:id/editorial
编辑决策数据
→ 编辑室

### PUT /api/candidates/:id/editorial
保存编辑决策 { confirmed_facts, author_opinions, ... }
→ 编辑室（表单保存）

### POST /api/candidates/:id/ai/editorial
编辑会 AI 调用（旧，非流式）{ provider, answer }
→ 编辑室（废弃，保留兼容）

### POST /api/candidates/:id/ai/editorial/stream
编辑会 NDJSON 对话流，返回 `assistant.delta`、`assistant.thinking`、`tool.requested`、`tool.running`、`tool.completed`、`tool.failed`、`agent.limit`、`done` 和 `error`。工具事件只公开能力名、原因、状态、摘要和公开来源，不返回完整参数、绝对路径或插件配置；`done.data` 附带 `agentRunId` 与 `toolCalls`。
编辑会 AI 流式调用 { provider, answer } → ndjson
→ 编辑室

### POST /api/candidates/:id/lock
锁定简报（写入 article-brief.md）。只校验当前已保存的编辑决策是否完整。确认成稿后，成稿链会重新生成事实基座并执行事实与证据门禁；编辑室预检只检查底稿、来源可用性和文章路线，不生成或复用事实基座。
→ 编辑室（确认简报）

### POST /api/candidates/:id/promote-article
人工将 GitHub 项目候选晋级文章路线。请求体：`{ reason, evidence: [{ claim, role, sourceId }] }`；必须提供编辑理由和至少一条可核验证据，晋级后仍需通过通用文章事实门禁。
→ 选题池（人工晋级）

### POST /api/candidates/:id/source
抓取候选原文 { force }
→ 编辑室

### GET /api/candidates/:id/similar
查询相似历史文章（基于 eventKey + 标题匹配）
→ 编辑室（历史覆盖提示）

### GET /api/candidates/:id/stage-skills
返回标题、审稿、自然化和 SEO 阶段的可用技能槽位。

---

## 成稿

### POST /api/candidates/:id/ai/draft
AI 起草（单步）{ provider, instructions, existingDraft }
→ 文章编辑器

### POST /api/candidates/:id/ai/article
锁定简报 → 事实基座 → 起草 → 可选自然化 → 审稿修订与事实门禁 → 可选 SEO 与变更复核 → 字数调整 → 标题锁定 → 发布检查。技能参数见[写作槽位契约](docs/workflows/writing-skill-slots.md)。
→ 文章编辑器

### POST /api/batches/:id/ai/typeset
排版 { provider, candidateId, mode, theme }
- `theme` 可选：`auto`、`magazine-warm`（暖纸杂志风）、`gossip-card`（卡片吃瓜风）、`tech-wire`（暗色终端）、`research-report`（财经印刷）、`career-essay`（书信手账）、`news-digest`（黑白快讯）。
- `auto` 按候选类别和文章形态选择主题；无法识别时回退 `magazine-warm`。
- 默认按当前模型与阶段路由创建新的运行快照；仅在显式传 `reuseSnapshot:true`（兼容旧参数 `useLatestSkill:false`）时复用该候选最近一次排版快照。
→ 排版预览

---

## 文档（编辑器）

### GET /api/batches/:id/documents
创作记录全部文档列表，?candidateId=&kind= 时按候选+类型查单篇
→ 文章编辑器（加载全部 / 加载草稿或终稿）

### PUT /api/batches/:id/documents
保存文档 { candidateId, kind, title, content, status }
→ 文章编辑器（保存按钮）

### GET /api/documents/:id/review-issues
读取终稿待修订问题明细，按标题、引用、事实、表达、发布合规和研判贴合度返回问题、修订建议及对应门禁产物；文档已保存为 finalized 时返回空问题列表。
→ 文章编辑器（发布前检查）

### POST /api/documents/:id/review
启动指定文稿的 AI 审核任务；返回 `202` 与排队任务信息。

### POST /api/documents/:id/review-confirm
确认当前已保存正文的审核状态，并将 `reviewState` 写为 `confirmed`；正文保存后会重新变为 `unverified`。

### GET /api/documents/:id/revisions
列出文档版本。

### GET /api/documents/:id/revisions/:version
读取指定版本。

### POST /api/documents/:id/revisions/:version/restore
把指定历史版本恢复为当前正文；恢复本身也会形成新版本。

---

## 配图

### GET /api/candidates/:id/images
返回当前正文的 `articleDesign`（含 tokens、schemeMarkdown、sourceHash、designHash），无有效方案时为 null。早报图片工作区也包含该字段。
配图工作区数据（占位列表、本地/CDN 状态）
→ 排版预览

### GET /api/candidates/:id/visual-design

读取终稿和当前视觉方案。正文变化时旧方案自动失效。

### POST /api/candidates/:id/visual-design

终稿确认后提交 designScheme（排版 tokens）和 schemeMarkdown（视觉方向说明）。服务端校验并保存；已有方案时须复用当前 tokens。这是外部配图规划和排版提交的前置步骤；未保存方案时调用这些外部接口会返回 409，内部流水线仍会按需补建。配图规划和排版提交使用同一方案；封面独立生成设计方案，不沿用文章视觉方案。

### POST /api/candidates/:id/images/plan
不传 placements 时返回终稿、文章视觉方案 articleDesign 和配图规划 Skill。提交 placements 前须先通过 `/api/candidates/:id/visual-design`（MCP：`jianzi_article_visual_design`）保存视觉方案；本接口只接收 placements，不再接受内联 designScheme 或 schemeMarkdown（传入返回 400）。缺少方案返回 409，已有本地或 CDN 图片时拒绝重规划。
→ 排版预览

### POST /api/candidates/:id/images/run

配图规划写入独立的 `09-FINAL.images.md`，终稿与审核记录保持不变。排版接口可传 `autoReview: true`，在排版前对缺失或过期的终稿审核执行一次复审。复验未通过时停止。工作台排版默认启用，外部 Agent 默认关闭。配图接口的 requirePlanned 模式沿用已提交的图位。
启动候选级文章配图流水线任务，正文可包含可选 `provider` 和 `replan`（默认 `true`）。没有已完成本地/CDN 图片时，会清除旧配图占位并重新规划；已有图片时保留现有占位，继续处理缺失项。可配图会先生成，待人工确认项不会阻塞其他图片。返回 Job，使用 `GET /api/jobs/:jobId` 查询进度与结果；再次启动会跳过同版图片并重试缺失项。无匹配方案时先请求 magazine-design；资料图规格、版式、比例或样式变化会触发重绘，人工图片与来源截图保留。
→ 配图预览

### POST /api/candidates/:id/images/:imageId
保存本地图片 { fileName, mimeType, base64 }
→ 排版预览

### PUT /api/candidates/:id/images/:imageId
只更新图片来源、版权状态、说明等元数据，不上传文件。

### GET /api/candidates/:id/images/:imageId/local
本地图片预览（返回图片文件）
→ 排版预览

### POST /api/candidates/:id/images/:imageId/cdn
上传到 CDN
→ 排版预览

### POST /api/candidates/:id/images/:imageId/generate
可生成占位（`IMG-DATA`，timeline / datacard）确定性生成本地 PNG；仅本地写入，上传仍需显式调用 `/cdn`
→ 排版预览（配图工作台「生成图片」）

### POST /api/candidates/:id/images/:imageId/create
统一创建文章配图本地图片。`mode` 支持 `auto`（从当前候选关联热点、已采集报道和补充来源中自动匹配并截图，无需 URL）、`capture`（指定公开网页截图，支持 `selector`、`fullPage`、`width`、`height`）、`timeline`、`datacard`、`diagram`（受限节点/连线机制示意图，可由多条已核验来源共同支撑）、`echarts`。结构化模式传入 `spec`，事实数据需由调用方核验；自动截图记录所选报道 URL、标题和匹配方式。若隔离浏览器遇到可识别的人机验证，会打开配图专用可见 Chrome 等待人工完成，最长约 85 秒。成功写入现有占位和 `image-assets.json`，不会自动上传 CDN。

### GET /api/batches/:id/daily/images
读取创作记录早报配图工作区。

### POST /api/batches/:id/daily/images/run

在配图工作台检查早报终稿审核状态后启动配图任务。请求可包含 `provider`、`replan` 和 `restartFromStart`。返回 202 Job，规划写入独立的 `03-FINAL.images.md`。

### POST /api/batches/:id/daily/images/:imageId
保存创作记录早报本地图片。

### POST /api/batches/:id/daily/images/:imageId/generate
根据早报配图占位中的结构化 generate 规格生成本地图片。

### GET /api/batches/:id/daily/images/:imageId/local
预览创作记录早报本地图片。

### POST /api/batches/:id/daily/images/:imageId/cdn
把创作记录早报图片上传到已配置 CDN。

### POST /api/batches/:id/visual-plan
根据文稿生成声明式视觉建议，返回建议、复杂度与可执行边界。

### POST /api/visual-preview
对选定视觉建议生成预览。

### POST /api/visual-decisions
保存编辑者对视觉建议的接受、拒绝和原因，供后续统计。

---

## 文章封面图

### POST /api/candidates/:id/cover/generate
生成 900×383 公众号封面图 `{ provider? }`。每次按文章内容生成并校验独立设计方案，再由 AI 生成 HTML/CSS 并截图；不调用文生图模型。缺少成稿终稿时返回 409。返回 202 AI 任务（type=cover-image）
→ 文章封面图

### GET /api/candidates/:id/cover
封面图状态 { exists, size?, modifiedAt?, title?, mode?, aiVisualFallback?, aiVisualError?, aiVisualHtmlAvailable? }；mode 为当前产物模式。

### GET /api/candidates/:id/cover/local
封面 PNG 预览（返回图片文件）
→ 文章封面图

### GET /api/candidates/:id/cover/ai-html
查看最近一次 AI 视觉封面的 HTML/CSS 源文件；仅当该次生成产出 AI 视觉封面 HTML 时可用。
→ 文章封面图

### POST /api/batches/:id/daily/cover/generate
生成创作记录早报的 900×383 封面图 `{ provider? }`。按早报内容生成并校验独立设计方案，再由 AI 生成 HTML/CSS 并截图；不调用文生图模型。终稿取创作记录级 daily-final 文档，产物落 articles/<创作记录>/daily/images/cover.png。缺少早报终稿时返回 409。返回 202 AI 任务（type=cover-image，candidateId=null）
→ 文章封面图

### GET /api/batches/:id/daily/cover
早报封面图状态 { exists, size?, modifiedAt?, title?, mode?, aiVisualFallback?, aiVisualError?, aiVisualHtmlAvailable? }。

### GET /api/batches/:id/daily/cover/local
早报封面 PNG 预览（返回图片文件）
→ 文章封面图

### GET /api/batches/:id/daily/cover/ai-html
查看最近一次 AI 视觉早报封面的 HTML/CSS 源文件；仅当该次生成产出 AI 视觉封面 HTML 时可用。
→ 文章封面图

---

## 图文故事板与交付

### GET /api/social/template-metrics
读取 Social 图文按模板包、主题和页面角色聚合的运行指标与容量校准建议。支持 `templatePackId`、`themeId`、`pageRole` 查询参数；容量偏差只建议调整 profile，只有发现未覆盖的结构原语时才建议评估 renderer 扩展。

### GET /api/candidates/:id/card-editorial
读取图文事实基座、门禁、渠道和当前故事板。

### PUT /api/candidates/:id/card-editorial
保存图文编辑决策与完整故事板。

### GET /api/candidates/:id/card-visual-paradigms
根据当前故事板读取可选视觉范式、推荐顺序和已保存的选择；故事板变化后，旧选择标记为过期。

### PUT /api/candidates/:id/card-visual-paradigm
保存用户选择的视觉范式。正文为 `{ "paradigmId": "目录中的范式 ID" }`；选择绑定当前故事板指纹，后续故事板变化会使选择失效。

### PUT /api/candidates/:id/card-pages/:page
只更新指定页的标题、正文和结构化内容块，不触发渲染。

### PUT /api/candidates/:id/card-pages/:page/layout
设置或清除指定页的版式 / 构图选择。

### POST /api/candidates/:id/card-pages/:page/ai
根据布局审计和完整事实基座，对指定故事板页执行 AI 扩写或缩写；只更新故事板，不直接重绘 PNG。

### POST /api/candidates/:id/card-channel
切换 `wechat` / `xiaohongshu` 渠道并持久化到候选轨道与编辑决策。

### POST /api/candidates/:id/repository/inspect
检查工具图文关联的 GitHub 仓库，生成或刷新仓库事实清单。

### POST /api/candidates/:id/card-lock
执行事实和编辑门禁，锁定图文故事板。

### POST /api/candidates/:id/ai/social-card
按已锁定故事板启动整组图文生成，产出文案、HTML、PNG、布局与交付报告。

### POST /api/candidates/:id/ai/social-card-beautify
按当前故事板和主题契约独立启动 AI 图文生成，先由程序生成仅包含主题变量、字体、画布尺寸、页面数量和页面插槽的最小页面壳，再由 AI 为每页输出完整页面内部布局并产出独立的 `ai-beautified.html`、逐页 PNG 和布局审计报告；不会读取或覆盖原始图文。

### POST /api/candidates/:id/ai/social-card-copy
单独生成或更新图文发布标题与配套文案，不生成图片；后续图片生成会复用已通过校验的文案。

## 外部 Agent 结果提交

外部 Agent 通过 MCP/CLI 完成模型生成后，可将结果提交到以下接口。工作台会校验输入并负责保存、确定性门禁、浏览器审计、截图和产物登记。所有写请求仍遵循本文件开头的本地会话与 CSRF 约定。

### POST /api/batches/:id/external/tags
提交本创作记录热点打标。items 为 1–200 项；每项需提供 id、分类、marketScope（仅“国内”或“国外”，全球/跨境事件归入“国外”）、riskLevel、relevanceReason、0–12 的 chinaRelevance、主体/动作 eventParts，以及处于定义范围内的 preScores。chinaRelevance 单独描述对国内用户的影响程度和传导依据，不由 marketScope 推断。可选提供 domesticSubject（国内厂商/国内监管/国内市场/无），仅作打标依据并存入热点 tags，不进入事件评分。热点必须属于该创作记录。

### GET /api/batches/:id/external/events
读取已打标且符合创作记录新鲜度条件的稳定事件聚类、关联热点、报道和已有事件卡。必须先完成热点打标。

### POST /api/batches/:id/external/event-cards
提交事件事实卡。`items` 必须覆盖当前创作记录全部稳定事件且不可重复；每项用 `event_id` 指定事件并提供 `conclusion`，可附 `background`、`confirmed_facts`、`source_increment`、`disagreements`、`timeline`、`unverified` 和 `angles`。保存至 `sources/event-cards.json` 并登记为产物。

### GET /api/batches/:id/external/research
读取已保存的外部 Agent 研判报告；尚未提交时返回 `exists: false`。

### POST /api/batches/:id/external/research
提交外部 Agent 的事件研判与选题。items 为 1–200 项；每项须引用稳定 eventId 和属于该事件的一个或多个 hotspotIds，并提供 thesis、reason；可附标题、角度、读者收益、风险、推荐轨道、H/B/J/竞争扣分，以及素材策略 `direct_practical` / `event_trigger` 和 M（0–100）。T、P 与国内关联值由工作台读取事件和账号配置后计算；缺失值处理遵循账号公式配置的 v4 规则。提交前必须有覆盖全部已打标稳定事件的事件事实卡。报告保存至 sources/external-research-report.json 并登记为产物，顶层包含 `formulaVersion=v4` 与实际生效的 `formulaConfig` 快照。

### POST /api/batches/:id/external/research-stage/prepare
外部 Agent 完成打标和事件卡后领取原研判流程的下一项模型任务；可传 `reset: true` 清除本创作记录外部阶段记录并重新开始。返回 `pending` 时包含任务 ID、消息和输出格式，返回 `completed` 时包含最终结果。

### POST /api/batches/:id/external/research-stage/submit
提交 `{ taskId, output }` 并继续研判；JSON 阶段提交对象，文本阶段提交字符串。相同结果重试返回当前状态；输入或阶段快照变化时返回冲突。

### POST /api/external/article/local-audit
提交 `{ article, factBase?, articleLength?: { min, max } }`，复用文章流程的本地结构、可指定可见字数范围和标题风险检查；未传 `articleLength` 时使用默认范围。返回结果不代表完成事实核验或模型审稿。

### POST /api/batches/:id/external/typeset
提交外部 Agent 生成的文章排版 HTML。请求需提供同创作记录的 `candidateId`、`html` 和 `designScheme`，候选必须已有文章终稿和通过 `jianzi_article_visual_design` 保存的视觉方案，且提交的 tokens 须与方案一致。工作台会拒绝脚本、外部样式资源或结构缺失的 HTML，再运行公众号 HTML 规范化与门禁；成功后保存并登记 `article.ai.html`。

### POST /api/candidates/:id/cover/external
提交外部 Agent 生成的封面 HTML。候选必须已有文章终稿；请求需提供 `html`，可附 `designScheme`。工作台验证封面 HTML 后渲染为 900×383 PNG，并登记 HTML、图片和交付报告。

### POST /api/candidates/:id/social-cards/external/audit
提交待审计的图文 HTML 进行浏览器布局审计。故事板须先锁定；请求提供 `html`，可用 `page` 只审计指定页。返回逐页问题和 `valid`，审计未通过时返回 HTTP 422。

### POST /api/candidates/:id/social-cards/external
提交外部 Agent 生成的最终图文。故事板须先锁定；请求提供 `html`、`copy`，可选 `publishTitle`（不超过 20 字）和 `designScheme`。工作台执行 HTML 安全、标题长度、文案和页数校验，再做浏览器布局审计、截图和交付门禁；通过后登记 AI 视觉 HTML、文案、PNG 和报告。

### GET /api/candidates/:id/social-cards
读取图文交付状态、图片清单、公众号发布标题（`publishTitle`）、文案、事实清单和报告。标题与文案在同一次文案生成调用中产出；`copy.txt` 以“公众号发布标题：”首行保存标题，独立文件为 `publish-title.txt`。

### POST /api/candidates/:id/social-cards/audit/approve
人工确认已完成审计的视觉阻断结果。须具备有效 HTML、文案和完整 PNG，原始问题和确认时间保留在交付报告中。

### POST /api/candidates/:id/social-cards/audit/repair-page
请求体为 `{"page": 1}`。修复指定页时带上该页已有的 AI 审稿建议，结合程序布局修复并重新审计。复测接受后更新该页 HTML 和 PNG，其他页保留。修复失败时保留原产物。

### GET /api/candidates/:id/social-cards/files/:path
返回图文工作区内的受控文件；`?download=1` 触发下载。

### GET /api/candidates/:id/social-cards/download
下载整组图文 ZIP。

---

## 产物柜

### GET /api/artifacts
产物列表 ?limit=&batch_id=
→ 产物柜

### POST /api/artifacts/reindex
重新扫描工作区，建立产物索引
→ 产物柜

### GET /api/article-artifacts
读取本地文章产物索引与扫描统计。支持 `?q=`、`?status=`、`?limit=`。
→ 发布中心文章索引

### POST /api/article-artifacts/reindex
扫描文章目录和配置的内容根目录，提取文章标题、日期、版本、URL、文档/计划/栏目/素材及证据资产关联。
→ 发布中心文章索引

### GET /api/artifacts/:id/content
产物内容预览（返回文件流）
→ 产物柜（点击卡片）

### GET /api/artifacts/:id/preview
返回适合当前产物类型的预览页或重定向。

### GET /api/artifacts/:id/:assetPath
读取 HTML 产物引用的相对图片等资产；服务端限制在已索引产物目录内。

---

## 内容日历

### GET /api/articles
已完结文章列表 ?week=&month=
→ 内容日历

### GET /api/articles/stats
文章统计（累计/本月/本周、按周分布、按类型分布）
→ 产物柜

### GET /api/calendar
返回文章、图文和主动写作计划合并后的内容日历数据；主动写作计划会附带复盘软推荐 `planning_recommendation`，包括建议目标、题材、标题结构和验证问题。

### GET /api/wechat/strategy
读取账号策略建议草案。至少有两个不同指标周期且每个周期至少关联 3 篇正文时才返回建议；建议只读，不自动写入 `account-context.json`。就绪结果包含 `account_field_candidates`：把跨周期题材映射到现有 `contentPillars` 与 `contentRatio`，未分类题材跳过，候选只用于生成待确认草案。

### GET /api/documents/:id/content
文档正文（返回 text/plain）
→ 内容日历（点击文章标题）、编辑室（历史覆盖提示点击）

---

## 模型

### GET /api/models
模型服务商列表 + 最近调用记录
→ 运行与配置中心、任务日志

### POST /api/models/config
旧模型配置兼容接口。新配置应使用统一配置资源接口；密钥写入隔离凭据 Profile，响应不回传密钥原文。
→ 运行与配置中心

### DELETE /api/models/config/:provider
删除用户维护的模型配置；内置配置按实现规则恢复默认或停用。
→ 运行与配置中心

### POST /api/models/test
测试模型连接 { provider }
→ 运行与配置中心

---

## 订阅源

### GET /api/subscriptions
订阅源列表（含最近采集健康状态）
→ 订阅源台账

### POST /api/subscriptions
添加订阅 { kind, value, label }
→ 订阅源台账

### PATCH /api/subscriptions
更新订阅 { kind, value, enabled }
→ 订阅源台账

### DELETE /api/subscriptions
删除订阅 { kind, value }
→ 订阅源台账

### POST /api/subscriptions/test
测试订阅连接 { kind, value }
→ 订阅源台账

### GET /api/subscriptions/health-history
查询来源健康历史，支持 `?days=&limit=`。

---

## 系统

### GET /api/system/health
采集环境检查（Reddit CDP、RSSHub、GitHub API 与 Node.js）。`?target=all|reddit|rsshub|github` 可只检查一个目标。
→ 采集控制

### POST /api/system/cache/clear
清理采集缓存 { kind: 'github-cache' | 'source-cache' | 'all' } → { cleared: [{ kind, removed }] }；缓存随采集自动重建，不影响数据库与产物
→ 设置与数据（备份与恢复面板）

读取可在 UI 中维护的应用 / RSSHub 环境变量和解析后的路径。敏感字段只返回 `configured`。

### GET|PUT /api/system/settings
GET 返回脱敏后的当前运行设置；PUT 更新受支持的 `.env` 字段。空值不覆盖现有密钥，`clear: true` 才清除。

### POST /api/system/runtime/:service/:action
控制 `rsshub|reddit` 的 `start|stop|restart`。仅适用于当前 Windows / PowerShell 本机运行方式。

### GET /api/system/runtime/rsshub/status
读取 RSSHub 源码、依赖和本地服务健康状态。桌面端首次启动向导据此判断 RSSHub 采集能力是否可用。

### POST /api/system/runtime/rsshub/install
在 Windows 桌面工作区下载固定 RSSHub 源码版本，使用安装包内置 Node.js/npm 安装依赖，并尝试启动本地 RSSHub。需要联网；RSSHub 以 AGPL-3.0 组件安装。

### GET /api/system/backup
导出工作台 ZIP 备份。

### POST /api/system/backup/validate
上传 ZIP 二进制并只做格式、清单、路径和哈希校验，不写入工作区。

### POST /api/system/backup/restore
恢复已校验且与当前应用版本兼容的 ZIP；要求会话绑定的一次性 `backup-restore` 操作确认令牌。恢复前自动保存安全备份。

### GET /api/system/skills
返回只读技能注册表，包括技能包版本、角色、适用入口、内容类型、输入输出契约、必需/可选工具和清单校验状态；同时返回插件能力、启停状态、优先级、健康检查和最近执行结果。
→ 技能与插件

### GET /api/system/skills/:id
返回内置 `SKILL.md` 原文、`skill.json` 结构化契约、来源文件、内容哈希、主/子技能策略归属、历史配置状态，以及该技能可设置的入口/阶段默认范围 `defaultScopes`。
→ 技能与插件

内置技能的旧在线写接口 `/versions`、`/dry-run` 和 `/versions/:version/restore` 统一返回 `403`。内置技能通过代码仓库修改；第三方技能使用下述技能包管理接口。

### GET /api/system/skill-entry-defaults
返回主写入口默认映射 `items` 和文章阶段默认映射 `stageItems`。
→ 技能与插件

### PUT /api/system/skill-entry-defaults/:entryPoint
以 `{ "skillId": "..." }` 设置第三方主写技能为入口默认；传空字符串恢复内置路由。
→ 技能与插件

### PUT /api/system/skill-stage-defaults/:entryPoint/:slot
以 `{ "skillId": "..." }` 设置标题、审稿、自然化或 SEO 阶段默认技能；技能必须已启用，并匹配入口、角色和输入输出契约。传空字符串恢复内置默认。
→ 技能与插件

### GET /api/creation-entry-points/:entryPoint/stage-skills
返回指定创作入口的标题、审稿、自然化和 SEO 阶段槽位、当前默认技能、兼容候选及不可用原因，供热点事件、自主写作和创作记录早报的单次创作配置使用。

### GET /api/creation-entry-points/:entryPoint/skills
按 `entryPoint`、`contentType` 和可选 `recommendedSkillId` 返回主写技能候选。早报文章使用 `event_fact_cards` 输入。三个内部成稿入口用 `skillId` 指定主写，`stageSkills` 指定 title、reviewer、humanizer、seo。仅后两项可传 `"__skip__"` 跳过。

### GET /api/system/information-capability-slots
返回网页抓取、仓库检查、本地项目读取等信息能力槽位及当前插件实现。

### PUT /api/system/information-capability-slots/:slot
以 `{ "pluginId": "..." }` 设置槽位实现；空字符串恢复默认选择。

### POST /api/system/skill-packages/validate
预检本地技能包目录，校验清单、契约、路径和冲突，不安装。

### POST /api/system/skill-packages/install
安装第三方技能包、保存版本并启用。

### PATCH /api/system/skills/:id/status
启用或停用第三方技能；依赖关系不允许破坏时返回冲突。

### POST /api/system/skills/:id/update
从技能包记录的来源更新第三方技能。

### DELETE /api/system/skills/:id
卸载第三方技能；内置技能不可卸载。

### GET /api/system/skill-install-events
读取技能安装、更新、启停和卸载事件。

### POST /api/system/skills/:id/versions
### POST /api/system/skills/:id/versions/:version/restore
### POST /api/system/skills/:id/dry-run
内置技能只读护栏：第三方技能包已改用独立的安装/更新/卸载路由，以上历史管理端点统一返回 `403`，内置技能请通过代码仓库修改 `SKILL.md`。

### PATCH /api/system/tool-plugins/:id
更新插件启用状态或实现优先级 `{ enabled?, priority?, confirmDisable? }`。仍被活动技能使用时，停用需要显式确认。
→ 技能与插件

### POST /api/system/tool-plugins/:id/test
对指定插件逐能力执行依赖健康检查；停用插件只返回停用状态，不隐式启用。
→ 技能与插件

### GET /api/system/tool-executions
查询工具执行审计 `?batchId=&candidateId=&capability=&limit=`。仅返回参数名、状态、错误码、实现版本、耗时和任务关联，不保存输入正文。
→ 技能与插件、审计

### GET /api/system/generation-snapshots
查询生成快照 `?batchId=&candidateId=&limit=`，用于核对任务使用的技能、Prompt、工具和模型版本。
→ 审计

---

## 任务

### GET /api/jobs/:id
后台任务实时状态（采集、打标、研判、成稿、排版）
→ 各页面（弹窗轮询）

### GET /api/jobs
返回最近持久化任务，支持 `?limit=`；用于服务重启后恢复状态提示。

### POST /api/jobs/:id/cancel
取消指定的排队中 AI 任务。仅允许任务状态为 `queued` 时取消；正在执行的任务需要从对应的 Run Trace 发起取消。

---

## 日志

### GET /api/logs
审计日志 ?type=ai|source|model&limit=
→ 日志
## 创作记录早报

- `GET /api/daily?preset=24h|48h|72h|7d&from=<ms>&to=<ms>&batchId=<id>`：读取热点雷达在指定时间范围内、事件卡已就绪的热点事件，以及每日早报文章草稿/终稿、早报图文交付定位信息（`social`，含 `candidateId/title/publishTitle/copy/images/pageCount/paradigm/storyboard/htmlUrl/zipUrl/detailUrl`）、生成记录和隐藏早报容器信息。默认读取最新一期早报，也可传 `batchId` 回看往期早报（未知/非早报创作记录返回 404）。默认近 24 小时；也支持自定义 `from`/`to`（毫秒时间戳，最长近 7 天，不能晚于当前时间）。事件时间取事件最近一条素材的发布时间/发现时间，事件按热度优先返回。`GET /api/daily` 的 `social` 只用于早报页识别“已有早报图文”与显示标题/故事板信息；**早报图文成片直接由前端复用 `social-delivery` 组件读取现有 `GET /api/candidates/:id/social-cards` 交付数据**（`images/beautifiedImages/publishTitle/copy/facts/layout/designSchemeUrl/beautifyReport/bundleUrl` 等），与工具图文、事件图文使用同一数据契约与同一展示组件。
- **往期早报归档**：`GET /api/daily` 同时返回 `latestBatchId`、`archive`（`isPast`、`source: 'radar'|'batch'`）与 `history[]`。`history` 统一列出新版雷达早报（`batch_type='daily'` 的隐藏容器，`source='radar'`）与历史普通创作记录里保存过 `daily-final`/`daily-draft` 的旧版早报（`source='batch'`），按日期倒序、同日新版优先，每项含 `batchId/date/title/batchTitle/batchType/source/hasArticle/hasSocial/socialTitle/updatedAt`。归档只读现有 `batches`/`documents`，不改变普通创作记录列表排除 `daily` 容器的规则，也不要求把早报重新建为创作记录；往期文章可直接进入文章编辑器，新版雷达早报的图文可进入现有图文编辑器。
- `POST /api/daily`：基于热点雷达所选事件启动每日早报生成（`type=daily`）。请求体：`{"provider":"可选模型配置名","eventIds":["事件ID", "..."],"from":<ms>,"to":<ms>,"preset":"24h|48h|72h|7d","date":"YYYY-MM-DD","outputKind":"article|social","skillId":"可选主写技能","stageSkills":{...}}`。需选择 2–12 个当前范围内事件卡就绪的事件；`outputKind` 缺省为 `article`，传 `social` 生成早报图文。后端把选中事件的事件卡事实、来源与阅读视角快照交给早报管线，不调用创作记录打标或事件卡补全。同一天复用隐藏的 `batch_type='daily'` 存储容器（`每日早报｜日期`），该容器不出现在 `/api/batches` 列表、创作记录切换器、`/api/overview` 最新创作记录或计数中。
- 早报文章（`outputKind=article`）沿用 `daily-draft` / `daily-final` 文档、编辑器、排版与封面链路。早报图文（`outputKind=social`）**复用现有图文生成流程**：在隐藏早报创作记录中创建 `material_type='morning_brief'` 的图文候选与 `custom-fact-sheet.json` 事实基座（`content_type='morning_brief'`，含所选事件及来源）；由 `morning-brief-storyboard` 故事板技能按 `social_card_storyboard` 契约生成 `card_plan`；通过自定义事实门禁后固定选择 `daily-brief` 视觉范式并锁定故事板；随后执行现有 AI 视觉生成/修复/交付门禁，产出 `ai-beautified.html`、`ai-beautified-output/page-*.png`、`copy.txt`（公众号发布标题与配套文案）、`publish-title.txt`、`social-design-scheme.json`、布局与交付记录。**早报图文结果直接复用工具图文 / 事件图文的 `social-delivery` 图文成片组件**（`public/src/core/social-delivery-view.js`）：同一套画廊、发布标题、发布文案/事实清单/布局审计、设计与 AI 视觉状态、整组 ZIP/单页 PNG/HTML 下载；组件读取现有 `GET /api/candidates/:id/social-cards`，不另建早报专属展示数据或旁路接口。产物登记沿用现有图文 artifacts（AI 视觉 PNG、图文配套文案、早报图文故事板、早报图文清单等）。每日早报图文流程见[每日早报图文契约](docs/workflows/daily-brief.md)。任务结果 `result_json` / `GET /api/jobs/:id` 与失败记录的 `focuses` 会保留 `outputKind`，重试沿用原形式。
- `GET /api/batches/:id/daily`：兼容旧创作记录早报，返回当前创作记录可选的事件事实卡，以及最近保存的创作记录早报草稿/终稿。
- `GET /api/documents/:id/delivery-check` 只读检查已保存的 final 或 daily-final，返回 documentId、updatedAt、eligible（排版资格）、failure、images（total、missing、localSlots）、cover 与 layout。排版版本可为 missing、unknown、changed、pending、stale、current。详情见[交付检查契约](docs/workflows/article-delivery-check.md)。
- `GET /api/system/usage` 只读返回留存调用统计 count、scopes（创作记录、候选、分阶段用量、已匹配反馈）、sources（近 14 天订阅运行）及 topic（最新账号选题建议）。不返回输入、输出或输入摘要。费率仅由浏览器保存并换算，详见[用量统计契约](docs/workflows/model-usage.md)。
- AI 后台任务仅在创作记录、任务类型、模型选择、快照、Skill 选择和运行参数一致时复用排队中或运行中的任务。不同参数返回独立任务 ID。自动复审遇到文稿变更时，任务的 `failure.reasonCode` 为 `REVIEW_DOCUMENT_CHANGED`，请读取最新文稿后重新审核。
- `POST /api/batches/:id/daily`：启动关系维度早报任务。请求体：`{"provider":"模型配置名","focuses":[{"dimension":"who|what|where","key":"关系键"}]}`；支持跨维度多选，后端对关联事件取并集并去重。
- 生成的 `daily-draft` / `daily-final` 是无候选 ID 的创作记录级文稿，可在文章编辑器保存版本，并通过排版接口的 `documentKind:"daily-final"` 进入公众号排版。

## 自主写作

- `POST /api/batches/:id/tutorial-chat/stream`：以 NDJSON 流式返回自主写作策划回复和表单更新；`articleMode` 支持 `experience`（心得经验）和 `tutorial`（使用教程）。请求可包含 `draft.localProjectPath`，或在本轮回答中提供绝对项目目录或单个 `.txt`、`.md`、`.markdown` 文件。路径只在服务端映射为临时项目资源，流中返回 `assistant.delta`、`tool.requested`、`tool.running`、`tool.completed`、`tool.failed` 与 `agent.limit`；`done.data` 包含 `agentRunId` 和 `toolCalls`。
- `POST /api/tools/local-project/read`：预检用户明确指定的本地项目目录或单个 `.txt`、`.md`、`.markdown` 文件。目录模式只读受支持的文本文件，跳过依赖/构建目录、密钥文件、二进制和符号链接；单文件模式只读取该文件；两种模式均受单文件与总字符数限制。
- `POST /api/batches/:id/custom-articles`：根据对话填好的事实表单创建自主写作项目并启动成稿；旧的 `/tutorials` 路径保留兼容。
- 创建请求可传 `deferGeneration: true`：只建立候选和事实基座、不启动见字内部模型，供外部 Agent MCP 写作后通过文章文档接口保存。
- `GET /api/batches/:id/custom-articles`：列出本批自主写作项目及草稿 / 任务状态；旧的 `/tutorials` 路径保留兼容。
- `POST /api/candidates/:id/custom-article-runs`：重新执行已有自主写作项目，可沿用上次生成快照或显式改用最新技能。
- 自主写作项目使用标准文章候选保存 `draft` / `final`，完成后直接出现在文章编辑器和公众号排版页面。
- 本地项目文件按 `user_material` 进入事实基座，只证明代码或配置存在，不证明已执行成功；成稿不得暴露本机绝对路径。
## 受信工具插件管理（P3）

- `POST /api/system/tool-plugin-packages/validate`：预检本地插件目录并返回权限摘要。
- `POST /api/system/tool-plugin-packages/install`：管理员安装受信本地 adapter；需要请求头 `x-admin-confirm: TRUSTED-LOCAL-PLUGIN`。
- `PATCH /api/system/tool-plugins/:id/status`：启用或停用第三方插件；需要管理员确认头。
- `GET /api/system/tool-plugins/:id/versions`：列出可回滚历史版本。
- `POST /api/system/tool-plugins/:id/rollback`：回滚指定版本；需要管理员确认头。
- `DELETE /api/system/tool-plugins/:id`：卸载第三方插件；存在技能依赖时先返回 `409`。
- `GET /api/system/tool-plugin-install-events`：读取插件安装管理审计。

所有本地 adapter 变更都返回 `restartRequired: true`，重启工作台后加载，不在安装请求内执行插件代码。
## 远程 API / MCP 插件（P4）

- `POST /api/system/remote-tool-plugins/validate`：校验声明式远程 Manifest。响应附带 `catalogDrafts`：Manifest 声明了目录外能力时生成目录条目草案（保守占位，`needsCompletion: true`），需人工确认后经 `POST /api/system/capability-catalog` 入库，不自动写入。
- `POST /api/system/remote-tool-plugins`：保存远程连接，默认停用。响应同样附带 `catalogDrafts`。
- `PATCH /api/system/remote-tool-plugins/:id/status`：即时启用或停用。
- `POST /api/system/remote-tool-plugins/:id/first-run-confirm`：首次执行确认；确认前该插件的真实调用会被拒绝（`FIRST_RUN_CONFIRM_REQUIRED`），避免“安装即信任所有能力”。
- `GET|PUT /api/system/remote-tool-plugins/:id/credentials`：查看配置状态或写入/清除隔离凭据；永不返回凭据原文。
- `POST /api/system/remote-tool-plugins/:id/test`：执行受控连接测试并返回可用性、端点主机和配额状态。
- `DELETE /api/system/remote-tool-plugins/:id`：删除连接；存在技能依赖时先返回 `409`。
- `GET /api/system/remote-tool-plugin-events`：读取安装、启停和卸载事件。

远程连接仅允许 HTTPS，并实施域名、DNS、重定向、超时、响应大小和本地路径隔离策略。`external-write` 能力仍需每次工具调用明确授权。
### GET|PUT /api/system/skills/:id/configuration

读取或保存技能/工具 Manifest 声明的动态配置。普通字段写入 `extension_settings`，秘密字段只写入隔离凭据 Profile；读取接口仅返回秘密字段是否已配置。工具使用对应路径 `GET|PUT /api/system/tool-plugins/:id/configuration`。

当技能是 Agent 运行时技能时，GET 额外返回 `capabilityAuthorization`（可编辑能力 `editable`、锁定原因 `locked`、当前白名单 `whitelist`、配置 `version`/`configHash`/`integrity`）；PUT 携带 `capabilityAuthorization` 字段时走能力授权写入路径（写入 `writing-skills/<skillId>/active.json`，不影响动态配置）。无归属入口的技能（流水线阶段技能等）同样可写入：其可声明集合以自身 Manifest 的 required/optionalCapabilities 为准，适配状态恒为 ready：

- 只允许启停"已声明、`declaration=optional`、`adapterStatus=ready`"的能力；必需、降级、未声明或目录外能力返回 `400 CAPABILITY_AUTHORIZATION_INVALID` 及逐条 `issues`；
- `dryRun:true` 只返回影响预览（`impact`：哪些消费者的哪些能力会在 available/unavailable 间翻转），不落盘；
- `expectedVersion` 必传，做乐观并发控制：缺失返回 `400 CAPABILITY_AUTHORIZATION_INVALID`，版本过期返回 `409 CONFIG_VERSION_CONFLICT`（含 `currentVersion`）；active.json 的 hash 链断裂返回 `409 CONFIG_INTEGRITY_BROKEN`；
- 每次写入 `version` 单调递增并记录 `parentHash`；`capabilities:null` 清除白名单恢复全放行；`capabilities:[]` 为显式空白名单，表示全部禁止（图谱中输出 `SKILL_NOT_ALLOWED`）。

### POST /api/system/skills/:id/configuration/test

校验当前动态配置是否完整。工具使用对应路径 `POST /api/system/tool-plugins/:id/configuration/test`，并继续执行插件健康检查。
### GET /api/collector-plugins

返回已注册的内置采集器 Manifest。阶段 0 仅提供协议与发现能力，`executionStatus: "legacy-active"` 表示生产采集仍走原有 `JobManager`。

### GET /api/collection-sources

返回 `collection_sources` 中的统一来源实例。阶段 0 会先从旧订阅配置幂等同步，旧 `/api/subscriptions` 响应和写入行为保持不变。

### GET /api/collection-capabilities

返回创作记录采集入口按“采集源台账中已启用来源”聚合后的可执行状态。创作记录页面不再重复选择 Reddit、RSSHub、GitHub；来源是否参与采集以采集源台账中的启用状态为准。每项包含 `id`、`enabledSourceCount`、`ready` 和 `reason`。

内置 `declarative-web-page` 采集器支持公开静态 HTML 页面。来源配置使用声明式 CSS 子集（标签、类、ID、属性与后代选择器），可配置标题、链接、摘要、作者、时间及有限分页；不执行页面脚本。页面请求逐跳执行公网地址校验，并限制响应类型、大小和重定向次数。

内置 `browser-web-page` 采集器支持客户端渲染页面及受控的点击、输入、等待动作。每个来源使用隔离 Profile，浏览器在受限环境的独立子进程运行并受父进程硬超时控制；页面导航和资源请求继续执行公网地址校验。登录识别元素命中时返回 `AUTH_REQUIRED`。

### 可安装采集插件

- `POST /api/system/collector-plugin-packages/validate`：校验本地或远程采集插件目录。
- `POST /api/system/collector-plugin-packages/install`：安装已校验插件；需要受信管理确认头，初始状态为停用。
- `PATCH /api/system/collector-plugins/:id/status`：启用或停用第三方采集插件。
- `POST /api/system/collector-plugins/:id/first-run-confirm`：确认远程采集端点和权限摘要后允许首次真实执行。
- `GET /api/system/collector-plugins/:id/versions`：列出升级时归档的可回滚历史版本。
- `POST /api/system/collector-plugins/:id/rollback`：回滚到指定归档版本并保持停用，等待人工确认后重新启用；需要管理员确认头。
- `DELETE /api/system/collector-plugins/:id`：卸载插件；有关联来源时必须传 `confirmImpact:true`，来源记录始终保留。
- `GET /api/system/collector-plugin-events`：查询安装、启停、确认和卸载审计事件。

### GET /api/system/extension-configurations

返回所有声明动态 `configuration` Schema 的技能、工具和采集器，以及配置状态和脱敏后的当前值，供运行与配置中心自动生成扩展配置目录。

### GET|PUT /api/system/account-context

读取或保存本机 `account-context.json` 的账号画像。保存接口接受账号名称、简介、核心读者、内容支柱、写作边界、关注理由和内容承接等字段；服务端校验必填定位并原子写入，同时保留文件中未在表单编辑的评分与分发策略等高级配置。前端入口位于“发布 → 账号画像”。保存成功后会自动把雷达创作价值重评任务加入队列，不直接调用模型。

### GET /api/system/configuration/catalog

返回统一配置资源目录。资源类型包括 `system`、`model-connection`、`model-provider`、`tool`、`collector` 和 `skill`；模型供应商连接与具体模型分开返回，响应只包含 Schema、配置状态及脱敏值。

### GET|PUT /api/system/configuration/:type/:id

通过统一资源标识读取或保存配置。秘密字段写入隔离凭据 Profile，不通过读取接口回显；既有技能、工具、采集器和模型专用接口在迁移期继续兼容。

### POST /api/system/configuration/:type/:id/test

校验指定统一配置资源的当前有效配置是否完整。阶段 1 只执行通用 Schema 完整性检查，具体工具和服务的连接测试由后续迁移阶段接入。

### POST /api/system/configuration/model-provider

注册新的模型配置。入参为 `id`、`label`、`connectionId`、`model`、`contextWindow`、`maxOutputTokens`；模型只从 `model-connection` 继承地址、协议和凭据，Token、打标、工具、思考等运行参数按模型单独保存。`connectionId` 创建后不可修改，模型唯一标识为 `供应商 ID/模型名称`。返回新建模型的统一配置资源条目。

### POST /api/system/configuration/model-connection

注册新的模型供应商连接。入参为 `id`、`label` 和 `baseUrl`；API Key 等秘密字段由统一配置资源的保存流程写入隔离凭据 Profile。返回新建供应商连接的统一配置资源条目。

### DELETE /api/system/configuration/model-connection/:id

删除模型供应商连接。仅当没有模型引用该供应商时允许删除；已配置的供应商凭据会一并清除。

### GET|PUT /api/system/collector-plugins/:id/configuration

读取或保存采集插件的全局动态配置。普通字段进入 `extension_settings`，秘密字段进入隔离凭据 Profile。

### POST /api/system/collector-plugins/:id/configuration/test

校验采集插件全局配置是否完整；正式采集与单源测试使用同一份解析结果。

### 外部 Agent 的集成配置 MCP 工具

MCP `jianzi_integration_configuration_catalog/get/save/test` 仅开放采集器和 `upyun-image-upload` 配置资源，底层使用统一配置路由 `GET|PUT /api/system/configuration/:type/:id` 与 `POST /api/system/configuration/:type/:id/test`。秘密字段由统一配置服务存入隔离凭据 Profile，查询与保存结果只返回配置状态，不回显秘密。MCP 工具层会再次限制 `type` 和插件 ID；完整性测试不执行第三方连通性测试。

### POST /api/collection-sources

创建统一来源实例。当前支持 Reddit、RSSHub/X 和直连 Feed；服务端负责规范化稳定 `sourceKey` 和重复检查。

### PATCH|DELETE /api/collection-sources/:id

编辑、启停或删除来源实例。`managed=1` 的系统来源不允许删除或编辑。

### POST /api/collection-sources/test

保存前按 `pluginId + config` 测试来源。

### POST /api/collection-sources/assist

分析网页中的重复内容结构，返回最多 3 组经过真实提取验证的候选。静态 HTML 没有列表时自动使用隔离浏览器进行无点击动态渲染，并通过 `targetPluginId` 指示前端使用静态或动态采集器。可选 `intent` 用于多个候选的 AI 语义排序；摘要、作者、日期只从确定性白名单中选择，并在二次提取达到填充率门槛后返回。只分析公开 HTTP/HTTPS 页面，不保存或启用来源。

```json
{
  "pluginId": "declarative-web-page",
  "url": "https://example.com/news",
  "intent": "采集页面中的主新闻列表"
}
```

响应中的 `page.mode` 为 `static` 或 `dynamic`；`targetPluginId` 为实际应保存的底层插件；`candidates[].config` 可直接提交到来源测试接口，`preview` 用于人工确认。AI 不可用或输出无效时仍返回确定性候选。
分析静态网页中的重复内容结构，返回最多 3 组已经过真实提取验证的声明式采集候选。静态 HTML 没有列表时自动使用隔离浏览器进行一次无点击动态渲染分析，并通过 `targetPluginId` 指示前端切换采集器。请求体为 `{ pluginId: "declarative-web-page", url }`；只分析公开 HTTP/HTTPS 页面，不保存或启用采集源。

### POST /api/collection-sources/:id/test

使用服务端已保存配置测试指定来源，并更新最近测试状态。
### GET /api/system/configuration/migration-status

返回统一配置资源迁移覆盖率、仍命中 legacy fallback 的资源与字段，以及是否达到停止兼容读取的安全条件。响应不包含秘密原值。
### PATCH /api/system/collector-tools/:id

更新采集工具的启用状态或优先级。停用操作受能力影响门禁保护。

### GET|POST /api/content-columns

读取或保存主动写作栏目。栏目是工作台独立实体，不写入 `account-context.json`。

### GET|POST /api/writing-materials

读取素材箱或保存一条 Markdown/纯文本素材。保存后会按账号定位给出账号切合度、内容完整度、话题潜力、深挖方向和标题方向建议；已有评估读取时还会动态附带公众号历史表现软信号，并返回 `planning_recommendation`。传 `?sort=feedback` 可按复盘优先级排序；该排序不改变热点主评分。

### GET|PATCH|PUT /api/writing-materials/:id

读取或编辑一条素材。

### POST /api/writing-materials/:id/assessment

重新生成该素材的轻量评估和推荐结果。

### GET|POST /api/writing-material-plans

读取或创建主动写作内容计划。设置 `plannedDate` 后会进入现有内容日历；创建时可传 `columnId`、`titleDirection`、`titleIntent` 和 `teaser`，用于保留本次目标、标题方向和下一篇预告。

### PATCH|PUT /api/writing-material-plans/:id

修改主动写作内容计划的栏目、标题方向、日期或状态。

### GET|POST /api/writing-material-briefs

读取或创建素材简报。简报回答“这条素材可以从什么角度写”，是素材评估（系统推荐）与作者确认命题之间的中间层；一条素材可对应多份简报。创建时传 `materialIds`，后续用 `PATCH` 写入事实摘要、冲突、主线候选、核心观点、目标读者、证据引用、待补内容等字段。素材列表接口会附带 `mainline_status`（未提炼 / 有候选 / 已锁定）与 `active_brief_id`。

### GET|PATCH|PUT /api/writing-material-briefs/:id

读取或编辑一份素材简报。请求体字段使用驼峰命名：`factSummary`、`context`、`tension`、`whyItMatters`、`mainlineCandidates`、`selectedMainlineId`、`confirmedTopic`、`confirmedThesis`、`discussionQuestion`、`audience`、`evidenceRefs`、`missingEvidence`、`recommendedFormats`、`authorExperienceConfirmed`。`GET` 时返回 `readiness`（待补主线 / 待补证据 / 待补边界，仅反映锁定门槛，不阻断写作）。

### POST /api/writing-material-briefs/:id/generate

调用模型按素材生成主线简报候选草案并覆盖当前简报的草案字段（不改作者已确认字段）。已锁定的简报返回 409，需新建简报再生成。模型输出只作为候选，作者修改并确认后才能成为锁定命题。

### POST /api/writing-material-briefs/:id/confirm

将简报锁定为可复用的命题（可选动作，不阻断自主写作）。锁定要求已选定候选主线、补齐证据与边界；这些只影响复用，不作为进入自主写作的前置门槛。目标读者与最终主线由自主写作阶段在对话中提议并由作者确认，因此不计入锁定门槛。返回 `200`，含 `readiness`（仅作提示）。已锁定的简报返回 409，需新建简报再锁定。

### GET /api/article-publications

按 `documentId`、`planId` 或 `id` 读取文章的公众号发布元数据；不存在时返回 404。

### POST /api/article-publications

保存或更新文章的公众号发布元数据。请求体支持 `planId` 或 `documentId`，以及 `contentUrl`、`publishedAt`、`titleAtPublish`、`columnId`、`contentPillar`、`contentRole` 和 `distributionLane`。填写 URL 与发布日期后状态自动进入“等待数据”。

### GET /api/wechat/matches

读取公众号文章指标与本地文章产物的匹配结果。支持 `?status=pending`、`?limit=`。
→ 公众号复盘

### POST /api/wechat/matches/rematch

先自动扫描配置的文章目录，再重新生成匹配结果：文章匹配池只使用 `09-FINAL.md`，同时把 `social-cards/**/copy.txt` 的发布文案作为独立候选，按发布文案首行标题与日期做匹配；已人工确认或拒绝的记录保持不变。
→ 公众号复盘

### PATCH /api/wechat/matches/:id

人工确认或拒绝一条匹配。确认请求体为 `{ "action": "confirm", "articleArtifactId": 1 }`，拒绝请求体为 `{ "action": "reject" }`。
→ 公众号复盘

### GET /api/wechat/content-links

读取已确认公众号文章的正文快照、来源类型和证据资产。来源区分本地终稿、审阅稿、初稿、排版 HTML 与公开 URL。
→ 公众号复盘

### POST /api/wechat/content-links/relink

只使用本地文章索引重新关联已确认文章的正文，并按文件名和目录识别截图、日志、代码差异、图表、失败及结果证据；不会访问外部 URL。可选请求体 `{ importBatchId }` 只关联指定导入创作记录的已确认文章/图文匹配；指定创作记录时不重复索引文章产物。
→ 公众号复盘

### POST /api/wechat/content-links/:id/fetch

在本地正文不可用时，按已确认匹配记录中的公开 URL 手动获取正文；本地正文存在时不会覆盖。
→ 公众号复盘

### GET /api/wechat/feedback

读取最近一次正文特征与公众号表现反馈快照，以及已关联正文和已提取特征的数量。快照只提供历史相关性、写作提示和待确认问题，不自动修改技能或账号配置。
→ 公众号复盘

### POST /api/wechat/feedback/rebuild

对已确认且正文状态为 `ok` 的文章执行确定性特征抽取，并生成新的 `ContentFeedbackSnapshot`。当前不调用模型、不抓取外部 URL，也不注入标题、选题或写作流程。
→ 公众号复盘

### POST /api/wechat/feedback/rebuild-social

按已确认的图文发布文案与公众号指标重新计算图文题材、发布文案结构及传播信号。图文反馈直接由当前匹配数据计算，不创建独立反馈快照。
→ 公众号复盘

### GET /api/wechat/project-feedback

读取最近一次 GitHub 项目发现反馈快照、最近一次已应用快照及历史记录。反馈按项目场景、项目类型和仓库聚合公众号阅读表现，只作为下一轮项目发现排序的有界偏置。
→ 内容反哺

### POST /api/wechat/project-feedback/rebuild

根据已确认或自动确认的公众号匹配，重新计算 GitHub 项目发现反馈快照。接口复用现有内容匹配与指标数据，不调用模型，也不会自动应用调整。
→ 内容反哺

### POST /api/wechat/project-feedback/:id/apply

人工确认并应用一份可应用的 GitHub 项目发现反馈快照。应用后只影响下一轮项目发现与事件热榜排序，调整总量和单项均有上限。
→ 内容反哺

### POST /api/wechat/project-feedback/:id/reject

拒绝一份待确认的 GitHub 项目发现反馈快照，不影响现有排序，也不会修改文章、图文或写作技能。
→ 内容反哺

### GET /api/wechat/feedback/adjustments

读取最近生成的公众号反馈调整草案。草案包含账号配置、标题技能，以及 AI 根据文章类型和正文结构判定的简化正文 Prompt 原文与新版本 diff。旧版本待确认草案会标记为过期，不能写入。
→ 内容反哺

### POST /api/wechat/feedback/adjustments/generate

根据最近一次反馈快照调用模型生成最小调整草案。模型以 thinking 开启的两阶段调用完成：第一阶段判断账号/标题目标和文章正文 Prompt 目标；第二阶段读取被选中 Prompt 的完整文件并生成针对原有规则的 `old_text -> new_text` 精确编辑。正文类型至少有 3 个映射样本时可优先选择对应文章类型 Prompt；没有映射但至少有 3 篇正文和正文结构信号时允许低置信度 AI 推断。文章正文由简化 Prompt 驱动，不使用 writer skill 作为正文修改目标。请求体可传 `{ provider, feedbackSnapshotId }`，传入 `{ scope: "social" }` 时改走图文反哺，按图文产物的阶段执行记录识别故事板技能与文案生成技能，并只生成这两个技能的精确修改草案；如果没有任何可安全应用的文件变化，返回 `status: "no_change"` 且不创建草案；生成结果只入库，不直接写文件。网页请求使用 `Accept: application/x-ndjson` 获取阶段进度流；默认 JSON 请求（包括 MCP）返回最终草案 JSON。
→ 内容反哺

### POST /api/wechat/feedback/adjustments/:id/confirm

确认调整草案。服务端会校验草案生成时的文件哈希，成功后写入 `account-context.json`、标题技能覆盖文件和正文 Prompt 文件；正文 Prompt 登记版本会同步递增。文件或 Prompt 版本已变化时返回冲突，不覆盖当前内容。
→ 内容反哺

### POST /api/wechat/feedback/adjustments/:id/reject

跳过一份待确认的反馈调整草案，不写入配置、技能或 Prompt 文件。
→ 内容反哺

### POST /api/wechat/feedback/adjustments/:id/delete

删除一份已经跳过（`rejected`）的反馈调整草案记录。待确认或已写入草案不能删除，不影响任何配置、技能覆盖文件、Prompt 文件或已写入结果。
→ 内容反哺

### POST /api/wechat/feedback/adjustments/:id/change/:index/save

手动保存反馈调整草案中指定文件变更的内容，只更新草案记录，不直接写入正式配置、技能或 Prompt 文件。
→ 内容反哺

### GET /api/wechat/review

返回已经导入的公众号后台数据、文章表现、用户增长、常读用户和渠道聚合结果；文章会附带规则初判的题材标签、标题结构，`insights` 提供按题材/标题结构聚合的平均阅读、阅读后关注和样本量，供选题与主动写作软性参考。

### GET /api/wechat/imports

返回公众号导出文件的导入记录。

### POST /api/wechat/import

导入一份后台导出文件并与历史数据合并。导入后会先自动建立本地文章索引，再执行公众号文章匹配，无需先手动进入发布中心建立索引。请求体为 `{ fileName, importType, data }`，其中 `data` 是文件 Base64；`importType` 支持 `user_growth`、`notified_articles`、`unnotified_articles`、`content_trends`、`regular_readers`。支持 HTML 表格伪 `.xls`、BIFF `.xls`、CSV/TSV。

MCP 工具 `jianzi_content_feedback_import` 在调用本接口后会按新导入创作记录执行本地正文/图文文案关联，再调用 `POST /api/wechat/feedback/rebuild` 和 `GET /api/wechat/strategy`，返回导入行数、指标匹配、正文关联、反馈快照和策略建议。若本创作记录关联失败或缺少本地产物，工具会要求先解决关联问题，不建议直接按旧快照生成草案。它不生成 AI 调整草案；需要草案时再调用 `jianzi_content_feedback_adjustment_generate`。MCP 接受 Base64 原始文件或完整 CSV/TSV 文本；`.xlsx` 二进制不支持。
