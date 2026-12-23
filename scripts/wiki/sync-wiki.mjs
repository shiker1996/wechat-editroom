#!/usr/bin/env node
/**
 * Build the GitHub Wiki mirror from docs/ and apply it to a wiki checkout.
 *
 * Only the pages selected here are mirrored. Wiki links between mirrored pages
 * stay local; links to code and other repository files point at GitHub. The
 * manifest lets apply wipe stale generated files without deleting manually
 * authored Wiki pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_REPO = 'shiker1996/jianzi-editroom';
const MANIFEST_FILE = '_wiki-managed.json';
const ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);

export const TOP_LEVEL_DOCS = Object.freeze([
  'user-guide.md',
  'agent-usage-guide.md',
  'configuration.md',
  'release.md',
  'data-flow.md',
  'architecture.md',
  'plugin-development.md',
  'extending.md',
  'safety-defaults.md',
  'threat-model.md',
  'creator-navigation.md',
  'desktop.md',
  'mobile-access.md',
  'social-collectors.md',
  'external-collection-ingest.md',
  'e2e-mainline.md',
]);

const HOME = [
  '# 见字 · 项目文档',
  '',
  '见字（WeChat Newsroom Workbench）是一个本地优先的微信公众号内容工作台，覆盖热点采集、选题研判、文章与图文生产、排版、发布和内容反馈。',
  '',
  '> 本 Wiki 收录主仓库 `docs/` 的核心文档镜像，内容以主仓库 `master` 分支为准。设计稿、历史归档和完整文档索引见[主仓库 docs](https://github.com/shiker1996/jianzi-editroom/tree/master/docs)。',
  '',
  '## 使用指南',
  '',
  '- [用户手册](user-guide)',
  '- [Agent 使用指南](agent-usage-guide)',
  '- [配置说明](configuration)',
  '- [发布、升级与恢复](release)',
  '- [数据流说明](data-flow)',
  '- [桌面端](desktop)',
  '- [手机访问](mobile-access)',
  '- [创作者导航](creator-navigation)',
  '',
  '## 架构与开发',
  '',
  '- [架构总览](architecture)',
  '- [插件开发指南](plugin-development)',
  '- [扩展开发](extending)',
  '- [安全默认值](safety-defaults)',
  '- [威胁模型](threat-model)',
  '- [端到端主链路测试](e2e-mainline)',
  '',
  '## 采集专题',
  '',
  '- [采集源](collection-sources)',
  '- [社交采集器](social-collectors)',
  '- [外部采集接入](external-collection-ingest)',
  '',
  '## 工作流契约',
  '',
  '- [全部工作流契约索引](Workflows)',
  '',
  '## 主仓库',
  '',
  '- [代码仓库](https://github.com/shiker1996/jianzi-editroom)',
  '- [主仓库文档目录](https://github.com/shiker1996/jianzi-editroom/tree/master/docs)',
  '- [Issue 与讨论](https://github.com/shiker1996/jianzi-editroom/issues)',
  '- [版本发布](https://github.com/shiker1996/jianzi-editroom/releases)',
  '',
].join('\n');

const SIDEBAR = [
  '## 开始',
  '',
  '- [首页](Home)',
  '- [用户手册](user-guide)',
  '- [Agent 使用指南](agent-usage-guide)',
  '',
  '## 配置与运维',
  '',
  '- [配置说明](configuration)',
  '- [数据流说明](data-flow)',
  '- [发布与恢复](release)',
  '- [桌面端](desktop)',
  '- [手机访问](mobile-access)',
  '',
  '## 架构与开发',
  '',
  '- [架构总览](architecture)',
  '- [插件开发指南](plugin-development)',
  '- [扩展开发](extending)',
  '- [安全默认值](safety-defaults)',
  '- [威胁模型](threat-model)',
  '- [端到端主链路测试](e2e-mainline)',
  '',
  '## 采集与流程',
  '',
  '- [采集源](collection-sources)',
  '- [工作流契约索引](Workflows)',
  '',
].join('\n');

const FOOTER = [
  '来源：[主仓库 docs](https://github.com/shiker1996/jianzi-editroom/tree/master/docs) · 内容以 `master` 分支为准',
  '',
].join('\n');

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function listFiles(directory, base = directory) {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...listFiles(absolute, base));
    else if (entry.isFile()) result.push(toPosix(path.relative(base, absolute)));
  }
  return result.sort();
}

function firstHeading(text, fallback) {
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('# ')) return line.slice(2).trim();
  }
  return fallback;
}

function escapeTableCell(value) {
  return value.replaceAll('|', '\\|');
}

/**
 * Rewrite Markdown links and relative HTML links for the flat Wiki namespace.
 * @param {string} text
 * @param {string} docPath absolute path of the source document
 * @param {{docsDir: string, root: string, repoUrl: string, imported: Map<string, string>}} context
 */
function rewriteMarkdown(text, docPath, context) {
  const { docsDir, root, repoUrl, imported } = context;

  function resolveTarget(target) {
    const raw = target.trim();
    if (!raw || /^(?:#|https?:|mailto:|data:)/i.test(raw)) return target;

    let anchor = '';
    let pathPart = raw;
    const hashIndex = raw.indexOf('#');
    if (hashIndex >= 0) {
      pathPart = raw.slice(0, hashIndex);
      anchor = raw.slice(hashIndex);
    }

    let decoded = pathPart;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      // Keep malformed percent escapes unchanged and let GitHub treat them as authored.
    }
    const absolute = path.resolve(path.dirname(docPath), decoded);
    const repoPath = toPosix(path.relative(root, absolute));
    if (!repoPath || repoPath.startsWith('..') || path.isAbsolute(repoPath)) return target;

    if (imported.has(repoPath)) return imported.get(repoPath) + anchor;

    const extension = path.extname(absolute).toLowerCase();
    const isCopiedAsset = repoPath.startsWith('docs/diagrams/')
      || (path.dirname(absolute) === docsDir && ASSET_EXTENSIONS.has(extension));
    if (isCopiedAsset && fs.existsSync(absolute)) {
      return encodeURI(toPosix(path.relative(docsDir, absolute))) + anchor;
    }

    if (fs.existsSync(absolute)) {
      const kind = pathPart.endsWith('/') || fs.statSync(absolute).isDirectory() ? 'tree' : 'blob';
      return `${repoUrl}/${kind}/master/${encodeURI(repoPath)}${anchor}`;
    }
    return target;
  }

  const rewriteSegment = (segment) => segment
    .replace(/(!?\[[^\]]*\]\()([^)\n]+)(\))/g, (_match, prefix, target, suffix) => prefix + resolveTarget(target) + suffix)
    .replace(/(\b(?:src|href)=["'])([^"']+)(["'])/g, (_match, prefix, target, suffix) => prefix + resolveTarget(target) + suffix);

  return text.split(/(```[\s\S]*?```)/g)
    .map((part) => part.startsWith('```') ? part : rewriteSegment(part))
    .join('');
}

/**
 * Generate the complete Wiki staging tree.
 * @param {{repoRoot?: string, outDir: string, repo?: string}} options
 */
export function buildWiki({ repoRoot = process.cwd(), outDir, repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO }) {
  if (!outDir) throw new Error('outDir is required');
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`Invalid GitHub repository name: ${repo}`);

  const root = path.resolve(repoRoot);
  const docsDir = path.join(root, 'docs');
  const workflowsDir = path.join(docsDir, 'workflows');
  const output = path.resolve(outDir);
  const repoUrl = `https://github.com/${repo}`;

  const workflowDocs = fs.readdirSync(workflowsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'TEMPLATE.md')
    .map((entry) => entry.name)
    .sort();

  const imported = new Map();
  for (const name of TOP_LEVEL_DOCS) imported.set(`docs/${name}`, path.basename(name, '.md'));
  for (const name of workflowDocs) imported.set(`docs/workflows/${name}`, path.basename(name, '.md'));
  if (imported.size !== new Set(imported.values()).size) throw new Error('Wiki page slug collision');

  for (const [repoPath] of imported) {
    if (!fs.existsSync(path.join(root, repoPath))) throw new Error(`Missing Wiki source document: ${repoPath}`);
  }

  if (fs.existsSync(output)) fs.rmSync(output, { recursive: true, force: false });
  fs.mkdirSync(output, { recursive: true });

  for (const repoPath of imported.keys()) {
    const source = path.join(root, repoPath);
    const destination = path.join(output, path.basename(repoPath));
    const rewritten = rewriteMarkdown(fs.readFileSync(source, 'utf8'), source, { docsDir, root, repoUrl, imported });
    fs.writeFileSync(destination, rewritten, 'utf8');
  }

  fs.cpSync(path.join(docsDir, 'diagrams'), path.join(output, 'diagrams'), { recursive: true });
  for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
    if (entry.isFile() && ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      fs.copyFileSync(path.join(docsDir, entry.name), path.join(output, entry.name));
    }
  }

  const workflowRows = ['# 工作流契约索引', '', '以下页面镜像自主仓库 `docs/workflows/`，描述各能力的当前流程契约。', '', '| 页面 | 内容 |', '|---|---|'];
  for (const name of workflowDocs) {
    const slug = path.basename(name, '.md');
    const title = escapeTableCell(firstHeading(fs.readFileSync(path.join(workflowsDir, name), 'utf8'), slug));
    workflowRows.push(`| [${slug}](${slug}) | ${title} |`);
  }
  fs.writeFileSync(path.join(output, 'Workflows.md'), workflowRows.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(output, 'Home.md'), HOME, 'utf8');
  fs.writeFileSync(path.join(output, '_Sidebar.md'), SIDEBAR, 'utf8');
  fs.writeFileSync(path.join(output, '_Footer.md'), FOOTER, 'utf8');

  const managedFiles = listFiles(output);
  const manifest = {
    schemaVersion: 1,
    generator: 'scripts/wiki/sync-wiki.mjs',
    files: managedFiles,
  };
  fs.writeFileSync(path.join(output, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { outDir: output, pages: imported.size, files: managedFiles.length, manifest };
}

function safeJoin(base, relativePath) {
  const target = path.resolve(base, relativePath);
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`Unsafe manifest path: ${relativePath}`);
  return target;
}

function readManifest(directory) {
  const file = path.join(directory, MANIFEST_FILE);
  if (!fs.existsSync(file)) return null;
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!manifest || !Array.isArray(manifest.files) || manifest.files.some((item) => typeof item !== 'string')) {
    throw new Error(`Invalid Wiki manifest: ${file}`);
  }
  return manifest;
}

/**
 * Apply generated content to a cloned Wiki repo. Files in the previous manifest
 * that are no longer generated are removed; unmanaged pages are left alone.
 * @param {{contentDir: string, wikiDir: string}} options
 */
export function applyWikiContent({ contentDir, wikiDir }) {
  const contentRoot = path.resolve(contentDir);
  const wikiRoot = path.resolve(wikiDir);
  if (!fs.existsSync(path.join(wikiRoot, '.git'))) throw new Error(`Not a Wiki git checkout: ${wikiRoot}`);

  const nextManifest = readManifest(contentRoot);
  if (!nextManifest) throw new Error(`Missing generated Wiki manifest in ${contentRoot}`);
  const previousManifest = readManifest(wikiRoot);
  const nextFiles = new Set(nextManifest.files);
  let removed = 0;

  for (const relativePath of previousManifest?.files || []) {
    if (nextFiles.has(relativePath)) continue;
    const target = safeJoin(wikiRoot, relativePath);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
      removed += 1;
    }
  }

  for (const relativePath of nextManifest.files) {
    const source = safeJoin(contentRoot, relativePath);
    const target = safeJoin(wikiRoot, relativePath);
    if (!fs.existsSync(source)) throw new Error(`Generated Wiki file is missing: ${relativePath}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
  fs.copyFileSync(path.join(contentRoot, MANIFEST_FILE), path.join(wikiRoot, MANIFEST_FILE));

  return { copied: nextManifest.files.length, removed };
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (path.resolve(process.argv[1] || '') === SCRIPT_PATH) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'build') {
      const result = buildWiki({ outDir: option(args, '--out'), repoRoot: option(args, '--root'), repo: option(args, '--repo') });
      console.log(`Built Wiki content: ${result.files} managed files, ${result.pages} source pages -> ${result.outDir}`);
    } else if (command === 'apply') {
      const result = applyWikiContent({ contentDir: option(args, '--content'), wikiDir: option(args, '--wiki') });
      console.log(`Applied Wiki content: ${result.copied} files copied, ${result.removed} stale managed files removed.`);
    } else {
      console.error('Usage: node scripts/wiki/sync-wiki.mjs <build|apply> --out <dir> | --content <dir> --wiki <dir>');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
