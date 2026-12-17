import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildArticleReviewIssueReport } from '../server/features/articles/application/article-review-issues.mjs';
import { handleArticleRoutes } from '../server/platform/http/routes/article-routes.mjs';

test('文章待修订报告汇总标题、质量和发布合规问题', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'article-review-issues-'));
  try {
    const files = new Map([
      ['03-title-risk.json', { titleBlockers: ['标题需要明确这是作者判断'] }],
      ['06-review-quality-gate.json', { pass: false, issues: [{ type: 'publication_compliance', message: '正文需要补充作者判断限定' }] }],
      ['08-quality-gate.json', { pass: false, issues: [{ type: 'citation', message: 'claim-6 缺少 sourceUrl', repair: '补充官方来源链接' }] }],
      ['10-publication-compliance.json', { scan: { titleBlockers: [] }, gate: { pass: false, issues: [{ type: 'fact', message: '存在未经核验的新增断言' }] } }],
    ]);
    const artifacts = [...files.entries()].map(([name, content], index) => {
      const filePath = path.join(tempRoot, name);
      fs.writeFileSync(filePath, JSON.stringify(content), 'utf8');
      return { id: index + 1, name, file_path: filePath };
    });
    const report = buildArticleReviewIssueReport({ document: { id: 7, status: 'needs_review' }, artifacts });
    assert.deepEqual(report.groups.map((item) => item.label), ['标题', '发布合规', '引用', '事实']);
    assert.equal(report.issueCount, 4);
    assert.equal(report.issues.find((item) => item.type === 'citation').repair, '补充官方来源链接');

    const finalized = buildArticleReviewIssueReport({ document: { id: 7, status: 'finalized' }, artifacts });
    assert.equal(finalized.issueCount, 0);
    assert.deepEqual(finalized.issues, []);

    const stale = buildArticleReviewIssueReport({ document: { id: 7, status: 'finalized', review_state: 'unverified' }, artifacts });
    assert.equal(stale.reviewPending, true);
    assert.equal(stale.issueCount, 4);

    const confirmed = buildArticleReviewIssueReport({ document: { id: 7, status: 'finalized', review_state: 'confirmed' }, artifacts });
    assert.equal(confirmed.reviewPending, false);
    assert.equal(confirmed.manualConfirmed, true);
    assert.equal(confirmed.issueCount, 4);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('标题策略校验的 selectedBlockers 进入统一待修订问题并带稳定指纹', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'article-review-title-lint-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const filePath = path.join(tempRoot, '03-title-lint.json');
  fs.writeFileSync(filePath, JSON.stringify({ pass: false, selectedBlockers: [{ code: 'TITLE_TOO_LONG', message: '标题超过上限' }] }), 'utf8');
  const report = buildArticleReviewIssueReport({
    document: { id: 9, status: 'needs_review' },
    artifacts: [{ id: 5, name: '03-title-lint.json', file_path: filePath }],
  });
  assert.ok(report.issues.some((item) => item.type === 'title' && item.message === '标题超过上限'));
  assert.match(report.issues[0].fingerprint, /^[a-f0-9]{24}$/);
  assert.equal(new Set(report.issues.map((item) => item.fingerprint)).size, report.issues.length);
});

test('文章文稿接口暴露待修订问题明细', async () => {
  let response = null;
  const filePath = path.join(os.tmpdir(), `article-review-route-${Date.now()}.json`);
  fs.writeFileSync(filePath, JSON.stringify({ gate: { pass: false, issues: [{ type: 'publication_compliance', message: '作者观点需要限定' }] } }), 'utf8');
  try {
    const handled = await handleArticleRoutes({
      request: { method: 'GET' },
      response: {},
      pathname: '/api/documents/7/review-issues',
      store: {
        getDocumentById: () => ({ id: 7, batch_id: 'batch-1', candidate_row_id: 9, status: 'needs_review' }),
        listArtifacts: () => [{ id: 3, name: '10-publication-compliance.json', file_path: filePath, candidate_row_id: 9 }],
      },
      json: (_response, status, data) => { response = { status, data }; },
    });
    assert.equal(handled, undefined);
    assert.equal(response.status, 200);
    assert.equal(response.data.issues[0].message, '作者观点需要限定');
  } finally {
    fs.rmSync(filePath, { force: true });
  }
});

test('文稿审核支持启动独立重跑任务', async () => {
  let response = null;
  let started = null;
  const handled = await handleArticleRoutes({
    request: { method: 'POST' },
    response: {},
    pathname: '/api/documents/7/review',
    body: async () => ({ provider: 'deepseek-v4-flash' }),
    store: { getDocumentById: () => ({ id: 7, batch_id: 'batch-1', candidate_row_id: 9, kind: 'final', status: 'finalized' }) },
    aiJobs: { start: (input) => { started = input; return { id: 'job-1', type: 'article-review' }; } },
    json: (_response, status, data) => { response = { status, data }; },
  });
  assert.equal(handled, undefined);
  assert.equal(response.status, 202);
  assert.equal(started.type, 'article-review');
  assert.equal(started.documentKind, 'final');
  assert.equal(started.candidateId, 9);
});

test('编辑人工确认审核建议后放行终稿，并记录确认时正文哈希与覆盖项', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'article-review-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, '09-FINAL.md');
  fs.writeFileSync(filePath, '# 标题\n\n正文', 'utf8');
  let response = null;
  let saved = null;
  await handleArticleRoutes({
    request: { method: 'POST' },
    response: {},
    pathname: '/api/documents/7/review-confirm',
    root,
    body: async () => ({}),
    store: {
      getDocumentById: () => ({ id: 7, batch_id: 'batch-1', candidate_row_id: 9, kind: 'final', title: '标题', content: '# 标题\n\n正文', file_path: filePath, status: 'needs_review' }),
      listArtifacts: () => [],
      saveDocument: (input) => { saved = input; return { id: 7, status: input.status, review_state: input.reviewState, review_acknowledgement_json: JSON.stringify(input.reviewAcknowledgement) }; },
    },
    json: (_response, status, data) => { response = { status, data }; },
  });
  assert.equal(response.status, 200);
  assert.equal(saved.status, 'finalized');
  assert.equal(saved.reviewState, 'confirmed');
  assert.equal(response.data.review_state, 'confirmed');
  assert.match(saved.reviewAcknowledgement.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(saved.reviewAcknowledgement.titleGate.pass, true);
  assert.deepEqual(saved.reviewAcknowledgement.issues, []);
  const lint = JSON.parse(fs.readFileSync(path.join(root, '03-title-lint.json'), 'utf8'));
  assert.equal(lint.pass, true);
  assert.ok(lint.policy.contentHash);
});

test('人工确认必须覆盖当前待处理建议，未提供或遗漏时返回可恢复的 409', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'article-review-ack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, '09-FINAL.md');
  fs.writeFileSync(filePath, '# 标题\n\n正文', 'utf8');
  const gatePath = path.join(root, '08-quality-gate.json');
  fs.writeFileSync(gatePath, JSON.stringify({ pass: false, issues: [{ type: 'fact', message: '需要补充来源' }] }), 'utf8');
  const document = { id: 7, batch_id: 'batch-1', candidate_row_id: 9, kind: 'final', title: '标题', content: '# 标题\n\n正文', file_path: filePath, status: 'needs_review' };
  const artifacts = [{ id: 2, name: '08-quality-gate.json', file_path: gatePath, candidate_row_id: 9 }];
  let saved = null;
  const call = async (bodyValue) => {
    let response = null;
    await handleArticleRoutes({
      request: { method: 'POST' }, response: {}, pathname: '/api/documents/7/review-confirm', root, body: async () => bodyValue,
      store: { getDocumentById: () => document, listArtifacts: () => artifacts, saveDocument: (input) => { saved = input; return { id: 7, status: input.status, review_state: input.reviewState }; } },
      json: (_response, status, data) => { response = { status, data }; },
    });
    return response;
  };
  const initial = buildArticleReviewIssueReport({ document, artifacts });
  const withoutAck = await call({});
  assert.equal(withoutAck.status, 409);
  assert.equal(withoutAck.data.code, 'REVIEW_ACKNOWLEDGEMENT_REQUIRED');
  assert.equal(saved, null);
  const fingerprint = withoutAck.data.requiredIssueFingerprints[0];
  assert.equal(fingerprint, initial.issues[0].fingerprint);
  const partial = await call({ acknowledgedIssueFingerprints: ['not-the-fingerprint'] });
  assert.equal(partial.status, 409);
  assert.deepEqual(partial.data.missingIssueFingerprints, [fingerprint]);
  const confirmed = await call({ acknowledgedIssueFingerprints: [fingerprint], note: '已确认：来源待补' });
  assert.equal(confirmed.status, 200);
  assert.equal(saved.reviewState, 'confirmed');
  assert.equal(saved.reviewAcknowledgement.issues.length, 1);
  assert.equal(saved.reviewAcknowledgement.issues[0].fingerprint, fingerprint);
  assert.equal(saved.reviewAcknowledgement.note, '已确认：来源待补');
  const after = buildArticleReviewIssueReport({ document: { ...document, review_state: 'confirmed', reviewed_content_hash: saved.reviewAcknowledgement.contentHash, review_acknowledgement_json: JSON.stringify(saved.reviewAcknowledgement) }, artifacts });
  assert.equal(after.manualConfirmed, true);
  assert.equal(after.issues[0].acknowledged, true);
  assert.equal(after.acknowledgement.coversCurrentContent, true);
});

test('人工确认前复跑账号标题门禁，违规标题返回 409 且不保存为已确认', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'article-review-title-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'account-context.json'), JSON.stringify({ name: '测试号', description: '测试', readerProfile: '读者', contentPillars: ['工具'], editorialPlaybook: { titleStrategy: { maxChars: 24, avoid: ['震惊'] } } }), 'utf8');
  const content = '# 震惊！这个标题不合规\n\n正文';
  const filePath = path.join(root, '09-FINAL.md');
  fs.writeFileSync(filePath, content, 'utf8');
  let saved = null; let response = null;
  await handleArticleRoutes({
    request: { method: 'POST' }, response: {}, pathname: '/api/documents/7/review-confirm', root, body: async () => ({}),
    store: {
      getDocumentById: () => ({ id: 7, batch_id: 'batch-1', candidate_row_id: null, kind: 'final', title: '震惊！这个标题不合规', content, file_path: filePath, status: 'needs_review' }),
      listArtifacts: () => [], listAllDocuments: () => [],
      saveDocument: (input) => { saved = input; return input; },
    },
    json: (_response, status, data) => { response = { status, data }; },
  });
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'TITLE_GATE_FAILED');
  assert.equal(response.data.failure.nextAction, 'edit_title');
  assert.equal(response.data.failure.stage, 'title-lock');
  assert.equal(saved, null);
  const lint = JSON.parse(fs.readFileSync(path.join(root, '03-title-lint.json'), 'utf8'));
  assert.equal(lint.pass, false);
  assert.ok(lint.selectedBlockers.some((item) => item.code === 'TITLE_AVOID_TERM'));
});

test('审核接口按文稿目录兼容没有候选关联的历史产物', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'article-review-legacy-'));
  const filePath = path.join(tempRoot, '08-quality-gate.json');
  fs.writeFileSync(filePath, JSON.stringify({ pass: false, issues: [{ type: 'fact', message: '需要处理的历史问题' }] }), 'utf8');
  let response = null;
  try {
    await handleArticleRoutes({
      request: { method: 'GET' },
      response: {},
      pathname: '/api/documents/8/review-issues',
      path,
      store: {
        getDocumentById: () => ({ id: 8, batch_id: 'batch-1', candidate_row_id: 9, status: 'needs_review', file_path: path.join(tempRoot, '09-FINAL.md') }),
        listArtifacts: () => [{ id: 4, name: '08-quality-gate.json', file_path: filePath, candidate_row_id: null }],
      },
      json: (_response, status, data) => { response = { status, data }; },
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.issues[0].message, '需要处理的历史问题');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('首次锁题没有编辑室预检缓存时仍可继续成稿', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'editorial-lock-without-preflight-'));
  let response = null;
  const candidate = {
    id: 7,
    batch_id: 'batch-1',
    candidate_id: 'C001',
    hotspot_title: '测试选题',
    content_class: 'news_event',
    content_route: 'article',
    article_eligible: 1,
    editorial_mode: 'manual',
    angle: '从责任边界分析功能上线',
    thesis: '功能上线不等于责任边界已经解决',
    editorial: {
      confirmed_facts: '官方公告确认该功能已经上线。',
      author_opinions: '真正值得讨论的是上线后的责任边界。',
      evidence_boundary: '核心判断是上线后仍有责任边界；公告只支持功能已上线，责任归属仍需结合具体事实判断。',
      adopted_research_points: [],
      research_basis: '',
      reader_consequence: '读者需要重新判断自己的使用成本。',
      conflict: '平台扩大覆盖，用户承担迁移成本。',
      forbidden_claims: '',
    },
  };
  let savedEditorial = null;
  try {
    await handleArticleRoutes({
      request: { method: 'POST' },
      response: {},
      pathname: '/api/candidates/7/lock',
      body: async () => ({}),
      root: tempRoot,
      path,
      candidateEventGroups: () => [],
      lockedBrief: () => '# 测试选题\n',
      batchWorkdir: () => tempRoot,
      writeUtf8: (filePath, content) => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content, 'utf8');
        return { size: Buffer.byteLength(content), modifiedAt: new Date().toISOString() };
      },
      store: {
        getCandidate: () => candidate,
        getBatch: () => ({ id: 'batch-1' }),
        saveEditorial: (_id, editorial) => {
          savedEditorial = editorial;
          candidate.editorial = { ...candidate.editorial, ...editorial };
          return candidate.editorial;
        },
        updateCandidate: () => {},
        updateBatch: () => {},
        upsertArtifact: () => {},
      },
      json: (_response, status, data) => { response = { status, data }; },
    });
    assert.equal(response.status, 200);
    assert.equal(savedEditorial.brief_status, 'LOCKED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
