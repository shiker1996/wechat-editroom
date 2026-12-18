import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { batchArticlesDir, candidateArticleDir } from '../../../platform/core/workspace-paths.mjs';
import { createPipelineFailure } from '../../../shared/domain/pipeline-failure.mjs';
import { evaluateDocumentTitleGate, titleLintArtifactName } from './article-title-gate.mjs';

function contentHash(content) {
  return crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex');
}

function normalizeDocumentContent(content) {
  return String(content ?? '').replace(/\r\n/g, '\n').trimEnd();
}

/** 普通保存永远不授予发布就绪资格；final/daily-final 保存后必须重新审核或人工确认。 */
export function normalizeDocumentSaveState(kind = 'draft') {
  const finalKind = kind === 'final' || kind === 'daily-final';
  return { status: finalKind ? 'needs_review' : 'draft', reviewState: 'unverified' };
}

/**
 * 排版前的统一门禁：
 * 1) 当前正文有对应的终稿文档与已保存文件，且二者一致；
 * 2) 审核状态属于当前正文哈希（passed/confirmed 且 reviewed_content_hash 匹配）；
 * 3) 用共享账号标题门禁复验最终标题。
 * 返回结构化 failure，排版入口（内部任务、API、外部提交）都使用同一判断。
 */
export function evaluateTypesetEligibility({ store, batchId, candidateId = null, documentKind = null, workspaceRoot, persistLint = true } = {}) {
  const daily = documentKind === 'daily-final';
  const kind = daily ? 'daily-final' : 'final';
  const batch = store?.getBatch?.(batchId);
  const candidate = daily ? null : (candidateId == null ? null : store?.getCandidate?.(candidateId));
  if (!batch || (!daily && (!candidate || candidate.batch_id !== batchId))) {
    const failure = createPipelineFailure({ reasonCode: 'TYPESET_SOURCE_MISSING', stage: 'typeset', retryable: false,
      nextAction: 'inspect_context', message: '待排版文稿不存在或不属于当前批次' });
    return { eligible: false, failure, finalPath: '', workdir: '' };
  }
  const workdir = daily ? path.join(batchArticlesDir(workspaceRoot, batch), 'daily') : candidateArticleDir(workspaceRoot, batch, candidate);
  const finalPath = daily ? path.join(workdir, '03-FINAL.md') : path.join(workdir, '09-FINAL.md');
  const document = store.getDocument?.(batchId, daily ? null : candidate.id, kind) || null;
  const fail = (reasonCode, nextAction, message, extra = {}) => ({
    eligible: false, workdir, finalPath, document,
    failure: createPipelineFailure({ reasonCode, stage: 'typeset', retryable: false, nextAction,
      message, artifactPath: finalPath, documentId: document?.id ?? null, ...extra }),
  });

  if (!document || !String(document.content ?? '').trim()) {
    return fail('FINAL_DOCUMENT_MISSING', 'save_document', '缺少可排版的终稿记录，请先在编辑器保存终稿并完成审核');
  }
  if (!fs.existsSync(finalPath)) {
    return fail('FINAL_DOCUMENT_MISSING', 'save_document', `缺少 ${path.basename(finalPath)}，请先在编辑器保存终稿并完成审核`);
  }
  const fileContent = fs.readFileSync(finalPath, 'utf8');
  if (normalizeDocumentContent(document.content) !== normalizeDocumentContent(fileContent)) {
    return fail('FINAL_CONTENT_OUT_OF_SYNC', 'save_document', '终稿文件与当前保存的正文不一致，请先重新保存终稿并审核');
  }
  const hash = contentHash(document.content);
  const reviewState = String(document.review_state || '').trim();
  const ready = document.status === 'finalized' && ['passed', 'confirmed'].includes(reviewState);
  if (!ready) {
    return fail('REVIEW_REQUIRED', 'recheck_review', '终稿尚未通过当前正文的审核或人工确认，请先重新审核/确认后再排版');
  }
  if (String(document.reviewed_content_hash || '') !== hash) {
    return fail('REVIEW_HASH_MISMATCH', 'recheck_review', '审核记录与当前正文不一致，请对当前正文重新审核后再排版');
  }
  if (reviewState === 'confirmed' && document.review_acknowledgement_json) {
    try {
      const ack = JSON.parse(document.review_acknowledgement_json);
      if (ack?.contentHash && ack.contentHash !== hash) {
        return fail('REVIEW_HASH_MISMATCH', 'recheck_review', '人工确认记录与当前正文不一致，请重新审核并确认后再排版');
      }
    } catch { /* 旧记录解析失败时仍以 reviewed_content_hash 校验为准 */ }
  }

  const titleGate = evaluateDocumentTitleGate({ store, document, workspaceRoot });
  // 把本次复验结果写回与生成阶段相同的 lint 文件，确保后续报告与确认跟随最终正文。
  if (persistLint) try {
    const lintPath = path.join(workdir, titleLintArtifactName(kind));
    fs.mkdirSync(path.dirname(lintPath), { recursive: true });
    fs.writeFileSync(lintPath, `${JSON.stringify(titleGate.titleLint, null, 2)}\n`, 'utf8');
    if (typeof store.upsertArtifact === 'function') {
      const stat = fs.statSync(lintPath);
      store.upsertArtifact({ batchId, candidateId: candidate?.id ?? null, kind: '标题策略校验', name: path.basename(lintPath),
        path: lintPath, size: stat.size, modifiedAt: stat.mtime.toISOString(), rootRunId: null, workflowRunId: null, stageId: 'typeset' });
    }
  } catch { /* lint 文件落盘失败不改变本次确定性检查结果 */ }
  if (titleGate.issue) {
    return fail('TITLE_GATE_FAILED', 'edit_title', titleGate.issue.message, { issues: [titleGate.issue] });
  }

  return { eligible: true, workdir, finalPath, document, titleGate, contentHash: hash };
}
