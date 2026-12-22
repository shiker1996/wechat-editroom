# 桌面版开发说明

桌面版使用 Electron 作为窗口壳，继续运行现有 Node.js HTTP 服务。Electron 主进程不会把业务逻辑搬到前端，而是启动一个 Node.js 24 sidecar，再通过回环地址加载工作台页面。

## 本地运行

```powershell
npm run desktop:dev
```

开发启动时会优先使用仓库内的 `.node-runtime/node-v24.12.0/node.exe`。如果没有该文件，则回退到系统 `node.exe`/`node`；正式打包要求随应用携带 Node.js 24 运行时。

## 用户数据

桌面版默认将可写工作区放在 Electron 的用户数据目录下：

```text
<userData>/workspace/
  config.local.json
  data/
  articles/
  topics/
  social-cards/
  logs/
```

程序资源（`server/`、`public/`、`skills/`、`plugins/`、`themes/`）与用户工作区分离。服务端也支持 `WORKBENCH_CONFIG_ROOT` 和 `WORKBENCH_WORKSPACE_ROOT`，便于测试和后续加入工作区选择器。

## Windows 打包

```powershell
npm run desktop:dir  # 生成 dist/win-unpacked
npm run desktop:win  # 生成 Windows 安装包
```

Windows 安装包可在本机或 CI 中用同一脚本执行静默安装、启动和本地服务健康检查。完成后会静默卸载并清理临时工作区：

```powershell
$installer = Get-ChildItem .\dist -Filter 'jianzi-*-win-x64.exe' | Select-Object -First 1
pwsh -File .\scripts\build\test-windows-installer.ps1 -InstallerPath $installer.FullName
```

当前 Windows 包使用 x64、NSIS 和外置 Node.js 24 运行时。构建产物包括：

- `dist/win-unpacked/`：已验证可启动的目录包；
- `dist/jianzi-<version>-win-x64.exe`：NSIS 安装包。

RSSHub、Chrome 和 Python 仍是可选外部依赖，不会把仓库中的 RSSHub 源码和运行数据打进安装包。Reddit 采集使用包内的 Chrome 启动脚本，但 Chrome 浏览器本体仍由用户本机提供。

## 安装与桌面操作

Windows 安装包使用中文 NSIS 向导，允许选择安装目录，安装完成后默认启动“见字”。卸载时不会删除用户数据；工作区位于 `%APPDATA%/见字/workspace/`，需要清理数据时请在应用菜单中打开数据目录后人工处理。

安装包只负责安装应用本体和随包的 Node.js 运行时，不自动安装 RSSHub、Chrome 或 Python。首次启动后可从“采集源”和“运行与配置中心”确认采集环境；未就绪的采集能力不会参与创作记录采集。

桌面版提供原生“工作区 / 查看 / 窗口 / 帮助”菜单，以及以下常用操作：

- `Ctrl+1`：打开默认首页热点雷达；`Ctrl+2`–`Ctrl+4`：切换创作管理、采集源和文章编辑器；
- `Ctrl+Shift+M`：快速记素材；
- `Ctrl+B`：收起或展开侧栏；
- `Ctrl+/`：打开快捷键说明。

热点雷达是应用默认首页；创作记录（含突发快评 / 图文）统一从「热点雷达」的事件、选题或选题篮创建。桌面原生菜单、`Ctrl+N` 与页面顶部不再提供新建创作记录入口；「创作总览」保留为侧栏第二项和桌面菜单入口，用于继续当前创作记录与查看进度；「创作管理」是侧栏第三项（`Ctrl+2`），合并展示创作记录与新版每日早报（按时间倒序），每日早报行可进入每日早报页。全局创作记录切换器同时列出进行中的创作记录与新版每日早报创作记录（按创建时间倒序排列，选项带「创作记录 / 每日早报」类型前缀），旧版早报仍挂在原普通创作记录下。

页面主体仍保持编辑台的内容密度和视觉主题，但窗口菜单、快捷键、工作区目录、日志入口和可收起侧栏由 Electron 桌面壳负责，减少把它当成普通网页使用时的割裂感。
