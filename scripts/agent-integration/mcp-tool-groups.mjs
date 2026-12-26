export const LEGACY_SERVER_NAME = 'jianzi_workbench';
export const LEGACY_SERVER_NAMES = Object.freeze([
  'jianzi_workbench',
  'jianzi_workbench_core',
  'jianzi_workbench_research',
  'jianzi_workbench_studio',
]);
export const ANTIGRAVITY_PLUGIN_NAME = 'jz';
export const LEGACY_ANTIGRAVITY_PLUGIN_DIRS = Object.freeze(['jianzi-workbench']);
export const MAX_FULL_MCP_TOOL_NAME_LENGTH = 64;

export const JIANZI_MCP_GROUPS = Object.freeze([
  Object.freeze({ id: 'core', serverName: 'jz_core', pluginServerKey: 'core', label: '诊断、热点雷达、配置、日历与复盘' }),
  Object.freeze({ id: 'research', serverName: 'jz_research', pluginServerKey: 'research', label: '采集源、创作记录、研判与候选池' }),
  Object.freeze({ id: 'studio', serverName: 'jz_studio', pluginServerKey: 'studio', label: '文章成稿、配图排版封面、贴文与图文卡片' }),
]);

export const JIANZI_MCP_GROUP_IDS = Object.freeze(JIANZI_MCP_GROUPS.map((group) => group.id));

const CORE_EXACT = new Set([
  'jianzi_doctor',
  'jianzi_skills_sync',
  'jianzi_workbench_start',
  'jianzi_topic_overview',
]);
const CORE_PREFIXES = [
  'jianzi_radar_',
  'jianzi_daily_',
  'jianzi_account_',
  'jianzi_content_feedback_',
  'jianzi_settings_',
  'jianzi_model_',
  'jianzi_calendar_',
  'jianzi_job_',
];

const STUDIO_EXACT = new Set([
  'jianzi_independent_article_create',
  'jianzi_custom_social_create',
  'jianzi_candidate_repository_inspect',
]);
const STUDIO_PREFIXES = [
  'jianzi_article_',
  'jianzi_cover_',
  'jianzi_micro_post_',
  'jianzi_card_',
];

const RESEARCH_PREFIXES = [
  'jianzi_collectors_',
  'jianzi_collection_',
  'jianzi_collector_',
  'jianzi_integration_',
  'jianzi_batches_',
  'jianzi_batch_',
  'jianzi_research_',
  'jianzi_candidate_',
];

function invalidGroupError(raw) {
  return new Error(`无效的 MCP 工具分组：${raw}；可选值：${JIANZI_MCP_GROUP_IDS.join('、')}`);
}

/** Classify a Jianzi MCP tool name into one of the three balanced server groups. */
export function classifyJianziToolGroup(toolName) {
  const name = String(toolName || '').trim();
  if (CORE_EXACT.has(name) || CORE_PREFIXES.some((prefix) => name.startsWith(prefix))) return 'core';
  if (STUDIO_EXACT.has(name) || STUDIO_PREFIXES.some((prefix) => name.startsWith(prefix))) return 'studio';
  if (RESEARCH_PREFIXES.some((prefix) => name.startsWith(prefix))) return 'research';
  return 'studio';
}

/** Parse optional `--group <id>` / `--group=<id>` CLI arg or `JIANZI_MCP_GROUP` env var. */
export function parseMcpGroupArg(argv = process.argv.slice(2), env = process.env) {
  let raw = '';
  for (let index = 0; index < argv.length; index += 1) {
    const token = String(argv[index] || '');
    if (token === '--group') {
      raw = String(argv[index + 1] ?? '').trim();
      if (!raw) throw invalidGroupError('(empty)');
      break;
    }
    if (token.startsWith('--group=')) {
      raw = token.slice('--group='.length).trim();
      if (!raw) throw invalidGroupError('(empty)');
      break;
    }
  }
  if (!raw && env?.JIANZI_MCP_GROUP != null) {
    raw = String(env.JIANZI_MCP_GROUP).trim();
  }
  if (!raw || raw === 'all') return null;
  if (!JIANZI_MCP_GROUP_IDS.includes(raw)) throw invalidGroupError(raw);
  return raw;
}

/** Filter a tool list to the specified MCP group, or return all tools when group is null/empty. */
export function selectJianziToolsForGroup(tools, group) {
  if (!group) return tools;
  if (!JIANZI_MCP_GROUP_IDS.includes(group)) throw invalidGroupError(group);
  return tools.filter((tool) => classifyJianziToolGroup(tool?.name) === group);
}
