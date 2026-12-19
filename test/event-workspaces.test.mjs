import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { TrackedEventService } from '../server/features/research/application/tracked-event-service.mjs';
import { EventWorkspaceService } from '../server/features/research/application/event-workspace-service.mjs';
import { OpportunityService } from '../server/features/research/application/opportunity-service.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-workspace-'));
  const store = new Store(':memory:');
  const tracked = new TrackedEventService({ store, config: { workspaceRoot: dir } });
  const opportunities = new OpportunityService({ store, config: { workspaceRoot: dir }, trackedEvents: tracked, models: null });
  const workspaces = new EventWorkspaceService({ store, trackedEvents: tracked, opportunities });
  t.after(() => { try { store.db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const tag = (who, what, overrides = {}) => ({ category: '科技', marketScope: '国内', eventParts: { who, what, object: overrides.object || what, actionType: overrides.actionType || '发布', where: '', when: '' }, eventKey: `${who}|${what}`, preScores: {}, keywords: [], editorialCategorySignature: '[]' });
  const add = ({ title, summary = '', url, publishedAt, sourceKey = 'direct:a', sourceName = '来源A', tags }) => {
    const payload = { sourceKey, sourceName, sourceType: 'direct', sourceGroup: 'rsshub', title, url, canonicalUrl: url, summary, author: '记者', publishedAt, content: summary, externalId: url };
    const info = store.db.prepare('INSERT INTO collection_inbox(identity,source_id,revision,payload,digest,first_seen,last_seen,seen,archived,canonical_url,is_baseline) VALUES(?,?,?,?,?,?,?,?,0,?,0)').run(`id-${crypto.randomUUID()}`, 1, 1, JSON.stringify(payload), `d-${crypto.randomUUID()}`, Date.parse(publishedAt), Date.parse(publishedAt), 0, url);
    const id = Number(info.lastInsertRowid);
    store.db.prepare("INSERT INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,tags,created,finished,usage) VALUES(?,?,?,'done',0,'',0,?,?,?,NULL)").run(id, 1, 'test-profile', JSON.stringify(tags), Date.parse(publishedAt), Date.parse(publishedAt));
    return id;
  };
  const index = () => { tracked.enqueueBackfill({ limit: 500 }); return tracked.processJobs({ limit: 500 }); };
  return { store, tracked, opportunities, workspaces, add, index, tag };
}

test('事件草稿工作区：一个事件对应一篇“文章”或一份“图文”，内部容器不冒充旧批次；幂等且可回到编辑器', (t) => {
  const { store, tracked, opportunities, workspaces, add, index, tag } = setup(t);
  add({ title: '工具W发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://w.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:w1', sourceName: '官方', tags: tag('工具W', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const batchCountBefore = store.db.prepare('SELECT COUNT(*) AS count FROM batches').get().count;
  assert.equal(store.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 70);
  // 参数/对象校验：事件不存在时不留下内部批次。
  assert.throws(() => workspaces.create({ eventId: 'missing-event', kind: 'article', requestId: 'ws-missing' }), (error) => error.status === 404 && error.code === 'EVENT_NOT_FOUND');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM batches').get().count, batchCountBefore);
  assert.throws(() => workspaces.create({ eventId: event.id, kind: 'batch', requestId: 'ws-bad-kind' }), (error) => error.status === 422 && error.code === 'INVALID_KIND');
  // 事件 → 文章：创建单篇文章草稿，而不是“多文章批次”。
  const article = workspaces.create({ eventId: event.id, kind: 'article', requestId: 'ws-article-1' });
  assert.equal(article.kind, 'article'); assert.equal(article.kindLabel, '文章草稿'); assert.equal(article.editRoute, 'editorial');
  assert.equal(article.replayed, false); assert.ok(article.batchId); assert.ok(article.candidateRowId); assert.ok(article.hotspotIds.length >= 1);
  const internalBatch = store.getBatch(article.batchId);
  assert.equal(internalBatch.batch_type, 'event_workspace', '内部容器标记为事件工作区');
  assert.match(internalBatch.title, /文章草稿/); assert.match(internalBatch.note, /不是旧批次/);
  assert.deepEqual(JSON.parse(internalBatch.requested_tracks), ['article']);
  const articleCandidate = store.getCandidate(article.candidateRowId);
  assert.ok(articleCandidate?.candidate_id); assert.ok(store.listCandidates(article.batchId, 'article').some((item) => item.id === article.candidateRowId));
  // requestId 幂等：同参回放同一篇草稿/同一内部容器，不重复创建。
  const replay = workspaces.create({ eventId: event.id, kind: 'article', requestId: 'ws-article-1' });
  assert.equal(replay.replayed, true); assert.equal(replay.id, article.id); assert.equal(replay.batchId, article.batchId);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM event_workspaces').get().count, 1);
  assert.throws(() => workspaces.create({ eventId: event.id, kind: 'social_cards', requestId: 'ws-article-1' }), (error) => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT');
  // 同一事件还可创建“图文”草稿：独立工作区，不复用文章草稿容器；不产生旧批次归档条目。
  const social = workspaces.create({ eventId: event.id, kind: 'social_cards', requestId: 'ws-social-1' });
  assert.equal(social.kind, 'social_cards'); assert.equal(social.kindLabel, '图文草稿'); assert.equal(social.editRoute, 'social-editor');
  assert.notEqual(social.batchId, article.batchId); assert.notEqual(social.candidateRowId, article.candidateRowId);
  const socialBatch = store.getBatch(social.batchId);
  assert.equal(socialBatch.batch_type, 'event_workspace'); assert.deepEqual(JSON.parse(socialBatch.requested_tracks), ['social_cards']);
  const socialCandidate = store.getCandidate(social.candidateRowId);
  assert.equal(socialCandidate.material_type, 'event');
  assert.ok(store.listCandidates(social.batchId, 'social_cards').some((item) => item.id === social.candidateRowId));
  const listed = workspaces.list({ eventId: event.id });
  assert.equal(listed.items.length, 2); assert.ok(listed.items.some((item) => item.kind === 'article')); assert.ok(listed.items.some((item) => item.kind === 'social_cards'));
  // 内部工作草稿批次不出现在旧“批次与归档”的可见列表（前端按 batch_type 过滤）；旧普通批次仍存在。
  const batchesUi = fs.readFileSync(new URL('../public/src/views/batches.js', import.meta.url), 'utf8');
  assert.ok(batchesUi.includes("batch.batch_type !== 'event_workspace'"));
  const oppUi = fs.readFileSync(new URL('../public/src/views/opportunities.js', import.meta.url), 'utf8');
  for (const token of ['data-op-create-work="article"', 'data-op-create-work="social_cards"', '用事件写文章', '用事件做图文', 'event-workspaces', '已创建单篇文章草稿', '已创建单份图文草稿']) assert.ok(oppUi.includes(token), `事件详情仍缺文章/图文直达或旧批次措辞：${token}`);
  assert.ok(!oppUi.includes('用事件建文章批次')); assert.ok(!oppUi.includes('用事件建图文/文章批次')); assert.ok(!oppUi.includes('建文章批次</button>'));
  // 事件关系/综合选题 → 多事件聚合草稿：一个工作区聚合多个事件，直接进入对应编辑器。
  add({ title: '工具V发布视频生成模型，开放开发者试用', summary: '面向开发者开放新视频模型，免费额度月底前截止，可升级付费。', url: 'https://v.example/model', publishedAt: '2026-12-19T01:20:00.000Z', sourceKey: 'direct:v1', sourceName: '官方', tags: tag('工具V', '视频模型发布', { object: 'AI视频', actionType: '发布' }) });
  index();
  const allEvents = tracked.listEvents().items;
  assert.ok(allEvents.length >= 2, '需要两个事件验证聚合草稿');
  const composite = workspaces.createComposite({ eventIds: [event.id, allEvents.find((item) => item.id !== event.id).id], kind: 'article', title: 'AI写作价格变化综合选题', requestId: 'ws-composite-1' });
  assert.equal(composite.mode, 'aggregate'); assert.equal(composite.origin, 'event'); assert.equal(composite.eventIds.length, 2); assert.ok(composite.hotspotIds.length >= 2);
  assert.equal(composite.editRoute, 'editorial'); assert.equal(store.getBatch(composite.batchId).batch_type, 'event_workspace');
  assert.ok(store.getCandidate(composite.candidateRowId)); assert.equal(store.getCandidate(composite.candidateRowId).composite, 1);
  const compositeReplay = workspaces.createComposite({ eventIds: [...composite.eventIds].reverse(), kind: 'article', title: 'AI写作价格变化综合选题', requestId: 'ws-composite-1' });
  assert.equal(compositeReplay.replayed, true); assert.equal(compositeReplay.id, composite.id);
  assert.throws(() => workspaces.createComposite({ eventIds: [event.id], kind: 'article', requestId: 'ws-composite-single' }), (error) => error.status === 422 && error.code === 'COMPOSITE_EVENTS_REQUIRED');
  for (const token of ['data-hc-panel="relations"', 'hc-global-relations', 'event-relations/global', 'data-rel-composite', 'event-workspaces/composite', '用这些事件写聚合文章']) assert.ok(oppUi.includes(token), `缺少全局关系/聚合草稿入口：${token}`);

  // 研究报告 → 单事件文章草稿：不是旧报告建批；带报告来源、幂等，并可在事件详情“已有创作记录”看到。
  const detail = tracked.eventDetail(event.id);
  const ev = detail.evidence[0];
  const evidenceRow = store.db.prepare('SELECT title,content_hash FROM event_evidence WHERE evidence_id=?').get(ev.evidence_id);
  const reportId = 'report-ws-1';
  store.db.prepare('INSERT INTO event_research_reports(id,research_key,version,account_id,event_id,event_rev,fact_rev,question,evidence_manifest_json,content_json,status,valid,cost_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(reportId, 'rk-ws', 1, 'default', event.id, detail.eventRev || 1, detail.factRev, '报告问题：这对开发者意味着什么？', JSON.stringify([{ evidenceId: ev.evidence_id, title: evidenceRow.title, contentHash: evidenceRow.content_hash }]), JSON.stringify({ summary: '报告摘要', claimsSnapshot: [] }), 'completed', 1, '{}', Date.now());
  const reportWorkspace = workspaces.createFromReport({ reportId, kind: 'article', requestId: 'ws-report-article-1' });
  assert.equal(reportWorkspace.origin, 'report'); assert.equal(reportWorkspace.reportId, reportId); assert.match(reportWorkspace.kindLabel, /来自报告/);
  assert.equal(reportWorkspace.mode, 'report'); assert.deepEqual(reportWorkspace.eventIds, [event.id]); assert.equal(reportWorkspace.editRoute, 'editorial');
  assert.equal(store.getBatch(reportWorkspace.batchId).batch_type, 'event_workspace');
  assert.match(store.getBatch(reportWorkspace.batchId).note, /来自研究报告/);
  assert.ok(reportWorkspace.candidateRowId); assert.ok(opportunities.getResearchReport(reportId).valid);
  const reportReplay = workspaces.createFromReport({ reportId, kind: 'article', requestId: 'ws-report-article-1' });
  assert.equal(reportReplay.replayed, true); assert.equal(reportReplay.id, reportWorkspace.id);
  assert.ok(workspaces.list({ eventId: event.id }).items.some((item) => item.id === reportWorkspace.id && item.origin === 'report'));
  const invalidReportId = 'report-ws-invalid';
  store.db.prepare('INSERT INTO event_research_reports(id,research_key,version,account_id,event_id,event_rev,fact_rev,question,evidence_manifest_json,content_json,status,valid,cost_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(invalidReportId, 'rk-ws-bad', 1, 'default', event.id, detail.eventRev || 1, detail.factRev, '已失效报告', '[]', '{}', 'superseded', 0, '{}', Date.now());
  assert.throws(() => workspaces.createFromReport({ reportId: invalidReportId, kind: 'article', requestId: 'ws-report-invalid' }), (error) => error.status === 409 && error.code === 'REPORT_SUPERSEDED');
});
