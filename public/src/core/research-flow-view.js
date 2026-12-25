// Pure HTML renderer for the dashboard's per-event research flow. It intentionally
// renders only the compact projection built from persisted research artifacts.

const escapeFlowHtml = (value = "") => String(value).replace(/[&<>'"]/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));

const shortFlowText = (value, limit = 72) => {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized;
};

const FLOW_FORMATS = {
  article: "文章",
  event_cards: "事件图文",
  tool_cards: "工具图文",
  micro_post: "微头条",
};

const FLOW_ROUTES = {
  article: "overview",
  event_cards: "overview/social",
  tool_cards: "overview/social",
  micro_post: "micro-editor",
};

const FLOW_EVIDENCE_STATUS = {
  needs_evidence: "待补证",
  rejected: "复核淘汰",
};

function flowMainlineNode(mainline) {
  if (!mainline?.id) {
    return '<div class="research-flow-node is-missing"><span class="research-flow-node-label">主线</span><b>未挂主线</b><small>未记录有效主线</small></div>';
  }
  const multi = mainline.kind === "multi_event";
  const baseline = mainline.origin === "event_baseline";
  const label = multi ? "多事件主线" : baseline ? "单事件主线 · 保底" : "单事件主线";
  const detail = `${mainline.id}${baseline ? " · 事件卡兜底" : multi ? " · 关系组合" : ""}`;
  return `<div class="research-flow-node ${baseline ? "is-baseline" : "is-good"}" title="${escapeFlowHtml(mainline.claim || "")}"><span class="research-flow-node-label">${escapeFlowHtml(label)}</span><small class="research-flow-node-id">${escapeFlowHtml(detail)}</small></div>`;
}

function flowScoringNode(candidate) {
  if (candidate.evidence) {
    const status = FLOW_EVIDENCE_STATUS[candidate.evidence.status] || candidate.evidence.status || "复核未通过";
    const gap = candidate.evidence.missingEvidence || candidate.evidence.reason || "未记录具体缺口";
    return `<div class="research-flow-node is-blocked"><span class="research-flow-node-label">证据复核 · ${escapeFlowHtml(status)}</span><b title="${escapeFlowHtml(gap)}">${escapeFlowHtml(shortFlowText(gap, 58))}</b><small>未进入正式评分</small></div>`;
  }
  if (candidate.score) {
    const format = FLOW_FORMATS[candidate.format] || candidate.format || "选题";
    const score = Number(candidate.score.f);
    return `<div class="research-flow-node is-good"><span class="research-flow-node-label">${escapeFlowHtml(format)} · 评分</span><b>F ${Number.isFinite(score) ? score.toFixed(1) : "—"}</b><small>${escapeFlowHtml(candidate.score.status || "ready")}</small></div>`;
  }
  const format = FLOW_FORMATS[candidate.format] || "";
  return `<div class="research-flow-node is-pending"><span class="research-flow-node-label">${format ? escapeFlowHtml(format) : "表达形式 / 评分"}</span><b>待评分</b><small>${format ? "已定形式，等待评分产物" : "等待后续阶段"}</small></div>`;
}

function flowResultNode(candidate) {
  if (candidate.evidence) {
    const status = FLOW_EVIDENCE_STATUS[candidate.evidence.status] || candidate.evidence.status || "未通过";
    return `<div class="research-flow-node is-blocked"><span class="research-flow-node-label">入池结果</span><b>未进入候选池</b><small>证据复核${escapeFlowHtml(status)} · 补证后需重新研判</small></div>`;
  }
  if (candidate.pool?.selected) {
    const route = FLOW_ROUTES[candidate.format];
    if (route) {
      return `<button type="button" class="research-flow-node is-selected research-flow-node-link" data-go="${route}" title="进入对应选题池"><span class="research-flow-node-label">入池结果 · 点击进入</span><b>${escapeFlowHtml(candidate.pool.role || "已入池")}</b><small>已通过最终选池</small></button>`;
    }
    return `<div class="research-flow-node is-selected"><span class="research-flow-node-label">入池结果</span><b>${escapeFlowHtml(candidate.pool.role || "已入池")}</b><small>已通过最终选池</small></div>`;
  }
  if (candidate.pool) {
    const reason = candidate.pool.reasonText || "未通过最终选池";
    return `<div class="research-flow-node is-out"><span class="research-flow-node-label">入池结果</span><b>未入选</b><small title="${escapeFlowHtml(reason)}">${escapeFlowHtml(shortFlowText(reason, 58))}</small></div>`;
  }
  if (candidate.score) {
    return '<div class="research-flow-node is-pending"><span class="research-flow-node-label">入池结果</span><b>待入池判定</b><small>最终选池产物尚未生成</small></div>';
  }
  return '<div class="research-flow-node is-pending"><span class="research-flow-node-label">入池结果</span><b>待处理</b><small>候选尚未完成后续阶段</small></div>';
}

function renderFlowCandidate(candidate) {
  const frameClass = candidate.evidence ? "is-blocked" : candidate.pool?.selected ? "is-selected" : candidate.pool ? "is-out" : "is-pending";
  const title = String(candidate.title || "");
  const candidateNode = `<div class="research-flow-node is-candidate"><span class="research-flow-node-label">候选 ${escapeFlowHtml(candidate.id || candidate.modelId || "")}</span><b title="${escapeFlowHtml(title)}">${escapeFlowHtml(shortFlowText(title, 54))}</b><small>${candidate.readerScore == null ? "读者入口未评分" : `读者入口 ${escapeFlowHtml(candidate.readerScore)}/20`}</small></div>`;
  return `<div class="research-flow-lane ${frameClass}">
    ${candidateNode}<span class="research-flow-arrow" aria-hidden="true">→</span>
    ${flowMainlineNode(candidate.mainline)}<span class="research-flow-arrow" aria-hidden="true">→</span>
    ${flowScoringNode(candidate)}<span class="research-flow-arrow" aria-hidden="true">→</span>
    ${flowResultNode(candidate)}
  </div>`;
}

function renderFlowEvent(event) {
  const candidates = Array.isArray(event?.candidates) ? event.candidates : [];
  const lanes = candidates.length
    ? candidates.map(renderFlowCandidate).join("")
    : `<div class="research-flow-lane is-empty"><div class="research-flow-empty"><b>${event?.coverageStatus === "uncovered" ? "未形成候选" : "尚无候选"}</b><span>${escapeFlowHtml(event?.coverageReason || (event?.coverageStatus === "unreported" ? "候选覆盖尚未生成" : "尚未记录未形成原因"))}</span></div></div>`;
  return `<article class="research-flow-event">
    <header class="research-flow-event-head"><b>${escapeFlowHtml(event?.title || event?.id || "")}</b><small>${escapeFlowHtml(event?.id || "")}</small></header>
    <div class="research-flow-lanes">${lanes}</div>
  </article>`;
}

export function renderResearchFlowHtml(flow) {
  if (!flow || !Array.isArray(flow.events) || !flow.events.length) return "";
  const summary = flow.summary || {};
  const count = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  return `<section class="research-flow-overview" aria-label="逐事件研判流转">
    <header class="research-flow-overview-head">
      <div><b>逐事件研判流转</b><small>来自本次研判产物 · 每个事件如何走到候选、评分与入池</small></div>
      <div class="research-flow-totals" aria-label="研判流转统计">
        <span><b>${count(summary.events ?? flow.events.length)}</b> 个事件</span>
        <span><b>${count(summary.candidates)}</b> 条候选</span>
        <span><b>${count(summary.scored)}</b> 条已评分</span>
        <span><b>${count(summary.selected)}</b> 条入池</span>
      </div>
    </header>
    <div class="research-flow-events">${flow.events.map(renderFlowEvent).join("")}</div>
    <p class="research-flow-foot">仅展示当前产物中保留的候选；进行中或尚未生成的阶段显示为待处理。详细原因见对应阶段的产物文件。</p>
  </section>`;
}
