# 账号创作策略（Editorial Playbook）当前流程契约

> 本文描述当前实现，随行为变化同步更新。设计讨论另放 `docs/design/`。

## 用户目标与范围

- 让不同账号拥有各自的读者利益、内容承诺、标题偏好、结构模板和复盘参数，而不是让所有账号共用一套爆款公式或橙序员的受众画像。
- 把方法落实为运行时约束：研判读取 Playbook 与传播判断五问；写作读取账号策略和文章蓝图；标题按账号策略筛选；传播软质检不阻断事实门禁；发布复盘按账号基线与最小样本给实验建议。
- 不在本流程内：自动修改账号 Playbook、自动调整权重、预测阅读量或保证爆款；事实、来源、合规门禁和最终人工确认保持不变。
- 当前实现仍是“一个工作区一份 `account-context.json`”。真正多账号共存时，需要后续按 `accountId` 隔离账号配置、候选、文档、反馈快照和历史策略版本；不能把两个账号的反馈当同一账号基线。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| Playbook 领域模型 | `server/shared/domain/editorial-playbook.mjs` | 默认值、规范化、账号摘要、阶段视图、传播判断五问 |
| 账号配置与保存 | `account-context.json`、`account-context.example.json`、`server/shared/domain/account-context-model.mjs`、`server/platform/application/account-context-service.mjs` | `editorialPlaybook` 是 `account-context` 的字段；保存时校验并规范化，不传时使用根据画像派生的默认策略 |
| 工作台账号页 | `public/src/core/account-context.js` | 新增“创作策略 Playbook（JSON，可选）”输入；可留空，也可覆盖字段 |
| 内部文章链 | `server/features/articles/application/article-pipeline.mjs` | 读取账号 Playbook，按阶段注入写作/审稿/标题提示；标题加确定性策略校验；生成文章蓝图和传播软质检产物 |
| 标题策略库 | `server/features/articles/domain/title-strategy.mjs` | 十类可选标题写法、可见字数、近期标题相似度、候选硬约束校验与改选 |
| 文章蓝图与软质检 | `server/features/articles/domain/article-blueprint.mjs`、`server/features/articles/domain/article-growth-review.mjs` | 按文章类型/显式选择结构模板；生成逐节任务；传播软质检只给建议、不阻断 |
| 外部 Agent | `agent-integrations/skills/jianzi-topic-to-article/SKILL.md` 及 growth 参考、WorkBuddy 副本 | 通过 `jianzi_account_profile` 读取 `editorialPlaybook`，按账号标题策略和结构模板执行；`jianzi_account_profile_update` 可写回作者确认的 Playbook |
| 内容复盘 | `server/features/content-feedback/domain/wechat-content-feedback.mjs`、`server/features/content-feedback/domain/account-experiments.mjs` | 反馈快照增加 `account_scope`、`account_baseline`、`experiment_suggestions` |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 账号策略读取 | `account-context.json.editorialPlaybook` + 现有画像字段 | `resolveEditorialPlaybook()` 返回带默认值的规范化对象；`formatAccountContext()` 追加“创作策略（账号 Playbook）”与“选题传播判断（五问）” | `server/shared/domain/editorial-playbook.mjs`、`server/shared/domain/account-context-model.mjs` |
| 研判/选题 | 账号上下文（含 Playbook 摘要）、素材 | 传播五问要求每个判断能回指素材；缺少依据写未知或降低评价。评分公式与资格门禁未改；不新增第二套“爆款总分” | `server/features/research/llm/tasks.mjs`、`server/features/research/application/research-pipeline.mjs`、`server/features/articles/llm/editorial-room.mjs` |
| 写作前 | 锁定简报 `material_brief`、账号 Playbook | `buildArticleBlueprint()` 选择结构模板，合成开头、各节任务、结尾回收与写作规则，写 `00-article-blueprint.json`；原先被白名单丢弃的 `click_mechanism`、`opening_hook`、`retention_turns`、`ending_payoff`、`share_trigger` 等进入 `brief.material_brief` 和写作提示词 | `server/features/articles/domain/article-blueprint.mjs`、`server/features/articles/application/article-pipeline-contract.mjs` |
| 初稿 | 结构化事实基座、锁定简报、`account_strategy`、`article_blueprint` | 通用写作提示不再写死橙序员受众；模板是支架，事实/来源边界/锁定命题优先，不得为模板制造冲突、情绪、经历或行动建议 | `prompts/articles/draft.md`、`server/features/articles/application/article-pipeline.mjs` |
| 审稿 | 正文、事实、简报、`account_strategy` | `prompts/articles/review.md` 检查标题兑现、读者利益、账号一致性与表达边界；未套模板、缺少争议观点/情绪金句/行动建议不阻断；传播建议只做非阻断软质检 | `prompts/articles/review.md`、`server/features/articles/application/article-pipeline.mjs`、`server/features/articles/domain/article-growth-review.mjs` |
| 标题锁定 | 审稿并调整后的正文、Playbook.titleStrategy、近期同账号标题 | 生成 6–10 个不同标题类型候选（`pattern`/`signals`/`evidence_basis` 可选）；`applyTitleStrategyLint()` 检查字数、账号禁用词、近期标题相似度（默认 Dice 二元组阈值 0.72）并给出 `03-title-lint.json`；选中标题违规时按约束改选合规候选；全部不合规时进行一轮有限重选（`repairAttempts>0`），之后仍违规会把 title 问题加入本地交付问题并把成稿置为 `needs_review`（`publicationReady=false`），不能直接发布。终审改标题后 `revalidateTitleAfterReview()` 重新执行同一套硬约束，覆盖 `03-title-lint.json` 与 `03-title-lock.json`，违规同样阻断 | `server/features/articles/domain/title-strategy.mjs`、`server/features/articles/application/article-pipeline.mjs`、`server/platform/llm/decision-tools.mjs`、`skills/title-generator/SKILL.md` |
| 发布前软质检 | 终稿、标题、Playbook、文章蓝图、简报 | `09-growth-review.json`：标题硬约束、标题关键词兑现线索、开头问题/利益/反差信号、各节信息增量标记、与蓝图大致匹配、分享理由缺失提醒。`mode: advisory-only`、`blocking: false`，不写入 `08-quality-gate` 的通过条件 | `server/features/articles/domain/article-growth-review.mjs` |
| 发布后复盘 | 反馈快照关联样本、账号 Playbook.learning | `buildAccountBaseline()` 只取最近 `windowSize` 篇（按 `published_date` 倒序、`metric_id` 倒序），返回 `window` 元信息、`overall` 与按分发池分开的 `pools`（显式 `distribution_lane` 优先；否则 `notified` 1→通知池、0→未通知、缺失→未标记；`notified=false` 不能证明获得推荐流量，只有明确分发记录才归入推荐池）；每池给样本量、有效阅读样本数、阅读中位/P90、关注率/分享率中位。缺失/非数值指标保持 null、不参与统计，`confidence` 按有效阅读样本数判断。`experiment_suggestions` 从同一窗口、按池分别生成并带 `pool`，按最小样本输出 `insufficient_sample` 或 `ready_for_confirmation`，`adoption: proposal-only`，不自动改写配置。新字段持久化到 `content_feedback_snapshots`（`account_scope_json`、`account_baseline_json`、`experiment_suggestions_json`，v49 迁移）并可完整回读 | `server/features/content-feedback/domain/account-experiments.mjs`、`server/features/content-feedback/domain/wechat-content-feedback.mjs`、`server/platform/http/routes/content-feedback-routes.mjs`、`server/platform/persistence/migrations.mjs`、`server/platform/persistence/repositories/content-planning-repository.mjs` |

### 失败与边界

- `editorialPlaybook` 不是对象、标题策略字段类型错误：保存账号配置时抛出可读错误；缺省字段使用默认值。
- 标题某候选违反硬约束：若存在合规候选则改选并保留 `titleLint.originalSelectedTitle`/`selectionAdjusted`；全部候选违反时 `titleLint.pass=false`，有限重选后仍不合规则纳入本地交付问题并写入 `needs_review`，不会作为 `finalized` 直接发布。终审改标题后重新校验，最终标题与 `03-title-lint.json` 始终一致。
- 早报与教程路径同样在最终成稿后通过共享 `evaluateFinalTitleGate()` 对最终标题复检（内部使用 `revalidateTitleAfterReview()`/`titleGateIssue()`），并入最终质量门禁（`pass=false`、保存为 `needs_review`、`publicationReady=false`），同时把最终 lint 写回 `02-title-lint.json`/`03-title-lint.json`。失败恢复、复审和人工确认的完整契约见 [article-failure-recovery.md](./article-failure-recovery.md)。
- 复盘最小样本默认 8（Playbook `learning.minSample` 可配）；样本不足时实验建议为 `insufficient_sample`，保持当前策略。指标缺失保持 `null`/`false`，不补 0。
- 旧账号没有 `editorialPlaybook`：从现有 `followReason`、`readerProfile`、`voiceGuardrails`、`notificationPolicy.readerStakes` 派生默认策略，不继承橙序员历史样本。

## 入口间差异

- 内部文章链自动注入账号 Playbook、文章蓝图并运行标题确定性校验与传播软质检。
- 外部 Agent（MCP/Codex/WorkBuddy）通过 `jianzi_account_profile` 取得同样的 `editorialPlaybook`，按同步后的分发 Skill 手写候选和结构选择；不运行内部标题 lint/软质检程序，仍需按同一规则自行检查并保存草稿，用户确认后才保存 final。两条链共用 Playbook 数据源，但自动化程度不同。
- 账号画像初始化助手当前不负责填写 `editorialPlaybook`；用户可在账号页的 JSON 字段或通过授权的外部 Agent 保存。

## 产物与验证

- Playbook 快照：成稿目录写入完整 `00-editorial-playbook.json`（`resolved` 为规范化后的全部策略字段、`playbookSchemaVersion`、`contentHash`），`00-skill-manifest.json` 记录 `editorialPlaybook.version`/`contentHash`/`snapshotFile`；内容哈希是稳定序列化后的 sha256，同一 schemaVersion 下修改语气、结构、读者利益等都会得到不同哈希。
- 产物：`articles/<slug>/00-article-blueprint.json`、`00-editorial-playbook.json`、`03-title-lint.json`、`09-growth-review.json`、`03-title-lock.json`；反馈快照新增并持久化 `account_scope`/`account_baseline`/`experiment_suggestions`。
- 相关测试：`test/editorial-playbook.test.mjs`、`test/title-strategy.test.mjs`、`test/article-blueprint.test.mjs`、`test/account-experiments.test.mjs`，以及既有 `test/article-pipeline.test.mjs`、`test/account-context.test.mjs`、`test/content-planning.test.mjs`。
- 受限环境运行单文件：`node --disable-warning=ExperimentalWarning test/<name>.test.mjs`（`node --test` 在受限环境会因 test runner 子进程 spawn 报 EPERM）。

## 变更触点

- Playbook 与账号上下文：`server/shared/domain/editorial-playbook.mjs`、`server/shared/domain/account-context-model.mjs`、`server/platform/application/account-context-service.mjs`、`account-context.json`、`account-context.example.json`、`public/src/core/account-context.js`。
- 成稿链：`server/features/articles/application/article-pipeline.mjs`、`article-prompts.mjs`、`article-pipeline-contract.mjs`、`server/features/articles/domain/title-strategy.mjs`、`article-blueprint.mjs`、`article-growth-review.mjs`、`server/features/articles/llm/editorial-room.mjs`、`prompts/articles/{draft,review,title}.md`、`prompts/manifest.json`、`server/platform/llm/decision-tools.mjs`。
- 复盘：`server/features/content-feedback/domain/wechat-content-feedback.mjs`、`account-experiments.mjs`、`server/platform/http/routes/content-feedback-routes.mjs`、`public/src/views/content-feedback.js`。
- Skill 副本：`skills/wechat-mp-topic-to-article/SKILL.md`、`skills/article-reviewer/SKILL.md`、`skills/title-generator/SKILL.md`、`skills/wechat-mp-topic-to-article/references/growth-conversion-contract.md`、`agent-integrations/skills/jianzi-topic-to-article/`、`agent-integrations/workbuddy/skills/jianzi-topic-to-article/`。
- 流程文档：本文件、`docs/workflows/external-agent-article-production.md`、`docs/workflows/account-profile-initialization.md`。
