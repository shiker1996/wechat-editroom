import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { editorialPlaybookContentHash, resolveEditorialPlaybook } from '../../../shared/domain/editorial-playbook.mjs';
import { revalidateTitleAfterReview, selectRecentTitleWindow, titleGateIssue } from '../domain/title-strategy.mjs';
import { extractArticleTitle } from '../domain/publication-compliance.mjs';

/** 不同文章类型的最终标题校验文件名与生成阶段保持一致。 */
export function titleLintArtifactName(documentKind = '') {
  return String(documentKind || '').startsWith('daily-') ? '02-title-lint.json' : '03-title-lint.json';
}

/**
 * 生成、重新审核、人工确认共用的最终标题门禁。
 * 始终用当前账号 Playbook 重新检查正文里的实际标题，并记录所用策略的内容哈希。
 */
export function evaluateFinalTitleGate({ article = '', title = '', titlePlan = null, accountContext = {}, recentTitles = [] } = {}) {
  const playbook = resolveEditorialPlaybook(accountContext);
  const finalTitle = String(title || extractArticleTitle(article) || '').trim();
  const evaluated = revalidateTitleAfterReview(titlePlan || {}, finalTitle, { playbook, recentTitles });
  const titleLint = {
    ...evaluated.titleLint,
    policy: { source: 'current-account-context', contentHash: editorialPlaybookContentHash(playbook) },
  };
  return { title: finalTitle, titleLint, issue: titleGateIssue(titleLint), titlePlan: evaluated };
}

/** 按文稿所属批次/候选取同账号近期终稿标题，自动排除当前文稿自己的旧版本。 */
export function recentTitlesForDocument({ store, document = {}, playbook, candidateCode = undefined } = {}) {
  let code = candidateCode;
  if (code === undefined && document.candidate_row_id != null && typeof store?.getCandidate === 'function') {
    try { code = store.getCandidate(document.candidate_row_id)?.candidate_id || null; } catch { code = null; }
  }
  const limit = playbook?.titleStrategy?.recentWindow ?? 12;
  const documents = typeof store?.listAllDocuments === 'function' ? store.listAllDocuments() : [];
  return selectRecentTitleWindow(documents, { batchId: document.batch_id || '', candidateId: code ?? null, limit });
}

/** 从数据库/工作区上下文计算当前文稿的最终标题门禁结果。 */
export function evaluateDocumentTitleGate({ store, document = {}, workspaceRoot, titlePlan = null, candidateCode = undefined } = {}) {
  const accountContext = getAccountContext({ workspaceRoot });
  const playbook = resolveEditorialPlaybook(accountContext);
  const recentTitles = recentTitlesForDocument({ store, document, playbook, candidateCode });
  const article = document.content || '';
  const title = extractArticleTitle(article) || document.title || '';
  return { ...evaluateFinalTitleGate({ article, title, titlePlan, accountContext, recentTitles }), accountContext, recentTitles };
}
