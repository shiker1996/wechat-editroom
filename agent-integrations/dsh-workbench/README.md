# 见字 DSH 内容工作台

把本机见字内容创作工作台接入[官方 DeepSeek Harness 桌面应用](https://github.com/deepseek-ai/deepseek-harness)。从热点雷达发现选题，用六张阶段卡准备文章和图文任务，或在会话里选择贴文候选、起草微头条。面板只准备任务草稿，发送后才由 DSH Agent 执行。创作记录保存在本机。

**写作使用当前 DSH 会话模型。** 热点雷达后台分析、雷达选题拆解、每日早报生成和贴文审稿工具使用工作台模型。

![见字内容工作台在 DeepSeek Harness 中的产品截图](./assets/dsh-workbench-overview.jpg)

## 安装和开始使用

1. 打开官方 DeepSeek Harness 桌面应用的「插件 → 添加插件」。
2. 输入 `jianzi-content-workbench` 并安装。
3. 在已安装插件中启用见字内容工作台；若提示重启，按提示重启或重新加载。
4. 打开见字项目作为 DSH 当前会话的工作空间，并确认见字服务在本机运行。
5. 如果要用热点雷达或每日早报生成，先在见字工作台配置并测试工作台模型：打开「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」，添加模型供应商与模型、填入 API Key、测试连接并设为默认。外部 DSH 写作用当前会话模型，但热点雷达后台分析不会使用 DSH 会话模型。
6. 打开「见字内容工作台」，选择阶段和创作记录（选题研判也可以直接从热点雷达开始），检查自动准备的会话草稿后发送。

未连接时，可从状态卡准备启动任务。启动操作需要当前 DSH 会话能识别所选工作空间的本机绝对路径；如果项目目录尚不存在，请先通过检查环境流程确认初始化方案。启动不会自动克隆项目或安装 RSSHub。

## 在 DSH 会话中写贴文

贴文通过原生会话发起，无需在六张阶段卡里找贴文按钮。可以直接发送以下请求。

> 列出这条创作记录的贴文候选，显示候选 ID、角度和风险，等我选定。然后抓取原文，核对事实，起草一条微头条，保存并回读草稿和来源。先不要调用工作台模型审稿。

如果没有贴文候选，先在见字「选题总览 → 贴文选题池」检查当前记录，或在突发专题分流时选择贴文。需要审稿时，明确要求调用工作台模型，这会消耗模型额度。修改后需重新审稿。通过后到「贴文创作 → 贴文编辑」复制文案，自行发布。

**常见问题**

- **需要单独配置见字模型吗？** 写文章、排版、封面与图文用当前 DSH 会话模型，不需要把会话凭据写入见字；但**热点雷达后台打标、事实卡、事件关系与价值分析，以及雷达选题拆解、每日早报生成需要工作台模型**。使用雷达前请在工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」配置并测试；未配置时分析队列会报「模型服务尚未就绪」，雷达不会生成事件卡和推荐。连接后可调用 `jianzi_doctor` 或 `jianzi_settings_summary` 查看 `modelReadiness.hotspotRadar.ready`。
- **按钮会直接执行任务吗？** 不会。按钮只生成草稿，检查后由你发送。
- **安装时需要找插件市场吗？** 不需要。在「添加插件」中直接输入 npm 包名 `jianzi-content-workbench`。

更多连接与客户端设置见[Agent 接入指南](../../docs/agent-usage-guide.md)。

## 六段流程

> 说明：下方产品截图拍摄于旧版面板（含已移除的「选题与执行」区，且使用了旧称「批次」）；当前面板只保留状态卡、热点雷达、六阶段与内容日历，文案统一为「创作记录」，截图将在下一次发版前重拍。

| 阶段 | 面板动作 | 对应技能 / 门禁 |
| --- | --- | --- |
| 01 准备 | 检查环境 | `jianzi-workbench-setup`：工作台在线、RSSHub、账号画像、采集源；RSSHub 未装时给出手动步骤 |
| 02 发现 | 准备选题研判 | `jianzi-radar-discovery` 与 `jianzi-topic-to-article`：查询雷达并等待用户选择，或沿用已有创作记录的研判流程 |
| 03 写作 | 准备文章草稿 | 同技能文章阶段：抓原文、确认角度、保存 draft；不保存 final |
| 04 交付 | 准备排版交付 | `jianzi-typeset-cover`：只接受已确认终稿，生成 HTML 排版与封面，返回两个入口；当前会话有图像生成/编辑工具时，可选加载 `article-manga-illustrations` 增强原创插画层并保留文字/数据，否则沿用原流程 |
| 05 图文 | 准备图文 | `jianzi-social-cards`：工具/事件候选、故事板、锁定、视觉提交 |
| 06 复盘 | 上传导出表格后生成反馈草案 | 先检查附件；没有表格就请用户上传并停止。收到表格后用内容反馈 MCP 导入、匹配并关联本地正文，再刷新快照；关联未完成时不生成草案。草案必须由用户明确确认后才应用 |

面板只保留重点信息：顶部状态卡、热点雷达、六个阶段任务卡片和内容日历。原「选题与执行」区（最近创作记录、文章/图文选题、执行任务与快捷成稿）已移除；阶段 03 / 04 / 05 若未在任务草稿中指定候选或创作记录，Agent 会先列出可用项并停下来等你选择。任务以未发送草稿的形式进入原生会话，用户检查后按发送才执行。工作台未连接时，状态卡会提供「准备启动任务」按钮；提示词要求 Agent 使用当前 DSH 会话选中的工作空间绝对路径作为 `projectRoot`，调用 `jianzi_workbench_start` 启动，并等待服务就绪和项目指纹校验。若本机没有有效项目目录，检查提示会先询问是否克隆到空目录，确认后才初始化；启动工具本身不会克隆或安装项目。

首页的六个阶段任务都带有统一的下一步约定：结果完成后只推荐一个具体动作，并给出可直接回复的候选 ID、确认语或预览入口。存在用户选择/确认门禁时会停下来等回复；不以泛泛的「还需要什么帮助吗」结束。

## 面板内热点雷达

面板在状态卡下方、阶段卡片上方内置「热点雷达」只读预览，直接读取见字工作台当前数据：

- 四个口径：为我推荐 / 热榜 / 升温最快 / 事件全景（`GET /jianzi/radar/items?mode=recommend|hot|rising|events&page=0`，Host 路由转调 `jianzi_radar_items`）。
- 每条展示事件卡结论（无卡时素材标题）、分类 / 素材数 / 主体、创作价值与热度；列表滚动展示当前页最多 50 个事件。
- 可勾选事件，或用「选前 5 / 选前 10 / 选前 15」按当前榜单顺序快捷选择；「用所选事件准备创作记录」只把任务草稿写入 DSH 原生会话，发送后由 Agent 调用 `jianzi_radar_curated_create` 创建创作记录，面板本身不写数据。
- AI 分析队列运行时通过 `GET /jianzi/radar/queue`（`jianzi_radar_queue`）显示提示；读取失败可刷新，或到见字工作台雷达页查看。
- 新增的 `/jianzi/radar/items`、`/jianzi/radar/queue` Host 路由需要重新构建/安装插件并重启 DSH 后才会加载。

## 实现

- `lib/client.js`：官方 Client Slots（`sidebar.panellist` + `main`）注册侧栏入口和整页面板；点击按钮调用 `uiWorkspace.startSession` 写入任务草稿。
- `cordis.patch.yml`：用官方 `@deepseek-ai/dsh-mcp-client` 以 stdio 启动包内 `mcp-server.mjs`，按 3 个短命名分组服务注册：`jz_core`（`--group core`）、`jz_research`（`--group research`）、`jz_studio`（`--group studio`），DSH 暴露 `mcp__jz_<分组>__jianzi_*` 工具（避免全限定工具名超过 64 字符上限）；不传 `--group` 时仍暴露全量工具。
- `mcp-server.mjs` + `shared/`：复用 `scripts/agent-integration/` 的工具定义、执行器与本机 API 客户端，默认 `http://127.0.0.1:4317`（`JIANZI_WORKBENCH_URL` 可覆盖）。
- DSH 中调用 `jianzi_workbench_start` 可启动已停止的本机项目并等待健康检查；通过 `projectRoot` 参数或 MCP 进程环境变量 `JIANZI_PROJECT_ROOT` 指定源码项目绝对路径。启动器复用项目内官方启动脚本，不会打开浏览器，并并行轮询就绪接口；服务有效响应后立即核对健康信息与项目指纹，避免启动器进程未退出造成误报。启动最多等待 90 秒，DSH MCP 单次调用上限为 120 秒。
- DSH 插件/MCP 版本高于本地项目时，工具会停止业务调用并提示在项目根目录 `git pull`，按项目升级说明更新依赖并重建，再重启工作台和 MCP；工作台状态卡也会展示本地版本、所需版本和修复步骤。
- `@deepseek-ai/dsh-mcp-client` 使用无版本限制的 peer 声明，DSH 升级不会仅因版本范围禁用本插件。若 MCP 工具不可用或出现 client 启动、传输、握手、协议错误，Agent 会停止业务操作并建议更新 DSH 与插件、重启后重试一次；仍失败时，请附 DSH、插件、client 版本和脱敏错误日志提交到[项目 GitHub Issues](https://github.com/shiker1996/jianzi-editroom/issues)。不要附 token、密钥或文章/用户隐私。
- 面板文案不硬编码 MCP 工具名，也不复述流程细节；流程以项目技能为准，改流程只改技能。

## 面板读取的数据

面板不能调用 MCP 工具（那些注册在 Host 的模型工具表里）。读取能力由 Host 插件用同一套实现提供：

- `GET /jianzi/status` → `jianzi_doctor`（工作台连通、RSSHub、GitHub 状态）
- `GET /jianzi/radar/items?mode=...&page=0` → `jianzi_radar_items`（面板热点雷达只读预览）
- 以下为保留的只读兼容路由，当前面板不再加载：`GET /jianzi/batches?limit=8` → `jianzi_batches_list`
- `GET /jianzi/radar/queue` → `jianzi_radar_queue`（面板雷达分析队列提示）
- `GET /jianzi/candidates?batch=<id>&track=article` → `jianzi_batch_candidates`（缺 batch 返回 400；`track=social_cards` 读取图文候选，`track=micro_post` 读取贴文候选）
- `GET /jianzi/social-ranking?batch=<id>` → `jianzi_batch_social_ranking`（图文选题、G_social、素材类型）
- `GET /jianzi/jobs?batch=<id>&limit=8` → `/api/jobs`（后台任务执行情况）
- `GET /jianzi/calendar?month=YYYY-MM` → `jianzi_calendar_list`（内容日历：文章、已交付图文与写作计划）

DSH Agent 还可直接通过 MCP 工具 `jianzi_calendar_list` 读取内容日历，包含终稿文章、已交付图文和写作计划；可传 `month`（`YYYY-MM`）筛选月份。它复用见字现有 `/api/calendar` 查询，不修改日历。

内容反哺也通过首页「06 / 复盘」卡片和同一套 MCP 工具提供。点击卡片后，Agent 必须先检查本轮附件：没有公众号导出表格时，请用户上传并停止，不读取本地反馈、策略或已有草案，也不生成草案。收到表格后，导入工具会自动索引文章、匹配指标，并把本创作记录已确认的文章匹配关联到本地正文/图文文案，再刷新反馈快照/策略；工具结果会报告关联数、缺少本地文件数和失败数。关联未完成时，先处理结果中指出的问题，不用旧快照生成草案。用户请求生成草案时，Agent 在同一轮继续调用草案生成工具，不用用户再提示“下一步”。导入与 AI 草案生成保持分开，避免单次 MCP 调用超时。也可单独导入，工具会返回结构化 `next_action`。支持 CSV/TSV、旧版 XLS 原始文件，或 Agent 从附件完整提取的 CSV/TSV 文本；不支持 XLSX 二进制。文章指标表必须包含内容标题、发表日期、阅读人数、分享人数、阅读后关注人数等导入所需列。草案只保持待确认；应用工具才会写本地账号配置、标题技能或 Prompt。

Host 插件（`dsh/index.mjs`）通过官方 `ctx.webServer.register` 注册读取路由，供面板同源 `fetch` 使用；项目启动则通过 DSH 原生会话提示词调用 MCP 工具，不经过 Host 请求响应解析。提示词要求 Agent 从当前会话工作空间取得绝对路径并传给工具；MCP 子进程自身运行在 DSH profile 目录，不能用它的当前目录推断项目路径。

面板最下方是「内容日历」：按月展示文章、图文与写作计划，按日期分组并统计数量，可用 ‹ › 切换月份。

## 与见字工作台的边界

DSH 面板聚焦「展示与准备任务」：只保留状态卡、热点雷达、六个阶段任务与内容日历，在面板内只读展示热点雷达并准备创作记录草稿，不在面板内直接写数据。原「选题与执行」不再展示，也不再加载最近创作记录、候选、产物或任务列表（`/jianzi/batches`、`/jianzi/candidates`、`/jianzi/social-ranking`、`/jianzi/jobs` 仅保留为只读兼容路由）；需要处理具体记录/候选时，可在发送前的 DSH 原生任务草稿里补充 ID 或要求，或直接让 Agent 先列出可用项再选择。见字工作台的「创作管理」已合并展示创作记录与新版每日早报（按时间倒序）；「每日早报」页负责早报生成与归档；「热点档案」只保留采集来源热点；每日早报也可通过 MCP 的 `jianzi_daily_get` / `jianzi_daily_generate` 工具处理。

## 开发者本地构建

从仓库根目录运行：

```sh
npm run release
```

统一发布目录 `dist/` 会包含源码 ZIP、单独的 DSH 插件 `.tgz` 和校验和；Release workflow 会将 tag 作为版本号，同时戳记项目与插件包。只调试插件包时，可运行 `npm run build --prefix agent-integrations/dsh-workbench`，再从仓库根目录执行 `node scripts/release/pack-dsh-plugin.mjs ./dist`。

本地 `.tgz` 安装适用于开发和调试；普通用户直接在插件管理器中输入 npm 包名即可。DSH 插件索引是另一种分发方式，目前未单独发布。详见官方[插件打包与发布说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md)及[插件索引说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)。

MCP 服务入口路径在 patch 中按 profile 写死（当前 `profiles/desktop`）；在其他 profile 安装时需要同步修改。

## npm 正式发布

推送数字版本 tag（如 `1.0.7`）会同时触发 GitHub Release 打包和 DSH npm 发布。npm 工作流从 tag 提取版本，在临时工作区戳记项目与插件包版本，并查询 npm registry；如果该版本已发布，CI 会失败。旧式 `dsh-plugin-v<版本>` 标签仍可单独触发插件发布。无需手动修改项目或插件 `package.json` 的版本，也不要用普通 CI 提交触发发布。

首次版本已发布到 npm Registry，GitHub Actions 已配置 **Trusted Publisher**：用户 `shiker1996`、仓库 `wechat-editroom`、工作流文件名 `publish-dsh-plugin.yml`，并允许直接发布。后续推送匹配包版本的标签时，工作流会通过 OIDC 发布，无需长期 npm 发布令牌。


### 工具目录与版本检查

DSH 通过 `mcp-server.mjs` 读取 `shared/tools.mjs`。修改根目录
`scripts/agent-integration/tools.mjs` 后执行本目录的 `npm run build`，
并提交生成的 shared 文件。发布打包也会在临时目录重新构建。
`jianzi_doctor` 的 `toolCatalog` 返回工具数量、目录指纹及审核工具是否存在。
连接成功和版本相同并不能单独证明工具目录一致。

若缺少雷达等新工具，先检查 DSH 是否需要通过 `mcp__jz_<分组>__load_tools` 按需加载（如 `core`、`research`、`studio`）。随后比较项目根目录运行 `node scripts/agent-integration/cli.mjs doctor --json` 与 DSH 中 `jianzi_doctor` 返回的目录数量和 SHA-256。

目录不一致时，确认安装的插件包含最新构建的 `shared/tools.mjs`。开发版先执行 `npm run build --prefix agent-integrations/dsh-workbench`，再打包安装；发布版安装包含所需工具的新版本。同版本 npm 包无法原地更新。

若磁盘上的插件目录已更新，先等待 DSH 正在运行的任务结束并保存草稿，再完全退出并重启 DSH。新开会话调用 `jianzi_doctor` 核对指纹。仅新建对话可能复用旧 MCP 进程。Skill 副本过旧时调用 `jianzi_skills_sync`，再新开会话。完整排障步骤见[Agent 使用指南](../../docs/agent-usage-guide.md#dsh-工具列表过旧或缺少新工具)。
