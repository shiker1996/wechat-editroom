# 文章交付检查当前流程契约

## 用户目标与范围

从编辑器检查已保存的普通终稿或早报终稿，确定下一步和能沿用的产物。不会主动生成、发布或访问外链。

## 入口与实现

- [编辑器](../../public/src/views/editor.js) 的发布检查和[排版页](../../public/src/views/preview.js) 调用 [GET /api/documents/:id/delivery-check](../../server/platform/http/routes/media-routes.mjs)。
- [排版资格](../../server/features/articles/application/typeset-eligibility.mjs) 在查询时关闭 lint 写回。[交付检查](../../server/features/articles/application/delivery-check.mjs) 读取配图清单、封面报告与排版版本。

## 阶段与数据流

1. 本地修改先保存，终稿核对审核、文件、标题。发现服务器版本变化时提示重新载入，查询异常可重新检查。
2. [检查列表](../../public/src/views/delivery-model.js) 区分必要项和建议。审核失败按原因编辑、设置或复审，排队中的任务继续轮询。缺图跳至同一文稿的排版页，封面单独处理。
3. 正文或配图清单变化后提示重新排版。缺版本记录或 HTML 被改动时提示核对。封面只比对报告标题与文件时间，不触发排版失效。字数目标、质量建议、封面为提醒。

## 入口间差异

[内部排版](../../server/features/articles/application/typeset-pipeline.mjs) 与外部排版接口通过各自的 HTML 检查后记录版本。内部本地模式另记录需要在公众号替换的图位数。外部排版接口面向普通候选。编辑器检查不替代提交排版时的服务端门禁。

## 产物与验证

工作目录 typeset-version.json 记录正文、图片清单、文章视觉方案与 HTML 的 SHA-256。仅验证文件版本，未检查 CDN 可达性、图像语义或公众号后台替换结果。运行 node --test test/typeset-gate.test.mjs test/typeset-preview-refresh.test.mjs test/editor-autosave.test.mjs。

## 变更触点

终稿资格、图位状态、封面报告、两条排版写入路径及前端提示需同步检查。参见[复审恢复](article-failure-recovery.md)和[配图交付](article-image-delivery.md)。
