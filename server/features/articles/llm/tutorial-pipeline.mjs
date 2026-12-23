import fs from 'node:fs';
import path from 'node:path';
import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { illustrateArticle } from '../application/article-illustration.mjs';
import { writeArticleImagePlan } from '../application/image-workflow.mjs';
import { candidateArticleDir } from '../../../platform/core/workspace-paths.mjs';
import { resolveArticleLength } from '../../../platform/core/config.mjs';
import { markdownVisibleChars } from '../../../shared/domain/markdown-visible-chars.mjs';
import { bindGenerationSnapshot, bindPipelineHarnessGateway, prepareSkillRun } from '../../../platform/skills/pipeline-runtime.mjs';
import { configuredRepairAttempts, evaluateConfiguredGates, mergeConfiguredGateIssues } from '../../../platform/skills/configuration.mjs';
import { resolveArticleStageSkills } from '../../../platform/skills/entry-routing.mjs';
import { parseModelJson } from '../../../platform/llm/model-json.mjs';
import { resolvePrompt } from '../../../platform/llm/prompt-registry.mjs';
import { callDecisionTool, DECISION_TITLE_PLAN_TOOL, decisionToolDefinition, normalizeDecisionTitlePlan } from '../../../platform/llm/decision-tools.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { formatPlaybookForStage, resolveEditorialPlaybook } from '../../../shared/domain/editorial-playbook.mjs';
import { applyTitleStrategyLint, buildTitleStrategyInstruction, selectRecentTitleWindow } from '../domain/title-strategy.mjs';
import { evaluateFinalTitleGate } from '../application/article-title-gate.mjs';

function writeFile(filePath,content){fs.mkdirSync(path.dirname(filePath),{recursive:true});const temp=`${filePath}.tmp`;fs.writeFileSync(temp,`${String(content).trimEnd()}\n`,'utf8');fs.renameSync(temp,filePath);return fs.statSync(filePath);}
function clean(value){return String(value||'').trim().replace(/^```(?:markdown)?\s*/i,'').replace(/\s*```$/,'');}
export function tutorialVisibleChars(value){return markdownVisibleChars(value);}
function parseJson(result,store){return parseModelJson(result,{store,label:'教程门禁'});}
const TUTORIAL_QUALITY_GATE_TOOL=decisionToolDefinition({
  name:'decision.tutorial_quality_gate',
  description:'返回教程或心得经验文章的质量门禁结果，只包含是否通过以及需要修复的问题。',
  parameters:{type:'object',required:['pass','issues'],properties:{
    pass:{type:'boolean'},
    issues:{type:'array',items:{type:'object',required:['message'],properties:{
      message:{type:'string',minLength:1,maxLength:500},type:{type:'string',maxLength:80},repair:{type:'string',maxLength:500},
    }}},
  }},
});
function artifact(store,batchId,candidateId,kind,name,filePath,trace={}){const stat=fs.statSync(filePath);store.upsertArtifact({batchId,candidateId,track:'article',kind,name,path:filePath,size:stat.size,modifiedAt:stat.mtime.toISOString(),rootRunId:trace.rootRunId??null,workflowRunId:trace.workflowRunId??null,stageId:trace.stageId??null});}
async function textCall(gateway,input,system,user,maxOutputTokens){return gateway.complete({...input,maxOutputTokens,messages:[{role:'system',content:system,protected:true},{role:'user',content:user,protected:true}]});}
function applyTitle(markdown,title){const value=String(markdown||'').trim(),safe=String(title||'').trim();if(!safe)return value;return /^#\s+.+$/m.test(value)?value.replace(/^#\s+.+$/m,`# ${safe}`):`# ${safe}\n\n${value}`;}

export async function runTutorialPipeline({gateway,store,batchId,candidateId,provider,workspaceRoot,snapshotId=null,skillSelection=null,stageSelections=null,articleLength=null,rootRunId=null,workflowRunId=null,onProgress=()=>{},attempts={}}){
  const candidate=store.getCandidate(candidateId);if(!candidate||candidate.batch_id!==batchId)throw new Error('教程项目不存在或不属于当前批次');
  const batch=store.getBatch(batchId),workdir=candidateArticleDir(workspaceRoot,batch,candidate);
  const factPath=path.join(workdir,'01-tutorial-fact-base.json');
  if(!fs.existsSync(factPath))throw new Error('缺少教程事实基座');
  const fact=JSON.parse(fs.readFileSync(factPath,'utf8'));
  const articleMode=fact.article_mode==='experience'?'experience':'tutorial';
  if(articleMode==='tutorial'&&(fact.steps||[]).length<2)throw new Error('使用教程至少需要 2 个步骤');
  if(articleMode==='experience'&&!(fact.points||[]).some((item)=>item.source_level==='author_experience'))throw new Error('心得经验文章至少需要一条作者真实体验');
  if((fact.materials||[]).some((item)=>item.status!=='ok'))throw new Error('教程存在抓取失败的素材链接，请修正后重新创建');
  const historicalSnapshot=snapshotId?store.getGenerationSnapshot?.(snapshotId):null;
  const historicalWriter=historicalSnapshot?.snapshot?.selection?.selectedSkill
    ||historicalSnapshot?.snapshot?.skills?.[0]?.id;
  const historicalStages=historicalSnapshot?.snapshot?.selection?.stages||{};
  const resolvedStages=historicalSnapshot?historicalStages:(stageSelections||await resolveArticleStageSkills({workspaceRoot,entryPoint:'independent-writing'}));
  const skill=loadSkillBundle({workspaceRoot,skillName:historicalWriter||skillSelection?.selectedSkill||(articleMode==='experience'?'wechat-mp-personal-writing':'wechat-mp-tutorial')});
  const titleGenerator=loadSkillBundle({workspaceRoot,skillName:resolvedStages.title?.selectedSkill||'title-generator'});
  const reviewer=loadSkillBundle({workspaceRoot,skillName:resolvedStages.reviewer?.selectedSkill||'article-reviewer'});
  const humanizer=loadSkillBundle({workspaceRoot,skillName:resolvedStages.humanizer?.selectedSkill||'humanizer-zh'});
  const seoOptimizer=loadSkillBundle({workspaceRoot,skillName:resolvedStages.seo?.selectedSkill||'seo-content-optimizer'});
  const runtime=await prepareSkillRun({gateway,store,batchId,candidateId,purpose:articleMode==='experience'?'personal-writing':'tutorial',bundles:[skill,titleGenerator,humanizer,reviewer,seoOptimizer],provider,snapshotId,
    selection:{...(skillSelection||{requestedSkill:'',selectedSkill:skill.skillName,selectionSource:'builtin-recommendation'}),entryPoint:'independent-writing',contentType:articleMode,stages:resolvedStages}});
  gateway=bindGenerationSnapshot(gateway,runtime.snapshotId);
  gateway=bindPipelineHarnessGateway(gateway,{store,batchId,candidateId,provider,generationSnapshotId:runtime.snapshotId,
    rootRunId:rootRunId||`batch:${batchId}`,workflowRunId:workflowRunId||`tutorial:${batchId}:${candidateId??'batch'}`,entryPoint:'tutorial-pipeline'});
  provider=runtime.provider;const providerConfig=runtime.providerConfig,maxTokens=Math.min(6500,providerConfig.maxOutputTokens);
  const configuredLength=runtime.config?.gates?.length;
  // 技能覆盖层 > config.local.json articleLength（pipelines.tutorial 差异覆盖）> 默认 1300–1800
  const resolvedLength=resolveArticleLength({articleLength},'tutorial');
  const minChars=Number(configuredLength?.minVisibleChars??resolvedLength.min),maxChars=Number(configuredLength?.maxVisibleChars??resolvedLength.max);
  const repairAttempts=configuredRepairAttempts(runtime.config,1);
  const label=articleMode==='experience'?'心得经验':'使用教程';
  onProgress(`${label} 1/7 根据自主写作事实基座生成初稿`);
  const draftResult=await textCall(gateway,{provider,purpose:'tutorial-drafting',batchId,candidateId},skill.prompt,`${articleMode==='experience'?'personal_writing_fact_base':'tutorial_fact_base'}:\n${JSON.stringify(fact)}`,maxTokens);
  const draft=clean(draftResult.content),draftPath=path.join(workdir,'04-draft.md');writeFile(draftPath,draft);
  onProgress(`${label} 2/7 根据初稿生成并锁定标题`);
  const titlePurpose='tutorial-title-generation';
  const accountContext=getAccountContext({workspaceRoot});
  const playbook=resolveEditorialPlaybook(accountContext);
  const recentTitles=selectRecentTitleWindow(typeof store.listAllDocuments==='function'?store.listAllDocuments():[],{batchId,candidateId:candidate.candidate_id,limit:playbook.titleStrategy.recentWindow});
  const fallbackTitle=draft.match(/^#\s+(.+)$/m)?.[1]||fact.topic;
  const titleMessages=[
    {role:'system',content:`${titleGenerator.prompt}\n\n${resolvePrompt('articles.tutorial-title-output').text}\n\n${buildTitleStrategyInstruction(accountContext)}`,protected:true},
    {role:'user',content:JSON.stringify({topic:fact.topic,articleMode,draft,title_strategy:formatPlaybookForStage(accountContext,{stage:'title'}),recent_titles:recentTitles}),protected:true},
  ];
  const titleFallback=async()=>{try{return parseJson(await gateway.complete({provider,purpose:titlePurpose,batchId,candidateId,jsonMode:true,maxOutputTokens:Math.min(3000,providerConfig.maxOutputTokens),messages:titleMessages}),store);}catch{return {};}};
  const titleDecision=await callDecisionTool({gateway,provider,repository:store?.repositories?.extensionSettings,purpose:titlePurpose,batchId,candidateId,
    definition:DECISION_TITLE_PLAN_TOOL,schema:DECISION_TITLE_PLAN_TOOL.function.parameters,
    messages:[{...titleMessages[0],content:`${titleMessages[0].content}\n\n如果当前调用提供了 decision.title_plan 工具，必须调用一次该工具；工具参数就是标题规划结果，不要输出解释文字。`},titleMessages[1]],fallback:titleFallback});
  const baseTitlePlan=normalizeDecisionTitlePlan(titleDecision.value,{fallbackTitle});
  const titlePlan=applyTitleStrategyLint(baseTitlePlan,{account:accountContext,recentTitles,coreKeywords:baseTitlePlan.coreKeywords||[]});
  const selectedTitle=String(titlePlan.selectedTitle||fallbackTitle).trim();
  const titleCandidates=titlePlan.titleCandidates.map((item)=>item.title).filter(Boolean);
  const coreKeywords=titlePlan.coreKeywords;
  const titlePath=path.join(workdir,'03-titles.md');
  writeFile(titlePath,`# 标题候选\n\n${titleCandidates.map((item,index)=>`${index+1}. ${item}`).join('\n')}\n\nSELECTED_TITLE: ${selectedTitle}\n\ncore_keywords: ${coreKeywords.join('、')}`);
  const titleLintPath=path.join(workdir,'03-title-lint.json');
  writeFile(titleLintPath,JSON.stringify(titlePlan.titleLint,null,2));
  onProgress(`${label} 3/7 去除模板腔并保持事实不变`);
  const humanResult=await textCall(gateway,{provider,purpose:'tutorial-humanize',batchId,candidateId},`${humanizer.prompt}\n\n只改表达，不新增步骤、命令、版本、结果、来源或亲测经历。`,draft,maxTokens);
  const human=applyTitle(clean(humanResult.content),selectedTitle),humanPath=path.join(workdir,'05-humanized.md');writeFile(humanPath,human);
  onProgress(`${label} 4/7 审阅并修订事实、逻辑与风险`);
  const reviewResult=await textCall(gateway,{provider,purpose:'tutorial-review',batchId,candidateId},`${reviewer.prompt}\n\n根据事实基座直接返回修订后的完整 Markdown，不要输出审阅报告、评分、result 标记或新增事实。保留来源链接与标题。`,
    `${articleMode==='experience'?'personal_writing_fact_base':'tutorial_fact_base'}:${JSON.stringify(fact)}\n\n待审文章:\n${human}`,maxTokens);
  const reviewed=applyTitle(clean(reviewResult.content),selectedTitle),reviewedPath=path.join(workdir,'06-reviewed.md');writeFile(reviewedPath,reviewed);
  onProgress(`${label} 5/7 执行 SEO 优化并保持事实与作者立场`);
  const seoResult=await textCall(gateway,{provider,purpose:'tutorial-seo',batchId,candidateId},`${seoOptimizer.prompt}\n\n${resolvePrompt('articles.tutorial-seo-output').text}`,
    `核心关键词:${coreKeywords.join('、')}\n\n待优化文章:\n${reviewed}`,maxTokens);
  let final=applyTitle(clean(seoResult.content),selectedTitle);
  const seoPath=path.join(workdir,'08-seo-optimized.md');writeFile(seoPath,final);
  const gate=async(stage)=>{
    const system=resolvePrompt(articleMode==='experience'?'articles.tutorial-quality-gate-experience':'articles.tutorial-quality-gate-guide').text;
    const user=`${articleMode==='experience'?'personal_writing_fact_base':'tutorial_fact_base'}:${JSON.stringify(fact)}\n\n${label}文章:\n${final}`;
    const purpose=`tutorial-quality-gate-${stage}`;
    const messages=[{role:'system',protected:true,content:system},{role:'user',protected:true,content:user}];
    const fallback=async()=>{
      for(let attempt=0;attempt<2;attempt+=1){
        if(attempt>0)attempts.formatRetries=Number(attempts.formatRetries||0)+1;
        const result=await gateway.complete({provider,purpose:`${purpose}${attempt?'-format-retry':''}`,batchId,candidateId,jsonMode:true,maxOutputTokens:Math.min(3000,providerConfig.maxOutputTokens),messages:[
          {role:'system',protected:true,content:attempt?`${system}\n${resolvePrompt('articles.json-retry-no-body').text}`:system},
          {role:'user',protected:true,content:user},
        ]});
        try{return parseJson(result,store);}catch(error){if(attempt===1)throw error;}
      }
      throw new Error('教程门禁未返回结果');
    };
    const decision=await callDecisionTool({gateway,provider,repository:store?.repositories?.extensionSettings,purpose,batchId,candidateId,
      definition:TUTORIAL_QUALITY_GATE_TOOL,schema:TUTORIAL_QUALITY_GATE_TOOL.function.parameters,
      messages:[{...messages[0],content:`${messages[0].content}\n\n如果当前调用提供了 decision.tutorial_quality_gate 工具，必须调用一次该工具；工具参数就是最终门禁结果，不要输出文章正文或工具操作说明。`},messages[1]],fallback});
    return decision.value;
  };
  onProgress(`${label} 6/7 执行事实与真实性门禁`);
  let quality=await gate('initial'),count=tutorialVisibleChars(final);
  for(let attempt=0;(!quality.pass||count<minChars||count>maxChars)&&attempt<repairAttempts;attempt+=1){
    attempts.bodyRepairs=Number(attempts.bodyRepairs||0)+1;
    const repair=await textCall(gateway,{provider,purpose:'tutorial-repair',batchId,candidateId},skill.prompt,`只修复问题，不新增事实或实践。当前字符数 ${count}，目标 ${minChars}–${maxChars}。\n问题:${JSON.stringify(quality.issues||[])}\n事实基座:${JSON.stringify(fact)}\n\n教程:\n${final}`,maxTokens);
    final=applyTitle(clean(repair.content),selectedTitle);quality=await gate('recheck');count=tutorialVisibleChars(final);
  }
  if(count<minChars||count>maxChars)onProgress(`字数警告：${label}有 ${count} 个可见字符，不在 ${minChars}–${maxChars} 字区间，可稍后在编辑器手动删减，流程继续`);
  const configuredGate=evaluateConfiguredGates(runtime.config,{factBase:fact,output:final,visibleChars:count});
  let visualPlanPath=null, imagePlanPath=null;
  if(!configuredGate.pass){
    quality=mergeConfiguredGateIssues(quality,configuredGate);
    onProgress(`配置门禁未通过：保留可编辑${label}稿并标记待审，跳过自动配图`);
  }
  const finalPath=path.join(workdir,'09-FINAL.md'),gatePath=path.join(workdir,'08-quality-gate.json');
  const title=final.match(/^#\s+(.+)$/m)?.[1]?.trim()||fact.topic;
  const finalTitleGate=evaluateFinalTitleGate({article:final,title,titlePlan,accountContext,recentTitles});
  const finalTitleLint=finalTitleGate.titleLint;
  const titleGateFailure=finalTitleGate.issue;
  if(titleGateFailure)quality={...quality,pass:false,issues:[...(quality.issues||[]),titleGateFailure]};
  writeFile(finalPath,final);writeFile(gatePath,JSON.stringify(quality,null,2));writeFile(titleLintPath,JSON.stringify(finalTitleLint,null,2));
  store.saveDocument({batchId,candidateId,kind:'draft',title,content:draft,filePath:draftPath,status:'draft'});
  store.saveDocument({batchId,candidateId,kind:'final',title,content:final,filePath:finalPath,status:quality.pass?'finalized':'needs_review'});
  if (quality.pass && configuredGate.pass) {
    const source = fs.readFileSync(finalPath,'utf8');

    onProgress(`${label} 7/7 自动配图：先插入 Mermaid/ECharts 图表，再规划手动供图占位`);
    const illustration=await illustrateArticle({ workdir,
      gateway,store,provider,batchId,candidateId,markdown:source,factBase:JSON.stringify(fact),
      workspaceRoot,maxOutputTokens:Math.min(8000,providerConfig.maxOutputTokens),
      imageSkillPrompt:loadSkillBundle({workspaceRoot,skillName:'article-image-placeholders'}).prompt,
      onProgress,
    });

    visualPlanPath=path.join(workdir,'09-visual-plan.json');
    writeFile(visualPlanPath,JSON.stringify(illustration.visualPlan,null,2));
    imagePlanPath=writeArticleImagePlan(workdir,source,illustration.markdown,finalPath);
  }
  const trace={rootRunId,workflowRunId,stageId:'tutorial-pipeline'};
  if(imagePlanPath)artifact(store,batchId,candidateId,'配图规划文章',path.basename(imagePlanPath),imagePlanPath,trace);
  artifact(store,batchId,candidateId,'自主写作初稿','04-draft.md',draftPath,trace);artifact(store,batchId,candidateId,'自主写作质量门禁','08-quality-gate.json',gatePath,trace);if(visualPlanPath)artifact(store,batchId,candidateId,'图表规划','09-visual-plan.json',visualPlanPath,trace);artifact(store,batchId,candidateId,'文章终稿','09-FINAL.md',finalPath,trace);
  artifact(store,batchId,candidateId,'标题候选','03-titles.md',titlePath,trace);artifact(store,batchId,candidateId,'自然化稿','05-humanized.md',humanPath,trace);
  artifact(store,batchId,candidateId,'标题策略校验','03-title-lint.json',titleLintPath,trace);
  artifact(store,batchId,candidateId,'审阅修订稿','06-reviewed.md',reviewedPath,trace);artifact(store,batchId,candidateId,'SEO 优化稿','08-seo-optimized.md',seoPath,trace);
  store.updateBatch(batchId,{stage:'typeset',status:'review'});onProgress(`${label}成稿完成：${count} 个可见字符`);
  return {candidateId,workdir,finalPath,title,visibleChars:count,needsEditorialReview:!quality.pass,publicationReady:quality.pass};
}
