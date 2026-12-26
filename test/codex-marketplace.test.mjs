import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

test('Codex marketplace points to a package with matching portable and compatibility manifests', () => {
  const market = readJson('.agents/plugins/marketplace.json');
  const entry = market.plugins.find((plugin) => plugin.name === 'jianzi-workbench-setup');
  assert.ok(entry);
  assert.equal(entry.source.source, 'local');
  const pluginDir = entry.source.path;
  const portable = readJson(path.join(pluginDir, 'plugin.json'));
  const codex = readJson(path.join(pluginDir, '.codex-plugin/plugin.json'));
  for (const field of ['name', 'version', 'description']) assert.equal(codex[field], portable[field]);
  assert.equal(codex.name, entry.name);
  assert.equal(codex.skills, './skills/');
  assert.equal(codex.onboardingSkill, portable.extensions['com.openai'].onboardingSkill);
  assert.ok(fs.statSync(path.join(root, pluginDir, codex.onboardingSkill)).isFile());
});
