import { state } from "../core/state.js";
import { loadTopicPool, setActivePoolTrack, statusLabel } from "./topics.js";

let sequence = 0;
let selectedTrack = "article";

function hashTrack() {
  return location.hash === "#overview/micro" ? "micro_post" : ["#overview/social", "#overview/social_cards"].includes(location.hash) ? "social_cards" : "article";
}

function poolStatusLabel(item, track) {
  return statusLabel(track === "article"
    ? (item.score_status === "needs_source_data" ? "needs_source_data" : item.brief_status || item.track_status || item.status)
    : (item.track_status || "pooled"));
}

function candidateScore(item, track) {
  const raw = track === "micro_post" ? item.track_score : track === "article" ? (item.f_score ?? item.track_score) : (item.social_score?.score?.finalScore ?? item.track_score);
  const value = Number(raw);
  return raw == null || !Number.isFinite(value) ? null : value;
}

function summarize(track, rows) {
  if (rows === null) return { count: "—", note: "读取失败，可在列内重试" };
  if (!rows.length) return { count: "0", note: track === "micro_post" ? "暂无贴文候选" : "暂无候选，可从下方 AI 预选意见中加入" };
  const statuses = new Map();
  for (const item of rows) {
    const label = poolStatusLabel(item, track);
    statuses.set(label, (statuses.get(label) || 0) + 1);
  }
  const parts = [`${rows.length} 条候选`, ...[...statuses].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([label, count]) => `${label} ${count}`)];
  const scores = rows.map(item => candidateScore(item, track)).filter(value => value != null);
  if (scores.length) {
    const max = Math.max(...scores);
    parts.push(`最高 ${track === "article" ? "F" : track === "micro_post" ? "贴文分" : "G_social"} ${Number.isInteger(max) ? max : max.toFixed(1)}`);
  }
  return { count: String(rows.length), note: parts.join(" · ") };
}

function updateSummary(track, rows) {
  const data = summarize(track, rows);
  const summary = document.querySelector(`#pool-overview [data-pool-summary="${track}"]`);
  if (summary) summary.textContent = data.note;
  const panel = document.getElementById(`pool-panel-${track}`);
  if (panel) panel.dataset.poolLoad = rows === null ? "error" : rows.length ? "ready" : "empty";
}

function selectPool(track) {
  selectedTrack = ["social_cards", "micro_post"].includes(track) ? track : "article";
  setActivePoolTrack(selectedTrack);
  const root = document.getElementById("pool-overview");
  if (!root) return;
  // 三池同屏，不再隐藏任何一栏；只有通过 #overview/social 或 #overview/micro 深链进入时，
  // 标记并（在窄屏单列时）滚动到目标列。
  root.querySelectorAll("[data-pool-panel]").forEach(panel => {
    panel.classList.toggle("is-pool-target", selectedTrack !== "article" && panel.dataset.poolPanel === selectedTrack);
  });
  if (selectedTrack !== "article" && window.matchMedia("(max-width: 1199px)").matches) {
    requestAnimationFrame(() => document.getElementById(`pool-panel-${selectedTrack}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
}

function poolShell() {
  return `<div class="pool-toolbar">
    <span class="pool-toolbar-note"><b>三池同屏</b> 文章、图文、贴文各自独立评审，移出本池不会删除其他池候选。</span>
    <button type="button" class="ghost-button pool-refresh" data-pool-refresh>刷新选题</button>
  </div>
  <div class="pool-grid">
    <section class="candidate-board pool-board pool-column pool-column-article" id="pool-panel-article" aria-labelledby="pool-heading-article" data-pool-panel="article">
      <div class="workspace-head pool-column-head"><div><span class="kicker">01 / ARTICLE SHORTLIST</span><h3 id="pool-heading-article">文章选题池</h3></div><span class="panel-count" id="candidate-count">0 条</span></div>
      <p class="pool-column-summary" data-pool-summary="article">正在读取文章候选…</p>
      <p class="topic-pool-hint">独立评审；移出仅影响文章池。补候选可从下方「AI 预选意见」加入，或从热点雷达／创作管理重新研判。</p>
      <div id="candidate-list" class="candidate-list"><div class="empty-state">正在读取文章候选…</div></div>
      <div class="ranking-panel" id="ranking-panel" hidden>
        <div class="workspace-head"><div><span class="kicker">AI PRESELECT</span><h3>AI 预选意见</h3></div><button class="ghost-button" id="toggle-ranking">展开</button></div>
        <div id="ranking-list" class="ranking-list"></div>
      </div>
    </section>
    <section class="candidate-board pool-board pool-column pool-column-social" id="pool-panel-social_cards" aria-labelledby="pool-heading-social_cards" data-pool-panel="social_cards">
      <div class="workspace-head pool-column-head"><div><span class="kicker">02 / SOCIAL SHORTLIST</span><h3 id="pool-heading-social_cards">图文选题池</h3></div><span class="panel-count" id="social-candidate-count">0 条</span></div>
      <p class="pool-column-summary" data-pool-summary="social_cards">正在读取图文候选…</p>
      <p class="topic-pool-hint">独立 Social Fit 评审；移出仅影响图文池，不与文章池互转。补候选可从下方「AI 图文预选意见」加入。</p>
      <div id="social-candidate-list" class="candidate-list"><div class="empty-state">正在读取图文候选…</div></div>
      <div class="ranking-panel" id="social-ranking-panel" hidden>
        <div class="workspace-head"><div><span class="kicker">AI SOCIAL PRESELECT</span><h3>AI 图文预选意见</h3></div><button class="ghost-button" id="toggle-social-ranking">展开</button></div>
        <div id="social-ranking-list" class="ranking-list"></div>
      </div>
    </section>
    <section class="candidate-board pool-board pool-column pool-column-micro" id="pool-panel-micro_post" aria-labelledby="pool-heading-micro_post" data-pool-panel="micro_post">
      <div class="workspace-head pool-column-head"><div><span class="kicker">03 / MICRO POST</span><h3 id="pool-heading-micro_post">贴文选题池</h3></div><span class="panel-count" id="micro-candidate-count">0 条</span></div>
      <p class="pool-column-summary" data-pool-summary="micro_post">正在读取贴文候选…</p>
      <p class="topic-pool-hint">贴文候选按贴文分独立评审；可进入贴文编辑室继续修改，或只从贴文池移出。</p>
      <div id="micro-candidate-list" class="candidate-list"><div class="empty-state">正在读取贴文候选…</div></div>
    </section>
  </div>`;
}

function bindOverviewEvents() {
  const root = document.getElementById("pool-overview");
  if (!root || root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  root.addEventListener("click", event => {
    const refresh = event.target.closest("[data-pool-refresh]");
    if (refresh) reloadPools(refresh);
  });
  if (!window.__topicOverviewPoolEventsBound) {
    window.__topicOverviewPoolEventsBound = true;
    document.addEventListener("topic-pool:updated", event => {
      const { track, candidates } = event.detail || {};
      if ((["article", "social_cards", "micro_post"].includes(track)) && document.getElementById("pool-overview")) updateSummary(track, candidates);
    });
  }
}

async function reloadPools(button) {
  const token = ++sequence;
  const original = button?.textContent;
  if (button) { button.disabled = true; button.textContent = "刷新中…"; }
  const results = await Promise.allSettled([loadTopicPool("article"), loadTopicPool("social_cards"), loadTopicPool("micro_post")]);
  if (token !== sequence) return;
  updateSummary("article", results[0].status === "fulfilled" ? results[0].value : null);
  updateSummary("social_cards", results[1].status === "fulfilled" ? results[1].value : null);
  updateSummary("micro_post", results[2].status === "fulfilled" ? results[2].value : null);
  if (button) { button.disabled = false; button.textContent = original || "刷新选题"; }
}

export default async function loadTopicOverview() {
  const token = ++sequence;
  const batch = state.batches.find(item => item.id === state.activeBatchId);
  const root = document.getElementById("pool-overview");
  if (!root) return;
  if (!batch) {
    root.innerHTML = `<div class="empty-state">还没有选择记录。<button class="text-button" data-go="batches">打开全部记录 →</button></div>`;
    return;
  }
  selectedTrack = hashTrack();
  setActivePoolTrack(selectedTrack);
  bindOverviewEvents();
  root.innerHTML = poolShell(batch);
  selectPool(selectedTrack);
  const results = await Promise.allSettled([loadTopicPool("article"), loadTopicPool("social_cards"), loadTopicPool("micro_post")]);
  if (token !== sequence) return;
  updateSummary("article", results[0].status === "fulfilled" ? results[0].value : null);
  updateSummary("social_cards", results[1].status === "fulfilled" ? results[1].value : null);
  updateSummary("micro_post", results[2].status === "fulfilled" ? results[2].value : null);
}
