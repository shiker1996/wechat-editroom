import fs from 'node:fs';
import path from 'node:path';

const defaults = {
  port: 4317,
  workspaceRoot: '.',
  contentRoots: [],
  reddit: {
    cdpUrl: 'http://localhost:9333',
    navigationTimeoutMs: 30000,
  },
  rsshub: {
    baseUrl: 'http://127.0.0.1:1200',
    rootDir: 'RSSHub',
    startScript: 'scripts/runtime/rsshub-start.ps1',
    stopScript: 'scripts/runtime/rsshub-stop.ps1',
    pidFile: 'data/rsshub.pid',
    startupTimeoutMs: 180000,
    keepAlive: true,
    maxAgeHours: 168,
    allowUndated: true,
    concurrency: 5,
  },
  githubDiscovery:{enabled:true,createdWithinDays:30,activeSearchEnabled:true,activeWithinDays:30,activeMinStars:100,evergreenSearchEnabled:true,evergreenWithinDays:180,evergreenMinStars:500,minStars:1000,limit:30,cacheTtlMs:1800000,
    // AI 兴趣仓库发现：LLM 按账号内容支柱生成 Search 查询组（refreshDays 内复用缓存），
    // 搜到的仓库再经兴趣相关性打分过滤；任一环节失败自动退化为纯规则发现
    aiQueries:{enabled:true,refreshDays:1,maxQueries:6,perQueryLimit:15,relevanceFilter:true,minInterestScore:6}},
  llm: {
    defaultProvider: 'deepseek',
    // 页面只配置三个模型档位；deterministic 为固定的程序化档位。
    // 空对象保持旧的“任务级 provider”行为。
    modelProfiles: {},
    // 可选的高级阶段级 provider 覆盖，不在普通配置页暴露。
    // 子阶段键使用 stage-model-routing.mjs 中的稳定 ID，例如 drafting.body。
    stageModels: {},
    // 供应商连接与可选模型分离；运行时会将 connections + providers 展开为兼容的模型配置。
    connections: {},
    requestTimeoutMs: 300000,
    safetyReserveTokens: 2048,
    recentMessageCount: 8,
    providers: {
      deepseek: {
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        // 保持现有链路；验证具体模型后可切换为 responses
        protocol: 'chat_completions',
        model: 'deepseek-v4-flash',
        apiKeyEnv: 'DEEPSEEK_API_KEY',
        contextWindow: 900000,
        maxOutputTokens: 16384,
        maxTokensField: 'max_tokens',
        taggingChunkSize: 8,
        taggingConcurrency: 6,
        supportsJsonMode: true,
        supportsNativeTools: true,
        supportsToolCallStreaming: true,
        // v4-flash 支持 thinking 开关；gateway 按调用用途决定是否关闭推理（结构化抽取关闭，对话/写作保持开启）
        supportsThinkingToggle: true,
        responsesReasoningToggle: true,
        // thinking 开启时追加的推理 token 余量（推理与内容共享 max_tokens）
        thinkingReserveTokens: 8000,
        // 推理强度 low/high/max（v4-flash 三档均支持）；默认 low 收敛思维链长度，避免推理失控吃光输出预算
        reasoningEffort: 'low',
        enabled: true,
      },
      minimax: {
        label: 'MiniMax',
        baseUrl: 'https://api.minimaxi.com/v1',
        protocol: 'chat_completions',
        model: 'MiniMax-M2.7',
        apiKeyEnv: 'MINIMAX_API_KEY',
        contextWindow: 204800,
        maxOutputTokens: 2048,
        maxTokensField: 'max_completion_tokens',
        taggingChunkSize: 2,
        taggingConcurrency: 4,
        supportsJsonMode: true,
        enabled: true,
        webSearchConfig: { payloadKey: 'enable_web_search', payloadValue: true },
      },
      kimi: {
        label: 'Kimi',
        baseUrl: 'https://api.moonshot.cn/v1',
        protocol: 'chat_completions',
        model: 'kimi-k2.6',
        apiKeyEnv: 'MOONSHOT_API_KEY',
        contextWindow: 262144,
        maxOutputTokens: 16384,
        maxTokensField: 'max_tokens',
        taggingChunkSize: 8,
        taggingConcurrency: 6,
        supportsJsonMode: true,
        enabled: true,
        webSearchConfig: { payloadKey: 'enable_search', payloadValue: true },
      },
    },
  },
  tavily: { enabled: false, apiKeyEnv: 'TAVILY_API_KEY', maxResults: 5 },
  // 文档检索槽位（cap_content_document_search）：用户明确授权的本地知识库根目录（如 Obsidian vault），
  // 只读扫描，未配置时文档检索开关不生效
  documentSearch: { roots: [] },
  // 抓取路由与质量评分阈值（待办 7-P1/P2）；评分权重与拦截词表在 plugins/url-fetch/source-quality.mjs 内
  sourceFetch: {
    upgradeThreshold: 55,    // Python 抓取质量分低于此值才升级 Firecrawl（计费）
    rssContentMinChars: 800, // RSS 摘要达到此长度视为可用正文，免抓
    rssFallbackMinChars: 200,// 抓取全部失败时，摘要兜底降级的最小长度
    githubMinChars: 200,     // GitHub README 低于此长度视为不可用，落回通用抓取
  },
  // 雷达「补充详情」的手动抓取预算；抓取本身走 sourceFetch + URL 抓取能力配置。
  // 计数项或冷却时间设为 0 表示不限制。
  radarEnrich: {
    perEventFetchLimit: 0,    // 每次点击每个事件最多联网抓取链接数；0 = 不限制
    dailyFetchLimit: 0,       // 每 UTC 日全站最多联网尝试次数；0 = 不限制
    failureCooldownMs: 3600000, // 失败记录冷却，期间不重试
    maxContentChars: 30000,   // 单篇正文入库上限
    maxBulkEvents: 9,         // 一次批量补充最多事件数
    maxConcurrentEvents: 3,   // 批量补充并发事件数
  },
  // 归组后、标签/事件卡/价值评估前的统一证据补证。只做抓取与规范化，不新增模型调用；
  // 证据快照供雷达、创作记录和后续外部 Agent 共用。每日联网预算沿用 radarEnrich.dailyFetchLimit。
  radarEvidence: {
    enabled: true,
    autoEventLimit: 12,       // 每轮优先补证的事件数，关注事件始终优先纳入
    preferAccountValue: false, // 按账号价值优先补证，需显式启用
    perEventFetchLimit: 2,    // 自动补证每个事件最多尝试的链接数
    maxConcurrentEvents: 2,
  },
  // AI 后台任务并发：候选级任务（文章 / 图文 / 排版 / 自主写作）按候选并行，
  // 批次级任务（打标 / 研判 / 自动流程）同批次互斥；超出上限的任务排队等待。
  aiJobs: { maxConcurrent: 2 },
  // 用户交互型 Agent 允许完成“读取资料 → 检索/搜索 → 更新底稿 → 回复”的完整回合。
  conversationAgent: {
    maxModelSteps: 6, maxToolCalls: 10, maxParallelToolCalls: 3,
    maxToolResultChars: 12000, maxTotalToolResultChars: 64000, timeoutMs: 600000,
  },
  // 成稿字数门禁（可见字符，口径见 server/shared/domain/markdown-visible-chars.mjs）：
  // 成稿 / 早报 / 自主写作三条链路与编辑器终稿保存统一从这里读取；
  // pipelines 下可按链路做差异覆盖（缺省回退全局目标与 min/max）；
  // 单技能仍可在技能覆盖层 gates.length 做最终覆盖（优先级最高）。
  articleLength: {
    targetVisibleChars: 1600,
    minVisibleChars: 1300,
    maxVisibleChars: 1800,
    pipelines: { article: {}, daily: {}, tutorial: {} },
  },
};

// 解析某条链路的有效字数目标和区间：pipelines[chain] 差异覆盖 → 全局配置 → 内置默认。
export function resolveArticleLength(config, chain) {
  const base = config?.articleLength ?? {};
  const override = (chain && base.pipelines?.[chain]) ?? {};
  const min = Number(override.minVisibleChars ?? base.minVisibleChars ?? 1300);
  const max = Number(override.maxVisibleChars ?? base.maxVisibleChars ?? 1800);
  const requestedTarget = Number(override.targetVisibleChars ?? base.targetVisibleChars ?? 1600);
  if(!Number.isFinite(min)||!Number.isFinite(max)||!Number.isFinite(requestedTarget)||min<0||max<=0||min>max)throw new Error(`文章字数配置无效：minVisibleChars=${String(override.minVisibleChars??base.minVisibleChars)}, maxVisibleChars=${String(override.maxVisibleChars??base.maxVisibleChars)}, targetVisibleChars=${String(override.targetVisibleChars??base.targetVisibleChars)}`);
  const targetVisibleChars=Math.min(max,Math.max(min,requestedTarget));
  return { min, max, targetVisibleChars };
}

function merge(base, override) {
  const result = {};
  for (const [key, value] of Object.entries(base ?? {})) {
    result[key] = value && typeof value === 'object'
      ? Array.isArray(value) ? [...value] : merge(value, {})
      : value;
  }
  for (const [key, value] of Object.entries(override ?? {})) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? merge(base[key] ?? {}, value)
      : value;
  }
  return result;
}

export function loadConfig(root = process.cwd(), options = {}) {
  const configRoot = path.resolve(options.configRoot || process.env.WORKBENCH_CONFIG_ROOT || root);
  const localPath = path.join(configRoot, 'config.local.json');
  const local = fs.existsSync(localPath)
    ? JSON.parse(fs.readFileSync(localPath, 'utf8'))
    : {};
  const config=merge(defaults, local);
  const requestedWorkspaceRoot = options.workspaceRoot || process.env.WORKBENCH_WORKSPACE_ROOT || config.workspaceRoot;
  if(requestedWorkspaceRoot)config.workspaceRoot=path.isAbsolute(requestedWorkspaceRoot)
    ?path.resolve(requestedWorkspaceRoot)
    :path.resolve(configRoot,requestedWorkspaceRoot);
  config.contentRoots=(config.contentRoots||[]).map((value)=>path.isAbsolute(value)?value:path.resolve(configRoot,value));
  const resourceRoot = path.resolve(process.env.WORKBENCH_RESOURCE_ROOT || root);
  for(const key of ['rootDir','startScript','stopScript','pidFile']){
    const value=config.rsshub?.[key];
    if(!value)continue;
    let normalized=String(value).trim();
    if(key==='startScript'||key==='stopScript'){
      const file=key==='startScript'?'rsshub-start.ps1':'rsshub-stop.ps1';
      const legacyRelative=path.join('scripts',file);
      const legacyAbsolute=path.join(configRoot,legacyRelative);
      if(path.normalize(normalized).toLowerCase()===path.normalize(legacyRelative).toLowerCase()
        ||path.normalize(normalized).toLowerCase()===path.normalize(legacyAbsolute).toLowerCase()){
        normalized=path.join('scripts','runtime',file);
      }
    }
    const normalizedForComparison = normalized.replaceAll('\\', '/').toLowerCase();
    const resourceScriptPrefix = 'scripts/runtime/';
    const useResourceRoot = (key === 'startScript' || key === 'stopScript')
      && process.env.WORKBENCH_DESKTOP === '1'
      && normalizedForComparison.startsWith(resourceScriptPrefix);
    config.rsshub[key]=path.isAbsolute(normalized)?normalized:path.resolve(useResourceRoot ? resourceRoot : configRoot,normalized);
  }
  const envPort=Number(process.env.WORKBENCH_PORT);
  if(Number.isInteger(envPort)&&envPort>0&&envPort<65536)config.port=envPort;
  return config;
}
