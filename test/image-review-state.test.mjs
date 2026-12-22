import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { imagePlanReviewState } from '../server/features/articles/application/image-plan-review-state.mjs';
import { saveArticleDesign } from '../server/features/articles/application/article-design.mjs';
import { handleMediaRoutes } from '../server/platform/http/routes/media-routes.mjs';
import { handleArticleRoutes } from '../server/platform/http/routes/article-routes.mjs';

const hash = content => createHash('sha256').update(content, 'utf8').digest('hex');

test('配图规划仅增加注释时保留有效正文审核', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'image-review-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, '09-FINAL.md'), '# 标题\n\n正文。\n');
  const content = fs.readFileSync(path.join(root,'09-FINAL.md'),'utf8');
  saveArticleDesign(root,content,{tokens:{schema_version:1,colors:{background:'#ffffff',text:'#151515',accent:'#087368',muted:'#666666'},typography:{body_px:17,line_height:1.8,h2_px:24},spacing:{section_px:24,paragraph_px:14},image:{radius_px:4,caption_px:13}}});
  let saved, response;
  await handleMediaRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/candidates/1/images/plan',
    root, config: { workspaceRoot: root }, fs, path,
    getImageWorkspace: () => ({ items: [] }), getCdnUploadConfiguration: async () => ({ cdnConfigured: false }),
    articleWorkdir: () => root,
    writeUtf8: (file, content) => { fs.writeFileSync(file, content); return fs.statSync(file); },
    body: async () => ({ placements: [] }),
    store: {
      getCandidate: () => ({ id: 1, batch_id: 'b', hotspot_title: '标题' }),
      getBatch: () => ({ id: 'b' }),
      getDocument: () => ({ id: 1, title: '标题', content, status: 'finalized', review_state: 'passed', reviewed_content_hash: hash(content) }),
      saveDocument: (value) => { saved = value; },
      upsertArtifact: () => {},
    },
    json: (_res, status, data) => { response = { status, data }; },
  });
  assert.equal(response.status, 200);
  assert.equal(saved.status, 'finalized');
  assert.equal(saved.reviewState, 'passed');
  assert.equal(saved.reviewedContentHash, hash(saved.content));
});

test('正文变更、过期审核和不匹配的人工确认不能继承审核', () => {
  const original = '# 标题\n\n正文。';
  const doc = { content: original, status: 'finalized', review_state: 'confirmed',
    reviewed_content_hash: hash(original), review_acknowledgement_json: JSON.stringify({ contentHash: hash(original) }) };
  const planned = original + '\n\n<!-- IMAGE-PLAN:none -->';
  const carried = imagePlanReviewState(doc, original, planned);
  assert.equal(carried.reviewState, 'confirmed');
  assert.equal(carried.reviewAcknowledgement.contentHash, hash(planned));
  assert.equal(imagePlanReviewState(doc, original, planned.replace('正文', '新正文')).reviewState, 'unverified');
  assert.equal(imagePlanReviewState({ ...doc, reviewed_content_hash: '' }, original, planned).reviewState, 'unverified');
  assert.equal(imagePlanReviewState({ ...doc, review_acknowledgement_json: '{}' }, original, planned).reviewState, 'unverified');
});

test('外部确认拒绝过期正文哈希', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'confirm-hash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let response, saved = false;
  await handleArticleRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/documents/1/review-confirm', root,
    body: async () => ({ expectedContentHash: '0'.repeat(64), acknowledgedIssueFingerprints: [] }),
    store: { getDocumentById: () => ({ id: 1, content: '# 新标题\n\n新正文' }), saveDocument: () => { saved = true; } },
    json: (_res, status, data) => { response = { status, data }; },
  });
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'DOCUMENT_CHANGED');
  assert.equal(saved, false);
});
