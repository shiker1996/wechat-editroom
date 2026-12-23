import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const resolver = fileURLToPath(new URL('../scripts/runtime/resolve-workbench-port.mjs', import.meta.url));

test('launcher port follows the same configuration as the server', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-port-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, WORKBENCH_CONFIG_ROOT: root };
  delete env.WORKBENCH_PORT;
  const resolve = (overrides = {}) => spawnSync(process.execPath, [resolver], {
    env: { ...env, ...overrides }, encoding: 'utf8',
  });
  const expectPort = (port, overrides) => {
    const result = resolve(overrides);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), String(port));
  };
  expectPort(4317);
  fs.writeFileSync(path.join(root, 'config.local.json'), JSON.stringify({ port: 4318 }));
  expectPort(4318);
  expectPort(4320, { WORKBENCH_PORT: '4320' });
  fs.writeFileSync(path.join(root, 'config.local.json'), JSON.stringify({ port: 70000 }));
  assert.notEqual(resolve().status, 0);
});
