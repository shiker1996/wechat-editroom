# 文章配图交付当前流程契约

## 用户目标与范围

- 工作台 UI 与外部 Agent 均可读取文章配图占位、创建（自动匹配选题采集来源并截图、时间轴、数据卡、受来源原文约束的关系示意图、ECharts）本地图片，并在用户明确要求时上传到已配置 CDN。
- 外部 Agent 在工作台配图流水线生成本地图后，可按当前会话是否提供图像生成/编辑工具选择漫画风增强；该增强只作用于可分离的原创插画层，不改变工作台配图流水线或证据截图。
- 占位只描述配图目标和可搜索的来源方向；流水线负责公开来源的联网发现、核验与呈现选择。只有私有材料、作者真实实测或指定授权原图无法由公开来源替代时才要求人工提供。
- 本流程覆盖普通文章候选配图；创作记录早报配图仍只通过工作台 API/UI 操作。
- 外部 Agent 的文章制作顺序为：用户确认终稿 → 配图（如要求）→ 排版 → 封面（如要求）；配图以终稿锚点规划，排版消费已完成的配图资产。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 工作台 UI | `public/index.html`、`public/src/views/preview.js`、`public/src/views/batch-drawer.js` | 主按钮提交候选级配图流水线任务并显示任务进度；已有图片可在卡片上单独重做 |
| 工作台 HTTP / Job | `server/platform/http/routes/media-routes.mjs`、`server/features/batches/application/ai-job-handlers.mjs` | 候选配图流水线入口、异步任务调度及已有工作区/单项接口 |
| MCP 工具 | `scripts/agent-integration/tools.mjs`、`agent-integrations/dsh-workbench/shared/tools.mjs` | 两份工具注册与 dispatcher 保持一致；提供规划、流水线、结构化创建、外部生图结果保存和 CDN 上传 |
| 配图业务逻辑 | `server/features/articles/application/article-image-pipeline.mjs`、`article-image-agent` Skill、`image-workflow.mjs` | 占位规划、采集来源与联网搜索、来源核验、截图/数据卡/示意图生成与检查点恢复 |
| 外部 Agent 指引 | `agent-integrations/skills/jianzi-topic-to-article/SKILL.md`、`agent-integrations/skills/jianzi-typeset-cover/SKILL.md`、`agent-integrations/skills/article-manga-illustrations/SKILL.md` | 终稿确认后先规划/生成配图，再排版和制作封面；按当前会话的图像生成工具能力可选增强。整图漫改使用事实到画格映射、完整场景构图和矢量信息层；CDN 上传仍需明确要求 |

## 阶段与数据流

排版插件与 Skill 都先渲染原图并保留原始源码。[质量检查](../../plugins/mermaid-render/svg-quality.mjs) 估算 320、336、375px 下的字号、标签边界、连线交叉和图高。规划阶段保留完整 Mermaid，不用模型改写超限图。普通图沿用图版，显式 init 保持原样。

复杂图尝试 [手机单图](../../plugins/mermaid-render/reading-view.mjs)。流程图与状态图按原始节点和有向边进行分层布线，时序图保留生命线、消息箭头和条件块。图高超过 1280px 或最小字号不足 12px 时尝试两幅图。[分页规则](../../plugins/mermaid-render/mobile-quality.mjs) 要求唯一前向衔接或完整消息往返，保留分支与回路。核对原始关系编号、标签和边界后交付。不支持的语法或检查失败时保留原图并提示复核。报告见 images/mermaid-quality.json，几何检测为估算。

成稿与工作台重新规划共用 [内部配图编排](../../server/features/articles/application/article-illustration.mjs)。自动模式先规划 Mermaid/ECharts，再独立规划图位。无图表或图表规划失败时仍可规划图位。已有图表代码块时保留原图表，跳过新增图表。成稿关闭配图时跳过两步。

[工具检查](../../server/features/articles/application/visual-capabilities.mjs) 按插件健康状态、网页搜索与抓取能力、已有来源和本地结构图渲染脚本限制内部建议。漫画、漫改背景和场景插画由外部 Agent 提供。正常续跑保留已有漫画图位，显式从头重跑按内部能力重新规划。工作台新增图表后自动复审，审核未通过时停止生成。仅调整图位时沿用有效审核。

[文章设计服务](../../server/features/articles/application/article-design.mjs) 先按题材生成并校验设计 tokens 与文字方案。成稿链在启用视觉规划时先生成方案，关闭配图时跳过；设计失败允许成稿继续，首次批量配图或排版可补建。设计阶段沿用 magazine-design 调用，命中缓存不再请求。正文去除图位注释后计算摘要；自动插入图表时沿用本次方案并更新摘要。标题、正文变化后不再读取旧方案。单张手动创建不额外请求模型；封面独立生成自己的设计方案。

配图工作台显示“本文视觉方案”和色板。来源核验优先于题材偏好，选版仅能在当前图表规格允许的布局中选择。外部 Agent 须先通过 `jianzi_article_visual_design` 保存视觉方案，再提交图位；配图规划读取 articleDesign 并沿用，不再接受随 placements 内联的 designScheme 或 schemeMarkdown。详见 [配图接口](../../API.md)。

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 查看 | `candidateId` | 返回配图占位、本地/CDN 状态和 CDN 是否已配置 | `GET /api/candidates/:id/images` |
| 启动 | `candidateId`、可选 provider、可选 `restartFromStart`、可选 `autoReview` | 要求已有 `09-FINAL.md`；创建候选级异步任务。工作台启用自动复审；默认续跑缺失项，显式重跑先归档旧图片、清单和检查点 | `POST /api/candidates/:id/images/run` |
| 配图前检查 | `autoReview=true`、当前终稿 | 复用排版门禁；审核缺失或哈希过期时自动审核一次并复验。仍未通过则停止，保留人工处理入口。其他门禁失败直接返回原因 | [配图前检查](../../server/features/articles/application/image-review-preflight.mjs) |
| 外部规划 | 终稿和配图 Skill；外部 Agent 提交 placements | 工作台校验并保存占位；已有图片时拒绝重规划；外部流水线要求已规划并保留方案 | `media-routes.mjs`、`image-workflow.mjs` |
| 工作台规划 | 终稿 Markdown、`replan`、`restartFromStart` | 工作台模型按需规划；`planImagePlaceholders` 经 `completeJsonWithRetry()` 解析 placements，模型返回非法/未闭合 JSON 时同预算或扩预算自动重试一次（最多重试一次，记录首次 `invalid_output`）；显式重跑时归档旧图片与检查点 | `article-image-pipeline.mjs`、`image-workflow.mjs`、`model-json.mjs` |
| 来源发现与匹配 | 待配图占位、候选已采集来源、已启用的 web-search 槽位 | 工作台为占位检索公开页面；Agent 只能选输入中的 sourceId。占位若给出与已采集来源完全相同的公开 URL，则确定性优先该来源用于截图，不再让模型改选同媒体的另一篇报道。搜索结果仅作候选，不算已核验事实 | `article-image-pipeline.mjs`、`article-image-agent/SKILL.md`、`capability-slots.mjs` |
| 来源核验与呈现选择 | 已选公开来源、终稿、搜索摘要 | 网页正文抓取使用已授权的工作区根路径；capture 选择直接相关页面。公开社交帖子可直接作为可截图来源，网页正文抓取失败本身不视为登录限制。datacard 仅可使用终稿数字并要求数字同时出现在重新抓取的来源正文；diagram 可组合 1–3 个来源，并要求每条原文摘录绑定对应来源、逐字出现在重新抓取的正文；不满足时转人工确认。长文来源会优先向规划 Agent 提供与占位相关的段落 | `article-image-pipeline.mjs`、`article-image-create.mjs` |
| 视觉选版 | 待生成的结构化图、核验后的来源图规格 | 多个可选版式的图合并为一次文本模型请求（visual-plan），仅接受本图允许的布局及有效重点索引。模型失败或无有效建议时本地选版，取消仍中止。跳过截图、漫画及漫改背景。 | [选版阶段](../../server/features/articles/application/article-image-pipeline.mjs)、[版式注册表](../../server/features/articles/application/infographic-design.mjs) |
| 逐项生成 | 已核验的截图/数据卡/示意图方案，或正文已支持的 ER 结构 | 生成来源页面截图、普通数据卡、机制图或受限 ER 图；排版阶段按需重绘普通时间线、数据卡、机制图和 ER 图，保留外部生成的漫画与漫改背景；附来源 URL/核验日期（适用时）；单项失败不阻塞其他图片 | `article-image-pipeline.mjs`、`article-image-create.mjs`、`article-image-generator.mjs`、`typeset-pipeline.mjs` |
| 图像工具后处理（可选） | `visualMode`、结构化 `generate`、当前 Agent 会话可用的图像生成/编辑工具 | `comic` 在工作台检查点标为待外部工具，允许分格漫画使用对白/旁白，外部 Agent 用 `jianzi_article_image_save` 保存生成结果；`manga_datacard` 默认生成无字背景，再由工作台按原规格叠回可编辑数据层；既有数据卡/示意图也可由外部 Agent 按事实分镜生成场景背景，并在 HTML/SVG 中重组精确信息层后保存完整成图；`er_diagram` 不请求生图，按实体、属性、关系和基数确定性渲染。模式和数据规格不匹配时拒绝提交 | `image-workflow.mjs`、`article-image-pipeline.mjs`、`article-image-create.mjs`、MCP 工具、`article-image-placeholders` 与 `article-manga-illustrations` Skills |
| 外部 Agent 漫画增强（可选） | 已保存的本地图片/源 SVG 或 HTML、当前 Agent 会话可用的图像生成/编辑工具 | 对适合的原创插画、数据卡或封面按事实设计完整漫画场景；数据与关系图先映射到分镜，文字/数据/来源保留为可编辑矢量层并逐张核验。工具不可用或增强失败时原图保留、流程继续。来源截图和证据图片不处理 | `article-manga-illustrations` Skill；发生在 MCP 配图流水线之外 |
| 等待与恢复 | Job ID、工作区检查点 | 同一流水线再次运行会跳过已有本地/CDN 图片，只重试仍缺失的项；完成后由 UI 刷新配图工作区 | `ai-job-manager.mjs`、`batch-drawer.js`、`article-image-pipeline.json` |
| 生成（可选） | `candidateId`、工作区返回的 `imageId` | 仅对标记为可生成的占位生成图片并登记清单 | `POST /api/candidates/:id/images/:imageId/generate` |
| 单项重做（可选） | `candidateId`、`imageId` | 直接创建单张来源配图时按候选采集来源的确定性相关度排序并截图；流水线批量配图使用来源规划 Agent | `POST /api/candidates/:id/images/:imageId/create`，`mode: auto` |
| 其他创建（可选） | `candidateId`、`imageId`、显式来源 URL 或结构化图表/ER 图规格；漫改数据卡另含 illustration | 使用隔离浏览器或受控图表渲染生成 PNG 并登记到现有占位；只接受约束内的数据、关系与无字背景 | `POST /api/candidates/:id/images/:imageId/create` |
| 外部图片保存 | `candidateId`、`imageId`、MIME 类型和 base64 图片内容 | 校验格式与 8MB 上限后保存到候选工作区、更新清单并清空旧 CDN 地址；不上传 CDN | `POST /api/candidates/:id/images/:imageId`；MCP `jianzi_article_image_save` |
| 上传（用户明确要求时） | `candidateId`、`imageId` | 上传已保存的本地图片至配置的 CDN，更新公开 URL 和资产清单 | `POST /api/candidates/:id/images/:imageId/cdn` |

HTTP 层验证候选、终稿和可生成占位；底层保存流程限制 PNG/JPEG/GIF/WebP 且单张不超过 8MB。MCP 不提供任意文件路径或任意 HTTP 调用。

## 内置信息图布局

- [内置渲染器](../../server/features/articles/application/article-image-generator.mjs) 使用文章主题和结构化事实。比例指定最小画布，内容可向下扩展，按元素截图输出两倍 PNG。单张创建与排版重绘均按实际 kind 选择模板。
- 短时间轴横排，长时间轴纵排。数据卡仅对可解析的同单位非负数值和区间使用零起点比例条，浅色段表示区间，其余使用指标组或列表。
- 机制图按依赖深度排列，复杂连接在目标上方列出来源。双实体单关系 ER 图直接连接，多关系用 [ELK 分层布局](../../server/features/articles/application/infographic-routing.mjs) 计算实体位置与正交折线，保留端点基数和属性表。超宽、标签碰撞或引擎异常时按行展示。外部生图仅用于增强，布局本身不请求图像模型。

- 工作台和 MCP 批量任务共用选版阶段。结构化图片在清单 generation.design 保存实际布局、重点索引和内容签名。单张创建与直接排版不发起选版请求。排版重绘按内容签名复用方案，签名变化则本地重新选择。清单 generation.imageVersion 比对规格、比例、实际样式、布局和重点。来源机制图有已验证的 generation.spec 时可重绘；缺规格的旧图保留。重绘清空旧 CDN 地址，人工换图清除旧生成规格并写入 manualOverride；即使调用方附带 generation 生成记录，人工直接保存的图片也不参与自动重绘，重新生成图片时才释放该标记。
- 工作台配图卡对所有状态统一保留手动入口：已生成的图片显示「手动替换」，空白或等待供图的占位显示「手动上传」，也可把图片文件拖到卡片上；自动生成/排版时生成的图片与占位同样可被人工作品覆盖。保存仍只写本地并清除旧 CDN 地址，之后由用户显式点「上传 CDN」。一旦人工替换，该图写入 `generated=false` / `manualOverride=true`，后续排版不会自动重绘覆盖。

## 入口间差异

- MCP 与工作台候选图片接口共用同一业务逻辑和上传门控。早报图片没有暴露为 MCP 工具。
- 两份外部 Agent 工具注册表均映射到相同候选配图 API，包括图像结果保存工具；流水线搜索复用工作台已启用的 `web-search` 能力，来源抓取复用 `web-page` 能力。流水线将受校验的来源 ID 交给图片服务，截图使用独立 `article-image-capture` Profile，不复用 Reddit Profile。
- 工作台按钮和外部 Agent 调用同一候选级流水线；外部 Agent 提交占位后运行时禁止内部重规划，工作台按钮保留内部规划。两者均记录检查点并重试缺失项。外部 Agent 调用 `jianzi_article_images_run` 后通过 `jianzi_job_wait` 等待；逐占位生成/创建接口保留为人工单项重做入口。
- 三种视觉模式跨越规划、检查点、渲染和外部工具：漫画分格允许对白/旁白并经 `jianzi_article_image_save` 保存；漫改数据卡的工作台路径要求无字背景并按规格叠回数据；外部 Agent 对既有图表做情境分镜式整图漫改时，应保留精确矢量文字并保存完整成图；ER 图用受限结构规格确定性绘制。工作台 UI 仍只管理占位状态与异步流水线，不直接调用外部图像工具；外部 Agent 处理待审漫画和漫改背景。
- 手动调用单项 `create` 的 `mode:auto` 仍使用确定性相关度排序；批量流水线规划 Agent 可选输入中已采集或联网搜索得到的 sourceId，不得自造 URL。联网搜索能力不可用时仍尝试已采集来源；没有足够证据的占位标记待人工确认。示意图由固定 HTML 模板按白名单规格绘制，不接受模型生成 HTML/SVG。
- CDN 上传会产生外部写入；MCP 描述和 Skill 要求只有用户明确要求时才调用。

## 产物与验证

- 文章工作目录的 article-design.json 供多阶段复用，排版继续输出原有设计文档和图表 tokens。验证见 test/article-design.test.mjs、test/typeset-pipeline.test.mjs。

- 图片与清单位于候选工作目录；清单为 `image-assets.json`，恢复检查点为 `article-image-pipeline.json`。CDN 上传成功后工具返回图片条目和公开地址。
- 工具定义/映射：`scripts/agent-integration/tools.mjs`、`agent-integrations/dsh-workbench/shared/tools.mjs`；HTTP 实现：`server/platform/http/routes/media-routes.mjs`；视觉模式规划提示：`prompts/articles/image-plan.md`。

## 变更触点

- MCP 工具和 dispatcher：`scripts/agent-integration/tools.mjs`、`agent-integrations/dsh-workbench/shared/tools.mjs`。
- HTTP 路由、任务处理和图片业务：`server/platform/http/routes/media-routes.mjs`、`server/features/batches/application/ai-job-handlers.mjs`、`server/features/articles/application/article-image-pipeline.mjs`、`server/features/articles/application/image-workflow.mjs`。
- 外部 Agent 文档副本：`agent-integrations/README.md`、`agent-integrations/skills/jianzi-typeset-cover/SKILL.md`、`agent-integrations/skills/article-manga-illustrations/SKILL.md`、WorkBuddy 技能副本及项目 `.agents/skills` / `.codebuddy/skills` 同步副本。

## 外部 Agent 的视觉方案

终稿确认后，先通过 `jianzi_article_visual_design` 读取终稿和已有方案。缺少方案时，外部 Agent 根据终稿提交排版 tokens 和视觉方向说明。接口复用终稿审核门禁，按正文内容识别方案是否过期。这是配图规划与外部排版的共同前置步骤，封面不读取也不沿用该方案。

配图规划与排版提交均使用当前方案；缺少方案时分别返回 409，排版提交核对 tokens。正文修改后重新设计，已有图片保留原有管理规则。配图规划仅变更图位注释时，手动与自动入口均校验原终稿和审核哈希，保留有效审核并更新哈希。正文变化、原审核失效或人工确认记录不匹配时仍需重新审核。

实现见 [视觉方案](../../server/features/articles/application/article-design.mjs)、[HTTP 入口](../../server/platform/http/routes/media-routes.mjs) 和 [MCP 工具](../../scripts/agent-integration/tools.mjs)。
