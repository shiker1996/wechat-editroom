# 外部 Agent 雷达与早报流程

## 范围

外部 Agent 从热点雷达读取事件，按用户选择创建创作记录，继续现有文章或图文研判流程。每日早报读取和生成复用工作台接口。

## 前置依赖：工作台模型

热点雷达的后台打标、事实卡、事件关系和价值分析，以及雷达选题拆解、每日早报生成，使用**工作台模型**（[`radar.mjs`](../../server/features/collection/application/radar.mjs) 在缺少模型时抛出「模型服务尚未就绪」）。外部 Agent 的研判、写稿、排版、封面与图文生成仍使用 Agent 当前会话模型。

- 安装/接入时，通过 `jianzi_doctor`（`modelReadiness.hotspotRadar.ready`）或 `jianzi_settings_summary` 检查工作台模型；`ready=false` 时由 Agent 主动提示用户在工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」配置供应商/模型、填入 API Key 并测试连接。
- 不配置工作台模型时，雷达分析队列任务失败、不会生成事件卡与推荐；DSH 面板的雷达只读预览也没有可展示的事件卡。只处理已有素材和写稿的外部 Agent 流程不受影响。
- `ready=true` 只表示默认供应商已配置且启用；实际连通性以工作台模型测试为准。

## 入口与实现

| 入口 | 实现 |
| --- | --- |
| MCP 与 CLI | [工具](../../scripts/agent-integration/tools.mjs)、[CLI](../../scripts/agent-integration/cli.mjs) |
| Agent 技能 | [雷达发现](../../agent-integrations/skills/jianzi-radar-discovery/SKILL.md) |
| 雷达与创作交接 | [雷达服务](../../server/features/collection/application/radar.mjs)、[批次路由](../../server/platform/http/routes/batch-routes.mjs) |
| 早报 | [早报范围](../../server/features/articles/application/radar-daily.mjs)、[任务路由](../../server/platform/http/routes/task-routes.mjs) |

## 数据流

1. 读取雷达分页、来源和队列状态。来源刷新会访问外部站点，触发后台分析。
2. 用户选择事件、选题或素材后，通过创作交接接口创建记录，导入选中素材。默认自动分流，单个 GitHub 仓库进入工具图文，其他事件进入事件图文和文章研判。明确选择工具图文时，可调用 `jianzi_radar_curated_create` 并传入 `outputKind: tool_cards`。接口验证 GitHub 仓库地址，创建工具图文候选，随后通过 `jianzi_candidate_repository_inspect` 核验仓库。故事板与交付仍需通过事实和视觉门禁。默认文章方向继续使用常规研判。
3. 反馈和关注更新雷达状态。反馈触发后台重评。选题拆解生成调用工作台模型。
4. 早报读取范围内事件与归档。生成须指定模型和 2 至 12 个范围内事件，随后轮询任务并提供早报入口。

## 入口差异

雷达发现可由外部 Agent 阅读事实卡并提出选题。工具图文的明确选择创建人工候选，跳过自动推荐分数线。已有记录可用 `jianzi_candidate_add` 指定 `tracks: ["social_cards"]` 和 `socialMaterialType: "repository"`，随后核验仓库。常规自动研判仍按图文评分入池。早报生成和雷达选题拆解调用工作台模型。

## 验证

运行 `node --test test/agent-integration-radar.test.mjs test/agent-integration-tools.test.mjs`。DSH 共用工具通过 `node agent-integrations/dsh-workbench/build.mjs` 同步，WorkBuddy 技能源自 `agent-integrations/skills`。

## 变更触点

工具、CLI、雷达技能、WorkBuddy 技能副本、DSH 工具包和阶段提示需同步核对。
