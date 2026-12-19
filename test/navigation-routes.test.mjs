import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('导航入口均注册标题、视图模块与视图容器：素材中心与短帖创作可点击进入', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../public/src/main.js', import.meta.url), 'utf8');
  const navViews = [...html.matchAll(/class="nav-(?:item|utility)[^"]*"[^>]*data-view="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(navViews.includes('material-center'));
  assert.ok(navViews.includes('short-posts'));
  assert.ok(navViews.includes('content-hub'));
  // 第六阶段切换后：热点中心是默认首屏（不再以批次总览/旧批次流程作为默认落地）。
  const activeNav = html.match(/class="nav-item active"[^>]*data-view="([^"]+)"/)?.[1];
  assert.equal(activeNav, 'overview', '默认导航应为热点中心');
  assert.match(html, /<section class="view active" id="view-overview">/);
  assert.ok(!/<section class="view active" id="view-dashboard">/.test(html));
  const navOrder = [...html.matchAll(/class="nav-item[^"]*"[^>]*data-view="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(navOrder[0], 'overview', '热点中心应在主导航首位');
  assert.ok(navOrder.indexOf('short-posts') < navOrder.indexOf('batches'), '短帖创作应在批次管理之前，体现事件优先');
  assert.match(main, /overview: "热点中心"/);
  assert.ok(main.includes('overview: ["topics", "system"]'), '热点中心必须随视图加载 system.css（机会面板/事件卡样式），否则直接刷新时无样式');
  assert.match(main, /view in titles \? route : "overview"/, '无 hash 默认落到热点中心');
  // 展示层收敛：今日工作只保留事件/内容/短帖/素材四个主入口；旧批次、旧总览、旧档案不再与新版并列。
  const todayBlock = html.slice(html.indexOf('data-nav-group="today"'), html.indexOf('data-nav-group="batch-archive"'));
  const todayViews = [...todayBlock.matchAll(/class="nav-item[^"]*"[^>]*data-view="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(todayViews, ['overview', 'content-hub', 'short-posts', 'material-center']);
  assert.ok(!todayViews.includes('batches') && !todayViews.includes('calendar') && !todayViews.includes('dashboard'));
  assert.ok(!navViews.includes('dashboard'), '旧工作台总览不再出现在主导航');
  const archiveBlock = html.slice(html.indexOf('data-nav-group="batch-archive"'), html.indexOf('data-nav-group="collection"'));
  for (const legacy of ['batches', 'calendar', 'hotspots']) assert.ok(archiveBlock.includes(`data-view="${legacy}"`), `${legacy} 应归入批次与归档`);
  const articleBlock = html.slice(html.indexOf('data-nav-group="article-production"'), html.indexOf('data-nav-group="social-production"'));
  assert.ok(articleBlock.includes('data-view="daily"') && articleBlock.includes('批次早报（多事件聚合）'), '批次早报应作为多事件聚合文章入口保留在深度文章组');
  assert.ok(articleBlock.includes('data-view="tutorial"'));
  assert.match(main, /rawView === "dashboard" \? "content-hub" : rawView/, '旧 dashboard 路由收敛到内容工作台');
  assert.ok(!html.includes('id="tracked-events-panel"'), '热点中心不再重复挂载旧全局事件列表');
  assert.match(html, /<summary>事件关系图与研判关系（高级视图）<\/summary>/);
  const stateUi = fs.readFileSync(new URL('../public/src/core/state.js', import.meta.url), 'utf8');
  assert.ok(stateUi.includes("atlasMode: 'atlas'"), '高级视图默认展示关系图而不是重复的选题分类榜');
  assert.ok(html.includes('data-nav-group="article-production"') && html.includes('深度文章（批次）'));
  assert.equal((main.match(/overview: "热点中心"/g) || []).length, 1);
  assert.ok(!/overview: "热点全景"/.test(main));
  const oppUi = fs.readFileSync(new URL('../public/src/views/opportunities.js', import.meta.url), 'utf8');
  for (const token of ['data-hc-go="tutorial"', 'data-hc-go="daily"', 'data-hc-go="social-editor"', 'data-hc-go="social-event"', 'data-hc-go="social-custom"', '其他创作方式：', '加入多事件聚合', '综合选题（批次研判）']) assert.ok(oppUi.includes(token), `热点中心缺少旧创作能力衔接入口：${token}`);
  for (const token of ['event-card', 'event-5w-grid', 'Who · 谁', 'What · 发生了什么', 'When · 何时', 'Where · 何地/范围', 'Why · 为什么值得看', 'How · 如何发生 / 最新进展', 'event-entity-line', 'event-suggestion', '建议：', 'relation-timeline', 'relation-compare-grid', 'relation-topic-cluster', 'relation-tip', 'relation-section-head', '趋势 · 按时间串联', '对比 / 关联 · 并排对照', '话题关联 · 按话题聚类', '不按时间先后排序']) assert.ok(oppUi.includes(token), `事件卡片/关系类型化展示缺少可读信息或对应布局：${token}`);
  for (const token of ['id="op-window"', 'id="rel-window"', '近24小时', '全部时间', 'params.set(\'window\', timeWindow)', '关系时间窗口', 'encodeURIComponent(globalWindow)']) assert.ok(oppUi.includes(token), `热点中心/关系研判缺少时间窗口切换：${token}`);
  for (const token of ["all: '全部事件'", "followed: '关注中'", 'data-op-quick-short', 'short-posts/projects', 'openShortPostVariant', 'event-follows/event', 'tracked-events/${encodeURIComponent(eventId)}/timeline', 'op-format', '热点中心 · 创作机会', '从事件创建短帖草稿']) assert.ok(oppUi.includes(token), `热点中心缺少事件优先能力：${token}`);
  const titlesBlock = main.slice(main.indexOf('const titles = {'), main.indexOf('};', main.indexOf('const titles = {')));
  const titles = [...titlesBlock.matchAll(/(?:"([^"]+)"|([a-z][a-z0-9-]*))\s*:/g)].map((match) => match[1] || match[2]);
  const modulesBlock = main.slice(main.indexOf('const viewModules = {'), main.indexOf('};', main.indexOf('const viewModules = {')));
  const modules = [...modulesBlock.matchAll(/(?:"([^"]+)"|([a-z][a-z0-9-]*))\s*:\s*"([^"]+)"/g)].map((match) => match[1] || match[2]);
  // go(route) 会先检查 titles；漏登记会让导航按钮“点击无反应”，此前素材中心与短帖创作即因此失效。
  assert.deepEqual(navViews.filter((view) => !titles.includes(view) && view !== 'models'), [], '所有导航 data-view 必须在 titles 中登记');
  assert.deepEqual(navViews.filter((view) => !modules.includes(view)), [], '所有导航 data-view 必须在 viewModules 中登记');
  for (const view of ['material-center', 'short-posts', 'content-hub']) {
    assert.ok(new RegExp(`id="view-${view}"`).test(html), `缺少视图容器 view-${view}`);
    const modulePath = modulesBlock.match(new RegExp(`"${view}"\\s*:\\s*"([^"]+)"`))?.[1];
    assert.ok(modulePath, `${view} 缺少模块路径`);
    assert.ok(fs.existsSync(new URL(`../public/src/views/${modulePath.split('/').pop()}`, import.meta.url)), `${view} 模块文件不存在`);
  }
  // 短帖导航依赖的生成面板脚本与模块存在，避免点击后动态导入 404。
  assert.ok(fs.existsSync(new URL('../public/src/views/short-post-generation.js', import.meta.url)));
  assert.ok(fs.existsSync(new URL('../public/src/views/library-center.js', import.meta.url)));
  assert.ok(fs.existsSync(new URL('../public/src/views/content-hub.js', import.meta.url)));
  assert.ok(fs.existsSync(new URL('../public/src/views/hotspot-research.js', import.meta.url)));
  for (const token of ['data-hc-tab="events"', 'data-hc-tab="relations"', 'data-hc-tab="research"', "mountResearchCenter", '关系与研判', '深研任务']) {
    assert.ok(oppUi.includes(token), `热点中心缺少关系/深研一级入口：${token}`);
  }
  const researchUi = fs.readFileSync(new URL('../public/src/views/hotspot-research.js', import.meta.url), 'utf8');
  assert.ok(researchUi.includes('事件背景：') && researchUi.includes('研究问题：'), '自动深研预览应展示事件标题、背景与研究问题');
  for (const token of ['event-research/tasks', 'event-research/reports', 'research-plans/preview', 'research-plans/run', 'data-hr-plan-preview', 'data-hr-task', 'data-hr-report', 'data-hr-save-auto', 'hr-auto-enabled', 'hr-auto-tokens', 'event-workspaces/from-report', '人工指定深研与自动深研任务全局可见']) assert.ok(researchUi.includes(token), `深研任务中心缺少能力：${token}`);
  assert.ok(researchUi.includes('<select id="hr-auto-provider"') && !researchUi.includes('<input id="hr-auto-provider"'), '自动深研服务商必须是下拉选择器而不是自由输入');
  assert.ok(researchUi.includes("api('model-providers')") && researchUi.includes('请选择模型服务商'));
  const modelRoutes = fs.readFileSync(new URL('../server/platform/http/routes/model-routes.mjs', import.meta.url), 'utf8');
  assert.ok(modelRoutes.includes("pathname === '/api/model-providers'") && modelRoutes.includes('providers = (listed.providers'), '缺少轻量模型服务商列表接口');
  assert.ok(oppUi.includes('event-workspaces/from-report') && oppUi.includes('已用研究报告创建单篇文章草稿'), '事件详情报告入口应生成单事件文章草稿');
  for (const token of ['id="op-drawer"', 'event-drawer-backdrop', 'event-drawer-panel', 'data-op-close-drawer', 'const closeDrawer = () =>', 'Object.hasOwn(dataset, \'opCloseDrawer\')', 'event.key === \'Escape\' && !el(\'#op-drawer\')?.hidden']) assert.ok(oppUi.includes(token), `事件列表/详情抽屉缺少必要结构或关闭逻辑：${token}`);
  assert.ok(!oppUi.includes('await open(items[0].eventId)'), '事件机会不应再自动展开第一条；改为点击事件打开抽屉');
  assert.ok(!oppUi.includes('tracked-events-body'), '事件机会不再使用左列表/右详情双栏布局');
  for (const token of ['.hotspot-center-tabs{display:flex', '.hotspot-center-tabs [data-hc-tab].active', '.opportunities-panel .hub-panel{', '.opportunities-panel .research-json{', 'sessionStorage.getItem(\'hotspot-center-tab\')', 'sessionStorage.setItem(\'hotspot-center-tab\', tab)']) assert.ok(oppUi.includes(token), `热点中心缺少 Tab/研究面板样式或状态持久化：${token}`);
  const hubUi = fs.readFileSync(new URL('../public/src/views/content-hub.js', import.meta.url), 'utf8');
  for (const token of ['hub-origin', 'originLabel', '全部来源', '单事件草稿/短帖', '多事件聚合/综合选题', '报告来源', '工具/自定义']) assert.ok(hubUi.includes(token), `内容工作台缺少统一来源/创作记录标识：${token}`);
  // 批次上下文控件收敛：事件优先页面不再出现“新建今日批次/批次切换”，旧批次页面保留切换但改名“新建采集批次”。
  assert.match(html, /id="new-batch-button"[^>]*hidden/);
  assert.ok(html.includes('新建采集批次'));
  assert.ok(!html.includes('新建今日批次'));
  assert.match(main, /const showBatchContext = \["batches","topics","daily","tutorial","social-topics","social-editor","social-custom","social-event","editorial","editor","preview","cover"\]\.includes\(view\)/);
  assert.ok(!/\['dashboard','overview'\]|"dashboard","overview"/.test(main.slice(main.indexOf('const showBatchContext'), main.indexOf('const showBatchContext') + 380)));
  assert.ok(main.includes('if (newBatchBtn) newBatchBtn.hidden = !showBatchContext'));
  assert.ok(main.includes('新建采集批次（旧批次）'));
  assert.ok(main.includes('当前是事件优先视图；旧批次入口在“批次与归档”或“批次早报”'));
});
