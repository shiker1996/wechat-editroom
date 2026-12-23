# 热点雷达当前流程契约

## 用户目标与范围

「热点雷达」是应用默认首页（无 hash / 未知路由回落 `#radar`，侧栏工作区第一项，`Ctrl+1` 与桌面菜单第一项也指向雷达），用于每天打开先看新热点、选事件开始创作；创作总览保留为继续当前创作记录与查看进度的次级入口。在「热点雷达」持续获取跨创作记录素材，把同一事件归在一起；再按账号定位判断**创作价值**，与独立计算的**传播热度**并列展示。用户可以从事件或选题进入原有创作流程。雷达本身不运行打标、研判、调研或写作，但提供两条交接：深度文章加入**创作记录**，复用常规创作记录的打标、事件卡、全量联网深研与 v4 评分；快评、贴文和图文进入**突发快评/图文**，使用独立事实基座与文章、图文、贴文评分。

常规雷达事件归组后、目录标签/事件卡与创作价值评估前，统一执行[证据补证阶段](./evidence-readiness.md)：抓取 GitHub 仓库元数据/README 与来源正文，写入 `radar_evidence_snapshots`，后续雷达价值、图文预选、创作记录懒回填和外部交接共用同一快照。手动“补充详情”与 `Radar.analyze` 自动补证都收敛到这份快照。

## 入口、来源与调度

- 对存在肯定关系但配对不全的两组报道进行二次复核。每次最多覆盖 12 条证据，有版本冲突或高置信否定时阻止归并。模型须确认所有成员、同一次发生且置信度至少 0.95。复核结论按两组成员指纹缓存，不覆盖原配对判定。
- 抽屉的来源核对区显示本版新增来源、正文及长摘要数、原文链接、来源增量和未成功的抓取。批量调用同一接口时按事件去重，默认每组最多 9 个事件、抓取最多并发 3 个事件（`config.radarEnrich.maxBulkEvents/maxConcurrentEvents`），不自动触发全榜抓取。
- 在事件中点击「补充详情」，先复用已有的长摘要（阈值取 `config.sourceFetch.rssContentMinChars`，默认 800 字符），对需要联网的链接按已知发布方域名与主题、项目仓库及论文原文优先，再按事实、混合、观点、热度顺序，**通过现有 `fetchUrlContent` 能力入口（`cap_content_url_fetch` / `web-page` 槽位）**抓取。抓取路由与升级策略完全沿用 URL 抓取插件配置和 `sourceFetch`：RSS/长摘要 / GitHub API·README / Python 本地 / 按质量阈值升级 Firecrawl（计费），并写入统一工具执行审计；域名标签只表示来源类型，不能替代事实核对。抓取预算由 `config.radarEnrich` 配置：`perEventFetchLimit`（默认 `0` 不限制；设为 N 则每次点击每事件最多联网尝试 N 个链接）、`dailyFetchLimit`（默认 `0` 不限制；设为 N 则每 UTC 日全站最多 N 次尝试）、`failureCooldownMs`（默认 3600000，失败冷却；`0` 不冷却）、`maxContentChars`（默认 30000）；默认不设次数上限，需要控成本时再配置。直连 RSS 仅在雷达任务优先保留较长的正文，创作记录沿用原摘要。
- 正文独立存入 `radar_details`，每条最多 `maxContentChars`（默认 30,000）字符；表与预算表 `radar_detail_budget` 由 schema 迁移 v56 管理（既有运行时表数据保留）。证据区只返回状态、长度和失败原因，`method` 记录实际抓取方式（`python`、`github-api`、`firecrawl-mcp` 等）或 `material`（复用长摘要）。事件卡最多选 8 条，每篇正文取前 1,800 字符，按输入指纹复用配置模型的结果。新增成员做增量合并，原成员补正文时重算这一张卡，失败保留旧版。重复点击会继续处理剩余链接，已成功的 URL 在素材存续期内不会主动重抓；失败在冷却后可重试。模型调用可能计费。
- [雷达页面](../../public/src/views/radar.js) 提供为我推荐、热榜、事件、最新动态、全部素材、我的关注和选题篮。列表顶部的「列表口径与统计」默认折叠，展开状态跨自动刷新保留；雷达工具栏保留「采集源管理 →」入口，不直接渲染采集设置面板。修改素材角色、选题与反馈都会持久化。
- [后台服务](../../server/features/collection/application/radar.mjs) 内置 Hacker News 最新与热门讨论；「采集源管理 → 对应来源行的雷达设置」（`public/src/views/radar-source-settings.js`，读 `GET /api/radar/sources`）同时展示全部内置与外部采集源，包括已停用来源。已启用的直连 RSS、RSSHub、Reddit、X 搜索、微信公众号、GitHub 项目发现和论文雷达复用各自原采集插件并按单源采集；停用来源只读展示，不参与定时或手动抓取。不同轮次超过上游返回数量的内容仍可能漏采。
- 来源模式：`manual`（默认）、`auto`（自动发现）、`heat`（仅提供热度）、`push`（外部推送）。已启用的内置采集源均可选择 `manual`、`auto` 或 `heat`；`push` 仍保留给通过外部接口推送、且不在本机采集源目录中的来源。旧调用 `configure(key, minutes)` 仍以固定间隔运行。
- `auto` / `heat` 默认 `adaptive=1`：每分钟检查到期来源，按近七天已成功运行的平均新增产出调整当前间隔，每天最多重算一次。有持续新增会缩短到下限，连续没有产出会拉长到上限；不同来源类型上下限见 `adaptiveMinutesFor`。每次实际运行写入 `radar_runs`（新增、读取数、耗时、状态、错误），最近结果同步保存在 `radar_schedule`。创作记录采集进行时调度让行。
- [系统路由](../../server/platform/http/routes/system-routes.mjs) 接收 X 和公众号推送。沿用[外部采集文档](../external-collection-ingest.md)，在本机带会话 CSRF 与 Bearer 令牌 POST `/api/radar/ingest`，无需 batchId。顶层 `role` 作为新来源默认角色，条目 `role` 覆盖该条。

```json
{"channel":"wechat","sourceId":"demo","sourceName":"示例号","role":"opinion","items":[{"title":"示例文章","url":"https://example.org/news","role":"heat"}]}
```

## 素材、来源角色与去重

- [文章身份规则](../../server/features/collection/domain/radar-item-identity.mjs) 与 [雷达入库](../../server/features/collection/application/radar.mjs) 分层匹配。优先使用公众号长链的 `__biz + mid + idx`、可识别的文章短码、头条热榜或文章 ID、来源范围内的外部 ID，再匹配规范化 URL。没有匹配时，只有同来源、规范化标题一致、摘要一致且至少 30 字符、发布时间相差不超过 6 小时且已知身份无冲突，才合并为同一素材。
- 命中已有素材时更新最后发现时间和较长摘要，保留来源及新身份别名。启动时从已有 URL 补建身份索引，不删除历史重复素材或改写其引用。多个来源写入 `radar_origins`；没有批外键依赖，删除创作记录不删除原始素材。无效链接使整次入库回滚。不同来源的独立报道仍由事件归组判断。
- 角色值为 `fact`、`heat`、`opinion`、`mixed`。每个来源有默认角色（HN/Reddit/X 默认热度，RSS 默认事实，公众号默认观点，其余混合）；`radar_items.role_override` 可覆盖单条素材并作用于它的全部来源。`heat` 模式未显式传角色时会采用热度角色。
- 展示口径：`platforms` 是所有来源去重后的平台数；热度公式只让 `heat`/`mixed` 来源贡献平台扩散和素材扩散，`fact`/`opinion` 仍进入角色统计与证据列表，但不伪装为受众关注度。热度=基础 10 + HN 互动最高一条的 `5*log2(1+积分+评论)` + 热度平台扩散 + 额外热度素材 + 衰减；`radar_hn` 只保存当前快照。
- 默认「最新动态」取最近 24 小时首次发现；「全部素材」按发布时间倒序，无日期用首次发现时间；每页 50 条。来源最近采集时间、新增数、读取数、耗时、错误和模式/角色来自 `/api/radar/items.sources`。

## 事件、热度和创作价值

1. [事实提取与归组](../../server/features/collection/application/radar-judgment.mjs) 复用创作记录事实规范化；`radar-facts` 按条目与提示词指纹缓存，`radar-relations` 逐对缓存判断。强规则、缺证冲突和逐对合并保护保持不变；新入库素材会由生产者入队并由消费者自动归组，也可手动重新入队。事件只在当前归组快照内稳定，不属于持久身份。
2. `radar_heat` 在刷新、外部推送、归组后记录每个事件的热度快照（5 分钟桶，保留 14 天）。列表用当前值对比此前快照得到 `previousScore/scoreDelta/trend`；热榜按热度，`rising` 按增量。首次记录不冒充上涨。
3. `GET /api/radar/items` 的事件同时输出 `score`（热度）与 `value`（创作价值）。`value` 由 [创作价值与选题模块](../../server/features/collection/application/radar-insights.mjs) 按账号的 readerProfile、内容支柱、分类等上下文生成：受众匹配20%、实用价值20%、新信息15%、差异化15%、一手证据可得10%、历史新颖10%、形式适配10%，服务端按权重重算总分。历史标题、已有关联创作记录与编辑反馈进入评分上下文；模型未给出有效结果时保留旧评分。
4. 创作价值评估消费只为无缓存或输入指纹变化的事件调用模型，单次最多新评 120 个，分批 12 个；仍有待评候选时队列自动续批，直到清空或发生需要重试的失败。`radar_value.event_digest` 标记评分所依据的事件证据；新增素材/来源角色变化使事件证据改变后，旧值返回 `valueStale=true`、`suggestion=待重评`，不会继续进入当前推荐，自动消费者会重新评估。`suggestion` 是程序根据热度与价值映射的编辑建议（优先创作、深度体验、可以创作、热点观察、暂不创作、待重评、待评估），不是模型事实结论；创作价值达到 `RADAR_RECOMMEND_MIN_SCORE=60` 时建议为“可以创作”或更高行动档。默认「为我推荐」只展示**当前有效、创作价值 ≥ 60、且可归属到账号编辑分类**的事件，按 `recommendScore` 排序；低于 60 分或 `未分类` 的高分事件仍保留在热榜、最新动态与事件全景，但不进入推荐。推荐接口的 `categories/categoryFacets` 只统计推荐子集，计数为 0 的分类与“未分类”不展示；先按分类筛选前完成计数。标签缺失但 `value.category` 可归属时以价值分类展示与计数。创作价值输入不包含热度和趋势，避免传播表现把价值判断带偏。
5. **近期事件目录（第一期）**：`radar-catalog.mjs` 在分析队列完成归组后，用**同一个候选范围**同时生成统一标签（`radar_event_tags`）与事件卡（`radar_event_cards`）：默认 100 个事件，先纳入推荐前 20、近 72 小时热榜前 20 与已关注事件，再按时间补最近事件；两者共用 `selectRadarCatalogTargets`，`RADAR_CATALOG_LIMIT=100`。历史事件组不批量补标；每轮清理共享范围外的旧标签和旧卡。仍在七天窗口且已按需补充详情的事件保留卡片，可单独有卡无标签（`radar_event_card_versions` 版本历史与身份沿革仍保留）。标签输入是该事件已有事实与代表素材，输出受控分类（优先账号编辑分类，未配置时回退常规创作记录同一套 6 个默认分类）、市场范围、风险等级，以及规范化的主体、动作类型、场合类型和关键词；泛称主体（用户/作者/开发者/AI 等）不进入分组，同行主体变体按规范化键合并。事件卡复用常规 `event-card-generator` Skill 与 `generateEventCards`，仅写雷达卡表，`batch_id=NULL` 不伪造生产创作记录。无已抓正文时，RSS 摘要经清洗后最多取 1400 字进入事件卡（避免只截前 300 字漏掉中后段参数/价格等）；`event-card-generator` v1.2.0 要求数字/参数绑定具体对象：只给前代、其他型号或竞品数据时不得归到本次事件主体，应在 `unverified` 写清「本次自身参数未披露，仅有前代/其他型号数据」之类的边界。`RADAR_CATALOG_CARD_VERSION=radar-event-cards-v3` 使新证据预算与归属规则在下一次分析时重算事件卡。两类产物都按事件证据指纹缓存，相同证据不重复调用；新增素材或证据变化只重算对应近期事件，失败项保留状态并在下次分析重试。事件接口附带 `tags`、`eventCard` 及状态；`GET /api/radar/items` 支持 `dimension=who|what|where` + `value` 组合筛选，顶层返回 `categoryFacets`（仅统计已打标事件）与 `dimensions` 分组计数。
6. **事件身份与事件卡版本（第二期）**：`radar-lineage.mjs` 在每次归组后，将当前分析快照（最新 250 条及最近 150 张有效卡片中最多 150 条额外证据，均限近七天，包含单素材事件）与上一次快照按素材重叠对齐：每个当前事件独占一个 `canonical_id`。同一 ID 优先保持身份；改名/扩展沿用可用的原身份；旧快照若存在重复身份，优先由事件 ID 等于该身份的事件保留，其余按素材重叠继承其他可用身份或分配新身份。新身份避开已有身份，下一次归组事务自动修复重复映射，历史卡片版本保留；多个旧事件合并时继承重叠最大的旧身份并记录 `merged_from`，被并入身份标记 `merged`；一个旧事件拆成多个当前事件时，重叠最大的主要子事件保留原身份，其余获得新身份并记录 `split_from`；退出快照的旧身份标记 `inactive`。沿革写入 `radar_event_identities`、`radar_event_evolution`，当前事件 ID → canonical ID 写入 `radar_event_lineage_snapshots`。标签与事件卡统一按 canonical ID 读写，因此事件改名后仍能读取既有产物。
7. **事件卡增量更新**：每次成功生成/更新事件卡都会写入 `radar_event_card_versions`，记录 `revision`、证据素材 ID 集合、`change_kind`（`created` / `baseline` / `incremental_update` / `rebuild_membership` / `replace`）以及新增/移除素材 ID。若新旧素材集合只是**追加**（旧素材全保留且新增素材），把旧卡说法作为待核清单交给事件卡模型，与当前证据对照后输出完整版本，相同事实只保留一次。已知冲突和待核实内容移出已确认事实，旧卡不再直接拼回。雷达专用提示仅注入雷达网关；若发生素材移除、合并/拆分或成员变化，按新证据整卡重建。事件卡 JSON 带 `revision`、`updatedAt`、`evidenceItemCount`，界面显示版本与依据素材数；已有事件卡首次升级时写入 `baseline` 版本 1。历史事件组不补标/补卡；`radar_topics`、关注、反馈、关联创作记录与价值评分等既有消费者暂继续按当前快照事件 ID 存储，未整体迁移到 canonical ID。
8. **事件全景分组时间线**：事件页默认「按维度分组」视图，以当前维度（`groupBy=who|what|where`）形成“主体 / 动作 / 场合 → 时间线事件”分区：只把出现 ≥2 次的分组展示为独立区块，组内事件按时间倒序；其余已打标事件收进「其他已打标事件」。每个事件是紧凑时间条，点击打开右侧事件抽屉。`GET /api/radar/items?mode=events&grouped=1&groupBy=who` 额外返回 `grouped:{dimension,groups:[{value,count,events}],otherEvents,taggedCount,groupedEventCount}`（仍保留原有分页 `items`）；事件卡未就绪的历史素材不进入分组，可通过页面「全部事件」切回平铺分页列表。分类与维度筛选同样作用于分组结果。
9. **标题展示口径**：为我推荐、热榜、事件全景及时间线紧凑事件条在有事件卡时，主标题优先使用事件卡 `conclusion`，并在标题下方以小字保留第一素材原标题；没有事件卡的历史事件仍回退素材标题。事件卡区域的结论不再重复渲染，只在抽屉内保留版本与“时间线与边界”明细，并在抽屉中默认展开。
10. **事件卡就绪榜单**：目录启用后（存在 ready 事件卡），`recommend`、`hot`、`rising`、`events` 四个事件榜单只从 `eventCardStatus='ready'` 且结论存在的事件中过滤、分类、分组和排序；没有事件卡的事件不进入这三个榜单/事件全景（`following` 仍保留关注事件原样视图）。接口返回 `cardOnly=true`、`totalCarded`；分类计数、维度分组和分页总数都只统计事件卡就绪事件。`latest`/`all`/`basket` 仍展示原始素材。
11. **创作记录复用雷达卡直接深研（逐事件复用）**：从雷达导入创作记录时，`radar.curatedSelection` 会把近期目录中的 `radarTags`、`radarCard`、`radarFacts` 附带在创作记录热点上。`curatedRadarReusePlan` 预检每条素材是否具备事件卡+事实（以及是否带雷达标签），创作记录详情返回 `curated_reuse:{total,reusableCards,reuseRadarTags,fallbackTags,needCompletion,allCardsReusable,items}`。自动管线逐事件处理：对可复用素材，把雷达标签（缺失时用事件卡+事实补最小标签）转换成常规热点 `aiTags`，同一雷达事件的素材共享事件键；`ensureBatchEventCards` 直接复用附带的雷达事件卡。`tagBatch` 只对缺少事件卡/事实的剩余热点执行（传入 `hotspotIds`），已复用素材不再重复调用，事件卡模型也只补缺失事件；随后进入常规讨论式深研与候选生成。结果返回 `radarSeeded` 与 `eventCards.generated/cached`。创作记录抽屉主按钮为「开始深度研判」；运行前按 `curated_reuse` 显示「复用雷达事件卡 X/Y」「复用标签 N 条 / 补全最小标签 M 条」与预检说明，不再显示常规创作记录的「还差 N 条完整语义标注」警告；任务轮询刷新时保持复用口径。
12. **资讯列表与事件抽屉**：推荐、热榜、升温最快、事件全景（分组时间线或平铺）和关注列表统一使用紧凑资讯行：默认只展示事件卡摘要标题、时间、推荐建议、分类/地区/风险、主体/动作/场合标签、热度、创作价值及关注/新进展等状态；资讯行内不放置操作按钮、原标题、证据或价值明细。点击资讯行（或键盘 Enter / 空格）打开右侧 `#radar-event-drawer` 事件抽屉（参考编辑部事件页结构）：顶部固定关闭栏；事件头部展示分类/状态徽章、事件卡结论标题、原标题、报道数/来源数/平台数/更新时间与热度/价值评分、创作操作栏；其下粘性页内导航可跳转「事件概览 / 报道时间线 / 时间线与边界 / 热度走势 / 创作价值 / 选题拆解」。事件概览含事件背景、按事件卡 `confirmed_facts` 逐条渲染的「已确认事实」清单（展示全部事实，是唯一的事实清单展示位）、最新进展、各来源补充、未核实/来源分歧的紧凑提示与 `data-drawer-jump="facts"` 跳转、已关联创作档案和事件速览统计，不调用模型新增事实；报道时间线按日期倒序逐条列出全部素材（时间、来源、来源角色、标题、清洗后的摘要、原文依据、正文/长摘要状态、来源角色设置与选题篮操作），不再把素材藏在折叠区；「时间线与边界」默认展开完整事件时间线、全部未核实/来源分歧与证据边界，不再重复已确认事实（卡内无时间线且无边界时显示空态提示）；热度走势含趋势面板与来源构成；创作价值默认展开；选题拆解保留。抽屉内操作（关注、选用、反馈、选题、素材角色/选题篮、补充详情等）完成后列表与抽屉一起刷新；事件消失时自动关闭；Escape/关闭按钮/点击遮罩可关闭。响应式下资讯行改为两行布局，抽屉头部改为单列、导航横向滚动、报道时间线压缩时间列。
13. **热度趋势与证据边界**：资讯行热度列展示迷你趋势折线（SVG）与状态标签：升温显示红色 `+N`、回落显示绿色 `−N`、变化在 ±4 内显示「持平」、无上一快照显示「首次」；悬停/无障碍名称给出上次热度、当前热度与差值。事件抽屉的评分板带趋势胶囊，并在事件卡下方展示独立的「热度趋势」面板：标题、涨跌徽章、文字解释、上次/当前热度与趋势折线，数据来自列表已有的 `previousScore`、`scoreDelta`、`trend`（阈值：≥+5 升温、≤−5 回落，其余持平）。事件卡的 `unverified` 与 `disagreements` 不再和已确认事实混排，而是用琥珀色虚线边框 + 盾牌图标 + 待确认数量的「证据边界」区域单独呈现：未核实与来源分歧分列、每项有独立空心圆/菱形标记；资讯行 meta 同步显示「未核实 N」「分歧 N」虚线徽章，折叠摘要显示边界计数。该区域只做证据层级提示，不改变事件卡内容或评分。

主体标签以当前事件的归组标题和主当事方为依据。多事件早报中其他事件的主体不会从素材事实列表追加到当前事件。生成时校验主体，读取旧标签时也过滤无法与当前事件匹配的主体；标签版本 v3 在下一轮分析时刷新缓存。事件全景和主体筛选使用同一份过滤后的标签。

## 选题、关注、历史关联与反馈

- **选题分层**：`radar_topics` 是事件衍生的持久对象，一个事件可由 `POST /api/radar/topics` 拆出 1–3 个标题、命题、角度、读者收益与建议形式不同的选题。采用选题（`topic-select`）会选中对应事件的素材进入选题篮；再次拆解保留已采用的选题。
- **选题篮 / 两条出口**：[雷达页面](../../public/src/views/radar.js) 可逐条或按事件选用素材。事件卡「新建突发快评/图文」和选题篮「建立突发快评/图文」打开轻量快评表单并预填标题、链接、背景与方向；快评方向可选工具图文（GitHub 仓库）、社交图文与贴文，公众号文章不再从这里新建。事件/选题卡「加入创作记录」与选题篮「建立创作记录」打开创作记录表单，可新建创作记录或加入尚无候选的现有创作记录。**快捷创作**：`recommend / hot / rising`（为我推荐、热榜、升温最快）榜单在渲染时提供「前 5 / 前 10 / 前 15 个事件」快捷按钮，直接取当前榜单顺序前 N 个有素材事件（当前页非首页时重新读取该榜单第一页的同一分类过滤），通过 `radarLink.eventIds` 打开同一个创作记录表单；表单列出所选事件标题与素材总数，不清空/不修改选题篮，可取消。`eventIds` 顺序即榜单顺序；若榜单可用事件不足 N，则选择全部并在摘要说明。**事件全景按主体 / 动作 / 场合快捷创作**：`groupedTimelineHtml` 在每个分组标题右侧渲染 `groupQuickActions`（分组事件数 >5/10/15 时才显示对应「前 N」，始终提供「本组全部 · N」）；点击后用该组事件（`group.events`，平铺视图则用当前筛选出的 `items`）按组内顺序取前 N 或全部，经 `radarLink.eventIds` 打开同一创作记录表单。切到「全部事件」且已选维度筛选时，`dimensionPanel` 也显示该分组的快捷条；不改动选题篮。**热点雷达是用户侧创建创作记录（及突发快评 / 图文）的唯一入口**：全局顶部不再提供「新建今日创作记录」，命令面板/`Ctrl+N`/桌面菜单不再新建创作记录，工作台无创作记录时主按钮与首次使用向导都引导到热点雷达；创作管理只读展示、进入与维护已有创作记录。`POST /api/batches` 通用创建接口保留给外部 Agent / 自动化与兼容调用，不新增界面入口。雷达工具栏在存在当前创作记录时显示「继续当前创作记录 →」并可直接打开该创作记录抽屉；点击当前创作记录不会离开雷达的默认首页定位。
- **创作记录（深度文章）**：创作记录仍是 `regular`，以 `curation_mode='radar'` 标识。`POST /api/batches/curated` 新建并导入，`POST /api/batches/:id/radar-selection` 追加到已有创作记录；`radar.curatedSelection` 将事件全量素材或已选/指定选题的 `item_ids` 导入为 `radar:<itemId>` 热点，选题标题、命题、角度与雷达事件标题写入 `selection_context`；事件批注只随素材快照进入 `event_comments`，不拼入导入说明或用户整体思路。用户填写的补充创作思路单独保存在 `user_creative_intent`。创建后写入 `radar_event_links`；重复导入按来源键幂等，已在导入说明中的选题块不重复追加。导入素材带 `raw.curatedSelection=true`，不因默认 24/72 小时时效窗口被静默排除。
- **全量深研旁路**：`runResearchPipeline` 对创作记录跳过轻量选题机会初筛，并以 `selectionMode='curated'` 让全部稳定事件进入深研，不受热度、账号受众、项目分类或默认 8 个 Top-K 名额限制；`topk-research-scope.json` 记录 `selection_policy=curated_radar_selection_all_events`、`curation_mode=radar`、`skipped_curated`。之后的事件卡、联网讨论研判、事件内信号、事件间关系、研判报告、候选资格、事实证据门禁与 v4 评分均沿用常规创作记录；用户未选中的事件不会被额外拉入。
- **关联与清理**：突发创作记录仍用 `POST /api/batches/breaking`，可携带 `radarLink`；`radar.linkBatch` 把 `eventIds/itemIds` 写入 `radar_event_links`。取消或删除创作记录不会删除雷达素材和选中状态；归档时保留原始记录，彻底删除创作记录时清理关联和相应创作记录目录。
- **我的关注**：`radar_follows` 保存关注时的素材 ID 基线。列表对当前事件比对成员，新增 ID 形成 `newItems`，其中带有 `progress` 关系的标成「新进展」，其余为新素材；`follow-seen` 重置基线。事件合并后通过原素材锚点继续匹配关注。当前只对近七天事件窗口展示，超出窗口的事件不再提示；没有后台推送/桌面通知。
- **历史文章关联**：事件先查显式 `radar_event_links → batches`，再按素材规范化 URL 匹配既有 `hotspots.url` 与 `hotspot_materials.url`，返回 `linkedBatches` 及创作记录内 `final/daily-final` 文档标题；卡片可打开创作档案或带当前事件/新进展进入原有突发表单。删除创作记录会级联删掉显式关联，URL 历史匹配随原创作记录消失。
- **反馈校准**：`radar_feedback` 记录 `useful` / `not_interested`。同一分类净偏好按样本量平滑为 ±8 的即时 `feedbackAdjustment`，只作用于推荐排序的 `recommendScore`；原始 `value.score` 不变。编辑反馈与最新公众号内容反馈摘要进入下次价值评估的指纹和提示词，因此输入变化后会重新评分。

### 文章与图文独立入池

研判从单个或多个事件中提炼主线，推断读者表达角度。每个角度独立选择文章、事件图文或工具图文，同一事件可支持多个角度。文章进入角度评分和文章资格门禁，图文候选进入对应池并在创作时核验事实。工具图文须匹配关联素材中的 GitHub 仓库地址，无法匹配时转为事件图文待核。见[研判流程](../../server/features/research/application/research-pipeline.mjs)和[形式分流](../../server/features/research/domain/topic-expression-routing.mjs)。

## 队列、用量、入口差异与恢复

- **生产者**：`Radar.save` 在采集刷新或 `/api/radar/ingest` 入库成功后把 `analyze` 任务写入 `radar_inference_jobs`（中央迁移 v52）。等待中的同类任务合并为一条；已有同类任务运行时，新素材会保留一条后续任务，避免丢失更新。修改素材角色、修改来源角色、提交/清除反馈、保存账号定位也会自动入队 `evaluate`，对应 `reason` 分别为 `item-role`、`source-role`、`feedback`、`account-context`；只改采集频率不会触发重评。
- **消费者**：[radar-queue.mjs](../../server/features/collection/application/radar-queue.mjs) 单消费者按 FIFO 认领持久化任务。`analyze` 成功后自动入队 `evaluate`；`evaluate` 返回仍有待评候选时自动续排队，直到清空。服务启动时会恢复 `running` 任务并检查已有素材；关闭时停止认领。页面每 1.5–3 秒拉取列表与队列状态，完成后自动刷新；也可在顶部看到当前任务、排队数或最近失败。
- **失败与重试**：消费者异常按 2 秒、15 秒退避重新排队，最多 3 次尝试，超过后任务标为 `failed` 并保留错误；页面正常状态不显示手动 AI 按钮，仅在队列失败时于提示内提供「重新入队」按钮（也可调用 API）。模型服务的输入/输出内容审核拒绝（如 qwen `DataInspectionFailed`、`content_filter`）直接按跳过完成（任务结果 `skipped: true`），不重试、不续排后续评估，也不显示重新入队按钮；页面提示已跳过及疑似不适宜公开的原因说明。模型输出被截断、夹杂解释或漏项时，只自动重试解析失败的分块或补问缺失候选；已成功写出的关系缓存保留。不设调用次数预算，`radar_ai_calls` 只在实际网关调用前预留并记录结果，`model_calls` 仍是供应商与 token 用量的审计来源。
- `POST /api/radar/analyze` 与 `POST /api/radar/evaluate` 现在只负责入队并立即返回 202，保留给失败补偿或运维手动触发；`GET /api/radar/queue` 返回当前运行任务、等待项、最近结果与失败。选题拆解仍由 `POST /api/radar/topics` 显式同步执行，不进入自动队列；反馈先即时校准排序并自动入队重评，采集、关注和反馈接口本身不直接调用模型。
- `radar-facts`/`radar-relations`/`radar-value` 默认路由 fast，`radar-topics` 默认 balanced；在系统模型档位配置后可改用所选服务商，未配置档位时回退调用部默认 provider。GitHub AI 兴趣来源在雷达刷新时只复用有效的查询缓存或内置场景查询组，不临时生成查询或做兴趣过滤。
- 原有 `/api/ingest/items` 仍要求 batchId 且走旧创作记录候选链路；新 `/api/radar/ingest` 独立入库。没有新增 CLI、MCP 或 Agent 工具；创作记录内部的路由/归组流程未改，仅新增可选 `radarLink` 元数据。
- 雷达业务表在中央迁移 v51 中创建，v52 新增推理队列；旧库升级补来源模式/角色/自适应列与 `role_override`，旧显式间隔保留为固定 auto。工作区数据库备份包含雷达状态与队列；创作记录删除只级联链接，不影响素材、事件缓存、价值评分、选题、关注与反馈。

## 产物与验证

在工作台打开 `#radar`（默认首页），首次使用可到「采集源管理」中展开 HN 来源行的「雷达设置」手动采集，或给来源选择自动模式；采集或外部推送到新素材后，自动队列会完成归组与创作价值评估，完成后推荐自动刷新。雷达页的「列表口径与统计」默认折叠，需要时展开。关注和专题交接由用户操作。选用事件时自动补充选题拆解，已有选题直接复用，失败保留选择并提示。创作记录启动研判后按具体角度分流，工具图文继续核验仓库，文章仍需通过事实与资格门禁。运行：

`node --test test/radar.test.mjs test/radar-discovery-loop.test.mjs test/radar-sources.test.mjs test/radar-queue.test.mjs test/breaking-batch.test.mjs test/stage-model-routing.test.mjs test/navigation-groups.test.mjs`

真实 HTTP 服务与浏览器的完整链路（固定模型，隔离临时数据）：

`node --disable-warning=ExperimentalWarning --test test/e2e/radar.test.mjs`

## 变更触点

「我的关注」也提供前 5 / 10 / 15 个事件快捷创作，按关注列表顺序跨页取数。创作记录导入区按雷达事件分组，优先显示导入时的事件卡结论，组内保留报道原标题与来源。旧记录回退至已有事件卡结论或事件标题。向已有记录导入时，全部素材重复会在表单内提示，并提供查看记录入口。部分重复时显示新增与跳过数量。

同步检查 [HTTP 契约](../../API.md)、雷达页面/样式、采集调度与推理队列、评分模块、创作记录创建可选雷达交接、模型阶段路由、现有突发专题表单。旧服务兼容模式只读素材和复核链接，不展示新的推荐、关注或角色评分。
