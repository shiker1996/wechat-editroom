# 外部 Agent 文章成稿当前流程契约

## 用户目标与范围

- 外部 Agent 根据锁定简报与事实材料生成文章草稿，完成核验、审稿和字数检查后交用户确认。
- 外部路径复用工作台的候选、来源、事实基座、字数配置读取和确定性本地审计；不启动内部文章成稿模型链。
- 评论与建议优先服务运行时账号 Playbook（`editorialPlaybook`）与锁定简报指定的目标读者；不预设具体职业或固定受众。受众、标题策略、结构模板和表达边界以该账号 Playbook 为准，不继承其他账号的画像或历史样本。
- 文章可以用钩子开篇，但核心评论前应尽早交代事实、来源和边界，并解释事实如何支持判断；行动建议只在主要受众确有具体选择且证据充分时提出。
- 内容价值审阅结合题材看主题/原创表达、真实创作与素材归属、读者增量/理解/判断/共鸣、专业内容的可靠知识或经确认实践；这些不是每篇必须同时具备的硬标签。热点评论有可靠事实、原创解释和具体读者增量即可成立，不以作者亲历或行动建议为普遍门槛。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| MCP 工作流指引 | `agent-integrations/skills/jianzi-topic-to-article/SKILL.md` | 写作、事实核验、自审、返修和用户确认要求 |
| MCP 工具 | `scripts/agent-integration/tools.mjs` | 读取设置、读取候选/文档、确定性审计和保存草稿/终稿 |
| 本地审计 | `server/features/articles/application/external-article-local-audit.mjs` | 结构、字数、标题风险和内部流程措辞检查；不做事实审稿 |
| 字数口径 | `server/features/articles/application/article-pipeline-contract.mjs`、`server/platform/integrations/runtime-settings.mjs` | Markdown 可见字符算法及全局可见字数配置 |
| 内部模型流程参考 | `server/features/articles/application/article-pipeline.mjs` | 事实门禁、结构化审稿、最多两轮返修及字数调整/调整后复核 |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 准备 | 候选、锁定简报、事实材料 | 外部 Agent 读取设置中的 `articleLength` 和已抓取来源，并优先读取锁定简报中的 `target_reader` / `reader_job`，据此聚焦本篇视角；字段缺失时退回账号级画像并提示，不阻断写作。另检查 `experience_required` / `confirmed_experiences`；若明确依赖亲历但缺少作者确认材料，则追问作者并暂停该写作路径 | `jianzi_settings_summary`、`jianzi_candidate_get`、外部 Agent Skill |
| 写作与事实核验 | 项目基础写作提示、账号 Playbook、锁定简报、事实材料 | 按账号 `structureTemplates`（或简报 `material_brief.structure_template_id`）选择结构模板，生成 Markdown 正文并暂用草拟标题；联网核验影响标题、核心结论和读者行动的关键事实；不得为套模板制造冲突、情绪、经历或行动建议 | 外部 Agent Skill |
| 审稿与定点返修 | 草稿、实际查阅的来源 | 按文章审阅标准检查简报兑现、事实、归因、论证、标题与风险；评估四类内容价值信号但不要求每篇全覆盖；热点评论若有事实、原创解释和读者增量，不因无亲历/行动建议自动判低价值；最多两轮实质问题修订/复审 | 外部 Agent Skill（外部模型自执行） |
| 字数调整 | 已审稿文章、设置范围或用户指定范围 | 超范围时最多两轮扩缩；调整后复核受影响句段；本地审计可传 `articleLength:{min,max}` | `jianzi_article_local_audit`、`auditExternalArticleLocally` |
| 标题锁定 | 审稿并完成字数调整的文章、锁定简报、事实材料和账号 `editorialPlaybook.titleStrategy` | 生成 6–10 个不同标题类型的候选并选定一个：遵守账号 `maxChars` 与 `avoid`，主旨透明、1–2 个核心搜索词、少于 25 字；记录 `pattern`/`signals`/`evidence_basis`；检查近期标题高度相似，人物/IP、有效数字、事实情绪和清楚反差按证据与账号偏好择用、不强凑；最终标题写入唯一 H1 | 外部 Agent Skill；对照 `prompts/articles/title.md`、`skills/title-generator/SKILL.md` |
| 保存与确认 | 审稿和长度检查完成的文章 | 先保存 draft 并回读；用户确认具体文章后才保存 final | `jianzi_article_document_save`、`jianzi_article_documents` |
| 排版前确认 | 已保存的 final | 检查当前审核状态。有效审核可继续排版。正文变更导致审核失效时，读取审核问题与正文哈希，用户明确确认后提交哈希和问题指纹。仅配图注释变化可保留有效审核，标题校验失败须先修改。 | `jianzi_article_review_issues`、`jianzi_article_review_confirm`、`jianzi_article_typeset_submit` |

`jianzi_article_local_audit` 是确定性提醒，不是模型审稿或事实核验门禁。MCP 外部路径的审稿由外部 Agent 执行，不能声称工作台已自动审稿通过；超限且两轮后仍不符合时应报告实际字数及目标范围。

## 入口间差异

- 基础成稿提示句与 `prompts/articles/draft.md` 一致，但内部模型链按文章类型注入提示组件；外部 Agent 根据 Skill 和简报执行相应表达。
- 锁定简报携带本篇 `target_reader` 与 `reader_job`；两条路径都优先服务本篇画像，缺失时才回退账号级读者背景。内部链在写作输入产物中记录缺失提醒，外部 Agent 在准备阶段提示但不阻断。
- 内部链自动生成事实基座、调用联网事实与证据审稿门禁、记录审稿历史、按配置返修最多两轮，再按配置字数调整最多两轮并复核改动。
- 外部链使用 MCP 已保存的事实/来源材料，外部 Agent 自行联网核验和审稿；MCP 本地审计只做确定性检查。两条路径的门禁自动化和审计产物不同。
- 两条路径共用主要受众优先和事实铺垫原则，但执行不同：内部链由运行时写作提示、编排 Skill 和审稿门禁承载；外部链由分发 Skill 和外部 Agent 自行审稿承载，本地审计不验证这两项语义要求。
- 两条路径现已共用标题策略，但阶段不同：内部链在审稿、长度调整后运行 `title-lock`；外部 Agent 先用草拟标题写作，审稿和长度调整后按相同规则生成候选并锁定唯一 H1。外部保存接口不负责生成标题或校验标题策略。
- 内部链额外生成 `00-article-blueprint.json`、`03-title-lint.json` 与非阻断的 `09-growth-review.json`；外部 Agent 路径在 Skill 指引下自行执行同等的账号策略与结构选择，不产生这些自动产物。账号 Playbook 约定见 [account-editorial-playbook.md](./account-editorial-playbook.md)。
- 亲历门禁也有意不同：内部编辑室原有作者提问与确认不变；外部 Agent 读取已锁定的 `experience_required`，只有要求亲历且 `confirmed_experiences` 缺失时才向作者补问并暂停。作者回复作为本次写作输入明确标注为作者确认，不得静默改写锁定简报或伪装成独立核验。

## 产物与验证

- 草稿/终稿存为候选文档；本地审计结果由 MCP 工具直接返回。
- 字数审计调用：`jianzi_article_local_audit(articleLength:{min,max})`。

## 变更触点

- 外部 Agent 行为与复制副本：`agent-integrations/skills/jianzi-topic-to-article/SKILL.md`、`agent-integrations/workbuddy/skills/jianzi-topic-to-article/SKILL.md`。
- 标题规则来源：`prompts/articles/title.md`、`skills/title-generator/SKILL.md`。
- 内部审稿规则：`skills/article-reviewer/SKILL.md`、`prompts/articles/review.md`。
- MCP schema/路由：`scripts/agent-integration/tools.mjs`、`server/platform/http/routes/media-routes.mjs`。
- 本地审计与口径：`server/features/articles/application/external-article-local-audit.mjs`、`server/features/articles/application/article-pipeline-contract.mjs`。

## 补证与模型选择

雷达记录在启用 `radarEvidence.enabled` 时，外部研判首次领取任务前复用内部批次补证服务。后续提交使用研判账本中的任务输入。内部模型生成工具需显式选择 `useWorkbenchModel: true`，外部写作、排版和封面提交继续使用对应提交工具。见 [流程续接契约](./external-agent-next-steps.md)。
