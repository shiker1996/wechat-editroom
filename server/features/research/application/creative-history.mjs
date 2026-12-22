import { buildSocialContentFeedbackSnapshot } from '../../content-feedback/application/social-content-feedback-service.mjs';

const clean = (value, limit = 500) => String(value ?? '').trim().slice(0, limit);
const list = value => Array.isArray(value) ? value : [];

// Historical performance is contextual evidence, never evidence for a new event.
export function creativeHistory(store) {
  const content = store?.listCalendarContent?.({ limit: 60 }) || [];
  const feedback = store?.getLatestContentFeedbackSnapshot?.();
  const project = store?.getLatestAppliedGithubProjectFeedbackSnapshot?.();
  const matches = (store?.listWechatArticleMetricMatches?.({ limit: 1000 }) || []).filter(row =>
    ['confirmed', 'auto_confirmed'].includes(row.status) && (row.content_type === 'social' || row.artifact_type === '图文发布文案'));
  const social = matches.length ? buildSocialContentFeedbackSnapshot(matches) : null;
  return {
    recent_content: content.filter(row => ['article', 'social_cards'].includes(row.content_type)).slice(0, 30)
      .map(row => ({ title: clean(row.title, 180), date: clean(row.batch_date || row.updated_at, 30), format: row.content_type })),
    feedback: feedback ? { id: feedback.id, confidence: feedback.confidence, sample_count: feedback.linked_article_count,
      topic_signals: list(feedback.topic_signals).slice(0, 8), recommendations: list(feedback.recommendations).slice(0, 8) } : null,
    social_feedback: social ? { confidence: social.confidence, sample_count: social.linked_social_count,
      topic_signals: list(social.topic_signals).slice(0, 8), recommendations: list(social.recommendations).slice(0, 8) } : null,
    project_feedback: project ? { id: project.id, confidence: project.confidence, sample_count: project.sample_count,
      adjustments: project.adjustments || {} } : null,
  };
}
