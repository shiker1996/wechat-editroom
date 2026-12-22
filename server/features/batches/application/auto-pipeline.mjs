import { tagBatch } from '../../research/llm/tasks.mjs';
import { normalizeEventParts } from '../../research/llm/tasks.mjs';
import { ensureBatchEventCards, runResearchPipeline } from '../../research/index.mjs';
import { runBreakingAnalysisPipeline } from '../../articles/index.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { editorialCategoryConfigFor } from '../../research/domain/editorial-categories.mjs';
import { seedCuratedContentRoutes } from './curated-content-routing.mjs';
import { radarBatchToolIds } from '../../../shared/domain/radar-content-routing.mjs';

function parseHotspotRaw(item) {
  try { return JSON.parse(item?.raw_json || '{}'); } catch { return {}; }
}

function radarReuseParts(raw) {
  if (!raw.radarCard?.conclusion || !Array.isArray(raw.radarFacts) || raw.radarFacts.length < 5) return null;
  try { return normalizeEventParts({ who: raw.radarFacts[0], what: raw.radarFacts[1], object: raw.radarFacts[2], actionType: raw.radarFacts[3], occasion: raw.radarFacts[4] }); } catch { return null; }
}

// Preflight for the batch drawer. It mirrors the exact condition used by seeding
// so the UI never promises reuse that will not happen at runtime.
export function curatedRadarReusePlan({ store, batchId } = {}) {
  const batch = store.getBatch(batchId);
  if (!batch || batch.curation_mode !== 'radar') return null;
  const items = (batch.hotspots || []).map((item) => {
    const raw = parseHotspotRaw(item);
    const hasTags = Boolean(raw.radarTags && typeof raw.radarTags === 'object');
    const hasCard = Boolean(raw.radarCard?.conclusion);
    const hasFacts = Array.isArray(raw.radarFacts) && raw.radarFacts.length >= 5;
    const reusable = Boolean(hasCard && hasFacts && radarReuseParts(raw));
    return { id: Number(item.id), title: item.title || '', radarEventId: String(raw.radarEventId || raw.radarEventCanonicalId || ''), hasTags, hasCard, hasFacts, reusable };
  });
  const reusable = items.filter((item) => item.reusable);
  return {
    applicable: true,
    total: items.length,
    reusableCards: reusable.length,
    reuseRadarTags: reusable.filter((item) => item.hasTags).length,
    fallbackTags: reusable.filter((item) => !item.hasTags).length,
    needCompletion: items.length - reusable.length,
    allCardsReusable: items.length > 0 && reusable.length === items.length,
    items,
  };
}

// Curated radar topics already carry event-level tags and an event card. Convert
// those into the regular batch's hotspot tag shape so tagBatch/event-card stages
// can be skipped per event. A missing radar tag is synthesized from the radar
// event card + facts; only hotspots without a card/facts are left to completion.
export function seedCuratedBatchFromRadar({ store, batchId, workspaceRoot }) {
  const batch = store.getBatch(batchId);
  if (!batch || batch.curation_mode !== 'radar' || !batch.hotspots.length) return { seeded: 0, seededIds: [], missingIds: [] };
  if (!curatedRadarReusePlan({ store, batchId })?.applicable) return { seeded: 0, seededIds: [], missingIds: [] };
  const categories = editorialCategoryConfigFor(getAccountContext({ workspaceRoot }));
  const prepared = [], seededIds = [], missingIds = [];
  const toolIds = radarBatchToolIds(batch.hotspots);
  for (const item of batch.hotspots) {
    if (toolIds.has(Number(item.id))) continue;
    const raw = parseHotspotRaw(item);
    const facts = raw.radarFacts;
    const parts = radarReuseParts(raw);
    if (!parts) { missingIds.push(Number(item.id)); continue; }
    const radarTags = raw.radarTags && typeof raw.radarTags === 'object' ? raw.radarTags : null;
    const categoryName = radarTags?.category || raw.category;
    const category = categories.some((entry) => entry.name === categoryName) ? categoryName : categories[0].name;
    const marketScope = radarTags?.marketScope === '国内' ? '国内' : '国外';
    const riskLevel = ['低', '中', '高'].includes(radarTags?.riskLevel) ? radarTags.riskLevel : '待评估';
    const keywords = Array.isArray(radarTags?.keywords) && radarTags.keywords.length
      ? radarTags.keywords.slice(0, 6)
      : [facts[0], facts[2]].map((value) => String(value || '').slice(0, 40)).filter(Boolean);
    prepared.push({
      id: item.id,
      tags: {
        category, marketScope, riskLevel, chinaRelevance: marketScope === '国内' ? 8 : 6,
        domesticSubject: marketScope === '国内' ? '国内市场' : '',
        relevanceReason: radarTags ? '复用热点雷达近期事件标签' : '由雷达事件卡与事实补全的最小标签',
        riskReason: radarTags ? '复用热点雷达近期事件标签' : '雷达事件卡未附带风险等级，待研判复核',
        eventKey: `${parts.who}|${parts.what}`,
        eventParts: { ...parts, labels: parts.labels || { who: facts[0], what: facts[1], object: facts[2], occasion: facts[4] } },
        keywords,
        globalException: false,
        preScores: { conflict: 10, audience: 12, informationGain: 10, emotion: 8, timeliness: 8, impact: 8, sourceReliability: 8 },
        credibleScoop: 0, saturationPenalty: 0, duplicatePenalty: 0, blackHorseSignals: [],
      },
    });
    seededIds.push(Number(item.id));
  }
  for (const entry of prepared) store.updateHotspotTags(entry.id, entry.tags);
  return { seeded: prepared.length, seededIds, missingIds, fallbackTagIds: seededIds.filter((id) => !parseHotspotRaw(batch.hotspots.find((item) => Number(item.id) === id)).radarTags) };
}

export async function runAutoPipeline({ gateway, store, config, job, batch, maxAgeHours, onProgress }) {
  if (batch?.batch_type === 'breaking') return runBreakingAnalysisPipeline({ gateway, store, batchId: job.batchId, provider: job.provider, workspaceRoot: config.workspaceRoot, onProgress });
  if (batch?.curation_mode === 'radar') {
    const routes = seedCuratedContentRoutes({ store, batch });
    onProgress(`雷达自动分流：${routes.tools} 个工具项目进入工具图文，${routes.events} 个事件进入事件图文并参与文章研判`);
    if (routes.tools && !routes.events) {
      store.updateBatch(job.batchId, { stage: 'editorial', status: 'review' });
      onProgress('工具图文候选已就绪，下一步核验仓库并准备故事板');
      return { selected: routes.tools, track: 'social_cards', requiresRepositoryInspection: true };
    }
  }
  store.updateBatch(job.batchId, { stage: 'synthesis', status: 'running' });
  job.phase = 'tag';
  let result;
  let seededRadar = { seeded: 0, seededIds: [], missingIds: [] };
  if (batch?.curation_mode === 'radar') {
    seededRadar = seedCuratedBatchFromRadar({ store, batchId: job.batchId, workspaceRoot: config.workspaceRoot });
    if (seededRadar.seeded) onProgress(`预检复用：${seededRadar.seeded} 条素材复用雷达事件卡与标签${seededRadar.missingIds.length ? `，${seededRadar.missingIds.length} 条需补全` : ""}`);
  }
  if (seededRadar.seeded && !seededRadar.missingIds.length) {
    result = { requested: seededRadar.seeded, updated: 0, updatedIds: [], failed: 0, failedIds: [], skipped: 0, skippedStale: 0, chunks: 0, concurrency: 0, radarSeeded: seededRadar.seeded };
  } else {
    result = await tagBatch({ gateway, store, batchId: job.batchId, provider: job.provider, force: false, maxAgeHours, workspaceRoot: config.workspaceRoot, runId: job.id, onProgress,
      ...(seededRadar.seeded ? { hotspotIds: seededRadar.missingIds } : {}) });
    if (seededRadar.seeded) result = { ...result, radarSeeded: seededRadar.seeded };
  }
  const tagFailures = store.listPipelineFailures(job.batchId, { statuses: ['open', 'retrying'], stages: ['tag'] });
  if (tagFailures.length) throw new Error(`语义打标存在 ${tagFailures.length} 条待处理失败，流程已暂停；请重试或跳过后继续`);
  job.phase = 'event-cards';
  const cardResult = await ensureBatchEventCards({ gateway, store, batchId: job.batchId, provider: job.provider, workspaceRoot: config.workspaceRoot, maxAgeHours, runId: job.id, onProgress });
  result = { ...result, eventCards: { total: cardResult.total, generated: cardResult.generated, cached: cardResult.cached, failed: cardResult.failed.length } };
  const eventCardFailures = store.listPipelineFailures(job.batchId, { statuses: ['open', 'retrying'], stages: ['event-card'] });
  if (eventCardFailures.length) throw new Error(`事件卡存在 ${eventCardFailures.length} 条待处理失败，流程已暂停；请重试或跳过后继续`);
  store.updateBatch(job.batchId, { stage: 'synthesis', status: 'review' });
  job.phase = 'research';
  const research = await runResearchPipeline({ gateway, store, batchId: job.batchId, provider: job.provider, workspaceRoot: config.workspaceRoot, maxAgeHours, onProgress });
  return { ...result, research };
}
