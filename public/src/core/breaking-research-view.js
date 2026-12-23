import { escapeHtml } from "./ui.js";

export function breakingResearchHtml(analysis) {
  const fact = analysis.factBase || {}, audit = analysis.sourceAudit || {}, article = analysis.article || {}, social = analysis.social || {};
  const sources = Array.isArray(analysis.sources) ? analysis.sources : [];
  const okCount = sources.filter((item) => item.status === "ok").length;
  const recommendation = { recommend: "建议入池", conditional: "补充材料后可入池", hold: "建议暂缓" };
  const confidence = { high: "高置信", medium: "中等置信", low: "低置信" };
  const claimStatus = { unverified: "尚未核实", disputed: "存在争议", partially_supported: "部分有据", supported: "已确认" };
  const sourceRefs = (ids) => Array.isArray(ids) && ids.length ? `来源 ${ids.join("、")}` : "来源待补";
  const factCards = (items, render) => `<div class="candidate-research-signal-grid">${items.map(render).join("")}</div>`;
  const confirmed = Array.isArray(fact.confirmedFacts) ? fact.confirmedFacts : [];
  const claims = Array.isArray(fact.claims) ? fact.claims : [];
  const timeline = Array.isArray(fact.timeline) ? fact.timeline : [];
  const issues = Array.isArray(audit.issues) ? audit.issues : [];
  const needed = [...(Array.isArray(audit.neededMaterials) ? audit.neededMaterials : []), ...(Array.isArray(fact.openQuestions) ? fact.openQuestions : []), ...(Array.isArray(fact.sourceConflicts) ? fact.sourceConflicts : [])];
  const reasonsRisks = (reasons, risks) => [
    ...(Array.isArray(reasons) ? reasons : []).map((text) => `<article class="candidate-research-signal"><span class="research-signal-label">支持理由</span><p>${escapeHtml(text)}</p></article>`),
    ...(Array.isArray(risks) ? risks : []).map((text) => `<article class="candidate-research-signal"><span class="research-signal-label">风险与边界</span><p>${escapeHtml(text)}</p></article>`),
  ].join("");
  return `<div class="candidate-research-summary">
    <div class="candidate-research-badges"><span>突发专题 · 独立创作评分</span><span>来源 ${okCount}/${sources.length} 可用</span><span>独立来源 ${escapeHtml(audit.independentSourceCount ?? "—")}</span></div>
    <p class="muted">${escapeHtml(analysis.eventSummary || "暂无事件摘要")}</p>
    <div class="breaking-score-grid">
      <article><span>ARTICLE FIT</span><strong>${escapeHtml(article.finalScore ?? "—")}</strong><b>${escapeHtml(recommendation[article.recommendation] || "")}</b><p>${escapeHtml(article.recommendedType || "")}${article.recommendedType && (article.thesis || article.angle) ? " · " : ""}${escapeHtml(article.thesis || article.angle || "")}</p></article>
      <article><span>SOCIAL FIT</span><strong>${escapeHtml(social.finalScore ?? "—")}</strong><b>${escapeHtml(recommendation[social.recommendation] || "")}</b><p>${escapeHtml(social.recommendedFormat || "")}${social.recommendedFormat ? ` · 建议 ${escapeHtml(social.recommendedPages || 6)} 页` : ""}</p></article>
    </div>
    <p class="muted">本创作记录使用突发专题事实基座与独立创作评分，不运行常规创作记录的阶段 0 讨论研判；以下内容来自已保存的突发分析。</p>
    <section class="candidate-research-materials"><div class="research-section-head"><h3>来源抓取</h3><span>${okCount}/${sources.length} 可用</span></div>${sources.length ? factCards(sources, (source) => `<article class="candidate-research-signal"><span class="research-signal-label">${source.status === "ok" ? "抓取成功" : source.status === "error" ? "抓取失败" : "待抓取"} · ${escapeHtml(source.contentChars || 0)} 字</span><p>${escapeHtml(source.title || source.url || "未命名来源")}</p><small>${escapeHtml(source.url || "")}</small>${source.error ? `<small>${escapeHtml(source.error)}</small>` : ""}</article>`) : '<p class="muted">没有保存来源抓取记录。</p>'}</section>
    <section class="candidate-research-materials"><div class="research-section-head"><h3>已确认事实</h3><span>${confirmed.length} 条</span></div>${confirmed.length ? factCards(confirmed, (item) => `<article class="candidate-research-signal"><span class="research-signal-label">${escapeHtml(confidence[item.confidence] || item.confidence || "置信度待评")} · ${escapeHtml(sourceRefs(item.sourceIds))}</span><p>${escapeHtml(item.claim || String(item))}</p></article>`) : '<p class="muted">暂无已确认事实，需补充原始材料。</p>'}</section>
    <section class="candidate-research-materials"><div class="research-section-head"><h3>尚未核实的主张</h3><span>${claims.length} 条</span></div>${claims.length ? factCards(claims, (item) => `<article class="candidate-research-signal"><span class="research-signal-label">${escapeHtml(claimStatus[item.status] || item.status || "尚未核实")}${item.speaker ? ` · ${escapeHtml(item.speaker)}` : ""} · ${escapeHtml(sourceRefs(item.sourceIds))}</span><p>${escapeHtml(item.claim || String(item))}</p></article>`) : '<p class="muted">没有单列待核实主张。</p>'}</section>
    ${timeline.length ? `<section class="candidate-research-materials"><div class="research-section-head"><h3>事件时间线</h3><span>${timeline.length} 条</span></div>${factCards(timeline, (item) => `<article class="candidate-research-signal"><span class="research-signal-label">${escapeHtml(item.time || "时间待确认")} · ${escapeHtml(sourceRefs(item.sourceIds))}</span><p>${escapeHtml(item.event || "")}</p></article>`)}</section>` : ""}
    <section class="candidate-research-materials"><div class="research-section-head"><h3>文章适配依据与风险</h3><span>${(article.reasons || []).length + (article.risks || []).length} 条</span></div>${(article.reasons || []).length || (article.risks || []).length ? `<div class="candidate-research-signal-grid">${reasonsRisks(article.reasons, article.risks)}</div>` : '<p class="muted">暂无文章适配说明。</p>'}</section>
    <section class="candidate-research-materials"><div class="research-section-head"><h3>事件图文适配依据与风险</h3><span>${(social.reasons || []).length + (social.risks || []).length} 条</span></div>${(social.reasons || []).length || (social.risks || []).length ? `<div class="candidate-research-signal-grid">${reasonsRisks(social.reasons, social.risks)}</div>` : '<p class="muted">暂无图文适配说明。</p>'}</section>
    <section class="candidate-research-boundary"><div class="research-section-head"><h3>来源审计与待补材料</h3><span>原始信源${audit.originalSourceAvailable ? "可用" : "缺失"} · 官方来源${audit.officialSourceAvailable ? "可用" : "缺失"}</span></div>
      <h4>风险与缺口</h4>${issues.length ? `<ul>${issues.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : '<p class="muted">当前没有记录来源审计风险。</p>'}
      <h4>仍需补充</h4>${needed.length ? `<ul>${needed.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : '<p class="muted">当前没有额外待补材料。</p>'}
    </section>
  </div>`;
}
