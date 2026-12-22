import { createHash } from 'node:crypto';
import { clearImagePlan } from './image-workflow.mjs';

const hash = text => createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');

// Only server-generated image-plan metadata may carry an existing review forward.
export function imagePlanReviewState(document, original, planned) {
  const reset = { status: 'needs_review', reviewState: 'unverified' };
  if (!document || document.status !== 'finalized' || !['passed', 'confirmed'].includes(document.review_state)
    || document.content !== original || document.reviewed_content_hash !== hash(original)
    || clearImagePlan(original) !== clearImagePlan(planned)) return reset;
  let acknowledgement = null;
  if (document.review_state === 'confirmed') {
    try { acknowledgement = JSON.parse(document.review_acknowledgement_json || '{}'); } catch { return reset; }
    if (acknowledgement.contentHash !== hash(original)) return reset;
    acknowledgement = { ...acknowledgement, contentHash: hash(planned), imagePlanPreviousContentHash: hash(original) };
  }
  return { status: 'finalized', reviewState: document.review_state, reviewedContentHash: hash(planned),
    reviewedAt: document.reviewed_at, reviewAcknowledgement: acknowledgement, expectedDocument: document };
}
