# 每日早报 当前流程契约

> 本文描述当前实现，随行为变化同步更新。未来方案另放在 `docs/design/`。

## 用户目标与范围

- 用户从「工作台 → 每日早报」按时间范围选择热点雷达事件，生成**早报文章**或**早报图文**。
- 来源仅限热点雷达中事件卡已就绪的事件，不读取创作记录采集、打标或当前创作记录；不要求先创开始创作。
- 早报文章属于文章链路；早报图文属于现有图文（社交卡片）链路，不进入文章排版/封面。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| UI | `public/src/views/daily.js`、`public/index.html`、`public/src/views/daily-overview.js` | 素材中心每日早报只负责两步：选择时间范围与事件 → 确认覆盖与成稿设置（文章/图文二选一）并生成；完成后自动进入创作中心该期「早报总览」，失败/执行中留在生成页任务队列。结果、历史生成记录与产物入口都在创作中心期次记录中（见下文）；全站顶部/命令面板/`Ctrl+N`/桌面菜单均不再提供新建创作记录入口（主题/更多操作保留） |
| HTTP | `server/platform/http/routes/task-routes.mjs` `GET/POST /api/daily` | 仅读取热点雷达范围事件；任务 `type=daily`；`outputKind` 缺省 `article`，`social` 为早报图文；`GET` 支持 `batchId` 读取指定期次并返回 `history/latestBatchId/archive`（创作中心早报总览用 `batchId` 读取 documents/social/jobs） |
| 文章管线 | `server/features/articles/llm/daily-pipeline.mjs` | 现有 `runDailyPipeline`，`source='radar'` 时跳过创作记录补卡 |
| 图文管线 | `server/features/articles/application/daily-social-pipeline.mjs` | 复用现有图文故事板/视觉范式/AI 视觉/文案/交付链（见下文） |
| 任务 | `server/platform/jobs/ai-job-manager.mjs`、`server/features/batches/application/ai-job-handlers.mjs` | `daily` handler 按 `options.outputKind` 分流；任务结果、失败记录与重试保留 `outputKind` |
| 数据容器 | `server/features/articles/application/radar-daily.mjs`、`batch-repository.mjs`、`workbench-query-service.mjs` | 每天创建 `batch_type='daily'` 的**期次记录**（`每日早报｜日期`）。默认列表仍排除它，不进入创作总览最新创作记录与常规计数；`includeDaily=1` 时供归档、切换器与创作管理读取；`listDailyBriefBatches` 只读聚合新版容器与历史普通创作记录的早报文档供归档回看。它复用现有 `batches/candidates/documents/artifacts/jobs` 容器，不另建产物模型 |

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
6. 交付清单：写 `articles/<daily创作记录>/daily/social/brief-social-manifest.json`（`kind:'social-cards'`、`candidateId`、`title/publishTitle/copy`、`images`、`paradigm`、`storyboard`、`designScheme`）；`GET /api/daily` 返回 `social` 作为早报期次识别与标题/故事板元信息。**完整图文成片仍在图文编辑器中复用工具图文/事件图文的 `social-delivery` 组件**（`public/src/core/social-delivery-view.js`：`socialDeliveryMarkup` + `createSocialDeliveryView`，由 `social-editor.js` 调用），读取 `GET /api/candidates/:id/social-cards` 的同一交付数据并渲染：图片画廊、发布标题、发布文案/事实清单/布局审计、设计与 AI 视觉状态、整组 ZIP、当前 PNG、AI 图文 HTML、设计方案。创作中心早报总览展示当期图文摘要卡片（发布标题、摘要、首页缩略图、页数）并链接到该图文编辑器 / 本记录产物；不另建 `/api/daily/social/*` 旁路接口。
7. 失败：任务失败保留 `result_json` 的 `outputKind` 与重试 `focuses`；`POST /api/daily` 重试沿用原形式，重新创建候选与故事板（失败候选可能残留事实/中间产物，但不会成为 `social` 结果）。

## 入口间差异

- 早报图文复用现有图文故事板契约、固定范式选择、AI 视觉生成与交付门禁，但**不经过** `social-custom` 对话式创建入口的 Agent 对话；事实基座由 `runDailySocialPipeline` 直接从所选事件构建。
- 与工具图文/事件图文一致：都使用 `runSocialCardBeautify`、AI 视觉 artifacts、`/api/candidates/:id/social-cards` 产物读取和图文编辑器；内容类型为 `custom` 下的 `morning_brief` 子类型，故事板技能独立为 `morning-brief-storyboard`。
- 与早报文章独立：两种形式分别产出文档或图文交付；结果页存在两类结果时可切换查看，文章可进文章编辑器/排版/封面，图文可进图文编辑器。

## 往期早报与创作中心期次记录（当前）

- **素材中心只负责选择和生成**：`daily.js` 与 `public/index.html` 的每日早报保留两步（选择时间范围与事件 → 确认覆盖与成稿设置）。生成过程中 `pollJob` 展示进度；失败或中断任务保留在生成页 `#daily-job-history`，可按原 `focuses` 重试或续接；任务完成后重新读取最新 `GET /api/daily` 取得期次 ID，设置 `state.activeBatchId` 并进入 `dashboard/record/<dailyId>` 的创作中心早报总览。生成页不再显示早报结果 DOM、完成历史或往期归档选择器；已有最新结果时右上角「早报总览（创作中心）→」仅作为去创作中心查看最新一期的导航链接。
- **早报总览在创作中心**：`dashboard.js` 对 `batch_type='daily'` 调用 `daily-overview.js` 的 `renderDailyOverview(batch)` 渲染 `#record-detail`（`GET /api/daily?batchId=`）。总览包含：头部（期次日期/标题、去每日早报生成、本记录产物）；早报文章卡片（`daily-final` 标题、去重后的摘要、打开文章编辑器 / 公众号排版 / 文章封面）；早报图文卡片（`social` 的发布标题、摘要、首页缩略图、页数、打开图文编辑器 / 查看图文交付包）；历史生成记录（`jobs` 按 `createdAt` 倒序，列出全部完成 / 失败 / 执行中 / 中断记录、状态、进度或错误、涉及事件，并给最近一次成功的文章 / 图文打「最近成功」标记）。`dailyOverviewMarkup(data, batch)` 为纯渲染函数，动态文本全部转义。
- **往期早报与当前记录一样按时间选择**：`record-shell.js` 的 `selectableBatches()` 把 `state.batches` 中普通创作记录与全部 `daily` 期次按 `batch_date` 倒序统一列入「当前记录」选择器，选项为 `日期 · 每日早报`；`ensureRecordCatalog()` 通过 `GET /api/batches?limit=500&includeDaily=1` 补全记录目录（从每日早报跳到编辑器 / 产物时 `state.batches` 可能只有当前期次）。`switchRecord` 选到 `daily` 时进入该期 `dashboard/record/<dailyId>` 早报总览；不再需要独立的往期归档下拉。
- **类型化记录壳**：`availableTabs(summary, context, record)` 对 `daily` 只返回 `overview / article? / social? / outputs`（无选题池、贴文池）；`loadSummary` 只对 daily 追加 `GET /api/daily?batchId=`，据 `daily-final` 与 `social.candidateId` 计算 `daily.hasArticle/hasSocial/socialCandidateId`。`shellMarkup` 把 overview 标签显示为「早报总览」、隐藏「＋ 新建」。记录壳点击：早报总览 → `dashboard/record/<id>`；文章 → `editor`；图文 → `social-custom` 后调用 `window.openSocialEditor(socialCandidateId)` 选中当期早报图文；本记录产物 → `artifacts/record/<id>`。
- **其他入口**：创作管理中的每日早报行（`batches.js` 文案改为「查看早报总览 →」）与 `batch-drawer.js` 的 `data-daily-record` 点击 / 键盘进入均打开 `dashboard/record/<dailyId>`；全局 `#batch-switcher` 选中 daily 走同一普通记录路由；`dashboard.js` 不再按 `regular` 过滤丢弃 daily 当前记录。`artifacts.js` 直达记录产物时补拉当前批次上下文。`main.js` 不再把 `dashboard/record/<dailyId>` 归一为 `daily`，`state.pendingDailyBatchId` 已移除。
- **数据与接口**：仍复用现有 `batches/documents/social/jobs/artifacts`，不新增表或迁移；旧版历史早报仍挂在原普通创作记录下；`GET /api/daily` 仍返回 `history/latestBatchId/archive` 供 API 使用，但 UI 不再提供独立归档选择器。旧版普通创作记录中的早报文章仍通过其原记录的文章编辑器继续编辑。
- **早报交付包**：`artifacts.js` 按记录 + 候选 + 类型分组。早报文章是记录级产物（候选标记 `DAILY`，`早报终稿` 识别为终稿），与当期图文分开；每日早报当期图文（`social.candidateId`）与历史图文尝试按各自候选分别成包，成片 PNG 只统计该候选自己的页面，不再合并多期/多次尝试。
- 相关测试：`test/daily-record-navigation.test.mjs`、`test/module-navigation.test.mjs`、`test/radar-daily.test.mjs`、`test/skill-entry-ui.test.mjs`、`test/batch-lifecycle-ui.test.mjs`。

## 产物与验证

- 文章：`daily-draft` / `daily-final` 文档；早报期次记录；`articles/<daily创作记录>/daily/`。
- 图文：`social-cards/<daily创作记录>-<candidate_id>/` 下 `custom-fact-sheet.json`、`fact-sheet.md`、`card-plan.json`、`social-design-scheme.json`、`ai-beautified.html`、`ai-beautified-output/page-*.png`、`copy.txt`、`publish-title.txt`、交付报告；汇总 `articles/<daily创作记录>/daily/social/brief-social-manifest.json`。
- 结果入口：`GET /api/daily`（默认最新 / `batchId` 指定期次）的 `documents` / `social` / `jobs` / `history`；`GET /api/candidates/:id/social-cards`；`GET /api/candidates/:id/social-cards/download`。创作中心总览读取 `documents` / `social` / `jobs`。
- 测试：`test/daily-record-navigation.test.mjs`（早报总览渲染、期次页签、按时间记录选择与生成页动作）、`test/radar-daily.test.mjs`（范围、事实基座/门禁/故事板归一化、任务类型、归档合并与容器规则）、`test/skill-entry-ui.test.mjs`（二选一、结果迁移到总览与期次导航契约）、`test/api-docs-routes.test.mjs`、全量 `npm test`、`npm run test:e2e`。

## 变更触点

- Skill：`skills/morning-brief-storyboard/SKILL.md`、`references/storyboard.md`、`skill.json`；`server/platform/skills/entry-routing.mjs`。
- 图文：`server/features/social-cards/domain/social-card-gate.mjs`、`social-routing.mjs`、`application/storyboard-contracts.mjs`、`application/social-card-beautify.mjs`、`application/social-card-design-scheme.mjs`。
- 早报：`server/features/articles/application/daily-social-pipeline.mjs`、`radar-daily.mjs`、`server/platform/http/routes/task-routes.mjs`、`ai-job-handlers.mjs`、`ai-job-manager.mjs`、`ai-run-repository.mjs`。
- 前端：`public/src/core/social-delivery-view.js`（工具/事件/早报图文编辑器共用）、`public/src/views/daily.js`（素材中心只负责选择与生成）、`daily-overview.js`（创作中心早报总览）、`record-shell.js`（期次类型化页签与按时间记录选择）、`dashboard.js`、`social-editor.js`、`public/index.html`、`public/styles/editor-themes.css`、`public/styles/office-desktop.css`、`public/src/main.js`（daily 加载 social 样式）。
- 文档：`API.md`、`docs/user-guide.md`、`docs/creator-navigation.md`、本文。
