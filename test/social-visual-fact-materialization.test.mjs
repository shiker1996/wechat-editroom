import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureSocialVisualFactFile } from '../server/features/social-cards/application/social-card-beautify.mjs';

test('独立故事板可从已有事件事实补齐视觉输入', t => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-facts-'));
  t.after(() => fs.rmSync(workdir, { recursive: true, force: true }));
  const analysis = { eventSummary: '已确认事件', factBase: { facts: ['来源事实'] } };
  const args = { workdir, contentType: 'event', candidate: { id: 1, batch_id: 'b' },
    store: { getBreakingAnalysis: () => ({ analysis }) } };
  assert.equal(ensureSocialVisualFactFile(args), 'event-analysis.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(workdir, 'event-analysis.json'))).analysis, analysis);
  assert.equal(ensureSocialVisualFactFile(args), 'event-analysis.json');
});

test('缺少自定义事实时提示先确认素材', t => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-facts-'));
  t.after(() => fs.rmSync(workdir, { recursive: true, force: true }));
  assert.throws(() => ensureSocialVisualFactFile({ workdir, contentType: 'custom',
    candidate: { id: 1 }, store: { getRepositoryFactSheet: () => null } }), /自定义事实基座不存在/);
});
