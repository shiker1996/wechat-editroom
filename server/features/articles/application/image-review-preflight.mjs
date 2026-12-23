import { evaluateTypesetEligibility } from './typeset-eligibility.mjs';

// 工作台可在配图前自动复审，审核未通过时仍需编辑处理。
export async function reviewBeforeImagePlanning({ autoReview, eligibilityInput, review, onProgress = () => {},
  evaluate = evaluateTypesetEligibility }) {
  if (!autoReview) return;
  let result = evaluate({ ...eligibilityInput, persistLint: false });
  if (result.eligible) return;
  if (['REVIEW_REQUIRED', 'REVIEW_HASH_MISMATCH'].includes(result.failure?.reasonCode)) {
    onProgress('配图前检查：正在自动审核当前终稿');
    await review();
    result = evaluate({ ...eligibilityInput, persistLint: false });
    if (result.eligible) {
      onProgress('终稿审核通过，继续自动配图');
      return;
    }
  }
  const failure = result.failure;
  throw Object.assign(new Error(failure?.message || '终稿检查未通过'), { code: failure?.reasonCode, failure });
}
