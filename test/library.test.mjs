import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { TrackedEventService } from '../server/features/research/application/tracked-event-service.mjs';
import { OpportunityService } from '../server/features/research/application/opportunity-service.mjs';
import { LibraryService } from '../server/features/materials/application/library-service.mjs';
import { extractLibraryReferenceBlocks, stripLibraryReferenceBlocks } from '../server/shared/domain/library-reference-block.mjs';
import { migrateMaterialBinding } from '../server/platform/persistence/material-binding-schema.mjs';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=';

function setup(t, { models = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-library-'));
  fs.writeFileSync(path.join(dir, 'account-context.json'), JSON.stringify({ name: '测试账号', description: '面向开发者与职场读者的实用工具账号', readerProfile: '开发者、技术从业者和普通职场工作者', contentPillars: ['工具', '开发者', '免费', 'AI技术'] }));
  const store = new Store(':memory:');
  const tracked = new TrackedEventService({ store, config: { workspaceRoot: dir } });
  const opportunities = new OpportunityService({ store, config: { workspaceRoot: dir }, trackedEvents: tracked, models });
  const library = new LibraryService({ store, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
  t.after(() => { try { store.db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const tag = (who, what, overrides = {}) => ({
    category: '科技', marketScope: '国内', eventParts: { who, what, object: overrides.object || what, actionType: overrides.actionType || '发布', where: '', when: '' },
    eventKey: `${who}|${what}`, preScores: {}, keywords: [], editorialCategorySignature: '[]',
  });
  const add = ({ title, summary = '', url, publishedAt, sourceKey = 'direct:a', sourceName = '来源A', tags }) => {
    const payload = { sourceKey, sourceName, sourceType: 'direct', sourceGroup: 'rsshub', title, url, canonicalUrl: url, summary, author: '记者', publishedAt, content: summary, externalId: url };
    const info = store.db.prepare('INSERT INTO collection_inbox(identity,source_id,revision,payload,digest,first_seen,last_seen,seen,archived,canonical_url,is_baseline) VALUES(?,?,?,?,?,?,?,?,0,?,0)')
      .run(`id-${crypto.randomUUID()}`, 1, 1, JSON.stringify(payload), `d-${crypto.randomUUID()}`, Date.parse(publishedAt), Date.parse(publishedAt), 0, url);
    const id = Number(info.lastInsertRowid);
    store.db.prepare("INSERT INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,tags,created,finished,usage) VALUES(?,?,?,'done',0,'',0,?,?,?,NULL)")
      .run(id, 1, 'test-profile', JSON.stringify(tags), Date.parse(publishedAt), Date.parse(publishedAt));
    return id;
  };
  const index = () => { tracked.enqueueBackfill({ limit: 500 }); return tracked.processJobs({ limit: 500 }); };
  return { dir, store, tracked, opportunities, library, add, index, tag };
}

function fakeModels() {
  return {
    config: { defaultProvider: 'test', providers: { test: { maxOutputTokens: 4096 } } },
    async complete(input) {
      const payload = JSON.parse(input.messages[1].content);
      const evidenceId = payload.evidence[0].evidenceId;
      return { content: JSON.stringify({ summary: '基于冻结证据的条件性结论', findings: [{ statement: '官方公告中的价格事实', evidenceIds: [evidenceId] }], counterEvidence: [], unknowns: [], suggestedAngles: [], evidenceGaps: [] }), usage: { total_tokens: 120 }, model: 'fake-model' };
    },
  };
}

test('素材中心 4A/4B：文字、链接、收件箱与事件收藏、来源去重、版本与检索归档', (t) => {
  const { dir, store, tracked, library, add, index, tag } = setup(t);
  const inbox = store.db.prepare('INSERT INTO collection_inbox(identity,source_id,revision,payload,digest,first_seen,last_seen,seen,archived,canonical_url,is_baseline) VALUES(?,?,?,?,?,?,?,0,0,?,0)')
    .run(`identity-${crypto.randomUUID()}`, 7, 1, JSON.stringify({ title: '工具A官方公告', url: 'https://a.example/notice', summary: '专业版月费 99 元；专业版月费 99 元，面向团队。另有专业版月费 99 元说明。', sourceName: '官方公告', publishedAt: '2026-12-19T01:00:00.000Z' }), `digest-${crypto.randomUUID()}`, Date.now(), Date.now(), 'https://a.example/notice');
  const inboxId = Number(inbox.lastInsertRowid);
  const pInbox = library.capturePreview({ originKind: 'inbox', originId: String(inboxId), quote: '专业版月费 99 元' });
  assert.equal(pInbox.title, '工具A官方公告');
  assert.equal(pInbox.excerpt, '专业版月费 99 元');
  assert.match(pInbox.previewHash, /^[0-9a-f]{64}$/);
  const capInbox = library.capture({ originKind: 'inbox', originId: String(inboxId), quote: '专业版月费 99 元', previewHash: pInbox.previewHash, requestId: 'capture-inbox-1', tags: ['工具A', '调价'] });
  assert.equal(capInbox.reused, false);
  const inboxMaterialId = capInbox.material.id;
  assert.equal(capInbox.material.revision.title, '工具A官方公告');
  assert.deepEqual(capInbox.material.tags.map((tagRow) => tagRow.name), ['工具a', '调价']);
  // 同来源版本同选区，即使换 requestId / 入口也复用同一素材。
  const sameAgain = library.capture({ originKind: 'inbox', originId: String(inboxId), quote: '专业版月费 99 元', previewHash: pInbox.previewHash, requestId: 'capture-inbox-2' });
  assert.equal(sameAgain.reused, true);
  assert.equal(sameAgain.material.id, inboxMaterialId);
  // 同一页面的另一段摘录可以独立收藏，不能因 URL 相同被覆盖。
  const pOther = library.capturePreview({ originKind: 'inbox', originId: String(inboxId), quote: '面向团队' });
  assert.notEqual(pOther.anchorHash, pInbox.anchorHash);
  const other = library.capture({ originKind: 'inbox', originId: String(inboxId), quote: '面向团队', previewHash: pOther.previewHash, requestId: 'capture-inbox-3' });
  assert.notEqual(other.material.id, inboxMaterialId);
  // 手动文字、链接；链接不抓取、不升级为核实事实。
  const text = library.createItem({ kind: 'text', title: '我的观察', body: '工具A的调价可能影响小型团队预算。', tags: ['观察'], requestId: 'manual-text-1' });
  assert.equal(text.material.revision.evidenceLevel, 'user_note');
  const link = library.createItem({ kind: 'link', title: '第三方评测', url: 'https://review.example/a', excerpt: '评测认为专业版性价比提升', tags: ['评测'], requestId: 'manual-link-1' });
  assert.equal(link.material.revision.evidenceLevel, 'link_reference');
  assert.equal(link.material.revision.snapshot.url, 'https://review.example/a');
  assert.throws(() => library.createItem({ kind: 'link', title: 'bad', url: 'file:///etc/passwd' }), (error) => error.status === 422);
  // 事件卡收藏：冻结 factRev/cardRev/证据与说法。
  add({ title: '工具A发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://a.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:a1', sourceName: '官方公告', tags: tag('工具A', 'AI写作发布', { object: 'AI写作', actionType: '发布' }) });
  index();
  const event = tracked.listEvents().items[0];
  const detail = tracked.eventDetail(event.id);
  const evidenceIds = detail.evidence.filter((row) => row.valid_to === null).map((row) => row.evidence_id);
  const pEvent = library.capturePreview({ originKind: 'event', originId: event.id, factRev: event.factRev, evidenceIds, claimIds: detail.claims.map((claim) => claim.claim_id) });
  assert.equal(pEvent.evidenceLevel, 'event_card');
  assert.equal(pEvent.snapshot.factRev, event.factRev);
  const capEvent = library.capture({ originKind: 'event', originId: event.id, evidenceIds, claimIds: detail.claims.map((claim) => claim.claim_id), previewHash: pEvent.previewHash, requestId: 'capture-event-1', tags: ['事件卡'] });
  assert.equal(capEvent.material.revision.snapshot.sourceType, 'event');
  assert.equal(capEvent.material.revision.snapshot.eventId, event.id);
  assert.equal(capEvent.material.revision.snapshot.evidenceIds.length, evidenceIds.length);
  assert.ok(capEvent.material.revision.snapshot.claims.length >= 1);
  // 列表检索、来源、标签、收藏、归档。
  assert.equal(library.listItems({ q: '第三方评测' }).items[0].id, link.material.id);
  assert.ok(library.listItems({ eventId: event.id }).items.some((item) => item.id === capEvent.material.id));
  assert.equal(library.listItems({ tag: '评测' }).items[0].id, link.material.id);
  assert.equal(library.listItems({ originKind: 'inbox' }).total, 2);
  const liked = library.patchItem(link.material.id, { rowVersion: link.material.rowVersion, favorite: true });
  assert.equal(liked.favorite, true);
  assert.throws(() => library.patchItem(link.material.id, { rowVersion: link.material.rowVersion, favorite: false }), (error) => error.status === 409 && error.code === 'ROW_VERSION_CONFLICT');
  library.patchItem(link.material.id, { rowVersion: liked.rowVersion, archived: true });
  assert.equal(library.listItems({}).items.some((item) => item.id === link.material.id), false);
  assert.ok(library.listItems({ state: 'archived' }).items.some((item) => item.id === link.material.id));
  // 追加版本与历史快照；旧版本只读回查。
  assert.throws(() => library.appendRevision(text.material.id, { baseRev: 99, title: '冲突版本' }), (error) => error.status === 409 && error.code === 'REVISION_CONFLICT');
  const revised = library.appendRevision(text.material.id, { baseRev: 1, title: '我的观察（修订）', body: '工具A的调价可能影响小型团队预算，尤其是三人以下团队。', tags: ['观察', '修订'] });
  assert.equal(revised.currentRev, 2);
  assert.equal(revised.revision.title, '我的观察（修订）');
  const old = library.getItem(text.material.id, { rev: 1 });
  assert.equal(old.revision.title, '我的观察');
  assert.equal(old.revision.isHistorical, true);
  assert.equal(library.createItem({ kind: 'text', title: '幂等', body: '一次', requestId: 'manual-idem-1' }).material.id, library.createItem({ kind: 'text', title: '幂等', body: '一次', requestId: 'manual-idem-1' }).material.id);
  assert.throws(() => library.createItem({ kind: 'text', title: '幂等', body: '不同参数', requestId: 'manual-idem-1' }), (error) => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT');
  const usage = library.itemUsages(text.material.id);
  assert.equal(usage.usages.length, 0);
  assert.equal(library.metrics().materials, 6);
  assert.ok(fs.existsSync(path.join(dir, 'account-context.json')));
});

test('素材中心 4C/4D/4E：图片去重与授权独立、素材集版本、冻结清单、权利/事实复核与历史保全', async (t) => {
  const models = fakeModels();
  const { store, tracked, opportunities, library, add, index, tag } = setup(t, { models });
  const tags = tag('工具B', 'AI写作发布', { object: 'AI写作', actionType: '发布' });
  add({ title: '工具B发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://b.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:b1', sourceName: '官方', tags });
  index();
  const event = tracked.listEvents().items[0];
  const evidenceId = tracked.eventDetail(event.id).evidence.find((row) => row.valid_to === null).evidence_id;
  // 真实目标：文章草稿 document 与图文故事板 card_editorial_sessions；交付必须校验存在性与修订。
  const batch = store.createBatch({ date: '2026-12-19', title: '素材中心测试批次' });
  const nowIso = new Date().toISOString();
  store.db.prepare('INSERT INTO candidates(batch_id,candidate_id,created_at,updated_at) VALUES(?,?,?,?)').run(batch.id, 'lib-cand-1', nowIso, nowIso);
  const candidateRow = store.db.prepare("SELECT id FROM candidates WHERE batch_id=? AND candidate_id='lib-cand-1'").get(batch.id);
  const draft = store.saveDocument({ batchId: batch.id, candidateId: candidateRow.id, kind: 'draft', title: '工具B调价文章', content: '原始文章正文。', status: 'draft' });
  store.db.prepare('INSERT INTO card_editorial_sessions(candidate_row_id,card_plan_json,status,updated_at) VALUES(?,?,?,?)').run(candidateRow.id, JSON.stringify([{ id: 'p1', title: '旧页' }]), 'DRAFT', nowIso);
  let articleTarget = library.listTargets().items.find((target) => target.kind === 'article' && target.id === String(draft.id));
  let socialTarget = library.listTargets().items.find((target) => target.kind === 'social_cards' && target.id === String(candidateRow.id));
  assert.ok(articleTarget?.revision && socialTarget?.revision);
  // 文字、事件卡与研究报告素材。
  const text = library.createItem({ kind: 'text', title: '编辑观点', body: '这一调价对个人开发者更友好。', tags: ['观点'], requestId: 'sel-text' });
  const pEvent = library.capturePreview({ originKind: 'event', originId: event.id, evidenceIds: [evidenceId] });
  const eventMaterial = library.capture({ originKind: 'event', originId: event.id, evidenceIds: [evidenceId], previewHash: pEvent.previewHash, requestId: 'sel-event-capture' }).material;
  opportunities.updateSettings({ manualResearch: { provider: 'test', dailyCalls: 5, dailyTokens: 50000 } });
  const question = '价格调整的影响是什么？';
  const rp = opportunities.researchPreview({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId] });
  opportunities.createResearchTask({ eventId: event.id, question, factRev: event.factRev, evidenceIds: [evidenceId], previewHash: rp.previewHash, requestId: 'library-report-task' });
  const run = await opportunities.processResearchTasks({ limit: 5 });
  const reportId = run.results[0].reportId;
  const reportPreview = library.capturePreview({ originKind: 'report', originId: reportId });
  assert.equal(reportPreview.evidenceLevel, 'report');
  assert.equal(reportPreview.snapshot.needsReview, false);
  const reportMaterial = library.capture({ originKind: 'report', originId: reportId, previewHash: reportPreview.previewHash, requestId: 'capture-report-1' }).material;
  assert.equal(reportMaterial.revision.snapshot.sourceType, 'report');

  // 图片：相同字节只存一份 blob，但两次上传是两个素材、权利互不影响。
  const firstImage = library.uploadAsset({ requestId: 'image-unknown', fileName: 'shot.png', base64: PNG_1X1, title: '自有截图', caption: '原始截图', rights: { status: 'unknown', note: '未声明授权' } });
  const secondImage = library.uploadAsset({ requestId: 'image-authorized', fileName: 'same.png', base64: PNG_1X1, title: '同一截图（已授权）', caption: '授权版本', rights: { status: 'authorized', scope: '公众号文章', attribution: '作者自有', validUntil: Date.now() + 86400000 } });
  assert.equal(firstImage.blob.id, secondImage.blob.id, '同字节并发/重复上传复用同一 blob');
  assert.notEqual(firstImage.material.id, secondImage.material.id, '授权独立，不合并素材');
  assert.equal(firstImage.blob.width, 1); assert.equal(firstImage.blob.height, 1);
  assert.equal(firstImage.material.currentRights.status, 'unknown');
  assert.equal(secondImage.material.currentRights.status, 'authorized');
  assert.equal(secondImage.material.currentRights.deliverable, true);
  assert.equal(library.metrics().blobs, 1, '图片文件只存一份');
  const file = library.assetFile(firstImage.blob.id);
  assert.equal(fs.statSync(file.absolute).size, Buffer.from(PNG_1X1, 'base64').length);
  assert.match(file.absolute, /material-assets/);
  assert.throws(() => library.uploadAsset({ requestId: 'bad-svg', fileName: 'x.svg', base64: Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64') }), (error) => error.status === 422);
  assert.throws(() => library.uploadAsset({ requestId: 'fake-jpg', fileName: 'x.jpg', base64: Buffer.from('not an image at all').toString('base64'), rights: { status: 'self_owned' } }), (error) => error.status === 422);

  // 素材集：可整理；未授权图片不能交付；补授权后预览通过；清单冻结。
  const set1 = library.createSet({ title: '工具B调价', description: '文章与图文共用素材集', items: [
    { materialId: eventMaterial.id, revision: 1, role: 'evidence', note: '官方公告' },
    { materialId: firstImage.material.id, revision: 1, role: 'illustration', caption: '原始截图' },
    { materialId: text.material.id, revision: 1, role: 'opinion' },
  ], requestId: 'set-create-1' });
  assert.equal(set1.currentRev, 1);
  // 目标作品必须真实存在且携带当前修订；缺失/不存在/过期修订全部拒绝。
  assert.throws(() => library.previewSelection({ target: { kind: 'article', id: '999999', revision: 'x' }, items: [{ materialId: text.material.id, revision: 1, role: 'opinion' }] }), (error) => error.status === 404 && error.code === 'TARGET_NOT_FOUND');
  assert.throws(() => library.previewSelection({ target: { kind: 'article', id: articleTarget.id }, items: [{ materialId: text.material.id, revision: 1, role: 'opinion' }] }), (error) => error.status === 422 && error.code === 'MISSING_TARGET_REVISION');
  assert.throws(() => library.previewSelection({ target: { kind: 'article', id: articleTarget.id, revision: 'stale-revision' }, items: [{ materialId: text.material.id, revision: 1, role: 'opinion' }] }), (error) => error.status === 409 && error.code === 'TARGET_REVISION_CONFLICT');
  const targetArticle1 = { kind: 'article', id: articleTarget.id, revision: articleTarget.revision };
  const blocked = library.previewSelection({ target: targetArticle1, setId: set1.id, setRev: 1 });
  assert.equal(blocked.canConfirm, false);
  assert.ok(blocked.blockers.some((item) => item.code === 'RIGHTS_UNAVAILABLE'));
  assert.throws(() => library.createSelection({ requestId: 'blocked-selection', previewHash: blocked.previewHash, target: targetArticle1, setId: set1.id, setRev: 1 }), (error) => error.status === 409 && error.code === 'DELIVERY_BLOCKED');
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM library_manifests').get().count, 0, '阻断项默认不写清单');
  const authorized = library.recordRights(firstImage.material.id, { status: 'authorized', scope: '公众号文章/图文', attribution: '作者自有', validUntil: Date.now() + 86400000 });
  assert.equal(authorized.currentRights.status, 'authorized');
  // 图片追加纯文字/标题版本必须继承 blob 与当前权利，并且交付前检查文件真实可用。
  const imageRev2 = library.appendRevision(firstImage.material.id, { baseRev: 1, title: '自有截图（补充说明）', excerpt: '补充图注' });
  assert.equal(imageRev2.currentRev, 2);
  assert.equal(imageRev2.revision.blobId, firstImage.blob.id, '追加版本不能丢失文件关联');
  assert.equal(imageRev2.currentRights.status, 'authorized');
  assert.equal(imageRev2.currentRights.deliverable, true);
  const rev2Preview = library.previewSelection({ target: targetArticle1, items: [{ materialId: firstImage.material.id, revision: 2, role: 'illustration', caption: '修订截图' }] });
  assert.equal(rev2Preview.canConfirm, true, JSON.stringify(rev2Preview.blockers));
  const imagePath = library.assetFile(firstImage.blob.id).absolute;
  fs.renameSync(imagePath, imagePath + '.bak');
  const missingBlob = library.previewSelection({ target: targetArticle1, items: [{ materialId: firstImage.material.id, revision: 2, role: 'illustration' }] });
  assert.equal(missingBlob.canConfirm, false);
  assert.ok(missingBlob.blockers.some((item) => item.code === 'BLOB_MISSING'), '文件缺失时阻止交付');
  fs.renameSync(imagePath + '.bak', imagePath);
  const ready = library.previewSelection({ target: targetArticle1, setId: set1.id, setRev: 1 });
  assert.equal(ready.canConfirm, true, JSON.stringify(ready.blockers));
  assert.equal(ready.items.find((item) => item.materialId === firstImage.material.id).caption, '原始截图');
  // 授权条件变化会改变 previewHash，旧预览不能再提交。
  library.recordRights(firstImage.material.id, { rev: 1, status: 'authorized', scope: '仅公众号文章', attribution: '作者自有', validUntil: Date.now() + 86400000 });
  const readyAfter = library.previewSelection({ target: targetArticle1, setId: set1.id, setRev: 1 });
  assert.notEqual(readyAfter.previewHash, ready.previewHash, '权利记录与授权条件必须进入 previewHash');
  assert.throws(() => library.createSelection({ requestId: 'stale-preview-rights', previewHash: ready.previewHash, target: targetArticle1, setId: set1.id, setRev: 1 }), (error) => error.status === 409 && error.code === 'SELECTION_PREVIEW_CONFLICT');
  const selected = library.createSelection({ requestId: 'selection-article-1', previewHash: readyAfter.previewHash, target: targetArticle1, setId: set1.id, setRev: 1 });
  const manifest = selected.manifest;
  assert.equal(manifest.items.length, 3);
  assert.equal(manifest.status, 'bound');
  assert.equal(manifest.targetRevision, targetArticle1.revision);
  assert.ok(manifest.boundTargetRevision && manifest.boundTargetRevision !== manifest.targetRevision, '绑定成功后记录目标的新修订');
  const boundDoc = store.getDocumentById(draft.id);
  assert.equal(boundDoc.content, '原始文章正文。', '文章绑定写独立数据库字段，不得改写正文');
  const draftBindings = JSON.parse(boundDoc.library_bindings_json || '[]');
  assert.ok(draftBindings.some((item) => item.manifestId === manifest.id), '文章绑定记录写入 documents.library_bindings_json');
  assert.ok(draftBindings.find((item) => item.manifestId === manifest.id).items.some((item) => item.role === 'illustration' && item.caption === '原始截图'));
  assert.equal(manifest.snapshot.bound.documentId, draft.id);
  assert.equal(store.listDocumentRevisions(draft.id).length, 1, '绑定素材不新增正文修订');
  assert.equal(manifest.items.find((item) => item.materialId === firstImage.material.id).snapshot.title, '自有截图');
  assert.equal(manifest.items.find((item) => item.materialId === firstImage.material.id).caption, '原始截图');
  const replaySelection = library.createSelection({ requestId: 'selection-article-1', previewHash: readyAfter.previewHash, target: targetArticle1, setId: set1.id, setRev: 1 });
  assert.equal(replaySelection.replayed, true);
  assert.equal(replaySelection.manifest.id, manifest.id, '同 requestId 只绑定一次');
  assert.equal(store.db.prepare("SELECT count(*) AS count FROM library_usages WHERE manifest_id=? AND status='adopted'").get(manifest.id).count, 3);
  articleTarget = library.listTargets().items.find((target) => target.kind === 'article');
  assert.equal(library.itemImpact(firstImage.material.id).usageCount, 1);
  assert.equal(library.itemImpact(firstImage.material.id).cleanup.deletesOriginalFile, false);

  // 更新素材集生成新版本；旧版本被清单引用仍完整；旧 expectedRev 冲突。
  const set2 = library.updateSet(set1.id, { expectedRev: 1, title: '工具B调价（图文版）', items: [
    { materialId: secondImage.material.id, revision: 1, role: 'illustration', caption: '调整后的专业版额度' },
  ] });
  assert.equal(set2.currentRev, 2);
  assert.equal(set2.members.length, 1);
  assert.throws(() => library.updateSet(set1.id, { expectedRev: 1, title: '过期编辑' }), (error) => error.status === 409 && error.code === 'SET_REV_CONFLICT');
  assert.equal(library.getManifest(manifest.id).items.length, 3, '旧清单继续保留原成员与图注');

  // 权利到期：新交付被阻止；恢复授权后建立图文清单，再次到期则旧清单回查并生成复核项。
  library.recordRights(secondImage.material.id, { status: 'authorized', scope: '公众号文章', validUntil: Date.now() - 1000, attribution: '作者自有' });
  const setExpired = library.createSet({ title: '到期授权测试', items: [{ materialId: secondImage.material.id, revision: 1, role: 'illustration' }], requestId: 'set-expired-1' });
  const expiredPreview = library.previewSelection({ target: { kind: 'article', id: articleTarget.id, revision: articleTarget.revision }, setId: setExpired.id, setRev: 1 });
  assert.equal(expiredPreview.canConfirm, false);
  assert.ok(expiredPreview.blockers.some((item) => item.code === 'RIGHTS_UNAVAILABLE'));
  library.recordRights(secondImage.material.id, { status: 'authorized', scope: '公众号文章/图文', validUntil: Date.now() + 86400000, attribution: '作者自有' });

  // 事实更正：已交付清单不自动改写；产生 FACT_CHANGED 复核并保留旧清单快照。
  const socialTarget1 = { kind: 'social_cards', id: socialTarget.id, revision: socialTarget.revision };
  const pSocial = library.previewSelection({ target: socialTarget1, items: [
    { materialId: eventMaterial.id, revision: 1, role: 'evidence' },
    { materialId: secondImage.material.id, revision: 1, role: 'illustration', caption: '图示' },
  ] });
  assert.equal(pSocial.canConfirm, true, JSON.stringify(pSocial.blockers));
  const social = library.createSelection({ requestId: 'selection-social-1', previewHash: pSocial.previewHash, target: socialTarget1, items: [
    { materialId: eventMaterial.id, revision: 1, role: 'evidence' },
    { materialId: secondImage.material.id, revision: 1, role: 'illustration', caption: '图示' },
  ] }).manifest;
  const boundSocial = store.db.prepare('SELECT library_bindings_json FROM card_editorial_sessions WHERE candidate_row_id=?').get(candidateRow.id);
  const socialBindings = JSON.parse(boundSocial.library_bindings_json || '[]');
  assert.ok(socialBindings.some((item) => item.manifestId === social.id), '图文故事板写入实际绑定记录');
  assert.ok(socialBindings.find((item) => item.manifestId === social.id).items.some((item) => item.role === 'illustration' && item.caption === '图示'));
  assert.ok(social.boundTargetRevision && social.boundTargetRevision !== socialTarget1.revision);
  library.recordRights(secondImage.material.id, { status: 'authorized', scope: '图文', validUntil: Date.now() - 1000, attribution: '作者自有' });
  const diffRights = library.manifestDiff(social.id);
  assert.equal(diffRights.items.find((item) => item.materialId === secondImage.material.id).current.rightsDeliverable, false);
  assert.ok(library.listReviews({ status: 'open' }).items.some((review) => review.reason === 'RIGHTS_UNAVAILABLE' && review.manifest_id === social.id));
  const rightsReview = library.listReviews({ status: 'open' }).items.find((review) => review.reason === 'RIGHTS_UNAVAILABLE' && review.manifest_id === social.id);
  const resolved = library.resolveReview(rightsReview.id, { action: 'replace', note: '改用已授权版本' });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.resolution.action, 'replace');
  add({ title: '工具B发布AI写作，月费更正为79元', summary: '更正：月费调整为79元。', url: 'https://b.example/price', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:b2', sourceName: '官方更正', tags });
  index();
  const factDiff = library.manifestDiff(social.id);
  assert.ok(factDiff.reviewCount >= 1);
  assert.ok(library.listReviews({ status: 'open' }).items.some((review) => review.reason === 'FACT_CHANGED' && review.manifest_id === social.id));
  assert.equal(library.getManifest(social.id).items.find((item) => item.material_id === eventMaterial.id).snapshot.source.factRev < tracked.listEvents().items[0].factRev, true, '旧清单仍保存原事实版本快照');
  const factReview = library.listReviews({ status: 'open' }).items.find((review) => review.reason === 'FACT_CHANGED' && review.manifest_id === social.id);
  library.resolveReview(factReview.id, { action: 'keep_historical', note: '图文保留历史版本，文章另行更新' });
  assert.equal(library.getManifest(social.id).status, 'bound', '确认历史不会自动修改已冻结清单');

  // 事实更正后的旧报告收藏只能成为待复核资料，不能作为当前核实事实交付。
  const staleReportPreview = library.capturePreview({ originKind: 'report', originId: reportId });
  assert.equal(staleReportPreview.snapshot.needsReview, true);
  assert.equal(staleReportPreview.evidenceLevel, 'report_stale');
  assert.ok(staleReportPreview.risks.length >= 1);
  const staleReport = library.capture({ originKind: 'report', originId: reportId, previewHash: staleReportPreview.previewHash, requestId: 'capture-stale-report' });
  assert.equal(staleReport.reused, true);
  assert.equal(staleReport.material.id, reportMaterial.id, '同一报告版本的素材快照不被覆盖，当前失效状态在选用时动态复核');
  const staleSelection = library.previewSelection({ target: { kind: 'article', id: articleTarget.id, revision: articleTarget.revision }, items: [{ materialId: reportMaterial.id, revision: 1, role: 'evidence' }] });
  assert.equal(staleSelection.canConfirm, false);
  assert.ok(staleSelection.blockers.some((item) => item.code === 'SOURCE_NEEDS_REVIEW'));
  // 默认 background 角色的图片在授权撤销后同样必须触发复核（与交付检查共用同一规则）。
  library.recordRights(secondImage.material.id, { status: 'authorized', scope: '图文', attribution: '作者自有', validUntil: Date.now() + 86400000 });
  const bgTarget = { kind: 'article', id: articleTarget.id, revision: articleTarget.revision };
  const bgPreview = library.previewSelection({ target: bgTarget, items: [{ materialId: secondImage.material.id, revision: 1, role: 'background' }] });
  assert.equal(bgPreview.canConfirm, true, JSON.stringify(bgPreview.blockers));
  const bgManifest = library.createSelection({ requestId: 'selection-bg-image', previewHash: bgPreview.previewHash, target: bgTarget, items: [{ materialId: secondImage.material.id, revision: 1, role: 'background' }] }).manifest;
  library.recordRights(secondImage.material.id, { status: 'prohibited', scope: '撤回', attribution: '', validUntil: null });
  const bgDiff = library.manifestDiff(bgManifest.id);
  assert.equal(bgDiff.items[0].current.rightsDeliverable, false);
  assert.ok(library.listReviews({ status: 'open' }).items.some((review) => review.reason === 'RIGHTS_UNAVAILABLE' && review.manifest_id === bgManifest.id), 'background 图片授权撤销不能漏掉复核');
  // 第五阶段接入后短帖也是正式目标；不存在的短帖渠道稿返回 404，不伪造使用记录（真实绑定见短帖测试）。
  assert.throws(() => library.previewSelection({ target: { kind: 'short_post', id: 'post-1', revision: '1' }, items: [{ materialId: text.material.id, revision: 1, role: 'background' }] }), (error) => error.status === 404 && error.code === 'TARGET_NOT_FOUND');
  const metrics = library.metrics();
  assert.equal(metrics.materials, 5);
  assert.ok(metrics.usages >= 5);
  assert.equal(metrics.manifests, 3);
  assert.ok(fs.existsSync(library.assetFile(firstImage.blob.id).absolute));
});

test('交付事务原子性：最后一步失败时绑定、清单、使用记录全部回滚；重试仅写入一次独立绑定且正文哈希不变', (t) => {
  const { store, library } = setup(t);
  const batch = store.createBatch({ date: '2026-12-19', title: '事务回滚测试' });
  const nowIso = new Date().toISOString();
  store.db.prepare('INSERT INTO candidates(batch_id,candidate_id,created_at,updated_at) VALUES(?,?,?,?)').run(batch.id, 'rollback-cand', nowIso, nowIso);
  const candidateRow = store.db.prepare("SELECT id FROM candidates WHERE batch_id=? AND candidate_id='rollback-cand'").get(batch.id);
  const draft = store.saveDocument({ batchId: batch.id, candidateId: candidateRow.id, kind: 'draft', title: '回滚测试文章', content: '原始正文，不应在失败后改变。', status: 'draft' });
  const originalContentHash = store.getDocumentContent(draft.id).content;
  const text = library.createItem({ kind: 'text', title: '待交付观点', body: '精简但可引用的编辑观点。', requestId: 'rollback-text' }).material;
  const target = library.listTargets().items.find((item) => item.kind === 'article' && item.id === String(draft.id));
  assert.ok(target?.revision);
  const payload = { target: { kind: 'article', id: target.id, revision: target.revision }, items: [{ materialId: text.id, revision: 1, role: 'opinion', caption: '编辑观点' }] };
  const preview = library.previewSelection(payload);
  assert.equal(preview.canConfirm, true, JSON.stringify(preview.blockers));
  const revisionsBefore = store.listDocumentRevisions(draft.id).length;
  const originalRun = library.run.bind(library);
  let failOnce = true;
  library.run = function injectedRun(sql, ...params) {
    if (failOnce && String(sql).includes("UPDATE library_manifests SET status='bound'")) { failOnce = false; throw new Error('simulated final update failure'); }
    return originalRun(sql, ...params);
  };
  try {
    assert.throws(() => library.createSelection({ requestId: 'atomic-selection-1', previewHash: preview.previewHash, ...payload }), /simulated final update failure/);
  } finally { library.run = originalRun; }
  // 故障注入发生在目标绑定已写入之后、清单状态更新时；事务回滚后正文、绑定、清单与使用记录均无半成品。
  const docAfterFailure = store.getDocumentById(draft.id);
  assert.equal(docAfterFailure.content, originalContentHash, '文章正文必须保持不变');
  assert.equal(docAfterFailure.library_bindings_json, '[]', '文章独立绑定必须回滚');
  assert.equal(store.listDocumentRevisions(draft.id).length, revisionsBefore, '不得新增绑定修订');
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM library_manifests').get().count, 0, '不得残留清单');
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM library_manifest_items').get().count, 0);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM library_usages').get().count, 0, '不得残留使用记录');
  // 同一 requestId 可重试；成功后仅追加一次独立绑定记录。
  const retried = library.createSelection({ requestId: 'atomic-selection-1', previewHash: preview.previewHash, ...payload });
  assert.equal(retried.manifest.status, 'bound');
  const boundDoc = store.getDocumentById(draft.id);
  assert.equal(boundDoc.content, originalContentHash, '绑定素材不得改动正文或影响审核/排版哈希');
  assert.equal(store.listDocumentRevisions(draft.id).length, revisionsBefore, '绑定素材不新增正文修订');
  const bindings = JSON.parse(boundDoc.library_bindings_json || '[]');
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].manifestId, retried.manifest.id);
  assert.ok(bindings[0].items.some((item) => item.materialId === text.id && item.role === 'opinion' && item.caption === '编辑观点'));
  assert.equal(store.db.prepare("SELECT count(*) AS count FROM library_usages WHERE status='adopted'").get().count, 1);
  // 目标查看器读取独立绑定；旧预览因目标修订变化而失效。
  const targetContent = library.getTargetContent('article', draft.id);
  assert.equal(targetContent.content, originalContentHash);
  assert.equal(targetContent.boundBlocks.length, 0, '新绑定不再写入正文标记');
  assert.equal(targetContent.libraryBindings.length, 1);
  assert.equal(targetContent.libraryBindings[0].manifestId, retried.manifest.id);
  assert.equal(store.getDocumentContent(draft.id).content, originalContentHash);
  assert.throws(() => library.previewSelection(payload), (error) => error.status === 409 && error.code === 'TARGET_REVISION_CONFLICT', '绑定后旧目标修订不可再预览/提交');
  const frontend = fs.readFileSync(new URL('../public/src/views/library-center.js', import.meta.url), 'utf8');
  for (const token of ['library/targets', 'library/selections/preview', 'library/selections', '预览授权与风险', '确认交付', '打开目标作品查看素材', 'library/targets/${kind}', 'invalidateDeliveryPreview', 'collectDeliveryPayload', 'closeDeliveryForSelectionChange', 'checkedIds', 'previewedIds', "target?.id === 'lib-delivery-target'", 'data-delivery-role', 'data-delivery-caption']) assert.ok(frontend.includes(token), `素材中心前端缺少交付流程或预览失效保护：${token}`);
  const socialEditor = fs.readFileSync(new URL('../public/src/views/social-editor.js', import.meta.url), 'utf8');
  assert.ok(socialEditor.includes('data.libraryBindings') && socialEditor.includes('social-library-bindings'), '图文编辑器必须消费并展示素材绑定记录');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="social-library-bindings"'));
});

test('素材引用过滤安全：无引用内容原样返回；成对标记与历史单标记只移除固定区块，不吞后续新增正文', () => {
  // 没有内部引用时逐字符保持原样（尾部空白、连续空行、CRLF 均不改变），避免影响正常文章审核哈希。
  for (const content of ['普通正文。', '第一段  \n\n\n\n第二段\n\n', '标题\r\n\r\n正文\r\n', '']) {
    assert.equal(stripLibraryReferenceBlocks(content), content);
    assert.equal(stripLibraryReferenceBlocks(content) === content, true);
  }
  // 成对标记：只移除标记范围，保留前后正文。
  const paired = '正文\n\n<!-- library-manifest:m1 -->\n### 素材引用\n- [opinion] 旧引用\n<!-- /library-manifest:m1 -->\n\n## 结论\n新增正文\n继续。';
  const pairedStripped = stripLibraryReferenceBlocks(paired);
  assert.ok(!pairedStripped.includes('library-manifest'));
  assert.ok(!pairedStripped.includes('旧引用'));
  assert.ok(pairedStripped.includes('正文'));
  assert.ok(pairedStripped.includes('## 结论\n新增正文\n继续。'), '成对区块之后的新增正文必须保留');
  assert.equal(extractLibraryReferenceBlocks(paired).length, 1);
  // 历史单标记（只有开始标记、固定“### 素材引用 + 列表/续行/来源”结构）：遇到 ## 结论即停止，不吞正文。
  const legacy = '正文\n\n<!-- library-manifest:m1 -->\n\n### 素材引用\n\n- [opinion] 旧引用\n  > 摘录\n  来源：素材中心 #1 rev 1\n\n## 结论\n新增正文\n继续。';
  const legacyBlocks = extractLibraryReferenceBlocks(legacy);
  assert.equal(legacyBlocks.length, 1);
  assert.equal(legacyBlocks[0].manifestId, 'm1');
  assert.ok(!legacyBlocks[0].raw.includes('## 结论'));
  const legacyStripped = stripLibraryReferenceBlocks(legacy);
  assert.ok(!legacyStripped.includes('library-manifest'));
  assert.ok(!legacyStripped.includes('旧引用'));
  assert.ok(legacyStripped.includes('正文'));
  assert.ok(legacyStripped.includes('## 结论\n新增正文\n继续。'), '历史区块之后新增的正文绝不能丢失');
  // 紧随旧区块后的普通段落同样保留；相邻多个旧区块也不会把中间正文当作区块内容。
  const legacyTwo = '开头\n\n<!-- library-manifest:m1 -->\n\n### 素材引用\n\n- [opinion] A\n  来源：素材中心 #1 rev 1\n\n## 结论一\n后加正文\n\n<!-- library-manifest:m2 -->\n\n### 素材引用\n\n- [evidence] B\n  来源：素材中心 #2 rev 1\n\n## 结论二\n最后正文';
  const twoStripped = stripLibraryReferenceBlocks(legacyTwo);
  for (const keep of ['开头', '## 结论一', '后加正文', '## 结论二', '最后正文']) assert.ok(twoStripped.includes(keep), `历史区块过滤丢失：${keep}`);
  for (const remove of ['library-manifest', '旧引用', '[opinion] A', '[evidence] B']) assert.ok(!twoStripped.includes(remove));
  // 旧区块之后追加的 Markdown 任务列表，以及缺少来源行的普通列表，都不能被误当成素材引用。
  const legacyWithTasks = '正文\n\n<!-- library-manifest:m1 -->\n\n### 素材引用\n\n- [opinion] 旧引用\n  > 摘录\n  来源：素材中心 #1 rev 1\n\n- [ ] 正文待办\n- [x] 已完成待办\n## 结论';
  const tasksStripped = stripLibraryReferenceBlocks(legacyWithTasks);
  for (const keep of ['正文', '- [ ] 正文待办', '- [x] 已完成待办', '## 结论']) assert.ok(tasksStripped.includes(keep), `任务列表或结论被误删：${keep}`);
  assert.ok(!tasksStripped.includes('旧引用'));
  const noSource = '正文\n\n<!-- library-manifest:m1 -->\n\n### 素材引用\n\n- [opinion] 没有来源行的普通条目\n\n## 结论\n后加正文';
  assert.ok(stripLibraryReferenceBlocks(noSource).includes('- [opinion] 没有来源行的普通条目'), '结构不完整时保留原文，不冒险删除');
  // 同一篇同时有旧单标记与成对标记：两者都提取、都过滤，不能只处理成对标记而把旧标记留在正文。
  const mixed = '开头\n\n<!-- library-manifest:m-old -->\n\n### 素材引用\n\n- [opinion] 旧单标记条目\n  来源：素材中心 #2 rev 1\n\n中间正文\n\n<!-- library-manifest:m-paired -->\n### 素材引用\n- [evidence] 成对标记条目\n<!-- /library-manifest:m-paired -->\n\n结尾正文';
  const mixedBlocks = extractLibraryReferenceBlocks(mixed);
  assert.deepEqual(mixedBlocks.map((block) => block.manifestId).sort(), ['m-old', 'm-paired']);
  assert.equal(mixedBlocks.find((block) => block.manifestId === 'm-old').legacy, true);
  assert.equal(mixedBlocks.find((block) => block.manifestId === 'm-paired').legacy, false);
  const mixedStripped = stripLibraryReferenceBlocks(mixed);
  for (const keep of ['开头', '中间正文', '结尾正文']) assert.ok(mixedStripped.includes(keep), `混合格式过滤丢失正文：${keep}`);
  for (const remove of ['library-manifest', '旧单标记条目', '成对标记条目']) assert.ok(!mixedStripped.includes(remove), `混合格式过滤残留：${remove}`);
});

test('迁移 60：旧版正文单标记区块搬移到 documents.library_bindings_json，正文保留其后新增内容与原始正文', (t) => {
  const { store } = setup(t);
  const batch = store.createBatch({ date: '2026-12-19', title: '旧区块迁移测试' });
  const nowIso = new Date().toISOString();
  store.db.prepare('INSERT INTO candidates(batch_id,candidate_id,created_at,updated_at) VALUES(?,?,?,?)').run(batch.id, 'legacy-cand', nowIso, nowIso);
  const candidateRow = store.db.prepare("SELECT id FROM candidates WHERE batch_id=? AND candidate_id='legacy-cand'").get(batch.id);
  const legacyContent = '正文\n\n<!-- library-manifest:m1 -->\n\n### 素材引用\n\n- [opinion] 旧引用\n  > 摘录\n  来源：素材中心 #1 rev 1\n\n## 结论\n新增正文';
  const draft = store.saveDocument({ batchId: batch.id, candidateId: candidateRow.id, kind: 'draft', title: '旧区块文章', content: legacyContent, status: 'draft' });
  migrateMaterialBinding(store.db);
  const migrated = store.getDocumentById(draft.id);
  assert.equal(migrated.content, '正文\n\n## 结论\n新增正文', '迁移只移除旧素材引用区块，保留原正文与后加结论');
  const bindings = JSON.parse(migrated.library_bindings_json || '[]');
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].manifestId, 'm1');
  assert.equal(bindings[0].legacy, true);
  assert.ok(!bindings[0].raw.includes('## 结论'));
  assert.equal(store.getDocumentContent(draft.id).content, migrated.content, '迁移后审核/排版读取的哈希对象为干净正文');
});
