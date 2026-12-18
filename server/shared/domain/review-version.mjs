export function assertReviewVersion(current, expected) {
  if (current && ['id', 'content', 'title', 'file_path', 'review_state', 'updated_at']
    .every(key => current[key] === expected[key])) return;
  throw Object.assign(new Error('审核期间文稿已变更，旧审核结果已失效，请对最新文稿重新审核。'), {
    code: 'REVIEW_DOCUMENT_CHANGED',
    failure: { reasonCode: 'REVIEW_DOCUMENT_CHANGED', stage: 'article-review',
      documentId: expected.id, retryable: true, nextAction: 'rerun_job' },
  });
}
