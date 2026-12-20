import test from 'node:test';
import assert from 'node:assert/strict';
import { insertVisualFences } from '../server/features/articles/llm/visual-planner.mjs';
import { illustrateArticle } from '../server/features/articles/application/article-illustration.mjs';
import { planImagePlaceholders } from '../server/features/articles/application/image-workflow.mjs';

test('insertVisualFences inserts fence at end of the matching section', () => {
  const markdown = '# 标题\n\n## 流程\n\n第一段。\n\n第二段。\n\n## 数据\n\n数据正文。\n';
  const output = insertVisualFences(markdown, [
    { afterHeading:'流程', fence:'```mermaid\nflowchart TB\nA --> B\n```' },
  ]);
  assert.ok(output.includes('第二段。\n\n```mermaid'));
  assert.ok(output.includes('```\n\n## 数据'));
  // 重复插入同一围栏幂等
  assert.equal(insertVisualFences(output, [{ afterHeading:'流程', fence:'```mermaid\nflowchart TB\nA --> B\n```' }]), output);
  // 找不到章节时保持原文
  assert.equal(insertVisualFences(markdown, [{ afterHeading:'不存在', fence:'```mermaid\nflowchart TB\nA --> B\n```' }]), markdown);
});

test('illustrateArticle runs visual planning before manual image placeholders', async () => {
  const purposes = [];
  const gateway = { complete: async (input) => {
    purposes.push(input.purpose);
    if (input.purpose === 'article-visual-plan') {
      return { content: JSON.stringify({ summary:'加一张流程图', placements:[
        { type:'mermaid', afterHeading:'流程', purpose:'流程关系', code:'flowchart TB\nA[开始] --> B[结束]' },
      ] }) };
    }
    return { content: JSON.stringify({ placements:[
      { type:'资料', content:'后台截图', anchor:'第二段', suggestedSource:'作者提供', copyrightAction:'确认授权' },
    ] }) };
  } };
  const store = { updateModelCall() {} };
  const markdown = '# 标题\n\n## 流程\n\n第一段。\n\n第二段。\n';
  const result = await illustrateArticle({
    gateway, store, provider:'test', batchId:'b', candidateId:1, markdown, factBase:'facts',
  });
  assert.deepEqual(purposes, ['article-visual-plan', 'article-image-plan']);
  assert.ok(result.markdown.includes('```mermaid'));
  assert.ok(result.markdown.includes('IMG:') || result.markdown.includes('IMAGE'));
  assert.equal(result.visualPlan.placements.length, 1);
});

test('illustrateArticle skips image placeholders when visual planning has no valid placement', async () => {
  const gateway = { complete: async (input) => {
    if (input.purpose === 'article-visual-plan') return { content:'不是 JSON' };
    return { content: JSON.stringify({ placements:[] }) };
  } };
  const store = { updateModelCall() {} };
  const warnings = [];
  const result = await illustrateArticle({
    gateway, store, provider:'test', batchId:'b', candidateId:1,
    markdown:'# 标题\n\n正文。\n', factBase:'', onProgress:(m)=>warnings.push(m),
  });
  assert.ok(warnings.some((m)=>/跳过该环节/.test(m)));
  assert.ok(warnings.some((m)=>/没有有效视觉落点/.test(m)));
  assert.equal(result.markdown.includes('IMAGE-PLAN:none'), false);
  assert.equal(result.visualPlan.imagePlaceholdersSkipped, true);
});

test('配图规划返回多余闭合括号时自动重试并产出占位', async () => {
  const calls = [];
  const gateway = { complete: async (input) => {
    calls.push(input);
    if (calls.length === 1) return { callId: 7, content: '{"placements":[{"type":"资料","generate":{}}}]}', finishReason: 'stop' };
    return { callId: 8, content: '{"placements":[]}', finishReason: 'stop' };
  } };
  const updated = [];
  const store = { updateModelCall(id, value) { updated.push({ id, value }); } };
  const planned = await planImagePlaceholders({
    gateway, store, provider: 'mock', batchId: 'b', candidateId: 1,
    markdown: '# 标题\n\n正文。\n', maxOutputTokens: 5000,
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages.at(-1).content, /JSON 结构不合法/);
  assert.match(planned, /IMAGE-PLAN:none/);
  assert.equal(updated[0].id, 7);
  assert.equal(updated[0].value.status, 'invalid_output');
});
