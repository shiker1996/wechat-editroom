import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewBeforeImagePlanning } from '../server/features/articles/application/image-review-preflight.mjs';

test('已通过时不重复审核', async () => {
  await reviewBeforeImagePlanning({ autoReview:true, evaluate:() => ({ eligible:true }),
    review:() => assert.fail('不应重复审核') });
});

test('审核过期时复审一次并复验', async () => {
  let reviewed = 0;
  await reviewBeforeImagePlanning({ autoReview:true,
    evaluate:() => reviewed ? { eligible:true } : { eligible:false, failure:{ reasonCode:'REVIEW_HASH_MISMATCH' } },
    review:async () => { reviewed++; } });
  assert.equal(reviewed, 1);
});

test('复审未通过时停止，不授予确认', async () => {
  let reviewed = 0;
  await assert.rejects(reviewBeforeImagePlanning({ autoReview:true,
    evaluate:() => ({ eligible:false, failure:{ reasonCode:'REVIEW_REQUIRED', message:'需要确认' } }),
    review:async () => { reviewed++; } }), /需要确认/);
  assert.equal(reviewed, 1);
});

test('正文不同步时直接返回错误，外部默认不触发复审', async () => {
  const evaluate = () => ({ eligible:false, failure:{ reasonCode:'FINAL_CONTENT_OUT_OF_SYNC', message:'请保存' } });
  const review = () => assert.fail('不应审核');
  await assert.rejects(reviewBeforeImagePlanning({ autoReview:true, evaluate, review }), /请保存/);
  await reviewBeforeImagePlanning({ autoReview:false, evaluate, review });
});
