export const RESEARCH_STAGES = Object.freeze([
  { key: "facts", number: "01", label: "事实研究", hint: "检索事实、来源与证据边界" },
  { key: "mainline", number: "02", label: "主线提炼", hint: "单事件与关联事件主线" },
  { key: "angles", number: "03", label: "创作角度推演", hint: "结合账号、意图与历史反馈" },
  { key: "expression", number: "04", label: "表达形式决策", hint: "文章、事件图文或工具图文" },
  { key: "recommendation", number: "05", label: "统一选题推荐", hint: "分支评分后统一入池" },
]);

const STAGE_PATTERN = /第\s*([1-5])\s*阶段[：:｜|]\s*(事实研究|主线提炼|创作角度推演|表达形式决策|统一选题推荐)/;

export function researchStageIndex(value) {
  const entries = Array.isArray(value) ? value : [value];
  const messages = [];
  for (const entry of entries) {
    if (entry == null) continue;
    if (typeof entry === "string") messages.push(entry);
    else if (typeof entry === "object" && entry.thinking !== true) messages.push(entry.message ?? entry.progress ?? "");
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = String(messages[index] || "");
    if (/^(?:思考|thinking)[：:]/i.test(text.trim())) continue;
    const lines = text.split(/\r?\n/);
    for (let line = lines.length - 1; line >= 0; line -= 1) {
      const match = lines[line].match(STAGE_PATTERN);
      if (match) return Number(match[1]) - 1;
    }
  }
  return -1;
}

export function curatedResearchSteps({ researchDone = false, job = null } = {}) {
  const researching = Boolean(job && (job.type === "research" || job.phase === "research"));
  const source = Array.isArray(job?.logs) && job.logs.length ? job.logs : [job?.progress];
  let current = researchStageIndex(source);
  if (current < 0 && researching && ["running", "queued"].includes(job?.status)) current = 0;
  // 已完成记录重新研判时，旧 researchDone 仍可能短暂为 true；活动中的
  // auto/research 任务必须压过旧结果，避免进度卡继续显示全绿。
  const activeResearchJob = Boolean(job && ["running", "queued"].includes(job.status)
    && (job.type === "research" || job.type === "auto"));
  const finished = (job?.status === "completed" && researching)
    || (researchDone && !activeResearchJob);
  return RESEARCH_STAGES.map((stage, index) => {
    const status = finished ? "done" : current < 0 ? "" : index < current ? "done" : index === current ? "active" : "";
    return {
      ...stage,
      status,
      detail: status === "done" ? "已完成" : status === "active" ? "进行中" : stage.hint,
    };
  });
}
