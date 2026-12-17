import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateTypesetEligibility, normalizeDocumentSaveState } from '../server/features/articles/application/typeset-eligibility.mjs';
import { handleMediaRoutes } from '../server/platform/http/routes/media-routes.mjs';
import { writeUtf8 } from '../server/platform/http/route-helpers.mjs';
import { batchArticlesDir, candidateArticleDir } from '../server/platform/core/workspace-paths.mjs';

const hash = (value) => crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');

function fixture(t, { content = '# 合规标题\n\n正文。', status = 'finalized', reviewState = 'passed', reviewedHash = hash(content), extraDocument = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'typeset-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const batch = { id: 'batch-gate', batch_date: '2026-12-17', batch_type: 'regular' };
  const candidate = { id: 1, batch_id: batch.id, candidate_id: 'C01' };
  const workdir = path.join(root, 'articles', `${batch.id}-c01`);
  fs.mkdirSync(workdir, { recursive: true });
  const finalPath = path.join(workdir, '09-FINAL.md');
  fs.writeFileSync(finalPath, `${content}\n`, 'utf8');
  const document = { id: 11, batch_id: batch.id, candidate_row_id: 1, kind: 'final', title: content.match(/^#\s+(.+)$/m)?.[1] || '', content,
    file_path: finalPath, status, review_state: reviewState, reviewed_content_hash: reviewedHash, ...extraDocument };
  let currentDocument = document;
  const store = {
    getBatch: () => batch, getCandidate: () => candidate,
    getDocument: () => currentDocument, setDocument: (next) => { currentDocument = next; },
    listAllDocuments: () => [], upsertArtifact: () => {},
  };
  return { root, batch, candidate, workdir, finalPath, document, store };
}

test('排版前要求终稿状态与审核状态都就绪、正文哈希匹配', (t) => {
  const { store, root, batch, candidate } = fixture(t);
  const ok = evaluateTypesetEligibility({ store, batchId: batch.id, candidateId: candidate.id, documentKind: 'final', workspaceRoot: root });
  assert.equal(ok.eligible, true);
  assert.equal(ok.titleGate.titleLint.pass, true);

  const saving = normalizeDocumentSaveState('final');
  assert.deepEqual(saving, { status: 'needs_review', reviewState: 'unverified' });
  assert.deepEqual(normalizeDocumentSaveState('daily-final'), { status: 'needs_review', reviewState: 'unverified' });
  assert.deepEqual(normalizeDocumentSaveState('final'), { status: 'needs_review', reviewState: 'unverified' });
  const savedDoc = { ...store.getDocument(), status: 'finalized', review_state: 'unverified', reviewed_content_hash: hash(store.getDocument().content) };
  store.setDocument(savedDoc);
  const blocked = evaluateTypesetEligibility({ store, batchId: batch.id, candidateId: candidate.id, documentKind: 'final', workspaceRoot: root });
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.failure.reasonCode, 'REVIEW_REQUIRED');
  assert.equal(blocked.failure.nextAction, 'recheck_review');
  assert.equal(blocked.failure.stage, 'typeset');
});

test('复审哈希不匹配、文件不同步、人工确认哈希失效都会阻断排版', (t) => {
  const a = fixture(t, { reviewedHash: '0'.repeat(64) });
  const mismatch = evaluateTypesetEligibility({ store: a.store, batchId: a.batch.id, candidateId: 1, workspaceRoot: a.root });
  assert.equal(mismatch.failure.reasonCode, 'REVIEW_HASH_MISMATCH');
  assert.equal(mismatch.failure.nextAction, 'recheck_review');

  const b = fixture(t);
  fs.writeFileSync(b.finalPath, '# 合规标题\n\n被改过的文件正文。\n', 'utf8');
  const outOfSync = evaluateTypesetEligibility({ store: b.store, batchId: b.batch.id, candidateId: 1, workspaceRoot: b.root });
  assert.equal(outOfSync.failure.reasonCode, 'FINAL_CONTENT_OUT_OF_SYNC');
  assert.equal(outOfSync.failure.nextAction, 'save_document');

  const content = '# 合规标题\n\n正文。';
  const c = fixture(t, { extraDocument: { review_state: 'confirmed', review_acknowledgement_json: JSON.stringify({ contentHash: 'f'.repeat(64), issues: [] }) } });
  const staleAck = evaluateTypesetEligibility({ store: c.store, batchId: c.batch.id, candidateId: 1, workspaceRoot: c.root });
  assert.equal(staleAck.failure.reasonCode, 'REVIEW_HASH_MISMATCH');
  assert.equal(c.document.content, content);
});

test('违规标题即使审核状态和哈希都已通过，也必须在排版入口被标题门禁拦下', (t) => {
  const content = '# 震惊！这个标题违规\n\n正文。';
  const { store, batch, root } = fixture(t, { content });
  const blocked = evaluateTypesetEligibility({ store, batchId: batch.id, candidateId: 1, documentKind: 'final', workspaceRoot: root });
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.failure.reasonCode, 'TITLE_GATE_FAILED');
  assert.equal(blocked.failure.nextAction, 'edit_title');
  assert.equal(blocked.failure.retryable, false);
  assert.ok(blocked.failure.issues.some((item) => item.type === 'title'));
  const lint = JSON.parse(fs.readFileSync(path.join(root, 'articles', `${batch.id}-c01`, '03-title-lint.json'), 'utf8'));
  assert.equal(lint.pass, false);
  assert.ok(lint.selectedBlockers.some((item) => item.code === 'TITLE_AVOID_TERM'));
});

test('编辑器保存终稿的 HTTP 路线不接受 finalized/passed，保存后无法直接排版', async (t) => {
  const { root, batch, candidate, store } = fixture(t);
  let saved = null;
  let response = null;
  const mediaContext = {
    request: { method: 'PUT' }, response: {}, pathname: `/api/batches/${encodeURIComponent(batch.id)}/documents`,
    store: {
      getBatch: () => batch, getCandidate: () => candidate,
      saveDocument: (input) => { saved = { id: 11, ...input }; return saved; },
      upsertArtifact: () => {}, updateBatch: () => {},
      getDocument: () => saved,
    },
    config: { workspaceRoot: root }, json: (_response, status, data) => { response = { status, data }; },
    body: async () => ({ candidateId: candidate.id, kind: 'final', title: '违规标题', content: '# 震惊！违规标题\n\n正文。', status: 'finalized', reviewState: 'passed' }),
    path, fs, writeUtf8, batchArticlesDir, articleWorkdir: (b, c) => candidateArticleDir(root, b, c),
  };
  await handleMediaRoutes(mediaContext);
  assert.equal(response.status, 200);
  assert.equal(saved.status, 'needs_review');
  assert.equal(saved.reviewState, 'unverified');
  const savedDoc = { ...saved, id: 11, batch_id: batch.id, candidate_row_id: candidate.id, review_state: 'unverified', reviewed_content_hash: hash(saved.content) };
  const eligibility = evaluateTypesetEligibility({ store: { getBatch: () => batch, getCandidate: () => candidate, getDocument: () => savedDoc, listAllDocuments: () => [], upsertArtifact: () => {} }, batchId: batch.id, candidateId: candidate.id, documentKind: 'final', workspaceRoot: root });
  assert.equal(eligibility.eligible, false);
  assert.equal(eligibility.failure.reasonCode, 'REVIEW_REQUIRED');
});

test('排版任务启动接口在入队前返回结构化标题门禁失败，而不是启动无效任务', async (t) => {
  const content = '# 震惊！这个标题违规\n\n正文。';
  const { root, batch, store } = fixture(t, { content });
  let response = null; let started = 0;
  await handleMediaRoutes({
    request: { method: 'POST' }, response: {}, pathname: `/api/batches/${encodeURIComponent(batch.id)}/ai/typeset`,
    store, config: { workspaceRoot: root }, body: async () => ({ candidateId: 1, imageDeliveryMode: 'auto' }),
    json: (_response, status, data) => { response = { status, data }; },
    aiJobs: { start: () => { started += 1; return { id: 'should-not-start' }; } },
  });
  assert.equal(started, 0);
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'TITLE_GATE_FAILED');
  assert.equal(response.data.failure.nextAction, 'edit_title');
  assert.equal(response.data.failure.retryable, false);
});
