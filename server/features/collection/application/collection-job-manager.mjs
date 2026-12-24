import crypto from 'node:crypto';
import { planRepoDiscoveryQueries, filterRepositoriesByInterest } from '../llm/repo-discovery.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { dedupeCollectedItems, filterCollectedItems } from '../index.mjs';
import { createCollectorRuntime } from '../../../platform/collectors/runtime-registry.mjs';
import { createBuiltinCollectorRegistry } from '../../../platform/collectors/builtin-registry.mjs';
import { createStoreCollectionRunner } from './store-collection-runner.mjs';
import { ExtensionConfigurationService } from '../../../platform/extensions/configuration-service.mjs';
import { bindPipelineHarnessGateway } from '../../../platform/skills/pipeline-runtime.mjs';

function summarizeGitHubAiDiscovery(items = []) {
  const repositories = (items || []).filter((item) => item?.sourceGroup === 'github' && item.repository
    && (item.discoveryChannels || []).includes('ai-search'));
  const categories = ['new', 'active', 'mature'];
  const topicMap = new Map();
  const categoryRepositories = Object.fromEntries(categories.map((category) => [category, new Set()]));
  for (const repo of repositories) {
    for (const context of repo.discoveryContexts || []) {
      if (context.channel !== 'ai-search') continue;
      const label = String(context.label || '未命名主题');
      if (!topicMap.has(label)) topicMap.set(label, { label, repositories: new Set(), categories: Object.fromEntries(categories.map((category) => [category, new Set()])) });
      const topic = topicMap.get(label); const key = String(repo.repository).toLowerCase();
      topic.repositories.add(key);
      const category = context.projectCategory || (context.searchMode === 'evergreen' ? 'mature' : context.searchMode);
      if (categories.includes(category)) { topic.categories[category].add(key); categoryRepositories[category].add(key); }
    }
  }
  return {
    topicCount: topicMap.size, uniqueRepositories: new Set(repositories.map((repo) => String(repo.repository).toLowerCase())).size,
    categories: Object.fromEntries(categories.map((category) => [category, categoryRepositories[category].size])),
    topics: [...topicMap.values()].map((topic) => ({ label: topic.label, uniqueRepositories: topic.repositories.size,
      categories: Object.fromEntries(categories.map((category) => [category, topic.categories[category].size])) })),
  };
}

export class CollectionJobManager {
  constructor(store, config, modelsResolver = null) { this.store = store; this.config = config; this.modelsResolver = modelsResolver; this.jobs = new Map(); }
  startCollection(batchId, sources, maxAgeHours = null) { if (!this.store.getBatch(batchId)) throw new Error('批次不存在'); const running = [...this.jobs.values()].find((job) => job.batchId === batchId && job.status === 'running'); if (running) return running; const job = { id: crypto.randomUUID(), batchId, type: 'collect', sources, maxAgeHours, status: 'running', progress: '准备采集', logs: [], createdAt: new Date().toISOString() }; this.jobs.set(job.id, job); this.runCollection(job).catch(() => {}); return job; }
  log(job, message) { job.progress = message; job.logs.push({ at: new Date().toISOString(), message }); if (job.logs.length > 200) job.logs.shift(); }
  async #githubQueries(job, gateway = null) { const service = new ExtensionConfigurationService({ root: this.config.workspaceRoot, repository: this.store.repositories.extensionSettings }); const manifest = createBuiltinCollectorRegistry().getManifest('github-discovery-collector'); const effective = service.resolve({ extensionType:'collector', extensionId: manifest.id, manifest }).values; const aiCfg = { refreshDays: effective.refreshDays, maxQueries: effective.maxQueries, perQueryLimit: effective.perQueryLimit, relevanceFilter: effective.relevanceFilter, minInterestScore: effective.minInterestScore }; gateway = gateway || (typeof this.modelsResolver === 'function' ? this.modelsResolver() : null); if (!job.sources.includes('github-ai')) return { queries: [], gateway, aiCfg }; const planned = await planRepoDiscoveryQueries({ workspaceRoot: this.config.workspaceRoot, gateway, accountContext: getAccountContext(), refreshDays: Number(aiCfg.refreshDays || 1), maxQueries: Number(aiCfg.maxQueries || 6), log: (message) => this.log(job, message) }); const queries = (planned.queries || []).map((query) => ({ ...query, limit: Number(aiCfg.perQueryLimit || 15) })); this.log(job, `GitHub 查询组${planned.cached ? '复用缓存' : '重新生成'}：${queries.map((query) => query.label).join('、') || '无'}；每条结果保留查询场景元数据`); return { queries, gateway, aiCfg }; }
  #applyGitHubHistoryCoverage(batchId, items, job) { const githubItems = (items || []).filter((item) => item?.sourceGroup === 'github' && item.repository); if (!githubItems.length || typeof this.store.findGitHubHistoryCoverage !== 'function') return items; const coverage = this.store.findGitHubHistoryCoverage(githubItems, { batchId }); let dropped = 0; const result = []; for (const item of items) { if (item?.sourceGroup !== 'github' || !item.repository) { result.push(item); continue; } const match = coverage[String(item.repository).toLowerCase()]; if (!match) { result.push(item); continue; } if (match.status === 'same_repository_published') { dropped += 1; continue; } result.push({ ...item, historyCoverage: match.status, historyPenalty: Number(match.penalty || 0), historyMatches: match.matches?.slice(0, 3) || [] }); } if (dropped) this.log(job, `GitHub 历史覆盖过滤：移除 ${dropped} 个已发布过的同仓库项目`); return result; }
  async runCollection(job) {
    this.store.updateBatch(job.batchId, { status: 'running', stage: 'collect' });
    const harnessRunId = `job:${job.id}`;
    const persistHarnessRun = typeof this.store.startAgentRun === 'function';
    if (persistHarnessRun) {
      const baseGateway = typeof this.modelsResolver === 'function' ? this.modelsResolver() : null;
      this.store.startAgentRun({ id: harnessRunId, entryPoint: 'collection', skillId: 'collection', batchId: job.batchId,
        provider: baseGateway?.config?.defaultProvider || null, rootRunId: harnessRunId, workflowRunId: harnessRunId, stageId: 'collect' });
      this.store.appendAgentRunEvent?.(harnessRunId, { type: 'run.started', entryPoint: 'collection', stageId: 'collect' });
      this.store.saveAgentStep?.({ agentRunId: harnessRunId, step: 0, phase: 'job_started', summary: { type: 'collect' } });
    }
    const sourceTypes = []; if (job.sources.includes('reddit')) sourceTypes.push('reddit'); if (job.sources.includes('paper')) sourceTypes.push('paper'); if (job.sources.includes('rsshub')) { sourceTypes.push('rsshub', 'twitter', 'direct'); sourceTypes.push(...this.store.listCollectionSources().map((source) => source.source_type || source.sourceType).filter((type) => type && !['reddit', 'github', 'github-ai', 'rsshub', 'twitter', 'direct', 'x', 'wechat', 'paper', 'weibo-hot'].includes(type))); } if (job.sources.includes('x')) sourceTypes.push('x'); if (job.sources.includes('wechat')) sourceTypes.push('wechat'); if (job.sources.includes('github')) sourceTypes.push('github'); if (job.sources.includes('github-ai')) sourceTypes.push('github-ai'); if (job.sources.includes('weibo-hot')) sourceTypes.push('weibo-hot');
    const topRuns = new Map(job.sources.map((source) => [source, this.store.startSourceRun(job.batchId, source, {
      rootRunId: harnessRunId, workflowRunId: harnessRunId, stageId: `source:${source}`,
    })]));
    for (const source of job.sources) {
      this.store.appendAgentRunEvent?.(harnessRunId, { type: 'source.started', source, stageId: `source:${source}` });
      this.log(job, `开始采集 ${source}`);
    }
    try {
      const baseGateway = typeof this.modelsResolver === 'function' ? this.modelsResolver() : null;
      const gateway = baseGateway ? bindPipelineHarnessGateway(baseGateway, { store: this.store, batchId: job.batchId, rootRunId: harnessRunId, workflowRunId: harnessRunId, entryPoint: 'collection' }) : null;
      const { queries, aiCfg } = await this.#githubQueries(job, gateway); const configuration = new ExtensionConfigurationService({ root: this.config.workspaceRoot, repository: this.store.repositories.extensionSettings }); const registry = await createCollectorRuntime({ root: this.config.workspaceRoot, config: this.config, onProgress: (message) => this.log(job, message), githubQueries: queries, configurationResolver: (manifest) => configuration.resolve({ extensionType:'collector', extensionId: manifest.id, manifest }) }); const runner = createStoreCollectionRunner({ store: this.store, registry, traceContext: { rootRunId: harnessRunId, workflowRunId: harnessRunId, stageId: 'collect' } }); const run = await runner.run({ batchId: job.batchId, sourceTypes: [...new Set(sourceTypes)], limits: { maxItems: 100 } });
      const quality = filterCollectedItems(run.items); if (quality.dropped.length) { this.store.appendAgentRunEvent?.(harnessRunId, { type: 'quality.filtered', stageId: 'quality-filter', dropped: quality.dropped.length, kept: quality.kept.length }); this.log(job, `采集质量过滤：丢弃 ${quality.dropped.length} 条标题和正文均为空的记录`); } let filtered = quality.kept;
      if (queries.length && aiCfg.relevanceFilter !== false && gateway) {
        const aiRepos = filtered.filter((item) => item.sourceGroup === 'github' && (item.discoveryChannels || []).includes('ai-search'));
        if (aiRepos.length) {
          const kept = await filterRepositoriesByInterest({ gateway, accountContext: getAccountContext(), repos: aiRepos,
            threshold: Number(aiCfg.minInterestScore || 6), log: (message) => this.log(job, message) });
          const keep = new Map(kept.map((item) => [String(item.repository || '').toLowerCase(), item]));
          filtered = filtered.map((item) => item.sourceGroup === 'github' && (item.discoveryChannels || []).includes('ai-search')
            ? (keep.get(String(item.repository || '').toLowerCase()) || ((item.discoveryChannels || []).some((channel) => channel !== 'ai-search') ? item : null))
            : item).filter(Boolean);
          const aiRanked = filtered.filter((item) => item.sourceGroup === 'github' && (item.discoveryChannels || []).includes('ai-search'))
            .sort((a, b) => Number(b.interestScore ?? -1) - Number(a.interestScore ?? -1));
          let aiIndex = 0;
          filtered = filtered.map((item) => item.sourceGroup === 'github' && (item.discoveryChannels || []).includes('ai-search')
            ? aiRanked[aiIndex++] : item);
        }
      }
      // Score the interest pool before comparing it with other discovery channels.
      const deduped = dedupeCollectedItems(filtered, { preferGithubInterest: true });
      if (deduped.dropped.length) {
        this.store.appendAgentRunEvent?.(harnessRunId, { type: 'quality.deduped', stageId: 'identity-dedup', dropped: deduped.dropped.length, kept: deduped.kept.length });
      }
      filtered = deduped.kept;
      filtered = this.#applyGitHubHistoryCoverage(job.batchId, filtered, job);
      if (queries.length && job.sources.includes('github-ai')) {
        const summary = summarizeGitHubAiDiscovery(filtered);
        this.log(job, `GitHub AI 兴趣发现日汇总：${summary.uniqueRepositories} 个去重仓库；新项目 ${summary.categories.new}、活跃项目 ${summary.categories.active}、成熟项目 ${summary.categories.mature}；覆盖 ${summary.topicCount} 个主题`);
        this.store.appendAgentRunEvent?.(harnessRunId, { type: 'github.discovery.summary', stageId: 'github-summary', summary });
      }
      for (const source of job.sources) {
        const selected = filtered.filter((item) => source === 'reddit' ? item.sourceGroup === 'reddit' : source === 'paper' ? item.sourceGroup === 'paper' : source === 'github' || source === 'github-ai' ? item.collectionSourceType === source : source === 'x' ? item.sourceGroup === 'x' : source === 'wechat' ? item.sourceGroup === 'wechat' : source === 'weibo-hot' ? item.sourceGroup === 'weibo-hot' : !['reddit', 'github', 'x', 'wechat', 'paper', 'weibo-hot'].includes(item.sourceGroup));
        const sourceResults = run.results.filter((item) => source === 'reddit' ? item.sourceType === 'reddit' : source === 'paper' ? item.sourceType === 'paper' : source === 'github' || source === 'github-ai' ? item.sourceType === source : source === 'x' ? item.sourceType === 'x' : source === 'wechat' ? item.sourceType === 'wechat' : source === 'weibo-hot' ? item.sourceType === 'weibo-hot' : !['reddit', 'github', 'x', 'wechat', 'paper', 'weibo-hot'].includes(item.sourceType));
        const success = sourceResults.some((item) => item.status === 'ok');
        const providerResults = sourceResults.flatMap((item) => item.result?.provenance?.sourceResults || []);
        this.store.addHotspots(job.batchId, source === 'github-ai' ? 'github' : source, selected);
        this.store.finishSourceRun(topRuns.get(source), success ? 'success' : 'failed', selected.length, success ? null : '所有具体来源均采集失败', {
          indexFailure: sourceResults.length === 0,
        });
        this.store.appendAgentRunEvent?.(harnessRunId, { type: success ? 'source.completed' : 'source.failed', source, stageId: `source:${source}`, status: success ? 'success' : 'failed', itemCount: selected.length,
          attempts: sourceResults.reduce((count, item) => count + (item.attempts?.length || 1), 0),
          ...(providerResults.length ? { providerResults } : {}),
          ...(sourceResults.some((item) => item.result?.warnings?.length) ? { warnings: sourceResults.flatMap((item) => item.result?.warnings || []) } : {}),
          ...(!success ? { error: sourceResults.find((item) => item.result?.error)?.result.error.message || '所有具体来源均采集失败' } : {}) });
        for (const providerResult of providerResults) this.log(job, `论文来源 ${providerResult.source}：${providerResult.status}，接口候选 ${providerResult.fetchedCount} 条，保留 ${providerResult.keptCount} 条${providerResult.error ? `，失败：${providerResult.error}` : ''}`);
        this.log(job, `${source} ${success ? '完成' : '失败'}，共 ${selected.length} 条`);
      }
      const successes = job.sources.filter((source) => this.store.getSourceRun(topRuns.get(source))?.status === 'success').length; job.status = successes ? 'completed' : 'failed'; job.finishedAt = new Date().toISOString(); this.store.updateBatch(job.batchId, { status: successes ? 'review' : 'blocked', stage: successes ? 'synthesis' : 'collect' }); if (persistHarnessRun) { this.store.appendAgentRunEvent?.(harnessRunId, { type: successes ? 'run.completed' : 'run.failed', stageId: 'collect' }); this.store.saveAgentStep?.({ agentRunId: harnessRunId, step: 0, phase: successes ? 'job_completed' : 'job_failed', summary: { type: 'collect', successes } }); this.store.finishAgentRun?.(harnessRunId, { status: successes ? 'completed' : 'failed', modelSteps: 0, toolCalls: 0, ...(successes ? {} : { error: '所有具体来源均采集失败' }) }); } this.pruneTerminalJobs();
    } catch (error) { for (const source of job.sources) this.store.finishSourceRun(topRuns.get(source), 'failed', 0, error.message); this.log(job, `采集失败：${error.message}`); job.status = 'failed'; job.finishedAt = new Date().toISOString(); this.store.updateBatch(job.batchId, { status: 'blocked', stage: 'collect' }); if (persistHarnessRun) { this.store.appendAgentRunEvent?.(harnessRunId, { type: 'run.failed', stageId: 'collect', error: error.message }); this.store.finishAgentRun?.(harnessRunId, { status: 'failed', modelSteps: 0, toolCalls: 0, error: error.message }); } this.pruneTerminalJobs(); }
  }
  pruneTerminalJobs(limit = 100) { const terminal = [...this.jobs.values()].filter((job) => ['completed', 'failed', 'interrupted'].includes(job.status)); for (const job of terminal.slice(0, Math.max(0, terminal.length - limit))) this.jobs.delete(job.id); }
  get(id) { return this.jobs.get(id) || null; }
}
