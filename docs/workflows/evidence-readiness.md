# 雷达统一证据补证当前流程契约

> 本文描述当前实现，随行为变化同步更新。未来方案另放在 `docs/design/`。

## 用户目标与范围

- 在雷达事件归组完成后、标签 / 事件卡 / 创作价值评估 / 创作记录研判之前，把原始链接中的可核验证据带回事件级快照。
- 证据必须能被雷达评分、文章/事件图文/工具图文路由、创作记录回填和外部 Agent 共用，而不是每条路线各自补抓。
- 本流程不写稿、不生成故事板，也不新增模型调用。它只做来源解析、抓取、规范化、缓存与证据缺口披露。
- 热度快照独立计算，不等待补证；缺失证据不能被当成“事实支持低/读者价值低”直接淘汰。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 雷达自动分析 | `server/features/collection/application/radar.mjs` `Radar.analyze` | `judgeRadar` 归组之后、目录刷新与价值评估排队之前调用统一补证；默认每轮最多 12 个事件，关注事件优先，其次 GitHub 仓库事件，再按热度补足 |
| 手动“补充详情” | `Radar.enrich` | 沿用原按钮与预算；抓到正文后同时刷新同事件证据快照，不让详情与快照分叉 |
| 创作记录懒回填 | `server/features/collection/application/radar-evidence-batch.mjs` `ensureBatchRadarEvidence` | 对已存在但无快照的 radar 创作记录，直接从已保存的成员 URL 补证并更新 `hotspots.raw_json`，不要求重建记录 |
| 自动研判入口 | `server/features/batches/application/auto-pipeline.mjs` | `radarEvidence.enabled` 时，在复用雷达标签/事件卡和 `runResearchPipeline` 之前执行补证/复用 |
| 外部 Agent 交接 | `Radar.curatedSelection`、`research-pipeline.mjs`、`discussion-research-stage.mjs` | 导入素材携带 `radarEvidence` 摘要与规范化 `repositoryMeta`；仓库能力、安装、许可证、Release 与来源缺口进入研判输入 |

## 阶段与数据流

```mermaid
flowchart LR
    A[采集入库＋去重] --> B[事实抽取＋事件归组]
    B --> E[统一证据补证]
    E --> C[标签／事件卡／雷达价值]
    E --> D[用户选择 → 创作记录]
    D --> R[复用快照 → 讨论深研／G_social／路由]
```

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 来源解析 | 事件成员标题、URL、摘要、已有长摘要 | 识别 GitHub 仓库、论文或普通网页；GitHub 仅接受仓库根地址，拒绝 topics/issues 等非仓库路径 | `radar-evidence.mjs` `repositoryFromUrl` / `evidenceSourceTypeForUrl` |
| 抓取与核验 | URL、事件现有 `radar_details`、每日抓取预算、仓库链接 | 复用已有正文与抓取冷却；普通来源经 `fetchUrlContent`，GitHub 仓库经 `collectDetails` + `repositoryInspector` 取得 README/元数据 | `radar-evidence.mjs` `enrichRadarEvidence`、`radar-detail.mjs` |
| 快照规范化 | 事件、来源正文元数据、仓库事实 | 写入 `radar_evidence_snapshots`（schema 61，主键 `canonical_id`）：版本、输入摘要、内容指纹、状态、来源类型、仓库摘要、来源缺口 | `radar-evidence.mjs` `buildRadarEvidenceSnapshot` |
| 证据就绪门禁 | 快照 | `ready`：仓库 README 可读或普通来源已取得正文；`partial`：取得部分元数据/正文但不足；`needs_evidence`：未取得证据，记录 gaps 与失败 URL，可按冷却重试 | `radar-evidence.mjs` |
| 下游消费 | 同一快照 | `_allEvents` 附带公开摘要与 `repositoryMeta`；雷达价值输入包含仓库能力/安装/证据状态；事件卡指纹随详情变化重算；创作导入带同一证据摘要；旧记录缺失时懒回填 | `radar.mjs`、`radar-insights.mjs`、`project-reader-value.mjs`、`discussion-research-stage.mjs` |
| 工具图文补位 | 已补证的仓库事件与模型表达形式决策 | 模型仍可独立选择文章、事件图文或工具图文；若一个 `evidenceStatus=ready` 的仓库事件没有任何 `tool_cards` 角度，则为它补充一条独立工具图文候选（`evidence-tool:<event_id>`），不替换原角度。补位分数为确定性的候选预排，仍需编辑确认和事实核验 | `repository-tool-candidate.mjs`、`research-pipeline.mjs` |

### 缓存、重试与成本

- 新增阶段不调用模型：抓取、解析、仓库元数据核验均为确定性工作。每日联网尝试沿用 `radarEnrich.dailyFetchLimit`，失败冷却沿用 `radarEnrich.failureCooldownMs`。
- 自动补证配置在 `config.radarEvidence`：`enabled`、`autoEventLimit`、`perEventFetchLimit`、`maxConcurrentEvents`；经 `loadConfig` 加载的默认值为开启，测试或调用方直接构造且未显式开启时保持关闭。
- 可通过 `preferAccountValue` 启用账号评分优先。关注事件仍优先，其他事件综合有效账号评分、热度和仓库信号，已就绪证据适当降权。缺少有效评分的事件按热度等信号排序。默认关闭，配置在服务启动时加载。
- 相同 `canonical_id` 的输入摘要、内容指纹不变且状态为 `ready` 时复用快照，不重复抓取。非 ready 结果在冷却期内不重复网络尝试，冷却结束或手动刷新可重试。
- 下游模型调用只增加受控的仓库摘要输入（许可证、Release、安装、能力），不会把整篇 README 无上限塞进每个阶段；完整正文仍在 `radar_details`，事件卡按既有 1800/1400 字上限读取。

## 入口间差异

- 雷达自动分析在归组后立即补证；首次关注/选题时若事件刚好不在自动名额内，会由创作记录入口的 `ensureBatchRadarEvidence` 同一实现补齐，之后共用快照。
- 手动“补充详情”保留原有行为（用户主动才能触发批量正文抓取），但它会在抓取后更新同一快照，不产生第二套证据格式。
- 突发专题沿用自身事实基座与 `repository inspect`，不通过本阶段；普通雷达/关注/选题创建的常规与雷达创作记录共用本阶段。
- 外部 Agent 目前通过创作记录读取已附带的证据拆解；外部直接研究提交仍使用其原有事实基座，暂不强制回传快照。
- 工具图文补位只适用于常规研判，且要求稳定事件装配保留 `repositoryMeta.sourceUrl`、`evidenceStatus=ready` 并已有单事件基础候选。模型主动选择 `tool_cards` 时不会重复补位；证据未就绪时不保底，不绕过 `repository inspect` 与工具图文门禁。

## 产物与验证

- 持久化：工作台数据库 `radar_evidence_snapshots`；API 雷达事件响应包含 `evidence.status/version/sourceTypes/repositories/gaps`，创作记录热点 `raw_json.radarEvidence` 保存同一指纹摘要与 `repositoryMeta`。
- 图文候选评分：`persistSocialExpressions` 将 `creative-v1` 的 `dimensions`、`weights`、`finalScore` 写入 `candidate_social_scores`；候选 API 返回 `social_score.score.scoreModel` 与完整分项，话题页按工具图文（读者/证据/账号/实用/易用）或事件图文（读者/证据/账号/视觉）展示，不再只显示总分。
- 定向测试：`node --disable-warning=ExperimentalWarning --test test/radar-evidence.test.mjs test/radar-detail.test.mjs test/curated-radar-seeding.test.mjs test/project-reader-value.test.mjs test/research-social-only.test.mjs`。
- 旧记录回填由 `ensureBatchRadarEvidence` 完成；仅更新证据字段，不清空人工锁定/成稿中的候选。

## 变更触点

- schema 迁移：`server/platform/persistence/migrations.mjs`（v61）。
- 领域/应用：`server/features/collection/application/radar-evidence.mjs`、`radar-evidence-batch.mjs`、`radar.mjs`、`radar-insights.mjs`。
- 下游消费：`server/features/research/domain/project-reader-value.mjs`、`hotspot-clustering.mjs`、`server/features/research/application/research/discussion-research-stage.mjs`、`server/features/batches/application/auto-pipeline.mjs`。
- 配置：`server/platform/core/config.mjs`、`config.example.json`。
- 相关契约：`docs/workflows/radar.md`、`docs/workflows/topic-scoring.md`、`docs/workflows/social-card-ai-visual-generation.md`。
