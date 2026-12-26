import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installAgentIntegration } from '../scripts/agent-integration/install.mjs';
import { inspectInstalledSkillCopies } from '../scripts/agent-integration/skill-copies.mjs';
import { JIANZI_TOOLS } from '../scripts/agent-integration/tools.mjs';
import {
  ANTIGRAVITY_PLUGIN_NAME,
  JIANZI_MCP_GROUPS,
  JIANZI_MCP_GROUP_IDS,
  MAX_FULL_MCP_TOOL_NAME_LENGTH,
  classifyJianziToolGroup,
  parseMcpGroupArg,
  selectJianziToolsForGroup,
} from '../scripts/agent-integration/mcp-tool-groups.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWED_PLUGIN_FIELDS = new Set(['name', 'displayName', 'version', 'description', 'suggestedPrompts']);
const EXPECTED_SERVER_NAMES = JIANZI_MCP_GROUPS.map((group) => group.serverName);
const GROUPS_BY_ID = new Map(JIANZI_MCP_GROUPS.map((group) => [group.id, group]));

function createTempProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jianzi-antigravity-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'tmp-jianzi', version: '2.0.3' }, null, 2), 'utf8');
  fs.mkdirSync(path.join(dir, 'scripts', 'agent-integration'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'agent-integration', 'mcp-server.mjs'), '// stub\n', 'utf8');
  fs.cpSync(path.join(REPO_ROOT, 'agent-integrations', 'skills'), path.join(dir, 'agent-integrations', 'skills'), { recursive: true });
  return dir;
}

test('MCP 3 分组完整切分全部工具、无重复且每组不超过 45 个', () => {
  const seen = new Map();
  const counts = {};
  for (const group of JIANZI_MCP_GROUPS) {
    const tools = selectJianziToolsForGroup(JIANZI_TOOLS, group.id);
    counts[group.id] = tools.length;
    assert.ok(tools.length > 0, `group ${group.id} should not be empty`);
    assert.ok(tools.length <= 45, `group ${group.id} has ${tools.length} tools (> 45)`);
    for (const tool of tools) {
      assert.equal(seen.has(tool.name), false, `duplicate tool ${tool.name} in ${group.id} and ${seen.get(tool.name)}`);
      seen.set(tool.name, group.id);
    }
  }
  assert.equal(seen.size, JIANZI_TOOLS.length);
  for (const tool of JIANZI_TOOLS) {
    assert.equal(seen.has(tool.name), true, `missing tool ${tool.name}`);
  }
  assert.deepEqual(Object.keys(counts), JIANZI_MCP_GROUP_IDS);
});

test('全部 103 个工具在 Antigravity / Codex / DSH 中的全限定名均不超过 64 字符', () => {
  for (const tool of JIANZI_TOOLS) {
    const group = GROUPS_BY_ID.get(classifyJianziToolGroup(tool.name));
    assert.ok(group, `missing group for ${tool.name}`);
    const agyName = `mcp_${ANTIGRAVITY_PLUGIN_NAME}_${group.pluginServerKey}_${tool.name}`;
    const cdxDshName = `mcp__${group.serverName}__${tool.name}`;
    assert.ok(
      agyName.length <= MAX_FULL_MCP_TOOL_NAME_LENGTH,
      `Antigravity name exceeds ${MAX_FULL_MCP_TOOL_NAME_LENGTH}: ${agyName} (${agyName.length})`,
    );
    assert.ok(
      cdxDshName.length <= MAX_FULL_MCP_TOOL_NAME_LENGTH,
      `Codex/DSH name exceeds ${MAX_FULL_MCP_TOOL_NAME_LENGTH}: ${cdxDshName} (${cdxDshName.length})`,
    );
  }
});

test('parseMcpGroupArg 支持命令行参数、环境变量、all 及非法值校验', () => {
  assert.equal(parseMcpGroupArg([], {}), null);
  assert.equal(parseMcpGroupArg(['--group', 'all'], {}), null);
  assert.equal(parseMcpGroupArg(['--group', 'core'], {}), 'core');
  assert.equal(parseMcpGroupArg(['--group=research'], {}), 'research');
  assert.equal(parseMcpGroupArg([], { JIANZI_MCP_GROUP: 'studio' }), 'studio');
  assert.equal(parseMcpGroupArg(['--group', 'core'], { JIANZI_MCP_GROUP: 'studio' }), 'core');
  assert.throws(() => parseMcpGroupArg(['--group', 'invalid'], {}), /无效的 MCP 工具分组/);
  assert.throws(() => parseMcpGroupArg(['--group='], {}), /无效的 MCP 工具分组/);
  assert.throws(() => parseMcpGroupArg([], { JIANZI_MCP_GROUP: 'bogus' }), /无效的 MCP 工具分组/);
  assert.throws(() => selectJianziToolsForGroup(JIANZI_TOOLS, 'invalid'), /无效的 MCP 工具分组/);
});

test('installAgentIntegration --agent antigravity 注册短名 3 组 MCP、清理旧插件与旧条目并同步 Skills', (t) => {
  const projectRoot = createTempProject(t);
  const legacyDir = path.join(projectRoot, '.agents', 'plugins', 'jianzi-workbench');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'plugin.json'), JSON.stringify({ name: 'jianzi-workbench' }, null, 2), 'utf8');

  const pluginDir = path.join(projectRoot, '.agents', 'plugins', ANTIGRAVITY_PLUGIN_NAME);
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        other_server: { command: 'node', args: ['other.mjs'] },
        jianzi_workbench: { command: 'node', args: ['legacy.mjs'] },
        jianzi_workbench_core: { command: 'node', args: ['legacy-core.mjs'] },
      },
    }, null, 2),
    'utf8',
  );

  const result = installAgentIntegration({ agent: 'antigravity', projectRoot });
  assert.equal(result.projectRoot, projectRoot);
  assert.ok(result.modelSetup);
  assert.equal(result.installed.length, 1);
  assert.equal(result.installed[0].agent, 'antigravity');
  assert.equal(result.installed[0].pluginDir, pluginDir);
  assert.deepEqual(result.installed[0].servers, EXPECTED_SERVER_NAMES);
  assert.equal(fs.existsSync(legacyDir), false, 'legacy plugin directory should be removed');

  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, ANTIGRAVITY_PLUGIN_NAME);
  assert.equal(manifest.displayName, '见字内容工作台');
  assert.equal(manifest.version, '2.0.3');
  assert.ok(manifest.description);
  assert.equal(manifest.suggestedPrompts.length, 3);
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_PLUGIN_FIELDS.has(key), `unexpected plugin.json field: ${key}`);
  }

  const mcpConfig = JSON.parse(fs.readFileSync(path.join(pluginDir, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(mcpConfig.mcpServers.other_server, { command: 'node', args: ['other.mjs'] });
  assert.equal('jianzi_workbench' in mcpConfig.mcpServers, false);
  assert.equal('jianzi_workbench_core' in mcpConfig.mcpServers, false);
  for (const group of JIANZI_MCP_GROUPS) {
    assert.deepEqual(mcpConfig.mcpServers[group.pluginServerKey], {
      command: process.execPath,
      args: [path.join(projectRoot, 'scripts', 'agent-integration', 'mcp-server.mjs'), '--group', group.id],
      env: { JIANZI_PROJECT_ROOT: projectRoot },
    });
  }

  const copies = inspectInstalledSkillCopies(projectRoot);
  assert.equal(copies.status, 'current');
  assert.equal(copies.checkedTargets, 1);
  assert.equal(copies.targets[0].agent, 'codex');
  assert.ok(copies.targets[0].skills.length >= 7);
});

test('installAgentIntegration --agent both 为 codex 与 workbuddy 注册短名 3 组 MCP 并清理旧条目', (t) => {
  const projectRoot = createTempProject(t);
  fs.mkdirSync(path.join(projectRoot, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(projectRoot, '.codex', 'config.toml'),
    [
      '[mcp_servers.other_server]',
      'command = "node"',
      'args = ["other.mjs"]',
      '',
      '[mcp_servers.jianzi_workbench]',
      'command = "node"',
      'args = ["legacy.mjs"]',
      '',
      '[mcp_servers.jianzi_workbench_core]',
      'command = "node"',
      'args = ["legacy-core.mjs"]',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        other_server: { type: 'stdio', command: 'node', args: ['other.mjs'] },
        jianzi_workbench: { type: 'stdio', command: 'node', args: ['legacy.mjs'] },
        jianzi_workbench_core: { type: 'stdio', command: 'node', args: ['legacy-core.mjs'] },
      },
    }, null, 2),
    'utf8',
  );

  const result = installAgentIntegration({ agent: 'both', projectRoot });
  assert.deepEqual(result.installed.map((item) => item.agent), ['codex', 'workbuddy']);
  assert.equal(fs.existsSync(path.join(projectRoot, '.agents', 'plugins', ANTIGRAVITY_PLUGIN_NAME, 'plugin.json')), false);

  const codexToml = fs.readFileSync(path.join(projectRoot, '.codex', 'config.toml'), 'utf8');
  assert.match(codexToml, /\[mcp_servers\.other_server\]/);
  assert.doesNotMatch(codexToml, /\[mcp_servers\.jianzi_workbench\]/);
  assert.doesNotMatch(codexToml, /\[mcp_servers\.jianzi_workbench_core\]/);
  for (const group of JIANZI_MCP_GROUPS) {
    assert.match(codexToml, new RegExp(`\\[mcp_servers\\.${group.serverName}\\]`));
    assert.match(codexToml, new RegExp(`"--group", "${group.id}"`));
  }

  const workbuddyJson = JSON.parse(fs.readFileSync(path.join(projectRoot, '.mcp.json'), 'utf8'));
  assert.deepEqual(workbuddyJson.mcpServers.other_server, { type: 'stdio', command: 'node', args: ['other.mjs'] });
  assert.equal('jianzi_workbench' in workbuddyJson.mcpServers, false);
  assert.equal('jianzi_workbench_core' in workbuddyJson.mcpServers, false);
  for (const group of JIANZI_MCP_GROUPS) {
    assert.deepEqual(workbuddyJson.mcpServers[group.serverName], {
      type: 'stdio',
      command: process.execPath,
      args: [path.join(projectRoot, 'scripts', 'agent-integration', 'mcp-server.mjs'), '--group', group.id],
      timeout: 120000,
    });
  }
});

test('installAgentIntegration --agent all 同时安装 codex、workbuddy 与 antigravity', (t) => {
  const projectRoot = createTempProject(t);
  const result = installAgentIntegration({ agent: 'all', projectRoot });
  assert.deepEqual(result.installed.map((item) => item.agent), ['codex', 'workbuddy', 'antigravity']);
  assert.equal(fs.existsSync(path.join(projectRoot, '.codex', 'config.toml')), true);
  assert.equal(fs.existsSync(path.join(projectRoot, '.mcp.json')), true);
  assert.equal(fs.existsSync(path.join(projectRoot, '.agents', 'plugins', ANTIGRAVITY_PLUGIN_NAME, 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(projectRoot, '.agents', 'plugins', ANTIGRAVITY_PLUGIN_NAME, 'mcp_config.json')), true);
  assert.equal(inspectInstalledSkillCopies(projectRoot).status, 'current');
});

test('源码 mcp-server.mjs 按 3 组启动时覆盖全量工具且零重叠', () => {
  const serverPath = path.join(REPO_ROOT, 'scripts', 'agent-integration', 'mcp-server.mjs');
  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  ].join('\n') + '\n';
  const allNames = new Set();
  for (const group of JIANZI_MCP_GROUPS) {
    const run = spawnSync(process.execPath, [serverPath, '--group', group.id], { input, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const messages = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const init = messages.find((msg) => msg.id === 1);
    const list = messages.find((msg) => msg.id === 2);
    assert.equal(init.result.serverInfo.name, `jianzi-workbench-${group.id}`);
    const names = list.result.tools.map((tool) => tool.name);
    assert.ok(names.length > 0 && names.length <= 45, `${group.id}: ${names.length}`);
    for (const name of names) {
      assert.equal(allNames.has(name), false, `duplicate ${name}`);
      allNames.add(name);
    }
  }
  assert.deepEqual([...allNames].sort(), JIANZI_TOOLS.map((tool) => tool.name).sort());
});

test('WorkBuddy 模板与 DSH cordis patch 均声明短名 3 组 MCP 服务', () => {
  const wbTemplate = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'agent-integrations', 'workbuddy', 'mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(wbTemplate.mcpServers).sort(), [...EXPECTED_SERVER_NAMES].sort());
  const cordis = fs.readFileSync(path.join(REPO_ROOT, 'agent-integrations', 'dsh-workbench', 'cordis.patch.yml'), 'utf8');
  for (const group of JIANZI_MCP_GROUPS) {
    assert.match(cordis, new RegExp(`serverName: ${group.serverName}\\b`));
    assert.match(cordis, new RegExp(`- --group\\s+- ${group.id}`));
  }
  assert.doesNotMatch(cordis, /serverName: jianzi_workbench/);
});

test('installAgentIntegration 拒绝未知 agent 并在错误中提示 antigravity', (t) => {
  const projectRoot = createTempProject(t);
  assert.throws(
    () => installAgentIntegration({ agent: 'unknown', projectRoot }),
    /antigravity/,
  );
});

test('CLI --help 显示 antigravity、all 与 mcp --group 选项', () => {
  const output = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'agent-integration', 'cli.mjs'), '--help'], {
    encoding: 'utf8',
  });
  assert.match(output, /install --agent codex\|workbuddy\|antigravity\|both\|all/);
  assert.match(output, /mcp \[--group core\|research\|studio\]/);
});
