import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyWikiContent, buildWiki, TOP_LEVEL_DOCS } from '../scripts/wiki/sync-wiki.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = 'shiker1996/jianzi-editroom';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function localLinkTargets(markdown) {
  const targets = [];
  const parts = markdown.split(/(```[\s\S]*?```)/g);
  for (const part of parts) {
    if (part.startsWith('```')) continue;
    for (const match of part.matchAll(/!?\[[^\]]*\]\(([^)\n]+)\)/g)) {
      const target = match[1].trim();
      if (!target || target.startsWith('#') || /^[a-z]+:/i.test(target)) continue;
      targets.push(target);
    }
  }
  return targets;
}

test('Wiki 构建器生成页面、索引、资源并重写相对链接', () => {
  const out = tempDir('jianzi-wiki-build-');
  try {
    const result = buildWiki({ repoRoot: root, outDir: out, repo });
    const workflowsDir = path.join(root, 'docs', 'workflows');
    const workflows = fs.readdirSync(workflowsDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'TEMPLATE.md');
    assert.equal(result.pages, TOP_LEVEL_DOCS.length + workflows.length);
    for (const workflow of workflows) {
      assert.ok(fs.existsSync(path.join(out, workflow.name)), workflow.name);
    }
    assert.ok(result.files >= 60);
    for (const name of ['Home.md', 'Workflows.md', '_Sidebar.md', '_Footer.md', 'architecture.md']) {
      assert.ok(fs.existsSync(path.join(out, name)), name);
    }
    for (const name of ['diagrams/architecture.png', 'diagrams/radarEvidenceFlow.png', 'user-guide-banner.svg', 'agent-guide-banner.svg']) {
      assert.ok(fs.existsSync(path.join(out, name)), name);
    }

    const architecture = fs.readFileSync(path.join(out, 'architecture.md'), 'utf8');
    assert.match(architecture, /!\[功能架构图\]\(diagrams\/architecture\.png\)/);
    assert.match(architecture, /\[extending\.md\]\(extending\)/);
    assert.match(architecture, /\[evidence-readiness\.md\]\(evidence-readiness\)/);
    assert.match(architecture, new RegExp(`https://github\\.com/${repo}/blob/master/API\\.md`));
    assert.match(architecture, /\[threat-model\.md\]\(threat-model\)/);

    const guard = fs.readFileSync(path.join(out, 'user-guide.md'), 'utf8');
    assert.match(guard, /<img src="user-guide-banner\.svg"/);

    const workflowIndex = fs.readFileSync(path.join(out, 'Workflows.md'), 'utf8');
    assert.match(workflowIndex, /\| \[evidence-readiness\]\(evidence-readiness\) \| 雷达统一证据补证当前流程契约 \|/);
    assert.doesNotMatch(workflowIndex, /TEMPLATE/);

    const manifest = JSON.parse(fs.readFileSync(path.join(out, '_wiki-managed.json'), 'utf8'));
    assert.ok(manifest.files.includes('Home.md'));
    assert.ok(manifest.files.includes('diagrams/radarEvidenceFlow.png'));
    assert.ok(!manifest.files.includes('_wiki-managed.json'));

    const pages = new Set(manifest.files.filter((name) => name.endsWith('.md')).map((name) => path.basename(name, '.md')));
    for (const name of manifest.files.filter((item) => item.endsWith('.md'))) {
      const markdown = fs.readFileSync(path.join(out, name), 'utf8');
      for (const target of localLinkTargets(markdown)) {
        const pathPart = target.split('#', 1)[0];
        if (pathPart.includes('/') || path.extname(pathPart)) {
          assert.ok(fs.existsSync(path.join(out, pathPart)), `${name}: missing asset ${target}`);
        } else {
          assert.ok(pages.has(pathPart), `${name}: missing Wiki page ${target}`);
        }
      }
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('Wiki 应用器只替换托管文件，清理失效托管页面并保留手工页面', () => {
  const content = tempDir('jianzi-wiki-content-');
  const wiki = tempDir('jianzi-wiki-repo-');
  try {
    const built = buildWiki({ repoRoot: root, outDir: content, repo });
    fs.mkdirSync(path.join(wiki, '.git'));
    fs.writeFileSync(path.join(wiki, 'Manual-Page.md'), 'manual page\n');
    fs.writeFileSync(path.join(wiki, 'Home.md'), 'stale home\n');
    fs.writeFileSync(path.join(wiki, 'Removed-Page.md'), 'old generated page\n');
    fs.mkdirSync(path.join(wiki, 'diagrams'), { recursive: true });
    fs.writeFileSync(path.join(wiki, 'diagrams', 'removed.png'), 'old image');
    fs.writeFileSync(path.join(wiki, '_wiki-managed.json'), JSON.stringify({
      schemaVersion: 1,
      files: ['Home.md', 'Removed-Page.md', 'diagrams/removed.png'],
    }));

    const result = applyWikiContent({ contentDir: content, wikiDir: wiki });
    assert.equal(result.copied, built.files);
    assert.equal(result.removed, 2);
    assert.equal(fs.readFileSync(path.join(wiki, 'Manual-Page.md'), 'utf8'), 'manual page\n');
    assert.equal(fs.readFileSync(path.join(wiki, 'Home.md'), 'utf8'), fs.readFileSync(path.join(content, 'Home.md'), 'utf8'));
    assert.equal(fs.existsSync(path.join(wiki, 'Removed-Page.md')), false);
    assert.equal(fs.existsSync(path.join(wiki, 'diagrams', 'removed.png')), false);
    assert.equal(fs.existsSync(path.join(wiki, 'diagrams', 'radarEvidenceFlow.png')), true);
    const manifest = JSON.parse(fs.readFileSync(path.join(wiki, '_wiki-managed.json'), 'utf8'));
    assert.deepEqual(manifest.files, built.manifest.files);
  } finally {
    fs.rmSync(content, { recursive: true, force: true });
    fs.rmSync(wiki, { recursive: true, force: true });
  }
});
