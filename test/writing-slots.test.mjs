import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSkillPackage, setSkillEntryDefault, setSkillStageDefault } from '../server/platform/skills/package-manager.mjs';
import { resolveEntryWriterSkill, resolveArticleStageSkills } from '../server/platform/skills/entry-routing.mjs';
import { runArticlePipeline } from '../server/features/articles/application/article-pipeline.mjs';
import { runTutorialPipeline } from '../server/features/articles/llm/tutorial-pipeline.mjs';
import { runDailyPipeline } from '../server/features/articles/llm/daily-pipeline.mjs';

const title='固定样本如何进入最终文章';
const markdown='# '+title+'\n\n'+'固定资料展示了一条可核验的测试事实。'.repeat(85);
const batch={id:'sample',batch_date:'2026-01-02',title};
const candidate={id:1,batch_id:batch.id,candidate_id:'C01',hotspot_id:1,hotspot_title:title,article_eligible:true,
  angle:'验证采集结果是否完整进入文章产物',thesis:'稳定的固定夹具可以让主链路回归测试可重复。',url:'https://example.com',
  editorial:{confirmed_facts:'固定资料展示了一条可核验的测试事实。',author_opinions:'本文只验证流程完整性。',evidence_boundary:'核心论点是固定夹具能让流程复跑。对应事实来自本次 RSS 正文和测试服务返回。这些材料只支持流程验证。',adopted_research_points:[],research_basis:'固定事实与来源能够支撑一篇流程验证文章。',forbidden_claims:'不得把测试数据写成真实行业结论。',next_action:'WRITE_NOW',brief_status:'LOCKED',reader_consequence:'开发者可以复跑同一条验证路径。',conflict:'改动可能导致产物缺失。'}};

for(const [entryPoint,run,input,contentType] of [
  ['hotspot-article',runArticlePipeline,'article_fact_base','article'],
  ['batch-daily',runDailyPipeline,'event_fact_cards','daily'],
  ['independent-writing',runTutorialPipeline,'tutorial_fact_base','tutorial'],
])test(entryPoint+' five installed prompts and optional skips',async t=>{
  const workspaceRoot=fs.mkdtempSync(path.join(os.tmpdir(),'writing-slots-'));
  t.after(()=>fs.rmSync(workspaceRoot,{recursive:true,force:true}));
  fs.mkdirSync(path.join(workspaceRoot,'data','source-cache'),{recursive:true});
  fs.writeFileSync(path.join(workspaceRoot,'data','source-cache','1.json'),JSON.stringify({url:candidate.url,status:'ok',content:markdown}));
  for(const id of ['wechat-mp-topic-to-article','article-visual-planner']){
    fs.cpSync(path.join('skills',id),path.join(workspaceRoot,'skills',id),{recursive:true});
  }
  fs.writeFileSync(path.join(workspaceRoot,'account-context.json'),JSON.stringify({editorialPlaybook:{
    contentPromise:'ACCOUNT_PROMISE',structureTemplates:[{id:'livelihood-test',name:'民生模板',opening:['从生活场景切入'],sections:[{role:'影响',task:'解释读者影响'}]}],
  }}));
  const requested={};
  for(const [kind,inputContract,outputContract] of [
    ['writer',input,'wechat_markdown'],['title','article_fact_base','title_candidates'],
    ['reviewer','article_fact_base','reviewed_markdown'],['humanizer','wechat_markdown','wechat_markdown'],
    ['seo','reviewed_markdown','wechat_markdown']]){
    const id='fixture-'+kind,directory=path.join(workspaceRoot,id);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory,'SKILL.md'),'---\nname: '+id+'\nversion: 1.0.0\n---\nMARK_'+kind+'_END');
    fs.writeFileSync(path.join(directory,'skill.json'),JSON.stringify({schemaVersion:1,id,name:id,kind,version:'1.0.0',
      entryPoints:[entryPoint],contentTypes:[contentType],inputContract,outputContract,requiredCapabilities:[],optionalCapabilities:[],
      compatibleApp:'>=0.1.0',source:{type:'installed',url:''}}));
    installSkillPackage({workspaceRoot,directory});
    if(kind!=='writer')requested[kind]=id;
  }
  setSkillEntryDefault(workspaceRoot,entryPoint,'fixture-writer');
  for(const [slot,id] of Object.entries(requested))setSkillStageDefault(workspaceRoot,entryPoint,slot,id);
  const defaults=await resolveArticleStageSkills({workspaceRoot,entryPoint});
  assert.ok(Object.values(defaults).every(s=>s.selectionSource==='workspace-default'));
  assert.equal((await resolveEntryWriterSkill({workspaceRoot,entryPoint,contentType})).selectionSource,'workspace-default');
  setSkillEntryDefault(workspaceRoot,entryPoint,'');
  for(const slot of Object.keys(requested))setSkillStageDefault(workspaceRoot,entryPoint,slot,'');
  const dir=path.join(workspaceRoot,'articles','sample-c01');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'01-tutorial-fact-base.json'),JSON.stringify({topic:title,steps:['a','b']}));
  const calls=[];
  const gateway={config:{defaultProvider:'fixture',providers:{fixture:{model:'fixture',maxOutputTokens:6500}}},
    async complete({purpose,messages,jsonMode}){
      calls.push({purpose,messages});
      const result={pass:true,issues:[],evidence_checks:[],claims:[{claim:title,status:'verified',sourceUrl:candidate.url}],
        selectedTitle:title,titleCandidates:[{title,reason:'fixture'}],hotspotAnchor:'固定样本',coreKeywords:[]};
      return {content:jsonMode?JSON.stringify(result):markdown+(purpose==='article-seo'?'优化后。':''),finishReason:'stop'};
    }};
  let snapshot;
  const store={getCandidate:()=>candidate,getBatch:()=>batch,upsertArtifact(){},saveDocument(){},updateBatch(){},
    getGenerationSnapshot:()=>({snapshot,id:'saved',batch_id:batch.id,candidate_row_id:entryPoint==='batch-daily'?null:1}),
    saveGenerationSnapshot(data){snapshot=data.snapshot;}};
  const skillSelection=await resolveEntryWriterSkill({workspaceRoot,entryPoint,contentType,requestedSkillId:'fixture-writer'});
  for(const mode of ['selected','humanizer','seo','both','replay']){
    const skipped=['humanizer','seo'].filter(slot=>mode===slot||mode==='both'||mode==='replay');
    const overrides=Object.fromEntries(skipped.map(slot=>[slot,'__skip__']));
    calls.length=0;
    const stageSelections=await resolveArticleStageSkills({workspaceRoot,entryPoint,requested:{...requested,...overrides}});
    await run({gateway,store,workspaceRoot,batchId:batch.id,candidateId:1,skillSelection,stageSelections:mode==='replay'?defaults:stageSelections,snapshotId:mode==='replay'?'saved':null,source:'radar',sourceEvents:[{title}]});
    assert.equal(snapshot.selection.selectedSkill,'fixture-writer');
    for(const [kind,pattern] of Object.entries({writer:/drafting/,title:/title-generation/,reviewer:/review/,humanizer:/humanize/,seo:/-seo/})){
      const matches=calls.filter(c=>c.messages.some(m=>m.role==='system'&&m.content.includes('MARK_'+kind+'_END')));
      for(const call of matches){
        assert.ok(pattern.test(call.purpose)||kind==='writer'&&call.purpose.endsWith('-repair')||
          kind==='reviewer'&&call.purpose.startsWith('daily-quality-gate'),kind+' leaked into '+call.purpose);
      }
      if(skipped.includes(kind)){
        assert.equal(matches.length,0);
        assert.equal(calls.some(c=>pattern.test(c.purpose)),false);
        assert.equal(snapshot.selection.stages[kind].selectionSource,'skipped');
      }else assert.ok(matches.some(c=>pattern.test(c.purpose)),kind);
    }
    if(entryPoint==='hotspot-article'){
      const payload=JSON.parse(calls.find(c=>c.purpose==='article-drafting-pipeline').messages[1].content);
      assert.match(JSON.stringify(payload.account_strategy),/ACCOUNT_PROMISE/);
      assert.equal(payload.article_blueprint.templateId,'livelihood-test');
      const reviews=calls.filter(c=>c.purpose==='article-review-gate');
      assert.ok(reviews.length>0);
      assert.equal(reviews.some(c=>JSON.parse(c.messages[1].content).article.includes('优化后。')),!skipped.includes('seo'));
      assert.ok(calls.find(c=>c.purpose==='article-review-rewrite').messages[0].content.includes('MARK_reviewer_END'));
    }
  }
});
