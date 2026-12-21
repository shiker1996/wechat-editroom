import fs from "node:fs";
import { missingStartupDependencies } from "../runtime/startup-dependencies.mjs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const missing = missingStartupDependencies(root);
if (missing.length) {
  console.error("缺少启动依赖 " + missing.join("、") + "。请在 " + root + " 运行 npm install 后重新构建。");
  process.exit(1);
}
const publicDir = path.join(root, "public");
const cssSourceDir = path.join(publicDir, "styles");
const generatedStyleDir = path.join(publicDir, "assets", "styles");
const docxBrowserBundle = path.join(root, "node_modules", "docx", "dist", "index.iife.js");
const docxPublicBundle = path.join(publicDir, "vendor", "docx.iife.js");
if (fs.existsSync(docxBrowserBundle)) fs.copyFileSync(docxBrowserBundle, docxPublicBundle);
const legacyStylePath = path.join(publicDir, "styles.css");
const generatedStyles = {
  "common.css": ["tokens-base.css", "chrome.css", "production.css", "office-desktop.css", "design-system.css", "creator-layout.css"],
  "office.css": ["office-workspaces.css"],
  "social.css": ["social-card.css"],
  "topics.css": ["topics-accessibility.css"],
  "editor.css": ["editor-themes.css"],
  "system.css": ["system-console.css"],
};

function walk(dir, extensions = new Set([".js", ".mjs"])) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) files.push(...walk(full, extensions));
    else if (extensions.has(path.extname(name))) files.push(full);
  }
  return files;
}

function checkSyntax(filePath) {
  const result = spawnSync(process.execPath, ["--check", filePath], { encoding: "utf8" });
  if (result.status === 0) return true;
  console.error(`  语法错误 ${path.relative(root, filePath)}\n${(result.stderr || result.stdout).trim()}`);
  return false;
}

function checkLocalImports(filePath, content) {
  let ok = true;
  const importPattern = /(?:\bfrom\s*|\bimport\s*)["'](\.[^"']+)["']/g;
  for (const match of content.matchAll(importPattern)) {
    const specifier = match[1];
    const fileSpecifier = specifier.split(/[?#]/, 1)[0];
    const base = path.resolve(path.dirname(filePath), fileSpecifier);
    const candidates = [base, `${base}.js`, `${base}.mjs`, path.join(base, "index.js"), path.join(base, "index.mjs")];
    if (!candidates.some((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile())) {
      console.error(`  本地 import 不存在 ${path.relative(root, filePath)} -> ${specifier}`);
      ok = false;
    }
  }
  return ok;
}

const sourceFiles = [
  path.join(root, "server.mjs"),
  ...walk(path.join(root, "server")),
  ...walk(path.join(root, "plugins")),
  ...walk(path.join(publicDir, "src"), new Set([".js"])),
];
let ok = true;
if (fs.existsSync(legacyStylePath)) {
  console.error("  检测到已移除的 public/styles.css；页面只允许使用 public/assets/styles 下的按需分片");
  ok = false;
}
const packageBytes = fs.readFileSync(path.join(root, "package.json"));
if (packageBytes[0] === 0xef && packageBytes[1] === 0xbb && packageBytes[2] === 0xbf) {
  console.error("  package.json 含 UTF-8 BOM，会导致部分排版依赖解析失败");
  ok = false;
}
for (const filePath of sourceFiles) {
  const content = fs.readFileSync(filePath, "utf8");
  ok = checkSyntax(filePath) && checkLocalImports(filePath, content) && ok;
}

const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
  const src = match[1];
  if (/^(?:https?:)?\/\//i.test(src)) continue;
  const filePath = path.resolve(publicDir, src.split(/[?#]/, 1)[0].replace(/^\//, ""));
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    console.error(`  HTML 脚本引用不存在 ${src}`);
    ok = false;
  }
}

for (const [file, sources] of Object.entries(generatedStyles)) {
  const filePath = path.join(generatedStyleDir, file);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile() || fs.statSync(filePath).size === 0) {
    console.error(`  按需样式产物不存在或为空 ${path.relative(root, filePath)}，请运行 npm run build:styles`);
    ok = false;
    continue;
  }
  const expected = `${sources.map((name) => fs.readFileSync(path.join(cssSourceDir, name), "utf8").replace(/\s+$/, "")).join("\n\n")}\n`;
  const actual = fs.readFileSync(filePath, "utf8");
  if (actual !== expected) {
    console.error(`  按需样式产物 ${path.relative(root, filePath)} 不是由当前源分片生成，请运行 npm run build:styles`);
    ok = false;
  }
}

const frontendFiles = walk(path.join(publicDir, "src"), new Set([".js"]));
const total = frontendFiles.reduce((sum, filePath) => sum + fs.statSync(filePath).size, 0);
console.log(`构建校验完成：${sourceFiles.length} 个生产模块，前端源码 ${(total / 1024).toFixed(1)} KB`);
process.exit(ok ? 0 : 1);
