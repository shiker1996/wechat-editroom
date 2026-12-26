import test from 'node:test';
import assert from 'node:assert/strict';
import { canPreviewRepairedSocialCards } from '../server/features/social-cards/application/social-card-beautify.mjs';
import { compactVisualDirection } from '../server/features/social-cards/application/social-card-design-scheme.mjs';

test('完整渲染的修复结果可预览，缺失产物不能预览',()=>{
  const input={enabled:true,deliveryValid:false,htmlValid:true,copyValid:true,screenshotsValid:true,auditComplete:true,imageCount:5,pageCount:5};
  assert.equal(canPreviewRepairedSocialCards(input),true);
  for(const key of ['htmlValid','copyValid','screenshotsValid','auditComplete']) {
    assert.equal(canPreviewRepairedSocialCards({...input,[key]:false}),false);
  }
  assert.equal(canPreviewRepairedSocialCards({...input,imageCount:4}),false);
  assert.equal(canPreviewRepairedSocialCards({...input,deliveryValid:true}),false);
});

test('仅压缩过长视觉描述',()=>{
  assert.equal(compactVisualDirection('短描述'),'短描述');
  assert.ok(compactVisualDirection('视觉方向，'.repeat(80)).length<=220);
});
