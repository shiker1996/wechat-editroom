# 选题评分当前流程契约

## 用户目标与范围

- 将已打标热点转换为文章候选，依据读者利益、账号契合、事件价值、研判增量、国内关联与竞争扣分进行排序。
- 本流程包含热点标签和事件分数如何到达候选评分。成稿、编辑会最终决策、突发专题独立评分不在范围内。
- 账号 `editorialPlaybook` 的读者利益、内容承诺和“选题传播判断五问”进入研判提示作为素材依据检查（谁会点击、为什么现在、冲突、读完得到什么、为什么转发）；它不是新的评分字段，不改变 v4 公式，缺少依据时只能写未知或降低评价，不能补造。详见 [account-editorial-playbook.md](./account-editorial-playbook.md)。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 工作台研究流程 | server/features/research/application/research-pipeline.mjs | 生成事件热榜、文章池、脑暴卡、综合修正、F 分与 topics-ranked.md |
| 外部 Agent 分阶段研判 | server/platform/http/routes/task-routes.mjs；scripts/agent-integration/tools.mjs | prepare/submit 继续运行内部 pipeline，复用同一 scoreCards 与最终评分函数 |
| 外部 Agent 直接提交评分 | POST /api/batches/:id/external/research；server/platform/http/routes/task-routes.mjs | Agent 提交 H/B/J 与竞争扣分，工作台读取事件 T、P、国内关联并计算报告分数 |
| 综合选题评分 | server/platform/http/routes/candidate-routes.mjs | 复用 scoreCards；缺少国内关联值时由共享评分函数归一化其余权重 |

常规雷达与关注事件进入本流程前，先由[统一证据补证阶段](./evidence-readiness.md)取得事件级 `EvidenceSnapshot`。创作记录的 `repositoryMeta` 与技术栈/许可证/Release/能力证据来自该快照；旧记录在自动研判入口懒回填。缺证只能显式记为 `partial`/`needs_evidence`，不再把“没有抓到仓库证据”静默折算成低事实支持或低读者价值。

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 热点打标 | 热点标题、摘要、来源与账号上下文 | marketScope 只分国内/国外（全球归国外）；chinaRelevance 与 relevanceReason 单独记录国内影响及可核验传导路径；连同分类、可选 domesticSubject、preScores 写入热点 raw_json.aiTags | skills/hotspot-tagging/SKILL.md；server/platform/http/routes/task-routes.mjs；server/platform/persistence/repositories/hotspot-repository.mjs |
| 事件热榜 | 已打标热点与事件历史 | T/eventValue、chinaRelevanceScore（审计字段）和排序；chinaRelevanceScore 不参与 T | server/features/research/domain/event-heat-ranking.mjs |
| 选题机会初筛与深研范围 | 稳定事件、事件热榜、精简事件卡 | 常规创作记录从全局 T 前 40 个合格文章事件做轻量初筛（每批 20 个），给出近期事实、具体可回答问题和读者影响；海外事件需 chinaRelevance≥4。以 T 80%、初筛四项均分 20% 排序，同类事实去重，按配置上限进入深研（默认 8，显式配置 5/8/10/15）；缺少初筛输出且没有合格机会时最多回退 2 个待研事件。direct_practical 项目独立补入。**创作记录**（`curation_mode='radar'`，素材由用户从热点雷达显式选入）不执行初筛、热度/受众/项目分类淘汰和 Top-K 名额限制：全部指定事件进入深研，`selection_policy=curated_radar_selection_all_events`；其余阶段、证据门禁、候选资格与 v4 评分保持常规规则。 | server/features/research/domain/discussion-research.mjs；server/features/research/application/research-pipeline.mjs；server/platform/http/routes/batch-routes.mjs |
| 深研与选题资格门禁 | 入池事件、初筛问题、事件事实卡、研判素材与信号 | 逐事件聚焦最重要的 1–2 条事件内发现和最多 1–2 条事件间关系，保持原有来源与证据边界；阶段 3 再校验近期触发事实和可回答性，无有效依据的候选不进入脑暴 | server/features/research/application/research-pipeline.mjs |
| 脑暴与综合 | 研判依据、候选卡 | 生成 H/B 原始子项；综合阶段可校正 raw readerStakeScore 和饱和扣分 | skills/hotspot-brainstorm/SKILL.md；skills/hotspot-synthesis/SKILL.md；server/features/research/application/research/editorial-exploration.mjs |
| 最终评分 | H/B/P/T/J/S/D、chinaRelevance、materialStrategy、materialFit 与账号公式配置 | resolveScoring 解析和校验 `scoring.formula`；computeFinalScore 对所有候选统一计算 A、DOM、M、C、F 并排序。未分类或缺少 M 时 M 取中性 50；T 缺失时 F 为 null；DOM 缺失时对其余有效分项归一化 | server/shared/domain/topic-scoring.mjs；server/features/research/application/research-pipeline.mjs |
| 候选筛选和产物 | 评分卡、文章资格字段、读者入口 | 通过文章资格、读者入口评分（≥12/20）与读者入口四字段完整性的候选排序；标题词面锚点不参与选题选池，候选标题的打磨与合规留给文章创作阶段；全部落选时按实际拒绝原因提示。写入 topics-ranked.md 和 topic-scoring-candidates.json，记录公式版本 | server/features/research/application/research-pipeline.mjs；server/features/research/domain/topic-candidate-generation.mjs |

## 文章与图文赛道及阶段轨迹

- 工作台内部研判优先使用当前模型的原生联网搜索，失败或无结果时尝试搜索插件。需收到实际搜索调用记录，搜索结果仍须成功读取正文并重新判断角度。外部 Agent 分阶段路径使用配置的搜索插件，失败后保留待补证。搜索或正文读取不可用时记录失败原因。

- 脑暴返回 `NO_ANGLE` 时，系统将候选及证据缺口写入 `sources/topic-evidence-review.json`。默认标为待补证，明确返回 `REJECTED` 且有来源引用时记录为淘汰。两类均不进入正式评分。轨迹接口展示复核原因；无可评分候选时，任务失败信息直接列出复核状态及各候选的 `missingEvidence`，并保留产物路径供查看完整 `reason` 与 `evidenceBoundary`；补证后需重新研判。摘要来源可支持范围明确的角度，核心事实仍需来源支持。常规创作记录对最多 3 条待补证候选搜索，最多读取 2 篇来源正文，再执行一次脑暴。失败或仍缺证据时保留待补证，补证记录及来源写入 `topic-evidence-review.json`；重放只复用已取得来源的补证结果，失败或空结果会在重试时重新搜索。插件搜索和正文读取使用工作台配置的能力槽位，突发专题跳过自动补证。

- 文章和图文候选按各自赛道判断入池；`GET /api/batches/:id/ranking` 的 `inPool` / `eliminationReason` 只表示文章赛道，`GET /api/batches/:id/social-ranking` 的 `inPool` 只表示图文赛道。两个列表均附 `inPoolByTrack` 和 `selection` 状态摘要。
- 纯 GitHub 项目默认保留在图文赛道。只有采集/项目元数据明确标记 `materialStrategy=direct_practical` 的项目，才可在图文池之外最多 3 个进入讨论深研范围与文章候选预选；进入候选不代表自动入文章池，仍执行新近触发事实、可回答性、研判依据、文章资格和最终选池门禁。其他项目不改变原分流。
- `GET /api/batches/:id/selection-trace?track=all|article|social_cards&hotspotId=<id>` 将热点与事件、预选、深研覆盖、评分榜单和持久化候选产物关联，返回每个阶段的状态与原因。`not_reached` 表示前置条件未满足或阶段未运行，`not_selected` 表示执行过筛选但未入选；最终接口显示赛道自己的入池状态与最后可归因原因。
  - 主线提炼分两层：每个选中事件都有一条单事件主线（模型缺失或无效时，以事件卡结论、已确认事实和未核实边界生成 `origin=event_baseline` 的保底主线），多事件主线仅在完成单事件主线后独立生成，并按 `relation_ids` 的端点与连通性单独校验。多事件主线无效只淘汰它自己，不得连带删除任何事件的单事件主线或候选。候选优先挂显式且有效的主线；声明为空、失效或不匹配时回退到所属事件的单事件主线。
  - 组合候选的持久化成员热点会逐一关联到候选，因此成员热点的轨迹会显示已入池。若评分产物声明入选、却未匹配到持久化候选，最终阶段标记为 `unreported`（界面显示“待核对”），避免把评分记录误报为实际入池。
- 当前轨迹从创作记录已持久化产物重建，不新增数据库列或迁移。产物缺失时会明确显示未运行/未记录，不能据此推断为已筛选淘汰。
- 常规深研由前 40 个合格事件的轻量选题机会初筛驱动，不设置固定国内/海外名额；海外事件仍需 chinaRelevance≥4。初筛根据账号画像评估账号读者相关度，允许生活、家庭、工作、学习和兴趣等场景。要求相关度与读者影响至少 4/5、场景具体度至少 3/5、来源依据和具体读者影响；新输入还需近期事实和可回答问题。候选先按模型主题归并；主题标签不同或缺失时，再按同分类事件的关键词与维度归并，避免同一事实换名绕过预算。同类事实、初筛不足、深研预算和初筛缺失分别记录，供轨迹展示。模型原生联网及原文核验的事实门禁保留；突发专题继续使用原有范围。阶段 3 重试仅复用当前版本快照，旧版本重新研判。
- `reader-impact-screening.json` 保存初筛问题、事实与主题；`topk-research-scope.json` 保存范围及逐事件初筛决策；`token-budget-report.json` 同时记录初筛调用量和可用的模型 Token 用量。
- 创作总览的「研判过程」展示只读的「逐事件研判流转」：`GET /api/batches/:id` 从当前产物生成精简 `research_flow`（不重算、不写库、不恢复已丢弃的原始候选），把事件、候选、主线、表达形式、证据复核、评分和入池结果按行关联；缺失产物或进行中的阶段显示为待处理，证据复核候选直接显示其 `missingEvidence`。
- 内部与外部 Agent 分阶段路径共用讨论深研与评分 pipeline，因此适用同一分流与轨迹；外部 Agent 直接提交评分不运行这套阶段 pipeline，其最终候选状态可显示，但没有发生的上游阶段会标记为未执行。

实现入口：`server/features/research/application/batch-selection-trace.mjs`、`server/features/research/domain/discussion-research.mjs`、`server/features/research/application/research-pipeline.mjs`、`server/platform/http/routes/batch-routes.mjs`、`scripts/agent-integration/tools.mjs`。

## 入口间差异

- 工作台 pipeline 与外部 Agent 分阶段入口共用完整的研究依据、脑暴、综合及评分门禁。
- 外部 Agent 直接提交入口不运行脑暴，也不从原始 bScores 重算 H/B/J；它信任提交的 H/B/J 和 S/D，在服务端读取事件 T、P、chinaRelevance，可选接收素材策略/M。未提供 M 时使用中性 50。它与内部流程共用 v4 computeFinalScore，但上游输入与门禁不同。
- 外部 Agent 分阶段入口复用脑暴产物，按相同 v4 公式评分。
- 综合选题路由只对单个综合候选调用 scoreCards，可能没有 T 或国内关联；没有 T 时不产出 F，没有 DOM 时按余下权重归一化。
- 选题池卡片按评分口径分别展示：常规文章候选读取 `event_value / research_value / article_value / competition_penalty / f_score`；突发专题文章候选不改写 v4 字段，候选接口为其附带 `breaking_score`（`model: breaking-article-v1`，字段 `h/b/p/s/d/f`），由 `routeBreakingAnalysis` 持久化的旧映射分项直接给出。卡片显示突发双评分专属拆解与口径说明，不套用常规 v4 公式；选题池页不再展示独立的评分说明折叠区，公式口径以账号配置与本合同为准。
- 突发专题的图文方向分为事件型与工具型：`social_cards` 写 `wechat-event-cards`，`tool_cards`（仅 GitHub 仓库项目）写 `wechat-tool-cards` 与 `material_type=repository`，两者互斥。工具图文沿用突发双评分作为图文适配依据（`scoreProfile=event`），图文候选列表与工具图文编辑室按评分来源选择对应分项展示，不改写为常规工具 FIT 字段。突发候选的 `GET /api/candidates/:id` 返回 `breaking_analysis`，选题池“查看研判”展示事实基座与双评分，不读取常规阶段 0 `research_context`。
- 编辑室与成稿预检对突发文章复用同一套上下文构建（`breaking-editorial-context.mjs`）：`breaking_analysis.factBase` 生成编辑室事件卡和预置 `confirmed_facts`（仅空白时写入，不覆盖人工修改），`hotspot_materials` 的成功正文作为原文摘录/来源文本，失败来源保留错误说明；编辑室 `events/research_context` 与锁定、预检源缓存均使用该上下文。常规创作记录仍读事件卡、阶段 0 研判和 `source-cache`。

## 产物与验证

- 创作记录产物：sources/external-research-report.json、sources/topic-scoring-candidates.json、sources/preselection-ranking.json、topics-ranked.md。
- 公式算法版本仍为 v4；账号可以在 `scoring.formula` 配置 A 内 H/B/P 权重、F 的 A/T/J/DOM/M 权重，以及 S/D 扣分系数和上限。权重输入范围为 0–1 并自动归一化；非法值回退默认值并在评分报告中提示。
- 缺失值规则保持当前行为：T 缺失不产出 F，DOM 缺失时其余分项重新归一化，素材策略未分类或 M 缺失时取中性 50。分数封顶为 0–100。公式不接受任意表达式。
- `topic-scoring-candidates.json` 和外部 Agent 报告记录本创作记录生效的完整归一化公式配置；回放工具优先使用该快照，因此后续调整默认值不会改变可复现的历史评分输入。
- `topics-ranked.md` 在产物中心预览时显示本创作记录实际公式、M 分项和配置提示；旧账号配置仍可运行 `npm run migrate:topic-scoring-v4` 预览，确认后运行 `npm run migrate:topic-scoring-v4 -- --write` 迁移并自动备份。
- `account-context.json` 中的 `scoring.formulaVersion: "v4"` 是本地配置迁移标记；`resolveScoring()` 用它判断是否提示旧配置迁移。历史创作记录仍保留生成时的分数与公式版本，不重算。
- 评分回放输入保存 raw B 子项、hProfile、旧公式输入快照及公式参数；回放比较分数，不重跑候选池门禁或模型决策。
- 回放工具按 v4 重算新排名；旧回放没有素材策略/M 时以 `unclassified` 和中性 M=50 重算对照，不修改归档创作记录，也不推断编辑采纳结果。
- 相关测试：test/topic-scoring.test.mjs、test/research-pipeline.test.mjs、test/external-event-card-batching.test.mjs、test/topic-candidate-generation-domestic.test.mjs。
- 回放：node scripts/quality/backtest-topic-scoring.mjs <batch-workdir>。

## 变更触点

- 公式与配置：server/shared/domain/topic-scoring.mjs、server/features/research/application/research-pipeline.mjs、account-context.example.json、public/src/core/account-context.js。
- Agent 评分字段：skills/hotspot-brainstorm/SKILL.md、skills/hotspot-synthesis/SKILL.md、skills/hotspot-tagging/SKILL.md、server/platform/http/routes/candidate-routes.mjs。
- 外部契约：server/platform/http/routes/task-routes.mjs、scripts/agent-integration/tools.mjs、API.md。
- 标签持久化：server/platform/persistence/repositories/hotspot-repository.mjs。
