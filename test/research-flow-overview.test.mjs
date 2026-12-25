import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildResearchFlowOverview } from '../server/features/research/application/research-flow-overview.mjs';
import { renderResearchFlowHtml } from '../public/src/core/research-flow-view.js';

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-flow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sources = path.join(root, 'sources');
  fs.mkdirSync(sources, { recursive: true });
  const files = {
    'discussion-research.json': { scope: { items: [
      { event_id: 'E1', title: '事件一 <img src=x onerror=alert(1)>' },
      { event_id: 'E2', title: '事件二' },
      { event_id: 'E3', title: '事件三' },
      { event_id: 'E4', title: '事件四' },
    ] } },
    'topic-candidate-generation.json': { items: [
      { candidate_id: 'model:MR-T-001', event_ids: ['E1'], title: 'E1 候选标题', topic_candidate: { candidate_id: 'MR-T-001', candidate_title: 'E1 候选标题', mainline_id: 'ML-001', reader_entry_score: 18 } },
      { candidate_id: 'model:MR-T-002', event_ids: ['E2'], title: 'E2 候选标题', topic_candidate: { candidate_id: 'MR-T-002', candidate_title: 'E2 候选标题', mainline_id: 'ML-002', reader_entry_score: 16 } },
      { candidate_id: 'model:MR-T-003', event_ids: ['E3'], title: 'E3 候选标题', topic_candidate: { candidate_id: 'MR-T-003', candidate_title: 'E3 候选标题', mainline_id: 'ML-003', reader_entry_score: 17 } },
    ] },
    'creative-mainlines.json': { items: [
      { mainline_id: 'ML-001', event_ids: ['E1'], relation_ids: [], claim: 'E1 单事件主线', evidence_basis: 'E1 事实' },
      { mainline_id: 'ML-002', kind: 'single_event', origin: 'event_baseline', event_ids: ['E2'], relation_ids: [], claim: 'E2 保底主线', evidence_basis: 'E2 事实' },
      { mainline_id: 'ML-003', kind: 'multi_event', origin: 'model', event_ids: ['E3', 'E4'], relation_ids: ['R1'], claim: 'E3/E4 组合主线', evidence_basis: '关系事实' },
    ] },
    'creative-expression-decisions.json': { decisions: [
      { candidate_id: 'MR-T-001', expression_format: 'article' },
      { candidate_id: 'MR-T-003', expression_format: 'article' },
    ] },
    'topic-evidence-review.json': { items: [
      { candidateId: 'C900', candidate_id: 'model:MR-T-002', status: 'rejected', reason: '对象不符合账号定位', missingEvidence: '需要补充 <证据> & 受众影响' },
    ] },
    'topic-scoring-candidates.json': { items: [
      { candidateId: 'C001', title: 'E1 候选标题', output: { F: 73.4 } },
      { candidateId: 'C002', title: 'E3 候选标题', output: { F: 69.1 } },
    ] },
    'topic-preselection-ranking.json': { selection_summary: { stage: 'post-angle-exploration-scoring' }, items: [
      { candidateId: 'C001', f: 73.4, scoreStatus: 'ready', selection_rejection_reasons: [], source: { title: 'E1 候选标题', poolRole: '核心8条', topic_candidate: { candidate_id: 'MR-T-001' } } },
      { candidateId: 'C002', f: 69.1, scoreStatus: 'ready', selection_rejection_reasons: ['reader_title_anchor_missing'], source: { title: 'E3 候选标题', poolRole: '未入选', topic_candidate: { candidate_id: 'MR-T-003' } } },
    ] },
    'topic-candidate-coverage.json': { items: [
      { event_id: 'E1', status: 'covered', reason: '' },
      { event_id: 'E2', status: 'covered', reason: '' },
      { event_id: 'E3', status: 'covered', reason: '' },
      { event_id: 'E4', status: 'uncovered', reason: '模型判定缺少具体、可操作的变化' },
    ] },
    ...overrides,
  };
  for (const [name, value] of Object.entries(files)) {
    if (value === undefined) continue;
    fs.writeFileSync(path.join(sources, name), typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
  }
  return root;
}

test('研判流转摘要按事件关联候选、主线、证据复核、评分与入池结果', t => {
  const flow = buildResearchFlowOverview(fixture(t));
  assert.deepEqual(flow.summary, { events: 4, candidates: 3, scored: 2, selected: 1 });
  const [e1, e2, e3, e4] = flow.events;
  assert.equal(e1.candidates[0].id, 'C001');
  assert.equal(e1.candidates[0].modelId, 'MR-T-001');
  assert.equal(e1.candidates[0].mainline.kind, 'single_event');
  assert.equal(e1.candidates[0].mainline.origin, 'model');
  assert.equal(e1.candidates[0].score.f, 73.4);
  assert.equal(e1.candidates[0].pool.selected, true);
  assert.equal(e1.candidates[0].pool.role, '核心8条');
  assert.equal(e2.candidates[0].evidence.status, 'rejected');
  assert.equal(e2.candidates[0].evidence.missingEvidence, '需要补充 <证据> & 受众影响');
  assert.equal(e2.candidates[0].mainline.origin, 'event_baseline');
  assert.equal(e2.candidates[0].score, null);
  assert.equal(e2.candidates[0].pool, null);
  assert.equal(e3.candidates[0].mainline.kind, 'multi_event');
  assert.equal(e3.candidates[0].pool.selected, false);
  assert.match(e3.candidates[0].pool.reasonText, /标题与声明的热点锚点匹配不足/);
  assert.deepEqual(e4.candidates, []);
  assert.equal(e4.coverageStatus, 'uncovered');
  assert.match(e4.coverageReason, /缺少具体、可操作的变化/);
  const json = JSON.stringify(flow);
  assert.ok(!json.includes('rawBParts'));
  assert.ok(!json.includes('hProfile'));
});

test('研判流转摘要对缺失产物返回空，对进行中阶段保留待处理', t => {
  assert.equal(buildResearchFlowOverview(fixture(t, {
    'discussion-research.json': undefined, 'topic-candidate-generation.json': undefined,
    'creative-mainlines.json': undefined, 'creative-expression-decisions.json': undefined,
    'topic-evidence-review.json': undefined, 'topic-scoring-candidates.json': undefined,
    'topic-preselection-ranking.json': undefined, 'topic-candidate-coverage.json': undefined,
  })), null);
  const flow = buildResearchFlowOverview(fixture(t, {
    'topic-scoring-candidates.json': undefined, 'topic-evidence-review.json': undefined,
    'topic-preselection-ranking.json': { selection_summary: { stage: 'pre-angle-research-eligibility' }, items: [{ candidateId: 'C001', source: { poolRole: '待角度展开与评分' } }] },
  }));
  assert.equal(flow.events[0].candidates[0].mainline.id, 'ML-001');
  assert.equal(flow.events[0].candidates[0].score, null);
  assert.equal(flow.events[0].candidates[0].pool, null);
  assert.equal(flow.summary.scored, 0);
  assert.equal(flow.summary.selected, 0);
});

test('总览流转渲染器展示统计、状态并转义产物文本', t => {
  const html = renderResearchFlowHtml(buildResearchFlowOverview(fixture(t)));
  assert.match(html, /^<section class="research-flow-overview" aria-label="逐事件研判流转">/);
  assert.match(html, /<b>4<\/b> 个事件/);
  assert.match(html, /<b>3<\/b> 条候选/);
  assert.match(html, /<b>2<\/b> 条已评分/);
  assert.match(html, /<b>1<\/b> 条入池/);
  assert.match(html, /事件一 &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /单事件主线 · 保底/);
  assert.match(html, /证据复核 · 复核淘汰/);
  assert.match(html, /需要补充 &lt;证据&gt; &amp; 受众影响/);
  assert.match(html, /标题与声明的热点锚点匹配不足/);
  assert.match(html, /未形成候选/);
  assert.match(html, /模型判定缺少具体、可操作的变化/);
  assert.match(html, /多事件主线/);
  assert.match(html, /逐事件研判流转/);
});

test('创作总览接入只读流转摘要、折叠研判过程并随轮询刷新', () => {
  const route = fs.readFileSync(new URL('../server/platform/http/routes/batch-routes.mjs', import.meta.url), 'utf8');
  const drawer = fs.readFileSync(new URL('../public/src/views/batch-drawer.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/styles/production.css', import.meta.url), 'utf8');
  assert.match(route, /batch\.research_flow = buildResearchFlowOverview\(batchWorkdir\(batch\)\)/);
  assert.match(drawer, /import \{ renderResearchFlowHtml \} from "\.\.\/core\/research-flow-view\.js"/);
  assert.match(drawer, /const researchFlowHtml = workspace && isCurated \? `<div class="research-flow-host" data-research-flow>\$\{renderResearchFlowHtml\(batch\.research_flow\)\}<\/div>` : ""/);
  assert.match(drawer, /flowHost\.innerHTML = renderResearchFlowHtml\(batch\.research_flow\)/);
  assert.match(drawer, /\$\{regularAiSection\}\$\{researchFlowHtml\}<\/details>/);
  assert.match(css, /\.research-flow-overview\s*\{/);
  assert.match(css, /\.research-flow-lane\s*\{/);
  assert.match(css, /\.research-flow-host:empty\s*\{\s*display:\s*none;\s*\}/);
});
