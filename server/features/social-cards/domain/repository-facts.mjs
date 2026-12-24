const RESERVED_GITHUB_OWNERS = new Set([
  'about', 'collections', 'enterprise', 'events', 'explore', 'features', 'issues', 'login', 'marketplace',
  'notifications', 'orgs', 'pricing', 'pulls', 'search', 'security', 'settings', 'sponsors', 'topics', 'trending', 'users',
]);

export function parseRepositoryRootUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 2) return null;
    const owner = segments[0].replace(/\.git$/i, '');
    const name = segments[1].replace(/\.git$/i, '');
    if (!owner || !name || RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())) return null;
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return null;
    return { owner, repo: name, repository: `${owner}/${name}`, sourceUrl: `https://github.com/${owner}/${name}` };
  } catch {
    return null;
  }
}

function pushMaterialUrls(target, value) {
  if (Array.isArray(value)) {
    for (const item of value) target.push(item);
    return;
  }
  if (typeof value === 'string' && value.trim()) target.push(value);
}

/**
 * A tool-card candidate may aggregate several repositories: they can arrive as
 * hotspot material URLs, as multiple hotspot members, or as fetched materials.
 * Keep only canonical GitHub repository roots, in stable discovery order.
 */
export function candidateRepositoryUrls(candidate = {}) {
  const values = [];
  pushMaterialUrls(values, candidate?.url);
  for (const material of Array.isArray(candidate?.materials) ? candidate.materials : []) {
    pushMaterialUrls(values, material?.final_url);
    pushMaterialUrls(values, material?.url);
  }
  let rootRaw = candidate?.hotspot_raw_json ?? null;
  if (typeof rootRaw === 'string') {
    try { rootRaw = JSON.parse(rootRaw); } catch { rootRaw = null; }
  }
  pushMaterialUrls(values, rootRaw?.materialUrls);
  for (const hotspot of Array.isArray(candidate?.hotspots) ? candidate.hotspots : []) {
    pushMaterialUrls(values, hotspot?.url);
    let raw = hotspot?.raw_json ?? hotspot?.rawJson ?? null;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch { raw = null; }
    }
    pushMaterialUrls(values, raw?.materialUrls);
  }
  for (const item of Array.isArray(candidate?.source_documents) ? candidate.source_documents : []) {
    pushMaterialUrls(values, item?.url);
    pushMaterialUrls(values, item?.source?.url);
    pushMaterialUrls(values, item?.source?.final_url);
  }
  pushMaterialUrls(values, candidate?.source_document?.url);
  pushMaterialUrls(values, candidate?.source_document?.final_url);

  const result = [];
  const seen = new Set();
  for (const value of values) {
    const parsed = parseRepositoryRootUrl(value);
    if (!parsed || seen.has(parsed.sourceUrl)) continue;
    seen.add(parsed.sourceUrl);
    result.push(parsed.sourceUrl);
  }
  return result;
}

export function candidateRepositoryUrl(candidate) {
  return candidateRepositoryUrls(candidate)[0] || '';
}

export function repositoryFactsList(facts) {
  if (!facts || typeof facts !== 'object') return [];
  if (Array.isArray(facts.repositories) && facts.repositories.length) {
    return facts.repositories.filter((item) => item && typeof item === 'object');
  }
  return facts.sourceUrl || facts.repository ? [facts] : [];
}

export function isAggregateRepositoryFacts(facts) {
  return repositoryFactsList(facts).length > 1;
}

/**
 * Store all independently inspected repositories in one fact sheet. The root
 * carries aggregation metadata instead of pretending the first repository is
 * the whole subject; legacy single-repository fact sheets stay unchanged.
 */
export function aggregateRepositoryFacts(facts = []) {
  const repositories = (Array.isArray(facts) ? facts : []).filter((item) => item && typeof item === 'object');
  if (!repositories.length) throw new Error('没有可聚合的仓库事实');
  if (repositories.length === 1) return repositories[0];
  const sourceUrls = repositories.map((item) => String(item.sourceUrl || '').trim()).filter(Boolean);
  const checkedAt = repositories
    .map((item) => item.stars?.checkedAt || item.checkedAt || '')
    .filter(Boolean)
    .sort()
    .at(-1) || '';
  return {
    aggregated: true,
    repository: `${repositories.length} 个仓库聚合`,
    repositoryCount: repositories.length,
    sourceUrl: sourceUrls[0] || '',
    sourceUrls,
    checkedAt,
    verifiedSources: [...new Set(repositories.flatMap((item) => Array.isArray(item.verifiedSources) ? item.verifiedSources : []))],
    warnings: [...new Set(repositories.flatMap((item) => Array.isArray(item.warnings) ? item.warnings : []))],
    repositories,
  };
}

/**
 * Internal storyboard/copy prompts receive only the aggregation view for
 * multi-repository subjects. This avoids the old single-repository root
 * fields (readme, coreCapabilities, installation…) anchoring the model to the
 * first repository. Single-repository payloads remain byte-for-byte as before.
 */
export function repositoryFactsPromptPayload(facts) {
  if (!isAggregateRepositoryFacts(facts)) return facts;
  const repositories = repositoryFactsList(facts);
  return {
    aggregated: true,
    repositoryCount: repositories.length,
    repositories,
  };
}

export function repositoryReadmesMarkdown(facts) {
  const repositories = repositoryFactsList(facts);
  if (!repositories.length) return typeof facts?.readme?.markdown === 'string' ? facts.readme.markdown : '';
  return repositories
    .map((item) => {
      const markdown = String(item?.readme?.markdown || '').trim();
      return markdown ? `# ${item.repository || item.sourceUrl || '仓库'}\n\n${markdown}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}
