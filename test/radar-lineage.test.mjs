import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { reconcileRadarLineage, readRadarCanonicalMap, readRadarEvolution, currentLineageIdentities } from '../server/features/collection/application/radar-lineage.mjs';
import { attachRadarCatalog } from '../server/features/collection/application/radar-catalog.mjs';
import { attachRadarEvidence } from '../server/features/collection/application/radar-evidence.mjs';

function setup(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return store;
}

test('事件快照身份：扩展改名沿用 canonical，合并与拆分记录沿革', (t) => {
  const store = setup(t);
  const db = store.db;
  let now = 1_800_000_000_000;
  let result = reconcileRadarLineage({ db, events: [
    { id: 'evt-a', title: '事件 A', itemIds: [1, 2] },
    { id: 'evt-b', title: '事件 B', itemIds: [3, 4] },
  ], now });
  assert.deepEqual(Object.fromEntries(result.canonicalByEvent), { 'evt-a': 'evt-a', 'evt-b': 'evt-b' });
  assert.deepEqual(result.actions.map((item) => item.action).sort(), ['created', 'created']);

  // 原事件 A 的素材继续存在并出现改名/扩展：仍沿用 canonical evt-a。
  result = reconcileRadarLineage({ db, events: [
    { id: 'evt-a-renamed', title: '事件 A 扩展', itemIds: [1, 2, 5] },
    { id: 'evt-b', title: '事件 B', itemIds: [3, 4] },
  ], now: now += 1000 });
  assert.equal(result.canonicalByEvent.get('evt-a-renamed'), 'evt-a');
  assert.equal(result.canonicalByEvent.get('evt-b'), 'evt-b');
  assert.equal(readRadarCanonicalMap(db).get('evt-a-renamed'), 'evt-a');
  assert.equal(currentLineageIdentities(db, ['evt-a'])[0].currentEventId, 'evt-a-renamed');

  // 两个旧事件被合并成一个当前事件：继承重叠较大的 evt-a，evt-b 标记 merged。
  result = reconcileRadarLineage({ db, events: [{ id: 'evt-ab-merged', title: 'A 与 B 合并', itemIds: [1, 2, 3, 4, 5] }], now: now += 1000 });
  assert.equal(result.canonicalByEvent.get('evt-ab-merged'), 'evt-a');
  let identities = currentLineageIdentities(db, ['evt-a', 'evt-b']);
  assert.equal(identities.find((item) => item.canonicalId === 'evt-a').status, 'active');
  assert.deepEqual(identities.find((item) => item.canonicalId === 'evt-a').mergedFrom, ['evt-b']);
  assert.equal(identities.find((item) => item.canonicalId === 'evt-b').status, 'merged');
  const mergedEvolution = readRadarEvolution(db, 'evt-a', 10);
  assert.ok(mergedEvolution.some((entry) => entry.action === 'merged' && entry.eventId === 'evt-ab-merged' && entry.detail.mergedFrom?.includes('evt-b')));
  assert.ok(readRadarEvolution(db, 'evt-b', 5).some((entry) => entry.action === 'merged_into'));

  // 合并后的事件再拆成两个当前事件：主要子事件沿用 evt-a，另一子事件获得新身份并记录 splitFrom。
  result = reconcileRadarLineage({ db, events: [
    { id: 'evt-split-main', title: '拆分主事件', itemIds: [1, 2, 5] },
    { id: 'evt-split-tail', title: '拆分尾事件', itemIds: [3, 4] },
  ], now: now += 1000 });
  assert.equal(result.canonicalByEvent.get('evt-split-main'), 'evt-a');
  assert.equal(result.canonicalByEvent.get('evt-split-tail'), 'evt-split-tail');
  const splitIdentity = currentLineageIdentities(db, ['evt-split-tail'])[0];
  assert.equal(splitIdentity.status, 'active');
  assert.deepEqual(splitIdentity.splitFrom, ['evt-a']);
  const splitEvolution = readRadarEvolution(db, 'evt-split-tail', 5);
  assert.ok(splitEvolution.some((entry) => entry.action === 'split' && entry.detail.splitFrom?.includes('evt-a')));

  // 旧事件未进入新快照：标记 inactive，不删除历史沿革。
  result = reconcileRadarLineage({ db, events: [{ id: 'evt-split-main', title: '拆分主事件', itemIds: [1, 2, 5] }], now: now += 1000 });
  assert.equal(result.canonicalByEvent.get('evt-split-main'), 'evt-a');
  const tailAfterDrop = currentLineageIdentities(db, ['evt-split-tail'])[0];
  assert.equal(tailAfterDrop.status, 'inactive');
  assert.ok(readRadarEvolution(db, 'evt-split-tail', 10).some((entry) => entry.action === 'inactive'));
});

test('改名后的当前事件可从 canonical 身份读取既有标签与事件卡', (t) => {
  const store = setup(t);
  const db = store.db;
  reconcileRadarLineage({ db, events: [{ id: 'old-event-id', title: '事件 A', itemIds: [1, 2] }], now: 1000 });
  reconcileRadarLineage({ db, events: [{ id: 'new-event-id', title: '事件 A 更新', itemIds: [1, 2, 3] }], now: 2000 });
  const now = Date.now();
  db.prepare(`INSERT INTO radar_event_tags(event_id,fingerprint,tags_json,status,error,generated_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
    .run('old-event-id', 'fp', JSON.stringify({ eventId: 'old-event-id', category: '产品与技术动态', subjects: ['OpenAI'], actions: ['发布'], occasions: ['产品发布'] }), 'ready', '', now, now);
  db.prepare(`INSERT INTO radar_event_cards(event_id,fingerprint,card_json,status,error,generated_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
    .run('old-event-id', 'card-fp', JSON.stringify({ conclusion: '旧事件卡结论', revision: 2, evidenceItemCount: 3 }), 'ready', '', now, now);
  const attached = attachRadarCatalog(db, [{ id: 'new-event-id', title: '事件 A 更新' }, { id: 'unrelated-event', title: '未入账事件' }]);
  const renamed = attached.events.find((event) => event.id === 'new-event-id');
  assert.equal(renamed.canonicalId, 'old-event-id');
  assert.equal(renamed.tags.category, '产品与技术动态');
  assert.equal(renamed.eventCard.conclusion, '旧事件卡结论');
  assert.equal(renamed.eventCardStatus, 'ready');
  assert.equal(attached.events.find((event) => event.id === 'unrelated-event').canonicalId, 'unrelated-event');
  assert.equal(attached.events.find((event) => event.id === 'unrelated-event').eventCard, null);
});

test('旧快照存在重复 canonical 时，重新归组只保留一个身份且重复执行稳定', (t) => {
  const { db } = setup(t);
  reconcileRadarLineage({ db, events: [{ id: 'group', itemIds: [1, 2] }], now: 1000 });
  // 模拟旧版本将同一个身份同时分配给分组与单素材事件。
  db.prepare('INSERT INTO radar_event_lineage_snapshots VALUES(?,?,?,?,?)')
    .run('3', 'group', '["3"]', '单素材', 1000);
  const events = [{ id: '3', itemIds: [3] }, { id: 'group', itemIds: [1, 2] }];
  let result = reconcileRadarLineage({ db, events, now: 2000 });
  assert.equal(result.canonicalByEvent.get('group'), 'group');
  assert.notEqual(result.canonicalByEvent.get('3'), 'group');
  assert.equal(new Set(result.canonicalByEvent.values()).size, 2);
  const repaired = Object.fromEntries(result.canonicalByEvent);
  result = reconcileRadarLineage({ db, events: [...events].reverse(), now: 3000 });
  assert.deepEqual(Object.fromEntries(result.canonicalByEvent), repaired);
  assert.equal(new Set(readRadarCanonicalMap(db).values()).size, 2);
  db.prepare('INSERT INTO radar_event_cards VALUES(?,?,?,?,?,?,?)')
    .run('group', 'fp', JSON.stringify({ conclusion: '分组事件卡' }), 'ready', '', 1000, 1000);
  const attached = attachRadarCatalog(db, events);
  assert.equal(attached.events.find((event) => event.id === 'group').eventCard.conclusion, '分组事件卡');
  assert.equal(attached.events.find((event) => event.id === '3').eventCard, null);
});

test('拆分时新事件 ID 与已被继承的身份相同也不能复用该身份', (t) => {
  const { db } = setup(t);
  reconcileRadarLineage({ db, events: [{ id: 'original', itemIds: [1, 2, 3] }], now: 1000 });
  reconcileRadarLineage({ db, events: [{ id: 'renamed', itemIds: [1, 2, 3] }], now: 2000 });
  const events = [{ id: 'main', itemIds: [1, 2] }, { id: 'original', itemIds: [3] }];
  const result = reconcileRadarLineage({ db, events, now: 3000 });
  assert.equal(result.canonicalByEvent.get('main'), 'original');
  assert.notEqual(result.canonicalByEvent.get('original'), 'original');
  assert.equal(new Set(result.canonicalByEvent.values()).size, 2);
  const again = reconcileRadarLineage({ db, events, now: 4000 });
  assert.deepEqual(Object.fromEntries(again.canonicalByEvent), Object.fromEntries(result.canonicalByEvent));
});

test('离开分析快照的旧单素材不能冒领另一事件继承的数字 canonical 卡片和证据', (t) => {
  const { db } = setup(t);
  // 真实场景：item 4031 的稳定身份先属于 LazyIDE；合并再拆分后，
  // canonical 4031 被 Fowler 事件继承，而 item 4031 本身退出分析快照，
  // 仍作为未分组素材出现在列表里。
  reconcileRadarLineage({ db, events: [
    { id: '4031', title: 'LazyIDE', itemIds: ['4031'] },
    { id: '4139', title: 'Fowler', itemIds: ['4139'] },
  ], now: 1000 });
  reconcileRadarLineage({ db, events: [{ id: 'radar-g', title: '合并事件', itemIds: ['4031', '4139'] }], now: 2000 });
  reconcileRadarLineage({ db, events: [{ id: '4139', title: 'Fowler', itemIds: ['4139'] }], now: 3000 });
  assert.equal(readRadarCanonicalMap(db).get('4139'), '4031');
  const now = Date.now();
  db.prepare(`INSERT INTO radar_event_cards(event_id,fingerprint,card_json,status,error,generated_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
    .run('4031', 'card-fp', JSON.stringify({ conclusion: 'Fowler 事件卡', revision: 4 }), 'ready', '', now, now);
  db.prepare(`INSERT INTO radar_evidence_snapshots(canonical_id,event_id,status,snapshot_json,updated_at) VALUES(?,?,?,?,?)`)
    .run('4031', '4139', 'ready', '{}', now);
  const events = [{ id: 4031, title: 'LazyIDE' }, { id: '4139', title: 'Fowler' }];
  const attached = attachRadarCatalog(db, events);
  const lazy = attached.events.find((event) => event.id === 4031);
  const fowler = attached.events.find((event) => event.id === '4139');
  assert.equal(lazy.catalogId, 'radar-item:4031');
  assert.equal(lazy.eventCard, null);
  assert.equal(fowler.catalogId, '4031');
  assert.equal(fowler.eventCard.conclusion, 'Fowler 事件卡');
  const legacy = attachRadarEvidence(db, events);
  assert.equal(legacy.find((event) => event.id === 4031).catalogId, 'radar-item:4031');
  assert.equal(legacy.find((event) => event.id === '4139').catalogId, '4031');
});
