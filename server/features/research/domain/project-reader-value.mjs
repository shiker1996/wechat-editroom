export const PROJECT_READER_VALUE_TOP_K_OPTIONS = Object.freeze([5, 8, 10]);
export const PROJECT_READER_VALUE_TOP_K = 8;
export const PROJECT_READER_VALUE_WEIGHTS = Object.freeze({
  dailyFit: 28,
  quickStart: 22,
  outcomeClarity: 25,
  reusability: 10,
  novelty: 5,
  evidenceQuality: 10,
});

const list = (value) => Array.isArray(value) ? value : [];
const text = (value, max = 180) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max, fallback = 0) => Math.max(min, Math.min(max, finite(value, fallback)));

export function resolveProjectReaderValueTopK(value) {
  const normalized = Number(value);
  return PROJECT_READER_VALUE_TOP_K_OPTIONS.includes(normalized) ? normalized : PROJECT_READER_VALUE_TOP_K;
}

function repositoryOf(event) {
  return event?.repositoryMeta || event?.articles?.find((article) => article?.repositoryMeta)?.repositoryMeta || {};
}

export function projectReaderValueInput(event, heat = {}) {
  const repository = repositoryOf(event);
  const discoveryHypotheses = new Map();
  for (const context of list(repository.discoveryContexts)) {
    const label = text(context?.label, 60);
    if (!label) continue;
    const hypothesis = discoveryHypotheses.get(label) || { label, queryVariants: new Set(), projectCategories: new Set(), directUseCase: text(context?.directUseCase, 180) };
    for (const query of [...list(context?.queryVariants), context?.query].filter(Boolean)) hypothesis.queryVariants.add(text(query, 160));
    const category = context?.projectCategory || (context?.searchMode === 'evergreen' ? 'mature' : context?.searchMode);
    if (category) hypothesis.projectCategories.add(category);
    discoveryHypotheses.set(label, hypothesis);
  }
  return {
    eventId: String(event?.event_id || event?.eventId || ''),
    title: text(event?.representative_title || event?.title, 160),
    eventHeat: finite(heat?.scoreValue ?? heat?.eventValue ?? heat?.t, 0),
    projectType: text(repository.projectType, 40),
    scenarioIds: list(repository.scenarioIds).map((value) => text(value, 40)).slice(0, 6),
    directUseCase: text(repository.directUseCase, 180),
    discoveryHypotheses: [...discoveryHypotheses.values()].slice(0, 6).map((hypothesis) => ({
      label: hypothesis.label,
      queryVariants: [...hypothesis.queryVariants].slice(0, 6),
      projectCategories: [...hypothesis.projectCategories],
      directUseCase: hypothesis.directUseCase,
    })),
    repository: {
      name: text(repository.repository, 120),
      description: text(repository.description, 500),
      language: text(repository.language, 40),
      stars: finite(repository.stars, 0),
      topics: list(repository.topics).map((value) => text(value, 40)).slice(0, 12),
      license: text(repository.license?.type || repository.license, 40),
      latestRelease: text(repository.latestRelease?.version || repository.latestRelease, 80),
      supportedPlatforms: list(repository.supportedPlatforms).map((value) => text(value, 40)).slice(0, 8),
      installation: list(repository.installation).map((value) => text(value, 180)).slice(0, 4),
      coreCapabilities: list(repository.coreCapabilities).map((value) => text(value, 220)).slice(0, 8),
      discoveryChannels: list(repository.discoveryChannels).slice(0, 6),
      agentDependency: text(repository.agentDependency, 30),
      agentSignals: list(repository.agentSignals).map((value) => text(value, 40)).slice(0, 6),
    },
    sources: list(event?.articles).slice(0, 4).map((article) => ({
      title: text(article?.title, 160),
      summary: text(article?.summary, 300),
      source: text(article?.source, 80),
      url: text(article?.url, 300),
    })),
  };
}

export function selectProjectReaderValueCandidates({ clusters = [], eventHeatRanking = {}, topK = PROJECT_READER_VALUE_TOP_K } = {}) {
  const events = new Map(clusters.map((event) => [String(event?.event_id || event?.eventId || ''), event]));
  const board = list(eventHeatRanking?.rankings?.github_project?.items).length
    ? eventHeatRanking.rankings.github_project.items
    : list(eventHeatRanking?.rankings?.repository_projects?.items).length
      ? eventHeatRanking.rankings.repository_projects.items
    : list(eventHeatRanking?.items).filter((item) => item?.repositoryProject || item?.materialType === 'repository');
  const candidates = board.map((heat) => {
    const event = events.get(String(heat?.eventId || heat?.event_id || ''));
    return event ? projectReaderValueInput(event, heat) : null;
  }).filter(Boolean);
  // Preserve the board order within each group. General search must not
  // displace interest discoveries from the reader-value evaluation window.
  const isInterest = (candidate) => candidate.repository.discoveryChannels.includes('ai-search');
  return [...candidates.filter(isInterest), ...candidates.filter((candidate) => !isInterest(candidate))]
    .slice(0, resolveProjectReaderValueTopK(topK));
}

export function scoreProjectReaderValue(result = {}) {
  const weighted = Object.entries(PROJECT_READER_VALUE_WEIGHTS)
    .reduce((sum, [key, weight]) => sum + clamp(result[key], 0, 10) * weight / 10, 0);
  const score = clamp(weighted - clamp(result.installationFriction, 0, 10) - clamp(result.agentPenalty, 0, 25), 0, 100);
  return {
    ...result,
    projectReaderValue: Number(score.toFixed(1)),
    scoreParts: {
      dailyFit: Number((clamp(result.dailyFit, 0, 10) * 2.8).toFixed(1)),
      quickStart: Number((clamp(result.quickStart, 0, 10) * 2.2).toFixed(1)),
      outcomeClarity: Number((clamp(result.outcomeClarity, 0, 10) * 2.5).toFixed(1)),
      reusability: Number(clamp(result.reusability, 0, 10).toFixed(1)),
      novelty: Number((clamp(result.novelty, 0, 10) * 0.5).toFixed(1)),
      evidenceQuality: Number(clamp(result.evidenceQuality, 0, 10).toFixed(1)),
      installationFriction: Number(clamp(result.installationFriction, 0, 10).toFixed(1)),
      agentPenalty: Number(clamp(result.agentPenalty, 0, 25).toFixed(1)),
    },
  };
}

export function attachProjectReaderValues(ranking = [], results = []) {
  const byEvent = new Map(results.map((result) => [String(result.eventId), result]));
  return ranking.map((item) => {
    const value = byEvent.get(String(item?.eventId || ''));
    if (!value || !item?.repositoryProject) return item;
    return { ...item, repositoryMeta: { ...(item.repositoryMeta || {}), ...value }, projectReaderValue: value.projectReaderValue,
      projectReaderValueReason: value.whyRead, projectReaderValueLimitations: value.limitations };
  });
}

export function applyProjectReaderValuesToHeatRanking(eventHeatRanking = {}, results = []) {
  const byEvent = new Map(results.map((result) => [String(result.eventId), result]));
  const key = list(eventHeatRanking?.rankings?.github_project?.items).length ? 'github_project' : 'repository_projects';
  const board = list(eventHeatRanking?.rankings?.[key]?.items).map((item) => {
    const value = byEvent.get(String(item?.eventId || item?.event_id || ''));
    if (!value) return { ...item, projectRankScore: finite(item?.scoreValue, 0) };
    const baseProjectReaderValue = finite(value.projectReaderValue);
    const platformImpact = clamp(item?.platformImpact, 0, 10);
    const scoreValue = item?.platformImpactAvailable
      ? Number(clamp(baseProjectReaderValue * 0.9 + platformImpact, 0, 100).toFixed(1))
      : baseProjectReaderValue;
    return {
      ...item,
      projectDiscoveryScore: finite(item?.scoreValue, 0),
      baseProjectDiscoveryScore: finite(item?.scoreParts?.baseScoreValue ?? item?.scoreValue, 0),
      projectReaderValue: value.projectReaderValue,
      projectReaderValueScoreParts: value.scoreParts,
      projectReaderValueReason: value.whyRead,
      projectReaderValueLimitations: value.limitations,
      scoreValue,
      eventValue: scoreValue,
      t: scoreValue,
      scoreModel: item?.platformImpactAvailable ? 'projectReaderValue+platformImpact-v1' : 'projectReaderValue-v1',
      scoreParts: { ...(value.scoreParts || {}), baseScoreValue: baseProjectReaderValue, platformImpact, scoreValue },
      projectRankScore: scoreValue,
    };
  }).sort((left, right) => right.projectRankScore - left.projectRankScore
    || finite(right.projectDiscoveryScore, 0) - finite(left.projectDiscoveryScore, 0)
    || String(left.eventId || '').localeCompare(String(right.eventId || '')));
  const previousRanks = new Map(board.map((item) => [String(item.eventId || item.event_id || ''), item.previousRank]));
  const rankedBoard = board.map((item, index) => {
    const previousRank = Number.isFinite(Number(previousRanks.get(String(item.eventId || item.event_id || ''))))
      ? Number(previousRanks.get(String(item.eventId || item.event_id || ''))) : null;
    return { ...item, rank: index + 1, boardRank: index + 1, rankScope: key, previousRank,
      rankDelta: previousRank == null ? null : previousRank - (index + 1) };
  });
  return {
    ...eventHeatRanking,
    rankings: {
      ...(eventHeatRanking.rankings || {}),
      [key]: {
        ...(eventHeatRanking.rankings?.[key] || {}),
        materialType: 'repository',
        scoreModel: 'projectReaderValue-v1',
        scoreComparable: false,
        items: rankedBoard,
      },
    },
  };
}
