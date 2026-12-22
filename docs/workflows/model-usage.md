# 模型用量与内容效果当前流程契约

## 用户目标与范围

任务日志 → 生产用量与效果。查看留存模型调用的累计耗时、用量、费用估算、重复输入和关联发布反馈。计费范围仅覆盖进入本工作台审计库的调用。

## 入口与实现

[日志页](../../public/src/views/usage.js) 按需请求 [GET /api/system/usage](../../server/platform/http/routes/system-routes.mjs)。[审计仓库](../../server/platform/persistence/repositories/runtime-audit-repository.mjs) 读取留存上限内的调用、终稿、已确认或自动匹配的文章指标和近 14 天非运行中订阅记录。

## 阶段与数据流

1. [网关](../../server/platform/llm/gateway.mjs) 将纯文本消息和主要采样选项的 SHA-256 摘要存入 output_budget_json。工具、联网、图片请求和无摘要的历史记录不参与比较。
2. [统计服务](../../server/platform/jobs/usage-report.mjs) 按创作记录和候选归类。无候选的 daily- 用途归早报，其他单列。相同范围、阶段、用途、服务、模型和输入摘要的成功调用从第二次起计重复。重复可能是主动重跑。
3. [浏览器](../../public/src/views/usage-model.js) 按服务与模型的当前人民币费率计算（输入量 × 输入单价 + 输出量 × 输出单价）/ 1000000。输入输出字段缺失或合计为零时单列预估输入。缺价、缺用量不计费。阶段耗时累计模型调用延迟，含重试，可能并行。
4. 终稿路径匹配索引后取最近已匹配的微信数据。账号建议来自最新内容反哺快照，继续沿用[人工确认流程](content-feedback-adjustments.md)。订阅成功率按 success / 非运行中记录数计算，空结果另计。

## 入口间差异

[热点打标](../../server/features/research/llm/shared-tag-request.mjs) 仅共享同网关并发的完全相同请求，强制执行绕过共享，成功或失败均清除。不会按历史摘要自动重用文章。外部 Agent 自行调用模型的开销未进入本地网关，无法从本地统计推算。

## 产物与验证

无需迁移。费率保存在当前浏览器 workbench.model-rates.cny.v1，变更后重算留存范围。测试见 test/usage-report.test.mjs、test/gateway-output-retry.test.mjs、test/typeset-gate.test.mjs。

## 变更触点

调用留存策略、网关用量字段、反馈匹配状态、早报用途与计价单位变化时同步更新查询、聚合及页面说明。
