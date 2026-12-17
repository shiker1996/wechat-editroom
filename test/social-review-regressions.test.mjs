import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { scopedRepairPages, visualAuditInstruction } from '../server/platform/agent/ai-visual-document-agent.mjs';
import { invalidateSocialVisualDelivery, recordPageAudit } from '../server/features/social-cards/application/social-card-beautify.mjs';
import { handleSocialCardRoutes } from '../server/platform/http/routes/social-card-routes.mjs';
import { selectDesign } from '../server/features/articles/application/infographic-design.mjs';

test('contrast failures allow scoped repair and exhausted pages advance',()=>{
  const report={scopePage:1,groupAuditPassed:true,pageCount:2,issues:[{code:'TEXT_CONTRAST_LOW',page:1}],repairAttempts:2};
  assert.deepEqual(scopedRepairPages(report),[1]);
  assert.match(visualAuditInstruction('audit',report),/replace-page/);
  assert.deepEqual(scopedRepairPages({...report,issues:[...report.issues,{code:'DOCUMENT_STRUCTURE_INVALID'}]}),[]);
  const exhausted={...report,repairAttempts:3,exhaustedPages:[1]};
  assert.match(visualAuditInstruction('audit',exhausted),/第 2 页/);
});

test('new run invalidates old registered files and blocks direct access',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'visual-review-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'ai-beautified-output'));
  const names=['ai-beautified.html','ai-beautified-output/01.png'];
  for (const name of names) fs.writeFileSync(path.join(dir,name),'old');
  const artifacts=[];
  invalidateSocialVisualDelivery({workdir:dir,store:{upsertArtifact:a=>artifacts.push(a)},batchId:1,candidateId:2});
  assert.deepEqual(artifacts.map(a=>a.status),['invalidated','invalidated']);
  for (const name of names) {
    const ctx={path,fs,pathname:'/api/candidates/2/social-cards/files/'+encodeURIComponent(name),
      request:{method:'GET'},response:{},store:{getCandidate:()=>({batch_id:1}),getBatch:()=>({})},
      socialCardFiles:()=>({dir}),isInsideRoots:()=>true,json:(_,status)=>status};
    assert.equal(await handleSocialCardRoutes(ctx),409);
  }
});

test('saved design is reusable and stale signatures fall back',()=>{
  const spec={kind:'datacard',items:[{label:'甲',value:'10人'},{label:'乙',value:'20人'}]};
  const design=selectDesign(spec,{layout:'versus'});
  assert.deepEqual(selectDesign(spec,design),design);
  assert.notEqual(selectDesign({...spec,title:'更新'},design).signature,design.signature);
});

test('third failed repair exhausts the page and successful repair clears exhaustion',()=>{
  const passed=new Set(),exhausted=new Set();
  for (let attempts=1;attempts<=3;attempts++) {
    recordPageAudit({page:1,valid:false,attempts,limit:3,passed,exhausted});
    assert.equal(exhausted.has(1),attempts===3);
  }
  recordPageAudit({page:1,valid:true,attempts:3,limit:3,passed,exhausted});
  assert.ok(passed.has(1));
  assert.equal(exhausted.size,0);
});
