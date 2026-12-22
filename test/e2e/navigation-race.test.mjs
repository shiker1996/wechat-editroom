import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startWorkbench, writeFixtureConfig } from './support/workbench-process.mjs';

test('首屏加载期间的导航不会被旧的默认路由覆盖', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'navigation-race-'));
  const workspaceRoot = path.join(root, 'workspace');
  const configRoot = path.join(root, 'config');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  writeFixtureConfig(configRoot, { rsshub: { keepAlive: false } });
  let workbench, browser;
  try {
    workbench = await startWorkbench({ projectRoot: path.resolve(import.meta.dirname, '../..'), workspaceRoot, configRoot, port: 0 });
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    let heldRequest;
    const intercepted = new Promise(resolve => {
      page.on('request', request => {
        if (!heldRequest && new URL(request.url()).pathname === '/api/overview') {
          heldRequest = request;
          resolve();
        } else {
          request.continue().catch(() => {});
        }
      });
    });
    await page.goto(workbench.baseUrl, { waitUntil: 'domcontentloaded' });
    await intercepted;
    await page.waitForFunction(() => typeof window.go === 'function');
    await page.evaluate(() => window.go('dashboard'));
    await heldRequest.continue();
    await new Promise(resolve => setTimeout(resolve, 1000));
    const state = await page.evaluate(() => ({
      hash: location.hash,
      active: document.querySelector('.view.active')?.id,
    }));
    assert.deepEqual(state, { hash: '#dashboard', active: 'view-dashboard' });
  } finally {
    if (browser) await browser.close();
    if (workbench) await workbench.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
