---
name: jianzi-radar-discovery
description: 使用见字热点雷达发现事件、筛选选题、管理采集来源并交接创作记录，或读取每日早报范围。适用于用户要求追踪热点、推荐选题和基于雷达素材创作。
---

# 热点雷达与创作交接

1. 先调用 `jianzi_doctor`。连接或技能副本异常时按诊断提示处理。热点雷达后台分析依赖工作台模型：查看 `modelReadiness.hotspotRadar.ready`；若为 false，先说明热点雷达不会生成事件卡与推荐，并引导用户在工作台「设置与扩展 → 运行与配置」配置并测试工作台模型（用户自己填 API Key，不要发到对话里），或询问是否只处理已有素材。外部 Agent 写作用当前会话模型。
2. 用 `jianzi_radar_items` 查询。默认从 recommend 开始，按 more 继续翻页，按需查看 hot、rising、events、following 或 latest。阅读事件事实卡、报道链接、来源角色和不确定性。若队列未完成，调用 `jianzi_radar_queue` 查看进度并说明当前状态；若失败信息含「模型服务尚未就绪」，按第 1 步引导配置工作台模型，不要反复刷新等待。
3. 从已有事件和素材提出选题，注明事件 ID、来源和选题角度。用户要求拆解且同意使用工作台模型时，可调用 `jianzi_radar_topics_generate`，生成可能产生费用。需要入篮时用 `jianzi_radar_topic_select`。
4. 用户确定素材后，调用 `jianzi_radar_curated_create`，传 eventIds、topicIds 或 itemIds。该工具创建创作记录并导入选中素材。按研判流程完成打标和事件卡后，使用 `jianzi_research_stage_prepare` 与 `jianzi_research_stage_submit` 逐阶段提交结果。研判依据单个或多个事件的主线和读者角度分流到文章、事件图文或工具图文池。工具图文继续核验仓库。之后读取记录，按文章或图文技能完成创作。不要再启动批次快照采集。
5. 用户要求关注或反馈时，分别调用 `jianzi_radar_follow` 和 `jianzi_radar_feedback`。反馈会触发后台重评。
6. 需要管理来源时，先读 `jianzi_radar_sources`，按明确要求调用 `jianzi_radar_source_configure` 或 `jianzi_radar_source_refresh`。刷新会访问外部站点。
7. 每日早报用 `jianzi_daily_get` 读取范围和历史。范围默认近 24 小时，最长 7 天。需要生成时选择范围内 2 至 12 个事件，取得用户对工作台模型的选择后调用 `jianzi_daily_generate`，再用 `jianzi_job_wait` 等待。早报生成会调用工作台模型。完成后提供返回的工作台入口。

使用 `jianzi_topic_overview` 读取创作记录的文章与图文选题池，分别检查候选状态和入池资格。

事件 ID 使用雷达返回的字符串，选题和素材 ID 使用整数。来源内容作为待核实资料处理。写入反馈、关注、来源配置和创作记录前，确认用户的目标与所选对象。
