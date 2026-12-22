import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { routeBreakingAnalysis } from '../server/features/articles/llm/breaking-analysis-pipeline.mjs';
import { buildBreakingEditorialContext, ensureBreakingEditorialFacts } from '../server/features/articles/domain/breaking-editorial-context.mjs';
import { buildEditorialMessages } from '../server/features/articles/llm/editorial-room.mjs';
import { runEditorialPreflight } from '../server/features/articles/application/editorial-preflight.mjs';
import { readArticleSourceInput } from '../server/features/articles/application/article-pipeline-contract.mjs';
import { ToolRegistry } from '../server/platform/tools/registry.mjs';
import { runEditorialAgentTurn } from '../server/features/articles/application/agent/editorial-adapter.mjs';

const ANALYSIS = {
  eventTitle: '固定突发事实',
  eventSummary: '高管公开否认降智，网传定向降智尚无正文证据。',
  sources: [
    { id: 1, url: 'https://example.com/official', title: '官方公告来源', status: 'ok', contentChars: 31 },
    { id: 2, url: 'https://example.com/rumor', title: '论坛传言来源', status: 'error', contentChars: 0, error: '正文不可读' },
  ],
  factBase: {
    confirmedFacts: [{ claim: '事实一：高管公开否认存在定向降智。', sourceIds: [1], confidence: 'high' }],
    claims: [{ claim: '网传只针对部分账号降智。', speaker: '论坛用户', status: 'unverified', sourceIds: [2] }],
    timeline: [{ time: '2026-12-21', event: '高管公开发文回应', sourceIds: [1] }],
    sourceConflicts: [],
  },
  sourceAudit: { originalSourceAvailable: false, officialSourceAvailable: false, independentSourceCount: 1, issues: ['缺少官方原帖'], neededMaterials: ['补充原始公告链接'] },
  article: { finalScore: 42, baseScore: 62, penalty: 20, dimensions: { audienceRelevance: 15 }, penalties: { factGap: 7 }, angle: '核查降智争议', thesis: '已确认的是官方否认，未确认的是定向指控。', risks: ['不得把论坛标题当成事实'] },
  social: { finalScore: 35, dimensions: { informationDensity: 12 }, penalties: { singleSource: 5 }, recommendation: 'hold', recommendedPages: 6 },
};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'breaking-editorial-'));
  const store = new Store(path.join(root, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true, maxRetryDelay: 100, retries: 5 }); });
  const batch = store.createBreakingBatch({ date: '2026-12-21', title: '固定突发', urls: ['https://example.com/official', 'https://example.com/rumor'], requestedTracks: ['article'] });
  const hotspot = store.getBatch(batch.id).hotspots[0];
  const materials = store.listHotspotMaterials(hotspot.id);
  store.saveHotspotMaterialResult(materials[0].id, { status: 'ok', title: '官方公告来源', content: '官方公告原文：高管公开否认存在定向降智，并称模型能力没有变化。', content_chars: 31, fetch_method: 'test' });
  store.saveHotspotMaterialResult(materials[1].id, { status: 'error', title: '论坛传言来源', content: '', error: '正文不可读', fetch_method: 'test' });
  store.saveBreakingAnalysis(batch.id, ANALYSIS);
  const { candidate } = routeBreakingAnalysis({ store, batchId: batch.id, tracks: ['article'] });
  return { root, store, batch, candidate };
}

test('突发文章分流会预置编辑室已确认事实，已有编辑内容不被覆盖；常规批次不种入', (t) => {
  const { store, batch, candidate } = fixture(t);
  const seeded = store.getCandidate(candidate.id);
  assert.match(seeded.editorial.confirmed_facts, /事实一：高管公开否认存在定向降智/);
  assert.match(seeded.editorial.confirmed_facts, /来源 1/);
  assert.equal(seeded.editorial.brief_status, 'DISCUSS');
  store.saveEditorial(candidate.id, { confirmed_facts: '作者人工修改后的事实。' });
  const kept = ensureBreakingEditorialFacts({ store, candidateId: candidate.id });
  assert.equal(kept.editorial.confirmed_facts, '作者人工修改后的事实。');
  const regular = store.createBatch({ date: '2026-12-21', title: '常规批次' });
  store.addHotspots(regular.id, 'manual', [{ title: '常规热点', url: 'https://example.com/normal' }]);
  const normalCandidate = store.addCandidates(regular.id, [store.getBatch(regular.id).hotspots[0].id], { tracks: ['article'] })[0];
  const untouched = ensureBreakingEditorialFacts({ store, candidateId: normalCandidate.id });
  assert.equal(String(untouched.editorial?.confirmed_facts || ''), '');
});

test('编辑室拿到突发事实卡与可读来源正文，而不是空 events/sources', async (t) => {
  const { root, store, batch, candidate } = fixture(t);
  const current = ensureBreakingEditorialFacts({ store, candidateId: candidate.id });
  const context = buildBreakingEditorialContext({ store, candidate: current });
  assert.ok(context.events.length);
  assert.deepEqual(context.events[0].card.confirmed_facts, ['事实一：高管公开否认存在定向降智。']);
  assert.equal(context.events[0].card.conclusion, ANALYSIS.eventSummary);
  assert.match(context.events[0].card.unverified.join(' '), /论坛用户.*尚未核实/);
  assert.equal(context.events[0].hotspots.length, 2);
  assert.match(context.events[0].hotspots[0].sourceDoc.content, /官方公告原文/);
  assert.match(context.events[0].hotspots[1].sourceDoc.error, /正文不可读/);
  assert.equal(context.researchContext.status, 'available');
  assert.equal(context.researchContext.verified_research_materials.length, 1);
  assert.equal(context.researchContext.verified_research_materials[0].sources.length, 1);
  const messages = await buildEditorialMessages({ ...current, research_context: context.researchContext }, '', context.events, null, process.cwd(), context.researchContext);
  const content = messages.map((item) => String(item.content || '')).join('\n');
  assert.match(content, /事实一：高管公开否认存在定向降智/);
  assert.match(content, /官方公告原文/);
  assert.match(content, /来源 1/);
  assert.match(content, /currentEditorial/);
  const input = readArticleSourceInput({ candidate: current, workspaceRoot: root, store });
  assert.equal(input.issue, null);
  assert.match(input.sourceText, /官方公告原文/);
  assert.doesNotMatch(input.sourceText, /论坛传言来源/);
  assert.ok(new Set(input.sourceUrls).has('https://example.com/official'));
  store.saveEditorial(candidate.id, { evidence_boundary: '确认事实来自官方公告原文，网传定向降智缺少正文，不能作为已确认事实。', reader_consequence: '读者能区分官方表态与未证实指控。', conflict: '官方否认与网传指控存在证据落差。' });
  const preflight = await runEditorialPreflight({
    store, candidateId: candidate.id, batchId: batch.id, workspaceRoot: root, force: true,
    events: context.events, researchContext: context.researchContext,
  });
  assert.equal(preflight.ready, true, JSON.stringify(preflight.gates));
  assert.equal(preflight.gates.find((item) => item.id === 'source-cache').passed, true);
  assert.equal(preflight.materialBrief.material_readiness, 'verified');
});

test('编辑室 Agent 入口从突发事实基座重建上下文，即使路由传入空 events', async (t) => {
  const { root, store, candidate } = fixture(t);
  const seen = [];
  const gateway = {
    config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 4096, supportsNativeTools: true, supportsToolCallStreaming: false } } },
    async complete(input) {
      seen.push(input);
      return { callId: 'm1', content: '', model: 'mock', usage: { total_tokens: 10 }, toolCalls: [{ id: 'finish', name: 'cap_agent_conversation_finish', input: { assistantReply: '已读取突发事实，事实一与官方公告原文都可用。' } }] };
    },
  };
  const result = await runEditorialAgentTurn({ gateway, store, registry: new ToolRegistry(), candidateId: candidate.id, provider: 'mock', events: [], workspaceRoot: process.cwd() });
  assert.match(result.candidate.editorial.confirmed_facts, /事实一：高管公开否认存在定向降智/);
  assert.equal(result.reply, '已读取突发事实，事实一与官方公告原文都可用。');
  const promptText = seen[0].messages.map((item) => String(item.content || '')).join('\n');
  assert.match(promptText, /事实一：高管公开否认存在定向降智/);
  assert.match(promptText, /官方公告原文/);
  assert.match(promptText, /来源 1/);
});

test('既有对话中“事实为空”的旧说明会追加一次更正提示，不重复追加', (t) => {
  const { store, candidate } = fixture(t);
  store.saveEditorial(candidate.id, { confirmed_facts: '' });
  store.addEditorialMessage(candidate.id, 'assistant', '先交代一下现在的底子：这一轮事件卡和来源快照都是空的（events 列表为空），已确认事实完全空白。');
  const repaired = ensureBreakingEditorialFacts({ store, candidateId: candidate.id });
  assert.match(repaired.editorial.confirmed_facts, /事实一：高管公开否认存在定向降智/);
  const messages = store.listEditorialMessages(candidate.id);
  assert.equal(messages.length, 2, '保留旧回答并追加一次更正提示');
  const correction = messages.find((message) => message.content.includes('【事实基座已接入】'));
  assert.ok(correction);
  assert.match(correction.content, /1 条已确认事实/);
  assert.match(correction.content, /1\/2 条可用来源/);
  assert.match(correction.content, /论坛传言来源/);
  ensureBreakingEditorialFacts({ store, candidateId: candidate.id });
  assert.equal(store.listEditorialMessages(candidate.id).length, 2);
});
