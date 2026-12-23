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

test('illustrateArticle still plans image placeholders when chart planning fails', async () => {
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
  assert.match(result.markdown, /IMAGE-PLAN:none/);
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

test('无图表时独立规划结构图，过滤外部绘图需求', async () => {
  const calls = [];
  const slot = {type:'资料',afterExact:'正文。',content:'时间线'};
  const generate = {kind:'timeline',items:[{label:'周一',value:'启动'},{label:'周二',value:'完成'}]};
  const gateway = {complete:async ({purpose}) => {
    calls.push(purpose);
    const placements = purpose === 'article-visual-plan' ? [] : [
      {...slot,visualMode:'comic'}, {...slot,generate:{kind:'comic'}},
      {...slot,generate:{...generate,kind:'datacard',style:'manga'}},
      {...slot,content:'场景插画'}, {...slot,generate},
    ];
    return {content:JSON.stringify({placements})};
  }};
  const result = await illustrateArticle({gateway,markdown:'# 标题\n\n正文。',capabilities:{mermaid:true,structured:true}});
  assert.deepEqual(calls,['article-visual-plan','article-image-plan']);
  assert.match(result.markdown,/IMG:资料:01/);
  assert.doesNotMatch(result.markdown,/comic|manga|场景插画|资料:02/);
});

test('禁用的渲染工具即便被模型选中也不插入，已有图表不重复规划', async () => {
  const calls = [];
  const gateway = {complete:async ({purpose}) => {
    calls.push(purpose);
    return {content:JSON.stringify({placements:[{type:'mermaid',afterHeading:'流程',code:'flowchart TB\nA --> B'}]})};
  }};
  const input = {gateway,markdown:'# 流程\n\n正文。',factBase:'数据',capabilities:{echarts:true}};
  const result = await illustrateArticle(input);
  assert.doesNotMatch(result.markdown,/mermaid/);
  const existing = input.markdown + '\n\n```mermaid\nflowchart TB\nA --> B\n```';
  const second = await illustrateArticle({...input,markdown:existing});
  assert.ok(second.markdown.includes(existing));
  assert.deepEqual(calls,['article-visual-plan']);
});
