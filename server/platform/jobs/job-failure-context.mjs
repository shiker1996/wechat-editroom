import path from 'node:path';
import { batchArticlesDir, candidateArticleDir } from '../core/workspace-paths.mjs';

const JOB_STAGE_LABELS = Object.freeze({
  article: 'article-pipeline', 'article-review': 'article-review', daily: 'daily-pipeline', tutorial: 'tutorial-pipeline',
});

/** 任务失败时给出阶段和工作目录提示；放在 manager 外，保持任务管理器与业务类型解耦。 */
export function jobFailureContext({ store, job, config } = {}) {
  const stage = JOB_STAGE_LABELS[job?.type] || String(job?.type || '');
  try {
    const batch = store?.getBatch?.(job.batchId);
    const workspaceRoot = config?.workspaceRoot || process.cwd();
    if (batch) {
      if (job.type === 'daily') return { stage, artifactPath: path.join(batchArticlesDir(workspaceRoot, batch), 'daily') };
      if (job.candidateId != null) {
        const candidate = store.getCandidate?.(job.candidateId);
        if (candidate) return { stage, artifactPath: candidateArticleDir(workspaceRoot, batch, candidate) };
      }
    }
  } catch { /* 失败路径只做 best-effort 提示，不影响原始错误 */ }
  return { stage, artifactPath: '' };
}
