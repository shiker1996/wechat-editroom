const list = value => Array.isArray(value) ? value : [];
const clean = (value, limit = 500) => String(value ?? '').trim().slice(0, limit);

export function normalizeMainlines(raw, events = [], relations = []) {
  const allowed = new Set(events.map(event => String(event.event_id)));
  const relationById = new Map(relations.map(relation => [String(relation.relation_id), relation]));
  const usesSeparatedShape = Array.isArray(raw?.single_event_mainlines) || Array.isArray(raw?.multi_event_mainlines);
  const source = usesSeparatedShape
    ? [...list(raw?.single_event_mainlines), ...list(raw?.multi_event_mainlines)]
    : list(raw?.mainlines);
  const result = [];
  const singleEventIds = new Set();
  for (const item of source) {
    const ids = [...new Set(list(item.event_ids).map(String))];
    if (!ids.length || ids.some(id => !allowed.has(id)) || !clean(item.claim) || !clean(item.evidence_basis)) continue;
    const multiEvent = ids.length > 1;
    if (!multiEvent && singleEventIds.has(ids[0])) continue;
    const relationIds = [...new Set(list(item.relation_ids).map(String))];
    if (multiEvent && (!relationIds.length || relationIds.some(id => {
      const members = list(relationById.get(id)?.event_ids).map(String);
      return members.filter(event => ids.includes(event)).length < 2;
    }))) continue;
    if (multiEvent) {
      const reached = new Set([ids[0]]);
      for (let i = 0; i < ids.length; i++) for (const id of relationIds) {
        const members = list(relationById.get(id)?.event_ids).map(String).filter(event => ids.includes(event));
        if (members.some(event => reached.has(event))) members.forEach(event => reached.add(event));
      }
      if (reached.size !== ids.length) continue;
    }
    result.push({ mainline_id: `ML-${String(result.length + 1).padStart(3, '0')}`,
      kind: multiEvent ? 'multi_event' : 'single_event', origin: 'model', event_ids: ids,
      relation_ids: multiEvent ? relationIds.filter(id => relationById.has(id)) : [], claim: clean(item.claim),
      evidence_basis: clean(item.evidence_basis, 1000), uncertainty: clean(item.uncertainty) });
    if (!multiEvent) singleEventIds.add(ids[0]);
  }
  return result;
}

// Every selected event keeps an independent single-event baseline. A failed
// multi-event combination must never leave its events without a usable mainline.
export function ensureSingleEventMainlines(mainlines = [], events = []) {
  const result = [...list(mainlines)];
  const singles = new Set(result.filter(line => list(line.event_ids).length === 1).map(line => String(line.event_ids[0])));
  const usedIds = new Set(result.map(line => String(line.mainline_id)));
  let serial = Math.max(0, ...result.map(line => {
    const match = /^ML-(\d+)$/.exec(String(line.mainline_id || ''));
    return match ? Number(match[1]) : 0;
  }));
  const nextId = () => {
    let id;
    do { serial += 1; id = `ML-${String(serial).padStart(3, '0')}`; } while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  for (const event of list(events)) {
    const eventId = String(event?.event_id || '');
    if (!eventId || singles.has(eventId)) continue;
    const card = event?.event_card || event?.card || {};
    const facts = list(card.confirmed_facts).map(item => clean(item, 300)).filter(Boolean);
    const claim = clean(card.conclusion || event?.representative_title || event?.title || eventId, 500);
    const evidenceBasis = clean(
      facts.slice(0, 4).join('；') || list(event?.sources).map(item => clean(item?.summary, 500)).find(Boolean) || claim,
      1000,
    );
    const uncertainty = clean(list(card.unverified).map(item => clean(item, 240)).filter(Boolean).join('；'), 500);
    result.push({ mainline_id: nextId(), kind: 'single_event', origin: 'event_baseline', event_ids: [eventId],
      relation_ids: [], claim, evidence_basis: evidenceBasis, uncertainty });
    singles.add(eventId);
  }
  return result;
}

export function attachMainlines(topics, mainlines) {
  const byId = new Map(mainlines.map(line => [line.mainline_id, line]));
  return topics.flatMap(topic => {
    const ids = [...new Set(list(topic.event_ids).map(String))];
    if (!ids.length) return [];
    // A mainline can support angles on part of its evidence; it cannot support unrelated events.
    const matches = mainlines.filter(line => {
      const scope = new Set(list(line.event_ids).map(String));
      return ids.every(id => scope.has(id));
    });
    if (!matches.length) return [];
    const explicit = byId.get(topic.mainline_id);
    let line = explicit && matches.includes(explicit) ? explicit : null;
    if (!line && ids.length === 1) line = matches.find(item => list(item.event_ids).length === 1 && String(item.event_ids[0]) === ids[0]) || null;
    if (!line) {
      const shortestLength = Math.min(...matches.map(item => list(item.event_ids).length));
      const shortest = matches.filter(item => list(item.event_ids).length === shortestLength);
      if (shortest.length === 1) line = shortest[0];
    }
    return line ? [{ ...topic, mainline_id: line.mainline_id, mainline: line.claim, mainline_event_ids: line.event_ids }] : [];
  });
}

export function filterIntentCommentRefs(requested, eventIds = [], comments = []) {
  const commentsById = new Map(list(comments).map(comment => [String(comment?.radar_event_id || ''), comment])
    .filter(([id]) => id));
  const scope = new Set(list(eventIds).map(String));
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  for (const raw of list(requested)) {
    const id = clean(raw, 120);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const comment = commentsById.get(id);
    const appliesTo = list(comment?.event_ids).map(String);
    if (comment && appliesTo.length && appliesTo.some(eventId => scope.has(eventId))) accepted.push(id);
    else rejected.push(id);
  }
  return { ids: accepted.slice(0, 30), rejected: rejected.slice(0, 30) };
}

export const CREATIVE_EXPRESSION_FORMATS = Object.freeze(['article', 'event_cards', 'tool_cards', 'micro_post']);

const WEIGHTS = {
  micro_post: { reader_value: .25, evidence: .30, account_fit: .20, timeliness: .15, concise_fit: .10 },
  event_cards: { reader_value: .25, evidence: .30, account_fit: .15, visual_clarity: .30 },
  tool_cards: { reader_value: .20, evidence: .20, account_fit: .15, practical_use: .30, usability: .15 },
};

function inspectCreativeDimensions(format, value) {
  const required = Object.keys(WEIGHTS[format] || {});
  if (!required.length) return null;
  const dimensions = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const missing = required.filter(key => !Object.hasOwn(dimensions, key));
  const invalid = required.filter(key => Object.hasOwn(dimensions, key)
    && !(typeof dimensions[key] === 'number' && Number.isFinite(dimensions[key]) && dimensions[key] >= 0 && dimensions[key] <= 100));
  if (!missing.length && !invalid.length) return null;
  return { reason: missing.length ? 'missing_value_dimensions' : 'invalid_value_dimensions', missing, invalid };
}

export function applyExpressionDecisions(topics = [], raw = {}) {
  const items = list(topics);
  const allowed = new Map(items.map(topic => [String(topic.candidate_id || ''), topic]));
  const decisions = [];
  const rejected = [];
  const validationMessages = [];
  const seen = new Set();
  for (const item of list(raw?.decisions)) {
    const candidateId = clean(item?.candidate_id || item?.id, 100);
    let reason = !candidateId || !allowed.has(candidateId) ? 'unknown_candidate'
      : seen.has(candidateId) ? 'duplicate_decision'
      : !CREATIVE_EXPRESSION_FORMATS.includes(item?.expression_format) ? 'invalid_format'
      : !clean(item?.format_reason, 500) ? 'missing_format_reason' : '';
    const format = item?.expression_format;
    const dimensionProblem = reason ? null : inspectCreativeDimensions(format, item?.value_dimensions);
    if (dimensionProblem) {
      reason = dimensionProblem.reason;
      const details = [];
      if (dimensionProblem.missing.length) details.push(`缺少 ${dimensionProblem.missing.join('、')}`);
      if (dimensionProblem.invalid.length) details.push(`${dimensionProblem.invalid.join('、')} 必须是 0–100 的数字`);
      validationMessages.push(`${candidateId}（${format}）的 value_dimensions ${details.join('；')}`);
    }
    if (reason) {
      rejected.push({ candidate_id: candidateId, reason });
      continue;
    }
    seen.add(candidateId);
    const dims = item?.value_dimensions && typeof item.value_dimensions === 'object' && !Array.isArray(item.value_dimensions)
      ? item.value_dimensions : {};
    decisions.push({
      candidate_id: candidateId,
      expression_format: format,
      format_reason: clean(item.format_reason, 500),
      repository_url: format === 'tool_cards' ? clean(item.repository_url, 500) : '',
      value_dimensions: format === 'article' ? {} : dims,
      value_reason: clean(item.value_reason, 500),
    });
  }
  const byId = new Map(decisions.map(item => [item.candidate_id, item]));
  const missing = [];
  const decided = items.map(topic => {
    const candidateId = String(topic.candidate_id || '');
    const decision = byId.get(candidateId);
    if (!decision) {
      missing.push(candidateId);
      return { ...topic, expression_format: '', format_reason: '', repository_url: '', value_dimensions: {},
        value_reason: '', expression_decision_status: 'missing' };
    }
    return { ...topic, expression_format: decision.expression_format, format_reason: decision.format_reason,
      repository_url: decision.repository_url, value_dimensions: decision.value_dimensions,
      value_reason: decision.value_reason, expression_decision_status: 'decided' };
  });
  return { topics: decided, decisions, rejected, missing, validationFeedback: validationMessages.join('；') };
}

export function scoreCreativeAngle(format, dimensions = {}) {
  const weights = WEIGHTS[format];
  if (!weights) return null;
  const parts = {};
  for (const key of Object.keys(weights)) {
    const value = dimensions[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
    parts[key] = value;
  }
  const score = Math.round(Object.entries(weights).reduce((sum, [key, weight]) => sum + parts[key] * weight, 0) * 10) / 10;
  return { score, parts, weights, version: 'creative-v1' };
}

export function buildUnifiedCreativeRecommendations(items) {
  return [...items].map(item => {
    const article = item.format === 'article';
    // Article keeps its existing F score and pool-selection result; only 图文 use creative-v1.
    const scored = article ? null : scoreCreativeAngle(item.format, item.dimensions);
    const score = article ? (Number.isFinite(item.articleScore) ? item.articleScore : null) : (scored?.score ?? null);
    const articleSelected = Object.hasOwn(item, 'articleSelected')
      ? Boolean(item.articleSelected) : Boolean(item.eligible && score !== null);
    return { ...item, score, scoring: scored,
      recommended: article ? articleSelected : Boolean(item.eligible && score !== null && score >= 60 && (item.format !== 'micro_post' || scored.parts.evidence >= 60)) };
  }).sort((a, b) => Number(b.recommended) - Number(a.recommended) || (b.score ?? -1) - (a.score ?? -1)
    || String(a.id).localeCompare(String(b.id)));
}

// Backwards-compatible name for callers that still import the original helper.
export const recommendCreativeAngles = buildUnifiedCreativeRecommendations;
