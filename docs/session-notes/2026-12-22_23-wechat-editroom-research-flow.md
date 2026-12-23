# wechat-editroom 开发会话纪要

## 研判五阶段、创作总览与重新研判

| 项目 | 内容 |
| --- | --- |
| 时间范围 | 2026-12-22 晚—2026-12-23 上午 |
| 参与 | 用户、AI 开发助手（本会话） |
| 项目 | `wechat-editroom`（见字工作台） |
| 主题 | 研判流程从旧评分混合逻辑收敛为五阶段；修正表达形式决策校验；调整创作总览的进度展示；补回“重新研判”入口；用真实记录验收并绘制实例流程图 |
| 当前状态 | 改动已落地；相关定向回归通过；示例记录已完成重跑，文章与事件图文两个池均有结果 |

## 一、结论摘要

1. **全量深研现在有清晰、统一、可观察的五阶段**：`01 事实研究 → 02 主线提炼 → 03 创作角度推演 → 04 表达形式决策 → 05 统一选题推荐`。后端日志、前端进度卡、文档和测试使用同一套阶段名。
2. **文章与图文不再混用评分**：文章继续使用既有 F 分、资格门禁和入选结果；只有事件图文、工具图文进入 creative-v1 分项加权。最终由第 5 阶段统一输出推荐结果并驱动入池，`creative-recommendations.json` 升级为 schema v3。
3. **实际首轮重跑暴露了一个新校验漏洞并已修复**：`MR-T-002` 被选为事件图文，但模型返回的 `value_dimensions` 为空，旧代码仍记为 `decided`，随后因为无法算分而静默落选。现在缺项会被拦下，带具体候选和缺失字段反馈给模型重试一次；仍不通过则明确失败并进入可重试流程。
4. **创作总览按阶段重排了信息层级**：未研判时先看到研判过程与执行日志，再看到雷达素材；空白选题结果、0 份产物不占位。研判完成后选题结果前置，过程、日志、素材默认收起。
5. **补回了完成后的“重新研判”入口**：活跃记录研判完成后，页头仍保留模型选择和次要操作“重新研判”；需要二次确认，运行中自动展开过程与日志并隐藏旧结果，避免静默覆盖或重复提交。
6. **真实重跑验证通过**：2026-12-23 09:12:50—09:14:00 的 `437c1ab4-8c59-48f7-b845-4d37496a1341` 任务完成，4 个稳定事件 → 2 条主线 → 2 个创作角度 → 2 条表达形式决策，最终入池 **1 篇文章（核心8条，F=57）** 和 **1 组事件图文（AI 事件图文预选，75.6 分，`wechat-event-cards`）**。

## 二、时间线

| 时间（2026） | 讨论或动作 | 结果 |
| --- | --- | --- |
| 12-22 晚 | 对照用户给出的流程图，审查并调整研判流程语义 | 表达形式决策从角度阶段拆出为独立模型阶段；统一推荐独立成第 5 阶段；修复文章推荐与入选矛盾、多事件主线子集角度、批注引用校验、创作意图与导入说明混用等问题 |
| 12-22 晚 | 完成当轮相关回归 | 14 个测试套件、156 个用例通过 |
| 12-22 23:04 左右 | 查看 `http://127.0.0.1:4317/api/artifacts/106989/preview` | 判定该产物不走新流程：`schema_version: 2`、无 `creative-expression-decisions.json`、文章仍带 creative-v1 分项、文章已入选却 `recommended:false`。原因是 4317 仍是改动前启动的旧实例；结论是重启并重跑，而不是只刷新页面 |
| 12-23 08:53 左右 | 用户截取未研判的“创作总览”页面并让助手从交互设计角度检查 | 发现空“选题结果”占首屏、真正需要确认的雷达素材/研判过程/执行日志全部折叠，页头还显示“当前阶段·研判” |
| 12-23 上午 | 调整未研判总览、五阶段进度与完成态 | 素材、过程、日志默认展开；过程前移到素材之前；结果无候选时隐藏；页头状态改为待研判/深度研判中/研判失败/研判已完成。五阶段日志与进度卡上线 |
| 12-23 上午 | 查看用户第一次重跑后的 [107022](http://127.0.0.1:4317/api/artifacts/107022/preview) 与本批产物 | 确认已走新流程：独立 `expression_decision` 阶段、五阶段日志、schema v3 推荐都已出现；但发现 `MR-T-002` 选事件图文后 `value_dimensions:{}` 仍未报错，导致 `score:null`、`recommended:false`、图文池为空 |
| 12-23 上午 | 修复表达形式决策校验并增加反馈重试 | 缺项/非法值分别记为 `missing_value_dimensions` / `invalid_value_dimensions`，不记 `decided`；第 4 阶段带具体候选与缺失字段重试一次；两次仍失败则研判失败，不再静默淘汰 |
| 12-23 上午 | 用户指出完成后没有“重新研判”按钮 | 页头为活跃且已完成的雷达创作记录增加“重新研判”次要按钮；确认后复用雷达标签/事件卡重新执行完整五阶段；运行期间展开过程与日志、隐藏旧结果 |
| 12-23 09:12:50—09:14:00 | 用户实际点击“重新研判” | 第 4 阶段在 09:13:51 触发一次校验重试并补齐分项；最终 1 篇文章 + 1 组事件图文，两个池各有 1 条结果 |
| 12-23 09:16—09:20 左右 | 以该创作记录为例绘制五阶段实例图 | 生成实例流程图并留档 |

## 三、已落地改动

### 1. 研判流程语义与契约

- 阶段名统一为：01 事实研究、02 主线提炼、03 创作角度推演、04 表达形式决策、05 统一选题推荐。
- 角度生成阶段只产角度，不再决定表达形式或输出 creative-v1 分项；表达形式由独立的 `discussion-research.expression_decision` 阶段逐候选决定。
- 文章继续使用既有 F 分与入选名额，不计算 creative-v1，也不套用图文的 60 分线；事件图文/工具图文才用分形式权重与 60 分推荐线。
- 统一推荐阶段的推荐结果直接驱动图文入池；`creative-recommendations.json` 为 schema v3、`stage: unified-creative-recommendation`。
- 多事件主线允许覆盖其事件集合范围内的子集角度；覆盖补生成保留与待补事件相交的主线。
- 外部研判 ledger 创建时冻结 `creativeHistory`；后续实时历史或反馈变化不使已开始任务失效。

### 2. 创作意图与批注

- 迁移 v58：`batches.user_creative_intent` 与 `batches.selection_context` 分开保存，用户补充思路不再混入系统生成的导入说明。
- 雷达事件批注只走 `event_comments`；`intent_comment_ids` 按真实批注与候选事件范围校验，无效引用写入 `rejected_intent_comment_ids`。
- 旧合并备注按“选题 / 命题 / 角度 / 雷达事件”导入标记兼容拆分；无法确认来源的文本不作为事实。
- 内部模型与外部 Agent 共用表达形式决策输入与校验；外部阶段提交走同一校验和重试路径。

### 3. 五阶段进度与创作总览

- 后端进度日志改用统一阶段名，移除了容易混淆的“阶段 0 / 0.5 / 1-3”等旧编号。
- 新增 [research-flow.js](../../public/src/core/research-flow.js) 解析任务日志中的阶段标记，驱动五阶段卡片；忽略模型“思考：…”日志，避免误判阶段。
- 未研判总览顺序调整为：补充创作思路 → 研判过程（默认展开）→ 执行日志（默认展开）→ 雷达素材（默认展开）→ 导入说明 → 产物。
- 研判完成后：选题结果前置；过程、素材、日志默认收起。无候选时隐藏“选题池”，0 份产物时不渲染产物区。
- 页头状态随任务变化：`待研判 / 准备研判 / 深度研判中 · 0X 阶段 / 研判失败 / 研判已完成`。
- 在研判过程中启动任务时滚动到研判过程，而不是只滚到日志底部。

### 4. 表达形式决策校验与重试

- `event_cards` 必填：`reader_value / evidence / account_fit / visual_clarity`。
- `tool_cards` 必填：`reader_value / evidence / account_fit / practical_use / usability`。
- 每个分项值必须是 0–100 的数字；缺项记为 `missing_value_dimensions`，类型或范围非法记为 `invalid_value_dimensions`。
- 校验不通过的候选回到 `missing`，不再标为 `decided`；`expression_decision_audit.rejected` 记录原因，审计状态为 `incomplete`。
- 第 4 阶段重试提示会把具体候选、缺失字段和非法值写入下一轮模型消息；调试记录可在 `discussion-research-input.json` 的 `attempt: 0` / `attempt: 1` 中看到。
- 两次尝试仍不通过时，研判会明确失败，按 invalid_model_output 记录并进入既有阶段失败重试链路，不再把问题留到下游“无声落选”。

### 5. 重新研判入口

- 条件：雷达创作记录、活跃状态、`researchDone`。
- 页头显示模型选择 + 次要按钮“重新研判”；“标记完成”保持主操作。
- 二次确认写明：会重新执行五阶段、覆盖上一轮研判产物、清理未锁定的自动候选、保留已锁定/写作中/审稿/预览/已发布候选；会重新调用模型并可能产生费用。
- 发起后按钮禁用并显示“正在启动…”。复用现有 `/api/batches/:id/ai/auto`，不改变接口或数据库结构；优先复用雷达标签与事件卡，缺失才补全。
- 确认后展开“研判过程”和“执行日志”，隐藏旧“选题结果”，页头进入“准备研判”，进度卡实时更新；完成后回到新的结果视图。
- 若已手动“标记完成”，先点“重新打开”；归档记录不提供重跑。

### 6. 实例流程图

以本次重跑后的真实产物绘制，覆盖每一步的输入输出、文章/事件图文分支、校验重试和最终入池结果。

![研判五阶段流程实例图](../diagrams/research-five-stages-2026-12-23-2a7ff33cdc.png)

图文件：[research-five-stages-2026-12-23-2a7ff33cdc.png](../diagrams/research-five-stages-2026-12-23-2a7ff33cdc.png)

## 四、验收案例：`2026-12-23-2a7ff33cdc`

| 项目 | 实际结果 |
| --- | --- |
| 记录 | 创作记录｜关注前 5 个事件（`curation_mode: radar`） |
| 最新任务 | `437c1ab4-8c59-48f7-b845-4d37496a1341`，type `auto`，status `completed` |
| 任务时间 | 2026-12-23 09:12:50—09:14:00（Asia/Shanghai） |
| 01 事实研究 | 8 条素材 → 4 个稳定事件；4 份事件报告、25 条研判素材、9 条有证据关系 |
| 02 主线提炼 | 2 条主线：`ML-001`（2 个事件，额度活动与退订反应的并置）；`ML-002`（3 个事件，护栏摩擦信号的同期扩散） |
| 03 创作角度推演 | 2 个角度候选 `MR-T-001`、`MR-T-002`；`S7ADCBBDEFA`（分词器争议）因缺失败细节/代码/对照数据标记 uncovered，未成题 |
| 04 表达形式决策 | `MR-T-001 → article`；`MR-T-002 → event_cards`。首次 `MR-T-002` 的 `value_dimensions` 为空被拦下，09:13:51 带缺失字段重试并补齐：读者价值 78、证据 62、账号匹配 80、可视化 85 |
| 05 统一选题推荐 | 文章 `MR-T-001`：F=57，`article_selected=true`，`recommended=true`，保留为文章；文章不套 60 分线 |
|  | 事件图文 `MR-T-002`：`78×25% + 62×30% + 80×15% + 85×30% = 75.6`，`recommended=true` |
| 最终入池 | 文章池 1 条：核心8条《同一天加额度又收紧护栏：Anthropic用户为何仍要取消Max订阅？》；事件图文池 1 条：AI 事件图文预选《Opus 5.6连家谱研究都拦：安全护栏为何从边缘案例扩散到日常任务？》，`output_mode=wechat-event-cards` |
| 相关产物 | [creative-recommendations.json](../../topics/2026-12-23-2a7ff33cdc-orchestrated/sources/creative-recommendations.json)（schema v3）、[creative-expression-decisions.json](../../topics/2026-12-23-2a7ff33cdc-orchestrated/sources/creative-expression-decisions.json)（2/2 decided，audit complete）、[creative-mainlines.json](../../topics/2026-12-23-2a7ff33cdc-orchestrated/sources/creative-mainlines.json)（2 条主线） |
| 产物预览 | [107022 creative-expression-decisions.json](http://127.0.0.1:4317/api/artifacts/107022/preview) |

> 注意：重跑是重新调用模型生成，不是回放。第一次重跑（09:02 左右）产生 3 个角度且 `MR-T-002` 缺分项；修复后 09:14 的重跑产生 2 个角度，候选标题和分数也随之变化。

## 五、验证记录

- 2026-12-22 当轮相关回归：14 个测试套件、156 个用例通过。
- 表达形式决策校验与重试：`creative-recommendation.test.mjs`、`discussion-research-stage.test.mjs`、`creative-intent.test.mjs`、`external-research-stage-bridge.test.mjs`、`radar-content-routing.test.mjs`、`pipeline-failures.test.mjs` 等相关套件通过；其中包含缺项/非法值域、缺项反馈重试后通过、以及既有外部阶段与失败重试回归。
- 创作总览 / 五阶段进度 / 重新研判：`research-flow-progress.test.mjs`、`auto-pipeline.test.mjs`、`action-hierarchy.test.mjs`、`workbench-ux-polish.test.mjs`、`record-workspace-ui.test.mjs` 等相关套件通过。
- `node --check`、改动文件 `git diff --check`、`npm run build:styles` 通过；4317 已确认提供更新后的前端模块与样式。
- 环境限制：当前沙箱内无头浏览器启动被限制，未补新的页面截图；创作总览改动通过代码/DOM 断言、静态资源可用性与给定截图核对。全量 `npm test` 与浏览器 E2E 尚未在这一轮统一重跑。

## 六、风险、边界与后续

1. **重新研判结果不稳定**：模型重新生成会出现候选数、标题、分数变化；现有数据保留规则只保护已锁定、写作中、审稿、预览、已发布候选，其余自动候选可能被替换。重跑前确认框与日志提示已写明。
2. **校验失败重试只有一次**：尝试 0 缺分项会带反馈重试一次；两次均失败则第 4 阶段整体失败并记录阶段失败，需通过既有失败重试入口从阶段 3 快照恢复，不会继续进入统一推荐。
3. **仍需补全的验证**：合并前建议在正常桌面环境补跑全量 `npm test`、浏览器 E2E，并目视检查桌面/移动端与浅色/深色主题下的五阶段卡片、展开状态和“重新研判”确认框。
4. **流程语义提醒**：`ML-001` / `ML-002` 是“同期并置”而非已证实的因果；角度、表达形式和统一推荐都应保留该事实边界，不能把同日发生写成因果。

## 七、关键实现与文档索引

| 类型 | 文件 |
| --- | --- |
| 表达形式决策校验与统一推荐 | [creative-recommendation.mjs](../../server/features/research/domain/creative-recommendation.mjs) |
| 第 4 阶段反馈重试、五阶段提示与解析 | [discussion-research-stage.mjs](../../server/features/research/application/research/discussion-research-stage.mjs) |
| 五阶段进度日志、统一推荐产物 | [research-pipeline.mjs](../../server/features/research/application/research-pipeline.mjs) |
| 五阶段进度状态解析 | [research-flow.js](../../public/src/core/research-flow.js) |
| 创作总览、重跑按钮、进度刷新 | [batch-drawer.js](../../public/src/views/batch-drawer.js) |
| 五阶段卡片与隐藏规则样式 | [production.css](../../public/styles/production.css) |
| 工作流契约（含 rerun 与校验） | [creative-intent.md](../workflows/creative-intent.md) |
| 前端交互与重跑测试 | [research-flow-progress.test.mjs](../../test/research-flow-progress.test.mjs) |
| 校验与重试测试 | [creative-recommendation.test.mjs](../../test/creative-recommendation.test.mjs)、[discussion-research-stage.test.mjs](../../test/discussion-research-stage.test.mjs) |
| 实例图 | [research-five-stages-2026-12-23-2a7ff33cdc.png](../diagrams/research-five-stages-2026-12-23-2a7ff33cdc.png) |

---

整理时间：2026-12-23 09:22（Asia/Shanghai）
