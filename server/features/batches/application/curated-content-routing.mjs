import { radarContentKind, repositoryRoot } from '../../../shared/domain/radar-content-routing.mjs';
import { addRepositoryCandidatesForHotspots } from '../../social-cards/index.mjs';

export function seedCuratedContentRoutes({ store, batch }) {
  const groups = new Map();
  for (const hotspot of batch.hotspots || []) {
    let raw = {};
    try { raw = JSON.parse(hotspot.raw_json || '{}'); } catch {}
    const key = String(raw.radarEventId || hotspot.id);
    const group = groups.get(key) || [];
    group.push({ hotspot, raw });
    groups.set(key, group);
  }
  const existing = new Set(store.listCandidates(batch.id, 'social_cards').map(item => Number(item.hotspot_id)));
  let tools = 0, events = 0;
  for (const members of groups.values()) {
    const kind = radarContentKind(members.map(item => item.hotspot));
    const { hotspot, raw } = (kind === 'tool_cards'
      ? members.find(item => repositoryRoot(item.hotspot.url)) : null) || members[0];
    if (kind === 'tool_cards') tools += 1;
    else events += 1;
    if (members.some(item => existing.has(Number(item.hotspot.id)))) continue;
    if (kind === 'tool_cards') {
      const [candidate] = addRepositoryCandidatesForHotspots({ store, batchId: batch.id, hotspotIds: [hotspot.id] });
      if (candidate && raw.radarTopic) store.updateCandidate(candidate.id, {
        angle: raw.radarTopic.angle || '', thesis: raw.radarTopic.thesis || '',
      });
    } else {
      store.addCandidates(batch.id, [hotspot.id], { tracks: ['article', 'social_cards'] });
      const candidate = store.listCandidates(batch.id, 'social_cards').find(item => Number(item.hotspot_id) === Number(hotspot.id));
      if (!candidate) continue;
      store.updateCandidate(candidate.id, { material_type: 'event', content_class: 'news_event',
        angle: raw.radarTopic?.angle || '', thesis: raw.radarTopic?.thesis || '',
        score_status: 'needs_source_data', score_warning: '等待事件研判和事实核验' });
      store.updateCandidateTrack(candidate.id, 'article', { status: 'pooled', pool_role: '雷达事件' });
      store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'pooled', pool_role: '事件图文', output_mode: 'wechat-event-cards' });
      store.saveCardEditorial(candidate.id, { ...store.getCardEditorial(candidate.id), output_mode: 'wechat-event-cards', status: 'DISCUSS' });
    }
  }
  return { tools, events };
}
