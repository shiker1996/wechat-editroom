import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getImageWorkspace, imageManifestFile } from './image-workflow.mjs';

function digest(file) {
  try { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function readReport(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; }
  catch { return {}; }
}

function planDigest(workdir) {
  const binding = digest(path.join(workdir, 'image-plan-source.json'));
  if (!binding) return null;
  return createHash('sha256').update(JSON.stringify([binding,
    digest(path.join(workdir, '09-FINAL.images.md')), digest(path.join(workdir, '03-FINAL.images.md'))])).digest('hex');
}

export function deliveryInputs(workdir, contentHash) {
  return { contentHash, design: digest(path.join(workdir, 'article-design.json')), images: digest(imageManifestFile(workdir)),
    plan: planDigest(workdir) };
}

export function recordDelivery(workdir, inputs) {
  const html = digest(path.join(workdir, 'article.ai.html'));
  fs.writeFileSync(path.join(workdir, 'typeset-version.json'), JSON.stringify({ ...inputs, html }));
}

export function checkDelivery({ workdir, document, eligible, failure, contentHash }) {
  const { items } = getImageWorkspace(workdir);
  const missing = items.filter(item => item.status === 'missing').map(item => item.id);
  const cover = path.join(workdir, 'images', 'cover.png');
  const report = path.join(workdir, 'images', 'cover-ai-generation.json');
  const coverTitle = readReport(report).title;
  const coverState = !fs.existsSync(cover) || !fs.statSync(cover).size ? 'missing'
    : !coverTitle || !fs.existsSync(report) || fs.statSync(report).mtimeMs < fs.statSync(cover).mtimeMs ? 'unknown'
    : coverTitle === document.title ? 'current' : 'changed';
  const version = readReport(path.join(workdir, 'typeset-version.json'));
  const html = digest(path.join(workdir, 'article.ai.html'));
  const layout = !html ? 'missing' : !version.html ? 'unknown'
    : version.html !== html ? 'changed' : !eligible ? 'pending'
    : version.design !== undefined && version.design !== digest(path.join(workdir,'article-design.json')) ? 'stale'
    : version.plan !== undefined && version.plan !== planDigest(workdir) ? 'stale'
    : version.contentHash !== contentHash || version.images !== digest(imageManifestFile(workdir)) ? 'stale' : 'current';
  return { documentId: document.id, updatedAt: document.updated_at, eligible,
    failure: failure && { message: failure.message, nextAction: failure.nextAction, reasonCode: failure.reasonCode },
    images: { total: items.length, missing, localSlots: layout === "current" ? version.localSlots || 0 : 0 }, cover: coverState, layout };
}
