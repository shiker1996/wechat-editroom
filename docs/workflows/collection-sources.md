# 采集来源当前流程契约

> 描述来源配置、连接测试、批次采集与候选交付的当前行为。采集来源不构成事实确认或发布授权。

## 用户目标与范围

- 用户在“采集源”台账管理 Feed、RSSHub、GitHub 等来源；批次采集读取已启用的来源并产出可追溯候选。
- 本流程到候选入库为止。研究、选题准入和文章事实核验仍由各自下游流程处理。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 采集源 UI | `public/src/views/subscriptions.js` | 调用来源列表、创建、更新、连接测试和启停接口。 |
| 来源 HTTP API | `server/platform/http/routes/system-routes.mjs` | 将来源输入规范化到统一来源仓库；连接测试调用采集器 `adapter.test` 并持久化最近结果。 |
| 批次采集 API | `server/platform/http/routes/batch-routes.mjs` | 只选择台账中已启用的来源，启动采集任务。 |
| 批次采集任务 | `server/features/collection/application/collection-job-manager.mjs` | 创建插件运行时，执行来源采集，过滤、去重后写入热点候选。 |
| 外部扩展来源入口 | `server/features/collection/application/source-service.mjs` | 验证插件和来源配置并生成稳定 `source_key`。 |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 配置来源 | 插件 ID、来源配置、标签 | 校验配置后写入 `collection_sources`；URL/路由被映射为来源类型和稳定键。 | `source-service.mjs`、`subscriptions.mjs`、`collection-source-repository.mjs` |
| 连接测试 | 已保存来源或表单配置 | 采集器探测外部连接；保存来源的测试结果为 `success` 或 `failed`，错误消息包含可读分类。有效空 Feed 返回成功和 0 条，解析错误、认证和限流以错误分类呈现。 | `system-routes.mjs`、`plugins/feed/collector.mjs`、`plugins/rsshub/collector.mjs`、`plugins/github-discovery/adapter.mjs` |
| 来源采集 | 批次 ID、已启用来源、超时/条数上限 | Feed/RSSHub/GitHub Search 采集文章或项目条目；网络暂错和 5xx 有限重试，认证/限流不会快速重打。 | `collection-runner.mjs`、`plugins/shared/source-http.mjs`、`server/platform/plugin-sdk/github-client.mjs` |
| 标准化和记录 | 插件返回条目 | 校验标题、HTTP(S) URL、摘要、来源身份和原始元数据；每源记录成功/失败、条目数和错误码。RSS/Atom 会逐条隔离无效条目并按规范 URL 去重。 | `server/platform/collectors/contracts.mjs`、`store-collection-runner.mjs`、`plugins/shared/feed-normalization.mjs` |
| 候选入库 | 已标准化的采集结果 | 候选归并后写入批次热点，后续研判仍需独立研究依据与事实门禁。来源成功不等于事实成立。 | `collection-job-manager.mjs`、`server/features/collection/index.mjs`、`server/features/research/application/research-pipeline.mjs` |

## 失败处理与数据记录

- 单个来源失败不阻断同批次其他来源；失败通过来源运行记录和 `pipeline_failures` 保留。
- `collection_sources.last_test_status/last_test_error` 记录最近手动连接测试；`subscription_runs` 记录批次执行状态、条目数和错误。失败分类在消息中标出 `AUTH_REQUIRED`、`RATE_LIMITED`、`TIMEOUT`、`OUTPUT_INVALID` 或 `NETWORK_ERROR`。
- Feed/RSSHub 使用有限超时与最多一次退避重试。GitHub Search 按响应头识别主/次限流；仅短 `Retry-After` 和暂时 5xx 会在当前请求内重试，较长限流窗口由后续任务再试。
- 空 Feed 与成功采集 0 条通过 `item_count=0` 区分；格式不可识别或条目没有可用标题/链接时作为解析/输出错误处理。
- Feed/RSSHub 在插件打包时把仓库中的 `plugins/shared` 公共运行模块复制到对应独立包，并将包内相对引用改写到包内路径；用户安装的采集器不依赖工作树目录。

## 入口间差异

- UI、旧订阅兼容接口和外部来源 API 最终写入同一 `collection_sources` 台账。
- 单源连接测试直接调用 `adapter.test`，只更新最近测试状态，不建立批次或候选；批次任务调用 `CollectionRunner`，记录 `subscription_runs` 并把可用条目送入候选归并。
- RSSHub 路由与直连 Feed 共用字段归一化，但路由由本地 RSSHub 服务代取上游内容；Feed 直接请求配置的公开 URL。GitHub Search 单独使用 GitHub API 客户端与搜索配额处理。

## 产物与验证

- 产物：`collection_sources`、`subscription_runs`、`pipeline_failures` 与批次候选。
- 相关测试：`test/feed.test.mjs`、`test/rsshub.test.mjs`、`test/github-api.test.mjs`、`test/github-discovery.test.mjs`、`test/collector-contracts.test.mjs`、`test/collection-run-trace.test.mjs`、`test/subscriptions.test.mjs`。

## 变更触点

- 来源输入与列表：`server/features/collection/application/source-service.mjs`、`server/features/collection/application/subscriptions.mjs`、`server/platform/http/routes/system-routes.mjs`、`public/src/views/subscriptions.js`。
- 来源实现与结果标准化：`plugins/feed/collector.mjs`、`plugins/rsshub/collector.mjs`、`plugins/github-discovery/adapter.mjs`、`plugins/shared/`、`server/platform/plugin-sdk/github-client.mjs`、`server/platform/collectors/contracts.mjs`。
- 批次和研究交付：`server/features/collection/application/collection-job-manager.mjs`、`server/features/collection/application/store-collection-runner.mjs`、`server/features/research/application/research-pipeline.mjs`。
## 直连 Feed 热点收件箱（第一阶段）

- 入口为 [采集源面板](../../public/src/views/live-collection.js) → [HTTP 分发](../../server.mjs) → [LiveCollection](../../server/features/collection/application/live.mjs)。正式服务启动后每 15 秒检查，演示环境不运行后台调度。每轮最多同时领取 2 个不同域名的到期来源；同域名串行，手动任务与后台任务按来源互斥，手动任务优先，后台遇忙下轮再试。关闭服务会取消在途请求并释放租约。
- 全局、单源与来源台账均启用才拉取。复用 CollectionRunner，按来源类型支持直连 Feed（feed-collector）、RSSHub/Twitter（rsshub-collector）、X/Twitter（x-search-collector、tech-twitter-collector）、微信（wechat-account-collector）、GitHub（github-discovery-collector）和论文（paper-radar-collector）；不走批次回退插件。Reddit 会话型和浏览器型来源暂不进入自动轮询。手动批次、单源重试与定时轮询共用同进程来源锁。首次成功建立已读基线，实质变化保存新版本；标题/摘要/正文/作者/发布时间/图片按规范化文本计算摘要，规范 URL 与跟踪参数不制造新版本。失败按周期 2/4/8 倍退避并取 Retry-After 较晚者；AUTH_REQUIRED 或 INVALID_SOURCE_CONFIG 暂停该源，暂停判断使用失败时写入的 `paused_signature`（首次采集即失败也能暂停），配置签名变化或重新保存来源后恢复。来源停用保留周期记录。Feed 读取窗口为 30 条，超出时记录 truncated 与 possibly_missed。后台不写批次失败记录。
- [迁移 51/52/53](../../server/platform/persistence/live-schema.mjs) 保存配置、调度、运行、条目与版本、标签任务、预算、导入关系与来源快照。标签任务唯一键为 (item, rev, profile)；profile 覆盖账号/分类/提示词与标签结构版本，任务另存输入摘要。运行记录保留 30 天，版本与被引用快照持续保留。旧版服务拒绝打开更高版本的库，回退代码前须保全新数据并恢复兼容备份。
- 新增或更新时事务内登记 pending，基线可手动补标。启用后按上海日期原子预留调用数与估算 Token，最多 10 条一组；已知用量按实际输入/输出结算，未知保留预留并计数。输出经 [tasks.mjs](../../server/features/research/llm/tasks.mjs) 导出的共用 `normalizeTagResult` 校验（分类、地域归一、eventParts/eventKey、preScores、关键词/实体与分类签名）。部分成功仅重试缺失或校验失败项，最多四次派发，认证错误暂停。迟到结果不能覆盖新版；配置变化后当前 profile 无有效结果时收件箱标为 stale，需人工补标，不自动全库重算。
- 收件箱视图支持 view/state/q/before/source/from/to/category/marketScope/risk/keyword；同规范 URL 的跨源条目在列表返回 related 历史关联。导入按规范 URL 合并选中项，第一条为主来源，请求集先按 id/revision 去重排序再算幂等摘要；仅复用当前 profile、输入摘要匹配、同版本 done 且校验通过的标签，待处理/过期标签不复用。按请求键原子建批、保存每个来源快照、标记已读，批次进入 review / synthesis。可用新请求再次导入；未标注项由原批次流程补齐。MCP 主动采集和外部 ingest 保留原入口，不读取收件箱。
- 条件请求：Feed 在配置未变化时发送 ETag/If-None-Match 与 Last-Modified/If-Modified-Since，304 记为成功无变化且不解析正文；仅成功提交事务后更新验证器。`GET /api/collection/metrics` 汇总窗口内轮询次数/成功率、调度延迟 P95、新增/过滤/截断/304 计数、标签调用与输入输出 Token、标签完成延迟与数据库大小，供 C 阶段试运行验收。
- 验证见 [核心测试](../../test/live-collection.test.mjs) 与 [第一阶段补齐测试](../../test/live-collection-phase1.test.mjs)。仍未覆盖 48 小时真实来源试运行、RSSHub/Twitter/微信/GitHub/论文真实上游的缓存、限流、费用验收与真实模型账单；条件请求目前仅直连 Feed 实现，未扩展到其他来源。
