// 启动前环境检测：缺少必须依赖或配置时给出提示并以非零码退出。
// 硬性问题（阻断启动）标记 [错误]，可选问题（不阻断）标记 [警告]。
import fs from 'node:fs';
import { missingStartupDependencies } from './startup-dependencies.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const errors = [];
const warnings = [];

function configuredRsshubRoot(workspaceRoot) {
  const configPath = path.join(workspaceRoot, 'config.local.json');
  let configured = 'RSSHub';
  try {
    const local = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (typeof local?.rsshub?.rootDir === 'string' && local.rsshub.rootDir.trim()) configured = local.rsshub.rootDir.trim();
  } catch { /* 配置合法性在下方单独报告；此处继续检查默认目录 */ }
  return path.isAbsolute(configured) ? path.resolve(configured) : path.resolve(workspaceRoot, configured);
}

// 1. Node.js 版本 >= 24（与 package.json engines 一致）
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  errors.push(`Node.js 需要 24 或更高版本，当前为 ${process.versions.node}。请升级 Node.js。`);
}

// 2. 依赖已安装
const missing = missingStartupDependencies(root);
if (missing.length) {
  errors.push('缺少启动依赖 ' + missing.join('、') + '。请在 ' + root + ' 运行 npm install 后重新启动。');
}

// 3. 配置文件（存在时必须为合法 JSON）
const configPath = path.join(root, 'config.local.json');
if (fs.existsSync(configPath)) {
  try {
    JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    errors.push(`config.local.json 不是合法 JSON：${err.message}`);
  }
} else {
  warnings.push('未找到 config.local.json，将使用默认配置（端口 4317）。可参考 config.example.json 创建。');
}

// 4. RSSHub 目录（热点采集依赖；缺失不阻断启动）
const rsshubRoot = configuredRsshubRoot(root);
if (!fs.existsSync(path.join(rsshubRoot, 'lib'))) {
  warnings.push(`未找到 RSSHub 目录：${rsshubRoot}。热点采集功能不可用，可运行 npm run setup 或检查 config.local.json 中的 rsshub.rootDir。`);
} else if (!fs.existsSync(path.join(rsshubRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'))) {
  warnings.push(`RSSHub 已克隆但依赖未安装：${rsshubRoot}。可进入该目录执行 npm install --legacy-peer-deps。`);
}

// 5. Mermaid 图表渲染（可选能力，不阻断普通文章启动）
const mermaidCliCandidates = [
  path.join(root, 'node_modules', '@mermaid-js', 'mermaid-cli', 'src', 'cli.js'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@mermaid-js', 'mermaid-cli', 'src', 'cli.js'),
];
const mermaidCli = mermaidCliCandidates.find((candidate) => fs.existsSync(candidate));
if (!mermaidCli) {
  warnings.push('未找到 Mermaid CLI，含 ```mermaid 图表的文章将无法完成排版。建议在项目根目录运行: npm install -D @mermaid-js/mermaid-cli');
} else {
  const programFilesX86 = process.env['ProgramFiles(x86)'] || '';
  const chromeCandidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH || '',
    path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 ? path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  const puppeteerCache = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  const cachedChrome = fs.existsSync(puppeteerCache)
    && fs.readdirSync(puppeteerCache).some((version) => fs.existsSync(path.join(puppeteerCache, version, 'chrome-win64', 'chrome.exe')));
  if (!cachedChrome && !chromeCandidates.some((candidate) => fs.existsSync(candidate))) {
    warnings.push('已找到 Mermaid CLI，但未找到 Puppeteer 缓存或系统 Chrome。Mermaid 图表渲染可能失败；可重新安装 Mermaid CLI 下载浏览器，或设置 PUPPETEER_EXECUTABLE_PATH。');
  }
}

// 输出结果
for (const message of warnings) console.warn(`[警告] ${message}`);
if (errors.length > 0) {
  for (const message of errors) console.error(`[错误] ${message}`);
  console.error('\n环境检测未通过，请解决上述问题后重试。');
  process.exit(1);
}
console.log(`环境检测通过（${warnings.length} 条警告）。`);
