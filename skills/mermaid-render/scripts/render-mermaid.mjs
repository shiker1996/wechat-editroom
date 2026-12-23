import { composeFigures } from '../../../plugins/mermaid-render/figure.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mermaidConfigForTheme, mermaidSourceWithTheme } from '../../../plugins/mermaid-render/chart-theme.mjs';
import { renderReadingView } from '../../../plugins/mermaid-render/reading-view.mjs';
import { inspectSvg, needsSplit } from '../../../plugins/mermaid-render/svg-quality.mjs';

const execFileAsync = promisify(execFile);

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: node render-mermaid.mjs <input.md> <output.md> [imageDir]');
  process.exit(0);
}
if (args.length < 2) {
  console.error('Input and output Markdown paths are required.');
  process.exit(2);
}

const input = path.resolve(args[0]);
const output = path.resolve(args[1]);
const imageDir = path.resolve(args[2] || path.join(path.dirname(output), 'images'));
const tokens = args[3] && fs.existsSync(path.resolve(args[3])) ? JSON.parse(fs.readFileSync(path.resolve(args[3]), 'utf8')) : {};

function fail(message) {
  console.log(JSON.stringify({ converted: 0, failed: [], error: message }));
  process.exit(2);
}

if (!fs.existsSync(input) || !fs.statSync(input).isFile()) fail(`Input file not found: ${input}`);

const FENCE_RE = /```mermaid\b[^\n]*\r?\n([\s\S]*?)```/gi;

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const mmdcCandidates = [
  path.join(projectRoot, 'node_modules', '@mermaid-js', 'mermaid-cli', 'src', 'cli.js'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@mermaid-js', 'mermaid-cli', 'src', 'cli.js'),
];
const mmdcCli = mmdcCandidates.find((candidate) => fs.existsSync(candidate)) || '';

// mmdc 使用项目根目录的 Puppeteer。优先让同一份 Puppeteer 解析它
// 自己管理的浏览器，避免共享缓存中存在多个版本时误选旧浏览器。
async function findChromeExecutable() {
  const explicit = process.env.PUPPETEER_EXECUTABLE_PATH || '';
  if (explicit && fs.existsSync(explicit)) return explicit;
  try {
    const loaded = await import('puppeteer');
    const puppeteer = loaded.default ?? loaded;
    const managed = await puppeteer.executablePath();
    if (managed && fs.existsSync(managed)) return managed;
  } catch {
    // 独立安装的插件可以继续交给 mmdc 自己解析浏览器。
  }
  const programFilesX86 = process.env['ProgramFiles(x86)'] || '';
  return [
    path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 ? path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean).find((candidate) => fs.existsSync(candidate)) || '';
}

const BROWSER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
];

const markdown = fs.readFileSync(input, 'utf8');
const fences = [...markdown.matchAll(FENCE_RE)];
const report = { converted: 0, failed: [], images: [], quality: [] };

let result = markdown;
if (fences.length) {
  fs.mkdirSync(imageDir, { recursive: true });
  if (!mmdcCli) fail('未找到 @mermaid-js/mermaid-cli（已检查项目本地依赖和 npm 全局目录）。请运行 npm install -D @mermaid-js/mermaid-cli');
  const chrome = await findChromeExecutable();
  const pptrConfig = path.join(imageDir, '.mmdc-puppeteer-config.json');
  const mermaidConfig = path.join(imageDir, '.mmdc-theme-config.json');
  fs.writeFileSync(mermaidConfig, JSON.stringify(mermaidConfigForTheme(tokens)));
  if (chrome) fs.writeFileSync(pptrConfig, JSON.stringify({ executablePath: chrome, timeout: 45000, args: BROWSER_ARGS }));
  for (const [index, fence] of fences.entries()) {
    const name = `mermaid-${index + 1}`;
    const mmdPath = path.join(imageDir, `${name}.mmd`);
    const pngPath = path.join(imageDir, `${name}.png`);
    fs.writeFileSync(path.join(imageDir, name + '-original.mmd'), fence[1], 'utf8');
    fs.writeFileSync(mmdPath, mermaidSourceWithTheme(fence[1], tokens) + '\n', 'utf8');
    const mmdcArgs = ['-i', mmdPath, '-o', pngPath, '-c', mermaidConfig, '-b', tokens.colors?.background || 'white', '-w', '1080', '-s', '2'];
    if (chrome) mmdcArgs.push('-p', pptrConfig);
    try {
      // 直接以 node 运行 mmdc 入口，绕开 Windows 中 spawn .cmd 的 EINVAL 限制。
      // Chrome 启动偶发崩溃（尤其多进程并发时），失败后重试一次。
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await execFileAsync(process.execPath, [mmdcCli, ...mmdcArgs], { cwd: imageDir, windowsHide: true, timeout: 180000, maxBuffer: 1_000_000 });
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          const details = [error.stderr, error.stdout, error.message].filter(Boolean).join('\n');
          if (!/Failed to launch the browser|Timed out after \d+ ms while waiting for the WS endpoint URL|TimeoutError/i.test(details)) break;
        }
      }
      if (lastError) throw lastError;
      if (!fs.existsSync(pngPath) || !fs.statSync(pngPath).size) throw new Error('娓叉煋浜х墿涓虹┖');
      const svgPath = path.join(imageDir, name + '.svg');
      const render = async (sourceFile, target) => {
        const options = ['-i', sourceFile, '-o', target, '-c', mermaidConfig, '-w', '1080', '-s', '2'];
        if (chrome) options.push('-p', pptrConfig);
        await execFileAsync(process.execPath, [mmdcCli, ...options], {cwd:imageDir, windowsHide:true, timeout:180000, maxBuffer:1000000});
      };
      let quality = {error:'SVG 检查未完成'}, deliver = [pngPath];
      try {
        await render(mmdPath, svgPath);
        quality = await inspectSvg(svgPath, chrome);
      } catch(error) {
        quality = {...quality, warning:String(error.message).slice(0,200)};
      }
      const heading = [...markdown.slice(0,fence.index).matchAll(/^#{1,4}\s+(.+)$/gm)].at(-1)?.[1].replace(/[*_`]/g,'').trim();
      if (!/^\s*%%\{init:/i.test(fence[1])) {
        try {
          const view = needsSplit(quality) && await renderReadingView({
            source:fence[1],heading:heading?.length <= 32 ? heading : '',index:index+1,tokens,chrome,pngPath
          });
          if (view) {
            deliver=view.files;
            quality={native:quality,layout:'connected',coverage:view.coverage,...view.checks[0],
              ...(deliver.length>1 ? {parts:view.checks} : {})};
          } else {
            await composeFigures(deliver,{source:fence[1],heading:heading?.length <= 32 ? heading : '',index:index+1,tokens,chrome});
            quality.layout = 'editorial';
          }
        } catch (error) { quality.layoutWarning = error.message; }
      }
      const relatives = deliver.map(file => path.relative(path.dirname(output), file).split(path.sep).join('/'));
      const markdownImages = relatives.map((file, i) => `![${name}${deliver.length > 1 ? ' · ' + (i+1) + '/' + deliver.length : ''}](${file})`).join('\n\n');
      result = result.replace(fence[0], markdownImages);
      report.images.push(...relatives);
      report.quality.push({index:index+1, original:path.join(imageDir,name+'-original.mmd'), ...quality,
        needsReview:quality.parts ? quality.parts.some(needsSplit) : !quality.scores || needsSplit(quality)});
      report.converted += 1;
    } catch (error) {
      // 单个围栏失败时保留原围栏，不得删除内容。
      report.failed.push({ index: index + 1, error: String(error.stderr || error.message).trim().slice(0, 500) });
    }
  }
}

fs.mkdirSync(path.dirname(output), { recursive: true });
const temp = `${output}.tmp`;
fs.writeFileSync(temp, result, 'utf8');
fs.renameSync(temp, output);
if (fences.length) fs.writeFileSync(path.join(imageDir, 'mermaid-quality.json'), JSON.stringify(report.quality, null, 2));

// 门禁：替换数量等于成功渲染数量，未处理围栏全部留在 failed 中。
const remaining = (result.match(FENCE_RE) || []).length;
if (remaining !== report.failed.length) {
  fail(`围栏数量校验失败：剩余 ${remaining}，失败记录 ${report.failed.length}`);
}
console.log(JSON.stringify(report));
process.exit(report.failed.length ? 1 : 0);
