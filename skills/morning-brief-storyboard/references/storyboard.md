## 当前运行阶段：每日早报事实基座到早报图文故事板

本阶段只规划故事板，不生成 HTML/CSS、截图、发布文案或视觉设计令牌。后续沿用现有图文链路：先选定固定视觉范式 `daily-brief`，再由 AI 视觉生成阶段基于同一份事实基座与故事板完成设计、逐页 HTML/PNG 与配套文案。

### 输入使用顺序

1. 先读 `custom_facts.morning_brief.events`，列出每个事件的 `event_id`、标题、结论、关键事实、未核实项与来源。
2. 找出一组事件共同指向的主线，作为封面标题与整体判断；不要用单条最热事件代替全部事件的主线。
3. 把事件按主题/主体/动作聚类为 2–4 个焦点，映射到内容页；确认每个事件至少在一页中被覆盖。
4. 单独整理 `uncertainties` 与来源缺口，放到内容页中的风险块或结尾前的边界内容；不能把“待核实”写成事实。

### 页面示例

```json
{
  "kind": "cover",
  "role": "cover",
  "title": "三款模型同周登场，AI 竞争转向成本与体系",
  "goal": "用一句话点出本期多个模型更新的共同主线。",
  "evidence": ["摘要来自事件 A 与事件 B 的结论，各自 event_id"],
  "layout_style": "auto",
  "content_blocks": [
    {
      "type": "highlight",
      "title": "今日看点",
      "content": "多家模型更新把竞争从单点能力推向价格、算力适配与开放体系。",
      "source_refs": ["radar-aaaa", "radar-bbbb"],
      "visual": {"emphasis": "hero", "tone": "accent", "icon": "ai", "badge": "早报主线"}
    }
  ]
}
```

```json
{
  "kind": "highlight",
  "role": "feature",
  "title": "发布节奏与定价变化",
  "goal": "归纳同一批发布在价格、能力与适用范围上的关键差异。",
  "evidence": ["事件 A 的结论与关键事实（event_id）", "事件 B 的结论（event_id）"],
  "content_blocks": [
    {
      "type": "list",
      "title": "三条已确认的变化",
      "items": [
        {"content": "模型 A 明确降价并开放更大上下文，价格数字以事件卡为准。", "visual": {"emphasis": "strong", "tone": "accent", "icon": "price"}},
        {"content": "模型 B 新增一项面向开发者的能力，适用边界以事件卡为准。", "visual": {"emphasis": "normal", "tone": "default", "icon": "ai"}},
        {"content": "发布方的开放范围与时间仍待后续确认。", "visual": {"tone": "warning", "icon": "warning", "badge": "待核实"}}
      ],
      "source_refs": ["radar-aaaa", "radar-bbbb"]
    }
  ]
}
```

### 结尾示例

```json
{
  "kind": "ending",
  "role": "ending",
  "title": "接下来观察三件事",
  "goal": "给读者一个有条件的观察框架与具体可作答的问题。",
  "evidence": ["来自事件 A、B 的已确认事实与边界"],
  "content_blocks": [
    {
      "type": "note",
      "title": "本期来源与边界",
      "content": "本期来源：来源名 A、来源名 B（日期以事实基座为准）。仅基于所选热点雷达事件卡与公开来源整理，未核实信息已在卡片中标注；不构成投资、采购或使用建议。",
      "source_refs": ["radar-aaaa", "radar-bbbb"]
    }
  ]
}
```

### 常见错误

- 把同一事件结论原样复制到多个页面，或用同一组事实换标题凑页。
- 封面只写一个事件，丢掉其他已选事件。
- 把 `uncertainties` 写成确定事实，或补充事实基座没有的数字、对比、因果。
- 输出配色/字号/HTML/CSS/截图指令，或输出“让读者……”式内部学习目标。
- 设计“信息来源与核验”或“免责声明”整页；来源与边界应融入相关页或结尾。
