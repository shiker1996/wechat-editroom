---
name: jianzi-typeset-cover
description: 对见字工作台中的文章执行公众号 AI 排版和 AI 视觉封面生成。适用于排版 HTML、更新排版产物或制作文章封面。
---

# 文章排版与封面

开始业务流程前先调用 `jianzi_doctor`。若返回 `WORKBENCH_VERSION_MISMATCH`，停止业务工具调用，在目标项目根目录执行 `git pull`，按升级说明更新依赖并重新构建，重启工作台和 MCP 连接后再调用 doctor。若工作台未连接，调用 `jianzi_workbench_start`，等待其返回 ready 且项目指纹匹配后再继续；DSH/npm 包需传本机项目绝对路径 `projectRoot` 或配置 `JIANZI_PROJECT_ROOT`。启动失败、指纹不匹配或超时后停止业务操作并报告诊断，不要重复启动。

## 按当前 Agent 能力选择漫画增强

- 在外部 Agent 排版、封面或配图流程中，检查当前会话实际可用的图像生成/编辑工具（例如 `image_gen`），不要按模型或产品名称推断。
- 若工具可用，默认加载 `article-manga-illustrations`，为适合漫画化的原创插画、数据卡和封面使用情境分镜与整页场景构图；数据/关系图先做事实到画格映射，准确文字由 HTML/SVG 矢量层排入。未提供其他人物参考时使用技能内置人物参考图。保留终稿文字、数据、来源和封面标题；封面人物融入文章情境，不默认采用独立贴纸层。
- 若工具缺失、无权调用或生成失败，跳过增强并继续原有排版、配图和封面流程；保留原图，不等待补装工具，也不切换到见字内部模型。来源截图和证据图片不做漫画化。
- 该分支只扩展外部 Agent 当前会话；工作台 UI 和内部模型路径保持原状。它不改变 CDN 上传授权或文章发布门槛。

## 流程续接与下一步提示

- 先按用户要求识别完整目标，不要把中间工具调用结果当作最终完成。工具返回 `next_action`、`next_step`、`pending`、`jobId` 或明确后续工具时，若该后续属于用户要求的范围且不越过确认门禁，就在同一轮继续执行。
- 需要用户审阅终稿、确认设计或补充输入时，停在对应门禁，明确列出待确认对象/ID 和用户接下来要做什么；不要泛泛地询问“还需要什么”。
- 回复结束时给出一个与当前状态匹配的具体下一步。交付产物时提供预览入口并说明如何查看；未完成当前流程时说明下一阶段；不得自动越过用户确认、覆盖或发布门禁。

1. 确认文章候选 ID、批次 ID 和终稿。通过 `jianzi_article_documents` 读取 `final`；没有终稿时先提示回到成稿流程。
2. 用户要求自动配图或排版时，先调用 `jianzi_article_visual_design`（仅传 candidateId）读取正文与现有方案。缺少方案时，加载 `wechat-article-typeset` 和 `magazine-design-advisor`，依据终稿制定配色、字体、信息主次和资料图构图，提交 `designScheme`（排版 tokens）和 `schemeMarkdown`。即使无需配图也完成此步；已有方案直接复用。此步是配图规划与排版提交的前置步骤，封面不读取也不沿用文章视觉方案。
3. 用户要求自动配图时，先调用 `jianzi_article_images` 查看现有状态。没有已就绪图片时，调用 `jianzi_article_images_plan`（只传 candidateId）领取终稿与 `article-image-placeholders` Skill，沿用已保存的 `articleDesign`，提交图位。后续正文、资料图与漫画沿用这套方案，截图及用户原图保留原貌；封面独立设计，按横幅比例生成自己的方案。每项包含 `type`、`afterExact`（终稿中唯一的原文锚点）、`content`、`ratio`、`suggestedSource`、`copyrightAction`；可选 `visualMode` 分别为 `comic`（可带可编辑对白/旁白）、`manga_datacard`（无字漫画背景叠加原数据层）、`er_diagram`（结构化 ER 图），须配套正确的 `generate.kind`。确无配图需要时提交空数组。校验失败时根据错误修正后重提。已有本地或 CDN 图片时保留现有方案并续跑。随后调用 `jianzi_article_images_run` 并用 `jianzi_job_wait` 等待；工作台使用已采集来源和已启用的网络搜索匹配并核验来源，生成截图、普通数据卡或示意图，证据不足的图片标为待人工确认。漫画占位若返回待外部图像工具处理，生成分格漫画并用 `jianzi_article_image_save` 保存；漫改数据卡只生成无字、无数字、无标签背景，再用 `jianzi_article_image_create(mode=manga-datacard)` 并传 `illustration`，由工作台叠回原数据；ER 图可用 `jianzi_article_image_create(mode=erdiagram)` 按结构化规格确定性绘制。完成后调用 `jianzi_article_images` 检查结果。只有用户明确要求上传 CDN 时，才调用 `jianzi_article_image_upload`。配图规划写入独立中间文件。排版前检查终稿审核状态。
4. 完成配图（或用户明确不需要配图）后，默认由当前外部 Agent 调用 `jianzi_article_images_plan`（仅传 candidateId）读取 `plannedMarkdown`，根据该规划与 `wechat-article-typeset` / `magazine-design-advisor` 技能，沿用已保存的 designScheme 生成完整 HTML。外部 `designScheme` 就是 `magazine-design-advisor` 的 `tokens` JSON，结构为 `schema_version: 1`、`colors`、`typography`、`spacing`、`image`。这也是内部排版设计阶段的原始输出格式；两条路径共用 `validateTypesetDesignScheme` 字段和范围校验。内部通过后再规范化为渲染用 tokens；外部提交会规范化公众号 HTML，并在产物上通过浏览器核对真实计算样式：背景/正文/强调/弱化色、正文字号与行高、章节字号与间距、段落间距；存在图片和图注时也核对圆角与字号。样式未实际使用 tokens 或门禁失败时，按 issue 修正后重提。通过后归档 HTML、方案与视觉审计记录。
5. 排版完成后，用户需要封面时，根据文章终稿独立制定封面设计方案，按封面比例生成单页 900×383 HTML，标题必须完整可见；不要读取或套用文章视觉方案。外部 Agent 若通过上方能力检查，应在提交前加载 `article-manga-illustrations`，让人物、环境和道具构成完整场景，将准确标题保留在 HTML 中；没有图像工具或生成不可用时直接沿用原封面流程。`jianzi_cover_generate` 内部方案和外部 `jianzi_cover_submit` 共用同一方案核心结构：顶层 `schemaVersion: 1`、`semantic`、`designScheme.visualDirection`、`designScheme.tokens` 与 `designScheme.spec.layout/components`。内部归档可附带文章元信息、审计和 Markdown；外部提交传核心字段即可。两条路径共用主题 token、对比度、组件、布局骨架与标题保真校验。HTML 的 `.page` 根元素标记 `data-cover-layout`；每个方案组件在真实可见的 HTML 元素上标记 `data-cover-component`，有颜色角色的组件再标记 `data-cover-color-role`；标题组件文字必须是完整文章标题。外部提交还会在 Chromium 中核对实际可见组件、构图位置、标题字号和颜色，再截图归档设计方案/HTML/PNG。门禁问题需先修正 HTML 或方案再提交，不能用标记替代实际样式兑现。
6. `jianzi_article_typeset` 和 `jianzi_cover_generate` 是见字内部模型路径；只有用户明确要求改用工作台内部 AI 时才调用，并等待任务完成。
7. 不执行公众号发布或覆盖远端资源，除非用户明确要求且项目提供了对应受控操作。
8. 排版或封面提交/生成成功后，从工具结果的 `artifactEntries` 中取出对应入口 URL，并在最终回复中提供可点击链接；异步任务在 `jianzi_job_wait` 的最终结果中也会返回入口。不能只说“已生成”而遗漏用户查看、复制或下载产物的入口。

外部 Agent 使用自己的模型完成生成；工作台负责输入约束、规范化、确定性校验、浏览器渲染和产物归档，不需要为此配置见字内部模型。

调用内部模型生成工具时，须在用户明确选择工作台模型后传入 `useWorkbenchModel: true`。该调用可能产生模型费用。
