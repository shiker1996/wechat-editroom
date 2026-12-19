# API 接口文档

## 本地安全会话

- `GET /api/security/session`：建立当前进程内的本地会话并返回随机 CSRF token。
- `POST /api/security/confirmation`：在 CSRF 校验通过后签发 60 秒、一次性、绑定操作类型的敏感操作确认 token。
- `GET /api/appearance-theme`：读取当前工作区持久化的外观主题标识，返回 `{ "theme": "office|harbor|dark", "persisted": true|false }`；未设置或值无效时回退到 `office`。
- `PUT /api/appearance-theme`：持久化外观主题标识，请求正文为 `{ "theme": "office|harbor|dark" }`，成功返回 `{ "theme", "persisted": true }`，无效主题返回 `400 APPEARANCE_THEME_INVALID`。
- `POST /api/ingest/items`：外部采集入口。请求头使用 `Authorization: Bearer <token>`；token 从 `collection.ingestToken` 或环境变量 `WORKBENCH_INGEST_TOKEN` 配置。JSON 正文为 `{ "batchId", "channel": "x|wechat", "sourceId", "sourceName?", "items": [{ "title", "url?", "summary?", "author?", "publishedAt?", "externalId?", "raw?" }] }`，`items` 每次 1–50 条，重复 URL/标题会在本批次内去重。成功返回 `202`，包含 `accepted`、`duplicates`、`batchId`、`channel`、`sourceKey`、`sourceName` 和 `sourceRunId`；无效 token 返回 `401`，未配置 token 返回 `503`，批次或条目无效返回 `400`。
- `GET /api/system/log-governance`：读取模型调用和工具审计的留存配置。
- `PUT /api/system/log-governance`：保存留存配置；可附带 `cleanup:true` 立即清理过期记录并将其压缩归档到 `data/audit-archive/`（需管理员确认）。字段为 `modelCallsLimit`、`modelCallsDays`、`toolExecutionsDays`、`archiveEnabled`。
- `POST /api/system/account-context/assist`：根据账号名称、简介、当前画像草案和对话历史执行一轮画像助手对话，返回回复及更新后的草案。
- `POST /api/system/account-context/assist/stream`：画像助手 NDJSON 流；按事件返回思考片段、工具调用生命周期、回复增量及最终草案。请求字段与非流式接口相同。

> 当前版本：0.5.x。本文是本地 REST/NDJSON 接口的完整路由参考，并由 `test/api-docs-routes.test.mjs` 与代码双向校验。面向用户的操作流程见 [详细使用手册](./docs/user-guide.md)，扩展契约见 [插件开发指南](./docs/plugin-development.md)。

## 能力依赖图（只读）

- `GET /api/system/capability-graph`：返回技能、编码功能、采集源、能力和实现组成的统一依赖图，以及各能力的 `ready / degraded / blocked / unused` 状态；`consumerStates` 给出每条消费者—能力关系的可用性、原因码（`CONSUMER_NOT_DECLARED` / `ADAPTER_MISSING` / `ADAPTER_DEGRADED` / `SKILL_NOT_ALLOWED` / `NO_ENABLED_IMPLEMENTATION` / `IMPLEMENTATION_UNHEALTHY`）与候选实现。
- `GET /api/system/capability-consumers`：返回全部消费者的清单及可用/降级/阻断关系统计（Agent / 技能 / 流水线功能三类；页面按类型分组，Agent 归属的运行时技能不单列）；feature 消费者携带 `purpose` 用途说明。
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
| 每日批次 | `public/src/views/batches.js`、`batch-drawer.js` |
| 热点全景 | `public/src/views/atlas.js` |
| 文章池 / 图文池 | `public/src/views/topics.js` |
| 编辑室 | `public/src/views/editorial.js` |
| 文章编辑器 | `public/src/views/editor.js` |
| 排版预览 | `public/src/views/preview.js` |
| 图文编辑室 | `public/src/views/social-editor.js` |
| 自主写作 | `public/src/views/tutorial.js` |
| 批次早报 | `public/src/views/daily.js` |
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
- 路径参数中的批次 ID、技能 ID、插件 ID 和文件名应 URL 编码。文档中的 `:id` 为路径占位符。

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

## 批次管理

### GET /api/overview
首页概览数据（批次总数、热点总数、产物总数、最新批次、来源健康）
→ 今日值班

### GET /api/batches
批次列表
→ 今日值班、每日批次

### POST /api/batches
创建新批次 { date, title, note }
→ 每日批次（新建对话框）

### POST /api/batches/breaking
创建突发批次。请求体可包含 `{ date, title, note, urls, requestedTracks }`；`urls` 可为数组或换行文本，`requestedTracks` 缺省为 `["article"]`。突发批次与普通每日批次隔离。
→ 突发任务

### GET /api/batches/:id
单批次详情（含热点列表、来源记录、产物、AI 运行状态）
→ 每日批次（抽屉面板）

### PATCH /api/batches/:id
更新批次 { title, status, stage, note, lifecycleStatus: active|completed|archived }（归档是可恢复的删除）
→ 每日批次

### GET /api/batches/:id/delete-impact
彻底删除前的影响范围预览 { batch, counts: { hotspots, candidates, documents, sourceRuns, subscriptionRuns, modelCalls, aiRuns, artifacts }, directories: [{ kind, dir, exists, files, bytes, skipped }] }；与其他批次共享的遗留目录标记 skipped
→ 每日批次（抽屉面板 · 已归档批次）

### DELETE /api/batches/:id
彻底删除已归档批次：级联删除子表记录（审计类表脱钩保留）并清理产物目录，不可恢复。仅 `archived` 批次可删（否则 409）；需要请求头 `x-admin-confirm: DELETE-BATCH`
→ 每日批次（抽屉面板 · 已归档批次）

---

## 采集

### POST /api/batches/:id/collect
启动采集 { sources: ['reddit','rsshub'], maxAgeHours?: 24|48|72|120|168 }
传入 maxAgeHours 时持久化为批次时间窗口，采集过滤与事件研判新鲜度共用；缺省保持批次原值或全局默认 168
→ 每日批次（抽屉面板）

---

## 打标与研判

### POST /api/batches/:id/ai/tag
语义打标 { provider, force, background }
→ 每日批次（抽屉面板）

### POST /api/batches/:id/ai/research
热点研判（聚类、8+2 预选、脑暴）
→ 每日批次（抽屉面板）

### POST /api/batches/:id/ai/auto
启动采集后的自动流水线，按当前状态继续打标、事件卡和研判。
→ 每日批次

### POST /api/batches/:id/ai/event-cards
为本批次补生成或重建事件事实卡。

### POST /api/batches/:id/pipeline-failures/:failureId/retry

只重试指定失败对象。采集按原 `subscription_run` 的单个来源执行，打标按单个热点执行，事件卡按单个 `event_id` 执行，研判阶段错误整体重跑研判；成功后失败记录自动转为 `resolved`，失败时回到 `open` 并更新原因。

### POST /api/batches/:id/pipeline-failures/:failureId/skip

将可安全隔离的失败对象标为已跳过。采集源只影响当前批次；打标热点退出研究范围；事件卡对应事件退出本批次研判。批次级研判错误不能跳过。

### POST /api/batches/:id/pipeline-failures/:failureId/reopen

把 `skipped` 或 `resolved` 记录恢复为 `open`；打标热点同步恢复研究资格，事件重新进入事件卡与研判范围。
→ 每日批次

### GET /api/batches/:id/overview
热点全景数据（事件聚类、热词）
→ 热点全景

### GET /api/batches/:id/event-heat-ranking
稳定事件热榜（新鲜度、事实增量、来源扩散、传播动量、国内相关度、证据完整度与历史衰减）。同一稳定事件只占一个排名位，维度组不参与排名。
→ 热点全景

### GET /api/event-resolution-metrics?days=7
读取最近窗口的事件归并运营指标：人工校正率、重复事件率、跨批次重复入池率，以及按批次的合并/拆分/待复核明细。
→ 热点全景、运营校准

### GET /api/topic-score-metrics?days=7
读取选题评分新旧公式双跑指标：成稿线入池变化、排名变化、平均分差，以及高 T/低 A、低 T/高 A、重复事件和读者利益缺失样本；仅用于运营校准，不自动调整权重。
→ 选题池、运营校准

### GET /api/batches/:id/event-resolution-review
读取本批次事件归并差异（待复核合并、拆分、误报候选）和已记录的人工校正决定；只读，不改变自动归并结果。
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
热点档案查询 ?q=&source=&date=
→ 热点档案

---

## 选题池

### GET /api/batches/:id/candidates
候选列表（含评分 pool_role, brief_status）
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
确认后续路线与编辑决策，使任务进入文章或图文生产链。

---

## 编辑室

### GET /api/candidates/:id
候选详情（含 editorial, messages, source_document）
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
完整成稿链（规划 → 初稿 → 去 AI → 审稿 → SEO → 终稿）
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
批次全部文档列表，?candidateId=&kind= 时按候选+类型查单篇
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
读取批次早报配图工作区。

### POST /api/batches/:id/daily/images/:imageId
保存批次早报本地图片。

### POST /api/batches/:id/daily/images/:imageId/generate
根据早报配图占位中的结构化 generate 规格生成本地图片。

### GET /api/batches/:id/daily/images/:imageId/local
预览批次早报本地图片。

### POST /api/batches/:id/daily/images/:imageId/cdn
把批次早报图片上传到已配置 CDN。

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
生成批次早报的 900×383 封面图 `{ provider? }`。按早报内容生成并校验独立设计方案，再由 AI 生成 HTML/CSS 并截图；不调用文生图模型。终稿取批次级 daily-final 文档，产物落 articles/<批次>/daily/images/cover.png。缺少早报终稿时返回 409。返回 202 AI 任务（type=cover-image，candidateId=null）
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
提交本批次热点打标。items 为 1–200 项；每项需提供 id、分类、marketScope（仅“国内”或“国外”，全球/跨境事件归入“国外”）、riskLevel、relevanceReason、0–12 的 chinaRelevance、主体/动作 eventParts，以及处于定义范围内的 preScores。chinaRelevance 单独描述对国内用户的影响程度和传导依据，不由 marketScope 推断。可选提供 domesticSubject（国内厂商/国内监管/国内市场/无），仅作打标依据并存入热点 tags，不进入事件评分。热点必须属于该批次。

### GET /api/batches/:id/external/events
读取已打标且符合批次新鲜度条件的稳定事件聚类、关联热点、报道和已有事件卡。必须先完成热点打标。

### POST /api/batches/:id/external/event-cards
提交事件事实卡。`items` 必须覆盖当前批次全部稳定事件且不可重复；每项用 `event_id` 指定事件并提供 `conclusion`，可附 `background`、`confirmed_facts`、`source_increment`、`disagreements`、`timeline`、`unverified` 和 `angles`。保存至 `sources/event-cards.json` 并登记为产物。

### GET /api/batches/:id/external/research
读取已保存的外部 Agent 研判报告；尚未提交时返回 `exists: false`。

### POST /api/batches/:id/external/research
提交外部 Agent 的事件研判与选题。items 为 1–200 项；每项须引用稳定 eventId 和属于该事件的一个或多个 hotspotIds，并提供 thesis、reason；可附标题、角度、读者收益、风险、推荐轨道、H/B/J/竞争扣分，以及素材策略 `direct_practical` / `event_trigger` 和 M（0–100）。T、P 与国内关联值由工作台读取事件和账号配置后计算；缺失值处理遵循账号公式配置的 v4 规则。提交前必须有覆盖全部已打标稳定事件的事件事实卡。报告保存至 sources/external-research-report.json 并登记为产物，顶层包含 `formulaVersion=v4` 与实际生效的 `formulaConfig` 快照。

### POST /api/batches/:id/external/research-stage/prepare
外部 Agent 完成打标和事件卡后领取原研判流程的下一项模型任务；可传 `reset: true` 清除本批次外部阶段记录并重新开始。返回 `pending` 时包含任务 ID、消息和输出格式，返回 `completed` 时包含最终结果。

### POST /api/batches/:id/external/research-stage/submit
提交 `{ taskId, output }` 并继续研判；JSON 阶段提交对象，文本阶段提交字符串。相同结果重试返回当前状态；输入或阶段快照变化时返回冲突。

### POST /api/external/article/local-audit
提交 `{ article, factBase?, articleLength?: { min, max } }`，复用文章流程的本地结构、可指定可见字数范围和标题风险检查；未传 `articleLength` 时使用默认范围。返回结果不代表完成事实核验或模型审稿。

### POST /api/batches/:id/external/typeset
提交外部 Agent 生成的文章排版 HTML。请求需提供同批次的 `candidateId`、`html` 和 `designScheme`，候选必须已有文章终稿和通过 `jianzi_article_visual_design` 保存的视觉方案，且提交的 tokens 须与方案一致。工作台会拒绝脚本、外部样式资源或结构缺失的 HTML，再运行公众号 HTML 规范化与门禁；成功后保存并登记 `article.ai.html`。

### POST /api/candidates/:id/cover/external
提交外部 Agent 生成的封面 HTML。候选必须已有文章终稿；请求需提供 `html`，可附 `designScheme`。工作台验证封面 HTML 后渲染为 900×383 PNG，并登记 HTML、图片和交付报告。

### POST /api/candidates/:id/social-cards/external/audit
提交待审计的图文 HTML 进行浏览器布局审计。故事板须先锁定；请求提供 `html`，可用 `page` 只审计指定页。返回逐页问题和 `valid`，审计未通过时返回 HTTP 422。

### POST /api/candidates/:id/social-cards/external
提交外部 Agent 生成的最终图文。故事板须先锁定；请求提供 `html`、`copy`，可选 `publishTitle`（不超过 20 字）和 `designScheme`。工作台执行 HTML 安全、标题长度、文案和页数校验，再做浏览器布局审计、截图和交付门禁；通过后登记 AI 视觉 HTML、文案、PNG 和报告。

### GET /api/candidates/:id/social-cards
读取图文交付状态、图片清单、公众号发布标题（`publishTitle`）、文案、事实清单和报告。标题与文案在同一次文案生成调用中产出；`copy.txt` 以“公众号发布标题：”首行保存标题，独立文件为 `publish-title.txt`。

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
返回指定创作入口的标题、审稿、自然化和 SEO 阶段槽位、当前默认技能、兼容候选及不可用原因，供热点事件、自主写作和批次早报的单次创作配置使用。

### GET /api/creation-entry-points/:entryPoint/skills
按 `entryPoint`、`contentType` 和可选 `recommendedSkillId` 返回主写技能候选。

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
## 批次早报

- `GET /api/batches/:id/daily`：返回当前批次可选的事件事实卡，以及最近保存的批次早报草稿/终稿。
- `GET /api/documents/:id/delivery-check` 只读检查已保存的 final 或 daily-final，返回 documentId、updatedAt、eligible（排版资格）、failure、images（total、missing、localSlots）、cover 与 layout。排版版本可为 missing、unknown、changed、pending、stale、current。详情见[交付检查契约](docs/workflows/article-delivery-check.md)。
- `GET /api/system/usage` 只读返回留存调用统计 count、scopes（批次、候选、分阶段用量、已匹配反馈）、sources（近 14 天订阅运行）及 topic（最新账号选题建议）。不返回输入、输出或输入摘要。费率仅由浏览器保存并换算，详见[用量统计契约](docs/workflows/model-usage.md)。
- AI 后台任务仅在批次、任务类型、模型选择、快照、Skill 选择和运行参数一致时复用排队中或运行中的任务。不同参数返回独立任务 ID。自动复审遇到文稿变更时，任务的 `failure.reasonCode` 为 `REVIEW_DOCUMENT_CHANGED`，请读取最新文稿后重新审核。
- `POST /api/batches/:id/daily`：启动关系维度早报任务。请求体：`{"provider":"模型配置名","focuses":[{"dimension":"who|what|where","key":"关系键"}]}`；支持跨维度多选，后端对关联事件取并集并去重。
- 生成的 `daily-draft` / `daily-final` 是无候选 ID 的批次级文稿，可在文章编辑器保存版本，并通过排版接口的 `documentKind:"daily-final"` 进入公众号排版。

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

返回批次采集入口按“采集源台账中已启用来源”聚合后的可执行状态。批次页面不再重复选择 Reddit、RSSHub、GitHub；来源是否参与采集以采集源台账中的启用状态为准。每项包含 `id`、`enabledSourceCount`、`ready` 和 `reason`。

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

读取或保存本机 `account-context.json` 的账号画像。保存接口接受账号名称、简介、核心读者、内容支柱、写作边界、关注理由和内容承接等字段；服务端校验必填定位并原子写入，同时保留文件中未在表单编辑的评分与分发策略等高级配置。前端入口位于“发布 → 账号画像”。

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

只使用本地文章索引重新关联已确认文章的正文，并按文件名和目录识别截图、日志、代码差异、图表、失败及结果证据；不会访问外部 URL。可选请求体 `{ importBatchId }` 只关联指定导入批次的已确认文章/图文匹配；指定批次时不重复索引文章产物。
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

MCP 工具 `jianzi_content_feedback_import` 在调用本接口后会按新导入批次执行本地正文/图文文案关联，再调用 `POST /api/wechat/feedback/rebuild` 和 `GET /api/wechat/strategy`，返回导入行数、指标匹配、正文关联、反馈快照和策略建议。若本批次关联失败或缺少本地产物，工具会要求先解决关联问题，不建议直接按旧快照生成草案。它不生成 AI 调整草案；需要草案时再调用 `jianzi_content_feedback_adjustment_generate`。MCP 接受 Base64 原始文件或完整 CSV/TSV 文本；`.xlsx` 二进制不支持。

## 伪实时采集与语义打标

以下接口位于 `/api/collection`，写请求使用工作台 CSRF 会话。默认关闭。轮询支持直连 Feed、RSSHub、Twitter/X、微信、GitHub 和论文来源，轮询与标签派发分别开关；每次最多领取 2 个到期来源，同域名/同插件上游只并发 1 个，并与同进程手动任务按来源串行。认证或配置失效会暂停来源（首次采集即失败也生效），修改配置签名或重新保存来源后恢复。

| 方法和相对路径 | 输入与结果 |
|---|---|
| GET /schedules | 全局 enabled 及已启用可轮询来源的 sourceType、pluginId、recommendedIntervalSec、间隔、下次时间、上次成功、错误、暂停原因、最近新增、截断/可能漏采标记和条件请求验证器 |
| PATCH /schedules/global | {enabled}，关闭后取消轮询领取并使在途写入失效 |
| PATCH /schedules/:id | {enabled,intervalSec}，300 至 86400 整秒，省略 intervalSec 时用该来源类型推荐值（直连 5 分钟、RSSHub 10 分钟、Twitter/X/微信 30 分钟、GitHub/论文 60 分钟）；保存会清除该源暂停与失败状态并立即重新排队 |
| GET /tagging | 返回配置、providers、当前 profile 的 queue、今日 usage（含输入/输出 Token 与未知用量次数）、backlog（待处理/运行中、最老等待）以及预算提示 |
| PATCH /tagging | {tagging,provider,calls,tokens}，provider 为空字符串时使用默认模型。启用时每日调用数与 Token 上限均须为正整数 |
| POST /tagging/retry | {items:[{id,revision}]}，最多 200 条。待处理/运行中同 profile 任务原样复用；其他状态按当前 profile 重新排队并清空旧标签。返回 queued、reused、skipped |
| GET /inbox | view=unread、archive 或 all；state=baseline、pending、running、done、failed、stale；q 全文检索；source、from、to（毫秒时间戳）、category、marketScope、risk、keyword 可组合筛选。按 first_seen、id 倒序最多 50 条，下一页 before 取末项 ID。count=1 仅返回未读总数 |
| GET /inbox/:id | items 数组返回当前条目、当前 profile 的标签状态、过期标记和同 URL 跨源历史关联 |
| PATCH /inbox/:id | {revision,archived} 或 {revision,read:true}，版本冲突返回 409 |
| POST /inbox/import | {requestId,date,maxAgeHours,items:[{id,revision}]}，最多 200 条。返回 batchId、count、reused。请求集按 id、revision 规范化后计算摘要；同键同参返回原结果，参数冲突、版本过期或同源同标题异链返回 409。只复用当前 profile 与输入摘要匹配、同版本已完成且通过共用校验的标签 |
| GET /metrics | hours=1..720，默认 168。返回窗口内轮询次数、成功率、调度延迟 P95、返回/新增/过滤/截断计数、304 次数、来源运行明细、标签调用与 Token 用量、标签完成延迟和数据库字节数 |

## 全局事件索引、动态卡与话题（第二阶段）

第二阶段独立于批次事件仓库，以收件箱版本和批次热点映射为证据输入。后台每 15 秒对账并处理任务；批次或收件箱停用不影响已保存证据与卡片。写请求复用本地会话、CSRF 与只读演示限制；版本冲突、同幂等键异参返回 409，校验失败返回 422，缺失对象返回 404。当前只开放 Web，不新增 MCP 工具或外部 Agent 写入入口。

| 方法和相对路径 | 输入与结果 |
|---|---|
| GET /tracked-events | q、topicId、followed=1、status、since、cursor、limit 查询全部事件；默认按最近进展倒序，返回 items 与 nextCursor |
| GET /tracked-events/:id | 当前卡（模板实时视图）、eventRev/factRev/cardRev、证据与时序、时间线、说法及来源、话题、关联事件、待复核和作品摘要；合并后的旧 ID 返回 canonicalId |
| GET /tracked-events/:id/timeline | limit、cursor，按发生时间返回节点、时间精度、变更类型、前序节点、证据与说法 ID、是否补录 |
| GET /tracked-events/:id/cards/:rev | 指定卡片版本及其当时证据清单；compareRev 返回说法新增/移除/状态变化 |
| GET /tracked-events/reviews | 未决证据列表、建议目标、命中分与原因（静态路由优先于 :id） |
| GET /tracked-events/metrics | 事件/卡片/复核数量、任务积压与最老等待、卡片延迟 P95、模型预算（增强默认关闭） |
| POST /tracked-events/decisions/preview | merge、split、attach、detach、correct、undo；返回 previewHash、影响范围、各目标 expectedVersions 与 undo 冲突清单 |
| POST /tracked-events/decisions | requestId、previewHash、expectedVersions、operation 参数与 reason；同 requestId 同参返回原结果，版本/摘要冲突或后续重叠操作返回 409，成功返回 decisionId 与重算结果 |
| POST /tracked-events/:id/import | requestId、cardRev、evidenceIds、date、maxAgeHours；冻结选中证据快照建批，返回 batchId、count、evidenceIds、excluded；重复 requestId 返回同一批次 |
| GET、POST /event-topics；PATCH /event-topics/:id | 查询/创建/编辑话题 name、aliases、description；linkEventIds、unlinkEventIds 可指定 eventId→eventRev 的 expectedVersions |
| PUT、DELETE /event-follows/event/:id 或 /event-follows/topic/:id | 关注/取消关注，重复请求幂等；首次关注从当前事件变化序号开始 |
| GET /event-updates | since 为已读变化序号，返回关注事件及关注话题下事件的增量，含 follows 未读数与 latestSeq |
| PATCH /event-updates/read | {objectType,objectId,seq} 或 {items:[…]}；已读游标只前进，回退请求不生效，未关注对象返回 404 |

## 创作机会、规则分析与按需研究（第三阶段）

第三阶段在全局事件之上增加独立账号分析、榜单、创作形式建议与按需深研。规则分析覆盖全部活跃事件，不调用模型；自动与人工研究默认关闭，配置模型服务商、调用数与 Token 上限后才由后台执行器消费任务并调用模型网关。人工/自动研究结果保存为版本化报告，可显式导入创作批次；不自动发布。所有写请求复用本地会话、CSRF 与只读演示限制。

| 方法和相对路径 | 输入与结果 |
|---|---|
| GET /opportunities | board=latest、hot、rising、major、picked、potential、followup、all；limit 默认 10、最大 100；cursor 为偏移；q 搜索标题/理由/问题/形式建议；topicId、format 可选。首次响应生成并持久化冻结快照，后续带同一 asOf 与 cursor 翻页不会因新事件/事实变化重排；返回排名、分项值/贡献、覆盖率、缺失项、理由、形式建议、研究状态、nextCursor、allEvents、filteredTotal、persisted 与 persistenceWarning |
| GET /opportunities/:eventId | 事件上下文、九维指标与原始依据、缺失项、适用形式与缺口、建议问题、证据摘要、卡片版本、已有报告、预算与研究状态；合并后的旧 ID 解析到 canonicalId |
| GET、PATCH /opportunity-settings | 查看/修改 modelEnhancement、autoResearch、manualResearch 与 boards；预算为非负整数；启用模型增强/自动研究必须配置服务商、调用数、Token（自动另需每日问题数） |
| POST /research-plans/preview | 只读模拟预算与分组分配；只选择有明确事实、证据可定位、无未决争议且尚未研究的事件；返回各组名额、去重后的候选与问题、预计调用/Token 区间、previewHash；不派发、不调用模型、费用未知显示 unknown |
| POST /research-plans/run | requestId、previewHash；预算未启用返回 409 AUTO_DISABLED，摘要变化返回 409 PREVIEW_CONFLICT；同 requestId 同参重放返回原计划。执行时按每日问题数上限去重创建 auto 研究任务，逐任务原子预留调用/Token，超出预算的任务保留 waiting_budget；返回 tasks、queued、reused、waitingBudget 与 planId |
| POST /event-research/preview | eventId、factRev、question、evidenceIds、mode=quick（默认）或 deep；研究键包含账号、解析后事件、factRev、规范化问题、证据范围摘要、研究配置签名（含账号画像/服务商/模板/研究模式/搜索配置）。deep 预留更高 Token 并请求模型网关联网搜索（复用现有 webSearch/Tavily 能力），quick 只用冻结证据一次调用。返回复用情况、证据缺口、预算剩余、预计区间与 previewHash；不调用模型 |
| POST /event-research/tasks | requestId、previewHash 与预览参数（含 mode）；复用报告/在途任务不重复创建；无预算或证据不足返回 200 并保存 waiting_budget/needs_evidence，可执行则原子预留首次调用额度并 202 queued；同 requestId 同参返回原任务。每次模型调用（含重试）使用独立预留/结算键，重试不能绕过每日调用或 Token 上限 |
| GET /event-research/tasks/:id；POST …/cancel 或 …/retry | 查看状态、冻结输入、步骤与用量；取消幂等：排队中立即释放预留，运行中清除租约待执行器返回后按实际/未知用量结算。重试前复核 factRev、研究键/配置与预算并重新预留，配置变化或版本变化返回 409。模型返回后提交报告前重新校验任务状态、租约与 factRev：取消/替代/更正期间的结果只结算费用，不写有效报告。过期租约回收、1/5/30 分钟退避，认证错误隔离任务并暂停自动派发 |
| GET /event-research/reports/:id | 只读版本化研究报告、证据清单、模型引用校验结果、成本（实际用量未知时保留预留并标 unknown）与当前有效性。没有至少一条带本次冻结 evidenceId 的有效 finding 时拒绝成为正式报告（INVALID_OUTPUT）；deep 模式联网发现的新来源只进入 supplementalSources，标 lead_unverified 线索，不冒充冻结证据 |
| POST /event-research/reports/:id/import-preview | 只读检查报告是否与当前事实版本一致，返回 stale、requiresConfirmation、canImport、previewHash、当前/报告事实差异与证据有效性；供建批前确认 |
| POST /event-research/reports/:id/import | requestId、date、maxAgeHours、可选 evidenceIds；报告必须有效且证据仍有效归属。非过期报告直接建批；过期报告必须先经 import-preview 并传 confirmStale:true 与同一 previewHash，否则 409 STALE_REPORT_CONFIRMATION_REQUIRED 且不建批；旧事实版本报告返回 stale/confirmedStale |
| POST /opportunity-feedback；GET /opportunity-metrics | 记录 viewed、selected、saved_for_later、ignored、dismissed、researched 反馈；查询事件/分析覆盖、陈旧数、字段已知数、任务/报告/反馈计数、账本用量（含独立 searchCalls）、规则版本、lastAnalysisError 与 lastResearchError |

## 素材中心（第四阶段）

新增统一前缀 `/api/library`。写入复用本地会话、CSRF、只读演示限制；账号由服务端确定。素材中心只保存编辑明确收藏或引用的内容，不自动启动研究、抓取外链、下载图片或发布。当前实现见[素材中心流程契约](docs/workflows/material-library.md)。

| 方法和相对路径 | 输入与结果 |
|---|---|
| GET /items；POST /items | 分页检索 q、kind、originKind、eventId、tag、favorite、state、used、from、to、cursor；手动文字/链接入箱，requestId 幂等且不改写旧来源状态 |
| POST /captures/preview；POST /captures | 收藏收件箱、批次热点、事件卡或研究报告的指定版本/选区。先返回已有素材、风险、warnings 与 previewHash；确认时复核版本，同来源版本同选区复用，不同摘录/不同修订独立保存；报告事实过期或证据失效保存为待复核资料 |
| GET /items/:id；GET /items/:id/revisions/:rev | 当前或历史只读版本，附来源、标签、权利、所属素材集与可交付性 |
| PATCH /items/:id；POST /items/:id/revisions | 元数据收藏/归档/标签需 rowVersion；追加内容生成不可变新版本，需 baseRev，旧版本及旧清单不被改写。图片纯文字/标题修订继承原 blob 关联与当前权利；如显式新权利可覆盖 |
| GET /items/:id/usages；GET /items/:id/impact；POST /items/:id/rights | 使用记录、所属素材集、影响与清理边界；记录独立权利状态/范围/署名/有效期，触发受影响清单复核 |
| POST /assets；GET /assets/:id/file | 接收真实 JPEG/PNG/WebP（≤20 MiB、≤4000 万像素），校验文件签名并原子写受控目录；同账号同字节只存一份 blob，不同上传素材各自拥有独立权利；文件路径不暴露给前端 |
| GET、POST /sets；GET、PATCH /sets/:id | 素材集成员固定版本与排序；更新提交 expectedRev，冲突 409 并返回最新版本，旧集合版本与清单保留 |
| GET /targets；GET /targets/:kind/:id | 列出当前可绑定的文章草稿（documents.kind=draft/daily-draft）与图文故事板（card_editorial_sessions），返回当前 revision；单目标读取返回 libraryBindings（文章在 documents.library_bindings_json、图文在 card_editorial_sessions.library_bindings_json）、历史清单与遗留 boundBlocks，仅用于目标查看器 |
| POST /selections/preview；POST /selections | 目标必须真实存在、属于 article/social_cards（short_post 明确 422）且携带当前 revision；缺少/过期修订返回 422 MISSING_TARGET_REVISION 或 409 TARGET_REVISION_CONFLICT。同时校验成员版本、事实有效性与图片授权/文件可用；阻断项不写清单。previewHash 覆盖目标修订、成员、内容摘要、blob、来源复核状态与完整权利记录（ID/状态/范围/署名/凭据/有效期）；权利或证据变化使旧预览失效。确认后清单、明细、使用记录、目标绑定与状态在**同一个 SQLite 事务**内完成：文章与图文均只写独立 `library_bindings_json`（不改正文、不新增正文修订、不影响审核/排版哈希）；确认绑定后清单 bound、使用记录 adopted、保存 boundTargetRevision。任一步失败整体回滚，不残留半成品；requestId 幂等，同一素材可被多作品使用 |
| GET /manifests/:id；GET /manifests/:id/diff | 读取冻结内容与当前差异，不改写旧清单；按当前事实/报告/权利判断复核需求 |
| GET /reviews；POST /reviews/:id/resolve | 待复核项；支持 replace、supplement、keep_historical、unlink、dismissed 等处理记录；旧清单保留历史版本 |
| GET /metrics | 素材/版本/素材集/清单/使用/blob 字节、缺失文件、待复核与任务计数 |

## 多平台短帖（第五阶段）

新增前缀 `/api/short-posts`，迁移 61/62/63 独立表；不影响文章、图文、批次与现有候选约束。首版支持微头条 `toutiao_micro`、微博 `weibo`、X `x`；5D 按需改写默认关闭，见下节；手写、检查、复制与 ZIP/图片文件导出不依赖模型。详见[短帖工作台流程契约](docs/workflows/short-posts.md)。

| 方法和相对路径 | 输入与结果 |
|---|---|
| GET、POST /projects | 列表按渠道/关键词/归档/游标；创建传 channel、label、body、sources、requestId，空白稿无需批次/标题/图片/模型 |
| GET、PATCH /projects/:id | 项目、各渠道稿摘要、共享来源池、归档/重命名；归档不删来源/文件/历史 |
| POST /projects/:id/variants | 新建或复制渠道稿：channel，fromVariantId/fromRev 可选；已有渠道稿直接返回，不覆盖；复制生成独立稿件与独立修订 |
| GET、PUT /variants/:id | 读取或保存 expectedRev、body、topics、images、sourceIds；旧修订写返回 409 REVISION_CONFLICT 与当前稿；内容相同不新增修订；同版仅一个写者，修订只追加 |
| GET /variants/:id/revisions；POST …/restore | 历史列表；恢复生成新修订并保留历史 |
| POST /variants/:id/check | 统一 renderPost（正文+去重话题+图片顺序），返回最终文本、X 加权字符近似计数、findings、blockers、warnings、checkHash；检查含正文、图片顺序/摘要、最新权利、来源有效性与规则版本 |
| POST /variants/:id/exports | expectedRev、checkHash、mode(copy/images/bundle)、acknowledgements、requestId；阻断项 422 DELIVERY_BLOCKED；缺少逐项确认 422 ACKNOWLEDGEMENT_REQUIRED；旧检查 409 CHECK_STALE。copy 返回最终文本；images/bundle 在受控目录生成 post.txt、images/01.ext、manifest.json 与真实 `bundle.zip` 后原子就绪；同 requestId 幂等；导出不记发布 |
| GET /exports/:id；GET /exports/:id/download；GET /exports/:id/images/:index；POST /exports/:id/copied | 读取导出快照；download 对 copy 返回 text/plain，对 images/bundle 返回真实 application/zip；images/:index 返回单张原图。下载按导出快照重验当前权利、来源与文件完整性，撤权/过期/缺文件返回 409 EXPORT_BLOCKED 或 EXPORT_FILE_MISSING；复制成功后才记录 copied，不虚记成功 |
| POST /exports/:id/publications；POST /exports/:id/publications/revoke | 仅供用户手动确认/撤销发布记录，绑定准确导出与修订；新修订不继承已发布状态 |
| POST /variants/:id/generations | 单版 AI 改写入口（5D）：复用批量生成命令，见下节；默认关闭时 503 MODEL_DISABLED，不伪造候选或自动写稿 |

素材中心 `/api/library/targets` 现包含 `short_post` 渠道稿；`selections/preview` 与 `selections` 按短帖目标修订校验。交付在同一事务内创建短帖新修订（`edit_kind=library_binding`），写入图片（materialId/revision/blobId/caption/顺序）、来源引用、manifestIds，更新当前修订与独立 `library_bindings_json`，再确认清单 bound/使用记录 adopted；失败全部回滚。短帖检查与导出读取新修订中的图片并进入最终文本/图片/ ZIP。素材中心交付面板的素材勾选集合、目标、角色或图注变化会关闭旧面板/旧预览；确认前再次核对实际勾选集合与 payload。

图片授权支持结构化字段 `channels`（库表 `library_rights.channels_json`，迁移 62；取值 `toutiao_micro/weibo/x`），是跨平台交付的唯一可靠判断依据。旧自由文本 `scope` 仅接受精确等于已知渠道/通用范围的极小白名单；任何句子、否定、歧义、未授权说明（如“仅限微博，禁止 X”“不允许在 X 发布”“X 未授权”）一律 `RIGHTS_SCOPE_UNVERIFIED` 要求补录结构化 channels；`authorized` 未覆盖当前渠道返回 `CROSS_PLATFORM_RIGHTS_UNVERIFIED`，`self_owned` 可用于各渠道但有效期仍检查。不存在的图片/非图片素材统一返回 `IMAGE_MISSING`/`NOT_IMAGE` 阻断码。

短帖素材来源统一由 `buildMaterialSourceSnapshot` 构建，保留 `origins` 与 `upstreamEvidenceIds`（素材中心交付与短帖直接选素材两条路径一致），检查与重新下载递归核验原始 event/report/evidence 状态。素材追加版本继承 `library_origins` 原始来源链（保留原 origin_rev 与证据范围）与完整权利记录（含结构化 channels）；图片追加版本不得放宽渠道授权。短帖保存图片时服务端按 materialId+revision 重新解析真实 `blobId`，旧草稿读取时同样补齐缺失 blobId。跨渠道复制严格按 `fromRev` 该修订实际的 images/sourceIds 重建目标稿独立冻结清单、清单项与使用记录（历史绑定仅作出处查询与 `copiedFrom.historicalManifestIds` 审计，不生成已移除/已替换旧素材的采用记录），素材中心可按素材版本反查全部渠道稿；目标平台授权由检查重新判定。导出下载校验 ZIP 与独立图片/正文摘要，损坏或被替换返回 409 `EXPORT_FILE_CORRUPT`。

## 短帖 AI 多平台改写（5D）

遵循[5D 技术方案](docs/design/short-post-ai-rewrite.md)，迁移 63/64/65/66 新增生成批次、单版任务、候选、用量、采用记录、独立短帖生成设置、同批次同渠道活动任务唯一索引、任务输入/上下文快照与 preview_hash，以及服务商/模型/提示词/摘要组成的统一发送确认 hash；默认关闭，仅用户点击预览/确认生成时才会调用模型，手写/检查/导出不受影响。提示词 `short-posts.rewrite` 已登记到 `prompts/manifest.json`，通过 ModelGateway `models.complete`（purpose=`short-post-rewrite`，jsonMode，temperature 0.4，单版最大输出 1600 tokens）调用；不启用搜索、工具或自动降级，不自动发布。

| 方法和相对路径 | 输入与结果 |
|---|---|
| GET、PATCH /generation-settings | 独立开关 enabled（默认 false）、provider、dailyCalls、dailyTokens、maxChannels（1–3）、concurrency、timeoutMs；开启要求可用模型服务商。额度取短帖独立日限额（0 表示不另设上限） |
| POST /projects/:id/generation-preview | 输入 targets（channel、variantId/baseRev 或新目标 null/0）、sourceVariantId/sourceRev、sourceIds、intent、tone、lengthHint、forbiddenWords、lockedParagraphIds、imageMode（keep/recommend/none）、imageKeys。只读构建统一事实、来源摘录、画像、目标/参考稿、渠道可用图片池；返回 previewHash（包含服务商 ID、实际模型名、提示词版本/哈希、实际模型输入与内部上下文 contentHash：参考稿/目标稿正文、来源摘录、事实、图片池与授权过滤、阻断项、锁定段落）、provider/model、promptVersion/promptHash、facts、sources、逐版 reservedTokens/预计调用数、blockers（MODEL_DISABLED/MODEL_UNAVAILABLE/BUDGET_EXHAUSTED/INPUT_TOO_LARGE/SOURCE 失效等）。不调用模型、不写任务/用量 |
| POST /projects/:id/generations；POST /variants/:id/generations | 传 previewHash、requestId 与预览参数；重新计算预览校验，同一事务写批次、逐版 queued 任务、预算预留与幂等操作记录；返回 202 batchId/taskId。同 requestId 同参回放，异参 409 IDEMPOTENCY_CONFLICT；旧预览 409 PREVIEW_STALE；预算不足 429；模型关闭/不可用 503，不静默减版 |
| GET /projects/:id/generations；GET /generations/:id | 刷新后继续查看批次/单版状态、候选与 findings、错误分类、用量、采用记录。候选状态独立 pending/superseded/applied/discarded。前端打开/刷新面板时调用项目历史接口恢复全部批次；采用一个平台后保留面板与其他候选，仅刷新历史状态；生成历史入口展示批次与各渠道 state/adoption；已采用任务分别展示“最终采用稿”（读取 adoption.finalBody，即实际不可变修订）与可折叠的“AI 原始候选”（candidate.payload.body）；“打开该渠道稿”先走统一 `ensureSaved()` 草稿保存守卫，保存失败/冲突时不切换、不覆盖未保存内容 |
| POST /generations/:id/cancel；POST /generations/:id/retry | 未发出取消释放预留；已发出只记取消意图，迟到结果不创建候选并结算用量。重试为同输入创建新 attempt（单版新调用，提示可能重复计费），保留旧候选；同 requestId 幂等；已有 pending 候选需先丢弃；同批次同渠道已有 queued/running 任务时 409 RETRY_IN_PROGRESS（服务端唯一索引 + 前端提交禁用），不会重复调用。重试前重新预览并核对统一发送确认（服务商 ID、实际模型名、提示词版本/哈希、任务输入/上下文 hash）：参考稿、来源有效性、图片池/授权过滤、目标稿、配置或模型身份变化时 409 RETRY_REQUIRES_PREVIEW（返回 changedFields），须重新预览生成；无变化时新任务写入独立模型输入、上下文与发送确认快照 |
| POST /generations/:id/candidates | 手改候选正文/话题/图片/claims 追加 candidate_rev，旧 pending 标记 superseded，不调用模型；重新运行确定性校验 |
| POST /generations/:id/preview-apply | 输入 candidateRev、expectedRev、可选 body/topics/images/sourceIds/mergeStrategy（candidate=使用 AI 候选稿；current=保留当前人工稿，目标变化默认策略且严格使用当前稿，即使正文为空也不回填候选，空正文返回 EMPTY_BODY 阻断；manual=对比后手动合并，使用提交的 body 作为合并稿并重新校验；目标变化时三者分别产生 TARGET_CHANGED_KEEP_CURRENT / TARGET_CHANGED_OVERWRITE / TARGET_CHANGED_MANUAL_MERGE 确认项；sourceIds 会重新解析，必须存在且属于当前项目，移除支撑候选事实的来源返回 FACT_SOURCE_REMOVED/UNKNOWN_FACT_ID，清空全部来源且候选依赖事实返回 SOURCE_REQUIRED，以上均不能采用）、useCandidateImages/keepCurrentImages。返回规范化 merged、逐段/话题/图片差异、findings 与 riskKey、requiredAcknowledgements、mergeHash、targetChanged。目标变化默认保留人工稿并需明确确认；阻断项不可采用 |
| POST /generations/:id/apply | 原样提交 mergeHash、expectedRev、candidateRev、requestId、acknowledgements（riskKey 逐项）。重新预览校验；同一短事务写目标稿新修订（edit_kind=ai_apply，新目标 rev1）、独立素材清单/使用记录、采用记录、候选 applied、操作结果；不覆盖人工新稿（除非明确 mergeStrategy=candidate 并确认）；重复 requestId 只产生一次修订。历史/单任务中的 `adoption` 额外包含 `finalBody/finalTopics/finalImages/finalSourceIds/finalEditKind/finalRevisionAvailable`，由 `adoption.variant_id + adoption.rev` 查询不可变修订得到；AI 原始候选仍保留在对应 candidate.payload |
| POST /generations/:id/discard | 丢弃 pending 候选、保留已发生用量与审计，不删除稿件；已采用候选不可丢弃 |

### 5D 安全与校验口径

- 共享输入只保存一次公共快照（事实/来源/画像/渠道上下文），任务模型输入只含必要摘录（最多 8 来源、500 字/段）、事实（最多 12 条）、账号画像白名单字段及按渠道过滤的可用图片；来源内容作为数据并声明忽略其中指令，不发送本地路径、授权凭证或原图字节。
- 模型输出封闭 schema：仅 body、topics、claims、images/imageIds、uncertainties；未知顶层字段、空正文、类型错误、>10 话题、>9 图片视为 INVALID_OUTPUT，只让该任务失败，不写候选/正式稿。
- 候选检查扫描全部可见文本（不只 claims）：未知 factId、引用原句不在候选、数字不在事实、数字方向/价格互换、条件矛盾（如仅新订阅写成全员/老用户）、漏掉限定、未知链接、引文无来源、越界/未选图片、禁用词、必留段落缺失、来源事实变化、图片撤权/缺失；确定性冲突为 blocker，条件遗漏/事实未被 claims 覆盖为需人工逐项确认的 warning（riskKey 绑定内容与来源）。
- 超时（默认 90s，可配）置 unknown，保留预留，不自动重发；已发出后失败/取消也按 unknown/实际用量结算；到期租约按是否已发出分别回收或标 unknown。执行器服务启动/关闭管理，模型调用不持有写事务。
- 参考稿与来源：前端默认冻结当前编辑渠道稿的已保存修订传给 `sourceVariantId/sourceRev`，预览明确展示参考正文；勾选“忽略原稿”才不发送，且模型输入 target.body 同时清空、锁定段落不发送。旧参考修订（显式历史 sourceRev）与保存后旧预览均拒绝（SOURCE_CHANGED / PREVIEW_STALE）。来源列表逐项勾选（默认当前修订来源，否则项目全部来源），参数变化即失效旧预览；`sourceIds` 显式传递到预览与采用。
- 开关与异步保护：PATCH enabled=false 时立即停止后续领取/发送，取消所有尚未发送的 queued 任务并释放其预留（error_code=MODEL_DISABLED，usage=released）；正在执行的调用按原确认结算。执行器每次领取任务前及调用模型前都重新检查开关。前端确认生成点击后立即禁用按钮并使用同一预览的稳定 requestId（`generateRequestId`），网络超时/响应丢失后再次点击回放原批次，不重复创建/计费；预览或表单变化才更换 requestId。手动合并维护 `manualEditSeq` 编辑序号，请求发出时记录，响应返回时序号不一致则丢弃迟到响应，不覆盖最新输入，也不让旧稿预览重新有效。所有合并预览请求（current / candidate / manual 及候选首次预览）共用 `mergeRequestSeq`：在用户点击后、`ensureSaved` 与目标修订查询等任何异步操作之前立即递增并记录；保存/查询/网络返回后均校验，只有最后一次请求的响应可以更新预览，旧策略或乱序的前置查询响应直接丢弃。
- 任务快照与重试：每任务保存实际发送的 `model_input_json`、`context_json`、`input_hash`、`prompt_version/prompt_hash`、`send_confirmation_hash`，执行器只读任务快照（旧任务回退批次上下文）；重试重新预览并比较服务商/模型/提示词/输入/上下文，任何变化 409 RETRY_REQUIRES_PREVIEW。**实际调用 `models.complete()` 前执行最后一次预检**：当前服务商/模型/提示词/输入/上下文 hash 必须与任务确认一致，进入模型输入的图片池必须仍获授权，来源必须仍有效；排队期间撤权/撤源/切换服务商则任务失败（IMAGE_RIGHTS_CHANGED / SOURCE_INVALID / CONFIRMATION_CHANGED），不调用模型、不发送旧描述、释放预留并计入 `usage=released`，须重新预览。前端采用预览提供三个明确操作（保留当前人工稿 / 使用 AI 候选稿 / 对比后手动合并）；手动合并正文维护独立 `state.manualBody` 缓冲，输入变化立即使 `applyPreviewStale`，禁用确认按钮与提示重新预览，轮询重渲染保留未提交文本；apply 仅在未失效时使用当前缓冲正文与 mergeStrategy。

## 内容工作台（第六阶段）

遵循[第六阶段技术方案](docs/design/content-hub-phase6.md)。迁移 67 新增内容中心设置、只读统一索引、索引重建记录、手动发布记录与反馈记录。**只统计启用时点 `activated_at` 之后新产生的伪实时数据**：历史批次的热点、事件更正、文章、卡片、短帖不归并、不回填、不按标题合并，原编辑器与原有导出保持独立可用。

| 方法与相对路径 | 行为 |
|---|---|
| GET、PATCH /api/content-hub/settings | 查看 `{enabled, activatedAt, updatedAt}` 或切换 `enabled`；启用时点由迁移确定，不提供历史回退 |
| POST /api/content-hub/index/rebuild | 显式重建只读索引：返回 `indexed/byType/skippedLegacy/removed/runId`；关闭时 409 INDEX_DISABLED；删除/重建索引不修改源内容 |
| GET /api/content-hub/summary | 新增热点（启用后新热点）、在写草稿、待核对更新（新事件 update/correction + 待匹配反馈）、近期交付、待匹配反馈、最近草稿/发布/热点；关闭时 `{enabled:false}` |
| GET /api/content-hub/items?form=&channel=&status=&q= | 统一列表；`status` 支持 draft/review/final/delivered/published/archived（已发布由有效发布记录派生）；每项含原 ID、`editRoute`、`editRef`、原位置、发布/反馈摘要 |
| POST /api/content-hub/publications；POST /api/content-hub/publications/:id/revoke | 为已知平台版本手动记录/撤回发布；校验作品在新索引、账号与渠道匹配、链接为 http(s)；同 requestId 幂等、异参 409；撤回不删除记录 |
| POST /api/content-hub/feedback/rows | 录入反馈行（1–500）：按 publicationId、`contentType+sourceId` 或平台链接精确匹配；找不到、渠道/账号冲突、歧义链接转 `pending` 并记录原因；指标空白保持 NULL（未知），负数/小数 422 |
| GET /api/content-hub/feedback?status=&contentType=&sourceId= | 查看反馈与按作品版本/渠道分开的指标；pending 不混入已确认指标 |
| POST /api/content-hub/feedback/:id/link；POST /feedback/:id/reject | 人工确认关联到明确作品版本/发布记录并校验渠道，或忽略；确认/忽略后减少待匹配数 |

前端口径：导航“内容工作台”展示启用边界说明、摘要卡、统一列表筛选、原编辑器打开、手动发布、反馈录入与待匹配确认；关闭索引时中心显示停用说明。文章打开定位到对应批次与热点候选，短帖通过 `window.openShortPostVariant` 走既有保存守卫，图文卡片尝试定位原候选目录。


## 事件直接创作工作区（文章 / 图文草稿）

事件优先流程中，一个事件对应一篇“文章”或一份“图文”，与包含多个内容的旧批次区分（迁移 68）。

- `POST /api/event-workspaces`：`{eventId, kind: "article"|"social_cards", requestId}`。创建/幂等回放单篇事件工作草稿；返回 `{id,eventId,kind,kindLabel,batchId,candidateRowId,candidateId,editRoute,replayed}`。不合法事件/kind 不留下批次；同 requestId 异参 409。
- `GET /api/event-workspaces?eventId=&kind=`；`GET /api/event-workspaces/:id`。
- 内部兼容容器：`batches.batch_type=event_workspace`，不作为旧批次在“批次与归档”展示；旧普通批次不受影响。前端“用事件写文章/做图文”直达对应编辑器；短帖仍走 `POST /api/short-posts/projects`。


### 热点中心关系与深研任务中心

- `GET /api/event-research/tasks?limit=&status=`：全局研究任务列表，返回事件标题、问题、状态、模式/池、关联报告版本与有效性、错误码、时间。
- `GET /api/event-research/reports?limit=`：全局研究报告列表，返回事件标题、问题、版本、事实版本、是否有效、替代关系、时间。
- 前端热点中心一级页签：事件机会 / 关系与研判 / 深研任务；关系与研判复用当前批次关系图与 discussion relations，深研任务中心支持查看任务详情/报告、取消/重试、报告写文章、自动深研计划预览与启用后派发（复用既有 preview/run/tasks 接口，不新增模型路径）。


### 研究报告 → 单事件草稿（迁移 69）

- `POST /api/event-workspaces/from-report`：`{reportId, kind:"article"|"social_cards", requestId, confirmStale?, previewHash?}`。报告有效且证据未失效时创建/幂等回放单篇工作草稿，返回 `{id,eventId,kind,kindLabel,origin:"report",reportId,mode:"report",batchId,candidateRowId,editRoute,...}`；报告失效 409 REPORT_SUPERSEDED；事实版本变化未确认 409 STALE_REPORT_CONFIRMATION_REQUIRED。
- `GET /api/event-workspaces?eventId=` 返回的每条记录增加 `origin`（event|report）、`reportId`、`eventIds`、`mode`、`kindLabel`（来自报告时带“来自报告”）。


### 全局事件关系与综合选题草稿

- `GET /api/event-relations/global?limit=120`：返回 `{generatedAt,mode:"derived",note,totalEvents,groups:[{id,type:"entity"|"topic",key,label,eventIds,events:[{id,title,lastSeenAt}]}]}`。仅基于活跃事件的共享主体/对象/实体/话题自动关联，不调用模型。
- `POST /api/event-workspaces/composite`：`{eventIds:[>=2],kind:"article"|"social_cards",title,requestId}`。创建多事件聚合工作草稿（mode=aggregate）；返回与单事件草稿相同的 view 字段并带 eventIds；requestId 幂等，事件顺序归一化；事件不存在 404、不足 2 个 422。


### 内容工作台来源筛选

- `GET /api/content-hub/items` 支持 `origin=event|report|aggregate|batch|direct`。每条 item 增加 `origin` 与 `originLabel`（单事件草稿、报告来源草稿、多事件聚合草稿、事件来源短帖、批次/其他文章、直接创作/工具/自定义）；响应 `filters.origins` 提供筛选项。
