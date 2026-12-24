# 贴文当前流程契约

## 用户目标与范围

从创作记录或突发快评得到适合今日头条微头条的候选，生成、审阅并复制文案。工作台不连接头条账号或自动发布。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 创作记录 | [研判](../../server/features/research/application/research-pipeline.mjs) | 表达形式决策可选择 micro_post |
| 突发快评 | [突发分析](../../server/features/articles/llm/breaking-analysis-pipeline.mjs) | 复用事实基座，单独计算贴文分，补证达推荐门槛自动入池，其余由用户确认 |
| UI | [编辑](../../public/src/views/micro-post.js) | 抓取来源、生成、保存、审稿、文案修正、复制 |
| HTTP / MCP | [候选接口](../../server/platform/http/routes/candidate-routes.mjs)、[外部工具](../../scripts/agent-integration/tools.mjs) | 外部 Agent 可保存草稿和读取结果 |

## 阶段与数据流

1. 创作记录按单个角度选择表达形式。贴文按读者价值、证据、账号匹配、时效和短篇适配评分。总分至少 60 且证据至少 60 时可在贴文编辑页选择。
2. 突发分析读取已抓取素材并生成事实基座。贴文需有可回指来源的已确认事实、证据分至少 60、总分至少 55，才满足常规入池条件。已评分但暂缓的贴文默认不选，可手动勾选并确认以「需核验」入池，保留原始评分及风险提示。旧分析缺少贴文评分时需重新分析。预选贴文且证据低于 60 或缺少有效事实时，每次分析通过 [联网补证](../../server/features/research/application/research/topic-evidence-research.mjs) 搜索一次，优先模型联网，失败回退插件，最多读取两篇新正文。复评必须有模型核验的新来源支持中高置信事实，满足证据门槛且总分至少 70 时仅自动追加贴文轨道。搜索或复评失败保留初评，无可用原文时提示补充。
3. 编辑时读取已抓取的候选来源及账号定位。来源不足须先抓取。生成保存为草稿，审稿核验事实、来源和风险。修改正文后审稿状态重置。
4. 审稿未通过且有问题清单时，界面提供「文案修正」。服务以已保存的失败审稿意见、当前表单草稿和已抓取来源调用模型改写，保存为待审稿草稿（清空旧审稿结果），界面随后自动重新审稿；修正稿仍须通过审稿才能复制。审稿通过或无问题清单时拒绝修正。
5. 草稿、来源与审稿结果保存在 SQLite 的 micro_posts。通过审稿后可在界面复制。模型审稿结果仍需作者确认。

## 入口间差异

内部生成与审稿调用工作台模型。外部 Agent 可自行写作并通过工具保存草稿，审稿工具会调用工作台模型。两者共用草稿存储，保存草稿会清除旧审稿结果。

## 产物与验证

- 侧栏「贴文创作 → 贴文编辑」直接打开独立页面。在当前记录内切换选题、编辑草稿和查看审稿状态。选题总览的「贴文选题池」位于 #overview/micro，点选候选进入 #micro-editor/候选行号。
- 贴文选题池复用图文候选的 `candidate-card` 骨架：右上候选编号、标题/类型标签、切入角度说明、池角色/来源/风险元信息、灰底评分条、待核验状态与“进入贴文编辑 → / 更多 → 移出贴文池”操作区；评分条在无创作分项时显示类型/评分/微头条渠道，若存在 `creative-v1` 分项则按读者/证据/账号/时效/简洁六列展示。候选列表摘要接口仅对 `micro_post` 追加 `angle/thesis`，文章摘要不加载详情字段。
- [专项测试](../../test/micro-post.test.mjs)覆盖评分、两条分流、来源与成稿审稿；[卡片一致性测试](../../test/topic-pool-card-style.test.mjs)约束贴文与图文共用样式。

## 变更触点

[评分](../../server/features/research/domain/creative-recommendation.mjs)、[写作技能](../../skills/micro-post-writing/SKILL.md)、[外部技能](../../agent-integrations/skills/jianzi-micro-post/SKILL.md)、[迁移](../../server/platform/persistence/migrations.mjs)。
