import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { applyExpressionDecisions, scoreCreativeAngle, buildUnifiedCreativeRecommendations } from '../server/features/research/domain/creative-recommendation.mjs';
import { routeBreakingAnalysis, runBreakingAnalysisPipeline } from '../server/features/articles/llm/breaking-analysis-pipeline.mjs';
import { getMicroPost, saveMicroPost, microPostSources, runMicroPost } from '../server/features/micro-post/application/micro-post-service.mjs';
import { persistMicroPosts } from '../server/features/research/application/persist-micro-posts.mjs';

const dims = { reader_value: 80, evidence: 90, account_fit: 80, timeliness: 70, concise_fit: 90 };
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'micro-post-'));
  const store = new Store(path.join(root, 'test.db'));
  return { root, store, close() { store.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}
test('贴文表达必须包含有效分项并独立评分', () => {
  const topics = [{ candidate_id: 'T1' }];
  const invalid = applyExpressionDecisions(topics, { decisions: [{ candidate_id: 'T1', expression_format: 'micro_post', format_reason: '短评', value_dimensions: {} }] });
  assert.equal(invalid.topics[0].expression_decision_status, 'missing');
  const valid = applyExpressionDecisions(topics, { decisions: [{ candidate_id: 'T1', expression_format: 'micro_post', format_reason: '短评', value_dimensions: dims }] });
  assert.equal(valid.topics[0].expression_format, 'micro_post');
  assert.equal(scoreCreativeAngle('micro_post', dims).score, 82.5);
  assert.equal(buildUnifiedCreativeRecommendations([{ id: 'T1', format: 'micro_post', dimensions: dims, eligible: true }])[0].recommended, true);
});
test('贴文候选列表摘要携带切入角度与论点，文章摘要不扩展详情字段', () => {
  const f = fixture();
  try {
    const batch = f.store.createBatch({ date: '2026-12-23', title: '贴文摘要' });
    f.store.addHotspots(batch.id, 'rsshub', [{ title: '事件标题', source: 'rsshub' }]);
    const hotspot = f.store.getBatch(batch.id).hotspots[0];
    const candidate = f.store.addCandidates(batch.id, [hotspot.id])[0];
    f.store.updateCandidate(candidate.id, { angle: '从读者成本切入', thesis: '解释成本变化' });
    f.store.addCandidateTracks(candidate.id, ['micro_post'], { status: 'pooled', score: 72.5, pool_role: 'AI 贴文预选' });
    const article = f.store.listCandidateSummaries(batch.id, 'article')[0];
    assert.equal('angle' in article, false);
    const micro = f.store.listCandidateSummaries(batch.id, 'micro_post')[0];
    assert.equal(micro.angle, '从读者成本切入');
    assert.equal(micro.thesis, '解释成本变化');
    assert.equal(micro.track_score, 72.5);
    assert.equal(micro.track_pool_role, 'AI 贴文预选');
  } finally { f.close(); }
});
test('突发贴文分流、来源、保存与修改后审稿重置', () => {
  const f = fixture();
  try {
    const batch = f.store.createBreakingBatch({ date: '2026-12-23', title: '办事提醒', urls: ['https://example.org/a'], requestedTracks: ['micro_post'] });
    f.store.saveBreakingAnalysis(batch.id, { eventSummary: '提醒', sourceAudit: { issues: [] },
      article: { dimensions: {}, risks: [] }, social: {}, micro: { finalScore: 82.5, recommendation: 'recommend', angle: '办理条件' } });
    const { candidate } = routeBreakingAnalysis({ store: f.store, batchId: batch.id, tracks: ['micro_post'] });
    assert.deepEqual(f.store.listCandidateTracks(candidate.id).map(item => item.track), ['micro_post']);
    const material = batch.hotspots[0].materials[0];
    f.store.saveHotspotMaterialResult(material.id, { status: 'ok', content: '办理时间已公布', title: '公告' });
    assert.equal(microPostSources(f.store, candidate).length, 1);
    const post = saveMicroPost(f.store, candidate.id, { title: '提醒', body: '请核对公告。', tags: ['办事'] });
    assert.equal(post.status, 'draft');
    assert.equal(getMicroPost(f.store, candidate.id).body, '请核对公告。');
    assert.equal(saveMicroPost(f.store, candidate.id, { title: '新标题', body: '新正文' }).review.passed, undefined);
  } finally { f.close(); }
});
test('突发贴文缺证据时拒绝分流', () => {
  const f = fixture();
  try {
    const batch = f.store.createBreakingBatch({ date: '2026-12-23', title: '传闻', urls: ['https://example.org/a'], requestedTracks: ['micro_post'] });
    f.store.saveBreakingAnalysis(batch.id, { sourceAudit: { issues: [] }, article: { risks: [] }, social: {}, micro: { recommendation: 'hold' } });
    assert.throws(() => routeBreakingAnalysis({ store: f.store, batchId: batch.id, tracks: ['micro_post'] }), /事实依据/);
  } finally { f.close(); }
});
test('创作记录贴文预选仅接收证据充分的候选', () => {
  const f = fixture();
  try {
    const batch = f.store.createBreakingBatch({ date: '2026-12-23', title: '提醒', urls: ['https://example.org/a'] });
    const items = [{ candidate_id: 'T1', title: '提醒', articles: [{ hotspot_id: batch.hotspots[0].id }] }];
    const routes = new Map([['T1', { format: 'micro_post' }]]);
    const recommendations = new Map([['T1', { recommended: true, score: 70, scoring: { parts: { evidence: 40 } } }]]);
    assert.equal(persistMicroPosts({ store: f.store, batchId: batch.id, candidates: items, routes, recommendations }).length, 0);
    recommendations.get('T1').scoring.parts.evidence = 90;
    assert.equal(persistMicroPosts({ store: f.store, batchId: batch.id, candidates: items, routes, recommendations }).length, 1);
    assert.equal(f.store.listCandidates(batch.id, 'micro_post').length, 1);
  } finally { f.close(); }
});

test('成稿与审稿共用已抓取来源，修改后审稿失效', async () => {
  const f = fixture();
  try {
    const batch = f.store.createBreakingBatch({ date: '2026-12-23', title: '提醒', urls: ['https://example.org/a'], requestedTracks: ['micro_post'] });
    f.store.saveBreakingAnalysis(batch.id, { sourceAudit: { issues: [] }, article: { risks: [] }, social: {},
      micro: { finalScore: 80, recommendation: 'recommend', angle: '办理提醒' } });
    const { candidate } = routeBreakingAnalysis({ store: f.store, batchId: batch.id, tracks: ['micro_post'] });
    f.store.saveHotspotMaterialResult(batch.hotspots[0].materials[0].id, { status: 'ok', content: '公告说明办理时间为周一。', title: '公告' });
    const gateway = { complete: async ({ purpose }) => ({ content: JSON.stringify(purpose === 'micro-post-review'
      ? { passed: true, issues: [], sourceIds: [1] }
      : { title: '办理提醒', body: '公告说明办理时间为周一。', tags: ['办事', '公告'], sourceIds: [1] }) }) };
    const draft = await runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'generate', workspaceRoot: f.root });
    assert.equal(draft.status, 'draft');
    const reviewed = await runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'review', workspaceRoot: f.root });
    assert.equal(reviewed.status, 'reviewed');
    await assert.rejects(() => runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'revise', workspaceRoot: f.root }), /已通过审稿，无需修正/);
    assert.equal(saveMicroPost(f.store, candidate.id, { body: '修改正文' }).status, 'draft');
  } finally { f.close(); }
});

test('文案修正使用失败审稿意见和当前草稿，保存后仍需重新审稿', async () => {
  const f = fixture();
  try {
    const batch = f.store.createBreakingBatch({ date: '2026-12-23', title: '提醒', urls: ['https://example.org/a'], requestedTracks: ['micro_post'] });
    f.store.saveBreakingAnalysis(batch.id, { sourceAudit: { issues: [] }, article: { risks: [] }, social: {},
      micro: { finalScore: 80, recommendation: 'recommend', angle: '办理提醒' } });
    const { candidate } = routeBreakingAnalysis({ store: f.store, batchId: batch.id, tracks: ['micro_post'] });
    f.store.saveHotspotMaterialResult(batch.hotspots[0].materials[0].id, { status: 'ok', content: '公告说明办理时间为周一。', title: '公告' });
    const calls = [];
    const gateway = { complete: async ({ purpose, messages }) => {
      calls.push({ purpose, messages });
      if (purpose === 'micro-post-review') return { content: JSON.stringify({ passed: false, issues: ['标题把办理时间写成了确定事实'], sourceIds: [1] }) };
      if (purpose === 'micro-post-revise') return { content: JSON.stringify({ title: '办理提醒', body: '公告说明办理时间为周一。', tags: ['办事'], sourceIds: [1] }) };
      return { content: JSON.stringify({ title: '办理提醒', body: '请留意办理时间。', tags: ['办事'], sourceIds: [1] }) };
    }};
    await runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'generate', workspaceRoot: f.root });
    const reviewed = await runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'review', workspaceRoot: f.root });
    assert.equal(reviewed.status, 'draft');
    assert.deepEqual(reviewed.review.issues, ['标题把办理时间写成了确定事实']);
    const revised = await runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'revise', workspaceRoot: f.root,
      reviseDraft: { title: '办理提醒', body: '当前草稿正文。', tags: ['办事'] } });
    assert.equal(revised.status, 'draft');
    assert.equal(revised.review.passed, undefined);
    assert.equal(revised.body, '公告说明办理时间为周一。');
    assert.equal(revised.review.issues, undefined);
    const reviseCall = calls.find(call => call.purpose === 'micro-post-revise');
    assert.ok(reviseCall, '修正阶段应调用模型');
    const revisePrompt = reviseCall.messages.map(message => message.content).join('\n');
    assert.match(revisePrompt, /标题把办理时间写成了确定事实/);
    assert.match(revisePrompt, /当前草稿正文/);
    assert.match(revisePrompt, /公告说明办理时间为周一/);
    await assert.rejects(() => runMicroPost({ store: f.store, gateway, id: candidate.id, action: 'revise', workspaceRoot: f.root }), /请先审稿/);
  } finally { f.close(); }
});

test('旧版轨道表迁移保留候选并允许贴文', () => {
  const f = fixture();
  const dbPath = path.join(f.root, 'test.db');
  try {
    const batch = f.store.createBreakingBatch({ date: '2026-12-23', title: '旧记录', urls: ['https://example.org/a'], requestedTracks: ['article'] });
    const candidate = f.store.addCandidates(batch.id, [batch.hotspots[0].id], { tracks: ['article'] });
    const before = f.store.listCandidates(batch.id, 'article')[0];
    f.store.db.exec(`CREATE TABLE old_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_row_id INTEGER NOT NULL,
      track TEXT NOT NULL CHECK(track IN ('article','social_cards')), status TEXT NOT NULL DEFAULT 'pooled',
      score REAL, pool_role TEXT NOT NULL DEFAULT '', output_mode TEXT NOT NULL DEFAULT '',
      selected_at TEXT NOT NULL, locked_at TEXT, updated_at TEXT NOT NULL,
      UNIQUE(candidate_row_id,track), FOREIGN KEY(candidate_row_id) REFERENCES candidates(id) ON DELETE CASCADE);
      INSERT INTO old_tracks SELECT * FROM candidate_tracks;
      DROP TABLE candidate_tracks; ALTER TABLE old_tracks RENAME TO candidate_tracks;
      DROP TABLE micro_posts; DELETE FROM schema_migrations WHERE version=60;`);
    f.store.close();
    const reopened = new Store(dbPath);
    try {
      assert.equal(reopened.listCandidates(batch.id, 'article')[0].id, before.id);
      reopened.addCandidateTracks(before.id, ['micro_post'], { status: 'pooled' });
      assert.equal(reopened.listCandidates(batch.id, 'micro_post')[0].id, before.id);
      assert.deepEqual(reopened.db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { reopened.close(); }
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

for (const mode of ['verified','unverified','offline','sufficient','empty','failed']) {
  test('突发贴文联网补证 '+mode, async () => {
    const f=fixture();
    try {
      const store=f.store;
      const batch=store.createBreakingBatch({date:'2026-12-23',title:'公告',urls:['https://example.org/a'],requestedTracks:['micro_post']});
      const id=batch.hotspots[0].id;
      store.addCandidates(batch.id,[id],{tracks:['article']});
      let searches=0, calls=0;
      const result=await runBreakingAnalysisPipeline({store,batchId:batch.id,workspaceRoot:f.root,provider:'test',
        fetchSource:async ({material})=>store.saveHotspotMaterialResult(material.id,{status:mode==='empty'?'error':'ok',content:'初始报道'}),
        searchEvidence:async ()=>{
          searches++;
          if(mode==='offline')throw new Error('offline');
          return [{sources:[{url:'https://example.org/b',title:'原文',content:'已发布公告',fetched_at:new Date().toISOString()}],warnings:[]}];
        },
        gateway:{config:{providers:{test:{maxOutputTokens:7000}}},complete:async ({messages})=>{
          calls++;
          const second=messages[1].content.includes('已发布公告');
          if(second && mode==='failed')throw new Error('failed');
          return {content:{article:{recommendedType:'暂不生产'},social:{recommendedFormat:'暂不生产'},sourceAudit:{verifiedIds:mode==='unverified'?[]:[2]},
            factBase:{confirmedFacts:[{claim:'已发布',confidence:'high',sourceIds:[second?2:1]}]},
            micro:{dimensions:{...dims,evidence:second||mode==='sufficient'?90:55}}}};
        }}});
      const auto=['verified','empty'].includes(mode);
      assert.equal(searches,mode==='sufficient'?0:1);
      assert.equal(calls,['sufficient','empty','offline'].includes(mode)?1:2);
      assert.equal(Boolean(result.supplement?.autoRouted),auto);
      assert.equal(result.micro.recommendation,auto||mode==='sufficient'?'recommend':'hold');
      const tracks=store.getCandidateByHotspot(batch.id,id).tracks;
      assert.ok(tracks.some(t=>t.track==='article'));
      assert.equal(tracks.some(t=>t.track==='micro_post'),auto);
    } finally { f.close(); }
  });
}

test('突发贴文 72.5 分、证据 55 分，人工确认后以需核验状态入池',()=>{
  const f=fixture();
  try {
    const {store}=f;
    const batch=store.createBreakingBatch({date:'2026-12-23',title:'报道',urls:['https://example.org/a'],requestedTracks:['micro_post']});
    const input={store,batchId:batch.id,tracks:['micro_post']};
    store.saveBreakingAnalysis(batch.id,{sourceAudit:{issues:[]},article:{risks:[],finalScore:43},social:{},micro:{finalScore:72.5,dimensions:{evidence:55},recommendation:'hold',angle:'据报道'}});
    assert.throws(()=>routeBreakingAnalysis(input),/需核验/);
    assert.throws(()=>routeBreakingAnalysis({...input,confirmMicroReview:'false'}),/需核验/);
    const {candidate}=routeBreakingAnalysis({...input,confirmMicroReview:true});
    assert.equal(candidate.risk_level,'需核验');
    assert.equal(candidate.tracks[0].score,72.5);
    assert.match(candidate.tracks[0].pool_role,/需核验/);
    assert.equal(store.getBreakingAnalysis(batch.id).analysis.micro.recommendation,'hold');
  } finally { f.close(); }
});

test('贴文复制不触发全局 data-copy 空值写入', () => {
  const editor = fs.readFileSync(new URL('../public/src/views/micro-post.js', import.meta.url), 'utf8');
  assert.match(editor, /data-micro-copy>复制文案/);
  assert.doesNotMatch(editor, /\bdata-copy\b/);
  assert.match(editor, /field\.select\(\)/);
  assert.match(editor, /data-revise[^>]*>文案修正/);
  assert.match(editor, /url \+ "\/revise"/);
  assert.match(editor, /phase\("重新审稿"\)/);
});
