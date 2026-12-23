# GitHub Wiki 自动同步

> 类别：现状。描述主仓库 `docs/` 如何发布到 [GitHub Wiki](https://github.com/shiker1996/jianzi-editroom/wiki)。

## 自动流程

`.github/workflows/sync-wiki.yml` 在 `master` 收到以下改动时运行，也可在 Actions 页面手动触发：

- `docs/**`
- `scripts/wiki/**`
- `.github/workflows/sync-wiki.yml`

工作流步骤：

1. `node scripts/wiki/sync-wiki.mjs build --out "$RUNNER_TEMP/wiki-content"` 在临时目录生成 Wiki 页面、索引和图片。
2. 克隆 `<repo>.wiki.git`，再运行 `sync-wiki.mjs apply` 把生成内容覆盖到 Wiki 工作区。
3. 有变化时由 `github-actions[bot]` 提交并推送，提交信息为 `docs: sync from <主仓库提交短哈希>`；没有变化时不提交。

## 页面来源与规则

- 核心文档来源是 `scripts/wiki/sync-wiki.mjs` 的 `TOP_LEVEL_DOCS`；流程契约自动取 `docs/workflows/*.md`（排除 `TEMPLATE.md`）。
- 顶级新增 / 移除文档时，同步修改 `TOP_LEVEL_DOCS`；工作流契约文档会自动出现在 `Workflows` 索引。
- 生成 `Home.md`、`Workflows.md`、`_Sidebar.md`、`_Footer.md`，并拷贝 `docs/diagrams/` 与 `docs/` 根目录图片。
- 文档间链接改写为 Wiki 页面链接；指向代码、示例、Skill 等仓库文件的相对链接改写为指向主仓库 `master` 的 GitHub 链接。
- Wiki 根目录的 `_wiki-managed.json` 记录托管文件清单。重新同步时只清理清单内已失效的旧文件，不删除手工创建的 Wiki 页面；同名页面会被生成内容覆盖。
- Wiki 是独立 Git 仓库，只有在首次通过网页创建 Wiki 页面后才可以克隆和推送。

## 权限

工作流声明 `permissions: contents: write`，优先使用仓库 Actions secret `WIKI_TOKEN`，未配置时使用内置 `secrets.GITHUB_TOKEN`。如果仓库或组织策略不允许默认令牌写 Wiki，请在仓库 Actions secrets 中添加 `WIKI_TOKEN`（需要可写该仓库内容的 GitHub PAT）。

## 本地检查

```powershell
node scripts/wiki/sync-wiki.mjs build --out .work/wiki-build
node --disable-warning=ExperimentalWarning --test --test-isolation=none test/wiki-sync.test.mjs
```

生成结果是本地目录，不会上传；正式发布只由工作流完成。
