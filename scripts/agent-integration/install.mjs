import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncInstalledSkillCopies } from './skill-copies.mjs';
import {
  ANTIGRAVITY_PLUGIN_NAME,
  JIANZI_MCP_GROUPS,
  LEGACY_ANTIGRAVITY_PLUGIN_DIRS,
  LEGACY_SERVER_NAME,
  LEGACY_SERVER_NAMES,
} from './mcp-tool-groups.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const SKILL_SOURCE = path.join(REPO_ROOT, 'agent-integrations', 'skills');
const SERVER_FILE = path.join(REPO_ROOT, 'scripts', 'agent-integration', 'mcp-server.mjs');
const SERVER_NAME = LEGACY_SERVER_NAME;
const MANAGED_SERVER_NAMES = new Set([...LEGACY_SERVER_NAMES, ...JIANZI_MCP_GROUPS.map((group) => group.serverName)]);
const MANAGED_ANTIGRAVITY_KEYS = new Set([...MANAGED_SERVER_NAMES, ...JIANZI_MCP_GROUPS.map((group) => group.pluginServerKey)]);

const PLUGIN_DIR_NAME = ANTIGRAVITY_PLUGIN_NAME;

export const MODEL_SETUP_GUIDE = Object.freeze({
  requiredFor: ['热点雷达后台打标、事件卡、事件关系与价值分析', '雷达选题拆解', '每日早报生成', '见字内部 AI 生成'],
  usesSessionModel: ['外部 Agent 研判', '写稿', '排版', '封面', '图文生成'],
  nextStep: '启动工作台后，在「首次使用 → 连接模型」或「设置与扩展 → 运行与配置」添加模型供应商与模型、填入 API Key 并测试连接。连接 MCP 后调用 jianzi_settings_summary 或 jianzi_doctor 检查 modelReadiness.hotspotRadar.ready；为 false 时热点雷达后台分析不会生成事件卡和推荐。外部 Agent 写作用当前会话模型，无需将会话凭据写入工作台。',
});

function resolvePaths(projectRoot = REPO_ROOT) {
  return {
    skillSource: path.join(projectRoot, 'agent-integrations', 'skills'),
    serverFile: path.join(projectRoot, 'scripts', 'agent-integration', 'mcp-server.mjs'),
    packageJsonPath: path.join(projectRoot, 'package.json'),
  };
}

function readProjectVersion(projectRoot = REPO_ROOT) {
  const { packageJsonPath } = resolvePaths(projectRoot);
  if (!fs.existsSync(packageJsonPath)) return '1.0.0';
  try {
    const parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function installSkills(projectRoot, targetRoot) {
  return syncInstalledSkillCopies(projectRoot, { targetRoots: [targetRoot] }).installed.map((entry) => entry.targetDirectory);
}

const tomlString = (value) => JSON.stringify(String(value));
function tomlArray(values) { return `[${values.map(tomlString).join(', ')}]`; }

function removeManagedTomlSections(original) {
  const lines = original.split(/\r?\n/);
  const headers = new Set([...MANAGED_SERVER_NAMES].map((name) => `[mcp_servers.${name}]`));
  let index = 0;
  while (index < lines.length) {
    if (!headers.has(lines[index].trim())) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && !/^\s*\[[^\]]+\]\s*$/.test(lines[end])) end += 1;
    lines.splice(index, end - index);
  }
  return lines.join('\n').trimEnd();
}

function removeManagedJsonServers(mcpServers, keys = MANAGED_SERVER_NAMES) {
  for (const name of keys) delete mcpServers[name];
}

function cleanupLegacyAntigravityPlugins(projectRoot) {
  const pluginsRoot = path.join(projectRoot, '.agents', 'plugins');
  for (const legacyDir of LEGACY_ANTIGRAVITY_PLUGIN_DIRS) {
    const legacyPath = path.join(pluginsRoot, legacyDir);
    const legacyManifestPath = path.join(legacyPath, 'plugin.json');
    if (!fs.existsSync(legacyManifestPath)) continue;
    try {
      const legacyManifest = JSON.parse(fs.readFileSync(legacyManifestPath, 'utf8'));
      if (legacyManifest?.name === legacyDir) fs.rmSync(legacyPath, { recursive: true, force: true });
    } catch {
      // Leave unrecognized or unreadable directories untouched.
    }
  }
}

function installCodex(projectRoot = REPO_ROOT) {
  const { serverFile } = resolvePaths(projectRoot);
  const configDir = path.join(projectRoot, '.codex');
  const configPath = path.join(configDir, 'config.toml');
  fs.mkdirSync(configDir, { recursive: true });
  const original = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const current = removeManagedTomlSections(original);
  const sections = JIANZI_MCP_GROUPS.map((group) => [
    `[mcp_servers.${group.serverName}]`,
    `command = ${tomlString(process.execPath)}`,
    `args = ${tomlArray([serverFile, '--group', group.id])}`,
    `cwd = ${tomlString(projectRoot)}`,
    'startup_timeout_sec = 15',
    'tool_timeout_sec = 300',
  ].join('\n')).join('\n\n');
  fs.writeFileSync(configPath, `${current ? `${current}\n\n` : ''}${sections}\n`, 'utf8');
  return {
    configPath,
    servers: JIANZI_MCP_GROUPS.map((group) => group.serverName),
    skills: installSkills(projectRoot, path.join(projectRoot, '.agents', 'skills')),
  };
}

function installWorkBuddy(projectRoot = REPO_ROOT) {
  const { serverFile } = resolvePaths(projectRoot);
  const configPath = path.join(projectRoot, '.mcp.json');
  let config = { mcpServers: {} };
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    try { config = JSON.parse(raw); }
    catch { throw new Error(`${configPath} 不是标准 JSON；为保留现有配置，未覆盖该文件。`); }
  }
  config.mcpServers ||= {};
  removeManagedJsonServers(config.mcpServers);
  for (const group of JIANZI_MCP_GROUPS) {
    config.mcpServers[group.serverName] = {
      type: 'stdio',
      command: process.execPath,
      args: [serverFile, '--group', group.id],
      timeout: 120000,
    };
  }
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  const installedSkills = installSkills(projectRoot, path.join(projectRoot, '.codebuddy', 'skills'));
  return { configPath, servers: JIANZI_MCP_GROUPS.map((group) => group.serverName), skills: installedSkills };
}

function installAntigravity(projectRoot = REPO_ROOT) {
  const { serverFile } = resolvePaths(projectRoot);
  cleanupLegacyAntigravityPlugins(projectRoot);
  const pluginDir = path.join(projectRoot, '.agents', 'plugins', PLUGIN_DIR_NAME);
  const manifestPath = path.join(pluginDir, 'plugin.json');
  const configPath = path.join(pluginDir, 'mcp_config.json');
  fs.mkdirSync(pluginDir, { recursive: true });

  const manifest = {
    name: PLUGIN_DIR_NAME,
    displayName: '见字内容工作台',
    version: readProjectVersion(projectRoot),
    description: '连接本机见字内容创作工作台 MCP 服务，用于热点雷达发现、选题研判、公众号成稿排版封面、社交图文与微头条创作。',
    suggestedPrompts: [
      '检查见字工作台连接、热点雷达模型状态和采集源配置',
      '查看见字热点雷达最新推荐事件，等我选择后创建创作记录',
      '列出当前创作记录的文章或图文候选，等我选定后继续创作',
    ],
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  let config = { mcpServers: {} };
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    try { config = JSON.parse(raw); }
    catch { throw new Error(`${configPath} 不是标准 JSON；为保留现有配置，未覆盖该文件。`); }
  }
  config.mcpServers ||= {};
  removeManagedJsonServers(config.mcpServers, MANAGED_ANTIGRAVITY_KEYS);
  for (const group of JIANZI_MCP_GROUPS) {
    config.mcpServers[group.pluginServerKey] = {
      command: process.execPath,
      args: [serverFile, '--group', group.id],
      env: {
        JIANZI_PROJECT_ROOT: projectRoot,
      },
    };
  }
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  const installedSkills = installSkills(projectRoot, path.join(projectRoot, '.agents', 'skills'));
  return { pluginDir, manifestPath, configPath, servers: JIANZI_MCP_GROUPS.map((group) => group.serverName), skills: installedSkills };
}

export function installAgentIntegration({ agent = 'both', projectRoot = REPO_ROOT } = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const { skillSource } = resolvePaths(resolvedRoot);
  const targets = agent === 'both'
    ? ['codex', 'workbuddy']
    : agent === 'all'
      ? ['codex', 'workbuddy', 'antigravity']
      : [agent];
  if (targets.some((target) => !['codex', 'workbuddy', 'antigravity'].includes(target))) {
    throw new Error('agent 必须是 codex、workbuddy、antigravity、both 或 all');
  }
  const result = { projectRoot: resolvedRoot, installed: [], modelSetup: MODEL_SETUP_GUIDE };
  if (targets.includes('codex')) {
    const codexConfig = installCodex(resolvedRoot);
    result.installed.push({ agent: 'codex', config: codexConfig, skills: skillSource, note: 'Codex 已通过项目级 MCP 配置连接；请在 Codex 中信任此项目目录后重启 MCP。' });
  }
  if (targets.includes('workbuddy')) {
    const installed = installWorkBuddy(resolvedRoot);
    result.installed.push({ agent: 'workbuddy', ...installed, note: '若 WorkBuddy 版本不读取项目级 .mcp.json，请导入 agent-integrations/workbuddy 连接器包或按 MCP 文档手动添加 stdio server。' });
  }
  if (targets.includes('antigravity')) {
    const installed = installAntigravity(resolvedRoot);
    result.installed.push({ agent: 'antigravity', ...installed, note: 'Antigravity 已生成项目级插件 .agents/plugins/jz/（暴露 jz_core、jz_research、jz_studio）并同步 Skills 到 .agents/skills/；请刷新插件/MCP 或重启 Antigravity 以加载全部 jianzi_* 工具。' });
  }
  return result;
}

export function agentIntegrationRoot() { return REPO_ROOT; }
