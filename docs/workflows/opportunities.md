# 创作机会当前流程契约

> 当前实现对应[第三阶段技术方案](../design/creation-opportunities.md)的 3A/3B 规则分析与 3C/3D 人工/自动研究执行及预算账本；权重和阈值是规则初值，尚未经真实样本校准。

> **事件优先切换（已实施第一版）**：默认首页已改为“热点中心”（`overview`）；主导航把热点中心、内容工作台、短帖、素材放在批次管理前；机会榜单新增“关注中”与“适合形式”筛选；事件详情新增时间线、关注、事件→短帖草稿直达（带事件来源与事实版本，不经批次）；批次/文章选题/文章编辑降为兼容与深度文章路径。详见[event-first-workbench-switch.md](../design/event-first-workbench-switch.md)。

> **展示层二次收敛**：今日工作仅保留热点中心/内容工作台/短帖创作/素材中心；批次管理、内容日历、热点档案、批次早报收进默认折叠的“批次与归档（兼容入口）”；旧 dashboard 路由重定向到内容工作台；旧“文章生产”更名“深度文章（批次）”；热点中心不再挂载重复的全局事件列表，高级视图默认关系图。旧数据/旧路由不删除、不归并。

## 用户目标与范围

- 编辑在“热点全景 → 创作机会”按账号意图查看最新、当前热门、快速上升、重大进展、账号精选、低热度潜力、值得跟进等榜单；所有活跃事件仍可在“全部事件”与 `/api/tracked-events` 直接检索和选用，不因未上榜被隐藏。前端支持搜索、“加载更多”分页消费 `nextCursor`，并保留同一 `asOf` 冻结快照。
- 规则分析不调用模型；人工与自动研究默认均关闭，配置模型服务商、每日调用数和 Token 上限后才由后台执行器调用模型网关。不自动建候选、不自动发文；研究结果只保存为版本化报告，需显式建批。事件卡模型增强仍默认关闭。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 规则引擎 | `server/features/research/application/opportunity-service.mjs` | `analyzeAll` 批量计算九维指标、形式建议、榜单资格与可解释理由；账号/设置/事件变更序号/时间桶缓存 |
| 研究执行器 | 同上 `processResearchTasks`、`runPlan`、`createResearchTask`、`reserveResearchBudget`、`settleResearchBudget` | 人工/自动任务、模型调用、引用校验、版本化报告、预算账本、过期租约回收 |
| HTTP | `server/platform/http/routes/opportunity-routes.mjs`、`server.mjs` | `/api/opportunities*`、`/api/opportunity-settings`、`/api/research-plans/*`、`/api/event-research/*`（含报告建批）、`/api/opportunity-feedback`、`/api/opportunity-metrics` |
| UI | `public/src/views/opportunities.js`、`atlas.js`、`public/index.html` | 榜单、搜索、加载更多分页、分项依据、形式建议、深研预览与确认创建、报告列表与报告建批、反馈和快照建批 |
| 持久化 | `opportunity-schema.mjs`、`opportunity-execution-schema.mjs`、`repositories/opportunity-repository.mjs` | 迁移 55/56：机会/账号分析、榜单快照、研究计划/任务/报告/预算账本/批次关联/反馈、机会缓存；`tracked_event_terms` 召回索引 |

## 指标与榜单

- N 新鲜度：最近有效进展（退回发布时间/发现时间）按 `100 × 2^(−ageHours/24)` 计算，未来时间异常单列标记。H 热度：近 24 小时独立出处数在同类别（样本 <30 回退全库）中的平均秩百分位；无有效出处时缺失。V 增速：近 3 小时独立出处数与之前 9 小时折 3 小时均值比较后的百分位，a<2 不进快速上升。
- D 信息增量：更正/人工核验 100、新动作 80、首次明确事实 60、仅转载 0；E 证据充分度按可定位出处 40/独立佐证 25/关键引用 25/日期适用 10，存在未决争议上限 50；A 账号匹配=内容支柱 50%+读者场景 30%+已关注 20%；I 读者影响按受影响人群/成本收益/期限/可执行动作各 25；U 未覆盖按无作品 100/更新 80/已覆盖 0；M 视觉素材按图片/可比结构/步骤/权利已知各 25，缺权利会记录缺口而非假设可交付。
- 缺失指标从 `metrics` 中省略并在 `missing` 写原因，不填零。每榜按权重对已知项归一化，覆盖率低于 0.7 或缺必需字段不进入该榜排序，但详情保留原因并可在全部事件中查看。`q` 只过滤当前榜单快照。
- 首次 `GET /opportunities` 生成 `asOf` 并将完整榜单结果写入 `opportunity_snapshots`；后续同 `board + asOf + cursor + 过滤摘要` 的翻页读取冻结快照，不因期间新事件或事实变化而重排；同 `asOf` 的详情也读取冻结结果。新请求不带 `asOf` 才生成新快照。旧快照保留 2 天用于翻页。
- 创作形式建议分别给出深度文章、图文卡片、快速短帖的适合度、理由、缺口、下一步与建议问题；短帖附事实提纲，不生成平台草稿或发布记录。

## 分析缓存、持久化与更新

- HTTP 榜单和详情读取、定时刷新与事件归并共用 `server/features/research/application/research-worker.mjs` 的独立线程和数据库连接。归并在每条任务之间让出线程。模型任务和人工操作仍由主服务处理。
- 线程复用最近一次分析，命中时核对数据库缓存记录。每次写入按账号保留最新两份分析并最多淘汰两份旧记录，历史积压逐步清理。翻页快照独立保留两天。

- `analyzeAll` 缓存键覆盖账号画像、机会设置签名、`event_changes.seq` 与 15 分钟时间桶；缓存命中直接返回持久化榜单/快照，不重复全量计算。后台服务启动后每 15 秒检查缓存并刷新活跃时窗衰减，同时异步小批量执行研究任务。首次启动/新增事件时按需全量回填，`opportunity_offsets` 记录已分析游标。
- 分析持久化失败不再静默：结果返回 `persisted=false`、`persistenceWarning`，`opportunity-metrics.lastAnalysisError` 暴露错误；报告/任务执行错误由 `lastResearchError` 暴露。分析失败不阻断事件索引与批次流程。

## 研究执行、复用键与预算

- 研究复用键=账号+解析后事件 ID+fact_rev+规范化问题+**证据范围摘要**+研究配置签名（服务商、账号画像、模板、研究池、搜索能力）+模板版本。问题只规范空白、全半角与标点，不移除数字、否定词或地域。不同证据子集或服务商/画像变化不会错误复用；同范围的有效报告或 in-flight 任务直接复用。
- `POST /research-plans/preview` 只读模拟；候选需有明确结构化事实、证据可定位、无未决争议、未研究，跨榜按事件去重，名额按最大小数余数分配，空缺留空。`run` 校验 requestId/previewHash 后写计划并实际创建 auto 研究任务：按每日问题数上限截断并逐任务原子预留调用/Token，预算不足标 `waiting_budget`，重复 requestId 返回原计划结果、不重复创建任务或扣费。
- 人工 `tasks` 与自动任务共用后台执行器；研究模式分 `quick`（只用冻结证据的一次调用，预留 8000 Token）与 `deep`（复用模型网关 `webSearch: true`/Tavily 联网搜索，预留 12000 Token 与 1 次搜索额度，新增 `supplementalSources` 只作为 `lead_unverified` 线索，不冒充冻结证据）。模式进入配置签名与研究键。**每次模型调用（含每次重试）使用独立 `attempt:N` 预留与结算键**；重试必须再次通过每日调用/Token/搜索预算，不能共享首次预留。取消排队任务释放预留后，重新执行会生成新的预留行并重新占用额度；已释放/已结算旧行绝不复用。
- `research_usage_ledger` 独立记录 `reserved/search_calls` 与 `settled_search_calls`：deep 在模型调用前原子预留 1 次搜索额度，成功后结算占用；额度为 0 或已耗尽时 deep 预检返回 `SEARCH_BUDGET_EXHAUSTED` 并停在 `waiting_budget`，quick 不消耗搜索额度。`dailySearchCalls` 进入配置签名和预算余额返回。
- 模型在写事务外调用 `models.complete`，输出 JSON 至少需要一条带本次冻结 evidenceId 的 finding；摘要没有有效证据引用不算正式结果，标 INVALID_OUTPUT 重试。越权/伪造引用被丢弃并记录 `droppedInvalidCitations`。
- 成功报告写入 `event_research_reports`（版本递增、旧报告 valid=0 并被替代、保存证据清单/claimsSnapshot、成本与用量），任务 completed；已知用量按实际结算，未知用量保留预留标 unknown；认证失败隔离任务并暂停自动派发；过期租约回收为 retry_wait。**模型返回后、提交报告前重新核对任务状态、租约、factRev、每条所选证据仍有效归属本事件且 content_hash 未变化**：取消/替代/证据被移除或改稿/事实更正的结果只结算本次模型调用费用，不改变已取消状态、不写有效报告；排队中取消立即释放未调用预留。同 research_key 新任务若已有有效报告直接复用并释放未调用预留。
- `POST /event-research/reports/:id/import-preview` 返回当前/报告 factRev、stale、新旧 claims 差异、证据有效性、previewHash 与是否需要确认。`POST …/import` 只允许有效且证据仍有效的报告；**过期报告未带 `confirmStale:true` 与匹配 previewHash 时返回 409 STALE_REPORT_CONFIRMATION_REQUIRED 且不建批**；明确确认后冻结历史版本建批并返回 `stale:true, confirmedStale:true`。同 requestId 幂等，前端先展示差异再确认。
- 当前 `quick` 是单次冻结证据分析；`deep` 已通过现有模型网关/搜索配置请求联网补充原始出处、反方观点和证据缺口，但尚未实现多轮自主搜索/多步补证与自动建选题；模型增强事件卡、200 对人工样本校准、7 天历史快照回放与编辑反馈质量评估仍待完成。自动付费研究保持默认关闭，真实调用需配置服务商与预算。

## 验证

- `test/opportunities.test.mjs` 覆盖七个榜单+全部事件、第 41 位事件可检索/指定研究、缺失值不填零、形式建议、预算校验、计划模拟/真实自动派发幂等、人工与自动模型执行、伪造引用拒绝、预算预留/结算/耗尽、证据范围与服务商复用键、报告版本持久化与报告建批、任务等待/复用/取消、反馈/指标、冻结快照翻页与详情、搜索、缓存及持久化失败可见，以及历史回填不污染实时卡片延迟。
- 相关回归：`test/tracked-events.test.mjs`、`test/live-collection-phase1.test.mjs`、`test/discussion-research.test.mjs`、`test/topic-scoring.test.mjs` 等。

## 变更触点

- 事件索引召回：`tracked-event-service.mjs` 的 `matchCandidates` 使用 `event_key`、`who_key`、`object_key` 与 `tracked_event_terms` 召回，再做 `structuredMatch`。
- 卡片延迟：`tracked-event-service.mjs` 的 `metrics` 只统计最近 7 天实时事件变更驱动的最新卡；历史 hotspot 的 `observed_at` 记录登记时间，不再使用旧发布时间。
- 账号画像：`server/platform/application/account-context-service.mjs`；修改画像会改变研究配置签名与分析 input digest。
- 模型网关：`server/platform/llm/gateway.mjs`；`OpportunityService` 构造函数接收 `models`，服务启动时由 `server.mjs` 注入并启动后台执行器。
- 文档：`API.md`、`docs/user-guide.md`、`docs/design/creation-opportunities.md`。
