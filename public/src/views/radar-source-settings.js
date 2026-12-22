import { request } from "../core/http.js";
import { escapeHtml as esc, toast } from "../core/ui.js";

const roles = { fact: "事实", heat: "热度", opinion: "观点", mixed: "混合" };
const modes = { auto: "自动发现", heat: "仅提供热度", manual: "手动采集", push: "外部推送" };
const time = (value) => value ? new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "尚未采集";
const post = (action, data = {}) => request(`/api/radar/${action}`, { method: "POST", body: JSON.stringify(data) });

function duration(ms) {
  if (!ms) return "0 秒";
  return ms >= 60000 ? `${(ms / 60000).toFixed(1)} 分钟` : `${Math.max(1, Math.round(ms / 1000))} 秒`;
}

function modeHint(source) {
  if (source.enabled === false) return "已在采集源中停用，启用后可继续采集";
  if (source.mode === "push") return "由外部工具推送，不主动抓取";
  if (source.mode === "manual") return "只在点击立即采集时运行";
  const evidence = source.runs7d ? ` · 近 7 天 ${source.runs7d} 次、平均新增 ${source.avgAdded7d} 条/次` : "";
  const cadence = `${source.adaptive ? "按近 7 天产出自适应" : "固定间隔"} · 约每 ${source.minutes} 分钟${evidence}`;
  const due = source.due > Date.now() ? ` · 下次 ${time(source.due)}` : source.checked ? " · 等待调度" : " · 等待首次采集";
  return cadence + due;
}

function sourceRow(source) {
  const inactive = source.enabled === false;
  const available = source.fetchable ? ["auto", "heat", "manual"] : source.mode === "push" ? ["push"] : [];
  const options = inactive ? `<option value="${esc(source.mode)}" selected>来源已停用</option>`
    : available.map((value) => `<option value="${value}" ${source.mode === value ? "selected" : ""}>${modes[value]}</option>`).join("")
      || `<option value="${esc(source.mode)}" selected>不可抓取</option>`;
  return `<article class="radar-source${inactive ? " is-disabled" : ""}" data-source-row="${esc(source.key)}">
    <div class="radar-source-id"><strong>${esc(source.name)}</strong>
      <small>${source.checked ? time(source.checked) + " · " : "尚未采集"}新增 ${source.added || 0} 条 · 读取 ${source.scanned || 0} 条${source.duration_ms ? ` · 耗时 ${duration(source.duration_ms)}` : ""}${source.error ? " · " + esc(source.error) : ""}</small>
      <span class="radar-source-hint">${esc(modeHint(source))}</span>
    </div>
    <div class="radar-source-controls">
      <label>模式<select data-source-mode="${esc(source.key)}" aria-label="${esc(source.name)} 采集模式" ${inactive ? "disabled" : ""}>${options}</select></label>
      <label>来源角色<select data-source-role="${esc(source.key)}" aria-label="${esc(source.name)} 来源角色" ${inactive ? "disabled" : ""}>${Object.entries(roles).map(([value, label]) => `<option value="${value}" ${source.role === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <button class="ghost-button" data-refresh="${esc(source.key)}" ${source.fetchable && !source.busy ? "" : "disabled"}>${inactive ? "已停用" : source.busy ? "采集中" : "立即采集"}</button>
    </div>
  </article>`;
}

export async function loadRadarSourceSettings(container = document.getElementById("radar-source-settings")) {
  if (!container) return;
  const summary = container.querySelector("summary");
  const list = container.querySelector("[data-radar-source-list]");
  if (!summary || !list) return;
  if (!list.querySelector(".radar-source")) list.innerHTML = '<div class="empty-state">正在读取采集源…</div>';
  try {
    const data = await request("/api/radar/sources");
    const sources = Array.isArray(data?.sources) ? data.sources : [];
    if (!list.isConnected) return;
    summary.innerHTML = `雷达采集设置 · ${sources.length} 个来源<span>模式、角色与最近一次结果</span>`;
    list.innerHTML = sources.length ? sources.map(sourceRow).join("") : '<div class="empty-state">暂无采集源。</div>';
  } catch (error) {
    if (!list.isConnected) return;
    summary.innerHTML = '雷达采集设置<span>读取失败</span>';
    list.innerHTML = `<div class="empty-state">读取采集源失败：${esc(error.message)} <button type="button" class="text-button" data-source-settings-reload>重试</button></div>`;
  }
}

export function bindRadarSourceSettings(container = document.getElementById("radar-source-settings")) {
  if (!container || container.dataset.bound === "1") return;
  container.dataset.bound = "1";
  container.addEventListener("change", async (event) => {
    const field = event.target;
    if (!field.matches?.("[data-source-mode],[data-source-role]")) return;
    const isMode = field.matches("[data-source-mode]");
    const key = isMode ? field.dataset.sourceMode : field.dataset.sourceRole;
    field.disabled = true;
    try {
      await post("configure", { key, ...(isMode ? { mode: field.value } : { role: field.value }) });
      toast(isMode ? "采集模式已保存" : "来源角色已保存");
    } catch (error) {
      toast(error.message, "error");
    }
    await loadRadarSourceSettings(container);
  });
  container.addEventListener("click", async (event) => {
    if (event.target.closest("[data-source-settings-reload]")) {
      await loadRadarSourceSettings(container);
      return;
    }
    const refresh = event.target.closest("[data-refresh]");
    if (!refresh) return;
    const key = refresh.dataset.refresh;
    refresh.disabled = true;
    refresh.textContent = "采集中…";
    try {
      const result = await post("refresh", { key });
      toast(`采集完成，新增 ${result.added} 条素材${result.added ? "，已交给自动分析队列" : ""}`);
    } catch (error) {
      toast(error.message, "error");
    }
    await loadRadarSourceSettings(container);
  });
}
