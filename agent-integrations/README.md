# 见字内容创作工作台 · 外部 Agent 接入

通过 [DSH 插件](./dsh-workbench/README.md)、Codex、WorkBuddy 或其他 MCP 客户端，使用本机见字工作台研判热点、写文章、做图文和起草贴文。CLI 与 MCP 服务由项目 Node 运行时直接启动，不需要额外 npm MCP 依赖。

Codex 和 WorkBuddy 的完整安装与使用流程见[Agent 使用指南](../docs/agent-usage-guide.md)。

## 首次使用

Codex 可以先安装仓库外的引导插件，再从任意工作目录初始化项目：

```powershell
codex plugin marketplace add shiker1996/jianzi-editroom --ref master --sparse .agents/plugins --sparse agent-integrations/codex-marketplace/plugin
```

然后在 Codex 的 Plugins 目录中安装 `jianzi-workbench-setup`，并运行 `$jianzi-project-onboarding`。它会引导选择项目目录、克隆代码、运行项目 setup，并完成账号画像和采集源配置。Codex 插件由独立的 marketplace 包装，项目内的 CLI/MCP 仍由新项目提供。

如果项目已经克隆，则直接：

1. 在项目根目录执行平台初始化入口：Windows 用 `setup-workbench.cmd`，macOS/Linux 用 `./setup-workbench.sh`。它会按项目现有规则选择或引导安装 Node，并完成依赖和基础配置；RSSHub 等可选来源由用户决定是否安装。
2. 启动工作台：Windows 用 `start-workbench.cmd`，macOS/Linux 用 `./start-workbench.sh`。
3. 安装当前 Agent 配置：

   ```powershell
   npm run jianzi -- install --agent codex
   # 或
   npm run jianzi -- install --agent workbuddy
   # 或
   npm run jianzi -- install --agent antigravity
   # 或同时写入 Codex 与 WorkBuddy 配置
   npm run jianzi -- install --agent both
   # 或同时写入 Codex、WorkBuddy 与 Antigravity 配置
   npm run jianzi -- install --agent all
   ```

4. 运行 `npm run jianzi -- doctor --json` 检查连接。
5. Codex 信任新项目并重载 MCP；之后可用 `jianzi-project-onboarding` Skill 完成账号和采集源配置。

Antigravity 安装会生成项目级插件 `.agents/plugins/jz/`（包含 `plugin.json` 和 `mcp_config.json`，键名为 `core`/`research`/`studio`）并同步 Skills 到 `.agents/skills/`；完成后刷新插件/MCP 或新开会话以加载 `jianzi_*` 工具。

Codex、WorkBuddy、Antigravity 与 DSH 安装配置默认拆分为 3 个短命名分组 MCP 服务（避免全限定工具名超过 64 字符上限而被客户端过滤）：

- `jz_core`（`--group core`）：诊断、热点雷达、每日早报、账号画像、内容复盘、模型配置、日历与任务查询。
- `jz_research`（`--group research`）：采集器与集成配置、采集源、创作记录、研判与候选池。
- `jz_studio`（`--group studio`）：文章成稿、配图排版封面、贴文与图文卡片。

不传 `--group` 直接启动 `scripts/agent-integration/mcp-server.mjs` 时仍返回全量工具，保持向后兼容。

WorkBuddy 安装会生成项目级 `.mcp.json` 并复制 Skills 到 `.codebuddy/skills/`。不支持项目级配置的客户端，需要在其 MCP 设置中添加 `node <项目路径>/scripts/agent-integration/mcp-server.mjs`（可按需加 `--group core|research|studio`）；WorkBuddy 开放平台发行包见 `workbuddy/`。

## 常用 CLI

```powershell
npm run jianzi -- batch list --json
npm run jianzi -- radar items --mode recommend --json
npm run jianzi -- radar curate --file selection.json --json
npm run jianzi -- research prepare --batch <创作记录ID>
npm run jianzi -- batch candidates --batch <创作记录ID> --track article
npm run jianzi -- candidate get --candidate <候选ID>
npm run jianzi -- article documents --batch <创作记录ID> --candidate <候选ID> --kind final
npm run jianzi -- job wait --job <任务ID> --timeout 240
npm run jianzi -- account profile
npm run jianzi -- account update --file account-context.json
npm run jianzi -- collectors list
npm run jianzi -- sources list
npm run jianzi -- sources add --plugin feed-collector --file source.json
npm run jianzi -- sources test --id <采集源ID>
```

MCP 同时提供内部模型任务和外部 Agent 结果提交两条路径。默认 Skills 使用外部 Agent 当前会话完成打标、事件卡/研判、编辑决策、文章、排版、封面和图文生成，再通过受限 MCP 工具提交。文章文档接口负责保存；可选的本地文章审计只给出确定性提醒，不代替事实核验或审稿。排版提交必须携带结构化 tokens，工作台执行文章结构保真、公众号 HTML 规范化和确定性门禁，并通过浏览器检查规范化后计算样式是否实际使用方案；封面提交必须携带结构化视觉方案，并由浏览器检查方案组件、标题字号和色彩角色是否兑现，再截图归档；图文提交执行方案兑现、布局/内容审计、截图与归档。不要求配置见字内部模型。`*_generate`、`*_auto_research` 等内部任务工具仍保留，只有用户明确选择时才使用。外部 Agent 的模型会话和凭据不会传入工作台；采集器凭据按用户确认通过工作台配置 API 保存，并在返回值中遮蔽。

外部 Agent 的文章配图与封面阶段会检查当前会话是否实际提供图像生成/编辑工具；可用时可调用 `article-manga-illustrations` 按事实映射制作情境分镜式整页漫改，并用 HTML/SVG 保留准确文字、数据和来源，不可用时沿用原配图和封面流程。此分支不改变工作台 UI、内部模型和 CDN 上传门槛。

排版、封面和图文生成/提交成功后，MCP 与 CLI 结果会附带 `artifactEntries`，包含对应的工作台入口 URL（文章预览 `/#preview`、文章封面 `/#cover`、工具图文 `/#social-editor`、事件图文 `/#social-event`、自定义图文 `/#social-custom`）。完成任务后，Agent 应从工具结果中取出对应 URL 并在最终回复中作为可点击链接提供；异步任务的 `jianzi_job_get` / `jianzi_job_wait` 也会根据任务类型返回入口。入口用于在工作台查看、复制或下载产物，不代表已发布到公众号。

## 雷达与每日早报

使用 `jianzi_radar_items` 查询推荐、热榜、升温、事件、关注或素材。按 `more` 翻页，阅读事件事实和来源后，使用 `jianzi_radar_curated_create` 将选定事件、选题或素材交接到创作记录。该记录继续走外部 Agent 研判与文章或图文流程，无需重新采集批次。来源设置与立即采集分别使用 `jianzi_radar_sources`、`jianzi_radar_source_configure`、`jianzi_radar_source_refresh`。

`jianzi_topic_overview` 可同时读取指定创作记录的文章和图文选题池。贴文用 `jianzi_batch_candidates` 并指定 `track: "micro_post"`。按 [贴文技能](./skills/jianzi-micro-post/SKILL.md) 核验原文、保存并回读草稿。用户明确要求时才调用工作台模型审稿，发布由作者完成。

`jianzi_daily_get` 返回范围内事件与早报归档。`jianzi_daily_generate` 需指定工作台模型服务商及 2 至 12 个范围内事件，会调用工作台模型。用 `jianzi_job_wait` 等待并获取早报入口。外部 Agent 的雷达创作优先使用创作记录和现有文章、图文技能。

CLI 示例

```powershell
npm run jianzi -- radar items --mode recommend --page 0 --json
npm run jianzi -- radar sources --json
npm run jianzi -- radar curate --file selection.json --json
npm run jianzi -- daily get --preset 24h --json
```

`selection.json` 示例 `{"eventIds":["事件ID"],"title":"创作记录标题"}`。详见 `skills/jianzi-radar-discovery/SKILL.md`。

## MCP 工具

MCP 暴露 `jianzi_*` 具名工具，覆盖安装诊断、账号画像读写、采集器及采集源配置、雷达选题与交接、当前创作记录的素材标签 / 事件卡 / 统一研判阶段、热点候选、自主写作和自定义图文项目创建、编辑决策、文章文档、文章配图自动流水线/单项操作/外部生图结果保存/CDN 上传、排版/封面/图文产物提交和后台任务轮询。文章配图自动流水线由工作台统一执行，外部 Agent 须先用 `jianzi_article_visual_design` 读取或保存视觉方案，再用 `jianzi_article_images_plan` 领取 Skill 和终稿、自行规划并提交，再使用 `jianzi_article_images_run` 启动并用 `jianzi_job_wait` 等待；来源规划可从已采集报道和已启用的网络搜索槽位发现的公开页面中选择；数据卡数字须经网页正文复核，关系示意图必须以已抓取原文摘录为依据。规划支持漫画分格、无字漫画背景的漫改数据卡和受限结构的 ER 图；外部生图结果用 `jianzi_article_image_save` 保存到本地占位，工作台校验格式、大小并登记资产。CDN 上传是外部写入，只在用户明确要求时调用。自主写作项目可由 MCP 创建而不启动见字内部模型；自定义图文项目创建时保存事实基座，后续由外部 Agent 生成故事板与视觉产物。外部图文流程要求 Agent 先提交与锁定故事板对应的 designScheme，再将方案和完整 HTML 一起审计；整组审计会返回联系表图片，Agent 需查看页面剪影、主视觉和背景差异并完成视觉复核。最终提交会重新执行门禁、截图并归档。旧采集批次（batch collect / batch auto / batch ranking / 旧外部评分提交）已下线，不再暴露给外部 Agent；`jianzi_batch_create` 仅用于建立不采集来源的空白创作记录（如自主写作）。工具不提供任意 HTTP、数据库、shell、发布或删除能力。完整流程和具体工具顺序见 `skills/jianzi-topic-to-article`、`skills/jianzi-typeset-cover`、`skills/article-manga-illustrations`、`skills/jianzi-social-cards`、`skills/jianzi-micro-post`。

外部 Agent 可通过 `jianzi_integration_configuration_catalog/get/save/test` 配置采集器和又拍云图片 CDN。配置目录不包含模型、账号或任意插件配置；先读取 schema，取得用户明确提供的配置后再保存。秘密字段由工作台保存到隔离凭据存储，工具结果仅返回秘密字段是否已配置，不回显凭据。`test` 仅检查配置完整性，不验证第三方服务连通性。

客户端已连接但缺少新工具时，按[Agent 使用指南的工具列表排障](../docs/agent-usage-guide.md#dsh-工具列表过旧或缺少新工具)比较目录指纹并重载连接。仅新建对话可能继续使用旧 MCP 进程。

本机工作台只接受 loopback 连接，MCP 子进程必须运行在同一台电脑。远程 WorkBuddy Agent 无法直接访问用户电脑上的 `127.0.0.1`。

外部 Agent 可使用 jianzi_model_configuration_list、jianzi_model_configuration_create、jianzi_model_configuration_save 和 jianzi_model_connection_test 初始化工作台模型。先创建连接，再创建模型并设置默认值，按需设置 llm-stage-routing 的 fast、balanced、quality。测试会调用真实模型并可能计费。密钥由工作台凭据存储保存，工具结果不回显。
