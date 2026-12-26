# DSH 见字内容工作台 当前流程契约

## 用户目标与边界

- 用户在 DSH 面板中发起热点/选题、文章生产或排版任务；DSH Agent 借助见字 MCP 工具执行。
- DSH Agent 负责外部模型写作与 HTML 生成；见字负责保存业务记录、提供材料并执行确定性排版校验。
- 业务数据与产物保存在本机见字工作台。插件不嵌入见字网页，不在客户端直连业务 API，也不负责向公众号发布。

## 入口与集成

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| DSH 流程面板 | `agent-integrations/dsh-workbench/lib/client.js` | 使用官方 Client Slots 注册侧栏入口与整页面板；调用 DSH `uiWorkspace.startSession` 在原生会话填入未发送的任务草稿 |
| DSH MCP 客户端 | `agent-integrations/dsh-workbench/cordis.patch.yml`、`package.json` | 通过官方 `@deepseek-ai/dsh-mcp-client` 启动本包 stdio 服务，按 3 组短命名注册为 `jz_core`、`jz_research`、`jz_studio` |
| MCP 服务入口 | `agent-integrations/dsh-workbench/mcp-server.mjs` | 使用打包进插件的共用 MCP server core、工具定义、执行器与 API 客户端 |
| 见字 MCP 实现 | `scripts/agent-integration/mcp-server.mjs`、`scripts/agent-integration/tools.mjs`、`scripts/agent-integration/client.mjs` | 见字独立 MCP 服务与 DSH 包共用工具和业务 API 路径 |

## 会话中的贴文创作

六张阶段卡之外，用户在 DSH 会话中要求写贴文时，用 `jianzi_batch_candidates` 指定 `track: "micro_post"` 读取候选。选定后核验来源，保存并回读草稿。仅用户明确要求时调用工作台模型审稿。修改后重新审稿，通过后由作者复制发布。见[贴文流程](micro-post.md)。

## 阶段与门禁

| 阶段 | 输入 | 输出/状态变化 | 关键工具 |
| --- | --- | --- | --- |
| 01 准备 | 无 | 检查工作台在线、工作台模型（热点雷达后台分析必需）、RSSHub、账号画像、采集源与采集器配置；模型未配置时提示到「首次使用 → 连接模型 / 设置与扩展 → 运行与配置」配置并测试；RSSHub 未装时给出手动安装步骤，不代为安装 | `jianzi_doctor`、`jianzi_settings_summary`、`jianzi_collection_capabilities`、`jianzi_account_profile`、`jianzi_collection_sources_*`、`jianzi_collector_configuration_*` |
| 02 发现与选题 | 选题方向或补充要求、可选创作记录 ID | 未指定记录时查询雷达推荐与事实卡，等待用户选择后创建创作记录。指定记录时沿用已有创作记录研判流程 | `jianzi_radar_items`、`jianzi_radar_curated_create`、`jianzi_batch_events`、`jianzi_research_stage_prepare/submit` |
| 03 文章生产 | 用户选定的候选与补充要求 | 如有必要先加入文章候选；抓取来源、读取账号和材料，确认编辑角度，保存并回读文章草稿 | `jianzi_candidate_add`、`jianzi_candidate_source_fetch`、`jianzi_candidate_get`、`jianzi_article_document_save` |
| 04 排版交付 | 用户确认的文章终稿 | 生成 HTML 并提交确定性排版，生成封面；当前会话提供图像生成/编辑工具时，可调用漫画增强 Skill 处理适合的原创插画层并保留文字/数据；否则按原图流程完成。返回排版与封面入口，不发布 | `jianzi_article_documents`、`jianzi_article_typeset_submit`、`jianzi_cover_submit`、`article-manga-illustrations` Skill（可选） |
| 05 图文 | 可选创作记录/候选与补充要求 | 从图文榜单选工具或事件候选；抓取关联原文，repository 类型先核验 GitHub 仓库事实，读取门禁并补齐故事板；外部 Agent 与工作台内部故事板生成共用 10 种内容块的字段格式、建议长度和事实要求；用户确认故事板后，展示并保存视觉范式选择，再生成并提交图文产物 | `jianzi_batch_social_ranking`、`jianzi_candidate_add`、`jianzi_candidate_source_fetch`、`jianzi_candidate_repository_inspect`、`jianzi_card_editorial_*`、`jianzi_card_visual_paradigms`、`jianzi_card_visual_paradigm_select`、`jianzi_card_lock`、`jianzi_card_visual_submit` |
| 06 内容反哺 | 必须有本轮上传的公众号导出表格 | 无附件时请用户上传并停止，不读取本地反馈/策略或现有草案；有附件时导入、匹配并关联该创作记录的本地正文/图文文案，再刷新快照；关联失败时停下说明，不生成旧数据草案 | `jianzi_content_feedback_import`、`jianzi_content_feedback_adjustment_generate` |

内容块说明的内部提示源为 `server/features/social-cards/prompts/content-block-types.md`；外部 Agent 通过 `agent-integrations/skills/jianzi-social-cards/references/content-block-types.md` 读取同一份规范，WorkBuddy 分发副本位于 `agent-integrations/workbuddy/skills/jianzi-social-cards/references/content-block-types.md`。

文章生产阶段仅保存 `draft`。用户确认已经生成的文章之后，Agent 才能保存 `final`；排版阶段检查到没有用户确认的终稿时必须停止。排版内部生成和外部 Agent 提交共用 `magazine-design-advisor` 的 `schema_version: 1` tokens 结构及 `validateTypesetDesignScheme` 校验；外部路径在结构校验后还会规范化 HTML，并通过 Chromium 核对计算样式是否实际使用方案色彩、字号、行高和间距。封面内部生成和外部提交共用封面方案核心（`schemaVersion: 1`、`semantic`、`designScheme.visualDirection/tokens/spec`）及同一主题、对比度、组件、布局骨架和标题校验；外部路径再通过 Chromium 核对方案标记组件实际可见、位置/字号/色彩兑现后截图归档。封面与排版各自保留专属方案结构。上述用户确认由 DSH 会话中的交互完成。

面板只负责生成阶段任务草稿并调用 `uiWorkspace.startSession`；具体流程由项目技能 `jianzi-workbench-setup`、`jianzi-topic-to-article`、`jianzi-typeset-cover`、`article-manga-illustrations`（排版交付的可选分支）、`jianzi-social-cards` 定义。漫画增强依据当前 DSH 会话实际可用工具分流，不按模型名称推断；工具缺失或调用失败时沿用原流程，不切换到见字内部模型。

## 数据流与实现边界

面板按钮只负责生成任务提示并打开 DSH 原生会话。用户检查并发送草稿后，DSH Agent 使用 `mcp__jz_<分组>__jianzi_*`（`core` / `research` / `studio`）工具调用对应 MCP 服务（短前缀确保全限定工具名不超过 64 字符）。官方 MCP client 管理三个分组 stdio 子进程并将发现的工具注册给 DSH；本地 MCP 服务调用共用的 `executeJianziTool` 和 `JianziApiClient`，默认访问 `http://127.0.0.1:4317`（可由 `JIANZI_WORKBENCH_URL` 覆盖）。

DSH Agent 每次业务工具调用前检查工作台 `appVersion` 是否不低于已安装插件/MCP 包版本；版本不足或旧项目不支持该字段时返回 `WORKBENCH_VERSION_MISMATCH`，阻止业务读写，并指导用户在项目目录 `git pull`、按升级说明更新/构建、重启工作台和 MCP。状态卡会显示版本号及更新步骤，并隐藏“准备启动任务”，避免把代码过旧误报为服务未连接。当工作台服务未运行时，DSH Agent 可调用 `jianzi_workbench_start`；DSH 面板状态卡的「准备启动任务」按钮会把启动提示词放入 DSH 原生会话，由 Agent 在用户发送后调用该 MCP 工具。提示词要求 Agent 从当前会话选中的 DSH 工作空间取得本机绝对路径并作为 `projectRoot` 传入，用户不必在面板重复输入；若 Agent 无法获取工作空间路径，应先询问用户，不得把 DSH profile/插件目录当作项目路径。工具复用 `scripts/runtime/start-workbench.ps1` 或 `.sh`，无浏览器启动，并异步轮询 `/api/overview`；就绪接口返回有效 JSON 后立即执行核心健康检查和 `workspaceId` 指纹比对，最长等待 90 秒。DSH MCP 单次工具调用 timeout 为 120 秒。端口被占用、环境错误或 90 秒内未就绪时，Agent 应报告具体原因并停止重试；发现指纹不匹配或服务版本不支持指纹时，不得继续业务读写。

「检查环境」任务先检查当前工作空间是否为有效见字项目。若目录不存在或缺少启动入口，启动工具不会尝试安装；Agent 会先说明需要克隆项目，并征求是否克隆到空目录的确认。克隆后按项目向导逐项配置，不自动安装 RSSHub 或覆盖现有文件。

完整的启动恢复契约见[外部 Agent 工作台生命周期](external-agent-workbench-lifecycle.md)。

面板自身不直接调用 MCP 工具。它通过 Host 插件注册的只读路由读取同一套实现的数据：当前面板使用 `/jianzi/status`（`jianzi_doctor`）、`/jianzi/calendar`（`jianzi_calendar_list`）、`/jianzi/radar/items`（`jianzi_radar_items`，热点雷达只读预览）与 `/jianzi/radar/queue`（`jianzi_radar_queue`，雷达分析队列提示）；`/jianzi/batches`、`/jianzi/candidates`、`/jianzi/social-ranking`、`/jianzi/jobs` 为保留的只读兼容路由，面板不再展示「选题与执行」区，也不再加载最近创作记录、候选、产物或任务列表。面板只保留重点信息：顶部状态卡、热点雷达（状态卡下方、阶段卡片上方）、六个阶段任务卡片和内容日历；阶段 03/04/05 不再从面板携带候选或记录 ID；若任务草稿中未指定，Agent 必须先列出可用候选/已确认终稿并让用户选择。面板「热点雷达」区按 `recommend / hot / rising / events` 读取雷达，展示事件卡结论（无卡时素材标题）、分类、主体、创作价值与热度；支持逐条勾选或按当前榜单顺序选前 5 / 10 / 15 个事件，点击「用所选事件准备创作记录」仅通过 `uiWorkspace.startSession` 准备 DSH 草稿，发送后由 Agent 调用 `jianzi_radar_curated_create`，面板自身不写雷达或创作记录。需要执行启动时，面板通过 `uiWorkspace.startSession` 准备 DSH 原生会话草稿，由 Agent 调用 `jianzi_workbench_start`。日历 Host 路由根据 MCP 返回的文章文档 ID 或图文产物 ID，附加由实际 `client.baseUrl` 生成的只读预览链接；文章链接访问 `/api/documents/{id}/content`，图文链接访问 `/api/artifacts/{id}/preview`，日历里的文章/图文预览仍在 DSH 面板内以抽屉展示。快捷操作只准备任务草稿，不直接写入业务数据。

DSH Agent 可通过只读 MCP 工具 `jianzi_calendar_list` 查询 `/api/calendar` 的内容日历条目，按 `month`（`YYYY-MM`）可选过滤；结果包含终稿文章、已交付图文和写作计划。

MCP 工具定义与执行器以 `scripts/agent-integration/tools.mjs` 和 `scripts/agent-integration/client.mjs` 为源；插件打包前由 `agent-integrations/dsh-workbench/build.mjs` 复制到 `shared/`。当前路径使用 DSH 官方 `uiWorkspace` 与 Client Slots，不依赖 `desktopWorkbenches`，客户端插件也不会直接请求见字 API。

仓库型工具图文使用 `jianzi_candidate_repository_inspect` 调用既有 `POST /api/candidates/:id/repository/inspect`；服务端从候选的主 URL、关联 hotspot/material/source 解析所有唯一 GitHub 仓库根地址，逐一核验后聚合保存为一份仓库事实基座（`data.repositories[]`、`repositoryCount`、`sourceUrls`）及清单产物；任一仓库核验失败则整次刷新失败，不用部分结果通过门禁。故事板与配套文案必须看到全部已核验仓库，门禁要求所有候选仓库均已覆盖且各自具备能力、许可、成熟度与安装入口或已披露的安装限制。该调用必须发生在故事板生成/更新前。手动“添加仓库图文”可粘贴多个 GitHub 仓库地址（逗号、空格或分号分隔）创建聚合候选。事件型图文使用事件事实卡，自定义图文使用自定义事实基座，不执行仓库核验。

## 打包与交付

- 插件目录：`agent-integrations/dsh-workbench/`；插件清单图标复用 `build/brand-seal.svg`（exe 图标的矢量源）；普通用户在 DSH 插件管理器中输入 npm 包名 `jianzi-content-workbench` 安装；开发者可用统一 release 命令或单独 `npm pack` 生成 `.tgz` 本地调试。
- DSH 运行依赖官方 `@deepseek-ai/dsh-mcp-client`，Cordis patch 配置 stdio 服务入口。工具不可用时先检查按需加载与目录指纹。目录过旧时核对已安装插件，待运行任务结束后重启 DSH，再调用 `jianzi_doctor` 验证。具体步骤见 [Agent 使用指南](../agent-usage-guide.md#dsh-工具列表过旧或缺少新工具)。
- MCP 服务入口路径在 patch 中按 profile 定位（当前写死 `profiles/desktop`，与 DeepSeek Harness 桌面端的活动 profile 一致）；在其他 profile 安装时需同步修改该路径。
- 统一发布打包命令：`npm run release`；tag 构建先把版本戳记到项目和插件清单，再构建桌面端与独立 DSH `.tgz`，并为全部产物生成校验和。只调试插件时运行 `npm run build --prefix agent-integrations/dsh-workbench` 和 `node scripts/release/pack-dsh-plugin.mjs ./dist`。
- 数字版本 tag 同时触发 GitHub Release 和 DSH npm 发布，二者使用相同 tag 版本；旧式 `dsh-plugin-v<版本>` 标签仍兼容。
- 当前交付状态：`jianzi-content-workbench` 已发布到 npm，普通用户可在官方 DeepSeek Harness 插件管理器中直接输入包名安装；DSH 插件索引尚未单独发布。npm 发布工作流见插件 README；官方索引可按 [插件索引说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)单独生成和托管。
