import { request } from "../core/http.js";
import { escapeHtml, toast, confirmAction } from "../core/ui.js";
import { state } from "../core/state.js";
import { breakingResearchHtml } from "../core/breaking-research-view.js";
import { dimensionLabels } from "../core/dimensions.js";
import { distributionLane, distributionLaneClass, readerStakeText } from "../core/distribution-view.js";
import { setArticleTopicId } from "../core/article-topic.js";

let activeTrackValue = "article";
const poolCandidates = { article: [], social_cards: [], micro_post: [] };

export function setActivePoolTrack(track) {
  activeTrackValue = ["social_cards", "micro_post"].includes(track) ? track : "article";
}

function activeTrack() {
  return activeTrackValue;
}

function announcePool(track, candidates) {
  document.dispatchEvent(new CustomEvent("topic-pool:updated", { detail: { track, candidates } }));
}

function trackElements(track) {
  if (track === "micro_post") return { count: "micro-candidate-count", list: "micro-candidate-list" };
  return track === "social_cards"
    ? { count: "social-candidate-count", list: "social-candidate-list" }
    : { count: "candidate-count", list: "candidate-list" };
}

const articleScoreFields = [
  ["event_value", "事件 T"], ["research_value", "研判 J"], ["article_value", "文章 A"],
  ["competition_penalty", "竞争 C"], ["f_score", "最终 F"],
];
const breakingScoreFields = [
  ["h", "冲突时效 H", "冲突、情绪张力、时效合成为文章基础的 60%"],
  ["b", "信息受众 B", "信息增量、受众相关性、信源可靠性合成为文章基础的 25%"],
  ["p", "影响受众 P", "影响力、受众相关性合成为文章基础的 15%"],
  ["s", "饱和扣分 S", "同题饱和扣分，直接从文章基础扣除"],
  ["d", "净修正 D", "模型最终分与 H/B/P/S 复算值的差额，包含其余风险扣分与舍入"],
  ["f", "最终 F", "突发文章适配最终分，等于模型双评分的文章分"],
];
function scoreValue(value) {
  if (value == null) return "—";
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(Math.abs(number % 1) > 1e-9 ? 1 : 0) : "—";
}
const editorialStatusLabels = {
  DISCUSS: "讨论中", WRITE_NOW: "可成稿", TEST_FIRST: "待实践验证", RESEARCH_FIRST: "待补事实",
  DROP: "暂不推进", LOCKED: "简报已锁定", locked: "已锁定", pooled: "已入池", scored: "已评分", analyzed: "已研判", review: "待核验", needs_source_data: "待补评分资料",
};
export function statusLabel(value) { return editorialStatusLabels[String(value || "")] || String(value || "待处理"); }

const researchSignalLabels = {
  timeline_change: "时间线出现变化",
  new_source_evidence: "出现新增信息",
  source_disagreement: "来源之间有分歧",
  unverified_boundary: "仍有信息待确认",
  anomaly: "反常点",
  interest_conflict: "利益冲突",
  divergence: "可发散方向",
};
const researchRelationLabels = {
  same_subject_sequence: "同一主体的连续动作",
  shared_object_comparison: "围绕同一对象的对比",
  action_comparison: "同类动作的对比",
  context_comparison: "同一场合下的不同反应",
  shared_dimension: "共享维度关系",
  trend_sequence: "趋势关系",
  sequence: "前后变化",
  response: "回应关系",
  comparison: "对比关系",
  counterexample: "反例关系",
};
const contentClassLabels = {
  news_event: "热点事件",
  open_source_technology: "开源技术",
  open_source_trend: "开源趋势",
  github_project: "纯项目",
};

// 贴文复用图文的候选卡片骨架；保留贴文评分/编辑入口与“待核验”状态语义。
export function microPostCardHtml(item) {
  const headline = item.hotspot_title || item.angle || item.candidate_id || `贴文 #${item.id}`;
  const contentClass = item.content_class || item.contentClass || item.classification?.content_class || item.classification?.contentClass;
  const contentClassTag = contentClass
    ? `<span class="dimension-tag content-class-tag">${escapeHtml(contentClassLabels[contentClass] || contentClass)}</span>`
    : ' <span class="dimension-tag">贴文</span>';
  const compositeTag = item.composite ? ' <span class="composite-tag">综合</span>' : "";
  const angle = String(item.angle || "").trim();
  const angleHtml = angle && angle !== headline
    ? `<p class="candidate-selection-reason"><b>切入角度</b>${escapeHtml(angle)}</p>`
    : "";
  const meta = [
    item.track_pool_role || item.pool_role || "贴文",
    item.source_name || item.source_group || item.source || "",
    item.risk_level ? `风险 ${item.risk_level}` : "",
  ].filter(Boolean);
  const social = item.social_score?.score || {};
  const creativeDims = social.dimensions && typeof social.dimensions === "object" ? social.dimensions : {};
  const creative = social.scoreModel === "creative-v1";
  const scoreParts = creative
    ? [["读者", creativeDims.reader_value], ["证据", creativeDims.evidence], ["账号", creativeDims.account_fit], ["时效", creativeDims.timeliness], ["简洁", creativeDims.concise_fit], ["评分", social.finalScore ?? item.track_score]]
    : [["类型", "贴文"], ["评分", scoreValue(item.track_score ?? social.finalScore)], ["渠道", "微头条"]];
  const scoreCells = scoreParts.map(([label, value]) => `<span>${escapeHtml(label)}<b>${typeof value === "number" ? scoreValue(value) : escapeHtml(String(value ?? "—"))}</b></span>`).join("");
  const status = statusLabel(item.track_status || item.status || "pooled");
  return `<article class="candidate-card${item.composite ? " composite" : ""}" data-id="${escapeHtml(item.candidate_id || `M${item.id}`)}">
    <h4>${escapeHtml(headline)}${contentClassTag}${compositeTag}</h4>
    ${angleHtml}
    <div class="candidate-meta">${meta.map(value => `<span>${escapeHtml(value)}</span>`).join("")}</div>
    <div class="score-strip micro-score-strip${creative ? " is-creative" : ""}">${scoreCells}</div>
    <div class="candidate-actions"><span class="status-pill">${escapeHtml(status)}</span><div class="candidate-action-cluster"><button type="button" class="ink-button candidate-primary-action" data-go="micro-editor/${Number(item.id)}">进入贴文编辑 →</button><details class="candidate-more"><summary aria-label="更多贴文操作">更多</summary><button type="button" class="text-button muted" data-remove-track="micro_post" data-candidate-id="${Number(item.id)}">移出贴文池</button></details></div></div>
  </article>`;
}

function uniqueBy(items, keyOf) {
  const seen = new Set();
  return (items || []).filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function researchSignalGroups(items = []) {
  const groups = new Map();
  for (const event of items || []) {
    const eventTitle = event.title || event.event_id || "相关事件";
    const semantic = event.internal_research || {};
    for (const signal of [...(semantic.anomalies || event.anomaly_points || []), ...(semantic.interest_conflicts || event.interest_conflicts || []), ...(semantic.divergence_directions || event.divergence_directions || [])]) {
      const key = `${signal.kind || "observation"}|${signal.statement || ""}`;
      const current = groups.get(key) || { ...signal, eventTitles: [] };
      if (!current.eventTitles.includes(eventTitle)) current.eventTitles.push(eventTitle);
      groups.set(key, current);
    }
  }
  return [...groups.values()];
}

function researchSignalList(items = []) {
  if (!items.length) return '<p class="muted">暂无可由现有事件卡直接确认的信号。</p>';
  return `<div class="candidate-research-signal-grid">${items.map((item) => `<article class="candidate-research-signal"><span class="research-signal-label">${escapeHtml(researchSignalLabels[item.kind] || "观察点")}</span><p>${escapeHtml(item.statement || "暂无说明")}</p>${item.eventTitles?.length ? `<small>涉及：${escapeHtml(item.eventTitles.join("、"))}</small>` : ""}</article>`).join("")}</div>`;
}

function relationView(item, titleById, referenceTitleById = new Map()) {
  const names = (item.event_ids || []).map((id) => titleById.get(String(id)) || `事件 ${String(id).slice(0, 8)}`).filter(Boolean);
  const referenceNames = (item.reference_event_ids || []).map((id) => referenceTitleById.get(String(id)) || `外部参考 ${String(id).slice(0, 8)}`).filter(Boolean);
  const temporal = String(item.temporal_order || "");
  const temporalText = item.relation_label || researchRelationLabels[item.relation_kind] || (temporal.includes("_before_") ? "时间上前后相接" : "时间先后仍待确认");
  const dimensions = (item.shared_dimensions || []).filter(Boolean).join("、");
  return { ...item, names: [...names, ...referenceNames], label: researchRelationLabels[item.relation_kind] || researchRelationLabels[item.relation_type] || "事件关系", temporalText, dimensions };
}

function researchContextHtml(context) {
  if (!context) return '<p class="muted">本创作记录尚未生成阶段 0 讨论研判产物。</p>';
  const scope = context.scope?.events || [];
  const signals = context.internal_research || context.internal_signals || [];
  const relations = context.inter_event_research || context.relations || [];
  const materials = context.verified_research_materials || context.research_materials || [];
  const reports = context.research_reports || [];
  const topicCandidates = context.topic_candidates || (context.topic_candidate?.candidate_title ? [context.topic_candidate] : []);
  const titleById = new Map(scope.map((item) => [String(item.event_id), item.title || `事件 ${String(item.event_id).slice(0, 8)}`]));
  const referenceTitleById = new Map((context.reference_events || []).map((item) => [String(item.reference_id), item.title || `外部参考 ${String(item.reference_id).slice(0, 8)}`]));
  const signalGroups = researchSignalGroups(signals);
  const relationGroups = uniqueBy(relations, (item) => `${item.relation_kind || item.relation_type || "relation"}|${[...(item.event_ids || []), ...(item.reference_event_ids || [])].map(String).sort().join(",")}`).map((item) => relationView(item, titleById, referenceTitleById));
  const relationById = new Map(relationGroups.map((item) => [String(item.relation_id || ""), item]));
  const topicRelationHtml = (topic) => {
    const linked = [...new Set((topic.relation_ids || []).map(String))].map((id) => relationById.get(id)).filter(Boolean);
    if (!linked.length) return "";
    return `<p><b>关系来源：</b>${linked.map((item) => `${escapeHtml(item.relation_id || "关系")} · ${escapeHtml(item.label)}：${escapeHtml(item.relationship_statement || item.names.join(" 与 "))}`).join("；")}</p>`;
  };
  const relationItemHtml = (item) => `<article class="candidate-research-relation"><div><span class="research-relation-label">${escapeHtml(item.label)}</span><span class="research-confidence">${escapeHtml(item.confidence === "high" ? "较强依据" : item.confidence === "medium" ? "有一定依据" : "待进一步确认")}</span></div><p>${escapeHtml(item.relationship_statement || item.names.join(" 与 "))}</p>${item.differences?.length ? `<small>具体差异：${escapeHtml(item.differences.join("；"))}</small>` : ""}<small>涉及：${escapeHtml(item.names.join("、"))}${item.dimensions ? ` · 研判依据：${escapeHtml(item.dimensions)}` : ""}${item.reference_event_ids?.length ? ` · 外部参考：${escapeHtml(item.reference_event_ids.join("、"))}` : ""}</small></article>`;
  const relationHtml = relationGroups.length ? relationGroups.map(relationItemHtml).join("") : '<p class="muted">目前没有足够证据形成前后、回应、对比或趋势关系；不会因为关键词相同强行拼题。</p>';
  const openQuestions = uniqueBy([
    ...(context.evidence_boundary?.open_questions || []),
    ...signals.flatMap((item) => (item.internal_research?.divergence_directions || item.divergence_directions || []).map((signal) => signal.question || signal.statement)),
  ], (item) => item).filter(Boolean);
  const eventNames = uniqueBy(scope.map((item) => item.title).filter(Boolean), (item) => item);
  const referenceEvents = context.reference_events || [];
  const referenceHtml = referenceEvents.length ? `<section class="candidate-research-involved"><h3>外部参考材料</h3><p class="muted">这些材料只用于支持对比、趋势或反例关系，不属于本创作记录 Top-K 事件，也不能直接当作本文事实。</p><ul>${referenceEvents.map((item) => `<li>${escapeHtml(item.title || item.reference_id || "未命名参考")}${item.evidence_level ? `（${escapeHtml(item.evidence_level)}）` : ""}</li>`).join("")}</ul></section>` : "";
  const stageLabel = topicCandidates.length ? "已形成候选选题" : "研判中";
  const signalCard = (item) => `<article class="candidate-research-signal"><span class="research-signal-label">${escapeHtml(researchSignalLabels[item.kind] || item.label || "研判点")}</span><p>${escapeHtml(item.statement || item.question || "暂无说明")}</p>${item.expected ? `<small>预期：${escapeHtml(item.expected)}</small>` : ""}${item.question && item.statement !== item.question ? `<small>可继续追问：${escapeHtml(item.question)}</small>` : ""}${item.eventTitles?.length ? `<small>涉及：${escapeHtml(item.eventTitles.join("、"))}</small>` : ""}</article>`;
  const signalSection = (title, kind, empty) => { const values = signalGroups.filter((item) => item.kind === kind); return `<section class="research-subsection"><div class="research-section-head"><h4>${title}</h4><span>${values.length} 条</span></div>${values.length ? `<div class="candidate-research-signal-grid">${values.map(signalCard).join("")}</div>` : `<p class="muted">${empty}</p>`}</section>`; };
  const topicHtml = topicCandidates.length ? topicCandidates.map((topic) => `<article class="research-topic-seed"><span class="research-signal-label">候选选题 · ${escapeHtml(topic.topic_type || "讨论命题")}</span><h4>${escapeHtml(topic.candidate_title || topic.title || "未命名候选")}</h4><p><b>核心问题：</b>${escapeHtml(topic.core_question || topic.discussion_question || "待编辑确认")}</p><p><b>切入角度：</b>${escapeHtml(topic.angle || "待编辑确认")}</p><p><b>命题种子：</b>${escapeHtml(topic.thesis_seed || "待编辑确认")}</p>${topicRelationHtml(topic)}<small>仅供编辑会确认，不代表作者最终立场。</small></article>`).join("") : '<p class="muted">当前研判还没有形成候选选题，不展示泛化的新闻复述。</p>';
  const materialHtml = materials.length ? `<section class="candidate-research-materials"><div class="research-section-head"><h3>已验证写作素材</h3><span>${materials.length} 条</span></div><div class="candidate-research-signal-grid">${materials.map((item) => `<article class="candidate-research-signal"><span class="research-signal-label">${escapeHtml(item.material_type || "研判素材")}</span><p>${escapeHtml(item.statement || item.interpretation || "暂无说明")}</p>${item.expected ? `<small>预期：${escapeHtml(item.expected)}</small>` : ""}${item.observed ? `<small>观察：${escapeHtml(item.observed)}</small>` : ""}${item.gap ? `<small>落差：${escapeHtml(item.gap)}</small>` : ""}${item.interpretation ? `<small>写作解释：${escapeHtml(item.interpretation)}</small>` : ""}${item.writing_angles?.length ? `<small>可写角度：${escapeHtml(item.writing_angles.join("；"))}</small>` : ""}${item.thesis_seeds?.length ? `<small>观点种子：${escapeHtml(item.thesis_seeds.join("；"))}</small>` : ""}</article>`).join("")}</div></section>` : '<section class="candidate-research-materials"><p class="muted">当前没有经过证据验证的写作素材。</p></section>';
  const reportHtml = reports.length ? `<section class="candidate-research-reports"><div class="research-section-head"><h3>模型原始研判报告</h3><span>${reports.length} 个事件</span></div>${reports.map((item) => `<details open><summary>${escapeHtml(item.title || item.event_id || "事件研判")}</summary><pre>${escapeHtml(item.report_markdown || "模型未返回报告")}</pre></details>`).join("")}</section>` : "";
  return `<div class="candidate-research-summary"><div class="candidate-research-badges"><span>${stageLabel}</span><span>T 榜前 ${escapeHtml(context.scope?.top_k ?? "—")}</span><span>涉及 ${scope.length} 个事件</span>${context.event_value == null ? "" : `<span>事件价值 T ${escapeHtml(context.event_value)}</span>`}</div>
    <p class="muted">先看研判如何形成选题，再回看事件事实。这里不是新闻摘要，也不是作者最终观点。</p>
    <section class="candidate-research-topic-section"><div class="research-section-head"><h3>由研判形成的候选选题</h3><span>${topicCandidates.length} 条</span></div>${topicHtml}</section>
    ${eventNames.length ? `<section class="candidate-research-involved"><h3>涉及哪些事件</h3><div class="research-event-chips">${eventNames.map((name) => `<span>${escapeHtml(name)}</span>`).join("")}</div></section>` : ""}
    ${reportHtml}${materialHtml}<section class="candidate-research-internal"><div class="research-section-head"><h3>事件内部的研判</h3><span>反常 / 利益冲突 / 可发散</span></div>${signalSection("反常点", "anomaly", "暂无可确认的反常点")}${signalSection("利益冲突", "interest_conflict", "事件卡没有提供可确认的参与方利益冲突；来源分歧不直接等同于利益冲突")}${signalSection("可发散方向", "divergence", "暂无可发散方向")}</section>
    <section class="candidate-research-inter-event"><div class="research-section-head"><h3>事件之间的研判</h3><span>前后 / 回应 / 对比 / 趋势</span></div>${relationHtml}</section>
    ${referenceHtml}
    <section class="candidate-research-boundary"><div class="research-section-head"><h3>写作前还要确认</h3><span>不是已确认事实</span></div>${openQuestions.length ? `<ul>${openQuestions.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : '<p class="muted">当前没有额外的待确认问题。</p>'}</section>
    <details class="candidate-research-raw"><summary>查看原始证据字段（高级）</summary><pre>${escapeHtml(JSON.stringify({ scope: context.scope, internal_research: signals, inter_event_research: relations, reference_events: referenceEvents }, null, 2))}</pre></details>
  </div>`;
}

async function openCandidateResearch(candidateId) {
  const dialog = document.getElementById("candidate-research-dialog");
  const title = document.getElementById("candidate-research-title");
  const content = document.getElementById("candidate-research-content");
  if (!dialog || !title || !content) return;
  title.textContent = "正在读取选题研判…";
  content.innerHTML = '<p class="muted">正在读取事件信息与研判内容…</p>';
  dialog.showModal();
  try {
    const candidate = await request(`/api/candidates/${Number(candidateId)}`);
    title.textContent = candidate.event_card?.conclusion || candidate.hotspot_title || "选题研判";
    const researchBody = candidate.breaking_analysis
      ? breakingResearchHtml(candidate.breaking_analysis)
      : `${researchContextHtml(candidate.research_context)}<section class="candidate-research-events"><h3>关联事件信息</h3>${(candidate.events || []).map((event) => `<article><b>${escapeHtml(event.title || "事件")}</b><p>${escapeHtml(event.card?.conclusion || "事件卡暂无结论")}</p>${event.card?.confirmed_facts?.length ? `<ul>${event.card.confirmed_facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join("")}</ul>` : ""}</article>`).join("") || '<p class="muted">暂无关联事件信息。</p>'}</section>`;
    content.innerHTML = `<section class="candidate-research-candidate"><span class="kicker">${escapeHtml(candidate.candidate_id || "候选选题")}</span><p>${escapeHtml(candidate.angle || "研判角度尚未锁定")}</p><p>${escapeHtml(candidate.thesis || "作者命题尚未锁定")}</p></section>${researchBody}`;
  } catch (error) {
    title.textContent = "选题研判读取失败";
    content.innerHTML = `<p class="pipeline-error">${escapeHtml(error.message)}</p>`;
  }
}

function renderCandidates(candidates, track = activeTrack()) {
  const elements = trackElements(track);
  // 选题池展示全部已生成候选；F 只作为评分信息，不再承担页面隐藏逻辑，也不再按文章类型筛选。
  const visible = candidates;
  const count = document.getElementById(elements.count);
  if (count) count.textContent = visible.length + " 条";
  const list = document.getElementById(elements.list);
  if (!list) return;
  if (track === "micro_post") {
    list.innerHTML = visible.length
      ? visible.map(microPostCardHtml).join("")
      : '<div class="empty-state">暂无贴文候选，可重新研判创作记录或在突发专题中选择贴文。</div>';
    return;
  }
  // 重叠标注：候选之间共享热点（同一事件被多个维度候选覆盖）时给出提示
  const overlapByCandidate = new Map();
  for (const item of visible) {
    const ids = new Set(item.member_hotspot_ids || []);
    if (!ids.size) continue;
    const shared = candidates
      .filter((other) => other.id !== item.id && (other.member_hotspot_ids || []).some((id) => ids.has(id)))
      .map((other) => other.hotspot_title || other.candidate_id)
      .slice(0, 2);
    if (shared.length) overlapByCandidate.set(item.id, shared);
  }
  list.innerHTML = visible.length
    ? visible.map((item) => {
        // 图文候选统一展示图文评分；编辑入口只按工具图文/事件图文分流。
        const isCustom = track === "social_cards" && String(item.output_mode||"").includes("custom-cards");
        const isEvent = track === "social_cards" && !isCustom && String(item.output_mode||"").includes("event-cards");
        const socialTarget = isCustom ? "social-custom" : isEvent ? "social-event" : "social-editor";
        const socialLabel = isCustom ? "自定义" : isEvent ? "事件" : "工具";
        const missingSocialScore = track === "social_cards" && !isCustom && !item.social_score;
        const isIndependentWriting = track === "article" && ["wechat-experience","wechat-tutorial"].includes(String(item.output_mode||""));
        const primaryAction = track === "article"
          ? isIndependentWriting
            ? `<button class="ink-button candidate-primary-action" data-writing-topic-id="${item.id}">进入文章编辑器 →</button>`
            : `<button class="ink-button candidate-primary-action" data-editorial-id="${item.id}">进入热点事件创作 →</button>`
          : `<button class="ink-button candidate-primary-action" data-social-editor-id="${item.id}" data-social-target="${socialTarget}">进入${socialLabel}图文编辑室 →</button>`;
        const social=item.social_score?.score||{};
        const eventProfile = social.scoreProfile === "event";
        const breaking=track==="article"?item.breaking_score:null;
        const creative = social.scoreModel === 'creative-v1';
        const creativeDims = social.dimensions && typeof social.dimensions === 'object' ? social.dimensions : social;
        const creativeTotal = social.finalScore ?? item.track_score;
        const socialParts=creative
          ? (isEvent
            ? [['读者',creativeDims.reader_value],['证据',creativeDims.evidence],['账号',creativeDims.account_fit],['视觉',creativeDims.visual_clarity],['FIT',creativeTotal]]
            : [['读者',creativeDims.reader_value],['证据',creativeDims.evidence],['账号',creativeDims.account_fit],['实用',creativeDims.practical_use],['易用',creativeDims.usability],['FIT',creativeTotal]])
          : social.scoreModel==='g_social-v1'
            ? [['事实',social.factSupport],['视觉',social.visualPotential],['读者',social.readerValue],['清晰',social.contentClarity],['就绪',social.productionReadiness],['扣分',Number(social.saturationPenalty||0)+Number(social.riskPenalty||0)+Number(social.missingEvidencePenalty||0)],['G',social.finalScore]]
            : (isEvent || eventProfile)
              ? [['信息',social.informationDensity],['叙事',social.visualNarrative],['冲突',social.conflictEmotion],['时效',social.timeliness],['受众',social.audienceRelevance],['证据',social.evidenceCompleteness],['评分',social.finalScore ?? item.track_score]]
              : [['工具',social.toolClarity],['场景',social.scenarioValue],['演示',social.demonstrability],['拆页',social.visualPotential],['收藏',social.saveSearchValue],['来源',social.sourceCompleteness],['事实扣',social.factGapPenalty],['权限扣',social.permissionRiskPenalty],['FIT',social.finalScore ?? item.track_score]];
        const socialChannel = String(item.output_mode||"").startsWith("xiaohongshu") ? "小红书" : "公众号";
        const customChannel = item.output_mode === "wechat-custom-cards" ? "公众号" : "小红书";
        const scoreStrip=track==='social_cards'
          ? (isCustom
            ? `<div class="score-strip"><span>类型<b>自定义图文</b></span><span>评分<b>${social.finalScore ?? item.track_score ?? '—'}</b></span><span>渠道<b>${customChannel}</b></span></div>`
            : `<div class="score-strip social-fit-strip">${socialParts.map(([label,value])=>`<span>${label}<b>${value==null?'—':Number(value).toFixed(Number(value)%1?1:0)}</b></span>`).join('')}</div>`)
          : `<div class="score-strip article-score-strip">${articleScoreFields.map(([field,label]) => `<span title="${label}">${label}<b>${item[field] == null ? "—" : Number(item[field]).toFixed(item[field] % 1 ? 1 : 0)}</b></span>`).join("")}</div>`;
        const finalScoreStrip = missingSocialScore
          ? `<p class="candidate-score-missing">暂无评分详情 · 该候选进入图文池时未保存评分；仍可进入编辑室继续。</p>`
          : breaking
            ? `<div class="score-strip breaking-score-strip">${breakingScoreFields.map(([field,label,title])=>`<span title="${title}">${label}<b>${scoreValue(breaking[field])}</b></span>`).join("")}</div>`
            : scoreStrip;
        const breakingScoreNote=breaking
          ? `<p class="candidate-selection-reason breaking-score-note"><b>突发双评分</b>文章基础 = 冲突/情绪/时效 H×60% + 信息/受众/信源 B×25% + 影响/受众 P×15%；最终 F = 文章基础 − 饱和扣分 S + 净修正 D。该路径不套用常规 T/J/A/C/F 公式。</p>`
          : "";
        // 综合候选（维度组）展示组标题（如"腾讯近期动态"），单热点候选优先展示事件摘要，与编辑室口径一致
        const headline = track === "article" && !item.composite && item.event_conclusion ? item.event_conclusion : item.hotspot_title;
        const dimensionLabel = dimensionLabels[item.dimension] || "";
        const articleTypeLabel=isIndependentWriting?(item.output_mode==="wechat-experience"?"心得经验":"使用教程"):item.editorial_category||"热点事件";
        const articleTypeTagClass=isIndependentWriting
          ? "dimension-tag"
          : "dimension-tag";
        const contentClass = item.content_class || item.contentClass || item.classification?.content_class || item.classification?.contentClass;
        const contentClassTag = track === 'social_cards' && !isCustom && contentClass
          ? ` <span class="dimension-tag content-class-tag">${escapeHtml(contentClassLabels[contentClass] || contentClass)}</span>`
          : "";
        const materialTypeTag=track==='social_cards'&&!isCustom&&!contentClass&&item.material_type
          ? ` <span class="dimension-tag">${escapeHtml(item.material_type==='repository'?'GitHub 项目':'事件图文')}</span>`
          : "";
        const lane=distributionLane(item.distribution_lane);
        const distributionSummary=track==="article"?`<div class="candidate-distribution" aria-label="分发判断"><span class="distribution-lane distribution-lane-${distributionLaneClass(lane)}">${escapeHtml(lane)}</span><p><b>读者利益</b>${escapeHtml(readerStakeText(item.reader_stake))}${item.reader_stake_score==null?'':` <small>（B 受众 ${Number(item.reader_stake_score).toFixed(1)}/5）</small>`}</p></div>`:"";
        const routeSummary = track === "article" && item.content_route === "social_only"
          ? `<p class="candidate-selection-reason"><b>内容路线</b>默认图文，不自动进入文章池</p>`
          : item.score_status === "needs_source_data"
            ? `<p class="candidate-selection-reason"><b>评分状态</b>${escapeHtml(item.score_warning || "缺少事件价值或事实资料，补齐后再评分")}</p>`
            : "";
        const card = `<article class="candidate-card ${item.composite ? "composite" : ""}" data-id="${escapeHtml(item.candidate_id)}">
          <h4>${escapeHtml(headline)}${track==="article"?` <span class="${articleTypeTagClass}">${articleTypeLabel}</span>`:""}${contentClassTag}${materialTypeTag}${dimensionLabel ? ` <span class="dimension-tag dimension-${escapeHtml(item.dimension)}">${dimensionLabel}</span>` : ""}${item.composite ? ' <span class="composite-tag">综合</span>' : ""}</h4>
          ${track==='article'&&!item.composite&&item.event_conclusion?`<p class="candidate-description">代表报道：${escapeHtml(item.hotspot_title)}</p>`:''}
          ${track==='social_cards'&&item.repository_description?`<p class="candidate-description">${escapeHtml(item.repository_description)}</p>`:''}
          ${track==='social_cards'&&item.social_selection_reason?`<p class="candidate-selection-reason"><b>入选理由</b>${escapeHtml(item.social_selection_reason)}</p>`:''}
          ${distributionSummary}
          ${routeSummary}
          ${breakingScoreNote}
          <div class="candidate-meta"><span>${escapeHtml(item.track_pool_role || item.pool_role)}</span><span>${item.composite ? `多源综合${item.hotspot_count ? ` · ${item.hotspot_count}条报道` : ""}` : escapeHtml(item.source_name || item.source_group || item.source)}</span><span>风险 ${escapeHtml(item.risk_level)}</span></div>
          ${overlapByCandidate.has(item.id) ? `<p class="candidate-overlap">与「${overlapByCandidate.get(item.id).map((name) => escapeHtml(name)).join("」「")}」共享事件素材</p>` : ""}
          ${finalScoreStrip}
          <div class="candidate-actions"><span class="status-pill">${escapeHtml(statusLabel(track === "article" && item.score_status === "needs_source_data" ? "needs_source_data" : track === "article" ? (item.brief_status || item.track_status || item.status) : (item.track_status || "pooled")))}</span><div class="candidate-action-cluster"><button type="button" class="text-button" data-topic-research="${item.id}">查看研判</button>${primaryAction}<details class="candidate-more"><summary aria-label="更多选题操作">更多</summary><button class="text-button muted" data-remove-track="${track}" data-candidate-id="${item.id}">移出本池</button></details></div></div>
        </article>`;
        return card;
      }).join("")
    : `<div class="empty-state">${track === "article"
      ? '暂无文章候选。可在下方「AI 预选意见」把尚未入池的事件加入候选；如需新增选题，请从热点雷达把事件加入创作记录后重新研判。'
      : '暂无图文候选。可在下方「AI 图文预选意见」手动加入，或等待事件研判产生达到 G_social 入池线的候选。'}</div>`;
}

// 文章/图文预选排行榜共用的展开收起：状态用 class 表达，按钮同步 aria-expanded
function bindRankingToggle(toggle, list, items, render) {
  if (!toggle || !list) return;
  // 文案从 class 状态推导，避免重载后脱节
  const sync = () => {
    const expanded = list.classList.contains("expanded");
    toggle.textContent = expanded ? "收起" : `展开(${items.length}条)`;
    toggle.setAttribute("aria-expanded", String(expanded));
  };
  if (list.classList.contains("expanded")) render(items, list);
  sync();
  toggle.onclick = () => {
    const expanded = list.classList.toggle("expanded");
    sync();
    if (expanded) render(items, list);
  };
}

async function loadRanking() {
  const batch = state.batches.find((b) => b.id === state.activeBatchId);
  if (!batch) return;
  try {
    const items = await request(`/api/batches/${encodeURIComponent(batch.id)}/ranking`);
    const panel = document.getElementById("ranking-panel");
    if (!panel) return;
    if (!items.length) {
      panel.hidden = true;
      state.rankingItems = [];
      return;
    }
    panel.hidden = false;
    document.getElementById("ranking-list")?.classList.remove("expanded");
    bindRankingToggle(document.getElementById("toggle-ranking"), document.getElementById("ranking-list"), items, renderRankingList);
    state.rankingItems = items;
  } catch (error) { toast("排行榜加载失败：" + error.message, "error"); }
}

function renderRankingList(items, container) {
  const statusLabel = (status) => ({ in_pool: "已入池", not_in_pool: "未入池", selected_not_persisted: "预选通过，未保存候选" }[status] || status || "未记录");
  container.innerHTML = items.map(function (item) {
    const reason = item.inPool
      ? '<span class="muted">已进入文章池</span>'
      : `<span class="muted">${escapeHtml(item.eliminationReason || "文章池筛选原因未记录")}</span>`;
    const cls = item.inPool ? "ranking-row in-pool" : "ranking-row";
    const btn = item.inPool
      ? ""
      : `<button class="text-button" data-ranking-add="${item.hotspotId}">加入候选</button>`;
    return `<div class="${cls}"><span class="ranking-rank">#${item.rank}</span><span class="ranking-score" title="热点初筛分，不是文章 F 分">${item.score}</span><div class="ranking-title"><b>${escapeHtml(item.title)}</b>${reason}<small class="ranking-track-summary">文章：${escapeHtml(statusLabel(item.selection?.article?.status || (item.inPool ? "in_pool" : "not_in_pool")))} · 图文：${escapeHtml(statusLabel(item.selection?.social_cards?.status || (item.inPoolByTrack?.social_cards ? "in_pool" : "not_in_pool")))}</small></div><div class="ranking-actions">${btn}<details class="ranking-stage-details" data-selection-trace-details data-hotspot-id="${item.hotspotId}"><summary>阶段轨迹</summary><div class="muted">展开查看阶段筛选结果</div></details></div></div>`;
  }).join("");
  bindSelectionTraceDetails(container);
}

function bindSelectionTraceDetails(container) {
  const track = container.id === "social-ranking-list" ? "social_cards" : "article";
  container.querySelectorAll("[data-selection-trace-details]").forEach((details) => {
    details.addEventListener("toggle", async () => {
      if (!details.open || details.dataset.loaded === "true") return;
      const content = details.querySelector("div");
      content.textContent = "正在读取筛选轨迹…";
      try {
        const result = await request(`/api/batches/${encodeURIComponent(state.activeBatchId)}/selection-trace?hotspotId=${encodeURIComponent(details.dataset.hotspotId)}&track=${encodeURIComponent(track)}`);
        const item = result.items?.[0];
        const stages = item?.tracks?.[track]?.stages || [];
        const stageStatus = (status) => ({ passed: "通过", blocked: "阻断", not_selected: "未入选", not_reached: "未执行", not_applicable: "不适用", unreported: "待核对" }[status] || status || "未记录");
        content.innerHTML = stages.length
          ? `<ol>${stages.map((stage) => `<li><b>${escapeHtml(stage.stage)}</b> · ${escapeHtml(stageStatus(stage.status))}${stage.reason ? `：${escapeHtml(stage.reason)}` : ""}</li>`).join("")}</ol>`
          : '<span class="muted">当前创作记录没有可用的阶段产物。</span>';
        details.dataset.loaded = "true";
      } catch (error) {
        content.textContent = `读取失败：${error.message}`;
      }
    });
  });
}

async function loadSocialRanking() {
  const batch=state.batches.find((item)=>item.id===state.activeBatchId);if(!batch)return;
  try{
    const items=await request(`/api/batches/${encodeURIComponent(batch.id)}/social-ranking`);
    const panel=document.getElementById('social-ranking-panel');
    if(!panel)return;
    if(!items.length){panel.hidden=true;state.socialRankingItems=[];return;}
    panel.hidden=false;
    document.getElementById('social-ranking-list')?.classList.remove('expanded');
    bindRankingToggle(document.getElementById('toggle-social-ranking'),document.getElementById('social-ranking-list'),items,renderSocialRankingList);
    state.socialRankingItems=items;
  }catch(error){toast('图文排行榜加载失败：'+error.message,'error');}
}

function renderSocialRankingList(items,container){
  const statusLabel=(status)=>({in_pool:'已入池',not_in_pool:'未入池',selected_not_persisted:'预选通过，未保存候选'}[status]||status||'未记录');
  container.innerHTML=items.map((item)=>{
    const opinion=item.inPool?`已进入图文池${item.qualificationReason?` · ${item.qualificationReason}`:''}`:(item.rejectionReason||((item.reasons||[]).join(' · ')||'未进入图文池'));
    const cls=item.inPool?'ranking-row in-pool':'ranking-row';
    const routeLabel=String(item.outputMode||'').includes('tool-cards')||item.materialType==='repository'?'工具图文':'事件图文';
    const button=item.inPool?'':`<button class="text-button" data-social-ranking-add="${item.hotspotId}" title="将作为${routeLabel}加入图文池">加入图文池</button>`;
    return `<div class="${cls}"><span class="ranking-rank">#${item.socialRank}</span><span class="ranking-score" title="图文 G_social 分">${item.socialScore}</span><div class="ranking-title"><b>${escapeHtml(item.title)}</b><span class="muted">${escapeHtml(opinion)}</span><small class="ranking-track-summary">文章：${escapeHtml(statusLabel(item.selection?.article?.status || (item.inPoolByTrack?.article ? "in_pool" : "not_in_pool")))} · 图文：${escapeHtml(statusLabel(item.selection?.social_cards?.status || (item.inPool ? "in_pool" : "not_in_pool")))}</small></div><div class="ranking-actions">${button}<details class="ranking-stage-details" data-selection-trace-details data-hotspot-id="${item.hotspotId}"><summary>阶段轨迹</summary><div class="muted">展开查看阶段筛选结果</div></details></div></div>`;
  }).join('');
  bindSelectionTraceDetails(container);
}

export async function loadTopicPool(track = activeTrack()) {
  const batch = state.batches.find((b) => b.id === state.activeBatchId);
  if (!batch) return null;
  track = ["social_cards", "micro_post"].includes(track) ? track : "article";
  const list = document.getElementById(trackElements(track).list);
  if (list) {
    list.setAttribute("aria-busy", "true");
    list.innerHTML = '<div class="empty-state">正在加载候选选题…</div>';
  }
  try {
    const [detail, candidates] = await Promise.all([
      request(`/api/batches/${encodeURIComponent(batch.id)}`),
      request(`/api/batches/${encodeURIComponent(batch.id)}/candidates?track=${encodeURIComponent(track)}`),
    ]);
    if (state.activeBatchId !== batch.id) return null;
    poolCandidates[track] = Array.isArray(candidates) ? candidates : [];
    state.currentBatch = detail;
    state.candidates = poolCandidates[track];
    renderCandidates(poolCandidates[track], track);
    announcePool(track, poolCandidates[track]);
    if (track === "article") await loadRanking(); else if (track === "social_cards") await loadSocialRanking();
    return poolCandidates[track];
  } catch (error) {
    if (state.activeBatchId !== batch.id) return null;
    poolCandidates[track] = [];
    if (list) list.innerHTML = `<div class="empty-state">读取${track === "article" ? "文章" : "图文"}选题失败：${escapeHtml(error.message)} <button class="text-button" data-pool-reload="${track}">重试</button></div>`;
    const count = document.getElementById(trackElements(track).count);
    if (count) count.textContent = "—";
    announcePool(track, null);
    return null;
  } finally {
    list?.setAttribute("aria-busy", "false");
  }
}

if (!window.__candidateTrackActionsBound) {
  window.__candidateTrackActionsBound = true;
  document.addEventListener("click", async (event) => {
    const researchDialog = document.getElementById("candidate-research-dialog");
    if (event.target.closest("[data-close-candidate-research]") || event.target === researchDialog) {
      researchDialog?.close();
      return;
    }
    const research = event.target.closest("[data-topic-research]");
    if (research) {
      await openCandidateResearch(research.dataset.topicResearch);
      return;
    }
    const writingTopic = event.target.closest("[data-writing-topic-id]");
    if (writingTopic) {
      const topicId = Number(writingTopic.dataset.writingTopicId);
      if (!topicId) return;
      if (state.activeBatchId) setArticleTopicId(state.activeBatchId, topicId, { silent: true });
      await window.go?.("editor");
      return;
    }
    const poolReload=event.target.closest("[data-pool-reload]");
    if(poolReload){
      await loadTopicPool(poolReload.dataset.poolReload);
      return;
    }
    const remove = event.target.closest("[data-remove-track]");
    if (remove) {
      const label = remove.dataset.removeTrack === "micro_post" ? "贴文池" : remove.dataset.removeTrack === "social_cards" ? "图文池" : "文章池";
      if (!await confirmAction(`确认只从${label}移出？其他选题池及候选主体不会删除。`, { confirmText: "移出" })) return;
      try {
        await request(`/api/candidates/${Number(remove.dataset.candidateId)}/tracks/${encodeURIComponent(remove.dataset.removeTrack)}`, { method: "DELETE" });
        toast(`已移出${label}`);
        await loadTopicPool(remove.dataset.removeTrack);
      } catch (error) { toast(error.message, "error"); }
    }
    const editor = event.target.closest("[data-social-editor-id]");
    if (editor) {
      await window.go?.(editor.dataset.socialTarget || "social-editor");
      await window.openSocialEditor?.(Number(editor.dataset.socialEditorId));
    }
    const socialAdd=event.target.closest('[data-social-ranking-add]');
    if(socialAdd){
      if(!await confirmAction("将该热点写入图文池？",{confirmText:"加入图文池"}))return;
      const hotspotId=Number(socialAdd.dataset.socialRankingAdd);
      const ranked=(state.socialRankingItems||[]).find((item)=>Number(item.hotspotId)===hotspotId);
      // 预选榜单已经带有路线判定（GitHub 项目→工具图文；事件→事件图文）。
      // 手动加入时必须把这条路线一起提交，否则后端只能落到候选表默认的工具图文模式。
      const socialMaterialType=ranked?.materialType || "event";
      const socialContentClass=ranked?.contentClass || (socialMaterialType==="repository" ? "github_project" : "news_event");
      const socialOutputMode=ranked?.outputMode || (socialMaterialType==="repository" ? "wechat-tool-cards" : "wechat-event-cards");
      const routeLabel=socialMaterialType==="repository" ? "工具图文" : "事件图文";
      try{
        await request(`/api/batches/${encodeURIComponent(state.activeBatchId)}/candidates`,{method:'POST',body:JSON.stringify({hotspotIds:[hotspotId],tracks:['social_cards'],track:'social_cards',socialScoreDetails:ranked?.socialScoreDetails,socialMaterialType,socialContentClass,socialOutputMode,poolRole:'人工补选'})});
        toast(`已加入图文池 · ${routeLabel}`);
        await loadTopicPool('social_cards');
      }catch(error){toast(error.message, "error");}
    }
    const rankingAdd = event.target.closest("[data-ranking-add]");
    if (rankingAdd) {
      const hid = Number(rankingAdd.dataset.rankingAdd);
      if (hid && state.activeBatchId) {
        if (!await confirmAction("将该热点写入文章候选池？", { confirmText: "加入候选" })) return;
        try {
          await request(`/api/batches/${encodeURIComponent(state.activeBatchId)}/candidates`, { method: "POST", body: JSON.stringify({ hotspotIds: [hid] }) });
          toast("已加入候选池");
          await loadTopicPool('article');
        } catch (error) { toast(error.message, "error"); }
      }
    }
    const removeCandidate = event.target.closest("[data-remove-candidate]");
    if (removeCandidate) {
      const id = Number(removeCandidate.dataset.removeCandidate);
      if (!await confirmAction("确认移除此候选？", { confirmText: "移除" })) return;
      try {
        await request(`/api/candidates/${id}`, { method: "DELETE" });
        toast("已移除");
        await loadTopicPool('article');
        await window.loadEditorialRoom?.();
      } catch (error) { toast(error.message, "error"); }
    }
  });
}

export default loadTopicPool;
