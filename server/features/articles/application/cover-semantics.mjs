
const MOTIF_KINDS=new Set(['circuit','network','brackets','signal','chart','orbit']);

const clean=(value,max=80)=>String(value||'').replace(/\s+/g,' ').trim().slice(0,max);
const cleanList=(value,{maxItems=4,maxLength=32}={})=>{
  const result=[];
  for(const item of Array.isArray(value)?value:[]){
    const cleaned=clean(item,maxLength);
    if(cleaned&&!result.includes(cleaned))result.push(cleaned);
    if(result.length>=maxItems)break;
  }
  return result;
};

// AI 只提供受限语义建议；这里把它收敛为标题原文子串和内置 SVG 名称。
export function normalizeCoverSemantics(raw,{title='',lineText=title}={}){
  const sourceTitle=String(title||'');
  const renderableTitle=String(lineText||sourceTitle);
  const highlightTerms=[];
  for(const value of Array.isArray(raw?.highlightTerms)?raw.highlightTerms:[]){
    const term=clean(value,24);
    if(term&&renderableTitle.includes(term)&&!highlightTerms.includes(term))highlightTerms.push(term);
    if(highlightTerms.length>=2)break;
  }
  const motifKind=MOTIF_KINDS.has(raw?.motifKind)?raw.motifKind:'';
  const semanticBrief={
    coreSubject:clean(raw?.coreSubject,40),
    coreAction:clean(raw?.coreAction,40),
    narrativeChange:clean(raw?.narrativeChange,80),
    emotionalTension:clean(raw?.emotionalTension,80),
    visualMetaphorCandidates:cleanList(raw?.visualMetaphorCandidates,{maxItems:4,maxLength:28}),
    primaryFocus:clean(raw?.primaryFocus,60),
  };
  return {highlightTerms, motifKind, ...semanticBrief, source:'ai', titleMatched:highlightTerms.every((term)=>sourceTitle.includes(term))};
}
