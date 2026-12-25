import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { availableTabs } from '../public/src/views/record-shell.js';
import { dailyOverviewMarkup } from '../public/src/views/daily-overview.js';

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
const shell = read('public/src/views/record-shell.js');
const main = read('public/src/main.js');
const dashboard = read('public/src/views/dashboard.js');
const daily = read('public/src/views/daily.js');
const overviewSource = read('public/src/views/daily-overview.js');
const drawer = read('public/src/views/batch-drawer.js');
const batches = read('public/src/views/batches.js');
const html = read('public/index.html');
const dailyRecord = { batch_type: 'daily' };

test('每日早报期次在创作中心按产物类型显示页签：早报总览 / 文章 / 图文 / 本记录产物', () => {
  const both = { daily: { hasArticle: true, hasSocial: true } };
  assert.deepEqual(availableTabs(both, { tab: 'overview' }, dailyRecord), ['overview', 'article', 'social', 'outputs']);
  assert.deepEqual(availableTabs({ daily: { hasArticle: false, hasSocial: true } }, { tab: 'overview' }, dailyRecord), ['overview', 'social', 'outputs']);
  assert.deepEqual(availableTabs({ daily: { hasArticle: true, hasSocial: false } }, { tab: 'overview' }, dailyRecord), ['overview', 'article', 'outputs']);
  assert.deepEqual(availableTabs({ daily: { hasArticle: false, hasSocial: false } }, { tab: 'outputs' }, dailyRecord), ['overview', 'outputs']);
  // 摘要未加载完成时，当前阶段仍保留对应页签。
  assert.deepEqual(availableTabs(undefined, { tab: 'article' }, dailyRecord), ['overview', 'article', 'outputs']);
  assert.deepEqual(availableTabs(undefined, { tab: 'social' }, dailyRecord), ['overview', 'social', 'outputs']);
  for (const summary of [both, undefined]) {
    const tabs = availableTabs(summary, { tab: 'overview' }, dailyRecord);
    assert.equal(tabs.includes('topics'), false, '早报期次没有选题池页签');
    assert.equal(tabs.includes('micro'), false, '早报期次没有贴文池页签');
  }
  // 普通创作记录的页签逻辑不变。
  assert.deepEqual(availableTabs({ modes: { article: { hotspot: true }, social: {} } }, { tab: 'overview' }), ['overview', 'topics', 'article', 'outputs']);
});

test('素材中心每日早报只保留选择与生成两步：结果 DOM、归档选择器和完成历史都不在此处', () => {
  assert.match(html, /id="daily-creation-steps"[\s\S]*?选择时间范围与事件[\s\S]*?确认并生成<\/span><\/div>/);
  assert.match(html, /id="daily-open-results"[^>]*hidden[^>]*>早报总览（创作中心）→/);
  assert.match(html, /id="daily-job-history"/);
  for (const removed of ['daily-archive-bar', 'daily-archive-select', 'daily-archive-banner', 'daily-result-tabs', 'daily-result', 'daily-social-result', 'daily-open-editor', 'daily-social-editor']) {
    assert.equal(html.includes(`id="${removed}"`), false, `生成页不应再包含 ${removed}`);
  }
  assert.equal(html.includes('id="daily-result"'), false);
  assert.equal(html.includes('id="daily-social-result"'), false);
  // 仅保留未完成 / 失败任务队列；历史生成记录在创作中心总览。
  assert.match(daily, /const jobs = \(dailyData\?\.jobs \|\| \[\]\)\.filter\(\(job\) => !\["completed", "cancelled"\]\.includes\(job\.status\)\)\.slice\(0, 3\);/);
  assert.equal(daily.includes('archiveBatchId'), false);
  assert.equal(daily.includes('viewingArchive'), false);
  assert.equal(daily.includes('openDailyEditor'), false);
  // 生成完成后进入创作中心该期早报总览。
  assert.match(daily, /state\.activeBatchId = batchId;\s*\n\s*try \{\s*\n\s*await window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(batchId\)\}`\);/);
  assert.match(daily, /已进入创作中心早报总览/);
  assert.match(daily, /function syncResultsLink\(\)/);
  assert.ok(daily.includes('document.getElementById("daily-open-results")?.dataset.dailyBatchId'));
  assert.match(daily, /dashboard\/record\/\$\{encodeURIComponent\(batchId\)\}/);
});

test('早报总览展示文章、图文与历史生成记录（纯渲染）', () => {
  const data = {
    batch: { batchDate: '2026-12-22', title: '每日早报｜2026-12-22' },
    documents: [{ kind: 'daily-final', title: 'Claude 5.6上线：免费层默认换新', content: '# Claude 5.6上线：免费层默认换新\n\nAnthropic 发布 Claude Opus 5.6 与 Sonnet 5.6。', updated_at: '2026-12-22T06:41:00.000Z' }],
    social: { candidateId: 3297, publishTitle: '三款模型同日发布，AI竞争看价格与场景', copy: '公众号发布标题：三款模型同日发布，AI竞争看价格与场景\n\n12月21日18:33至12月22日18:33，三起模型发布值得关注。', pageCount: 5, images: [{ url: '/api/candidates/3297/social-cards/files/page-01.png' }], designScheme: { paradigmId: 'daily-brief' }, generatedAt: '2026-12-22T10:36:15.717Z' },
    jobs: [
      { id: 'j1', status: 'completed', outputKind: 'social', progress: '早报图文完成：5 页 AI 视觉卡片', createdAt: '2026-12-22T10:33:32.243Z', focuses: [{ dimension: 'event', label: '月之暗面发布Kimi K3.2 Flash' }] },
      { id: 'j2', status: 'failed', outputKind: 'article', error: '模型超时', createdAt: '2026-12-22T05:00:00.000Z', focuses: [] },
      { id: 'j3', status: 'completed', outputKind: 'article', progress: '热点早报完成：1342 个可见字符', createdAt: '2026-12-22T04:00:00.000Z', focuses: [] },
    ],
  };
  const markup = dailyOverviewMarkup(data, { batch_date: '2026-12-22', title: '每日早报｜2026-12-22' });
  assert.match(markup, /每日早报｜2026-12-22/);
  assert.match(markup, /早报文章[\s\S]*?Claude 5\.6上线：免费层默认换新/);
  assert.match(markup, /打开文章编辑器/);
  assert.match(markup, /公众号排版/);
  assert.match(markup, /文章封面/);
  assert.match(markup, /早报图文[\s\S]*?三款模型同日发布，AI竞争看价格与场景/);
  assert.match(markup, /data-daily-overview-action="social" data-daily-overview-social="3297"/);
  assert.match(markup, /daily-overview-cover/);
  assert.match(markup, /打开图文编辑器/);
  assert.match(markup, /历史生成记录/);
  assert.match(markup, /共 3 次/);
  assert.match(markup, /早报图文完成：5 页 AI 视觉卡片/);
  assert.match(markup, /模型超时/);
  assert.match(markup, /最近成功/);
  assert.match(markup, /涉及 1 个事件：月之暗面发布Kimi K3\.2 Flash/);
  // 标题与“公众号发布标题：”前缀不重复出现在摘要中，正文 H1 也不重复。
  const excerpt = markup.match(/<p class="daily-overview-excerpt">([^<]+)<\/p>/)?.[1] || '';
  assert.ok(excerpt.startsWith('Anthropic 发布 Claude Opus 5.6'), `文章摘要应去掉标题：${excerpt}`);
  assert.ok(!excerpt.includes('免费层默认换新'), '文章摘要不应重复 H1 标题');
  const empty = dailyOverviewMarkup({ documents: [], social: null, jobs: [] }, { batch_date: '2026-12-23' });
  assert.match(empty, /尚未生成/);
  assert.match(empty, /共 0 次/);
  // 所有动态内容都转义。
  const escaped = dailyOverviewMarkup({ documents: [{ kind: 'daily-final', title: '<img src=x onerror=alert(1)>', content: '<script>alert(1)</script>' }], social: null, jobs: [{ id: 'x', status: 'failed', outputKind: 'article', error: '<b>boom</b>', createdAt: '2026-12-22T00:00:00Z' }] });
  assert.equal(escaped.includes('<img src=x'), false);
  assert.equal(escaped.includes('<script>'), false);
  assert.equal(escaped.includes('<b>boom</b>'), false);
});

test('创作中心早报记录：总览渲染在 record-detail，记录选择器按时间列出全部期次，动作与页面跳转正确', () => {
  assert.match(overviewSource, /export function dailyOverviewMarkup\(data, batch = null\)/);
  assert.match(overviewSource, /export async function renderDailyOverview\(batch\)/);
  assert.match(overviewSource, /request\(`\/api\/daily\?batchId=\$\{encodeURIComponent\(batch\.id\)\}`\)/);
  assert.match(overviewSource, /data-daily-overview-action="article"[\s\S]*?data-daily-overview-action="preview"[\s\S]*?data-daily-overview-action="cover"/);
  assert.match(overviewSource, /window\.openSocialEditor\?\.\(candidateId\)/);
  assert.match(overviewSource, /artifacts\/record\/\$\{encodeURIComponent\(state\.activeBatchId\)\}/);
  assert.match(dashboard, /import \{ renderDailyOverview \} from "\.\/daily-overview\.js"/);
  assert.match(dashboard, /let selected = batches\.find\(\(batch\) => batch\.id === state\.activeBatchId\) \|\| null;/);
  assert.match(dashboard, /if \(selected\.batch_type === "daily"\) \{\s*\n\s*await renderDailyOverview\(selected\);/);
  assert.equal(dashboard.includes('state.pendingDailyBatchId'), false);
  // 记录选择器按时间统一列出普通记录与全部早报期次；补全目录后切换往期直接看该期总览。
  assert.match(shell, /function selectableBatches\(\)/);
  assert.match(shell, /String\(b\.batch_date \|\| ""\)\.localeCompare\(String\(a\.batch_date \|\| ""\)\)/);
  assert.match(shell, /request\("\/api\/batches\?limit=500&includeDaily=1"\)/);
  assert.match(shell, /async function ensureRecordCatalog\(\)/);
  assert.match(shell, /await ensureRecordCatalog\(\);/);
  assert.match(shell, /const nextRecord = recordFor\(nextId\);\s*\n\s*if \(nextRecord\?\.batch_type === "daily"\) \{[\s\S]*?await window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(nextId\)\}`\);/);
  assert.match(shell, /if \(tab === "overview"\) \{\s*\n\s*\/\/[^\n]*\n\s*window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(recordId\)\}`\);/);
  assert.match(shell, /dailyRecord \? "" : newControlMarkup\(\)/);
  // 创作管理里的早报行直接进入早报总览，不再跳生成页。
  assert.match(batches, /查看早报总览 →/);
  assert.match(drawer, /const dailyRecord = event\.target\.closest\("\[data-daily-record\]"\);[\s\S]*?state\.activeBatchId = dailyRecord\.dataset\.dailyRecord;\s*\n\s*window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(state\.activeBatchId\)\}`\);/);
  assert.match(drawer, /state\.activeBatchId = dailyRecord\.dataset\.dailyRecord;\s*\n\s*window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(state\.activeBatchId\)\}`\);/);
  // 全局批次切换器不再把每日早报带去生成页；走普通记录路由。
  assert.equal(main.includes('pendingDailyBatchId'), false);
  assert.match(main, /state\.activeBatchId = value;\s*\n\s*await go\(current === "dashboard" && value \? `dashboard\/record\/\$\{encodeURIComponent\(value\)\}`/);
});
