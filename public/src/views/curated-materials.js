import { curatedNoteParts } from "../core/curated-note.js";
import { escapeHtml } from "../core/ui.js";

export function curatedSelectionNoteHtml(selection = "") {
  const lines = String(selection || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return "";
  const fields = [];
  for (const line of lines) {
    const match = line.match(/^(选题|命题|角度|雷达事件|创作方向|补充说明)[:：]\s*(.*)$/);
    if (match) fields.push({ label: match[1], text: match[2] });
    else if (fields.length) fields[fields.length - 1].text += `\n${line}`;
    else fields.push({ label: "说明", text: line });
  }
  return `<div class="curated-note-fields">${fields.map((field) => `<div class="curated-note-field"><span class="curated-note-label">${escapeHtml(field.label)}</span><p>${escapeHtml(field.text)}</p></div>`).join("")}</div>`;
}

export function curatedRecordNotes(batch = {}, { part = "all" } = {}) {
  const { intent, context: selection } = curatedNoteParts(batch);
  return [
    intent && part !== "context" ? `<section class="drawer-section curated-record-note curated-user-intent" data-curated-intent>
    <h3>补充创作思路</h3>
    <p>${escapeHtml(intent)}</p>
  </section>` : "",
    selection && part !== "intent" ? `<details class="drawer-section curated-record-note curated-selection-context record-materials" data-curated-selection-context>
    <summary>导入说明 <span>系统生成</span></summary>
    ${curatedSelectionNoteHtml(selection)}
  </details>` : "",
  ].filter(Boolean).join("");
}

export function curatedMaterialGroups(items = []) {
  const groups = new Map();
  for (const item of items) {
    let raw = {};
    try { raw = JSON.parse(item.raw_json || "{}") || {}; } catch {}
    const key = raw.radarEventId || String(item.id);
    if (!groups.has(key)) groups.set(key, {
      title: raw.radarEventDisplayTitle || raw.radarCard?.conclusion || raw.radarEventTitle || item.title,
      items: [], notes: new Set(),
    });
    const group = groups.get(key);
    group.items.push(item);
    const note = typeof raw.radarCreativeNote === "string" ? raw.radarCreativeNote.trim() : "";
    if (note) group.notes.add(note);
  }
  return [...groups.values()].map((group, index) => `<div class="curated-event-group">
    <strong>${String(index + 1).padStart(2, "0")} · ${escapeHtml(group.title || "雷达事件")}</strong>
    <small>${group.items.length} 条报道</small>
    ${[...group.notes].map(note => `<div class="curated-creative-note"><b>创作批注</b><p>${escapeHtml(note)}</p></div>`).join("")}
    ${group.items.map(item => `<a href="${escapeHtml(item.url || "#")}" target="_blank" rel="noreferrer"><span>${escapeHtml(item.title || item.url || "")}</span><em>${escapeHtml(item.source_name || "热点雷达")}</em></a>`).join("")}
  </div>`).join("") || '<p class="muted">尚无导入素材。</p>';
}
