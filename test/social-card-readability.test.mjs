import { blockingVisualIssues } from '../server/features/social-cards/application/social-card-beautify.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { editorialPlan, visualBrief } from '../server/features/social-cards/application/social-visual-editorial.mjs';
import { renderStoryboardBlock } from '../server/features/social-cards/rendering/storyboard-html-content.mjs';
import { auditSocialCardHtmlFit } from '../server/features/social-cards/application/social-card-visual-audit.mjs';

test('reading plan assigns media once and shares zero-based interval semantics',()=>{
  const stats = {type:'stats',items:[{label:'甲',num:'0人'},{label:'乙',num:'2–4人'}]};
  const page = {title:'Editor',content_blocks:[stats]};
  const plan = editorialPlan([page,page,page],'![Editor](assets/editor.png) ![shield](https://img.shields.io/badge)');
  assert.equal(plan[0].assetCandidate.ref,'assets/editor.png');
  assert.equal(plan[1].assetCandidate,undefined);
  assert.deepEqual(plan[0].components[0].percentRanges,[[0,0],[50,100]]);
  assert.deepEqual(plan.map(p=>p.density),['低','中','低']);
  assert.equal(visualBrief.covers.length,8);
  assert.match(renderStoryboardBlock(stats),/var\(--accent\) 50%/);
  stats.items[1].num='4元';
  assert.doesNotMatch(renderStoryboardBlock(stats),/linear-gradient/);
});

test('Chromium detects overridden SVG fill, preserves readable text and reports repeated images',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-contrast-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const htmlPath=path.join(dir,'draft.html');
  const pages=[1,2].map(n=>`<section class="page" data-page="${n}"><div class="page-inner">
    <svg width="220" height="60"><rect width="220" height="60" fill="#315e66"/>
    <text x="15" y="30" fill="white" ${n===2?'style="fill:white"':''}>投影输出</text></svg>
    <span style="font-size:11px">说明</span>
    <img width="100" height="80" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
  </div></section>`).join('');
  fs.writeFileSync(htmlPath,`<style>.page{background:#fff;height:667px;width:375px;overflow:hidden}.page-inner{display:flex;flex-direction:column}svg text{fill:#163e48;font-size:15px}</style>${pages}`);
  const report=await auditSocialCardHtmlFit({htmlPath,includeContactSheet:true});
  assert.ok(report.previewImageBase64);
  const issues=report.issues.filter(i=>i.code==='TEXT_CONTRAST_LOW');
  assert.equal(issues.length,1);
  assert.equal(issues[0].page,1);
  assert.equal(issues[0].ratio,1.61);
  assert.ok(report.advisories.some(a=>a.code==='SMALL_TEXT'));
  assert.ok(report.advisories.some(a=>a.code==='REUSED_IMAGE' && a.page===2));
});

test('diagnostic PNGs remain blocked for unresolved reading failures only',()=>{
  const problems=['CONTENT_OVERFLOW','TEXT_CONTRAST_LOW','DECORATION_PLACEMENT_MISMATCH','CONTENT_NOT_CENTERED'].map(code=>({code}));
  assert.deepEqual(blockingVisualIssues(problems),problems.slice(0,2));
});

test('blocked visual drafts stay out of delivery listing and ZIP',async t=>{
  const {handleSocialCardRoutes} = await import('../server/platform/http/routes/social-card-routes.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'social-delivery-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const names=['ai-beautified-output/01.png','ai-beautified.html','copy.txt'];
  fs.mkdirSync(path.join(dir,'ai-beautified-output'));
  const files=names.map(name=>({name,path:path.join(dir,name)}));
  for (const file of files) fs.writeFileSync(file.path,'demo');
  const gate=path.join(dir,'ai-beautified-delivery-gate.json');
  fs.writeFileSync(gate,JSON.stringify({status:'blocked'}));
  const pathname='/api/candidates/1/social-cards';
  const ctx={pathname,path,fs,request:{method:'GET'},response:{writeHead(){},end(){}},
    store:{getCandidate:()=>({id:1,candidate_id:'test'}),getBatch:()=>({})},
    socialCardFiles:()=>({dir,files}),socialChannelMode:()=> 'wechat',json:(_,status,data)=>data};
  assert.equal((await handleSocialCardRoutes(ctx)).ready,false);
  let bundled;
  await handleSocialCardRoutes({...ctx,pathname:pathname+'/download',createZip:entries=>{
    bundled=entries.map(e=>e.name);return Buffer.from('zip');
  }});
  assert.deepEqual(bundled,['copy.txt']);
  fs.writeFileSync(gate,JSON.stringify({status:'passed'}));
  assert.equal((await handleSocialCardRoutes(ctx)).ready,true);
});
