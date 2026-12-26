<p align="center">

  <img src="./docs/readme-banner.svg" alt="见字内容创作工作台，支持文章、图文和贴文创作" width="100%">
</p>

# 见字 · 内容创作工作台

[中文](./README.md) · [English](./README.en.md)

见字是一款本地优先的内容创作工作台，面向个人创作者和编辑团队。你可以把分散的报道、公告和网页收进同一条创作记录，核对事实，再决定这个选题适合写成**文章、图文还是贴文**。三种形式各有选题池和编辑页面。

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT License"></a>
  <a href="./docs/user-guide.md#1-安装与启动"><img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?logo=windows&amp;logoColor=white" alt="Platform: Windows 10/11"></a>
  <a href="https://github.com/shiker1996/jianzi-editroom/releases/latest"><img src="https://img.shields.io/github/v/release/shiker1996/jianzi-editroom?label=latest%20release" alt="Latest release"></a>
  <a href="https://github.com/shiker1996/jianzi-editroom/releases"><img src="https://img.shields.io/github/downloads/shiker1996/jianzi-editroom/total" alt="GitHub release downloads"></a>
  <a href="https://dshfind.com/zh/plugins/shiker1996/jianzi-editroom?ref=badge"><img src="https://dshfind.com/api/badge/shiker1996/jianzi-editroom?lang=zh" alt="dshfind"></a>
</p>

<p align="center">
  <a href="https://github.com/shiker1996/jianzi-editroom/releases/latest">下载 Windows 桌面版</a> ·
  <a href="https://wechat-newsroom-guide.vercel.app/">新手可视化教程</a> ·
  <a href="https://www.bilibili.com/video/BV1KjYj6GEJU">观看 B 站教程 ↗</a> ·
  <a href="https://github.com/shiker1996/jianzi-editroom/issues">反馈问题</a>
</p>

## 可以创作什么？

| 创作形式 | 适合的内容 | 可以交付什么 |
| --- | --- | --- |
| 文章 | 深度解读、实用教程、个人经验 | 文章正文、公众号排版 HTML、封面，可按需插入 Mermaid 或 ECharts 图表 |
| 图文 | 事件时间线、工具演示、知识拆解 | 逐页故事板、成套图片和配套发布文案，可用于小红书等平台 |
| 贴文 | 突发快评、事实澄清、简短提醒 | 标题、正文和话题标签，审稿通过后可复制到今日头条发布微头条 |

比如，跟进一款新工具发布时，你可以先用贴文说清官方已确认的变化，拿到实测截图后做一组操作图文，积累足够的对比材料后再写深度文章。在创作中心的「选题池」里，三个选题池独立评审，同一事件可以保留不同的创作角度。

## 从找选题到发布复盘

- **发现线索**　在「热点雷达」跟踪 RSS/Atom、RSSHub、Reddit、GitHub 和网页来源。手上已有新闻链接时，也可以直接建立突发专题。
- **核对事实**　在「创作中心」的「总览 / 选题池」查看来源、已确认事实、待核问题和各方向的评分，再决定哪些选题值得继续做。
- **编辑交付**　文章可精修正文、审稿和排版，图文可逐页调整，贴文可在独立编辑页生成、修改和审稿。[贴文流程](./docs/workflows/micro-post.md)由作者复制文案后自行发布，见字不会登录头条账号或自动代发。
- **回看效果**　从「发布中心」的发布管理、复盘数据台与内容反哺回看效果；任务日志在「设置与扩展」里。

需要每日速览时，可在「素材中心」的「每日早报」页签选择雷达事件并生成早报文章或图文卡片；生成结果、文章/图文产物与历史生成记录统一在「创作中心」对应早报期次的「早报总览」中查看，往期期次与普通记录一样按时间选择。

## 五分钟开始

1. 从 [GitHub Releases](https://github.com/shiker1996/jianzi-editroom/releases/latest) 下载 Windows 安装包。
2. 安装并启动，按应用内引导设置工作区和模型。
3. 添加一个 RSS/Atom 来源，先测试连接。
4. 在默认首页「素材中心」的「热点雷达」页签查看推荐事件，按需启用来源自动采集。选择事件或选题后创建创作记录。
5. 在「创作中心」工作壳里打开「选题池」，在左中右三栏「文章选题池」「图文选题池」「贴文选题池」里选择候选进入编辑。继续修改贴文时，也可以直接切到当前记录的「贴文」页签。

Windows 桌面版无需单独安装 Node.js。首次使用先接入一个 RSS/Atom 来源即可，RSSHub、Chrome 等工具可按需添加。

> 当前桌面安装包优先支持 Windows 10/11 x64。macOS 和 Linux 可以运行源码版本，但暂未提供对应桌面安装包。

## 也可以让 Codex、WorkBuddy 等 Agent 操作见字

见字既可以独立运行，也可以作为本机内容工作台接入外部 Agent。通过 [MCP 与项目 Skills](./docs/agent-usage-guide.md)，Codex、WorkBuddy、DeepSeek Harness、Kimi 等支持本机 MCP 的 Agent 客户端可以读取账号画像和采集源、发起采集、查看研判结果，并把文章排版、封面和图文产物交给见字保存与校验。

**外部 Agent** 可以用当前会话模型研判、写稿并提交产物，无需将会话凭据写入见字。见字可校验排版、封面和图文，图文还支持浏览器视觉审计、截图和归档。外部 Agent 也可以保存贴文草稿。

**工作台模型** 负责热点雷达后台分析、雷达选题拆解、每日早报生成和贴文审稿工具。使用这些功能前，请在「设置与扩展 → 运行与配置」添加并测试模型。调用 `jianzi_settings_summary` 或 `jianzi_doctor` 可检查 `modelReadiness.hotspotRadar.ready`。如果值为 `false`，雷达无法生成事件卡和推荐，外部 Agent 仍可利用已有素材写稿。

1. 安装并启动见字工作台，保持工作台和 Agent 客户端在同一台电脑上运行。
2. 在项目根目录运行 `npm run jianzi -- install --agent codex`、`--agent workbuddy` 或 `--agent antigravity`；其他 MCP 客户端按其设置添加 `scripts/agent-integration/mcp-server.mjs`，命令为项目使用的 Node.js。
3. 在客户端加载 `agent-integrations/skills/` 中的项目 Skills，刷新 MCP 连接，并调用 `jianzi_doctor` 确认连通与 `modelReadiness.hotspotRadar` 状态。
4. 使用热点雷达时，先按 Agent 引导在工作台配置并测试工作台模型（`ready=false` 时 Agent 会提示）；随后让 Agent 配置账号画像、采集源并完成内容流程。

## 先看效果

不想先安装？打开[新手可视化教程](https://wechat-newsroom-guide.vercel.app/)，跟着安装、配置、创作、交付四章和当前界面截图走一遍，再决定要不要安装。

## 本地存储与联网服务

见字的创作记录、文章、图文素材、贴文草稿和任务日志默认保存在本机。只有在你配置并使用模型、搜索、采集、图片或 CDN 服务时，相关任务输入才会发送给对应服务。

它适合可信的本机用户，不是面向公网的多人 SaaS。AI 生成内容仍需要人工确认事实、来源、版权和发布风险。

## 项目状态

- Windows 桌面版：当前主要发布和验证平台。
- 文章创作、公众号排版、封面、社交图文和贴文编辑都在持续完善。
- macOS / Linux：源码实验性支持，桌面安装包暂未提供。

## 给开发者

如果你想运行源码、接入 Agent 或了解扩展方式，请看：

- [详细使用手册](./docs/user-guide.md)：安装、配置、采集、写作、图文和排障。
- [移动端使用说明](./docs/mobile-access.md)：通过私有网络在手机上访问家中电脑上的工作台。
- [桌面版说明](./docs/desktop.md)：Electron 开发、打包与发布。
- [完整文档索引](./docs/README.md)：配置、架构、插件、数据流和安全边界。

源码开发需要 Node.js 24+，具体命令和环境准备放在文档中，不作为普通用户的安装前置条件。

## 许可证

代码采用 [MIT License](./LICENSE)。第三方材料与许可证见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。“见字”名称和印章样式仅用于标识本项目官方版本，衍生产品不得暗示官方关联或背书。
