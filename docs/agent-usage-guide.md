# 用 DSH、Codex、WorkBuddy 和其他 MCP Agent 操作见字内容创作工作台

<p align="center"><img src="./agent-guide-banner.svg" alt="让常用的 Agent 通过 MCP 操作见字工作台" width="100%"></p>

用你熟悉的 Agent 操作见字：DSH 用户先安装插件，Codex 和 WorkBuddy 用户按下方步骤连接项目。文章、图文和贴文草稿可由当前会话模型创作。账号画像、采集源和草稿保存在本机。热点雷达后台分析、每日早报生成和贴文审稿工具使用工作台模型。

| 你正在使用 | 快速入口 | 需要准备 |
|---|---|---|
| DeepSeek Harness 桌面端 | 安装插件包 `jianzi-content-workbench`，然后看下方 DSH 步骤 | DSH 与见字项目在同一台电脑；会话工作空间打开见字项目 |
| Codex | 从空目录安装，按 Codex 步骤添加项目级 MCP 与 Skills | 本机终端和 Git；引导流程会检查 Node.js |
| WorkBuddy | 连接已有项目，按 WorkBuddy 步骤安装 MCP | 能访问本机项目和 `127.0.0.1`；安装向导会检查 Node.js |
| 其他 MCP Agent | 参照手动连接与 MCP 工具说明 | 支持本机 `stdio` MCP |

> 不确定用哪种方式？桌面版见字不需要单独安装 Node.js；Agent 接入的是本机源码项目。先选上表中的客户端，再按对应步骤操作。

> 类别：使用指南  
> 状态：已实施  
> 适用于：Codex、WorkBuddy、DeepSeek Harness、Kimi 等可运行本机 MCP `stdio` 服务的 Agent 客户端；Windows 示例使用 PowerShell

本文按客户端分别说明安装和连接方法，并带你配置工作台模型（热点雷达后台分析与每日早报生成需要）、账号画像、采集源，再通过自然语言完成雷达选题、研判、文章、排版、封面、图文和贴文流程。

## 1. 先理解三个组成部分

| 组成 | 用途 |
|---|---|
| Codex 项目引导插件 | 在项目尚未安装时，指导 Codex 选择目录、克隆代码、运行安装向导，并初始化账号画像和采集源。它是 Codex 专用入口。 |
| 项目级 MCP 与 Skills | 安装在见字项目内。各客户端共用业务工具与流程规则；Codex、WorkBuddy 有安装预设，其他支持本机 MCP 的客户端可手动连接。 |
| 见字工作台内部模型 | 使用热点雷达、雷达选题拆解、每日早报生成或见字内部 AI 时需要；外部 Agent 的研判、写稿、排版、封面与图文生成使用当前会话模型。 |

外部 Agent 使用当前会话模型完成研判、写作和生成。MCP 的校验职责按产物类型区分：文章保存接口负责保存文档；`jianzi_article_local_audit` 可选地提醒 Markdown 结构、长度和标题风险，不替代事实核验或审稿，也不会因这些提醒阻止保存。排版、封面和图文提交则由工作台执行各自的结构/内容门禁；图文生成可使用浏览器审计，提交后截图并归档。因此只做外部 Agent 的研判、写稿、排版、封面与图文生成时，不要求配置见字内部模型；但**热点雷达后台打标、事实卡、事件关系和价值分析，以及雷达选题拆解、每日早报生成需要工作台模型**（见[热点雷达与每日早报](#热点雷达与每日早报)）。账号画像、采集源配置和创作记录数据仍由工作台保存和管理。

### 外部 Agent 的流程续接

见字 MCP 初始化时会提供通用流程指引；Codex、WorkBuddy 安装的 Skills 也包含相同规则。Agent 应把 `next_action`、`next_step`、任务状态和待确认草案等结果作为下一步依据：用户明确要求完成整条流程且后续动作不越过选择/确认门禁时，继续调用后续工具；需要用户选择、审阅、确认或补充输入时，停在门禁并具体指出要操作的对象与 ID。每轮回复应给出一个和当前状态相符的下一步，例如“请从候选 12/15 中选一个”或“请审阅草稿 42 后确认”，不要只报告中间结果或用泛化的“还需要什么吗”。

MCP `instructions` 是宿主可选采用的提示；其他 MCP 客户端可能不把它传给模型。Codex/WorkBuddy 项目 Skills 是对应客户端的补充规则；手动接入且不加载 Skills 的客户端仍需在 Agent 的自定义指令中加入上述续接约定。

### DeepSeek Harness 桌面端：在原生面板中使用见字 MCP

官方 DeepSeek Harness 桌面应用（[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)）可安装见字内容工作台插件。插件在 DSH 面板展示热点雷达、六张阶段卡和内容日历。贴文直接在会话中发起，详见第 6.5 节。按钮只把任务草稿放入原生会话，用户发送后，DSH Agent 通过插件附带的 `jianzi_*` MCP 工具操作见字本机服务。面板不会嵌入见字网页；写作和内容生成使用当前 DSH 会话模型，但热点雷达后台分析与每日早报生成使用工作台模型，首次使用雷达前需要配置并测试（见下节）。

操作时，DSH 当前会话需打开见字项目目录，见字工作台服务也需在同一台电脑运行。项目级 Skills 提供具体流程规则；MCP 提供业务读写、健康检查和产物查询。未连接时可从面板准备启动任务；若需从空目录初始化项目，使用「检查环境」流程，Agent 必须先说明并征求克隆确认，不覆盖已有文件，也不会擅自安装 RSSHub。

安装时，在 DSH 桌面应用的「插件 → 添加插件」中输入 `jianzi-content-workbench` 并安装，然后在已安装插件中启用。npm 包已发布；DSH 插件索引尚未单独发布，添加插件时无需搜索索引。[官方插件发布说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md)与[插件索引说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)介绍了包安装与索引分发。若已连接但缺少雷达等新工具，先按[工具列表排障](#dsh-工具列表过旧或缺少新工具)核对目录与重启步骤。

见字 DSH 工作流、面板能力和开发者本地打包方法见[当前流程契约](workflows/dsh-content-workbench.md)与[插件 README](../agent-integrations/dsh-workbench/README.md)。

## 热点雷达与每日早报

热点雷达后台打标、事实卡、事件关系和价值分析使用**工作台模型**；雷达选题拆解、每日早报生成也需要工作台模型。外部 Agent 的研判、写稿、排版、封面与图文生成仍使用当前会话模型。**通过外部 Agent 安装项目并打算使用热点雷达时，必须检查并询问用户是否配置工作台模型**，这不是可跳过项：

- **检查**：连接 MCP 后调用 `jianzi_settings_summary` 或 `jianzi_doctor`，查看 `modelReadiness.hotspotRadar.ready`。`ready=true` 仅表示默认供应商已配置且启用，仍应让用户在工作台测试连接。
- **未配置时**：Agent 应明确说明两条路线的区别——写作用当前会话模型，热点雷达后台分析、雷达选题拆解、每日早报生成用工作台模型；然后询问是否现在配置，引导用户自己打开工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」，添加供应商与模型、填入 API Key、测试连接并设为默认。不要让用户在对话中发送 API Key，也不要编辑 `.env` 或 `config.local.json` 的密钥字段。用户明确暂缓时，说明热点雷达分析队列会报「模型服务尚未就绪」、不会生成事件卡和推荐，不要声称雷达已可用。
- **后台分析失败时**：调用 `jianzi_radar_queue` 或查看工作台「任务日志」。若错误为「模型服务尚未就绪」，先按上一步引导配置，再重新采集来源或刷新雷达触发分析，不要反复刷新等待。

先加载 `jianzi-radar-discovery`，用 `jianzi_radar_items` 获取事件及来源。用户选定后调用 `jianzi_radar_curated_create`，再按文章或图文技能继续外部研判。`jianzi_daily_get` 可读取早报范围和归档，`jianzi_daily_generate` 使用指定的工作台模型，需要 2 至 12 个事件。详情见[雷达外部 Agent 流程](workflows/external-agent-radar.md)。

## 2. Codex：从空目录安装

### 2.1 准备 Codex 引导插件

在终端添加项目提供的 Codex 插件市场：

```powershell
codex plugin marketplace add shiker1996/jianzi-editroom --ref master --sparse .agents/plugins --sparse agent-integrations/codex-marketplace/plugin
```

这里需要同时检出市场清单目录和插件目录；`--sparse` 是仓库内的检出路径，市场清单固定放在 `.agents/plugins/marketplace.json`。

然后在 Codex 的 Plugins 目录中找到并安装 `jianzi-workbench-setup`。Codex 官方说明支持通过 `codex plugin marketplace add` 添加带 Git ref 和 sparse 路径的插件市场，插件本身通过 Plugins 目录安装。[Codex 插件市场说明](https://developers.openai.com/plugins/build/plugins)

如果目录中没有显示插件，也可以在支持该命令的 Codex CLI 中安装并检查状态。

```powershell
codex plugin marketplace upgrade jianzi-workbench
codex plugin add jianzi-workbench-setup@jianzi-workbench
codex plugin list --json
```

首次添加市场后无需先执行 `upgrade`。如果旧版 CLI 不支持 `plugin add`，请更新 Codex 后再从 Plugins 目录安装。安装后重新打开 Codex 会话，输入 `$jianzi-project-onboarding` 检查引导 Skill 是否可用。

安装后，新开一个 Codex 对话并提出类似请求：

> 帮我在 `E:\Jianzi` 初始化一个新的见字工作台项目。先检查 Git、Node.js 和 npm，安装时逐项解释选项；RSSHub 是可选项，先问我再安装。启动工作台后，先检查并带我配置工作台模型（热点雷达后台分析需要；写作用 Codex 当前会话模型），再带我配置账号画像和我指定的采集源，并测试采集源。

Codex 会使用 `$jianzi-project-onboarding` 引导 Skill。你也可以直接在对话中提到该 Skill。确认目标目录为空或不存在；不要让 Codex 克隆到已有项目目录上。

### 2.2 安装与启动工作台

引导流程会检查 Git 和平台 shell，在目标目录克隆项目，然后运行项目自带的 Node 引导入口：

```powershell
.\setup-workbench.cmd
.\start-workbench.cmd
```

macOS/Linux 使用 `./setup-workbench.sh` 和 `./start-workbench.sh`。入口会优先使用系统中满足项目要求的 Node；缺失或版本不足时，按项目规则下载到 `.node-runtime`。安装向导会询问是否安装依赖、是否创建本地配置，以及是否安装 RSSHub。RSSHub 是可选来源；只有你需要 RSSHub 路由时才安装。工作台默认在 `http://127.0.0.1:4317` 启动。

安装向导只处理依赖、本地配置和 RSSHub，不会写入模型密钥；向导结束时会提示启动工作台后配置工作台模型。热点雷达用到的模型需要用户启动后在工作台内配置并测试，不能因为“外部 Agent 写作用会话模型”就跳过。

如果选择在全新项目中安装 RSSHub，首次向导先跳过 RSSHub；从 `server/platform/integrations/rsshub-installer.mjs` 读取固定 commit，在 `config.local.json` 指定的 RSSHub 目录获取并检出该 SHA，再次运行初始化入口安装 RSSHub 依赖。这样只影响新项目的 Agent 安装流程，不改动通用初始化逻辑，也不切换已有项目的 RSSHub 版本。为保留此交互步骤，不要给首次初始化入口传 `--yes`。

### 2.3 安装 MCP 与 Skills 并连接 Codex

在项目根目录安装 Codex 的项目级 MCP 配置和 Skills：

```powershell
npm run jianzi -- install --agent codex
npm run jianzi -- doctor --json
```

安装会创建项目级 `.codex/config.toml`（注册 `jz_core`、`jz_research`、`jz_studio` 三个短命名分组 MCP 服务）和 `.agents/skills/`。随后在 Codex 中信任该项目目录，并重载或重启 MCP 连接。确认 Codex 工具列表中出现 `jianzi_*` 工具，再调用 MCP 工具 `jianzi_doctor` 验证连通、项目版本兼容和 Skill 副本指纹；CLI `doctor` 只验证工作台 API，不代替客户端 MCP 握手。若返回 `skillCopies.status: "stale"`，调用 `jianzi_skills_sync` 更新副本，然后新开会话重新载入 Skill。若返回 `WORKBENCH_VERSION_MISMATCH`，先在项目根目录 `git pull`，按升级说明更新依赖并重新构建，再重启工作台和 MCP 后重试。MCP 子进程与工作台都运行在本机，连接默认 loopback 地址。

**配置工作台模型（使用热点雷达必需）**：外部 Agent 的研判、写稿、排版、封面与图文生成使用当前会话模型，不需要把会话凭据写入工作台；但热点雷达的后台打标、事实卡、事件关系与价值分析，以及雷达选题拆解、每日早报生成使用工作台模型。WorkBuddy / Codex 安装后先调用 `jianzi_settings_summary` 或 `jianzi_doctor`，查看 `modelReadiness.hotspotRadar.ready`；若为 false，Agent 应说明影响并询问是否现在配置，引导用户自己打开工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」，添加供应商与模型、填入 API Key、测试连接并设为默认，然后重新检查。API Key 不要发到对话里，也不要写入项目文件。用户暂缓时，热点雷达分析队列会报「模型服务尚未就绪」，不会生成事件卡和推荐；只使用外部 Agent 处理已有素材和写稿时可以不配置工作台模型。要调用 `jianzi_*_generate` 等见字内部 AI 工具时，同样需要配置并测试工作台模型。

## 3. WorkBuddy：连接已有项目

可以直接把 Git 仓库地址发给 WorkBuddy，让它在本机工作区克隆项目、运行安装向导、启动工作台并配置 WorkBuddy MCP。WorkBuddy 支持通过对话驱动 CLI 与 Skill；见[WorkBuddy 连接器文档](https://open.workbuddy.cn/docs/connector)。这要求当前 WorkBuddy 会话能操作本机终端和项目文件；纯远程会话无法连接本机 `127.0.0.1` 上的工作台。

例如可以这样提出请求：

> 请从 `https://github.com/shiker1996/jianzi-editroom.git` 的 `master` 分支克隆见字工作台到本机 `E:\Jianzi`，运行项目自带的 `setup-workbench.cmd`。安装选项逐项问我，RSSHub 暂时跳过。随后用 `start-workbench.cmd` 启动工作台，运行 `npm run jianzi -- install --agent workbuddy`，在 WorkBuddy 中启用项目 MCP 并刷新连接；调用 `jianzi_doctor` 确认工具可用。启动后先检查并带我配置工作台模型：热点雷达后台分析和每日早报生成需要工作台模型，写作用 WorkBuddy 当前会话模型。然后带我设置账号画像和采集源；每个来源先测试，不要自动启动采集，热点选题统一由热点雷达提供。

项目克隆完成后，WorkBuddy 还可以读取仓库中的 Skill 与连接器说明，继续完成下文配置。WorkBuddy 的 MCP 进程必须运行在能访问项目文件和本机工作台的同一台电脑上。

### 3.1 初始化项目并启动工作台

在项目根目录运行平台初始化入口并启动工作台：

```powershell
.\setup-workbench.cmd
.\start-workbench.cmd
```

macOS/Linux 使用 `./setup-workbench.sh` 和 `./start-workbench.sh`。

安装向导不会写入模型密钥。使用热点雷达时，配置并测试工作台模型是必需步骤：连接 MCP 后先调用 `jianzi_settings_summary` 或 `jianzi_doctor`，查看 `modelReadiness.hotspotRadar.ready`；若为 false，由 Agent 说明影响并询问是否现在配置，引导用户自己打开工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」，添加供应商与模型、填入 API Key、测试连接并设为默认，然后复查。不要把 API Key 发到对话里。用户暂缓时，热点雷达分析队列会报「模型服务尚未就绪」，不会生成事件卡和推荐。只让 WorkBuddy 使用当前会话写稿、排版、封面和图文、且不使用热点雷达 / 每日早报生成时，可以不配置工作台模型。

### 3.2 安装 WorkBuddy 配置

在项目根目录运行：

```powershell
npm run jianzi -- install --agent workbuddy
npm run jianzi -- doctor --json
```

安装命令会生成项目级 `.mcp.json`（注册 `jz_core`、`jz_research`、`jz_studio` 三个短命名分组 MCP 服务），并将业务 Skills 复制到 `.codebuddy/skills/`。在 WorkBuddy 中打开并信任该项目，启用项目 MCP 后刷新或重启连接，再让它调用 `jianzi_doctor` 确认工作台连通与项目版本兼容。若返回 `WORKBENCH_VERSION_MISMATCH`，先在项目根目录 `git pull`，按升级说明更新依赖并重新构建，再重启工作台和 MCP 后重试。

`jianzi_doctor` 会同时返回 `modelReadiness.hotspotRadar`。若 `ready=false`，按上节先在工作台配置并测试模型；连接 MCP 后 Agent 应主动提示，不应等用户自己发现雷达没有事件。

如果当前 WorkBuddy 客户端不读取项目级 `.mcp.json`，在 MCP 设置中添加本机 stdio 服务：

| 字段 | 值 |
|---|---|
| 类型 | stdio |
| 命令 | 当前项目使用的 Node.js 可执行文件，或 `node` |
| 参数 | `<项目绝对路径>/scripts/agent-integration/mcp-server.mjs` |
| 工作目录 | `<项目绝对路径>` |

连接器配置模板和 WorkBuddy Skills 位于仓库的 `agent-integrations/workbuddy/`。MCP 进程必须运行在能访问项目文件和 `http://127.0.0.1:4317` 的同一台电脑上；远程 WorkBuddy 会话不能直接连接用户电脑的 loopback 服务。若通过 WorkBuddy 开放平台分发连接器，还需按平台要求打包并完成审核。

完成连接后，账号、采集源和日常内容生产的操作方式与本指南后续章节相同。可以直接向 WorkBuddy 提出例如：

> 先检查见字工作台是否连接。如果账号画像未配置，采访我并在确认后保存；然后列出采集器和当前采集源，说明每种来源的前置条件。先不要启动采集。

### 3.3 Antigravity：项目级插件接入

在项目根目录运行：

```powershell
npm run jianzi -- install --agent antigravity
npm run jianzi -- doctor --json
```

安装会在 `.agents/plugins/jz/` 生成 `plugin.json`（`name: "jz"`）与 `mcp_config.json`（以短键名 `core`、`research`、`studio` 通过 stdio 启动本机 `scripts/agent-integration/mcp-server.mjs --group <分组>` 并注入 `JIANZI_PROJECT_ROOT`，暴露为 `jz_core`、`jz_research`、`jz_studio`，避免全限定工具名超过 64 字符上限被过滤），并将业务 Skills 同步到 `.agents/skills/`。完成后在 Antigravity 中刷新插件/MCP 或新开会话，确认 `jianzi_*` 工具可用，再调用 `jianzi_doctor` 检查连通性、项目版本兼容、`skillCopies` 与 `modelReadiness.hotspotRadar`。

### 3.4 其他 MCP 客户端：手动配置

DeepSeek Harness 桌面端建议使用上方介绍的专用见字插件。若使用其他能在本机启动 MCP `stdio` 服务的客户端，可按下方配置连接同一个工作台 MCP；无需申请平台 Runtime OAuth，也无需在见字中配置该 Agent 平台的模型。若使用热点雷达或每日早报生成，仍需要在见字工作台配置并测试工作台模型（见[热点雷达与每日早报](#热点雷达与每日早报)）。CLI 的 `install --agent` 目前为 Codex、WorkBuddy 与 Antigravity 生成项目级客户端配置；其余客户端在 MCP 设置中手动添加服务，并从 `agent-integrations/skills/` 安装其支持的项目 Skills。

通用配置示例（各客户端的字段名和设置界面可能不同）：

```json
{
  "mcpServers": {
    "jianzi_workbench": {
      "command": "<项目 Node.js 可执行文件或 node>",
      "args": ["<见字项目绝对路径>/scripts/agent-integration/mcp-server.mjs"],
      "env": {
        "JIANZI_WORKBENCH_URL": "http://127.0.0.1:4317"
      }
    }
  }
}
```

先启动见字工作台，再刷新客户端 MCP 连接，并调用 `jianzi_doctor`。若工作台使用非默认端口，将 `JIANZI_WORKBENCH_URL` 改为实际的本机地址。MCP 子进程必须运行在能访问项目目录和工作台 loopback 地址的同一台电脑上；纯云端、不能启动本机进程的 Agent 会话无法直接连接。

不同客户端安装 Skills 的方式由客户端决定。将 `agent-integrations/skills/` 下需要的技能目录添加到客户端的项目级 Skill 搜索路径，并在对话中要求 Agent 先读 `jianzi-workbench-setup`，再按本指南执行。完成接入后，Agent 可用当前会话模型生成结果；见字 MCP 负责读取项目资料、保存提交结果并运行工作台门禁。

## 4. 配置账号画像

可以让 Codex 或 WorkBuddy 通过问题访谈整理公众号名称、简介、核心读者、内容支柱、选题分类和写作边界。示例：

> 先读取当前账号画像。如果还没配置，请逐项采访我，整理成草案让我确认后再保存。不要猜测账号事实，也不要把 API Key 或其他凭据写入画像。

确认草案后，Agent 会通过 `jianzi_account_profile_update` 保存，并回读确认配置状态。已有画像时，要求 Agent 先读取并在展示差异、得到确认后再更新。

也可以使用 JSON 文件通过 CLI 更新：

```powershell
npm run jianzi -- account profile
npm run jianzi -- account update --file .\account-context.json
```

字段结构可参考仓库根目录的 [`account-context.example.json`](../account-context.example.json)。该文件用于编辑画像，不应存放模型密钥、采集器密钥或账号密码。

### 内容反馈与反哺草案

MCP Agent 可用 `jianzi_content_feedback_import` 导入你明确上传的公众号后台表格。它先合并导入、自动索引并匹配指标，再关联本创作记录已确认的本地正文/图文文案，之后才刷新内容反馈快照和策略建议。返回值包含 `content_links` 的成功、缺少本地文件和失败计数；如果本创作记录正文关联不完整，先处理关联问题，不要拿旧快照代替新导入内容生成草案。支持 CSV/TSV、旧版 XLS 原始字节，或 Agent 从附件准确提取的完整 CSV/TSV 文本；XLSX 二进制需先转换，表头必须符合所选导入类型。导入、正文关联和快照刷新不会改写账号配置、技能或 Prompt。导入工具会返回结构化 `next_action`；若用户本轮同时要求生成草案，关联完成且证据范围可用时，Agent 应直接继续调用生成工具，不必再问用户是否继续。

需要 AI 调整时，再调用 `jianzi_content_feedback_adjustment_generate` 生成文章或图文草案，并用 `jianzi_content_feedback_adjustments_list` 查看。草案只保存为待确认记录。查看 diff 后，只有你明确要求应用时，Agent 才能调用 `jianzi_content_feedback_adjustment_confirm`；也可用 `jianzi_content_feedback_adjustment_reject` 拒绝草案。其他常用工具：`jianzi_content_feedback_get`、`jianzi_content_feedback_strategy`。

## 5. 配置采集器和采集源

建议先让 Agent 盘点可用能力和现有配置，再决定启用哪些来源：

> 检查当前支持的采集器、采集源和配置状态。告诉我每种来源需要的前置条件和凭据；不要先启动采集，选题统一从热点雷达交接。我们确认来源和配置后，再逐个保存并测试。

Codex 会先读取采集器列表、能力目录、配置结构和现有来源。不同来源可能需要 RSS/Atom 地址、RSSHub 路由、Reddit 登录环境或服务商凭据。Codex 应根据工作台提供的字段结构询问必要信息，不应猜字段或输出密钥。

保存来源前，先核对来源类型、名称、地址/路由和启用状态。每个来源保存后单独测试，再回读来源列表，说明成功、失败和仍缺少的前置条件。测试通过不代表已经开始雷达采集；来源是否参与雷达由你决定。

CLI 查询入口：

```powershell
npm run jianzi -- collectors list
npm run jianzi -- collectors config-list
npm run jianzi -- sources capabilities
npm run jianzi -- sources list
```

采集器配置写入和来源创建需要 JSON 输入，格式应先依据对应采集器的配置 Schema 准备。命令示例：

```powershell
npm run jianzi -- collectors config-get --id <采集器ID>
npm run jianzi -- collectors config-set --id <采集器ID> --file .\collector-config.json
npm run jianzi -- collectors config-test --id <采集器ID>
npm run jianzi -- sources add --plugin <采集器ID> --label "来源名称" --file .\source-config.json
npm run jianzi -- sources test --id <采集源ID>
```

凭据只在用户确认后通过工作台受控配置接口保存；工具返回会遮蔽敏感字段。避免在终端命令行参数、聊天记录或共享 JSON 文件中写明文密钥。

## 6. 日常使用示例

### 6.1 雷达选题与研判

> 先从热点雷达看今天值得写的科技热点，把候选项和事件卡给我确认；我确认后再建立创作记录，并在该记录里完成研判。不要新建旧的采集批次。

旧采集批次的采集、自动研判、排名和旧版外部评分提交工具已下线，外部 Agent 只通过热点雷达获取选题与素材：

1. 调用 `jianzi_radar_items` 查询推荐 / 热榜 / 升温 / 事件，阅读事件卡与来源后向用户说明候选项（详细用法见 `skills/jianzi-radar-discovery/SKILL.md`）。
2. 用户确认事件、选题或素材后，调用 `jianzi_radar_curated_create`（`eventIds` / `topicIds` / `itemIds`）建立创作记录，保存返回的 `batchId` 与工作台入口。
3. 只在这条创作记录内完成外部研判：读取账号画像与已交接素材，优先复用雷达已有标签和事件卡，补齐缺失项后调用 `jianzi_research_stage_prepare` / `jianzi_research_stage_submit` 逐阶段提交，直到 `completed`；随后用 `jianzi_topic_overview` 和 `jianzi_batch_candidates` 读取文章 / 图文 / 贴文候选、F 与 G_social 分数及入池理由。

可通过 CLI 查看创作记录和雷达选题、交接与候选：

```powershell
npm run jianzi -- batch list --json
npm run jianzi -- radar items --mode recommend --json
npm run jianzi -- radar curate --file selection.json --json
npm run jianzi -- batch candidates --batch <创作记录ID> --track article
```

外部 Agent 完成热点打标和全部事件事实卡后，调用 `jianzi_research_stage_prepare`。工作台返回原研判 pipeline 下一次模型调用的 `messages`、`jsonMode`、`tools` 和 `taskId`；Agent 根据这些输入生成原始结果，再调用 `jianzi_research_stage_submit`。重复到返回 `completed`，工作台会按原有规则生成文章候选池和图文预选池。这个过程无需在工作台配置模型。中途更改热点或事件卡时，用 `prepare` 的 `reset: true` 重新开始。

同一流程也可通过 CLI 执行，JSON 阶段的文件填写 JSON 对象，单事件研判报告填写 Markdown：

```powershell
npm run jianzi -- research prepare --batch <创作记录ID>
npm run jianzi -- research submit --batch <创作记录ID> --task <任务ID> --file <输出文件>
```

旧版 `batch collect`、`batch auto`、`batch ranking`、`batch trace` 与外部评分提交命令已下线；雷达记录在用户主动点击工作台「开始深度研判」时由工作台内部执行。

### 6.2 文章成稿、排版与封面

> 从创作记录 `<创作记录ID>` 的候选中，结合账号画像比较选题。对选中的候选，先调用项目原文抓取工具并核对结果，再向我说明事实依据、未知项和风险；我确认编辑判断后锁题并生成待审草稿。请明确告知草稿状态，等我审阅并确认文章内容后再标记终稿、继续生成 AI 排版和封面。编辑判断确认不等于终稿确认。

默认由 Codex 当前会话完成文章、排版和封面。文章通过 `jianzi_article_document_save` 保存；可选调用 `jianzi_article_local_audit` 获取确定性提醒，但仍由外部 Agent 完成事实核验和审稿，并按流程等待用户确认后再保存终稿。排版与封面提交会由工作台执行相应门禁并归档。只有用户明确要求见字内部 AI 时，才调用内部生成工具并确认模型已配置。排版、封面或图文提交成功后，从工具结果 `artifactEntries` 取出预览入口，在最终回复中附上可点击链接；异步任务则从 `jianzi_job_wait` 结果读取入口。

### 6.3 图文生成

> 查看候选 `<候选ID>` 的图文事实基座和故事板。如果没有故事板，请先根据事实生成方案并让我确认；确认后锁定故事板，由你当前会话生成 AI 视觉图文并提交工作台审计。完成后汇报审计结果，并给我工作台事件图文入口链接。

默认由外部 Agent 当前会话生成图文 HTML 和配套文案，工作台负责门禁、视觉审计、PNG 截图和归档；提交成功后应从 `artifactEntries` 返回事件图文入口。只有用户明确选择见字内部 AI 时，才调用内部生成工具并配置相应模型。

### 6.4 自主写作与自定义图文

用户已有主题、不需要从热点池选题时，外部 Agent 可在一个已有或新建创作记录中直接创建自主写作项目：

> 在当前创作记录创建一篇关于 `<主题>` 的使用教程。读者是 `<读者>`，适用环境是 `<版本/环境>`，至少列出两步操作和三条有来源等级的事实要点。创建项目后由你当前会话写稿，不调用见字内部模型。

MCP 调用 `jianzi_independent_article_create` 建立文章候选和事实基座，工具会延迟内部生成；教程模式要求运行环境、至少两个步骤，核心要点至少三条并标明 `【体验】`、`【素材】` 或 `【建议】`。心得经验模式还要求明确核心观点。随后使用文章文档工具保存稿件，并按文章流程审阅、确认后再排版。

同样，自选主题制作教程、清单或观点图文时，调用 `jianzi_custom_social_create` 创建自定义图文候选和事实基座。至少提供三条带来源等级的核心要点；外部 Agent 再读取事实与门禁、制定并锁定故事板、生成视觉 HTML，逐页审计后通过 `jianzi_card_visual_submit` 提交。该路径不要求先有创作记录热点，也不调用见字内部模型。

### 6.5 从贴文候选写一条微头条

> 帮我列出当前创作记录的贴文候选和风险，等我选定后再抓取原文。围绕一个已核实的变化写一条微头条，保存标题、正文和话题标签，回读给我确认。不要自动发布。

1. 在 DSH 原生会话中发送请求，或在已安装项目 Skills 的客户端使用 [jianzi-micro-post](../agent-integrations/skills/jianzi-micro-post/SKILL.md)。调用 `jianzi_doctor` 检查连接。
2. 用 `jianzi_batch_candidates` 传入 `batchId` 和 `track: "micro_post"`。常规 `jianzi_topic_overview` 只汇总文章与图文。没有贴文候选时，检查「选题总览 → 贴文选题池」，或先从突发专题分流。
3. 选定候选后，调用 `jianzi_candidate_source_fetch` 和 `jianzi_candidate_get` 核对原文。通过 `jianzi_micro_post_get` 检查已有草稿，确认修改范围后用 `jianzi_micro_post_save` 存稿，再回读。
4. 仅在用户明确要求时调用 `jianzi_micro_post_review`。它会消耗工作台模型额度，重新保存会重置审稿状态。审稿通过后，在「贴文创作 → 贴文编辑」复制文案，由作者自行发布。

## 7. 常用 CLI 命令

在见字项目根目录运行：

```powershell
npm run jianzi -- --help
npm run jianzi -- doctor --json
npm run jianzi -- account profile
npm run jianzi -- batch list --json
npm run jianzi -- candidate get --candidate <候选ID>
npm run jianzi -- article documents --batch <创作记录ID> --candidate <候选ID> --kind final
npm run jianzi -- job get --job <任务ID>
```

如果工作台使用非默认端口，可添加 `--server http://127.0.0.1:<端口>`。外部 Agent 默认使用自身会话模型；见字内部 AI 命令，以及热点雷达后台分析、雷达选题拆解、每日早报生成会读取工作台模型配置。排版、封面与图文命令成功后，CLI JSON 结果包含 `artifactEntries` 入口。

## 8. 常见问题

### Codex 没看到见字工具或 Skill

确认 Codex 打开的就是已安装项目级配置的项目目录；检查 `.codex/config.toml` 是否包含 `jz_core`、`jz_research`、`jz_studio`；在 Codex 中信任项目并重载或重启 MCP。项目级 Skills 位于 `.agents/skills/`。

### `doctor` 显示未连接

先调用 MCP 工具 `jianzi_workbench_start`。源码版 MCP 会自动使用当前项目根目录，调用官方启动脚本并等待服务 ready 后再做健康检查，同时核对项目指纹；也可以在项目根目录运行 `npm run jianzi -- workbench-start --json`。默认端口为 `4317`；自定义端口需通过 `JIANZI_WORKBENCH_URL` 指定，启动与就绪检查会使用同一端口。DSH/npm 插件没有源码项目上下文，需给工具传 `projectRoot` 本机绝对路径，或为 MCP 进程设置 `JIANZI_PROJECT_ROOT`。若端口被占用、指纹不匹配、环境检查失败或等待超时，按错误信息排障，不要重复拉起或终止未知进程。

### DSH 工具列表过旧或缺少新工具

出现 `jianzi_doctor` 可用、但找不到 `jianzi_radar_items` 或 `jianzi_radar_curated_create` 时，先检查工具目录。部分 DSH 版本按需加载工具，可通过其提供的 `mcp__jz_<分组>__load_tools`（如 `core`、`research`、`studio`）加载相应工具。若 doctor 的目录仍旧，继续以下排查。

1. 在目标项目根目录运行 `node scripts/agent-integration/cli.mjs doctor --json`，记录 `toolCatalog.count` 和 `toolCatalog.sha256`。在 DSH 中调用 `jianzi_doctor`，比较同名字段。数量会随版本变化，以当前项目为准。
2. 若两者不同，确认 DSH 使用的见字插件版本与安装目录。源码开发版还需运行 `npm run build --prefix agent-integrations/dsh-workbench`，将更新后的插件打包安装到 DSH。已安装插件的工具文件与项目一致时可直接执行下一步。
3. 先等 DSH 中正在运行的任务结束并保存草稿，再完全退出 DSH，重新打开并启用见字插件。仅新建对话可能继续复用原 MCP 进程。
4. 新开会话调用 `jianzi_doctor`，确认目录指纹与项目一致，再查询所需工具。若 `skillCopies.status` 为 `stale`，调用 `jianzi_skills_sync`，然后新开会话载入更新后的技能。

若重启后目录仍不一致，检查是否安装了旧的 npm 插件或连接了另一份项目。更新到包含所需工具的插件版本后重新验证。仍失败时记录 DSH、插件和工作台版本、工具数量与指纹，以及脱敏后的 MCP 错误日志。提交问题时不要附带凭据、文章或个人数据。

### `WORKBENCH_VERSION_MISMATCH`

已安装的插件/MCP 比本地工作台项目新。先在目标项目根目录运行 `git pull`，按项目升级说明更新依赖并重新构建，然后重启工作台与 MCP 连接；再次调用 `jianzi_doctor` 确认版本兼容后再继续业务流程。

### 采集器或来源测试失败

查看测试结果给出的缺失配置、登录状态、地址或网络错误。只修改失败来源所需的配置，再单独重测；不要因此自动运行整批采集。

### 热点雷达没有事件，或队列报「模型服务尚未就绪」

热点雷达后台分析使用工作台模型，不是外部 Agent 的当前会话模型。调用 `jianzi_settings_summary` 或 `jianzi_doctor` 查看 `modelReadiness.hotspotRadar.ready`；为 false 时，到工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」添加供应商与模型、填入 API Key、测试连接并设为默认。配置后调用 `jianzi_radar_queue` 查看队列；如已有失败任务，重新采集来源或在雷达页重新触发分析，不要反复刷新等待。只让外部 Agent 处理已有素材和写稿时不需要配置工作台模型，但热点雷达不会生成事件卡和推荐。

### 文章或图文生成失败

先检查任务是否走外部 Agent 提交路径，或走了见字内部 `*_generate`、热点雷达后台分析、每日早报生成路径。外部 Agent 提交与写稿路径使用当前会话模型；后几类需检查工作台模型服务商是否已启用并测试成功，再查看任务错误和产物状态。Codex/WorkBuddy 与见字内部模型配置彼此独立。

## 9. 权限与使用边界

- 账号画像和采集源写入前，先向用户展示待保存的信息并取得确认。
- 采集器凭据和模型 API Key 不放入画像，也不在回复、日志或示例中复述。
- 不自动批量采集、删除数据或发布公众号内容；只有用户明确要求时才继续相应流程。
- MCP 只连接本机 loopback 工作台。远程 Codex 会话不能直接访问用户电脑上的 `127.0.0.1`。
