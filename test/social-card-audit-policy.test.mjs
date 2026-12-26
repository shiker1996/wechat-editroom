import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditVisibleFacts, classifyAudit } from '../server/features/social-cards/application/social-card-audit-policy.mjs';
import { auditSocialCardHtmlFit } from '../server/features/social-cards/application/social-card-visual-audit.mjs';
import { scopedRepairPages } from '../server/platform/agent/ai-visual-document-agent.mjs';

test('可见事实只核对展示字段，保留单位、版本、链接、披露和限制条件', () => {
  const story = {title:'v1.2.3',evidence:['99%'],content_blocks:[
    {type:'stats',items:[{num:30,unit:'%'},{value:48}]},
    {type:'text',content:'仅限付费用户，商业合作 https://example.org/test',source_refs:['2023年']},
  ]};
  assert.deepEqual(auditVisibleFacts(story,'1.2.3 30 ％ 48 仅限付费用户 商业合作 https://example.org/test',1),[]);
  const issues = auditVisibleFacts(story,'v1.2.30 130% 148 普通用户',1);
  assert.deepEqual(issues[0].expected,['1.2.3','30%','https://example.org/test','48']);
  assert.deepEqual(issues[1].expected,['仅限','商业合作']);
  assert.deepEqual(scopedRepairPages({issues}),[1]);
  assert.deepEqual(auditVisibleFacts({title:'5–10%'},'5 至 10 %',1),[]);
  assert.equal(auditVisibleFacts({title:'5–10%'},'8–10%',1)[0].code,'VISIBLE_FACT_MISSING');
  assert.equal(auditVisibleFacts({title:'-20%'},'20%',1)[0].code,'VISIBLE_FACT_MISSING');
  for (const visible of ['25%-27%','25%–27%','25%—27%','25% 至 27%','25% 到 27%']) {
    assert.deepEqual(auditVisibleFacts({title:'25%-27%'},visible,3),[],visible);
  }
  assert.deepEqual(auditVisibleFacts({title:'25%-27%'},'25%–28%',3)[0].expected,['25-27%']);
  assert.equal(auditVisibleFacts({title:'20%'},'−20%',1)[0].code,'VISIBLE_FACT_MISSING');
});

test('设计建议不请求修页，未知故障默认阻断', () => {
  const report = classifyAudit({pages:[{page:1}],issues:[{code:'DECORATION_PLACEMENT_MISMATCH',page:1}],
    advisories:[{code:'SMALL_TEXT'}]});
  assert.equal(report.valid,true);
  assert.deepEqual(report.advisories.map(i=>i.severity),['advisory','advisory']);
  const reading = classifyAudit({pages:[],issues:[{code:'CONTENT_NOT_CENTERED',actualOffsetPx:120,page:2}]});
  assert.deepEqual(scopedRepairPages(reading),[]);
  assert.deepEqual(reading.blockingIssues,[]);
  assert.equal(classifyAudit({pages:[],issues:[{code:'UNKNOWN'}]}).blockingIssues.length,1);
});

test('逐页与整组审计一致，实测装饰前后层、隐藏事实、字号分组和无标记列表', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'social-policy-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const htmlPath=path.join(dir,'audit.html');
  const story = {role:'content',content_blocks:[{type:'list',items:['第一项','第二项','第三项']},{type:'text',content:'75%'}]};
  const pages = [0,2].map(z => `<section class="page">
    <div data-ornament="dots" data-ornament-placement="behind-focus" style="z-index:${z}"></div>
    <div class="page-inner"><div class="page-body"><div class="page-content-stack">
    <p>正文第一段</p><p>正文第二段</p>
    <div style="height:0;overflow:hidden">75%</div>
    <div><div>第一项</div><div>第二项</div><div>第三项</div></div>
    </div></div></div></section>`);
  fs.writeFileSync(htmlPath,`<style>
    body{margin:0}.page{position:relative;width:375px;height:667px;overflow:hidden;background:white;color:black}
    [data-ornament]{position:absolute;inset:0;background:white;pointer-events:none}
    .page-inner{display:flex;position:relative;z-index:1}.page-body{height:667px;width:375px}
    .page-content-stack{display:flex;flex-direction:column;justify-content:center;height:100%}
    p{font-size:11px;margin:0} .page-content-stack>div>div{height:35px}
    </style>`+pages.join(''));
  const options={htmlPath,storyboardPages:[story,story]};
  const group=await auditSocialCardHtmlFit(options);
  const single=await auditSocialCardHtmlFit({...options,page:2});
  assert.deepEqual(single.issues,group.issues.filter(i=>i.page===2));
  assert.equal(group.pages[0].listMetrics.inferred,true);
  assert.ok(group.advisories.some(i=>i.page===1 && i.code==='DECORATION_TEXT_OVERLAP' && i.severity==='advisory'));
  assert.ok(group.blockingIssues.some(i=>i.page===2 && i.code==='DECORATION_TEXT_OVERLAP'));
  const planned=await auditSocialCardHtmlFit({...options, page:2,
    designScheme:{pages:[{}, {ornaments:[{kind:'dots',placement:'behind-focus'}]}]}});
  assert.ok(planned.blockingIssues.some(i=>i.page===2 && i.code==='DECORATION_TEXT_OVERLAP'));
  assert.ok(group.blockingIssues.find(i=>i.page===2 && i.code==='DECORATION_TEXT_OVERLAP').actual.ornament);

  assert.ok(single.blockingIssues.some(i=>i.code==='VISIBLE_FACT_MISSING'));
  assert.equal(single.advisories.find(i=>i.code==='BODY_TEXT_TOO_SMALL').count,2);
});
