# 写作技能选择与执行

## 用户目标与范围

热点文章、自主写作和早报文章支持单次选择主写、标题、审稿、自然化和 SEO。自然化和 SEO 可分别跳过。

## 入口与实现

| 页面 | HTTP 路由 | 流水线 |
| --- | --- | --- |
| public/src/views/editorial.js | article-routes.mjs 的 ai/article | server/features/articles/application/article-pipeline.mjs |
| public/src/views/tutorial.js | candidate-routes.mjs 的 custom-articles 和 custom-article-runs | server/features/articles/llm/tutorial-pipeline.mjs |
| public/src/views/daily.js | task-routes.mjs 的雷达及批次早报 | server/features/articles/llm/daily-pipeline.mjs |

## 阶段与数据流

| 阶段 | 输入 | 结果 | 实现 |
| --- | --- | --- | --- |
| 选择 | skillId、stageSkills | 明确选择优先，其次入口默认，最后内置。显式不兼容时报错 | server/platform/skills/entry-routing.mjs |
| 任务 | skillSelection、stageSelections | 主写及各阶段选择传给流水线 | server/features/batches/application/ai-job-handlers.mjs |
| 执行 | 所选技能包及事实材料 | 正文、阶段稿、审核结果 | 上表三条流水线 |

仅 humanizer、seo 接受 `__skip__`，快照记录 skipped。自主写作和早报保留透传文件。复用快照时恢复冻结技能提示词和跳过状态，显式重新选择走新任务。旧热点快照没有的可选阶段不补跑。

## 入口间差异

热点主写默认沿用文章类型，选技能后保留通用起草规则、锁定简报、账号策略和结构蓝图。第三方审稿先修订，系统独立核验。SEO 改写后复核，字数调整后锁定标题。早报主写接收事件卡，自主写作按教程或经验选择输入。两者先锁标题再加工，早报审稿技能也参与最终检查。单步起草、独立复审、早报图文和[外部 Agent 自行成稿](external-agent-article-production.md)走各自流程。

## 产物与验证

生成快照记录选择、技能包版本和提示词。热点文章另有 00-stage-executions.json、00-skill-manifest.json 和结构蓝图。运行 `node --test test/writing-slots.test.mjs` 检查实际模型请求。

## 变更触点

[API](../../API.md)、[技能选择控件](../../public/src/core/skill-selection.js)、[生成快照](../../server/platform/skills/registry.mjs)、[账号策略](account-editorial-playbook.md)。
