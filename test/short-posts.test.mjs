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
import { ShortPostService, xWeightedLength } from '../server/features/short-posts/application/short-post-service.mjs';
import { guardDraftTransition } from '../public/src/core/short-post-session.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editroom-shortpost-'));
  fs.writeFileSync(path.join(dir, 'account-context.json'), JSON.stringify({ name: '测试账号', description: '面向开发者的实用工具账号', readerProfile: '开发者', contentPillars: ['工具', 'AI'] }));
  const store = new Store(':memory:');
  const tracked = new TrackedEventService({ store, config: { workspaceRoot: dir } });
  const opportunities = new OpportunityService({ store, config: { workspaceRoot: dir }, trackedEvents: tracked });
  const library = new LibraryService({ store, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
  const shortPosts = new ShortPostService({ store, library, trackedEvents: tracked, opportunities, config: { workspaceRoot: dir } });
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
  };
  const index = () => { tracked.enqueueBackfill({ limit: 500 }); return tracked.processJobs({ limit: 500 }); };
  return { dir, store, tracked, opportunities, library, shortPosts, add, index, tag };
}

test('短帖 5A：空白起稿、独立渠道复制、保存冲突与恢复、X 加权计数、归档', (t) => {
  const { shortPosts } = setup(t);
  assert.equal(xWeightedLength('中文abcd'), 8);
  assert.equal(xWeightedLength('https://example.com/a/very/long/path'), 23);
  const created = shortPosts.createProject({ channel: 'toutiao_micro', body: '第一行正文\n第二行', requestId: 'sp-create-1' });
  const variant = created.variant;
  assert.equal(variant.currentRev, 1);
  assert.equal(variant.channelLabel, '微头条');
  assert.equal(shortPosts.createProject({ channel: 'toutiao_micro', body: '第一行正文\n第二行', requestId: 'sp-create-1' }).replayed, true, '同 requestId 幂等');
  const saved = shortPosts.saveVariant(variant.id, { expectedRev: 1, body: '修改后的正文', topics: ['AI工具', '#AI工具'] });
  assert.equal(saved.changed, true);
  assert.equal(saved.variant.currentRev, 2);
  assert.deepEqual(saved.variant.revision.topics, ['AI工具']);
  assert.equal(saved.variant.revision.body, '修改后的正文');
  // 两个窗口同一旧修订：后写者 409，不丢稿。
  assert.throws(() => shortPosts.saveVariant(variant.id, { expectedRev: 1, body: '旧窗口覆盖' }), (error) => error.status === 409 && error.code === 'REVISION_CONFLICT' && error.currentRev === 2);
  assert.equal(shortPosts.getVariant(variant.id).revision.body, '修改后的正文');
  assert.equal(shortPosts.saveVariant(variant.id, { expectedRev: 2, body: '修改后的正文', topics: ['AI工具'] }).changed, false, '内容相同不新增修订');
  assert.equal(shortPosts.listRevisions(variant.id).items.length, 2);
  const restored = shortPosts.restoreVariant(variant.id, { expectedRev: 2, rev: 1 });
  assert.equal(restored.variant.currentRev, 3);
  assert.equal(restored.variant.revision.body, '第一行正文\n第二行');
  assert.equal(restored.variant.revision.editKind, 'restore');
  assert.equal(shortPosts.listRevisions(variant.id).items.length, 3, '恢复保留历史');
  // 从当前版复制到微博、X：各自独立，其他渠道哈希不变。
  const weibo = shortPosts.createVariant(created.project.id, { channel: 'weibo', fromVariantId: variant.id, fromRev: 3, requestId: 'sp-weibo' }).variant;
  const x = shortPosts.createVariant(created.project.id, { channel: 'x', fromVariantId: variant.id, fromRev: 3, requestId: 'sp-x' }).variant;
  const hashBefore = x.revision.contentHash;
  shortPosts.saveVariant(weibo.id, { expectedRev: 1, body: '微博独立改写' });
  assert.equal(shortPosts.getVariant(x.id).revision.contentHash, hashBefore, '改微博不影响 X');
  assert.equal(shortPosts.createVariant(created.project.id, { channel: 'weibo' }).existing, true, '已有渠道稿直接打开，不覆盖');
  assert.equal(shortPosts.listProjects({ q: '独立改写' }).items.length, 1);
  shortPosts.patchProject(created.project.id, { label: '调价观察', archived: true });
  assert.equal(shortPosts.listProjects({}).items.length, 0);
  assert.equal(shortPosts.listProjects({ archived: 'true' }).items.length, 1);
});

test('短帖 5B/5C：来源与图片授权、检查指纹、导出复制/文件包、发布记录与素材中心绑定', async (t) => {
  const { store, library, shortPosts } = setup(t);
  const note = library.createItem({ kind: 'text', title: '编辑观察', body: '个人判断：这一调价主要影响小团队。', requestId: 'sp-note' }).material;
  // 授权只覆盖微博的图片；X 复制后必须重新检查跨平台授权。
  const image = library.uploadAsset({ requestId: 'sp-image', fileName: 'a.png', base64: PNG, title: '截图', caption: '原图', rights: { status: 'authorized', scope: '微博', attribution: '作者自有', validUntil: Date.now() + 86400000 } });
  const created = shortPosts.createProject({ channel: 'weibo', body: '工具B月费从99元调整为79元。', topics: ['工具B'], sources: [{ originKind: 'material', originId: String(note.id), originRev: '1' }], requestId: 'sp-main' });
  const variantId = created.variant.id;
  const saved = shortPosts.saveVariant(variantId, { expectedRev: 1, images: [{ materialId: image.material.id, revision: 1, caption: '调整后的额度', alt: '截图' }] });
  assert.equal(saved.variant.currentRev, 2);
  const check = shortPosts.checkVariant(variantId);
  assert.equal(check.blockers.length, 0, JSON.stringify(check.blockers));
  assert.ok(check.warnings.some((item) => item.code === 'platform_limit_unverified:weibo:r1' && item.requiresAcknowledgement));
  assert.ok(check.render.text.includes('工具B月费从99元调整为79元。'));
  assert.ok(!check.render.text.includes('#工具B#'), '话题已在正文出现时不重复追加');
  assert.equal(check.render.images[0].blobId, image.blob.id);
  assert.equal(check.render.images[0].caption, '调整后的额度');
  // 未逐项确认不能导出；确认后 copy 导出给出与渲染一致的文本。
  assert.throws(() => shortPosts.createExport(variantId, { requestId: 'sp-export-noack', expectedRev: 2, checkHash: check.checkHash, mode: 'copy', acknowledgements: [] }), (error) => error.status === 422 && error.code === 'ACKNOWLEDGEMENT_REQUIRED');
  const copy = shortPosts.createExport(variantId, { requestId: 'sp-export-copy', expectedRev: 2, checkHash: check.checkHash, mode: 'copy', acknowledgements: ['platform_limit_unverified:weibo:r1'] });
  assert.equal(copy.status, 'ready');
  assert.equal(copy.text, check.render.text);
  assert.equal(shortPosts.createExport(variantId, { requestId: 'sp-export-copy', expectedRev: 2, checkHash: check.checkHash, mode: 'copy', acknowledgements: ['platform_limit_unverified:weibo:r1'] }).replayed, true);
  // bundle 生成 post.txt 与 images/01.png；复制/导出均不伪造发布。
  const bundle = shortPosts.createExport(variantId, { requestId: 'sp-export-bundle', expectedRev: 2, checkHash: check.checkHash, mode: 'bundle', acknowledgements: ['platform_limit_unverified:weibo:r1'] });
  const root = path.join(shortPosts.exportRoot, created.project.id, 'weibo', 'rev-2', bundle.exportId);
  assert.equal(fs.readFileSync(path.join(root, 'post.txt'), 'utf8'), `${check.render.text}\n`);
  assert.ok(fs.existsSync(path.join(root, 'images', '01.png')));
  assert.ok(fs.existsSync(path.join(root, 'manifest.json')));
  const downloadedZip = shortPosts.downloadExport(bundle.exportId);
  assert.equal(downloadedZip.mime, 'application/zip');
  assert.equal(downloadedZip.buffer.subarray(0, 2).toString('ascii'), 'PK', '下载的是真实 ZIP 文件');
  assert.ok(downloadedZip.buffer.includes(Buffer.from('post.txt')));
  assert.ok(downloadedZip.buffer.includes(Buffer.from('images/01.png')));
  const downloadedImage = shortPosts.downloadExportImage(bundle.exportId, 0);
  assert.equal(downloadedImage.mime, 'image/png');
  assert.equal(downloadedImage.buffer.length, fs.statSync(path.join(root, 'images', '01.png')).size);
  // 导出后文件被替换/损坏：ZIP 与单张图片都必须在下载前按摘要校验并阻断。
  const zipPath = path.join(root, 'bundle.zip'); const originalZip = fs.readFileSync(zipPath);
  fs.writeFileSync(zipPath, Buffer.from('changed'));
  assert.throws(() => shortPosts.downloadExport(bundle.exportId), (error) => error.status === 409 && error.code === 'EXPORT_FILE_CORRUPT', '被替换的 ZIP 必须阻断下载');
  fs.writeFileSync(zipPath, originalZip);
  const imagePath = path.join(root, 'images', '01.png'); const originalImage = fs.readFileSync(imagePath);
  fs.writeFileSync(imagePath, Buffer.from('changed'));
  assert.throws(() => shortPosts.downloadExportImage(bundle.exportId, 0), (error) => error.status === 409 && error.code === 'EXPORT_FILE_CORRUPT', '被替换的图片必须阻断下载');
  fs.writeFileSync(imagePath, originalImage);
  assert.equal(shortPosts.downloadExport(bundle.exportId).mime, 'application/zip', '恢复原文件后可下载');
  assert.equal(shortPosts.getExport(bundle.exportId).publications.length, 0, '导出不是发布');
  const pub = shortPosts.createPublication(bundle.exportId, { platformUrl: 'https://weibo.com/example/1', note: '手动发布' });
  assert.ok(pub.confirmed_at); assert.equal(pub.revoked_at, null);
  // 授权到期后，新检查阻断且旧导出拒绝重新分发；已发布历史记录仍在。
  library.recordRights(image.material.id, { status: 'authorized', scope: '微博', attribution: '作者自有', validUntil: Date.now() - 1000 });
  const staleCheck = shortPosts.checkVariant(variantId);
  assert.ok(staleCheck.blockers.some((item) => item.code === 'RIGHTS_UNAVAILABLE'));
  assert.throws(() => shortPosts.createExport(variantId, { requestId: 'sp-export-after-expire', expectedRev: 2, checkHash: staleCheck.checkHash, mode: 'bundle', acknowledgements: ['platform_limit_unverified:weibo:r1'] }), (error) => error.status === 422 && error.code === 'DELIVERY_BLOCKED');
  assert.throws(() => shortPosts.downloadExport(bundle.exportId), (error) => error.status === 409 && error.code === 'EXPORT_BLOCKED');
  assert.equal(shortPosts.getExport(bundle.exportId).publications.length, 1, '历史发布与导出记录保留');
  // X 复制：授权仅微博，跨平台阻断；正文超 280 加权字符同样阻断。
  library.recordRights(image.material.id, { status: 'authorized', scope: '微博', attribution: '作者自有', validUntil: Date.now() + 86400000 });
  const x = shortPosts.createVariant(created.project.id, { channel: 'x', fromVariantId: variantId, fromRev: 2, requestId: 'sp-x-copy' }).variant;
  shortPosts.saveVariant(x.id, { expectedRev: 1, body: '长'.repeat(141) });
  const xCheck = shortPosts.checkVariant(x.id);
  assert.ok(xCheck.blockers.some((item) => item.code === 'CROSS_PLATFORM_RIGHTS_UNVERIFIED'), '复制到 X 重新检查授权范围');
  assert.ok(xCheck.blockers.some((item) => item.code === 'X_WEIGHTED_LIMIT'));
  // 旧自由文本不再用于判断授权：任何句子/否定/歧义都必须要求补录结构化 channels。
  library.recordRights(image.material.id, { status: 'authorized', scope: '仅限微博，禁止 X', attribution: '作者自有', validUntil: Date.now() + 86400000 });
  const weiboLegacyCheck = shortPosts.checkVariant(variantId);
  assert.ok(weiboLegacyCheck.blockers.some((item) => item.code === 'RIGHTS_SCOPE_UNVERIFIED'), '历史自由文本不能明确判断时必须要求补录');
  const xLegacyCheck = shortPosts.checkVariant(x.id);
  assert.ok(xLegacyCheck.blockers.some((item) => item.code === 'RIGHTS_SCOPE_UNVERIFIED'), '禁止 X 的自由文本不得放行 X');
  for (const scope of ['不允许在 X 发布', 'X 未授权']) {
    library.recordRights(image.material.id, { status: 'authorized', scope, attribution: '作者自有', validUntil: Date.now() + 86400000 });
    assert.ok(shortPosts.checkVariant(x.id).blockers.some((item) => item.code === 'RIGHTS_SCOPE_UNVERIFIED'), `否定/未授权描述“${scope}”不能放行 X`);
  }
  // 结构化渠道：仅 weibo 阻断 X；weibo+x 时 X 图片授权通过。
  library.recordRights(image.material.id, { status: 'authorized', channels: ['weibo'], attribution: '作者自有', validUntil: Date.now() + 86400000 });
  assert.ok(shortPosts.checkVariant(x.id).blockers.some((item) => item.code === 'CROSS_PLATFORM_RIGHTS_UNVERIFIED'));
  library.recordRights(image.material.id, { status: 'authorized', channels: ['weibo', 'x'], attribution: '作者自有', validUntil: Date.now() + 86400000 });
  assert.equal(shortPosts.checkVariant(x.id).blockers.some((item) => ['CROSS_PLATFORM_RIGHTS_UNVERIFIED', 'RIGHTS_SCOPE_UNVERIFIED', 'RIGHTS_SCOPE_AMBIGUOUS'].includes(item.code)), false);
  // 不存在的图片 ID 必须进入阻断，不得因异常返回格式不统一而漏掉。
  const missingImageProject = shortPosts.createProject({ channel: 'x', body: '短帖', requestId: 'sp-missing-image' });
  shortPosts.saveVariant(missingImageProject.variant.id, { expectedRev: 1, images: [{ materialId: 999999, revision: 1 }] });
  const missingCheck = shortPosts.checkVariant(missingImageProject.variant.id);
  assert.ok(missingCheck.blockers.some((item) => item.code === 'IMAGE_MISSING'), '不存在图片必须阻断检查');
  // 5B：素材中心交付到短帖渠道稿（真实目标 + 独立绑定 + 事务）。
  const target = library.listTargets().items.find((item) => item.kind === 'short_post' && item.id === x.id);
  assert.ok(target?.revision);
  const selectionPreview = library.previewSelection({ target: { kind: 'short_post', id: target.id, revision: target.revision }, items: [{ materialId: note.id, revision: 1, role: 'opinion', caption: '编辑观察' }] });
  assert.equal(selectionPreview.canConfirm, true, JSON.stringify(selectionPreview.blockers));
  const bound = library.createSelection({ requestId: 'sp-bind-1', previewHash: selectionPreview.previewHash, target: { kind: 'short_post', id: target.id, revision: target.revision }, items: [{ materialId: note.id, revision: 1, role: 'opinion', caption: '编辑观察' }] });
  assert.equal(bound.manifest.status, 'bound');
  const xBound = shortPosts.getVariant(x.id);
  assert.ok(xBound.libraryBindings.length >= 1);
  assert.ok(xBound.libraryBindings.some((binding) => binding.manifestId === bound.manifest.id));
  assert.ok(xBound.currentRev > 2, '素材交付必须创建短帖新修订');
  assert.equal(xBound.revision.editKind, 'library_binding');
  assert.ok(xBound.revision.manifestIds.includes(bound.manifest.id), '新修订记录清单引用');
  assert.ok(xBound.revision.sourceIds.length >= 1, '新修订记录来源引用');
  assert.equal(xBound.revision.images.length, 1, '素材交付进入短帖当前图片');
  assert.equal(xBound.revision.images[0].materialId, image.material.id);
  assert.ok(xBound.revision.body.includes('长'.repeat(10)), '交付不改写已有正文');
  assert.equal(bound.manifest.boundTargetRevision, shortPosts.getVariant(x.id).libraryBindings.length ? library.listTargets().items.find((item) => item.kind === 'short_post' && item.id === x.id).revision : '');
  assert.ok(library.getTargetContent('short_post', x.id).libraryBindings.some((binding) => binding.manifestId === bound.manifest.id));
  // 交付进入渲染：正文+图片顺序+授权依据一致；解除跨平台阻断后可直接导出含图的 ZIP。
  library.recordRights(image.material.id, { status: 'authorized', channels: ['weibo', 'x'], attribution: '作者自有', validUntil: Date.now() + 86400000 });
  shortPosts.saveVariant(x.id, { expectedRev: xBound.currentRev, body: '短帖配图正文。' });
  const xAfterBody = shortPosts.getVariant(x.id);
  assert.equal(xAfterBody.revision.images[0].blobId, image.blob.id, '仅修改正文保存后，图片修订仍保留真实 blobId 用于预览');
  // 旧草稿兼容：历史 images_json 若缺少 blobId，读取时按 materialId+revision 重新解析，不依赖前端缓存。
  const currentRevisionRow = store.db.prepare('SELECT images_json FROM short_post_revisions WHERE variant_id=? AND rev=?').get(x.id, xAfterBody.currentRev);
  const strippedImages = JSON.parse(currentRevisionRow.images_json).map((imageItem) => { const { blobId, ...rest } = imageItem; return rest; });
  store.db.prepare('UPDATE short_post_revisions SET images_json=? WHERE variant_id=? AND rev=?').run(JSON.stringify(strippedImages), x.id, xAfterBody.currentRev);
  const legacyRead = shortPosts.getVariant(x.id);
  assert.equal(legacyRead.revision.images[0].blobId, image.blob.id, '旧草稿缺少 blobId 时读取自动补齐');
  const xExportCheck = shortPosts.checkVariant(x.id);
  assert.equal(xExportCheck.blockers.length, 0, JSON.stringify(xExportCheck.blockers));
  assert.equal(xExportCheck.render.images.length, 1);
  const xExport = shortPosts.createExport(x.id, { requestId: 'sp-x-export', expectedRev: shortPosts.getVariant(x.id).currentRev, checkHash: xExportCheck.checkHash, mode: 'bundle', acknowledgements: ['platform_limit_unverified:x:r1'] });
  const xZip = shortPosts.downloadExport(xExport.exportId);
  assert.equal(xZip.mime, 'application/zip');
  assert.ok(xZip.buffer.includes(Buffer.from('images/01.png')));
  assert.ok(xZip.buffer.includes(Buffer.from('短帖配图正文。')));
  // 前端交互守卫（真实纯逻辑执行，而非源码关键词）：首次无草稿允许新建/打开；保存失败阻止切换并保留缓冲。
  assert.deepEqual(await guardDraftTransition({ hasCurrentDraft: false, isDirty: () => true, flushSave: async () => { throw new Error('should not save'); } }), { ok: true, reason: 'no_active_draft' });
  let dirty = true;
  assert.deepEqual(await guardDraftTransition({ hasCurrentDraft: true, isDirty: () => dirty, flushSave: async () => { dirty = false; } }), { ok: true, reason: 'saved' });
  const failedGuard = await guardDraftTransition({ hasCurrentDraft: true, isDirty: () => true, flushSave: async () => { throw new Error('disk full'); } });
  assert.equal(failedGuard.ok, false); assert.equal(failedGuard.reason, 'save_failed'); assert.match(failedGuard.error.message, /disk full/);
  assert.equal((await guardDraftTransition({ hasCurrentDraft: true, isDirty: () => true, flushSave: async () => {} })).ok, false, '保存后仍 dirty 不允许切换');
  const sessionModule = fs.readFileSync(new URL('../public/src/core/short-post-session.js', import.meta.url), 'utf8');
  const frontend = fs.readFileSync(new URL('../public/src/views/short-posts.js', import.meta.url), 'utf8');
  assert.ok(frontend.includes("from '../core/short-post-session.js'") && sessionModule.includes('if (!hasCurrentDraft) return { ok: true'));
  // 前端回归断言：自动保存、强制保存、人工确认、真实下载链接、图片管理、手机预览。
  for (const token of ['setTimeout', 'flushSave', 'ensureSaved', 'data-sp-ack', '/download', '/images/', 'data-img-action', 'sp-phone-preview', 'data-sp-restore', '800']) assert.ok(frontend.includes(token), `短帖前端缺少关键能力：${token}`);
  assert.ok(!frontend.includes('const acks = (state.check.findings || []).filter'), '前端不得自动收集全部确认项');
  assert.ok(fs.existsSync(path.join(root, 'post.txt')));
});

test('短帖递归核验素材原始来源链：事件→素材中心→短帖，事实更正与旧导出均被阻断', (t) => {
  const { library, shortPosts, add, index, tag, tracked } = setup(t);
  const tags = tag('工具C', 'AI写作发布', { object: 'AI写作', actionType: '发布' });
  add({ title: '工具C发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://c.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:c1', sourceName: '官方', tags });
  index();
  const event = tracked.listEvents().items[0];
  const cp = library.capturePreview({ originKind: 'event', originId: event.id });
  const material = library.capture({ originKind: 'event', originId: event.id, previewHash: cp.previewHash, requestId: 'sp-chain-material' }).material;
  const project = shortPosts.createProject({ channel: 'weibo', body: '依据官方公告整理：工具C月费调整为99元。', requestId: 'sp-chain-project' });
  const target = library.listTargets().items.find((item) => item.kind === 'short_post' && item.id === project.variant.id);
  const payload = { target: { kind: 'short_post', id: target.id, revision: target.revision }, items: [{ materialId: material.id, revision: 1, role: 'evidence', note: '官方公告' }] };
  const preview = library.previewSelection(payload);
  assert.equal(preview.canConfirm, true, JSON.stringify(preview.blockers));
  const bound = library.createSelection({ requestId: 'sp-chain-bind', previewHash: preview.previewHash, ...payload });
  const variant = shortPosts.getVariant(project.variant.id);
  assert.ok(variant.currentRev > 1);
  const variantSource = variant.sources.find((source) => source.snapshot.sourceType === 'material');
  assert.ok(variantSource.snapshot.origins.some((origin) => origin.originKind === 'event' && origin.originId === event.id), '素材绑定必须保留原始事件来源链');
  assert.ok(variantSource.snapshot.upstreamEvidenceIds.length >= 1);
  const firstCheck = shortPosts.checkVariant(variant.id);
  assert.equal(firstCheck.blockers.some((item) => item.code === 'FACT_CHANGED'), false, '未更正前不应误报');
  const exported = shortPosts.createExport(variant.id, { requestId: 'sp-chain-export', expectedRev: variant.currentRev, checkHash: firstCheck.checkHash, mode: 'copy', acknowledgements: ['platform_limit_unverified:weibo:r1'] });
  // 另一条接入路径：短帖创建时直接选择同一素材，不经过素材中心交付；必须保存同样的原始来源链并触发同样复核。
  const directProject = shortPosts.createProject({ channel: 'weibo', body: '直接引用素材起稿。', sources: [{ originKind: 'material', originId: String(material.id), originRev: '1' }], requestId: 'sp-direct-material-project' });
  const directVariant = shortPosts.getVariant(directProject.variant.id);
  const directSource = directVariant.sources.find((source) => source.snapshot.sourceType === 'material');
  assert.ok(directSource, '直接素材来源已保存');
  assert.ok(directSource.snapshot.origins.some((origin) => origin.originKind === 'event' && origin.originId === event.id), '直接使用素材必须同样保留原始事件来源链');
  assert.ok(directSource.snapshot.upstreamEvidenceIds.length >= 1);
  const directFirstCheck = shortPosts.checkVariant(directVariant.id);
  assert.equal(directFirstCheck.blockers.some((item) => item.code === 'FACT_CHANGED'), false);
  const directExport = shortPosts.createExport(directVariant.id, { requestId: 'sp-direct-export', expectedRev: directVariant.currentRev, checkHash: directFirstCheck.checkHash, mode: 'copy', acknowledgements: ['platform_limit_unverified:weibo:r1'] });
  // 原始事件发生更正：即使短帖只直接持有素材引用，也必须递归得到 FACT_CHANGED。
  add({ title: '工具C发布AI写作，月费更正为79元', summary: '更正：月费调整为79元。', url: 'https://c.example/price', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:c2', sourceName: '官方更正', tags });
  index();
  const changedCheck = shortPosts.checkVariant(variant.id);
  assert.ok(changedCheck.blockers.some((item) => item.code === 'FACT_CHANGED'), '素材原始事件更正必须阻断短帖');
  assert.throws(() => shortPosts.downloadExport(exported.exportId), (error) => error.status === 409 && error.code === 'EXPORT_BLOCKED', '旧导出重新下载也必须递归核验原始事件');
  assert.equal(shortPosts.getExport(exported.exportId).status, 'ready', '历史导出记录保留');
  const directChangedCheck = shortPosts.checkVariant(directVariant.id);
  assert.ok(directChangedCheck.blockers.some((item) => item.code === 'FACT_CHANGED'), '直接素材起稿路径同样必须阻断事实更正');
  assert.throws(() => shortPosts.downloadExport(directExport.exportId), (error) => error.status === 409 && error.code === 'EXPORT_BLOCKED', '直接素材起稿的旧导出下载也必须阻断');
});

test('素材连续修订继承原始来源链与结构化渠道授权：三版仍追溯原事件，图片标题修改不放宽授权', (t) => {
  const { library, shortPosts, add, index, tag, tracked } = setup(t);
  const tags = tag('工具D', 'AI写作发布', { object: 'AI写作', actionType: '发布' });
  add({ title: '工具D发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://d.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:d1', sourceName: '官方', tags });
  index();
  const event = tracked.listEvents().items[0];
  const cp = library.capturePreview({ originKind: 'event', originId: event.id });
  const material = library.capture({ originKind: 'event', originId: event.id, previewHash: cp.previewHash, requestId: 'chain-rev-material' }).material;
  // 连续追加三版：每次仅改标题/摘要，不重新采纳来源。
  let current = library.appendRevision(material.id, { baseRev: 1, title: '工具D调价（观察一）', excerpt: '第一版修订' });
  assert.equal(current.currentRev, 2);
  assert.ok(current.origins.some((origin) => origin.origin_kind === 'event' && origin.origin_id === event.id), '第二版继承原始事件来源');
  current = library.appendRevision(material.id, { baseRev: 2, title: '工具D调价（观察二）', excerpt: '第二版修订' });
  current = library.appendRevision(material.id, { baseRev: 3, title: '工具D调价（观察三）', excerpt: '第三版修订' });
  assert.equal(current.currentRev, 4);
  const eventOrigin = current.origins.find((origin) => origin.origin_kind === 'event' && origin.origin_id === event.id);
  assert.ok(eventOrigin, '连续三版修订后仍保留原始事件来源');
  assert.equal(eventOrigin.origin_rev, '1', '保留原始事实版本 1，不被当前最新 factRev 覆盖');
  const snapshot3 = library.getItem(material.id).revision.snapshot;
  assert.ok(Array.isArray(snapshot3.evidenceIds) && snapshot3.evidenceIds.length >= 1, '原始证据范围随修订继承');
  // 用第四版直接创建短帖并导出；事件更正后必须阻断。
  const project = shortPosts.createProject({ channel: 'weibo', body: '依据第四版素材整理：工具D月费99元。', sources: [{ originKind: 'material', originId: String(material.id), originRev: '4' }], requestId: 'chain-three-rev-project' });
  const variantBefore = shortPosts.getVariant(project.variant.id);
  const source = variantBefore.sources.find((item) => item.snapshot.sourceType === 'material');
  assert.ok(source.snapshot.origins.some((origin) => origin.originKind === 'event' && origin.originId === event.id && origin.originRev === '1'));
  assert.ok(source.snapshot.upstreamEvidenceIds.length >= 1);
  const firstCheck = shortPosts.checkVariant(project.variant.id);
  assert.equal(firstCheck.blockers.some((item) => item.code === 'FACT_CHANGED'), false);
  const exported = shortPosts.createExport(project.variant.id, { requestId: 'chain-three-rev-export', expectedRev: variantBefore.currentRev, checkHash: firstCheck.checkHash, mode: 'copy', acknowledgements: ['platform_limit_unverified:weibo:r1'] });
  add({ title: '工具D发布AI写作，月费更正为79元', summary: '更正：月费调整为79元。', url: 'https://d.example/price', publishedAt: '2026-12-19T02:00:00.000Z', sourceKey: 'direct:d2', sourceName: '官方更正', tags });
  index();
  assert.ok(shortPosts.checkVariant(project.variant.id).blockers.some((item) => item.code === 'FACT_CHANGED'), '连续修订后的素材仍须递归触发事实更正');
  assert.throws(() => shortPosts.downloadExport(exported.exportId), (error) => error.status === 409 && error.code === 'EXPORT_BLOCKED');
  // 图片追加版本必须完整继承 channels：scope 为“全平台”但结构化仅微博，修改标题后仍只允许微博，禁止 X。
  const image = library.uploadAsset({ requestId: 'chain-image', fileName: 'chain.png', base64: PNG, title: '旧标题', rights: { status: 'authorized', scope: '全平台', channels: ['weibo'], attribution: '作者自有', validUntil: Date.now() + 86400000 } });
  assert.deepEqual(image.material.currentRights.channels, ['weibo']);
  const edited = library.appendRevision(image.material.id, { baseRev: 1, title: '新标题（仅改标题）' });
  assert.equal(edited.currentRev, 2);
  assert.deepEqual(edited.currentRights.channels, ['weibo'], '追加版本必须继承结构化渠道限制，不得因 scope=全平台而放宽');
  const xProject = shortPosts.createProject({ channel: 'x', body: 'X 配图短帖。', requestId: 'chain-x-project' });
  shortPosts.saveVariant(xProject.variant.id, { expectedRev: 1, images: [{ materialId: image.material.id, revision: 2, caption: '图' }] });
  const xCheck = shortPosts.checkVariant(xProject.variant.id);
  assert.ok(xCheck.blockers.some((item) => item.code === 'CROSS_PLATFORM_RIGHTS_UNVERIFIED'), '标题修订后 X 仍被结构化授权阻断');
});

test('跨渠道复制创建独立冻结清单与使用记录：同一素材可反查三个渠道稿，目标授权重新检查', async (t) => {
  const { library, shortPosts } = setup(t);
  const image = library.uploadAsset({ requestId: 'copy3-image', fileName: 'copy3.png', base64: PNG, title: '三平台共用图', rights: { status: 'authorized', channels: ['x'], attribution: '作者自有', validUntil: Date.now() + 86400000 } });
  const project = shortPosts.createProject({ channel: 'x', body: '三平台图文短帖。', requestId: 'copy3-project' });
  const target = library.listTargets().items.find((item) => item.kind === 'short_post' && item.id === project.variant.id);
  const payload = { target: { kind: 'short_post', id: target.id, revision: target.revision }, items: [{ materialId: image.material.id, revision: 1, role: 'illustration', caption: '原图' }] };
  const preview = library.previewSelection(payload);
  assert.equal(preview.canConfirm, true, JSON.stringify(preview.blockers));
  const bound = library.createSelection({ requestId: 'copy3-bind', previewHash: preview.previewHash, ...payload });
  const sourceVariant = shortPosts.getVariant(project.variant.id);
  const sourceManifestId = bound.manifest.id;
  assert.equal(sourceVariant.libraryBindings[0].manifestId, sourceManifestId);
  assert.equal(library.itemUsages(image.material.id).usages.length, 1);
  // 复制到微博、微头条：各自生成新清单与使用记录，不共享源清单，也不改写源稿。
  const weibo = shortPosts.createVariant(project.project.id, { channel: 'weibo', fromVariantId: sourceVariant.id, fromRev: sourceVariant.currentRev, requestId: 'copy3-weibo' }).variant;
  const toutiao = shortPosts.createVariant(project.project.id, { channel: 'toutiao_micro', fromVariantId: sourceVariant.id, fromRev: sourceVariant.currentRev, requestId: 'copy3-toutiao' }).variant;
  for (const targetVariant of [weibo, toutiao]) {
    const loaded = shortPosts.getVariant(targetVariant.id);
    assert.equal(loaded.revision.images.length, 1);
    assert.equal(loaded.libraryBindings.length, 1);
    const manifest = library.getManifest(loaded.libraryBindings[0].manifestId);
    assert.notEqual(manifest.id, sourceManifestId, '目标稿必须有独立清单，不能共享源清单');
    assert.equal(manifest.targetKind, 'short_post');
    assert.equal(manifest.targetId, targetVariant.id);
    assert.equal(manifest.targetRevision, library.listTargets().items.find((item) => item.kind === 'short_post' && item.id === targetVariant.id).revision, '目标清单修订与目标当前修订一致');
    assert.ok(manifest.items.some((item) => item.material_id === image.material.id && item.caption === '原图'));
    assert.equal(manifest.snapshot.copiedFrom.variantId, sourceVariant.id);
    // 目标渠道仅授权 x：复制后的微博/微头条必须被重新检查授权阻断。
    const check = shortPosts.checkVariant(targetVariant.id);
    assert.ok(check.blockers.some((item) => item.code === 'CROSS_PLATFORM_RIGHTS_UNVERIFIED'), `${targetVariant.channelLabel} 必须重新校验授权`);
  }
  // 素材中心反查：同一素材版本有 3 条独立使用记录，覆盖三个渠道稿与三个不同清单。
  const usages = library.itemUsages(image.material.id).usages;
  assert.equal(usages.length, 3, '三个渠道稿都应有素材使用记录');
  const targetIds = new Set(usages.map((usage) => usage.target_id));
  assert.ok(targetIds.has(sourceVariant.id)); assert.ok(targetIds.has(weibo.id)); assert.ok(targetIds.has(toutiao.id));
  assert.equal(new Set(usages.map((usage) => usage.manifest_id)).size, 3, '每个渠道稿使用独立冻结清单');
  assert.equal(new Set(usages.map((usage) => usage.target_kind)).size, 1);
  assert.ok(usages.every((usage) => usage.target_kind === 'short_post' && usage.status === 'adopted'));
  const impact = library.itemImpact(image.material.id);
  assert.equal(impact.usageCount, 3);
  // 补全三平台结构化授权后，复制出的两稿均通过授权检查；源稿仍保持 rev。
  library.recordRights(image.material.id, { status: 'authorized', channels: ['x', 'weibo', 'toutiao_micro'], attribution: '作者自有', validUntil: Date.now() + 86400000 });
  for (const targetVariant of [weibo, toutiao]) assert.equal(shortPosts.checkVariant(targetVariant.id).blockers.some((item) => item.code.startsWith('RIGHTS_') || item.code === 'CROSS_PLATFORM_RIGHTS_UNVERIFIED'), false);
  assert.equal(library.getManifest(sourceManifestId).targetId, sourceVariant.id, '源清单仍绑定源稿');
});

test('复制严格按所选修订实际采用的 images/sourceIds 重建清单：历史版本、删除图片、替换图片三种场景不继承旧素材', (t) => {
  const { library, shortPosts } = setup(t);
  const upload = (requestId, title) => library.uploadAsset({ requestId, fileName: `${title}.png`, base64: PNG, title, rights: { status: 'self_owned', attribution: '作者自有' } }).material;
  const imageA = upload('hist-image-a', '图片A');
  const imageB = upload('hist-image-b', '图片B');
  assert.notEqual(imageA.id, imageB.id);
  const bindImage = (variantId, image) => {
    const target = library.listTargets().items.find((item) => item.kind === 'short_post' && item.id === variantId);
    const payload = { target: { kind: 'short_post', id: target.id, revision: target.revision }, items: [{ materialId: image.id, revision: 1, role: 'illustration', caption: image.revision.title }] };
    const preview = library.previewSelection(payload);
    assert.equal(preview.canConfirm, true, JSON.stringify(preview.blockers));
    return library.createSelection({ requestId: `bind-${variantId}-${image.id}`, previewHash: preview.previewHash, ...payload });
  };
  // 项目一：绑定 A 后，1) 复制绑定前的历史修订；2) 删除 A 后复制。
  const p1 = shortPosts.createProject({ channel: 'x', body: '项目一：绑定/删除图片', requestId: 'hist-p1' });
  bindImage(p1.variant.id, imageA);
  const p1Source = shortPosts.getVariant(p1.variant.id);
  assert.equal(p1Source.currentRev, 2);
  assert.deepEqual(p1Source.revision.images.map((image) => image.materialId), [imageA.id]);
  assert.equal(library.itemUsages(imageA.id).usages.length, 1);
  // 场景1：复制绑定图片之前的 rev1，目标稿与清单均不能出现 A。
  const oldCopy = shortPosts.createVariant(p1.project.id, { channel: 'weibo', fromVariantId: p1Source.id, fromRev: 1, requestId: 'hist-copy-before-bind' }).variant;
  const oldLoaded = shortPosts.getVariant(oldCopy.id);
  assert.equal(oldLoaded.revision.images.length, 0, '复制绑定前历史修订不应带入图片');
  assert.equal(oldLoaded.libraryBindings.length, 0, '复制绑定前历史修订不应生成图片清单');
  assert.equal(library.itemUsages(imageA.id).usages.some((usage) => usage.target_id === oldCopy.id), false);
  // 场景2：删除图片 A 后复制 rev3：目标稿无图、无使用记录；A 只有源稿那一条。
  const deleted = shortPosts.saveVariant(p1Source.id, { expectedRev: 2, images: [] });
  assert.equal(deleted.variant.currentRev, 3);
  assert.equal(deleted.variant.revision.images.length, 0);
  const delCopy = shortPosts.createVariant(p1.project.id, { channel: 'toutiao_micro', fromVariantId: p1Source.id, fromRev: 3, requestId: 'hist-copy-after-delete' }).variant;
  const delLoaded = shortPosts.getVariant(delCopy.id);
  assert.equal(delLoaded.revision.images.length, 0, '删除图片后的复制不带旧图');
  assert.equal(delLoaded.libraryBindings.length, 0, '已移除素材不生成新的采用记录');
  assert.equal(library.itemUsages(imageA.id).usages.length, 1, 'A 只有源稿采用记录，历史绑定仅用于出处查询');
  assert.equal(library.itemUsages(imageA.id).usages.some((usage) => usage.target_id === delCopy.id), false);
  // 项目二：绑定 A 后将图片替换为 B 再复制：目标清单/图片/使用记录只包含 B，不包含 A。
  const p2 = shortPosts.createProject({ channel: 'x', body: '项目二：替换图片', requestId: 'hist-p2' });
  const boundA = bindImage(p2.variant.id, imageA);
  const p2SourceBound = shortPosts.getVariant(p2.variant.id);
  const replaced = shortPosts.saveVariant(p2SourceBound.id, { expectedRev: 2, images: [{ materialId: imageB.id, revision: 1, caption: '替换后的B图' }] });
  assert.equal(replaced.variant.currentRev, 3);
  const replaceCopy = shortPosts.createVariant(p2.project.id, { channel: 'weibo', fromVariantId: p2SourceBound.id, fromRev: 3, requestId: 'hist-copy-after-replace' }).variant;
  const replacedLoaded = shortPosts.getVariant(replaceCopy.id);
  assert.deepEqual(replacedLoaded.revision.images.map((image) => image.materialId), [imageB.id], '复制稿实际图片为 B');
  assert.equal(replacedLoaded.libraryBindings.length, 1);
  const manifest = library.getManifest(replacedLoaded.libraryBindings[0].manifestId);
  assert.deepEqual(manifest.items.map((item) => item.material_id), [imageB.id], '目标清单仅包含当前修订实际采用的 B');
  assert.equal(manifest.items[0].caption, '替换后的B图');
  assert.equal(manifest.snapshot.copiedFrom.sourceRevision, 3);
  assert.ok(manifest.snapshot.copiedFrom.historicalManifestIds.includes(boundA.manifest.id), '历史绑定仅作为出处查询记录保留');
  assert.equal(library.itemUsages(imageA.id).usages.some((usage) => usage.target_id === replaceCopy.id), false, '被替换的 A 不产生目标稿采用记录');
  const bUsages = library.itemUsages(imageB.id).usages;
  assert.ok(bUsages.some((usage) => usage.target_id === replaceCopy.id && usage.manifest_id === manifest.id), '新采用的 B 必须生成使用记录');
  assert.equal(bUsages.filter((usage) => usage.target_id === replaceCopy.id).length, 1);
});


test('事件为中心：短帖可直接从机会事件创建，带入事件来源与事实版本，不依赖批次', (t) => {
  const { shortPosts, add, index, tag, tracked } = setup(t);
  const tags = tag('事件直连短帖', 'AI写作发布', { object: 'AI写作', actionType: '发布' });
  add({ title: '工具E发布AI写作，月费99元', summary: '面向开发者，免费额度月底前截止，可升级。', url: 'https://e.example/price', publishedAt: '2026-12-19T01:00:00.000Z', sourceKey: 'direct:e1', sourceName: '官方', tags });
  index();
  const event = tracked.listEvents().items[0];
  const detail = tracked.eventDetail(event.id);
  const created = shortPosts.createProject({ channel: 'toutiao_micro', label: event.title.slice(0, 100), body: '事件速览：工具E发布AI写作。', sources: [{ originKind: 'event', originId: event.id, originRev: String(detail.factRev) }], requestId: 'event-direct-short-1' });
  assert.ok(created.variant.id, '事件可直接生成短帖项目，不需要先建批次/选热点');
  assert.equal(created.project.variants.length, 1);
  const variant = shortPosts.getVariant(created.variant.id);
  const source = variant.sources.find((item) => item.originKind === 'event' && item.originId === event.id);
  assert.ok(source, '短帖来源带入事件');
  assert.equal(String(source.originRev), String(detail.factRev));
  assert.equal(source.snapshot.sourceType, 'event');
  assert.ok(source.snapshot.evidenceIds.length >= 1, '事件证据范围随快照冻结');
  const checked = shortPosts.checkVariant(created.variant.id);
  assert.equal(checked.blockers.some((item) => ['FACT_CHANGED', 'EVENT_UNAVAILABLE', 'EVIDENCE_DETACHED'].includes(item.code)), false);
  // 统一创作记录：事件详情直接反查该事件的短帖项目，带来源/渠道，无需回写事实时间线。
  const works = tracked.eventDetail(event.id).works;
  const shortWork = works.find((item) => item.kind === 'short_post' && item.projectId === created.project.id);
  assert.ok(shortWork, '事件详情已有创作记录应包含从事件创建的短帖');
  assert.match(shortWork.kindLabel, /短帖/); assert.ok(shortWork.channels.includes('toutiao_micro'));
  // 来源事件事实版本过期时，创建必须拒绝而不是静默按旧版本创建。
  assert.throws(() => shortPosts.createProject({ channel: 'weibo', label: '过期事件', body: 'x', sources: [{ originKind: 'event', originId: event.id, originRev: String(Number(detail.factRev) + 1) }], requestId: 'event-direct-short-stale' }), (error) => error.status === 409 && error.code === 'SOURCE_CHANGED');
});
