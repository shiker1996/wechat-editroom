# 社交卡 AI 视觉生成当前流程契约

## 用户目标与范围

- 输入已冻结的图文事实、故事板和视觉方案，生成可截图的多页 HTML，再由编排层截图并交付。
- 自定义图文的方向研判、素材补齐和故事板就绪门禁见[自定义图文策划流程契约](custom-social-card-planning.md)；本契约中的视觉生成、审计和交付实现保持原样。
- 本流程负责图文生成、整组浏览器审计和可选视觉审稿。文章封面只复用写入基础设施。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 标题与配文生成 | `server/features/social-cards/application/social-card-copy.mjs`、`prompts/social-cards/copy.md` | 可单独启动配文任务；标题主旨透明、含 1–2 个搜索词、最多 20 个汉字单位且无标题党词，程序校验长度；图片生成复用已通过校验的配文，否则先自动生成；外部 MCP Skill 对齐相同规则，工具贴图优先任务/场景与可见结果 |
| 社交卡图文编排 | `server/features/social-cards/application/social-card-beautify.mjs`、`server/features/batches/application/ai-job-handlers.mjs` | 标题/配文可作为独立任务运行；视觉任务复用输入指纹匹配的已校验配文，再运行生成 Agent、截图审计和交付 |
| 外部 Agent MCP | `scripts/agent-integration/tools.mjs`、`server/platform/http/routes/social-card-routes.mjs` | 外部 Agent 必须把结构化视觉方案和整份 HTML 一起审计；可选发布标题须不超过 20 个汉字单位（汉字/全角字符计 1，半角字符计 0.5）；审计报告复用装饰空间几何诊断，Agent 在自己的草稿中按实测区域重排内容，再重审并提交 |
| 文档协议 | `server/platform/agent/ai-visual-document-agent.mjs` | 读取资料，分块写入，在所有页面写完后 finish |
| 写入能力 | `plugins/ai-visual-document-writer/adapter.mjs` | 生成阶段只允许 begin、append、finish、abort |
| 程序布局与方案兑现审计 | `server/features/social-cards/application/social-card-visual-audit.mjs`、`server/features/social-cards/application/social-card-design-scheme-contract.mjs`、`server/features/social-cards/application/social-card-design-conformance.mjs`、`server/platform/browser/html-layout-probe.mjs` | Chromium 检查 375×667 画布、正文溢出、内容文字范围相对正文可用区的垂直居中偏差（默认 18px，方案与 DOM 匹配的非对称构图放宽至 60px）、内容页占用率、列表条目，以及统一方案与每页 DOM 标记、共用锚点和渲染背景差异。测量正文主体/内容栈矩形、文字边界和装饰矩形；装饰与内容相交时，审计结果附带相交框及左右/上下可用版心建议，供 Agent 重排正文；这组几何数据用于诊断和修复，不新增独立准入门槛 |
| Agent 行为规范 | `skills/social-card-ai-visual-generator/SKILL.md` | 按页序写入锚点并保留完整事实 |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 视觉范式选择 | 已通过门禁的故事板 | 按当前故事板推荐 3 个页面结构范式和自由结构；用户选择后将范式 ID 与故事板 SHA-256 指纹写入 `card_editorial_sessions.visual_paradigm_json`。故事板变更会使选择过期；范式只约束页面组织和允许版式，不定义视觉审美 | `social-card-routes.mjs`、`social-card-visual-paradigms.mjs`、`social-editor.js` |
| 视觉方案 | 标题、渠道、内容类型、故事板页职责/标题/导语/布局意图、已选范式 | 先比较 2–3 个基于本篇对象、读者痛点、叙事和证据的视觉概念，再选定具体 art direction；生成并校验统一 schema v5。范式约束版式；方案推导视觉方向、调色板、字阶、构图、视觉语言、系列锚点和逐页设计。`palette.text` 与 `palette.muted` 表示内容表面上的常规字号正文/辅助文字色，分别校验与 `palette.surface` 至少 4.5:1；画布背景上的标题需按实际背景单独保证可读性。`palette.accent` 与 `palette.background` 至少 3:1，但只有与实际承载底色至少 4.5:1 时才能作常规字号文字色，否则只作底色、线条或装饰。整组页序每页最多一个稳定显示位置；重复页序作为 warning 回送 Agent 自动修正一次，未修正时不阻断方案生成。其他装饰意图可选；构图/背景多样性作为设计建议，不因数量不足阻断方案生成。schema 校验失败时，将 issues 和允许字段回送 Agent，最多自动修复 3 轮；若仅重复输出冗余的页级 `title`，清除该非契约字段后复核，再保存方案产物。输出 `social-design-scheme.json/.md` | `social-card-design-scheme.mjs`、`social-card-design-scheme-contract.mjs`、`visual-direction-catalog.mjs` |
| 生成 | 冻结输入、方案与配文 | 内部首次规划保留思考，公共 CSS 预算 8192 token，后续单页 5000，均受服务配置上限约束。只补全已完整 append 的 JSON 尾部分隔符，其余截断缩小分块重试。单页样式限定页码。内部 finish 时检查页数、页序与每页唯一边界。生成 Agent 不调用浏览器或修复工具 | `social-card-beautify.mjs` |
| 浏览器审计 | 整份 HTML | 单个 Chromium 实例测量整组并直接生成三倍 PNG。统一校验页数、尺寸、解码、空白及重复页。内部只替换锚点内的页面根元素，保留前后兄弟节点。按行检测末行孤字、短产品名、数字单位和中文标题词边界，仅采纳减少问题且不引入新断词的文本候选，绑定换行箭头，程序批量试修一次并复测，拒绝文字变化和新增阻断项。还存在阻断项时，程序试修只处理阻断项，不混入可选的字号/密度建议，避免建议带来的副作用连带拒绝门禁修复。对实测五个采样点均失败的普通文字，探针记录实际前景/背景采样与元素本页路径；当文字不透明、底色稳定且存在可用前景色时，程序把原文字色朝黑或白按最小步长调到全部采样点至少 4.5:1（大字 3:1）并留 0.15 余量，仅给该实测元素（从 `.page` 直接子代开始的 `:nth-child` 路径）追加本页覆盖样式；渐变/复杂背景、祖先半透明或无法稳定命中的文字仍留给模型修复。方案内装饰压住文字时，用实测装饰/文字矩形在上下左右中选最小平移量（留 8px 间隔、不出画布且仍满足原 placement 区域），以独立 `translate` 属性避让后复测；没有合法位移才保留层级兜底并交模型处理。小额横向溢出若探针定位到来自装饰伪元素（`::before`/`::after`）的负偏移，只把该伪元素越界一侧收回 `0` 并复测，不用 `overflow:hidden` 裁切正文 | `social-card-group-audit.mjs`、`social-card-css-repair.mjs`、`server/platform/browser/social-readability.mjs`、`html-layout-probe.mjs`、`social-card-design-conformance.mjs` |
| 视觉审稿 | 可用截图、展示字段、设计方案与浏览器问题 | 按配置一次性核对设计、阅读和语义。调用失败保留浏览器结果，不发纯文本审稿请求 | `social-card-model-review.mjs` |
| 集中修复与交付 | 浏览器阻断项和明确的事实、图表或阅读障碍 | 内部最多两轮，每轮按序列化输入体积把目标页拆成每批最多两页的小批（单页过大时单独成批），避免一次重写全部页面撞上输出上限。模型可返回本页原有或修改后的 `<style>`；服务器保留原样式并把它返回的规则收窄到 `.page[data-page="N"]` 后作为后置覆盖，丢弃全局选择器并拒绝脚本、跨页、at 规则、`url()` 等危险写法。批量返回截断/无效 JSON 或超界样式时，同批重试一次；失败原因写入 `history[].detail`，其他创作记录仍可接受，本轮无任何接受改动即结束。只接受目标页，整组复测，未修改页布局文字须相同。第二轮不重复处理已修的视觉建议。初审成功、模型修复被接受且浏览器通过时，仅对改页再集中复审一次，按原页码记录 modelReview.recheck。结果作为建议，不启动新修复。最终 advisories 保留未改页初审建议并以成功复审覆盖改页，失败保留初审记录。编辑器合并字号和构图提示，折叠技术诊断。最终校验使用最近一次接受的 HTML、截图及浏览器报告，仍有阻断项则不登记 | `social-card-group-audit.mjs`、`social-card-beautify.mjs` |

## 构图和阅读质量

- [阅读规划](../../server/features/social-cards/application/social-visual-editorial.mjs) 依据故事板与事实材料中已有的图片引用，为每页分配任务、密度、组件和可核验素材候选。内外部均可通过图文编辑信息接口获取规划。内部生成将 readingPlan 写入 ai-visual-card-plan.json 和方案外层，不修改 v5 契约。封面及风格目录供模型选择。程序模板与文章配图复用同单位区间算法。
- [浏览器测量](../../server/platform/browser/social-readability.mjs) 在原始联系表生成后隐藏字形，逐行对照实际背景五点与计算后的前景色。五点均低于 4.5:1（24px 或粗体 18.67px 起为 3:1）且结果接近时阻断。局部低对比、小于 12px、重复素材和相邻同构作为 advisories。渐变文字和复杂混合效果需结合成图复核。
- 视觉模型意见不覆盖程序门禁。一般审美建议仅展示，严重问题可触发集中修复，修复后不重复请求视觉模型。

## 入口间差异

- 社交卡内部 Agent 与 MCP 外部 Agent 共用视觉范式目录、按故事板推荐的选项、持久化选择与 SHA-256 指纹校验，以及版本化 designScheme v5、字段/版式校验、故事板页数/归一职责校验、逐页 DOM 标记与系列锚点兑现校验、逐页装饰清单与真实可见装饰兑现校验、色彩/字号和视觉多样性规则。结构 schema 位于 `server/shared/domain/schemas/social-card-design-scheme.mjs`，业务校验位于 `social-card-design-scheme-contract.mjs`，MCP 工具 schema 从同一结构 schema 导出。
- 页数、页序、画布、实际遮挡、低对比、溢出、关键事实和 PNG 完整性属于阻断项。居中、密度、字号、装饰与视觉标记偏差属于优化建议。方案本身仍须满足 v5 契约和冻结的范式选择。
- MCP 外部路径的 `jianzi_card_visual_audit` 和 `jianzi_card_visual_submit` 均要求携带同一份方案；外部 Agent 在自己的草稿中返修并重审，提交时服务端重新执行完整门禁。整组审计返回联系表供外部 Agent 视觉复核，标记不能替代对真实视觉效果的确认。
- AI 视觉生成失败且阶段记录保留 `generation.metadata.agentRunId` 时，重试入口将该 checkpoint 作为 `resumeFrom` 交回同一 Agent；恢复运行复用通过校验的标题/配文与设计方案。此恢复能力覆盖 Agent 生成阶段，截图/交付失败仍按当前入口重新发起生成。
- 内部和外部 Agent 共用标题与配文要求：一个不超过 20 个汉字单位的标题（汉字/全角字符计 1，半角字符计 0.5），包含 1–2 个自然搜索词且不新增事实；人物/IP、有效数字、事实情绪和反差按证据择用。工具贴图标题先表达读者任务/场景与可见结果，项目名默认后置；配文聚焦一个任务、最多两个亮点，并说明必要边界和项目主页入口。外部保存接口只检查提交结构，不替代语义规则审阅。
- 「系统与配置中心 → 阶段模型路由 → 图文视觉审稿」提供关闭、继承生成模型和指定服务。未选择时关闭。旧语义模型字段不再使用。开启时一次发送最多 24 页的缩略图和最多 48000 字符的展示、设计及问题数据。外部 Agent 没有可继承的内部生成模型，需指定服务才调用。
- 外部提交复用浏览器测量和截图，工作台不修改其草稿。外部审计可返回建议 CSS 和联系表，外部 Agent 自行集中修改后重新提交。可测页级阻断返回 422，含已配置的审稿建议。
- 文章封面复用共享 Agent 和写入插件，但其工具 schema 不暴露页级操作，也不使用本契约中的社交卡审计门禁。
- 原生工具与 JSON 请求共用相同写入范围。集中修复由程序在文档完成后管理，与生成工具会话隔离。

## 产物与验证

- HTML：候选工作目录中的 `ai-beautified.html`；阶段记录：`social-card-ai-visual-stage-executions.json`。
- `ai-visual-page-audit-results.json` v2 记录最终逐页结果、整组测量次数与修复历史。`ai-beautify-report.json` 和 `ai-beautified-delivery-gate.json` 保留视觉审稿状态，并标明建议是否来自修复前的图像。
- 外部 MCP 提交会同步归档 `publish-title.txt`、`copy.txt`、设计方案 JSON、逐页 PNG 和交付报告；标题文件与候选预览接口读取的标题保持一致。
- 相关既有验证：`test/ai-visual-document-writer-plugin.test.mjs`、`test/social-card-ai-visual-baseline.test.mjs`、`test/social-card-html-group-audit.test.mjs`、`test/social-card-design-scheme-repair.test.mjs`、图文生成与页面数门禁测试。

## 变更触点

- 视觉方案：`server/shared/domain/schemas/social-card-design-scheme.mjs`、`server/features/social-cards/application/social-card-design-scheme.mjs`、`server/features/social-cards/application/social-card-design-scheme-contract.mjs`、`server/shared/themes/visual-direction-catalog.mjs`。
- 写入协议：`plugins/ai-visual-document-writer/adapter.mjs`、`plugins/ai-visual-document-writer/manifest.json`。
- 社交卡调用门禁与记录：`server/features/social-cards/application/social-card-beautify.mjs`。
- 程序审计：`server/features/social-cards/application/social-card-visual-audit.mjs`、`server/features/social-cards/application/social-card-design-conformance.mjs`、`server/platform/browser/html-layout-probe.mjs`。
- Agent 指令：`server/platform/agent/ai-visual-document-agent.mjs`、`agent-integrations/dsh-workbench/lib/client.js`。
- 技能与当前流程：`skills/social-card-ai-visual-generator/SKILL.md`、`agent-integrations/skills/jianzi-social-cards/SKILL.md`、`agent-integrations/workbuddy/skills/jianzi-social-cards/SKILL.md`、`docs/workflows/social-card-ai-visual-generation.md`。

### 文字审计口径

内部和外部浏览器审计对正文、普通文字、辅助信息分别在低于 14、12、10px 时提示。标签、页码、栏目标识（含 .xhs-tag、.tag、.topbar-num 和 .topbar-sub）按辅助信息处理。正文不足 12px 时另行尝试程序修复。排版比较按 DOM 顺序拼接原始文本节点并合并连续空白，避免内联标签人为插入空格。

- `data-ornament` 只表示元素承担装饰职责，不会把其中可见文字从阅读内容里删除。没有 `aria-hidden`/隐藏样式的装饰容器中的文字仍计入 `visibleText`/`layoutText`、关键事实（`VISIBLE_FACT_*`）、实测对比度和内容区域测量；装饰容器内自有文字不算它与正文相交。纯装饰字形应放在 `aria-hidden="true"` 的元素内。生成技能同时要求不要把标题、正文、列表或披露包在装饰容器里。

## 突发与工具图文事实输入

突发图文从 `hotspot_materials` 和候选补充来源建立分析分组，复用突发事实基座。故事板生成时执行事件深度分析；配套文案和 AI 视觉生成检查来源指纹，缺失时补做分析并写入 `event-analysis.json`。普通事件继续使用稳定事件分组。工具图文使用已核验的仓库事实，生成阶段可从数据库恢复仓库 JSON 与 Markdown。

## 装饰遮挡检查

浏览器测量所有可见装饰与正文文字的交集，已规划装饰也参与检查。实际遮挡文字的装饰进入阻断项，背景相交保留为建议。程序优先使用测量坐标调整装饰位置，复用现有浏览器复测和集中修复流程。模型修复上限保持两轮。实现见 [视觉审计](../../server/features/social-cards/application/social-card-visual-audit.mjs) 和 [CSS 修复](../../server/features/social-cards/application/social-card-css-repair.mjs)。

## 修复后待审核预览

视觉修复结束后，若 HTML、文案、截图完整且审计已完成，保留修复结果供编辑查看。视觉阻断项仍记录在交付报告，预览不登记为正式交付。缺页、截图失败或文案无效时继续报告失败。早报同时标记需要人工审核。现有模型修复上限保持两轮。

## 编辑人工审核与单页修复

共享成片页面提供人工审计通过和当前页修复。人工通过需要完整 HTML、文案和 PNG，保留原始视觉阻断项及确认时间并开放整组下载。单页修复复用程序布局修复，浏览器复测整组，只更新目标页 HTML 和 PNG。未改善或复测失败时保留原产物。暂无可应用的布局修复时提示人工检查。实现见 [人工审计服务](../../server/features/social-cards/application/social-card-human-review.mjs)。

整组人工通过位于处理状态栏，单页下载位于缩略图下方。当前页修复区域位于右侧文案与审计区域下方，展示问题、修复按钮、进度和可展开的审稿建议。窄屏下区域随内容排列。单页修复将该页建议传给模型，结合程序布局修复并重新审计。修复后保留原审稿记录和应用记录。无待处理问题的页隐藏修复区域，状态栏默认展示简要结论，详情可展开。
