# 事实分镜与整页漫改配方

用于把现有数据卡、图表或关系示意图改成场景完整的漫画视觉。先保真，再构图；插画层负责叙事，HTML/SVG 负责准确文字。

## 开始前：事实映射表

逐条从终稿、原图或已核验来源提取，不凭常识补齐。每个事实只分配到一个清晰画格；关系图必须保留原有顺序、方向和连接。先写出：

| 画格 | 已核验事实/节点 | 画面动作 | 场景道具或连接 | 矢量文字 |
| --- | --- | --- | --- | --- |
| 1…N | 原文支持的单项内容 | 主角正在做什么 | 可视化此事实的物件 | 原文标题、标签或数值 |

分镜表无法覆盖某项重要事实时，停止生成并补齐依据。不能为了画面热闹增加人物身份、事件、金额、日期、因果或法律结论。

## 数据卡：三格连续叙事

适合 2–4 个可比较的数据点、报价变化、前后差异或阶段性结果。

1. 保留整页标题区；主画面分为三格连续场景，使用一致的主角、纸张质感、暖色水彩和手绘墨线。
2. 每格用动作表达一个经核验的数据点或变化。例如报价类信息可以是“看到原报价 → 面对变化 → 对照最终报价”；具体动作必须由该文章事实决定。
3. 每格预留明确的矢量文字区，放置原始标签、数字、单位和时间；统一比较尺度，不能用人物大小替代数值大小。
4. 画面生成提示要说明整页边界、三格阅读顺序、背景延续、人物所在位置、每格动作和道具；明确禁止文字、数字、标识、假界面和单独贴纸人物。
5. 页脚保留原始来源/口径说明。文字层、边框、箭头与插画要在同一 HTML/SVG 画布中组合并整体导出。

## 机制或关系图：四格路径

适合 3–5 个有明确先后或分支关系的节点。

1. 每格只表现一个原图节点或阶段。按照原图顺序排列，并用连续道路、传送带、文件流或明确箭头连接；分支必须照原图保留。
2. 主角在场景中推动/交接/检查与节点对应的物件。物件只能作为已有节点的视觉隐喻，不额外暗示未经证实的权责或因果。
3. 每个节点的实体名称和准确说明留在矢量文字层，放在相邻信息框内；箭头方向与节点关联采用原始规格。
4. 页脚列出原始来源和必要限定语。若关系本身有争议，标题或图注标明“示意”，不把艺术化场景包装成真实现场或正式机构架构。

## 可复用的无字背景提示骨架

将方括号部分替换成事实映射表中已核验的信息：

> Create one complete, edge-to-edge [3-panel sequential / 4-panel process] hand-drawn comic illustration on warm textured paper. Use a unified watercolor wash, expressive ink linework, soft natural shadows and a coherent camera path. Keep the same character design across panels. Panel 1 shows [fact-supported action and props]; panel 2 shows [fact-supported action and props]; … Panel order and any branch/arrow direction must match the supplied storyboard. Compose the environment and props as one connected scene, with panel boundaries integrated into the art. Leave clean, reserved text zones at [positions] for later vector labels. Illustration only: no readable text, letters, numbers, logos, labels, charts, fake UI, extra facts or detached character stickers. Fill the full target canvas without cropping essential action.

不要把未经核验的内容放进提示词。人物参考图只定义外观；若用户提供风格参考图，再用它限定纸感、线条、配色和构图密度。

## 验收清单

- 每一格都能对应事实映射表中的事实；没有新增情节或事实。
- 画面存在完整环境和连续阅读路径，人物与关键道具发生互动；不是原底图上贴人物。
- 标题、节点、数字、单位、箭头、来源都由精确矢量层呈现，逐项和原稿核对。
- 场景笔触与色彩统一，矢量信息容易阅读，且没有遮挡关键动作或信息。
- 完整画布比例正确，无裁切、拉伸、伪字或图像模型重绘的文字。

任一项未通过，修改分镜或构图并重新导出；不要用更多装饰覆盖问题。
