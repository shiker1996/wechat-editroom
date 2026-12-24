import fs from 'node:fs';
import path from 'node:path';
import { humanFinalRejection } from './batch-selection-trace.mjs';

const list = (value) => Array.isArray(value) ? value : [];
const text = (value) => String(value ?? '').trim();

function readJson(sourcesDir, name, fallback = null) {
  try { return JSON.parse(fs.readFileSync(path.join(sourcesDir, name), 'utf8')); }
  catch { return fallback; }
}

function eventIdOf(value) {
  return text(value?.event_id ?? value?.eventId);
}

function topicKeyOf(candidate) {
  return text(candidate?.topic_candidate?.candidate_id ?? candidate?.candidate_id);
}

function withoutModelPrefix(value) {
  return text(value).replace(/^model:/, '');
}

function reasoningOf(score, recommendation, format) {
  if (format && format !== 'article' && recommendation) {
    return { selected: recommendation.recommended === true, role: recommendation.recommended === true ? '推荐入选' : '未入选', reasons: [] };
  }
  return null;
}

/**
 * Compact, read-only flow projection for the dashboard. It only joins artifacts
 * that are already on disk; a candidate dropped before normalization is not
 * recoverable here and is intentionally not invented.
 */
export function buildResearchFlowOverview(workdir) {
  if (!workdir) return null;
  const sourcesDir = path.join(workdir, 'sources');
  const research = readJson(sourcesDir, 'discussion-research.json');
  const generation = readJson(sourcesDir, 'topic-candidate-generation.json');
  const mainlines = readJson(sourcesDir, 'creative-mainlines.json');
  const expression = readJson(sourcesDir, 'creative-expression-decisions.json');
  const evidenceReview = readJson(sourcesDir, 'topic-evidence-review.json');
  const scoring = readJson(sourcesDir, 'topic-scoring-candidates.json');
  const preselection = readJson(sourcesDir, 'topic-preselection-ranking.json');
  const recommendations = readJson(sourcesDir, 'creative-recommendations.json');
  const coverage = readJson(sourcesDir, 'topic-candidate-coverage.json');
  const cards = readJson(sourcesDir, 'event-cards.json');
  if (!research && !generation && !coverage && !list(preselection?.items).length) return null;

  const titleByEvent = new Map();
  const addEvent = (id, title = '') => {
    const eventId = text(id);
    if (!eventId) return;
    const cleanTitle = text(title);
    if (!titleByEvent.has(eventId) || (!titleByEvent.get(eventId) && cleanTitle)) titleByEvent.set(eventId, cleanTitle);
  };
  for (const item of list(research?.scope?.items)) addEvent(eventIdOf(item), item.title);
  for (const item of list(cards?.items)) addEvent(eventIdOf(item), item.title);
  for (const item of list(coverage?.items)) addEvent(eventIdOf(item), item.title);
  for (const item of list(generation?.items)) for (const eventId of list(item.event_ids ?? item.topic_candidate?.event_ids)) addEvent(eventId);

  const mainlineById = new Map(list(mainlines?.items).map((item) => [text(item.mainline_id), {
    id: text(item.mainline_id),
    kind: list(item.event_ids).length > 1 ? 'multi_event' : 'single_event',
    origin: text(item.origin) || 'model',
    claim: text(item.claim),
  }]));
  const decisionByCandidate = new Map(list(expression?.decisions).map((item) => [text(item.candidate_id), item]));
  const reviewByCandidate = new Map();
  for (const item of list(evidenceReview?.items)) {
    const keys = [withoutModelPrefix(item.candidate_id), text(item.candidateId), text(item.candidate_id)].filter(Boolean);
    for (const key of keys) reviewByCandidate.set(key, item);
  }
  const finalRanking = preselection?.selection_summary?.stage === 'post-angle-exploration-scoring';
  const preselectionByCandidate = new Map();
  const preselectionByTitle = new Map();
  if (finalRanking) {
    for (const item of list(preselection?.items)) {
      const key = withoutModelPrefix(topicKeyOf(item.source));
      if (key) preselectionByCandidate.set(key, item);
      const title = text(item.source?.title || item.title);
      if (title) preselectionByTitle.set(title, item);
    }
  }
  const scoreByCandidateId = new Map(list(scoring?.items).map((item) => [text(item.candidateId), item]));
  const scoreByTitle = new Map(list(scoring?.items).map((item) => [text(item.title), item]));
  const recommendationByKey = new Map(list(recommendations?.items).map((item) => [text(item.id), item]));
  const coverageByEvent = new Map(list(coverage?.items).map((item) => [eventIdOf(item), item]));

  const candidates = list(generation?.items).map((item, order) => {
    const topic = item.topic_candidate || {};
    const topicId = withoutModelPrefix(topicKeyOf(item));
    const generationId = text(item.candidate_id);
    const title = text(topic.candidate_title || item.title);
    const selected = preselectionByCandidate.get(topicId) || preselectionByTitle.get(title);
    const scored = scoreByCandidateId.get(text(selected?.candidateId)) || scoreByTitle.get(title);
    const reviewed = reviewByCandidate.get(topicId) || reviewByCandidate.get(generationId) || reviewByCandidate.get(text(selected?.candidateId));
    const recommendation = recommendationByKey.get(generationId) || recommendationByKey.get(`model:${topicId}`);
    const decision = decisionByCandidate.get(topicId);
    const format = text(decision?.expression_format || topic.expression_format || item.format || recommendation?.format);
    const scoreValue = scored?.output?.F ?? selected?.f;
    const score = Number.isFinite(Number(scoreValue)) ? { f: Number(scoreValue), status: text(selected?.scoreStatus) || 'ready' } : null;
    let pool = null;
    if (selected) {
      const role = text(selected.source?.poolRole || selected.poolRole);
      const reasons = list(selected.selection_rejection_reasons);
      pool = { role, selected: Boolean(role && role !== '未入选'), reasons, reasonText: reasons.length ? humanFinalRejection({ selection_rejection_reasons: reasons }) : '' };
    } else {
      pool = reasoningOf(scored, recommendation, format);
    }
    const readerScore = Number(topic.reader_entry_score);
    return {
      order,
      id: text(selected?.candidateId || reviewed?.candidateId || topicId || generationId),
      modelId: topicId,
      title,
      eventIds: [...new Set(list(item.event_ids ?? topic.event_ids).map(String).filter(Boolean))],
      readerScore: Number.isFinite(readerScore) ? readerScore : null,
      mainline: mainlineById.get(text(topic.mainline_id)) || null,
      format,
      evidence: reviewed ? { status: text(reviewed.status), reason: text(reviewed.reason), missingEvidence: text(reviewed.missingEvidence) } : null,
      score,
      pool,
    };
  });

  if (!titleByEvent.size) return null;
  const events = [...titleByEvent.entries()].map(([id, title]) => {
    const cover = coverageByEvent.get(id);
    const own = candidates.filter((candidate) => candidate.eventIds.includes(id)).sort((left, right) => left.order - right.order)
      .map((candidate) => ({
        id: candidate.id, modelId: candidate.modelId, title: candidate.title,
        readerScore: candidate.readerScore, mainline: candidate.mainline, format: candidate.format,
        evidence: candidate.evidence, score: candidate.score, pool: candidate.pool,
      }));
    return {
      id, title: title || id,
      coverageStatus: text(cover?.status) || (own.length ? 'covered' : 'unreported'),
      coverageReason: text(cover?.reason),
      candidates: own,
    };
  });
  const scored = candidates.filter((candidate) => candidate.score);
  const selected = candidates.filter((candidate) => candidate.pool?.selected);
  return {
    schemaVersion: 1,
    summary: { events: events.length, candidates: candidates.length, scored: scored.length, selected: selected.length },
    events,
  };
}
