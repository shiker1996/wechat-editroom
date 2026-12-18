import { ensureArticleDesign, visualBrief, saveArticleDesign } from './article-design.mjs';
import { planArticleVisuals, insertVisualFences } from '../llm/visual-planner.mjs';
import { planImagePlaceholders } from './image-workflow.mjs';

// 三类成稿链共用的配图编排：先自动配图（Mermaid/ECharts 围栏直接插入正文），
// 再按既有 visualNeed=manual 规划配图任务；后续配图流水线负责搜索、核验和生成，
// 只有私有材料、作者真实实测或指定授权原图等需求才要求编辑手动提供。
// 没有有效视觉落点时不凭空插入图片占位，避免普通文章被无关配图打断完读。
export async function illustrateArticle({
  gateway, store, provider, batchId, candidateId = null, markdown, factBase = '',
  workdir, workspaceRoot = process.cwd(), maxOutputTokens = 5000, imageSkillPrompt = '',
  visualPolicy = 'auto', visualNeed = 'auto', onProgress = () => {},
}) {
  let visualPlan = { summary:'', placements:[], rejections:[] };
  let design;
  let output = String(markdown || '');
  if (visualPolicy === 'off' || visualNeed === 'off') {
    visualPlan = { summary:'本篇没有必须用图解释的内容，按需跳过视觉规划。', placements:[], rejections:[], skipped:true, reason:visualPolicy === 'off' ? 'visual_policy_off' : 'visual_need_off' };
    onProgress('按视觉需求跳过图表与手动供图规划');
  } else try {
    if (workdir) {
      try {
        design = await ensureArticleDesign({gateway, store, provider, batchId, candidateId, workdir,
          workspaceRoot, markdown: output, maxOutputTokens, onProgress});
      } catch (error) {
        onProgress('视觉设计暂不可用，保留成稿并在配图或排版时重新规划：' + error.message);
      }
    }
    visualPlan = await planArticleVisuals({
      articleDesign: visualBrief(design),
      gateway, provider, batchId, candidateId, markdown:output, factBase,
      workspaceRoot, maxOutputTokens, visualPolicy,
    });
    if (visualPlan.placements.length) {
      output = insertVisualFences(output, visualPlan.placements);
      if (design) saveArticleDesign(workdir, output, design);
      onProgress(`已自动插入 ${visualPlan.placements.length} 张 Mermaid/ECharts 图表`);
    }
  } catch (error) {
    onProgress(`图表自动配图失败，跳过该环节：${error.message}`);
  }
  if (visualPolicy === 'off' || visualNeed === 'off') return { markdown: output, visualPlan };
  if (visualNeed !== 'manual' && !visualPlan.placements.length) {
    visualPlan = { ...visualPlan, imagePlaceholdersSkipped: true, imagePlaceholderReason: 'no_valid_visual_placement' };
    onProgress('没有有效视觉落点，跳过手动供图占位');
    return { markdown: output, visualPlan };
  }
  output = await planImagePlaceholders({
    articleDesign: visualBrief(design),
    gateway, store, batchId, candidateId, provider, markdown:output,
    maxOutputTokens:Math.min(5000, maxOutputTokens), skillPrompt:imageSkillPrompt,
  });
  return { markdown:output, visualPlan };
}
