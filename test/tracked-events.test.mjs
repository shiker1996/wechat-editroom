import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Store } from '../server/platform/core/store.mjs';
import { TrackedEventService } from '../server/features/research/application/tracked-event-service.mjs';

function setup(t) {
  const store = new Store(':memory:');
  const service = new TrackedEventService({ store });
  t.after(() => store.db.close());
  const add = ({ title, summary = '', url, publishedAt, sourceKey = 'direct:a', sourceName = '来源A', tags, revision = 1, firstSeen = publishedAt }) => {
    const payload = {
      sourceKey, sourceName, sourceType: 'direct', sourceGroup: 'rsshub', title, url, canonicalUrl: url,
      summary, author: '记者', publishedAt, content: summary, externalId: url,
    };
    const info = store.db.prepare(
      `INSERT INTO collection_inbox(identity,source_id,revision,payload,digest,first_seen,last_seen,seen,archived,canonical_url,is_baseline)
       VALUES(?,?,?,?,?,?,?,?,0,?,0)`,
    ).run(`identity-${crypto.randomUUID()}`, 1, revision, JSON.stringify(payload), `digest-${crypto.randomUUID()}`, Date.parse(firstSeen), Date.parse(firstSeen), 0, url);
    const id = Number(info.lastInsertRowid);
    store.db.prepare(
      `INSERT INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,tags,created,finished,usage)
       VALUES(?,?,?,'done',0,'',0,?,?,?,?)`,
    ).run(id, revision, 'test-profile', JSON.stringify(tags), Date.parse(firstSeen), Date.parse(firstSeen), null);
    return id;
  };
  const index = (limit = 100) => {
    service.enqueueBackfill({ limit });
    return service.processJobs({ limit });
  };
  return { store, service, add, index };
}
const tag = (who, what, overrides = {}) => ({
  category: '科技', marketScope: '国内',
  eventParts: { who, what, object: overrides.object || what, actionType: overrides.actionType || '发布', where: '', when: '' },
  eventKey: `${who}|${what}`, preScores: {}, keywords: [],
  editorialCategorySignature: '[]', ...overrides,
});

test('路线图案例：公告、转载、同链接更正、迟到补录、独立事件与下一季度调价', async (t) => {
  const { service, add, index } = setup(t);
  const priceTags = tag('工具A', '专业版调价', { object: '专业版', actionType: '产品更新' });
  const announcement = { title: '工具A专业版涨至99元', summary: '官方公告：专业版订阅价格调整。', url: 'https://tool-a.example/pricing', publishedAt: '2026-12-14T02:00:00.000Z', tags: priceTags };
  add(announcement);
  index();
  let events = service.listEvents().items;
  assert.equal(events.length, 1);
  const e1 = events[0];
  assert.equal(e1.evidenceCount, 1);
  assert.equal(e1.cardRev, 1);
  let detail = service.eventDetail(e1.id);
  assert.equal(detail.currentCard.sourceStatements.length, 1);
  assert.equal(detail.currentCard.sourceStatements[0].value, '99');
  assert.equal(detail.currentCard.unverified.length, 1);
  assert.equal(detail.currentCard.facts.length, 0);
  assert.match(detail.currentCard.note, /据该来源称/);

  // 周二：三家媒体转载，其中一篇来自另一批次/来源；只增加出处，不重复提醒。
  add({ ...announcement, url: 'https://media-b.example/repost', sourceKey: 'direct:b', sourceName: '媒体B' });
  add({ ...announcement, url: 'https://media-c.example/repost', sourceKey: 'direct:c', sourceName: '媒体C' });
  add({ ...announcement, url: 'https://media-d.example/repost', sourceKey: 'direct:d', sourceName: '媒体D' });
  index();
  events = service.listEvents().items;
  assert.equal(events.length, 1);
  detail = service.eventDetail(e1.id);
  assert.equal(detail.currentCard.timeline.length, 1, '转载不产生新时间线节点');
  assert.equal(detail.currentCard.cardRev, 1, '转载不重生成卡片');
  assert.equal(detail.evidence.filter((row) => row.valid_to === null).length, 4);
  assert.equal(events[0].independentSources, 1, '同内容转载共享内容摘要，不放大独立来源数');
  assert.equal(detail.claims[0].sources.length, 4, '转载只增加出处');
  const changesAfterRepost = service.all('SELECT kind,progress FROM event_changes WHERE event_id=? ORDER BY seq', e1.id);
  assert.equal(changesAfterRepost.filter((change) => change.kind === 'source_added' && change.progress === 0).length, 3);

  // 周三：官方同一链接更正为 89 元。
  add({ ...announcement, title: '工具A专业版价格更正为89元', summary: '官方更正：专业版订阅价格。', publishedAt: '2026-12-16T03:00:00.000Z' });
  index();
  detail = service.eventDetail(e1.id);
  assert.equal(detail.currentCard.cardRev, 2);
  const correctionNode = detail.currentCard.timeline.find((node) => node.kind === 'correction');
  assert.ok(correctionNode);
  assert.equal(correctionNode.priorNodeId, detail.currentCard.timeline[0].id);
  const claims = detail.currentCard.claims;
  assert.ok(claims.some((claim) => claim.value === '99' && claim.status === 'superseded'));
  const current = claims.find((claim) => claim.status !== 'superseded');
  assert.equal(current.value, '89');
  assert.equal(current.supersedesId, claims.find((claim) => claim.value === '99').id);
  assert.equal(detail.currentCard.sourceStatements[0].value, '89');
  assert.ok(service.all('SELECT kind FROM event_changes WHERE event_id=?', e1.id).some((change) => change.kind === 'correction'));

  // 周四：补采到周二用户申诉原文，按发生时间插入，但不改变当前官方价格。
  add({
    title: '用户就工具A专业版涨价提出申诉', summary: '用户称原先 99 元的价格未提前告知。', url: 'https://user.example/appeal',
    publishedAt: '2026-12-15T06:00:00.000Z', sourceKey: 'direct:user', sourceName: '用户原帖',
    tags: tag('工具A', '专业版调价', { object: '专业版', actionType: '产品更新' }),
  });
  index();
  detail = service.eventDetail(e1.id);
  const timeline = service.eventTimeline(e1.id).items;
  assert.deepEqual(timeline.map((node) => node.kind), ['first_report', 'backfill_report', 'correction']);
  assert.equal(timeline[1].isBackfill, true);
  assert.equal(timeline[1].occurredAt, '2026-12-15T06:00:00.000Z');
  assert.equal(detail.currentCard.sourceStatements[0].value, '89', '迟到补录不覆盖当前官方价格');
  const backfillChange = service.all("SELECT progress FROM event_changes WHERE event_id=? AND kind='backfill_report'", e1.id)[0];
  assert.equal(backfillChange.progress, 0, '历史回填静默');
  assert.equal(detail.currentCard.cardRev, 2, '回填历史不重生成当前卡');

  // 周五：安全通告是独立事件，但同属工具 A 话题。
  add({
    title: '工具A发布安全通告', summary: '建议用户升级到最新版本。', url: 'https://tool-a.example/security', publishedAt: '2026-12-18T04:00:00.000Z',
    tags: tag('工具A', '发布安全通告', { object: '安全通告', actionType: '发布' }),
  });
  index();
  events = service.listEvents().items;
  assert.equal(events.length, 2);
  const e2 = events.find((event) => event.id !== e1.id);
  assert.notEqual(e2.id, e1.id);
  assert.equal(e2.eventRev, 1);
  assert.equal(service.eventDetail(e1.id).currentCard.cardRev, 2, '安全事件不影响价格卡');
  const topics = service.listTopics().items;
  const toolTopic = topics.find((topic) => topic.eventIds.includes(e1.id) && topic.eventIds.includes(e2.id));
  assert.ok(toolTopic, '两个事件自动归入同一主体话题');

  // 下季度：同产品再次调价按新生效期独立成事件，并关联前序事件。
  add({
    title: '工具A专业版涨至109元', summary: '新一季度价格调整。', url: 'https://tool-a.example/pricing-q2', publishedAt: '2027-03-01T02:00:00.000Z',
    tags: priceTags,
  });
  index();
  events = service.listEvents().items;
  assert.equal(events.length, 3);
  const e3 = events.find((event) => event.occurrenceKey === '2027-03');
  assert.ok(e3);
  assert.ok(service.eventDetail(e3.id).relatedEventIds.includes(e1.id));
  assert.equal(service.eventDetail(e1.id).currentCard.cardRev, 2);
});

test('同范围不同数值且未更正标为争议，双独立来源支持可核实', async (t) => {
  const { service, add, index } = setup(t);
  const tags = tag('工具B', '团队版定价', { object: '团队版', actionType: '发布' });
  add({ title: '工具B团队版定价为每人99元', summary: '', url: 'https://b.example/price', publishedAt: '2026-12-10T01:00:00.000Z', sourceKey: 'direct:b1', sourceName: '来源1', tags });
  index();
  const event = service.listEvents().items[0];
  add({ title: '工具B团队版定价为每人119元', summary: '', url: 'https://other.example/price', publishedAt: '2026-12-11T01:00:00.000Z', sourceKey: 'direct:b2', sourceName: '来源2', tags });
  index();
  let detail = service.eventDetail(event.id);
  assert.equal(detail.currentCard.disputes.length, 2);
  assert.equal(detail.currentCard.sourceStatements.length, 0);
  add({ title: '工具B团队版定价为每人119元', summary: '', url: 'https://third.example/price', publishedAt: '2026-12-12T01:00:00.000Z', sourceKey: 'direct:b3', sourceName: '来源3', tags });
  add({ title: '工具B团队版定价为每人119元', summary: '', url: 'https://fourth.example/price', publishedAt: '2026-12-13T01:00:00.000Z', sourceKey: 'direct:b4', sourceName: '来源4', tags });
  index();
  detail = service.eventDetail(event.id);
  assert.equal(detail.currentCard.disputes.length, 2);
  assert.equal(detail.currentCard.disputes.find((claim) => claim.value === '119').independentSources, 3);
  assert.equal(detail.currentCard.disputes.find((claim) => claim.value === '99').independentSources, 1);
});

test('待复核、人工关联、合并与撤销、拆分与撤销、关注已读和快照建批', async (t) => {
  const { service, store, add, index } = setup(t);
  const tags = tag('工具C', '发布新版本', { object: '客户端', actionType: '发布' });
  add({ title: '工具C发布新版本', summary: '', url: 'https://c.example/v1', publishedAt: '2026-12-10T01:00:00.000Z', tags });
  add({ title: '工具C发布新版本', summary: '', url: 'https://c.example/v2', publishedAt: '2026-12-11T01:00:00.000Z', sourceKey: 'direct:c2', sourceName: '来源2', tags });
  index();
  const events = service.listEvents().items;
  assert.equal(events.length, 1);
  const eventId = events[0].id;
  const evidence = service.eventDetail(eventId).evidence;
  assert.equal(evidence.length, 2);

  // 关注并从当前序号开始，产生进展后更新可读。
  const followed = service.follow('event', eventId);
  assert.equal(followed.object_id, eventId);
  add({ title: '工具C发布新版本', summary: '补充：体积更小。', url: 'https://c.example/v3', publishedAt: '2026-12-12T01:00:00.000Z', sourceKey: 'direct:c3', sourceName: '来源3', tags: tag('工具C', '发布新版本', { object: '客户端', actionType: '发布' }) });
  index();
  const updates = service.updates({ since: followed.follow_seq });
  assert.ok(updates.items.length >= 1);
  const maxSeq = updates.latestSeq;
  assert.equal(service.markRead({ objectType: 'event', objectId: eventId, seq: maxSeq }).updated, 1);
  assert.equal(service.listFollows().find((item) => item.object_id === eventId).unread, 0);
  assert.equal(service.markRead({ objectType: 'event', objectId: eventId, seq: 0 }).updated, 0, '已读游标不能倒退');

  // 从全局事件快照建批，重复 requestId 返回同一批次。
  const detail = service.eventDetail(eventId);
  const importInput = { eventId, requestId: 'event-import-1', cardRev: detail.currentCard.cardRev, date: '2026-12-18', maxAgeHours: 168 };
  const imported = service.importEvent(importInput);
  assert.ok(imported.batchId);
  assert.equal(imported.count, 3);
  assert.deepEqual(service.importEvent(importInput), imported);
  const batch = store.getBatch(imported.batchId);
  assert.equal(batch.stage, 'synthesis');
  assert.equal(batch.hotspots.length, 3);
  assert.equal(JSON.parse(batch.hotspots[0].raw_json).originEventId, eventId);
  assert.equal(service.worksForEvent(eventId).length, 0, '仅建批未生成候选前不算作品');

  // 通过两条共享相同 eventKey 的既有事件制造多强匹配，进入待复核。
  const normalized = service.get('SELECT normalized_json FROM tracked_events WHERE id=?', eventId).normalized_json;
  const now = new Date().toISOString();
  for (const id of ['E-manual-1', 'E-manual-2']) {
    store.db.prepare(`INSERT INTO tracked_events(id,title,who_key,action_type,object_key,occurrence_key,status,event_rev,fact_rev,first_seen_at,last_seen_at,created_at,updated_at,normalized_json)
      VALUES(?,?,?,?,?,?,'active',1,0,?,?,?,?,?)`).run(id, `候选 ${id}`, '工具c', '发布', '客户端', '2026-12', now, now, now, now, normalized);
  }
  const reviewEvidenceId = (() => {
    add({ title: '工具C发布新版本', summary: '第三条来源', url: 'https://c.example/v4', publishedAt: '2026-12-13T01:00:00.000Z', sourceKey: 'direct:c4', sourceName: '来源4', tags: tag('工具C', '发布新版本', { object: '客户端', actionType: '发布' }) });
    index();
    return service.listReviews({ status: 'open' }).items[0];
  })();
  assert.ok(reviewEvidenceId);
  assert.equal(reviewEvidenceId.status, 'open');
  assert.ok(reviewEvidenceId.candidates.length >= 2);
  const previewAttach = service.previewDecision({ operation: 'attach', evidenceId: reviewEvidenceId.evidenceId, eventId: 'E-manual-1' });
  const attached = service.applyDecision({ operation: 'attach', evidenceId: reviewEvidenceId.evidenceId, eventId: 'E-manual-1', expectedVersions: previewAttach.expectedVersions, previewHash: previewAttach.previewHash, requestId: 'attach-1', reason: '人工确认' });
  assert.equal(attached.eventId, 'E-manual-1');
  assert.equal(service.listReviews({ status: 'open' }).items.length, 0);

  // 合并 E-manual-2 到 E-manual-1，旧 ID 跳转；撤销后恢复。
  let detail1 = service.eventDetail('E-manual-1');
  const mergePreview = service.previewDecision({ operation: 'merge', keepEventId: 'E-manual-1', mergeEventIds: ['E-manual-2'] });
  const merged = service.applyDecision({ operation: 'merge', keepEventId: 'E-manual-1', mergeEventIds: ['E-manual-2'], expectedVersions: mergePreview.expectedVersions, previewHash: mergePreview.previewHash, requestId: 'merge-1', reason: '同一事件' });
  assert.equal(merged.keepEventId, 'E-manual-1');
  assert.equal(service.eventDetail('E-manual-2').canonicalId, 'E-manual-1');
  assert.equal(service.eventDetail('E-manual-2').event.id, 'E-manual-1');
  const afterMerge = service.get('SELECT status FROM tracked_events WHERE id=?', 'E-manual-2');
  assert.equal(afterMerge.status, 'merged');
  const undoPreview = service.previewDecision({ operation: 'undo', decisionId: merged.decisionId });
  const undone = service.applyDecision({ operation: 'undo', decisionId: merged.decisionId, expectedVersions: undoPreview.expectedVersions, previewHash: undoPreview.previewHash, requestId: 'undo-merge-1', reason: '误合并' });
  assert.equal(undone.undoneDecisionId, merged.decisionId);
  assert.equal(service.get('SELECT status FROM tracked_events WHERE id=?', 'E-manual-2').status, 'active');
  assert.equal(service.eventDetail('E-manual-2').canonicalId, null);

  // 拆分一条证据到新事件，再撤销拆分。
  detail1 = service.eventDetail('E-manual-1');
  const moving = detail1.evidence.find((item) => item.valid_to === null && item.evidence_id === reviewEvidenceId.evidenceId) || detail1.evidence.find((item) => item.valid_to === null);
  const splitPreview = service.previewDecision({ operation: 'split', eventId: 'E-manual-1', evidenceIds: [moving.evidence_id], newTitle: '人工拆分事件' });
  const split = service.applyDecision({ operation: 'split', eventId: 'E-manual-1', evidenceIds: [moving.evidence_id], newTitle: '人工拆分事件', expectedVersions: splitPreview.expectedVersions, previewHash: splitPreview.previewHash, requestId: 'split-1', reason: '不同事件' });
  assert.ok(split.newEventId);
  assert.equal(service.eventDetail(split.newEventId).currentCard.timeline.length >= 1, true);
  const undoPreview2 = service.previewDecision({ operation: 'undo', decisionId: split.decisionId });
  const undoneSplit = service.applyDecision({ operation: 'undo', decisionId: split.decisionId, expectedVersions: undoPreview2.expectedVersions, previewHash: undoPreview2.previewHash, requestId: 'undo-split-1', reason: '撤销拆分' });
  assert.equal(undoneSplit.undoneDecisionId, split.decisionId);
  assert.equal(service.get('SELECT 1 AS found FROM tracked_events WHERE id=?', split.newEventId)?.found || null, null);
  assert.equal(service.eventDetail('E-manual-1').evidence.filter((row) => row.valid_to === null).some((row) => row.evidence_id === moving.evidence_id), true);
});

test('撤销合并保留合并之后新增的关注、证据与批次关联，并恢复被合并事件原有映射', async (t) => {
  const { service, store, add, index } = setup(t);
  const tagsA = tag('工具D', '版本发布', { object: '客户端', actionType: '发布' });
  const tagsB = tag('工具D', '安全通告', { object: '安全通告', actionType: '发布' });
  add({ title: '工具D发布新版本', summary: '', url: 'https://d.example/version', publishedAt: '2026-12-10T01:00:00.000Z', sourceKey: 'direct:d1', tags: tagsA });
  add({ title: '工具D发布安全通告', summary: '', url: 'https://d.example/security', publishedAt: '2026-12-11T01:00:00.000Z', sourceKey: 'direct:d2', tags: tagsB });
  index();
  const events = service.listEvents().items;
  assert.equal(events.length, 2);
  const keepId = events.find((event) => event.title.includes('新版本') || service.eventDetail(event.id).currentCard.claims.length >= 0 && service.eventDetail(event.id).evidence[0].source_key === 'direct:d1').id;
  const oldId = events.find((event) => event.id !== keepId).id;
  const beforeOld = service.eventDetail(oldId);
  const importedBefore = service.importEvent({ eventId: oldId, requestId: 'd-before-merge', cardRev: beforeOld.cardRev, date: '2026-12-18', maxAgeHours: 168 });
  assert.equal(service.all('SELECT * FROM event_batch_refs WHERE batch_id=? AND event_id=?', importedBefore.batchId, oldId).length, 1);

  const mergePreview = service.previewDecision({ operation: 'merge', keepEventId: keepId, mergeEventIds: [oldId] });
  const merged = service.applyDecision({ operation: 'merge', keepEventId: keepId, mergeEventIds: [oldId], expectedVersions: mergePreview.expectedVersions, previewHash: mergePreview.previewHash, requestId: 'd-merge', reason: '同一工具事件' });
  assert.ok(merged.decisionId);
  // 合并后用户新增关注。
  service.follow('event', keepId);
  assert.ok(service.listFollows().find((follow) => follow.object_id === keepId));
  // 合并后新增证据进入保留事件。
  add({ title: '工具D发布新版本', summary: '补充：新版本已推送。', url: 'https://d.example/version-2', publishedAt: '2026-12-18T01:00:00.000Z', sourceKey: 'direct:d3', sourceName: '来源3', tags: tagsA });
  index();
  const afterEvidence = service.eventDetail(keepId).evidence.filter((row) => row.valid_to === null);
  assert.ok(afterEvidence.some((row) => row.source_key === 'direct:d3'));
  // 合并后新增的批次也关联到保留事件。
  const mergedDetail = service.eventDetail(keepId);
  const importedAfter = service.importEvent({ eventId: keepId, requestId: 'd-after-merge', cardRev: mergedDetail.cardRev, date: '2026-12-18', maxAgeHours: 168 });
  assert.ok(service.all('SELECT * FROM event_batch_refs WHERE batch_id=? AND event_id=?', importedAfter.batchId, keepId).length >= 1);

  const undoPreview = service.previewDecision({ operation: 'undo', decisionId: merged.decisionId });
  service.applyDecision({ operation: 'undo', decisionId: merged.decisionId, expectedVersions: undoPreview.expectedVersions, previewHash: undoPreview.previewHash, requestId: 'd-undo-merge', reason: '撤销合并' });

  assert.ok(service.listFollows().find((follow) => follow.object_id === keepId), '合并后新增的关注不能因撤销而丢失');
  const keepAfterUndo = service.eventDetail(keepId);
  assert.ok(keepAfterUndo.evidence.some((row) => row.valid_to === null && row.source_key === 'direct:d3'), '合并后新增证据仍属于保留事件');
  assert.ok(!keepAfterUndo.evidence.some((row) => row.valid_to === null && row.source_key === 'direct:d2'), '被合并事件的原有证据应回到原事件');
  assert.ok(service.eventDetail(oldId).evidence.some((row) => row.valid_to === null && row.source_key === 'direct:d2'), '被合并事件恢复其证据');
  assert.equal(service.get('SELECT status FROM tracked_events WHERE id=?', oldId).status, 'active');
  assert.equal(service.all('SELECT * FROM event_batch_refs WHERE batch_id=? AND event_id=?', importedBefore.batchId, oldId).length, 1, '合并前旧批次映射回到原事件');
  assert.ok(service.all('SELECT * FROM event_batch_refs WHERE batch_id=? AND event_id=?', importedAfter.batchId, keepId).length >= 1, '合并后新增批次关联保留在保留事件');
});

test('事件超过 500 个后仍能匹配长期关注的旧事件，不创建重复事件', async (t) => {
  const { service, store, add, index } = setup(t);
  const tags = tag('工具E', '版本发布', { object: '服务端', actionType: '发布' });
  add({ title: '工具E发布服务端版本', summary: '', url: 'https://e.example/v1', publishedAt: '2026-12-10T01:00:00.000Z', sourceKey: 'direct:e1', tags });
  index();
  const target = service.listEvents().items[0];
  assert.ok(target);
  const insert = store.db.prepare(
    `INSERT INTO tracked_events(id,title,who_key,action_type,object_key,occurrence_key,status,event_rev,fact_rev,first_seen_at,last_seen_at,last_progress_at,created_at,updated_at,normalized_json)
     VALUES(?,?,?,?,?,?,'active',1,1,?,?,?,?,?,?)`,
  );
  const now = new Date().toISOString();
  store.db.exec('SAVEPOINT decoys');
  for (let index = 0; index < 520; index += 1) {
    insert.run(`Z-decoy-${String(index).padStart(4, '0')}`, `无关事件 ${index}`, `无关主体${index}`, '其他', `对象${index}`, '2026-12', now, now, now, now, now, JSON.stringify({ whoKey: `无关主体${index}`, objectKey: `对象${index}`, actionType: '其他', entityKeys: [`无关主体${index}`, `对象${index}`], triggerKey: `事件${index}`, eventKey: `无关主体${index}|事件${index}`, timeWindow: '2026-12' }));
  }
  store.db.exec('RELEASE decoys');
  assert.equal(service.listEvents({ limit: 100 }).items.length, 100);
  assert.equal(service.all("SELECT count(*) count FROM tracked_events WHERE status='active'")[0].count, 521);
  add({ title: '工具E发布服务端版本', summary: '新进展。', url: 'https://e.example/v2', publishedAt: '2026-12-18T01:00:00.000Z', sourceKey: 'direct:e2', sourceName: '来源2', tags: tag('工具E', '版本发布', { object: '服务端', actionType: '发布' }) });
  index();
  assert.equal(service.all("SELECT count(*) count FROM tracked_events WHERE status='active'")[0].count, 521, '不应新建重复事件');
  assert.equal(service.eventDetail(target.id).evidence.filter((row) => row.valid_to === null).length, 2);
});

test('旧批次热点先行扫描时未打标，之后补标完成仍会被事件索引发现', async (t) => {
  const { service, store } = setup(t);
  const batchId = store.repositories.batches.create({ date: '2026-12-18', title: '旧批次' });
  store.addHotspots(batchId, 'rsshub', [{
    id: 'legacy-f', title: '工具F发布新功能', url: 'https://f.example/feature', sourceKey: 'direct:f', sourceType: 'direct', sourceName: '来源F',
    publishedAt: '2026-12-18T01:00:00.000Z', summary: '摘要', sourceGroup: 'rsshub',
  }]);
  // 第一次对账：热点尚无 aiTags，不应生成事件。
  service.enqueueBackfill({ limit: 100 });
  service.processJobs({ limit: 100 });
  assert.equal(service.all('SELECT count(*) count FROM tracked_events')[0].count, 0);
  assert.equal(service.all("SELECT count(*) count FROM event_jobs WHERE kind='hotspot_evidence'")[0].count, 0);
  // 之后旧热点补标；游标路径即使已走远也应通过补标钩子/对账重新发现。
  const hotspot = store.db.prepare('SELECT id FROM hotspots WHERE batch_id=?').get(batchId);
  store.updateHotspotTags(hotspot.id, {
    category: '科技', marketScope: '国内', eventParts: { who: '工具F', what: '发布新功能', object: '新功能', actionType: '发布' },
    eventKey: '工具F|发布新功能', preScores: {}, keywords: [],
  });
  assert.equal(service.all("SELECT count(*) count FROM event_jobs WHERE kind='hotspot_evidence' AND state='pending'")[0].count, 1);
  service.processJobs({ limit: 100 });
  const event = service.listEvents().items.find((item) => item.title.includes('工具F'));
  assert.ok(event, '补标后的旧热点应进入事件索引');
  assert.equal(service.all('SELECT * FROM event_batch_refs WHERE hotspot_id=? AND event_id=?', hotspot.id, event.id).length, 1);
  assert.equal(service.all("SELECT count(*) count FROM event_evidence WHERE origin_key LIKE 'batch:%'")[0].count, 1);
});

test('通用事实抽取覆盖模型发布、产品更新、开源、融资收购、政策、评测指标与官方回应，并把版本迭代记为进展', async (t) => {
  const { service, add, index } = setup(t);
  const samples = [
    { title: '星云发布Nova 2.0模型，开源版本同步上线', summary: '官方称推理速度提升30%，准确率达到92.5%。', url: 'https://nova.example/2-0', publishedAt: '2026-12-10T01:00:00.000Z', sourceKey: 'direct:nova', sourceName: '星云官网', tags: tag('星云', 'Nova 2.0发布', { object: 'Nova', actionType: '发布' }) },
    { title: '星河科技完成5亿元B轮融资', summary: '', url: 'https://fund.example/round-b', publishedAt: '2026-12-11T01:00:00.000Z', sourceKey: 'direct:fund', sourceName: '融资媒体', tags: tag('星河科技', 'B轮融资', { object: 'B轮', actionType: '融资' }) },
    { title: '宏远集团以20亿美元收购星图科技', summary: '', url: 'https://deal.example/mna', publishedAt: '2026-12-11T02:00:00.000Z', sourceKey: 'direct:deal', sourceName: '并购媒体', tags: tag('宏远集团', '收购星图科技', { object: '星图科技', actionType: '收购' }) },
    { title: '工信部发布《智能体服务管理办法》，新规将于2027年1月1日施行', summary: '', url: 'https://policy.example/agent', publishedAt: '2026-12-12T01:00:00.000Z', sourceKey: 'direct:policy', sourceName: '政策发布', tags: tag('工信部', '智能体服务管理办法', { object: '智能体服务管理办法', actionType: '政策' }) },
    { title: '星云就数据争议致歉并承诺补偿', summary: '', url: 'https://nova.example/response', publishedAt: '2026-12-13T01:00:00.000Z', sourceKey: 'direct:reply', sourceName: '星云声明', tags: tag('星云', '数据争议', { object: '数据争议', actionType: '争议回应' }) },
    { title: '云帆办公更新4.0版本，新增离线模式功能', summary: '', url: 'https://yunfan.example/4-0', publishedAt: '2026-12-13T02:00:00.000Z', sourceKey: 'direct:feature', sourceName: '云帆更新', tags: tag('云帆办公', '4.0功能更新', { object: '云帆办公', actionType: '产品更新' }) },
  ];
  for (const sample of samples) add(sample);
  index();
  const events = service.listEvents({ limit: 100 }).items;
  assert.equal(events.length, samples.length, '不同主体的事件不应互相合并');
  const claims = events.flatMap((event) => service.eventDetail(event.id).claims);
  const find = (predicate) => claims.find((claim) => claim.predicate.startsWith(predicate));
  assert.ok(find('model_release'), '模型发布');
  assert.match(find('model_release').value, /Nova 2\.0/i);
  assert.ok(find('open_source'), '开源发布');
  assert.ok(find('benchmark:速度'), '性能指标');
  assert.equal(find('benchmark:速度').value, '30');
  assert.ok(find('benchmark:准确率'), '评测结果');
  assert.equal(find('benchmark:准确率').value, '92.5');
  assert.ok(find('funding'), '融资');
  assert.equal(find('funding').value, '5');
  assert.equal(find('funding').unit, '亿元');
  assert.ok(find('acquisition'), '收购');
  assert.equal(find('acquisition').value, '20');
  assert.equal(find('acquisition').unit, '亿美元');
  assert.ok(find('policy'), '政策');
  assert.match(find('policy').value, /智能体服务管理办法/);
  assert.equal(find('policy').scope, '2027年1月1日');
  assert.ok(find('response'), '官方回应');
  assert.equal(find('response').value, 'apologize');
  assert.ok(find('feature'), '产品功能更新');
  assert.match(find('feature').value, /离线模式/);

  // 同一事件的版本迭代是进展，不把上一版标成争议。
  const nova = events.find((event) => service.eventDetail(event.id).evidence.some((row) => row.source_key === 'direct:nova'));
  add({ title: '星云发布Nova 2.1模型', summary: '', url: 'https://nova.example/2-1', publishedAt: '2026-12-18T01:00:00.000Z', sourceKey: 'direct:nova2', sourceName: '星云官网2', tags: tag('星云', 'Nova 2.1发布', { object: 'Nova', actionType: '发布' }) });
  index();
  const detail = service.eventDetail(nova.id);
  assert.equal(detail.currentCard.disputes.filter((claim) => claim.predicate === 'model_release').length, 0);
  const releases = detail.currentCard.sourceStatements.filter((claim) => claim.predicate === 'model_release').map((claim) => claim.value.toLowerCase());
  assert.ok(releases.some((value) => value.includes('2.0')));
  assert.ok(releases.some((value) => value.includes('2.1')));
  assert.ok(detail.currentCard.timeline.some((node) => node.kind === 'progress'));
});
