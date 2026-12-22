# 每日早报 当前流程契约

> 本文描述当前实现，随行为变化同步更新。未来方案另放在 `docs/design/`。

## 用户目标与范围

- 用户从「工作台 → 每日早报」按时间范围选择热点雷达事件，生成**早报文章**或**早报图文**。
- 来源仅限热点雷达中事件卡已就绪的事件，不读取创作记录采集、打标或当前创作记录；不要求先创开始创作。
- 早报文章属于文章链路；早报图文属于现有图文（社交卡片）链路，不进入文章排版/封面。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| UI | `public/src/views/daily.js`、`public/index.html` | 三步：选择时间范围与事件 → 确认覆盖与成稿设置（文章/图文二选一）→ 查看早报结果；顶部「往期早报」归档选择器可切换新版雷达早报与历史创作记录旧版早报；全站顶部/命令面板/`Ctrl+N`/桌面菜单均不再提供新建创作记录入口（主题/更多操作保留） |
| HTTP | `server/platform/http/routes/task-routes.mjs` `GET/POST /api/daily` | 仅读取热点雷达范围事件；任务 `type=daily`；`outputKind` 缺省 `article`，`social` 为早报图文；`GET` 支持 `batchId` 回看归档并返回 `history/latestBatchId/archive` |
| 文章管线 | `server/features/articles/llm/daily-pipeline.mjs` | 现有 `runDailyPipeline`，`source='radar'` 时跳过创作记录补卡 |
| 图文管线 | `server/features/articles/application/daily-social-pipeline.mjs` | 复用现有图文故事板/视觉范式/AI 视觉/文案/交付链（见下文） |
| 任务 | `server/platform/jobs/ai-job-manager.mjs`、`server/features/batches/application/ai-job-handlers.mjs` | `daily` handler 按 `options.outputKind` 分流；任务结果、失败记录与重试保留 `outputKind` |
| 数据容器 | `server/features/articles/application/radar-daily.mjs`、`batch-repository.mjs`、`workbench-query-service.mjs` | 每天创建隐藏 `batch_type='daily'` 容器（`每日早报｜日期`），不出现在创作记录列表、切换器、总览最新创作记录与计数；`listDailyBriefBatches` 只读聚合新版容器与历史普通创作记录的早报文档供归档回看 |

## 阶段与数据流

### 早报文章（`outputKind=article`）

1. `POST /api/daily` 校验范围与 2–12 个事件；生成事件快照、`radarDailyFocus`、重试用 `focuses`（`dimension:'event'`）。
2. `aiJobs.start(type:'daily', source:'radar', sourceEvents, sourceFocus, sourceRange)`。
3. `runDailyPipeline` 以雷达事件卡为事实来源生成 `daily-draft` / `daily-final` 文档，跳过 `ensureBatchEventCards`；后续可进入编辑器、排版与封面。
4. 失败重试按 `focuses` 恢复原范围与事件，沿用 `outputKind=article`。

### 早报图文（`outputKind=social`）

1. `POST /api/daily` 同上校验后启动 `type=daily, outputKind=social` 任务。
2. `runDailySocialPipeline` 在隐藏早报创作记录创建 `material_type='morning_brief'` 图文候选（`output_mode=wechat-custom-cards`）及 `custom-fact-sheet.json`：`kind:'custom'`、`content_type:'morning_brief'`，`morning_brief.events` 保存所选事件卡事实与来源，`points/items` 满足自定义事实基座门禁。
3. 故事板：`resolveSocialCardStageSkills({entryPoint:'social-custom', contentType:'morning_brief'})` 默认选中 **`morning-brief-storyboard`**（`skills/morning-brief-storyboard/`）；使用 `buildSocialCardStoryboardSystemPrompt` + `prepareSkillRun` 生成 `social_card_storyboard`（4–10 页，`card_plan/content_blocks/source_refs/visual`）；归一化沿用 `normalizeCardComposition` 与 `normalizeSocialCardPageTitle`。
4. 门禁与锁定：`evaluateCustomCardGate`（`morning_brief` 要求至少 2 个事件条目与明确主线）必须 `ready`；`validateSocialCardTemplateCompatibility` 记录模板兼容性；固定选择现有视觉范式 **`daily-brief`**（`visual_paradigm_json` 绑定当前故事板指纹），编辑记录 `status='LOCKED'`。
5. 生成：调用现有 `runSocialCardBeautify`（`social-card-beautify.mjs`）：设计方案（`generateSocialCardDesignScheme`，生成时传入每日早报几何/版式 `styleBrief`）→ AI 视觉 Agent 生成 `ai-beautified.html` → 浏览器审计/截图 → 模型审阅与受控修复 → 交付门禁 → 生成 `copy.txt` / `publish-title.txt` → 登记现有图文 artifacts。
6. 交付清单：写 `articles/<daily创作记录>/daily/social/brief-social-manifest.json`（`kind:'social-cards'`、`candidateId`、`title/publishTitle/copy`、`images`、`paradigm`、`storyboard`、`designScheme`）；`GET /api/daily` 返回 `social` 作为早报页识别与标题/故事板元信息。**早报结果页直接复用工具图文/事件图文的 `social-delivery` 图文成片组件**（`public/src/core/social-delivery-view.js`：`socialDeliveryMarkup` + `createSocialDeliveryView`，两处均由 `social-editor.js` 与 `daily.js` 调用），由组件读取 `GET /api/candidates/:id/social-cards` 的同一交付数据并渲染：图片画廊、发布标题、发布文案/事实清单/布局审计、设计与 AI 视觉状态、整组 ZIP、当前 PNG、AI 图文 HTML、设计方案；不再由早报页自绘图片网格/文案区，也不另建 `/api/daily/social/*` 旁路接口。
7. 失败：任务失败保留 `result_json` 的 `outputKind` 与重试 `focuses`；`POST /api/daily` 重试沿用原形式，重新创建候选与故事板（失败候选可能残留事实/中间产物，但不会成为 `social` 结果）。

## 入口间差异

- 早报图文复用现有图文故事板契约、固定范式选择、AI 视觉生成与交付门禁，但**不经过** `social-custom` 对话式创建入口的 Agent 对话；事实基座由 `runDailySocialPipeline` 直接从所选事件构建。
- 与工具图文/事件图文一致：都使用 `runSocialCardBeautify`、AI 视觉 artifacts、`/api/candidates/:id/social-cards` 产物读取和图文编辑器；内容类型为 `custom` 下的 `morning_brief` 子类型，故事板技能独立为 `morning-brief-storyboard`。
- 与早报文章独立：两种形式分别产出文档或图文交付；结果页存在两类结果时可切换查看，文章可进文章编辑器/排版/封面，图文可进图文编辑器。

## 往期早报归档

- `listDailyBriefBatches(store, 40)` 统一列出：新版 `batch_type='daily'` 容器（`source:'radar'`），以及 `batch_type<>'daily'` 但存在 `daily-final` / `daily-draft` 文档的历史普通创作记录（`source:'batch'`）。按 `batch_date` 倒序，同一天新版优先；普通文章创作记录不进入归档。归档只读现有 `batches` / `documents`，不新增表或迁移；历史早报仍挂在原普通创作记录下，不做迁移。
- **全局创作记录切换器**：`GET /api/batches?includeDaily=1` 返回含新版 `daily` 容器的创作记录列表（`/api/batches` 默认仍排除 `daily`）；创作总览与创作管理加载全量创作记录到共享 `state.batches`，`renderBatchSwitcher` 按创建时间倒序列出活跃创作记录，每个选项带「创作记录 / 每日早报」类型前缀。从创作总览或选题总览选择每日早报会带着 `state.pendingDailyBatchId` 进入每日早报并打开该期；在文章编辑器、产物中心、工具图文等其他视图选择则沿用原创作记录切换逻辑重载当前视图（`state.batches` 中可找到该 `daily` 创作记录）。创作管理把创作记录与新版每日早报合并按时间倒序展示；每日早报行带「已生成」状态，点击行或「查看每日早报 →」进入每日早报页并打开该期。旧版早报仍通过其原普通创作记录切换与归档，不迁移数据。
- `GET /api/daily` 默认读取归档最新一期（新版雷达早报优先），`batchId=<id>` 读取指定往期；未知/非早报创作记录返回 404。响应新增 `latestBatchId`、`archive:{isPast,source}`、`history[{batchId,date,title,batchTitle,batchType,source,hasArticle,hasSocial,socialTitle,updatedAt}]`；`batch/documents/jobs/social` 均针对所选创作记录。历史旧版创作记录没有早报图文时 `social:null`，仅返回其 `daily-final/daily-draft` 文章。
- 前端顶部「往期早报」下拉按「雷达每日早报 / 历史创作记录早报」分组显示归档期数；选择往期后展示提示条「正在查看往期早报」和「返回最新早报」。归档视图保留真实 `batchType`，旧版早报仍可点「到文章编辑器」进入原创作记录继续编辑；新版早报图文仍可进入现有图文编辑器。归档视图中的任务轮询/刷新携带当前 `batchId`，不会跳回最新一期；调整事件后生成仍创建当天新早报容器，并在完成后回到最新一期。
- 后端 `POST /api/daily` 与文章/图文生成、故事板、交付链路不变；归档不是新的「创作记录」类型，每日早报容器也不会进入创作管理台账。

## 产物与验证

- 文章：`daily-draft` / `daily-final` 文档；隐藏早报创作记录；`articles/<daily创作记录>/daily/`。
- 图文：`social-cards/<daily创作记录>-<candidate_id>/` 下 `custom-fact-sheet.json`、`fact-sheet.md`、`card-plan.json`、`social-design-scheme.json`、`ai-beautified.html`、`ai-beautified-output/page-*.png`、`copy.txt`、`publish-title.txt`、交付报告；汇总 `articles/<daily创作记录>/daily/social/brief-social-manifest.json`。
- 结果入口：`GET /api/daily`（默认最新 / `batchId` 往期归档）的 `documents` / `social` / `history`；`GET /api/candidates/:id/social-cards`；`GET /api/candidates/:id/social-cards/download`。
- 测试：`test/radar-daily.test.mjs`（范围、事实基座/门禁/故事板归一化、任务类型、归档合并与隐藏容器规则）、`test/skill-entry-ui.test.mjs`（二选一、结果展示与往期归档契约）、`test/api-docs-routes.test.mjs`、全量 `npm run test:fast`、`npm run test:e2e`。

## 变更触点

- Skill：`skills/morning-brief-storyboard/SKILL.md`、`references/storyboard.md`、`skill.json`；`server/platform/skills/entry-routing.mjs`。
- 图文：`server/features/social-cards/domain/social-card-gate.mjs`、`social-routing.mjs`、`application/storyboard-contracts.mjs`、`application/social-card-beautify.mjs`、`application/social-card-design-scheme.mjs`。
- 早报：`server/features/articles/application/daily-social-pipeline.mjs`、`radar-daily.mjs`、`server/platform/http/routes/task-routes.mjs`、`ai-job-handlers.mjs`、`ai-job-manager.mjs`、`ai-run-repository.mjs`。
- 前端：`public/src/core/social-delivery-view.js`（工具/事件/早报共用）、`public/src/views/daily.js`、`social-editor.js`、`public/index.html`、`public/styles/editor-themes.css`、`public/src/main.js`（daily 加载 social 样式）。
- 文档：`API.md`、`docs/user-guide.md`、`docs/creator-navigation.md`、本文。
