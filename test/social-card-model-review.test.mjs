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
    if(req.imageInputs && calls.length>1) return {content:JSON.stringify({findings:[]})};
    if(req.imageInputs) return {content:JSON.stringify({findings:[{type:'visual',page:3,evidence:'审美偏好',suggestion:'换色',repair:'none'}]})};
    const pages=JSON.parse(req.messages[1].content).pages;
    return {content:JSON.stringify({pages:pages.map(p=>({page:p.page,html:section(p.page,p.page===2 && calls.length===2?'#bbb':'#111')}))})};
  }};
  const result=await runGroupAudit({htmlPath,outputDir:path.join(dir,'output'),gateway,provider:'generator',
    store:{getExtensionSetting:()=>({value:{socialVisionProvider:'vision'}})},stories:[{},{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  assert.deepEqual(calls.map(i=>i.provider),['vision','generator','generator','vision']);
  assert.deepEqual(result.audit.modelReview.recheck.pages,[1,2]);
  assert.equal(result.audit.modelReview.recheck.visual,'completed');
  assert.deepEqual(result.audit.advisories.filter(i=>i.code==='AI_VISUAL_REVIEW').map(i=>i.page),[3]);
  assert.equal(JSON.parse(calls.at(-1).messages[1].content).pages.length,2);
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

test('修复页保留既有专属样式，不接受新的样式标签',()=>{
  const style='<style>.page[data-page="2"] p{color:black}</style>';
  const html=documentOf(['black','navy']).replace('</section><!-- CARD-PAGE:2',style+'</section><!-- CARD-PAGE:2');
  const patch={page:2,html:section(2,'black')};
  assert.ok(applyGroupRepair(html,new Set([2]),[patch]).html.includes(style));
  assert.throws(()=>applyGroupRepair(html,new Set([2]),[{...patch,html:patch.html.replace('<p',style+'<p')}]));
});

test('修改页复审只发送该页并恢复原始页码',async t=>{
  const dir=fixture(t);
  const file=path.join(dir,'review.png');
  fs.writeFileSync(file,PNG.sync.write(new PNG({width:1125,height:2001})));
  const audit={issues:[],advisories:[]};
  await reviewSocialDelivery({audit,stories:[{},{},{}],visible:['skip','skip','check'],imagePaths:['missing','missing',file],
    revisionPages:[3],store:{getExtensionSetting:()=>({value:{socialVisionProvider:'vision'}})},
    gateway:{complete:async req=>{
      assert.deepEqual(JSON.parse(req.messages[1].content).pages.map(p=>p.visible),['check']);
      return {content:JSON.stringify({findings:[{page:1,type:'visual',repair:'none',evidence:'样例',suggestion:'调整'}]})};
    }}});
  assert.equal(audit.modelReview.findings[0].page,3);
  assert.match(audit.modelReview.findings[0].message,/第 3 页/);
});

test('浏览器平衡多行标题并将独立换行的箭头绑定至目标',async t=>{
  const dir=fixture(t);
  const htmlPath=path.join(dir,'type.html');
  const content='<h1 style="width:160px;font:30px/1.2 sans-serif">一二三四五六七八九十元</h1>'+
    '<div style="display:flex;flex-wrap:wrap;width:140px"><span style="width:100px">开始</span><span>→</span><span>下一个节点</span></div>';
  fs.writeFileSync(htmlPath,documentOf(['black','navy']).replace('<p style="color:black">正文第1页</p>',content).replace('.page-inner{display:flex}', '.page-inner{display:flex;flex-direction:column}'));
  const prefix='<style id="keep-me">/* <div> */ .page h1{color:#111}</style>\n';
  const suffix='<!-- keep-after --><style>.page h1{margin:12px}</style>';
  fs.writeFileSync(htmlPath,fs.readFileSync(htmlPath,'utf8').replace('<section',prefix+'<section').replace('</section>','</section>'+suffix));
  const {audit}=await runGroupAudit({htmlPath,outputDir:path.join(dir,'out'),stories:[{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  assert.ok(fs.readFileSync(htmlPath,'utf8').includes(prefix+'<section'));
  assert.ok(fs.readFileSync(htmlPath,'utf8').includes('</section>'+suffix));
  assert.equal(audit.valid,true,JSON.stringify(audit.issues));
  const html=fs.readFileSync(htmlPath,'utf8');
  assert.match(html,/text-wrap: balance/);
  assert.match(html,/white-space: nowrap; gap: inherit;.*→.*下一个节点/);
});

test('中文标题改善孤字且不新增拆词，保留正常多行段落和辅助字号阈值',async t=>{
  const dir=fixture(t);
  const htmlPath=path.join(dir,'words.html');
  const heading='<h1 class="cover-title" style="width:247px;font-size:36px;font-weight:900;line-height:1.22;letter-spacing:-.01em">离开 Claude Code 后，回来发消息<span class="hl">先看这笔钱</span></h1>';
  const paragraph='<p style="width:100px;font-size:16px">一二三四五六七八九十</p>';
  const labels='<span class="xhs-tag" style="font-size:11px">标签</span><span class="topbar-num" style="font-size:9px">02</span><span style="font-size:11px">普通</span>';
  fs.writeFileSync(htmlPath,documentOf(['black','navy']).replace('<p style="color:black">正文第1页</p>',heading+paragraph+labels).replace('.page-inner{display:flex}', '.page-inner{display:flex;flex-direction:column}'));
  const {audit}=await runGroupAudit({htmlPath,outputDir:path.join(dir,'out'),stories:[{},{}],validateScreenshots:validateAiVisualScreenshotSet});
  const html=fs.readFileSync(htmlPath,'utf8');
  assert.equal(audit.valid,true);
  assert.ok(html.includes(paragraph));
  const small=audit.advisories.filter(i=>i.code==='SMALL_TEXT');
  assert.deepEqual(small.map(i=>[i.role,i.minimumSize]),[['auxiliary',10],['other',12]]);
  const {launchLayoutBrowser}=await import('../server/platform/browser/html-layout-probe.mjs');
  const browser=await launchLayoutBrowser();
  try {
    const page=await browser.newPage();
    await page.setContent(html);
    const lines=await page.evaluate(()=>{
      const walker=document.createTreeWalker(document.querySelector('h1'),NodeFilter.SHOW_TEXT);
      const rows={};
      while(walker.nextNode()){
        const node=walker.currentNode;
        for(let i=0;i<node.length;i++){
          const range=document.createRange();
          range.setStart(node,i);
          range.setEnd(node,i+1);
          const y=Math.round(range.getBoundingClientRect().top);
          rows[y]=(rows[y]||'')+node.data[i];
        }
      }
      return Object.values(rows);
    });
    assert.ok(lines.some(line=>line.includes('消息')),JSON.stringify(lines));
    assert.ok(lines.at(-1).trim().length>1,JSON.stringify(lines));
  } finally { await browser.close(); }
});
