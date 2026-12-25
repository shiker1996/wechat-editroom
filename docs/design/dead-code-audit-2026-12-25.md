# 内部废弃代码清理

本次以 Git 跟踪的 JavaScript 模块导入、符号引用、路由、文档和测试为依据。
静态扫描无法证明外部客户端的实际使用频率，因此公开 HTTP 接口保留。

## 已清理

| 模块 | 依据 |
| --- | --- |
| `server/features/articles/application/seo-score.mjs` | 搜索评分函数无调用 |
| `server/features/articles/domain/editorial-patch.mjs` | 增量补丁未接入，现由 `server/platform/agent/form-update-tool.mjs` 处理表单更新 |
| `server/platform/integrations/repository-url.mjs` | 无调用的转发，仓库检查插件直接引用自身解析器 |
| `server/shared/domain/account-context.mjs` | 无调用的转发，现直接引用领域模型与应用服务 |
| `server/shared/model-json.mjs` | 无调用的旧解析器，现使用 `server/platform/llm/model-json.mjs` |
| `plugins/feed/network-safety.mjs` | 插件内旧副本无调用；feed 采集器已使用 `plugins/shared/public-host.mjs` |
| `public/src/core/publication-meta.js` | 旧发布登记弹窗无入口调用；后端 `/api/article-publications` 作为公开接口保留 |

## 前端连带清理

`public/src/core/publication-meta.js` 是唯一打开 `#publication-dialog` 的脚本。删除该模块时，一并移除了只服务它的页面元素与样式：

- `public/index.html`：`#publication-dialog` 弹窗模板。
- `public/styles/editor-themes.css`：`.publication-dialog`、`.publication-status-strip`、`.publication-form-grid`、`.publication-footnote`、`.publication-meta-summary` 及其移动端规则。
- `public/styles/tokens-base.css`：上述摘要状态使用的 5 个颜色 token；并由 `npm run build:styles` 重新生成 `public/assets/styles/common.css` 与 `public/assets/styles/editor.css`。

## 导出符号复核

对 `server/` 与 `public/src/` 的导出符号做全局引用计数后，约 225 个导出未在其它代码文件中出现；其中 36 个在声明文件内也没有再次使用，其余则仍被文件内部使用、只是导出多余。这 36 个中包括 `runSocialCardPipeline`、`generateDiscussionResearchLegacy`、`recommendCreativeAngles` 和 `server/features/research/index.mjs` 的 4 个冗余别名导出。它们可能是插件/外部契约或旧实现，不能只凭静态引用计数删除，本轮未处理，留待逐项确认。

## 接口保留范围

- `/api/batches/:id/ai/*` 仍由创作记录页面调用，旧采集批次的 410 响应用于明确提示已下线。
- `/api/radar/ingest` 等雷达接口包含外部采集与运维入口，页面无直接引用不足以证明废弃。
- `/api/writing-material-plans` 已无素材页入口，仍有公开文档及端到端测试使用。保留接口和历史数据，后续停用需同步迁移调用方及契约。
- 事件、评分和图文模板指标接口仍有公开文档，保留供运营校准使用。
- `/api/article-publications` 的前端旧登记弹窗已移除，但 `API.md` 仍有公开文档且服务端路由保留，待后续契约迁移时一并决定是否下线。

本次未采集外部客户端使用量，无法确认上述公开接口是否已停止被调用。
