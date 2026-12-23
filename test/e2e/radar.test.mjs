import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { Store } from '../../server/platform/core/store.mjs';
import { setCredentialFields } from '../../server/platform/tools/remote-credentials.mjs';
import { startFakeModel } from './support/fake-upstreams.mjs';
import { startWorkbench, writeFixtureConfig } from './support/workbench-process.mjs';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const ingestToken = 'radar-e2e-token';

function accountContextFixture() {
  return {
    name: '雷达 E2E 测试号',
    description: '写给关注 AI 产品与开发者工具的读者',
    readerProfile: 'AI 产品经理、独立开发者和工程团队',
    contentPillars: ['AI 产品', '商业变化'],
    editorialCategories: [
      { name: 'AI产品', description: '产品发布与实际体验' },
      { name: '商业变化', description: '公司经营与组织调整' },
    ],
  };
}

async function ingest(baseUrl, items, role = 'fact') {
  const session = await (await fetch(`${baseUrl}/api/security/session`)).json();
  const response = await fetch(`${baseUrl}/api/radar/ingest`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ingestToken}`, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'wechat', sourceId: 'radar-e2e', sourceName: '雷达 E2E 来源', role, items }),
  });
  const text = await response.text();
  assert.equal(response.status, 202, `雷达入库失败：HTTP ${response.status} ${text}`);
  return JSON.parse(text);
}

async function waitForInference(workbench, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await workbench.api('/api/radar/queue');
    if (!last.active && last.last?.status === 'failed') throw new Error(`雷达分析队列失败：${last.last.error}`);
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待雷达分析队列超时：${JSON.stringify(last)}`);
}

function fixtureConfig(model, root) {
  return {
    collection: { ingestToken },
    radar: { budget: { minute: 120, hour: 600, day: 2000 } },
    rsshub: { keepAlive: false, rootDir: path.join(root, 'rsshub'), baseUrl: 'http://127.0.0.1:1' },
    llm: {
      defaultProvider: 'fixture',
      providers: {
        fixture: {
          label: 'Radar E2E Fixture',
          baseUrl: model.baseUrl,
          protocol: 'chat_completions',
          model: 'fixture',
          apiKeyEnv: 'E2E_FIXTURE_KEY',
          contextWindow: 32000,
          maxOutputTokens: 16000,
          supportsJsonMode: true,
          supportsNativeTools: true,
          supportsThinkingToggle: true,
          enabled: true,
        },
      },
    },
  };
}

function cardState() {
  return [...document.querySelectorAll('#radar-event-drawer .radar-event-card')].map((card) => ({
    id: card.dataset.eventCard,
    title: card.querySelector('h3')?.textContent?.trim() || '',
    text: card.innerText,
    suggestion: card.querySelector('.radar-suggestion')?.textContent?.trim() || '',
    heat: card.querySelector('.radar-heat strong')?.textContent?.trim() || '',
    value: card.querySelector('.radar-value-score strong')?.textContent?.trim() || '',
    valueNote: card.querySelector('.radar-value-score small')?.textContent?.trim() || '',
    followed: card.querySelector('[data-follow]')?.getAttribute('aria-pressed') === 'true',
    useful: card.querySelector('[data-feedback="useful"]')?.getAttribute('aria-pressed') === 'true',
    progress: card.querySelector('.radar-progress')?.innerText || '',
    topics: [...card.querySelectorAll('.radar-topic')].map((node) => ({
      title: node.querySelector('h4')?.textContent?.trim() || '',
      selected: node.classList.contains('is-selected'),
      button: node.querySelector('[data-topic-select]')?.textContent?.trim() || '',
    })),
  }));
}

test('热点雷达浏览器闭环：采集入队自动推荐、反馈、关注进展、选题篮与专题交接', { timeout: 120_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-e2e-'));
  const workspaceRoot = path.join(root, 'workspace');
  const configRoot = path.join(root, 'config');
  const diagnosticsDir = path.join(projectRoot, '.codex-test-tmp', 'radar-e2e-diagnostics');
  fs.rmSync(diagnosticsDir, { recursive: true, force: true });
  fs.mkdirSync(diagnosticsDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceRoot, 'data', 'source-cache'), { recursive: true });
  fs.mkdirSync(path.join(workspaceRoot, 'data', 'installed-skills'), { recursive: true });
  fs.writeFileSync(path.join(workspaceRoot, 'data', 'skill-packages.json'), JSON.stringify({ schemaVersion: 1, packages: {}, entryDefaults: {}, stageDefaults: {} }, null, 2));
  fs.cpSync(path.join(projectRoot, 'skills'), path.join(workspaceRoot, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(workspaceRoot, 'account-context.json'), JSON.stringify(accountContextFixture(), null, 2));
  const seed = new Store(path.join(workspaceRoot, 'data', 'workbench.db'));
  try {
    seed.upsertCollectionSource({ pluginId: 'x-search-collector', pluginVersion: '2.0.0', sourceType: 'x', sourceKey: 'x:fixed:AI radar:Latest', label: 'X · E2E 启用', config: { mode: 'fixed', query: 'AI radar', searchType: 'Latest', limit: 10, maxAgeHours: 168 }, enabled: true, origin: 'test' });
    seed.upsertCollectionSource({ pluginId: 'wechat-account-collector', pluginVersion: '1.0.0', sourceType: 'wechat', sourceKey: 'wechat:ghid:e2e', label: '微信公众号 · E2E 启用', config: { identifier: 'e2e', identifierType: 'ghid', limit: 10, maxAgeHours: 168 }, enabled: true, origin: 'test' });
    seed.upsertCollectionSource({ pluginId: 'reddit-collector', pluginVersion: '1.0.0', sourceType: 'reddit', sourceKey: 'reddit:r/e2e-paused', label: 'r/E2E 停用', config: { subreddit: 'e2e-paused', sort: 'hot', limit: 10 }, enabled: false, origin: 'test' });
  } finally {
    seed.close();
  }

  const model = await startFakeModel({ radarDelayMs: 800 });
  let workbench;
  let browser;
  try {
    writeFixtureConfig(configRoot, fixtureConfig(model, root));
    setCredentialFields(configRoot, 'fixture', 'model-provider-fixture', { apiKey: 'fixture-key' });
    setCredentialFields(configRoot, 'fixture', 'model-connection-fixture', { apiKey: 'fixture-key' });
    workbench = await startWorkbench({ projectRoot, workspaceRoot, configRoot, port: 0 });
    const publishedAt = new Date(Date.now() - 2 * 3600000).toISOString();
    const initialItems = [
      { title: '星河科技发布桌面助手 1.0', url: 'https://radar-e2e.example/a', summary: '星河科技发布桌面助手 1.0，新增离线整理与任务看板。', publishedAt },
      { title: '星河科技发布桌面助手 1.0，现已开放下载', url: 'https://radar-e2e.example/b', summary: '星河科技发布桌面助手 1.0，官方开放下载并公布定价。', publishedAt },
      { title: '远山零售裁撤旧业务并重组团队', url: 'https://radar-e2e.example/c', summary: '远山零售裁撤旧业务并重组团队，涉及组织调整。', publishedAt },
    ];
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    const pageErrors = [];
    const consoleErrors = [];
    const failedRequests = [];
    const httpErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.location()?.url?.endsWith('/favicon.ico')) consoleErrors.push(message.text());
    });
    page.on('requestfailed', (request) => {
      if (['document', 'script', 'stylesheet', 'xhr', 'fetch'].includes(request.resourceType())) failedRequests.push(`${request.method()} ${request.url()}`);
    });
    page.on('response', async (response) => {
      if (response.status() >= 400 && response.url().includes('/api/')) {
        let body = '';
        try { body = (await response.text()).slice(0, 1000); } catch {}
        httpErrors.push({ status: response.status(), method: response.request().method(), url: response.url(), body });
      }
    });

    const attachDiagnostics = async () => {
      const screenshot = path.join(diagnosticsDir, 'radar-e2e-failure.png');
      if (page && !page.isClosed()) await page.screenshot({ path: screenshot, fullPage: true }).catch(() => {});
      fs.writeFileSync(path.join(diagnosticsDir, 'radar-e2e-failure.json'), JSON.stringify({
        url: page.isClosed() ? '' : page.url(), pageErrors, consoleErrors, failedRequests,
        httpErrors, toast: await page.evaluate(() => document.querySelector('#toast')?.textContent || '').catch(() => ''),
        radarText: await page.evaluate(() => document.querySelector('#view-radar')?.innerText?.slice(0, 4000) || '').catch(() => ''),
        model: model.requests.map((request) => request.replayId), logs: workbench.logs,
      }, null, 2));
      return screenshot;
    };
    const openEventByIndex = async (index = 0) => {
      await page.evaluate((rowIndex) => {
        const row = [...document.querySelectorAll('#view-radar .radar-news-item')][rowIndex];
        if (!row) throw new Error('资讯行尚未渲染');
        row.click();
      }, index);
      await page.waitForFunction(() => document.querySelector('#radar-event-drawer')?.open === true
        && document.querySelector('#radar-event-drawer .radar-event-card') !== null, { timeout: 15000 });
    };
    const closeEventDrawer = async () => {
      if (await page.evaluate(() => document.querySelector('#radar-event-drawer')?.open === true)) {
        await page.click('#radar-event-drawer [data-close-event-drawer]');
        await page.waitForFunction(() => document.querySelector('#radar-event-drawer')?.open !== true, { timeout: 10000 });
      }
    };

    try {
    await page.goto(`${workbench.baseUrl}/#radar`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#view-radar.view.active .radar-hero h2') !== null, { timeout: 30000 });
    await page.evaluate(() => {
      const guide = document.querySelector('#first-run-dialog');
      if (guide?.open) guide.querySelector('[data-first-run-later]')?.click();
    });
    await page.waitForSelector('#view-radar .radar-empty', { visible: true, timeout: 15000 });
    const contextInitial = await page.evaluate(() => {
      const details = document.querySelector('#view-radar .radar-context-details');
      return { exists: Boolean(details), open: details?.open === true, summary: details?.querySelector('summary')?.innerText || '' };
    });
    assert.equal(contextInitial.exists, true, '列表口径与统计应存在');
    assert.equal(contextInitial.open, false, '列表口径与统计默认折叠');
    assert.match(contextInitial.summary, /列表口径与统计/);
    assert.match(contextInitial.summary, /展开说明/);
    assert.equal((await page.$$('#view-radar [data-pipeline], #view-radar [data-analyze], #view-radar [data-evaluate]')).length, 0, '正常状态不再显示手动 AI 按钮');
    assert.equal(model.requests.length, 0, '打开、浏览和拉取列表不应调用模型');
    assert.equal((await page.$$('#view-radar .radar-news-item, #view-radar .radar-event-card')).length, 0);
    const sourceStatus = await workbench.api('/api/radar/sources');
    // 采集设置已统一迁入采集源管理页，雷达页不再展示。
    await page.evaluate(() => window.go('sources'));
    await page.waitForFunction(() => document.querySelectorAll('#view-sources.view.active .source-radar-settings').length > 0, { timeout: 30000 });
    const sourceRows = await page.evaluate(() => [...document.querySelectorAll('#view-sources .source-radar-settings')].map((row) => ({
      key: row.querySelector("[data-source-mode]")?.dataset.sourceMode,
      inactive: row.querySelector('[data-source-mode]')?.disabled === true,
      modeDisabled: row.querySelector('[data-source-mode]')?.disabled === true,
      roleDisabled: row.querySelector('[data-source-role]')?.disabled === true,
      refreshDisabled: row.querySelector('[data-radar-refresh]')?.disabled === true,
      text: row.innerText,
    })));
    assert.equal(sourceRows.length, sourceStatus.sources.length, '采集源管理中的雷达采集设置应展示接口返回的全部采集源');
    for (const key of ['x:fixed:AI radar:Latest', 'wechat:ghid:e2e']) {
      const row = sourceRows.find(item => item.key === key);
      assert.ok(row, `应展示已启用的内置来源 ${key}`);
      assert.equal(row.inactive, false);
      assert.equal(row.modeDisabled, false);
      assert.equal(row.refreshDisabled, false);
    }
    const paused = sourceRows.find(item => item.key === 'reddit:r/e2e-paused');
    assert.ok(paused, '停用来源也应可见');
    assert.equal(paused.inactive, true);
    assert.equal(paused.modeDisabled, true);
    assert.equal(paused.roleDisabled, true);
    assert.equal(paused.refreshDisabled, true);
    assert.match(paused.text, /已停用/);
    await page.evaluate(() => window.go('radar'));
    await page.waitForFunction(() => document.querySelector('#view-radar.view.active .radar-empty') !== null, { timeout: 30000 });
    assert.equal((await page.$$('#view-radar .radar-settings, #view-radar .radar-source')).length, 0, '雷达页不再保留采集设置面板与来源行');
    assert.equal(await page.$eval('#view-radar [data-go="sources"]', (node) => node.textContent.trim()), '采集源与雷达设置 →');

      // 采集只负责生产入队；浏览器不点击任何 AI 按钮，后台消费者自动归组并评分。
      const firstIngest = await ingest(workbench.baseUrl, initialItems);
      assert.equal(firstIngest.added, 3);
      assert.equal(firstIngest.queue.active, true);
      assert.ok(firstIngest.queue.running?.kind === 'analyze' || firstIngest.queue.queued?.some(job => job.kind === 'analyze'));
      await page.click('#view-radar [data-reload]');
      await page.waitForSelector('#view-radar [data-radar-activity]:not([hidden])', { visible: true, timeout: 5000 });
      assert.match(await page.$eval('#view-radar [data-radar-activity]', node => node.innerText), /AI 分析队列正在执行|等待处理/);
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length === 2, { timeout: 30000 });
      assert.equal(await page.$eval('#view-radar [data-radar-activity]', node => node.hidden), true);
      const listRows = await page.evaluate(() => [...document.querySelectorAll('#view-radar .radar-news-item')].map((row) => ({
        id: row.dataset.openEvent,
        title: row.querySelector('.radar-news-title')?.textContent?.trim() || '',
        text: row.innerText,
        buttons: row.querySelectorAll('button').length,
        hasOriginalTitle: !!row.querySelector('.radar-event-original-title'),
        hasEvidence: !!row.querySelector('.radar-evidence'),
        hasActions: !!row.querySelector('.radar-event-actions'),
        trend: row.querySelector('.radar-news-trend')?.innerText?.trim() || '',
        hasTrendSpark: !!row.querySelector('.radar-news-trend svg'),
        unverified: row.querySelector('.radar-news-meta .is-unverified')?.textContent?.trim() || '',
      })));
      assert.equal(listRows.length, 2);
      assert.match(listRows[0].title, /^固定来源条目可进入文章验证链路：/);
      assert.match(listRows[0].title, /桌面助手/);
      assert.equal(listRows[0].buttons, 0, '资讯行只展示事件信息，不承载操作按钮');
      assert.equal(listRows[0].hasOriginalTitle, false, '素材原标题应在事件抽屉中');
      assert.equal(listRows[0].hasEvidence, false, '证据素材应在事件抽屉中');
      assert.equal(listRows[0].hasActions, false, '创作/反馈操作应在事件抽屉中');
      assert.ok(listRows[0].trend.length > 0 && listRows[0].hasTrendSpark, '资讯行应展示热度变化趋势与迷你折线');
      assert.equal(listRows[0].unverified, '未核实 1', '资讯行应提示事件卡里的未核实项数量');
      const initialRecommended = await workbench.api('/api/radar/items?mode=recommend&page=0');
      assert.equal(initialRecommended.recommendedCount, 2);
      assert.equal(initialRecommended.recommendMinScore, 60);
      assert.deepEqual(Object.fromEntries(initialRecommended.categoryFacets.map(item => [item.name, item.count])), { AI产品: 1, 商业变化: 1 });
      // 首次从 #radar 进入时点击分类必须保留筛选并展示响应数据，不能被后续渲染/自动刷新重置回全部分类。
      const categoryChips = await page.evaluate(() => [...document.querySelectorAll('#view-radar [data-category]')].map((button) => ({ value: button.dataset.category, active: button.classList.contains('primary-button') })));
      const pickedCategory = categoryChips.find((chip) => chip.value);
      assert.ok(pickedCategory, '应展示分类筛选');
      await page.evaluate((value) => {
        [...document.querySelectorAll('#view-radar [data-category]')].find((button) => button.dataset.category === value)?.click();
      }, pickedCategory.value);
      await page.waitForFunction((value) => document.querySelector('#view-radar [data-category].primary-button')?.dataset.category === value, { timeout: 10000 }, pickedCategory.value);
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length >= 1, { timeout: 15000 });
      assert.equal(await page.evaluate(() => location.hash), '#radar', '分类筛选不改写雷达路由 hash');
      assert.equal(await page.$eval('#view-radar [data-category].primary-button', (node) => node.dataset.category), pickedCategory.value, '首次进入点击分类后保持选中并展示筛选结果');
      await page.click('#view-radar [data-category=""]');
      await page.waitForFunction(() => document.querySelector('#view-radar [data-category].primary-button')?.dataset.category === '' && document.querySelectorAll('#view-radar .radar-news-item').length === 2, { timeout: 15000 });
      await openEventByIndex(0);
      let cards = await page.evaluate(cardState);
      assert.match(cards[0].title, /桌面助手/);
      assert.match(cards[0].title, /^固定来源条目可进入文章验证链路：/, '事件列表主标题优先使用事件卡结论，素材原标题保留为次要信息');
      assert.equal(cards[0].suggestion, '深度体验');
      assert.ok(Number(cards[0].heat) < 60, '纯事实来源不应产生高热度');
      assert.equal(cards[0].value, '82');
      assert.match(cards[0].text, /AI产品/);
      assert.equal(await page.$$eval('#radar-event-drawer [data-enrich]', nodes => nodes.length),1);
      assert.ok(await page.$$eval('#radar-event-drawer .radar-reading-links a', nodes => nodes.length>0));
      assert.equal(await page.$eval('#radar-event-drawer .radar-event-brief details', node => node.open), true, '事件抽屉默认展开事实、时间线与未核实项');
      assert.equal(await page.$eval('#radar-event-drawer .radar-value-detail', node => node.open), true, '事件抽屉默认展开创作价值明细');
      assert.equal(await page.$eval('#radar-event-drawer .radar-heat-panel', node => node.className.includes('is-')), true, '事件抽屉展示热度趋势面板');
      assert.ok(await page.$eval('#radar-event-drawer .radar-heat-panel .radar-heat-spark', node => node.getBoundingClientRect().width > 20), '热度趋势面板包含迷你趋势图');
      assert.match(await page.$eval('#radar-event-drawer .radar-boundary .is-unverified li', node => node.textContent), /具体性能数据尚未核实/);
      const boundaryMark = await page.$eval('#radar-event-drawer .radar-boundary .radar-boundary-mark', node => {
        const style = getComputedStyle(node);
        return { width: style.width, border: style.borderTopWidth, radius: style.borderRadius };
      });
      assert.ok(parseFloat(boundaryMark.width) > 0 && parseFloat(boundaryMark.border) > 0 && boundaryMark.radius !== '0px', '未核实项使用独立的证据边界样式标记');
      assert.deepEqual(model.requests.slice(0, 5).map((request) => request.replayId), ['radar-facts', 'radar-relations', 'radar-catalog-tags', 'event-card', 'radar-value'], '首次分析先完成归组与近期事件标签/事件卡，再计算创作价值');
      const firstEventId = cards[0].id;
      assert.match(firstEventId, /^radar-/);
      await closeEventDrawer();
      await openEventByIndex(1);
      cards = await page.evaluate(cardState);
      assert.equal(cards[0].value, '62');
      assert.equal(cards[0].suggestion, '可以创作');
      await closeEventDrawer();

      // 热榜内切换排序：URL/请求/摘要与按钮选中态必须一起切到 rising。
      await page.click('#view-radar [data-tab="hot"]');
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length === 2
        && document.querySelector('#view-radar [data-hot-sort="hot"]')?.classList.contains('primary-button'), { timeout: 15000 });
      await page.click('#view-radar [data-hot-sort="rising"]');
      await page.waitForFunction(() => document.querySelector('#view-radar [data-hot-sort="rising"]')?.classList.contains('primary-button')
        && document.querySelector('#view-radar [data-tab="hot"]')?.getAttribute('aria-pressed') === 'true'
        && location.hash === '#radar/rising', { timeout: 15000 });
      await page.click('#view-radar .radar-context-details > summary');
      await page.waitForFunction(() => document.querySelector('#view-radar .radar-context-details')?.open === true);
      const risingState = await page.evaluate(() => ({
        hash: location.hash,
        hotSelected: document.querySelector('#view-radar [data-hot-sort="hot"]')?.classList.contains('primary-button'),
        risingSelected: document.querySelector('#view-radar [data-hot-sort="rising"]')?.classList.contains('primary-button'),
        context: document.querySelector('#view-radar .radar-context')?.innerText || '',
      }));
      assert.equal(risingState.hash, '#radar/rising');
      assert.equal(risingState.hotSelected, false);
      assert.equal(risingState.risingSelected, true, '升温最快按钮点击后应保持选中态');
      assert.match(risingState.context, /按最近一次记录的热度增量排序/);
      await page.click('#view-radar [data-hot-sort="hot"]');
      await page.waitForFunction(() => document.querySelector('#view-radar [data-hot-sort="hot"]')?.classList.contains('primary-button')
        && location.hash === '#radar/hot', { timeout: 15000 });
      await page.click('#view-radar [data-tab="recommend"]');
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length === 2
        && document.querySelector('#view-radar [data-tab="recommend"]')?.getAttribute('aria-pressed') === 'true', { timeout: 15000 });
      await openEventByIndex(0);

      // 关注事件后加入同一事件的后续报道，归组后应以“新进展”提示。
      await page.click('#radar-event-drawer .radar-event-card [data-follow="1"]');
      await page.waitForFunction(() => document.querySelector('#radar-event-drawer .radar-event-card [data-follow]')?.getAttribute('aria-pressed') === 'true');
      assert.equal((await workbench.api('/api/radar/items?mode=following&page=0')).total, 1);
      await closeEventDrawer();
      const progressIngested = await ingest(workbench.baseUrl, [
        { title: '星河科技回应桌面助手 1.0 的隐私争议', url: 'https://radar-e2e.example/d', summary: '星河科技回应桌面助手 1.0 的隐私争议，并公布数据保留说明。', publishedAt: new Date().toISOString() },
      ], 'opinion');
      assert.equal(progressIngested.added, 1);
      assert.equal(progressIngested.queue.active, true, '采集入库后应自动生产分析任务');
      await waitForInference(workbench, queue => !queue.active && queue.last?.status === 'completed' && queue.last.kind === 'evaluate');
      await page.waitForFunction(() => document.querySelector('#view-radar .radar-context')?.innerText.includes('4 条参与'), { timeout: 30000 });
      await page.click('#view-radar [data-tab="following"]');
      await page.waitForSelector('#view-radar .radar-news-item', { visible: true, timeout: 15000 });
      await openEventByIndex(0);
      await page.waitForSelector('#radar-event-drawer .radar-progress', { visible: true, timeout: 15000 });
      cards = await page.evaluate(cardState);
      assert.equal(cards.length, 1);
      assert.equal(cards[0].id, firstEventId, '增量归组后应保留事件身份，关注和进展提示不能丢');
      assert.match(cards[0].progress, /1 条新进展/);
      assert.match(cards[0].progress, /回应桌面助手 1\.0 的隐私争议/);

      // “跟进新进展”只把新素材带入原有突发专题表单，并保留事件关联。
      await page.click('#radar-event-drawer .radar-event-card [data-follow-up]');
      await page.waitForFunction(() => document.querySelector('#breaking-batch-dialog')?.open === true, { timeout: 15000 });
      let handoff = await page.evaluate(() => {
        const form = document.querySelector('#breaking-batch-form');
        return {
          title: form.elements.title.value,
          urls: form.elements.urls.value.split(/\r?\n/).filter(Boolean),
          note: form.elements.note.value,
          link: JSON.parse(form.elements.radarLink.value),
          tracks: [...form.querySelectorAll('input[name=requestedTrack]')].map((input) => ({
            value: input.value, checked: input.checked, disabled: input.disabled,
            width: input.getBoundingClientRect().width, height: input.getBoundingClientRect().height,
            labelHeight: input.closest('label')?.getBoundingClientRect().height || 0,
          })),
        };
      });
      assert.match(handoff.title, /^跟进｜/);
      assert.deepEqual(handoff.urls, ['https://radar-e2e.example/d']);
      assert.match(handoff.note, /回应桌面助手 1\.0 的隐私争议/);
      assert.deepEqual(handoff.link.eventIds, [firstEventId]);
      assert.equal(handoff.link.itemIds.length, 1);
      await page.click('#breaking-batch-dialog [data-close-breaking-dialog]');
      await page.waitForFunction(() => !document.querySelector('#breaking-batch-dialog')?.open);

      await page.click('#radar-event-drawer .radar-event-card [data-follow-seen]');
      await page.waitForFunction(() => document.querySelector('#radar-event-drawer .radar-progress') === null, { timeout: 15000 });
      let following = await workbench.api('/api/radar/items?mode=following&page=0');
      assert.equal(following.items[0].newProgress, false);
      assert.equal(following.progressCount, 0);

      // 事件证据变化后旧价值分自动重评，无需点击任何 AI 按钮。
      const autoReevaluated = (await workbench.api('/api/radar/items?mode=events&page=0')).items.find((event) => String(event.id) === firstEventId);
      assert.equal(autoReevaluated.valueStale, false);
      await closeEventDrawer();
      await page.click('#view-radar [data-tab="recommend"]');
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length === 2, { timeout: 15000 });
      await openEventByIndex(0);
      cards = await page.evaluate(cardState);
      assert.equal(cards[0].id, firstEventId);
      assert.equal(cards[0].value, '82');

      await page.click('#radar-event-drawer .radar-event-card [data-feedback="useful"]');
      await page.waitForFunction(() => {
        const card = document.querySelector('#radar-event-drawer .radar-event-card');
        return card?.querySelector('[data-feedback="useful"]')?.getAttribute('aria-pressed') === 'true'
          && card.querySelector('.radar-value-score small')?.textContent?.includes('推荐 84');
      }, { timeout: 15000 });
      let recommended = await workbench.api('/api/radar/items?mode=recommend&page=0');
      assert.equal(recommended.items[0].value.score, 82, '反馈只能校准推荐分，不能篡改原始创作价值');
      assert.equal(recommended.items[0].recommendScore, 84);
      assert.equal(recommended.items[0].feedback.verdict, 'useful');
      await waitForInference(workbench, queue => !queue.active && queue.last?.status === 'completed' && queue.last.kind === 'evaluate' && queue.last.reason === 'feedback');
      assert.equal((await workbench.api('/api/radar/items?mode=recommend&page=0')).items[0].recommendScore, 84, '反馈自动重评后保留推荐校准');

      await closeEventDrawer();
      await page.click('#view-radar .radar-category-chips [data-category="商业变化"]');
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length === 1
        && document.querySelector('#view-radar .radar-news-title')?.textContent?.includes('远山零售'), { timeout: 15000 });
      await page.click('#view-radar .radar-category-chips [data-category=""]');
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-news-item').length === 2, { timeout: 15000 });

      // 拆解多个选题，采纳其中一个后，该事件全部素材进入选题篮。
      await openEventByIndex(0);
      await page.click('#radar-event-drawer .radar-event-card [data-topics]');
      await page.waitForFunction(() => document.querySelectorAll('#radar-event-drawer .radar-event-card .radar-topic').length === 2, { timeout: 15000 });
      cards = await page.evaluate(cardState);
      assert.match(cards[0].topics[0].title, /实测 星河科技发布桌面助手 1\.0/);
      assert.equal(cards[0].topics[0].selected, false);
      await page.click('#radar-event-drawer .radar-event-card .radar-topic [data-topic-select]');
      await page.waitForFunction(() => document.querySelector('#radar-event-drawer .radar-topic.is-selected') !== null
        && document.querySelector('#view-radar [data-create]')?.textContent?.includes('3'), { timeout: 15000 });
      const basket = await workbench.api('/api/radar/items?mode=basket&page=0');
      assert.equal(basket.count, 3, '事件语料为 3 条：初报、开放下载报道与后续回应');
      assert.equal(basket.items.length, 3);
      assert.equal(basket.topics.length, 1);
      const selectedEvent = (await workbench.api('/api/radar/items?mode=events&page=0')).items.find((event) => String(event.id) === firstEventId);
      assert.equal(selectedEvent.topics.find((topic) => topic.selected).title, basket.topics[0].title);

      await closeEventDrawer();
      await page.click('#view-radar [data-tab="basket"]');
      await page.waitForFunction(() => document.querySelectorAll('#view-radar .radar-list .radar-material').length === 3, { timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('#view-radar [data-create]')?.disabled === false);
      await page.click('#view-radar [data-create]');
      await page.waitForFunction(() => document.querySelector('#breaking-batch-dialog')?.open === true, { timeout: 15000 });
      handoff = await page.evaluate(() => {
        const form = document.querySelector('#breaking-batch-form');
        return {
          title: form.elements.title.value,
          urls: form.elements.urls.value.split(/\r?\n/).filter(Boolean),
          note: form.elements.note.value,
          link: JSON.parse(form.elements.radarLink.value),
          tracks: [...form.querySelectorAll('input[name=requestedTrack]')].map((input) => ({
            value: input.value, checked: input.checked, disabled: input.disabled,
            width: input.getBoundingClientRect().width, height: input.getBoundingClientRect().height,
            labelHeight: input.closest('label')?.getBoundingClientRect().height || 0,
          })),
        };
      });
      assert.match(handoff.title, /^实测 星河科技发布桌面助手 1\.0/);
      assert.equal(handoff.urls.length, 3);
      assert.match(handoff.note, /^选题：/);
      assert.deepEqual(handoff.link.eventIds, [firstEventId]);
      assert.equal(handoff.link.itemIds.length, 3);
      assert.deepEqual(handoff.tracks.map((item) => [item.value, item.checked, item.disabled]), [['tool_cards', false, true], ['social_cards', true, false], ['micro_post', false, false]], '普通事件默认社交图文，贴文可选，工具图文仅对 GitHub 仓库开放');
      assert.ok(handoff.tracks.every((item) => item.width <= 24 && item.height <= 24 && item.labelHeight <= 32), '方向复选框应保持紧凑，不被弹窗文本输入样式拉成全宽');

      const createResponse = page.waitForResponse((response) => {
        const request = response.request();
        return request.method() === 'POST' && new URL(response.url()).pathname === '/api/batches/breaking';
      }, { timeout: 15000 });
      await page.click('#breaking-batch-form button[type="submit"]');
      const created = await createResponse;
      assert.equal(created.status(), 201);
      const batch = await created.json();
      assert.ok(batch.id);
      await page.waitForFunction(() => document.querySelector('#breaking-batch-dialog')?.open === false, { timeout: 15000 });

      const detail = await workbench.api(`/api/batches/${encodeURIComponent(batch.id)}`);
      assert.ok(detail.title.includes(handoff.title), '突发专题标题应保留选题标题');
      assert.equal(detail.hotspots.length, 1);
      assert.equal(detail.hotspots[0].materials.length, 3);
      const grouped = await workbench.api('/api/radar/items?mode=events&page=0');
      const linked = grouped.items.find((event) => String(event.id) === firstEventId);
      assert.equal(linked.authored, true);
      assert.ok(linked.linkedBatches.some((item) => item.id === batch.id && item.via === 'radar'));
      assert.equal((await workbench.api('/api/radar/items?mode=all&page=0')).items.length, 4, '建立专题不能删除或复制雷达素材');
      assert.deepEqual(model.requests.map((request) => request.replayId),
        ['radar-facts', 'radar-relations', 'radar-catalog-tags', 'event-card', 'radar-value', 'radar-facts', 'radar-relations', 'radar-catalog-tags', 'event-card', 'radar-value', 'radar-value', 'radar-topics'],
        '新素材自动触发归组与评估，反馈自动触发重评；选题拆解仍由按钮显式触发；关注、筛选和建专题不调用');

      // 访问过热雷达后切到任务日志，雷达样式不能凭 ID 优先级覆盖 .view 的隐藏规则。
      await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        return window.go('logs');
      });
      await page.waitForFunction(() => document.querySelector('#view-logs.view.active #log-list') !== null, { timeout: 15000 });
      const routed = await page.evaluate(() => ({
        hash: location.hash, title: document.querySelector('#page-title')?.textContent,
        activeViews: [...document.querySelectorAll('.view.active')].map(node => node.id),
        radarDisplay: getComputedStyle(document.querySelector('#view-radar')).display,
        logsDisplay: getComputedStyle(document.querySelector('#view-logs')).display,
        activeNav: [...document.querySelectorAll('.nav-item.active,.nav-utility.active')].map(node => node.dataset.view),
      }));
      assert.equal(routed.hash, '#logs');
      assert.equal(routed.title, '任务日志');
      assert.deepEqual(routed.activeViews, ['view-logs']);
      assert.deepEqual(routed.activeNav, ['logs']);
      assert.equal(routed.radarDisplay, 'none', '离开雷达后不能残留雷达内容');
      assert.notEqual(routed.logsDisplay, 'none');

      const unexpectedHttpErrors = httpErrors.filter((item) => !(
        item.status === 404 && item.method === 'GET'
        && new URL(item.url).pathname === `/api/batches/${batch.id}/breaking-analysis`
      ));
      // Opening a new breaking batch asks whether an analysis already exists.
      // "Not yet generated" is a normal first-open 404 handled by the drawer.
      const unexpectedConsoleErrors = consoleErrors.filter((message) => !(
        /status of 404/.test(message) && unexpectedHttpErrors.length === 0
      ));
      assert.deepEqual(pageErrors, [], `浏览器页面异常：${pageErrors.join(' | ')}`);
      assert.deepEqual(unexpectedHttpErrors, [], `接口返回错误：${JSON.stringify(unexpectedHttpErrors)}`);
      assert.deepEqual(unexpectedConsoleErrors, [], `浏览器控制台错误：${unexpectedConsoleErrors.join(' | ')}`);
      assert.deepEqual(failedRequests, [], `关键请求失败：${failedRequests.join(' | ')}`);
    } catch (error) {
      const screenshot = await attachDiagnostics().catch(() => null);
      error.message += `\n诊断截图：${screenshot}\n模型调用：${JSON.stringify(model.requests.map((request) => request.replayId))}\n服务日志：${workbench.logs.join('').slice(-4000)}`;
      throw error;
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (workbench) await workbench.close().catch(() => {});
    await model.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
