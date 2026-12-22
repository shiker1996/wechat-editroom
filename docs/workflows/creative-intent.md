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
4. `discussion-research.expression_decision` 独立读取已绑定的角度、主线和事件可用仓库，为每个 `candidate_id` 返回恰好一条表达形式决策；结果写入 `creative-expression-decisions.json`。程序覆盖角度阶段可能残留的形式字段；缺失或无效决策记入 `expression_decision_audit`，不能让旧字段直接决定形式。
5. 文章分支沿用既有 F 评分、资格门禁和入选名额，不计算 creative-v1 分项，也不套用图文 60 分线。事件图文与工具图文分支按各自权重计算：事件图文为读者收益 25%、证据 30%、账号匹配 15%、可视化清晰度 30%；工具图文为读者收益 20%、证据 20%、账号匹配 15%、实用性 30%、使用便利性 15%，并须匹配关联仓库。图文分项须完整，低于 60 分不自动入池。
6. 第 5 阶段统一选题推荐在两个分支评分之后执行，使用 `buildUnifiedCreativeRecommendations` 汇总三类角度、分数、推荐状态与图文分项，其推荐结果直接决定图文入池，并与文章分支的既有入选结果合并写入 `creative-recommendations.json`（schema v3）。`creative-mainlines.json` 保存主线。

## 入口间差异

内部模型与外部 Agent 共用阶段输入及校验。外部 Agent 依次提交主线、角度结果、表达形式决策，由同一流水线计算分项加权分与入池。外部研判在创建 ledger 时冻结历史内容与反馈快照，后续历史变化不改写已开始任务，也不使其失效。文章评分沿用原有公式，跨形式分数尚未经过历史样本校准。

## 产物与验证

在创作记录的本批产物中查看研判结果。运行 `node --test test/creative-intent.test.mjs` 和 `npm test`。

## 变更触点

数据库迁移、雷达接口、MCP 工具、研判提示与候选持久化均需同步检查。
