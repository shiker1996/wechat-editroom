import crypto from 'node:crypto';
import path from 'node:path';
import { fetchUrlContent } from '../../../platform/integrations/source-fetcher.mjs';
import { inspectRepositoryViaRegistry } from '../../../platform/integrations/repository-inspector.mjs';
import { collectDetails, radarEnrichOptions, sourceKind } from './radar-detail.mjs';
import { readRadarCanonicalMap, radarCatalogId } from './radar-lineage.mjs';

const RADAR_EVIDENCE_VERSION = 'radar-evidence-v1';
const RADAR_EVIDENCE_DEFAULTS = Object.freeze({
  enabled: false,
  autoEventLimit: 12,
  perEventFetchLimit: 2,
  maxConcurrentEvents: 2,
});

const clean = (value, max = 20000) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const list = (value) => Array.isArray(value) ? value : [];
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const nonNegative = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
};
const RESERVED_GITHUB_OWNERS = new Set([
  'about', 'collections', 'enterprise', 'events', 'explore', 'features', 'issues', 'login', 'marketplace',
  'notifications', 'orgs', 'pricing', 'pulls', 'search', 'security', 'settings', 'sponsors', 'topics', 'trending', 'users',
]);

export function radarEvidenceOptions(config = {}) {
  const raw = config?.radarEvidence && typeof config.radarEvidence === 'object' ? config.radarEvidence : {};
  return {
    enabled: raw.enabled === true,
    autoEventLimit: Math.max(0, nonNegative(raw.autoEventLimit, RADAR_EVIDENCE_DEFAULTS.autoEventLimit)),
    perEventFetchLimit: Math.max(0, nonNegative(raw.perEventFetchLimit, RADAR_EVIDENCE_DEFAULTS.perEventFetchLimit)),
    maxConcurrentEvents: Math.max(1, nonNegative(raw.maxConcurrentEvents, RADAR_EVIDENCE_DEFAULTS.maxConcurrentEvents)),
    preferAccountValue: raw.preferAccountValue === true,
  };
}

export function repositoryFromUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length !== 2) return null;
  const owner = segments[0].replace(/\.git$/i, '');
  const name = segments[1].replace(/\.git$/i, '');
  if (!owner || !name || RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  return { owner, name, repository: `${owner}/${name}`, sourceUrl: `https://github.com/${owner}/${name}` };
}

function evidenceSourceTypeForUrl(value) {
  if (repositoryFromUrl(value)) return 'repository';
  try {
    const url = new URL(String(value || ''));
    if (url.hostname.toLowerCase() === 'arxiv.org' && /^\/(abs|pdf)\//.test(url.pathname)) return 'paper';
  } catch {}
  return sourceKind({ url: value, title: '' }) || 'web';
}

function evidenceInputDigest(event, canonicalId = '') {
  return sha256(JSON.stringify({
    version: RADAR_EVIDENCE_VERSION,
    canonicalId: String(canonicalId || ''),
    items: list(event?.items).map((item) => ({
      id: Number(item.id), url: String(item.url || ''), title: clean(item.title, 500), summary: clean(item.summary, 4000),
    })).sort((left, right) => left.id - right.id),
  }));
}

function compactRepositoryFacts(facts, fallbackUrl) {
  const readme = facts?.readme && typeof facts.readme === 'object' ? facts.readme : {};
  const readmeText = clean(readme.markdown, 50000);
  const stars = facts?.stars != null && typeof facts.stars === 'object' ? facts.stars.value : facts?.stars;
  const forks = facts?.forks != null && typeof facts.forks === 'object' ? facts.forks.value : facts?.forks;
  const release = facts?.latestRelease && typeof facts.latestRelease === 'object'
    ? { version: String(facts.latestRelease.version || ''), publishedAt: String(facts.latestRelease.publishedAt || ''), source: String(facts.latestRelease.source || '') }
    : { version: '', publishedAt: '', source: '' };
  return {
    repository: clean(facts?.repository || repositoryFromUrl(fallbackUrl)?.repository || '', 180),
    sourceUrl: clean(facts?.sourceUrl || fallbackUrl, 500),
    description: clean(facts?.description, 1000),
    homepage: clean(facts?.homepage, 500),
    language: clean(facts?.language, 80),
    stars: Number.isFinite(Number(stars)) ? Number(stars) : null,
    forks: Number.isFinite(Number(forks)) ? Number(forks) : null,
    topics: list(facts?.topics).map((item) => clean(item, 80)).filter(Boolean).slice(0, 20),
    license: { type: clean(facts?.license?.type || 'UNKNOWN', 80), source: clean(facts?.license?.source, 500) },
    latestRelease: release,
    installation: list(facts?.installation).map((item) => clean(item, 500)).filter(Boolean).slice(0, 12),
    supportedPlatforms: list(facts?.supportedPlatforms).map((item) => clean(item, 80)).filter(Boolean).slice(0, 12),
    coreCapabilities: list(facts?.coreCapabilities).map((item) => clean(item, 500)).filter(Boolean).slice(0, 15),
    maturity: clean(facts?.maturity || 'unknown', 40),
    warnings: list(facts?.warnings).map((item) => clean(item, 300)).filter(Boolean).slice(0, 12),
    readme: {
      source: clean(readme.source, 500),
      chars: readmeText.length,
      excerpt: readmeText.slice(0, 1800),
    },
  };
}

function repositoryMetaFromRepository(repository) {
  if (!repository) return null;
  return {
    repository: repository.repository,
    sourceUrl: repository.sourceUrl,
    description: repository.description,
    homepage: repository.homepage,
    language: repository.language,
    stars: repository.stars,
    forks: repository.forks,
    topics: repository.topics,
    license: repository.license,
    latestRelease: repository.latestRelease,
    installation: repository.installation,
    supportedPlatforms: repository.supportedPlatforms,
    coreCapabilities: repository.coreCapabilities,
    maturity: repository.maturity,
    warnings: repository.warnings,
  };
}

function buildRadarEvidenceSnapshot({
  eventId = '', canonicalId = '', title = '', items = [], details = [], repositories = [], errors = [], now = Date.now(),
} = {}) {
  const normalizedDetails = details.map((detail) => ({
    itemId: Number(detail.itemId),
    title: clean(detail.title, 300),
    url: clean(detail.url, 800),
    sourceType: clean(detail.sourceType || evidenceSourceTypeForUrl(detail.url), 40),
    // Keep original content in radar_details. The snapshot carries only the
    // normalized metadata needed by cards, scoring and downstream prompts.
    method: clean(detail.method, 80),
    contentChars: Math.max(0, Number(detail.contentChars) || 0),
    checkedAt: Number(detail.checkedAt) || null,
    error: clean(detail.error, 200),
  }));
  const normalizedRepositories = repositories.map(compactRepositoryFacts);
  const expectsRepository = list(items).some((item) => Boolean(repositoryFromUrl(item.url)));
  const hasRepositoryReadme = normalizedRepositories.some((repo) => repo.readme.chars >= 200);
  const hasContent = normalizedDetails.some((detail) => detail.contentChars > 0);
  const gaps = [];
  if (expectsRepository) {
    if (!normalizedRepositories.length) gaps.push({ code: 'repository_metadata_missing', message: '已识别 GitHub 仓库链接，但尚未取得仓库元数据。' });
    for (const repository of normalizedRepositories) {
      if (!repository.readme.chars) gaps.push({ code: 'repository_readme_missing', message: `${repository.repository || '仓库'} 未取得可读 README。` });
    }
    if (!hasContent && !hasRepositoryReadme) gaps.push({ code: 'repository_content_missing', message: '没有取得仓库 README 或可用于核验的正文。' });
  } else if (!hasContent) {
    gaps.push({ code: 'source_content_missing', message: '没有取得可用的原文正文或长摘要。' });
  }
  for (const error of errors) {
    if (!error?.message) continue;
    gaps.push({ code: clean(error.code || 'source_fetch_failed', 80), message: clean(error.message, 300), url: clean(error.url, 500) || undefined });
  }
  for (const detail of normalizedDetails.filter((item) => item.error)) {
    gaps.push({ code: 'source_fetch_failed', message: detail.error, url: detail.url || undefined });
  }
  let status = 'needs_evidence';
  if (expectsRepository) {
    if (hasRepositoryReadme) status = 'ready';
    else if (normalizedRepositories.length || hasContent) status = 'partial';
  } else if (hasContent) status = 'ready';
  const repositoryMeta = repositoryMetaFromRepository(
    normalizedRepositories.find((repo) => repo.readme.chars >= 200) || normalizedRepositories[0] || null,
  );
  const sourceTypes = [...new Set([
    ...normalizedDetails.filter((detail) => detail.contentChars > 0).map((detail) => detail.sourceType),
    ...(normalizedRepositories.length ? ['repository'] : []),
  ])].filter(Boolean);
  const fingerprintsInput = {
    version: RADAR_EVIDENCE_VERSION,
    canonicalId: String(canonicalId),
    title: clean(title, 500),
    items: list(items).map((item) => ({ id: Number(item.id), title: clean(item.title, 500), url: String(item.url || '') })).sort((a, b) => a.id - b.id),
    details: normalizedDetails.map(({ checkedAt, ...rest }) => rest),
    repositories: normalizedRepositories,
  };
  const snapshot = {
    schemaVersion: 1,
    version: RADAR_EVIDENCE_VERSION,
    canonicalId: String(canonicalId),
    eventId: String(eventId),
    title: clean(title, 500),
    generatedAt: new Date(now).toISOString(),
    status,
    sourceTypes,
    repositoryCount: normalizedRepositories.length,
    repositories: normalizedRepositories,
    repositoryMeta,
    details: normalizedDetails,
    gaps,
    fingerprint: sha256(JSON.stringify(fingerprintsInput)),
  };
  return { snapshot, status, fingerprint: snapshot.fingerprint, repositoryMeta, gaps };
}

export function publicEvidenceSummary(snapshot) {
  if (!snapshot) return { status: 'pending', version: RADAR_EVIDENCE_VERSION, sourceTypes: [], repositoryCount: 0, repositories: [], gapCount: 0 };
  return {
    status: snapshot.status,
    version: snapshot.version,
    generatedAt: snapshot.generatedAt,
    fingerprint: snapshot.fingerprint,
    sourceTypes: snapshot.sourceTypes || [],
    repositoryCount: Number(snapshot.repositoryCount) || 0,
    repositories: list(snapshot.repositories).map((repo) => repo.repository).filter(Boolean),
    gapCount: list(snapshot.gaps).length,
    gaps: list(snapshot.gaps).slice(0, 6).map((gap) => ({ code: gap.code, message: gap.message })),
  };
}

export function readRadarEvidenceSnapshot(db, canonicalId) {
  const row = db.prepare('SELECT * FROM radar_evidence_snapshots WHERE canonical_id=?').get(String(canonicalId || ''));
  if (!row) return null;
  try { return JSON.parse(row.snapshot_json || '{}'); } catch { return null; }
}

function resolveCanonical(event, canonical) {
  return String(event?.catalogId || radarCatalogId(canonical, event?.id));
}

export function attachRadarEvidence(db, events = []) {
  if (!events.length) return events;
  const canonical = readRadarCanonicalMap(db);
  const read = db.prepare('SELECT snapshot_json FROM radar_evidence_snapshots WHERE canonical_id=?');
  return events.map((event) => {
    const canonicalId = resolveCanonical(event, canonical);
    let snapshot = null;
    try { snapshot = JSON.parse(read.get(canonicalId)?.snapshot_json || 'null'); } catch {}
    if (!snapshot) return { ...event, catalogId: event.catalogId || canonicalId, evidence: publicEvidenceSummary(null) };
    const meta = snapshot.repositoryMeta || null;
    return {
      ...event,
      catalogId: event.catalogId || canonicalId,
      evidence: publicEvidenceSummary(snapshot),
      repositoryMeta: meta ? { ...(event.repositoryMeta || {}), ...meta } : (event.repositoryMeta || null),
      items: list(event.items).map((item) => (
        meta || event.evidence ? {
          ...item,
          repositoryMeta: item.repositoryMeta ? { ...meta, ...item.repositoryMeta } : meta,
          radarEvidenceStatus: snapshot.status,
        } : item
      )),
    };
  });
}

export function selectRadarEvidenceTargets(events = [], { limit = RADAR_EVIDENCE_DEFAULTS.autoEventLimit, followedIds = [], preferAccountValue = false } = {}) {
  const followed = new Set(followedIds.map(String));
  const hasRepository = (event) => list(event.items).some((item) => Boolean(repositoryFromUrl(item.url)));
  const ranked = [...events].sort((left, right) => {
    if (preferAccountValue) {
      const isFollowed = (event) => Number(followed.has(String(event.id)));
      const priority = (event) => {
        const value = !event.valueStale && event.value && Number.isFinite(Number(event.value.score))
          ? Math.max(0, Math.min(100, Number(event.value.score))) : 0;
        const heat = Math.max(0, Math.min(100, Number(event.score) || 0));
        return value + heat * 0.5 + (hasRepository(event) ? 5 : 0)
          - (event.evidence?.status === 'ready' ? 10 : 0);
      };
      return isFollowed(right) - isFollowed(left) || priority(right) - priority(left)
        || Number(right.time || 0) - Number(left.time || 0);
    }
    const priority = (event) => (followed.has(String(event.id)) ? 10000 : 0)
      + (event.evidence?.status === 'ready' ? 5000 : 0)
      + (hasRepository(event) ? 1000 : 0)
      + Number(event.score || 0);
    return priority(right) - priority(left) || Number(right.time || 0) - Number(left.time || 0);
  });
  const max = Math.max(0, Number(limit) || 0);
  const followedEvents = ranked.filter((event) => followed.has(String(event.id)));
  const picked = new Set(followedEvents.map((event) => String(event.id)));
  for (const event of ranked) {
    if (picked.size >= Math.max(max, followedEvents.length)) break;
    picked.add(String(event.id));
  }
  return ranked.filter((event) => picked.has(String(event.id)));
}

export async function enrichRadarEvidence({
  db, events = [], canonical = null, now = Date.now(), root = process.cwd(), config = {}, options = null,
  fetcher = fetchUrlContent, repositoryInspector = inspectRepositoryViaRegistry, store = null,
  consumerId = 'radar-evidence', fetchSources = true, busy = () => false, force = false,
} = {}) {
  const readCanonical = canonical || readRadarCanonicalMap(db);
  const read = db.prepare('SELECT * FROM radar_evidence_snapshots WHERE canonical_id=?');
  const write = db.prepare(`INSERT INTO radar_evidence_snapshots
    (canonical_id,event_id,input_digest,fingerprint,status,snapshot_json,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(canonical_id) DO UPDATE SET event_id=excluded.event_id,input_digest=excluded.input_digest,
      fingerprint=excluded.fingerprint,status=excluded.status,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at`);
  const limits = options || radarEnrichOptions(config);
  const cooldown = Math.max(0, Number(limits.failureCooldownMs ?? radarEnrichOptions(config).failureCooldownMs) || 0);
  const toolContext = { store, consumerId };
  const readDetails = db.prepare('SELECT item_id,length(content) chars,method,checked,error FROM radar_details WHERE item_id=?');
  const results = [];
  const pending = [...events];
  const worker = async () => {
    while (pending.length) {
      const event = pending.shift();
      const canonicalId = resolveCanonical(event, readCanonical);
      const inputDigest = evidenceInputDigest(event, canonicalId);
      const previous = read.get(canonicalId);
      const recentlyChecked = previous && now - Number(previous.updated_at || 0) < cooldown;
      if (!force && previous?.input_digest === inputDigest && (previous.status === 'ready' || recentlyChecked)) {
        const detail = { eventId: String(event.id), canonicalId, evidenceCached: true, evidenceStatus: previous.status, evidenceFingerprint: previous.fingerprint };
        results.push(detail);
        continue;
      }
      let stats = { attempted: 0, fetched: 0, reused: 0, cached: 0, failed: 0, limited: false };
      if (fetchSources) {
        try {
          stats = await collectDetails({
            db, event, now, root, fetcher, busy, options: limits, sourceFetch: config?.sourceFetch || null,
            toolContext, rssContentMinChars: Number(config?.sourceFetch?.rssContentMinChars) || 800,
          });
        } catch (error) {
          stats = { ...stats, failed: stats.failed + 1, error: clean(error?.message || error, 300) };
        }
      }
      const items = list(event.items);
      const details = items.map((item) => {
        const row = readDetails.get(Number(item.id)) || {};
        return {
          itemId: item.id, title: item.title, url: item.url, sourceType: evidenceSourceTypeForUrl(item.url),
          method: row.method || '', contentChars: Number(row.chars || 0), checkedAt: Number(row.checked || 0),
          error: row.error || '',
        };
      });
      const repositories = [];
      const errors = [];
      const repoUrls = [...new Map(items.map((item) => repositoryFromUrl(item.url)).filter(Boolean).map((repo) => [repo.sourceUrl.toLowerCase(), repo.sourceUrl])).values()];
      for (const sourceUrl of repoUrls) {
        if (typeof repositoryInspector !== 'function') continue;
        try {
          const facts = await repositoryInspector(sourceUrl, {
            workspaceRoot: root, cacheDir: path.join(root, 'data', 'github-cache'),
            toolContext: { ...toolContext, capability: 'cap_content_repository_inspect' },
          });
          if (facts && typeof facts === 'object') repositories.push(facts);
          else errors.push({ code: 'repository_metadata_missing', message: '仓库核验未返回元数据。', url: sourceUrl });
        } catch (error) {
          errors.push({ code: 'repository_inspect_failed', message: clean(error?.message || error, 300), url: sourceUrl });
        }
      }
      const built = buildRadarEvidenceSnapshot({
        eventId: String(event.id), canonicalId, title: event.title,
        items, details, repositories, errors, now,
      });
      db.exec('SAVEPOINT radar_evidence_write');
      try {
        write.run(canonicalId, String(event.id), inputDigest, built.fingerprint, built.status, JSON.stringify(built.snapshot), now);
        db.exec('RELEASE radar_evidence_write');
      } catch (error) {
        db.exec('ROLLBACK TO radar_evidence_write; RELEASE radar_evidence_write');
        throw error;
      }
      results.push({
        eventId: String(event.id), canonicalId, ...stats,
        evidenceStatus: built.status, evidenceFingerprint: built.fingerprint,
        repositories: built.snapshot.repositories.map((repo) => repo.repository).filter(Boolean),
        gaps: built.gaps.map((gap) => gap.code),
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, Number(limits.maxConcurrentEvents) || 1), Math.max(1, events.length)) }, worker));
  const summary = {
    targeted: events.length,
    cached: results.filter((item) => item.evidenceCached).length,
    ready: results.filter((item) => item.evidenceStatus === 'ready').length,
    partial: results.filter((item) => item.evidenceStatus === 'partial').length,
    needsEvidence: results.filter((item) => item.evidenceStatus === 'needs_evidence').length,
    fetched: results.reduce((sum, item) => sum + Number(item.fetched || 0), 0),
    failed: results.reduce((sum, item) => sum + Number(item.failed || 0), 0),
  };
  return { results, summary };
}
