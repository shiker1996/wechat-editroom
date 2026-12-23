import { fetchUrlContent } from '../../../platform/integrations/source-fetcher.mjs';
import { inspectRepositoryViaRegistry } from '../../../platform/integrations/repository-inspector.mjs';
import { radarEnrichOptions } from './radar-detail.mjs';
import {
  enrichRadarEvidence, publicEvidenceSummary, radarEvidenceOptions, readRadarEvidenceSnapshot,
} from './radar-evidence.mjs';

function parseRaw(value) {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function eventGroupsFromBatch(batch, now) {
  const groups = new Map();
  for (const hotspot of batch?.hotspots || []) {
    const raw = parseRaw(hotspot.raw_json);
    const eventId = String(raw.radarEventId || raw.radarEventCanonicalId || `batch-hotspot:${hotspot.id}`);
    const canonicalId = String(raw.radarEventCanonicalId || raw.radarEventId || eventId);
    let group = groups.get(eventId);
    if (!group) {
      group = {
        id: eventId, catalogId: canonicalId, title: raw.radarEventTitle || hotspot.title || '',
        time: Date.parse(hotspot.published_at || raw.publishedAt || '') || now, items: [], hotspots: [],
      };
      groups.set(eventId, group);
    }
    group.hotspots.push(hotspot);
    const radarItemId = Number.isFinite(Number(raw.id)) ? Number(raw.id) : Number(hotspot.id);
    group.items.push({
      id: radarItemId, title: hotspot.title || raw.title || '', url: hotspot.url || raw.url || null,
      summary: String(raw.summary || '').trim(),
      origins: Array.isArray(raw.radarOrigins) ? raw.radarOrigins : [],
      published: Date.parse(hotspot.published_at || raw.publishedAt || '') || group.time,
      first_seen: Date.parse(raw.publishedAt || hotspot.published_at || '') || group.time,
    });
  }
  return [...groups.values()];
}

// Lazy backfill for records created before the evidence stage existed. It reads
// the already persisted radar members and updates the batch in place, so no
// record recreation or radar catalog re-import is needed.
export async function ensureBatchRadarEvidence({
  store, config = {}, batchId, now = Date.now(), root = config.workspaceRoot || process.cwd(),
  fetcher = fetchUrlContent, repositoryInspector = inspectRepositoryViaRegistry, force = false,
} = {}) {
  const batch = store.getBatch(batchId);
  if (!batch) throw new Error('创作记录不存在');
  const groups = eventGroupsFromBatch(batch, now);
  if (!groups.length) return { targeted: 0, cached: 0, ready: 0, partial: 0, needsEvidence: 0, updated: 0, groups: [] };
  const canonical = new Map(groups.map((event) => [event.id, event.catalogId]));
  const options = radarEvidenceOptions(config);
  const enriched = await enrichRadarEvidence({
    db: store.db, events: groups, canonical, now, root, config,
    options: {
      ...radarEnrichOptions(config), perEventFetchLimit: options.perEventFetchLimit,
      maxConcurrentEvents: options.maxConcurrentEvents,
    },
    store, fetcher, repositoryInspector, consumerId: 'radar-evidence-batch', fetchSources: true, force,
  });
  const update = store.db.prepare('UPDATE hotspots SET raw_json=? WHERE id=? AND batch_id=?');
  let updated = 0;
  for (const group of groups) {
    const snapshot = readRadarEvidenceSnapshot(store.db, group.catalogId);
    if (!snapshot) continue;
    const summary = publicEvidenceSummary(snapshot);
    for (const hotspot of group.hotspots) {
      const raw = parseRaw(hotspot.raw_json);
      raw.radarEvidence = summary;
      raw.radarEventCanonicalId = group.catalogId;
      if (snapshot.repositoryMeta) raw.repositoryMeta = snapshot.repositoryMeta;
      const serialized = JSON.stringify(raw);
      if (serialized !== hotspot.raw_json) {
        update.run(serialized, hotspot.id, batchId);
        updated += 1;
      }
    }
  }
  return { ...enriched.summary, updated, groups: enriched.results };
}
