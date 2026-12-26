import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { reviewSocialCardPage, pageReviewFindings } from '../server/features/social-cards/application/social-card-human-review.mjs';
import { auditSocialCardHtmlFit } from '../server/features/social-cards/application/social-card-visual-audit.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-review-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(name,value)=>fs.writeFileSync(path.join(dir,name),typeof value==='string'?value:JSON.stringify(value));
  write('ai-beautified.html','<html></html>');
  write('copy.txt','发布文案 #话题一 #话题二 #话题三');
  write('ai-beautify-report.json',{status:'delivery-blocked',pageCount:1});
  write('ai-beautified-delivery-gate.json',{status:'blocked',registered:false,checks:{
    html:{valid:true,pageCount:1},visualAudit:{complete:true,blockingIssues:[{page:1,code:'TEST'}]}
  }});
  fs.mkdirSync(path.join(dir,'ai-beautified-output'));
  const image=new PNG({width:1125,height:2001});
  image.data.fill(255);
  image.data[0]=0;
  fs.writeFileSync(path.join(dir,'ai-beautified-output','page-01.png'),PNG.sync.write(image));
  return dir;
}

test('人工通过保留原始视觉问题并登记交付',async t=>{
  const dir=fixture(t);
  const result=await reviewSocialCardPage({dir,action:'approve'});
  assert.equal(result.status,'passed');
  const gate=JSON.parse(fs.readFileSync(path.join(dir,'ai-beautified-delivery-gate.json')));
  assert.equal(gate.registered,true);
  assert.equal(gate.manualApproval.issues[0].code,'TEST');
  assert.equal(gate.checks.visualAudit.blockingIssues.length,1);
});

test('缺失截图和无效页码不能绕过门禁',async t=>{
  const dir=fixture(t);
  await assert.rejects(reviewSocialCardPage({dir,action:'repair',page:2}),/页码/);
  fs.unlinkSync(path.join(dir,'ai-beautified-output','page-01.png'));
  await assert.rejects(reviewSocialCardPage({dir,action:'approve'}),/截图/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'ai-beautified-delivery-gate.json'))).status,'blocked');
});

test('单页修复通过浏览器复测后更新目标页',async t=>{
  const dir=fixture(t);
  const file=name=>path.join(dir,name);
  const html='<style>.page{width:375px;height:667px;overflow:hidden;background:#fff;color:#111}'
    +'.page-inner{display:flex;flex-direction:column;height:100%}.page-body{display:flex;flex:1;flex-direction:column;justify-content:center}</style>'
    +'<!-- CARD-PAGE:1:START --><section class="page" data-page="1" data-page-role="content"><div class="page-inner">'
    +'<div class="page-body"><div class="page-content-stack"><p style="margin:0;width:180px;font-size:14px;color:#777;background:#fff">边界说明文字</p></div></div>'
    +'</div></section><!-- CARD-PAGE:1:END -->';
  fs.writeFileSync(file('ai-beautified.html'),html);
  fs.writeFileSync(file('card-plan.json'),JSON.stringify({pages:[{role:'content',title:'边界说明文字'}]}));
  const audit=await auditSocialCardHtmlFit({htmlPath:file('ai-beautified.html')});
  audit.complete=true;
  assert.ok(audit.blockingIssues.some(i=>i.code==='TEXT_CONTRAST_LOW'));
  const gate=JSON.parse(fs.readFileSync(file('ai-beautified-delivery-gate.json')));
  gate.checks.visualAudit=audit;
  fs.writeFileSync(file('ai-beautified-delivery-gate.json'),JSON.stringify(gate));
  const result=await reviewSocialCardPage({dir,action:'repair',page:1});
  assert.equal(result.status,'passed');
  assert.notEqual(fs.readFileSync(file('ai-beautified.html'),'utf8'),html);
  assert.equal(JSON.parse(fs.readFileSync(file('ai-beautified-delivery-gate.json'))).pageRepairs[0].page,1);
});

test('单页 AI 修复携带该页审稿建议并复测',async t=>{
  const dir=fixture(t);
  const file=name=>path.join(dir,name);
  const html='<style>.page{width:375px;height:667px;overflow:hidden;background:#fff;color:#111}'
    +'.page-inner{display:flex;flex-direction:column;height:100%}.page-body{display:flex;flex:1;flex-direction:column;justify-content:center}</style>'
    +'<!-- CARD-PAGE:1:START --><section class="page" data-page="1" data-page-role="content"><div class="page-inner">'
    +'<div class="page-body"><div class="page-content-stack"><p style="margin:0;width:180px;font-size:14px;color:#777;background:#fff">边界说明文字</p></div></div>'
    +'</div></section><!-- CARD-PAGE:1:END -->';
  fs.writeFileSync(file('ai-beautified.html'),html);
  fs.writeFileSync(file('card-plan.json'),JSON.stringify({pages:[{role:'content',title:'边界说明文字'}]}));
  const audit=await auditSocialCardHtmlFit({htmlPath:file('ai-beautified.html')});
  audit.complete=true;
  audit.modelReview={findings:[{page:1,code:'AI_VISUAL_REVIEW',message:'提高正文对比度',repair:'readability'},{page:2,message:'其他页'}]};
  const gate=JSON.parse(fs.readFileSync(file('ai-beautified-delivery-gate.json')));
  gate.checks.visualAudit=audit;
  fs.writeFileSync(file('ai-beautified-delivery-gate.json'),JSON.stringify(gate));
  assert.equal(pageReviewFindings(audit.modelReview,1).length,1);
  let calls=0;
  const gateway={complete:async ({messages})=>{
    calls++;
    const input=JSON.parse(messages[1].content).pages[0];
    assert.equal(input.reviewSuggestions[0].message,'提高正文对比度');
    return {content:JSON.stringify({pages:[{page:1,html:input.html.replace('color:#777','color:#111')}]})};
  }};
  const result=await reviewSocialCardPage({dir,action:'repair',page:1,gateway});
  assert.equal(calls,1);
  assert.equal(result.status,'passed');
  assert.equal(JSON.parse(fs.readFileSync(file('ai-beautified-delivery-gate.json'))).pageRepairs[0].reviewSuggestionsApplied,true);
});
