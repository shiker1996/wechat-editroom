import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import {
  normalizeDailyRange, radarEventView, radarNewsItem, radarDailyFocus,
  ensureDailyReportBatch, latestDailyReportBatch, listDailyBriefBatches, dailyJobView,
} from '../server/features/articles/application/radar-daily.mjs';
import {
  buildMorningBriefFact, morningBriefEditorialDefaults, normalizeMorningBriefStoryboard,
  MORNING_BRIEF_PARADIGM_ID, MORNING_BRIEF_STORYBOARD_SKILL,
} from '../server/features/articles/application/daily-social-pipeline.mjs';
import { evaluateCustomCardGate } from '../server/features/social-cards/index.mjs';

const NOW = Date.parse('2026-12-22T04:00:00.000Z');
const HOUR = 3600000;

function sampleEvent(overrides = {}) {
  return {
    id: 'event-1', title: 'Anthropic 发布 Claude 新模型', time: NOW - HOUR, score: 79,
    eventCardStatus: 'ready',
    eventCard: {
      conclusion: 'Anthropic 发布两款新模型，定价与上一代持平。',
      background: '新模型面向编码与专业工作。',
      confirmed_facts: ['价格与上一代持平', '新增 3D 创作能力'],
      unverified: ['实际评测数据仍待核实'], disagreements: [],
      timeline: [{ time: '2026-12-22', fact: '正式发布' }],
    },
    items: [{
      id: 1, title: 'Claude 新模型上线', url: 'https://example.com/claude', published: NOW - HOUR,
      origins: [{ label: 'Readhub', role: 'fact' }, { label: 'TechCrunch', role: 'fact' }],
    }],
    platforms: 2, tags: { category: '产品与技术动态', subjects: ['Anthropic'], actions: ['发布', '产品更新'], occasions: ['产品发布'] },
    ...overrides,
  };
}

test('早报时间范围支持预设与自定义，并拒绝越界或倒置区间', () => {
  const preset = normalizeDailyRange({}, NOW);
  assert.equal(preset.preset, '24h');
  assert.equal(preset.from, NOW - 24 * HOUR);
  assert.equal(preset.to, NOW);
  assert.match(preset.label, /12\/21/);
  const custom = normalizeDailyRange({ from: NOW - 6 * HOUR, to: NOW - HOUR, preset: '48h' }, NOW);
  assert.equal(custom.preset, '48h');
  assert.equal(custom.hours, 5);
  const pureCustom = normalizeDailyRange({ from: NOW - 3 * HOUR, to: NOW }, NOW);
  assert.equal(pureCustom.preset, '');
  assert.throws(() => normalizeDailyRange({ from: NOW, to: NOW - 1 }, NOW), /开始时间必须早于结束时间/);
  assert.throws(() => normalizeDailyRange({ from: NOW - 200 * HOUR, to: NOW }, NOW), /近 7 天/);
  assert.throws(() => normalizeDailyRange({ from: NOW - HOUR, to: NOW + 60 * 60000 }, NOW), /不能晚于当前时间/);
});

test('雷达事件转早报输入：保留事件卡事实、来源链接与阅读视角', () => {
  const event = sampleEvent();
  const view = radarEventView(event);
  assert.equal(view.id, 'event-1');
  assert.equal(view.score, 79);
  assert.deepEqual(view.subjects, ['Anthropic']);
  assert.equal(view.confirmedFacts, 2);
  assert.equal(view.unverifiedCount, 1);
  const item = radarNewsItem(event);
  assert.equal(item.event_id, 'event-1');
  assert.deepEqual(item.key_facts, ['价格与上一代持平', '新增 3D 创作能力']);
  assert.deepEqual(item.uncertainties, ['实际评测数据仍待核实']);
  assert.equal(item.sources[0].url, 'https://example.com/claude');
  assert.equal(item.sources[0].source, 'Readhub / TechCrunch');
  assert.ok(item.event_time.endsWith('Z'));
  const second = sampleEvent({
    id: 'event-2', title: 'Anthropic 回应开发者质疑', time: NOW - 2 * HOUR, score: 56,
    tags: { category: '政策与公共议题', subjects: ['Anthropic', '开发者'], actions: ['争议回应'], occasions: ['社交讨论'] },
  });
  const range = normalizeDailyRange({}, NOW);
  const focus = radarDailyFocus([event, second], range);
  assert.equal(focus.source, 'radar');
  assert.ok(focus.labels.includes('Anthropic'));
  assert.equal(focus.relations.find((item) => item.dimension === 'who' && item.key === 'Anthropic').eventIds.length, 2);
  assert.equal(focus.relations.find((item) => item.dimension === 'what').key, '发布');
  assert.deepEqual(focus.eventIds, ['event-1', 'event-2']);
  const fallback = radarDailyFocus([sampleEvent({ id: 'bare', tags: {} })], range);
  assert.equal(fallback.relations.length, 0);
  assert.match(fallback.labels[0], /热点精选/);
});

test('雷达事件范围按事件时间过滤，只返回事件卡就绪的事件', () => {
  const store = new Store(':memory:');
  try {
    const radar = new Radar(store, null, () => false, { root: process.cwd(), config: {}, now: () => NOW });
    radar.save('radar:hn', 'HN', [
      { title: '旧事件', url: 'https://example.com/old', publishedAt: new Date(NOW - 48 * HOUR).toISOString() },
      { title: '新事件', url: 'https://example.com/new', publishedAt: new Date(NOW - 2 * HOUR).toISOString() },
      { title: '无卡事件', url: 'https://example.com/nocard', publishedAt: new Date(NOW - HOUR).toISOString() },
    ]);
    const rows = store.db.prepare('SELECT id, title FROM radar_items ORDER BY id').all();
    for (const row of rows.filter((item) => item.title !== '无卡事件')) {
      store.db.prepare("INSERT INTO radar_event_cards(event_id,fingerprint,card_json,status,error,generated_at,updated_at) VALUES(?,?,?,'ready','',?,?)")
        .run(String(row.id), `fp-${row.id}`, JSON.stringify({ conclusion: `${row.title}的结论`, confirmed_facts: ['事实'] }), NOW, NOW);
    }
    const recent = radar.eventsForRange(NOW - 24 * HOUR, NOW, { now: NOW });
    assert.deepEqual(recent.map((event) => event.title), ['新事件']);
    assert.equal(recent[0].eventCardStatus, 'ready');
    assert.equal(recent[0].eventCard.conclusion, '新事件的结论');
    assert.deepEqual(radar.eventsForRange(NOW - 72 * HOUR, NOW - 30 * HOUR, { now: NOW }).map((event) => event.title), ['旧事件']);
    assert.deepEqual(radar.eventsForRange(NOW - HOUR, NOW, { now: NOW }), [], '事件卡未就绪的事件不能进入早报');
  } finally { store.close(); }
});

test('每日早报使用隐藏的 daily 存储容器，不进入批次列表、当前批次与总览计数', () => {
  const store = new Store(':memory:');
  try {
    const regular = store.createBatch({ date: '2026-12-22', title: '普通批次', requestedTracks: ['article'] });
    const report = ensureDailyReportBatch(store, '2026-12-22');
    assert.equal(report.batch_type, 'daily');
    assert.equal(report.title, '每日早报｜2026-12-22');
    assert.equal(ensureDailyReportBatch(store, '2026-12-22').id, report.id, '同一天早报复用同一容器');
    assert.equal(ensureDailyReportBatch(store, '2026-12-21').id !== report.id, true);
    assert.equal(latestDailyReportBatch(store).id, report.id);
    assert.equal(store.listBatches(20).some((batch) => batch.id === report.id), false);
    assert.equal(store.listBatches(20, { includeDaily: true }).some((batch) => batch.id === report.id), true, '切换器数据源需包含新版早报批次');
    assert.equal(store.latestActiveBatch().id, regular.id);
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM batches WHERE batch_type='daily'").get().n >= 1, true);
  } finally { store.close(); }
});

test('往期早报归档统一列出新版早报与历史批次旧版早报，且不放开普通批次列表', () => {
  const store = new Store(':memory:');
  try {
    const legacyOld = store.createBatch({ date: '2026-08-24', title: '2026-08-24 每日选题', requestedTracks: ['article'] });
    store.saveDocument({ batchId: legacyOld.id, kind: 'daily-final', title: '旧版早报标题', content: '# 旧版早报\n正文', status: 'finalized' });
    const legacyDraftOnly = store.createBatch({ date: '2026-08-20', title: '仅草稿早报', requestedTracks: ['article'] });
    store.saveDocument({ batchId: legacyDraftOnly.id, kind: 'daily-draft', title: '仅草稿标题', content: '# 草稿', status: 'draft' });
    const ordinary = store.createBatch({ date: '2026-08-18', title: '普通文章批次', requestedTracks: ['article'] });
    store.saveDocument({ batchId: ordinary.id, kind: 'final', title: '普通文章', content: '# 普通文章\n正文', status: 'finalized' });
    const report = ensureDailyReportBatch(store, '2026-12-22');
    store.saveDocument({ batchId: report.id, kind: 'daily-final', title: '新版早报标题', content: '# 新版早报\n正文', status: 'finalized' });
    const legacySameDay = store.createBatch({ date: '2026-12-22', title: '同日旧版早报批次', requestedTracks: ['article'] });
    store.saveDocument({ batchId: legacySameDay.id, kind: 'daily-final', title: '同日旧版早报', content: '# 同日旧版\n正文', status: 'finalized' });
    const rows = listDailyBriefBatches(store);
    assert.deepEqual(rows.map((item) => item.batchId), [report.id, legacySameDay.id, legacyOld.id, legacyDraftOnly.id], '同日优先新版；旧版含终稿或草稿；普通文章批次不入归档');
    assert.equal(rows[0].source, 'radar');
    assert.equal(rows[0].title, '新版早报标题');
    assert.equal(rows[1].source, 'batch');
    assert.equal(rows[3].hasArticle, false, '只有草稿的旧批次仍可回看，但不伪造终稿');
    assert.equal(rows[3].title, '仅草稿标题');
    assert.equal(rows.some((item) => item.batchId === ordinary.id), false);
    assert.equal(listDailyBriefBatches(store, 2).length, 2);
    assert.equal(store.listBatches(20).some((item) => item.id === report.id), false, '归档回看不改变隐藏 daily 容器规则');
  } finally { store.close(); }
});

test('GET /api/daily 支持按 batchId 回看往期早报并返回归档元信息', () => {
  const routes = fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs', import.meta.url), 'utf8');
  assert.match(routes, /const archiveEntries = listDailyBriefBatches\(store, 40\)/);
  assert.match(routes, /searchParams\.get\('batchId'\)/);
  assert.match(routes, /\.filter\(\(item\) => item\.source === 'batch' \|\| item\.hasArticle \|\| item\.hasSocial\)/, '没有文档也没有图文的空每日容器不进入往期归档');
  assert.match(routes, /if \(!entry \|\| !history\.some\(\(item\) => item\.batchId === requestedBatchId\)\) return respond\(json, response, 404, \{ error: '往期早报不存在或已不可读取' \}\)/);
  assert.match(routes, /latestBatchId, history,/);
  assert.match(routes, /archive: reportBatch \? \{ isPast: reportBatch\.id !== latestBatchId, source:/);
  assert.match(routes, /hasSocial: Boolean\(manifest\), socialTitle:/);
});

test('新版早报批次进入 batch-switcher，历史早报仍挂在原批次下不迁移',()=>{
  const read=(file)=>fs.readFileSync(new URL(file,import.meta.url),'utf8');
  const dashboard=read('../public/src/views/dashboard.js');
  const main=read('../public/src/main.js');
  const batches=read('../public/src/views/batches.js');
  const daily=read('../public/src/views/daily.js');
  const stateFile=read('../public/src/core/state.js');
  const routes=read('../server/platform/http/routes/batch-routes.mjs');
  const repo=read('../server/platform/persistence/repositories/batch-repository.mjs');
  assert.match(dashboard,/request\("\/api\/batches\?limit=500&includeDaily=1"\)/,'创作总览加载含新版早报的批次供切换器使用');
  assert.doesNotMatch(dashboard,/<optgroup/,'切换器按创建时间倒序平铺，不再分组');
  assert.match(dashboard,/const ordered = \[\.\.\.activeBatches\]\.sort\(\(a,b\) =>/);
  assert.match(dashboard,/Date\.parse\(b\.created_at\) \|\| 0\) - \(Date\.parse\(a\.created_at\) \|\| 0\)/,'切换器按创建时间倒序排列');
  assert.match(dashboard,/const type=batch\.batch_type==="daily"\?"每日早报":"创作记录"/,'每个选项带创作记录类型前缀');
  assert.match(dashboard,/ordered\.map\(batch => \{/);
  assert.match(dashboard,/escapeHtml\(type\)/);
  assert.match(main,/selected\?\.batch_type === "daily" && \["dashboard", "overview"\]\.includes\(current\)/);
  assert.match(main,/state\.pendingDailyBatchId = value;\s*await go\("daily"\)/,'从创作总览/选题总览选择早报批次进入每日早报');
  assert.match(main,/state\.activeBatchId = value;\s*await go\(current === "dashboard" && value \? `dashboard\/record\/\$\{encodeURIComponent\(value\)\}`/,'创作总览切换批次进入对应记录工作区');
  assert.match(main,/current==="overview" && location\.hash\.startsWith\("#overview\/"\)/,'选题总览保留当前子页');
  assert.match(daily,/state\.pendingDailyBatchId/);
  assert.match(daily,/requestDaily\(range,\{batchId:archiveBatchId\}\)/);
  assert.match(stateFile,/pendingDailyBatchId: ""/);
  assert.match(batches,/const all = \[\.\.\.state\.batches\]\.sort/,'创作管理合并展示含每日早报的全量创作记录');
  assert.match(batches,/recordTime\(b\) - recordTime\(a\)/,'创作管理按时间倒序');
  assert.match(batches,/data-daily-record=/,'每日早报在创作管理中可进入每日早报页');
  assert.match(routes,/const includeDaily = \['1', 'true'\]\.includes/);
  assert.match(repo,/list\(limit = 60, \{ includeDaily = false \} = \{\}\)/);
  assert.match(repo,/WHERE b\.batch_type<>'daily' ORDER BY batch_date DESC, created_at DESC LIMIT \?`\)\.all\(limit\)/,'limit 只约束创作批次');
  assert.match(repo,/WHERE b\.batch_type='daily' ORDER BY batch_date DESC, created_at DESC`\)\.all\(\)/,'includeDaily 时附带全部新版早报容器');
});

test('雷达来源早报在生成链路中跳过批次补卡，并记录来源、范围与事件快照', () => {
  const pipeline = fs.readFileSync(new URL('../server/features/articles/llm/daily-pipeline.mjs', import.meta.url), 'utf8');
  const handlers = fs.readFileSync(new URL('../server/features/batches/application/ai-job-handlers.mjs', import.meta.url), 'utf8');
  const routes = fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs', import.meta.url), 'utf8');
  assert.match(pipeline, /const radarSource = source === 'radar' && Array\.isArray\(sourceEvents\)/);
  assert.match(pipeline, /if \(radarSource\) \{[\s\S]*?读取热点雷达所选[\s\S]*?\} else \{[\s\S]*?ensureBatchEventCards/);
  assert.match(pipeline, /source: radarSource \? 'radar' : 'batch', time_range: radarSource \? sourceRange : null/);
  assert.match(pipeline, /来源：热点雷达事件卡/);
  assert.match(handlers, /sourceEvents: options\.sourceEvents \|\| null/);
  assert.match(routes, /if \(ids\.length < 2\) return respond\(json, response, 400, \{ error: '请至少选择 2 个热点事件' \}\)/);
  assert.match(routes, /if \(selected\.length !== ids\.length\) return respond\(json, response, 409/);
  assert.match(routes, /ensureDailyReportBatch\(store, reportDate\)/);
  assert.match(routes, /id: reportBatch\.id, title: reportBatch\.title/);
});

test('早报图文以 morning_brief 事实基座复用现有图文故事板契约，不绕过 CARD GATE', () => {
  const range = normalizeDailyRange({}, NOW);
  const focus = { labels: ['Anthropic', 'Claude'], relations: [{ dimension: 'who', key: 'Anthropic' }] };
  const news = [
    radarNewsItem(sampleEvent()),
    radarNewsItem(sampleEvent({ id: 'event-2', title: 'Anthropic 回应开发者质疑', time: NOW - 2 * HOUR, score: 56, tags: { category: '政策与公共议题', subjects: ['Anthropic', '开发者'], actions: ['争议回应'], occasions: ['社交讨论'] } })),
  ];
  const fact = buildMorningBriefFact(news, { focus, range, date: '2026-12-22' });
  assert.equal(fact.kind, 'custom');
  assert.equal(fact.content_type, 'morning_brief');
  assert.equal(fact.content_type_label, '每日早报');
  assert.equal(fact.morning_brief.events.length, 2);
  assert.equal(fact.morning_brief.date, '2026-12-22');
  assert.equal(fact.items.length, 2);
  assert.ok(fact.points.length >= 3, '核心要点至少 3 条，满足通用事实门禁');
  assert.ok(fact.points.every((point) => point.source_level === 'user_material' && point.source_url));
  assert.equal(fact.morning_brief.events[0].sources[0].url, 'https://example.com/claude');
  assert.match(fact.thesis, /今日主线：Anthropic、Claude/);
  const defaults = morningBriefEditorialDefaults({ focus });
  assert.ok(defaults.target_reader && defaults.pain_point && defaults.must_disclose && defaults.forbidden_claims);
  const gate = evaluateCustomCardGate({}, { data: fact }, defaults);
  assert.equal(gate.ready, true, gate.issues.join('；'));
  assert.ok(gate.checks.some((item) => item.key === 'items' && /早报事件条目/.test(item.label)));

  const plan = normalizeMorningBriefStoryboard({
    card_plan: [
      { kind: 'cover', role: 'cover', title: '今日主线：模型竞争升级', goal: '交代今天两条发布主线。', evidence: ['event-1', 'event-2'], layout_style: 'auto', content_blocks: [{ type: 'highlight', title: '导读', content: '两家公司同日更新模型。', source_refs: ['event-1', 'event-2'], visual: { emphasis: 'hero', tone: 'accent', icon: 'ai' } }] },
      { kind: 'highlight', role: 'feature', title: '发布节奏：两线并进', goal: '让读者知道价格与能力变化。', evidence: ['event-1'], layout_style: 'editorial', content_blocks: [{ type: 'list', title: '已确认变化', items: ['定价与上一代持平', '新增 3D Builds'], source_refs: ['event-1'] }] },
      { kind: 'highlight', role: 'feature', title: '争议与回应', goal: '说明仍有待核实的主张。', evidence: ['event-2'], layout_style: 'timeline', content_blocks: [{ type: 'list', title: '待核实项', items: ['评测数据待核实'], source_refs: ['event-2'], visual: { tone: 'warning', icon: 'warning' } }] },
      { kind: 'highlight', role: 'risk', title: '观察边界', goal: '列出来源与边界。', evidence: ['event-1', 'event-2'], layout_style: 'checklist', content_blocks: [{ type: 'note', title: '边界', content: '仅依据事件卡与公开来源整理。', source_refs: ['event-1', 'event-2'] }] },
      { kind: 'ending', role: 'ending', title: '接下来观察什么', goal: '用一个具体问题收束。', evidence: ['event-1', 'event-2'], layout_style: 'auto', content_blocks: [{ type: 'note', title: '本期来源', content: '来源：公开报道。未核实信息已标注。', source_refs: ['event-1', 'event-2'] }] },
    ],
  }, { seed: 'batch|candidate' });
  assert.equal(plan.length, 5);
  assert.equal(plan[0].title, '今日主线：模型竞争升级', '封面标题保留完整主张');
  assert.equal(plan[1].title, '发布节奏', '内容页标题去除冒号后的解释句');
  assert.equal(plan[1].goal, '价格与能力变化。', '剔除“让读者知道”等内部指令');
  assert.equal(plan[4].role, 'ending');
  assert.ok(plan.every((page) => page.title && page.goal && Array.isArray(page.content_blocks) && page.content_blocks.length));
  assert.equal(MORNING_BRIEF_PARADIGM_ID, 'daily-brief');
  assert.equal(MORNING_BRIEF_STORYBOARD_SKILL, 'morning-brief-storyboard');
});

test('每日早报图文接入现有图文故事板、固定视觉范式、AI 视觉生成与发布文案链路', () => {
  const pipeline = fs.readFileSync(new URL('../server/features/articles/application/daily-social-pipeline.mjs', import.meta.url), 'utf8');
  const routes = fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs', import.meta.url), 'utf8');
  const skill = JSON.parse(fs.readFileSync(new URL('../skills/morning-brief-storyboard/skill.json', import.meta.url), 'utf8'));
  assert.equal(skill.id, 'morning-brief-storyboard');
  assert.deepEqual(skill.contentTypes, ['morning_brief']);
  assert.ok(skill.entryPoints.includes('social-custom'));
  assert.equal(skill.kind, 'storyboard');
  assert.match(pipeline, /MORNING_BRIEF_STORYBOARD_SKILL = 'morning-brief-storyboard'/);
  assert.match(pipeline, /resolveSocialCardStageSkills\(/);
  assert.match(pipeline, /buildSocialCardStoryboardSystemPrompt\(/);
  assert.match(pipeline, /runSocialCardBeautify\(/);
  assert.match(pipeline, /styleBrief: MORNING_BRIEF_STYLE_BRIEF/);
  assert.match(pipeline, /visual_paradigm_json: JSON\.stringify\(visualParadigm\)/);
  assert.match(pipeline, /custom-fact-sheet\.json/);
  assert.match(pipeline, /publish-title\.txt/);
  assert.match(pipeline, /copy\.txt/);
  assert.match(pipeline, /ai-beautified-output/);
  assert.match(routes, /socialManifest\.candidateId/);
  assert.match(routes, /zipUrl:/);
  assert.match(routes, /detailUrl:/);
  assert.doesNotMatch(routes, /\/api\/daily\/social\/image\//, '不再提供旁路自绘图片接口');
});

test('每日早报任务持久化与视图保留文章/图文类型，失败任务可按原类型重试', () => {
  const store = new Store(':memory:');
  try {
    const batch = store.createBatch({ date: '2026-12-22', title: '早报图文测试', requestedTracks: [] });
    const social = store.createAiRun({ id: 'run-social', batchId: batch.id, type: 'daily', provider: 'p', queued: true, focuses: [{ dimension: 'event', key: 'e1' }], outputKind: 'social' });
    assert.equal(JSON.parse(social.result_json).outputKind, 'social');
    assert.deepEqual(JSON.parse(social.result_json).focuses, [{ dimension: 'event', key: 'e1' }]);
    const article = store.createAiRun({ id: 'run-article', batchId: batch.id, type: 'daily', provider: 'p', queued: true, focuses: [{ dimension: 'event', key: 'e1' }] });
    assert.equal(JSON.parse(article.result_json).outputKind, undefined, '文章任务保持历史 result_json 形状');
    const view = dailyJobView({ id: 'run-social', status: 'failed', progress: '失败', error: 'x', provider: 'p', result_json: social.result_json, created_at: 'a', updated_at: 'b' });
    assert.equal(view.outputKind, 'social');
    assert.deepEqual(view.focuses, [{ dimension: 'event', key: 'e1' }]);
    const done = dailyJobView({ id: 'run-done', status: 'completed', provider: 'p', result_json: JSON.stringify({ source: 'radar', outputKind: 'social', eventIds: ['e1', 'e2'], range: { from: 1, to: 2 }, focuses: [] }), created_at: 'a', updated_at: 'b' });
    assert.equal(done.outputKind, 'social');
    assert.deepEqual(done.eventIds, ['e1', 'e2']);
  } finally { store.close(); }
});
