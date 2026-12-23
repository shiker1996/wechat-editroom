const list = (value) => Array.isArray(value) ? value : [];
const text = (value, limit = 300) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
const githubRoot = (value) => {
  try {
    const url = new URL(String(value || ''));
    const parts = url.pathname.split('/').filter(Boolean);
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com' && parts.length === 2 ? `${parts[0]}/${parts[1]}`.toLowerCase() : '';
  } catch { return ''; }
};

function toolCardDimensions(repository) {
  const ready = repository.evidenceStatus === 'ready';
  const hasCapabilities = list(repository.coreCapabilities).length > 0;
  const hasInstallation = list(repository.installation).length > 0;
  return {
    reader_value: 70,
    evidence: ready ? (repository.latestRelease?.version ? 85 : 78) : 60,
    account_fit: 75,
    practical_use: hasCapabilities ? 72 : 60,
    usability: hasInstallation ? 72 : 60,
  };
}

// A verified repository deserves its own practical tool angle even when the
// model chooses an article or a comparison event-card for the same event. This
// supplements, never replaces, those editorial angles.
export function supplementRepositoryToolCandidates({ topicCandidates = [], events = [] } = {}) {
  const candidates = list(topicCandidates);
  const coveredEvents = new Set(candidates
    .filter((candidate) => candidate.topic_candidate?.expression_format === 'tool_cards')
    .flatMap((candidate) => list(candidate.event_ids).map(String)));
  const added = [];
  const decisions = [];
  const seenEvents = new Set();
  for (const event of events) {
    const eventId = String(event?.event_id || event?.eventId || '');
    if (!eventId || seenEvents.has(eventId) || coveredEvents.has(eventId)) continue;
    const repository = event.repositoryMeta || event.repository_meta || null;
    if (!repository || repository.evidenceStatus !== 'ready') continue;
    if (!/^[\w.-]+\/[\w.-]+$/.test(String(repository.repository || ''))) continue;
    const singleEventCandidate = candidates.find((candidate) =>
      String(candidate.candidate_id || '').startsWith('model:')
      && list(candidate.event_ids).length === 1
      && String(candidate.event_ids[0]) === eventId
      && candidate.topic_candidate);
    if (!singleEventCandidate) continue;
    const id = `evidence-tool:${eventId}`;
    if (candidates.some((candidate) => candidate.candidate_id === id)) continue;
    const candidate = structuredClone(singleEventCandidate);
    const topic = candidate.topic_candidate;
    const displayName = text(repository.repository, 120);
    const repositoryUrl = String(repository.sourceUrl || '').trim()
      || list(candidate.articles).find((article) => githubRoot(article?.url) === text(repository.repository, 120).toLowerCase())?.url
      || '';
    if (!githubRoot(repositoryUrl)) continue;
    const version = text(repository.latestRelease?.version, 60);
    const title = `${displayName}${version ? ` ${version}` : ''}：能力、上手与限制`;
    const license = text(repository.license?.type || repository.license, 60) || '许可证未确认';
    const description = text(repository.description, 400) || '仓库 README 与元数据已补证';
    const angle = `从已核验的 README、Release 与许可证出发，梳理 ${displayName} 能做什么、怎么开始、有哪些限制。`;
    const thesis = `${description} 当前 Release：${version || '未标注'}；许可证：${license}。`;
    const reason = '统一证据补证已取得可核验的 README、许可证与 Release；系统为已核验仓库保留一条工具图文角度，不替代同事件的文章或事件图文角度。';
    const dimensions = toolCardDimensions(repository);
    const valueReason = '由统一证据快照生成的候选预排：README/仓库元数据已补证，分数仅用于候选排序，不代表独立实测或编辑终审。';
    Object.assign(candidate, {
      candidate_id: id, title, angle, thesis, repositoryMeta: repository,
      articles: list(candidate.articles).some((article) => githubRoot(article.url) === githubRoot(repositoryUrl))
        ? candidate.articles
        : [...list(candidate.articles), { hotspot_id: event.representativeHotspotId || candidate.hotspotId, title: displayName, url: repositoryUrl }],
    });
    Object.assign(topic, {
      candidate_id: id, title, angle, thesis, expression_format: 'tool_cards', format_reason: reason,
      repository_url: repositoryUrl, value_dimensions: dimensions, value_reason: valueReason,
      expression_decision_status: 'decided', decision_source: 'evidence_policy',
    });
    candidates.push(candidate);
    added.push(candidate);
    decisions.push({
      candidate_id: id, expression_format: 'tool_cards', format_reason: reason,
      repository_url: repositoryUrl, value_dimensions: dimensions, value_reason: valueReason,
      source: 'evidence_policy',
    });
    seenEvents.add(eventId);
  }
  return { candidates: added, decisions };
}
