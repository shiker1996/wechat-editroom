import crypto from 'node:crypto';
import { normalizeEditorialCategory } from './editorial-categories.mjs';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

export function tagsOf(item) {
  try { return JSON.parse(item?.raw_json || '{}').aiTags ?? {}; } catch { return {}; }
}

export function normalizeMarketScope(value) {
  if (value === '国内') return '国内';
  if (value === '国外' || value === '全球性' || value === '全球') return '国外';
  return '待标注';
}

function summaryOf(item, maxLength = 800) {
  let raw = {};
  try { raw = JSON.parse(item?.raw_json || '{}'); } catch {}
  return String(raw.summary || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function repositoryMetaOf(item) {
  let raw = {};
  try { raw = JSON.parse(item?.raw_json || '{}'); } catch {}
  const isRepository = item?.source_group === 'github'
    || item?.source === 'github'
    || /^https:\/\/github\.com\//i.test(String(item?.url || ''));
  const enriched = raw.repositoryMeta && typeof raw.repositoryMeta === 'object' ? raw.repositoryMeta : null;
  if (!isRepository && !enriched) return null;
  const repository = enriched?.repository || raw.repository || item.title;
  return {
    repository,
    sourceUrl: enriched?.sourceUrl || raw.sourceUrl || (/^https:\/\/github\.com\//i.test(String(item?.url || '')) ? item.url : ''),
    description: enriched?.description || raw.description || '',
    language: enriched?.language || raw.language || '',
    stars: Number.isFinite(Number(enriched?.stars ?? raw.stars)) ? Number(enriched?.stars ?? raw.stars) : null,
    forks: Number.isFinite(Number(enriched?.forks)) ? Number(enriched.forks) : null,
    topics: Array.isArray(enriched?.topics) ? enriched.topics : Array.isArray(raw.topics) ? raw.topics : [],
    license: enriched?.license || null,
    latestRelease: enriched?.latestRelease || null,
    installation: Array.isArray(enriched?.installation) ? enriched.installation : [],
    supportedPlatforms: Array.isArray(enriched?.supportedPlatforms) ? enriched.supportedPlatforms : [],
    coreCapabilities: Array.isArray(enriched?.coreCapabilities) ? enriched.coreCapabilities : [],
    maturity: enriched?.maturity || raw.maturity || '',
    evidenceStatus: raw.radarEvidence?.status || enriched?.evidenceStatus || '',
    createdAt: enriched?.createdAt || raw.createdAt || null,
    updatedAt: enriched?.updatedAt || raw.updatedAt || null,
    discoveryChannels: Array.isArray(raw.discoveryChannels) ? raw.discoveryChannels : [],
    primaryDiscovery: raw.primaryDiscovery || item.source_type || '',
    discoveryContexts: Array.isArray(raw.discoveryContexts) ? raw.discoveryContexts.slice(0, 18) : [],
    projectType: enriched?.projectType || raw.projectType || '',
    scenarioIds: Array.isArray(enriched?.scenarioIds) ? enriched.scenarioIds : Array.isArray(raw.scenarioIds) ? raw.scenarioIds : [],
    directUseCase: String(enriched?.directUseCase || raw.directUseCase || '').slice(0, 180),
    agentDependency: raw.agentDependency || 'none',
    agentSignals: Array.isArray(raw.agentSignals) ? raw.agentSignals.slice(0, 6) : [],
    trendingPeriods: Array.isArray(raw.periods) ? raw.periods : raw.period ? [raw.period] : [],
    mentionedBy: Array.isArray(raw.mentionedBy) ? raw.mentionedBy : [],
  };
}

function provenanceOf(item) {
  let raw = {};
  try { raw = JSON.parse(item?.raw_json || '{}'); } catch {}
  if (item?.source_name) return { source: item.source_name, channel: raw.route || item.source_name };
  if ((item?.source_group === 'rsshub' || item?.source === 'rsshub') && raw.route) {
    const slug = String(raw.route).split('?')[0].split('/').filter(Boolean)[0] || 'rsshub';
    const labels = {
      latepost: '晚点 LatePost', huxiu: '虎嗅', techcrunch: 'TechCrunch', anthropic: 'Anthropic',
      jiemian: '界面新闻', readhub: 'ReadHub', solidot: 'Solidot', openai: 'OpenAI', '36kr': '36氪',
    };
    return { source: labels[slug] || `RSSHub · ${slug}`, channel: String(raw.route).split('?')[0] };
  }
  if (item?.source_group === 'reddit' || item?.source === 'reddit') {
    return { source: 'Reddit', channel: raw.subreddit ? `r/${raw.subreddit}` : 'Reddit' };
  }
  return { source: item?.source, channel: item?.source };
}

function safeKey(value, id) {
  return String(value || `singleton-${id}`).trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isFreshForBatch(item, batchDate, maxAgeHours = 168) {
  let raw = {};
  try { raw = JSON.parse(item?.raw_json || '{}'); } catch {}
  // Explicitly selected radar topics are imported into a curated creation
  // batch by the user; their publication age must not silently drop them from
  // tagging, event cards, research or editorial context.
  if (raw.curatedSelection === true) return true;
  const maxAge = freshnessWindowHours(item, maxAgeHours);
  const isPaper = item?.source_group === 'paper' || item?.source_type === 'paper' || raw.sourceType === 'paper';
  const isHuggingFaceDailyPaper = isPaper && Array.isArray(raw.discoverySources) && raw.discoverySources.includes('huggingface_papers');
  // HF Daily Papers reports the original arXiv publication date. The paper's
  // appearance in the dated Daily Papers feed is the relevant discovery time.
  const discoveredAt = raw.discoveredAt || (isHuggingFaceDailyPaper ? item?.created_at : null);
  const published = Date.parse(discoveredAt || item?.published_at || '');
  if (!Number.isFinite(published)) return true;
  // 优先按实际抓取时间划定有效窗口；缺失抓取时间时回退到批次日期。
  const collected = Date.parse(item?.created_at || '');
  const reference = Number.isFinite(collected) ? collected : Date.parse(`${batchDate}T23:59:59+08:00`);
  if (!Number.isFinite(reference)) return true;
  return published >= reference - maxAge * 60 * 60 * 1000
    && published <= reference + 6 * 60 * 60 * 1000;
}

export function freshnessWindowHours(item, maxAgeHours = 168) {
  const baseWindowHours = Number.isFinite(Number(maxAgeHours)) && Number(maxAgeHours) > 0 ? Number(maxAgeHours) : 168;
  let raw = {};
  try { raw = JSON.parse(item?.raw_json || '{}'); } catch {}
  const isPaper = item?.source_group === 'paper' || item?.source_type === 'paper' || raw.sourceType === 'paper';
  if (!isPaper) return baseWindowHours;
  return Math.max(baseWindowHours, 72, Number(raw.discoveryWindowDays) > 0 ? Number(raw.discoveryWindowDays) * 24 : 0);
}

export function clusterItems(items = []) {
  const groups = new Map();
  for (const item of items) {
    const tags = tagsOf(item);
    const key = safeKey(tags.eventKey, item.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ item, tags });
  }
  return [...groups.entries()].map(([key, members]) => {
    // event_id 由事件指纹派生，与输入顺序和成员增减无关。
    members.sort((a, b) => Number(b.item.score || 0) - Number(a.item.score || 0) || a.item.id - b.item.id);
    const lead = members[0];
    const provenances = members.map(({ item }) => provenanceOf(item));
    const repositoryMember = members.find(({ item }) => repositoryMetaOf(item));
    return {
      event_id: `E${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10).toUpperCase()}`,
      representative_title: lead.item.title,
      representativeHotspotId: lead.item.id,
      market_scope: normalizeMarketScope(lead.item.market_scope),
      china_relevance_score: clamp(lead.tags.chinaRelevance, 0, 12),
      china_relevance_reason: lead.tags.relevanceReason || '模型未提供具体理由，需编辑核验',
      global_exception: Boolean(lead.tags.globalException),
      topic_category: normalizeEditorialCategory(lead.item.category, { repository: Boolean(repositoryMember) }),
      keywords: [...new Set(members.flatMap((member) => member.tags.keywords || []))].slice(0, 8),
      source_count: new Set(provenances.map((source) => source.source)).size,
      report_count: members.length,
      peak_source_percentile: null,
      latest_time: members.map((member) => member.item.published_at).filter(Boolean).sort().at(-1) || null,
      cluster_confidence: members.length > 1 ? 'medium' : 'low',
      articles: members.map(({ item, tags }, articleIndex) => ({
        category_id: `G${String(item.id).padStart(5, '0')}`,
        hotspot_id: item.id,
        title: item.title,
        source: provenances[articleIndex].source,
        channel: provenances[articleIndex].channel,
        url: item.url,
        heat: item.score,
        time: item.published_at,
        risk_level: tags.riskLevel || '待评估',
        summary: summaryOf(item),
      })),
      tags: lead.tags,
      repositoryMeta: repositoryMember ? repositoryMetaOf(repositoryMember.item) : null,
    };
  });
}
