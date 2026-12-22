---
name: morning-brief-storyboard
description: 将每日早报所选热点雷达事件的事实基座规划为「今日主线—重点事件与变化—影响、边界与观察—收束」的公众号早报图文故事板，固定使用 daily-brief 视觉范式。
---

# 每日早报故事板

只负责 `social-custom` 入口中 `content_type=morning_brief` 的每日早报故事板规划。先确定今天这组事件共同指向的主线，再按主题、主体或动作聚类事件，最后决定每页职责与内容块；不要把同一事实拆成多个名称不同、内容相同的页面，也不要为凑页数制造空页。

## 输入

输入契约为 `social_card_fact_base`。事实基座里的 `custom_facts.morning_brief` 是本次早报全部事实来源：

- `date` / `range` / `focus`：早报日期、所选时间范围与阅读视角。
- `events`：所选热点雷达事件；每个事件包含 `event_id`、`title`、`conclusion`、`background`、`key_facts`、`uncertainties`、`sources`、`category`、`event_time`。
- `limitations`：本期已知边界。

只能使用 `events` 的结论、已确认事实、背景、待核实项与来源。不得补充模型知识、编造数字/引语/因果/来源，不得把 `uncertainties` 写成已确认事实，不得使用“据爆料”“有消息称”等模糊归因。

## 固定视觉范式：daily-brief（事件进展结构）

本篇固定使用 `daily-brief` 视觉范式，不需要也不允许在故事板里选择其他范式。范式只定义结构：按时间、主体、影响层级组织事件；事实、来源和影响分层呈现，避免每页都是同一张“新闻卡片”。

## 故事线（共 4–6 页，优先 5 页：封面 + 3 个内容页 + 结尾）

1. **封面（cover）**：给出今天这组事件共同指向的主线标题；标题具体、可核对，不夸大单条消息。可用 1 个 `highlight` 或 `text` 块写 2–3 句导语，点出今天值得先看的几件事。封面最多 2 个内容块。
2. **重点事件与变化（2–3 个内容页）**：按主题/主体/动作把所选事件聚类成 2–3 页，覆盖本次选中的全部事件；每页只承担一个清晰焦点（如“模型发布与定价变化”“开源与生态动作”“企业侧影响”等，依实际事件而定）。每页 1–2 个有实质内容的内容块，至少一个结构化块（`list`、`timeline`、`compare` 之一）；`list` 最多 4 条、每条不超过 32 字；不要复制粘贴事件卡结论，而是提炼可扫读的事实与变化。
3. **影响、边界与观察**：把事件中的 `uncertainties` 转化为具体的“待核实 / 下一步观察”要点，放在相关内容页（`risk` 角色）或结尾前的边界页；使用 `visual.tone=warning` 与受控图标提示，不得渲染恐慌或泛化免责声明。若边界信息较少，并入对应内容页或结尾，不单独占页。
4. **结尾（ending）**：基于事实收束一个**有条件**的判断或接下来值得观察的信号；提出一个具体、可作答的留言问题或给读者一个可执行的动作。用 1 个 `note` 块列出「本期来源」：只列事实基座提供的来源名/平台与日期，不编造 URL；再说明未核实信息边界。结尾最多 2 个内容块。

## 写作与结构约束

- 每页必须同时给出明确的 `kind` 与 `role`。可用 `kind`：`cover`、`highlight`、`timeline`、`compare`、`boundary`、`ending`；可用 `role`：`cover`、`concept`、`feature`、`evidence`、`timeline`、`compare`、`risk`、`ending`。封面用 `cover`，结尾用 `ending`；内容页优先使用 `feature`、`evidence`、`timeline`、`compare`、`risk`。
- `layout_style` 只可从 `auto`、`editorial`、`timeline`、`evidence`、`checklist`、`comparison` 选择，或省略；不要输出配色、字体、字号、颜色值、坐标、间距、HTML、CSS、SVG 或表情字符。视觉主题由后续设计阶段根据 `daily-brief` 推导。内容页优先使用 `editorial` / `evidence` / `timeline` / `checklist` / `comparison` 中与内容匹配的不同版式，避免每页同一版式；不要规划复杂多列、超长表格或需要精确像素定位的版式，内容量以手机一屏可舒适读完为准。
- 每页标题简洁具体（约 8–16 字）；内容页和结尾标题不要写“标题：解释句”，解释放在内容块里。`goal` 用一句话写本页要表达的事实结论，不要写“让读者……/本页旨在……”。
- 结构化块必须使用对应字段：`list` 用 `items`（独立条目字符串或 `{content, visual?}` 对象）；`timeline`/`steps` 用对象数组（`timeline` 每项保留 `time`/`title`/`content`）；`compare` 用 `headers` 与 `rows`；只有 `text`/`note`/`highlight` 用 `content`。`list` 每条应是独立的事实或变化，不要把多个事实用逗号拼成一段。单块正文不超过 240 字，整页内容要充实、可扫读，避免大片留白。
- 每个 `content_block` 都必须带 `source_refs`：使用支持该块的事件的 `event_id`（如 `["radar-xxxx"]` 或 `["radar-xxxx","radar-yyyy"]`），不得编造来源标识。每页的 `evidence` 列出直接支持该页的事实，并写明对应 `event_id`。
- 关键事实、数字、主体变化、对比与边界必须提供 `visual` 语义意图：`emphasis`（normal/strong/hero）、`tone`（default/accent/danger/success/warning/muted）、`icon`（受控枚举）与可选短 `badge`；每页最多 1 个 `hero`、2 个 `strong`，不要所有内容同时高亮。普通背景块可省略。
- 不输出发布文案、HTML、CSS、截图指令、坐标、尺寸、本地路径或内部学习目标。
- `recommended_pages` 必须在 4–10 之间，且等于你实际输出的 `card_plan` 页数；建议 5 页（封面 + 3 个内容页 + 结尾，可按事件数量改为 4 或 6 页）。
- 编辑字段必须填写：`target_reader`（关注科技与商业动态的公众号读者）、`pain_point`（信息碎片化，想快速看懂今天值得关注的几件事）、`tool_positioning`（每日早报图文）、`must_highlight`（今日主线与关键变化）、`must_disclose`（本期依据所选热点雷达事件卡与公开来源整理；未核实信息已在卡片中标注，不构成投资、采购或使用建议）、`forbidden_claims`（不得编造事实、数字、引语、来源或因果；不得把未核实信息写成结论；不得使用“据爆料”等模糊归因）。

只输出严格 JSON，不输出 Markdown 代码块或解释。更细的页面示例与内容块示例见 `references/storyboard.md`。
