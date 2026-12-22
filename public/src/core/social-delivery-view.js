import { request } from "./http.js";
import { escapeHtml, toast as defaultToast } from "./ui.js";

/**
 * 工具图文 / 事件图文 / 早报图文共用的「图文成片 social-delivery」组件。
 * root 内所有节点通过 data-sd 定位；social-editor 的原静态 DOM 与新挂载的早报图文 DOM
 * 使用同一套 data-sd 标记与同一份渲染/交互逻辑，确保产物展示与工具图文、事件图文一致。
 */
export function socialDeliveryMarkup() {
  return `<section class="social-delivery" data-sd="panel" hidden>
    <div class="social-delivery-head">
      <div><span class="kicker">DELIVERY LIGHTBOX</span><h3>图文成片</h3></div>
      <div class="editorial-actions"><a class="primary-button" data-sd="download-all" href="#">下载整组</a></div>
    </div>
    <div class="social-delivery-status" data-sd="delivery-status">
      <span class="social-delivery-status-label">图文处理状态</span>
      <div class="social-delivery-status-copy">
        <p data-sd="meta"></p>
        <a data-sd="scheme-link" class="text-button" target="_blank" rel="noreferrer" hidden>查看本篇设计方案</a>
        <p data-sd="beautify-status" class="social-beautify-status" role="status" aria-live="polite" hidden></p>
      </div>
    </div>
    <section class="social-publish-title" data-sd="publish-title" hidden aria-label="发布标题">
      <div><span class="kicker">PUBLISH TITLE</span><h4 data-sd="publish-label">公众号发布标题</h4><p data-sd="publish-value"></p></div>
      <button type="button" class="outline-button" data-sd="copy-title">复制标题</button>
    </section>
    <div class="social-delivery-grid">
      <div class="social-gallery">
        <div class="social-gallery-stage">
          <div class="social-gallery-tools" aria-label="打开图文 HTML"><a class="outline-button" data-sd="open-html" target="_blank" rel="noreferrer" hidden>打开 AI 图文 HTML</a></div>
          <button type="button" data-sd="gallery-prev" aria-label="上一张">←</button>
          <img data-sd="gallery-image" alt="图文卡片预览">
          <p data-sd="gallery-empty" class="social-gallery-empty" hidden></p>
          <button type="button" data-sd="gallery-next" aria-label="下一张">→</button>
          <span data-sd="gallery-counter"></span>
        </div>
        <div class="social-gallery-film" data-sd="gallery-film"></div>
        <a class="text-button social-single-download" data-sd="download-image">下载当前 PNG</a>
      </div>
      <div class="social-proof">
        <div class="social-proof-tabs">
          <button type="button" data-social-proof="copy" class="active">发布文案</button>
          <button type="button" data-social-proof="facts">事实清单</button>
          <button type="button" data-social-proof="layout">布局审计</button>
        </div>
        <pre data-sd="proof-content"></pre>
      </div>
    </div>
  </section>`;
}

function aiVisualStageLabel(stage) {
  return ({ inputs: "准备输入", copy: "生成配套文案", generation: "全量页面生成", screenshots: "整组审计与截图", "delivery-gate": "交付门禁" })[stage] || stage || "AI 视觉";
}

function aiVisualStatusHtml(report, stages) {
  if (!report && !stages) return "";
  const stageItems = Array.isArray(stages?.stages) ? stages.stages : [];
  const stageText = stageItems.map((stage) => `${aiVisualStageLabel(stage.stage)}：${stage.status === "completed" ? "完成" : stage.status === "running" ? "进行中" : stage.status === "blocked" ? "未通过" : stage.status === "failed" ? "失败" : "等待"}`).join(" · ");
  const status = String(report?.status || "").trim();
  const warningText = (list) => {
    if (!Array.isArray(list)) return "";
    return list.map((warning) => typeof warning === "string" ? warning : String(warning?.message || "")).filter(Boolean).slice(0, 2).map((message) => message.slice(0, 160)).join("；");
  };
  const pageWarning = warningText(report?.visualAudit?.blockingIssues) || warningText(report?.deliveryGate?.warnings)
    || (report?.visualAudit?.status === "completed-with-page-failures"
      ? (warningText(report?.visualAudit?.issues) || `第 ${(report?.visualAudit?.exhaustedPages || []).join("、") || "若干"} 页修复后仍未通过，审计结果已保存`)
      : "");
  const statusText = status === "screenshots-failed" ? "AI 视觉页面已生成，PNG 截图失败" : status === "delivery-blocked" ? "AI 视觉交付门禁未通过" : pageWarning ? "AI 视觉已交付，部分页面审计未通过" : "";
  const review = report?.visualAudit?.modelReview;
  const reviewState = { completed: "已完成", disabled: "未启用", failed: "未完成" };
  const reviewText = review ? "视觉审稿" + reviewState[review.visual] + (review.reviewedBeforeRepair ? "（修复前）" : "") + " · " + (review.findings?.length || 0) + " 条建议" : "";
  const recheck = review?.recheck;
  const hints = new Map(), diagnostics = [];
  for (const item of report?.visualAudit?.advisories || []) {
    if (!item?.message || ["AI_VISUAL_REVIEW", "AI_SEMANTIC_REVIEW"].includes(item.code)) continue;
    if (/^(DECORATION_|CHECK_COMPLEX_BACKGROUND|DESIGN_PAGE_MARKER|SHARED_ANCHOR)/.test(item.code)) {
      diagnostics.push(item.message);
      continue;
    }
    const label = /DIVERSITY_LOW|COMPOSITION_REPEATED/.test(item.code) ? "构图或背景重复" :
      item.code === "SMALL_TEXT" ? (item.role === "body" ? "正文字号偏小" : "辅助文字偏小") : item.message;
    if (!hints.has(label)) hints.set(label, new Set());
    if (item.page) hints.get(label).add(item.page);
  }
  const hintText = [...hints].map(([label, pages]) => label + (pages.size ? "（第 " + [...pages].join("、") + " 页）" : "")).join("；");
  const findings = [...(review?.findings || []).filter((i) => recheck?.visual !== "completed" || !recheck.pages.includes(i.page)), ...(recheck?.findings || [])];
  const reviewDetails = (recheck ? "<small>" + escapeHtml("第 " + recheck.pages.join("、") + " 页视觉复审" + reviewState[recheck.visual] + " · " + recheck.findings.length + " 条建议") + "</small>" : "")
    + findings.map((item) => "<small>" + escapeHtml((item.code === "AI_VISUAL_REVIEW" ? "视觉建议 · " : "语义建议 · ") + item.message) + "</small>").join("")
    + (diagnostics.length ? "<details><summary>技术诊断（" + diagnostics.length + "）</summary>" + [...new Set(diagnostics)].map((x) => "<small>" + escapeHtml(x) + "</small>").join("") + "</details>" : "");
  const detail = [reviewText, hintText ? "排版与设计 · " + hintText : "", report?.screenshots?.issues?.length ? report.screenshots.issues.slice(0, 4).join("；") : "", report?.deliveryGate?.reason || "", pageWarning].filter(Boolean).join("；");
  return `${statusText ? `<span>${escapeHtml(statusText)}</span>` : ""}${stageText ? `<span>${escapeHtml(stageText)}</span>` : ""}${detail ? `<small>${escapeHtml(detail)}</small>` : ""}${reviewDetails}`;
}

export function createSocialDeliveryView({ root, toast = defaultToast } = {}) {
  if (!root) throw new Error("缺少 social-delivery 根节点");
  let delivery = null;
  let deliveryIndex = 0;
  let proofTab = "copy";
  let viewMode = "beautified";
  let loadSeq = 0;
  const q = (name) => root.querySelector(`[data-sd="${name}"]`);
  const currentImages = () => viewMode === "beautified" && delivery?.beautifiedImages?.length ? delivery.beautifiedImages : (delivery?.images || []);

  function syncHtmlLink() {
    const link = q("open-html");
    if (!link) return;
    const isAiVisual = viewMode === "beautified";
    const url = isAiVisual ? delivery?.beautifiedHtmlUrl : delivery?.htmlUrl;
    link.hidden = !url;
    link.href = url || "";
    link.textContent = isAiVisual ? "打开 AI 图文 HTML" : "打开历史图文 HTML";
    link.setAttribute("aria-label", isAiVisual ? "打开当前 AI 图文 HTML" : "打开历史图文 HTML");
  }

  function renderImage() {
    const images = currentImages();
    syncHtmlLink();
    const imageNode = q("gallery-image");
    const emptyNode = q("gallery-empty");
    const previous = q("gallery-prev");
    const next = q("gallery-next");
    const counter = q("gallery-counter");
    const download = q("download-image");
    if (!images.length) {
      if (imageNode) imageNode.hidden = true;
      if (previous) previous.hidden = true;
      if (next) next.hidden = true;
      if (counter) counter.hidden = true;
      if (download) download.hidden = true;
      if (emptyNode) { emptyNode.hidden = false; emptyNode.textContent = delivery?.beautifyReport ? "当前 AI 图文尚未生成可交付 PNG；可打开 HTML 或查看运行记录。" : "暂无可预览图片。"; }
      return;
    }
    if (imageNode) imageNode.hidden = false;
    if (previous) previous.hidden = false;
    if (next) next.hidden = false;
    if (counter) counter.hidden = false;
    if (download) download.hidden = false;
    if (emptyNode) emptyNode.hidden = true;
    deliveryIndex = (deliveryIndex + images.length) % images.length;
    const image = images[deliveryIndex];
    if (imageNode) imageNode.src = `${image.url}?s=${image.size}`;
    if (counter) counter.textContent = `${deliveryIndex + 1} / ${images.length}`;
    if (download) download.href = image.downloadUrl;
    q("gallery-film")?.querySelectorAll("button").forEach((button, index) => button.classList.toggle("active", index === deliveryIndex));
  }

  function renderFilm() {
    const images = currentImages();
    const film = q("gallery-film");
    if (!film) return;
    deliveryIndex = 0;
    film.innerHTML = images.map((image, index) => `<button type="button" data-social-image="${index}" aria-label="查看第 ${index + 1} 张图文"><img src="${image.url}?s=${image.size}" alt="第 ${index + 1} 张缩略图"><span>${String(index + 1).padStart(2, "0")}</span></button>`).join("");
    renderImage();
  }

  function renderProof() {
    if (!delivery) return;
    const values = { copy: delivery.copy || "暂无发布文案", facts: delivery.facts || "暂无事实清单", layout: JSON.stringify(delivery.layout || {}, null, 2) };
    const content = q("proof-content");
    if (content) content.textContent = values[proofTab] ?? "";
    root.querySelectorAll("[data-social-proof]").forEach((button) => button.classList.toggle("active", button.dataset.socialProof === proofTab));
  }

  async function load(candidateId, { shouldApply = () => true } = {}) {
    if (!candidateId) return null;
    const seq = ++loadSeq;
    const data = await request(`/api/candidates/${encodeURIComponent(candidateId)}/social-cards`);
    if (seq !== loadSeq || !shouldApply()) return null;
    delivery = data;
    viewMode = data.beautifiedImages?.length || data.beautifiedHtmlUrl ? "beautified" : "original";
    const hasAiDiagnostics = Boolean(data.beautifyReport || data.beautifiedHtmlUrl);
    root.hidden = !(data.ready || hasAiDiagnostics);
    if (!data.ready && !hasAiDiagnostics) return data;
    deliveryIndex = 0;
    const metricRate = (value) => Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 100)}%` : "—";
    const metricLabel = data.templateMetrics?.renderedTemplate?.id ? ` · 模板 ${data.templateMetrics.renderedTemplate.id}${data.templateMetrics.fallback ? "（回退）" : ""}` : "";
    const metricSummary = data.templateStats?.usageCount ? ` · 通过率 ${metricRate(data.templateStats.layoutPassRate)} · 过空 ${metricRate(data.templateStats.underfilledRate)} · 溢出 ${metricRate(data.templateStats.overflowRate)}` : "";
    const planSummary = data.contentPlanAdjustments?.rounds?.length ? ` · 内容计划调整 ${data.contentPlanAdjustments.rounds.length} 轮` : "";
    const deliveryCount = data.images?.length ? `${data.images.length} 张` : (data.beautifiedImages?.length ? `AI 视觉版 ${data.beautifiedImages.length} 张` : "暂无可交付 PNG");
    const meta = q("meta");
    if (meta) meta.textContent = `${deliveryCount} · 页面布局校验${data.layout?.valid ? "通过" : "待确认"}${metricLabel}${metricSummary}${planSummary}`;
    const schemeLink = q("scheme-link");
    if (schemeLink) {
      schemeLink.hidden = !data.designSchemeUrl;
      schemeLink.href = data.designSchemeUrl || "";
      schemeLink.textContent = data.designScheme?.visualDirection ? `查看本篇设计方案 · ${data.designScheme.visualDirection}` : "查看本篇设计方案";
    }
    const titlePanel = q("publish-title");
    const titleLabel = q("publish-label");
    const titleValue = q("publish-value");
    if (titlePanel && titleValue) {
      titleValue.textContent = data.publishTitle || "";
      if (titleLabel) titleLabel.textContent = data.publishTitleLabel || "公众号发布标题";
      titlePanel.hidden = !data.publishTitle;
    }
    syncHtmlLink();
    const beautifyStatus = q("beautify-status");
    if (meta) meta.hidden = hasAiDiagnostics;
    if (beautifyStatus) {
      beautifyStatus.hidden = !hasAiDiagnostics;
      beautifyStatus.classList.toggle("is-failed", Boolean(data.beautifyReport && data.beautifyReport.status !== "passed"));
      beautifyStatus.innerHTML = aiVisualStatusHtml(data.beautifyReport, data.beautifyStages);
    }
    const downloadAll = q("download-all");
    if (downloadAll) downloadAll.href = data.bundleUrl || "#";
    renderFilm();
    renderProof();
    return data;
  }

  function clear() {
    loadSeq += 1;
    delivery = null;
    deliveryIndex = 0;
    viewMode = "beautified";
    root.hidden = true;
    const film = q("gallery-film");
    if (film) film.innerHTML = "";
    const image = q("gallery-image");
    if (image) { image.removeAttribute("src"); image.hidden = true; }
    const content = q("proof-content");
    if (content) content.textContent = "";
  }

  root.addEventListener("click", (event) => {
    const imageButton = event.target.closest("[data-social-image]");
    if (imageButton && root.contains(imageButton)) { deliveryIndex = Number(imageButton.dataset.socialImage); renderImage(); }
    const tab = event.target.closest("[data-social-proof]");
    if (tab && root.contains(tab)) { proofTab = tab.dataset.socialProof; renderProof(); }
    if (event.target.closest('[data-sd="copy-title"]')) {
      const title = delivery?.publishTitle || "";
      if (title) navigator.clipboard.writeText(title).then(() => toast("公众号发布标题已复制")).catch(() => toast("复制失败，请手动复制标题", "error"));
    }
    if (event.target.closest('[data-sd="gallery-prev"]')) { deliveryIndex -= 1; renderImage(); }
    if (event.target.closest('[data-sd="gallery-next"]')) { deliveryIndex += 1; renderImage(); }
  });

  return {
    root,
    load,
    clear,
    get data() { return delivery; },
    get viewMode() { return viewMode; },
    setViewMode(mode) { viewMode = mode === "original" ? "original" : "beautified"; },
    setProofTab(tab) { proofTab = tab; renderProof(); },
  };
}
