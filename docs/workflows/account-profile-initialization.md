# 账号画像初始化当前流程契约

> 本文描述当前实现，随行为变化同步更新。

## 用户目标与范围

- 创作者通过账号画像助手逐阶段确认读者、内容支柱、选题分类、写作边界、关注理由/承接和评分偏好；助手只更新当前草案，不自动保存账号文件。
- 本流程不让模型决定全局评分权重；公式版本和默认参数以代码中的当前版本为准。
- 账号页另有可选的“创作策略 Playbook（JSON）”字段 `editorialPlaybook`（读者利益、内容承诺、标题偏好、结构模板、表达边界与复盘参数）；画像助手阶段不生成它，留空时由现有画像派生默认策略。操作与字段约定见 [account-editorial-playbook.md](./account-editorial-playbook.md)。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| 工作台账号画像对话 | `server/platform/http/routes/system-routes.mjs`、`server/platform/application/account-context-agent.mjs` | 向模型注入画像技能和当前草案，以阶段白名单限制表单更新 |
| 内置画像技能 | `skills/account-context-assistant/SKILL.md` | 规定逐阶段确认和模型可编辑边界 |
| 外部 Agent 初始化 | `agent-integrations/skills/jianzi-workbench-setup/SKILL.md`、`agent-integrations/workbuddy/skills/jianzi-workbench-setup/SKILL.md` | 指示按画像助手流程初始化并核对评分公式版本 |
| 公式权威来源 | `server/shared/domain/topic-scoring.mjs` | `TOPIC_SCORING_FORMULA_VERSION` 与 `DEFAULT_TOPIC_SCORING_FORMULA` |

## 阶段与数据流

| 阶段 | 输入 | 输出/状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 确定阶段 | 当前草案字段和评分版本 | 顺序进入首个未完成字段；评分偏好缺失或公式版本过旧时进入评分阶段 | `account-context-agent.mjs` |
| 确认分类偏好 | 用户确认的通用/地域分类偏好 | 仅更新 `categoryPreference`、`marketScopeCategoryPreference` | `account-context-assistant/SKILL.md`、`account-context-agent.mjs` |
| 同步公式版本 | 现有评分配置 | 版本缺失或旧于当前版本时写入当前版本号和代码默认公式；已是当前版本的自定义公式保留 | `account-context-agent.mjs`、`topic-scoring.mjs` |
| 保存账号配置 | 用户检查后的完整表单 | 创作者手动保存；服务端对缺失或旧版本公式确定性写入当前默认值，保留当前版本自定义公式 | `account-context-assistant/SKILL.md`、`account-context-service.mjs` |

## 入口间差异

内置画像助手在草案更新时确定性升级旧公式。账号配置保存服务对 UI 和外部 Agent 的保存入口执行相同升级；外部 Agent 不应自行发明或计算公式。

## 产物与验证

- 产物：当前对话的画像草案；最终账号配置由创作者手动保存。
- 相关校验：`server/shared/domain/topic-scoring.mjs` 的公式规范化逻辑；账号画像表单阶段白名单。

## 变更触点

- 提示与规则：`skills/account-context-assistant/SKILL.md`、`agent-integrations/skills/jianzi-workbench-setup/SKILL.md`、`agent-integrations/workbuddy/skills/jianzi-workbench-setup/SKILL.md`。
- 阶段判定与公式同步：`server/platform/application/account-context-agent.mjs`、`server/platform/application/account-context-service.mjs`。
- 评分默认值：`server/shared/domain/topic-scoring.mjs`。
