# 素材中心当前流程契约

> 对应[第四阶段技术方案](../design/material-center.md)。迁移 58/59；核心 4A/4B 与 4C/4D/4E 主干已实施。未完成项见末节。

## 当前范围与入口

- 导航“素材中心”是统一素材库入口（`public/src/views/library-center.js`），保留“素材入箱”原流程不变。素材中心只在编辑明确保存/上传时入库，不自动启动研究、抓取外链、下载图片或发布。
- API 前缀 `/api/library`，由 `server/platform/http/routes/library-routes.mjs` 注册；业务实现 `server/features/materials/application/library-service.mjs`；持久化迁移 `server/platform/persistence/material-library-schema.mjs`。账号固定由服务端当前上下文 `default` 解析，不接受客户端声明。
- 首版支持：手动文字/链接、收件箱条目（`collection_inbox` 历史 revision + 选区摘录）、批次热点（`hotspots` + raw 摘要）、全局事件卡（factRev/cardRev/证据/说法）、失效前研究报告（结论/证据清单/反方/未知项）；本地图片受控上传；已有 `writing_materials` 回填适配器尚未实现。

## 版本、来源与去重

- 素材 `library_materials` 与不可变版本 `library_revisions` 分离；`current_rev` 指向当前版本，`row_version` 仅用于元数据并发。追加内容（`POST /items/:id/revisions`）要求 `baseRev`，生成 rev+1，旧版本只读。追加版本完整继承：原 `blob_id`、当前权利记录（**包括结构化 `channels_json`，不得因标题/图注修改放宽渠道授权**）以及 `library_origins` 原始来源链（保留原 `origin_rev` 事实版本、锚点与 `library_revisions.snapshot_json` 中的证据范围）。只有明确重新采纳来源时才更新事实快照。
- 来源唯一键=`account + originKind + originId + originRev + anchorHash`。同来源版本同选区重复收藏复用原素材；同页不同摘录或不同源修订独立保存；同 URL 不直接合并。
- 事件卡快照冻结 factRev/cardRev/所选 claimIds/evidenceIds 及各自内容摘要；报告快照冻结 reportId/version/factRev/所选 finding/证据清单；不反向修改上游事件或报告。
- 收件箱/热点/报告再次收藏时若源版本变化，previewHash 复核失败返回 409；报告事实版本落后或证据失效时只保存为 `report_stale` / `needsReview` 资料，不作为当前核实事实。

## 文件与权利

- 图片上传校验真实 PNG/JPEG/WebP 文件签名，限制 20 MiB、4000 万像素；先写随机临时文件、同卷 rename 原子落位，再登记 ready blob。拒绝 SVG/伪装文件；不删除用户原始文件。
- `library_blobs` 以账号+digest+size 去重，受控目录 `data/material-assets`，存储相对 key；外部只接收 blob ID，不暴露绝对路径。
- 权利记录 `library_rights` 按素材版本追加，与文件字节及素材身份独立。同一图片多次上传共享 blob，但每个素材分别记录授权；`illustration`/图片交付要求 `self_owned` 或 `authorized` 且未过期，未知/到期/禁止会阻止新清单写入并生成待复核提示。

## 素材集、清单与复核

- 素材集 `library_sets` 每次更新生成新 `set_rev`，成员固定 materialId+revision+role+note+caption；提交 `expectedRev`，冲突返回 409 与最新版本。旧 rev 与旧清单保留。
- **作品必须真实存在且修订当前**：`GET /targets` 返回可绑定文章草稿文档与图文故事板及其 revision；`previewSelection` 用 `resolveTarget` 校验存在性与 revision（缺失 422、过期 409、不存在 404）。previewHash 包含目标修订、成员版本/内容摘要、blob、来源复核状态与完整权利记录（ID、状态、范围、署名、凭据、有效期、当前可交付性），权利/事实/成员/目标任一变化都会使旧预览提交失败。
- `selections/preview` 校验目标、成员版本、事实/报告有效性、权利与文件可用性（同一套 `requiresRightsCheck` 规则覆盖图片素材与 illustration/reference_image 角色，交付前检查 blob ready 且文件存在）；有阻断项默认拒绝写入。`selections` 以 requestId 幂等，**清单、明细、使用记录、真实目标写入与绑定状态在同一个 SQLite 事务内完成**：成功后清单 bound、使用记录 adopted，并保存绑定后的 `boundTargetRevision`；任一步失败（包括最后状态更新）整体回滚，文章、文档修订、清单与使用记录均不残留半成品，requestId 可重试。同一素材版本可用于多个作品，各自保留记录。
- **文章绑定改为独立数据库字段（迁移 59/60）**：文章与图文采用一致设计，均不把素材引用写入正文。文章草稿适配器在同一事务内更新 `documents.library_bindings_json` 与 `updated_at`，保存 manifestId、素材版本、角色、图注、blobId、绑定时间；不改正文、不新增 document_revisions、不影响审核/排版哈希。只允许 draft/daily-draft，不直接改写终稿。图文故事板继续更新 `card_editorial_sessions.library_bindings_json`，不改故事板页面与现有排版审计。绑定后目标 revision 变化（文章 revision 包含 bindings 摘要）。
- **历史 Markdown 标记安全迁移/兼容**：迁移 60 将旧版追加在正文中的单标记区块从 documents.content 搬移到 library_bindings_json（legacy 标记），正文哈希恢复为绑定前内容。`library-reference-block.mjs` 仅在确有引用区块时改变内容：无引用文本逐字符原样返回（保留尾部空白/连续空行/CRLF）；成对标记 `<!-- library-manifest:ID -->…<!-- /library-manifest:ID -->` 只移除标记范围；历史单标记只识别旧版固定结构（标记 + `### 素材引用` + `- [...]`/`  >`/`  来源：` 行），遇到 `## 结论` 等任何新增正文立即停止，绝不吞正文。审核、标题、排版、导出全部恢复使用原始正文与原始哈希。
- **目标查看/编辑器展示**：`GET /api/library/targets/article/:id` 与 `/social_cards/:id` 返回 `libraryBindings`（及遗留 `boundBlocks`）。素材中心“打开目标作品查看素材”读取并展示独立绑定记录；图文编辑器（`social-editor.js`）消费 card-editorial 响应中的 `libraryBindings` 并在顶部单独显示。文章正文不再包含内部引用，编辑器/排版/导出无需过滤正文。
- 前端素材中心接入完整交付流程：列表勾选多条素材 →“交付所选到作品”→ 选择 `/targets` 返回的文章草稿/图文故事板 → 按素材设置角色（证据/背景/观点/反证/参考图片/插图）与图注 →“预览授权与风险”展示阻断项/提示与 previewHash →“确认交付”调用 selections → 展示绑定清单/目标新修订 →“打开目标作品查看素材”读取目标中的 libraryBindings。**目标切换、角色或图注修改会立即清空旧预览并移除确认按钮；确认提交前再次比对当前表单与已预览 payload，不一致则要求重新预览**。授权、目标修订或证据变化时旧预览提交同样会失败并需重新预览。
- 旧清单不因素材集移除成员、素材归档、追加版本或事实更正而自动改写。`manifests/:id/diff` 比较冻结内容与当前版本/权利；`syncReviews` 与交付预览共用权利规则：任何图片素材（即使角色为默认 background）或 illustration/reference_image 角色在授权到期/撤销时都会生成 RIGHTS_UNAVAILABLE；同时按来源事件 factRev、报告当前失效状态生成 FACT_CHANGED / REPORT_STALE / REPORT_EVIDENCE_INVALID 等复核项。
- `reviews/:id/resolve` 记录 `keep_historical`、`replace`、`supplement`、`unlink`、`dismissed` 等决定，不自动修改目标草稿或历史清单。

## 未完成/边界

- 图文故事板适配器当前只写 `library_bindings_json` 引用记录，不自动向页面 HTML 插入图片或改写 `card_plan_json`；文章适配器只写独立绑定记录，不改正文、不自动生成段落或改换标题。自主写作/其他草稿目标尚未接入。浏览器端真实交付 E2E 尚未执行（仅接口/服务测试与前端接线静态断言）。
- 尚未实现历史 `writing_materials`/文章图片/图文产物的批量只读盘点与回填、图片物理清理/备份恢复工具、缺失原图重传修复、后台缩略图任务；素材集历史版本查询目前仅通过已冻结清单回查。
- 未做万级素材/千图性能基准、浏览器端 E2E、真实模型联网验收；素材中心首版仅 Web 开放，未开放外部 Agent 工具。

## 验证

- `test/library.test.mjs`：文字/链接/收件箱/事件/报告收藏、来源与摘录去重、版本与历史回查、检索/收藏/归档、图片去重与授权独立、阻断与补授权、素材集版本冲突、清单冻结/幂等、多用例使用记录、权利到期复核、事实更正复核与历史保全、旧报告作为待复核资料、短帖不支持。
- 相关回归：`test/opportunities.test.mjs`、`test/tracked-events.test.mjs`、`test/material-assessment.test.mjs`、`test/material-brief.test.mjs`。
