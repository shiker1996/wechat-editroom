import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tutorialVisibleChars } from '../server/features/articles/llm/tutorial-pipeline.mjs';
import { resolvePrompt } from '../server/platform/llm/prompt-registry.mjs';

test('教程字数统计忽略标题和链接URL',()=>{
  assert.equal(tutorialVisibleChars('# 教程\n\n[文档](https://example.com)\n正文'),4);
});

test('教程管线使用独立技能并保存标准文章终稿',()=>{
  const source=fs.readFileSync(new URL('../server/features/articles/llm/tutorial-pipeline.mjs',import.meta.url),'utf8');
  assert.match(source,/wechat-mp-tutorial/);
  for(const skill of ['title-generator','humanizer-zh','article-reviewer','seo-content-optimizer']){
    assert.match(source,new RegExp(skill));
  }
  for(const artifact of ['03-titles.md','05-humanized.md','06-reviewed.md','08-seo-optimized.md']){
    assert.match(source,new RegExp(artifact.replace('.','\\.')));
  }
  assert.match(source,/kind:'final'/);
  assert.match(source,/09-FINAL\.md/);
  assert.match(source,/evaluateFinalTitleGate\(\{article:final,title,titlePlan,accountContext,recentTitles\}\)/);
  assert.match(source,/const titleGateFailure=finalTitleGate\.issue/);
  assert.match(source,/if\(titleGateFailure\)quality=\{\.\.\.quality,pass:false/);
  assert.match(source,/writeFile\(titleLintPath,JSON\.stringify\(finalTitleLint/);
  assert.match(source,/status:quality\.pass\?'finalized':'needs_review'/);
  assert.match(source,/publicationReady:quality\.pass/);
  assert.match(source,/mergeConfiguredGateIssues\(quality,configuredGate\)/);
  assert.doesNotMatch(source,/throw new Error\(`\$\{label\}配置门禁未通过/);
  assert.match(source,/if\(!configuredGate\.pass\)\{/);
  assert.match(source,/if\(visualPlanPath\)artifact\(store,batchId,candidateId,'图表规划'/);
});

test('教程入口创建标准文章候选并启动独立任务',()=>{
  const source=fs.readFileSync(new URL('../server/platform/http/routes/candidate-routes.mjs',import.meta.url),'utf8');
  assert.match(source,/custom-articles\|tutorials/);
  assert.match(source,/tracks: \['article'\]/);
  assert.match(source,/type: 'tutorial'/);
  assert.match(source,/tutorial-chat\\\/stream/);
  assert.match(source,/readLocalProject/);
  assert.match(source,/wechat-experience/);
});

test('自主写作管线按模式选择心得经验或教程技能',()=>{
  const source=fs.readFileSync(new URL('../server/features/articles/llm/tutorial-pipeline.mjs',import.meta.url),'utf8');
  assert.match(source,/wechat-mp-personal-writing/);
  assert.match(source,/wechat-mp-tutorial/);
});

test('教程质量门禁使用独立 JSON 提示并在格式错误时重试',()=>{
  const source=fs.readFileSync(new URL('../server/features/articles/llm/tutorial-pipeline.mjs',import.meta.url),'utf8');
  assert.match(source,/resolvePrompt\(articleMode==='experience'\?'articles\.tutorial-quality-gate-experience':'articles\.tutorial-quality-gate-guide'\)/);
  for(const id of ['articles.tutorial-quality-gate-experience','articles.tutorial-quality-gate-guide']){
    const prompt=resolvePrompt(id).text;
    assert.match(prompt,/只评估，不修改、不续写、不复述文章/);
    assert.match(prompt,/必须仅返回严格 JSON/);
  }
  assert.match(source,/callDecisionTool/);
  assert.match(source,/decision\.tutorial_quality_gate/);
  assert.match(source,/\$\{purpose\}\$\{attempt\?'\-format-retry'/);
  assert.doesNotMatch(source,/content:`\$\{reviewer\.prompt\}\\n\\n只执行\$\{label\}门禁/);
});
