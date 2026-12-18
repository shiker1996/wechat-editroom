# 文章封面交付当前流程契约

## 用户目标与范围

- 文章有经用户确认的终稿后，为该文章生成并归档公众号封面；封面标题必须与终稿标题一致。
- 外部 Agent 路径可以在当前会话提供图像生成/编辑工具时执行漫画风增强；该增强是可选视觉层，不改变标题、文章事实、工作台封面校验或发布状态。
- 本流程不发布公众号，也不上传封面到 CDN。

## 入口与实现

内部生成先按正文复用或补建 [文章视觉方案](../../server/features/articles/application/article-design.mjs)。[封面方案](../../server/features/articles/application/cover-design-scheme.mjs) 接收视觉方向，保留横幅布局和字号，优先使用文章配色和字体，通过封面专属校验后采用；若文章配色不合规则，回退到通过封面校验的独立配色并在 audit.normalizations 标明。生成报告保存标题和 articleDesignHash，交付检查提示设计变动。外部 Agent 须先通过 `jianzi_article_visual_design` 保存方案，提交封面时配色和字体必须与文章方案一致，再由工作台以独立封面校验审计 HTML。

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 外部 Agent 编排 | `agent-integrations/skills/jianzi-typeset-cover/SKILL.md` | 读取终稿、生成排版与封面；按图像生成工具可用性选择增强分支 |
| 漫画增强 Skill | `agent-integrations/skills/article-manga-illustrations/SKILL.md` | 使用默认人物参考图，保留原始文字、数据和完整画布 |
| MCP 工具 | `scripts/agent-integration/tools.mjs`、`agent-integrations/dsh-workbench/shared/tools.mjs` | `jianzi_cover_submit` 外部提交；`jianzi_cover_generate` 内部生成 |
| 封面业务实现 | `server/platform/http/routes/media-routes.mjs`、`server/features/articles/application/ai-visual-cover-generator.mjs` | 校验终稿、设计方案和 HTML；Chromium 渲染并归档封面产物 |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 前置检查 | `candidateId` | 检查工作台连接、版本及技能副本；读取文章 final。没有 final 时停止封面流程 | `jianzi_doctor`、`jianzi_article_documents`、`jianzi-typeset-cover` Skill |
| 设计与 HTML | final 标题、封面语义、排版 tokens | 外部 Agent 生成结构化方案和 900×383 单页 HTML，完整显示原标题 | `jianzi-typeset-cover` Skill、`jianzi_cover_submit` |
| 可选漫画增强 | 外部 Agent 当前会话的图像生成/编辑工具、默认或本次人物参考图 | 工具可用时为原创插画层生成/编辑人物图层并合成到 HTML 留白；工具不可用或调用失败时保留普通封面并继续。标题与原始封面文字不得由图像模型重绘 | `article-manga-illustrations` Skill；不进入工作台内部模型路径 |
| 提交与审计 | `candidateId`、完整 HTML、`designScheme` | 校验方案、标题、实际可见组件和布局；通过后生成并登记 HTML、PNG、方案及审计记录 | `jianzi_cover_submit`、`external-cover-visual-contract.mjs`、`html-layout-probe.mjs` |
| 查看 | 成功提交的 `artifactEntries` | 返回 `/#cover` 入口供查看、复制或下载；不代表已发布 | Agent 集成 dispatcher、工作台 artifact UI |

## 入口间差异

- 外部 Agent 在自己的当前会话中判断图像生成工具是否可用，并可用漫画增强 Skill 添加插画层；不可用时继续普通封面生成。
- `jianzi_cover_generate` 使用用户明确选择的见字内部模型路径，不自动接入外部 Agent 的漫画增强分支。
- UI、MCP/HTTP 设计校验、Chromium 渲染门禁和归档逻辑共用；工具能力检测不写入工作台配置或候选数据。

## 产物与验证

- 成功产物包括 `ai-cover.html`、`cover.png`、`external-cover-design-scheme.json` 和 `cover-ai-delivery-gate.json`；最终入口取自工具结果 `artifactEntries`。
- `jianzi_cover_submit` 返回成功只表示封面校验和归档完成，不表示公众号发布。

## 变更触点

- 外部 Agent 源技能与副本：`agent-integrations/skills/jianzi-typeset-cover/SKILL.md`、`agent-integrations/skills/article-manga-illustrations/SKILL.md`、`agent-integrations/workbuddy/skills/`、`.agents/skills/`、`.codebuddy/skills/`。
- MCP 工具映射：`scripts/agent-integration/tools.mjs`、`agent-integrations/dsh-workbench/shared/tools.mjs`。
- 封面路由和视觉校验：`server/platform/http/routes/media-routes.mjs`、`server/features/articles/application/external-cover-visual-contract.mjs`、`server/platform/browser/html-layout-probe.mjs`。
