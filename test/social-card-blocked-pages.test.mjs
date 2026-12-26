import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedSocialPages } from '../public/src/core/social-delivery-view.js';

test('仅标记当前门禁阻断的页，人工通过后清除标记',()=>{
  const gate={status:'blocked',checks:{visualAudit:{
    blockingIssues:[{page:2,message:'对比度不足'},{page:2,message:'对比度不足'},{page:4,message:'事实缺失'},{message:'全组问题'}],
    advisories:[{page:1,message:'排版建议'}]
  }}};
  assert.deepEqual([...blockedSocialPages(gate)],[[2,['对比度不足']],[4,['事实缺失']]]);
  assert.equal(blockedSocialPages({...gate,status:'passed'}).size,0);
});
