import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { writeArticleImagePlan } from '../server/features/articles/application/image-workflow.mjs';
import crypto from 'node:crypto';
import { skipBrowser } from './helpers/tiers.mjs';
import os from 'node:os';
import path from 'node:path';
import { markdownToHtml, runTypesetPipeline, TYPESET_STAGE_CONTRACT, enforceWechatFlowLayout, extractHtmlModelOutput, htmlPreservesStructure, htmlHasMalformedAttributes, htmlDraftIsWellFormed } from '../server/features/articles/application/typeset-pipeline.mjs';
import { loadSkillBundle } from '../server/platform/llm/skill-runtime.mjs';

test('项目排版总技能声明与执行器使用相同的六阶段契约', () => {
  const bundle = loadSkillBundle({ workspaceRoot:process.cwd(), skillName:'wechat-article-typeset' });
  assert.equal(bundle.fallback, false);
  assert.deepEqual(TYPESET_STAGE_CONTRACT.map((item) => item.id), ['rendered','design','images','draft','normalized','gate']);
  for (const { id, skill } of TYPESET_STAGE_CONTRACT) {
    assert.match(bundle.prompt, new RegExp(`\\b${id}\\b`));
    assert.match(bundle.prompt, new RegExp(skill));
  }
  assert.doesNotMatch(bundle.prompt, /wechat-preview-url|wechat-html-to-preview/i);
  assert.match(bundle.prompt, /article\.ai\.html/);
});

test('公众号 Markdown 转换保留结构并应用设计 token', () => {
  const html = markdownToHtml(`# 标题

## 判断

正文有**重点**和[来源](https://example.com)。

> 边界提示

- 第一项
- 第二项`, { accentColor:'#123456', textColor:'#202020', mutedColor:'#666666' });
  assert.match(html, /<h1 style="[^"]*">标题<\/h1>/);
  assert.match(html, /<h2 style="[^"]*">判断<\/h2>/);
  assert.match(html, /<span leaf=""><span textstyle="" style="font-weight: bold;color:#123456">重点<\/span><\/span>/);
  assert.match(html, /<a href="https:\/\/example\.com" style="[^"]*#123456[^"]*">来源<\/a>/);
  assert.match(html, /<section style="[^"]*">边界提示<\/section>/);
  assert.match(html, /<ul style="[^"]*"><li style="[^"]*">第一项<\/li><li style="[^"]*">第二项<\/li><\/ul>/);
  assert.match(html, /#123456/);
  assert.doesNotMatch(html, /<script\b/i);
});

test('公众号 Markdown 转换支持脚注：引用上标 + 文末来源区', () => {
  const html = markdownToHtml('# 标题\n\n正文有出处[^1]和另一处[^2]。\n\n结尾。\n\n[^1]: 来源一，2025-07-25。\n[^2]: 来源二。\n');
  assert.match(html, /出处<sup style="color:#C4473A[^"]*">\[1\]<\/sup>/);
  assert.match(html, /<sup style="color:#C4473A[^"]*">\[2\]<\/sup>/);
  assert.doesNotMatch(html, /\[\^1\]/);
  assert.doesNotMatch(html, /\[\^2\]:/);
  assert.match(html, /<sup[^>]*>\[1\]<\/sup> 来源一，2025-07-25。<\/p>/);
  assert.match(html, /<sup[^>]*>\[2\]<\/sup> 来源二。<\/p>/);
  // 来源区在正文之后
  assert.ok(html.indexOf('结尾。') < html.indexOf('来源一'));
});

test('列表项加粗前缀与正文用 font-weight:normal 断开（SPEC §5.7）', () => {
  const html = markdownToHtml('- **成本控制机制**：设用量警报。\n- 普通项\n');
  assert.match(html, /<li style="[^"]*"><span leaf=""><span textstyle="" style="font-weight: bold;color:#C4473A">成本控制机制<\/span><\/span><span leaf=""><span textstyle="" style="font-weight: normal">：设用量警报。<\/span><\/span><\/li>/);
  assert.match(html, /<li style="[^"]*">普通项<\/li>/);
});

test('公众号 Markdown 转换支持标题与引用块', () => {
  const html = markdownToHtml('# 标题\n\n> 引述一句\n', { kicker: '橙序员' });
  assert.match(html, /<h1[^>]*>标题<\/h1>/);
  assert.match(html, /引述一句/);
  assert.doesNotMatch(html, /<blockquote\b/i);
  // 无 kicker 时不输出眉题
  assert.doesNotMatch(markdownToHtml('# 标题\n'), /kickerChip|橙序员/);
});

test('公众号 Markdown 转换直接输出内联样式，无 style 标签', () => {
  const html = markdownToHtml('# 标题\n\n正文 **重点** `code`。\n\n![图](https://example.com/a.png)\n');
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /<div\b/i);
  assert.match(html, /<article style="[^"]*font-size:16px[^"]*">/);
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="图" style="[^"]*max-width:100%[^"]*">/);
  // 门禁约束：流式标签不得出现固定像素宽高
  assert.doesNotMatch(html, /(?:width|height)\s*:\s*\d+px/i);
});

test('公众号 Markdown 转换支持排版技能的嵌套设计 tokens', () => {
  const html = markdownToHtml('## 标题\n\n正文 **重点**', {
    schema_version:1,
    colors:{ background:'#FFFFFF', text:'#112233', muted:'#445566', accent:'#AABBCC' },
    typography:{ body_px:16, line_height:1.75, h2_px:24 },
    spacing:{ section_px:28, paragraph_px:14 },
    image:{ radius_px:0, caption_px:13 },
  });
  assert.match(html, /#AABBCC/i);
  assert.match(html, /#112233/i);
  assert.match(html, /font-size:24px/);
  assert.match(html, /line-height:1\.75/);
});

test('规范化前强制根容器使用公众号流式布局', () => {
  const guarded = enforceWechatFlowLayout('<html><head><style>article{max-width:720px;margin:0 auto}</style></head><body><article>正文</article></body></html>');
  assert.match(guarded, /body>article,body>main\{width:auto!important;max-width:none!important;margin-left:0!important;margin-right:0!important\}/);
  assert.ok(guarded.indexOf('data-wechat-flow-guard') > guarded.indexOf('article{max-width:720px'));
});

test('模型 HTML 响应会剥离说明文字和 Markdown 围栏', () => {
  const html = extractHtmlModelOutput('以下是按 draft 阶段生成的初稿。\n```html\n<!doctype html><html><body><article>正文</article></body></html>\n```');
  assert.equal(html, '<!doctype html><html><body><article>正文</article></body></html>');
  assert.doesNotMatch(html, /以下是|```/);
});

function createTypesetFixture(t, markdown = '# 测试文章\n\n## 一个判断\n\n这是正文，包含**重点**。\n', typesetHtml = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'write-assistant-typeset-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const workdir = path.join(root, 'articles', '2026-07-19-c01');
  fs.mkdirSync(workdir, { recursive:true });
  fs.writeFileSync(path.join(workdir, '09-FINAL.md'), markdown, 'utf8');
  const artifacts = [];
  const modelRequests = [];
  const store = {
    getCandidate: () => ({ id:1, batch_id:'batch-1', candidate_id:'C01' }),
    getBatch: () => ({ id:'batch-1', batch_date:'2026-07-19' }),
    getDocument: (batchId, candidateId, kind) => kind === 'final' ? { id: 1, batch_id: 'batch-1', candidate_row_id: 1, kind: 'final', title: '测试文章',
      content: markdown, file_path: path.join(workdir, '09-FINAL.md'), status: 'finalized', review_state: 'passed',
      reviewed_content_hash: crypto.createHash('sha256').update(markdown, 'utf8').digest('hex') } : null,
    upsertArtifact: (item) => artifacts.push(item), updateBatch: () => {}, updateModelCall: () => {},
  };
  const gateway = {
    resolve: () => ({ provider:{ maxOutputTokens:4096 } }),
    complete: async (request) => {
      modelRequests.push(request);
      return request.purpose === 'magazine-design'
        ? ({ content:JSON.stringify({ schemeMarkdown:'# 设计方案', tokens:{ schema_version:1, colors:{ background:'#FFFFFF', accent:'#C4473A', text:'#202522', muted:'#6C736E' }, typography:{ body_px:16, line_height:1.8, h2_px:22 }, spacing:{ section_px:30, paragraph_px:16 }, image:{ radius_px:0, caption_px:13 } } }), finishReason:'stop', callId:1 })
        : ({ content:typesetHtml || '<!doctype html><html><head><style>article{width:720px;max-width:720px;margin:0 auto}</style></head><body><article><h1>测试文章</h1><h2>一个判断</h2><p>这是正文，包含<strong>重点</strong>。</p></article></body></html>', finishReason:'stop', callId:2 });
    },
  };
  return { root, artifacts, modelRequests, store, gateway };
}

test('排版读取独立配图规划并保留终稿审核内容', async t => {
  const { root, store, gateway } = createTypesetFixture(t);
  const finalPath = store.getDocument('batch-1',1,'final').file_path;
  const source = fs.readFileSync(finalPath,'utf8');
  writeArticleImagePlan(path.dirname(finalPath),source,source+'\n\n配图规划附注。\n');
  const result = await runTypesetPipeline({gateway,store,batchId:'batch-1',candidateId:1,provider:'fake',
    workspaceRoot:root,skillsWorkspaceRoot:process.cwd(),draftMode:'deterministic',imageDeliveryMode:'local'});
  assert.match(fs.readFileSync(result.finalHtml,'utf8'),/配图规划附注/);
  assert.equal(fs.readFileSync(finalPath,'utf8'),source);
  assert.equal(fs.readFileSync(path.join(path.dirname(finalPath),'09-FINAL.images.md'),'utf8'),source+'\n\n配图规划附注。\n');
});

test('确定性回退按本篇设计 Tokens 排版，并跳过浏览器内联化', async (t) => {
  const { root, artifacts, modelRequests, store, gateway } = createTypesetFixture(t);
  const result = await runTypesetPipeline({ gateway, store, batchId:'batch-1', candidateId:1, provider:'fake', workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), draftMode:'deterministic' });
  const html = fs.readFileSync(result.finalHtml, 'utf8');
  assert.doesNotMatch(html, /<div\b/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.match(html, /<h1 style="[^"]*">测试文章<\/h1>/);
  assert.match(html, /<article style="[^"]*font-size:16px[^"]*">/);
  assert.ok(artifacts.some((item) => item.name === 'article.ai.draft.html'));
  assert.ok(artifacts.some((item) => item.name === 'article.ai.html'));
  const manifest = JSON.parse(fs.readFileSync(result.skillManifest, 'utf8'));
  const executions = JSON.parse(fs.readFileSync(result.stageExecutions, 'utf8'));
  assert.equal(manifest['magazine-design-advisor'].fallback, false);
  assert.ok(manifest['magazine-design-advisor'].hash);
  assert.deepEqual(executions.map((item) => item.stage), ['rendered','design','images','draft','normalized','gate']);
  assert.deepEqual(executions.map((item) => item.skill), TYPESET_STAGE_CONTRACT.map((item) => item.skill));
  assert.match(executions.find((item) => item.stage === 'draft').detail, /确定性渲染/);
  assert.ok(fs.existsSync(path.join(result.workdir, '09-FINAL.design-scheme.md')));
  assert.match(executions.find((item) => item.stage === 'normalized').detail, /跳过浏览器内联化/);
  // 确定性主路径只调用一次模型（design tokens），不再请求 typeset-html
  assert.deepEqual(modelRequests.map((item) => item.purpose), ['magazine-design']);
  assert.match(modelRequests[0].messages[0].content, /## SKILL: wechat-article-typeset/);
  assert.match(modelRequests[0].messages[0].content, /## SKILL: magazine-design-advisor/);
});

test('批次级早报无需候选ID即可进入公众号排版', async (t) => {
  const { root, artifacts, store, gateway } = createTypesetFixture(t);
  const dailyDir=path.join(root,'articles','batch-1','daily');
  fs.mkdirSync(dailyDir,{recursive:true});
  const dailyContent='# 今日早报\n\n## 主线\n\n这是批次早报正文。';
  fs.writeFileSync(path.join(dailyDir,'03-FINAL.md'),dailyContent,'utf8');
  const articleDocument = store.getDocument;
  store.getDocument = (batchId, candidateId, kind) => kind === 'daily-final'
    ? { id: 2, batch_id: 'batch-1', candidate_row_id: null, kind: 'daily-final', title: '今日早报', content: dailyContent,
      file_path: path.join(dailyDir, '03-FINAL.md'), status: 'finalized', review_state: 'passed',
      reviewed_content_hash: crypto.createHash('sha256').update(dailyContent, 'utf8').digest('hex') }
    : articleDocument(batchId, candidateId, kind);
  store.getCandidate=()=>null;
  const result=await runTypesetPipeline({gateway,store,batchId:'batch-1',candidateId:null,documentKind:'daily-final',provider:'fake',workspaceRoot:root,skillsWorkspaceRoot:process.cwd()});
  assert.match(result.workdir,/daily$/);
  assert.ok(fs.existsSync(result.finalHtml));
  assert.ok(artifacts.some((item)=>item.name==='article.ai.html'));
});

test('draftMode llm 保留模型初稿路径并走浏览器内联化', async (t) => {
  if (skipBrowser(t)) return;
  const { root, artifacts, modelRequests, store, gateway } = createTypesetFixture(t);
  const result = await runTypesetPipeline({ gateway, store, batchId:'batch-1', candidateId:1, provider:'fake', workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), draftMode:'llm' });
  const html = fs.readFileSync(result.finalHtml, 'utf8');
  assert.doesNotMatch(html, /<div\b/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.match(html, /<h1[^>]*>测试文章<\/h1>/);
  assert.ok(artifacts.some((item) => item.name === 'article.ai.html'));
  const executions = JSON.parse(fs.readFileSync(result.stageExecutions, 'utf8'));
  assert.deepEqual(executions.map((item) => item.stage), ['rendered','design','images','draft','normalized','gate']);
  assert.deepEqual(modelRequests.map((item) => item.purpose), ['magazine-design', 'typeset-html']);
  assert.match(modelRequests.find((item) => item.purpose === 'typeset-html').messages[0].content, /## SKILL: wechat-md-to-draft/);
});

test('排版页选择的模型写入本次快照并覆盖阶段路由的设计阶段', async (t) => {
  const { root, store, gateway } = createTypesetFixture(t);
  gateway.config = { defaultProvider:'fake', providers:{
    fake:{ model:'fake-model' }, fast:{ model:'fast-model' }, alt:{ model:'alt-model' },
  } };
  gateway.stageModelConfig = () => ({ typeset:'deterministic', 'typeset.design':'fast', 'typeset.html-llm':'fast' });
  let saved = null;
  store.saveGenerationSnapshot = ({ snapshot }) => { saved = snapshot; return { id:77 }; };
  await runTypesetPipeline({ gateway, store, batchId:'batch-1', candidateId:1, provider:'alt',
    workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), draftMode:'deterministic' });
  assert.equal(saved.modelProvider, 'alt');
  assert.equal(saved.stageModels['typeset.design'], 'alt');
  assert.deepEqual(saved.stageModelsResolved['typeset.design'], { provider:'alt', model:'alt-model', disabled:false });
  assert.equal(saved.stageModels['typeset.html-llm'], 'fast', '未使用模型初稿时保留原阶段路由');
});

test('排版页选择的模型覆盖 HTML 初稿阶段的模型路由', async (t) => {
  if (skipBrowser(t)) return;
  const { root, store, gateway } = createTypesetFixture(t);
  gateway.config = { defaultProvider:'fake', providers:{
    fake:{ model:'fake-model' }, fast:{ model:'fast-model' }, alt:{ model:'alt-model' },
  } };
  gateway.stageModelConfig = () => ({ typeset:'deterministic', 'typeset.design':'fast', 'typeset.html-llm':'fast' });
  let saved = null;
  store.saveGenerationSnapshot = ({ snapshot }) => { saved = snapshot; return { id:78 }; };
  await runTypesetPipeline({ gateway, store, batchId:'batch-1', candidateId:1, provider:'alt',
    workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), draftMode:'llm' });
  assert.equal(saved.stageModels['typeset.design'], 'alt');
  assert.equal(saved.stageModels['typeset.html-llm'], 'alt');
  assert.deepEqual(saved.stageModelsResolved['typeset.html-llm'], { provider:'alt', model:'alt-model', disabled:false });
});

test('排版初稿门禁识别中文弯引号属性，不误伤正文中文引号', () => {
  const malformed = '<img src=“https://img.example/a.png” alt=“展示“模型优先”关系” style=“width:100%”>';
  assert.equal(htmlHasMalformedAttributes(malformed), true);
  assert.equal(htmlDraftIsWellFormed(malformed), false);
  assert.equal(htmlHasMalformedAttributes('<img src="https://img.example/a.png" alt="展示“模型优先”关系" style="width:100%">'), false, '合法属性内的中文引号必须保留');
  assert.equal(htmlHasMalformedAttributes('<p>正文里的 x=“y” 与“模型优先”都只是文字。</p>'), false, '正文里的等号+中文引号不是属性');
  assert.equal(htmlHasMalformedAttributes('<a href=“https://example.com/a”>来源</a>'), true);
  assert.equal(htmlDraftIsWellFormed('<a href="https://example.com/a">来源</a>'), true);
});

test('AI 排版初稿使用弯引号属性时回退确定性渲染，链接与图片地址保持 ASCII 引号', async (t) => {
  if (skipBrowser(t)) return;
  const markdown = '# 测试文章\n\n## 一个判断\n\n这是正文，包含**重点**。\n\n[来源](https://example.com/source)\n';
  const badHtml = '<!doctype html><html><head><style>article{width:720px;margin:0 auto}</style></head><body><article><h1>测试文章</h1><h2>一个判断</h2><p>这是正文，包含<strong>重点</strong>。</p><a href=“https://example.com/source”>来源</a></article></body></html>';
  const { root, artifacts, store, gateway } = createTypesetFixture(t, markdown, badHtml);
  const result = await runTypesetPipeline({ gateway, store, batchId:'batch-1', candidateId:1, provider:'fake', workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), draftMode:'llm' });
  const draft = fs.readFileSync(path.join(result.workdir, 'article.ai.draft.html'), 'utf8');
  assert.match(draft, /<a[^>]*href="https:\/\/example\.com\/source"/, '确定性初稿的链接必须使用 ASCII 属性引号');
  assert.doesNotMatch(draft, /href=“|src=“/, '初稿不能保留弯引号定界的属性');
  const executions = JSON.parse(fs.readFileSync(result.stageExecutions, 'utf8'));
  assert.match(executions.find((item) => item.stage === 'draft').detail, /非法属性引号/);
  const html = fs.readFileSync(result.finalHtml, 'utf8');
  assert.match(html, /href="https:\/\/example\.com\/source"/);
  assert.ok(artifacts.some((item) => item.name === 'article.ai.html'));
});

test('Mermaid 转图后必须上传 CDN 才能继续排版', { timeout: 180000 }, async (t) => {
  const { root, artifacts, store, gateway } = createTypesetFixture(t,
    '# 测试文章\n\n## 流程\n\n```mermaid\ngraph TD\n  A[采集] --> B[成稿]\n```\n\n正文。\n');
  await assert.rejects(
    runTypesetPipeline({ gateway, store, batchId:'batch-1', candidateId:1, provider:'fake', workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), autoUploadGeneratedImages:false }),
    /生成图:mermaid-1/,
  );
  assert.ok(artifacts.some((item) => item.name === '09-FINAL.mermaid.md'));
  const workdir = path.join(root, 'articles', '2026-07-19-c01');
  assert.ok(fs.statSync(path.join(workdir, 'images', 'mermaid-1.png')).size > 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(workdir, 'image-assets.json'), 'utf8'));
  assert.equal(manifest.items['生成图:mermaid-1'].localPath, path.join(workdir, 'images', 'mermaid-1.png'));
});

test('仅本地排版不上传 Mermaid 图片并在 HTML 中输出占位符', { timeout: 180000 }, async (t) => {
  const { root, artifacts, store, gateway } = createTypesetFixture(t,
    '# 测试文章\n\n## 流程\n\n```mermaid\ngraph TD\n  A[采集] --> B[成稿]\n```\n\n正文。\n');
  const result = await runTypesetPipeline({
    gateway, store, batchId:'batch-1', candidateId:1, provider:'fake', workspaceRoot:root,
    skillsWorkspaceRoot:process.cwd(), imageDeliveryMode:'local',
    uploadImageToCdnFn: async () => { throw new Error('仅本地模式不应上传图片'); },
  });
  const html = fs.readFileSync(result.finalHtml, 'utf8');
  assert.match(html, /data-image-placeholder="生成图:mermaid-1"/);
  assert.doesNotMatch(html, /images[\\/]mermaid-1\.png/);
  assert.ok(artifacts.some((item) => item.name === 'article.ai.html'));
});

test('CDN 配置模式在排版阶段自动上传本地人工图片并写回 CDN 地址', async (t) => {
  const markdown = '# 测试文章\n\n正文。\n\n<!-- IMG:资料:01 | 内容:产品截图 | 建议位置:“正文。”段后 | 比例:16:9 | 出处:官方 | 版权:已确认 -->\n';
  const { root, store, gateway } = createTypesetFixture(t, markdown);
  const workdir = path.join(root, 'articles', '2026-07-19-c01');
  const localPath = path.join(workdir, 'images', '资料-01.png');
  fs.mkdirSync(path.dirname(localPath), { recursive:true });
  fs.writeFileSync(localPath, 'fake-png');
  fs.writeFileSync(path.join(workdir, 'image-assets.json'), JSON.stringify({ version:1, items:{
    '资料:01': { id:'资料:01', localPath, type:'资料', content:'产品截图' },
  } }), 'utf8');
  const uploads = [];
  const result = await runTypesetPipeline({
    gateway, store, batchId:'batch-1', candidateId:1, provider:'fake', workspaceRoot:root,
    skillsWorkspaceRoot:process.cwd(), imageDeliveryMode:'cdn',
    uploadImageToCdnFn: async (workdirPath, id) => {
      uploads.push(id);
      const manifestPath = path.join(workdirPath, 'image-assets.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      manifest.items[id].url = 'https://cdn.example.test/zi-liao-01.png';
      fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    },
  });
  const html = fs.readFileSync(result.finalHtml, 'utf8');
  assert.deepEqual(uploads, ['资料:01']);
  assert.match(html, /https:\/\/cdn\.example\.test\/zi-liao-01\.png/);
  assert.doesNotMatch(html, /data-image-placeholder="资料:01"/);
});

test('仅本地图片占位符可进入公众号 HTML 且保留图片结构', () => {
  const markdown = '# 标题\n\n正文。\n\n![图片占位 · 来源:01：官方截图](image-placeholder:%E6%9D%A5%E6%BA%90%3A01)';
  const html = markdownToHtml(markdown);
  assert.match(html, /data-image-placeholder="来源:01"/);
  assert.match(html, /图片占位 · 来源:01：官方截图/);
  assert.doesNotMatch(html, /<img\b[^>]*src="#"/i);
  assert.equal(htmlPreservesStructure(markdown, html), true);
});

test('统计卡在排版阶段自动生成，不需要工作台逐张点击', async (t) => {
  const markdown = '# 测试文章\n\n正文。\n\n<!-- IMG:资料:01 | 内容:四周统计 | 建议位置:“正文。”段后 | 比例:16:9 | 出处:工作台自动生成 | 版权:无需授权 -->\n<!-- IMG-DATA:资料:01 {"kind":"datacard","title":"四周统计","items":[{"label":"周期","value":"4 周"},{"label":"任务","value":"86 项"}]} -->\n';
  const { root, store, gateway } = createTypesetFixture(t, markdown);
  const {selectDesign} = await import('../server/features/articles/application/infographic-design.mjs');
  const {parseImagePlaceholders} = await import('../server/features/articles/application/image-workflow.mjs');
  const design = selectDesign(parseImagePlaceholders(markdown)[0].generate,{layout:'versus'});
  const manifestPath = path.join(root,'articles','2026-07-19-c01','image-assets.json');
  fs.writeFileSync(manifestPath,JSON.stringify({version:1,items:{'资料:01':{generation:{design}}}}));
  const calls = [];
  await assert.rejects(
    runTypesetPipeline({
      gateway, store, batchId:'batch-1', candidateId:1, provider:'fake',
      workspaceRoot:root, skillsWorkspaceRoot:process.cwd(), autoUploadGeneratedImages:false,
      generateArticleImageFn: async ({ workdir, slotId, generate, tokens, design: saved }) => {
        assert.deepEqual(saved,design);
        calls.push({ slotId, kind:generate.kind, colors:tokens.colors });
        const localPath = path.join(workdir, 'images', '资料-01.png');
        fs.mkdirSync(path.dirname(localPath), { recursive:true });
        fs.writeFileSync(localPath, 'fake-png');
        return { localPath, design:selectDesign(generate,saved) };
      },
    }),
    /配图尚未就绪：资料:01/,
  );
  assert.deepEqual(calls, [{ slotId:'资料:01', kind:'datacard', colors:{
    background:'#FFFFFF', surface:'#FFFFFF', text:'#202522', muted:'#6C736E',
    accent:'#C4473A', accentSecondary:'#C4473A', line:'#6C736E', inverseText:'#FFFFFF',
    codeBackground:'#FFFFFF',
  } }]);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'articles', '2026-07-19-c01', 'image-assets.json'), 'utf8'));
  assert.deepEqual(manifest.items['资料:01'].generation.design,design);
  assert.equal(manifest.items['资料:01'].generated, true);
  assert.equal(manifest.items['资料:01'].source, '排版阶段确定性生成（正文数据）');
});
test('Markdown converter renders fenced code blocks and GFM tables', () => {
  const html = markdownToHtml(`# Example

\`\`\`powershell
Copy-Item "a.md" "b.md"
Write-Output "<done>"
\`\`\`

| Problem | Check |
| --- | --- |
| **Cannot start** | Run \`npm test\` |
| Pipe | A \\| B |
`);
  assert.match(html, /<pre style="[^"]*overflow-x:auto[^"]*"><code data-language="powershell" style="[^"]*">Copy-Item/);
  assert.match(html, /Write-Output &quot;&lt;done&gt;&quot;<\/code><\/pre>/);
  assert.doesNotMatch(html, /```powershell/);
  assert.match(html, /<table style="[^"]*border-collapse:collapse[^"]*"><thead><tr><th[^>]*>Problem<\/th><th[^>]*>Check<\/th><\/tr><\/thead><tbody>/);
  assert.match(html, /<td[^>]*><span leaf=""><span textstyle="" style="font-weight: bold;[^"]*">Cannot start<\/span><\/span><\/td>/);
  assert.match(html, /<code style="[^"]*">npm test<\/code>/);
  assert.match(html, /<td[^>]*>A \| B<\/td>/);
});

test('full typeset pipeline preserves fenced code blocks and tables', async (t) => {
  const markdown = `# Example

\`\`\`js
const answer = 42;
\`\`\`

| Key | Value |
| --- | --- |
| answer | \`42\` |
`;
  const { root, store, gateway } = createTypesetFixture(t, markdown);
  const result = await runTypesetPipeline({
    gateway, store, batchId:'batch-1', candidateId:1, provider:'fake',
    workspaceRoot:root, skillsWorkspaceRoot:process.cwd(),
  });
  const html = fs.readFileSync(result.finalHtml, 'utf8');
  assert.match(html, /<pre\b[^>]*><code\b[^>]*data-language="js"/);
  assert.match(html, /const answer = 42;/);
  assert.match(html, /<table\b[^>]*><thead[^>]*><tr[^>]*><th[^>]*>Key<\/th><th[^>]*>Value<\/th>/);
  assert.match(html, /<tbody[^>]*><tr[^>]*><td[^>]*>answer<\/td><td[^>]*><code[^>]*>42<\/code><\/td><\/tr><\/tbody>/);
});

test('结构保真检查对含 HTML 特殊字符（引号）的标题不误判', () => {
  const markdown = '# 引言\n\n## 政策变轨：美国对华AI政策"硬封锁、软豁免"双轨并进\n\n正文段落。\n\n## 结尾\n\n[来源](https://example.com)\n';
  const html = markdownToHtml(markdown, {});
  assert.match(html, /政策变轨/);
  assert.equal(htmlPreservesStructure(markdown, html), true, '含引号标题渲染后转义，仍应判定结构保留');
});

test('排版复用前置视觉方案，按新主题重绘已有机制图并保留来源，再次排版跳过同版图片', async t => {
  const { ensureArticleDesign } = await import('../server/features/articles/application/article-design.mjs');
  const { imageVersion } = await import('../server/features/articles/application/article-image-generator.mjs');
  const markdown = '# 测试文章\n\n正文。\n\n<!-- IMG:资料:01 | 内容:机制 | 建议位置:“正文。”段后 | 比例:16:9 | 出处:工作台自动生成 | 版权:无需授权 -->\n';
  const {root,store,gateway,modelRequests}=createTypesetFixture(t,markdown);
  const workdir=path.join(root,'articles','2026-07-19-c01');
  await ensureArticleDesign({workdir,markdown,gateway,store,workspaceRoot:process.cwd(),provider:'fake'});
  const localPath=path.join(workdir,'diagram.png');
  fs.writeFileSync(localPath,'previous');
  const manifest=path.join(workdir,'image-assets.json');
  const spec={kind:'diagram',nodes:[{id:'a'},{id:'b'}],edges:[{from:'a',to:'b'}]};
  fs.writeFileSync(manifest,JSON.stringify({version:1,items:{'资料:01':{localPath,generated:true,source:'原始出处',generation:{mode:'diagram',spec}}}}));
  let draws=0;
  const run=()=>runTypesetPipeline({gateway,store,batchId:'batch-1',candidateId:1,provider:'fake',
    workspaceRoot:root,skillsWorkspaceRoot:process.cwd(),draftMode:'deterministic',imageDeliveryMode:'local',
    generateArticleImageFn:async ({generate,tokens,ratio})=>{
      draws++;
      assert.deepEqual(generate,spec);
      const design={layout:'flow'};
      return {localPath,design,imageVersion:imageVersion(generate,ratio,tokens,design)};
    }});
  await run();
  await run();
  assert.equal(draws,1);
  assert.equal(modelRequests.length,1);
  assert.equal(JSON.parse(fs.readFileSync(manifest)).items['资料:01'].source,'原始出处');
});
