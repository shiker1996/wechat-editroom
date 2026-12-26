---
name: jianzi-workbench-setup
description: 安装、诊断和配置见字工作台与 Codex/WorkBuddy 集成时使用。适用于初始化项目、连接本机 MCP、检查账号画像和工作台配置。
---

# 见字工作台安装与配置

见字工作台是运行在本机的内容生产系统。先确认用户正在项目目录中，并让 MCP 工具 `jianzi_doctor` 检查 `http://127.0.0.1:4317`。若服务未运行，调用 `jianzi_workbench_start`；它会运行项目官方启动脚本、不打开浏览器并等待 ready，然后再次验证健康状态。

## 流程续接与下一步提示

- 先按用户要求识别完整目标，不要把中间工具调用结果当作最终完成。工具返回 `next_action`、`next_step`、`pending`、`jobId` 或明确后续工具时，若该后续属于用户要求的范围且不越过确认门禁，就在同一轮继续执行。
- 如果安装、连接或配置因缺少信息而暂停，明确指出缺少的字段/动作、当前状态和用户可执行的下一步；若用户请求只是诊断，则报告诊断结果并给出一项具体的修复操作。
- 回复结束时给出一个与当前状态匹配的具体下一步，不使用泛化的“还需要什么吗”。涉及克隆、配置写入等既有确认门禁时必须停下等待用户确认。

如果当前目录不是见字项目（缺少 `server.mjs` 或 `scripts/runtime/start-workbench.ps1` / `.sh`），启动工具不能安装或克隆项目。先说明本机缺少项目 checkout，并询问用户是否将 `https://github.com/shiker1996/jianzi-editroom.git` 克隆到一个空目录；只有用户确认后才克隆，绝不覆盖非空目录。克隆后再运行项目安装向导。若当前 Agent 没有终端或工作区文件权限，停止并给出手动步骤。

## 配置步骤

1. 如工作台尚未安装依赖或缺少运行配置，说明将运行项目自带安装引导：Windows 执行 `setup-workbench.cmd`，macOS/Linux 执行 `./setup-workbench.sh`。这两个入口会先按项目现有规则选择或引导安装 Node，再启动 setup。首次运行时让用户决定是否安装 RSSHub；不要传 `--yes`，以便在用户选择 RSSHub 时先跳过通用安装，再按下一步固定版本。
2. 对全新克隆且用户选择安装 RSSHub 的项目，先让通用向导跳过 RSSHub；从 `server/platform/integrations/rsshub-installer.mjs` 读取 `RSSHUB_INSTALL_MANIFEST.revision`，在 `config.local.json` 指定的 RSSHub 目录执行 `git init`、`git remote add origin https://github.com/DIYgod/RSSHub.git`、`git fetch --depth 1 origin <revision>`、`git checkout --detach FETCH_HEAD`，再运行上述向导安装依赖。不要为了这一步改动通用 setup，也不要替已有项目切换 RSSHub 版本。
3. 配置当前 Agent：执行 `node scripts/agent-integration/cli.mjs install --agent codex`、`--agent workbuddy`、`--agent antigravity`、`--agent both` 或 `--agent all`。
4. Codex 使用项目级 `.codex/config.toml` 和 `.agents/skills/`；首次使用时需要信任该项目并重启/刷新 MCP。
5. WorkBuddy 使用项目级 `.mcp.json` 与 `.codebuddy/skills/`。若该 WorkBuddy 客户端不加载项目配置，引导用户在连接器设置中导入 `agent-integrations/workbuddy` 并检查本机 MCP 进程权限。
   Antigravity 使用项目级插件 `.agents/plugins/jz/`（`plugin.json` + `mcp_config.json`，键名为 `core`、`research`、`studio`，暴露 `jz_core`、`jz_research`、`jz_studio`）与 `.agents/skills/`；安装后刷新插件/MCP 或新开会话以加载 `jianzi_*` 工具。
   Codex、WorkBuddy、Antigravity 与 DSH 均默认注册 3 个短命名分组 MCP 服务（`jz_core`、`jz_research`、`jz_studio`），避免全限定工具名超过 64 字符上限而被客户端过滤。手动或通过对话将 MCP 写入客户端自身配置（如 WorkBuddy 的 `mcp.json`）时，需同时注册 `jz_core`、`jz_research`、`jz_studio` 三组，不要仅因排查 `jianzi_doctor` 而只注册 `jz_core`。
6. 连接 MCP 后先检查并配置工作台模型（热点雷达必需）：调用 `jianzi_settings_summary`（或看 `jianzi_doctor.modelReadiness.hotspotRadar`），确认 `ready`。若为 false，不要沉默跳过：先明确告诉用户，热点雷达的后台打标、事实卡、事件关系和价值分析，以及雷达选题拆解、每日早报生成依赖工作台模型；外部 Agent 的研判、写稿、排版、封面与图文生成仍使用当前会话模型。然后询问用户现在配置还是暂缓：要配置时引导用户自己打开工作台「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」，添加供应商与模型、填入 API Key、测试连接并确认默认；不要替用户回传或索要对话中的 API Key，也不要编辑 `.env` / `config.local.json` 的密钥字段；用户完成后再检查一次。用户明确暂缓时，说明热点雷达分析队列会报「模型服务尚未就绪」、不会生成事件卡与推荐，不要声称雷达可用，仍可继续不依赖雷达的外部 Agent 流程。
7. 再次调用 `jianzi_doctor`。若服务未运行，调用 `jianzi_workbench_start` 自动拉起并等待 ready；工具会核对 `workspaceId`，避免连到另一项目。若返回 `WORKBENCH_VERSION_MISMATCH`，停止后续业务工具调用，在目标项目根目录执行 `git pull`，按项目升级说明更新依赖并重新构建，然后重启工作台和 MCP 连接，再调用 doctor 确认兼容。若启动工具报端口占用、环境检查失败、项目指纹不匹配或超时，按返回信息排障，不要盲目重复启动。服务 ready 但 MCP 仍连不上时，再重启 MCP 连接。DSH/npm 包没有源码项目上下文，需给启动工具传本机绝对路径 `projectRoot`，或给 MCP 进程配置 `JIANZI_PROJECT_ROOT`。若 doctor 返回 `modelReadiness.hotspotRadar.ready=false`，按第 6 步询问并引导配置。

首次初始化账号画像时，按 `account-context-assistant` 技能完成分阶段确认。完成评分偏好阶段后，检查画像中的 `scoring.formulaVersion` 是否为当前版本；旧版本或缺失时同步为 `topic-scoring.mjs` 中的当前默认公式，已有当前版本的自定义公式应保留。分类偏好由创作者确认，不要让模型凭空改全局权重。

新项目或隔离测试项目必须使用自己的 `config.local.json`、数据库、数据目录和可选 RSSHub checkout。不要把配置中的 RSSHub 地址改为另一个项目正在运行的服务，也不要复用其他项目的数据，除非用户明确要求迁移或共享。

## 模型配置（热点雷达必需）

热点雷达的后台打标、事实卡、事件关系和价值分析，以及雷达选题拆解、每日早报生成，依赖工作台模型。安装时主动检查并询问用户是否现在配置。

调用 `jianzi_settings_summary` 或 `jianzi_doctor` 查看 `modelReadiness.hotspotRadar.ready`。该状态仅表示默认供应商已配置且启用，连接仍需测试。用 `jianzi_model_configuration_list` 检查连接、模型及阶段路由。缺失时取得用户确认，通过 `jianzi_model_configuration_create` 先创建连接，再创建关联模型。可设置 makeDefault，或用 `jianzi_model_configuration_save` 更新默认值和阶段路由。保存时保留其他字段。

可用 `jianzi_model_connection_probe` 检查供应商地址与凭据，无需添加模型。列表接口不支持时继续创建模型。用户确认调用费用后，用 `jianzi_model_connection_test` 测试模型。使用 save 更新 system / llm-stage-routing 的 fast、balanced、quality 档位，值为已启用的模型 ID。只有一个模型时可让三档使用同一模型。密钥仅通过受保护的输入方式提供，避免在回复或日志中复述。若无法安全输入，引导用户在工作台「运行与配置」填写。

用户暂缓时说明雷达分析队列可能报「模型服务尚未就绪」，不会生成事件卡与推荐。后台失败时检查模型配置和队列，修复后再触发分析。外部 Agent 的研判、写稿、排版、封面与图文生成使用当前会话模型。

不要编辑或输出 `.env`、`config.local.json` 中的密钥字段。不要通过批次删除、外部发布或修改第三方账号设置来完成初始化。
