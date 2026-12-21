# 热点雷达当前流程契约

## 用户目标与范围

在工作台的「热点雷达」浏览跨批次素材，选中同一个事件的多个链接，确认后建立一个突发专题。互不相关的事件应分别建专题。雷达本身不调用模型，不创建普通批次，不改变原有采集源的批次选择。

## 入口与实现

- [雷达页面](../../public/src/views/radar.js) 在「采集设置」里选择立即采集或定时间隔。新来源默认仅手动。
- [后台服务](../../server/features/collection/application/radar.mjs) 内置 Hacker News，使用 Algolia 最新 100 条 story。启用的直连 RSS 和 Reddit 订阅复用插件，遵守插件开关。Reddit 使用现有浏览器配置。不同轮次之间超出上游返回数量的内容可能漏采。
- [系统路由](../../server/platform/http/routes/system-routes.mjs) 接收 X 和公众号推送。沿用[外部采集鉴权](../external-collection-ingest.md)，在本机带会话 CSRF 请求头及 Bearer 令牌 POST 到 `/api/radar/ingest`，无需 batchId。请求示例

```json
{"channel":"wechat","sourceId":"demo","sourceName":"示例号","items":[{"title":"示例文章","url":"https://example.org/news"}]}
```

## 阶段与数据流

1. [服务启动](../../server.mjs) 在工作区 SQLite 中幂等创建独立表。普通模式启动即检查到期来源，之后每分钟检查。关闭服务后暂停，演示模式不调度。定时设置和最近采集结果保存在 radar_schedule。批次正在采集时调度让行，已开始的任务不会被打断。
2. 按规范化链接写入 radar_items，在 radar_origins 记录各来源。无效链接整次回滚。失败显示原因，下次到期重试，也可手动刷新。默认展示最近 24 小时首次发现的素材，全部素材按发布时间倒序，无发布时间使用首次发现时间。每页 50 条。
3. 加入选题篮会持久化 picked 状态。「建立专题」把篮中全部素材带入[原有专题表单](../../public/src/views/batch-drawer.js)，可编辑标题、链接、背景及文章或图文方向。提交成功后进入批次抽屉。取消、提交和删除批次均保留素材及选中状态，按需手动移出。素材随工作区数据库备份，无自动清理。

## 入口间差异

定时与手动采集共用 refresh。外部推送经令牌校验和标准化后共用 save，不参与定时调度。原有批次推送仍要求 batchId。没有新增 CLI、MCP 或 Agent 工具。

## 产物与验证

在工作台打开 `#radar`，首次使用可手动采集 Hacker News。运行 `node --test test/radar.test.mjs test/breaking-batch.test.mjs test/navigation-groups.test.mjs`。

## 变更触点

同步检查 [HTTP 契约](../../API.md)、雷达页面、调度服务及既有突发专题表单。
