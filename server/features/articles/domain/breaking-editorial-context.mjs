// 编辑室与成稿门禁共用的突发专题上下文。
// 突发专题不使用常规批次的 event-cards / 阶段 0 研判；它的事实来源是已保存的
// breaking_analyses（事实基座、来源审计）和入口热点的抓取素材（hotspot_materials）。

const CONFIDENCE_LABEL = { high: '高置信', medium: '中等置信', low: '低置信' };
const CLAIM_STATUS = { unverified: '尚未核实', disputed: '存在争议', partially_supported: '部分有据', supported: '已确认' };
const FACTS_CORRECTION_MARKER = '【事实基座已接入】';
const STALE_EMPTY_CONTEXT = /事件卡和来源快照都是空的|events\s*列表为空|已确认事实[^。\n]{0,20}(?:完全)?空白/;

function text(value) { return String(value || '').trim(); }

export function breakingConfirmedFactsText(analysis) {
  return (Array.isArray(analysis?.factBase?.confirmedFacts) ? analysis.factBase.confirmedFacts : []).map((item) => {
    if (typeof item === 'string') return item.trim();
    const claim = text(item?.claim);
    if (!claim) return '';
    const ids = Array.isArray(item.sourceIds) ? item.sourceIds.filter((id) => id != null) : [];
    const detail = [ids.length ? `来源 ${ids.join('、')}` : '', item.confidence ? (CONFIDENCE_LABEL[item.confidence] || item.confidence) : ''].filter(Boolean).join('，');
    return `${claim}${detail ? `（${detail}）` : ''}`;
  }).filter(Boolean).join('\n');
}

export function ensureBreakingEditorialFacts({ store, candidateId }) {
  const candidate = store?.getCandidate?.(Number(candidateId));
  if (!candidate || store?.getBatch?.(candidate.batch_id)?.batch_type !== 'breaking') return candidate;
  const saved = store.getBreakingAnalysis?.(candidate.batch_id);
  const analysis = saved?.analysis;
  const facts = breakingConfirmedFactsText(analysis);
  let changed = false;
  if (!text(candidate.editorial?.confirmed_facts) && facts) {
    store.saveEditorial?.(candidate.id, { confirmed_facts: facts });
    changed = true;
  }
  const messages = Array.isArray(candidate.messages) ? candidate.messages : [];
  const alreadyCorrected = messages.some((message) => String(message.content || '').includes(FACTS_CORRECTION_MARKER));
  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
  if (facts && !alreadyCorrected && lastAssistant && STALE_EMPTY_CONTEXT.test(String(lastAssistant.content || ''))) {
    const sources = Array.isArray(analysis?.sources) ? analysis.sources : [];
    const okCount = sources.filter((source) => source.status === 'ok').length;
    const failedTitles = sources.filter((source) => source.status !== 'ok').map((source) => source.title || source.url || '未命名来源');
    store.addEditorialMessage?.(candidate.id, 'assistant', `${FACTS_CORRECTION_MARKER}此前“事件卡/来源为空”的说明已失效：已加载 ${(analysis?.factBase?.confirmedFacts || []).length} 条已确认事实、${okCount}/${sources.length} 条可用来源，并已预填「已确认事实」。${failedTitles.length ? `暂不可用的来源：${failedTitles.join('、')}，原因见来源记录。` : ''}请基于这些事实继续编辑会。`);
    changed = true;
  }
  if (!changed) return candidate;
  return store.getCandidate(candidate.id) || candidate;
}

export function buildBreakingEditorialContext({ store, candidate, analysis = null }) {
  if (!candidate || store?.getBatch?.(candidate.batch_id)?.batch_type !== 'breaking') return null;
  const loaded = analysis || store.getBreakingAnalysis?.(candidate.batch_id)?.analysis;
  if (!loaded) return null;
  const eventId = `breaking:${candidate.batch_id}`;
  const confirmed = Array.isArray(loaded.factBase?.confirmedFacts) ? loaded.factBase.confirmedFacts : [];
  const claims = Array.isArray(loaded.factBase?.claims) ? loaded.factBase.claims : [];
  const materials = (Array.isArray(candidate.materials) && candidate.materials.length
    ? candidate.materials
    : store.listHotspotMaterials?.(candidate.hotspot_id) || []);
  const hotspots = materials.map((material, index) => {
    const content = String(material.content || '');
    const status = material.status || 'missing';
    return {
      id: material.id ?? `breaking-material-${index + 1}`,
      title: material.title || material.url || `来源 ${index + 1}`,
      url: material.url || '',
      source: '突发专题来源',
      sourceDoc: {
        status,
        url: material.url || '',
        final_url: material.final_url || material.url || '',
        title: material.title || material.url || `来源 ${index + 1}`,
        description: material.description || '',
        author: material.author || '',
        published_at: material.published_at || '',
        fetched_at: material.fetched_at || '',
        error: material.error || '',
        content,
        content_chars: Number(material.content_chars) || content.length,
      },
    };
  });
  const disagreements = [
    ...(Array.isArray(loaded.factBase?.sourceConflicts) ? loaded.factBase.sourceConflicts : []),
    ...claims.filter((item) => item?.status === 'disputed').map((item) => `${item.speaker ? `${item.speaker}：` : ''}${item.claim || ''}（存在争议）`),
  ].map((item) => typeof item === 'string' ? item : JSON.stringify(item)).filter(Boolean);
  const events = [{
    event_id: eventId,
    title: loaded.eventTitle || candidate.hotspot_title || '突发专题',
    card: {
      conclusion: loaded.eventSummary || '',
      confirmed_facts: confirmed.map((item) => typeof item === 'string' ? item : text(item?.claim)).filter(Boolean),
      source_increment: [],
      disagreements,
      unverified: claims.filter((item) => item?.status !== 'supported' && item?.status !== 'confirmed').map((item) => `${item.speaker ? `${item.speaker}：` : ''}${item.claim || ''}${item.status ? `（${CLAIM_STATUS[item.status] || item.status}）` : ''}`).filter(Boolean),
    },
    hotspots,
  }];
  const sources = new Map((Array.isArray(loaded.sources) ? loaded.sources : []).map((source, index) => [Number(source.id) || index + 1, source]));
  const verifiedMaterials = confirmed.map((item, index) => {
    const fact = typeof item === 'string' ? { claim: item, sourceIds: [], confidence: 'low' } : item;
    return {
      material_id: `breaking-fact-${index + 1}`,
      material_type: '突发事实基座',
      status: 'verified',
      anchor_event_ids: [eventId],
      statement: text(fact?.claim),
      confidence: fact?.confidence || '',
      sources: (Array.isArray(fact?.sourceIds) ? fact.sourceIds : []).map((id) => {
        const source = sources.get(Number(id));
        return source ? { source_id: id, title: source.title || source.url || '', url: source.url || source.finalUrl || '' } : null;
      }).filter(Boolean),
    };
  }).filter((item) => item.statement);
  const audit = loaded.sourceAudit || {};
  const researchContext = {
    status: verifiedMaterials.length ? 'available' : 'unavailable',
    source: 'breaking-analysis',
    candidate_coverage: verifiedMaterials.length ? 'covered' : 'missing',
    scope: { events: [{ event_id: eventId, title: loaded.eventTitle || candidate.hotspot_title || '突发专题' }], top_k: 1 },
    verified_research_materials: verifiedMaterials,
    internal_research: [],
    inter_event_research: [],
    evidence_boundary: { note: [...(audit.issues || []), ...(audit.neededMaterials || [])].filter(Boolean).join('；') },
  };
  return { analysis: loaded, events, researchContext, factsText: breakingConfirmedFactsText(loaded) };
}
