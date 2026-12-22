import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { ensureEditorialGateCorrection } from '../server/features/articles/application/editorial-gate-correction.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorial-gate-correction-'));
  const store = new Store(path.join(root, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const batch = store.createBatch({ date: '2026-12-21', title: '报道型候选' });
  store.addHotspots(batch.id, 'manual', [{ title: '测试事件', url: 'https://example.com/report' }]);
  const candidate = store.addCandidates(batch.id, [store.getBatch(batch.id).hotspots[0].id], { tracks: ['article'] })[0];
  store.updateCandidate(candidate.id, { angle: '从可核事实与未证实指控的落差切入', thesis: '官方否认与未证实指控应当分开写' });
  store.saveEditorial(candidate.id, { writing_stance: 'report', confirmed_facts: '官方公告已确认事实。', evidence_boundary: '论点来自官方公告，未证实指控只可作为标题层面的怀疑。', forbidden_claims: '不得把未证实指控写成事实。' });
  return { store, candidate };
}

test('报道型候选已就绪但旧对话仍称明确观点必填时，追加一次口径更正', (t) => {
  const { store, candidate } = fixture(t);
  store.addEditorialMessage(candidate.id, 'assistant', '明确观点是必填的，请给一句原话；给完这一句，底稿的必填项就齐了。');
  const corrected = ensureEditorialGateCorrection({ store, candidateId: candidate.id });
  const messages = store.listEditorialMessages(candidate.id);
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /明确观点是必填的/);
  assert.match(corrected.messages.at(-1).content, /【成稿门禁口径已统一】/);
  assert.match(corrected.messages.at(-1).content, /事实报道（report）/);
  assert.match(corrected.messages.at(-1).content, /必填项 5\/5 已满足/);
  ensureEditorialGateCorrection({ store, candidateId: candidate.id });
  assert.equal(store.listEditorialMessages(candidate.id).length, 2, '更正只追加一次');
});

test('opinion 立场不误发报道型更正；未就绪候选也不发', (t) => {
  const { store, candidate } = fixture(t);
  store.addEditorialMessage(candidate.id, 'assistant', '明确观点是必填的，请给一句原话。');
  store.saveEditorial(candidate.id, { writing_stance: 'opinion' });
  ensureEditorialGateCorrection({ store, candidateId: candidate.id });
  assert.equal(store.listEditorialMessages(candidate.id).length, 1);
  store.saveEditorial(candidate.id, { writing_stance: 'report', evidence_boundary: '' });
  ensureEditorialGateCorrection({ store, candidateId: candidate.id });
  assert.equal(store.listEditorialMessages(candidate.id).length, 1, '未就绪时只报告真实缺项，不追加绕过提示');
});
