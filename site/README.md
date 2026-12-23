# 见字 · 内容创作工作台教程网站

`site/` 是独立的静态部署目标，适合发布到 Vercel：

- 新手可视化教程：安装 → 配置 → 创作 → 交付与回看四章
- 创作章节覆盖文章、图文和贴文三个选题池，以及每日早报。贴文通过审稿后由作者复制发布。
- 关键步骤配当前界面的真实截图、操作要点和完成检查；支持「独立使用见字 / 连接外部 Agent」路线切换
- 四章完成进度保存在浏览器本地，可手动重置；支持桌面与移动端阅读
- 首页路线图、FAQ 与外部 Agent（WorkBuddy / DSH / Codex）接入说明
- 问题反馈：切换 GitHub 表单或嵌入的问卷；GitHub 反馈需跳转确认提交，问卷也提供独立打开入口。

公开代码与 Windows 桌面版发布仓库：<https://github.com/shiker1996/jianzi-editroom>

## Vercel 部署

在 Vercel 创建一个新 Project，连接当前仓库并将 **Root Directory** 设置为 `site`。这是纯静态站点，不需要配置 Node Server，也不需要连接生产数据库。

## 界面素材刷新

站点以教程步骤组织，截图直接嵌入对应章节，不再是独立轮播。截图不是实时页面，来自当前版本实际界面（部分使用演示数据）；截图前请确认画面中不含密钥、个人敏感信息或本机私密内容。界面有变化时，应重新截取相关 `site/assets/ui-*.png`（当前统一为 1600×900），并同步更新 `site/index.html` 中对应的步骤文案与界面说明，审阅后再部署。避免展示已移除或已过时的操作项。

当前截图清单：`ui-firstrun-model.png`（首次使用向导）、`ui-system.png`（运行与配置中心）、`ui-sources.png`（采集源管理）、`ui-radar.png`（热点雷达）、`ui-topic-overview.png`（选题总览）、`ui-daily.png`（每日早报）、`ui-artifacts.png`（产物中心）。站点不再使用缩略图目录。

仓库中的 `.github/workflows/vercel-deploy.yml` 可在配置 Vercel Secrets 后自动部署 `site/`。

## Windows 桌面版发布

Windows 桌面版由仓库根目录的 `.github/workflows/desktop-release.yml` 构建，不需要把安装包提交到 Vercel：

- 推送以数字开头的版本标签（例如 `0.8.1`）时，当前公开仓库 `wechat-editroom` 的 GitHub Actions 在 Windows Runner 上安装依赖、准备随包 Node.js 运行时和固定版本的 RSSHub 源码；
- `npm run desktop:win` 生成 NSIS 安装包；
- 安装包和 blockmap 同时上传到 GitHub Actions Artifact，并发布到 GitHub Release；
- 手动运行 workflow 时只生成 Artifact，不自动创建 Release。

教程站点通过 `wechat-editroom` 的 GitHub Releases `latest` 页面提供下载入口。发布新版本时，先确认构建通过，再推送例如 `0.8.1` 的标签即可。
