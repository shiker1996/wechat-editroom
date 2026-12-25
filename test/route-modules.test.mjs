import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('server delegates isolated functional route modules', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  for (const handler of [
    'handleModelRoutes',
    'handleContentRoutes',
    'handleContentFeedbackRoutes',
    'handleSystemRoutes',
    'handleMediaRoutes',
    'handleArticleRoutes',
    'handleSocialCardRoutes',
    'handleBatchRoutes',
    'handleCandidateRoutes',
    'handleTaskRoutes',
  ]) {
    assert.match(server, new RegExp(`${handler}\\(`));
  }
  assert.doesNotMatch(server, /pathname === '\/api\/models'/);
  assert.doesNotMatch(server, /pathname === '\/api\/artifacts'/);
  assert.doesNotMatch(server, /pathname === '\/api\/system\/health'/);
  assert.doesNotMatch(server, /\/visual-preview/);
  assert.doesNotMatch(server, /\/card-editorial/);
  assert.doesNotMatch(server, /\/ai\\\/editorial/);
  assert.match(server, /createRouteHelpers\(/);
  assert.match(server, /candidateEventGroups:\s*routeHelpers\.candidateEventGroups/);
});

test('候选详情路由使用注入的 candidateEventGroups 返回事件组', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  let payload = null;
  const candidate = { id:578, hotspot_title:'测试候选' };
  const handled = await handleCandidateRoutes({
    request:{ method:'GET' }, response:{}, pathname:'/api/candidates/578', searchParams:new URLSearchParams(),
    root:'', config:{}, store:{ getCandidate(id) { return id === 578 ? { ...candidate } : null; }, findSimilarArticles(){}, findSimilarSocialCards(){} },
    body:async()=>({}), json(_response,status,data) { payload={status,data}; }, models:null, aiJobs:null,
    batchWorkdir(){}, articleWorkdir(){}, socialCardWorkdir(){}, writeUtf8(){}, candidateRepositoryUrl(){ return ''; },
    candidateEventGroups(current) { assert.equal(current.id,578); return [{event_id:'E1',card:{conclusion:'事实卡'}}]; },
    attachEventConclusions(items) { return items; }, evaluateCustomCardGate(){ return {}; },
  });
  assert.equal(handled,true);
  assert.equal(payload.status,200);
  assert.equal(payload.data.events[0].event_id,'E1');
  assert.equal(payload.data.event_card.conclusion,'事实卡');
});

test('批次候选列表使用轻量摘要，不读取候选详情研判', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  let payload = null;
  let summaryCalled = false;
  const handled = await handleCandidateRoutes({
    request: { method: 'GET' }, response: {}, pathname: '/api/batches/b1/candidates',
    searchParams: new URLSearchParams('track=article'), root: '', config: {},
    store: {
      listCandidates() { throw new Error('列表接口不应回退到完整候选查询'); },
      listCandidateSummaries() {
        summaryCalled = true;
        return [{ id: 1201, candidate_id: 'S001', hotspot_id: 7, hotspot_title: '列表标题',
          f_score: 61, pool_role: '核心8条', status: 'analyzed' }];
      },
      candidateHotspots() { return []; },
    }, body: async () => ({}), json(_response, status, data) { payload = { status, data }; },
    models: null, aiJobs: null, localSecurity: null, batchWorkdir() {}, articleWorkdir() {}, socialCardWorkdir() {},
    writeUtf8() {}, candidateRepositoryUrl() {}, candidateEventGroups() { throw new Error('列表接口不应读取事件详情'); },
    attachEventConclusions(items) { return items.map((item) => ({ ...item, event_conclusion: '事件结论' })); }, evaluateCustomCardGate() { return {}; },
  });
  assert.equal(handled, true);
  assert.equal(payload.status, 200);
  assert.equal(summaryCalled, true);
  assert.equal(payload.data[0].id, 1201);
  assert.equal(payload.data[0].f_score, 61);
  assert.equal(payload.data[0].event_conclusion, '事件结论');
  assert.equal('research_context' in payload.data[0], false);
});

test('事件热榜加入事件图文时写入事件图文输出模式', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  const calls = [];
  const socialCandidate = { id: 9, hotspot_id: 42, candidate_id: 'C001' };
  let editorial = { output_mode: 'wechat-tool-cards', status: 'DISCUSS' };
  let payload = null;
  const handled = await handleCandidateRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/batches/b1/candidates', searchParams: new URLSearchParams(),
    store: {
      addCandidates(batchId, hotspotIds, options) { calls.push({ batchId, hotspotIds, options }); return []; },
      listCandidates(batchId, track) { return track === 'social_cards' ? [socialCandidate] : []; },
      updateCandidateTrack(candidateId, track, fields) { calls.push({ candidateId, track, fields }); },
      getCardEditorial() { return editorial; },
      saveCardEditorial(candidateId, input) { editorial = input; calls.push({ candidateId, editorial }); },
    },
    body: async () => ({ hotspotIds: [42], tracks: ['social_cards'], socialOutputMode: 'wechat-event-cards', poolRole: '事件热榜图文' }),
    json(_response, status, data) { payload = { status, data }; },
  });
  assert.equal(handled, true);
  assert.equal(payload.status, 201);
  assert.deepEqual(calls[0], { batchId: 'b1', hotspotIds: [42], options: { tracks: ['social_cards'] } });
  assert.deepEqual(calls[1], { candidateId: 9, track: 'social_cards', fields: { output_mode: 'wechat-event-cards', pool_role: '事件热榜图文' } });
  assert.equal(editorial.output_mode, 'wechat-event-cards');
});

test('纯项目手动加入文章轨道时返回人工晋级提示', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  let payload = null; let added = false;
  const handled = await handleCandidateRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/batches/b1/candidates', searchParams: new URLSearchParams(),
    store: {
      getBatch() { return { hotspots: [{ id: 7, title: 'GitHub repository 发布新项目', url: 'https://github.com/acme/demo', source: 'github' }] }; },
      addCandidates() { added = true; return []; },
    },
    body: async () => ({ hotspotIds: [7], tracks: ['article'] }),
    json(_response, status, data) { payload = { status, data }; },
  });
  assert.equal(handled, true);
  assert.equal(payload.status, 409);
  assert.equal(payload.data.code, 'ARTICLE_ROUTE_REQUIRES_PROMOTION');
  assert.equal(added, false);
});

test('已有文章级事件分类时，不因单条开源仓库报道误拦截文章轨道', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  let payload = null; let added = false;
  const handled = await handleCandidateRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/batches/b1/candidates', searchParams: new URLSearchParams(),
    store: {
      getBatch() { return { hotspots: [{ id: 7, title: 'DeepSeek 开源部署仓库并发布新模型', url: 'https://github.com/deepseek-ai/demo' }] }; },
      listEventHotspots() { return [{ hotspot_id: 7, event_id: 'E7' }]; },
      getEventRecord() { return { content_class: 'open_source_technology', article_eligible: 1 }; },
      addCandidates() { added = true; return []; },
      listCandidates() { return []; },
    },
    body: async () => ({ hotspotIds: [7], tracks: ['article'] }),
    json(_response, status, data) { payload = { status, data }; },
  });
  assert.equal(handled, true);
  assert.equal(payload.status, 201);
  assert.equal(added, true);
});

test('人工晋级文章路线写入分类快照并创建文章轨道', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  let payload = null; const calls = [];
  const candidate = { id: 8, candidate_id: 'C008', batch_id: 'b1' };
  const db = { prepare() { return { run(...args) { calls.push(args); } }; } };
  const handled = await handleCandidateRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/candidates/8/promote-article', searchParams: new URLSearchParams(),
    store: {
      db,
      getCandidate() { return candidate; },
      addCandidateTracks(id, tracks, options) { calls.push([id, tracks, options]); },
      getCandidate() { return { ...candidate, content_class: 'open_source_technology' }; },
    },
    body: async () => ({ contentClass: 'open_source_technology', reason: '补充架构文档', evidence: [{ claim: '官方架构说明', role: 'technical_mechanism', sourceId: 'hotspot:7' }] }),
    json(_response, status, data) { payload = { status, data }; },
  });
  assert.equal(handled, true);
  assert.equal(payload.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][2].pool_role, '人工晋级文章');
});

test('服务端路由模块均可通过 Node 语法编译', () => {
  const routeDirectory=new URL('../server/platform/http/routes/',import.meta.url);
  const routeFiles=fs.readdirSync(routeDirectory).filter((name)=>name.endsWith('.mjs'));
  for(const name of routeFiles){
    const file=new URL(name,routeDirectory);
    const result=spawnSync(process.execPath,['--check',fileURLToPath(file)],{encoding:'utf8'});
    assert.equal(result.status,0,`${name} 编译失败：${result.stderr}`);
  }
});

test('all server route modules link through ESM with valid named exports', async () => {
  const routeDirectory = new URL('../server/platform/http/routes/', import.meta.url);
  const routeFiles = fs.readdirSync(routeDirectory).filter((name) => name.endsWith('.mjs'));
  for (const name of routeFiles) {
    await assert.doesNotReject(import(new URL(name, routeDirectory)), `${name} ESM link failed`);
  }
});

test('图文池补选未带路线字段时按热点推断：普通事件进入事件图文，GitHub 项目仍为工具图文', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  async function addSocial(hotspot) {
    const calls = [];
    let editorial = { output_mode: 'wechat-tool-cards', status: 'DISCUSS' };
    let payload = null;
    const candidate = { id: 9, hotspot_id: 42, candidate_id: 'C001' };
    const handled = await handleCandidateRoutes({
      request: { method: 'POST' }, response: {}, pathname: '/api/batches/b1/candidates', searchParams: new URLSearchParams(),
      store: {
        getBatch() { return { hotspots: [hotspot] }; },
        addCandidates() { return []; },
        listCandidates() { return [candidate]; },
        updateCandidateTrack(candidateId, track, fields) { calls.push({ candidateId, track, fields }); },
        getCardEditorial() { return editorial; },
        saveCardEditorial(candidateId, input) { editorial = input; calls.push({ candidateId, editorial }); },
        updateCandidate() {},
      },
      body: async () => ({ hotspotIds: [42], tracks: ['social_cards'] }),
      json(_response, status, data) { payload = { status, data }; },
    });
    assert.equal(handled, true);
    return { payload, calls, editorial };
  }
  const event = await addSocial({ id: 42, title: '京东注资追觅', url: 'https://readhub.cn/topic/8z5O4xh9FRb', source: 'readhub' });
  assert.equal(event.payload.status, 201);
  assert.equal(event.calls.find((item) => item.fields)?.fields.output_mode, 'wechat-event-cards', '普通事件补选不能落成工具图文');
  assert.equal(event.editorial.output_mode, 'wechat-event-cards');
  const repository = await addSocial({ id: 42, title: 'GitHub 开源项目', url: 'https://github.com/acme/demo', source: 'github' });
  assert.equal(repository.payload.status, 201);
  assert.equal(repository.calls.find((item) => item.fields)?.fields.output_mode, 'wechat-tool-cards', 'GitHub 项目仍进入工具图文');
  assert.equal(repository.editorial.output_mode, 'wechat-tool-cards');
});

test('图文预选手动加入时把榜单 G_social 评分详情写到新建的图文候选上', async () => {
  const { handleCandidateRoutes } = await import('../server/platform/http/routes/candidate-routes.mjs');
  let savedScore = null;
  let payload = null;
  const socialCandidate = { id: 9, hotspot_id: 42, candidate_id: 'C001' };
  const handled = await handleCandidateRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/batches/b1/candidates', searchParams: new URLSearchParams(),
    store: {
      getBatch() { return { hotspots: [{ id: 42, title: '京东注资追觅', url: 'https://readhub.cn/topic/x', source: 'readhub' }] }; },
      addCandidates() { return []; }, // 与真实 store 一致：默认只返回 article 轨，新的纯图文候选不在其中
      listCandidates(_batchId, track) { return track === 'social_cards' ? [socialCandidate] : []; },
      updateCandidateTrack() {},
      getCardEditorial() { return { output_mode: 'wechat-event-cards' }; },
      saveCardEditorial() {},
      updateCandidate() {},
      saveSocialScore(candidateId, score) { savedScore = { candidateId, score }; },
    },
    body: async () => ({
      hotspotIds: [42], tracks: ['social_cards'], track: 'social_cards',
      socialMaterialType: 'event', socialContentClass: 'news_event', socialOutputMode: 'wechat-event-cards',
      socialScoreDetails: { factSupport: 100, visualPotential: 73, readerValue: 64, contentClarity: 95, productionReadiness: 92, riskPenalty: 5, finalScore: 80.2, scoreModel: 'g_social-v1' },
    }),
    json(_response, status, data) { payload = { status, data }; },
  });
  assert.equal(handled, true);
  assert.equal(payload.status, 201);
  assert.equal(savedScore?.candidateId, 9, '评分必须写到 social_cards 中的新候选');
  assert.equal(savedScore?.score.finalScore, 80.2);
  assert.equal(savedScore?.score.scoreModel, 'g_social-v1');
});
