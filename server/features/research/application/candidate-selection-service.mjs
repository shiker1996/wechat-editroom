import { repositoryKey } from '../../../shared/domain/github-repository.mjs';

export class CandidateSelectionService {
  constructor(db, repositories, candidateQueries) {
    this.db = db;
    this.repositories = repositories;
    this.candidateQueries = candidateQueries;
  }

  clearGeneratedArticleCandidates(batchId) {
    const generatedRoles = ['核心8条', '事件深挖', '主体动态', '横向对比', '场合盘点', '黑马2条', '候补3条', '综合选题'];
    const placeholders = generatedRoles.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT c.id
      FROM candidates c JOIN candidate_tracks ct ON ct.candidate_row_id=c.id
      WHERE c.batch_id=? AND ct.track='article'
        AND ct.status IN ('pooled','analyzed','scored')
        AND ct.pool_role IN (${placeholders})`).all(batchId, ...generatedRoles);
    if (!rows.length) return 0;
    this.db.exec('BEGIN');
    try {
      for (const row of rows) {
        const tracks = this.repositories.candidates.listTracks(row.id);
        if (tracks.some((track) => track.track !== 'article')) this.repositories.candidates.removeTrack(row.id, 'article');
        else this.repositories.candidates.delete(row.id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return rows.length;
  }

  saveAnalyzed(batchId, records) {
    for (const item of records) {
      const ids = [...new Set((Array.isArray(item.hotspotIds) && item.hotspotIds.length
        ? item.hotspotIds : [item.hotspotId]).filter((value) => value != null).map(Number))];
      item._hotspotIds = ids;
      item._rowId = null;
      if (ids.length > 1 || (ids.length && item.distinctTopic)) item._rowId = this.repositories.candidates.createComposite(batchId, ids, {
        title: item.title || '', poolRole: item.poolRole || '综合选题', tracks: ['article'], dimension: item.dimension || 'event', editorialMode: 'research', matchTitle: Boolean(item.distinctTopic),
      });
      else if (ids.length === 1) this.repositories.candidates.addFromHotspots(batchId, ids, { editorialMode: 'research' });
    }
    for (const item of records) {
      const row = item._rowId ? { id: item._rowId } : this.db.prepare('SELECT id FROM candidates WHERE batch_id=? AND hotspot_id=?')
        .get(batchId, item._hotspotIds?.[0] ?? item.hotspotId);
      if (!row) continue;
      const current = this.db.prepare(`SELECT c.status, c.content_route, ct.status AS article_track_status
        FROM candidates c LEFT JOIN candidate_tracks ct ON ct.candidate_row_id=c.id AND ct.track='article' WHERE c.id=?`).get(row.id);
      const preserveLockedRoute = ['locked', 'drafting', 'review', 'preview', 'published']
        .includes(String(current?.article_track_status || current?.status || '').trim());
      const candidateUpdate = { pool_role: item.poolRole, risk_level: item.riskLevel,
        angle: item.angle, thesis: item.thesis, dimension: item.dimension || 'event', distribution_lane: item.distributionLane || '推荐池',
        reader_stake: item.readerStake || '', reader_stake_score: item.readerStakeScore, h_score: item.h, b_score: item.b, p_score: item.p,
        research_value: item.researchValue ?? item.j, s_score: item.s, d_score: item.d, competition_penalty: item.competitionPenalty ?? item.c, f_score: item.f, topic_value: item.topicValue ?? item.eventValue, event_value: item.eventValue, article_value: item.a,
        article_route_approved: item.articleRouteApproved ? 1 : 0, content_route: item.contentRoute || 'article', score_status: item.scoreStatus || 'ready', score_warning: item.scoreWarning || '',
        format: item.format || '', material_type: item.materialType || '', historical_type: item.historicalType || '',
        content_class: item.contentClass || item.content_class || 'news_event',
        classification_status: item.classificationStatus || item.classification_status || '',
        classification_confidence: item.classificationConfidence ?? item.classification_confidence,
        classification_reason: item.classificationReason || item.classification_reason || '',
        classification_evidence_json: item.classificationEvidence || item.classification_evidence || [],
        classification_features_json: item.classificationFeatures || item.classification_features || {},
        status: item.scoreStatus === 'needs_source_data' ? 'pooled' : 'analyzed' };
      if (preserveLockedRoute) {
        delete candidateUpdate.article_route_approved;
        delete candidateUpdate.content_route;
        delete candidateUpdate.format;
        delete candidateUpdate.material_type;
        delete candidateUpdate.historical_type;
        delete candidateUpdate.content_class;
        delete candidateUpdate.classification_status;
        delete candidateUpdate.classification_confidence;
        delete candidateUpdate.classification_reason;
        delete candidateUpdate.classification_evidence_json;
        delete candidateUpdate.classification_features_json;
        delete candidateUpdate.status;
      }
      this.repositories.candidates.update(row.id, candidateUpdate);
      if (preserveLockedRoute && current.article_track_status) {
        this.repositories.candidates.updateTrack(row.id, 'article', { status: current.article_track_status });
      }
      const editorial = this.repositories.editorial.getArticle(row.id);
      if (!preserveLockedRoute) {
        this.db.prepare(`UPDATE candidates SET editorial_category=?, article_eligible=?, article_eligibility_reason=?, article_route_approved=?, updated_at=? WHERE id=?`)
          .run(item.editorialCategory || '', item.articleEligible === false ? 0 : 1,
            item.articleEligibilityReason || '', item.articleRouteApproved ? 1 : 0, new Date().toISOString(), row.id);
      }
      if (!editorial.editor_question && item.editorQuestion) this.repositories.editorial.saveArticle(row.id,
        { ...editorial, editor_question: item.editorQuestion, next_action: 'DISCUSS', brief_status: 'DISCUSS' });
    }
    return this.candidateQueries.list(batchId);
  }

  saveSocialPreselection(batchId, records) {
    const selectedCandidateIds = [];
    const completedRepositories = new Set(this.db.prepare(`SELECT h.url,h.raw_json
      FROM artifacts a JOIN candidates c ON c.id=a.candidate_row_id JOIN hotspots h ON h.id=c.hotspot_id
      WHERE a.track='social_cards' AND a.name='my-design.html' AND a.status='ready' AND c.batch_id<>?`).all(batchId)
      .map((row) => repositoryKey(row.url, row.raw_json)).filter(Boolean));
    for (const item of records || []) {
      const hotspot = this.db.prepare('SELECT url,raw_json FROM hotspots WHERE id=? AND batch_id=?').get(item.hotspotId, batchId);
      const repository = repositoryKey(hotspot?.url, hotspot?.raw_json);
      if (repository && completedRepositories.has(repository)) continue;
      this.repositories.candidates.addFromHotspots(batchId, [item.hotspotId], { tracks: ['social_cards'], editorialMode: 'research' });
      const row = this.db.prepare('SELECT id FROM candidates WHERE batch_id=? AND hotspot_id=? ORDER BY id LIMIT 1')
        .get(batchId, item.hotspotId);
      if (!row) continue;
      selectedCandidateIds.push(row.id);
      const currentTrack = this.db.prepare('SELECT status FROM candidate_tracks WHERE candidate_row_id=? AND track=?').get(row.id, 'social_cards');
      const preserveLockedRoute = ['locked', 'drafting', 'review', 'preview', 'published'].includes(String(currentTrack?.status || '').trim());
      if (!preserveLockedRoute) {
        this.db.prepare(`UPDATE candidates SET editorial_category=?,content_class=?,updated_at=? WHERE id=?`)
          .run(item.editorialCategory || '', item.contentClass || item.content_class || (repository ? 'github_project' : 'news_event'), new Date().toISOString(), row.id);
      }
      this.repositories.candidates.addTracks(row.id, ['social_cards'], { status: preserveLockedRoute ? currentTrack.status : 'pooled', score: item.socialScore ?? null,
        pool_role: preserveLockedRoute ? '' : (item.poolRole || 'AI 图文预选'), output_mode: preserveLockedRoute ? '' : (item.outputMode || 'wechat-tool-cards') });
      if (item.socialScoreDetails) this.repositories.socialCandidates.saveScore(row.id, item.socialScoreDetails);
    }
    const placeholders = selectedCandidateIds.map(() => '?').join(',');
    this.db.prepare(`DELETE FROM candidate_tracks WHERE track='social_cards' AND status IN ('pooled','analyzed','scored') AND pool_role LIKE 'AI %图文预选'
      AND candidate_row_id IN (SELECT id FROM candidates WHERE batch_id=?)
      ${selectedCandidateIds.length ? `AND candidate_row_id NOT IN (${placeholders})` : ''}`)
      .run(batchId, ...selectedCandidateIds);
    return this.candidateQueries.list(batchId, 'social_cards');
  }
}
