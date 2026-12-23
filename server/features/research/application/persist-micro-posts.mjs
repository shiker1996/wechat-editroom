export function persistMicroPosts({ store, batchId, candidates, routes, recommendations }) {
  // Recompute generated, untouched selections while preserving edited drafts.
  store.db.prepare(`DELETE FROM candidate_tracks WHERE track='micro_post' AND status='pooled'
    AND pool_role='AI 贴文预选' AND candidate_row_id IN (SELECT id FROM candidates WHERE batch_id=?)
    AND candidate_row_id NOT IN (SELECT candidate_row_id FROM micro_posts)`).run(batchId);
  const results = [];
  for (const item of candidates) {
    const route = routes.get(item.candidate_id), recommendation = recommendations.get(item.candidate_id);
    if (route?.format !== 'micro_post' || !recommendation?.recommended || Number(recommendation.scoring?.parts?.evidence || 0) < 60) continue;
    const ids = [...new Set((item.articles || []).map(article => Number(article.hotspot_id)).filter(Boolean))];
    if (!ids.length) continue;
    const candidate = store.createCompositeCandidate(batchId, ids, {
      title: item.title, poolRole: 'AI 贴文预选', tracks: ['micro_post'],
      dimension: 'event', editorialMode: 'research', matchTitle: true,
    });
    if (!candidate) continue;
    const track = candidate.tracks?.find(entry => entry.track === 'micro_post');
    if (track && !['pooled','removed'].includes(track.status)) continue;
    if (!candidate.angle) store.updateCandidate(candidate.id, { angle: item.angle || item.topic_candidate?.angle || '', thesis: item.thesis || item.topic_candidate?.thesis || '' });
    store.updateCandidateTrack(candidate.id, 'micro_post', { status: 'pooled', pool_role: 'AI 贴文预选', score: recommendation.score });
    results.push(candidate.id);
  }
  return results;
}
