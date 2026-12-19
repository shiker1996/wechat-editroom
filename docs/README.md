# 见字文档中心

先按你要完成的事情选择入口；下面的使用指南面向普通用户，开发文档放在后面。

| 我想…… | 阅读 |
|---|---|
| 安装并完成第一次内容交付 | [见字工作台上手指南](./user-guide.md) |
| 在 DSH、Codex 或 WorkBuddy 中使用见字 | [Agent 接入指南](./agent-usage-guide.md) |
| 查找配置项或解决配置问题 | [配置说明](./configuration.md) |
| 升级、回退或恢复数据 | [发布与恢复说明](./release.md) |
| 了解数据会发往哪些第三方服务 | [数据流说明](./data-flow.md) |
| 开发插件或接入新能力 | [插件开发指南](./plugin-development.md) |

当前代码版本：`0.8.0`。现行文档以代码、测试和 `CHANGELOG.md` 的 `[Unreleased]` 记录为准。

本目录只保留**项目使用**与**开发接入**相关的现行文档，随代码改动同步更新（CI 有校验的优先相信测试）：

- 设计方案统一收在 [design/](./design/)；
- 已闭环的历史方案、复盘与审计记录归档在 [archive/](./archive/)；
- 回归基线 JSON（`*-baseline.json`、`configuration-migration-inventory.json`）在 `test/fixtures/`，由 `scripts/quality/snapshot-*.mjs` 生成、测试逐字比对，勿手工编辑。

新增文档时在头部注明类别与状态（如 `> 状态：已实施` / `> 状态：待评审`），并登记到下表；已闭环的阶段性文档移入 `archive/` 并更新本索引。

## 使用指南

| 文档 | 内容 |
|---|---|
| [user-guide.md](./user-guide.md) | 面向使用者的完整手册：安装、配置、采集、选题、成稿、图文、自主写作、对话 Agent 失败提示、备份与排障 |
| [agent-usage-guide.md](./agent-usage-guide.md) | 使用 Codex、WorkBuddy 或兼容 MCP 的 Agent 初始化/连接项目，配置账号画像和采集源，并完成采集到文章/图文生产 |
| [configuration.md](./configuration.md) | 配置项参考：统一配置中心、`config.local.json`、`account-context.json`（含选题评分）、技能覆盖层；旧 `.env` 仅作为迁移来源说明 |
| [release.md](./release.md) | 发布、升级、降级、备份恢复流程 |
| [data-flow.md](./data-flow.md) | 第三方服务数据流：发送什么、何时发送、保存多久、如何删除 |

## 开发接入

| 文档 | 内容 |
|---|---|
| [architecture.md](./architecture.md) | 架构总览：HTTP 路由、Store、后台任务、LLM 网关、技能运行时、工具注册中心、素材简报、两条流水线；[功能架构图](./diagrams/architecture.png)、[Agent Harness 内核](./diagrams/harnessDetail.png)、[runSkill 时序](./diagrams/runSkillFlow.png)、[主流程时序图](./diagrams/mainWorkflow.png)、[素材简报贯穿链](./diagrams/materialBriefFlow.png)、[持久化层与 Run Store](./diagrams/platformDetail.png)、[批次管线](./diagrams/batchPipeline.png) |
| [plugin-development.md](./plugin-development.md) | 插件开发指南：新增能力（目录定义与消费者接入）与新增插件（Manifest、Adapter、安全与发布）两个环节 |
| [extending.md](./extending.md) | 扩展开发：技能包 / 本地插件 / 远程插件的示例、权限说明、失败语义与版本兼容规则 |
| [safety-defaults.md](./safety-defaults.md) | 模型、对话 Agent 与信息工具的超时、重试、并发与预算安全默认值 |
| [threat-model.md](./threat-model.md) | 威胁建模：安全边界假设、入口防护、已接受风险 |
| [examples/](./examples/) | 技能包、工具插件、采集器插件的可校验示例（CI 使用） |

## 设计方案（design/）

- [多平台内容创作工作台升级路线](./design/content-workbench-roadmap.md)（阶段 5 实施中）汇总六阶段路线与验收要求。
- [5D 技术方案 · 短帖 AI 多平台改写](./design/short-post-ai-rewrite.md)（待评审）涵盖事实核对、渠道候选稿、人工改稿保护与模型用量。
- [第三阶段技术方案](./design/creation-opportunities.md)（待评审）轻量分析、创作机会榜单与按需深研。
- [第二阶段技术方案](./design/continuous-events.md)（待评审）跨批次事件、动态事件卡、长期话题与可撤销纠错。
- [伪实时采集技术方案](./design/near-real-time-collection.md)（阶段 A/B 已实现，C 试运行与 D 真实上游验收待完成）涵盖按源轮询、增量去重、异步语义打标与批次导入。
- [第二阶段技术方案：跨批次事件、动态事件卡与长期话题](./design/continuous-events.md)（核心链路已实施）与[全局事件索引流程契约](./workflows/tracked-events.md)。
- [第三阶段技术方案：轻量分析、创作机会与按需深研](./design/creation-opportunities.md)（规则榜单 + 人工/自动研究执行与报告建批已实施，默认关闭）与[创作机会流程契约](./workflows/opportunities.md)。
- [第四阶段技术方案：统一热点与素材中心](./design/material-center.md)（核心素材库、素材集、图片授权与冻结清单已实施）与[素材中心流程契约](./workflows/material-library.md)。
- [第五阶段技术方案：多平台短帖创作工作台](./design/short-post-workbench.md)（手写、独立渠道版、来源/图片授权检查、文本与文件导出、手动发布记录、默认关闭的 5D 按需 AI 多平台改写已实施）与[短帖工作台流程契约](./workflows/short-posts.md)、[5D 专项方案](./design/short-post-ai-rewrite.md)。

现行机制的权威描述与待评审方案，集中在 [design/](./design/)：

| 文档 | 内容 |
|---|---|
| [consumer-capability-adaptation-design.md](./design/consumer-capability-adaptation-design.md) | 消费者—能力—工具实现统一治理方案（阶段 0–6 已实施，现行机制的权威描述） |
| [consumer-capability-expansion-design.md](./design/consumer-capability-expansion-design.md) | 消费者能力扩展方案：三类消费者纳入、页面三分组与接入清单（阶段 A–D 已实施，§5.1/§10 有遗留裁定项） |
| [end-to-end-material-to-article-pipeline-design.md](./design/end-to-end-material-to-article-pipeline-design.md) | 从热点采集、事件卡、研判素材、编辑会到公众号成稿和数据反馈的端到端承接设计；以 `material_brief` 贯通动作、影响、后果、冲突、证据和标题兑现（待评审） |
| [capability-onboarding-configurability-plan.md](./design/capability-onboarding-configurability-plan.md) | 能力接入配置化与开发规范化：五种情形分级、能力生命周期状态机、Agent 登记驱动（阶段 1–4 已实施；页面添加入口 2026-08-15 已下线） |
| [capability-expansion-guide.md](./design/capability-expansion-guide.md) | 能力拓展单一视图：消费者×能力类型成本矩阵、生命周期状态机、三类消费者 SOP 与遗留方向（2026-08-15 汇总，拓展先读） |
| [agent-adapter-configurability-design.md](./design/agent-adapter-configurability-design.md) | Agent 能力适配层配置化设计：resourceKind 档案表 + Agent 双 map 声明，资源类能力接入免改代码（2026-08-15，阶段 1–4 已实施） |
| [conversation-agent-form-unification-design.md](./design/conversation-agent-form-unification-design.md) | 对话 Agent 表单统一设计（`server/features/articles/domain/editorial-readiness.mjs` 的设计依据） |
| [star-growth-roadmap.md](./design/star-growth-roadmap.md) | Star 增长路线图：发布临门一脚、首个公开 Release、可见性渠道与留存运营（待评审） |
| [ai-visual-cover-design.md](./design/ai-visual-cover-design.md) | 早期封面主题驱动设计记录；当前实现已改为每篇文章生成独立设计方案，不使用标准封面模式或主题选择 |

## 历史归档（archive/）

已实施完成或被取代的阶段性方案、实施记录、复盘与主题审计，统一归档于 [archive/](./archive/)（含 `archive/audits/`），保留用于追溯「当时为什么这么做」，不代表当前实现细节。要点提示：

- R1–R6 整改系列的实施记录（`r3-*`/`r4-*`/`r5-*`）与 `review-remediation-roadmap.md` 已全部闭环归档；
- 工具调用链与依赖重构（`tool-call-chain-and-dependency-refactor.md`）已由消费者能力治理系列承接；
- 通用对话 ToolCall Agent 架构（`unified-conversation-toolcall-agent-design.md`，Phase 0–5 已完成）归档，当前行为以 [architecture.md](./architecture.md) 为准；
- 开源准备清单（`open-source-readiness.md`）、配置迁移与系统中心重构（`configuration-migration-and-system-center-redesign.md`）等阶段性文档也在此。
