import { listInformationCapabilitySlots } from '../../../platform/tools/capability-slots.mjs';
import fs from 'node:fs';
import { getToolRegistry } from '../../../platform/tools/index.mjs';
import { resolveSkillFile } from '../../../platform/llm/skill-runtime.mjs';

export async function visualCapabilities(workspaceRoot = process.cwd(), registry = null) {
  const slots = registry ? [] : await listInformationCapabilitySlots(workspaceRoot);
  registry ??= await getToolRegistry();
  async function ready(id) {
    try {
      const result = await registry.health(id, {plugin:slots.find(slot => slot.capability === id)?.selectedPlugin});
      return result.status === 'ok' && result.data?.available !== false;
    } catch { return false; }
  }
  const [mermaid, echarts, fetch, search] = await Promise.all([
    'cap_diagram_mermaid_render', 'cap_diagram_echarts_render', 'cap_content_url_fetch', 'cap_content_web_search',
  ].map(ready));
  const structured = fs.existsSync(resolveSkillFile({workspaceRoot, skillName:'html-pages-to-images'}));
  return { mermaid, echarts, structured, fetch, search, imageGeneration:false };
}

export function internalPlacement(item, capabilities) {
  if (!item || (item.visualMode && item.visualMode !== 'er_diagram')) return false;
  const spec = item.generate;
  if (spec?.style === 'manga' || /漫画|漫改|分镜|场景插画|手绘插画|原创插画|AI绘图|作者自行|人工提供|comic|manga|scene illustration/i.test([item.content,item.suggestedSource,item.style].join(' '))) return false;
  if (item.visualMode === 'er_diagram' && spec?.kind !== 'erdiagram') return false;
  if (spec?.kind) return capabilities.structured && ['timeline','datacard','erdiagram'].includes(spec.kind);
  return capabilities.fetch;
}
