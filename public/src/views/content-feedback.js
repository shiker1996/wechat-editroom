import { request, securityHeaders } from "../core/http.js";
import { escapeHtml, toast } from "../core/ui.js";

let bound = false;
let feedbackMode = "article";
let pageData = null;
const editableDiffSources = new Map();
let activeAdjustmentEditor = null;

const fmt = (value) => new Intl.NumberFormat("zh-CN").format(Number(value || 0));
const levelLabel = (value) => ({ high: "高", medium: "中", low: "低", sufficient: "样本充足", insufficient: "样本不足" }[value] || "低");

async function generateAdjustmentWithProgress(onProgress, scope = feedbackMode) {
  const headers = { ...(await securityHeaders()), accept: "application/x-ndjson", "content-type": "application/json" };
  const response = await fetch("/api/wechat/feedback/adjustments/generate", { method: "POST", credentials: "same-origin", headers, body: JSON.stringify({ scope }) });
  if (!response.ok) {
    let data = {};
    try { data = await response.json(); } catch { /* 下面给出状态码 */ }
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result = null;
  const consume = (text) => {
    buffer += text;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.type === "progress") onProgress(event);
      else if (event.type === "complete") result = event.draft;
      else if (event.type === "error") throw new Error(event.error || "生成草案失败");
    }
  };
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    consume(decoder.decode(chunk.value, { stream: true }));
  }
  consume(decoder.decode());
  if (buffer.trim()) {
    const event = JSON.parse(buffer);
    if (event.type === "complete") result = event.draft;
    else if (event.type === "error") throw new Error(event.error || "生成草案失败");
  }
  return result;
}

function feedbackSignal(signal, extra = "") {
  const performanceText = signal.avg_reads !== undefined
    ? `${fmt(signal.avg_reads)} 阅读/篇 · ${Number(signal.follows_per_thousand_reads || 0).toFixed(2)}/千阅读后关注`
    : "";
  return `<div class="wechat-feedback-signal"><div><b>${escapeHtml(signal.label || "未命名信号")}</b><span class="wechat-feedback-level ${signal.confidence || "low"}">${levelLabel(signal.confidence)}置信</span></div><small>${escapeHtml(performanceText || extra || signal.hypothesis || "")}</small>${signal.hypothesis ? `<p>${escapeHtml(signal.hypothesis)}</p>` : ""}</div>`;
}

function socialArtifactSignal(signal) {
  const present = signal.present || {};
  const absent = signal.absent || {};
  const presentText = `${fmt(present.avg_reads)} 阅读 · ${fmt(present.avg_shares)} 分享 · ${Number(present.follows_per_thousand_reads || 0).toFixed(2)} 关注/千阅读`;
  const absentText = absent.sample_count ? `${fmt(absent.avg_reads)} 阅读 · ${fmt(absent.avg_shares)} 分享 · ${Number(absent.follows_per_thousand_reads || 0).toFixed(2)} 关注/千阅读` : "无对照样本";
  return `<div class="wechat-feedback-signal social-artifact-signal"><div><b>${escapeHtml(signal.label || "未命名特征")}</b><span class="wechat-feedback-level ${signal.confidence || "low"}">${levelLabel(signal.confidence)}置信</span></div><small>有该特征 ${signal.sample_count || 0} 条：${escapeHtml(presentText)}</small><small>无该特征 ${absent.sample_count || 0} 条：${escapeHtml(absentText)}</small><p>${escapeHtml(signal.hypothesis || "")} ${signal.read_delta ? `阅读差 ${signal.read_delta > 0 ? "+" : ""}${fmt(signal.read_delta)}` : ""}</p></div>`;
}

function renderRecommendation(item) {
  const flow = item.type === "topic" ? "选题池评分" : item.type === "title" ? "标题生成技能" : item.type === "body" ? "正文生成 Prompt" : item.type === "copy" ? "图文文案生成技能" : item.type === "storyboard" ? "图文故事板技能" : "内容规划流程";
  return `<div><span>${escapeHtml(item.target || "提示")}</span><p>${escapeHtml(item.text || "")}</p><em>${escapeHtml(item.basis || "")} · ${levelLabel(item.confidence)}置信 · 参考方向：${flow}</em></div>`;
}

function renderAccountBaseline(feedback) {
  const baseline = feedback.account_baseline;
  if (!baseline) return "";
  const overall = baseline.overall || baseline;
  const pools = baseline.pools && typeof baseline.pools === "object" ? Object.entries(baseline.pools) : [];
  const experiments = feedback.experiment_suggestions?.suggestions || [];
  const metric = (value) => value === null || value === undefined ? "—" : fmt(value);
  const rate = (value) => value === null || value === undefined ? "—" : Number(value).toFixed(2);
  const items = experiments.length
    ? experiments.map((item) => `<div><span>${item.pool ? escapeHtml(item.pool) + " · " : ""}${escapeHtml(item.variable === "title" ? "标题" : item.variable === "topic" ? "选题" : "正文")} · ${escapeHtml(item.label || "")}</span><p>${escapeHtml(item.hypothesis || "")}</p><em>样本 ${Number(item.sample_count || 0)}/${Number(item.required_sample || 0)} · ${item.status === "ready_for_confirmation" ? "可提交作者确认" : "待验证，保持当前策略"} · 不自动改写配置</em></div>`).join("")
    : '<div class="empty-state">信号样本不足，暂不提出实验；先记录假设，保持当前策略。</div>';
  const poolRows = pools.map(([name, pool]) => `<span>${escapeHtml(name)} ${metric(pool.sample_count)} 篇 · 中位 ${metric(pool.reads_median)} · 关注/千阅读 ${rate(pool.follows_per_thousand_reads_median)}</span>`).join("");
  const windowInfo = baseline.window ? `最近 ${metric(baseline.window.included_count)}/${metric(baseline.window.total_candidates)} 篇` : `样本 ${metric(overall.sample_count)} 篇`;
  return `<div class="wechat-feedback-recommendations"><header><b>账号基线与实验建议</b><small>同账号历史描述统计，不是因果结论；任何策略调整都需作者确认</small></header><div class="wechat-feedback-meta"><span>${windowInfo} · ${escapeHtml(levelLabel(overall.confidence))}</span><span>阅读中位 ${metric(overall.reads_median)}</span><span>阅读 P90 ${metric(overall.reads_p90)}</span><span>关注/千阅读 ${rate(overall.follows_per_thousand_reads_median)}</span></div>${poolRows ? `<div class="wechat-feedback-meta">${poolRows}</div>` : ""}${items}</div>`;
}

function renderArticleFeedback(feedback) {
  const summary = document.getElementById("content-feedback-summary");
  const content = document.getElementById("content-feedback-content");
  const rebuild = document.getElementById("content-feedback-rebuild");
  const socialRebuild = document.getElementById("content-feedback-social-rebuild");
  const projectRebuild = document.getElementById("content-feedback-project-rebuild");
  if (rebuild) rebuild.hidden = false;
  if (socialRebuild) socialRebuild.hidden = true;
  if (projectRebuild) projectRebuild.hidden = true;
  if (!feedback) {
    if (summary) summary.textContent = "尚未生成";
    if (content) content.innerHTML = '<div class="empty-state">先到“复盘数据台”关联文章正文，再生成文章反馈快照。</div>';
    return;
  }
  if (summary) summary.textContent = `${feedback.linked_article_count || 0} 篇正文 · ${levelLabel(feedback.confidence)}置信 · ${String(feedback.generated_at || "").slice(0, 16).replace("T", " ")}`;
  const topicSignals = feedback.topic_signals || [];
  const titleSignals = feedback.title_signals || [];
  const bodySignals = feedback.body_signals || [];
  const recommendations = feedback.recommendations || [];
  const unresolved = feedback.unresolved_questions || [];
  if (content) content.innerHTML = `<div class="wechat-feedback-meta"><span>样本范围：${escapeHtml(feedback.metric_window_start || "-")} — ${escapeHtml(feedback.metric_window_end || "-")}</span><span>正文特征：${fmt(feedback.feature_count)} 条</span><span>供 AI 调整账号策略、标题技能和正文 Prompt 参考</span></div><div class="wechat-feedback-grid"><section><header><b>选题表现</b><small>选题池评分依据</small></header>${topicSignals.length ? topicSignals.slice(0, 5).map((item) => feedbackSignal(item)).join("") : '<div class="empty-state">暂无题材样本</div>'}</section><section><header><b>标题结构</b><small>标题生成技能依据</small></header>${titleSignals.length ? titleSignals.slice(0, 5).map((item) => feedbackSignal(item)).join("") : '<div class="empty-state">暂无标题样本</div>'}</section><section><header><b>正文结构</b><small>正文 Prompt 依据</small></header>${bodySignals.length ? bodySignals.slice(0, 5).map((item) => feedbackSignal(item)).join("") : '<div class="empty-state">暂无正文特征</div>'}</section></div><div class="wechat-feedback-recommendations"><header><b>下一轮可带走的提示</b><small>作为 AI 调整账号策略、标题技能和正文 Prompt 的参考，不自动改写</small></header>${recommendations.length ? recommendations.map(renderRecommendation).join("") : '<div class="empty-state">样本不足，暂不生成推荐。</div>'}</div>${renderAccountBaseline(feedback)}<details class="wechat-feedback-questions"><summary>待确认问题（${unresolved.length}）</summary><ul>${unresolved.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></details>`;
}

function renderSocialFeedback(track) {
  const summary = document.getElementById("content-feedback-summary");
  const content = document.getElementById("content-feedback-content");
  const rebuild = document.getElementById("content-feedback-rebuild");
  const socialRebuild = document.getElementById("content-feedback-social-rebuild");
  const projectRebuild = document.getElementById("content-feedback-project-rebuild");
  if (rebuild) rebuild.hidden = true;
  if (socialRebuild) socialRebuild.hidden = false;
  if (projectRebuild) projectRebuild.hidden = true;
  if (!track?.count) {
    if (summary) summary.textContent = "暂无图文样本";
    if (content) content.innerHTML = '<div class="empty-state">暂无已确认的图文复盘样本。请先到“复盘数据台”确认图文发布文案与公众号数据的关联。</div>';
    return;
  }
  const artifactFeedback = track.content_feedback || {};
  if (summary) summary.textContent = `${track.count} 条图文 · 已分析文案 ${artifactFeedback.copy_ready_count || 0} · 故事板 ${artifactFeedback.storyboard_ready_count || 0}`;
  const insights = track.insights || {};
  const copySummary = artifactFeedback.copy_summary || {};
  const storyboardSummary = artifactFeedback.storyboard_summary || {};
  const layoutSummary = artifactFeedback.layout_summary || {};
  if (content) content.innerHTML = `<div class="wechat-feedback-meta"><span>样本范围：${escapeHtml(artifactFeedback.metric_window_start || "-")} — ${escapeHtml(artifactFeedback.metric_window_end || "-")}</span><span>文案成品：${artifactFeedback.copy_ready_count || 0}/${track.count} · 平均 ${fmt(copySummary.avg_chars || 0)} 字</span><span>故事板：${artifactFeedback.storyboard_ready_count || 0}/${track.count} · 平均 ${fmt(storyboardSummary.avg_pages || 0)} 页</span><span>布局报告：${artifactFeedback.layout_ready_count || 0}/${track.count}</span></div><div class="wechat-feedback-grid"><section><header><b>图文选题表现</b><small>反馈到图文选题池</small></header>${insights.topics?.length ? insights.topics.slice(0, 5).map((item) => feedbackSignal(item)).join("") : '<div class="empty-state">暂无题材样本</div>'}</section><section><header><b>发布文案成品</b><small>分析实际 copy.txt</small></header><div class="wechat-feedback-note-grid"><span>平均 ${fmt(copySummary.avg_paragraphs || 0)} 段</span><span>${Math.round(Number(copySummary.cta_rate || 0) * 100)}% 有行动提示</span><span>${Math.round(Number(copySummary.boundary_rate || 0) * 100)}% 有边界说明</span></div>${artifactFeedback.copy_signals?.length ? artifactFeedback.copy_signals.slice(0, 5).map(socialArtifactSignal).join("") : '<div class="empty-state">暂无文案成品特征</div>'}</section><section><header><b>故事板成品</b><small>分析实际 card-plan.json</small></header><div class="wechat-feedback-note-grid"><span>${Math.round(Number(storyboardSummary.complete_narrative_rate || 0) * 100)}% 有问题→能力叙事链</span><span>${Math.round(Number(storyboardSummary.evidence_binding_rate || 0) * 100)}% 有事实绑定</span><span>平均 ${fmt(storyboardSummary.avg_blocks_per_page || 0)} 块/页</span></div>${artifactFeedback.storyboard_signals?.length ? artifactFeedback.storyboard_signals.slice(0, 6).map(socialArtifactSignal).join("") : '<div class="empty-state">暂无故事板成品特征</div>'}</section><section><header><b>布局交付观察</b><small>只判断交付质量，不等同传播效果</small></header><div class="wechat-social-feedback-note"><b>已纳入布局报告</b><p>${escapeHtml(`报告覆盖 ${artifactFeedback.layout_ready_count || 0} 条，门禁通过率 ${Math.round(Number(layoutSummary.valid_rate || 0) * 100)}%，平均利用率 ${layoutSummary.avg_utilization || 0}%；发现 ${layoutSummary.issue_count || 0} 个问题、${layoutSummary.overflow_page_count || 0} 个溢出页。布局通过只能说明可交付，不能单独证明更涨粉。`)}</p></div></section></div><div class="wechat-feedback-recommendations"><header><b>图文下一轮可验证提示</b><small>作为故事板与文案技能调整的证据，不自动改写</small></header>${artifactFeedback.recommendations?.length ? artifactFeedback.recommendations.map(renderRecommendation).join("") : '<div class="empty-state">样本不足，暂不生成推荐。</div>'}</div>${artifactFeedback.unresolved_questions?.length ? `<details class="wechat-feedback-questions"><summary>分析边界（${artifactFeedback.unresolved_questions.length}）</summary><ul>${artifactFeedback.unresolved_questions.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></details>` : ""}`;
}

function renderProjectSignal(signal) {
  const ratioText = Number(signal.median_read_ratio || 0) ? `基线 ${Number(signal.median_read_ratio).toFixed(2)} 倍` : '暂无基线';
  return `<div class="wechat-feedback-signal social-artifact-signal"><div><b>${escapeHtml(signal.label || signal.id || "未命名场景")}</b><span class="wechat-feedback-level ${signal.confidence || "low"}">${levelLabel(signal.confidence)}置信</span></div><small>${fmt(signal.sample_count || 0)} 个样本 · 中位 ${fmt(signal.median_reads || 0)} 阅读 · ${escapeHtml(ratioText)}</small><small>分享 ${Number(signal.shares_per_thousand_reads || 0).toFixed(2)}/千阅读 · 关注 ${Number(signal.follows_per_thousand_reads || 0).toFixed(2)}/千阅读</small></div>`;
}

function renderProjectFeedback(feedback) {
  const summary = document.getElementById("content-feedback-summary");
  const content = document.getElementById("content-feedback-content");
  const rebuild = document.getElementById("content-feedback-rebuild");
  const socialRebuild = document.getElementById("content-feedback-social-rebuild");
  const projectRebuild = document.getElementById("content-feedback-project-rebuild");
  if (rebuild) rebuild.hidden = true;
  if (socialRebuild) socialRebuild.hidden = true;
  if (projectRebuild) projectRebuild.hidden = false;
  if (!feedback) {
    if (summary) summary.textContent = "尚未生成";
    if (content) content.innerHTML = '<div class="empty-state">先确认 GitHub 项目图文与公众号指标的关联，再生成项目发现反馈。</div>';
    return;
  }
  const adjustments = [...(feedback.adjustments?.scenarios || []), ...(feedback.adjustments?.project_types || [])];
  if (summary) summary.textContent = `${feedback.sample_count || 0} 个项目样本 · ${levelLabel(feedback.confidence)}置信 · ${feedback.status === 'applied' ? '已应用' : feedback.status === 'rejected' ? '已拒绝' : '待确认'}`;
  const action = feedback.status === 'pending' && feedback.can_apply ? `<button class="primary-button" type="button" data-project-feedback-action="apply" data-project-feedback-id="${Number(feedback.id)}">应用到下一批项目发现</button><button class="text-button" type="button" data-project-feedback-action="reject" data-project-feedback-id="${Number(feedback.id)}">暂不应用</button>` : `<span class="muted">${feedback.status === 'applied' ? '调整将在下一次研判时生效' : feedback.status === 'rejected' ? '本次调整已跳过' : '样本不足，暂不可应用'}</span>`;
  if (content) content.innerHTML = `<div class="wechat-feedback-meta"><span>样本范围：${escapeHtml(feedback.metric_window_start || "-")} — ${escapeHtml(feedback.metric_window_end || "-")}</span><span>仓库数：${fmt(feedback.matched_project_count || 0)}</span><span>账号项目样本中位：${fmt(feedback.baseline?.median_reads || 0)} 阅读</span></div><div class="wechat-feedback-grid"><section><header><b>场景表现</b><small>只作为下一批召回偏置</small></header>${feedback.scenario_signals?.length ? feedback.scenario_signals.slice(0, 8).map(renderProjectSignal).join("") : '<div class="empty-state">暂无场景样本</div>'}</section><section><header><b>项目类型表现</b><small>工具、组件、Skill 等</small></header>${feedback.project_type_signals?.length ? feedback.project_type_signals.slice(0, 8).map(renderProjectSignal).join("") : '<div class="empty-state">暂无类型样本</div>'}</section><section><header><b>建议调整</b><small>人工确认后才生效</small></header>${adjustments.length ? adjustments.map((item) => `<div class="wechat-feedback-signal"><div><b>${escapeHtml(item.label || item.id)}</b><span class="wechat-feedback-level ${item.delta > 0 ? 'high' : 'medium'}">${item.delta > 0 ? '+' : ''}${item.delta} 分</span></div><p>${escapeHtml(item.reason || '')}</p><small>${fmt(item.sample_count || 0)} 个样本 · ${levelLabel(item.confidence)}置信</small></div>`).join('') : '<div class="empty-state">暂无达到样本门槛的调整建议</div>'}</section></div><div class="wechat-feedback-recommendations"><header><b>应用边界</b><small>不回写历史文章评分，不修改文章和图文技能</small></header><p>项目发现反馈只会对下一批 GitHub 项目排序增加有限偏置，并保留场景探索位，避免推荐集中到单一场景。</p><div class="content-feedback-actions">${action}</div></div>${feedback.unresolved_questions?.length ? `<details class="wechat-feedback-questions"><summary>分析边界（${feedback.unresolved_questions.length}）</summary><ul>${feedback.unresolved_questions.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></details>` : ''}`;
}

function renderStrategy(strategy) {
  const summary = document.getElementById("content-strategy-summary");
  const content = document.getElementById("content-strategy-content");
  if (!summary || !content) return;
  if (!strategy?.ready) {
    summary.textContent = `已积累 ${strategy?.cycle_count || 0}/${strategy?.required_cycles || 2} 个周期`;
    content.innerHTML = `<div class="empty-state">${escapeHtml(strategy?.caveats?.[0] || "至少需要两个不同指标周期后才能生成账号级建议。")}<br>${escapeHtml(strategy?.caveats?.[1] || "")}</div>`;
    return;
  }
  summary.textContent = `${strategy.cycle_count} 个周期 · 待确认草案`;
  const level = { high: "高", medium: "中", low: "低" };
  const renderPairs = (value) => Object.entries(value || {}).map(([key, item]) => `<span><b>${escapeHtml(key)}</b>${escapeHtml(item)}</span>`).join("");
  content.innerHTML = `${(strategy.suggestions || []).map((item) => `<article class="wechat-strategy-card"><header><div><b>${escapeHtml(item.title || "策略建议")}</b><span class="wechat-feedback-level ${item.level || "low"}">${level[item.level] || "低"}置信</span></div><small>${escapeHtml(item.evidence || "")}</small></header>${item.type === "contentRatio" ? `<div class="wechat-strategy-ratio"><div><strong>当前</strong>${renderPairs(item.current)}</div><div><strong>建议草案</strong>${renderPairs(item.proposed)}</div></div>` : item.type === "packaging" ? `<p class="wechat-strategy-follow">${escapeHtml(item.proposed?.followReason || "")}</p>` : `<div class="wechat-strategy-pairs">${renderPairs(item.proposed)}</div>`}<p class="wechat-strategy-reason">${escapeHtml(item.reason || "")}</p></article>`).join("")}<div class="wechat-strategy-caveat">${(strategy.caveats || []).map((item) => `<span>· ${escapeHtml(item)}</span>`).join("")}</div>`;
}

function diffOps(oldText, newText) {
  const before = String(oldText || '').split(/\r?\n/); const after = String(newText || '').split(/\r?\n/);
  const rows = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i -= 1) for (let j = after.length - 1; j >= 0; j -= 1) rows[i][j] = before[i] === after[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
  const ops = []; let i = 0; let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) { ops.push({ type: 'equal', oldLine: i + 1, newLine: j + 1, oldText: before[i], newText: after[j] }); i += 1; j += 1; }
    else if (j >= after.length || (i < before.length && rows[i + 1][j] >= rows[i][j + 1])) { ops.push({ type: 'removed', oldLine: i + 1, newLine: null, oldText: before[i], newText: '' }); i += 1; }
    else { ops.push({ type: 'added', oldLine: null, newLine: j + 1, oldText: '', newText: after[j] }); j += 1; }
  }
  return ops;
}

function visibleDiffOps(ops, context = 2) {
  const changed = ops.map((item, index) => item.type !== 'equal' ? index : -1).filter((index) => index >= 0);
  if (!changed.length) return ops;
  const visible = new Set();
  for (const index of changed) for (let cursor = Math.max(0, index - context); cursor <= Math.min(ops.length - 1, index + context); cursor += 1) visible.add(cursor);
  const output = []; let collapsed = false;
  ops.forEach((item, index) => {
    if (visible.has(index)) { output.push(item); collapsed = false; }
    else if (!collapsed) { output.push({ type: 'collapsed' }); collapsed = true; }
  });
  return output;
}

function pairDiffOps(ops) {
  const rows = [];
  for (let index = 0; index < ops.length; index += 1) {
    const item = ops[index];
    if (item.type === 'removed') {
      const removed = []; const added = [];
      while (ops[index]?.type === 'removed') { removed.push(ops[index]); index += 1; }
      while (ops[index]?.type === 'added') { added.push(ops[index]); index += 1; }
      index -= 1;
      const count = Math.max(removed.length, added.length);
      for (let cursor = 0; cursor < count; cursor += 1) rows.push({ type: removed[cursor] && added[cursor] ? 'changed' : removed[cursor] ? 'removed' : 'added', old: removed[cursor] || null, next: added[cursor] || null });
    } else if (item.type === 'added') rows.push({ type: 'added', old: null, next: item });
    else if (item.type === 'equal') rows.push({ type: 'equal', old: item, next: item });
    else if (item.type === 'collapsed') rows.push(item);
  }
  return rows;
}

function sideDiff(oldText, newText, { oldLabel = '原文件', newLabel = '修改后草案', editable = false, changeIndex = '', draftId = '' } = {}) {
  const ops = diffOps(oldText, newText); const rows = pairDiffOps(visibleDiffOps(ops));
  const changeKey = editable ? `${draftId}:${changeIndex}` : '';
  if (editable) editableDiffSources.set(changeKey, { draftId, changeIndex, path: newLabel, newText });
  const header = `<div class="adjustment-diff-head"><div><b>${escapeHtml(oldLabel)}</b><span>当前版本</span></div><div><b>${escapeHtml(newLabel)}</b><span>${editable ? '点击右侧代码行编辑' : '待确认版本'}</span></div></div>`;
  const body = rows.map((row) => {
    if (row.type === 'collapsed') return '<div class="adjustment-diff-collapsed"><span>···</span><small>中间内容未变化</small><span>···</span></div>';
    const oldCell = row.old ? `<span class="adjustment-diff-number">${row.old.oldLine}</span><code>${escapeHtml(row.old.oldText)}</code>` : '<span class="adjustment-diff-number">·</span><code></code>';
    const codeEditAttrs = editable && row.next ? ` data-feedback-adjustment-edit="${escapeHtml(changeKey)}" data-feedback-adjustment-line="${row.next.newLine - 1}" role="button" tabindex="0" aria-label="点击编辑第 ${row.next.newLine} 行"` : '';
    const newCell = row.next ? `<span class="adjustment-diff-number">${row.next.newLine}</span><code${codeEditAttrs}>${escapeHtml(row.next.newText)}</code>` : '<span class="adjustment-diff-number">·</span><code></code>';
    return `<div class="adjustment-diff-row ${row.type}"><div class="adjustment-diff-side old">${oldCell}</div><div class="adjustment-diff-side new">${newCell}</div></div>`;
  }).join('');
  return `${header}${body || '<div class="adjustment-diff-empty">没有文本变化</div>'}`;
}

function changeDiff(change, index, draft, editable) {
  let oldText = change.old_content; let newText = change.new_content;
  if (change.kind === 'json') {
    try { oldText = JSON.stringify(JSON.parse(oldText || '{}'), null, 2); newText = JSON.stringify(JSON.parse(newText || '{}'), null, 2); } catch { /* Fall back to the raw JSON text. */ }
  }
  return sideDiff(oldText, newText, { oldLabel: change.source_path || '原文件', newLabel: change.path || '修改后草案', editable, changeIndex: index, draftId: draft.id });
}

function adjustmentSelection(draft, skillLabels) {
  const scope = draft.source?.scope === 'social' ? 'social' : 'article';
  if (scope === 'social') {
    const targets = (draft.source?.targets || []).map((item) => `${item.role === 'storyboard' ? '故事板' : '文案'}：${item.skill_id}`);
    return { scope, label: 'AI 判定的图文技能', value: targets.join('、') || '图文故事板与文案技能', reason: '故事板负责页面结构与节奏，文案技能负责标题、逐页文案和发布文案。' };
  }
  const promptId = draft.source?.article_prompt_id || '';
  const promptLabel = skillLabels[promptId] || promptId || '本次不修改正文 Prompt';
  const promptMode = draft.source?.article_prompt_selection_source === 'ai_inference' ? '（AI 推断）' : '';
  return { scope, label: 'AI 判定的正文生成 Prompt', value: promptLabel + promptMode, reason: draft.source?.article_prompt_reason || '正文样本没有足够的文章类型映射或结构信号，暂不修改正文 Prompt。' };
}

function renderAdjustments(data = {}) {
  const skillLabels = Object.fromEntries((data.writerSkills || []).map((item) => [item.id || item, item.label || item.id || item]));
  const promptLabels = Object.fromEntries((data.articlePrompts || []).map((item) => [item.id || item, item.label || item.id || item]));
  const version = data.version || 'v14';
  const list = document.getElementById('content-feedback-adjustment-list');
  if (!list) return;
  editableDiffSources.clear();
  const items = data.items || [];
  if (!items.length) { list.innerHTML = '<div class="empty-state">还没有调整草案。生成后会先在这里展示 diff，不会立即修改文件。</div>'; return; }
  list.innerHTML = items.slice(0, 5).map((draft) => {
    const selection = adjustmentSelection(draft, draft.source?.scope === 'social' ? skillLabels : promptLabels);
    const stale = draft.status === 'pending' && draft.source?.adjustment_version !== version;
    const status = stale ? '已过期' : draft.status === 'pending' ? '待确认' : draft.status === 'confirmed' ? '已写入' : '已跳过';
    const editable = !stale && draft.status === 'pending';
    const changes = (draft.changes || []).map((change, index) => {
      const written = change.write_status === 'confirmed' || draft.status === 'confirmed';
      const changeStatus = written ? '已写入' : change.manually_edited ? '已手动调整，待写入' : '待写入';
      return `<details class="feedback-adjustment-change"><summary><b>${escapeHtml(change.label || change.path)}</b><span>${escapeHtml(change.path)}</span><em class="feedback-adjustment-file-status ${written ? 'written' : change.manually_edited ? 'edited' : ''}">${changeStatus}</em></summary>${change.reason ? `<div class="feedback-adjustment-rationale"><small>调整依据（不写入文件）</small><p>${escapeHtml(change.reason)}</p></div>` : ''}<div class="adjustment-diff"><small class="feedback-adjustment-diff-label">变更对照</small>${changeDiff(change, index, draft, editable)}</div></details>`;
    }).join('');
    return `<article class="feedback-adjustment-draft ${draft.status} ${stale ? 'stale' : ''}"><header><div><b>${escapeHtml(draft.summary || '复盘调整草案')}</b><span class="feedback-adjustment-scope">${selection.scope === 'social' ? '图文' : '文章'}</span><span class="feedback-adjustment-status ${stale ? 'stale' : draft.status}">${status}</span></div><small>${escapeHtml(String(draft.generated_at || '').slice(0, 16).replace('T', ' '))} · ${draft.changes?.length || 0} 个文件</small></header><div class="feedback-adjustment-selection"><b>${escapeHtml(selection.label)}</b><strong>${escapeHtml(selection.value)}</strong><span>${escapeHtml(selection.reason)}</span></div>${draft.warnings?.length ? `<div class="feedback-adjustment-warnings">${draft.warnings.map((item) => `<span>· ${escapeHtml(item)}</span>`).join('')}</div>` : ''}<div class="feedback-adjustment-changes">${changes}</div>${stale ? `<div class="feedback-adjustment-actions"><span class="feedback-adjustment-stale-note">这份草案由旧版规则生成，请重新生成。</span><button type="button" class="text-button" data-feedback-adjustment-action="reject" data-feedback-adjustment-id="${Number(draft.id)}">移除旧草案</button></div>` : draft.status === 'pending' ? `<div class="feedback-adjustment-actions"><span class="feedback-adjustment-stale-note">点击右侧具体代码行可单独编辑，保存只更新该文件草案。</span><button type="button" class="primary-button" data-feedback-adjustment-action="confirm" data-feedback-adjustment-id="${Number(draft.id)}">确认写入</button><button type="button" class="text-button" data-feedback-adjustment-action="reject" data-feedback-adjustment-id="${Number(draft.id)}">跳过草案</button></div>` : draft.status === 'rejected' ? `<div class="feedback-adjustment-actions"><span class="feedback-adjustment-stale-note">已跳过，仅保留草案记录。</span><button type="button" class="text-button" data-feedback-adjustment-action="delete" data-feedback-adjustment-id="${Number(draft.id)}">删除记录</button></div>` : ''}</article>`;
  }).join('');
}

function positionAdjustmentEditor(target, popover) {
  if (!target || !popover || popover.hidden) return;
  const rect = target.getBoundingClientRect();
  const margin = 12;
  const gap = 8;
  const maxLeft = Math.max(margin, window.innerWidth - popover.offsetWidth - margin);
  const left = Math.min(Math.max(margin, rect.left), maxLeft);
  const below = rect.bottom + gap;
  const above = rect.top - popover.offsetHeight - gap;
  const top = below + popover.offsetHeight <= window.innerHeight - margin
    ? below
    : Math.max(margin, above);
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function resizeAdjustmentEditor() {
  const textarea = document.getElementById('feedback-adjustment-code-editor');
  if (!textarea) return;
  textarea.style.height = 'auto';
  const height = Math.min(220, Math.max(64, textarea.scrollHeight + 2));
  textarea.style.height = `${height}px`;
  if (activeAdjustmentEditor) positionAdjustmentEditor(activeAdjustmentEditor.target, document.getElementById('feedback-adjustment-code-dialog'));
}

function closeAdjustmentEditor() {
  const popover = document.getElementById('feedback-adjustment-code-dialog');
  if (activeAdjustmentEditor?.target) activeAdjustmentEditor.target.setAttribute('aria-expanded', 'false');
  if (popover) {
    popover.hidden = true;
    popover.setAttribute('aria-hidden', 'true');
    popover.style.left = '';
    popover.style.top = '';
  }
  activeAdjustmentEditor = null;
}

function openAdjustmentEditor(changeKey, lineIndexValue = '0', target = null) {
  const source = editableDiffSources.get(changeKey);
  const popover = document.getElementById('feedback-adjustment-code-dialog');
  const textarea = document.getElementById('feedback-adjustment-code-editor');
  if (!source || !popover || !textarea) return;
  activeAdjustmentEditor = { ...source, changeKey, target };
  const lineIndex = Number(lineIndexValue);
  activeAdjustmentEditor.lineIndex = Number.isInteger(lineIndex) ? lineIndex : 0;
  document.getElementById('feedback-adjustment-code-title').textContent = `${source.path || '编辑草案文件'} · 第 ${activeAdjustmentEditor.lineIndex + 1} 行`;
  textarea.value = String(source.newText || '').split(/\r?\n/)[activeAdjustmentEditor.lineIndex] || '';
  if (target) target.setAttribute('aria-expanded', 'true');
  popover.hidden = false;
  popover.setAttribute('aria-hidden', 'false');
  resizeAdjustmentEditor();
  positionAdjustmentEditor(target, popover);
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

async function saveAdjustmentEditor(button) {
  if (!activeAdjustmentEditor) return;
  const textarea = document.getElementById('feedback-adjustment-code-editor');
  if (!textarea) return;
  const { draftId, changeIndex, lineIndex, newText } = activeAdjustmentEditor;
  button.disabled = true;
  try {
    const lines = String(newText || '').split(/\r?\n/);
    if (lineIndex < 0 || lineIndex >= lines.length) throw new Error('当前代码行不存在，请刷新后重试');
    lines[lineIndex] = textarea.value;
    await request(`/api/wechat/feedback/adjustments/${draftId}/change/${changeIndex}/save`, { method: 'POST', body: JSON.stringify({ new_content: lines.join('\n') }) });
    toast('当前代码行已保存到该文件草案，尚未写入正式文件', 'success');
    closeAdjustmentEditor();
    await load();
  } catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; }
}

function render(data) {
  pageData = data;
  const feedback = data.feedback;
  const review = data.review || {};
  const social = review.review_tracks?.social || {};
  const strategy = data.strategy || {};
  const projectFeedback = data.projectFeedback || null;
  const metrics = [
    ["已关联文章正文", fmt(feedback?.linked_article_count || 0), "正文反馈样本"],
    ["文章反馈信号", fmt((feedback?.recommendations || []).length), "选题 · 标题 · 正文"],
    ["图文传播样本", fmt(social.count || 0), "题材 · 发布文案"],
    ["策略观察周期", `${strategy.cycle_count || 0}/${strategy.required_cycles || 2}`, strategy.ready ? "已形成草案" : "积累中"],
    ["项目发现样本", fmt(projectFeedback?.sample_count || 0), projectFeedback?.status === 'applied' ? "反馈已应用" : "待生成 / 确认"],
  ];
  document.getElementById("content-feedback-metrics").innerHTML = metrics.map(([label, value, note]) => `<article class="content-feedback-metric"><span>${escapeHtml(label)}</span><strong>${value}</strong><small>${escapeHtml(note)}</small></article>`).join("");
  renderStrategy(strategy);
  renderAdjustments(data.adjustments || {});
  const fixedTargets = document.getElementById('content-feedback-fixed-targets');
  const autoTarget = document.getElementById('content-feedback-auto-target');
  const socialMode = feedbackMode === 'social';
  const projectMode = feedbackMode === 'project';
  if (fixedTargets) fixedTargets.innerHTML = socialMode ? '<b>图文反哺目标</b><span>故事板技能</span><span>文案生成技能</span>' : '<b>固定检查目标</b><span>账号策略与选题评分</span><span>标题生成技能</span>';
  if (autoTarget) autoTarget.innerHTML = socialMode ? '<b>技能定位方式</b><strong>按实际执行记录自动判定</strong><small>第一阶段识别真实使用的故事板与文案技能，第二阶段只融合到对应技能原有章节。</small>' : '<b>正文生成 Prompt</b><strong>按文章类型与反馈证据自动判定</strong><small>正文由简化 Prompt 驱动；第一阶段选择通用或文章类型 Prompt，第二阶段只修改对应 Prompt 的原有规则。</small>';
  const strategyPanel = document.getElementById('content-strategy-panel');
  if (strategyPanel) strategyPanel.hidden = socialMode || projectMode;
  const adjustmentPanel = document.querySelector('.content-feedback-adjustments');
  if (adjustmentPanel) adjustmentPanel.hidden = projectMode;
  if (feedbackMode === "social") renderSocialFeedback(social);
  else if (projectMode) renderProjectFeedback(projectFeedback);
  else renderArticleFeedback(feedback);
}

function setMode(mode) {
  feedbackMode = mode === "social" || mode === "project" ? mode : "article";
  const generateButton = document.getElementById('content-feedback-generate-adjustment');
  if (generateButton && !generateButton.disabled) generateButton.textContent = feedbackMode === 'social' ? 'AI 生成图文技能草案' : 'AI 两阶段生成草案';
  document.querySelectorAll("[data-content-feedback-mode]").forEach((button) => {
    const active = button.dataset.contentFeedbackMode === feedbackMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  if (pageData) render(pageData);
}

async function load() {
  const [feedback, strategy, review, adjustments, projectFeedback] = await Promise.all([
    request("/api/wechat/feedback"),
    request("/api/wechat/strategy"),
    request("/api/wechat/review"),
    request("/api/wechat/feedback/adjustments"),
    request("/api/wechat/project-feedback"),
  ]);
  render({ feedback: feedback.feedback, feedbackStats: feedback.stats, strategy, review, adjustments, projectFeedback: projectFeedback.feedback });
}

function bind() {
  if (bound) return;
  bound = true;
  document.querySelectorAll("[data-content-feedback-mode]").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.contentFeedbackMode)));
  document.getElementById("content-feedback-rebuild")?.addEventListener("click", async () => {
    const button = document.getElementById("content-feedback-rebuild");
    button.disabled = true;
    button.textContent = "提取中…";
    try {
      const result = await request("/api/wechat/feedback/rebuild", { method: "POST", body: "{}" });
      toast(`文章反馈快照已生成：${result.extracted || 0} 篇正文`, "success");
      await load();
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; button.textContent = "重新生成文章反馈"; }
  });
  document.getElementById("content-feedback-social-rebuild")?.addEventListener("click", async () => {
    const button = document.getElementById("content-feedback-social-rebuild");
    button.disabled = true; button.textContent = "提取中…";
    try { const result = await request("/api/wechat/feedback/rebuild-social", { method: "POST", body: "{}" }); toast(`图文反馈已重新生成：${result.count || 0} 条样本`, "success"); await load(); }
    catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; button.textContent = "重新生成图文反馈"; }
  });
  document.getElementById("content-feedback-project-rebuild")?.addEventListener("click", async () => {
    const button = document.getElementById("content-feedback-project-rebuild");
    button.disabled = true; button.textContent = "统计中…";
    try { const result = await request("/api/wechat/project-feedback/rebuild", { method: "POST", body: "{}" }); toast(`项目发现反馈已生成：${result.feedback?.sample_count || 0} 个项目样本`, "success"); await load(); }
    catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; button.textContent = "重新生成项目反馈"; }
  });
  document.getElementById("content-feedback-content")?.addEventListener("click", async (event) => {
    const button = event.target.closest('[data-project-feedback-action]');
    if (!button) return;
    button.disabled = true;
    try { await request(`/api/wechat/project-feedback/${button.dataset.projectFeedbackId}/${button.dataset.projectFeedbackAction}`, { method: "POST", body: "{}" }); toast(button.dataset.projectFeedbackAction === 'apply' ? '项目发现反馈已应用到下一批排序' : '本次项目发现反馈已跳过', 'success'); await load(); }
    catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
  document.getElementById('content-feedback-generate-adjustment')?.addEventListener('click', async () => {
    const button = document.getElementById('content-feedback-generate-adjustment');
    const progress = document.getElementById('content-feedback-adjustment-progress');
    button.disabled = true; button.textContent = '生成中…';
    if (progress) { progress.hidden = false; progress.className = 'feedback-adjustment-progress active'; progress.textContent = '正在准备…'; }
    try {
      const generated = await generateAdjustmentWithProgress((event) => {
        if (progress) { progress.hidden = false; progress.className = `feedback-adjustment-progress active ${event.stage || ''}`; progress.textContent = event.message || '处理中…'; }
        button.textContent = event.stage === 'planning' ? '判断目标…' : event.stage === 'patch' ? '生成 diff…' : event.stage === 'validate' ? '保存草案…' : '处理中…';
      }, feedbackMode);
      if (progress) { progress.className = 'feedback-adjustment-progress done'; progress.textContent = generated?.status === 'no_change' ? '✓ 未发现需要调整的规则，未创建草案' : '✓ 草案已生成，请检查 diff'; }
      toast(generated?.status === 'no_change' ? 'AI 判断当前没有可安全写入的规则修改，未创建草案' : 'AI 已完成两阶段判断和精确修改草案，请检查 diff 后确认写入', 'success'); await load();
    }
    catch (error) { if (progress) { progress.className = 'feedback-adjustment-progress error'; progress.textContent = `生成失败：${error.message}`; } toast(error.message, 'error'); }
    finally { button.disabled = false; button.textContent = feedbackMode === 'social' ? 'AI 生成图文技能草案' : 'AI 两阶段生成草案'; }
  });
  const adjustmentList = document.getElementById('content-feedback-adjustment-list');
  const codePopover = document.getElementById('feedback-adjustment-code-dialog');
  codePopover?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-feedback-adjustment-editor-save]');
    if (button) await saveAdjustmentEditor(button);
  });
  codePopover?.querySelectorAll('[data-feedback-adjustment-editor-close]').forEach((button) => button.addEventListener('click', closeAdjustmentEditor));
  document.getElementById('feedback-adjustment-code-editor')?.addEventListener('input', resizeAdjustmentEditor);
  document.getElementById('feedback-adjustment-code-editor')?.addEventListener('keydown', async (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeAdjustmentEditor(); }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const saveButton = codePopover?.querySelector('[data-feedback-adjustment-editor-save]');
      if (saveButton && !saveButton.disabled) await saveAdjustmentEditor(saveButton);
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!activeAdjustmentEditor || codePopover?.hidden) return;
    if (codePopover.contains(event.target) || event.target.closest('[data-feedback-adjustment-edit]')) return;
    closeAdjustmentEditor();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && activeAdjustmentEditor) closeAdjustmentEditor();
  });
  window.addEventListener('resize', () => {
    if (activeAdjustmentEditor && codePopover) positionAdjustmentEditor(activeAdjustmentEditor.target, codePopover);
  });
  document.addEventListener('scroll', () => {
    if (activeAdjustmentEditor && codePopover) positionAdjustmentEditor(activeAdjustmentEditor.target, codePopover);
  }, true);
  adjustmentList?.addEventListener('keydown', (event) => {
    const target = event.target.closest('[data-feedback-adjustment-edit]');
    if (!target || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    openAdjustmentEditor(target.dataset.feedbackAdjustmentEdit, target.dataset.feedbackAdjustmentLine, target);
  });
  adjustmentList?.addEventListener('click', async (event) => {
    const editTarget = event.target.closest('[data-feedback-adjustment-edit]');
    if (editTarget) { openAdjustmentEditor(editTarget.dataset.feedbackAdjustmentEdit, editTarget.dataset.feedbackAdjustmentLine, editTarget); return; }
    const button = event.target.closest('[data-feedback-adjustment-action]'); if (!button) return;
    const action = button.dataset.feedbackAdjustmentAction; const id = button.dataset.feedbackAdjustmentId;
    button.disabled = true;
    if (action === 'delete' && !window.confirm('删除这份已跳过的草案记录？不会影响已写入的配置和技能文件。')) { button.disabled = false; return; }
    try { await request(`/api/wechat/feedback/adjustments/${id}/${action}`, { method: 'POST', body: '{}' }); toast(action === 'confirm' ? '草案已确认写入' : action === 'delete' ? '草案记录已删除' : '草案已跳过', 'success'); await load(); }
    catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
}

export default async function loadContentFeedback() { bind(); await load(); }
