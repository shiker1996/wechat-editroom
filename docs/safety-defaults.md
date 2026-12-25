# 安全默认值：超时、重试、并发与预算

> 类别：现状。列出模型与信息工具的默认护栏及覆盖方式。默认值改动需同步本文（`test/example-config-sync.test.mjs` 会把 `config.example.json` 与 `server/platform/core/config.mjs` 钉死）。

## 模型调用（server/platform/llm/）

| 护栏 | 默认值 | 覆盖方式 |
|---|---|---|
| 单次请求超时 | `requestTimeoutMs: 300000`（5 分钟；推理模型长输出较慢，超时错误会明确提示） | `config.local.json` |
| 输出预算 | 按用途 16 组画像（如 typeset-html 8000/12000、editorial-room 3500/6000，`server/platform/llm/output-budget.mjs`） | 代码内画像 |
| 截断重试 | `finishReason=length` 时带「压缩输出」提示自动重试一次；adaptive 画像自动扩容重试 | 不可关闭 |
| JSON Mode 降级 | 服务商返回 400/422 时自动去掉 `response_format` 重试（`server/platform/llm/gateway.mjs`） | `llm.providers.*.supportsJsonMode` |
| 上下文预算 | `contextWindow − 输出预算 − safetyReserve`；超出时先 LLM 摘要老消息（不新增事实），仍超才丢弃最老消息，**不静默截断**（`server/platform/llm/context-manager.mjs`） | `llm.providers.*.contextWindow` |
| 打标并发 | `taggingChunkSize` / `taggingConcurrency`：deepseek、kimi 8/6，minimax 2/4 | `config.local.json` 或设置页 |
| 事件卡并发 | 每批 3 个事件、并发 4（`eventCardChunkSize` / `eventCardConcurrency`） | `config.local.json` |
| 联网搜索降级 | 服务商无原生 webSearch 且 `tavily.enabled` 时注入 Tavily 结果（`maxResults: 5`） | `config.local.json` |
| 调用审计 | 每次调用（含失败与压缩）写 `model_calls` 表（provider、purpose、tokens、耗时、输出留档，仅保留最近 2000 条） | 不可关闭 |

未配置任何 API Key 时界面与 AI 功能明确降级，不会静默失败或隐式试用未授权服务商。

## 用户交互 Agent（server/platform/agent/）

编辑室、自主写作和自定义图文对话共用以下回合预算。它覆盖“读取资料 → 段落检索 / 联网搜索 → 更新表单 → 回复”的常见链路，同时保留防止异常循环的硬上限。

| 护栏 | 默认值 | 覆盖方式 |
|---|---:|---|
| 模型步骤 | `maxModelSteps: 6` | `config.local.json` 的 `conversationAgent`；运行启动后冻结到 generation snapshot |
| 工具调用 | `maxToolCalls: 10` | 同上 |
| 并行工具调用 | `maxParallelToolCalls: 3` | 同上，硬上限为 4；模型一次返回更多原生调用时，运行器按该值拆批执行，不再因单个响应的调用数超过并行度而整轮失败 |
| 单次工具结果 | `maxToolResultChars: 12000` | 同上 |
| 工具结果总量 | `maxTotalToolResultChars: 64000` | 同上 |
| 对话超时 | `timeoutMs: 600000`（10 分钟），硬上限 900000 | 同上 |
| 重复工具调用 | `maxDuplicateCalls: 1` | 固定护栏，不提供关闭入口 |

达到步骤、调用或结果字符预算时，Agent 返回 `limit`；路由会把失败 / 限制事件传给页面，编辑室保留可见提示。总耗时预算耗尽时会取消仍在进行的模型请求（包括流式思考），并以 `AGENT_BUDGET_EXCEEDED` 结束本轮。checkpoint 可用于后续恢复，但恢复仍继承原运行快照，不会自动套用修改后的默认值。视觉文档 Agent 使用独立预算，不适用本表。

## 信息工具（server/platform/tools/、plugins/、collectors/）

| 护栏 | 默认值 | 覆盖方式 |
|---|---|---|
| 远程插件超时 | `timeoutMs` 强制 1000–30000ms，超出拒绝安装（`server/platform/tools/remote-package-manager.mjs`） | Manifest 声明 |
| 远程插件响应上限 | `maxResponseBytes` 钳制 1 KB–2 MB，默认 1 MB | Manifest 声明 |
| 内网拒绝 | 远程插件与 url-fetch 的目标解析到本机 / 内网 / 保留地址一律拒绝（`server/platform/tools/remote-adapter.mjs` `privateIp`） | 不可关闭 |
| 网页抓取 | 限制 DNS、重定向、响应体大小与超时；失败标记 `partial/error` 进入 RESEARCH_FIRST，不拿模型常识补 | 代码内置 |
| Firecrawl 升级阈值 | 质量分 < 55 才调用 Firecrawl（计费）；RSS 摘要 ≥ 800 字免抓，≥ 200 字可兜底（`sourceFetch.*`） | `config.local.json` |
| Reddit 采集 | CDP `navigationTimeoutMs: 30000` | `config.local.json` |
| RSSHub | 启动等待 `startupTimeoutMs: 180000`，失败只记日志不阻塞主流程 | `config.local.json` |
| Firecrawl MCP | 单次 RPC 超时 45 秒（`server/platform/integrations/firecrawl-mcp.mjs`） | 代码内置 |
| GitHub API | 限流感知（剩余 / 重置时间展示在设置页），缓存降级，缓存命中计数 | 环境变量 `GITHUB_TOKEN` |
| 外部写入 | CDN 上传需显式按钮或排版开关；`external-write` 插件需 manifest 声明 + 技能授权 + 执行审计标记（`server/platform/tools/policy.mjs`） | 不可绕过 |

设计原则：默认值按「最慢可接受、最少外部调用、失败可观测」设定——超时都有上限、重试都有次数、并发都有封顶、计费动作都有审计或显式触发。
