<p align="center">
  <img src="./docs/readme-banner.svg" alt="Jianzi content creation workbench for articles, social cards, and short posts" width="100%">
</p>

# 见字 · Jianzi Content Creation Workbench

[中文](./README.md) · [English](./README.en.md)

Jianzi is a local-first workspace for independent creators and editorial teams. Collect sources, check claims, and decide whether a story works best as **an article, a set of social cards, or a short post**. Each format has its own topic pool and editor.

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT License"></a>
  <a href="./docs/user-guide.md#1-安装与启动"><img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?logo=windows&amp;logoColor=white" alt="Platform: Windows 10/11"></a>
  <a href="https://github.com/shiker1996/jianzi-editroom/releases/latest"><img src="https://img.shields.io/github/v/release/shiker1996/jianzi-editroom?label=latest%20release" alt="Latest release"></a>
  <a href="https://github.com/shiker1996/jianzi-editroom/releases"><img src="https://img.shields.io/github/downloads/shiker1996/jianzi-editroom/total" alt="GitHub release downloads"></a>
</p>

<p align="center">
  <img src="docs/screenshots/ui-demo.gif" alt="见字 workbench: from signals to topics, articles, and deliverables" width="760">
</p>

<p align="center">
  <a href="https://github.com/shiker1996/jianzi-editroom/releases/latest">Download the Windows app</a> ·
  <a href="https://wechat-newsroom-guide.vercel.app/">Visual beginner tutorial</a> ·
  <a href="https://github.com/shiker1996/jianzi-editroom/issues">Report an issue</a>
</p>

## What can you create?

| Format | When to use it | What you get |
| --- | --- | --- |
| Articles | In-depth reporting, tutorials, and personal essays | A reviewed draft, WeChat Official Account HTML, a cover, and optional charts |
| Social cards | Event timelines, tool walkthroughs, and visual explainers | A storyboard, individual images, and accompanying copy for platforms such as Xiaohongshu |
| Short posts | Timely updates, clarifications, and commentary | A headline, body, and hashtags ready to copy to Toutiao after review |

For a product launch, you might write a short post about a confirmed change, build a visual walkthrough from screenshots, or compare the release with earlier versions in an article. **Topic Overview** keeps the three pools separate so you can assess each angle on its own.

### From sources to publication

- **Discover stories.** Follow RSS/Atom, RSSHub, Reddit, GitHub, and web sources in Hotspot Radar. For a breaking story, start with links you already have.
- **Check the evidence.** Review source links, confirmed facts, open questions, and recommendations before choosing a format. You decide which topics to pursue.
- **Edit and deliver.** Review drafts, refine individual cards, or copy an approved [short post](./docs/workflows/micro-post.md). You publish the post yourself. Jianzi does not sign in to Toutiao or publish on your behalf.
- **Revisit your work.** Inspect saved files, versions, and task logs. Use WeChat performance data to inform future topics.

Daily Brief also lets you select radar events directly and create a digest article or a set of visual cards.

## Start in five minutes

1. Download the latest Windows installer from [GitHub Releases](https://github.com/shiker1996/jianzi-editroom/releases/latest).
2. Install and launch 见字, then choose a workspace and follow the in-app setup.
3. Add an RSS/Atom source and test the connection.
4. Open Hotspot Radar to review recommended events. Select events or topics to create a creative record.
5. In **Topic Overview**, choose Articles, Social Cards, or Short Posts. Open a candidate to start editing. To return to a short draft, choose **Short Posts → Short Post Editor** in the sidebar.

The Windows desktop app does not require a separate Node.js installation. You can start with an RSS/Atom source and add RSSHub, Chrome, and other optional tools later. If you use Codex, WorkBuddy, or DeepSeek Harness, follow the [Agent setup guide](./docs/agent-usage-guide.md); research, writing, typesetting, covers, and social cards use the model in your current agent session, but **hotspot radar background analysis, radar topic breakdown, and daily brief generation require the workbench model**, which you configure and test under Runtime & Configuration in the workbench.

> The desktop installer currently targets Windows 10/11 x64. macOS and Linux can run the source workflow experimentally, but desktop installers are not published yet.

## Use 见字 with Codex, WorkBuddy, and DeepSeek Harness

见字 can run on its own or serve as a local content workbench for an external agent. Through [MCP and project Skills](./docs/agent-usage-guide.md), compatible local MCP clients such as Codex, WorkBuddy, DeepSeek Harness, and Kimi can read the account profile and sources, start collection, inspect research results, and submit formatted articles, covers, and social cards for storage and validation.

An external agent can save a short post draft. The short post review tool uses the model configured in Jianzi.

The external agent uses its current session model for research, writing, and generation. 见字 stores article documents; its optional local article audit only reports structure, length, and title-risk reminders, and does not replace fact-checking or editorial review. Typeset, cover, and social-card submissions run their corresponding structure/content checks; social cards also support browser visual audits, screenshots, and archiving. Codex and WorkBuddy have project-level install commands; DeepSeek Harness, Kimi, and other MCP clients can connect through the local `stdio` server and load the project Skills using their own client settings.

**Hotspot radar requires the workbench model**: background tagging, event cards, event relationships and value analysis, radar topic breakdown, and daily brief generation all use the workbench model. Writing with an external agent still uses its current session model; no session credentials are written into the workbench. After installation, check `modelReadiness.hotspotRadar.ready` from `jianzi_settings_summary` or `jianzi_doctor`; when it is false, add a provider and model, enter the API key yourself, test the connection, and set it as default under First-run → Connect model or Settings → Runtime & Configuration. Without it, the radar analysis queue reports “模型服务尚未就绪” and produces no event cards or recommendations; external-agent writing on existing material still works.

1. Install and start 见字. Keep the workbench and agent client on the same computer.
2. From the project root, run `npm run jianzi -- install --agent codex`, `--agent workbuddy`, or `--agent antigravity`. For other MCP clients, add `scripts/agent-integration/mcp-server.mjs` as a local `stdio` server using the Node.js runtime for this project.
3. Load the project Skills from `agent-integrations/skills/`, refresh the MCP connection, and call `jianzi_doctor` to verify connectivity and `modelReadiness.hotspotRadar`.
4. To use hotspot radar, configure and test the workbench model as guided by the agent (it prompts when `ready=false`); then configure the account profile, sources, and content workflow with the agent.

To use built-in AI from the 见字 interface, or to use hotspot radar / daily brief generation, configure and test the model under Runtime & Configuration. External-agent writing keeps using the current session model; no session credentials are written into the workbench.

## See it before installing

Open the [visual beginner tutorial](https://wechat-newsroom-guide.vercel.app/) to walk through installation, configuration, creation, and delivery with current interface screenshots before you install.

The tour uses reviewed, de-identified demo data. It does not need a model key and does not connect to your local workspace.

## Local storage and connected services

Workspace data, articles, images, logs, and run records stay on your machine by default. Data is sent to a configured model, search, collection, image, or CDN service only when the corresponding task needs it.

见字 is designed for a trusted local user, not public multi-user hosting. AI output still needs human review for facts, sources, copyright, and publishing risk.

## Project status

- Windows desktop app: primary release and validation platform.
- Writing, WeChat formatting, covers, social cards, and short posts are under active development.
- macOS / Linux: experimental source support; no desktop installers yet.

## For contributors

If you want to run the source workflow or contribute to the project, start with:

- [User guide](./docs/user-guide.md): setup, configuration, collection, writing, social cards, and troubleshooting.
- [Desktop guide](./docs/desktop.md): Electron development, packaging, and release.
- [Documentation index](./docs/README.md): configuration, architecture, plugins, data flow, and security.

Source development requires Node.js 24+. Those commands are kept in the documentation so they do not become a prerequisite for normal users.

## License

MIT. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for third-party materials and licenses.
