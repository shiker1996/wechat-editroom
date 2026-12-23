import { executeInformationCapabilitySlot } from '../../../../platform/tools/capability-slots.mjs';
import { researchBasisForCandidate } from './editorial-exploration.mjs';
import { parseModelJson } from '../../../../platform/llm/model-json.mjs';

const text = (value, limit = 500) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

function publicUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

/** Search once per candidate and read up to two source pages before another angle assessment. */
export async function researchTopicEvidence(cards, { workspaceRoot, executeSlot = executeInformationCapabilitySlot, nativeSearch, excludeUrls=[] } = {}) {
  const results = [];
  for (const card of cards.slice(0, 3)) {
    const title = text(card.source?.title, 200);
    const gap = text(card.packaging?.materialGaps || card.editorQuestion || card.materialFitReason, 300);
    const query = text(`${title} ${gap} 官方 原始资料`, 500);
    const record = { candidateId: card.candidateId, query, status: 'needs_evidence', sources: [], warnings: [] };
    results.push(record);
    if (!title || !gap) { record.warnings.push('缺少具体核验问题'); continue; }
    try {
      const context = { workspaceRoot, allowedCapabilities: ['cap_content_web_search', 'cap_content_url_fetch'],
        allowedRoots: [workspaceRoot], consumerId: 'topic-evidence-research' };
      let search;
      if (nativeSearch) {
        try { search = await nativeSearch(query); }
        catch (error) {
          if (error.code === 'EXTERNAL_STAGE_PENDING' || error.code === 'EXTERNAL_STAGE_REPLAY_CONFLICT') throw error;
          search = { status: 'error', error: { message: error.message } };
        }
        if (search?.status !== 'ok' || !search.data?.results?.length) {
          record.warnings.push(`模型联网失败或无结果：${search?.error?.message || ''}，尝试搜索插件`);
        }
      }
      if (search?.status !== 'ok' || !search.data?.results?.length) {
        try { search = await executeSlot('web-search', { query, maxResults: 4 }, context); }
        catch (error) {
          if (error.code === 'EXTERNAL_STAGE_PENDING' || error.code === 'EXTERNAL_STAGE_REPLAY_CONFLICT') throw error;
          search = { status: 'error', error: { message: error.message } };
        }
      }
      if (search?.status !== 'ok') throw new Error(search?.error?.message || '网络搜索失败');
      const seen = new Set(excludeUrls.map(publicUrl).filter(Boolean));
      for (const hit of (search.data?.results || []).slice(0, 4)) {
        const url = publicUrl(hit.url);
        if (!url || seen.has(url) || record.sources.length >= 2) continue;
        seen.add(url);
        try {
          const page = await executeSlot('web-page', { targetUrl: url, title: text(hit.title), root: workspaceRoot }, context);
          const content = text(page?.data?.content || page?.data?.text, 5000);
          if (page?.status !== 'ok' || !content) {
            record.warnings.push(`正文读取失败：${url}${page?.error?.message ? `（${text(page.error.message, 160)}）` : ''}`);
            continue;
          }
          const finalUrl = publicUrl(page.data.final_url || page.data.url) || url;
          if (finalUrl !== url && seen.has(finalUrl)) continue;
          seen.add(finalUrl);
          record.sources.push({ source_id: `supplement:${card.candidateId}:${record.sources.length + 1}`,
            title: text(page.data.title || hit.title, 240), url: finalUrl,
            snippet: text(hit.snippet, 800), content, evidence_level: 'full_text',
            fetched_at: new Date().toISOString(), status: 'needs_review' });
        } catch (error) {
          if (error.code === 'EXTERNAL_STAGE_PENDING' || error.code === 'EXTERNAL_STAGE_REPLAY_CONFLICT') throw error;
          record.warnings.push(text(error.message));
        }
      }
      if (record.sources.length) record.status = 'sources_collected';
      else record.warnings.push('没有取得可供核对的来源正文');
    } catch (error) {
      if (error.code === 'EXTERNAL_STAGE_PENDING' || error.code === 'EXTERNAL_STAGE_REPLAY_CONFLICT') throw error;
      record.warnings.push(text(error.message));
    }
  }
  return results;
}

function nativeSearchMode(gateway, provider, batchId) {
  // 测试替身不一定实现 resolveForInput；仍按 Responses 内置工具验证 toolCalls。
  if (typeof gateway?.resolveForInput !== 'function') return { protocol: 'responses', viaPayload: false };
  const resolved = gateway.resolveForInput({ provider, batchId, purpose: 'topic-evidence-search', stageId: 'topic-evidence-search' });
  const providerConfig = resolved?.provider || {};
  const protocol = providerConfig.protocol || 'chat_completions';
  if (protocol === 'responses') return { protocol, viaPayload: false };
  if (providerConfig.webSearchConfig?.payloadKey) return { protocol, viaPayload: true };
  return { protocol, unsupported: true };
}

export function nativeTopicSearch(gateway, provider, batchId) {
  return async (query) => {
    let mode;
    try { mode = nativeSearchMode(gateway, provider, batchId); }
    catch (error) { return { status: 'error', error: { message: `原生联网搜索不可用：${error.message}` } }; }
    if (mode.unsupported) {
      return { status: 'error', error: { message: '当前模型未配置原生联网搜索' } };
    }
    const result = await gateway.complete({
      provider, batchId, purpose: 'topic-evidence-search', stageId: 'topic-evidence-search',
      ...(mode.viaPayload ? { webSearch: true } : { tools: [{ type: 'web_search' }], toolChoice: 'auto' }),
      jsonMode: false, maxOutputTokens: 1800,
      messages: [
        { role: 'system', content: '使用联网搜索查找直接支持待核事实的官方公告或原始资料。返回 JSON 对象 {"results":[{"title":"","url":"","snippet":""}]}。只列搜索实际返回的公开网页地址。没有结果返回空数组。' },
        { role: 'user', content: query },
      ],
    });
    if (!mode.viaPayload && !result.toolCalls?.some((call) => call.name === 'web_search' && call.providerExecuted === true)) {
      return { status: 'error', error: { message: '模型未执行联网搜索' } };
    }
    try {
      const parsed = parseModelJson(result, { label: '补证搜索' });
      return { status: 'ok', data: { results: Array.isArray(parsed.results) ? parsed.results : [] } };
    } catch { return { status: 'error', error: { message: '模型搜索结果格式无效' } }; }
  };
}

export function candidateWithSupplement(card, record) {
  const source = card.source;
  const basis = source.research_basis || researchBasisForCandidate(source);
  return { ...source, research_basis: {
    ...basis,
    rule: '核对补充来源正文是否直接支持核心问题。来源可能无关或相互矛盾，保留待核边界，必要时收窄角度。',
    supplemental_sources: record.sources,
    evidence_source_ids: [...(basis.evidence_source_ids || []), ...record.sources.map((item) => item.source_id)],
  } };
}
