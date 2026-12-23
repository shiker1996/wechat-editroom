export function persistSocialExpressions({ store, batchId, candidates, routes, recommendations = new Map() }) {
  // Remove only generated, unselected social tracks from previous runs.
  store.saveSocialPreselection(batchId, []);
  const results = [];
  for (const item of candidates) {
    const route = routes.get(item.candidate_id);
    const recommendation = recommendations.get(item.candidate_id) || null;
    if (!route || route.format === 'article') continue;
    const tool = route.format === 'tool_cards';
    const ids = tool ? [route.repositoryHotspotId] : (item.articles || []).map(article => article.hotspot_id);
    const hotspotIds = [...new Set(ids.filter(Boolean).map(Number))];
    if (!hotspotIds.length) continue;
    const role = tool ? 'AI 工具图文预选' : 'AI 事件图文预选';
    const mode = tool ? 'wechat-tool-cards' : 'wechat-event-cards';
    const candidate = store.createCompositeCandidate(batchId, hotspotIds, {
      title: item.title, poolRole: role, tracks: ['social_cards'], dimension: 'event',
      editorialMode: 'research', matchTitle: true,
    });
    if (!candidate) continue;
    const track = candidate.tracks?.find(entry => entry.track === 'social_cards');
    if (['locked', 'drafting', 'review', 'preview', 'published'].includes(track?.status)) continue;
    store.updateCandidate(candidate.id, {
      material_type: tool ? 'repository' : 'event', content_class: tool ? 'github_project' : 'news_event',
      content_route: 'social_only', article_eligible: 0, angle: item.angle || '',
      thesis: item.thesis || '', editorial_category: item.editorialCategory || item.category || '',
      classification_reason: [route.reason, item.topic_candidate?.mainline, item.topic_candidate?.intent_reason].filter(Boolean).join('；'),
    });
    store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'pooled', pool_role: role, output_mode: mode,
      score: recommendation?.score ?? null });
    const scoring = recommendation?.scoring || item.scoring;
    if (scoring?.version === 'creative-v1' && scoring.parts) {
      store.saveSocialScore(candidate.id, {
        scoreModel: 'creative-v1', version: scoring.version,
        dimensions: scoring.parts, weights: scoring.weights || {},
        ...scoring.parts,
        finalScore: Number.isFinite(Number(scoring.score)) ? Number(scoring.score) : Number(recommendation?.score ?? 0),
        recommendation: recommendation?.recommended === true ? 'recommended' : 'not_recommended',
      });
    }
    const editorial = store.getCardEditorial(candidate.id);
    if (!editorial?.status || editorial.status === 'DISCUSS') {
      store.saveCardEditorial(candidate.id, { ...editorial, output_mode: mode, status: 'DISCUSS' });
    }
    results.push({ candidateId: candidate.id, title: item.title, format: route.format, reason: route.reason, hotspotIds });
  }
  return results;
}
