import { resolveEditorialPlaybook } from '../../../shared/domain/editorial-playbook.mjs';

/**
 * 把账号 Playbook 的结构模板与锁定简报合成一份轻量文章蓝图。
 * 它不是新的事实来源，也不调用模型；只决定文章用哪套结构、每节承担什么任务。
 */
export function selectStructureTemplate(playbook, { articleType = '', requestedTemplateId = '' } = {}) {
  const templates = Array.isArray(playbook?.structureTemplates) ? playbook.structureTemplates : [];
  if (!templates.length) return { template: null, source: 'none' };
  const requested = String(requestedTemplateId || '').trim();
  if (requested) {
    const found = templates.find((item) => item.id === requested);
    if (found) return { template: found, source: 'explicit' };
  }
  const matched = templates.find((item) => Array.isArray(item.articleTypes) && item.articleTypes.includes(articleType));
  if (matched) return { template: matched, source: 'articleType' };
  const preferred = String(playbook?.defaultTemplateId || '').trim();
  const fallback = preferred && templates.find((item) => item.id === preferred);
  if (fallback) return { template: fallback, source: 'defaultTemplate' };
  return { template: templates[0], source: 'firstTemplate' };
}

export function buildArticleBlueprint({ brief = {}, account = {}, playbook, articleType = '', requestedTemplateId = '' } = {}) {
  const resolved = playbook || resolveEditorialPlaybook(account);
  const material = brief.materialBrief || brief.material_brief || brief || {};
  const requested = requestedTemplateId || material.structure_template_id || material.structureTemplateId || '';
  const selection = selectStructureTemplate(resolved, { articleType, requestedTemplateId: requested });
  const template = selection.template;
  if (!template) {
    return {
      schemaVersion: 1, articleType, templateId: '', templateName: '', selection: { source: 'none', requestedTemplateId: String(requested || '') },
      opening: { hook: '', stake: '', promise: '', tasks: [] }, sections: [], ending: { payoff: '', shareTrigger: '', tasks: [] },
      writingRules: ['未配置结构模板；按锁定简报与事实材料自由组织结构，不强制套用固定章节。'],
    };
  }
  const retentionTurns = Array.isArray(material.retention_turns) ? material.retention_turns.map((item) => String(item || '').trim()).filter(Boolean) : [];
  const openingHook = String(material.opening_hook || material.click_mechanism || material.conflict || brief.angle || brief.topic || '').trim();
  const openingStake = String(material.reader_consequence || material.reader_stake || brief.readerConsequence || brief.readerStake || '').trim();
  const promise = String(material.title_promise || brief.thesis || brief.angle || '').trim();
  const sections = template.sections.map((section, index) => ({
    index: index + 1,
    role: section.role || `第 ${index + 1} 节`,
    task: section.task || '',
    retention: retentionTurns[index] || '',
  }));
  return {
    schemaVersion: 1,
    articleType,
    templateId: template.id,
    templateName: template.name || template.id,
    selection: { source: selection.source, requestedTemplateId: String(requested || ''), articleType },
    opening: { hook: openingHook, stake: openingStake, promise, tasks: [...(template.opening || [])] },
    sections,
    ending: {
      payoff: String(material.ending_payoff || '').trim(),
      shareTrigger: String(material.share_trigger || '').trim(),
      tasks: [...(template.ending || [])],
    },
    // 这些是读者视角的执行提醒，不是强制出现的正文元素。
    writingRules: [
      '结构模板是写作支架，不是要在正文中出现的标题或字段名。',
      '每个主体小节至少提供一个新事实、新解释或独立判断；没有信息增量的节应合并或删除。',
      '合理穿插案例、对比、数据或对话，避免连续堆砌背景和数据；不要为模板制造冲突、情绪或行动建议。',
      '事实、来源归属、证据边界与锁定命题优先于任何模板任务。',
    ],
  };
}
