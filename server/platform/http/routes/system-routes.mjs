import { usageReport } from '../../jobs/usage-report.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkReddit } from '../../../../plugins/reddit/collector.mjs';
import { testFeedSubscription } from '../../../../plugins/feed/collector.mjs';
import { checkRssHub, ensureStarted, stopRssHub, testSubscription } from '../../../../plugins/rsshub/collector.mjs';
import {
  addSubscription,
  listSubscriptions,
  removeSubscription,
  subscriptionTestInput,
  updateSubscription,
} from '../../../features/collection/application/subscriptions.mjs';
import { validateWorkbenchBackup } from '../../artifacts/backup-archive.mjs';
import { getGitHubApiHealth } from '../../connectors/github-client.mjs';
import { getRuntimeSettings, runPowerShellScript, updateRuntimeSettings } from '../../integrations/runtime-settings.mjs';
import { inspectRsshubEnvironment, installRsshub } from '../../integrations/rsshub-installer.mjs';
import { createModelConnection, createModelProvider, deleteModelConnection, syncModelConnectionFromDatabase, syncModelProviderFromDatabase } from '../../integrations/model-provider-settings.mjs';
import { SkillRegistry } from '../../skills/registry.mjs';
import { BUILTIN_PLUGINS, getToolRegistry, reloadToolRegistry } from '../../tools/index.mjs';
import { writeToolPluginSetting, writeToolPluginSettings } from '../../tools/settings.mjs';
import { readActiveSkillConfig } from '../../skills/configuration.mjs';
import { readAgentConsumers } from '../../tools/dependency-baseline.mjs';
import { assertAuthorizationChange, describeSkillAuthorization, previewSkillAuthorizationChange, saveSkillAuthorization } from '../../skills/capability-authorization.mjs';
import { loadSkillBundle } from '../../llm/skill-runtime.mjs';
import {
  installToolPlugin, listToolPluginInstallEvents, listToolPluginVersions, readToolPluginCatalog,
  rollbackToolPlugin, setInstalledToolPluginStatus, uninstallToolPlugin, validateToolPluginDirectory,
} from '../../tools/package-manager.mjs';
import {
  confirmRemotePluginFirstRun,
  installRemotePlugin, listRemotePluginEvents, readRemotePluginCatalog, setRemotePluginStatus,
  uninstallRemotePlugin, validateRemotePluginManifest,
} from '../../tools/remote-package-manager.mjs';
import { clearRemoteCredential, credentialStatus, setRemoteCredential } from '../../tools/remote-credentials.mjs';
import { createRemoteAdapter } from '../../tools/remote-adapter.mjs';
import {
  installSkillPackage, listSkillInstallEvents, readSkillPackageCatalog, setInstalledSkillStatus,
  setSkillEntryDefault, setSkillStageDefault, uninstallSkillPackage, validateSkillPackageDirectory, validateSkillZipPackage,
} from '../../skills/package-manager.mjs';
import { listArticleStageSkillSlots, listEntryWriterSkills } from '../../skills/entry-routing.mjs';
import { listInformationCapabilitySlots, setInformationCapabilitySlot } from '../../tools/capability-slots.mjs';
import { analyzeImplementationImpact, buildCapabilityGraph } from '../../tools/capability-graph.mjs';
import { invalidateCapabilityHealthCache, prefetchCapabilityHealth } from '../../tools/health-check.mjs';
import { migrateLegacyCapabilityRoutes, readCapabilityRoutes, setCapabilityRoute } from '../../tools/capability-routes.mjs';
import { addCapabilityCatalogEntries, catalogDraftsForManifest, findUnregisteredCapabilities } from '../../tools/capability-catalog.mjs';
import { ExtensionConfigurationService, LEGACY_CONFIGURATION_FALLBACK_REMOVAL_VERSION } from '../../extensions/configuration-service.mjs';
import { writeCollectorToolSetting } from '../../collectors/settings.mjs';
import { buildConfigurationCatalog, findConfigurationResource } from '../../extensions/configuration-catalog.mjs';
import { createBuiltinCollectorRegistry } from '../../collectors/builtin-registry.mjs';
import { APP_VERSION } from '../../version.mjs';
import { CollectionSourceService, sourceInputForPlugin, assistStaticPage, normalizeExternalIngest } from '../../../features/collection/index.mjs';
import { describeBatchSourceGroups } from '../../../features/collection/application/batch-source-selection.mjs';
import { createCollectorRuntime, listCollectorPluginStates } from '../../collectors/runtime-registry.mjs';
import { confirmCollectorPluginFirstRun, installCollectorPlugin, listCollectorPluginEvents, listCollectorPluginVersions, readCollectorPluginCatalog, rollbackCollectorPlugin, setCollectorPluginStatus, uninstallCollectorPlugin, validateCollectorPluginDirectory } from '../../collectors/package-manager.mjs';
import { boundedLimit, createNdjsonSession } from '../route-helpers.mjs';
import { cancelAgentRun, isAgentRunActive } from '../../agent/run-control.mjs';
import { stageSkillPackageRestore, stageWritingSkillRestore } from './system-restore-transactions.mjs';
import { buildReplayFixture, buildRunMetrics, compareRunTraces } from '../../agent/replay.mjs';
import { createRequestHarnessGateway, resolveSkillToolPolicy } from '../../skills/pipeline-runtime.mjs';
import { buildRunInput, readRunInputDownload } from '../../agent/run-input.mjs';
import { runEditorialAgentTurn } from '../../../features/articles/application/agent/editorial-adapter.mjs';
import { extractLocalProjectPath } from '../../integrations/local-project-reader.mjs';
import { getAccountContext, isAccountContextConfigured, saveAccountContext } from '../../application/account-context-service.mjs';
import { runAccountContextAgentTurn } from '../../application/account-context-agent.mjs';
import { runWithThinkingSink } from '../../llm/gateway.mjs';

function skillsUsingCapabilities(root, capabilities) {
  const expected=new Set(capabilities);
  return new SkillRegistry({workspaceRoot:root}).list().flatMap((skill)=>{
    const active=readActiveSkillConfig(root,skill.id);
    const declared=[...(skill.requiredCapabilities||[]),...(skill.optionalCapabilities||[])];
    return (active?.allowedTools||declared).some((capability)=>expected.has(capability))
      ? [{id:skill.id,name:skill.name}]
      : [];
  });
}

function requirePluginAdmin(request){
  if(!request.localSecurity?.consume(request,'plugin-admin')){
    const error=new Error('缺少有效的本地管理员操作确认');
    error.code='ADMIN_CONFIRMATION_REQUIRED';
    throw error;
  }
}

function validIngestToken(request, config) {
  const expected = String(config?.collection?.ingestToken || process.env.WORKBENCH_INGEST_TOKEN || '').trim();
  if (!expected) return { ok: false, status: 503, error: '外部采集入口尚未配置 WORKBENCH_INGEST_TOKEN' };
  const match = String(request.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  const supplied = match?.[1] || '';
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right)
    ? { ok: true }
    : { ok: false, status: 401, error: '外部采集令牌无效' };
}

function failedToolRunIds(trace = {}) {
  const ids = new Set();
  const failedStatus = (value) => ['failed', 'error'].includes(String(value || '').toLowerCase());
  for (const call of [...(trace.toolCalls || []), ...(trace.toolExecutions || [])]) {
    if (!(failedStatus(call.status) || call.error_code || call.errorCode)) continue;
    if (call.agent_run_id || call.agentRunId) ids.add(String(call.agent_run_id || call.agentRunId));
  }
  for (const item of trace.events || []) {
    const event = item?.event || item || {};
    if (String(event.type || '').toLowerCase() !== 'tool.failed' && !(String(event.type || '').toLowerCase().startsWith('tool.') && (failedStatus(event.status) || event.error))) continue;
    if (event.agentRunId || event.agent_run_id) ids.add(String(event.agentRunId || event.agent_run_id));
  }
  return ids;
}

export async function handleSystemRoutes(context) {
  const {
    request, response, pathname, searchParams, root, resourceRoot = root, config, store, batchWorkdir,
    json, body, binaryBody, createWorkbenchBackup, models, aiJobs, candidateEventGroups,
  } = context;
  const extensionSettingRepository=store?.repositories?.extensionSettings||{
    get:()=>null,save:()=>{throw new Error('扩展配置仓储不可用');},list:()=>[],
  };
  const extensionConfiguration=new ExtensionConfigurationService({root,repository:extensionSettingRepository});
  const collectorRuntime=()=>createCollectorRuntime({root,config,configurationResolver:(manifest)=>extensionConfiguration.resolve({extensionType:'collector',extensionId:manifest.id,manifest})});
  const configurationCatalog=()=>buildConfigurationCatalog({root,config});
  const resourceFallback=()=>({});
  if (pathname.startsWith('/api/radar/')) {
    const {radar}=context;
    try {
      if(request.method==='GET' && pathname==='/api/radar/items'){
        const page=Number(searchParams.get('page'));
        if(!Number.isSafeInteger(page)||page<0||page>1000000) throw new Error('无效页码');
        const mode=searchParams.get('mode')||'latest';
        if(!['hot','rising','events','recommend','following','latest','all','basket'].includes(mode))throw new Error('无效雷达视图');
        json(response,200,radar.list(mode,page,{
          category:String(searchParams.get('category')||'').slice(0,80),
          dimension:['who','what','where'].includes(String(searchParams.get('dimension')||''))?String(searchParams.get('dimension')):'',
          value:String(searchParams.get('value')||'').slice(0,120),
          groupBy:['who','what','where'].includes(String(searchParams.get('groupBy')||''))?String(searchParams.get('groupBy')):'who',
          grouped:searchParams.get('grouped')==='1',
        }));
      } else if(request.method==='GET' && pathname==='/api/radar/sources'){
        json(response,200,{sources:radar.status()});
      } else if(request.method==='GET' && pathname==='/api/radar/queue'){
        json(response,200,radar.queueStatus());
      } else if(request.method==='POST' && pathname==='/api/radar/ingest'){
        const auth=validIngestToken(request,config);
        if(!auth.ok){json(response,auth.status,{error:auth.error});return true;}
        const data=normalizeExternalIngest(await body(request));
        const result=radar.save(data.sourceKey,data.sourceName,data.items,{role:data.role});
        radar.snapshotHeat();
        json(response,202,{...result,duplicates:result.duplicates+data.duplicates,queue:radar.queueStatus()});
      } else if(request.method==='POST' && pathname==='/api/radar/analyze'){
        json(response,202,radar.enqueueInference('analyze','manual'));
      } else if(request.method==='POST' && pathname==='/api/radar/enrich'){
        const input=await body(request);
        json(response,200,await radar.enrich(input.eventId,models));
      } else if(request.method==='POST' && pathname==='/api/radar/evaluate'){
        json(response,202,radar.enqueueInference('evaluate','manual'));
      } else if(request.method==='POST' && ['/api/radar/pick','/api/radar/event-pick','/api/radar/configure','/api/radar/refresh','/api/radar/item-role','/api/radar/topics','/api/radar/topic-select','/api/radar/feedback','/api/radar/creative-note','/api/radar/follow','/api/radar/follow-seen'].includes(pathname)){
        const input=await body(request);
        if(pathname==='/api/radar/pick') json(response,200,radar.pick(input.id,input.picked));
        else if(pathname==='/api/radar/event-pick') json(response,200,await radar.pickEventWithTopics(input.eventId,input.picked,models));
        else if(pathname==='/api/radar/configure') json(response,200,radar.configure(input.key,input));
        else if(pathname==='/api/radar/refresh') json(response,200,await radar.refresh(input.key));
        else if(pathname==='/api/radar/item-role') json(response,200,radar.setItemRole(input.id,input.role));
        else if(pathname==='/api/radar/topics') json(response,200,await radar.topics(input.eventId,models));
        else if(pathname==='/api/radar/topic-select') json(response,200,radar.selectTopic(Number(input.id),input.selected!==false));
        else if(pathname==='/api/radar/creative-note') json(response,200,radar.saveCreativeNote(input.eventId,input.content));
        else if(pathname==='/api/radar/feedback') json(response,200,radar.feedback(input.eventId,input.verdict,input.reason));
        else if(pathname==='/api/radar/follow') json(response,200,radar.follow(input.eventId,input.follow!==false));
        else json(response,200,radar.markSeen(input.eventId));
      } else json(response,404,{error:'未知雷达接口'});
    } catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/ingest/items') {
    const auth = validIngestToken(request, config);
    if (!auth.ok) { json(response, auth.status, { code: 'INGEST_AUTH_FAILED', error: auth.error }); return true; }
    try {
      const input = await body(request);
      const batchId = String(input.batchId || '').trim();
      if (!batchId || !store.getBatch(batchId)) throw new Error('batchId 不存在');
      const normalized = normalizeExternalIngest(input);
      const runId = store.startSourceRun(batchId, normalized.sourceKey, { stageId: `external:${normalized.channel}` });
      try {
        store.addHotspots(batchId, normalized.channel, normalized.items);
        store.finishSourceRun(runId, 'success', normalized.items.length);
      } catch (error) {
        store.finishSourceRun(runId, 'failed', 0, error.message);
        throw error;
      }
      json(response, 202, { accepted: normalized.items.length, duplicates: normalized.duplicates, batchId, channel: normalized.channel, sourceKey: normalized.sourceKey, sourceName: normalized.sourceName, sourceRunId: runId });
    } catch (error) {
      json(response, 400, { code: 'INGEST_INVALID', error: error.message });
    }
    return true;
  }
  const writeRsshubInstallLog = (event, details = {}) => {
    try {
      const logDir = path.join(root, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(path.join(logDir, 'rsshub-install.log'), `${JSON.stringify({
        time: new Date().toISOString(), event, ...details,
      })}\n`, 'utf8');
    } catch { /* diagnostics must never break the install flow */ }
  };
  const describeResource=(resource)=>{
    const state=extensionConfiguration.describe({extensionType:resource.type,extensionId:resource.id,manifest:resource.manifest,fallbackValues:resourceFallback(resource)});
    // 模型「默认」是运行时渠道状态，并持久化到 system:llm-runtime。
    if(resource.type==='model-provider'&&state.values)state.values={...state.values,default:config.llm?.defaultProvider===resource.id};
    return state;
  };
  const persistDefaultProvider=()=>extensionSettingRepository.save({extensionType:'system',extensionId:'llm-runtime',value:{defaultProvider:config.llm.defaultProvider},configured:Boolean(config.llm.defaultProvider),status:'ready'});
  migrateLegacyCapabilityRoutes(root);
  const capabilityGraph=async()=>{
    const registry=await getToolRegistry(),toolCatalog=readToolPluginCatalog(root),remoteCatalog=readRemotePluginCatalog(root);
    const toolsById=new Map(registry.listPlugins().map((item)=>[item.id,item]));
    for(const item of [...Object.values(toolCatalog.plugins),...Object.values(remoteCatalog.plugins)])if(item.status!=='uninstalled'&&!toolsById.has(item.id))toolsById.set(item.id,{...item.manifest,enabled:false,priority:0});
    const collectors=listCollectorPluginStates(root,createBuiltinCollectorRegistry().list());
    // 遗留 6：构建前并发预取真实健康表（进程内 TTL 缓存），图谱据此覆盖 implementationHealthy 代理
    const capabilityIds=[...new Set(registry.listCapabilities({includeDisabled:true}).map((item)=>item.capability))];
    const healthByCapability=await prefetchCapabilityHealth(registry,capabilityIds);
    return buildCapabilityGraph({root,tools:[...toolsById.values()],collectors,collectionSources:store.listCollectionSources(),routes:readCapabilityRoutes(root).routes,healthByCapability,configurationState:(type,id,manifest)=>extensionConfiguration.describe({extensionType:type,extensionId:id,manifest})});
  };
  const implementationImpact=async(type,id)=>{const result=analyzeImplementationImpact(await capabilityGraph(),{type,id});return {...result,impactVersion:`sha256:${crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex')}`};};
  const validateDisableImpact=async(type,id,input)=>{const impact=await implementationImpact(type,id);if(!impact.exists)return {ok:false,status:404,error:'工具实现不存在或没有声明能力',impact};if(!impact.canDisable)return {ok:false,status:409,error:'停用会造成必需能力断链',blocked:true,impact};if(impact.capabilities.length&&input.impactVersion!==impact.impactVersion)return {ok:false,status:409,error:'请先确认最新影响范围',requiresImpactConfirmation:true,impact};return {ok:true,impact};};
  // R2 顺序规则收口：目录外（registered:false）能力的实现允许存在（调试期宽容），但不得启用、不得设为路由首选
  const rejectUnregistered=(capabilityIds,action)=>{
    const unregistered=findUnregisteredCapabilities(root,capabilityIds);
    if(!unregistered.length)return false;
    json(response,400,{error:`能力未登记，不得${action}：${unregistered.join('、')}。请先在能力目录（config/capabilities.json）补充条目`,code:'CAPABILITY_NOT_REGISTERED',capabilities:unregistered});
    return true;
  };

  if (request.method === 'GET' && pathname === '/api/system/account-context') {
    const context = getAccountContext({ workspaceRoot: root, refresh: true });
    const configured = isAccountContextConfigured(context, { workspaceRoot: root });
    json(response, 200, { configured, context: configured ? context : {}, file: 'account-context.json' });
    return true;
  }
  if (request.method === 'PUT' && pathname === '/api/system/account-context') {
    try {
      const savedContext = saveAccountContext(await body(request), { workspaceRoot: root });
      context.radar?.enqueueInference?.('evaluate', 'account-context');
      json(response, 200, { configured: true, context: savedContext, file: 'account-context.json' });
    } catch (error) {
      json(response, 400, { error: error.message });
    }
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/system/account-context/assist') {
    try {
      const input = await body(request);
      const name = String(input.name || '').trim();
      const description = String(input.description || '').trim();
      const currentDraft = input.currentDraft && typeof input.currentDraft === 'object' && !Array.isArray(input.currentDraft) ? input.currentDraft : {};
      const answer = String(input.answer || '').trim();
      const history = Array.isArray(input.history) ? input.history.slice(-18) : [];
      if (!name || !description) throw new Error('请先填写公众号名称和简介，再开始账号画像对话');
      if (name.length > 120 || description.length > 800 || JSON.stringify(currentDraft).length > 12000 || answer.length > 1200 || history.some((item) => !['user', 'assistant'].includes(item?.role) || typeof item.content !== 'string' || item.content.length > 1200)) throw new Error('对话或表单内容过长或格式不正确，请精简后重试');
      const result = await runAccountContextAgentTurn({ gateway: models, store, registry: await getToolRegistry(), provider: input.provider || models?.config?.defaultProvider, workspaceRoot: root, name, description, draft: currentDraft, history, answer });
      json(response, 200, result);
    } catch (error) {
      json(response, 400, { error: error.message || '账号画像草案生成失败' });
    }
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/system/account-context/assist/stream') {
    let input;
    let name;
    let description;
    let currentDraft;
    let answer;
    let history;
    try {
      input = await body(request);
      name = String(input.name || '').trim();
      description = String(input.description || '').trim();
      currentDraft = input.currentDraft && typeof input.currentDraft === 'object' && !Array.isArray(input.currentDraft) ? input.currentDraft : {};
      answer = String(input.answer || '').trim();
      history = Array.isArray(input.history) ? input.history.slice(-18) : [];
      if (!name || !description) throw new Error('请先填写公众号名称和简介，再开始账号画像对话');
      if (!answer) throw new Error('请先输入你希望补充或调整的画像信息');
      if (name.length > 120 || description.length > 800 || JSON.stringify(currentDraft).length > 12000 || answer.length > 1200 || history.some((item) => !['user', 'assistant'].includes(item?.role) || typeof item.content !== 'string' || item.content.length > 1200)) throw new Error('对话或表单内容过长或格式不正确，请精简后重试');
    } catch (error) {
      json(response, 400, { error: error.message || '账号画像对话请求格式不正确' });
      return true;
    }
    response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    const stream = createNdjsonSession(request, response);
    const send = stream.send;
    try {
      const registry = await getToolRegistry();
      const result = await runWithThinkingSink((text) => send({ type: 'thinking', text }), () => runAccountContextAgentTurn({
        gateway: models,
        store,
        registry,
        provider: input.provider || models?.config?.defaultProvider,
        workspaceRoot: root,
        name,
        description,
        draft: currentDraft,
        history,
        answer,
        signal: stream.signal,
        onEvent: (event) => { if (!['done', 'error'].includes(event.type)) send(event); },
      }));
      if (result.reply) send({ type: 'assistant.delta', text: result.reply });
      send({ type: 'done', data: result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '账号画像助手调用失败');
      send({ type: 'error', code: error?.code || 'ACCOUNT_CONTEXT_AGENT_FAILED', message, error: message });
    }
    stream.end();
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/system/cache/clear') {
    const input = await body(request);
    const kinds = input.kind === 'all' ? ['github-cache', 'source-cache'] : [String(input.kind || '')];
    const allowed = new Set(['github-cache', 'source-cache']);
    const cleared = [];
    for (const kind of kinds) {
      if (!allowed.has(kind)) {
        json(response, 400, { error: `不支持的缓存类型：${kind}` });
        return true;
      }
      const dir = path.join(root, 'data', kind);
      let removed = 0;
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir)) {
          fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
          removed += 1;
        }
      }
      cleared.push({ kind, removed });
    }
    json(response, 200, { ok: true, cleared });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/system/health') {
    const target = searchParams.get('target') || 'all';
    if (!['all', 'reddit', 'rsshub', 'github', 'version'].includes(target)) {
      json(response, 400, { error: '未知的检查目标' });
      return true;
    }
    const [reddit, rsshub] = await Promise.all([
      target === 'all' || target === 'reddit' ? checkReddit(config.reddit) : Promise.resolve(null),
      target === 'all' || target === 'rsshub' ? checkRssHub(config.rsshub) : Promise.resolve(null),
    ]);
    const githubHealth=target === 'all' || target === 'github' ? getGitHubApiHealth() : null;
    if(githubHealth){const manifest=createBuiltinCollectorRegistry().getManifest('github-discovery-collector');const state=extensionConfiguration.describe({extensionType:'collector',extensionId:manifest.id,manifest});githubHealth.tokenConfigured=Boolean(state.credentialStatus?.fields?.token?.configured);}
    const projectRoot = fs.realpathSync(path.resolve(resourceRoot));
    const workspaceFingerprint = crypto.createHash('sha256').update(process.platform === 'win32' ? projectRoot.toLowerCase() : projectRoot).digest('hex').slice(0, 16);
    json(response, 200, {
      reddit,
      rsshub,
      github: githubHealth,
      node: process.version,
      appVersion: APP_VERSION,
      workspaceId: workspaceFingerprint,
      now: new Date().toISOString(),
      target,
    });
    return true;
  }
  if (request.method === 'POST' && ['/api/runs/compare', '/api/system/runs/compare'].includes(pathname)) {
    const input = await body(request);
    const ids = Array.isArray(input.rootRunIds) ? input.rootRunIds.map(String).filter(Boolean).slice(0, 2) : [];
    if (ids.length !== 2) { json(response, 400, { error: 'rootRunIds 需要恰好包含两个运行 ID' }); return true; }
    const traces = ids.map((id) => store.getWorkflowRunTrace?.(id));
    if (traces.some((trace) => !trace)) { json(response, 404, { error: '运行不存在' }); return true; }
    json(response, 200, { leftRootRunId: ids[0], rightRootRunId: ids[1], comparison: compareRunTraces(traces[0], traces[1]) });
    return true;
  }
  const runInputDownloadMatch = pathname.match(/^\/api\/runs\/([^/]+)\/input\/download$/) || pathname.match(/^\/api\/system\/runs\/([^/]+)\/input\/download$/);
  const runStageInputMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stages\/([^/]+)\/input$/) || pathname.match(/^\/api\/system\/runs\/([^/]+)\/stages\/([^/]+)\/input$/);
  const runInputMatch = pathname.match(/^\/api\/runs\/([^/]+)\/input$/) || pathname.match(/^\/api\/system\/runs\/([^/]+)\/input$/);
  if (request.method === 'GET' && (runInputDownloadMatch || runStageInputMatch || runInputMatch)) {
    const rootRunId = decodeURIComponent((runInputDownloadMatch || runStageInputMatch || runInputMatch)[1]);
    const trace = store.getWorkflowRunTrace?.(rootRunId, { eventLimit: 1000, modelCallLimit: 500, toolLimit: 500 });
    if (!trace) { json(response, 404, { error: '运行不存在' }); return true; }
    if (runInputDownloadMatch) {
      const payload = readRunInputDownload({ root, store, trace, batchWorkdir, stageId: searchParams.get('stageId') || '', attempt: searchParams.has('attempt') ? searchParams.get('attempt') : null });
      const bodyText = JSON.stringify(payload, null, 2);
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="run-input-${encodeURIComponent(rootRunId).replace(/%/g, '')}.json"`,
        'cache-control': 'no-store',
      });
      response.end(bodyText);
      return true;
    }
    const rawLimit = Number(searchParams.get('previewLimit'));
    const previewLimit = Number.isFinite(rawLimit) ? Math.min(8000, Math.max(240, Math.floor(rawLimit))) : 2400;
    const input = buildRunInput({ root, store, trace, batchWorkdir, previewLimit });
    if (runStageInputMatch) {
      const stageId = decodeURIComponent(runStageInputMatch[2]);
      input.records = input.records.filter((record) => String(record.stageId || '') === stageId);
      input.stages = input.stages.filter((record) => String(record.stageId || '') === stageId);
      if (input.index) {
        input.index.files = input.index.files.filter((record) => String(record.stageId || '') === stageId);
        input.index.stages = input.index.stages.filter((record) => String(record.stageId || '') === stageId);
      }
      input.available = input.records.length > 0 || input.stages.length > 0;
      input.message = input.available ? '' : '该阶段未记录输入';
      input.stageId = stageId;
    }
    json(response, 200, { schemaVersion: 1, rootRunId, input });
    return true;
  }
  const runTraceMatch = pathname.match(/^\/api\/runs\/([^/]+)\/(trace|metrics|replay|events|stages|model-calls|tool-calls|artifacts)$/);
  const runTraceRootMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  const systemRunTraceMatch = pathname.match(/^\/api\/system\/runs\/([^/]+)\/(trace|metrics|replay|events|stages|model-calls|tool-calls|artifacts)$/);
  const systemRunTraceRootMatch = pathname.match(/^\/api\/system\/runs\/([^/]+)$/);
  if (request.method === 'GET' && (runTraceMatch || runTraceRootMatch || systemRunTraceMatch || systemRunTraceRootMatch)) {
    const matchedRunTrace = runTraceMatch || runTraceRootMatch || systemRunTraceMatch || systemRunTraceRootMatch;
    const rootRunId = decodeURIComponent(matchedRunTrace[1]);
    const trace = store.getWorkflowRunTrace?.(rootRunId, { eventLimit: boundedLimit(searchParams, 1000, 5000), modelCallLimit: boundedLimit(searchParams, 500, 2000), toolLimit: boundedLimit(searchParams, 500, 2000) });
    if (!trace) { json(response, 404, { error: '运行不存在' }); return true; }
    const view = matchedRunTrace[2] || 'trace';
    if (view === 'metrics') { json(response, 200, buildRunMetrics(trace)); return true; }
    if (view === 'replay') {
      const snapshots = [...new Set((trace.runs || []).map((run) => run.generation_snapshot_id).filter(Boolean))]
        .map((id) => store.getGenerationSnapshot?.(id)).filter(Boolean);
      json(response, 200, buildReplayFixture(trace, { snapshots })); return true;
    }
    if (view === 'events') { json(response, 200, { schemaVersion: trace.schemaVersion, rootRunId, items: trace.events || [] }); return true; }
    if (view === 'stages') { json(response, 200, { schemaVersion: trace.schemaVersion, rootRunId, runs: trace.runs || [], items: trace.steps || [] }); return true; }
    if (view === 'model-calls') { json(response, 200, { schemaVersion: trace.schemaVersion, rootRunId, items: trace.modelCalls || [] }); return true; }
    if (view === 'tool-calls') { json(response, 200, { schemaVersion: trace.schemaVersion, rootRunId, items: [...(trace.toolCalls || []), ...(trace.toolExecutions || [])] }); return true; }
    if (view === 'artifacts') { json(response, 200, { schemaVersion: trace.schemaVersion, rootRunId, items: trace.artifacts || [] }); return true; }
    json(response, 200, trace); return true;
  }
  const runActionMatch = pathname.match(/^\/api\/runs\/([^/]+)\/(cancel|resume|retry)$/);
  if (request.method === 'POST' && runActionMatch) {
    const rootRunId = decodeURIComponent(runActionMatch[1]);
    const action = runActionMatch[2];
    const trace = store.getWorkflowRunTrace?.(rootRunId, { eventLimit: 1000, modelCallLimit: 500, toolLimit: 500 });
    if (!trace) { json(response, 404, { error: '运行不存在' }); return true; }
    if (action === 'cancel') {
      const batchRoot = (trace.runs || []).find((run) => String(run.id) === rootRunId
        && String(run.entry_point || run.entryPoint || '').startsWith('batch-job:'));
      if (batchRoot) {
        const jobId = rootRunId.replace(/^job:/, '');
        const result = aiJobs?.cancel?.(jobId, '用户取消运行');
        if (result?.ok) {
          const status = result.cancelling ? 'cancelling' : result.alreadyStopped ? 'already-stopped' : 'cancelled';
          json(response, result.cancelling ? 202 : 200, { rootRunId, action, cancelled: result.cancelling ? 1 : result.alreadyStopped ? 0 : 1, status, runStatus: result.job?.status || batchRoot.status });
          return true;
        }
        if (['completed', 'failed', 'interrupted', 'cancelled'].includes(String(batchRoot.status || '').toLowerCase())) {
          json(response, 200, { rootRunId, action, cancelled: 0, status: 'already-stopped', runStatus: batchRoot.status });
          return true;
        }
        if (result && result.code !== 'JOB_NOT_FOUND') {
          json(response, 409, { rootRunId, action, cancelled: 0, status: 'not-cancellable', runStatus: result.status || batchRoot.status, code: result.code });
          return true;
        }
      }
      const activeRuns = (trace.runs || []).filter((run) => isAgentRunActive(run.id));
      activeRuns.forEach((run) => cancelAgentRun(run.id));
      json(response, activeRuns.length ? 202 : 409, { rootRunId, action, cancelled: activeRuns.length, status: activeRuns.length ? 'cancelling' : 'not-active' });
      return true;
    }
    const failedToolRuns = failedToolRunIds(trace);
    const candidates = (trace.runs || []).filter((run) => run.status !== 'completed' || (action === 'retry' && failedToolRuns.has(String(run.id)) && !['running', 'testing'].includes(String(run.status || '').toLowerCase())));
    const target = action === 'resume'
      ? candidates.find((run) => (trace.checkpoints || []).some((checkpoint) => checkpoint.agent_run_id === run.id && checkpoint.state?.resumable))
      : candidates.find((run) => ['failed', 'aborted', 'interrupted', 'limit'].includes(run.status) || failedToolRuns.has(String(run.id)));
    if (!target) { json(response, 409, { error: action === 'resume' ? '没有可恢复的 checkpoint' : '没有可重试的失败阶段', code: action === 'resume' ? 'RESUME_NOT_AVAILABLE' : 'RETRY_NOT_AVAILABLE' }); return true; }
    // Job 根 Run 保留了原批次/候选和任务类型，可以安全地重新入队。
    // 恢复时把选中的 Agent Run 作为 resumeFrom 传回原任务处理器；重试则
    // 不带 checkpoint，从任务入口重新执行。其它业务入口仍必须带回原始
    // 输入和副作用回调，不能由通用路由猜测。
    const batchRoot = (trace.runs || []).find((run) => String(run.id) === rootRunId);
    if (aiJobs && batchRoot && String(batchRoot.entry_point || '').startsWith('batch-job:')) {
      const type = String(batchRoot.entry_point).slice('batch-job:'.length);
      const previous = aiJobs.get?.(rootRunId.replace(/^job:/, ''));
      const options = previous?.runOptions || {};
      try {
        const restarted = aiJobs.start({
          batchId: batchRoot.batch_id,
          candidateId: batchRoot.candidate_row_id ?? options.candidateId ?? null,
          provider: previous?.requestedProvider || previous?.provider || batchRoot.provider || null,
          type,
          force: Boolean(options.force),
          documentKind: options.documentKind ?? null,
          mode: previous?.mode || options.mode || 'standard',
          focus: options.focus ?? null,
          focuses: Array.isArray(options.focuses) ? options.focuses : [],
          snapshotId: previous?.snapshotId || null,
          skillSelection: previous?.skillSelection || null,
          stageSelections: previous?.stageSelections || null,
          styleBrief: options.styleBrief || '',
          ...(action === 'resume' ? { resumeFrom: target.id } : {}),
        });
        json(response, 202, { ...restarted, action, sourceRunId: rootRunId, newRootRunId: `job:${restarted.id}`, ...(action === 'resume' ? { resumedFrom: target.id, resumed: true } : {}), requeued: true });
      } catch (error) {
        json(response, 409, { error: `任务重新入队失败：${error.message}`, code: 'RUN_REQUEUE_FAILED', action, rootRunId, targetRunId: target.id });
      }
      return true;
    }
    // 编辑室对话不是批次 Job，而是直接由候选业务入口创建 Agent Run。
    // Run Trace 仍然可以发起动作，但必须回到该入口重建候选、研判资料和
    // 工具处理器；否则只拿 Run 上冻结的能力列表无法恢复业务上下文。
    const editorialRoot = (trace.runs || []).find((run) => String(run.id) === rootRunId) || batchRoot;
    const editorialCandidateId = target.candidate_row_id ?? target.candidateRowId ?? editorialRoot?.candidate_row_id ?? editorialRoot?.candidateRowId;
    if (String(target.entry_point || editorialRoot?.entry_point || '') === 'editorial' && editorialCandidateId != null && typeof candidateEventGroups === 'function') {
      // 编辑室的资料能力全部是 optional；是否可用由原入口重建目录时裁决，
      // 不能因为某个可选插件当前缺失就阻断整个对话的重试/恢复。
      const candidate = store.getCandidate?.(Number(editorialCandidateId));
      if (!candidate) { json(response, 404, { error: '编辑室候选不存在', code: 'EDITORIAL_CANDIDATE_NOT_FOUND', targetRunId: target.id }); return true; }
      const agentBudget = () => { const value = config.conversationAgent || {}; return { maxModelSteps: value.maxModelSteps, maxToolCalls: value.maxToolCalls, maxParallelToolCalls: value.maxParallelToolCalls, maxToolResultChars: value.maxToolResultChars, maxTotalToolResultChars: value.maxTotalToolResultChars, timeoutMs: value.timeoutMs }; };
      const previousMessages = store.listEditorialMessages?.(candidate.id) || [];
      const projectPath = [...previousMessages].reverse()
        .map((message) => extractLocalProjectPath(String(message.content || '')))
        .find(Boolean) || '';
      const policy = await resolveSkillToolPolicy({ workspaceRoot: root, skillId: 'editorial-room-chat' });
      let created;
      let resolveCreated;
      let rejectCreated;
      created = new Promise((resolve, reject) => { resolveCreated = resolve; rejectCreated = reject; });
      const operation = runEditorialAgentTurn({
        gateway: models,
        store,
        registry: await getToolRegistry(),
        candidateId: candidate.id,
        provider: target.provider || models?.config?.defaultProvider,
        answer: '',
        events: candidateEventGroups(candidate, 12000),
        // The original entry can rebuild the candidate/event context directly;
        // long source excerpts remain optional and will use the adapter's
        // bounded fallback when the retrieval slot is unavailable here.
        retrieve: null,
        workspaceRoot: root,
        projectPath,
        budget: agentBudget(),
        resumeFrom: action === 'resume' ? target.id : '',
        suppliedUrls: [],
        allowedCapabilities: policy.allowedCapabilities,
        onRunCreated: (agentRunId, traceContext) => resolveCreated({ agentRunId, traceContext }),
      });
      operation.catch((error) => rejectCreated(error));
      try {
        const started = await created;
        const newRootRunId = started.traceContext?.rootRunId || (action === 'resume' ? rootRunId : started.agentRunId);
        json(response, 202, { requeued: true, resumed: action === 'resume', action, sourceRunId: rootRunId, targetRunId: target.id, agentRunId: started.agentRunId, newRootRunId, ...(action === 'resume' ? { resumedFrom: target.id } : {}) });
      } catch (error) {
        json(response, 409, { error: `编辑室对话重新启动失败：${error.message}`, code: 'RUN_REQUEUE_FAILED', action, rootRunId, targetRunId: target.id });
      }
      return true;
    }
    const required = target.allowedCapabilities || [];
    const graph = await capabilityGraph();
    const blockedCapabilities = required.filter((capability) => {
      const item = graph.capabilities.find((entry) => entry.id === capability || entry.capability === capability);
      return !item || !item.implementations?.some((implementation) => implementation.available);
    });
    if (blockedCapabilities.length) { json(response, 409, { error: '当前能力授权或实现状态不允许继续运行', code: 'RUN_CAPABILITY_REVALIDATION_FAILED', blockedCapabilities, targetRunId: target.id }); return true; }
    // 这里只做安全预检，实际继续运行必须由原业务入口补齐输入、历史和业务恢复回调。
    json(response, 409, { error: '请从原业务入口提交恢复请求，以保留输入上下文', code: 'RUN_ENTRY_CONTEXT_REQUIRED', action, rootRunId, targetRunId: target.id, entryPoint: target.entry_point, resumeFrom: target.id, snapshotId: target.generation_snapshot_id || null });
    return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/conversation-agent-runs'){
    json(response,200,store.getAgentOperationsOverview(boundedLimit(searchParams,100,500)));return true;
  }
  const agentRunTraceMatch=pathname.match(/^\/api\/system\/conversation-agent-runs\/([^/]+)\/trace$/);
  if(request.method==='GET'&&agentRunTraceMatch){
    const trace=store.getAgentRunTrace?.(decodeURIComponent(agentRunTraceMatch[1]),{afterSequence:Math.max(0,Number(searchParams.get('afterSequence'))||0),eventLimit:boundedLimit(searchParams,500,2000)});
    if(!trace){json(response,404,{error:'Agent Run 不存在'});return true;}
    json(response,200,trace);return true;
  }
  const agentRunCancelMatch=pathname.match(/^\/api\/system\/conversation-agent-runs\/([^/]+)\/cancel$/);
  if(request.method==='POST'&&agentRunCancelMatch){
    const runId=decodeURIComponent(agentRunCancelMatch[1]);
    const run=store.getAgentRun?.(runId);
    if(!run){json(response,404,{error:'AGENT_RUN_NOT_FOUND',message:'Agent Run 不存在'});return true;}
    if(!isAgentRunActive(runId)){json(response,409,{error:'AGENT_RUN_NOT_ACTIVE',message:'Agent Run 当前不在执行中'});return true;}
    cancelAgentRun(runId);json(response,202,{agentRunId:runId,status:'cancelling'});return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/extension-configurations'){
    const skills=new SkillRegistry({workspaceRoot:root}).list().filter((manifest)=>manifest.configuration).map((manifest)=>({id:manifest.id,name:manifest.name,type:'skill',kind:manifest.kind,state:extensionConfiguration.describe({extensionType:'skill',extensionId:manifest.id,manifest})}));
    const toolRegistry=await getToolRegistry(),toolCatalog=readToolPluginCatalog(root),remoteCatalog=readRemotePluginCatalog(root);const toolManifests=new Map([...toolRegistry.listPlugins(),...Object.values(toolCatalog.plugins).filter((item)=>item.status!=='uninstalled').map((item)=>item.manifest),...Object.values(remoteCatalog.plugins).filter((item)=>item.status!=='uninstalled').map((item)=>item.manifest)].filter((manifest)=>manifest.configuration).map((manifest)=>[manifest.id,manifest]));
    const tools=[...toolManifests.values()].map((manifest)=>({id:manifest.id,name:manifest.name||manifest.id,type:'tool',kind:'tool',state:extensionConfiguration.describe({extensionType:'tool',extensionId:manifest.id,manifest})}));
    const collectors=Object.values(readCollectorPluginCatalog(root).plugins).filter((item)=>item.status!=='uninstalled'&&item.manifest.configuration).map((item)=>({id:item.id,name:item.name,type:'collector',kind:item.manifest.type,state:extensionConfiguration.describe({extensionType:'collector',extensionId:item.id,manifest:item.manifest})}));
    json(response,200,{items:[...skills,...tools,...collectors].sort((a,b)=>a.type.localeCompare(b.type)||a.name.localeCompare(b.name))});return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/configuration/catalog'){
    const items=await configurationCatalog();json(response,200,{items:items.map(({manifest,...item})=>({...item,renderer:manifest.configurationRenderer||'standard',state:describeResource({...item,manifest})}))});return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/configuration/migration-status'){
    const items=await configurationCatalog();const resources=items.map((resource)=>{const state=extensionConfiguration.describe({extensionType:resource.type,extensionId:resource.id,manifest:resource.manifest,fallbackValues:resourceFallback(resource)});return {type:resource.type,id:resource.id,name:resource.name,configured:state.configured,source:state.source,legacyFallbackFields:state.legacyFallbackFields||[]};});
    const migrated=resources.filter((item)=>item.source==='unified').length,legacyFallback=resources.filter((item)=>item.source==='legacy_fallback').length;
    json(response,200,{total:resources.length,migrated,legacyFallback,defaults:resources.length-migrated-legacyFallback,coverage:resources.length?Number((migrated/resources.length*100).toFixed(1)):100,readyToDisableFallback:legacyFallback===0,legacyFallbackRemovalVersion:LEGACY_CONFIGURATION_FALLBACK_REMOVAL_VERSION,resources});return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/capability-graph'){
    json(response,200,await capabilityGraph());return true;
  }
  const capabilityTestMatch=pathname.match(/^\/api\/system\/capabilities\/([^/]+)\/test$/);
  if(request.method==='POST'&&capabilityTestMatch){
    const capability=decodeURIComponent(capabilityTestMatch[1]);
    const graph=await capabilityGraph();
    const item=graph.capabilities.find((entry)=>entry.id===capability||entry.capability===capability);
    if(!item){json(response,404,{error:'能力不存在'});return true;}
    requirePluginAdmin(request);
    const implementations=(item.implementations||[]).map((implementation)=>({
      id:implementation.id,name:implementation.name,type:implementation.type,
      enabled:implementation.enabled!==false,available:implementation.available===true,
      status:implementation.available===true?'ready':implementation.enabled===false?'disabled':'unavailable',
    }));
    const pass=implementations.some((implementation)=>implementation.available);
    json(response,200,{testRun:true,scope:'capability',capability,pass,status:pass?'completed':'blocked',
      checks:{registered:item.registered!==false,implementations},formalArtifactWritten:false,
      message:pass?'至少存在一个可用实现，可进入受控运行。':'没有可用实现，测试被阻断。'});return true;
  }
  // 阶段 3 只读接口（设计文档 §8）：消费者—能力可用状态，页面与运行时共用 capability-graph 的同一份计算
  if(request.method==='GET'&&pathname==='/api/system/capability-consumers'){
    const graph=await capabilityGraph();
    const consumers=graph.consumers.map((consumer)=>{
      const states=graph.consumerStates.filter((state)=>state.consumerId===consumer.id);
      return {consumerId:consumer.id,name:consumer.name,type:consumer.type,entryPoint:consumer.entryPoint||'',runtimeSkillIds:consumer.runtimeSkillIds||[],purpose:consumer.purpose||'',enabled:consumer.enabled!==false,
        summary:{total:states.length,available:states.filter((state)=>state.available).length,degraded:states.filter((state)=>state.status==='degraded').length,blocked:states.filter((state)=>!state.available).length}};
    });
    json(response,200,{schemaVersion:1,consumers});return true;
  }
  const capabilityConsumerMatch=pathname.match(/^\/api\/system\/capability-consumers\/([^/]+)$/);
  if(request.method==='GET'&&capabilityConsumerMatch){
    const consumerId=decodeURIComponent(capabilityConsumerMatch[1]),graph=await capabilityGraph();
    const consumer=graph.consumers.find((item)=>item.id===consumerId);
    if(!consumer){json(response,404,{error:'消费者不存在'});return true;}
    // 扩展方案阶段 C（§5.1）：无归属入口的技能消费者授权载体即其自身；feature 消费者无授权开关（空数组属预期）
    const runtimeSkillIds=consumer.type==='skill'?[consumer.id]:(consumer.runtimeSkillIds||[]);
    const authorizations=runtimeSkillIds.map((skillId)=>{
      const description=describeSkillAuthorization(root,graph,skillId);
      return {skillId,whitelist:description.whitelist,editable:description.editable,locked:description.locked,version:description.version,integrity:description.integrity};
    });
    json(response,200,{schemaVersion:1,consumerId,name:consumer.name,type:consumer.type,entryPoint:consumer.entryPoint||'',runtimeSkillIds,adapterModule:consumer.adapterModule||'',purpose:consumer.purpose||'',enabled:consumer.enabled!==false,adaptation:consumer.adaptation||null,
      skillAuthorizations:authorizations,
      capabilities:graph.consumerStates.filter((state)=>state.consumerId===consumerId).map((state)=>({...state,
        skillAuthorizations:authorizations.map((entry)=>({skillId:entry.skillId,version:entry.version,
          allowed:!entry.whitelist||entry.whitelist.includes(state.capability),
          editable:state.declared&&entry.editable.includes(state.capability),
          lockedReason:entry.locked.find((item)=>item.capability===state.capability)?.reason||''}))}))});return true;
  }
  const capabilityRouteMatch=pathname.match(/^\/api\/system\/capability-routes\/(.+)$/);
  // R3 目录草案确认入库：人工确认（管理员）后写入 config/capabilities.json，校验复用目录读取的条目规则
  if(request.method==='POST'&&pathname==='/api/system/capability-catalog'){
    try{requirePluginAdmin(request);const input=await body(request);const added=addCapabilityCatalogEntries(root,input.entries);json(response,200,{registered:added.map((item)=>item.id),entries:added});}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(request.method==='PUT'&&capabilityRouteMatch){const capability=decodeURIComponent(capabilityRouteMatch[1]),input=await body(request),pluginId=String(input.preferredImplementationId||'');const registry=await getToolRegistry();if(pluginId&&!registry.listCapabilities({includeDisabled:true}).some((item)=>item.capability===capability&&item.plugin===pluginId)){json(response,400,{error:'所选工具不实现该能力'});return true;}if(pluginId&&rejectUnregistered([capability],'设为路由首选'))return true;json(response,200,setCapabilityRoute(root,capability,{preferredImplementationId:pluginId}));return true;}
  const implementationImpactMatch=pathname.match(/^\/api\/system\/(tools|collectors)\/([^/]+)\/status-impact$/);
  if(request.method==='GET'&&implementationImpactMatch){
    const type=implementationImpactMatch[1]==='collectors'?'collector':'tool',id=decodeURIComponent(implementationImpactMatch[2]);
    const result=await implementationImpact(type,id);
    if(!result.exists){json(response,404,{error:'工具实现不存在或没有声明能力'});return true;}
    json(response,200,result);return true;
  }
  const unifiedConfigurationMatch=pathname.match(/^\/api\/system\/configuration\/([^/]+)\/([^/]+)$/);
  if(request.method==='POST'&&pathname==='/api/system/configuration/model-provider'){
    try{
      const input=await body(request);
      const id=createModelProvider(root,config,input,{repository:extensionSettingRepository});
      const items=await configurationCatalog();
      const resource=findConfigurationResource(items,'model-provider',id);
      json(response,200,{id,item:resource?{...resource,state:describeResource(resource)}:null});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(request.method==='POST'&&pathname==='/api/system/configuration/model-connection'){
    try{
      const input=await body(request);
      const id=createModelConnection(root,config,input,{repository:extensionSettingRepository});
      const items=await configurationCatalog();
      const resource=findConfigurationResource(items,'model-connection',id);
      json(response,200,{id,item:resource?{...resource,state:describeResource(resource)}:null});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const modelConnectionDeleteMatch=pathname.match(/^\/api\/system\/configuration\/model-connection\/([^/]+)$/);
  if(request.method==='DELETE'&&modelConnectionDeleteMatch){
    try{
      const id=deleteModelConnection(root,config,decodeURIComponent(modelConnectionDeleteMatch[1]),{repository:extensionSettingRepository});
      json(response,200,{deleted:true,id});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(unifiedConfigurationMatch&&['GET','PUT'].includes(request.method)){
    const type=decodeURIComponent(unifiedConfigurationMatch[1]),id=decodeURIComponent(unifiedConfigurationMatch[2]);const resource=findConfigurationResource(await configurationCatalog(),type,id);
    if(!resource){json(response,404,{error:'配置资源不存在'});return true;}
    try{
      let result;
      if(request.method==='GET'){
        result=describeResource(resource);
      }else{
        const input=await body(request);
        if(type==='model-provider'){
          const current=config.llm?.providers?.[id]||{};
          if(input?.connectionId&&input.connectionId!==current.connectionId)throw new Error('模型所属供应商创建后不可修改，请新增模型');
          const connectionId=current.connectionId||id;
          const model=String(input?.model||current.model||'').trim();
          const duplicate=Object.entries(config.llm?.providers||{}).find(([providerId,provider])=>providerId!==id&&(provider.connectionId||providerId)===connectionId&&String(provider.model||'').trim()===model);
          if(duplicate)throw new Error(`模型唯一标识 ${connectionId}/${model} 已存在`);
        }
        const makeDefault=type==='model-provider'?input?.default:undefined;
        if(type==='model-provider'&&input&&'default'in input)delete input.default;
        result=extensionConfiguration.save({extensionType:type,extensionId:id,manifest:resource.manifest,input,fallbackValues:resourceFallback(resource)});
        if(type==='model-provider')syncModelProviderFromDatabase(config,extensionSettingRepository,id);
        if(type==='model-connection')syncModelConnectionFromDatabase(config,extensionSettingRepository,id);
        // 模型「默认」由运行时状态唯一决定：勾选即切换；取消当前默认则回退到其他启用模型
        if(type==='model-provider'&&config.llm?.providers?.[id]&&(makeDefault===true||(makeDefault===false&&config.llm.defaultProvider===id))){
          if(makeDefault===true){config.llm.defaultProvider=id;}
          else{const fallback=Object.entries(config.llm.providers).find(([key,provider])=>key!==id&&provider.enabled!==false);config.llm.defaultProvider=fallback?fallback[0]:'';}
          persistDefaultProvider();
        }
        // 不把 default 落扩展配置，避免出现多个「默认」的假状态；顺带清掉历史残留
        if(type==='model-provider'){
          const stored=extensionSettingRepository.get(type,id);
          if(stored&&stored.value&&'default'in stored.value){
            const clean={...stored.value};delete clean.default;
            extensionSettingRepository.save({extensionType:type,extensionId:id,scope:stored.scope,schemaVersion:stored.schema_version,value:clean,configured:stored.configured,status:stored.status,configHash:stored.config_hash});
          }
          result=describeResource(resource);
        }
      }
      json(response,200,result);
    }catch(error){json(response,400,{error:error.message,issues:error.issues||[]});}return true;
  }
  const unifiedConfigurationTestMatch=pathname.match(/^\/api\/system\/configuration\/([^/]+)\/([^/]+)\/test$/);
  if(request.method==='POST'&&unifiedConfigurationTestMatch){const type=decodeURIComponent(unifiedConfigurationTestMatch[1]),id=decodeURIComponent(unifiedConfigurationTestMatch[2]);const resource=findConfigurationResource(await configurationCatalog(),type,id);if(!resource){json(response,404,{error:'配置资源不存在'});return true;}const state=describeResource(resource);json(response,state.configured?200:400,{pass:state.configured,state});return true;}
  if (request.method === 'GET' && pathname === '/api/system/skills') {
    const skills = new SkillRegistry({ workspaceRoot:root }).list().map((skill)=>({...skill,
      extensionConfiguration:extensionConfiguration.describe({extensionType:'skill',extensionId:skill.id,manifest:skill})}));
    const toolRegistry=await getToolRegistry();
    const pluginCatalog=readToolPluginCatalog(root);
    const loadedTools=await Promise.all(toolRegistry.listCapabilities({includeDisabled:true})
      .filter((item)=>pluginCatalog.plugins[item.plugin]?.status!=='uninstalled')
      .map(async(item)=>({
      ...item,health:item.enabled?await toolRegistry.health(item.capability,{plugin:item.plugin})
        : {status:'ok',data:{available:false,disabled:true}},
      recentExecution:store.listToolExecutions({capability:item.capability,limit:1})[0]||null,
    })));
    const remoteCatalog=readRemotePluginCatalog(root);
    const installedTools=Object.values(pluginCatalog.plugins).filter((item)=>item.status!=='uninstalled').flatMap((item)=>
      item.manifest.capabilities.map((capability)=>({
        capability,plugin:item.id,version:item.version,riskLevel:item.manifest.riskLevel,
        enabled:item.status==='enabled',priority:0,thirdParty:true,status:item.status,
        source:item.manifest.source,compatibleApp:item.manifest.compatibleApp,permissions:item.manifest.permissions,
        contentHash:item.contentHash,restartRequired:item.restartRequired,
        health:{status:'ok',data:{available:false,disabled:item.status!=='enabled',restartRequired:Boolean(item.restartRequired)}},
        recentExecution:store.listToolExecutions({capability,limit:1})[0]||null,
      })));
    const remoteTools=Object.values(remoteCatalog.plugins).filter((item)=>item.status!=='uninstalled').flatMap((item)=>
      item.manifest.capabilities.map((capability)=>({
        capability,plugin:item.id,version:item.version,riskLevel:item.manifest.riskLevel,
        enabled:item.status==='enabled',priority:0,thirdParty:true,remote:true,status:item.status,
        source:item.manifest.source,compatibleApp:item.manifest.compatibleApp,permissions:item.manifest.permissions,
        endpointHost:new URL(item.manifest.endpoint).hostname,
        firstRunConfirmedAt:item.firstRunConfirmedAt||'',
        credential:credentialStatus(root,item.manifest.credentialProfile),
        health:{status:'ok',data:{available:false,disabled:item.status!=='enabled'}},
        recentExecution:store.listToolExecutions({capability,limit:1})[0]||null,
      })));
    const tools=[...loadedTools.map((item)=>{
      const installed=pluginCatalog.plugins[item.plugin];
      const remote=remoteCatalog.plugins[item.plugin];
      if(remote)return {...item,enabled:remote.status==='enabled',thirdParty:true,remote:true,status:remote.status,
        source:remote.manifest.source,compatibleApp:remote.manifest.compatibleApp,permissions:remote.manifest.permissions,
        endpointHost:new URL(remote.manifest.endpoint).hostname,firstRunConfirmedAt:remote.firstRunConfirmedAt||'',credential:credentialStatus(root,remote.manifest.credentialProfile)};
      return installed?{...item,enabled:installed.status==='enabled',thirdParty:true,status:installed.status,
        source:installed.manifest.source,compatibleApp:installed.manifest.compatibleApp,permissions:installed.manifest.permissions,
        contentHash:installed.contentHash,restartRequired:installed.restartRequired}:{...item,thirdParty:false};
    }),...installedTools.filter((item)=>!loadedTools.some((loaded)=>loaded.plugin===item.plugin&&loaded.capability===item.capability)),
      ...remoteTools.filter((item)=>!loadedTools.some((loaded)=>loaded.plugin===item.plugin&&loaded.capability===item.capability))]
      .map((tool)=>{const manifest=toolRegistry.listPlugins().find((item)=>item.id===tool.plugin)||pluginCatalog.plugins[tool.plugin]?.manifest||remoteCatalog.plugins[tool.plugin]?.manifest||tool;
        return {...tool,name:manifest.name||tool.plugin,kind:manifest.kind||'tool',configuration:manifest.configuration||null,
          extensionConfiguration:extensionConfiguration.describe({extensionType:'tool',extensionId:tool.plugin,manifest})};});
    const packageCatalog=readSkillPackageCatalog(root);
    json(response, 200, { readonly:true, skills, tools, total:skills.length,
      entryDefaults:packageCatalog.entryDefaults,stageDefaults:packageCatalog.stageDefaults,routingEnabled:true });
    return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/information-capability-slots'){
    json(response,200,{items:await listInformationCapabilitySlots(root)});return true;
  }
  const informationSlotMatch=pathname.match(/^\/api\/system\/information-capability-slots\/([^/]+)$/);
  if(request.method==='PUT'&&informationSlotMatch){
    try{json(response,200,await setInformationCapabilitySlot(root,decodeURIComponent(informationSlotMatch[1]),String((await body(request)).pluginId||'')));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const creationSkillsMatch=pathname.match(/^\/api\/creation-entry-points\/([^/]+)\/skills$/);
  if(request.method==='GET'&&creationSkillsMatch){
    try{
      json(response,200,await listEntryWriterSkills({
        workspaceRoot:root,
        entryPoint:decodeURIComponent(creationSkillsMatch[1]),
        contentType:String(searchParams.get('contentType')||''),
        recommendedSkillId:String(searchParams.get('recommendedSkillId')||''),
      }));
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const creationStageSkillsMatch=pathname.match(/^\/api\/creation-entry-points\/([^/]+)\/stage-skills$/);
  if(request.method==='GET'&&creationStageSkillsMatch){
    try{json(response,200,await listArticleStageSkillSlots({
      workspaceRoot:root,entryPoint:decodeURIComponent(creationStageSkillsMatch[1]),
    }));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/tool-plugin-install-events'){
    json(response,200,{items:listToolPluginInstallEvents(root,boundedLimit(searchParams,100,500))});return true;
  }
  if(request.method==='GET'&&pathname==='/api/system/remote-tool-plugin-events'){
    json(response,200,{items:listRemotePluginEvents(root,boundedLimit(searchParams,100,500))});return true;
  }
  if(request.method==='POST'&&['/api/system/remote-tool-plugins/validate','/api/system/remote-tool-plugins'].includes(pathname)){
    try{
      if(!pathname.endsWith('/validate'))requirePluginAdmin(request);
      const input=await body(request),manifest=input.manifest||input;
      const checked=validateRemotePluginManifest(manifest);
      const localItem=readToolPluginCatalog(root).plugins[checked.id];
      if(!pathname.endsWith('/validate')&&(BUILTIN_PLUGINS.includes(checked.id)||(localItem&&localItem.status!=='uninstalled')))throw new Error(`插件 ID 与本地插件冲突：${checked.id}`);
      const result=pathname.endsWith('/validate')?checked:installRemotePlugin(root,checked,{expectedManifestHash:String(input.expectedManifestHash||'')});
      if(!pathname.endsWith('/validate'))await reloadToolRegistry();
      // R3：声明了目录外能力时附目录条目草案（保守占位），需人工确认后经 POST /api/system/capability-catalog 入库
      json(response,200,{...result,catalogDrafts:catalogDraftsForManifest(root,checked)});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const remoteStatusMatch=pathname.match(/^\/api\/system\/remote-tool-plugins\/([^/]+)\/status$/);
  if(request.method==='PATCH'&&remoteStatusMatch){
    try{requirePluginAdmin(request);const id=decodeURIComponent(remoteStatusMatch[1]),input=await body(request);if(input.status==='enabled'){const manifest=readRemotePluginCatalog(root).plugins[id]?.manifest;if(manifest&&rejectUnregistered(manifest.capabilities||[],'启用实现'))return true;}if(input.status==='disabled'){const check=await validateDisableImpact('tool',id,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}}const result=setRemotePluginStatus(root,id,input.status);await reloadToolRegistry();json(response,200,{...result,appliesTo:'new-tasks'});}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const remoteFirstRunMatch=pathname.match(/^\/api\/system\/remote-tool-plugins\/([^/]+)\/first-run-confirm$/);
  if(request.method==='POST'&&remoteFirstRunMatch){
    try{requirePluginAdmin(request);const result=confirmRemotePluginFirstRun(root,decodeURIComponent(remoteFirstRunMatch[1]));json(response,200,result);}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const remoteCredentialsMatch=pathname.match(/^\/api\/system\/remote-tool-plugins\/([^/]+)\/credentials$/);
  if((request.method==='GET'||request.method==='PUT')&&remoteCredentialsMatch){
    const id=decodeURIComponent(remoteCredentialsMatch[1]),item=readRemotePluginCatalog(root).plugins[id];
    if(!item||item.status==='uninstalled'){json(response,404,{error:'远程插件不存在'});return true;}
    const profile=item.manifest.credentialProfile;
    if(!profile){json(response,400,{error:'该插件未声明凭据配置'});return true;}
    try{
      if(request.method==='GET')json(response,200,credentialStatus(root,profile));
      else{
        requirePluginAdmin(request);
        const input=await body(request);
        const result=input.clear===true?clearRemoteCredential(root,id,profile):setRemoteCredential(root,id,profile,input.token);
        invalidateCapabilityHealthCache();
        json(response,200,result);
      }
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const remoteTestMatch=pathname.match(/^\/api\/system\/remote-tool-plugins\/([^/]+)\/test$/);
  if(request.method==='POST'&&remoteTestMatch){
    const id=decodeURIComponent(remoteTestMatch[1]),item=readRemotePluginCatalog(root).plugins[id];
    if(!item||item.status==='uninstalled'){json(response,404,{error:'远程插件不存在'});return true;}
    const health=await createRemoteAdapter({root,manifest:item.manifest}).health();
    json(response,200,{pluginId:id,pass:health.status==='ok'&&health.data?.available!==false,health});return true;
  }
  const remoteDeleteMatch=pathname.match(/^\/api\/system\/remote-tool-plugins\/([^/]+)$/);
  if(request.method==='DELETE'&&remoteDeleteMatch){
    const id=decodeURIComponent(remoteDeleteMatch[1]),item=readRemotePluginCatalog(root).plugins[id];
    if(!item||item.status==='uninstalled'){json(response,404,{error:'远程插件不存在'});return true;}
    try{
      requirePluginAdmin(request);const input=await body(request),check=await validateDisableImpact('tool',id,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}
      const result=uninstallRemotePlugin(root,id);await reloadToolRegistry();json(response,200,{...result,impact:check.impact,appliesTo:'new-tasks',historyPreserved:true});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(request.method==='POST'&&['/api/system/tool-plugin-packages/validate','/api/system/tool-plugin-packages/install'].includes(pathname)){
    try{
      if(pathname.endsWith('/install'))requirePluginAdmin(request);
      const input=await body(request);
      const result=pathname.endsWith('/validate')?validateToolPluginDirectory(input.directory)
        :installToolPlugin({workspaceRoot:root,directory:input.directory,builtinIds:BUILTIN_PLUGINS,expectedContentHash:String(input.expectedContentHash||'')});
      // R3：声明了目录外能力时附目录条目草案（保守占位），需人工确认后经 POST /api/system/capability-catalog 入库
      const safe={...result,catalogDrafts:catalogDraftsForManifest(root,result.manifest)};delete safe.directory;
      json(response,200,safe);
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const installedPluginStatusMatch=pathname.match(/^\/api\/system\/tool-plugins\/([^/]+)\/status$/);
  if(request.method==='PATCH'&&installedPluginStatusMatch){
    try{requirePluginAdmin(request);const id=decodeURIComponent(installedPluginStatusMatch[1]),input=await body(request);if(input.status==='enabled'){const manifest=readToolPluginCatalog(root).plugins[id]?.manifest;if(manifest&&rejectUnregistered(manifest.capabilities||[],'启用实现'))return true;}if(input.status==='disabled'){const check=await validateDisableImpact('tool',id,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}}json(response,200,{...setInstalledToolPluginStatus(root,id,input.status),appliesTo:'new-tasks'});}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const pluginVersionsMatch=pathname.match(/^\/api\/system\/tool-plugins\/([^/]+)\/versions$/);
  if(request.method==='GET'&&pluginVersionsMatch){
    json(response,200,{items:listToolPluginVersions(root,decodeURIComponent(pluginVersionsMatch[1]))});return true;
  }
  const pluginRollbackMatch=pathname.match(/^\/api\/system\/tool-plugins\/([^/]+)\/rollback$/);
  if(request.method==='POST'&&pluginRollbackMatch){
    try{requirePluginAdmin(request);json(response,200,rollbackToolPlugin(root,decodeURIComponent(pluginRollbackMatch[1]),(await body(request)).version));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/skill-install-events') {
    json(response,200,{items:listSkillInstallEvents(root,boundedLimit(searchParams,100,500))});return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/skill-entry-defaults') {
    const catalog=readSkillPackageCatalog(root);
    json(response,200,{items:catalog.entryDefaults,stageItems:catalog.stageDefaults,routingEnabled:true});return true;
  }
  const entryDefaultMatch=pathname.match(/^\/api\/system\/skill-entry-defaults\/([^/]+)$/);
  if(request.method==='PUT'&&entryDefaultMatch){
    const input=await body(request);
    const items=setSkillEntryDefault(root,decodeURIComponent(entryDefaultMatch[1]),input.skillId||'');
    json(response,200,{items,routingEnabled:true});return true;
  }
  const stageDefaultMatch=pathname.match(/^\/api\/system\/skill-stage-defaults\/([^/]+)\/([^/]+)$/);
  if(request.method==='PUT'&&stageDefaultMatch){
    try{
      const input=await body(request);
      const items=setSkillStageDefault(root,decodeURIComponent(stageDefaultMatch[1]),decodeURIComponent(stageDefaultMatch[2]),input.skillId||'');
      json(response,200,{items,routingEnabled:true});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(request.method==='POST'&&['/api/system/skill-packages/validate','/api/system/skill-packages/install'].includes(pathname)){
    try{
      if(pathname.endsWith('/install'))requirePluginAdmin(request);
      const isZip=String(request.headers['content-type']||'').includes('zip');
      const result=pathname.endsWith('/validate')
        ? (isZip?validateSkillZipPackage(await binaryBody(request,6_000_000)):validateSkillPackageDirectory((await body(request)).directory))
        : installSkillPackage({workspaceRoot:root,...(isZip?{zipBuffer:await binaryBody(request,6_000_000)}:{directory:(await body(request)).directory})});
      const safe={...result};delete safe.directory;
      json(response,200,safe);return true;
    }catch(error){json(response,400,{error:error.message});return true;}
  }
  const skillStatusMatch=pathname.match(/^\/api\/system\/skills\/([^/]+)\/status$/);
  if(request.method==='PATCH'&&skillStatusMatch){
    try{requirePluginAdmin(request);json(response,200,setInstalledSkillStatus(root,decodeURIComponent(skillStatusMatch[1]),(await body(request)).status));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const skillUpdateMatch=pathname.match(/^\/api\/system\/skills\/([^/]+)\/update$/);
  if(request.method==='POST'&&skillUpdateMatch){
    try{
      requirePluginAdmin(request);
      const expected=decodeURIComponent(skillUpdateMatch[1]);
      const isZip=String(request.headers['content-type']||'').includes('zip');
      const source=isZip?{zipBuffer:await binaryBody(request,6_000_000)}:{directory:(await body(request)).directory};
      const checked=isZip?validateSkillZipPackage(source.zipBuffer):validateSkillPackageDirectory(source.directory);
      if(checked.manifest.id!==expected)throw new Error(`更新包 ID 必须为 ${expected}`);
      const result=installSkillPackage({workspaceRoot:root,...source});
      json(response,200,result);
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  const toolPluginMatch=pathname.match(/^\/api\/system\/tool-plugins\/([^/]+)$/);
  if(request.method==='DELETE'&&toolPluginMatch){
    const pluginId=decodeURIComponent(toolPluginMatch[1]);
    try{
      requirePluginAdmin(request);
      const item=readToolPluginCatalog(root).plugins[pluginId];
      if(!item||item.status==='uninstalled'){json(response,404,{error:'第三方插件不存在'});return true;}
      const input=await body(request);
      const check=await validateDisableImpact('tool',pluginId,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}
      const result=uninstallToolPlugin(root,pluginId);
      await reloadToolRegistry();
      json(response,200,{...result,impact:check.impact,appliesTo:'new-tasks',historyPreserved:true});
    }catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if(request.method==='PATCH'&&toolPluginMatch){
    const pluginId=decodeURIComponent(toolPluginMatch[1]);
    if(!BUILTIN_PLUGINS.includes(pluginId)){json(response,404,{error:'插件不存在'});return true;}
    requirePluginAdmin(request);const input=await body(request);
    const registry=await getToolRegistry();
    const plugin=registry.listPlugins().find((item)=>item.id===pluginId);
    if(!plugin){json(response,404,{error:'插件不存在'});return true;}
    const disabling=input.enabled===false&&plugin.enabled;
    if(input.enabled===true&&rejectUnregistered(plugin.capabilities||[],'启用实现'))return true;
    let impact=null;if(disabling){const check=await validateDisableImpact('tool',pluginId,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}impact=check.impact;}
    const setting=writeToolPluginSetting(root,pluginId,{
      enabled:input.enabled===undefined?plugin.enabled:Boolean(input.enabled),
      priority:input.priority===undefined?plugin.priority:Number(input.priority),
    });
    await reloadToolRegistry();
    json(response,200,{pluginId,...setting,impact,appliesTo:'new-tasks'});
    return true;
  }
  const toolPluginTestMatch=pathname.match(/^\/api\/system\/tool-plugins\/([^/]+)\/test$/);
  if(request.method==='POST'&&toolPluginTestMatch){
    const pluginId=decodeURIComponent(toolPluginTestMatch[1]);
    const registry=await getToolRegistry();
    const plugin=registry.listPlugins().find((item)=>item.id===pluginId);
    if(!plugin){json(response,404,{error:'插件不存在'});return true;}
    if(!plugin.enabled){
      json(response,200,{pluginId,pass:false,health:{status:'ok',data:{available:false,disabled:true}}});
      return true;
    }
    const checks=await Promise.all(plugin.capabilities.map(async(capability)=>({
      capability,health:await registry.health(capability,{plugin:pluginId}),
    })));
    json(response,200,{pluginId,pass:checks.every((item)=>item.health.status==='ok'
      &&item.health.data?.available!==false),checks});
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/tool-executions') {
    json(response,200,{items:store.listToolExecutions({
      batchId:searchParams.get('batchId')||null,
      candidateId:searchParams.get('candidateId')?Number(searchParams.get('candidateId')):null,
      capability:searchParams.get('capability')||null,
      plugin:searchParams.get('plugin')||null,
      limit:boundedLimit(searchParams,100,500),
    })});
    return true;
  }
  const skillMatch = pathname.match(/^\/api\/system\/skills\/([^/]+)$/);
  const skillTestRunMatch = pathname.match(/^\/api\/system\/skills\/([^/]+)\/test-run$/);
  if(request.method==='POST'&&skillTestRunMatch){
    const skillId=decodeURIComponent(skillTestRunMatch[1]);
    const manifest=new SkillRegistry({workspaceRoot:root}).get(skillId);
    if(!manifest){json(response,404,{error:'技能不存在'});return true;}
    requirePluginAdmin(request);
    const input=await body(request);
    const graph=await capabilityGraph();
    const required=[...(manifest.requiredCapabilities||[])];
    const optional=[...(manifest.optionalCapabilities||[])];
    const checks=required.map((capability)=>{
      const item=graph.capabilities.find((entry)=>entry.id===capability||entry.capability===capability);
      const implementations=(item?.implementations||[]).map((implementation)=>({id:implementation.id,available:implementation.available===true,enabled:implementation.enabled!==false}));
      return {capability,declared:Boolean(item),available:implementations.some((implementation)=>implementation.available),implementations};
    });
    const contractPass=manifest.manifestStatus!=='invalid'&&Boolean(manifest.inputContract||manifest.outputContract||manifest.kind);
    const pass=contractPass&&checks.every((check)=>check.available);
    const suffix=`${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
    const runId=`test-${skillId}-${suffix}`;
    const entryPoint=manifest.entryPoints?.[0]||'test-run';
    store.startAgentRun?.({id:runId,entryPoint,batchId:null,candidateId:null,skillId,provider:'test',allowedCapabilities:[...required,...optional],rootRunId:runId,workflowRunId:runId,stageId:'test-run'});
    store.appendAgentRunEvent?.(runId,{type:'test.started',skillId,entryPoint,inputKeys:Object.keys(input&&typeof input==='object'?input:{})});
    store.saveAgentStep?.({agentRunId:runId,step:0,phase:'test_completed',summary:{contractPass,requiredCapabilities:required.length,availableCapabilities:checks.filter((check)=>check.available).length}});
    store.appendAgentRunEvent?.(runId,{type:pass?'test.completed':'test.blocked',skillId,checks});
    store.finishAgentRun?.(runId,{status:pass?'completed':'failed',modelSteps:0,toolCalls:0,error:pass?null:'测试前置检查未通过'});
    json(response,200,{testRun:true,scope:'skill',skillId,entryPoint,rootRunId:runId,agentRunId:runId,
      status:pass?'completed':'blocked',pass,checks:{contract:{pass,manifestStatus:manifest.manifestStatus||'unknown',inputContract:manifest.inputContract||null,outputContract:manifest.outputContract||null},capabilities:checks},
      inputSummary:{keys:Object.keys(input&&typeof input==='object'?input:{})},formalArtifactWritten:false,
      message:pass?'技能契约与必需能力检查通过。':'技能无法进入受控运行，请先处理契约或能力阻断。'});return true;
  }
  if(request.method==='DELETE'&&skillMatch){
    try{requirePluginAdmin(request);json(response,200,uninstallSkillPackage(root,decodeURIComponent(skillMatch[1])));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if (request.method === 'GET' && skillMatch) {
    const skillId=decodeURIComponent(skillMatch[1]);
    const discovered=new SkillRegistry({workspaceRoot:root}).get(skillId);
    if(!discovered){json(response,404,{error:'技能不存在'});return true;}
    const bundle=loadSkillBundle({workspaceRoot:root,skillName:skillId});
    const sourceFile=bundle.files[0]||(discovered.files?.[0]?path.join(root,discovered.files[0]):null);
    const catalog=readSkillPackageCatalog(root);
    const kindToSlot={storyboard:'storyboard',title:'title',reviewer:'reviewer',humanizer:'humanizer',seo:'seo'};
    const defaultScopes=(discovered.entryPoints||[]).flatMap((entryPoint)=>{
      if(discovered.kind==='writer')return [{entryPoint,slot:'writer',isDefault:catalog.entryDefaults[entryPoint]===skillId}];
      const slot=kindToSlot[discovered.kind];
      return slot?[{entryPoint,slot,isDefault:catalog.stageDefaults?.[entryPoint]?.[slot]===skillId}]:[];
    });
    json(response,200,{...discovered,readonly:true,defaultScopes,
      extensionConfiguration:extensionConfiguration.describe({extensionType:'skill',extensionId:skillId,manifest:discovered}),
      skillMarkdown:sourceFile?fs.readFileSync(sourceFile,'utf8'):'',
      sourcePath:sourceFile?path.relative(root,sourceFile).replaceAll('\\','/'):'',
    });return true;
  }
  const extensionConfigurationMatch=pathname.match(/^\/api\/system\/(skills|tool-plugins|collector-plugins)\/([^/]+)\/configuration$/);
  if(extensionConfigurationMatch&&['GET','PUT'].includes(request.method)){
    const extensionType=extensionConfigurationMatch[1]==='skills'?'skill':extensionConfigurationMatch[1]==='collector-plugins'?'collector':'tool';
    const extensionId=decodeURIComponent(extensionConfigurationMatch[2]);
    let manifest;
    if(extensionType==='skill')manifest=new SkillRegistry({workspaceRoot:root}).get(extensionId);
    else if(extensionType==='collector')manifest=readCollectorPluginCatalog(root).plugins[extensionId]?.manifest;
    else{
      const registry=await getToolRegistry();
      manifest=registry.listPlugins().find((item)=>item.id===extensionId)
        ||readToolPluginCatalog(root).plugins[extensionId]?.manifest||readRemotePluginCatalog(root).plugins[extensionId]?.manifest;
    }
    if(!manifest){json(response,404,{error:'扩展不存在'});return true;}
    // 阶段 4b：技能能力授权走 active.json 的 capabilityAuthorization（含版本协商与影响预览），
    // 与动态配置 schema（ExtensionConfigurationService）是两条独立写入路径
    const input=request.method==='PUT'?await body(request):null;
    if(extensionType==='skill'&&input&&typeof input==='object'&&'capabilityAuthorization' in input){
      const graph=await capabilityGraph();
      const capabilities=input.capabilityAuthorization===null?null:input.capabilityAuthorization?.capabilities??null;
      try{
        if(input.dryRun){
          const description=assertAuthorizationChange(root,graph,extensionId,capabilities);
          json(response,200,{dryRun:true,...description,impact:previewSkillAuthorizationChange(root,graph,{skillId:extensionId,capabilities}).changes});
        }else{
          json(response,200,saveSkillAuthorization(root,graph,extensionId,{capabilities,expectedVersion:input.expectedVersion}));
        }
      }catch(error){
        const status=['CONFIG_VERSION_CONFLICT','CONFIG_INTEGRITY_BROKEN'].includes(error.code)?409:400;
        json(response,status,{error:error.message,code:error.code||'CAPABILITY_AUTHORIZATION_INVALID',issues:error.issues||[],currentVersion:error.currentVersion});
      }
      return true;
    }
    try{
      const result=request.method==='GET'
        ?(extensionType==='skill'&&readAgentConsumers(root).some((consumer)=>(consumer.runtimeSkillIds||[]).includes(extensionId))
          ? capabilityGraph().then((graph)=>({...extensionConfiguration.describe({extensionType,extensionId,manifest}),capabilityAuthorization:describeSkillAuthorization(root,graph,extensionId)}))
          : extensionConfiguration.describe({extensionType,extensionId,manifest}))
        :extensionConfiguration.save({extensionType,extensionId,manifest,input});
      json(response,200,await result);
    }catch(error){json(response,400,{error:error.message,issues:error.issues||[]});}
    return true;
  }
  const invocationMatch=pathname.match(/^\/api\/system\/tool-invocations\/([^/]+)$/);
  if(request.method==='GET'&&invocationMatch){json(response,200,{items:store.listToolInvocation(decodeURIComponent(invocationMatch[1]))});return true;}
  const extensionConfigurationTestMatch=pathname.match(/^\/api\/system\/(skills|tool-plugins|collector-plugins)\/([^/]+)\/configuration\/test$/);
  if(request.method==='POST'&&extensionConfigurationTestMatch){
    const extensionType=extensionConfigurationTestMatch[1]==='skills'?'skill':extensionConfigurationTestMatch[1]==='collector-plugins'?'collector':'tool';
    const extensionId=decodeURIComponent(extensionConfigurationTestMatch[2]);
    if(extensionType==='skill'){
      const manifest=new SkillRegistry({workspaceRoot:root}).get(extensionId);
      if(!manifest){json(response,404,{error:'扩展不存在'});return true;}
      const state=extensionConfiguration.describe({extensionType,extensionId,manifest});
      json(response,200,{pass:state.configured,state});return true;
    }
    if(extensionType==='collector'){const manifest=readCollectorPluginCatalog(root).plugins[extensionId]?.manifest;if(!manifest){json(response,404,{error:'采集器不存在'});return true;}const state=extensionConfiguration.describe({extensionType,extensionId,manifest});json(response,200,{pass:state.configured,state});return true;}
    const registry=await getToolRegistry();const manifest=registry.listPlugins().find((item)=>item.id===extensionId);
    if(!manifest){json(response,404,{error:'扩展不存在或尚未加载'});return true;}
    const state=extensionConfiguration.describe({extensionType,extensionId,manifest});
    if(!state.configured){json(response,200,{pass:false,state});return true;}
    const checks=await Promise.all(manifest.capabilities.map(async(capability)=>({capability,health:await registry.health(capability,{plugin:extensionId})})));
    json(response,200,{pass:checks.every((item)=>item.health.status==='ok'&&item.health.data?.available!==false),state,checks});return true;
  }
  if(request.method==='POST'&&/^\/api\/system\/skills\/[^/]+\/(?:versions(?:\/\d+\/restore)?|dry-run)$/.test(pathname)){
    json(response,403,{error:'内置技能为只读，请通过代码仓库修改 SKILL.md'});return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/generation-snapshots') {
    json(response, 200, { items:store.listGenerationSnapshots({
      batchId:searchParams.get('batchId') || null,
      candidateId:searchParams.get('candidateId') ? Number(searchParams.get('candidateId')) : null,
      limit:boundedLimit(searchParams,50,500),
    }) });
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/usage') {
    const feedback = store.getLatestContentFeedbackSnapshot();
    const topic = feedback?.recommendations?.find(item => item.type === 'topic');
    json(response, 200, { ...usageReport(store.usageRows()),
      topic: topic ? { text: topic.text, basis: topic.basis, confidence: topic.confidence, end: feedback.metric_window_end } : null });
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/log-governance') {
    json(response, 200, { schemaVersion: 1, governance: store.getAuditGovernance?.() || { modelCallsLimit: 2000, modelCallsDays: 90, toolExecutionsDays: 90 } });
    return true;
  }
  if (request.method === 'PUT' && pathname === '/api/system/log-governance') {
    requirePluginAdmin(request);
    const input = await body(request);
    const governance = store.saveAuditGovernance?.(input || {});
    const cleanup = input?.cleanup === true ? store.cleanupAuditLogs?.() : null;
    json(response, 200, { schemaVersion: 1, governance, cleanup });
    return true;
  }
  if (request.method === 'PUT' && pathname === '/api/system/settings') {
    json(response, 200, updateRuntimeSettings(root, config, await body(request)));
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/settings') {
    json(response, 200, getRuntimeSettings(root, config));
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/system/runtime/rsshub/status') {
    json(response, 200, await inspectRsshubEnvironment(config.rsshub));
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/system/runtime/rsshub/install') {
    try {
      writeRsshubInstallLog('install-start', { rootDir: config.rsshub?.rootDir || '' });
      const status = await installRsshub(config.rsshub, {
        workspaceRoot: root,
        resourceRoot,
        onProgress: (message) => {
          console.log(`[rsshub-install] ${message}`);
          writeRsshubInstallLog('progress', { message });
        },
      });
      let started = false;
      let startError = '';
      try {
        started = await ensureStarted(config.rsshub, (message) => console.log(`[rsshub-install] ${message}`));
      } catch (error) {
        startError = error.message;
        writeRsshubInstallLog('start-failed', { error: startError });
      }
      const result = { ...status, started, healthy: startError ? false : true, warning: startError || '' };
      writeRsshubInstallLog('install-complete', result);
      json(response, 200, result);
    } catch (error) {
      writeRsshubInstallLog('install-failed', { error: error.message });
      json(response, 400, { error: error.message, service: 'rsshub' });
    }
    return true;
  }

  const runtimeMatch = pathname.match(/^\/api\/system\/runtime\/(rsshub|reddit)\/(start|stop|restart)$/);
  if (request.method === 'POST' && runtimeMatch) {
    const [, service, action] = runtimeMatch;
    let result = { message: '操作完成' };
    if (service === 'rsshub') {
      if (action === 'stop' || action === 'restart') result = await stopRssHub(config.rsshub);
      if (action === 'start' || action === 'restart') {
        const started = await ensureStarted(config.rsshub, () => {});
        result = { message: started ? 'RSSHub 已启动并通过健康检查' : 'RSSHub 已在运行' };
      }
    } else {
      const port = String(new URL(config.reddit.cdpUrl).port || 9222);
      if (action === 'stop' || action === 'restart') {
        result = await runPowerShellScript(path.join(resourceRoot, 'plugins', 'reddit', 'scripts', 'stop-chrome.ps1'), ['-Port', port]);
      }
      if (action === 'start' || action === 'restart') {
        result = await runPowerShellScript(path.join(resourceRoot, 'plugins', 'reddit', 'scripts', 'start-chrome.ps1'), ['-Port', port]);
      }
    }
    json(response, 200, { ...result, service, action });
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/subscriptions') {
    if(store?.repositories?.collectionSources)json(response, 200, listSubscriptions(store.repositories.collectionSources, store.listSubscriptionHealth()));
    else json(response, 200, { items: [], summary: { total: 0, enabled: 0 } });
    return true;
  }
  if(request.method==='GET'&&pathname==='/api/collector-plugins'){
    const items=listCollectorPluginStates(root,createBuiltinCollectorRegistry().list()).map((item)=>{const configuration=item.configuration?extensionConfiguration.describe({extensionType:'collector',extensionId:item.id,manifest:item}):null;const available=item.available&&(!configuration||configuration.configured);return {...item,available,configurationState:configuration,sourceCount:store.listCollectionSources().filter((source)=>source.plugin_id===item.id).length,executionStatus:!item.available?'unavailable':configuration&&!configuration.configured?'needs_configuration':'ready'};});json(response,200,{items});return true;
  }
  const collectorRuntimeSettingMatch=pathname.match(/^\/api\/system\/collector-tools\/([^/]+)$/);
  if(request.method==='PATCH'&&collectorRuntimeSettingMatch){requirePluginAdmin(request);const id=decodeURIComponent(collectorRuntimeSettingMatch[1]),input=await body(request);if(input.enabled===true){const collector=listCollectorPluginStates(root,createBuiltinCollectorRegistry().list()).find((item)=>item.id===id);if(collector&&rejectUnregistered(collector.capabilities||[],'启用实现'))return true;}if(input.enabled===false){const check=await validateDisableImpact('collector',id,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}}invalidateCapabilityHealthCache();json(response,200,{...writeCollectorToolSetting(root,id,input),appliesTo:'new-tasks'});return true;}
  if(request.method==='GET'&&pathname==='/api/system/collector-plugin-events'){json(response,200,{items:listCollectorPluginEvents(root,boundedLimit(searchParams,100,500))});return true;}
  const collectorVersionsMatch=pathname.match(/^\/api\/system\/collector-plugins\/([^/]+)\/versions$/);
  if(request.method==='GET'&&collectorVersionsMatch){json(response,200,{items:listCollectorPluginVersions(root,decodeURIComponent(collectorVersionsMatch[1]))});return true;}
  const collectorRollbackMatch=pathname.match(/^\/api\/system\/collector-plugins\/([^/]+)\/rollback$/);
  if(request.method==='POST'&&collectorRollbackMatch){try{requirePluginAdmin(request);json(response,200,rollbackCollectorPlugin(root,decodeURIComponent(collectorRollbackMatch[1]),(await body(request)).version));}catch(error){json(response,400,{error:error.message});}return true;}
  if(request.method==='POST'&&['/api/system/collector-plugin-packages/validate','/api/system/collector-plugin-packages/install'].includes(pathname)){
    try{if(pathname.endsWith('/install'))requirePluginAdmin(request);const input=await body(request);const result=pathname.endsWith('/validate')?validateCollectorPluginDirectory(input.directory):installCollectorPlugin(root,input.directory,createBuiltinCollectorRegistry().list().map((item)=>item.id));const safe={...result};delete safe.directory;json(response,200,safe);}
    catch(error){json(response,400,{error:error.message});}return true;
  }
  const collectorStatusMatch=pathname.match(/^\/api\/system\/collector-plugins\/([^/]+)\/status$/);
  if(request.method==='PATCH'&&collectorStatusMatch){try{requirePluginAdmin(request);const id=decodeURIComponent(collectorStatusMatch[1]),input=await body(request);if(input.status==='enabled'){const collector=listCollectorPluginStates(root,createBuiltinCollectorRegistry().list()).find((item)=>item.id===id);if(collector&&rejectUnregistered(collector.capabilities||[],'启用实现'))return true;}if(input.status==='disabled'){const check=await validateDisableImpact('collector',id,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}}invalidateCapabilityHealthCache();json(response,200,{...setCollectorPluginStatus(root,id,input.status),appliesTo:'new-tasks'});}catch(error){json(response,400,{error:error.message});}return true;}
  const collectorConfirmMatch=pathname.match(/^\/api\/system\/collector-plugins\/([^/]+)\/first-run-confirm$/);
  if(request.method==='POST'&&collectorConfirmMatch){try{requirePluginAdmin(request);json(response,200,confirmCollectorPluginFirstRun(root,decodeURIComponent(collectorConfirmMatch[1])));}catch(error){json(response,400,{error:error.message});}return true;}
  const collectorDeleteMatch=pathname.match(/^\/api\/system\/collector-plugins\/([^/]+)$/);
  if(request.method==='DELETE'&&collectorDeleteMatch){const id=decodeURIComponent(collectorDeleteMatch[1]),affectedSources=store.listCollectionSources().filter((item)=>item.plugin_id===id).map((item)=>({id:item.id,label:item.label,enabled:item.enabled}));try{requirePluginAdmin(request);const input=await body(request),check=await validateDisableImpact('collector',id,input);if(!check.ok){json(response,check.status,{error:check.error,...check});return true;}json(response,200,{...uninstallCollectorPlugin(root,id),affectedSources,impact:check.impact,sourcesPreserved:true,historyPreserved:true,appliesTo:'new-tasks'});}catch(error){json(response,400,{error:error.message});}return true;}
  if(request.method==='GET'&&pathname==='/api/collection-sources'){
    if(!store?.repositories?.collectionSources){json(response,200,{items:[]});return true;}
    const healthByKey=new Map(store.listSubscriptionHealth().map((item)=>[item.source_key,item]));
    json(response,200,{items:store.listCollectionSources().map((item)=>({...item,health:healthByKey.get(item.source_key)||null,pluginStatus:'ready'}))});return true;
  }
  if(request.method==='GET'&&pathname==='/api/collection-capabilities'){
    const rsshub = await inspectRsshubEnvironment(config.rsshub);
    json(response,200,{items:describeBatchSourceGroups(store.listCollectionSources(), { rsshubReady: rsshub.ready, rsshubReason: rsshub.reason }), rsshub});return true;
  }
  if(pathname==='/api/collection-sources'&&request.method==='POST'){
    try{const registry=await collectorRuntime();const service=new CollectionSourceService({repository:store.repositories.collectionSources,registry});json(response,201,service.create(await body(request)));}
    catch(error){json(response,400,{error:error.message});}return true;
  }
  const collectionSourceMatch=pathname.match(/^\/api\/collection-sources\/(\d+)$/);
  if(collectionSourceMatch&&['PATCH','DELETE'].includes(request.method)){
    const id=Number(collectionSourceMatch[1]);try{
      if(request.method==='DELETE'){store.repositories.collectionSources.remove(id);json(response,200,{deleted:true,id});}
      else{const input=await body(request);if(Object.keys(input).every((key)=>key==='enabled'))json(response,200,store.repositories.collectionSources.setEnabled(id,input.enabled!==false));
        else{const registry=await collectorRuntime();json(response,200,new CollectionSourceService({repository:store.repositories.collectionSources,registry}).update(id,input));}}
    }catch(error){json(response,400,{error:error.message});}return true;
  }
  const collectionSourceTestMatch=pathname.match(/^\/api\/collection-sources\/(\d+)\/test$/);
  if(request.method==='POST'&&collectionSourceTestMatch){
    const id=Number(collectionSourceTestMatch[1]),source=store.getCollectionSource(id);if(!source){json(response,404,{error:'采集源不存在'});return true;}
    const registry=await collectorRuntime();const plugin=registry.get(source.plugin_id);
    try{if(!plugin?.adapter.test)throw new Error('该采集器暂不支持连接测试');const result=await plugin.adapter.test(source.config);store.repositories.collectionSources.updateTest(id,{status:'success'});json(response,200,result);}
    catch(error){store.repositories.collectionSources.updateTest(id,{status:'failed',error:error.message});json(response,400,{error:error.message});}return true;
  }
  if(request.method==='POST'&&pathname==='/api/collection-sources/test'){
    try{const input=await body(request),registry=await collectorRuntime();const normalized=sourceInputForPlugin(input.pluginId,input.config||input);const plugin=registry.get(input.pluginId);if(!plugin?.adapter.test)throw new Error('该采集器暂不支持连接测试');json(response,200,await plugin.adapter.test(normalized.config));}
    catch(error){json(response,400,{error:error.message});}return true;
  }
  if(request.method==='POST'&&pathname==='/api/collection-sources/assist'){
    try{const input=await body(request),harness=createRequestHarnessGateway({gateway:models,store,entryPoint:'collection-source-assist',skillId:'collection-source-assist',provider:input.provider||models?.config?.defaultProvider,stageId:'collection-source-assist'});try{json(response,200,await assistStaticPage(input,{root,gateway:harness.gateway}));harness.finish('completed');}catch(error){harness.finish('failed',error.message);throw error;}}
    catch(error){json(response,400,{error:error.message,code:error.code||'ASSIST_FAILED'});}return true;
  }
  if (request.method === 'GET' && pathname === '/api/system/backup') {
    const backup = await createWorkbenchBackup();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    response.writeHead(200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="write-assistant-${stamp}.zip"`,
      'content-length': backup.buffer.length,
      'cache-control': 'no-store',
    });
    response.end(backup.buffer);
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/system/backup/validate') {
    try {
      const parsed = validateWorkbenchBackup(await binaryBody(request));
      json(response, 200, {
        valid: true,
        createdAt: parsed.manifest.createdAt,
        appVersion: parsed.manifest.appVersion,
        fileCount: parsed.manifest.files.length,
        totalBytes: parsed.manifest.files.reduce((sum, item) => sum + item.size, 0),
      });
    } catch (error) {
      json(response, 400, { valid: false, error: error.message });
    }
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/system/backup/restore') {
    if (!request.localSecurity?.consume(request, 'backup-restore')) {
      json(response, 409, { error: '缺少恢复确认' });
      return true;
    }
    let tempDir;
    try {
      const parsed = validateWorkbenchBackup(await binaryBody(request));
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-assistant-restore-'));
      const sourceDb = path.join(tempDir, 'workbench.db');
      fs.writeFileSync(sourceDb, parsed.entries.get('data/workbench.db'));
      const probe = new (await import('node:sqlite')).DatabaseSync(sourceDb, { readOnly: true });
      try {
        if (probe.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
          throw new Error('备份数据库完整性检查失败');
        }
      } finally {
        probe.close();
      }
      const safety = await createWorkbenchBackup();
      const backupDir = path.join(root, 'data', 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const safetyName = `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
      fs.writeFileSync(path.join(backupDir, safetyName), safety.buffer);
      const activeEntries=[...parsed.entries.entries()].filter(([name])=>/^writing-skills\/[^/]+\/active\.json$/.test(name));
      const pluginSettingsEntry=parsed.entries.get('data/tool-plugin-settings.json')||null;
      const pluginSettings=pluginSettingsEntry?JSON.parse(pluginSettingsEntry.toString('utf8')):null;
      const skillRestore=stageWritingSkillRestore(root,activeEntries);
      const packageEntries=[...parsed.entries.entries()].filter(([name])=>/^data\/(?:skill-packages\.json|skill-install-events\.jsonl|installed-skills\/|skill-package-archive\/|tool-plugins\.json|tool-plugin-install-events\.jsonl|installed-tool-plugins\/|tool-plugin-archive\/|remote-tool-plugins\.json|remote-tool-plugin-events\.jsonl|collector-plugins\.json|collector-plugin-events\.jsonl|installed-collector-plugins\/|collector-plugin-archive\/|information-capability-slots\.json)/.test(name));
      const packageRestore=packageEntries.length?stageSkillPackageRestore(root,packageEntries):null;
      let result;
      try{
        skillRestore.swap();
        packageRestore?.swap();
        result=store.restoreFromDatabase(sourceDb);
        if(pluginSettings)writeToolPluginSettings(root,pluginSettings);
        await reloadToolRegistry();
        skillRestore.commit();
        packageRestore?.commit();
      }catch(error){skillRestore.rollback();packageRestore?.rollback();throw error;}
      json(response, 200, { restored: true, batches: result.count, safetyBackup: safetyName });
    } catch (error) {
      json(response, 400, { restored: false, error: error.message });
    } finally {
      if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    }
    return true;
  }
  if (request.method === 'GET' && pathname === '/api/subscriptions/health-history') {
    json(response, 200, store.listSubscriptionHealthHistory({
      days: Number(searchParams.get('days') ?? 14),
      limit: boundedLimit(searchParams,500,500),
    }));
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/subscriptions/test') {
    const input = subscriptionTestInput(await body(request));
    json(response, 200, input.kind === 'direct'
      ? await testFeedSubscription(input.value || input.url)
      : await testSubscription(config.rsshub, input));
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/subscriptions') {
    if(!store?.repositories?.collectionSources){json(response,500,{error:'数据源存储不可用'});return true;}
    try{addSubscription(store.repositories.collectionSources, await body(request));json(response, 201, listSubscriptions(store.repositories.collectionSources, store.listSubscriptionHealth()));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if (request.method === 'PATCH' && pathname === '/api/subscriptions') {
    if(!store?.repositories?.collectionSources){json(response,500,{error:'数据源存储不可用'});return true;}
    try{updateSubscription(store.repositories.collectionSources, await body(request));json(response, 200, listSubscriptions(store.repositories.collectionSources, store.listSubscriptionHealth()));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  if (request.method === 'DELETE' && pathname === '/api/subscriptions') {
    if(!store?.repositories?.collectionSources){json(response,500,{error:'数据源存储不可用'});return true;}
    try{removeSubscription(store.repositories.collectionSources, await body(request));json(response, 200, listSubscriptions(store.repositories.collectionSources, store.listSubscriptionHealth()));}
    catch(error){json(response,400,{error:error.message});}
    return true;
  }
  return false;
}
