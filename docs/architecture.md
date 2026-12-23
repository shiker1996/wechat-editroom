# 架构总览

> 类别：现状。描述当前代码真实结构，随代码改动同步更新。扩展开发见 [extending.md](./extending.md)，安全边界见 [threat-model.md](./threat-model.md)，接口清单见 [API.md](../API.md)。

「见字」是本地优先的 Windows 单用户工作台：Node.js 24 原生 HTTP（无 Web 框架）+ `node:sqlite`（无原生编译依赖）+ 浏览器端原生 ES Modules（`public/src/`，构建仅做打包）。只监听 `127.0.0.1:4317`。

当前采用“业务能力垂直入口 + 平台基础设施”的垂直架构：`server/` 顶层严格收敛为 `features/`、`platform/`、`shared/` 三个目录。业务调用方从 `server/features/*` 进入，当前有 `research`、`social-cards`、`articles`、`collection`、`batches`、`content-planning`、`materials`、`content-feedback` 八个业务入口；研究、图文、文章、采集、素材和内容反馈的用例按领域归入各自 `application/`，领域规则归入 `domain/`。HTTP、LLM、持久化、任务、工具和外部集成统一位于 `server/platform/`；跨业务纯规则、Schema、渲染和主题位于 `server/shared/`。兼容导出只允许留在对应的 platform/shared 边界内，不再新增旧顶层目录。

## 总览图

![功能架构图](./diagrams/architecture.png)

> 上图由 [LikeC4](https://likec4.dev/) 从 `likec4/model.c4` 实时生成，随架构变更同步更新。

## 启动流程（server.mjs，约 550 行）

1. `loadEnv`（`server/platform/core/env.mjs`）→ `loadConfig`（`server/platform/core/config.mjs`，全部默认值内置，`config.local.json` 覆盖）。
2. 组装单例：`Store`（`data/workbench.db`）、`JobManager`（采集任务）、`ModelGateway`、`AiJobManager`，构造函数传参，无 DI 框架。
3. 路由注册是**顺序链式**：`/api/` 请求先依次经过 `server/platform/http/routes/` 的 11 个路由模块（返回 falsy 则继续），最后由顶层入口决定 404。路由模块只负责 HTTP 适配，业务编排通过显式上下文调用 feature 或平台应用服务。
4. 静态资源只服务 `public/`，路径越界检查 + `no-store`，无 SPA fallback。
5. 引导时异步自启 RSSHub（失败只记日志不阻塞）；端口被占用时探测既有实例 `/api/overview`，已运行则提示退出。非演示模式启动雷达调度与持久化推理队列，服务退出时停止。创作记录任务仍由请求触发。

## HTTP 层（server/platform/http/routes/）

| 模块 | 职责 |
|---|---|
| `model-routes.mjs` | 模型服务商列表、增删、连通性测试 |
| `material-routes.mjs` | 素材捕获、查询、编辑、状态流转与就绪度评估 |
| `content-feedback-routes.mjs` | 公众号导出、内容复盘、反馈上下文与建议 |
| `content-routes.mjs` | 热点、文章、日历、日志、产物柜（含 reindex / preview） |
| `system-routes.mjs` | 最大模块：设置、技能包与插件的安装 / 状态 / 回滚 / 删除、能力槽位、执行日志、RSSHub / Reddit 控制、订阅 CRUD、备份导出 / 校验 / 恢复 |
| `media-routes.mjs` | 配图工作区、排版 `/ai/typeset`、AI 视觉文章封面、文档列表、可视化规划与决策 |
| `article-routes.mjs` | 编辑会（同步与流式）、writer / stage 技能选择、文档修订、来源抓取、`/ai/draft`、`/ai/article` |
| `social-card-routes.mjs` | 卡片编辑会、卡片页 CRUD / layout、social-cards 文件与 ZIP、渠道、仓库巡检、`/ai/social-card` |
| `batch-routes.mjs` | 创作记录 CRUD、采集、排名、社交排名、热点全景和删除影响评估 |
| `candidate-routes.mjs` | 候选池、综合候选、突发素材、自定义图文、自主写作和候选轨道 |
| `task-routes.mjs` | 打标、研究、自动化、事件卡、日报与任务查询 |
| `route-helpers.mjs` | 路由响应、创作记录装饰、事件卡关联、事件事实和文件写入辅助 |

路由目录另含 `system-restore-transactions.mjs`（恢复事务辅助）和 README；它们不计入 11 个 HTTP 路由模块。

两个横切约定：

- **NDJSON 流**（`application/x-ndjson`，每行一个 `{type}` 事件）：`POST /api/candidates/:id/ai/editorial/stream`、`POST /api/batches/:id/custom-social-chat/stream`、`POST /api/batches/:id/tutorial-chat/stream`。
- **确认头**：技能包与插件的变更类路由要求 `x-admin-confirm: TRUSTED-LOCAL-PLUGIN`（`system-routes.mjs` 单点校验），备份恢复要求 `x-restore-confirm: RESTORE`。两者是防误触门禁，不是鉴权。

### 请求处理时序

![主流程时序图](./diagrams/mainWorkflow.png)

> 上图展示了用户点击导航 → 路由分发 → API 调用 → AI/DB 操作（经 Agent Harness `runSkill`）→ 响应渲染的完整时序。

## 平台核心层（持久化与 Run Store）

![持久化层与 Run Store](./diagrams/platformDetail.png)

> 上图展示持久化层：SQLite、20 Repositories、4 QueryServices、统一证据补证使用的 `radar_evidence_snapshots`，以及 schema v61 的 Run / Step / Event / Checkpoint 存储。

### Store（server/platform/core/）

- `store.mjs` 的 `Store` 类是兼容 facade：负责打开数据库、执行启动迁移、组装 Repository/Query Service/Application Service，并暴露旧公共 API；Store 本身不再直接执行 SQL。
- 当前迁移 schema 版本为 v61；Run Store 保存 Agent Run、事件、步骤、checkpoint、恢复租约与工具幂等结果。
- 迁移是**幂等的 `CREATE TABLE IF NOT EXISTS` + `PRAGMA table_info` 探测补列**（无 `user_version`），只增不破；跨版本验收见 `test/version-compat.test.mjs`。
- 整库导入与 `foreign_key_check` 由 `DatabaseRestoreService` 承担，生成快照等领域数据由对应 Repository 存取。
- 同目录：`config.mjs`（部署参数与内置默认值）、`env.mjs`、`workspace-paths.mjs`（`articles/`、`topics/`、`social-cards/` 等产物目录）。模型服务商运行配置由 `extension_settings` 统一持久化；外观主题偏好保存在工作区 `data/appearance-theme.txt`，由浏览器和桌面端共用服务读取与写入。

### 核心实体关系（创作记录 / 热点 / 事件 / 选题）

- **创作记录（`batches`）→ 热点（`hotspots`）**：一批采集 N 条热点，热点 = 一条报道 = 一个原始 URL；每条热点最多一份原文快照（`hotspot_sources`，按 `hotspot_id` 单行覆盖）。
- **雷达事件**：独立于创作记录保存在雷达素材、事件卡、选题及关联表中。`server/features/collection/application/radar.mjs` 管理增量采集、归组、评估与选题，选定后经 `/api/batches/curated` 导入创作记录。每日早报直接读取指定范围内已就绪的雷达事件。
- **创作记录事件无独立实体表**：由 `clusterItems`（`server/features/research/application/research-pipeline.mjs`）按热点的 `eventKey` 标签在读取时实时聚类派生；`event_id = 'E' + sha1(eventKey)[:10]`，由指纹哈希决定，与输入顺序、成员增减无关，重算稳定。事件的持久化产物是事件卡文件（`topics/<创作记录>/sources/event-cards.json`，按 `event_id` 关联）与突发创作记录的 `breaking_analyses` 表。
- **选题（`candidates`）**：普通选题经 `candidates.hotspot_id` 单指一个热点；综合（composite）选题经 `candidate_hotspots` 关联多个热点（成员关系，决定选题归属哪些事件）。选题的"关联事件" = 其成员热点聚类落到的事件（`eventGroupsForCandidate`）。
- **候选级补充来源（`candidate_sources`）**：编辑会中作者粘贴的外部报道链接，抓取快照按 `(candidate_row_id, url)` 覆盖存储；不属于任何热点/事件，由 `eventGroupsForCandidate` 以"用户补充来源"合成分组注入事实基座（与 `hotspot_sources` 的热点级快照并列）。
- **对话资源目录**：`url.fetch` 成功后将正文回填到资源目录；`cap_content_passage_retrieve` 根据 `resourceIds` 解析同一资源的正文，不再要求模型把抓取结果重新拼成另一种资源。资源解析失败属于确定性工具错误，会通过 Agent 错误事件返回。

## 后台任务

- `server/platform/jobs/job-manager.mjs`：非 AI **采集任务**，内存 Map 按创作记录防重，并行跑 Reddit（CDP）与 RSSHub / GitHub 采集，逐源写 `source_runs` / `subscription_runs`。
- `server/platform/jobs/ai-job-manager.mjs`：**AI 任务调度器**，只负责排队、并发上限、创作记录/候选互斥、thinking 日志、状态持久化与统一异常收口。
- `server/platform/jobs/ai-job-handlers.mjs`：12 类 AI 任务的显式注册表，集中声明合法任务类型、创作记录级互斥类型以及各流水线参数映射。
- `server/platform/jobs/auto-pipeline.mjs`：`auto` 复合流程，普通创作记录串联打标 → 事件卡 → 研判，突发创作记录转入突发事实分析。
- 持久化：内存与 `ai_runs` 表双写，`GET /api/jobs/:id` 先查内存再回退数据库。**重启后任务视为结束，不做断点续跑**；逐行内存日志不恢复，数据库审计仍在。
- `server/features/research/llm/tasks.mjs`：研究业务模型任务单元（热点打标 `tagBatch`、快速起草 `draftArticle`）。

## LLM 网关（server/platform/llm/）

- `gateway.mjs`：OpenAI 兼容客户端，统一 `complete` / `streamComplete`。启动时从 `extension_settings` 恢复模型服务商注册表，模型配置含 baseUrl / model / 协议 / 能力开关 / 上下文窗口 / 输出上限 / webSearch 配置，默认模型单独保存在 `system:llm-runtime`，`resolve()` 校验启用状态与隔离凭据。降级：jsonMode 不支持自动去 `response_format` 重试；无原生 webSearch 且配置 Tavily 时注入搜索结果；`finishReason=length` 且 adaptive 时自动扩容重试一次。每次调用（含失败）写 `model_calls` 审计（含原始输出与推理文本，仅保留最近 2000 条，超出自动清理）。
- `context-manager.mjs`：CJK 加权 token 估算与上下文预算；超预算时先 LLM 摘要老消息（不新增事实），仍超则丢弃最老非保护消息，不静默截断。
- `output-budget.mjs`：按用途（typeset-html、editorial-room 等 16 组画像）定输出预算，截断时带重试提示词重试。
- `prompt-registry.mjs`：统一解析项目级提示词资产；读取 `prompts/manifest.json` 和 Markdown，校验 ID、变量与组件引用，组合文本并返回版本、组件清单及源哈希。
- `prompts/`：按业务域组织的版本化 Prompt 文件目录，与 `skills/` 中可配置的 Skill 定义分开管理。业务流程通过 `resolvePrompt(id, variables)` 取用；资产迁移进度见 [提示词资产管理方案](./design/prompt-asset-management.md)。

## 技能运行时（server/platform/skills/ + skills/）

- `skills/` 是内置技能源码（31 个，SKILL.md + 可选 skill.json + references/）；第三方技能安装在 `data/installed-skills/`，目录清单 `data/skill-packages.json`。
- `server/platform/llm/skill-runtime.mjs`：按 `CODEX_SKILLS_ROOT → skills/ → data/installed-skills/` 找技能，拼接 SKILL.md + references 为 prompt，叠加用户配置覆盖层，末尾强制追加不可覆盖的安全门禁段；产出带 sha256 的 bundle。
- `registry.mjs`：合并内置与已安装技能，读结构化 manifest（kind / entryPoints / 输入输出契约 / 能力声明）；`createGenerationSnapshot` 冻结 prompt hash、工具、模型供复跑。
- `entry-routing.mjs`：创作入口契约（hotspot-article / independent-writing / batch-daily）与阶段槽位（title / reviewer / humanizer / seo、图文三入口故事板），路由时做契约兼容 + 能力缺口 + 工具策略检查。
- `pipeline-runtime.mjs`：工具白名单 ∩ 注册中心能力、快照复跑（校验历史工具与模型版本仍可用）、给 gateway 调用注入 snapshotId。
- `package-manager.mjs`：第三方技能包校验（文件类型 / 大小 / 路径越界 / Markdown 引用 / `compatibleApp`）、staging 原子安装、启停与卸载。
- `roles.mjs`：只有 writer / typesetter 类技能拥有运行时策略（模型、工具白名单、门禁）。

## 工具注册中心（server/platform/tools/ + plugins/）

- `plugins/` 是内置本地适配器（echarts-render、mermaid-render、repository-inspector、upyun-image-upload、url-fetch、local-project-reader、tavily-search、document-folder-search）。
- `server/platform/tools/index.mjs` 启动时合并三来源为单例注册中心：内置插件、`data/installed-tool-plugins/` 中启用且**内容哈希一致**的第三方插件、`data/remote-tool-plugins.json` 中启用的远程声明式插件。
- `registry.mjs`：`resolve(capability)` 按优先级选实现；`execute` 走 输入 schema 校验 → 策略检查 → adapter.execute → 输出 schema 校验 → 执行日志（`tool_executions` 表，标注 provenance 与外部写入授权）。
- `policy.mjs`：技能能力白名单、`external-write` 需显式授权、路径输入必须落在允许根目录内（realpath 防穿越）。
- `capability-slots.mjs`：6 个信息能力槽位（web-page / web-search / news-search / repository / document / local-project），是管线调用信息工具的入口。
- 远程插件（`remote-adapter.mjs` / `remote-package-manager.mjs`）：纯声明式 Manifest，HTTPS + 超时 + 响应上限 + 内网拒绝，不允许分发可执行代码；凭据按 profile 隔离存储，不入库。

## 工作台导航与数据边界

- 热点雷达独立保存采集素材，自动归组与创作价值评估通过持久化队列执行。采集源管理统一展示来源启停和雷达设置。
- 雷达选定的事件、选题或素材可导入创作记录。选题总览按当前记录分别读取文章池和图文池，两池独立评审。
- 每日早报直接选取时间范围内的雷达事件，使用独立的每日存储容器。创作管理可合并展示早报与普通创作记录。

## 采集边界

- `server/platform/collectors/` 只负责 Collector 插件协议、Manifest 校验、注册发现、安装启停和运行时加载。
- `server/features/collection/application/` 负责采集源配置、统一采集 Runner、Store 事件落库和静态页面采集助手；这些属于采集业务用例。
- `server/features/collection/domain/` 负责采集结果质量规则。业务入口统一从 `server/features/collection/index.mjs` 导出。

## 雷达统一证据补证

![雷达统一证据补证 — 阶段流与边界](./diagrams/radarEvidenceFlow.png)

> 上图由 LikeC4 从 `likec4/model.c4` 与 `likec4/views.c4` 的 `radarEvidenceFlow` 视图导出；完整流程契约见 [evidence-readiness.md](./workflows/evidence-readiness.md)。

统一证据补证在热点雷达事件归组之后、标签 / 事件卡 / 价值评估 / 自动研判之前执行，把事件已有链接中的可核验证据汇成事件级快照，供雷达、创作记录和后续模型阶段共用。`Radar.analyze`（`server/features/collection/application/radar.mjs`）在 `judgeRadar` 归组完成后调用 `enrichRadarEvidence`，默认每轮最多 12 个事件（关注事件优先、GitHub 仓库事件其次，再按热度补足）；`runAutoPipeline`（`server/features/batches/application/auto-pipeline.mjs`）在 `config.radarEvidence.enabled` 时先经 `ensureBatchRadarEvidence` 补证或复用快照，再进入打标、事件卡与研判。手动“补充详情”和创作记录缺失快照时的懒回填复用同一 `enrichRadarEvidence` 实现。

- **只抓已有链接**：`radar-evidence.mjs` 只解析事件成员已有的 URL；普通网页经 `web-page` 信息能力（`url-fetch` 插件）抓正文，GitHub 仓库经 `repository` 能力（`repository-inspector` 插件）核验元数据、README、Release 与安装入口。单事件抓取数量、每日预算与失败冷却沿用 `radarEnrich` 配置。
- **标准化快照**：按 `canonical_id` 将版本、输入摘要、内容指纹、状态（`ready` / `partial` / `needs_evidence`）、仓库事实与来源缺口写入 `radar_evidence_snapshots`（schema v61）。相同输入且状态为 `ready` 时复用快照，非 `ready` 在冷却期内不重复联网；证据摘要与 `repositoryMeta` 随事件进入雷达价值输入、事件卡、创作记录 `hotspots.raw_json`、讨论深研与工具图文候选补位。
- **不调用模型做联网搜索**：此阶段不调用模型，不生成搜索词，也不调用 `web-search` / `news-search` 能力发现新来源；只做来源解析、抓取、规范化、缓存与证据缺口披露。下游打标、事件卡、价值评估等模型调用只消费受控的证据摘要，不属于补证阶段。
- **与独立补搜的边界**：“选题证据复核”（`research-pipeline.mjs` → `researchTopicEvidence` / `nativeTopicSearch`）会针对脑暴后仍为 `NO_ANGLE` 且 `needs_evidence` 的候选（每批最多 3 条）使用模型原生联网搜索或 `web-search` 插件兜底，再复审选题角度；突发专题贴文的补证搜索在 `breaking-analysis-pipeline.mjs` 中另有独立实现。两者都不经过统一证据补证。

## Agent Harness（Agent 运行内核）

![Agent Harness 内核](./diagrams/harnessDetail.png)

> 上图展示 `server/platform/agent` 收敛后的统一运行内核，是当前 Agent 运行生命周期、技能、工具、权限、恢复与评测的唯一入口。

Agent Harness 改造把运行时概念收敛为四种对象分工：**Skill**（指令、方法、契约与运行策略，类型为 `prompt-skill` / `stage-skill` / `agent-skill`）、**Agent**（在 Harness 中执行 Skill 的多轮运行实例）、**Tool**（具 Schema / 权限 / 副作用边界的执行能力）、**Workflow**（业务代码控制的确定性阶段编排）。业务 Feature 保留领域判断与门禁，只通过薄 Adapter 调用统一入口 `runSkill`。

| 模块 | 职责 |
|---|---|
| `harness.mjs` | `runSkill` Facade：技能/入口校验、必需能力预检、能力授权交集、快照注入；按 `runtimeKind` 分流到 agent/stage/prompt 分支 |
| `conversation-agent.mjs` | Agent Run Engine：模型循环、思考/工具事件、并行与重复限制、上下文预算 |
| `tool-broker.mjs` | 统一工具执行：Scope / Schema / 权限 / 确认 / 幂等 / 超时 / provenance 审计；原生、Chat Completions、Responses function call 统一进入同一循环 |
| `run-preparation.mjs` | 运行时准备：`prepareAgentRun` 冻结快照、`bindAgentGateway` 绑定模型网关并阻止历史模型漂移 |
| `contracts.mjs` / `events.mjs` | 版本化契约：错误码、NDJSON 事件（`tool.*` / `assistant.*` / `run.*` / `done` / `error`）、预算默认值与上限 |
| `replay.mjs` | Replay / Eval：固定模型响应回放、工具结果摘要、两次 Run 对比评测（`GET /api/runs/compare`） |
| `run-control.mjs` | 取消、恢复（`resumeFrom`）、checkpoint 租约、幂等结果跨 Run 复用 |

技能运行时（`server/platform/skills/`）随改造新增：

- `runtime-definition.mjs`：`SKILL_RUN_KINDS`（prompt-skill / stage-skill / agent-skill），统一 Skill 类型与运行策略。
- `resolver.mjs`：`resolveSkillRuntime` 加载 manifest、解析运行时类型与必需能力。
- `gates.mjs`：输入 / 输出门禁执行，业务门禁经 `gateHandlers` 注入，门禁失败不写 completed。
- 现有 `registry.mjs`、`entry-routing.mjs`、`pipeline-runtime.mjs`、`roles.mjs`、`package-manager.mjs` 继续承担技能合并、入口路由、工具白名单与包管理。

持久化中的 Run Store（当前数据库 schema v61，`server/platform/persistence/agent-harness-schema.mjs`）：

- `agent_runs`（关联 `generation_snapshot_id`）、`agent_run_events`、`agent_steps`
- `agent_checkpoints`（可恢复状态 + 阶段/预算计数）、`agent_resume_claims`（恢复租约）、`agent_tool_idempotency`（幂等工具结果）
- 模型与工具审计通过 `agentRunId/rootRunId/workflowRunId/stageId` 关联，跨业务 Run Trace 聚合见 `GET /api/runs/:rootRunId`。

### runSkill 统一运行时序

![runSkill 运行时序](./diagrams/runSkillFlow.png)

> 上图展示 Adapter → Facade → Skill 解析 → 输入门禁 → 快照冻结 →（agent-skill：模型循环 + Tool Broker）/（stage-skill：确定性阶段）→ 结果返回的完整时序。

业务迁移状态：编辑会、自主写作、自定义图文与共享 AI 视觉文档经 `runSkill`（agent-skill）启动；文章、日报、社交卡 Pipeline 的 `Gateway.complete` 阶段经 `bindPipelineHarnessGateway` 以 `stage-skill` 运行并各自创建独立 Agent Run；创作记录 AI Job 建立 `batch-job:<type>` 根 Run 生命周期，`ai_runs` 仍作页面兼容状态来源。

## 素材简报（material-brief）

![素材简报贯穿链](./diagrams/materialBriefFlow.png)

> 上图展示素材简报从研判素材推导 → 编辑会锁定 → 成稿流水线兑现的完整链路。

素材简报是贯穿 研判→候选→编辑会→文章链 的写作文契约（非独立数据表）：

- 领域规则与推导位于 `server/shared/domain/material-brief.mjs`：`normalizeMaterialBrief` / `buildMaterialBrief` / `deriveMaterialReadiness`，字段含 `target_reader` / `reader_job` 及 `action` / `affected_group` / `reader_consequence` / `conflict` / `thesis` / `evidence_boundary` / `title_promise` / `article_type` 与 `material_readiness`（`insufficient` / `promising` / `verified` 三档路由）。
- 编辑会适配器（`server/features/articles/application/agent/editorial-adapter.mjs`）新增表单字段与工具：`cap_agent_form_update` 增量维护 `affected_group` / `reader_consequence` / `conflict` / `evidence_boundary` / `reader_action`，`cap_editorial_research_select` 选择研判拓展点。编辑室就绪判定唯一实现在 `public/src/core/editorial-readiness.js`，浏览器右侧成稿门禁、服务端预检与锁题共用：已确认事实、写作角度、锁定命题、证据边界、禁止写入为必填，明确观点仅当 `writing_stance=opinion` 时必填；服务端 `editorial-readiness.mjs` 仅重导出该模块，避免两端计数漂移。
- 持久化：`editorial_sessions` 增加 `material_brief_json`（锁题快照），`editorial-repository.mjs` 展平 JSON 供表单与门禁。
- 成稿链：`article-pipeline.mjs` / `article-routes.mjs` 将同一份结构化简报传给事实基座、写作、审稿和标题锁定阶段（`lockedBrief` 组装）；写作输入显式带入本篇读者画像和任务，历史缺失时记录软提醒并回退账号画像。阶段顺序以[成稿运行阶段契约](../skills/wechat-mp-topic-to-article/references/runtime-stage-contracts.md)为准。

## 两条流水线

### 创作记录自动化管线

![创作记录自动化管线](./diagrams/batchPipeline.png)

整个管线从采集到发布经历：采集 → 打标 → 聚类/事件解析 → 研判评分 → 编辑会 → 成稿 → 排版/封面/社交卡片。

### 文章链

```text
热点采集 → 打标 / 事件卡 → 研判（research-pipeline：聚类 → 维度分组 → 预选 → 评分）
       → 编辑会（editorial-room，对话式沉淀结构化决策，WRITE_NOW 门禁；
          回答中粘贴的链接自动抓取落 candidate_sources，逐条结果写入对话）
       → 成稿（article-pipeline，ARTICLE_STAGE_CONTRACT 固定阶段：
          锁定简报 + 来源材料 → fact-base → drafting(article_type 提示) → review
          → length-adjustment（仅超出范围时调整）→ title-lock；初稿直接依据锁定简报与事实基座写作，不生成独立大纲；
          humanize 不再作为执行阶段，旧文件名仅保留兼容副本；每阶段产物落候选工作目录，SEO 不属于自动成稿链）
       → 排版（typeset-pipeline：rendered → design → images → draft → normalized → gate；
          每篇生成设计方案后由 AI 生成 HTML，再规范化为内联样式并执行结构门禁，含 CDN 上传开关）
       → 封面图（cover-image-generator：每篇生成并校验封面设计方案，再由 AI 生成 HTML/CSS 后截图；
          无标准封面切换，生成或截图失败时任务直接失败，最终输出 900×383 cover.png）
```

封面视觉生成位于 `server/features/articles/application/`：`ai-visual-cover-generator.mjs` 负责文章输入和设计方案，调用通用视觉文档 Agent；`ai-visual-cover-composer.mjs` 负责构建输入和最小 HTML 起始文档；`ai-visual-cover-pipeline.mjs` 负责阶段记录、截图和图片交付检查。它只开放项目文件读取与当前封面目录内的分块写入，不调用文生图、网络搜索或文章写入能力。

### 图文链

```text
图文事实基座（repository-fact-sheet / 事件事实基座 / 自定义）
  → 故事板 → 每次生成 social-design-scheme.json（页数、角色、版式、颜色和字阶校验）
  → AI 视觉 Agent（读取冻结输入、写 HTML/CSS，并通过本地浏览器审计工具逐页检查和复审）
  → screenshots（逐页 PNG）→ delivery-gate
```

图文视觉审计发生在 AI 生成过程中，作为 Agent 可调用工具反馈每页溢出；它不是仅在生成结束时运行的终态门禁。浏览器执行由 `server/platform/browser/` 提供通用 Puppeteer 适配，图文 Feature 保留溢出判定与修正策略。故事板、页容量与页面结构契约仍作为硬约束，本次设计方案只决定视觉表达。

输入输出契约以字符串命名贯穿两条链（`article_fact_base` → `wechat_markdown`、`social_card_fact_base` → `social_card_storyboard` 等，定义在 `entry-routing.mjs`）。配图由 `image-workflow.mjs` 负责（占位规划、本地上传、CDN、回填）。

## 目录速查

| 目录 | 内容 |
|---|---|
| `server/features/` | 按业务能力组织的垂直入口与用例：研究、图文、文章、采集、创作记录、内容规划、素材和内容反馈 |
| `server/platform/` | HTTP、配置、环境、Store、任务、LLM、工具、集成和插件运行时 |
| `server/shared/domain/` | 跨业务复用的规则、事实模型与 Schema；保持纯业务依赖方向 |
| `server/platform/http/routes/` | 已抽出的 HTTP 路由模块 |
| `server/platform/llm/` | LLM 网关、JSON/安全/上下文等通用模型基础设施与少量兼容转发 |
| `prompts/` | 由 `manifest.json` 登记、按业务域分类的版本化 Markdown Prompt 资产 |
| `server/features/*/llm/` | 各业务垂直专用的模型任务、Prompt 编排和结构化输出适配 |
| `server/platform/persistence/` | SQLite 连接、完整 Schema/兼容迁移、外键校验、按领域拆分的数据仓储与跨领域只读 Query Service；`Store` 作为兼容 facade 暴露旧 API |
| `server/shared/rendering/` | 无文件系统和模型副作用的 Markdown/HTML 渲染纯函数 |
| `server/platform/browser/` | Puppeteer 浏览器启动与通用 HTML 布局测量适配 |
| `server/shared/themes/` | 保留的跨模块颜色、设计值校验与兼容编译基元；不提供主题中心或用户主题 CRUD |
| `server/platform/skills/` | 技能注册、清单、路由、包管理 |
| `server/platform/tools/` | 工具注册中心、策略、插件包管理、远程适配 |
| `server/platform/jobs/` | 采集任务编排 |
| `server/platform/artifacts/` | 备份归档等产物处理 |
| `skills/`、`plugins/` | 内置技能与内置工具插件源码 |
| `public/` | 浏览器端（原生 ESM 视图）；大型编辑器视图把无 DOM 文档分析和图文展示规则分别下沉到 `editor-document-model.js`、`social-editor-model.js` |
