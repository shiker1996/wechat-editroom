import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDeliverables, candidateCodeFromArtifact } from '../public/src/views/artifacts.js';

const base = { batch_id: '2026-12-23-b229c04d00', batch_title: '创作记录｜测试记录', batch_date: '2026-12-23' };
const item = (id, kind, name, extra = {}) => ({
  id, kind, name, modified_at: `2026-12-23T08:${String(id).padStart(2, '0')}:00.000Z`, ...base, ...extra,
});

test('同一创作记录下不同文章候选的交付包按候选拆分，派生产物按路径归属且不串包', () => {
  const items = [
    item(1, '文章终稿', '09-FINAL.md', { candidate_row_id: 3312, candidate_id: 'S001', hotspot_title: 'S001 的文章', file_path: 'D:\\wechat-editroom\\articles\\2026-12-23-b229c04d00-s001\\09-FINAL.md' }),
    // 排版 / 图片 / 初稿等派生产物在旧数据里 candidate_row_id / candidate_id 为空，但路径仍在 S001 目录。
    item(2, '门禁后 HTML', 'article.ai.html', { hotspot_title: null, candidate_row_id: null, candidate_id: null, file_path: 'D:\\wechat-editroom\\articles\\2026-12-23-b229c04d00-s001\\article.ai.html' }),
    item(3, '图片就绪文章', '09-FINAL.images-ready.md', { hotspot_title: null, candidate_row_id: null, candidate_id: null, file_path: 'D:\\wechat-editroom\\articles\\2026-12-23-b229c04d00-s001\\09-FINAL.images-ready.md' }),
    item(4, 'HTML 初稿', 'article.ai.draft.html', { hotspot_title: null, candidate_row_id: null, candidate_id: null, file_path: 'D:\\wechat-editroom\\articles\\2026-12-23-b229c04d00-s001\\article.ai.draft.html' }),
    item(5, '文章终稿', '09-FINAL.md', { candidate_row_id: 3335, candidate_id: 'C002', hotspot_title: 'C002 自主写作文章', file_path: 'D:\\wechat-editroom\\articles\\2026-12-23-b229c04d00-c002\\09-FINAL.md' }),
  ];
  const packages = buildDeliverables(items);
  assert.equal(packages.length, 2, 'S001 与 C002 各自形成独立文章交付包');
  const s001 = packages.find((pkg) => pkg.candidateCode === 'S001');
  const c002 = packages.find((pkg) => pkg.candidateCode === 'C002');
  assert.ok(s001 && c002);
  assert.equal(s001.title, 'S001 的文章');
  assert.equal(s001.status, '终稿已排版');
  assert.deepEqual(s001.variants.map((v) => v.label), ['终稿', '排版 HTML', '图片就绪文章', 'HTML 初稿']);
  assert.deepEqual(s001.variants.flatMap((v) => v.artifacts.map((a) => a.id)).sort(), [1, 2, 3, 4], 'S001 包只包含 S001 终稿与派生产物');
  assert.equal(c002.title, 'C002 自主写作文章');
  assert.equal(c002.status, '有终稿', 'C002 尚未排版，不应借用 S001 的排版 HTML 变成终稿已排版');
  assert.deepEqual(c002.variants.map((v) => v.label), ['终稿']);
  assert.deepEqual(c002.variants[0].artifacts.map((a) => a.id), [5], 'C002 包只有自己的终稿，不包含 S001 的 HTML / 初稿');
  const html = c002.variants.flatMap((v) => v.artifacts).find((a) => a.name === 'article.ai.html');
  assert.equal(html, undefined, 'C002 包内绝不能出现 S001 的排版 HTML');
  assert.equal(s001.variants.find((v) => v.key === 'html').primary.id, 2);
  assert.equal(s001.variants.find((v) => v.key === 'final').primary.id, 1);
});

test('每日早报：记录级早报文章（早报终稿 / HTML / 封面）单独成包，图文按当期候选拆分不混页', () => {
  const daily = { ...base, batch_id: '2026-12-22-e1fd383263', batch_title: '每日早报｜2026-12-22', batch_date: '2026-12-22' };
  const d = (id, kind, name, extra = {}) => item(id, kind, name, { ...daily, ...extra });
  const items = [
    d(10, '早报终稿', '03-FINAL.md', { file_path: 'D:\\wechat-editroom\\articles\\2026-12-22-e1fd383263\\daily\\03-FINAL.md' }),
    d(11, '门禁后 HTML', 'article.ai.html', { file_path: 'D:\\wechat-editroom\\articles\\2026-12-22-e1fd383263\\daily\\article.ai.html' }),
    d(12, '封面图', 'cover.png', { file_path: 'D:\\wechat-editroom\\articles\\2026-12-22-e1fd383263\\daily\\images\\cover.png' }),
    d(13, 'AI 视觉 PNG', 'page-01.png', { candidate_row_id: 3294, candidate_id: 'C003', hotspot_title: '每日早报｜2026-12-22', file_path: 'D:\\wechat-editroom\\social-cards\\2026-12-22-e1fd383263-c003\\ai-beautified-output\\page-01.png' }),
    d(14, 'AI 视觉 PNG', 'page-01.png', { candidate_row_id: 3297, candidate_id: 'C004', hotspot_title: '每日早报｜2026-12-22', file_path: 'D:\\wechat-editroom\\social-cards\\2026-12-22-e1fd383263-c004\\ai-beautified-output\\page-01.png' }),
    d(15, 'AI 视觉 PNG', 'page-02.png', { candidate_row_id: 3297, candidate_id: 'C004', hotspot_title: '每日早报｜2026-12-22', file_path: 'D:\\wechat-editroom\\social-cards\\2026-12-22-e1fd383263-c004\\ai-beautified-output\\page-02.png' }),
    d(16, '图文配套文案', 'copy.txt', { candidate_row_id: 3297, candidate_id: 'C004', hotspot_title: '每日早报｜2026-12-22', file_path: 'D:\\wechat-editroom\\social-cards\\2026-12-22-e1fd383263-c004\\copy.txt' }),
    d(17, '图文配套文案', 'copy.txt', { candidate_row_id: 3294, candidate_id: 'C003', hotspot_title: '每日早报｜2026-12-22', file_path: 'D:\\wechat-editroom\\social-cards\\2026-12-22-e1fd383263-c003\\copy.txt' }),
  ];
  const packages = buildDeliverables(items);
  assert.equal(packages.length, 3, '早报文章包 + C003 图文包 + C004 图文包');
  const article = packages.find((pkg) => pkg.type === 'article');
  assert.equal(article.candidateCode, 'DAILY');
  assert.equal(article.status, '终稿已排版', '早报终稿应被识别为终稿，不再误标过程稿');
  assert.deepEqual(article.variants.map((v) => v.label), ['终稿', '排版 HTML', '封面']);
  assert.deepEqual(article.variants.flatMap((v) => v.artifacts.map((a) => a.id)).sort(), [10, 11, 12]);
  const c004 = packages.find((pkg) => pkg.type === 'social' && pkg.candidateCode === 'C004');
  const c003 = packages.find((pkg) => pkg.type === 'social' && pkg.candidateCode === 'C003');
  assert.ok(c004 && c003);
  assert.deepEqual(c004.variants.find((v) => v.key === 'pages').artifacts.map((a) => a.id).sort(), [14, 15], 'C004 只包含自己的 2 页');
  assert.deepEqual(c003.variants.find((v) => v.key === 'pages').artifacts.map((a) => a.id), [13], 'C003 只包含自己的 1 页');
  assert.equal(c004.variants.find((v) => v.key === 'copy').artifacts[0].id, 16);
  assert.equal(c003.variants.find((v) => v.key === 'copy').artifacts[0].id, 17);
});

test('无候选归属的旧产物：唯一候选时归入该候选，多候选并存时单独成组不混包', () => {
  const items = [
    { ...base, id: 21, kind: '文章终稿', name: '09-FINAL.md', candidate_id: 'S001', hotspot_title: '唯一候选' },
    { ...base, id: 22, kind: '门禁后 HTML', name: 'article.ai.html' },
  ];
  const packages = buildDeliverables(items);
  assert.equal(packages.length, 1);
  assert.deepEqual(packages[0].variants.flatMap((v) => v.artifacts.map((a) => a.id)).sort(), [21, 22]);
  const multi = buildDeliverables([
    { ...base, id: 31, kind: '文章终稿', name: '09-FINAL.md', candidate_id: 'S001', hotspot_title: 'S001' },
    { ...base, id: 32, kind: '文章终稿', name: '09-FINAL.md', candidate_id: 'C002', hotspot_title: 'C002' },
    { ...base, id: 33, kind: '门禁后 HTML', name: 'article.ai.html' },
  ]);
  assert.equal(multi.length, 3, '两个候选包 + 未知归属的过程包，未知 HTML 不混入任一候选');
  assert.deepEqual(multi.find((pkg) => pkg.candidateCode === 'S001').variants.map((v) => v.label), ['终稿']);
  assert.deepEqual(multi.find((pkg) => pkg.candidateCode === 'C002').variants.map((v) => v.label), ['终稿']);
  assert.deepEqual(multi.find((pkg) => !pkg.candidateCode).variants.map((v) => v.label), ['排版 HTML']);
});

test('路径候选推断与排版派生产物归档归属修复', () => {
  assert.equal(candidateCodeFromArtifact({ batch_id: 'b1', file_path: 'D:\\root\\articles\\b1-s001\\article.ai.html' }), 'S001');
  assert.equal(candidateCodeFromArtifact({ batch_id: 'b1', file_path: 'D:\\root\\social-cards\\b1-c003\\ai-beautified.html' }), 'C003');
  assert.equal(candidateCodeFromArtifact({ batch_id: 'b1', file_path: 'D:\\root\\articles\\b1\\daily\\article.ai.html' }), 'DAILY');
  assert.equal(candidateCodeFromArtifact({ batch_id: 'b1', candidate_id: 'c004', file_path: '' }), 'C004');
  const typeset = fs.readFileSync(new URL('../server/features/articles/application/typeset-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(typeset, /function addArtifactBase\(store, batchId, kind, name, filePath, trace = \{\}\) \{[\s\S]*?candidateId: trace\.candidateId \?\? null, track: trace\.track \?\? ''/);
  assert.match(typeset, /const addArtifact = \(targetStore, targetBatchId, kind, name, filePath, trace = \{\}\) => addArtifactBase\([^)]*candidateId: daily \? null : candidateId, track: 'article'/);
});
