import { evaluateEditorialReadiness } from '../domain/editorial-readiness.mjs';

const GATE_CORRECTION_MARKER = '【成稿门禁口径已统一】';
const STALE_AUTHOR_OPINION_REQUIRED = /(?:明确观点|作者观点)[^。\n]{0,60}(?:必填|必须由你本人)|给完这一句[^。\n]{0,30}必填项就齐了/;

// 历史对话可能按旧的浏览器门禁口径追问“明确观点必填”。服务端判定已就绪且当前不是
// opinion 立场时，保留旧回答并追加一次更正，避免作者继续被错误阻断。
export function ensureEditorialGateCorrection({ store, candidateId, suppliedCandidate = null }) {
  const candidate = suppliedCandidate || store.getCandidate(Number(candidateId));
  if (!candidate) return candidate;
  const editorial = candidate.editorial || {};
  const stance = String(editorial.writing_stance || editorial.material_brief?.writing_stance || '').toLowerCase();
  if (stance === 'opinion') return candidate;
  const messages = Array.isArray(candidate.messages) ? candidate.messages : [];
  if (messages.some((message) => String(message.content || '').includes(GATE_CORRECTION_MARKER))) return candidate;
  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
  if (!lastAssistant || !STALE_AUTHOR_OPINION_REQUIRED.test(String(lastAssistant.content || ''))) return candidate;
  const readiness = evaluateEditorialReadiness({ candidate, editorial });
  if (!readiness.ready) return candidate;
  const required = readiness.fields.filter((field) => field.required);
  const passed = required.filter((field) => field.ok).length;
  const stanceLabel = stance === 'report' ? '事实报道（report）' : stance === 'analysis' ? '机制分析（analysis）' : '非作者判断立场';
  store.addEditorialMessage?.(candidate.id, 'assistant', `${GATE_CORRECTION_MARKER}右侧门禁此前误将「明确观点」按必填计数；现已与后端预检共用同一判定：仅当写作立场为“作者判断（opinion）”时必填。当前写作立场为“${stanceLabel}”，必填项 ${passed}/${required.length} 已满足，可直接点“确认简报并开始成稿”，无需补写作者观点；若想改为观点或分析立场，可在底稿中调整。`);
  return store.getCandidate(candidate.id) || candidate;
}
