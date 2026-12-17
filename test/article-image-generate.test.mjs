import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyImagePlan, parseImagePlaceholders } from '../server/features/articles/application/image-workflow.mjs';
import { buildGenerateImageHtml, generateArticleImage } from '../server/features/articles/application/article-image-generator.mjs';

const base = '第一段话在这里结束。\n\n第二段。';
const timeline = { kind:'timeline', title:'发布节奏', items:[{ label:'3 月', value:'v1 发布' }, { label:'6 月', value:'v2 发布' }] };

test('generatable placements persist IMG-DATA and parse back', () => {
  const out = applyImagePlan(base, [{ type:'资料', content:'发布节奏时间线', afterExact:'第一段话在这里结束。', ratio:'16:9', generate:timeline }]);
  assert.ok(out.includes('<!-- IMG-DATA:资料:01 '));
  const [item] = parseImagePlaceholders(out);
  assert.equal(item.generate.kind, 'timeline');
  assert.equal(item.generate.items.length, 2);
});

test('invalid generate data is rejected and falls back to manual supply', () => {
  const cases = [
    { kind:'evil', items:[{ label:'a', value:'b' }, { label:'c', value:'d' }] },
    { kind:'timeline', items:[{ label:'only', value:'one' }] },
    { kind:'timeline', items:[{ label:'a-->x', value:'b' }, { label:'c', value:'d' }] },
  ];
  for (const generate of cases) {
    const out = applyImagePlan(base, [{ type:'资料', content:'x', afterExact:'第二段。', generate }]);
    assert.ok(!out.includes('IMG-DATA'), JSON.stringify(generate));
  }
});

test('generated html escapes content and honors ratio sizes', () => {
  const { html, width, height } = buildGenerateImageHtml({ kind:'datacard', title:'<script>alert(1)</script>', items:[{ label:'a', value:'<b>1</b>' }, { label:'c', value:'2' }] }, '4:3');
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<b>1</b>'));
  assert.equal(width, 750);
  assert.equal(height, 562);
  assert.throws(() => buildGenerateImageHtml({ kind:'unknown', items:[] }), /未知的可生成图片类型/);
});

test('generated structured images use article tokens and adapt card layout to item count', () => {
  const { html } = buildGenerateImageHtml({ kind:'datacard', title:'指标', items:[
    { label:'核心', value:'42%' }, { label:'增长', value:'18%' }, { label:'覆盖', value:'9' },
  ] }, '16:9', { colors:{ background:'#101820', surface:'#1B2733', text:'#FFFFFF', muted:'#A7B4C2', accent:'#FF7A59', line:'#3D5368', inverseText:'#101820' }, shape:{ radiusPx:4, borderWidthPx:2, shadow:'none' }, typography:{ headingFamily:'sans' } });
  assert.match(html, /--bg:#101820/);
  assert.match(html, /class="stats metrics"/);
  assert.doesNotMatch(html, /stat-feature/);
  assert.match(html, /class="stat"/);
  assert.match(html, /--accent:#FF7A59/);
  assert.equal(html.match(/class="stat"/g).length, 3);
  assert.doesNotMatch(html, /d-card|d-value|d-label/);
});

test('structured image typography preserves the mono heading role', () => {
  const { html } = buildGenerateImageHtml({ kind:'datacard', title:'终端指标', items:[
    { label:'任务', value:'86' }, { label:'周期', value:'4 周' },
  ] }, '16:9', { typography:{ family:'sans', headingFamily:'mono' } });
  assert.match(html, /--heading-family:Consolas/);
  assert.match(html, /font-family:var\(--heading-family\)/);
});

test('short timelines use milestones', () => {
  const { html } = buildGenerateImageHtml({ kind:'timeline', title:'演进', items:[
    { label:'2024', value:'开始试点' }, { label:'2025', value:'规模化应用' },
  ] }, '16:9');
  assert.match(html, /class="timeline-block milestones"/);
  assert.match(html, /class="tl"/);
  assert.match(html, /class="tl-node"/g);
  assert.match(html, /class="tl-time"/g);
  assert.doesNotMatch(html, /class="t-(?:list|row|dot|label|value)"/);
});

test('dense timelines grow vertically', () => {
  const { html } = buildGenerateImageHtml({ kind:'timeline', title:'六周演进', items:[
    { label:'第1周', value:'一' }, { label:'第2周', value:'二' }, { label:'第3周', value:'三' },
    { label:'第4周', value:'四' }, { label:'第5周', value:'五' }, { label:'第6周', value:'六' },
  ] }, '16:9');
  assert.match(html, /class="timeline-block rail"/);
  assert.match(html, /第6周[\s\S]*六/);
});

test('结构化图片由排版期自动生成，工作台不再提供逐张生成按钮', () => {
  const routes = fs.readFileSync('server/platform/http/routes/media-routes.mjs', 'utf8');
  assert.ok(routes.includes('/generate$'));
  assert.ok(routes.includes('dailyImageGenerateMatch'));
  assert.match(routes, /daily\\\/images[\s\S]*dailyImageGenerateMatch/);
  assert.ok(routes.includes('generateArticleImage'));
  assert.ok(routes.includes('registerGeneratedSlotImage'));
  const preview = fs.readFileSync('public/src/views/preview.js', 'utf8');
  assert.match(preview, /排版自动生成/);
  assert.doesNotMatch(preview, /data-generate-image|generateImageAsset|data-generate-trigger/);
});

test('concurrent article image generation uses isolated screenshot directories', async () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'article-image-concurrency-'));
  const outputDirs = [];
  const renderHtmlPages = async ({ htmlFile, outputDir }) => {
    outputDirs.push(outputDir);
    const html = fs.readFileSync(htmlFile, 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const image = path.join(outputDir, 'page-01.png');
    fs.writeFileSync(image, html.includes('时间线 A') ? 'image-a' : 'image-b');
    return { success:true, data:{ images:[image] } };
  };
  try {
    const [first, second] = await Promise.all([
      generateArticleImage({ workdir, slotId:'资料:01', ratio:'16:9', renderHtmlPages,
        generate:{ kind:'timeline', title:'时间线 A', items:[{ label:'1', value:'A' }, { label:'2', value:'B' }] } }),
      generateArticleImage({ workdir, slotId:'资料:02', ratio:'16:9', renderHtmlPages,
        generate:{ kind:'timeline', title:'时间线 B', items:[{ label:'1', value:'C' }, { label:'2', value:'D' }] } }),
    ]);
    assert.notEqual(outputDirs[0], outputDirs[1]);
    assert.equal(fs.readFileSync(first.localPath, 'utf8'), 'image-a');
    assert.equal(fs.readFileSync(second.localPath, 'utf8'), 'image-b');
    assert.equal(fs.existsSync(first.htmlPath), true);
    const leftovers = fs.readdirSync(path.join(workdir, 'images')).filter((name) => name.startsWith('.generate-'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(workdir, { recursive:true, force:true });
  }
});

test('comparison preserves range endpoints and avoids mixed units', () => {
  const items = [{label:'甲',value:'500–800元/天'},{label:'乙',value:'1000元/天'}];
  const render = () => buildGenerateImageHtml({kind:'datacard',items}).html;
  assert.match(render(), /--lo:50%;--hi:80%/);
  items[1].value = '10人';
  assert.doesNotMatch(render(), /class="track"/);
});

test('outputs at different supplied levels share a fork and preserve evidence', () => {
  const nodes = ['a','b','c'].map((id,level) => ({id,label:id,level}));
  const edges = ['b','c'].map(to => ({from:'a',to,label:'<支持>'}));
  const {html} = buildGenerateImageHtml({kind:'diagram',nodes,edges,sourceNote:'<来源>'});
  assert.match(html,/stage fork" style="--cols:2/);
  assert.equal(html.match(/&lt;支持&gt;/g).length,2);
  assert.match(html,/&lt;来源&gt;/);
});

test('ER relations retain endpoint order, optional cardinality and keys', () => {
  const entities = [{id:'b',name:'订单'},{id:'a',name:'用户',attributes:[{name:'编号',key:'PK'}]}];
  const relationships = [{from:'a',to:'b',label:'创建',toCardinality:'zero_or_many'}];
  const {html} = buildGenerateImageHtml({kind:'erdiagram',entities,relationships});
  assert.match(html,/用户.*PK.*编号[\s\S]*创建.*0\.\.N[\s\S]*订单/s);
});
