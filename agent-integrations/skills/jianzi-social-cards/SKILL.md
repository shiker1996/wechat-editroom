---
name: jianzi-social-cards
description: 在见字工作台中研判图文选题、制定故事板、生成 AI 视觉图文并检查任务产物。适用于公众号图文卡片、小红书卡片等分页内容。
---

# 图文故事板与 AI 视觉生成

编写或审核故事板前，先读取 `references/content-block-types.md`。公众号和小红书共用其中 10 种内容块；字段结构、建议长度和事实要求同时适用于外部 Agent 生成与工作台内部模型生成。长度是排版建议，不替代事实核验和工作台布局门禁。

开始业务流程前先调用 `jianzi_doctor`。若返回 `WORKBENCH_VERSION_MISMATCH`，停止业务工具调用，在目标项目根目录执行 `git pull`，按升级说明更新依赖并重新构建，重启工作台和 MCP 连接后再调用 doctor。若返回 `skillCopies.status: "stale"`，先调用 `jianzi_skills_sync`，同步后停止当前流程并重新载入 Skill；建议开启新会话，确保不沿用已加载的旧提示词。若工作台未连接，调用 `jianzi_workbench_start`，等待其返回 ready 且项目指纹匹配后再继续；DSH/npm 包需传本机项目绝对路径 `projectRoot` 或配置 `JIANZI_PROJECT_ROOT`。启动失败、指纹不匹配或超时后停止业务操作并报告诊断，不要重复启动。

## 从热点雷达选择事件

用户选择雷达事件时，先用 `jianzi_radar_items` 核对事件和来源。确认后使用 `jianzi_radar_curated_create` 建立创作记录。研判按具体角度分入文章、事件图文或工具图文池。工具图文分流后调用 `jianzi_candidate_repository_inspect` 核验仓库。已有记录可用 `jianzi_candidate_add` 指定 `tracks: ["social_cards"]` 和 `socialMaterialType: "repository"`。继续遵守故事板与视觉确认门禁。无需重新采集批次。

## 图文适配与资源/教程方向

- 为每个方向给出 `cardFit`：强 / 有条件 / 弱，并说明依据。强适配至少具备一项：读者可访问并保存的资源、可复现且结果可核对的教程步骤、适合图示的机制/结构对比，或分页能显著提升理解的内容；同时保持来源和限制清楚。
- 自选教程调用 `jianzi_custom_social_create` 时，`thesis` 填读者可核对的预期结果，`limitations` 填适用环境和限制，`steps` 至少两步；资源包用 `list`，每项写资源名、用途和真实入口，并把来源放入 `materialUrls`。字段缺失先补问，不要假设为已就绪。
- 缺来源/入口、步骤、结果或限制时标记具体缺口并补料，不生成下载、安装、效果等未经证实的承诺。若主要是热点评论/抽象观点，且图示不能增加理解或保存价值，建议走文章或不做图文。
- `cardFit` 是内容形式判断，不取代 G_social、素材类型和既有入池门禁，不改动任何分数或名额。资源/教程类作为滚动内容实验优先观察，不保证推荐效果；事件热点只有在视觉表达带来额外理解/保存价值时才转卡片。

## 流程续接与下一步提示

- 先按用户要求识别完整目标，不要把中间工具调用结果当作最终完成。工具返回 `next_action`、`next_step`、`pending`、`jobId` 或明确后续工具时，若该后续属于用户要求的范围且不越过确认门禁，就在同一轮继续执行。
- 需要用户选择图文候选、认可故事板或补充素材时，停在对应门禁，明确列出待选对象/ID 或待确认方案，并说明用户接下来要做什么；不要泛泛地询问“还需要什么”。
- 回复结束时给出一个与当前状态匹配的具体下一步。交付产物时提供预览入口并说明如何查看；未完成当前流程时说明下一阶段；不得自动越过用户确认、覆盖或发布门禁。

1. 图文候选应位于 `social_cards` 轨道。使用 `jianzi_topic_overview` 或 `jianzi_batch_candidates` 查询当前创作记录的候选；候选来自从热点雷达交接素材后完成的研判。缺少候选时，按 `jianzi-topic-to-article` 的雷达研判流程补齐素材与研判，不要新建采集批次或调用旧排名。依据 G_social、入池资格、素材类型及理由向用户推荐，确认后用 `jianzi_candidate_add` 加入图文池。事件资讯显式设为 `socialMaterialType: "event"`；软件项目介绍设为 `repository`，其他自定义内容设为 `custom`。用户提出自选主题、教程、清单或观点图文时，调用 `jianzi_custom_social_create` 创建项目和事实基座，不要伪装成热点候选。
2. 调用 `jianzi_candidate_source_fetch` 抓取并保存候选关联原文，再根据抓取结果核对事实。
3. 若素材类型为 `repository`（工具/开源项目图文），必须先调用 `jianzi_candidate_repository_inspect` 核验仓库元数据、README、版本和安装入口；结果会保存到仓库事实基座。核验失败或没有仓库地址时，向用户报告错误并暂停，不得生成故事板。`event` 使用事件事实卡，`custom` 使用自定义事实基座，不调用仓库核验工具。之后调用 `jianzi_card_editorial_get` 查看故事板、事实基座和门禁状态。事件型图文缺少事件事实卡时，在当前创作记录内完成外部研判：优先复用雷达事件卡；缺少时再调用 `jianzi_batch_events` 并根据事件与原文生成事件事实卡，调用 `jianzi_batch_event_cards_submit` 保存；不要新建采集批次。
4. 默认由外部 Agent 基于完整来源与事实计划故事板，再调用 `jianzi_card_editorial_update` 保存；同时提交 `targetReader`、`painPoint`、`mustDisclose`、`forbiddenClaims`，让工作台执行读者、来源披露和禁止表达门禁。仓库或工具图文还应填写 `toolPositioning`、`mustHighlight`，按需填写 `gettingStarted`。根据 `jianzi_card_editorial_get` 返回的 `gate.issues` 补齐未通过项；只有用户明确要求工作台内部 AI 时才调用 `jianzi_card_storyboard_generate`。
5. 检查页数、每页目标、证据对应关系、事实覆盖、开头和结尾。故事板方案需用户认可后才能进入视觉范式选择；外部 Agent 在审计/提交前调用 `jianzi_card_lock`。
6. 用户认可故事板后，先调用 `jianzi_card_visual_paradigms` 读取 3 个推荐范式和自由设计项，向用户展示名称、适配理由与结构规则并等待明确选择；用户选定后调用 `jianzi_card_visual_paradigm_select` 保存。范式只选择页面组织方式，不是颜色、字体、材质或审美主题；必须把这一点讲清。内部工作台用户在同一阶段通过可视化预览选择。故事板变化后必须重新选择。范式选择后再按锁定故事板和事实基座制定本篇视觉方案、生成分页 HTML 与配套文案。视觉方案先从本篇对象、读者痛点、叙事转折和证据提炼可视化概念；内部比较 2–3 个方向后选一个，写明可见主视觉母题和造型依据。不要只写“科技感、简洁、高级”等抽象形容词，也不要因工具/事件/自定义类型预设配色、终端深底或统一卡片皮肤。
   - 从 `jianzi_card_editorial_get` 返回的 `visualPlanning.readingPlan` 和 `visualPlanning.visualBrief` 读取逐页任务、密度、组件和素材候选。候选链接需核验，缺失时按故事板自主规划。
   - 规划阅读节奏。可选科技杂志、产品发布、工程蓝图、数据新闻、操作手册、情境漫画、瑞士网格或数字工业风格。封面从大标题、产品特写、前后对照、关键数字、痛点场景、结构解剖、杂志专题、实测截图中按证据选择一个焦点。内页按任务选择步骤、对比、分层机制或时间轴，避免逐页重复相同容器。截图与演示素材先核验出处，重复使用须有新的信息目的。
   - 先完成基础 HTML，再按当前会话实际可用工具选择性增强原创插画。只将合规的内嵌结果用于场景或背景，保持精确文字与数据层，严禁改绘证据截图或虚构实测。无工具或失败时保留基础稿。增强后重审整组，并用联系表逐页复核可读性、主体、素材重复及节奏。普通文字对比度至少 4.5:1，大字至少 3:1。检查 SVG fill 与实际底色，处理 TEXT_CONTRAST_LOW，核阅 advisories 中的小字和复杂背景提示。
   - 生成统一 `designScheme` v5（`schemaVersion: 5`），内外部路径共用同一结构：增加必填 `paradigmId`，并包含 `contentReading`（`subject`、`narrative`、`readerFeeling`、`visualAnchor`）、`visualDirection`、`palette`（6 个 #RRGGBB 色值）、结构化 `typography`、组级 `composition`（`grid`、`density`、`rhythm`、`motif`）、`designLanguage`（`colorLogic`、`shape`、`surface`、`graphics`、`imageTreatment`）、2–3 个 `{id, description}` `sharedAnchors` 和逐页 `pages`。每页含 `page`、归一职责 `role`（cover/content/ending）、`visualPurpose`、`layout`、`focus`、`treatment`、`composition`、`primaryVisual`、`backgroundMode`、`accentPlacement`；`ornaments` 是可选装饰意图。若提供，审计发现未呈现、位置不符或遮挡时按页修复，不要求固定数量且不阻断方案生成。所选范式约束页面结构和允许版式，但不决定配色、字体或表面；视觉主题仍由本篇对象、叙事、读者感受和证据独立推导。四种页面兑现标记与锚点 ID 使用简短 kebab-case。
   - 5 页及以上可优先考虑构图与背景/表面变化，相邻页尽量避免重复 `composition` 或 `primaryVisual`；这些是设计建议，不作为生成或提交硬门槛。色彩、字体、形状、表面、图形与图像处理要服务内容；保留 2–3 个 `sharedAnchors` 维持系列感。不能只换强调色，也不要默认全组使用终端深底、同一背景或同一卡片壳。
   - 按设计方案填写 `data-page` 和页面职责、构图、主视觉及共用锚点等信息。保持页数、页序与锁定故事板一致。
   - 调用 `jianzi_card_visual_audit` 时提交整组 HTML 与 `designScheme`，查看返回的联系表和报告，汇总问题集中修复，复审整组。`page` 仅用于可选诊断。
   - 若多个页面仍像同一模板，只改标记不算通过；先调整页面构图与组件，再重新进行整组审计并查看新联系表。若宿主不能显示工具返回的联系表图片，应通过该宿主可用的图像查看能力打开审计预览后再提交；不得把仅有标记一致或机器审计通过当成视觉验收。
   - 正文布局必须与内部生成保持一致：把全部正文内容放进唯一 `.page-content-stack`，并使内容文字范围整体在 `.page-body` 可用高度内上下居中；`.page-body` 使用纵向 flex 与 `justify-content:center`，内容栈保持自然高度，不能让整组正文顶贴或撑满正文区。文字横向对齐按语义决定，不要求统一居中。审计若在 issues 返回 `CONTENT_NOT_CENTERED`，按页调整后重审整组。
   - 发布标题和配套文案按 `prompts/social-cards/copy.md` 执行：只生成一个标题，主旨透明、自然包含 1–2 个核心搜索词、严格不超过 20 个汉字单位（汉字和全角字符各计 1，半角英文、数字、符号各计 0.5，含标点）；禁止标题党、夸大和无证据的新事实。具体人物/IP、有效数字、事实支撑的情绪钩子、清楚冲突/反差是可选设计信号，不得强凑。标题通过 `publishTitle` 字段提交；配文单独放入 `copy`，不重复标题，末尾提供至少 3 个相关话题标签。工具/开源项目图文优先先写读者任务或熟悉场景，再写可见结果，项目名默认放标题后半句；配文聚焦一个任务，说明结果、最多两个亮点、必要前提/风险及项目主页入口；默认 180–320 个中文字符（不含标题、URL、话题标签），项目主页单独成行并标为“项目主页”，不编造下载直链。
   - `issues` 记录阻断项，包括缺页、画布异常、溢出、实际遮挡、严重低对比、关键事实缺失。`advisories` 为优化建议，不因装饰位置、标记、字号或居中偏差单独重写。
   - 工作台不修改外部草稿。提交后查看 `visualAudit.modelReview` 的整组视觉审稿结果（包含语义核对）。仅 `completed` 表示已完成。若 422 包含 `modelReview`，结合阻断项修改后整组复审。
   - 最终调用 `jianzi_card_visual_submit` 时必须提交同一份 `designScheme`、HTML 和配套文案。提交接口会重新执行整组方案兑现审计、页面布局审计、截图与归档；没有通过提交门禁不能说已交付。MCP 外部路径在自己的 HTML 草稿中返修后重新提交。
   内容密度建议：普通内容页 `.page-content-stack` 高度应达到 `.page-body` 可用高度的 65%–75%；低于 60% 提示优化，低于 35% 优先修复，封面、结尾和过渡页除外。低密度时放大已有事实的视觉表达、展开事实关系或重排组件；不准使用占位元素、重复文案或虚构事实。含 3 条及以上要点的列表页要有明确主次，并用流程、对比、分组、编号轨道或重点/补充层组织，避免同尺寸小卡或短 bullet 简单堆叠。每个条目必须使用 `<li>`、`.step`、`.flow-card`、`.list-item` 或 `data-list-item` 标记，且至少 32px 高，以便浏览器检查条目数量和扫读空间。复核 `contentUtilization` 和 `listMetrics`；内容页密度或列表视觉仍弱时继续改 HTML 并重审。
7. `jianzi_card_storyboard_generate` 和 `jianzi_card_generate` 是见字内部模型路径；只有用户明确要求时使用。提交工具成功返回后，才能说明 HTML/PNG 已通过工作台门禁。
8. 图文提交或生成成功后，从工具结果的 `artifactEntries` 取出与候选类型匹配的图文入口 URL（repository=工具图文、event=事件图文、custom=自定义图文），并在最终回复中提供可点击链接；异步任务在 `jianzi_job_wait` 的最终结果中也会返回入口。不能只说“已生成”而遗漏 HTML/PNG 的查看和下载入口。
