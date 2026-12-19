import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { TrackedEventService } from '../server/features/research/application/tracked-event-service.mjs';
import { OpportunityService } from '../server/features/research/application/opportunity-service.mjs';
import { LibraryService } from '../server/features/materials/application/library-service.mjs';
import { ShortPostService } from '../server/features/short-posts/application/short-post-service.mjs';
import { ContentHubService } from '../server/features/content-hub/application/content-hub-service.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-hub-'));
  fs.writeFileSync(path.join(dir, 'account-context.json'), JSON.stringify({ name: '测试账号', readerProfile: '小团队' }));
  const store = new Store(':memory:');
  const tracked = new TrackedEventService({ store, config: { workspaceRoot: dir } });
  const opportunities = new OpportunityService({ store, config: { workspaceRoot: dir }, trackedEvents: tracked });
  const library = new LibraryService({ store, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
  const shortPosts = new ShortPostService({ store, library, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
  const hub = new ContentHubService({ store, shortPosts, config: { workspaceRoot: dir } });
  t.after(() => { try { store.db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, shortPosts, hub };
}

function insertBatch(store, id, title, createdIso) {
  store.db.prepare('INSERT INTO batches(id,batch_date,title,created_at,updated_at) VALUES(?,?,?,?,?)').run(id, '2026-12-19', title, createdIso, createdIso);
}
function insertArticle(store, batchId, title, createdIso, kind = 'final', status = 'final', candidateRowId = null) {
  store.db.prepare('INSERT INTO documents(batch_id,candidate_row_id,kind,title,content,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(batchId, candidateRowId, kind, title, '文章正文', status, createdIso, createdIso);
}
function makeSocial(dir, name, title, channel = 'wechat') {
  const target = path.join(dir, 'social-cards', name); fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'publish-title.txt'), title);
  fs.writeFileSync(path.join(target, 'card-plan.json'), JSON.stringify({ channel_mode: channel, pages: [{ title }] }));
  return target;
}

test('6A 历史边界：启用前的历史热点/文章/短帖/卡片不归并、不进入索引与汇总；只索引启用后的新数据，重建可重复可移除', (t) => {
  const { dir, store, shortPosts, hub } = setup(t);
  assert.equal(store.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 70);
  const activatedAt = hub.settings().activatedAt; const oldMs = activatedAt - 60000; const oldIso = new Date(oldMs).toISOString(); const nowIso = new Date(Math.max(Date.now(), activatedAt + 5)).toISOString();
  // 历史批次热点与文章（故意与新文章同名，验证绝不按标题归并）；历史短帖项目与旧卡片目录。
  insertBatch(store, 'legacy-batch', '历史批次', oldIso);
  store.db.prepare('INSERT INTO hotspots(batch_id,source,title,created_at) VALUES(?,?,?,?)').run('legacy-batch', 'legacy', '历史热点：不应进入新数据汇总', oldIso);
  insertArticle(store, 'legacy-batch', '同名文章', oldIso);
  const legacyPost = shortPosts.createProject({ channel: 'x', body: '历史短帖正文', label: '历史短帖', requestId: 'hub-legacy-post' });
  store.db.prepare('UPDATE short_post_projects SET created_at=?,updated_at=? WHERE id=?').run(oldMs, oldMs, legacyPost.project.id);
  const oldCard = makeSocial(dir, '2026-12-01-old-c001', '历史图文卡片');
  fs.utimesSync(oldCard, new Date(oldMs), new Date(oldMs));
  // 启用后的新数据：新批次/新文章（同名）、新热点与事件更新、新短帖、新卡片、新导出。
  insertBatch(store, 'new-batch', '新批次', nowIso);
  const newHotspot = store.db.prepare('INSERT INTO hotspots(batch_id,source,title,created_at) VALUES(?,?,?,?)').run('new-batch', 'live', '新热点：只统计启用后伪实时数据', nowIso);
  store.db.prepare('INSERT INTO event_records(id,canonical_key,title,created_at,updated_at) VALUES(?,?,?,?,?)').run('evt-hub-1', 'hub-evt-1', '新事件', nowIso, nowIso);
  store.db.prepare('INSERT INTO event_hotspots(event_id,hotspot_id,batch_id,relation,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('evt-hub-1', Number(newHotspot.lastInsertRowid), 'new-batch', 'update', nowIso, nowIso);
  insertArticle(store, 'new-batch', '同名文章', nowIso, 'final', 'final');
  insertBatch(store, 'new-batch-2', '新批次二', nowIso);
  insertArticle(store, 'new-batch-2', '新文章草稿', nowIso, 'draft', 'draft');
  const newPost = shortPosts.createProject({ channel: 'x', body: '新伪实时短帖正文', label: '新短帖', requestId: 'hub-new-post' });
  const newCard = makeSocial(dir, '2026-12-19-new-c009', '新图文卡片'); fs.utimesSync(newCard, new Date(activatedAt + 1000), new Date(activatedAt + 1000));
  store.db.prepare('INSERT INTO short_post_exports(id,account_id,variant_id,rev,mode,snapshot_json,digest,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run('hub-exp-1', 'default', newPost.variant.id, 1, 'bundle', '{}', '', 'ready', Date.now());
  const rebuilt = hub.rebuildIndex({ trigger: 'test' });
  assert.equal(rebuilt.indexed, 4, JSON.stringify(rebuilt)); // 新短帖1 + 新文章同 candidate 的 final 1 + 草稿1 + 新卡片1
  assert.equal(rebuilt.byType.short_post, 1); assert.equal(rebuilt.byType.article, 2); assert.equal(rebuilt.byType.social_card, 1);
  assert.ok(rebuilt.skippedLegacy >= 3, '历史短帖/文章/卡片均被跳过');
  const list = hub.listItems({});
  assert.equal(list.total, 4);
  assert.ok(!list.items.some((item) => item.sourceId === legacyPost.variant.id || item.title === '历史短帖'));
  assert.ok(!list.items.some((item) => item.title === '历史图文卡片'));
  assert.ok(!list.items.some((item) => item.sourceId === 'legacy-batch'));
  assert.equal(list.items.filter((item) => item.title === '同名文章').length, 1, '历史同名文章不参与归并，新文章独立存在');
  assert.equal(list.items.find((item) => item.sourceId === newPost.variant.id).title, '新短帖');
  // 重建幂等；删除新文章源后重建只移除索引行，不修改历史源。
  const again = hub.rebuildIndex({ trigger: 'test-again' }); assert.equal(again.indexed, 4); assert.equal(again.removed, 0); assert.equal(hub.listItems({}).total, 4);
  store.db.prepare("DELETE FROM documents WHERE batch_id='new-batch-2' AND kind='draft'").run();
  const afterDelete = hub.rebuildIndex({ trigger: 'test-remove' }); assert.equal(afterDelete.removed, 1); assert.equal(hub.listItems({}).total, 3);
  // 汇总只统计新批次热点/新事件更新/新导出；历史批次热点和文章不进入。
  const summary = hub.summary();
  assert.equal(summary.enabled, true); assert.equal(summary.newHotspots, 1); assert.equal(summary.eventUpdates, 1); assert.equal(summary.pendingFeedback, 0);
  assert.ok(summary.recentDeliveries.some((entry) => entry.id === 'hub-exp-1' && entry.variantId === newPost.variant.id));
  assert.ok(!summary.recentHotspots.some((row) => row.title.includes('历史热点')));
  assert.ok(summary.drafts >= 2, '新短帖/新卡片等草稿计入在写草稿');
  // 关闭索引：只读中心停用；原短帖仍可读写，源数据不受影响；重建被拒绝。
  hub.updateSettings({ enabled: false });
  assert.equal(hub.summary().enabled, false); assert.equal(hub.listItems({}).enabled, false);
  assert.throws(() => hub.rebuildIndex({ trigger: 'disabled' }), (error) => error.status === 409 && error.code === 'INDEX_DISABLED');
  const v = shortPosts.getVariant(newPost.variant.id); shortPosts.saveVariant(newPost.variant.id, { expectedRev: v.currentRev, body: '关闭索引后仍可手写保存。' });
  assert.equal(shortPosts.getVariant(newPost.variant.id).revision.body, '关闭索引后仍可手写保存。');
  hub.updateSettings({ enabled: true });
  assert.equal(hub.listItems({}).enabled, true);
  // 历史源并未被索引过程删除或改写。
  assert.equal(shortPosts.getVariant(legacyPost.variant.id).revision.body, '历史短帖正文');
  assert.ok(store.db.prepare("SELECT 1 FROM batches WHERE id='legacy-batch'").get());
});

test('6A 统一列表筛选与打开路由：形式/渠道/状态/关键词/发布状态；保留原 ID 与位置', (t) => {
  const { dir, store, shortPosts, hub } = setup(t);
  const activatedAt = hub.settings().activatedAt; const nowIso = new Date(activatedAt + 10).toISOString();
  insertBatch(store, 'b-filter', '筛选批次', nowIso); insertArticle(store, 'b-filter', '筛选文章甲', nowIso, 'draft', 'draft');
  const p = shortPosts.createProject({ channel: 'weibo', body: '筛选微博正文', label: '筛选微博', requestId: 'hub-filter-post' });
  const w = makeSocial(dir, '2026-12-19-filter-c001', '筛选卡片', 'xiaohongshu'); fs.utimesSync(w, new Date(activatedAt + 1000), new Date(activatedAt + 1000));
  assert.equal(hub.listItems({ form: 'article' }).total, 1);
  assert.equal(hub.listItems({ form: 'short_post' }).items[0].sourceId, p.variant.id);
  assert.equal(hub.listItems({ channel: 'xiaohongshu' }).items[0].title, '筛选卡片');
  assert.equal(hub.listItems({ channel: 'weibo' }).total, 1);
  assert.equal(hub.listItems({ q: '筛选文章' }).total, 1);
  assert.equal(hub.listItems({ status: 'draft' }).total, 3);
  const article = hub.listItems({ form: 'article' }).items[0];
  assert.equal(article.editRoute, 'editorial'); assert.equal(article.editRef.batchId, 'b-filter');
  const post = hub.listItems({ form: 'short_post' }).items[0];
  assert.equal(post.editRoute, 'short-posts'); assert.equal(post.editRef.variantId, p.variant.id); assert.equal(post.editRef.projectId, p.project.id);
  const card = hub.listItems({ form: 'social_card' }).items[0];
  assert.equal(card.channel, 'xiaohongshu'); assert.ok(card.sourcePath.includes('social-cards')); assert.equal(card.editRoute, 'social-editor');
  // 发布后状态变为 published，可按 published 筛选。
  const pub = hub.createPublication({ requestId: 'hub-filter-pub', contentType: 'short_post', sourceId: p.variant.id, platformUrl: 'https://weibo.com/1', note: '手动确认' });
  assert.equal(pub.channel, 'weibo');
  assert.equal(hub.listItems({ status: 'published' }).total, 1);
  assert.equal(hub.listItems({ status: 'draft' }).total, 2);
});

test('6B/6C 手动发布与反馈：渠道校验、幂等撤回；指标缺失为 NULL、精确匹配、歧义/未知转 pending、人工确认/忽略', (t) => {
  const { store, shortPosts, hub } = setup(t);
  const p = shortPosts.createProject({ channel: 'x', body: 'X 平台正文', label: '发布反馈短帖', requestId: 'hub-fb-post' });
  const w = shortPosts.createVariant(p.project.id, { channel: 'weibo', requestId: 'hub-fb-weibo' }).variant;
  hub.rebuildIndex({ trigger: 'test' });
  assert.throws(() => hub.createPublication({ requestId: 'bad-url', contentType: 'short_post', sourceId: p.variant.id, platformUrl: 'ftp://x' }), (error) => error.status === 422 && error.code === 'INVALID_URL');
  assert.throws(() => hub.createPublication({ requestId: 'bad-channel', contentType: 'short_post', sourceId: p.variant.id, channel: 'weibo' }), (error) => error.status === 422 && error.code === 'CHANNEL_MISMATCH');
  assert.throws(() => hub.createPublication({ requestId: 'missing-work', contentType: 'short_post', sourceId: 'spv_missing' }), (error) => error.status === 404 && error.code === 'WORK_NOT_FOUND');
  const pub = hub.createPublication({ requestId: 'pub-x-1', contentType: 'short_post', sourceId: p.variant.id, platformUrl: 'https://x.com/status/1', note: '手动发布确认' });
  const replay = hub.createPublication({ requestId: 'pub-x-1', contentType: 'short_post', sourceId: p.variant.id, platformUrl: 'https://x.com/status/1', note: '手动发布确认' });
  assert.equal(replay.replayed, true); assert.equal(replay.id, pub.id);
  assert.throws(() => hub.createPublication({ requestId: 'pub-x-1', contentType: 'short_post', sourceId: p.variant.id, platformUrl: 'https://x.com/status/2' }), (error) => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT');
  assert.equal(hub.listItems({ status: 'published' }).items[0].publication.platformUrl, 'https://x.com/status/1');
  // 同链接另一作品发布记录，制造平台链接匹配歧义。
  const pubW = hub.createPublication({ requestId: 'pub-w-1', contentType: 'short_post', sourceId: w.id, platformUrl: 'https://x.com/status/1', note: '同链接测试' });
  hub.revokePublication(pubW.id);
  assert.equal(hub.listItems({ status: 'published' }).total, 1, '撤回发布记录后不再标记已发布');
  // 指标校验：负数和浮点拒绝；空白/缺失保持未知（NULL）。
  assert.throws(() => hub.addFeedback({ rows: [{ contentType: 'short_post', sourceId: p.variant.id, metricDate: '2026-12-19', reads: -1 }] }), (error) => error.status === 422 && error.code === 'INVALID_METRIC');
  assert.throws(() => hub.addFeedback({ rows: [{ contentType: 'short_post', sourceId: p.variant.id, metricDate: '2026-12-19', reads: 1.5 }] }), (error) => error.status === 422 && error.code === 'INVALID_METRIC');
  const added = hub.addFeedback({ rows: [
    { publicationId: pub.id, metricDate: '2026-12-19', exposure: 1000, interactions: 30, raw: { source: 'manual' } },
    { contentType: 'short_post', sourceId: p.variant.id, channel: 'x', metricDate: '2026-12-19', reads: 20 },
    { platformUrl: 'https://x.com/status/1', metricDate: '2026-12-18', exposure: 500, reads: 15, interactions: 2 },
    { contentType: 'short_post', sourceId: 'spv_missing', metricDate: '2026-12-19', reads: 9 },
    { metricDate: '2026-12-19', reads: 8 },
    { contentType: 'short_post', sourceId: p.variant.id, channel: 'weibo', metricDate: '2026-12-19', reads: 7 },
    { contentType: 'short_post', sourceId: w.id, channel: 'weibo', metricDate: '2026-12-19', reads: 12, exposure: 200, interactions: 3 },
  ] });
  assert.equal(added.confirmed, 4, JSON.stringify(added.rows.map((row) => [row.state, row.pendingReason])));
  assert.equal(added.pending, 3);
  const list = hub.listFeedback();
  assert.equal(list.pendingCount, 3);
  const first = list.items.find((row) => row.publicationId === pub.id && row.metricDate === '2026-12-19' && row.exposure === 1000);
  assert.equal(first.exposure, 1000); assert.equal(first.interactions, 30); assert.equal(first.reads, null, '缺失阅读为 NULL/未知，不是 0');
  const noPub = list.items.find((row) => row.publicationId === null && row.state === 'confirmed' && row.sourceId === p.variant.id && row.channel === 'x' && row.reads === 20);
  assert.equal(noPub.exposure, null); assert.equal(noPub.interactions, null);
  assert.equal(list.items.find((row) => row.publicationId === pub.id && row.metricDate === '2026-12-18').exposure, 500);
  // 不同平台指标分开呈现：微博记录关联微博版本，不混入 X。
  const weiboFeedback = list.items.find((row) => row.sourceId === w.id && row.state === 'confirmed');
  assert.equal(weiboFeedback.channel, 'weibo'); assert.equal(weiboFeedback.reads, 12);
  const reasons = list.items.filter((row) => row.state === 'pending').map((row) => row.pendingReason).sort();
  assert.deepEqual(reasons, ['CHANNEL_MISMATCH', 'MISSING_WORK', 'WORK_NOT_FOUND']);
  // 人工确认：找不到来源的行可关联到明确作品版本；渠道不匹配行需指定明确版本；忽略行不进入指标。
  const pendingMissing = list.items.find((row) => row.pendingReason === 'WORK_NOT_FOUND');
  const linked = hub.linkFeedback(pendingMissing.id, { contentType: 'short_post', sourceId: p.variant.id });
  assert.equal(linked.state, 'confirmed'); assert.equal(linked.sourceId, p.variant.id); assert.equal(linked.channel, 'x');
  assert.throws(() => hub.linkFeedback(list.items.find((row) => row.pendingReason === 'CHANNEL_MISMATCH').id, { contentType: 'short_post', sourceId: p.variant.id, channel: 'weibo' }), (error) => error.status === 422 && error.code === 'CHANNEL_MISMATCH');
  const rejected = hub.rejectFeedback(list.items.find((row) => row.pendingReason === 'MISSING_WORK').id);
  assert.equal(rejected.state, 'rejected');
  assert.equal(hub.listFeedback().pendingCount, 1, '确认/忽略后待匹配数减少');
  // 歧义链接：未撤回的同链接多条发布记录 → pending AMBIGUOUS_PUBLICATION（不猜测归并）。
  const second = hub.createPublication({ requestId: 'pub-w-2', contentType: 'short_post', sourceId: w.id, platformUrl: 'https://douyin.example/ambiguous', note: '同链接B' });
  const p2 = shortPosts.createProject({ channel: 'x', body: '另一个 X 正文', label: '第二个 X', requestId: 'hub-fb-post-2' });
  hub.rebuildIndex({ trigger: 'test' });
  const pub2 = hub.createPublication({ requestId: 'pub-x-2', contentType: 'short_post', sourceId: p2.variant.id, platformUrl: 'https://douyin.example/ambiguous', note: '同链接A' });
  const ambiguous = hub.addFeedback({ rows: [{ platformUrl: 'https://douyin.example/ambiguous', metricDate: '2026-12-19', reads: 1 }] });
  assert.equal(ambiguous.pending, 1); assert.equal(ambiguous.rows[0].pendingReason, 'AMBIGUOUS_PUBLICATION');
  assert.equal(hub.listItems({ form: 'short_post' }).items.find((item) => item.sourceId === p.variant.id).feedbackCount >= 2, true);
});
