# 采集来源当前流程契约

> 描述来源配置、连接测试与热点雷达采集的当前行为。旧创作记录采集流程（采集今日热点、批次采集任务、批次采集失败重试）已下线；相关旧 HTTP 路由只保留服务端兼容，不再从界面、CLI 或 MCP 暴露。采集来源不构成事实确认或发布授权。

## 用户目标与范围

- 用户在「采集源管理」统一管理 Feed、RSSHub、GitHub 等来源。每行可启停订阅，并展开雷达设置调整模式、角色或立即采集。来源只服务热点雷达，不再由创作记录触发旧批次采集。
- 本流程到候选入库为止。研究、选题准入和文章事实核验仍由各自下游流程处理。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 采集源 UI | `public/src/views/subscriptions.js`、`public/src/views/radar-source-settings.js` | 统一列表管理来源、连接测试、启停与行内雷达设置。 |
| 来源 HTTP API | `server/platform/http/routes/system-routes.mjs` | 将来源输入规范化到统一来源仓库；连接测试调用采集器 `adapter.test` 并持久化最近结果。 |
| 雷达采集 API | `server/platform/http/routes/system-routes.mjs`、`server/features/collection/application/radar.mjs` | 读取来源状态、配置模式与角色、刷新单源；后台调度按到期时间执行。 |
| 旧创作记录采集 API（兼容保留，已下线入口） | `server/platform/http/routes/batch-routes.mjs` | 只保留服务端兼容，不再由界面、CLI 或 MCP 调用。 |
| 旧创作记录采集任务（兼容保留，已下线入口） | `server/features/collection/application/collection-job-manager.mjs` | 不再由日常流程启动；新采集统一走热点雷达。 |
| 外部扩展来源入口 | `server/features/collection/application/source-service.mjs` | 验证插件和来源配置并生成稳定 `source_key`。 |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 配置来源 | 插件 ID、来源配置、标签 | 校验配置后写入 `collection_sources`；URL/路由被映射为来源类型和稳定键。 | `source-service.mjs`、`subscriptions.mjs`、`collection-source-repository.mjs` |
| 连接测试 | 已保存来源或表单配置 | 采集器探测外部连接；保存来源的测试结果为 `success` 或 `failed`，错误消息包含可读分类。有效空 Feed 返回成功和 0 条，解析错误、认证和限流以错误分类呈现。 | `system-routes.mjs`、`plugins/feed/collector.mjs`、`plugins/rsshub/collector.mjs`、`plugins/github-discovery/adapter.mjs` |
| 来源采集 | 雷达来源、模式与角色、超时/条数上限 | Feed/RSSHub/GitHub Search 采集文章或项目条目进入热点雷达；网络暂错和 5xx 有限重试，认证/限流不会快速重打。 | `collection-runner.mjs`、`plugins/shared/source-http.mjs`、`server/platform/plugin-sdk/github-client.mjs` |
| 标准化和记录 | 插件返回条目 | 校验标题、HTTP(S) URL、摘要、来源身份和原始元数据；每源记录成功/失败、条目数和错误码。RSS/Atom 会逐条隔离无效条目并按规范 URL 去重。 | `server/platform/collectors/contracts.mjs`、`store-collection-runner.mjs`、`plugins/shared/feed-normalization.mjs` |
| 素材入库 | 已标准化的采集结果 | 写入热点雷达素材并进入事件归组与创作价值评估；用户从雷达选定事件后，才由 `jianzi_radar_curated_create` 交接到创作记录。来源成功不等于事实成立。 | `radar.mjs`、`server/features/collection/index.mjs`、`radar-curated-create` |

## 雷达增量采集

- 来源启停决定是否可采集。雷达模式支持自动发现、仅提供热度、手动采集和外部推送。自动与热度模式默认按近七天产出调整间隔。来源角色为事实、热度、观点或混合。
- 来源行默认折叠设置，展开可查看下次采集、最近结果和自适应统计。Hacker News 最新和热门讨论作为普通采集源手动添加、启停或删除。旧内置来源迁移后保留角色和历史记录。外部推送来源也显示在列表中，推送来源不支持主动抓取。
- 单源刷新或后台调度将新增素材写入雷达并进入自动归组与评估队列。用户在雷达选定事件后可创建创作记录。详见[热点雷达](radar.md)。

## 微博热搜博文补全

- 内置采集插件 `weibo-hot-collector`（`plugins/weibo-hot/`）由“采集源 → 微博热搜博文”创建，按来源配置取热搜词并串行请求本机 RSSHub 的关键词路由，最终仍返回标准博文 `items`，不另建热点或候选表。
- 每轮只取前 N 个热搜词、每词最多保留 K 篇、总条数有上限；关键词有跨任务冷却，同词在冷却内跳过。请求前按 `intervalMs` 串行等待。
- 鉴权失效、限流或冷却错误会立即停止本轮并写入全局冷却；已有部分结果时保留已取回的条目。状态位于 `data/plugin-runtime/weibo-hot-collector/state.json`，不写入数据库。微博博文是用户公开表述，继续由既有研究和事实门禁处理。
- 相关实现：`plugins/weibo-hot/collector.mjs`、`plugins/weibo-hot/adapter.mjs`、`plugins/weibo-hot/manifest.json`、`server/features/collection/application/source-service.mjs`、`server/features/collection/application/batch-source-selection.mjs`、`server/features/collection/application/collection-job-manager.mjs`。

## 失败处理与数据记录

- 单个来源失败不阻断同创作记录其他来源；失败通过来源运行记录和 `pipeline_failures` 保留。
- `collection_sources.last_test_status/last_test_error` 记录最近手动连接测试；`subscription_runs` 记录创作记录执行状态、条目数和错误。失败分类在消息中标出 `AUTH_REQUIRED`、`RATE_LIMITED`、`TIMEOUT`、`OUTPUT_INVALID` 或 `NETWORK_ERROR`。
- Feed/RSSHub 使用有限超时与最多一次退避重试。GitHub Search 按响应头识别主/次限流；仅短 `Retry-After` 和暂时 5xx 会在当前请求内重试，较长限流窗口由后续任务再试。
- 空 Feed 与成功采集 0 条通过 `item_count=0` 区分；格式不可识别或条目没有可用标题/链接时作为解析/输出错误处理。
- Feed/RSSHub 在插件打包时把仓库中的 `plugins/shared` 公共运行模块复制到对应独立包，并将包内相对引用改写到包内路径；用户安装的采集器不依赖工作树目录。

## 入口间差异

- UI、旧订阅兼容接口和外部来源 API 最终写入同一 `collection_sources` 台账。
- 单源连接测试直接调用 `adapter.test`，只更新最近测试状态，不建立创作记录或候选；创作记录任务调用 `CollectionRunner`，记录 `subscription_runs` 并把可用条目送入候选归并。
- RSSHub 路由与直连 Feed 共用字段归一化，但路由由本地 RSSHub 服务代取上游内容；Feed 直接请求配置的公开 URL。GitHub Search 单独使用 GitHub API 客户端与搜索配额处理。

## 产物与验证

- 产物：`collection_sources`、`subscription_runs`、`pipeline_failures` 与创作记录候选。
- 相关测试：`test/feed.test.mjs`、`test/rsshub.test.mjs`、`test/github-api.test.mjs`、`test/github-discovery.test.mjs`、`test/weibo-hot.test.mjs`、`test/collector-contracts.test.mjs`、`test/collection-run-trace.test.mjs`、`test/subscriptions.test.mjs`。

## 变更触点

- 来源输入与列表：`server/features/collection/application/source-service.mjs`、`server/features/collection/application/subscriptions.mjs`、`server/platform/http/routes/system-routes.mjs`、`public/src/views/subscriptions.js`。
- 来源实现与结果标准化：`plugins/feed/collector.mjs`、`plugins/rsshub/collector.mjs`、`plugins/github-discovery/adapter.mjs`、`plugins/shared/`、`server/platform/plugin-sdk/github-client.mjs`、`server/platform/collectors/contracts.mjs`。
- 创作记录和研究交付：`server/features/collection/application/collection-job-manager.mjs`、`server/features/collection/application/store-collection-runner.mjs`、`server/features/research/application/research-pipeline.mjs`。
