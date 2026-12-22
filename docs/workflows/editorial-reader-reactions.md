# 编辑室评论区观察

## 用户目标与范围

备料时获取少量公开评论，帮助发现读者关注点。评论保留来源链接，仅代表发言者观点，不作为事件事实证据。

## 入口与实现

- 编辑室备料与补抓使用 `POST /api/candidates/:id/source`，由 [路由](../../server/platform/http/routes/article-routes.mjs) 调度。
- [公开来源适配](../../server/features/articles/application/public-reader-reactions.mjs)识别 HN 讨论及 Bluesky 帖子。普通公开文章可通过 HN 搜索按 URL 精确匹配讨论。带查询参数的文章地址不发送给搜索服务。
- [编辑室页面](../../public/src/views/editorial.js)展示评论来源、样本与失败状态。

## 阶段与数据流

1. 每次最多处理五条来源，优先处理缺少成功缓存的来源。HN 读取直接回复，Bluesky 读取帖子线程的直接回复，每条来源最多保留十二条。
2. [缓存](../../server/features/articles/application/reader-reactions-cache.mjs)写入 `data/reader-reactions-cache/<hotspotId>.json`。失败保留错误，下次备料可重试。补抓可刷新已有结果。
3. [事件来源组](../../server/features/research/application/event-fact-service.mjs)读取缓存，编辑室模型接收带归属的评论样本。没有匹配讨论时返回空结果，评论失败不阻止对话。

## 入口间差异

X 仍使用原有采集器配置。HN 与 Bluesky 使用公开接口，无需配置密钥。普通文章的 HN 匹配可能无结果，Bluesky 需要对应帖子链接。

## 产物与验证

运行 `node --test test/public-reader-reactions.test.mjs`。

## 变更触点

备料路由、公开来源适配、缓存、事件来源组和编辑室展示。
