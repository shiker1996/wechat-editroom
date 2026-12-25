import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml, formatDate, openArtifactPreview, toast } from "../core/ui.js";
import { state } from "../core/state.js";

let bound = false;
let calendarView = "grid";
function applyCalendarView() {
  document.querySelector("#view-calendar .calendar-scroll").hidden = calendarView !== "grid";
  document.getElementById("cal-list").hidden = calendarView !== "list";
  document.querySelectorAll("[data-cal-view]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.calView === calendarView));
  });
}
// batch_date 是本地日期（YYYY-MM-DD），按本地时区解析；直接 new Date("YYYY-MM-DD") 会被当成 UTC 零点，负时区用户的日历落点会偏前一天
function parseLocalDate(value) {
  const [y, m, d] = String(value).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
function bindCalendar() {
  if (bound) return;
  bound = true;
  document.addEventListener("click", (event) => {
    const view = event.target.closest("[data-cal-view]");
    if (view) { calendarView = view.dataset.calView; applyCalendarView(); }
    if (event.target.closest("[data-cal-month-prev]")) {
      let y = state.calYear, m = state.calMonth;
      if (y) { if (m <= 1) { y--; m = 12; } else { m--; } loadCalendar(y, m).catch((e) => toast(e.message, "error")); }
    }
    if (event.target.closest("[data-cal-month-next]")) {
      let y = state.calYear, m = state.calMonth;
      if (y) { if (m >= 12) { y++; m = 1; } else { m++; } loadCalendar(y, m).catch((e) => toast(e.message, "error")); }
    }
    if (event.target.closest("#cal-today-btn")) {
      const n = new Date();
      loadCalendar(n.getFullYear(), n.getMonth() + 1).then(() => {
        const selector = calendarView === "list" ? ".cal-list-day.is-today" : ".cal-cell.is-today";
        document.querySelector(selector)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }).catch((e) => toast(e.message, "error"));
    }
    const calArticle = event.target.closest("[data-cal-article]");
    if (calArticle) {
      openArtifactPreview("/api/documents/" + calArticle.dataset.calArticle + "/content", {
        originalUrl: "/api/documents/" + calArticle.dataset.calArticle + "/content",
      });
    }
    const calSocial = event.target.closest("[data-cal-social]");
    if (calSocial) {
      openArtifactPreview("/api/artifacts/" + calSocial.dataset.calSocial + "/preview", {
        originalUrl: "/api/artifacts/" + calSocial.dataset.calSocial + "/content",
      });
    }
  });
}

async function loadCalendar(y, m) {
  const now = new Date();
  if (y == null) { y = now.getFullYear(); m = now.getMonth() + 1; }
  state.calYear = y; state.calMonth = m;
  const ms = y + "-" + String(m).padStart(2, "0");
  document.getElementById("cal-month-label").textContent = ms;
  const entries = (await request("/api/calendar?month=" + encodeURIComponent(ms))).filter((item) => item.content_type !== "writing_plan");
  state.calendarEntries = entries;
  const articleCount = entries.filter((item) => item.content_type === "article").length;
  const socialCount = entries.filter((item) => item.content_type === "social_cards").length;
  document.getElementById("cal-count").textContent = `共 ${entries.length} 项 · 文章 ${articleCount} · 图文 ${socialCount}`;
  const dayMap = {};
  for (const a of entries) {
    const d = a.batch_date ? parseLocalDate(a.batch_date) : new Date(a.updated_at);
    if (!isNaN(d.getTime())) {
      const day = d.getDate();
      if (!dayMap[day]) dayMap[day] = [];
      dayMap[day].push(a);
    }
  }
  if (y === now.getFullYear() && m === now.getMonth() + 1) {
    dayMap[now.getDate()] ||= [];
  }
  const fd = new Date(y, m - 1, 1);
  const ld = new Date(y, m, 0).getDate();
  const sd = (fd.getDay() + 6) % 7;
  let html = '<div class="cal-header-row">';
  for (const n of ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]) html += `<div class="cal-header">${n}</div>`;
  html += "</div>";
  let day = 1;
  let ended = false;
  for (let r = 0; r < 6 && !ended; r++) {
    html += '<div class="cal-week-row">';
    for (let c = 0; c < 7; c++) {
      if ((r === 0 && c < sd) || day > ld) {
        html += '<div class="cal-cell cal-empty-cell"></div>';
      } else {
        const items = dayMap[day] || [];
        const isToday = day === now.getDate() && m === now.getMonth() + 1 && y === now.getFullYear();
        html += `<div class="cal-cell${isToday ? " is-today" : ""}"><div class="cal-date-label">${day}${isToday ? ' <span class="cal-today-dot">●</span>' : ""}</div>`;
        if (items.length) {
          for (const a of items) {
            const t = a.title || a.hotspot_title || "未命名内容";
            const isSocial = a.content_type === "social_cards";
            const action = isSocial ? `data-cal-social="${a.id}"` : `data-cal-article="${a.id}"`;
            html += `<div class="cal-article ${isSocial ? "cal-social" : "cal-longform"}" title="${escapeHtml(a.batch_date || a.updated_at || "")} · ${escapeHtml(a.pool_role || "")}"><b class="cal-content-type">${isSocial ? "图文" : "文章"}</b><button type="button" class="inline-button" title="${escapeHtml(t)}" ${action}>${escapeHtml(t)}</button></div>`;
          }
        }
        html += "</div>";
        day++;
        if (day > ld) ended = true;
      }
    }
    html += "</div>";
  }
  document.getElementById("cal-grid").innerHTML = html;
  document.getElementById("cal-list").innerHTML = Object.entries(dayMap)
    .sort(([a], [b]) => Number(b) - Number(a))
    .map(([day, items]) => {
      const date = new Date(y, m - 1, Number(day));
      const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
      const today = date.toDateString() === now.toDateString();
      return `<section class="cal-list-day${today ? " is-today" : ""}">
      <h3><time datetime="${ms}-${String(day).padStart(2, "0")}">${escapeHtml(ms)}-${String(day).padStart(2, "0")}</time>
      <small>${weekday}</small>${today ? '<span class="cal-today-label">今天</span>' : ""}<small class="cal-day-count">${items.length} 项</small></h3>
      <div class="cal-day-entries">${items.length ? items.map(item => {
      const social = item.content_type === "social_cards";
      const title = item.title || item.hotspot_title || "未命名内容";
      return `<div class="cal-list-entry ${social ? "is-social" : "is-article"}"><span>${social ? "图文" : "文章"}</span><button type="button" class="inline-button" ${social ? "data-cal-social" : "data-cal-article"}="${escapeHtml(String(item.id))}">${escapeHtml(title)}</button></div>`;
    }).join("") : '<p class="cal-day-empty">今天暂无内容</p>'}</div></section>`;
    }).join("") || '<p class="empty-state">本月暂无内容</p>';
  applyCalendarView();
}
export default async function loadCalendarView() {
  bindCalendar();
  return loadCalendar();
}
