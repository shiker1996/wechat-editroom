import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { ModelGateway } from '../server/platform/llm/gateway.mjs';
import { bindPipelineHarnessGateway } from '../server/platform/skills/pipeline-runtime.mjs';


import { reviewSocialDelivery } from '../server/features/social-cards/application/social-card-model-review.mjs';
import { runGroupAudit, applyGroupRepair } from '../server/features/social-cards/application/social-card-group-audit.mjs';
import { validateAiVisualScreenshotSet } from '../server/features/social-cards/application/social-card-beautify.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-review-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('视觉输入经实际网关和流水线进入两种请求体，历史和日志不含图片',async t=>{
  const requests=[];
  const records=[];
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    const body=JSON.parse(options.body);
    requests.push(body);
    const content='{"findings":[]}';
    return Response.json({output_text:content,choices:[{message:{content},finish_reason:'stop'}]});
  });
  const store={recordModelCall:entry=>records.push(entry)};
  for (const protocol of ['chat_completions','responses']) {
    const model=new ModelGateway({llm:{defaultProvider:'test',requestTimeoutMs:3000,safetyReserveTokens:32,recentMessageCount:8,
      providers:{test:{model:'mock',baseUrl:'http://localhost',protocol,contextWindow:32000,maxOutputTokens:1800}}}},
      store,()=>({configured:true,values:{apiKey:'dummy'}}));
    const gateway=bindPipelineHarnessGateway(model,{store});
    const url='data:image/png;base64,QUJD';
    const result=await gateway.complete({purpose:'social-card-vision-review',provider:'test',imageInputs:[url],
      messages:[{role:'user',content:'review'}],thinking:false});
    const body=requests.at(-1);
    const parts=(body.messages || body.input).at(-1).content;
    assert.equal(parts[0].text,'review');
    assert.deepEqual(parts[1],protocol==='responses'?{type:'input_image',image_url:url}:{type:'image_url',image_url:{url}});
    assert.ok(!JSON.stringify([result,records]).includes(url));
  }
});

test('视觉失败不补调文本，关闭时不调用，继承时使用生成模型',async t=>{
  const file=path.join(fixture(t),'page.png');
  const png=new PNG({width:1125,height:2001});
  png.data.fill(255);
  fs.writeFileSync(file,PNG.sync.write(png));
  const settings={socialVisionProvider:'inherit',socialSemanticProvider:'stale'};
  const calls=[];
  const options={store:{getExtensionSetting:()=>({value:settings})},provider:'text',
    stories:[{title:'样例',source_refs:['private']}],visible:['样例'],imagePaths:[file],
    gateway:{complete:async request=>{calls.push(request);throw new Error('unsupported');}}};
  const audit={valid:true,advisories:[]};
  await reviewSocialDelivery({...options,audit});
  assert.deepEqual(calls.map(r=>r.provider),['text']);
  assert.ok(!JSON.stringify(calls[0].messages).includes('private'));
  assert.equal(PNG.sync.read(Buffer.from(calls[0].imageInputs[0].split(',')[1],'base64')).width,375);
  assert.equal(audit.modelReview.visual,'failed');
  assert.equal(audit.valid,true);
  settings.socialVisionProvider='';
  await reviewSocialDelivery({...options,audit});
  assert.equal(calls.length,1);
});

const section=(n,color)=>'<section class="page" data-page="'+n+'"><div class="page-inner"><p style="color:'+color+'">正文第'+n+'页</p></div></section>';
const documentOf=colors=>'<style>body{margin:0}.page{width:375px;height:667px;overflow:hidden;background:white}.page-inner{display:flex}</style>'+
  colors.map((color,i)=>'<!-- CARD-PAGE:'+(i+1)+':START -->'+section(i+1,color)+'<!-- CARD-PAGE:'+(i+1)+':END -->').join('');

test('整组一次视觉审稿，集中修复两轮，最终交付复测后的截图',async t=>{
  const dir=fixture(t);
  const htmlPath=path.join(dir,'cards.html');
  fs.writeFileSync(htmlPath,documentOf(['#eee','#eee','#111']));
  const calls=[];
  const gateway={complete:async req=>{
    calls.push(req);
    if(req.imageInputs) return {content:JSON.stringify({findings:[{type:'visual',page:3,evidence:'审美偏好',suggestion:'换色',repair:'none'}]})};
    const pages=JSON.parse(req.messages[1].content).pages;
    return {content:JSON.stringify({pages:pages.map(p=>({page:p.page,html:section(p.page,p.page===2 && calls.length===2?'#bbb':'#111')}))})};
  }};
  const result=await runGroupAudit({htmlPath,outputDir:path.join(dir,'output'),gateway,provider:'generator',
    store:{getExtensionSetting:()=>({value:{socialVisionProvider:'vision'}})},stories:[{},{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  assert.deepEqual(calls.map(i=>i.provider),['vision','generator','generator']);
  assert.deepEqual(result.audit.history.map(i=>i.pages),[[1,2],[2]]);
  assert.equal(result.audit.browserPasses,3);
  assert.equal(result.audit.valid,true);
  assert.equal(result.check.valid,true);
  assert.equal(fs.readFileSync(htmlPath,'utf8'),documentOf(['#111','#111','#111']));
});

test('不得修改非目标页面、插入脚本或重复提交同一页',()=>{
  const html=documentOf(['#111','#eee']);
  const page={page:2,html:section(2,'#111')};
  assert.throws(()=>applyGroupRepair(html,new Set([1]),[page]));
  assert.throws(()=>applyGroupRepair(html,new Set([2]),[{...page,html:page.html.replace('<p','<style>body{color:red}</style><p')}]),/修复页超出允许范围/);
  assert.throws(()=>applyGroupRepair(html,new Set([2]),[page,page]));
  assert.throws(()=>applyGroupRepair(html,new Set([2]),[{...page,html:page.html.replace('<p','<p onclick="1"')}]));
});

test('程序批量试修正文并复测，不消耗模型额度',async t=>{
  const dir=fixture(t);
  const htmlPath=path.join(dir,'cards.html');
  fs.writeFileSync(htmlPath,documentOf(['black','navy']).replace('<style>','<style>p{font-size:10px}'));
  const result=await runGroupAudit({htmlPath,outputDir:path.join(dir,'output'),stories:[{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  assert.equal(result.audit.browserPasses,2);
  assert.deepEqual(result.audit.history,[{source:'program',pages:[1,2],accepted:true}]);
  assert.ok(!result.audit.advisories.some(i=>i.code==='BODY_TEXT_TOO_SMALL'));
});

test('两轮修复后仍有溢出时阻止交付',async t=>{
  const dir=fixture(t);
  const htmlPath=path.join(dir,'overflow.html');
  const oversized=height=>section(1,'black').replace('<p style="','<strong>标题</strong><p style="margin-top:'+height+'px;');
  fs.writeFileSync(htmlPath,documentOf(['black','navy']).replace(section(1,'black'),oversized(1000)));
  let calls=0;
  const gateway={complete:async ()=>({content:JSON.stringify({pages:[{page:1,html:oversized(1000-50*++calls)}]})})};
  const {audit}=await runGroupAudit({htmlPath,outputDir:path.join(dir,'output'),gateway,provider:'generator',
    stories:[{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  assert.equal(audit.valid,false);
  assert.equal(calls,2);
  assert.equal(audit.history.filter(i=>i.source==='model').length,2);
  assert.ok(audit.issues.some(issue=>issue.code==='CONTENT_OVERFLOW'));
  const recovered=await runGroupAudit({htmlPath,outputDir:path.join(dir,'output'),provider:'generator',
    gateway:{complete:async ()=>({content:JSON.stringify({pages:[{page:1,html:oversized(20)}]})})},
    stories:[{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  assert.equal(recovered.audit.valid,true);
  assert.equal(recovered.audit.history[0].accepted,true);
});
