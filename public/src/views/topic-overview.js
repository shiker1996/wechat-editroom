import { state } from "../core/state.js";
import { escapeHtml as esc } from "../core/ui.js";
import { loadTopicPool, setActivePoolTrack, statusLabel } from "./topics.js";

let sequence = 0;
let selectedTrack = "article";

function hashTrack() {
  return ["#overview/social", "#overview/social_cards"].includes(location.hash) ? "social_cards" : "article";
}

function poolStatusLabel(item, track) {
  return statusLabel(track === "article"
    ? (item.score_status === "needs_source_data" ? "needs_source_data" : item.brief_status || item.track_status || item.status)
    : (item.track_status || "pooled"));
}

function candidateScore(item, track) {
  const raw = track === "article" ? (item.f_score ?? item.track_score) : (item.social_score?.score?.finalScore ?? item.track_score);
  const value = Number(raw);
  return raw == null || !Number.isFinite(value) ? null : value;
}

function summarize(track, rows) {
  if (rows === null) return { count: "—", note: "读取失败，可在下方面板重试" };
  if (!rows.length) return { count: "0", note: "暂无候选，可在下方预选意见中加入" };
  const statuses = new Map();
  for (const item of rows) {
    const label = poolStatusLabel(item, track);
    statuses.set(label, (statuses.get(label) || 0) + 1);
  }
  const parts = [`${rows.length} 条候选`, ...[...statuses].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([label, count]) => `${label} ${count}`)];
  const scores = rows.map(item => candidateScore(item, track)).filter(value => value != null);
  if (scores.length) {
    const max = Math.max(...scores);
    parts.push(`最高 ${track === "article" ? "F" : "G_social"} ${Number.isInteger(max) ? max : max.toFixed(1)}`);
  }
  return { count: String(rows.length), note: parts.join(" · ") };
}

function updateSummary(track, rows) {
  const data = summarize(track, rows);
  const count = document.querySelector(`#pool-overview [data-pool-summary-count="${track}"]`);
  const note = document.querySelector(`#pool-overview [data-pool-summary-note="${track}"]`);
  const tabCount = document.querySelector(`#pool-overview [data-pool-tab-count="${track}"]`);
  if (count) count.textContent = data.count;
  if (note) note.textContent = data.note;
  if (tabCount) tabCount.textContent = data.count;
}

function selectPool(track, { focus = false } = {}) {
  selectedTrack = track === "social_cards" ? "social_cards" : "article";
  setActivePoolTrack(selectedTrack);
  const root = document.getElementById("pool-overview");
  if (!root) return;
  root.querySelectorAll("[data-pool-tab]").forEach(button => {
    const active = button.dataset.poolTab === selectedTrack;
    if (button.getAttribute("role") === "tab") {
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    } else {
      button.setAttribute("aria-pressed", String(active));
      button.classList.toggle("is-active", active);
    }
  });
  root.querySelectorAll("[data-pool-panel]").forEach(panel => {
    panel.hidden = panel.dataset.poolPanel !== selectedTrack;
  });
  const hash = selectedTrack === "social_cards" ? "#overview/social" : "#overview";
  if (location.hash !== hash) history.replaceState(null, "", hash);
  if (focus) root.querySelector(`[role="tab"][data-pool-tab="${selectedTrack}"]`)?.focus();
}

function poolShell(batch) {
  const lifecycle = ({ active: "进行中", completed: "已完成", archived: "已归档" })[batch.lifecycle_status] || "当前批次";
  return `<div class="pool-heading">
    <div>
      <span class="kicker">${esc(batch.batch_date || "")} · ${esc(lifecycle)}</span>
      <h2>${esc(batch.title || batch.id)}</h2>
      <p class="pool-heading-note">同一批次的文章与图文候选在这里统一评审。查看上方双池概况，用页签切换候选、评分与预选意见；需要新增或调整入池范围时，请从热点雷达或批次管理重新研判。</p>
    </div>
    <div class="pool-heading-actions"><button type="button" class="ghost-button" data-pool-refresh>刷新选题</button></div>
  </div>
  <div class="pool-overview-cards" aria-label="双池概况">
    <button type="button" class="pool-overview-card is-article is-active" data-pool-tab="article" aria-pressed="true">
      <span class="pool-overview-card-top"><span class="kicker">ARTICLE SHORTLIST</span><span class="pool-overview-card-arrow" aria-hidden="true">→</span></span>
      <span class="pool-overview-count"><strong data-pool-summary-count="article">—</strong><span>个候选</span></span>
      <span class="pool-overview-title">文章选题池</span>
      <small data-pool-summary-note="article">正在读取文章候选…</small>
    </button>
    <button type="button" class="pool-overview-card is-social" data-pool-tab="social_cards" aria-pressed="false">
      <span class="pool-overview-card-top"><span class="kicker">SOCIAL SHORTLIST</span><span class="pool-overview-card-arrow" aria-hidden="true">→</span></span>
      <span class="pool-overview-count"><strong data-pool-summary-count="social_cards">—</strong><span>个候选</span></span>
      <span class="pool-overview-title">图文选题池</span>
      <small data-pool-summary-note="social_cards">正在读取图文候选…</small>
    </button>
  </div>
  <nav class="pool-tabs" role="tablist" aria-label="选题池切换">
    <button type="button" role="tab" id="pool-tab-article" aria-controls="pool-panel-article" aria-selected="true" data-pool-tab="article">文章选题池<span data-pool-tab-count="article">—</span></button>
    <button type="button" role="tab" id="pool-tab-social_cards" aria-controls="pool-panel-social_cards" aria-selected="false" tabindex="-1" data-pool-tab="social_cards">图文选题池<span data-pool-tab-count="social_cards">—</span></button>
    <span class="pool-tabs-note">两池独立评审，互不替代</span>
  </nav>
  <section class="candidate-board pool-board" id="pool-panel-article" role="tabpanel" aria-labelledby="pool-tab-article" data-pool-panel="article">
    <div class="workspace-head"><div><span class="kicker">ARTICLE SHORTLIST</span><h3>文章候选</h3></div><span class="panel-count" id="candidate-count">0 条</span></div>
    <div class="scope-tabs" id="article-type-tabs" aria-label="文章类型筛选"><button type="button" class="active" data-article-type="all">全部</button><button type="button" data-article-type="hotspot">热点事件</button><button type="button" data-article-type="independent">自主写作</button></div>
    <div class="topic-pool-hint">文章与图文互不替代，移出本池不会删除候选主体或另一个池。需要补充文章候选时，可在下方「AI 预选意见」加入，或从热点雷达／批次管理重新研判当前批次。</div>
    <details class="score-guide"><summary>评分怎么看？</summary><div><span><b>事件热度 T</b>事件语义价值、平台影响与近期扩散，不包含国内关联加分</span><span><b>研判价值 J</b>事件内反常、利益冲突、发散点，以及事件间前后/回应/对比/趋势关系</span><span><b>文章化质量 A</b>由历史表现 H、受众潜力 B、账号契合 P 合成的文章可写性判断</span><span><b>国内关联 DOM</b>中国关联度折算为 0–100；缺失时对其余权重归一化</span><span><b>素材适配 M</b>素材策略与可用度；未分类或缺失时取中性 50</span><span><b>竞争扣分 C</b>同题饱和与重复事件扣分，总扣分封顶</span><span><b>最终选题分 F</b>综合排序依据；缺失事件热度 T 时不产出正式 F</span></div><small>默认公式（以账号配置为准）：A = H×50% + B×30% + P×20%；F = A×50% + T×20% + J×10% + DOM×10% + M×10% − C。突发专题文章池不套用此公式，单独显示其双评分与 H/B/P/S/D 构成。</small></details>
    <div id="candidate-list" class="candidate-list"><div class="empty-state">正在读取文章候选…</div></div>
    <div class="ranking-panel" id="ranking-panel" hidden>
      <div class="workspace-head"><div><span class="kicker">AI PRESELECT</span><h3>AI 预选意见</h3></div><button class="ghost-button" id="toggle-ranking">展开</button></div>
      <div id="ranking-list" class="ranking-list"></div>
    </div>
  </section>
  <section class="candidate-board pool-board" id="pool-panel-social_cards" role="tabpanel" aria-labelledby="pool-tab-social_cards" data-pool-panel="social_cards" hidden>
    <div class="workspace-head"><div><span class="kicker">SOCIAL SHORTLIST</span><h3>图文候选</h3></div><span class="panel-count" id="social-candidate-count">0 条</span></div>
    <div class="topic-pool-hint">图文候选由独立 Social Fit 研判产生，可从下方「AI 图文预选意见」手动补入，不与文章选题池互转；移出本池不会删除候选主体或文章候选。</div>
    <div id="social-candidate-list" class="candidate-list"><div class="empty-state">正在读取图文候选…</div></div>
    <div class="ranking-panel" id="social-ranking-panel" hidden>
      <div class="workspace-head"><div><span class="kicker">AI SOCIAL PRESELECT</span><h3>AI 图文预选意见</h3></div><button class="ghost-button" id="toggle-social-ranking">展开</button></div>
      <div id="social-ranking-list" class="ranking-list"></div>
    </div>
  </section>`;
}

function bindOverviewEvents() {
  const root = document.getElementById("pool-overview");
  if (!root || root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  root.addEventListener("click", event => {
    const tab = event.target.closest("[data-pool-tab]");
    if (tab) { selectPool(tab.dataset.poolTab); return; }
    const refresh = event.target.closest("[data-pool-refresh]");
    if (refresh) reloadPools(refresh);
  });
  root.addEventListener("keydown", event => {
    const tab = event.target.closest('[role="tab"][data-pool-tab]');
    if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...root.querySelectorAll('[role="tab"][data-pool-tab]')];
    let index = tabs.indexOf(tab);
    if (event.key === "ArrowLeft") index = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
    else if (event.key === "Home") index = 0;
    else index = tabs.length - 1;
    selectPool(tabs[index].dataset.poolTab, { focus: true });
  });
  if (!window.__topicOverviewPoolEventsBound) {
    window.__topicOverviewPoolEventsBound = true;
    document.addEventListener("topic-pool:updated", event => {
      const { track, candidates } = event.detail || {};
      if ((track === "article" || track === "social_cards") && document.getElementById("pool-overview")) updateSummary(track, candidates);
    });
  }
}

async function reloadPools(button) {
  const token = ++sequence;
  const original = button?.textContent;
  if (button) { button.disabled = true; button.textContent = "刷新中…"; }
  const results = await Promise.allSettled([loadTopicPool("article"), loadTopicPool("social_cards")]);
  if (token !== sequence) return;
  updateSummary("article", results[0].status === "fulfilled" ? results[0].value : null);
  updateSummary("social_cards", results[1].status === "fulfilled" ? results[1].value : null);
  if (button) { button.disabled = false; button.textContent = original || "刷新选题"; }
}

export default async function loadTopicOverview() {
  const token = ++sequence;
  const batch = state.batches.find(item => item.id === state.activeBatchId);
  const root = document.getElementById("pool-overview");
  if (!root) return;
  if (!batch) {
    root.innerHTML = `<div class="pool-heading"><div><span class="kicker">TOPIC OVERVIEW</span><h2>选题汇总</h2><p class="pool-heading-note">文章选题池与图文选题池聚合在这里；选择批次后即可查看、研判和进入创作。</p></div></div><div class="empty-state">还没有选择批次。<button class="text-button" data-go="batches">打开批次管理 →</button></div>`;
    return;
  }
  selectedTrack = hashTrack();
  setActivePoolTrack(selectedTrack);
  bindOverviewEvents();
  root.innerHTML = poolShell(batch);
  selectPool(selectedTrack);
  const results = await Promise.allSettled([loadTopicPool("article"), loadTopicPool("social_cards")]);
  if (token !== sequence) return;
  updateSummary("article", results[0].status === "fulfilled" ? results[0].value : null);
  updateSummary("social_cards", results[1].status === "fulfilled" ? results[1].value : null);
}
