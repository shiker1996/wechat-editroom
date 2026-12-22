import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluateEditorialReadiness, resolveEditorialMode } from '../server/features/articles/domain/editorial-readiness.mjs';
import { evaluateEditorialReadiness as evaluateEditorialReadinessInBrowser } from '../public/src/core/editorial-readiness.js';

function editorial() {
  return {
    confirmed_facts: '官方公告与报道已经确认：该功能在 2026 年 9 月上线。',
    author_opinions: '我认为真正值得讨论的是上线后的责任边界。',
    evidence_boundary: '核心判断是上线后仍有责任边界；公告只支持功能已上线，责任归属仍需结合具体事实判断。',
    research_basis: '',
    adopted_research_points: [],
    material_brief: {
      reader_consequence: '读者需要重新判断自己的使用成本和迁移风险。',
      conflict: '平台希望扩大覆盖，用户承担迁移和学习成本。',
    },
    forbidden_claims: '',
  };
}

test('手动补选模式没有研判点时不阻断编辑底稿锁定', () => {
  const candidate = {
    editorial_mode: 'manual',
    pool_role: '人工补选',
    angle: '从责任边界分析功能上线',
    thesis: '功能上线不等于责任边界已经解决',
    tracks: [{ track: 'article', pool_role: '人工补选' }],
  };
  const result = evaluateEditorialReadiness({ candidate, editorial: editorial() });
  assert.equal(resolveEditorialMode(candidate), 'manual');
  assert.equal(result.mode, 'manual');
  assert.equal(result.ready, true);
  assert.deepEqual(result.missing, []);
  assert.equal(result.fields.find((field) => field.key === 'adopted_research_points').required, false);
  assert.equal(result.fields.find((field) => field.key === 'research_basis').required, false);
});

test('研判驱动模式没有合适拓展点时也不阻断成稿', () => {
  const candidate = {
    editorial_mode: 'research',
    pool_role: '核心8条',
    angle: '从责任边界分析功能上线',
    thesis: '功能上线不等于责任边界已经解决',
    tracks: [{ track: 'article', pool_role: '核心8条' }],
    research_context: { candidate_coverage: 'covered' },
  };
  const result = evaluateEditorialReadiness({ candidate, editorial: editorial() });
  assert.equal(resolveEditorialMode(candidate), 'research');
  assert.equal(result.ready, true);
  assert.deepEqual(result.missing, []);
});

test('研判分不参与模式判断，只认候选覆盖关系', () => {
  const candidate = {
    editorial_mode: 'research',
    research_value: 0,
    pool_role: '事件热榜研判',
    angle: '从成本变化切入',
    thesis: '成本变化会重新分配收益与代价。',
    tracks: [{ track: 'article', pool_role: '事件热榜研判' }],
    research_context: { candidate_coverage: 'covered' },
  };
  const result = evaluateEditorialReadiness({ candidate, editorial: editorial() });
  assert.equal(resolveEditorialMode(candidate), 'research');
  assert.equal(result.ready, true);
});

test('未命中研判报告候选覆盖关系时按手动模式', () => {
  assert.equal(resolveEditorialMode({
    editorial_mode: 'research',
    research_context: { status: 'no_matching_event', candidate_coverage: 'uncovered' },
  }), 'manual');
});

test('非 opinion 立场不要求明确观点，证据边界始终必填；浏览器与服务端判定一致', () => {
  const candidate = { editorial_mode: 'manual', angle: '从责任边界分析功能上线', thesis: '功能上线不等于责任边界已经解决' };
  const reportEditorial = { ...editorial(), writing_stance: 'report', author_opinions: '', evidence_boundary: '核心判断是上线后仍有责任边界；公告只支持功能已上线，责任归属仍需结合具体事实判断。' };
  const nonOpinion = evaluateEditorialReadiness({ candidate, editorial: reportEditorial });
  assert.equal(nonOpinion.ready, true);
  assert.deepEqual(nonOpinion.missing, []);
  assert.equal(nonOpinion.fields.find((field) => field.key === 'author_opinions').required, false);
  assert.equal(nonOpinion.fields.find((field) => field.key === 'evidence_boundary').required, true);
  assert.equal(evaluateEditorialReadinessInBrowser({ candidate, editorial: reportEditorial }).ready, true, '浏览器门禁与服务端采用同一判定');
  assert.equal(evaluateEditorialReadinessInBrowser, evaluateEditorialReadiness, '服务端直接复用浏览器可加载的同一函数');

  const missingBoundary = evaluateEditorialReadiness({ candidate, editorial: { ...reportEditorial, evidence_boundary: '' } });
  assert.equal(missingBoundary.ready, false);
  assert.ok(missingBoundary.missing.some((label) => /证据边界/.test(label)));

  const opinionEditorial = { ...reportEditorial, writing_stance: 'opinion', author_opinions: '' };
  const opinionMissing = evaluateEditorialReadiness({ candidate, editorial: opinionEditorial });
  assert.equal(opinionMissing.ready, false);
  assert.equal(opinionMissing.fields.find((field) => field.key === 'author_opinions').required, true);
  assert.ok(opinionMissing.missing.includes('明确观点'));
  const opinionReady = evaluateEditorialReadiness({ candidate, editorial: { ...opinionEditorial, author_opinions: '我认为责任边界比功能上线更重要。' } });
  assert.equal(opinionReady.ready, true);
});

test('编辑室右侧成稿门禁调用共享判定，不再维护独立必填规则', () => {
  const source = fs.readFileSync(new URL('../public/src/views/editorial.js', import.meta.url), 'utf8');
  assert.match(source, /import \{ evaluateEditorialReadiness \} from "\.\.\/core\/editorial-readiness\.js"/);
  assert.match(source, /const readiness = evaluateEditorialReadiness\(\{/);
  assert.match(source, /const ready = readiness\.ready/);
  assert.doesNotMatch(source, /const checks = \[/);
  assert.doesNotMatch(source, /9 个门禁项填好/);
});
