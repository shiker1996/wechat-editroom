import test from 'node:test';
import assert from 'node:assert/strict';
import { researchTopicEvidence, candidateWithSupplement, nativeTopicSearch } from '../server/features/research/application/research/topic-evidence-research.mjs';

test('定向搜索读取正文并限制次数，补充来源交给脑暴', async () => {
  const calls = [];
  const pageContexts = [];
  const cards = Array.from({ length: 4 }, (_, index) => ({
    candidateId: `C00${index + 1}`, source: { title: `事件${index}`, research_basis: { evidence_source_ids: ['old'] } },
    packaging: { materialGaps: '核实公告中的金额' },
  }));
  const results = await researchTopicEvidence(cards, { workspaceRoot: '.', executeSlot: async (slot, input, context) => {
    calls.push({ slot, input });
    if (slot === 'web-page') pageContexts.push(context);
    if (slot === 'web-search') return { status: 'ok', data: { results: [
      { url: 'https://example.com/a', title: '公告' }, { url: 'https://example.com/a' },
      { url: 'https://example.com/b' }, { url: 'https://example.com/c' },
    ] } };
    return { status: 'ok', data: { title: '原文', content: '公告正文' } };
  } });
  assert.equal(results.length, 3);
  assert.equal(calls.filter((call) => call.slot === 'web-search').length, 3);
  assert.equal(calls.filter((call) => call.slot === 'web-page').length, 6);
  assert.equal(results[0].sources[0].evidence_level, 'full_text');
  assert.equal(pageContexts.length, 6);
  assert.ok(pageContexts.every((context) => context.allowedRoots?.includes('.')));
  const input = candidateWithSupplement(cards[0], results[0]);
  assert.equal(input.research_basis.supplemental_sources.length, 2);
  assert.equal(input.research_basis.evidence_source_ids[0], 'old');
});

test('搜索失败保留待补证记录，读取失败不提升证据等级', async () => {
  const cards = [{ candidateId: 'C001', source: { title: '事件' }, editorQuestion: '核实事实' }];
  const failed = await researchTopicEvidence(cards, { executeSlot: async () => ({ status: 'error' }) });
  assert.equal(failed[0].status, 'needs_evidence');
  assert.equal(failed[0].sources.length, 0);
  const noPage = await researchTopicEvidence(cards, { executeSlot: async (slot) => slot === 'web-search'
    ? { status: 'ok', data: { results: [{ url: 'https://example.com' }] } } : { status: 'error', error: { message: '读取被拒绝' } } });
  assert.equal(noPage[0].sources.length, 0);
  assert.match(noPage[0].warnings[0], /读取被拒绝/);
});

test('优先使用模型实际联网结果并读取正文', async () => {
  const gateway = { complete: async () => ({
    toolCalls: [{ name: 'web_search', providerExecuted: true }],
    content: '{"results":[{"title":"公告","url":"https://example.com/a","snippet":"公告摘要"}]}',
  }) };
  const cards = [{ candidateId: 'C001', source: { title: '事件' }, editorQuestion: '核实事实' }];
  const result = await researchTopicEvidence(cards, { nativeSearch: nativeTopicSearch(gateway, 'test', 'batch'),
    executeSlot: async (slot) => slot === 'web-search'
      ? { status: 'error', error: { message: '插件需要先完成配置' } }
      : { status: 'ok', data: { content: '公告正文' } },
  });
  assert.equal(result[0].status, 'sources_collected');
  assert.equal(result[0].sources[0].url, 'https://example.com/a');
  assert.deepEqual(result[0].warnings, []);
  const unsearched = await nativeTopicSearch({ complete: async () => ({ content: '{"results":[]}' }) }, 'test', 'batch')('查询');
  assert.equal(unsearched.status, 'error');
});

test('模型搜索失败或为空时回退插件，保留正文核验', async () => {
  const cards = [{ candidateId: 'C001', source: { title: '事件' }, editorQuestion: '核实事实' }];
  for (const nativeSearch of [async () => { throw new Error('模型不可用'); },
    async () => ({ status: 'ok', data: { results: [] } })]) {
    const calls = [];
    const result = await researchTopicEvidence(cards, { nativeSearch, executeSlot: async (slot) => {
      calls.push(slot);
      return slot === 'web-search'
        ? { status: 'ok', data: { results: [{ url: 'https://example.com/a' }] } }
        : { status: 'ok', data: { content: '公告正文' } };
    } });
    assert.deepEqual(calls, ['web-search', 'web-page']);
    assert.equal(result[0].status, 'sources_collected');
    assert.match(result[0].warnings[0], /模型联网失败或无结果/);
  }
});

test('模型搜索触发外部阶段挂起时继续传播状态', async () => {
  const error = Object.assign(new Error('等待'), { code: 'EXTERNAL_STAGE_PENDING' });
  await assert.rejects(researchTopicEvidence([{ candidateId: 'C001', source: { title: '事件' }, editorQuestion: '核实' }], {
    nativeSearch: async () => { throw error; },
    executeSlot: async () => { throw new Error('不应调用插件'); },
  }), error);
});

test('未配置原生搜索的模型跳过模型调用，直接交给插件回退', async () => {
  let calls = 0;
  const gateway = {
    resolveForInput: () => ({ provider: { protocol: 'chat_completions' } }),
    complete: async () => { calls += 1; return { content: '{"results":[]}' }; },
  };
  const result = await nativeTopicSearch(gateway, 'test', 'batch')('查询');
  assert.equal(result.status, 'error');
  assert.match(result.error.message, /原生联网搜索/);
  assert.equal(calls, 0);
});

test('Chat Completions 供应商开启联网参数时不要求 web_search toolCall', async () => {
  let request;
  const gateway = {
    resolveForInput: () => ({ provider: { protocol: 'chat_completions', webSearchConfig: { payloadKey: 'enable_search', payloadValue: true } } }),
    complete: async (input) => { request = input; return { content: '{"results":[{"title":"公告","url":"https://example.com/a"}]}' }; },
  };
  const result = await nativeTopicSearch(gateway, 'test', 'batch')('查询');
  assert.equal(result.status, 'ok');
  assert.equal(result.data.results.length, 1);
  assert.equal(request.webSearch, true);
  assert.equal(request.tools, undefined);
});
