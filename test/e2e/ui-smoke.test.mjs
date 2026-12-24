import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function json(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function startUiServer(t) {
  const capturedMaterials = [];
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/models") return json(response, 200, []);
      if (url.pathname === "/api/overview") return json(response, 200, {
        current: { sourceTotal: 0, sourceOk: 0, pendingArticleCandidates: 0, blockedBriefs: 0, failedRuns: 0 },
        latest: null,
        sourceHealth: [],
        efficiency: {},
        efficiencyBaseline: {},
        articleInProgress: 0,
        socialInProgress: 0,
        hotspots: 0,
        artifacts: 0,
      });
      if (url.pathname === "/api/batches") return json(response, 200, []);
      if (url.pathname === "/api/jobs") return json(response, 200, []);
      if (url.pathname === "/api/content-columns") return json(response, 200, []);
      if (url.pathname === "/api/writing-materials") {
        if (request.method === "POST") {
          const payload = JSON.parse(await readBody(request));
          capturedMaterials.push(payload);
          return json(response, 201, { id: capturedMaterials.length, ...payload });
        }
        return json(response, 200, capturedMaterials);
      }
      if (url.pathname === "/api/security/session") return json(response, 200, { csrfToken: "ui-smoke-token" });
      return json(response, 200, {});
    }

    const relativePath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const filePath = path.resolve(publicRoot, `.${relativePath}`);
    if (filePath !== publicRoot && !filePath.startsWith(`${publicRoot}${path.sep}`)) {
      response.writeHead(403); response.end("Forbidden"); return;
    }
    try {
      const body = fs.readFileSync(filePath);
      response.writeHead(200, { "content-type": contentTypes[path.extname(filePath)] || "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404); response.end("Not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, capturedMaterials };
}

test("浏览器 UI Smoke：首屏可进入素材入箱并快速保存素材", async (t) => {
  const { url, capturedMaterials } = await startUiServer(t);
  const browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));

  // 工作台启动后会按固定间隔轮询任务状态，因此不能用 networkidle0 作为首屏完成条件。
  await page.goto(`${url}/#dashboard`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.getElementById("page-title")?.textContent === "创作记录");

  await page.click('.module-nav-item[data-module-target="radar"]');
  await page.waitForFunction(() => document.querySelector("#view-radar.view.active") !== null);
  await page.click('#module-tabs [data-go="material-inbox"]');
  try {
    await page.waitForSelector("#material-list .empty-state");
  } catch (error) {
    const state = await page.evaluate(() => ({
      title: document.getElementById("page-title")?.textContent,
      hash: location.hash,
      active: document.getElementById("view-material-inbox")?.className,
      materialList: document.getElementById("material-list")?.innerHTML,
      go: typeof window.go,
      readyState: document.readyState,
    }));
    error.message += `; browser state: ${JSON.stringify(state)}; page errors: ${pageErrors.map((item) => item.message).join(" | ")}`;
    throw error;
  }
  assert.equal(await page.$eval("#page-title", (node) => node.textContent), "热点雷达");
  assert.equal(await page.$eval('.module-nav-item[data-module-target="radar"]', (node) => node.classList.contains("active")), true);
  assert.equal(await page.$eval('#module-tabs [data-go="material-inbox"]', (node) => node.getAttribute("aria-selected")), "true");
  await page.waitForFunction(() => document.getElementById("view-material-inbox")?.classList.contains("active"));

  await page.click('summary[aria-label="更多操作"]');
  await page.click("#quick-material-button");
  assert.equal(await page.$eval("#quick-material-dialog", (dialog) => dialog.open), true);
  await page.type('#quick-material-form [name="title"]', "UI Smoke 素材");
  await page.type('#quick-material-form [name="rawText"]', "验证从工作台进入素材入箱并保存真实片段。");
  const saveResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/writing-materials') && response.request().method() === 'POST' && response.ok(),
    { timeout: 15000 },
  );
  await page.click('#quick-material-form button[type="submit"]');
  await saveResponse;
  try {
    await page.waitForFunction(() => !document.getElementById("quick-material-dialog")?.open, { timeout: 15000 });
  } catch (error) {
    error.message += `; quick state: ${JSON.stringify(await page.evaluate(() => ({ open: document.getElementById("quick-material-dialog")?.open, submitDisabled: document.querySelector("#quick-material-form button[type=submit]")?.disabled })))}; captured: ${JSON.stringify(capturedMaterials)}; page errors: ${pageErrors.map((item) => item.message).join(" | ")}`;
    throw error;
  }
  await page.waitForSelector("#material-list .material-card");
  await page.type("#material-search", "UI Smoke");
  assert.equal(await page.$$eval("#material-list .material-card", (cards) => cards.length), 1);
  assert.equal(await page.$eval(".creator-columns", (details) => details.open), false);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.waitForSelector("#mobile-rail-toggle", { visible: true });
  await page.click("#mobile-rail-toggle");
  await page.waitForFunction(() => document.body.classList.contains("mobile-rail-open"));
  await page.waitForFunction(() => {
    const rail = document.querySelector(".rail");
    const radar = rail?.querySelector('.module-nav-item[data-module-target="radar"]');
    if (!rail || !radar) return false;
    const railRect = rail.getBoundingClientRect();
    const radarRect = radar.getBoundingClientRect();
    return railRect.left >= -0.5
      && radarRect.width > 0
      && document.elementFromPoint(radarRect.left + 12, radarRect.top + radarRect.height / 2)?.closest(".module-nav-item") === radar;
  });
  await page.click('.module-nav-item[data-module-target="records"]');
  await page.waitForFunction(() => !document.body.classList.contains("mobile-rail-open"));
  await page.waitForFunction(() => ["#record-workspace", "#record-empty"].some(selector => { const node = document.querySelector(selector); return node && !node.hidden; }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal(await page.$eval('.module-nav-item[data-module-target="settings"]', (node) => node.classList.contains("active")), false);
  await page.evaluate(() => window.go("sources"));
  assert.equal(await page.$eval('.module-nav-item[data-module-target="settings"]', (node) => node.getAttribute("aria-current")), "page");
  assert.equal(await page.$eval('#module-tabs [data-go="sources"]', (node) => node.getAttribute("aria-selected")), "true");
  await page.evaluate(() => window.go("dashboard"));
  assert.equal(await page.$eval('.module-nav-item[data-module-target="settings"]', (node) => node.classList.contains("active")), false);

  assert.deepEqual(capturedMaterials, [{
    sourceType: "conversation",
    capturedAt: new Date().toISOString().slice(0, 10),
    title: "UI Smoke 素材",
    rawText: "验证从工作台进入素材入箱并保存真实片段。",
    tags: [],
  }]);
  assert.deepEqual(pageErrors, []);
});
