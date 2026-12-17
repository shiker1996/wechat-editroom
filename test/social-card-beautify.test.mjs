import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aiVisualPageCountPolicy, buildAiRenderRequest, buildAiVisualCardPlan, buildAiVisualThemeSnapshot, buildBeautifyContext, createAiVisualDocumentWriteSessionId, runSocialCardBeautify, validateAiVisualGenerationCompletion, validateAiVisualScreenshotSet } from '../server/features/social-cards/application/social-card-beautify.mjs';
import { buildSocialCardCopyInput, generateSocialCardCopy, validateSocialCardCopy } from '../server/features/social-cards/application/social-card-copy.mjs';
import { SOCIAL_CARD_AI_VISUAL_STAGE_CONTRACT } from '../server/features/social-cards/application/social-card-ai-visual-pipeline.mjs';
import { parseModelJson, parseModelJsonWithRepair } from '../server/platform/llm/model-json.mjs';

const original = '<!doctype html><html><head><style>.page{width:375px;height:667px}</style></head><body><section class="page"><h1>阿里投入 800 亿</h1><a href="https://example.com/source">来源</a></section><section class="page"><p>第二页 6 亿</p></section></body></html>';

test('共享发布文案模块统一组装事实输入并清理标签结果', async () => {
  const input = buildSocialCardCopyInput({
    channelMode: 'xiaohongshu',
    topic: '测试事件',
    contentType: 'event',
    eventAnalysis: { sources: [{ url: 'https://example.com/event' }] },
    cardPlan: [{ kind: 'cover', title: '测试事件' }],
  });
  assert.deepEqual(input.source_url, ['https://example.com/event']);
  let received;
  const result = await generateSocialCardCopy({
      gateway: { complete: async (request) => { received = request; return { content: '小红书笔记标题：测试事件有新进展\n\n正文\n#事件 #行业 #观察' }; } },
    provider: 'test',
    skillPrompt: 'COPY_GUIDE.md\nreferences\\copy-event.md',
    channelMode: 'xiaohongshu',
    contentType: 'event',
    eventAnalysis: { sources: [] },
  });
  assert.equal(result.copy, '正文\n#事件 #行业 #观察');
  assert.equal(received.purpose, 'social-card-copy');
  assert.equal(validateSocialCardCopy(result.copy).valid, true);
});

test('模型输出只缺失最外层闭合括号时安全恢复 JSON', () => {
  const result = parseModelJson({
    content: '{"type":"tool_requests","assistant_note":"调用浏览器审计","requests":[{"requestId":"tr_1","capability":"cap_content_social_card_browser_audit","arguments":{"page":1},"reason":"审计页面"}]',
    finishReason: 'length',
  });
  assert.equal(result.type, 'tool_requests');
  assert.equal(result.requests[0].arguments.page, 1);
});

test('模型工具请求尾部括号错位但页面内容完整时安全恢复 JSON', () => {
  const result = parseModelJson({
    content: '{"type":"tool_requests","assistant_note":"调用浏览器审计","requests":[{"requestId":"tr_1","capability":"cap_content_social_card_browser_audit","arguments":{"page":1,"patch":{"css":".card{color:red}","pages":[{"page":1,"page_html":"<div class=\\"card\\">P1</div>"}}],"reason":"审计 P1"}}]',
    finishReason: 'length',
  });
  assert.equal(result.requests[0].arguments.patch.pages[0].page_html, '<div class="card">P1</div>');
});

test('模型输出在字符串或内部结构中截断时仍拒绝', () => {
  assert.throws(() => parseModelJson({ content: '{"type":"tool_requests","requests":[{"reason":"未完成', finishReason: 'length' }), /输出达到上限/);
});

test('JSON 无法安全恢复时可把格式错误反馈给模型重试一次', async () => {
  let repairCalls = 0;
  const parsed = await parseModelJsonWithRepair({ content: '{"type":"tool_requests","requests":[{"reason":"截断', finishReason: 'length' }, {
    label: 'AI 视觉 Agent',
    repair: async (error) => {
      repairCalls += 1;
      assert.equal(error.code, 'MODEL_JSON_TRUNCATED');
      return { content: '{"type":"final","assistantReply":"修复完成"}' };
    },
  });
  assert.equal(repairCalls, 1);
  assert.equal(parsed.type, 'final');
});

test('AI 美化上下文读取最终故事板和固定结构契约，而不是只读取旧 HTML', () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-card-beautify-'));
  fs.writeFileSync(path.join(workdir, 'card-plan.json'), JSON.stringify({ pages: [{ kind: 'cover', role: 'cover', title: '核心事实', content_blocks: [] }, { kind: 'content', role: 'metric', title: '关键数字', content_blocks: [{ type: 'metric', text: '800 亿', source_refs: ['fact-1'] }] }] }));
  fs.writeFileSync(path.join(workdir, 'social-structure-snapshot.json'), JSON.stringify({ templatePack: { id: 'fixed-structure-v1', version: 1 } }));
  const context = buildBeautifyContext({ workdir, original, candidate: { hotspot_title: '测试事件' }, editorial: { output_mode: 'wechat' } });
  assert.equal(context.requiredPageCount, 2);
  assert.equal(context.storyboardPageCount, 2);
  assert.equal(context.storyboard[1].content_blocks[0].type, 'metric');
  assert.equal(context.structure.id, 'fixed-structure-v1');
  assert.equal(context.layoutContract.pageWidth, 375);
});

test('AI 视觉事实类型跟随候选路由，不被过期计划快照覆盖', () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-card-route-context-'));
  try {
    fs.writeFileSync(path.join(workdir, 'card-plan.json'), JSON.stringify({ pageBudget: { contentType: 'event' }, pages: [] }));
    fs.writeFileSync(path.join(workdir, 'social-structure-snapshot.json'), JSON.stringify({ contentType: 'event' }));
    const context = buildBeautifyContext({
      workdir,
      original,
      candidate: { material_type: 'repository', hotspot_title: '测试仓库' },
      editorial: { card_plan_json: JSON.stringify([{ role: 'cover', title: '测试仓库' }]) },
    });
    assert.equal(context.contentType, 'repository');
  } finally { fs.rmSync(workdir, { recursive: true, force: true }); }
});

test('数据库故事板更新后，生成与门禁不沿用磁盘旧页数或建议页数', () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-page-count-'));
  try {
    for (const [oldCount, newCount] of [[5, 6], [6, 4]]) {
      fs.writeFileSync(path.join(workdir, 'card-plan.json'), JSON.stringify({ pages: Array.from({ length: oldCount }, () => ({ title: '旧内容' })) }));
      const pages = Array.from({ length: newCount }, (_, index) => ({ kind: 'content', title: `新内容 ${index}`, content_blocks: [] }));
      const context = buildBeautifyContext({ workdir, original, candidate: {}, editorial: { recommended_pages: 5, card_plan_json: JSON.stringify(pages) } });
      assert.equal(context.requiredPageCount, newCount);
      assert.equal(context.storyboardPageCount, newCount);
      assert.equal(context.storyboard[0].title, '新内容 0');
    }
  } finally { fs.rmSync(workdir, { recursive: true, force: true }); }
});

test('AI 视觉主题快照不暴露程序化字号、行高和间距 token', () => {
  const snapshot = buildAiVisualThemeSnapshot({
    themeId: 'neon',
    capacityProfile: {
      theme: {
        bodyPx: 11,
        h1Px: 34,
        h2Px: 13,
        captionPx: 10,
        codePx: 11,
        lineHeight: 1.45,
        letterSpacingEm: 0,
        articlePaddingPx: 18,
        cardGapPx: 12,
        borderWidthPx: 1,
        shadow: 'glow',
      },
    },
  });
  assert.deepEqual(snapshot.capacityProfile.theme, { borderWidthPx: 1, shadow: 'glow' });
});

test('AI 视觉参考不携带固定字号或字重', () => {
  const layoutGuide = fs.readFileSync(path.resolve('skills/social-card-ai-visual-generator/references/layout-guide.md'), 'utf8');
  const contract = fs.readFileSync(path.resolve('skills/social-card-ai-visual-generator/references/xhs-visual-contract.md'), 'utf8');
  assert.match(layoutGuide, /\.page-content-stack[\s\S]*?gap:\s*8px/);
  assert.match(layoutGuide, /卡片之间必须保留可见间隔/);
  assert.doesNotMatch(contract, /font-size\s*:/i);
  assert.doesNotMatch(contract, /font-weight\s*:/i);
  assert.doesNotMatch(contract, /(?:padding|margin|gap)\s*:/i);
});

test('AI 请求只保留创作与安全校验所需字段', () => {
  const request = buildAiRenderRequest({
    topic: '测试事件',
    contentType: 'event',
    channelMode: 'wechat',
    bodyClass: 'legacy-page',
    compositionMode: 'smart',
    layoutStyle: 'auto',
    sourceLabel: '旧来源标签',
    disclosure: '旧披露信息',
    requiredPageCount: 2,
    storyboardPageCount: 2,
    storyboard: [],
    theme: { id: 'ice-blue' },
    sourceUrls: [],
    protectedTokens: ['800 亿'],
    layoutContract: {
      pageWidth: 375,
      pageHeight: 667,
      requiredPageSelector: '.page',
      requiredPageKinds: ['cover', 'content', 'ending'],
      requiredInnerStructure: ['.page-inner'],
      minBodyTextPx: 11,
    },
  });
  assert.deepEqual(Object.keys(request), ['workspace', 'channelMode', 'requiredPageCount']);
  assert.equal(request.workspace.resourceId, 'project:current');
  assert.deepEqual(request.workspace.files, ['card-plan.json', 'ai-visual-card-plan.json', 'event-analysis.json', 'social-design-scheme.json', 'copy.txt']);
  assert.match(request.workspace.instruction, /workspace\.files.*全部文件/);
  assert.equal(request.channelMode, 'wechat');
  assert.equal('bodyClass' in request, false);
  assert.equal('componentVocabulary' in request, false);
  assert.equal('sourceUrls' in request, false);
  assert.equal('storyboard' in request, false);
  assert.equal('protectedTokens' in request, false);
  assert.equal('layoutContract' in request, false);
  assert.equal('aiDesignContract' in request, false);
});

test('AI 请求可以追加当前主题的 Markdown 设计规范', () => {
  const request = buildAiRenderRequest({ requiredPageCount: 5, theme: { id: 'ice-blue' } }, {
    workspaceFiles: ['fact-sheet.md', 'ai-visual-card-plan.json', 'social-theme-design-spec.md'],
  });
  assert.deepEqual(request.workspace.files, ['fact-sheet.md', 'ai-visual-card-plan.json', 'social-theme-design-spec.md']);
  assert.match(request.workspace.instruction, /workspace\.files.*全部文件/);
  assert.match(request.workspace.instruction, /技能中的布局指南/);
});

test('AI 视觉故事板只保留内容语义并移除预设视觉和程序化构图字段', () => {
  const plan = buildAiVisualCardPlan({
    schemaVersion: 9,
    topic: 'React 动效组件库',
    channel_mode: 'xiaohongshu',
    capacityProfile: { version: 1 },
    reflow: { repaired: true },
    pages: [{
      kind: 'cover',
      role: 'cover',
      title: 'React 动效三件套',
      goal: '说明项目定位',
      evidence: ['README 明确列出三个包'],
      composition: { id: 'hero-frame', alignment: 'center' },
      layout_style: 'auto',
      content_blocks: [{
        type: 'text',
        title: '项目定位',
        content: 'Border Beam、Liquid Gooey、Thinking Orbs 独立成包。',
        source_refs: ['https://example.com/readme'],
        visual: { emphasis: 'hero', icon: 'rocket' },
        content_runs: [{ text: 'Border Beam', role: 'metric' }],
        items: [],
      }],
    }],
  });
  assert.deepEqual(Object.keys(plan), ['schemaVersion', 'topic', 'channel_mode', 'requiredPageCount', 'pages']);
  assert.equal(plan.requiredPageCount, 1);
  assert.equal(plan.pages[0].page, 1);
  assert.equal('visual' in plan.pages[0].content_blocks[0], false);
  assert.equal('composition' in plan.pages[0], false);
  assert.equal('layout_style' in plan.pages[0], false);
  assert.equal('content_runs' in plan.pages[0].content_blocks[0], false);
  assert.equal('items' in plan.pages[0].content_blocks[0], false);
  assert.equal('mustInclude' in plan.pages[0], false);
});

test('AI 请求不暴露内部来源标识', () => {
  const request = buildAiRenderRequest({
    topic: '测试事件',
    contentType: 'event',
    requiredPageCount: 1,
    storyboard: [{
      page: 1,
      content_blocks: [{ type: 'metric', text: '800 亿', source_refs: ['hotspot:20881'], fact_ids: ['fact-1'] }],
      evidence: [{ text: '公开资料', evidence_refs: ['evidence-1'], source_urls: ['https://example.com/source'] }],
      visual: { emphasis: '800 亿', source_refs: ['hotspot:20881'] },
    }],
    theme: { id: 'ice-blue' },
  });
  assert.deepEqual(Object.keys(request), ['workspace', 'channelMode', 'requiredPageCount']);
  assert.equal('storyboard' in request, false);
  assert.equal(request.workspace.files.includes('card-plan.json'), true);
});

test('AI 视觉截图门禁校验两位数页面文件、数量和空文件', () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-card-ai-screenshot-gate-'));
  const first = path.join(workdir, 'page-01.png');
  const second = path.join(workdir, 'page-02.png');
  const image = new PNG({width:1125,height:2001});
  image.data.fill(255);
  fs.writeFileSync(first, PNG.sync.write(image));
  assert.match(validateAiVisualScreenshotSet([first],1).issues.join(),/纯色/);
  image.data[0] = 0;
  fs.writeFileSync(first, PNG.sync.write(image));
  fs.copyFileSync(first,second);
  assert.match(validateAiVisualScreenshotSet([first,second],2).issues.join(),/重复/);
  fs.writeFileSync(second,'invalid');
  assert.match(validateAiVisualScreenshotSet([first,second],2).issues.join(),/解码/);
  fs.writeFileSync(second,PNG.sync.write(new PNG({width:10,height:10})));
  assert.match(validateAiVisualScreenshotSet([first,second],2).issues.join(),/尺寸/);
  image.data[4] = 0;
  fs.writeFileSync(second, PNG.sync.write(image));
  assert.equal(validateAiVisualScreenshotSet([first, second], 2).valid, true);
  assert.match(validateAiVisualScreenshotSet([first], 2).issues.join('；'), /截图数量不一致|缺少 page-02\.png/);
  fs.writeFileSync(second, '', 'utf8');
  assert.match(validateAiVisualScreenshotSet([first, second], 2).issues.join('；'), /page-02\.png 文件为空/);
  fs.rmSync(workdir, { recursive: true, force: true });
});

test('AI 视觉生成必须与锁定故事板页数完全一致', () => {
  assert.deepEqual(aiVisualPageCountPolicy(5), {
    expectedPageCount: 5,
    pageCountTolerance: 0,
    minPageCount: 5,
    maxPageCount: 5,
  });
  assert.equal(validateAiVisualGenerationCompletion({
    agent: { type: 'final', documentFinished: true },
    generatedPageCount: 5,
    requiredPageCount: 5,
  }).valid, true);

  const underCount = validateAiVisualGenerationCompletion({
    agent: { type: 'final', documentFinished: true },
    generatedPageCount: 4,
    requiredPageCount: 5,
  });
  assert.equal(underCount.valid, false);
  assert.match(underCount.issues.join('；'), /超出可接受范围/);

  const outOfRange = validateAiVisualGenerationCompletion({
    agent: { type: 'final', documentFinished: true },
    generatedPageCount: 6,
    requiredPageCount: 5,
  });
  assert.equal(outOfRange.valid, false);
  assert.match(outOfRange.issues.join('；'), /超出可接受范围/);

  const incomplete = validateAiVisualGenerationCompletion({
    agent: { type: 'limit', documentFinished: false },
    generatedPageCount: 0,
    requiredPageCount: 5,
  });
  assert.equal(incomplete.valid, false);
  assert.match(incomplete.issues.join('；'), /Agent 未正常完成|文档未成功 finish|超出可接受范围/);
});

test('AI 视觉重新生成使用新的文档写入会话 ID', () => {
  const first = createAiVisualDocumentWriteSessionId('batch-1', 'candidate-1');
  const second = createAiVisualDocumentWriteSessionId('batch-1', 'candidate-1');
  assert.notEqual(first, second);
  assert.match(first, /^ai-visual-batch-1-candidate-1-[A-Za-z0-9]{16}$/);
  assert.ok(first.length <= 120);
});

test('AI 视觉生成链路不再包含结构门禁、布局审计、修复和内容审计阶段', async () => {
  const { SOCIAL_CARD_AI_VISUAL_STAGE_CONTRACT } = await import('../server/features/social-cards/application/social-card-ai-visual-pipeline.mjs');
  assert.deepEqual(
    SOCIAL_CARD_AI_VISUAL_STAGE_CONTRACT.map((stage) => stage.id),
    ['inputs', 'copy', 'generation', 'screenshots', 'delivery-gate'],
  );
  assert.doesNotMatch(fs.readFileSync(path.resolve('server/features/social-cards/application/social-card-beautify.mjs'), 'utf8'), /runSocialCardAiVisualRepairAgent|ai-visual-content-audit|ai-beautified-generation-gate/);
});
