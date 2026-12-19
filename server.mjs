import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { backup as backupSqlite, DatabaseSync } from 'node:sqlite';
import { configureStoreServices, Store } from './server/platform/core/store.mjs';
import { loadConfig } from './server/platform/core/config.mjs';
import { isInsideRoots } from './server/platform/artifacts/artifact-indexer.mjs';
import { LiveCollection } from './server/features/collection/application/live.mjs';
import { TrackedEventService } from './server/features/research/application/tracked-event-service.mjs';
import { handleTrackedEventRoutes } from './server/platform/http/routes/tracked-event-routes.mjs';
import { OpportunityService } from './server/features/research/application/opportunity-service.mjs';
import { createResearchWorker } from './server/features/research/application/research-worker.mjs';
import { LibraryService } from './server/features/materials/application/library-service.mjs';
import { ShortPostService } from './server/features/short-posts/application/short-post-service.mjs';
import { ShortPostGenerationService } from './server/features/short-posts/application/generation-service.mjs';
import { ContentHubService } from './server/features/content-hub/application/content-hub-service.mjs';
import { EventWorkspaceService } from './server/features/research/application/event-workspace-service.mjs';
import { handleOpportunityRoutes } from './server/platform/http/routes/opportunity-routes.mjs';
import { handleLibraryRoutes } from './server/platform/http/routes/library-routes.mjs';
import { handleShortPostRoutes } from './server/platform/http/routes/short-post-routes.mjs';
import { handleShortPostGenerationRoutes } from './server/platform/http/routes/short-post-generation-routes.mjs';
import { handleContentHubRoutes } from './server/platform/http/routes/content-hub-routes.mjs';
import { handleEventWorkspaceRoutes } from './server/platform/http/routes/event-workspace-routes.mjs';
import { CollectionJobManager } from './server/features/collection/index.mjs';
import { createMaterialService } from './server/features/materials/index.mjs';
import { ensureStarted } from './plugins/rsshub/collector.mjs';
import { ModelGateway } from './server/platform/llm/gateway.mjs';
import { draftArticle } from './server/features/research/llm/tasks.mjs';
import { AiJobManager } from './server/platform/jobs/ai-job-manager.mjs';
import { jobFailureContext } from './server/platform/jobs/job-failure-context.mjs';
import { BATCH_LEVEL_AI_JOB_TYPES, createAiJobHandlers } from './server/features/batches/index.mjs';
import { createCandidateSelectionService, recordResearchFailure } from './server/features/research/index.mjs';
import { fetchCandidateSource } from './server/platform/integrations/source-fetcher.mjs';
import { getImageWorkspace, saveImageMetadata, saveLocalImage, uploadImageToCdn,
  planImagePlaceholders, imageManifestFile } from './server/features/articles/index.mjs';
import { inspectRepositoryViaRegistry as inspectRepository, repositoryFactMarkdown } from './server/platform/integrations/repository-inspector.mjs';
import { createSocialTemplateMetricsRepository, evaluateCardGate, evaluateEventCardGate, evaluateCustomCardGate, eventGroupsForCandidate, resolveEventAnalysis } from './server/features/social-cards/index.mjs';
import { loadSkillBundle, setSkillConfigurationResolver } from './server/platform/llm/skill-runtime.mjs';
import { createZip } from './server/platform/artifacts/zip-bundle.mjs';
import { batchArticlesDir, batchTopicsDir, candidateArticleDir, candidateSocialCardDir } from './server/platform/core/workspace-paths.mjs';
import { getBatchDeleteImpact, deleteBatchPermanently } from './server/features/batches/index.mjs';
import { SOCIAL_CARD_COMPOSITION_MODES, SOCIAL_CARD_LAYOUTS, describeCardLayouts, normalizeCardComposition } from './server/features/social-cards/index.mjs';
import { analyzeVisualComplexity, planArticleVisuals } from './server/features/articles/index.mjs';
import { handleContentRoutes } from './server/platform/http/routes/content-routes.mjs';
import { handleContentFeedbackRoutes } from './server/platform/http/routes/content-feedback-routes.mjs';
import { handleMaterialRoutes } from './server/platform/http/routes/material-routes.mjs';
import { handleModelRoutes } from './server/platform/http/routes/model-routes.mjs';
import { handleSystemRoutes } from './server/platform/http/routes/system-routes.mjs';
import { handleMediaRoutes } from './server/platform/http/routes/media-routes.mjs';
import { handleArticleRoutes } from './server/platform/http/routes/article-routes.mjs';
import { handleSocialCardRoutes } from './server/platform/http/routes/social-card-routes.mjs';
import { handleBatchRoutes } from './server/platform/http/routes/batch-routes.mjs';
import { handleCandidateRoutes } from './server/platform/http/routes/candidate-routes.mjs';
import { handleTaskRoutes } from './server/platform/http/routes/task-routes.mjs';
import { createRouteHelpers, writeUtf8 } from './server/platform/http/route-helpers.mjs';
import { getToolRegistry, setToolConfigurationResolver } from './server/platform/tools/index.mjs';
import { ExtensionConfigurationService } from './server/platform/extensions/configuration-service.mjs';
import { modelConnectionManifest, modelProviderModelManifest } from './server/platform/extensions/model-provider-configuration.mjs';
import { syncModelProvidersToDatabase } from './server/platform/integrations/model-provider-settings.mjs';
import { seedDemoData } from './server/platform/demo/seed.mjs';
import { seedInitialCollectionSources } from './server/features/collection/index.mjs';
import { createLocalSecurity } from './server/platform/http/local-security.mjs';
import { APP_VERSION } from './server/platform/version.mjs';
import { acquireInstanceLock } from './server/platform/core/instance-lock.mjs';
import { resolveRuntimePaths } from './server/platform/core/runtime-paths.mjs';

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const configPaths = resolveRuntimePaths({
  appRoot,
  configRoot: process.env.WORKBENCH_CONFIG_ROOT || appRoot,
});
const config = loadConfig(configPaths.appRoot, { configRoot: configPaths.configRoot });
const runtimePaths = resolveRuntimePaths({
  appRoot: configPaths.appRoot,
  configRoot: configPaths.configRoot,
  workspaceRoot: config.workspaceRoot,
});
// Route handlers use root as the writable workspace. Built-in resources stay
// under appRoot and are resolved by their registries or explicit resourceRoot.
const root = runtimePaths.workspaceRoot;
configureStoreServices({
  candidateSelectionFactory: ({ db, repositories, candidateQueries }) => createCandidateSelectionService(db, repositories, candidateQueries),
  socialTemplateMetricsFactory: ({ db }) => createSocialTemplateMetricsRepository({ db }),
});
// --demo / WORKBENCH_DEMO=1：无模型服务商时也能预览各视图，使用独立演示库，不污染真实数据。
const demo = process.argv.includes('--demo') || process.env.WORKBENCH_DEMO === '1';
const demoProduction = demo && (process.argv.includes('--demo-production') || process.env.WORKBENCH_DEMO_PRODUCTION === '1');
const demoProductionBatchId = demoProduction ? (process.env.WORKBENCH_DEMO_BATCH_ID || null) : null;

async function refreshProductionDemoSnapshot(sourcePath, snapshotPath) {
  if (!fs.existsSync(sourcePath)) throw new Error(`生产数据库不存在：${sourcePath}`);
  const tempPath = `${snapshotPath}.tmp-${process.pid}`;
  for (const file of [snapshotPath, `${snapshotPath}-wal`, `${snapshotPath}-shm`, tempPath]) fs.rmSync(file, { force: true });
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    source.exec('PRAGMA busy_timeout = 5000;');
    await backupSqlite(source, tempPath);
  } finally {
    source.close();
  }
  fs.renameSync(tempPath, snapshotPath);
}

const dataRoot = runtimePaths.dataRoot;
const appearanceThemeFileName = 'appearance-theme.txt';
const appearanceThemes = new Set(['office', 'harbor', 'dark']);
const appearanceThemePath = path.join(dataRoot, appearanceThemeFileName);
const legacyAppearanceThemePath = path.join(root, appearanceThemeFileName);
if (!fs.existsSync(appearanceThemePath) && fs.existsSync(legacyAppearanceThemePath)) {
  const legacyTheme = fs.readFileSync(legacyAppearanceThemePath, 'utf8').trim();
  if (appearanceThemes.has(legacyTheme)) {
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.renameSync(legacyAppearanceThemePath, appearanceThemePath);
  }
}
const productionSnapshotPath = path.join(dataRoot, 'demo-production.db');
if (demoProduction) await refreshProductionDemoSnapshot(path.join(dataRoot, 'workbench.db'), productionSnapshotPath);
const instanceLock=acquireInstanceLock(runtimePaths.workspaceRoot,{name:demoProduction?'demo-production':demo?'demo':'workbench'});
const databasePath = path.join(dataRoot, demoProduction ? 'demo-production.db' : demo ? 'demo.db' : 'workbench.db');
const store = new Store(databasePath, {
  preferredBatchId: demoProductionBatchId,
  referenceDate: demoProductionBatchId?.slice(0, 10) || null,
  materialServiceFactory: ({ repository }) => createMaterialService({ repository }),
});
const initialSourceSeed = seedInitialCollectionSources(store);
if (initialSourceSeed.seeded) console.log(`首次启动：已写入 ${initialSourceSeed.count} 个参考采集源（默认暂停）`);
// 模型提供商以数据库为唯一持久化来源；首次启动时从旧 config.local.json/.env 迁移。
syncModelProvidersToDatabase({root:runtimePaths.configRoot,config,repository:store.repositories.extensionSettings,cleanupLegacy:!demo});
const extensionConfigurationService=new ExtensionConfigurationService({root:runtimePaths.configRoot,repository:store.repositories.extensionSettings});
setToolConfigurationResolver((manifest)=>{
  return extensionConfigurationService.resolve({extensionType:'tool',extensionId:manifest.id,manifest});
});

async function getCdnUploadConfiguration() {
  const registry = await getToolRegistry(root);
  const plugin = registry.resolve('cap_image_cdn_upload');
  if (!plugin) return { uploaderAvailable:false, cdnConfigured:false, cdnStatus:'missing', cdnReason:'未安装图片 CDN 上传能力' };
  const configuration = plugin.manifest.configuration
    ? extensionConfigurationService.resolve({ extensionType:'tool', extensionId:plugin.manifest.id, manifest:plugin.manifest })
    : { configured:true };
  if (!configuration.configured) return { uploaderAvailable:false, cdnConfigured:false, cdnStatus:'needs_configuration', cdnReason:'图片 CDN 尚未完成配置' };
  return { uploaderAvailable:true, cdnConfigured:true, cdnStatus:'configured', cdnReason:'' };
}

setSkillConfigurationResolver((manifest)=>extensionConfigurationService.resolve({extensionType:'skill',extensionId:manifest.id,manifest}));
if (demo && !demoProduction) {
  const seedResult = seedDemoData(store, { root: runtimePaths.workspaceRoot, assetRoot: runtimePaths.appRoot });
  if (seedResult.seeded) console.log(`演示模式：已写入演示批次（${seedResult.todayBatchId} / ${seedResult.yesterdayBatchId}）`);
}
const recovered = store.recoverInterruptedWork();
if (Object.values(recovered).some(Number)) console.log(`已恢复上次中断状态：${JSON.stringify(recovered)}`);
const jobs = new CollectionJobManager(store, config, () => models);

const models = new ModelGateway(config, store,(id,provider)=>{
  const connections=Object.entries(config.llm.connections||{});
  const modelState=extensionConfigurationService.resolve({extensionType:'model-provider',extensionId:id,manifest:modelProviderModelManifest(id,provider,connections)});
  const connectionId=modelState.values?.connectionId||provider.connectionId||id;
  const connection=config.llm.connections?.[connectionId]||provider;
  const connectionState=extensionConfigurationService.resolve({extensionType:'model-connection',extensionId:connectionId,manifest:modelConnectionManifest(connectionId,connection)});
  return {...modelState,configured:modelState.configured&&connectionState.configured,values:{...connectionState.values,...modelState.values,apiKey:connectionState.values?.apiKey}};
});
const live = new LiveCollection(store,config,models);
const trackedEvents = new TrackedEventService({ store, config });
const opportunities = new OpportunityService({ store, config, trackedEvents, models });
const researchWorker = createResearchWorker(databasePath, config.workspaceRoot, error => { opportunities.lastAnalysisError = error; });
const library = new LibraryService({ store, trackedEvents, opportunities, config });
const shortPosts = new ShortPostService({ store, library, trackedEvents, opportunities, config });
const shortPostGenerations = new ShortPostGenerationService({ store, shortPosts, library, models, config });
const contentHub = new ContentHubService({ store, shortPosts, config });
const eventWorkspaces = new EventWorkspaceService({ store, trackedEvents, opportunities });
const aiJobs = new AiJobManager(store, models, config, {
  batchLevelTypes: BATCH_LEVEL_AI_JOB_TYPES,
  failureContext: (job) => jobFailureContext({ store, job, config }),
  handlers: createAiJobHandlers({ store, gateway: models, config, log: (job, message) => aiJobs.log(job, message), onThinking: (job, delta) => aiJobs.recordThinking(job, delta) }),
  onFailure: ({ job, error }) => {
    if (job.type === 'research' || (job.type === 'auto' && job.phase === 'research')) recordResearchFailure({ store, job, error });
  },
});
const artifactRoots = [config.workspaceRoot, ...config.contentRoots];
const publicRoot = path.join(runtimePaths.appRoot, 'public');
function readAppearanceTheme() {
  try {
    const theme = fs.readFileSync(appearanceThemePath, 'utf8').trim();
    return appearanceThemes.has(theme) ? { theme, persisted: true } : { theme: 'office', persisted: false };
  } catch {
    return { theme: 'office', persisted: false };
  }
}
const execFileAsync = promisify(execFile);
const localSecurity = createLocalSecurity();
const CONTENT_SECURITY_POLICY = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-src 'self'";

const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
};

function json(response, status, data) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function body(request) {
  let text = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of request) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > 12_000_000) throw new Error('请求体过大');
  }
  text += decoder.decode();
  return text ? JSON.parse(text) : {};
}

function serveStatic(request, response, url) {
  const { pathname, searchParams } = url;
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  const filePath = path.resolve(publicRoot, relative);
  const relativeToPublic = path.relative(publicRoot, filePath);
  if (relativeToPublic.startsWith('..') || path.isAbsolute(relativeToPublic) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return false;
  const type = mime[path.extname(filePath)] ?? 'application/octet-stream';
  if ((pathname === '/' || pathname === '/index.html') && request.method !== 'HEAD') {
    const { theme, persisted } = readAppearanceTheme();
    let html = fs.readFileSync(filePath, 'utf8');
    html = html.replace('<html lang="zh-CN">', `<html lang="zh-CN" data-ui-theme="${theme}" data-ui-theme-persisted="${persisted}">`);
    const headers = { 'content-type': type, 'cache-control': 'no-cache' };
    response.writeHead(200, headers);
    response.end(html);
    return true;
  }
  const versioned = searchParams.has('v');
  // 生产环境的带版本资源可以长期缓存；本地开发默认不缓存，避免漏改
  // query 版本号时浏览器继续使用旧 JS/CSS，导致测试结果与工作区不一致。
  const cacheControl = versioned && process.env.NODE_ENV === 'production'
    ? 'public, max-age=31536000, immutable'
    : pathname === '/' || path.extname(filePath) === '.html'
      ? 'no-cache'
      : 'no-store';
  const compressible = /^(text\/|application\/(?:javascript|json|xml))/.test(type);
  const acceptEncoding = String(request.headers?.['accept-encoding'] || '');
  let encoding = '';
  if (compressible && /\bbr\b/i.test(acceptEncoding)) encoding = 'br';
  else if (compressible && /\bgzip\b/i.test(acceptEncoding)) encoding = 'gzip';
  const headers = { 'content-type': type, 'cache-control': cacheControl };
  if (encoding) {
    headers['content-encoding'] = encoding;
    headers.vary = 'Accept-Encoding';
  }
  response.writeHead(200, headers);
  const source=fs.createReadStream(filePath);
  source.once('error',(error)=>{console.error(error);if(!response.headersSent)response.writeHead(404);if(!response.writableEnded)response.end();});
  response.once('close',()=>{if(!source.destroyed)source.destroy();});
  if (encoding === 'br') source.pipe(zlib.createBrotliCompress()).pipe(response);
  else if (encoding === 'gzip') source.pipe(zlib.createGzip()).pipe(response);
  else source.pipe(response);
  return true;
}

function batchWorkdir(batch) {
  return batchTopicsDir(config.workspaceRoot, batch);
}

function candidateEventGroups(candidate, contentLimit = 2000) {
  return eventGroupsForCandidate({ store, workspaceRoot: config.workspaceRoot, candidate, contentLimit, defaultMaxAgeHours: config.rsshub.maxAgeHours });
}

function resolveEventAnalysisFor(candidate) {
  return resolveEventAnalysis({ store, workspaceRoot: config.workspaceRoot, candidate, defaultMaxAgeHours: config.rsshub.maxAgeHours });
}

async function binaryBody(request,maxBytes=100_000_000) {
  const chunks=[];let size=0;
  for await(const chunk of request){size+=chunk.length;if(size>maxBytes)throw new Error('备份包超过 100 MB 限制');chunks.push(chunk);}
  return Buffer.concat(chunks);
}

async function createWorkbenchBackup() {
  const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'write-assistant-backup-'));
  try {
    const dbFile=path.join(tempDir,'workbench.db');
    await backupSqlite(store.db,dbFile);
    const files=[{name:'data/workbench.db',path:dbFile}];
    for(const name of ['config.local.json','account-context.json']){
      const filePath=path.join(root,name);
      if(fs.existsSync(filePath))files.push({name,path:filePath});
    }
    for(const name of ['tool-plugin-settings.json','information-capability-slots.json']){
      const settingsFile=path.join(root,'data',name);
      if(fs.existsSync(settingsFile))files.push({name:`data/${name}`,path:settingsFile});
    }
    for(const name of ['skill-packages.json','skill-install-events.jsonl','tool-plugins.json','tool-plugin-install-events.jsonl',
      'remote-tool-plugins.json','remote-tool-plugin-events.jsonl','collector-plugins.json','collector-plugin-events.jsonl']){
      const filePath=path.join(root,'data',name);
      if(fs.existsSync(filePath))files.push({name:`data/${name}`,path:filePath});
    }
    for(const directoryName of ['installed-skills','skill-package-archive','installed-tool-plugins','tool-plugin-archive','installed-collector-plugins']){
      const directory=path.join(root,'data',directoryName);
      if(fs.existsSync(directory)){
        const visit=(current)=>{
          for(const entry of fs.readdirSync(current,{withFileTypes:true})){
            const filePath=path.join(current,entry.name);
            if(entry.isDirectory())visit(filePath);
            else if(entry.isFile())files.push({name:path.relative(root,filePath).replaceAll('\\','/'),path:filePath});
          }
        };
        visit(directory);
      }
    }
    const writingSkillsRoot=path.join(root,'writing-skills');
    if(fs.existsSync(writingSkillsRoot)){
      for(const skill of fs.readdirSync(writingSkillsRoot,{withFileTypes:true}).filter((entry)=>entry.isDirectory())){
        const active=path.join(writingSkillsRoot,skill.name,'active.json');
        if(fs.existsSync(active))files.push({name:`writing-skills/${skill.name}/active.json`,path:active});
      }
    }
    const manifest={schemaVersion:1,createdAt:new Date().toISOString(),appVersion:APP_VERSION,
      excludes:['.env','API tokens','node_modules','cache/log files','data/browser-profiles（登录 Cookie 与会话）'],
      files:files.map((file)=>({name:file.name,size:fs.statSync(file.path).size,
        sha256:crypto.createHash('sha256').update(fs.readFileSync(file.path)).digest('hex')}))};
    const manifestPath=path.join(tempDir,'manifest.json');
    fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2),'utf8');
    files.unshift({name:'manifest.json',path:manifestPath});
    if(!manifest.files.every((item)=>item.size>0&&item.sha256.length===64))throw new Error('备份完整性校验失败');
    return {buffer:createZip(files),manifest};
  } finally { fs.rmSync(tempDir,{recursive:true,force:true}); }
}

function articleWorkdir(batch, candidate) {
  return candidateArticleDir(config.workspaceRoot, batch, candidate);
}

function socialCardWorkdir(batch, candidate) {
  return candidateSocialCardDir(config.workspaceRoot, batch, candidate);
}

function socialCardFiles(batch,candidate){const dir=socialCardWorkdir(batch,candidate);const names=['fact-sheet.md','repository-fact-sheet.json','card-plan.json','copy.txt','my-design.html','ai-beautified.html','layout-report.json','delivery-report.json','ai-beautify-report.json','social-card-skill-manifest.json','social-card-stage-executions.json'];const files=names.filter((name)=>fs.existsSync(path.join(dir,name))).map((name)=>({name,path:path.join(dir,name)}));for(const [folder,prefix] of [['output','output/'],['ai-beautified-output','ai-beautified-output/']]){const output=path.join(dir,folder);if(fs.existsSync(output))for(const name of fs.readdirSync(output).filter((name)=>name.toLowerCase().endsWith('.png')).sort())files.push({name:`${prefix}${name}`,path:path.join(output,name)});}return {dir,files};}

function candidateRepositoryUrl(candidate) {
  if (/^https:\/\/github\.com\//i.test(candidate.url||'')) return candidate.url;
  return (candidate.hotspots||[]).find((item)=>/^https:\/\/github\.com\//i.test(item.url||''))?.url||'';
}

function socialContentType(candidate) {
  const materialType = String(candidate?.material_type || '').trim();
  const mode=candidate?.tracks?.find((item)=>item.track==='social_cards')?.output_mode||'';
  if (materialType === 'custom') return 'custom';
  if (materialType === 'repository') return 'repository';
  if (mode.includes('tool-cards')) return 'repository';
  if(mode.includes('event-cards'))return 'event';
  if(mode.includes('custom-cards'))return 'custom';
  return 'event';
}
// 渠道与内容形态都编码在 candidate_tracks.output_mode：xiaohongshu-* 走小红书渲染分支，其余走公众号
function socialChannelMode(candidate) {
  const mode=candidate?.tracks?.find((item)=>item.track==='social_cards')?.output_mode||'';
  return mode.startsWith('xiaohongshu')?'xiaohongshu':'wechat';
}
function socialCardGate(candidate, contentType, facts, editorial, eventAnalysis) {
  if(contentType==='event') {
    return evaluateEventCardGate(candidate,eventAnalysis,editorial);
  }
  if(contentType==='custom')return evaluateCustomCardGate(candidate,facts,editorial);
  return evaluateCardGate(candidate,facts,editorial);
}

function researchPointsBrief(points) {
  const items = Array.isArray(points) ? points : [];
  return items.length
    ? items.map((item) => {
      const boundary = item.evidence_boundary && typeof item.evidence_boundary === 'object' ? JSON.stringify(item.evidence_boundary) : item.evidence_boundary;
      return `- ${item.label || (item.scope === 'inter_event' ? '事件间关系' : '事件内研判')}：${item.statement || item.question || item.relationship_statement || ''}${item.event_title ? `（涉及：${item.event_title}）` : ''}${item.expected ? `；基线/预期：${item.expected}` : ''}${item.observed ? `；观察：${item.observed}` : ''}${item.gap ? `；落差：${item.gap}` : ''}${item.difference ? `；差异：${item.difference}` : ''}${item.impact ? `；影响：${item.impact}` : ''}${item.supporting_facts?.length ? `；支撑事实：${item.supporting_facts.join('；')}` : ''}${boundary ? `；证据边界：${boundary}` : ''}`;
    }).join('\n')
    : '暂无；成稿时不得自行补写未被作者采用的研判点。';
}

function lockedBrief(candidate, editorial) {
  const materialBrief = editorial.material_brief && typeof editorial.material_brief === 'object' ? editorial.material_brief : {};
  const materialLine = (value, fallback = '未提供') => String(value || '').trim() || fallback;
  return `---
brief_status: LOCKED
candidate_id: ${candidate.candidate_id}
distribution_lane: ${candidate.distribution_lane || '推荐池'}
reader_stake: ${candidate.reader_stake || ''}
target_reader: ${materialBrief.target_reader || ''}
reader_job: ${materialBrief.reader_job || ''}
experience_required: ${editorial.experience_required ? 'true' : 'false'}
decision_source: explicit-user
final_readiness: WRITE_NOW
---

# ${candidate.hotspot_title}

## 采用的研判拓展点

${researchPointsBrief(editorial.adopted_research_points)}

## 采用的研判主线

${editorial.research_basis.trim()}

## 锁定命题

${candidate.thesis.trim()}

## 推荐角度

${candidate.angle.trim() || '未单独填写，以锁定命题为准。'}

## 分发与读者利益

- 分发池：${candidate.distribution_lane || '推荐池'}
- 读者利益：${candidate.reader_stake || '待明确'}
- 本篇目标读者：${materialLine(materialBrief.target_reader, '待明确；成稿时沿用账号读者背景')}
- 本篇读者任务：${materialLine(materialBrief.reader_job, '待明确；成稿时沿用账号读者背景')}

## 写作路由与立场

- article_type：${materialLine(materialBrief.article_type, '按内容类型自动推导')}
- writing_stance：${materialLine(materialBrief.writing_stance, '按 article_type 自动推导')}

## 文章素材简报

JSON:
${JSON.stringify(materialBrief, null, 2)}

- 素材成熟度：${materialLine(materialBrief.material_readiness, '待研判')}
- 主体做了什么：${materialLine(materialBrief.action)}
- 影响谁：${materialLine(materialBrief.affected_group)}
- 读者后果：${materialLine(materialBrief.reader_consequence)}
- 利益/责任冲突：${materialLine(materialBrief.conflict)}
- 相对过去或基线的变化：${materialLine(materialBrief.baseline_change)}
- 读者行动依据：${materialLine(materialBrief.reader_action)}
- 证据边界：${materialLine(materialBrief.evidence_boundary)}

## 已确认公共事实

${editorial.confirmed_facts.trim() || '暂无；成稿前必须建立事实基座。'}

## 已确认作者观点

${editorial.author_opinions.trim() || candidate.thesis.trim()}

## 已确认实践及证据

${editorial.confirmed_experiences.trim() || '本题不依赖作者亲身实践。'}

## 反证、失败或适用边界

${editorial.rejected_angles.trim() || '暂无已确认反证；成稿核验时补充。'}

## 禁止扩写

${editorial.forbidden_claims.trim() || '不得把未核验线索写成事实，不得虚构作者经历。'}
`;
}

async function api(request, response, url) {
  const { pathname, searchParams } = url;
  if (request.method === 'GET' && pathname === '/api/security/session') {
    return json(response, 200, { csrfToken: localSecurity.csrfToken });
  }
  if (request.method === 'GET' && pathname === '/api/appearance-theme') {
    return json(response, 200, readAppearanceTheme());
  }
  if (request.method === 'PUT' && pathname === '/api/appearance-theme') {
    const input = await body(request);
    if (!appearanceThemes.has(input.theme)) return json(response, 400, { code: 'APPEARANCE_THEME_INVALID', error: '主题配色无效' });
    fs.mkdirSync(path.dirname(appearanceThemePath), { recursive: true });
    fs.writeFileSync(appearanceThemePath, input.theme, 'utf8');
    return json(response, 200, { theme: input.theme, persisted: true });
  }
  if (request.method === 'POST' && pathname === '/api/security/confirmation') {
    const input = await body(request);
    try { return json(response, 201, { token: localSecurity.issue(input.action), expiresInMs: 60_000 }); }
    catch { return json(response, 400, { code: 'CONFIRMATION_ACTION_INVALID', error: '敏感操作类型无效' }); }
  }
  if (demoProduction && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    return json(response, 403, { code: 'DEMO_PRODUCTION_READ_ONLY', error: '生产数据预览为只读模式；请退出 --demo-production 后再执行写入操作' });
  }
  if (request.method === 'GET' && pathname === '/api/overview') {
    return json(response, 200, store.overview());
  }
  if (pathname.startsWith('/api/collection/') && live.matches(pathname)) {
    try { return json(response,200,live.route(request.method,pathname,searchParams,request.method==='GET'?{}:await body(request))); }
    catch(e){ return json(response,e.status||400,{error:e.message}); }
  }
  if (await handleTrackedEventRoutes({ request, response, pathname, searchParams, json, body, trackedEvents })) return;
  if (await handleLibraryRoutes({ request, response, pathname, searchParams, json, body, library })) return;
  if (await handleEventWorkspaceRoutes({ request, response, pathname, searchParams, json, body, eventWorkspaces, store })) return;
  if (await handleContentHubRoutes({ request, response, pathname, searchParams, json, body, contentHub })) return;
  if (await handleShortPostGenerationRoutes({ request, response, pathname, searchParams, json, body, generations: shortPostGenerations })) return;
  if (await handleShortPostRoutes({ request, response, pathname, searchParams, json, body, shortPosts })) return;
  if (await handleOpportunityRoutes({ request, response, pathname, searchParams, json, body, opportunities, reads: researchWorker })) return;
  if (await handleModelRoutes({ request, response, pathname, root, config, store, models, body, json })) return;
  if (await handleMaterialRoutes({ request, response, pathname, searchParams, store, json, body, root })) return;
  if (await handleContentFeedbackRoutes({ request, response, pathname, searchParams, store, artifactRoots, json, body, root, models })) return;
  if (await handleContentRoutes({ request, response, pathname, searchParams, store, artifactRoots, mime, json, body, root, models })) return;
  if (await handleSystemRoutes({ request, response, pathname, searchParams, root, resourceRoot: runtimePaths.appRoot, config, store, batchWorkdir, json, body, aiJobs,
    binaryBody, createWorkbenchBackup, models, candidateEventGroups })) return;
  const mediaResult = await handleMediaRoutes({ request, response, pathname, searchParams, store, config, json, body, path, fs, os, mime, root, execFileAsync, isInsideRoots, getImageWorkspace, getCdnUploadConfiguration, batchArticlesDir, saveLocalImage, uploadImageToCdn, articleWorkdir, models, planImagePlaceholders, writeUtf8, saveImageMetadata, imageManifestFile, aiJobs, planArticleVisuals, analyzeVisualComplexity });
  if (mediaResult !== false) return mediaResult;
  const articleResult = await handleArticleRoutes({ request, response, pathname, store, json, body, candidateEventGroups, fetchCandidateSource, config, root, writeUtf8, path, batchWorkdir, lockedBrief, draftArticle, models, aiJobs, localSecurity });
  if (articleResult !== false) return articleResult;
  const socialCardResult = await handleSocialCardRoutes({ request, response, pathname, searchParams, store, json, body, path, fs, root, resourceRoot: runtimePaths.appRoot, config, mime, models, aiJobs, socialCardFiles, isInsideRoots, createZip, socialContentType, resolveEventAnalysisFor, socialCardGate, socialChannelMode, describeCardLayouts, SOCIAL_CARD_LAYOUTS, SOCIAL_CARD_COMPOSITION_MODES, normalizeCardComposition, loadSkillBundle, fetchCandidateSource, candidateEventGroups, candidateRepositoryUrl, inspectRepository, socialCardWorkdir, writeUtf8, repositoryFactMarkdown, evaluateCardGate });
   if (socialCardResult !== false) return socialCardResult;
   const routeHelpers = createRouteHelpers({ store, config, batchWorkdir });
   const batchResult = await handleBatchRoutes({ request, response, pathname, searchParams, root, store, jobs, body, json,
     batchWorkdir, decorateBatch: routeHelpers.decorateBatch, batchMaxAgeHours: routeHelpers.batchMaxAgeHours, config });
   if (batchResult !== false) return batchResult;
   const candidateResult = await handleCandidateRoutes({ request, response, pathname, searchParams, root, config, store, body, json, models, aiJobs, localSecurity,
     batchWorkdir, articleWorkdir, socialCardWorkdir, writeUtf8, candidateRepositoryUrl, candidateEventGroups: routeHelpers.candidateEventGroups,
     attachEventConclusions: routeHelpers.attachEventConclusions, evaluateCustomCardGate });
   if (candidateResult !== false) return candidateResult;
   const taskResult = await handleTaskRoutes({ request, response, pathname, searchParams, store, body, json, aiJobs, jobs, models, root, config,
     batchWorkdir, batchMaxAgeHours: routeHelpers.batchMaxAgeHours });
   if (taskResult !== false) return taskResult;
   return false;
}

// Auto-start RSSHub on boot（演示模式跳过，避免拉起本地 RSSHub 进程）
if (!demo) {
  ensureStarted(config.rsshub, (msg) => console.log(msg)).then(running => {
    if (running) console.log('RSSHub 已启动并保持运行');
  }).catch(err => console.error('RSSHub 启动失败:', err.message));
}

const server = http.createServer(async (request, response) => {
  try {
    response.setHeader('content-security-policy', CONTENT_SECURITY_POLICY);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    const boundaryError = localSecurity.validateBoundary(request);
    if (boundaryError) return json(response, boundaryError.status, boundaryError);
    request.localSecurity = localSecurity;
    const url = new URL(request.url, `http://${request.headers.host ?? '127.0.0.1'}`);
    if (url.pathname.startsWith('/api/')) {
      const handled = await api(request, response, url);
      if (handled === false) json(response, 404, { error: '接口不存在' });
      return;
    }
    if (!serveStatic(request, response, url)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
    }
  } catch (error) {
    if(response.headersSent){if(!response.writableEnded)response.end();}
    else { console.error(error); json(response, 500, { code: 'INTERNAL_ERROR', error: '服务器处理请求失败' }); }
  }
});

server.on('error', async (error) => {
  if (error.code === 'EADDRINUSE') {
    const address = `http://127.0.0.1:${config.port}`;
    try {
      const response = await fetch(`${address}/api/overview`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        console.log(`公众号工作台已经在运行：${address}`);
        process.exitCode = 0;
        return;
      }
    } catch {}
    console.error(`端口 ${config.port} 已被其它程序占用。请在 config.local.json 中修改 port 后重试。`);
    process.exitCode = 1;
    return;
  }
  console.error(`工作台启动失败：${error.message}`);
  process.exitCode = 1;
});

server.on('close',()=>{ live.stop(); trackedEvents.stop(); opportunities.stop(); shortPostGenerations.stop(); researchWorker.close(); });
server.listen(config.port, '127.0.0.1', () => {
  if (!demo && !demoProduction) { live.start(); trackedEvents.start(15000, researchWorker.maintain); opportunities.start(15000, researchWorker.refresh); shortPostGenerations.start(); }
  console.log(`公众号工作台已启动：http://127.0.0.1:${config.port}`);
  if (demoProduction) console.log('生产数据预览：已复制 workbench.db 到独立快照 data/demo-production.db，HTTP 接口为只读。');
  else if (demo) console.log('演示模式：使用独立演示库 data/demo.db，无模型服务商也可浏览各视图。');
});

let shuttingDown=false;
function shutdown(signal){
  if(shuttingDown)return;shuttingDown=true;
  console.log(`收到 ${signal}，正在安全关闭工作台`);
  server.close(()=>{try{store.close();}finally{instanceLock.release();process.exit(0);}});
  setTimeout(()=>process.exit(1),10_000).unref();
}
process.once('SIGINT',()=>shutdown('SIGINT'));
process.once('SIGTERM',()=>shutdown('SIGTERM'));
