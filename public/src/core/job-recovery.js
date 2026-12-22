const NEXT_ACTION_LABELS = Object.freeze({
  edit_title: '修改标题',
  edit_content: '修改正文',
  fix_config: '调整配置',
  supplement_materials: '补充来源或材料',
  complete_editorial: '补齐并锁定编辑简报',
  rerun_job: '重新运行任务',
  retry_job: '重试任务',
  recheck_review: '重新审核或人工确认',
  save_document: '保存终稿并完成审核',
  inspect_artifacts: '检查已生成产物',
  inspect_context: '检查输入与创作记录上下文',
});

export function recoveryActionLabel(failure = {}) {
  return NEXT_ACTION_LABELS[failure?.nextAction] || '检查失败原因后处理';
}

/** 单行恢复提示。retryable=false 时明确提示不要直接重跑。 */
export function recoverySummary(jobOrFailure = {}) {
  const failure = jobOrFailure?.failure || jobOrFailure;
  if (!failure || typeof failure !== 'object' || (!failure.reasonCode && !failure.nextAction)) return '';
  const action = recoveryActionLabel(failure);
  const retry = typeof failure.retryable === 'boolean'
    ? (failure.retryable ? '可有限重试' : '无需直接重跑')
    : '';
  return `处理建议：${action}${retry ? ` · ${retry}` : ''}`;
}

export function jobFailureMessage(job = {}) {
  const base = job.error || job.failure?.message || '任务失败';
  const hint = recoverySummary(job);
  return hint ? `${base}（${hint}）` : base;
}

/** 没有结构化 failure 的旧任务保持原有重试入口；有结构时只对 retryable=true 显示重试。 */
export function jobRetryable(job = {}) {
  const failure = job?.failure;
  if (!failure || typeof failure !== 'object' || typeof failure.retryable !== 'boolean') return true;
  return failure.retryable;
}
