# 文章链失败恢复与重新审核当前流程契约

> 本文描述当前实现，随行为变化同步更新。

## 用户目标与范围

- 早报、教程在配置门禁失败时保留已经生成的可编辑稿，标记为 `needs_review`，返回问题清单和 `publicationReady=false`，而不是在保存终稿前抛异常导致内容需要重跑恢复。
- 生成、自动重新审核、人工确认使用同一套最终标题硬约束；人工编辑标题后若仍违规，确认接口阻断并给出 `edit_title` 恢复动作。
- 人工确认记录当时覆盖的 issue 指纹、正文哈希、时间和备注；正文再次保存会按现有文档保存规则重置审核状态，旧确认不再生效。
- 文章/教程/早报的 AI 任务失败时，除原 `error` 文本外持久化结构化 `failure`（`reasonCode`、`stage`、`retryable`、`nextAction`、`artifactPath`、`documentId`、`attempts`、`issues`）。
- 不在本范围：自动改写账号 Playbook、自动重试所有失败、为所有人机共用的异常做全项目重构、前端恢复按钮的完整交互设计。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 共享标题门禁 | `server/features/articles/application/article-title-gate.mjs` | `evaluateFinalTitleGate()`、`evaluateDocumentTitleGate()`、`titleLintArtifactName()`；使用当前账号 Playbook、同账号近期标题，并记录策略内容哈希 |
| 成稿生成 | `server/features/articles/application/article-pipeline.mjs` | 最终标题用 `evaluateFinalTitleGate()` 校验；`titleGateIssue()` 并入本地交付问题；生成 `03-title-lint.json` |
| 自动重新审核 | `runArticleReview()`（同上） | 评审后用 `evaluateDocumentTitleGate()` 复核当前正文标题；标题问题进入 `localIssues`，按文档类型写 `02-title-lint.json` 或 `03-title-lint.json`，`needsReview` 阻止 `passed`；每日文稿使用 `articles/<batch>/daily` 工作目录 |
| 人工确认 | `POST /api/documents/:id/review-confirm`（`server/platform/http/routes/article-routes.mjs`） | 先用共享门禁复跑当前标题；失败返回 409 `TITLE_GATE_FAILED` + 结构化 failure；成功时要求 `acknowledgedIssueFingerprints` 覆盖当前全部 issue（无 issue 时可为空），记录到 `documents.review_acknowledgement_json` |
| 待审问题报告 | `server/features/articles/application/article-review-issues.mjs` | 读取 `02/03-title-lint.json` 的 `selectedBlockers`；每个 issue 带 24 位 SHA-256 指纹；返回 `acknowledgement` 与 issue `acknowledged` 标记 |
| 排版资格门禁 | `server/features/articles/application/typeset-eligibility.mjs`、`typeset-pipeline.mjs`、`media-routes.mjs` | `evaluateTypesetEligibility()` 校验终稿文档存在、终稿文件与文档正文一致、`status=finalized`、`review_state=passed/confirmed`、`reviewed_content_hash` 与正文 SHA-256 匹配、人工确认哈希有效，并复用 `evaluateDocumentTitleGate()` 重检最终标题、写回 lint。内部 `runTypesetPipeline()`、`POST /api/batches/:id/ai/typeset`、`POST /api/batches/:id/external/typeset` 共用 |
| 文档保存策略 | `normalizeDocumentSaveState()`（同上） | 普通 PUT 保存 `final/daily-final` 强制写 `status=needs_review`、`review_state=unverified`，忽略客户端传入的 finalized/passed；只有自动复审或人工确认可将文档标记为 `finalized` |
| 配置门禁保留稿件 | `server/features/articles/llm/daily-pipeline.mjs`、`tutorial-pipeline.mjs`、`server/platform/skills/configuration.mjs` | `mergeConfiguredGateIssues()` 把 error 合并进 `quality`，保存 `needs_review`；跳过自动配图，`publicationReady=false`，无自动重试 |
| 结构化 AI 任务失败 | `server/shared/domain/pipeline-failure.mjs`、`server/platform/jobs/ai-job-manager.mjs`、`server/platform/persistence/repositories/ai-run-repository.mjs` | `classifyPipelineFailure()` 归类错误；`ai_runs.failure_json` 持久化，读取时解析为 `failure` 对象；成功时清空；`/api/jobs/:id` 与 `/api/batches/:id/daily` 返回 `failure` |
| 数据库迁移 | `server/platform/persistence/migrations.mjs`（v50） | `documents.review_acknowledgement_json`、`ai_runs.failure_json` |

## 阶段与数据流

- 编辑室等原生工具对话由 [模型轮次适配](../../server/platform/agent/model-events.mjs) 保留 DeepSeek 工具轮的完整 reasoning_content，[历史压缩](../../server/platform/agent/context.mjs) 成组保留工具请求与结果。[网关](../../server/platform/llm/gateway.mjs) 在 DeepSeek Chat Completions 思考模式续轮回传原值。[Responses 转换器](../../server/platform/llm/responses-api.mjs) 在助手文本与工具调用之前插入一个 reasoning 项，content 使用 reasoning_text；同一步的多个 function_call 必须连续输出，随后再连续输出各自的 function_call_output。DeepSeek 以 function_call_output 结束一步，若交错成 call/output/call/output，会把后一个调用判为缺少 reasoning_text 并返回 400。两种协议均覆盖流式和非流式，参见 test/gateway-responses-api.test.mjs。旧检查点若缺失该字段，应重新提交该轮输入，不从截断的审计日志补全。验证见 test/gateway-deepseek-compat.test.mjs 与 test/conversation-agent-editorial.test.mjs。

- 自动复审在模型返回后、写报告前调用 [版本校验](../../server/shared/domain/review-version.mjs)，[文档仓库](../../server/platform/persistence/repositories/content-repository.mjs) 在写事务内再次比对原稿。文稿消失、正文、标题、路径、审核状态或更新时间变化时拒绝旧结果，任务返回 REVIEW_DOCUMENT_CHANGED，重新读取最新文稿后再复审。文件系统与 SQLite 不共享事务。
- [任务调度器](../../server/platform/jobs/ai-job-manager.mjs) 仅复用同创作记录、同类型、模型选择、快照、Skill 选择及运行参数一致的排队或运行中任务。参数变化时创建独立任务，沿用创作记录或候选互斥。启动状态写入失败时释放槽位、尝试记录失败并继续调度。异常日志按 jobId、batchId、type、phase、code 定位。

1. **配置门禁**：`evaluateConfiguredGates()` 返回 `pass=false` 时，早报/教程不再 throw；用 `mergeConfiguredGateIssues()` 合并质量结果（保留原质量 issues，增加 `configuredGate` 明细）。跳过 `illustrateArticle()`，保存正文到最终稿、问题写入 `06-quality-gate.json`/`08-quality-gate.json`，文档状态 `needs_review`，结果 `needsEditorialReview=true`、`publicationReady=false`。前置输入缺失、系统异常仍是失败并由任务失败元数据记录。
2. **生成标题**：主成稿常规只生成一次；全部候选违反硬约束时有限重选一次（`repairAttempts>0`）。最终以正文 H1 实际标题调用 `evaluateFinalTitleGate()`；违规 issue 进入本地交付问题，不能 `finalized`。
3. **重新审核**：`runArticleReview()` 在 aiReviewGate 之后调用 `evaluateDocumentTitleGate()`；标题 issue 加入 `localIssues`，并写入 `02/03-title-lint.json`；`needsReview` 时保存为 `needs_review`。同时修正每日文稿复审工作目录为 `articles/<batch>/daily`。
4. **人工确认**：读取正文并按共享标题门禁校验标题、重写当前 lint 文件；标题违规立即返回 409，不修改文档。标题通过后读取当前待审 issue 报告，按指纹核对确认列表；保存 `reviewState=confirmed` 时写入 acknowledgement（contentHash 为正文 SHA-256，`titleGate.policyContentHash` 为当前 Playbook 内容哈希，`issues` 为确认覆盖问题快照）。正文保存会重置审核状态；`buildArticleReviewIssueReport()` 仅在 `reviewState=confirmed` 时解析旧确认，并核对 `coversCurrentContent`。
5. **任务失败**：`AiJobManager.run()` 捕获未取消异常后，用 `classifyPipelineFailure()` 生成 failure；更新 `ai_runs` 的 `error`、`progress`、`failure_json` 和内存 job。成功时 `failure_json='{}'`。结构化错误优先使用异常的 `failure`；否则按消息/HTTP 状态分类。典型映射：标题违规→`TITLE_GATE_FAILED/edit_title`；配置门禁→`CONFIG_GATE_FAILED/fix_config`；简报未锁→`BRIEF_NOT_READY/complete_editorial`；事实/来源缺失→`FACTS_UNVERIFIED/supplement_materials`；429/5xx/超时→`PROVIDER_TRANSIENT/retry_job/retryable=true`；模型 JSON 格式错误→`MODEL_OUTPUT_INVALID/rerun_job`；未知错误保守 `JOB_FAILED/inspect_artifacts`。`artifactPath` 对每日取创作记录 `daily` 目录、文章/教程取候选目录（可由 manager 推算时）。
6. **尝试次数**：`createAiJobHandlers` 为 article/daily/tutorial 任务维护 `attempts = { bodyRepairs, titleRetries, formatRetries }`（文章还记录 `lengthAdjustments`）；文章返修/标题重选/长度调整、每日返修、教程返修与 JSON 格式重试实际发生时累加。失败时尝试对象随异常进入 `failure.attempts`，成功时附加到返回结果。
7. **结构化输出有限重试**：审稿/质量门禁的 JSON fallback、标题规划的 JSON fallback 与配图规划 `planImagePlaceholders` 统一经 `completeJsonWithRetry()` 解析。遇到 `MODEL_JSON_TRUNCATED`、`MODEL_JSON_INVALID` 或 `MODEL_JSON_REPAIR_FAILED` 时自动重试一次：仅当模型确实以 `finishReason=length` 撞到长度上限，才把输出预算提升为 `min(供应商上限, max(当前预算×2, 当前预算+2500))`（例如 3500→7000），并附加“压缩重复措辞但保留全部必要字段和结论”的重试提示；多一个/少一个闭合括号这类非长度截断的结构错误保持原预算，并提示检查花括号、方括号、引号与逗号。连接/限流等调用异常和业务校验失败不进入该重试；每次尝试仍各记一条模型调用，解析失败的首条标为 `invalid_output`，重试成功则任务继续。
8. **排版门禁**：`runTypesetPipeline()` 与两个 HTTP 排版入口在开始前调用 `evaluateTypesetEligibility()`。阻断 reasonCode：`FINAL_DOCUMENT_MISSING`/`FINAL_CONTENT_OUT_OF_SYNC`（`nextAction=save_document`）、`REVIEW_REQUIRED`/`REVIEW_HASH_MISMATCH`（`recheck_review`）、`TITLE_GATE_FAILED`（`edit_title`）；API 返回 409 + `failure` 且不入队排版任务。

## 入口间差异

- 内部成稿、早报、教程与重新审核都调用 `article-title-gate.mjs`，标题硬约束一致。
- `review-confirm` 使用相同确定性门禁，但会额外要求显式 `acknowledgedIssueFingerprints`；旧客户端只发 `{}` 且有未处理问题时收到 409，需要先读取 `/review-issues` 并把指纹原样传回。
- 外部 Agent 的 `jianzi_article_document_save` 仍不自动执行内部标题门禁；保存终稿仍要求用户明确确认。该差异沿用此前边界。
- 任务失败分类是保守启发式：识别不了的消息归 `JOB_FAILED/inspect_artifacts`，不会自动重试。取消（`JOB_CANCELLED`）走原有 cancelled 分支。
- 前端 `public/src/core/job-recovery.js` 把 `nextAction` 映射为中文恢复提示并按 `retryable` 隐藏无效的每日重试按钮；每日任务历史显示原因+处理建议，文章编辑器与教程轮询 toast 显示同样提示。普通文档保存（含外部 `jianzi_article_document_save`）不再直接授予发布资格，需经重新审核/人工确认。

## 产物与验证

- 新增/变化产物：`documents.review_acknowledgement_json`、`ai_runs.failure_json`、`02-title-lint.json`（早报）、`03-title-lint.json`（文章/教程）；配置门禁失败仍写 `06-quality-gate.json`/`08-quality-gate.json` 与可编辑最终稿。
- 相关测试：`test/pipeline-recovery.test.mjs`、`test/typeset-gate.test.mjs`、`test/article-review-issues.test.mjs`、`test/daily-pipeline.test.mjs`、`test/tutorial-pipeline.test.mjs`、`test/article-blueprint.test.mjs`、`test/title-strategy.test.mjs`、`test/agent-run-preparation.test.mjs`、`test/r3-data-integrity.test.mjs`、`test/editor-autosave.test.mjs`。`typeset-gate.test.mjs` 覆盖违规标题经编辑器保存后尝试排版的回归（保存降级 REVIEW_REQUIRED 与标题门禁 TITLE_GATE_FAILED 双路径）。
- 特殊环境：`node --test` 子进程在受限环境会 `EPERM`，可用 `node --disable-warning=ExperimentalWarning test/<file>.test.mjs` 直接运行单文件。

## 变更触点

- 标题门禁与审核：`article-title-gate.mjs`、`article-pipeline.mjs`、`article-review-issues.mjs`、`article-routes.mjs`、`article-review-issues.test.mjs`、`public/src/views/editor.js`。
- 早报/教程配置门禁：`daily-pipeline.mjs`、`tutorial-pipeline.mjs`、`platform/skills/configuration.mjs`、`daily-pipeline.test.mjs`、`tutorial-pipeline.test.mjs`。
- 任务失败与数据库：`pipeline-failure.mjs`、`ai-job-manager.mjs`、`ai-run-repository.mjs`、`task-routes.mjs`、`migrations.mjs`、`store.mjs`、`content-repository.mjs`、`pipeline-recovery.test.mjs`。
- 排版资格与保存：`typeset-eligibility.mjs`、`typeset-pipeline.mjs`、`media-routes.mjs`、`public/src/views/editor.js`、`typeset-gate.test.mjs`；前端恢复提示：`public/src/core/job-recovery.js`、`daily.js`、`editor.js`、`tutorial.js`。
- 关联契约：`docs/workflows/account-editorial-playbook.md`（标题门禁与确认口径）。
