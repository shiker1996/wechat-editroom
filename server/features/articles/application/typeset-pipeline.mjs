import { deliveryInputs, recordDelivery } from './delivery-check.mjs';
import fs from 'node:fs';
import { resolvePrompt } from '../../../platform/llm/prompt-registry.mjs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readArticleImagePlan, buildImagesMarkdown, getImageWorkspace, imageManifestFile, parseImagePlaceholders, registerGeneratedImageAssets, registerGeneratedSlotImage, uploadImageToCdn } from './image-workflow.mjs';
import { generateArticleImage, managedSpec, imageVersion } from './article-image-generator.mjs';
import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { batchArticlesDir, candidateArticleDir } from '../../../platform/core/workspace-paths.mjs';
import { executeCapability } from '../../../platform/tools/capability-runtime.mjs';
import { createStoreExecutionLogger } from '../../../platform/tools/execution-log.mjs';

// capability-call: cap_diagram_mermaid_render, cap_diagram_echarts_render
import { bindGenerationSnapshot, prepareSkillRun } from '../../../platform/skills/pipeline-runtime.mjs';
import { ensureArticleDesign } from './article-design.mjs';
import { enforceWechatFlowLayout, extractHtmlModelOutput, htmlPreservesStructure, htmlDraftIsWellFormed } from '../../../shared/rendering/typeset-output.mjs';
import { markdownToHtml } from '../../../shared/rendering/markdown-renderer.mjs';

import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { evaluateTypesetEligibility } from './typeset-eligibility.mjs';

export { enforceWechatFlowLayout, extractHtmlModelOutput, htmlPreservesStructure, htmlHasMalformedAttributes, htmlDraftIsWellFormed } from '../../../shared/rendering/typeset-output.mjs';
export { markdownToHtml } from '../../../shared/rendering/markdown-renderer.mjs';

const execFileAsync = promisify(execFile);

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  fs.writeFileSync(temp, String(content).trimEnd() + '\n', 'utf8');
  fs.renameSync(temp, filePath);
  return fs.statSync(filePath);
}

function addArtifactBase(store, batchId, kind, name, filePath, trace = {}) {
  const stat = fs.statSync(filePath);
  store.upsertArtifact({ batchId, kind, name, path: filePath, size: stat.size, modifiedAt: stat.mtime.toISOString(), candidateId: trace.candidateId ?? null, track: trace.track ?? '', rootRunId: trace.rootRunId ?? null, workflowRunId: trace.workflowRunId ?? null, stageId: trace.stageId ?? null });
}


const TYPESET_SKILLS = [
  'wechat-article-typeset', 'wechat-md-render', 'magazine-design-advisor',
  'mermaid-render', 'wechat-echarts-blocks-to-images',
  'wechat-md-to-draft', 'wechat-html-normalizer',
  'wechat-html-check-no-div',
];

export const TYPESET_STAGE_CONTRACT = Object.freeze([
  { id:'rendered', skill:'wechat-md-render' },
  { id:'design', skill:'magazine-design-advisor' },
  { id:'images', skill:'wechat-article-typeset' },
  { id:'draft', skill:'wechat-md-to-draft' },
  { id:'normalized', skill:'wechat-html-normalizer' },
  { id:'gate', skill:'wechat-html-check-no-div' },
]);

function loadTypesetSkills(workspaceRoot) {
  const bundles = Object.fromEntries(TYPESET_SKILLS.map((name) => [name, loadSkillBundle({ workspaceRoot, skillName:name })]));
  const required = ['wechat-article-typeset', 'wechat-md-render', 'magazine-design-advisor', 'wechat-md-to-draft', 'wechat-html-normalizer', 'wechat-html-check-no-div'];
  const missing = required.filter((name) => bundles[name].fallback);
  if (missing.length) throw new Error(`项目排版技能缺失：${missing.join('、')}，请检查 skills 目录`);
  return bundles;
}

function skillScript(bundle, ...segments) {
  const script = path.join(bundle.root, bundle.skillName, ...segments);
  if (!fs.existsSync(script)) throw new Error(`技能 ${bundle.skillName} 缺少执行脚本：${segments.join('/')}`);
  return script;
}

function writeExecutionFiles(workdir, bundles, stages) {
  const manifest = Object.fromEntries(Object.entries(bundles).map(([name, bundle]) => [name, {
    hash: bundle.hash, files: bundle.files.map((file) => path.relative(workdir, file)), fallback: bundle.fallback,
  }]));
  writeFile(path.join(workdir, 'typeset-skill-manifest.json'), JSON.stringify(manifest, null, 2));
  writeFile(path.join(workdir, 'typeset-stage-executions.json'), JSON.stringify(stages, null, 2));
}

async function runScript(script, args, cwd) {
  try {
    return await execFileAsync(process.execPath, [script, ...args], { cwd, windowsHide: true, timeout: 120000, maxBuffer: 2_000_000 });
  } catch (error) {
    throw new Error(String(error.stderr || error.stdout || error.message).trim());
  }
}

export async function runTypesetPipeline({ gateway, store, batchId, candidateId, documentKind = null, provider, workspaceRoot, skillsWorkspaceRoot = workspaceRoot, snapshotId=null, draftMode = 'llm', imageDeliveryMode = 'cdn', autoUploadGeneratedImages = true, rootRunId = null, workflowRunId = null, stageId = 'typeset', onProgress = () => {}, generateArticleImageFn = generateArticleImage, uploadImageToCdnFn = uploadImageToCdn }) {
  const candidate = candidateId==null?null:store.getCandidate(candidateId);
  const daily=documentKind==='daily-final';
  if ((!daily&&(!candidate||candidate.batch_id!==batchId))||(daily&&candidate)) throw new Error('待排版文稿不存在或不属于当前批次');
  const batch = store.getBatch(batchId);
  const workdir = daily?path.join(batchArticlesDir(workspaceRoot,batch),'daily'):candidateArticleDir(workspaceRoot, batch, candidate);
  // 排版产生的派生产物（排版 HTML / 图片就绪文章 / HTML 初稿等）必须归属于当前候选，
  // 否则同一创作记录有多个文章候选时，交付包会按 batch 混在一起。每日早报文章是记录级产物，不绑定候选。
  const addArtifact = (targetStore, targetBatchId, kind, name, filePath, trace = {}) => addArtifactBase(targetStore, targetBatchId, kind, name, filePath, { ...trace, candidateId: daily ? null : candidateId, track: 'article' });
  const finalPath = daily?path.join(workdir,'03-FINAL.md'):path.join(workdir, '09-FINAL.md');
  const eligibility=evaluateTypesetEligibility({store,batchId,candidateId:daily?null:candidateId,documentKind:daily?'daily-final':'final',workspaceRoot});
  if(!eligibility.eligible){const error=new Error(eligibility.failure.message);error.failure=eligibility.failure;throw error;}
  const finalDocument=eligibility.document;
  const skills = loadTypesetSkills(skillsWorkspaceRoot);
  // 编辑器／预览页「排版设计模型」是本次排版的明确选择：作为本次快照的阶段覆盖，
  // 优先于全局阶段档位；未指定模型或复用历史快照时继续按阶段模型路由。
  const selectedProvider = !snapshotId && provider && gateway.config?.providers?.[provider] ? provider : null;
  const stageModelOverrides = selectedProvider ? {
    'typeset.design': selectedProvider,
    ...(draftMode === 'llm' ? { 'typeset.html-llm': selectedProvider } : {}),
  } : null;
  const typesetRuntime=await prepareSkillRun({gateway,store,batchId,candidateId,purpose:'typeset',bundles:Object.values(skills),provider,snapshotId,stageModelOverrides});
  gateway=bindGenerationSnapshot(gateway,typesetRuntime.snapshotId);
  provider=typesetRuntime.provider;
  const stages = [];
  const record = (stage, skill, output, status = 'completed', detail = '') => {
    const expected = TYPESET_STAGE_CONTRACT[stages.length];
    if (!expected || expected.id !== stage || expected.skill !== skill) {
      throw new Error(`排版契约阶段不一致：期望 ${expected?.id || '结束'}/${expected?.skill || '-'}，实际 ${stage}/${skill}`);
    }
    stages.push({ stage, skill, skillHash:skills[skill]?.hash || '', output, status, detail, completedAt:new Date().toISOString() });
    writeExecutionFiles(workdir, skills, stages);
  };
  const renderedPath = path.join(workdir, '09-FINAL.rendered.md');
  onProgress('排版 1/6：按总契约执行 wechat-md-render');
  const planInput = readArticleImagePlan(workdir, finalPath, { strict:true });
  const renderInput = path.join(workdir, 'typeset-source.md');
  writeFile(renderInput, planInput);
  await runScript(skillScript(skills['wechat-md-render'], 'scripts', 'md-render.js'), [renderInput, renderedPath], workdir);
  if (!fs.readFileSync(renderedPath, 'utf8').trim()) throw new Error('预渲染结果为空');
  record('rendered', 'wechat-md-render', renderedPath);
  addArtifact(store, batchId, '预渲染文章', path.basename(renderedPath), renderedPath, { rootRunId, workflowRunId, stageId: 'rendered' });

  const providerConfig = typesetRuntime.providerConfig;
  onProgress('排版 2/6：按总契约执行 magazine-design-advisor');
  const design = await ensureArticleDesign({ workdir, markdown: finalDocument.content, workspaceRoot: skillsWorkspaceRoot,
    gateway, store, batchId, candidateId, provider, skills, maxOutputTokens: providerConfig.maxOutputTokens, onProgress });
  const schemePath = path.join(workdir, '09-FINAL.design-scheme.md');
  const tokensPath = path.join(workdir, 'magazine-design-tokens.json');
  writeFile(schemePath, design.schemeMarkdown || '# 杂志设计方案\n\n克制、清晰、移动端优先。');
  const htmlTokens = design.tokens;
  writeFile(tokensPath, JSON.stringify(htmlTokens, null, 2));
  const chartTokensPath = path.join(workdir, 'chart-design-tokens.json');
  // The article design is the sole visual source for HTML, charts, and generated structured images.
  const articleRenderTokens=htmlTokens;
  writeFile(chartTokensPath, JSON.stringify(htmlTokens, null, 2));
  record('design', 'magazine-design-advisor', `${schemePath};${tokensPath}`);
  addArtifact(store, batchId, '杂志设计方案', path.basename(schemePath), schemePath, { rootRunId, workflowRunId, stageId: 'design' });
  addArtifact(store, batchId, '杂志设计 Tokens', path.basename(tokensPath), tokensPath, { rootRunId, workflowRunId, stageId: 'design' });

  const rendered = fs.readFileSync(renderedPath, 'utf8');
  onProgress('排版 3/6：按总契约处理图片和显式视觉模块');
  // Mermaid / ECharts 围栏由确定性脚本渲染为本地 PNG 并替换为图片引用；
  // 渲染失败的围栏保留原文并报错，绝不静默丢图
  const chartSteps = [
    [/```\s*mermaid\b/i, 'cap_diagram_mermaid_render', 'Mermaid', '09-FINAL.mermaid.md'],
    [/```\s*echarts\b/i, 'cap_diagram_echarts_render', 'ECharts', '09-FINAL.echarts.md'],
  ];
  const chartNotes = [];
  const effectiveImageDeliveryMode = imageDeliveryMode === 'cdn' ? 'cdn' : 'local';
  const uploadIfConfigured = async (workdirPath, itemId, options) => {
    if (effectiveImageDeliveryMode !== 'cdn') return false;
    await uploadImageToCdnFn(workdirPath, itemId, options);
    return true;
  };
  let chartReadyPath = renderedPath;
  for (const [pattern, capability, label, fileName] of chartSteps) {
    if (!pattern.test(fs.readFileSync(chartReadyPath, 'utf8'))) continue;
    const chartPath = path.join(workdir, fileName);
    let chartReport = null;
    const toolResult = await executeCapability({consumerId:'feature.wechat-typeset',capability,input:{
      inputPath:chartReadyPath, outputPath:chartPath, imageDir:path.join(workdir, 'images'), tokensPath:chartTokensPath,
    },context:{allowedRoots:[workdir],allowedCapabilities:typesetRuntime.allowedCapabilities,cwd:workdir,timeoutMs:180000,executionLog:createStoreExecutionLogger(store,{batchId,candidateId,generationSnapshotId:typesetRuntime.snapshotId,skillId:'wechat-article-typeset',rootRunId,workflowRunId,stageId})}});
    if (toolResult.status === 'error') {
      const detail = toolResult.error.message;
      record('images', 'wechat-article-typeset', '', 'blocked', `${label} 渲染失败：${detail}`);
      throw new Error(`${label} 图表渲染失败，已停止排版以避免丢图：${detail}`);
    }
    chartReport = toolResult.data;
    if (label === 'Mermaid' && chartReport.quality?.length) {
      const qualityPath = path.join(workdir, 'images', 'mermaid-quality.json');
      addArtifact(store, batchId, 'Mermaid 移动端质量报告', path.basename(qualityPath), qualityPath,
        { rootRunId, workflowRunId, stageId:'images' });
      const warnings = chartReport.quality.filter(item => item.needsReview);
      if (warnings.length) onProgress(`Mermaid 有 ${warnings.length} 张图需检查手机阅读效果，详见质量报告`);
    }
    chartReadyPath = chartPath;
    const generatedWorkspace = registerGeneratedImageAssets(workdir, label, chartReport.images || []);
    const generatedPaths = new Set((chartReport.images || []).map((item) => String(item).replaceAll('\\', '/')));
    const pendingUploads = generatedWorkspace.items.filter((item) =>
      item.generated && generatedPaths.has(String(item.relativePath || '').replaceAll('\\', '/')) && item.status !== 'cdn');
    for (const item of effectiveImageDeliveryMode === 'cdn' && autoUploadGeneratedImages ? pendingUploads : []) {
      onProgress(`排版 3/6：${label} 图片已更新，正在上传 CDN`);
      await uploadIfConfigured(workdir, item.id, { authorizedExternalWrite:true, allowedCapabilities:typesetRuntime.allowedCapabilities,
        store,batchId,candidateId,generationSnapshotId:typesetRuntime.snapshotId,skillId:'wechat-article-typeset',rootRunId,workflowRunId,stageId });
    }
    addArtifact(store, batchId, `${label} 转图文章`, path.basename(chartPath), chartPath, { rootRunId, workflowRunId, stageId: 'images' });
    chartNotes.push(`${label} ${chartReport.converted} 张${effectiveImageDeliveryMode === 'local' ? '（仅本地占位）' : pendingUploads.length ? '（已重新上传 CDN）' : '（内容未变，复用 CDN）'}`);
  }
  // 普通统计卡/时间线、ER 图与 Mermaid/ECharts 走排版期确定性生成链。
  // 漫画和漫改数据卡需要外部图像工具产物，不能在这里降级成无插画的普通数据卡。
  const assets = new Map(getImageWorkspace(workdir).items.map(item => [item.id,item]));
  for (const item of parseImagePlaceholders(fs.readFileSync(chartReadyPath, 'utf8'))) {
    const saved = assets.get(item.id);
    const meta = saved?.generation;
    const spec = managedSpec(saved, item.generate);
    if (!spec) continue;
    const label = {timeline:'时间线',erdiagram:'ER 图',datacard:'统计卡',diagram:'机制图'}[spec.kind];
    try {
      const matched = meta?.imageVersion === imageVersion(spec,item.ratio,articleRenderTokens,meta?.design);
      const local = saved?.localPath && fs.existsSync(saved.localPath) && fs.statSync(saved.localPath).size > 0;
      if (matched && (local || (effectiveImageDeliveryMode === 'cdn' && saved.status === 'cdn'))) {
        onProgress(`排版 3/6：复用同版${label}「${item.content}」`);
        if (effectiveImageDeliveryMode === 'cdn' && saved.status !== 'cdn' && autoUploadGeneratedImages)
          await uploadIfConfigured(workdir, item.id, { authorizedExternalWrite:true, allowedCapabilities:typesetRuntime.allowedCapabilities,
            store,batchId,candidateId,generationSnapshotId:typesetRuntime.snapshotId,skillId:'wechat-article-typeset',rootRunId,workflowRunId,stageId });
        continue;
      }
      onProgress(`排版 3/6：${label}「${item.content}」按文章设计方案生成`);
      const generated = await generateArticleImageFn({
        workspaceRoot,workdir,slotId:item.id,generate:spec,ratio:item.ratio,
        tokens:articleRenderTokens, design:meta?.design,
      });
      registerGeneratedSlotImage(workdir, item.id, generated.localPath, {
        source:saved?.source, copyright:saved?.copyright,
        generation:{...meta,design:generated.design,imageVersion:generated.imageVersion},
      });
      if (effectiveImageDeliveryMode === 'cdn' && autoUploadGeneratedImages) {
        onProgress(`排版 3/6：${label}「${item.content}」图片已更新，正在上传 CDN`);
        await uploadIfConfigured(workdir, item.id, { authorizedExternalWrite:true, allowedCapabilities:typesetRuntime.allowedCapabilities,
        store,batchId,candidateId,generationSnapshotId:typesetRuntime.snapshotId,skillId:'wechat-article-typeset',rootRunId,workflowRunId,stageId });
      }
      chartNotes.push(`${label} 1 张（按文章设计方案生成${effectiveImageDeliveryMode === 'local' ? '，仅本地占位' : autoUploadGeneratedImages ? '并已上传 CDN' : ''}）`);
    } catch (error) {
      record('images', 'wechat-article-typeset', '', 'blocked', `${label} 生成失败：${error.message}`);
      throw new Error(`${label} 图片生成失败，已停止排版以避免使用旧图：${error.message}`);
    }
  }
  if (effectiveImageDeliveryMode === 'cdn') {
    const pendingManualUploads = getImageWorkspace(workdir).items.filter((item) =>
      !item.generated && item.localPath && item.status !== 'cdn');
    for (const item of pendingManualUploads) {
      onProgress(`排版 3/6：${item.id} 本地图片正在上传 CDN`);
      await uploadIfConfigured(workdir, item.id, { authorizedExternalWrite:true, allowedCapabilities:typesetRuntime.allowedCapabilities,
        store,batchId,candidateId,generationSnapshotId:typesetRuntime.snapshotId,skillId:'wechat-article-typeset',rootRunId,workflowRunId,stageId });
    }
  }
  const imageResult = buildImagesMarkdown(workdir, fs.readFileSync(chartReadyPath, 'utf8'), { imageDeliveryMode: effectiveImageDeliveryMode });
  if (effectiveImageDeliveryMode !== 'local' && imageResult.unresolved.length) throw new Error(`配图尚未就绪：${imageResult.unresolved.join('、')}，请先提供图片并上传 CDN`);
  const versionInputs = deliveryInputs(workdir, eligibility.contentHash);
  const imagesPath = path.join(workdir, daily ? '03-FINAL.images-ready.md' : '09-FINAL.images-ready.md');
  writeFile(imagesPath, imageResult.content);
  addArtifact(store, batchId, '图片就绪文章', path.basename(imagesPath), imagesPath, { rootRunId, workflowRunId, stageId: 'images' });
  const manifestPath = imageManifestFile(workdir);
  if (fs.existsSync(manifestPath)) addArtifact(store, batchId, '配图资产清单', path.basename(manifestPath), manifestPath, { rootRunId, workflowRunId, stageId: 'images' });
  record('images', 'wechat-article-typeset', imagesPath, 'completed', effectiveImageDeliveryMode === 'local'
    ? `仅本地排版：${imageResult.localPlaceholderCount || 0} 个图片位置将由用户在公众号后台替换${chartNotes.length ? `；${chartNotes.join('、')}` : ''}`
    : chartNotes.length ? `显式视觉模块已转图并使用 CDN 地址：${chartNotes.join('、')}` : '最终 HTML 图片均已取得可公开访问的 HTTPS 地址');

  onProgress('排版 4/6：按总契约执行 wechat-md-to-draft');
  const draftHtml = path.join(workdir, 'article.ai.draft.html');
  let draftDetail;
  // 默认让模型根据文章结构与设计方案编排样式；确定性渲染保留为可显式选择的稳定回退模式。
  if (draftMode === 'llm') {
    const htmlGenSystem = `${skills['wechat-article-typeset'].prompt}\n\n## 当前阶段子技能\n${skills['wechat-md-to-draft'].prompt}\n\n${resolvePrompt('articles.typeset-html-contract').text}`;
    const { provider: providerConfig2 } = gateway.resolve(provider);
    const htmlGenResult = await gateway.complete({ provider, purpose: 'typeset-html', batchId, candidateId,
      maxOutputTokens: Math.min(8000, providerConfig2.maxOutputTokens), messages: [
        { role: 'system', content: htmlGenSystem, protected: true },
        { role: 'user', content: JSON.stringify({
          designScheme: fs.readFileSync(schemePath, 'utf8'), tokens: htmlTokens, markdown: imageResult.content,
        }), protected: true },
      ] });
    const htmlContent = extractHtmlModelOutput(htmlGenResult.content);
    // If AI output lacks basic HTML structure or uses invalid/smart-quote attribute delimiters, fallback to deterministic converter.
    const malformedAttributes = !htmlDraftIsWellFormed(htmlContent);
    const useModelHtml = /<\/?h[1-3]/i.test(htmlContent) && htmlPreservesStructure(imageResult.content, htmlContent) && !malformedAttributes;
    writeFile(draftHtml, enforceWechatFlowLayout(useModelHtml ? htmlContent : markdownToHtml(imageResult.content, articleRenderTokens)));
    draftDetail = useModelHtml ? 'AI 排版初稿通过结构保真门禁'
      : malformedAttributes ? 'AI 排版初稿含非法属性引号，使用确定性转换器'
        : 'AI 排版初稿未通过结构保真门禁，使用确定性转换器';
  } else {
    // 眉题取账号名（没有账号配置时省略）；视觉参数完全来自本篇设计 Tokens。
    let kicker = '';
    kicker = String(getAccountContext({ workspaceRoot }).name || '').trim();
    writeFile(draftHtml, markdownToHtml(imageResult.content, { ...articleRenderTokens, kicker }));
    draftDetail = '确定性渲染：按文章设计 Tokens 输出内联样式，未调用模型';
  }
  if (!htmlPreservesStructure(imageResult.content, fs.readFileSync(draftHtml, 'utf8'))) throw new Error('HTML 初稿未完整保留标题、章节、链接或图片');
  record('draft', 'wechat-md-to-draft', draftHtml, 'completed', draftDetail);
  addArtifact(store, batchId, 'HTML 初稿', path.basename(draftHtml), draftHtml, { rootRunId, workflowRunId, stageId: 'draft' });

  onProgress('排版 5/6：按总契约执行 wechat-html-normalizer');
  const finalHtml = path.join(workdir, 'article.ai.html');
  if (draftMode === 'llm') {
    // 模型初稿样式写在 <style> 里，需浏览器计算级联并物化为内联样式
    await runScript(skillScript(skills['wechat-html-normalizer'], 'scripts', 'normalize-html.mjs'), [draftHtml, finalHtml], workdir);
    record('normalized', 'wechat-html-normalizer', finalHtml);
  } else {
    // 确定性初稿天生是内联样式，跳过浏览器内联化
    fs.copyFileSync(draftHtml, finalHtml);
    record('normalized', 'wechat-html-normalizer', finalHtml, 'completed', '确定性初稿已是内联样式，跳过浏览器内联化');
  }

  onProgress('排版 6/6：按总契约执行 wechat-html-check-no-div');
  const gate = await runScript(skillScript(skills['wechat-html-check-no-div'], 'scripts', 'check-html.mjs'), [finalHtml], workdir);
  let gateResult;
  try { gateResult = JSON.parse(gate.stdout.trim().split(/\r?\n/).at(-1)); } catch { throw new Error(`无法解析排版门禁结果：${gate.stdout}`); }
  if (!gateResult.valid) throw new Error(`排版门禁未通过：${(gateResult.issues || []).join('、')}`);
  recordDelivery(workdir, { ...versionInputs, localSlots: imageResult.localPlaceholderCount || 0 });
  record('gate', 'wechat-html-check-no-div', finalHtml, 'completed', JSON.stringify(gateResult));
  addArtifact(store, batchId, '门禁后 HTML', path.basename(finalHtml), finalHtml, { rootRunId, workflowRunId, stageId: 'gate' });

  if (stages.length !== TYPESET_STAGE_CONTRACT.length) throw new Error('排版契约未完整执行');
  onProgress('排版完成：article.ai.html 已生成并通过门禁');
  store.updateBatch(batchId, { stage: 'typeset', status: 'completed' });
  return { workdir, finalHtml, gate: gateResult, skillManifest:path.join(workdir, 'typeset-skill-manifest.json'), stageExecutions:path.join(workdir, 'typeset-stage-executions.json') };
}
