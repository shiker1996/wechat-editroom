import { visualCapabilities } from './visual-capabilities.mjs';
import { ensureArticleDesign, visualBrief, saveArticleDesign } from './article-design.mjs';
import { planArticleVisuals, insertVisualFences } from '../llm/visual-planner.mjs';
import { applyImagePlan, planImagePlaceholders } from './image-workflow.mjs';

// 成稿与工作台共用图表、图位规划，图位无需依赖图表命中。
export async function illustrateArticle({
  capabilities, existingDesign, gateway, store, provider, batchId, candidateId = null, markdown, factBase = '',
  workdir, workspaceRoot = process.cwd(), maxOutputTokens = 5000, imageSkillPrompt = '',
  visualPolicy = 'auto', visualNeed = 'auto', sourceCandidates = [], onProgress = () => {},
}) {
  let visualPlan = { summary:'', placements:[], rejections:[] };
  let design = existingDesign;
  let output = String(markdown || '');
  if (visualPolicy === 'off' || visualNeed === 'off') {
    visualPlan = { summary:'本篇没有必须用图解释的内容，按需跳过视觉规划。', placements:[], rejections:[], skipped:true, reason:visualPolicy === 'off' ? 'visual_policy_off' : 'visual_need_off' };
    onProgress('按视觉需求跳过图表与手动供图规划');
  } else try {
    capabilities ??= await visualCapabilities(workspaceRoot);
    if (workdir && !design) {
      try {
        design = await ensureArticleDesign({gateway, store, provider, batchId, candidateId, workdir,
          workspaceRoot, markdown: output, maxOutputTokens, onProgress});
      } catch (error) {
        onProgress('视觉设计暂不可用，保留成稿并在配图或排版时重新规划：' + error.message);
      }
    }
    if (!/^`{3}\s*(?:mermaid|echarts)\b/im.test(output)) visualPlan = await planArticleVisuals({
      capabilities,
      articleDesign: visualBrief(design),
      gateway, provider, batchId, candidateId, markdown:output, factBase,
      workspaceRoot, maxOutputTokens, visualPolicy,
    });
    if (visualPlan.placements.length) {
      output = insertVisualFences(output, visualPlan.placements);
      if (design && !existingDesign) saveArticleDesign(workdir, markdown, design);
      onProgress(`已自动插入 ${visualPlan.placements.length} 张 Mermaid/ECharts 图表`);
    }
  } catch (error) {
    onProgress(`图表自动配图失败，跳过该环节：${error.message}`);
  }
  if (visualPolicy === 'off' || visualNeed === 'off') return { markdown: applyImagePlan(output, []), visualPlan };
  output = await planImagePlaceholders({
    capabilities, workspaceRoot,
    articleDesign: visualBrief(design),
    gateway, store, batchId, candidateId, provider, markdown:output,
    maxOutputTokens:Math.min(5000, maxOutputTokens), skillPrompt:imageSkillPrompt, sourceCandidates,
  });
  return { markdown:output, visualPlan };
}
