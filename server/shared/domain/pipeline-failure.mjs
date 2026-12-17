/**
 * 流水线结构化失败与恢复动作。领域层/任务层只返回稳定的枚举，
 * 界面不要从异常文案里猜下一步该做什么。
 */

export const PIPELINE_NEXT_ACTIONS = Object.freeze([
  'edit_title', 'edit_content', 'fix_config', 'supplement_materials', 'complete_editorial',
  'rerun_job', 'retry_job', 'recheck_review', 'save_document', 'inspect_artifacts', 'inspect_context',
]);

function text(value, max = 2000) { return String(value ?? '').trim().slice(0, max); }
function normalizeAttempts(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }

export function createPipelineFailure({
  reasonCode = 'JOB_FAILED', stage = '', message = '', retryable = false, nextAction = 'inspect_artifacts',
  artifactPath = '', documentId = null, attempts = {}, issues = [],
} = {}) {
  const action = PIPELINE_NEXT_ACTIONS.includes(nextAction) ? nextAction : 'inspect_artifacts';
  return {
    reasonCode: text(reasonCode, 80) || 'JOB_FAILED', stage: text(stage, 80), message: text(message),
    retryable: retryable === true, nextAction: action, artifactPath: text(artifactPath, 1000),
    documentId: documentId == null ? null : documentId, attempts: normalizeAttempts(attempts),
    issues: Array.isArray(issues) ? issues.slice(0, 50) : [],
  };
}

/**
 * 将未结构化的异常归类为可执行的恢复信息。显式 error.failure 优先；
 * 其余按常见前置条件/系统错误分类，无法判断时保守地要求检查产物，不自动重试。
 */
export function classifyPipelineFailure(error, { stage = '', artifactPath = '', documentId = null, attempts = {} } = {}) {
  if (error?.failure && typeof error.failure === 'object') {
    const explicit = error.failure;
    return createPipelineFailure({
      ...explicit, message: explicit.message || error?.message || '', stage: explicit.stage || stage,
      artifactPath: explicit.artifactPath || artifactPath, documentId: explicit.documentId ?? documentId,
      attempts: { ...attempts, ...normalizeAttempts(explicit.attempts) },
    });
  }
  const message = text(error?.message || error || '任务失败');
  const status = Number(error?.status ?? error?.statusCode ?? 0);
  let reasonCode = 'JOB_FAILED', retryable = error?.retryable === true, nextAction = 'inspect_artifacts';
  if (/标题策略校验未通过|TITLE_GATE_FAILED/.test(message)) {
    reasonCode = 'TITLE_GATE_FAILED'; nextAction = 'edit_title';
  } else if (/配置门禁未通过|配置.*冲突|config.*(?:conflict|invalid)/i.test(message)) {
    reasonCode = 'CONFIG_GATE_FAILED'; nextAction = 'fix_config';
  } else if (/简报.*(?:未锁定|锁定)|必须先完成编辑会|编辑底稿未就绪|brief_status|未完成编辑会/.test(message)) {
    reasonCode = 'BRIEF_NOT_READY'; nextAction = 'complete_editorial';
  } else if (/事实门禁未通过|未核验|缺少.*(?:来源|事实)|来源.*缺失|事实材料.*(?:缺失|不足)|未找到.*来源/.test(message)) {
    reasonCode = 'FACTS_UNVERIFIED'; nextAction = 'supplement_materials';
  } else if (status === 429 || status >= 500 || /\b(?:429|500|502|503|504|529)\b|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|network|rate limit/i.test(message)) {
    reasonCode = 'PROVIDER_TRANSIENT'; retryable = true; nextAction = 'retry_job';
  } else if (/模型返回|未返回|无效.*JSON|JSON.*(?:无效|格式)|Unexpected token|JSON\.parse|格式错误|invalid json/i.test(message)) {
    reasonCode = 'MODEL_OUTPUT_INVALID'; retryable = true; nextAction = 'rerun_job';
  } else if (/配置.*(?:无效|错误|缺少)|缺少.*配置|未配置.*(?:模型|provider)/i.test(message)) {
    reasonCode = 'CONFIG_INVALID'; nextAction = 'fix_config';
  } else if (/不存在|未找到|不能为空|为空，无法/.test(message)) {
    reasonCode = 'INPUT_NOT_FOUND'; nextAction = 'inspect_context';
  } else if (error?.code === 'JOB_CANCELLED') {
    reasonCode = 'JOB_CANCELLED'; nextAction = 'rerun_job'; retryable = true;
  }
  return createPipelineFailure({ reasonCode, stage, message, retryable, nextAction, artifactPath, documentId, attempts });
}

/** 给异常附加结构化 failure；message 保持原样，便于现有日志和界面继续工作。 */
export function withPipelineFailure(error, context = {}) {
  const source = error instanceof Error ? error : new Error(String(error || '任务失败'));
  if (!source.failure) source.failure = classifyPipelineFailure(source, context);
  return source;
}
