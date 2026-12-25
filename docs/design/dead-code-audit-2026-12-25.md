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

## 接口保留范围

- `/api/batches/:id/ai/*` 仍由创作记录页面调用，旧采集批次的 410 响应用于明确提示已下线。
- `/api/radar/ingest` 等雷达接口包含外部采集与运维入口，页面无直接引用不足以证明废弃。
- `/api/writing-material-plans` 已无素材页入口，仍有公开文档及端到端测试使用。保留接口和历史数据，后续停用需同步迁移调用方及契约。
- 事件、评分和图文模板指标接口仍有公开文档，保留供运营校准使用。

本次未采集外部客户端使用量，无法确认上述公开接口是否已停止被调用。
