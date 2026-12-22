# 外部 Agent 雷达与早报流程

## 范围

外部 Agent 从热点雷达读取事件，按用户选择创建创作记录，继续现有文章或图文研判流程。每日早报读取和生成复用工作台接口。

## 入口与实现

| 入口 | 实现 |
| --- | --- |
| MCP 与 CLI | [工具](../../scripts/agent-integration/tools.mjs)、[CLI](../../scripts/agent-integration/cli.mjs) |
| Agent 技能 | [雷达发现](../../agent-integrations/skills/jianzi-radar-discovery/SKILL.md) |
| 雷达与创作交接 | [雷达服务](../../server/features/collection/application/radar.mjs)、[批次路由](../../server/platform/http/routes/batch-routes.mjs) |
| 早报 | [早报范围](../../server/features/articles/application/radar-daily.mjs)、[任务路由](../../server/platform/http/routes/task-routes.mjs) |

## 数据流

1. 读取雷达分页、来源和队列状态。来源刷新会访问外部站点，触发后台分析。
2. 用户选择事件、选题或素材后，通过创作交接接口创建记录，导入选中素材。后续使用批次研判工具与文章或图文技能。
3. 反馈和关注更新雷达状态。反馈触发后台重评。选题拆解生成调用工作台模型。
4. 早报读取范围内事件与归档。生成须指定模型和 2 至 12 个范围内事件，随后轮询任务并提供早报入口。

## 入口差异

雷达发现可由外部 Agent 阅读事实卡并提出选题。早报生成和雷达选题拆解目前调用工作台模型，外部工具不提供独立的早报生成管线。原批次采集和创作流程继续可用。

## 验证

运行 `node --test test/agent-integration-radar.test.mjs test/agent-integration-tools.test.mjs`。DSH 共用工具通过 `node agent-integrations/dsh-workbench/build.mjs` 同步，WorkBuddy 技能源自 `agent-integrations/skills`。

## 变更触点

工具、CLI、雷达技能、WorkBuddy 技能副本、DSH 工具包和阶段提示需同步核对。
