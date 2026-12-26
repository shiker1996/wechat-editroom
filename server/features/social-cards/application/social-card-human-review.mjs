import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { auditSocialCardHtmlFit, auditSocialCardHtmlGroup } from './social-card-visual-audit.mjs';
import { automaticLayout, pageFragment } from './social-card-css-repair.mjs';
import { applyGroupRepair, repairInstruction } from './social-card-group-audit.mjs';
import { displayStrings } from './social-card-audit-policy.mjs';
import { parseModelJson } from '../../../platform/llm/model-json.mjs';
import { validateAiVisualScreenshotSet } from './social-card-beautify.mjs';
import { validateSocialCardCopy } from './social-card-copy.mjs';

const active = new Set();
const names = {html:'ai-beautified.html',gate:'ai-beautified-delivery-gate.json',report:'ai-beautify-report.json',output:'ai-beautified-output'};
function read(dir,name,fallback=null) {
  try { return JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')); } catch { return fallback; }
}
function save(dir,name,value) { fs.writeFileSync(path.join(dir,name),JSON.stringify(value,null,2)); }
function state(dir) {
  const gate=read(dir,names.gate), report=read(dir,names.report);
  if (!gate || !report || !fs.existsSync(path.join(dir,names.html))) throw new Error('缺少已生成的图文和审计记录');
  const count=Number(gate.checks?.html?.pageCount || report.pageCount);
  if (!Number.isSafeInteger(count) || count<1 || count>100) throw new Error('图文页数无效');
  const imagePaths=Array.from({length:count},(_,i)=>path.join(dir,names.output,'page-'+String(i+1).padStart(2,'0')+'.png'));
  const copy=fs.existsSync(path.join(dir,'copy.txt'))?fs.readFileSync(path.join(dir,'copy.txt'),'utf8'):'';
  const screenshots=validateAiVisualScreenshotSet(imagePaths,count);
  const copyCheck=validateSocialCardCopy(copy);
  if (!screenshots.valid || !copyCheck.valid || !gate.checks?.html?.valid) throw new Error('请先补齐有效的 HTML、文案和截图');
  return {gate,report,count,imagePaths,copyCheck};
}
export function pageReviewFindings(review,page) {
  const recheck=review?.recheck;
  return [...(review?.findings || []).filter(i=>recheck?.visual!=='completed' || !recheck.pages?.includes(i.page)),
    ...(recheck?.findings || [])].filter(i=>i.page===page && i.message);
}
export async function reviewSocialCardPage({dir,action,page,gateway,batchId,candidateId}) {
  if (active.has(dir)) throw new Error('本组图文正在处理，请稍后再试');
  active.add(dir);
  let temp;
  try {
    const s=state(dir);
    const {gate,report,count,imagePaths,copyCheck}=s;
    if (action==='approve') {
      if (gate.status!=='blocked' || !gate.checks?.visualAudit?.complete) throw new Error('仅可人工通过已完成审计的视觉阻断结果');
      const approval={at:new Date().toISOString(),reason:'编辑人工确认视觉结果',issues:gate.checks.visualAudit.blockingIssues || gate.checks.visualAudit.issues || []};
      gate.manualApproval=approval;
      gate.status='passed'; gate.registered=true; gate.checkedAt=approval.at;
      report.manualApproval=approval; report.status='passed';
      report.deliveryGate={...report.deliveryGate,status:'passed',registered:true,manualApproval:true};
      save(dir,names.report,report); save(dir,names.gate,gate);
      return {status:'passed',manualApproval:true};
    }
    if (action!=='repair' || !Number.isSafeInteger(page) || page<1 || page>count) throw new Error('请选择有效页码');
    const audit=gate.checks?.visualAudit;
    if (!audit?.complete || !audit.pages?.some(p=>p.page===page)) throw new Error('缺少该页的完整审计记录');
    const original=fs.readFileSync(path.join(dir,names.html),'utf8');
    const scheme=read(dir,'external-social-design-scheme.json') || read(dir,'social-design-scheme.json')?.designScheme;
    const plan=read(dir,'card-plan.json');
    const stories=Array.isArray(plan)?plan:plan?.pages;
    if (!Array.isArray(stories) || !stories.length) throw new Error('缺少故事板，无法安全复测');
    const pageIssues=(audit.issues || []).filter(i=>i.page===page);
    const alreadyApplied=(gate.pageRepairs || []).some(r=>r.page===page && r.reviewSuggestionsApplied);
    const findings=alreadyApplied ? [] : pageReviewFindings(audit.modelReview,page);
    let proposal=automaticLayout(original,{...audit,
      issues:(audit.issues || []).filter(i=>i.page===page),
      advisories:(audit.advisories || []).filter(i=>i.page===page),
      pages:audit.pages.filter(p=>p.page===page)},scheme);
    if (!pageIssues.length && !findings.length && !proposal.changed.includes(page)) {
      throw new Error('该页没有待处理的审计问题');
    }
    let usedModel=false;
    if (findings.length || !proposal.changed.includes(page)) {
      if (!gateway?.complete) throw new Error('该页需要 AI 修复，请配置图文生成模型');
      const input={page,story:displayStrings(stories[page-1] || {}),
        html:pageFragment(proposal.html,page).content,issues:pageIssues.map(i=>i.message),
        reviewSuggestions:findings.map(({message,repair})=>({message,repair}))};
      const result=await gateway.complete({provider:report.model?.provider || gateway.config?.defaultProvider,
        batchId,candidateId,purpose:'social-card-single-page-repair',maxOutputTokens:12000,
        thinking:false,temperature:0.1,jsonMode:true,
        messages:[{role:'system',content:repairInstruction+' 优先处理本页审稿建议中的可核实问题。纯视觉修复必须逐字保留可见正文。'},
          {role:'user',content:JSON.stringify({pages:[input]})}]});
      proposal=applyGroupRepair(proposal.html,new Set([page]),parseModelJson(result).pages);
      usedModel=true;
    }
    const baseline=usedModel ? await auditSocialCardHtmlFit({
      htmlPath:path.join(dir,names.html),width:audit.canvas?.width || 375,height:audit.canvas?.height || 667,
      storyboardPages:stories,designScheme:scheme,expectedParadigmId:scheme?.paradigmId || '',requireDesignScheme:!!scheme
    }) : null;
    temp=path.join(dir,'.page-repair-'+randomUUID());
    fs.mkdirSync(temp);
    const htmlPath=path.join(temp,names.html), pngPath=path.join(temp,path.basename(imagePaths[page-1]));
    fs.writeFileSync(htmlPath,proposal.html);
    const structure=auditSocialCardHtmlGroup({htmlPath,expectedPageCount:count});
    if (!structure.valid) throw new Error('修复后的页面结构无效，原产物已保留');
    const updated=await auditSocialCardHtmlFit({
      htmlPath,width:audit.canvas?.width || 375,height:audit.canvas?.height || 667,
      storyboardPages:stories,designScheme:scheme,expectedParadigmId:scheme?.paradigmId || '',requireDesignScheme:!!scheme,
      capturePage:(n,png)=>{if(n===page) fs.writeFileSync(pngPath,png);}
    });
    if (updated.status==='error' || updated.pageCount!==count || !fs.existsSync(pngPath)) throw new Error('单页修复复测失败，原产物已保留');
    updated.complete=true;
    const trialPaths=imagePaths.map((p,i)=>i===page-1?pngPath:p);
    const screenshots=validateAiVisualScreenshotSet(trialPaths,count);
    if (!screenshots.valid) throw new Error('修复截图校验失败，原产物已保留');
    const oldCount=(audit.blockingIssues || audit.issues || []).filter(i=>i.page===page).length;
    const newCount=updated.blockingIssues.filter(i=>i.page===page).length;
    const otherIssues=updated.blockingIssues.filter(i=>i.page!==page);
    if ((oldCount>0 && (newCount>oldCount || (!usedModel && newCount===oldCount))) || (oldCount===0 && newCount>0) || otherIssues.some(i=>!(audit.blockingIssues || audit.issues || []).some(old=>old.code===i.code && old.page===i.page))) throw new Error('修复未改善该页审计，原产物已保留');
    const factEdit=pageIssues.some(i=>i.code?.startsWith('VISIBLE_')) || findings.some(i=>i.repair==='fact');
    if (baseline && (baseline.status==='error' || baseline.pages.length!==updated.pages.length ||
      updated.pages.some((p,i)=>!(p.page===page && factEdit) && p.layoutText!==baseline.pages[i]?.layoutText))) {
      throw new Error('修复改变了未授权的正文内容，原产物已保留');
    }
    if (audit.modelReview) updated.modelReview={...audit.modelReview,reviewedBeforeRepair:true};
    fs.copyFileSync(htmlPath,path.join(dir,names.html));
    fs.copyFileSync(pngPath,imagePaths[page-1]);
    const passed=updated.blockingIssues.length===0;
    const entry={page,at:new Date().toISOString(),before:oldCount,after:newCount,reviewSuggestionsApplied:usedModel && findings.length>0};
    delete gate.manualApproval; delete report.manualApproval;
    gate.pageRepairs=[...(gate.pageRepairs || []),entry];
    gate.status=passed?'passed':'blocked'; gate.registered=passed; gate.previewAvailable=!passed; gate.checkedAt=entry.at;
    gate.checks={...gate.checks,copy:copyCheck,screenshots:{...screenshots,images:imagePaths},visualAudit:updated};
    gate.reason=passed?undefined:updated.blockingIssues.map(i=>i.message).join('；');
    report.status=passed?'passed':'delivery-blocked'; report.previewAvailable=!passed;
    report.visualAudit=updated; report.pageRepairs=gate.pageRepairs;
    report.deliveryGate={...report.deliveryGate,status:gate.status,registered:passed,reason:gate.reason};
    save(dir,names.report,report); save(dir,names.gate,gate);
    return {status:gate.status,page,remaining:updated.blockingIssues.length};
  } finally {
    if(temp) fs.rmSync(temp,{recursive:true,force:true});
    active.delete(dir);
  }
}
