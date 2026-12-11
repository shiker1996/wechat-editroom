import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyImagePlan, validateExternalImagePlan, parseImagePlaceholders, getImageWorkspace, saveLocalImage,
  saveImageMetadata, buildImagesMarkdown, registerGeneratedImageAssets, registerGeneratedSlotImage } from '../server/features/articles/application/image-workflow.mjs';

test('配图规划只插入结构化注释且不改写正文', () => {
  const markdown = '# 标题\n\n第一段说明事实。\n\n第二段给出判断。';
  const planned = applyImagePlan(markdown, [{ type:'资料', content:'官方数据截图', afterExact:'第一段说明事实。', ratio:'16:9', suggestedSource:'官方网站', copyrightAction:'待确认' }]);
  assert.match(planned, /<!-- IMG:资料:01 \| 内容:官方数据截图/);
  assert.match(planned, /IMAGE-SUPPLY-LIST/);
  assert.equal(planned.replace(/<!--[^]*?-->/g, '').replace(/\s+/g, ''), markdown.replace(/\s+/g, ''));
  assert.equal(parseImagePlaceholders(planned)[0].id, '资料:01');
});

test('结构化图片属于排版期自动生成，不计入人工配图阻断', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automatic-structured-images-'));
  try {
    const planned = applyImagePlan('# 标题\n\n正文。', [{
      type:'资料', content:'统计卡', afterExact:'正文。', ratio:'16:9',
      generate:{ kind:'datacard', title:'数据速览', items:[{ label:'完成', value:'4 周' }, { label:'任务', value:'86 项' }] },
    }]);
    fs.writeFileSync(path.join(root, '09-FINAL.md'), planned, 'utf8');
    const workspace = getImageWorkspace(root);
    assert.deepEqual(workspace.manualUnresolved, []);
    assert.deepEqual(workspace.generatedPending, ['资料:01']);
    assert.deepEqual(workspace.unresolved, ['资料:01']);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('自动生成图必须上传 CDN 后才进入排版副本', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generated-image-assets-'));
  try {
    fs.mkdirSync(path.join(root, 'images'));
    fs.writeFileSync(path.join(root, 'images', 'mermaid-1.png'), 'png');
    const markdown = '# 标题\n\n![mermaid-1](images/mermaid-1.png)\n';
    registerGeneratedImageAssets(root, 'Mermaid', ['images/mermaid-1.png']);
    const workspace = getImageWorkspace(root);
    assert.equal(workspace.items[0].status, 'local');
    assert.deepEqual(workspace.manualUnresolved, []);
    assert.deepEqual(workspace.generatedPending, ['生成图:mermaid-1']);
    assert.deepEqual(buildImagesMarkdown(root, markdown).unresolved, ['生成图:mermaid-1']);

    const manifestPath = path.join(root, 'image-assets.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.items['生成图:mermaid-1'].url = 'https://img.example.com/mermaid-1.png';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const ready = buildImagesMarkdown(root, markdown);
    assert.deepEqual(ready.unresolved, []);
    assert.match(ready.content, /https:\/\/img\.example\.com\/mermaid-1\.png/);
    assert.doesNotMatch(ready.content, /images\/mermaid-1\.png/);

    fs.writeFileSync(path.join(root, 'images', 'mermaid-1.png'), 'new-png');
    registerGeneratedImageAssets(root, 'Mermaid', ['images/mermaid-1.png']);
    const changed = getImageWorkspace(root).items[0];
    assert.equal(changed.status, 'local');
    assert.equal(changed.url, '');
    assert.equal(changed.uploadedAt, null);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('无必要图片时记录已规划状态但不制造占位', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'image-plan-none-'));
  try {
    const final = applyImagePlan('# 标题\n\n正文。', []);
    fs.writeFileSync(path.join(root, '09-FINAL.md'), final, 'utf8');
    const workspace = getImageWorkspace(root);
    assert.equal(workspace.planned, true);
    assert.equal(workspace.total, 0);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('本地图片保留原文件，取得 HTTPS 映射后才替换排版副本', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'image-assets-'));
  try {
    const final = applyImagePlan('# 标题\n\n正文需要截图。', [{ type:'来源', content:'官方页面截图', afterExact:'正文需要截图。', ratio:'4:3' }]);
    fs.writeFileSync(path.join(root, '09-FINAL.md'), final, 'utf8');
    saveLocalImage(root, '来源:01', { fileName:'source.png', mimeType:'image/png', base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jI9sAAAAASUVORK5CYII=', source:'官方网站', copyright:'待确认' });
    saveImageMetadata(root, '来源:01', { source:'官方网站', copyright:'官方媒体资料，可注明出处使用' });
    const local = getImageWorkspace(root);
    assert.equal(local.items[0].status, 'local');
    assert.equal(buildImagesMarkdown(root, final).unresolved[0], '来源:01');
    const manifestPath = path.join(root, 'image-assets.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.items['来源:01'].url = 'https://img.example.com/source.png';
    manifest.items['来源:01'].key = 'source.png';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    const resolved = buildImagesMarkdown(root, final);
    assert.deepEqual(resolved.unresolved, []);
    assert.match(resolved.content, /!\[官方页面截图\]\(https:\/\/img\.example\.com\/source\.png\)/);
    assert.doesNotMatch(resolved.content, /IMAGE-SUPPLY-LIST|<!-- IMG:/);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('仅本地排版将人工和自动图片替换为空图片占位符', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-only-image-assets-'));
  try {
    const final = applyImagePlan('# 标题\n\n正文需要截图。', [
      { type:'资料', content:'官方页面截图', afterExact:'正文需要截图。', ratio:'4:3' },
      { type:'参考', content:'统计卡', afterExact:'正文需要截图。', ratio:'16:9', generate:{ kind:'datacard', title:'数据速览', items:[{ label:'完成', value:'4 周' }, { label:'任务', value:'86 项' }] } },
    ]);
    fs.writeFileSync(path.join(root, '09-FINAL.md'), final, 'utf8');
    const local = buildImagesMarkdown(root, final, { imageDeliveryMode:'local' });
    assert.deepEqual(local.unresolved, []);
    assert.equal(local.localOnly, true);
    assert.equal(local.localPlaceholderCount, 2);
    assert.match(local.content, /image-placeholder:%E8%B5%84%E6%96%99%3A01/);
    assert.match(local.content, /image-placeholder:%E5%8F%82%E8%80%83%3A01/);
    assert.doesNotMatch(local.content, /IMG:|IMAGE-SUPPLY-LIST/);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('结构化图片重新生成时清空旧 CDN 地址', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'structured-image-regeneration-'));
  try {
    const planned = applyImagePlan('# 标题\n\n正文。', [{
      type:'资料', content:'统计卡', afterExact:'正文。', ratio:'16:9',
      generate:{ kind:'datacard', title:'数据速览', items:[{ label:'完成', value:'4 周' }, { label:'任务', value:'86 项' }] },
    }]);
    fs.writeFileSync(path.join(root, '09-FINAL.md'), planned, 'utf8');
    const manifestPath = path.join(root, 'image-assets.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ version:1, items:{ '资料:01': {
      url:'https://img.example.com/old.png', key:'old.png', uploadedAt:'yesterday',
    } } }), 'utf8');
    const localPath = path.join(root, 'images', '资料-01.png');
    fs.mkdirSync(path.dirname(localPath), { recursive:true });
    fs.writeFileSync(localPath, 'new-png');
    const updated = registerGeneratedSlotImage(root, '资料:01', localPath);
    assert.equal(updated.url, '');
    assert.equal(updated.key, '');
    assert.equal(updated.uploadedAt, null);
    assert.equal(updated.status, 'local');
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('Windows 拖入文件缺少 MIME 时可按扩展名识别图片', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dropped-image-assets-'));
  try {
    const final = applyImagePlan('# 标题\n\n正文需要截图。', [{ type:'来源', content:'本地截图', afterExact:'正文需要截图。' }]);
    fs.writeFileSync(path.join(root, '09-FINAL.md'), final, 'utf8');
    const saved = saveLocalImage(root, '来源:01', {
      fileName:'dragged.PNG', mimeType:'', base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jI9sAAAAASUVORK5CYII=',
    });
    assert.equal(saved.mimeType, 'image/png');
    assert.equal(saved.status, 'local');
    assert.deepEqual(getImageWorkspace(root).manualUnresolved, ['来源:01']);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

test('批次早报从 03-FINAL.md 读取人工配图占位', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-image-assets-'));
  try {
    const final = applyImagePlan('# 早报\n\n正文需要截图。', [{ type:'资料', content:'早报截图', afterExact:'正文需要截图。' }]);
    fs.writeFileSync(path.join(root, '03-FINAL.md'), final, 'utf8');
    const workspace = getImageWorkspace(root);
    assert.equal(workspace.items[0].id, '资料:01');
    assert.deepEqual(workspace.manualUnresolved, ['资料:01']);
  } finally { fs.rmSync(root, { recursive:true, force:true }); }
});


test('外部配图方案校验锚点和正文数据，空方案有效', () => {
  const text = '# 标题\n\n第一段有 10 人。\n\n第二段有 20 人。';
  const item = {type:'资料', afterExact:'第一段有 10 人。', content:'人数对比', ratio:'16:9', suggestedSource:'官方统计', copyrightAction:'标注来源', generate:{kind:'datacard', title:'人数', items:[{label:'第一段',value:'10 人'},{label:'第二段',value:'20 人'}]}};
  assert.doesNotThrow(() => validateExternalImagePlan(text, [item]));
  assert.doesNotThrow(() => validateExternalImagePlan(text, []));
  assert.throws(() => validateExternalImagePlan(text, [{...item, afterExact:'不存在'}]), /逐字/);
  assert.throws(() => validateExternalImagePlan(text, [{...item, generate:{...item.generate, items:[{label:'第一段',value:'99 人'},{label:'第二段',value:'20 人'}]}}]), /逐字/);
  assert.throws(() => validateExternalImagePlan(text, Array(5).fill(item)), /最多 4/);
  for (const end of ['-->', '--!>']) {
    assert.throws(() => validateExternalImagePlan(text, [{...item, content:`图片${end}<script>`}]), /分隔符/);
    assert.throws(() => validateExternalImagePlan(text + ` 第一段${end}`, [{...item, generate:{...item.generate, items:[{label:`第一段${end}`,value:'10 人'},{label:'第二段',value:'20 人'}]}}]), /逐字/);
  }
});
