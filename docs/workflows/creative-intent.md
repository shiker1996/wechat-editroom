# 创作意图与选题研判

## 用户目标与范围

在热点雷达为事件记录作者观点和关注点，在创作记录中填写跨事件的补充创作思路。研判结合账号定位和事实，提炼单事件或多事件主线并生成创作角度。

## 入口与实现

| 入口 | 实现 |
| --- | --- |
| 雷达事件批注 | [界面](../../public/src/views/radar.js)、[雷达服务](../../server/features/collection/application/radar.mjs) |
| HTTP / MCP | [雷达路由](../../server/platform/http/routes/system-routes.mjs)、[工具](../../scripts/agent-integration/tools.mjs) |
| 研判 | [模型输入与结果](../../server/features/research/application/research/discussion-research-stage.mjs)、[入池](../../server/features/research/application/research-pipeline.mjs) |

## 阶段与数据流

1. 批注保存在本机，按事件及素材锚点匹配。创建或追加记录时随素材保存批注快照。修改雷达批注不会改写已有素材快照。记录级用户思路存 `user_creative_intent`，系统导入说明存 `selection_context`；批注只走事件级 `event_comments`，不重复进入整体意图。升级前合并保存的雷达备注按“选题 / 命题 / 角度 / 雷达事件”导入标记兼容拆分：标记前作为用户自述思路，标记后归入导入说明；没有导入标记的旧雷达备注整体按用户思路兼容读取。用户自述只代表意图，不是事实。模型返回的批注引用按实际 `event_comments` 与候选事件范围校验，无效引用写入 `rejected_intent_comment_ids`。
2. 单事件研究与关系研究完成后，执行 `discussion-research.mainline`，提炼单事件及多事件主线。多事件须由已有关系连接，主线记录事实依据和待核边界。角度可覆盖所引用主线事件范围内的全部或部分事件，不能跨到无关事件。
3. `discussion-research.topic_generation` 使用主线、账号定位、`user_creative_intent`、`event_comments`、近期文章和图文标题及反馈推演角度；`selection_context` 仅作为导入背景。本阶段只产出角度，不决定表达形式，也不输出 creative-v1 分项。用户意图和历史表现只供推演，事实须由来源支持。
4. `discussion-research.expression_decision` 独立读取已绑定的角度、主线和事件可用仓库，为每个 `candidate_id` 返回恰好一条表达形式决策；结果写入 `creative-expression-decisions.json`。程序覆盖角度阶段可能残留的形式字段；缺失或无效决策记入 `expression_decision_audit`，不能让旧字段直接决定形式。`event_cards` 必须给出 `reader_value / evidence / account_fit / visual_clarity`，`tool_cards` 必须给出 `reader_value / evidence / account_fit / practical_use / usability`，且各项为 0–100 数字；缺项或非法值分别记为 `missing_value_dimensions / invalid_value_dimensions`，不能记成 `decided`。发现这类图文分项问题时，第 4 阶段会把具体候选和缺失字段反馈给模型重试一次；仍不通过则研判失败并保留从阶段 3 快照重试的入口，不再静默淘汰该角度。
5. 文章分支沿用既有 F 评分、资格门禁和入选名额，不计算 creative-v1 分项，也不套用图文 60 分线。事件图文与工具图文分支按各自权重计算：事件图文为读者收益 25%、证据 30%、账号匹配 15%、可视化清晰度 30%；工具图文为读者收益 20%、证据 20%、账号匹配 15%、实用性 30%、使用便利性 15%，并须匹配关联仓库。图文分项须完整，低于 60 分不自动入池。
6. 第 5 阶段统一选题推荐在两个分支评分之后执行，使用 `buildUnifiedCreativeRecommendations` 汇总三类角度、分数、推荐状态与图文分项，其推荐结果直接决定图文入池，并与文章分支的既有入选结果合并写入 `creative-recommendations.json`（schema v3）。`creative-mainlines.json` 保存主线。

外部可见的研判进度统一为五个阶段：`01 事实研究`、`02 主线提炼`、`03 创作角度推演`、`04 表达形式决策`、`05 统一选题推荐`。进度日志使用同一编号与阶段名；“全量深研流程”按这五步展示，并由任务日志中的阶段标记驱动当前步骤、已完成步骤和待执行步骤。打标、事件卡复用等准备动作不再占用研判阶段编号。

创作总览未完成研判时，先展示默认展开的研判过程与执行日志，再展示默认展开的雷达素材，隐藏尚无候选的选题结果；这样启动或观察研判时无需滚过素材即可看到五阶段进度。研判完成后选题结果前置，素材、过程与日志默认收起，避免空状态抢占启动前的注意力。页头在无研判结果时显示“待研判 / 深度研判中 / 研判失败”，不再把尚未运行的记录标成“研判”。

已完成研判且处于活跃状态的创作记录在页头保留“重新研判”次要操作，沿用同一模型选择并需二次确认。确认后优先复用雷达标签与事件卡（缺失才补全），重新执行完整五阶段；会重新调用模型，覆盖研判产物并清理未锁定的自动候选，人工锁定、写作中、审稿、预览或已发布候选保留。运行期间自动展开研判过程与执行日志、隐藏旧的选题结果，完成后回到结果视图。

## 入口间差异

内部模型与外部 Agent 共用阶段输入及校验。外部 Agent 依次提交主线、角度结果、表达形式决策，由同一流水线计算分项加权分与入池。外部研判在创建 ledger 时冻结历史内容与反馈快照，后续历史变化不改写已开始任务，也不使其失效。文章评分沿用原有公式，跨形式分数尚未经过历史样本校准。

## 产物与验证

在创作记录的本批产物中查看研判结果。运行 `node --test test/creative-intent.test.mjs` 和 `npm test`。

## 变更触点

数据库迁移、雷达接口、MCP 工具、研判提示与候选持久化均需同步检查。
