import { normalizeResearchPoints } from '../../../shared/domain/research-selection.mjs';

export { normalizeResearchPoints } from '../../../shared/domain/research-selection.mjs';

function parseValue(value) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text) return [];
  try { return JSON.parse(text); } catch { return text; }
}

function text(value) { return String(value ?? '').trim(); }

function pointText(point) {
  return text(point?.statement || point?.question || point?.relationship_statement || point?.label);
}

export function researchPointsComplete(value) { return normalizeResearchPoints(value).length > 0; }

function matches(point, target) {
  const targetId = text(typeof target === 'object' ? target.point_id || target.id : target);
  const targetText = text(typeof target === 'object' ? pointText(target) : target).replace(/\s+/g, ' ').toLowerCase();
  return (targetId && text(point.point_id) === targetId) || (targetText && pointText(point).replace(/\s+/g, ' ').toLowerCase() === targetText);
}

export function mergeResearchPoints(current, update) {
  const existing = normalizeResearchPoints(current);
  if (update == null) return existing;
  const parsed = parseValue(update);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed.clear || parsed.replace || parsed.set || parsed.append || parsed.remove)) {
    if (parsed.clear) return [];
    const replacement = Object.prototype.hasOwnProperty.call(parsed, 'replace') ? parsed.replace : parsed.set;
    let result = Object.prototype.hasOwnProperty.call(parsed, 'replace') || Object.prototype.hasOwnProperty.call(parsed, 'set')
      ? normalizeResearchPoints(replacement)
      : existing;
    if (parsed.remove) result = result.filter((point) => ![].concat(parsed.remove).some((target) => matches(point, target)));
    if (parsed.append) result = normalizeResearchPoints([...result, ...normalizeResearchPoints(parsed.append)]);
    return result;
  }
  return normalizeResearchPoints([...existing, ...normalizeResearchPoints(parsed)]);
}

export function normalizeRejectedAngles(value) {
  const parsed = parseValue(value);
  if (Array.isArray(parsed)) return parsed.filter(Boolean).map((item) => typeof item === 'string' ? { statement: text(item), reason: '' } : { statement: text(item?.statement || item?.direction), reason: text(item?.reason) }).filter((item) => item.statement);
  if (parsed && typeof parsed === 'object') return normalizeRejectedAngles([parsed]);
  return text(parsed).split(/\r?\n/).map((item) => ({ statement: text(item), reason: '' })).filter((item) => item.statement);
}
