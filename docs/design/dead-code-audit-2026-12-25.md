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

## 导出符号与局部死代码

用 acorn AST 对 `server/` 与 `public/src/` 的导出符号做全局引用计数，并逐轮重扫，处理了首轮 225 个及连带出现的未使用导出：

- 文件内也无引用的死声明（如 `runSocialCardPipeline`、`generateDiscussionResearchLegacy`、`recommendCreativeAngles`）整体删除。
- 文件内仍在使用的导出只去掉 `export`，保留内部调用。
- `server/features/research/index.mjs` 等文件的冗余别名导出、未使用 specifier 从 export 列表移除。
- 删除或收口导出后再扫描 import 与顶层本地声明，清理了 68 个未使用 import 和 57 个无引用顶层声明（含级联产生的 `socialCardUsageAudit`、`writeFile`、`addArtifact` 等）。

最终复扫：`server/` 与 `public/src/` 的未使用导出为 0，未使用 import 为 0，无引用顶层本地声明为 0。模块可达性复核仅剩文档示例、由构建/子进程/浏览器动态加载的入口与 `public/vendor/` 第三方文件。

## 旧流程单测清理

删除 6 个只断言已移除的 `runSocialCardPipeline` 旧实现源码形状的测试：

- `test/social-card-p2.test.mjs`：5 个（版式白名单 ESM 绑定、构图退化顺序、软密度放行顺序、重复修复轮次、内容补充回滚）。
- `test/social-card-observability-phase3.test.mjs`：1 个（事实候选索引持久化）。
- `test/social-card-p2.test.mjs` 另外移除了 2 处针对已删除 `watchSocialJob` 的断言；当前生成按钮门禁、稳定节点引用与等待状态测试保留。

旧配置迁移、旧数据兼容、旧地址回落和已下线入口返回 410 的守卫测试仍覆盖现存兼容路径，未按旧流程删除。

## 接口保留范围

- `/api/batches/:id/ai/*` 仍由创作记录页面调用，旧采集批次的 410 响应用于明确提示已下线。
- `/api/radar/ingest` 等雷达接口包含外部采集与运维入口，页面无直接引用不足以证明废弃。
- `/api/writing-material-plans` 已无素材页入口，仍有公开文档及端到端测试使用。保留接口和历史数据，后续停用需同步迁移调用方及契约。
- 事件、评分和图文模板指标接口仍有公开文档，保留供运营校准使用。
- `/api/article-publications` 的前端旧登记弹窗已移除，但 `API.md` 仍有公开文档且服务端路由保留，待后续契约迁移时一并决定是否下线。

本次未采集外部客户端使用量，无法确认上述公开接口是否已停止被调用。
