import { parseRepositoryRootUrl } from '../domain/repository-facts.mjs';

function parseRepositoryList(url, urls) {
  const raw = [
    ...(Array.isArray(urls) ? urls : []),
    ...(Array.isArray(url) ? url : [url]),
  ].flatMap((value) => String(value ?? '').split(/[\s,，;；、]+/u)).map((value) => value.trim()).filter(Boolean);
  if (!raw.length) throw new Error('请输入有效的 GitHub 仓库地址（https://github.com/owner/repo）');
  const repositories = [];
  const seen = new Set();
  for (const value of raw) {
    const parsed = parseRepositoryRootUrl(value);
    if (!parsed) throw new Error('请输入有效的 GitHub 仓库地址（https://github.com/owner/repo）');
    if (seen.has(parsed.sourceUrl)) continue;
    seen.add(parsed.sourceUrl);
    repositories.push(parsed);
  }
  return repositories;
}

export function isRepositoryHotspot(hotspot) {
  try {
    const url = new URL(String(hotspot?.url || ''));
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com'
      && url.pathname.split('/').filter(Boolean).length === 2 && Boolean(parseRepositoryUrl(url.href));
  } catch { return false; }
}

// Explicitly selected repository materials use the same manual tool route.
// Repository inspection and the storyboarding gates still run downstream.
export function addRepositoryCandidatesForHotspots({ store, batchId, hotspotIds }) {
  store.addCandidates(batchId, hotspotIds, { tracks: ['social_cards'] });
  const candidates = store.listCandidates(batchId, 'social_cards')
    .filter((candidate) => hotspotIds.some((id) => Number(id) === Number(candidate.hotspot_id)));
  for (const candidate of candidates) {
    store.updateCandidate(candidate.id, { material_type: 'repository', content_class: 'github_project',
      article_eligible: 0, content_route: 'social_only', editorial_category: '开源项目与开发者生态' });
    store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'pooled', pool_role: '工具图文', output_mode: 'wechat-tool-cards' });
    store.saveCardEditorial(candidate.id, { ...store.getCardEditorial(candidate.id), output_mode: 'wechat-tool-cards', status: 'DISCUSS' });
  }
  return candidates;
}

// 手动添加仓库图文候选：仓库 URL → 手工热点 → social_cards 候选（工具图文通道）。
// 与管线自动产生的仓库候选同构，后续「仓库核验 → 故事板 → 生成」流程完全复用。
export function createRepositoryCandidate({ store, batchId, url, urls, channel }) {
  const parsedList = parseRepositoryList(url, urls);
  const label = parsedList.map((item) => item.repository).join(' + ');
  const outputMode = String(channel || '').trim() === 'xiaohongshu' ? 'xiaohongshu-tool-cards' : 'wechat-tool-cards';
  const hotspot = store.addManualHotspot(batchId, {
    title: label,
    url: parsedList[0].sourceUrl,
    materialUrls: parsedList.map((item) => item.sourceUrl),
    notes: parsedList.length > 1 ? `手动添加仓库聚合（${parsedList.length} 个）` : '手动添加仓库',
    researchEligible: false,
  });
  if (!hotspot) throw new Error('手工热点创建失败');
  store.addCandidates(batchId, [hotspot.id], { tracks: ['social_cards'] });
  const candidate = store.listCandidates(batchId, 'social_cards').find((item) => Number(item.hotspot_id) === Number(hotspot.id));
  if (!candidate) throw new Error('仓库图文候选创建失败');
  store.updateCandidate(candidate.id, {
    angle: label,
    thesis: label,
    material_type: 'repository',
    editorial_category: '开源项目与开发者生态',
  });
  store.updateCandidateTrack(candidate.id, 'social_cards', { status: 'pooled', pool_role: '工具图文', output_mode: outputMode });
  store.saveCardEditorial(candidate.id, { ...store.getCardEditorial(candidate.id), output_mode: outputMode, status: 'DISCUSS' });
  return store.getCandidate(candidate.id);
}
