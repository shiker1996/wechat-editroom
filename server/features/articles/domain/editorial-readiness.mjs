// 浏览器成稿门禁、服务端预检和锁题共用同一份纯逻辑，避免两端判断漂移。
export {
  EDITORIAL_FIELDS,
  WRITING_STANCES,
  confirmedFactsDecision,
  editorialFieldComplete,
  evaluateEditorialReadiness,
  researchBasisDecision,
  researchBasisValidationMessage,
  resolveEditorialMode,
  substantiveDecision,
} from '../../../../public/src/core/editorial-readiness.js';
