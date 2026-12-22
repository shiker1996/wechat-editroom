// 兼容旧版雷达记录中用户备注与系统导入说明合并保存的格式。
export function splitCuratedNote(value = "") {
  const note = String(value || "").trim();
  if (!note) return { intent: "", context: "" };
  const lines = note.split(/\r?\n/);
  const marker = lines.findIndex(line => /^(选题|命题|角度|雷达事件)[:：]/.test(line.trim()));
  const hasRadar = lines.some(line => /^雷达事件[:：]/.test(line.trim()));
  if (!hasRadar || marker < 0) return { intent: note, context: "" };
  return { intent: lines.slice(0, marker).join("\n").trim(), context: lines.slice(marker).join("\n").trim() };
}

export function curatedNoteParts(batch = {}) {
  const intent = String(batch.user_creative_intent || "").trim();
  const context = String(batch.selection_context || "").trim();
  if (intent || context || batch.curation_mode !== "radar") return { intent, context };
  return splitCuratedNote(batch.note);
}
