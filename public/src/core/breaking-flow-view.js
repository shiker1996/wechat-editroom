// Pure HTML renderer for the breaking-record flow. Breaking analysis is an
// independent pipeline, so this view follows its three directions and route
// confirmations rather than reusing the per-event v4 research-flow model.

const escapeFlowHtml = (value = "") => String(value).replace(/[&<>'"]/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));

const shortFlowText = (value, limit = 58) => {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized;
};

const formatScore = (value) => {
  const number = Number(value);
  if (value == null || !Number.isFinite(number)) return "—";
  return Number.isInteger(number) ? String(number) : number.toFixed(1);
};

const RECOMMENDATION = { recommend: "建议入池", conditional: "补充材料后可入池", hold: "建议暂缓" };

const DIRECTIONS = [
  { key: "article", requested: ["article"], label: "文章", pool: "文章池" },
  { key: "social_cards", requested: ["social_cards", "tool_cards"], label: "图文", pool: "图文池" },
  { key: "micro_post", requested: ["micro_post"], label: "贴文", pool: "贴文编辑" },
];
const ROUTE_TARGETS = { article: "overview", social_cards: "overview/social", micro_post: "micro-editor" };
const ENTER_LABELS = { article: "进入文章池 →", social_cards: "进入图文池 →", micro_post: "进入贴文编辑 →" };
const SCORE_TONES = { recommend: "is-good", conditional: "is-conditional", hold: "is-hold" };

function directionScore(analysis, key) {
  if (key === "article") return analysis.article || null;
  if (key === "social_cards") return analysis.social || null;
  return analysis.micro || null;
}

function directionNode(analysis, key) {
  if (key === "article") {
    const article = analysis.article || {};
    return {
      primary: article.recommendedType || "待定文章形式",
      secondary: shortFlowText(article.thesis || article.angle || "暂无文章切入角度", 58),
    };
  }
  if (key === "social_cards") {
    const social = analysis.social || {};
    const pages = social.recommendedPages ? `建议 ${social.recommendedPages} 页` : "页数待定";
    const reason = Array.isArray(social.reasons) && social.reasons[0] ? ` · ${shortFlowText(social.reasons[0], 36)}` : "";
    return { primary: social.recommendedFormat || "待定图文形式", secondary: `${pages}${reason}` };
  }
  const micro = analysis.micro || {};
  return {
    primary: micro.angle ? shortFlowText(micro.angle, 42) : "暂无贴文角度",
    secondary: "微头条 · 快评",
  };
}

function routeLabelFor(key, rows) {
  if (key === "article") return "文章";
  if (key === "micro_post") return "贴文";
  const output = (rows || []).find((row) => row?.output_mode)?.output_mode || "";
  if (output === "wechat-tool-cards") return "工具图文";
  if (output === "wechat-event-cards") return "事件图文";
  return "图文";
}

function laneHtml(analysis, candidates, direction) {
  const { key, requested: requestedKeys, label, pool } = direction;
  const score = directionScore(analysis, key);
  const rows = Array.isArray(candidates[key]) ? candidates[key] : null;
  const requestedTracks = Array.isArray(analysis.requestedTracks) ? analysis.requestedTracks : [];
  const requested = requestedTracks.some((track) => requestedKeys.includes(track));
  const routed = Boolean(rows?.length) || requested;
  const hasScore = score?.finalScore != null && Number.isFinite(Number(score.finalScore));
  const recommendation = RECOMMENDATION[score?.recommendation] || "待评估";
  const brief = directionNode(analysis, key);

  let scoreDetail;
  if (key === "micro_post") {
    scoreDetail = `证据 ${score?.dimensions?.evidence ?? "—"} / 100 · ${recommendation}`;
  } else {
    scoreDetail = `${recommendation} · 基础 ${formatScore(score?.baseScore)} − 扣分 ${formatScore(score?.penalty)}`;
  }
  const routeLabel = routeLabelFor(key, rows);
  const routeNode = routed
    ? `<div class="research-flow-node is-good"><span class="research-flow-node-label">分流确认</span><b>已确认分流</b><small>${escapeFlowHtml(routeLabel)} → ${escapeFlowHtml(pool)}</small></div>`
    : `<div class="research-flow-node is-pending"><span class="research-flow-node-label">分流确认</span><b>未选择该方向</b><small>${score?.recommendation === "hold" ? "研判建议暂缓" : "可在上方勾选"} · 待确认</small></div>`;

  let resultNode;
  if (rows === null) {
    resultNode = '<div class="research-flow-node is-blocked"><span class="research-flow-node-label">入池结果</span><b>候选读取失败</b><small>刷新后重试</small></div>';
  } else if (rows.length) {
    const titles = rows.slice(0, 2).map((row) => row.event_conclusion || row.hotspot_title || row.candidate_id || "未命名候选");
    const firstTitle = shortFlowText(titles[0] || "", 52);
    const extra = rows.length > 1 ? ` 等 ${rows.length} 条` : "";
    resultNode = `<button type="button" class="research-flow-node is-selected research-flow-node-link" data-go="${ROUTE_TARGETS[key]}" title="进入${escapeFlowHtml(pool)}"><span class="research-flow-node-label">入池结果 · 点击进入${escapeFlowHtml(pool)}</span><b>已入池 · ${rows.length} 条候选</b><small title="${escapeFlowHtml(titles.join("；"))}">${escapeFlowHtml(firstTitle + extra)}</small></button>`;
  } else if (routed) {
    resultNode = '<div class="research-flow-node is-pending"><span class="research-flow-node-label">入池结果</span><b>候选尚未写入</b><small>分流已确认，待生成或刷新</small></div>';
  } else {
    const reason = key === "micro_post" && !hasScore
      ? "缺少贴文评分，暂缓入池"
      : score?.recommendation === "hold" ? "研判建议暂缓，可手动确认" : "等待确认分流";
    resultNode = `<div class="research-flow-node is-pending"><span class="research-flow-node-label">入池结果</span><b>尚未入池</b><small>${escapeFlowHtml(reason)}</small></div>`;
  }

  const laneClass = rows?.length ? "is-selected" : "is-pending";
  const arrow = '<span class="research-flow-arrow" aria-hidden="true">→</span>';
  const scoreTone = hasScore ? (SCORE_TONES[score?.recommendation] || "is-good") : "is-pending";
  return `<div class="research-flow-lane ${laneClass}">
    <div class="research-flow-node is-candidate"><span class="research-flow-node-label">${escapeFlowHtml(label)}方向</span><b>${escapeFlowHtml(brief.primary)}</b><small>${escapeFlowHtml(brief.secondary)}</small></div>${arrow}
    <div class="research-flow-node ${scoreTone}"><span class="research-flow-node-label">${escapeFlowHtml(label)} · 独立评分</span><b>${hasScore ? `${formatScore(score.finalScore)} 分` : "待评分"}</b><small>${escapeFlowHtml(scoreDetail)}</small></div>${arrow}
    ${routeNode}${arrow}
    ${resultNode}
  </div>`;
}

// Card footer for one breaking direction. Once a direction is in a pool, the
// card owns its entry link; otherwise the card owns the route checkbox so the
// decision sits next to the score and judgment it refers to.
export function renderBreakingCardActionHtml({ track, rows, analysis = {}, canBreakingTool = false } = {}) {
  const requested = Array.isArray(analysis.requestedTracks) ? analysis.requestedTracks : [];
  const micro = analysis.micro || {};
  const microBlocked = micro.finalScore == null || !Number.isFinite(Number(micro.finalScore));
  const microReview = !microBlocked && micro.recommendation === "hold";
  const option = (value, title, detail, attrs = "") => `<label class="breaking-route-option"><input type="checkbox" name="breakingRoute" value="${value}" ${attrs}><span class="breaking-route-copy"><b>${escapeFlowHtml(title)}</b><small>${escapeFlowHtml(detail)}</small></span></label>`;
  const pending = (title, detail) => `<div class="breaking-pool-result"><span class="breaking-pool-state is-in">${escapeFlowHtml(title)}</span><small class="breaking-pool-note">${escapeFlowHtml(detail)}</small></div>`;
  if (rows === null) return '<span class="breaking-pool-state is-error">候选读取失败，请刷新重试</span>';
  if (Array.isArray(rows) && rows.length) {
    const titles = rows.slice(0, 3).map((row) => row.event_conclusion || row.hotspot_title || row.candidate_id || "未命名候选");
    return `<div class="breaking-pool-result"><span class="breaking-pool-state is-in">已入池 · ${rows.length} 个候选</span>${titles.length ? `<ul class="breaking-candidate-titles">${titles.map((title) => `<li>${escapeFlowHtml(title)}</li>`).join("")}</ul>` : ""}<button type="button" class="outline-button breaking-enter-button" data-go="${ROUTE_TARGETS[track]}">${ENTER_LABELS[track]}</button></div>`;
  }
  if (track === "article") {
    if (requested.includes("article")) return pending("已确认分流 · 文章", "候选待生成或尚未写入，可稍后刷新查看。");
    return `<div class="breaking-card-route"><div class="breaking-route-inline-options">${option("article", "纳入文章分流", analysis.article?.recommendation === "hold" ? "建议暂缓 · 可手动确认" : "写入文章池后生成候选")}</div></div>`;
  }
  if (track === "social_cards") {
    if (requested.includes("tool_cards") || requested.includes("social_cards")) {
      return pending(`已确认分流 · ${requested.includes("tool_cards") ? "工具图文" : "社交图文"}`, "候选待生成或尚未写入，可稍后刷新查看。");
    }
    if (canBreakingTool) {
      return `<div class="breaking-card-route"><span class="breaking-route-inline-label">纳入图文分流</span><div class="breaking-route-inline-options">${option("tool_cards", "工具图文", "写入图文池")}${option("social_cards", "社交图文", "写入图文池")}</div></div>`;
    }
    return `<div class="breaking-card-route"><div class="breaking-route-inline-options">${option("social_cards", "纳入图文分流", "作为事件图文写入图文池")}</div></div>`;
  }
  if (requested.includes("micro_post")) return pending("已确认分流 · 贴文", "候选待生成或尚未写入，可稍后刷新查看。");
  if (microBlocked) {
    return `<div class="breaking-card-route"><div class="breaking-route-inline-options"><label class="breaking-route-option is-disabled"><input type="checkbox" name="breakingRoute" value="micro_post" disabled><span class="breaking-route-copy"><b>贴文</b><small>暂缓入池 · 缺少贴文评分</small></span></label></div></div>`;
  }
  if (microReview) {
    return `<div class="breaking-card-route"><div class="breaking-route-inline-options">${option("micro_post", "贴文 · 需核验", "可手动勾选 · 入池后需核验", "data-needs-review")}</div></div>`;
  }
  return `<div class="breaking-card-route"><div class="breaking-route-inline-options">${option("micro_post", "纳入贴文分流", "写入贴文编辑")}</div></div>`;
}

export function renderBreakingFlowHtml({ analysis = null, candidates = {} } = {}) {
  if (!analysis) return "";
  const rowsByDirection = DIRECTIONS.map(({ key }) => candidates?.[key]);
  const knownRows = rowsByDirection.filter((rows) => Array.isArray(rows));
  const candidateCount = knownRows.reduce((total, rows) => total + rows.length, 0);
  const scoredCount = DIRECTIONS.filter(({ key }) => {
    const score = directionScore(analysis, key);
    return score?.finalScore != null && Number.isFinite(Number(score.finalScore));
  }).length;
  return `<section class="research-flow-overview breaking-flow-overview" aria-label="专题研判流转">
    <header class="research-flow-overview-head">
      <div><b>专题研判流转</b><small>来自本次突发分析与分流结果 · 一个专题如何走到方向判断、独立评分与入池</small></div>
      <div class="research-flow-totals" aria-label="研判流转统计">
        <span><b>1</b> 个专题</span>
        <span><b>${candidateCount}</b> 条候选</span>
        <span><b>${scoredCount}</b> 个方向已评分</span>
        <span><b>${candidateCount}</b> 条入池</span>
      </div>
    </header>
    <div class="research-flow-events"><article class="research-flow-event">
      <header class="research-flow-event-head"><b>${escapeFlowHtml(analysis.eventTitle || "突发专题")}</b><small>突发专题 · 独立评分</small></header>
      <div class="research-flow-lanes">${DIRECTIONS.map((direction) => laneHtml(analysis, candidates || {}, direction)).join("")}</div>
    </article></div>
    <p class="research-flow-foot">仅展示本次突发分析保留的三个方向与已写入的候选；未选择的方向显示为待分流，确认分流后刷新即可查看结果。</p>
  </section>`;
}
