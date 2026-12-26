import { readStyles } from "./style-fixture.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const editorial=fs.readFileSync(new URL('../public/src/views/editorial.js',import.meta.url),'utf8');
const tutorial=fs.readFileSync(new URL('../public/src/views/tutorial.js',import.meta.url),'utf8');
const daily=fs.readFileSync(new URL('../public/src/views/daily.js',import.meta.url),'utf8');
const server=`${fs.readFileSync(new URL('../server/platform/http/routes/candidate-routes.mjs',import.meta.url),'utf8')}\n${fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs',import.meta.url),'utf8')}`;

test('热点文章和早报支持主写及加工阶段选择',()=>{
  assert.match(html,/账号策略与写作蓝图/);
  assert.match(html,/id="editorial-writer-skill"/);
  assert.match(html,/id="daily-writer-skill"/);
  assert.match(daily,/skillId:document.getElementById\("daily-writer-skill"\).value/);
  assert.match(html,/id="tutorial-writer-skill"/);
  assert.doesNotMatch(editorial,/\/writer-skills/);
  assert.match(editorial,/skillId: document.getElementById\("editorial-writer-skill"\).value/);
  assert.match(tutorial,/creation-entry-points\/independent-writing\/skills/);
  assert.match(html,/name="skillId"/);
  assert.match(html,/id="editorial-stage-skills"/);
  assert.match(html,/本次创作配置/);
  assert.match(html,/id="editorial-skill-summary"/);
  assert.match(html,/id="reset-editorial-skills"/);
  assert.match(editorial,/selectedStageSkills/);
  assert.match(editorial,/updateEditorialSkillSummary/);
  assert.match(editorial,/stageSkills:/);
});

test('autonomous writing and batch daily expose the same per-run stage skill flow',()=>{
  assert.match(html,/id="tutorial-stage-skills"/);
  assert.match(html,/id="daily-stage-skills"/);
  assert.match(tutorial,/independent-writing\/stage-skills/);
  assert.match(tutorial,/input\.stageSkills=selectedStageSkills/);
  assert.match(daily,/batch-daily\/stage-skills/);
  assert.match(daily,/selectedStageSkills\(document\.getElementById\("daily-stage-skills"\)\)/);
  assert.match(daily,/stageSkills,/);
  assert.match(server,/entryPoint: 'independent-writing',[\s\S]*?requested: input\.stageSkills/);
  assert.match(server,/entryPoint: 'batch-daily',[\s\S]*?requested: requestedStages/);
  assert.match(server,/hasExplicitStages/);
});

test('每日早报第二步在宽屏使用覆盖确认与成稿配置双区布局',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const styles=readStyles();
  assert.match(html,/class="daily-production-grid"/);
  assert.match(html,/class="daily-review-column"/);
  assert.match(html,/class="daily-settings-column"/);
  assert.match(styles,/\.daily-production-panel\{width:min\(100%,1280px\);max-width:none/);
  assert.match(styles,/\.daily-production-grid\{display:grid;grid-template-columns:minmax\(0,.92fr\) minmax\(390px,1.08fr\)\}/);
  assert.match(styles,/@media\(max-width:1050px\).*?\.daily-production-grid\{grid-template-columns:1fr\}/s);
});

test('每日早报展示最近生成记录，失败可重试、执行中可续接',()=>{
  assert.match(html,/id="daily-job-history"/);
  // 服务端在 GET daily 中附带 ai_runs 里 type=daily 的最近记录
  assert.match(server,/listAiRuns\(batchId, 30\)\.filter\(\(job\) => job\.type === 'daily'\)/);
  // 前端渲染记录、失败重试、执行中续接轮询
  assert.match(daily,/function renderJobs\(\)/);
  assert.match(daily,/data-daily-retry/);
  assert.match(daily,/find\(\(job\) => job\.status === "running" \|\| job\.status === "queued"\)/);
  assert.match(daily,/dailyGenerating = false;\s*\n\s*setDailyStage\(2\);\s*\n\s*await refreshJobs\(\);\s*\n\s*throw error;/);
  // 失败任务的关注方向回读由 ai-job-concurrency.test.mjs 验证。
  assert.match(daily,/job\?\.focuses/);
});

test('每日早报从热点雷达时间范围取事件，不再依赖批次选择',()=>{
  const routes=fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs',import.meta.url),'utf8');
  assert.match(html,/id="daily-range-presets"/);
  assert.match(html,/data-daily-range="24h"/);
  assert.match(html,/id="daily-range-from"/);
  assert.match(html,/id="daily-range-to"/);
  assert.match(html,/id="daily-open-results"/);
  assert.doesNotMatch(html,/data-daily-dimension/);
  assert.match(daily,/requestDaily/);
  assert.match(daily,/\/api\/daily/);
  assert.match(daily,/eventIds:\s*selected\.map/);
  assert.match(routes,/pathname === '\/api\/daily'/);
  assert.match(routes,/radar\.eventsForRange\(range\.from, range\.to, \{ now \}\)/);
  assert.match(routes,/source: 'radar', sourceEvents: newsItems, sourceFocus: focus, sourceRange: range/);
});

test('每日早报第二步支持文章与图文二选一，图文结果独立展示与下载',()=>{
  const routes=fs.readFileSync(new URL('../server/platform/http/routes/task-routes.mjs',import.meta.url),'utf8');
  const repo=fs.readFileSync(new URL('../server/platform/persistence/repositories/ai-run-repository.mjs',import.meta.url),'utf8');
  assert.match(html,/name="daily-output-kind" value="article" checked/);
  assert.match(html,/name="daily-output-kind" value="social"/);
  assert.match(html,/id="daily-social-note"/);
  // 结果页迁到创作中心早报总览：素材中心只负责选择和生成。
  assert.doesNotMatch(html,/id="daily-social-result"|id="daily-social-delivery-host"|id="daily-social-editor"/);
  const overview=fs.readFileSync(new URL('../public/src/views/daily-overview.js',import.meta.url),'utf8');
  assert.match(overview,/export function dailyOverviewMarkup\(data, batch = null\)/);
  assert.match(overview,/早报图文/);
  assert.match(overview,/daily-overview-cover/);
  assert.match(overview,/data-daily-overview-action="social"/);
  assert.match(overview,/window\.openSocialEditor\?\.\(candidateId\)/);
  assert.match(daily,/const stageSkills = kind === "article" \? selectedStageSkills/);
  assert.match(daily,/outputKind:\s*kind/);
  assert.doesNotMatch(daily,/createSocialDeliveryView|renderLatest\(|renderSocial\(/,'早报结果展示已迁到创作中心总览与图文编辑器');
  assert.doesNotMatch(daily,/daily-social-grid|daily-social-copy|data-copy-daily-social/);
  assert.match(daily,/已进入创作中心早报总览/);
  assert.match(daily,/await window\.go\(`dashboard\/record\/\$\{encodeURIComponent\(batchId\)\}`\)/);
  assert.match(routes,/const outputKind = input\.outputKind === 'social' \? 'social' : 'article'/);
  assert.match(routes,/outputKind,/);
  assert.match(routes,/readDailySocialManifest\(workspaceRoot, reportBatch\)/);
  assert.match(routes,/zipUrl:/);
  assert.match(routes,/htmlUrl:/);
  assert.match(routes,/detailUrl:/);
  assert.match(routes,/socialManifest\.images\.map/);
  assert.doesNotMatch(routes,/\/api\/daily\/social\/image\//);
  assert.match(repo,/outputKind === 'social'/);
});

test('工具图文、事件图文与早报图文共用同一 social-delivery 展示组件',()=>{
  const socialEditor=fs.readFileSync(new URL('../public/src/views/social-editor.js',import.meta.url),'utf8');
  const shared=fs.readFileSync(new URL('../public/src/core/social-delivery-view.js',import.meta.url),'utf8');
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(shared,/export function socialDeliveryMarkup\(\)/);
  assert.match(shared,/export function createSocialDeliveryView\(/);
  for(const key of ['gallery-image','gallery-film','gallery-prev','gallery-next','publish-title','publish-value','copy-title','proof-content','download-all','download-image','open-html','scheme-link']){
    assert.match(shared,new RegExp(`data-sd="${key}"`),`共享组件应包含 ${key}`);
  }
  assert.match(shared,/data-social-proof="copy"[\s\S]*data-social-proof="facts"[\s\S]*data-social-proof="layout"/);
  assert.match(shared,/api\/candidates\/\$\{encodeURIComponent\(candidateId\)\}\/social-cards/);
  assert.match(socialEditor,/import \{ createSocialDeliveryView \} from "\.\.\/core\/social-delivery-view\.js"/);
  assert.match(socialEditor,/createSocialDeliveryView\(\{root:document\.getElementById\('social-delivery'\),toast\}\)/);
  assert.match(socialEditor,/socialDeliveryView\.load\(candidateId/);
  assert.doesNotMatch(socialEditor,/function renderDeliveryFilm\(/,'旧私有渲染必须移除，统一走共享组件');
  assert.match(html,/id="social-gallery-image"[^>]*data-sd="gallery-image"/);
  assert.match(html,/id="social-proof-content"[^>]*data-sd="proof-content"/);
  assert.doesNotMatch(html,/id="daily-social-grid"|id="daily-social-copy"/);
  const main=fs.readFileSync(new URL('../public/src/main.js',import.meta.url),'utf8');
  assert.match(main,/daily: \["social", "editor", "system"\]/,'每日早报需加载 social 样式以复用图文成片组件');
});

test('图文成片的浅色/深色配色沿用工具图文的主题覆盖，早报不固定深色',()=>{
  const office=fs.readFileSync(new URL('../public/styles/office-workspaces.css',import.meta.url),'utf8');
  const tokens=fs.readFileSync(new URL('../public/styles/tokens-base.css',import.meta.url),'utf8');
  const shared=fs.readFileSync(new URL('../public/src/core/social-delivery-view.js',import.meta.url),'utf8');
  const scope=':is\\(#view-social-editor, #daily-social-result\\)';
  assert.match(office,new RegExp(`${scope} \\.social-delivery \\{[\\s\\S]*?background: var\\(--surface\\)`),'交付面板背景应跟随主题 surface');
  assert.match(office,new RegExp(`${scope} \\.social-gallery-stage \\{[\\s\\S]*?background: var\\(--editor-code-surface\\)`),'画廊舞台应跟随主题代码表面');
  assert.match(office,new RegExp(`${scope} \\.social-proof pre \\{ background: var\\(--editor-code-surface\\); color: var\\(--editor-code-ink\\); \\}`),'证据区应跟随主题文字/表面');
  assert.match(office,new RegExp(`${scope} \\.social-delivery-head \\.primary-button \\{[\\s\\S]*?background: var\\(--surface\\)`),'下载按钮应跟随主题表面');
  assert.match(office,new RegExp(`${scope} \\.social-single-download \\{ color: var\\(--blue\\); \\}`),'单页下载链接浅色下应使用主题蓝');
  assert.match(office,new RegExp(`${scope} \\.social-gallery-empty \\{ color: var\\(--muted\\); background: var\\(--surface-subtle\\); \\}`),'空态提示浅色下应可读');
  assert.match(tokens,/--editor-code-surface: #f5f7f9;[\s\S]*?:root\[data-ui-theme="dark"\] \{[\s\S]*?--editor-code-surface: #18232d;/,'浅色主题的编辑器代码表面为浅色，深色主题单独覆盖');
  assert.doesNotMatch(tokens,/Light themes: 图文成片[\s\S]*?--social-social-delivery-surface: var\(--surface\)/,'不为早报另建一套脱离工具图文主题覆盖的浅色色板');
  assert.match(shared,/data-sd="gallery-image"/);
});

test('往期早报在创作中心与普通记录一样按时间选择查看，早报总览展示文章、图文与历史生成记录',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const daily=fs.readFileSync(new URL('../public/src/views/daily.js',import.meta.url),'utf8');
  const shell=fs.readFileSync(new URL('../public/src/views/record-shell.js',import.meta.url),'utf8');
  const dashboard=fs.readFileSync(new URL('../public/src/views/dashboard.js',import.meta.url),'utf8');
  const overview=fs.readFileSync(new URL('../public/src/views/daily-overview.js',import.meta.url),'utf8');
  assert.doesNotMatch(html,/id="daily-archive-select"|id="daily-archive-toggle"|id="daily-archive-banner"/,'生成页不再维护独立归档选择器');
  assert.doesNotMatch(daily,/renderArchive|archiveBatchId|selectedArchiveBatchId/);
  assert.match(daily,/function syncResultsLink\(\)/);
  assert.match(daily,/requestDaily\(range = null\)/);
  assert.match(shell,/function selectableBatches\(\)/);
  assert.match(shell,/request\("\/api\/batches\?limit=500&includeDaily=1"\)/);
  assert.match(shell,/const nextRecord = recordFor\(nextId\);\s*\n\s*if \(nextRecord\?\.batch_type === "daily"\)/);
  assert.match(dashboard,/await renderDailyOverview\(selected\)/);
  assert.match(overview,/历史生成记录/);
  assert.match(overview,/早报图文/);
  assert.match(overview,/早报文章/);
});

test('所有页面不再提供全局新建记录入口，创作记录统一从热点雷达创建',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const main=fs.readFileSync(new URL('../public/src/main.js',import.meta.url),'utf8');
  const drawer=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  const dashboard=fs.readFileSync(new URL('../public/src/views/dashboard.js',import.meta.url),'utf8');
  const firstRun=fs.readFileSync(new URL('../public/src/core/first-run.js',import.meta.url),'utf8');
  const desktop=fs.readFileSync(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  const radar=fs.readFileSync(new URL('../public/src/views/radar.js',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../public/styles/editor-themes.css',import.meta.url),'utf8');
  const office=fs.readFileSync(new URL('../public/styles/office-workspaces.css',import.meta.url),'utf8');
  assert.doesNotMatch(html,/id="new-batch-button"|id="dashboard-new"|id="new-breaking-button"|id="batch-dialog"|data-close-batch-dialog/,'顶部、工作台、更多菜单与全局新建批次弹窗均已移除');
  assert.doesNotMatch(html,/新建今日批次/,'快捷键说明不再列出新建今日批次');
  assert.match(html,/id="curated-batch-dialog"[\s\S]*id="curated-batch-form"/,'热点雷达的创作记录表单保留');
  assert.match(html,/id="breaking-batch-dialog"[\s\S]*id="breaking-batch-form"/,'突发快评表单保留给雷达入口使用');
  assert.doesNotMatch(main,/id: "new-batch"|new-batch-button|isDailyBriefView|command === "new-batch"/,'命令面板与桌面命令不再提供全局新建批次');
  assert.match(main,/event\.key\.toLowerCase\(\) === "n"\) \{\s*event\.preventDefault\(\);\s*\/\/ 创作记录统一从热点雷达创建[\s\S]*?return;\s*\}/,'Ctrl+N 不再触发新建记录，只阻止默认新窗口');
  assert.doesNotMatch(drawer,/openNewBatch|function createBatch|new-batch-button|dashboard-new|new-breaking-button|#batch-form/,'通用新建批次弹窗的 JS 创建与绑定均已移除');
  assert.match(html,/id="record-empty"[\s\S]*?data-go="radar">去热点雷达/,'无创作记录时引导到热点雷达');
  assert.match(dashboard,/record-empty/);
  assert.match(firstRun,/data-first-run-route="radar">去热点雷达开始创作/, '首次使用向导引导到热点雷达');
  assert.match(firstRun,/还没有创作记录，去热点雷达选事件后建立/);
  assert.doesNotMatch(desktop,/new-batch|新建今日批次/,'桌面原生菜单不再提供新建批次');
  assert.doesNotMatch(office,/new-batch-button/, '移除顶部新建批次按钮的死样式');
  assert.doesNotMatch(css,/new-batch-button/);
  assert.match(radar,/data-curated-basket[\s\S]*建立创作记录/,'热点雷达保留创作记录创建入口');
  assert.match(radar,/data-curated-event/);
});

test('热点雷达是默认首页，三主模块与记录工作壳保留原有继续入口',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const main=fs.readFileSync(new URL('../public/src/main.js',import.meta.url),'utf8');
  const radar=fs.readFileSync(new URL('../public/src/views/radar.js',import.meta.url),'utf8');
  const desktop=fs.readFileSync(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  assert.match(html,/<button class="module-nav-item active" type="button" data-module-target="radar" data-route="radar" aria-current="page">/,'侧栏默认选中热点雷达');
  assert.ok(html.indexOf('data-module-target="radar"')<html.indexOf('data-module-target="records"'),'导航顺序热点雷达在创作记录之前');
  assert.ok(html.indexOf('data-module-target="records"')<html.indexOf('data-module-target="artifacts"'),'创作记录排在产物管理之前');
  assert.match(html,/<h1 id="page-title">素材中心<\/h1>/,'初始页面标题为素材中心');
  assert.match(html,/<section class="view active" id="view-radar"/,'初始激活视图为热点雷达');
  assert.match(html,/<section class="view" id="view-dashboard">/,'创作总览保留但不再是初始激活视图');
  assert.match(main,/const current = view === "models" \? "logs" : \(view in titles \? route : "radar"\)/,'无 hash / 未知路由回落热点雷达');
  assert.match(main,/const routes = \{ "1": "radar", "2": "batches", "3": "sources", "4": "editor" \}/,'Ctrl+1 指向热点雷达');
  assert.match(main,/\{ id: "radar", label: "热点雷达", group: "工作区", shortcut: "Ctrl 1"/,'命令面板首页项为热点雷达');
  assert.match(desktop,/\{ label: '热点雷达', accelerator: 'CmdOrCtrl\+1', click: \(\) => sendDesktopCommand\('radar'\) \}/,'桌面菜单 Ctrl+1 指向热点雷达');
  assert.match(desktop,/\{ label: '创作总览', click: \(\) => sendDesktopCommand\('dashboard'\) \}/,'桌面菜单仍可进入创作总览');
  assert.match(radar,/import \{state\} from "\.\.\/core\/state\.js"/);
  assert.match(radar,/const currentBatch=state\.overview\?\.latest\|\|null/);
  assert.match(radar,/data-continue-batch="\$\{esc\(currentBatch\.id\)\}"/,'雷达工具栏提供继续当前批次入口');
  assert.match(radar,/if\(d\.continueBatch\)\{[\s\S]*?await openBatch\(d\.continueBatch\)/, '继续当前批次可打开批次抽屉');
  assert.match(html,/素材中心（首页）[\s\S]*Ctrl[\s\S]*1/,'快捷键说明同步首页为素材中心');
});

test('autonomous writing uses the same creation configuration interaction as hotspot articles',()=>{
  assert.match(html,/id="tutorial-creation-skill-settings"/);
  assert.match(html,/id="tutorial-skill-summary"/);
  assert.match(html,/id="reset-tutorial-skills"/);
  assert.match(html,/id="close-tutorial-skills"/);
  assert.match(html,/选择主写与加工方式/);
  assert.match(tutorial,/function updateTutorialSkillSummary/);
  assert.match(tutorial,/stage-skills-loaded/);
  assert.match(tutorial,/removeAttribute\("open"\)/);
});
