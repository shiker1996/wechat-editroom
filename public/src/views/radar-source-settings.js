import { escapeHtml as esc } from "../core/ui.js";

const roles = { fact: "事实", heat: "热度", opinion: "观点", mixed: "混合" };
const modes = { auto: "自动发现", heat: "仅提供热度", manual: "手动采集", push: "外部推送" };
const time = (value) => value ? new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "尚未采集";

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

export function radarControls(source) {
  const inactive = source.enabled === false;
  const available = source.fetchable ? ["auto", "heat", "manual"] : source.mode === "push" ? ["push"] : [];
  const options = inactive ? `<option value="${esc(source.mode)}" selected>来源已停用</option>`
    : available.map((value) => `<option value="${value}" ${source.mode === value ? "selected" : ""}>${modes[value]}</option>`).join("")
      || `<option value="${esc(source.mode)}" selected>不可抓取</option>`;
  return `    <div class="radar-source-controls">
      <label>模式<select data-source-mode="${esc(source.key)}" aria-label="${esc(source.name)} 采集模式" ${inactive ? "disabled" : ""}>${options}</select></label>
      <label>来源角色<select data-source-role="${esc(source.key)}" aria-label="${esc(source.name)} 来源角色" ${inactive ? "disabled" : ""}>${Object.entries(roles).map(([value, label]) => `<option value="${value}" ${source.role === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <button class="ghost-button" data-radar-refresh="${esc(source.key)}" ${source.fetchable && !source.busy ? "" : "disabled"}>${inactive ? "已停用" : source.busy ? "采集中" : source.fetchable ? "立即采集" : "无需抓取"}</button>
    </div>`;
}

export function radarSourceMeta(source) {
  return { hint: modeHint(source), time: time(source.checked), duration: duration(source.duration_ms), modeLabel: modes[source.mode] || "未设置", roleLabel: roles[source.role] || "未设置" };
}
