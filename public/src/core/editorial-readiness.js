// 编辑室就绪判定的唯一实现：浏览器成稿门禁与服务端预检/锁题共用。
// 读者后果与利益/责任冲突可由规划阶段提出草案，不作为每篇文章的作者问答门禁。

export const WRITING_STANCES = Object.freeze(['report', 'analysis', 'opinion']);

function normalizeResearchPoints(value) {
  let parsed = value;
  if (typeof value === 'string') {
    const raw = value.trim();
    if (!raw) return [];
    try { parsed = JSON.parse(raw); } catch { return [{ statement: raw }]; }
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  return list.map((item) => {
    if (typeof item === 'string') return item.trim() ? { statement: item.trim() } : null;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const statement = String(item.statement || item.question || item.relationship_statement || item.label || '').trim();
    return statement ? { ...item, statement } : null;
  }).filter(Boolean).slice(0, 32);
}

function researchPointsComplete(value) { return normalizeResearchPoints(value).length > 0; }

const PLACEHOLDER_PATTERN=/(?:待定|未定|待确认|待锁定|暂无|尚未|需作者|待作者|待主线|未明确|TBD)/i;
const PLACEHOLDER_MAX_LENGTH=30;
export function substantiveDecision(value){
  const text=String(value??'').trim();
  return Boolean(text)&&!(text.length<=PLACEHOLDER_MAX_LENGTH&&PLACEHOLDER_PATTERN.test(text));
}

const GENERIC_FACTS_PATTERN=/^(?:已确认(?:该事件)?的?(?:事实|事实链条)|事实链条|已确认事实|见上文|同上)[。；：:\s]*$/u;
const RESEARCH_SIGNAL_PATTERN=/(?:反常|异常|矛盾|冲突|利益|成本|责任|发散|前后|回应|对比|趋势|连续|变化|差异|突变|越界|失效|配置错误|奖励破解)/u;
const RESEARCH_ANCHOR_PATTERN=/(?:事件|报道|来源|两起|多起|同一|[0-9]{1,4}\s*[年月日./-]|[0-9]+\s*[·.]\s*[0-9]+)/u;

export function researchBasisDecision(value){
  return !researchBasisValidationMessage(value);
}

export function researchBasisValidationMessage(value){
  const text=String(value??'').trim();
  const issues=[];
  if(!substantiveDecision(text))issues.push('内容不能为空，且不能使用“待定/未定/待确认”等占位表述');
  if(!RESEARCH_SIGNAL_PATTERN.test(text))issues.push('需要写明研判关系，例如“反常、利益冲突、成本、前后变化、回应、对比、趋势”等');
  if(!RESEARCH_ANCHOR_PATTERN.test(text))issues.push('需要引用具体锚点，例如事件、来源、报道、两起事件或明确日期');
  return issues.length?issues.join('；'):'';
}

export function confirmedFactsDecision(value){
  const text=String(value??'').trim();
  return substantiveDecision(text)&&!GENERIC_FACTS_PATTERN.test(text);
}

function requiredForField(field,{editorial={}}={}){
  if(field.key==='author_opinions')return String(editorial.writing_stance||'').toLowerCase()==='opinion';
  return field.required;
}

export const EDITORIAL_FIELDS=Object.freeze([
  {key:'writing_stance',label:'写作立场',required:false,scope:'editorial'},
  {key:'confirmed_facts',label:'已确认事实',required:true,scope:'editorial'},
  {key:'author_opinions',label:'明确观点',required:false,scope:'editorial'},
  {key:'angle',label:'写作角度',required:true,scope:'candidate'},
  {key:'thesis',label:'锁定命题',required:true,scope:'candidate'},
  {key:'evidence_boundary',label:'论点—论据对应与证据边界',required:true,scope:'editorial'},
  {key:'adopted_research_points',label:'采用的研判拓展点',required:false,scope:'editorial'},
  {key:'research_basis',label:'采用的研判主线',required:false,scope:'editorial'},
  {key:'reader_consequence',label:'读者后果',required:false,scope:'editorial'},
  {key:'conflict',label:'利益/责任冲突',required:false,scope:'editorial'},
  {key:'forbidden_claims',label:'禁止写入',required:true,allowEmpty:true,scope:'editorial'},
  {key:'confirmed_experiences',label:'已确认实践',required:false,scope:'editorial'},
  {key:'rejected_angles',label:'否定角度/反证边界',required:false,scope:'editorial'},
  {key:'reader_action',label:'读者行动依据',required:false,scope:'editorial'},
]);

export function resolveEditorialMode(candidate={}){
  const explicit=String(candidate.editorial_mode||candidate.editorialMode||'').trim();
  if(explicit==='manual')return 'manual';
  const researchContext=candidate.research_context||candidate.researchContext;
  const coverage=String(candidate.research_coverage||candidate.researchCoverage||researchContext?.candidate_coverage||'').trim();
  return coverage==='covered'?'research':'manual';
}

export function editorialFieldComplete(field,value){
  if(field.key==='writing_stance'){const normalized=String(value??'').trim().toLowerCase();return !normalized||WRITING_STANCES.includes(normalized);}
  if(field.key==='research_basis')return researchBasisDecision(value);
  if(field.key==='confirmed_facts')return confirmedFactsDecision(value);
  if(field.key==='adopted_research_points')return researchPointsComplete(value);
  return field.allowEmpty&&!String(value??'').trim()||substantiveDecision(value);
}

export function evaluateEditorialReadiness({candidate={},editorial={}}={}){
  const mode=resolveEditorialMode(candidate);
  const materialBrief=editorial.material_brief&&typeof editorial.material_brief==='object'?editorial.material_brief:{};
  const fields=EDITORIAL_FIELDS.map((field)=>{
    const source=field.scope==='candidate'?candidate:editorial;
    const rawSource=field.scope==='editorial'&&['reader_consequence','conflict','reader_action'].includes(field.key)
      ? {...materialBrief,...editorial}
      : source;
    const rawValue=field.key==='adopted_research_points'
      ? normalizeResearchPoints(rawSource[field.key])
      : String(rawSource[field.key]??'').trim();
    const value=field.key==='adopted_research_points'
      ? rawValue.map((item)=>item.statement).join('；')
      : rawValue;
    const required=requiredForField(field,{editorial});
    return {...field,required,value,rawValue,ok:editorialFieldComplete(field,rawValue)};
  });
  const missing=fields.filter((field)=>field.required&&!field.ok).map((field)=>field.label);
  const recommendedMissing=fields.filter((field)=>!field.required&&!field.ok&&['reader_consequence','conflict'].includes(field.key)).map((field)=>field.label);
  return {ready:missing.length===0,missing,recommendedMissing,fields,mode};
}
