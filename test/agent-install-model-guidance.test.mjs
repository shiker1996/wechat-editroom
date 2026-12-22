import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeJianziTool, findJianziTool } from '../scripts/agent-integration/tools.mjs';
import { MODEL_SETUP_GUIDE } from '../scripts/agent-integration/install.mjs';
import { APP_VERSION } from '../server/platform/version.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const context = { projectRoot: path.join(os.tmpdir(), 'jianzi-agent-install-model-test-no-project') };

function stubClient({ models, settings = { rsshub: [] } }) {
  const calls = [];
  return {
    calls,
    async get(url) {
      calls.push(url);
      if (url.startsWith('/api/system/health')) return { appVersion: APP_VERSION, node: process.version };
      if (url === '/api/batches?limit=1') return [];
      if (url === '/api/models') return models;
      if (url === '/api/system/settings') return settings;
      throw new Error(`unexpected GET ${url}`);
    },
  };
}

const provider = (overrides = {}) => ({ name: 'default-provider', label: 'Default Provider', model: 'test-model', configured: true, enabled: true, ...overrides });

test('doctor 暴露热点雷达所需的工作台模型状态，并为未配置模型给出下一步', async () => {
  const unconfigured = stubClient({ models: { defaultProvider: 'default-provider', providers: [provider({ configured: false })] } });
  const missing = await executeJianziTool(unconfigured, 'jianzi_doctor', {}, context);
  assert.equal(missing.connected, true);
  assert.equal(missing.modelReadiness.hotspotRadar.ready, false);
  assert.equal(missing.modelReadiness.hotspotRadar.providersKnown, true);
  assert.deepEqual(missing.modelReadiness.hotspotRadar.configuredProviders, []);
  assert.equal(missing.modelReadiness.hotspotRadar.usesSessionModel.includes('externalAgentWriting'), true);
  assert.equal(missing.next_steps?.[0]?.type, 'configure_model');
  assert.match(missing.next_steps[0].message, /热点雷达|工作台模型/);
  assert.ok(unconfigured.calls.includes('/api/models'));

  const configured = stubClient({ models: { defaultProvider: 'default-provider', providers: [provider()] } });
  const ready = await executeJianziTool(configured, 'jianzi_doctor', {}, context);
  assert.equal(ready.modelReadiness.hotspotRadar.ready, true);
  assert.equal(ready.modelReadiness.hotspotRadar.defaultProvider, 'default-provider');
  assert.deepEqual(ready.modelReadiness.hotspotRadar.configuredProviders.map((item) => item.name), ['default-provider']);
  assert.equal(ready.next_steps, undefined);

  const disabledDefault = stubClient({ models: { defaultProvider: 'default-provider', providers: [provider({ enabled: false })] } });
  const disabled = await executeJianziTool(disabledDefault, 'jianzi_doctor', {}, context);
  assert.equal(disabled.modelReadiness.hotspotRadar.ready, false);
  assert.match(disabled.modelReadiness.hotspotRadar.nextStep, /默认工作台模型尚未配置或未启用/);
});

test('settings summary 返回 radar ready、供应商摘要与未配置下一步，不泄露密钥', async () => {
  const unconfigured = stubClient({ models: { defaultProvider: 'p1', providers: [provider({ name: 'p1', configured: false })] } });
  const result = await executeJianziTool(unconfigured, 'jianzi_settings_summary', {}, context);
  assert.equal(result.defaultProvider, 'p1');
  assert.equal(result.providers[0].configured, false);
  assert.equal(result.modelReadiness.hotspotRadar.ready, false);
  assert.match(result.next_step, /尚未配置|未启用/);
  assert.equal('apiKey' in result.providers[0], false);

  const configured = stubClient({ models: { defaultProvider: 'p1', providers: [provider({ name: 'p1' })] } });
  const ready = await executeJianziTool(configured, 'jianzi_settings_summary', {}, context);
  assert.equal(ready.modelReadiness.hotspotRadar.ready, true);
  assert.equal(ready.next_step, undefined);
});

test('安装输出与安装向导都提示热点雷达所需的工作台模型配置', () => {
  assert.ok(MODEL_SETUP_GUIDE.requiredFor.some((item) => /热点雷达/.test(item)));
  assert.ok(MODEL_SETUP_GUIDE.usesSessionModel.some((item) => /写稿/.test(item)));
  assert.match(MODEL_SETUP_GUIDE.nextStep, /modelReadiness\.hotspotRadar\.ready/);
  assert.match(MODEL_SETUP_GUIDE.nextStep, /首次使用 → 连接模型|设置与扩展 → 运行与配置/);
  const installer = read('scripts/agent-integration/install.mjs');
  assert.match(installer, /modelSetup:\s*MODEL_SETUP_GUIDE/);
  const setup = read('scripts/runtime/setup.mjs');
  assert.match(setup, /下一步：启动工作台并配置工作台模型/);
  assert.match(setup, /热点雷达后台分析.*依赖工作台模型/);
  assert.match(setup, /外部 Agent.*当前会话模型/);
  assert.doesNotMatch(setup, /DEEPSEEK_API_KEY|MINIMAX_API_KEY|MOONSHOT_API_KEY|path\.join\(root, '\.env'\)/);
});

test('外部 Agent 安装 Skills、DSH README 与接入指南同步提示配置工作台模型并区分两条路线', () => {
  const setupSource = read('agent-integrations/skills/jianzi-workbench-setup/SKILL.md');
  const setupWorkBuddy = read('agent-integrations/workbuddy/skills/jianzi-workbench-setup/SKILL.md');
  assert.equal(setupWorkBuddy, setupSource, 'WorkBuddy 安装 Skill 副本需与源 Skill 保持一致');
  assert.match(setupSource, /热点雷达/);
  assert.match(setupSource, /modelReadiness\.hotspotRadar/);
  assert.match(setupSource, /外部 Agent.*当前会话模型/);
  assert.match(setupSource, /询问用户/);
  assert.match(setupSource, /API Key/);
  assert.match(setupSource, /暂缓/);
  const onboarding = read('agent-integrations/codex-marketplace/plugin/skills/jianzi-project-onboarding/SKILL.md');
  assert.match(onboarding, /hotspot radar/i);
  assert.match(onboarding, /modelReadiness\.hotspotRadar/);
  assert.match(onboarding, /current session model/i);
  assert.match(onboarding, /ask the user/i);
  assert.match(onboarding, /API key/i);
  assert.match(onboarding, /declines/i);
  const radarSource = read('agent-integrations/skills/jianzi-radar-discovery/SKILL.md');
  const radarWorkBuddy = read('agent-integrations/workbuddy/skills/jianzi-radar-discovery/SKILL.md');
  assert.equal(radarWorkBuddy, radarSource);
  assert.match(radarSource, /modelReadiness\.hotspotRadar\.ready/);
  assert.match(radarSource, /模型服务尚未就绪/);

  const dshReadme = read('agent-integrations/dsh-workbench/README.md');
  assert.match(dshReadme, /热点雷达后台打标.*需要工作台模型/);
  assert.match(dshReadme, /外部 DSH 写作用当前会话模型/);
  assert.match(dshReadme, /modelReadiness\.hotspotRadar\.ready/);
  assert.doesNotMatch(dshReadme, /需要单独配置见字模型吗？\*\* 不需要/);

  for (const file of ['README.md', 'docs/agent-usage-guide.md', 'docs/user-guide.md', 'docs/workflows/external-agent-radar.md']) {
    const source = read(file);
    assert.match(source, /热点雷达/, `${file} 应说明热点雷达依赖`);
    assert.match(source, /工作台模型/, `${file} 应区分工作台模型`);
    assert.match(source, /modelReadiness\.hotspotRadar/, `${file} 应提供可检查的模型状态`);
  }
  assert.match(read('docs/agent-usage-guide.md'), /引导用户自己打开工作台|引导用户自己.*工作台/);
  assert.match(read('docs/workflows/dsh-content-workbench.md'), /热点雷达后台分析必需/);
});

test('MCP 工具描述与 DSH 共用工具包同步，doctor/settings 明确提示模型状态', () => {
  const doctor = findJianziTool('jianzi_doctor');
  const summary = findJianziTool('jianzi_settings_summary');
  assert.match(doctor.description, /modelReadiness\.hotspotRadar/);
  assert.match(summary.description, /modelReadiness\.hotspotRadar\.ready/);
  const bundled = read('agent-integrations/dsh-workbench/shared/tools.mjs');
  assert.match(bundled, /function modelReadiness\(models\)/);
  assert.match(bundled, /modelReadiness: readiness/);
  assert.match(bundled, /配置并测试工作台模型（热点雷达需要）/);
});
