import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { budgetCardPlan, layoutAuditFailureMessage, normalizeCoverTitleLines, underfilledDensityTier } from '../rendering/social-card-plan.mjs';
import { compileTemplateAwareCardPlan, estimateSocialCardPageLoad, normalizeEventStoryboardPages, normalizeRepositoryStoryboardPages, scaleSocialCardCapacityProfile } from '../rendering/social-card-reflow.mjs';
import { applySocialCardRestructureOperations, buildDeterministicSocialCardRestructureOperations, cardPlanHash, socialCardRepairStateSignature, structuralLayoutPages } from '../rendering/social-card-repair-policy.mjs';
import { applySocialCardContentPlannerOperations, applySocialCardContentPlannerOperationsPartial, buildSocialCardContentPlannerPrompt, buildSocialCardPlannerComponentPool, partitionSocialCardContentPlannerOperationsBySchema, validateSocialCardContentPlannerSchema } from './social-card-content-planner.mjs';
import { SOCIAL_CARD_LAYOUTS } from '../rendering/social-card-layout.mjs';
import { describeCardLayouts, normalizeCardComposition } from '../rendering/social-card-composition.mjs';
import { cardPlanRepairStructureIssues } from '../rendering/storyboard-content.mjs';
import { socialCardPageBudget, socialCardPageBudgetMessage } from '../rendering/social-card-page-budget.mjs';
import { acceptSoftDensityOnlyLayoutReport, adaptiveContentPageIndexes, softDensityPageIndexes } from '../rendering/social-card-pipeline-contracts.mjs';
// 交付门禁继续报告“配套文案话题标签不足”，实现已下沉到渲染契约模块。
import { cleanCardPlanJson, renderStoryboardHtml } from '../rendering/presentation.mjs';

export { CARD_PLAN_BLOCK_BUDGET, CARD_PLAN_PAGE_ITEM_BUDGET, budgetCardPlan, cardPageDensity, deterministicCoverTitleLines, layoutAuditFailureMessage, normalizeCoverTitleLines, underfilledDensityTier, underfilledPageIndexes } from '../rendering/social-card-plan.mjs';
export { resolveCardLayout, resolveCardLayoutDecision } from '../rendering/social-card-layout.mjs';
export { SOCIAL_CARD_LAYOUTS };
export { inferCardPageRole, SOCIAL_CARD_COMPOSITION_MODES, SOCIAL_CARD_PAGE_ROLES, stableCardCompositionSeed } from '../rendering/social-card-role.mjs';
export { describeCardLayouts, normalizeCardComposition, resolveCardCompositionDecision } from '../rendering/social-card-composition.mjs';
export { cardPlanRepairStructureIssues } from '../rendering/storyboard-content.mjs';
export { compileTemplateAwareCardPlan, estimateSocialCardPageLoad, normalizeEventStoryboardPages, normalizeRepositoryStoryboardPages, scaleSocialCardCapacityProfile } from '../rendering/social-card-reflow.mjs';
export { applySocialCardRestructureOperations, buildDeterministicSocialCardRestructureOperations, buildDeterministicSocialCardPageCapOperations, cardPlanHash, classifySocialCardLayoutIssue, socialCardRepairStateSignature, structuralLayoutPages, validateSocialCardRestructureOperations } from '../rendering/social-card-repair-policy.mjs';
export { socialCardPageBudget, socialCardPageBudgetMessage, socialCardPageBudgetStatus } from '../rendering/social-card-page-budget.mjs';
export { applySocialCardContentPlannerOperations, applySocialCardContentPlannerOperationsPartial, buildSocialCardContentPlannerPrompt, buildSocialCardPlannerComponentPool, partitionSocialCardContentPlannerOperationsBySchema, validateSocialCardContentPlannerOperations, validateSocialCardContentPlannerSchema } from './social-card-content-planner.mjs';
export { acceptSoftDensityOnlyLayoutReport, adaptiveContentPageIndexes, softDensityPageIndexes } from '../rendering/social-card-pipeline-contracts.mjs';
export { cleanCardPlanJson, renderStoryboardHtml };

const execFileAsync = promisify(execFile);

export const SOCIAL_CARD_STAGE_CONTRACT = Object.freeze([
  { id:'facts', skill:'fixed-program' },
  { id:'planning', skill:'storyboard-selection' },
  { id:'generation', skill:'xiaohongshu-article-generator' },
  { id:'layout-audit', skill:'xiaohongshu-article-generator' },
  { id:'screenshots', skill:'html-pages-to-images' },
  { id:'delivery-gate', skill:'fixed-program' },
]);

export async function runAudit(script, htmlPath, reportPath, cwd, { page = null } = {}) {
  if(fs.existsSync(reportPath))fs.unlinkSync(reportPath);
  try {
    const args = [script, htmlPath, '--json', reportPath];
    if(Number.isInteger(page) && page > 0) args.push('--page', String(page));
    await execFileAsync(process.execPath, args, { cwd, windowsHide:true, timeout:120000, maxBuffer:2_000_000 });
  } catch (error) {
    // 审计脚本对"布局未通过"以退出码 1 返回、但会先写出报告文件：
    // 报告已生成时不算执行失败，交给修复循环处理；只有连报告都没产出才是真失败
    if (!fs.existsSync(reportPath)) throw new Error(String(error.stderr || error.stdout || error.message).trim());
  }
  if(!fs.existsSync(reportPath))throw new Error('布局审计未生成本轮报告');
  return JSON.parse(fs.readFileSync(reportPath, 'utf8'));
}

export function reconcileSocialCardDynamicFillAuditWithFinalReport(audit, report) {
  if (!audit || typeof audit !== 'object') return audit;
  const reportPages = new Map((Array.isArray(report?.pages) ? report.pages : []).map((page) => [Number(page?.page), page]));
  const pages = (Array.isArray(audit.pages) ? audit.pages : []).map((page) => {
    const observed = Number(reportPages.get(Number(page?.page))?.utilization);
    if (!Number.isFinite(observed)) return page;
    const observedUtilization = observed / 100;
    const target = Number(page?.targetUtilization);
    const targetReached = Number.isFinite(target) && observedUtilization >= target;
    const accepted = Number(page?.acceptedOperations) || 0;
    const rejected = Array.isArray(page?.rejectedOperations) ? page.rejectedOperations.length : 0;
    const stopReason = targetReached
      ? 'target_utilization_reached'
      : accepted > 0
        ? 'continue_next_round'
        : rejected > 0
          ? 'all_candidates_rejected'
          : 'no_safe_candidate';
    return {
      ...page,
      estimatedUtilization: Number.isFinite(Number(page?.estimatedUtilization)) ? Number(page.estimatedUtilization) : Number(page?.utilizationAfter),
      observedUtilization,
      utilizationAfter: observedUtilization,
      stopReason,
      stopReasonSource: 'final-layout-report',
    };
  });
  const stopReason = pages.length && pages.every((page) => page.stopReason === 'target_utilization_reached')
    ? 'target_utilization_reached'
    : pages.some((page) => page.stopReason === 'continue_next_round')
      ? 'continue_next_round'
      : pages.some((page) => page.stopReason === 'all_candidates_rejected')
        ? 'all_candidates_rejected'
        : pages.length && pages.every((page) => page.stopReason === 'no_safe_candidate')
          ? 'no_safe_candidate'
          : audit.stopReason || 'no_target_page';
  return { ...audit, pages, stopReason, observedFromFinalLayout: true };
}
