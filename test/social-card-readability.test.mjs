import { blockingVisualIssues } from '../server/features/social-cards/application/social-card-beautify.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { editorialPlan, visualBrief } from '../server/features/social-cards/application/social-visual-editorial.mjs';
import { renderStoryboardBlock } from '../server/features/social-cards/rendering/storyboard-html-content.mjs';
import { auditSocialCardHtmlFit } from '../server/features/social-cards/application/social-card-visual-audit.mjs';
import { automaticLayout } from '../server/features/social-cards/application/social-card-css-repair.mjs';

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

test('实测低对比文字给出确定性前景色，程序覆盖后经真实复测通过',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-contrast-repair-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const htmlPath=path.join(dir,'draft.html');
  const section='<!-- CARD-PAGE:1:START --><section class="page" data-page="1" data-page-role="content"><div class="page-inner">'
    +'<div class="page-body"><div class="page-content-stack"><p style="margin:0;width:180px;font-size:14px;color:#777;background:#fff">边界说明文字</p></div></div>'
    +'</div></section><!-- CARD-PAGE:1:END -->';
  fs.writeFileSync(htmlPath,'<style>.page{width:375px;height:667px;overflow:hidden;background:#fff;color:#111}'
    +'.page-inner{display:flex;flex-direction:column;height:100%}.page-body{display:flex;flex:1;flex-direction:column;justify-content:center}</style>'+section);
  const before=await auditSocialCardHtmlFit({htmlPath});
  const low=before.issues.filter(issue=>issue.code==='TEXT_CONTRAST_LOW');
  assert.equal(low.length,1);
  assert.match(low[0].selector,/^:nth-child\(/);
  assert.match(low[0].suggestedInk,/^#[0-9a-f]{6}$/);
  assert.ok(low[0].suggestedInkRatio>=4.5);
  const auto=automaticLayout(fs.readFileSync(htmlPath,'utf8'),before,null);
  assert.deepEqual(auto.changed,[1]);
  assert.ok(auto.html.includes('color:'+low[0].suggestedInk+'!important'));
  assert.ok(auto.html.includes('.page[data-page="1"] > '+low[0].selector+' {'.replace(' {','{')),'覆盖样式必须从画布根的子元素开始精确命中');
  fs.writeFileSync(htmlPath,auto.html);
  const after=await auditSocialCardHtmlFit({htmlPath});
  assert.ok(!after.issues.some(issue=>issue.code==='TEXT_CONTRAST_LOW'),JSON.stringify(after.issues));
});

test('装饰容器里的可见文字仍计入可见事实和对比度，不算装饰与正文自相交',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-ornament-text-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const htmlPath=path.join(dir,'draft.html');
  const section='<section class="page" data-page="1" data-page-role="content"><div class="page-inner">'
    +'<div class="content-frame" data-ornament="frame" data-ornament-placement="edge">'
    +'<div class="page-body"><div class="page-content-stack"><p style="margin:0;width:220px;font-size:14px;color:#111;background:#fff">请核对版本 v1.2.3，版本号以发布说明为准。</p></div></div>'
    +'</div></div></section>';
  fs.writeFileSync(htmlPath,'<style>.page{width:375px;height:667px;overflow:hidden;background:#fff;color:#111}'
    +'.page-inner{display:flex;flex-direction:column;height:100%}.content-frame{margin:24px 20px;padding:12px;border:1px solid #333;background:#fff}'
    +'.page-body{display:flex;flex-direction:column;justify-content:center}</style>'+section);
  const storyboardPages=[{role:'content',title:'核对版本',content_blocks:[{type:'text',content:'请核对版本 v1.2.3'}]}];
  const report=await auditSocialCardHtmlFit({htmlPath,storyboardPages});
  assert.match(report.pages[0].visibleText,/v1\.2\.3/);
  assert.ok(!report.issues.some(issue=>issue.code==='VISIBLE_FACT_MISSING'),JSON.stringify(report.issues));
  assert.ok(!report.issues.some(issue=>issue.code==='DECORATION_TEXT_OVERLAP'),JSON.stringify(report.issues));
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
