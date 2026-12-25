// 每日早报期次的创作中心总览：早报文章、早报图文与历史生成记录。
// 生成与事件选择仍在素材中心「每日早报」；这里只展示结果、产物入口与生成历史。
import { request } from "../core/http.js";
import { state } from "../core/state.js";
import { escapeHtml, toast } from "../core/ui.js";

let overviewRequest = 0;

function formatJobTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

function plainExcerpt(text, limit = 220, title = "") {
  let plain = String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const prefix of [title, "公众号发布标题：", "公众号发布标题:"]) {
    if (prefix && plain.startsWith(prefix)) { plain = plain.slice(prefix.length).trim(); break; }
  }
  return plain.length > limit ? `${plain.slice(0, limit).trim()}…` : plain;
}

const JOB_STATUS = {
  completed: { label: "已完成", tone: "is-success" },
  failed: { label: "失败", tone: "is-failed" },
  interrupted: { label: "已中断", tone: "is-failed" },
  running: { label: "执行中", tone: "is-running" },
  queued: { label: "排队中", tone: "is-running" },
  cancelled: { label: "已取消", tone: "is-muted" },
};

function jobEventLabels(job) {
  return (job?.focuses || [])
    .filter((item) => item && item.dimension === "event" && item.label)
    .map((item) => String(item.label));
}

function historyMarkup(jobs) {
  if (!jobs.length) {
    return `<div class="empty-state daily-overview-empty">这一期还没有生成记录。到每日早报选择事件后开始生成。</div>`;
  }
  const latestCompleted = {};
  for (const job of jobs) {
    if (job.status === "completed" && job.outputKind && !latestCompleted[job.outputKind]) latestCompleted[job.outputKind] = job.id;
  }
  return `<div class="daily-overview-history-list">${jobs.map((job) => {
    const status = JOB_STATUS[job.status] || { label: job.status || "未知", tone: "is-muted" };
    const kindLabel = job.outputKind === "social" ? "早报图文" : "早报文章";
    const failed = ["failed", "interrupted"].includes(job.status);
    const summary = failed ? (job.error || job.progress || "生成失败") : (job.progress || status.label);
    const events = jobEventLabels(job);
    const eventSummary = events.length
      ? `涉及 ${events.length} 个事件：${events.slice(0, 2).join("；")}${events.length > 2 ? " 等" : ""}`
      : (job.range?.label || "");
    const isLatest = latestCompleted[job.outputKind] === job.id;
    return `<article class="daily-overview-history-item ${status.tone}">
      <div class="daily-overview-history-meta">
        <time>${escapeHtml(formatJobTime(job.createdAt || job.updatedAt))}</time>
        <span class="daily-overview-history-kind">${kindLabel}</span>
        <span class="daily-overview-badge ${status.tone}">${escapeHtml(status.label)}</span>
        ${isLatest ? '<span class="daily-overview-badge is-current">最近成功</span>' : ""}
      </div>
      <div class="daily-overview-history-copy">
        <b>${escapeHtml(summary)}</b>
        ${eventSummary ? `<small>${escapeHtml(eventSummary)}</small>` : ""}
      </div>
    </article>`;
  }).join("")}</div>`;
}

export function dailyOverviewMarkup(data, batch = null) {
  const date = batch?.batch_date || batch?.batchDate || data?.batch?.batchDate || "";
  const title = batch?.title || data?.batch?.title || (date ? `每日早报｜${date}` : "每日早报");
  const documents = Array.isArray(data?.documents) ? data.documents : [];
  const final = documents.find((doc) => doc.kind === "daily-final");
  const social = data?.social && data.social.candidateId ? data.social : null;
  const jobs = [...(data?.jobs || [])].sort((a, b) => (Date.parse(b.createdAt || b.updatedAt) || 0) - (Date.parse(a.createdAt || a.updatedAt) || 0));
  const articleExcerpt = final ? plainExcerpt(final.content, 220, final.title || "") : "";
  const socialExcerpt = social ? plainExcerpt(social.copy || social.title || "", 180, social.publishTitle || social.title || "") : "";

  const articleCard = final
    ? `<section class="daily-overview-card daily-overview-article" aria-label="早报文章">
        <div class="daily-overview-card-head"><span class="kicker">早报文章</span><span class="daily-overview-badge is-success">终稿已生成</span></div>
        <h3>${escapeHtml(final.title || "早报文章")}</h3>
        ${articleExcerpt ? `<p class="daily-overview-excerpt">${escapeHtml(articleExcerpt)}</p>` : ""}
        <small class="daily-overview-meta">更新于 ${escapeHtml(formatJobTime(final.updated_at || final.created_at))}</small>
        <div class="daily-overview-card-actions">
          <button type="button" class="primary-button" data-daily-overview-action="article">打开文章编辑器</button>
          <button type="button" class="outline-button" data-daily-overview-action="preview">公众号排版</button>
          <button type="button" class="outline-button" data-daily-overview-action="cover">文章封面</button>
        </div>
      </section>`
    : `<section class="daily-overview-card daily-overview-article" aria-label="早报文章">
        <div class="daily-overview-card-head"><span class="kicker">早报文章</span><span class="daily-overview-badge is-muted">尚未生成</span></div>
        <div class="empty-state daily-overview-empty">这一期还没有早报文章终稿。到每日早报选择事件并生成早报文章后，结果会出现在这里。</div>
      </section>`;

  const socialCard = social
    ? `<section class="daily-overview-card daily-overview-social" aria-label="早报图文">
        <div class="daily-overview-card-head"><span class="kicker">早报图文</span><span class="daily-overview-badge is-success">已生成 · ${escapeHtml(String(social.pageCount || social.images?.length || ""))} 页</span></div>
        <div class="daily-overview-social-body">
          ${social.images?.[0]?.url ? `<img class="daily-overview-cover" src="${escapeHtml(social.images[0].url)}" alt="早报图文第 1 页预览">` : ""}
          <div class="daily-overview-social-copy">
            <h3>${escapeHtml(social.publishTitle || social.title || "早报图文")}</h3>
            ${socialExcerpt ? `<p class="daily-overview-excerpt">${escapeHtml(socialExcerpt)}</p>` : ""}
            <small class="daily-overview-meta">${escapeHtml(social.designScheme?.paradigmId || "daily-brief")} · 更新于 ${escapeHtml(formatJobTime(social.generatedAt))}</small>
          </div>
        </div>
        <div class="daily-overview-card-actions">
          <button type="button" class="primary-button" data-daily-overview-action="social" data-daily-overview-social="${social.candidateId}">打开图文编辑器</button>
          <button type="button" class="outline-button" data-daily-overview-action="outputs">查看图文交付包</button>
        </div>
      </section>`
    : `<section class="daily-overview-card daily-overview-social" aria-label="早报图文">
        <div class="daily-overview-card-head"><span class="kicker">早报图文</span><span class="daily-overview-badge is-muted">尚未生成</span></div>
        <div class="empty-state daily-overview-empty">这一期还没有早报图文成片。到每日早报选择事件并生成早报图文后，结果会出现在这里。</div>
      </section>`;

  return `<header class="daily-overview-head">
      <div class="daily-overview-head-copy">
        <span class="kicker">DAILY BRIEF · ${escapeHtml(date)} · 早报期次</span>
        <h2>${escapeHtml(title)}</h2>
        <p>这一期的早报文章、早报图文与历史生成记录。事件选择与生成在素材中心「每日早报」完成，结果统一在创作中心查看和继续编辑。</p>
      </div>
      <div class="daily-overview-head-actions">
        <button type="button" class="outline-button" data-daily-overview-action="generate">去每日早报生成 →</button>
        <button type="button" class="outline-button" data-daily-overview-action="outputs">本记录产物 →</button>
      </div>
    </header>
    <div class="daily-overview-grid">${articleCard}${socialCard}</div>
    <section class="daily-overview-history" aria-label="历史生成记录">
      <div class="daily-overview-history-head"><div><span class="kicker">GENERATION HISTORY</span><h3>历史生成记录</h3></div><span class="daily-overview-count">共 ${jobs.length} 次</span></div>
      ${historyMarkup(jobs)}
    </section>`;
}

function bindDailyOverviewActions() {
  if (window.__dailyOverviewActionsBound) return;
  window.__dailyOverviewActionsBound = true;
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-daily-overview-action]");
    if (!button) return;
    const action = button.dataset.dailyOverviewAction;
    if (action === "generate") {
      window.go("daily");
    } else if (action === "article") {
      window.go("editor");
    } else if (action === "preview") {
      window.go("preview");
    } else if (action === "cover") {
      window.go("cover");
    } else if (action === "social") {
      const candidateId = Number(button.dataset.dailyOverviewSocial || 0);
      window.go("social-custom")
        .then(async () => { if (candidateId) await window.openSocialEditor?.(candidateId); })
        .catch((error) => toast(error?.message || "打开早报图文失败", "error"));
    } else if (action === "outputs") {
      if (state.activeBatchId) window.go(`artifacts/record/${encodeURIComponent(state.activeBatchId)}`);
    }
  });
}

export async function renderDailyOverview(batch) {
  const detail = document.getElementById("record-detail");
  if (!detail) return;
  bindDailyOverviewActions();
  const seq = ++overviewRequest;
  detail.innerHTML = `<div class="drawer-inner daily-overview"><div class="empty-state">正在读取本期早报结果与生成记录…</div></div>`;
  let data = null;
  try {
    data = await request(`/api/daily?batchId=${encodeURIComponent(batch.id)}`);
  } catch (error) {
    if (seq === overviewRequest) {
      detail.innerHTML = `<div class="drawer-inner daily-overview"><div class="empty-state">早报结果读取失败：${escapeHtml(error.message)}<br><button type="button" class="outline-button" data-daily-overview-action="generate">去每日早报看看</button></div></div>`;
    }
    return;
  }
  if (seq !== overviewRequest || state.activeBatchId !== batch.id || window.__activeView !== "dashboard") return;
  detail.innerHTML = `<div class="drawer-inner daily-overview">${dailyOverviewMarkup(data, batch)}</div>`;
}
