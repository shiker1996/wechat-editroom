import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { skipBrowser } from './helpers/tiers.mjs';

const execFileAsync = promisify(execFile);
const normalizer = fileURLToPath(new URL('../skills/wechat-html-normalizer/scripts/normalize-html.mjs', import.meta.url));

test('HTML 内联化等待本地资源，不依赖持续请求的网络空闲', { timeout: 60000 }, async (t) => {
  if (skipBrowser(t)) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'html-normalizer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'draft.html');
  const output = path.join(root, 'final.html');
  fs.writeFileSync(path.join(root, 'local.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(root, 'local.css'), 'p{color:rgb(12,34,56)}');
  fs.writeFileSync(input, `<!doctype html><html><head>
    <link rel="stylesheet" href="local.css">
    <script>setInterval(() => { const image = new Image(); image.src = 'https://example.invalid/beat?' + Date.now(); }, 100);</script>
    </head><body><article><p>正文</p><img loading="lazy" src="local.png" alt="本地图"></article></body></html>`);
  await execFileAsync(process.execPath, [normalizer, input, output], { timeout: 45000, windowsHide: true });
  const html = fs.readFileSync(output, 'utf8');
  assert.match(html, /正文/);
  assert.match(html, /color:rgb\(12, 34, 56\)/);
  assert.match(html, /src="local\.png"/);
  assert.doesNotMatch(html, /<script\b|<style\b|<div\b/i);
});
