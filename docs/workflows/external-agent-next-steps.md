# 外部 Agent 流程续接当前流程契约

## 用户目标与范围

- Codex、WorkBuddy 和其他 MCP Agent 使用见字工具完成连续工作流时，能从中间结果继续必要步骤，或在用户确认门禁前给出清楚、可执行的下一步。
- 此契约覆盖 Agent 获得流程指引与 Skills 规则的路径，不改变业务工具调用、门禁或数据状态；DSH 图文任务卡会提示先检查并同步过期的 Skill 副本。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 外部 MCP 初始化 | `scripts/agent-integration/mcp-server.mjs`、`scripts/agent-integration/mcp-server-core.mjs` | 外部 MCP 入口传入通用流程续接指引；共享核心按可选参数返回 |
| Codex / Antigravity 项目 Skills | `agent-integrations/skills/` → `.agents/skills/` | 安装脚本复制工作流 Skill，补充中间结果续接和下一步表达规则；Antigravity 另生成 `.agents/plugins/jz/` |
| WorkBuddy 项目 Skills | `agent-integrations/skills/` → `.codebuddy/skills/` | 安装脚本复制同一组工作流 Skill |
| Skill 副本新鲜度 | `scripts/agent-integration/skill-copies.mjs`、`scripts/agent-integration/tools.mjs` | 安装副本记录源目录 SHA-256；`jianzi_doctor` 检查，过期时业务工具阻断并引导 `jianzi_skills_sync` |
| 手动接入说明 | `docs/agent-usage-guide.md` | 说明提示字段、确认门禁、宿主支持限制和客户端自定义指令补充方式 |
| 业务工具下一步 | `scripts/agent-integration/tools.mjs` 及各工具实现 | 保留工具已返回的 `next_action`、job 状态和已有调用链语义 |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 握手提示 | MCP initialize 请求 | 返回 `instructions`，说明如何读取工具下一步、何时继续及何时停在确认门禁 | `mcp-server-core.mjs` |
| 客户端流程规则 | 安装脚本复制的 Skills | 根据用户完整目标续接明确且已授权的阶段；确认/选择/输入缺失时提示具体对象和操作 | `agent-integrations/skills/*/SKILL.md` |
| Skill 副本检测与恢复 | 安装指纹、`jianzi_doctor`、`jianzi_skills_sync` | 源 Skill 内容变化后检测副本过期；同步后要求重新载入 Skill，避免当前会话继续使用旧提示词 | `skill-copies.mjs`、`tools.mjs` |
| 业务阶段返回 | 工具结果、任务状态、产物入口 | Agent 继续调用或向用户呈现单一具体下一步；业务接口和持久状态不变 | `tools.mjs`、业务服务 |

规则要求：读取 `next_action`、`next_step`、`pending`、`jobId` 和工具说明作为续接信号；用户已要求端到端完成时，仅继续其范围内且不越过确认门禁的步骤。需要用户选择、审阅、确认、提供材料或授权时，停止并准确指出对象/ID与待办。回复不能只复述中间状态，也不应以泛化的“还需要什么吗”结束。Codex/WorkBuddy Skill 源变化后，doctor 会报告副本是否过期；同步前业务工具会被阻断。同步后必须重新载入 Skill，建议新开 Agent 会话。

MCP 宿主是否将初始化 `instructions` 提供给模型由宿主决定。Codex 和 WorkBuddy 另由项目 Skills 提供补充规则；未加载初始化指引或 Skills 的其他 MCP Agent 不能由服务端保证其对话行为，用户可将指南中的流程续接约定加入该 Agent 的自定义指令。

## 入口间差异

- Codex、Antigravity 与 WorkBuddy 的安装入口不同，但均由 `scripts/agent-integration/install.mjs` 从同一 Skills 源复制规则，并统一注册 `jz_core`、`jz_research`、`jz_studio` 三个短命名分组 MCP 服务（避免全限定工具名超过 64 字符上限）；Antigravity 与 Codex 共享 `.agents/skills/` 并另生成 `.agents/plugins/jz/`。安装副本随同记录项目版本和源内容 SHA-256。后续 git pull 不自动改写本地副本，下一次 doctor 检查会发现差异，Agent 调用同步工具完成更新。
- 其他 MCP Agent 若只连接 `stdio` server，可接收初始化指引，但其宿主可能忽略；若不加载 Skills，遵循程度由客户端自定义指令决定。
- DSH 的首页面板与阶段任务草稿仍按自身流程运行；图文任务卡提示词位于 `agent-integrations/dsh-workbench/lib/client.js`，本次已加入 Skill 检查与同步指引。其独立打包的 MCP 入口不传 `instructions`，因此本次不会改变 DSH 的初始化响应。

## 产物与验证

- 产物：MCP 初始化指引、Codex/WorkBuddy Skills 副本、外部 Agent 使用说明。
- 轻量验证：MCP 核心语法检查、`git diff --check`、核对 Skills 源与两个安装目录副本一致。

## 变更触点

- 外部 MCP 入口与可选握手字段：`scripts/agent-integration/mcp-server.mjs`、`scripts/agent-integration/mcp-server-core.mjs`。
- Codex/WorkBuddy Skills 源与副本：`agent-integrations/skills/`、`.agents/skills/`、`.codebuddy/skills/`；来源、复制、指纹检查和同步入口：`scripts/agent-integration/install.mjs`、`scripts/agent-integration/skill-copies.mjs`、`scripts/agent-integration/tools.mjs`。
- 使用说明：`docs/agent-usage-guide.md`。
- 相邻业务工具契约：`docs/workflows/content-feedback-adjustments.md`；本变更不修改其状态流转。

## 旧入口与模型调用边界

- 有素材的旧 regular 采集记录调用批次打标、事件卡、研判或自动流程时返回 410 和 `LEGACY_BATCH_FLOW_RETIRED`。历史读取、雷达记录与突发记录保留。
- 启用统一补证时，雷达记录的外部研判在首次 prepare 或显式 reset 前执行 `ensureBatchRadarEvidence`。后续提交复用已冻结任务输入。
- MCP 的文章生成、内部排版和封面生成要求显式传入 `useWorkbenchModel: true`。该参数表达 Agent 对用户选择的声明，服务端无法验证对话授权。
